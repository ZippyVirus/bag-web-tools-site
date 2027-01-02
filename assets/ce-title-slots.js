(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CeTitleSlots = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function normalizeBytes(value, label) {
    if (value instanceof Uint8Array) {
      return value;
    }
    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    throw new Error(`${label} must be a Uint8Array.`);
  }

  function readU16LE(buf, off) {
    return buf[off] | (buf[off + 1] << 8);
  }

  function readI16LE(buf, off) {
    const v = buf[off] | (buf[off + 1] << 8);
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function writeU16LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
  }

  function writeI16LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >> 8) & 0xFF;
  }

  function wordsFor(width) {
    return Math.floor((width + 3) / 4);
  }

  function bytesKey(bytes) {
    let out = '';
    for (let i = 0; i < bytes.byteLength; i += 1024) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 1024));
    }
    return out;
  }

  function xyKey(x, y) {
    return `${x},${y}`;
  }

  function supported(slot) {
    return Boolean(
      slot &&
      typeof slot === 'object' &&
      slot.wide &&
      typeof slot.wide === 'object' &&
      !Array.isArray(slot.wide) &&
      slot.wide.version === 1
    );
  }

  function readConfig(slot, options) {
    if (!supported(slot)) {
      throw new Error('Wide title slots are not supported by this map.');
    }
    if (!options || typeof options !== 'object') {
      throw new Error('Missing options for title slots.');
    }
    const { rowHeight, childNumber } = options;
    if (!Number.isInteger(rowHeight) || rowHeight < 1) {
      throw new Error('Invalid rowHeight option.');
    }
    if (!Number.isInteger(childNumber) || childNumber < 0 || childNumber > 0xFFFF) {
      throw new Error('Invalid childNumber option.');
    }
    const wide = slot.wide;
    const f = slot.fields;
    const u = wide.uploads;
    const uf = u.fields;
    const recordSize = Math.max(f.track, f.width, f.u, f.tpage, f.groove, f.dy) + 1;
    const stripY = wide.pages.length > 0 ? (wide.pages[0][1] & 0xFF) : 0;
    return {
      headsCount: slot.heads,
      headStride: slot.stride,
      fields: f,
      recordSize,
      wide,
      uStride: u.stride,
      uFields: uf,
      rowHeight,
      childNumber,
      stripY,
    };
  }

  function pageOf(record, fields, stripY) {
    const tpage = record[fields.tpage];
    return [(tpage & 15) * 64, stripY + 256 * (tpage >>> 4)];
  }

  function parse(child, slot, options) {
    const cfg = readConfig(slot, options);
    const bytes = normalizeBytes(child, 'child');
    const headerBytes = cfg.headsCount * cfg.headStride;
    if (bytes.byteLength < headerBytes) {
      throw new Error(`Slot child is truncated: expected at least ${headerBytes} bytes for heads, got ${bytes.byteLength}.`);
    }

    const heads = new Array(cfg.headsCount);
    const uf = cfg.uFields;
    for (let n = 0; n < cfg.headsCount; n++) {
      const headOff = n * cfg.headStride;
      const record = bytes.slice(headOff, headOff + cfg.recordSize);
      let at = readU16LE(bytes, headOff + cfg.fields.uploads);
      if (at + cfg.uStride > bytes.byteLength) {
        throw new Error(`Upload list for head ${n} is out of range at offset ${at}.`);
      }

      const uploads = [];
      while (true) {
        if (at + cfg.uStride > bytes.byteLength) {
          throw new Error(`Upload list for head ${n} is unterminated.`);
        }
        const w = readI16LE(bytes, at + uf.w);
        if (w === 0) {
          break;
        }
        const x = readI16LE(bytes, at + uf.x);
        const y = readI16LE(bytes, at + uf.y);
        const h = readI16LE(bytes, at + uf.h);
        const source = readU16LE(bytes, at + uf.child);
        const offset = readU16LE(bytes, at + uf.offset);
        if (source === cfg.childNumber) {
          if (w < 0 || h <= 0) {
            throw new Error(`Upload list for head ${n} has invalid image size ${w} x ${h}.`);
          }
          const imgLen = 2 * w * h;
          if (offset + imgLen > bytes.byteLength) {
            throw new Error(`Slot child is truncated inside a title image at offset ${offset}.`);
          }
          uploads.push({
            x,
            y,
            w,
            h,
            child: source,
            image: bytes.slice(offset, offset + imgLen),
          });
        } else {
          uploads.push({ x, y, w, h, child: source, offset });
        }
        at += cfg.uStride;
      }
      heads[n] = { record, uploads };
    }
    return heads;
  }

  function build(heads, slot, options) {
    const cfg = readConfig(slot, options);
    if (!Array.isArray(heads) || heads.length !== cfg.headsCount) {
      const got = Array.isArray(heads) ? heads.length : 0;
      throw new Error(`Expected ${cfg.headsCount} title heads, got ${got}.`);
    }

    const headRecords = new Array(cfg.headsCount);
    const headTableKeys = new Array(cfg.headsCount);
    const tablesByKey = new Map();
    const tables = [];

    for (let n = 0; n < cfg.headsCount; n++) {
      const head = heads[n];
      if (!head || typeof head !== 'object') {
        throw new Error(`Invalid head entry at index ${n}.`);
      }
      const rec = normalizeBytes(head.record, `head ${n} record`);
      if (rec.byteLength !== cfg.recordSize) {
        throw new Error(`Head ${n} record has ${rec.byteLength} bytes, expected ${cfg.recordSize}.`);
      }
      if (!Array.isArray(head.uploads)) {
        throw new Error(`Head ${n} uploads must be an array.`);
      }
      headRecords[n] = rec;

      const normUploads = new Array(head.uploads.length);
      const parts = new Array(head.uploads.length);
      for (let i = 0; i < head.uploads.length; i++) {
        const e = head.uploads[i];
        if (e.child === cfg.childNumber) {
          const img = normalizeBytes(e.image, `head ${n} upload ${i} image`);
          const expected = 2 * e.w * e.h;
          if (e.w <= 0 || e.h <= 0 || img.byteLength !== expected) {
            throw new Error(`Title image of size ${e.w} x ${e.h} has ${img.byteLength} bytes, expected ${expected}.`);
          }
          const imgKey = bytesKey(img);
          normUploads[i] = { x: e.x, y: e.y, w: e.w, h: e.h, child: e.child, image: img, imgKey };
          parts[i] = `${e.x},${e.y},${e.w},${e.h},${e.child},I:${imgKey}`;
        } else {
          normUploads[i] = { x: e.x, y: e.y, w: e.w, h: e.h, child: e.child, offset: e.offset };
          parts[i] = `${e.x},${e.y},${e.w},${e.h},${e.child},O:${e.offset}`;
        }
      }

      const tKey = parts.join('\x1f');
      headTableKeys[n] = tKey;
      if (!tablesByKey.has(tKey)) {
        const entry = { uploads: normUploads, at: 0 };
        tablesByKey.set(tKey, entry);
        tables.push(entry);
      }
    }

    const imagesByKey = new Map();
    const images = [];
    for (let i = 0; i < tables.length; i++) {
      const uploads = tables[i].uploads;
      for (let j = 0; j < uploads.length; j++) {
        const e = uploads[j];
        if (e.child === cfg.childNumber && !imagesByKey.has(e.imgKey)) {
          const entry = { bytes: e.image, at: 0 };
          imagesByKey.set(e.imgKey, entry);
          images.push(entry);
        }
      }
    }

    let at = cfg.headStride * cfg.headsCount;
    for (let i = 0; i < tables.length; i++) {
      if (at > 0xFFFF) {
        throw new Error('An upload table would start past 64 KB of the slot child.');
      }
      tables[i].at = at;
      at += cfg.uStride * (tables[i].uploads.length + 1);
    }
    at += (-at) & 3;

    const imageLimit = Math.min(0x10000, cfg.wide.child_limit);
    for (let i = 0; i < images.length; i++) {
      if (at >= imageLimit) {
        throw new Error('A title image would start past 64 KB of the slot child.');
      }
      images[i].at = at;
      const len = images[i].bytes.byteLength;
      at += len + ((-len) & 3);
    }

    const out = new Uint8Array(at);
    const uf = cfg.uFields;

    for (let n = 0; n < cfg.headsCount; n++) {
      const headOff = n * cfg.headStride;
      out.set(headRecords[n], headOff);
      writeU16LE(out, headOff + cfg.fields.uploads, tablesByKey.get(headTableKeys[n]).at);
    }

    for (let i = 0; i < tables.length; i++) {
      let pos = tables[i].at;
      const uploads = tables[i].uploads;
      for (let j = 0; j < uploads.length; j++) {
        const e = uploads[j];
        writeI16LE(out, pos + uf.x, e.x);
        writeI16LE(out, pos + uf.y, e.y);
        writeI16LE(out, pos + uf.w, e.w);
        writeI16LE(out, pos + uf.h, e.h);
        writeU16LE(out, pos + uf.child, e.child);
        const offVal = e.child === cfg.childNumber ? imagesByKey.get(e.imgKey).at : e.offset;
        writeU16LE(out, pos + uf.offset, offVal);
        pos += cfg.uStride;
      }
    }

    for (let i = 0; i < images.length; i++) {
      out.set(images[i].bytes, images[i].at);
    }

    return out;
  }

  function normalizeTitles(titles) {
    if (!titles || typeof titles !== 'object') {
      throw new Error('titles must be a Map or plain object.');
    }
    const map = new Map();
    if (titles instanceof Map) {
      for (const [k, v] of titles.entries()) {
        const track = Number(k);
        if (!Number.isInteger(track)) {
          throw new Error(`Invalid track key: ${k}.`);
        }
        map.set(track, v);
      }
    } else {
      const keys = Object.keys(titles);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const track = Number(k);
        if (k === '' || !Number.isInteger(track)) {
          throw new Error(`Invalid track key: ${k}.`);
        }
        map.set(track, titles[k]);
      }
    }
    return map;
  }

  function buildOwnMap(records, cfg) {
    const own = new Map();
    for (let at = records.byteLength - cfg.recordSize; at >= 0; at -= cfg.recordSize) {
      if (records[at + cfg.fields.width] !== 0) {
        own.set(records[at + cfg.fields.track], at);
      }
    }
    return own;
  }

  function widen(params) {
    if (!params || typeof params !== 'object') {
      throw new Error('Missing parameters for widen.');
    }
    const { child, records, slot, titles, options } = params;
    const cfg = readConfig(slot, options);
    const f = cfg.fields;
    const wide = cfg.wide;

    const heads = parse(child, slot, options);
    const recInput = normalizeBytes(records, 'records');
    if (recInput.byteLength % cfg.recordSize !== 0) {
      throw new Error(`Records length ${recInput.byteLength} is not a multiple of ${cfg.recordSize}.`);
    }
    const recordsOut = new Uint8Array(recInput);
    const titleMap = normalizeTitles(titles);

    const allGroupTracks = new Set();
    for (let i = 0; i < wide.groups.length; i++) {
      const tracks = wide.groups[i].tracks;
      for (let j = 0; j < tracks.length; j++) {
        allGroupTracks.add(tracks[j]);
      }
    }

    const validatedTitles = new Map();
    for (const [track, spec] of titleMap.entries()) {
      if (!allGroupTracks.has(track)) {
        throw new Error(`Track ${track} is not in any title group.`);
      }
      if (!spec || typeof spec !== 'object') {
        throw new Error(`Track ${track} title entry must be an object with width and image.`);
      }
      const width = spec.width;
      if (!Number.isInteger(width) || width < 1 || width > wide.widest) {
        throw new Error(`Track ${track} width ${width} is outside 1..${wide.widest}.`);
      }
      const image = normalizeBytes(spec.image, `track ${track} image`);
      const wWords = wordsFor(width);
      const expected = 2 * wWords * cfg.rowHeight;
      if (image.byteLength !== expected) {
        throw new Error(`Track ${track} image has ${image.byteLength} bytes, expected ${expected}.`);
      }
      const emptyBytes = 2 * wWords * wide.empty_rows;
      for (let i = 0; i < emptyBytes; i++) {
        if (image[i] !== 0) {
          throw new Error(`Track ${track} title has ink in its top ${wide.empty_rows} rows.`);
        }
      }
      validatedTitles.set(track, { width, wWords, image: new Uint8Array(image) });
    }

    const own = buildOwnMap(recordsOut, cfg);

    for (let g = 0; g < wide.groups.length; g++) {
      const group = wide.groups[g];
      const newTracks = [];
      for (let i = 0; i < group.tracks.length; i++) {
        const t = group.tracks[i];
        if (validatedTitles.has(t)) {
          newTracks.push(t);
        }
      }
      if (newTracks.length === 0) {
        continue;
      }
      newTracks.sort((a, b) => a - b);
      const newSet = new Set(newTracks);

      const korean = new Map();
      for (let i = 0; i < group.heads.length; i++) {
        const hIdx = group.heads[i];
        const rec = heads[hIdx].record;
        if (rec[f.width] !== 0) {
          korean.set(rec[f.track], rec);
        }
      }

      const now = new Map();
      for (let i = 0; i < group.tracks.length; i++) {
        const t = group.tracks[i];
        if (own.has(t)) {
          const off = own.get(t);
          now.set(t, recordsOut.slice(off, off + cfg.recordSize));
        } else if (korean.has(t)) {
          now.set(t, korean.get(t));
        }
      }

      const missing = [];
      for (let i = 0; i < newTracks.length; i++) {
        if (!now.has(newTracks[i])) {
          missing.push(newTracks[i]);
        }
      }
      if (missing.length > 0) {
        throw new Error(`Tracks without a title record: ${missing.join(', ')}.`);
      }

      const taken = new Set();
      for (const [t, rec] of now.entries()) {
        if (!newSet.has(t)) {
          const p = pageOf(rec, f, cfg.stripY);
          taken.add(xyKey(p[0], p[1]));
        }
      }

      const free = [];
      for (let i = 0; i < wide.pages.length; i++) {
        const p = wide.pages[i];
        if (!taken.has(xyKey(p[0], p[1]))) {
          free.push(p);
        }
      }
      if (free.length < newTracks.length) {
        throw new Error(`No free page for ${newTracks.length} title(s).`);
      }

      const place = new Map();
      const entries = new Map();
      for (let i = 0; i < newTracks.length; i++) {
        const track = newTracks[i];
        const spec = validatedTitles.get(track);
        const page = free[i];
        const x = page[0];
        const y = page[1];
        const curRec = now.get(track);
        const nextRec = new Uint8Array(cfg.recordSize);
        nextRec[f.track] = track & 0xFF;
        nextRec[f.width] = spec.width & 0xFF;
        nextRec[f.u] = 0;
        nextRec[f.tpage] = (Math.floor(x / 64) | (y > 256 ? 16 : 0)) & 0xFF;
        nextRec[f.groove] = curRec[f.groove];
        nextRec[f.dy] = 0;
        place.set(track, nextRec);
        entries.set(track, {
          x,
          y,
          w: spec.wWords,
          h: cfg.rowHeight,
          child: cfg.childNumber,
          image: spec.image,
        });
      }

      for (const [track, rec] of place.entries()) {
        if (own.has(track)) {
          recordsOut.set(rec, own.get(track));
        }
      }

      const old = new Set();
      for (let i = 0; i < newTracks.length; i++) {
        const r = now.get(newTracks[i]);
        const p = pageOf(r, f, cfg.stripY);
        old.add(xyKey((r[f.tpage] & 15) * 64 + (r[f.u] >>> 2), p[1]));
      }

      for (let i = 0; i < group.heads.length; i++) {
        const hIdx = group.heads[i];
        const head = heads[hIdx];
        const rec = head.record;
        const kept = [];
        for (let j = 0; j < head.uploads.length; j++) {
          const e = head.uploads[j];
          if (e.child !== cfg.childNumber || !old.has(xyKey(e.x, e.y))) {
            kept.push(e);
          }
        }
        const added = [];
        for (let j = 0; j < newTracks.length; j++) {
          const t = newTracks[j];
          if (own.has(t) || (rec[f.width] !== 0 && t === rec[f.track])) {
            added.push(entries.get(t));
          }
        }
        const nextHeadRec = (rec[f.width] !== 0 && place.has(rec[f.track]))
          ? place.get(rec[f.track])
          : rec;
        heads[hIdx] = { record: nextHeadRec, uploads: kept.concat(added) };
      }
    }

    return {
      child: build(heads, slot, options),
      records: recordsOut,
    };
  }

  function packIndices(indices, width, rowHeight) {
    if (!Number.isInteger(width) || width < 1) {
      throw new Error(`Invalid width: ${width}.`);
    }
    if (!Number.isInteger(rowHeight) || rowHeight < 1) {
      throw new Error(`Invalid rowHeight: ${rowHeight}.`);
    }
    const expected = width * rowHeight;
    if (!indices || typeof indices.length !== 'number' || indices.length !== expected) {
      throw new Error(`Expected ${expected} texel indices, got ${indices ? indices.length : 0}.`);
    }
    const wWords = wordsFor(width);
    const rowBytes = 2 * wWords;
    const out = new Uint8Array(rowBytes * rowHeight);
    for (let r = 0; r < rowHeight; r++) {
      const srcRow = r * width;
      const dstRow = r * rowBytes;
      for (let x = 0; x < width; x++) {
        const v = indices[srcRow + x];
        if (!Number.isInteger(v) || v < 0 || v > 15) {
          throw new Error(`Texel index ${v} at (${x}, ${r}) is outside 0..15.`);
        }
        const byteOff = dstRow + (x >>> 1);
        if ((x & 1) === 0) {
          out[byteOff] |= v;
        } else {
          out[byteOff] |= v << 4;
        }
      }
    }
    return out;
  }

  function hasOwnTitle(params, track) {
    if (!params || typeof params !== 'object') {
      throw new Error('Missing parameters for hasOwnTitle.');
    }
    const { child, records, slot, options } = params;
    const cfg = readConfig(slot, options);
    const f = cfg.fields;
    const heads = parse(child, slot, options);
    const recInput = normalizeBytes(records, 'records');
    if (recInput.byteLength % cfg.recordSize !== 0) {
      throw new Error(`Records length ${recInput.byteLength} is not a multiple of ${cfg.recordSize}.`);
    }

    let group = null;
    for (let i = 0; i < cfg.wide.groups.length; i++) {
      if (cfg.wide.groups[i].tracks.indexOf(track) !== -1) {
        group = cfg.wide.groups[i];
        break;
      }
    }
    if (!group) {
      return false;
    }

    const own = buildOwnMap(recInput, cfg);
    let rec = null;
    if (own.has(track)) {
      const off = own.get(track);
      rec = recInput.subarray(off, off + cfg.recordSize);
    } else {
      for (let i = 0; i < group.heads.length; i++) {
        const hRec = heads[group.heads[i]].record;
        if (hRec[f.width] !== 0 && hRec[f.track] === track) {
          rec = hRec;
          break;
        }
      }
    }
    if (!rec) {
      return false;
    }

    const p = pageOf(rec, f, cfg.stripY);
    const targetX = (rec[f.tpage] & 15) * 64 + (rec[f.u] >>> 2);
    const targetY = p[1];

    for (let i = 0; i < group.heads.length; i++) {
      const uploads = heads[group.heads[i]].uploads;
      for (let j = 0; j < uploads.length; j++) {
        const e = uploads[j];
        if (e.child === cfg.childNumber && e.x === targetX && e.y === targetY) {
          return true;
        }
      }
    }
    return false;
  }

  function room(params) {
    if (!params || typeof params !== 'object') {
      throw new Error('Missing parameters for room.');
    }
    const { child, slot, packBytes, packLimit } = params;
    if (!supported(slot)) {
      throw new Error('Wide title slots are not supported by this map.');
    }
    const bytes = normalizeBytes(child, 'child');
    const childFree = slot.wide.child_limit - bytes.byteLength;
    const packFree = packLimit - packBytes;
    return Math.max(0, Math.min(packFree, childFree));
  }

  return {
    supported,
    parse,
    build,
    widen,
    packIndices,
    hasOwnTitle,
    room,
  };
});
