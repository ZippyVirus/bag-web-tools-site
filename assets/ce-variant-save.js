(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CeVariantSave = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KINDS = ['tex1', 'tex2', 'model1', 'ending_model', 'model2'];

  function isPlainObject(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
  }

  function bytesEqual(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function readU32LE(buf, off) {
    return ((buf[off]) | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
  }

  function writeU16LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
  }

  function resolveSlots(optSlots) {
    let mod = optSlots || (typeof globalThis !== 'undefined' && globalThis.CeVariantSlots) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-variant-slots.js');
    }
    if (!mod || typeof mod.support !== 'function' || typeof mod.planFiles !== 'function' ||
        typeof mod.buildDataRow !== 'function' || typeof mod.readDataRow !== 'function' ||
        typeof mod.addVariant !== 'function' || typeof mod.buildEnding !== 'function') {
      throw new Error('The custom costume engine did not load.');
    }
    return mod;
  }

  function resolveIdentity(optIdentity) {
    let mod = optIdentity || (typeof globalThis !== 'undefined' && globalThis.CeIdentity) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-identity.js');
    }
    if (!mod || typeof mod.apply !== 'function') {
      throw new Error('The Community Edition picture writer did not load.');
    }
    return mod;
  }

  function findVersusPicture(map, kind, sideNum, row, object) {
    if (!Array.isArray(map.pictures)) return null;
    let fallback = null;
    for (let i = 0; i < map.pictures.length; i++) {
      const pic = map.pictures[i];
      if (!isPlainObject(pic) || pic.kind !== kind || pic.side !== sideNum) continue;
      if (!isPlainObject(pic.at) || pic.at.row !== row) continue;
      if (pic.object === object) return pic;
      if (fallback === null) fallback = pic;
    }
    return fallback;
  }

  function clearGlowPixels(rowBytes, glow) {
    if (!isPlainObject(glow) || !isPlainObject(glow.at)) return;
    const path = Array.isArray(glow.at.path) ? glow.at.path : [];
    const offset = Number.isInteger(glow.at.offset) ? glow.at.offset : 0;
    const length = glow.height * glow.stride;
    if (!Number.isInteger(length) || length <= 0) return;
    let baseOff = 0;
    let cur = rowBytes;
    for (let i = 0; i < path.length; i++) {
      const slice = dfsChildAt(cur, path[i]);
      baseOff += slice.offset;
      cur = cur.subarray(slice.offset, slice.offset + slice.length);
    }
    if (offset < 0 || offset + length > cur.byteLength) {
      throw new Error('The versus glow picture does not fit inside the file.');
    }
    rowBytes.fill(0, baseOff + offset, baseOff + offset + length);
  }

  function dfsChildAt(bytes, index) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 ||
        bytes[0] !== 0x44 || bytes[1] !== 0x46 || bytes[2] !== 0x53 || bytes[3] !== 0x5F) {
      throw new Error('The model file is not in the expected package format.');
    }
    const count = readU32LE(bytes, 4);
    const tableEnd = 8 + count * 8;
    if (tableEnd > bytes.byteLength) {
      throw new Error('The model file directory is cut off.');
    }
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new Error(`Part ${index} is missing from the model file.`);
    }
    const entryOff = 8 + index * 8;
    const offset = readU32LE(bytes, entryOff);
    const length = readU32LE(bytes, entryOff + 4);
    if (offset < tableEnd || offset + length > bytes.byteLength) {
      throw new Error(`Part ${index} of the model file is outside the file.`);
    }
    return { offset, length };
  }

  function encodePortraitBytes(portrait, spec, slot) {
    if (!isPlainObject(portrait)) {
      throw new Error(`Custom slot ${slot} needs a portrait.`);
    }
    const colours = spec.colours;
    const width = spec.width;
    const height = spec.height;
    const expectedPixels = width * height;
    const expectedBytes = spec.bytes;

    if (!(portrait.palette instanceof Uint16Array) || portrait.palette.length !== colours) {
      throw new Error(`Custom slot ${slot} needs a portrait palette with ${colours} colours.`);
    }
    if (!(portrait.indices instanceof Uint8Array) || portrait.indices.length !== expectedPixels) {
      throw new Error(`Custom slot ${slot} needs a ${width} by ${height} portrait.`);
    }
    if (colours * 2 + expectedPixels !== expectedBytes) {
      throw new Error('This disc has an unexpected portrait size.');
    }

    const raw = new Uint8Array(expectedBytes);
    for (let i = 0; i < colours; i++) {
      writeU16LE(raw, i * 2, portrait.palette[i]);
    }
    raw.set(portrait.indices, colours * 2);
    return raw;
  }

  function packNameBytes(name, spec, slot) {
    if (!isPlainObject(name)) {
      throw new Error(`Custom slot ${slot} needs a name picture.`);
    }
    const { width, height, indices } = name;
    const maxW = spec.max[0];
    const maxH = spec.max[1];
    const widthStep = spec.width_step;

    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width <= 0 || height <= 0 || width > maxW || height > maxH) {
      throw new Error(`Custom slot ${slot}'s name picture (${width} by ${height}) must be within 1 to ${maxW} wide and 1 to ${maxH} tall.`);
    }
    if (width % widthStep !== 0) {
      throw new Error(`Custom slot ${slot}'s name picture width (${width}) must be a multiple of ${widthStep}.`);
    }
    if ((width * height) % 8 !== 0) {
      throw new Error(`Custom slot ${slot}'s name picture size (${width} by ${height}) must have a multiple of 8 pixels.`);
    }
    const pixelCount = width * height;
    if (!(indices instanceof Uint8Array) || indices.length !== pixelCount) {
      throw new Error(`Custom slot ${slot}'s name picture does not match its ${width} by ${height} size.`);
    }

    const packed = new Uint8Array(pixelCount / 2);
    for (let i = 0; i < packed.length; i++) {
      const left = indices[i * 2];
      const right = indices[i * 2 + 1];
      if (left > 15 || right > 15) {
        throw new Error(`Custom slot ${slot}'s name picture uses more than 16 colours.`);
      }
      packed[i] = (left & 0x0F) | ((right & 0x0F) << 4);
    }
    return { packed, width, height };
  }

  function readSplitTables(map, tableRowBytes, familyRowBytes) {
    const tableSpec = map.variants.table;
    const famSpec = map.variants.family_table;
    const totalEntries = tableSpec.count + map.variants.slot_data.table_room;
    if (tableSpec.at.offset + totalEntries * tableSpec.stride > tableRowBytes.byteLength) {
      throw new Error('The character select table is cut off.');
    }
    if (famSpec.at.offset + famSpec.count * famSpec.stride > familyRowBytes.byteLength) {
      throw new Error('The character family list is cut off.');
    }
    const entries = [];
    for (let i = 0; i < totalEntries; i++) {
      const off = tableSpec.at.offset + i * tableSpec.stride;
      entries.push(tableRowBytes.slice(off, off + 4));
    }
    const ff = famSpec.fields;
    const families = [];
    for (let i = 0; i < famSpec.count; i++) {
      const off = famSpec.at.offset + i * famSpec.stride;
      families.push({ first: familyRowBytes[off + ff.first], count: familyRowBytes[off + ff.count] });
    }
    return { entries, families };
  }

  function writeSplitTableEntries(map, tableRowBytes, entries) {
    const tableSpec = map.variants.table;
    const out = new Uint8Array(tableRowBytes);
    for (let i = 0; i < entries.length; i++) {
      out.set(entries[i], tableSpec.at.offset + i * tableSpec.stride);
    }
    return out;
  }

  function writeSplitFamilyEntries(map, familyRowBytes, families) {
    const famSpec = map.variants.family_table;
    const ff = famSpec.fields;
    const out = new Uint8Array(familyRowBytes);
    for (let i = 0; i < families.length; i++) {
      const off = famSpec.at.offset + i * famSpec.stride;
      out[off + ff.first] = families[i].first & 0xFF;
      out[off + ff.count] = families[i].count & 0xFF;
    }
    return out;
  }

  function buildDataRowWithHint(Slots, map, current, slots) {
    try {
      return Slots.buildDataRow(map, { current, slots });
    } catch (err) {
      if (err && typeof err.message === 'string' && /too large|room/i.test(err.message)) {
        throw new Error(`${err.message} A simpler portrait packs smaller.`);
      }
      throw err;
    }
  }

  function validateOptionalFile(value, label, slot) {
    if (value === undefined || value === null) return null;
    if (!(value instanceof Uint8Array) || value.byteLength === 0) {
      throw new Error(`The replacement ${label} for custom slot ${slot} is empty or invalid.`);
    }
    return value;
  }

  async function prepare(map, variants, opts) {
    if (!isPlainObject(opts)) {
      throw new Error('Could not prepare custom costumes because required options are missing.');
    }
    const { readRow, encodeLzb } = opts;
    if (typeof readRow !== 'function' || typeof encodeLzb !== 'function') {
      throw new Error('Could not prepare custom costumes because a required helper is missing.');
    }
    const Slots = resolveSlots(opts.slots);

    if (!Slots.support(map)) {
      throw new Error('This disc does not have custom costume slots.');
    }
    const problems = typeof Slots.checkSlots === 'function' ? Slots.checkSlots(map) : [];
    if (problems.length > 0) {
      throw new Error(problems[0]);
    }
    if (!Array.isArray(variants) || variants.length === 0) {
      throw new Error('Choose at least one custom costume to save.');
    }

    const slotData = map.variants.slot_data;
    const customSlots = map.variants.custom_slots;
    const families = map.variants.families;
    const tableSpec = map.variants.table;
    const famSpec = map.variants.family_table;

    if (!Array.isArray(families) || !isPlainObject(tableSpec) || !isPlainObject(famSpec)) {
      throw new Error('This disc map is missing its character tables.');
    }

    const slotByNumber = new Map();
    for (let i = 0; i < customSlots.length; i++) {
      slotByNumber.set(customSlots[i].slot, customSlots[i]);
    }
    const familyByObject = new Map();
    for (let i = 0; i < families.length; i++) {
      familyByObject.set(families[i].object, families[i]);
    }

    const hasVersusSupport = typeof Slots.versusSupport === 'function' && Slots.versusSupport(map);
    const seenSlots = new Set();
    const items = [];

    for (let i = 0; i < variants.length; i++) {
      const v = variants[i];
      if (!isPlainObject(v)) {
        throw new Error('Each custom costume entry must be an object.');
      }
      if (!Number.isInteger(v.slot) || !slotByNumber.has(v.slot)) {
        throw new Error(`Custom slot ${v.slot} does not exist on this disc.`);
      }
      if (seenSlots.has(v.slot)) {
        throw new Error(`Custom slot ${v.slot} is listed more than once.`);
      }
      seenSlots.add(v.slot);

      const slotInfo = slotByNumber.get(v.slot);
      if (slotInfo.used) {
        throw new Error(`Custom slot ${v.slot} is already in use.`);
      }

      const family = familyByObject.get(v.object);
      if (!family || !Array.isArray(family.variants)) {
        throw new Error(`The chosen dancer (${v.object}) was not found on this disc.`);
      }
      if (!Number.isInteger(v.variant) || v.variant < 0 || v.variant >= family.variants.length) {
        throw new Error(`The chosen base costume (${v.variant}) was not found for ${family.name || 'that dancer'}.`);
      }
      const base = family.variants[v.variant];
      if (!isPlainObject(base)) {
        throw new Error(`The chosen base costume (${v.variant}) was not found for ${family.name || 'that dancer'}.`);
      }
      if ((base.slot !== undefined && base.slot !== null) ||
          (Number.isInteger(base.flags) && (base.flags & slotData.flag) !== 0)) {
        throw new Error('A custom slot cannot be used as a base costume.');
      }
      if (!isPlainObject(base.files) || !Array.isArray(base.files.texture) || base.files.texture.length < 2 ||
          !Array.isArray(base.files.model) || base.files.model.length < 2) {
        throw new Error('The chosen base costume has no files to copy from.');
      }

      let files = {};
      if (v.files !== undefined && v.files !== null) {
        if (!isPlainObject(v.files)) {
          throw new Error(`Custom slot ${v.slot}'s replacement files must be an object.`);
        }
        files = {
          tex1: validateOptionalFile(v.files.tex1, 'first texture', v.slot),
          tex2: validateOptionalFile(v.files.tex2, 'second texture', v.slot),
          model1: validateOptionalFile(v.files.model1, 'first model', v.slot),
          model2: validateOptionalFile(v.files.model2, 'second model', v.slot),
        };
      }

      let versus = null;
      if (v.versus !== undefined && v.versus !== null) {
        if (!Array.isArray(v.versus) || v.versus.length !== 2) {
          throw new Error(`Custom slot ${v.slot}'s versus screen changes must have two sides.`);
        }
        const sides = [null, null];
        for (let side = 0; side < 2; side++) {
          const spec = v.versus[side];
          if (spec === undefined || spec === null) continue;
          if (!isPlainObject(spec)) {
            throw new Error(`Custom slot ${v.slot}'s player ${side + 1} versus screen change must be an object.`);
          }
          const picture = spec.picture === undefined ? null : spec.picture;
          const name = spec.name === undefined ? null : spec.name;
          if (picture !== null && !isPlainObject(picture)) {
            throw new Error(`Custom slot ${v.slot}'s player ${side + 1} versus picture must be an object.`);
          }
          if (name !== null && !isPlainObject(name)) {
            throw new Error(`Custom slot ${v.slot}'s player ${side + 1} versus name must be an object.`);
          }
          if (picture !== null || name !== null) {
            sides[side] = { picture, name };
          }
        }
        if (sides[0] !== null || sides[1] !== null) {
          if (!hasVersusSupport) {
            throw new Error('This disc does not support custom versus screen files.');
          }
          if (base.files.versus_shown === false) {
            throw new Error(`${family.name || 'This dancer'} only shows letters on the versus screen, so versus pictures cannot be added.`);
          }
          if (!Array.isArray(base.files.versus) || base.files.versus.length !== 2 ||
              !Number.isInteger(base.files.versus[0]) || base.files.versus[0] < 0 ||
              !Number.isInteger(base.files.versus[1]) || base.files.versus[1] < 0) {
            throw new Error('The chosen base costume has no versus screen files to copy from.');
          }
          versus = sides;
        }
      }

      const rawPortrait = encodePortraitBytes(v.portrait, slotData.portrait, v.slot);
      const packedName = packNameBytes(v.name, slotData.name, v.slot);

      items.push({
        slot: v.slot,
        object: v.object,
        variant: v.variant,
        familyName: family.name || '',
        slotInfo,
        base,
        files,
        versus,
        versusRows: [null, null],
        rawPortrait,
        packedName: packedName.packed,
        nameWidth: packedName.width,
        nameHeight: packedName.height,
        packedPortrait: null,
        entryRows: null,
      });
    }

    items.sort((a, b) => a.slot - b.slot);

    const rowCache = new Map();
    async function getRow(row) {
      if (rowCache.has(row)) return rowCache.get(row);
      const data = await readRow(row);
      if (!(data instanceof Uint8Array)) {
        throw new Error(`Could not read file ${row} from the disc.`);
      }
      rowCache.set(row, data);
      return data;
    }

    const currentDataRow = await getRow(slotData.row);
    const existingSlots = Slots.readDataRow(map, currentDataRow);
    const existingSlotSet = new Set(existingSlots.map((s) => s.slot));
    for (let i = 0; i < items.length; i++) {
      if (existingSlotSet.has(items[i].slot)) {
        throw new Error(`Custom slot ${items[i].slot} is already in use.`);
      }
    }

    // Pack portraits and verify the data row has enough room before building files.
    const dummyEntry = new Uint8Array([1, 0, 1, 0]);
    const dummyEntries = {
      tex1: dummyEntry,
      tex2: dummyEntry,
      model1: dummyEntry,
      ending_model: dummyEntry,
      model2: dummyEntry,
    };
    const dummyNewSlots = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const packed = await encodeLzb(item.rawPortrait);
      if (!(packed instanceof Uint8Array) || packed.byteLength === 0) {
        throw new Error(`The portrait for custom slot ${item.slot} could not be packed. A simpler portrait packs smaller.`);
      }
      item.packedPortrait = new Uint8Array(packed);
      const dummySlot = {
        slot: item.slot,
        portrait: item.packedPortrait,
        name: item.packedName,
        width: item.nameWidth,
        height: item.nameHeight,
        entries: dummyEntries,
      };
      if (hasVersusSupport) {
        dummySlot.versus = [
          item.versus && item.versus[0] ? dummyEntry : null,
          item.versus && item.versus[1] ? dummyEntry : null,
        ];
      }
      dummyNewSlots.push(dummySlot);
    }

    buildDataRowWithHint(Slots, map, currentDataRow, existingSlots.concat(dummyNewSlots));

    // Build all file rows for every variant.
    let Identity = null;
    const rows = new Map();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const { base, files, slotInfo } = item;
      const sameModel = base.files.model[0] === base.files.model[1];

      const tex1 = files.tex1 || await getRow(base.files.texture[0]);
      const tex2 = files.tex2 || await getRow(base.files.texture[1]);
      const model1 = files.model1 || await getRow(base.files.model[0]);

      let model2 = null;
      if (sameModel) {
        if (files.model2) {
          if (!bytesEqual(files.model2, model1)) {
            throw new Error('This base costume uses one model for both players, so a different second model cannot be given.');
          }
        }
      } else {
        model2 = files.model2 || await getRow(base.files.model[1]);
      }

      let ending = null;
      if (base.files.ending !== null && base.files.ending !== undefined) {
        const baseEndingRow = await getRow(base.files.ending.row);
        const baseModelRow = await getRow(base.files.model[0]);
        ending = Slots.buildEnding({
          endingRow: baseEndingRow,
          modelRow: baseModelRow,
          newModel: model1,
          fromModel: base.files.ending.from_model,
          childAt: dfsChildAt,
        });
      }

      const plan = Slots.planFiles(map, {
        slot: item.slot,
        object: item.object,
        variant: item.variant,
        tex1,
        tex2,
        model1,
        model2,
        ending,
      });
      for (let p = 0; p < plan.length; p++) {
        rows.set(plan[p].row, plan[p].bytes);
      }

      if (item.versus) {
        if (!Identity) Identity = resolveIdentity(opts.identity);
        for (let side = 0; side < 2; side++) {
          const sideSpec = item.versus[side];
          if (!sideSpec) continue;
          const sideNum = side + 1;
          const baseRow = base.files.versus[side];
          const baseBytes = await getRow(baseRow);
          const picEdits = [];
          let portraitPic = null;
          if (sideSpec.picture !== null) {
            portraitPic = findVersusPicture(map, 'vs-portrait', sideNum, baseRow, item.object);
            if (!portraitPic) {
              throw new Error(`Could not find the player ${sideNum} versus picture for ${item.familyName || 'this dancer'}.`);
            }
            picEdits.push({
              id: portraitPic.id,
              indices: sideSpec.picture.indices,
              palettes: sideSpec.picture.palettes,
            });
          }
          if (sideSpec.name !== null) {
            const namePic = findVersusPicture(map, 'vs-name', sideNum, baseRow, item.object);
            if (!namePic) {
              throw new Error(`Could not find the player ${sideNum} versus name for ${item.familyName || 'this dancer'}.`);
            }
            picEdits.push({
              id: namePic.id,
              indices: sideSpec.name.indices,
              palettes: sideSpec.name.palettes,
            });
          }
          const applied = await Identity.apply(map, { pictures: picEdits }, {
            readRow: async (r) => (r === baseRow ? baseBytes.slice() : (await getRow(r)).slice()),
          });
          const outBytes = applied && applied.rows && applied.rows.has(baseRow)
            ? applied.rows.get(baseRow).slice()
            : baseBytes.slice();
          if (portraitPic && Array.isArray(portraitPic.glow)) {
            for (let g = 0; g < portraitPic.glow.length; g++) {
              const glow = portraitPic.glow[g];
              if (isPlainObject(glow) && isPlainObject(glow.at) &&
                  (glow.at.row === undefined || glow.at.row === null || glow.at.row === baseRow)) {
                clearGlowPixels(outBytes, glow);
              }
            }
          }
          const slotVersusRow = slotInfo.versus.rows[side];
          rows.set(slotVersusRow, outBytes);
          item.versusRows[side] = slotVersusRow;
        }
      }

      item.entryRows = {
        tex1: slotInfo.files.tex1,
        tex2: slotInfo.files.tex2,
        model1: slotInfo.files.model1,
        ending_model: ending !== null ? slotInfo.files.ending_model : slotInfo.files.model1,
        model2: sameModel ? slotInfo.files.model1 : slotInfo.files.model2,
      };
    }

    // Update the character select variant and family tables in ascending slot order.
    const sameTableRow = tableSpec.at.row === famSpec.at.row;
    let tableRowBytes;
    let familyRowBytes;
    let tables;
    if (sameTableRow) {
      tableRowBytes = await getRow(tableSpec.at.row);
      tables = Slots.readTables(map, tableRowBytes);
    } else {
      tableRowBytes = await getRow(tableSpec.at.row);
      familyRowBytes = await getRow(famSpec.at.row);
      tables = readSplitTables(map, tableRowBytes, familyRowBytes);
    }

    // The disc may already hold filled slots that the map does not list, so the map's numbers are
    // matched through the disc's own costumes: the n-th one without the custom flag.
    const tf = tableSpec.fields;
    const presentIndices = tables.families.map((f, object) => {
      const own = [];
      for (let k = 0; k < f.count; k++) {
        if ((tables.entries[f.first + k][tf.flags] & slotData.flag) === 0) own.push(k);
      }
      const family = familyByObject.get(object);
      if (!family || !Array.isArray(family.variants)) return own;
      let next = 0;
      return family.variants.map((v) => (
        (v.slot !== undefined && v.slot !== null) || (v.flags & slotData.flag) !== 0 ? -1 : own[next++]));
    });

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const famList = presentIndices[item.object];
      const presentVariant = famList[item.variant];
      const fam = tables.families[item.object];
      if (!Number.isInteger(presentVariant)) {
        throw new Error('The costumes on this disc do not match its list, so no custom costume can be added.');
      }
      const baseIdentity = tables.entries[fam.first + presentVariant][tf.identity];
      let lastSame = -1;
      for (let k = 0; k < fam.count; k++) {
        if (tables.entries[fam.first + k][tf.identity] === baseIdentity) lastSame = k;
      }
      const insertLocal = lastSame + 1;

      tables = Slots.addVariant(map, tables, {
        slot: item.slot,
        object: item.object,
        variant: presentVariant,
      });

      for (let k = 0; k < famList.length; k++) {
        if (famList[k] >= insertLocal) famList[k] += 1;
      }
    }

    if (sameTableRow) {
      rows.set(tableSpec.at.row, Slots.writeTables(map, tableRowBytes, tables));
    } else {
      rows.set(tableSpec.at.row, writeSplitTableEntries(map, tableRowBytes, tables.entries));
      rows.set(famSpec.at.row, writeSplitFamilyEntries(map, familyRowBytes, tables.families));
    }

    function finish(entryOfRow) {
      if (typeof entryOfRow !== 'function') {
        throw new Error('Could not finish custom costume data because the row lookup is missing.');
      }
      const finalNewSlots = items.map((item) => {
        const entries = {};
        for (let k = 0; k < KINDS.length; k++) {
          const kind = KINDS[k];
          entries[kind] = entryOfRow(item.entryRows[kind]);
        }
        const finalSlot = {
          slot: item.slot,
          portrait: item.packedPortrait,
          name: item.packedName,
          width: item.nameWidth,
          height: item.nameHeight,
          entries,
        };
        if (hasVersusSupport) {
          finalSlot.versus = [
            item.versusRows[0] !== null ? entryOfRow(item.versusRows[0]) : null,
            item.versusRows[1] !== null ? entryOfRow(item.versusRows[1]) : null,
          ];
        }
        return finalSlot;
      });
      return buildDataRowWithHint(Slots, map, currentDataRow, existingSlots.concat(finalNewSlots));
    }

    return {
      rows,
      dataRow: slotData.row,
      finish,
    };
  }

  return {
    prepare,
  };
});
