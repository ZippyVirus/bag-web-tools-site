(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else {
    root.XaAdpcm = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // PlayStation CD-ROM XA ADPCM (4-bit, 37800 Hz / 18900 Hz, mono / stereo)
  //
  // Mode 2 Form 2 sector body (2336 bytes):
  //   0..3      Subheader: [fileNumber, channelNumber, submode, codingInfo]
  //   4..7      Subheader copy (identical to bytes 0..3)
  //   8..2311   18 sound groups x 128 bytes = 2304 bytes
  //   2312..2331  20 zero padding bytes
  //   2332..2335  4-byte little-endian Form 2 EDC over bytes 0..2331
  //
  // Submode bits:
  //   bit 2 (0x04) Audio, bit 5 (0x20) Form 2, bit 6 (0x40) Real-Time -> 0x64
  //   bit 7 (0x80) End-of-File -> 0xE4 on the final sector only
  //
  // Coding-info bits (4-bit ADPCM, emphasis off):
  //   bits 0..1: 0 = mono, 1 = stereo
  //   bits 2..3: 0 = 37800 Hz, 1 = 18900 Hz
  //   bits 4..5: 0 = 4-bit
  //
  // Sound group (128 bytes):
  //   0..3      Parameter bytes for units 0..3: (filter << 4) | shift
  //   4..7      Duplicate of bytes 0..3
  //   8..11     Parameter bytes for units 4..7
  //   12..15    Duplicate of bytes 8..11
  //   16..127   28 little-endian 32-bit words (4 bytes each, one word per sample 0..27):
  //             byte (16 + s*4 + (u >> 1)) holds unit u's signed 4-bit nibble in
  //             bits 0..3 (even u) or bits 4..7 (odd u).
  //             Mono: units 0..7 are sequential (224 samples/group).
  //             Stereo: even units (0,2,4,6) = left, odd units (1,3,5,7) = right (112 samples/ch).

  const SECTOR_SIZE = 2336;
  const SUBHEADER_SIZE = 8;
  const SOUND_GROUP_SIZE = 128;
  const SOUND_GROUPS_PER_SECTOR = 18;
  const SAMPLES_PER_UNIT = 28;
  const UNITS_PER_GROUP = 8;
  const MAX_SHIFT = 12;
  const EDC_OFFSET = 2332;
  const EDC_POLY = 0xD8018001;

  const RESAMPLE_RATE_IN = 44100;
  const RESAMPLE_RATE_OUT = 37800;
  const RESAMPLE_UP = 6;
  const RESAMPLE_DOWN = 7;
  const RESAMPLE_TAPS_PER_PHASE = 128;
  const RESAMPLE_KAISER_BETA = 9.0;
  const RESAMPLE_CUTOFF_HZ = 17900.0;

  const SUBMODE_AUDIO = 0x04;
  const SUBMODE_FORM2 = 0x20;
  const SUBMODE_REALTIME = 0x40;
  const SUBMODE_EOF = 0x80;
  const SUBMODE_XA_AUDIO = SUBMODE_AUDIO | SUBMODE_FORM2 | SUBMODE_REALTIME; // 0x64

  // Four standard XA ADPCM predictor filters, scaled by 64.
  const FILTERS = Object.freeze([
    Object.freeze([0, 0]),
    Object.freeze([60, 0]),
    Object.freeze([115, -52]),
    Object.freeze([98, -55]),
  ]);

  function clamp16(v) {
    if (v < -32768) return -32768;
    if (v > 32767) return 32767;
    return v;
  }

  function validateChannels(channels, expectedLength) {
    if (!Array.isArray(channels) || (channels.length !== 1 && channels.length !== 2)) {
      throw new TypeError('channels must be an array of 1 (mono) or 2 (stereo) Int16Array instances');
    }
    for (let ch = 0; ch < channels.length; ch++) {
      if (!(channels[ch] instanceof Int16Array)) {
        throw new TypeError(`channels[${ch}] must be an Int16Array`);
      }
    }
    if (channels.length === 2 && channels[0].length !== channels[1].length) {
      throw new RangeError(
        `stereo channels must have equal length (got ${channels[0].length} and ${channels[1].length})`
      );
    }
    if (expectedLength !== undefined && channels[0].length !== expectedLength) {
      throw new RangeError(
        `expected ${expectedLength} samples per channel for ${channels.length === 2 ? 'stereo' : 'mono'} sound group (got ${channels[0].length})`
      );
    }
  }

  function resolveState(state, numChannels) {
    if (state === undefined || state === null) {
      const fresh = [];
      for (let ch = 0; ch < numChannels; ch++) fresh.push([0, 0]);
      return fresh;
    }
    if (!Array.isArray(state) || state.length !== numChannels) {
      throw new TypeError(`state must be an array of ${numChannels} [old, older] history pair(s)`);
    }
    for (let ch = 0; ch < numChannels; ch++) {
      const pair = state[ch];
      if ((!Array.isArray(pair) && !ArrayBuffer.isView(pair)) || pair.length < 2) {
        throw new TypeError(`state[${ch}] must be a [old, older] pair`);
      }
      if (!Number.isFinite(pair[0]) || !Number.isFinite(pair[1])) {
        throw new RangeError(`state[${ch}] values must be finite numbers`);
      }
    }
    return state;
  }

  function resolveDecodeOptions(options, stateArg) {
    let stereo = false;
    let state = stateArg;

    if (options === undefined || options === null) {
      stereo = false;
    } else if (typeof options === 'boolean') {
      stereo = options;
    } else if (typeof options === 'number') {
      if (options !== 1 && options !== 2) {
        throw new RangeError(`channel count must be 1 or 2 (got ${options})`);
      }
      stereo = options === 2;
    } else if (typeof options === 'object') {
      if (options.stereo !== undefined && typeof options.stereo !== 'boolean') {
        throw new TypeError('options.stereo must be a boolean');
      }
      if (options.channels !== undefined && options.channels !== 1 && options.channels !== 2) {
        throw new RangeError(`options.channels must be 1 or 2 (got ${options.channels})`);
      }
      if (options.stereo !== undefined && options.channels !== undefined && options.stereo !== (options.channels === 2)) {
        throw new RangeError('options.stereo conflicts with options.channels');
      }
      stereo = options.stereo !== undefined ? options.stereo : options.channels === 2;
      if (state === undefined && options.state !== undefined) {
        state = options.state;
      }
    } else {
      throw new TypeError('options must be a boolean, channel count (1 or 2), or options object');
    }

    return { stereo, state };
  }

  function encodeUnit(samples, offset, hist, outNibbles) {
    const initOld = hist[0] | 0;
    const initOlder = hist[1] | 0;

    let bestSse = Infinity;
    let bestFilter = 0;
    let bestShift = 0;
    let bestOld = initOld;
    let bestOlder = initOlder;
    const trial = new Int8Array(SAMPLES_PER_UNIT);

    for (let filter = 0; filter < 4; filter++) {
      const k0 = FILTERS[filter][0];
      const k1 = FILTERS[filter][1];

      for (let shift = 0; shift <= MAX_SHIFT; shift++) {
        const step = 1 << (MAX_SHIFT - shift);
        let old = initOld;
        let older = initOlder;
        let sse = 0;

        for (let i = 0; i < SAMPLES_PER_UNIT; i++) {
          const target = samples[offset + i];
          const pred = (old * k0 + older * k1 + 32) >> 6;
          let q = Math.round((target - pred) / step);
          if (q < -8) q = -8;
          else if (q > 7) q = 7;

          const dec = clamp16(((q << 12) >> shift) + pred);
          const err = target - dec;
          sse += err * err;
          if (sse >= bestSse) break;

          trial[i] = q;
          older = old;
          old = dec;
        }

        if (sse < bestSse) {
          bestSse = sse;
          bestFilter = filter;
          bestShift = shift;
          bestOld = old;
          bestOlder = older;
          for (let i = 0; i < SAMPLES_PER_UNIT; i++) {
            outNibbles[i] = trial[i] & 0x0F;
          }
        }
      }
    }

    hist[0] = bestOld;
    hist[1] = bestOlder;
    return (bestFilter << 4) | bestShift;
  }

  function encodeSoundGroup(channels, state) {
    validateChannels(channels);
    const stereo = channels.length === 2;
    const expectedLen = stereo ? (SAMPLES_PER_UNIT * 4) : (SAMPLES_PER_UNIT * UNITS_PER_GROUP);
    validateChannels(channels, expectedLen);

    const hist = resolveState(state, channels.length);
    const out = new Uint8Array(SOUND_GROUP_SIZE);
    const nibbles = new Uint8Array(SAMPLES_PER_UNIT);

    for (let u = 0; u < UNITS_PER_GROUP; u++) {
      const ch = stereo ? (u & 1) : 0;
      const unitIndexInChannel = stereo ? (u >> 1) : u;
      const sampleOffset = unitIndexInChannel * SAMPLES_PER_UNIT;

      const param = encodeUnit(channels[ch], sampleOffset, hist[ch], nibbles);

      // Standard duplicated parameter layout: [0..3, 0..3, 4..7, 4..7]
      const paramPos = u < 4 ? u : (u + 4);
      out[paramPos] = param;
      out[paramPos + 4] = param;

      // Interleave 28 nibbles into the 28 32-bit words (bytes 16..127)
      const byteInWord = u >> 1;
      const nibbleShift = (u & 1) * 4;
      for (let s = 0; s < SAMPLES_PER_UNIT; s++) {
        out[16 + s * 4 + byteInWord] |= nibbles[s] << nibbleShift;
      }
    }

    return out;
  }

  function decodeSoundGroup(group, options, state) {
    if (!(group instanceof Uint8Array) || group.length !== SOUND_GROUP_SIZE) {
      throw new TypeError(`sound group must be a Uint8Array of length ${SOUND_GROUP_SIZE}`);
    }

    const resolved = resolveDecodeOptions(options, state);
    const stereo = resolved.stereo;
    const numChannels = stereo ? 2 : 1;
    const hist = resolveState(resolved.state, numChannels);

    // Verify standard duplicated parameter bytes
    for (let i = 0; i < 4; i++) {
      if (group[i] !== group[i + 4]) {
        throw new RangeError(`sound group parameter byte ${i} does not match duplicate at ${i + 4}`);
      }
      if (group[8 + i] !== group[12 + i]) {
        throw new RangeError(`sound group parameter byte ${8 + i} does not match duplicate at ${12 + i}`);
      }
    }

    const out = stereo
      ? [new Int16Array(SAMPLES_PER_UNIT * 4), new Int16Array(SAMPLES_PER_UNIT * 4)]
      : [new Int16Array(SAMPLES_PER_UNIT * UNITS_PER_GROUP)];

    for (let u = 0; u < UNITS_PER_GROUP; u++) {
      const param = group[u < 4 ? u : (u + 4)];
      if ((param & 0xC0) !== 0) {
        throw new RangeError(`unit ${u} has reserved parameter bits set (0x${param.toString(16)})`);
      }
      const shift = param & 0x0F;
      const filter = (param >> 4) & 0x03;
      if (shift > MAX_SHIFT) {
        throw new RangeError(`unit ${u} shift ${shift} exceeds maximum ${MAX_SHIFT}`);
      }

      const k0 = FILTERS[filter][0];
      const k1 = FILTERS[filter][1];
      const ch = stereo ? (u & 1) : 0;
      const unitIndexInChannel = stereo ? (u >> 1) : u;
      const sampleOffset = unitIndexInChannel * SAMPLES_PER_UNIT;
      const dst = out[ch];

      let old = hist[ch][0] | 0;
      let older = hist[ch][1] | 0;
      const byteInWord = u >> 1;
      const nibbleShift = (u & 1) * 4;

      for (let s = 0; s < SAMPLES_PER_UNIT; s++) {
        const rawNib = (group[16 + s * 4 + byteInWord] >> nibbleShift) & 0x0F;
        const signedNib = rawNib >= 8 ? rawNib - 16 : rawNib;
        const pred = (old * k0 + older * k1 + 32) >> 6;
        const sample = clamp16(((signedNib << 12) >> shift) + pred);
        dst[sampleOffset + s] = sample;
        older = old;
        old = sample;
      }

      hist[ch][0] = old;
      hist[ch][1] = older;
    }

    return out;
  }

  function encodeSectors(channels, options) {
    validateChannels(channels);
    const totalSamples = channels[0].length;
    if (totalSamples === 0) {
      throw new RangeError('channels must contain at least one sample');
    }

    if (!options || typeof options !== 'object') {
      throw new TypeError('options object with sampleRate is required');
    }
    const { sampleRate, fileNumber = 1, channelNumber = 0 } = options;

    if (sampleRate !== 37800 && sampleRate !== 18900) {
      throw new RangeError(`sampleRate must be 37800 or 18900 (got ${sampleRate})`);
    }
    if (!Number.isInteger(fileNumber) || fileNumber < 0 || fileNumber > 255) {
      throw new RangeError(`fileNumber must be an integer in 0..255 (got ${fileNumber})`);
    }
    if (!Number.isInteger(channelNumber) || channelNumber < 0 || channelNumber > 31) {
      throw new RangeError(`channelNumber must be an integer in 0..31 (got ${channelNumber})`);
    }

    const stereo = channels.length === 2;
    const samplesPerGroup = stereo ? (SAMPLES_PER_UNIT * 4) : (SAMPLES_PER_UNIT * UNITS_PER_GROUP);
    const samplesPerSector = samplesPerGroup * SOUND_GROUPS_PER_SECTOR;
    const sectorCount = Math.ceil(totalSamples / samplesPerSector);

    const codingInfo = (stereo ? 0x01 : 0x00) | (sampleRate === 18900 ? 0x04 : 0x00);
    const out = new Uint8Array(sectorCount * SECTOR_SIZE);
    const hist = stereo ? [[0, 0], [0, 0]] : [[0, 0]];
    const groupBufs = stereo
      ? [new Int16Array(samplesPerGroup), new Int16Array(samplesPerGroup)]
      : [new Int16Array(samplesPerGroup)];

    let samplePos = 0;

    for (let sec = 0; sec < sectorCount; sec++) {
      const secOff = sec * SECTOR_SIZE;
      const submode = sec === sectorCount - 1
        ? (SUBMODE_XA_AUDIO | SUBMODE_EOF)
        : SUBMODE_XA_AUDIO;

      // 8-byte subheader: 4 bytes written twice
      out[secOff] = fileNumber;
      out[secOff + 1] = channelNumber;
      out[secOff + 2] = submode;
      out[secOff + 3] = codingInfo;
      out[secOff + 4] = fileNumber;
      out[secOff + 5] = channelNumber;
      out[secOff + 6] = submode;
      out[secOff + 7] = codingInfo;

      // 18 sound groups x 128 bytes = 2304 bytes
      for (let g = 0; g < SOUND_GROUPS_PER_SECTOR; g++) {
        const remaining = totalSamples - samplePos;
        const copyCount = remaining > 0 ? Math.min(samplesPerGroup, remaining) : 0;

        for (let ch = 0; ch < channels.length; ch++) {
          const buf = groupBufs[ch];
          if (copyCount > 0) {
            buf.set(channels[ch].subarray(samplePos, samplePos + copyCount), 0);
          }
          if (copyCount < samplesPerGroup) {
            buf.fill(0, copyCount);
          }
        }

        const encoded = encodeSoundGroup(groupBufs, hist);
        out.set(encoded, secOff + SUBHEADER_SIZE + g * SOUND_GROUP_SIZE);
        samplePos += samplesPerGroup;
      }

      // Bytes 2312..2331 (20 padding bytes) remain zero; bytes 2332..2335 hold the Form 2 EDC.
      const edc = sectorEdc(out, secOff);
      out[secOff + EDC_OFFSET] = edc & 0xFF;
      out[secOff + EDC_OFFSET + 1] = (edc >>> 8) & 0xFF;
      out[secOff + EDC_OFFSET + 2] = (edc >>> 16) & 0xFF;
      out[secOff + EDC_OFFSET + 3] = (edc >>> 24) & 0xFF;
    }

    return out;
  }

  function decodeSectors(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError('bytes must be a Uint8Array');
    }
    if (bytes.length === 0 || bytes.length % SECTOR_SIZE !== 0) {
      throw new RangeError(
        `bytes length must be a positive multiple of ${SECTOR_SIZE} (got ${bytes.length})`
      );
    }

    const sectorCount = bytes.length / SECTOR_SIZE;
    let fileNumber = 0;
    let channelNumber = 0;
    let codingInfo = 0;
    let stereo = false;
    let sampleRate = 37800;

    // Validate all sector subheaders before decoding
    for (let sec = 0; sec < sectorCount; sec++) {
      const secOff = sec * SECTOR_SIZE;
      for (let i = 0; i < 4; i++) {
        if (bytes[secOff + i] !== bytes[secOff + 4 + i]) {
          throw new RangeError(`sector ${sec} subheader byte ${i} does not match duplicate at ${4 + i}`);
        }
      }

      const fn = bytes[secOff];
      const cn = bytes[secOff + 1];
      const sm = bytes[secOff + 2];
      const ci = bytes[secOff + 3];

      if ((sm & (SUBMODE_AUDIO | SUBMODE_FORM2)) !== (SUBMODE_AUDIO | SUBMODE_FORM2) || (sm & 0x0A) !== 0) {
        throw new RangeError(`sector ${sec} submode 0x${sm.toString(16)} is not Mode 2 Form 2 XA audio`);
      }

      const monoStereoBits = ci & 0x03;
      const rateBits = (ci >> 2) & 0x03;
      const bpsBits = (ci >> 4) & 0x03;

      if (monoStereoBits > 1) {
        throw new RangeError(`sector ${sec} has reserved mono/stereo coding-info bits (${monoStereoBits})`);
      }
      if (rateBits > 1) {
        throw new RangeError(`sector ${sec} has reserved sample-rate coding-info bits (${rateBits})`);
      }
      if (bpsBits !== 0) {
        throw new RangeError(`sector ${sec} uses unsupported bit depth (only 4-bit XA ADPCM is supported)`);
      }

      if (sec === 0) {
        fileNumber = fn;
        channelNumber = cn;
        codingInfo = ci;
        stereo = monoStereoBits === 1;
        sampleRate = rateBits === 1 ? 18900 : 37800;
      } else if (fn !== fileNumber || cn !== channelNumber || ci !== codingInfo) {
        throw new RangeError(`sector ${sec} subheader parameters do not match sector 0`);
      }
    }

    const numChannels = stereo ? 2 : 1;
    const samplesPerGroup = stereo ? (SAMPLES_PER_UNIT * 4) : (SAMPLES_PER_UNIT * UNITS_PER_GROUP);
    const totalSamples = sectorCount * SOUND_GROUPS_PER_SECTOR * samplesPerGroup;
    const channels = stereo
      ? [new Int16Array(totalSamples), new Int16Array(totalSamples)]
      : [new Int16Array(totalSamples)];
    const hist = stereo ? [[0, 0], [0, 0]] : [[0, 0]];

    let samplePos = 0;

    for (let sec = 0; sec < sectorCount; sec++) {
      const secOff = sec * SECTOR_SIZE;
      for (let g = 0; g < SOUND_GROUPS_PER_SECTOR; g++) {
        const groupOff = secOff + SUBHEADER_SIZE + g * SOUND_GROUP_SIZE;
        const decoded = decodeSoundGroup(
          bytes.subarray(groupOff, groupOff + SOUND_GROUP_SIZE),
          stereo,
          hist
        );
        for (let ch = 0; ch < numChannels; ch++) {
          channels[ch].set(decoded[ch], samplePos);
        }
        samplePos += samplesPerGroup;
      }
    }

    return {
      channels,
      sampleRate,
      fileNumber,
      channelNumber,
    };
  }

  let edcTable = null;

  function getEdcTable() {
    if (edcTable) return edcTable;
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let e = i;
      for (let b = 0; b < 8; b++) {
        e = (e >>> 1) ^ ((e & 1) ? EDC_POLY : 0);
      }
      table[i] = e >>> 0;
    }
    edcTable = table;
    return table;
  }

  function sectorEdc(sector, offset = 0) {
    if (!(sector instanceof Uint8Array)) {
      throw new TypeError('sector must be a Uint8Array');
    }
    if (!Number.isInteger(offset) || offset < 0 || offset + EDC_OFFSET > sector.length) {
      throw new RangeError(
        `sector must contain at least ${EDC_OFFSET} bytes from offset ${offset} (length ${sector.length})`
      );
    }
    const table = getEdcTable();
    let e = 0;
    const end = offset + EDC_OFFSET;
    for (let i = offset; i < end; i++) {
      e = (e >>> 8) ^ table[(e ^ sector[i]) & 0xFF];
    }
    return e >>> 0;
  }

  let resamplePhases = null;

  function besselI0(x) {
    let sum = 1.0;
    let term = 1.0;
    const y = (x * x) * 0.25;
    for (let m = 1; m < 64; m++) {
      term *= y / (m * m);
      sum += term;
      if (term <= sum * 1e-16) break;
    }
    return sum;
  }

  function getResamplePhases() {
    if (resamplePhases) return resamplePhases;
    const n = RESAMPLE_UP * RESAMPLE_TAPS_PER_PHASE;
    const len = n - 1;
    const half = (n - 2) / 2;
    const fu = RESAMPLE_RATE_IN * RESAMPLE_UP;
    const cutoff = RESAMPLE_CUTOFF_HZ / fu;
    const invI0Beta = 1.0 / besselI0(RESAMPLE_KAISER_BETA);

    const h = new Float64Array(n);
    let sum = 0.0;
    for (let k = 0; k < len; k++) {
      const t = k - half;
      const x = 2.0 * cutoff * t;
      const sinc = x === 0.0 ? 1.0 : Math.sin(Math.PI * x) / (Math.PI * x);
      const ratio = t / half;
      const rad = 1.0 - ratio * ratio;
      const win = besselI0(RESAMPLE_KAISER_BETA * Math.sqrt(rad > 0.0 ? rad : 0.0)) * invI0Beta;
      const val = 2.0 * cutoff * sinc * win;
      h[k] = val;
      sum += val;
    }
    const scale = RESAMPLE_UP / sum;
    for (let k = 0; k < len; k++) {
      h[k] *= scale;
    }
    h[len] = 0.0;

    const phases = [];
    for (let p = 0; p < RESAMPLE_UP; p++) {
      const taps = new Float64Array(RESAMPLE_TAPS_PER_PHASE);
      for (let i = 0; i < RESAMPLE_TAPS_PER_PHASE; i++) {
        taps[i] = h[p + RESAMPLE_UP * i];
      }
      phases.push(taps);
    }
    resamplePhases = phases;
    return phases;
  }

  function roundHalfToEven(x) {
    const floor = Math.floor(x);
    const diff = x - floor;
    if (diff > 0.5) return floor + 1;
    if (diff < 0.5) return floor;
    return (floor % 2 === 0) ? floor : floor + 1;
  }

  function resampleRange44100To37800(channels, out, start, end) {
    if (start >= end) return;
    const inLen = channels[0].length;
    const phases = getResamplePhases();
    const delay = (RESAMPLE_UP * RESAMPLE_TAPS_PER_PHASE - 2) / 2;
    const maxTap = RESAMPLE_TAPS_PER_PHASE - 1;

    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch];
      const dst = out[ch];
      for (let m = start; m < end; m++) {
        const t = m * RESAMPLE_DOWN + delay;
        const p = t % RESAMPLE_UP;
        const n0 = (t - p) / RESAMPLE_UP;
        const taps = phases[p];
        const iStart = n0 >= inLen ? (n0 - inLen + 1) : 0;
        const iEnd = n0 < maxTap ? n0 : maxTap;
        let acc = 0.0;
        for (let i = iStart; i <= iEnd; i++) {
          acc += taps[i] * src[n0 - i];
        }
        dst[m] = clamp16(roundHalfToEven(acc));
      }
    }
  }

  function createResampler44100To37800(channels) {
    validateChannels(channels);
    const inLen = channels[0].length;
    const totalSamples = Math.floor(inLen / RESAMPLE_DOWN) * RESAMPLE_UP +
      Math.floor(((inLen % RESAMPLE_DOWN) * RESAMPLE_UP) / RESAMPLE_DOWN);

    const out = [];
    for (let ch = 0; ch < channels.length; ch++) {
      out.push(new Int16Array(totalSamples));
    }

    let doneSamples = 0;

    return {
      totalSamples,
      get doneSamples() { return doneSamples; },
      get done() { return doneSamples >= totalSamples; },
      channels: out,
      step(maxSamples) {
        if (!Number.isInteger(maxSamples) || maxSamples <= 0) {
          throw new RangeError(`maxSamples must be a positive integer (got ${maxSamples})`);
        }
        if (doneSamples >= totalSamples) return doneSamples;
        const end = Math.min(totalSamples, doneSamples + maxSamples);
        resampleRange44100To37800(channels, out, doneSamples, end);
        doneSamples = end;
        return doneSamples;
      },
    };
  }

  function resample44100To37800(channels) {
    validateChannels(channels);
    const inLen = channels[0].length;
    const outLen = Math.floor(inLen / RESAMPLE_DOWN) * RESAMPLE_UP +
      Math.floor(((inLen % RESAMPLE_DOWN) * RESAMPLE_UP) / RESAMPLE_DOWN);

    const out = [];
    for (let ch = 0; ch < channels.length; ch++) {
      out.push(new Int16Array(outLen));
    }
    if (outLen === 0) return out;

    resampleRange44100To37800(channels, out, 0, outLen);
    return out;
  }

  return {
    SECTOR_SIZE,
    SOUND_GROUP_SIZE,
    SOUND_GROUPS_PER_SECTOR,
    SAMPLES_PER_UNIT,
    UNITS_PER_GROUP,
    FILTERS,
    encodeSoundGroup,
    decodeSoundGroup,
    encodeSectors,
    decodeSectors,
    sectorEdc,
    resample44100To37800,
    createResampler44100To37800,
  };
}));
