(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CeVariantSlots = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KINDS = ['tex1', 'tex2', 'model1', 'ending_model', 'model2'];
  const RECORD_SIZE = 36;
  const VERSUS_ENTRIES_SIZE = 8;
  const SECTOR_BYTES = 2048;
  const META_BYTES = 16;

  function isPlainObject(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
  }

  function normalizeBytes(value, label) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw new Error(`${label} must be a Uint8Array.`);
  }

  function copyNonEmptyBytes(value, label) {
    if (value === null || value === undefined) throw new Error(`${label} is required.`);
    const bytes = normalizeBytes(value, label);
    if (bytes.byteLength < 1) throw new Error(`${label} must be at least 1 byte.`);
    return new Uint8Array(bytes);
  }

  function readU32LE(buf, off) {
    return ((buf[off]) | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
  }

  function writeU32LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
    buf[off + 2] = (v >>> 16) & 0xFF;
    buf[off + 3] = (v >>> 24) & 0xFF;
  }

  function parseAddress(value) {
    if (typeof value === 'number') {
      return Number.isInteger(value) && value >= 0 && value <= 0xFFFFFFFF ? value : null;
    }
    if (typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value)) {
      const n = Number(value);
      return Number.isInteger(n) && n >= 0 && n <= 0xFFFFFFFF ? n : null;
    }
    return null;
  }

  function isAllZero(bytes) {
    for (let i = 0; i < bytes.byteLength; i++) {
      if (bytes[i] !== 0) return false;
    }
    return true;
  }

  function support(map) {
    if (!isPlainObject(map) || !isPlainObject(map.variants) || !isPlainObject(map.variants.slot_data) || !Array.isArray(map.variants.custom_slots)) {
      return null;
    }
    const slots = map.variants.custom_slots;
    const used = [];
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (isPlainObject(s) && s.used) {
        used.push({ slot: s.slot, object: s.object, variant: s.variant });
      }
    }
    return { total: slots.length, free: slots.length - used.length, used };
  }

  function versusSupport(map) {
    if (!isPlainObject(map) || !isPlainObject(map.variants) || !isPlainObject(map.variants.slot_data) ||
        !Array.isArray(map.variants.custom_slots) || map.variants.custom_slots.length === 0) {
      return false;
    }
    const slots = map.variants.custom_slots;
    for (let i = 0; i < slots.length; i++) {
      if (!isPlainObject(slots[i]) || !isPlainObject(slots[i].versus)) return false;
    }
    return true;
  }

  function requireSlotData(map) {
    if (!isPlainObject(map) || !isPlainObject(map.variants) || !isPlainObject(map.variants.slot_data) || !Array.isArray(map.variants.custom_slots)) {
      throw new Error('This disc does not have custom costume slots.');
    }
    return { variants: map.variants, slotData: map.variants.slot_data, customSlots: map.variants.custom_slots };
  }

  function findSlot(customSlots, slot) {
    if (Number.isInteger(slot)) {
      for (let i = 0; i < customSlots.length; i++) {
        if (isPlainObject(customSlots[i]) && customSlots[i].slot === slot) return customSlots[i];
      }
    }
    throw new Error(`Unknown custom slot: ${slot}.`);
  }

  function checkSlots(map) {
    const problems = [];
    if (!isPlainObject(map)) { problems.push('Map must be an object.'); return problems; }
    const v = map.variants;
    if (!isPlainObject(v)) { problems.push('Map has no variants section.'); return problems; }
    const sd = v.slot_data;
    if (!isPlainObject(sd)) { problems.push('This disc does not have custom costume slots.'); return problems; }
    const slots = v.custom_slots;
    if (!Array.isArray(slots) || slots.length === 0) { problems.push('Map has no custom_slots entries.'); return problems; }

    if (!Number.isInteger(sd.row) || sd.row < 0) problems.push('slot_data.row must be a non-negative integer.');
    if (parseAddress(sd.address) === null) problems.push('slot_data.address must be a valid 32-bit address.');
    if (!Number.isInteger(sd.blank_bytes) || sd.blank_bytes <= 0) problems.push('slot_data.blank_bytes must be a positive integer.');
    if (!Number.isInteger(sd.room) || sd.room <= 0) {
      problems.push('slot_data.room must be a positive integer.');
    } else if (Number.isInteger(sd.blank_bytes) && sd.room <= sd.blank_bytes) {
      problems.push('slot_data.room must be larger than slot_data.blank_bytes.');
    }
    if (!Number.isInteger(sd.pictures_at) || sd.pictures_at < META_BYTES || (Number.isInteger(sd.room) && sd.pictures_at > sd.room)) {
      problems.push('slot_data.pictures_at is out of range.');
    }
    if (!Number.isInteger(sd.table_room) || sd.table_room < 0) problems.push('slot_data.table_room must be a non-negative integer.');
    if (!Number.isInteger(sd.flag) || sd.flag <= 0 || sd.flag > 0xFF) problems.push('slot_data.flag must be a non-zero byte.');
    if (!Number.isInteger(sd.flags_of_base) || sd.flags_of_base < 0 || sd.flags_of_base > 0xFF) problems.push('slot_data.flags_of_base must be a byte.');

    const rec = sd.record;
    if (!isPlainObject(rec)) {
      problems.push('slot_data.record is missing.');
    } else {
      if (rec.size !== RECORD_SIZE) problems.push(`slot_data.record.size must be ${RECORD_SIZE}.`);
      const f = rec.fields;
      if (!isPlainObject(f)) {
        problems.push('slot_data.record.fields is missing.');
      } else {
        if (f.portrait !== 0) problems.push('slot_data.record.fields.portrait must be 0.');
        if (f.name !== 4) problems.push('slot_data.record.fields.name must be 4.');
        if (!Array.isArray(f.name_box) || f.name_box.length !== 2 || f.name_box[0] !== 8 || f.name_box[1] !== 12) {
          problems.push('slot_data.record.fields.name_box must be [8, 12].');
        }
        if (!isPlainObject(f.entries)) {
          problems.push('slot_data.record.fields.entries is missing.');
        } else {
          for (let i = 0; i < KINDS.length; i++) {
            if (f.entries[KINDS[i]] !== 16 + 4 * i) {
              problems.push(`slot_data.record.fields.entries.${KINDS[i]} must be ${16 + 4 * i}.`);
            }
          }
        }
      }
    }

    if (!Array.isArray(sd.keep_zero)) {
      problems.push('slot_data.keep_zero must be an array.');
    } else {
      for (let i = 0; i < sd.keep_zero.length; i++) {
        const r = sd.keep_zero[i];
        if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) ||
            r[0] < 0 || r[1] <= 0 || (Number.isInteger(sd.room) && r[0] + r[1] > sd.room)) {
          problems.push(`slot_data.keep_zero[${i}] is invalid or outside room.`);
        }
      }
    }

    const portrait = sd.portrait;
    if (!isPlainObject(portrait)) {
      problems.push('slot_data.portrait is missing.');
    } else {
      if (portrait.pack !== 'lzb') problems.push('slot_data.portrait.pack must be "lzb".');
      if (!Number.isInteger(portrait.bytes) || portrait.bytes <= 0) problems.push('slot_data.portrait.bytes must be a positive integer.');
      if (!Number.isInteger(portrait.width) || portrait.width <= 0) problems.push('slot_data.portrait.width must be a positive integer.');
      if (!Number.isInteger(portrait.height) || portrait.height <= 0) problems.push('slot_data.portrait.height must be a positive integer.');
      if (!Number.isInteger(portrait.colours) || portrait.colours <= 0) problems.push('slot_data.portrait.colours must be a positive integer.');
    }

    const nameSpec = sd.name;
    if (!isPlainObject(nameSpec)) {
      problems.push('slot_data.name is missing.');
    } else {
      if (nameSpec.bpp !== 4) problems.push('slot_data.name.bpp must be 4.');
      if (!Number.isInteger(nameSpec.width_step) || nameSpec.width_step <= 0) problems.push('slot_data.name.width_step must be a positive integer.');
      if (!Array.isArray(nameSpec.max) || nameSpec.max.length !== 2 ||
          !Number.isInteger(nameSpec.max[0]) || !Number.isInteger(nameSpec.max[1]) ||
          nameSpec.max[0] <= 0 || nameSpec.max[0] > 255 || nameSpec.max[1] <= 0 || nameSpec.max[1] > 255) {
        problems.push('slot_data.name.max must be [width, height] in 1..255.');
      }
      if (!Array.isArray(nameSpec.boxes) || nameSpec.boxes.length !== 2) {
        problems.push('slot_data.name.boxes must have two [u, v] entries.');
      } else {
        for (let side = 0; side < 2; side++) {
          const b = nameSpec.boxes[side];
          if (!Array.isArray(b) || b.length !== 2 || !Number.isInteger(b[0]) || !Number.isInteger(b[1]) ||
              b[0] < 0 || b[0] > 255 || b[1] < 0 || b[1] > 255) {
            problems.push(`slot_data.name.boxes[${side}] must be [u, v] bytes.`);
          }
        }
      }
    }

    const seenSlots = new Set();
    const headerRanges = [];
    const seenRows = new Map();
    const recordLimit = Number.isInteger(sd.pictures_at) ? sd.pictures_at - META_BYTES : (Number.isInteger(sd.room) ? sd.room : -1);
    const anyVersus = slots.some((s) => isPlainObject(s) && s.versus !== undefined && s.versus !== null);

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!isPlainObject(s)) { problems.push(`custom_slots[${i}] must be an object.`); continue; }
      const num = s.slot;
      if (!Number.isInteger(num) || num < 0 || num >= slots.length) {
        problems.push(`custom_slots[${i}].slot (${num}) is outside 0..${slots.length - 1}.`);
      } else if (seenSlots.has(num)) {
        problems.push(`Duplicate custom slot number ${num}.`);
      } else {
        seenSlots.add(num);
      }

      if (!Number.isInteger(s.portrait) || s.portrait < 0 || s.portrait > 255) {
        problems.push(`Custom slot ${num} has an invalid portrait number.`);
      }

      if (!isPlainObject(s.record)) {
        problems.push(`Custom slot ${num} is missing its record location.`);
      } else {
        if (Number.isInteger(sd.row) && s.record.row !== sd.row) {
          problems.push(`Custom slot ${num} record is not in data row ${sd.row}.`);
        }
        const off = s.record.offset;
        if (!Number.isInteger(off) || off < 0 || (recordLimit >= 0 && off + RECORD_SIZE > recordLimit)) {
          problems.push(`Custom slot ${num} record offset ${off} is outside the record area.`);
        } else {
          headerRanges.push({ slot: num, kind: 'record', start: off, end: off + RECORD_SIZE });
        }
      }

      const ownRows = new Set();
      if (!isPlainObject(s.files)) {
        problems.push(`Custom slot ${num} is missing its files map.`);
      } else {
        for (let k = 0; k < KINDS.length; k++) {
          const kind = KINDS[k];
          const row = s.files[kind];
          if (!Number.isInteger(row) || row < 0) {
            problems.push(`Custom slot ${num} file row for ${kind} must be a non-negative integer.`);
            continue;
          }
          if (ownRows.has(row)) {
            problems.push(`Custom slot ${num} reuses file row ${row} for ${kind}.`);
          } else {
            ownRows.add(row);
          }
          if (seenRows.has(row) && seenRows.get(row) !== num) {
            problems.push(`File row ${row} is shared between custom slots ${seenRows.get(row)} and ${num}.`);
          } else if (!seenRows.has(row)) {
            seenRows.set(row, num);
          }
        }
      }

      if (anyVersus) {
        const vs = s.versus;
        if (vs === undefined || vs === null) {
          problems.push(`Custom slot ${num} is missing its versus screen information.`);
        } else if (!isPlainObject(vs)) {
          problems.push(`Custom slot ${num} has invalid versus screen information.`);
        } else {
          if (!Array.isArray(vs.rows) || vs.rows.length !== 2) {
            problems.push(`Custom slot ${num} must list two versus file rows.`);
          } else {
            for (let side = 0; side < 2; side++) {
              const row = vs.rows[side];
              if (!Number.isInteger(row) || row < 0) {
                problems.push(`Custom slot ${num} versus file row for player ${side + 1} must be a non-negative integer.`);
                continue;
              }
              if (ownRows.has(row)) {
                problems.push(`Custom slot ${num} reuses file row ${row} for player ${side + 1} versus screen.`);
              } else {
                ownRows.add(row);
              }
              if (seenRows.has(row) && seenRows.get(row) !== num) {
                problems.push(`File row ${row} is shared between custom slots ${seenRows.get(row)} and ${num}.`);
              } else if (!seenRows.has(row)) {
                seenRows.set(row, num);
              }
            }
          }
          if (!isPlainObject(vs.entries)) {
            problems.push(`Custom slot ${num} is missing its versus entries location.`);
          } else {
            if (!Number.isInteger(vs.entries.row) || (Number.isInteger(sd.row) && vs.entries.row !== sd.row)) {
              problems.push(`Custom slot ${num} versus entries are not in data row ${sd.row}.`);
            }
            const vOff = vs.entries.offset;
            if (!Number.isInteger(vOff) || vOff < 0 || (recordLimit >= 0 && vOff + VERSUS_ENTRIES_SIZE > recordLimit)) {
              problems.push(`Custom slot ${num} versus entry offset ${vOff} is outside the record area.`);
            } else {
              headerRanges.push({ slot: num, kind: 'versus entries', start: vOff, end: vOff + VERSUS_ENTRIES_SIZE });
            }
          }
        }
      }
    }

    for (let n = 0; n < slots.length; n++) {
      if (!seenSlots.has(n)) problems.push(`Missing custom slot number ${n}.`);
    }

    headerRanges.sort((a, b) => a.start - b.start || a.end - b.end);
    let prevRange = headerRanges[0] || null;
    for (let i = 1; i < headerRanges.length; i++) {
      const cur = headerRanges[i];
      if (cur.start < prevRange.end) {
        if (prevRange.kind === 'record' && cur.kind === 'record') {
          problems.push(`Custom slots ${prevRange.slot} and ${cur.slot} have overlapping records.`);
        } else {
          problems.push(`Custom slot ${prevRange.slot} ${prevRange.kind} and custom slot ${cur.slot} ${cur.kind} overlap.`);
        }
      }
      if (cur.end > prevRange.end) prevRange = cur;
    }

    return problems;
  }

  function planFiles(map, params) {
    const { variants, slotData, customSlots } = requireSlotData(map);
    if (!isPlainObject(params)) throw new Error('Missing parameters for planFiles.');
    const { slot, object, variant, model1, model2, tex1, tex2, ending } = params;
    const slotInfo = findSlot(customSlots, slot);

    if (!Array.isArray(variants.families)) throw new Error('Map has no character families.');
    const family = variants.families.find((f) => isPlainObject(f) && f.object === object);
    if (!family || !Array.isArray(family.variants)) throw new Error(`Unknown character object: ${object}.`);
    if (!Number.isInteger(variant) || variant < 0 || variant >= family.variants.length) {
      throw new Error(`Character object ${object} has no variant ${variant}.`);
    }
    const base = family.variants[variant];
    if (!isPlainObject(base)) throw new Error(`Character object ${object} has no variant ${variant}.`);
    if ((base.slot !== undefined && base.slot !== null) || (Number.isInteger(base.flags) && (base.flags & slotData.flag) !== 0)) {
      throw new Error('A custom slot cannot be used as a base costume.');
    }
    if (!isPlainObject(base.files) || !Array.isArray(base.files.model) || base.files.model.length < 2) {
      throw new Error('The chosen base costume has no files to copy from.');
    }

    const plan = [
      { kind: 'tex1', row: slotInfo.files.tex1, bytes: copyNonEmptyBytes(tex1, 'tex1') },
      { kind: 'tex2', row: slotInfo.files.tex2, bytes: copyNonEmptyBytes(tex2, 'tex2') },
      { kind: 'model1', row: slotInfo.files.model1, bytes: copyNonEmptyBytes(model1, 'model1') },
    ];

    if (base.files.ending !== null && base.files.ending !== undefined) {
      if (ending === null || ending === undefined) throw new Error('This base costume needs an ending model.');
      plan.push({ kind: 'ending_model', row: slotInfo.files.ending_model, bytes: copyNonEmptyBytes(ending, 'ending') });
    }

    const sameModel = base.files.model[0] === base.files.model[1];
    if (model2 === null || model2 === undefined) {
      if (!sameModel) throw new Error('This base costume needs a separate P2 model (model2).');
    } else {
      plan.push({ kind: 'model2', row: slotInfo.files.model2, bytes: copyNonEmptyBytes(model2, 'model2') });
    }
    return plan;
  }

  function validateChildSlice(info, totalLength, label) {
    if (!isPlainObject(info) || !Number.isInteger(info.offset) || !Number.isInteger(info.length) ||
        info.offset < 0 || info.length < 0 || info.offset + info.length > totalLength) {
      throw new Error(`Invalid child bounds for ${label}.`);
    }
    return info;
  }

  function buildEnding(params) {
    if (!isPlainObject(params)) throw new Error('Missing parameters for buildEnding.');
    const { endingRow, modelRow, newModel, fromModel, childAt } = params;
    const endingBytes = normalizeBytes(endingRow, 'endingRow');
    const newModelBytes = normalizeBytes(newModel, 'newModel');
    const modelBytes = modelRow !== null && modelRow !== undefined ? normalizeBytes(modelRow, 'modelRow') : null;
    if (!Array.isArray(fromModel)) throw new Error('fromModel must be an array of child indices.');
    if (typeof childAt !== 'function') throw new Error('childAt must be a function.');

    const out = new Uint8Array(endingBytes);
    for (let i = 0; i < fromModel.length; i++) {
      const idx = fromModel[i];
      if (!Number.isInteger(idx) || idx < 0) throw new Error(`Invalid child index: ${idx}.`);
      const dst = validateChildSlice(childAt(endingBytes, idx), endingBytes.byteLength, `ending child ${idx}`);
      const src = validateChildSlice(childAt(newModelBytes, idx), newModelBytes.byteLength, `new model child ${idx}`);
      if (modelBytes !== null) {
        const base = validateChildSlice(childAt(modelBytes, idx), modelBytes.byteLength, `base model child ${idx}`);
        if (base.length !== dst.length) {
          throw new Error(`Child ${idx} differs in length between ending (${dst.length} bytes) and base model (${base.length} bytes).`);
        }
      }
      if (src.length !== dst.length) {
        throw new Error(`Child ${idx} differs in length between ending (${dst.length} bytes) and new model (${src.length} bytes).`);
      }
      out.set(newModelBytes.subarray(src.offset, src.offset + src.length), dst.offset);
    }
    return out;
  }

  function buildDataRow(map, params) {
    const { slotData, customSlots } = requireSlotData(map);
    if (!isPlainObject(params)) throw new Error('Missing parameters for buildDataRow.');
    const { current, slots } = params;
    const curBytes = normalizeBytes(current, 'current');
    if (curBytes.byteLength < slotData.pictures_at) {
      throw new Error(`Current data row is too short: expected at least ${slotData.pictures_at} bytes.`);
    }
    if (!Array.isArray(slots)) throw new Error('slots must be an array.');

    const address = parseAddress(slotData.address);
    if (address === null) throw new Error('Invalid slot_data.address in map.');

    const metaStart = slotData.pictures_at - META_BYTES;
    if (slots.length === 0) {
      const blank = new Uint8Array(slotData.blank_bytes);
      blank.set(curBytes.subarray(metaStart, slotData.pictures_at), metaStart);
      return blank;
    }

    const fields = slotData.record.fields;
    const nameSpec = slotData.name;
    const keepZero = slotData.keep_zero.map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
    const hasVersus = versusSupport(map);

    const seenSlots = new Set();
    const prepared = [];
    for (let i = 0; i < slots.length; i++) {
      const item = slots[i];
      if (!isPlainObject(item)) throw new Error(`Slot entry at index ${i} must be an object.`);
      const slotInfo = findSlot(customSlots, item.slot);
      if (seenSlots.has(item.slot)) throw new Error(`Duplicate slot ${item.slot} in slots list.`);
      seenSlots.add(item.slot);

      const portrait = copyNonEmptyBytes(item.portrait, `slot ${item.slot} portrait`);
      const name = normalizeBytes(item.name, `slot ${item.slot} name`);
      const { width, height } = item;
      if (!Number.isInteger(width) || !Number.isInteger(height) ||
          width <= 0 || height <= 0 || width > nameSpec.max[0] || height > nameSpec.max[1]) {
        throw new Error(`Slot ${item.slot} name size ${width} x ${height} must be within 1..${nameSpec.max[0]} by 1..${nameSpec.max[1]}.`);
      }
      if (width % nameSpec.width_step !== 0) {
        throw new Error(`Slot ${item.slot} name width ${width} must be a multiple of ${nameSpec.width_step}.`);
      }
      if ((width * height) % 8 !== 0) {
        throw new Error(`Slot ${item.slot} name area (${width} x ${height}) must be a multiple of 8.`);
      }
      const expectedNameBytes = (width * height) / 2;
      if (name.byteLength !== expectedNameBytes) {
        throw new Error(`Slot ${item.slot} name has ${name.byteLength} bytes, expected ${expectedNameBytes}.`);
      }

      if (!isPlainObject(item.entries)) throw new Error(`Slot ${item.slot} is missing its directory entries.`);
      const entries = {};
      for (let k = 0; k < KINDS.length; k++) {
        const kind = KINDS[k];
        if (item.entries[kind] === null || item.entries[kind] === undefined) {
          throw new Error(`Slot ${item.slot} is missing the ${kind} directory entry.`);
        }
        const entry = normalizeBytes(item.entries[kind], `slot ${item.slot} ${kind} entry`);
        if (entry.byteLength !== 4) throw new Error(`Slot ${item.slot} ${kind} entry must be 4 bytes.`);
        if (isAllZero(entry)) throw new Error(`Slot ${item.slot} ${kind} entry cannot be all zeros.`);
        entries[kind] = new Uint8Array(entry);
      }

      let versus = null;
      let versusOffset = -1;
      if (item.versus !== undefined && item.versus !== null) {
        if (!Array.isArray(item.versus) || item.versus.length !== 2) {
          throw new Error(`Slot ${item.slot} versus entries must be an array of two.`);
        }
        versus = [null, null];
        for (let side = 0; side < 2; side++) {
          const raw = item.versus[side];
          if (raw === null || raw === undefined) continue;
          if (!hasVersus) {
            throw new Error('This disc does not support custom versus screen files.');
          }
          const entry = normalizeBytes(raw, `slot ${item.slot} player ${side + 1} versus entry`);
          if (entry.byteLength !== 4) {
            throw new Error(`Slot ${item.slot} player ${side + 1} versus entry must be 4 bytes.`);
          }
          versus[side] = new Uint8Array(entry);
        }
      }
      if (hasVersus) {
        versusOffset = slotInfo.versus.entries.offset;
        if (!Number.isInteger(versusOffset) || versusOffset < 0 || versusOffset + VERSUS_ENTRIES_SIZE > metaStart) {
          throw new Error(`Versus entries for custom slot ${item.slot} are outside the record area.`);
        }
      }

      prepared.push({
        slot: item.slot,
        recordOffset: slotInfo.record.offset,
        versusOffset,
        portrait,
        name: new Uint8Array(name),
        width,
        height,
        entries,
        versus,
      });
    }

    prepared.sort((a, b) => a.slot - b.slot);

    let pos = slotData.pictures_at;
    const placements = [];

    function placePicture(picBytes) {
      pos = (pos + 3) & ~3;
      let moved = true;
      while (moved) {
        moved = false;
        for (let h = 0; h < keepZero.length; h++) {
          const hStart = keepZero[h][0];
          const hEnd = hStart + keepZero[h][1];
          if (pos < hEnd && pos + picBytes.byteLength > hStart) {
            pos = (hEnd + 3) & ~3;
            moved = true;
          }
        }
      }
      const start = pos;
      pos += picBytes.byteLength;
      return start;
    }

    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      placements.push({ item: p, portraitOffset: placePicture(p.portrait), nameOffset: placePicture(p.name) });
    }

    let totalLen = Math.ceil(pos / SECTOR_BYTES) * SECTOR_BYTES;
    if (totalLen <= slotData.blank_bytes) totalLen = slotData.blank_bytes + SECTOR_BYTES;
    if (totalLen > slotData.room) {
      throw new Error(`Slot data is ${totalLen - slotData.room} bytes too large (${totalLen} bytes, room is ${slotData.room}).`);
    }

    const out = new Uint8Array(totalLen);
    out.set(curBytes.subarray(metaStart, slotData.pictures_at), metaStart);

    for (let i = 0; i < placements.length; i++) {
      const { item, portraitOffset, nameOffset } = placements[i];
      out.set(item.portrait, portraitOffset);
      out.set(item.name, nameOffset);

      const recOff = item.recordOffset;
      writeU32LE(out, recOff + fields.portrait, (address + portraitOffset) >>> 0);
      writeU32LE(out, recOff + fields.name, (address + nameOffset) >>> 0);
      for (let side = 0; side < 2; side++) {
        const box = nameSpec.boxes[side];
        const boxOff = recOff + fields.name_box[side];
        out[boxOff] = box[0] & 0xFF;
        out[boxOff + 1] = box[1] & 0xFF;
        out[boxOff + 2] = item.width & 0xFF;
        out[boxOff + 3] = item.height & 0xFF;
      }
      for (let k = 0; k < KINDS.length; k++) {
        out.set(item.entries[KINDS[k]], recOff + fields.entries[KINDS[k]]);
      }
      if (hasVersus && item.versus) {
        for (let side = 0; side < 2; side++) {
          if (item.versus[side] !== null) {
            out.set(item.versus[side], item.versusOffset + side * 4);
          }
        }
      }
    }

    for (let h = 0; h < keepZero.length; h++) {
      const hStart = keepZero[h][0];
      const hEnd = Math.min(hStart + keepZero[h][1], out.byteLength);
      for (let b = hStart; b < hEnd; b++) {
        if (out[b] !== 0) throw new Error('A reserved zero range in the data row was overwritten.');
      }
    }

    return out;
  }

  /**
   * Read the filled custom slots back from a data row.
   * A portrait's packed LZB byte length is not stored in the record, so each
   * returned `portrait` slice runs up to the next picture, the next `keep_zero`
   * range, or the end of the row; the LZB decoder ignores any trailing bytes.
   */
  function readDataRow(map, row) {
    const { slotData, customSlots } = requireSlotData(map);
    const bytes = normalizeBytes(row, 'row');
    if (bytes.byteLength < slotData.pictures_at) {
      throw new Error(`Data row is too short: expected at least ${slotData.pictures_at} bytes.`);
    }
    const address = parseAddress(slotData.address);
    if (address === null) throw new Error('Invalid slot_data.address in map.');

    const fields = slotData.record.fields;
    const hasVersus = versusSupport(map);
    const sortedSlots = customSlots.slice().sort((a, b) => a.slot - b.slot);
    const rawRecords = [];
    const boundaries = [];

    for (let i = 0; i < sortedSlots.length; i++) {
      const slotInfo = sortedSlots[i];
      const recOff = slotInfo.record.offset;
      if (recOff + RECORD_SIZE > bytes.byteLength) {
        throw new Error(`Record for custom slot ${slotInfo.slot} is outside the data row.`);
      }
      if (isAllZero(bytes.subarray(recOff, recOff + RECORD_SIZE))) continue;

      const portraitOff = readU32LE(bytes, recOff + fields.portrait) - address;
      const nameOff = readU32LE(bytes, recOff + fields.name) - address;
      if (portraitOff < slotData.pictures_at || portraitOff >= bytes.byteLength) {
        throw new Error(`Custom slot ${slotInfo.slot} portrait offset is out of range.`);
      }
      if (nameOff < slotData.pictures_at || nameOff >= bytes.byteLength) {
        throw new Error(`Custom slot ${slotInfo.slot} name offset is out of range.`);
      }

      const box0Off = recOff + fields.name_box[0];
      const width = bytes[box0Off + 2];
      const height = bytes[box0Off + 3];
      const nameLen = (width * height) / 2;
      if (width <= 0 || height <= 0 || (width * height) % 2 !== 0 || nameOff + nameLen > bytes.byteLength) {
        throw new Error(`Custom slot ${slotInfo.slot} name dimensions (${width} x ${height}) are out of range.`);
      }

      const entries = {};
      for (let k = 0; k < KINDS.length; k++) {
        const eOff = recOff + fields.entries[KINDS[k]];
        entries[KINDS[k]] = bytes.slice(eOff, eOff + 4);
      }

      let versus = undefined;
      if (hasVersus) {
        const vOff = slotInfo.versus.entries.offset;
        if (!Number.isInteger(vOff) || vOff < 0 || vOff + VERSUS_ENTRIES_SIZE > bytes.byteLength) {
          throw new Error(`Versus entries for custom slot ${slotInfo.slot} are outside the data row.`);
        }
        const v0 = bytes.slice(vOff, vOff + 4);
        const v1 = bytes.slice(vOff + 4, vOff + 8);
        versus = [isAllZero(v0) ? null : v0, isAllZero(v1) ? null : v1];
      }

      boundaries.push(portraitOff, nameOff);
      rawRecords.push({ slot: slotInfo.slot, portraitOff, nameOff, nameLen, width, height, entries, versus });
    }

    if (Array.isArray(slotData.keep_zero)) {
      for (let h = 0; h < slotData.keep_zero.length; h++) boundaries.push(slotData.keep_zero[h][0]);
    }
    boundaries.push(bytes.byteLength);
    boundaries.sort((a, b) => a - b);

    return rawRecords.map((r) => {
      let portraitEnd = bytes.byteLength;
      for (let b = 0; b < boundaries.length; b++) {
        if (boundaries[b] > r.portraitOff) { portraitEnd = boundaries[b]; break; }
      }
      const out = {
        slot: r.slot,
        portrait: bytes.slice(r.portraitOff, portraitEnd),
        name: bytes.slice(r.nameOff, r.nameOff + r.nameLen),
        width: r.width,
        height: r.height,
        entries: r.entries,
      };
      if (hasVersus) out.versus = r.versus;
      return out;
    });
  }

  function validateTablesShape(map, tables) {
    const { variants, slotData } = requireSlotData(map);
    const tableSpec = variants.table;
    const famSpec = variants.family_table;
    if (!isPlainObject(tableSpec) || !isPlainObject(famSpec)) {
      throw new Error('Map is missing variant table definitions.');
    }
    const expectedEntries = tableSpec.count + slotData.table_room;
    if (!isPlainObject(tables) || !Array.isArray(tables.entries) || !Array.isArray(tables.families)) {
      throw new Error('tables must have entries and families arrays.');
    }
    if (tables.entries.length !== expectedEntries) {
      throw new Error(`Expected ${expectedEntries} variant table entries, got ${tables.entries.length}.`);
    }
    if (tables.families.length !== famSpec.count) {
      throw new Error(`Expected ${famSpec.count} character families, got ${tables.families.length}.`);
    }
    const entries = tables.entries.map((raw, i) => {
      const e = normalizeBytes(raw, `tables.entries[${i}]`);
      if (e.byteLength !== 4) throw new Error(`Variant table entry ${i} must be 4 bytes.`);
      return new Uint8Array(e);
    });
    const families = tables.families.map((f, i) => {
      if (!isPlainObject(f) || !Number.isInteger(f.first) || !Number.isInteger(f.count) ||
          f.first < 0 || f.first > 255 || f.count < 0 || f.count > 255) {
        throw new Error(`Invalid family entry at index ${i}.`);
      }
      return { first: f.first, count: f.count };
    });
    return { entries, families, tableSpec, famSpec, slotData };
  }

  function addVariant(map, tables, params) {
    const { customSlots } = requireSlotData(map);
    const { entries, families, tableSpec, slotData } = validateTablesShape(map, tables);
    if (!isPlainObject(params)) throw new Error('Missing parameters for addVariant.');
    const { slot, object, variant } = params;
    const slotInfo = findSlot(customSlots, slot);

    if (!Number.isInteger(object) || object < 0 || object >= families.length) {
      throw new Error(`Unknown character object: ${object}.`);
    }
    const fam = families[object];
    if (!Number.isInteger(variant) || variant < 0 || variant >= fam.count) {
      throw new Error(`Character object ${object} has no variant ${variant}.`);
    }
    if (!isAllZero(entries[entries.length - 1])) throw new Error('The variant table is full.');

    const tf = tableSpec.fields;
    const slotPortrait = slotInfo.portrait & 0xFF;
    for (let o = 0; o < families.length; o++) {
      const f = families[o];
      for (let i = f.first; i < f.first + f.count; i++) {
        if (i < entries.length && (entries[i][tf.flags] & slotData.flag) !== 0 && entries[i][tf.portrait] === slotPortrait) {
          throw new Error(`Custom slot ${slot} is already in the variant table.`);
        }
      }
    }

    const baseEntry = entries[fam.first + variant];
    if ((baseEntry[tf.flags] & slotData.flag) !== 0) {
      throw new Error('A custom slot cannot be used as a base costume.');
    }

    const baseIdentity = baseEntry[tf.identity];
    let lastSame = -1;
    for (let i = 0; i < fam.count; i++) {
      if (entries[fam.first + i][tf.identity] === baseIdentity) lastSame = i;
    }
    const behind = fam.first + lastSame + 1;

    const newEntry = new Uint8Array(4);
    newEntry[tf.costume] = baseEntry[tf.costume];
    newEntry[tf.identity] = baseIdentity;
    newEntry[tf.portrait] = slotPortrait;
    newEntry[tf.flags] = (slotData.flag | (baseEntry[tf.flags] & slotData.flags_of_base)) & 0xFF;

    const nextEntries = entries.slice(0, behind);
    nextEntries.push(newEntry);
    for (let i = behind; i < entries.length - 1; i++) nextEntries.push(entries[i]);

    const nextFamilies = families.map((f, o) => ({
      first: f.first + (o !== object && f.first >= behind ? 1 : 0),
      count: f.count + (o === object ? 1 : 0),
    }));

    return { entries: nextEntries, families: nextFamilies };
  }

  function removeVariant(map, tables, params) {
    const { customSlots } = requireSlotData(map);
    const { entries, families, tableSpec, slotData } = validateTablesShape(map, tables);
    if (!isPlainObject(params)) throw new Error('Missing parameters for removeVariant.');
    const { slot } = params;
    const slotInfo = findSlot(customSlots, slot);

    const tf = tableSpec.fields;
    const slotPortrait = slotInfo.portrait & 0xFF;
    const found = [];
    for (let o = 0; o < families.length; o++) {
      const f = families[o];
      for (let i = f.first; i < f.first + f.count; i++) {
        if (i < entries.length && (entries[i][tf.flags] & slotData.flag) !== 0 && entries[i][tf.portrait] === slotPortrait) {
          found.push({ object: o, at: i });
        }
      }
    }
    if (found.length === 0) throw new Error(`Custom slot ${slot} is not in the variant table.`);
    if (found.length > 1) throw new Error(`Custom slot ${slot} appears ${found.length} times in the variant table.`);

    const { object, at } = found[0];
    const nextEntries = entries.slice(0, at);
    for (let i = at + 1; i < entries.length; i++) nextEntries.push(entries[i]);
    nextEntries.push(new Uint8Array(4));

    const nextFamilies = families.map((f, o) => ({
      first: f.first - (f.first > at ? 1 : 0),
      count: f.count - (o === object ? 1 : 0),
    }));

    return { entries: nextEntries, families: nextFamilies };
  }

  function readTables(map, rowBytes) {
    const { variants, slotData } = requireSlotData(map);
    const tableSpec = variants.table;
    const famSpec = variants.family_table;
    if (!isPlainObject(tableSpec) || !isPlainObject(famSpec)) {
      throw new Error('Map is missing variant table definitions.');
    }
    if (tableSpec.at.row !== famSpec.at.row) {
      throw new Error('Variant table and family table are not in the same row.');
    }

    const bytes = normalizeBytes(rowBytes, 'rowBytes');
    const totalEntries = tableSpec.count + slotData.table_room;
    if (tableSpec.at.offset + totalEntries * tableSpec.stride > bytes.byteLength ||
        famSpec.at.offset + famSpec.count * famSpec.stride > bytes.byteLength) {
      throw new Error('Select row is too short to hold the variant and family tables.');
    }

    const entries = [];
    for (let i = 0; i < totalEntries; i++) {
      const off = tableSpec.at.offset + i * tableSpec.stride;
      entries.push(bytes.slice(off, off + 4));
    }

    const ff = famSpec.fields;
    const families = [];
    for (let i = 0; i < famSpec.count; i++) {
      const off = famSpec.at.offset + i * famSpec.stride;
      families.push({ first: bytes[off + ff.first], count: bytes[off + ff.count] });
    }
    return { entries, families };
  }

  function writeTables(map, rowBytes, tables) {
    const { entries, families, tableSpec, famSpec } = validateTablesShape(map, tables);
    if (tableSpec.at.row !== famSpec.at.row) {
      throw new Error('Variant table and family table are not in the same row.');
    }

    const bytes = normalizeBytes(rowBytes, 'rowBytes');
    if (tableSpec.at.offset + entries.length * tableSpec.stride > bytes.byteLength ||
        famSpec.at.offset + families.length * famSpec.stride > bytes.byteLength) {
      throw new Error('Select row is too short to hold the variant and family tables.');
    }

    const out = new Uint8Array(bytes);
    for (let i = 0; i < entries.length; i++) {
      out.set(entries[i], tableSpec.at.offset + i * tableSpec.stride);
    }

    const ff = famSpec.fields;
    for (let i = 0; i < families.length; i++) {
      const off = famSpec.at.offset + i * famSpec.stride;
      out[off + ff.first] = families[i].first & 0xFF;
      out[off + ff.count] = families[i].count & 0xFF;
    }
    return out;
  }

  return {
    support,
    versusSupport,
    checkSlots,
    planFiles,
    buildEnding,
    buildDataRow,
    readDataRow,
    addVariant,
    removeVariant,
    readTables,
    writeTables,
  };
});
