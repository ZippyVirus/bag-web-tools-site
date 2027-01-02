/* Bulk asset source builders, planner, and streaming exporter; no DOM. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BulkAssets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const CATEGORIES = Object.freeze([
    Object.freeze({ id: 'models', title: 'Models', what: '.glb with textures' }),
    Object.freeze({ id: 'animations', title: 'Animations', what: '.glb with textures and every clip' }),
    Object.freeze({ id: 'stages', title: 'Stages', what: '.glb with textures, standing still' }),
    Object.freeze({ id: 'textures', title: 'Textures', what: '.png' }),
    Object.freeze({ id: 'moves', title: 'Moves', what: '.json with clip slots and move names per dancer' }),
    Object.freeze({ id: 'songs', title: 'Songs', what: '.wav' }),
    Object.freeze({ id: 'original', title: 'Original', what: 'files exactly as the game stores them' }),
  ]);

  const GAMES = Object.freeze([
    Object.freeze({ id: 'bag1', title: 'Bust a Groove' }),
    Object.freeze({ id: 'bag2', title: 'Bust a Groove 2' }),
    Object.freeze({ id: 'ds2001', title: 'Dance Summit 2001' }),
  ]);

  const MAX_DEPTH = 8;
  const RAW_SECTOR_SIZE = 2352;
  const XA_BODY_SIZE = 2336;
  const SUBHEADER_OFF = 16;
  const SUBMODE_AUDIO_FORM2 = 0x24;
  const MAX_CHUNK_SECTORS = Math.floor((4 * 1024 * 1024) / RAW_SECTOR_SIZE);
  const CE_OMITTED_NOTE = 'Content made for the Community Edition is left out. You can view it in Character Editor.';
  const CE_STAGES_NOTE = 'Stages made for the Community Edition are left out. You can view them in the Stage Editor.';
  const enc = new TextEncoder();

  function resolveDep(deps, name, globalName, modPath) {
    if (deps && Object.prototype.hasOwnProperty.call(deps, name)) return deps[name];
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function' && modPath) {
      try { return require(modPath); } catch (_err) { return null; }
    }
    return null;
  }

  function resolveDeps(deps) {
    return {
      BustPackage: resolveDep(deps, 'BustPackage', 'BustPackage', './bust-package.js'),
      BAG2Model: resolveDep(deps, 'BAG2Model', 'BAG2Model', './bag2-model.js'),
      CostumeExport: resolveDep(deps, 'CostumeExport', 'CostumeExport', './costume-export.js'),
      Bag1Model: resolveDep(deps, 'Bag1Model', 'Bag1Model', './bag1-model.js'),
      Ds2001Model: resolveDep(deps, 'Ds2001Model', 'Ds2001Model', './ds2001-model.js'),
      Bag1Stage: resolveDep(deps, 'Bag1Stage', 'Bag1Stage', './bag1-stage.js'),
      CostumeClips: resolveDep(deps, 'CostumeClips', 'CostumeClips', './costume-clips.js'),
      StageExport: resolveDep(deps, 'StageExport', 'StageExport', './stage-export.js'),
      SongDisc: resolveDep(deps, 'SongDisc', 'SongDisc', './song-disc.js'),
      XaAdpcm: resolveDep(deps, 'XaAdpcm', 'XaAdpcm', '../xa-adpcm.js'),
    };
  }

  function u16(b, o) {
    return b[o] | (b[o + 1] << 8);
  }

  function u32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function magic4(b) {
    if (!b || b.byteLength < 4) return '';
    return String.fromCharCode(b[0], b[1], b[2], b[3]);
  }

  function bytesEqual(a, b) {
    if (a === b) return true;
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function pad4(n) {
    return String(n).padStart(4, '0');
  }

  // Fast 64-bit pair hash (FNV-1a + DJB2) for TIM deduplication, backed by exact byte checks.
  function hashKey(bytes) {
    let h1 = 0x811c9dc5;
    let h2 = 5381;
    for (let i = 0; i < bytes.byteLength; i++) {
      const v = bytes[i];
      h1 ^= v;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = (((h2 << 5) + h2) ^ v) >>> 0;
    }
    return `${bytes.byteLength}:${h1.toString(16)}:${h2.toString(16)}`;
  }

  function isDuplicateTim(seenMap, bytes) {
    const key = hashKey(bytes);
    let bucket = seenMap.get(key);
    if (!bucket) {
      seenMap.set(key, [bytes]);
      return false;
    }
    for (let i = 0; i < bucket.length; i++) {
      if (bytesEqual(bucket[i], bytes)) return true;
    }
    bucket.push(bytes);
    return false;
  }

  function buildDfs(items) {
    const count = items.length;
    let pos = 8 + 8 * count;
    const offsets = new Array(count);
    for (let i = 0; i < count; i++) {
      pos = (pos + 3) & ~3;
      offsets[i] = pos;
      pos += items[i].byteLength;
    }
    const out = new Uint8Array(pos);
    out[0] = 0x44; out[1] = 0x46; out[2] = 0x53; out[3] = 0x5f; // DFS_
    const dv = new DataView(out.buffer);
    dv.setUint32(4, count, true);
    for (let i = 0; i < count; i++) {
      dv.setUint32(8 + 8 * i, offsets[i], true);
      dv.setUint32(12 + 8 * i, items[i].byteLength, true);
      out.set(items[i], offsets[i]);
    }
    return out;
  }

  function isTimHeader(b) {
    if (!b || b.byteLength < 8) return false;
    if (u32(b, 0) !== 0x10) return false;
    const flags = u32(b, 4);
    const pmode = flags & 7;
    if (pmode > 3) return false;
    if ((flags & ~0x0f) !== 0) return false;
    return true;
  }

  function parseDirectTim(b) {
    const flags = u32(b, 4);
    const pmode = flags & 3;
    const hasClut = (flags & 8) !== 0;
    let imgOff = 8;
    if (hasClut) {
      if (b.byteLength < 12) throw new Error('Truncated TIM CLUT header');
      imgOff = 8 + u32(b, 8);
    }
    if (imgOff + 12 > b.byteLength) throw new Error('Truncated TIM image header');
    const widthWords = u16(b, imgOff + 8);
    const height = u16(b, imgOff + 10);
    const start = imgOff + 12;
    const byteLen = widthWords * height * 2;
    if (widthWords <= 0 || height <= 0 || start + byteLen > b.byteLength) {
      throw new Error('Truncated TIM pixel data');
    }
    if (pmode === 2) {
      const width = widthWords;
      return { direct: 16, width, height, start, stride: widthWords * 2, raw: b };
    }
    const stride = widthWords * 2;
    const width = Math.floor(stride / 3);
    if (width <= 0) throw new Error('Invalid 24-bit TIM width');
    return { direct: 24, width, height, start, stride, raw: b };
  }

  function directTimToRgba(info) {
    const { direct, width, height, start, stride, raw } = info;
    const rgba = new Uint8Array(width * height * 4);
    if (direct === 16) {
      for (let y = 0; y < height; y++) {
        const rowOff = start + y * stride;
        for (let x = 0; x < width; x++) {
          const c = u16(raw, rowOff + x * 2);
          const d = (y * width + x) * 4;
          rgba[d] = Math.floor((c & 31) * 255 / 31);
          rgba[d + 1] = Math.floor(((c >>> 5) & 31) * 255 / 31);
          rgba[d + 2] = Math.floor(((c >>> 10) & 31) * 255 / 31);
          rgba[d + 3] = c === 0 ? 0 : 255;
        }
      }
    } else {
      for (let y = 0; y < height; y++) {
        const rowOff = start + y * stride;
        for (let x = 0; x < width; x++) {
          const s = rowOff + x * 3;
          const d = (y * width + x) * 4;
          rgba[d] = raw[s];
          rgba[d + 1] = raw[s + 1];
          rgba[d + 2] = raw[s + 2];
          rgba[d + 3] = 255;
        }
      }
    }
    return rgba;
  }

  function collectTims(buf, opts) {
    const { BustPackage, BAG2Model, prefix, seenTims, items, onRowError, allow = null, onOmitted = null } = opts;
    let rowErrored = false;
    function noteError(msg) {
      if (!rowErrored) {
        rowErrored = true;
        onRowError(msg);
      }
    }

    function walk(data, members, depth, source) {
      if (!data || data.byteLength === 0) return;

      let info = null;
      try {
        info = BustPackage.identify(data);
      } catch (err) {
        noteError(err && err.message ? err.message : String(err));
        return;
      }

      if (info && info.compression) {
        if (depth >= MAX_DEPTH) return;
        let dec;
        try {
          dec = BustPackage.decompress(data);
        } catch (err) {
          noteError(err && err.message ? err.message : String(err));
          return;
        }
        walk(dec, members, depth + 1, source || data);
        return;
      }

      const m = magic4(data);
      if (m === 'DF2_' || m === 'DFS_' || m === 'DFS\0') {
        if (depth >= MAX_DEPTH) return;
        let entries;
        try {
          entries = BustPackage.directory(data);
        } catch (err) {
          noteError(err && err.message ? err.message : String(err));
          return;
        }
        if (entries) {
          for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (e.size > 0) walk(e.data, members.concat(e.index), depth + 1, source);
          }
        }
        return;
      }

      if (isTimHeader(data)) {
        const flags = u32(data, 4);
        const pmode = flags & 3;
        const hasClut = (flags & 8) !== 0;
        const memberStr = members.length ? members.map(pad2).join('-') : '00';

        if ((pmode === 0 || pmode === 1) && hasClut) {
          let parsed;
          try {
            parsed = BAG2Model.parseTim(data);
          } catch (err) {
            noteError(err && err.message ? err.message : String(err));
            return;
          }
          if (!parsed || parsed.clutRows <= 0 || parsed.width <= 0 || parsed.height <= 0) return;
          if (allow && !allow(data, source)) {
            if (onOmitted) onOmitted();
            return;
          }
          if (isDuplicateTim(seenTims, data)) return;
          for (let p = 0; p < parsed.clutRows; p++) {
            items.push({
              path: `${prefix}/texture ${memberStr} palette ${pad2(p)}.png`,
              timBytes: data,
              paletteRow: p,
              direct: false,
            });
          }
        } else if (pmode === 2 || pmode === 3) {
          try {
            parseDirectTim(data);
          } catch (err) {
            noteError(err && err.message ? err.message : String(err));
            return;
          }
          if (allow && !allow(data, source)) {
            if (onOmitted) onOmitted();
            return;
          }
          if (isDuplicateTim(seenTims, data)) return;
          items.push({
            path: `${prefix}/texture ${memberStr}.png`,
            timBytes: data,
            paletteRow: 0,
            direct: true,
          });
        }
      }
    }

    walk(buf, [], 0, null);
  }

  function encodeTextureItem(item, d) {
    if (item.direct) {
      const info = parseDirectTim(item.timBytes);
      const rgba = directTimToRgba(info);
      return d.CostumeExport.encodePngRgba(rgba, info.width, info.height);
    }
    const tim = d.BAG2Model.parseTim(item.timBytes);
    const rgba = d.BAG2Model.timRgba(tim, item.paletteRow);
    return d.CostumeExport.encodePngRgba(rgba, tim.width, tim.height);
  }

  function encodeWavPcm16(left, right, sampleRate) {
    const samples = left.length;
    const dataBytes = samples * 4;
    const out = new Uint8Array(44 + dataBytes);
    const dv = new DataView(out.buffer);
    out.set(enc.encode('RIFF'), 0);
    dv.setUint32(4, 36 + dataBytes, true);
    out.set(enc.encode('WAVE'), 8);
    out.set(enc.encode('fmt '), 12);
    dv.setUint32(16, 16, true); // PCM fmt chunk size
    dv.setUint16(20, 1, true); // PCM format
    dv.setUint16(22, 2, true); // stereo
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * 4, true);
    dv.setUint16(32, 4, true); // block align
    dv.setUint16(34, 16, true); // bits per sample
    out.set(enc.encode('data'), 36);
    dv.setUint32(40, dataBytes, true);
    let p = 44;
    for (let i = 0; i < samples; i++) {
      dv.setInt16(p, left[i], true);
      dv.setInt16(p + 2, right[i], true);
      p += 4;
    }
    return out;
  }

  function normalizeDiscPath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/;\d+$/, '').toUpperCase();
  }

  async function readSourceSlice(source, start, end) {
    if (source instanceof Uint8Array) return source.subarray(start, end);
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function readXaChannelSectors(disc, path, channel) {
    const norm = normalizeDiscPath(path);
    const chunks = [];
    let totalBytes = 0;

    if (disc && disc._internal && disc._internal.source) {
      const byPath = disc._internal.filesByPath;
      const entry = (byPath && byPath.get(norm)) ||
        (Array.isArray(disc.files) && disc.files.find(f => normalizeDiscPath(f.path) === norm));
      if (!entry) throw new Error(`File not found in disc image: ${path}`);
      let remaining = entry.sectors;
      let curLba = entry.lba;
      while (remaining > 0) {
        const batch = Math.min(remaining, MAX_CHUNK_SECTORS);
        const raw = await readSourceSlice(
          disc._internal.source,
          curLba * RAW_SECTOR_SIZE,
          (curLba + batch) * RAW_SECTOR_SIZE
        );
        for (let i = 0; i < batch; i++) {
          const base = i * RAW_SECTOR_SIZE;
          const ch = raw[base + SUBHEADER_OFF + 1];
          const sm = raw[base + SUBHEADER_OFF + 2];
          if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === channel) {
            chunks.push(raw.slice(base + SUBHEADER_OFF, base + RAW_SECTOR_SIZE));
            totalBytes += XA_BODY_SIZE;
          }
        }
        curLba += batch;
        remaining -= batch;
      }
    } else if (disc && typeof disc.readFile === 'function') {
      const raw = await disc.readFile(path);
      if (raw instanceof Uint8Array && raw.byteLength > 0) {
        if (raw.byteLength % RAW_SECTOR_SIZE === 0) {
          const count = raw.byteLength / RAW_SECTOR_SIZE;
          for (let i = 0; i < count; i++) {
            const base = i * RAW_SECTOR_SIZE;
            const ch = raw[base + SUBHEADER_OFF + 1];
            const sm = raw[base + SUBHEADER_OFF + 2];
            if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === channel) {
              chunks.push(raw.subarray(base + SUBHEADER_OFF, base + RAW_SECTOR_SIZE));
              totalBytes += XA_BODY_SIZE;
            }
          }
        } else if (raw.byteLength % XA_BODY_SIZE === 0) {
          const count = raw.byteLength / XA_BODY_SIZE;
          for (let i = 0; i < count; i++) {
            const base = i * XA_BODY_SIZE;
            const ch = raw[base + 1];
            const sm = raw[base + 2];
            if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === channel) {
              chunks.push(raw.subarray(base, base + XA_BODY_SIZE));
              totalBytes += XA_BODY_SIZE;
            }
          }
        }
      }
    }

    const out = new Uint8Array(totalBytes);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], off);
      off += chunks[i].byteLength;
    }
    return out;
  }

  function extForRow(bytes) {
    const m = magic4(bytes);
    if (m === 'DF2_' || m === 'DFS_' || m === 'DFS\0' || m === 'DFS\x01') return 'dfs';
    if (isTimHeader(bytes)) return 'tim';
    return 'bin';
  }

  function countMotionClips(bank) {
    if (!bank || bank.byteLength < 4) return 0;
    let count = 0;
    let o = 0;
    while (o + 4 <= bank.byteLength) {
      const sz = u32(bank, o);
      if (!sz) break;
      count++;
      o += 4 + sz;
    }
    return count;
  }

  function uniqueDancerNames(characters) {
    const counts = new Map();
    for (const ch of characters) {
      const key = String(ch.name || '').toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const used = new Map();
    return characters.map(ch => {
      const base = ch.name || `Dancer ${ch.id}`;
      const key = base.toLowerCase();
      if (counts.get(key) <= 1) return base;
      const n = (used.get(key) || 0) + 1;
      used.set(key, n);
      return ch.id !== undefined ? `${base} (id ${ch.id})` : `${base} (${n})`;
    });
  }

  function extractGlb(res) {
    if (res instanceof Uint8Array) return res;
    if (res && res.glb instanceof Uint8Array) return res.glb;
    return null;
  }

  function fromArchive({ bust2, exe = null, disc = null, catalog = null, edition = '', guard = null, deps = null } = {}) {
    const d = resolveDeps(deps);
    const locked = Boolean(guard && guard.locked);
    const notes = [];
    const noteSet = new Set();
    const noteCategory = new Map();
    // A note about one category is shown only with a download that has this category.
    function addNote(msg, category) {
      if (!msg) return;
      if (noteSet.has(msg)) {
        if (category && noteCategory.has(msg)) {
          const prev = noteCategory.get(msg);
          if (prev instanceof Set) {
            prev.add(category);
          } else if (prev !== category) {
            noteCategory.set(msg, new Set([prev, category]));
          }
        } else if (!category) {
          noteCategory.delete(msg);
        }
        return;
      }
      noteSet.add(msg);
      if (category) noteCategory.set(msg, category);
      notes.push(msg);
    }

    const hiddenSet = new Set(
      catalog && Array.isArray(catalog.hidden_rows)
        ? catalog.hidden_rows.filter(r => Number.isInteger(r))
        : []
    );
    const hasHidden = hiddenSet.size > 0;
    if (hasHidden) {
      // Never print hidden row numbers or names; keep the note generic.
      addNote('Some files are left out because this site does not list them.');
    }

    function costumeUsesHidden(cos) {
      if (!hasHidden) return false;
      const sides = Array.isArray(cos && cos.sides) ? cos.sides : [];
      return sides.some(s => s && (hiddenSet.has(s.model_row) || hiddenSet.has(s.overlay_row)));
    }

    let dirEntries = null;
    function getDir() {
      if (!dirEntries) {
        dirEntries = bust2 ? (d.BustPackage.directory(bust2) || []) : [];
      }
      return dirEntries;
    }

    function rowBytes(r) {
      const entries = getDir();
      if (!Number.isInteger(r) || r < 0 || r >= entries.length) return null;
      return entries[r].data;
    }

    // Build synchronous model, animation, and move lists from catalog.
    const modelItems = [];
    const animItems = [];
    const moveItems = [];

    if (catalog && Array.isArray(catalog.characters)) {
      const dancerNames = uniqueDancerNames(catalog.characters);
      const hasClips = Boolean(d.CostumeClips);
      if (!hasClips) {
        addNote('Animations skipped: CostumeClips module is missing.', 'animations');
      }

      for (let i = 0; i < catalog.characters.length; i++) {
        const ch = catalog.characters[i];
        const dName = dancerNames[i];
        const costumes = Array.isArray(ch.costumes) ? ch.costumes : [];
        const visibleCostumes = [];
        for (let ci = 0; ci < costumes.length; ci++) {
          const cos = costumes[ci];
          if (costumeUsesHidden(cos)) continue;
          const sides = Array.isArray(cos.sides) ? cos.sides : [];
          if (!locked || sides.some(s => s && guard.costumeOk(rowBytes(s.model_row), rowBytes(s.overlay_row)))) {
            visibleCostumes.push(cos);
          } else {
            addNote(CE_OMITTED_NOTE, 'moves');
          }
          const s0 = sides[0];
          const s1 = sides[1];
          if (!s0) continue;

          const basePath = `${dName}/${dName} - ${cos.label}`;
          const p1Item = {
            path: `${basePath}.glb`,
            modelRow: s0.model_row,
            texRow: s0.overlay_row,
            slotMap: cos.slot_map || null,
            dancer: dName,
            label: cos.label,
          };
          if (!locked || guard.costumeOk(rowBytes(p1Item.modelRow), rowBytes(p1Item.texRow))) {
            modelItems.push(p1Item);
          } else {
            addNote(CE_OMITTED_NOTE, 'models');
          }

          let p2Item = null;
          if (s1 && Number.isInteger(s1.model_row) && Number.isInteger(s1.overlay_row)) {
            const diffModel = s1.model_row !== s0.model_row &&
              !bytesEqual(rowBytes(s0.model_row), rowBytes(s1.model_row));
            const diffTex = s1.overlay_row !== s0.overlay_row &&
              !bytesEqual(rowBytes(s0.overlay_row), rowBytes(s1.overlay_row));
            if (diffModel || diffTex) {
              p2Item = {
                path: `${basePath} (player 2).glb`,
                modelRow: s1.model_row,
                texRow: s1.overlay_row,
                slotMap: cos.slot_map || null,
                dancer: dName,
                label: cos.label,
              };
              if (!locked || guard.costumeOk(rowBytes(p2Item.modelRow), rowBytes(p2Item.texRow))) {
                modelItems.push(p2Item);
              } else {
                addNote(CE_OMITTED_NOTE, 'models');
              }
            }
          }

          if (hasClips) {
            if (Array.isArray(cos.slot_map) && cos.slot_map.length > 0) {
              if (!locked || guard.costumeOk(rowBytes(p1Item.modelRow), rowBytes(p1Item.texRow), { animations: true })) {
                animItems.push(p1Item);
              } else {
                addNote(CE_OMITTED_NOTE, 'animations');
              }
              if (p2Item) {
                if (!locked || guard.costumeOk(rowBytes(p2Item.modelRow), rowBytes(p2Item.texRow), { animations: true })) {
                  animItems.push(p2Item);
                } else {
                  addNote(CE_OMITTED_NOTE, 'animations');
                }
              }
            } else {
              addNote(`Animations skipped for ${dName} - ${cos.label}: no slot_map.`, 'animations');
            }
          }
        }
        if (visibleCostumes.length > 0) {
          moveItems.push({ path: `${dName}.json`, character: ch, costumes: visibleCostumes, dancer: dName });
        }
      }
    }

    const stageItems = listStages();
    let textureItems = null;
    let songItems = null;
    let originalItems = null;

    function stageMembers(row) {
      return (d.BustPackage.directory(rowBytes(row)) || []).map(e => e.data);
    }

    function stageAllowed(stage) {
      try {
        return d.StageExport.drawnMembers(stage, stageMembers(stage.row)).every(b => guard.fileOk(b));
      } catch (_err) {
        return false;
      }
    }

    function listStages() {
      const stages = catalog && Array.isArray(catalog.stages) && d.StageExport ? catalog.stages : [];
      const items = [];
      for (const stage of stages) {
        if (!stage || !rowBytes(stage.row) || hiddenSet.has(stage.row)) continue;
        if (locked && !stageAllowed(stage)) {
          addNote(CE_STAGES_NOTE, 'stages');
          continue;
        }
        items.push({ path: `${stage.name}.glb`, stage });
      }
      return items;
    }

    function buildRowOwnerMap() {
      const owners = new Map();
      if (!catalog) return owners;
      if (Array.isArray(catalog.characters)) {
        const dancerNames = uniqueDancerNames(catalog.characters);
        for (let i = 0; i < catalog.characters.length; i++) {
          const ch = catalog.characters[i];
          const dName = dancerNames[i];
          for (const cos of ch.costumes || []) {
            if (costumeUsesHidden(cos)) continue;
            for (const s of cos.sides || []) {
              if (Number.isInteger(s.overlay_row) && !hiddenSet.has(s.overlay_row) && !owners.has(s.overlay_row)) {
                owners.set(s.overlay_row, `${dName}/${cos.label} ${s.side || 'P1'}`);
              }
            }
          }
        }
      }
      if (Array.isArray(catalog.stages)) {
        for (const st of catalog.stages) {
          if (st && Number.isInteger(st.row) && !hiddenSet.has(st.row) && !owners.has(st.row)) {
            owners.set(st.row, `Stages/${st.name}`);
          }
        }
      }
      return owners;
    }

    function ensureOriginal() {
      if (originalItems !== null) return originalItems;
      originalItems = [];
      const entries = getDir();
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.size > 0 && !hiddenSet.has(e.index)) {
          if (locked && !guard.fileOk(e.data)) {
            addNote(CE_OMITTED_NOTE, 'original');
            continue;
          }
          originalItems.push({
            path: `Row ${pad4(e.index)}.${extForRow(e.data)}`,
            size: e.size,
            row: e.index,
            isExe: false,
          });
        }
      }
      if (exe instanceof Uint8Array && !hasHidden) {
        if (locked) {
          addNote(CE_OMITTED_NOTE, 'original');
        } else {
          let exeName = 'SLUS_011.59';
          if (disc && Array.isArray(disc.files)) {
            const found = disc.files.find(f => /^SL[A-Z]{2}_\d+\.\d+$/i.test(normalizeDiscPath(f.path)));
            if (found) exeName = normalizeDiscPath(found.path);
          }
          originalItems.push({
            path: exeName,
            size: exe.byteLength,
            isExe: true,
          });
        }
      }
      return originalItems;
    }

    async function prepare(category, onProgress) {
      if (category === 'textures') {
        if (textureItems !== null) return;
        textureItems = [];
        const entries = getDir();
        const owners = buildRowOwnerMap();
        const seenTims = new Map();
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (e.size <= 0 || hiddenSet.has(e.index)) continue;
          const prefix = owners.get(e.index) || `Row ${pad4(e.index)}`;
          collectTims(e.data, {
            BustPackage: d.BustPackage,
            BAG2Model: d.BAG2Model,
            prefix,
            seenTims,
            items: textureItems,
            onRowError: (msg) => addNote(`Row ${pad4(e.index)}: skipped unreadable member (${msg}).`, 'textures'),
            allow: locked
              ? (timBytes, sourceBytes) => guard.fileOk(timBytes) || (sourceBytes !== null && guard.fileOk(sourceBytes))
              : null,
            onOmitted: locked ? () => addNote(CE_OMITTED_NOTE, 'textures') : null,
          });
          if (typeof onProgress === 'function') {
            onProgress({ phase: 'prepare', category: 'textures', done: i + 1, total: entries.length });
          }
        }
      } else if (category === 'songs') {
        if (songItems !== null) return;
        songItems = [];
        if (!catalog) return;
        if (!disc) {
          addNote('Songs skipped: no disc image provided.', 'songs');
          return;
        }
        if (!exe) {
          addNote('Songs skipped: no executable provided.', 'songs');
          return;
        }
        if (!d.SongDisc || !d.XaAdpcm) {
          addNote('Songs skipped: song audio modules are not available.', 'songs');
          return;
        }
        try {
          // A Community Edition disc keeps each song in another XA file and channel than the original disc.
          const isCe = typeof d.SongDisc.isCeExe === 'function' && d.SongDisc.isCeExe(exe);
          const list = isCe
            ? await d.SongDisc.readCeSongs({ exe, readRow: rowBytes })
            : d.SongDisc.readSongs({ exe, readRow: rowBytes });
          if (isCe) addNote('Only the 12 original songs are included. Songs added by Community Edition are not.', 'songs');
          for (const s of list) {
            const title = s.title || d.SongDisc.songTitle(s.song);
            songItems.push({
              path: `${pad2(s.song + 1)} - ${title}.wav`,
              song: s.song,
              title,
              xaPath: isCe ? s.xaPath : d.SongDisc.xaPath(s.song),
              channel: isCe ? s.channel : s.song & 7,
            });
          }
        } catch (err) {
          addNote(`Songs skipped: ${err && err.message ? err.message : String(err)}`, 'songs');
        }
      } else if (category === 'original') {
        ensureOriginal();
      }
    }

    function list(category) {
      if (category === 'models') return modelItems;
      if (category === 'animations') return animItems;
      if (category === 'moves') return moveItems;
      if (category === 'stages') return stageItems;
      if (category === 'textures') return textureItems || [];
      if (category === 'songs') return songItems || [];
      if (category === 'original') return ensureOriginal();
      return [];
    }

    function count(category) {
      return list(category).length;
    }

    async function make(category, item) {
      if (category === 'models') {
        const res = d.CostumeExport.exportCostume(bust2, item.modelRow, {
          texRow: item.texRow,
          underlay: true,
        });
        return extractGlb(res);
      }
      if (category === 'animations') {
        const res = d.CostumeExport.exportCostume(bust2, item.modelRow, {
          texRow: item.texRow,
          underlay: true,
          clips: { slotMap: item.slotMap },
        });
        return extractGlb(res);
      }
      if (category === 'stages') {
        const japanese = Boolean(catalog.build && catalog.build.layout === 'jp');
        const res = d.StageExport.exportStage(item.stage, stageMembers(item.stage.row), { japanese });
        for (const w of res.warnings) addNote(`${item.stage.name}: ${w}`, 'stages');
        return res.glb;
      }
      if (category === 'textures') {
        return encodeTextureItem(item, d);
      }
      if (category === 'moves') {
        const ch = item.character;
        const costumes = item.costumes || ch.costumes || [];
        const payload = {
          game: 'bag2',
          dancer: ch.name,
          costumes: costumes.map(c => ({
            label: c.label,
            slot_map: c.slot_map || null,
            clips: Array.isArray(c.moves)
              ? c.moves.map(m => ({ slot: m.slot, role: m.role, label: m.label, request: m.request }))
              : [],
          })),
        };
        return enc.encode(JSON.stringify(payload, null, 2));
      }
      if (category === 'songs') {
        const xaFile = item.xaPath;
        const sectors = await readXaChannelSectors(disc, xaFile, item.channel);
        if (sectors.byteLength === 0) {
          addNote(`Song ${item.title}: no XA audio sectors found in ${xaFile}.`, 'songs');
          return null;
        }
        const decoded = d.XaAdpcm.decodeSectors(sectors);
        const left = decoded.channels[0];
        const right = decoded.channels.length > 1 ? decoded.channels[1] : left;
        return encodeWavPcm16(left, right, decoded.sampleRate || 37800);
      }
      if (category === 'original') {
        return item.isExe ? exe : rowBytes(item.row);
      }
      return null;
    }

    return {
      game: 'bag2',
      title: 'Bust a Groove 2',
      edition: edition || '',
      notes,
      noteCategory,
      prepare,
      list,
      count,
      make,
    };
  }

  /* The dancer models and stages of a disc of the first game. disc: an open DiscImage. Files are read one at a time. */
  function fromBag1Disc({ disc, deps = null } = {}) {
    const { Bag1Model: B1, Bag1Stage: S1 } = resolveDeps(deps);
    if (!B1 || !S1) throw new Error('The reader for the first Bust a Groove did not load.');
    const region = B1.regionOf(disc && disc.files);
    if (!region) throw new Error('This is not a disc of the first Bust a Groove.');
    const paths = new Set(disc.files.map(f => f.path));
    const notes = [];
    const noteCategory = new Map();
    function addNote(msg, category) {
      if (noteCategory.has(msg)) return;
      notes.push(msg);
      noteCategory.set(msg, category);
    }
    const items = [];
    for (const c of B1.costumes(region)) {
      const item = Object.assign({ path: `${c.name}/${c.name} - Costume ${c.costume}.glb` }, c);
      if (paths.has(c.modelPath) && paths.has(c.texturePath)) items.push(item);
      else addNote(`${item.path}: its files are not on this disc.`, 'models');
    }
    const stageItems = [];
    for (const stage of S1.stages(region)) {
      if (paths.has(stage.path)) stageItems.push({ path: `${stage.name}.glb`, stage });
      else addNote(`${stage.name}: its file is not on this disc.`, 'stages');
    }
    const list = category => (category === 'models' ? items : category === 'stages' ? stageItems : []);
    return {
      game: 'bag1',
      title: region.title,
      edition: region.edition,
      notes,
      noteCategory,
      hasCategory: category => list(category).length > 0,
      async prepare() {},
      list,
      count: category => list(category).length,
      async make(category, item) {
        if (category === 'stages') {
          const res = S1.exportGlb(await disc.readFile(item.stage.path), item.stage);
          for (const w of res.warnings) addNote(`${item.stage.name}: ${w}`, 'stages');
          return res.glb;
        }
        if (category !== 'models') return null;
        const model = await disc.readFile(item.modelPath);
        return extractGlb(B1.exportGlb(model, await disc.readFile(item.texturePath), item.id, item.costume));
      },
    };
  }

  /* The dancers and stages of a Dance Summit 2001 disc. One file holds four dancers, or all places of a stage, so the last
     file read is kept. */
  function fromDanceSummitDisc({ disc, deps = null } = {}) {
    const { Ds2001Model: DS } = resolveDeps(deps);
    if (!DS) throw new Error('The reader for Dance Summit 2001 did not load.');
    const region = DS.regionOf(disc && disc.files);
    if (!region) throw new Error('This is not a disc of Dance Summit 2001.');
    const paths = new Set(disc.files.map(f => f.path));
    const notes = [];
    const noteCategory = new Map();
    const addNote = (msg, category) => { notes.push(msg); noteCategory.set(msg, category); };
    addNote('The show props of a team are one file, with the props next to or inside each other as the disc stores them. The moving figures of the stages are separate files, called "Stage - ...".', 'models');
    addNote('The Moon base is shown with its hatch open and the lift with the dance floor at the bottom, and the Stadium with the jet in the middle of its flight. Other parts that move in the game stand where the disc stores them.', 'stages');
    addNote('Not included: a second copy of the jet, which the game keeps hidden, and a shape of the Arcade that has no colours or pictures.', 'stages');
    const items = { models: [], stages: [] };
    const offer = (category, path, what) => {
      if (paths.has(what.path)) items[category].push({ path, what });
      else addNote(`${what.name}: the file ${what.path} is not on this disc.`, category);
    };
    for (const d of [...DS.dancers(), ...DS.extras()]) offer('models', `${d.team}/${d.name}.glb`, d);
    for (const s of DS.stages()) offer('stages', `${s.name}.glb`, s);
    let program = null;
    let pack = null;
    let packPath = '';
    const list = category => items[category] || [];
    return {
      game: 'ds2001',
      title: region.title,
      edition: region.edition,
      notes,
      noteCategory,
      hasCategory: category => list(category).length > 0,
      async prepare() {},
      list,
      count: category => list(category).length,
      async make(category, item) {
        if (!items[category]) return null;
        program = program || await disc.readFile(DS.PROGRAM);
        if (packPath !== item.what.path) {
          pack = await disc.readFile(item.what.path);
          packPath = item.what.path;
        }
        return category === 'stages' ? DS.exportStageGlb(pack, program, item.what) : DS.exportGlb(pack, program, item.what);
      },
    };
  }

  function packBasePath(dancer) {
    const fileStem = dancer.version ? `${dancer.name} - ${dancer.version}` : dancer.name;
    return dancer.group ? `${dancer.group}/${dancer.name}/${fileStem}` : `${dancer.name}/${fileStem}`;
  }

  function fromPacks(index, { fetchPack, deps = null } = {}) {
    const d = resolveDeps(deps);
    const gamesList = (index && Array.isArray(index.games)) ? index.games : [];

    return gamesList.map(g => {
      const gameInfo = GAMES.find(x => x.id === g.game);
      const title = g.title || (gameInfo ? gameInfo.title : g.game);
      const edition = g.edition || '';
      const dancers = Array.isArray(g.dancers) ? g.dancers : [];

      const notes = [];
      const noteSet = new Set();
      const noteCategory = new Map();
      function addNote(msg, category) {
        if (!msg || noteSet.has(msg)) return;
        noteSet.add(msg);
        if (category) noteCategory.set(msg, category);
        notes.push(msg);
      }

      // Single-entry cache avoids refetching the same dancer across consecutive textures/items.
      let cachedKey = null;
      let cachedBytes = null;
      async function getPack(dancer) {
        const key = dancer.key || dancer.file || packBasePath(dancer);
        if (cachedKey === key && cachedBytes) return cachedBytes;
        const bytes = await fetchPack(dancer);
        cachedKey = key;
        cachedBytes = bytes;
        return bytes;
      }

      function buildPackArchive(dancer, packBytes) {
        const entries = d.BustPackage.directory(packBytes);
        if (!entries) throw new Error(`Pack for ${dancer.name} is not a DFS archive.`);
        const ch = dancer.children || {};
        const model = entries[ch.model] ? entries[ch.model].data : new Uint8Array(0);
        const motions = (ch.motions !== undefined && entries[ch.motions])
          ? entries[ch.motions].data
          : new Uint8Array(4);
        const texList = (dancer.textures || []).map(idx => (entries[idx] ? entries[idx].data : new Uint8Array(0)));
        const row0 = buildDfs([model, motions]);
        const row1 = buildDfs(texList);
        return buildDfs([row0, row1]);
      }

      const modelItems = [];
      const animItems = [];
      const originalItems = [];
      const moveGroups = new Map();
      const hasClips = Boolean(d.CostumeClips);
      if (!hasClips) {
        addNote('Animations skipped: CostumeClips module is missing.', 'animations');
      }

      for (let i = 0; i < dancers.length; i++) {
        const dancer = dancers[i];
        const base = packBasePath(dancer);
        const mItem = { path: `${base}.glb`, dancer };
        modelItems.push(mItem);
        originalItems.push({ path: `${base}.dfs`, dancer });

        if (hasClips) {
          if (Array.isArray(dancer.slot_map) && dancer.slot_map.length > 0) {
            animItems.push(mItem);
          } else {
            addNote(`Animations skipped for ${dancer.name}${dancer.version ? ' - ' + dancer.version : ''}: no slot_map.`, 'animations');
          }
        }

        const gKey = `${dancer.group || ''}\0${dancer.name}`;
        let group = moveGroups.get(gKey);
        if (!group) {
          group = {
            path: dancer.group ? `${dancer.group}/${dancer.name}.json` : `${dancer.name}.json`,
            dancer: dancer.name,
            entries: [],
          };
          moveGroups.set(gKey, group);
        }
        group.entries.push(dancer);
      }

      const moveItems = Array.from(moveGroups.values());
      let textureItems = null;

      async function prepare(category, onProgress) {
        if (category !== 'textures' || textureItems !== null) return;
        textureItems = [];
        const seenTims = new Map();
        for (let i = 0; i < dancers.length; i++) {
          const dancer = dancers[i];
          const prefix = packBasePath(dancer);
          let packBytes;
          try {
            packBytes = await getPack(dancer);
          } catch (err) {
            addNote(`${dancer.name}: failed to load pack (${err && err.message ? err.message : String(err)}).`);
            continue;
          }
          collectTims(packBytes, {
            BustPackage: d.BustPackage,
            BAG2Model: d.BAG2Model,
            prefix,
            seenTims,
            items: textureItems,
            onRowError: (msg) => addNote(`${dancer.name}: skipped unreadable member (${msg}).`, 'textures'),
          });
          if (typeof onProgress === 'function') {
            onProgress({ phase: 'prepare', category: 'textures', done: i + 1, total: dancers.length });
          }
        }
      }

      function list(category) {
        if (category === 'models') return modelItems;
        if (category === 'animations') return animItems;
        if (category === 'moves') return moveItems;
        if (category === 'textures') return textureItems || [];
        if (category === 'original') return originalItems;
        return [];
      }

      function count(category) {
        return list(category).length;
      }

      async function make(category, item) {
        if (category === 'models') {
          const packBytes = await getPack(item.dancer);
          const archive = buildPackArchive(item.dancer, packBytes);
          const res = d.CostumeExport.exportCostume(archive, 0, { texRow: 1, underlay: true });
          return extractGlb(res);
        }
        if (category === 'animations') {
          const packBytes = await getPack(item.dancer);
          const archive = buildPackArchive(item.dancer, packBytes);
          const res = d.CostumeExport.exportCostume(archive, 0, {
            texRow: 1,
            underlay: true,
            clips: { slotMap: item.dancer.slot_map },
          });
          return extractGlb(res);
        }
        if (category === 'textures') {
          return encodeTextureItem(item, d);
        }
        if (category === 'moves') {
          const costumes = [];
          for (const dancer of item.entries) {
            let clipCount = 0;
            try {
              const packBytes = await getPack(dancer);
              const entries = d.BustPackage.directory(packBytes);
              const motIdx = dancer.children && dancer.children.motions;
              if (entries && motIdx !== undefined && entries[motIdx]) {
                clipCount = countMotionClips(entries[motIdx].data);
              }
            } catch (_err) {
              clipCount = 0;
            }
            costumes.push({
              label: dancer.version || dancer.variant || dancer.key || dancer.name,
              slot_map: dancer.slot_map || null,
              clip_count: clipCount,
            });
          }
          const payload = { game: g.game, dancer: item.dancer, costumes };
          return enc.encode(JSON.stringify(payload, null, 2));
        }
        if (category === 'original') {
          return await getPack(item.dancer);
        }
        return null;
      }

      return {
        game: g.game,
        title,
        edition,
        notes,
        noteCategory,
        prepare,
        list,
        count,
        make,
      };
    });
  }

  function normalizeFilter(val) {
    if (val === undefined || val === null) return null;
    if (Array.isArray(val)) return val.length ? new Set(val) : null;
    return new Set([val]);
  }

  function categoryTitle(id) {
    const found = CATEGORIES.find(c => c.id === id);
    return found ? found.title : id;
  }

  function sourceLabel(source) {
    return source.edition ? `${source.title} (${source.edition})` : source.title;
  }

  function plan(sources, opts) {
    const srcList = Array.isArray(sources) ? sources : (sources ? [sources] : []);
    const { categories = null, games = null } = opts || {};
    const catFilter = normalizeFilter(categories);
    const gameFilter = normalizeFilter(games);

    const activeSources = gameFilter ? srcList.filter(s => gameFilter.has(s.game)) : srcList;
    const activeCats = CATEGORIES.map(c => c.id).filter(id => !catFilter || catFilter.has(id));

    const out = [];
    for (const source of activeSources) {
      for (const category of activeCats) {
        out.push({ source, category });
      }
    }
    return out;
  }

  function folderFor(source, category, opts) {
    const { manyGames = false, manyCategories = false } = opts || {};
    const parts = [];
    if (manyGames) parts.push(sourceLabel(source));
    if (manyCategories) parts.push(categoryTitle(category));
    return parts.join('/');
  }

  function archiveName(sources, opts) {
    const srcList = Array.isArray(sources) ? sources : (sources ? [sources] : []);
    const { categories = null, games = null } = opts || {};
    const catFilter = normalizeFilter(categories);
    const gameFilter = normalizeFilter(games);

    const activeSources = gameFilter ? srcList.filter(s => gameFilter.has(s.game)) : srcList;
    const activeCats = CATEGORIES.filter(c => !catFilter || catFilter.has(c.id));

    const gamePart = activeSources.length === 1
      ? sourceLabel(activeSources[0])
      : (activeSources.length > 1 ? 'All games' : 'Assets');
    const catPart = activeCats.length === 1 ? activeCats[0].title : 'All assets';
    return `${gamePart} - ${catPart}.zip`;
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) {
      const err = new Error('Export aborted.');
      err.name = 'AbortError';
      throw err;
    }
  }

  function yieldTurn() {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  async function run({ plan: steps, writer, onProgress, signal }) {
    const files = [];
    const failures = [];
    const notes = [];
    const noteSet = new Set();
    function collectNote(msg) {
      if (!msg || noteSet.has(msg)) return;
      noteSet.add(msg);
      notes.push(msg);
    }

    const manyGames = new Set(steps.map(s => s.source)).size > 1;
    const manyCategories = new Set(steps.map(s => s.category)).size > 1;

    const prepared = [];
    let total = 0;
    for (const step of steps) {
      checkAbort(signal);
      if (typeof step.source.prepare === 'function') {
        await step.source.prepare(step.category, onProgress);
      }
      checkAbort(signal);
      const items = step.source.list(step.category);
      prepared.push({ step, items });
      total += items.length;
    }

    let done = 0;
    for (const { step, items } of prepared) {
      const prefix = folderFor(step.source, step.category, { manyGames, manyCategories });
      for (const item of items) {
        checkAbort(signal);
        const fullPath = prefix ? `${prefix}/${item.path}` : item.path;
        try {
          const bytes = await step.source.make(step.category, item);
          checkAbort(signal);
          if (bytes !== null && bytes !== undefined) {
            const deflate = fullPath.endsWith('.json') || fullPath.endsWith('.txt');
            const usedPath = await writer.add(fullPath, bytes, deflate ? { deflate: true } : undefined);
            files.push(usedPath);
          }
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          failures.push({
            path: fullPath,
            message: err && err.message ? err.message : String(err),
          });
        }
        done++;
        if (typeof onProgress === 'function') {
          onProgress({
            phase: 'write',
            done,
            total,
            path: fullPath,
            category: step.category,
            game: step.source.game,
          });
        }
        await yieldTurn();
      }
    }

    for (const step of steps) {
      if (Array.isArray(step.source.notes)) {
        const only = step.source.noteCategory;
        for (const n of step.source.notes) {
          const allowed = only && only.has(n) ? only.get(n) : null;
          if (allowed && !steps.some(o => o.source === step.source && (allowed instanceof Set ? allowed.has(o.category) : o.category === allowed))) continue;
          collectNote(n);
        }
      }
    }

    checkAbort(signal);
    const lines = [
      'Bulk Asset Export',
      '',
      `Files written: ${files.length}`,
      `Failures: ${failures.length}`,
      '',
    ];
    if (files.length) {
      lines.push('Contents:');
      for (const f of files) lines.push('  ' + f);
      lines.push('');
    }
    if (notes.length) {
      lines.push('Notes:');
      for (const n of notes) lines.push('  - ' + n);
      lines.push('');
    }
    if (failures.length) {
      lines.push('Failures:');
      for (const f of failures) lines.push(`  - ${f.path}: ${f.message}`);
      lines.push('');
    }

    await writer.add('READ ME.txt', enc.encode(lines.join('\n')), { deflate: true });
    return { files, failures, notes };
  }

  return {
    CATEGORIES,
    GAMES,
    fromArchive,
    fromBag1Disc,
    fromDanceSummitDisc,
    fromPacks,
    plan,
    folderFor,
    archiveName,
    run,
  };
});
