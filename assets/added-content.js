(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./bpe-codec.js'),
      require('./disc-image.js')
    );
  } else {
    root.AddedContent = factory(
      root.BpeCodec,
      root.DiscImage
    );
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (
  defaultBpeCodec,
  defaultDiscImage
) {
  'use strict';

  const SECTOR_SIZE = 2048;
  const RAW_SECTOR_SIZE = 2352;
  const DATA_OFFSET = 24;
  const SUBHEADER_OFFSET = 16;

  const DEFAULT_PACKET_BYTES = Object.freeze([
    20, 24, 32, 40, 40, 52, 28, 36, 64, 88, 32, 40, 60, 76, 52, 64,
    20, 24, 28, 32, 36, 44, 28, 32, 28, 36, 40, 52, 68, 88, 36, 44,
  ]);
  const DEFAULT_NODE_BYTES = 0xB0;
  const DEFAULT_PROP_NODE_BYTES = 0xD0;
  const DEFAULT_MAX_PACKED_SECTORS = 255;

  // Primitive kinds 0x2b..0x3a with [kind, triWords, quadWords].
  const PRIM_SIZES = Object.freeze([
    [0x2B, 2, 2], [0x2C, 4, 4], [0x2D, 5, 6], [0x2E, 3, 3],
    [0x2F, 6, 8], [0x30, 4, 5], [0x31, 5, 6], [0x32, 4, 5],
    [0x33, 2, 2], [0x34, 2, 2], [0x35, 3, 4], [0x36, 2, 2],
    [0x37, 4, 5], [0x38, 6, 8], [0x39, 6, 8], [0x3A, 4, 5],
  ]);

  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const BASE64_LUT = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    BASE64_LUT[BASE64_CHARS.charCodeAt(i)] = i;
  }

  function makeError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function fmt(n) {
    return Number(n).toLocaleString('en-US');
  }

  function align4(n) {
    return (n + 3) & ~3;
  }

  function sectorCount(n) {
    return Math.ceil(n / SECTOR_SIZE);
  }

  function resolveBpeCodec() {
    const mod = (typeof globalThis !== 'undefined' && globalThis.BpeCodec) || defaultBpeCodec;
    if (!mod || typeof mod.encode !== 'function' || typeof mod.decode !== 'function') {
      throw makeError('missing-dependency', 'The BPE codec did not load.');
    }
    return mod;
  }

  function resolveDiscImage() {
    const mod = (typeof globalThis !== 'undefined' && globalThis.DiscImage) || defaultDiscImage;
    if (!mod || typeof mod.encodeForm1 !== 'function') {
      throw makeError('missing-dependency', 'The disc image helper did not load.');
    }
    return mod;
  }

  function assertUint8Array(value, name) {
    if (!(value instanceof Uint8Array)) {
      throw new TypeError(`${name} must be a Uint8Array.`);
    }
  }

  function readU16LE(buf, off) {
    return (buf[off] | (buf[off + 1] << 8)) & 0xFFFF;
  }

  function readI16LE(buf, off) {
    const v = readU16LE(buf, off);
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function readU32LE(buf, off) {
    return (
      buf[off] |
      (buf[off + 1] << 8) |
      (buf[off + 2] << 16) |
      (buf[off + 3] << 24)
    ) >>> 0;
  }

  function readI32LE(buf, off) {
    return (
      buf[off] |
      (buf[off + 1] << 8) |
      (buf[off + 2] << 16) |
      (buf[off + 3] << 24)
    ) | 0;
  }

  function writeU16LE(buf, off, value) {
    buf[off] = value & 0xFF;
    buf[off + 1] = (value >>> 8) & 0xFF;
  }

  function writeU32LE(buf, off, value) {
    buf[off] = value & 0xFF;
    buf[off + 1] = (value >>> 8) & 0xFF;
    buf[off + 2] = (value >>> 16) & 0xFF;
    buf[off + 3] = (value >>> 24) & 0xFF;
  }

  function matchesAscii(buf, off, str) {
    if (off < 0 || off + str.length > buf.length) return false;
    for (let i = 0; i < str.length; i++) {
      if (buf[off + i] !== str.charCodeAt(i)) return false;
    }
    return true;
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function normalizePath(path) {
    return String(path || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/;\d+$/, '')
      .toUpperCase();
  }

  function hexToBytes(hex) {
    if (typeof hex !== 'string' || hex.length % 2 !== 0) {
      throw makeError('bad-patch', 'Patch hex data has an invalid length.');
    }
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      if (Number.isNaN(byte)) {
        throw makeError('bad-patch', 'Patch hex data contains an invalid character.');
      }
      out[i] = byte;
    }
    return out;
  }

  function base64ToBytes(b64) {
    if (typeof b64 !== 'string') {
      throw makeError('bad-patch', 'Patch module data must be a base64 string.');
    }
    const clean = b64.replace(/\s+/g, '');
    if (clean.length === 0) return new Uint8Array(0);
    if (clean.length % 4 !== 0) {
      throw makeError('bad-patch', 'Patch module base64 data has an invalid length.');
    }
    let pad = 0;
    if (clean.endsWith('==')) pad = 2;
    else if (clean.endsWith('=')) pad = 1;
    const outLen = (clean.length / 4) * 3 - pad;
    const out = new Uint8Array(outLen);
    let outPos = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = clean.charCodeAt(i);
      const c1 = clean.charCodeAt(i + 1);
      const c2 = clean.charCodeAt(i + 2);
      const c3 = clean.charCodeAt(i + 3);
      const v0 = c0 < 128 ? BASE64_LUT[c0] : -1;
      const v1 = c1 < 128 ? BASE64_LUT[c1] : -1;
      const v2 = c2 === 61 ? 0 : (c2 < 128 ? BASE64_LUT[c2] : -1);
      const v3 = c3 === 61 ? 0 : (c3 < 128 ? BASE64_LUT[c3] : -1);
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
        throw makeError('bad-patch', 'Patch module base64 data is malformed.');
      }
      const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      if (outPos < outLen) out[outPos++] = (triple >>> 16) & 0xFF;
      if (outPos < outLen) out[outPos++] = (triple >>> 8) & 0xFF;
      if (outPos < outLen) out[outPos++] = triple & 0xFF;
    }
    return out;
  }

  // --- Row helpers ---

  function children(row) {
    assertUint8Array(row, 'row');
    if (row.length < 8) {
      throw makeError('bad-row', 'This archive row is too short to read its child table.');
    }
    const count = readU32LE(row, 4);
    const tableEnd = 8 + 8 * count;
    if (tableEnd > row.length) {
      throw makeError('bad-row', `This archive row is truncated (${count} children listed, ${row.length} bytes present).`);
    }
    const out = new Array(count);
    for (let k = 0; k < count; k++) {
      const off = 8 + 8 * k;
      out[k] = {
        start: readU32LE(row, off),
        size: readU32LE(row, off + 4),
      };
    }
    return out;
  }

  function clipChildIndex(row) {
    const kids = children(row);
    if (kids.length === 0) {
      throw makeError('bad-row', 'This model row has no parts.');
    }
    let best = 0;
    for (let k = 1; k < kids.length; k++) {
      if (kids[k].size > kids[best].size) best = k;
    }
    return best;
  }

  // The patch counts a dancer's pictures from the code block (DBI_) of the picture row: 1 is the part right after it.
  // Player 1's row has one more part in front of that block than player 2's.
  function pictureBase(row) {
    const k = children(row).findIndex((kid) => kid.start + 4 <= row.length && matchesAscii(row, kid.start, 'DBI_'));
    if (k < 0) throw makeError('bad-row', 'This picture row has no code block.');
    return k;
  }

  // The dancer's name in a match is drawn from one of these pictures. A name changed in the row goes into the added
  // costume's own copy too, except where that costume has pixels of its own. The picture's pixels end the file.
  function carryPictureEdits(pictures, oldRow, newRow) {
    const kids = children(oldRow), base = pictureBase(oldRow);
    return new Map(Array.from(pictures, ([k, raw]) => {
      const out = new Uint8Array(raw), kid = kids[base + k];
      const [w, h] = timInfo(raw).shape.at(-1);
      const pixels = kid ? 2 * w * h : 0;
      for (let i = 1; i <= pixels; i++) {
        const at = kid.start + kid.size - i;
        if (oldRow[at] !== newRow[at] && out[out.length - i] === oldRow[at]) out[out.length - i] = newRow[at];
      }
      return [k, out];
    }));
  }

  // Writes a 4-bit match-name strip into one picture of an added costume.
  // The picture's pixels end the TIM file, so its pixel start is found from its shape rather than entry.at.offset.
  function writeMatchName(opts) {
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('writeMatchName expects an options object.');
    }
    const { pictures, row, entry, indices } = opts;
    if (!(pictures instanceof Map)) {
      throw new TypeError('pictures must be a Map.');
    }
    assertUint8Array(row, 'row');
    if (!entry || typeof entry !== 'object' || !entry.at || !Array.isArray(entry.at.path) || !Number.isInteger(entry.at.path[0])) {
      throw makeError('bad-name-entry', 'This picture list entry does not point to a costume picture.');
    }
    if (entry.bpp !== 4) {
      throw makeError('bad-name-picture', 'The name in a match must be a 4-bit picture.');
    }
    const { x, y, width, height, stride } = entry;
    if (
      !Number.isInteger(x) || x < 0 ||
      !Number.isInteger(y) || y < 0 ||
      !Number.isInteger(width) || width <= 0 ||
      !Number.isInteger(height) || height <= 0 ||
      !Number.isInteger(stride) || stride <= 0
    ) {
      throw makeError('bad-name-entry', 'This name picture entry has an invalid size or position.');
    }
    assertUint8Array(indices, 'indices');
    if (indices.length !== width * height) {
      throw makeError('bad-name-pixels', 'The name picture does not match the size the game expects.');
    }
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] > 15) {
        throw makeError('bad-name-pixels', 'A name in a match can use at most 16 colours.');
      }
    }

    const key = entry.at.path[0] - pictureBase(row);
    // An added costume holds only its changed pictures. Without this one it starts from the dancer's own.
    const kid = children(row)[entry.at.path[0]];
    if (!pictures.has(key) && (!kid || key < 1)) {
      throw makeError('no-name-picture', 'This costume does not include the picture that holds the name in a match.');
    }
    const raw = pictures.has(key) ? pictures.get(key) : row.slice(kid.start, kid.start + kid.size);
    assertUint8Array(raw, `pictures[${key}]`);
    const info = timInfo(raw);
    const mode = info.shape[0];
    if ((mode & 3) !== 0) {
      throw makeError('bad-name-picture', 'The picture that holds the name in a match must be 4-bit.');
    }
    const [w, h] = info.shape[info.shape.length - 1];
    const lineBytes = 2 * w;
    if (lineBytes !== stride) {
      throw makeError('bad-name-picture', 'The costume picture line width does not match the name strip.');
    }
    const pixelBytes = lineBytes * h;
    if (pixelBytes > raw.length) {
      throw makeError('bad-picture', 'This TIM picture is truncated.');
    }
    const sheetWidth = lineBytes * 2;
    if (x + width > sheetWidth || y + height > h) {
      throw makeError('bad-name-picture', 'The name strip does not fit inside this costume picture.');
    }

    const pixelStart = raw.length - pixelBytes;
    const out = new Uint8Array(raw);
    for (let dy = 0; dy < height; dy++) {
      const rowStart = pixelStart + (y + dy) * stride;
      for (let dx = 0; dx < width; dx++) {
        const px = x + dx;
        const byteOff = rowStart + (px >> 1);
        const val = indices[dy * width + dx] & 0x0F;
        if ((px & 1) === 0) {
          out[byteOff] = (out[byteOff] & 0xF0) | val;
        } else {
          out[byteOff] = (out[byteOff] & 0x0F) | (val << 4);
        }
      }
    }

    const next = new Map(pictures);
    next.set(key, out);
    return next;
  }

  function checkTight(row, what) {
    const kids = children(row);
    let at = 8 + 8 * kids.length;
    for (let k = 0; k < kids.length; k++) {
      const kid = kids[k];
      if (kid.start !== at) {
        throw makeError(
          'row-not-tight',
          `The base ${what} row is not tightly packed (child ${k} starts at 0x${kid.start.toString(16)}, expected 0x${at.toString(16)}).`
        );
      }
      at += align4(kid.size);
    }
    return at;
  }

  function layout(row, parts) {
    if (!(parts instanceof Map)) {
      throw new TypeError('parts must be a Map.');
    }
    const kids = children(row);
    let growth = 0;
    let room = 0;
    for (let k = 0; k < kids.length; k++) {
      if (parts.has(k)) {
        const part = parts.get(k);
        assertUint8Array(part, `parts[${k}]`);
        growth += align4(part.length) - align4(kids[k].size);
        if (growth > room) room = growth;
      }
    }
    return { growth, room };
  }

  // --- ADP1 packing & unpacking ---

  function packFile(parts) {
    if (!(parts instanceof Map)) {
      throw new TypeError('parts must be a Map.');
    }
    const bpe = resolveBpeCodec();
    const keys = Array.from(parts.keys()).sort((a, b) => a - b);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!Number.isInteger(k) || k < 0) {
        throw new RangeError(`Part child number must be a non-negative integer (got ${k}).`);
      }
      assertUint8Array(parts.get(k), `parts[${k}]`);
    }

    const count = keys.length;
    const headerEnd = 16 + 16 * count;
    const entries = new Array(count);
    let bodyLen = 0;

    for (let i = 0; i < count; i++) {
      const k = keys[i];
      const raw = parts.get(k);
      const packed = bpe.encode(raw);
      const unpacked = bpe.decode(packed);
      if (!bytesEqual(unpacked, raw)) {
        throw makeError('pack-verify', `Part ${k} did not unpack back to its original bytes.`);
      }
      const paddedLen = align4(packed.length);
      entries[i] = {
        child: k,
        unpackedSize: raw.length,
        offset: headerEnd + bodyLen,
        packed,
      };
      bodyLen += paddedLen;
    }

    const used = headerEnd + bodyLen;
    const total = sectorCount(used) * SECTOR_SIZE;
    const out = new Uint8Array(total);
    out[0] = 0x41; // 'A'
    out[1] = 0x44; // 'D'
    out[2] = 0x50; // 'P'
    out[3] = 0x31; // '1'
    writeU32LE(out, 4, count);
    writeU32LE(out, 8, used);
    writeU32LE(out, 12, 0);

    for (let i = 0; i < count; i++) {
      const e = entries[i];
      const entryOff = 16 + 16 * i;
      writeU32LE(out, entryOff, e.child);
      writeU32LE(out, entryOff + 4, e.unpackedSize);
      writeU32LE(out, entryOff + 8, e.offset);
      writeU32LE(out, entryOff + 12, e.packed.length);
      out.set(e.packed, e.offset);
    }

    return out;
  }

  function unpackFile(bytes) {
    assertUint8Array(bytes, 'bytes');
    if (bytes.length < 16) {
      throw makeError('bad-packed-file', 'Packed file is too short to contain an ADP1 header.');
    }
    if (!matchesAscii(bytes, 0, 'ADP1')) {
      throw makeError('bad-packed-file', 'Packed file does not start with ADP1.');
    }
    const count = readU32LE(bytes, 4);
    const used = readU32LE(bytes, 8);
    const headerEnd = 16 + 16 * count;
    if (used > bytes.length || headerEnd > used) {
      throw makeError('bad-packed-file', 'Packed file header sizes extend past the end of the file.');
    }

    const bpe = resolveBpeCodec();
    const out = new Map();
    for (let i = 0; i < count; i++) {
      const entryOff = 16 + 16 * i;
      const child = readU32LE(bytes, entryOff);
      const unpackedSize = readU32LE(bytes, entryOff + 4);
      const offset = readU32LE(bytes, entryOff + 8);
      const packedSize = readU32LE(bytes, entryOff + 12);
      if (offset < headerEnd || offset + packedSize > used) {
        throw makeError('bad-packed-file', `Packed part ${child} extends outside the file bounds.`);
      }
      if (out.has(child)) {
        throw makeError('bad-packed-file', `Packed file lists child ${child} more than once.`);
      }
      const decoded = bpe.decode(bytes.subarray(offset, offset + packedSize));
      if (decoded.length !== unpackedSize) {
        throw makeError(
          'bad-packed-file',
          `Packed part ${child} unpacked to ${fmt(decoded.length)} bytes instead of ${fmt(unpackedSize)}.`
        );
      }
      out.set(child, decoded);
    }
    return out;
  }

  // --- Pictures (TIM) ---

  function timInfo(raw) {
    assertUint8Array(raw, 'tim');
    if (raw.length < 8) {
      throw makeError('bad-picture', 'This picture is too short to be a TIM image.');
    }
    const magic = readU32LE(raw, 0);
    const mode = readU32LE(raw, 4);
    if (magic !== 0x10) {
      throw makeError('bad-picture', 'This picture is not a TIM image.');
    }
    const blocks = (mode & 8) !== 0 ? 2 : 1;
    let at = 8;
    const shape = [mode];
    for (let i = 0; i < blocks; i++) {
      if (at + 12 > raw.length) {
        throw makeError('bad-picture', 'This TIM picture is truncated.');
      }
      const size = readU32LE(raw, at);
      if (size < 12 || at + size > raw.length) {
        throw makeError('bad-picture', 'This TIM picture has a truncated block.');
      }
      const w = readU16LE(raw, at + 8);
      const h = readU16LE(raw, at + 10);
      shape.push([w, h]);
      at += size;
    }
    return { shape, totalBytes: at };
  }

  function pictureShape(tim) {
    return timInfo(tim).shape;
  }

  function shapesEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    if (a[0] !== b[0]) return false;
    for (let i = 1; i < a.length; i++) {
      if (!Array.isArray(a[i]) || !Array.isArray(b[i]) || a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) {
        return false;
      }
    }
    return true;
  }

  function isUint16Array(value) {
    return value instanceof Uint16Array || Object.prototype.toString.call(value) === '[object Uint16Array]';
  }

  function menuPictureTim(template, picture, indices, palettes) {
    if (!(template instanceof Uint8Array)) {
      throw makeError('bad-picture', 'The picture template must be a Uint8Array.');
    }
    const info = timInfo(template);
    const out = template.slice(0, info.totalBytes);
    if (!picture || typeof picture !== 'object' || !picture.at || !Number.isInteger(picture.at.offset) || picture.at.offset < 0) {
      throw makeError('bad-picture', 'This picture list entry has an invalid pixel offset.');
    }
    const { bpp, width, height, stride } = picture;
    if (bpp !== 4 && bpp !== 8) {
      throw makeError('bad-picture', 'This picture must be 4-bit or 8-bit.');
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0 || !Number.isInteger(stride) || stride <= 0) {
      throw makeError('bad-picture', 'This picture entry has an invalid size.');
    }
    const lineBytes = bpp === 4 ? Math.ceil(width / 2) : width;
    if (stride < lineBytes) {
      throw makeError('bad-picture', 'This picture entry stride is smaller than its width.');
    }
    const pixOff = picture.at.offset;
    const pixEnd = pixOff + (height - 1) * stride + lineBytes;
    if (pixEnd > out.length) {
      throw makeError('bad-picture', 'This picture pixels area extends past the end of the TIM.');
    }
    if (!(indices instanceof Uint8Array) || indices.length !== width * height) {
      throw makeError('bad-picture', 'The pixel indices do not match the picture size.');
    }
    if (bpp === 4) {
      for (let i = 0; i < indices.length; i++) {
        if (indices[i] > 15) {
          throw makeError('bad-picture', 'A 4-bit picture can use at most 16 colours.');
        }
      }
      for (let y = 0; y < height; y++) {
        const dst = pixOff + y * stride;
        const src = y * width;
        for (let x = 0; x < width; x++) {
          const byteOff = dst + (x >> 1);
          const val = indices[src + x] & 0x0F;
          if ((x & 1) === 0) {
            out[byteOff] = (out[byteOff] & 0xF0) | val;
          } else {
            out[byteOff] = (out[byteOff] & 0x0F) | (val << 4);
          }
        }
      }
    } else {
      for (let y = 0; y < height; y++) {
        const dst = pixOff + y * stride;
        const src = y * width;
        for (let x = 0; x < width; x++) {
          out[dst + x] = indices[src + x];
        }
      }
    }
    if (palettes !== undefined && palettes !== null) {
      if (!Array.isArray(palettes) || !Array.isArray(picture.palettes) || palettes.length > picture.palettes.length) {
        throw makeError('bad-picture', 'The palettes do not match this picture entry.');
      }
      for (let i = 0; i < palettes.length; i++) {
        const pal = palettes[i];
        if (pal === undefined || pal === null) continue;
        if (!isUint16Array(pal)) {
          throw makeError('bad-picture', 'Each palette must be a Uint16Array.');
        }
        const spec = picture.palettes[i];
        if (!spec || !spec.at || !Number.isInteger(spec.at.offset) || spec.at.offset < 0) {
          throw makeError('bad-picture', 'This picture entry has an invalid palette offset.');
        }
        if (Number.isInteger(spec.colours) && pal.length !== spec.colours) {
          throw makeError('bad-picture', 'A palette does not match the expected colour count.');
        }
        if (spec.at.offset + pal.length * 2 > out.length) {
          throw makeError('bad-picture', 'A palette extends past the end of the TIM.');
        }
        for (let j = 0; j < pal.length; j++) {
          writeU16LE(out, spec.at.offset + j * 2, pal[j]);
        }
      }
    }
    return out;
  }

  function blankTim(template) {
    const info = timInfo(template);
    const out = template.slice(0, info.totalBytes);
    const blocks = (info.shape[0] & 8) !== 0 ? 2 : 1;
    let at = 8;
    for (let i = 0; i < blocks; i++) {
      const size = readU32LE(out, at);
      out.fill(0, at + 12, at + size);
      at += size;
    }
    return out;
  }

  function portraitTim(patch, indices, palette) {
    if (!patch || !patch.portraits || !Array.isArray(patch.portraits.shape)) {
      throw makeError('bad-patch', 'This version of the patch does not support Character Select pictures.');
    }
    const expected = [9, [256, 1], [76, 240]];
    if (!shapesEqual(expected, patch.portraits.shape)) {
      throw makeError('portrait-shape', 'The Character Select picture shape in this patch is not supported.');
    }
    if (!(indices instanceof Uint8Array) || indices.length !== 152 * 240) {
      throw makeError('bad-picture', 'The Character Select picture must be 152 x 240 pixels.');
    }
    if (!isUint16Array(palette) || palette.length !== 256) {
      throw makeError('bad-picture', 'The Character Select picture needs one palette of 256 colours.');
    }
    const out = new Uint8Array(37024);
    writeU32LE(out, 0, 0x10);
    writeU32LE(out, 4, 9);
    writeU32LE(out, 8, 524);
    writeU16LE(out, 12, 0);
    writeU16LE(out, 14, 0);
    writeU16LE(out, 16, 256);
    writeU16LE(out, 18, 1);
    for (let i = 0; i < 256; i++) {
      writeU16LE(out, 20 + i * 2, palette[i]);
    }
    writeU32LE(out, 532, 36492);
    writeU16LE(out, 536, 0);
    writeU16LE(out, 538, 0);
    writeU16LE(out, 540, 76);
    writeU16LE(out, 542, 240);
    out.set(indices, 544);
    return out;
  }

  function mirrorIndices(indices, width, height) {
    if (!(indices instanceof Uint8Array)) {
      throw makeError('bad-picture', 'Pixel indices must be a Uint8Array.');
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0 || indices.length !== width * height) {
      throw makeError('bad-picture', 'Pixel indices do not match the given width and height.');
    }
    const out = new Uint8Array(indices.length);
    for (let y = 0; y < height; y++) {
      const base = y * width;
      for (let x = 0; x < width; x++) {
        out[base + x] = indices[base + (width - 1 - x)];
      }
    }
    return out;
  }

  // --- Models ---

  function modelLoadOrder(body, count) {
    const link = (k, i) => readI32LE(body, 4 + 16 * k + 4 * i);
    const seen = new Uint8Array(count);
    const order = [];
    for (let root = count ? 0 : -1; root !== -1; root = link(root, 3)) {
      const stack = [root];
      while (stack.length) {
        const k = stack.pop();
        if (k === -1) continue;
        if (k < 0 || k >= count || seen[k]) {
          throw makeError('bad-model', 'The parts of this model are linked wrongly.');
        }
        seen[k] = 1;
        order.push(k);
        stack.push(link(k, 2), link(k, 1));
      }
    }
    if (order.length !== count) throw makeError('bad-model', 'The parts of this model are linked wrongly.');
    return order;
  }

  function parseModelNodes(body) {
    assertUint8Array(body, 'body');
    if (body.length < 4) {
      throw makeError('bad-model', 'This model file is too short to read.');
    }
    const count = readU32LE(body, 0);
    let pos = 4 + 16 * count;
    if (pos > body.length) {
      throw makeError('bad-model', 'This model file is truncated in its node table.');
    }

    // Nodes are stored in load order: a node, its sibling's subtree, then its child's.
    const nodes = new Array(count);
    for (const k of modelLoadOrder(body, count)) {
      if (pos + 4 > body.length) {
        throw makeError('bad-model', `This model file is truncated at node ${k}.`);
      }
      const links = [
        readI32LE(body, 4 + 16 * k),
        readI32LE(body, 4 + 16 * k + 4),
        readI32LE(body, 4 + 16 * k + 8),
        readI32LE(body, 4 + 16 * k + 12),
      ];
      const type = readU32LE(body, pos);
      if (type === 0) {
        nodes[k] = { type: 0, off: pos, links };
        pos += 4;
      } else if (type === 1) {
        const start = pos;
        if (start + 0x120 > body.length) {
          throw makeError('bad-model', `This model file is truncated in mesh header ${k}.`);
        }
        const vCount = readU32LE(body, start + 0x94);
        const groupCount = readU32LE(body, start + 0x9C) + readU32LE(body, start + 0xA0);
        const expCount = readU32LE(body, start + 0xA4);
        const impCount = readU32LE(body, start + 0xA8);
        let normalsEnd = start + 0x120 + vCount * 8;
        for (let g = 0; g < groupCount; g++) {
          if (normalsEnd + 8 > body.length) {
            throw makeError('bad-model', `This model file is truncated in mesh ${k}.`);
          }
          normalsEnd += 8 + readU32LE(body, normalsEnd + 4) * 8;
        }
        const primCounts = new Uint32Array(32);
        let primBytes = 0;
        for (let i = 0; i < PRIM_SIZES.length; i++) {
          const [kind, triWords, quadWords] = PRIM_SIZES[i];
          const tri = readI16LE(body, start + kind * 4);
          const quad = readI16LE(body, start + kind * 4 + 2);
          if (tri < 0 || quad < 0) {
            throw makeError('bad-model', `This model file has a negative polygon count in node ${k}.`);
          }
          primCounts[i * 2] = tri;
          primCounts[i * 2 + 1] = quad;
          primBytes += (tri * triWords + quad * quadWords) * 4;
        }
        const nextPos = normalsEnd + expCount * 4 + impCount * 4 + primBytes;
        if (nextPos > body.length) {
          throw makeError('bad-model', `This model file is truncated in mesh ${k}.`);
        }
        nodes[k] = { type: 1, off: start, links, primCounts };
        pos = nextPos;
      } else if (type === 2) {
        if (pos + 8 > body.length) {
          throw makeError('bad-model', `This model file is truncated at reference node ${k}.`);
        }
        const ref = readI32LE(body, pos + 4);
        nodes[k] = { type: 2, off: pos, links, ref };
        pos += 8;
      } else if (type === 3) {
        if (pos + 12 > body.length) {
          throw makeError('bad-model', `This model file is truncated at node ${k}.`);
        }
        nodes[k] = { type: 3, off: pos, links };
        pos += 12 + readU32LE(body, pos + 8) * 8;
      } else if (type === 4) {
        if (pos + 0x18 > body.length) {
          throw makeError('bad-model', `This model file is truncated at special mesh node ${k}.`);
        }
        const tri = readI16LE(body, pos + 0x14);
        const quad = readI16LE(body, pos + 0x16);
        if (tri < 0 || quad < 0) {
          throw makeError('bad-model', `This model file has a negative polygon count in special mesh node ${k}.`);
        }
        nodes[k] = { type: 4, off: pos, links, tri, quad };
        pos += 0x4C + 8 * (readU32LE(body, pos + 0x10) + tri + quad);
      } else {
        throw makeError('bad-model', `This model file has an unknown node type (${type}) at node ${k}.`);
      }
      pos += 40; // the node's rest transform
      if (pos > body.length) {
        throw makeError('bad-model', `This model file is truncated at node ${k}.`);
      }
    }
    return nodes;
  }

  function sameModelNodes(a, b) {
    if (a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) {
      const na = a[k];
      const nb = b[k];
      if (na.type !== nb.type) return false;
      if (na.type === 2 && na.ref !== nb.ref) return false;
      for (let i = 0; i < 4; i++) {
        if (na.links[i] !== nb.links[i]) return false;
      }
    }
    return true;
  }

  function computeModelMemory(nodes, propCopies, limits) {
    const props = propCopies ? Number(propCopies) : 0;
    const packetBytes = (limits && Array.isArray(limits.packet_bytes))
      ? limits.packet_bytes
      : DEFAULT_PACKET_BYTES;
    const nodeBytes = props
      ? ((limits && typeof limits.prop_node_bytes === 'number') ? limits.prop_node_bytes : DEFAULT_PROP_NODE_BYTES)
      : ((limits && typeof limits.node_bytes === 'number') ? limits.node_bytes : DEFAULT_NODE_BYTES);

    let total = 0;
    for (let k = 0; k < nodes.length; k++) {
      const node = nodes[k];
      if (node.type === 1 || node.type === 2) {
        let source = node;
        if (node.type === 2) {
          const target = k + node.ref;
          if (target < 0 || target >= nodes.length || !nodes[target].primCounts) {
            throw makeError('bad-model', `Node ${k} points to an invalid mesh reference (${target}).`);
          }
          source = nodes[target];
        }
        const counts = source.primCounts;
        for (let t = 0; t < 32; t++) {
          if (counts[t] > 0) {
            total += packetBytes[t] * counts[t];
          }
        }
      } else if (node.type === 4) {
        total += node.tri * 20 + node.quad * 24;
      }
    }
    return (nodes.length * nodeBytes + 2 * total) * (props || 1);
  }

  function modelMemory(body, propCopies, limits) {
    const nodes = parseModelNodes(body);
    return computeModelMemory(nodes, propCopies || 0, limits || null);
  }

  // --- Costume validation and packing ---

  function checkPicture(raw, expectedShape, childNum) {
    const info = timInfo(raw);
    const shape = info.shape;
    const expImg = expectedShape[expectedShape.length - 1];
    const gotImg = shape[shape.length - 1];

    if (info.totalBytes !== raw.length) {
      throw makeError(
        'bad-picture',
        `Picture ${childNum} has ${fmt(raw.length)} bytes, but its TIM header accounts for ${fmt(info.totalBytes)}.`
      );
    }
    if (shape[0] !== expectedShape[0] || gotImg[0] !== expImg[0] || gotImg[1] !== expImg[1]) {
      throw makeError(
        'picture-shape',
        `Picture ${childNum} must be ${expImg[0]}x${expImg[1]} with colour mode ${expectedShape[0]} (got ${gotImg[0]}x${gotImg[1]} with mode ${shape[0]}).`
      );
    }
    if (shape.length === 3) {
      const expPal = expectedShape[1];
      const gotPal = shape[1];
      if (gotPal[0] !== expPal[0] || gotPal[1] < 1 || gotPal[1] > 16) {
        throw makeError(
          'picture-palette',
          `Picture ${childNum} needs a palette ${expPal[0]} colours wide and 1 to 16 rows high (got ${gotPal[0]}x${gotPal[1]}).`
        );
      }
    }
  }

  async function makeCostume(opts) {
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('makeCostume expects an options object.');
    }
    const { patch, dancer, base, name, readRow } = opts;
    const pictures = opts.pictures instanceof Map ? opts.pictures : new Map();
    const models = opts.models instanceof Map ? opts.models : new Map();
    const versus = opts.versus instanceof Map ? opts.versus : new Map();
    const versusP2 = opts.versusP2 instanceof Map ? opts.versusP2 : new Map();
    const portrait = opts.portrait !== undefined && opts.portrait !== null ? opts.portrait : null;
    const dances = opts.dances !== undefined && opts.dances !== null ? opts.dances : null;

    if (!patch || !patch.limits || !Array.isArray(patch.limits.costumes)) {
      throw makeError('bad-patch', 'Patch limits data is missing.');
    }
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be an async function.');
    }

    if (!Number.isInteger(dancer) || dancer < 0 || dancer >= 18 || (base !== 0 && base !== 1)) {
      throw makeError('bad-dancer', 'Choose a dancer from 0 to 17 and a base costume of 0 or 1.');
    }
    const limitEntry = patch.limits.costumes.find(
      (c) => c.dancer === dancer && c.base === base
    );
    if (!limitEntry) {
      throw makeError('bad-dancer', `Dancer ${dancer} base costume ${base} is not in this patch.`);
    }

    if (typeof name !== 'string' || name.length < 1 || name.length > 15) {
      throw makeError('bad-name', 'Costume name must be 1 to 15 printable ASCII characters.');
    }
    for (let i = 0; i < name.length; i++) {
      const code = name.charCodeAt(i);
      if (code < 0x20 || code >= 0x7F) {
        throw makeError('bad-name', 'Costume name must use only printable ASCII characters.');
      }
    }

    // Validate pictures against patch limits.
    const picSpecByChild = new Map();
    for (const p of limitEntry.pictures) {
      picSpecByChild.set(p.child, p);
    }
    for (const [k, raw] of pictures.entries()) {
      const spec = picSpecByChild.get(k);
      if (!spec) {
        const valid = limitEntry.pictures.map((p) => p.child).join(', ');
        throw makeError(
          'bad-picture-child',
          `Picture ${k} does not belong to this dancer (valid pictures: ${valid}).`
        );
      }
      assertUint8Array(raw, `pictures[${k}]`);
      checkPicture(raw, spec.shape, k);
    }

    // Validate model child numbers and parse models.
    const modelSpecByChild = new Map();
    for (const m of limitEntry.models) {
      modelSpecByChild.set(m.child, m);
    }
    const parsedModels = new Map();

    for (const [k, body] of models.entries()) {
      if (!modelSpecByChild.has(k)) {
        const valid = limitEntry.models.map((m) => m.child).join(', ');
        throw makeError(
          'bad-model-child',
          `Model part ${k} cannot be replaced for this dancer (allowed parts: ${valid}).`
        );
      }
      assertUint8Array(body, `models[${k}]`);
      parsedModels.set(k, parseModelNodes(body));
    }

    // Read base rows (cached by row number for this call).
    const rowCache = new Map();
    async function loadRow(rowNumber) {
      if (rowCache.has(rowNumber)) return rowCache.get(rowNumber);
      const bytes = await readRow(rowNumber);
      assertUint8Array(bytes, `row ${rowNumber}`);
      rowCache.set(rowNumber, bytes);
      return bytes;
    }

    // Check every model has the same nodes as the base costume's own model row.
    if (parsedModels.size > 0) {
      const baseRow = await loadRow(limitEntry.rows.models[0]);
      const baseKids = children(baseRow);
      for (const [k, nodes] of parsedModels.entries()) {
        if (k >= baseKids.length) {
          throw makeError('bad-row', `The base model row does not have child ${k}.`);
        }
        const kid = baseKids[k];
        if (kid.start + kid.size > baseRow.length) {
          throw makeError('bad-row', `Child ${k} of the base model row extends past the end of the row.`);
        }
        const baseNodes = parseModelNodes(baseRow.subarray(kid.start, kid.start + kid.size));
        if (!sameModelNodes(nodes, baseNodes)) {
          throw makeError(
            'other-nodes',
            'This model has other bones than the costume it is based on. Use a model made from this costume.'
          );
        }
      }
    }

    // Pack picture and model ADP1 files.
    const pictureFile = packFile(pictures);
    const modelFile = packFile(models);

    const maxPackedSectors = typeof patch.limits.max_packed_sectors === 'number'
      ? patch.limits.max_packed_sectors
      : DEFAULT_MAX_PACKED_SECTORS;
    if (pictureFile.length > maxPackedSectors * SECTOR_SIZE) {
      throw makeError(
        'packed-too-big',
        `The packed pictures take ${fmt(sectorCount(pictureFile.length))} sectors, over the ${fmt(maxPackedSectors)}-sector limit.`
      );
    }
    if (modelFile.length > maxPackedSectors * SECTOR_SIZE) {
      throw makeError(
        'packed-too-big',
        `The packed models take ${fmt(sectorCount(modelFile.length))} sectors, over the ${fmt(maxPackedSectors)}-sector limit.`
      );
    }

    const modelRows = [
      ['match P1', limitEntry.rows.models[0]],
      ['match P2', limitEntry.rows.models[1]],
      ['ending', limitEntry.rows.ending],
    ];
    const loadingWindow = patch.limits.loading_window;
    let growth = null;
    let room = null;

    for (let i = 0; i < modelRows.length; i++) {
      const [what, rowNumber] = modelRows[i];
      const row = await loadRow(rowNumber);
      checkTight(row, what);
      const plan = layout(row, models);
      if (what !== 'ending') {
        if (room !== null && (plan.growth !== growth || plan.room !== room)) {
          throw makeError(
            'row-mismatch',
            `The base ${what} row lays out its models differently from player 1.`
          );
        }
        growth = plan.growth;
        room = plan.room;
      }
      const load = room + align4(row.length) + modelFile.length;
      if (load > loadingWindow) {
        throw makeError(
          'model-load-window',
          `Loading the ${what} model needs ${fmt(load)} bytes, which is ${fmt(load - loadingWindow)} over the ${fmt(loadingWindow)}-byte limit.`
        );
      }
    }

    // Run-time memory check.
    let memoryChange = growth;
    for (const [k, nodes] of parsedModels.entries()) {
      const spec = modelSpecByChild.get(k);
      const newMem = computeModelMemory(nodes, spec.prop_copies, patch.limits);
      memoryChange += newMem - spec.memory;
    }

    const freeBytes = limitEntry.free_bytes;
    if (memoryChange > freeBytes) {
      throw makeError(
        'model-memory',
        `This model needs ${fmt(memoryChange - freeBytes)} more bytes than this dancer has free (${fmt(freeBytes)}).`
      );
    }

    // Picture loading window check.
    const overlay = await loadRow(limitEntry.rows.pictures[0]);
    let unpackedPicturesBytes = 0;
    for (const raw of pictures.values()) {
      unpackedPicturesBytes += align4(raw.length);
    }
    const dancerWindow = patch.limits.dancer_window;
    const picLoad = align4(overlay.length) + pictureFile.length + unpackedPicturesBytes;
    if (picLoad > dancerWindow) {
      throw makeError(
        'picture-load-window',
        `Loading the pictures needs ${fmt(picLoad)} bytes, which is ${fmt(picLoad - dancerWindow)} over the ${fmt(dancerWindow)}-byte limit.`
      );
    }

    // Own dances: full raw model row(s) with the clip child replaced, zero-padded to 2048 bytes each.
    let rowFile = new Uint8Array(0);
    if (dances !== null) {
      if (!patch.dances || typeof patch.dances.room_flag !== 'number' || !Array.isArray(patch.dances.two_rows)) {
        throw makeError('bad-patch', 'This version of the patch does not support own dances.');
      }
      assertUint8Array(dances, 'dances');
      const p1Row = await loadRow(limitEntry.rows.models[0]);
      const clips = clipChildIndex(p1Row);
      const clipKid = children(p1Row)[clips];
      if (clipKid.start + clipKid.size > p1Row.length) {
        throw makeError('bad-row', `Child ${clips} of the base model row extends past the end of the row.`);
      }
      if (dances.length !== clipKid.size) {
        throw makeError(
          'dances-size',
          `The dance clips have ${fmt(dances.length)} bytes, but the original has ${fmt(clipKid.size)}.`
        );
      }
      const sideRows = patch.dances.two_rows.includes(dancer)
        ? [p1Row, await loadRow(limitEntry.rows.models[1])]
        : [p1Row];
      const paddedRows = [];
      let totalRowBytes = 0;
      for (let i = 0; i < sideRows.length; i++) {
        const sideRow = sideRows[i];
        if (clipKid.start + clipKid.size > sideRow.length) {
          throw makeError('bad-row', `Child ${clips} of the base model row extends past the end of the row.`);
        }
        const paddedLen = sectorCount(sideRow.length) * SECTOR_SIZE;
        const copy = new Uint8Array(paddedLen);
        copy.set(sideRow, 0);
        copy.set(dances, clipKid.start);
        paddedRows.push(copy);
        totalRowBytes += paddedLen;
      }
      rowFile = new Uint8Array(totalRowBytes);
      let rowPos = 0;
      for (let i = 0; i < paddedRows.length; i++) {
        rowFile.set(paddedRows[i], rowPos);
        rowPos += paddedRows[i].length;
      }
    }

    // VERSUS screen pictures.
    let versusFile = new Uint8Array(0);
    let versusStep = 0;
    if (versus.size > 0 || versusP2.size > 0) {
      if (!patch.versus || !Array.isArray(patch.versus.dancers) || !Array.isArray(patch.versus.first_child) || patch.versus.first_child.length < 2) {
        throw makeError('bad-patch', 'This version of the patch does not support VERSUS pictures.');
      }
      const vsDancer = patch.versus.dancers.find((d) => d && d.dancer === dancer);
      if (!vsDancer || !Array.isArray(vsDancer.rows) || vsDancer.rows.length < 2 || !Array.isArray(vsDancer.parts)) {
        throw makeError('bad-patch', `Dancer ${dancer} has no VERSUS picture data in this patch.`);
      }
      const ownP2 = Array.isArray(patch.versus.own_p2) && patch.versus.own_p2.includes(dancer);
      if (ownP2 && versus.has(0) && !versusP2.has(0)) {
        throw makeError(
          'versus-p2',
          'This dancer needs its own VERSUS picture for player 2, because the game does not mirror it.'
        );
      }
      const second = new Map(versus);
      for (const [k, raw] of versusP2.entries()) {
        second.set(k, raw);
      }
      const vsPartByNum = new Map();
      for (const p of vsDancer.parts) {
        vsPartByNum.set(p.part, p);
      }
      const files = [];
      for (let side = 0; side < 2; side++) {
        const parts = side === 0 ? versus : second;
        const vsRow = await loadRow(vsDancer.rows[side]);
        const firstChild = patch.versus.first_child[side];
        const maxParts = children(vsRow).length - firstChild;
        let unpackedVsBytes = 0;
        for (const [k, raw] of parts.entries()) {
          if (!Number.isInteger(k) || k < 0 || !vsPartByNum.has(k) || k >= maxParts) {
            throw makeError('bad-versus-part', `VERSUS part ${k} does not belong to this dancer.`);
          }
          assertUint8Array(raw, `versus[${k}]`);
          const info = timInfo(raw);
          if (info.totalBytes !== raw.length || !shapesEqual(info.shape, vsPartByNum.get(k).shape)) {
            throw makeError(
              'versus-shape',
              `VERSUS part ${k} does not match the size, colour depth or palette the game expects.`
            );
          }
          unpackedVsBytes += align4(raw.length);
        }
        const packed = packFile(parts);
        const vsLoad = align4(vsRow.length) + packed.length + unpackedVsBytes;
        if (vsLoad > dancerWindow) {
          throw makeError(
            'versus-load-window',
            `Loading the VERSUS pictures needs ${fmt(vsLoad)} bytes, which is ${fmt(vsLoad - dancerWindow)} over the ${fmt(dancerWindow)}-byte limit.`
          );
        }
        files.push(packed);
      }
      if (bytesEqual(files[0], files[1])) {
        versusFile = files[0];
        versusStep = 0;
      } else {
        const size = Math.max(files[0].length, files[1].length);
        versusFile = new Uint8Array(size * 2);
        versusFile.set(files[0], 0);
        versusFile.set(files[1], size);
        versusStep = size / SECTOR_SIZE;
      }
      if (versusFile.length > maxPackedSectors * SECTOR_SIZE) {
        throw makeError(
          'packed-too-big',
          `The packed VERSUS pictures take ${fmt(sectorCount(versusFile.length))} sectors, over the ${fmt(maxPackedSectors)}-sector limit.`
        );
      }
    }

    // Character Select portrait.
    if (portrait !== null) {
      if (!patch.portraits || !Array.isArray(patch.portraits.shape)) {
        throw makeError('bad-patch', 'This version of the patch does not support Character Select pictures.');
      }
      assertUint8Array(portrait, 'portrait');
      const info = timInfo(portrait);
      if (info.totalBytes !== portrait.length || !shapesEqual(info.shape, patch.portraits.shape)) {
        throw makeError(
          'portrait-shape',
          'The Character Select picture must be 152 x 240 pixels with one palette of 256 colours.'
        );
      }
    }

    return {
      dancer,
      base,
      name,
      pictureFile,
      modelFile,
      rowFile,
      versusFile,
      versusStep,
      portrait: portrait ? new Uint8Array(portrait) : null,
      room,
      memoryChange,
      freeBytes,
    };
  }

  // --- Placing writes & reading the table ---

  // The game's menu font has other signs in the places of small letters, so names are written in capitals.
  const menuChar = (name, i) => name.charAt(i).toUpperCase().charCodeAt(0) & 0x7F;

  function packEntry(costume, pictureSector, modelSector, versusSector = 0, art = 0, roomFlag = 0) {
    const entry = new Uint8Array(32);
    const picSectors = sectorCount(costume.pictureFile.length);
    const modSectors = sectorCount(costume.modelFile.length);
    const versusLen = costume.versusFile ? costume.versusFile.length : 0;
    const versusStep = costume.versusStep || 0;
    const versusSectors = versusStep || sectorCount(versusLen);
    if (picSectors > 255 || modSectors > 255 || versusSectors > 255 || versusStep > 255) {
      throw makeError('packed-too-big', 'A packed costume file exceeds 255 sectors.');
    }
    entry[0] = 1; // kind = costume
    entry[1] = costume.dancer & 0xFF;
    entry[2] = costume.base & 0xFF;
    entry[3] = picSectors & 0xFF;
    entry[4] = modSectors & 0xFF;
    entry[5] = art & 0xFF;
    writeU16LE(entry, 6, pictureSector);
    writeU16LE(entry, 8, modelSector);
    const hasOwnDances = !!(costume.rowFile && costume.rowFile.length > 0);
    writeU16LE(entry, 10, Math.floor(costume.room / 4) | (hasOwnDances ? roomFlag : 0));
    writeU16LE(entry, 12, versusSector);
    entry[14] = versusSectors & 0xFF;
    entry[15] = versusStep & 0xFF;
    for (let i = 0; i < costume.name.length && i < 15; i++) {
      entry[16 + i] = menuChar(costume.name, i);
    }
    return entry;
  }

  // A song for 2-player VERSUS: one of the XA tracks the original never plays, its length and its encoded chart.
  function makeSong(opts) {
    const { patch, track, name, seconds, chart } = opts || {};
    const rules = patch && patch.songs;
    if (!rules || !Array.isArray(rules.tracks)) {
      throw makeError('no-songs', 'This version of the patch cannot add songs.');
    }
    if (!rules.tracks.includes(track)) {
      throw makeError('bad-track', `Track ${track} cannot hold an added song.`);
    }
    if (typeof name !== 'string' || !/^[\x20-\x7e]{1,15}$/.test(name) || !name.trim()) {
      throw makeError('bad-name', 'The song name must have 1 to 15 plain letters, digits or signs.');
    }
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > rules.max_seconds) {
      throw makeError('bad-length', `The song length must be 1 to ${rules.max_seconds} whole seconds.`);
    }
    assertUint8Array(chart, 'chart');
    const sections = (chart.length - 10) / 2;
    if (!Number.isInteger(sections) || sections < 1 || sections > rules.max_sections || readU16LE(chart, chart.length - 2) !== 0xFFFF) {
      throw makeError('bad-chart', `The chart must have 1 to ${rules.max_sections} sections.`);
    }
    for (let i = 0; i < sections; i++) {
      if (readU16LE(chart, 8 + 2 * i) === 0xFFFF) throw makeError('bad-chart', 'The chart ends before its last section.');
    }
    const first = readU16LE(chart, 0), frames = readU16LE(chart, 2), beats = readU16LE(chart, 4), intro = readU16LE(chart, 6);
    const maxBeats = Math.min(rules.max_beats, 416); // SongChart.MAX_BEATS: longer charts freeze the match near their end
    if (beats < 1 || beats > maxBeats || frames < 1 || intro >= beats) {
      throw makeError('bad-chart', `The chart must have 1 to ${maxBeats} beats, and more beats than its intro.`);
    }
    if (first + frames >= 0x8000 || first + frames > seconds * 60) {
      throw makeError('bad-chart', 'The chart ends after the song.');
    }
    return { track, name, seconds, chart: new Uint8Array(chart) };
  }

  function packSongEntry(song, chartAddress) {
    const entry = new Uint8Array(32);
    entry[0] = 2;
    entry[2] = song.track;
    writeU32LE(entry, 12, chartAddress);
    for (let i = 0; i < song.name.length; i++) entry[16 + i] = menuChar(song.name, i);
    return entry;
  }

  // A stage version for 2-player VERSUS: a whole stage row with the same size and directory as an original row.
  async function makeStage(opts) {
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('makeStage expects an options object.');
    }
    const { patch, stage, name, row, readRow } = opts;
    if (!patch || !Array.isArray(patch.stages)) {
      throw makeError('bad-patch', 'This version of the patch does not support added stages.');
    }
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be an async function.');
    }
    const stageSpec = Number.isInteger(stage)
      ? patch.stages.find((s) => s && s.stage === stage)
      : null;
    if (!stageSpec || !Array.isArray(stageSpec.rows) || stageSpec.rows.length === 0) {
      throw makeError('bad-stage', `Stage ${stage} cannot have an added version.`);
    }
    if (typeof name !== 'string' || !/^[\x20-\x7e]{1,15}$/.test(name) || !name.trim()) {
      throw makeError('bad-name', 'The stage name must have 1 to 15 plain letters, digits or signs.');
    }
    assertUint8Array(row, 'row');

    let matched = false;
    for (let i = 0; i < stageSpec.rows.length; i++) {
      const orig = await readRow(stageSpec.rows[i]);
      assertUint8Array(orig, `row ${stageSpec.rows[i]}`);
      const headerLen = 8 + 8 * children(orig).length;
      if (
        orig.length === row.length &&
        headerLen <= row.length &&
        bytesEqual(orig.subarray(0, headerLen), row.subarray(0, headerLen))
      ) {
        if (bytesEqual(orig, row)) {
          throw makeError('nothing-changed', 'This stage is identical to the original.');
        }
        matched = true;
      }
    }
    if (!matched) {
      throw makeError('stage-layout', 'This stage does not match the size or layout of the original stage.');
    }

    return { stage, name, row: new Uint8Array(row) };
  }

  function packStageEntry(stage, sector) {
    const entry = new Uint8Array(32);
    entry[0] = 3;
    entry[1] = stage.stage & 0xFF;
    writeU16LE(entry, 6, sector);
    for (let i = 0; i < stage.name.length && i < 15; i++) {
      entry[16 + i] = menuChar(stage.name, i);
    }
    return entry;
  }

  // The seconds an added song may play. The original has 1 there, so another value means another tool uses the track.
  function applySongLengths(patch, fileName, bytes, songs) {
    assertUint8Array(bytes, 'bytes');
    const out = new Uint8Array(bytes);
    if (!songs.length || normalizePath(patch.songs.lengths_file) !== normalizePath(fileName)) return out;
    for (const song of songs) {
      const at = patch.songs.lengths_at + 2 * song.track;
      if (at + 2 > out.length || readU16LE(out, at) !== patch.songs.old_length) {
        throw makeError('edit-conflict', `Another change already uses music track ${song.track}.`);
      }
      writeU16LE(out, at, song.seconds);
    }
    return out;
  }

  // The patch with the computer opponent for 2-player VERSUS: more edits, a larger module and so a smaller table.
  function withComputer(patch) {
    const c = patch && patch.computer_opponent;
    if (!c || !Array.isArray(c.edits) || typeof c.module_bytes !== 'string' || !Number.isInteger(c.table_offset) || !Number.isInteger(c.max_entries)) {
      throw makeError('no-computer', 'This version of the patch cannot add a computer opponent.');
    }
    return {
      ...patch,
      edits: patch.edits.concat(c.edits),
      module: { ...patch.module, bytes: c.module_bytes },
      table: { ...patch.table, offset: c.table_offset, max_entries: c.max_entries },
    };
  }

  function place(patch, costumes, songs = [], options = {}) {
    if (!patch || !patch.table || !patch.module || !patch.space) {
      throw makeError('bad-patch', 'Patch data is incomplete.');
    }
    if (!Array.isArray(costumes) || !Array.isArray(songs)) {
      throw new TypeError('costumes and songs must be arrays.');
    }
    const stages = options && options.stages !== undefined ? options.stages : [];
    if (!Array.isArray(stages)) {
      throw new TypeError('options.stages must be an array.');
    }
    const table = patch.table;
    if (songs.length && !patch.songs) {
      throw makeError('no-songs', 'This version of the patch cannot add songs.');
    }
    if (stages.length && !Array.isArray(patch.stages)) {
      throw makeError('bad-patch', 'This version of the patch does not support added stages.');
    }
    if (new Set(songs.map((s) => s.track)).size !== songs.length) {
      throw makeError('bad-track', 'Two added songs use the same music track.');
    }
    const totalEntries = costumes.length + songs.length + stages.length;
    if ((songs.length || stages.length) && totalEntries > table.max_entries) {
      throw makeError('too-many-entries', `This disc can hold at most ${fmt(table.max_entries)} added costumes, songs and stages together.`);
    }
    if (costumes.length > table.max_entries) {
      throw makeError(
        'too-many-costumes',
        `This disc can hold at most ${fmt(table.max_entries)} added costumes (got ${fmt(costumes.length)}).`
      );
    }

    const moduleImage = base64ToBytes(patch.module.bytes);
    const writes = [];
    for (let i = 0; i < patch.edits.length; i++) {
      const e = patch.edits[i];
      writes.push({
        file: e.file,
        offset: e.offset,
        bytes: hexToBytes(e.new),
      });
    }

    const spaceFile = patch.space.file;
    let sector = patch.space.first_free_sector;
    writeU16LE(moduleImage, table.offset + table.count_at, totalEntries);

    // The charts lie at the end of the table, the first one last. 12: the module's package header is not loaded.
    const entriesAt = table.offset + table.entries_at;
    const usedEnd = entriesAt + totalEntries * table.entry_size;
    let chartAt = entriesAt + table.max_entries * table.entry_size;
    for (let k = 0; k < songs.length; k++) {
      const song = songs[k];
      chartAt -= align4(song.chart.length);
      if (chartAt < usedEnd) {
        throw makeError('no-chart-room', 'The charts of the added songs do not fit. Remove an added song or costume.');
      }
      moduleImage.set(song.chart, chartAt);
      const address = parseInt(patch.module.address, 16) + chartAt - 12;
      moduleImage.set(packSongEntry(song, address), entriesAt + (costumes.length + k) * table.entry_size);
    }

    function claim(at, data) {
      const next = at + sectorCount(data.length);
      if (next > patch.space.sectors) {
        throw makeError(
          'no-space',
          `The added content needs ${fmt(next)} sectors, more than ${spaceFile} has (${fmt(patch.space.sectors)}).`
        );
      }
      writes.push({
        file: spaceFile,
        offset: at * SECTOR_SIZE,
        bytes: new Uint8Array(data),
      });
      return next;
    }

    const art = [];
    for (let k = 0; k < costumes.length; k++) {
      const c = costumes[k];
      const picSector = sector;
      const modSector = picSector + sectorCount(c.pictureFile.length);
      sector = modSector + sectorCount(c.modelFile.length);
      if (sector > patch.space.sectors) {
        throw makeError(
          'no-space',
          `The added content needs ${fmt(sector)} sectors, more than ${spaceFile} has (${fmt(patch.space.sectors)}).`
        );
      }
      writes.push({
        file: spaceFile,
        offset: picSector * SECTOR_SIZE,
        bytes: new Uint8Array(c.pictureFile),
      });
      writes.push({
        file: spaceFile,
        offset: modSector * SECTOR_SIZE,
        bytes: new Uint8Array(c.modelFile),
      });
      let roomFlag = 0;
      if (c.rowFile && c.rowFile.length > 0) {
        if (!patch.dances || typeof patch.dances.room_flag !== 'number') {
          throw makeError('bad-patch', 'This version of the patch does not support own dances.');
        }
        roomFlag = patch.dances.room_flag;
        sector = claim(sector, c.rowFile);
      }
      let versusSector = 0;
      if (c.versusFile && c.versusFile.length > 0) {
        versusSector = sector;
        sector = claim(sector, c.versusFile);
      }
      let artNum = 0;
      if (c.portrait !== undefined && c.portrait !== null) {
        art.push(c.portrait);
        artNum = art.length;
      }
      const entryOffset = table.offset + table.entries_at + k * table.entry_size;
      moduleImage.set(packEntry(c, picSector, modSector, versusSector, artNum, roomFlag), entryOffset);
    }

    if (art.length > 0) {
      if (!patch.portraits || typeof table.art_sector_at !== 'number' || typeof table.art_sectors_at !== 'number') {
        throw makeError('bad-patch', 'This version of the patch does not support Character Select pictures.');
      }
      const artParts = new Map();
      for (let i = 0; i < art.length; i++) {
        artParts.set(i, art[i]);
      }
      const artFile = packFile(artParts);
      const portraitRowBytes = (options && Number.isInteger(options.portraitRowBytes) && options.portraitRowBytes >= 0)
        ? options.portraitRowBytes
        : patch.portraits.row_bytes;
      const room = portraitRowBytes - 2 * patch.portraits.room_bytes;
      if (artFile.length > room) {
        throw makeError(
          'no-portrait-room',
          `The Character Select pictures of the new costumes do not fit (${fmt(artFile.length)} bytes, ${fmt(room)} available). Remove one of them.`
        );
      }
      writeU16LE(moduleImage, table.offset + table.art_sector_at, sector);
      writeU16LE(moduleImage, table.offset + table.art_sectors_at, sectorCount(artFile.length));
      sector = claim(sector, artFile);
    }

    for (let k = 0; k < stages.length; k++) {
      const stage = stages[k];
      const entryOffset = entriesAt + (costumes.length + songs.length + k) * table.entry_size;
      moduleImage.set(packStageEntry(stage, sector), entryOffset);
      sector = claim(sector, stage.row);
    }

    writes.push({
      file: patch.module.file,
      offset: patch.module.offset,
      bytes: moduleImage,
    });
    return writes;
  }

  function readTable(moduleBytes, patch) {
    assertUint8Array(moduleBytes, 'moduleBytes');
    if (!patch || !patch.table) {
      throw makeError('bad-patch', 'Patch table descriptor is missing.');
    }
    const table = patch.table;
    const base = table.offset;
    const entriesAt = table.entries_at;
    const entrySize = table.entry_size;
    if (base + entriesAt > moduleBytes.length) {
      throw makeError('bad-table', 'Module bytes are too short to contain the table header.');
    }
    const magic = table.magic || 'ADT1';
    if (!matchesAscii(moduleBytes, base, magic)) {
      throw makeError('bad-table', `Table header does not start with ${magic}.`);
    }
    const count = readU16LE(moduleBytes, base + table.count_at);
    const maxEntries = readU16LE(moduleBytes, base + 10);
    if (count > maxEntries || base + entriesAt + count * entrySize > moduleBytes.length) {
      throw makeError('bad-table', `Table entry count (${count}) exceeds available space.`);
    }

    const roomFlag = (patch.dances && typeof patch.dances.room_flag === 'number')
      ? patch.dances.room_flag
      : 0x8000;

    const entries = new Array(count);
    for (let k = 0; k < count; k++) {
      const off = base + entriesAt + k * entrySize;
      let name = '';
      for (let i = 0; i < 16; i++) {
        const ch = moduleBytes[off + 16 + i];
        if (ch === 0) break;
        name += String.fromCharCode(ch);
      }
      const kind = moduleBytes[off];
      if (kind === 2) {
        entries[k] = { kind: 2, track: moduleBytes[off + 2], chartAddress: readU32LE(moduleBytes, off + 12), name };
      } else if (kind === 3) {
        entries[k] = { kind: 3, stage: moduleBytes[off + 1], sector: readU16LE(moduleBytes, off + 6), name };
      } else {
        const rawRoom = readU16LE(moduleBytes, off + 10);
        const ownDances = (rawRoom & roomFlag) !== 0;
        entries[k] = {
          kind,
          dancer: moduleBytes[off + 1],
          base: moduleBytes[off + 2],
          pictureSectors: moduleBytes[off + 3],
          modelSectors: moduleBytes[off + 4],
          portrait: moduleBytes[off + 5],
          pictureSector: readU16LE(moduleBytes, off + 6),
          modelSector: readU16LE(moduleBytes, off + 8),
          room: (rawRoom & ~roomFlag) * 4,
          ownDances,
          versusSector: readU16LE(moduleBytes, off + 12),
          versusSectors: moduleBytes[off + 14],
          versusStep: moduleBytes[off + 15],
          name,
        };
      }
    }
    return entries;
  }

  function diffRowChildren(baseRow, newRow, first = 0) {
    assertUint8Array(baseRow, 'baseRow');
    assertUint8Array(newRow, 'newRow');
    const baseKids = children(baseRow);
    const newKids = children(newRow);
    if (baseKids.length !== newKids.length) {
      throw makeError('row-mismatch', 'The changed row does not have the same number of parts as the original.');
    }
    const diffs = new Map();
    for (let k = 0; k < baseKids.length; k++) {
      const bk = baseKids[k];
      const nk = newKids[k];
      if (bk.start + bk.size > baseRow.length || nk.start + nk.size > newRow.length) {
        throw makeError('bad-row', `Child ${k} extends past the end of the row.`);
      }
      const bSlice = baseRow.subarray(bk.start, bk.start + bk.size);
      const nSlice = newRow.subarray(nk.start, nk.start + nk.size);
      if (!bytesEqual(bSlice, nSlice)) {
        diffs.set(k - first, newRow.slice(nk.start, nk.start + nk.size));
      }
    }
    return diffs;
  }

  async function costumeFromRows(opts) {
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('costumeFromRows expects an options object.');
    }
    const { patch, modelRows, textureRows, readRow, changed } = opts;
    if (!patch || !patch.limits || !Array.isArray(patch.limits.costumes)) {
      throw makeError('bad-patch', 'Patch limits data is missing.');
    }
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be an async function.');
    }
    if (!(changed instanceof Map)) {
      throw new TypeError('changed must be a Map.');
    }

    const limitEntry = (
      Array.isArray(modelRows) && modelRows.length === 2 &&
      Array.isArray(textureRows) && textureRows.length === 2
    )
      ? patch.limits.costumes.find(
          (c) => c.rows &&
            Array.isArray(c.rows.models) && c.rows.models.length === 2 &&
            c.rows.models[0] === modelRows[0] && c.rows.models[1] === modelRows[1] &&
            Array.isArray(c.rows.pictures) && c.rows.pictures.length === 2 &&
            c.rows.pictures[0] === textureRows[0] && c.rows.pictures[1] === textureRows[1]
        )
      : null;

    if (!limitEntry) {
      throw makeError('bad-dancer', 'New costumes cannot be made from this costume.');
    }

    const [p1ModelRow, p2ModelRow] = limitEntry.rows.models;
    const [p1PicRow, p2PicRow] = limitEntry.rows.pictures;

    const p1BaseModelRow = changed.has(p1ModelRow) ? await readRow(p1ModelRow) : null;
    const p1ModelDiffs = p1BaseModelRow
      ? diffRowChildren(p1BaseModelRow, changed.get(p1ModelRow))
      : null;
    const p2ModelDiffs = (p2ModelRow !== p1ModelRow && changed.has(p2ModelRow))
      ? diffRowChildren(await readRow(p2ModelRow), changed.get(p2ModelRow))
      : null;

    if (p2ModelDiffs !== null) {
      const p1Diffs = p1ModelDiffs || new Map();
      if (p2ModelDiffs.size !== p1Diffs.size) {
        throw makeError('row-mismatch', 'Player 2 model changes do not match player 1.');
      }
      for (const [k, p1Bytes] of p1Diffs.entries()) {
        if (!p2ModelDiffs.has(k) || !bytesEqual(p2ModelDiffs.get(k), p1Bytes)) {
          throw makeError('row-mismatch', 'Player 2 model changes do not match player 1.');
        }
      }
    }

    const diffPictures = (baseRow, newRow) => diffRowChildren(baseRow, newRow, pictureBase(baseRow));
    const p1PicDiffs = changed.has(p1PicRow)
      ? diffPictures(await readRow(p1PicRow), changed.get(p1PicRow))
      : null;
    const p2PicDiffs = (p2PicRow !== p1PicRow && changed.has(p2PicRow))
      ? diffPictures(await readRow(p2PicRow), changed.get(p2PicRow))
      : null;

    if (p2PicDiffs !== null && p2PicDiffs.size > 0 && (!p1PicDiffs || p1PicDiffs.size === 0)) {
      throw makeError('row-mismatch', 'Only player 2 pictures changed; player 1 pictures must also be included.');
    }

    const allowedModels = new Set(limitEntry.models.map((m) => m.child));
    const allowedPictures = new Set(limitEntry.pictures.map((p) => p.child));
    const models = new Map();
    const pictures = new Map();
    let dances = null;
    let animationsLeftOut = false;

    if (p1ModelDiffs) {
      const clipChild = clipChildIndex(p1BaseModelRow);
      const clipOrigSize = children(p1BaseModelRow)[clipChild].size;
      for (const [k, bytes] of p1ModelDiffs.entries()) {
        if (allowedModels.has(k)) {
          models.set(k, bytes);
        } else if (k === clipChild) {
          if (patch.dances && bytes.length === clipOrigSize) {
            dances = bytes;
          } else {
            animationsLeftOut = true;
          }
        } else {
          throw makeError('cannot-add', `Model part ${k} cannot be part of a new costume.`);
        }
      }
    }

    if (p1PicDiffs) {
      for (const [k, bytes] of p1PicDiffs.entries()) {
        if (allowedPictures.has(k)) {
          pictures.set(k, bytes);
        } else {
          throw makeError('cannot-add', `Picture part ${k} cannot be part of a new costume.`);
        }
      }
    }

    if (models.size === 0 && pictures.size === 0 && dances === null) {
      throw makeError('nothing-changed', 'Nothing changed that can be added as a new costume.');
    }

    return {
      dancer: limitEntry.dancer,
      base: limitEntry.base,
      pictures,
      models,
      dances,
      animationsLeftOut,
    };
  }

  // A replacement that outgrows its place is stored at the end of the archive, and the table then points there.
  // The old copy keeps its bytes, but the game no longer loads it: an edit there would do nothing.
  function inUsedArchivePart(archive, offset, length) {
    const count = readU32LE(archive, 4);
    const tableEnd = 8 + count * 8;
    if (tableEnd > archive.length) return false;
    let dataStart = Math.ceil(tableEnd / 2048) * 2048; // only the rest of the table's own sector is free space
    for (let at = 8; at < tableEnd; at += 8) {
      const rowStart = readU32LE(archive, at);
      if (rowStart === 0) continue;
      if (offset >= rowStart && offset + length <= rowStart + readU32LE(archive, at + 4)) return true;
      if (rowStart < dataStart) dataStart = rowStart;
    }
    return offset >= tableEnd && offset + length <= dataStart;
  }

  function applyEdits(patch, fileName, bytes) {
    if (!patch || !Array.isArray(patch.edits)) {
      throw makeError('bad-patch', 'Patch edits data is missing.');
    }
    assertUint8Array(bytes, 'bytes');
    const targetNorm = normalizePath(fileName);
    const out = new Uint8Array(bytes);
    const isArchive = bytes.length >= 8 && matchesAscii(bytes, 0, 'DF2_');

    for (let i = 0; i < patch.edits.length; i++) {
      const e = patch.edits[i];
      if (normalizePath(e.file) !== targetNorm) continue;
      const expectedOld = hexToBytes(e.old);
      const replacement = hexToBytes(e.new);
      if (isArchive && !inUsedArchivePart(bytes, e.offset, replacement.length)) {
        throw makeError(
          'edit-conflict',
          'One of your other changes moves a part of the game that added costumes also change. Remove that change and try again.'
        );
      }
      if (
        e.offset < 0 ||
        e.offset + expectedOld.length > out.length ||
        e.offset + replacement.length > out.length ||
        !bytesEqual(out.subarray(e.offset, e.offset + expectedOld.length), expectedOld)
      ) {
        throw makeError(
          'edit-conflict',
          `One of your other changes uses the same part of the game (${e.file}) as added costumes.`
        );
      }
      out.set(replacement, e.offset);
    }

    return out;
  }

  // --- Disc reading, checking, and sector patching ---

  function findDiscFile(image, fileName) {
    const norm = normalizePath(fileName);
    if (image && image._internal && image._internal.filesByPath instanceof Map) {
      return image._internal.filesByPath.get(norm) || null;
    }
    if (image && Array.isArray(image.files)) {
      return image.files.find((f) => normalizePath(f.path) === norm) || null;
    }
    return null;
  }

  async function readRawSource(source, startByte, endByte) {
    if (source instanceof Uint8Array) {
      return source.subarray(startByte, endByte);
    }
    const buf = await source.slice(startByte, endByte).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function readRawSectors(image, entry, firstSec, count) {
    if (!image || !image._internal || !image._internal.source) {
      return null;
    }
    const startLba = entry.lba + firstSec;
    return readRawSource(
      image._internal.source,
      startLba * RAW_SECTOR_SIZE,
      (startLba + count) * RAW_SECTOR_SIZE
    );
  }

  async function readFileSlice(image, fileName, offset, length) {
    if (length === 0) return new Uint8Array(0);
    const entry = findDiscFile(image, fileName);
    if (!entry) {
      throw makeError('not-original', `${fileName} is missing from this disc.`);
    }
    if (offset < 0 || offset + length > entry.size) {
      throw makeError('not-original', `${fileName} is smaller than expected.`);
    }

    if (image._internal && image._internal.source) {
      const firstSec = Math.floor(offset / SECTOR_SIZE);
      const lastSec = Math.floor((offset + length - 1) / SECTOR_SIZE);
      const count = lastSec - firstSec + 1;
      const raw = await readRawSectors(image, entry, firstSec, count);
      const out = new Uint8Array(length);
      let outPos = 0;
      for (let i = 0; i < count; i++) {
        const secBase = i * RAW_SECTOR_SIZE;
        if ((raw[secBase + 18] & 0x20) !== 0) {
          throw makeError('not-original', `${fileName} contains a Form 2 sector where Form 1 data was expected.`);
        }
        const secFileStart = (firstSec + i) * SECTOR_SIZE;
        const lo = Math.max(offset, secFileStart);
        const hi = Math.min(offset + length, secFileStart + SECTOR_SIZE);
        const sliceLen = hi - lo;
        const dataStart = secBase + DATA_OFFSET + (lo - secFileStart);
        out.set(raw.subarray(dataStart, dataStart + sliceLen), outPos);
        outPos += sliceLen;
      }
      return out;
    }

    const full = await image.readFile(fileName);
    return full.slice(offset, offset + length);
  }

  async function checkSpaceZero(image, fileName, offset, length, fillByte) {
    if (length <= 0) return true;
    const CHUNK_BYTES = 256 * SECTOR_SIZE;
    let pos = offset;
    const end = offset + length;
    while (pos < end) {
      const len = Math.min(CHUNK_BYTES, end - pos);
      const chunk = await readFileSlice(image, fileName, pos, len);
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] !== fillByte) return false;
      }
      pos += len;
    }
    return true;
  }

  async function checkDisc(image, patch, writes) {
    if (!image || !patch || !patch.files || !patch.edits || !patch.module || !patch.table || !patch.space) {
      return { ok: false, code: 'not-original', reason: 'The disc image or patch data is incomplete.' };
    }

    // 1. Check required files exist at the exact sector and byte length.
    for (const [fileName, info] of Object.entries(patch.files)) {
      const entry = findDiscFile(image, fileName);
      if (!entry || entry.lba !== info.first_sector || entry.size !== info.bytes) {
        return {
          ok: false,
          code: 'not-original',
          reason: `${fileName} is not where the original USA disc has it.`,
        };
      }
    }

    // 2. Check if the module is already on the disc.
    const moduleBytes = base64ToBytes(patch.module.bytes);
    const modOffset = patch.module.offset;
    const tableMagic = patch.table.magic || 'ADT1';
    const modHeadLen = Math.min(4, moduleBytes.length);
    const [gotModHead, gotTableMagic] = await Promise.all([
      readFileSlice(image, patch.module.file, modOffset, modHeadLen),
      readFileSlice(image, patch.module.file, modOffset + patch.table.offset, tableMagic.length),
    ]);
    if (
      modHeadLen > 0 &&
      bytesEqual(gotModHead, moduleBytes.subarray(0, modHeadLen)) &&
      matchesAscii(gotTableMagic, 0, tableMagic)
    ) {
      return {
        ok: false,
        code: 'already-patched',
        reason: 'This disc already has the added-costume patch installed.',
      };
    }

    // 3. Check every edit's original bytes.
    for (let i = 0; i < patch.edits.length; i++) {
      const e = patch.edits[i];
      const expectedOld = hexToBytes(e.old);
      const actual = await readFileSlice(image, e.file, e.offset, expectedOld.length);
      if (!bytesEqual(actual, expectedOld)) {
        return {
          ok: false,
          code: 'changed',
          reason: `${e.file} does not match the original USA disc at offset 0x${e.offset.toString(16)}.`,
        };
      }
    }

    // 4. Check DUMMY.BIN is zero (old_fill) wherever something would be written.
    const spaceFile = patch.space.file;
    const spaceNorm = normalizePath(spaceFile);
    const fillByte = patch.space.old_fill !== undefined ? patch.space.old_fill : 0;

    if (Array.isArray(writes)) {
      for (let i = 0; i < writes.length; i++) {
        const w = writes[i];
        if (normalizePath(w.file) !== spaceNorm) continue;
        const empty = await checkSpaceZero(image, spaceFile, w.offset, w.bytes.length, fillByte);
        if (!empty) {
          return {
            ok: false,
            code: 'space-used',
            reason: `${spaceFile} is not empty at offset 0x${w.offset.toString(16)}.`,
          };
        }
      }
    } else if (normalizePath(patch.module.file) === spaceNorm) {
      const empty = await checkSpaceZero(image, spaceFile, modOffset, moduleBytes.length, fillByte);
      if (!empty) {
        return {
          ok: false,
          code: 'space-used',
          reason: `${spaceFile} is not empty where the patch module would be written.`,
        };
      }
    }

    return { ok: true };
  }

  async function encodeWrites(image, writes, fileFilter) {
    const DI = resolveDiscImage();
    let filterFn = null;
    if (typeof fileFilter === 'function') {
      filterFn = fileFilter;
    } else if (Array.isArray(fileFilter)) {
      const allowed = new Set(fileFilter.map((f) => normalizePath(f)));
      filterFn = (fileName) => allowed.has(normalizePath(fileName));
    } else if (fileFilter instanceof Set) {
      const allowed = new Set(Array.from(fileFilter, (f) => normalizePath(f)));
      filterFn = (fileName) => allowed.has(normalizePath(fileName));
    } else if (typeof fileFilter === 'string') {
      const allowed = normalizePath(fileFilter);
      filterFn = (fileName) => normalizePath(fileName) === allowed;
    }

    // Group and merge writes into 2048-byte sector buffers per file.
    const stagedByFile = new Map(); // normalizedPath -> { entry, sectors: Map<secIdx, { subheader, data }> }

    for (let i = 0; i < writes.length; i++) {
      const w = writes[i];
      if (!w.bytes || w.bytes.length === 0) continue;
      if (filterFn && !filterFn(w.file)) continue;
      const entry = findDiscFile(image, w.file);
      if (!entry) {
        throw makeError('not-original', `${w.file} is missing from this disc.`);
      }
      const norm = normalizePath(entry.path);
      let fileStage = stagedByFile.get(norm);
      if (!fileStage) {
        fileStage = { entry, sectors: new Map() };
        stagedByFile.set(norm, fileStage);
      }

      const firstSec = Math.floor(w.offset / SECTOR_SIZE);
      const lastSec = Math.floor((w.offset + w.bytes.length - 1) / SECTOR_SIZE);

      for (let secIdx = firstSec; secIdx <= lastSec; secIdx++) {
        let sec = fileStage.sectors.get(secIdx);
        if (!sec) {
          const raw = await readRawSectors(image, entry, secIdx, 1);
          if (!raw) {
            throw makeError('not-original', 'This disc image handle does not support raw sector reads.');
          }
          if ((raw[18] & 0x20) !== 0) {
            throw makeError('not-original', `${entry.path} sector ${secIdx} is not a Form 1 data sector.`);
          }
          sec = {
            subheader: new Uint8Array(raw.subarray(SUBHEADER_OFFSET, SUBHEADER_OFFSET + 4)),
            data: new Uint8Array(raw.subarray(DATA_OFFSET, DATA_OFFSET + SECTOR_SIZE)),
          };
          fileStage.sectors.set(secIdx, sec);
        }
        const secStart = secIdx * SECTOR_SIZE;
        const lo = Math.max(w.offset, secStart);
        const hi = Math.min(w.offset + w.bytes.length, secStart + SECTOR_SIZE);
        sec.data.set(w.bytes.subarray(lo - w.offset, hi - w.offset), lo - secStart);
      }
    }

    // Encode each merged 2048-byte sector into a 2352-byte Form 1 sector with EDC and ECC.
    const result = new Map();
    for (const fileStage of stagedByFile.values()) {
      const patchMap = new Map();
      const sortedIndices = Array.from(fileStage.sectors.keys()).sort((a, b) => a - b);
      for (let i = 0; i < sortedIndices.length; i++) {
        const secIdx = sortedIndices[i];
        const sec = fileStage.sectors.get(secIdx);
        const encoded = DI.encodeForm1(fileStage.entry.lba + secIdx, sec.subheader, sec.data);
        patchMap.set(secIdx, encoded);
      }
      result.set(fileStage.entry.path, patchMap);
    }

    return result;
  }

  async function sectorPatches(image, patch, costumes, songs = [], options = {}) {
    const preCheck = await checkDisc(image, patch);
    if (!preCheck.ok) {
      throw makeError(preCheck.code, preCheck.reason);
    }
    const writes = place(patch, costumes, songs, options);
    const spaceFile = patch.space.file;
    const spaceNorm = normalizePath(spaceFile);
    const fillByte = patch.space.old_fill !== undefined ? patch.space.old_fill : 0;
    for (let i = 0; i < writes.length; i++) {
      const w = writes[i];
      if (normalizePath(w.file) !== spaceNorm) continue;
      const empty = await checkSpaceZero(image, spaceFile, w.offset, w.bytes.length, fillByte);
      if (!empty) {
        throw makeError('space-used', `${spaceFile} is not empty at offset 0x${w.offset.toString(16)}.`);
      }
    }

    return encodeWrites(image, writes, null);
  }

  async function writesToSectorPatches(image, writes, fileFilter) {
    return encodeWrites(image, writes, fileFilter || null);
  }

  return {
    children,
    packFile,
    unpackFile,
    layout,
    pictureShape,
    menuPictureTim,
    blankTim,
    portraitTim,
    mirrorIndices,
    modelMemory,
    makeCostume,
    costumeFromRows,
    applyEdits,
    pictureBase,
    makeSong,
    makeStage,
    applySongLengths,
    carryPictureEdits,
    writeMatchName,
    withComputer,
    place,
    checkDisc,
    sectorPatches,
    writesToSectorPatches,
    readTable,
  };
});
