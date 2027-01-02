/*
 * Bust a Groove 2 (PS1) song timing and section turns for the practice engine.
 *
 * Units: one tick is one PS1 NTSC non-interlaced game frame (SongChart.FPS =
 * 53693175 / 897619 fps). Tick 0 is frame 0 of the chart; beat n is at
 * Math.round(chart.firstBeat + n * chart.frames / chart.beats).
 */
(function (root, factory) {
  const chartApi = typeof module === 'object' && module.exports
    ? require('./song-chart.js')
    : root.SongChart;
  const api = factory(chartApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2SongPractice = api;
})(globalThis, function (SongChart) {
  'use strict';

  const FPS = SongChart ? SongChart.FPS : 53693175 / 897619;

  function frameAtSeconds(seconds) {
    return seconds * FPS;
  }

  function secondsAtFrame(frame) {
    return frame / FPS;
  }

  function beatTick(chart, beat) {
    return Math.round(chart.firstBeat + (beat * chart.frames) / chart.beats);
  }

  function startTick(chart, startBar = 0) {
    const bar = Math.max(0, Math.floor(startBar || 0));
    return beatTick(chart, bar * 4);
  }

  function endTick(chart) {
    return beatTick(chart, chart.beats);
  }

  function sectionTypeAtBeat(sections, beat) {
    let cursor = 0;
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const len = sec && Number.isInteger(sec.beats) && sec.beats > 0 ? sec.beats : 0;
      if (beat >= cursor && beat < cursor + len) return sec.type;
      cursor += len;
    }
    return 0;
  }

  function turns(chart, side = 1) {
    if (side !== 1 && side !== 2) {
      throw new Error(`side must be 1 or 2 (got ${side}).`);
    }
    const totalBeats = chart && Number.isInteger(chart.beats) && chart.beats > 0 ? chart.beats : 0;
    const sections = chart && Array.isArray(chart.sections) ? chart.sections : [];
    const barCount = Math.ceil(totalBeats / 4);
    const out = new Array(barCount);
    for (let bar = 0; bar < barCount; bar++) {
      const startBeat = bar * 4;
      const lastBeat = startBeat + 3;
      const type = sectionTypeAtBeat(sections, lastBeat);
      let turn = 'rest';
      if (lastBeat < totalBeats) {
        if (type === 3) turn = 'both';
        else if (type === side) turn = 'own';
        else if (type === 1 || type === 2) turn = 'other';
      }
      out[bar] = { bar, startBeat, type, turn };
    }
    return out;
  }

  function songOptions(chart, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const side = opts.side === undefined ? 1 : opts.side;
    const startBar = Math.max(0, Math.floor(opts.startBar || 0));
    const list = turns(chart, side);
    return {
      beatTicks: beat => beatTick(chart, beat),
      turnAt: bar => (bar >= 0 && bar < list.length ? list[bar].turn : 'rest'),
      startBeat: startBar * 4,
      endBeat: chart.beats,
      scoringBeats: chart.beats
    };
  }

  return {
    FPS,
    songOptions,
    turns,
    frameAtSeconds,
    secondsAtFrame,
    startTick,
    endTick
  };
});
