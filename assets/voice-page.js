/* Voices tab UI for BAG2_Move_Viewer.html (Character Editor). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.VoicePage = api;
    if (root.MoveViewerHost && root.document && root.document.getElementById('voiceList')) {
      api.init(root.MoveViewerHost);
    }
  }
})(globalThis, function (root) {
  'use strict';

  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_SECONDS = 30;
  const SPU_RATE = 44100;

  const $ = id => (root.document ? root.document.getElementById(id) : null);

  function getVoiceBank() {
    if (root.VoiceBank) return root.VoiceBank;
    if (typeof require === 'function') {
      try { return require('./voice-bank.js'); } catch (_) {}
    }
    return null;
  }

  function getModelEncode() {
    if (root.ModelEncode) return root.ModelEncode;
    if (typeof require === 'function') {
      try { return require('./model-encode.js'); } catch (_) {}
    }
    return null;
  }

  function getReadOnlyReason() {
    const da = root.DiscAccess;
    if (!da || typeof da.isReadOnly !== 'function' || !da.isReadOnly()) return '';
    return da.current && da.current.reason ? String(da.current.reason) : 'This disc cannot be changed.';
  }

  const state = {
    host: null,
    visible: false,
    stale: true,
    archiveSeq: 0,
    voiceCache: new Map(),
    editsByDancer: new Map(),
    currentDancer: null,
    currentInfo: null,
    sending: false,
    wired: false,
    audioCtx: null,
    playing: null,
  };

  function editsFor(dancerId) {
    const k = String(dancerId);
    let m = state.editsByDancer.get(k);
    if (!m) {
      m = new Map();
      state.editsByDancer.set(k, m);
    }
    return m;
  }

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) el.children[el.children.length - 1].remove();
    el.textContent = '';
  }

  function renderReport(report) {
    const box = $('voiceReport');
    if (!box) return;
    clearEl(box);
    if (!report) {
      box.dataset.kind = '';
      return;
    }
    const items = Array.isArray(report.items) ? report.items : [];
    const hasWarn = items.some(it => it.level === 'warning');
    box.dataset.kind = report.ok ? (hasWarn ? 'warn' : 'ok') : 'error';

    if (report.title) {
      const titleP = root.document.createElement('p');
      const strong = root.document.createElement('strong');
      strong.appendChild(root.document.createTextNode(String(report.title)));
      titleP.appendChild(strong);
      box.appendChild(titleP);
    }

    if (items.length) {
      const ul = root.document.createElement('ul');
      ul.className = 'costume-report-list';
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const li = root.document.createElement('li');
        const level = item.level || 'info';
        li.className = 'costume-item-' + level;
        li.dataset.level = level;
        const main = root.document.createElement('span');
        main.appendChild(root.document.createTextNode(String(item.text || '')));
        li.appendChild(main);
        if (item.hint) {
          const hint = root.document.createElement('small');
          hint.className = 'costume-hint';
          hint.appendChild(root.document.createTextNode(String(item.hint)));
          li.appendChild(hint);
        }
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
  }

  function stopPlayback() {
    if (state.playing) {
      try { state.playing.stop(); } catch (_) {}
      try { state.playing.disconnect(); } catch (_) {}
      state.playing = null;
    }
  }

  function playPcm(pcm, rate) {
    stopPlayback();
    if (!pcm || !pcm.length) return;
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.audioCtx) state.audioCtx = new AudioCtx();
    const ctx = state.audioCtx;
    if (typeof ctx.resume === 'function') {
      try { ctx.resume(); } catch (_) {}
    }
    const buf = ctx.createBuffer(1, pcm.length, SPU_RATE);
    if (typeof buf.copyToChannel === 'function') {
      buf.copyToChannel(pcm, 0);
    } else if (typeof buf.getChannelData === 'function') {
      buf.getChannelData(0).set(pcm);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (src.playbackRate) src.playbackRate.value = rate / SPU_RATE;
    src.connect(ctx.destination);
    src.onended = () => {
      if (state.playing === src) state.playing = null;
      try { src.disconnect(); } catch (_) {}
    };
    state.playing = src;
    src.start(0);
  }

  function hasSedtMagic(u8) {
    return u8 && u8.length >= 20 &&
      u8[0] === 0x53 && u8[1] === 0x45 && u8[2] === 0x44 && u8[3] === 0x54;
  }

  function locatePartBank(bin, ch, part, costumeLabel, VB, ME) {
    if (!bin || !ch || !Array.isArray(ch.costumes) || !ch.costumes.length) return null;
    let cos = ch.costumes[0];
    if (costumeLabel) {
      const found = ch.costumes.find(c => c && c.label === costumeLabel);
      if (found) cos = found;
    }
    const sides = cos && Array.isArray(cos.sides) ? cos.sides : [];
    const wantSide = part === 'nameP2' ? 'P2' : 'P1';
    const side = sides.find(s => s && s.side === wantSide) || (part === 'main' ? sides[0] : null);
    if (!side || !Number.isInteger(side.overlay_row)) return null;
    let kids;
    try {
      kids = ME.kids(ME.entry(bin, side.overlay_row));
    } catch (_) {
      return null;
    }
    for (let m = 0; m < kids.length; m++) {
      if (!hasSedtMagic(kids[m])) continue;
      let items;
      try { items = VB.list(kids[m]); } catch (_) { continue; }
      let isMain = false;
      let isName = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = 0; j < items[i].ids.length; j++) {
          const id = items[i].ids[j];
          const hi = id >> 8;
          if (hi >= 0x10 && hi <= 0x2f) isMain = true;
          if (id >= 0x3000 && id <= 0x31ff) isName = true;
        }
      }
      if ((part === 'main' && isMain) || (part !== 'main' && isName)) {
        return { row: side.overlay_row, member: m, bytes: kids[m] };
      }
    }
    return null;
  }

  function updateApplyDisabled() {
    const applyEl = $('voiceApply');
    if (!applyEl) return;
    const bin = state.host ? state.host.archive : null;
    const ch = state.currentDancer;
    const info = state.currentInfo;
    const edits = ch ? state.editsByDancer.get(String(ch.id)) : null;
    const hasEdits = Boolean(edits && edits.size > 0);
    applyEl.disabled = !bin || !ch || !info || Boolean(getReadOnlyReason()) || !hasEdits || state.sending;
  }

  async function decodeAudioFile(file) {
    if (typeof file.size === 'number' && file.size > MAX_FILE_BYTES) {
      throw new Error('File is larger than 20 MB. Choose a shorter recording.');
    }
    const OfflineCtx = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!OfflineCtx) throw new Error('Audio decoding is not available in this browser.');
    const buf = await file.arrayBuffer();
    if (buf.byteLength > MAX_FILE_BYTES) {
      throw new Error('File is larger than 20 MB. Choose a shorter recording.');
    }
    const ctx = new OfflineCtx(1, 1, SPU_RATE);
    const decoded = await ctx.decodeAudioData(buf);
    const rate = decoded.sampleRate || SPU_RATE;
    const duration = typeof decoded.duration === 'number'
      ? decoded.duration
      : (decoded.length / rate);
    if (duration > MAX_SECONDS) {
      throw new Error('Recording is longer than 30 s. Choose a shorter recording.');
    }
    const chCount = Math.max(1, decoded.numberOfChannels || 1);
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let c = 0; c < chCount; c++) {
      const ch = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += ch[i];
    }
    if (chCount > 1) {
      const inv = 1 / chCount;
      for (let i = 0; i < len; i++) mono[i] *= inv;
    }
    return { pcm: mono, rate, seconds: duration };
  }

  function renderLineRow(line, partBanks, ch, readOnly, VB) {
    const doc = root.document;
    const rowEl = doc.createElement('div');
    rowEl.className = 'voice-line';
    rowEl.dataset.key = line.key;

    const labelSpan = doc.createElement('span');
    labelSpan.className = 'voice-label';
    labelSpan.appendChild(doc.createTextNode(line.label));
    rowEl.appendChild(labelSpan);

    const lenSpan = doc.createElement('span');
    lenSpan.className = 'voice-length';
    lenSpan.appendChild(doc.createTextNode(line.seconds.toFixed(2) + ' s'));
    rowEl.appendChild(lenSpan);

    const pb = partBanks[line.part];
    const playBtn = doc.createElement('button');
    playBtn.type = 'button';
    playBtn.dataset.role = 'voice-play';
    playBtn.appendChild(doc.createTextNode('Play'));
    playBtn.addEventListener('click', () => {
      try {
        if (!pb) return;
        const dec = VB.decode(pb.bytes, line.bank, line.sample);
        playPcm(dec.pcm, dec.rate);
      } catch (err) {
        renderReport({
          ok: false,
          title: 'Could not play sound',
          items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
        });
      }
    });
    rowEl.appendChild(playBtn);

    if (line.loops) {
      const msg = doc.createElement('span');
      msg.className = 'voice-loops';
      msg.appendChild(doc.createTextNode('This sound loops and cannot be replaced.'));
      rowEl.appendChild(msg);
      return rowEl;
    }

    const dancerEdits = state.editsByDancer.get(String(ch.id));
    const edit = dancerEdits ? dancerEdits.get(line.key) : null;

    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*,.wav,.mp3,.ogg,.m4a,.flac';
    input.setAttribute('aria-label', 'New recording: ' + line.label);
    input.dataset.role = 'voice-file';
    input.disabled = Boolean(readOnly);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      const archiveSeq = state.archiveSeq;
      const targetDancerId = String(ch.id);
      try {
        const dec = await decodeAudioFile(file);
        if (archiveSeq !== state.archiveSeq) return;
        editsFor(targetDancerId).set(line.key, {
          key: line.key,
          label: line.label,
          pcm: dec.pcm,
          rate: dec.rate,
          seconds: dec.seconds,
          fileName: file.name || 'recording',
          preview: null,
        });
        if (state.visible && state.currentDancer && String(state.currentDancer.id) === targetDancerId) {
          const ro = getReadOnlyReason();
          renderReport(ro ? {
            ok: false,
            title: 'This disc cannot be changed',
            items: [{ level: 'error', text: ro, hint: '' }],
          } : null);
          renderVoiceList();
        }
      } catch (err) {
        if (archiveSeq !== state.archiveSeq) return;
        if (state.visible && state.currentDancer && String(state.currentDancer.id) === targetDancerId) {
          renderReport({
            ok: false,
            title: 'Could not read audio file',
            items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
          });
        }
      }
    });
    rowEl.appendChild(input);

    if (edit) {
      const infoSpan = doc.createElement('span');
      infoSpan.className = 'voice-chosen';
      infoSpan.appendChild(doc.createTextNode(
        edit.fileName + ' (' + edit.seconds.toFixed(2) + ' s)'
      ));
      rowEl.appendChild(infoSpan);

      const playNewBtn = doc.createElement('button');
      playNewBtn.type = 'button';
      playNewBtn.dataset.role = 'voice-play-new';
      playNewBtn.appendChild(doc.createTextNode('Play new'));
      playNewBtn.addEventListener('click', () => {
        try {
          if (!pb) return;
          if (!edit.preview) {
            const rep = VB.replace(
              pb.bytes,
              [{ bank: line.bank, sample: line.sample, pcm: edit.pcm, rate: edit.rate }],
              { original: pb.bytes }
            );
            edit.preview = VB.decode(rep.bytes, line.bank, line.sample);
          }
          playPcm(edit.preview.pcm, edit.preview.rate);
        } catch (err) {
          renderReport({
            ok: false,
            title: 'Could not preview recording',
            items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
          });
        }
      });
      rowEl.appendChild(playNewBtn);

      const undoBtn = doc.createElement('button');
      undoBtn.type = 'button';
      undoBtn.dataset.role = 'voice-undo';
      undoBtn.appendChild(doc.createTextNode('Undo'));
      undoBtn.addEventListener('click', () => {
        input.value = '';
        const edMap = state.editsByDancer.get(String(ch.id));
        if (edMap) edMap.delete(line.key);
        renderVoiceList();
      });
      rowEl.appendChild(undoBtn);
    }

    return rowEl;
  }

  function renderVoiceList() {
    const listEl = $('voiceList');
    if (!listEl) return;
    clearEl(listEl);

    const VB = getVoiceBank();
    const ME = getModelEncode();
    const bin = state.host ? state.host.archive : null;
    const info = state.currentInfo;
    const ch = state.currentDancer;
    if (!bin || !info || !ch || !VB || !ME) {
      updateApplyDisabled();
      return;
    }

    const readOnly = getReadOnlyReason();
    const differs = Array.isArray(info.differs) ? info.differs : [];
    if (differs.length) {
      const differsEl = root.document.createElement('p');
      differsEl.className = 'voice-differs';
      differsEl.appendChild(root.document.createTextNode(
        'These costumes have sounds of their own and are not changed: ' + differs.join(', ') + '.'
      ));
      listEl.appendChild(differsEl);
    }

    const cosEl = $('voiceCostume');
    const costumeLabel = cosEl ? cosEl.value : '';
    const partBanks = {
      main: locatePartBank(bin, ch, 'main', costumeLabel, VB, ME),
      nameP1: locatePartBank(bin, ch, 'nameP1', costumeLabel, VB, ME),
      nameP2: locatePartBank(bin, ch, 'nameP2', costumeLabel, VB, ME),
    };

    const voiceLines = [];
    const otherLines = [];
    for (let i = 0; i < info.lines.length; i++) {
      if (info.lines[i].kind === 'voice') voiceLines.push(info.lines[i]);
      else otherLines.push(info.lines[i]);
    }

    for (let i = 0; i < voiceLines.length; i++) {
      listEl.appendChild(renderLineRow(voiceLines[i], partBanks, ch, readOnly, VB));
    }

    if (otherLines.length) {
      const details = root.document.createElement('details');
      const summary = root.document.createElement('summary');
      summary.appendChild(root.document.createTextNode('Other sounds of this dancer'));
      details.appendChild(summary);
      for (let i = 0; i < otherLines.length; i++) {
        details.appendChild(renderLineRow(otherLines[i], partBanks, ch, readOnly, VB));
      }
      listEl.appendChild(details);
    }

    updateApplyDisabled();
  }

  function showInactive(message) {
    state.currentDancer = null;
    state.currentInfo = null;
    const noteEl = $('voiceNote');
    const bodyEl = $('voiceBody');
    const cosEl = $('voiceCostume');
    const listEl = $('voiceList');
    if (noteEl) noteEl.textContent = message;
    if (bodyEl) bodyEl.hidden = true;
    if (cosEl) {
      clearEl(cosEl);
      cosEl.value = '';
      cosEl.disabled = true;
    }
    if (listEl) clearEl(listEl);
    renderReport(null);
    updateApplyDisabled();
  }

  function render() {
    state.stale = false;
    const host = state.host;
    const bin = host ? host.archive : null;
    if (!bin) {
      showInactive('Open your game disc (.bin) to hear and replace the voices.');
      return;
    }
    if (host.game !== 'bag2') {
      showInactive('Voices can be replaced for the dancers of Bust a Groove 2. Pick that game in panel 02.');
      return;
    }
    const ch = host.dancer;
    if (!ch) {
      showInactive('Pick a dancer in panel 02.');
      return;
    }

    const dancerId = String(ch.id);
    const dancerName = String(ch.name || ch.id);
    let cached = state.voiceCache.get(dancerId);
    if (!cached) {
      const VB = getVoiceBank();
      try {
        if (!VB) throw new Error('VoiceBank module is required.');
        const info = VB.voicesOf(bin, ch);
        cached = { info };
      } catch (err) {
        cached = { error: err };
      }
      state.voiceCache.set(dancerId, cached);
    }

    if (cached.error || !cached.info) {
      showInactive('No voices were found for ' + dancerName + '.');
      return;
    }

    const info = cached.info;
    state.currentDancer = ch;
    state.currentInfo = info;

    const noteEl = $('voiceNote');
    const bodyEl = $('voiceBody');
    const cosEl = $('voiceCostume');
    if (noteEl) {
      noteEl.textContent = dancerName +
        ': play a voice, choose your own recording for it, then send it to the ROM Builder.';
    }
    if (bodyEl) bodyEl.hidden = false;

    const differsSet = new Set(Array.isArray(info.differs) ? info.differs : []);
    if (cosEl) {
      clearEl(cosEl);
      const allOpt = root.document.createElement('option');
      allOpt.value = '';
      allOpt.appendChild(root.document.createTextNode('All costumes'));
      cosEl.appendChild(allOpt);
      for (let i = 0; i < info.costumes.length; i++) {
        const label = info.costumes[i].label;
        if (differsSet.has(label)) continue;
        const opt = root.document.createElement('option');
        opt.value = label;
        opt.appendChild(root.document.createTextNode(label));
        cosEl.appendChild(opt);
      }
      cosEl.value = '';
      cosEl.disabled = false;
    }

    const readOnly = getReadOnlyReason();
    renderReport(readOnly ? {
      ok: false,
      title: 'This disc cannot be changed',
      items: [{ level: 'error', text: readOnly, hint: '' }],
    } : null);

    renderVoiceList();
  }

  function handleArchive() {
    state.archiveSeq++;
    stopPlayback();
    state.voiceCache.clear();
    state.editsByDancer.clear();
    state.stale = true;
    if (state.visible) render();
  }

  function handleDancer() {
    stopPlayback();
    state.stale = true;
    if (state.visible) render();
  }

  function handleTab(ev) {
    const shown = Boolean(ev && ev.detail === 'tabVoices');
    if (!shown) {
      state.visible = false;
      stopPlayback();
      return;
    }
    state.visible = true;
    if (state.stale) render();
  }

  async function onApply() {
    if (state.sending) return;
    const readOnly = getReadOnlyReason();
    if (readOnly) {
      renderReport({
        ok: false,
        title: 'This disc cannot be changed',
        items: [{ level: 'error', text: readOnly, hint: '' }],
      });
      return;
    }
    const VB = getVoiceBank();
    const bin = state.host ? state.host.archive : null;
    const ch = state.currentDancer;
    const info = state.currentInfo;
    if (!bin || !ch || !info || !VB) return;

    const dancerId = String(ch.id);
    const dancerName = String(ch.name || ch.id);
    const dancerEdits = state.editsByDancer.get(dancerId);
    if (!dancerEdits || !dancerEdits.size) return;

    const archiveSeq = state.archiveSeq;
    const cosEl = $('voiceCostume');
    const costume = cosEl && cosEl.value ? cosEl.value : null;

    const labelByKey = new Map();
    for (let i = 0; i < info.lines.length; i++) {
      labelByKey.set(info.lines[i].key, info.lines[i].label);
    }

    const checkEdits = [];
    const queueEdits = [];
    const fileNames = [];
    for (const ed of dancerEdits.values()) {
      const label = labelByKey.get(ed.key) || ed.label || ed.key;
      checkEdits.push({ key: ed.key, pcm: ed.pcm, rate: ed.rate });
      queueEdits.push({ key: ed.key, label, pcm: ed.pcm, rate: ed.rate });
      if (ed.fileName) fileNames.push(ed.fileName);
    }

    let result;
    try {
      result = VB.changesFor(bin, ch, checkEdits, { costume });
    } catch (err) {
      if (archiveSeq !== state.archiveSeq) return;
      renderReport({
        ok: false,
        title: 'Could not prepare voice changes',
        items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
      });
      return;
    }

    const n = queueEdits.length;
    const itemLabel = dancerName + ': ' + n + (n === 1 ? ' voice' : ' voices') +
      (costume ? ', ' + costume : '');
    const queueItem = {
      tool: 'Character Editor',
      kind: 'voices',
      label: itemLabel,
      data: {
        dancer: ch.id,
        dancerName,
        costume,
        file: fileNames.join(', '),
        edits: queueEdits,
      },
    };

    const BQ = root.BuildQueue;
    state.sending = true;
    updateApplyDisabled();
    try {
      if (!BQ || typeof BQ.add !== 'function') {
        throw new Error('ROM Builder queue is not available.');
      }
      await BQ.add(queueItem);
    } catch (err) {
      state.sending = false;
      updateApplyDisabled();
      if (archiveSeq === state.archiveSeq && state.visible &&
          state.currentDancer && String(state.currentDancer.id) === dancerId) {
        renderReport({
          ok: false,
          title: 'Could not send to the ROM Builder',
          items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
        });
      }
      return;
    }

    state.sending = false;
    if (archiveSeq !== state.archiveSeq) {
      updateApplyDisabled();
      return;
    }

    state.editsByDancer.delete(dancerId);

    let lowRate = false;
    const items = result.lines.map(r => {
      if (r.rate < 11000) lowRate = true;
      const name = labelByKey.get(r.key) || r.key;
      return {
        level: r.rate < 11000 ? 'warning' : 'info',
        text: name + ': ' + r.seconds.toFixed(2) + ' s at ' + (r.rate / 1000).toFixed(1) + ' kHz',
        hint: '',
      };
    });
    if (lowRate && items.length) {
      items[items.length - 1].hint =
        'Shorter recordings sound better: all new recordings share the space of the old ones.';
    }
    items.push({
      level: 'info',
      text: 'Open the ROM Builder and add it to your changes. If you recorded more voices for this dancer later, send them too: they are added together.',
      hint: '',
    });

    if (state.visible && state.currentDancer && String(state.currentDancer.id) === dancerId) {
      renderVoiceList();
      renderReport({
        ok: true,
        title: 'Sent to the ROM Builder: ' + itemLabel,
        items,
      });
    } else {
      updateApplyDisabled();
    }
  }

  function init(host) {
    if (state.host === host && state.wired) return;
    stopPlayback();
    state.host = host || null;
    state.visible = false;
    state.stale = true;
    state.archiveSeq++;
    state.voiceCache.clear();
    state.editsByDancer.clear();
    state.currentDancer = null;
    state.currentInfo = null;
    state.sending = false;

    if (state.host && typeof state.host.on === 'function') {
      state.host.on('archive', handleArchive);
      state.host.on('dancer', handleDancer);
    }

    if (!state.wired) {
      state.wired = true;
      const cosEl = $('voiceCostume');
      const applyEl = $('voiceApply');
      if (cosEl) {
        cosEl.addEventListener('change', () => renderVoiceList());
      }
      if (applyEl) {
        applyEl.addEventListener('click', onApply);
      }
      if (root.document && typeof root.document.addEventListener === 'function') {
        root.document.addEventListener('moveviewer:tab', handleTab);
      }
      if (typeof root.addEventListener === 'function') {
        root.addEventListener('pagetab:hide', stopPlayback);
      }
    }
  }

  return { init };
});
