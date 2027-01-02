/* Pure data model, layout, editing, peak calculation, and undo helpers for the song chart timeline (no DOM). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongTimelineModel = api;
})(globalThis, function (root) {
  'use strict';

  // Chart frames are game frames, a little slower than 60 per second. At 60 the bars drift about 0.4 s over a song.
  const FPS = getSongChart().FPS;
  const BEATS_PER_BAR = 4;
  const MAX_S16 = 32767;
  const MIN_FIRST_BEAT = 1;
  const MAX_SECTION_BEATS = 255;
  const DEFAULT_MAX_SECTIONS = 27;

  const SHORT_TYPE_LABELS = {
    0: 'Nobody',
    1: 'Player 1',
    2: 'Player 2',
    3: 'Both'
  };

  const FULL_TYPE_LABELS = {
    0: 'Nobody',
    1: 'Player 1 only',
    2: 'Player 2 only',
    3: 'Both players'
  };

  function getSongChart() {
    if (root.SongChart) return root.SongChart;
    if (typeof require === 'function') return require('./song-chart.js');
    return null;
  }

  function cloneChart(chart) {
    if (!chart || typeof chart !== 'object') return null;
    return {
      firstBeat: chart.firstBeat,
      frames: chart.frames,
      beats: chart.beats,
      introBeats: chart.introBeats,
      sections: Array.isArray(chart.sections)
        ? chart.sections.map(s => ({ beats: s.beats, type: s.type }))
        : []
    };
  }

  function chartsEqual(a, b) {
    if (!a || !b) return false;
    if (
      a.firstBeat !== b.firstBeat ||
      a.frames !== b.frames ||
      a.beats !== b.beats ||
      a.introBeats !== b.introBeats
    ) {
      return false;
    }
    const sa = Array.isArray(a.sections) ? a.sections : [];
    const sb = Array.isArray(b.sections) ? b.sections : [];
    if (sa.length !== sb.length) return false;
    for (let i = 0; i < sa.length; i++) {
      if (sa[i].beats !== sb[i].beats || sa[i].type !== sb[i].type) return false;
    }
    return true;
  }

  function beatToFrame(chart, beat) {
    const SC = getSongChart();
    if (SC && typeof SC.beatFrame === 'function') {
      return SC.beatFrame(chart, beat);
    }
    return chart.firstBeat + (beat * chart.frames) / chart.beats;
  }

  function beatToSeconds(chart, beat) {
    return beatToFrame(chart, beat) / FPS;
  }

  function secondsToBeat(chart, seconds) {
    return ((seconds * FPS) - chart.firstBeat) * chart.beats / chart.frames;
  }

  function secondsToPx(seconds, pxPerSec) {
    return seconds * pxPerSec;
  }

  function pxToSeconds(px, pxPerSec) {
    return px / pxPerSec;
  }

  function beatToPx(chart, beat, pxPerSec) {
    return secondsToPx(beatToSeconds(chart, beat), pxPerSec);
  }

  function pxToBeat(chart, px, pxPerSec) {
    return secondsToBeat(chart, pxToSeconds(px, pxPerSec));
  }

  function chartEndSeconds(chart) {
    if (!chart || !Number.isFinite(chart.firstBeat) || !Number.isFinite(chart.frames)) return 0;
    return beatToSeconds(chart, chart.beats);
  }

  function timelineDurationSeconds(chart, audioDurationSeconds) {
    const chartEnd = chart ? chartEndSeconds(chart) : 0;
    const audioEnd = Number.isFinite(audioDurationSeconds) && audioDurationSeconds > 0 ? audioDurationSeconds : 0;
    return Math.max(chartEnd, audioEnd, 1);
  }

  function sectionTypeName(type) {
    if (!Number.isInteger(type) || type < 0 || type > 255) return '';
    if (root.SongChartTool && typeof root.SongChartTool.sectionTypeLabel === 'function') {
      return root.SongChartTool.sectionTypeLabel(type);
    }
    return Object.prototype.hasOwnProperty.call(FULL_TYPE_LABELS, type)
      ? FULL_TYPE_LABELS[type]
      : 'Type ' + type;
  }

  function sectionShortName(type) {
    if (!Number.isInteger(type) || type < 0 || type > 255) return '';
    return Object.prototype.hasOwnProperty.call(SHORT_TYPE_LABELS, type)
      ? SHORT_TYPE_LABELS[type]
      : 'Type ' + type;
  }

  function formatBars(beats) {
    if (!Number.isFinite(beats) || beats <= 0) return '0 bars';
    const bars = beats / BEATS_PER_BAR;
    const num = Number.isInteger(bars) ? String(bars) : String(Number(bars.toFixed(2)));
    return num + (bars === 1 ? ' bar' : ' bars');
  }

  function formatTime(seconds) {
    const clamped = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const totalTenths = Math.round(clamped * 10);
    const mins = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    return mins + ':' + String(secs).padStart(2, '0') + '.' + tenths;
  }

  function sectionAtBeat(chart, beat) {
    if (!chart || !Array.isArray(chart.sections) || !Number.isFinite(beat) || beat < 0) return null;
    let cursor = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!sec || !Number.isInteger(sec.beats) || sec.beats < 1) return null;
      const startBeat = cursor;
      const endBeat = cursor + sec.beats;
      if (beat >= startBeat && beat < endBeat) {
        return { index: i, section: { beats: sec.beats, type: sec.type }, startBeat, endBeat };
      }
      cursor = endBeat;
    }
    return null;
  }

  function formatReadout(chart, seconds) {
    const timeText = formatTime(seconds);
    if (!chart || !Number.isFinite(chart.frames) || chart.frames <= 0 || !Number.isFinite(chart.beats) || chart.beats <= 0) {
      return '- - ' + timeText + ' - -';
    }
    // The small addition keeps a playhead that stands on a beat from reading as the beat before it.
    const beatFloat = secondsToBeat(chart, seconds) + 1e-6;
    if (beatFloat < 0) {
      return 'Before bar 1 - ' + timeText + ' - Before chart';
    }
    const beatIdx = Math.floor(beatFloat);
    const bar = Math.floor(beatIdx / BEATS_PER_BAR) + 1;
    const beatInBar = (beatIdx % BEATS_PER_BAR) + 1;
    const hit = sectionAtBeat(chart, beatIdx);
    const typeText = hit ? sectionTypeName(hit.section.type) : 'After chart';
    return 'Bar ' + bar + ', beat ' + beatInBar + ' - ' + timeText + ' - ' + typeText;
  }

  function rulerLabelStep(pxPerBar, minLabelPx) {
    const minPx = Number.isFinite(minLabelPx) && minLabelPx > 0 ? minLabelPx : 36;
    if (!Number.isFinite(pxPerBar) || pxPerBar <= 0) return 8;
    if (pxPerBar >= minPx) return 1;
    if (pxPerBar * 4 >= minPx) return 4;
    if (pxPerBar * 8 >= minPx) return 8;
    let step = 16;
    while (pxPerBar * step < minPx && step < 256) step *= 2;
    return step;
  }

  function rulerTicks(chart, pxPerSec, startSec, endSec, minLabelPx) {
    if (!chart || !Number.isFinite(chart.frames) || chart.frames <= 0 || !Number.isFinite(chart.beats) || chart.beats <= 0) {
      return [];
    }
    const secPerBar = (BEATS_PER_BAR * chart.frames) / (chart.beats * FPS);
    const pxPerBar = secPerBar * pxPerSec;
    const step = rulerLabelStep(pxPerBar, minLabelPx);

    const firstVisibleBeat = Math.max(0, Math.floor(secondsToBeat(chart, startSec) / BEATS_PER_BAR) * BEATS_PER_BAR);
    const lastVisibleBeat = Math.ceil(secondsToBeat(chart, endSec) / BEATS_PER_BAR) * BEATS_PER_BAR;
    const maxBeat = Math.max(chart.beats, lastVisibleBeat);

    const ticks = [];
    for (let beat = firstVisibleBeat; beat <= maxBeat; beat += BEATS_PER_BAR) {
      const bar = Math.floor(beat / BEATS_PER_BAR) + 1;
      const seconds = beatToSeconds(chart, beat);
      if (seconds < startSec - secPerBar || seconds > endSec + secPerBar) continue;
      ticks.push({
        bar,
        beat,
        seconds,
        x: secondsToPx(seconds, pxPerSec),
        label: (bar - 1) % step === 0 ? String(bar) : ''
      });
    }
    return ticks;
  }

  function layoutBlocks(chart, pxPerSec) {
    if (!chart || !Array.isArray(chart.sections) || !chart.frames || !chart.beats) return [];
    const blocks = [];
    let cursor = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      const startBeat = cursor;
      const endBeat = cursor + sec.beats;
      cursor = endBeat;
      const startSec = beatToSeconds(chart, startBeat);
      const endSec = beatToSeconds(chart, endBeat);
      const x = secondsToPx(startSec, pxPerSec);
      const xEnd = secondsToPx(endSec, pxPerSec);
      const shortLabel = sectionShortName(sec.type);
      const typeLabel = sectionTypeName(sec.type);
      const barsLabel = formatBars(sec.beats);
      blocks.push({
        index: i,
        type: sec.type,
        beats: sec.beats,
        startBeat,
        endBeat,
        startSec,
        endSec,
        x,
        width: Math.max(0, xEnd - x),
        shortLabel,
        typeLabel,
        barsLabel,
        label: shortLabel + ' - ' + barsLabel,
        tooltip:
          'Section ' + (i + 1) + ': ' + typeLabel + ', ' + barsLabel +
          ' (' + sec.beats + (sec.beats === 1 ? ' beat' : ' beats') + ')'
      });
    }
    return blocks;
  }

  function snapBeat(beat, snapMode) {
    if (snapMode === 'beat') return Math.round(beat);
    return Math.round(beat / BEATS_PER_BAR) * BEATS_PER_BAR;
  }

  function moveBorder(chart, borderIndex, targetBeat, options) {
    const base = cloneChart(chart);
    if (!base || !Array.isArray(base.sections)) {
      return { ok: false, chart: base, changed: false, error: 'Chart has no sections.' };
    }
    if (!Number.isInteger(borderIndex) || borderIndex < 0 || borderIndex >= base.sections.length - 1) {
      return { ok: false, chart: base, changed: false, error: 'Section border index is out of range.' };
    }
    if (!Number.isFinite(targetBeat)) {
      return { ok: false, chart: base, changed: false, error: 'Target beat must be a finite number.' };
    }

    const opts = options && typeof options === 'object' ? options : {};
    const snapMode = opts.snap === 'beat' ? 'beat' : 'bar';

    let leftStartBeat = 0;
    for (let i = 0; i < borderIndex; i++) leftStartBeat += base.sections[i].beats;
    const left = base.sections[borderIndex];
    const right = base.sections[borderIndex + 1];
    const rightEndBeat = leftStartBeat + left.beats + right.beats;

    const maxLeft = left.type === 255 ? MAX_SECTION_BEATS - 1 : MAX_SECTION_BEATS;
    const maxRight = right.type === 255 ? MAX_SECTION_BEATS - 1 : MAX_SECTION_BEATS;
    const minBeat = Math.max(leftStartBeat + 1, rightEndBeat - maxRight);
    const maxBeat = Math.min(rightEndBeat - 1, leftStartBeat + maxLeft);

    const snapped = snapBeat(targetBeat, snapMode);
    const clamped = Math.max(minBeat, Math.min(maxBeat, snapped));
    const nextLeftBeats = clamped - leftStartBeat;
    const nextRightBeats = rightEndBeat - clamped;

    const changed = nextLeftBeats !== left.beats || nextRightBeats !== right.beats;
    base.sections[borderIndex] = { beats: nextLeftBeats, type: left.type };
    base.sections[borderIndex + 1] = { beats: nextRightBeats, type: right.type };
    return { ok: true, chart: base, changed, error: null };
  }

  function setSectionType(chart, sectionIndex, nextType) {
    const base = cloneChart(chart);
    if (!base || !Array.isArray(base.sections)) {
      return { ok: false, chart: base, changed: false, error: 'Chart has no sections.' };
    }
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= base.sections.length) {
      return { ok: false, chart: base, changed: false, error: 'Section index is out of range.' };
    }
    if (!Number.isInteger(nextType) || nextType < 0 || nextType > 255) {
      return { ok: false, chart: base, changed: false, error: 'Section type must be an integer from 0 to 255.' };
    }
    const sec = base.sections[sectionIndex];
    if (sec.beats === 255 && nextType === 255) {
      return { ok: false, chart: base, changed: false, error: 'Section cannot have both 255 beats and type 255.' };
    }
    const changed = sec.type !== nextType;
    base.sections[sectionIndex] = { beats: sec.beats, type: nextType };
    return { ok: true, chart: base, changed, error: null };
  }

  function splitSection(chart, sectionIndex, playheadBeat, options) {
    const base = cloneChart(chart);
    if (!base || !Array.isArray(base.sections)) {
      return { ok: false, chart: base, changed: false, error: 'Chart has no sections.' };
    }
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= base.sections.length) {
      return { ok: false, chart: base, changed: false, error: 'Select a section to split.' };
    }
    const opts = options && typeof options === 'object' ? options : {};
    const maxSections = opts.maxSections === undefined ? DEFAULT_MAX_SECTIONS : opts.maxSections;
    if (Number.isInteger(maxSections) && base.sections.length >= maxSections) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Cannot split: this chart is already at its limit of ' + maxSections + ' sections.'
      };
    }
    if (!Number.isFinite(playheadBeat)) {
      return { ok: false, chart: base, changed: false, error: 'Playhead position is not valid.' };
    }

    let startBeat = 0;
    for (let i = 0; i < sectionIndex; i++) startBeat += base.sections[i].beats;
    const sec = base.sections[sectionIndex];
    const endBeat = startBeat + sec.beats;

    const snapMode = opts.snap === 'beat' ? 'beat' : 'bar';
    const splitAt = snapBeat(playheadBeat, snapMode);
    if (splitAt <= startBeat || splitAt >= endBeat) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Move the playhead to a bar line inside a section to split it.'
      };
    }

    const firstBeats = splitAt - startBeat;
    const secondBeats = endBeat - splitAt;
    base.sections.splice(
      sectionIndex,
      1,
      { beats: firstBeats, type: sec.type },
      { beats: secondBeats, type: sec.type }
    );
    return { ok: true, chart: base, changed: true, error: null };
  }

  function endChartAt(chart, playheadBeat) {
    const base = cloneChart(chart);
    if (!base || !Array.isArray(base.sections) || base.sections.length === 0) {
      return { ok: false, chart: base, changed: false, error: 'Chart has no sections.' };
    }
    if (!Number.isFinite(playheadBeat)) {
      return { ok: false, chart: base, changed: false, error: 'Playhead position is not valid.' };
    }
    if (!Number.isInteger(base.beats) || base.beats < 1 || !Number.isInteger(base.frames) || base.frames < 1) {
      return { ok: false, chart: base, changed: false, error: 'Chart beats and length must be positive whole numbers.' };
    }

    let sectionSum = 0;
    for (let i = 0; i < base.sections.length; i++) {
      const sec = base.sections[i];
      if (!sec || !Number.isInteger(sec.beats) || sec.beats < 1) {
        return { ok: false, chart: base, changed: false, error: 'Chart sections are not valid.' };
      }
      sectionSum += sec.beats;
    }
    if (sectionSum !== base.beats) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Section beats (' + sectionSum + ') do not match Beats (' + base.beats + '). Make them match first.'
      };
    }

    const cut = snapBeat(playheadBeat, 'bar');
    if (cut < BEATS_PER_BAR) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Move the playhead past bar 1 so at least one bar stays.'
      };
    }
    if (cut >= base.beats) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Move the playhead to a bar line before the end of the chart.'
      };
    }

    const nextSections = [];
    let cursor = 0;
    for (let i = 0; i < base.sections.length; i++) {
      const sec = base.sections[i];
      if (cursor >= cut) break;
      const remaining = cut - cursor;
      if (sec.beats <= remaining) {
        nextSections.push({ beats: sec.beats, type: sec.type });
        cursor += sec.beats;
      } else {
        nextSections.push({ beats: remaining, type: sec.type });
        cursor = cut;
        break;
      }
    }

    const nextFrames = Math.max(1, Math.round((base.frames * cut) / base.beats));
    const next = {
      firstBeat: base.firstBeat,
      frames: nextFrames,
      beats: cut,
      introBeats: base.introBeats,
      sections: nextSections
    };

    const SC = getSongChart();
    if (SC && typeof SC.checkChart === 'function') {
      const problems = SC.checkChart(next, { maxBytes: null });
      if (problems.length > 0) {
        return { ok: false, chart: base, changed: false, error: problems[0] };
      }
    } else if (Number.isInteger(next.introBeats) && next.introBeats > next.beats) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'introBeats (' + next.introBeats + ') cannot exceed beats (' + next.beats + ').'
      };
    }

    return { ok: true, chart: next, changed: true, error: null };
  }

  function joinWithNext(chart, sectionIndex) {
    const base = cloneChart(chart);
    if (!base || !Array.isArray(base.sections)) {
      return { ok: false, chart: base, changed: false, error: 'Chart has no sections.' };
    }
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= base.sections.length - 1) {
      return { ok: false, chart: base, changed: false, error: 'There is no next section to join with.' };
    }
    const first = base.sections[sectionIndex];
    const second = base.sections[sectionIndex + 1];
    const combinedBeats = first.beats + second.beats;
    if (combinedBeats > MAX_SECTION_BEATS || (combinedBeats === MAX_SECTION_BEATS && first.type === 255)) {
      return {
        ok: false,
        chart: base,
        changed: false,
        error: 'Cannot join: combined length (' + combinedBeats + ' beats) exceeds the 255-beat section limit.'
      };
    }
    base.sections.splice(sectionIndex, 2, { beats: combinedBeats, type: first.type });
    return { ok: true, chart: base, changed: true, error: null };
  }

  function setFirstBeat(chart, targetFrame) {
    const base = cloneChart(chart);
    if (!base) {
      return { ok: false, chart: base, changed: false, error: 'Chart is missing.' };
    }
    if (!Number.isFinite(targetFrame)) {
      return { ok: false, chart: base, changed: false, error: 'First beat frame must be a finite number.' };
    }
    const nextFrame = Math.max(MIN_FIRST_BEAT, Math.min(MAX_S16, Math.round(targetFrame)));
    const changed = nextFrame !== base.firstBeat;
    base.firstBeat = nextFrame;
    return { ok: true, chart: base, changed, error: null };
  }

  function mixToMono(channels) {
    if (!Array.isArray(channels) || channels.length === 0) return new Float32Array(0);
    const len = channels[0] ? channels[0].length : 0;
    const out = new Float32Array(len);
    if (channels.length === 1) {
      const ch = channels[0];
      for (let i = 0; i < len; i++) out[i] = ch[i];
      return out;
    }
    const inv = 1 / channels.length;
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (let c = 0; c < channels.length; c++) {
        sum += channels[c][i] || 0;
      }
      out[i] = sum * inv;
    }
    return out;
  }

  function computePeaks(monoSamples, sampleRate, startSec, endSec, columns) {
    const cols = Number.isInteger(columns) && columns > 0 ? columns : 0;
    const min = new Float32Array(cols);
    const max = new Float32Array(cols);
    if (
      !cols ||
      !monoSamples ||
      !monoSamples.length ||
      !Number.isFinite(sampleRate) ||
      sampleRate <= 0 ||
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec) ||
      endSec <= startSec
    ) {
      return { min, max };
    }

    const totalSamples = monoSamples.length;
    const spanSec = endSec - startSec;
    for (let c = 0; c < cols; c++) {
      const t0 = startSec + (c / cols) * spanSec;
      const t1 = startSec + ((c + 1) / cols) * spanSec;
      let s0 = Math.floor(t0 * sampleRate);
      let s1 = Math.ceil(t1 * sampleRate);
      if (s1 <= 0 || s0 >= totalSamples) {
        min[c] = 0;
        max[c] = 0;
        continue;
      }
      if (s0 < 0) s0 = 0;
      if (s1 > totalSamples) s1 = totalSamples;
      if (s1 <= s0) s1 = Math.min(totalSamples, s0 + 1);

      let mn = monoSamples[s0];
      let mx = monoSamples[s0];
      for (let i = s0 + 1; i < s1; i++) {
        const v = monoSamples[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      min[c] = mn;
      max[c] = mx;
    }
    return { min, max };
  }

  function createUndoStack(maxDepth) {
    const limit = Number.isInteger(maxDepth) && maxDepth > 0 ? maxDepth : 100;
    let past = [];
    let future = [];

    function push(chart) {
      if (!chart) return;
      past.push(cloneChart(chart));
      if (past.length > limit) past.shift();
      future = [];
    }

    function undo(currentChart) {
      if (!past.length) return null;
      if (currentChart) future.push(cloneChart(currentChart));
      return cloneChart(past.pop());
    }

    function redo(currentChart) {
      if (!future.length) return null;
      if (currentChart) past.push(cloneChart(currentChart));
      return cloneChart(future.pop());
    }

    function canUndo() {
      return past.length > 0;
    }

    function canRedo() {
      return future.length > 0;
    }

    function clear() {
      past = [];
      future = [];
    }

    return { push, undo, redo, canUndo, canRedo, clear };
  }

  return {
    FPS,
    BEATS_PER_BAR,
    MAX_S16,
    MIN_FIRST_BEAT,
    MAX_SECTION_BEATS,
    DEFAULT_MAX_SECTIONS,
    cloneChart,
    chartsEqual,
    beatToFrame,
    beatToSeconds,
    secondsToBeat,
    secondsToPx,
    pxToSeconds,
    beatToPx,
    pxToBeat,
    chartEndSeconds,
    timelineDurationSeconds,
    sectionTypeName,
    sectionShortName,
    formatBars,
    formatTime,
    sectionAtBeat,
    formatReadout,
    rulerLabelStep,
    rulerTicks,
    layoutBlocks,
    snapBeat,
    moveBorder,
    setSectionType,
    splitSection,
    endChartAt,
    joinWithNext,
    setFirstBeat,
    mixToMono,
    computePeaks,
    createUndoStack
  };
});
