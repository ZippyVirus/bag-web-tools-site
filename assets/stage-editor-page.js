/* Stage Editor page DOM wiring for BAG2_Stage_Editor.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageEditorPage = api;
})(globalThis, function (root) {
  'use strict';

  const $ = id => (root.document ? root.document.getElementById(id) : null);

  const STAGE_NAMES = Object.freeze([
    'Heat',
    'Strike',
    'Comet',
    'Tsutomu',
    'Kelly',
    'Shorty',
    'Pander',
    'Kitty-N',
    'Hiro',
    'Bi-O',
    'Capoeira',
    'Robo-Z Gold',
    'Credits scene'
  ]);

  const MIN_BPM = root.BAG2StageTempo && Number.isFinite(root.BAG2StageTempo.MIN_BPM) ? root.BAG2StageTempo.MIN_BPM : 20;
  const MAX_BPM = root.BAG2StageTempo && Number.isFinite(root.BAG2StageTempo.MAX_BPM) ? root.BAG2StageTempo.MAX_BPM : 300;
  const DEFAULT_BPM = root.BAG2StageTempo && Number.isFinite(root.BAG2StageTempo.DEFAULT_BPM) ? root.BAG2StageTempo.DEFAULT_BPM : 120;
  const MAX_BEAT = root.BAG2StageTempo && Number.isFinite(root.BAG2StageTempo.MAX_BEAT) ? root.BAG2StageTempo.MAX_BEAT : 432;
  const MAX_TEMPO_ROWS = (root.BAG2StageTempo && Number.isFinite(root.BAG2StageTempo.MAX_CHANGES) ? root.BAG2StageTempo.MAX_CHANGES : 32) - 1;
  const FIXED_TEMPO_READOUT = 'This shot runs at a fixed speed and does not follow the tempo.';
  const SCORE_LEAN_MAX = 0x1000;
  const ROLL_FULL_TURN = 4096;
  const EXTRA_KIND_BASE = root.BAG2StageSlots && Number.isInteger(root.BAG2StageSlots.EXTRA_KIND_BASE)
    ? root.BAG2StageSlots.EXTRA_KIND_BASE
    : 1000;
  const EXTRA_STAGE_SCALE = 1536 / 4096;    // when the build does not say (LocalCatalog's stage.size)
  const EXTRA_EVENTS_REASON = 'The event times of this stage could not be found on this disc.';
  const EXTRA_STAGE_NOTICE = "Added by Community Edition. Changes replace this stage's camera shots and event times on your disc.";
  const EXTRA_FIRST_GAME_NOTICE = " During dances the first game's camera code chooses the shots.";
  const FIRST_GAME_SHOT_COUNT = 28;
  const NOTE_STAGE_SHOWN = 'The real stage from your disc, standing still. A grid shows where this preview has nothing to draw. Things the game moves, hides or adds during a match look different.';
  const NOTE_FLOOR_MISSING = 'This version of the stage is not known, so its dance floor is missing here.';
  const NOTE_STAGE_UNAVAILABLE = 'The real stage cannot be shown here, so you see a floor grid.';
  const NOTE_STAGE_OFF = 'Only the floor grid, axis marks, and dancer figures are drawn here, not the real stage.';

  const state = {
    openSeq: 0,
    wired: false,
    listeners: [],
    sharedId: null,
    stopFollow: null,
    gamesBar: null,
    savedBar: null,
    applyingSaved: false,
    fileName: '',
    exeBytes: null,
    stages: [],
    currentKind: null,
    selectedShot: 0,
    selectedKey: 0,
    selectedPart: 'eye',
    stageSelections: new Map(),
    p1X: -500,
    p1Z: 0,
    p2X: 500,
    p2Z: 0,
    showForPlayer: 1,
    bpm: DEFAULT_BPM,
    shotStartBeat: 1,
    tempoChanges: [],
    playT: 0,
    scoreLean: 0,
    playing: false,
    rafId: null,
    lastFrameTime: null,
    topTransform: null,
    topHits: [],
    drag: null,
    sliderDragging: false,
    eventRulers: [],
    eventDrag: null,
    sending: false,
    showStageModel: true,
    stageMeshes: new Map(),
    glCanvas: null,
    stageRenderer: null,
    glUnavailable: false,
    uploadedStageKind: null
  };

  function addListener(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    state.listeners.push({ target, type, fn, opts });
  }

  function removeAllListeners() {
    for (let i = 0; i < state.listeners.length; i++) {
      const item = state.listeners[i];
      if (item.target && typeof item.target.removeEventListener === 'function') {
        item.target.removeEventListener(item.type, item.fn, item.opts);
      }
    }
    state.listeners = [];
  }

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) {
      el.children[el.children.length - 1].remove();
    }
    el.textContent = '';
  }

  function setStatusBox(id, kind, text) {
    const box = $(id);
    if (!box) return;
    clearEl(box);
    if (box.dataset) box.dataset.kind = kind || '';
    if (text) {
      const p = root.document.createElement('p');
      p.textContent = String(text);
      box.appendChild(p);
      box.hidden = false;
    } else if (id === 'editError' || id === 'eventsMessage') {
      box.hidden = true;
    }
  }

  function setText(id, text) {
    const el = $(id);
    if (!el) return;
    el.textContent = text === undefined || text === null ? '' : String(text);
  }

  function sameBytes(a, b) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function isJapaneseExeName(name) {
    return /^(SLPS|SLPM)_/i.test(String(name || '').trim());
  }

  function isUsaExeName(name) {
    return /^SLUS_011\.59$/i.test(String(name || '').trim());
  }

  function extraStageName(rawName, row) {
    const trimmed = String(rawName || '').replace(/'s stage(?=\s*(?:$|[(\[]))/i, '').trim();
    return trimmed || ('Stage ' + row);
  }

  function hashBytes(bytes) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    if (bytes instanceof Uint8Array) {
      h1 = Math.imul(h1 ^ bytes.length, 2654435761);
      h2 = Math.imul(h2 ^ bytes.length, 1597334677);
      for (let j = 0; j < bytes.length; j++) {
        const b = bytes[j];
        h1 = Math.imul(h1 ^ b, 2654435761);
        h2 = Math.imul(h2 ^ b, 1597334677);
      }
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'row:' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function hashStageRows(stageList) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < stageList.length; i++) {
      const st = stageList[i];
      const tag = st.kind * 10007 + (st.row || 0);
      h1 = Math.imul(h1 ^ tag, 2654435761);
      h2 = Math.imul(h2 ^ tag, 1597334677);
      const bytes = st.rawRowBytes;
      if (bytes instanceof Uint8Array) {
        h1 = Math.imul(h1 ^ bytes.length, 2654435761);
        h2 = Math.imul(h2 ^ bytes.length, 1597334677);
        for (let j = 0; j < bytes.length; j++) {
          const b = bytes[j];
          h1 = Math.imul(h1 ^ b, 2654435761);
          h2 = Math.imul(h2 ^ b, 1597334677);
        }
      }
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'stages:' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function currentStage() {
    if (state.currentKind === null) return null;
    for (let i = 0; i < state.stages.length; i++) {
      if (state.stages[i].kind === state.currentKind) return state.stages[i];
    }
    return null;
  }

  function currentModel() {
    const st = currentStage();
    return st && st.model ? st.model : null;
  }

  function hasStageWork() {
    for (let i = 0; i < state.stages.length; i++) {
      if (state.stages[i].model && state.stages[i].model.changed()) return true;
    }
    return false;
  }

  function touchSavedWork() {
    // Putting saved work back is no new edit; saving it again would also replace the "are back" message.
    if (state.savedBar && state.stages.length > 0 && !state.applyingSaved) {
      state.savedBar.touch();
    }
  }

  function snapshotSavedWork() {
    const stages = {};
    const extra = {};
    let hasExtra = false;
    for (let i = 0; i < state.stages.length; i++) {
      const st = state.stages[i];
      if (st.model && st.model.changed()) {
        if (st.extra) {
          extra[String(st.row)] = {
            sig: hashBytes(st.rawRowBytes),
            work: st.model.toJSON()
          };
          hasExtra = true;
        } else {
          stages[String(st.kind)] = st.model.toJSON();
        }
      }
    }
    const out = { version: 1, stages };
    if (hasExtra) out.extra = extra;
    if (!isDefaultTempo()) {
      out.tempo = {
        bpm: state.bpm,
        start: state.shotStartBeat,
        changes: state.tempoChanges.map(c => ({ beat: c.beat, bpm: c.bpm }))
      };
    }
    return out;
  }

  function applySavedWork(data) {
    if (!data || typeof data !== 'object' || data.version !== 1) return false;
    const stagesMap = data.stages && typeof data.stages === 'object' && !Array.isArray(data.stages)
      ? data.stages
      : null;
    const extraMap = data.extra && typeof data.extra === 'object' && !Array.isArray(data.extra)
      ? data.extra
      : null;
    if (!stagesMap && !extraMap) return false;

    const stageEntries = stagesMap ? Object.entries(stagesMap) : [];
    const extraEntries = extraMap ? Object.entries(extraMap) : [];
    if (!stageEntries.length && !extraEntries.length) return false;

    let applied = 0;
    state.applyingSaved = true;
    try {
      for (let i = 0; i < state.stages.length; i++) {
        const st = state.stages[i];
        if (!st.model) continue;
        if (st.extra) {
          const entry = extraMap ? extraMap[String(st.row)] : null;
          if (entry && typeof entry === 'object' && entry.sig === hashBytes(st.rawRowBytes) && entry.work) {
            try {
              st.model.applyJSON(typeof entry.work === 'string' ? entry.work : JSON.stringify(entry.work));
              applied++;
            } catch (_) {
              // Skip unusable stage entry without breaking other stages.
            }
          } else if (st.model.changed()) {
            st.model.restoreAll();
          }
        } else {
          const saved = stagesMap ? stagesMap[String(st.kind)] : null;
          if (saved) {
            try {
              st.model.applyJSON(typeof saved === 'string' ? saved : JSON.stringify(saved));
              applied++;
            } catch (_) {
              // Skip unusable stage entry without breaking other stages.
            }
          } else if (st.model.changed()) {
            st.model.restoreAll();
          }
        }
      }
    } finally {
      state.applyingSaved = false;
    }
    if (applied === 0) return false;
    if (data.tempo !== undefined) {
      applySavedTempo(data.tempo);
    }
    renderAll();
    return true;
  }

  function resetAllStagesToOriginal() {
    for (let i = 0; i < state.stages.length; i++) {
      const st = state.stages[i];
      if (st.model && st.model.changed()) {
        st.model.restoreAll();
      }
    }
    renderAll();
  }

  function shotAbout(kind, shotIndex, shotCount, keyCount) {
    if (root.BAG2StageSlots && typeof root.BAG2StageSlots.about === 'function') {
      return root.BAG2StageSlots.about(kind, shotIndex, shotCount, keyCount);
    }
    return { group: 'Other', use: '', follows: false, duration: null };
  }

  function shotScale(kind, shotIndex) {
    if (root.BAG2StageSlots && typeof root.BAG2StageSlots.scale === 'function') {
      return root.BAG2StageSlots.scale(state.exeBytes, kind, shotIndex);
    }
    return 256;
  }

  function placeOptionsFor(kind, shotIndex, shotCount, keyCount) {
    const info = shotAbout(kind, shotIndex, shotCount, keyCount);
    const scale = shotScale(kind, shotIndex);
    if (info.follows === true || info.follows === 'target') {
      const isP2 = state.showForPlayer === 2;
      const dancer = isP2 ? [state.p2X, 0, state.p2Z] : [state.p1X, 0, state.p1Z];
      const opts = { scale, dancer, mirror: isP2 };
      if (info.follows === 'target') opts.follow = 'target';
      return opts;
    }
    return { scale, dancer: null, mirror: false };
  }

  function previewDancers() {
    return [
      { label: 'P1', pos: [state.p1X, 0, state.p1Z], color: '#f59e0b' },
      { label: 'P2', pos: [state.p2X, 0, state.p2Z], color: '#38bdf8' }
    ];
  }

  function effectivePlayT(model, shotIndex, info) {
    const path = model.shot(shotIndex);
    if (info.duration && info.duration.type === 'score') {
      return root.BAG2StageView.scorePosition(path.keys.length, state.scoreLean);
    }
    return state.playT;
  }

  function parseNumberInput(raw) {
    const s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s) return NaN;
    return Number(s);
  }

  function isValidBpm(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= MIN_BPM && v <= MAX_BPM;
  }

  function isValidStartBeat(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= MAX_BEAT;
  }

  function isValidChangeBeat(v) {
    return typeof v === 'number' && Number.isFinite(v) && v > 1 && v <= MAX_BEAT;
  }

  function isDefaultTempo() {
    return state.bpm === DEFAULT_BPM && state.shotStartBeat === 1 && state.tempoChanges.length === 0;
  }

  function tempoMap() {
    const list = [{ beat: 1, bpm: state.bpm }];
    for (let i = 0; i < state.tempoChanges.length; i++) {
      list.push(state.tempoChanges[i]);
    }
    if (root.BAG2StageTempo && typeof root.BAG2StageTempo.normalize === 'function') {
      return root.BAG2StageTempo.normalize(list, DEFAULT_BPM);
    }
    return [{ beat: 1, bpm: isValidBpm(state.bpm) ? state.bpm : DEFAULT_BPM }];
  }

  function formatTempoNum(v) {
    return String(Number(v.toFixed(2)));
  }

  function maybeTouchSavedWork() {
    if (hasStageWork()) touchSavedWork();
  }

  function applySavedTempo(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (!isValidBpm(raw.bpm) || !isValidStartBeat(raw.start)) return false;
    if (raw.changes !== undefined && !Array.isArray(raw.changes)) return false;
    const list = [{ beat: 1, bpm: raw.bpm }];
    const changes = raw.changes || [];
    for (let i = 0; i < changes.length; i++) {
      list.push(changes[i]);
    }
    const map = root.BAG2StageTempo && typeof root.BAG2StageTempo.normalize === 'function'
      ? root.BAG2StageTempo.normalize(list, raw.bpm)
      : [{ beat: 1, bpm: raw.bpm }];
    state.bpm = map[0].bpm;
    state.shotStartBeat = raw.start;
    state.tempoChanges = map.slice(1).map(e => ({ beat: e.beat, bpm: e.bpm }));
    return true;
  }

  function renderTempoChanges() {
    const box = $('tempoChanges');
    const addBtn = $('addTempoChange');
    if (addBtn) addBtn.disabled = state.tempoChanges.length >= MAX_TEMPO_ROWS;
    if (!box) return;
    clearEl(box);
    for (let i = 0; i < state.tempoChanges.length; i++) {
      const entry = state.tempoChanges[i];
      const rowNum = i + 1;
      const row = root.document.createElement('div');
      row.className = 'tempo-row';

      const beatId = 'tempoBeat' + rowNum;
      const beatLabel = root.document.createElement('label');
      beatLabel.setAttribute('for', beatId);
      beatLabel.textContent = 'From beat';
      const beatInput = root.document.createElement('input');
      beatInput.id = beatId;
      beatInput.className = 'tempo-beat';
      beatInput.type = 'number';
      beatInput.min = '1';
      beatInput.max = String(MAX_BEAT);
      beatInput.step = 'any';
      beatInput.value = String(entry.beat);
      beatInput.setAttribute('aria-label', 'Tempo change ' + rowNum + ' from beat');
      beatInput.addEventListener('input', () => {
        const v = parseNumberInput(beatInput.value);
        if (isValidChangeBeat(v)) {
          entry.beat = v;
          updatePlaybackReadout();
        }
      });
      beatInput.addEventListener('change', () => {
        const v = parseNumberInput(beatInput.value);
        if (isValidChangeBeat(v)) {
          entry.beat = v;
          // Rebuild only when the order changes: a rebuild takes the keyboard focus off the row.
          const before = state.tempoChanges.slice();
          state.tempoChanges.sort((a, b) => a.beat - b.beat);
          if (state.tempoChanges.some((c, k) => c !== before[k])) renderTempoChanges();
          updatePlaybackReadout();
          maybeTouchSavedWork();
        } else {
          beatInput.value = String(entry.beat);
          updatePlaybackReadout();
        }
      });

      const bpmId = 'tempoBpm' + rowNum;
      const bpmLabel = root.document.createElement('label');
      bpmLabel.setAttribute('for', bpmId);
      bpmLabel.textContent = 'BPM';
      const bpmInput = root.document.createElement('input');
      bpmInput.id = bpmId;
      bpmInput.className = 'tempo-bpm';
      bpmInput.type = 'number';
      bpmInput.min = String(MIN_BPM);
      bpmInput.max = String(MAX_BPM);
      bpmInput.step = 'any';
      bpmInput.value = String(entry.bpm);
      bpmInput.setAttribute('aria-label', 'Tempo change ' + rowNum + ' BPM');
      bpmInput.addEventListener('input', () => {
        const v = parseNumberInput(bpmInput.value);
        if (isValidBpm(v)) {
          entry.bpm = v;
          updatePlaybackReadout();
        }
      });
      bpmInput.addEventListener('change', () => {
        const v = parseNumberInput(bpmInput.value);
        if (isValidBpm(v)) {
          entry.bpm = v;
          updatePlaybackReadout();
          maybeTouchSavedWork();
        } else {
          bpmInput.value = String(entry.bpm);
          updatePlaybackReadout();
        }
      });

      const removeBtn = root.document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'tempo-remove';
      removeBtn.textContent = 'Remove';
      removeBtn.setAttribute('aria-label', 'Remove tempo change ' + rowNum);
      removeBtn.addEventListener('click', () => {
        const idx = state.tempoChanges.indexOf(entry);
        if (idx >= 0) {
          state.tempoChanges.splice(idx, 1);
          renderTempoChanges();
          updatePlaybackReadout();
          maybeTouchSavedWork();
        }
      });

      row.appendChild(beatLabel);
      row.appendChild(beatInput);
      row.appendChild(bpmLabel);
      row.appendChild(bpmInput);
      row.appendChild(removeBtn);
      box.appendChild(row);
    }
  }

  function syncTempoControls() {
    const bpmEl = $('bpmInput');
    if (bpmEl) bpmEl.value = String(state.bpm);
    const startEl = $('shotStartBeat');
    if (startEl) startEl.value = String(state.shotStartBeat);
    renderTempoChanges();
  }

  function playbackTicksFor(info, keyCount) {
    if (info.duration && info.duration.type === 'beats') {
      const beats = info.duration.beats;
      if (typeof beats === 'number' && Number.isFinite(beats) && beats > 0) {
        const map = tempoMap();
        const start = state.shotStartBeat;
        const sec = root.BAG2StageTempo && typeof root.BAG2StageTempo.secondsBetween === 'function'
          ? root.BAG2StageTempo.secondsBetween(map, start, start + beats)
          : (beats * 60) / (isValidBpm(state.bpm) ? state.bpm : DEFAULT_BPM);
        return { ticks: 60 * sec, fallback: false };
      }
    }
    const bpm = Number.isFinite(state.bpm) && state.bpm > 0 ? state.bpm : DEFAULT_BPM;
    const beatTicks = 3600 / bpm;
    const ticks = root.BAG2StageView.playback(info.duration, keyCount, { beatTicks });
    if (ticks !== null) {
      return { ticks, fallback: false };
    }
    if (info.duration && info.duration.type === 'score') {
      return { ticks: null, fallback: false };
    }
    return { ticks: Math.max(1, keyCount) * 4, fallback: true };
  }

  function stopPlayback() {
    state.playing = false;
    state.lastFrameTime = null;
    if (state.rafId !== null && typeof root.cancelAnimationFrame === 'function') {
      root.cancelAnimationFrame(state.rafId);
    }
    state.rafId = null;
    const playBtn = $('playBtn');
    if (playBtn) playBtn.textContent = 'Play';
  }

  function onAnimationFrame(now) {
    state.rafId = null;
    if (!state.playing) return;
    const model = currentModel();
    const st = currentStage();
    if (!model || !st) {
      stopPlayback();
      return;
    }
    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    const pb = playbackTicksFor(info, path.keys.length);
    if (pb.ticks === null || pb.ticks <= 0) {
      stopPlayback();
      return;
    }
    if (state.lastFrameTime === null) {
      state.lastFrameTime = now;
    } else {
      const dtMs = Math.max(0, now - state.lastFrameTime);
      state.lastFrameTime = now;
      if (
        info.duration &&
        info.duration.type === 'beats' &&
        typeof info.duration.beats === 'number' &&
        Number.isFinite(info.duration.beats) &&
        info.duration.beats > 0 &&
        root.BAG2StageTempo &&
        typeof root.BAG2StageTempo.advance === 'function'
      ) {
        const beats = info.duration.beats;
        const start = state.shotStartBeat;
        const map = tempoMap();
        const position = start + state.playT * beats;
        const next = root.BAG2StageTempo.advance(map, position, dtMs / 1000);
        state.playT = ((next - start) / beats) % 1;
        if (state.playT < 0) state.playT += 1;
      } else {
        const durationMs = (pb.ticks / 60) * 1000;
        if (durationMs > 0) {
          state.playT = (state.playT + dtMs / durationMs) % 1;
        }
      }
    }
    updatePlaybackReadout();
    drawCanvases();
    if (state.playing && typeof root.requestAnimationFrame === 'function') {
      state.rafId = root.requestAnimationFrame(onAnimationFrame);
    }
  }

  function togglePlayback() {
    if (state.playing) {
      stopPlayback();
      return;
    }
    const model = currentModel();
    const st = currentStage();
    if (!model || !st) return;
    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    if (info.duration && info.duration.type === 'score') return;
    state.playing = true;
    state.lastFrameTime = null;
    const playBtn = $('playBtn');
    if (playBtn) playBtn.textContent = 'Pause';
    if (typeof root.requestAnimationFrame === 'function') {
      state.rafId = root.requestAnimationFrame(onAnimationFrame);
    }
  }

  function sizeCanvas(canvas, fallbackW, fallbackH) {
    const dpr = root.devicePixelRatio || 1;
    const cssW = canvas.clientWidth > 0 ? canvas.clientWidth : fallbackW;
    const cssH = canvas.clientHeight > 0 ? canvas.clientHeight : fallbackH;
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (ctx && typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return { ctx, width: cssW, height: cssH };
  }

  function setCameraViewToggle(disabled, note) {
    const box = $('showStageModel');
    if (box) {
      box.disabled = Boolean(disabled);
      box.checked = Boolean(state.showStageModel);
    }
    setText('cameraViewNote', note);
  }

  function ensureStageRenderer() {
    if (state.stageRenderer || state.glUnavailable) return state.stageRenderer;
    if (!root.document || !root.BAG2StageRender || typeof root.BAG2StageRender.create !== 'function') {
      state.glUnavailable = true;
      return null;
    }
    const glCanvas = root.document.createElement('canvas');
    let renderer = null;
    try {
      renderer = root.BAG2StageRender.create(glCanvas);
    } catch (_) {
      renderer = null;
    }
    if (!renderer) {
      state.glUnavailable = true;
      return null;
    }
    state.glCanvas = glCanvas;
    state.stageRenderer = renderer;
    addListener(glCanvas, 'webglcontextlost', () => {
      state.uploadedStageKind = null;
      drawCanvases();
    });
    addListener(glCanvas, 'webglcontextrestored', () => {
      drawCanvases();
    });
    return renderer;
  }

  function getStageMesh(st) {
    if (!st || !st.available || !(st.rawRowBytes instanceof Uint8Array)) {
      return { mesh: null, failed: true };
    }
    if (state.stageMeshes.has(st.kind)) {
      return state.stageMeshes.get(st.kind);
    }
    let entry;
    try {
      if (!root.BAG2StageMesh || typeof root.BAG2StageMesh.build !== 'function') {
        throw new Error('Stage model builder is not available.');
      }
      const meta = root.BAG2StageEvents && root.BAG2StageEvents.STAGES
        ? root.BAG2StageEvents.STAGES[st.kind]
        : null;
      const cameraChild = Number.isInteger(st.cameraChild)
        ? st.cameraChild
        : (meta ? meta.cameraChild : null);
      const dfs = root.BAG2ArchiveEdit.parseDfs(st.rawRowBytes);
      const buildOpts = {
        children: dfs.children,
        cameraChild,
        kind: st.kind
      };
      if (typeof st.stageScale === 'number' && Number.isFinite(st.stageScale) && st.stageScale > 0) {
        buildOpts.stageScale = st.stageScale;
      }
      if (st.extra && root.Bag1Stage) Object.assign(buildOpts, root.Bag1Stage.readAdded(dfs.children[0]));
      const mesh = root.BAG2StageMesh.build(buildOpts);
      const floorMissing = Boolean(st.extra) && !mesh.floor && !root.BAG2StageMesh.hasGround(mesh);
      entry = { mesh, failed: false, floorMissing };
    } catch (_) {
      entry = { mesh: null, failed: true };
    }
    state.stageMeshes.set(st.kind, entry);
    return entry;
  }

  function stageViewFrames(mesh, slot) {
    if (
      !mesh ||
      !root.BAG2StageMesh ||
      typeof root.BAG2StageMesh.viewFrames !== 'function' ||
      typeof root.BAG2StageMesh.applyFrame !== 'function'
    ) {
      return { camera: null, dancers: null };
    }
    return root.BAG2StageMesh.viewFrames(mesh, slot) || { camera: null, dancers: null };
  }

  function renderStageImage(st, placedPose, pathLens, cssW, cssH, pixelW, pixelH) {
    const renderer = ensureStageRenderer();
    if (!renderer || state.glUnavailable || renderer.lost) {
      setCameraViewToggle(true, NOTE_STAGE_UNAVAILABLE);
      return null;
    }
    if (!state.showStageModel) {
      const cached = state.stageMeshes.get(st.kind);
      if (cached && cached.failed) {
        setCameraViewToggle(true, NOTE_STAGE_UNAVAILABLE);
      } else {
        setCameraViewToggle(false, NOTE_STAGE_OFF);
      }
      return null;
    }

    const entry = getStageMesh(st);
    if (!entry || entry.failed || !entry.mesh) {
      setCameraViewToggle(true, NOTE_STAGE_UNAVAILABLE);
      return null;
    }

    try {
      if (state.uploadedStageKind !== st.kind) {
        renderer.setStage(entry.mesh);
        state.uploadedStageKind = st.kind;
      }
      const defaultLens = root.BAG2StageScene && root.BAG2StageScene.DEFAULT_LENS
        ? root.BAG2StageScene.DEFAULT_LENS
        : 384;
      const rawLens = pathLens !== undefined ? pathLens : placedPose.lens;
      const lens = typeof rawLens === 'number' && Number.isFinite(rawLens) && rawLens > 0 ? rawLens : defaultLens;
      const frames = stageViewFrames(entry.mesh, state.selectedShot);
      const stagePose = frames.camera
        ? Object.assign({}, placedPose, {
            eye: root.BAG2StageMesh.applyFrame(frames.camera, placedPose.eye),
            target: root.BAG2StageMesh.applyFrame(frames.camera, placedPose.target)
          })
        : placedPose;
      const drew = renderer.draw({
        pose: stagePose,
        h: lens * (cssH / 240),
        width: cssW,
        height: cssH,
        pixelWidth: pixelW,
        pixelHeight: pixelH
      });
      if (drew) {
        setCameraViewToggle(false, entry.floorMissing ? `${NOTE_STAGE_SHOWN} ${NOTE_FLOOR_MISSING}` : NOTE_STAGE_SHOWN);
        return state.glCanvas;
      }
    } catch (_) {
      // Never let stage rendering errors break the editor.
    }

    setCameraViewToggle(true, NOTE_STAGE_UNAVAILABLE);
    return null;
  }

  function drawCanvases() {
    const camCanvas = $('cameraCanvas');
    const topCanvas = $('topCanvas');
    const model = currentModel();
    const st = currentStage();

    if (!model || !st || !root.BAG2StageScene || !root.BAG2StageView) {
      const renderer = ensureStageRenderer();
      if (!renderer || state.glUnavailable || renderer.lost) {
        setCameraViewToggle(true, NOTE_STAGE_UNAVAILABLE);
      } else {
        setCameraViewToggle(false, NOTE_STAGE_OFF);
      }
      if (camCanvas) {
        const c = sizeCanvas(camCanvas, 320, 240);
        if (c.ctx) root.BAG2StageScene.drawCameraView(c.ctx, { width: c.width, height: c.height, pose: null });
      }
      if (topCanvas) {
        const t = sizeCanvas(topCanvas, 320, 240);
        if (t.ctx) root.BAG2StageScene.drawTopView(t.ctx, { width: t.width, height: t.height, placedKeys: [] });
      }
      state.topTransform = null;
      state.topHits = [];
      return;
    }

    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    const placeOpts = placeOptionsFor(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    const tVal = effectivePlayT(model, state.selectedShot, info);
    const rawPose = model.sample(state.selectedShot, tVal);
    const placedPose = root.BAG2StageView.place(rawPose, placeOpts);
    let dancers = previewDancers();

    const fixedTarget = (path.format & 1) === 0;
    const placedKeys = path.keys.map(k => {
      const rawKey = {
        eye: k.eye,
        target: fixedTarget ? path.target : k.target,
        roll: k.roll === null ? 0 : k.roll,
        lens: path.lens
      };
      return root.BAG2StageView.place(rawKey, placeOpts);
    });

    let stageImage = null;
    let camSize = null;
    if (camCanvas) {
      camSize = sizeCanvas(camCanvas, 320, 240);
      stageImage = renderStageImage(st, placedPose, path.lens, camSize.width, camSize.height, camCanvas.width, camCanvas.height);
    }

    if (stageImage) {
      const entry = state.stageMeshes.get(st.kind);
      const frames = stageViewFrames(entry && entry.mesh, state.selectedShot);
      if (frames.dancers) {
        dancers = dancers.map(d => Object.assign({}, d, {
          pos: root.BAG2StageMesh.applyFrame(frames.dancers, d.pos)
        }));
      }
    }

    if (camSize && camSize.ctx) {
      root.BAG2StageScene.drawCameraView(camSize.ctx, {
        width: camSize.width,
        height: camSize.height,
        pose: placedPose,
        lens: path.lens,
        dancers,
        stageImage
      });
    }

    if (topCanvas) {
      const t = sizeCanvas(topCanvas, 320, 240);
      if (t.ctx) {
        const res = root.BAG2StageScene.drawTopView(t.ctx, {
          width: t.width,
          height: t.height,
          placedKeys,
          fixedTarget,
          currentPose: placedPose,
          lens: path.lens,
          selectedKey: state.selectedKey,
          selectedPart: state.selectedPart,
          dancers,
          transform: state.drag ? state.drag.tv : null
        });
        state.topTransform = res.tv;
        state.topHits = res.hits;
      }
    }
  }

  function updatePlaybackReadout() {
    const model = currentModel();
    const st = currentStage();
    const playBtn = $('playBtn');
    const scrubBar = $('scrubBar');
    const scrubEnds = $('scrubEnds');

    if (!model || !st) {
      if (playBtn) { playBtn.disabled = true; playBtn.textContent = 'Play'; }
      if (scrubBar) { scrubBar.disabled = true; scrubBar.value = '0'; }
      if (scrubEnds) scrubEnds.hidden = true;
      setText('scrubLabel', 'Position');
      setText('keyReadout', 'Point -');
      setText('playbackNote', '');
      setText('tempoReadout', '');
      return;
    }

    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    const isScore = Boolean(info.duration && info.duration.type === 'score');

    if (isScore) {
      stopPlayback();
      if (playBtn) { playBtn.disabled = true; playBtn.hidden = true; }
      if (scrubBar) {
        scrubBar.disabled = false;
        scrubBar.min = String(-SCORE_LEAN_MAX);
        scrubBar.max = String(SCORE_LEAN_MAX);
        scrubBar.value = String(state.scoreLean);
      }
      if (scrubEnds) scrubEnds.hidden = false;
      setText('scrubLabel', 'Who is winning');
      setText('playbackNote', '');
      setText('tempoReadout', '');
    } else {
      if (playBtn) { playBtn.disabled = path.keys.length < 2; playBtn.hidden = false; }
      if (scrubBar) {
        scrubBar.disabled = path.keys.length < 1;
        scrubBar.min = '0';
        scrubBar.max = '1000';
        scrubBar.value = String(Math.round(state.playT * 1000));
      }
      if (scrubEnds) scrubEnds.hidden = true;
      setText('scrubLabel', 'Position');
      const pb = playbackTicksFor(info, path.keys.length);
      setText(
        'playbackNote',
        pb.fallback ? 'The game sets the length of this shot. The speed here is only a guess.' : ''
      );
      if (
        info.duration &&
        info.duration.type === 'beats' &&
        typeof info.duration.beats === 'number' &&
        Number.isFinite(info.duration.beats) &&
        info.duration.beats > 0
      ) {
        const beatPos = state.shotStartBeat + state.playT * info.duration.beats;
        const bpmNow = root.BAG2StageTempo && typeof root.BAG2StageTempo.bpmAt === 'function'
          ? root.BAG2StageTempo.bpmAt(tempoMap(), beatPos)
          : state.bpm;
        setText('tempoReadout', 'Beat ' + formatTempoNum(beatPos) + ', ' + formatTempoNum(bpmNow) + ' BPM');
      } else {
        setText('tempoReadout', FIXED_TEMPO_READOUT);
      }
    }

    const tVal = effectivePlayT(model, state.selectedShot, info);
    const keyNum = path.keys.length > 1 ? Math.round(tVal * (path.keys.length - 1)) + 1 : 1;
    setText('keyReadout', 'Point ' + keyNum + ' of ' + path.keys.length);
  }

  function renderStageSelect() {
    const sel = $('stageSelect');
    if (!sel) return;
    clearEl(sel);
    if (!state.stages.length) {
      sel.disabled = true;
      return;
    }
    const makeOption = st => {
      const opt = root.document.createElement('option');
      opt.value = String(st.kind);
      const changedMark = st.model && st.model.changed() ? ' *' : '';
      if (st.available) {
        opt.textContent = st.name + changedMark;
      } else {
        opt.textContent = st.name + ' (not available)';
      }
      return opt;
    };
    const hasExtra = state.stages.some(st => st.extra);
    if (hasExtra) {
      const builtInGroup = root.document.createElement('optgroup');
      builtInGroup.label = 'Built-in stages';
      const extraGroup = root.document.createElement('optgroup');
      extraGroup.label = 'Community Edition stages';
      for (let i = 0; i < state.stages.length; i++) {
        const st = state.stages[i];
        (st.extra ? extraGroup : builtInGroup).appendChild(makeOption(st));
      }
      sel.appendChild(builtInGroup);
      sel.appendChild(extraGroup);
    } else {
      for (let i = 0; i < state.stages.length; i++) {
        sel.appendChild(makeOption(state.stages[i]));
      }
    }
    sel.disabled = false;
    if (state.currentKind !== null) {
      sel.value = String(state.currentKind);
    }
  }

  function renderStageNotice() {
    const st = currentStage();
    if (!st) {
      setText('stageNotice', '');
      return;
    }
    if (!st.available) {
      setText('stageNotice', st.name + ' is not available: ' + st.reason);
      return;
    }
    if (st.extra) {
      setText('stageNotice', (st.model.events ? EXTRA_STAGE_NOTICE : EXTRA_STAGE_NOTICE.replace(' and event times', ''))
        + (st.model.shotCount === FIRST_GAME_SHOT_COUNT ? EXTRA_FIRST_GAME_NOTICE : ''));
      return;
    }
    if (st.kind === 6 && st.panderCopiesDiffer) {
      setText('stageNotice', "This stage's three versions differ, so edits apply only to the first version.");
      return;
    }
    setText('stageNotice', '');
  }

  function renderShotGroups() {
    const container = $('shotGroups');
    if (!container) return;
    clearEl(container);
    const model = currentModel();
    const st = currentStage();
    if (!model || !st) {
      setText('shotAbout', st && !st.available ? st.name + ' is not available.' : 'Open a game disc (.bin) to browse camera shots.');
      return;
    }

    const groups = model.groups();
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g];
      const title = root.document.createElement('div');
      title.className = 'shot-group-title';
      title.textContent = grp.name;
      container.appendChild(title);

      const list = root.document.createElement('div');
      list.className = 'shot-group-list';
      for (let i = 0; i < grp.shots.length; i++) {
        const s = grp.shots[i];
        const btn = root.document.createElement('button');
        btn.type = 'button';
        btn.className = 'shot-btn';
        const isSel = s.index === state.selectedShot;
        btn.dataset.shotIndex = String(s.index);
        btn.dataset.selected = isSel ? 'true' : 'false';
        btn.dataset.edited = s.edited ? 'true' : 'false';
        btn.dataset.problem = s.problems.length > 0 ? 'true' : 'false';
        btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');

        const nameSpan = root.document.createElement('span');
        nameSpan.textContent = s.name;
        btn.appendChild(nameSpan);

        if (s.edited) {
          const badge = root.document.createElement('span');
          badge.className = 'shot-badge shot-badge-edited';
          badge.textContent = 'Edited';
          btn.appendChild(badge);
        }
        if (s.problems.length > 0) {
          const badge = root.document.createElement('span');
          badge.className = 'shot-badge shot-badge-problem';
          badge.textContent = 'Problem';
          btn.appendChild(badge);
        }

        const idx = s.index;
        btn.addEventListener('click', () => selectShot(idx));
        list.appendChild(btn);
      }
      container.appendChild(list);
    }

    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    setText('shotAbout', info.use || '');
    for (const grp of groups) {
      const shown = grp.shots.find(s => s.index === state.selectedShot);
      if (shown) setText('shotTitle', shown.name);
    }
  }

  function renderCopyShotSelect() {
    const sel = $('copyShotSelect');
    const btn = $('copyShotBtn');
    const model = currentModel();
    if (!sel) return;
    clearEl(sel);
    if (!model) {
      sel.disabled = true;
      if (btn) btn.disabled = true;
      return;
    }
    const groups = model.groups();
    let count = 0;
    for (let g = 0; g < groups.length; g++) {
      for (let i = 0; i < groups[g].shots.length; i++) {
        const s = groups[g].shots[i];
        if (s.index === state.selectedShot) continue;
        const opt = root.document.createElement('option');
        opt.value = String(s.index);
        opt.textContent = s.name;
        sel.appendChild(opt);
        count++;
      }
    }
    sel.disabled = count === 0;
    if (btn) btn.disabled = count === 0;
  }

  function rollToDegrees(roll) {
    const deg = (roll * 360) / ROLL_FULL_TURN;
    return Number(deg.toFixed(2));
  }

  function degreesToRoll(deg) {
    return Math.round((deg * ROLL_FULL_TURN) / 360);
  }

  // One point takes 6 bytes for the camera, 6 more for its own look-at point and 2 more for tilt.
  function roomForPoints(free, format) {
    const perPoint = 6 + ((format & 1) !== 0 ? 6 : 0) + ((format & 2) !== 0 ? 2 : 0);
    return Math.max(0, Math.floor(free / perPoint));
  }

  function freeSpaceText(room) {
    if (room === 0) return 'No free space: remove a point before adding one';
    return 'Free space: ' + room + (room === 1 ? ' more point' : ' more points');
  }

  function isScoreShot(st, model, shotIndex) {
    const info = shotAbout(st.kind, shotIndex, model.shotCount, model.shot(shotIndex).keys.length);
    return Boolean(info.duration && info.duration.type === 'score');
  }

  // The preview and the number boxes always show the same point.
  function movePreviewToPoint() {
    const model = currentModel();
    const st = currentStage();
    if (!model || !st) return;
    const last = model.shot(state.selectedShot).keys.length - 1;
    const t = last > 0 ? Math.min(1, state.selectedKey / last) : 0;
    if (isScoreShot(st, model, state.selectedShot)) state.scoreLean = Math.round((2 * t - 1) * SCORE_LEAN_MAX);
    else state.playT = t;
  }

  function selectPointAtPreview() {
    const model = currentModel();
    const st = currentStage();
    if (!model || !st) return;
    const path = model.shot(state.selectedShot);
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    state.selectedKey = Math.round(effectivePlayT(model, state.selectedShot, info) * Math.max(0, path.keys.length - 1));
  }

  function selectPoint(index) {
    const model = currentModel();
    if (!model) return;
    const count = model.shot(state.selectedShot).keys.length;
    if (!Number.isInteger(index) || index < 0 || index >= count) return;
    stopPlayback();
    state.selectedKey = index;
    movePreviewToPoint();
    syncKeyEditorFields();
    updatePlaybackReadout();
    drawCanvases();
  }

  function pickPoint(index) {
    setStatusBox('editError', '', '');
    selectPoint(index);
  }

  // Leaving a box whose value was refused moves focus here, so do not clear editError.
  function selectPart(part) {
    if (!currentModel()) return;
    state.selectedPart = part;
    selectPoint(state.selectedKey);
  }

  function syncKeyEditorFields() {
    const model = currentModel();
    const st = currentStage();
    const ids = [
      'keySelect', 'eyeX', 'eyeY', 'eyeZ', 'targetX', 'targetY', 'targetZ',
      'rollDeg', 'shotLens', 'pointHeightSlider',
      'prevKeyBtn', 'nextKeyBtn', 'addKeyBtn', 'removeKeyBtn', 'spreadBtn', 'reverseBtn',
      'restoreShotBtn', 'restoreStageBtn', 'undoBtn', 'redoBtn'
    ];

    if (!model || !st) {
      setText('shotTitle', 'Shot');
      for (let i = 0; i < ids.length; i++) {
        const el = $(ids[i]);
        if (el) el.disabled = true;
      }
      for (const id of ['eyeX', 'eyeY', 'eyeZ', 'targetX', 'targetY', 'targetZ', 'rollDeg', 'shotLens']) {
        const el = $(id);
        if (el) el.value = '';
      }
      clearEl($('keySelect'));
      setText('cameraBytes', 'Free space: -');
      setText('pointHeightValue', '0');
      return;
    }

    const path = model.shot(state.selectedShot);
    if (state.selectedKey >= path.keys.length) {
      state.selectedKey = Math.max(0, path.keys.length - 1);
    }
    const key = path.keys[state.selectedKey];
    const fixedTarget = (path.format & 1) === 0;
    const hasRoll = (path.format & 2) !== 0;
    const targetVec = fixedTarget ? path.target : key.target;

    const keySel = $('keySelect');
    if (keySel) {
      if (keySel.children.length !== path.keys.length) {
        clearEl(keySel);
        for (let i = 0; i < path.keys.length; i++) {
          const opt = root.document.createElement('option');
          opt.value = String(i);
          opt.textContent = (i + 1) + ' of ' + path.keys.length;
          keySel.appendChild(opt);
        }
      }
      keySel.disabled = false;
      keySel.value = String(state.selectedKey);
    }

    const setVal = (id, val, disabled) => {
      const el = $(id);
      if (!el) return;
      el.disabled = Boolean(disabled);
      el.value = val === null || val === undefined ? '' : String(val);
    };

    setVal('eyeX', key.eye[0], false);
    setVal('eyeY', key.eye[1], false);
    setVal('eyeZ', key.eye[2], false);
    setVal('targetX', targetVec[0], false);
    setVal('targetY', targetVec[1], false);
    setVal('targetZ', targetVec[2], false);
    setVal('rollDeg', hasRoll ? rollToDegrees(key.roll) : '', !hasRoll);
    setText('rollNote', hasRoll ? 'Full turn is 360 degrees.' : 'This shot cannot tilt the camera.');
    setVal('shotLens', path.lens, false);

    const onTarget = state.selectedPart === 'target';
    const eyeBox = $('eyeFields');
    const targetBox = $('targetFields');
    if (eyeBox) eyeBox.dataset.active = onTarget ? 'false' : 'true';
    if (targetBox) targetBox.dataset.active = onTarget ? 'true' : 'false';
    setText('targetLegend', fixedTarget ? 'Looks at (same for the whole shot)' : 'Looks at');
    setText('pointHeightLabel', onTarget ? 'Look-at height' : 'Camera height');

    // Height slider reflects the selected point's Y
    const heightY = state.selectedPart === 'target' ? targetVec[1] : key.eye[1];
    const slider = $('pointHeightSlider');
    if (slider) {
      slider.disabled = false;
      const minY = Math.min(-4000, heightY - 500);
      const maxY = Math.max(4000, heightY + 500);
      slider.min = String(minY);
      slider.max = String(maxY);
      slider.value = String(heightY);
    }
    setText('pointHeightValue', String(heightY));

    const sz = model.size();
    const room = roomForPoints(sz.free, path.format);
    setText('cameraBytes', freeSpaceText(room));
    const bytesEl = $('cameraBytes');
    if (bytesEl) {
      bytesEl.title = sz.used + ' of ' + sz.original + ' bytes used by all shots of this stage';
    }

    const setDis = (id, dis) => { const el = $(id); if (el) el.disabled = Boolean(dis); };
    setDis('prevKeyBtn', state.selectedKey <= 0);
    setDis('nextKeyBtn', state.selectedKey >= path.keys.length - 1);
    setDis('addKeyBtn', room === 0);
    setDis('removeKeyBtn', path.keys.length <= 2);
    setDis('spreadBtn', path.keys.length < 3);
    setDis('reverseBtn', path.keys.length < 2);
    setDis('restoreShotBtn', false);
    setDis('restoreStageBtn', !model.changed());
    setDis('undoBtn', !model.canUndo());
    setDis('redoBtn', !model.canRedo());

    // Show-for switch availability
    const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
    const follows = info.follows === true || info.follows === 'target';
    const showFor = $('showForBar');
    if (showFor) showFor.hidden = !follows;
    const p1Radio = $('showForP1');
    const p2Radio = $('showForP2');
    if (p1Radio) { p1Radio.disabled = !follows; p1Radio.checked = state.showForPlayer === 1; }
    if (p2Radio) { p2Radio.disabled = !follows; p2Radio.checked = state.showForPlayer === 2; }
  }

  function renderEvents() {
    const listEl = $('eventsList');
    const msgEl = $('eventsMessage');
    if (!listEl) return;
    // Same stage as before: only the numbers can differ. Keeping the boxes keeps the keyboard focus.
    const shown = currentModel();
    if (shown && shown.events && state.eventRulers.length && state.eventRulers[0].model === shown) {
      for (const entry of state.eventRulers) {
        const ev = shown.events.byEvent[entry.eventIndex];
        const values = [...ev.cues, ...ev.effects, ev.hold];
        entry.inputs.forEach((input, i) => { input.value = String(values[i]); });
      }
      drawEventRulers();
      return;
    }
    clearEl(listEl);
    state.eventRulers = [];

    const model = currentModel();
    if (!model) {
      if (msgEl) msgEl.hidden = true;
      return;
    }

    const evData = model.events;
    if (evData === null) {
      setStatusBox('eventsMessage', 'warn', model.eventsReason || 'Stage events are not available for this stage.');
      return;
    }
    if (msgEl) msgEl.hidden = true;

    for (let e = 0; e < evData.byEvent.length; e++) {
      const ev = evData.byEvent[e];
      const card = root.document.createElement('div');
      card.className = 'event-card';

      const heading = root.document.createElement('h3');
      heading.textContent = ev.name;
      card.appendChild(heading);

      const canvas = root.document.createElement('canvas');
      canvas.className = 'event-ruler-canvas';
      canvas.width = 320;
      canvas.height = 84;
      canvas.tabIndex = 0;
      canvas.setAttribute('aria-label', ev.name + ' beat ruler. Drag cues, effect cues, or hold time.');
      card.appendChild(canvas);

      const inputsWrap = root.document.createElement('div');
      inputsWrap.className = 'event-inputs';

      const rulerEntry = { eventIndex: e, canvas, layout: null, model, inputs: [] };
      state.eventRulers.push(rulerEntry);

      const addBeatInput = (labelText, value, onCommit) => {
        const item = root.document.createElement('div');
        item.className = 'event-input-item';
        const id = 'ev_' + e + '_' + labelText.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        const label = root.document.createElement('label');
        label.setAttribute('for', id);
        label.textContent = labelText;
        const input = root.document.createElement('input');
        input.id = id;
        input.type = 'number';
        input.step = 'any';
        input.min = '0';
        input.value = String(value);
        input.addEventListener('change', () => {
          const val = Number(input.value);
          try {
            setStatusBox('editError', '', '');
            onCommit(val);
          } catch (err) {
            setStatusBox('editError', 'error', err && err.message ? err.message : String(err));
            renderEvents();
          }
        });
        item.appendChild(label);
        item.appendChild(input);
        rulerEntry.inputs.push(input);
        inputsWrap.appendChild(item);
      };

      for (let k = 0; k < ev.cues.length; k++) {
        const cueIdx = k;
        addBeatInput('Cue ' + (k + 1) + ' (beats)', ev.cues[k], val => {
          const m = currentModel();
          if (m) m.setCue(e, cueIdx, val);
        });
      }
      for (let k = 0; k < ev.effects.length; k++) {
        const effIdx = k;
        addBeatInput('Effect ' + (k + 1) + ' (beats)', ev.effects[k], val => {
          const m = currentModel();
          if (m) m.setEffectCue(e, effIdx, val);
        });
      }
      addBeatInput('Hold (beats)', ev.hold, val => {
        const m = currentModel();
        if (m) m.setHold(e, val);
      });

      wireEventRulerCanvas(rulerEntry);
      card.appendChild(inputsWrap);
      listEl.appendChild(card);
    }

    drawEventRulers();
  }

  function drawEventRulers() {
    const model = currentModel();
    if (!model || !model.events || !root.BAG2StageScene) return;
    const byEvent = model.events.byEvent;
    for (let i = 0; i < state.eventRulers.length && i < byEvent.length; i++) {
      const entry = state.eventRulers[i];
      const sized = sizeCanvas(entry.canvas, 320, 84);
      if (sized.ctx) {
        entry.layout = root.BAG2StageScene.drawEventRuler(sized.ctx, {
          width: sized.width,
          height: sized.height,
          event: byEvent[i]
        });
      }
    }
  }

  function pointerCoords(canvas, ev) {
    if (typeof canvas.getBoundingClientRect === 'function') {
      const rect = canvas.getBoundingClientRect();
      if (rect && typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }
    }
    return {
      x: typeof ev.offsetX === 'number' ? ev.offsetX : (typeof ev.clientX === 'number' ? ev.clientX : 0),
      y: typeof ev.offsetY === 'number' ? ev.offsetY : (typeof ev.clientY === 'number' ? ev.clientY : 0)
    };
  }

  function wireEventRulerCanvas(entry) {
    const canvas = entry.canvas;
    const evIdx = entry.eventIndex;

    canvas.addEventListener('pointerdown', ev => {
      const model = currentModel();
      if (!model || !entry.layout || !root.BAG2StageScene) return;
      const pt = pointerCoords(canvas, ev);
      const hit = root.BAG2StageScene.hitTestEventRuler(entry.layout.hits, pt.x, pt.y, 14);
      if (!hit) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      if (typeof canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
      }
      setStatusBox('editError', '', '');
      model.begin('Move event time');
      state.eventDrag = {
        pointerId: ev.pointerId,
        eventIndex: evIdx,
        hit,
        layout: entry.layout,
        canvas
      };
    });

    canvas.addEventListener('pointermove', ev => {
      if (!state.eventDrag || state.eventDrag.canvas !== canvas) return;
      if (state.eventDrag.pointerId !== undefined && ev.pointerId !== state.eventDrag.pointerId) return;
      const model = currentModel();
      if (!model) return;
      const pt = pointerCoords(canvas, ev);
      const lay = state.eventDrag.layout;
      const rawBeats = ((pt.x - lay.padLeft) / lay.usableW) * lay.maxBeats;
      const snapped = root.BAG2StageScene.snapBeatsForDrag(rawBeats);
      try {
        setStatusBox('editError', '', '');
        if (state.eventDrag.hit.kind === 'cue') {
          model.setCue(evIdx, state.eventDrag.hit.index, snapped);
        } else if (state.eventDrag.hit.kind === 'effect') {
          model.setEffectCue(evIdx, state.eventDrag.hit.index, snapped);
        } else {
          model.setHold(evIdx, snapped);
        }
      } catch (err) {
        setStatusBox('editError', 'error', err && err.message ? err.message : String(err));
      }
    });

    const finishDrag = (ev, commitDrag) => {
      if (!state.eventDrag || state.eventDrag.canvas !== canvas) return;
      if (state.eventDrag.pointerId !== undefined && ev.pointerId !== state.eventDrag.pointerId) return;
      if (typeof canvas.releasePointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
      }
      state.eventDrag = null;
      const model = currentModel();
      if (!model) return;
      try {
        if (commitDrag) model.commit();
        else model.cancel();
      } catch (_) {}
      renderEvents();
    };

    canvas.addEventListener('pointerup', ev => finishDrag(ev, true));
    canvas.addEventListener('pointercancel', ev => finishDrag(ev, false));
  }

  function renderSendSection() {
    const problemBox = $('problemBox');
    const problemList = $('problemList');
    const sendBtn = $('sendToBuilder');

    const changedStages = [];
    const allProblems = [];

    for (let i = 0; i < state.stages.length; i++) {
      const st = state.stages[i];
      if (!st.model) continue;
      if (st.model.changed()) {
        changedStages.push(st);
      }
      const probs = st.model.problems();
      for (let p = 0; p < probs.length; p++) {
        allProblems.push({ stage: st, problem: probs[p] });
      }
    }

    setText('changeCount', changedStages.length
      ? changedStages.length + (changedStages.length === 1 ? ' stage changed: ' : ' stages changed: ') + changedStages.map(st => st.name).join(', ')
      : 'No stages changed yet');

    if (problemBox && problemList) {
      clearEl(problemList);
      if (!allProblems.length) {
        problemBox.hidden = true;
      } else {
        if (problemBox.dataset) problemBox.dataset.kind = 'error';
        for (let i = 0; i < allProblems.length; i++) {
          const item = allProblems[i];
          const li = root.document.createElement('li');
          li.appendChild(root.document.createTextNode(item.stage.name + ': ' + item.problem.text));
          if (item.problem.path !== null && item.problem.path !== undefined) {
            const link = root.document.createElement('button');
            link.type = 'button';
            link.className = 'problem-link';
            link.textContent = 'Go to shot';
            const targetKind = item.stage.kind;
            const targetShot = item.problem.path;
            const targetKey = item.problem.key;
            link.addEventListener('click', () => {
              selectStage(targetKind);
              selectTab('shots');
              selectShot(targetShot);
              if (Number.isInteger(targetKey)) selectPoint(targetKey);
            });
            li.appendChild(link);
          }
          problemList.appendChild(li);
        }
        problemBox.hidden = false;
      }
    }

    if (sendBtn) {
      sendBtn.disabled = state.sending || changedStages.length === 0 || allProblems.length > 0;
    }
  }

  function selectTab(tab) {
    setStatusBox('editError', '', '');
    state.tab = tab === 'events' ? 'events' : 'shots';
    for (const [name, tabId, panelId] of [['shots', 'tabShots', 'panelShots'], ['events', 'tabEvents', 'panelEvents']]) {
      const on = state.tab === name;
      const button = $(tabId);
      const panel = $(panelId);
      if (button) {
        button.setAttribute('aria-selected', on ? 'true' : 'false');
        button.tabIndex = on ? 0 : -1;
      }
      if (panel) panel.hidden = !on;
    }
    if (state.tab === 'events') {
      stopPlayback();
      drawEventRulers(); // a hidden ruler has no size to draw at
    } else {
      drawCanvases();
    }
  }

  function renderAll() {
    const workspace = $('stageWorkspace');
    if (workspace) workspace.hidden = !state.stages.length;
    renderStageSelect();
    renderStageNotice();
    renderShotGroups();
    renderCopyShotSelect();
    syncKeyEditorFields();
    syncTempoControls();
    updatePlaybackReadout();
    drawCanvases();
    renderEvents();
    renderSendSection();
  }

  function saveCurrentStageSelection() {
    if (state.currentKind !== null) {
      state.stageSelections.set(state.currentKind, {
        shot: state.selectedShot,
        key: state.selectedKey,
        part: state.selectedPart
      });
    }
  }

  // Start on a dance shot: openings often begin far away from the floor and show an empty picture.
  function firstShotToShow() {
    const model = currentModel();
    const dance = model ? model.groups().find(g => g.name === 'Dance') : null;
    return dance && dance.shots.length ? dance.shots[0].index : 0;
  }

  function selectStage(kind) {
    stopPlayback();
    saveCurrentStageSelection();
    state.currentKind = kind;
    const saved = state.stageSelections.get(kind);
    state.selectedShot = saved ? saved.shot : firstShotToShow();
    state.selectedKey = saved ? saved.key : 0;
    state.selectedPart = saved ? saved.part : 'eye';
    state.playT = 0;
    state.scoreLean = 0;
    if (saved) movePreviewToPoint();
    else selectPointAtPreview();
    setStatusBox('editError', '', '');
    renderAll();
  }

  function selectShot(shotIndex) {
    const model = currentModel();
    if (!model || shotIndex < 0 || shotIndex >= model.shotCount) return;
    stopPlayback();
    state.selectedShot = shotIndex;
    state.selectedKey = 0;
    state.selectedPart = 'eye';
    state.playT = 0;
    state.scoreLean = 0;
    selectPointAtPreview();
    setStatusBox('editError', '', '');
    renderShotGroups();
    renderCopyShotSelect();
    syncKeyEditorFields();
    updatePlaybackReadout();
    drawCanvases();
  }

  function onModelLiveUpdate(kind) {
    if (kind !== state.currentKind) return;
    syncKeyEditorFields();
    updatePlaybackReadout();
    drawCanvases();
    drawEventRulers();
  }

  function onModelCommittedUpdate(kind) {
    if (kind === state.currentKind) {
      renderShotGroups();
      syncKeyEditorFields();
      updatePlaybackReadout();
      drawCanvases();
      renderEvents();
    }
    renderStageSelect();
    renderSendSection();
    touchSavedWork();
  }

  function applyNumberEdit(fn) {
    const model = currentModel();
    if (!model) return;
    try {
      setStatusBox('editError', '', '');
      fn(model);
    } catch (err) {
      setStatusBox('editError', 'error', err && err.message ? err.message : String(err));
      syncKeyEditorFields();
    }
  }

  function onEyeChange() {
    applyNumberEdit(model => {
      const x = Number($('eyeX').value);
      const y = Number($('eyeY').value);
      const z = Number($('eyeZ').value);
      model.setKey(state.selectedShot, state.selectedKey, { eye: [x, y, z] });
    });
  }

  function onTargetChange() {
    applyNumberEdit(model => {
      const x = Number($('targetX').value);
      const y = Number($('targetY').value);
      const z = Number($('targetZ').value);
      const path = model.shot(state.selectedShot);
      if ((path.format & 1) === 0) {
        model.setTarget(state.selectedShot, [x, y, z]);
      } else {
        model.setKey(state.selectedShot, state.selectedKey, { target: [x, y, z] });
      }
    });
  }

  function onRollChange() {
    applyNumberEdit(model => {
      const deg = Number($('rollDeg').value);
      if (!Number.isFinite(deg)) throw new Error('Roll must be a valid number.');
      model.setKey(state.selectedShot, state.selectedKey, { roll: degreesToRoll(deg) });
    });
  }

  function onLensChange() {
    applyNumberEdit(model => {
      const val = Number($('shotLens').value);
      model.setLens(state.selectedShot, val);
    });
  }

  function onHeightSliderInput() {
    const model = currentModel();
    const slider = $('pointHeightSlider');
    if (!model || !slider) return;
    const y = Math.round(Number(slider.value));
    if (!Number.isFinite(y)) return;
    if (!state.sliderDragging) {
      state.sliderDragging = true;
      model.begin('Change height');
    }
    try {
      setStatusBox('editError', '', '');
      const path = model.shot(state.selectedShot);
      const key = path.keys[state.selectedKey];
      if (state.selectedPart === 'target') {
        if ((path.format & 1) === 0) {
          model.setTarget(state.selectedShot, [path.target[0], y, path.target[2]]);
        } else {
          model.setKey(state.selectedShot, state.selectedKey, { target: [key.target[0], y, key.target[2]] });
        }
      } else {
        model.setKey(state.selectedShot, state.selectedKey, { eye: [key.eye[0], y, key.eye[2]] });
      }
    } catch (err) {
      setStatusBox('editError', 'error', err && err.message ? err.message : String(err));
    }
  }

  function onHeightSliderCommit() {
    const model = currentModel();
    if (!state.sliderDragging) return;
    state.sliderDragging = false;
    if (model) {
      try { model.commit(); } catch (_) {}
    }
  }

  function wireTopCanvasDrag() {
    const canvas = $('topCanvas');
    if (!canvas) return;

    addListener(canvas, 'pointerdown', ev => {
      const model = currentModel();
      const st = currentStage();
      if (!model || !st || !state.topTransform || !root.BAG2StageScene) return;
      const pt = pointerCoords(canvas, ev);
      const hit = root.BAG2StageScene.hitTestTopView(state.topHits, pt.x, pt.y, 14);
      if (!hit) return;

      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      if (typeof canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
      }

      const path = model.shot(state.selectedShot);
      const fixedTarget = (path.format & 1) === 0;
      state.selectedPart = hit.kind;
      if (hit.kind === 'eye' || !fixedTarget) {
        state.selectedKey = hit.key;
      }
      stopPlayback();
      movePreviewToPoint();

      const key = path.keys[state.selectedKey];
      const placeOpts = placeOptionsFor(st.kind, state.selectedShot, model.shotCount, path.keys.length);
      const rawKey = {
        eye: key.eye,
        target: fixedTarget ? path.target : key.target,
        roll: key.roll === null ? 0 : key.roll,
        lens: path.lens
      };
      const placedKey = root.BAG2StageView.place(rawKey, placeOpts);
      const startWorldY = hit.kind === 'target' ? placedKey.target[1] : placedKey.eye[1];
      const origStoredY = hit.kind === 'target' ? rawKey.target[1] : rawKey.eye[1];

      setStatusBox('editError', '', '');
      model.begin('Move point');
      state.drag = {
        pointerId: ev.pointerId,
        hit,
        tv: state.topTransform,
        startWorldY,
        origStoredY,
        fixedTarget,
        placeOpts
      };
      syncKeyEditorFields();
      updatePlaybackReadout();
      drawCanvases();
    });

    addListener(canvas, 'pointermove', ev => {
      if (!state.drag) return;
      if (state.drag.pointerId !== undefined && ev.pointerId !== state.drag.pointerId) return;
      const model = currentModel();
      if (!model) return;
      const pt = pointerCoords(canvas, ev);
      const worldPt = state.drag.tv.toStage(pt.x, pt.y, state.drag.startWorldY);

      const path = model.shot(state.selectedShot);
      const key = path.keys[state.selectedKey];
      const rawKey = {
        eye: key.eye,
        target: state.drag.fixedTarget ? path.target : key.target,
        roll: key.roll === null ? 0 : key.roll,
        lens: path.lens
      };
      const placedKey = root.BAG2StageView.place(rawKey, state.drag.placeOpts);
      const candidatePlaced = state.drag.hit.kind === 'target'
        ? { eye: placedKey.eye, target: worldPt, roll: placedKey.roll }
        : { eye: worldPt, target: placedKey.target, roll: placedKey.roll };

      const unplaced = root.BAG2StageView.unplace(candidatePlaced, state.drag.placeOpts);
      try {
        setStatusBox('editError', '', '');
        if (state.drag.hit.kind === 'target') {
          const nextTarget = [unplaced.pose.target[0], state.drag.origStoredY, unplaced.pose.target[2]];
          if (state.drag.fixedTarget) {
            model.setTarget(state.selectedShot, nextTarget);
          } else {
            model.setKey(state.selectedShot, state.selectedKey, { target: nextTarget });
          }
        } else {
          const nextEye = [unplaced.pose.eye[0], state.drag.origStoredY, unplaced.pose.eye[2]];
          model.setKey(state.selectedShot, state.selectedKey, { eye: nextEye });
        }
      } catch (err) {
        setStatusBox('editError', 'error', err && err.message ? err.message : String(err));
      }
    });

    const endDrag = (ev, shouldCommit) => {
      if (!state.drag) return;
      if (state.drag.pointerId !== undefined && ev.pointerId !== state.drag.pointerId) return;
      if (typeof canvas.releasePointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
      }
      state.drag = null;
      const model = currentModel();
      if (!model) return;
      try {
        if (shouldCommit) model.commit();
        else model.cancel();
      } catch (_) {}
      drawCanvases();
    };

    addListener(canvas, 'pointerup', ev => endDrag(ev, true));
    addListener(canvas, 'pointercancel', ev => endDrag(ev, false));
  }

  function isTextControl(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' && /^(range|radio|file|checkbox)$/.test(el.type || '')) return false; // nothing typed there to undo
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function onGlobalKeyDown(ev) {
    if (!ev) return;
    if (isTextControl(ev.target) || isTextControl(root.document && root.document.activeElement)) return;
    const model = currentModel();
    if (!model) return;
    const mod = Boolean(ev.ctrlKey || ev.metaKey) && !ev.altKey;
    if (!mod) return;
    const k = String(ev.key || '').toLowerCase();
    if (k === 'z' && !ev.shiftKey) {
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      if (model.canUndo()) {
        setStatusBox('editError', '', '');
        model.undo();
      }
    } else if (k === 'y' || (k === 'z' && ev.shiftKey)) {
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      if (model.canRedo()) {
        setStatusBox('editError', '', '');
        model.redo();
      }
    }
  }

  async function onSendToBuilder() {
    if (state.sending) return;
    setStatusBox('sendStatus', '', '');

    const changedStages = [];
    for (let i = 0; i < state.stages.length; i++) {
      const st = state.stages[i];
      if (!st.model) continue;
      if (st.model.problems().length > 0) {
        setStatusBox('sendStatus', 'error', 'Fix all problems before sending to the ROM Builder.');
        return;
      }
      if (st.model.changed()) {
        changedStages.push(st);
      }
    }
    if (!changedStages.length) {
      setStatusBox('sendStatus', 'error', 'No stages have been changed.');
      return;
    }
    if (!root.BuildQueue || typeof root.BuildQueue.add !== 'function') {
      setStatusBox('sendStatus', 'error', 'The ROM Builder queue is not available.');
      return;
    }

    const seq = state.openSeq;
    state.sending = true;
    renderSendSection();
    try {
      for (let i = 0; i < changedStages.length; i++) {
        if (seq !== state.openSeq) return;
        const st = changedStages[i];
        const built = st.model.build();
        await root.BuildQueue.add({
          tool: 'Stage Editor',
          kind: 'stage',
          label: st.name + ' stage',
          data: {
            stage: st.name,
            rows: st.builderRows.slice(),
            changes: built.changes.map(c => ({ member: c.child, bytes: c.bytes }))
          }
        });
      }
      if (seq !== state.openSeq) return;
      const n = changedStages.length;
      setStatusBox(
        'sendStatus',
        'ok',
        'Sent ' + n + (n === 1 ? ' stage' : ' stages') +
        ' to the ROM Builder. Press "Add to my changes" there to include ' +
        (n === 1 ? 'it.' : 'them.')
      );
    } catch (err) {
      if (seq !== state.openSeq) return;
      setStatusBox('sendStatus', 'error', err && err.message ? err.message : String(err));
    } finally {
      state.sending = false;
      if (seq === state.openSeq) renderSendSection();
    }
  }

  function unsubscribeStages() {
    for (let i = 0; i < state.stages.length; i++) {
      const st = state.stages[i];
      if (Array.isArray(st.unsubs)) {
        for (let j = 0; j < st.unsubs.length; j++) {
          try { st.unsubs[j](); } catch (_) {}
        }
      }
    }
  }

  function clearWorkspace() {
    stopPlayback();
    unsubscribeStages();
    if (state.savedBar) state.savedBar.close();
    state.sharedId = null;
    state.fileName = '';
    state.exeBytes = null;
    state.stages = [];
    state.currentKind = null;
    state.selectedShot = 0;
    state.selectedKey = 0;
    state.selectedPart = 'eye';
    state.stageSelections.clear();
    state.stageMeshes.clear();
    state.uploadedStageKind = null;
    if (state.stageRenderer) {
      try { state.stageRenderer.setStage(null); } catch (_) {}
    }
    state.playT = 0;
    state.scoreLean = 0;
    state.drag = null;
    state.eventDrag = null;
    state.sliderDragging = false;
    setStatusBox('editError', '', '');
    setStatusBox('sendStatus', '', '');
    renderAll();
  }

  async function saveSharedDisc({ name, bytes, exe, seq }) {
    if (!root.GameFile || typeof root.GameFile.save !== 'function') return;
    try {
      const id = await root.GameFile.save({
        name: 'BUST2.BIN',
        from: name,
        bytes,
        exe: exe || null
      });
      if (seq === state.openSeq && id) state.sharedId = id;
    } catch (_) {
      // Browser storage unavailable; local open still works.
    }
  }

  async function openArchiveData({ name, bytes, exe, disc, seq, sharedId, shouldSave }) {
    let resolvedExe = exe || null;
    if ((!resolvedExe || !resolvedExe.bytes) && disc && root.DiscImage && typeof root.DiscImage.open === 'function') {
      const image = await root.DiscImage.open(disc);
      if (seq !== state.openSeq) return;
      const boot = Array.isArray(image.files)
        ? image.files.find(f => /^S[A-Z]{3}_\d{3}\.\d{2}$/i.test(f.path))
        : null;
      if (boot) {
        const exeBytes = await image.readFile(boot.path);
        if (seq !== state.openSeq) return;
        resolvedExe = { name: boot.path, bytes: exeBytes };
      }
    }

    if (root.DiscAccess) root.DiscAccess.use(root.DiscAccess.of({ archive: bytes, exe: resolvedExe }));
    if (resolvedExe && isJapaneseExeName(resolvedExe.name)) {
      setStatusBox('openStatus', 'error', 'This is a Japanese disc. Only the original North American disc is supported here.');
      return;
    }
    if (!resolvedExe || !isUsaExeName(resolvedExe.name) || !(resolvedExe.bytes instanceof Uint8Array)) {
      setStatusBox('openStatus', 'error', 'This disc does not have the North American game program (SLUS_011.59).');
      return;
    }

    const exeBytes = resolvedExe.bytes;
    let stageRowTable;
    try {
      stageRowTable = root.BAG2StageEvents.stageRows(exeBytes);
    } catch (err) {
      setStatusBox('openStatus', 'error', err && err.message ? err.message : String(err));
      return;
    }

    const archive = await root.LocalBust2.open(bytes);
    if (seq !== state.openSeq) return;

    const readStageRow = async rowIndex => {
      if (archive.compressed) {
        return archive.read(rowIndex);
      }
      return root.BAG2ArchiveEdit.rowBytes(bytes, rowIndex);
    };

    const openedStages = [];
    let availableCount = 0;
    const unavailableParts = [];

    for (let kind = 0; kind < STAGE_NAMES.length; kind++) {
      const stageName = STAGE_NAMES[kind];
      const rowIndex = stageRowTable[kind];
      const stageMeta = root.BAG2StageEvents.STAGES[kind];
      const cameraChild = stageMeta ? stageMeta.cameraChild : null;

      try {
        const rowBytes = await readStageRow(rowIndex);
        if (seq !== state.openSeq) return;

        const dfs = root.BAG2ArchiveEdit.parseDfs(rowBytes);
        const camBytes = dfs.children[cameraChild];
        if (!(camBytes instanceof Uint8Array)) {
          throw new Error('Camera data is missing for this stage.');
        }
        const parsedCam = root.BAG2StageCamera.parseList(camBytes);
        const slotNames = root.BAG2StageSlots
          ? root.BAG2StageSlots.slotNames(kind, parsedCam.paths.length)
          : [];

        const model = root.StageEditorModel.open({
          exe: exeBytes,
          readRow: () => rowBytes,
          kind,
          row: rowIndex,
          slotNames
        });

        let builderRows = [rowIndex];
        let panderCopiesDiffer = false;
        if (kind === 6) {
          const extraRows = [rowIndex + 1, rowIndex + 2];
          let allIdentical = true;
          for (let r = 0; r < extraRows.length; r++) {
            try {
              const otherBytes = await readStageRow(extraRows[r]);
              if (seq !== state.openSeq) return;
              const otherDfs = root.BAG2ArchiveEdit.parseDfs(otherBytes);
              if (
                !sameBytes(dfs.children[0], otherDfs.children[0]) ||
                !sameBytes(dfs.children[cameraChild], otherDfs.children[cameraChild])
              ) {
                allIdentical = false;
                break;
              }
            } catch (_) {
              allIdentical = false;
              break;
            }
          }
          if (allIdentical) {
            builderRows = [rowIndex, extraRows[0], extraRows[1]];
          } else {
            panderCopiesDiffer = true;
          }
        }

        const unsubs = [
          model.subscribe(() => {
            if (state.drag || state.eventDrag || state.sliderDragging) {
              onModelLiveUpdate(kind);
            } else {
              onModelCommittedUpdate(kind);
            }
          }, { live: true })
        ];

        openedStages.push({
          kind,
          name: stageName,
          row: rowIndex,
          cameraChild,
          extra: false,
          builderRows,
          panderCopiesDiffer,
          rawRowBytes: rowBytes,
          available: true,
          reason: null,
          model,
          unsubs
        });
        availableCount++;
      } catch (err) {
        if (seq !== state.openSeq) return;
        const reason = err && err.message ? err.message : String(err);
        openedStages.push({
          kind,
          name: stageName,
          row: rowIndex,
          cameraChild,
          extra: false,
          builderRows: [rowIndex],
          panderCopiesDiffer: false,
          rawRowBytes: null,
          available: false,
          reason,
          model: null,
          unsubs: []
        });
        unavailableParts.push(stageName + ' (' + reason + ')');
      }
    }

    if (seq !== state.openSeq) return;

    let extraError = null;
    let eventTables = {};
    const readEventTables = (bust2, directory) => {
      if (typeof root.LocalCatalog.stageEventTables === 'function') {
        eventTables = root.LocalCatalog.stageEventTables({ bust2, exe: exeBytes, directory });
      }
    };
    if (root.LocalCatalog && typeof root.LocalCatalog.build === 'function') {
      let catalogStages = null;
      try {
        if (!archive.compressed) {
          const layout = typeof root.LocalCatalog.detectLayout === 'function'
            ? root.LocalCatalog.detectLayout(bytes, exeBytes)
            : 'ce';
          if (layout === 'ce') {
            const catalog = root.LocalCatalog.build({ bust2: bytes, exe: exeBytes, directory: null });
            catalogStages = catalog && Array.isArray(catalog.stages) ? catalog.stages : [];
            readEventTables(bytes, null);
          }
        } else {
          setStatusBox('openStatus', '', 'Looking for extra stages...');
          const plainBytes = await root.LocalBust2.expand(archive);
          if (seq !== state.openSeq) return;
          const layout = typeof root.LocalCatalog.detectLayout === 'function'
            ? root.LocalCatalog.detectLayout(plainBytes, exeBytes)
            : 'ce';
          if (layout === 'ce') {
            const catalog = root.LocalCatalog.build({
              bust2: plainBytes,
              exe: exeBytes,
              directory: archive.entries
            });
            catalogStages = catalog && Array.isArray(catalog.stages) ? catalog.stages : [];
            readEventTables(plainBytes, archive.entries);
          }
        }
      } catch (err) {
        if (seq !== state.openSeq) return;
        extraError = err && err.message ? err.message : String(err);
      }

      if (catalogStages) {
        const listedRows = new Set();
        for (let i = 0; i < openedStages.length; i++) {
          listedRows.add(openedStages[i].row);
          for (let j = 0; j < openedStages[i].builderRows.length; j++) {
            listedRows.add(openedStages[i].builderRows[j]);
          }
        }
        for (let i = 0; i < catalogStages.length; i++) {
          const ceStage = catalogStages[i];
          if (!ceStage || ceStage.note !== 'CE stage' || !Number.isInteger(ceStage.row)) continue;
          const rowIndex = ceStage.row;
          if (listedRows.has(rowIndex)) continue;
          listedRows.add(rowIndex);

          const kind = EXTRA_KIND_BASE + rowIndex;
          const stageName = extraStageName(ceStage.name, rowIndex);
          const stageScale = ceStage.size ? ceStage.size / 4096 : EXTRA_STAGE_SCALE;
          try {
            const rowBytes = await readStageRow(rowIndex);
            if (seq !== state.openSeq) return;

            const dfs = root.BAG2ArchiveEdit.parseDfs(rowBytes);
            const cameraChild = dfs.children.length - 1;
            const camBytes = cameraChild >= 0 ? dfs.children[cameraChild] : null;
            if (!(camBytes instanceof Uint8Array)) {
              throw new Error('Camera data is missing for this stage.');
            }
            const parsedCam = root.BAG2StageCamera.parseList(camBytes);
            const slotNames = root.BAG2StageSlots
              ? root.BAG2StageSlots.slotNames(kind, parsedCam.paths.length)
              : [];

            const model = root.StageEditorModel.open({
              exe: exeBytes,
              readRow: () => rowBytes,
              kind,
              row: rowIndex,
              cameraChild,
              slotNames,
              eventPointers: eventTables[rowIndex] || null,
              eventsReason: eventTables[rowIndex] ? null : EXTRA_EVENTS_REASON
            });

            const unsubs = [
              model.subscribe(() => {
                if (state.drag || state.eventDrag || state.sliderDragging) {
                  onModelLiveUpdate(kind);
                } else {
                  onModelCommittedUpdate(kind);
                }
              }, { live: true })
            ];

            openedStages.push({
              kind,
              name: stageName,
              row: rowIndex,
              cameraChild,
              stageScale,
              extra: true,
              builderRows: [rowIndex],
              panderCopiesDiffer: false,
              rawRowBytes: rowBytes,
              available: true,
              reason: null,
              model,
              unsubs
            });
            availableCount++;
          } catch (err) {
            if (seq !== state.openSeq) return;
            const reason = err && err.message ? err.message : String(err);
            openedStages.push({
              kind,
              name: stageName,
              row: rowIndex,
              cameraChild: null,
              stageScale,
              extra: true,
              builderRows: [rowIndex],
              panderCopiesDiffer: false,
              rawRowBytes: null,
              available: false,
              reason,
              model: null,
              unsubs: []
            });
            unavailableParts.push(stageName + ' (' + reason + ')');
          }
        }
      }
    }

    if (seq !== state.openSeq) return;

    if (availableCount === 0) {
      setStatusBox('openStatus', 'error', 'No readable stages were found in ' + name + '.');
      return;
    }

    state.sharedId = sharedId || null;
    state.fileName = name;
    state.exeBytes = exeBytes;
    state.stages = openedStages;
    const firstAvail = openedStages.find(s => s.available);
    state.currentKind = firstAvail ? firstAvail.kind : 0;
    state.selectedShot = firstShotToShow();
    state.selectedPart = 'eye';
    state.playT = 0;
    state.scoreLean = 0;
    selectPointAtPreview();

    let statusText = 'Opened ' + name + ': ' + availableCount + ' of ' + openedStages.length + ' stages ready.';
    if (unavailableParts.length > 0) {
      statusText += ' Not available: ' + unavailableParts.join('; ') + '.';
    }
    if (extraError) {
      statusText += ' Extra stages could not be listed: ' + extraError + (/[.!?]$/.test(extraError) ? '' : '.');
    }
    setStatusBox('openStatus', 'ok', statusText);
    renderAll();

    const fileKey = hashStageRows(openedStages.filter(st => !st.extra));
    const sharing = shouldSave ? saveSharedDisc({ name, bytes, exe: resolvedExe, seq }) : null;
    if (state.savedBar) {
      await state.savedBar.open({
        fileKey,
        name: state.fileName,
        snapshot: snapshotSavedWork,
        hasWork: hasStageWork,
        apply: applySavedWork,
        onStartOver: resetAllStagesToOriginal
      });
    }
    await sharing;
  }

  async function openPickedFiles(files) {
    const seq = ++state.openSeq;
    clearWorkspace();
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) {
      setStatusBox('openStatus', '', 'Choose a game disc (.bin) to load its stages.');
      return;
    }
    const label = list[0].name || 'game disc (.bin)';
    setStatusBox('openStatus', '', 'Reading ' + label + '...');
    try {
      if (!root.GameFile || typeof root.GameFile.readPicked !== 'function') {
        throw new Error('Disc reader is not available.');
      }
      const picked = await root.GameFile.readPicked(list, msg => {
        if (seq === state.openSeq) setStatusBox('openStatus', '', msg);
      });
      if (seq !== state.openSeq) return;
      await openArchiveData({
        name: (picked.archive && picked.archive.name) || label,
        bytes: picked.archive.bytes,
        exe: picked.exe || null,
        disc: picked.disc || null,
        seq,
        sharedId: null,
        shouldSave: true
      });
    } catch (err) {
      if (seq !== state.openSeq) return;
      clearWorkspace();
      setStatusBox('openStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  async function openFile(file) {
    return openPickedFiles(file ? [file] : []);
  }

  async function openSharedRecord(rec) {
    if (!rec || !rec.bytes) return;
    const seq = ++state.openSeq;
    clearWorkspace();
    const name = rec.from || rec.name || 'game disc (.bin)';
    setStatusBox('openStatus', '', 'Loading ' + name + '...');
    try {
      await openArchiveData({
        name,
        bytes: rec.bytes,
        exe: rec.exe || null,
        disc: null,
        seq,
        sharedId: rec.id || null,
        shouldSave: false
      });
    } catch (err) {
      if (seq !== state.openSeq) return;
      clearWorkspace();
      setStatusBox('openStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function destroy() {
    if (!state.wired) return;
    state.wired = false;
    stopPlayback();
    unsubscribeStages();
    removeAllListeners();
    if (typeof state.stopFollow === 'function') {
      try { state.stopFollow(); } catch (_) {}
      state.stopFollow = null;
    }
    if (state.gamesBar && typeof state.gamesBar.detach === 'function') {
      try { state.gamesBar.detach(); } catch (_) {}
      state.gamesBar = null;
    }
    if (state.savedBar && typeof state.savedBar.close === 'function') {
      try { state.savedBar.close(); } catch (_) {}
      state.savedBar = null;
    }
    state.stageMeshes.clear();
    state.uploadedStageKind = null;
    if (state.stageRenderer && typeof state.stageRenderer.dispose === 'function') {
      try { state.stageRenderer.dispose(); } catch (_) {}
    }
    state.stageRenderer = null;
    state.glCanvas = null;
    state.glUnavailable = false;
  }

  function init() {
    if (state.wired) return;
    state.wired = true;

    const fileEl = $('bust2File');
    addListener(fileEl, 'change', () => {
      const files = fileEl && fileEl.files ? Array.from(fileEl.files) : [];
      openPickedFiles(files);
    });

    const stageSel = $('stageSelect');
    addListener(stageSel, 'change', () => {
      const next = Number(stageSel.value);
      if (Number.isInteger(next) && next !== state.currentKind) {
        selectStage(next);
      }
    });

    const keySel = $('keySelect');
    addListener(keySel, 'change', () => {
      pickPoint(Number(keySel.value));
    });
    addListener($('prevKeyBtn'), 'click', () => pickPoint(state.selectedKey - 1));
    addListener($('nextKeyBtn'), 'click', () => pickPoint(state.selectedKey + 1));
    addListener($('eyeFields'), 'focusin', () => selectPart('eye'));
    addListener($('targetFields'), 'focusin', () => selectPart('target'));

    const tabs = [['shots', $('tabShots')], ['events', $('tabEvents')]];
    tabs.forEach(([name, button], i) => {
      addListener(button, 'click', () => selectTab(name));
      addListener(button, 'keydown', ev => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
        ev.preventDefault();
        const [otherName, other] = tabs[1 - i];
        selectTab(otherName);
        other.focus();
      });
    });

    for (const id of ['eyeX', 'eyeY', 'eyeZ']) {
      addListener($(id), 'change', onEyeChange);
    }
    for (const id of ['targetX', 'targetY', 'targetZ']) {
      addListener($(id), 'change', onTargetChange);
    }
    addListener($('rollDeg'), 'change', onRollChange);
    addListener($('shotLens'), 'change', onLensChange);

    const slider = $('pointHeightSlider');
    addListener(slider, 'input', onHeightSliderInput);
    addListener(slider, 'change', onHeightSliderCommit);
    addListener(slider, 'pointerup', onHeightSliderCommit);

    const onDancerInput = () => {
      const parse = (id, fallback) => {
        const el = $(id);
        const v = el ? Number(el.value) : NaN;
        return Number.isFinite(v) ? v : fallback;
      };
      state.p1X = parse('p1X', -500);
      state.p1Z = parse('p1Z', 0);
      state.p2X = parse('p2X', 500);
      state.p2Z = parse('p2Z', 0);
      drawCanvases();
    };
    for (const id of ['p1X', 'p1Z', 'p2X', 'p2Z']) {
      addListener($(id), 'input', onDancerInput);
      addListener($(id), 'change', onDancerInput);
    }

    addListener($('showForP1'), 'change', () => { state.showForPlayer = 1; drawCanvases(); });
    addListener($('showForP2'), 'change', () => { state.showForPlayer = 2; drawCanvases(); });

    const showStageEl = $('showStageModel');
    state.showStageModel = showStageEl ? Boolean(showStageEl.checked) : true;
    addListener(showStageEl, 'change', () => {
      state.showStageModel = Boolean(showStageEl.checked);
      drawCanvases();
    });

    addListener($('playBtn'), 'click', togglePlayback);

    const scrubBar = $('scrubBar');
    addListener(scrubBar, 'input', () => {
      const model = currentModel();
      const st = currentStage();
      if (!model || !st) return;
      const path = model.shot(state.selectedShot);
      const info = shotAbout(st.kind, state.selectedShot, model.shotCount, path.keys.length);
      const val = Number(scrubBar.value);
      if (info.duration && info.duration.type === 'score') {
        state.scoreLean = Number.isFinite(val) ? val : 0;
      } else {
        state.playT = Number.isFinite(val) ? Math.max(0, Math.min(1, val / 1000)) : 0;
      }
      selectPointAtPreview();
      syncKeyEditorFields();
      updatePlaybackReadout();
      drawCanvases();
    });

    const bpmEl = $('bpmInput');
    addListener(bpmEl, 'input', () => {
      const v = parseNumberInput(bpmEl.value);
      if (isValidBpm(v)) {
        state.bpm = v;
        updatePlaybackReadout();
      }
    });
    addListener(bpmEl, 'change', () => {
      const v = parseNumberInput(bpmEl.value);
      if (isValidBpm(v)) {
        state.bpm = v;
        updatePlaybackReadout();
        maybeTouchSavedWork();
      } else if (bpmEl) {
        bpmEl.value = String(state.bpm);
      }
    });

    const startBeatEl = $('shotStartBeat');
    addListener(startBeatEl, 'input', () => {
      const v = parseNumberInput(startBeatEl.value);
      if (isValidStartBeat(v)) {
        state.shotStartBeat = v;
        updatePlaybackReadout();
      }
    });
    addListener(startBeatEl, 'change', () => {
      const v = parseNumberInput(startBeatEl.value);
      if (isValidStartBeat(v)) {
        state.shotStartBeat = v;
        updatePlaybackReadout();
        maybeTouchSavedWork();
      } else if (startBeatEl) {
        startBeatEl.value = String(state.shotStartBeat);
      }
    });

    addListener($('addTempoChange'), 'click', () => {
      if (state.tempoChanges.length >= MAX_TEMPO_ROWS) return;
      const lastBeat = state.tempoChanges.length > 0
        ? state.tempoChanges[state.tempoChanges.length - 1].beat
        : state.shotStartBeat;
      const nextBeat = Math.min(MAX_BEAT, lastBeat + 8);
      const map = tempoMap();
      const bpm = root.BAG2StageTempo && typeof root.BAG2StageTempo.bpmAt === 'function'
        ? root.BAG2StageTempo.bpmAt(map, nextBeat)
        : state.bpm;
      state.tempoChanges.push({ beat: nextBeat, bpm });
      renderTempoChanges();
      updatePlaybackReadout();
      maybeTouchSavedWork();
    });

    addListener($('addKeyBtn'), 'click', () => {
      applyNumberEdit(model => {
        const insertAt = state.selectedKey + 1;
        model.addKey(state.selectedShot, insertAt);
        selectPoint(insertAt);
      });
    });

    addListener($('removeKeyBtn'), 'click', () => {
      applyNumberEdit(model => {
        model.removeKey(state.selectedShot, state.selectedKey);
        const path = model.shot(state.selectedShot);
        if (state.selectedKey >= path.keys.length) {
          state.selectedKey = Math.max(0, path.keys.length - 1);
        }
        selectPoint(state.selectedKey);
      });
    });

    addListener($('spreadBtn'), 'click', () => {
      applyNumberEdit(model => model.spread(state.selectedShot));
    });

    addListener($('reverseBtn'), 'click', () => {
      applyNumberEdit(model => model.reverse(state.selectedShot));
    });

    addListener($('copyShotBtn'), 'click', () => {
      const sel = $('copyShotSelect');
      const target = sel ? Number(sel.value) : NaN;
      if (!Number.isInteger(target)) return;
      applyNumberEdit(model => model.copyShot(state.selectedShot, target));
    });

    addListener($('restoreShotBtn'), 'click', () => {
      applyNumberEdit(model => model.restoreShot(state.selectedShot));
    });

    addListener($('restoreStageBtn'), 'click', () => {
      applyNumberEdit(model => model.restoreAll());
    });

    addListener($('undoBtn'), 'click', () => {
      const model = currentModel();
      if (model && model.canUndo()) {
        setStatusBox('editError', '', '');
        model.undo();
      }
    });

    addListener($('redoBtn'), 'click', () => {
      const model = currentModel();
      if (model && model.canRedo()) {
        setStatusBox('editError', '', '');
        model.redo();
      }
    });

    addListener($('sendToBuilder'), 'click', onSendToBuilder);

    wireTopCanvasDrag();

    addListener(root.document, 'keydown', onGlobalKeyDown);
    addListener(root.document, 'visibilitychange', () => {
      if (root.document && (root.document.visibilityState === 'hidden' || root.document.hidden)) {
        stopPlayback();
      }
    });
    addListener(root, 'resize', () => {
      drawCanvases();
      drawEventRulers();
    });
    addListener(root, 'pagehide', event => {
      // A page the browser keeps in memory comes back as it was: taking it apart would leave dead buttons.
      if (event && event.persisted) stopPlayback();
      else destroy();
    });

    if (root.SavedWorkBar && typeof root.SavedWorkBar.attach === 'function') {
      state.savedBar = root.SavedWorkBar.attach({
        container: $('savedWorkBar'),
        page: 'stage-editor'
      });
    }

    clearWorkspace();

    if (root.GameFile && typeof root.GameFile.follow === 'function') {
      state.stopFollow = root.GameFile.follow({
        apply: rec => {
          if (!hasStageWork()) return openSharedRecord(rec);
          setStatusBox(
            'openStatus',
            'warn',
            'Another page opened a game disc. This page kept ' + state.fileName +
            ' because you have unsent edits here. To switch, choose the other disc here.'
          );
        },
        current: () => state.sharedId
      });
    }

    if (root.GameFilesBar && typeof root.GameFilesBar.attach === 'function') {
      state.gamesBar = root.GameFilesBar.attach({
        input: fileEl,
        container: $('gameFilesBar'),
        load: files => openPickedFiles(files),
        accepts: ['bag2us', 'bag2ce'],
        onStatus: msg => setStatusBox('openStatus', 'warn', msg)
      });
    }

    const restoreSeq = state.openSeq;
    (async () => {
      if (root.GameFile && typeof root.GameFile.load === 'function') {
        try {
          const rec = await root.GameFile.load();
          if (state.openSeq !== restoreSeq) return;
          if (rec && rec.bytes) {
            await openSharedRecord(rec);
            return;
          }
        } catch (_) {}
        if (state.openSeq !== restoreSeq) return;
      }
      if (state.gamesBar) {
        try { await state.gamesBar.autoOpen(); } catch (_) {}
      }
    })();
  }

  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('DOMContentLoaded', init);
  }

  return {
    STAGE_NAMES,
    init,
    destroy,
    openFile,
    openPickedFiles,
    openSharedRecord,
    selectStage,
    selectShot,
    playbackTicksFor,
    onSendToBuilder
  };
});
