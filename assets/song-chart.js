/*
 * Bust a Groove 2 (PS1) song dance chart reader, validator, editor, and writer.
 *
 * Binary layout (little-endian):
 * - Chart: s16 firstBeat, s16 frames (53693175/897619 fps PS1 NTSC non-interlaced frames from firstBeat to charted end),
 *   s16 beats (1..416), s16 introBeats (0..beats), then u16 section words
 *   ((beats & 0xFF) | (type << 8)), terminated by 0xFFFF.
 * - Chart row: 64-byte slots up to 2048 bytes (at most 31 charts). Slot 0 lists
 *   one track byte (0..254) per chart, then 0xFF, then zeros. Slots 1..n hold
 *   each chart in order, zero-padded to 64 bytes. Row length is 64 * (n + 1).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongChart = api;
})(globalThis, function () {
  'use strict';

  const HEADER_BYTES = 8;
  const END_MARKER = 0xffff;
  const MAX_S16 = 32767;
  // The game keeps the times of TABLE_BEATS beats and reads up to 15 beats past a chart's last beat (a 4-bar special
  // move in the last bar). Past the table it finds other data: a 432-beat chart freezes the match (division by zero).
  const TABLE_BEATS = 432;
  const MAX_BEATS = TABLE_BEATS - 16;
  const SLOT_BYTES = 64;
  const MAX_ROW_CHARTS = 31;
  const TRACK_END_MARKER = 0xff;
  // One game tick is one PS1 NTSC non-interlaced frame (53693175/897619 = 59.817... fps).
  const FPS_NUM = 53693175;
  const FPS_DEN = 897619;
  const FPS = FPS_NUM / FPS_DEN;

  function failWithProblems(problems, prefix) {
    const text = prefix ? `${prefix}: ${problems.join('; ')}` : problems.join('\n');
    const err = new Error(text);
    err.problems = problems.slice();
    throw err;
  }

  function parseChart(bytes, offset = 0) {
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('Chart data must be a Uint8Array.');
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) {
      throw new Error(`Chart offset ${offset} is out of range for ${bytes.length} bytes.`);
    }
    if (offset + HEADER_BYTES + 2 > bytes.length) {
      throw new Error('Chart data ended before the 0xFFFF end marker.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const firstBeat = view.getInt16(offset, true);
    const frames = view.getInt16(offset + 2, true);
    const beats = view.getInt16(offset + 4, true);
    const introBeats = view.getInt16(offset + 6, true);

    const sections = [];
    let pos = offset + HEADER_BYTES;
    while (pos + 2 <= bytes.length) {
      const word = view.getUint16(pos, true);
      pos += 2;
      if (word === END_MARKER) {
        return {
          firstBeat,
          frames,
          beats,
          introBeats,
          sections,
          byteLength: pos - offset
        };
      }
      sections.push({
        beats: word & 0xff,
        type: (word >>> 8) & 0xff
      });
    }

    throw new Error('Chart data ended before the 0xFFFF end marker.');
  }

  function checkChart(chart, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const maxBytes = opts.maxBytes === undefined ? SLOT_BYTES : opts.maxBytes;
    const songSeconds = opts.songSeconds;
    const problems = [];

    if (!chart || typeof chart !== 'object') {
      problems.push('Chart must be an object.');
      return problems;
    }

    let firstBeatValid = false;
    if (!Number.isInteger(chart.firstBeat)) {
      problems.push('firstBeat must be an integer.');
    } else if (chart.firstBeat < 1) {
      problems.push(`firstBeat must be at least 1 (got ${chart.firstBeat}).`);
    } else if (chart.firstBeat > MAX_S16) {
      problems.push(`firstBeat must be at most ${MAX_S16} to fit in s16 (got ${chart.firstBeat}).`);
    } else {
      firstBeatValid = true;
    }

    let framesValid = false;
    if (!Number.isInteger(chart.frames)) {
      problems.push('frames must be an integer.');
    } else if (chart.frames < 1) {
      problems.push(`frames must be at least 1 (got ${chart.frames}).`);
    } else if (chart.frames > MAX_S16) {
      problems.push(`frames must be at most ${MAX_S16} to fit in s16 (got ${chart.frames}).`);
    } else {
      framesValid = true;
    }

    let beatsPositiveInt = false;
    if (!Number.isInteger(chart.beats)) {
      problems.push('beats must be an integer.');
    } else if (chart.beats < 1) {
      problems.push(`beats must be at least 1 (got ${chart.beats}).`);
    } else {
      beatsPositiveInt = true;
      // Readers pass maxBeats: TABLE_BEATS, so that an older disc with a longer chart still opens and can be repaired.
      const maxBeats = opts.maxBeats === undefined ? MAX_BEATS : opts.maxBeats;
      if (chart.beats > maxBeats) {
        problems.push(`beats must be at most ${maxBeats} (got ${chart.beats}).`);
      }
    }

    if (!Number.isInteger(chart.introBeats)) {
      problems.push('introBeats must be an integer.');
    } else if (chart.introBeats < 0) {
      problems.push(`introBeats must be at least 0 (got ${chart.introBeats}).`);
    } else if (beatsPositiveInt && chart.introBeats > chart.beats) {
      problems.push(`introBeats (${chart.introBeats}) cannot exceed beats (${chart.beats}).`);
    } else if (chart.introBeats > MAX_S16) {
      problems.push(`introBeats must be at most ${MAX_S16} to fit in s16 (got ${chart.introBeats}).`);
    }

    if (!Array.isArray(chart.sections)) {
      problems.push('sections must be an array.');
    } else {
      if (chart.sections.length === 0) {
        problems.push('Chart must have at least one section.');
      }

      let sectionBeatsSum = 0;
      let allSectionBeatsInt = true;
      for (let i = 0; i < chart.sections.length; i++) {
        const sec = chart.sections[i];
        if (!sec || typeof sec !== 'object') {
          problems.push(`Section ${i + 1} must be an object.`);
          allSectionBeatsInt = false;
          continue;
        }

        if (!Number.isInteger(sec.beats)) {
          problems.push(`Section ${i + 1} beats must be an integer.`);
          allSectionBeatsInt = false;
        } else {
          sectionBeatsSum += sec.beats;
          if (sec.beats < 1 || sec.beats > 255) {
            problems.push(`Section ${i + 1} beats must be between 1 and 255 (got ${sec.beats}).`);
          }
        }

        if (!Number.isInteger(sec.type)) {
          problems.push(`Section ${i + 1} type must be an integer.`);
        } else if (sec.type < 0 || sec.type > 255) {
          problems.push(`Section ${i + 1} type must be between 0 and 255 (got ${sec.type}).`);
        }

        if (sec.beats === 255 && sec.type === 255) {
          problems.push(
            `Section ${i + 1} encodes as 0xFFFF (beats 255, type 255), which would read as the end marker.`
          );
        }
      }

      if (chart.sections.length > 0 && allSectionBeatsInt && beatsPositiveInt && sectionBeatsSum !== chart.beats) {
        problems.push(
          `Section beats add up to ${sectionBeatsSum}, which does not match chart beats (${chart.beats}).`
        );
      }

      const byteLength = HEADER_BYTES + chart.sections.length * 2 + 2;
      if (maxBytes !== null && maxBytes !== undefined && byteLength > maxBytes) {
        problems.push(`Chart is ${byteLength} bytes, which exceeds the ${maxBytes}-byte limit.`);
      }
    }

    if (songSeconds !== undefined && songSeconds !== null) {
      if (typeof songSeconds !== 'number' || !Number.isFinite(songSeconds) || songSeconds <= 0) {
        problems.push('songSeconds must be a positive number.');
      } else if (firstBeatValid && framesValid) {
        const endFrame = chart.firstBeat + chart.frames;
        if (songSeconds <= endFrame / FPS) {
          const secondsNeeded = (endFrame / FPS).toFixed(2);
          problems.push(
            `Song length (${songSeconds} s) is not greater than chart end (${secondsNeeded} s needed).`
          );
        }
      }
    }

    return problems;
  }

  function encodeChart(chart, options) {
    const problems = checkChart(chart, options);
    if (problems.length) failWithProblems(problems);

    const out = new Uint8Array(HEADER_BYTES + chart.sections.length * 2 + 2);
    const view = new DataView(out.buffer);
    view.setInt16(0, chart.firstBeat, true);
    view.setInt16(2, chart.frames, true);
    view.setInt16(4, chart.beats, true);
    view.setInt16(6, chart.introBeats, true);

    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      const word = (sec.beats & 0xff) | ((sec.type & 0xff) << 8);
      view.setUint16(HEADER_BYTES + i * 2, word, true);
    }
    view.setUint16(HEADER_BYTES + chart.sections.length * 2, END_MARKER, true);
    return out;
  }

  function parseRowHeader(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('Chart row data must be a Uint8Array.');
    }
    if (bytes.length < SLOT_BYTES) {
      throw new Error(`Chart row is too short: expected at least ${SLOT_BYTES} bytes, got ${bytes.length}.`);
    }

    const endIndex = bytes.subarray(0, SLOT_BYTES).indexOf(TRACK_END_MARKER);
    if (endIndex === -1) {
      throw new Error('Chart row header is missing the 0xFF end marker.');
    }
    if (endIndex > MAX_ROW_CHARTS) {
      throw new Error(`Chart row lists ${endIndex} charts, which exceeds the ${MAX_ROW_CHARTS}-chart limit.`);
    }

    const tracks = new Array(endIndex);
    const seen = new Set();
    for (let i = 0; i < endIndex; i++) {
      const value = bytes[i];
      if (seen.has(value)) {
        throw new Error(`Track ${value} appears more than once in the chart row.`);
      }
      seen.add(value);
      tracks[i] = value;
    }

    const requiredBytes = SLOT_BYTES * (tracks.length + 1);
    if (bytes.length < requiredBytes) {
      throw new Error(
        `Chart row is too short: need ${requiredBytes} bytes for ${tracks.length} charts, got ${bytes.length}.`
      );
    }

    return tracks;
  }

  function parseRow(bytes) {
    const tracks = parseRowHeader(bytes);
    const entries = new Array(tracks.length);
    for (let i = 0; i < tracks.length; i++) {
      const slotStart = (i + 1) * SLOT_BYTES;
      const slot = bytes.subarray(slotStart, slotStart + SLOT_BYTES);
      try {
        entries[i] = { track: tracks[i], chart: parseChart(slot, 0) };
      } catch (err) {
        throw new Error(`Track ${tracks[i]}: ${err.message}`);
      }
    }
    return entries;
  }

  function encodeRow(entries) {
    if (!Array.isArray(entries)) {
      throw new Error('Chart row entries must be an array.');
    }
    if (entries.length > MAX_ROW_CHARTS) {
      throw new Error(`Chart row cannot hold more than ${MAX_ROW_CHARTS} charts (got ${entries.length}).`);
    }

    const out = new Uint8Array(SLOT_BYTES * (entries.length + 1));
    const seen = new Set();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || typeof entry !== 'object') {
        throw new Error(`Chart row entry #${i + 1} must be an object.`);
      }
      const track = entry.track;
      if (!Number.isInteger(track) || track < 0 || track > 254) {
        throw new Error(`Track ${track} must be an integer between 0 and 254.`);
      }
      if (seen.has(track)) {
        throw new Error(`Track ${track} appears more than once in the chart row.`);
      }
      seen.add(track);

      let encoded;
      try {
        encoded = encodeChart(entry.chart, { maxBytes: SLOT_BYTES });
      } catch (err) {
        if (Array.isArray(err.problems)) failWithProblems(err.problems, `Track ${track}`);
        throw new Error(`Track ${track}: ${err.message}`);
      }

      out[i] = track;
      out.set(encoded, (i + 1) * SLOT_BYTES);
    }

    out[entries.length] = TRACK_END_MARKER;
    return out;
  }

  function replaceInRow(bytes, track, chart) {
    const tracks = parseRowHeader(bytes);
    if (!Number.isInteger(track) || track < 0 || track > 254) {
      throw new Error(`Track ${track} must be an integer between 0 and 254.`);
    }
    const index = tracks.indexOf(track);
    if (index === -1) {
      throw new Error(`Track ${track} is not in the chart row.`);
    }

    let encoded;
    try {
      encoded = encodeChart(chart, { maxBytes: SLOT_BYTES });
    } catch (err) {
      if (Array.isArray(err.problems)) failWithProblems(err.problems, `Track ${track}`);
      throw new Error(`Track ${track}: ${err.message}`);
    }

    const out = bytes.slice();
    const slotStart = (index + 1) * SLOT_BYTES;
    out.fill(0, slotStart, slotStart + SLOT_BYTES);
    out.set(encoded, slotStart);
    return out;
  }

  // These three helpers assume a constant tempo between firstBeat and the charted end.
  // They are for display and editing, not a model of the game's judge.
  function bpm(chart) {
    return (60 * FPS * chart.beats) / chart.frames;
  }

  function framesFor(tempoBpm, beats) {
    return Math.round((60 * FPS * beats) / tempoBpm);
  }

  function beatFrame(chart, n) {
    return chart.firstBeat + (n * chart.frames) / chart.beats;
  }

  return {
    FPS,
    FPS_NUM,
    FPS_DEN,
    MAX_BEATS,
    TABLE_BEATS,
    parseChart,
    checkChart,
    encodeChart,
    parseRow,
    encodeRow,
    replaceInRow,
    bpm,
    framesFor,
    beatFrame
  };
});
