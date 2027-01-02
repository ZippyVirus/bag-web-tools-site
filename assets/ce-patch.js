(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./disc-image.js'),
      require('./game-version.js')
    );
  } else {
    root.CePatch = factory(root.DiscImage, root.GameVersion);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DiscImage, GameVersion) {
  'use strict';

  const SECTOR_SIZE = 2352;
  const FORM1_PAYLOAD = 2048;
  const FORM2_PAYLOAD = 2324;
  const DATA_OFFSET = 24;
  const SUBHEADER_OFFSET = 16;
  const FORM1_EDC_OFFSET = 2072;
  const FORM2_EDC_OFFSET = 2348;

  const HASH_CHUNK_BYTES = 4 * 1024 * 1024;
  const BLOCK_SECTORS = 1024;
  const MERGE_GAP_SECTORS = 64;

  // Fixed valid DOS timestamp: 2026-01-01 00:00:00
  const ZIP_DOS_TIME = 0x0000;
  const ZIP_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const ZIP_VERSION = 20;
  const ZIP_FLAG_UTF8 = 0x0800;

  // Precomputed BCD table for 0..99
  const BCD_TABLE = new Uint8Array(100);
  for (let i = 0; i < 100; i++) {
    BCD_TABLE[i] = ((Math.floor(i / 10) << 4) | (i % 10)) & 0xFF;
  }

  // --- Slice-by-8 IEEE 802.3 CRC32 (polynomial 0xEDB88320) ---
  const CRC_T0 = new Uint32Array(256);
  const CRC_T1 = new Uint32Array(256);
  const CRC_T2 = new Uint32Array(256);
  const CRC_T3 = new Uint32Array(256);
  const CRC_T4 = new Uint32Array(256);
  const CRC_T5 = new Uint32Array(256);
  const CRC_T6 = new Uint32Array(256);
  const CRC_T7 = new Uint32Array(256);

  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_T0[i] = c >>> 0;
  }
  for (let i = 0; i < 256; i++) {
    let c = CRC_T0[i];
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T1[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T2[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T3[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T4[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T5[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T6[i] = c >>> 0;
    c = CRC_T0[c & 0xFF] ^ (c >>> 8); CRC_T7[i] = c >>> 0;
  }

  function crc32Update(crc, buf, offset, length) {
    let c = (~crc) >>> 0;
    let i = offset;
    const end = offset + length;
    const end8 = end - 7;
    while (i < end8) {
      c ^= buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24);
      c =
        CRC_T7[c & 0xFF] ^
        CRC_T6[(c >>> 8) & 0xFF] ^
        CRC_T5[(c >>> 16) & 0xFF] ^
        CRC_T4[(c >>> 24) & 0xFF] ^
        CRC_T3[buf[i + 4]] ^
        CRC_T2[buf[i + 5]] ^
        CRC_T1[buf[i + 6]] ^
        CRC_T0[buf[i + 7]];
      i += 8;
    }
    while (i < end) {
      c = CRC_T0[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
      i++;
    }
    return (~c) >>> 0;
  }

  function crc32Bytes(buf) {
    return crc32Update(0, buf, 0, buf.byteLength);
  }

  // --- Helpers ---
  function makeError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) {
      throw makeError('aborted', 'Operation was aborted.');
    }
  }

  function toUtf8(str) {
    return new TextEncoder().encode(str);
  }

  function getSourceSize(source) {
    if (!source) {
      return -1;
    }
    if (source instanceof Uint8Array) {
      return source.byteLength;
    }
    if (typeof source.size === 'number') {
      return source.size;
    }
    return -1;
  }

  async function readSourceRange(source, start, end) {
    if (source instanceof Uint8Array) {
      return source.subarray(start, end);
    }
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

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
    throw makeError('patch', `${label} must be a Uint8Array.`);
  }

  function sha256Hex(bytes) {
    const Sha256 = GameVersion.Sha256;
    return new Sha256().update(bytes).hex();
  }

  function writeU16LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
  }

  function writeU32LE(buf, off, v) {
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
    buf[off + 2] = (v >>> 16) & 0xFF;
    buf[off + 3] = (v >>> 24) & 0xFF;
  }

  function writeAddressAt(buf, off, lba) {
    const totalFrames = lba + 150;
    const ff = totalFrames % 75;
    const totalSec = (totalFrames - ff) / 75;
    const ss = totalSec % 60;
    const mm = (totalSec - ss) / 60;
    buf[off] = mm < 100 ? BCD_TABLE[mm] : BCD_TABLE[mm % 100];
    buf[off + 1] = BCD_TABLE[ss];
    buf[off + 2] = BCD_TABLE[ff];
  }

  function validateManifest(manifest, requireZipFields) {
    if (!manifest || typeof manifest !== 'object') {
      throw makeError('patch', 'Missing or invalid patch manifest.');
    }
    if (manifest.format !== 1) {
      throw makeError('patch', `Unsupported patch format: ${manifest.format}.`);
    }
    const src = manifest.source;
    const out = manifest.output;
    const tbl = manifest.table;
    const pieces = manifest.pieces;
    if (
      !src || typeof src !== 'object' ||
      !Number.isInteger(src.size) || src.size < 0 ||
      typeof src.sha256 !== 'string' || src.sha256.length === 0
    ) {
      throw makeError('patch', 'Invalid source entry in manifest.');
    }
    if (
      !out || typeof out !== 'object' ||
      !Number.isInteger(out.sectors) || out.sectors < 0 ||
      !Number.isInteger(out.size) || out.size !== out.sectors * SECTOR_SIZE ||
      typeof out.sha256 !== 'string' || out.sha256.length === 0 ||
      typeof out.crc32 !== 'number' || !Number.isFinite(out.crc32)
    ) {
      throw makeError('patch', 'Invalid output entry in manifest.');
    }
    if (requireZipFields) {
      if (
        typeof out.bin !== 'string' || out.bin.length === 0 ||
        typeof out.cue !== 'string' || out.cue.length === 0 ||
        typeof out.cueText !== 'string'
      ) {
        throw makeError('patch', 'Invalid zip output names or cueText in manifest.');
      }
    }
    if (
      !tbl || typeof tbl !== 'object' ||
      typeof tbl.file !== 'string' || tbl.file.length === 0 ||
      !Number.isInteger(tbl.size) || tbl.size < 0 ||
      typeof tbl.sha256 !== 'string' || tbl.sha256.length === 0
    ) {
      throw makeError('patch', 'Invalid table entry in manifest.');
    }
    if (!Array.isArray(pieces)) {
      throw makeError('patch', 'Invalid pieces list in manifest.');
    }
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (
        !p || typeof p !== 'object' ||
        typeof p.file !== 'string' || p.file.length === 0 ||
        !Number.isInteger(p.size) || p.size < 0 ||
        !Number.isInteger(p.raw) || p.raw < 0 ||
        typeof p.sha256 !== 'string' || p.sha256.length === 0
      ) {
        throw makeError('patch', `Invalid piece entry at index ${i}.`);
      }
    }
  }

  async function gunzip(gzBytes, expectedRawSize, signal) {
    checkAbort(signal);
    if (typeof DecompressionStream !== 'function') {
      throw makeError('patch', 'DecompressionStream is not available.');
    }

    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();

    const writePromise = (async () => {
      await writer.write(gzBytes);
      await writer.close();
    })();
    writePromise.catch(() => {});

    const out = new Uint8Array(expectedRawSize);
    let total = 0;
    try {
      while (true) {
        checkAbort(signal);
        const step = await reader.read();
        if (step.done) {
          break;
        }
        const chunk = step.value;
        if (chunk && chunk.byteLength > 0) {
          if (total + chunk.byteLength > expectedRawSize) {
            await reader.cancel().catch(() => {});
            throw makeError('patch', `Decompressed data exceeds expected ${expectedRawSize} bytes.`);
          }
          out.set(chunk, total);
          total += chunk.byteLength;
        }
      }
      await writePromise;
    } catch (err) {
      await reader.cancel().catch(() => {});
      if (signal && signal.aborted) {
        throw makeError('aborted', 'Operation was aborted.');
      }
      if (err && err.code) {
        throw err;
      }
      throw makeError('patch', 'Failed to decompress gzip stream: ' + (err && err.message ? err.message : String(err)));
    }

    checkAbort(signal);
    if (total !== expectedRawSize) {
      throw makeError('patch', `Decompressed size mismatch: expected ${expectedRawSize}, got ${total}.`);
    }
    return out;
  }

  function verifyGz(gzBytes, expectedSize, expectedSha, label) {
    if (gzBytes.byteLength !== expectedSize) {
      throw makeError('patch', `${label} size mismatch: expected ${expectedSize}, got ${gzBytes.byteLength}.`);
    }
    const actualSha = sha256Hex(gzBytes);
    if (actualSha !== expectedSha.toLowerCase()) {
      throw makeError('patch', `${label} SHA-256 mismatch.`);
    }
  }

  function findRange(rangeStarts, rangeEnds, rangeCount, lba) {
    let lo = 0;
    let hi = rangeCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (lba < rangeStarts[mid]) {
        hi = mid - 1;
      } else if (lba >= rangeEnds[mid]) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  async function writeChecked(write, bytes, signal) {
    checkAbort(signal);
    try {
      await write(bytes);
    } catch (err) {
      if (signal && signal.aborted) {
        throw makeError('aborted', 'Operation was aborted.');
      }
      throw err;
    }
    checkAbort(signal);
  }

  // --- checkSource(file, manifest, { onProgress, signal }) ---
  async function checkSource(file, manifest, options) {
    const opts = options || {};
    const onProgress = opts.onProgress;
    const signal = opts.signal;

    checkAbort(signal);
    if (
      !manifest || typeof manifest !== 'object' ||
      !manifest.source || typeof manifest.source !== 'object' ||
      !Number.isInteger(manifest.source.size) || manifest.source.size < 0 ||
      typeof manifest.source.sha256 !== 'string' || manifest.source.sha256.length === 0
    ) {
      throw makeError('patch', 'Invalid source entry in manifest.');
    }

    const total = getSourceSize(file);
    if (total !== manifest.source.size) {
      throw makeError('size', `Expected ${manifest.source.size} bytes, got ${total}.`);
    }

    const Sha256 = GameVersion.Sha256;
    const sha = new Sha256();

    if (total === 0) {
      if (typeof onProgress === 'function') {
        onProgress(0, 0);
      }
    } else {
      let offset = 0;
      while (offset < total) {
        checkAbort(signal);
        const end = Math.min(offset + HASH_CHUNK_BYTES, total);
        const chunk = await readSourceRange(file, offset, end);
        checkAbort(signal);
        sha.update(chunk);
        offset = end;
        if (typeof onProgress === 'function') {
          onProgress(offset, total);
        }
      }
    }

    checkAbort(signal);
    const actualSha = sha.hex();
    if (actualSha !== manifest.source.sha256.toLowerCase()) {
      throw makeError('hash', 'Source file SHA-256 does not match.');
    }

    return { size: total, sha256: actualSha };
  }

  // --- Sealed patches ---
  // The files online are encrypted (AES-256-GCM). The key is made from sectors spread over the user's own original disc,
  // so a copied patch file cannot be read without that disc. Sizes and SHA-256 values in the manifest are of the unsealed files.
  async function unlockKey(file, manifest, usages) {
    const seal = manifest.seal;
    if (!seal || seal.v !== 1 || typeof seal.salt !== 'string' || !Number.isInteger(seal.sectors) || seal.sectors < 1) {
      throw makeError('patch', 'Unsupported patch seal.');
    }
    const total = Math.floor(manifest.source.size / SECTOR_SIZE);
    const step = Math.floor(total / seal.sectors);
    if (step < 1) {
      throw makeError('patch', 'The patch seal does not fit this disc.');
    }
    const sha = new GameVersion.Sha256();
    sha.update(toUtf8('BAG2CE patch seal 1\n' + seal.salt + '\n'));
    for (let i = 0; i < seal.sectors; i++) {
      const start = i * step * SECTOR_SIZE;
      sha.update(await readSourceRange(file, start, start + SECTOR_SIZE));
    }
    return getSubtle().importKey('raw', hexBytes(sha.hex()), 'AES-GCM', false, usages || ['decrypt']);
  }

  function getSubtle() {
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto) ||
      (typeof require === 'function' && require('crypto').webcrypto);
    if (!c || !c.subtle) {
      throw makeError('patch', 'WebCrypto is not available.');
    }
    return c.subtle;
  }

  function hexBytes(hex) {
    const out = new Uint8Array(hex.length >>> 1);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return out;
  }

  // The IV is the start of the unsealed file's SHA-256: the same key and IV are only ever used for the same content.
  function sealParams(sha256) {
    return { name: 'AES-GCM', iv: hexBytes(sha256.slice(0, 24)) };
  }

  async function unseal(key, bytes, sha256) {
    try {
      return new Uint8Array(await getSubtle().decrypt(sealParams(sha256), key, bytes));
    } catch (err) {
      throw makeError('patch', 'A patch file could not be unlocked.');
    }
  }

  // --- Core patch application ---
  async function applyCore(options, hooks) {
    const opts = options || {};
    const { source, manifest, readFile, write, onProgress, signal } = opts;

    checkAbort(signal);
    validateManifest(manifest, Boolean(hooks && hooks.requireZipFields));

    if (typeof readFile !== 'function') {
      throw makeError('patch', 'readFile callback is required.');
    }
    if (typeof write !== 'function') {
      throw makeError('patch', 'write callback is required.');
    }

    const sourceSize = getSourceSize(source);
    if (sourceSize < 0) {
      throw makeError('size', 'Invalid source file.');
    }
    const sourceSectors = Math.floor(sourceSize / SECTOR_SIZE);
    const totalSectors = manifest.output.sectors;

    // 1. Fetch, verify, and decompress table.gz
    let tableGzRaw;
    try {
      tableGzRaw = await readFile(manifest.table.file);
    } catch (err) {
      if (signal && signal.aborted) {
        throw makeError('aborted', 'Operation was aborted.');
      }
      if (err && err.code) {
        throw err;
      }
      throw makeError('patch', 'Failed to read patch table: ' + (err && err.message ? err.message : String(err)));
    }
    checkAbort(signal);

    const tableGz = normalizeBytes(tableGzRaw, 'table');
    verifyGz(tableGz, manifest.table.size, manifest.table.sha256, 'table');
    const tableBytes = await gunzip(tableGz, totalSectors * 10, signal);

    // 2. Decode and validate table columns
    const sourceLbas = new Int32Array(totalSectors);
    const subheaderBase = totalSectors * 4;
    const kindBase = totalSectors * 8;
    const reservedBase = totalSectors * 9;

    const dv = new DataView(tableBytes.buffer, tableBytes.byteOffset, tableBytes.byteLength);
    let prevSource = 0;
    for (let i = 0; i < totalSectors; i++) {
      const delta = dv.getInt32(i * 4, true);
      const val = prevSource + delta;
      if (val < -1 || val >= sourceSectors) {
        throw makeError('patch', `Source LBA out of range at sector ${i}: ${val}.`);
      }
      prevSource = val;
      sourceLbas[i] = val;

      const kind = tableBytes[kindBase + i];
      const reserved = tableBytes[reservedBase + i];
      if (reserved !== 0) {
        throw makeError('patch', `Non-zero reserved byte at sector ${i}.`);
      }
      if (kind === 0) {
        // Form 1 or Form 2 with computed EDC/ECC
      } else if (kind === 1) {
        // Form 2 with zero EDC
        if ((tableBytes[subheaderBase + i * 4 + 2] & 0x20) === 0) {
          throw makeError('patch', `Invalid kind 1 on Form 1 sector ${i}.`);
        }
      } else if (kind === 2) {
        if (val !== -1) {
          throw makeError('patch', `Raw sector ${i} must have source -1.`);
        }
      } else {
        throw makeError('patch', `Unknown sector kind ${kind} at sector ${i}.`);
      }
    }

    // 3. Piece reader with at-most-one-ahead prefetch
    const pieces = manifest.pieces;
    let pieceIndex = -1;
    let pieceData = null;
    let pieceData32 = null;
    let pieceOff = 0;
    let piecePayloads = 0;
    let prefetchIndex = -1;
    let prefetchPromise = null;

    function startPrefetch(idx) {
      if (idx >= pieces.length || (signal && signal.aborted)) {
        return;
      }
      prefetchIndex = idx;
      prefetchPromise = Promise.resolve().then(() => readFile(pieces[idx].file)).then(
        (data) => ({ ok: true, data }),
        (err) => ({ ok: false, err })
      );
    }

    async function ensurePiecePayload(payloadLen) {
      if (pieceData !== null && pieceOff < pieceData.byteLength) {
        if (pieceOff + payloadLen > pieceData.byteLength) {
          throw makeError('patch', `Piece ${pieceIndex} truncated mid-payload.`);
        }
        return;
      }

      if (pieceData !== null) {
        const prevMeta = pieces[pieceIndex];
        if (typeof prevMeta.sectors === 'number' && piecePayloads !== prevMeta.sectors) {
          throw makeError('patch', `Piece ${pieceIndex} sector count mismatch.`);
        }
        pieceData = null;
        pieceData32 = null;
      }

      while (true) {
        checkAbort(signal);
        pieceIndex++;
        if (pieceIndex >= pieces.length) {
          throw makeError('patch', 'Ran out of patch pieces before finishing output.');
        }

        const meta = pieces[pieceIndex];
        let rawGzResult;
        if (prefetchPromise !== null && prefetchIndex === pieceIndex) {
          const res = await prefetchPromise;
          prefetchPromise = null;
          prefetchIndex = -1;
          if (!res.ok) {
            if (signal && signal.aborted) {
              throw makeError('aborted', 'Operation was aborted.');
            }
            if (res.err && res.err.code) {
              throw res.err;
            }
            throw makeError('patch', `Failed to read piece ${meta.file}: ` + (res.err && res.err.message ? res.err.message : String(res.err)));
          }
          rawGzResult = res.data;
        } else {
          try {
            rawGzResult = await readFile(meta.file);
          } catch (err) {
            if (signal && signal.aborted) {
              throw makeError('aborted', 'Operation was aborted.');
            }
            if (err && err.code) {
              throw err;
            }
            throw makeError('patch', `Failed to read piece ${meta.file}: ` + (err && err.message ? err.message : String(err)));
          }
        }
        checkAbort(signal);

        const gzBytes = normalizeBytes(rawGzResult, `piece ${meta.file}`);
        verifyGz(gzBytes, meta.size, meta.sha256, `piece ${meta.file}`);
        const unpacked = await gunzip(gzBytes, meta.raw, signal);

        // Start prefetching the next piece only after this piece is verified and unpacked.
        if (pieceIndex + 1 < pieces.length) {
          startPrefetch(pieceIndex + 1);
        }

        if (unpacked.byteLength === 0) {
          if (typeof meta.sectors === 'number' && meta.sectors !== 0) {
            throw makeError('patch', `Empty piece ${pieceIndex} declares ${meta.sectors} sectors.`);
          }
          continue;
        }

        if (payloadLen > unpacked.byteLength) {
          throw makeError('patch', `Piece ${pieceIndex} is smaller than payload (${payloadLen} bytes).`);
        }

        pieceData = unpacked;
        pieceData32 = (unpacked.byteOffset & 3) === 0 && (unpacked.byteLength & 3) === 0
          ? new Uint32Array(unpacked.buffer, unpacked.byteOffset, unpacked.byteLength >>> 2)
          : null;
        pieceOff = 0;
        piecePayloads = 0;
        return;
      }
    }

    // 4. Optional pre-bin hook (for ZIP prefix)
    if (hooks && hooks.beforeBin) {
      await hooks.beforeBin();
    }

    // 5. Pre-allocate block buffers and views (zero per-sector allocations)
    const blockCap = Math.min(BLOCK_SECTORS, Math.max(1, totalSectors));
    const outBuf = new Uint8Array(blockCap * SECTOR_SIZE);
    const outBuf32 = new Uint32Array(outBuf.buffer, outBuf.byteOffset, (blockCap * SECTOR_SIZE) >>> 2);
    const sectorViews = new Array(blockCap);
    for (let i = 0; i < blockCap; i++) {
      sectorViews[i] = outBuf.subarray(i * SECTOR_SIZE, (i + 1) * SECTOR_SIZE);
    }
    const neededLbas = new Int32Array(blockCap);
    const rangeStarts = new Int32Array(blockCap);
    const rangeEnds = new Int32Array(blockCap);

    const computeEdc = DiscImage.computeEdc;
    const computeEcc = DiscImage.computeEcc;
    const outSha = new GameVersion.Sha256();
    let outCrc = 0;

    if (totalSectors === 0) {
      if (typeof onProgress === 'function') {
        onProgress(0, 0);
      }
    }

    for (let blockStart = 0; blockStart < totalSectors; blockStart += BLOCK_SECTORS) {
      checkAbort(signal);
      const blockEnd = Math.min(blockStart + BLOCK_SECTORS, totalSectors);
      const blockCount = blockEnd - blockStart;

      // Collect needed source LBAs for this block
      let neededCount = 0;
      for (let lba = blockStart; lba < blockEnd; lba++) {
        const src = sourceLbas[lba];
        if (src >= 0) {
          neededLbas[neededCount++] = src;
        }
      }

      // Sort and merge source LBAs with gaps up to MERGE_GAP_SECTORS
      let rangeCount = 0;
      let rangeBufs = null;
      let rangeBufs32 = null;
      if (neededCount > 0) {
        neededLbas.subarray(0, neededCount).sort();
        let rStart = neededLbas[0];
        let rEnd = rStart + 1;
        for (let i = 1; i < neededCount; i++) {
          const v = neededLbas[i];
          if (v < rEnd) {
            continue;
          }
          if (v - rEnd <= MERGE_GAP_SECTORS) {
            rEnd = v + 1;
          } else {
            rangeStarts[rangeCount] = rStart;
            rangeEnds[rangeCount] = rEnd;
            rangeCount++;
            rStart = v;
            rEnd = v + 1;
          }
        }
        rangeStarts[rangeCount] = rStart;
        rangeEnds[rangeCount] = rEnd;
        rangeCount++;

        rangeBufs = new Array(rangeCount);
        rangeBufs32 = new Array(rangeCount);
        for (let r = 0; r < rangeCount; r++) {
          checkAbort(signal);
          const buf = await readSourceRange(
            source,
            rangeStarts[r] * SECTOR_SIZE,
            rangeEnds[r] * SECTOR_SIZE
          );
          rangeBufs[r] = buf;
          if ((buf.byteOffset & 3) === 0 && (buf.byteLength & 3) === 0) {
            rangeBufs32[r] = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2);
          } else {
            rangeBufs32[r] = null;
          }
        }
      }

      // Rebuild each sector in this block
      for (let i = 0; i < blockCount; i++) {
        const lba = blockStart + i;
        const secOff = i * SECTOR_SIZE;
        const secOff32 = secOff >>> 2;
        const kind = tableBytes[kindBase + lba];

        if (kind === 2) {
          // Raw 2352-byte sector from new payload
          await ensurePiecePayload(SECTOR_SIZE);
          const pOff = pieceOff;
          pieceOff += SECTOR_SIZE;
          piecePayloads++;
          if (pieceData32 !== null && (pOff & 3) === 0) {
            const p32Off = pOff >>> 2;
            for (let w = 0; w < 588; w++) {
              outBuf32[secOff32 + w] = pieceData32[p32Off + w];
            }
          } else {
            for (let b = 0; b < SECTOR_SIZE; b++) {
              outBuf[secOff + b] = pieceData[pOff + b];
            }
          }
          continue;
        }

        // Sync (12 bytes)
        outBuf[secOff] = 0x00;
        outBuf[secOff + 1] = 0xFF;
        outBuf[secOff + 2] = 0xFF;
        outBuf[secOff + 3] = 0xFF;
        outBuf[secOff + 4] = 0xFF;
        outBuf[secOff + 5] = 0xFF;
        outBuf[secOff + 6] = 0xFF;
        outBuf[secOff + 7] = 0xFF;
        outBuf[secOff + 8] = 0xFF;
        outBuf[secOff + 9] = 0xFF;
        outBuf[secOff + 10] = 0xFF;
        outBuf[secOff + 11] = 0x00;

        // Address (3 bytes BCD MSF of LBA + 150) + Mode (0x02)
        writeAddressAt(outBuf, secOff + 12, lba);
        outBuf[secOff + 15] = 0x02;

        // Subheader (4 bytes written twice)
        const subOff = subheaderBase + lba * 4;
        const s0 = tableBytes[subOff];
        const s1 = tableBytes[subOff + 1];
        const s2 = tableBytes[subOff + 2];
        const s3 = tableBytes[subOff + 3];
        outBuf[secOff + 16] = s0;
        outBuf[secOff + 17] = s1;
        outBuf[secOff + 18] = s2;
        outBuf[secOff + 19] = s3;
        outBuf[secOff + 20] = s0;
        outBuf[secOff + 21] = s1;
        outBuf[secOff + 22] = s2;
        outBuf[secOff + 23] = s3;

        const isForm2 = (s2 & 0x20) !== 0;
        const payloadLen = isForm2 ? FORM2_PAYLOAD : FORM1_PAYLOAD;
        const payloadWords = payloadLen >>> 2;
        const dstWordOff = secOff32 + 6; // DATA_OFFSET (24) / 4 = 6
        const srcLba = sourceLbas[lba];

        if (srcLba >= 0) {
          const rIdx = findRange(rangeStarts, rangeEnds, rangeCount, srcLba);
          const relSec = srcLba - rangeStarts[rIdx];
          const srcByteOff = relSec * SECTOR_SIZE + DATA_OFFSET;
          const r32 = rangeBufs32[rIdx];
          if (r32 !== null) {
            const srcWordOff = srcByteOff >>> 2;
            for (let w = 0; w < payloadWords; w++) {
              outBuf32[dstWordOff + w] = r32[srcWordOff + w];
            }
          } else {
            const rBuf = rangeBufs[rIdx];
            for (let b = 0; b < payloadLen; b++) {
              outBuf[secOff + DATA_OFFSET + b] = rBuf[srcByteOff + b];
            }
          }
        } else {
          await ensurePiecePayload(payloadLen);
          const pOff = pieceOff;
          pieceOff += payloadLen;
          piecePayloads++;
          if (pieceData32 !== null && (pOff & 3) === 0) {
            const p32Off = pOff >>> 2;
            for (let w = 0; w < payloadWords; w++) {
              outBuf32[dstWordOff + w] = pieceData32[p32Off + w];
            }
          } else {
            for (let b = 0; b < payloadLen; b++) {
              outBuf[secOff + DATA_OFFSET + b] = pieceData[pOff + b];
            }
          }
        }

        // EDC / ECC
        if (!isForm2) {
          // Form 1: EDC over 16..2071 (2056 bytes), ECC with address bytes taken as zero
          const edc = computeEdc(outBuf, secOff + SUBHEADER_OFFSET, FORM1_PAYLOAD + 8);
          writeU32LE(outBuf, secOff + FORM1_EDC_OFFSET, edc);
          computeEcc(sectorViews[i]);
        } else if (kind === 1) {
          // Form 2 with zero EDC
          outBuf[secOff + FORM2_EDC_OFFSET] = 0;
          outBuf[secOff + FORM2_EDC_OFFSET + 1] = 0;
          outBuf[secOff + FORM2_EDC_OFFSET + 2] = 0;
          outBuf[secOff + FORM2_EDC_OFFSET + 3] = 0;
        } else {
          // Form 2 with computed EDC over 16..2347 (2332 bytes)
          const edc = computeEdc(outBuf, secOff + SUBHEADER_OFFSET, FORM2_PAYLOAD + 8);
          writeU32LE(outBuf, secOff + FORM2_EDC_OFFSET, edc);
        }
      }

      const blockBytes = blockCount * SECTOR_SIZE;
      outCrc = crc32Update(outCrc, outBuf, 0, blockBytes);
      outSha.update(outBuf.subarray(0, blockBytes));

      // Pass an independent copy of the block so writers that retain chunks stay safe.
      await writeChecked(write, outBuf.slice(0, blockBytes), signal);

      if (typeof onProgress === 'function') {
        onProgress(blockEnd, totalSectors);
      }
    }

    // 6. Verify all pieces were fully consumed
    if (pieceData !== null) {
      if (pieceOff !== pieceData.byteLength) {
        throw makeError('patch', `Unconsumed bytes left in piece ${pieceIndex}.`);
      }
      const lastMeta = pieces[pieceIndex];
      if (typeof lastMeta.sectors === 'number' && piecePayloads !== lastMeta.sectors) {
        throw makeError('patch', `Piece ${pieceIndex} sector count mismatch.`);
      }
      pieceData = null;
      pieceData32 = null;
    }
    if (pieceIndex + 1 < pieces.length) {
      for (let idx = pieceIndex + 1; idx < pieces.length; idx++) {
        if (pieces[idx].raw !== 0 || (typeof pieces[idx].sectors === 'number' && pieces[idx].sectors !== 0)) {
          throw makeError('patch', `Unused patch piece at index ${idx}.`);
        }
      }
    }

    // 7. Verify output CRC32 and SHA-256
    const expectedCrc = manifest.output.crc32 >>> 0;
    const actualSha = outSha.hex();
    if (outCrc !== expectedCrc || actualSha !== manifest.output.sha256.toLowerCase()) {
      throw makeError('output', 'Patched output verification failed (CRC32 or SHA-256 mismatch).');
    }

    // 8. Optional post-bin hook (for ZIP central directory)
    if (hooks && hooks.afterBin) {
      await hooks.afterBin();
    }

    return {
      size: manifest.output.size,
      sectors: totalSectors,
      crc32: outCrc,
      sha256: actualSha,
    };
  }

  async function apply(options) {
    return applyCore(options, null);
  }

  // --- ZIP helpers ---
  function buildLocalHeader(nameBytes, size, crc) {
    const buf = new Uint8Array(30 + nameBytes.byteLength);
    writeU32LE(buf, 0, 0x04034B50);
    writeU16LE(buf, 4, ZIP_VERSION);
    writeU16LE(buf, 6, ZIP_FLAG_UTF8);
    writeU16LE(buf, 8, 0); // STORED
    writeU16LE(buf, 10, ZIP_DOS_TIME);
    writeU16LE(buf, 12, ZIP_DOS_DATE);
    writeU32LE(buf, 14, crc >>> 0);
    writeU32LE(buf, 18, size >>> 0);
    writeU32LE(buf, 22, size >>> 0);
    writeU16LE(buf, 26, nameBytes.byteLength);
    writeU16LE(buf, 28, 0);
    buf.set(nameBytes, 30);
    return buf;
  }

  function buildCentralHeader(nameBytes, size, crc, localHeaderOffset) {
    const buf = new Uint8Array(46 + nameBytes.byteLength);
    writeU32LE(buf, 0, 0x02014B50);
    writeU16LE(buf, 4, ZIP_VERSION);
    writeU16LE(buf, 6, ZIP_VERSION);
    writeU16LE(buf, 8, ZIP_FLAG_UTF8);
    writeU16LE(buf, 10, 0); // STORED
    writeU16LE(buf, 12, ZIP_DOS_TIME);
    writeU16LE(buf, 14, ZIP_DOS_DATE);
    writeU32LE(buf, 16, crc >>> 0);
    writeU32LE(buf, 20, size >>> 0);
    writeU32LE(buf, 24, size >>> 0);
    writeU16LE(buf, 28, nameBytes.byteLength);
    writeU16LE(buf, 30, 0);
    writeU16LE(buf, 32, 0);
    writeU16LE(buf, 34, 0);
    writeU16LE(buf, 36, 0);
    writeU32LE(buf, 38, 0);
    writeU32LE(buf, 42, localHeaderOffset >>> 0);
    buf.set(nameBytes, 46);
    return buf;
  }

  function buildEocd(entryCount, cdSize, cdOffset) {
    const buf = new Uint8Array(22);
    writeU32LE(buf, 0, 0x06054B50);
    writeU16LE(buf, 4, 0);
    writeU16LE(buf, 6, 0);
    writeU16LE(buf, 8, entryCount);
    writeU16LE(buf, 10, entryCount);
    writeU32LE(buf, 12, cdSize >>> 0);
    writeU32LE(buf, 16, cdOffset >>> 0);
    writeU16LE(buf, 20, 0);
    return buf;
  }

  function zipSize(manifest) {
    validateManifest(manifest, true);
    const cueNameBytes = toUtf8(manifest.output.cue);
    const cueDataBytes = toUtf8(manifest.output.cueText);
    const binNameBytes = toUtf8(manifest.output.bin);
    const binSize = manifest.output.size;
    return (
      30 + cueNameBytes.byteLength + cueDataBytes.byteLength +
      30 + binNameBytes.byteLength + binSize +
      46 + cueNameBytes.byteLength +
      46 + binNameBytes.byteLength +
      22
    );
  }

  async function applyToZip(options) {
    const opts = options || {};
    const { manifest, write, signal } = opts;

    checkAbort(signal);
    validateManifest(manifest, true);

    const cueNameBytes = toUtf8(manifest.output.cue);
    const cueDataBytes = toUtf8(manifest.output.cueText);
    const cueSize = cueDataBytes.byteLength;
    const cueCrc = crc32Bytes(cueDataBytes);

    const binNameBytes = toUtf8(manifest.output.bin);
    const binSize = manifest.output.size;
    const binCrc = manifest.output.crc32 >>> 0;

    const cueLocalHeader = buildLocalHeader(cueNameBytes, cueSize, cueCrc);
    const binLocalOffset = cueLocalHeader.byteLength + cueSize;
    const binLocalHeader = buildLocalHeader(binNameBytes, binSize, binCrc);

    const prefix = new Uint8Array(cueLocalHeader.byteLength + cueSize + binLocalHeader.byteLength);
    prefix.set(cueLocalHeader, 0);
    prefix.set(cueDataBytes, cueLocalHeader.byteLength);
    prefix.set(binLocalHeader, cueLocalHeader.byteLength + cueSize);

    const cdOffset = prefix.byteLength + binSize;
    const cueCd = buildCentralHeader(cueNameBytes, cueSize, cueCrc, 0);
    const binCd = buildCentralHeader(binNameBytes, binSize, binCrc, binLocalOffset);
    const cdSize = cueCd.byteLength + binCd.byteLength;
    const eocd = buildEocd(2, cdSize, cdOffset);

    const suffix = new Uint8Array(cdSize + eocd.byteLength);
    suffix.set(cueCd, 0);
    suffix.set(binCd, cueCd.byteLength);
    suffix.set(eocd, cdSize);

    const totalZipSize = cdOffset + suffix.byteLength;

    await applyCore(opts, {
      requireZipFields: true,
      async beforeBin() {
        await writeChecked(write, prefix, signal);
      },
      async afterBin() {
        await writeChecked(write, suffix, signal);
      },
    });

    return { size: totalZipSize };
  }

  return {
    checkSource,
    apply,
    applyToZip,
    zipSize,
    unlockKey,
    unseal,
    sealParams,
  };
});
