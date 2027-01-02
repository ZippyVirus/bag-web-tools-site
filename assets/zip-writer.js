/* Streaming ZIP and ZIP64 writer; no DOM, no dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZipWriter = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FLAG_UTF8 = 0x0800;
  const DOS_TIME = 0x0000; // 00:00:00
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
  const DEFAULT_LIMIT32 = 0xffffffff;
  const DEFAULT_LIMIT16 = 0xffff;
  const MAX_PART_LEN = 100;

  const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
  const enc = new TextEncoder();

  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function setU64LE(dv, offset, value) {
    const lo = value >>> 0;
    const hi = Math.floor(value / 0x100000000) >>> 0;
    dv.setUint32(offset, lo, true);
    dv.setUint32(offset + 4, hi, true);
  }

  function splitStemExt(name) {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) {
      return [name.slice(0, dot), name.slice(dot)];
    }
    return [name, ''];
  }

  function truncatePart(part, maxLen) {
    if (part.length <= maxLen) return part;
    const [stem, ext] = splitStemExt(part);
    if (ext && ext.length < maxLen) {
      const cut = stem.slice(0, maxLen - ext.length).replace(/[. ]+$/, '');
      return (cut || '_') + ext;
    }
    return part.slice(0, maxLen).replace(/[. ]+$/, '') || '_';
  }

  function cleanPart(raw) {
    if (!raw || raw === '.' || raw === '..') return '';
    let part = raw.replace(/[<>:"\\|?*\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/, '');
    if (!part || part === '.' || part === '..') return '';
    if (RESERVED_RE.test(part)) part = '_' + part;
    return truncatePart(part, MAX_PART_LEN);
  }

  function safePath(path) {
    const parts = String(path == null ? '' : path).split('/');
    const cleaned = [];
    for (let i = 0; i < parts.length; i++) {
      const p = cleanPart(parts[i]);
      if (p) cleaned.push(p);
    }
    return cleaned.length ? cleaned.join('/') : 'file';
  }

  async function runCompressionStream(format, bytes) {
    const cs = new CompressionStream(format);
    const writer = cs.writable.getWriter();
    const writeDone = writer.write(bytes).then(() => writer.close());
    writeDone.catch(() => {});
    const reader = cs.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const res = await reader.read();
      if (res.done) break;
      chunks.push(res.value);
      total += res.value.byteLength;
    }
    await writeDone;
    const out = new Uint8Array(total);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], off);
      off += chunks[i].byteLength;
    }
    return out;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== 'function') return null;
    try {
      return await runCompressionStream('deflate-raw', bytes);
    } catch (_err) {
      // Node 18 supports 'deflate' (zlib wrapper) but not 'deflate-raw'; strip 2-byte header and 4-byte trailer.
      try {
        const z = await runCompressionStream('deflate', bytes);
        if (z.byteLength >= 6 && (z[1] & 0x20) === 0) {
          return z.subarray(2, z.byteLength - 4);
        }
      } catch (_err2) {}
      return null;
    }
  }

  function makeUniqueName(clean, seen) {
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      return clean;
    }
    const slash = clean.lastIndexOf('/');
    const dir = slash >= 0 ? clean.slice(0, slash + 1) : '';
    const base = slash >= 0 ? clean.slice(slash + 1) : clean;
    const [stem, ext] = splitStemExt(base);
    for (let n = 2; ; n++) {
      const suffix = ` (${n})`;
      const maxStem = Math.max(1, MAX_PART_LEN - suffix.length - ext.length);
      const cutStem = stem.length > maxStem
        ? (stem.slice(0, maxStem).replace(/[. ]+$/, '') || '_')
        : stem;
      const candidate = dir + cutStem + suffix + ext;
      const key = candidate.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        return candidate;
      }
    }
  }

  function create(sink, options) {
    if (typeof sink !== 'function') {
      throw new TypeError('ZipWriter.create expects a sink function.');
    }
    const opts = options || {};
    const limit32 = opts.limit32 !== undefined ? opts.limit32 : DEFAULT_LIMIT32;
    const limit16 = opts.limit16 !== undefined ? opts.limit16 : DEFAULT_LIMIT16;

    const entries = [];
    const seen = new Set();
    let written = 0;
    let finished = false;
    let anyZip64 = false;

    async function emit(chunk) {
      if (chunk.byteLength === 0) return;
      await sink(chunk);
      written += chunk.byteLength;
    }

    async function add(name, bytes, addOpts) {
      if (finished) {
        throw new Error('Cannot add an entry after finish().');
      }
      if (!(bytes instanceof Uint8Array)) {
        throw new TypeError('Entry bytes must be a Uint8Array.');
      }

      const usedName = makeUniqueName(safePath(name), seen);
      const nameBytes = enc.encode(usedName);
      const crc = crc32(bytes);
      const uncompSize = bytes.byteLength;

      let method = 0;
      let payload = bytes;
      if (addOpts && addOpts.deflate && uncompSize > 0) {
        const compressed = await deflateRaw(bytes);
        if (compressed && compressed.byteLength < uncompSize) {
          method = 8;
          payload = compressed;
        }
      }
      const compSize = payload.byteLength;
      const localOffset = written;

      const lfhZip64 = uncompSize >= limit32 || compSize >= limit32;
      if (lfhZip64) anyZip64 = true;

      const extraLen = lfhZip64 ? 20 : 0;
      const lfh = new Uint8Array(30 + nameBytes.length + extraLen);
      const dv = new DataView(lfh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, lfhZip64 ? 45 : 20, true);
      dv.setUint16(6, FLAG_UTF8, true);
      dv.setUint16(8, method, true);
      dv.setUint16(10, DOS_TIME, true);
      dv.setUint16(12, DOS_DATE, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, lfhZip64 ? 0xffffffff : compSize, true);
      dv.setUint32(22, lfhZip64 ? 0xffffffff : uncompSize, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, extraLen, true);
      lfh.set(nameBytes, 30);

      if (lfhZip64) {
        const exOff = 30 + nameBytes.length;
        dv.setUint16(exOff, 0x0001, true);
        dv.setUint16(exOff + 2, 16, true);
        setU64LE(dv, exOff + 4, uncompSize);
        setU64LE(dv, exOff + 12, compSize);
      }

      await emit(lfh);
      await emit(payload);

      entries.push({
        nameBytes,
        crc,
        method,
        compSize,
        uncompSize,
        offset: localOffset,
      });

      return usedName;
    }

    async function finish() {
      if (finished) {
        throw new Error('ZipWriter.finish() has already been called.');
      }
      finished = true;

      const cdOffset = written;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const needUncomp = e.uncompSize >= limit32;
        const needComp = e.compSize >= limit32;
        const needOff = e.offset >= limit32;
        const z64Fields = (needUncomp ? 1 : 0) + (needComp ? 1 : 0) + (needOff ? 1 : 0);
        const cdZip64 = z64Fields > 0;
        if (cdZip64) anyZip64 = true;

        const extraLen = cdZip64 ? 4 + z64Fields * 8 : 0;
        const cdh = new Uint8Array(46 + e.nameBytes.length + extraLen);
        const dv = new DataView(cdh.buffer);
        dv.setUint32(0, 0x02014b50, true);
        dv.setUint16(4, cdZip64 ? 45 : 20, true);
        dv.setUint16(6, cdZip64 ? 45 : 20, true);
        dv.setUint16(8, FLAG_UTF8, true);
        dv.setUint16(10, e.method, true);
        dv.setUint16(12, DOS_TIME, true);
        dv.setUint16(14, DOS_DATE, true);
        dv.setUint32(16, e.crc, true);
        dv.setUint32(20, needComp ? 0xffffffff : e.compSize, true);
        dv.setUint32(24, needUncomp ? 0xffffffff : e.uncompSize, true);
        dv.setUint16(28, e.nameBytes.length, true);
        dv.setUint16(30, extraLen, true);
        dv.setUint16(32, 0, true); // comment len
        dv.setUint16(34, 0, true); // disk start
        dv.setUint16(36, 0, true); // internal attrs
        dv.setUint32(38, 0, true); // external attrs
        dv.setUint32(42, needOff ? 0xffffffff : e.offset, true);
        cdh.set(e.nameBytes, 46);

        if (cdZip64) {
          let p = 46 + e.nameBytes.length;
          dv.setUint16(p, 0x0001, true);
          dv.setUint16(p + 2, z64Fields * 8, true);
          p += 4;
          if (needUncomp) { setU64LE(dv, p, e.uncompSize); p += 8; }
          if (needComp) { setU64LE(dv, p, e.compSize); p += 8; }
          if (needOff) { setU64LE(dv, p, e.offset); p += 8; }
        }

        await emit(cdh);
      }

      const cdSize = written - cdOffset;
      const count = entries.length;
      const needZip64End =
        anyZip64 ||
        count >= limit16 ||
        cdOffset >= limit32 ||
        cdSize >= limit32 ||
        (cdOffset + cdSize + 22) >= limit32;

      if (needZip64End) {
        const z64Offset = written;
        const z64Eocd = new Uint8Array(56);
        const zdv = new DataView(z64Eocd.buffer);
        zdv.setUint32(0, 0x06064b50, true);
        setU64LE(zdv, 4, 44);
        zdv.setUint16(12, 45, true);
        zdv.setUint16(14, 45, true);
        zdv.setUint32(16, 0, true);
        zdv.setUint32(20, 0, true);
        setU64LE(zdv, 24, count);
        setU64LE(zdv, 32, count);
        setU64LE(zdv, 40, cdSize);
        setU64LE(zdv, 48, cdOffset);
        await emit(z64Eocd);

        const locator = new Uint8Array(20);
        const ldv = new DataView(locator.buffer);
        ldv.setUint32(0, 0x07064b50, true);
        ldv.setUint32(4, 0, true);
        setU64LE(ldv, 8, z64Offset);
        ldv.setUint32(16, 1, true);
        await emit(locator);
      }

      const eocd = new Uint8Array(22);
      const edv = new DataView(eocd.buffer);
      edv.setUint32(0, 0x06054b50, true);
      edv.setUint16(4, 0, true);
      edv.setUint16(6, 0, true);
      edv.setUint16(8, count >= limit16 ? 0xffff : count, true);
      edv.setUint16(10, count >= limit16 ? 0xffff : count, true);
      edv.setUint32(12, cdSize >= limit32 ? 0xffffffff : cdSize, true);
      edv.setUint32(16, cdOffset >= limit32 ? 0xffffffff : cdOffset, true);
      edv.setUint16(20, 0, true);
      await emit(eocd);
    }

    return {
      add,
      finish,
      get bytesWritten() { return written; },
      get count() { return entries.length; },
    };
  }

  return { create, safePath, crc32 };
});
