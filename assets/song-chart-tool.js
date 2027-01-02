/* Song dance chart scanning, session state, form parsing, and summary helpers (no DOM). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongChartTool = api;
})(globalThis, function (root) {
  'use strict';

  const SLOT_BYTES = 64;
  const MIN_ROW_BYTES = 128;
  const MAX_ROW_BYTES = 2048;
  const TRACK_END_MARKER = 0xff;
  const WHOLE_NUMBER_RE = /^-?\d+$/;
  const LONG_SONG_EXTRA_SECONDS = 10;
  const XA_DEFAULT_SAMPLE_RATE = 37800;
  const XA_SOUND_GROUPS_PER_SECTOR = 18;
  const XA_SAMPLES_PER_GROUP_STEREO = 112;
  const XA_SAMPLES_PER_GROUP_MONO = 224;
  const BEATS_PER_BAR = 4;
  const SOLO_TYPES = [1, 2];
  const RETAIL_SOLO_BEATS = [8, 16, 20];
  const SECTION_TYPE_LABELS = {
    0: 'Nobody',
    1: 'Player 1 only',
    2: 'Player 2 only',
    3: 'Both players'
  };
  let textDecoder = null;

  function decodeUtf8(bytes) {
    if (!textDecoder) textDecoder = new TextDecoder('utf-8');
    return textDecoder.decode(bytes);
  }

  function getSongChart() {
    if (root.SongChart) return root.SongChart;
    if (typeof require === 'function') return require('./song-chart.js');
    throw new Error('SongChart is not available.');
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function slotEqual(a, b, slotStart) {
    for (let i = 0; i < SLOT_BYTES; i++) {
      if (a[slotStart + i] !== b[slotStart + i]) return false;
    }
    return true;
  }

  function headerTracks(bytes) {
    const end = bytes.subarray(0, SLOT_BYTES).indexOf(TRACK_END_MARKER);
    if (end < 0) return [];
    const tracks = new Array(end);
    for (let i = 0; i < end; i++) tracks[i] = bytes[i];
    return tracks;
  }

  async function findChartRows(archive) {
    if (!archive || !Array.isArray(archive.entries) || typeof archive.read !== 'function') {
      throw new Error('Expected an opened BUST2.BIN archive.');
    }
    const SC = getSongChart();
    const results = [];

    for (const entry of archive.entries) {
      if (!entry || entry.empty) continue;
      const size = entry.size;
      if (size < MIN_ROW_BYTES || size > MAX_ROW_BYTES || size % SLOT_BYTES !== 0) continue;

      let bytes;
      let entries;
      try {
        bytes = await archive.read(entry.index);
        if (!(bytes instanceof Uint8Array) || bytes.length !== size) continue;
        entries = SC.parseRow(bytes);
      } catch (_) {
        continue;
      }

      if (!entries.length) continue;
      if (size !== SLOT_BYTES * (entries.length + 1)) continue;

      let headerPaddingZero = true;
      for (let i = entries.length + 1; i < SLOT_BYTES; i++) {
        if (bytes[i] !== 0) {
          headerPaddingZero = false;
          break;
        }
      }
      if (!headerPaddingZero) continue;

      let allValid = true;
      for (let i = 0; i < entries.length; i++) {
        if (SC.checkChart(entries[i].chart, { maxBeats: SC.TABLE_BEATS }).length > 0) {
          allValid = false;
          break;
        }
      }
      if (!allValid) continue;

      results.push({ row: entry.index, size, entries });
    }

    return results;
  }

  function createSession(rowBytesByRow) {
    const SC = getSongChart();
    const rows = new Map();

    const addRow = (rawRow, rawBytes) => {
      const row = typeof rawRow === 'number' ? rawRow : Number(rawRow);
      if (!Number.isInteger(row) || row < 0) {
        throw new Error(`Invalid chart row number: ${rawRow}`);
      }
      if (!(rawBytes instanceof Uint8Array)) {
        throw new Error(`Chart row ${row} bytes must be a Uint8Array.`);
      }
      const original = rawBytes.slice();
      const tracks = headerTracks(original);
      rows.set(row, {
        row,
        original,
        current: original.slice(),
        tracks
      });
    };

    if (rowBytesByRow instanceof Map) {
      for (const [k, v] of rowBytesByRow.entries()) addRow(k, v);
    } else if (rowBytesByRow && typeof rowBytesByRow === 'object') {
      for (const k of Object.keys(rowBytesByRow)) addRow(k, rowBytesByRow[k]);
    } else {
      throw new Error('Expected a Map or object mapping row numbers to Uint8Array.');
    }

    function getRecord(row) {
      const rec = rows.get(row);
      if (!rec) throw new Error(`Row ${row} is not in this session.`);
      return rec;
    }

    function entries(row) {
      const rec = getRecord(row);
      return SC.parseRow(rec.current);
    }

    function setChart(row, track, chart) {
      const rec = getRecord(row);
      const next = SC.replaceInRow(rec.current, track, chart);
      rec.current = next;
    }

    function resetChart(row, track) {
      const rec = getRecord(row);
      const idx = rec.tracks.indexOf(track);
      if (idx === -1) throw new Error(`Track ${track} is not in row ${row}.`);
      const slotStart = (idx + 1) * SLOT_BYTES;
      rec.current.set(rec.original.subarray(slotStart, slotStart + SLOT_BYTES), slotStart);
    }

    function isChanged(row, track) {
      const rec = rows.get(row);
      if (!rec) return false;
      if (track === undefined) return !bytesEqual(rec.original, rec.current);
      const idx = rec.tracks.indexOf(track);
      if (idx === -1) return false;
      return !slotEqual(rec.original, rec.current, (idx + 1) * SLOT_BYTES);
    }

    function changedRows() {
      const out = [];
      for (const rec of rows.values()) {
        if (bytesEqual(rec.original, rec.current)) continue;
        const changedTracks = [];
        for (let i = 0; i < rec.tracks.length; i++) {
          const slotStart = (i + 1) * SLOT_BYTES;
          if (!slotEqual(rec.original, rec.current, slotStart)) {
            changedTracks.push(rec.tracks[i]);
          }
        }
        const label = changedTracks.length === 1 ? 'track' : 'tracks';
        const note = changedTracks.length
          ? `Dance chart: ${label} ${changedTracks.join(', ')}`
          : 'Dance chart';
        out.push({
          row: rec.row,
          data: rec.current.slice(),
          note
        });
      }
      out.sort((a, b) => a.row - b.row);
      return out;
    }

    return { entries, setChart, resetChart, isChanged, changedRows };
  }

  function parseWholeNumber(raw, fieldLabel, problems) {
    if (typeof raw === 'number') {
      if (Number.isInteger(raw) && Number.isSafeInteger(raw)) return raw;
      problems.push(`${fieldLabel} must be a whole number.`);
      return null;
    }
    if (typeof raw !== 'string') {
      problems.push(`${fieldLabel} must be a whole number.`);
      return null;
    }
    const trimmed = raw.trim();
    if (!WHOLE_NUMBER_RE.test(trimmed)) {
      problems.push(`${fieldLabel} must be a whole number.`);
      return null;
    }
    const n = Number(trimmed);
    if (!Number.isSafeInteger(n)) {
      problems.push(`${fieldLabel} must be a whole number.`);
      return null;
    }
    return n;
  }

  function chartFromFields(fields) {
    const SC = getSongChart();
    const problems = [];
    if (!fields || typeof fields !== 'object') {
      return { chart: null, problems: ['Chart fields are missing.'] };
    }

    const firstBeat = parseWholeNumber(fields.firstBeat, 'First beat', problems);
    const frames = parseWholeNumber(fields.frames, 'Frames', problems);
    const beats = parseWholeNumber(fields.beats, 'Beats', problems);
    const introBeats = parseWholeNumber(fields.introBeats, 'Intro beats', problems);

    const sections = [];
    if (!Array.isArray(fields.sections)) {
      problems.push('Sections must be an array.');
    } else {
      for (let i = 0; i < fields.sections.length; i++) {
        const rawSec = fields.sections[i];
        if (!rawSec || typeof rawSec !== 'object') {
          problems.push(`Section ${i + 1} must be an object.`);
          continue;
        }
        const secBeats = parseWholeNumber(rawSec.beats, `Section ${i + 1} beats`, problems);
        const secType = parseWholeNumber(rawSec.type, `Section ${i + 1} type`, problems);
        sections.push({ beats: secBeats, type: secType });
      }
    }

    const chart = { firstBeat, frames, beats, introBeats, sections };
    if (problems.length > 0) {
      return { chart, problems };
    }

    return { chart, problems: SC.checkChart(chart) };
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function summary(chart) {
    if (!chart || typeof chart !== 'object') {
      return { bpm: null, startSeconds: null, endSeconds: null, sectionBeats: 0 };
    }
    const SC = getSongChart();
    const hasFirst = isFiniteNumber(chart.firstBeat);
    const hasFrames = isFiniteNumber(chart.frames);
    const hasPosFrames = hasFrames && chart.frames > 0;
    const hasPosBeats = isFiniteNumber(chart.beats) && chart.beats > 0;

    let bpm = null;
    if (hasPosFrames && hasPosBeats) {
      const rawBpm = SC.bpm(chart);
      if (Number.isFinite(rawBpm)) bpm = rawBpm;
    }

    const startSeconds = hasFirst ? chart.firstBeat / SC.FPS : null;
    const endSeconds = hasFirst && hasFrames ? (chart.firstBeat + chart.frames) / SC.FPS : null;

    let sectionBeats = 0;
    if (Array.isArray(chart.sections)) {
      for (let i = 0; i < chart.sections.length; i++) {
        const sec = chart.sections[i];
        if (sec && isFiniteNumber(sec.beats)) sectionBeats += sec.beats;
      }
    }

    return { bpm, startSeconds, endSeconds, sectionBeats };
  }

  function readStoredZipEntry(bytes, targetName) {
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('Song Audio package must be a Uint8Array.');
    }
    if (bytes.length < 4) {
      throw new Error('Not a valid .zip file.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const firstSig = view.getUint32(0, true);

    let eocdPos = -1;
    if (bytes.length >= 22) {
      const minPos = Math.max(0, bytes.length - 65557);
      for (let i = bytes.length - 22; i >= minPos; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
          const commentLen = view.getUint16(i + 20, true);
          if (i + 22 + commentLen === bytes.length) {
            eocdPos = i;
            break;
          }
        }
      }
    }

    if (eocdPos === -1) {
      if (firstSig === 0x04034b50) {
        throw new Error('Song Audio package .zip is truncated.');
      }
      throw new Error('Not a valid .zip file.');
    }

    const diskNum = view.getUint16(eocdPos + 4, true);
    const cdDisk = view.getUint16(eocdPos + 6, true);
    if (diskNum !== 0 || cdDisk !== 0) {
      throw new Error('Multi-disk .zip archives are not supported.');
    }

    const entryCount = view.getUint16(eocdPos + 10, true);
    const cdSize = view.getUint32(eocdPos + 12, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);
    const cdEnd = cdOffset + cdSize;
    if (cdEnd > eocdPos) {
      throw new Error('Song Audio package .zip is truncated.');
    }

    let pos = cdOffset;
    let found = null;
    for (let i = 0; i < entryCount; i++) {
      if (pos + 46 > cdEnd || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error('Song Audio package .zip is truncated.');
      }
      const method = view.getUint16(pos + 10, true);
      const compSize = view.getUint32(pos + 20, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const nextPos = pos + 46 + nameLen + extraLen + commentLen;
      if (nextPos > cdEnd) {
        throw new Error('Song Audio package .zip is truncated.');
      }

      const name = decodeUtf8(bytes.subarray(pos + 46, pos + 46 + nameLen));
      if (localOffset + 30 > eocdPos || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('Song Audio package .zip is truncated.');
      }
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compSize;
      if (dataEnd > eocdPos) {
        throw new Error('Song Audio package .zip is truncated.');
      }

      if (name === targetName) {
        found = { method, data: bytes.subarray(dataStart, dataEnd) };
      }
      pos = nextPos;
    }

    if (!found) {
      throw new Error(`Song Audio package is missing ${targetName}.`);
    }
    if (found.method !== 0) {
      throw new Error(`Song Audio package entry ${targetName} is compressed; only stored .zip entries are supported.`);
    }
    return found.data;
  }

  function readSongLength(bytes) {
    const manifestBytes = readStoredZipEntry(bytes, 'song.json');
    let manifest;
    try {
      manifest = JSON.parse(decodeUtf8(manifestBytes));
    } catch (_) {
      throw new Error('Manifest song.json is not valid JSON.');
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('Manifest song.json must be a JSON object.');
    }
    if (manifest.format !== 'bag2-song-audio') {
      throw new Error('Manifest song.json is not a Song Audio package.');
    }
    if (manifest.version !== 1) {
      throw new Error(`Unsupported Song Audio manifest version: ${manifest.version}.`);
    }

    let seconds = null;
    if (manifest.seconds !== undefined && manifest.seconds !== null) {
      if (!isFiniteNumber(manifest.seconds) || manifest.seconds <= 0) {
        throw new Error('Manifest song.json has an invalid seconds value.');
      }
      seconds = manifest.seconds;
    } else {
      // If seconds is omitted, derive duration from the manifest:
      // 1. Prefer trim.endSeconds - trim.startSeconds (exact trimmed span before XA sector padding).
      // 2. Otherwise compute (sectors * samplesPerSector) / sampleRate for 4-bit XA ADPCM
      //    (18 sound groups/sector * 112 stereo samples/group = 2016, or 4032 for mono; default 37800 Hz).
      const trim = manifest.trim;
      if (
        trim && typeof trim === 'object' &&
        isFiniteNumber(trim.startSeconds) && trim.startSeconds >= 0 &&
        isFiniteNumber(trim.endSeconds) && trim.endSeconds > trim.startSeconds
      ) {
        seconds = trim.endSeconds - trim.startSeconds;
      } else if (Number.isInteger(manifest.sectors) && manifest.sectors > 0) {
        const sampleRate = manifest.sampleRate === undefined ? XA_DEFAULT_SAMPLE_RATE : manifest.sampleRate;
        const channels = manifest.channels === undefined ? 2 : manifest.channels;
        if (isFiniteNumber(sampleRate) && sampleRate > 0 && (channels === 1 || channels === 2)) {
          const perGroup = channels === 1 ? XA_SAMPLES_PER_GROUP_MONO : XA_SAMPLES_PER_GROUP_STEREO;
          seconds = (manifest.sectors * XA_SOUND_GROUPS_PER_SECTOR * perGroup) / sampleRate;
        }
      }
    }

    if (!isFiniteNumber(seconds) || seconds <= 0) {
      throw new Error('Manifest song.json is missing a valid song length.');
    }

    const title = typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title.trim() : null;
    const track = Number.isInteger(manifest.track) && manifest.track >= 0 && manifest.track <= 254
      ? manifest.track
      : null;
    return { seconds, title, track };
  }

  function songLengthNotes(chart, seconds) {
    if (seconds === undefined || seconds === null) return [];
    let num;
    if (typeof seconds === 'string') {
      const trimmed = seconds.trim();
      if (!trimmed) return [];
      num = Number(trimmed);
    } else {
      num = seconds;
    }

    if (!isFiniteNumber(num) || num <= 0) {
      return [{ level: 'error', text: 'Song length must be a positive number.' }];
    }
    if (!chart || typeof chart !== 'object') return [];

    const SC = getSongChart();
    const baseProblems = SC.checkChart(chart);
    const withSongProblems = SC.checkChart(chart, { songSeconds: num });
    const songProblems = withSongProblems.slice(baseProblems.length);
    if (songProblems.length > 0) {
      return songProblems.map(text => ({ level: 'error', text }));
    }

    if (
      Number.isInteger(chart.firstBeat) && chart.firstBeat >= 1 &&
      Number.isInteger(chart.frames) && chart.frames >= 1
    ) {
      const endSeconds = summary(chart).endSeconds;
      if (endSeconds !== null && num - endSeconds > LONG_SONG_EXTRA_SECONDS) {
        const extra = (num - endSeconds).toFixed(2);
        return [{
          level: 'note',
          text: `Song length (${num.toFixed(2)} s) continues ${extra} s after chart end (${endSeconds.toFixed(2)} s).`
        }];
      }
    }

    return [];
  }

  function sectionTypeLabel(type) {
    if (!Number.isInteger(type) || type < 0 || type > 255) return '';
    return Object.prototype.hasOwnProperty.call(SECTION_TYPE_LABELS, type)
      ? SECTION_TYPE_LABELS[type]
      : `Type ${type}`;
  }

  function soloSideLabel(type) {
    if (type === 1) return 'Player 1';
    if (type === 2) return 'Player 2';
    return `Type ${type}`;
  }

  function isSoloType(type) {
    return type === 1 || type === 2;
  }

  function formatSoloLength(beats) {
    if (!Number.isInteger(beats) || beats < 1) return '';
    const bars = beats / BEATS_PER_BAR;
    const barUnit = bars === 1 ? 'bar' : 'bars';
    const beatUnit = beats === 1 ? 'beat' : 'beats';
    return `${bars} ${barUnit} (${beats} ${beatUnit})`;
  }

  function soloLengthWarning(beats) {
    if (RETAIL_SOLO_BEATS.includes(beats)) return null;
    const beatUnit = beats === 1 ? 'beat' : 'beats';
    return `Retail solos last 8, 16, or 20 beats (this solo is ${beats} ${beatUnit}).`;
  }

  function listSolos(chart) {
    if (!chart || typeof chart !== 'object' || !Array.isArray(chart.sections)) return [];
    const solos = [];
    let beat = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!sec || typeof sec !== 'object' || !Number.isInteger(sec.beats) || sec.beats < 1 || !Number.isInteger(sec.type)) {
        return [];
      }
      const startBeat = beat;
      const endBeat = beat + sec.beats;
      beat = endBeat;
      if (!isSoloType(sec.type)) continue;
      const startBar = Math.floor(startBeat / BEATS_PER_BAR) + 1;
      const endBar = Math.floor((endBeat - 1) / BEATS_PER_BAR) + 1;
      const lengthBeats = sec.beats;
      const lengthBars = sec.beats / BEATS_PER_BAR;
      solos.push({
        sectionIndex: i,
        side: sec.type,
        sideLabel: soloSideLabel(sec.type),
        startBeat,
        endBeat,
        startBar,
        endBar,
        lengthBeats,
        lengthBars,
        lengthLabel: formatSoloLength(lengthBeats),
        startAligned: startBeat % BEATS_PER_BAR === 0,
        endAligned: endBeat % BEATS_PER_BAR === 0,
        retailLength: RETAIL_SOLO_BEATS.includes(lengthBeats),
        warning: soloLengthWarning(lengthBeats)
      });
    }
    return solos;
  }

  function parseBarInput(raw, label) {
    let n = null;
    if (typeof raw === 'number') {
      if (Number.isInteger(raw) && Number.isSafeInteger(raw)) n = raw;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (WHOLE_NUMBER_RE.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isSafeInteger(parsed)) n = parsed;
      }
    }
    if (n === null || n < 1) {
      return { bar: null, error: `${label} must be a whole bar number (1 or greater).` };
    }
    return { bar: n, error: null };
  }

  function validateSoloMoveContext(chart, sectionIndex) {
    if (!chart || typeof chart !== 'object' || !Array.isArray(chart.sections)) {
      return { error: 'Chart has no sections.' };
    }
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= chart.sections.length) {
      return { error: 'Solo section index is out of range.' };
    }
    let startBeat = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!sec || typeof sec !== 'object' || !Number.isInteger(sec.beats) || sec.beats < 1 || !Number.isInteger(sec.type)) {
        return { error: `Section ${i + 1} has invalid beats or type.` };
      }
      if (i < sectionIndex) startBeat += sec.beats;
    }
    if (!isSoloType(chart.sections[sectionIndex].type)) {
      return { error: `Section ${sectionIndex + 1} is not a solo.` };
    }
    return { error: null, startBeat };
  }

  function moveSoloStart(chart, sectionIndex, targetStartBar) {
    const ctx = validateSoloMoveContext(chart, sectionIndex);
    if (ctx.error) return { ok: false, chart, error: ctx.error };
    const parsedBar = parseBarInput(targetStartBar, 'Start bar');
    if (parsedBar.error) return { ok: false, chart, error: parsedBar.error };
    if (sectionIndex === 0) {
      return { ok: false, chart, error: 'Cannot move solo start: there is no previous section before this solo.' };
    }

    const bar = parsedBar.bar;
    const newStartBeat = (bar - 1) * BEATS_PER_BAR;
    const delta = newStartBeat - ctx.startBeat;
    const prevSec = chart.sections[sectionIndex - 1];
    const soloSec = chart.sections[sectionIndex];
    const nextPrevBeats = prevSec.beats + delta;
    const nextSoloBeats = soloSec.beats - delta;

    if (nextPrevBeats < 1) {
      return { ok: false, chart, error: `Cannot move solo start to bar ${bar}: previous section would drop below 1 beat.` };
    }
    if (nextSoloBeats < 1) {
      return { ok: false, chart, error: `Cannot move solo start to bar ${bar}: solo would drop below 1 beat.` };
    }
    if (nextPrevBeats > 255) {
      return { ok: false, chart, error: `Cannot move solo start to bar ${bar}: previous section would exceed 255 beats.` };
    }
    if (nextSoloBeats > 255) {
      return { ok: false, chart, error: `Cannot move solo start to bar ${bar}: solo would exceed 255 beats.` };
    }
    if (nextPrevBeats === 255 && prevSec.type === 255) {
      return { ok: false, chart, error: `Cannot move solo start to bar ${bar}: previous section would encode as 0xFFFF.` };
    }

    const nextSections = chart.sections.map((s, i) => {
      if (i === sectionIndex - 1) return { beats: nextPrevBeats, type: s.type };
      if (i === sectionIndex) return { beats: nextSoloBeats, type: s.type };
      return { beats: s.beats, type: s.type };
    });
    return { ok: true, chart: Object.assign({}, chart, { sections: nextSections }), error: null };
  }

  function moveSoloEnd(chart, sectionIndex, targetEndBar) {
    const ctx = validateSoloMoveContext(chart, sectionIndex);
    if (ctx.error) return { ok: false, chart, error: ctx.error };
    const parsedBar = parseBarInput(targetEndBar, 'End bar');
    if (parsedBar.error) return { ok: false, chart, error: parsedBar.error };
    if (sectionIndex >= chart.sections.length - 1) {
      return { ok: false, chart, error: 'Cannot move solo end: there is no next section after this solo.' };
    }

    const bar = parsedBar.bar;
    const soloSec = chart.sections[sectionIndex];
    const afterSec = chart.sections[sectionIndex + 1];
    const oldEndBeat = ctx.startBeat + soloSec.beats;
    const newEndBeat = bar * BEATS_PER_BAR;
    const delta = newEndBeat - oldEndBeat;
    const nextSoloBeats = soloSec.beats + delta;
    const nextAfterBeats = afterSec.beats - delta;

    if (nextSoloBeats < 1) {
      return { ok: false, chart, error: `Cannot move solo end to bar ${bar}: solo would drop below 1 beat.` };
    }
    if (nextAfterBeats < 1) {
      return { ok: false, chart, error: `Cannot move solo end to bar ${bar}: next section would drop below 1 beat.` };
    }
    if (nextSoloBeats > 255) {
      return { ok: false, chart, error: `Cannot move solo end to bar ${bar}: solo would exceed 255 beats.` };
    }
    if (nextAfterBeats > 255) {
      return { ok: false, chart, error: `Cannot move solo end to bar ${bar}: next section would exceed 255 beats.` };
    }
    if (nextAfterBeats === 255 && afterSec.type === 255) {
      return { ok: false, chart, error: `Cannot move solo end to bar ${bar}: next section would encode as 0xFFFF.` };
    }

    const nextSections = chart.sections.map((s, i) => {
      if (i === sectionIndex) return { beats: nextSoloBeats, type: s.type };
      if (i === sectionIndex + 1) return { beats: nextAfterBeats, type: s.type };
      return { beats: s.beats, type: s.type };
    });
    return { ok: true, chart: Object.assign({}, chart, { sections: nextSections }), error: null };
  }

  return {
    BEATS_PER_BAR,
    SOLO_TYPES,
    RETAIL_SOLO_BEATS,
    SECTION_TYPE_LABELS,
    sectionTypeLabel,
    findChartRows,
    createSession,
    chartFromFields,
    summary,
    readSongLength,
    songLengthNotes,
    formatSoloLength,
    listSolos,
    moveSoloStart,
    moveSoloEnd
  };
});
