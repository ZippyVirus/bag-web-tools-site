/* Song Audio page DOM and Web Audio wiring for BAG2_Song_Audio.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongAudioPage = api;
})(globalThis, function (root) {
  'use strict';

  const SAMPLE_RATE_IN = 44100;
  const SAMPLE_RATE_OUT = 37800;
  const MAX_DURATION_SECONDS = 600;
  const MAX_SAMPLES_44100 = SAMPLE_RATE_IN * MAX_DURATION_SECONDS;
  const MAX_TRAILING_SECONDS = 10;
  const MAX_INTERVAL_DEVIATION = 0.25;
  const CHART_SLOT_BYTES = 64;
  const MAX_CHART_FILE_BYTES = 64 * 1024 * 1024;
  const ROW_BIN_RE = /^row[^/\\]*\.bin$/i;
  const SEVERITY_RANK = { error: 0, warning: 1 };
  const SHORT_SLOT_MAX_SECONDS = 180;
  const LONG_SLOT_MAX_SECONDS = 265;
  const DEFAULT_MAX_SECTIONS = 27;
  const MAX_CHART_BEATS = 416; // SongChart.MAX_BEATS
  const MAX_SECTION_BEATS = 255;
  const AUTO_FADE_OUT_MS = 1500;
  const SAVED_WORK_PAGE = 'song-audio';
  const SAVED_WORK_KEY = 'song';
  const MAX_SAVED_AUDIO_BYTES = 150 * 1024 * 1024;
  const TOO_LARGE_MSG = 'This song is too large to keep. Choose it again after a reload.';
  const SAVED_FIELD_IDS = [
    'songTitle', 'replaceTrack', 'trimStart', 'trimEnd', 'gainDb', 'fadeInMs', 'fadeOutMs',
    'bpmInput', 'firstBeatInput', 'origUseUntil', 'origStopSeconds',
    'origSongSelect', 'chartSelect',
    'completeStage', 'completeChartIndex', 'completeXaTrack', 'completeStopSeconds', 'completeSyncFrames'
  ];
  const SAVED_CHECK_IDS = [];
  const DIRECT_RESTORE_FIELD_IDS = [
    'songTitle', 'trimStart', 'trimEnd', 'gainDb', 'fadeInMs', 'fadeOutMs',
    'bpmInput', 'firstBeatInput', 'origUseUntil', 'origStopSeconds',
    'completeStage', 'completeChartIndex', 'completeXaTrack', 'completeStopSeconds', 'completeSyncFrames'
  ];
  const SECTION_TYPES = [
    { value: 0, label: 'Rest' },
    { value: 3, label: 'Both dance' },
    { value: 1, label: 'Player 1 solo' },
    { value: 2, label: 'Player 2 solo' }
  ];

  const $ = id => (root.document ? root.document.getElementById(id) : null);

  const state = {
    wired: false,
    openSeq: 0,
    editSeq: 0,
    converting: false,
    audioFile: null,
    chartFile: null,
    appliedCut: null,
    fileName: '',
    channels44100: null,
    inputChannels: 0,
    durationSeconds: 0,
    converted: null,
    stale: false,
    audioCtx: null,
    activeSource: null,
    playingKind: '',
    chartSeq: 0,
    chartFileName: '',
    chartEntries: [],
    chartIndex: 0,
    chartError: '',
    chartReading: false,
    xaTrackFromReplaces: false,
    completeEdited: {
      stage: false,
      chartIndex: false,
      xaTrack: false,
      stopSeconds: false
    },
    discSeq: 0,
    discLoading: false,
    discKind: '',
    discId: null,
    discName: '',
    discSongs: [],
    selectedOrigSong: null,
    pendingKeepTrack: null,
    pendingKeepOrigSong: null,
    unfollowDisc: null,
    gamesBar: null,
    savedBar: null,
    restoreData: null,
    analyzeAbort: null,
    analyzing: false,
    analysis: null,
    initialBpm: null,
    initialOtherAlts: [],
    bpm: null,
    bpmEditedByHand: false,
    firstBeatSeconds: 0,
    firstBeatEditedByHand: false,
    sections: [],
    chartEditedByHand: false,
    origStopEdited: false,
    sending: false,
    sendSeq: 0,
    lastLevelFadesProblem: '',
    lastSectionsProblem: ''
  };

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) el.children[el.children.length - 1].remove();
    el.textContent = '';
  }

  function setStatusBox(id, kind, text) {
    const box = $(id);
    if (!box) return;
    clearEl(box);
    box.dataset.kind = kind || '';
    if (text) {
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(String(text)));
      box.appendChild(p);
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

  function setSongWorkspaceVisible(visible) {
    const stepEl = $('stepCheckPanel');
    if (stepEl) stepEl.hidden = !visible;
    const advEl = $('advancedDownloads');
    if (advEl) advEl.hidden = !visible;
  }

  function syncDetailsProblem(detailsId, stateKey, problemKey) {
    const next = problemKey || '';
    if (!next) {
      state[stateKey] = '';
      return;
    }
    if (next !== state[stateKey]) {
      state[stateKey] = next;
      const el = $(detailsId);
      if (el && !el.open) el.open = true;
    }
  }

  function formatSeconds(sec) {
    return typeof sec === 'number' && Number.isFinite(sec) ? sec.toFixed(2) + ' s' : '—';
  }

  function formatMinutesSeconds(sec) {
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return '—';
    const totalHundredths = Math.round(Math.abs(sec) * 100);
    const neg = sec < 0 && totalHundredths > 0;
    const mins = Math.floor(totalHundredths / 6000);
    const rem = totalHundredths % 6000;
    const wholeSecs = Math.floor(rem / 100);
    const frac = rem % 100;
    return (neg ? '-' : '') + mins + ':' + String(wholeSecs).padStart(2, '0') + '.' + String(frac).padStart(2, '0');
  }

  function formatMb(bytes) {
    return typeof bytes === 'number' && Number.isFinite(bytes)
      ? (bytes / (1024 * 1024)).toFixed(2) + ' MB'
      : '—';
  }

  function titleFromFileName(name) {
    if (typeof name !== 'string' || !name.trim()) return 'Untitled song';
    const base = name.replace(/\.[^.]+$/, '').trim();
    return base || 'Untitled song';
  }

  const HIDDEN_TRACKS = [220];
  const MAX_STAGE_TRACK = 11;
  const MAX_TRACK = 223; // the last track number of a Community Edition disc

  function offeredTracksForDisc(kind) {
    const all = root.SongAudioTool && Array.isArray(root.SongAudioTool.TRACKS)
      ? root.SongAudioTool.TRACKS
      : [];
    const allowed = all.filter(item => item && Number.isInteger(item.track) && !HIDDEN_TRACKS.includes(item.track));
    if (kind === 'usa') {
      return allowed.filter(item => item.track >= 0 && item.track <= MAX_STAGE_TRACK);
    }
    if (kind === 'ce') {
      return allowed.slice();
    }
    return [];
  }

  function updateReplaceTrackEnabled() {
    const sel = $('replaceTrack');
    if (!sel) return;
    const hasChoices = !state.discLoading && offeredTracksForDisc(state.discKind).length > 0;
    sel.disabled = !(Boolean(state.channels44100) && hasChoices);
  }

  function setDiscKind(kind) {
    state.discKind = kind || '';
    populateTracks();
  }

  function populateTracks() {
    const sel = $('replaceTrack');
    if (!sel) return;
    const prevRaw = state.pendingKeepTrack !== null
      ? String(state.pendingKeepTrack)
      : String(sel.value || '').trim();
    const prevTrack = prevRaw === '' ? null : Number(prevRaw);
    const validPrev = Number.isInteger(prevTrack) && prevTrack >= 0 && prevTrack <= 223 ? prevTrack : null;

    clearEl(sel);

    if (state.discLoading) {
      const loadingOpt = root.document.createElement('option');
      loadingOpt.value = '';
      loadingOpt.appendChild(root.document.createTextNode('Reading the game disc...'));
      sel.appendChild(loadingOpt);
      sel.value = '';
      sel.disabled = true;
      setText('replaceTrackHint', 'Reading the game disc...');
      return;
    }

    const offered = offeredTracksForDisc(state.discKind);
    const placeholder = root.document.createElement('option');
    placeholder.value = '';
    if (offered.length === 0) {
      const emptyLabel = state.discKind === 'jp'
        ? 'No songs available for a Japanese disc'
        : state.discKind === 'unsupported'
          ? 'No songs available for this disc'
          : 'Open a game disc in step 1 first';
      placeholder.appendChild(root.document.createTextNode(emptyLabel));
      sel.appendChild(placeholder);
      const hintText = state.discKind === 'jp'
        ? 'Japanese discs are not supported here. Open a North American or Community Edition game disc (.bin) in step 1.'
        : state.discKind === 'unsupported'
          ? 'This disc cannot be used here. Open a North American or Community Edition game disc (.bin) in step 1.'
          : 'Open a North American or Community Edition game disc (.bin) in step 1 to list its songs.';
      setText('replaceTrackHint', hintText);
    } else {
      placeholder.appendChild(root.document.createTextNode('Choose a song to replace'));
      sel.appendChild(placeholder);

      const tracks = offered.slice().sort((a, b) => {
        const cmp = a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });
        return cmp !== 0 ? cmp : a.track - b.track;
      });
      for (const item of tracks) {
        const opt = root.document.createElement('option');
        opt.value = String(item.track);
        const stage = root.SongDisc && item.track < root.SongDisc.SONG_TITLES.length   // tracks 0-11 are the stage songs
          ? ', stage: ' + root.SongDisc.SONG_TITLES[item.track].replace(/'s Theme$/, '')
          : '';
        opt.appendChild(root.document.createTextNode(item.title + ' (track ' + item.track + stage + ')'));
        sel.appendChild(opt);
      }

      const hintText = state.discKind === 'ce'
        ? 'Shows every song on the Community Edition disc. The song you choose is the one that is replaced on your saved disc. Its track number is also added to the .zip file name.'
        : 'Shows the 12 stage songs on your original North American disc. Adds the track number to the .zip file name.';
      setText('replaceTrackHint', hintText);
    }

    const kept = validPrev !== null && offered.some(item => item.track === validPrev);
    sel.value = kept ? String(validPrev) : '';
    const dropped = state.discKind !== '' && ((validPrev !== null && !kept) || (state.xaTrackFromReplaces && !kept));
    // Keep the restored track pending until a real disc finishes loading.
    if (state.discKind !== '') {
      state.pendingKeepTrack = null;
    }
    updateReplaceTrackEnabled();
    if (dropped) {
      syncReplaceTrackEffects();
    }
  }

  function selectedTrack() {
    const el = $('replaceTrack');
    const raw = el ? String(el.value).trim() : '';
    if (raw === '') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 223 ? n : null;
  }

  function setFieldsEnabled(enabled) {
    for (const id of ['songTitle', 'trimStart', 'trimEnd', 'gainDb', 'fadeInMs', 'fadeOutMs', 'cutToTrimBtn']) {
      const el = $(id);
      if (el) el.disabled = !enabled;
    }
    updateReplaceTrackEnabled();
  }

  function setProgress(fraction, visible) {
    const bar = $('convertProgress');
    if (!bar) return;
    bar.hidden = !visible;
    bar.max = 100;
    bar.value = Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)));
  }

  function stopPlayback(updateStatus) {
    if (state.activeSource) {
      const src = state.activeSource;
      state.activeSource = null;
      try { src.onended = null; } catch (_) {}
      try { src.stop(); } catch (_) {}
      try { src.disconnect(); } catch (_) {}
    }
    const prevKind = state.playingKind;
    const wasPlaying = Boolean(prevKind);
    state.playingKind = '';
    const stopEl = $('stopBtn');
    if (stopEl) stopEl.disabled = true;
    const stopBeatEl = $('stopBeatCheckBtn');
    if (stopBeatEl) stopBeatEl.disabled = true;
    if (updateStatus && wasPlaying) {
      if (prevKind === 'beatcheck') {
        setStatusBox('beatCheckStatus', '', 'Beat check stopped.');
      } else {
        setStatusBox('playStatus', '', 'Playback stopped.');
      }
    }
  }

  function readTrimRange() {
    const startEl = $('trimStart');
    const endEl = $('trimEnd');
    const startSec = Number(startEl ? startEl.value.trim() : '');
    const endSec = Number(endEl ? endEl.value.trim() : '');

    if (!Number.isFinite(startSec) || startSec < 0) {
      return { ok: false, error: 'Trim start must be 0 or greater.' };
    }
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      return { ok: false, error: 'Trim end must be greater than trim start.' };
    }
    // The field shows the length rounded to 0.01 s, so that value still means the end of the file.
    const toEnd = Math.abs(endSec - state.durationSeconds) <= 0.00501;
    if (endSec > state.durationSeconds && !toEnd) {
      return { ok: false, error: 'Trim end cannot be past the end of the file (' + state.durationSeconds.toFixed(2) + ' s).' };
    }

    const totalLen = state.channels44100[0].length;
    const startSample = Math.max(0, Math.min(totalLen - 1, Math.round(startSec * SAMPLE_RATE_IN)));
    const endSample = toEnd
      ? totalLen
      : Math.max(startSample + 1, Math.min(totalLen, Math.round(endSec * SAMPLE_RATE_IN)));

    return {
      ok: true,
      startSec: startSample / SAMPLE_RATE_IN,
      endSec: endSample / SAMPLE_RATE_IN,
      startSample,
      endSample
    };
  }

  function readSettings() {
    const titleEl = $('songTitle');
    const gainEl = $('gainDb');
    const fadeInEl = $('fadeInMs');
    const fadeOutEl = $('fadeOutMs');

    const title = titleEl ? titleEl.value.trim() : '';
    if (!title) {
      return { ok: false, error: 'Enter a song title.' };
    }

    const trim = readTrimRange();
    if (!trim.ok) return trim;

    const gainDb = Number(gainEl ? gainEl.value.trim() : '');
    const fadeInMs = Number(fadeInEl ? fadeInEl.value.trim() : '');
    const fadeOutMs = Number(fadeOutEl ? fadeOutEl.value.trim() : '');

    if (!Number.isFinite(gainDb)) {
      return { ok: false, error: 'Level (dB) must be a finite number.', inLevelFades: true };
    }
    if (!Number.isFinite(fadeInMs) || fadeInMs < 0) {
      return { ok: false, error: 'Fade in must be 0 or greater.', inLevelFades: true };
    }
    if (!Number.isFinite(fadeOutMs) || fadeOutMs < 0) {
      return { ok: false, error: 'Fade out must be 0 or greater.', inLevelFades: true };
    }

    return {
      ok: true,
      title,
      startSec: trim.startSec,
      endSec: trim.endSec,
      startSample: trim.startSample,
      endSample: trim.endSample,
      gainDb,
      fadeInMs,
      fadeOutMs
    };
  }

  function updateButtons(settingsValid) {
    const hasAudio = Boolean(state.channels44100);
    const hasFreshConverted = Boolean(state.converted && !state.stale);

    const convertEl = $('convertBtn');
    const playOrigEl = $('playOriginalBtn');
    const playConvEl = $('playConvertedBtn');
    const stopEl = $('stopBtn');
    const dlEl = $('downloadZipBtn');

    if (convertEl) convertEl.disabled = !(hasAudio && settingsValid && !state.converting);
    if (playOrigEl) playOrigEl.disabled = !(hasAudio && settingsValid);
    if (playConvEl) playConvEl.disabled = !hasFreshConverted;
    if (stopEl) stopEl.disabled = !state.playingKind;
    if (dlEl) dlEl.disabled = !(hasFreshConverted && selectedTrack() !== null);
  }

  function updatePreviewStats() {
    if (!state.channels44100) {
      setText('statLength', '—');
      setText('statSectors', '—');
      setText('statSize', '—');
      setText('statClipped', '—');
      setStatusBox('settingsStatus', '', '');
      syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', '');
      updateButtons(false);
      updateChartCheck();
      return;
    }

    const parsed = readSettings();
    if (!parsed.ok) {
      setText('statLength', '—');
      setText('statSectors', '—');
      setText('statSize', '—');
      setText('statClipped', '—');
      setStatusBox('settingsStatus', 'error', parsed.error);
      syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', parsed.inLevelFades ? parsed.error : '');
      updateButtons(false);
      updateChartCheck();
      return;
    }

    try {
      const pcm = root.SongAudioTool.toPcm16(state.channels44100, {
        startSample: parsed.startSample,
        endSample: parsed.endSample,
        gainDb: parsed.gainDb,
        fadeInMs: parsed.fadeInMs,
        fadeOutMs: parsed.fadeOutMs,
        sampleRate: SAMPLE_RATE_IN
      });
      const plan = root.SongAudioTool.planSize(pcm.channels[0].length);

      setText('statLength', formatSeconds(plan.seconds));
      setText('statSectors', String(plan.sectors));
      setText('statSize', formatMb(plan.bytes));
      setText('statClipped', String(pcm.clipped));

      if (plan.sectors === 0) {
        setStatusBox('settingsStatus', 'error', 'Trimmed selection is too short to encode.');
        syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', '');
        updateButtons(false);
        updateChartCheck();
        return;
      }

      if (pcm.clipped > 0) {
        setStatusBox(
          'settingsStatus',
          'warn',
          pcm.clipped + (pcm.clipped === 1 ? ' sample clipped. ' : ' samples clipped. ') +
          'Lower the level (dB) to avoid distortion.'
        );
        syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', 'clipped');
      } else {
        setStatusBox('settingsStatus', 'ok', 'Ready to convert (' + plan.sectors + (plan.sectors === 1 ? ' sector' : ' sectors') + ', no clipping).');
        syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', '');
      }
      updateButtons(true);
    } catch (err) {
      setStatusBox('settingsStatus', 'error', err && err.message ? err.message : String(err));
      syncDetailsProblem('levelFadesDetails', 'lastLevelFadesProblem', '');
      updateButtons(false);
    }
    updateChartCheck();
  }

  function markOutOfDate(reason) {
    state.editSeq++;
    const wasConverting = state.converting;
    state.converting = false;
    setProgress(0, false);
    stopPlayback(false);
    if (wasConverting) {
      setStatusBox('convertStatus', 'warn', (reason || 'Settings changed.') + ' The conversion was stopped; convert again.');
    }

    const hadResult = Boolean(state.converted);
    state.converted = null;
    if (hadResult) {
      state.stale = true;
      setStatusBox(
        'convertStatus',
        'warn',
        (reason || 'Settings changed.') + ' The previous converted audio is out of date; convert again before listening or downloading.'
      );
      setStatusBox('playStatus', '', '');
      setStatusBox('exportStatus', '', '');
    } else if (state.stale) {
      setStatusBox('exportStatus', '', '');
    }
    updateCompleteExport();
  }

  function clearWorkspace() {
    state.converting = false;
    state.audioFile = null;
    state.appliedCut = null;
    state.fileName = '';
    state.channels44100 = null;
    state.inputChannels = 0;
    state.durationSeconds = 0;
    state.converted = null;
    state.stale = false;
    const hadXaFromReplaces = state.xaTrackFromReplaces;
    state.xaTrackFromReplaces = false;
    stopPlayback(false);
    setProgress(0, false);

    for (const id of ['songTitle', 'replaceTrack', 'trimStart', 'trimEnd', 'gainDb', 'fadeInMs', 'fadeOutMs']) {
      const el = $(id);
      if (el) el.value = '';
    }
    state.lastLevelFadesProblem = '';
    state.lastSectionsProblem = '';
    for (const id of ['levelFadesDetails', 'danceSectionsDetails', 'advancedDownloads']) {
      const detailsEl = $(id);
      if (detailsEl) detailsEl.open = false;
    }
    setSongWorkspaceVisible(false);
    setFieldsEnabled(false);
    setStatusBox('settingsStatus', '', '');
    setStatusBox('convertStatus', '', '');
    setStatusBox('playStatus', '', '');
    setStatusBox('exportStatus', '', '');
    if (!state.completeEdited.stopSeconds) {
      const stopEl = $('completeStopSeconds');
      if (stopEl) stopEl.value = '';
    }
    if (hadXaFromReplaces && !state.completeEdited.xaTrack) {
      const xaEl = $('completeXaTrack');
      if (xaEl) xaEl.value = '';
      suggestCompleteTargetsForChart();
    }
    resetAnalysisWorkspace();
    updatePreviewStats();
    updateCompleteExport();
  }

  function ensureAudioContext() {
    if (state.audioCtx) return state.audioCtx;
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Web Audio playback is not available in this browser.');
    }
    state.audioCtx = new AudioCtx();
    return state.audioCtx;
  }

  function playInt16Channels(channels, sampleRate, kind, label) {
    stopPlayback(false);
    try {
      const ctx = ensureAudioContext();
      if (typeof ctx.resume === 'function' && ctx.state === 'suspended') {
        ctx.resume();
      }
      const len = channels[0].length;
      const buf = ctx.createBuffer(2, len, sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const dst = buf.getChannelData(ch);
        const src = channels[ch];
        for (let i = 0; i < len; i++) {
          dst[i] = src[i] / 32768;
        }
      }
      const srcNode = ctx.createBufferSource();
      srcNode.buffer = buf;
      srcNode.connect(ctx.destination);
      srcNode.onended = () => {
        if (state.activeSource === srcNode) {
          state.activeSource = null;
          state.playingKind = '';
          const stopEl = $('stopBtn');
          if (stopEl) stopEl.disabled = true;
          setStatusBox('playStatus', '', 'Finished playing ' + label + '.');
        }
      };
      state.activeSource = srcNode;
      state.playingKind = kind;
      srcNode.start(0);
      const stopEl = $('stopBtn');
      if (stopEl) stopEl.disabled = false;
      setStatusBox('playStatus', 'ok', 'Playing ' + label + ' (' + sampleRate + ' Hz)…');
    } catch (err) {
      setStatusBox('playStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function onPlayOriginal() {
    if (!state.channels44100) return;
    const parsed = readSettings();
    if (!parsed.ok) {
      setStatusBox('playStatus', 'error', parsed.error);
      return;
    }
    try {
      const pcm = root.SongAudioTool.toPcm16(state.channels44100, {
        startSample: parsed.startSample,
        endSample: parsed.endSample,
        gainDb: parsed.gainDb,
        fadeInMs: parsed.fadeInMs,
        fadeOutMs: parsed.fadeOutMs,
        sampleRate: SAMPLE_RATE_IN
      });
      playInt16Channels(pcm.channels, SAMPLE_RATE_IN, 'original', 'original');
    } catch (err) {
      setStatusBox('playStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function onPlayConverted() {
    if (!state.converted || state.stale) return;
    playInt16Channels(state.converted.decodedChannels, SAMPLE_RATE_OUT, 'converted', 'converted XA audio');
  }

  async function onConvert() {
    if (!state.channels44100 || state.converting) return;
    const parsed = readSettings();
    if (!parsed.ok) {
      setStatusBox('convertStatus', 'error', parsed.error);
      return;
    }

    const seq = state.editSeq;
    stopPlayback(false);
    state.converting = true;
    state.converted = null;
    state.stale = false;
    setProgress(0, true);
    setStatusBox('convertStatus', '', 'Converting to PlayStation XA ADPCM…');
    setStatusBox('exportStatus', '', '');
    updateButtons(true);
    updateCompleteExport();

    try {
      const pcm = root.SongAudioTool.toPcm16(state.channels44100, {
        startSample: parsed.startSample,
        endSample: parsed.endSample,
        gainDb: parsed.gainDb,
        fadeInMs: parsed.fadeInMs,
        fadeOutMs: parsed.fadeOutMs,
        sampleRate: SAMPLE_RATE_IN
      });

      const encoded = await root.SongAudioTool.encodeSong(pcm.channels, {
        fileNumber: 1,
        channelNumber: 0,
        shouldStop: () => seq !== state.editSeq,
        onProgress(info) {
          if (seq !== state.editSeq) return;
          setProgress(info.fraction, true);
          if (info.phase === 'resample') {
            const pct = info.totalSamples > 0
              ? Math.round((info.doneSamples / info.totalSamples) * 100)
              : 0;
            setStatusBox('convertStatus', '', 'Resampling… ' + pct + '%');
          } else {
            setStatusBox(
              'convertStatus',
              '',
              'Converting sector ' + info.doneSectors + ' of ' + info.totalSectors + '…'
            );
          }
        }
      });
      if (seq !== state.editSeq) return;

      const decoded = root.XaAdpcm.decodeSectors(encoded.bytes);
      if (seq !== state.editSeq) return;

      const description = root.SongAudioTool.describe({
        title: parsed.title,
        sectors: encoded.sectors,
        seconds: encoded.seconds,
        fileNumber: 1,
        channelNumber: 0,
        gainDb: parsed.gainDb,
        trimStartSeconds: parsed.startSec,
        trimEndSeconds: parsed.endSec
      });

      state.converting = false;
      state.converted = {
        xaBytes: encoded.bytes,
        decodedChannels: decoded.channels,
        description
      };
      state.stale = false;
      setProgress(1, true);
      setStatusBox(
        'convertStatus',
        'ok',
        'Converted ' + encoded.sectors + (encoded.sectors === 1 ? ' sector' : ' sectors') +
        ' (' + formatMb(encoded.bytes.length) + ', ' + formatSeconds(encoded.seconds) + '). Ready to listen or download.'
      );
      if (selectedTrack() === null) {
        setStatusBox('exportStatus', '', 'Choose a song in "Song the .zip replaces" before downloading.');
      }
      if (!state.completeEdited.stopSeconds) {
        const stopEl = $('completeStopSeconds');
        if (stopEl) stopEl.value = String(Math.floor(encoded.seconds));
      }
      updateButtons(true);
      updateCompleteExport();
    } catch (err) {
      if (seq !== state.editSeq) return;
      state.converting = false;
      setProgress(0, false);
      setStatusBox('convertStatus', 'error', err && err.message ? err.message : String(err));
      updateButtons(true);
      updateCompleteExport();
    }
  }

  function triggerDownload(bytes, name) {
    const blob = new root.Blob([bytes], { type: 'application/zip' });
    const url = root.URL.createObjectURL(blob);
    const a = root.document.createElement('a');
    a.href = url;
    a.download = name;
    if (root.document.body) root.document.body.appendChild(a);
    a.click();
    a.remove();
    if (typeof root.setTimeout === 'function') root.setTimeout(() => root.URL.revokeObjectURL(url), 30000);
    else root.URL.revokeObjectURL(url);
  }

  function onDownloadZip() {
    if (!state.converted || state.stale) return;
    const track = selectedTrack();
    if (track === null) {
      setStatusBox('exportStatus', '', 'Choose a song in "Song the .zip replaces" before downloading.');
      return;
    }
    try {
      const zip = root.SongAudioTool.packageZip(state.converted.xaBytes, state.converted.description);
      const name = root.SongAudioTool.fileName(state.converted.description.title, track);
      triggerDownload(zip, name);
      setStatusBox(
        'exportStatus',
        'ok',
        'Downloaded ' + name + ' (audio.xa and song.json). Put the file in the songs folder of the project and build the disc.'
      );
    } catch (err) {
      setStatusBox('exportStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function isFileLike(val) {
    return Boolean(val && typeof val === 'object' && typeof val.arrayBuffer === 'function');
  }

  function isAudioTooLarge(file) {
    return Boolean(file && typeof file.size === 'number' && file.size > MAX_SAVED_AUDIO_BYTES);
  }

  function canPersistWork() {
    return Boolean(root.SavedWorkBar && typeof root.SavedWorkBar.attach === 'function' && root.SavedWork && root.indexedDB);
  }

  function openStatusWithTooLarge(text, file) {
    return isAudioTooLarge(file) && canPersistWork() ? text + ' ' + TOO_LARGE_MSG : text;
  }

  function hasWorkToSave() {
    if (state.restoreData !== null) return true;
    if (state.audioFile !== null || state.chartFile !== null) return true;
    if (selectedTrack() !== null || state.pendingKeepTrack !== null) return true;
    if (
      state.completeEdited.stage ||
      state.completeEdited.chartIndex ||
      state.completeEdited.xaTrack ||
      state.completeEdited.stopSeconds
    ) {
      return true;
    }
    const syncEl = $('completeSyncFrames');
    const syncVal = syncEl ? String(syncEl.value || '').trim() : '';
    return syncVal !== '' && syncVal !== '0';
  }

  function touchSavedWork() {
    if (state.savedBar) state.savedBar.touch();
  }

  function snapshotSavedWork() {
    if (state.restoreData !== null) return state.restoreData;
    const fields = {};
    for (const id of SAVED_FIELD_IDS) {
      const el = $(id);
      fields[id] = el ? String(el.value || '') : '';
    }
    const checks = {};
    for (const id of SAVED_CHECK_IDS) {
      const el = $(id);
      checks[id] = Boolean(el && el.checked);
    }
    const audio = state.audioFile && !isAudioTooLarge(state.audioFile) ? state.audioFile : null;
    const track = selectedTrack();
    return {
      v: 1,
      audio,
      chart: state.chartFile || null,
      fields,
      checks,
      edit: {
        bpm: Number.isFinite(state.bpm) ? state.bpm : null,
        bpmEditedByHand: Boolean(state.bpmEditedByHand),
        firstBeatSeconds: Number.isFinite(state.firstBeatSeconds) ? state.firstBeatSeconds : null,
        firstBeatEditedByHand: Boolean(state.firstBeatEditedByHand),
        sections: Array.isArray(state.sections) ? state.sections.map(s => ({ beats: s.beats, type: s.type })) : [],
        chartEditedByHand: Boolean(state.chartEditedByHand),
        origStopEdited: Boolean(state.origStopEdited),
        appliedCut: state.appliedCut ? { startSec: state.appliedCut.startSec, endSec: state.appliedCut.endSec } : null,
        completeEdited: {
          stage: Boolean(state.completeEdited.stage),
          chartIndex: Boolean(state.completeEdited.chartIndex),
          xaTrack: Boolean(state.completeEdited.xaTrack),
          stopSeconds: Boolean(state.completeEdited.stopSeconds)
        },
        selectedOrigSong: Number.isInteger(state.selectedOrigSong)
          ? state.selectedOrigSong
          : (Number.isInteger(state.pendingKeepOrigSong) ? state.pendingKeepOrigSong : null),
        replaceTrack: track !== null
          ? track
          : (Number.isInteger(state.pendingKeepTrack) ? state.pendingKeepTrack : null),
        xaTrackFromReplaces: Boolean(state.xaTrackFromReplaces),
        chartIndex: Number.isInteger(state.chartIndex) ? state.chartIndex : 0
      }
    };
  }

  function parseSavedTrack(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isInteger(n) && n >= 0 && n <= 223 ? n : null;
  }

  function parseSavedOrigSong(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isInteger(n) && n >= 0 && n <= MAX_TRACK ? n : null;
  }

  function normalizeSavedSections(arr) {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(s => s && typeof s === 'object')
      .map(s => ({
        beats: typeof s.beats === 'number' && Number.isFinite(s.beats) ? s.beats : NaN,
        type: typeof s.type === 'number' && Number.isFinite(s.type) ? s.type : 3
      }));
  }

  function isUsableSavedWork(data) {
    if (!data || typeof data !== 'object' || data.v !== 1) return false;
    if (isFileLike(data.audio)) return true;
    if (isFileLike(data.chart)) return true;
    if (data.fields && typeof data.fields === 'object') {
      for (const id of SAVED_FIELD_IDS) {
        if (typeof data.fields[id] === 'string' && data.fields[id] !== '') {
          if (id === 'completeSyncFrames' && data.fields[id] === '0') continue;
          return true;
        }
      }
    }
    if (data.edit && typeof data.edit === 'object') {
      const e = data.edit;
      if (Number.isFinite(e.bpm) && e.bpm > 0) return true;
      if (Array.isArray(e.sections) && e.sections.length > 0) return true;
      if (parseSavedTrack(e.replaceTrack) !== null) return true;
      if (parseSavedOrigSong(e.selectedOrigSong) !== null) return true;
    }
    return false;
  }

  function applySavedFieldsAndEdit(saved, hasAudio) {
    const fields = saved.fields && typeof saved.fields === 'object' ? saved.fields : {};
    const edit = saved.edit && typeof saved.edit === 'object' ? saved.edit : {};
    // The track and complete-song fields can be edited while the song still decodes; what the user set then wins.
    const editedMeanwhile = state.restoreData !== saved;

    for (const id of DIRECT_RESTORE_FIELD_IDS) {
      if (editedMeanwhile && id.startsWith('complete')) continue;
      if (!Object.prototype.hasOwnProperty.call(fields, id) || typeof fields[id] !== 'string') continue;
      const el = $(id);
      if (el) el.value = fields[id];
    }

    if (!editedMeanwhile && edit.completeEdited && typeof edit.completeEdited === 'object') {
      state.completeEdited = {
        stage: Boolean(edit.completeEdited.stage),
        chartIndex: Boolean(edit.completeEdited.chartIndex),
        xaTrack: Boolean(edit.completeEdited.xaTrack),
        stopSeconds: Boolean(edit.completeEdited.stopSeconds)
      };
    }
    if (!editedMeanwhile) {
      state.xaTrackFromReplaces = Boolean(edit.xaTrackFromReplaces);

      const savedTrack = parseSavedTrack(edit.replaceTrack);
      const fieldTrack = parseSavedTrack(fields.replaceTrack);
      state.pendingKeepTrack = savedTrack !== null ? savedTrack : fieldTrack;

      const savedOrigSong = parseSavedOrigSong(edit.selectedOrigSong);
      const fieldOrigSong = parseSavedOrigSong(fields.origSongSelect);
      state.pendingKeepOrigSong = savedOrigSong !== null ? savedOrigSong : fieldOrigSong;
    }

    if (!state.discLoading && state.discKind) {
      populateTracks();
      if (canReplaceDiscSongs() && state.pendingKeepOrigSong !== null) {
        populateOrigSongSelect(state.discSongs);
      }
    }

    const restoredBpm = typeof edit.bpm === 'number' && Number.isFinite(edit.bpm) && edit.bpm > 0 ? edit.bpm : null;
    const restoredFirstBeat = typeof edit.firstBeatSeconds === 'number' && Number.isFinite(edit.firstBeatSeconds) && edit.firstBeatSeconds >= 0
      ? edit.firstBeatSeconds
      : null;
    const restoredSections = Array.isArray(edit.sections) && edit.sections.length > 0
      ? normalizeSavedSections(edit.sections)
      : null;

    if (restoredBpm !== null) {
      state.bpm = restoredBpm;
      const bpmEl = $('bpmInput');
      if (bpmEl && bpmEl.value === '') bpmEl.value = String(restoredBpm);
    }
    state.bpmEditedByHand = Boolean(edit.bpmEditedByHand);

    if (restoredFirstBeat !== null) {
      state.firstBeatSeconds = restoredFirstBeat;
      const fbEl = $('firstBeatInput');
      if (fbEl && fbEl.value === '') fbEl.value = formatFirstBeatVal(restoredFirstBeat);
    }
    state.firstBeatEditedByHand = Boolean(edit.firstBeatEditedByHand);

    if (restoredSections !== null) {
      state.sections = restoredSections;
    }
    state.chartEditedByHand = Boolean(edit.chartEditedByHand);
    state.origStopEdited = Boolean(edit.origStopEdited);

    if (hasAudio && (restoredBpm !== null || restoredSections !== null)) {
      setAnalysisControlsEnabled(true);
      if (restoredBpm !== null) {
        setStatusBox('analyzeStatus', 'ok', 'Tempo set to ' + restoredBpm.toFixed(2) + ' BPM.');
      }
    }

    renderSectionsList();
    updatePreviewStats();
    refreshOriginalLengthUi(false);
    updateOriginalSongUi();
    updateCompleteExport();

    return {
      bpm: restoredBpm,
      firstBeatSeconds: restoredFirstBeat,
      sections: restoredSections,
      origStopEdited: Boolean(edit.origStopEdited)
    };
  }

  function applyCutSeconds(startSec, endSec) {
    if (!state.channels44100) return false;
    if (typeof startSec !== 'number' || typeof endSec !== 'number') return false;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) return false;
    const totalLen = state.channels44100[0].length;
    const startSample = Math.max(0, Math.min(totalLen - 1, Math.round(startSec * SAMPLE_RATE_IN)));
    const endSample = Math.max(startSample + 1, Math.min(totalLen, Math.round(endSec * SAMPLE_RATE_IN)));
    if (startSample === 0 && endSample === totalLen) return false;

    state.channels44100 = state.channels44100.map(ch => ch.slice(startSample, endSample));
    state.durationSeconds = state.channels44100[0].length / SAMPLE_RATE_IN;
    state.appliedCut = {
      startSec: startSample / SAMPLE_RATE_IN,
      endSec: endSample / SAMPLE_RATE_IN
    };
    const startEl = $('trimStart');
    const endEl = $('trimEnd');
    if (startEl) startEl.value = '0';
    if (endEl) endEl.value = state.durationSeconds.toFixed(2);
    setStatusBox(
      'openStatus',
      'ok',
      openStatusWithTooLarge(
        'Cut ' + state.fileName + ' to ' + formatSeconds(state.durationSeconds) + '. Open the file again to get the whole song back.',
        state.audioFile
      )
    );
    return true;
  }

  async function restoreSavedWork(saved) {
    const startOpenSeq = state.openSeq;
    const startEditSeq = state.editSeq;
    const startChartSeq = state.chartSeq;
    const edit = saved.edit && typeof saved.edit === 'object' ? saved.edit : {};

    if (isFileLike(saved.audio)) {
      const openP = openFile(saved.audio, { fromRestore: true, skipAnalysis: true });
      const seq = state.openSeq;
      const editSeq = state.editSeq;
      await openP;
      if (seq !== state.openSeq || editSeq !== state.editSeq) return;

      if (state.channels44100) {
        if (edit.appliedCut && typeof edit.appliedCut === 'object') {
          applyCutSeconds(edit.appliedCut.startSec, edit.appliedCut.endSec);
        }
        const overrides = applySavedFieldsAndEdit(saved, true);
        runAnalysis(seq, overrides);
      } else {
        applySavedFieldsAndEdit(saved, false);
      }
    } else {
      if (startOpenSeq !== state.openSeq || startEditSeq !== state.editSeq) return;
      applySavedFieldsAndEdit(saved, false);
    }

    if (isFileLike(saved.chart) && startChartSeq === state.chartSeq) {
      const restoreIndex = Number.isInteger(edit.chartIndex) ? edit.chartIndex : 0;
      await openChartFile(saved.chart, { fromRestore: true, restoreIndex });
    }

    if (state.restoreData === saved) state.restoreData = null;
    // An edit made during the decode was saved without the song: save again now that the song is open.
    else touchSavedWork();
  }

  function applySavedWork(saved) {
    if (!isUsableSavedWork(saved)) return false;
    // SavedWorkBar captures synchronously right after apply() returns, so keep this snapshot
    // until async file decoding finishes or a user action replaces it.
    state.restoreData = saved;
    if (isFileLike(saved.audio)) {
      state.audioFile = isAudioTooLarge(saved.audio) ? null : saved.audio;
    }
    if (isFileLike(saved.chart)) {
      state.chartFile = saved.chart;
    }
    restoreSavedWork(saved);
    return true;
  }

  function onStartOver() {
    state.openSeq++;
    state.editSeq++;
    state.chartSeq++;
    state.restoreData = null;
    state.pendingKeepTrack = null;
    state.pendingKeepOrigSong = null;
    state.completeEdited = {
      stage: false,
      chartIndex: false,
      xaTrack: false,
      stopSeconds: false
    };
    state.xaTrackFromReplaces = false;
    for (const id of ['completeStage', 'completeChartIndex', 'completeXaTrack', 'completeStopSeconds']) {
      const el = $(id);
      if (el) el.value = '';
    }
    const syncEl = $('completeSyncFrames');
    if (syncEl) syncEl.value = '0';
    const audioInput = $('audioFile');
    if (audioInput) audioInput.value = '';
    const chartInput = $('chartFile');
    if (chartInput) chartInput.value = '';
    state.chartFile = null;
    state.chartFileName = '';
    state.chartEntries = [];
    state.chartIndex = 0;
    state.chartReading = false;
    state.chartError = '';
    renderChartPicker();
    clearWorkspace();
    setStatusBox('openStatus', '', 'Choose an audio file (WAV, MP3, OGG, FLAC, or M4A) to begin.');
    // Leave the opened disc intact; only refresh its selects for the cleared song.
    populateTracks();
    if (canReplaceDiscSongs()) {
      populateOrigSongSelect(state.discSongs);
    }
    updateChartCheck();
    updateOriginalSongUi();
    updateCompleteExport();
  }

  async function openFile(file, opts) {
    const fromRestore = Boolean(opts && opts.fromRestore);
    const skipAnalysis = Boolean(opts && opts.skipAnalysis);
    if (!fromRestore) state.restoreData = null;
    const seq = ++state.openSeq;
    state.editSeq++;
    clearWorkspace();

    if (!file) {
      setStatusBox('openStatus', '', 'Choose an audio file (WAV, MP3, OGG, FLAC, or M4A) to begin.');
      if (!fromRestore) touchSavedWork();
      return;
    }

    const OfflineCtx = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!OfflineCtx) {
      setStatusBox('openStatus', 'error', 'OfflineAudioContext is not available in this browser.');
      return;
    }

    const label = file.name || 'audio file';
    setStatusBox('openStatus', '', 'Decoding ' + label + ' at 44100 Hz…');

    try {
      const rawBuf = await file.arrayBuffer();
      if (seq !== state.openSeq) return;

      const decodeCtx = new OfflineCtx(2, 1, SAMPLE_RATE_IN);
      const decoded = await decodeCtx.decodeAudioData(rawBuf);
      if (seq !== state.openSeq) return;

      if (!decoded || decoded.numberOfChannels < 1 || decoded.length === 0) {
        setStatusBox('openStatus', 'error', 'This file contains no audio samples.');
        return;
      }
      if (decoded.numberOfChannels > 2) {
        setStatusBox(
          'openStatus',
          'error',
          'This file has ' + decoded.numberOfChannels + ' channels. Only mono or stereo files (1 or 2 channels) are supported.'
        );
        return;
      }
      if (decoded.length > MAX_SAMPLES_44100 || decoded.duration > MAX_DURATION_SECONDS) {
        setStatusBox(
          'openStatus',
          'error',
          'This file is longer than the 10-minute limit (' + formatSeconds(decoded.duration) + '). Trim it shorter before opening it here.'
        );
        return;
      }

      const channels = [];
      for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
        channels.push(decoded.getChannelData(ch).slice());
      }

      state.audioFile = file;
      state.appliedCut = null;
      state.fileName = label;
      state.channels44100 = channels;
      state.inputChannels = decoded.numberOfChannels;
      state.durationSeconds = decoded.length / SAMPLE_RATE_IN;
      state.converted = null;
      state.stale = false;

      const titleEl = $('songTitle');
      const startEl = $('trimStart');
      const endEl = $('trimEnd');
      const gainEl = $('gainDb');
      const fadeInEl = $('fadeInMs');
      const fadeOutEl = $('fadeOutMs');

      if (titleEl) titleEl.value = titleFromFileName(label);
      if (startEl) startEl.value = '0';
      if (endEl) endEl.value = state.durationSeconds.toFixed(2);
      if (gainEl) gainEl.value = '0';
      if (fadeInEl) fadeInEl.value = '0';
      if (fadeOutEl) fadeOutEl.value = '0';

      setSongWorkspaceVisible(true);
      setFieldsEnabled(true);
      const chText = decoded.numberOfChannels === 1 ? 'mono (copied to stereo)' : 'stereo';
      setStatusBox(
        'openStatus',
        'ok',
        openStatusWithTooLarge(
          'Opened ' + label + ': ' + chText + ', ' + formatSeconds(state.durationSeconds) + ' at 44100 Hz.',
          file
        )
      );
      updatePreviewStats();
      refreshOriginalLengthUi(true);
      if (!fromRestore) touchSavedWork();
      if (!skipAnalysis) runAnalysis(seq);
    } catch (err) {
      if (seq !== state.openSeq) return;
      clearWorkspace();
      setStatusBox('openStatus', 'error', 'Could not decode ' + label + ': ' + (err && err.message ? err.message : String(err)));
    }
  }

  function onFileInputChange() {
    const fileEl = $('audioFile');
    const file = fileEl && fileEl.files && fileEl.files[0];
    openFile(file || null);
  }

  function onSettingEdit() {
    if (!state.channels44100) return;
    state.restoreData = null;
    markOutOfDate('Settings changed.');
    updatePreviewStats();
    updateOriginalSongUi();
    touchSavedWork();
  }

  // The tempo check and the original disc use the whole opened song, so a trim must be cut in first.
  function trimProblem() {
    if (!state.channels44100) return '';
    const trim = readTrimRange();
    if (!trim.ok) return trim.error;
    return trim.startSample > 0 || trim.endSample < state.channels44100[0].length
      ? 'The trim in step 3 is not applied yet. Click "Cut song to trim" there, or set the trim back to the whole song.'
      : '';
  }

  function onCutToTrim() {
    if (!state.channels44100) return;
    const trim = readTrimRange();
    if (!trim.ok) {
      setStatusBox('settingsStatus', 'error', trim.error);
      return;
    }
    if (trim.startSample === 0 && trim.endSample === state.channels44100[0].length) {
      setStatusBox('settingsStatus', '', 'Change the trim start or end first.');
      return;
    }
    state.restoreData = null;
    const seq = ++state.openSeq;
    const baseStart = state.appliedCut ? state.appliedCut.startSec : 0;
    const nextStartSec = baseStart + trim.startSample / SAMPLE_RATE_IN;
    const nextEndSec = baseStart + trim.endSample / SAMPLE_RATE_IN;
    markOutOfDate('The song was cut to the trim.');
    state.channels44100 = state.channels44100.map(ch => ch.slice(trim.startSample, trim.endSample));
    state.durationSeconds = state.channels44100[0].length / SAMPLE_RATE_IN;
    state.appliedCut = { startSec: nextStartSec, endSec: nextEndSec };
    const startEl = $('trimStart');
    const endEl = $('trimEnd');
    if (startEl) startEl.value = '0';
    if (endEl) endEl.value = state.durationSeconds.toFixed(2);
    resetAnalysisWorkspace();
    updatePreviewStats();
    refreshOriginalLengthUi(true);
    setStatusBox(
      'openStatus',
      'ok',
      openStatusWithTooLarge(
        'Cut ' + state.fileName + ' to ' + formatSeconds(state.durationSeconds) + '. Open the file again to get the whole song back.',
        state.audioFile
      )
    );
    touchSavedWork();
    runAnalysis(seq);
  }

  function syncReplaceTrackEffects() {
    const hasFreshConverted = Boolean(state.converted && !state.stale);
    const track = selectedTrack();
    const hasTrack = track !== null;
    const dlEl = $('downloadZipBtn');
    if (dlEl) dlEl.disabled = !(hasFreshConverted && hasTrack);
    if (hasFreshConverted && !hasTrack) {
      setStatusBox('exportStatus', '', 'Choose a song in "Song the .zip replaces" before downloading.');
    } else if (hasFreshConverted && hasTrack) {
      setStatusBox('exportStatus', '', '');
    }
    if (hasTrack && !state.completeEdited.xaTrack) {
      const xaEl = $('completeXaTrack');
      if (xaEl) xaEl.value = String(track);
      state.xaTrackFromReplaces = true;
      updateCompleteExport();
    } else if (!hasTrack) {
      const hadXaFromReplaces = state.xaTrackFromReplaces;
      state.xaTrackFromReplaces = false;
      if (hadXaFromReplaces && !state.completeEdited.xaTrack) {
        const xaEl = $('completeXaTrack');
        if (xaEl) xaEl.value = '';
        suggestCompleteTargetsForChart();
        updateCompleteExport();
      }
    }
  }

  function onReplaceTrackChange() {
    state.restoreData = null;
    syncReplaceTrackEffects();
    const track = selectedTrack();
    if (track !== null && canReplaceDiscSongs()) {
      // Never keep another song selected: that one would be replaced instead of the chosen one.
      const target = discSongEntry(track) ? track : null;
      if (state.selectedOrigSong !== target) {
        selectOrigSong(target, true);
      }
    }
    touchSavedWork();
  }

  function trackTitle(track) {
    if (!Number.isInteger(track)) return '';
    const tracks = root.SongAudioTool && Array.isArray(root.SongAudioTool.TRACKS)
      ? root.SongAudioTool.TRACKS
      : [];
    for (const item of tracks) {
      if (item.track === track) return item.title;
    }
    return '';
  }

  function chartOptionLabel(entry, index) {
    let base;
    if (entry && Number.isInteger(entry.track)) {
      const title = trackTitle(entry.track);
      base = title ? title + ' (track ' + entry.track + ')' : 'Track ' + entry.track;
    } else {
      base = 'Chart ' + (index + 1);
    }
    return entry && entry.rowName ? entry.rowName + ': ' + base : base;
  }

  function readChartBytes(bytes) {
    const SC = root.SongChart;
    if (!SC || typeof SC.parseRow !== 'function' || typeof SC.parseChart !== 'function') {
      throw new Error('Chart reader is not available.');
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new Error('This chart file is empty.');
    }

    let rowErr = null;
    try {
      const entries = SC.parseRow(bytes);
      if (entries.length === 0) {
        throw new Error('This chart file contains no charts.');
      }
      const expectedBytes = CHART_SLOT_BYTES * (entries.length + 1);
      let headerPaddingZero = true;
      for (let i = entries.length + 1; i < CHART_SLOT_BYTES; i++) {
        if (bytes[i] !== 0) {
          headerPaddingZero = false;
          break;
        }
      }
      if (bytes.length !== expectedBytes || !headerPaddingZero) {
        throw new Error('This file is not a valid Song Charts row file.');
      }
      for (let i = 0; i < entries.length; i++) {
        const problems = SC.checkChart(entries[i].chart, { maxBeats: SC.TABLE_BEATS });
        if (problems.length > 0) {
          throw new Error('Track ' + entries[i].track + ': ' + problems[0]);
        }
      }
      return entries;
    } catch (err) {
      rowErr = err;
    }

    try {
      const chart = SC.parseChart(bytes, 0);
      if (chart.byteLength === bytes.length && SC.checkChart(chart, { maxBeats: SC.TABLE_BEATS }).length === 0) {
        return [{ track: null, chart }];
      }
    } catch (_) {}

    throw rowErr || new Error('Could not read this chart file.');
  }

  function isZipBytes(bytes) {
    return bytes instanceof Uint8Array &&
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04;
  }

  function readChartZip(bytes) {
    const SE = root.SongExport;
    if (!SE || typeof SE.readZip !== 'function' || typeof SE.readPackage !== 'function') {
      throw new Error('Zip reader is not available.');
    }

    const files = SE.readZip(bytes);

    if (files.has('audio.xa') && files.has('song.json') && !files.has('chart.bin')) {
      throw new Error('This is an audio-only song package (audio.xa and song.json); it holds no chart.');
    }

    if (files.has('chart.bin')) {
      const pkg = SE.readPackage(bytes);
      return [{ track: null, chart: pkg.chart }];
    }

    const rowNames = Array.from(files.keys())
      .filter(name => ROW_BIN_RE.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

    const chartRows = [];
    for (const name of rowNames) {
      try {
        const entries = readChartBytes(files.get(name));
        if (entries.length > 0) {
          chartRows.push({ name, entries });
        }
      } catch (_) {
        // Non-chart rows are skipped.
      }
    }

    if (chartRows.length === 0) {
      throw new Error('This .zip file contains no chart rows.');
    }

    const multiRow = chartRows.length > 1;
    const allEntries = [];
    for (const row of chartRows) {
      for (const entry of row.entries) {
        allEntries.push(multiRow
          ? { track: entry.track, chart: entry.chart, rowName: row.name }
          : entry
        );
      }
    }
    return allEntries;
  }

  function formatFinding(finding) {
    const level = finding.level === 'error' ? 'error' : 'warning';
    const label = level === 'error' ? 'Error:' : 'Warning:';
    let text;
    switch (finding.code) {
      case 'FIRST_BEAT_BEFORE_AUDIO':
        text = 'First beat starts before the audio begins (' + formatMinutesSeconds(finding.firstBeatSeconds) + ', before 0:00.00).';
        break;
      case 'LAST_BEAT_AFTER_AUDIO':
        text = 'Chart runs past the end of the audio: chart ends at ' + formatMinutesSeconds(finding.lastBeatSeconds) +
          ', but trimmed audio ends at ' + formatMinutesSeconds(finding.audioSeconds) +
          ' (' + formatMinutesSeconds(finding.overflowSeconds) + ' past the end).';
        break;
      case 'AUDIO_TRAILING_AFTER_LAST_BEAT':
        text = 'Chart stops long before the end of the audio: chart ends at ' + formatMinutesSeconds(finding.lastBeatSeconds) +
          ', while trimmed audio runs to ' + formatMinutesSeconds(finding.audioSeconds) +
          ' (' + formatMinutesSeconds(finding.trailingSeconds) + ' of extra audio).';
        break;
      case 'BEAT_TIME_NOT_INCREASING':
        text = 'Beat ' + finding.index + ' (' + formatMinutesSeconds(finding.currentSeconds) +
          ') does not move forward after beat ' + (finding.index - 1) + ' (' + formatMinutesSeconds(finding.previousSeconds) + ').';
        break;
      case 'BEAT_INTERVAL_OUTLIER':
        text = 'Gap after beat ' + finding.index + ' (' + formatMinutesSeconds(finding.intervalSeconds) +
          ') differs by ' + (finding.deviation * 100).toFixed(1) + '% from the usual beat length (' +
          formatMinutesSeconds(finding.medianSeconds) + ').';
        break;
      default:
        text = finding.message || 'Check finding.';
        break;
    }
    return { level, label, text };
  }

  function setChartCheckContent(kind, summaryText, findingItems) {
    const box = $('chartCheckStatus');
    if (!box) return;
    clearEl(box);
    box.dataset.kind = kind || '';
    if (summaryText) {
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(String(summaryText)));
      box.appendChild(p);
    }
    if (Array.isArray(findingItems) && findingItems.length > 0) {
      const ul = root.document.createElement('ul');
      ul.className = 'chart-findings';
      for (const item of findingItems) {
        const li = root.document.createElement('li');
        li.dataset.level = item.level;
        const strong = root.document.createElement('strong');
        strong.className = 'chart-finding-level';
        strong.appendChild(root.document.createTextNode(item.label));
        li.appendChild(strong);
        li.appendChild(root.document.createTextNode(' ' + item.text));
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
  }

  function renderChartPicker() {
    const clearBtn = $('clearChartBtn');
    const wrap = $('chartPickerWrap');
    const sel = $('chartSelect');
    const hasCharts = state.chartEntries.length > 0;
    if (clearBtn) clearBtn.disabled = !hasCharts && !state.chartError;
    if (!sel) return;
    clearEl(sel);
    if (state.chartEntries.length > 1) {
      for (let i = 0; i < state.chartEntries.length; i++) {
        const opt = root.document.createElement('option');
        opt.value = String(i);
        opt.appendChild(root.document.createTextNode(chartOptionLabel(state.chartEntries[i], i)));
        sel.appendChild(opt);
      }
      sel.value = String(state.chartIndex);
      sel.disabled = false;
      if (wrap) wrap.hidden = false;
    } else {
      sel.value = '';
      sel.disabled = true;
      if (wrap) wrap.hidden = true;
    }
  }

  function updateChartCheck() {
    if (state.chartEntries.length === 0) {
      if (state.chartError) return;
      setChartCheckContent(
        '',
        'Optional: choose a chart file (.bin or .zip exported from Song charts) to check whether it fits the trimmed audio.',
        []
      );
      return;
    }

    const entry = state.chartEntries[state.chartIndex] || state.chartEntries[0];
    const label = chartOptionLabel(entry, state.chartIndex);
    if (!state.channels44100) {
      setChartCheckContent(
        '',
        'Loaded ' + state.chartFileName + ' (' + label + '). Open an audio file to check whether they fit.',
        []
      );
      return;
    }

    const trim = readTrimRange();
    if (!trim.ok) {
      setChartCheckContent('', 'Fix the trim settings above to check the chart against the audio.', []);
      return;
    }

    const plan = root.SongAudioTool.planSize(trim.endSample - trim.startSample);
    if (plan.sectors === 0) {
      setChartCheckContent('', 'Trimmed selection is too short to check against the chart.', []);
      return;
    }

    if (!root.SongCheck || typeof root.SongCheck.checkSong !== 'function') {
      setChartCheckContent('error', 'Chart check module is not available.', []);
      return;
    }

    try {
      const rawFindings = root.SongCheck.checkSong(
        entry.chart,
        { samples: plan.samples37800, sampleRate: SAMPLE_RATE_OUT },
        { maxTrailingSeconds: MAX_TRAILING_SECONDS, maxIntervalDeviation: MAX_INTERVAL_DEVIATION }
      );
      const sorted = rawFindings
        .map((finding, idx) => ({ finding, idx }))
        .sort((a, b) => {
          const ra = SEVERITY_RANK[a.finding.level] !== undefined ? SEVERITY_RANK[a.finding.level] : 2;
          const rb = SEVERITY_RANK[b.finding.level] !== undefined ? SEVERITY_RANK[b.finding.level] : 2;
          return ra !== rb ? ra - rb : a.idx - b.idx;
        })
        .map(item => item.finding);

      if (sorted.length === 0) {
        const beats = root.SongCheck.chartBeatFrames(entry.chart);
        const detail = beats.length > 0
          ? ': chart ends at ' + formatMinutesSeconds(beats[beats.length - 1] / root.SongCheck.FPS) +
            ', trimmed audio is ' + formatMinutesSeconds(plan.seconds) + '.'
          : '.';
        setChartCheckContent('ok', 'No problems found for ' + label + detail, []);
        return;
      }

      const hasError = sorted.some(f => f.level === 'error');
      const countText = sorted.length === 1 ? '1 finding' : sorted.length + ' findings';
      setChartCheckContent(
        hasError ? 'error' : 'warn',
        countText + ' for ' + label + ' (export is still possible):',
        sorted.map(formatFinding)
      );
    } catch (err) {
      setChartCheckContent('error', 'Could not check chart: ' + (err && err.message ? err.message : String(err)), []);
    }
  }

  async function openChartFile(file, opts) {
    const fromRestore = Boolean(opts && opts.fromRestore);
    const restoreIndex = opts && Number.isInteger(opts.restoreIndex) ? opts.restoreIndex : 0;
    if (!fromRestore) state.restoreData = null;
    const seq = ++state.chartSeq;
    state.chartFile = null;
    state.chartFileName = '';
    state.chartEntries = [];
    state.chartIndex = 0;
    state.chartError = '';
    state.chartReading = false;
    renderChartPicker();

    if (!file) {
      updateChartCheck();
      updateCompleteExport();
      if (!fromRestore) touchSavedWork();
      return;
    }

    const label = file.name || 'chart file';
    if (typeof file.size === 'number' && file.size > MAX_CHART_FILE_BYTES) {
      const msg = 'This file is larger than the 64 MB limit.';
      state.chartError = msg;
      renderChartPicker();
      setChartCheckContent('error', 'Could not read chart file ' + label + ': ' + msg, []);
      updateCompleteExport();
      return;
    }

    state.chartReading = true;
    setChartCheckContent('', 'Reading ' + label + '…', []);
    updateCompleteExport();

    try {
      const rawBuf = await file.arrayBuffer();
      if (seq !== state.chartSeq) return;
      if (rawBuf.byteLength > MAX_CHART_FILE_BYTES) {
        throw new Error('This file is larger than the 64 MB limit.');
      }
      const bytes = new Uint8Array(rawBuf);
      const entries = isZipBytes(bytes) ? readChartZip(bytes) : readChartBytes(bytes);
      state.chartReading = false;
      state.chartFile = file;
      state.chartFileName = label;
      state.chartEntries = entries;
      state.chartIndex = fromRestore && restoreIndex >= 0 && restoreIndex < entries.length ? restoreIndex : 0;
      state.chartError = '';
      renderChartPicker();
      if (!fromRestore) suggestCompleteTargetsForChart();
      updateChartCheck();
      updateCompleteExport();
      if (!fromRestore) touchSavedWork();
    } catch (err) {
      if (seq !== state.chartSeq) return;
      state.chartReading = false;
      const msg = err && err.message ? err.message : String(err);
      state.chartFileName = '';
      state.chartEntries = [];
      state.chartIndex = 0;
      state.chartError = msg;
      renderChartPicker();
      setChartCheckContent('error', 'Could not read chart file ' + label + ': ' + msg, []);
      updateCompleteExport();
    }
  }

  function onChartFileInputChange() {
    const fileEl = $('chartFile');
    const file = fileEl && fileEl.files && fileEl.files[0];
    openChartFile(file || null);
  }

  function onChartSelectChange() {
    const sel = $('chartSelect');
    if (!sel || state.chartEntries.length === 0) return;
    const idx = Number(sel.value);
    if (Number.isInteger(idx) && idx >= 0 && idx < state.chartEntries.length) {
      state.restoreData = null;
      state.chartIndex = idx;
      suggestCompleteTargetsForChart();
      updateChartCheck();
      updateCompleteExport();
      touchSavedWork();
    }
  }

  function onClearChart() {
    state.restoreData = null;
    state.chartSeq++;
    state.chartFile = null;
    state.chartFileName = '';
    state.chartEntries = [];
    state.chartIndex = 0;
    state.chartError = '';
    state.chartReading = false;
    const fileEl = $('chartFile');
    if (fileEl) fileEl.value = '';
    renderChartPicker();
    updateChartCheck();
    updateCompleteExport();
    touchSavedWork();
  }

  function parseCompleteInt(id) {
    const el = $(id);
    const raw = el ? String(el.value).trim() : '';
    if (raw === '') return undefined;
    return Number(raw);
  }

  function setCompleteStatusContent(kind, summaryText, items) {
    const box = $('completeStatus');
    if (!box) return;
    clearEl(box);
    box.dataset.kind = kind || '';
    if (summaryText) {
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(String(summaryText)));
      box.appendChild(p);
    }
    if (Array.isArray(items) && items.length > 0) {
      const ul = root.document.createElement('ul');
      ul.className = 'chart-findings';
      for (const item of items) {
        const li = root.document.createElement('li');
        li.dataset.level = item.level;
        const strong = root.document.createElement('strong');
        strong.className = 'chart-finding-level';
        strong.appendChild(root.document.createTextNode(item.label));
        li.appendChild(strong);
        li.appendChild(root.document.createTextNode(' ' + item.text));
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
  }

  function suggestCompleteTargetsForChart() {
    const entry = state.chartEntries[state.chartIndex];
    // Without a chart file the stage the visitor chose names the chart and the track too.
    if (!entry && !state.completeEdited.stage) return;
    const track = entry ? entry.track : parseCompleteInt('completeStage');
    if (!Number.isInteger(track) || track < 0 || track > 11) return;
    const val = String(track);
    if (!state.completeEdited.stage) {
      const el = $('completeStage');
      if (el) el.value = val;
    }
    if (!state.completeEdited.chartIndex) {
      const el = $('completeChartIndex');
      if (el) el.value = val;
    }
    if (!state.completeEdited.xaTrack && !state.xaTrackFromReplaces) {
      const el = $('completeXaTrack');
      if (el) el.value = val;
    }
  }

  // Take whole beats off the front or the back of a section list.
  function dropBeats(sections, count, fromEnd) {
    const out = sections.map(s => ({ beats: s.beats, type: s.type }));
    let left = count;
    while (left > 0 && out.length > 0) {
      const at = fromEnd ? out.length - 1 : 0;
      const take = Math.min(left, out[at].beats);
      out[at].beats -= take;
      left -= take;
      if (out[at].beats === 0) out.splice(at, 1);
    }
    return out;
  }

  // The chart of panel 02b, for a complete song without a chart file. Panel 02b counts from the start of the
  // whole song and the converted audio starts at the trim, so the first beat moves by the trim start. Beats
  // outside the converted part are dropped in whole bars, which keeps the others at their place in the music.
  function chartFromSong() {
    const base = buildCurrentOriginalChart();
    if (state.analyzing || !base || !state.converted) return null;
    if (!base.sections.every(s => Number.isInteger(s.beats) && s.beats > 0)) return base;
    const FPS = root.SongChart.FPS;
    const beatFrames = (60 * FPS) / state.bpm;
    const trim = state.converted.description.trim;
    let first = (state.firstBeatSeconds - (trim ? trim.startSeconds : 0)) * FPS;
    let sections = base.sections;
    if (first < 0) {
      const early = Math.ceil(-first / (4 * beatFrames)) * 4;
      sections = dropBeats(sections, early, false);
      first += early * beatFrames;
    }
    const firstBeat = Math.max(1, Math.round(first));
    let beats = sections.reduce((sum, s) => sum + s.beats, 0);
    const stop = parseCompleteInt('completeStopSeconds');
    const sync = parseCompleteInt('completeSyncFrames');
    if (Number.isInteger(stop) && stop > 0 && Number.isInteger(sync)) {
      const room = (stop * FPS - firstBeat - sync) / beatFrames;
      if (beats > room + 0.02) {
        const late = Math.min(beats, Math.ceil((beats - room - 0.02) / 4) * 4);
        sections = dropBeats(sections, late, true);
        beats -= late;
      }
    }
    if (sections.length === 0) return null;
    return {
      firstBeat,
      frames: Math.round(beats * beatFrames),
      beats,
      introBeats: sections[0].type === 0 ? sections[0].beats : 0,
      sections
    };
  }

  // A chart file in panel 04 wins; while one is being read or could not be read, no other chart takes its place.
  function completeChart() {
    const entry = state.chartEntries[state.chartIndex];
    if (entry) return entry.chart;
    if (state.chartReading || state.chartError) return null;
    return chartFromSong();
  }

  function buildCompleteParts() {
    return {
      title: state.converted.description.title,
      target: {
        stage: parseCompleteInt('completeStage'),
        chartIndex: parseCompleteInt('completeChartIndex'),
        xaTrack: parseCompleteInt('completeXaTrack')
      },
      stopSeconds: parseCompleteInt('completeStopSeconds'),
      syncFrames: parseCompleteInt('completeSyncFrames'),
      xaBytes: state.converted.xaBytes,
      audio: state.converted.description,
      chart: completeChart()
    };
  }

  function formatCompleteItems(errors, warnings) {
    const items = [];
    for (const text of errors) {
      items.push({ level: 'error', label: 'Error:', text });
    }
    for (const text of warnings) {
      items.push({ level: 'warning', label: 'Warning:', text });
    }
    return items;
  }

  function updateCompleteExport() {
    updateCompleteStatus();
    const testBtn = $('testCompleteBtn');
    if (testBtn) testBtn.disabled = $('downloadCompleteBtn').disabled;
  }

  function updateCompleteStatus() {
    const dlBtn = $('downloadCompleteBtn');
    const hasFreshConverted = Boolean(state.converted && !state.stale);
    const fromFile = Boolean(state.chartEntries[state.chartIndex]);
    const hasChart = Boolean(completeChart());

    if (!hasFreshConverted || !hasChart) {
      if (dlBtn) dlBtn.disabled = true;
      let msg;
      if (!hasFreshConverted) {
        msg = state.stale
          ? 'Converted audio is out of date. Convert again in Convert, listen and download before exporting a complete song package.'
          : 'Convert the audio in Convert, listen and download before exporting a complete song package.';
      } else if (state.chartReading) {
        msg = 'Reading the chart file in Check against a chart.';
      } else if (state.chartError) {
        msg = 'The chart file in Check against a chart could not be read. Press Clear chart to go on without it.';
      } else if (state.analyzing) {
        msg = 'Finding the beats of the song. Its chart from Check and adjust is used when that is done.';
      } else {
        msg = 'No chart was made from this song. Set the tempo and add dance sections in step 3, or finish with Download audio .zip in Convert, listen and download, which needs no chart.';
      }
      setCompleteStatusContent('', msg, []);
      return;
    }

    if (!fromFile && parseCompleteInt('completeStage') === undefined) {
      if (dlBtn) dlBtn.disabled = true;
      setCompleteStatusContent('', 'Choose a stage to finish. The chart made from your song in step 3 is used; Check against a chart can stay empty.', []);
      return;
    }

    if (!root.SongExport || typeof root.SongExport.checkPackage !== 'function') {
      if (dlBtn) dlBtn.disabled = true;
      setCompleteStatusContent('error', 'Complete song export module is not available.', []);
      return;
    }

    const { errors, warnings } = root.SongExport.checkPackage(buildCompleteParts());
    if (dlBtn) dlBtn.disabled = errors.length > 0;

    if (errors.length > 0) {
      const errWord = errors.length === 1 ? '1 error' : errors.length + ' errors';
      const warnPart = warnings.length > 0
        ? ', ' + (warnings.length === 1 ? '1 warning' : warnings.length + ' warnings')
        : '';
      setCompleteStatusContent(
        'error',
        'Cannot export (' + errWord + warnPart + '):',
        formatCompleteItems(errors, warnings)
      );
    } else if (warnings.length > 0) {
      const warnWord = warnings.length === 1 ? '1 warning' : warnings.length + ' warnings';
      setCompleteStatusContent(
        'warn',
        'Ready to download with ' + warnWord + ':',
        formatCompleteItems([], warnings)
      );
    } else {
      setCompleteStatusContent(
        'ok',
        'Ready to download complete song package (audio.xa, chart.bin, and song.json).' +
          (fromFile ? '' : ' It uses the chart made from your song in step 3.'),
        []
      );
    }
  }

  // Hand one song to the Play tab of Character Editor; that page picks it up when it is shown.
  async function openInPractice(record) {
    await root.SongPracticeSource.handoff.put(record);
    if (root.PageTabs) root.PageTabs.show('BAG2_Move_Viewer.html');
    else root.location.href = 'BAG2_Move_Viewer.html';
  }

  async function onTestComplete() {
    if (!state.converted || state.stale || !completeChart()) return;
    const parts = buildCompleteParts();
    if (root.SongExport.checkPackage(parts).errors.length > 0) {
      updateCompleteExport();
      return;
    }
    try {
      const chart = parts.chart;
      await openInPractice({
        title: parts.title,
        song: parts.target.stage,
        chart: { ...chart, firstBeat: chart.firstBeat + parts.syncFrames },
        seconds: parts.stopSeconds,
        bytes: parts.xaBytes
      });
    } catch (err) {
      setCompleteStatusContent('error', err && err.message ? err.message : String(err), []);
    }
  }

  function onCompleteFieldEdit(field) {
    state.restoreData = null;
    if (field && Object.prototype.hasOwnProperty.call(state.completeEdited, field)) {
      state.completeEdited[field] = true;
    }
    if (field === 'stage' && !state.chartEntries[state.chartIndex]) suggestCompleteTargetsForChart();
    updateCompleteExport();
    touchSavedWork();
  }

  function onDownloadComplete() {
    if (!state.converted || state.stale) return;
    if (!completeChart()) return;
    if (!root.SongExport || typeof root.SongExport.buildPackage !== 'function') return;

    const parts = buildCompleteParts();
    const { errors, warnings } = root.SongExport.checkPackage(parts);
    if (errors.length > 0) {
      updateCompleteExport();
      return;
    }

    try {
      const zip = root.SongExport.buildPackage(parts);
      const name = root.SongAudioTool.fileName(parts.title, parts.target.xaTrack).replace(/\.zip$/, '-complete.zip');
      triggerDownload(zip, name);
      setCompleteStatusContent(
        warnings.length > 0 ? 'warn' : 'ok',
        'Downloaded ' + name + ' (audio.xa, chart.bin, and song.json).',
        formatCompleteItems([], warnings)
      );
    } catch (err) {
      setCompleteStatusContent('error', err && err.message ? err.message : String(err), []);
    }
  }


  function canReplaceDiscSongs() {
    return (state.discKind === 'usa' || state.discKind === 'ce') && state.discSongs.length > 0;
  }

  function discSongEntry(song) {
    if (!Number.isInteger(song)) return null;
    return state.discSongs.find(s => s && s.song === song) || null;
  }

  function maxSecondsForSong(song) {
    const entry = discSongEntry(song);
    if (entry && Number.isInteger(entry.maxSectors) && entry.maxSectors > 0) {
      const samplesPerSector = root.SongAudioTool ? root.SongAudioTool.SAMPLES_PER_SECTOR_STEREO : 2016;
      return Math.floor((entry.maxSectors * samplesPerSector) / SAMPLE_RATE_OUT);
    }
    if (Number.isInteger(song) && song >= 8 && song <= 11) return LONG_SLOT_MAX_SECONDS;
    return SHORT_SLOT_MAX_SECONDS;
  }

  function maxSectorsForSong(song) {
    const entry = discSongEntry(song);
    if (entry && Number.isInteger(entry.maxSectors) && entry.maxSectors > 0) {
      return entry.maxSectors;
    }
    const limitSec = maxSecondsForSong(song);
    const samplesPerSector = root.SongAudioTool ? root.SongAudioTool.SAMPLES_PER_SECTOR_STEREO : 2016;
    return Math.ceil((limitSec * SAMPLE_RATE_OUT) / samplesPerSector);
  }

  function selectedOrigSongEntry() {
    if (!canReplaceDiscSongs() || !Number.isInteger(state.selectedOrigSong)) return null;
    return discSongEntry(state.selectedOrigSong);
  }

  function maxSectionsForEntry(entry) {
    if (entry && Number.isInteger(entry.maxSections)) return entry.maxSections;
    if (entry && Number.isInteger(entry.chartBytes) && entry.chartBytes >= 10) {
      return Math.floor((entry.chartBytes - 10) / 2);
    }
    return DEFAULT_MAX_SECTIONS;
  }

  function currentMaxSections() {
    return maxSectionsForEntry(selectedOrigSongEntry());
  }

  function formatBarNumber(bar) {
    if (typeof bar !== 'number' || !Number.isFinite(bar)) return '?';
    return Number.isInteger(bar) ? String(bar) : bar.toFixed(2);
  }

  function formatFirstBeatVal(sec) {
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return '0';
    return String(Math.round(sec * 1000) / 1000);
  }

  function setAnalysisControlsEnabled(enabled) {
    for (const id of [
      'bpmInput', 'bpmHalfBtn', 'bpmDoubleBtn',
      'firstBeatInput', 'firstBeatEarlierBtn', 'firstBeatLaterBtn',
      'playBeatCheckBtn', 'addSectionBtn', 'suggestAgainBtn', 'origStopSeconds'
    ]) {
      const el = $(id);
      if (el) el.disabled = !enabled;
    }
  }

  function abortAnalysis() {
    if (state.analyzeAbort) {
      try { state.analyzeAbort.abort(); } catch (_) {}
      state.analyzeAbort = null;
    }
    state.analyzing = false;
  }

  function setSendProgress(fraction, visible) {
    const bar = $('sendProgress');
    if (!bar) return;
    bar.hidden = !visible;
    bar.max = 100;
    bar.value = Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)));
  }

  function resetAnalysisWorkspace() {
    abortAnalysis();
    state.sendSeq++;
    state.sending = false;
    state.analysis = null;
    state.initialBpm = null;
    state.initialOtherAlts = [];
    state.bpm = null;
    state.bpmEditedByHand = false;
    state.firstBeatSeconds = 0;
    state.firstBeatEditedByHand = false;
    state.sections = [];
    state.chartEditedByHand = false;
    state.origStopEdited = false;

    setAnalysisControlsEnabled(false);
    setSendProgress(0, false);

    for (const id of ['bpmInput', 'firstBeatInput', 'origUseUntil', 'origStopSeconds']) {
      const el = $(id);
      if (el) el.value = '';
    }
    const useUntilWrap = $('origUseUntilWrap');
    if (useUntilWrap) useUntilWrap.hidden = true;
    const useUntilEl = $('origUseUntil');
    if (useUntilEl) useUntilEl.disabled = true;

    const steadyEl = $('steadyWarning');
    if (steadyEl) {
      steadyEl.hidden = true;
      clearEl(steadyEl);
    }
    const handEl = $('handEditNotice');
    if (handEl) {
      handEl.hidden = true;
      clearEl(handEl);
    }
    clearEl($('bpmAlternatives'));
    clearEl($('chartSectionsList'));

    setStatusBox('analyzeStatus', '', 'Open a song file to find its tempo, first beat, rests, and solo places.');
    setStatusBox('beatCheckStatus', '', '');
    setStatusBox('lengthStatus', '', '');
    setStatusBox('restsSummary', '', 'Rests will appear here after the song is checked.');
    setStatusBox('solosSummary', '', 'Solo places will appear here after the song is checked.');
    state.lastSectionsProblem = '';
    setText('danceSectionsSummary', 'Dance sections (0)');
    setText('sectionCountStatus', '0 of ' + currentMaxSections() + ' sections used');
    setStatusBox('chartProblemsStatus', '', '');
    updateOriginalSongUi();
  }

  function readUseUntilState() {
    const hasAudio = Boolean(state.channels44100 && state.durationSeconds > 0);
    const editableDisc = canReplaceDiscSongs() && Number.isInteger(state.selectedOrigSong);
    const limitSec = editableDisc
      ? maxSecondsForSong(state.selectedOrigSong)
      : SHORT_SLOT_MAX_SECONDS;
    const isTooLong = hasAudio && editableDisc && state.durationSeconds > limitSec;

    const el = $('origUseUntil');
    const raw = el ? String(el.value).trim() : '';
    let useUntil = null;
    let error = '';

    if (isTooLong) {
      if (raw === '') {
        error = 'This song is ' + state.durationSeconds.toFixed(1) + ' s long, which is over the ' +
          limitSec + ' s limit for this slot. Enter a time in "Use until" (at most ' + limitSec + ' s) to end it with a short fade out.';
      } else {
        const val = Number(raw);
        if (!Number.isFinite(val) || val <= 0) {
          error = 'Use until must be a positive number of seconds.';
        } else if (val > limitSec) {
          error = 'Use until (' + val.toFixed(1) + ' s) must be at most ' + limitSec + ' s for this slot.';
        } else if (val > state.durationSeconds) {
          error = 'Use until (' + val.toFixed(1) + ' s) cannot be past the end of the song (' + state.durationSeconds.toFixed(1) + ' s).';
        } else {
          useUntil = val;
        }
      }
    }

    const effectiveAudioSeconds = hasAudio
      ? (useUntil !== null ? useUntil : state.durationSeconds)
      : 0;

    return {
      limitSec,
      isTooLong,
      useUntil,
      error,
      effectiveAudioSeconds
    };
  }

  function readOrigStopSeconds(lengthInfo) {
    const el = $('origStopSeconds');
    const raw = el ? String(el.value).trim() : '';
    if (raw === '') {
      if (lengthInfo && lengthInfo.effectiveAudioSeconds > 0 && !lengthInfo.error) {
        return Math.floor(lengthInfo.effectiveAudioSeconds);
      }
      return null;
    }
    const n = Number(raw);
    return Number.isInteger(n) ? n : NaN;
  }

  function refreshOriginalLengthUi(resetStopDefault) {
    const hasAudio = Boolean(state.channels44100 && state.durationSeconds > 0);
    const wrap = $('origUseUntilWrap');
    const useEl = $('origUseUntil');
    const stopEl = $('origStopSeconds');
    const info = readUseUntilState();

    if (wrap) wrap.hidden = !info.isTooLong;
    if (useEl) {
      useEl.disabled = !info.isTooLong;
      if (!info.isTooLong && useEl.value !== '') useEl.value = '';
    }

    if (hasAudio && stopEl && (resetStopDefault || !state.origStopEdited)) {
      const capSec = info.useUntil !== null
        ? info.useUntil
        : (info.isTooLong ? info.limitSec : state.durationSeconds);
      const suggestedStop = Math.max(1, Math.floor(capSec));
      stopEl.value = String(suggestedStop);
    }

    if (!hasAudio) {
      setStatusBox('lengthStatus', '', '');
      return info;
    }

    if (info.error) {
      setStatusBox('lengthStatus', 'error', info.error);
    } else if (info.isTooLong && info.useUntil !== null) {
      setStatusBox(
        'lengthStatus',
        'ok',
        'Will use the first ' + info.useUntil.toFixed(1) + ' s with a short fade out (fits the ' + info.limitSec + ' s limit).'
      );
    } else if (canReplaceDiscSongs()) {
      setStatusBox(
        'lengthStatus',
        'ok',
        'Song length (' + state.durationSeconds.toFixed(1) + ' s) fits the ' + info.limitSec + ' s limit for this slot.'
      );
    } else {
      setStatusBox('lengthStatus', '', '');
    }

    return info;
  }

  function buildCurrentOriginalChart() {
    if (!Array.isArray(state.sections) || state.sections.length === 0) return null;
    if (!Number.isFinite(state.bpm) || state.bpm <= 0) return null;
    const FPS = root.SongChart ? root.SongChart.FPS : (53693175 / 897619);
    const firstBeat = Math.max(1, Math.round(state.firstBeatSeconds * FPS));
    let totalBeats = 0;
    const sections = [];
    for (let i = 0; i < state.sections.length; i++) {
      const sec = state.sections[i];
      const beats = Number(sec.beats);
      const type = Number(sec.type);
      sections.push({ beats, type });
      if (Number.isInteger(beats) && beats > 0) totalBeats += beats;
    }
    const frames = totalBeats > 0 ? Math.round((60 * FPS * totalBeats) / state.bpm) : 0;
    const introBeats = sections.length > 0 && sections[0].type === 0 && Number.isInteger(sections[0].beats) && sections[0].beats >= 0
      ? sections[0].beats
      : 0;
    return {
      firstBeat,
      frames,
      beats: totalBeats,
      introBeats,
      sections
    };
  }

  function renderRestsAndSolos(chart) {
    const restsBox = $('restsSummary');
    const solosBox = $('solosSummary');
    if (!chart || !Array.isArray(chart.sections) || chart.sections.length === 0 || !Number.isFinite(state.bpm) || state.bpm <= 0) {
      setStatusBox('restsSummary', '', 'No rests to show yet.');
      setStatusBox('solosSummary', '', 'No solo places to show yet.');
      return;
    }

    const validForDescribe = chart.beats > 0 && chart.frames > 0 &&
      chart.sections.every(s => Number.isInteger(s.beats) && s.beats > 0 && Number.isInteger(s.type));

    let rests = [];
    let solos = [];
    let chartBpm = state.bpm;

    if (validForDescribe && root.SongAnalyze && typeof root.SongAnalyze.describe === 'function') {
      try {
        const desc = root.SongAnalyze.describe(chart);
        chartBpm = desc.bpm;
        rests = desc.rests;
        solos = desc.solos;
      } catch (_) {}
    } else {
      const beatSec = 60 / state.bpm;
      let beatPos = 0;
      for (const sec of chart.sections) {
        const b = Number.isInteger(sec.beats) && sec.beats > 0 ? sec.beats : 0;
        const startSec = state.firstBeatSeconds + beatPos * beatSec;
        const startBar = beatPos / 4 + 1;
        if (sec.type === 0 && b > 0) {
          rests.push({ bar: startBar, beats: b, seconds: startSec });
        } else if ((sec.type === 1 || sec.type === 2) && b > 0) {
          solos.push({ player: sec.type, startBar, endBar: (beatPos + b) / 4, seconds: startSec });
        }
        beatPos += b;
      }
    }

    const secPerBeat = 60 / chartBpm;

    if (restsBox) {
      clearEl(restsBox);
      restsBox.dataset.kind = '';
      const p = root.document.createElement('p');
      const countLabel = rests.length === 1 ? '1 rest' : rests.length + ' rests';
      p.appendChild(root.document.createTextNode('Rests: ' + countLabel));
      restsBox.appendChild(p);
      if (rests.length > 0) {
        const ul = root.document.createElement('ul');
        ul.className = 'summary-list';
        for (const r of rests) {
          const li = root.document.createElement('li');
          const durSec = r.beats * secPerBeat;
          li.appendChild(root.document.createTextNode(
            'Bar ' + formatBarNumber(r.bar) + ': ' + r.beats + (r.beats === 1 ? ' beat' : ' beats') +
            ' (' + durSec.toFixed(2) + ' s)'
          ));
          ul.appendChild(li);
        }
        restsBox.appendChild(ul);
      }
    }

    if (solosBox) {
      clearEl(solosBox);
      solosBox.dataset.kind = '';
      const p = root.document.createElement('p');
      const countLabel = solos.length === 1 ? '1 solo place' : solos.length + ' solo places';
      p.appendChild(root.document.createTextNode('Solo places: ' + countLabel));
      solosBox.appendChild(p);
      if (solos.length > 0) {
        const ul = root.document.createElement('ul');
        ul.className = 'summary-list';
        for (const s of solos) {
          const li = root.document.createElement('li');
          li.appendChild(root.document.createTextNode(
            'Player ' + s.player + ': bar ' + formatBarNumber(s.startBar) + ' to ' +
            formatBarNumber(s.endBar) + ' (' + s.seconds.toFixed(2) + ' s)'
          ));
          ul.appendChild(li);
        }
        solosBox.appendChild(ul);
      }
    }
  }

  function renderBpmAlternatives() {
    const box = $('bpmAlternatives');
    if (!box) return;
    clearEl(box);
    if (!state.analysis) return;
    const candidates = [];
    const addCandidate = bpm => {
      if (!Number.isFinite(bpm) || bpm <= 10 || bpm > 400) return;
      if (Number.isFinite(state.bpm)) {
        if (Math.abs(bpm - state.bpm) < 0.05) return;
        if (Math.abs(bpm - state.bpm / 2) < 0.05) return;
        if (Math.abs(bpm - state.bpm * 2) < 0.05) return;
      }
      if (candidates.some(c => Math.abs(c - bpm) < 0.05)) return;
      candidates.push(bpm);
    };
    if (Array.isArray(state.analysis.alternatives)) {
      for (const alt of state.analysis.alternatives) {
        if (!alt || alt.relation === 'half' || alt.relation === 'double') continue;
        addCandidate(alt.bpm);
      }
    }
    if (Number.isFinite(state.initialBpm)) addCandidate(state.initialBpm);
    for (const bpm of state.initialOtherAlts) addCandidate(bpm);
    for (const bpm of candidates) {
      const btn = root.document.createElement('button');
      btn.type = 'button';
      btn.className = 'bpm-alt-btn';
      btn.dataset.bpm = String(bpm);
      btn.appendChild(root.document.createTextNode('Try ' + bpm + ' BPM'));
      btn.addEventListener('click', () => applyBpm(bpm));
      box.appendChild(btn);
    }
  }

  function renderSteadyWarning() {
    const el = $('steadyWarning');
    if (!el) return;
    if (state.analysis && state.analysis.steady === false) {
      clearEl(el);
      el.hidden = false;
      el.dataset.kind = 'warn';
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(
        'The tempo may be wrong or may change during the song. Use Beat check to verify the BPM and first beat.'
      ));
      el.appendChild(p);
    } else {
      clearEl(el);
      el.hidden = true;
    }
  }

  function showHandEditNotice(msg) {
    const el = $('handEditNotice');
    if (!el) return;
    if (msg) {
      clearEl(el);
      el.hidden = false;
      el.dataset.kind = 'warn';
      const p = root.document.createElement('p');
      p.appendChild(root.document.createTextNode(msg));
      el.appendChild(p);
    } else {
      clearEl(el);
      el.hidden = true;
    }
  }

  function renderSectionsList() {
    const list = $('chartSectionsList');
    if (!list) return;
    clearEl(list);
    for (let i = 0; i < state.sections.length; i++) {
      const sec = state.sections[i];
      const row = root.document.createElement('div');
      row.className = 'section-row';
      row.dataset.index = String(i);

      const num = root.document.createElement('span');
      num.className = 'sec-num';
      num.appendChild(root.document.createTextNode((i + 1) + '.'));
      row.appendChild(num);

      const sel = root.document.createElement('select');
      sel.className = 'sec-type';
      sel.dataset.index = String(i);
      sel.setAttribute('aria-label', 'Section ' + (i + 1) + ' type');
      for (const optDef of SECTION_TYPES) {
        const opt = root.document.createElement('option');
        opt.value = String(optDef.value);
        opt.appendChild(root.document.createTextNode(optDef.label));
        sel.appendChild(opt);
      }
      sel.value = String(sec.type);
      sel.addEventListener('change', () => {
        state.restoreData = null;
        state.sections[i].type = Number(sel.value);
        state.chartEditedByHand = true;
        showHandEditNotice('');
        updateOriginalSongUi();
        touchSavedWork();
      });
      row.appendChild(sel);

      const beatsInput = root.document.createElement('input');
      beatsInput.type = 'number';
      beatsInput.className = 'sec-beats';
      beatsInput.dataset.index = String(i);
      beatsInput.value = Number.isFinite(sec.beats) ? String(sec.beats) : '';
      beatsInput.setAttribute('min', '1');
      beatsInput.setAttribute('max', '255');
      beatsInput.setAttribute('step', '1');
      beatsInput.setAttribute('aria-label', 'Section ' + (i + 1) + ' beats');
      const onBeatsChange = () => {
        state.restoreData = null;
        const raw = String(beatsInput.value).trim();
        state.sections[i].beats = raw === '' ? NaN : Number(raw);
        state.chartEditedByHand = true;
        showHandEditNotice('');
        updateOriginalSongUi();
        touchSavedWork();
      };
      beatsInput.addEventListener('input', onBeatsChange);
      beatsInput.addEventListener('change', onBeatsChange);
      row.appendChild(beatsInput);

      const upBtn = root.document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'sec-up';
      upBtn.disabled = i === 0;
      upBtn.appendChild(root.document.createTextNode('Up'));
      upBtn.addEventListener('click', () => {
        if (i <= 0) return;
        state.restoreData = null;
        const tmp = state.sections[i - 1];
        state.sections[i - 1] = state.sections[i];
        state.sections[i] = tmp;
        state.chartEditedByHand = true;
        showHandEditNotice('');
        renderSectionsList();
        updateOriginalSongUi();
        touchSavedWork();
      });
      row.appendChild(upBtn);

      const downBtn = root.document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'sec-down';
      downBtn.disabled = i === state.sections.length - 1;
      downBtn.appendChild(root.document.createTextNode('Down'));
      downBtn.addEventListener('click', () => {
        if (i >= state.sections.length - 1) return;
        state.restoreData = null;
        const tmp = state.sections[i + 1];
        state.sections[i + 1] = state.sections[i];
        state.sections[i] = tmp;
        state.chartEditedByHand = true;
        showHandEditNotice('');
        renderSectionsList();
        updateOriginalSongUi();
        touchSavedWork();
      });
      row.appendChild(downBtn);

      const remBtn = root.document.createElement('button');
      remBtn.type = 'button';
      remBtn.className = 'sec-remove';
      remBtn.appendChild(root.document.createTextNode('Remove'));
      remBtn.addEventListener('click', () => {
        state.restoreData = null;
        state.sections.splice(i, 1);
        state.chartEditedByHand = true;
        showHandEditNotice('');
        renderSectionsList();
        updateOriginalSongUi();
        touchSavedWork();
      });
      row.appendChild(remBtn);

      list.appendChild(row);
    }
  }

  function evaluateOriginalSong() {
    const problems = [];
    const warnings = [];
    const maxSec = currentMaxSections();
    const lengthInfo = readUseUntilState();
    const stopSeconds = readOrigStopSeconds(lengthInfo);
    const chart = buildCurrentOriginalChart();

    if (state.discLoading) {
      return {
        ready: false,
        reason: 'Reading the game disc...',
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    if (!state.channels44100) {
      return {
        ready: false,
        reason: canReplaceDiscSongs()
          ? 'Open a song file in step 2 to build a custom song.'
          : state.discKind === 'ce'
            ? 'Open the Community Edition disc (.bin) itself to replace a song.'
            : 'Open a North American or Community Edition game disc (.bin) and a song file to send a custom song to the builder.',
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    if (state.analyzing) {
      return {
        ready: false,
        reason: 'Wait for the song tempo check to finish.',
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    if (!state.analysis || !Number.isFinite(state.bpm) || state.bpm <= 0) {
      return {
        ready: false,
        reason: 'Tempo and beats could not be found for this song.',
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    if (state.sections.length === 0) {
      problems.push('Add at least one dance section.');
    }
    if (state.sections.length > maxSec) {
      problems.push(
        'Too many sections: ' + state.sections.length + ' used, but at most ' + maxSec + ' fit in this song slot.'
      );
    }

    let totalBeats = 0;
    let allBeatsValid = true;
    for (let i = 0; i < state.sections.length; i++) {
      const sec = state.sections[i];
      if (!Number.isInteger(sec.beats) || sec.beats < 1 || sec.beats > MAX_SECTION_BEATS) {
        problems.push('Section ' + (i + 1) + ' beats must be a whole number from 1 to ' + MAX_SECTION_BEATS + '.');
        allBeatsValid = false;
      } else {
        totalBeats += sec.beats;
      }
      if (!Number.isInteger(sec.type) || sec.type < 0 || sec.type > 3) {
        problems.push('Section ' + (i + 1) + ' type must be Rest, Both dance, Player 1 solo, or Player 2 solo.');
      }
    }

    if (allBeatsValid && state.sections.length > 0) {
      if (totalBeats < 1 || totalBeats > MAX_CHART_BEATS) {
        problems.push('Total beats (' + totalBeats + ') is outside the game limit (1 to ' + MAX_CHART_BEATS + ').');
      }
    }

    if (canReplaceDiscSongs()) {
      const trimText = trimProblem();
      if (trimText) problems.push(trimText);
    }

    if (lengthInfo.error) {
      problems.push(lengthInfo.error);
    }

    if (!Number.isInteger(stopSeconds) || stopSeconds < 1 || stopSeconds > 65535) {
      problems.push('Music stop time must be a whole number of seconds from 1 to 65535.');
    } else if (!lengthInfo.error && lengthInfo.effectiveAudioSeconds > 0 && stopSeconds > lengthInfo.effectiveAudioSeconds) {
      problems.push(
        'Stop time (' + stopSeconds + ' s) is after the end of the audio (' + lengthInfo.effectiveAudioSeconds.toFixed(1) + ' s).'
      );
    }

    const FPS = root.SongChart ? root.SongChart.FPS : (53693175 / 897619);
    if (chart && chart.frames > 0 && Number.isInteger(stopSeconds) && stopSeconds >= 1) {
      const chartEndSeconds = (chart.firstBeat + chart.frames) / FPS;
      if (chartEndSeconds >= stopSeconds) {
        problems.push(
          'Chart ends at ' + chartEndSeconds.toFixed(1) + ' s, which is not before the stop time (' + stopSeconds + ' s).'
        );
      }
    }

    const plannedSamples = lengthInfo.effectiveAudioSeconds > 0
      ? Math.min(state.channels44100[0].length, Math.round(lengthInfo.effectiveAudioSeconds * SAMPLE_RATE_IN))
      : 0;
    const plannedSectors = plannedSamples > 0 && root.SongAudioTool
      ? root.SongAudioTool.planSize(plannedSamples).sectors
      : 0;

    if (canReplaceDiscSongs() && Number.isInteger(state.selectedOrigSong) && root.SongDisc && typeof root.SongDisc.planSong === 'function') {
      const plan = root.SongDisc.planSong({
        songs: state.discSongs,
        song: state.selectedOrigSong,
        chart,
        seconds: Number.isInteger(stopSeconds) ? stopSeconds : undefined,
        audioSectors: plannedSectors > 0 ? plannedSectors : undefined,
        capacity: maxSectorsForSong(state.selectedOrigSong)
      });
      for (const msg of plan.problems) {
        if (!problems.some(p => p === msg) &&
            !(state.sections.length > maxSec && /sections.*fit/i.test(msg)) &&
            !(totalBeats > MAX_CHART_BEATS && /beats must be at most/i.test(msg)) &&
            !(!allBeatsValid && /Section \d+ beats/i.test(msg)) &&
            !(!allBeatsValid && /^(frames|beats) must be at least 1/i.test(msg))) {
          problems.push(msg);
        }
      }
      for (const w of plan.warnings) warnings.push(w);
    } else if (chart && root.SongChart && typeof root.SongChart.checkChart === 'function') {
      const chartProbs = root.SongChart.checkChart(chart, { maxBytes: 8 + maxSec * 2 + 2 });
      for (const msg of chartProbs) {
        if (!problems.some(p => p === msg) &&
            !(state.sections.length > maxSec && /exceeds the \d+-byte limit/i.test(msg)) &&
            !(totalBeats > MAX_CHART_BEATS && /beats must be at most/i.test(msg)) &&
            !(!allBeatsValid && /Section \d+ beats/i.test(msg))) {
          problems.push(msg);
        }
      }
    }

    if (!canReplaceDiscSongs()) {
      const discReason = state.discKind === 'ce'
        ? 'Open the Community Edition disc (.bin) itself to replace a song.'
        : state.discKind === 'jp'
          ? 'Japanese discs are not supported here. Open a North American or Community Edition game disc (.bin) to replace a song.'
          : 'Open a North American or Community Edition game disc (.bin) in step 1 to send this song to the ROM Builder.';
      return {
        ready: false,
        reason: discReason,
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    if (!Number.isInteger(state.selectedOrigSong)) {
      return {
        ready: false,
        reason: 'Choose which song to replace on the game disc in step 1.',
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    const titleEl = $('songTitle');
    const title = titleEl ? titleEl.value.trim() : '';
    if (!title) {
      problems.push('Enter a song title in step 3.');
    }

    if (problems.length > 0) {
      return {
        ready: false,
        reason: problems[0],
        problems,
        warnings,
        chart,
        stopSeconds,
        lengthInfo
      };
    }

    return {
      ready: !state.sending,
      reason: state.sending ? 'Sending song to the ROM Builder...' : '',
      problems,
      warnings,
      chart,
      stopSeconds,
      lengthInfo
    };
  }

  function updateOriginalSongUi() {
    const maxSec = currentMaxSections();
    setText('danceSectionsSummary', 'Dance sections (' + state.sections.length + ')');
    setText('sectionCountStatus', state.sections.length + ' of ' + maxSec + ' sections used');

    const chart = buildCurrentOriginalChart();
    renderRestsAndSolos(chart);

    refreshOriginalLengthUi(false);
    const evalRes = evaluateOriginalSong();

    const probBox = $('chartProblemsStatus');
    if (probBox) {
      clearEl(probBox);
      if (evalRes.problems.length > 0) {
        probBox.dataset.kind = 'error';
        const ul = root.document.createElement('ul');
        ul.className = 'chart-findings';
        for (const text of evalRes.problems) {
          const li = root.document.createElement('li');
          li.dataset.level = 'error';
          li.appendChild(root.document.createTextNode(text));
          ul.appendChild(li);
        }
        probBox.appendChild(ul);
      } else if (evalRes.warnings.length > 0) {
        probBox.dataset.kind = 'warn';
        const ul = root.document.createElement('ul');
        ul.className = 'chart-findings';
        for (const text of evalRes.warnings) {
          const li = root.document.createElement('li');
          li.dataset.level = 'warning';
          li.appendChild(root.document.createTextNode(text));
          ul.appendChild(li);
        }
        probBox.appendChild(ul);
      } else if (chart) {
        probBox.dataset.kind = 'ok';
        const p = root.document.createElement('p');
        p.appendChild(root.document.createTextNode('Chart looks good (' + chart.beats + ' beats, ' + state.sections.length + ' of ' + maxSec + ' sections).'));
        probBox.appendChild(p);
      } else {
        probBox.dataset.kind = '';
      }
    }

    const sectionProblems = evalRes.problems.filter(msg =>
      /dance section|too many sections|section \d+ |total beats|beats must be|exceeds the \d+-byte limit|sections.*fit/i.test(msg)
    );
    syncDetailsProblem('danceSectionsDetails', 'lastSectionsProblem', sectionProblems.join('\n'));

    const sendBtn = $('sendToBuilderBtn');
    if (sendBtn) sendBtn.disabled = !evalRes.ready;
    const testBtn = $('testSongBtn');
    if (testBtn) testBtn.disabled = !evalRes.ready;

    if (!state.sending) {
      if (evalRes.ready) {
        const entry = selectedOrigSongEntry();
        const slotTitle = root.SongDisc.songTitle(entry ? entry.song : state.selectedOrigSong);
        setStatusBox(
          'sendStatus',
          '',
          'Ready to replace ' + slotTitle + ' (' + evalRes.stopSeconds + ' s, ' + state.sections.length + ' sections). Send it to the ROM Builder.'
        );
      } else if (evalRes.reason) {
        setStatusBox('sendStatus', evalRes.problems.length > 0 ? 'error' : '', evalRes.reason);
      }
    }
    updateCompleteExport();
  }

  function suggestChartFromCurrent() {
    if (!state.analysis || !root.SongAnalyze || typeof root.SongAnalyze.suggestChart !== 'function') return;
    const lengthInfo = readUseUntilState();
    const maxSec = currentMaxSections();
    let endSec = readOrigStopSeconds(lengthInfo);
    if (!Number.isInteger(endSec) || endSec <= state.firstBeatSeconds) {
      const cap = lengthInfo.useUntil !== null
        ? lengthInfo.useUntil
        : (lengthInfo.isTooLong ? lengthInfo.limitSec : state.durationSeconds);
      endSec = Math.max(1, Math.floor(cap));
    }
    const analysisForSuggest = Object.assign({}, state.analysis, {
      bpm: state.bpm,
      firstBeatSeconds: state.firstBeatSeconds
    });
    try {
      const suggested = root.SongAnalyze.suggestChart(analysisForSuggest, {
        maxSections: maxSec,
        endSeconds: endSec
      });
      state.sections = suggested.chart.sections.map(s => ({ beats: s.beats, type: s.type }));
      state.chartEditedByHand = false;
      showHandEditNotice('');
      renderSectionsList();
    } catch (err) {
      state.sections = [];
      renderSectionsList();
      setStatusBox('chartProblemsStatus', 'error', err && err.message ? err.message : String(err));
    }
    updateOriginalSongUi();
  }

  function applyBpm(nextBpm) {
    if (!state.analysis || !root.SongAnalyze || typeof root.SongAnalyze.retime !== 'function') return;
    if (!Number.isFinite(nextBpm) || nextBpm <= 10 || nextBpm > 400) {
      setStatusBox('analyzeStatus', 'error', 'BPM must be a number between 10 and 400.');
      return;
    }
    try {
      state.restoreData = null;
      const retimed = root.SongAnalyze.retime(state.analysis, nextBpm);
      state.analysis = retimed;
      state.bpm = retimed.bpm;
      state.bpmEditedByHand = true;
      if (!state.firstBeatEditedByHand) {
        state.firstBeatSeconds = retimed.firstBeatSeconds;
        const fbEl = $('firstBeatInput');
        if (fbEl) fbEl.value = formatFirstBeatVal(retimed.firstBeatSeconds);
      }
      const bpmEl = $('bpmInput');
      if (bpmEl) bpmEl.value = String(retimed.bpm);
      renderSteadyWarning();
      renderBpmAlternatives();
      setStatusBox('analyzeStatus', 'ok', 'Tempo set to ' + retimed.bpm.toFixed(2) + ' BPM.');
      if (!state.chartEditedByHand) {
        suggestChartFromCurrent();
      } else {
        showHandEditNotice('Kept your edited sections after the tempo changed. Click "Suggest again" if you want a new chart.');
        updateOriginalSongUi();
      }
      touchSavedWork();
    } catch (err) {
      setStatusBox('analyzeStatus', 'error', err && err.message ? err.message : String(err));
    }
  }

  function applyFirstBeat(nextSec) {
    if (!state.analysis) return;
    if (!Number.isFinite(nextSec) || nextSec < 0 || nextSec >= state.durationSeconds) {
      setStatusBox('analyzeStatus', 'error', 'First beat must be 0 or greater and before the end of the song.');
      return;
    }
    state.restoreData = null;
    state.firstBeatSeconds = nextSec;
    state.firstBeatEditedByHand = true;
    const fbEl = $('firstBeatInput');
    if (fbEl) fbEl.value = formatFirstBeatVal(nextSec);
    if (!state.chartEditedByHand) {
      suggestChartFromCurrent();
    } else {
      showHandEditNotice('Kept your edited sections after the first beat changed. Click "Suggest again" if you want a new chart.');
      updateOriginalSongUi();
    }
    touchSavedWork();
  }

  function moveFirstBeat(deltaBeats) {
    if (!state.analysis || !Number.isFinite(state.bpm) || state.bpm <= 0) return;
    const beatSec = 60 / state.bpm;
    const next = Math.max(0, Math.min(Math.max(0, state.durationSeconds - 0.01), state.firstBeatSeconds + deltaBeats * beatSec));
    applyFirstBeat(next);
  }

  async function runAnalysis(seq, restoreOverrides) {
    abortAnalysis();
    if (!state.channels44100 || !root.SongAnalyze || typeof root.SongAnalyze.analyze !== 'function') {
      return;
    }

    const keepBpm = Boolean(restoreOverrides && restoreOverrides.bpm !== null);
    const keepFirstBeat = Boolean(restoreOverrides && restoreOverrides.firstBeatSeconds !== null);
    const keepSections = Boolean(restoreOverrides && restoreOverrides.sections !== null);
    const keepStop = Boolean(restoreOverrides && restoreOverrides.origStopEdited);

    const controller = typeof root.AbortController === 'function'
      ? new root.AbortController()
      : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };
    state.analyzeAbort = controller;
    state.analyzing = true;
    if (!keepBpm && !keepSections) {
      setAnalysisControlsEnabled(false);
    }
    setStatusBox('analyzeStatus', '', 'Finding tempo and beats... 0%');
    updateOriginalSongUi();

    try {
      const result = await root.SongAnalyze.analyze(state.channels44100, SAMPLE_RATE_IN, {
        signal: controller.signal,
        onProgress(frac) {
          if (seq !== state.openSeq || controller.signal.aborted) return;
          const pct = Math.max(0, Math.min(100, Math.round((frac || 0) * 100)));
          setStatusBox('analyzeStatus', '', 'Finding tempo and beats... ' + pct + '%');
        }
      });
      if (seq !== state.openSeq || controller.signal.aborted) return;

      state.analyzing = false;
      state.analyzeAbort = null;
      state.analysis = result;
      state.initialBpm = result.bpm;
      state.initialOtherAlts = Array.isArray(result.alternatives)
        ? result.alternatives
          .filter(a => a && a.relation !== 'half' && a.relation !== 'double' && Number.isFinite(a.bpm))
          .map(a => a.bpm)
        : [];

      const preserveBpm = keepBpm || state.bpmEditedByHand;
      const preserveFirstBeat = keepFirstBeat || state.firstBeatEditedByHand;
      const preserveSections = keepSections || state.chartEditedByHand;
      const preserveStop = keepStop || state.origStopEdited;

      if (preserveBpm && Number.isFinite(state.bpm) && state.bpm > 10 && state.bpm <= 400) {
        if (typeof root.SongAnalyze.retime === 'function') {
          try {
            state.analysis = root.SongAnalyze.retime(result, state.bpm);
          } catch (_) {}
        }
      } else {
        state.bpm = result.bpm;
        state.bpmEditedByHand = false;
        const bpmEl = $('bpmInput');
        if (bpmEl) bpmEl.value = String(result.bpm);
      }

      if (!preserveFirstBeat) {
        state.firstBeatSeconds = result.firstBeatSeconds;
        state.firstBeatEditedByHand = false;
        const fbEl = $('firstBeatInput');
        if (fbEl) fbEl.value = formatFirstBeatVal(result.firstBeatSeconds);
      }

      if (!preserveStop) {
        state.origStopEdited = false;
      }

      setAnalysisControlsEnabled(true);
      renderSteadyWarning();
      renderBpmAlternatives();
      setStatusBox(
        'analyzeStatus',
        'ok',
        preserveBpm && Number.isFinite(state.bpm)
          ? 'Tempo set to ' + state.bpm.toFixed(2) + ' BPM.'
          : 'Found ' + result.bpm.toFixed(2) + ' BPM, first beat at ' + result.firstBeatSeconds.toFixed(2) + ' s.'
      );
      refreshOriginalLengthUi(!preserveStop);
      if (!preserveSections) {
        state.chartEditedByHand = false;
        suggestChartFromCurrent();
      } else {
        renderSectionsList();
        updateOriginalSongUi();
      }
    } catch (err) {
      if (seq !== state.openSeq || controller.signal.aborted || (err && err.name === 'AbortError')) return;
      state.analyzing = false;
      state.analyzeAbort = null;
      if (keepBpm || keepSections) {
        if (Number.isFinite(state.bpm)) {
          setStatusBox('analyzeStatus', 'ok', 'Tempo set to ' + state.bpm.toFixed(2) + ' BPM.');
        }
        updateOriginalSongUi();
        return;
      }
      setAnalysisControlsEnabled(false);
      setStatusBox('analyzeStatus', 'error', err && err.message ? err.message : String(err));
      updateOriginalSongUi();
    }
  }

  function onPlayBeatCheck() {
    if (!state.channels44100 || !Number.isFinite(state.bpm) || state.bpm <= 0) return;
    stopPlayback(false);
    try {
      const ctx = ensureAudioContext();
      if (typeof ctx.resume === 'function' && ctx.state === 'suspended') {
        try {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
      const lengthInfo = readUseUntilState();
      const totalLen = state.channels44100[0].length;
      const playLen = lengthInfo.useUntil !== null
        ? Math.max(1, Math.min(totalLen, Math.round(lengthInfo.useUntil * SAMPLE_RATE_IN)))
        : totalLen;
      const srcL = state.channels44100[0];
      const srcR = state.channels44100.length > 1 ? state.channels44100[1] : srcL;

      const buf = ctx.createBuffer(2, playLen, SAMPLE_RATE_IN);
      const dstL = buf.getChannelData(0);
      const dstR = buf.getChannelData(1);
      for (let i = 0; i < playLen; i++) {
        // Song and click together stay within full scale: a loud song would otherwise cut the clicks off.
        dstL[i] = srcL[i] * 0.4;
        dstR[i] = srcR[i] * 0.4;
      }

      const periodSec = 60 / state.bpm;
      const clickLenBar = Math.round(SAMPLE_RATE_IN * 0.06);
      const clickLenBeat = Math.round(SAMPLE_RATE_IN * 0.05);
      for (let beatIdx = 0; ; beatIdx++) {
        const t = state.firstBeatSeconds + beatIdx * periodSec;
        const startSample = Math.round(t * SAMPLE_RATE_IN);
        if (startSample >= playLen) break;
        if (startSample < 0) continue;
        const isBarStart = (beatIdx % 4) === 0;
        const freq = isBarStart ? 2000 : 1400;
        const amp = isBarStart ? 0.6 : 0.5;
        const cLen = isBarStart ? clickLenBar : clickLenBeat;
        const end = Math.min(playLen, startSample + cLen);
        for (let i = startSample; i < end; i++) {
          const dt = (i - startSample) / SAMPLE_RATE_IN;
          const env = Math.exp(-dt * (isBarStart ? 60 : 70));
          const click = amp * env * Math.sin(2 * Math.PI * freq * dt);
          dstL[i] = Math.max(-1, Math.min(1, dstL[i] + click));
          dstR[i] = Math.max(-1, Math.min(1, dstR[i] + click));
        }
      }

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = buf;
      srcNode.connect(ctx.destination);
      srcNode.onended = () => {
        if (state.activeSource === srcNode) {
          state.activeSource = null;
          state.playingKind = '';
          const stopEl = $('stopBtn');
          if (stopEl) stopEl.disabled = true;
          const stopBeatEl = $('stopBeatCheckBtn');
          if (stopBeatEl) stopBeatEl.disabled = true;
          setStatusBox('beatCheckStatus', '', 'Beat check finished.');
        }
      };
      srcNode.start(0);
      state.activeSource = srcNode;
      state.playingKind = 'beatcheck';
      const stopEl = $('stopBtn');
      if (stopEl) stopEl.disabled = false;
      const stopBeatEl = $('stopBeatCheckBtn');
      if (stopBeatEl) stopBeatEl.disabled = false;
      setStatusBox(
        'beatCheckStatus',
        'ok',
        'Playing song with beat clicks (' + state.bpm.toFixed(2) + ' BPM, higher click on beat 1 of each bar).'
      );
    } catch (err) {
      state.activeSource = null;
      state.playingKind = '';
      const stopBeatEl = $('stopBeatCheckBtn');
      if (stopBeatEl) stopBeatEl.disabled = true;
      setStatusBox('beatCheckStatus', 'error', 'Beat check could not play: ' + (err && err.message ? err.message : String(err)));
    }
  }

  // forTest: convert the song in the same way, but open it in Character Editor instead of queueing it.
  async function onSendToBuilder(forTest) {
    if (state.sending) return;
    const evalRes = evaluateOriginalSong();
    if (!evalRes.ready) {
      updateOriginalSongUi();
      return;
    }
    if (!root.BuildQueue || typeof root.BuildQueue.add !== 'function') {
      setStatusBox('sendStatus', 'error', 'Builder queue is not available.');
      return;
    }

    const sendSeq = ++state.sendSeq;
    const song = state.selectedOrigSong;
    const titleEl = $('songTitle');
    const title = titleEl ? titleEl.value.trim() : 'Custom song';
    const stopSeconds = evalRes.stopSeconds;
    const lengthInfo = evalRes.lengthInfo;
    const chart = evalRes.chart;
    const plainChart = {
      firstBeat: chart.firstBeat,
      frames: chart.frames,
      beats: chart.beats,
      introBeats: chart.introBeats,
      sections: chart.sections.map(s => ({ beats: s.beats, type: s.type }))
    };

    const totalLen = state.channels44100[0].length;
    const endSample = lengthInfo.useUntil !== null
      ? Math.max(1, Math.min(totalLen, Math.round(lengthInfo.useUntil * SAMPLE_RATE_IN)))
      : totalLen;
    const gainEl = $('gainDb');
    const fadeInEl = $('fadeInMs');
    const fadeOutEl = $('fadeOutMs');
    const gainDb = gainEl && Number.isFinite(Number(gainEl.value)) ? Number(gainEl.value) : 0;
    const fadeInMs = fadeInEl && Number.isFinite(Number(fadeInEl.value)) && Number(fadeInEl.value) >= 0 ? Number(fadeInEl.value) : 0;
    const userFadeOutMs = fadeOutEl && Number.isFinite(Number(fadeOutEl.value)) && Number(fadeOutEl.value) >= 0 ? Number(fadeOutEl.value) : 0;
    const fadeOutMs = lengthInfo.isTooLong ? Math.max(userFadeOutMs, AUTO_FADE_OUT_MS) : userFadeOutMs;

    state.sending = true;
    setSendProgress(0, true);
    setStatusBox('sendStatus', '', 'Converting audio for the ROM Builder...');
    const sendBtn = $('sendToBuilderBtn');
    if (sendBtn) sendBtn.disabled = true;

    try {
      const pcm = root.SongAudioTool.toPcm16(state.channels44100, {
        startSample: 0,
        endSample,
        gainDb,
        fadeInMs,
        fadeOutMs,
        sampleRate: SAMPLE_RATE_IN
      });

      const encoded = await root.SongAudioTool.encodeSong(pcm.channels, {
        fileNumber: 1,
        channelNumber: 0,
        shouldStop: () => sendSeq !== state.sendSeq,
        onProgress(info) {
          if (sendSeq !== state.sendSeq) return;
          setSendProgress(info.fraction, true);
          if (info.phase === 'resample') {
            const pct = info.totalSamples > 0 ? Math.round((info.doneSamples / info.totalSamples) * 100) : 0;
            setStatusBox('sendStatus', '', 'Preparing audio for builder... ' + pct + '%');
          } else {
            setStatusBox('sendStatus', '', 'Encoding sector ' + info.doneSectors + ' of ' + info.totalSectors + '...');
          }
        }
      });
      if (sendSeq !== state.sendSeq) return;

      if (root.SongDisc && typeof root.SongDisc.planSong === 'function') {
        const finalPlan = root.SongDisc.planSong({
          songs: state.discSongs,
          song,
          chart: plainChart,
          seconds: stopSeconds,
          audioSectors: encoded.sectors,
          capacity: maxSectorsForSong(song)
        });
        if (finalPlan.problems.length > 0) {
          throw new Error(finalPlan.problems[0]);
        }
      }

      if (forTest === true) {
        await openInPractice({ title, song, chart: plainChart, seconds: stopSeconds, bytes: encoded.bytes });
        if (sendSeq !== state.sendSeq) return;
        state.sending = false;
        setSendProgress(1, true);
        updateOriginalSongUi();
        setStatusBox('sendStatus', 'ok', 'Opened "' + title + '" in Character Editor, Play tab.');
        return;
      }

      const slotTitle = root.SongDisc.songTitle(song);
      const label = title + ' (replaces ' + slotTitle + ')';

      await root.BuildQueue.add({
        tool: 'Song Audio',
        kind: 'song',
        label,
        bytes: encoded.bytes,
        data: {
          song,
          title,
          chart: plainChart,
          seconds: stopSeconds
        }
      });
      if (sendSeq !== state.sendSeq) return;

      state.sending = false;
      setSendProgress(1, true);
      if (sendBtn) sendBtn.disabled = !evaluateOriginalSong().ready;
      setStatusBox(
        'sendStatus',
        'ok',
        'Sent "' + title + '" to replace ' + slotTitle + ' (' + stopSeconds + ' s, ' +
        plainChart.sections.length + ' sections, ' + encoded.sectors + ' sectors) to the ROM Builder. ' +
        'Open the ROM Builder, press "Add to my changes" on this song, then save the game disc.'
      );
    } catch (err) {
      if (sendSeq !== state.sendSeq) return;
      state.sending = false;
      setSendProgress(0, false);
      setStatusBox('sendStatus', 'error', 'Could not send to builder: ' + (err && err.message ? err.message : String(err)));
      const btn = $('sendToBuilderBtn');
      if (btn) btn.disabled = !evaluateOriginalSong().ready;
    }
  }

  function populateOrigSongSelect(songs) {
    const sel = $('origSongSelect');
    const wrap = $('origSongWrap');
    if (!sel) return;
    clearEl(sel);
    for (const entry of songs) {
      const opt = root.document.createElement('option');
      opt.value = String(entry.song);
      const title = root.SongDisc.songTitle(entry.song) + (entry.song > MAX_STAGE_TRACK ? ', track ' + entry.song : '');
      const maxSec = maxSectionsForEntry(entry);
      const limit = maxSecondsForSong(entry.song);
      opt.appendChild(root.document.createTextNode(
        title + ' (' + entry.seconds + ' s, up to ' + maxSec + ' sections, max ' + limit + ' s)'
      ));
      sel.appendChild(opt);
    }
    if (songs.length > 0) {
      const keepOrig = state.pendingKeepOrigSong !== null
        ? state.pendingKeepOrigSong
        : state.selectedOrigSong;
      // The song chosen under "Replaces" wins: work saved before 2026-12-30 can name another song here.
      const chosen = selectedTrack();
      const keep = [chosen, keepOrig].find(n => n !== null && songs.some(s => s.song === n)) ?? songs[0].song;
      state.pendingKeepOrigSong = null;
      state.selectedOrigSong = keep;
      sel.value = String(keep);
      sel.disabled = false;
      if (wrap) wrap.hidden = false;
      setText(
        'origSongHint',
        songs.some(s => Number.isInteger(s.maxSectors) && s.maxSectors > 0)
          ? 'The list shows the longest each song can be. A new song can be longer than the one it replaces. Several long songs share the free space on the disc.'
          : 'Songs 0 to 7 hold up to 180 seconds; songs 8 to 11 hold up to 265 seconds.'
      );
    } else {
      state.pendingKeepOrigSong = null;
      state.selectedOrigSong = null;
      sel.value = '';
      sel.disabled = true;
      if (wrap) wrap.hidden = true;
    }
  }

  function clearOrigSongSelect() {
    const sel = $('origSongSelect');
    const wrap = $('origSongWrap');
    state.discSongs = [];
    state.selectedOrigSong = null;
    if (sel) {
      clearEl(sel);
      sel.value = '';
      sel.disabled = true;
    }
    if (wrap) wrap.hidden = true;
  }

  function cancelInFlightSend() {
    if (!state.sending) return;
    state.sendSeq++;
    state.sending = false;
    setSendProgress(0, false);
  }

  function beginDiscLoad() {
    if (!state.discLoading) {
      const curTrack = selectedTrack();
      if (curTrack !== null || state.pendingKeepTrack === null) state.pendingKeepTrack = curTrack;
      if (state.selectedOrigSong !== null || state.pendingKeepOrigSong === null) state.pendingKeepOrigSong = state.selectedOrigSong;
    }
    state.discLoading = true;
    state.discId = null;
    state.discName = '';
    cancelInFlightSend();
    clearOrigSongSelect();
    setDiscKind('');
    setStatusBox('discStatus', '', 'Reading the game disc...');
    updateOriginalSongUi();
  }

  function finishDiscFail(kind, statusKind, statusText) {
    state.discLoading = false;
    state.discId = null;
    state.discName = '';
    state.discSongs = [];
    state.pendingKeepOrigSong = null;
    clearOrigSongSelect();
    setDiscKind(kind);
    setStatusBox('discStatus', statusKind, statusText);
    updateOriginalSongUi();
  }

  function selectOrigSong(val, fromReplace) {
    cancelInFlightSend();
    state.selectedOrigSong = val;
    const origEl = $('origSongSelect');
    const origValue = val === null ? '' : String(val);
    if (origEl && origEl.value !== origValue) origEl.value = origValue;
    if (!fromReplace) {
      const replaceEl = $('replaceTrack');
      if (replaceEl && offeredTracksForDisc(state.discKind).some(item => item.track === val)) {
        if (replaceEl.value !== String(val)) {
          replaceEl.value = String(val);
          syncReplaceTrackEffects();
        }
      }
    }
    refreshOriginalLengthUi(!state.origStopEdited);
    if (state.analysis) {
      if (!state.chartEditedByHand) {
        suggestChartFromCurrent();
      } else {
        showHandEditNotice('Kept your edited sections for the new song slot. Click "Suggest again" if you want a new chart.');
        updateOriginalSongUi();
      }
    } else {
      updateOriginalSongUi();
    }
  }

  function onOrigSongSelectChange() {
    const sel = $('origSongSelect');
    if (!sel) return;
    const val = Number(sel.value);
    if (sel.value === '' || !discSongEntry(val)) return;
    state.restoreData = null;
    selectOrigSong(val, false);
    touchSavedWork();
  }

  async function loadDiscRecord(rec, seq) {
    if (!rec || !(rec.bytes instanceof Uint8Array)) {
      throw new Error('This disc record has no BUST2.BIN data.');
    }
    beginDiscLoad();
    const discName = rec.name || 'game disc';
    let archive = null;
    let isCeArchive = false;
    if (root.LocalBust2 && typeof root.LocalBust2.open === 'function') {
      try {
        archive = await root.LocalBust2.open(rec.bytes);
        if (seq !== state.discSeq) return;
        isCeArchive = Boolean(archive && (archive.compressed || (Array.isArray(archive.entries) && archive.entries.length >= 648)));
      } catch (_) {}
      if (seq !== state.discSeq) return;
    }

    let exeName = rec.exe && rec.exe.name ? String(rec.exe.name).toUpperCase() : '';
    let exeBytes = rec.exe && rec.exe.bytes instanceof Uint8Array ? rec.exe.bytes : null;
    let image = null;

    if (rec.disc && root.DiscImage && typeof root.DiscImage.open === 'function') {
      image = await root.DiscImage.open(rec.disc);
      if (seq !== state.discSeq) return;
      const files = Array.isArray(image.files) ? image.files : [];
      const usaFile = files.find(f => String(f.path || '').toUpperCase() === 'SLUS_011.59');
      if (usaFile) {
        exeName = 'SLUS_011.59';
        exeBytes = await image.readFile('SLUS_011.59');
        if (seq !== state.discSeq) return;
      } else {
        const otherBoot = files.find(f => /^S[A-Z]{3}_\d{3}\.\d{2}$/i.test(String(f.path || '')));
        if (otherBoot) exeName = String(otherBoot.path).toUpperCase();
      }
    }

    // Only discs the tools can change are taken here (disc-access.js); a Japanese one gets its own message below.
    const access = root.DiscAccess
      ? root.DiscAccess.use(root.DiscAccess.of({ archive: rec.bytes, exe: exeName ? { name: exeName, bytes: exeBytes } : null }))
      : null;
    if (access && !access.editable && !/^S[LC]P[MS]_/i.test(exeName)) {
      finishDiscFail('unsupported', 'error', 'Open a North American or Community Edition game disc (.bin) to replace a song.');
      return;
    }

    if (/^S[LC]P[MS]_/i.test(exeName)) {
      state.discLoading = false;
      state.discId = rec.id || null;
      state.discName = discName;
      state.discSongs = [];
      state.pendingKeepOrigSong = null;
      clearOrigSongSelect();
      setDiscKind('jp');
      setStatusBox(
        'discStatus',
        'error',
        'This is a Japanese disc (' + exeName + '). Open a North American or Community Edition game disc (.bin) to replace a song.'
      );
      updateOriginalSongUi();
      return;
    }

    const exeIsCe = Boolean(
      exeBytes && root.SongDisc && typeof root.SongDisc.isCeExe === 'function' && root.SongDisc.isCeExe(exeBytes)
    );
    if (isCeArchive || exeIsCe) {
      if (!rec.disc || !image) {
        state.discLoading = false;
        state.discId = rec.id || null;
        state.discName = discName;
        state.discSongs = [];
        state.pendingKeepOrigSong = null;
        clearOrigSongSelect();
        setDiscKind('ce');
        setStatusBox(
          'discStatus',
          'warn',
          'Open the Community Edition disc (.bin) itself to replace a song.'
        );
        updateOriginalSongUi();
        return;
      }
      if (!exeBytes || !archive || !root.CeArchiveSave || typeof root.CeArchiveSave.chartRows !== 'function' || !root.SongDisc || typeof root.SongDisc.readCeSongs !== 'function') {
        finishDiscFail('unsupported', 'error', 'The Community Edition song reader did not load. Reload the page and try again.');
        return;
      }
      const chartRows = root.CeArchiveSave.chartRows({ archive: rec.bytes, exe: exeBytes });
      const songs = await root.SongDisc.readCeSongs({
        exe: exeBytes,
        readRow: r => archive.read(r),
        chartRows,
        image,
        allTracks: true
      });
      if (seq !== state.discSeq) return;
      state.discLoading = false;
      state.discId = rec.id || null;
      state.discName = discName;
      state.discSongs = songs;
      setDiscKind('ce');
      populateOrigSongSelect(songs);
      setStatusBox(
        'discStatus',
        'ok',
        'Opened Community Edition disc (' + discName + '). Found ' + songs.length + ' songs. Choose which song to replace below.'
      );
      refreshOriginalLengthUi(!state.origStopEdited);
      if (state.analysis) {
        if (!state.chartEditedByHand) {
          suggestChartFromCurrent();
        } else {
          showHandEditNotice('Kept your edited sections for the opened disc. Click "Suggest again" if you want a new chart.');
          updateOriginalSongUi();
        }
      } else {
        updateOriginalSongUi();
      }
      return;
    }

    if (exeName === 'SLUS_011.59' && exeBytes && root.SongDisc && root.BAG2ArchiveEdit) {
      const songs = root.SongDisc.readSongs({
        exe: exeBytes,
        readRow: r => root.BAG2ArchiveEdit.rowBytes(rec.bytes, r)
      });
      if (image && typeof root.SongDisc.addRoom === 'function') {
        try {
          await root.SongDisc.addRoom(songs, { image, exe: exeBytes });
        } catch (err) {
          console.warn('Could not measure the free space for songs; the usual limits apply.', err);
        }
      }
      if (seq !== state.discSeq) return;
      state.discLoading = false;
      state.discId = rec.id || null;
      state.discName = discName;
      state.discSongs = songs;
      setDiscKind('usa');
      populateOrigSongSelect(songs);
      setStatusBox(
        'discStatus',
        'ok',
        'Opened original North American disc (' + discName + '). Found ' + songs.length + ' songs. Choose which song to replace below.'
      );
      refreshOriginalLengthUi(!state.origStopEdited);
      if (state.analysis) {
        if (!state.chartEditedByHand) {
          suggestChartFromCurrent();
        } else {
          showHandEditNotice('Kept your edited sections for the opened disc. Click "Suggest again" if you want a new chart.');
          updateOriginalSongUi();
        }
      } else {
        updateOriginalSongUi();
      }
      return;
    }

    finishDiscFail('unsupported', 'error', 'Open a North American or Community Edition game disc (.bin) to replace a song.');
  }

  async function applySharedDisc(rec) {
    if (!rec || !rec.bytes) return;
    const seq = ++state.discSeq;
    try {
      await loadDiscRecord(rec, seq);
    } catch (err) {
      if (seq !== state.discSeq) return;
      finishDiscFail('unsupported', 'error', 'Could not read shared game disc: ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function openDiscFiles(files) {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    const seq = ++state.discSeq;
    if (!root.GameFile || typeof root.GameFile.readPicked !== 'function') {
      finishDiscFail('unsupported', 'error', 'Game disc reader is not available.');
      return;
    }
    beginDiscLoad();
    try {
      const picked = await root.GameFile.readPicked(list, msg => {
        if (seq === state.discSeq) setStatusBox('discStatus', '', msg);
      });
      if (seq !== state.discSeq) return;

      let savedId = null;
      if (typeof root.GameFile.save === 'function') {
        try {
          savedId = await root.GameFile.save({
            name: picked.archive.name,
            from: 'Song Audio',
            bytes: picked.archive.bytes,
            exe: picked.exe || null
          });
        } catch (_) {}
      }
      if (seq !== state.discSeq) return;

      await loadDiscRecord({
        id: savedId,
        name: picked.archive.name,
        bytes: picked.archive.bytes,
        exe: picked.exe || null,
        disc: picked.disc || null
      }, seq);
    } catch (err) {
      if (seq !== state.discSeq) return;
      finishDiscFail('unsupported', 'error', 'Could not open game disc: ' + (err && err.message ? err.message : String(err)));
    }
  }

  function onDiscFileInputChange() {
    const el = $('discFile');
    const files = el && el.files ? el.files : [];
    openDiscFiles(files);
  }

  function init() {
    if (state.wired) return;
    state.wired = true;

    const fileEl = $('audioFile');
    const convertEl = $('convertBtn');
    const playOrigEl = $('playOriginalBtn');
    const playConvEl = $('playConvertedBtn');
    const stopEl = $('stopBtn');
    const dlEl = $('downloadZipBtn');

    if (fileEl) fileEl.addEventListener('change', onFileInputChange);
    if (convertEl) convertEl.addEventListener('click', onConvert);
    if (playOrigEl) playOrigEl.addEventListener('click', onPlayOriginal);
    if (playConvEl) playConvEl.addEventListener('click', onPlayConverted);
    if (stopEl) stopEl.addEventListener('click', () => stopPlayback(true));
    if (dlEl) dlEl.addEventListener('click', onDownloadZip);

    for (const id of ['songTitle', 'trimStart', 'trimEnd', 'gainDb', 'fadeInMs', 'fadeOutMs']) {
      const el = $(id);
      if (el) {
        el.addEventListener('input', onSettingEdit);
        el.addEventListener('change', onSettingEdit);
      }
    }

    const cutEl = $('cutToTrimBtn');
    if (cutEl) cutEl.addEventListener('click', onCutToTrim);

    populateTracks();
    const replaceEl = $('replaceTrack');
    if (replaceEl) replaceEl.addEventListener('change', onReplaceTrackChange);

    const chartFileEl = $('chartFile');
    const chartSelectEl = $('chartSelect');
    const clearChartEl = $('clearChartBtn');
    if (chartFileEl) chartFileEl.addEventListener('change', onChartFileInputChange);
    if (chartSelectEl) chartSelectEl.addEventListener('change', onChartSelectChange);
    if (clearChartEl) clearChartEl.addEventListener('click', onClearChart);
    renderChartPicker();

    const syncEl = $('completeSyncFrames');
    if (syncEl && syncEl.value === '') syncEl.value = '0';
    for (const [id, field] of [
      ['completeStage', 'stage'],
      ['completeChartIndex', 'chartIndex'],
      ['completeXaTrack', 'xaTrack'],
      ['completeStopSeconds', 'stopSeconds'],
      ['completeSyncFrames', null]
    ]) {
      const el = $(id);
      if (el) {
        el.addEventListener('input', () => onCompleteFieldEdit(field));
        el.addEventListener('change', () => onCompleteFieldEdit(field));
      }
    }
    const dlCompleteEl = $('downloadCompleteBtn');
    if (dlCompleteEl) dlCompleteEl.addEventListener('click', onDownloadComplete);
    const testCompleteEl = $('testCompleteBtn');
    if (testCompleteEl) testCompleteEl.addEventListener('click', onTestComplete);

    const discFileEl = $('discFile');
    const origSongEl = $('origSongSelect');
    if (discFileEl) discFileEl.addEventListener('change', onDiscFileInputChange);
    if (origSongEl) origSongEl.addEventListener('change', onOrigSongSelectChange);

    const bpmEl = $('bpmInput');
    const bpmHalfEl = $('bpmHalfBtn');
    const bpmDoubleEl = $('bpmDoubleBtn');
    if (bpmEl) {
      const onBpmTyped = () => {
        if (!state.analysis) return;
        const raw = String(bpmEl.value).trim();
        applyBpm(raw === '' ? NaN : Number(raw));
      };
      bpmEl.addEventListener('change', onBpmTyped);
    }
    if (bpmHalfEl) bpmHalfEl.addEventListener('click', () => { if (state.bpm) applyBpm(state.bpm / 2); });
    if (bpmDoubleEl) bpmDoubleEl.addEventListener('click', () => { if (state.bpm) applyBpm(state.bpm * 2); });

    const fbEl = $('firstBeatInput');
    const fbEarlierEl = $('firstBeatEarlierBtn');
    const fbLaterEl = $('firstBeatLaterBtn');
    if (fbEl) {
      const onFbTyped = () => {
        if (!state.analysis) return;
        const raw = String(fbEl.value).trim();
        applyFirstBeat(raw === '' ? NaN : Number(raw));
      };
      fbEl.addEventListener('change', onFbTyped);
    }
    if (fbEarlierEl) fbEarlierEl.addEventListener('click', () => moveFirstBeat(-1));
    if (fbLaterEl) fbLaterEl.addEventListener('click', () => moveFirstBeat(1));

    const playBeatEl = $('playBeatCheckBtn');
    const stopBeatEl = $('stopBeatCheckBtn');
    if (playBeatEl) playBeatEl.addEventListener('click', onPlayBeatCheck);
    if (stopBeatEl) stopBeatEl.addEventListener('click', () => stopPlayback(true));

    const useUntilEl = $('origUseUntil');
    if (useUntilEl) {
      const onUseUntilEdit = () => {
        state.restoreData = null;
        const info = refreshOriginalLengthUi(!state.origStopEdited);
        if (state.analysis && !info.error && !state.chartEditedByHand) {
          suggestChartFromCurrent();
        } else {
          updateOriginalSongUi();
        }
        touchSavedWork();
      };
      useUntilEl.addEventListener('input', onUseUntilEdit);
      useUntilEl.addEventListener('change', onUseUntilEdit);
    }

    const origStopEl = $('origStopSeconds');
    if (origStopEl) {
      const onOrigStopEdit = () => {
        state.restoreData = null;
        state.origStopEdited = true;
        updateOriginalSongUi();
        touchSavedWork();
      };
      origStopEl.addEventListener('input', onOrigStopEdit);
      origStopEl.addEventListener('change', onOrigStopEdit);
    }

    const addSecEl = $('addSectionBtn');
    if (addSecEl) {
      addSecEl.addEventListener('click', () => {
        if (!state.analysis) return;
        state.restoreData = null;
        state.sections.push({ beats: 16, type: 3 });
        state.chartEditedByHand = true;
        showHandEditNotice('');
        renderSectionsList();
        updateOriginalSongUi();
        touchSavedWork();
      });
    }

    const suggestAgainEl = $('suggestAgainBtn');
    if (suggestAgainEl) {
      suggestAgainEl.addEventListener('click', () => {
        if (!state.analysis) return;
        state.restoreData = null;
        suggestChartFromCurrent();
        touchSavedWork();
      });
    }

    const sendBtn = $('sendToBuilderBtn');
    if (sendBtn) sendBtn.addEventListener('click', () => onSendToBuilder(false));
    const testSongEl = $('testSongBtn');
    if (testSongEl) testSongEl.addEventListener('click', () => onSendToBuilder(true));

    if (root.SavedWorkBar && typeof root.SavedWorkBar.attach === 'function') {
      state.savedBar = root.SavedWorkBar.attach({
        container: $('savedWorkBar'),
        page: SAVED_WORK_PAGE
      });
    }

    if (root.GameFile && typeof root.GameFile.follow === 'function') {
      state.unfollowDisc = root.GameFile.follow({
        current: () => state.discId,
        apply: rec => applySharedDisc(rec)
      });
    }
    if (root.GameFilesBar && typeof root.GameFilesBar.attach === 'function') {
      state.gamesBar = root.GameFilesBar.attach({
        input: discFileEl,
        container: $('gameFilesBar'),
        load: files => openDiscFiles(files),
        accepts: ['bag2us', 'bag2ce'],
        onStatus: msg => setStatusBox('discStatus', 'warn', msg)
      });
    }
    (async () => {
      if (root.GameFile && typeof root.GameFile.load === 'function') {
        try {
          const rec = await root.GameFile.load();
          if (state.discId || state.discSeq !== 0) return;
          if (rec && rec.bytes) {
            await applySharedDisc(rec);
            return;
          }
        } catch (_) {}
        if (state.discId || state.discSeq !== 0) return;
      }
      if (state.gamesBar) {
        try { await state.gamesBar.autoOpen(); } catch (_) {}
      }
    })();

    clearWorkspace();
    if (state.savedBar) {
      state.savedBar.open({
        fileKey: SAVED_WORK_KEY,
        name: 'your song',
        snapshot: snapshotSavedWork,
        hasWork: hasWorkToSave,
        apply: applySavedWork,
        onStartOver
      });
    }
  }

  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('DOMContentLoaded', init);
  }

  return { init, openFile, openChartFile, openDiscFiles, onConvert, onPlayOriginal, onPlayConverted, onPlayBeatCheck, stopPlayback, onDownloadZip, onDownloadComplete, onSendToBuilder };
});
