/* Song Chart page DOM wiring for BAG2_Song_Charts.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongChartPage = api;
})(globalThis, function (root) {
  'use strict';

  const $ = id => (root.document ? root.document.getElementById(id) : null);

  const CE_REPLACE_ONLY_LINE = 'On a Community Edition disc songs can only be replaced, not added.';

  const state = {
    openSeq: 0,
    audioSeq: 0,
    wired: false,
    mode: null,
    sharedId: null,
    stopFollow: null,
    gamesBar: null,
    savedBar: null,
    archiveBytes: null,
    fileName: '',
    session: null,
    rows: [],
    currentRow: null,
    currentTrack: null,
    songs: [],
    origCharts: [],
    savedCharts: [],
    currentSong: null,
    dirty: false,
    sectionRows: [],
    soloRows: [],
    rebuildingSolos: false,
    committingSolo: false,
    sending: false,
    timeline: null,
    pendingSwitch: null,
    leftCharts: new Map(),
    seenProblems: new Set(),
    soloCount: 0,
    restCount: 0
  };

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) el.children[el.children.length - 1].remove();
    el.textContent = '';
  }

  function setStatusBox(id, kind, text, items) {
    const box = $(id);
    if (!box) return;
    clearEl(box);
    box.dataset.kind = kind || '';
    if (text) {
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(String(text)));
      box.appendChild(p);
    }
    if (Array.isArray(items) && items.length) {
      const ul = root.document.createElement('ul');
      ul.className = 'chart-problem-list';
      for (const item of items) {
        const li = root.document.createElement('li');
        li.appendChild(root.document.createTextNode(String(item)));
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
  }

  function setText(id, text) {
    const el = $(id);
    if (!el) return;
    clearEl(el);
    if (text !== undefined && text !== null && text !== '') {
      el.appendChild(root.document.createTextNode(String(text)));
    }
  }

  function formatSeconds(sec) {
    return typeof sec === 'number' && Number.isFinite(sec) ? sec.toFixed(2) + ' s' : '-';
  }

  function formatBpm(bpm) {
    return typeof bpm === 'number' && Number.isFinite(bpm) ? bpm.toFixed(1) + ' BPM' : '-';
  }

  function cloneChart(chart) {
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
    if (a.firstBeat !== b.firstBeat || a.frames !== b.frames || a.beats !== b.beats || a.introBeats !== b.introBeats) {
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

  function songTitle(songIndex) {
    if (root.SongDisc && typeof root.SongDisc.songTitle === 'function') {
      return root.SongDisc.songTitle(songIndex);
    }
    return 'Song ' + (songIndex + 1);
  }

  function maxSectionsForEntry(entry) {
    if (entry && Number.isInteger(entry.maxSections)) return entry.maxSections;
    return entry && Number.isInteger(entry.chartBytes) ? Math.floor((entry.chartBytes - 10) / 2) : 0;
  }

  function currentMaxSections() {
    if (state.mode === 'original') return maxSectionsForEntry(getCurrentSongEntry());
    return 27;
  }

  function applyTimelineChart(nextChart) {
    if (!hasActiveChart() || !nextChart) return;
    closeChartSwitch(false);
    const firstBeatEl = $('firstBeat');
    const framesEl = $('frames');
    const beatsEl = $('beats');
    const introBeatsEl = $('introBeats');
    if (firstBeatEl) firstBeatEl.value = String(nextChart.firstBeat);
    if (framesEl) framesEl.value = String(nextChart.frames);
    if (beatsEl) beatsEl.value = String(nextChart.beats);
    if (introBeatsEl) introBeatsEl.value = String(nextChart.introBeats);
    if (Array.isArray(nextChart.sections) && nextChart.sections.length === state.sectionRows.length) {
      for (let i = 0; i < nextChart.sections.length; i++) {
        state.sectionRows[i].beatsInput.value = String(nextChart.sections[i].beats);
        setSectionTypeValue(state.sectionRows[i].typeInput, nextChart.sections[i].type);
      }
    } else {
      renderSections(nextChart.sections);
    }
    state.dirty = true;
    updateLiveStatus();
    touchSavedWork();
  }

  function hasActiveChart() {
    if (state.mode === 'original') {
      return state.songs.length > 0 && state.currentSong !== null && Boolean(state.songs[state.currentSong]);
    }
    if (state.mode === 'ce') {
      return Boolean(state.session) && state.currentRow !== null && state.currentTrack !== null;
    }
    return false;
  }

  function getSavedChart(row, track) {
    if (!state.session || row === null || track === null) return null;
    const list = state.session.entries(row);
    const found = list.find(e => e.track === track);
    return found ? found.chart : null;
  }

  function getCurrentSavedChart() {
    if (state.mode === 'original') {
      return state.currentSong !== null ? (state.savedCharts[state.currentSong] || null) : null;
    }
    if (state.mode === 'ce') {
      return getSavedChart(state.currentRow, state.currentTrack);
    }
    return null;
  }

  function getCurrentSongEntry() {
    if (state.mode !== 'original' || state.currentSong === null) return null;
    return state.songs[state.currentSong] || null;
  }

  function isSongChanged(songIndex) {
    if (songIndex < 0 || songIndex >= state.songs.length) return false;
    return !chartsEqual(state.origCharts[songIndex], state.savedCharts[songIndex]);
  }

  function changedSongs() {
    const out = [];
    for (let i = 0; i < state.songs.length; i++) {
      if (!isSongChanged(i)) continue;
      out.push({
        song: state.songs[i].song,
        title: songTitle(state.songs[i].song),
        chart: cloneChart(state.savedCharts[i]),
        entry: state.songs[i]
      });
    }
    return out;
  }

  function readFormFields() {
    const firstBeatEl = $('firstBeat');
    const framesEl = $('frames');
    const beatsEl = $('beats');
    const introBeatsEl = $('introBeats');
    return {
      firstBeat: firstBeatEl ? firstBeatEl.value : '',
      frames: framesEl ? framesEl.value : '',
      beats: beatsEl ? beatsEl.value : '',
      introBeats: introBeatsEl ? introBeatsEl.value : '',
      sections: state.sectionRows.map(r => ({
        beats: r.beatsInput.value,
        type: r.typeInput.value
      }))
    };
  }

  function allFieldsNumeric(chart) {
    if (!chart || typeof chart !== 'object') return false;
    if (
      typeof chart.firstBeat !== 'number' ||
      typeof chart.frames !== 'number' ||
      typeof chart.beats !== 'number' ||
      typeof chart.introBeats !== 'number'
    ) {
      return false;
    }
    if (!Array.isArray(chart.sections)) return false;
    for (const sec of chart.sections) {
      if (!sec || typeof sec.beats !== 'number' || typeof sec.type !== 'number') return false;
    }
    return true;
  }

  function validateFields(fields) {
    const parsed = root.SongChartTool.chartFromFields(fields);
    if (state.mode !== 'original') {
      return { chart: parsed.chart, problems: parsed.problems, warnings: [] };
    }
    const entry = getCurrentSongEntry();
    if (!entry) {
      return { chart: parsed.chart, problems: parsed.problems, warnings: [] };
    }
    const maxSec = maxSectionsForEntry(entry);
    if (!allFieldsNumeric(parsed.chart)) {
      const problems = parsed.problems.slice();
      if (Array.isArray(fields.sections) && fields.sections.length > maxSec) {
        problems.push(
          'Chart has ' + fields.sections.length + ' sections, but only ' + maxSec + ' sections fit.'
        );
      }
      return { chart: parsed.chart, problems, warnings: [] };
    }
    const plan = root.SongDisc.planSong({
      songs: state.songs,
      song: entry.song,
      chart: parsed.chart,
      seconds: entry.seconds
    });
    return { chart: parsed.chart, problems: plan.problems, warnings: plan.warnings };
  }

  function hasUnappliedEdits() {
    if (!hasActiveChart() || !state.dirty) {
      return false;
    }
    const checked = validateFields(readFormFields());
    if (checked.problems.length > 0) return true;
    const saved = getCurrentSavedChart();
    return !chartsEqual(checked.chart, saved);
  }

  function hasChartWork() {
    if (hasUnappliedEdits()) return true;
    if (state.mode === 'original') return changedSongs().length > 0;
    return state.mode === 'ce' && !!state.session && state.session.changedRows().length > 0;
  }

  // Synchronous 53-bit string hash (cyrb53) so the same disc maps to the same saved-work key.
  function cyrb53(str, seed = 0) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function computeOriginalFileKey() {
    const payload = state.songs.map((s, i) => ({ song: s.song, chart: state.origCharts[i] }));
    return 'original:' + cyrb53(JSON.stringify(payload));
  }

  function computeCeFileKey() {
    const payload = state.rows.map(row => ({
      row,
      entries: state.session.entries(row).map(e => ({ track: e.track, chart: cloneChart(e.chart) }))
    }));
    return 'ce:' + cyrb53(JSON.stringify(payload));
  }

  function touchSavedWork() {
    if (state.savedBar && hasActiveChart()) state.savedBar.touch();
  }

  function snapshotSavedWork() {
    const charts = [];
    let current = null;
    if (state.mode === 'original') {
      for (let i = 0; i < state.songs.length; i++) {
        if (!isSongChanged(i)) continue;
        charts.push({ song: state.songs[i].song, chart: cloneChart(state.savedCharts[i]) });
      }
      if (state.currentSong !== null && state.songs[state.currentSong]) {
        current = { song: state.songs[state.currentSong].song };
      }
    } else if (state.mode === 'ce' && state.session) {
      for (const row of state.rows) {
        for (const entry of state.session.entries(row)) {
          if (!state.session.isChanged(row, entry.track)) continue;
          charts.push({ row, track: entry.track, chart: cloneChart(entry.chart) });
        }
      }
      if (state.currentRow !== null && state.currentTrack !== null) {
        current = { row: state.currentRow, track: state.currentTrack };
      }
    }
    return {
      v: 1,
      mode: state.mode,
      charts,
      current,
      draft: hasUnappliedEdits() ? readFormFields() : null
    };
  }

  function isValidDraftFields(draft) {
    if (!draft || typeof draft !== 'object') return false;
    if (
      typeof draft.firstBeat !== 'string' ||
      typeof draft.frames !== 'string' ||
      typeof draft.beats !== 'string' ||
      typeof draft.introBeats !== 'string' ||
      !Array.isArray(draft.sections)
    ) {
      return false;
    }
    for (const sec of draft.sections) {
      if (!sec || typeof sec !== 'object' || typeof sec.beats !== 'string' || typeof sec.type !== 'string') {
        return false;
      }
    }
    return true;
  }

  function applyDraftToForm(draft) {
    const firstBeatEl = $('firstBeat');
    const framesEl = $('frames');
    const beatsEl = $('beats');
    const introBeatsEl = $('introBeats');
    const bpmEl = $('bpmInput');
    if (firstBeatEl) firstBeatEl.value = draft.firstBeat;
    if (framesEl) framesEl.value = draft.frames;
    if (beatsEl) beatsEl.value = draft.beats;
    if (introBeatsEl) introBeatsEl.value = draft.introBeats;
    if (bpmEl) bpmEl.value = '';
    setText('bpmMessage', '');
    renderSections(draft.sections);
    setFormEnabled(true);
    state.dirty = true;
  }

  function applySavedWork(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.v !== 1 || data.mode !== state.mode) return false;
    if (data.charts !== undefined && !Array.isArray(data.charts)) return false;

    const rawCharts = Array.isArray(data.charts) ? data.charts : [];
    const draftValid = isValidDraftFields(data.draft);

    if (state.mode === 'original') {
      const validCharts = [];
      for (const item of rawCharts) {
        if (!item || typeof item !== 'object' || !Number.isInteger(item.song)) continue;
        const idx = state.songs.findIndex(s => s.song === item.song);
        if (idx < 0 || !allFieldsNumeric(item.chart)) continue;
        const parsed = root.SongChartTool.chartFromFields(item.chart);
        if (parsed.problems.length > 0) continue;
        const plan = root.SongDisc.planSong({
          songs: state.songs,
          song: state.songs[idx].song,
          chart: parsed.chart,
          seconds: state.songs[idx].seconds
        });
        if (plan.problems.length > 0) continue;
        validCharts.push({ idx, chart: cloneChart(parsed.chart) });
      }

      let targetIdx = null;
      if (data.current && typeof data.current === 'object' && Number.isInteger(data.current.song)) {
        const idx = state.songs.findIndex(s => s.song === data.current.song);
        if (idx >= 0) targetIdx = idx;
      }
      const useDraft = draftValid && targetIdx !== null;
      if (!validCharts.length && !useDraft) return false;

      closeChartSwitch(false);
      state.leftCharts.clear();
      state.savedCharts = state.origCharts.map(cloneChart);
      for (const item of validCharts) {
        state.savedCharts[item.idx] = item.chart;
      }

      const selectIdx = targetIdx !== null ? targetIdx : (state.currentSong !== null ? state.currentSong : 0);
      loadSongIntoForm(selectIdx);
      if (useDraft) applyDraftToForm(data.draft);
      renderChartSelect();
      renderChangedList();
      updateLiveStatus();
      return true;
    }

    if (state.mode === 'ce' && state.session) {
      const validCharts = [];
      for (const item of rawCharts) {
        if (!item || typeof item !== 'object' || !Number.isInteger(item.row) || !Number.isInteger(item.track)) continue;
        if (!state.rows.includes(item.row)) continue;
        const rowEntries = state.session.entries(item.row);
        if (!rowEntries.some(e => e.track === item.track)) continue;
        if (!allFieldsNumeric(item.chart)) continue;
        const parsed = root.SongChartTool.chartFromFields(item.chart);
        if (parsed.problems.length > 0) continue;
        validCharts.push({ row: item.row, track: item.track, chart: cloneChart(parsed.chart) });
      }

      let targetRow = null;
      let targetTrack = null;
      if (data.current && typeof data.current === 'object' && Number.isInteger(data.current.row) && Number.isInteger(data.current.track)) {
        if (state.rows.includes(data.current.row) && state.session.entries(data.current.row).some(e => e.track === data.current.track)) {
          targetRow = data.current.row;
          targetTrack = data.current.track;
        }
      }
      const useDraft = draftValid && targetRow !== null && targetTrack !== null;
      if (!validCharts.length && !useDraft) return false;

      for (const row of state.rows) {
        for (const entry of state.session.entries(row)) {
          state.session.resetChart(row, entry.track);
        }
      }

      let appliedCharts = 0;
      for (const item of validCharts) {
        try {
          state.session.setChart(item.row, item.track, item.chart);
          appliedCharts++;
        } catch (_) {
          // Refused charts are skipped without applying partial state.
        }
      }
      if (appliedCharts === 0 && !useDraft) return false;

      const selectRow = targetRow !== null ? targetRow : state.currentRow;
      const selectTrack = targetTrack !== null ? targetTrack : state.currentTrack;
      loadChartIntoForm(selectRow, selectTrack);
      if (useDraft) applyDraftToForm(data.draft);
      renderRowSelect();
      renderChartSelect();
      renderChangedList();
      updateLiveStatus();
      return true;
    }

    return false;
  }

  function resetAllChartsToOriginal() {
    closeChartSwitch(false);
    state.leftCharts.clear();
    if (state.mode === 'original') {
      state.savedCharts = state.origCharts.map(cloneChart);
      loadSongIntoForm(state.currentSong !== null ? state.currentSong : 0);
      renderChangedList();
      updateLiveStatus();
      return;
    }
    if (state.mode === 'ce' && state.session) {
      for (const row of state.rows) {
        for (const entry of state.session.entries(row)) {
          state.session.resetChart(row, entry.track);
        }
      }
      loadChartIntoForm(state.currentRow, state.currentTrack);
      renderRowSelect();
      renderChartSelect();
      renderChangedList();
      updateLiveStatus();
    }
  }

  async function openSavedWork(fileKey, name) {
    if (!state.savedBar) return;
    await state.savedBar.open({
      fileKey,
      name,
      snapshot: snapshotSavedWork,
      hasWork: hasChartWork,
      apply: applySavedWork,
      onStartOver: resetAllChartsToOriginal
    });
  }

  function setFormEnabled(enabled) {
    for (const id of ['firstBeat', 'frames', 'beats', 'introBeats', 'bpmInput', 'setBpmBtn', 'addSection', 'timelineAddBtn']) {
      const el = $(id);
      if (el) el.disabled = !enabled;
    }
  }

  function updateModeUi() {
    const isOrig = state.mode === 'original';
    const isCe = state.mode === 'ce';

    const rowWrap = $('rowSelectWrap');
    if (rowWrap) rowWrap.hidden = isOrig;

    setText('chartSelectLabel', isCe ? 'Chart (by a track number)' : 'Song');
    if (isOrig) {
      setText(
        'pickerNote',
        'Pick one of the 12 songs on this disc. Each chart must fit its original section count and end before the song stop time.'
      );
    } else if (isCe) {
      setText(
        'pickerNote',
        CE_REPLACE_ONLY_LINE + ' Each entry is listed by a track number from its row.'
      );
    } else {
      setText(
        'pickerNote',
        'Open a North American original game disc (.bin) to edit its 12 song charts, or a Community Edition disc to edit chart rows in place.'
      );
    }

    const ceFields = $('ceExportFields');
    if (ceFields) ceFields.hidden = isOrig;

    const dlEl = $('downloadMod');
    if (dlEl) dlEl.hidden = isOrig;

    const sendEl = $('sendToBuilder');
    if (sendEl) sendEl.hidden = !isOrig;

    const lenHelper = $('songLengthHelper');
    if (lenHelper) lenHelper.hidden = isOrig;

    const lenStatus = $('songLengthStatus');
    if (lenStatus) lenStatus.hidden = isOrig;
  }

  const BASE_SECTION_TYPES = [
    ['0', 'Nobody'],
    ['1', 'Player 1'],
    ['2', 'Player 2'],
    ['3', 'Both players']
  ];

  function ensureSectionTypeOption(selectEl, rawVal) {
    const raw = String(rawVal === undefined || rawVal === null ? '' : rawVal).trim();
    if (!/^\d+$/.test(raw)) return;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 4 || n > 255) return;
    const existing = Array.from(selectEl.children || []).some(opt => opt && opt.value === String(n));
    if (existing) return;
    const opt = root.document.createElement('option');
    opt.value = String(n);
    opt.appendChild(root.document.createTextNode('Type ' + n));
    selectEl.appendChild(opt);
  }

  function setSectionTypeValue(selectEl, typeVal) {
    ensureSectionTypeOption(selectEl, typeVal);
    selectEl.value = String(typeVal === undefined || typeVal === null ? '' : typeVal);
  }

  function populateSectionTypeSelect(selectEl, typeVal) {
    clearEl(selectEl);
    for (const [val, label] of BASE_SECTION_TYPES) {
      const opt = root.document.createElement('option');
      opt.value = val;
      opt.appendChild(root.document.createTextNode(label));
      selectEl.appendChild(opt);
    }
    setSectionTypeValue(selectEl, typeVal);
  }

  function updateSectionRowMetadata() {
    let running = 0;
    let validRunning = true;
    for (let i = 0; i < state.sectionRows.length; i++) {
      const rowObj = state.sectionRows[i];
      clearEl(rowObj.numCell);
      rowObj.numCell.appendChild(root.document.createTextNode(String(i + 1)));

      rowObj.beatsInput.setAttribute('aria-label', 'Section ' + (i + 1) + ' beats');
      rowObj.typeInput.setAttribute('aria-label', 'Section ' + (i + 1) + ' type');

      clearEl(rowObj.startCell);
      rowObj.startCell.appendChild(root.document.createTextNode(validRunning ? String(running) : '-'));

      const raw = rowObj.beatsInput.value.trim();
      if (/^-?\d+$/.test(raw)) {
        running += Number(raw);
      } else {
        validRunning = false;
      }
    }
  }

  function createSectionRow(beatsVal, typeVal) {
    const tr = root.document.createElement('tr');

    const numCell = root.document.createElement('td');
    tr.appendChild(numCell);

    const beatsCell = root.document.createElement('td');
    const beatsInput = root.document.createElement('input');
    beatsInput.type = 'number';
    beatsInput.step = '1';
    beatsInput.value = String(beatsVal);
    beatsInput.className = 'chart-sec-input';
    beatsCell.appendChild(beatsInput);
    tr.appendChild(beatsCell);

    const typeCell = root.document.createElement('td');
    const typeInput = root.document.createElement('select');
    typeInput.className = 'chart-sec-input chart-type-select';
    populateSectionTypeSelect(typeInput, typeVal);
    typeCell.appendChild(typeInput);
    tr.appendChild(typeCell);

    const startCell = root.document.createElement('td');
    tr.appendChild(startCell);

    const actionCell = root.document.createElement('td');
    const removeBtn = root.document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'chart-remove-sec';
    removeBtn.appendChild(root.document.createTextNode('Remove'));
    actionCell.appendChild(removeBtn);
    tr.appendChild(actionCell);

    const rowObj = { tr, numCell, beatsInput, typeInput, startCell, removeBtn };

    const onInput = () => {
      closeChartSwitch(false);
      state.dirty = true;
      updateLiveStatus();
      touchSavedWork();
    };
    beatsInput.addEventListener('input', onInput);
    beatsInput.addEventListener('change', onInput);
    typeInput.addEventListener('input', onInput);
    typeInput.addEventListener('change', onInput);
    removeBtn.addEventListener('click', () => {
      closeChartSwitch(false);
      const idx = state.sectionRows.indexOf(rowObj);
      const isLast = idx >= 0 && idx === state.sectionRows.length - 1;
      let nextBeats = null;
      let nextFrames = null;
      if (isLast && state.sectionRows.length > 1) {
        const before = root.SongChartTool.chartFromFields(readFormFields()).chart;
        const sectionsOk = before && Array.isArray(before.sections) &&
          before.sections.length === state.sectionRows.length &&
          before.sections.every(s => s && Number.isInteger(s.beats) && s.beats >= 1);
        if (sectionsOk && Number.isInteger(before.beats) && before.beats > 0 && Number.isInteger(before.frames) && before.frames > 0) {
          const sum = before.sections.reduce((acc, s) => acc + s.beats, 0);
          if (sum === before.beats) {
            const removedBeats = before.sections[idx].beats;
            const shortenedBeats = before.beats - removedBeats;
            if (shortenedBeats >= 1) {
              nextBeats = shortenedBeats;
              nextFrames = Math.max(1, Math.round((before.frames * shortenedBeats) / before.beats));
            }
          }
        }
      }
      if (idx >= 0) state.sectionRows.splice(idx, 1);
      tr.remove();
      if (nextBeats !== null) {
        const beatsEl = $('beats');
        const framesEl = $('frames');
        if (beatsEl) beatsEl.value = String(nextBeats);
        if (framesEl) framesEl.value = String(nextFrames);
      }
      state.dirty = true;
      updateLiveStatus();
      touchSavedWork();
    });

    return rowObj;
  }

  function renderSections(sections) {
    const tbody = $('sectionBody');
    state.sectionRows = [];
    if (!tbody) return;
    clearEl(tbody);
    const list = Array.isArray(sections) ? sections : [];
    for (const sec of list) {
      const rowObj = createSectionRow(sec.beats, sec.type);
      state.sectionRows.push(rowObj);
      tbody.appendChild(rowObj.tr);
    }
    updateSectionRowMetadata();
  }

  function setSoloMessage(el, kind, text) {
    if (!el) return;
    clearEl(el);
    el.dataset.kind = kind || '';
    if (text) el.appendChild(root.document.createTextNode(String(text)));
  }

  function createSoloRow(solo, idx) {
    const tr = root.document.createElement('tr');

    const secCell = root.document.createElement('td');
    secCell.appendChild(root.document.createTextNode(String(solo.sectionIndex + 1)));
    tr.appendChild(secCell);

    const sideCell = root.document.createElement('td');
    sideCell.appendChild(root.document.createTextNode(solo.sideLabel));
    tr.appendChild(sideCell);

    const beatsCell = root.document.createElement('td');
    beatsCell.appendChild(root.document.createTextNode(solo.startBeat + '–' + solo.endBeat));
    tr.appendChild(beatsCell);

    const startCell = root.document.createElement('td');
    const startInput = root.document.createElement('input');
    startInput.type = 'number';
    startInput.step = '1';
    startInput.min = '1';
    startInput.value = String(solo.startBar);
    startInput.className = 'chart-sec-input solo-start-input';
    startInput.setAttribute('aria-label', 'Solo ' + (idx + 1) + ' (section ' + (solo.sectionIndex + 1) + ') start bar');
    startCell.appendChild(startInput);
    tr.appendChild(startCell);

    const endCell = root.document.createElement('td');
    const endInput = root.document.createElement('input');
    endInput.type = 'number';
    endInput.step = '1';
    endInput.min = '1';
    endInput.value = String(solo.endBar);
    endInput.className = 'chart-sec-input solo-end-input';
    endInput.setAttribute('aria-label', 'Solo ' + (idx + 1) + ' (section ' + (solo.sectionIndex + 1) + ') end bar');
    endCell.appendChild(endInput);
    tr.appendChild(endCell);

    const lenCell = root.document.createElement('td');
    lenCell.appendChild(root.document.createTextNode(solo.lengthLabel));
    tr.appendChild(lenCell);

    const statusCell = root.document.createElement('td');
    const statusMsg = root.document.createElement('span');
    statusMsg.className = 'solo-row-msg';
    statusMsg.setAttribute('role', 'status');
    statusMsg.setAttribute('aria-live', 'polite');
    if (solo.warning) setSoloMessage(statusMsg, 'warn', solo.warning);
    else setSoloMessage(statusMsg, '', '');
    statusCell.appendChild(statusMsg);
    tr.appendChild(statusCell);

    const rowObj = { tr, secCell, sideCell, beatsCell, startInput, endInput, lenCell, statusMsg, solo, replaced: false };

    const commitMove = (edge, inputEl, originalBar, isCommitted, markCommitted) => {
      if (isCommitted() || rowObj.replaced || state.rebuildingSolos || state.committingSolo) return;
      const trimmed = String(inputEl.value).trim();
      const aligned = edge === 'start' ? solo.startAligned : solo.endAligned;
      if (/^-?\d+$/.test(trimmed) && Number(trimmed) === originalBar && aligned) {
        return;
      }
      const parsed = root.SongChartTool.chartFromFields(readFormFields());
      const moveFn = edge === 'start' ? root.SongChartTool.moveSoloStart : root.SongChartTool.moveSoloEnd;
      const res = moveFn(parsed.chart, solo.sectionIndex, inputEl.value);
      if (!res.ok) {
        inputEl.value = String(originalBar);
        setSoloMessage(statusMsg, 'error', res.error);
        return;
      }
      if (chartsEqual(parsed.chart, res.chart)) return;
      markCommitted();
      closeChartSwitch(false);
      state.committingSolo = true;
      try {
        for (let i = 0; i < state.sectionRows.length && i < res.chart.sections.length; i++) {
          state.sectionRows[i].beatsInput.value = String(res.chart.sections[i].beats);
        }
        state.dirty = true;
        updateLiveStatus();
        touchSavedWork();
      } finally {
        state.committingSolo = false;
      }
    };

    const wireBarInput = (inputEl, edge, originalBar) => {
      let committed = false;
      const onCommit = () => commitMove(
        edge,
        inputEl,
        originalBar,
        () => committed,
        () => { committed = true; }
      );
      inputEl.addEventListener('change', onCommit);
      inputEl.addEventListener('keydown', ev => {
        if (ev && ev.key === 'Enter') {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          onCommit();
        }
      });
    };

    wireBarInput(startInput, 'start', solo.startBar);
    wireBarInput(endInput, 'end', solo.endBar);

    return rowObj;
  }

  function renderSolos(parsed) {
    if (state.rebuildingSolos) return;
    state.rebuildingSolos = true;
    try {
      const tbody = $('soloBody');
      let focusTarget = null;
      const activeEl = root.document ? root.document.activeElement : null;
      if (activeEl) {
        for (const rowObj of state.soloRows) {
          if (rowObj.startInput === activeEl) {
            focusTarget = { sectionIndex: rowObj.solo.sectionIndex, edge: 'start' };
            break;
          }
          if (rowObj.endInput === activeEl) {
            focusTarget = { sectionIndex: rowObj.solo.sectionIndex, edge: 'end' };
            break;
          }
        }
      }
      for (const rowObj of state.soloRows) rowObj.replaced = true;
      state.soloRows = [];
      if (!tbody) return;
      clearEl(tbody);

      if (!hasActiveChart()) {
        state.soloCount = 0;
        setText('soloCount', 'Solos: -');
        return;
      }

      const sections = parsed && parsed.chart && Array.isArray(parsed.chart.sections) ? parsed.chart.sections : null;
      const sectionsValid = Boolean(sections) && sections.every(
        s => s && Number.isInteger(s.beats) && s.beats >= 1 && Number.isInteger(s.type)
      );
      if (!sectionsValid) {
        state.soloCount = null;
        setText('soloCount', 'Solos: -');
        const tr = root.document.createElement('tr');
        const td = root.document.createElement('td');
        td.setAttribute('colspan', '7');
        td.className = 'solo-empty';
        td.appendChild(root.document.createTextNode('Fix section errors to view and edit solos.'));
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      const solos = root.SongChartTool.listSolos(parsed.chart);
      state.soloCount = solos.length;
      setText('soloCount', 'Solos: ' + solos.length);
      if (!solos.length) {
        const tr = root.document.createElement('tr');
        const td = root.document.createElement('td');
        td.setAttribute('colspan', '7');
        td.className = 'solo-empty';
        td.appendChild(root.document.createTextNode('No solos (type 1 or 2 sections) in this chart.'));
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      for (let i = 0; i < solos.length; i++) {
        const rowObj = createSoloRow(solos[i], i);
        state.soloRows.push(rowObj);
        tbody.appendChild(rowObj.tr);
      }
      if (focusTarget) {
        const match = state.soloRows.find(r => r.solo.sectionIndex === focusTarget.sectionIndex);
        const targetEl = match ? (focusTarget.edge === 'start' ? match.startInput : match.endInput) : null;
        if (targetEl && typeof targetEl.focus === 'function') targetEl.focus();
      }
    } finally {
      state.rebuildingSolos = false;
    }
  }

  function renderRests(parsed) {
    const tbody = $('restBody');
    if (tbody) clearEl(tbody);

    if (!hasActiveChart()) {
      state.restCount = 0;
      setText('restCount', 'Rests: -');
      return;
    }

    const chart = parsed && parsed.chart ? parsed.chart : null;
    const sections = chart && Array.isArray(chart.sections) ? chart.sections : null;
    const sectionsValid = Boolean(sections) && sections.every(
      s => s && Number.isInteger(s.beats) && s.beats >= 1 && Number.isInteger(s.type)
    );
    if (!sectionsValid) {
      state.restCount = null;
      setText('restCount', 'Rests: -');
      if (tbody) {
        const tr = root.document.createElement('tr');
        const td = root.document.createElement('td');
        td.setAttribute('colspan', '4');
        td.className = 'solo-empty';
        td.appendChild(root.document.createTextNode('Fix section errors to view rests.'));
        tr.appendChild(td);
        tbody.appendChild(tr);
      }
      return;
    }

    const hasTempo = Number.isInteger(chart.frames) && chart.frames > 0 && Number.isInteger(chart.beats) && chart.beats > 0;
    const fps = root.SongChart && typeof root.SongChart.FPS === 'number' ? root.SongChart.FPS : (53693175 / 897619);
    const rests = [];
    let beat = 0;
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const startBeat = beat;
      beat += sec.beats;
      if (sec.type !== 0) continue;
      const startBar = startBeat % 4 === 0
        ? String(startBeat / 4 + 1)
        : String(Number((startBeat / 4 + 1).toFixed(2)));
      const seconds = hasTempo ? (sec.beats * chart.frames) / (chart.beats * fps) : null;
      rests.push({
        sectionNumber: i + 1,
        startBar,
        beats: sec.beats,
        seconds
      });
    }

    state.restCount = rests.length;
    setText('restCount', 'Rests: ' + rests.length);
    if (!tbody) return;
    if (!rests.length) {
      const tr = root.document.createElement('tr');
      const td = root.document.createElement('td');
      td.setAttribute('colspan', '4');
      td.className = 'solo-empty';
      td.appendChild(root.document.createTextNode('No rests (type 0 sections) in this chart.'));
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const rest of rests) {
      const tr = root.document.createElement('tr');

      const secCell = root.document.createElement('td');
      secCell.appendChild(root.document.createTextNode(String(rest.sectionNumber)));
      tr.appendChild(secCell);

      const barCell = root.document.createElement('td');
      barCell.appendChild(root.document.createTextNode(rest.startBar));
      tr.appendChild(barCell);

      const beatsCell = root.document.createElement('td');
      beatsCell.appendChild(root.document.createTextNode(String(rest.beats)));
      tr.appendChild(beatsCell);

      const secTimeCell = root.document.createElement('td');
      secTimeCell.appendChild(root.document.createTextNode(formatSeconds(rest.seconds)));
      tr.appendChild(secTimeCell);

      tbody.appendChild(tr);
    }
  }

  function updateExportButtons(currentProblems) {
    const dlEl = $('downloadMod');
    const sendEl = $('sendToBuilder');
    const testEl = $('testSong');
    if (testEl) testEl.hidden = !hasActiveChart();
    const hasProbs = Array.isArray(currentProblems) && currentProblems.length > 0;

    if (state.mode === 'original') {
      if (dlEl) dlEl.disabled = true;
      if (sendEl) {
        const hasSavedChanges = changedSongs().length > 0;
        const hasValidUnapplied = hasUnappliedEdits() && !hasProbs;
        const currentBroken = hasUnappliedEdits() && hasProbs;
        sendEl.disabled = state.sending || currentBroken || !(hasSavedChanges || hasValidUnapplied);
      }
      return;
    }

    if (sendEl) sendEl.disabled = true;
    if (!dlEl) return;
    if (state.mode !== 'ce' || !state.session) {
      dlEl.disabled = true;
      return;
    }
    const hasSavedChanges = state.session.changedRows().length > 0;
    const hasValidUnapplied = hasUnappliedEdits() && !hasProbs;
    dlEl.disabled = !(hasSavedChanges || hasValidUnapplied);
  }

  function updateEditorVisibility() {
    const show = hasActiveChart();
    const editorEl = $('editorPanel');
    const exportEl = $('exportPanel');
    if (editorEl) editorEl.hidden = !show;
    if (exportEl) exportEl.hidden = !show;
  }

  function updateDetailsSummaries() {
    setText('sectionsSummary', 'Section list (' + state.sectionRows.length + ')');
    const s = state.soloCount === null ? '-' : state.soloCount;
    const r = state.restCount === null ? '-' : state.restCount;
    const soloWord = state.soloCount === 1 ? 'solo' : 'solos';
    const restWord = state.restCount === 1 ? 'rest' : 'rests';
    setText('solosRestsSummary', 'Solos and rests (' + s + ' ' + soloWord + ', ' + r + ' ' + restWord + ')');
  }

  function detailsIdForProblem(msg) {
    const s = String(msg || '');
    if (/^(First beat|firstBeat|Frames|frames|Beats|beats|Intro beats|introBeats|Chart ends at|Song length|Stop time)\b/.test(s)) {
      return 'timingDetails';
    }
    if (/^(Section\b|Sections\b|sections\b|Chart must have at least one section|Chart has \d+ sections|Chart is \d+ bytes)/.test(s)) {
      return 'sectionsDetails';
    }
    return null;
  }

  function openDetailsForNewProblems(problems) {
    const current = new Set(Array.isArray(problems) ? problems.map(String) : []);
    for (const prev of Array.from(state.seenProblems)) {
      if (!current.has(prev)) state.seenProblems.delete(prev);
    }
    for (const msg of current) {
      if (state.seenProblems.has(msg)) continue;
      state.seenProblems.add(msg);
      const detailsId = detailsIdForProblem(msg);
      if (!detailsId) continue;
      const detailsEl = $(detailsId);
      if (detailsEl && !detailsEl.open) detailsEl.open = true;
    }
  }

  function closeAllDetails() {
    for (const id of ['timingDetails', 'sectionsDetails', 'solosRestsDetails']) {
      const el = $(id);
      if (el) el.open = false;
    }
    state.seenProblems.clear();
  }

  function updateLiveStatus(overrideMessage) {
    updateEditorVisibility();
    updateSectionRowMetadata();
    setText('addSectionMessage', '');
    const applyEl = $('applyChart');
    const undoEl = $('undoChart');

    if (!hasActiveChart()) {
      setText('statBpm', '-');
      setText('statStart', '-');
      setText('statEnd', '-');
      setText('statStop', '-');
      setText('sectionUsage', '');
      setText('sectionSum', 'Section beats: -');
      renderSolos(null);
      renderRests(null);
      updateDetailsSummaries();
      setStatusBox('chartStatus', '', '');
      setStatusBox('songLengthStatus', '', '');
      if (applyEl) applyEl.disabled = true;
      if (undoEl) undoEl.disabled = true;
      if (state.timeline) state.timeline.clear();
      updateExportButtons([]);
      return;
    }

    const fields = readFormFields();
    const checked = validateFields(fields);
    const info = root.SongChartTool.summary(checked.chart);

    setText('statBpm', formatBpm(info.bpm));
    setText('statStart', formatSeconds(info.startSeconds));
    setText('statEnd', formatSeconds(info.endSeconds));

    if (state.mode === 'original') {
      const entry = getCurrentSongEntry();
      setText('statStop', entry ? formatSeconds(entry.seconds) : '-');
      const maxSec = maxSectionsForEntry(entry);
      setText('sectionUsage', state.sectionRows.length + ' of ' + maxSec + ' sections used');
    } else {
      setText('statStop', '-');
      setText('sectionUsage', '');
    }

    const targetBeatsText = checked.chart && typeof checked.chart.beats === 'number' ? String(checked.chart.beats) : '?';
    let sumText = 'Section beats: ' + info.sectionBeats + ' / ' + targetBeatsText;
    if (checked.chart && typeof checked.chart.beats === 'number' && info.sectionBeats !== checked.chart.beats) {
      const diff = info.sectionBeats - checked.chart.beats;
      sumText += ' (' + (diff > 0 ? '+' : '') + diff + ')';
    }
    setText('sectionSum', sumText);
    renderSolos(checked);
    renderRests(checked);
    updateDetailsSummaries();
    updateChangedCount();
    openDetailsForNewProblems(checked.problems);

    if (checked.problems.length > 0) {
      const heading = overrideMessage || 'Fix these problems before applying:';
      setStatusBox('chartStatus', 'error', heading, checked.problems);
      if (applyEl) applyEl.disabled = true;
    } else if (checked.warnings && checked.warnings.length > 0) {
      const heading = overrideMessage || (hasUnappliedEdits() ? 'Chart is valid (unapplied edits).' : 'Chart is valid.');
      setStatusBox('chartStatus', 'warn', heading, checked.warnings);
      if (applyEl) applyEl.disabled = false;
    } else {
      const heading = overrideMessage || (hasUnappliedEdits() ? 'Chart is valid (unapplied edits).' : 'Chart is valid.');
      setStatusBox('chartStatus', 'ok', heading);
      if (applyEl) applyEl.disabled = false;
    }

    if (state.mode === 'ce') {
      const lenEl = $('songLength');
      const lenNotes = root.SongChartTool.songLengthNotes(checked.chart, lenEl ? lenEl.value : '');
      if (lenNotes.length === 0) {
        setStatusBox('songLengthStatus', '', '');
      } else {
        const kind = lenNotes.some(n => n.level === 'error') ? 'error' : 'warn';
        if (lenNotes.length === 1) {
          setStatusBox('songLengthStatus', kind, lenNotes[0].text);
        } else {
          setStatusBox('songLengthStatus', kind, '', lenNotes.map(n => n.text));
        }
      }
    } else {
      setStatusBox('songLengthStatus', '', '');
    }

    if (undoEl) {
      const changed = state.mode === 'original'
        ? isSongChanged(state.currentSong)
        : state.session.isChanged(state.currentRow, state.currentTrack);
      undoEl.disabled = !(changed || hasUnappliedEdits());
    }
    if (state.timeline) {
      const maxSec = currentMaxSections();
      if (checked.problems.length > 0) {
        state.timeline.setChart(null, { invalid: true, maxSections: maxSec });
      } else {
        state.timeline.setChart(checked.chart, { invalid: false, maxSections: maxSec });
      }
    }
    updateExportButtons(checked.problems);
  }

  function renderRowSelect() {
    const rowEl = $('rowSelect');
    if (!rowEl) return;
    clearEl(rowEl);
    if (state.mode !== 'ce' || !state.session || !state.rows.length) {
      rowEl.value = '';
      rowEl.disabled = true;
      return;
    }
    for (const row of state.rows) {
      const entries = state.session.entries(row);
      const changed = state.session.isChanged(row);
      const opt = root.document.createElement('option');
      opt.value = String(row);
      const label = 'Row ' + row + ' (' + entries.length + (entries.length === 1 ? ' chart' : ' charts') + ')' + (changed ? ' (changed)' : '');
      opt.appendChild(root.document.createTextNode(label));
      rowEl.appendChild(opt);
    }
    rowEl.disabled = false;
    if (state.currentRow !== null) rowEl.value = String(state.currentRow);
  }

  function renderChartSelect() {
    const chartEl = $('chartSelect');
    if (!chartEl) return;
    clearEl(chartEl);

    if (state.mode === 'original') {
      if (!state.songs.length) {
        chartEl.value = '';
        chartEl.disabled = true;
        return;
      }
      for (let i = 0; i < state.songs.length; i++) {
        const entry = state.songs[i];
        const chart = state.savedCharts[i];
        const info = root.SongChartTool.summary(chart);
        const changed = isSongChanged(i);
        const opt = root.document.createElement('option');
        opt.value = String(entry.song);
        const label = songTitle(entry.song) + ' - ' + formatBpm(info.bpm) + ', ' + chart.beats + ' beats' + (changed ? ' (changed)' : '');
        opt.appendChild(root.document.createTextNode(label));
        chartEl.appendChild(opt);
      }
      chartEl.disabled = false;
      if (state.currentSong !== null) chartEl.value = String(state.currentSong);
      return;
    }

    if (state.mode !== 'ce' || !state.session || state.currentRow === null) {
      chartEl.value = '';
      chartEl.disabled = true;
      return;
    }
    const entries = state.session.entries(state.currentRow);
    for (const entry of entries) {
      const info = root.SongChartTool.summary(entry.chart);
      const changed = state.session.isChanged(state.currentRow, entry.track);
      const opt = root.document.createElement('option');
      opt.value = String(entry.track);
      const label = 'Track ' + entry.track + ' - ' + formatBpm(info.bpm) + ', ' + entry.chart.beats + ' beats' + (changed ? ' (changed)' : '');
      opt.appendChild(root.document.createTextNode(label));
      chartEl.appendChild(opt);
    }
    chartEl.disabled = false;
    if (state.currentTrack !== null) chartEl.value = String(state.currentTrack);
  }

  function changedChartCount() {
    if (state.mode === 'original') return changedSongs().length;
    if (state.mode === 'ce' && state.session) {
      let count = 0;
      for (const row of state.rows) {
        for (const entry of state.session.entries(row)) {
          if (state.session.isChanged(row, entry.track)) count++;
        }
      }
      return count;
    }
    return 0;
  }

  function updateChangedCount() {
    const count = changedChartCount();
    const text = count + (count === 1 ? ' chart changed' : ' charts changed');
    setText('changedCount', text + (hasActiveChart() && state.dirty ? ', this edit is not applied yet' : ''));
  }

  function renderChangedList() {
    updateChangedCount();
    const listEl = $('changedList');
    if (!listEl) return;
    clearEl(listEl);

    if (state.mode === 'original') {
      const changed = changedSongs();
      if (!changed.length) {
        const li = root.document.createElement('li');
        li.className = 'none';
        li.appendChild(root.document.createTextNode('No charts changed yet.'));
        listEl.appendChild(li);
        return;
      }
      for (const item of changed) {
        const info = root.SongChartTool.summary(item.chart);
        const li = root.document.createElement('li');
        li.appendChild(
          root.document.createTextNode(
            item.title + ' - ' + formatBpm(info.bpm) + ', ' + item.chart.beats + ' beats, ' + item.chart.sections.length + ' sections'
          )
        );
        listEl.appendChild(li);
      }
      return;
    }

    if (state.mode !== 'ce' || !state.session) {
      const li = root.document.createElement('li');
      li.className = 'none';
      li.appendChild(root.document.createTextNode('No charts changed yet.'));
      listEl.appendChild(li);
      return;
    }
    const changed = state.session.changedRows();
    if (!changed.length) {
      const li = root.document.createElement('li');
      li.className = 'none';
      li.appendChild(root.document.createTextNode('No charts changed yet.'));
      listEl.appendChild(li);
      return;
    }
    for (const item of changed) {
      const li = root.document.createElement('li');
      li.appendChild(root.document.createTextNode('Row ' + item.row + ' - ' + item.note));
      listEl.appendChild(li);
    }
  }

  function populateFormFromChart(chart) {
    const firstBeatEl = $('firstBeat');
    const framesEl = $('frames');
    const beatsEl = $('beats');
    const introBeatsEl = $('introBeats');
    const bpmEl = $('bpmInput');

    if (firstBeatEl) firstBeatEl.value = String(chart.firstBeat);
    if (framesEl) framesEl.value = String(chart.frames);
    if (beatsEl) beatsEl.value = String(chart.beats);
    if (introBeatsEl) introBeatsEl.value = String(chart.introBeats);
    if (bpmEl) bpmEl.value = '';
    setText('bpmMessage', '');

    renderSections(chart.sections);
    setFormEnabled(true);
  }

  function loadChartIntoForm(row, track) {
    state.currentRow = row;
    state.currentTrack = track;
    state.dirty = false;
    state.seenProblems.clear();

    const chart = getSavedChart(row, track);
    if (!chart) return;

    if (state.timeline) {
      state.timeline.stop();
      state.timeline.resetUndo();
    }
    populateFormFromChart(chart);
    renderRowSelect();
    renderChartSelect();
    updateLiveStatus();
  }

  function loadSongIntoForm(songIndex) {
    state.currentSong = songIndex;
    state.dirty = false;
    state.seenProblems.clear();

    const chart = state.savedCharts[songIndex];
    if (!chart) return;

    if (state.timeline) {
      state.timeline.stop();
      state.timeline.resetUndo();
    }
    populateFormFromChart(chart);
    renderRowSelect();
    renderChartSelect();
    updateLiveStatus();
  }

  function clearWorkspace() {
    closeChartSwitch(false);
    state.leftCharts.clear();
    if (state.savedBar) state.savedBar.close();
    state.mode = null;
    state.sharedId = null;
    state.archiveBytes = null;
    state.fileName = '';
    state.session = null;
    state.rows = [];
    state.currentRow = null;
    state.currentTrack = null;
    state.songs = [];
    state.origCharts = [];
    state.savedCharts = [];
    state.currentSong = null;
    state.dirty = false;
    for (const rowObj of state.soloRows) rowObj.replaced = true;
    state.sectionRows = [];
    state.soloRows = [];

    for (const id of ['firstBeat', 'frames', 'beats', 'introBeats', 'bpmInput']) {
      const el = $(id);
      if (el) el.value = '';
    }
    setText('bpmMessage', '');
    clearEl($('sectionBody'));
    clearEl($('soloBody'));
    clearEl($('restBody'));
    closeAllDetails();
    setFormEnabled(false);
    updateModeUi();
    renderRowSelect();
    renderChartSelect();
    renderChangedList();
    setStatusBox('exportStatus', '', '');
    updateLiveStatus();
  }

  function applyCurrentChart() {
    closeChartSwitch(false);
    if (!hasActiveChart()) return false;
    const checked = validateFields(readFormFields());
    if (checked.problems.length > 0) {
      updateLiveStatus('Cannot apply: fix these problems first.');
      return false;
    }

    if (state.mode === 'original') {
      state.savedCharts[state.currentSong] = cloneChart(checked.chart);
      state.dirty = false;
      renderChartSelect();
      renderChangedList();
      updateLiveStatus('Applied changes to ' + songTitle(state.currentSong) + '.');
      touchSavedWork();
      return true;
    }

    try {
      state.session.setChart(state.currentRow, state.currentTrack, checked.chart);
    } catch (err) {
      const probs = err && Array.isArray(err.problems) ? err.problems : [err && err.message ? err.message : String(err)];
      setStatusBox('chartStatus', 'error', 'Could not apply chart:', probs);
      return false;
    }
    state.dirty = false;
    renderRowSelect();
    renderChartSelect();
    renderChangedList();
    updateLiveStatus('Applied changes to track ' + state.currentTrack + ' in row ' + state.currentRow + '.');
    touchSavedWork();
    return true;
  }

  function commitUnappliedIfAny(actionLabel) {
    if (!hasUnappliedEdits()) return true;
    const checked = validateFields(readFormFields());
    if (checked.problems.length > 0) {
      const rowEl = $('rowSelect');
      const chartEl = $('chartSelect');
      if (state.mode === 'original') {
        if (chartEl && state.currentSong !== null) chartEl.value = String(state.currentSong);
      } else {
        if (rowEl && state.currentRow !== null) rowEl.value = String(state.currentRow);
        if (chartEl && state.currentTrack !== null) chartEl.value = String(state.currentTrack);
      }
      updateLiveStatus('Cannot ' + actionLabel + ' while the current chart has problems. Fix them or undo changes first.');
      return false;
    }
    return applyCurrentChart();
  }

  function onRowChange() {
    if (state.mode !== 'ce' || !state.session) return;
    const rowEl = $('rowSelect');
    const nextRow = rowEl ? Number(rowEl.value) : NaN;
    if (!Number.isInteger(nextRow) || nextRow === state.currentRow) return;
    if (!commitUnappliedIfAny('switch rows')) return;

    const entries = state.session.entries(nextRow);
    if (!entries.length) return;
    loadChartIntoForm(nextRow, entries[0].track);
  }

  function checkChartForSong(songIndex, chart) {
    const entry = state.songs[songIndex];
    if (!entry) return { problems: ['That song is not available on this disc.'], warnings: [] };
    const plan = root.SongDisc.planSong({
      songs: state.songs,
      song: entry.song,
      chart,
      seconds: entry.seconds
    });
    const problems = Array.isArray(plan.problems) ? plan.problems.slice() : [];
    const warnings = Array.isArray(plan.warnings) ? plan.warnings.slice() : [];
    const maxSec = maxSectionsForEntry(entry);
    const secCount = chart && Array.isArray(chart.sections) ? chart.sections.length : 0;
    if (maxSec > 0 && secCount > maxSec && !problems.some(p => /sections/i.test(p))) {
      problems.push('Chart has ' + secCount + ' sections, but only ' + maxSec + ' sections fit.');
    }
    return { problems, warnings };
  }

  function renderChartSwitch(oldSong, newSong, fit) {
    const panel = $('chartSwitch');
    const titleEl = $('chartSwitchTitle');
    const textEl = $('chartSwitchText');
    const probEl = $('chartSwitchProblems');
    const moveEl = $('chartSwitchMove');
    const leaveEl = $('chartSwitchLeave');
    const cancelEl = $('chartSwitchCancel');

    const oldTitle = songTitle(state.songs[oldSong].song);
    const newTitle = songTitle(state.songs[newSong].song);
    const hasProblems = fit.problems.length > 0;
    const listItems = hasProblems ? fit.problems : fit.warnings;

    if (titleEl) titleEl.textContent = 'You changed the chart of ' + oldTitle;
    const parts = ['What should happen to your chart when you switch to ' + newTitle + '?'];
    if (isSongChanged(newSong)) {
      parts.push(newTitle + ' already has a chart you changed. Moving replaces it.');
    }
    if (hasProblems) {
      parts.push('Your chart does not fit ' + newTitle + ':');
    }
    if (textEl) textEl.textContent = parts.join(' ');

    if (probEl) {
      clearEl(probEl);
      if (listItems.length > 0) {
        probEl.hidden = false;
        probEl.dataset.kind = hasProblems ? 'error' : 'warn';
        for (const item of listItems) {
          const li = root.document.createElement('li');
          li.textContent = String(item);
          probEl.appendChild(li);
        }
      } else {
        probEl.hidden = true;
        probEl.dataset.kind = '';
      }
    }

    if (moveEl) {
      moveEl.textContent = 'Move my chart to ' + newTitle;
      moveEl.disabled = hasProblems;
    }
    if (leaveEl) leaveEl.textContent = 'Leave it on ' + oldTitle;
    if (cancelEl) cancelEl.textContent = 'Cancel';

    if (panel) panel.hidden = false;
    const focusEl = moveEl && !moveEl.disabled ? moveEl : leaveEl;
    if (focusEl && typeof focusEl.focus === 'function') focusEl.focus();
  }

  function openChartSwitch(nextSong, chart) {
    const oldSong = state.currentSong;
    const chartEl = $('chartSelect');
    if (chartEl && oldSong !== null) chartEl.value = String(oldSong);
    state.pendingSwitch = { fromSong: oldSong, toSong: nextSong };
    const fit = checkChartForSong(nextSong, chart);
    renderChartSwitch(oldSong, nextSong, fit);
  }

  function closeChartSwitch(returnFocus) {
    const wasOpen = Boolean(state.pendingSwitch);
    state.pendingSwitch = null;
    const panel = $('chartSwitch');
    if (panel) panel.hidden = true;
    const probEl = $('chartSwitchProblems');
    if (probEl) {
      clearEl(probEl);
      probEl.hidden = true;
      probEl.dataset.kind = '';
    }
    if (wasOpen && returnFocus) {
      const chartEl = $('chartSelect');
      if (chartEl && typeof chartEl.focus === 'function') chartEl.focus();
    }
  }

  function onChartSwitchMove() {
    if (!state.pendingSwitch || state.mode !== 'original') return;
    const { fromSong, toSong } = state.pendingSwitch;
    if (fromSong !== state.currentSong || !state.songs[toSong]) {
      closeChartSwitch(false);
      return;
    }
    const parsed = root.SongChartTool.chartFromFields(readFormFields());
    const fit = allFieldsNumeric(parsed.chart)
      ? checkChartForSong(toSong, parsed.chart)
      : { problems: parsed.problems.slice(), warnings: [] };
    if (fit.problems.length > 0) {
      renderChartSwitch(fromSong, toSong, fit);
      return;
    }
    const oldTitle = songTitle(state.songs[fromSong].song);
    const newTitle = songTitle(state.songs[toSong].song);
    state.savedCharts[toSong] = cloneChart(parsed.chart);
    state.savedCharts[fromSong] = cloneChart(state.origCharts[fromSong]);
    state.leftCharts.delete(fromSong);
    state.leftCharts.delete(toSong);
    closeChartSwitch(true);
    loadSongIntoForm(toSong);
    renderChangedList();
    updateLiveStatus('Moved your chart to ' + newTitle + '. ' + oldTitle + ' has its original chart again.');
    touchSavedWork();
  }

  function onChartSwitchLeave() {
    if (!state.pendingSwitch || state.mode !== 'original') return;
    const { fromSong, toSong } = state.pendingSwitch;
    if (fromSong !== state.currentSong || !state.songs[toSong]) {
      closeChartSwitch(false);
      return;
    }
    const oldTitle = songTitle(state.songs[fromSong].song);
    closeChartSwitch(true);
    if (!commitUnappliedIfAny('switch songs')) return;
    state.leftCharts.set(fromSong, cloneChart(state.savedCharts[fromSong]));
    loadSongIntoForm(toSong);
    updateLiveStatus('Your changed chart is still on ' + oldTitle + '. Pick that song again to see it.');
  }

  function onChartSwitchCancel() {
    if (!state.pendingSwitch) return;
    const chartEl = $('chartSelect');
    if (chartEl && state.currentSong !== null) chartEl.value = String(state.currentSong);
    closeChartSwitch(true);
  }

  function onChartChange() {
    const chartEl = $('chartSelect');
    if (state.mode === 'original') {
      const nextSong = chartEl ? Number(chartEl.value) : NaN;
      if (!Number.isInteger(nextSong) || nextSong < 0 || nextSong >= state.songs.length || nextSong === state.currentSong) {
        closeChartSwitch(false);
        return;
      }
      closeChartSwitch(false);
      const unapplied = hasUnappliedEdits();
      const songChanged = isSongChanged(state.currentSong);
      if (!unapplied && !songChanged) {
        loadSongIntoForm(nextSong);
        return;
      }
      const checked = validateFields(readFormFields());
      if (checked.problems.length > 0) {
        if (!commitUnappliedIfAny('switch songs')) return;
        if (chartEl && state.currentSong !== null) chartEl.value = String(state.currentSong);
        updateLiveStatus('Cannot switch songs while the current chart has problems. Fix them or undo changes first.');
        return;
      }
      const leftChart = state.leftCharts.get(state.currentSong);
      if (leftChart && chartsEqual(checked.chart, leftChart)) {
        if (!commitUnappliedIfAny('switch songs')) return;
        loadSongIntoForm(nextSong);
        return;
      }
      openChartSwitch(nextSong, checked.chart);
      return;
    }

    if (state.mode !== 'ce' || !state.session || state.currentRow === null) return;
    const nextTrack = chartEl ? Number(chartEl.value) : NaN;
    if (!Number.isInteger(nextTrack) || nextTrack === state.currentTrack) return;
    if (!commitUnappliedIfAny('switch charts')) return;

    loadChartIntoForm(state.currentRow, nextTrack);
  }

  // Plans a new last section: it fills beats that no section covers yet, else it makes the chart longer at the same tempo.
  function planAddedSection() {
    const chart = root.SongChartTool.chartFromFields(readFormFields()).chart;
    if (!allFieldsNumeric(chart) || chart.beats < 1 || chart.frames < 1) {
      return { error: 'Fix the problems listed below first.' };
    }
    const maxSec = currentMaxSections();
    if (chart.sections.length >= maxSec) {
      return { error: 'This song can hold ' + maxSec + ' sections and all are used. Join or remove one first.' };
    }
    const open = chart.beats - chart.sections.reduce((sum, sec) => sum + sec.beats, 0);
    if (open < 0) return { error: 'The sections are already longer than Beats. Make them match first.' };
    if (open > 0) return { added: Math.min(open, 255), beats: chart.beats, frames: chart.frames };

    const entry = state.mode === 'original' ? getCurrentSongEntry() : null;
    const lastFrame = entry && Number.isFinite(entry.seconds) ? entry.seconds * root.SongChart.FPS : Infinity;
    for (let added = 16; added >= 4; added -= 4) {
      const beats = chart.beats + added;
      const frames = Math.round((chart.frames * beats) / chart.beats);
      if (beats <= root.SongChart.MAX_BEATS && frames <= 32767 && chart.firstBeat + frames <= lastFrame) return { added, beats, frames };
    }
    return { error: 'There is no room for another bar at the end of this song. To get more sections, use Split at playhead.' };
  }

  function onAddSection() {
    closeChartSwitch(false);
    if (!hasActiveChart()) return;
    const tbody = $('sectionBody');
    if (!tbody) return;
    const plan = planAddedSection();
    if (plan.error) {
      setText('addSectionMessage', plan.error);
      if (state.timeline) state.timeline.showNotice('warn', plan.error);
      return;
    }
    const rowObj = createSectionRow(plan.added, '0');
    state.sectionRows.push(rowObj);
    tbody.appendChild(rowObj.tr);
    const beatsEl = $('beats');
    const framesEl = $('frames');
    if (beatsEl) beatsEl.value = String(plan.beats);
    if (framesEl) framesEl.value = String(plan.frames);
    state.dirty = true;
    updateLiveStatus();
    if (state.timeline) state.timeline.selectSection(state.sectionRows.length - 1);
    setText('addSectionMessage', 'Added section ' + state.sectionRows.length + ' at the end: ' + plan.added + ' beats, Nobody.');
    touchSavedWork();
  }

  function onSetLengthFromBpm() {
    closeChartSwitch(false);
    if (!hasActiveChart()) return;
    const bpmEl = $('bpmInput');
    const beatsEl = $('beats');
    const framesEl = $('frames');
    const rawBpm = bpmEl ? bpmEl.value.trim() : '';
    const bpmVal = Number(rawBpm);
    if (!rawBpm || !Number.isFinite(bpmVal) || bpmVal <= 0) {
      setText('bpmMessage', 'BPM must be a positive number.');
      return;
    }
    const rawBeats = beatsEl ? beatsEl.value.trim() : '';
    if (!/^-?\d+$/.test(rawBeats) || Number(rawBeats) <= 0) {
      setText('bpmMessage', 'Enter a positive whole number of beats before setting length from BPM.');
      return;
    }
    const nextFrames = root.SongChart.framesFor(bpmVal, Number(rawBeats));
    if (framesEl) framesEl.value = String(nextFrames);
    setText('bpmMessage', 'Set length to ' + nextFrames + ' frames.');
    state.dirty = true;
    updateLiveStatus();
    touchSavedWork();
  }

  function onUndoChart() {
    closeChartSwitch(false);
    if (!hasActiveChart()) return;
    if (state.mode === 'original') {
      state.leftCharts.delete(state.currentSong);
      state.savedCharts[state.currentSong] = cloneChart(state.origCharts[state.currentSong]);
      loadSongIntoForm(state.currentSong);
      renderChangedList();
      updateLiveStatus('Restored ' + songTitle(state.currentSong) + ' to its original chart.');
      touchSavedWork();
      return;
    }
    state.session.resetChart(state.currentRow, state.currentTrack);
    loadChartIntoForm(state.currentRow, state.currentTrack);
    renderChangedList();
    updateLiveStatus('Restored track ' + state.currentTrack + ' to its original bytes.');
    touchSavedWork();
  }

  function triggerDownload(bytes, fileName) {
    const blob = new root.Blob([bytes], { type: 'application/zip' });
    const url = root.URL.createObjectURL(blob);
    const a = root.document.createElement('a');
    a.href = url;
    a.download = fileName;
    if (root.document.body) root.document.body.appendChild(a);
    a.click();
    a.remove();
    if (typeof root.setTimeout === 'function') root.setTimeout(() => root.URL.revokeObjectURL(url), 30000);
    else root.URL.revokeObjectURL(url);
  }

  async function onDownloadMod() {
    if (state.mode !== 'ce' || !state.session || !state.archiveBytes) return;
    setStatusBox('exportStatus', '', '');
    if (!commitUnappliedIfAny('download a mod package')) return;

    const changed = state.session.changedRows();
    if (!changed.length) {
      setStatusBox('exportStatus', 'error', 'No charts have been changed.');
      updateExportButtons([]);
      return;
    }

    const nameEl = $('modName');
    const authorEl = $('modAuthor');
    const name = nameEl ? nameEl.value : '';
    const author = authorEl ? authorEl.value : '';

    try {
      const pkg = await root.ModPackage.fromRows(state.archiveBytes, changed, { name, author });
      const fileName = root.ModPackage.fileName(name);
      triggerDownload(pkg.zip, fileName);
      setStatusBox('exportStatus', 'ok', 'Downloaded ' + fileName + ' (' + changed.length + (changed.length === 1 ? ' row' : ' rows') + ').');
    } catch (err) {
      const probs = err && Array.isArray(err.problems) ? err.problems : [err && err.message ? err.message : String(err)];
      setStatusBox('exportStatus', 'error', 'Could not build mod package:', probs);
    }
  }

  async function onSendToBuilder() {
    if (state.sending || state.mode !== 'original' || !state.songs.length) return;
    setStatusBox('exportStatus', '', '');

    if (hasUnappliedEdits()) {
      const checked = validateFields(readFormFields());
      if (checked.problems.length > 0) {
        updateLiveStatus('Cannot send to the ROM Builder while the current chart has problems.');
        setStatusBox('exportStatus', 'error', 'Cannot send to the ROM Builder:', checked.problems);
        return;
      }
      if (!applyCurrentChart()) return;
    }

    const changed = changedSongs();
    if (!changed.length) {
      setStatusBox('exportStatus', 'error', 'No songs have been changed.');
      updateExportButtons([]);
      return;
    }

    const allProblems = [];
    for (const item of changed) {
      const plan = root.SongDisc.planSong({
        songs: state.songs,
        song: item.song,
        chart: item.chart,
        seconds: item.entry.seconds
      });
      for (const prob of plan.problems) {
        allProblems.push(item.title + ': ' + prob);
      }
    }
    if (allProblems.length > 0) {
      setStatusBox('exportStatus', 'error', 'Cannot send to the ROM Builder:', allProblems);
      return;
    }

    if (!root.BuildQueue || typeof root.BuildQueue.add !== 'function') {
      setStatusBox('exportStatus', 'error', 'The ROM Builder queue is not available.');
      return;
    }

    const seq = state.openSeq;
    state.sending = true;
    const sendEl = $('sendToBuilder');
    if (sendEl) sendEl.disabled = true;
    try {
      for (const item of changed) {
        if (seq !== state.openSeq) return;
        await root.BuildQueue.add({
          tool: 'Song Charts',
          kind: 'song',
          label: item.title + ' chart',
          data: {
            song: item.song,
            title: item.title,
            chart: cloneChart(item.chart)
          }
        });
      }
      if (seq !== state.openSeq) return;
      setStatusBox(
        'exportStatus',
        'ok',
        'Sent ' + changed.length + (changed.length === 1 ? ' song chart' : ' song charts') + ' to the ROM Builder. Press "Add to my changes" there to include ' +
        (changed.length === 1 ? 'it.' : 'them.')
      );
    } catch (err) {
      if (seq !== state.openSeq) return;
      setStatusBox('exportStatus', 'error', err && err.message ? err.message : String(err));
    } finally {
      state.sending = false;
      if (seq === state.openSeq && hasActiveChart()) {
        updateExportButtons(validateFields(readFormFields()).problems);
      }
    }
  }

  // Hand the chart as it stands in the form to the Play tab of Character Editor. The sound comes from the disc.
  async function onTestSong() {
    if (!hasActiveChart()) return;
    const checked = validateFields(readFormFields());
    if (checked.problems.length > 0) {
      setStatusBox('exportStatus', 'error', 'Cannot test this chart:', checked.problems);
      return;
    }
    const song = state.mode === 'original' ? getCurrentSongEntry().song : state.currentTrack;
    try {
      await root.SongPracticeSource.handoff.put({
        title: songTitle(song) + ' chart', song, chart: cloneChart(checked.chart)
      });
      if (root.PageTabs) root.PageTabs.show('BAG2_Move_Viewer.html');
      else root.location.href = 'BAG2_Move_Viewer.html';
    } catch (err) {
      setStatusBox('exportStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function isJapaneseExeName(name) {
    return /^(SLPS|SLPM)_/i.test(String(name || '').trim());
  }

  function isUsaExeName(name) {
    return /^SLUS_011\.59$/i.test(String(name || '').trim());
  }

  async function peekMagic4(file) {
    if (!file || typeof file.slice !== 'function') return '';
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head.length < 4) return '';
    return String.fromCharCode(head[0], head[1], head[2], head[3]);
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
      /* Browser storage unavailable; local open still works. */
    }
  }

  // The disc is stored for the other pages first, so an early reload still finds it.
  async function finishOpen(fileKey, discToShare) {
    const sharing = discToShare ? saveSharedDisc(discToShare) : null;
    await openSavedWork(fileKey, state.fileName);
    await sharing;
  }

  async function loadCeRows(archive, fullBytes, found, fileName, seq, sharedId, discToShare) {
    const rowBytesByRow = new Map();
    let totalCharts = 0;
    for (const item of found) {
      const bytes = await archive.read(item.row);
      if (seq !== state.openSeq) return false;
      rowBytesByRow.set(item.row, bytes);
      totalCharts += item.entries.length;
    }

    closeChartSwitch(false);
    state.leftCharts.clear();
    state.mode = 'ce';
    state.sharedId = sharedId || null;
    state.archiveBytes = fullBytes;
    state.fileName = fileName;
    state.session = root.SongChartTool.createSession(rowBytesByRow);
    state.rows = found.map(item => item.row);
    state.songs = [];
    state.origCharts = [];
    state.savedCharts = [];
    state.currentSong = null;

    updateModeUi();
    const firstRow = found[0].row;
    const firstTrack = found[0].entries[0].track;
    loadChartIntoForm(firstRow, firstTrack);
    renderChangedList();
    setStatusBox(
      'openStatus',
      'ok',
      'Opened ' + state.fileName + ': found ' + found.length + (found.length === 1 ? ' chart row' : ' chart rows') + ' (' + totalCharts + (totalCharts === 1 ? ' chart' : ' charts') + '). ' + CE_REPLACE_ONLY_LINE
    );
    await finishOpen(computeCeFileKey(), discToShare);
    return seq === state.openSeq;
  }

  // Community Edition discs store BUST2.BIN packed; mod packages are made from its unpacked rows.
  async function unpackArchive(archive, seq) {
    if (seq === state.openSeq) setStatusBox('openStatus', '', 'Unpacking the Community Edition game data...');
    return root.LocalBust2.expand(archive);
  }

  async function openDirectDf2File(file, seq) {
    const archive = await root.LocalBust2.open(file);
    if (seq !== state.openSeq) return;

    const found = await root.SongChartTool.findChartRows(archive);
    if (seq !== state.openSeq) return;

    if (!found.length) {
      setStatusBox('openStatus', 'warn', 'No dance chart rows were found in this file.');
      return;
    }

    const fullBytes = archive.compressed ? await unpackArchive(archive, seq) : new Uint8Array(await file.arrayBuffer());
    if (seq !== state.openSeq) return;
    if (!discEditable(fullBytes, null)) {
      setStatusBox('openStatus', 'error', 'Only the original North American disc is supported here.');
      return;
    }

    await loadCeRows(archive, fullBytes, found, file.name || 'BUST2.BIN', seq, null);
  }

  // Remembers whether the opened game can be changed (disc-access.js); false when it cannot.
  function discEditable(archive, exe) {
    return !root.DiscAccess || root.DiscAccess.use(root.DiscAccess.of({ archive, exe })).editable;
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

    const archive = await root.LocalBust2.open(bytes);
    if (seq !== state.openSeq) return;

    if (!discEditable(bytes, resolvedExe)) {
      setStatusBox('openStatus', 'error', (resolvedExe && isJapaneseExeName(resolvedExe.name) ? 'This is a Japanese disc. ' : '') + 'Only the original North American disc is supported here.');
      return;
    }

    if (archive.compressed && resolvedExe && isJapaneseExeName(resolvedExe.name)) {
      setStatusBox('openStatus', 'error', 'This is a Japanese disc. Only the original North American disc is supported here.');
      return;
    }

    const found = await root.SongChartTool.findChartRows(archive);
    if (seq !== state.openSeq) return;

    if (found.length > 0) {
      const fullBytes = archive.compressed ? await unpackArchive(archive, seq) : bytes;
      if (seq !== state.openSeq) return;
      await loadCeRows(archive, fullBytes, found, name, seq, sharedId, shouldSave ? { name, bytes, exe: resolvedExe, seq } : null);
      return;
    }

    if (resolvedExe && isUsaExeName(resolvedExe.name) && resolvedExe.bytes) {
      const songs = root.SongDisc.readSongs({
        exe: resolvedExe.bytes,
        readRow: r => root.BAG2ArchiveEdit.rowBytes(bytes, r)
      });
      if (seq !== state.openSeq) return;

      closeChartSwitch(false);
      state.leftCharts.clear();
      state.mode = 'original';
      state.sharedId = sharedId || null;
      state.archiveBytes = bytes;
      state.fileName = name;
      state.session = null;
      state.rows = [];
      state.currentRow = null;
      state.currentTrack = null;
      state.songs = songs;
      state.origCharts = songs.map(s => cloneChart(s.chart));
      state.savedCharts = songs.map(s => cloneChart(s.chart));
      state.currentSong = 0;

      updateModeUi();
      loadSongIntoForm(0);
      renderChangedList();
      setStatusBox('openStatus', 'ok', 'Opened ' + state.fileName + ': found ' + songs.length + ' original game songs.');
      await finishOpen(computeOriginalFileKey(), shouldSave ? { name, bytes, exe: resolvedExe, seq } : null);
      return;
    }

    if (resolvedExe && isJapaneseExeName(resolvedExe.name)) {
      setStatusBox('openStatus', 'error', 'This is a Japanese disc. Only the original North American disc is supported here.');
      return;
    }

    if (resolvedExe && resolvedExe.name) {
      setStatusBox('openStatus', 'error', 'Only the original North American disc is supported here.');
      return;
    }

    setStatusBox('openStatus', 'warn', 'No dance charts were found in this game disc (.bin).');
  }

  async function openPickedFiles(files) {
    const seq = ++state.openSeq;
    clearWorkspace();
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) {
      setStatusBox('openStatus', '', 'Choose a game disc (.bin) to begin.');
      return;
    }

    const label = list[0].name || 'game disc (.bin)';
    setStatusBox('openStatus', '', 'Reading ' + label + '...');
    try {
      if (list.length === 1) {
        const magic = await peekMagic4(list[0]);
        if (seq !== state.openSeq) return;
        if (magic === 'DF2_') {
          await openDirectDf2File(list[0], seq);
          return;
        }
      }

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

  function onFileInputChange() {
    const fileEl = $('bust2File');
    const files = fileEl && fileEl.files ? Array.from(fileEl.files) : [];
    openPickedFiles(files);
  }

  async function openSongAudioFile(file) {
    const seq = ++state.audioSeq;
    if (!file) return;
    setText('songLengthMessage', 'Reading ' + (file.name || 'Song Audio package') + '...');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (seq !== state.audioSeq) return;
      const info = root.SongChartTool.readSongLength(bytes);
      const lenEl = $('songLength');
      if (lenEl) lenEl.value = String(Number(info.seconds.toFixed(6)));
      const label = info.title
        ? info.title + (info.track !== null ? ' (track ' + info.track + ')' : '')
        : (file.name || 'Song Audio package');
      setText('songLengthMessage', 'Loaded ' + formatSeconds(info.seconds) + ' from ' + label + '.');
      updateLiveStatus();
    } catch (err) {
      if (seq !== state.audioSeq) return;
      setText('songLengthMessage', err && err.message ? err.message : String(err));
    }
  }

  function onSongAudioFileChange() {
    const fileEl = $('songAudioFile');
    const file = fileEl && fileEl.files && fileEl.files[0];
    openSongAudioFile(file || null);
  }

  function init() {
    if (state.wired) return;
    state.wired = true;

    const fileEl = $('bust2File');
    const rowEl = $('rowSelect');
    const chartEl = $('chartSelect');
    const addSecEl = $('addSection');
    const bpmBtnEl = $('setBpmBtn');
    const applyEl = $('applyChart');
    const undoEl = $('undoChart');
    const dlEl = $('downloadMod');
    const sendEl = $('sendToBuilder');
    const songLenEl = $('songLength');
    const songAudioEl = $('songAudioFile');
    const testEl = $('testSong');
    if (testEl) testEl.addEventListener('click', onTestSong);

    if (fileEl) fileEl.addEventListener('change', onFileInputChange);
    if (rowEl) rowEl.addEventListener('change', onRowChange);
    if (chartEl) chartEl.addEventListener('change', onChartChange);
    const switchEl = $('chartSwitch');
    const switchMoveEl = $('chartSwitchMove');
    const switchLeaveEl = $('chartSwitchLeave');
    const switchCancelEl = $('chartSwitchCancel');
    if (switchMoveEl) switchMoveEl.addEventListener('click', onChartSwitchMove);
    if (switchLeaveEl) switchLeaveEl.addEventListener('click', onChartSwitchLeave);
    if (switchCancelEl) switchCancelEl.addEventListener('click', onChartSwitchCancel);
    if (switchEl) {
      switchEl.addEventListener('keydown', ev => {
        if (ev && ev.key === 'Escape' && state.pendingSwitch) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          onChartSwitchCancel();
        }
      });
    }
    if (addSecEl) addSecEl.addEventListener('click', onAddSection);
    const timelineAddEl = $('timelineAddBtn');
    if (timelineAddEl) timelineAddEl.addEventListener('click', onAddSection);
    if (bpmBtnEl) bpmBtnEl.addEventListener('click', onSetLengthFromBpm);
    if (applyEl) applyEl.addEventListener('click', applyCurrentChart);
    if (undoEl) undoEl.addEventListener('click', onUndoChart);
    if (dlEl) dlEl.addEventListener('click', onDownloadMod);
    if (sendEl) sendEl.addEventListener('click', onSendToBuilder);
    if (songAudioEl) songAudioEl.addEventListener('change', onSongAudioFileChange);
    if (songLenEl) {
      const onSongLengthEdit = () => {
        setText('songLengthMessage', '');
        updateLiveStatus();
      };
      songLenEl.addEventListener('input', onSongLengthEdit);
      songLenEl.addEventListener('change', onSongLengthEdit);
    }

    const onFieldEdit = () => {
      closeChartSwitch(false);
      state.dirty = true;
      updateLiveStatus();
      touchSavedWork();
    };
    for (const id of ['firstBeat', 'frames', 'beats', 'introBeats']) {
      const el = $(id);
      if (el) {
        el.addEventListener('input', onFieldEdit);
        el.addEventListener('change', onFieldEdit);
      }
    }

    if (root.SavedWorkBar && typeof root.SavedWorkBar.attach === 'function') {
      state.savedBar = root.SavedWorkBar.attach({
        container: $('savedWorkBar'),
        page: 'song-charts'
      });
    }
    if (root.SongTimeline && typeof root.SongTimeline.create === 'function' && $('songTimeline')) {
      state.timeline = root.SongTimeline.create({
        rootEl: $('songTimeline'),
        onChange: applyTimelineChart
      });
    }

    clearWorkspace();

    if (root.GameFile && typeof root.GameFile.follow === 'function') {
      state.stopFollow = root.GameFile.follow({
        apply: rec => {
          // Opening the other disc would throw away the charts changed here.
          if (!hasChartWork()) return openSharedRecord(rec);
          setStatusBox('openStatus', 'warn', 'Another page opened a game disc. This page kept ' + state.fileName +
            ' because you changed charts here. To switch, choose the other disc here.');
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

  return { init, openFile, openPickedFiles, openSharedRecord, openSongAudioFile, applyCurrentChart, onDownloadMod, onSendToBuilder };
});
