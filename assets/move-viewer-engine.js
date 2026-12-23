/* The Play tab is a MoveViewerHost add-on. The viewer owns the archive,
   dancer, editable banks and 3D transport; the practice session owns time. */
Promise.all([
  import('./bag2-engine.js'), import('./bag2-engine-hud.js'), import('./bag2-engine-audio.js')
]).then(() => {
  const host = window.MoveViewerHost;
  const tabs = document.querySelector('.panel-tabs');
  const view = document.querySelector('.view-wrap');
  if (host && tabs && view) mount(host, tabs, view);
});

function mount(host, tabs, view) {
  const { Session, JAMMER, DODGE, L1, R1 } = window.BAG2Engine;
  const { CommandHud } = window.BAG2EngineHud;
  const { PracticeAudio, decodeSedt } = window.BAG2EngineAudio;
  const keyButtons = {
    KeyW: 'up', KeyA: 'left', KeyS: 'down', KeyD: 'right',
    KeyI: 'triangle', KeyJ: 'square', KeyK: 'cross', KeyL: 'circle',
    KeyQ: L1, KeyE: R1
  };

  const tab = document.createElement('button');
  tab.type = 'button';
  tab.id = 'tabPlayToggle';
  tab.dataset.tab = 'tabPlay';
  tab.textContent = 'Play';
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'tabPlay');
  tab.setAttribute('aria-selected', 'false');
  tabs.append(tab);
  const panel = document.createElement('div');
  panel.id = 'tabPlay';
  panel.className = 'tab-pane practice-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.innerHTML = `
    <p class="practice-intro" id="practiceDancer">Loading BAG2 practice data…</p>
    <div class="practice-fields">
      <label>Practice <select id="practiceType">
        <option value="level">Level run</option><option value="solo">Solo turn</option><option value="one">One move</option>
      </select></label>
      <label>Command mode <select id="practiceMode">
        <option value="normal">Normal</option><option value="easy">Easy</option><option value="mix">Mix</option>
      </select></label>
      <label id="practiceLevelField">Starting level <select id="practiceLevel">
        <option value="0">Level 0</option><option value="1">Level 1</option><option value="2">Level 2</option>
        <option value="3">Level 3</option><option value="4">Level 4</option>
      </select></label>
      <label id="practiceLengthField" title="Number of scoring beats used to scale the level thresholds. Practice keeps looping.">
        Song length (beats) <input id="practiceLength" type="number" min="4" max="32767" value="256">
      </label>
      <label id="practiceSoloTypeField" hidden>Special length <select id="practiceSoloType">
        <option value="singles">Single · 1 bar</option><option value="pairs">Pair · 2 bars</option>
        <option value="chains">Chain · 4 bars</option>
      </select></label>
      <label id="practiceSoloIdField" hidden>Special <select id="practiceSoloId"></select></label>
      <label id="practiceOneField" hidden>Repeat command <select id="practiceOne"></select></label>
      <label>Tempo (BPM) <input id="practiceBpm" type="number" min="40" max="240" step="1" value="${host.bpm}"></label>
      <label>Timing display <select id="practiceTiming">
        <option value="off">OFF</option><option value="partial" selected>PARTIAL</option><option value="full">FULL</option>
      </select></label>
      <label>Metronome <select id="practiceClick"><option value="">Synthesised</option></select></label>
    </div>
    <div class="practice-audio">
      <label>Volume <input id="practiceVolume" type="range" min="0" max="100" value="50"></label>
      <label class="check"><input id="practiceMute" type="checkbox"> Mute</label>
    </div>
    <div class="actions"><button type="button" class="primary" id="practiceStart" disabled>Start practice</button></div>
    <dl class="practice-score">
      <div><dt>Score</dt><dd id="practiceScore">0</dd></div>
      <div><dt>Level</dt><dd id="practiceTier">0</dd></div>
      <div><dt>Streak</dt><dd id="practiceStreak">0</dd></div>
      <div><dt>Just</dt><dd id="practiceJust">0</dd></div>
    </dl>
    <p class="practice-result" id="practiceResult" role="status">Enter the last button on beat 4.</p>
    <p class="practice-note" id="practiceNote" hidden></p>
    <p class="practice-note" id="practiceAudioNote" hidden></p>
    <p class="practice-keys"><kbd>W</kbd> ↑ <kbd>A</kbd> ← <kbd>S</kbd> ↓ <kbd>D</kbd> →
      <kbd>I</kbd> Triangle <kbd>J</kbd> Square <kbd>K</kbd> Cross <kbd>L</kbd> Circle<br>
      <kbd>Q</kbd> L1 <kbd>E</kbd> R1. Focus the command strip to play.</p>`;
  tabs.parentElement.append(panel);

  const strip = document.createElement('div');
  strip.className = 'practice-strip';
  strip.hidden = true;
  strip.tabIndex = 0;
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Practice command strip and keyboard input');
  strip.innerHTML = `
    <canvas width="256" height="68" aria-label="BAG2 command bar"></canvas>
    <div class="practice-strip-caption"><span id="practiceCommand"></span><span id="practiceBeat"></span></div>`;
  view.after(strip);
  const canvas = strip.querySelector('canvas');
  // The player-one row, labels and the largest popup all fit in the first 256 native pixels.
  canvas.style.setProperty('--hud-width', `${canvas.width}px`);
  const byId = id => document.getElementById(`practice${id}`);
  const fields = ['Type', 'Mode', 'Level', 'Length', 'SoloType', 'SoloId', 'One', 'Bpm', 'Timing', 'Click', 'Volume', 'Mute'];
  const control = Object.fromEntries(fields.map(key => [key, byId(key)]));
  const start = byId('Start');
  // The Commands script registers this API before the Play module mounts.
  const workbench = window.MoveWorkbench;
  let data, hud, audio, session, epoch, motionBank, animation, actor;
  let running = false, raf = 0, nextClick = 0, loadVersion = 0;
  let loadError = '';
  let chosenBpm = host.bpm, chosenMode = 'normal', oneChoice = null;
  let missing = new Set();
  const motions = new Map();

  function ready() {
    return !!(data && hud && host.game === 'bag2' && host.actor?.slotMap && data.commands[host.dancer?.id]);
  }

  function selectedInWorkbench() {
    const pick = workbench?.selected;
    if (host.game === 'bag2' && pick?.charId != null && Number(pick.charId) === host.dancer?.id &&
        data?.commands[pick.charId]?.modes[pick.mode]?.[pick.id]) {
      return { mode: pick.mode, id: Number(pick.id) };
    }
    return null;
  }

  function inputsFor(charId, mode, id) {
    return workbench?.getInputs?.(charId, mode, id) ?? data.commands[charId].modes[mode][id];
  }

  function settings() {
    const practice = control.Type.value;
    const pick = practice === 'one' && control.One.value === 'workbench' ? selectedInWorkbench() : null;
    const practiceId = practice === 'solo' ? Number(control.SoloId.value)
      : practice === 'one' ? (pick?.id ?? Number(control.One.value)) : 1;
    return {
      charId: host.dancer.id, practice, practiceId, mode: pick?.mode ?? chosenMode, bpm: chosenBpm, inputsFor,
      level: practice === 'level' ? Number(control.Level.value) : 0,
      timingFeedback: control.Timing.value !== 'off',
      scoringBeats: Math.max(4, Math.min(32767, Math.round(Number(control.Length.value) || 256)))
    };
  }

  function syncFields() {
    const type = control.Type.value;
    for (const [key, show] of Object.entries({
      Level: type === 'level', Length: type === 'level', SoloType: type === 'solo',
      SoloId: type === 'solo', One: type === 'one'
    })) byId(`${key}Field`).hidden = !show;
    for (const input of Object.values(control)) input.disabled = !ready();
    control.Bpm.disabled = false;
    start.disabled = !ready();
    if (!data) return;
    const pick = selectedInWorkbench();
    control.One.options[0].disabled = !pick;
    control.One.options[0].hidden = !pick;
    control.One.value = oneChoice != null && (oneChoice !== 'workbench' || pick) ? oneChoice : pick ? 'workbench' : '1';
    const follows = type === 'one' && control.One.value === 'workbench';
    control.Mode.disabled = !ready() || follows;
    control.Mode.value = follows ? pick.mode : chosenMode;
  }

  function syncDancer(stopViewer = false) {
    stopRun(stopViewer);
    missing = new Set();
    syncFields();
    byId('Dancer').textContent = loadError || (!data || !host.dancer ? 'Loading BAG2 practice data…'
      : ready() ? `${host.dancer.name} · Command practice`
        : 'Practice needs an animated dancer from the original Bust a Groove 2 roster.');
    resetSession();
  }

  function setSoloOptions() {
    control.SoloId.replaceChildren();
    for (const [index, id] of data.special_groups[control.SoloType.value].entries()) {
      control.SoloId.add(new Option(`Special ${index + 1} · Command ${id}`, id));
    }
  }

  async function loadAssets() {
    const version = ++loadVersion;
    stopRun();
    audio?.close();
    data = hud = audio = null;
    loadError = '';
    message('AudioNote', '');
    syncDancer();
    try {
      if (!host.engineUrl) throw new Error('This dataset has no practice command table.');
      const response = await fetch(host.engineUrl);
      if (!response.ok) throw new Error(`Could not read the command table (HTTP ${response.status}).`);
      const tables = await response.json();
      if (version !== loadVersion) return;
      if (tables.schema !== 'bag2ce-move-engine/v1') throw new Error('Unsupported practice command table.');
      hud = new CommandHud(canvas, tables, host.rowChildren(tables.hud.sheet.row));
      data = tables;
      const commands = Object.keys(data.commands[0].modes.normal);
      control.One.replaceChildren(new Option('Workbench selection', 'workbench'));
      for (const id of commands) control.One.add(new Option(`Command ${id}`, id));
      setSoloOptions();
      const sounds = new Map();
      try {
        for (const bank of [data.sounds.system, data.sounds.announcer]) {
          for (const pair of decodeSedt(host.rowChildren(bank.row)[bank.member])) sounds.set(...pair);
        }
      } catch (error) {
        message('AudioNote', `Game sounds unavailable: ${error.message}`);
      }
      audio = new PracticeAudio(sounds);
      const prior = control.Click.value;
      control.Click.replaceChildren(new Option('Synthesised', ''));
      for (const id of sounds.keys()) {
        if (id <= 0x19) control.Click.add(new Option(`System SFX 0x${id.toString(16).padStart(2, '0').toUpperCase()}`, id));
      }
      if ([...control.Click.options].some(option => option.value === prior)) control.Click.value = prior;
    } catch (error) {
      if (version !== loadVersion) return;
      data = hud = audio = null;
      loadError = `Practice unavailable: ${error.message}`;
    }
    syncDancer();
  }

  function message(key, text) {
    const element = byId(key);
    element.textContent = text;
    element.hidden = !text;
  }

  function resetSession() {
    session = ready() ? new Session(data, settings()) : null;
    message('Note', '');
    byId('Result').textContent = 'Enter the last button on beat 4.';
    renderScore();
    render();
  }

  function renderScore() {
    byId('Score').textContent = (session?.score ?? 0).toLocaleString('en-US');
    byId('Tier').textContent = session?.tier ?? 0;
    byId('Streak').textContent = session?.streak ?? 0;
    byId('Just').textContent = session?.justCount ?? 0;
  }

  function render(tick = session?.tick) {
    if (panel.hidden) return;
    if (session) {
      hud.draw(session, tick, running, control.Timing.value);
      const command = session.offered ? `Command ${session.offered} · ${session.inputs.join(' / ')}` : 'Dancer busy';
      byId('Command').textContent = command;
      const beat = running && session.beat >= 0 ? `Bar ${Math.floor(session.beat / 4) + 1} · Beat ${session.beat % 4 + 1}` : 'Beat 4 is the target';
      byId('Beat').textContent = `${beat} · ${running ? session.bpm : chosenBpm} BPM${running && session.pendingTempo ? ` → ${chosenBpm} next bar` : ''}`;
    } else {
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      byId('Command').textContent = 'No command available';
      byId('Beat').textContent = '';
    }
  }

  const tickAt = now => (now - epoch) * data.clock_hz / 1000;

  function motionFor(request) {
    if (motions.has(request)) return motions.get(request);
    const move = host.moves.find(entry => entry.request === request)
      || (request === 0 ? host.moves.find(entry => entry.label === 'WAIT') : null);
    const raw = motionBank[move?.slot];
    let motion = null;
    try {
      if (raw && !BAG2Motion.isEmptyMotion(raw)) motion = { clip: host.decodeClip(move.slot, motionBank), label: move.label, slot: move.slot };
    } catch { /* The caller reports an unavailable clip and uses idle. */ }
    motions.set(request, motion);
    return motion;
  }

  function dance({ request, bars, startBeat }) {
    if (animation?.request === request && animation.startBeat === startBeat && animation.bars === bars) return;
    let motion = motionFor(request);
    if (!motion) {
      if (!missing.has(request)) {
        missing.add(request);
        message('Note', `Request ${request} has no playable clip for this costume. Showing idle where available.`);
      }
      if (animation?.idle) return;
      motion = motionFor(0);
      if (!motion) return;
    }
    const idle = request === 0 || missing.has(request);
    if (idle && animation?.idle) return;
    animation = { request, startBeat, bars, idle };
    const { clip, label, slot } = motion;
    const position = now => {
      const elapsed = Math.max(0, session.beatPosition(tickAt(now)) - startBeat);
      const progress = elapsed / (bars * 4);
      return Math.min(clip.frames - 1, clip.frames * (idle ? progress % 1 : progress));
    };
    host.playMotion(clip, {
      label: `Practice · ${label}`, meta: `Slot ${slot} · ${bars} ${bars === 1 ? 'bar' : 'bars'}`,
      request, position, startFrame: position(performance.now())
    });
  }

  function volume() {
    audio?.setVolume(Number(control.Volume.value) / 100, control.Mute.checked);
  }

  function audioTime(tick, now) {
    return audio.context.currentTime + (tick - tickAt(now)) / data.clock_hz;
  }

  function scheduleClicks(now) {
    if (audio?.context?.state !== 'running') return;
    const tick = tickAt(now);
    const horizon = tick + data.clock_hz * 0.095;
    const id = control.Click.value === '' ? null : Number(control.Click.value);
    while (session.beatTick(nextClick) <= horizon) {
      const beatTick = session.beatTick(nextClick);
      if (beatTick >= tick - 1) audio.play(id, audioTime(beatTick, now), true, nextClick % 4 === 0);
      nextClick++;
    }
  }

  function rescheduleClicks() {
    if (!running) return;
    audio?.cancel(true);
    nextClick = Math.max(0, session.beat);
    const now = performance.now();
    while (session.beatTick(nextClick) <= tickAt(now)) nextClick++;
    scheduleClicks(now);
  }

  function report(event) {
    const { result, points } = event;
    const name = result.cmd === JAMMER ? 'Jammer' : result.cmd === DODGE ? 'Dodge' : `Command ${result.cmd}`;
    const offset = `${result.offset > 0 ? '+' : ''}${result.offset}`;
    byId('Result').textContent = result.kind === 'idle' ? 'No final input'
      : result.kind === 'miss' ? `Miss · ${offset} ticks${points ? ' · +1 point' : ''}`
        : `${result.kind === 'just' ? 'Just' : 'Good'} · ${name} · ${offset} ticks${points ? ` · +${points}` : ''}`;
    renderScore();
  }

  function frame(now) {
    raf = 0;
    if (!running) return;
    if (panel.hidden || !ready() || host.actor !== actor) {
      syncDancer(host.actor === actor);
      return;
    }
    const tick = Math.floor(tickAt(now));
    let pose;
    for (const event of session.advance(tick)) {
      if (event.type === 'tempo') host.setBpm(event.bpm);
      if (event.type === 'preview') pose = event.dance;
      if (event.type === 'judge') {
        pose = event.dance;
        report(event);
        if (event.sound != null && audio.context) audio.play(event.sound, audioTime(event.tick, now));
      }
      if (event.type === 'voice' && audio.context) audio.play(event.id, audioTime(event.tick, now));
    }
    if (pose) dance(pose);
    scheduleClicks(performance.now());
    render(tick);
    raf = requestAnimationFrame(frame);
  }

  function startRun(focus = true) {
    resetSession();
    if (!session) return;
    actor = host.actor;
    try {
      motionBank = BAG2Motion.animList(host.editedBank(host.dancer.id, host.costumeIndex, actor.modelRow));
    } catch (error) {
      message('Note', `Could not read the edited motion bank: ${error.message}`);
      return;
    }
    epoch = performance.now() + 105;
    nextClick = 0;
    running = true;
    animation = null;
    motions.clear();
    host.setBpm(chosenBpm);
    host.setExtraActors([]);
    dance(session.dance);
    start.textContent = 'Stop practice';
    if (focus) strip.focus();
    audio.unlock().then(() => {
      volume();
      if (running) scheduleClicks(performance.now());
    }).catch(error => message('AudioNote', `Audio unavailable: ${error.message}`));
    raf = requestAnimationFrame(frame);
  }

  function stopRun(stopViewer = true) {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
    raf = 0;
    if (stopViewer) host.stop();
    audio?.cancel();
    host.setBpm(chosenBpm);
    start.textContent = 'Start practice';
  }

  function changeSettings(focus = true) {
    const restart = running;
    stopRun();
    syncFields();
    if (restart) startRun(focus);
    else resetSession();
  }

  function changeTempo(value) {
    if (!Number.isFinite(value) || value < 40 || value > 240) return;
    chosenBpm = value;
    control.Bpm.value = value;
    if (!running) { host.setBpm(value); return; }
    session.setBpm(value);
    document.getElementById('bpm').value = value;
    rescheduleClicks();
    render();
  }

  function workbenchChanged() {
    const before = session;
    syncFields();
    if (before && ready()) {
      const { practiceId, mode } = settings();
      if (before.practiceId !== practiceId || before.mode !== mode) changeSettings(false);
      else before.refreshInputs();
    }
    render();
  }

  start.addEventListener('click', () => {
    if (running) { stopRun(); render(); }
    else startRun();
  });
  strip.addEventListener('pointerdown', () => strip.focus({ preventScroll: true }));
  for (const key of ['Type', 'Level', 'Length', 'SoloType', 'SoloId', 'One', 'Mode']) {
    control[key].addEventListener('change', () => {
      if (key === 'SoloType') setSoloOptions();
      if (key === 'One') oneChoice = control.One.value;
      if (key === 'Mode') chosenMode = control.Mode.value;
      changeSettings(key !== 'Length');
    });
  }
  control.Bpm.addEventListener('input', () => changeTempo(Number(control.Bpm.value)));
  control.Timing.addEventListener('change', () => {
    session?.setTimingFeedback(control.Timing.value !== 'off');
    render();
  });
  control.Click.addEventListener('change', rescheduleClicks);
  control.Volume.addEventListener('input', volume);
  control.Mute.addEventListener('change', volume);
  document.addEventListener('moveviewer:bpm-request', event => {
    event.preventDefault();
    changeTempo(event.detail);
  });
  host.on('bpm', bpm => {
    if (!running) {
      chosenBpm = bpm;
      control.Bpm.value = bpm;
      render();
    }
  });
  host.on('archive', loadAssets);
  host.on('dancer', () => syncDancer());
  host.on('clip', () => { if (running) syncDancer(false); });
  document.addEventListener('moveviewer:tab', event => {
    strip.hidden = event.detail !== panel.id;
    if (strip.hidden) stopRun();
    else render();
  }, true);
  document.addEventListener('keydown', event => {
    if (!running || panel.hidden || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (!(panel.contains(target) || strip.contains(target) || target === tab) ||
        target.closest('input, select, textarea, [contenteditable], [role="textbox"]')) return;
    const button = keyButtons[event.code], tick = tickAt(event.timeStamp);
    if (!button || tick < 0) return;
    event.preventDefault();
    session.press(Math.ceil(tick), typeof button === 'number' ? button : data.buttons[button]);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopRun(); render(); }
  });
  window.addEventListener('pagehide', () => stopRun());
  workbench?.onChange(workbenchChanged);
  if (host.archive) loadAssets();
  else syncFields();
}
