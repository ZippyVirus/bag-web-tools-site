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
      <label class="practice-wide">Play with <select id="practiceMusic">
        <option value="theme" selected>Options theme</option><option value="click">Metronome</option><option value="song">Song</option>
      </select></label>
      <div class="practice-fields practice-wide" id="practiceSongBox" hidden></div>
      <label id="practiceTypeField">Practice <select id="practiceType">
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
      <label id="practiceBpmField">Tempo (BPM) <input id="practiceBpm" type="number" min="40" max="240" step="1" value="${host.bpm}"></label>
      <label>Timing display <select id="practiceTiming">
        <option value="off">OFF</option><option value="partial" selected>PARTIAL</option><option value="full">FULL</option>
      </select></label>
      <label id="practiceClickField">Metronome <select id="practiceClick"><option value="">Synthesised</option></select></label>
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
    <div class="practice-strip-caption"><span id="practiceCommand"></span><span id="practiceBeat"></span></div>
    <div class="practice-touch" role="group" aria-label="Game buttons">
      <button type="button" data-button="l1">L1</button><button type="button" data-button="r1">R1</button>
      <button type="button" data-button="up" aria-label="Up">↑</button><button type="button" data-button="triangle" aria-label="Triangle">△</button>
      <button type="button" data-button="left" aria-label="Left">←</button><button type="button" data-button="right" aria-label="Right">→</button>
      <button type="button" data-button="square" aria-label="Square">□</button><button type="button" data-button="circle" aria-label="Circle">○</button>
      <button type="button" data-button="down" aria-label="Down">↓</button><button type="button" data-button="cross" aria-label="Cross">✕</button>
    </div>`;
  view.after(strip);
  const canvas = strip.querySelector('canvas');
  // The player-one row, labels and the largest popup all fit in the first 256 native pixels.
  canvas.style.setProperty('--hud-width', `${canvas.width}px`);
  const byId = id => document.getElementById(`practice${id}`);
  const fields = ['Music', 'Type', 'Mode', 'Level', 'Length', 'SoloType', 'SoloId', 'One', 'Bpm', 'Timing', 'Click', 'Volume', 'Mute'];
  const control = Object.fromEntries(fields.map(key => [key, byId(key)]));
  const start = byId('Start');
  const getWorkbench = () => window.MoveWorkbench;
  let data, hud, audio, session, epoch, motionBank, animation, actor;
  let running = false, raf = 0, nextClick = 0, loadVersion = 0;
  let loadError = '';
  let chosenBpm = host.bpm, chosenMode = 'normal', oneChoice = null;
  let missing = new Set(), invalidEditNote = false, pendingSim = null;
  const motions = new Map();
  // Song mode: the player owns the clock, which is the sound itself. One tick is then one game frame.
  const { SongPracticePlayer, BAG2SongPractice, SongPracticePicker } = window;
  let player = null, songRun = false, songBpm = 0, loading = 0, isLoading = false, pose = null;
  const THEME_OFF_MSG = 'The Options theme is off, so this run uses the metronome. Turn the music on in Options to play along.';
  const THEME_WAIT_MS = 8000;
  let themeRun = false, themeAnchor = 0, themeBpm = 0, themeSample = null, releaseMix = null, waitTimer = 0, waitResolve = null;
  const songMode = () => control.Music.value === 'song';
  const themeMode = () => control.Music.value === 'theme';
  const picker = SongPracticePicker.mount(byId('SongBox'), { host, onChange: () => changeSettings(false, false) });

  function ready() {
    return !!(data && hud && host.game === 'bag2' && host.actor?.slotMap && data.commands[host.dancer?.id]);
  }

  function selectedInWorkbench() {
    const pick = getWorkbench()?.selected;
    if (host.game === 'bag2' && pick?.charId != null && Number(pick.charId) === host.dancer?.id &&
        data?.commands[pick.charId]?.modes[pick.mode]?.[pick.id]) {
      return { mode: pick.mode, id: Number(pick.id) };
    }
    return null;
  }

  function inputsFor(charId, mode, id) {
    const original = data.commands[charId].modes[mode][id];
    const edited = getWorkbench()?.getInputs?.(charId, mode, id);
    if (edited) {
      const err = window.BAG2MoveCore?.problem?.(mode, edited);
      if (err) {
        invalidEditNote = true;
        message('Note', `Command ${id} has an invalid edit (${err}). Playing original inputs.`);
        return original;
      }
      if (invalidEditNote) {
        invalidEditNote = false;
        message('Note', '');
      }
      return edited;
    }
    return original;
  }

  function settings() {
    const practice = songMode() ? 'level' : control.Type.value;
    const pick = practice === 'one' && control.One.value === 'workbench' ? selectedInWorkbench() : null;
    const practiceId = practice === 'solo' ? Number(control.SoloId.value)
      : practice === 'one' ? (pick?.id ?? Number(control.One.value)) : 1;
    return {
      charId: host.dancer.id, practice, practiceId, mode: pick?.mode ?? chosenMode, bpm: chosenBpm, inputsFor,
      level: practice === 'level' && !songMode() ? Number(control.Level.value) : 0,
      timingFeedback: control.Timing.value !== 'off',
      scoringBeats: Math.max(4, Math.min(32767, Math.round(Number(control.Length.value) || 256)))
    };
  }

  function syncFields() {
    const type = songMode() ? 'song' : control.Type.value;
    byId('SongBox').hidden = !songMode();
    for (const [key, show] of Object.entries({
      Type: !songMode(), Bpm: !songMode() && !themeMode(), Click: !songMode() && !themeMode(), Level: type === 'level', Length: type === 'level', SoloType: type === 'solo',
      SoloId: type === 'solo', One: type === 'one'
    })) byId(`${key}Field`).hidden = !show;
    for (const input of Object.values(control)) input.disabled = !ready();
    control.Bpm.disabled = control.Music.disabled = false;
    start.disabled = !ready() || (songMode() && !picker.hasSong);
    if (!data) return;
    const pick = selectedInWorkbench();
    if (control.One.options[0]?.value === 'workbench') {
      control.One.options[0].disabled = !pick;
      control.One.options[0].hidden = !pick;
    }
    control.One.value = oneChoice != null && (oneChoice !== 'workbench' || pick) ? oneChoice : pick ? 'workbench' : '1';
    const follows = type === 'one' && control.One.value === 'workbench';
    control.Mode.disabled = !ready() || follows;
    control.Mode.value = follows ? pick.mode : chosenMode;
  }

  function missingReason() {
    if (!data || !Array.isArray(data.missing) || host.game !== 'bag2' || !host.dancer) return null;
    return data.missing.find(entry => Number(entry.id) === Number(host.dancer.id)) || null;
  }

  function syncDancer(stopViewer = false) {
    stopRun(stopViewer);
    missing = new Set();
    syncFields();
    const miss = missingReason();
    byId('Dancer').textContent = loadError || (!data || !host.dancer ? 'Loading BAG2 practice data…'
      : ready() ? `${host.dancer.name} · Command practice`
        : miss ? `Practice is not available for ${host.dancer.name}${miss.reason ? `: ${miss.reason}` : '.'}`
          : 'Practice needs an animated dancer from the original Bust a Groove 2 roster.');
    resetSession();
    maybeStartPendingSim();
  }

  function setSoloOptions() {
    control.SoloId.replaceChildren();
    for (const [index, id] of data.special_groups[control.SoloType.value].entries()) {
      control.SoloId.add(new Option(`Special ${index + 1} · Command ${id}`, id));
    }
  }

  function closeAudio() {
    player?.dispose();
    audio?.close();
    player = audio = null;
  }

  async function loadAssets() {
    const version = ++loadVersion;
    stopRun();
    closeAudio();
    data = hud = null;
    loadError = '';
    message('AudioNote', '');
    syncDancer();
    try {
      let tables;
      if (host.engineUrl) {
        const response = await fetch(host.engineUrl);
        if (!response.ok) throw new Error(`Could not read the command table (HTTP ${response.status}).`);
        tables = await response.json();
        if (version !== loadVersion) return;
      } else {
        tables = host.engineTables;
        if (!tables) {
          data = hud = audio = null;
          loadError = 'Practice needs your game disc. Choose your game disc (.bin) to start.';
          syncDancer();
          return;
        }
      }
      if (tables.schema !== 'bag2ce-move-engine/v1') throw new Error('Unsupported practice command table.');
      hud = new CommandHud(canvas, tables, host.rowChildren(tables.hud.sheet.row));
      data = tables;
      const commands = Object.keys(data.commands[0].modes.normal);
      control.One.replaceChildren(new Option('Selected command', 'workbench'));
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
      pendingSim = null;
      loadError = host.engineUrl
        ? `Practice unavailable: ${error.message}`
        : `Practice is not available for this disc: ${error.message}`;
    }
    syncDancer();
  }

  function message(key, text) {
    const element = byId(key);
    element.textContent = text;
    element.hidden = !text;
  }

  function resetSession() {
    invalidEditNote = false;
    message('Note', '');
    session = ready() ? new Session(data, settings()) : null;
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
      const waiting = songRun && { other: `Player ${3 - picker.side}'s turn`, rest: 'Rest' }[session.turn];
      const command = session.offered ? `Command ${session.offered} · ${session.inputs.join(' / ')}` : waiting || 'Dancer busy';
      byId('Command').textContent = command;
      const beat = running && session.beat >= 0 ? `Bar ${Math.floor(session.beat / 4) + 1} · Beat ${session.beat % 4 + 1}` : 'Beat 4 is the target';
      if (songMode()) byId('Beat').textContent = songRun ? `${beat} · ${songBpm.toFixed(1)} BPM` : beat;
      else if (themeRun) byId('Beat').textContent = `${beat} · ${themeBpm.toFixed(1)} BPM`;
      else if (themeMode() && !running) byId('Beat').textContent = beat;
      else byId('Beat').textContent = `${beat} · ${running ? session.bpm : chosenBpm} BPM${running && session.pendingTempo ? ` → ${chosenBpm} next bar` : ''}`;
    } else {
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      byId('Command').textContent = 'No command available';
      byId('Beat').textContent = '';
    }
  }

  function siteMusicClock() {
    try { return window.SiteMusic?.clock?.() || null; } catch { return null; }
  }
  function siteMusicOff(music) {
    if (!music || typeof music.clock !== 'function') return true;
    try {
      const st = music.get?.();
      return !!(st && (st.muted || st.volume <= 0));
    } catch {
      return true;
    }
  }
  function clearWaitTimer() {
    if (waitTimer) {
      clearTimeout(waitTimer);
      waitTimer = 0;
    }
    if (waitResolve) {
      const r = waitResolve;
      waitResolve = null;
      r();
    }
  }
  function releaseThemeMix() {
    if (releaseMix) {
      try { releaseMix(); } catch { /* ignore */ }
      releaseMix = null;
    }
  }

  const clockRate = () => songRun ? BAG2SongPractice.FPS : data.clock_hz;
  function tickAt(now) {
    if (songRun) return player.position() * clockRate();
    if (themeRun) {
      const clock = siteMusicClock();
      const refNow = performance.now();
      if (clock) {
        themeSample = { beats: clock.beats, at: refNow };
        return window.ThemeSync.themeTick(clock.beats, themeBpm, themeAnchor, data.clock_hz, now - refNow);
      }
      if (themeSample) {
        return window.ThemeSync.themeTick(themeSample.beats, themeBpm, themeAnchor, data.clock_hz, now - themeSample.at);
      }
      return 0;
    }
    return (now - epoch) * clockRate() / 1000;
  }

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
    player?.setVolume(songVolume());
  }

  function audioTime(tick, now) {
    return audio.context.currentTime + (tick - tickAt(now)) / clockRate();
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
    if (!running || songRun || themeRun) return;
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
    let tick;
    if (songRun) {
      player.update();              // its events arrive through onSongEvent
      if (!running) return;         // the song is over, or the page slept
      tick = session.tick;
    } else if (themeRun) {
      const clock = siteMusicClock();
      if (!clock) {
        stopRun();
        render();
        message('AudioNote', 'Practice stopped because the Options theme was turned off.');
        return;
      }
      themeSample = { beats: clock.beats, at: performance.now() };
      tick = Math.floor(tickAt(now));
      for (const event of session.advance(tick)) handle(event, now);
    } else {
      tick = Math.floor(tickAt(now));
      for (const event of session.advance(tick)) handle(event, now);
      scheduleClicks(performance.now());
    }
    showPose();
    render(tick);
    raf = requestAnimationFrame(frame);
  }

  function showPose() {
    if (pose) dance(pose);
    pose = null;
  }

  function handle(event, now = performance.now()) {
    if (event.type === 'tempo' && !themeRun) host.setBpm(event.bpm);
    if (event.type === 'preview') pose = event.dance;
    if (event.type === 'turn' && (event.turn === 'other' || event.turn === 'rest')) pose = session.dance;
    if (event.type === 'judge') {
      pose = event.dance;
      report(event);
      if (event.sound != null && audio.context) audio.play(event.sound, audioTime(event.tick, now));
    }
    if (event.type === 'voice' && audio.context) audio.play(event.id, audioTime(event.tick, now));
  }

  function onSongEvent(event) {
    if (!songRun) return;
    if (event.type === 'finished') {
      const { score, justCount, level } = event.result;
      stopRun();
      render();
      byId('Result').textContent = `Song finished · Score ${score.toLocaleString('en-US')} · Just ${justCount} · Level ${level}`;
    } else if (event.type === 'stop') {
      stopRun();
      render();
    } else handle(event);
  }

  function readMotions() {
    actor = host.actor;
    try {
      motionBank = BAG2Motion.animList(host.editedBank(host.dancer.id, host.costumeIndex, actor.modelRow));
      return true;
    } catch (error) {
      message('Note', `Could not read the edited motion bank: ${error.message}`);
      return false;
    }
  }

  const songVolume = () => control.Mute.checked ? 0 : Number(control.Volume.value) / 100;

  async function startSong(focus) {
    resetSession();
    if (!session || !readMotions()) return;
    const mine = ++loading;
    const current = () => mine === loading && !panel.hidden && ready() && host.actor === actor;
    isLoading = true;
    start.textContent = 'Cancel';
    try {
      // The browser allows sound only right after a click, so this comes before the loading.
      await audio.unlock();
      volume();
      const song = await picker.load(part => {
        if (mine === loading) picker.note(`Loading the song: ${Math.round(part * 100)}%`);
      });
      if (!current()) { if (mine === loading) cancelSong(); return; }
      picker.note(song.warnings.join(' '));
      player ??= SongPracticePlayer.create({
        audioContext: audio.context, Session, SongPractice: BAG2SongPractice, onEvent: onSongEvent
      });
      const { charId, inputsFor, mode, timingFeedback } = settings();
      const run = await player.start({
        song, data, mode, side: picker.side, startBar: picker.startBar(song.chart), volume: songVolume(),
        sessionOptions: { charId, inputsFor, timingFeedback }
      });
      if (!run) return;            // a newer start took over
      if (!current()) { if (mine === loading) { player.stop(); cancelSong(); } return; }
      session = run.session;
      songBpm = song.chart.beats * 60 * BAG2SongPractice.FPS / song.chart.frames;
      isLoading = false;
      songRun = running = true;
      animation = pose = null;
      motions.clear();
      host.setBpm(Math.round(songBpm));
      host.setExtraActors([]);
      dance(session.dance);
      start.textContent = 'Stop practice';
      if (focus) strip.focus();
      raf = requestAnimationFrame(frame);
    } catch (error) {
      if (mine !== loading) return;
      cancelSong();
      picker.note(error.name === 'AbortError' ? '' : error.message);
    }
  }

  function cancelSong() {
    loading++;
    clearWaitTimer();
    releaseThemeMix();
    isLoading = false;
    picker.note('');
    start.textContent = 'Start practice';
  }

  function startMetronomeRun(focus = true, clearNote = true) {
    resetSession();
    if (!session || !readMotions()) return;
    if (clearNote) message('AudioNote', '');
    epoch = performance.now() + 105;
    nextClick = 0;
    running = true;
    animation = pose = null;
    motions.clear();
    host.setBpm(chosenBpm);
    host.setExtraActors([]);
    dance(session.dance);
    start.textContent = 'Stop practice';
    if (focus) strip.focus();
    audio.unlock().then(() => {
      volume();
      if (running && !themeRun) scheduleClicks(performance.now());
    }).catch(error => message('AudioNote', `Audio unavailable: ${error.message}`));
    raf = requestAnimationFrame(frame);
  }

  async function startTheme(focus = true) {
    resetSession();
    if (!session || !readMotions()) return;
    const music = window.SiteMusic;
    if (siteMusicOff(music)) {
      message('AudioNote', THEME_OFF_MSG);
      startMetronomeRun(focus, false);
      return;
    }
    const mine = ++loading;
    const current = () => mine === loading && !panel.hidden && ready() && host.actor === actor;
    isLoading = true;
    start.textContent = 'Cancel';
    message('AudioNote', '');
    audio.unlock().then(() => { volume(); }).catch(error => message('AudioNote', `Audio unavailable: ${error.message}`));
    try { music.unlock?.(); } catch { /* ignore */ }
    try { releaseMix = music.mixWithTools?.() || null; } catch { releaseMix = null; }
    const deadline = performance.now() + THEME_WAIT_MS;
    let clock = siteMusicClock();
    while (!clock && current() && !siteMusicOff(music) && performance.now() < deadline) {
      await new Promise(resolve => {
        waitResolve = resolve;
        waitTimer = setTimeout(() => { waitTimer = 0; waitResolve = null; resolve(); }, 50);
      });
      clock = siteMusicClock();
    }
    if (!current()) {
      if (mine === loading) cancelSong();
      return;
    }
    if (!clock) {
      cancelSong();
      message('AudioNote', THEME_OFF_MSG);
      startMetronomeRun(focus, false);
      return;
    }
    themeBpm = clock.bpm;
    themeAnchor = window.ThemeSync.anchorBeat(clock.beats, 0, 0.5);
    themeSample = { beats: clock.beats, at: performance.now() };
    session = new Session(data, { ...settings(), bpm: themeBpm });
    isLoading = false;
    themeRun = running = true;
    animation = pose = null;
    motions.clear();
    const bpmInput = document.getElementById('bpm');
    if (bpmInput) bpmInput.value = themeBpm.toFixed(1);
    host.setExtraActors([]);
    dance(session.dance);
    start.textContent = 'Stop practice';
    if (focus) strip.focus();
    raf = requestAnimationFrame(frame);
  }

  function startRun(focus = true) {
    if (songMode()) { startSong(focus); return; }
    if (themeMode()) { startTheme(focus); return; }
    startMetronomeRun(focus, true);
  }

  function stopRun(stopViewer = true) {
    if (isLoading) {
      cancelSong();
      player?.stop();
    }
    releaseThemeMix();
    if (!running) return;
    running = false;
    themeRun = false;
    themeSample = null;
    if (songRun) {
      songRun = false;
      player.stop('user');
    }
    cancelAnimationFrame(raf);
    raf = 0;
    if (stopViewer) host.stop();
    audio?.cancel();
    host.setBpm(chosenBpm);
    start.textContent = 'Start practice';
  }

  function changeSettings(focus = true, again = true) {
    const restart = running && again;
    stopRun();
    syncFields();
    if (restart) startRun(focus);
    else resetSession();
  }

  function changeTempo(value) {
    if (songRun || themeRun || !Number.isFinite(value) || value < 40 || value > 240) return;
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
      else if (!running) before.refreshInputs();
    }
    render();
  }

  function maybeStartPendingSim() {
    if (!pendingSim) return;
    if (panel.hidden || loadError) { pendingSim = null; return; }
    if (host.game !== 'bag2' || (host.dancer && Number(host.dancer.id) !== pendingSim.charId)) {
      pendingSim = null;
      return;
    }
    if (!ready() || Number(host.dancer?.id) !== pendingSim.charId) return;
    const sim = pendingSim;
    pendingSim = null;
    if (control.Music.value === 'song') control.Music.value = 'theme';
    control.Type.value = 'one';
    chosenMode = sim.mode;
    control.Mode.value = sim.mode;
    oneChoice = String(sim.id);
    control.One.value = String(sim.id);
    syncFields();
    startRun(true);
  }

  function requestSimulate(detail) {
    if (!detail || detail.charId == null || !detail.mode || detail.id == null) return;
    pendingSim = { charId: Number(detail.charId), mode: detail.mode, id: Number(detail.id) };
    if (control.Music.value === 'song') control.Music.value = 'theme';
    control.Type.value = 'one';
    chosenMode = pendingSim.mode;
    control.Mode.value = pendingSim.mode;
    oneChoice = String(pendingSim.id);
    if (panel.hidden) tab.click();
    else if (!data && !loadError && host.archive) loadAssets();
    maybeStartPendingSim();
  }

  start.addEventListener('click', () => {
    pendingSim = null;
    if (running || isLoading) { stopRun(); render(); }
    else startRun();
  });
  control.Music.addEventListener('change', () => {
    pendingSim = null;
    changeSettings(false, false);
    if (songMode()) picker.refresh();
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
  function onArchive() {
    pendingSim = null;
    if (songMode()) picker.refresh();
    if (host.engineUrl || !strip.hidden) {
      loadAssets();
      return;
    }
    loadVersion++;
    stopRun();
    closeAudio();
    data = hud = null;
    loadError = '';
    message('AudioNote', '');
    syncDancer();
  }
  host.on('archive', onArchive);
  host.on('dancer', () => syncDancer());
  host.on('clip', () => { if (running || isLoading) syncDancer(false); });
  document.addEventListener('moveviewer:tab', event => {
    strip.hidden = event.detail !== panel.id;
    if (strip.hidden) { pendingSim = null; stopRun(); }
    else if (!data && !loadError && host.archive) loadAssets();
    else render();
  }, true);
  document.addEventListener('moveviewer:simulate-command', event => requestSimulate(event.detail));
  document.addEventListener('keydown', event => {
    if (!running || panel.hidden || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (!(panel.contains(target) || strip.contains(target) || target === tab) ||
        target.closest('input, select, textarea, [contenteditable], [role="textbox"]')) return;
    const button = keyButtons[event.code];
    if (button && press(button, event.timeStamp)) event.preventDefault();
  });
  function press(button, timeStamp) {
    const bits = typeof button === 'number' ? button : data.buttons[button];
    if (songRun) {
      player.press(bits, timeStamp);
      return true;
    }
    const tick = tickAt(timeStamp);
    if (tick < 0) return false;
    session.press(Math.ceil(tick), bits);
    return true;
  }
  strip.querySelector('.practice-touch').addEventListener('pointerdown', event => {
    const name = event.target.closest('button')?.dataset.button;
    if (!name || !running) return;
    event.preventDefault();
    press({ l1: L1, r1: R1 }[name] ?? name, event.timeStamp);
  });
  // "Test this song" on the song pages leaves a song here; this page picks it up when it is shown.
  async function lookForTest() {
    if (await picker.takeTest()) {
      control.Music.value = 'song';
      changeSettings(false, false);
      tab.click();
    } else if (songMode() && !running && !isLoading) picker.refresh();
  }
  window.addEventListener('pagetab:show', lookForTest);
  window.addEventListener('pagetab:hide', () => { stopRun(); render(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopRun(); render(); }
  });
  window.addEventListener('pagehide', () => stopRun());
  getWorkbench()?.onChange(workbenchChanged);
  if (host.archive && (host.engineUrl || !strip.hidden)) loadAssets();
  else syncFields();
  const queuedSim = getWorkbench()?.takePendingSimulate?.();
  if (queuedSim) requestSimulate(queuedSim);
  lookForTest();
}
