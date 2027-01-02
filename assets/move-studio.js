/* Moves workbench: the Move Studio command editor inside the "Commands" tab of the 3D viewer (BAG2_Move_Viewer.html).
   Catalog is built on demand from the opened disc via MoveCatalog.build. Mode rules, export and import:
   move-studio-core.js (window.BAG2MoveCore). Drafts keep the Move Studio's localStorage key per catalog id.
   Other add-ons (the Play tab and Simulator) use window.MoveWorkbench, defined at the end. */
(function (root) {
  'use strict';
  const storageKey = catalog => 'bag2-moves-v1:' + catalog.catalog_id;

  // The Move Studio's "Watch in 3D" mapping: a turn move is the clip of the same request number; a together move
  // is the solo clip its input code starts (labelled "code <id> (n bars)"); other together steps have no clip.
  function clipMove(moves, row) {
    return (row.group === 'turn'
      ? moves.find(m => m.request === row.id)
      : moves.find(m => m.role.startsWith('Solo ') && m.label.startsWith(`code ${row.id} (`))) || null;
  }

  // Inverse mapping: a turn move has request 1..42; a together move is a Solo clip labelled "code <id> (".
  function commandForMove(move, requestOverride = null) {
    if (requestOverride != null) {
      const req = Number(requestOverride);
      return Number.isInteger(req) && req >= 1 && req <= 42 ? req : null;
    }
    if (!move) return null;
    if (move.request != null) {
      const req = Number(move.request);
      if (Number.isInteger(req) && req >= 1 && req <= 42) return req;
    }
    if (typeof move.role === 'string' && move.role.startsWith('Solo ') && typeof move.label === 'string') {
      const m = /^code (\d+) \(/.exec(move.label);
      if (m) {
        const id = Number(m[1]);
        if (id >= 50 && id <= 80) return id;
      }
    }
    return null;
  }

  // Inputs of one command, first input first, with the draft's edit applied; null if there is no such command.
  function inputsOf(catalog, changes, charId, mode, id) {
    const c = catalog.characters.find(x => x.id === charId), r = c && c.modes[mode] && c.modes[mode].find(x => x.id === id);
    return r ? [...(changes[`${charId}/${mode}/${id}`] || r.variants[0].inputs)] : null;
  }

  function buildSharingMap(catalog) {
    const users = new Map();
    for (const c of catalog.characters) for (const [mode, rows] of Object.entries(c.modes)) for (const r of rows) for (const v of r.variants) {
      const s = v.source, k = `${s.entry}:${s.child_path}:${s.sequence_offset}`;
      if (!users.has(k)) users.set(k, new Set());
      users.get(k).add(`${c.id}/${mode}/${r.id}`);
    }
    return users;
  }

  function sharedCommands(catalog, charId, mode, id, map = null) {
    const c = catalog.characters.find(x => x.id === charId);
    const r = c && c.modes[mode] && c.modes[mode].find(x => x.id === id);
    if (!r) return [];
    const users = map || buildSharingMap(catalog);
    const selfKey = `${charId}/${mode}/${id}`;
    const others = new Set();
    for (const v of r.variants) {
      const s = v.source, k = `${s.entry}:${s.child_path}:${s.sequence_offset}`;
      for (const u of users.get(k) || []) if (u !== selfKey) others.add(u);
    }
    return [...others];
  }

  /* The ROM Builder's queue item (format unchanged from tool-bridge.js): edited command sequences become
     byte patches inside the character overlays in BUST2.BIN. For each changed move and each player/costume copy:
     overlay row and member, the sequence offset, the bytes expected there now, the new bytes, and the pointer that
     must still point at it. A sequence that another command also uses is marked shared, so the builder will not
     overwrite it in place. `exp` is BAG2MoveCore.makeExport(catalog, changes). */
  function queueItem(catalog, exp) {
    if (!exp.changes.length) throw new Error('No changes to send yet.');
    const users = buildSharingMap(catalog);
    const patches = [], problems = [];
    for (const ch of exp.changes) {
      if (ch.validation_error) { problems.push(`${ch.character} ${ch.mode} ${ch.move_id}: ${ch.validation_error}`); continue; }
      for (const t of ch.targets) {
        const k = `${t.entry}:${t.child_path}:${t.sequence_offset}`;
        const shared = [...(users.get(k) || [])].filter(x => x !== ch.key);
        patches.push({ label: `${ch.character} · ${ch.mode} move ${ch.move_id} (costume ${t.costume}, player ${t.side}): ${ch.before_symbols} → ${ch.after_symbols}`,
          row: t.entry, member: Number(String(t.child_path).replace('/', '')), offset: t.sequence_offset, expected_hex: t.expected_sequence_hex,
          new_hex: ch.encoded_after_hex, pointer_offset: t.pointer_offset, expected_pointer_hex: t.expected_pointer_hex,
          overlay_sha256: t.overlay_sha256, overlay_base: t.overlay_base, shared_with: shared });
      }
    }
    return { tool: 'Move Studio', kind: 'commands', label: `Move Studio: ${exp.changes.length} edited move(s), ${patches.length} copies`,
      data: { patches, problems, catalog_id: exp.catalog_id, export: exp } };
  }

  if (typeof module !== 'undefined') module.exports = { storageKey, clipMove, commandForMove, inputsOf, sharedCommands, queueItem };
  if (typeof document === 'undefined') return;

  const Core = root.BAG2MoveCore, host = root.MoveViewerHost, $ = id => document.getElementById(id);
  if (!Core || !host || !$('tabCommands')) return;

  const mount = $('cmdEditorMount');
  if (mount && !$('cmdNote')) {
    mount.innerHTML = `
      <section class="edit-box cmd-editor" aria-label="Inputs">
        <h3 class="cmd-panel-heading">Inputs</h3>
        <p id="cmdNote" class="small">Open your game disc (.bin) to see and edit the button inputs.</p>
        <div id="cmdBody" hidden>
          <div id="cmdModes" class="cmd-modes" role="group" aria-label="Command mode"></div>
          <p id="cmdModeHelp" class="small"></p>
          <div id="cmdMovePanel">
            <h4 id="cmdTitle">Command</h4>
            <p id="cmdHelp" class="small"></p>
            <div class="actions">
              <button id="cmdSimulate" type="button" class="primary">Simulate</button>
              <button id="cmdPlay" type="button">Play its dance</button>
              <span id="cmdClip" class="small"></span>
            </div>
            <div id="cmdSequence" class="cmd-sequence" aria-label="Editable input sequence"></div>
            <p id="cmdPaletteHelp" class="small"></p>
            <div id="cmdPalette" class="cmd-palette" aria-label="Input buttons"></div>
            <div class="actions">
              <button id="cmdAdd" type="button">+ Add step</button>
              <button id="cmdInsert" type="button">Insert before</button>
              <button id="cmdRemove" type="button">Remove step</button>
              <button id="cmdLeft" type="button">Move left</button>
              <button id="cmdRight" type="button">Move right</button>
            </div>
            <p id="cmdValidation" class="edit-check" role="status"></p>
            <p id="cmdLimitWarn" class="small cmd-limit-warn" hidden></p>
            <h4>Original inputs</h4>
            <div id="cmdOriginal" class="cmd-sequence cmd-original"></div>
            <div class="actions">
              <button id="cmdResetMove" type="button">Reset this move</button>
              <button id="cmdUndo" type="button">Undo</button>
              <button id="cmdRedo" type="button">Redo</button>
            </div>
          </div>
          <details id="cmdAllDetails" class="cmd-all-details">
            <summary>All commands of this dancer</summary>
            <div id="cmdGroups" class="cmd-groups" role="group" aria-label="Move group"></div>
            <p id="cmdInfo" class="small"></p>
            <div id="cmdList" class="cmd-list" aria-label="Commands"></div>
          </details>
          <h4>Put your changes in BUST2.BIN</h4>
          <p class="small">Send your changes to the ROM Builder: it checks every player and costume copy against the game data and writes the new inputs into BUST2.BIN with the other tools' changes. Export the JSON to keep a copy or load it here later.</p>
          <div class="actions"><button id="cmdSend" type="button" class="primary">Send changes to the ROM Builder</button></div>
          <p id="cmdSendLimit" class="small">The ROM Builder can refuse inputs that are longer than the original or shared with another command, unless the same inputs already exist for that dancer.</p>
          <div class="actions">
            <button id="cmdExportChanges" type="button">Export changes</button>
            <button id="cmdExportAll" type="button">Export all moves</button>
            <label class="file-button">Load exported changes<input id="cmdImport" type="file" accept="application/json,.json"></label>
            <button id="cmdResetAll" type="button">Reset all changes</button>
          </div>
          <p id="cmdSave" class="small" role="status"></p>
          <p id="cmdNotice" class="edit-check" role="status" aria-live="polite"></p>
          <details><summary>Source and import details</summary><p id="cmdSource" class="small"></p></details>
          <p class="small">This edits dance input sequences, not animations, timing, scores or move progression. Read inputs from left to right. Changes stay in this browser when storage is available; export JSON to keep a portable copy.</p>
        </div>
      </section>`;
  }

  const symbols = { up: '↑', right: '→', down: '↓', left: '←', circle: '○', cross: '×', triangle: '△', square: '□' };
  const names = { up: 'Up', right: 'Right', down: 'Down', left: 'Left', circle: 'Circle', cross: 'Cross', triangle: 'Triangle', square: 'Square' };
  const modeNames = { easy: 'Easy', normal: 'Normal', mix: 'Mix' };
  const filters = { all: 'All 73', turn: 'Turn moves', together: 'Together', changed: 'Edited' };
  const NO_DISC_MSG = 'Open your game disc (.bin) to see and edit the button inputs.';
  const isCatalogTab = t => t === 'tabCommands' || t === 'tabSim' || t === 'tabPlay';

  let catalog = null, builtSha = null, buildError = '', sharingMap = null;
  let character = 0, mode = 'normal', selected = 1, step = 0, filter = 'all';
  let noCommand = false, noCommandLabel = '', pendingCommand = undefined;
  let changes = {}, history = [], future = [], resetArmed = false, lastSelection = null;
  let pending = null, loaded = '', waiting = null, pendingSim = null, hold = false;
  let activeTab = !$('tabCommands').hidden ? 'tabCommands' : ($('tabSim') && !$('tabSim').hidden ? 'tabSim' : ($('tabPlay') && !$('tabPlay').hidden ? 'tabPlay' : 'tabMoves'));
  const listeners = [];

  const currentSha = () => host.archiveSha || '';
  // The viewer sets the open disc's rights; a view-only disc shows its commands but takes no edits or drafts.
  const readOnlyReason = () => (root.DiscAccess && root.DiscAccess.isReadOnly() ? root.DiscAccess.current.reason : '');
  const EDIT_CONTROLS = ['cmdAdd', 'cmdInsert', 'cmdRemove', 'cmdLeft', 'cmdRight', 'cmdResetMove', 'cmdUndo', 'cmdRedo', 'cmdResetAll', 'cmdImport', 'cmdSend'];
  const catalogReady = () => !!(catalog && builtSha === currentSha());
  const known = id => !!(catalog && catalog.characters.some(c => c.id === id));
  const char = () => catalog.characters.find(c => c.id === character);
  const rows = () => char().modes[mode];
  const row = () => rows().find(r => r.id === selected);
  const key = (r = row()) => Core.key(character, mode, r.id);
  const inputs = (r = row()) => changes[key(r)] || r.variants[0].inputs;
  const seqText = seq => seq.map(t => symbols[t]).join(' ');
  const visibleRows = () => rows().filter(r => filter === 'all' || filter === 'changed' && changes[key(r)] ||
    filter === 'turn' && r.group === 'turn' || filter === 'together' && r.group !== 'turn');
  const onCommandDancer = () => host.game === 'bag2' && host.dancer && host.dancer.id === character;

  function notify(message, error = false) {
    if (!$('cmdNotice')) return;
    $('cmdNotice').textContent = message;
    $('cmdNotice').dataset.kind = message ? (error ? 'error' : 'ok') : '';
  }
  function changed() { for (const f of listeners) { try { f(); } catch (e) { console.error(e); } } }
  function saveText(stored) {
    if (!catalog || !$('cmdSave')) return;
    const n = Object.keys(changes).length, per = new Map();
    for (const k of Object.keys(changes)) {
      const c = catalog.characters.find(x => String(x.id) === k.split('/')[0]);
      if (c) per.set(c.name, (per.get(c.name) || 0) + 1);
    }
    $('cmdSave').textContent = `${n} edited move${n === 1 ? '' : 's'}${n ? ' (' + [...per].map(([name, count]) => `${name} ${count}`).join(', ') + ')' : ''}` +
      (stored ? ' · draft saved in this browser' : ' · export to save your draft');
  }
  function persist() {
    if (!catalogReady() || readOnlyReason()) return;
    try { localStorage.setItem(storageKey(catalog), JSON.stringify(Core.makeExport(catalog, changes))); saveText(true); }
    catch (e) { saveText(false); }
  }
  function token(value, el = document.createElement('span')) {
    el.className = 'cmd-token ' + value; el.textContent = symbols[value]; el.title = names[value];
    return el;
  }
  function button(text, fn, cls = '') {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.className = cls; b.onclick = fn;
    return b;
  }
  function record() { history.push(JSON.stringify(changes)); if (history.length > 100) history.shift(); future = []; resetArmed = false; }
  function change(seq) {
    if (!catalogReady() || noCommand || !row()) return;
    if (readOnlyReason()) { notify(readOnlyReason(), true); return; }
    record();
    const k = key();
    if (JSON.stringify(seq) === JSON.stringify(row().variants[0].inputs)) delete changes[k]; else changes[k] = seq;
    step = Math.min(step, seq.length - 1);
    persist(); notify(''); render(false, true);
  }
  function description(r) {
    if (r.group === 'turn') { const level = r.id < 5 ? 1 : r.id < 11 ? 2 : r.id < 17 ? 3 : r.id < 23 ? 4 : 5; return 'Turn · level ' + level; }
    if (r.group === 'single') return 'Together · single';
    if (r.group === 'pair') return 'Together · pair ' + (Math.floor((r.id - 53) / 2) + 1) + ' / step ' + ((r.id - 53) % 2 + 1);
    return 'Together · chain ' + (Math.floor((r.id - 65) / 4) + 1) + ' / step ' + ((r.id - 65) % 4 + 1);
  }

  /* ------------------------------------------------------------------ catalog lifecycle */
  function dropCatalog() {
    catalog = null;
    builtSha = null;
    buildError = '';
    sharingMap = null;
    changes = {};
    history = [];
    future = [];
    resetArmed = false;
    lastSelection = null;
    pending = null;
    hold = false;
    waiting = null;
    selected = 1;
    step = 0;
    noCommand = false;
    noCommandLabel = '';
    root.BAG2Moves = null;
    notify('');
  }

  function ensureCatalog() {
    const sha = currentSha();
    if (!host.archive || !host.exe || !host.catalog) {
      if (catalog || buildError) {
        dropCatalog();
        render(false, true);
      } else {
        render();
      }
      return false;
    }
    if (builtSha === sha && (catalog || buildError)) return !!catalog;
    const savedWaiting = waiting;
    const savedPendingCmd = pendingCommand;
    dropCatalog();
    builtSha = sha;
    try {
      if (!root.MoveCatalog || typeof root.MoveCatalog.build !== 'function') {
        throw new Error('The command catalog builder did not load.');
      }
      const built = root.MoveCatalog.build({
        bust2: host.archive,
        exe: host.exe,
        catalog: host.catalog,
        id: 'disc-' + sha
      });
      if (currentSha() !== sha) { dropCatalog(); return false; }
      if (!built || built.schema !== 'bag2-move-catalog/v1') {
        throw new Error('Could not build a bag2-move-catalog/v1 command catalog.');
      }
      catalog = built;
      sharingMap = buildSharingMap(catalog);
      let stored = true;
      try {
        const draft = localStorage.getItem(storageKey(catalog));
        if (draft && !readOnlyReason()) changes = Core.readExport(catalog, JSON.parse(draft), true);
      } catch (e) {
        stored = false;
        notify('Saved draft could not be loaded. Load an exported JSON to recover it.', true);
      }
      if (host.game === 'bag2' && host.dancer && known(host.dancer.id)) character = host.dancer.id;
      else if (catalog.characters.length) character = catalog.characters[0].id;
      const first = Object.keys(changes).find(k => k.startsWith(character + '/'));
      if (first) { const [, m, id] = first.split('/'); mode = m; selected = Number(id); }
      root.BAG2Moves = {
        catalog,
        exportChanges: () => Core.makeExport(catalog, changes),
        exportAll: () => Core.makeExport(catalog, changes, true)
      };
      if (savedWaiting) {
        selectCommand(...savedWaiting, true, true);
      } else if (savedPendingCmd !== undefined) {
        applyShownCommand(savedPendingCmd.id, savedPendingCmd.label, true);
      } else if (host.clip != null && onCommandDancer() && known(character)) {
        const r = rows().find(x => { const m = clipMove(host.moves, x); return m && m.slot === host.clip; });
        if (r) selected = r.id;
        render(true, true);
      } else {
        render(true, true);
      }
      saveText(stored);
      return true;
    } catch (e) {
      catalog = null;
      buildError = e && e.message ? e.message : String(e);
      render(false, true);
      return false;
    }
  }

  /* ------------------------------------------------------------------ viewer sync */
  function drive() {
    if (!pending || !catalogReady()) return;
    const { id, costume } = pending;
    // hold: the sequence view redraws when the dancer has loaded; it must not replace this command with its own step.
    if (host.game !== 'bag2' || !host.dancer || host.dancer.id !== id) { hold = true; host.selectDancer('bag2', id); }
    else if (host.costumeIndex !== costume) { hold = true; host.selectCostume(costume); }
    else if (loaded === `${id}:${costume}`) {
      pending = null;
      const r = row();
      const m = r ? clipMove(host.moves, r) : null;
      if (m) host.selectClip(m.slot);
      renderClip();
    }
  }
  function playSelected() {
    if (!catalogReady() || noCommand || !row()) return;
    const costumes = [...new Set(row().variants.map(v => v.costume ?? 0))];
    const costume = costumes.includes(host.costumeIndex) ? host.costumeIndex : costumes[0];
    pending = { id: character, costume };
    drive();
  }
  function selectCommand(charId, m, id, play, draftChanged = false) {
    if (!catalogReady()) return false;
    const c = catalog.characters.find(x => x.id === charId);
    if (!c || !c.modes[m] || !c.modes[m].some(r => r.id === id)) return false;
    character = charId; mode = m; selected = id; step = 0; noCommand = false; noCommandLabel = '';
    if (!visibleRows().some(r => r.id === id)) filter = 'all';
    render(true, draftChanged);
    if (play) playSelected();
    return true;
  }
  function applyShownCommand(cmdId, label = '', forceNotify = false) {
    pendingCommand = { id: cmdId, label };
    if (!catalogReady()) return;
    if (host.game === 'bag2' && host.dancer && known(host.dancer.id)) character = host.dancer.id;
    if (!known(character)) { render(false, forceNotify); return; }
    if (cmdId == null) {
      noCommand = true;
      noCommandLabel = label || '';
      render(false, forceNotify);
      return;
    }
    const numId = Number(cmdId);
    if (rows().some(r => r.id === numId)) {
      noCommand = false;
      noCommandLabel = '';
      selected = numId;
      step = 0;
      if (!visibleRows().some(r => r.id === numId)) filter = 'all';
      render(false, forceNotify);
    } else {
      noCommand = true;
      noCommandLabel = label || '';
      render(false, forceNotify);
    }
  }

  host.on('archive', () => {
    const hadCatalog = !!catalog;
    dropCatalog();
    if (hadCatalog) changed();
    if (isCatalogTab(activeTab)) ensureCatalog();
    else render();
  });
  host.on('dancer', d => {
    loaded = host.game === 'bag2' ? `${d.id}:${host.costumeIndex}` : '';
    if (pending && (host.game !== 'bag2' || d.id !== pending.id)) pending = null;
    if (!pending) hold = false;
    if (!catalogReady()) { render(); return; }
    if (host.game === 'bag2' && known(d.id) && d.id !== character) {
      character = d.id;
      noCommand = false;
      noCommandLabel = '';
    }
    render(true);
    drive();
  });
  host.on('clip', slot => {
    if (!catalogReady() || pending || activeTab === 'tabCommands' || host.game !== 'bag2' || !host.dancer || !known(host.dancer.id)) return;
    character = host.dancer.id;
    const at = r => { const m = clipMove(host.moves, r); return m && m.slot === slot; };
    const cur = row();
    if (!cur || !at(cur)) {
      const r = rows().find(at);
      if (r) { selected = r.id; step = 0; noCommand = false; noCommandLabel = ''; if (!visibleRows().includes(r)) filter = 'all'; }
    }
    render(true);
  });
  document.addEventListener('moveviewer:tab', e => {
    activeTab = e.detail;
    if (isCatalogTab(activeTab)) {
      ensureCatalog();
      if (activeTab === 'tabCommands' && catalogReady()) renderList(true);
    }
  });

  /* ------------------------------------------------------------------ rendering */
  function renderList(scroll) {
    if (!catalogReady() || !known(character)) return;
    const visible = visibleRows(), list = $('cmdList');
    const allRows = rows();
    const turnCount = allRows.filter(r => r.group === 'turn').length;
    const togCount = allRows.length - turnCount;
    $('cmdInfo').textContent = `${visible.length} shown · ${turnCount} turn + ${togCount} together moves`;
    list.replaceChildren();
    if (!visible.length) { const p = document.createElement('p'); p.className = 'small'; p.textContent = 'No edited moves in this character and mode.'; list.append(p); }
    for (const r of visible) {
      const b = button('', () => { noCommand = false; noCommandLabel = ''; selected = r.id; step = 0; render(); playSelected(); }, changes[key(r)] ? 'changed' : '');
      b.setAttribute('aria-label', 'Move ' + r.id + ': ' + seqText(inputs(r)));
      b.setAttribute('aria-pressed', String(!noCommand && r.id === selected));
      const id = document.createElement('span'); id.className = 'id'; id.textContent = '#' + String(r.id).padStart(2, '0'); id.title = description(r);
      const seq = document.createElement('span'); seq.className = 'cmd-sequence'; inputs(r).forEach(v => seq.append(token(v)));
      b.append(id, seq);
      if (changes[key(r)]) { const edited = document.createElement('em'); edited.textContent = 'edited'; b.append(edited); }
      list.append(b);
      if (scroll && !noCommand && r.id === selected && list.clientHeight) {
        const top = b.offsetTop - list.offsetTop;
        if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - b.offsetHeight) list.scrollTop = Math.max(0, top - 40);
      }
    }
  }
  function renderClip() {
    if (!catalogReady() || noCommand || !row()) {
      $('cmdClip').textContent = '';
      $('cmdPlay').disabled = true;
      return;
    }
    const m = onCommandDancer() && loaded === `${character}:${host.costumeIndex}` ? clipMove(host.moves, row()) : null;
    $('cmdClip').textContent = !onCommandDancer() ? '' : m ? `Clip ${m.slot} · ${m.label}${host.clip === m.slot ? ' (shown)' : ''}`
      : 'No clip is mapped for this command yet.';
    $('cmdPlay').disabled = onCommandDancer() && loaded === `${character}:${host.costumeIndex}` && !m;
  }
  function renderLimitWarning(r, seq) {
    const warnEl = $('cmdLimitWarn');
    if (!warnEl) return;
    if (!r || !seq) { warnEl.textContent = ''; warnEl.hidden = true; return; }
    const notes = [];
    const origLen = r.variants[0].inputs.length;
    if (seq.length > origLen) {
      notes.push(`Longer than the original (${seq.length} vs ${origLen} inputs).`);
    }
    const shared = sharedCommands(catalog, character, mode, r.id, sharingMap).length;
    if (shared > 0) {
      notes.push(`Original inputs are shared with ${shared} other command${shared === 1 ? '' : 's'}.`);
    }
    warnEl.textContent = notes.join(' ');
    warnEl.hidden = !notes.length;
  }
  function renderEditor() {
    const issues = Core.issues(catalog, changes), n = Object.keys(changes).length;
    $('cmdExportChanges').disabled = !n || issues.length > 0;
    $('cmdExportAll').disabled = issues.length > 0;
    $('cmdExportChanges').textContent = 'Export ' + n + ' changed move' + (n === 1 ? '' : 's');
    $('cmdUndo').disabled = !history.length;
    $('cmdRedo').disabled = !future.length;
    const modeCount = Object.keys(char().modes).length;
    const cmdCount = rows().length;

    if (noCommand || !row()) {
      $('cmdTitle').textContent = `${char().name} / ${modeNames[mode]}${noCommandLabel ? ' / ' + noCommandLabel : ''}`;
      $('cmdHelp').textContent = 'This move has no button inputs.';
      $('cmdClip').textContent = '';
      if ($('cmdSimulate')) $('cmdSimulate').disabled = true;
      $('cmdPlay').disabled = true;
      $('cmdSequence').replaceChildren();
      $('cmdPaletteHelp').textContent = '';
      $('cmdPalette').replaceChildren();
      for (const value of Core.allowed(mode)) {
        const b = button('', () => {});
        b.disabled = true;
        b.append(token(value)); b.setAttribute('aria-label', 'Use ' + names[value]);
        $('cmdPalette').append(b);
      }
      $('cmdValidation').textContent = ''; $('cmdValidation').dataset.kind = '';
      renderLimitWarning(null, null);
      $('cmdOriginal').replaceChildren();
      $('cmdAdd').disabled = $('cmdInsert').disabled = $('cmdRemove').disabled = $('cmdLeft').disabled = $('cmdRight').disabled = $('cmdResetMove').disabled = true;
      $('cmdSource').textContent = `Read from your opened disc. ${catalog.characters.length} dancer${catalog.characters.length === 1 ? '' : 's'} × ${modeCount} modes × ${cmdCount} commands. Catalog ${catalog.catalog_id.slice(0, 20)}. ` +
        (issues.length ? `${issues.length} invalid edit${issues.length === 1 ? '' : 's'} must be corrected before export. ` : '') +
        'The JSON keeps each table pointer and original sequence, including shared data.';
      return;
    }

    const r = row(), seq = inputs();
    step = Math.max(0, Math.min(step, seq.length - 1));
    $('cmdTitle').textContent = `${char().name} / ${modeNames[mode]} / Move ${r.id}`;
    $('cmdHelp').textContent = description(r);
    renderClip();
    if ($('cmdSimulate')) $('cmdSimulate').disabled = false;
    $('cmdSequence').replaceChildren();
    seq.forEach((value, i) => {
      const wrap = document.createElement('div'), nEl = document.createElement('div');
      nEl.className = 'stepnumber'; nEl.textContent = String(i + 1);
      const b = token(value, button('', () => { step = i; renderEditor(); }));
      if (step === i) b.classList.add('selected');
      b.setAttribute('aria-label', 'Step ' + (i + 1) + ': ' + names[value]);
      b.setAttribute('aria-pressed', String(step === i));
      wrap.append(nEl, b);
      $('cmdSequence').append(wrap);
    });
    $('cmdPalette').replaceChildren();
    for (const value of Core.allowed(mode)) {
      const b = button('', () => { const copy = [...inputs()]; copy[step] = value; change(copy); });
      b.append(token(value)); b.setAttribute('aria-label', 'Use ' + names[value]);
      $('cmdPalette').append(b);
    }
    $('cmdPaletteHelp').textContent = 'Editing step ' + (step + 1) + ' of ' + seq.length + '. Click a button to replace it.';
    const problem = Core.problem(mode, seq) || '';
    $('cmdValidation').textContent = problem; $('cmdValidation').dataset.kind = problem ? 'error' : '';
    renderLimitWarning(r, seq);
    $('cmdOriginal').replaceChildren(...r.variants[0].inputs.map(v => token(v)));
    $('cmdAdd').disabled = $('cmdInsert').disabled = seq.length >= 7;
    $('cmdRemove').disabled = seq.length <= 1;
    $('cmdLeft').disabled = step === 0;
    $('cmdRight').disabled = step === seq.length - 1;
    $('cmdResetMove').disabled = !changes[key()];
    $('cmdSource').textContent = `Read from your opened disc. ${catalog.characters.length} dancer${catalog.characters.length === 1 ? '' : 's'} × ${modeCount} modes × ${cmdCount} commands. ` +
      `${r.variants.length} cop${r.variants.length === 1 ? 'y' : 'ies'} for this command. Catalog ${catalog.catalog_id.slice(0, 20)}. ` +
      (issues.length ? `${issues.length} invalid edit${issues.length === 1 ? '' : 's'} must be corrected before export. ` : '') +
      'The JSON keeps each table pointer and original sequence, including shared data. For shared or longer edits, the ROM Builder can point to an identical sequence already in the same code member.';
  }
  function render(scroll, draftChanged = false) {
    const d = host.dancer, bag2 = host.game === 'bag2';
    if (!bag2) {
      $('cmdBody').hidden = true;
      $('cmdNote').textContent = 'Button inputs exist for Bust a Groove 2 dancers only. Pick the Bust a Groove 2 tab to edit them.';
      if (draftChanged) changed();
      return;
    }
    if (!host.archive || !host.exe) {
      $('cmdBody').hidden = true;
      $('cmdNote').textContent = NO_DISC_MSG;
      if (draftChanged) changed();
      return;
    }
    if (buildError) {
      $('cmdBody').hidden = true;
      $('cmdNote').textContent = 'Could not read button inputs from this disc: ' + buildError;
      if (draftChanged) changed();
      return;
    }
    if (!catalogReady()) {
      $('cmdBody').hidden = true;
      $('cmdNote').textContent = NO_DISC_MSG;
      if (draftChanged) changed();
      return;
    }
    const usable = !d ? catalog.characters.length > 0 : known(d.id);
    $('cmdBody').hidden = !usable;
    if (!usable) {
      const miss = d && Array.isArray(catalog.missing) ? catalog.missing.find(m => Number(m.id) === Number(d.id)) : null;
      $('cmdNote').textContent = miss
        ? `${d.name} has no button inputs: ${miss.reason}`
        : d ? `${d.name} has no command table on this disc.`
          : 'No command tables were found on this disc.';
      if (draftChanged || lastSelection !== null) {
        lastSelection = null;
        changed();
      }
      return;
    }
    $('cmdNote').textContent = `${char().name}: pick a step or move, then click its inputs to edit.`;
    if (!noCommand && !visibleRows().some(r => r.id === selected)) {
      const v = visibleRows();
      if (v.length) { selected = v[0].id; step = 0; }
    }
    const selection = noCommand ? `${character}/${mode}/none` : Core.key(character, mode, selected);
    if (draftChanged || lastSelection !== selection) {
      lastSelection = selection;
      changed();
    }
    $('cmdModes').replaceChildren(...['easy', 'normal', 'mix'].map(m => {
      const b = button(modeNames[m], () => { mode = m; step = 0; render(true); }, m === mode ? 'active' : '');
      b.setAttribute('aria-pressed', String(m === mode));
      return b;
    }));
    $('cmdModeHelp').textContent = mode === 'easy' ? 'Directions only. The last arrow lands on the beat.'
      : mode === 'normal' ? 'Arrows, ○ and ×. Finish with ○ or × on the beat.' : 'Arrows and all four face buttons. Finish with a face button on the beat.';
    const allCount = rows().length;
    $('cmdGroups').replaceChildren(...Object.entries(filters).map(([value, label]) => {
      const text = value === 'all' ? `All ${allCount}` : label;
      const b = button(text, () => { filter = value; render(true); }, filter === value ? 'active' : '');
      b.setAttribute('aria-pressed', String(filter === value));
      return b;
    }));
    renderList(scroll);
    renderEditor();
    for (const id of ['cmdResetAll', 'cmdImport', 'cmdSend']) if ($(id)) $(id).disabled = false;
    if (readOnlyReason()) for (const id of EDIT_CONTROLS) if ($(id)) $(id).disabled = true;
    $('cmdResetAll').textContent = resetArmed ? 'Click again to reset all' : 'Reset all changes';
  }
  function download(data, name) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('Export ready: ' + name);
  }
  function restore(snapshot) { changes = JSON.parse(snapshot); persist(); render(false, true); }

  /* ------------------------------------------------------------------ controls */
  if ($('cmdSimulate')) $('cmdSimulate').onclick = () => root.MoveWorkbench.simulate(character, mode, selected);
  $('cmdPlay').onclick = playSelected;
  $('cmdAdd').onclick = () => { if (noCommand || !row()) return; const seq = [...inputs()]; seq.push(mode === 'easy' ? 'up' : mode === 'normal' ? 'circle' : 'square'); step = seq.length - 1; change(seq); };
  $('cmdInsert').onclick = () => { if (noCommand || !row()) return; const seq = [...inputs()]; seq.splice(step, 0, 'up'); change(seq); };
  $('cmdRemove').onclick = () => { if (noCommand || !row()) return; const seq = [...inputs()]; seq.splice(step, 1); change(seq); };
  function shift(delta) { if (noCommand || !row()) return; const seq = [...inputs()], at = step + delta; [seq[step], seq[at]] = [seq[at], seq[step]]; step = at; change(seq); }
  $('cmdLeft').onclick = () => shift(-1);
  $('cmdRight').onclick = () => shift(1);
  $('cmdResetMove').onclick = () => { if (noCommand || !row()) return; change([...row().variants[0].inputs]); };
  $('cmdUndo').onclick = () => { if (!history.length || !catalogReady()) return; future.push(JSON.stringify(changes)); restore(history.pop()); };
  $('cmdRedo').onclick = () => { if (!future.length || !catalogReady()) return; history.push(JSON.stringify(changes)); restore(future.pop()); };
  $('cmdResetAll').onclick = () => {
    if (!Object.keys(changes).length || !catalogReady()) return;
    if (!resetArmed) { resetArmed = true; render(); notify('Click Reset all again to clear the draft.'); return; }
    record(); changes = {}; persist(); notify('All moves restored to the source data.'); render(false, true);
  };
  $('cmdExportChanges').onclick = () => { if (catalogReady()) download(Core.makeExport(catalog, changes), 'BAG2_move_changes.json'); };
  $('cmdExportAll').onclick = () => { if (catalogReady()) download(Core.makeExport(catalog, changes, true), 'BAG2_all_moves.json'); };
  $('cmdImport').onchange = async e => {
    const file = e.target.files[0];
    if (!file || !catalogReady()) return;
    if (readOnlyReason()) { notify(readOnlyReason(), true); e.target.value = ''; return; }
    const shaBefore = currentSha(), catBefore = catalog;
    try {
      const text = await file.text();
      if (currentSha() !== shaBefore || catalog !== catBefore) return;
      const res = Core.importExport(catalog, JSON.parse(text));
      record(); changes = res.changes; persist();
      const first = Object.keys(changes)[0];
      if (first) { const [cid, m, id] = first.split('/'); selectCommand(Number(cid), m, Number(id), true, true); } else render(false, true);
      if (res.skipped.length) {
        const firstThree = res.skipped.slice(0, 3).map(s => s.name).join(', ');
        const extra = res.skipped.length > 3 ? ` (+${res.skipped.length - 3} more)` : '';
        notify(`Loaded ${res.loaded} edited move${res.loaded === 1 ? '' : 's'}; skipped ${res.skipped.length} (${firstThree}${extra}).`);
      } else {
        notify(`Loaded ${res.loaded} edited move${res.loaded === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      if (currentSha() === shaBefore && catalog === catBefore) notify('Import rejected: ' + err.message, true);
    } finally { e.target.value = ''; }
  };
  $('cmdSend').onclick = async () => {
    if (!catalogReady()) return;
    const shaBefore = currentSha(), catBefore = catalog;
    try {
      if (!root.BuildQueue) throw new Error('The ROM Builder queue did not load.');
      const item = queueItem(catalog, Core.makeExport(catalog, changes));
      await root.BuildQueue.add(item);
      if (currentSha() !== shaBefore || catalog !== catBefore) return;
      notify(`Sent to the ROM Builder: ${item.label}. Open the builder to add it to your BUST2.BIN.`);
    } catch (e) {
      if (currentSha() === shaBefore && catalog === catBefore) notify(e.message, true);
    }
  };

  if (isCatalogTab(activeTab)) ensureCatalog();
  else render();

  /* Contract for other add-ons (the Play tab and Simulator). charId = BAG2 dancer id (the viewer's id);
     mode = 'easy' | 'normal' | 'mix'; id = move 1..42 or 50..80. onChange callbacks run when the selection
     or draft changes and when the catalog loads or drops (getInputs returns null before ready). */
  root.MoveWorkbench = {
    get ready() { return catalogReady(); },
    get mode() { return mode; },
    getInputs: (charId, m, id) => (catalogReady() ? inputsOf(catalog, changes, Number(charId), m, Number(id)) : null),
    isEdited: (charId, m, id) => !!(catalogReady() && changes[Core.key(Number(charId), m, Number(id))]),
    onChange(cb) { if (typeof cb === 'function') listeners.push(cb); },
    get selected() { return catalogReady() && !noCommand && selected != null ? { charId: character, mode, id: selected } : null; },
    select(charId, m, id) {
      if (!catalogReady()) {
        if (!ensureCatalog()) { waiting = [Number(charId), m, Number(id)]; return true; }
      }
      return selectCommand(Number(charId), m, Number(id), true);
    },
    showCommand(id, label, auto = false) {   // auto: a redraw, not a choice of the visitor
      if (auto && hold) { if (!pending) hold = false; return; }
      hold = false;
      pending = null;
      applyShownCommand(id, label);
    },
    simulate(charId, m, id) {
      if (!catalogReady() && !ensureCatalog()) return false;
      const cid = Number(charId), mid = Number(id);
      const seq = inputsOf(catalog, changes, cid, m, mid);
      if (!seq) return false;
      const err = Core.problem(m, seq);
      if (err) {
        if ($('cmdValidation')) { $('cmdValidation').textContent = err; $('cmdValidation').dataset.kind = 'error'; }
        notify(err, true);
        return false;
      }
      noCommand = false;
      noCommandLabel = '';
      character = cid;
      mode = m;
      selected = mid;
      step = 0;
      if (!visibleRows().some(r => r.id === mid)) filter = 'all';
      render(false);
      if (host.game !== 'bag2' || !host.dancer || host.dancer.id !== cid) host.selectDancer('bag2', cid);
      pendingSim = { charId: cid, mode: m, id: mid };
      document.dispatchEvent(new CustomEvent('moveviewer:simulate-command', { detail: { charId: cid, mode: m, id: mid } }));
      return true;
    },
    takePendingSimulate() {
      const p = pendingSim;
      pendingSim = null;
      return p;
    }
  };
})(typeof window === 'undefined' ? globalThis : window);
