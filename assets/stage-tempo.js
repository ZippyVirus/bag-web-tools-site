/*
 * Bust a Groove 2 (PS1) stage preview tempo map math (DOM-free).
 *
 * A tempo map is a sorted array of { beat, bpm } entries where beat 1 is the
 * song's first beat and each entry sets the tempo from that beat onwards.
 * Pure functions; inputs are never mutated.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageTempo = api;
})(globalThis, function () {
  'use strict';

  const MIN_BPM = 20;
  const MAX_BPM = 300;
  const DEFAULT_BPM = 120;
  const MAX_BEAT = 432;
  const MAX_CHANGES = 32;

  function isValidBpm(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= MIN_BPM && value <= MAX_BPM;
  }

  function isValidBeat(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= MAX_BEAT;
  }

  function normalize(list, fallbackBpm) {
    const fallback = isValidBpm(fallbackBpm) ? fallbackBpm : DEFAULT_BPM;
    const byBeat = new Map();

    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== 'object') continue;
        const beat = item.beat;
        const bpm = item.bpm;
        if (!isValidBeat(beat) || !isValidBpm(bpm)) continue;
        byBeat.set(beat, bpm);
      }
    }

    if (!byBeat.has(1)) {
      byBeat.set(1, fallback);
    }

    const entries = Array.from(byBeat.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, MAX_CHANGES);

    const out = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      out[i] = { beat: entries[i][0], bpm: entries[i][1] };
    }
    return out;
  }

  function bpmAt(map, beat) {
    const m = normalize(map);
    if (typeof beat !== 'number' || !Number.isFinite(beat) || beat <= m[0].beat) {
      return m[0].bpm;
    }
    let current = m[0].bpm;
    for (let i = 1; i < m.length; i++) {
      if (m[i].beat <= beat) {
        current = m[i].bpm;
      } else {
        break;
      }
    }
    return current;
  }

  function secondsBetween(map, fromBeat, toBeat) {
    if (
      typeof fromBeat !== 'number' || !Number.isFinite(fromBeat) ||
      typeof toBeat !== 'number' || !Number.isFinite(toBeat) ||
      toBeat <= fromBeat
    ) {
      return 0;
    }
    const m = normalize(map);
    let total = 0;
    for (let i = 0; i < m.length; i++) {
      const segStart = i === 0 ? -Infinity : m[i].beat;
      const segEnd = i + 1 < m.length ? m[i + 1].beat : Infinity;
      const lo = fromBeat > segStart ? fromBeat : segStart;
      const hi = toBeat < segEnd ? toBeat : segEnd;
      if (hi > lo) {
        total += ((hi - lo) * 60) / m[i].bpm;
      }
    }
    return total;
  }

  function advance(map, fromBeat, seconds) {
    if (typeof fromBeat !== 'number' || !Number.isFinite(fromBeat)) {
      return 1;
    }
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
      return fromBeat;
    }
    const m = normalize(map);
    let idx = 0;
    while (idx + 1 < m.length && m[idx + 1].beat <= fromBeat) {
      idx++;
    }
    let pos = fromBeat;
    let rem = seconds;
    for (let i = idx; i < m.length; i++) {
      const bpm = m[i].bpm;
      if (i + 1 < m.length) {
        const nextBeat = m[i + 1].beat;
        const segSec = ((nextBeat - pos) * 60) / bpm;
        if (rem <= segSec) {
          return pos + (rem * bpm) / 60;
        }
        rem -= segSec;
        pos = nextBeat;
      } else {
        return pos + (rem * bpm) / 60;
      }
    }
    return pos;
  }

  return {
    MIN_BPM,
    MAX_BPM,
    DEFAULT_BPM,
    MAX_BEAT,
    MAX_CHANGES,
    normalize,
    bpmAt,
    secondsBetween,
    advance
  };
});
