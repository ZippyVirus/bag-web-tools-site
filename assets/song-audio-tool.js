/* Song audio PCM preparation, sizing, block XA encoding, description, and zip helpers (no DOM). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongAudioTool = api;
})(globalThis, function (root) {
  'use strict';

  const SAMPLE_RATE_IN = 44100;
  const SAMPLE_RATE_OUT = 37800;
  const RESAMPLE_UP = 6;
  const RESAMPLE_DOWN = 7;
  const SAMPLES_PER_GROUP_STEREO = 112;
  const SOUND_GROUPS_PER_SECTOR = 18;
  const SAMPLES_PER_SECTOR_STEREO = SAMPLES_PER_GROUP_STEREO * SOUND_GROUPS_PER_SECTOR;
  const SECTOR_BYTES = 2336;
  const SUBHEADER_SIZE = 8;
  const SOUND_GROUP_SIZE = 128;
  const EDC_OFFSET = 2332;
  const SUBMODE_XA_AUDIO = 0x64;
  const SUBMODE_EOF = 0x80;
  const CODING_STEREO_37800_4BIT = 0x01;
  const DEFAULT_SECTORS_PER_BLOCK = 32;
  const DEFAULT_RESAMPLE_BLOCK = 37800;
  const MAX_DURATION_SECONDS = 600;
  const ZIP_DATE = 0x5021;
  const ZIP_TIME = 0x0000;
  const ZIP_UTF8_FLAG = 0x0800;
  const ZIP_EXT_ATTR = 0o644 << 16;
  const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|readme)$/i;
  const TRACKS = Object.freeze([
    [0, 'THE HEAT IS ON'],
    [1, 'HERE COMES TROUBLE'],
    [2, 'MAGIC TOWER'],
    [3, 'GOT TO BE HAPPY'],
    [4, 'MOON LIGHT PARTY'],
    [5, 'HAPPY HEART IN THE SUNSHINE'],
    [6, 'ENKA 1'],
    [7, 'HELLO KITTY'],
    [8, 'LET THE MUSIC TAKE CONTROL'],
    [9, 'ZOMBIE HOPPER'],
    [10, 'ALLEGRETTO BREAK'],
    [11, 'ACID-LINE'],
    [16, 'TRANSFORM'],
    [18, 'MAGIC TOWER'],
    [19, 'TRANSFORM'],
    [20, 'MOON LIGHT PARTY'],
    [21, 'HIZASHINO OKUNO HAPPY HEART'],
    [23, 'HELLO KITTY-N'],
    [178, 'URINEUN'],
    [179, 'CAPOEIRA'],
    [180, 'LOVE IS'],
    [182, 'UWASA NO CAPOEIRA'],
    [193, 'BUST A GROOVE'],
    [194, 'IBEU GYEONGGO'],
    [195, 'AOZORA NO KNIFE'],
    [196, 'GEURAE'],
    [200, 'SHORTY AND THE EZ MOUSE'],
    [202, 'Over Shade'],
    [203, 'WARATTE PON'],
    [204, 'THE FUTURE'],
    [205, 'Unknown'],
    [207, 'DOCWA CHUMEUL'],
    [209, 'Dragon Breaker'],
    [210, 'Debt Girl'],
    [211, 'MAENBAL'],
    [212, 'HAENGBOK'],
    [213, '3!4!'],
    [214, 'BLADE'],
    [215, 'YEOREUM IYAGI'],
    [217, 'SEONTAEK'],
    [218, 'MANI MANI'],
    [219, 'Cookie Cookie']
  ].map(([track, title]) => Object.freeze({ track, title })));

  let crcTable = null;
  let textEncoder = null;

  function getXaAdpcm() {
    if (root.XaAdpcm) return root.XaAdpcm;
    if (typeof require === 'function') return require('../xa-adpcm.js');
    throw new Error('XaAdpcm module is not available.');
  }

  function encodeUtf8(str) {
    if (!textEncoder) textEncoder = new TextEncoder();
    return textEncoder.encode(str);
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
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('Zip archive must contain at least one file.');
    }
    const prepared = files.map(item => {
      if (!item || typeof item.name !== 'string' || !item.name) {
        throw new Error('Each zip entry must have a non-empty file name.');
      }
      if (!(item.data instanceof Uint8Array)) {
        throw new Error(`Zip entry "${item.name}" data must be a Uint8Array.`);
      }
      return {
        nameBytes: encodeUtf8(item.name),
        data: item.data,
        crc: crc32(item.data),
        offset: 0
      };
    });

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

  function toPcm16(channels, options) {
    if (!Array.isArray(channels) || channels.length === 0) {
      throw new Error('Audio channels must be an array of 1 (mono) or 2 (stereo) Float32Array channels.');
    }
    if (channels.length > 2) {
      throw new Error(`Only mono or stereo audio (1 or 2 channels) is supported; got ${channels.length} channels.`);
    }
    for (let ch = 0; ch < channels.length; ch++) {
      if (!(channels[ch] instanceof Float32Array)) {
        throw new Error(`Channel ${ch + 1} must be a Float32Array.`);
      }
    }
    const inputLen = channels[0].length;
    if (channels.length === 2 && channels[1].length !== inputLen) {
      throw new Error(`Stereo channels must have the same length (got ${inputLen} and ${channels[1].length}).`);
    }
    if (inputLen === 0) {
      throw new Error('Audio input has no samples.');
    }

    const opts = options === undefined || options === null ? {} : options;
    if (typeof opts !== 'object') {
      throw new Error('Conversion options must be an object.');
    }

    const sampleRate = opts.sampleRate === undefined ? SAMPLE_RATE_IN : opts.sampleRate;
    if (typeof sampleRate !== 'number' || !Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error('Sample rate must be a positive number.');
    }

    const startSample = opts.startSample === undefined ? 0 : opts.startSample;
    const endSample = opts.endSample === undefined ? inputLen : opts.endSample;
    if (!Number.isInteger(startSample) || startSample < 0 || startSample >= inputLen) {
      throw new Error(`Trim start sample must be a whole number from 0 to ${inputLen - 1}.`);
    }
    if (!Number.isInteger(endSample) || endSample <= startSample || endSample > inputLen) {
      throw new Error(`Trim end sample must be a whole number greater than start sample (${startSample}) and at most ${inputLen}.`);
    }

    const gainDb = opts.gainDb === undefined ? 0 : opts.gainDb;
    if (typeof gainDb !== 'number' || !Number.isFinite(gainDb)) {
      throw new Error('Level in dB must be a finite number.');
    }

    const fadeInMs = opts.fadeInMs === undefined ? 0 : opts.fadeInMs;
    const fadeOutMs = opts.fadeOutMs === undefined ? 0 : opts.fadeOutMs;
    if (typeof fadeInMs !== 'number' || !Number.isFinite(fadeInMs) || fadeInMs < 0) {
      throw new Error('Fade in must be zero or a positive number of milliseconds.');
    }
    if (typeof fadeOutMs !== 'number' || !Number.isFinite(fadeOutMs) || fadeOutMs < 0) {
      throw new Error('Fade out must be zero or a positive number of milliseconds.');
    }

    const len = endSample - startSample;
    const gain = Math.pow(10, gainDb / 20);
    const fadeInSamples = Math.min(len, Math.round((fadeInMs / 1000) * sampleRate));
    const fadeOutSamples = Math.min(len, Math.round((fadeOutMs / 1000) * sampleRate));

    const srcChannels = channels.length === 1 ? [channels[0], channels[0]] : [channels[0], channels[1]];
    const out = [new Int16Array(len), new Int16Array(len)];
    let clipped = 0;

    for (let ch = 0; ch < 2; ch++) {
      const src = srcChannels[ch];
      const dst = out[ch];
      for (let i = 0; i < len; i++) {
        const raw = src[startSample + i];
        if (!Number.isFinite(raw)) {
          throw new Error(`Audio contains a non-finite sample at channel ${ch + 1}, index ${startSample + i}.`);
        }
        let env = 1;
        if (fadeInSamples > 0 && i < fadeInSamples) {
          env *= i / fadeInSamples;
        }
        if (fadeOutSamples > 0 && i >= len - fadeOutSamples) {
          env *= (len - 1 - i) / fadeOutSamples;
        }
        const sample = raw * gain * env;
        const scaled = sample < 0 ? sample * 32768 : sample * 32767;
        let q = Math.round(scaled);
        if (q > 32767) {
          q = 32767;
          clipped++;
        } else if (q < -32768) {
          q = -32768;
          clipped++;
        }
        dst[i] = q;
      }
    }

    return { channels: out, clipped };
  }

  function planSize(sampleCount44100) {
    if (typeof sampleCount44100 !== 'number' || !Number.isInteger(sampleCount44100) || sampleCount44100 < 0) {
      throw new Error('Sample count at 44100 Hz must be a whole number of 0 or more.');
    }
    const samples37800 = Math.floor(sampleCount44100 / RESAMPLE_DOWN) * RESAMPLE_UP +
      Math.floor(((sampleCount44100 % RESAMPLE_DOWN) * RESAMPLE_UP) / RESAMPLE_DOWN);
    const sectors = samples37800 === 0 ? 0 : Math.ceil(samples37800 / SAMPLES_PER_SECTOR_STEREO);
    const bytes = sectors * SECTOR_BYTES;
    const seconds = samples37800 / SAMPLE_RATE_OUT;
    return { samples37800, sectors, bytes, seconds };
  }

  // Browsers slow setTimeout to one call per second or less in a background tab; messages are not slowed.
  function defaultYield() {
    if (typeof MessageChannel !== 'function') return new Promise(resolve => setTimeout(resolve, 0));
    return new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(0);
    });
  }

  async function encodeSong(pcm44100, options) {
    if (!Array.isArray(pcm44100) || pcm44100.length !== 2) {
      throw new Error('Stereo 16-bit PCM input must be an array of 2 Int16Array channels.');
    }
    if (!(pcm44100[0] instanceof Int16Array) || !(pcm44100[1] instanceof Int16Array)) {
      throw new Error('Both PCM channels must be Int16Array instances.');
    }
    if (pcm44100[0].length !== pcm44100[1].length) {
      throw new Error(`Stereo PCM channels must have the same length (got ${pcm44100[0].length} and ${pcm44100[1].length}).`);
    }
    if (pcm44100[0].length === 0) {
      throw new Error('PCM input must contain at least one sample.');
    }

    const opts = options === undefined || options === null ? {} : options;
    if (typeof opts !== 'object') {
      throw new Error('Encoding options must be an object.');
    }

    const fileNumber = opts.fileNumber === undefined ? 1 : opts.fileNumber;
    const channelNumber = opts.channelNumber === undefined ? 0 : opts.channelNumber;
    const sectorsPerBlock = opts.sectorsPerBlock === undefined ? DEFAULT_SECTORS_PER_BLOCK : opts.sectorsPerBlock;
    const resampleBlock = opts.resampleBlock === undefined ? DEFAULT_RESAMPLE_BLOCK : opts.resampleBlock;
    const onProgress = opts.onProgress;
    const shouldStop = opts.shouldStop;
    const yieldFn = opts.yieldFn === undefined
      ? defaultYield
      : opts.yieldFn;

    if (!Number.isInteger(fileNumber) || fileNumber < 0 || fileNumber > 255) {
      throw new Error('File number must be a whole number from 0 to 255.');
    }
    if (!Number.isInteger(channelNumber) || channelNumber < 0 || channelNumber > 31) {
      throw new Error('Channel number must be a whole number from 0 to 31.');
    }
    if (!Number.isInteger(sectorsPerBlock) || sectorsPerBlock <= 0) {
      throw new Error('Block size must be a positive whole number of sectors.');
    }
    if (!Number.isInteger(resampleBlock) || resampleBlock <= 0) {
      throw new Error('Resample block size must be a positive whole number of samples.');
    }
    if (onProgress !== undefined && typeof onProgress !== 'function') {
      throw new Error('onProgress must be a function.');
    }
    if (shouldStop !== undefined && typeof shouldStop !== 'function') {
      throw new Error('shouldStop must be a function.');
    }
    if (typeof yieldFn !== 'function') {
      throw new Error('yieldFn must be a function.');
    }

    function abortError() {
      const err = new Error('Conversion stopped.');
      err.name = 'AbortError';
      return err;
    }

    const XA = getXaAdpcm();
    const resampler = XA.createResampler44100To37800(pcm44100);
    const totalSamples = resampler.totalSamples;
    if (totalSamples === 0) {
      throw new Error('Audio is too short to produce any 37800 Hz samples.');
    }

    if (onProgress) {
      onProgress({
        phase: 'resample',
        doneSamples: 0,
        totalSamples,
        fraction: 0
      });
    }

    while (!resampler.done) {
      resampler.step(resampleBlock);
      if (onProgress) {
        onProgress({
          phase: 'resample',
          doneSamples: resampler.doneSamples,
          totalSamples,
          fraction: 0.5 * (resampler.doneSamples / totalSamples)
        });
      }
      if (!resampler.done) {
        await yieldFn();
        if (shouldStop && shouldStop()) {
          throw abortError();
        }
      }
    }

    await yieldFn();
    if (shouldStop && shouldStop()) {
      throw abortError();
    }

    const resampled = resampler.channels;
    const sectorCount = Math.ceil(totalSamples / SAMPLES_PER_SECTOR_STEREO);
    const out = new Uint8Array(sectorCount * SECTOR_BYTES);
    const hist = [[0, 0], [0, 0]];
    const groupBufs = [
      new Int16Array(SAMPLES_PER_GROUP_STEREO),
      new Int16Array(SAMPLES_PER_GROUP_STEREO)
    ];

    if (onProgress) {
      onProgress({
        phase: 'encode',
        doneSectors: 0,
        totalSectors: sectorCount,
        fraction: 0.5
      });
    }

    let samplePos = 0;
    for (let blockStart = 0; blockStart < sectorCount; blockStart += sectorsPerBlock) {
      const blockEnd = Math.min(sectorCount, blockStart + sectorsPerBlock);
      for (let sec = blockStart; sec < blockEnd; sec++) {
        const secOff = sec * SECTOR_BYTES;
        const submode = sec === sectorCount - 1
          ? (SUBMODE_XA_AUDIO | SUBMODE_EOF)
          : SUBMODE_XA_AUDIO;

        out[secOff] = fileNumber;
        out[secOff + 1] = channelNumber;
        out[secOff + 2] = submode;
        out[secOff + 3] = CODING_STEREO_37800_4BIT;
        out[secOff + 4] = fileNumber;
        out[secOff + 5] = channelNumber;
        out[secOff + 6] = submode;
        out[secOff + 7] = CODING_STEREO_37800_4BIT;

        for (let g = 0; g < SOUND_GROUPS_PER_SECTOR; g++) {
          const remaining = totalSamples - samplePos;
          const copyCount = remaining > 0 ? Math.min(SAMPLES_PER_GROUP_STEREO, remaining) : 0;
          for (let ch = 0; ch < 2; ch++) {
            const buf = groupBufs[ch];
            if (copyCount > 0) {
              buf.set(resampled[ch].subarray(samplePos, samplePos + copyCount), 0);
            }
            if (copyCount < SAMPLES_PER_GROUP_STEREO) {
              buf.fill(0, copyCount);
            }
          }
          const encoded = XA.encodeSoundGroup(groupBufs, hist);
          out.set(encoded, secOff + SUBHEADER_SIZE + g * SOUND_GROUP_SIZE);
          samplePos += SAMPLES_PER_GROUP_STEREO;
        }

        const edc = XA.sectorEdc(out, secOff);
        out[secOff + EDC_OFFSET] = edc & 0xff;
        out[secOff + EDC_OFFSET + 1] = (edc >>> 8) & 0xff;
        out[secOff + EDC_OFFSET + 2] = (edc >>> 16) & 0xff;
        out[secOff + EDC_OFFSET + 3] = (edc >>> 24) & 0xff;
      }

      if (onProgress) {
        onProgress({
          phase: 'encode',
          doneSectors: blockEnd,
          totalSectors: sectorCount,
          fraction: 0.5 + 0.5 * (blockEnd / sectorCount)
        });
      }
      if (blockEnd < sectorCount) {
        await yieldFn();
        if (shouldStop && shouldStop()) {
          throw abortError();
        }
      }
    }

    return {
      bytes: out,
      sectors: sectorCount,
      samples37800: totalSamples,
      seconds: totalSamples / SAMPLE_RATE_OUT
    };
  }

  function describe(info) {
    if (!info || typeof info !== 'object') {
      throw new Error('Description details must be an object.');
    }
    if (typeof info.title !== 'string' || !info.title.trim()) {
      throw new Error('A song title is required.');
    }
    const title = info.title.trim();

    if (!Number.isInteger(info.sectors) || info.sectors <= 0) {
      throw new Error('Sector count must be a positive whole number.');
    }
    if (typeof info.seconds !== 'number' || !Number.isFinite(info.seconds) || info.seconds <= 0) {
      throw new Error('Length in seconds must be a positive number.');
    }

    const fileNumber = info.fileNumber === undefined ? 1 : info.fileNumber;
    const channelNumber = info.channelNumber === undefined ? 0 : info.channelNumber;
    const gainDb = info.gainDb === undefined ? 0 : info.gainDb;

    if (!Number.isInteger(fileNumber) || fileNumber < 0 || fileNumber > 255) {
      throw new Error('File number must be a whole number from 0 to 255.');
    }
    if (!Number.isInteger(channelNumber) || channelNumber < 0 || channelNumber > 31) {
      throw new Error('Channel number must be a whole number from 0 to 31.');
    }
    if (typeof gainDb !== 'number' || !Number.isFinite(gainDb)) {
      throw new Error('Level in dB must be a finite number.');
    }

    const trimStartSeconds = info.trim && typeof info.trim === 'object'
      ? info.trim.startSeconds
      : info.trimStartSeconds;
    const trimEndSeconds = info.trim && typeof info.trim === 'object'
      ? info.trim.endSeconds
      : info.trimEndSeconds;

    if (typeof trimStartSeconds !== 'number' || !Number.isFinite(trimStartSeconds) || trimStartSeconds < 0) {
      throw new Error('Trim start in seconds must be zero or a positive number.');
    }
    if (typeof trimEndSeconds !== 'number' || !Number.isFinite(trimEndSeconds) || trimEndSeconds <= trimStartSeconds) {
      throw new Error('Trim end in seconds must be greater than trim start.');
    }

    return {
      format: 'bag2-song-audio',
      version: 1,
      title,
      sectors: info.sectors,
      seconds: info.seconds,
      sampleRate: SAMPLE_RATE_OUT,
      channels: 2,
      bitsPerSample: 4,
      sectorBytes: SECTOR_BYTES,
      fileNumber,
      channelNumber,
      gainDb,
      trim: {
        startSeconds: trimStartSeconds,
        endSeconds: trimEndSeconds
      }
    };
  }

  function fileName(title, track) {
    const hasTrack = track !== undefined && track !== null;
    if (hasTrack && (!Number.isInteger(track) || track < 0 || track > 223)) {
      throw new Error('Track number must be a whole number from 0 to 223.');
    }
    let base = typeof title === 'string' ? title.trim() : '';
    base = base.replace(/\.zip$/i, '');
    base = base.replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, '-');
    base = base.replace(/\s+/g, '-');
    base = base.replace(/-+/g, '-');
    base = base.replace(/^[._-]+|[.\s-]+$/g, '');
    if (base.length > 80) base = base.slice(0, 80).replace(/[.\s-]+$/g, '');
    if (!base) base = 'song-audio';
    if (hasTrack) return `${track}_${base}.zip`;
    const stem = base.split('.')[0];
    if (RESERVED_NAMES.test(stem)) base = `song-${base}`;
    return `${base}.zip`;
  }

  function packageZip(xaBytes, description) {
    if (!(xaBytes instanceof Uint8Array) || xaBytes.length === 0) {
      throw new Error('Converted XA audio bytes are required.');
    }
    const checked = describe(description);
    const jsonBytes = encodeUtf8(JSON.stringify(checked, null, 2) + '\n');
    return buildZip([
      { name: 'audio.xa', data: xaBytes },
      { name: 'song.json', data: jsonBytes }
    ]);
  }

  return {
    SAMPLE_RATE_IN,
    SAMPLE_RATE_OUT,
    SAMPLES_PER_SECTOR_STEREO,
    SECTOR_BYTES,
    MAX_DURATION_SECONDS,
    TRACKS,
    toPcm16,
    planSize,
    encodeSong,
    describe,
    buildZip,
    packageZip,
    fileName
  };
});
