/*
 * Bust a Groove 2 (PS1) BPE_ stream codec (Philip Gage's 1994 Byte Pair Encoding).
 *
 * Pure JS, no DOM. Works in Node (CommonJS) and browsers (global BpeCodec).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BpeCodec = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAGIC_0 = 0x42; // 'B'
  const MAGIC_1 = 0x50; // 'P'
  const MAGIC_2 = 0x45; // 'E'
  const MAGIC_3 = 0x5F; // '_'
  const HEADER_BYTES = 8;
  const MAX_BLOCK_PACKED = 65535;
  const MAX_DECODE_BYTES = 256 * 1024 * 1024;

  // Global search profiles tuned for 4-bit/8-bit PS1 graphics and general data.
  const GLOBAL_PROFILES = Object.freeze([
    Object.freeze({ maxBlock: 8192, maxChars: 200, minCount: 3 }),
    Object.freeze({ maxBlock: 16384, maxChars: 200, minCount: 3 }),
    Object.freeze({ maxBlock: 32768, maxChars: 224, minCount: 3 }),
    Object.freeze({ maxBlock: 4096, maxChars: 184, minCount: 3 }),
    Object.freeze({ maxBlock: 16384, maxChars: 216, minCount: 4 }),
  ]);

  const ADAPTIVE_CHAR_LIMITS = Object.freeze([176, 192, 208, 224, 240, 255]);
  const ADAPTIVE_LENGTHS = Object.freeze([2048, 4096, 8192, 16384, 32768, 65535]);

  function assertUint8Array(value, name) {
    if (!(value instanceof Uint8Array)) {
      throw new TypeError(`${name} must be a Uint8Array.`);
    }
  }

  function readU32BE(bytes, offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>> 0
    );
  }

  function writeHeader(out, totalSize) {
    out[0] = MAGIC_0;
    out[1] = MAGIC_1;
    out[2] = MAGIC_2;
    out[3] = MAGIC_3;
    out[4] = (totalSize >>> 24) & 0xFF;
    out[5] = (totalSize >>> 16) & 0xFF;
    out[6] = (totalSize >>> 8) & 0xFF;
    out[7] = totalSize & 0xFF;
  }

  function parseStream(stream, wantOutput) {
    assertUint8Array(stream, 'stream');
    if (stream.length < HEADER_BYTES) {
      throw new Error(`Truncated BPE_ stream: need at least ${HEADER_BYTES} bytes, got ${stream.length}.`);
    }
    if (
      stream[0] !== MAGIC_0 ||
      stream[1] !== MAGIC_1 ||
      stream[2] !== MAGIC_2 ||
      stream[3] !== MAGIC_3
    ) {
      throw new Error('Not a BPE_ stream: bad magic.');
    }

    const total = readU32BE(stream, 4);
    if (total < HEADER_BYTES) {
      throw new Error(`Invalid BPE_ header size: ${total} (minimum is ${HEADER_BYTES}).`);
    }
    if (total > stream.length) {
      throw new Error(`Truncated BPE_ stream: header size ${total} exceeds buffer length ${stream.length}.`);
    }

    const left = new Uint8Array(256);
    const right = new Uint8Array(256);
    const state = new Uint8Array(256);
    const expLen = new Float64Array(256);
    const stack = wantOutput ? new Uint8Array(512) : null;
    const blockList = [];
    const chunks = wantOutput ? [] : null;

    function getExpLen(sym) {
      const st = state[sym];
      if (st === 2) return expLen[sym];
      if (st === 1) {
        throw new Error('Corrupt BPE_ pair table: cycle detected.');
      }
      const l = left[sym];
      if (l === sym) {
        state[sym] = 2;
        expLen[sym] = 1;
        return 1;
      }
      state[sym] = 1;
      const len = getExpLen(l) + getExpLen(right[sym]);
      if (len > MAX_DECODE_BYTES) {
        throw new Error('Corrupt BPE_ pair table: expanded size exceeds safety limit.');
      }
      state[sym] = 2;
      expLen[sym] = len;
      return len;
    }

    let pos = HEADER_BYTES;
    let totalOut = 0;

    while (pos < total) {
      const blockStart = pos;
      for (let i = 0; i < 256; i++) {
        left[i] = i;
        right[i] = 0;
        state[i] = 0;
      }

      let c = 0;
      while (true) {
        if (pos >= total) {
          throw new Error(`Truncated BPE_ pair table at offset ${pos}.`);
        }
        let count = stream[pos++];
        if (count > 127) {
          c += count - 127;
          count = 0;
          if (c > 256) {
            throw new Error(`Corrupt BPE_ pair table at offset ${pos - 1}: code index exceeds 256.`);
          }
        }
        if (c === 256) break;

        for (let i = 0; i <= count; i++) {
          if (c >= 256) {
            throw new Error(`Corrupt BPE_ pair table at offset ${pos}: code index exceeds 256.`);
          }
          if (pos >= total) {
            throw new Error(`Truncated BPE_ pair table at offset ${pos}.`);
          }
          const l = stream[pos++];
          left[c] = l;
          if (c !== l) {
            if (pos >= total) {
              throw new Error(`Truncated BPE_ pair table at offset ${pos}.`);
            }
            right[c] = stream[pos++];
          }
          c++;
        }
        if (c === 256) break;
      }

      if (pos + 2 > total) {
        throw new Error(`Truncated BPE_ block size at offset ${pos}.`);
      }
      const size = (stream[pos] << 8) | stream[pos + 1];
      pos += 2;
      const end = pos + size;
      if (end > total) {
        throw new Error(
          `Truncated BPE_ block data at offset ${pos}: block size ${size} exceeds total ${total}.`
        );
      }

      let blockOutLen = 0;
      for (let i = pos; i < end; i++) {
        blockOutLen += getExpLen(stream[i]);
        if (totalOut + blockOutLen > MAX_DECODE_BYTES) {
          throw new Error('Corrupt BPE_ stream: decoded size exceeds safety limit.');
        }
      }

      if (wantOutput) {
        const blockOut = new Uint8Array(blockOutLen);
        let outPos = 0;
        let sp = 0;
        let r = pos;
        while (r < end || sp > 0) {
          const b = sp > 0 ? stack[--sp] : stream[r++];
          const l = left[b];
          if (b === l) {
            blockOut[outPos++] = b;
          } else {
            stack[sp++] = right[b];
            stack[sp++] = l;
          }
        }
        chunks.push(blockOut);
      }

      blockList.push({
        start: blockStart,
        end,
        outStart: totalOut,
        outEnd: totalOut + blockOutLen,
      });

      totalOut += blockOutLen;
      pos = end;
    }

    if (pos !== total) {
      throw new Error(`BPE_ stream ended at ${pos}, header says ${total}.`);
    }

    if (!wantOutput) {
      return blockList;
    }

    const out = new Uint8Array(totalOut);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  function decode(bytes) {
    return parseStream(bytes, true);
  }

  function blocks(stream) {
    return parseStream(stream, false);
  }

  // Reusable scratch buffers for fast, allocation-light BPE compression.
  function createWorkspace() {
    return {
      buf: new Uint8Array(MAX_BLOCK_PACKED),
      counts: new Int32Array(65536),
      touched: new Uint16Array(65536),
      inTouched: new Uint8Array(65536),
      used: new Uint8Array(256),
      left: new Uint8Array(256),
      right: new Uint8Array(256),
      isPair: new Uint8Array(256),
      dpCost: new Int32Array(257),
      dpType: new Uint8Array(256),
      dpLen: new Uint8Array(256),
    };
  }

  // Minimum-size RLE encoding of a 256-entry pair table via exact DP.
  function encodePairTable(ws) {
    const isPair = ws.isPair;
    const left = ws.left;
    const right = ws.right;
    const dpCost = ws.dpCost;
    const dpType = ws.dpType;
    const dpLen = ws.dpLen;

    dpCost[256] = 0;
    for (let c = 255; c >= 0; c--) {
      let bestCost = 0x7FFFFFFF;
      let bestType = 0;
      let bestLen = 1;

      // Option 0: literal/pair run of length 1..128.
      const maxRun = Math.min(128, 256 - c);
      let runEntryBytes = 0;
      for (let len = 1; len <= maxRun; len++) {
        runEntryBytes += isPair[c + len - 1] ? 2 : 1;
        const cost = 1 + runEntryBytes + dpCost[c + len];
        if (cost < bestCost) {
          bestCost = cost;
          bestType = 0;
          bestLen = len;
        }
      }

      // Option 1: skip s identity entries (1..128), followed by 1 entry unless c + s === 256.
      const maxSkip = Math.min(128, 256 - c);
      for (let s = 1; s <= maxSkip; s++) {
        if (isPair[c + s - 1]) break;
        const next = c + s;
        let cost;
        if (next === 256) {
          cost = 1;
        } else {
          cost = 1 + (isPair[next] ? 2 : 1) + dpCost[next + 1];
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestType = 1;
          bestLen = s;
        }
      }

      dpCost[c] = bestCost;
      dpType[c] = bestType;
      dpLen[c] = bestLen;
    }

    const table = new Uint8Array(dpCost[0]);
    let outPos = 0;
    let c = 0;
    while (c < 256) {
      const type = dpType[c];
      const len = dpLen[c];
      if (type === 0) {
        table[outPos++] = len - 1;
        for (let i = 0; i < len; i++) {
          if (isPair[c]) {
            table[outPos++] = left[c];
            table[outPos++] = right[c];
          } else {
            table[outPos++] = c;
          }
          c++;
        }
      } else {
        table[outPos++] = 127 + len;
        c += len;
        if (c === 256) break;
        if (isPair[c]) {
          table[outPos++] = left[c];
          table[outPos++] = right[c];
        } else {
          table[outPos++] = c;
        }
        c++;
      }
    }
    return table;
  }

  function makeLiteralBlock(input, start, end) {
    const len = end - start;
    const block = new Uint8Array(5 + len);
    // Optimal 0-pair table: skip 128 (0xFF), literal 128 (0x80), skip 127 (0xFE).
    block[0] = 0xFF;
    block[1] = 0x80;
    block[2] = 0xFE;
    block[3] = (len >>> 8) & 0xFF;
    block[4] = len & 0xFF;
    block.set(input.subarray(start, end), 5);
    return block;
  }

  // Order unused codes by longest contiguous run first to minimize pair-table RLE overhead.
  function collectUnusedCodes(used) {
    const runs = [];
    let i = 0;
    while (i < 256) {
      if (used[i]) {
        i++;
        continue;
      }
      const runStart = i;
      while (i < 256 && !used[i]) i++;
      runs.push({ start: runStart, len: i - runStart });
    }
    runs.sort((a, b) => b.len - a.len || a.start - b.start);
    const unused = [];
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      for (let k = 0; k < run.len; k++) {
        unused.push(run.start + k);
      }
    }
    return unused;
  }

  function compressBlock(input, start, end, minCount, ws) {
    const origLen = end - start;
    if (origLen <= 0) return new Uint8Array(0);
    if (origLen > MAX_BLOCK_PACKED) {
      throw new RangeError(`Block length ${origLen} exceeds maximum ${MAX_BLOCK_PACKED}.`);
    }

    const buf = ws.buf;
    const used = ws.used;
    const counts = ws.counts;
    const touched = ws.touched;
    const inTouched = ws.inTouched;
    const left = ws.left;
    const right = ws.right;
    const isPair = ws.isPair;

    used.fill(0);
    for (let i = 0; i < origLen; i++) {
      const b = input[start + i];
      buf[i] = b;
      used[b] = 1;
    }

    const unused = collectUnusedCodes(used);
    if (unused.length === 0 || origLen < 4) {
      return makeLiteralBlock(input, start, end);
    }

    isPair.fill(0);
    let len = origLen;
    let touchedLen = 0;
    let prevPair = -1;

    for (let i = 0; i < len - 1; i++) {
      const a = buf[i];
      const b = buf[i + 1];
      const p = (a << 8) | b;
      if (a === b && p === prevPair) {
        prevPair = -1;
        continue;
      }
      prevPair = p;
      if (!inTouched[p]) {
        inTouched[p] = 1;
        touched[touchedLen++] = p;
      }
      counts[p]++;
    }

    let pairsUsed = 0;
    for (let u = 0; u < unused.length; u++) {
      let bestP = -1;
      let bestC = minCount - 1;
      for (let i = 0; i < touchedLen; i++) {
        const p = touched[i];
        const c = counts[p];
        if (c > bestC) {
          bestC = c;
          bestP = p;
        }
      }
      if (bestP === -1) break;

      const code = unused[u];
      const a = bestP >>> 8;
      const b = bestP & 0xFF;

      left[code] = a;
      right[code] = b;
      isPair[code] = 1;
      pairsUsed++;

      for (let i = 0; i < touchedLen; i++) {
        const p = touched[i];
        counts[p] = 0;
        inTouched[p] = 0;
      }
      touchedLen = 0;

      // Single-pass in-place replacement fused with pair recounting.
      let w = 0;
      let prevByte = -1;
      prevPair = -1;
      for (let r = 0; r < len; r++) {
        let cur;
        if (r + 1 < len && buf[r] === a && buf[r + 1] === b) {
          cur = code;
          r++;
        } else {
          cur = buf[r];
        }
        buf[w++] = cur;
        if (prevByte !== -1) {
          const p = (prevByte << 8) | cur;
          if (prevByte === cur && p === prevPair) {
            prevPair = -1;
          } else {
            prevPair = p;
            if (!inTouched[p]) {
              inTouched[p] = 1;
              touched[touchedLen++] = p;
            }
            counts[p]++;
          }
        }
        prevByte = cur;
      }
      len = w;
      if (len < 4) break;
    }

    for (let i = 0; i < touchedLen; i++) {
      const p = touched[i];
      counts[p] = 0;
      inTouched[p] = 0;
    }

    if (pairsUsed === 0) {
      return makeLiteralBlock(input, start, end);
    }

    const table = encodePairTable(ws);
    const totalBlockLen = table.length + 2 + len;
    if (totalBlockLen >= 5 + origLen) {
      return makeLiteralBlock(input, start, end);
    }

    const block = new Uint8Array(totalBlockLen);
    block.set(table, 0);
    block[table.length] = (len >>> 8) & 0xFF;
    block[table.length + 1] = len & 0xFF;
    block.set(buf.subarray(0, len), table.length + 2);
    return block;
  }

  function concatChunks(chunks, totalLen) {
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  function encodeSpanWithProfile(input, start, end, profile, ws) {
    const chunks = [];
    let totalLen = 0;
    let pos = start;
    const used = ws.used;

    while (pos < end) {
      let blockEnd = Math.min(pos + profile.maxBlock, end);
      if (profile.maxChars < 256) {
        used.fill(0);
        let distinct = 0;
        for (let i = pos; i < blockEnd; i++) {
          const b = input[i];
          if (!used[b]) {
            if (distinct >= profile.maxChars) {
              blockEnd = i;
              break;
            }
            used[b] = 1;
            distinct++;
          }
        }
      }
      const blk = compressBlock(input, pos, blockEnd, profile.minCount, ws);
      chunks.push(blk);
      totalLen += blk.length;
      pos = blockEnd;
    }

    return concatChunks(chunks, totalLen);
  }

  function encodeSpanAdaptive(input, start, end, ws) {
    const chunks = [];
    let totalLen = 0;
    let pos = start;
    const used = ws.used;

    while (pos < end) {
      const limit = Math.min(pos + MAX_BLOCK_PACKED, end);
      const candidates = [];

      // Collect candidate block ends from distinct-byte thresholds.
      used.fill(0);
      let distinct = 0;
      let nextLimitIdx = 0;
      for (let i = pos; i < limit; i++) {
        const b = input[i];
        if (!used[b]) {
          used[b] = 1;
          distinct++;
          while (
            nextLimitIdx < ADAPTIVE_CHAR_LIMITS.length &&
            distinct > ADAPTIVE_CHAR_LIMITS[nextLimitIdx]
          ) {
            if (i > pos) candidates.push(i);
            nextLimitIdx++;
          }
        }
      }

      // Add fixed-length candidates and the remaining tail.
      for (let k = 0; k < ADAPTIVE_LENGTHS.length; k++) {
        const cand = pos + ADAPTIVE_LENGTHS[k];
        if (cand < limit) {
          candidates.push(cand);
        }
      }
      candidates.push(limit);

      // Sort and deduplicate nearby candidates (within 128 bytes) to keep search fast.
      candidates.sort((a, b) => a - b);
      const unique = [];
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (c <= pos) continue;
        if (unique.length === 0 || c === limit || c - unique[unique.length - 1] >= 128) {
          unique.push(c);
        }
      }

      let bestBlock = null;
      let bestEnd = limit;
      let bestRatio = Infinity;

      for (let i = 0; i < unique.length; i++) {
        const candEnd = unique[i];
        const rawLen = candEnd - pos;
        let blk = compressBlock(input, pos, candEnd, 3, ws);
        if (rawLen <= 16384) {
          const blk4 = compressBlock(input, pos, candEnd, 4, ws);
          if (blk4.length < blk.length) blk = blk4;
        }
        const ratio = blk.length / rawLen;
        if (ratio < bestRatio || (ratio === bestRatio && candEnd > bestEnd)) {
          bestRatio = ratio;
          bestBlock = blk;
          bestEnd = candEnd;
        }
      }

      chunks.push(bestBlock);
      totalLen += bestBlock.length;
      pos = bestEnd;
    }

    return concatChunks(chunks, totalLen);
  }

  // Try global profiles and adaptive block-end search on input[start..end], stopping early if <= maxSpanBytes.
  function encodeSpanTight(input, start, end, maxSpanBytes, ws, reportStep) {
    if (end <= start) return new Uint8Array(0);

    let best = null;
    for (let i = 0; i < GLOBAL_PROFILES.length; i++) {
      const candidate = encodeSpanWithProfile(input, start, end, GLOBAL_PROFILES[i], ws);
      if (!best || candidate.length < best.length) {
        best = candidate;
      }
      if (reportStep) reportStep();
      if (maxSpanBytes > 0 && best.length <= maxSpanBytes) {
        return best;
      }
    }

    const adaptive = encodeSpanAdaptive(input, start, end, ws);
    if (!best || adaptive.length < best.length) {
      best = adaptive;
    }
    if (reportStep) reportStep();
    return best;
  }

  function slicesEqual(a, aStart, b, bStart, len) {
    for (let i = 0; i < len; i++) {
      if (a[aStart + i] !== b[bStart + i]) return false;
    }
    return true;
  }

  function encodeWithOriginal(bytes, original, maxBytes, onProgress, ws) {
    if (!original || typeof original !== 'object') {
      throw new TypeError('options.original must be an object with { stream, bytes }.');
    }
    const origStream = original.stream;
    assertUint8Array(origStream, 'options.original.stream');
    const origBlocks = blocks(origStream);
    const origBytes =
      original.bytes !== undefined && original.bytes !== null
        ? original.bytes
        : decode(origStream);
    assertUint8Array(origBytes, 'options.original.bytes');

    const expectedOrigLen = origBlocks.length > 0 ? origBlocks[origBlocks.length - 1].outEnd : 0;
    if (origBytes.length !== expectedOrigLen) {
      throw new Error(
        `options.original.bytes length (${origBytes.length}) does not match decoded stream length (${expectedOrigLen}).`
      );
    }

    const segments = [];
    let reusedBytes = HEADER_BYTES;
    let dirtySpanCount = 0;

    if (bytes.length === origBytes.length) {
      let dirtyStart = -1;
      let dirtyEnd = -1;
      for (let i = 0; i < origBlocks.length; i++) {
        const blk = origBlocks[i];
        const blkOutLen = blk.outEnd - blk.outStart;
        if (slicesEqual(bytes, blk.outStart, origBytes, blk.outStart, blkOutLen)) {
          if (dirtyStart !== -1) {
            segments.push({ reuse: false, start: dirtyStart, end: dirtyEnd });
            dirtySpanCount++;
            dirtyStart = -1;
          }
          const slice = origStream.subarray(blk.start, blk.end);
          segments.push({ reuse: true, data: slice });
          reusedBytes += slice.length;
        } else {
          if (dirtyStart === -1) dirtyStart = blk.outStart;
          dirtyEnd = blk.outEnd;
        }
      }
      if (dirtyStart !== -1) {
        segments.push({ reuse: false, start: dirtyStart, end: dirtyEnd });
        dirtySpanCount++;
      }
    } else {
      let prefixCount = 0;
      let prefixOutEnd = 0;
      while (prefixCount < origBlocks.length) {
        const blk = origBlocks[prefixCount];
        if (blk.outEnd > bytes.length) break;
        if (!slicesEqual(bytes, blk.outStart, origBytes, blk.outStart, blk.outEnd - blk.outStart)) {
          break;
        }
        prefixOutEnd = blk.outEnd;
        prefixCount++;
      }

      const delta = bytes.length - origBytes.length;
      const suffixBlocks = [];
      let suffixOutStart = bytes.length;
      for (let i = origBlocks.length - 1; i >= prefixCount; i--) {
        const blk = origBlocks[i];
        const newStart = blk.outStart + delta;
        const newEnd = blk.outEnd + delta;
        if (newStart < prefixOutEnd) break;
        if (!slicesEqual(bytes, newStart, origBytes, blk.outStart, blk.outEnd - blk.outStart)) {
          break;
        }
        suffixBlocks.push(blk);
        suffixOutStart = newStart;
      }
      suffixBlocks.reverse();

      for (let i = 0; i < prefixCount; i++) {
        const blk = origBlocks[i];
        const slice = origStream.subarray(blk.start, blk.end);
        segments.push({ reuse: true, data: slice });
        reusedBytes += slice.length;
      }
      if (suffixOutStart > prefixOutEnd) {
        segments.push({ reuse: false, start: prefixOutEnd, end: suffixOutStart });
        dirtySpanCount++;
      }
      for (let i = 0; i < suffixBlocks.length; i++) {
        const blk = suffixBlocks[i];
        const slice = origStream.subarray(blk.start, blk.end);
        segments.push({ reuse: true, data: slice });
        reusedBytes += slice.length;
      }
    }

    const strategiesPerSpan = GLOBAL_PROFILES.length + 1;
    const totalSteps = Math.max(1, dirtySpanCount * strategiesPerSpan);
    let doneSteps = 0;
    if (onProgress) onProgress(0, totalSteps);

    const outChunks = [];
    let bodyLen = 0;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.reuse) {
        outChunks.push(seg.data);
        bodyLen += seg.data.length;
      } else {
        const spanBudget =
          dirtySpanCount === 1 && maxBytes > 0 ? Math.max(0, maxBytes - reusedBytes) : 0;
        const packed = encodeSpanTight(bytes, seg.start, seg.end, spanBudget, ws, () => {
          doneSteps++;
          if (onProgress) onProgress(Math.min(doneSteps, totalSteps), totalSteps);
        });
        outChunks.push(packed);
        bodyLen += packed.length;
      }
    }

    const totalSize = HEADER_BYTES + bodyLen;
    const out = new Uint8Array(totalSize);
    writeHeader(out, totalSize);
    let offset = HEADER_BYTES;
    for (let i = 0; i < outChunks.length; i++) {
      out.set(outChunks[i], offset);
      offset += outChunks[i].length;
    }

    if (onProgress) onProgress(totalSteps, totalSteps);
    return out;
  }

  function encode(bytes, options) {
    assertUint8Array(bytes, 'bytes');
    const opts = options && typeof options === 'object' ? options : {};
    const maxBytes =
      typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
        ? Math.floor(opts.maxBytes)
        : 0;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    if (bytes.length === 0) {
      if (onProgress) {
        onProgress(0, 1);
        onProgress(1, 1);
      }
      const empty = new Uint8Array(HEADER_BYTES);
      writeHeader(empty, HEADER_BYTES);
      return empty;
    }

    const ws = createWorkspace();

    if (opts.original !== undefined && opts.original !== null) {
      const reused = encodeWithOriginal(bytes, opts.original, maxBytes, onProgress, ws);
      if (maxBytes === 0 || reused.length <= maxBytes) return reused;
      // The kept blocks leave too little room: pack everything again.
      const repacked = encode(bytes, { maxBytes, onProgress });
      return repacked.length < reused.length ? repacked : reused;
    }

    const totalSteps = GLOBAL_PROFILES.length + 1;
    let doneSteps = 0;
    if (onProgress) onProgress(0, totalSteps);

    const bodyBudget = maxBytes > HEADER_BYTES ? maxBytes - HEADER_BYTES : 0;
    const body = encodeSpanTight(bytes, 0, bytes.length, bodyBudget, ws, () => {
      doneSteps++;
      if (onProgress) onProgress(doneSteps, totalSteps);
    });

    const totalSize = HEADER_BYTES + body.length;
    const out = new Uint8Array(totalSize);
    writeHeader(out, totalSize);
    out.set(body, HEADER_BYTES);

    if (onProgress && doneSteps < totalSteps) {
      onProgress(totalSteps, totalSteps);
    }
    return out;
  }

  return {
    decode,
    encode,
    blocks,
  };
});
