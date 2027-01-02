/* Canvas timeline view, pointer/keyboard editing, and Web Audio playback for BAG2_Song_Charts.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongTimeline = api;
})(globalThis, function (root) {
  'use strict';

  const RULER_H = 26;
  const WAVE_H = 68;
  const BLOCKS_H = 62;
  const CANVAS_H = RULER_H + WAVE_H + BLOCKS_H;
  const HANDLE_HIT_PX = 8;
  const TOUCH_HIT_PX = 18;
  const DRAG_START_PX = 3;
  const MIN_VIEWPORT_W = 300;
  const MAX_PX_PER_SEC = 400;
  const CLICK_LOOKAHEAD_SEC = 0.12;
  const CLICK_SCHEDULE_MS = 25;

  const TYPE_COLORS = {
    0: { fill: '#d7dec8', stroke: '#5e7835', text: '#192613' },
    1: { fill: '#f4b8b4', stroke: '#bf2325', text: '#3b0d0e' },
    2: { fill: '#b7daf5', stroke: '#1d5fa7', text: '#0c2847' },
    3: { fill: '#c7eb8d', stroke: '#2e6b14', text: '#152e09' }
  };
  // For blocks too narrow for the full name
  const TINY_LABELS = { 0: 'No', 1: 'P1', 2: 'P2', 3: 'All' };
  const OTHER_COLOR = { fill: '#e5d0f5', stroke: '#6c3b99', text: '#2d1545' };

  function getModel() {
    if (root.SongTimelineModel) return root.SongTimelineModel;
    if (typeof require === 'function') return require('./song-timeline-model.js');
    throw new Error('SongTimelineModel is not available.');
  }

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) el.children[el.children.length - 1].remove();
    el.textContent = '';
  }

  function setText(el, text) {
    if (!el) return;
    clearEl(el);
    if (text !== undefined && text !== null && text !== '') {
      el.appendChild(root.document.createTextNode(String(text)));
    }
  }

  function typeColor(type) {
    return Object.prototype.hasOwnProperty.call(TYPE_COLORS, type) ? TYPE_COLORS[type] : OTHER_COLOR;
  }

  function create(options) {
    const Model = getModel();
    const opts = options && typeof options === 'object' ? options : {};
    const doc = root.document;
    const $ = id => (doc ? doc.getElementById(id) : null);
    const onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};

    const els = {
      root: opts.rootEl || $('songTimeline'),
      audioInput: $('timelineAudioFile'),
      audioStatus: $('timelineAudioStatus'),
      playBtn: $('timelinePlayBtn'),
      clickToggle: $('timelineClickToggle'),
      zoomWholeBtn: $('timelineZoomWhole'),
      zoomInBtn: $('timelineZoomIn'),
      zoomOutBtn: $('timelineZoomOut'),
      undoBtn: $('timelineUndoBtn'),
      readout: $('timelineReadout'),
      notice: $('timelineNotice'),
      scroll: $('timelineScroll'),
      spacer: $('timelineSpacer'),
      canvas: $('timelineCanvas'),
      selectionInfo: $('timelineSelectionInfo'),
      typeBtns: [0, 1, 2, 3].map(t => $('timelineType' + t)),
      splitBtn: $('timelineSplitBtn'),
      endBtn: $('timelineEndBtn'),
      joinBtn: $('timelineJoinBtn')
    };

    const undoStack = Model.createUndoStack(100);

    const state = {
      chart: null,
      maxSections: Model.DEFAULT_MAX_SECTIONS,
      formInvalid: false,
      noticeText: '',
      noticeKind: '',
      selectedSection: 0,
      selectedBorder: 0,
      playheadSec: 0,
      playing: false,
      clickEnabled: false,
      songGain: null,
      zoomMode: 'whole',
      pxPerSec: 12,
      viewportW: 600,
      audio: null,
      audioSeq: 0,
      audioCtx: null,
      sourceNode: null,
      playStartCtxTime: 0,
      playStartSongSec: 0,
      playStartWallMs: 0,
      nextClickBeat: 0,
      clickTimer: null,
      rafId: null,
      drag: null,
      ownEdit: false,
      freshChart: true,
      peakCache: null
    };

    function getViewportWidth() {
      if (els.scroll && typeof els.scroll.clientWidth === 'number' && els.scroll.clientWidth > 0) {
        return els.scroll.clientWidth;
      }
      return state.viewportW || MIN_VIEWPORT_W;
    }

    function getScrollLeft() {
      return els.scroll && typeof els.scroll.scrollLeft === 'number' ? els.scroll.scrollLeft : 0;
    }

    function setScrollLeft(val) {
      if (els.scroll && typeof els.scroll.scrollLeft === 'number') {
        els.scroll.scrollLeft = Math.max(0, val);
      }
    }

    function totalDuration() {
      return Model.timelineDurationSeconds(state.chart, state.audio ? state.audio.duration : 0);
    }

    function fitPxPerSec() {
      const vw = getViewportWidth();
      return Math.max(1, vw / totalDuration());
    }

    function currentPxPerSec() {
      // Moving bar 1 changes the song's total length; the scale must not change under the pointer.
      if (state.drag) return state.drag.pxPerSec;
      if (state.zoomMode === 'whole') return fitPxPerSec();
      return Math.max(fitPxPerSec(), Math.min(MAX_PX_PER_SEC, state.pxPerSec));
    }

    function setNotice(kind, text) {
      state.noticeKind = kind || '';
      state.noticeText = text || '';
      if (!els.notice) return;
      els.notice.dataset.kind = state.noticeKind;
      setText(els.notice, state.noticeText);
    }

    function ensureAudioContext() {
      if (state.audioCtx) return state.audioCtx;
      const Ctor = root.AudioContext || root.webkitAudioContext;
      if (!Ctor) return null;
      state.audioCtx = new Ctor();
      return state.audioCtx;
    }

    // The song plays quieter while the beat clicks are on, so a loud song cannot hide them.
    function setSongLevel() {
      if (state.songGain) state.songGain.gain.value = state.clickEnabled ? 0.4 : 1;
    }

    function scheduleTick(ctx, when, isDownbeat) {
      if (!ctx || typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function') return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isDownbeat ? 2000 : 1400, when);
      gain.gain.setValueAtTime(isDownbeat ? 0.6 : 0.5, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.07);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(when);
      osc.stop(when + 0.08);
    }

    function scheduleClicks() {
      if (!state.playing || !state.chart || !state.audioCtx) return;
      const ctx = state.audioCtx;
      const horizon = ctx.currentTime + CLICK_LOOKAHEAD_SEC;
      const maxBeat = state.chart.beats;
      while (state.nextClickBeat <= maxBeat) {
        const beatSec = Model.beatToSeconds(state.chart, state.nextClickBeat);
        const when = state.playStartCtxTime + (beatSec - state.playStartSongSec);
        if (when > horizon) break;
        if (state.clickEnabled && when >= ctx.currentTime - 0.01) {
          scheduleTick(ctx, Math.max(ctx.currentTime, when), state.nextClickBeat % Model.BEATS_PER_BAR === 0);
        }
        state.nextClickBeat++;
      }
    }

    // Takes over a chart. While playing, the beat clicks continue on the new grid.
    function adoptChart(next) {
      const old = state.chart;
      state.chart = Model.cloneChart(next);
      if (!state.playing || !state.audioCtx || !old) return;
      if (old.firstBeat === next.firstBeat && old.frames === next.frames && old.beats === next.beats) return;
      const scheduledTo = state.playStartSongSec + (state.audioCtx.currentTime - state.playStartCtxTime) + CLICK_LOOKAHEAD_SEC;
      state.nextClickBeat = Math.max(0, Math.ceil(Model.secondsToBeat(state.chart, scheduledTo) - 1e-6));
    }

    function stopPlayback() {
      state.playing = false;
      if (state.sourceNode) {
        try {
          state.sourceNode.onended = null;
          state.sourceNode.stop();
        } catch (_) {}
        try {
          state.sourceNode.disconnect();
        } catch (_) {}
        state.sourceNode = null;
      }
      if (state.clickTimer !== null) {
        if (typeof root.clearInterval === 'function') root.clearInterval(state.clickTimer);
        state.clickTimer = null;
      }
      if (state.rafId !== null) {
        if (typeof root.cancelAnimationFrame === 'function') root.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      updateControls();
      render();
    }

    function keepPlayheadInView() {
      // Scrolling during a drag would move the song under a pointer that stands still, again and again.
      if (!els.scroll || !state.chart || state.drag) return;
      const vw = getViewportWidth();
      const pxPerSec = currentPxPerSec();
      const phX = Model.secondsToPx(state.playheadSec, pxPerSec);
      const sl = getScrollLeft();
      const margin = Math.min(48, vw * 0.15);
      if (phX < sl + margin || phX > sl + vw - margin) {
        setScrollLeft(phX - vw * 0.25);
      }
    }

    function playbackTick() {
      if (!state.playing) return;
      const dur = totalDuration();
      if (state.audioCtx) {
        state.playheadSec = state.playStartSongSec + (state.audioCtx.currentTime - state.playStartCtxTime);
      } else {
        state.playheadSec = state.playStartSongSec + (Date.now() - state.playStartWallMs) / 1000;
      }
      if (state.playheadSec >= dur) {
        state.playheadSec = dur;
        stopPlayback();
        return;
      }
      keepPlayheadInView();
      updateReadout();
      render();
      if (typeof root.requestAnimationFrame === 'function') {
        state.rafId = root.requestAnimationFrame(playbackTick);
      }
    }

    function startPlayback() {
      if (!state.chart) return;
      stopPlayback();
      const dur = totalDuration();
      if (state.playheadSec >= dur - 0.01) state.playheadSec = 0;

      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try { ctx.resume(); } catch (_) {}
      }

      state.playing = true;
      state.playStartSongSec = state.playheadSec;
      state.playStartWallMs = Date.now();
      state.playStartCtxTime = ctx ? ctx.currentTime : 0;

      if (ctx && state.audio && state.audio.buffer && state.playheadSec < state.audio.duration) {
        const src = ctx.createBufferSource();
        src.buffer = state.audio.buffer;
        state.songGain = typeof ctx.createGain === 'function' ? ctx.createGain() : null;
        if (state.songGain) state.songGain.connect(ctx.destination);
        setSongLevel();
        src.connect(state.songGain || ctx.destination);
        src.start(state.playStartCtxTime, state.playheadSec);
        state.sourceNode = src;
      }

      const startBeat = Model.secondsToBeat(state.chart, state.playheadSec);
      state.nextClickBeat = Math.max(0, Math.ceil(startBeat - 1e-6));
      if (ctx) {
        scheduleClicks();
        if (typeof root.setInterval === 'function') {
          state.clickTimer = root.setInterval(scheduleClicks, CLICK_SCHEDULE_MS);
        }
      }

      updateControls();
      if (typeof root.requestAnimationFrame === 'function') {
        state.rafId = root.requestAnimationFrame(playbackTick);
      }
    }

    function togglePlay() {
      if (state.playing) stopPlayback();
      else startPlayback();
    }

    function seekTo(sec) {
      const dur = totalDuration();
      const clamped = Math.max(0, Math.min(dur, sec));
      state.playheadSec = clamped;
      if (state.playing) {
        startPlayback();
        return;
      }
      keepPlayheadInView();
      updateReadout();
      updateControls();
      render();
    }

    function updateReadout() {
      if (!els.readout) return;
      if (!state.chart) {
        setText(els.readout, 'Open a game disc (.bin) to edit its chart on the timeline.');
        return;
      }
      setText(els.readout, Model.formatReadout(state.chart, state.playheadSec));
    }

    function clampSelection() {
      if (!state.chart || !Array.isArray(state.chart.sections) || state.chart.sections.length === 0) {
        state.selectedSection = 0;
        state.selectedBorder = 0;
        return;
      }
      const len = state.chart.sections.length;
      if (state.selectedSection >= len) state.selectedSection = len - 1;
      if (state.selectedSection < 0) state.selectedSection = 0;
      if (len <= 1) {
        state.selectedBorder = 0;
      } else {
        if (state.selectedBorder >= len - 1) state.selectedBorder = len - 2;
        if (state.selectedBorder < 0) state.selectedBorder = 0;
      }
    }

    function updateControls() {
      const hasChart = Boolean(state.chart);
      const editable = hasChart && !state.formInvalid;
      const sections = hasChart ? state.chart.sections : [];
      clampSelection();

      if (els.playBtn) {
        els.playBtn.disabled = !hasChart;
        setText(els.playBtn, state.playing ? 'Pause' : 'Play');
      }
      // A screen reader would otherwise read every frame while the song plays.
      if (els.readout && typeof els.readout.setAttribute === 'function') {
        els.readout.setAttribute('aria-live', state.playing ? 'off' : 'polite');
      }
      if (els.clickToggle) els.clickToggle.disabled = !hasChart;
      if (els.zoomWholeBtn) els.zoomWholeBtn.disabled = !hasChart;
      if (els.zoomInBtn) els.zoomInBtn.disabled = !hasChart;
      if (els.zoomOutBtn) els.zoomOutBtn.disabled = !hasChart || state.zoomMode === 'whole';
      if (els.undoBtn) els.undoBtn.disabled = !editable || !undoStack.canUndo();

      const sel = hasChart && sections[state.selectedSection] ? sections[state.selectedSection] : null;
      for (let t = 0; t < els.typeBtns.length; t++) {
        const btn = els.typeBtns[t];
        if (!btn) continue;
        btn.disabled = !editable || !sel;
        btn.dataset.active = sel && sel.type === t ? 'true' : '';
      }

      if (els.splitBtn) els.splitBtn.disabled = !editable || !sel;
      if (els.endBtn) els.endBtn.disabled = !editable || !sel;
      if (els.joinBtn) els.joinBtn.disabled = !editable || !sel || state.selectedSection >= sections.length - 1;

      if (els.selectionInfo) {
        if (!sel) {
          setText(els.selectionInfo, 'No section selected.');
        } else {
          const borderText = sections.length > 1
            ? ' Border ' + (state.selectedBorder + 1) + ' active for Alt+Left/Right.'
            : '';
          setText(
            els.selectionInfo,
            'Selected section ' + (state.selectedSection + 1) + ': ' +
            Model.sectionTypeName(sel.type) + ', ' + Model.formatBars(sel.beats) +
            ' (' + sel.beats + (sel.beats === 1 ? ' beat' : ' beats') + ').' + borderText
          );
        }
      }
    }

    // Sends an edit to the page. The page answers through setChart, which must know that the form now holds this chart.
    function sendToPage() {
      state.ownEdit = true;
      try {
        onChange(Model.cloneChart(state.chart));
      } finally {
        state.ownEdit = false;
      }
    }

    function emitEdit(nextChart, pushUndoFrom) {
      if (!nextChart) return;
      if (pushUndoFrom && !Model.chartsEqual(pushUndoFrom, nextChart)) {
        undoStack.push(pushUndoFrom);
      }
      adoptChart(nextChart);
      setNotice('', '');
      updateReadout();
      updateControls();
      render();
      sendToPage();
    }

    function doUndo() {
      if (!state.chart || state.formInvalid) return false;
      const prev = undoStack.undo(state.chart);
      if (!prev) return false;
      adoptChart(prev);
      setNotice('', '');
      updateReadout();
      updateControls();
      render();
      sendToPage();
      return true;
    }

    function doRedo() {
      if (!state.chart || state.formInvalid) return false;
      const next = undoStack.redo(state.chart);
      if (!next) return false;
      adoptChart(next);
      setNotice('', '');
      updateReadout();
      updateControls();
      render();
      sendToPage();
      return true;
    }

    function getVisiblePeaks(startSec, endSec, columns) {
      if (!state.audio || !state.audio.mono || !columns) return null;
      const key = state.audio.mono;
      const sKey = Math.round(startSec * 1000);
      const eKey = Math.round(endSec * 1000);
      if (
        state.peakCache &&
        state.peakCache.mono === key &&
        state.peakCache.columns === columns &&
        state.peakCache.sKey === sKey &&
        state.peakCache.eKey === eKey
      ) {
        return state.peakCache.peaks;
      }
      const peaks = Model.computePeaks(key, state.audio.sampleRate, startSec, endSec, columns);
      state.peakCache = { mono: key, columns, sKey, eKey, peaks };
      return peaks;
    }

    function syncSpacerWidth() {
      const vw = getViewportWidth();
      state.viewportW = vw;
      const pxPerSec = currentPxPerSec();
      // Rounding must not make the whole-song view one pixel too wide, which would show a scroll bar.
      const totalW = Math.max(vw, Math.ceil(totalDuration() * pxPerSec - 0.01));
      if (els.spacer && els.spacer.style && !state.drag) {
        els.spacer.style.width = totalW + 'px';
      }
      return { vw, pxPerSec, totalW };
    }

    function render() {
      const canvas = els.canvas;
      if (!canvas || typeof canvas.getContext !== 'function') return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { vw, pxPerSec } = syncSpacerWidth();
      const dpr = typeof root.devicePixelRatio === 'number' && root.devicePixelRatio > 0 ? root.devicePixelRatio : 1;
      const targetW = Math.max(1, Math.round(vw * dpr));
      const targetH = Math.round(CANVAS_H * dpr);
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;
      if (canvas.style) {
        canvas.style.width = vw + 'px';
        canvas.style.height = CANVAS_H + 'px';
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const sl = getScrollLeft();
      const startSec = Model.pxToSeconds(sl, pxPerSec);
      const endSec = Model.pxToSeconds(sl + vw, pxPerSec);

      // Background bands
      ctx.fillStyle = '#dcf2b9';
      ctx.fillRect(0, 0, vw, RULER_H);
      ctx.fillStyle = '#fafff1';
      ctx.fillRect(0, RULER_H, vw, WAVE_H);
      ctx.fillStyle = '#eef7dd';
      ctx.fillRect(0, RULER_H + WAVE_H, vw, BLOCKS_H);

      // Band separators
      ctx.strokeStyle = '#7e9e4a';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, RULER_H + 0.5);
      ctx.lineTo(vw, RULER_H + 0.5);
      ctx.moveTo(0, RULER_H + WAVE_H + 0.5);
      ctx.lineTo(vw, RULER_H + WAVE_H + 0.5);
      ctx.stroke();

      // Waveform
      const waveMid = RULER_H + WAVE_H / 2;
      ctx.strokeStyle = '#c8dba4';
      ctx.beginPath();
      ctx.moveTo(0, waveMid);
      ctx.lineTo(vw, waveMid);
      ctx.stroke();

      if (state.audio && state.audio.mono) {
        const peaks = getVisiblePeaks(startSec, endSec, Math.max(1, Math.floor(vw)));
        if (peaks) {
          const halfH = WAVE_H * 0.44;
          ctx.fillStyle = '#3b6e1d';
          for (let x = 0; x < peaks.min.length; x++) {
            const yTop = waveMid - peaks.max[x] * halfH;
            const yBot = waveMid - peaks.min[x] * halfH;
            const h = Math.max(1, yBot - yTop);
            ctx.fillRect(x, yTop, 1, h);
          }
        }
      } else {
        ctx.fillStyle = '#5e7835';
        ctx.font = '11px "Courier New", monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText((globalThis.SiteLanguage?.text('No audio loaded - bars and playback still work') ?? 'No audio loaded - bars and playback still work'), 10, waveMid);
      }

      if (state.chart) {
        // Bar ruler & gridlines
        const ticks = Model.rulerTicks(state.chart, pxPerSec, startSec, endSec, 36);
        ctx.font = 'bold 11px "Courier New", monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        for (let i = 0; i < ticks.length; i++) {
          const tick = ticks[i];
          const x = tick.x - sl;
          if (x < -2 || x > vw + 2) continue;

          // Gridline through waveform
          ctx.strokeStyle = tick.bar === 1 ? '#bf2325' : (tick.label ? '#a6c278' : '#ddeac4');
          ctx.lineWidth = tick.bar === 1 ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, RULER_H);
          ctx.lineTo(Math.round(x) + 0.5, RULER_H + WAVE_H);
          ctx.stroke();

          // Ruler tick
          ctx.strokeStyle = tick.bar === 1 ? '#bf2325' : '#192613';
          ctx.lineWidth = tick.bar === 1 ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, tick.label ? 4 : 16);
          ctx.lineTo(Math.round(x) + 0.5, RULER_H);
          ctx.stroke();

          if (tick.label) {
            ctx.fillStyle = tick.bar === 1 ? '#bf2325' : '#192613';
            ctx.fillText(tick.label, x + 4, RULER_H / 2);
          }
        }

        // Draggable Bar 1 handle on ruler
        const bar1X = Model.beatToPx(state.chart, 0, pxPerSec) - sl;
        if (bar1X >= -10 && bar1X <= vw + 10) {
          ctx.fillStyle = '#bf2325';
          ctx.beginPath();
          ctx.moveTo(bar1X, RULER_H);
          ctx.lineTo(bar1X - 5, RULER_H - 7);
          ctx.lineTo(bar1X + 5, RULER_H - 7);
          ctx.closePath();
          ctx.fill();
        }

        // Section blocks
        const blocks = Model.layoutBlocks(state.chart, pxPerSec);
        const blockTop = RULER_H + WAVE_H + 5;
        const blockH = BLOCKS_H - 10;

        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          const x = b.x - sl;
          const w = b.width;
          if (x + w < -2 || x > vw + 2) continue;

          const col = typeColor(b.type);
          const isSelected = i === state.selectedSection;

          ctx.fillStyle = col.fill;
          ctx.fillRect(x, blockTop, Math.max(2, w), blockH);

          ctx.strokeStyle = isSelected ? '#192613' : col.stroke;
          ctx.lineWidth = isSelected ? 2.5 : 1.5;
          ctx.strokeRect(x + 0.5, blockTop + 0.5, Math.max(1, w - 1), blockH - 1);

          // Text label (never colour alone)
          // A block that starts left of the view keeps its label at the left edge of the view.
          const labelX = Math.max(x, 0);
          const labelW = x + w - labelX;
          if (labelW >= 18) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(labelX + 3, blockTop + 2, Math.max(0, labelW - 6), blockH - 4);
            ctx.clip();
            ctx.fillStyle = col.text;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            if (labelW >= 95) {
              ctx.font = 'bold 12px "Courier New", monospace';
              ctx.fillText((globalThis.SiteLanguage?.text(b.shortLabel) ?? b.shortLabel), labelX + 6, blockTop + blockH * 0.36);
              ctx.font = '11px "Courier New", monospace';
              ctx.fillText((globalThis.SiteLanguage?.text(b.barsLabel) ?? b.barsLabel), labelX + 6, blockTop + blockH * 0.70);
            } else if (labelW >= 42) {
              ctx.font = 'bold 11px "Courier New", monospace';
              ctx.fillText((globalThis.SiteLanguage?.text(b.shortLabel) ?? b.shortLabel), labelX + 4, blockTop + blockH * 0.36);
              ctx.font = '10px "Courier New", monospace';
              ctx.fillText((globalThis.SiteLanguage?.text(b.barsLabel) ?? b.barsLabel), labelX + 4, blockTop + blockH * 0.70);
            } else {
              ctx.font = 'bold 10px "Courier New", monospace';
              ctx.fillText(TINY_LABELS[b.type] || 'T' + b.type, labelX + 4, blockTop + blockH * 0.36);
              ctx.fillText(String(Number((b.beats / 4).toFixed(1))), labelX + 4, blockTop + blockH * 0.70);
            }
            ctx.restore();
          }
        }

        // Border drag handles
        for (let i = 0; i < blocks.length - 1; i++) {
          const bx = blocks[i].x + blocks[i].width - sl;
          if (bx < -8 || bx > vw + 8) continue;
          const isActiveBorder = i === state.selectedBorder;
          ctx.fillStyle = isActiveBorder ? '#bf2325' : '#192613';
          ctx.fillRect(bx - 2, blockTop + 8, 4, blockH - 16);
        }

        // Playhead
        const phX = Model.secondsToPx(state.playheadSec, pxPerSec) - sl;
        if (phX >= -6 && phX <= vw + 6) {
          ctx.strokeStyle = '#1d5fa7';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(phX, 0);
          ctx.lineTo(phX, CANVAS_H);
          ctx.stroke();

          ctx.fillStyle = '#1d5fa7';
          ctx.beginPath();
          ctx.moveTo(phX - 5, 0);
          ctx.lineTo(phX + 5, 0);
          ctx.lineTo(phX, 7);
          ctx.closePath();
          ctx.fill();
        }
      }

      ctx.restore();
    }

    function canvasPoint(ev) {
      if (!els.canvas || typeof els.canvas.getBoundingClientRect !== 'function') {
        return { x: 0, y: 0, xGlobal: 0 };
      }
      const rect = els.canvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      return { x, y, xGlobal: x + getScrollLeft() };
    }

    function hitTest(xGlobal, y, touch) {
      if (!state.chart) return { kind: 'none' };
      const pxPerSec = currentPxPerSec();

      // Bar 1 handle (firstBeat)
      const bar1X = Model.beatToPx(state.chart, 0, pxPerSec);
      if (y <= RULER_H + WAVE_H && Math.abs(xGlobal - bar1X) <= (touch ? TOUCH_HIT_PX : HANDLE_HIT_PX)) {
        return { kind: 'firstBeat' };
      }

      // Borders between sections
      const blocks = Model.layoutBlocks(state.chart, pxPerSec);
      if (y >= RULER_H + WAVE_H) {
        let bestBorder = -1;
        let bestDist = Infinity;
        for (let i = 0; i < blocks.length - 1; i++) {
          const bx = blocks[i].x + blocks[i].width;
          const dist = Math.abs(xGlobal - bx);
          // A finger gets a wider handle, but short blocks keep room to be tapped.
          const reach = touch
            ? Math.min(TOUCH_HIT_PX, Math.max(HANDLE_HIT_PX, Math.min(blocks[i].width, blocks[i + 1].width) / 3))
            : HANDLE_HIT_PX;
          if (dist <= reach && dist < bestDist) {
            bestDist = dist;
            bestBorder = i;
          }
        }
        if (bestBorder >= 0) {
          return { kind: 'border', borderIndex: bestBorder };
        }
        for (let i = 0; i < blocks.length; i++) {
          if (xGlobal >= blocks[i].x && xGlobal <= blocks[i].x + blocks[i].width) {
            return { kind: 'block', index: i, block: blocks[i] };
          }
        }
        return { kind: 'none' };
      }

      if (y < RULER_H) return { kind: 'ruler' };
      return { kind: 'wave' };
    }

    // A finger on the ruler or on a handle drags it; anywhere else it scrolls the timeline or the page as usual.
    function onTouchStart(ev) {
      if (!state.chart || !ev.touches || ev.touches.length !== 1) return;
      const pt = canvasPoint(ev.touches[0]);
      const kind = hitTest(pt.xGlobal, pt.y, true).kind;
      const handle = (kind === 'firstBeat' || kind === 'border') && !state.formInvalid;
      if ((kind === 'ruler' || handle) && ev.cancelable !== false) ev.preventDefault();
    }

    function onPointerDown(ev) {
      if (!state.chart || ev.isPrimary === false || (ev.button !== undefined && ev.button > 0)) return;
      if (state.drag) finishDrag();
      if (els.canvas && typeof els.canvas.focus === 'function') els.canvas.focus({ preventScroll: true });
      if (state.noticeKind === 'error') setNotice('', '');
      const pt = canvasPoint(ev);
      const hit = hitTest(pt.xGlobal, pt.y, ev.pointerType === 'touch');
      const pxPerSec = currentPxPerSec();

      if (hit.kind === 'firstBeat' && !state.formInvalid) {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (els.canvas && typeof els.canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
          try { els.canvas.setPointerCapture(ev.pointerId); } catch (_) {}
        }
        state.drag = {
          kind: 'firstBeat',
          startChart: Model.cloneChart(state.chart),
          pointerId: ev.pointerId,
          pxPerSec,
          startX: pt.xGlobal,
          grabOffset: pt.xGlobal - Model.beatToPx(state.chart, 0, pxPerSec),
          moved: false
        };
        return;
      }

      if (hit.kind === 'border' && !state.formInvalid) {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        state.selectedBorder = hit.borderIndex;
        state.selectedSection = hit.borderIndex;
        if (els.canvas && typeof els.canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
          try { els.canvas.setPointerCapture(ev.pointerId); } catch (_) {}
        }
        state.drag = {
          kind: 'border',
          borderIndex: hit.borderIndex,
          startChart: Model.cloneChart(state.chart),
          pointerId: ev.pointerId,
          pxPerSec,
          startX: pt.xGlobal,
          grabOffset: pt.xGlobal - Model.beatToPx(state.chart, borderBeat(hit.borderIndex), pxPerSec),
          moved: false
        };
        updateControls();
        render();
        return;
      }

      if (hit.kind === 'block') {
        state.selectedSection = hit.index;
        const maxBorder = Math.max(0, state.chart.sections.length - 2);
        state.selectedBorder = Math.min(hit.index, maxBorder);
        updateControls();
        render();
        return;
      }

      if (hit.kind === 'ruler' || hit.kind === 'wave') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (els.canvas && typeof els.canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
          try { els.canvas.setPointerCapture(ev.pointerId); } catch (_) {}
        }
        state.drag = { kind: 'seek', pointerId: ev.pointerId, pxPerSec };
        seekTo(Model.pxToSeconds(pt.xGlobal, pxPerSec));
      }
    }

    function onPointerMove(ev) {
      if (!state.chart) return;
      if (state.drag && state.drag.pointerId !== ev.pointerId) return;
      const pt = canvasPoint(ev);
      const pxPerSec = currentPxPerSec();

      if (!state.drag) {
        const hit = hitTest(pt.xGlobal, pt.y, false);
        if (els.canvas && els.canvas.style) {
          if ((hit.kind === 'firstBeat' || hit.kind === 'border') && !state.formInvalid) {
            els.canvas.style.cursor = 'ew-resize';
          } else if (hit.kind === 'block' || hit.kind === 'ruler' || hit.kind === 'wave') {
            els.canvas.style.cursor = 'pointer';
          } else {
            els.canvas.style.cursor = 'default';
          }
        }
        if (els.canvas && typeof els.canvas.setAttribute === 'function') {
          if (hit.kind === 'block' && hit.block) {
            els.canvas.setAttribute('title', hit.block.tooltip);
          } else if (hit.kind === 'firstBeat') {
            els.canvas.setAttribute('title', 'Bar 1 (first beat: frame ' + state.chart.firstBeat + ') - drag to align');
          } else if (hit.kind === 'border') {
            els.canvas.setAttribute('title', 'Drag to resize sections (hold Shift to snap to beats)');
          } else {
            els.canvas.setAttribute('title', Model.formatReadout(state.chart, Model.pxToSeconds(pt.xGlobal, pxPerSec)));
          }
        }
        return;
      }

      if (state.drag.kind === 'seek') {
        seekTo(Model.pxToSeconds(pt.xGlobal, pxPerSec));
        return;
      }

      // A click on a handle must not move it.
      if (!state.drag.moved && Math.abs(pt.xGlobal - state.drag.startX) < DRAG_START_PX) return;
      state.drag.moved = true;
      const handleX = pt.xGlobal - state.drag.grabOffset;

      if (state.drag.kind === 'firstBeat') {
        const targetSec = Math.max(0, Model.pxToSeconds(handleX, pxPerSec));
        const res = Model.setFirstBeat(state.chart, targetSec * Model.FPS);
        if (res.ok && res.changed) {
          emitEdit(res.chart, null);
        }
        return;
      }

      if (state.drag.kind === 'border') {
        const targetBeat = Model.pxToBeat(state.chart, handleX, pxPerSec);
        const snap = ev.shiftKey ? 'beat' : 'bar';
        const res = Model.moveBorder(state.chart, state.drag.borderIndex, targetBeat, { snap });
        if (res.ok && res.changed) {
          emitEdit(res.chart, null);
        }
      }
    }

    function finishDrag(ev) {
      if (!state.drag || (ev && ev.pointerId !== undefined && ev.pointerId !== state.drag.pointerId)) return;
      const d = state.drag;
      state.drag = null;
      if ((d.kind === 'firstBeat' || d.kind === 'border') && d.startChart && state.chart) {
        if (!Model.chartsEqual(d.startChart, state.chart)) {
          undoStack.push(d.startChart);
          updateControls();
        }
      }
      render();
    }

    function borderBeat(borderIndex) {
      let beat = 0;
      for (let i = 0; i <= borderIndex; i++) beat += state.chart.sections[i].beats;
      return beat;
    }

    function onKeyDown(ev) {
      if (!state.chart || !ev) return;
      const tag = ev.target && ev.target.tagName ? String(ev.target.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const key = ev.key;
      if (key === 'Delete' || key === 'Backspace') return;

      if ((ev.ctrlKey || ev.metaKey) && (key === 'z' || key === 'Z')) {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (ev.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && (key === 'y' || key === 'Y')) {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        doRedo();
        return;
      }

      if (key === ' ' || key === 'Spacebar') {
        // On a button, Space presses that button.
        if (tag === 'BUTTON') return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        togglePlay();
        return;
      }

      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        const dir = key === 'ArrowLeft' ? -1 : 1;

        if (ev.altKey) {
          if (state.formInvalid || state.chart.sections.length < 2) return;
          clampSelection();
          const stepBeats = ev.shiftKey ? 1 : Model.BEATS_PER_BAR;
          const res = Model.moveBorder(state.chart, state.selectedBorder, borderBeat(state.selectedBorder) + dir * stepBeats, {
            snap: ev.shiftKey ? 'beat' : 'bar'
          });
          if (res.ok && res.changed) {
            emitEdit(res.chart, state.chart);
          }
          return;
        }

        // To the next or previous bar line, also from a place between two of them.
        const currentBar = Model.secondsToBeat(state.chart, state.playheadSec) / Model.BEATS_PER_BAR;
        const nextBar = dir > 0 ? Math.floor(currentBar + 1e-6) + 1 : Math.ceil(currentBar - 1e-6) - 1;
        seekTo(Math.max(0, Model.beatToSeconds(state.chart, nextBar * Model.BEATS_PER_BAR)));
      }
    }

    async function loadAudioFile(file) {
      const seq = ++state.audioSeq;
      if (!file) return;
      setText(els.audioStatus, 'Decoding ' + (file.name || 'audio file') + '...');
      try {
        const ctx = ensureAudioContext();
        if (!ctx || typeof ctx.decodeAudioData !== 'function') {
          throw new Error('Web Audio decoding is not available in this browser.');
        }
        const buf = await file.arrayBuffer();
        if (seq !== state.audioSeq) return;
        const decoded = await ctx.decodeAudioData(buf);
        if (seq !== state.audioSeq) return;

        const channels = [];
        const count = decoded.numberOfChannels || 1;
        for (let c = 0; c < count; c++) channels.push(decoded.getChannelData(c));
        const mono = Model.mixToMono(channels);

        if (state.playing) stopPlayback();
        state.audio = {
          buffer: decoded,
          mono,
          sampleRate: decoded.sampleRate,
          duration: decoded.duration,
          fileName: file.name || 'audio'
        };
        state.peakCache = null;
        setText(els.audioStatus, 'Loaded ' + state.audio.fileName + ' (' + Model.formatTime(decoded.duration) + ').');
        render();
      } catch (err) {
        if (seq !== state.audioSeq) return;
        setText(els.audioStatus, 'Could not decode audio: ' + (err && err.message ? err.message : String(err)));
      }
    }

    function wireEvents() {
      if (els.audioInput) {
        els.audioInput.addEventListener('change', () => {
          const file = els.audioInput.files && els.audioInput.files[0];
          if (file) loadAudioFile(file);
          // Lets the same file be chosen again after a new export from the music program.
          els.audioInput.value = '';
        });
      }
      if (els.playBtn) els.playBtn.addEventListener('click', togglePlay);
      if (els.clickToggle) {
        els.clickToggle.addEventListener('change', () => {
          state.clickEnabled = Boolean(els.clickToggle.checked);
          setSongLevel();
        });
      }
      if (els.zoomWholeBtn) {
        els.zoomWholeBtn.addEventListener('click', () => {
          state.zoomMode = 'whole';
          setScrollLeft(0);
          updateControls();
          render();
        });
      }
      if (els.zoomInBtn) {
        els.zoomInBtn.addEventListener('click', () => {
          const cur = currentPxPerSec();
          state.zoomMode = 'custom';
          state.pxPerSec = Math.min(MAX_PX_PER_SEC, cur * 1.5);
          syncSpacerWidth();
          keepPlayheadInView();
          updateControls();
          render();
        });
      }
      if (els.zoomOutBtn) {
        els.zoomOutBtn.addEventListener('click', () => {
          const fit = fitPxPerSec();
          const next = currentPxPerSec() / 1.5;
          if (next <= fit * 1.02) {
            state.zoomMode = 'whole';
            setScrollLeft(0);
          } else {
            state.zoomMode = 'custom';
            state.pxPerSec = next;
            syncSpacerWidth();
            keepPlayheadInView();
          }
          updateControls();
          render();
        });
      }
      if (els.undoBtn) els.undoBtn.addEventListener('click', () => doUndo());

      for (let t = 0; t < els.typeBtns.length; t++) {
        const btn = els.typeBtns[t];
        if (!btn) continue;
        btn.addEventListener('click', () => {
          if (!state.chart || state.formInvalid) return;
          const res = Model.setSectionType(state.chart, state.selectedSection, t);
          if (!res.ok) {
            setNotice('error', res.error);
            return;
          }
          if (res.changed) emitEdit(res.chart, state.chart);
        });
      }

      if (els.splitBtn) {
        els.splitBtn.addEventListener('click', () => {
          if (!state.chart || state.formInvalid) return;
          const beat = Model.secondsToBeat(state.chart, state.playheadSec);
          // The section under the playhead is split, whichever one is selected; the later part is selected after it.
          const under = Model.sectionAtBeat(state.chart, Model.snapBeat(beat, 'bar'));
          const index = under ? under.index : state.selectedSection;
          const res = Model.splitSection(state.chart, index, beat, {
            maxSections: state.maxSections,
            snap: 'bar'
          });
          if (!res.ok) {
            setNotice('error', res.error);
            return;
          }
          state.selectedSection = index + 1;
          emitEdit(res.chart, state.chart);
        });
      }

      if (els.endBtn) {
        els.endBtn.addEventListener('click', () => {
          if (!state.chart || state.formInvalid) return;
          const beat = Model.secondsToBeat(state.chart, state.playheadSec);
          const res = Model.endChartAt(state.chart, beat);
          if (!res.ok) {
            setNotice('error', res.error);
            return;
          }
          state.selectedSection = res.chart.sections.length - 1;
          emitEdit(res.chart, state.chart);
        });
      }

      if (els.joinBtn) {
        els.joinBtn.addEventListener('click', () => {
          if (!state.chart || state.formInvalid) return;
          const res = Model.joinWithNext(state.chart, state.selectedSection);
          if (!res.ok) {
            setNotice('error', res.error);
            return;
          }
          emitEdit(res.chart, state.chart);
        });
      }

      if (els.scroll) {
        els.scroll.addEventListener('scroll', () => render());
      }
      if (els.canvas) {
        els.canvas.addEventListener('touchstart', onTouchStart, { passive: false });
        els.canvas.addEventListener('pointerdown', onPointerDown);
        els.canvas.addEventListener('pointermove', onPointerMove);
        els.canvas.addEventListener('pointerup', finishDrag);
        els.canvas.addEventListener('pointercancel', finishDrag);
      }
      if (els.root) {
        els.root.addEventListener('keydown', onKeyDown);
      }
      if (typeof root.ResizeObserver === 'function' && els.scroll) {
        const ro = new root.ResizeObserver(() => render());
        ro.observe(els.scroll);
      } else if (root.window && typeof root.window.addEventListener === 'function') {
        root.window.addEventListener('resize', () => render());
      }
    }

    function setChart(chart, setOpts) {
      const o = setOpts && typeof setOpts === 'object' ? setOpts : {};
      if (Number.isInteger(o.maxSections)) state.maxSections = o.maxSections;

      if (o.invalid && state.ownEdit) {
        // The form holds exactly this chart, so it can still be moved back or undone here.
        state.formInvalid = false;
        setNotice('warn', 'This chart cannot be applied like this. The reason is listed below. Move it back or press Undo.');
        updateControls();
        return;
      }

      if (o.invalid) {
        state.formInvalid = true;
        if (state.chart) {
          setNotice('warn', 'Form has errors - showing last valid chart. Fix the form to resume timeline edits.');
        } else {
          setNotice('warn', 'Form has errors.');
        }
        updateControls();
        render();
        return;
      }

      state.formInvalid = false;
      if (!chart) {
        clear();
        return;
      }
      // A change typed in the form is an undo step too; without it, Undo here would drop that change unasked.
      if (!state.ownEdit && !state.freshChart && state.chart && !Model.chartsEqual(state.chart, chart)) {
        undoStack.push(state.chart);
      }
      state.freshChart = false;
      adoptChart(chart);
      clampSelection();
      if (state.noticeKind === 'warn') setNotice('', '');
      updateReadout();
      updateControls();
      render();
    }

    function clear() {
      stopPlayback();
      undoStack.clear();
      state.chart = null;
      state.freshChart = true;
      state.formInvalid = false;
      state.selectedSection = 0;
      state.selectedBorder = 0;
      state.playheadSec = 0;
      setNotice('', '');
      updateReadout();
      updateControls();
      render();
    }

    // Another chart is about to be shown: the next setChart starts a new undo history.
    function resetUndo() {
      undoStack.clear();
      state.freshChart = true;
      updateControls();
    }

    function selectSection(index) {
      state.selectedSection = index;
      state.selectedBorder = index - 1;
      clampSelection();
      updateControls();
      render();
    }

    function getState() {
      return {
        chart: Model.cloneChart(state.chart),
        formInvalid: state.formInvalid,
        selectedSection: state.selectedSection,
        selectedBorder: state.selectedBorder,
        playheadSec: state.playheadSec,
        playing: state.playing,
        maxSections: state.maxSections,
        canUndo: undoStack.canUndo(),
        canRedo: undoStack.canRedo()
      };
    }

    wireEvents();
    updateReadout();
    updateControls();
    render();

    return {
      setChart,
      clear,
      resetUndo,
      stop: stopPlayback,
      seekTo,
      togglePlay,
      undo: doUndo,
      redo: doRedo,
      loadAudioFile,
      selectSection,
      showNotice: setNotice,
      getState,
      render
    };
  }

  return { create };
});
