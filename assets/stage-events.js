/*
 * Bust a Groove 2 (PS1) stage event table reader, validator, and writer.
 *
 * Binary layout (little-endian):
 * - SLUS_011.59 RAM base 0x80010000 at file offset 0x800:
 *   - 0x80056958: u16[13] stage kind -> BUST2.BIN row index.
 *   - 0x80052E50: u32[13] pointer to counts (s8[3]: events 0, 1, 2).
 *   - 0x80052E80: u32[13] pointer to effect cue times (s16[]).
 *   - 0x80052EB0: u32[13] pointer to cue times (s16[]).
 *   - 0x80052EE0: u32[13] pointer to hold times (s16[3]).
 * - Stage overlay (child 0 of the stage row): loaded at 0x801DB1B8 after a 12-byte header.
 * - Times are in 1/1024-beat ticks counted from the start of the event.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageEvents = api;
})(globalThis, function () {
  'use strict';

  const EXE_RAM_BASE = 0x80010000;
  const EXE_HEADER_BYTES = 0x800;
  const OVERLAY_RAM_BASE = 0x801db1b8;
  const OVERLAY_HEADER_BYTES = 12;

  const STAGE_ROWS_ADDR = 0x80056958;
  const COUNTS_PTR_ADDR = 0x80052e50;
  const EFFECTS_PTR_ADDR = 0x80052e80;
  const CUES_PTR_ADDR = 0x80052eb0;
  const HOLD_PTR_ADDR = 0x80052ee0;

  const STAGE_COUNT = 13;
  const EVENT_COUNT = 3;
  const MAX_EVENT_CUES = 8;
  const MAX_TOTAL_CUES = 16;
  const MAX_S16 = 32767;
  const TICKS_PER_BEAT = 1024;

  const STAGES = Object.freeze([
    Object.freeze({ kind: 0, row: 234, cameraChild: 12, name: 'Heat' }),
    Object.freeze({ kind: 1, row: 243, cameraChild: 12, name: null }),
    Object.freeze({ kind: 2, row: 233, cameraChild: 9, name: 'Comet' }),
    Object.freeze({ kind: 3, row: 244, cameraChild: 9, name: null }),
    Object.freeze({ kind: 4, row: 236, cameraChild: 9, name: null }),
    Object.freeze({ kind: 5, row: 242, cameraChild: 11, name: 'Shorty' }),
    Object.freeze({ kind: 6, row: 238, cameraChild: 11, name: null }),
    Object.freeze({ kind: 7, row: 237, cameraChild: 17, name: null }),
    Object.freeze({ kind: 8, row: 235, cameraChild: 10, name: null }),
    Object.freeze({ kind: 9, row: 231, cameraChild: 12, name: null }),
    Object.freeze({ kind: 10, row: 232, cameraChild: 10, name: null }),
    Object.freeze({ kind: 11, row: 241, cameraChild: 9, name: 'Robo-Z' }),
    Object.freeze({ kind: 12, row: 245, cameraChild: 6, name: null })
  ]);

  function byteView(bytes, label) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError(`${label} must be a Uint8Array.`);
    }
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function exeOffset(address) {
    return address - EXE_RAM_BASE + EXE_HEADER_BYTES;
  }

  function overlayOffset(address) {
    return address - OVERLAY_RAM_BASE + OVERLAY_HEADER_BYTES;
  }

  function inOverlay(overlayLength, offset, byteLength) {
    return offset >= OVERLAY_HEADER_BYTES && offset + byteLength <= overlayLength;
  }

  function readS16Array(view, offset, count) {
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = view.getInt16(offset + i * 2, true);
    }
    return out;
  }

  function writeS16Array(view, offset, values) {
    for (let i = 0; i < values.length; i++) {
      view.setInt16(offset + i * 2, values[i], true);
    }
  }

  function stageRows(exe) {
    const view = byteView(exe, 'Program');
    const start = exeOffset(STAGE_ROWS_ADDR);
    if (start < 0 || start + STAGE_COUNT * 2 > exe.length) {
      throw new Error('Program file is too short to hold the stage row table.');
    }
    const rows = new Array(STAGE_COUNT);
    for (let i = 0; i < STAGE_COUNT; i++) {
      rows[i] = view.getUint16(start + i * 2, true);
    }
    return rows;
  }

  function readEvents(input) {
    const { exe, overlay, kind, pointers } = input || {};
    let overlayView;
    let countsAddr;
    let effectsAddr;
    let cuesAddr;
    let holdAddr;

    if (pointers !== undefined && pointers !== null) {
      overlayView = byteView(overlay, 'Stage overlay');
      if (
        typeof pointers !== 'object' ||
        !Number.isInteger(pointers.counts) ||
        !Number.isInteger(pointers.effects) ||
        !Number.isInteger(pointers.cues) ||
        !Number.isInteger(pointers.hold)
      ) {
        return { events: null, reason: 'Event pointers are missing or invalid.' };
      }
      countsAddr = pointers.counts;
      effectsAddr = pointers.effects;
      cuesAddr = pointers.cues;
      holdAddr = pointers.hold;
    } else {
      if (!Number.isInteger(kind) || kind < 0 || kind >= STAGE_COUNT) {
        return { events: null, reason: `Stage kind ${kind} has no event table in the program.` };
      }
      if (kind === 6) {
        return { events: null, reason: 'This stage has no event queue in the game.' };
      }
      if (kind === 12) {
        return { events: null, reason: 'This stage has no event table in the program.' };
      }

      const exeView = byteView(exe, 'Program');
      overlayView = byteView(overlay, 'Stage overlay');

      const countsPtrAt = exeOffset(COUNTS_PTR_ADDR) + kind * 4;
      const effectsPtrAt = exeOffset(EFFECTS_PTR_ADDR) + kind * 4;
      const cuesPtrAt = exeOffset(CUES_PTR_ADDR) + kind * 4;
      const holdPtrAt = exeOffset(HOLD_PTR_ADDR) + kind * 4;
      const maxExeNeed = holdPtrAt + 4;
      if (countsPtrAt < 0 || maxExeNeed > exe.length) {
        return { events: null, reason: 'Program file is too short to hold the event pointers.' };
      }

      countsAddr = exeView.getUint32(countsPtrAt, true);
      effectsAddr = exeView.getUint32(effectsPtrAt, true);
      cuesAddr = exeView.getUint32(cuesPtrAt, true);
      holdAddr = exeView.getUint32(holdPtrAt, true);
    }

    const countsOffset = overlayOffset(countsAddr);
    const effectsOffset = overlayOffset(effectsAddr);
    const cuesOffset = overlayOffset(cuesAddr);
    const holdOffset = overlayOffset(holdAddr);

    if (!inOverlay(overlay.length, countsOffset, EVENT_COUNT)) {
      return { events: null, reason: 'Counts pointer is outside the stage overlay.' };
    }

    const counts = [
      overlayView.getInt8(countsOffset),
      overlayView.getInt8(countsOffset + 1),
      overlayView.getInt8(countsOffset + 2)
    ];

    let totalCues = 0;
    for (let i = 0; i < EVENT_COUNT; i++) {
      if (counts[i] < 0 || counts[i] > MAX_EVENT_CUES) {
        return {
          events: null,
          reason: `Event ${i} count (${counts[i]}) is outside 0 to ${MAX_EVENT_CUES}.`
        };
      }
      totalCues += counts[i];
    }

    if (totalCues === 0 || totalCues > MAX_TOTAL_CUES) {
      return {
        events: null,
        reason: `Total cue count (${totalCues}) must be between 1 and ${MAX_TOTAL_CUES}.`
      };
    }

    const cueBytes = totalCues * 2;
    if (!inOverlay(overlay.length, cuesOffset, cueBytes)) {
      return { events: null, reason: 'Cue pointer is outside the stage overlay.' };
    }
    if (!inOverlay(overlay.length, effectsOffset, cueBytes)) {
      return { events: null, reason: 'Effect cue pointer is outside the stage overlay.' };
    }
    if (!inOverlay(overlay.length, holdOffset, EVENT_COUNT * 2)) {
      return { events: null, reason: 'Hold pointer is outside the stage overlay.' };
    }

    return {
      counts,
      cues: readS16Array(overlayView, cuesOffset, totalCues),
      effects: readS16Array(overlayView, effectsOffset, totalCues),
      hold: readS16Array(overlayView, holdOffset, EVENT_COUNT),
      offsets: {
        counts: countsOffset,
        cues: cuesOffset,
        effects: effectsOffset,
        hold: holdOffset
      }
    };
  }

  function checkTimeArray(problems, label, values, expectedLength) {
    if (!Array.isArray(values)) {
      problems.push(`${label} must be an array.`);
      return false;
    }
    if (values.length !== expectedLength) {
      problems.push(`${label} must have ${expectedLength} values.`);
      return false;
    }
    const valid = new Array(expectedLength);
    for (let i = 0; i < expectedLength; i++) {
      const value = values[i];
      if (!Number.isInteger(value)) {
        problems.push(`${label} value ${i + 1} must be a whole number.`);
        valid[i] = false;
      } else if (value < 0) {
        problems.push(`${label} value ${i + 1} cannot be negative.`);
        valid[i] = false;
      } else if (value > MAX_S16) {
        problems.push(`${label} value ${i + 1} must be at most ${MAX_S16}.`);
        valid[i] = false;
      } else {
        valid[i] = true;
      }
    }
    return valid;
  }

  function checkEvents(values, counts) {
    const problems = [];
    if (!Array.isArray(counts) || counts.length !== EVENT_COUNT) {
      problems.push(`Counts must have ${EVENT_COUNT} values.`);
      return problems;
    }

    let totalCues = 0;
    for (let i = 0; i < EVENT_COUNT; i++) {
      if (!Number.isInteger(counts[i]) || counts[i] < 0 || counts[i] > MAX_EVENT_CUES) {
        problems.push(`Event ${i} count must be between 0 and ${MAX_EVENT_CUES}.`);
        return problems;
      }
      totalCues += counts[i];
    }

    if (totalCues === 0 || totalCues > MAX_TOTAL_CUES) {
      problems.push(`Total cue count must be between 1 and ${MAX_TOTAL_CUES}.`);
      return problems;
    }

    if (!values || typeof values !== 'object') {
      problems.push('Event values must be an object.');
      return problems;
    }

    const cuesValid = checkTimeArray(problems, 'Cue', values.cues, totalCues);
    checkTimeArray(problems, 'Effect cue', values.effects, totalCues);
    checkTimeArray(problems, 'Hold', values.hold, EVENT_COUNT);

    if (Array.isArray(cuesValid)) {
      let start = 0;
      for (let ev = 0; ev < EVENT_COUNT; ev++) {
        const len = counts[ev];
        for (let k = 1; k < len; k++) {
          const prevIdx = start + k - 1;
          const idx = start + k;
          if (cuesValid[prevIdx] && cuesValid[idx] && values.cues[idx] < values.cues[prevIdx]) {
            problems.push(`Event ${ev} cues must not decrease.`);
            break;
          }
        }
        start += len;
      }
    }

    return problems;
  }

  function writeEvents(overlay, events, values) {
    byteView(overlay, 'Stage overlay');
    if (!events || typeof events !== 'object' || !events.offsets || !Array.isArray(events.counts)) {
      throw new Error('Valid event metadata is required to write events.');
    }

    const problems = checkEvents(values, events.counts);
    if (problems.length) {
      const err = new Error(problems.join('\n'));
      err.problems = problems.slice();
      throw err;
    }

    const totalCues = events.counts[0] + events.counts[1] + events.counts[2];
    const cueBytes = totalCues * 2;
    const { cues: cuesOffset, effects: effectsOffset, hold: holdOffset } = events.offsets;
    if (!inOverlay(overlay.length, cuesOffset, cueBytes)) {
      throw new Error('Cue offset is outside the stage overlay.');
    }
    if (!inOverlay(overlay.length, effectsOffset, cueBytes)) {
      throw new Error('Effect cue offset is outside the stage overlay.');
    }
    if (!inOverlay(overlay.length, holdOffset, EVENT_COUNT * 2)) {
      throw new Error('Hold offset is outside the stage overlay.');
    }

    const out = overlay.slice();
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    writeS16Array(view, cuesOffset, values.cues);
    writeS16Array(view, effectsOffset, values.effects);
    writeS16Array(view, holdOffset, values.hold);
    return out;
  }

  function beats(value) {
    return value / TICKS_PER_BEAT;
  }

  function fromBeats(value) {
    const ticks = Math.round(value * TICKS_PER_BEAT);
    return ticks === 0 ? 0 : ticks;
  }

  return {
    STAGES,
    stageRows,
    readEvents,
    writeEvents,
    checkEvents,
    beats,
    fromBeats
  };
});
