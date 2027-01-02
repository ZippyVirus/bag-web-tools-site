/*
 * Bust a Groove 2 (PS1) song loader for practice mode.
 *
 * Loads song audio (XA ADPCM) and dance chart from four sources into one shape:
 * - 'package': complete song zip package (SongExport.readPackage)
 * - 'queue':   BuildQueue item with kind 'song'
 * - 'usa':     original North American disc song (SongDisc.readSongs)
 * - 'ce':      Community Edition disc song (SongDisc.readCeSongs)
 *
 * Pure browser/Node UMD module, no dependencies, no DOM.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const deps = {
    SongChart: isNode ? require('./song-chart.js') : root.SongChart,
    XaAdpcm: isNode ? require('../xa-adpcm.js') : root.XaAdpcm,
    SongExport: isNode ? require('./song-export.js') : root.SongExport,
    SongDisc: isNode ? require('./song-disc.js') : root.SongDisc
  };
  const api = factory(deps, root);
  if (isNode) module.exports = api;
  else root.SongPracticeLoad = api;
})(globalThis, function (deps, root) {
  'use strict';

  const SAMPLE_RATE = 37800;
  const SECTOR_BYTES = 2336;
  const RAW_SECTOR_BYTES = 2352;
  const SUBHEADER_OFF = 16;
  const SUBHEADER_SIZE = 8;
  const SOUND_GROUP_SIZE = 128;
  const SOUND_GROUPS_PER_SECTOR = 18;
  const SAMPLES_PER_UNIT = 28;
  const UNITS_PER_GROUP = 8;
  const SAMPLES_PER_STEREO_SECTOR = SAMPLES_PER_UNIT * 4 * SOUND_GROUPS_PER_SECTOR; // 2016
  const DEFAULT_SLICE_SECTORS = 32;
  const MAX_READ_SECTORS = 512;

  const SUBMODE_AUDIO = 0x04;
  const SUBMODE_FORM2 = 0x20;
  const SUBMODE_AUDIO_FORM2 = SUBMODE_AUDIO | SUBMODE_FORM2; // 0x24
  const SUBMODE_MEDIA_MASK = 0x0E;
  const SUBMODE_EOF = 0x80;

  const EXE_HEADER_BYTES = 0x800;
  const EXE_LOAD_ADDR_OFF = 0x18;
  const CE_TRACK_MAP_ADDR = 0x8004BBC8;
  const CE_TRACK_COUNT = 224;
  const CE_MAX_XA_FILE_INDEX = 27;

  function getSongChart() {
    const api = deps.SongChart || (root && root.SongChart);
    if (!api) throw new Error('Song chart support is not loaded.');
    return api;
  }

  function getXaAdpcm() {
    const api = deps.XaAdpcm || (root && root.XaAdpcm);
    if (!api) throw new Error('XA audio decoder is not loaded.');
    return api;
  }

  function getSongExport() {
    const api = deps.SongExport || (root && root.SongExport);
    if (!api) throw new Error('Song package reader is not loaded.');
    return api;
  }

  function getSongDisc() {
    const api = deps.SongDisc || (root && root.SongDisc);
    if (!api) throw new Error('Disc song reader is not loaded.');
    return api;
  }

  function makeAbortError() {
    const err = new Error('Loading this song was cancelled.');
    err.name = 'AbortError';
    return err;
  }

  function checkAborted(signal) {
    if (signal && signal.aborted) {
      throw makeAbortError();
    }
  }

  function defaultYieldNow() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  function isValidChartObject(chart) {
    if (!isPlainObject(chart)) return false;
    if (!Number.isInteger(chart.firstBeat)) return false;
    if (!Number.isInteger(chart.frames) || chart.frames < 1) return false;
    if (!Number.isInteger(chart.beats) || chart.beats < 1) return false;
    if (!Number.isInteger(chart.introBeats) || chart.introBeats < 0) return false;
    if (!Array.isArray(chart.sections) || chart.sections.length === 0) return false;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!isPlainObject(sec)) return false;
      if (!Number.isInteger(sec.beats) || sec.beats < 1) return false;
      if (!Number.isInteger(sec.type) || sec.type < 0) return false;
    }
    return true;
  }

  // Copy the chart and apply syncFrames to firstBeat in this one place only.
  // Never mutate the caller's chart. Because the decoded sound starts at chart frame 0,
  // beat n sounds at firstBeat + syncFrames + n * frames / beats frames (at SongChart.FPS).
  function copyChartWithSync(chart, syncFrames) {
    const shift = Number.isFinite(syncFrames) ? syncFrames : 0;
    return {
      firstBeat: chart.firstBeat + shift,
      frames: chart.frames,
      beats: chart.beats,
      introBeats: chart.introBeats,
      sections: chart.sections.map((sec) => ({ beats: sec.beats, type: sec.type }))
    };
  }

  function toStereoChannels(channels) {
    if (channels.length === 2) {
      return [channels[0], channels[1]];
    }
    return [channels[0], new Int16Array(channels[0])];
  }

  function trimToStopSeconds(channels, stopSeconds) {
    const totalSamples = channels[0].length;
    if (typeof stopSeconds === 'number' && Number.isFinite(stopSeconds) && stopSeconds > 0) {
      const maxSamples = Math.round(stopSeconds * SAMPLE_RATE);
      if (maxSamples < totalSamples) {
        return {
          channels: [channels[0].slice(0, maxSamples), channels[1].slice(0, maxSamples)],
          seconds: maxSamples / SAMPLE_RATE
        };
      }
    }
    return {
      channels,
      seconds: totalSamples / SAMPLE_RATE
    };
  }

  function finalizeSong({ source, id, title, rawChart, stopSeconds, syncFrames, decoded, warnings }) {
    if (decoded.sampleRate !== SAMPLE_RATE) {
      throw new Error('Only 37800 Hz XA audio is supported for song practice.');
    }
    const stereo = toStereoChannels(decoded.channels);
    const trimmed = trimToStopSeconds(stereo, stopSeconds);
    const chart = copyChartWithSync(rawChart, syncFrames);
    const outWarnings = Array.isArray(warnings) ? warnings.slice() : [];

    const fps = getSongChart().FPS;
    const chartEndSeconds = (chart.firstBeat + chart.frames) / fps;
    if (chartEndSeconds > trimmed.seconds && !outWarnings.some((w) => /chart ends/i.test(w))) {
      outWarnings.push(
        `The chart ends at ${chartEndSeconds.toFixed(2)} s, after the audio ends at ${trimmed.seconds.toFixed(2)} s.`
      );
    }

    return {
      source,
      id,
      title,
      chart,
      stopSeconds,
      syncFrames,
      sampleRate: SAMPLE_RATE,
      channels: trimmed.channels,
      seconds: trimmed.seconds,
      warnings: outWarnings
    };
  }

  async function decodeAudio(sectorBytes, options = {}) {
    const opts = isPlainObject(options) ? options : {};
    const signal = opts.signal || null;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const yieldNow = typeof opts.yieldNow === 'function' ? opts.yieldNow : defaultYieldNow;
    const slice = opts.slice === undefined ? DEFAULT_SLICE_SECTORS : opts.slice;

    checkAborted(signal);

    if (!Number.isInteger(slice) || slice < 1) {
      throw new Error('Decode slice size must be a whole number of at least 1.');
    }
    if (!(sectorBytes instanceof Uint8Array)) {
      throw new Error('Audio data is missing or invalid.');
    }
    if (sectorBytes.length === 0) {
      throw new Error('Audio data is empty.');
    }
    if (sectorBytes.length % SECTOR_BYTES !== 0) {
      throw new Error('Audio data does not contain a whole number of XA sectors.');
    }

    const XaAdpcm = getXaAdpcm();
    const sectorCount = sectorBytes.length / SECTOR_BYTES;

    let fileNumber = 0;
    let channelNumber = 0;
    let codingInfo = 0;
    let stereo = false;
    let sampleRate = SAMPLE_RATE;

    // Validate all sector subheaders up front (matching XaAdpcm.decodeSectors).
    for (let sec = 0; sec < sectorCount; sec++) {
      const secOff = sec * SECTOR_BYTES;
      for (let i = 0; i < 4; i++) {
        if (sectorBytes[secOff + i] !== sectorBytes[secOff + 4 + i]) {
          throw new Error(`Audio sector ${sec} has a damaged subheader.`);
        }
      }

      const fn = sectorBytes[secOff];
      const cn = sectorBytes[secOff + 1];
      const sm = sectorBytes[secOff + 2];
      const ci = sectorBytes[secOff + 3];

      if ((sm & SUBMODE_AUDIO_FORM2) !== SUBMODE_AUDIO_FORM2 || (sm & 0x0A) !== 0) {
        throw new Error(`Audio sector ${sec} is not Mode 2 Form 2 XA audio.`);
      }

      const monoStereoBits = ci & 0x03;
      const rateBits = (ci >> 2) & 0x03;
      const bpsBits = (ci >> 4) & 0x03;

      if (monoStereoBits > 1 || rateBits > 1) {
        throw new Error(`Audio sector ${sec} uses an unsupported XA format.`);
      }
      if (bpsBits !== 0) {
        throw new Error(`Audio sector ${sec} is not 4-bit XA ADPCM audio.`);
      }

      if (sec === 0) {
        fileNumber = fn;
        channelNumber = cn;
        codingInfo = ci;
        stereo = monoStereoBits === 1;
        sampleRate = rateBits === 1 ? 18900 : 37800;
      } else if (fn !== fileNumber || cn !== channelNumber || ci !== codingInfo) {
        throw new Error(`Audio sector ${sec} does not match the format of the first sector.`);
      }
    }

    const numChannels = stereo ? 2 : 1;
    const samplesPerGroup = stereo ? (SAMPLES_PER_UNIT * 4) : (SAMPLES_PER_UNIT * UNITS_PER_GROUP);
    const totalSamples = sectorCount * SOUND_GROUPS_PER_SECTOR * samplesPerGroup;

    // Allocate the output buffers once and carry the ADPCM predictor state across slices.
    const channels = stereo
      ? [new Int16Array(totalSamples), new Int16Array(totalSamples)]
      : [new Int16Array(totalSamples)];
    const hist = stereo ? [[0, 0], [0, 0]] : [[0, 0]];

    let samplePos = 0;

    for (let startSec = 0; startSec < sectorCount; startSec += slice) {
      checkAborted(signal);
      const endSec = Math.min(sectorCount, startSec + slice);

      for (let sec = startSec; sec < endSec; sec++) {
        const secOff = sec * SECTOR_BYTES;
        for (let g = 0; g < SOUND_GROUPS_PER_SECTOR; g++) {
          const groupOff = secOff + SUBHEADER_SIZE + g * SOUND_GROUP_SIZE;
          const decoded = XaAdpcm.decodeSoundGroup(
            sectorBytes.subarray(groupOff, groupOff + SOUND_GROUP_SIZE),
            stereo,
            hist
          );
          for (let ch = 0; ch < numChannels; ch++) {
            channels[ch].set(decoded[ch], samplePos);
          }
          samplePos += samplesPerGroup;
        }
      }

      if (onProgress) {
        onProgress(endSec / sectorCount);
      }

      if (endSec < sectorCount) {
        await yieldNow();
        checkAborted(signal);
      }
    }

    return {
      channels,
      sampleRate,
      fileNumber,
      channelNumber
    };
  }

  async function fromPackage(zipBytes, options = {}) {
    const opts = isPlainObject(options) ? options : {};
    checkAborted(opts.signal);

    const SongExport = getSongExport();
    const pkg = SongExport.readPackage(zipBytes);
    const decoded = await decodeAudio(pkg.audio, opts);

    return finalizeSong({
      source: 'package',
      id: opts.id !== undefined ? opts.id : `package:${pkg.manifest.title}`,
      title: pkg.manifest.title,
      rawChart: pkg.chart,
      stopSeconds: pkg.manifest.stopSeconds,
      syncFrames: pkg.manifest.syncFrames,
      decoded,
      warnings: pkg.warnings
    });
  }

  function resolveQueueSongMeta(item) {
    if (!isPlainObject(item) || item.kind !== 'song') return null;
    if (!(item.bytes instanceof Uint8Array)) return null;
    if (item.bytes.length === 0 || item.bytes.length % SECTOR_BYTES !== 0) return null;
    if (!isPlainObject(item.data)) return null;
    if (!isValidChartObject(item.data.chart)) return null;

    const seconds = item.data.seconds;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;

    let title = '';
    if (typeof item.data.title === 'string' && item.data.title.trim()) {
      title = item.data.title.trim();
    } else if (Number.isInteger(item.data.song)) {
      const SongDisc = deps.SongDisc || (root && root.SongDisc);
      title = SongDisc ? SongDisc.songTitle(item.data.song) : `Song ${item.data.song}`;
    } else if (typeof item.label === 'string' && item.label.trim()) {
      title = item.label.trim();
    } else {
      return null;
    }

    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : title;
    const id = item.id !== undefined
      ? item.id
      : (Number.isInteger(item.data.song) ? `queue:${item.data.song}` : `queue:${title}`);

    return { id, title, label, seconds };
  }

  function listQueue(items) {
    if (!Array.isArray(items)) return [];

    const valid = [];
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const meta = resolveQueueSongMeta(item);
      if (!meta) continue;
      const createdMs = typeof item.created === 'string' ? Date.parse(item.created) : NaN;
      valid.push({
        id: meta.id,
        title: meta.title,
        label: meta.label,
        createdMs: Number.isFinite(createdMs) ? createdMs : null,
        numericId: typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : null,
        idx
      });
    }

    valid.sort((a, b) => {
      if (a.createdMs !== null && b.createdMs !== null && a.createdMs !== b.createdMs) {
        return b.createdMs - a.createdMs;
      }
      if (a.numericId !== null && b.numericId !== null && a.numericId !== b.numericId) {
        return b.numericId - a.numericId;
      }
      return b.idx - a.idx;
    });

    return valid.map((entry) => ({
      id: entry.id,
      title: entry.title,
      label: entry.label
    }));
  }

  async function fromQueueItem(item, options = {}) {
    const opts = isPlainObject(options) ? options : {};
    checkAborted(opts.signal);

    const meta = resolveQueueSongMeta(item);
    if (!meta) {
      throw new Error('This queued song is missing its audio or chart data.');
    }

    const decoded = await decodeAudio(item.bytes, opts);

    return finalizeSong({
      source: 'queue',
      id: opts.id !== undefined ? opts.id : meta.id,
      title: meta.title,
      rawChart: item.data.chart,
      stopSeconds: meta.seconds,
      syncFrames: 0,
      decoded,
      warnings: []
    });
  }

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/;\d+$/, '').toUpperCase();
  }

  function findDiscFile(image, path) {
    if (!image || !image._internal || !image._internal.source) {
      throw new Error('Open a valid disc image before loading a disc song.');
    }
    const norm = normalizePath(path);
    const byPath = image._internal.filesByPath;
    if (byPath && byPath.has(norm)) {
      return byPath.get(norm);
    }
    const found = Array.isArray(image.files)
      ? image.files.find((f) => normalizePath(f.path) === norm)
      : null;
    if (!found) {
      throw new Error(`Could not find ${path} in this disc image.`);
    }
    return found;
  }

  async function readSourceBytes(source, start, end) {
    if (source instanceof Uint8Array) {
      return source.subarray(start, end);
    }
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  function ceXaPath(fileIndex) {
    if (!Number.isInteger(fileIndex) || fileIndex < 0 || fileIndex > CE_MAX_XA_FILE_INDEX) {
      throw new Error('This Community Edition track points to an unknown XA file.');
    }
    if (fileIndex < 4) {
      return `XA/BUST2_0${fileIndex + 1}.XA`;
    }
    return `XA/BUST2E${String(fileIndex - 3).padStart(2, '0')}.XA`;
  }

  function resolveCeTrack(exe, track, song) {
    const SongDisc = getSongDisc();
    if (!Number.isInteger(track) || track < 0 || track >= CE_TRACK_COUNT) {
      throw new Error('This song has an invalid Community Edition track number.');
    }
    if (exe !== undefined && exe !== null) {
      if (!SongDisc.isCeExe(exe)) {
        throw new Error('This is not a Community Edition executable.');
      }
      const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
      const loadAddr = view.getUint32(EXE_LOAD_ADDR_OFF, true);
      const trackMapOff = EXE_HEADER_BYTES + (CE_TRACK_MAP_ADDR - loadAddr);
      if (trackMapOff < EXE_HEADER_BYTES || trackMapOff + CE_TRACK_COUNT > exe.byteLength) {
        throw new Error('This is not a Community Edition executable.');
      }
      const physical = exe[trackMapOff + track];
      const fileIndex = physical >> 3;
      const channel = physical & 7;
      return { path: ceXaPath(fileIndex), channel };
    }
    if (typeof song.xaPath === 'string' && Number.isInteger(song.channel)) {
      return { path: song.xaPath, channel: song.channel };
    }
    throw new Error('The Community Edition executable is needed to locate this song.');
  }

  async function fromDiscSong(params = {}) {
    if (!isPlainObject(params)) {
      throw new Error('Disc song details are required.');
    }
    const { kind, image, exe, song, options } = params;
    const opts = isPlainObject(options) ? options : {};
    const signal = opts.signal || null;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    checkAborted(signal);

    if (kind !== 'usa' && kind !== 'ce') {
      throw new Error('Disc kind must be "usa" or "ce".');
    }
    if (!isPlainObject(song) || !isValidChartObject(song.chart)) {
      throw new Error('This disc song is missing a valid dance chart.');
    }

    const SongDisc = getSongDisc();
    let track;
    let xaFilePath;
    let targetChannel;

    if (kind === 'usa') {
      // In SongDisc.readSongs, song.song is the USA XA track index (0..11).
      track = song.song;
      if (!Number.isInteger(track) || track < 0 || track >= 32) {
        throw new Error('This song has an invalid disc track number.');
      }
      xaFilePath = SongDisc.xaPath(track);
      targetChannel = track & 7;
    } else {
      // In SongDisc.readCeSongs, song.track (falling back to song.song) is the CE XA track index.
      track = Number.isInteger(song.track) ? song.track : song.song;
      const ceInfo = resolveCeTrack(exe, track, song);
      xaFilePath = ceInfo.path;
      targetChannel = ceInfo.channel;
    }

    const title = typeof song.title === 'string' && song.title.trim()
      ? song.title.trim()
      : SongDisc.songTitle(track);

    const stopSeconds = typeof song.seconds === 'number' && Number.isFinite(song.seconds) && song.seconds > 0
      ? song.seconds
      : null;

    const maxAudioSectors = stopSeconds !== null
      ? Math.ceil((stopSeconds * SAMPLE_RATE) / SAMPLES_PER_STEREO_SECTOR) + 1
      : Infinity;

    const entry = findDiscFile(image, xaFilePath);
    const source = image._internal.source;
    const audioBodies = [];

    let remaining = entry.sectors;
    let fileSecIdx = 0;
    let curLba = entry.lba;

    while (remaining > 0 && audioBodies.length < maxAudioSectors) {
      checkAborted(signal);

      const batch = maxAudioSectors === Infinity
        ? Math.min(remaining, MAX_READ_SECTORS)
        : Math.min(remaining, Math.max(8, (maxAudioSectors - audioBodies.length) * 8), MAX_READ_SECTORS);

      const raw = await readSourceBytes(
        source,
        curLba * RAW_SECTOR_BYTES,
        (curLba + batch) * RAW_SECTOR_BYTES
      );
      checkAborted(signal);

      for (let i = 0; i < batch && audioBodies.length < maxAudioSectors; i++) {
        const base = i * RAW_SECTOR_BYTES;
        const ch = raw[base + SUBHEADER_OFF + 1];
        const sm = raw[base + SUBHEADER_OFF + 2];
        const idx = fileSecIdx + i;

        if (kind === 'ce' && idx === entry.sectors - 1 && (sm & SUBMODE_EOF) !== 0 && (sm & SUBMODE_MEDIA_MASK) === 0) {
          continue;
        }

        if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === targetChannel) {
          // Copy the 2336-byte Mode 2 Form 2 body (subheader + 18 sound groups + pad + EDC).
          audioBodies.push(raw.slice(base + SUBHEADER_OFF, base + SUBHEADER_OFF + SECTOR_BYTES));
        }
      }

      fileSecIdx += batch;
      curLba += batch;
      remaining -= batch;

      if (onProgress && maxAudioSectors !== Infinity) {
        onProgress(Math.min(0.2, 0.2 * (audioBodies.length / maxAudioSectors)));
      }
    }

    if (audioBodies.length === 0) {
      throw new Error(`No audio was found for ${title} on this disc.`);
    }

    const sectorBytes = new Uint8Array(audioBodies.length * SECTOR_BYTES);
    for (let i = 0; i < audioBodies.length; i++) {
      sectorBytes.set(audioBodies[i], i * SECTOR_BYTES);
    }

    const decodeOpts = onProgress
      ? { ...opts, onProgress: (frac) => onProgress(0.2 + 0.8 * frac) }
      : opts;
    const decoded = await decodeAudio(sectorBytes, decodeOpts);

    return finalizeSong({
      source: kind,
      id: opts.id !== undefined ? opts.id : `${kind}:${track}`,
      title,
      rawChart: song.chart,
      stopSeconds,
      syncFrames: 0,
      decoded,
      warnings: []
    });
  }

  function createLoader() {
    let hasKept = false;
    let keptKey = null;
    let keptSong = null;
    let activeController = null;
    let activeToken = 0;

    function abortActive() {
      if (activeController) {
        const ctrl = activeController;
        activeController = null;
        ctrl.abort();
      }
    }

    async function load(key, makeSong) {
      if (hasKept && key === keptKey) {
        if (activeController) {
          activeToken++;
          abortActive();
        }
        return keptSong;
      }

      if (typeof makeSong !== 'function') {
        throw new Error('A song loader function is required.');
      }

      abortActive();
      const token = ++activeToken;
      const controller = new AbortController();
      activeController = controller;

      try {
        const song = await makeSong({ signal: controller.signal });
        if (token !== activeToken || controller.signal.aborted) {
          throw makeAbortError();
        }
        activeController = null;
        hasKept = true;
        keptKey = key;
        keptSong = song;
        return song;
      } catch (err) {
        if (token !== activeToken || controller.signal.aborted) {
          throw makeAbortError();
        }
        activeController = null;
        throw err;
      }
    }

    function clear() {
      activeToken++;
      abortActive();
      hasKept = false;
      keptKey = null;
      keptSong = null;
    }

    function current() {
      return hasKept ? keptSong : null;
    }

    return {
      load,
      clear,
      current
    };
  }

  return {
    SAMPLE_RATE,
    SECTOR_BYTES,
    SAMPLES_PER_STEREO_SECTOR,
    decodeAudio,
    fromPackage,
    fromQueueItem,
    listQueue,
    fromDiscSong,
    createLoader
  };
});
