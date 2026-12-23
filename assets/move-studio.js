/* Moves workbench: the Move Studio command editor as the "Commands" tab of the 3D viewer (BAG2_Move_Viewer.html).
   Ported from BAG2CE tools/move_studio/index.html (see scripts/import-move-studio.py). Catalog:
   data/moves/catalog.json. Mode rules, export and import: move-studio-core.js (window.BAG2MoveCore).
   Picking a command moves the viewer (window.MoveViewerHost) to its dancer and plays its clip; picking a clip in
   the viewer selects its command. Drafts keep the Move Studio's localStorage key, so the old page's drafts open
   here. Other add-ons (the Play tab) use window.MoveWorkbench, defined at the end. */
(function (root) {
  'use strict';
  const CATALOG_URL = 'data/moves/catalog.json';
  const storageKey = catalog => 'bag2-moves-v1:' + catalog.catalog_id;

  // The Move Studio's "Watch in 3D" mapping: a turn move is the clip of the same request number; a together move
  // is the solo clip its input code starts (labelled "code <id> (n bars)"); other together steps have no clip.
  function clipMove(moves, row) {
    return (row.group === 'turn'
      ? moves.find(m => m.request === row.id)
      : moves.find(m => m.role.startsWith('Solo ') && m.label.startsWith(`code ${row.id} (`))) || null;
  }

  // Inputs of one command, first input first, with the draft's edit applied; null if there is no such command.
  function inputsOf(catalog, changes, charId, mode, id) {
    const c = catalog.characters.find(x => x.id === charId), r = c && c.modes[mode] && c.modes[mode].find(x => x.id === id);
    return r ? [...(changes[`${charId}/${mode}/${id}`] || r.variants[0].inputs)] : null;
  }

  /* The BUST2.BIN builder's queue item (format unchanged from tool-bridge.js): edited command sequences become
     byte patches inside the character overlays in BUST2.BIN. For each changed move and each player/costume copy:
     overlay row and member, the sequence offset, the bytes expected there now, the new bytes, and the pointer that
     must still point at it. A sequence that another command also uses is marked shared, so the builder will not
     overwrite it in place. `exp` is BAG2MoveCore.makeExport(catalog, changes). */
  function queueItem(catalog, exp) {
    if (!exp.changes.length) throw new Error('No changes to send yet.');
    const users = new Map();          // "entry:child:offset" -> keys of every move/mode/costume using that sequence
    for (const c of catalog.characters) for (const [mode, rows] of Object.entries(c.modes)) for (const r of rows) for (const v of r.variants) {
      const s = v.source, k = `${s.entry}:${s.child_path}:${s.sequence_offset}`;
      if (!users.has(k)) users.set(k, new Set());
      users.get(k).add(`${c.id}/${mode}/${r.id}`);
    }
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

  if (typeof module !== 'undefined') module.exports = { CATALOG_URL, storageKey, clipMove, inputsOf, queueItem };
  if (typeof document === 'undefined') return;

  const Core = root.BAG2MoveCore, host = root.MoveViewerHost, $ = id => document.getElementById(id);
  if (!Core || !host || !$('tabCommands')) return;
  const symbols = { up: '↑', right: '→', down: '↓', left: '←', circle: '○', cross: '×', triangle: '△', square: '□' };
  const names = { up: 'Up', right: 'Right', down: 'Down', left: 'Left', circle: 'Circle', cross: 'Cross', triangle: 'Triangle', square: 'Square' };
  const modeNames = { easy: 'Easy', normal: 'Normal', mix: 'Mix' };
  const filters = { all: 'All 73', turn: 'Turn moves', together: 'Together', changed: 'Edited' };
  let catalog = null, character = 0, mode = 'normal', selected = 1, step = 0, filter = 'all';
  let changes = {}, history = [], future = [], resetArmed = false, lastSelection = null;
  let pending = null, loaded = '', waiting = null;   // viewer sync: wanted {id, costume}; loaded "id:costume"; select() before the catalog
  const listeners = [];

  const known = id => catalog.characters.some(c => c.id === id);
  const char = () => catalog.characters.find(c => c.id === character);
  const rows = () => char().modes[mode];
  const row = () => rows().find(r => r.id === selected);
  const key = (r = row()) => Core.key(character, mode, r.id);
  const inputs = (r = row()) => changes[key(r)] || r.variants[0].inputs;
  const seqText = seq => seq.map(t => symbols[t]).join(' ');
  const visibleRows = () => rows().filter(r => filter === 'all' || filter === 'changed' && changes[key(r)] ||
    filter === 'turn' && r.group === 'turn' || filter === 'together' && r.group !== 'turn');
  const onCommandDancer = () => host.game === 'bag2' && host.dancer && host.dancer.id === character;

  function notify(message, error = false) { $('cmdNotice').textContent = message; $('cmdNotice').dataset.kind = message ? (error ? 'error' : 'ok') : ''; }
  function changed() { for (const f of listeners) { try { f(); } catch (e) { console.error(e); } } }
  function saveText(stored) {
    const n = Object.keys(changes).length, per = new Map();
    for (const k of Object.keys(changes)) { const c = catalog.characters.find(x => String(x.id) === k.split('/')[0]); per.set(c.name, (per.get(c.name) || 0) + 1); }
    $('cmdSave').textContent = `${n} edited move${n === 1 ? '' : 's'}${n ? ' (' + [...per].map(([name, count]) => `${name} ${count}`).join(', ') + ')' : ''}` +
      (stored ? ' · draft saved in this browser' : ' · export to save your draft');
  }
  function persist() {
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

  /* ------------------------------------------------------------------ viewer sync */
  // Move the viewer to the pending command's dancer and costume, then play its clip. Each step loads a dancer;
  // the viewer's 'dancer' event calls this again until the clip plays.
  function drive() {
    if (!pending) return;
    const { id, costume } = pending;
    if (host.game !== 'bag2' || !host.dancer || host.dancer.id !== id) host.selectDancer('bag2', id);
    else if (host.costumeIndex !== costume) host.selectCostume(costume);
    else if (loaded === `${id}:${costume}`) {
      pending = null;
      const m = clipMove(host.moves, row());
      if (m) host.selectClip(m.slot);
      renderClip();
    }
  }
  function playSelected() {
    const costumes = [...new Set(row().variants.map(v => v.costume ?? 0))];
    const costume = costumes.includes(host.costumeIndex) ? host.costumeIndex : costumes[0];
    pending = { id: character, costume };
    drive();
  }
  function selectCommand(charId, m, id, play, draftChanged = false) {
    const c = catalog.characters.find(x => x.id === charId);
    if (!c || !c.modes[m] || !c.modes[m].some(r => r.id === id)) return false;
    character = charId; mode = m; selected = id; step = 0;
    if (!visibleRows().some(r => r.id === id)) filter = 'all';
    render(true, draftChanged);
    if (play) playSelected();
    return true;
  }
  host.on('dancer', d => {
    loaded = host.game === 'bag2' ? `${d.id}:${host.costumeIndex}` : '';
    if (pending && (host.game !== 'bag2' || d.id !== pending.id)) pending = null;   // the user picked another dancer
    if (!catalog) return;
    if (host.game === 'bag2' && known(d.id)) character = d.id;
    render(true);
    drive();
  });
  host.on('clip', slot => {
    if (!catalog || pending || host.game !== 'bag2' || !host.dancer || !known(host.dancer.id)) return;
    character = host.dancer.id;
    const at = r => { const m = clipMove(host.moves, r); return m && m.slot === slot; };
    if (!at(row())) {
      const r = rows().find(at);
      if (r) { selected = r.id; step = 0; if (!visibleRows().includes(r)) filter = 'all'; }
    }
    render(true);
  });
  document.addEventListener('moveviewer:tab', e => { if (e.detail === 'tabCommands' && catalog) renderList(true); });

  /* ------------------------------------------------------------------ rendering */
  function renderList(scroll) {
    const visible = visibleRows(), list = $('cmdList');
    $('cmdInfo').textContent = visible.length + ' shown · 42 turn + 31 together moves';
    list.replaceChildren();
    if (!visible.length) { const p = document.createElement('p'); p.className = 'small'; p.textContent = 'No edited moves in this character and mode.'; list.append(p); }
    for (const r of visible) {
      const b = button('', () => { selected = r.id; step = 0; render(); playSelected(); }, changes[key(r)] ? 'changed' : '');
      b.setAttribute('aria-label', 'Move ' + r.id + ': ' + seqText(inputs(r)));
      b.setAttribute('aria-pressed', String(r.id === selected));
      const id = document.createElement('span'); id.className = 'id'; id.textContent = '#' + String(r.id).padStart(2, '0'); id.title = description(r);
      const seq = document.createElement('span'); seq.className = 'cmd-sequence'; inputs(r).forEach(v => seq.append(token(v)));
      b.append(id, seq);
      if (changes[key(r)]) { const edited = document.createElement('em'); edited.textContent = 'edited'; b.append(edited); }
      list.append(b);
      if (scroll && r.id === selected && list.clientHeight) {
        const top = b.offsetTop - list.offsetTop;
        if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - b.offsetHeight) list.scrollTop = Math.max(0, top - 40);
      }
    }
  }
  function renderClip() {
    const m = onCommandDancer() && loaded === `${character}:${host.costumeIndex}` ? clipMove(host.moves, row()) : null;
    $('cmdClip').textContent = !onCommandDancer() ? '' : m ? `Clip ${m.slot} · ${m.label}${host.clip === m.slot ? ' (shown)' : ''}`
      : 'No clip is mapped for this command yet.';
    $('cmdPlay').disabled = onCommandDancer() && loaded === `${character}:${host.costumeIndex}` && !m;
  }
  function renderEditor() {
    const r = row(), seq = inputs();
    step = Math.max(0, Math.min(step, seq.length - 1));
    $('cmdTitle').textContent = `${char().name} / ${modeNames[mode]} / Move ${r.id}`;
    $('cmdHelp').textContent = description(r);
    renderClip();
    $('cmdSequence').replaceChildren();
    seq.forEach((value, i) => {
      const wrap = document.createElement('div'), n = document.createElement('div');
      n.className = 'stepnumber'; n.textContent = String(i + 1);
      const b = token(value, button('', () => { step = i; renderEditor(); }));
      if (step === i) b.classList.add('selected');
      b.setAttribute('aria-label', 'Step ' + (i + 1) + ': ' + names[value]);
      b.setAttribute('aria-pressed', String(step === i));
      wrap.append(n, b);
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
    $('cmdOriginal').replaceChildren(...r.variants[0].inputs.map(v => token(v)));
    $('cmdAdd').disabled = $('cmdInsert').disabled = seq.length >= 7;
    $('cmdRemove').disabled = seq.length <= 1;
    $('cmdLeft').disabled = step === 0;
    $('cmdRight').disabled = step === seq.length - 1;
    $('cmdResetMove').disabled = !changes[key()];
    $('cmdUndo').disabled = !history.length;
    $('cmdRedo').disabled = !future.length;
    const issues = Core.issues(catalog, changes), n = Object.keys(changes).length;
    $('cmdExportChanges').disabled = !n || issues.length > 0;
    $('cmdExportAll').disabled = issues.length > 0;
    $('cmdExportChanges').textContent = 'Export ' + n + ' changed move' + (n === 1 ? '' : 's');
    $('cmdSource').textContent = 'Read directly from the existing CE candidate. ' + catalog.characters.length + ' characters × 3 modes × 73 moves. Both player copies and costumes were audited. ' +
      r.variants.length + ' copies for this move. Catalog ' + catalog.catalog_id.slice(0, 16) + '. ' + (issues.length ? issues.length + ' invalid edits must be corrected before export. ' : '') +
      'The JSON keeps each table pointer and original sequence, including shared data. For shared or longer edits, the BUST2.BIN builder can point to an identical sequence already in the same code member. Otherwise the CE build must allocate space.';
  }
  function render(scroll, draftChanged = false) {
    const d = host.dancer, bag2 = host.game === 'bag2', usable = !d || (bag2 && known(d.id));
    $('cmdBody').hidden = !usable;
    $('cmdNote').textContent = !bag2 ? 'Commands exist for Bust a Groove 2 dancers only. Pick the Bust a Groove 2 tab to edit them.'
      : !usable ? `${d.name} has no command table in the Move Studio catalog. Commands exist for the 18 original Bust a Groove 2 dancers.`
      : `${char().name}: pick a command to watch its dance, then click its inputs to edit.`;
    if (usable && !visibleRows().some(r => r.id === selected)) { const v = visibleRows(); if (v.length) { selected = v[0].id; step = 0; } }
    const selection = Core.key(character, mode, selected);
    if (draftChanged || lastSelection !== selection) {
      lastSelection = selection;
      changed();
    }
    if (!usable) return;
    $('cmdModes').replaceChildren(...['easy', 'normal', 'mix'].map(m => {
      const b = button(modeNames[m], () => { mode = m; step = 0; render(true); }, m === mode ? 'active' : '');
      b.setAttribute('aria-pressed', String(m === mode));
      return b;
    }));
    $('cmdModeHelp').textContent = mode === 'easy' ? 'Directions only. The last arrow lands on the beat.'
      : mode === 'normal' ? 'Arrows, ○ and ×. Finish with ○ or × on the beat.' : 'Arrows and all four face buttons. Finish with a face button on the beat.';
    $('cmdGroups').replaceChildren(...Object.entries(filters).map(([value, label]) => {
      const b = button(label, () => { filter = value; render(true); }, filter === value ? 'active' : '');
      b.setAttribute('aria-pressed', String(filter === value));
      return b;
    }));
    renderList(scroll);
    renderEditor();
    $('cmdResetAll').textContent = resetArmed ? 'Click again to reset all' : 'Reset all changes';
  }
  function download(data, name) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('Export ready: ' + name);
  }
  function restore(snapshot) { changes = JSON.parse(snapshot); persist(); render(false, true); }

  /* ------------------------------------------------------------------ controls */
  $('cmdPlay').onclick = playSelected;
  $('cmdAdd').onclick = () => { const seq = [...inputs()]; seq.push(mode === 'easy' ? 'up' : mode === 'normal' ? 'circle' : 'square'); step = seq.length - 1; change(seq); };
  $('cmdInsert').onclick = () => { const seq = [...inputs()]; seq.splice(step, 0, 'up'); change(seq); };
  $('cmdRemove').onclick = () => { const seq = [...inputs()]; seq.splice(step, 1); change(seq); };
  function shift(delta) { const seq = [...inputs()], at = step + delta; [seq[step], seq[at]] = [seq[at], seq[step]]; step = at; change(seq); }
  $('cmdLeft').onclick = () => shift(-1);
  $('cmdRight').onclick = () => shift(1);
  $('cmdResetMove').onclick = () => change([...row().variants[0].inputs]);
  $('cmdUndo').onclick = () => { if (!history.length) return; future.push(JSON.stringify(changes)); restore(history.pop()); };
  $('cmdRedo').onclick = () => { if (!future.length) return; history.push(JSON.stringify(changes)); restore(future.pop()); };
  $('cmdResetAll').onclick = () => {
    if (!Object.keys(changes).length) return;
    if (!resetArmed) { resetArmed = true; render(); notify('Click Reset all again to clear the draft.'); return; }
    record(); changes = {}; persist(); notify('All moves restored to the source data.'); render(false, true);
  };
  $('cmdExportChanges').onclick = () => download(Core.makeExport(catalog, changes), 'BAG2_move_changes.json');
  $('cmdExportAll').onclick = () => download(Core.makeExport(catalog, changes, true), 'BAG2_all_moves.json');
  $('cmdImport').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const next = Core.readExport(catalog, JSON.parse(await file.text()));
      record(); changes = next; persist();
      const first = Object.keys(changes)[0];
      if (first) { const [cid, m, id] = first.split('/'); selectCommand(Number(cid), m, Number(id), true, true); } else render(false, true);
      notify('Loaded ' + Object.keys(changes).length + ' edited moves.');
    } catch (err) { notify('Import rejected: ' + err.message, true); }
    finally { e.target.value = ''; }
  };
  $('cmdSend').onclick = async () => {
    try {
      if (!root.BuildQueue) throw new Error('The BUST2.BIN builder queue did not load.');
      const item = queueItem(catalog, Core.makeExport(catalog, changes));
      await root.BuildQueue.add(item);
      notify(`Sent to the BUST2.BIN builder: ${item.label}. Open the builder to add it to your BUST2.BIN.`);
    } catch (e) { notify(e.message, true); }
  };

  async function start() {
    const loaded = await root.LocalSource.fetchJson(CATALOG_URL);
    if (!loaded) { $('cmdNote').textContent = 'Not included in this version of the site.'; return; }
    catalog = loaded;
    if (catalog.schema !== 'bag2-move-catalog/v1') throw new Error('data/moves/catalog.json is not a bag2-move-catalog/v1 catalog.');
    let stored = true;
    try {
      const draft = localStorage.getItem(storageKey(catalog));
      if (draft) changes = Core.readExport(catalog, JSON.parse(draft), true);
    } catch (e) {
      stored = false;   // keep the unreadable draft in storage until the user saves over it
      notify('Saved draft could not be loaded. Load an exported JSON to recover it.', true);
    }
    if (host.game === 'bag2' && host.dancer && known(host.dancer.id)) character = host.dancer.id;
    const first = Object.keys(changes).find(k => k.startsWith(character + '/'));
    if (first) { const [, m, id] = first.split('/'); mode = m; selected = Number(id); }
    root.BAG2Moves = { catalog, exportChanges: () => Core.makeExport(catalog, changes), exportAll: () => Core.makeExport(catalog, changes, true) };
    if (waiting) selectCommand(...waiting, true);
    else if (host.clip != null && onCommandDancer()) {
      const r = rows().find(x => { const m = clipMove(host.moves, x); return m && m.slot === host.clip; });
      if (r) selected = r.id;
    }
    waiting = null;
    render(true);
    saveText(stored);
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (new URLSearchParams(location.search).get('tab') === 'commands') document.querySelector('[data-tab="tabCommands"]').click();
  });
  start().catch(e => { $('cmdNote').textContent = `The commands could not be loaded: ${e.message}`; });

  /* Contract for other add-ons (the Play tab). charId = BAG2 dancer id 0..17 (the viewer's id); mode = 'easy' |
     'normal' | 'mix'; id = move 1..42 or 50..80. onChange callbacks run when the selection or draft changes and
     once when the catalog has loaded (getInputs returns null before that). */
  root.MoveWorkbench = {
    getInputs: (charId, mode, id) => (catalog ? inputsOf(catalog, changes, Number(charId), mode, Number(id)) : null),
    onChange(cb) { if (typeof cb === 'function') listeners.push(cb); },
    get selected() { return catalog ? { charId: character, mode, id: selected } : null; },
    select(charId, m, id) {
      if (!catalog) { waiting = [Number(charId), m, Number(id)]; return true; }
      return selectCommand(Number(charId), m, Number(id), true);
    }
  };
})(typeof window === 'undefined' ? globalThis : window);
