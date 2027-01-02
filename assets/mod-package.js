/* New CE web tooling. Build BUST2.BIN mod package (.zip) files; no network or storage. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ModPackage = api;
})(globalThis, function () {
  'use strict';

  const SECTOR_SIZE = 2048;
  const MAX_ENTRIES = 65536;
  const COMPRESSED_FLAG = 0x80000000;
  const MAX_FILE_BYTES = 16 * 1024 * 1024;
  const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
  const PACKAGE_FORMAT = 'bag2-mod';
  const PACKAGE_VERSION = 1;
  // DOS timestamp for 2020-01-01 00:00:00: ((2020-1980)<<9)|(1<<5)|1 = 0x5021.
  const ZIP_DATE = 0x5021;
  const ZIP_TIME = 0x0000;
  const ZIP_UTF8_FLAG = 0x0800;
  const ZIP_EXT_ATTR = 0o644 << 16;
  const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|readme)$/i;

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  let crcTable = null;
  let textEncoder = null;

  function encodeUtf8(str) {
    if (!textEncoder) textEncoder = new TextEncoder();
    return textEncoder.encode(str);
  }

  function fail(problems) {
    const err = new Error(problems.join('\n'));
    err.problems = problems.slice();
    throw err;
  }

  function rowSpan(offset, size, archiveLen) {
    const aligned = Math.ceil(size / SECTOR_SIZE) * SECTOR_SIZE;
    return Math.min(aligned, archiveLen - offset);
  }

  function parseArchive(bytes, label, problems) {
    if (!(bytes instanceof Uint8Array)) {
      problems.push(`The ${label} file is not a valid BUST2.BIN archive.`);
      return null;
    }
    if (bytes.length < 8) {
      problems.push(`The ${label} file is too short to be a BUST2.BIN archive.`);
      return null;
    }
    if (bytes[0] !== 68 || bytes[1] !== 70 || bytes[2] !== 50 || bytes[3] !== 95) {
      problems.push(`The ${label} file is not a BUST2.BIN archive.`);
      return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(4, true);
    if (!count || count > MAX_ENTRIES) {
      problems.push(`The ${label} file is not a valid BUST2.BIN archive (invalid row count).`);
      return null;
    }
    const headerEnd = 8 + 8 * count;
    if (headerEnd > bytes.length) {
      problems.push(`The ${label} BUST2.BIN archive is cut off before its directory finishes.`);
      return null;
    }

    const rows = new Array(count);
    const extents = [];
    let hasCompressed = false;
    for (let i = 0; i < count; i++) {
      const offset = view.getUint32(8 + i * 8, true);
      const rawSize = view.getUint32(12 + i * 8, true);
      if (offset === 0 && rawSize === 0) {
        rows[i] = {
          index: i, offset: 0, size: 0, compressed: false, empty: true, span: 0, inBounds: true, valid: true
        };
        continue;
      }
      const compressed = (rawSize & COMPRESSED_FLAG) !== 0;
      const size = (rawSize & 0x7fffffff) >>> 0;
      const empty = !compressed && size === 0;
      if (compressed) {
        hasCompressed = true;
        rows[i] = { index: i, offset, size, compressed: true, empty: false, span: 0, inBounds: false, valid: false };
        continue;
      }
      if (empty) {
        rows[i] = { index: i, offset, size: 0, compressed: false, empty: true, span: 0, inBounds: true, valid: true };
        continue;
      }
      const inBounds = offset >= headerEnd && offset + size <= bytes.length;
      const valid = inBounds && offset % SECTOR_SIZE === 0;
      const span = inBounds ? rowSpan(offset, size, bytes.length) : 0;
      rows[i] = { index: i, offset, size, compressed: false, empty: false, span, inBounds, valid };
      if (valid) extents.push([offset, offset + span, i]);
    }

    if (hasCompressed) {
      problems.push(
        `The ${label} BUST2.BIN is compressed; expand it to an uncompressed BUST2.BIN before making a mod package.`
      );
    }

    extents.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const overlaps = new Map();
    for (let i = 0; i < extents.length; i++) {
      const [, endA, rowA] = extents[i];
      for (let j = i + 1; j < extents.length; j++) {
        const [startB, , rowB] = extents[j];
        if (startB >= endA) break;
        if (!overlaps.has(rowA)) overlaps.set(rowA, rowB);
        if (!overlaps.has(rowB)) overlaps.set(rowB, rowA);
      }
    }

    return { count, headerEnd, rows, hasCompressed, overlaps };
  }

  function validateMeta(options, problems) {
    const opts = options && typeof options === 'object' ? options : {};
    let name = '';
    if (typeof opts.name !== 'string' || !opts.name.trim()) {
      problems.push('A mod name is required.');
    } else {
      name = opts.name.trim();
    }

    let author = '';
    if (opts.author !== undefined && opts.author !== null) {
      if (typeof opts.author !== 'string') problems.push('The mod author must be text.');
      else author = opts.author.trim();
    }

    let description = '';
    if (opts.description !== undefined && opts.description !== null) {
      if (typeof opts.description !== 'string') problems.push('The mod description must be text.');
      else description = opts.description.trim();
    }

    return { name, author, description };
  }

  function toHex(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  }

  function sha256Fallback(bytes) {
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    function compress(buf, off) {
      for (let i = 0; i < 16; i++) {
        const j = off + i * 4;
        w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const v0 = w[i - 15], v1 = w[i - 2];
        const s0 = ((v0 >>> 7) | (v0 << 25)) ^ ((v0 >>> 18) | (v0 << 14)) ^ (v0 >>> 3);
        const s1 = ((v1 >>> 17) | (v1 << 15)) ^ ((v1 >>> 19) | (v1 << 13)) ^ (v1 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const fullLen = bytes.length & ~63;
    for (let off = 0; off < fullLen; off += 64) compress(bytes, off);

    const rem = bytes.length - fullLen;
    const tailBlocks = rem >= 56 ? 2 : 1;
    const tail = new Uint8Array(tailBlocks * 64);
    tail.set(bytes.subarray(fullLen), 0);
    tail[rem] = 0x80;
    const bitHi = Math.floor(bytes.length / 0x20000000);
    const bitLo = (bytes.length << 3) >>> 0;
    const tv = new DataView(tail.buffer);
    tv.setUint32(tail.length - 8, bitHi, false);
    tv.setUint32(tail.length - 4, bitLo, false);
    for (let off = 0; off < tail.length; off += 64) compress(tail, off);

    const digest = new Uint8Array(32);
    const dv = new DataView(digest.buffer);
    dv.setUint32(0, h0, false); dv.setUint32(4, h1, false);
    dv.setUint32(8, h2, false); dv.setUint32(12, h3, false);
    dv.setUint32(16, h4, false); dv.setUint32(20, h5, false);
    dv.setUint32(24, h6, false); dv.setUint32(28, h7, false);
    return toHex(digest);
  }

  async function sha256Hex(bytes) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle && typeof subtle.digest === 'function') {
      const digest = await subtle.digest('SHA-256', bytes);
      return toHex(new Uint8Array(digest));
    }
    return sha256Fallback(bytes);
  }

  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZip(files) {
    const prepared = files.map(({ name, data }) => ({
      nameBytes: encodeUtf8(name),
      data,
      crc: crc32(data),
      offset: 0
    }));

    let localSize = 0;
    let cdSize = 0;
    for (const item of prepared) {
      item.offset = localSize;
      localSize += 30 + item.nameBytes.length + item.data.length;
      cdSize += 46 + item.nameBytes.length;
    }

    const out = new Uint8Array(localSize + cdSize + 22);
    const view = new DataView(out.buffer);
    let pos = 0;

    for (const item of prepared) {
      const nLen = item.nameBytes.length;
      const dLen = item.data.length;
      view.setUint32(pos, 0x04034b50, true);
      view.setUint16(pos + 4, 20, true);
      view.setUint16(pos + 6, ZIP_UTF8_FLAG, true);
      view.setUint16(pos + 8, 0, true);
      view.setUint16(pos + 10, ZIP_TIME, true);
      view.setUint16(pos + 12, ZIP_DATE, true);
      view.setUint32(pos + 14, item.crc, true);
      view.setUint32(pos + 18, dLen, true);
      view.setUint32(pos + 22, dLen, true);
      view.setUint16(pos + 26, nLen, true);
      view.setUint16(pos + 28, 0, true);
      out.set(item.nameBytes, pos + 30);
      out.set(item.data, pos + 30 + nLen);
      pos += 30 + nLen + dLen;
    }

    const cdOffset = pos;
    for (const item of prepared) {
      const nLen = item.nameBytes.length;
      const dLen = item.data.length;
      view.setUint32(pos, 0x02014b50, true);
      view.setUint16(pos + 4, 0x0314, true);
      view.setUint16(pos + 6, 20, true);
      view.setUint16(pos + 8, ZIP_UTF8_FLAG, true);
      view.setUint16(pos + 10, 0, true);
      view.setUint16(pos + 12, ZIP_TIME, true);
      view.setUint16(pos + 14, ZIP_DATE, true);
      view.setUint32(pos + 16, item.crc, true);
      view.setUint32(pos + 20, dLen, true);
      view.setUint32(pos + 24, dLen, true);
      view.setUint16(pos + 28, nLen, true);
      view.setUint16(pos + 30, 0, true);
      view.setUint16(pos + 32, 0, true);
      view.setUint16(pos + 34, 0, true);
      view.setUint16(pos + 36, 0, true);
      view.setUint32(pos + 38, ZIP_EXT_ATTR, true);
      view.setUint32(pos + 42, item.offset, true);
      out.set(item.nameBytes, pos + 46);
      pos += 46 + nLen;
    }

    view.setUint32(pos, 0x06054b50, true);
    view.setUint16(pos + 4, 0, true);
    view.setUint16(pos + 6, 0, true);
    view.setUint16(pos + 8, prepared.length, true);
    view.setUint16(pos + 10, prepared.length, true);
    view.setUint32(pos + 12, cdSize, true);
    view.setUint32(pos + 16, cdOffset, true);
    view.setUint16(pos + 20, 0, true);
    return out;
  }

  async function assemblePackage(original, items, meta, problems) {
    if (problems.length) fail(problems);
    items.sort((a, b) => a.row - b.row);

    const replace = [];
    const rows = [];
    const zipFiles = [];
    for (const item of items) {
      const file = `row${item.row}.bin`;
      const origSlice = original.subarray(item.origOffset, item.origOffset + item.origSpan);
      const [sha256, originalSha256] = await Promise.all([
        sha256Hex(item.data),
        sha256Hex(origSlice)
      ]);
      const repEntry = {
        row: item.row,
        file,
        sha256,
        original_sha256: originalSha256
      };
      if (item.note) repEntry.note = item.note;
      replace.push(repEntry);

      const rowInfo = {
        row: item.row,
        file,
        size: item.data.length,
        maxSize: item.origSpan,
        sha256,
        originalSha256
      };
      if (item.note) rowInfo.note = item.note;
      rows.push(rowInfo);
      zipFiles.push({ name: file, data: item.data });
    }

    const manifest = {
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION,
      name: meta.name
    };
    if (meta.author) manifest.author = meta.author;
    if (meta.description) manifest.description = meta.description;
    manifest.replace = replace;

    const manifestBytes = encodeUtf8(JSON.stringify(manifest, null, 2) + '\n');
    if (manifestBytes.length > MAX_MANIFEST_BYTES) {
      fail(['The mod.json file is larger than the 1 MB limit.']);
    }

    const zip = buildZip([{ name: 'mod.json', data: manifestBytes }, ...zipFiles]);
    return { zip, manifest, rows };
  }

  async function fromArchives(original, edited, options) {
    const problems = [];
    const meta = validateMeta(options, problems);
    const notes = options && typeof options === 'object' ? options.notes : undefined;
    if (notes !== undefined && notes !== null && (typeof notes !== 'object' || Array.isArray(notes))) {
      problems.push('Row notes must be an object mapping row numbers to text.');
    }

    const orig = parseArchive(original, 'original', problems);
    const edit = parseArchive(edited, 'edited', problems);
    if (!orig || !edit) fail(problems);

    if (orig.count !== edit.count) {
      problems.push(
        `The original BUST2.BIN has ${orig.count} rows, but the edited BUST2.BIN has ${edit.count} rows; ` +
        'both archives must have the same number of rows.'
      );
      fail(problems);
    }

    const items = [];
    let rowProblemCount = 0;
    for (let i = 0; i < orig.count; i++) {
      const o = orig.rows[i];
      const e = edit.rows[i];
      if (o.compressed || e.compressed) continue;
      if (o.empty && e.empty) continue;
      if (o.empty && !e.empty) {
        problems.push(
          `Row ${i} is empty in the original BUST2.BIN but has data in the edited file; ` +
          'mod packages cannot add new rows.'
        );
        rowProblemCount++;
        continue;
      }
      if (!o.empty && e.empty) {
        problems.push(
          `Row ${i} was removed or emptied in the edited BUST2.BIN; ` +
          'mod packages cannot remove or empty existing rows.'
        );
        rowProblemCount++;
        continue;
      }

      if (!o.inBounds) {
        problems.push(`Row ${i} has an invalid location in the original BUST2.BIN.`);
        rowProblemCount++;
        continue;
      }
      if (!e.inBounds) {
        problems.push(`Row ${i} has an invalid location in the edited BUST2.BIN.`);
        rowProblemCount++;
        continue;
      }

      const compareLen = Math.max(o.span, e.span);
      let changed = false;
      let beyondOrigSpan = false;
      let loseTailChange = false;
      for (let k = 0; k < compareLen; k++) {
        const ob = k < o.span ? original[o.offset + k] : 0;
        const eb = k < e.span ? edited[e.offset + k] : 0;
        if (ob !== eb) {
          changed = true;
          if (k >= o.span) beyondOrigSpan = true;
          else if (k >= e.size && eb !== 0) loseTailChange = true;
        }
      }
      if (!changed && e.size <= o.span) continue;

      if (!o.valid) {
        problems.push(`Row ${i} has an invalid location in the original BUST2.BIN.`);
        rowProblemCount++;
        continue;
      }
      if (orig.overlaps.has(i)) {
        problems.push(
          `Row ${i} shares archive space with row ${orig.overlaps.get(i)} in the original BUST2.BIN ` +
          'and cannot be replaced in place.'
        );
        rowProblemCount++;
        continue;
      }

      if (e.size > o.span) {
        problems.push(
          `Row ${i} grew to ${e.size} bytes, which is larger than the original row limit of ${o.span} bytes.`
        );
        rowProblemCount++;
        continue;
      }
      if (beyondOrigSpan) {
        problems.push(
          `Row ${i} grew to ${e.span} bytes, which is larger than the original row limit of ${o.span} bytes.`
        );
        rowProblemCount++;
        continue;
      }

      let payload;
      if (loseTailChange) {
        if (e.span >= o.span) {
          payload = edited.subarray(e.offset, e.offset + o.span);
        } else {
          payload = new Uint8Array(o.span);
          payload.set(edited.subarray(e.offset, e.offset + e.span), 0);
        }
      } else {
        payload = edited.subarray(e.offset, e.offset + e.size);
      }

      if (payload.length > MAX_FILE_BYTES) {
        problems.push(
          `Row ${i} is ${payload.length} bytes, which is larger than the 16 MB limit per file.`
        );
        rowProblemCount++;
        continue;
      }

      let note = '';
      if (notes && typeof notes === 'object' && !Array.isArray(notes) &&
          Object.prototype.hasOwnProperty.call(notes, i)) {
        const rawNote = notes[i];
        if (rawNote !== undefined && rawNote !== null) {
          if (typeof rawNote !== 'string') {
            problems.push(`The note for row ${i} must be text.`);
            rowProblemCount++;
            continue;
          }
          note = rawNote.trim();
        }
      }

      items.push({ row: i, data: payload, origOffset: o.offset, origSpan: o.span, note });
    }

    if (items.length === 0 && rowProblemCount === 0 && !orig.hasCompressed && !edit.hasCompressed) {
      problems.push('Nothing changed between the original and edited BUST2.BIN archives.');
    }

    return assemblePackage(original, items, meta, problems);
  }

  async function fromRows(original, entries, options) {
    const problems = [];
    const meta = validateMeta(options, problems);
    const orig = parseArchive(original, 'original', problems);

    if (!Array.isArray(entries) || entries.length === 0) {
      problems.push('At least one replacement row is required.');
      fail(problems);
    }

    const seen = new Set();
    const items = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx];
      if (!entry || typeof entry !== 'object') {
        problems.push(`Replacement entry #${idx + 1} is not valid.`);
        continue;
      }
      const row = entry.row;
      if (!Number.isInteger(row) || row < 0) {
        problems.push(`Row ${row} is not a valid row number.`);
        continue;
      }
      if (seen.has(row)) {
        problems.push(`Row ${row} is listed more than once.`);
        continue;
      }
      seen.add(row);

      let note = '';
      if (entry.note !== undefined && entry.note !== null) {
        if (typeof entry.note !== 'string') {
          problems.push(`The note for row ${row} must be text.`);
          continue;
        }
        note = entry.note.trim();
      }

      const data = entry.data;
      if (!(data instanceof Uint8Array)) {
        problems.push(`Replacement data for row ${row} must be binary data.`);
        continue;
      }
      if (data.length === 0) {
        problems.push(`Replacement for row ${row} is empty; mod packages cannot empty an existing row.`);
        continue;
      }
      if (data.length > MAX_FILE_BYTES) {
        problems.push(
          `Replacement for row ${row} is ${data.length} bytes, which is larger than the 16 MB limit per file.`
        );
        continue;
      }

      if (!orig) continue;
      if (row >= orig.count) {
        problems.push(
          `Row ${row} does not exist in this BUST2.BIN (valid rows are 0 to ${orig.count - 1}).`
        );
        continue;
      }

      const o = orig.rows[row];
      if (o.compressed) continue;
      if (o.empty) {
        problems.push(`Row ${row} is empty in the original BUST2.BIN and cannot be replaced.`);
        continue;
      }
      if (!o.valid) {
        problems.push(`Row ${row} has an invalid location in the original BUST2.BIN.`);
        continue;
      }
      if (orig.overlaps.has(row)) {
        problems.push(
          `Row ${row} shares archive space with row ${orig.overlaps.get(row)} in the original BUST2.BIN ` +
          'and cannot be replaced in place.'
        );
        continue;
      }
      if (data.length > o.span) {
        problems.push(
          `Replacement for row ${row} is ${data.length} bytes, ` +
          `which is larger than the original row limit of ${o.span} bytes.`
        );
        continue;
      }

      items.push({ row, data, origOffset: o.offset, origSpan: o.span, note });
    }

    return assemblePackage(original, items, meta, problems);
  }

  function fileName(name) {
    let base = typeof name === 'string' ? name.trim() : '';
    base = base.replace(/\.zip$/i, '');
    base = base.replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, '-');
    base = base.replace(/\s+/g, '-');
    base = base.replace(/-+/g, '-');
    // Strip leading dots/underscores too so mod_packages.py does not ignore the zip in mods/.
    base = base.replace(/^[._-]+|[.\s-]+$/g, '');
    if (base.length > 80) base = base.slice(0, 80).replace(/[.\s-]+$/g, '');
    if (!base) base = 'mod';
    const stem = base.split('.')[0];
    if (RESERVED_NAMES.test(stem)) base = `mod-${base}`;
    return `${base}.zip`;
  }

  return { fromArchives, fromRows, fileName };
});
