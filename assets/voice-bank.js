/* PS1 SEDT/VAB voice bank parser, encoder, and replacer for BAG2. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceBank = api;
})(globalThis, function (root) {
  'use strict';

  const SPU_RATE = 44100;
  const FILTERS = [
    [0, 0],
    [60, 0],
    [115, -52],
    [98, -55],
    [122, -60],
  ];

  const WINNER_IDS = new Set([
    0x0f03, 0x1007, 0x110b, 0x1208, 0x130b, 0x140a, 0x1508,
    0x1609, 0x1709, 0x1813, 0x1909, 0x1a07, 0x1b06,
    0x1c03, 0x1d08, 0x1e07, 0x1f08, 0x2006, 0x2106,
    0x2304, 0x2404, 0x2504, 0x2607, 0x2705, 0x2803,
    0x2906, 0x2a05, 0x2b05, 0x2c03, 0x2d01, 0x2e07,
    0x2f07, 0x34f7,
  ]);

  function toU8(input, label) {
    if (input instanceof Uint8Array) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error((label || 'input') + ': expected Uint8Array');
  }

  function viewOf(u8) {
    return new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  }

  function tagAt(u8, off) {
    return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  }

  function sameBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function noteFromWord(w) {
    const masked = w & 0x3fff;
    return (masked >> 7) + (masked & 127) / 128;
  }

  function playbackRate(note, centre, fine) {
    return SPU_RATE * Math.pow(2, (note - (centre + fine / 128)) / 12);
  }

  function sampleStats(sampleBytes) {
    if (sampleBytes.length % 16 !== 0) {
      throw new Error('Incomplete SPU ADPCM block.');
    }
    let loops = false;
    let blocks = 0;
    for (let pos = 0; pos < sampleBytes.length; pos += 16) {
      const flags = sampleBytes[pos + 1];
      blocks++;
      if ((flags & 2) !== 0 && (flags & 1) === 0) loops = true;
      if ((flags & 1) !== 0) break;
    }
    return { loops, pcmSamples: blocks * 28 };
  }

  function parse(bytes) {
    const u8 = toU8(bytes, 'parse');
    if (u8.length < 8) throw new Error('SEDT buffer too short.');
    if (tagAt(u8, 0) !== 'SEDT') throw new Error('Expected SEDT header.');
    const dv = viewOf(u8);
    const nOff = dv.getUint32(4, true);
    if (nOff !== 3 && nOff !== 6) {
      throw new Error('Expected 3 or 6 SEDT offsets, got ' + nOff + '.');
    }
    const headerStart = 8 + 4 * nOff;
    if (u8.length < headerStart) throw new Error('Truncated SEDT offset table.');
    const offsets = new Array(nOff);
    for (let i = 0; i < nOff; i++) {
      offsets[i] = dv.getUint32(8 + 4 * i, true);
    }
    if (offsets[0] !== headerStart) {
      throw new Error('First SEDT offset must be ' + headerStart + ', got ' + offsets[0] + '.');
    }
    for (let i = 0; i < nOff; i++) {
      const next = i + 1 < nOff ? offsets[i + 1] : u8.length;
      if (offsets[i] > u8.length || next < offsets[i]) {
        throw new Error('Invalid SEDT section offsets.');
      }
    }

    const bankCount = nOff / 3;
    const banks = new Array(bankCount);
    for (let b = 0; b < bankCount; b++) {
      const hOff = offsets[b];
      const hEnd = offsets[b + 1];
      const bOff = offsets[bankCount + b];
      const bEnd = offsets[bankCount + b + 1];
      const tOff = offsets[2 * bankCount + b];
      const tEnd = (2 * bankCount + b + 1 < nOff) ? offsets[2 * bankCount + b + 1] : u8.length;

      const hLen = hEnd - hOff;
      const bLen = bEnd - bOff;
      const tLen = tEnd - tOff;

      if (hLen < 0x820 + 512) throw new Error('VAB header too short in bank ' + b + '.');
      if (tagAt(u8, hOff) !== 'pBAV') throw new Error('Expected pBAV header in bank ' + b + '.');

      const declaredTotal = dv.getUint32(hOff + 12, true);
      const programs = dv.getUint16(hOff + 0x12, true);
      const toneTotal = dv.getUint16(hOff + 0x14, true);
      const sampleCount = dv.getUint16(hOff + 0x16, true);
      const expectedHLen = 0x820 + 512 * programs + 512;
      if (hLen !== expectedHLen) {
        throw new Error('VAB header length mismatch in bank ' + b + '.');
      }
      if (declaredTotal !== hLen + bLen) {
        throw new Error('VAB header+body size mismatch in bank ' + b + '.');
      }
      if (sampleCount > 255) {
        throw new Error('Too many VAB samples in bank ' + b + '.');
      }

      const sizesOff = hOff + 0x820 + 512 * programs;
      const sampleRanges = new Array(sampleCount + 1);
      const sampleSizes = new Array(sampleCount + 1);
      sampleRanges[0] = [bOff, bOff];
      sampleSizes[0] = 0;
      let cursor = bOff;
      for (let s = 1; s <= sampleCount; s++) {
        const sz = dv.getUint16(sizesOff + 2 * s, true) * 8;
        sampleSizes[s] = sz;
        sampleRanges[s] = [cursor, cursor + sz];
        cursor += sz;
      }
      if (cursor !== bEnd) {
        throw new Error('VAB sample sizes do not match body length in bank ' + b + '.');
      }

      const progList = new Array(programs);
      for (let p = 0; p < programs; p++) {
        const tCount = u8[hOff + 0x20 + 16 * p];
        if (tCount > 16) throw new Error('Invalid tone count in bank ' + b + ' program ' + p + '.');
        const tones = new Array(tCount);
        for (let t = 0; t < tCount; t++) {
          const toff = hOff + 0x820 + 512 * p + 32 * t;
          tones[t] = {
            offset: toff,
            volume: u8[toff + 2],
            pan: u8[toff + 3],
            centre: u8[toff + 4],
            fine: dv.getInt8(toff + 5),
            sample: dv.getInt16(toff + 0x16, true),
          };
        }
        progList[p] = { toneCount: tCount, tones };
      }

      if (tLen < 4) throw new Error('Sound table too short in bank ' + b + '.');
      const soundCount = dv.getUint32(tOff, true);
      const entriesEnd = tOff + 4 + soundCount * 8;
      if (entriesEnd > tEnd) throw new Error('Truncated sound table in bank ' + b + '.');
      if (soundCount > programs) {
        throw new Error('Sound table count exceeds VAB programs in bank ' + b + '.');
      }
      const sounds = new Array(soundCount);
      for (let k = 0; k < soundCount; k++) {
        const eOff = tOff + 4 + k * 8;
        const id = dv.getUint16(eOff, true);
        const volume = dv.getUint16(eOff + 2, true);
        const noteWord = dv.getUint16(eOff + 4, true);
        const pad = dv.getUint16(eOff + 6, true);
        sounds[k] = {
          index: k,
          id,
          volume,
          noteWord,
          note: noteFromWord(noteWord),
          pad,
        };
      }
      const tableTail = u8.subarray(entriesEnd, tEnd);

      banks[b] = {
        index: b,
        headerOffset: hOff,
        headerLength: hLen,
        bodyOffset: bOff,
        bodyLength: bLen,
        tableOffset: tOff,
        tableLength: tLen,
        sizesOffset: sizesOff,
        programs: progList,
        programCount: programs,
        toneTotal,
        sampleCount,
        sampleRanges,
        sampleSizes,
        sounds,
        tableTail,
      };
    }

    return { count: nOff, offsets, banks };
  }

  function firstUseInfo(bankObj, sample) {
    for (let k = 0; k < bankObj.sounds.length; k++) {
      const snd = bankObj.sounds[k];
      const prog = bankObj.programs[k];
      for (let t = 0; t < prog.tones.length; t++) {
        const tone = prog.tones[t];
        if (tone.sample === sample) {
          return { sound: snd, tone };
        }
      }
    }
    return null;
  }

  function list(bytes) {
    const u8 = toU8(bytes, 'list');
    const parsed = parse(u8);
    const out = [];
    for (let b = 0; b < parsed.banks.length; b++) {
      const bankObj = parsed.banks[b];
      const bySample = new Map();
      for (let k = 0; k < bankObj.sounds.length; k++) {
        const snd = bankObj.sounds[k];
        const prog = bankObj.programs[k];
        for (let t = 0; t < prog.tones.length; t++) {
          const tone = prog.tones[t];
          const s = tone.sample;
          if (s < 1 || s > bankObj.sampleCount) continue;
          let rec = bySample.get(s);
          if (!rec) {
            rec = {
              bank: b,
              sample: s,
              ids: [],
              rate: playbackRate(snd.note, tone.centre, tone.fine),
            };
            bySample.set(s, rec);
          }
          if (rec.ids.indexOf(snd.id) === -1) rec.ids.push(snd.id);
        }
      }
      const samples = Array.from(bySample.keys()).sort((a, c) => a - c);
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const rec = bySample.get(s);
        const [start, end] = bankObj.sampleRanges[s];
        const slice = u8.subarray(start, end);
        const stats = sampleStats(slice);
        out.push({
          bank: rec.bank,
          sample: rec.sample,
          ids: rec.ids,
          rate: rec.rate,
          seconds: stats.pcmSamples / rec.rate,
          bytes: slice.length,
          loops: stats.loops,
        });
      }
    }
    return out;
  }

  function decodeAdpcmBlockStream(sampleBytes) {
    if (sampleBytes.length % 16 !== 0) {
      throw new Error('Incomplete SPU ADPCM block.');
    }
    const pcm = new Float32Array((sampleBytes.length / 16) * 28);
    let prev = 0;
    let older = 0;
    let out = 0;
    for (let pos = 0; pos < sampleBytes.length; pos += 16) {
      const filter = FILTERS[sampleBytes[pos] >> 4];
      if (!filter) throw new Error('Invalid SPU ADPCM filter.');
      let shift = sampleBytes[pos] & 15;
      if (shift > 12) shift = 9;
      const f0 = filter[0];
      const f1 = filter[1];
      for (let i = 0; i < 28; i++) {
        const nibble = (sampleBytes[pos + 2 + (i >> 1)] >> ((i & 1) * 4)) & 15;
        const pred = (prev * f0 + older * f1 + 32) >> 6;
        let sample = ((nibble << 28) >> (16 + shift)) + pred;
        if (sample < -32768) sample = -32768;
        else if (sample > 32767) sample = 32767;
        pcm[out++] = sample / 32768;
        older = prev;
        prev = sample;
      }
      if (sampleBytes[pos + 1] & 1) break;
    }
    return pcm.subarray(0, out);
  }

  function decode(bytes, bank, sample) {
    const u8 = toU8(bytes, 'decode');
    const parsed = parse(u8);
    if (!Number.isInteger(bank) || bank < 0 || bank >= parsed.banks.length) {
      throw new Error('Invalid bank index: ' + bank + '.');
    }
    const bankObj = parsed.banks[bank];
    if (!Number.isInteger(sample) || sample < 1 || sample > bankObj.sampleCount) {
      throw new Error('Invalid sample index: ' + sample + '.');
    }
    const [start, end] = bankObj.sampleRanges[sample];
    const pcm = decodeAdpcmBlockStream(u8.subarray(start, end));
    const use = firstUseInfo(bankObj, sample);
    const rate = use ? playbackRate(use.sound.note, use.tone.centre, use.tone.fine) : SPU_RATE;
    return { pcm, rate };
  }

  function encodeAdpcm(samples) {
    const len = samples ? samples.length : 0;
    const dataBlocks = Math.max(1, Math.ceil(len / 28));
    const out = new Uint8Array((dataBlocks + 2) * 16);
    // Block 0 is silent (16 zero bytes, flags 0).
    let prev = 0;
    let older = 0;
    const bestNibbles = new Uint8Array(28);
    const candNibbles = new Uint8Array(28);

    for (let b = 0; b < dataBlocks; b++) {
      const base = b * 28;
      let bestErr = Infinity;
      let bestFilter = 0;
      let bestShift = 0;
      let bestP1 = prev;
      let bestP2 = older;

      for (let f = 0; f < 5; f++) {
        const f0 = FILTERS[f][0];
        const f1 = FILTERS[f][1];
        for (let shift = 0; shift <= 12; shift++) {
          const step = 1 << (12 - shift);
          let p1 = prev;
          let p2 = older;
          let err = 0;
          let aborted = false;

          for (let i = 0; i < 28; i++) {
            const target = (base + i < len) ? samples[base + i] : 0;
            const pred = (p1 * f0 + p2 * f1 + 32) >> 6;
            let q = Math.round((target - pred) / step);
            if (q < -8) q = -8;
            else if (q > 7) q = 7;
            let dec = ((q << 12) >> shift) + pred;
            if (dec < -32768) dec = -32768;
            else if (dec > 32767) dec = 32767;
            const d = target - dec;
            err += d * d;
            if (err >= bestErr) {
              aborted = true;
              break;
            }
            candNibbles[i] = q & 15;
            p2 = p1;
            p1 = dec;
          }

          if (!aborted && err < bestErr) {
            bestErr = err;
            bestFilter = f;
            bestShift = shift;
            bestP1 = p1;
            bestP2 = p2;
            bestNibbles.set(candNibbles);
            if (bestErr === 0) break;
          }
        }
        if (bestErr === 0) break;
      }

      const off = (b + 1) * 16;
      out[off] = (bestFilter << 4) | bestShift;
      out[off + 1] = (b === dataBlocks - 1) ? 1 : 0;
      for (let i = 0; i < 28; i += 2) {
        out[off + 2 + (i >> 1)] = bestNibbles[i] | (bestNibbles[i + 1] << 4);
      }
      prev = bestP1;
      older = bestP2;
    }

    // Trailing spare end block: 00 07 + 14 zero bytes.
    const endOff = (dataBlocks + 1) * 16;
    out[endOff] = 0;
    out[endOff + 1] = 7;
    return out;
  }

  function resample(pcm, rate, newRate) {
    if (!pcm || !pcm.length) return new Float32Array(0);
    if (rate === newRate) return new Float32Array(pcm);
    const ratio = newRate / rate;
    const outLen = Math.max(1, Math.round(pcm.length * ratio));
    const out = new Float32Array(outLen);
    const scale = Math.min(1, ratio);
    const fc = 0.48 * scale; // 0.96 * min(rate, newRate) / 2 in cycles per input sample
    const halfWidth = Math.min(256, Math.ceil(20 / scale));
    const step = rate / newRate;
    const invHalf = 1 / halfWidth;
    const twoPiFc = 2 * Math.PI * fc;

    for (let i = 0; i < outLen; i++) {
      const center = i * step;
      const k0 = Math.max(0, Math.ceil(center - halfWidth));
      const k1 = Math.min(pcm.length - 1, Math.floor(center + halfWidth));
      let acc = 0;
      let wSum = 0;
      for (let k = k0; k <= k1; k++) {
        const x = k - center;
        const u = x * invHalf;
        const win = 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
        const sinc = Math.abs(x) < 1e-9 ? 2 * fc : Math.sin(twoPiFc * x) / (Math.PI * x);
        const coeff = win * sinc;
        acc += pcm[k] * coeff;
        wSum += coeff;
      }
      out[i] = wSum !== 0 ? acc / wSum : 0;
    }
    return out;
  }

  function trimSilence(pcm, rate) {
    if (!pcm || !pcm.length) return new Float32Array(0);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    if (peak === 0) return new Float32Array(0);
    const thresh = Math.min(peak / 200, 0.003);
    let start = -1;
    let end = -1;
    for (let i = 0; i < pcm.length; i++) {
      if (Math.abs(pcm[i]) >= thresh) {
        start = i;
        break;
      }
    }
    if (start < 0) return new Float32Array(0);
    for (let i = pcm.length - 1; i >= start; i--) {
      if (Math.abs(pcm[i]) >= thresh) {
        end = i;
        break;
      }
    }
    const padBefore = Math.round(rate * 0.010);
    const padAfter = Math.round(rate * 0.040);
    const s = Math.max(0, start - padBefore);
    const e = Math.min(pcm.length, end + 1 + padAfter);
    const out = new Float32Array(e - s);
    for (let i = 0; i < out.length; i++) out[i] = pcm[s + i];

    const fadeIn = Math.min(out.length, Math.round(rate * 0.004));
    for (let i = 0; i < fadeIn; i++) {
      out[i] *= i / fadeIn;
    }
    const fadeOut = Math.min(out.length, Math.round(rate * 0.030));
    for (let i = 0; i < fadeOut; i++) {
      out[out.length - 1 - i] *= i / fadeOut;
    }
    return out;
  }

  function loudness(pcm, rate) {
    if (!pcm || !pcm.length) return -Infinity;
    const win = Math.max(1, Math.round(rate * 0.010));
    const powers = [];
    for (let pos = 0; pos < pcm.length; pos += win) {
      const end = Math.min(pos + win, pcm.length);
      const count = end - pos;
      if (powers.length > 0 && count < win / 2) break;
      let sum = 0;
      for (let i = pos; i < end; i++) {
        const v = pcm[i];
        sum += v * v;
      }
      powers.push(sum / count);
    }
    if (!powers.length) return -Infinity;
    powers.sort((a, b) => b - a);
    const take = Math.min(25, powers.length);
    let mean = 0;
    for (let i = 0; i < take; i++) mean += powers[i];
    mean /= take;
    return mean > 0 ? 10 * Math.log10(mean) : -Infinity;
  }

  function applyGainAndLimit(pcm, rate, gainLinear) {
    const n = pcm.length;
    const out = new Float32Array(n);
    const raw = new Float32Array(n);
    let needsLimit = false;
    for (let i = 0; i < n; i++) {
      const v = pcm[i] * gainLinear;
      out[i] = v;
      const a = Math.abs(v);
      if (a > 0.95) {
        raw[i] = 0.95 / a;
        needsLimit = true;
      } else {
        raw[i] = 1;
      }
    }
    if (!needsLimit) return out;

    const r = Math.max(1, Math.round(rate * 0.0007));
    // Sliding minimum over [i-r, i+r] followed by box average over [i-r, i+r]
    // stays smooth and never exceeds raw[i], preventing clipping.
    const minEnv = new Float32Array(n);
    const dequeIdx = new Int32Array(n);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < n + r; i++) {
      if (i < n) {
        const v = raw[i];
        while (tail > head && raw[dequeIdx[tail - 1]] >= v) tail--;
        dequeIdx[tail++] = i;
      }
      const center = i - r;
      if (center >= 0) {
        const left = center - r;
        while (head < tail && dequeIdx[head] < left) head++;
        minEnv[center] = raw[dequeIdx[head]];
      }
    }

    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + minEnv[i];
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - r);
      const hi = Math.min(n - 1, i + r);
      const smooth = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
      out[i] *= smooth;
    }
    return out;
  }

  function matchLoudness(pcm, rate, targetDb) {
    if (!pcm || !pcm.length || !Number.isFinite(targetDb)) {
      return new Float32Array(pcm || 0);
    }
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    const srcDb = loudness(pcm, rate);
    if (peak === 0 || !Number.isFinite(srcDb)) return new Float32Array(pcm);

    const linearGainDb = targetDb - srcDb;
    const maxLimitLinear = 0.95 * Math.pow(10, 8 / 20);
    const maxGainDb = 20 * Math.log10(maxLimitLinear / peak);

    if (peak * Math.pow(10, linearGainDb / 20) <= 0.95) {
      return applyGainAndLimit(pcm, rate, Math.pow(10, linearGainDb / 20));
    }
    if (linearGainDb >= maxGainDb) {
      return applyGainAndLimit(pcm, rate, Math.pow(10, maxGainDb / 20));
    }

    const atMax = applyGainAndLimit(pcm, rate, Math.pow(10, maxGainDb / 20));
    if (loudness(atMax, rate) <= targetDb) return atMax;

    let lo = linearGainDb;
    let hi = maxGainDb;
    let best = atMax;
    for (let iter = 0; iter < 24; iter++) {
      const mid = 0.5 * (lo + hi);
      const cand = applyGainAndLimit(pcm, rate, Math.pow(10, mid / 20));
      const db = loudness(cand, rate);
      best = cand;
      if (Math.abs(db - targetDb) < 0.05) break;
      if (db < targetDb) lo = mid;
      else hi = mid;
    }
    return best;
  }

  function makeCodedError(message, code, extra) {
    const err = new Error(message);
    err.code = code;
    if (extra) Object.assign(err, extra);
    return err;
  }

  function splitPitch(pitch) {
    const ticks = Math.round(pitch * 128);
    let centre = Math.round(ticks / 128);
    if (centre < 0) centre = 0;
    else if (centre > 127) centre = 127;
    let fine = ticks - centre * 128;
    if (fine < -128) fine = -128;
    else if (fine > 127) fine = 127;
    return { centre, fine };
  }

  function replace(bytes, lines, options) {
    const u8 = toU8(bytes, 'replace');
    const origU8 = options && options.original ? toU8(options.original, 'original') : u8;
    const curParsed = parse(u8);
    const origParsed = parse(origU8);

    if (!Array.isArray(lines) || lines.length === 0) {
      return { bytes: new Uint8Array(u8), lines: [] };
    }
    if (curParsed.banks.length !== origParsed.banks.length) {
      throw new Error('Original SEDT bank count does not match.');
    }

    const bankCount = curParsed.banks.length;
    const byBank = Array.from({ length: bankCount }, () => ({
      replaces: new Map(),
      restores: new Map(),
    }));

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !Number.isInteger(line.bank) || line.bank < 0 || line.bank >= bankCount) {
        throw new Error('Invalid bank index in replace line.');
      }
      const origBank = origParsed.banks[line.bank];
      const curBank = curParsed.banks[line.bank];
      if (origBank.sampleCount !== curBank.sampleCount) {
        throw new Error('Original sample count does not match in bank ' + line.bank + '.');
      }
      if (!Number.isInteger(line.sample) || line.sample < 1 || line.sample > origBank.sampleCount) {
        throw new Error('Invalid sample index ' + line.sample + ' in bank ' + line.bank + '.');
      }

      if (line.restore) {
        byBank[line.bank].replaces.delete(line.sample);
        byBank[line.bank].restores.set(line.sample, line);
      } else {
        const [os, oe] = origBank.sampleRanges[line.sample];
        if (sampleStats(origU8.subarray(os, oe)).loops) {
          throw makeCodedError('Looping samples cannot be replaced.', 'loops', {
            bank: line.bank,
            sample: line.sample,
          });
        }
        if (!line.pcm || !line.pcm.length || !Number.isFinite(line.rate) || line.rate <= 0) {
          throw makeCodedError('Recording is empty or silent.', 'empty', {
            bank: line.bank,
            sample: line.sample,
          });
        }
        const trimmed = trimSilence(line.pcm, line.rate);
        let peak = 0;
        for (let j = 0; j < trimmed.length; j++) {
          const a = Math.abs(trimmed[j]);
          if (a > peak) peak = a;
        }
        if (!trimmed.length || peak < 1e-5) {
          throw makeCodedError('Recording is empty or silent.', 'empty', {
            bank: line.bank,
            sample: line.sample,
          });
        }
        byBank[line.bank].restores.delete(line.sample);
        byBank[line.bank].replaces.set(line.sample, {
          line,
          trimmed,
          inRate: line.rate,
        });
      }
    }

    const newHeaders = new Array(bankCount);
    const newBodies = new Array(bankCount);
    const newTables = new Array(bankCount);
    const lineResults = new Map();

    for (let b = 0; b < bankCount; b++) {
      const curBank = curParsed.banks[b];
      const origBank = origParsed.banks[b];
      const plan = byBank[b];

      const header = new Uint8Array(
        u8.subarray(curBank.headerOffset, curBank.headerOffset + curBank.headerLength)
      );
      const headerDv = viewOf(header);
      const sizesRel = curBank.sizesOffset - curBank.headerOffset;
      const sampleBytesArr = new Array(curBank.sampleCount + 1);

      for (let s = 1; s <= curBank.sampleCount; s++) {
        const [cs, ce] = curBank.sampleRanges[s];
        sampleBytesArr[s] = u8.subarray(cs, ce);
      }

      // Apply restores first.
      for (const sample of plan.restores.keys()) {
        const [os, oe] = origBank.sampleRanges[sample];
        sampleBytesArr[sample] = origU8.subarray(os, oe);
        headerDv.setUint16(sizesRel + 2 * sample, origBank.sampleSizes[sample] / 8, true);
        for (let p = 0; p < curBank.programs.length; p++) {
          const curProg = curBank.programs[p];
          const origProg = origBank.programs[p];
          for (let t = 0; t < curProg.tones.length; t++) {
            if (curProg.tones[t].sample === sample && origProg && origProg.tones[t]) {
              const rel = curProg.tones[t].offset - curBank.headerOffset;
              header[rel + 4] = origProg.tones[t].centre;
              headerDv.setInt8(rel + 5, origProg.tones[t].fine);
            }
          }
        }
      }

      // Compute available body room for new recordings in this bank.
      let otherBytes = 0;
      for (let s = 1; s <= curBank.sampleCount; s++) {
        if (!plan.replaces.has(s)) otherBytes += sampleBytesArr[s].length;
      }
      const roomBytes = origBank.bodyLength - otherBytes;

      if (plan.replaces.size > 0) {
        const entries = Array.from(plan.replaces.entries());
        let chosenCentre = -1;
        for (let c = 72; c <= 89; c++) {
          const rate = SPU_RATE * Math.pow(2, (60 - c) / 12);
          let needBytes = 0;
          for (let i = 0; i < entries.length; i++) {
            const rec = entries[i][1];
            const resLen = Math.max(1, Math.round(rec.trimmed.length * rate / rec.inRate));
            const blocks = Math.max(1, Math.ceil(resLen / 28));
            needBytes += (blocks + 2) * 16;
          }
          if (needBytes <= roomBytes) {
            chosenCentre = c;
            break;
          }
        }

        if (chosenCentre < 0) {
          const rate89 = SPU_RATE * Math.pow(2, (60 - 89) / 12);
          let needSeconds = 0;
          for (let i = 0; i < entries.length; i++) {
            needSeconds += entries[i][1].trimmed.length / entries[i][1].inRate;
          }
          const availDataBlocks = Math.max(0, Math.floor((roomBytes - entries.length * 32) / 16));
          const roomSeconds = (availDataBlocks * 28) / rate89;
          throw makeCodedError(
            'The new recordings are ' + needSeconds.toFixed(1) +
            ' s long together, and there is room for ' + roomSeconds.toFixed(1) +
            ' s. Use shorter recordings.',
            'too-long',
            { bank: b, needSeconds, roomSeconds }
          );
        }

        const chosenRate = SPU_RATE * Math.pow(2, (60 - chosenCentre) / 12);
        for (let i = 0; i < entries.length; i++) {
          const [sample, rec] = entries[i];
          const origDec = decode(origU8, b, sample);
          const origDb = loudness(origDec.pcm, origDec.rate);

          const resampled = resample(rec.trimmed, rec.inRate, chosenRate);
          const matched = Number.isFinite(origDb)
            ? matchLoudness(resampled, chosenRate, origDb)
            : resampled;
          const scaled = new Float64Array(matched.length);
          for (let j = 0; j < matched.length; j++) {
            scaled[j] = matched[j] * 32768;
          }
          const adpcm = encodeAdpcm(scaled);
          sampleBytesArr[sample] = adpcm;
          headerDv.setUint16(sizesRel + 2 * sample, adpcm.length / 8, true);

          // Update centre/fine of every tone referencing this sample, preserving relative pitch.
          const firstUse = firstUseInfo(origBank, sample);
          const firstNote = firstUse ? firstUse.sound.note : 60;
          const origPitch0 = firstUse
            ? firstUse.tone.centre + firstUse.tone.fine / 128
            : chosenCentre;
          const newPitch0 = firstNote - 60 + chosenCentre;

          for (let p = 0; p < curBank.programs.length; p++) {
            const curProg = curBank.programs[p];
            const origProg = origBank.programs[p];
            for (let t = 0; t < curProg.tones.length; t++) {
              if (curProg.tones[t].sample === sample) {
                const origTone = (origProg && origProg.tones[t]) || curProg.tones[t];
                const delta = (origTone.centre + origTone.fine / 128) - origPitch0;
                const { centre, fine } = splitPitch(newPitch0 + delta);
                const rel = curProg.tones[t].offset - curBank.headerOffset;
                header[rel + 4] = centre;
                headerDv.setInt8(rel + 5, fine);
              }
            }
          }
        }
      }

      let bodyLen = 0;
      for (let s = 1; s <= curBank.sampleCount; s++) bodyLen += sampleBytesArr[s].length;
      if (bodyLen > origBank.bodyLength) {
        const rate89 = SPU_RATE * Math.pow(2, (60 - 89) / 12);
        const needSeconds = (bodyLen / 16) * 28 / rate89;
        const roomSeconds = (origBank.bodyLength / 16) * 28 / rate89;
        throw makeCodedError(
          'The new recordings are ' + needSeconds.toFixed(1) +
          ' s long together, and there is room for ' + roomSeconds.toFixed(1) +
          ' s. Use shorter recordings.',
          'too-long',
          { bank: b, needSeconds, roomSeconds }
        );
      }

      const body = new Uint8Array(bodyLen);
      let bPos = 0;
      for (let s = 1; s <= curBank.sampleCount; s++) {
        body.set(sampleBytesArr[s], bPos);
        bPos += sampleBytesArr[s].length;
      }

      headerDv.setUint32(12, header.length + body.length, true);
      newHeaders[b] = header;
      newBodies[b] = body;
      newTables[b] = u8.subarray(curBank.tableOffset, curBank.tableOffset + curBank.tableLength);

      // Compute resulting metadata for modified/restored samples in this bank.
      const touched = new Set([
        ...plan.replaces.keys(),
        ...plan.restores.keys(),
      ]);
      for (const sample of touched) {
        const adpcm = sampleBytesArr[sample];
        const stats = sampleStats(adpcm);
        const firstUse = firstUseInfo(curBank, sample);
        let rate = SPU_RATE;
        if (firstUse) {
          const rel = firstUse.tone.offset - curBank.headerOffset;
          rate = playbackRate(firstUse.sound.note, header[rel + 4], headerDv.getInt8(rel + 5));
        }
        lineResults.set(b + ':' + sample, {
          bank: b,
          sample,
          rate,
          seconds: stats.pcmSamples / rate,
          bytes: adpcm.length,
        });
      }
    }

    const nOff = curParsed.count;
    const sections = newHeaders.concat(newBodies, newTables);
    let totalLen = 8 + 4 * nOff;
    for (let i = 0; i < sections.length; i++) totalLen += sections[i].length;

    const out = new Uint8Array(totalLen);
    out[0] = 0x53; out[1] = 0x45; out[2] = 0x44; out[3] = 0x54; // SEDT
    const outDv = viewOf(out);
    outDv.setUint32(4, nOff, true);
    let pos = 8 + 4 * nOff;
    for (let i = 0; i < sections.length; i++) {
      outDv.setUint32(8 + 4 * i, pos, true);
      out.set(sections[i], pos);
      pos += sections[i].length;
    }

    const outLines = lines.map(l => lineResults.get(l.bank + ':' + l.sample));
    return { bytes: out, lines: outLines };
  }

  function defaultModel() {
    if (root.ModelEncode) return root.ModelEncode;
    if (typeof require === 'function') {
      try { return require('./model-encode.js'); } catch (_) {}
    }
    return null;
  }

  function defaultMotion() {
    if (root.BAG2Motion) return root.BAG2Motion;
    if (typeof require === 'function') {
      try { return require('./bag2-motion.js'); } catch (_) {}
    }
    return null;
  }

  function classifySedtChild(child) {
    if (!child || child.length < 20 || tagAt(child, 0) !== 'SEDT') return null;
    let items;
    try {
      items = list(child);
    } catch (_) {
      return null;
    }
    let hasMain = false;
    let hasName = false;
    for (let i = 0; i < items.length; i++) {
      const ids = items[i].ids;
      for (let j = 0; j < ids.length; j++) {
        const id = ids[j];
        const hi = id >> 8;
        if (hi >= 0x10 && hi <= 0x2f) hasMain = true;
        if (id >= 0x3000 && id <= 0x31ff) hasName = true;
      }
    }
    if (hasMain) return { role: 'main', items };
    if (hasName) return { role: 'name', items };
    return null;
  }

  function scanOverlayRow(bin, row, ME) {
    const res = { main: null, name: null };
    if (!Number.isInteger(row)) return res;
    let kids;
    try {
      kids = ME.kids(ME.entry(bin, row));
    } catch (_) {
      return res;
    }
    for (let m = 0; m < kids.length; m++) {
      const cls = classifySedtChild(kids[m]);
      if (!cls) continue;
      if (cls.role === 'main' && !res.main) {
        res.main = { row, member: m, bytes: kids[m], items: cls.items };
      } else if (cls.role === 'name' && !res.name) {
        res.name = { row, member: m, bytes: kids[m], items: cls.items };
      }
    }
    return res;
  }

  function clipVoiceCategory(clipIndex) {
    if (clipIndex === 74 || clipIndex === 77) return { prio: 0, text: 'Attack' };
    if (clipIndex === 85 || clipIndex === 87 || clipIndex === 89 || clipIndex === 93) {
      return { prio: 1, text: 'Gets hurt' };
    }
    if (clipIndex >= 94 && clipIndex <= 99) {
      const n = clipIndex - 93;
      return { prio: 2, sub: n, text: 'After the match, pose ' + n };
    }
    if (clipIndex >= 114 && clipIndex <= 118) {
      const n = clipIndex - 113;
      return { prio: 2, sub: n, text: 'After the match, pose ' + n };
    }
    return null;
  }

  function extractMotionVoiceEvents(bin, modelRow, ME, BM) {
    const out = [];
    if (!Number.isInteger(modelRow) || !BM) return out;
    let mKids;
    try {
      mKids = ME.kids(ME.entry(bin, modelRow));
    } catch (_) {
      return out;
    }
    if (!mKids || mKids.length < 2) return out;
    let clips;
    try {
      clips = BM.animList(mKids[1]);
    } catch (_) {
      return out;
    }
    for (let i = 0; i < clips.length; i++) {
      const cat = clipVoiceCategory(i);
      if (!cat) continue;
      let info;
      try {
        info = BM.info(clips[i]);
      } catch (_) {
        continue;
      }
      const events = info && Array.isArray(info.events) ? info.events : [];
      for (let j = 0; j < events.length; j++) {
        const ev = events[j];
        const type = Array.isArray(ev) ? ev[0] : ev.type;
        const val = Array.isArray(ev) ? ev[2] : ev.value;
        if (type === 3) out.push({ id: val, cat });
      }
    }
    return out;
  }

  function collectTargets(bin, character, opts) {
    const ME = (opts && opts.model) || defaultModel();
    const BM = (opts && opts.motion) || defaultMotion();
    if (!ME) throw new Error('ModelEncode module is required.');
    if (!character || !Array.isArray(character.costumes) || !character.costumes.length) {
      throw new Error('Character has no costumes.');
    }

    const rowCache = new Map();
    const getRow = row => {
      if (!rowCache.has(row)) rowCache.set(row, scanOverlayRow(bin, row, ME));
      return rowCache.get(row);
    };

    const costumesOut = [];
    const perCostume = [];
    for (let ci = 0; ci < character.costumes.length; ci++) {
      const cos = character.costumes[ci];
      const sides = Array.isArray(cos.sides) ? cos.sides : [];
      const sidesOut = [];
      const scanned = { label: cos.label, p1: null, p2: null, p1ModelRow: null };
      for (let si = 0; si < sides.length; si++) {
        const s = sides[si];
        if (!s) continue;
        sidesOut.push({ side: s.side, row: s.overlay_row });
        const banks = getRow(s.overlay_row);
        if (s.side === 'P1') {
          scanned.p1 = banks;
          scanned.p1ModelRow = s.model_row;
        } else if (s.side === 'P2') {
          scanned.p2 = banks;
        }
      }
      costumesOut.push({ label: cos.label, sides: sidesOut });
      perCostume.push(scanned);
    }

    const cos0 = perCostume[0];
    const refMain = cos0 && cos0.p1 ? cos0.p1.main : null;
    const refNameP1 = cos0 && cos0.p1 ? cos0.p1.name : null;
    const refNameP2 = cos0 && cos0.p2 ? cos0.p2.name : null;
    if (!refMain && !refNameP1 && !refNameP2) {
      throw new Error('No SEDT voice banks found for ' + (character.name || 'character') + '.');
    }

    const differsSet = new Set();
    const partTargets = { main: [], nameP1: [], nameP2: [] };
    for (let ci = 0; ci < perCostume.length; ci++) {
      const pc = perCostume[ci];
      const checkAndAdd = (part, ref, found) => {
        if (!ref || !found) return;
        if (!sameBytes(ref.bytes, found.bytes)) {
          differsSet.add(pc.label);
          return;
        }
        partTargets[part].push({
          costume: pc.label,
          row: found.row,
          member: found.member,
          bytes: found.bytes,
        });
      };
      checkAndAdd('main', refMain, pc.p1 && pc.p1.main);
      checkAndAdd('main', refMain, pc.p2 && pc.p2.main);
      checkAndAdd('nameP1', refNameP1, pc.p1 && pc.p1.name);
      checkAndAdd('nameP2', refNameP2, pc.p2 && pc.p2.name);
    }

    return {
      ME,
      BM,
      costumesOut,
      refMain,
      refNameP1,
      refNameP2,
      p1ModelRow: cos0 ? cos0.p1ModelRow : null,
      differs: Array.from(differsSet),
      partTargets,
    };
  }

  function voicesOf(bin, character, opts) {
    const info = collectTargets(bin, character, opts);
    const winnerSet = new Set(WINNER_IDS);
    if (opts && opts.winnerIds) {
      for (const id of opts.winnerIds) winnerSet.add(id);
    }

    const motionEvents = extractMotionVoiceEvents(bin, info.p1ModelRow, info.ME, info.BM);
    const mainBankIds = new Set();
    if (info.refMain) {
      for (let i = 0; i < info.refMain.items.length; i++) {
        const ids = info.refMain.items[i].ids;
        for (let j = 0; j < ids.length; j++) mainBankIds.add(ids[j]);
      }
    }
    const exactMatch = motionEvents.some(e => mainBankIds.has(e.id));

    const sortable = [];
    let orderIdx = 0;

    if (info.refMain) {
      for (let i = 0; i < info.refMain.items.length; i++) {
        const item = info.refMain.items[i];
        const cats = [];
        for (let j = 0; j < motionEvents.length; j++) {
          const ev = motionEvents[j];
          const hit = exactMatch
            ? item.ids.indexOf(ev.id) !== -1
            : item.ids.some(id => (id & 0xff) === (ev.id & 0xff));
          if (hit && !cats.some(c => c.text === ev.cat.text)) {
            cats.push(ev.cat);
          }
        }
        cats.sort((a, b) => (a.prio - b.prio) || ((a.sub || 0) - (b.sub || 0)));

        const isWinner = item.ids.some(id => winnerSet.has(id));
        let label;
        let kind;
        let sure = true;
        let prio;
        let sub = 0;

        if (cats.length) {
          sure = exactMatch;
          label = cats.map(c => c.text).join(' / ') + (sure ? '' : ' (probably)');
          kind = 'voice';
          prio = cats[0].prio;
          sub = cats[0].sub || 0;
        } else if (isWinner) {
          label = "Announcer: winner's name";
          kind = 'voice';
          prio = 5;
        } else {
          label = 'Sound ' + item.ids.map(id => '0x' + id.toString(16)).join(', ');
          kind = 'other';
          prio = 6;
        }

        sortable.push({
          prio,
          sub,
          order: orderIdx++,
          line: {
            key: 'main:' + item.bank + ':' + item.sample,
            part: 'main',
            bank: item.bank,
            sample: item.sample,
            ids: item.ids,
            label,
            kind,
            sure,
            rate: item.rate,
            seconds: item.seconds,
            loops: item.loops,
          },
        });
      }
    }

    const addNameBank = (ref, part, playerNum, prio) => {
      if (!ref) return;
      const seenNameIds = new Set();
      for (let i = 0; i < ref.items.length; i++) {
        const item = ref.items[i];
        const isVersus = item.ids.indexOf(0x3130) !== -1;
        const isSharedWord = item.ids.indexOf(0x3132) !== -1;
        const nameCallIds = item.ids.filter(
          id => id >= 0x3000 && id <= 0x31ff && id !== 0x3130 && id !== 0x3132
        );
        let label;
        let kind;
        let sure = true;
        let itemPrio = prio;
        if (isVersus) {
          label = 'Announcer: versus';
          kind = 'other';
          itemPrio = 6;
        } else if (isSharedWord) {
          label = 'Announcer: shared word';
          kind = 'other';
          itemPrio = 6;
        } else if (nameCallIds.length) {
          const isDup = nameCallIds.every(id => seenNameIds.has(id));
          for (let j = 0; j < nameCallIds.length; j++) seenNameIds.add(nameCallIds[j]);
          if (isDup) {
            label = 'Announcer: name, player ' + playerNum + ' (second copy, probably not played)';
            kind = 'other';
            sure = false;
            itemPrio = 6;
          } else {
            label = 'Announcer: name, player ' + playerNum;
            kind = 'voice';
          }
        } else {
          label = 'Sound ' + item.ids.map(id => '0x' + id.toString(16)).join(', ');
          kind = 'other';
          itemPrio = 6;
        }
        sortable.push({
          prio: itemPrio,
          sub: 0,
          order: orderIdx++,
          line: {
            key: part + ':' + item.bank + ':' + item.sample,
            part,
            bank: item.bank,
            sample: item.sample,
            ids: item.ids,
            label,
            kind,
            sure,
            rate: item.rate,
            seconds: item.seconds,
            loops: item.loops,
          },
        });
      }
    };

    addNameBank(info.refNameP1, 'nameP1', 1, 3);
    addNameBank(info.refNameP2, 'nameP2', 2, 4);

    sortable.sort((a, b) => (a.prio - b.prio) || (a.sub - b.sub) || (a.order - b.order));
    const equal = new Map();
    for (const { line } of sortable) {
      if (!equal.has(line.label)) equal.set(line.label, []);
      equal.get(line.label).push(line);
    }
    for (const [label, lines] of equal) {
      if (lines.length > 1) lines.forEach((l, i) => { l.label = `${label} (${i + 1} of ${lines.length})`; });
    }
    return {
      costumes: info.costumesOut,
      lines: sortable.map(x => x.line),
      differs: info.differs,
    };
  }

  const PART_TEXT = {
    main: 'voice bank',
    nameP1: 'name call, player 1',
    nameP2: 'name call, player 2',
  };

  function changesFor(bin, character, edits, opts) {
    const options = opts || {};
    const costume = options.costume || null;
    const currentFn = typeof options.current === 'function' ? options.current : null;
    const info = collectTargets(bin, character, options);
    const voices = voicesOf(bin, character, options);

    const lineByKey = new Map();
    for (let i = 0; i < voices.lines.length; i++) {
      lineByKey.set(voices.lines[i].key, voices.lines[i]);
    }

    const editsByPart = new Map();
    const editList = Array.isArray(edits) ? edits : [];
    for (let i = 0; i < editList.length; i++) {
      const ed = editList[i];
      const line = ed && lineByKey.get(ed.key);
      if (!line) throw new Error('Unknown voice line key: ' + (ed && ed.key));
      if (!editsByPart.has(line.part)) editsByPart.set(line.part, []);
      editsByPart.get(line.part).push({ edit: ed, line });
    }

    const changes = [];
    const linesOut = [];

    for (const part of ['main', 'nameP1', 'nameP2']) {
      const partEdits = editsByPart.get(part);
      if (!partEdits || !partEdits.length) continue;

      const rawTargets = info.partTargets[part].filter(t => !costume || t.costume === costume);
      const seenKey = new Set();
      const targets = [];
      for (let i = 0; i < rawTargets.length; i++) {
        const t = rawTargets[i];
        const rk = t.row + ':' + t.member;
        if (seenKey.has(rk)) continue;
        seenKey.add(rk);
        targets.push(t);
      }
      if (!targets.length) continue;

      const replaceLines = partEdits.map(({ edit, line }) => (
        edit.restore
          ? { bank: line.bank, sample: line.sample, restore: true }
          : { bank: line.bank, sample: line.sample, pcm: edit.pcm, rate: edit.rate }
      ));

      const cache = [];
      const built = [];
      let firstResult = null;

      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const origBytes = t.bytes;
        const cur = currentFn ? currentFn(t.row, t.member) : null;
        const baseBytes = cur || origBytes;

        let res = null;
        for (let c = 0; c < cache.length; c++) {
          if (sameBytes(cache[c].base, baseBytes) && sameBytes(cache[c].orig, origBytes)) {
            res = cache[c].res;
            break;
          }
        }
        if (!res) {
          res = replace(baseBytes, replaceLines, { original: origBytes });
          cache.push({ base: baseBytes, orig: origBytes, res });
        }
        if (!firstResult) firstResult = res;
        built.push({ row: t.row, member: t.member, bytes: res.bytes });
      }

      if (firstResult) {
        for (let i = 0; i < partEdits.length; i++) {
          const r = firstResult.lines[i];
          linesOut.push({
            key: partEdits[i].line.key,
            rate: r.rate,
            seconds: r.seconds,
          });
        }
      }

      const label = character.name + ' · voices (' + PART_TEXT[part] +
        (costume ? ', ' + costume : '') + ')';
      const groups = [];
      for (let i = 0; i < built.length; i++) {
        const b = built[i];
        let grp = null;
        for (let g = 0; g < groups.length; g++) {
          if (sameBytes(groups[g].bytes, b.bytes)) {
            grp = groups[g];
            break;
          }
        }
        if (!grp) {
          grp = { label, bytes: b.bytes, targets: [] };
          groups.push(grp);
        }
        grp.targets.push({ row: b.row, member: b.member });
      }
      for (let g = 0; g < groups.length; g++) changes.push(groups[g]);
    }

    return { changes, lines: linesOut };
  }

  return {
    WINNER_IDS,
    parse,
    list,
    decode,
    encodeAdpcm,
    resample,
    trimSilence,
    loudness,
    matchLoudness,
    replace,
    voicesOf,
    changesFor,
  };
});
