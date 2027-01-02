/* Complete song package (bag2-song v1) validator, builder, and strict zip reader (no DOM). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongExport = api;
})(globalThis, function (root) {
  'use strict';

  const FORMAT = 'bag2-song';
  const VERSION = 1;
  const MAX_JSON_BYTES = 64 * 1024;
  const MAX_CHART_BYTES = 64;
  const CHART_HEADER_BYTES = 8;
  const CHART_END_MARKER = 0xffff;
  const MAX_S16 = 32767;
  const MAX_CHART_BEATS = 416; // SongChart.MAX_BEATS
  const SAMPLE_RATE = 37800;
  const SAMPLES_PER_SECTOR = 2016;
  const SECTOR_BYTES = 2336;
  const SECTOR_SECONDS = SAMPLES_PER_SECTOR / SAMPLE_RATE;
  const EPS = 1e-12;
  const MAX_TRAILING_SECONDS = 10;

  const REQUIRED_FILES = Object.freeze(['audio.xa', 'chart.bin', 'song.json']);
  const TOP_KEYS = Object.freeze(['format', 'version', 'title', 'target', 'stopSeconds', 'syncFrames', 'audio']);
  const TARGET_KEYS = Object.freeze(['stage', 'chartIndex', 'xaTrack']);
  const AUDIO_KEYS = Object.freeze([
    'sectors', 'seconds', 'sampleRate', 'channels', 'bitsPerSample',
    'sectorBytes', 'fileNumber', 'channelNumber', 'gainDb', 'trim'
  ]);
  const TRIM_KEYS = Object.freeze(['startSeconds', 'endSeconds']);

  let crcTable = null;
  let textEncoder = null;
  let textDecoder = null;

  function getSongAudioTool() {
    if (root.SongAudioTool) return root.SongAudioTool;
    if (typeof require === 'function') return require('./song-audio-tool.js');
    throw new Error('SongAudioTool module is not available.');
  }

  function getSongChart() {
    if (root.SongChart) return root.SongChart;
    if (typeof require === 'function') return require('./song-chart.js');
    throw new Error('SongChart module is not available.');
  }

  function encodeUtf8(str) {
    if (!textEncoder) textEncoder = new TextEncoder();
    return textEncoder.encode(str);
  }

  function decodeUtf8Strict(bytes) {
    if (!textDecoder) textDecoder = new TextDecoder('utf-8', { fatal: true });
    return textDecoder.decode(bytes);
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

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function checkExactKeys(obj, allowedKeys, label, errors, requireAll) {
    const allowed = new Set(allowedKeys);
    const keys = Object.keys(obj);
    for (const key of keys) {
      if (!allowed.has(key)) {
        errors.push(`Unknown key "${key}" in ${label}.`);
      }
    }
    if (requireAll) {
      for (const key of allowedKeys) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) {
          errors.push(`Missing required key "${key}" in ${label}.`);
        }
      }
    }
  }

  function checkTargetValues(stage, chartIndex, xaTrack, errors) {
    if (!Number.isInteger(stage) || stage < 0 || stage > 11) {
      errors.push('Target stage must be a whole number from 0 to 11.');
    }
    if (!Number.isInteger(chartIndex) || chartIndex < 0 || chartIndex > 11) {
      errors.push('Target chart index must be a whole number from 0 to 11.');
    }
    if (!Number.isInteger(xaTrack) || xaTrack < 0 || xaTrack > 223) {
      errors.push('Target XA track must be a whole number from 0 to 223.');
    }
  }

  function checkAudioFields(audio, xaBytes, errors, strictKeys) {
    if (!isPlainObject(audio)) {
      errors.push('Audio metadata must be an object.');
      if (!(xaBytes instanceof Uint8Array) || xaBytes.length === 0) {
        errors.push('Converted XA audio bytes are required.');
      }
      return { valid: false, sectors: null, seconds: null };
    }

    if (strictKeys) {
      checkExactKeys(audio, AUDIO_KEYS, 'song.json audio', errors, true);
    }

    let sectorsValid = false;
    if (!Number.isInteger(audio.sectors) || audio.sectors <= 0) {
      errors.push('Audio sector count must be a positive whole number.');
    } else {
      sectorsValid = true;
    }

    let secondsValid = false;
    if (!isFiniteNumber(audio.seconds) || audio.seconds <= 0) {
      errors.push('Audio length in seconds must be a positive number.');
    } else {
      secondsValid = true;
    }

    const sampleRate = !strictKeys && audio.sampleRate === undefined ? SAMPLE_RATE : audio.sampleRate;
    if (sampleRate !== SAMPLE_RATE) {
      errors.push(`Audio sample rate must be ${SAMPLE_RATE}.`);
    }

    const channels = !strictKeys && audio.channels === undefined ? 2 : audio.channels;
    if (channels !== 2) {
      errors.push('Audio channels must be 2.');
    }

    const bitsPerSample = !strictKeys && audio.bitsPerSample === undefined ? 4 : audio.bitsPerSample;
    if (bitsPerSample !== 4) {
      errors.push('Audio bits per sample must be 4.');
    }

    const sectorBytes = !strictKeys && audio.sectorBytes === undefined ? SECTOR_BYTES : audio.sectorBytes;
    if (sectorBytes !== SECTOR_BYTES) {
      errors.push(`Audio sector size must be ${SECTOR_BYTES} bytes.`);
    }

    const fileNumber = !strictKeys && audio.fileNumber === undefined ? 1 : audio.fileNumber;
    if (!Number.isInteger(fileNumber) || fileNumber < 0 || fileNumber > 255) {
      errors.push('Audio file number must be a whole number from 0 to 255.');
    }

    const channelNumber = !strictKeys && audio.channelNumber === undefined ? 0 : audio.channelNumber;
    if (!Number.isInteger(channelNumber) || channelNumber < 0 || channelNumber > 31) {
      errors.push('Audio channel number must be a whole number from 0 to 31.');
    }

    const gainDb = !strictKeys && audio.gainDb === undefined ? 0 : audio.gainDb;
    if (!isFiniteNumber(gainDb)) {
      errors.push('Audio gain in dB must be a finite number.');
    }

    const trim = audio.trim;
    if (strictKeys || trim !== undefined) {
      if (!isPlainObject(trim)) {
        errors.push('Audio trim must be an object with startSeconds and endSeconds.');
      } else {
        if (strictKeys) {
          checkExactKeys(trim, TRIM_KEYS, 'song.json audio.trim', errors, true);
        }
        const startOk = isFiniteNumber(trim.startSeconds) && trim.startSeconds >= 0;
        if (!startOk) {
          errors.push('Audio trim startSeconds must be 0 or greater.');
        }
        if (!isFiniteNumber(trim.endSeconds) || (startOk && trim.endSeconds <= trim.startSeconds)) {
          errors.push('Audio trim endSeconds must be greater than startSeconds.');
        }
      }
    } else {
      const startOk = isFiniteNumber(audio.trimStartSeconds) && audio.trimStartSeconds >= 0;
      if (!startOk) {
        errors.push('Audio trim startSeconds must be 0 or greater.');
      }
      if (!isFiniteNumber(audio.trimEndSeconds) || (startOk && audio.trimEndSeconds <= audio.trimStartSeconds)) {
        errors.push('Audio trim endSeconds must be greater than startSeconds.');
      }
    }

    if (!(xaBytes instanceof Uint8Array)) {
      errors.push('audio.xa must be a Uint8Array.');
    } else if (xaBytes.length === 0) {
      errors.push('audio.xa must not be empty.');
    } else if (sectorsValid && xaBytes.length !== audio.sectors * SECTOR_BYTES) {
      errors.push(
        `audio.xa size (${xaBytes.length} bytes) does not match audio.sectors * ${SECTOR_BYTES} (${audio.sectors * SECTOR_BYTES} bytes).`
      );
    }

    if (sectorsValid && secondsValid) {
      const expectedSeconds = (audio.sectors * SAMPLES_PER_SECTOR) / SAMPLE_RATE;
      if (Math.abs(audio.seconds - expectedSeconds) > SECTOR_SECONDS + EPS) {
        errors.push(
          `Audio seconds (${audio.seconds}) differs from sectors * 2016 / 37800 (${expectedSeconds.toFixed(4)} s) by more than one sector.`
        );
      }
    }

    return {
      valid: sectorsValid && secondsValid,
      sectors: sectorsValid ? audio.sectors : null,
      seconds: secondsValid ? audio.seconds : null
    };
  }

  function checkChartFields(chart, syncFrames, syncValid, errors, forEncode) {
    if (!isPlainObject(chart)) {
      errors.push('Chart must be an object.');
      return { firstBeatValid: false, framesValid: false };
    }

    let firstBeatValid = false;
    if (!Number.isInteger(chart.firstBeat)) {
      errors.push('Chart first beat (h0) must be a whole number.');
    } else if (forEncode && (chart.firstBeat < 1 || chart.firstBeat > MAX_S16)) {
      errors.push(`Chart first beat (h0) must be a whole number from 1 to ${MAX_S16}.`);
    } else if (!forEncode && (chart.firstBeat < -32768 || chart.firstBeat > MAX_S16)) {
      errors.push(`Chart first beat (h0) must fit in a signed 16-bit halfword.`);
    } else {
      firstBeatValid = true;
    }

    let framesValid = false;
    if (!Number.isInteger(chart.frames) || chart.frames < 1 || chart.frames > MAX_S16) {
      errors.push(`Chart length in frames (h1) must be a whole number from 1 to ${MAX_S16}.`);
    } else {
      framesValid = true;
    }

    let beatsValid = false;
    if (!Number.isInteger(chart.beats) || chart.beats < 1) {
      errors.push('Chart total beats (h2) must be a whole number of at least 1.');
    } else if (forEncode && chart.beats > MAX_CHART_BEATS) {
      errors.push(`Chart total beats (h2) must be at most ${MAX_CHART_BEATS}.`);
    } else if (chart.beats > MAX_S16) {
      errors.push(`Chart total beats (h2) must be at most ${MAX_S16}.`);
    } else {
      beatsValid = true;
    }

    if (!Number.isInteger(chart.introBeats) || chart.introBeats < 0) {
      errors.push('Chart intro beats (h3) must be a whole number of 0 or more.');
    } else if (beatsValid && chart.introBeats > chart.beats) {
      errors.push(`Chart intro beats (${chart.introBeats}) cannot exceed total beats (${chart.beats}).`);
    }

    if (!Array.isArray(chart.sections)) {
      errors.push('Chart sections must be a list.');
    } else {
      if (chart.sections.length === 0) {
        errors.push('Chart must have at least one section.');
      }
      let sum = 0;
      let allBeatsInt = true;
      for (let i = 0; i < chart.sections.length; i++) {
        const sec = chart.sections[i];
        if (!isPlainObject(sec)) {
          errors.push(`Chart section ${i + 1} must be an object.`);
          allBeatsInt = false;
          continue;
        }
        if (!Number.isInteger(sec.type) || sec.type < 0 || sec.type > 3) {
          errors.push(`Chart section ${i + 1} turn must be 0, 1, 2, or 3.`);
        }
        if (!Number.isInteger(sec.beats) || sec.beats < 1 || sec.beats > 255) {
          errors.push(`Chart section ${i + 1} beats must be a whole number from 1 to 255.`);
          allBeatsInt = false;
        } else {
          sum += sec.beats;
        }
      }
      if (chart.sections.length > 0 && allBeatsInt && beatsValid && sum !== chart.beats) {
        errors.push(`Chart section beats add up to ${sum}, which does not match total beats (${chart.beats}).`);
      }
      const byteLength = CHART_HEADER_BYTES + chart.sections.length * 2 + 2;
      if (byteLength > MAX_CHART_BYTES) {
        errors.push(`chart.bin is ${byteLength} bytes, which exceeds the ${MAX_CHART_BYTES}-byte limit.`);
      }
    }

    if (firstBeatValid && syncValid) {
      const shifted = chart.firstBeat + syncFrames;
      if (shifted < 0 || shifted > MAX_S16) {
        errors.push(`Chart first beat plus sync frames (${shifted}) must be from 0 to ${MAX_S16}.`);
      }
    }

    return { firstBeatValid, framesValid };
  }

  function checkTimingWarnings(chart, syncFrames, stopSeconds, warnings) {
    const fps = getSongChart().FPS;
    const endFrame = chart.firstBeat + syncFrames + chart.frames;
    const stopFrame = stopSeconds * fps;
    if (endFrame > stopFrame) {
      const endSec = (endFrame / fps).toFixed(2);
      warnings.push(`Chart ends at ${endSec} s, after the music stop time (${stopSeconds} s).`);
    } else if (stopFrame - endFrame > MAX_TRAILING_SECONDS * fps) {
      const extraSec = ((stopFrame - endFrame) / fps).toFixed(2);
      warnings.push(`Music continues ${extraSec} s after the chart ends (more than 10 s).`);
    }
  }

  function extractTargets(parts, errors) {
    if (parts.target !== undefined) {
      if (!isPlainObject(parts.target)) {
        errors.push('Target must be an object with stage, chartIndex, and xaTrack.');
        return { stage: undefined, chartIndex: undefined, xaTrack: undefined };
      }
      checkExactKeys(parts.target, TARGET_KEYS, 'target', errors, true);
      return {
        stage: parts.target.stage,
        chartIndex: parts.target.chartIndex,
        xaTrack: parts.target.xaTrack
      };
    }
    return {
      stage: parts.stage,
      chartIndex: parts.chartIndex,
      xaTrack: parts.xaTrack
    };
  }

  function buildManifestFromParts(parts) {
    const SAT = getSongAudioTool();
    const audioIn = parts.audio;
    const described = SAT.describe({
      title: parts.title,
      sectors: audioIn.sectors,
      seconds: audioIn.seconds,
      fileNumber: audioIn.fileNumber,
      channelNumber: audioIn.channelNumber,
      gainDb: audioIn.gainDb,
      trim: audioIn.trim,
      trimStartSeconds: audioIn.trimStartSeconds,
      trimEndSeconds: audioIn.trimEndSeconds
    });

    const stage = parts.target !== undefined ? parts.target.stage : parts.stage;
    const chartIndex = parts.target !== undefined ? parts.target.chartIndex : parts.chartIndex;
    const xaTrack = parts.target !== undefined ? parts.target.xaTrack : parts.xaTrack;

    return {
      format: FORMAT,
      version: VERSION,
      title: described.title,
      target: {
        stage,
        chartIndex,
        xaTrack
      },
      stopSeconds: parts.stopSeconds,
      syncFrames: parts.syncFrames,
      audio: {
        sectors: described.sectors,
        seconds: described.seconds,
        sampleRate: described.sampleRate,
        channels: described.channels,
        bitsPerSample: described.bitsPerSample,
        sectorBytes: described.sectorBytes,
        fileNumber: described.fileNumber,
        channelNumber: described.channelNumber,
        gainDb: described.gainDb,
        trim: {
          startSeconds: described.trim.startSeconds,
          endSeconds: described.trim.endSeconds
        }
      }
    };
  }

  function checkPackage(parts) {
    const errors = [];
    const warnings = [];

    if (!isPlainObject(parts)) {
      errors.push('Package inputs must be an object.');
      return { errors, warnings };
    }

    if (typeof parts.title !== 'string' || !parts.title.trim()) {
      errors.push('Song title must not be empty.');
    }

    const targets = extractTargets(parts, errors);
    checkTargetValues(targets.stage, targets.chartIndex, targets.xaTrack, errors);

    const audioCheck = checkAudioFields(parts.audio, parts.xaBytes, errors, false);

    let stopValid = false;
    if (!Number.isInteger(parts.stopSeconds) || parts.stopSeconds < 1 || parts.stopSeconds > 65535) {
      errors.push('Music stop time must be a whole number from 1 to 65535 seconds.');
    } else {
      stopValid = true;
      if (audioCheck.seconds !== null && parts.stopSeconds > audioCheck.seconds) {
        errors.push(`Music stop time (${parts.stopSeconds} s) cannot exceed audio length (${audioCheck.seconds.toFixed(2)} s).`);
      }
    }

    let syncValid = false;
    if (!Number.isInteger(parts.syncFrames) || parts.syncFrames < -600 || parts.syncFrames > 600) {
      errors.push('Sync frames must be a whole number from -600 to 600.');
    } else {
      syncValid = true;
    }

    const chartCheck = checkChartFields(parts.chart, parts.syncFrames, syncValid, errors, true);

    let manifestForSize = null;
    if (errors.length === 0) {
      manifestForSize = buildManifestFromParts(parts);
    } else if (typeof parts.title === 'string' && parts.title.trim()) {
      const audioIn = isPlainObject(parts.audio) ? parts.audio : {};
      const trimIn = isPlainObject(audioIn.trim) ? audioIn.trim : {};
      manifestForSize = {
        format: FORMAT,
        version: VERSION,
        title: parts.title.trim(),
        target: {
          stage: targets.stage,
          chartIndex: targets.chartIndex,
          xaTrack: targets.xaTrack
        },
        stopSeconds: parts.stopSeconds,
        syncFrames: parts.syncFrames,
        audio: {
          sectors: audioIn.sectors,
          seconds: audioIn.seconds,
          sampleRate: SAMPLE_RATE,
          channels: 2,
          bitsPerSample: 4,
          sectorBytes: SECTOR_BYTES,
          fileNumber: audioIn.fileNumber === undefined ? 1 : audioIn.fileNumber,
          channelNumber: audioIn.channelNumber === undefined ? 0 : audioIn.channelNumber,
          gainDb: audioIn.gainDb === undefined ? 0 : audioIn.gainDb,
          trim: {
            startSeconds: trimIn.startSeconds !== undefined ? trimIn.startSeconds : audioIn.trimStartSeconds,
            endSeconds: trimIn.endSeconds !== undefined ? trimIn.endSeconds : audioIn.trimEndSeconds
          }
        }
      };
    }
    if (manifestForSize) {
      const jsonBytes = encodeUtf8(JSON.stringify(manifestForSize, null, 2) + '\n');
      if (jsonBytes.length > MAX_JSON_BYTES) {
        errors.push(`song.json is ${jsonBytes.length} bytes, which exceeds the ${MAX_JSON_BYTES}-byte limit.`);
      }
    }

    if (chartCheck.firstBeatValid && chartCheck.framesValid && syncValid && stopValid) {
      checkTimingWarnings(parts.chart, parts.syncFrames, parts.stopSeconds, warnings);
    }

    return { errors, warnings };
  }

  function buildPackage(parts) {
    const { errors } = checkPackage(parts);
    if (errors.length > 0) {
      const err = new Error(errors.join('\n'));
      err.errors = errors.slice();
      throw err;
    }

    const SAT = getSongAudioTool();
    const SC = getSongChart();

    const manifest = buildManifestFromParts(parts);
    const jsonBytes = encodeUtf8(JSON.stringify(manifest, null, 2) + '\n');
    const chartBytes = SC.encodeChart(parts.chart, { maxBytes: MAX_CHART_BYTES });

    return SAT.buildZip([
      { name: 'audio.xa', data: parts.xaBytes },
      { name: 'chart.bin', data: chartBytes },
      { name: 'song.json', data: jsonBytes }
    ]);
  }

  function readZipStrict(zipBytes, errors) {
    if (!(zipBytes instanceof Uint8Array)) {
      errors.push('Zip archive must be a Uint8Array.');
      return null;
    }
    if (zipBytes.length < 22) {
      errors.push('Zip archive is too short to be valid.');
      return null;
    }

    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const minEocd = Math.max(0, zipBytes.length - 22 - 65535);
    let eocdPos = -1;
    for (let pos = zipBytes.length - 22; pos >= minEocd; pos--) {
      if (view.getUint32(pos, true) === 0x06054b50) {
        const commentLen = view.getUint16(pos + 20, true);
        if (pos + 22 + commentLen === zipBytes.length) {
          eocdPos = pos;
          break;
        }
      }
    }
    if (eocdPos === -1) {
      errors.push('Zip archive is missing its end-of-central-directory record.');
      return null;
    }

    const diskNum = view.getUint16(eocdPos + 4, true);
    const cdDisk = view.getUint16(eocdPos + 6, true);
    const diskEntries = view.getUint16(eocdPos + 8, true);
    const totalEntries = view.getUint16(eocdPos + 10, true);
    const cdSize = view.getUint32(eocdPos + 12, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);

    if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
      errors.push('Multi-disk zip archives are not supported.');
      return null;
    }
    if (cdOffset + cdSize > eocdPos) {
      errors.push('Zip central directory extends past the end of the archive.');
      return null;
    }

    const files = new Map();
    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;
    let count = 0;

    while (pos < cdEnd) {
      if (pos + 46 > cdEnd || view.getUint32(pos, true) !== 0x02014b50) {
        errors.push('Zip central directory entry is corrupted.');
        return null;
      }
      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const expectedCrc = view.getUint32(pos + 16, true);
      const compSize = view.getUint32(pos + 20, true);
      const uncompSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);

      if (pos + 46 + nameLen + extraLen + commentLen > cdEnd) {
        errors.push('Zip central directory entry is truncated.');
        return null;
      }
      let name;
      try {
        name = decodeUtf8Strict(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
      } catch (_) {
        errors.push('Zip entry name is not valid UTF-8.');
        return null;
      }

      if (files.has(name)) {
        errors.push(`Zip archive contains duplicate entry "${name}".`);
        pos += 46 + nameLen + extraLen + commentLen;
        count++;
        continue;
      }

      if ((flags & 0x0001) !== 0) {
        errors.push(`Zip entry "${name}" is encrypted, which is not supported.`);
      } else if (method !== 0) {
        errors.push(`Zip entry "${name}" uses unsupported compression method ${method}.`);
      } else if (compSize !== uncompSize) {
        errors.push(`Zip entry "${name}" has mismatched compressed and uncompressed sizes.`);
      } else if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
        errors.push(`Zip entry "${name}" has an invalid local file header.`);
      } else {
        const localFlags = view.getUint16(localOffset + 6, true);
        const localMethod = view.getUint16(localOffset + 8, true);
        const localCrc = view.getUint32(localOffset + 14, true);
        const localCompSize = view.getUint32(localOffset + 18, true);
        const localUncompSize = view.getUint32(localOffset + 22, true);
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        let localName = null;
        if (localOffset + 30 + localNameLen <= cdOffset) {
          try {
            localName = decodeUtf8Strict(zipBytes.subarray(localOffset + 30, localOffset + 30 + localNameLen));
          } catch (_) {
            localName = null;
          }
        }
        if ((localFlags & 0x0001) !== 0) {
          errors.push(`Zip entry "${name}" is encrypted, which is not supported.`);
        } else if (localMethod !== method) {
          errors.push(`Zip entry "${name}" local header compression method does not match central directory.`);
        } else if (localName !== name) {
          errors.push(`Zip entry "${name}" local header name does not match central directory.`);
        } else if ((localFlags & 0x0008) === 0 && (localCompSize !== compSize || localUncompSize !== uncompSize || localCrc !== expectedCrc)) {
          errors.push(`Zip entry "${name}" local header metadata does not match central directory.`);
        } else if (dataStart + compSize > cdOffset) {
          errors.push(`Zip entry "${name}" data extends past the central directory.`);
        } else {
          const data = zipBytes.slice(dataStart, dataStart + compSize);
          if (crc32(data) !== expectedCrc) {
            errors.push(`Zip entry "${name}" failed CRC-32 check.`);
          } else {
            files.set(name, data);
          }
        }
      }

      pos += 46 + nameLen + extraLen + commentLen;
      count++;
    }

    if (count !== totalEntries) {
      errors.push(`Zip central directory entry count (${count}) does not match header (${totalEntries}).`);
    }

    return files;
  }

  function readZip(zipBytes) {
    const errors = [];
    const files = readZipStrict(zipBytes, errors);
    if (!files || errors.length > 0) {
      const err = new Error(errors.join('\n') || 'Invalid zip archive.');
      err.errors = errors.slice();
      throw err;
    }
    return files;
  }

  function readPackage(zipBytes) {
    const errors = [];
    const warnings = [];
    const files = readZipStrict(zipBytes, errors);

    if (!files) {
      const err = new Error(errors.join('\n'));
      err.errors = errors.slice();
      throw err;
    }

    const requiredSet = new Set(REQUIRED_FILES);
    for (const name of REQUIRED_FILES) {
      if (!files.has(name)) {
        errors.push(`Zip archive is missing required file "${name}".`);
      }
    }
    for (const name of files.keys()) {
      if (!requiredSet.has(name)) {
        errors.push(`Zip archive contains unexpected file "${name}".`);
      }
    }

    const xaBytes = files.get('audio.xa') || null;
    const chartBytes = files.get('chart.bin') || null;
    const jsonBytes = files.get('song.json') || null;

    let manifest = null;
    if (jsonBytes) {
      if (jsonBytes.length > MAX_JSON_BYTES) {
        errors.push(`song.json is ${jsonBytes.length} bytes, which exceeds the ${MAX_JSON_BYTES}-byte limit.`);
      } else {
        try {
          const text = decodeUtf8Strict(jsonBytes);
          const parsed = JSON.parse(text);
          if (!isPlainObject(parsed)) {
            errors.push('song.json must contain a JSON object.');
          } else {
            manifest = parsed;
          }
        } catch (err) {
          errors.push(`song.json is not valid UTF-8 JSON: ${err && err.message ? err.message : String(err)}`);
        }
      }
    }

    let stopValid = false;
    let syncValid = false;
    if (manifest) {
      checkExactKeys(manifest, TOP_KEYS, 'song.json', errors, true);

      if (manifest.format !== FORMAT) {
        errors.push(`song.json format must be "${FORMAT}".`);
      }
      if (manifest.version !== VERSION) {
        errors.push(`song.json version must be ${VERSION}.`);
      }
      if (typeof manifest.title !== 'string' || !manifest.title.trim()) {
        errors.push('Song title must not be empty.');
      }

      if (!isPlainObject(manifest.target)) {
        errors.push('song.json target must be an object with stage, chartIndex, and xaTrack.');
      } else {
        checkExactKeys(manifest.target, TARGET_KEYS, 'song.json target', errors, true);
        checkTargetValues(manifest.target.stage, manifest.target.chartIndex, manifest.target.xaTrack, errors);
      }

      const audioCheck = checkAudioFields(manifest.audio, xaBytes, errors, true);

      if (!Number.isInteger(manifest.stopSeconds) || manifest.stopSeconds < 1 || manifest.stopSeconds > 65535) {
        errors.push('Music stop time must be a whole number from 1 to 65535 seconds.');
      } else {
        stopValid = true;
        if (audioCheck.seconds !== null && manifest.stopSeconds > audioCheck.seconds) {
          errors.push(`Music stop time (${manifest.stopSeconds} s) cannot exceed audio length (${audioCheck.seconds.toFixed(2)} s).`);
        }
      }

      if (!Number.isInteger(manifest.syncFrames) || manifest.syncFrames < -600 || manifest.syncFrames > 600) {
        errors.push('Sync frames must be a whole number from -600 to 600.');
      } else {
        syncValid = true;
      }
    }

    let chart = null;
    if (chartBytes) {
      if (chartBytes.length > MAX_CHART_BYTES) {
        errors.push(`chart.bin is ${chartBytes.length} bytes, which exceeds the ${MAX_CHART_BYTES}-byte limit.`);
      }
      if (chartBytes.length % 2 !== 0) {
        errors.push(`chart.bin length (${chartBytes.length} bytes) must be a multiple of 2 bytes.`);
      }
      if (chartBytes.length < CHART_HEADER_BYTES + 2) {
        errors.push('chart.bin is too short to contain the header and 0xFFFF end marker.');
      } else {
        const SC = getSongChart();
        try {
          chart = SC.parseChart(chartBytes, 0);
          if (chart.byteLength !== chartBytes.length) {
            errors.push('chart.bin has trailing bytes after the 0xFFFF end marker; no padding is allowed.');
          }
          const chartView = new DataView(chartBytes.buffer, chartBytes.byteOffset, chartBytes.byteLength);
          if (chartBytes.length % 2 === 0 && chartView.getUint16(chartBytes.length - 2, true) !== CHART_END_MARKER) {
            errors.push('chart.bin must end with 0xFFFF as its last halfword.');
          }
          const chartCheck = checkChartFields(
            chart,
            manifest ? manifest.syncFrames : undefined,
            syncValid,
            errors,
            false
          );
          if (chartCheck.firstBeatValid && chartCheck.framesValid && syncValid && stopValid) {
            checkTimingWarnings(chart, manifest.syncFrames, manifest.stopSeconds, warnings);
          }
        } catch (err) {
          errors.push(`chart.bin is invalid: ${err && err.message ? err.message : String(err)}`);
        }
      }
    }

    if (errors.length > 0) {
      const err = new Error(errors.join('\n'));
      err.errors = errors.slice();
      throw err;
    }

    return {
      manifest,
      audio: xaBytes,
      chartBytes,
      chart,
      warnings
    };
  }

  return {
    FORMAT,
    VERSION,
    MAX_JSON_BYTES,
    MAX_CHART_BYTES,
    checkPackage,
    buildPackage,
    readZip,
    readPackage
  };
});
