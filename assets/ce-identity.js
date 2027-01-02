/*
 * Bust a Groove 2 Community Edition (CE) identity picture and title reader,
 * fitter, packer, and patcher.
 *
 * Pure JS, no DOM. Works in Node (CommonJS) and browsers (global CeIdentity).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./bag2-archive-edit.js'),
      require('./lzb-encode.js'),
      require('./bpe-codec.js'),
      () => require('./ce-title-slots.js')
    );
  } else {
    root.CeIdentity = factory(
      root.BAG2ArchiveEdit,
      root.LzbEncode,
      root.BpeCodec,
      () => root.CeTitleSlots
    );
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (ArchiveEdit, LzbEncode, BpeCodec, loadTitleSlots) {
  'use strict';

  const SCHEMA_VERSION = 1;
  const EXE_HEADER_BYTES = 0x800;
  const EXE_LOAD_ADDR_OFF = 0x18;
  const LZB_MAGIC = 0x32425A4C; // 'LZB2'
  const LZB_HEADER = 12;
  const BPE_HEADER = 8;
  const PS1_TEXEL_ASPECT = 5 / 8; // PS1 texel is 5/8 as wide as tall on screen.
  const VRAM_WIDTH_WORDS = 1024;
  const VRAM_HEIGHT_LINES = 512;
  const TPAGE_WIDTH_WORDS = 64;
  const TITLE_PAGE_Y = 240;
  const TITLE_MAX_WIDTH = 252;
  const TITLE_MIN_CONDENSE = 0.6;
  const TITLE_OTHER_TYPEFACE = Object.freeze([
    'Dragon Breaker', 'BLADE', 'Debt Girl', 'Cookie Cookie', 'Over Shade', 'Unknown', '3!4!',
  ]);
  const TITLE_OTHER_TYPEFACE_SET = new Set(TITLE_OTHER_TYPEFACE);
  const TITLE_OPTICAL_INK = 6;
  const TITLE_REL_WIDTHS = Object.freeze({
    A: 0.72, B: 0.72, C: 0.72, D: 0.72, E: 0.67, F: 0.61,
    G: 0.78, H: 0.72, I: 0.28, J: 0.56, K: 0.72, L: 0.61,
    M: 0.83, N: 0.72, O: 0.78, P: 0.67, Q: 0.78, R: 0.72,
    S: 0.67, T: 0.61, U: 0.72, V: 0.67, W: 0.94, X: 0.67,
    Y: 0.67, Z: 0.61,
    '0': 0.56, '1': 0.50, '2': 0.56, '3': 0.56, '4': 0.56,
    '5': 0.56, '6': 0.56, '7': 0.56, '8': 0.56, '9': 0.56,
    '-': 0.35, "'": 0.25, '(': 0.35, ')': 0.35,
    '!': 0.30, '.': 0.25, ',': 0.25, ':': 0.28, '&': 0.72, '/': 0.35,
  });
  const PACK_MAX_RETRIES = 2000;

  const KNOWN_KINDS = Object.freeze([
    'css-name', 'hud-name', 'css-portrait', 'vs-portrait', 'vs-name',
    'icon', 'map-icon', 'ranking-icon',
  ]);
  const KNOWN_KIND_SET = new Set(KNOWN_KINDS);
  const KNOWN_PACKS = new Set([null, undefined, 'lzb', 'bpe']);

  function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNonNegInt(v) { return Number.isInteger(v) && v >= 0; }
  function isPosInt(v) { return Number.isInteger(v) && v > 0; }
  function isHexSha256(v) { return typeof v === 'string' && /^[0-9a-fA-F]{64}$/.test(v); }
  function normalizePath(path) { return path === undefined || path === null ? [] : path; }
  // Every stored copy of a picture, its own place first: copies.rows (the same child of other rows) and copies.paths (other children).
  function copyPlaces(pic) {
    const copies = pic.copies;
    const rows = new Set(copies.rows);
    if (isPlainObject(pic.at) && isNonNegInt(pic.at.row)) rows.add(pic.at.row);
    const paths = Array.isArray(copies.paths) && copies.paths.length > 0
      ? copies.paths : [copies.path !== undefined ? copies.path : pic.at.path];
    const out = [];
    for (const row of rows) for (const path of paths) out.push({ ...pic.at, row, path });
    return out;
  }

  function parseExeAddr(addr) {
    const n = typeof addr === 'number'
      ? addr
      : (typeof addr === 'string' && /^0x[0-9a-fA-F]+$/.test(addr) ? Number.parseInt(addr, 16) : -1);
    return Number.isInteger(n) && n >= 0x80000000 && n <= 0x807FFFFF ? n : -1;
  }

  function exeAddrToOffset(exe, addr) {
    if (!(exe instanceof Uint8Array) || exe.byteLength < EXE_HEADER_BYTES) {
      throw new TypeError('exe must be a valid PS-X EXE Uint8Array.');
    }
    const parsed = parseExeAddr(addr);
    if (parsed < 0) throw new RangeError(`Invalid EXE address: ${String(addr)}.`);
    const loadAddr = new DataView(exe.buffer, exe.byteOffset, exe.byteLength).getUint32(EXE_LOAD_ADDR_OFF, true);
    return EXE_HEADER_BYTES + (parsed - loadAddr);
  }

  function readU16LE(buf, off) { return buf[off] | (buf[off + 1] << 8); }
  function readI16LE(buf, off) { const v = buf[off] | (buf[off + 1] << 8); return v >= 0x8000 ? v - 0x10000 : v; }
  function writeU16LE(buf, off, val) { buf[off] = val & 0xFF; buf[off + 1] = (val >>> 8) & 0xFF; }
  function writeI16LE(buf, off, val) { buf[off] = val & 0xFF; buf[off + 1] = (val >> 8) & 0xFF; }
  function readU32LE(buf, off) { return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0; }
  function writeU32LE(buf, off, val) {
    buf[off] = val & 0xFF; buf[off + 1] = (val >>> 8) & 0xFF;
    buf[off + 2] = (val >>> 16) & 0xFF; buf[off + 3] = (val >>> 24) & 0xFF;
  }

  let cachedTitleSlots = null;
  function getTitleSlots() {
    if (cachedTitleSlots) return cachedTitleSlots;
    const mod = typeof loadTitleSlots === 'function' ? loadTitleSlots() : null;
    if (!mod || typeof mod.supported !== 'function' || typeof mod.parse !== 'function' || typeof mod.widen !== 'function') {
      throw new Error('Wide song title support is not available.');
    }
    cachedTitleSlots = mod;
    return mod;
  }

  function hasWideTitles(map) {
    return Boolean(
      isPlainObject(map) &&
      isPlainObject(map.titles) &&
      isPlainObject(map.titles.slot) &&
      isPlainObject(map.titles.slot.wide) &&
      map.titles.slot.wide.version === 1
    );
  }

  function getWideSlotChildNumber(slotSpec) {
    const path = normalizePath(slotSpec && slotSpec.at ? slotSpec.at.path : null);
    if (path.length === 0) throw new Error('Could not locate the song title data on this disc.');
    return path[path.length - 1];
  }

  function getWideStripY(wide) {
    return Array.isArray(wide.pages) && wide.pages.length > 0 && Array.isArray(wide.pages[0])
      ? (wide.pages[0][1] & 0xFF)
      : TITLE_PAGE_Y;
  }

  function songLabelFor(tSpec, track) {
    const name = tSpec && isPlainObject(tSpec.tracks) && typeof tSpec.tracks[String(track)] === 'string'
      ? tSpec.tracks[String(track)].trim()
      : '';
    return name || `Song ${track}`;
  }

  function clearTopEmptyRows(indices, width, rowHeight, emptyRows) {
    if (!isPosInt(emptyRows) || emptyRows >= rowHeight || width <= 0) return indices;
    let firstInkRow = -1;
    for (let y = 0; y < emptyRows; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        if (indices[rowOff + x] !== 0) { firstInkRow = y; break; }
      }
      if (firstInkRow >= 0) break;
    }
    if (firstInkRow < 0) return indices;
    const shift = emptyRows - firstInkRow;
    let bottomEmpty = true;
    for (let y = rowHeight - shift; y < rowHeight; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        if (indices[rowOff + x] !== 0) { bottomEmpty = false; break; }
      }
      if (!bottomEmpty) break;
    }
    if (bottomEmpty) {
      const out = new Uint8Array(width * rowHeight);
      out.set(indices.subarray(0, (rowHeight - shift) * width), shift * width);
      return out;
    }
    const out = indices.slice();
    out.fill(0, 0, emptyRows * width);
    return out;
  }
  function isBpeStream(b) { return b instanceof Uint8Array && b.length >= BPE_HEADER && b[0] === 0x42 && b[1] === 0x50 && b[2] === 0x45 && b[3] === 0x5F; }
  function getBpeCodec(source) {
    const codec = (source && source.bpe) || BpeCodec;
    if (!codec || typeof codec.decode !== 'function' || typeof codec.encode !== 'function') throw new Error('BPE codec is not available.');
    return codec;
  }
  function lzbKey(at) { return `${at.row}|${normalizePath(at.path).join(',')}|${at.offset || 0}`; }
  function lzbUnpackedLen(at, map) {
    if (isPosInt(at.unpacked_bytes)) return at.unpacked_bytes;
    return map && isPlainObject(map.portrait_pack) && isPosInt(map.portrait_pack.image_bytes) ? map.portrait_pack.image_bytes : undefined;
  }

  function decodeIndexedToRgba(indices, palette, width, height) {
    const count = width * height;
    const rgba = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const c16 = palette[indices[i]] || 0;
      if (c16 === 0) continue;
      const o = i * 4;
      rgba[o] = Math.round((c16 & 31) * 255 / 31);
      rgba[o + 1] = Math.round(((c16 >>> 5) & 31) * 255 / 31);
      rgba[o + 2] = Math.round(((c16 >>> 10) & 31) * 255 / 31);
      rgba[o + 3] = 255;
    }
    return rgba;
  }

  function decodePaletteBytes(bytes, colours) {
    const pal = new Uint16Array(colours);
    for (let i = 0; i < colours; i++) pal[i] = readU16LE(bytes, i * 2);
    return pal;
  }

  function encodePaletteBytes(pal) {
    const out = new Uint8Array(pal.length * 2);
    for (let i = 0; i < pal.length; i++) writeU16LE(out, i * 2, pal[i]);
    return out;
  }

  function sameTyped(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // LZB2 decoder (matches Lzb_Decode / LzbEncode.verifyInPlace).
  // Every token emits a 1-terminated gamma, so when unpackedLength is omitted the stream
  // ends as soon as sIn === end and no 1 bits remain below the sentinel bit.
  function decodeLzb(stored, unpackedLength) {
    if (!(stored instanceof Uint8Array) || stored.length < LZB_HEADER) {
      throw new Error('Invalid LZB2 stream: buffer is too short.');
    }
    const dv = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
    if (dv.getUint32(0, true) !== LZB_MAGIC) throw new Error('Invalid LZB2 stream: bad magic header.');
    const raw = dv.getUint32(4, true);
    const stream = dv.getUint32(8, true);
    const end = LZB_HEADER + raw;
    const streamEnd = end + stream;
    if (streamEnd > stored.length) throw new Error('Invalid LZB2 stream: payload extends past buffer.');

    let sIn = streamEnd;
    let bits = 0;
    let off = 1;
    let match = 0;
    const hasLen = isPosInt(unpackedLength);
    if (hasLen && raw > unpackedLength) throw new Error('Invalid LZB2 stream: raw prefix exceeds unpacked length.');
    const targetRev = hasLen ? unpackedLength - raw : -1;
    const maxGamma = hasLen ? unpackedLength : 0x1000000;

    function readBit() {
      if (bits < 2) {
        if (sIn <= end) return -1;
        bits = stored[--sIn] | 0x100;
      }
      const b = bits & 1;
      bits >>>= 1;
      return b;
    }

    function readGamma(maxVal) {
      if (maxVal < 1) return -1;
      let v = 1;
      for (;;) {
        const b = readBit();
        if (b < 0) return -1;
        if (b) return v;
        const nb = readBit();
        if (nb < 0) return -1;
        v = v * 2 + nb;
        if (v > maxVal) return -1;
      }
    }

    const rev = [];
    const done = () => (hasLen ? rev.length >= targetRev : (sIn === end && (bits & (bits - 1)) === 0));

    while (!done()) {
      const rem = hasLen ? targetRev - rev.length : maxGamma;
      if (match === 0) {
        const n = readGamma(rem);
        if (n < 1 || sIn - n < end) throw new Error('Invalid LZB2 stream: malformed literal run.');
        for (let k = 0; k < n; k++) rev.push(stored[--sIn]);
        if (done()) break;
        const b = readBit();
        if (b < 0) throw new Error('Invalid LZB2 stream: unexpected end of bits.');
        match = b ? 2 : 1;
      } else {
        let n;
        if (match === 1) {
          n = readGamma(rem);
          if (n < 1) throw new Error('Invalid LZB2 stream: malformed repeat match.');
        } else {
          const hi = readGamma(maxGamma);
          if (hi < 1 || sIn <= end) throw new Error('Invalid LZB2 stream: malformed match offset.');
          off = (hi - 1) * 256 + stored[--sIn] + 1;
          const g = readGamma(hasLen ? rem - 1 : maxGamma);
          if (g < 1) throw new Error('Invalid LZB2 stream: malformed match length.');
          n = g + 1;
        }
        if (off > rev.length) throw new Error('Invalid LZB2 stream: match offset out of range.');
        for (let k = 0; k < n; k++) rev.push(rev[rev.length - off]);
        if (done()) break;
        const b = readBit();
        if (b < 0) throw new Error('Invalid LZB2 stream: unexpected end of bits.');
        match = b ? 2 : 0;
      }
    }

    const out = new Uint8Array(raw + rev.length);
    for (let i = 0; i < raw; i++) out[i] = stored[LZB_HEADER + i];
    for (let i = 0; i < rev.length; i++) out[raw + i] = rev[rev.length - 1 - i];
    return out;
  }

  async function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
    throw new TypeError('Expected a Uint8Array, ArrayBuffer, or Blob.');
  }

  async function sha256Hex(input) {
    const bytes = await toUint8Array(input);
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      const u8 = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      let hex = '';
      for (let i = 0; i < u8.length; i++) hex += u8[i].toString(16).padStart(2, '0');
      return hex;
    }
    if (typeof require === 'function') {
      return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    }
    throw new Error('SHA-256 is not available in this environment.');
  }

  // ---- Location read/write ----

  function createReadCtx(source, map) {
    return {
      source, map: map || null, raw: new Map(), bpe: new Map(), lzb: new Map(),
      async getRaw(row) {
        if (this.raw.has(row)) return this.raw.get(row);
        if (!source || typeof source.readRow !== 'function') throw new TypeError('source.readRow must be a function.');
        const data = await source.readRow(row);
        if (!(data instanceof Uint8Array)) throw new Error(`Could not read row ${row}.`);
        this.raw.set(row, data);
        return data;
      },
      async getBpe(row) {
        if (this.bpe.has(row)) return this.bpe.get(row);
        const raw = await this.getRaw(row);
        const dec = isBpeStream(raw) ? getBpeCodec(source).decode(raw) : raw;
        this.bpe.set(row, dec);
        return dec;
      },
    };
  }

  function traverseDfs(buf, path, row) {
    let cur = buf;
    for (const idx of normalizePath(path)) {
      const dfs = ArchiveEdit.parseDfs(cur);
      if (!Number.isInteger(idx) || idx < 0 || idx >= dfs.count) throw new RangeError(`DFS_ child index ${idx} is out of range for row ${row}.`);
      cur = dfs.children[idx];
    }
    return cur;
  }

  // The list names places as the build has them. Every title image that a save adds to an upload table puts one entry
  // in front of the images, so all of them lie that much further on. The table's own count tells by how much.
  function movedInUploads(map, at, child) {
    const lists = map && isPlainObject(map.titles) ? map.titles.lists : null;
    if (!Array.isArray(lists)) return 0;
    for (const lst of lists) {
      const up = isPlainObject(lst) && isPlainObject(lst.more) ? lst.more.uploads : null;
      if (!isPlainObject(up) || !isPlainObject(up.count) || !isNonNegInt(up.count.value) || !sameContainer(up.at, at)) continue;
      if ((at.offset || 0) < (up.at.offset || 0) + up.count.value * up.stride) return 0;
      return (readU32LE(child, up.count.at.offset || 0) - up.count.value) * up.stride;
    }
    return 0;
  }

  async function readAt(at, byteLength, source, map, readCtx) {
    if (!isPlainObject(at)) throw new TypeError('Location "at" must be an object.');
    if (at.exe !== undefined) {
      if (!source || !(source.exe instanceof Uint8Array)) throw new TypeError('source.exe must be a Uint8Array.');
      const off = exeAddrToOffset(source.exe, at.exe);
      if (off < EXE_HEADER_BYTES || off + byteLength > source.exe.byteLength) {
        throw new RangeError(`EXE location ${at.exe} (${byteLength} bytes) is outside SLUS_011.59.`);
      }
      return source.exe.subarray(off, off + byteLength);
    }
    const ctx = readCtx || createReadCtx(source, map);
    let buf = at.pack === 'bpe' ? await ctx.getBpe(at.row) : await ctx.getRaw(at.row);
    buf = traverseDfs(buf, at.path, at.row);
    const offset = at.offset || 0;
    if (at.pack === 'lzb') {
      const key = lzbKey(at);
      let unpacked = ctx.lzb.get(key);
      if (!unpacked) {
        const span = isPosInt(at.room) ? Math.max(at.packed_bytes || 0, at.room) : at.packed_bytes;
        const minLen = isPosInt(at.packed_bytes) ? at.packed_bytes : span;
        if (!isPosInt(minLen) || offset < 0 || offset + minLen > buf.length) {
          throw new RangeError(`LZB stream at row ${at.row} offset ${offset} (${minLen} bytes) is out of range.`);
        }
        unpacked = decodeLzb(buf.subarray(offset, Math.min(buf.length, offset + Math.max(minLen, span || 0))), lzbUnpackedLen(at, map || ctx.map));
        ctx.lzb.set(key, unpacked);
      }
      const inside = at.inside || 0;
      if (inside < 0 || inside + byteLength > unpacked.length) {
        throw new RangeError(`Unpacked LZB stream (${unpacked.length} bytes) is smaller than required ${inside + byteLength} bytes.`);
      }
      return unpacked.subarray(inside, inside + byteLength);
    }
    const from = offset + movedInUploads(map || ctx.map, at, buf);
    if (from < 0 || from + byteLength > buf.length) {
      throw new RangeError(`Location at row ${at.row} offset ${from} (${byteLength} bytes) is out of range.`);
    }
    return buf.subarray(from, from + byteLength);
  }

  function replaceNestedDfs(rowBytes, path, mutateLeaf) {
    if (path.length === 0) return mutateLeaf(rowBytes);
    const parents = [];
    let cur = rowBytes;
    for (const idx of path) {
      const dfs = ArchiveEdit.parseDfs(cur);
      if (!Number.isInteger(idx) || idx < 0 || idx >= dfs.count) {
        throw new RangeError(`DFS_ child index ${idx} is out of range.`);
      }
      parents.push({ bytes: cur, idx });
      cur = dfs.children[idx];
    }
    let updated = mutateLeaf(cur);
    for (let i = parents.length - 1; i >= 0; i--) {
      updated = ArchiveEdit.replaceMember(parents[i].bytes, parents[i].idx, updated);
    }
    return updated;
  }

  async function readWholeChild(at, source, map, readCtx) {
    const ctx = readCtx || createReadCtx(source, map);
    const buf = at.pack === 'bpe' ? await ctx.getBpe(at.row) : await ctx.getRaw(at.row);
    return traverseDfs(buf, at.path, at.row);
  }

  async function readWholeChildFromState(at, state) {
    const buf = at.pack === 'bpe'
      ? (await state.getBpeEntry(at.row, at.room)).decoded
      : await state.getRow(at.row);
    return traverseDfs(buf, at.path, at.row);
  }

  async function replaceWholeChildInState(at, newChild, state) {
    const path = normalizePath(at.path);
    if (at.pack === 'bpe') {
      const entry = await state.getBpeEntry(at.row, at.room);
      const nextDecoded = replaceNestedDfs(entry.decoded, path, () => newChild.slice());
      if (!sameTyped(entry.decoded, nextDecoded)) { entry.decoded = nextDecoded; entry.dirty = true; }
      return;
    }
    const rowBytes = await state.getRow(at.row);
    const nextRow = replaceNestedDfs(rowBytes, path, () => newChild.slice());
    if (!sameTyped(rowBytes, nextRow)) state.setRow(at.row, nextRow);
  }

  async function readFromState(at, byteLength, state) {
    if (isPlainObject(at) && at.pack === 'lzb') {
      const entry = await state.getLzbEntry(at, 'LZB read');
      const inside = at.inside || 0;
      if (inside < 0 || inside + byteLength > entry.decoded.length) {
        throw new RangeError(`Unpacked LZB stream (${entry.decoded.length} bytes) is smaller than required ${inside + byteLength} bytes.`);
      }
      return entry.decoded.subarray(inside, inside + byteLength);
    }
    const view = {
      get exe() { return state.exe; },
      bpe: state.source.bpe,
      readRow: async (r) => (at.pack === 'bpe' ? (await state.getBpeEntry(r, at.room)).decoded : state.getRow(r)),
    };
    return readAt(at.pack === 'bpe' ? { ...at, pack: null } : at, byteLength, view, state.map, null);
  }

  async function mutateAt(at, byteLength, mutator, state, label) {
    if (at.exe !== undefined) {
      if (!(state.exe instanceof Uint8Array)) throw new TypeError('source.exe must be a Uint8Array.');
      const off = exeAddrToOffset(state.exe, at.exe);
      if (off < EXE_HEADER_BYTES || off + byteLength > state.exe.byteLength) {
        throw new RangeError(`EXE location ${at.exe} (${byteLength} bytes) is outside SLUS_011.59.`);
      }
      const slice = state.exe.subarray(off, off + byteLength);
      const next = slice.slice();
      mutator(next);
      if (!sameTyped(slice, next)) { state.exe.set(next, off); state.exeChanged = true; }
      return;
    }
    if (at.pack === 'lzb') {
      const entry = await state.getLzbEntry(at, label);
      const inside = at.inside || 0;
      if (inside < 0 || inside + byteLength > entry.decoded.length) {
        throw new RangeError(`Unpacked LZB stream (${entry.decoded.length} bytes) is smaller than required ${inside + byteLength} bytes.`);
      }
      const slice = entry.decoded.subarray(inside, inside + byteLength);
      const next = slice.slice();
      mutator(next);
      if (!sameTyped(slice, next)) { entry.decoded.set(next, inside); entry.dirty = true; }
      return;
    }
    const patchLeaf = (leaf) => {
      const offset = (at.offset || 0) + movedInUploads(state.map, at, leaf);
      if (offset < 0 || offset + byteLength > leaf.length) {
        throw new RangeError(`Location at row ${at.row} offset ${offset} (${byteLength} bytes) is out of range.`);
      }
      const outLeaf = leaf.slice();
      mutator(outLeaf.subarray(offset, offset + byteLength));
      return outLeaf;
    };
    if (at.pack === 'bpe') {
      const entry = await state.getBpeEntry(at.row, at.room);
      const nextDecoded = replaceNestedDfs(entry.decoded, normalizePath(at.path), patchLeaf);
      if (!sameTyped(entry.decoded, nextDecoded)) { entry.decoded = nextDecoded; entry.dirty = true; }
      return;
    }
    const rowBytes = await state.getRow(at.row);
    const nextRow = replaceNestedDfs(rowBytes, normalizePath(at.path), patchLeaf);
    if (!sameTyped(rowBytes, nextRow)) state.setRow(at.row, nextRow);
  }

  // ---- Map validation ----

  function checkAtLocation(at, label, problems, map) {
    if (!isPlainObject(at)) { problems.push(`${label}: missing or invalid "at" location.`); return; }
    const hasExe = at.exe !== undefined && at.exe !== null;
    const hasRow = at.row !== undefined && at.row !== null;
    if (hasExe === hasRow) { problems.push(`${label}: "at" must specify either "row" or "exe".`); return; }
    if (hasExe) { if (parseExeAddr(at.exe) < 0) problems.push(`${label}: invalid EXE address "${at.exe}".`); return; }
    if (!isNonNegInt(at.row)) problems.push(`${label}: "at.row" must be a non-negative integer.`);
    if (at.path !== undefined && at.path !== null && (!Array.isArray(at.path) || !at.path.every(isNonNegInt))) {
      problems.push(`${label}: "at.path" must be an array of non-negative integers.`);
    }
    if (!isNonNegInt(at.offset)) problems.push(`${label}: "at.offset" must be a non-negative integer.`);
    if (!KNOWN_PACKS.has(at.pack)) {
      problems.push(`${label}: unknown pack "${String(at.pack)}".`);
    } else if (at.pack === 'lzb') {
      if (!isPosInt(at.packed_bytes) || at.packed_bytes < LZB_HEADER) problems.push(`${label}: LZB "packed_bytes" must be >= ${LZB_HEADER}.`);
      const inPP = map && isPlainObject(map.portrait_pack) && at.row === map.portrait_pack.row;
      if (at.room !== undefined && at.room !== null) {
        if (!isPosInt(at.room)) problems.push(`${label}: LZB "room" must be a positive integer.`);
        else if (isPosInt(at.packed_bytes) && at.packed_bytes > at.room) problems.push(`${label}: LZB "packed_bytes" (${at.packed_bytes}) exceeds "room" (${at.room}).`);
      } else if (!inPP) problems.push(`${label}: LZB "room" must be a positive integer.`);
      if (at.inside !== undefined && at.inside !== null && !isNonNegInt(at.inside)) problems.push(`${label}: LZB "inside" must be a non-negative integer.`);
      if (at.unpacked_bytes !== undefined && at.unpacked_bytes !== null && !isPosInt(at.unpacked_bytes)) problems.push(`${label}: LZB "unpacked_bytes" must be a positive integer.`);
    } else if (at.pack === 'bpe') {
      if (!isPosInt(at.packed_bytes) || at.packed_bytes < BPE_HEADER) problems.push(`${label}: BPE "packed_bytes" must be >= ${BPE_HEADER}.`);
      if (!isPosInt(at.room)) problems.push(`${label}: BPE "room" must be a positive integer.`);
      if (isPosInt(at.packed_bytes) && isPosInt(at.room) && at.packed_bytes > at.room) problems.push(`${label}: BPE "packed_bytes" (${at.packed_bytes}) exceeds "room" (${at.room}).`);
    }
  }

  function checkProtectedSpec(spec, label, problems, map, req16) {
    if (Array.isArray(spec)) {
      if (spec.length !== 4 || !spec.every(Number.isInteger) || spec[2] <= 0 || spec[3] <= 0) problems.push(`${label}: must be [x, y, w, h] with positive w, h.`);
      return;
    }
    if (!isPlainObject(spec)) { problems.push(`${label}: must be an object or [x, y, w, h] rect.`); return; }
    if (spec.vram !== undefined && (!Array.isArray(spec.vram) || spec.vram.length !== 4 || !spec.vram.every(Number.isInteger) || spec.vram[2] <= 0 || spec.vram[3] <= 0)) {
      problems.push(`${label}: "vram" must be [x, y, w, h] with positive w, h.`);
    }
    if (spec.at !== undefined) checkAtLocation(spec.at, label, problems, map);
    else if (spec.row !== undefined || spec.exe !== undefined) checkAtLocation(spec, label, problems, map);
    else if (spec.vram === undefined) problems.push(`${label}: missing "at" or "vram".`);
    if (req16 && spec.colours !== undefined && spec.colours !== 16) problems.push(`${label}: "colours" must be 16.`);
  }

  function checkMap(map) {
    const problems = [];
    if (!isPlainObject(map)) { problems.push('Map must be a JSON object.'); return problems; }
    if (map.schema !== SCHEMA_VERSION) problems.push(`Unknown schema version: ${String(map.schema)}.`);
    if (typeof map.build !== 'string' || !map.build.trim()) problems.push('Missing or empty "build" field.');
    if (!isHexSha256(map.exe_sha256)) problems.push('Missing or invalid "exe_sha256".');
    if (!isHexSha256(map.archive_sha256)) problems.push('Missing or invalid "archive_sha256".');

    const seenIds = new Set();
    if (!Array.isArray(map.pictures)) {
      problems.push('Missing or invalid "pictures" array.');
    } else {
      for (let i = 0; i < map.pictures.length; i++) {
        const pic = map.pictures[i];
        const tag = isPlainObject(pic) && typeof pic.id === 'string' && pic.id ? `picture "${pic.id}"` : `pictures[${i}]`;
        if (!isPlainObject(pic)) { problems.push(`${tag}: must be an object.`); continue; }
        if (typeof pic.id !== 'string' || !pic.id.trim()) problems.push(`${tag}: missing or empty "id".`);
        else if (seenIds.has(pic.id)) problems.push(`Duplicate picture id: "${pic.id}".`);
        else seenIds.add(pic.id);

        if (typeof pic.kind !== 'string' || !KNOWN_KIND_SET.has(pic.kind)) {
          problems.push(`${tag}: unknown kind "${String(pic.kind)}".`);
        }
        if (typeof pic.label !== 'string' || !pic.label.trim()) problems.push(`${tag}: missing or empty "label".`);
        if (pic.parts !== undefined && pic.parts !== null) {
          if (pic.at !== undefined && pic.at !== null) checkAtLocation(pic.at, tag, problems, map);
          if (!Array.isArray(pic.parts) || pic.parts.length === 0) {
            problems.push(`${tag}: "parts" must be a non-empty array.`);
          } else {
            const bands = [];
            pic.parts.forEach((pt, pi) => {
              const pTag = `${tag} parts[${pi}]`;
              if (!isPlainObject(pt)) { problems.push(`${pTag}: must be an object.`); return; }
              checkAtLocation(pt.at, pTag, problems, map);
              if (!isNonNegInt(pt.y)) problems.push(`${pTag}: "y" must be a non-negative integer.`);
              if (!isPosInt(pt.height)) problems.push(`${pTag}: "height" must be a positive integer.`);
              if (isNonNegInt(pt.y) && isPosInt(pt.height)) bands.push({ y: pt.y, height: pt.height, pi });
            });
            if (isPosInt(pic.height) && bands.length === pic.parts.length) {
              bands.sort((a, b) => a.y - b.y || a.pi - b.pi);
              let cur = 0;
              for (const b of bands) {
                if (b.y > cur) problems.push(`${tag}: parts have a gap at y=${cur}..${b.y - 1}.`);
                else if (b.y < cur) problems.push(`${tag}: parts overlap at y=${b.y}..${Math.min(cur, b.y + b.height) - 1}.`);
                if (b.y + b.height > pic.height) problems.push(`${tag}: part at y=${b.y} exceeds height ${pic.height}.`);
                if (b.y + b.height > cur) cur = b.y + b.height;
              }
              if (cur < pic.height) problems.push(`${tag}: parts have a gap at y=${cur}..${pic.height - 1}.`);
            }
          }
        } else {
          checkAtLocation(pic.at, tag, problems, map);
        }
        if (pic.copies !== undefined && pic.copies !== null) {
          if (!isPlainObject(pic.copies)) problems.push(`${tag}: "copies" must be an object.`);
          else {
            if (!Array.isArray(pic.copies.rows) || pic.copies.rows.length === 0 || !pic.copies.rows.every(isNonNegInt)) {
              problems.push(`${tag}: "copies.rows" must be a non-empty array of non-negative integers.`);
            }
            if (pic.copies.path !== undefined && pic.copies.path !== null && (!Array.isArray(pic.copies.path) || !pic.copies.path.every(isNonNegInt))) {
              problems.push(`${tag}: "copies.path" must be an array of non-negative integers.`);
            }
            if (pic.copies.paths !== undefined && pic.copies.paths !== null &&
                (!Array.isArray(pic.copies.paths) || !pic.copies.paths.length || !pic.copies.paths.every((p) => Array.isArray(p) && p.every(isNonNegInt)))) {
              problems.push(`${tag}: "copies.paths" must be a non-empty array of paths.`);
            }
          }
        }

        const validBpp = pic.bpp === 4 || pic.bpp === 8;
        if (!validBpp) problems.push(`${tag}: "bpp" must be 4 or 8.`);
        if (!isPosInt(pic.width)) problems.push(`${tag}: "width" must be a positive integer.`);
        if (!isPosInt(pic.height)) problems.push(`${tag}: "height" must be a positive integer.`);
        if (!isPosInt(pic.stride)) problems.push(`${tag}: "stride" must be a positive integer.`);
        if (!isNonNegInt(pic.x)) problems.push(`${tag}: "x" must be a non-negative integer.`);
        if (!isNonNegInt(pic.y)) problems.push(`${tag}: "y" must be a non-negative integer.`);

        if (validBpp && isPosInt(pic.width) && isPosInt(pic.stride) && isNonNegInt(pic.x)) {
          const lineBytes = pic.bpp === 4 ? Math.ceil((pic.x + pic.width) / 2) : (pic.x + pic.width);
          if (lineBytes > pic.stride) {
            problems.push(`${tag}: x+width (${lineBytes} bytes) is outside stride (${pic.stride} bytes).`);
          }
        }
        if (isPlainObject(pic.at) && pic.at.pack === 'lzb') {
          const lzbLen = lzbUnpackedLen(pic.at, map);
          const inside = isNonNegInt(pic.at.inside) ? pic.at.inside : 0;
          if (isPosInt(lzbLen) && isPosInt(pic.height) && isPosInt(pic.stride) && isNonNegInt(pic.y) &&
              inside + (pic.y + pic.height) * pic.stride > lzbLen) {
            problems.push(`${tag}: picture bytes exceed LZB unpacked length.`);
          }
        }

        if (!Array.isArray(pic.palettes) || pic.palettes.length === 0) {
          problems.push(`${tag}: missing or empty "palettes" array.`);
        } else {
          pic.palettes.forEach((pal, pi) => {
            const pTag = `${tag} palette[${pi}]`;
            if (!isPlainObject(pal)) { problems.push(`${pTag}: must be an object.`); return; }
            checkAtLocation(pal.at, pTag, problems, map);
            if (pal.colours !== 16 && pal.colours !== 256) problems.push(`${pTag}: "colours" must be 16 or 256.`);
            else if (validBpp && pic.bpp === 4 && pal.colours !== 16) {
              problems.push(`${pTag}: 4-bit picture must use a 16-colour palette.`);
            }
            if (pal.used_by !== undefined && pal.used_by !== null && !isPosInt(pal.used_by)) {
              problems.push(`${pTag}: "used_by" must be a positive integer.`);
            }
          });
        }

        if (pic.transparent !== undefined && pic.transparent !== null) {
          const maxIdx = validBpp ? (1 << pic.bpp) - 1 : 255;
          if (!Number.isInteger(pic.transparent) || pic.transparent < 0 || pic.transparent > maxIdx) {
            problems.push(`${tag}: "transparent" index out of range 0..${maxIdx}.`);
          }
        }
        if (pic.shared_with !== undefined && pic.shared_with !== null &&
            (!Array.isArray(pic.shared_with) || !pic.shared_with.every((s) => typeof s === 'string'))) {
          problems.push(`${tag}: "shared_with" must be an array of picture ids.`);
        }
        if (pic.size_record !== undefined && pic.size_record !== null) {
          if (!isPlainObject(pic.size_record)) {
            problems.push(`${tag}: "size_record" must be an object or null.`);
          } else {
            checkAtLocation(pic.size_record.at, `${tag} size_record`, problems);
            if (!isPlainObject(pic.size_record.fields) ||
                !['u', 'v', 'w', 'h'].every((k) => isNonNegInt(pic.size_record.fields[k]))) {
              problems.push(`${tag} size_record: "fields" must have non-negative integer u, v, w, h.`);
            }
          }
        }
      }
      for (const pic of map.pictures) {
        if (!isPlainObject(pic) || !Array.isArray(pic.shared_with)) continue;
        for (const sid of pic.shared_with) {
          if (!seenIds.has(sid)) problems.push(`picture "${pic.id}": shared_with references unknown id "${sid}".`);
        }
      }
    }

    if (map.titles !== undefined && map.titles !== null) {
      if (!isPlainObject(map.titles)) {
        problems.push('"titles" must be an object.');
      } else {
        const t = map.titles;
        const validBands = [];
        if (!Array.isArray(t.bands) || t.bands.length === 0) {
          problems.push('titles: missing or empty "bands" array.');
        } else {
          t.bands.forEach((b, i) => {
            const bTag = `titles.bands[${i}]`;
            if (!isPlainObject(b)) { problems.push(`${bTag}: must be an object.`); return; }
            checkAtLocation(b.at, bTag, problems);
            if (!Array.isArray(b.vram) || b.vram.length !== 4 || !b.vram.every(Number.isInteger)) {
              problems.push(`${bTag}: "vram" must be [x, y, w, h] integers.`);
            } else {
              const [vx, vy, vw, vh] = b.vram;
              if (vx < 0 || vy < 0 || vw <= 0 || vh <= 0 ||
                  vx + vw > VRAM_WIDTH_WORDS || vy + vh > VRAM_HEIGHT_LINES) {
                problems.push(`${bTag}: vram [${b.vram.join(', ')}] is outside PS1 VRAM.`);
              } else {
                validBands.push(b.vram);
              }
            }
          });
        }
        if (!isPosInt(t.row_height)) problems.push('titles: "row_height" must be a positive integer.');
        if (!Array.isArray(t.bins) || t.bins.length === 0) {
          problems.push('titles: missing or empty "bins" array.');
        } else {
          t.bins.forEach((bin, i) => {
            if (!Array.isArray(bin) || bin.length !== 3 || !bin.every(Number.isInteger) ||
                bin[0] < 0 || bin[1] < 0 || bin[2] <= 0) {
              problems.push(`titles.bins[${i}]: invalid bin.`);
            } else if (isPosInt(t.row_height) && validBands.length > 0 &&
                !validBands.some(([vx, vy, vw, vh]) =>
                  bin[0] >= vx && bin[0] + bin[2] <= vx + vw && bin[1] >= vy && bin[1] + t.row_height <= vy + vh)) {
              problems.push(`titles.bins[${i}]: [${bin.join(', ')}] is outside all title bands.`);
            }
          });
        }
        if (t.reserved !== undefined && t.reserved !== null) {
          if (!Array.isArray(t.reserved)) problems.push('titles: "reserved" must be an array.');
          else t.reserved.forEach((r, i) => {
            if (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isInteger) || r[2] <= 0 || r[3] <= 0) {
              problems.push(`titles.reserved[${i}]: must be [x, y, w, h] with positive w, h.`);
            }
          });
        }
        if (!isPlainObject(t.palette)) problems.push('titles: missing "palette" object.');
        else {
          checkAtLocation(t.palette.at, 'titles.palette', problems, map);
          if (t.palette.colours !== 16) problems.push('titles.palette: "colours" must be 16.');
          if (t.palette.mask !== undefined && t.palette.mask !== null) checkProtectedSpec(t.palette.mask, 'titles.palette.mask', problems, map, false);
        }
        if (t.counterpart_palette !== undefined && t.counterpart_palette !== null) {
          checkProtectedSpec(t.counterpart_palette, 'titles.counterpart_palette', problems, map, true);
        }
        if (!isPlainObject(t.records)) problems.push('titles: missing "records" object.');
        else {
          checkAtLocation(t.records.at, 'titles.records', problems);
          if (!isPosInt(t.records.stride)) problems.push('titles.records: "stride" must be a positive integer.');
          if (!isPosInt(t.records.count)) problems.push('titles.records: "count" must be a positive integer.');
          if (!isPlainObject(t.records.fields)) problems.push('titles.records: missing "fields" object.');
          else {
            for (const f of ['track', 'width', 'u', 'tpage', 'groove', 'dy']) {
              const fv = t.records.fields[f];
              if (!isNonNegInt(fv) || (isPosInt(t.records.stride) && fv >= t.records.stride)) {
                problems.push(`titles.records.fields.${f}: out of range.`);
              }
            }
          }
        }
        if (t.slot !== undefined && t.slot !== null) {
          if (!isPlainObject(t.slot)) problems.push('titles.slot: must be an object.');
          else {
            const hasWideField = t.slot.wide !== undefined && t.slot.wide !== null;
            const wideObj = hasWideField && isPlainObject(t.slot.wide) ? t.slot.wide : null;
            if (hasWideField && !wideObj) problems.push('titles.slot.wide: must be an object or null.');
            checkAtLocation(t.slot.at, 'titles.slot', problems, map);
            if (!isPosInt(t.slot.heads)) problems.push('titles.slot: "heads" must be a positive integer.');
            if (!isPosInt(t.slot.stride)) problems.push('titles.slot: "stride" must be a positive integer.');
            if (!isPlainObject(t.slot.fields)) problems.push('titles.slot: missing "fields" object.');
            else {
              const reqFields = wideObj
                ? ['track', 'width', 'u', 'tpage', 'groove', 'dy', 'uploads']
                : ['track', 'width', 'u', 'tpage', 'groove', 'dy', 'image'];
              for (const f of reqFields) {
                const fv = t.slot.fields[f];
                const extra = f === 'uploads' ? 2 : 1;
                if (!isNonNegInt(fv) || (isPosInt(t.slot.stride) && fv + extra > t.slot.stride)) {
                  problems.push(`titles.slot.fields.${f}: out of range.`);
                }
              }
            }
            if (!isPlainObject(t.slot.tracks)) problems.push('titles.slot: missing "tracks" object.');
            else for (const [tk, ts] of Object.entries(t.slot.tracks)) {
              const sTag = `titles.slot.tracks[${tk}]`;
              if (!isPlainObject(ts)) { problems.push(`${sTag}: must be an object.`); continue; }
              if (!Array.isArray(ts.heads) || ts.heads.length === 0 || !ts.heads.every((h) => isNonNegInt(h) && (!isPosInt(t.slot.heads) || h < t.slot.heads))) {
                problems.push(`${sTag}: invalid "heads".`);
              }
              checkAtLocation(ts.image, `${sTag}.image`, problems, map);
              if (!isPosInt(ts.width)) problems.push(`${sTag}: "width" must be a positive integer.`);
              if (!isPosInt(ts.stride)) problems.push(`${sTag}: "stride" must be a positive integer.`);
              if (isPosInt(ts.width) && isPosInt(ts.stride) && ts.width > ts.stride * 2) problems.push(`${sTag}: width exceeds stride limit.`);
            }
            if (wideObj) {
              if (wideObj.version !== 1) {
                problems.push(`titles.slot.wide: unknown version "${String(wideObj.version)}".`);
              } else {
                const slotPath = isPlainObject(t.slot.at) ? normalizePath(t.slot.at.path) : [];
                if (slotPath.length === 0) problems.push('titles.slot: "at.path" must be non-empty for wide titles.');
                if (!Array.isArray(wideObj.groups) || wideObj.groups.length === 0) {
                  problems.push('titles.slot.wide: missing or empty "groups" array.');
                } else {
                  const seenTracks = new Set();
                  wideObj.groups.forEach((g, gi) => {
                    const gTag = `titles.slot.wide.groups[${gi}]`;
                    if (!isPlainObject(g)) { problems.push(`${gTag}: must be an object.`); return; }
                    if (!Array.isArray(g.tracks) || g.tracks.length === 0 || !g.tracks.every(isNonNegInt)) {
                      problems.push(`${gTag}: "tracks" must be a non-empty array of non-negative integers.`);
                    } else {
                      for (const tr of g.tracks) {
                        if (seenTracks.has(tr)) problems.push(`${gTag}: track ${tr} appears in more than one group.`);
                        else seenTracks.add(tr);
                      }
                    }
                    if (!Array.isArray(g.heads) || g.heads.length === 0 ||
                        !g.heads.every((h) => isNonNegInt(h) && (!isPosInt(t.slot.heads) || h < t.slot.heads))) {
                      problems.push(`${gTag}: invalid "heads".`);
                    }
                  });
                }
                if (!Array.isArray(wideObj.pages) || wideObj.pages.length === 0) {
                  problems.push('titles.slot.wide: missing or empty "pages" array.');
                } else {
                  wideObj.pages.forEach((pg, pi) => {
                    if (!Array.isArray(pg) || pg.length !== 2 || !Number.isInteger(pg[0]) || !Number.isInteger(pg[1]) ||
                        pg[0] < 0 || pg[0] % TPAGE_WIDTH_WORDS !== 0 || pg[0] + TPAGE_WIDTH_WORDS > VRAM_WIDTH_WORDS ||
                        pg[1] < 0 || (isPosInt(t.row_height) && pg[1] + t.row_height > VRAM_HEIGHT_LINES)) {
                      problems.push(`titles.slot.wide.pages[${pi}]: invalid page.`);
                    }
                  });
                }
                if (!Number.isInteger(wideObj.widest) || wideObj.widest < 1 || wideObj.widest > TITLE_MAX_WIDTH) {
                  problems.push(`titles.slot.wide: "widest" must be an integer in 1..${TITLE_MAX_WIDTH}.`);
                }
                if (!isNonNegInt(wideObj.empty_rows) || (isPosInt(t.row_height) && wideObj.empty_rows >= t.row_height)) {
                  problems.push('titles.slot.wide: "empty_rows" must be a non-negative integer below row_height.');
                }
                if (!isPlainObject(wideObj.uploads)) {
                  problems.push('titles.slot.wide: missing "uploads" object.');
                } else {
                  const u = wideObj.uploads;
                  if (!isPosInt(u.stride)) problems.push('titles.slot.wide.uploads: "stride" must be a positive integer.');
                  if (!isPlainObject(u.fields)) problems.push('titles.slot.wide.uploads: missing "fields" object.');
                  else for (const f of ['x', 'y', 'w', 'h', 'child', 'offset']) {
                    const fv = u.fields[f];
                    if (!isNonNegInt(fv) || (isPosInt(u.stride) && fv + 2 > u.stride)) {
                      problems.push(`titles.slot.wide.uploads.fields.${f}: out of range.`);
                    }
                  }
                }
                if (!isPosInt(wideObj.child_limit)) {
                  problems.push('titles.slot.wide: "child_limit" must be a positive integer.');
                }
              }
            }
          }
        }
        if (t.pack !== undefined && t.pack !== null) {
          if (!isPlainObject(t.pack)) problems.push('titles.pack: must be an object.');
          else {
            if (!isNonNegInt(t.pack.row)) problems.push('titles.pack: "row" must be a non-negative integer.');
            if (!isPosInt(t.pack.limit)) problems.push('titles.pack: "limit" must be a positive integer.');
          }
        }
        if (t.lists !== undefined && t.lists !== null) {
          if (!Array.isArray(t.lists)) problems.push('titles.lists: must be an array.');
          else t.lists.forEach((lst, li) => {
            const lTag = `titles.lists[${li}]`;
            if (!isPlainObject(lst)) { problems.push(`${lTag}: must be an object.`); return; }
            checkAtLocation(lst.at, lTag, problems, map);
            if (!isPosInt(lst.stride)) problems.push(`${lTag}: "stride" must be a positive integer.`);
            if (!isPosInt(lst.count)) problems.push(`${lTag}: "count" must be a positive integer.`);
            if (!isPlainObject(lst.fields)) problems.push(`${lTag}: missing "fields" object.`);
            else for (const f of ['width', 'u', 'tpage', 'drawn_width']) {
              const fv = lst.fields[f];
              if (!isNonNegInt(fv) || (isPosInt(lst.stride) && fv >= lst.stride)) problems.push(`${lTag}.fields.${f}: out of range.`);
            }
            if (!Array.isArray(lst.entries)) problems.push(`${lTag}: missing "entries" array.`);
            else lst.entries.forEach((ent, ei) => {
              if (!isPlainObject(ent) || !Number.isInteger(ent.track)) { problems.push(`${lTag}.entries[${ei}]: invalid entry.`); return; }
              if (ent.image !== undefined && ent.image !== null) {
                checkAtLocation(ent.image, `${lTag}.entries[${ei}].image`, problems, map);
                if (!isPosInt(ent.image.stride)) problems.push(`${lTag}.entries[${ei}].image: invalid "stride".`);
              }
            });
            if (lst.more !== undefined && lst.more !== null) {
              const mTag = `${lTag}.more`;
              if (!isPlainObject(lst.more)) { problems.push(`${mTag}: must be an object.`); return; }
              if (!isPlainObject(lst.more.uploads)) {
                problems.push(`${mTag}: missing "uploads" object.`);
              } else {
                const u = lst.more.uploads;
                checkAtLocation(u.at, `${mTag}.uploads`, problems, map);
                if (!isPlainObject(u.count)) problems.push(`${mTag}.uploads: missing "count" object.`);
                else checkAtLocation(u.count.at, `${mTag}.uploads.count`, problems, map);
                if (!isPosInt(u.stride)) problems.push(`${mTag}.uploads: "stride" must be a positive integer.`);
                if (!isPlainObject(u.fields)) problems.push(`${mTag}.uploads: missing "fields" object.`);
                else {
                  for (const f of ['x', 'y', 'w', 'h', 'offset']) {
                    const fv = u.fields[f];
                    const sz = f === 'offset' ? 4 : 2;
                    if (!isNonNegInt(fv) || (isPosInt(u.stride) && fv + sz > u.stride)) {
                      problems.push(`${mTag}.uploads.fields.${f}: out of range.`);
                    }
                  }
                }
                if (!isNonNegInt(u.keep_last)) problems.push(`${mTag}.uploads: "keep_last" must be a non-negative integer.`);
              }
              if (!Array.isArray(lst.more.free)) {
                problems.push(`${mTag}: missing "free" array.`);
              } else {
                lst.more.free.forEach((sp, fi) => {
                  const fTag = `${mTag}.free[${fi}]`;
                  if (!isPlainObject(sp)) { problems.push(`${fTag}: must be an object.`); return; }
                  if (!Array.isArray(sp.vram) || sp.vram.length !== 4 || !sp.vram.every(Number.isInteger) ||
                      sp.vram[0] < 0 || sp.vram[1] < 0 || sp.vram[2] <= 0 || sp.vram[3] <= 0 ||
                      sp.vram[0] + sp.vram[2] > VRAM_WIDTH_WORDS || sp.vram[1] + sp.vram[3] > VRAM_HEIGHT_LINES) {
                    problems.push(`${fTag}: invalid "vram" rect.`);
                  }
                  if (sp.proven !== undefined && typeof sp.proven !== 'boolean') {
                    problems.push(`${fTag}: "proven" must be a boolean.`);
                  }
                });
              }
            }
          });
        }
        if (!isPlainObject(t.tracks)) problems.push('titles: missing "tracks" object.');
      }
    }
    if (map.portrait_pack !== undefined && map.portrait_pack !== null) {
      const pp = map.portrait_pack;
      if (!isPlainObject(pp)) problems.push('portrait_pack: must be an object.');
      else {
        if (!isNonNegInt(pp.row)) problems.push('portrait_pack: "row" must be a non-negative integer.');
        if (parseExeAddr(pp.address) < 0) problems.push(`portrait_pack: invalid address "${String(pp.address)}".`);
        if (!isPlainObject(pp.pointers)) problems.push('portrait_pack: missing "pointers" object.');
        else {
          checkAtLocation(pp.pointers.at, 'portrait_pack.pointers', problems, map);
          if (!isPosInt(pp.pointers.count)) problems.push('portrait_pack.pointers: "count" must be a positive integer.');
        }
        if (!isPosInt(pp.image_bytes)) problems.push('portrait_pack: "image_bytes" must be a positive integer.');
        if (pp.align !== undefined && pp.align !== null && !isPosInt(pp.align)) problems.push('portrait_pack: "align" must be a positive integer.');
        if (!Array.isArray(pp.room) || pp.room.length === 0) problems.push('portrait_pack: "room" must be a non-empty array.');
        else pp.room.forEach((rng, ri) => {
          if (!Array.isArray(rng) || rng.length !== 2 || !isNonNegInt(rng[0]) || !isNonNegInt(rng[1]) || rng[1] <= rng[0]) {
            problems.push(`portrait_pack.room[${ri}]: must be [start, end] with 0 <= start < end.`);
          }
        });
      }
    }
    return problems;
  }

  async function matchesDisc(map, disc) {
    if (!isPlainObject(map) || !isPlainObject(disc) || !disc.exe || !disc.archive) return false;
    if (!isHexSha256(map.exe_sha256) || !isHexSha256(map.archive_sha256)) return false;
    const [exeHash, archHash] = await Promise.all([sha256Hex(disc.exe), sha256Hex(disc.archive)]);
    return exeHash === map.exe_sha256.toLowerCase() && archHash === map.archive_sha256.toLowerCase();
  }

  function isOtherGroupPicture(pic, fam) {
    if (fam && (fam.slug === 'random' || /^random$/i.test(String(fam.name || '')))) return true;
    const lbl = typeof pic.label === 'string' ? pic.label.trim() : '';
    if (/^(random|1st groove)\b/i.test(lbl)) return true;
    const pid = typeof pic.id === 'string' ? pic.id : '';
    if (/(?:^|\/)(random|1st-groove)(?:\/|$)/i.test(pid)) return true;
    return false;
  }

  function list(map, kind) {
    if (!isPlainObject(map) || !Array.isArray(map.pictures)) throw new TypeError('map must have a pictures array.');
    const familyByObject = new Map();
    const families = isPlainObject(map.variants) && Array.isArray(map.variants.families) ? map.variants.families : null;
    if (families) {
      for (const fam of families) {
        if (isPlainObject(fam) && Number.isInteger(fam.object)) familyByObject.set(fam.object, fam);
      }
    }
    const hasFamilies = familyByObject.size > 0;
    const groups = new Map();
    const otherGroup = { dancer: 'other', name: 'Other', pictures: [] };
    for (const pic of map.pictures) {
      if (kind !== undefined && kind !== null && pic.kind !== kind) continue;
      if (pic.shown === false) continue; // the game never shows it
      const entry = {
        id: pic.id, kind: pic.kind, label: pic.label, object: pic.object,
        identity: pic.identity, variant: pic.variant, width: pic.width, height: pic.height,
        bpp: pic.bpp, shared_with: Array.isArray(pic.shared_with) ? pic.shared_with.slice() : [],
      };
      if (hasFamilies) {
        const fam = Number.isInteger(pic.object) ? familyByObject.get(pic.object) : null;
        if (fam && !isOtherGroupPicture(pic, fam)) {
          if (!groups.has(pic.object)) groups.set(pic.object, { dancer: pic.object, name: fam.name, pictures: [] });
          groups.get(pic.object).pictures.push(entry);
        } else {
          otherGroup.pictures.push(entry);
        }
      } else {
        const hasId = pic.identity !== undefined && pic.identity !== null && pic.identity !== '';
        const hasObj = pic.object !== undefined && pic.object !== null && pic.object !== '';
        const dancer = hasId ? pic.identity : (hasObj ? pic.object : 'other');
        if (dancer === 'other' || isOtherGroupPicture(pic, null)) {
          otherGroup.pictures.push(entry);
        } else {
          if (!groups.has(dancer)) groups.set(dancer, { dancer, pictures: [] });
          groups.get(dancer).pictures.push(entry);
        }
      }
    }
    const out = Array.from(groups.values());
    if (otherGroup.pictures.length > 0) out.push(otherGroup);
    return out;
  }

  function findPicture(map, id) {
    if (!isPlainObject(map) || !Array.isArray(map.pictures)) throw new TypeError('map must have a pictures array.');
    const pic = map.pictures.find((p) => p && p.id === id);
    if (!pic) throw new Error(`Unknown picture id: "${String(id)}".`);
    return pic;
  }

  function primaryPaletteIndex(pic) {
    const idx = pic.palettes.findIndex((p) => p && p.use === 'normal');
    return idx >= 0 ? idx : 0;
  }

  function atRegionsOverlap(a, lenA, b, lenB) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    if (a.exe !== undefined || b.exe !== undefined) {
      if (a.exe === undefined || b.exe === undefined) return false;
      const addrA = parseExeAddr(a.exe), addrB = parseExeAddr(b.exe);
      return addrA >= 0 && addrB >= 0 && addrA < addrB + lenB && addrB < addrA + lenA;
    }
    if (a.row !== b.row || (a.pack || null) !== (b.pack || null)) return false;
    const pA = normalizePath(a.path), pB = normalizePath(b.path);
    if (pA.length !== pB.length || pA.some((v, i) => v !== pB[i])) return false;
    const offA = a.offset || 0, offB = b.offset || 0;
    if (a.pack === 'lzb') {
      if (offA !== offB) return false;
      const inA = a.inside || 0, inB = b.inside || 0;
      return inA < inB + lenB && inB < inA + lenA;
    }
    return offA < offB + lenB && offB < offA + lenA;
  }

  function sameAt(a, b) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    if (a.exe !== undefined || b.exe !== undefined) return a.exe !== undefined && b.exe !== undefined && parseExeAddr(a.exe) === parseExeAddr(b.exe);
    const pA = normalizePath(a.path), pB = normalizePath(b.path);
    return a.row === b.row && (a.pack || null) === (b.pack || null) && (a.offset || 0) === (b.offset || 0) &&
      (a.inside || 0) === (b.inside || 0) && pA.length === pB.length && pA.every((v, i) => v === pB[i]);
  }

  // The same stored pixels drawn with the same colour tables: a new picture replaces both completely.
  function isSamePicture(a, b) {
    return sameAt(a.at, b.at) && ['width', 'height', 'stride', 'bpp'].every((k) => a[k] === b[k]) &&
      (a.x || 0) === (b.x || 0) && (a.y || 0) === (b.y || 0) &&
      Array.isArray(a.palettes) && Array.isArray(b.palettes) && a.palettes.length === b.palettes.length &&
      a.palettes.every((p, i) => p.colours === b.palettes[i].colours && sameAt(p.at, b.palettes[i].at));
  }

  // Whether a picture may bring its own colours. others: pictures that would change colour without changing their pixels.
  function ownColours(map, id) {
    const pic = findPicture(map, id);
    const twins = map.pictures.filter((p) => p && p.id !== pic.id && isSamePicture(pic, p)).length;
    const others = paletteSharingOthers(map, pic);
    const uncounted = pic.palettes.some((p) => p && Number.isInteger(p.used_by) && p.used_by > twins + 1);
    return { allowed: others.length === 0 && !uncounted, others };
  }

  function paletteSharingOthers(map, pic) {
    const others = new Set();
    if (Array.isArray(pic.shared_with)) {
      for (const sid of pic.shared_with) if (sid !== pic.id) others.add(sid);
    }
    for (const other of map.pictures) {
      if (!other || other.id === pic.id) continue;
      if (Array.isArray(other.shared_with) && other.shared_with.includes(pic.id)) {
        others.add(other.id);
        continue;
      }
      if (!Array.isArray(other.palettes) || !Array.isArray(pic.palettes)) continue;
      if (pic.palettes.some((pA) => other.palettes.some((pB) =>
          atRegionsOverlap(pA.at, pA.colours * 2, pB.at, pB.colours * 2)))) {
        others.add(other.id);
      }
    }
    return Array.from(others).filter((id) => {
      const other = map.pictures.find((p) => p && p.id === id);
      return !other || !isSamePicture(pic, other);
    });
  }

  // ---- Reading & writing picture texels ----

  function extractTexels(sheet, pic) {
    const { width, height, stride, bpp } = pic;
    const x0 = pic.x || 0, y0 = pic.y || 0;
    const indices = new Uint8Array(width * height);
    for (let py = 0; py < height; py++) {
      const lineOff = (y0 + py) * stride;
      const dstRow = py * width;
      for (let px = 0; px < width; px++) {
        const sx = x0 + px;
        indices[dstRow + px] = bpp === 4
          ? ((sheet[lineOff + (sx >>> 1)] >>> ((sx & 1) * 4)) & 0x0F)
          : sheet[lineOff + sx];
      }
    }
    return indices;
  }

  function writeTexels(sheet, pic, indices) {
    const { width, height, stride, bpp } = pic;
    const x0 = pic.x || 0, y0 = pic.y || 0;
    for (let py = 0; py < height; py++) {
      const lineOff = (y0 + py) * stride;
      const srcRow = py * width;
      for (let px = 0; px < width; px++) {
        const sx = x0 + px;
        if (bpp === 4) {
          const byteOff = lineOff + (sx >>> 1);
          const shift = (sx & 1) * 4;
          sheet[byteOff] = (sheet[byteOff] & ~(0x0F << shift)) | ((indices[srcRow + px] & 0x0F) << shift);
        } else {
          sheet[lineOff + sx] = indices[srcRow + px] & 0xFF;
        }
      }
    }
  }

  async function readPictureWithCtx(map, id, source, readCtx, overrideAt) {
    const pic = findPicture(map, id);
    const ctx = readCtx || createReadCtx(source, map);
    let indices;
    if (Array.isArray(pic.parts) && pic.parts.length > 0) {
      indices = new Uint8Array(pic.width * pic.height);
      for (const part of pic.parts) {
        const bandBuf = await readAt(part.at, part.height * pic.stride, source, map, ctx);
        indices.set(extractTexels(bandBuf, { ...pic, y: 0, height: part.height }), part.y * pic.width);
      }
    } else {
      const sheet = await readAt(overrideAt ? overrideAt(pic.at) : pic.at, ((pic.y || 0) + pic.height) * pic.stride, source, map, ctx);
      indices = extractTexels(sheet, pic);
    }
    const palettes = new Array(pic.palettes.length);
    for (let i = 0; i < pic.palettes.length; i++) {
      const palSpec = pic.palettes[i];
      palettes[i] = decodePaletteBytes(await readAt(overrideAt ? overrideAt(palSpec.at) : palSpec.at, palSpec.colours * 2, source, map, ctx), palSpec.colours);
    }
    const rgba = decodeIndexedToRgba(indices, palettes[primaryPaletteIndex(pic)], pic.width, pic.height);
    return { width: pic.width, height: pic.height, rgba, indices, palettes };
  }

  async function readPicture(map, id, source) {
    return readPictureWithCtx(map, id, source, createReadCtx(source, map), null);
  }

  // ---- Fitting pictures (area-averaged alpha-weighted scaling + TIM encoding) ----

  function resampleImage(image, dstW, dstH, fit, screenAspect) {
    const { width: srcW, height: srcH, data: srcData } = image;
    const texelAspect = screenAspect ? PS1_TEXEL_ASPECT : 1;
    const effDstW = dstW * texelAspect;
    let drawTexW = dstW, drawTexH = dstH, offX = 0, offY = 0;

    if (fit === 'contain' || fit === 'cover') {
      const scale = fit === 'contain'
        ? Math.min(effDstW / srcW, dstH / srcH)
        : Math.max(effDstW / srcW, dstH / srcH);
      drawTexW = (srcW * scale) / texelAspect;
      drawTexH = srcH * scale;
      offX = (dstW - drawTexW) / 2;
      offY = (dstH - drawTexH) / 2;
    } else if (fit !== 'stretch') {
      throw new Error(`Unknown fit mode: "${String(fit)}". Expected "contain", "stretch", or "cover".`);
    }

    const out = new Uint8Array(dstW * dstH * 4);
    for (let dy = 0; dy < dstH; dy++) {
      const sy0 = ((dy - offY) / drawTexH) * srcH;
      const sy1 = ((dy + 1 - offY) / drawTexH) * srcH;
      const cy0 = Math.max(0, sy0), cy1 = Math.min(srcH, sy1);
      const iyStart = Math.floor(cy0), iyEnd = Math.ceil(cy1) - 1;

      for (let dx = 0; dx < dstW; dx++) {
        const sx0 = ((dx - offX) / drawTexW) * srcW;
        const sx1 = ((dx + 1 - offX) / drawTexW) * srcW;
        const cx0 = Math.max(0, sx0), cx1 = Math.min(srcW, sx1);
        if (cx1 <= cx0 || cy1 <= cy0) continue;

        const totalArea = (sx1 - sx0) * (sy1 - sy0);
        const ixStart = Math.floor(cx0), ixEnd = Math.ceil(cx1) - 1;
        let sumR = 0, sumG = 0, sumB = 0, sumA = 0;
        for (let iy = iyStart; iy <= iyEnd; iy++) {
          const wy = Math.min(iy + 1, cy1) - Math.max(iy, cy0);
          if (wy <= 0) continue;
          const rowBase = iy * srcW;
          for (let ix = ixStart; ix <= ixEnd; ix++) {
            const wx = Math.min(ix + 1, cx1) - Math.max(ix, cx0);
            if (wx <= 0) continue;
            const sOff = (rowBase + ix) * 4;
            const aw = (srcData[sOff + 3] / 255) * wx * wy;
            sumR += srcData[sOff] * aw;
            sumG += srcData[sOff + 1] * aw;
            sumB += srcData[sOff + 2] * aw;
            sumA += aw;
          }
        }
        const outA = Math.min(255, Math.max(0, Math.round((sumA / totalArea) * 255)));
        if (sumA > 1e-9 && outA > 0) {
          const dOff = (dy * dstW + dx) * 4;
          out[dOff] = Math.min(255, Math.max(0, Math.round(sumR / sumA)));
          out[dOff + 1] = Math.min(255, Math.max(0, Math.round(sumG / sumA)));
          out[dOff + 2] = Math.min(255, Math.max(0, Math.round(sumB / sumA)));
          out[dOff + 3] = outA;
        }
      }
    }
    return out;
  }

  function buildTemplateTim(bpp, widthWords, height, palette, fillIndex) {
    const flags = bpp === 4 ? 8 : 9;
    const capacity = bpp === 4 ? 16 : 256;
    const clutSize = 12 + capacity * 2;
    const imgSize = 12 + widthWords * height * 2;
    const tim = new Uint8Array(8 + clutSize + imgSize);
    const dv = new DataView(tim.buffer);
    dv.setUint32(0, 0x10, true);
    dv.setUint32(4, flags, true);
    dv.setUint32(8, clutSize, true);
    dv.setUint16(16, capacity, true);
    dv.setUint16(18, 1, true);
    for (let i = 0; i < capacity; i++) dv.setUint16(20 + i * 2, i < palette.length ? palette[i] : 0, true);
    const imgOff = 8 + clutSize;
    dv.setUint32(imgOff, imgSize, true);
    dv.setUint16(imgOff + 8, widthWords, true);
    dv.setUint16(imgOff + 10, height, true);
    if (fillIndex) {
      tim.fill(bpp === 4 ? ((fillIndex & 0x0F) | ((fillIndex & 0x0F) << 4)) : (fillIndex & 0xFF), imgOff + 12);
    }
    return { tim, pixelsAt: imgOff + 12, clutAt: 20 };
  }

  function fitPicture(map, id, image, options) {
    const pic = findPicture(map, id);
    if (!isPlainObject(image) || !isPosInt(image.width) || !isPosInt(image.height)) {
      throw new TypeError('image must have positive integer width, height, and RGBA data.');
    }
    const data = image.data;
    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
        data.length !== image.width * image.height * 4) {
      throw new TypeError('image.data must be a Uint8Array or Uint8ClampedArray of length width * height * 4.');
    }

    const opts = isPlainObject(options) ? options : {};
    if (opts.mode !== undefined && opts.mode !== 'keep-palette' && opts.mode !== 'new-palette') {
      throw new Error(`Unknown fitPicture mode: "${String(opts.mode)}".`);
    }
    const fit = opts.fit || 'contain';
    const screenAspect = opts.screenAspect !== undefined
      ? Boolean(opts.screenAspect)
      : (opts.aspectCorrect !== undefined ? Boolean(opts.aspectCorrect) : true);
    const transparentAlpha = opts.transparentAlpha !== undefined ? opts.transparentAlpha : 128;
    const keepStp = opts.keepStp !== undefined ? Boolean(opts.keepStp) : true;
    const existingPalettes = opts.palettes || opts.existingPalettes || null;
    const primaryIdx = primaryPaletteIndex(pic);
    const own = ownColours(map, id);
    const replacePalette = opts.palette === 'replace';
    const mode = replacePalette ? 'new-palette' : (opts.mode || 'keep-palette');
    const capacity = pic.bpp === 4 ? 16 : 256;
    const transIdx = Number.isInteger(pic.transparent) ? pic.transparent : 0;
    const warnings = [];

    if (mode === 'new-palette' && !replacePalette) {
      if (!own.allowed) {
        throw new Error(`Cannot use "new-palette" for "${id}" because its palette is shared with: ${own.others.join(', ') || 'other pictures'}.`);
      }
    } else if (mode === 'keep-palette' && (!Array.isArray(existingPalettes) || !existingPalettes[primaryIdx])) {
      throw new Error('Mode "keep-palette" requires existing palettes in options.palettes.');
    }

    const scaledRgba = resampleImage(image, pic.width, pic.height, fit, screenAspect);
    const ppw = pic.bpp === 4 ? 4 : 2;
    const widthWords = Math.ceil(pic.width / ppw);
    const paddedW = widthWords * ppw;
    let encodeRgba = scaledRgba;
    if (paddedW !== pic.width) {
      encodeRgba = new Uint8Array(paddedW * pic.height * 4);
      for (let y = 0; y < pic.height; y++) {
        const sRow = y * pic.width * 4, dRow = y * paddedW * 4;
        encodeRgba.set(scaledRgba.subarray(sRow, sRow + pic.width * 4), dRow);
        const last = scaledRgba.subarray(sRow + (pic.width - 1) * 4, sRow + pic.width * 4);
        for (let x = pic.width; x < paddedW; x++) encodeRgba.set(last, dRow + x * 4);
      }
    }

    const basePal = existingPalettes && existingPalettes[primaryIdx]
      ? Uint16Array.from(existingPalettes[primaryIdx])
      : new Uint16Array(capacity);
    const { tim, pixelsAt, clutAt } = buildTemplateTim(pic.bpp, widthWords, pic.height, basePal, transIdx);
    const encoded = ArchiveEdit.encodeTim(encodeRgba, tim, { mode, clutRow: 0, transparentAlpha, keepStp });

    const outPal = decodePaletteBytes(encoded.bytes.subarray(clutAt, clutAt + capacity * 2), capacity);
    const indices = new Uint8Array(pic.width * pic.height);
    const rowStride = widthWords * 2;
    for (let y = 0; y < pic.height; y++) {
      const sLine = pixelsAt + y * rowStride, dLine = y * pic.width;
      for (let x = 0; x < pic.width; x++) {
        indices[dLine + x] = pic.bpp === 4
          ? ((encoded.bytes[sLine + (x >>> 1)] >>> ((x & 1) * 4)) & 0x0F)
          : encoded.bytes[sLine + x];
      }
    }

    if (mode === 'new-palette' && transIdx !== 0 && outPal[0] === 0 && outPal[transIdx] !== 0) {
      const tmp = outPal[transIdx];
      outPal[transIdx] = outPal[0];
      outPal[0] = tmp;
      for (let i = 0; i < indices.length; i++) {
        if (indices[i] === 0) indices[i] = transIdx;
        else if (indices[i] === transIdx) indices[i] = 0;
      }
    }
    if (mode === 'keep-palette' && !outPal.includes(0)) {
      let hadTrans = false;
      for (let i = 0; i < indices.length; i++) {
        if (scaledRgba[i * 4 + 3] < transparentAlpha) { indices[i] = transIdx; hadTrans = true; }
      }
      if (hadTrans) {
        warnings.push(`Existing palette for "${id}" has no 0x0000 entry; transparent pixels mapped to index ${transIdx}.`);
      }
    }
    if (encoded.report.maxError > 8) {
      warnings.push(`Colour match error is high (max RGB555 distance ${encoded.report.maxError.toFixed(1)}).`);
    }

    const outPalettes = pic.palettes.map((palSpec, idx) => {
      if (idx === primaryIdx) return mode === 'keep-palette' ? Uint16Array.from(existingPalettes[primaryIdx]) : outPal;
      if (existingPalettes && existingPalettes[idx]) return Uint16Array.from(existingPalettes[idx]);
      return mode === 'keep-palette' ? null : outPal.slice(0, palSpec.colours);
    });
    return {
      indices,
      palettes: outPalettes,
      preview: decodeIndexedToRgba(indices, outPal, pic.width, pic.height),
      warnings,
    };
  }

  // ---- Titles: reading, glyph rendering, bin packing ----

  function findBandForRect(bands, xWords, yLines, wWords, hLines) {
    return bands.findIndex(({ vram: [bx, by, bw, bh] }) =>
      xWords >= bx && xWords + wWords <= bx + bw && yLines >= by && yLines + hLines <= by + bh
    );
  }

  const titleWideMetaCache = new WeakMap();

  function buildGroupByTrack(wide) {
    const byTrack = new Map();
    if (!wide || !Array.isArray(wide.groups)) return byTrack;
    for (const g of wide.groups) {
      if (!isPlainObject(g) || !Array.isArray(g.tracks)) continue;
      for (const tr of g.tracks) byTrack.set(tr, g);
    }
    return byTrack;
  }

  function findGroupUpload(heads, group, childNumber, xWords, yLines) {
    if (!group || !Array.isArray(group.heads)) return null;
    for (let i = 0; i < group.heads.length; i++) {
      const h = heads[group.heads[i]];
      if (!h || !Array.isArray(h.uploads)) continue;
      for (let j = 0; j < h.uploads.length; j++) {
        const e = h.uploads[j];
        if (e.child === childNumber && e.x === xWords && e.y === yLines) return e;
      }
    }
    return null;
  }

  function extractBandTitle(bands, tSpec, bandIdx, xWords, yLines, u, width, rowHeight) {
    const [bx, by, bw] = tSpec.bands[bandIdx].vram;
    const bandBuf = bands[bandIdx];
    const stride = bw * 2;
    const localTexX = (xWords - bx) * 4 + (u & 3);
    const localY = yLines - by;
    const indices = new Uint8Array(width * rowHeight);
    for (let py = 0; py < rowHeight; py++) {
      const sLine = (localY + py) * stride, dLine = py * width;
      for (let px = 0; px < width; px++) {
        const sx = localTexX + px;
        indices[dLine + px] = (bandBuf[sLine + (sx >>> 1)] >>> ((sx & 1) * 4)) & 0x0F;
      }
    }
    return indices;
  }

  async function readTitleState(map, source, readCtx) {
    if (!isPlainObject(map) || !isPlainObject(map.titles)) throw new TypeError('map.titles is required.');
    const ctx = readCtx || createReadCtx(source, map);
    const tSpec = map.titles;
    const rowHeight = tSpec.row_height;
    const bands = new Array(tSpec.bands.length);
    for (let i = 0; i < tSpec.bands.length; i++) {
      const [, , bw, bh] = tSpec.bands[i].vram;
      bands[i] = (await readAt(tSpec.bands[i].at, bw * 2 * bh, source, map, ctx)).slice();
    }
    const palette = decodePaletteBytes(await readAt(tSpec.palette.at, tSpec.palette.colours * 2, source, map, ctx), tSpec.palette.colours);
    const recSpec = tSpec.records;
    const recBytes = (await readAt(recSpec.at, recSpec.count * recSpec.stride, source, map, ctx)).slice();
    const f = recSpec.fields;

    const isWide = hasWideTitles(map);
    let slotChild = null, wideHeads = null, childNumber = -1, stripY = TITLE_PAGE_Y, groupByTrack = null;
    if (isWide) {
      const TitleSlots = getTitleSlots();
      const slotSpec = tSpec.slot;
      childNumber = getWideSlotChildNumber(slotSpec);
      stripY = getWideStripY(slotSpec.wide);
      slotChild = (await readWholeChild(slotSpec.at, source, map, ctx)).slice();
      wideHeads = TitleSlots.parse(slotChild, slotSpec, { rowHeight, childNumber });
      groupByTrack = buildGroupByTrack(slotSpec.wide);
    }

    const titles = [];
    for (let i = 0; i < recSpec.count; i++) {
      const base = i * recSpec.stride;
      const track = recBytes[base + f.track];
      const width = recBytes[base + f.width];
      const u = recBytes[base + f.u];
      const tpage = recBytes[base + f.tpage];
      const groove = recBytes[base + f.groove];
      const dy = recBytes[base + f.dy];

      const xWords = (tpage & 0x0F) * TPAGE_WIDTH_WORDS + (u >>> 2);
      const yLines = ((tpage & 0x10) ? 256 : 0) + stripY;
      const wWords = Math.ceil((isWide ? (u & 3) + width : width) / 4);
      let indices = new Uint8Array(width * rowHeight);
      let isOwn = false;

      if (width > 0) {
        const upload = isWide ? findGroupUpload(wideHeads, groupByTrack.get(track), childNumber, xWords, yLines) : null;
        if (upload) {
          if (upload.h < rowHeight || upload.w * 4 < width + (u & 3)) {
            throw new Error(`Could not read the title for "${songLabelFor(tSpec, track)}": its stored image is too small.`);
          }
          indices = extractTexels(upload.image, { width, height: rowHeight, stride: upload.w * 2, bpp: 4, x: u & 3, y: 0 });
          isOwn = true;
        } else {
          const bandIdx = findBandForRect(tSpec.bands, xWords, yLines, wWords, rowHeight);
          if (bandIdx < 0) {
            if (isWide) throw new Error(`Could not read the title for "${songLabelFor(tSpec, track)}": its image is missing.`);
            throw new RangeError(`Title track ${track} at VRAM (${xWords}, ${yLines}) is outside all bands.`);
          }
          indices = extractBandTitle(bands, tSpec, bandIdx, xWords, yLines, u, width, rowHeight);
        }
      }
      const name = tSpec.tracks && Object.prototype.hasOwnProperty.call(tSpec.tracks, String(track))
        ? tSpec.tracks[String(track)] : null;
      const entry = {
        track, name, width, indices,
        rgba: decodeIndexedToRgba(indices, palette, width, rowHeight),
        x: xWords, y: yLines, u, tpage, dy, groove, recordIndex: i,
      };
      if (isOwn) entry.own = true;
      titles.push(entry);
    }
    if (isPlainObject(tSpec.slot) && isPlainObject(tSpec.slot.tracks)) {
      const slotSpec = tSpec.slot;
      if (isWide) {
        const sf = slotSpec.fields;
        for (const [tk, ts] of Object.entries(slotSpec.tracks)) {
          const track = Number(tk);
          const group = groupByTrack.get(track);
          const headCandidates = Array.isArray(ts.heads) && ts.heads.length > 0 ? ts.heads : (group ? group.heads : []);
          let headObj = null;
          for (const hIdx of headCandidates) {
            const h = wideHeads[hIdx];
            if (h && h.record[sf.width] !== 0 && h.record[sf.track] === track) { headObj = h; break; }
          }
          if (!headObj && headCandidates.length > 0) headObj = wideHeads[headCandidates[0]];
          if (!headObj) throw new Error(`Could not read the title for "${songLabelFor(tSpec, track)}": its record is missing.`);
          const hRec = headObj.record;
          const width = hRec[sf.width];
          const u = hRec[sf.u];
          const tpage = hRec[sf.tpage];
          const groove = hRec[sf.groove];
          const dy = hRec[sf.dy];
          const xWords = (tpage & 0x0F) * TPAGE_WIDTH_WORDS + (u >>> 2);
          const yLines = ((tpage & 0x10) ? 256 : 0) + stripY;
          const wWords = Math.ceil(((u & 3) + width) / 4);
          let upload = headObj.uploads.find((e) => e.child === childNumber && e.x === xWords && e.y === yLines) || null;
          if (!upload) upload = findGroupUpload(wideHeads, group, childNumber, xWords, yLines);
          let indices, stride, isOwn = false;
          if (upload) {
            if (upload.h < rowHeight || upload.w * 4 < width + (u & 3)) {
              throw new Error(`Could not read the title for "${songLabelFor(tSpec, track)}": its stored image is too small.`);
            }
            stride = upload.w * 2;
            indices = extractTexels(upload.image, { width, height: rowHeight, stride, bpp: 4, x: u & 3, y: 0 });
            isOwn = true;
          } else {
            const bandIdx = findBandForRect(tSpec.bands, xWords, yLines, wWords, rowHeight);
            if (bandIdx < 0) throw new Error(`Could not read the title for "${songLabelFor(tSpec, track)}": its image is missing.`);
            stride = wWords * 2;
            indices = extractBandTitle(bands, tSpec, bandIdx, xWords, yLines, u, width, rowHeight);
          }
          const name = tSpec.tracks && Object.prototype.hasOwnProperty.call(tSpec.tracks, String(track)) ? tSpec.tracks[String(track)] : null;
          const entry = {
            track, name, width, indices, rgba: decodeIndexedToRgba(indices, palette, width, rowHeight),
            slot: true, stride, maxWidth: slotSpec.wide.widest, heads: Array.isArray(ts.heads) ? ts.heads.slice() : [],
            x: xWords, y: yLines, u, tpage, dy, groove,
          };
          if (isOwn) entry.own = true;
          titles.push(entry);
        }
      } else {
        const headBytes = await readAt(slotSpec.at, slotSpec.heads * slotSpec.stride, source, map, ctx);
        for (const [tk, ts] of Object.entries(slotSpec.tracks)) {
          const track = Number(tk);
          const width = Array.isArray(ts.heads) && ts.heads.length > 0 ? headBytes[ts.heads[0] * slotSpec.stride + slotSpec.fields.width] : ts.width;
          const imgBytes = await readAt(ts.image, rowHeight * ts.stride, source, map, ctx);
          const indices = extractTexels(imgBytes, { width, height: rowHeight, stride: ts.stride, bpp: 4, x: 0, y: 0 });
          const name = tSpec.tracks && Object.prototype.hasOwnProperty.call(tSpec.tracks, String(track)) ? tSpec.tracks[String(track)] : null;
          titles.push({
            track, name, width, indices, rgba: decodeIndexedToRgba(indices, palette, width, rowHeight),
            slot: true, stride: ts.stride, maxWidth: ts.stride * 2, heads: Array.isArray(ts.heads) ? ts.heads.slice() : [],
          });
        }
      }
    }
    if (isWide) {
      const packRowIdx = isPlainObject(tSpec.pack) && isNonNegInt(tSpec.pack.row) ? tSpec.pack.row : tSpec.slot.at.row;
      const packRow = (await ctx.getRaw(packRowIdx)).slice();
      titleWideMetaCache.set(titles, { slotChild, records: recBytes, packRow, packRowIdx, childNumber });
    }
    return { titles, bands, records: recBytes, palette, slotChild, wideHeads, childNumber };
  }

  async function readTitles(map, source) {
    return (await readTitleState(map, source, createReadCtx(source, map))).titles;
  }

  function median(arr, fallback) {
    if (!arr.length) return fallback;
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  const titleFontCache = new WeakMap();

  function relCharWidth(ch) {
    return Object.prototype.hasOwnProperty.call(TITLE_REL_WIDTHS, ch) ? TITLE_REL_WIDTHS[ch] : 0.67;
  }

  function findInkRuns(indices, width, rowHeight, thresh) {
    const runs = [];
    let inRun = false, start = 0;
    for (let x = 0; x < width; x++) {
      let hasInk = false;
      for (let y = 0; y < rowHeight; y++) {
        if ((indices[y * width + x] & 0x0F) >= thresh) { hasInk = true; break; }
      }
      if (hasInk && !inRun) { start = x; inRun = true; }
      else if (!hasInk && inRun) { runs.push({ start, end: x }); inRun = false; }
    }
    if (inRun) runs.push({ start, end: width });
    return runs;
  }

  function splitTitleRun(indices, width, rowHeight, x0, x1, widths) {
    const runW = x1 - x0;
    const colSum = new Int32Array(runW);
    for (let dx = 0; dx < runW; dx++) {
      let s = 0;
      for (let y = 0; y < rowHeight; y++) s += indices[y * width + x0 + dx] & 0x0F;
      colSum[dx] = s;
    }
    let total = 0;
    for (let i = 0; i < widths.length; i++) total += widths[i];
    const cuts = [];
    let acc = 0;
    for (let i = 0; i < widths.length - 1; i++) {
      acc += widths[i];
      const expected = Math.round((acc * runW) / total);
      let lo = Math.max(1, expected - 3);
      const hi = Math.min(runW - 1, expected + 3);
      if (cuts.length > 0) lo = Math.max(lo, cuts[cuts.length - 1] + 2);
      if (lo > hi) return null;
      let bestC = lo;
      for (let c = lo + 1; c <= hi; c++) {
        if (colSum[c] < colSum[bestC]) bestC = c;
      }
      cuts.push(bestC);
    }
    const parts = [];
    let prev = 0;
    for (let i = 0; i < cuts.length; i++) {
      parts.push({ start: x0 + prev, end: x0 + cuts[i] });
      prev = cuts[i];
    }
    parts.push({ start: x0 + prev, end: x0 + runW });
    return parts;
  }

  function alignTitleRuns(name, indices, width, rowHeight) {
    const runs = findInkRuns(indices, width, rowHeight, 1);
    if (!runs.length) return null;
    const words = name.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (!words.length || runs.length < words.length) return null;

    const groups = [];
    if (words.length === 1) {
      groups.push(runs);
    } else {
      const gapIdx = [];
      for (let i = 0; i < runs.length - 1; i++) gapIdx.push(i);
      gapIdx.sort((a, b) => (runs[b + 1].start - runs[b].end) - (runs[a + 1].start - runs[a].end) || (a - b));
      const cuts = gapIdx.slice(0, words.length - 1).sort((a, b) => a - b);
      let start = 0;
      for (let i = 0; i < cuts.length; i++) {
        groups.push(runs.slice(start, cuts[i] + 1));
        start = cuts[i] + 1;
      }
      groups.push(runs.slice(start));
    }
    if (groups.length !== words.length) return null;

    let totalInk = 0;
    for (let i = 0; i < runs.length; i++) totalInk += runs[i].end - runs[i].start;
    let totalRel = 0;
    for (let w = 0; w < words.length; w++) {
      for (let j = 0; j < words[w].length; j++) totalRel += relCharWidth(words[w][j]);
    }
    if (totalRel <= 0) return null;
    const scale = totalInk / totalRel;

    const aligned = [];
    for (let wi = 0; wi < words.length; wi++) {
      const word = words[wi];
      const rr = groups[wi];
      const n = word.length, m = rr.length;
      if (m > n || m === 0) return null;

      const INF = 1e9;
      const best = Array.from({ length: m + 1 }, () => new Float64Array(n + 1).fill(INF));
      const back = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
      best[0][0] = 0;

      for (let i = 0; i < m; i++) {
        const runW = rr[i].end - rr[i].start;
        for (let j = 0; j < n; j++) {
          if (best[i][j] >= INF) continue;
          let relSum = 0;
          for (let k = 1; k <= n - j; k++) {
            relSum += relCharWidth(word[j + k - 1]);
            const exp = relSum * scale;
            const cost = best[i][j] + Math.abs(runW - exp) / exp;
            if (cost < best[i + 1][j + k]) {
              best[i + 1][j + k] = cost;
              back[i + 1][j + k] = k;
            }
          }
        }
      }
      if (best[m][n] >= INF) return null;

      const ks = new Array(m);
      let ci = m, cj = n;
      while (ci > 0) {
        const k = back[ci][cj];
        if (k <= 0) return null;
        ks[ci - 1] = k;
        ci--;
        cj -= k;
      }

      let pos = 0;
      for (let i = 0; i < m; i++) {
        const k = ks[i];
        const x0 = rr[i].start, x1 = rr[i].end;
        if (k === 1) {
          aligned.push({ ch: word[pos], start: x0, end: x1, split: false, afterSpace: wi > 0 && pos === 0 });
        } else {
          const widths = new Array(k);
          for (let t = 0; t < k; t++) widths[t] = relCharWidth(word[pos + t]);
          const parts = splitTitleRun(indices, width, rowHeight, x0, x1, widths);
          if (!parts) return null;
          for (let t = 0; t < k; t++) {
            aligned.push({
              ch: word[pos + t], start: parts[t].start, end: parts[t].end,
              split: true, afterSpace: wi > 0 && pos + t === 0,
            });
          }
        }
        pos += k;
      }
    }
    return { aligned, scale };
  }

  function sliceTitleGlyph(indices, width, rowHeight, x0, x1) {
    const gw = x1 - x0;
    const data = new Uint8Array(gw * rowHeight);
    for (let y = 0; y < rowHeight; y++) {
      const sRow = y * width + x0, dRow = y * gw;
      for (let gx = 0; gx < gw; gx++) data[dRow + gx] = indices[sRow + gx] & 0x0F;
    }
    return { width: gw, data };
  }

  function glyphEdges(glyph, rowHeight, inkThresh) {
    const first = new Int32Array(rowHeight).fill(-1);
    const last = new Int32Array(rowHeight).fill(-1);
    let any = false;
    for (let y = 0; y < rowHeight; y++) {
      const row = y * glyph.width;
      for (let x = 0; x < glyph.width; x++) {
        if (glyph.data[row + x] >= inkThresh) {
          if (first[y] < 0) first[y] = x;
          last[y] = x;
          any = true;
        }
      }
    }
    if (!any && inkThresh > 1) return glyphEdges(glyph, rowHeight, 1);
    return { first, last };
  }

  function opticalBaseGap(left, right, rowHeight) {
    const le = left.edges || (left.edges = glyphEdges(left, rowHeight, TITLE_OPTICAL_INK));
    const re = right.edges || (right.edges = glyphEdges(right, rowHeight, TITLE_OPTICAL_INK));
    let best = Infinity;
    for (let y = 0; y < rowHeight; y++) {
      if (le.last[y] >= 0 && re.first[y] >= 0) {
        const d = left.width - 1 - le.last[y] + re.first[y];
        if (d < best) best = d;
      }
    }
    return best === Infinity ? 1 : best;
  }

  function buildMedianGlyph(samples, rowHeight) {
    const targetW = median(samples.map((g) => g.width), samples[0].width);
    const same = samples.filter((g) => g.width === targetW);
    const pool = same.length ? same : [samples[0]];
    const data = new Uint8Array(targetW * rowHeight);
    if (pool.length === 1) {
      data.set(pool[0].data);
      return { width: targetW, data };
    }
    const vals = new Array(pool.length);
    const mid = Math.floor(pool.length / 2);
    for (let i = 0; i < data.length; i++) {
      for (let s = 0; s < pool.length; s++) vals[s] = pool[s].data[i];
      vals.sort((a, b) => a - b);
      data[i] = vals[mid];
    }
    return { width: targetW, data };
  }

  function measureFontMetrics(glyphs, rowHeight) {
    const refKey = glyphs.has('H') ? 'H' : (glyphs.has('I') ? 'I' : (glyphs.size ? glyphs.keys().next().value : null));
    if (!refKey) return { rowHeight, capTop: 0, baseline: rowHeight - 1, stem: 1 };
    const g = glyphs.get(refKey);
    let capTop = -1, baseline = -1;
    for (const thresh of [8, 1]) {
      for (let y = 0; y < rowHeight; y++) {
        const row = y * g.width;
        let hasInk = false;
        for (let x = 0; x < g.width; x++) if (g.data[row + x] >= thresh) { hasInk = true; break; }
        if (hasInk) {
          if (capTop < 0) capTop = y;
          baseline = y;
        }
      }
      if (capTop >= 0) break;
    }
    if (capTop < 0) return { rowHeight, capTop: 0, baseline: rowHeight - 1, stem: 1 };
    const y0 = baseline - capTop >= 2 ? capTop + 1 : capTop;
    const y1 = baseline - capTop >= 2 ? baseline - 1 : baseline;
    const rowSums = [];
    for (let y = y0; y <= y1; y++) {
      let s = 0;
      const row = y * g.width;
      for (let x = 0; x < g.width; x++) s += g.data[row + x];
      rowSums.push(s);
    }
    const divisor = refKey === 'I' ? 15 : 30;
    const stem = rowSums.length ? median(rowSums, divisor) / divisor : 1;
    return { rowHeight, capTop, baseline, stem };
  }

  function learnTitleFont(sourceTitles, tracksMap, rowHeight) {
    if (Array.isArray(sourceTitles)) {
      const cachedList = titleFontCache.get(sourceTitles);
      if (cachedList) {
        const hit = cachedList.find((e) => e.rowHeight === rowHeight && e.tracksMap === tracksMap);
        if (hit) return hit.font;
      }
    }

    const alignedTitles = [];
    for (const src of Array.isArray(sourceTitles) ? sourceTitles : []) {
      if (!src || !isPosInt(src.width) || !(src.indices instanceof Uint8Array)) continue;
      if (src.indices.length < src.width * rowHeight) continue;
      const name = typeof src.name === 'string'
        ? src.name
        : (tracksMap && Object.prototype.hasOwnProperty.call(tracksMap, String(src.track)) ? tracksMap[String(src.track)] : null);
      if (typeof name !== 'string' || !name.trim().length) continue;
      if (TITLE_OTHER_TYPEFACE_SET.has(name)) continue;

      const res = alignTitleRuns(name, src.indices, src.width, rowHeight);
      if (res) alignedTitles.push({ src, aligned: res.aligned, scale: res.scale });
    }

    const medianScale = median(alignedTitles.map((t) => t.scale), 0);
    const cleanNormal = new Map(), splitNormal = new Map();
    const cleanCond = new Map(), splitCond = new Map();
    const allChars = new Set();
    const optGapsNormal = [], optGapsAll = [];
    const spaceGapsNormal = [], spaceGapsAll = [];

    for (const item of alignedTitles) {
      const condensed = medianScale > 0 && item.scale < medianScale * 0.9;
      const { src, aligned } = item;
      const sliced = aligned.map((a) => sliceTitleGlyph(src.indices, src.width, rowHeight, a.start, a.end));
      for (let i = 0; i < aligned.length; i++) {
        const a = aligned[i], g = sliced[i];
        allChars.add(a.ch);
        const bucket = condensed ? (a.split ? splitCond : cleanCond) : (a.split ? splitNormal : cleanNormal);
        if (!bucket.has(a.ch)) bucket.set(a.ch, []);
        bucket.get(a.ch).push(g);
        if (i > 0) {
          const gapCols = a.start - aligned[i - 1].end;
          if (a.afterSpace) {
            spaceGapsAll.push(gapCols);
            if (!condensed) spaceGapsNormal.push(gapCols);
          } else {
            const opt = gapCols + opticalBaseGap(sliced[i - 1], g, rowHeight);
            optGapsAll.push(opt);
            if (!condensed) optGapsNormal.push(opt);
          }
        }
      }
    }

    const glyphs = new Map();
    for (const ch of allChars) {
      const samples = cleanNormal.get(ch) || splitNormal.get(ch) || cleanCond.get(ch) || splitCond.get(ch);
      if (samples && samples.length) glyphs.set(ch, buildMedianGlyph(samples, rowHeight));
    }

    const optPool = optGapsNormal.length ? optGapsNormal : optGapsAll;
    const spacePool = spaceGapsNormal.length ? spaceGapsNormal : spaceGapsAll;
    const letterGap = Math.max(1, median(optPool, 1));
    const spaceGap = Math.max(letterGap + 1, median(spacePool, Math.max(4, letterGap * 4)));
    const metrics = measureFontMetrics(glyphs, rowHeight);
    const font = { glyphs, letterGap, spaceGap, metrics };

    if (Array.isArray(sourceTitles)) {
      let cachedList = titleFontCache.get(sourceTitles);
      if (!cachedList) { cachedList = []; titleFontCache.set(sourceTitles, cachedList); }
      cachedList.push({ rowHeight, tracksMap, font });
    }
    return font;
  }

  function validateAndTrimDrawnGlyph(res, ch, rowHeight) {
    if (res === null) return null;
    if (!isPlainObject(res) || !isPosInt(res.width)) {
      throw new TypeError(`drawGlyph("${ch}") must return { width, data } with positive integer width, or null.`);
    }
    if (!(res.data instanceof Uint8Array)) {
      throw new TypeError(`drawGlyph("${ch}") data must be a Uint8Array.`);
    }
    const expectedLen = res.width * rowHeight;
    if (res.data.length !== expectedLen) {
      throw new RangeError(`drawGlyph("${ch}") data length ${res.data.length} does not match width * rowHeight (${expectedLen}).`);
    }
    let left = res.width, right = -1;
    for (let y = 0; y < rowHeight; y++) {
      const row = y * res.width;
      for (let x = 0; x < res.width; x++) {
        const v = res.data[row + x];
        if (v > 15) throw new RangeError(`drawGlyph("${ch}") index ${v} is outside 0..15.`);
        if (v !== 0) {
          if (x < left) left = x;
          if (x > right) right = x;
        }
      }
    }
    if (right < left) return { width: res.width, data: res.data.slice() };
    const trimmedW = right - left + 1;
    const data = new Uint8Array(trimmedW * rowHeight);
    for (let y = 0; y < rowHeight; y++) {
      const sRow = y * res.width + left, dRow = y * trimmedW;
      for (let x = 0; x < trimmedW; x++) data[dRow + x] = res.data[sRow + x];
    }
    return { width: trimmedW, data };
  }

  function resolveTitleOptions(options) {
    const opts = isPlainObject(options) ? options : {};
    const tracksMap = opts.map && opts.map.titles && isPlainObject(opts.map.titles.tracks)
      ? opts.map.titles.tracks : (isPlainObject(opts.tracks) ? opts.tracks : null);
    const rowHeight = isPosInt(opts.rowHeight)
      ? opts.rowHeight
      : (opts.map && opts.map.titles && isPosInt(opts.map.titles.row_height) ? opts.map.titles.row_height : 16);
    return { opts, tracksMap, rowHeight };
  }

  function titleLetters(titles, options) {
    const { tracksMap, rowHeight } = resolveTitleOptions(options);
    const font = learnTitleFont(Array.isArray(titles) ? titles : [], tracksMap, rowHeight);
    return Array.from(font.glyphs.keys()).sort();
  }

  function renderTitle(text, options) {
    if (typeof text !== 'string') throw new TypeError('text must be a string.');
    const { opts, tracksMap, rowHeight } = resolveTitleOptions(options);
    const sourceTitles = Array.isArray(opts.titles) ? opts.titles : [];
    const maxWidth = isPosInt(opts.maxWidth) ? opts.maxWidth : TITLE_MAX_WIDTH;
    const minCondense = typeof opts.minCondense === 'number' ? opts.minCondense : TITLE_MIN_CONDENSE;
    const drawGlyph = opts.drawGlyph !== undefined && opts.drawGlyph !== null ? opts.drawGlyph : null;
    if (drawGlyph !== null && typeof drawGlyph !== 'function') {
      throw new TypeError('drawGlyph must be a function.');
    }

    const font = learnTitleFont(sourceTitles, tracksMap, rowHeight);
    const { glyphs, letterGap, spaceGap, metrics } = font;
    const trimmed = text.trim();
    if (!trimmed.length) throw new Error('Title text must contain at least one letter.');

    const missing = [], missingSet = new Set(), resolved = [];
    const drawn = [], drawnSet = new Set(), drawnCache = new Map();

    function tryDraw(ch) {
      if (drawnCache.has(ch)) return drawnCache.get(ch);
      const raw = drawGlyph(ch, { ...metrics });
      const validated = validateAndTrimDrawnGlyph(raw, ch, rowHeight);
      drawnCache.set(ch, validated);
      return validated;
    }

    for (const ch of trimmed) {
      if (ch === ' ') { resolved.push(null); continue; }
      const upper = ch.toUpperCase();
      let glyph = glyphs.get(ch) || glyphs.get(upper) || null;
      if (!glyph && drawGlyph) {
        let drawnKey = null;
        glyph = tryDraw(ch);
        if (glyph) {
          drawnKey = ch;
        } else if (upper !== ch) {
          glyph = tryDraw(upper);
          if (glyph) drawnKey = upper;
        }
        if (drawnKey !== null && !drawnSet.has(drawnKey)) {
          drawnSet.add(drawnKey);
          drawn.push(drawnKey);
        }
      }
      if (!glyph) {
        if (!missingSet.has(upper)) { missingSet.add(upper); missing.push(ch); }
      } else {
        resolved.push(glyph);
      }
    }
    if (missing.length > 0) {
      const err = new Error(`Missing letters not found in disc titles: ${missing.join(', ')}.`);
      err.missing = missing;
      throw err;
    }

    const placements = [];
    let cursor = 0, pendingSpaces = 0, prevGlyph = null;
    for (const g of resolved) {
      if (g === null) { pendingSpaces++; continue; }
      if (prevGlyph !== null) {
        if (pendingSpaces > 0) {
          cursor += pendingSpaces * spaceGap;
        } else {
          const base = opticalBaseGap(prevGlyph, g, rowHeight);
          const minOff = -Math.min(3, prevGlyph.width - 1);
          const off = Math.max(minOff, letterGap - base);
          cursor += off;
        }
      }
      placements.push({ x: cursor, glyph: g });
      cursor += g.width;
      pendingSpaces = 0;
      prevGlyph = g;
    }

    let minX = Infinity, maxX = -Infinity;
    for (const { x, glyph } of placements) {
      if (x < minX) minX = x;
      if (x + glyph.width > maxX) maxX = x + glyph.width;
    }
    const rawWidth = maxX - minX;
    const rawIndices = new Uint8Array(rawWidth * rowHeight);
    for (const { x, glyph } of placements) {
      const dstX0 = x - minX;
      for (let y = 0; y < rowHeight; y++) {
        const dstRow = y * rawWidth + dstX0, srcRow = y * glyph.width;
        for (let gx = 0; gx < glyph.width; gx++) {
          const v = glyph.data[srcRow + gx];
          if (v > rawIndices[dstRow + gx]) rawIndices[dstRow + gx] = v;
        }
      }
    }
    if (rawWidth <= maxWidth) return { width: rawWidth, height: rowHeight, indices: rawIndices, scale: 1, drawn };

    const scale = maxWidth / rawWidth;
    if (scale < minCondense) {
      throw new Error(
        `Title "${trimmed}" is ${rawWidth} texels wide; condensing to ${maxWidth} would drop to ` +
        `${Math.round(scale * 100)}%, below the ${Math.round(minCondense * 100)}% minimum.`
      );
    }

    const outIndices = new Uint8Array(maxWidth * rowHeight);
    for (let y = 0; y < rowHeight; y++) {
      const sRow = y * rawWidth, dRow = y * maxWidth;
      for (let dx = 0; dx < maxWidth; dx++) {
        const sx0 = (dx / maxWidth) * rawWidth, sx1 = ((dx + 1) / maxWidth) * rawWidth;
        const ixEnd = Math.min(rawWidth - 1, Math.ceil(sx1) - 1);
        let sum = 0;
        for (let ix = Math.floor(sx0); ix <= ixEnd; ix++) {
          const w = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
          if (w > 0) sum += rawIndices[sRow + ix] * w;
        }
        outIndices[dRow + dx] = Math.min(15, Math.max(0, Math.round(sum / (sx1 - sx0))));
      }
    }
    return { width: maxWidth, height: rowHeight, indices: outIndices, scale, drawn };
  }

  function subtractInterval(intervals, cutStart, cutEnd) {
    const out = [];
    for (const seg of intervals) {
      const s0 = seg.x, s1 = seg.x + seg.w;
      if (cutEnd <= s0 || cutStart >= s1) { out.push(seg); continue; }
      if (cutStart > s0) out.push({ x: s0, y: seg.y, w: cutStart - s0 });
      if (cutEnd < s1) out.push({ x: cutEnd, y: seg.y, w: s1 - cutEnd });
    }
    return out;
  }

  function sameContainer(a, b) {
    if (!isPlainObject(a) || !isPlainObject(b) || a.exe !== undefined || b.exe !== undefined) return false;
    if (a.row !== b.row || (a.pack || null) !== (b.pack || null)) return false;
    const pA = normalizePath(a.path), pB = normalizePath(b.path);
    return pA.length === pB.length && pA.every((v, i) => v === pB[i]);
  }

  function collectProtectedTitleAreas(tSpec) {
    const rects = Array.isArray(tSpec.reserved) ? tSpec.reserved.slice() : [];
    const byteSpans = [];
    const specs = [];
    if (isPlainObject(tSpec.palette)) {
      specs.push(tSpec.palette);
      if (tSpec.palette.mask !== undefined && tSpec.palette.mask !== null) specs.push(tSpec.palette.mask);
    }
    if (tSpec.counterpart_palette !== undefined && tSpec.counterpart_palette !== null) specs.push(tSpec.counterpart_palette);
    for (const spec of specs) {
      if (Array.isArray(spec) && spec.length === 4) { rects.push(spec); continue; }
      if (!isPlainObject(spec)) continue;
      if (Array.isArray(spec.vram) && spec.vram.length === 4) rects.push(spec.vram);
      const locAt = isPlainObject(spec.at) ? spec.at : (spec.row !== undefined ? spec : null);
      if (!locAt || !Array.isArray(tSpec.bands)) continue;
      const len = isPosInt(spec.colours) ? spec.colours * 2 : (isPosInt(spec.bytes) ? spec.bytes : (isPosInt(spec.size) ? spec.size : 32));
      const locOff = locAt.offset || 0;
      for (let bi = 0; bi < tSpec.bands.length; bi++) {
        const band = tSpec.bands[bi];
        if (!sameContainer(band.at, locAt)) continue;
        const [bx, by, bw, bh] = band.vram, stride = bw * 2, bandOff = band.at.offset || 0;
        const relStart = Math.max(0, locOff - bandOff), relEnd = Math.min(stride * bh, locOff + len - bandOff);
        if (relEnd <= relStart) continue;
        byteSpans.push({ bandIdx: bi, start: relStart, end: relEnd });
        const firstLine = Math.floor(relStart / stride), lastLine = Math.floor((relEnd - 1) / stride);
        for (let ly = firstLine; ly <= lastLine; ly++) {
          const lb0 = ly === firstLine ? (relStart % stride) : 0;
          const lb1 = ly === lastLine ? (((relEnd - 1) % stride) + 1) : stride;
          rects.push([bx + Math.floor(lb0 / 2), by + ly, Math.ceil(lb1 / 2) - Math.floor(lb0 / 2), 1]);
        }
      }
    }
    return { rects, byteSpans };
  }

  function buildTitleSegments(tSpec) {
    const rowHeight = tSpec.row_height;
    const reserved = collectProtectedTitleAreas(tSpec).rects;
    const segments = [];
    for (const [bx, by, bw] of tSpec.bins) {
      let parts = [];
      let cur = bx;
      const binEnd = bx + bw;
      while (cur < binEnd) {
        const end = Math.min(binEnd, (Math.floor(cur / TPAGE_WIDTH_WORDS) + 1) * TPAGE_WIDTH_WORDS);
        parts.push({ x: cur, y: by, w: end - cur });
        cur = end;
      }
      for (const [rx, ry, rw, rh] of reserved) {
        if (by < ry + rh && by + rowHeight > ry) parts = subtractInterval(parts, rx, rx + rw);
      }
      for (const p of parts) if (p.w > 0) segments.push(p);
    }
    return segments;
  }

  function makePrng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function tryFirstFit(order, segments) {
    const rem = segments.map((s) => ({ x: s.x, y: s.y, w: s.w }));
    const placed = new Map();
    for (const item of order) {
      if (item.wWords === 0) { placed.set(item.idx, { x: segments[0].x, y: segments[0].y }); continue; }
      const chosen = rem.findIndex((s) => s.w >= item.wWords);
      if (chosen < 0) {
        const bestGap = rem.reduce((m, s) => Math.max(m, s.w), 0);
        return { placed: null, overflowWords: item.wWords - bestGap };
      }
      placed.set(item.idx, { x: rem[chosen].x, y: rem[chosen].y });
      rem[chosen].x += item.wWords;
      rem[chosen].w -= item.wWords;
    }
    return { placed, overflowWords: 0 };
  }

  function reserveFromSegs(segs, x, y, wWords) {
    const next = [];
    for (const s of segs) {
      if (s.y !== y) next.push(s);
      else for (const sub of subtractInterval([s], x, x + wWords)) next.push(sub);
    }
    return next;
  }

  function tryIncrementalPlacement(items, segments) {
    const unchanged = items.filter((it) => !it.changed && Number.isInteger(it.x) && Number.isInteger(it.y));
    const changed = items.filter((it) => it.changed || !Number.isInteger(it.x) || !Number.isInteger(it.y));
    if (!unchanged.length || !changed.length) return null;

    let freeSegs = segments.map((s) => ({ x: s.x, y: s.y, w: s.w }));
    const placed = new Map();
    for (const it of unchanged) {
      if (it.wWords > 0) {
        if (!freeSegs.some((s) => s.y === it.y && it.x >= s.x && it.x + it.wWords <= s.x + s.w)) return null;
        freeSegs = reserveFromSegs(freeSegs, it.x, it.y, it.wWords);
      }
      placed.set(it.idx, { x: it.x, y: it.y });
    }

    const remaining = [];
    for (const it of changed) {
      if (Number.isInteger(it.x) && Number.isInteger(it.y) &&
          (it.wWords === 0 || freeSegs.some((s) => s.y === it.y && it.x >= s.x && it.x + it.wWords <= s.x + s.w))) {
        if (it.wWords > 0) freeSegs = reserveFromSegs(freeSegs, it.x, it.y, it.wWords);
        placed.set(it.idx, { x: it.x, y: it.y });
      } else {
        remaining.push(it);
      }
    }
    if (remaining.length > 0) {
      remaining.sort((a, b) => (b.wWords - a.wWords) || (b.width - a.width) || (a.track - b.track));
      const res = tryFirstFit(remaining, freeSegs);
      if (!res.placed) return null;
      for (const [k, v] of res.placed.entries()) placed.set(k, v);
    }
    return placed;
  }

  function packTitles(map, titles, options) {
    if (!isPlainObject(map) || !isPlainObject(map.titles)) throw new TypeError('map.titles is required.');
    if (!Array.isArray(titles)) throw new TypeError('titles must be an array.');
    const opts = isPlainObject(options) ? options : {};
    const tSpec = map.titles;
    const rowHeight = tSpec.row_height;
    const segments = buildTitleSegments(tSpec);
    if (!segments.length) throw new Error('No usable title bin space is available.');

    const items = titles.filter((t) => !(isPlainObject(t) && t.slot === true)).map((t, idx) => {
      if (!isPlainObject(t) || !isNonNegInt(t.width)) throw new TypeError(`titles[${idx}] needs non-negative integer width.`);
      if (t.width > TITLE_MAX_WIDTH) {
        const err = new Error(`Title track ${t.track} is ${t.width - TITLE_MAX_WIDTH} texels too wide for the ${TITLE_MAX_WIDTH}-texel limit.`);
        err.excessTexels = t.width - TITLE_MAX_WIDTH;
        throw err;
      }
      return {
        idx, track: t.track, width: t.width, wWords: Math.ceil(t.width / 4),
        indices: t.indices, x: t.x, y: t.y, u: t.u, tpage: t.tpage, dy: t.dy,
        groove: t.groove, recordIndex: t.recordIndex, changed: Boolean(t.changed),
      };
    });

    // Songs with the same lettering (a song and its counterpart) share one stored image.
    const uniqueItems = [], sameAs = new Map();
    for (const it of items.slice().sort((a, b) => (a.changed - b.changed) || (a.idx - b.idx))) {
      const twin = it.wWords > 0 && it.indices instanceof Uint8Array
        ? uniqueItems.find((o) => o.width === it.width && o.indices instanceof Uint8Array && sameTyped(o.indices, it.indices)) : null;
      if (twin) sameAs.set(it.idx, twin.idx); else uniqueItems.push(it);
    }

    let placed = tryIncrementalPlacement(uniqueItems, segments);
    let repacked = false;

    if (!placed) {
      repacked = true;
      const maxSegW = segments.reduce((m, s) => Math.max(m, s.w), 0);
      for (const it of items) {
        if (it.wWords > maxSegW) {
          const excessTexels = it.width - maxSegW * 4;
          const err = new Error(`Title track ${it.track} does not fit in any bin (${excessTexels} texels too wide).`);
          err.excessTexels = excessTexels;
          throw err;
        }
      }
      const ffdOrder = uniqueItems.slice().sort((a, b) => (b.wWords - a.wWords) || (b.width - a.width) || (a.track - b.track));
      const ffdRes = tryFirstFit(ffdOrder, segments);
      if (ffdRes.placed) {
        placed = ffdRes.placed;
      } else {
        let bestOver = ffdRes.overflowWords;
        const totalNeed = uniqueItems.reduce((s, it) => s + it.wWords, 0);
        const totalAvail = segments.reduce((s, seg) => s + seg.w, 0);
        if (totalNeed <= totalAvail) {
          const rand = makePrng(0x5EED1234);
          const work = ffdOrder.slice();
          for (let attempt = 0; attempt < PACK_MAX_RETRIES; attempt++) {
            for (let i = work.length - 1; i > 0; i--) {
              const j = Math.floor(rand() * (i + 1));
              const tmp = work[i]; work[i] = work[j]; work[j] = tmp;
            }
            const res = tryFirstFit(work, segments);
            if (res.placed) { placed = res.placed; break; }
            if (res.overflowWords < bestOver) bestOver = res.overflowWords;
          }
        }
        if (!placed) {
          const excessTexels = (totalNeed > totalAvail ? totalNeed - totalAvail : Math.max(1, bestOver)) * 4;
          const err = new Error(`The new song titles do not fit on this disc together (${excessTexels} dots too wide). Shorten or take out one of them.`);
          err.excessTexels = excessTexels;
          throw err;
        }
      }
    }

    for (const [idx, twinIdx] of sameAs.entries()) placed.set(idx, placed.get(twinIdx));

    const currentBands = opts.currentBands || opts.bands || null;
    const outBands = tSpec.bands.map((b, bi) => {
      const byteLen = b.vram[2] * 2 * b.vram[3];
      return currentBands && currentBands[bi] instanceof Uint8Array && currentBands[bi].length === byteLen
        ? currentBands[bi].slice() : new Uint8Array(byteLen);
    });
    for (const seg of segments) {
      const bandIdx = findBandForRect(tSpec.bands, seg.x, seg.y, seg.w, rowHeight);
      if (bandIdx < 0) continue;
      const [bx, by, bw] = tSpec.bands[bandIdx].vram;
      const stride = bw * 2, startByte = (seg.x - bx) * 2, byteSpan = seg.w * 2;
      for (let py = 0; py < rowHeight; py++) {
        outBands[bandIdx].fill(0, (seg.y - by + py) * stride + startByte, (seg.y - by + py) * stride + startByte + byteSpan);
      }
    }

    const recSpec = tSpec.records;
    const currentRecords = opts.currentRecords || opts.records || null;
    const outRecords = currentRecords instanceof Uint8Array && currentRecords.length === recSpec.count * recSpec.stride
      ? currentRecords.slice() : new Uint8Array(recSpec.count * recSpec.stride);
    const f = recSpec.fields;

    const placements = items.map((it, i) => {
      let slot = Number.isInteger(it.recordIndex) ? it.recordIndex : -1;
      if (slot < 0 && currentRecords) {
        for (let r = 0; r < recSpec.count; r++) {
          if (outRecords[r * recSpec.stride + f.track] === it.track) { slot = r; break; }
        }
      }
      if (slot < 0) slot = i;
      const keepDy = Number.isInteger(it.dy) ? it.dy : (slot >= 0 && slot < recSpec.count ? outRecords[slot * recSpec.stride + f.dy] : 0);
      const pos = placed.get(it.idx);
      const tpage = it.wWords === 0
        ? (Number.isInteger(it.tpage) ? it.tpage : (slot >= 0 && slot < recSpec.count ? outRecords[slot * recSpec.stride + f.tpage] : 0))
        : (Math.floor(pos.x / TPAGE_WIDTH_WORDS) + (pos.y >= 256 ? 16 : 0));
      const u = it.wWords === 0
        ? (Number.isInteger(it.u) ? it.u : (slot >= 0 && slot < recSpec.count ? outRecords[slot * recSpec.stride + f.u] : 0))
        : ((pos.x % TPAGE_WIDTH_WORDS) * 4);

      if (it.width > 0 && it.indices instanceof Uint8Array) {
        const bandIdx = findBandForRect(tSpec.bands, pos.x, pos.y, it.wWords, rowHeight);
        if (bandIdx < 0) throw new Error(`Placed title track ${it.track} is outside all bands.`);
        const [bx, by, bw] = tSpec.bands[bandIdx].vram;
        writeTexels(outBands[bandIdx], { width: it.width, height: rowHeight, stride: bw * 2, bpp: 4, x: (pos.x - bx) * 4, y: pos.y - by }, it.indices);
      }
      if (slot >= 0 && slot < recSpec.count) {
        const base = slot * recSpec.stride;
        outRecords[base + f.track] = it.track & 0xFF;
        outRecords[base + f.width] = it.width & 0xFF;
        outRecords[base + f.u] = u & 0xFF;
        outRecords[base + f.tpage] = tpage & 0xFF;
        if (Number.isInteger(it.groove)) outRecords[base + f.groove] = it.groove & 0xFF;
        outRecords[base + f.dy] = keepDy & 0xFF;
      }
      return { track: it.track, x: it.wWords === 0 ? (it.x || 0) : pos.x, y: it.wWords === 0 ? (it.y || 0) : pos.y, width: it.width, u, tpage, dy: keepDy };
    });

    return { bands: outBands, records: outRecords, placements, repacked };
  }

  function titleGroups(titles) {
    if (!Array.isArray(titles)) throw new TypeError('titles must be an array.');
    const groups = [];
    const seen = new Set();
    for (const t of titles) {
      if (!isPlainObject(t) || !Number.isInteger(t.track)) continue;
      if (seen.has(t.track)) continue;
      seen.add(t.track);
      const name = typeof t.name === 'string' ? t.name.trim() : '';
      const canGroup = t.slot !== true && name.length > 0 && isPosInt(t.width) && t.indices instanceof Uint8Array;
      if (canGroup) {
        const match = groups.find((g) => g.canGroup && g.name === name && g.width === t.width && sameTyped(g.indices, t.indices));
        if (match) {
          match.tracks.push(t.track);
          continue;
        }
      }
      groups.push({ tracks: [t.track], canGroup, name, width: t.width, indices: t.indices });
    }
    return groups.map((g) => g.tracks);
  }

  function wideTitleRoom(map, titles, edits, track, together) {
    const TitleSlots = getTitleSlots();
    const tSpec = map.titles;
    const slotSpec = tSpec.slot;
    const wide = slotSpec.wide;
    const rowHeight = isPosInt(tSpec.row_height) ? tSpec.row_height : 16;
    const groupByTrack = buildGroupByTrack(wide);
    const knownTracks = new Set(titles.filter((t) => isPlainObject(t) && Number.isInteger(t.track)).map((t) => t.track));
    if (!knownTracks.has(track) || !groupByTrack.has(track)) return 0;

    const targetTracks = new Set([track]);
    if (Array.isArray(together)) {
      for (const tt of together) {
        if (Number.isInteger(tt) && tt !== track && knownTracks.has(tt) && groupByTrack.has(tt)) {
          targetTracks.add(tt);
        }
      }
    }

    const editByTrack = new Map();
    const editList = edits instanceof Map ? Array.from(edits.values()) : (Array.isArray(edits) ? edits : []);
    for (const e of editList) {
      if (isPlainObject(e) && Number.isInteger(e.track) && !targetTracks.has(e.track) && groupByTrack.has(e.track)) {
        editByTrack.set(e.track, e);
      }
    }

    const maxWords = Math.floor(wide.widest / 4);
    if (maxWords <= 0) return 0;
    const packLimit = isPlainObject(tSpec.pack) && isPosInt(tSpec.pack.limit) ? tSpec.pack.limit : Infinity;
    const childLimit = wide.child_limit;
    const meta = titleWideMetaCache.get(titles);

    if (meta && meta.slotChild && meta.records) {
      const otherSpecs = new Map();
      for (const [tr, e] of editByTrack.entries()) {
        if (!isPosInt(e.width) || e.width > wide.widest) continue;
        let idx = e.indices instanceof Uint8Array && e.indices.length === e.width * rowHeight
          ? clearTopEmptyRows(e.indices, e.width, rowHeight, wide.empty_rows)
          : new Uint8Array(e.width * rowHeight);
        otherSpecs.set(tr, { width: e.width, image: TitleSlots.packIndices(idx, e.width, rowHeight) });
      }

      const emptyRows = wide.empty_rows;
      const slotPath = normalizePath(slotSpec.at.path);
      const canFit = (wWords) => {
        const width = Math.min(wide.widest, wWords * 4);
        const probeIdx = new Uint8Array(width * rowHeight);
        if (emptyRows < rowHeight) {
          probeIdx[emptyRows * width] = 0x0F;
          probeIdx[emptyRows * width + width - 1] = 0x0A;
          if (width > 2) probeIdx[emptyRows * width + 1] = (track & 0x0E) | 1;
        }
        const packedProbe = TitleSlots.packIndices(probeIdx, width, rowHeight);
        const allMap = new Map(otherSpecs);
        for (const tt of targetTracks) allMap.set(tt, { width, image: packedProbe });
        try {
          const res = TitleSlots.widen({
            child: meta.slotChild,
            records: meta.records,
            slot: slotSpec,
            titles: allMap,
            options: { rowHeight, childNumber: meta.childNumber },
          });
          if (res.child.byteLength > childLimit) return false;
          if (Number.isFinite(packLimit) && meta.packRow) {
            const rebuilt = replaceNestedDfs(meta.packRow, slotPath, () => res.child);
            if (rebuilt.byteLength > packLimit) return false;
          }
          return true;
        } catch (_) {
          return false;
        }
      };

      let lo = 0, hi = maxWords;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (canFit(mid)) lo = mid;
        else hi = mid - 1;
      }
      return Math.min(wide.widest, lo * 4);
    }

    // Fallback when titles was not produced by readTitles
    const uStride = wide.uploads.stride;
    const commonCount = Array.isArray(wide.uploads.common) ? wide.uploads.common.length : 0;
    let estChild = slotSpec.heads * slotSpec.stride + uStride * (commonCount + 1);
    for (const t of titles) {
      if (isPlainObject(t) && (t.own === true || t.slot === true) && isPosInt(t.width)) {
        const imgLen = 2 * Math.floor((t.width + 3) / 4) * rowHeight;
        estChild += imgLen + ((-imgLen) & 3) + uStride;
      }
    }
    let editsDelta = 0;
    for (const e of editByTrack.values()) {
      if (isPosInt(e.width)) {
        const imgLen = 2 * Math.floor((e.width + 3) / 4) * rowHeight;
        editsDelta += imgLen + ((-imgLen) & 3) + uStride;
      }
    }
    const packBytes = isPlainObject(tSpec.pack) && isNonNegInt(tSpec.pack.bytes) ? tSpec.pack.bytes : estChild;
    const headroom = Math.min(packLimit - packBytes, childLimit - estChild) - editsDelta - uStride * targetTracks.size;
    if (headroom <= 0) return 0;
    const wWords = Math.min(maxWords, Math.floor(headroom / (2 * rowHeight)));
    return Math.min(wide.widest, Math.max(0, wWords * 4));
  }

  function titleRoom(map, titles, edits, track, together) {
    if (!isPlainObject(map) || !isPlainObject(map.titles)) throw new TypeError('map.titles is required.');
    if (!Array.isArray(titles)) throw new TypeError('titles must be an array.');
    if (!Number.isInteger(track)) throw new TypeError('track must be an integer.');
    if (hasWideTitles(map)) return wideTitleRoom(map, titles, edits, track, together);
    const tSpec = map.titles;
    const slotEntry = titles.find((t) => isPlainObject(t) && t.slot === true && t.track === track);
    if (slotEntry) {
      if (isPosInt(slotEntry.maxWidth)) return slotEntry.maxWidth;
      if (isPosInt(slotEntry.stride)) return slotEntry.stride * 2;
    }
    const slotTracks = isPlainObject(tSpec.slot) && isPlainObject(tSpec.slot.tracks) ? tSpec.slot.tracks : null;
    if (slotTracks && Object.prototype.hasOwnProperty.call(slotTracks, String(track))) {
      const ts = slotTracks[String(track)];
      return isPlainObject(ts) && isPosInt(ts.stride) ? ts.stride * 2 : 0;
    }
    const nonSlot = titles.filter((t) => isPlainObject(t) && t.slot !== true);
    if (!nonSlot.some((t) => t.track === track)) return 0;
    const nonSlotSet = new Set(nonSlot.map((t) => t.track));
    const targetTracks = new Set([track]);
    if (Array.isArray(together)) {
      for (const tt of together) {
        if (!Number.isInteger(tt) || tt === track) continue;
        if (slotTracks && Object.prototype.hasOwnProperty.call(slotTracks, String(tt))) continue;
        if (nonSlotSet.has(tt)) targetTracks.add(tt);
      }
    }
    const segments = buildTitleSegments(tSpec);
    if (!segments.length) return 0;
    const rowHeight = isPosInt(tSpec.row_height) ? tSpec.row_height : 16;
    const maxSegW = segments.reduce((m, s) => Math.max(m, s.w), 0);
    let maxTexels = Math.min(TITLE_MAX_WIDTH, maxSegW * 4);
    if (Array.isArray(tSpec.lists)) {
      for (const lst of tSpec.lists) {
        if (!isPlainObject(lst) || !Array.isArray(lst.entries)) continue;
        for (const ent of lst.entries) {
          if (isPlainObject(ent) && targetTracks.has(ent.track) && isPlainObject(ent.image) && isPosInt(ent.image.stride)) {
            maxTexels = Math.min(maxTexels, ent.image.stride * 2);
          }
        }
      }
    }
    const maxWords = Math.floor(maxTexels / 4);
    if (maxWords <= 0) return 0;

    const editByTrack = new Map();
    const editList = edits instanceof Map ? Array.from(edits.values()) : (Array.isArray(edits) ? edits : []);
    for (const e of editList) {
      if (isPlainObject(e) && Number.isInteger(e.track) && !targetTracks.has(e.track)) {
        editByTrack.set(e.track, e);
      }
    }
    const baseItems = nonSlot.map((t) => {
      if (targetTracks.has(t.track)) return { ...t, changed: true, _isTarget: true };
      const e = editByTrack.get(t.track);
      return e ? { ...t, width: e.width, indices: e.indices, changed: true } : { ...t, changed: false };
    });

    function makeUniqueProbe(width) {
      const len = width * rowHeight;
      const probe = new Uint8Array(len);
      const sameW = baseItems.filter((it) => !it._isTarget && it.width === width && it.indices instanceof Uint8Array && it.indices.length === len);
      probe[0] = 1;
      for (let pos = 0; pos < len; pos++) {
        for (let v = 1; v <= 15; v++) {
          probe[pos] = v;
          if (!sameW.some((o) => sameTyped(o.indices, probe))) return probe;
        }
      }
      return probe;
    }

    const cache = new Map();
    function canPack(wWords) {
      if (cache.has(wWords)) return cache.get(wWords);
      const width = wWords * 4;
      const probe = makeUniqueProbe(width);
      const merged = baseItems.map((it) => (it._isTarget ? { ...it, width, indices: probe, changed: true } : it));
      let ok = false;
      try {
        packTitles(map, merged);
        ok = true;
      } catch (_) {
        ok = false;
      }
      cache.set(wWords, ok);
      return ok;
    }

    let lo = 0, hi = maxWords;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (canPack(mid)) lo = mid;
      else hi = mid - 1;
    }
    while (lo > 0 && !canPack(lo)) lo--;
    return lo * 4;
  }

  // ---- Applying edits with read-back verification ----

  async function flushLzbStreams(map, state) {
    const pp = isPlainObject(map.portrait_pack) ? map.portrait_pack : null;
    const portraitDirty = new Map();
    const otherDirty = [];
    for (const entry of state.lzbStreams.values()) {
      if (!entry.dirty) continue;
      if (pp && entry.row === pp.row && entry.path.length === 0) portraitDirty.set(entry.offset, entry);
      else otherDirty.push(entry);
    }

    for (const entry of otherDirty) {
      const repacked = LzbEncode.encode(entry.decoded);
      if (repacked === null) throw new Error(`${entry.label}: LZB compression could not fit within ${entry.room} bytes.`);
      if (!isPosInt(entry.room) || repacked.length > entry.room) {
        throw new Error(`${entry.label}: LZB stream packed to ${repacked.length} bytes, exceeding room of ${entry.room} bytes.`);
      }
      if (!LzbEncode.verifyInPlace(repacked, entry.decoded)) throw new Error(`${entry.label}: LZB2 in-place verification failed.`);
      const rowBytes = await state.getRow(entry.row);
      const nextRow = replaceNestedDfs(rowBytes, entry.path, (leaf) => {
        if (entry.offset < 0 || entry.offset + entry.room > leaf.length) throw new RangeError(`LZB room at row ${entry.row} offset ${entry.offset} is out of range.`);
        const outLeaf = leaf.slice();
        outLeaf.fill(0, entry.offset, entry.offset + entry.room);
        outLeaf.set(repacked, entry.offset);
        return outLeaf;
      });
      if (!sameTyped(rowBytes, nextRow)) state.setRow(entry.row, nextRow);
    }

    if (portraitDirty.size === 0) return null;

    let allFit = true;
    for (const entry of portraitDirty.values()) {
      const repacked = LzbEncode.encode(entry.decoded);
      if (repacked === null) throw new Error(`${entry.label}: LZB compression failed.`);
      if (!LzbEncode.verifyInPlace(repacked, entry.decoded)) throw new Error(`${entry.label}: LZB2 in-place verification failed.`);
      entry.repacked = repacked;
      if (!isPosInt(entry.room) || repacked.length > entry.room) allFit = false;
    }

    if (allFit) {
      const rowBytes = await state.getRow(pp.row);
      const nextRow = rowBytes.slice();
      for (const entry of portraitDirty.values()) {
        if (entry.offset < 0 || entry.offset + entry.room > nextRow.length) throw new RangeError(`LZB room at row ${pp.row} offset ${entry.offset} is out of range.`);
        nextRow.fill(0, entry.offset, entry.offset + entry.room);
        nextRow.set(entry.repacked, entry.offset);
      }
      if (!sameTyped(rowBytes, nextRow)) state.setRow(pp.row, nextRow);
      return null;
    }

    const baseAddr = parseExeAddr(pp.address), align = isPosInt(pp.align) ? pp.align : 4, ptrCount = pp.pointers.count;
    const ptrBytes = await readFromState(pp.pointers.at, ptrCount * 4, state);
    const origRow = await state.getRow(pp.row);
    const groupsMap = new Map();
    for (let i = 0; i < ptrCount; i++) {
      const ptrVal = readU32LE(ptrBytes, i * 4);
      if (ptrVal < baseAddr) continue;
      const rel = ptrVal - baseAddr;
      if (!pp.room.some(([s, e]) => rel >= s && rel < e)) continue;
      let grp = groupsMap.get(rel);
      if (!grp) { grp = { origOffset: rel, ptrIndices: [], bytes: null, newOffset: -1 }; groupsMap.set(rel, grp); }
      grp.ptrIndices.push(i);
    }
    for (const [origOff, entry] of portraitDirty.entries()) {
      if (!groupsMap.has(origOff)) throw new Error(`${entry.label}: portrait at row ${pp.row} offset ${origOff} is not in portrait_pack.pointers.`);
    }

    const groups = Array.from(groupsMap.values());
    for (const grp of groups) {
      const dirty = portraitDirty.get(grp.origOffset);
      if (dirty) {
        grp.bytes = dirty.repacked;
      } else {
        if (grp.origOffset + LZB_HEADER > origRow.length || readU32LE(origRow, grp.origOffset) !== LZB_MAGIC) {
          throw new Error(`Portrait at row ${pp.row} offset ${grp.origOffset} is not a valid LZB2 stream.`);
        }
        const total = LZB_HEADER + readU32LE(origRow, grp.origOffset + 4) + readU32LE(origRow, grp.origOffset + 8);
        if (grp.origOffset + total > origRow.length) throw new RangeError(`Portrait LZB stream at row ${pp.row} offset ${grp.origOffset} is out of range.`);
        grp.bytes = origRow.subarray(grp.origOffset, grp.origOffset + total).slice();
      }
    }

    groups.sort((a, b) => (b.bytes.length - a.bytes.length) || (a.origOffset - b.origOffset));
    const free = pp.room.map(([s, e]) => ({ start: s, end: e }));
    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi], len = grp.bytes.length;
      let bestIdx = -1, bestWaste = Infinity, bestStart = 0;
      for (let fi = 0; fi < free.length; fi++) {
        const aligned = Math.ceil(free[fi].start / align) * align;
        if (aligned + len <= free[fi].end) {
          const waste = free[fi].end - (aligned + len);
          if (waste < bestWaste) { bestWaste = waste; bestIdx = fi; bestStart = aligned; }
        }
      }
      if (bestIdx < 0) {
        let bestGap = 0, remFree = 0, remNeed = 0;
        for (const f of free) {
          const avail = Math.max(0, f.end - Math.ceil(f.start / align) * align);
          if (avail > bestGap) bestGap = avail;
          remFree += avail;
        }
        for (let k = gi; k < groups.length; k++) remNeed += groups[k].bytes.length;
        const missing = Math.max(len - bestGap, remNeed - remFree, 1);
        const err = new Error(`Portrait pack row ${pp.row}: packed images do not fit in room (${missing} bytes missing).`);
        err.code = 'PORTRAIT_ROOM';
        err.missingBytes = missing;
        throw err;
      }
      grp.newOffset = bestStart;
      free[bestIdx].start = bestStart + len;
    }

    const maxPlacedEnd = groups.reduce((m, g) => Math.max(m, g.newOffset + g.bytes.length), 0);
    const newLen = Math.max(origRow.length, maxPlacedEnd);
    const newRow = new Uint8Array(newLen);
    newRow.set(origRow, 0);
    for (const [s, e] of pp.room) if (s < Math.min(e, newLen)) newRow.fill(0, s, Math.min(e, newLen));
    for (const grp of groups) newRow.set(grp.bytes, grp.newOffset);
    state.setRow(pp.row, newRow);

    await mutateAt(pp.pointers.at, ptrCount * 4, (buf) => {
      for (const grp of groups) {
        const ptrVal = (baseAddr + grp.newOffset) >>> 0;
        for (const pi of grp.ptrIndices) writeU32LE(buf, pi * 4, ptrVal);
      }
    }, state, 'Portrait pack pointers');

    return new Map(groups.map((g) => [g.origOffset, { newOffset: g.newOffset, packedBytes: g.bytes.length }]));
  }

  function flushBpeRows(state, source) {
    for (const [rowIndex, entry] of state.bpeRows.entries()) {
      if (!entry.dirty) continue;
      if (entry.origStream === null) { state.setRow(rowIndex, entry.decoded); continue; }
      const room = entry.room;
      if (!isPosInt(room)) throw new Error(`Row ${rowIndex}: BPE edit requires positive integer "room".`);
      const encoded = getBpeCodec(source).encode(entry.decoded, {
        original: { stream: entry.origStream, bytes: entry.origDecoded },
        maxBytes: room,
      });
      const aligned = Math.ceil(encoded.length / 16) * 16;
      if (encoded.length > room || aligned > room) {
        const excess = encoded.length > room ? encoded.length - room : aligned - room;
        const err = new Error(`Row ${rowIndex}: BPE stream packed to ${encoded.length} bytes (${excess} bytes over room of ${room}).`);
        err.code = 'BPE_ROOM';
        err.excessBytes = excess;
        throw err;
      }
      const padded = new Uint8Array(room);
      padded.set(encoded, 0);
      state.setRow(rowIndex, padded);
    }
  }

  function parseListUploads(artChild, uploadsSpec) {
    const countOff = uploadsSpec.count.at.offset || 0;
    const listOff = uploadsSpec.at.offset || 0;
    const stride = uploadsSpec.stride;
    const uf = uploadsSpec.fields;
    if (countOff + 4 > artChild.length) throw new Error('Could not read the soundtrack title list.');
    const count = readU32LE(artChild, countOff);
    if (listOff + count * stride > artChild.length) throw new Error('Could not read the soundtrack title list.');
    const entries = new Array(count);
    for (let i = 0; i < count; i++) {
      const p = listOff + i * stride;
      entries[i] = {
        x: readI16LE(artChild, p + uf.x),
        y: readI16LE(artChild, p + uf.y),
        w: readI16LE(artChild, p + uf.w),
        h: readI16LE(artChild, p + uf.h),
        offset: readU32LE(artChild, p + uf.offset),
      };
    }
    return { count, entries };
  }

  function removeListUpload(artChild, uploadsSpec, removeIdx) {
    const parsed = parseListUploads(artChild, uploadsSpec);
    const countOff = uploadsSpec.count.at.offset || 0;
    const listOff = uploadsSpec.at.offset || 0;
    const stride = uploadsSpec.stride;
    const uf = uploadsSpec.fields;
    const target = parsed.entries[removeIdx];
    const tableEnd = listOff + parsed.count * stride;
    const imgLen = 2 * target.w * target.h;
    const imgAligned = (imgLen + 3) & ~3;
    const imgStart = target.offset;
    const imgEnd = Math.min(artChild.length, imgStart + imgAligned);
    const canCutImg = imgStart >= tableEnd && imgEnd <= artChild.length &&
      !parsed.entries.some((e, i) => i !== removeIdx && (e.offset === imgStart || (e.offset > imgStart && e.offset < imgEnd)));
    const cutBytes = canCutImg ? (imgEnd - imgStart) : 0;
    const out = new Uint8Array(artChild.length - stride - cutBytes);
    out.set(artChild.subarray(0, listOff), 0);
    writeU32LE(out, countOff, parsed.count - 1);
    let dst = listOff;
    for (let i = 0; i < parsed.count; i++) {
      if (i === removeIdx) continue;
      const srcOff = listOff + i * stride;
      out.set(artChild.subarray(srcOff, srcOff + stride), dst);
      let newOff = parsed.entries[i].offset - stride;
      if (canCutImg && parsed.entries[i].offset >= imgEnd) newOff -= cutBytes;
      writeU32LE(out, dst + uf.offset, newOff);
      dst += stride;
    }
    if (canCutImg) {
      out.set(artChild.subarray(tableEnd, imgStart), dst);
      out.set(artChild.subarray(imgEnd), dst + (imgStart - tableEnd));
    } else {
      out.set(artChild.subarray(tableEnd), dst);
    }
    return out;
  }

  function appendListUpload(artChild, uploadsSpec, rect, imgBytes) {
    const parsed = parseListUploads(artChild, uploadsSpec);
    const countOff = uploadsSpec.count.at.offset || 0;
    const listOff = uploadsSpec.at.offset || 0;
    const stride = uploadsSpec.stride;
    const uf = uploadsSpec.fields;
    const keepLast = uploadsSpec.keep_last || 0;
    const insertIdx = Math.max(0, parsed.count - keepLast);
    const tableEnd = listOff + parsed.count * stride;
    const newImgOff = (artChild.length + stride + 3) & ~3;
    const out = new Uint8Array(newImgOff + imgBytes.length);
    out.set(artChild.subarray(0, listOff), 0);
    writeU32LE(out, countOff, parsed.count + 1);
    for (let i = 0; i < insertIdx; i++) {
      const sOff = listOff + i * stride;
      const dOff = listOff + i * stride;
      out.set(artChild.subarray(sOff, sOff + stride), dOff);
      writeU32LE(out, dOff + uf.offset, parsed.entries[i].offset + stride);
    }
    const insOff = listOff + insertIdx * stride;
    writeI16LE(out, insOff + uf.x, rect.x);
    writeI16LE(out, insOff + uf.y, rect.y);
    writeI16LE(out, insOff + uf.w, rect.w);
    writeI16LE(out, insOff + uf.h, rect.h);
    writeU32LE(out, insOff + uf.offset, newImgOff);
    for (let i = insertIdx; i < parsed.count; i++) {
      const sOff = listOff + i * stride;
      const dOff = listOff + (i + 1) * stride;
      out.set(artChild.subarray(sOff, sOff + stride), dOff);
      writeU32LE(out, dOff + uf.offset, parsed.entries[i].offset + stride);
    }
    out.set(artChild.subarray(tableEnd), tableEnd + stride);
    out.set(imgBytes, newImgOff);
    return out;
  }

  function splitRectOnPages(vram, rowHeight) {
    const [vx, vy, vw, vh] = vram;
    if (vh < rowHeight || vw <= 0) return [];
    const parts = [];
    let cur = vx;
    const endX = vx + vw;
    while (cur < endX) {
      const pageEnd = Math.min(endX, (Math.floor(cur / TPAGE_WIDTH_WORDS) + 1) * TPAGE_WIDTH_WORDS);
      if (pageEnd > cur) parts.push({ x: cur, y: vy, w: pageEnd - cur });
      cur = pageEnd;
    }
    return parts;
  }

  function rectInMoreFree(moreFree, x, y, wWords, rowHeight) {
    if (!Array.isArray(moreFree)) return false;
    return moreFree.some((sp) => {
      if (!isPlainObject(sp) || sp.proven !== true || !Array.isArray(sp.vram)) return false;
      const [vx, vy, vw, vh] = sp.vram;
      return x >= vx && x + wWords <= vx + vw && y >= vy && y + rowHeight <= vy + vh;
    });
  }

  async function applyWideTitles(map, titleEdits, state, warnings, changedIdSet) {
    const TitleSlots = getTitleSlots();
    const tSpec = map.titles;
    const slotSpec = tSpec.slot;
    const wide = slotSpec.wide;
    const rowHeight = tSpec.row_height;
    const childNumber = getWideSlotChildNumber(slotSpec);
    const stripY = getWideStripY(wide);
    const groupByTrack = buildGroupByTrack(wide);
    const packRowIdx = isPlainObject(tSpec.pack) && isNonNegInt(tSpec.pack.row) ? tSpec.pack.row : slotSpec.at.row;
    const packLimit = isPlainObject(tSpec.pack) && isPosInt(tSpec.pack.limit) ? tSpec.pack.limit : Infinity;

    const stateSrc = {
      get exe() { return state.exe; }, bpe: state.source.bpe,
      readRow: (r) => (state.bpeRows.has(r) ? state.bpeRows.get(r).decoded : state.getRow(r)),
    };
    const before = await readTitleState(map, stateSrc, createReadCtx(stateSrc, map));
    const knownTracks = new Set(before.titles.map((t) => t.track));

    const editByTrack = new Map();
    for (const te of titleEdits) {
      if (!isPlainObject(te) || !Number.isInteger(te.track)) throw new TypeError('Each title edit needs an integer track.');
      const label = songLabelFor(tSpec, te.track);
      if (!isPosInt(te.width) || te.width > wide.widest) {
        throw new RangeError(`The title for "${label}" is too wide for this disc. Shorten it.`);
      }
      if (!(te.indices instanceof Uint8Array) || te.indices.length !== te.width * rowHeight) {
        throw new TypeError(`The title image for "${label}" has the wrong size.`);
      }
      if (!knownTracks.has(te.track) || !groupByTrack.has(te.track)) {
        throw new Error(`Could not find "${label}" on this disc.`);
      }
      const cleaned = clearTopEmptyRows(te.indices, te.width, rowHeight, wide.empty_rows);
      const packed = TitleSlots.packIndices(cleaned, te.width, rowHeight);
      editByTrack.set(te.track, { track: te.track, width: te.width, indices: cleaned, packed, wWords: Math.floor((te.width + 3) / 4) });
    }

    const widenTitles = new Map();
    for (const [track, ed] of editByTrack.entries()) {
      widenTitles.set(track, { width: ed.width, image: ed.packed });
    }

    let widenRes;
    try {
      widenRes = TitleSlots.widen({
        child: before.slotChild,
        records: before.records,
        slot: slotSpec,
        titles: widenTitles,
        options: { rowHeight, childNumber },
      });
    } catch (err) {
      const msg = err && typeof err.message === 'string' ? err.message : '';
      if (/64 KB|past/i.test(msg)) {
        throw new Error('The new song titles do not fit on this disc together. Shorten or undo one of them.');
      }
      throw new Error('Could not save the new song titles on this disc. Try shortening a title.');
    }

    if (widenRes.child.byteLength > wide.child_limit) {
      throw new Error('The new song titles do not fit on this disc together. Shorten or undo one of them.');
    }

    await replaceWholeChildInState(slotSpec.at, widenRes.child, state);
    await mutateAt(tSpec.records.at, tSpec.records.count * tSpec.records.stride, (buf) => buf.set(widenRes.records, 0), state, 'Title records');

    const packAfterMatch = await state.getRow(packRowIdx);
    if (packAfterMatch.byteLength > packLimit) {
      throw new Error('The new song titles do not fit on this disc together. Shorten or undo one of them.');
    }

    // Determine which match records still point into the bands after widen()
    const afterHeads = TitleSlots.parse(widenRes.child, slotSpec, { rowHeight, childNumber });
    const recSpec = tSpec.records;
    const rf = recSpec.fields;
    const stillInBandRecords = [];
    for (let i = 0; i < recSpec.count; i++) {
      const base = i * recSpec.stride;
      const track = widenRes.records[base + rf.track];
      const width = widenRes.records[base + rf.width];
      if (width === 0) continue;
      const u = widenRes.records[base + rf.u];
      const tpage = widenRes.records[base + rf.tpage];
      const xWords = (tpage & 0x0F) * TPAGE_WIDTH_WORDS + (u >>> 2);
      const yLines = ((tpage & 0x10) ? 256 : 0) + stripY;
      const upload = findGroupUpload(afterHeads, groupByTrack.get(track), childNumber, xWords, yLines);
      if (!upload) {
        stillInBandRecords.push({ track, x: xWords, y: yLines, wWords: Math.ceil(((u & 3) + width) / 4) });
      }
    }

    const workBands = before.bands.map((b) => b.slice());
    let bandsDirty = false;
    const writtenMoreBandRects = [];
    const listVerify = [];

    if (Array.isArray(tSpec.lists)) {
      const baseBandSegs = buildTitleSegments(tSpec);
      for (let li = 0; li < tSpec.lists.length; li++) {
        const lst = tSpec.lists[li];
        const lf = lst.fields;
        const origListBytes = (await readFromState(lst.at, lst.count * lst.stride, state)).slice();
        const hasMore = isPlainObject(lst.more) && isPlainObject(lst.more.uploads) && Array.isArray(lst.more.free);
        const uploadsSpec = hasMore ? lst.more.uploads : null;
        const origArtChild = hasMore ? (await readWholeChildFromState(uploadsSpec.at, state)).slice() : null;
        const origUploads = hasMore ? parseListUploads(origArtChild, uploadsSpec) : null;

        const listEntries = [];
        for (let ei = 0; ei < lst.count && ei < lst.entries.length; ei++) {
          const ent = lst.entries[ei];
          if (!isPlainObject(ent)) continue;
          const base = ei * lst.stride;
          const width = origListBytes[base + lf.width];
          const u = origListBytes[base + lf.u];
          const tpage = origListBytes[base + lf.tpage];
          const drawnWidth = origListBytes[base + lf.drawn_width];
          const x = (tpage & 0x0F) * TPAGE_WIDTH_WORDS + (u >>> 2);
          const y = ((tpage & 0x10) ? 256 : 0) + stripY;
          const wWords = width > 0 ? Math.ceil(((u & 3) + width) / 4) : 0;
          let origTexels = null;
          if (width > 0) {
            const up = origUploads ? origUploads.entries.find((e) => e.x <= x && x + wWords <= e.x + e.w && e.y === y) : null;
            if (up) {
              origTexels = extractTexels(origArtChild.subarray(up.offset + (x - up.x) * 2), { width, height: rowHeight, stride: up.w * 2, bpp: 4, x: u & 3, y: 0 });
            } else {
              const bIdx = findBandForRect(tSpec.bands, x, y, wWords, rowHeight);
              if (bIdx >= 0) origTexels = extractBandTitle(workBands, tSpec, bIdx, x, y, u, width, rowHeight);
              else if (ent.image) {
                const imgBuf = await readFromState(ent.image, rowHeight * ent.image.stride, state);
                origTexels = extractTexels(imgBuf, { width, height: rowHeight, stride: ent.image.stride, bpp: 4, x: 0, y: 0 });
              }
            }
          }
          listEntries.push({
            ei, track: ent.track, imageSpec: ent.image || null,
            width, u, tpage, drawnWidth, x, y, wWords, origTexels,
            edited: editByTrack.has(ent.track),
          });
        }

        const editedEntries = listEntries.filter((le) => le.edited);
        if (editedEntries.length === 0) continue;

        let baseArtChild = origArtChild ? origArtChild.slice() : null;
        const inPlaceDone = new Set();
        const inPlaceImageWrites = [];
        const newListBytes = origListBytes.slice();

        // First: an entry with an image of its own keeps its place when the new title fits its room. Several titles can
        // lie side by side in one upload: the room ends where the next one starts.
        for (const le of editedEntries) {
          if (!le.imageSpec) continue;
          const ed = editByTrack.get(le.track);
          const base = le.ei * lst.stride;
          if (baseArtChild && sameContainer(le.imageSpec, uploadsSpec.at)) {
            const up = parseListUploads(baseArtChild, uploadsSpec).entries.find((e) =>
              e.x <= le.x && le.x + le.wWords <= e.x + e.w && e.y === le.y && e.h >= rowHeight);
            if (!up || le.wWords <= 0) continue;
            let end = Math.min(up.x + up.w, (Math.floor(le.x / TPAGE_WIDTH_WORDS) + 1) * TPAGE_WIDTH_WORDS);
            let shared = false;
            for (const other of listEntries) {
              if (other.track === le.track || other.wWords <= 0 || other.y !== le.y) continue;
              if (other.x > le.x) end = Math.min(end, other.x);
              else if (other.x + other.wWords > le.x) shared = true;
            }
            const inWord = le.u & 3, words = end - le.x;
            if (shared || inWord + ed.width > words * 4) continue;
            const stride = up.w * 2, from = up.offset + (le.x - up.x) * 2;
            for (let py = 0; py < rowHeight; py++) baseArtChild.fill(0, from + py * stride, from + py * stride + words * 2);
            writeTexels(baseArtChild.subarray(from), { width: ed.width, height: rowHeight, stride, bpp: 4, x: inWord, y: 0 }, ed.indices);
          } else {
            if (ed.width > le.imageSpec.stride * 2) continue;
            inPlaceImageWrites.push({ imageSpec: le.imageSpec, width: ed.width, indices: ed.indices });
          }
          newListBytes[base + lf.width] = ed.width & 0xFF;
          newListBytes[base + lf.drawn_width] = ed.width & 0xFF;
          inPlaceDone.add(le.ei);
        }

        const toPlace = editedEntries.filter((le) => !inPlaceDone.has(le.ei));
        const keepOldSet = new Set();
        let finalPlacements = null;
        let finalArtChild = baseArtChild;

        // Fixed-point loop: if an entry cannot fit and keeps its old spot, protect that spot and retry
        while (true) {
          const activeToPlace = toPlace.filter((le) => !keepOldSet.has(le.ei));
          let freeBands = baseBandSegs.map((s) => ({ x: s.x, y: s.y, w: s.w }));
          let moreFreeSegs = [];
          if (hasMore) {
            for (const sp of lst.more.free) {
              if (!isPlainObject(sp) || sp.proven !== true) continue;
              for (const seg of splitRectOnPages(sp.vram, rowHeight)) {
                const bandIdx = findBandForRect(tSpec.bands, seg.x, seg.y, seg.w, rowHeight);
                moreFreeSegs.push({ x: seg.x, y: seg.y, w: seg.w, inBand: bandIdx >= 0 });
              }
            }
          }

          // Reserve all still-in-band match records
          for (const rec of stillInBandRecords) {
            freeBands = reserveFromSegs(freeBands, rec.x, rec.y, rec.wWords);
            moreFreeSegs = reserveFromSegs(moreFreeSegs, rec.x, rec.y, rec.wWords).map((s) => ({
              ...s, inBand: findBandForRect(tSpec.bands, s.x, s.y, s.w, rowHeight) >= 0,
            }));
          }
          // Reserve all unedited, in-place, and keepOld list entries
          const fixedEntries = listEntries.filter((le) => !le.edited || inPlaceDone.has(le.ei) || keepOldSet.has(le.ei));
          for (const fe of fixedEntries) {
            if (fe.wWords <= 0) continue;
            freeBands = reserveFromSegs(freeBands, fe.x, fe.y, fe.wWords);
            moreFreeSegs = reserveFromSegs(moreFreeSegs, fe.x, fe.y, fe.wWords).map((s) => ({
              ...s, inBand: findBandForRect(tSpec.bands, s.x, s.y, s.w, rowHeight) >= 0,
            }));
          }

          // Build working artChild with unreferenced more.free uploads of activeToPlace removed
          let workArt = baseArtChild ? baseArtChild.slice() : null;
          if (workArt && hasMore) {
            const fixedPosKeys = new Set(fixedEntries.filter((fe) => fe.wWords > 0).map((fe) => `${fe.x},${fe.y}`));
            const activeOldKeys = new Set(activeToPlace.filter((le) => le.wWords > 0 && rectInMoreFree(lst.more.free, le.x, le.y, le.wWords, rowHeight)).map((le) => `${le.x},${le.y}`));
            let parsed = parseListUploads(workArt, uploadsSpec);
            for (let ui = parsed.count - 1; ui >= 0; ui--) {
              const e = parsed.entries[ui];
              const k = `${e.x},${e.y}`;
              if (activeOldKeys.has(k) && !fixedPosKeys.has(k)) {
                workArt = removeListUpload(workArt, uploadsSpec, ui);
              }
            }
          }

          // Deduplicate activeToPlace by identical (width, indices)
          const groups = [];
          for (const le of activeToPlace) {
            const ed = editByTrack.get(le.track);
            let grp = groups.find((g) => g.ed.width === ed.width && sameTyped(g.ed.indices, ed.indices));
            if (!grp) { grp = { ed, entries: [] }; groups.push(grp); }
            grp.entries.push(le);
          }
          groups.sort((a, b) => (b.ed.wWords - a.ed.wWords) || (b.ed.width - a.ed.width) || (a.entries[0].ei - b.entries[0].ei));

          const placements = new Map();
          let newlyKeptOld = false;
          const curPackRow = await state.getRow(packRowIdx);
          const artPath = hasMore ? normalizePath(uploadsSpec.at.path) : null;

          for (const grp of groups) {
            const { ed } = grp;
            let placed = null;

            // 1. Try normal bands (preferring an entry's own old band spot if it fits)
            for (const le of grp.entries) {
              if (freeBands.some((s) => s.y === le.y && le.x >= s.x && le.x + ed.wWords <= s.x + s.w)) {
                freeBands = reserveFromSegs(freeBands, le.x, le.y, ed.wWords);
                placed = { kind: 'band', x: le.x, y: le.y };
                break;
              }
            }
            if (!placed) {
              const segIdx = freeBands.findIndex((s) => s.w >= ed.wWords);
              if (segIdx >= 0) {
                const seg = freeBands[segIdx];
                placed = { kind: 'band', x: seg.x, y: seg.y };
                seg.x += ed.wWords;
                seg.w -= ed.wWords;
                if (seg.w <= 0) freeBands.splice(segIdx, 1);
              }
            }

            // 2. Try more.free (proven: true only): band-backed first, then upload-backed
            if (!placed && hasMore) {
              const bandMoreIdx = moreFreeSegs.findIndex((s) => s.inBand && s.w >= ed.wWords && ed.width <= 256 - (s.x % TPAGE_WIDTH_WORDS) * 4);
              if (bandMoreIdx >= 0) {
                const seg = moreFreeSegs[bandMoreIdx];
                placed = { kind: 'more-band', x: seg.x, y: seg.y };
                seg.x += ed.wWords;
                seg.w -= ed.wWords;
                if (seg.w <= 0) moreFreeSegs.splice(bandMoreIdx, 1);
              }
            }
            if (!placed && hasMore && workArt) {
              const upMoreIdx = moreFreeSegs.findIndex((s) => !s.inBand && s.w >= ed.wWords && ed.width <= 256 - (s.x % TPAGE_WIDTH_WORDS) * 4);
              if (upMoreIdx >= 0) {
                const seg = moreFreeSegs[upMoreIdx];
                const candidateArt = appendListUpload(workArt, uploadsSpec, { x: seg.x, y: seg.y, w: ed.wWords, h: rowHeight }, ed.packed);
                let fitsPack = true;
                if (Number.isFinite(packLimit) && uploadsSpec.at.row === packRowIdx) {
                  const testPackRow = replaceNestedDfs(curPackRow, artPath, () => candidateArt);
                  if (testPackRow.byteLength > packLimit) fitsPack = false;
                }
                if (fitsPack) {
                  workArt = candidateArt;
                  placed = { kind: 'more-upload', x: seg.x, y: seg.y };
                  seg.x += ed.wWords;
                  seg.w -= ed.wWords;
                  if (seg.w <= 0) moreFreeSegs.splice(upMoreIdx, 1);
                }
              }
            }

            if (placed) {
              for (const le of grp.entries) placements.set(le.ei, { ...placed, ed });
            } else {
              for (const le of grp.entries) {
                keepOldSet.add(le.ei);
                newlyKeptOld = true;
              }
            }
          }

          if (!newlyKeptOld) {
            finalPlacements = placements;
            finalArtChild = workArt;
            break;
          }
        }

        // Commit in-place image writes that live outside artChild
        for (const w of inPlaceImageWrites) {
          await mutateAt(w.imageSpec, rowHeight * w.imageSpec.stride, (buf) => {
            buf.fill(0);
            writeTexels(buf, { width: w.width, height: rowHeight, stride: w.imageSpec.stride, bpp: 4, x: 0, y: 0 }, w.indices);
          }, state, 'Title list image');
        }

        // Commit band writes & list table updates
        for (const [ei, pl] of finalPlacements.entries()) {
          const { ed } = pl;
          if (pl.kind === 'band' || pl.kind === 'more-band') {
            const bIdx = findBandForRect(tSpec.bands, pl.x, pl.y, ed.wWords, rowHeight);
            if (bIdx < 0) throw new Error('Could not place a song title in the title bands.');
            const [bx, by, bw] = tSpec.bands[bIdx].vram;
            const stride = bw * 2;
            const startByte = (pl.x - bx) * 2;
            const byteSpan = ed.wWords * 2;
            for (let py = 0; py < rowHeight; py++) {
              workBands[bIdx].fill(0, (pl.y - by + py) * stride + startByte, (pl.y - by + py) * stride + startByte + byteSpan);
            }
            writeTexels(workBands[bIdx], { width: ed.width, height: rowHeight, stride, bpp: 4, x: (pl.x - bx) * 4, y: pl.y - by }, ed.indices);
            bandsDirty = true;
            if (pl.kind === 'more-band') writtenMoreBandRects.push([pl.x, pl.y, ed.wWords, rowHeight]);
          }
          const uVal = (pl.x % TPAGE_WIDTH_WORDS) * 4;
          const tpageVal = Math.floor(pl.x / TPAGE_WIDTH_WORDS) + (pl.y >= 256 ? 16 : 0);
          const base = ei * lst.stride;
          newListBytes[base + lf.width] = ed.width & 0xFF;
          newListBytes[base + lf.u] = uVal & 0xFF;
          newListBytes[base + lf.tpage] = tpageVal & 0xFF;
          newListBytes[base + lf.drawn_width] = ed.width & 0xFF;
        }

        if (hasMore && finalArtChild && !sameTyped(origArtChild, finalArtChild)) {
          await replaceWholeChildInState(uploadsSpec.at, finalArtChild, state);
        }
        await mutateAt(lst.at, lst.count * lst.stride, (buf) => buf.set(newListBytes, 0), state, `Title list ${li}`);

        const warnedTracks = new Set();
        for (const le of editedEntries) {
          if (keepOldSet.has(le.ei) && !warnedTracks.has(le.track)) {
            warnedTracks.add(le.track);
            const songName = songLabelFor(tSpec, le.track);
            warnings.push(`"${songName}" shows the new title in a match, but the SOUNDTRACK list keeps the old one because there was no room left for it.`);
          }
        }

        const expectedListEntries = listEntries.map((le) => {
          if (inPlaceDone.has(le.ei)) {
            const ed = editByTrack.get(le.track);
            return { ei: le.ei, track: le.track, width: ed.width, u: le.u, tpage: le.tpage, drawnWidth: ed.width, indices: ed.indices, imageSpec: le.imageSpec };
          }
          if (finalPlacements.has(le.ei)) {
            const pl = finalPlacements.get(le.ei);
            const uVal = (pl.x % TPAGE_WIDTH_WORDS) * 4;
            const tpageVal = Math.floor(pl.x / TPAGE_WIDTH_WORDS) + (pl.y >= 256 ? 16 : 0);
            return { ei: le.ei, track: le.track, width: pl.ed.width, u: uVal, tpage: tpageVal, drawnWidth: pl.ed.width, indices: pl.ed.indices, imageSpec: le.imageSpec };
          }
          return { ei: le.ei, track: le.track, width: le.width, u: le.u, tpage: le.tpage, drawnWidth: le.drawnWidth, indices: le.origTexels, imageSpec: le.imageSpec };
        });
        listVerify.push({ li, lst, expectedListEntries });
      }
    }

    if (bandsDirty) {
      for (let bi = 0; bi < tSpec.bands.length; bi++) {
        const [, , bw, bh] = tSpec.bands[bi].vram;
        await mutateAt(tSpec.bands[bi].at, bw * 2 * bh, (buf) => buf.set(workBands[bi], 0), state, `Title band ${bi}`);
      }
    }

    const finalPackRow = await state.getRow(packRowIdx);
    if (finalPackRow.byteLength > packLimit) {
      throw new Error('The new song titles do not fit on this disc together. Shorten or undo one of them.');
    }

    for (const track of editByTrack.keys()) changedIdSet.add(`title:${track}`);
    return { wide: true, before, editByTrack, writtenMoreBandRects, listVerify };
  }

  async function apply(map, edits, source) {
    if (!isPlainObject(map) || !isPlainObject(edits) || !isPlainObject(source)) {
      throw new TypeError('apply requires (map, edits, source) objects.');
    }
    const rows = new Map();
    const warnings = [];
    const changedIdSet = new Set();

    const state = {
      map, source,
      exe: source.exe instanceof Uint8Array ? source.exe.slice() : null,
      exeChanged: false,
      origRows: new Map(), bpeRows: new Map(), lzbStreams: new Map(),
      async getOrigRow(r) {
        if (this.origRows.has(r)) return this.origRows.get(r);
        if (typeof source.readRow !== 'function') throw new TypeError('source.readRow must be a function.');
        const data = await source.readRow(r);
        if (!(data instanceof Uint8Array)) throw new Error(`Could not read row ${r}.`);
        this.origRows.set(r, data);
        return data;
      },
      async getRow(r) { return rows.has(r) ? rows.get(r) : this.getOrigRow(r); },
      setRow(r, bytes) { rows.set(r, bytes); },
      async getBpeEntry(r, room) {
        let entry = this.bpeRows.get(r);
        if (!entry) {
          const raw = await this.getOrigRow(r);
          const origDecoded = isBpeStream(raw) ? getBpeCodec(source).decode(raw) : raw;
          entry = { origStream: isBpeStream(raw) ? raw : null, origDecoded, decoded: origDecoded.slice(), room: isPosInt(room) ? room : null, dirty: false };
          this.bpeRows.set(r, entry);
        } else if (isPosInt(room) && entry.room === null) entry.room = room;
        return entry;
      },
      async getLzbEntry(at, label) {
        const key = lzbKey(at);
        let entry = this.lzbStreams.get(key);
        if (!entry) {
          const leaf = traverseDfs(await this.getRow(at.row), at.path, at.row);
          const offset = at.offset || 0;
          const span = isPosInt(at.room) ? Math.max(at.packed_bytes || 0, at.room) : at.packed_bytes;
          const minLen = isPosInt(at.packed_bytes) ? at.packed_bytes : span;
          if (!isPosInt(minLen) || offset < 0 || offset + minLen > leaf.length) throw new RangeError(`LZB stream at row ${at.row} offset ${offset} is out of range.`);
          const decoded = decodeLzb(leaf.subarray(offset, Math.min(leaf.length, offset + Math.max(minLen, span || 0))), lzbUnpackedLen(at, map));
          entry = { row: at.row, path: normalizePath(at.path), offset, room: isPosInt(at.room) ? at.room : null, decoded, dirty: false, label };
          this.lzbStreams.set(key, entry);
        } else if (isPosInt(at.room) && entry.room === null) entry.room = at.room;
        return entry;
      },
    };

    function atContainerKeyAndOffset(at) {
      if (!isPlainObject(at)) return null;
      if (at.exe !== undefined) {
        const addr = parseExeAddr(at.exe);
        return addr >= 0 ? { key: 'exe', base: addr } : null;
      }
      const pathStr = normalizePath(at.path).join(',');
      if (at.pack === 'lzb') {
        return { key: `lzb|${at.row}|${pathStr}|${at.offset || 0}`, base: at.inside || 0 };
      }
      return { key: `${at.pack || 'raw'}|${at.row}|${pathStr}`, base: at.offset || 0 };
    }

    function picturePixelLocs(pic) {
      if (Array.isArray(pic.parts) && pic.parts.length > 0) {
        return pic.parts.map((part) => ({
          at: part.at, x: pic.x || 0, y: 0, width: pic.width, height: part.height,
          stride: pic.stride, bpp: pic.bpp, srcY: part.y,
        }));
      }
      if (isPlainObject(pic.copies) && Array.isArray(pic.copies.rows) && pic.copies.rows.length > 0) {
        return copyPlaces(pic).map((at) => ({
          at, x: pic.x || 0, y: pic.y || 0,
          width: pic.width, height: pic.height, stride: pic.stride, bpp: pic.bpp, srcY: 0,
        }));
      }
      return [{
        at: pic.at, x: pic.x || 0, y: pic.y || 0,
        width: pic.width, height: pic.height, stride: pic.stride, bpp: pic.bpp, srcY: 0,
      }];
    }

    function collectLocByteWrites(loc, picW, indices, base, lo, hi) {
      const writes = new Map();
      for (let py = 0; py < loc.height; py++) {
        const lineOff = base + (loc.y + py) * loc.stride;
        const srcRow = (loc.srcY + py) * picW;
        for (let px = 0; px < loc.width; px++) {
          const sx = loc.x + px;
          if (loc.bpp === 4) {
            const bo = lineOff + (sx >>> 1);
            if (bo < lo || bo >= hi) continue;
            const shift = (sx & 1) * 4;
            const prev = writes.get(bo) || { mask: 0, val: 0 };
            const nibMask = 0x0F << shift;
            prev.mask |= nibMask;
            prev.val = (prev.val & ~nibMask) | ((indices[srcRow + px] & 0x0F) << shift);
            writes.set(bo, prev);
          } else {
            const bo = lineOff + sx;
            if (bo < lo || bo >= hi) continue;
            writes.set(bo, { mask: 0xFF, val: indices[srcRow + px] & 0xFF });
          }
        }
      }
      return writes;
    }

    function pixelEditsConflict(picA, idxA, picB, idxB) {
      const locsA = picturePixelLocs(picA);
      const locsB = picturePixelLocs(picB);
      for (const a of locsA) {
        const ka = atContainerKeyAndOffset(a.at);
        if (!ka) continue;
        const lenA = (a.y + a.height) * a.stride;
        for (const b of locsB) {
          const kb = atContainerKeyAndOffset(b.at);
          if (!kb || ka.key !== kb.key) continue;
          const lenB = (b.y + b.height) * b.stride;
          const ovLo = Math.max(ka.base, kb.base);
          const ovHi = Math.min(ka.base + lenA, kb.base + lenB);
          if (ovHi <= ovLo) continue;
          if (ka.base === kb.base && a.stride === b.stride && a.bpp === b.bpp) {
            const x0 = Math.max(a.x, b.x), x1 = Math.min(a.x + a.width, b.x + b.width);
            const y0 = Math.max(a.y, b.y), y1 = Math.min(a.y + a.height, b.y + b.height);
            for (let y = y0; y < y1; y++) {
              const rA = (a.srcY + y - a.y) * picA.width;
              const rB = (b.srcY + y - b.y) * picB.width;
              for (let x = x0; x < x1; x++) {
                if (idxA[rA + (x - a.x)] !== idxB[rB + (x - b.x)]) return true;
              }
            }
          } else {
            const wA = collectLocByteWrites(a, picA.width, idxA, ka.base, ovLo, ovHi);
            const wB = collectLocByteWrites(b, picB.width, idxB, kb.base, ovLo, ovHi);
            for (const [bo, eA] of wA.entries()) {
              const eB = wB.get(bo);
              if (!eB) continue;
              const common = eA.mask & eB.mask;
              if (common && ((eA.val & common) !== (eB.val & common))) return true;
            }
          }
        }
      }
      return false;
    }

    function paletteEditsConflict(picA, palsA, picB, palsB) {
      for (let i = 0; i < picA.palettes.length; i++) {
        const pA = palsA[i];
        if (pA === null || pA === undefined) continue;
        const specA = picA.palettes[i];
        const ka = atContainerKeyAndOffset(specA.at);
        if (!ka) continue;
        const bytesA = encodePaletteBytes(pA);
        for (let j = 0; j < picB.palettes.length; j++) {
          const pB = palsB[j];
          if (pB === null || pB === undefined) continue;
          const specB = picB.palettes[j];
          const kb = atContainerKeyAndOffset(specB.at);
          if (!kb || ka.key !== kb.key) continue;
          const bytesB = encodePaletteBytes(pB);
          const ovLo = Math.max(ka.base, kb.base);
          const ovHi = Math.min(ka.base + bytesA.length, kb.base + bytesB.length);
          for (let bo = ovLo; bo < ovHi; bo++) {
            if (bytesA[bo - ka.base] !== bytesB[bo - kb.base]) return true;
          }
        }
      }
      return false;
    }

    const picEditList = Array.isArray(edits.pictures) ? edits.pictures : [];
    const validatedPicEdits = [];
    for (const edit of picEditList) {
      if (!isPlainObject(edit)) throw new TypeError('Each picture edit must be an object.');
      const pic = findPicture(map, edit.id);
      const maxIndex = (1 << pic.bpp) - 1;
      if (edit.indices !== undefined && edit.indices !== null) {
        if (!(edit.indices instanceof Uint8Array) || edit.indices.length !== pic.width * pic.height) {
          throw new TypeError(`Picture "${pic.id}": indices must be a Uint8Array of length ${pic.width * pic.height}.`);
        }
        for (let i = 0; i < edit.indices.length; i++) {
          if (edit.indices[i] > maxIndex) throw new RangeError(`Picture "${pic.id}": index exceeds ${pic.bpp}-bit max.`);
        }
      }
      validatedPicEdits.push({ pic, edit });
    }
    for (let i = 0; i < validatedPicEdits.length; i++) {
      const a = validatedPicEdits[i];
      for (let j = i + 1; j < validatedPicEdits.length; j++) {
        const b = validatedPicEdits[j];
        const pixConflict = a.edit.indices && b.edit.indices && pixelEditsConflict(a.pic, a.edit.indices, b.pic, b.edit.indices);
        const palConflict = a.edit.palettes && b.edit.palettes && paletteEditsConflict(a.pic, a.edit.palettes, b.pic, b.edit.palettes);
        if (pixConflict || palConflict) {
          const labelA = a.pic.label || a.pic.id;
          const labelB = b.pic.label || b.pic.id;
          throw new Error(`"${labelA}" and "${labelB}" use the same picture in the game. Undo one of the two changes.`);
        }
      }
    }

    const picChecks = [];
    for (const { pic, edit } of validatedPicEdits) {
      if (edit.indices !== undefined && edit.indices !== null) {
        if (Array.isArray(pic.parts) && pic.parts.length > 0) {
          for (const part of pic.parts) {
            await mutateAt(part.at, part.height * pic.stride, (bandBuf) => {
              writeTexels(bandBuf, { ...pic, y: 0, height: part.height }, edit.indices.subarray(part.y * pic.width, (part.y + part.height) * pic.width));
            }, state, `Picture "${pic.id}"`);
          }
        } else if (isPlainObject(pic.copies) && Array.isArray(pic.copies.rows) && pic.copies.rows.length > 0) {
          for (const at of copyPlaces(pic)) {
            await mutateAt(at, ((pic.y || 0) + pic.height) * pic.stride, (sheet) => {
              writeTexels(sheet, pic, edit.indices);
            }, state, `Picture "${pic.id}" (row ${at.row})`);
          }
        } else {
          await mutateAt(pic.at, ((pic.y || 0) + pic.height) * pic.stride, (sheet) => writeTexels(sheet, pic, edit.indices), state, `Picture "${pic.id}"`);
        }
      }

      if (edit.palettes !== undefined && edit.palettes !== null) {
        if (!Array.isArray(edit.palettes) || edit.palettes.length !== pic.palettes.length) {
          throw new TypeError(`Picture "${pic.id}": palettes length must match map.`);
        }
        for (let pi = 0; pi < pic.palettes.length; pi++) {
          const palSpec = pic.palettes[pi], newPal = edit.palettes[pi];
          if (newPal === null || newPal === undefined) continue;
          if (!(newPal instanceof Uint16Array) || newPal.length !== palSpec.colours) {
            throw new TypeError(`Picture "${pic.id}": palette[${pi}] must be a Uint16Array(${palSpec.colours}).`);
          }
          const curPal = decodePaletteBytes(await readFromState(palSpec.at, palSpec.colours * 2, state), palSpec.colours);
          if (!sameTyped(curPal, newPal)) {
            if (edit.palette !== 'replace') {
              const own = ownColours(map, pic.id);
              if (!own.allowed) throw new Error(`Cannot change palette for "${pic.id}" because it is shared with: ${own.others.join(', ') || 'other pictures'}.`);
            }
            const encoded = encodePaletteBytes(newPal);
            await mutateAt(palSpec.at, palSpec.colours * 2, (buf) => buf.set(encoded, 0), state, `Picture "${pic.id}" palette[${pi}]`);
          }
        }
      }

      changedIdSet.add(pic.id);
      if (Array.isArray(pic.shared_with)) for (const sid of pic.shared_with) changedIdSet.add(sid);
      picChecks.push({ pic, edit });
    }

    const titleEdits = Array.isArray(edits.titles) ? edits.titles : [];
    let titleVerify = null;
    if (titleEdits.length > 0 && hasWideTitles(map)) {
      titleVerify = await applyWideTitles(map, titleEdits, state, warnings, changedIdSet);
    } else if (titleEdits.length > 0) {
      const stateSrc = {
        get exe() { return state.exe; }, bpe: source.bpe,
        readRow: (r) => (state.bpeRows.has(r) ? state.bpeRows.get(r).decoded : state.getRow(r)),
      };
      const before = await readTitleState(map, stateSrc, createReadCtx(stateSrc, map));
      const tSpec = map.titles, rowHeight = tSpec.row_height;
      const slotTracks = isPlainObject(tSpec.slot) && isPlainObject(tSpec.slot.tracks) ? tSpec.slot.tracks : null;
      const bandEditByTrack = new Map(), slotEditByTrack = new Map();
      for (const te of titleEdits) {
        if (!isPlainObject(te) || !Number.isInteger(te.track)) throw new TypeError('Each title edit needs an integer track.');
        if (!isNonNegInt(te.width) || te.width > TITLE_MAX_WIDTH) throw new RangeError(`Title track ${te.track}: invalid width.`);
        if (!(te.indices instanceof Uint8Array) || te.indices.length !== te.width * rowHeight) throw new TypeError(`Title track ${te.track}: indices length mismatch.`);
        if (slotTracks && Object.prototype.hasOwnProperty.call(slotTracks, String(te.track))) slotEditByTrack.set(te.track, te);
        else bandEditByTrack.set(te.track, te);
      }
      for (const track of bandEditByTrack.keys()) {
        if (!before.titles.some((t) => !t.slot && t.track === track)) throw new Error(`Title track ${track} was not found in disc title records.`);
      }

      const listImgChecks = [];
      for (const [track, te] of slotEditByTrack.entries()) {
        const ts = slotTracks[String(track)];
        if (te.width > ts.stride * 2) throw new RangeError(`Slot title track ${track} width ${te.width} exceeds stored stride limit of ${ts.stride * 2}.`);
        await mutateAt(ts.image, rowHeight * ts.stride, (buf) => {
          buf.fill(0);
          writeTexels(buf, { width: te.width, height: rowHeight, stride: ts.stride, bpp: 4, x: 0, y: 0 }, te.indices);
        }, state, `Slot title ${track} image`);
        const ss = tSpec.slot;
        await mutateAt(ss.at, ss.heads * ss.stride, (buf) => {
          for (const h of ts.heads) buf[h * ss.stride + ss.fields.width] = te.width & 0xFF;
        }, state, `Slot title ${track} heads`);
        changedIdSet.add(`title:${track}`);
      }

      let mergedBand = null, plByTrack = null;
      if (bandEditByTrack.size > 0) {
        mergedBand = before.titles.filter((t) => !t.slot).map((t) => {
          const te = bandEditByTrack.get(t.track);
          return te ? { ...t, width: te.width, indices: te.indices, changed: true } : { ...t, changed: false };
        });
        const packed = packTitles(map, mergedBand, { currentBands: before.bands, currentRecords: before.records });
        for (let bi = 0; bi < tSpec.bands.length; bi++) {
          const [, , bw, bh] = tSpec.bands[bi].vram;
          await mutateAt(tSpec.bands[bi].at, bw * 2 * bh, (buf) => buf.set(packed.bands[bi], 0), state, `Title band ${bi}`);
        }
        await mutateAt(tSpec.records.at, tSpec.records.count * tSpec.records.stride, (buf) => buf.set(packed.records, 0), state, 'Title records');
        plByTrack = new Map(packed.placements.map((pl, i) => [pl.track, { ...pl, indices: mergedBand[i].indices }]));

        if (Array.isArray(tSpec.lists)) {
          for (let li = 0; li < tSpec.lists.length; li++) {
            const lst = tSpec.lists[li], lf = lst.fields;
            await mutateAt(lst.at, lst.count * lst.stride, (buf) => {
              for (let ei = 0; ei < lst.count && ei < lst.entries.length; ei++) {
                const ent = lst.entries[ei], pl = ent ? plByTrack.get(ent.track) : null;
                if (!pl || pl.width === 0) continue;
                const base = ei * lst.stride;
                buf[base + lf.width] = pl.width & 0xFF;
                buf[base + lf.u] = pl.u & 0xFF;
                buf[base + lf.tpage] = pl.tpage & 0xFF;
                buf[base + lf.drawn_width] = pl.width & 0xFF;
              }
            }, state, `Title list ${li}`);
            for (let ei = 0; ei < lst.count && ei < lst.entries.length; ei++) {
              const ent = lst.entries[ei];
              if (!ent || !ent.image || !bandEditByTrack.has(ent.track)) continue;
              const pl = plByTrack.get(ent.track);
              if (!pl || !(pl.indices instanceof Uint8Array)) continue;
              if (pl.width > ent.image.stride * 2) throw new RangeError(`Title list image for track ${ent.track} exceeds stride limit.`);
              await mutateAt(ent.image, rowHeight * ent.image.stride, (buf) => {
                buf.fill(0);
                writeTexels(buf, { width: pl.width, height: rowHeight, stride: ent.image.stride, bpp: 4, x: 0, y: 0 }, pl.indices);
              }, state, `Title list ${li} image track ${ent.track}`);
              listImgChecks.push({ image: ent.image, width: pl.width, indices: pl.indices });
            }
          }
        }
        for (const track of bandEditByTrack.keys()) changedIdSet.add(`title:${track}`);
      }
      titleVerify = { before, mergedBand, slotEditByTrack, plByTrack, listImgChecks };
    }

    const relocated = await flushLzbStreams(map, state);
    flushBpeRows(state, source);

    const verifySrc = { get exe() { return state.exe; }, bpe: source.bpe, readRow: (r) => state.getRow(r) };
    const verifyCtx = createReadCtx(verifySrc, map);
    const overrideAt = relocated ? (at) => {
      if (isPlainObject(at) && at.pack === 'lzb' && map.portrait_pack && at.row === map.portrait_pack.row &&
          normalizePath(at.path).length === 0 && relocated.has(at.offset || 0)) {
        const m = relocated.get(at.offset || 0);
        return { ...at, offset: m.newOffset, packed_bytes: m.packedBytes, room: m.packedBytes };
      }
      return at;
    } : null;

    for (const { pic, edit } of picChecks) {
      const verified = await readPictureWithCtx(map, pic.id, verifySrc, verifyCtx, overrideAt);
      if (edit.indices && !sameTyped(verified.indices, edit.indices)) throw new Error(`Read-back verification failed for picture "${pic.id}" pixels.`);
      if (edit.indices && isPlainObject(pic.copies) && Array.isArray(pic.copies.rows)) {
        for (const at of copyPlaces(pic)) {
          const sheet = await readAt(at, ((pic.y || 0) + pic.height) * pic.stride, verifySrc, map, verifyCtx);
          if (!sameTyped(extractTexels(sheet, pic), edit.indices)) throw new Error(`Read-back verification failed for picture "${pic.id}" copy row ${at.row}.`);
        }
      }
      if (edit.palettes) {
        for (let pi = 0; pi < edit.palettes.length; pi++) {
          if (edit.palettes[pi] != null && !sameTyped(verified.palettes[pi], edit.palettes[pi])) {
            throw new Error(`Read-back verification failed for picture "${pic.id}" palette[${pi}].`);
          }
        }
      }
    }

    if (titleVerify && titleVerify.wide) {
      const { before, editByTrack, writtenMoreBandRects, listVerify } = titleVerify;
      const tSpec = map.titles, rowHeight = tSpec.row_height;
      const stripY = getWideStripY(tSpec.slot.wide);
      const after = await readTitleState(map, verifySrc, verifyCtx);
      const afterByKey = new Map(after.titles.map((t) => [t.slot ? `s:${t.track}` : `r:${t.recordIndex}`, t]));
      for (const prev of before.titles) {
        const key = prev.slot ? `s:${prev.track}` : `r:${prev.recordIndex}`;
        const got = afterByKey.get(key);
        const ed = (prev.slot || prev.width > 0) ? editByTrack.get(prev.track) : null;
        const expW = ed ? ed.width : prev.width;
        const expIdx = ed ? ed.indices : prev.indices;
        if (!got || got.width !== expW || !sameTyped(got.indices, expIdx) || (ed && got.own !== true)) {
          throw new Error(`Read-back verification failed for song title "${songLabelFor(tSpec, prev.track)}".`);
        }
      }
      const { rects, byteSpans } = collectProtectedTitleAreas(tSpec);
      for (const [rx, ry, rw, rh] of rects) {
        if (writtenMoreBandRects.some(([wx, wy, ww, wh]) => rx === wx && ry === wy && rw === ww && rh === wh ||
            (wx >= rx && wx + ww <= rx + rw && wy >= ry && wy + wh <= ry + rh))) continue;
        for (let bi = 0; bi < tSpec.bands.length; bi++) {
          const [bx, by, bw, bh] = tSpec.bands[bi].vram;
          const ox0 = Math.max(rx, bx), oy0 = Math.max(ry, by), ox1 = Math.min(rx + rw, bx + bw), oy1 = Math.min(ry + rh, by + bh);
          if (ox1 <= ox0 || oy1 <= oy0) continue;
          for (let y = oy0; y < oy1; y++) {
            const s = (y - by) * bw * 2 + (ox0 - bx) * 2, e = (y - by) * bw * 2 + (ox1 - bx) * 2;
            if (!sameTyped(before.bands[bi].subarray(s, e), after.bands[bi].subarray(s, e))) {
              throw new Error('Read-back verification failed: a protected title area was modified.');
            }
          }
        }
      }
      for (const sp of byteSpans) {
        if (!sameTyped(before.bands[sp.bandIdx].subarray(sp.start, sp.end), after.bands[sp.bandIdx].subarray(sp.start, sp.end))) {
          throw new Error('Read-back verification failed: title palette bytes were modified.');
        }
      }
      for (const { lst, expectedListEntries } of listVerify) {
        const lf = lst.fields;
        const listBytes = await readAt(lst.at, lst.count * lst.stride, verifySrc, map, verifyCtx);
        const hasMore = isPlainObject(lst.more) && isPlainObject(lst.more.uploads);
        const artChild = hasMore ? await readWholeChild(lst.more.uploads.at, verifySrc, map, verifyCtx) : null;
        const parsedUp = hasMore ? parseListUploads(artChild, lst.more.uploads) : null;
        for (const exp of expectedListEntries) {
          const base = exp.ei * lst.stride;
          if (listBytes[base + lf.width] !== (exp.width & 0xFF) ||
              listBytes[base + lf.u] !== (exp.u & 0xFF) ||
              listBytes[base + lf.tpage] !== (exp.tpage & 0xFF) ||
              listBytes[base + lf.drawn_width] !== (exp.drawnWidth & 0xFF)) {
            throw new Error(`Read-back verification failed for soundtrack list entry "${songLabelFor(tSpec, exp.track)}".`);
          }
          if (exp.width > 0 && exp.indices instanceof Uint8Array) {
            const x = (exp.tpage & 0x0F) * TPAGE_WIDTH_WORDS + (exp.u >>> 2);
            const y = ((exp.tpage & 0x10) ? 256 : 0) + stripY;
            const wWords = Math.ceil(((exp.u & 3) + exp.width) / 4);
            let gotIdx = null;
            const up = parsedUp ? parsedUp.entries.find((e) => e.x <= x && x + wWords <= e.x + e.w && e.y === y) : null;
            if (up) {
              gotIdx = extractTexels(artChild.subarray(up.offset + (x - up.x) * 2), {
                width: exp.width, height: rowHeight, stride: up.w * 2, bpp: 4, x: exp.u & 3, y: 0,
              });
            } else {
              const bIdx = findBandForRect(tSpec.bands, x, y, wWords, rowHeight);
              if (bIdx >= 0) gotIdx = extractBandTitle(after.bands, tSpec, bIdx, x, y, exp.u, exp.width, rowHeight);
              else if (exp.imageSpec) {
                const imgBuf = await readAt(exp.imageSpec, rowHeight * exp.imageSpec.stride, verifySrc, map, verifyCtx);
                gotIdx = extractTexels(imgBuf, { width: exp.width, height: rowHeight, stride: exp.imageSpec.stride, bpp: 4, x: 0, y: 0 });
              }
            }
            if (!gotIdx || !sameTyped(gotIdx, exp.indices)) {
              throw new Error(`Read-back verification failed for soundtrack list pixels of "${songLabelFor(tSpec, exp.track)}".`);
            }
          }
        }
      }
    } else if (titleVerify) {
      const { before, mergedBand, slotEditByTrack, plByTrack, listImgChecks } = titleVerify;
      const tSpec = map.titles, rowHeight = tSpec.row_height;
      const after = await readTitleState(map, verifySrc, verifyCtx);
      const afterNonSlot = after.titles.filter((t) => !t.slot);
      const afterSlot = new Map(after.titles.filter((t) => t.slot).map((t) => [t.track, t]));
      if (mergedBand) {
        if (afterNonSlot.length !== mergedBand.length) throw new Error('Read-back verification failed: title count changed.');
        for (let i = 0; i < mergedBand.length; i++) {
          const exp = mergedBand[i], got = afterNonSlot[i];
          if (got.track !== exp.track || got.width !== exp.width || got.dy !== exp.dy || !sameTyped(got.indices, exp.indices)) {
            throw new Error(`Read-back verification failed for title track ${exp.track}.`);
          }
        }
        const { rects, byteSpans } = collectProtectedTitleAreas(tSpec);
        for (const [rx, ry, rw, rh] of rects) {
          for (let bi = 0; bi < tSpec.bands.length; bi++) {
            const [bx, by, bw, bh] = tSpec.bands[bi].vram;
            const ox0 = Math.max(rx, bx), oy0 = Math.max(ry, by), ox1 = Math.min(rx + rw, bx + bw), oy1 = Math.min(ry + rh, by + bh);
            if (ox1 <= ox0 || oy1 <= oy0) continue;
            for (let y = oy0; y < oy1; y++) {
              const s = (y - by) * bw * 2 + (ox0 - bx) * 2, e = (y - by) * bw * 2 + (ox1 - bx) * 2;
              if (!sameTyped(before.bands[bi].subarray(s, e), after.bands[bi].subarray(s, e))) {
                throw new Error(`Read-back verification failed: protected area in band ${bi} was modified.`);
              }
            }
          }
        }
        for (const sp of byteSpans) {
          if (!sameTyped(before.bands[sp.bandIdx].subarray(sp.start, sp.end), after.bands[sp.bandIdx].subarray(sp.start, sp.end))) {
            throw new Error(`Read-back verification failed: protected palette bytes in band ${sp.bandIdx} were modified.`);
          }
        }
        if (Array.isArray(tSpec.lists) && plByTrack) {
          for (let li = 0; li < tSpec.lists.length; li++) {
            const lst = tSpec.lists[li], lf = lst.fields;
            const listBytes = await readAt(lst.at, lst.count * lst.stride, verifySrc, map, verifyCtx);
            for (let ei = 0; ei < lst.count && ei < lst.entries.length; ei++) {
              const ent = lst.entries[ei], pl = ent ? plByTrack.get(ent.track) : null;
              if (!pl || pl.width === 0) continue;
              const base = ei * lst.stride;
              if (listBytes[base + lf.width] !== (pl.width & 0xFF) || listBytes[base + lf.u] !== (pl.u & 0xFF) ||
                  listBytes[base + lf.tpage] !== (pl.tpage & 0xFF) || listBytes[base + lf.drawn_width] !== (pl.width & 0xFF)) {
                throw new Error(`Read-back verification failed for title list ${li} entry ${ei}.`);
              }
            }
          }
        }
      }
      for (const [track, te] of slotEditByTrack.entries()) {
        const got = afterSlot.get(track);
        if (!got || got.width !== te.width || !sameTyped(got.indices, te.indices)) throw new Error(`Read-back verification failed for slot title track ${track}.`);
      }
      for (const lv of listImgChecks) {
        const imgBytes = await readAt(lv.image, rowHeight * lv.image.stride, verifySrc, map, verifyCtx);
        if (!sameTyped(extractTexels(imgBytes, { width: lv.width, height: rowHeight, stride: lv.image.stride, bpp: 4, x: 0, y: 0 }), lv.indices)) {
          throw new Error('Read-back verification failed for title list image copy.');
        }
      }
    }

    const sizes = new Map();
    for (const [r, bytes] of rows.entries()) {
      const orig = state.origRows.get(r);
      if (orig && bytes.length !== orig.length) sizes.set(r, bytes.length);
    }
    return { rows, sizes, exe: state.exe, exeChanged: state.exeChanged, warnings, changedIds: Array.from(changedIdSet) };
  }

  return {
    SCHEMA_VERSION,
    KNOWN_KINDS,
    PS1_TEXEL_ASPECT,
    TITLE_MAX_WIDTH,
    TITLE_MIN_CONDENSE,
    checkMap,
    matchesDisc,
    list,
    readPicture,
    ownColours,
    fitPicture,
    apply,
    readTitles,
    titleLetters,
    renderTitle,
    packTitles,
    titleGroups,
    titleRoom,
  };
});
