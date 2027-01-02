(function () {
  'use strict';

  const LEVEL_LENGTHS = [4, 6, 6, 6, 8, 6, 4, 2];
  const LEVEL_START_BAR = [0, 0, 0, 0, 0, 2, 4, 6];
  const LETTER_CODES = 'A23 B17 C11 D5 E1 F24 G18 H12 I6 J2 K31 L25 M19 N13 O7 P3 Q32 R26 S20 T14 U8 V37 W33 X27 Y21 Z15 AA9 BB38 CC34 DD28 EE41 FF39 GG35 HH29';
  const FINISH_NOTE = 'FINISH → Groovin’ if 4 or more beats remain; otherwise Pose.';

  // The desktop BAG1 conversion aligns each BAG2 row's last bar with the BAG1 double.
  const BAG1_LEVEL = [0, 1, 2, 3, 0, 4, 5, 6];
  const BAG1_REQUEST_ANIM = [null, 1, 2, 3, 4, 5, 7, 8, 9, 11, 13, 14, 15, 17, 19, 21, 22, 23,
    25, 27, 29, 31, 32, 33, 35, 37, 39, 41, 43, 44, 45, 46, 47, 48, 49, 50];
  const BAG1_ALTERNATES = new Set([5, 9, 11, 15, 17, 19, 23, 25, 27, 29, 33, 35, 37, 39, 41]);

  function danceViewLabels() {
    return Object.fromEntries(Array.from(LETTER_CODES.matchAll(/([A-Z]+)(\d+)/g), ([, letter, request]) => [request, letter]));
  }

  function bag1CellRequest(bar, level) {
    return bar === 7 ? 35 - level : bar * (bar + 1) / 2 + bar - level + 1;
  }

  function bag1CellLabel(bar, level) {
    if (bar === 7) return `FINISH${7 - level}`;
    const request = bag1CellRequest(bar, level);
    return request <= 26 ? String.fromCharCode(64 + request) : 'Z'.repeat(request - 25);
  }

  function bag1Ladder() {
    return Array.from({ length: 7 }, (_, level) => [level,
      Array.from({ length: 8 - level }, (_, i) => bag1CellLabel(level + i, level))]);
  }

  function bag2Rows(requestSlots, showOrigin = false) {
    const labels = danceViewLabels();
    let request = 0;
    return LEVEL_LENGTHS.flatMap((length, level) => {
      let previousLevel = null;
      return Array.from({ length }, (_, i) => {
        request++;
        const finish = i === length - 1;
        let bag1Cell = '', bag1Anim = null;
        if (showOrigin) {
          const bar = level === 0 && i === 0 ? 0 : 8 - length + i;
          const originLevel = Math.min(BAG1_LEVEL[level], bar);
          bag1Cell = bag1CellLabel(bar, originLevel);
          bag1Anim = BAG1_REQUEST_ANIM[bag1CellRequest(bar, originLevel)];
          if (bar !== 7 && previousLevel === originLevel - 1 && BAG1_ALTERNATES.has(bag1Anim)) bag1Anim++;
          previousLevel = originLevel;
        }
        return { level, bar: LEVEL_START_BAR[level] + i, request, label: finish ? `FINISH${8 - level}` : labels[request],
          slot: requestSlots[request] ?? null, finish, bag1Cell, bag1Anim };
      });
    });
  }

  function sequenceFrameToStep(stepFrames, globalFrame) {
    if (!stepFrames.length) return [0, 0];
    const spans = stepFrames.map(n => Math.max(1, n));
    let position = Math.max(0, Math.min(Math.floor(globalFrame), spans.reduce((a, b) => a + b, 0) - 1));
    for (let i = 0; i < spans.length; i++) {
      if (position < spans[i]) return [i, position];
      position -= spans[i];
    }
  }

  const levelKey = level => `L${level}`;
  const roleKey = role => `R:${role}`;
  const levels = LEVEL_LENGTHS.map((_, i) => [`Level L${i}${i === 7 ? ' (Max)' : ''}`, levelKey(i)]);
  const roleBlock = (title, role = title, limit) => [title, roleKey(role), limit];
  const PRESETS = [
    { name: 'Full Dance', blocks: [roleBlock('Intro / Start', 'Start', 2), ...levels.slice(0, 3),
      roleBlock('Solo 4', 'Solo 4', 1), ...levels.slice(3, 5), roleBlock('Solo 8', 'Solo 8', 1),
      ...levels.slice(5, 7), roleBlock('Solo 16', 'Solo 16', 1), levels[7],
      roleBlock('Fever'), roleBlock('Win', 'Win/Lose', 3)] },
    { name: 'Commands Only (L0–L7)', blocks: levels },
    { name: 'Solos and Specials', blocks: ['Solo 4', 'Solo 8', 'Solo 16', 'Fever', 'Pose'].map(role => roleBlock(role)) }
  ];

  function commandIdForMove(move, requestOverride = null) {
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

  function buildSimulationPlan(sequences, overrides, preset = 0) {
    return PRESETS[preset].blocks.map(([title, key, limit]) => {
      const slots = overrides[key] || sequences[key]?.slots || [];
      return { title, key, slots: limit == null ? slots.slice() : slots.slice(0, limit) };
    }).filter(group => group.slots.length);
  }

  function buildTimeline(groups, clipFrames) {
    let totalFrames = 0, missing = 0;
    const steps = [];
    const blocks = groups.map(({ title, slots, cmdIds }) => {
      const start = steps.length;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const frames = clipFrames(slot);
        if (!frames) { missing++; continue; }
        const step = { title, slot, frames, offset: totalFrames };
        if (cmdIds) step.cmdId = cmdIds[i] ?? null;
        steps.push(step);
        totalFrames += frames;
      }
      return { title, start, end: steps.length };
    }).filter(block => block.start !== block.end);
    return { blocks, steps, totalFrames, missing };
  }

  function allMoves(slotCount, moves, clipFrames, query = '') {
    const bySlot = new Map();
    const roleOrder = [];
    for (const move of moves || []) {
      const slot = move?.slot;
      if (!Number.isInteger(slot) || slot < 0 || slot >= slotCount) continue;
      let entry = bySlot.get(slot);
      if (!entry) {
        entry = { roles: [], labels: [], requests: [] };
        bySlot.set(slot, entry);
      }
      if (move.role && !entry.roles.includes(move.role)) {
        entry.roles.push(move.role);
        if (!roleOrder.includes(move.role)) roleOrder.push(move.role);
      }
      if (move.label && !entry.labels.includes(move.label)) entry.labels.push(move.label);
      if (move.request != null && !entry.requests.includes(move.request)) entry.requests.push(move.request);
    }
    const items = [];
    for (let slot = 0; slot < slotCount; slot++) {
      const frames = clipFrames(slot);
      if (!frames || frames <= 0) continue;
      const info = bySlot.get(slot);
      const roles = info?.roles.length ? info.roles.slice() : ['Other clips'];
      const names = info?.labels.length ? info.labels.slice() : [];
      const requests = info?.requests.length ? info.requests.slice() : [];
      items.push({
        slot,
        role: roles[0],
        roles,
        name: names.length ? names.join(' / ') : 'Unlabelled clip',
        names,
        requests,
        frames
      });
    }
    const q = String(query || '').trim().toLowerCase();
    const filtered = q ? items.filter(item =>
      String(item.slot).includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.roles.some(r => r.toLowerCase().includes(q)) ||
      item.requests.some(r => String(r).includes(q))
    ) : items;
    const byRole = new Map();
    for (const item of filtered) {
      if (!byRole.has(item.role)) byRole.set(item.role, []);
      byRole.get(item.role).push(item);
    }
    const orderedRoles = [...roleOrder.filter(r => r !== 'Other clips' && byRole.has(r))];
    for (const r of byRole.keys()) {
      if (r !== 'Other clips' && !orderedRoles.includes(r)) orderedRoles.push(r);
    }
    if (byRole.has('Other clips')) orderedRoles.push('Other clips');
    return {
      total: items.length,
      shown: filtered.length,
      groups: orderedRoles.map(role => ({ role, items: byRole.get(role) }))
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { danceViewLabels, bag1Ladder, bag2Rows, sequenceFrameToStep, buildSimulationPlan, buildTimeline, allMoves, commandIdForMove };
    return;
  }

  const host = window.MoveViewerHost;
  if (!host) return;

  const CONFIG_SCHEMA = 'bag2ce-combo-config/v1';
  const STORAGE_KEY = 'bag2ce-combo-config';
  const GAMES = new Set(['bag1', 'bag2', 'ds2001']);
  const STEP_MIME = 'application/x-bag2ce-combo-step';
  const byId = id => document.getElementById(id);
  const esc = host.escape;
  const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const combo = byId('tabCommands');
  const sim = byId('tabSim');
  const comboTools = playbackControls('combo', 'Sequence');
  const simTools = playbackControls('sim', 'Routine');

  combo.innerHTML = `
    <p class="sequence-caption" id="comboDancer">Loading dancer…</p>
    <div id="comboSequences"></div>
    <div id="comboRows"></div>
    <p id="comboFinish" class="small">${FINISH_NOTE}</p>
    ${comboTools}
    <div class="actions"><button type="button" id="comboSimulate" class="primary">Simulate</button></div>
    <div id="cmdEditorMount" class="cmd-mount"></div>
    <section class="all-moves" aria-label="All moves">
      <h3 class="all-moves-heading">All moves</h3>
      <input id="allMovesSearch" type="search" placeholder="Search moves, request, slot…" aria-label="Search all moves">
      <p id="allMovesCount" class="small"></p>
      <div id="allMovesList" class="move-list all-moves-list" aria-label="All moves"></div>
    </section>
    <div id="comboEdit" class="sequence-edit">
      <label>Replacement clip <select id="comboReplacement"></select></label>
      <div class="actions">
        <button type="button" id="comboReplace">Replace step</button>
        <button type="button" id="comboEarlier" aria-label="Move step earlier">← Earlier</button>
        <button type="button" id="comboLater" aria-label="Move step later">Later →</button>
      </div>
      <p class="small">Click a step to select it. Drag steps or use the arrows to reorder.</p>
      <div class="actions">
        <button type="button" id="comboSave" class="primary">Save sequence</button>
        <button type="button" id="comboDiscard">Discard changes</button>
        <button type="button" id="comboReset">Restore defaults</button>
      </div>
    </div>
    <details class="sequence-reference">
      <summary>BAG1 reference ladder</summary>
      <pre>${bag1Ladder().map(([level, cells]) =>
        `L${level}: ${cells.slice(0, -1).join(' ')} | ${cells.at(-1)}`).join('\n')}</pre>
      <p class="small">Maximum: ${Array.from({ length: 8 }, (_, bar) => bag1CellLabel(bar, Math.min(bar, 6))).join(' ')}.
        Origin cells show the conversion plan where known.</p>
    </details>
    <div class="actions">
      <button type="button" id="comboExport">Export commands</button>
      <label class="file-button">Import commands<input id="comboImport" type="file" accept=".json,application/json"></label>
      <button type="button" class="primary" id="comboApply">Apply to BUST2.BIN</button>
    </div>
    <p id="comboApplyHelp" class="small"></p>
    <p id="comboMessage" class="sequence-message" role="status"></p>`;

  sim.innerHTML = `
    <p class="sequence-caption" id="simDancer">Loading dancer…</p>
    <label>Stage routine <select id="simPreset">${PRESETS.map((preset, i) =>
      `<option value="${i}">${esc(preset.name)}</option>`).join('')}</select></label>
    <div class="actions"><button type="button" id="simRun" class="primary">Simulate dance</button><label class="sim-mode-field">Inputs <select id="simMode"><option value="easy">Easy</option><option value="normal" selected>Normal</option><option value="mix">Mix</option></select></label></div>
    <label class="sequence-speed">BPM <input id="simBpm" type="number" min="40" max="240" step="1" value="113" style="width:5em"></label>
    <div id="simActiveInputs" class="sim-active-inputs" hidden></div>
    ${simTools}
    <p class="small">Plays the selected dancer’s saved sequences in the 3D preview. This is a clip routine, without stage music or match timing.</p>
    <p id="simMessage" class="sequence-message" role="status"></p>`;

  function playbackControls(prefix, label) {
    return `<div class="sequence-blocks" id="${prefix}Blocks" aria-label="${label} steps"></div>
      <div class="sequence-transport">
        <button type="button" id="${prefix}Play" disabled>Play</button>
        <input type="range" id="${prefix}Frame" min="0" max="0" value="0" aria-label="${label} frame" disabled>
      </div>
      <p id="${prefix}Readout" class="sequence-readout">No playable steps.</p>`;
  }

  let saved = {};
  let storageIssue = '';
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) saved = parseConfig(JSON.parse(stored));
  } catch (error) {
    storageIssue = `Could not read saved sequences: ${error.message}`;
  }

  const drafts = new Map();
  let snapshot = null, activeTab = 'tabMoves', selectedSequence = 'L0', selectedStep = 0;
  let dragStep = null;
  let player = null, animation = 0, allMovesSlot = null;
  let syncedStep = '';
  let simSequencePlan = null, autoPlaySim = false, workbenchWired = false;
  const TOKENS = { up: '↑', right: '→', down: '↓', left: '←', circle: '○', cross: '×', triangle: '△', square: '□' };
  const same = (a, b) => a.length === b.length && a.every((slot, i) => slot === b[i]);

  function commandIdForSlot(slot) {
    if (!snapshot || slot == null) return null;
    const entries = snapshot.allMoveEntries.filter(m => m.slot === slot);
    for (const m of entries) {
      const id = commandIdForMove(m);
      if (id != null) return id;
    }
    return null;
  }

  function stepCommandId(sequence, index) {
    if (!sequence) return null;
    if (sequence.rows && sequence.rows[index]) return commandIdForMove(null, sequence.rows[index].request);
    const orig = sequence.origSlots || sequence.slots;
    return orig && orig[index] != null ? commandIdForSlot(orig[index]) : null;
  }

  function workbenchMode() {
    return window.MoveWorkbench?.mode || 'normal';
  }

  function isCmdEdited(cmdId, mode = workbenchMode()) {
    if (!snapshot || snapshot.game !== 'bag2' || cmdId == null) return false;
    return !!window.MoveWorkbench?.isEdited?.(snapshot.dancer.id, mode, cmdId);
  }

  function simCmdInfo(cmdId) {
    if (!snapshot || snapshot.game !== 'bag2' || cmdId == null || !window.MoveWorkbench?.ready) return null;
    const mode = byId('simMode')?.value || 'normal';
    const inputs = window.MoveWorkbench.getInputs(snapshot.dancer.id, mode, cmdId);
    if (!inputs || !inputs.length) return null;
    return { cmdId, inputs, edited: !!window.MoveWorkbench.isEdited?.(snapshot.dancer.id, mode, cmdId), showInputs: true };
  }

  function tokensHtml(inputs) {
    return inputs.map(t => `<span class="cmd-token ${esc(t)}">${TOKENS[t] || esc(t)}</span>`).join('');
  }

  // The Inputs panel follows the selected step. A redraw of the same step (auto) leaves the panel alone, so a
  // command picked there survives a visit to another tab.
  function syncWorkbenchToStep(sequence, index, auto = false) {
    if (!window.MoveWorkbench) return;
    const at = JSON.stringify([snapshot.key, selectedSequence, index]);
    if (auto && at === syncedStep) return;
    syncedStep = at;
    const cmdId = stepCommandId(sequence, index);
    const slot = draftForLevel().draft[index];
    window.MoveWorkbench?.showCommand?.(cmdId, slot == null ? 'Unmapped' : moveName(slot), auto);
  }

  function syncSelectedStep() {
    if (player?.prefix === 'combo') syncWorkbenchToStep(snapshot.sequences[selectedSequence], selectedStep);
  }

  function updateSimActiveInputs(step) {
    const bar = byId('simActiveInputs');
    if (!bar) return;
    const info = step ? simCmdInfo(step.cmdId) : null;
    if (!info) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = `<span class="sim-active-label">Move #${info.cmdId}</span><span class="cmd-sequence">${tokensHtml(info.inputs)}</span>${info.edited ? '<em class="edited-badge">edited</em>' : ''}`;
  }

  function refreshEditedBadges() {
    if (!ready()) return;
    if (activeTab === 'tabCommands') {
      const sequence = snapshot.sequences[selectedSequence];
      for (const btn of byId('comboBlocks').querySelectorAll('[data-combo-step]')) {
        const idx = Number(btn.dataset.comboStep);
        const edited = isCmdEdited(stepCommandId(sequence, idx));
        btn.classList.toggle('cmd-edited', edited);
        let badge = btn.querySelector('.edited-badge');
        if (edited && !badge) {
          badge = document.createElement('em');
          badge.className = 'edited-badge';
          badge.textContent = 'edited';
          btn.append(badge);
        } else if (!edited && badge) {
          badge.remove();
        }
      }
      const focused = document.activeElement?.dataset?.allSlot;
      renderAllMoves();
      if (focused != null) byId('allMovesList').querySelector(`[data-all-slot="${focused}"]`)?.focus({ preventScroll: true });
    } else if (activeTab === 'tabSim' && player) {
      for (const btn of byId('simBlocks').querySelectorAll('[data-pos]')) {
        const pos = Number(btn.dataset.pos);
        const step = player.steps[pos];
        const info = step ? simCmdInfo(step.cmdId) : null;
        btn.classList.toggle('cmd-edited', !!(info && info.edited));
        let box = btn.querySelector('.sim-step-inputs');
        if (info) {
          if (!box) {
            box = document.createElement('span');
            box.className = 'sim-step-inputs';
            btn.append(box);
          }
          box.classList.toggle('edited', info.edited);
          box.innerHTML = tokensHtml(info.inputs) + (info.edited ? '<em class="edited-badge">edited</em>' : '');
        } else if (box) {
          box.remove();
        }
      }
      updateSimActiveInputs(player.index >= 0 ? player.steps[player.index] : null);
    }
  }

  function wireWorkbench() {
    if (workbenchWired || !window.MoveWorkbench) return;
    workbenchWired = true;
    window.MoveWorkbench.onChange(() => refreshEditedBadges());
  }

  function parseConfig(doc) {
    if (!doc || doc.schema !== CONFIG_SCHEMA || !isRecord(doc.scopes)) {
      throw new Error('This is not a 3D Move Viewer commands config.');
    }
    const scopes = {};
    for (const [key, sequences] of Object.entries(doc.scopes)) {
      const parts = JSON.parse(key);
      if (!Array.isArray(parts) || parts.length !== 3 || !GAMES.has(parts[0]) ||
          typeof parts[1] !== 'string' || !Number.isSafeInteger(parts[2]) || parts[2] < 0 || !isRecord(sequences)) {
        throw new Error('A dancer or costume entry is invalid.');
      }
      scopes[JSON.stringify(parts)] = Object.fromEntries(Object.entries(sequences).map(([sequence, slots]) => {
        if (!/^(L[0-7]|R:.+)$/.test(sequence) || !Array.isArray(slots) || !slots.length ||
            slots.length > 512 || !slots.every(slot => slot === null || (Number.isSafeInteger(slot) && slot >= 0 && slot <= 65535))) {
          throw new Error(`Invalid sequence ${sequence}. Expected an array of clip slots.`);
        }
        return [sequence, slots];
      }));
    }
    return scopes;
  }

  function persist(next) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ schema: CONFIG_SCHEMA, scopes: next }));
    saved = next;
  }

  function message(id, text, kind = '') {
    const element = byId(id);
    element.textContent = text;
    element.dataset.kind = kind;
  }

  function decoded(slot) {
    if (!snapshot) return null;
    if (!snapshot.decoded.has(slot)) {
      let motion = null;
      try { motion = host.decodeClip(slot, snapshot.original); } catch { /* Missing or unreadable clip. */ }
      snapshot.decoded.set(slot, motion?.frames > 0 ? motion : null);
    }
    return snapshot.decoded.get(slot);
  }

  function moveName(slot) {
    return snapshot.movesBySlot.get(slot)?.label || `Slot ${slot}`;
  }

  function ready() {
    return snapshot && host.dancer === snapshot.dancer && host.game === snapshot.game &&
      host.costume === snapshot.costume && host.actor === snapshot.actor;
  }

  function dropSequencePlan() {
    simSequencePlan = null;
    const preset = byId('simPreset'), option = preset?.querySelector('option[value="sequence"]');
    if (!option) return;
    const chosen = preset.value === 'sequence';
    option.remove();
    if (chosen) preset.value = '0';
  }

  function refreshDancer() {
    resetPlayer();
    const { game, dancer, costume, costumeIndex, actor, catalog } = host;
    if (!dancer || !actor) return;
    const key = JSON.stringify([game, String(dancer.id), costumeIndex]);
    if (key !== snapshot?.key) {
      selectedStep = 0;
      dropSequencePlan();
    }
    snapshot = { key, game, dancer, costume, actor, original: host.originalClips,
      decoded: new Map(), movesBySlot: new Map(), allMoveEntries: [], sequences: {}, rows: [], sourceOptions: null };

    const requestSlots = { ...catalog?.request_slot };
    const reference = catalog?.characters.find(ch => ch.id === 0)?.costumes[0].moves || [];
    const usingReference = !host.moves.length;
    const moves = (usingReference ? reference.map(move => ({ ...move, slot: requestSlots[move.request] })) : host.moves)
      .filter(move => Number.isInteger(move.slot) && move.slot < snapshot.original.length);
    for (const move of moves) {
      if (move.request != null) requestSlots[move.request] = move.slot;
      if (!snapshot.movesBySlot.has(move.slot)) snapshot.movesBySlot.set(move.slot, move);
    }
    // Some CE catalogs have no named Fever moves. Use the game request table
    // only if a corresponding native clip is actually present.
    if (!moves.some(move => move.role === 'Fever')) {
      for (let request = 160; request <= 164; request++) {
        const slot = requestSlots[request];
        if (slot == null || !decoded(slot)) continue;
        const move = { request, slot, role: 'Fever', label: `Fever ${request - 159}` };
        moves.push(move);
        snapshot.movesBySlot.set(slot, move);
      }
      for (const move of moves.filter(move => move.role === 'Fever choreography')) {
        moves.push({ ...move, role: 'Fever' });
      }
    }

    snapshot.allMoveEntries = moves;
    const origin = game === 'bag1' && ['heat', 'strike', 'gas_o'].includes(costume.pack?.slug);
    snapshot.rows = bag2Rows(requestSlots, origin);
    for (const [level, [title, sequence]] of levels.entries()) {
      const rows = snapshot.rows.filter(row => row.level === level);
      snapshot.sequences[sequence] = { title, rows, slots: rows.map(row => row.slot) };
    }
    for (const move of moves) {
      if (['Grid', 'Finish/Groovin', 'Fever choreography'].includes(move.role) || !decoded(move.slot)) continue;
      const seq = snapshot.sequences[roleKey(move.role)] ??= { title: move.role, slots: [] };
      if (!seq.slots.includes(move.slot)) seq.slots.push(move.slot);
    }
    if (!snapshot.sequences[selectedSequence]) selectedSequence = 'L0';
    const caption = `${dancer.name} · ${costume.label}`;
    byId('comboDancer').textContent = caption;
    byId('simDancer').textContent = caption;
    byId('comboApplyHelp').textContent = game === 'bag2'
      ? `Saved overrides copy original clips into this costume’s slots. ${usingReference ? 'This dancer uses the standard BAG2 slot layout. ' : ''}Download in Game data; undo applied copies under Moves.`
      : 'BUST2.BIN changes are available only for Bust a Groove 2 dancers.';
    // Let any host link or post-edit clip selection finish before taking the preview.
    const loaded = snapshot;
    setTimeout(() => {
      if (snapshot === loaded && ready()) renderActiveTab();
    }, 0);
  }

  function currentOverrides() {
    const overrides = {}, invalid = [];
    for (const [key, slots] of Object.entries(saved[snapshot.key] || {})) {
      const sequence = snapshot.sequences[key];
      if (sequence && sequence.slots.length === slots.length &&
          slots.every((slot, i) => slot === sequence.slots[i] || decoded(slot))) overrides[key] = slots;
      else invalid.push(key);
    }
    return { overrides, invalid };
  }

  function draftForLevel() {
    const sequence = snapshot.sequences[selectedSequence];
    const committed = currentOverrides().overrides[selectedSequence] || sequence.slots;
    const pending = drafts.get(snapshot.key)?.get(selectedSequence);
    return { base: sequence.slots, committed, draft: pending || committed };
  }

  function markDraft(slots) {
    if (!drafts.has(snapshot.key)) drafts.set(snapshot.key, new Map());
    drafts.get(snapshot.key).set(selectedSequence, slots);
  }

  function clearAllMovesSelection() {
    if (allMovesSlot == null) return;
    allMovesSlot = null;
    byId('allMovesList')?.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
  }

  function resetPlayer() {
    cancelAnimationFrame(animation);
    animation = 0;
    if (player?.renderedSlot != null || allMovesSlot != null) host.stop();
    player = null;
    clearAllMovesSelection();
    document.body.classList.remove('sequence-preview', 'sim-preview');
  }

  function loadPlayer(prefix, groups) {
    resetPlayer();
    const timeline = buildTimeline(groups, slot => decoded(slot)?.frames || 0);
    const counts = timeline.steps.map(step => step.frames);
    player = { prefix, ...timeline, counts, position: 0, index: -1, renderedSlot: null };
    const frame = byId(prefix + 'Frame');
    frame.max = Math.max(0, timeline.totalFrames - 1);
    frame.disabled = !timeline.steps.length;
    byId(prefix + 'Play').disabled = !timeline.steps.length;
    byId(prefix + 'Play').textContent = 'Play';
    return timeline;
  }

  function stepMarkup(slot, i, attrs, missing = false, dirty = false, cmdInfo = null) {
    const move = snapshot.movesBySlot.get(slot);
    const frames = decoded(slot)?.frames;
    const edited = !!(cmdInfo && cmdInfo.edited);
    const inputsHtml = cmdInfo && cmdInfo.showInputs && cmdInfo.inputs?.length
      ? `<span class="sim-step-inputs${edited ? ' edited' : ''}">${tokensHtml(cmdInfo.inputs)}${edited ? '<em class="edited-badge">edited</em>' : ''}</span>`
      : (edited ? '<em class="edited-badge">edited</em>' : '');
    return `<button type="button" class="sequence-step${edited ? ' cmd-edited' : ''}" ${attrs} aria-pressed="false">
      <b>${i + 1}. ${esc(slot == null ? 'Unmapped' : moveName(slot))}${dirty ? ' *' : ''}</b>
      <span>${esc(move?.role || (missing ? 'Unavailable clip' : 'Other'))}</span>
      <small>Req ${esc(move?.request ?? '–')} · Slot ${slot ?? '–'}</small>
      <small>${frames ? `${frames} frames` : 'No motion data'}</small>${inputsHtml}</button>`;
  }

  function showPosition(position) {
    if (!player || !ready()) return;
    const { prefix, steps, counts, totalFrames } = player;
    if (!steps.length) {
      byId(prefix + 'Readout').textContent = 'No playable steps.';
      return;
    }
    player.position = position;
    const [index, localFrame] = sequenceFrameToStep(counts, position);
    const step = steps[index];
    const changed = index !== player.index;
    player.index = index;
    byId(prefix + 'Frame').value = Math.floor(position);
    byId(prefix + 'Readout').textContent =
      `${step.title} · Step ${index + 1}/${steps.length} · Frame ${host.fmt(Math.floor(position))}/${host.fmt(totalFrames - 1)}`;

    if (changed) {
      const strip = byId(prefix + 'Blocks');
      const active = strip.querySelector(`[data-pos="${index}"]`);
      if (prefix === 'combo') {
        selectedStep = Number(active.dataset.comboStep);
        updateEditButtons();
        // While a sequence plays, the panel stays on the command being edited.
        if (!animation) syncWorkbenchToStep(snapshot.sequences[selectedSequence], selectedStep, true);
      } else if (prefix === 'sim') {
        updateSimActiveInputs(step);
      }
      highlightStep(strip, active);
    }
    clearAllMovesSelection();
    if (changed || player.renderedSlot !== step.slot) {
      player.renderedSlot = step.slot;
      document.body.classList.add('sequence-preview');
      document.body.classList.toggle('sim-preview', prefix === 'sim');
      host.playMotion(decoded(step.slot), {
        paused: true, startFrame: localFrame, label: `${step.title} · ${moveName(step.slot)}`,
        meta: `Slot ${step.slot} · ${step.frames} frames`
      });
    } else {
      host.showFrame(localFrame);
    }
  }

  function highlightStep(strip, active) {
    strip.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    if (!active) return;
    active.setAttribute('aria-pressed', 'true');
    const bounds = strip.getBoundingClientRect(), step = active.getBoundingClientRect();
    if (step.left < bounds.left || step.right > bounds.right) {
      strip.scrollLeft += (step.left + step.right - bounds.left - bounds.right) / 2;
    }
  }

  function pause() {
    if (!player) return;
    cancelAnimationFrame(animation);
    animation = 0;
    byId(player.prefix + 'Play').textContent = 'Play';
  }

  function playSequence() {
    if (!ready() || !player || player.totalFrames < 2) return;
    clearAllMovesSelection();
    if (player.renderedSlot == null) showPosition(player.position);
    let last = performance.now();
    let syncStart = null;
    let anchor = null;
    function anchorNow(clock) {
      syncStart = player.position;
      const phase = syncStart / host.framesPerBeat;
      anchor = window.ThemeSync ? ThemeSync.anchorBeat(clock.beats, phase) : clock.beats;
    }
    const startClock = host.themeClock?.() || null;
    if (startClock) anchorNow(startClock);
    function tick(now) {
      if (!ready()) { pause(); return; }
      const elapsed = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      const clock = host.themeClock?.() || null;
      if (clock) {
        if (anchor == null) anchorNow(clock);
        const pos = clock.beats < anchor
          ? syncStart
          : (syncStart + (clock.beats - anchor) * host.framesPerBeat) % player.totalFrames;
        showPosition(pos);
      } else {
        anchor = null;
        syncStart = null;
        const bpm = player.prefix === 'sim' ? Math.min(240, Math.max(40, Number(byId('simBpm').value) || 113)) : host.bpm;
        showPosition((player.position + elapsed * host.framesPerBeat * bpm / 60) % player.totalFrames);
      }
      animation = requestAnimationFrame(tick);
    }
    byId(player.prefix + 'Play').textContent = 'Pause';
    animation = requestAnimationFrame(tick);
  }

  function jumpTo(index) {
    pause();
    if (player?.steps[index]) showPosition(player.steps[index].offset);
  }

  function renderSequenceList(overrides) {
    const rolesOpen = selectedSequence.startsWith('R:') || byId('comboSequences').querySelector('details')?.open;
    const list = Object.entries(snapshot.sequences);
    const levelButtons = list.filter(([, seq]) => seq.rows).map(([key, seq]) => {
      const cells = seq.rows.map(row => `<span class="${row.finish ? 'sequence-finish' : ''}">${row.label}</span>`).join('');
      return `<button type="button" class="sequence-level" data-sequence="${key}" aria-pressed="${key === selectedSequence}">
        <b>${key}${overrides[key] ? ' *' : ''}</b><span style="grid-column:${seq.rows[0].bar + 2}/span ${seq.rows.length}">${cells}</span></button>`;
    }).join('');
    const roleRows = list.filter(([, seq]) => !seq.rows).map(([key, seq]) => {
      const slots = overrides[key] || seq.slots;
      const title = slots.map(moveName).join(' · ');
      return `<tr><th scope="row"><button type="button" data-sequence="${esc(key)}" aria-pressed="${key === selectedSequence}">
        ${esc(seq.title)}${overrides[key] ? ' *' : ''}</button></th><td>${slots.length}</td>
        <td title="${esc(title)}">${esc(title)}</td></tr>`;
    }).join('');
    byId('comboSequences').innerHTML = `<div class="sequence-grid" aria-label="BAG2 level sequences">
      <div class="sequence-grid-heading"><b>Bar</b>${Array.from({ length: 8 }, (_, i) => `<span>${i + 1}</span>`).join('')}</div>
      ${levelButtons}</div>${roleRows ? `<details class="sequence-reference"${rolesOpen ? ' open' : ''}>
      <summary>Other move sequences</summary><div class="sequence-role-table"><table class="sequence-table">
      <thead><tr><th>Sequence</th><th>Steps</th><th>Moves</th></tr></thead><tbody>${roleRows}</tbody></table></div></details>` : ''}`;
  }

  function renderLevelRows(sequence, slots) {
    const rows = sequence.rows;
    const hasOrigin = rows?.some(row => row.bag1Cell);
    byId('comboFinish').hidden = !rows;
    byId('comboRows').innerHTML = rows ? `<table class="sequence-table">
      <caption>${esc(sequence.title)} · Dance View</caption>
      <thead><tr><th>Bar</th><th>Req</th><th>Move</th><th>Slot</th>${hasOrigin ? '<th>BAG1 origin</th>' : ''}</tr></thead>
      <tbody>${rows.map((r, i) => `<tr${r.finish ? ' class="sequence-finish"' : ''}>
        <td>${r.bar + 1}</td><td>${r.request}</td><th scope="row">${r.label}</th>
        <td>${r.slot ?? '–'}${slots[i] !== r.slot ? ` → ${slots[i] ?? '–'}` : ''}</td>
        ${hasOrigin ? `<td>${r.bag1Cell} · anim ${r.bag1Anim}</td>` : ''}</tr>`).join('')}</tbody></table>`
      : `<p class="sequence-caption">${esc(sequence.title)}</p>`;
  }

  function renderCombo(autoPlay = false) {
    const { overrides, invalid } = currentOverrides();
    const sequence = snapshot.sequences[selectedSequence];
    const { draft, committed } = draftForLevel();
    selectedStep = Math.min(selectedStep, draft.length - 1);
    renderSequenceList(overrides);
    renderLevelRows(sequence, draft);

    const timeline = loadPlayer('combo', [{ title: sequence.title, slots: draft }]);
    let pos = 0;
    byId('comboBlocks').innerHTML = draft.map((slot, i) => {
      const missing = !decoded(slot);
      const jump = missing ? '' : `data-pos="${pos++}"`;
      const edited = isCmdEdited(stepCommandId(sequence, i));
      return stepMarkup(slot, i, `data-combo-step="${i}" draggable="true" ${jump}`, missing, slot !== committed[i], edited ? { edited: true } : null);
    }).join('');

    if (snapshot.sourceOptions == null) {
      const groups = new Map();
      for (let slot = 0; slot < snapshot.original.length; slot++) {
        const motion = decoded(slot);
        if (!motion) continue;
        const role = snapshot.movesBySlot.get(slot)?.role || 'Other';
        if (!groups.has(role)) groups.set(role, []);
        groups.get(role).push(`<option value="${slot}">${slot} · ${esc(moveName(slot))} · ${motion.frames} f</option>`);
      }
      snapshot.sourceOptions = [...groups].map(([role, options]) => `<optgroup label="${esc(role)}">${options.join('')}</optgroup>`).join('');
    }
    byId('comboReplacement').innerHTML = snapshot.sourceOptions;
    const active = byId('comboBlocks').querySelector(`[data-combo-step="${selectedStep}"]`);
    if (active?.dataset.pos != null) showPosition(timeline.steps[Number(active.dataset.pos)].offset);
    else {
      highlightStep(byId('comboBlocks'), active);
      syncWorkbenchToStep(sequence, selectedStep, true);
    }
    byId('comboSimulate').disabled = !timeline.steps.length;
    renderAllMoves();
    updateEditButtons();
    if (invalid.length || timeline.missing || storageIssue) {
      const notes = [storageIssue, invalid.length ? `Saved sequences incompatible with this bank: ${invalid.join(', ')}.` : '',
        timeline.missing ? `${timeline.missing} unavailable step(s) will be skipped in playback.` : ''].filter(Boolean);
      if (!byId('comboMessage').textContent) message('comboMessage', notes.join(' '), 'warn');
    }
    if (autoPlay) playSequence();
  }

  function renderAllMoves() {
    if (!ready()) return;
    const result = allMoves(snapshot.original.length, snapshot.allMoveEntries, slot => decoded(slot)?.frames || 0, byId('allMovesSearch').value);
    byId('allMovesCount').textContent = result.shown === result.total
      ? `${result.total} moves`
      : `${result.shown} of ${result.total} moves shown`;
    const list = byId('allMovesList');
    if (!result.groups.length) {
      list.innerHTML = '<p class="small">No moves match.</p>';
      return;
    }
    list.innerHTML = result.groups.map(({ role, items }) =>
      `<p class="all-moves-group">${esc(role)} <span>${items.length}</span></p>` +
      items.map(item => {
        const edited = isCmdEdited(commandIdForSlot(item.slot));
        return `<button type="button" class="${edited ? 'cmd-edited' : ''}" data-all-slot="${item.slot}" aria-pressed="${allMovesSlot === item.slot}">
        <span class="slot">${String(item.slot).padStart(3, '0')}</span>
        <span class="name">${esc(item.name)}<small>${item.requests.length ? `req ${esc(item.requests.join(', '))}` : 'no request'}${edited ? ' <em class="edited-badge">edited</em>' : ''}</small></span>
        <span class="frames">${item.frames} f</span></button>`;
      }).join('')
    ).join('');
  }

  function playAllMove(slot) {
    const motion = decoded(slot);
    if (!motion) return;
    pause();
    if (player) player.renderedSlot = null;
    document.body.classList.remove('sequence-preview', 'sim-preview');
    allMovesSlot = slot;
    for (const btn of byId('allMovesList').querySelectorAll('[data-all-slot]')) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.allSlot) === slot));
    }
    const entries = snapshot.allMoveEntries.filter(m => m.slot === slot);
    const names = [...new Set(entries.map(m => m.label).filter(Boolean))];
    const reqs = [...new Set(entries.map(m => m.request).filter(r => r != null))];
    host.playMotion(motion, {
      label: `Slot ${slot}${names.length ? ` · ${names.join(' / ')}` : ''}`,
      meta: `${motion.frames} frames${reqs.length ? ` · request ${reqs.join(', ')}` : ''}`,
      loop: true,
      request: reqs[0]
    });
    window.MoveWorkbench?.showCommand?.(commandIdForSlot(slot), names.length ? names.join(' / ') : `Slot ${slot}`);
  }

  function updateEditButtons() {
    if (!ready()) return;
    const { base, committed, draft } = draftForLevel();
    const options = byId('comboReplacement');
    if (decoded(draft[selectedStep])) options.value = draft[selectedStep];
    options.disabled = !options.options.length;
    byId('comboReplace').disabled = options.disabled;
    byId('comboEarlier').disabled = selectedStep <= 0;
    byId('comboLater').disabled = selectedStep >= draft.length - 1;
    byId('comboSave').disabled = byId('comboDiscard').disabled = same(committed, draft);
    byId('comboReset').disabled = same(base, draft) && !currentOverrides().invalid.includes(selectedSequence);
    byId('comboApply').disabled = snapshot.game !== 'bag2' || !Object.keys(currentOverrides().overrides).length;
  }

  function renderSim(autoPlay = false) {
    const shouldPlay = autoPlay || autoPlaySim;
    autoPlaySim = false;
    const { overrides, invalid } = currentOverrides();
    const presetVal = byId('simPreset').value;
    let plan, missingGroups = [];
    if (presetVal === 'sequence' && simSequencePlan) {
      const cmdIds = simSequencePlan.slots.map((_, i) => stepCommandId(simSequencePlan, i));
      plan = [{ title: simSequencePlan.title, slots: simSequencePlan.slots.slice(), cmdIds }];
    } else {
      const preset = Number(presetVal) || 0;
      plan = buildSimulationPlan(snapshot.sequences, overrides, preset).map(group => {
        const seq = snapshot.sequences[group.key];
        const cmdIds = group.slots.map((_, i) => stepCommandId(seq, i));
        return { ...group, cmdIds };
      });
      missingGroups = PRESETS[preset].blocks.map(([title]) => title);
    }
    const timeline = loadPlayer('sim', plan);
    byId('simBlocks').innerHTML = timeline.blocks.map(({ title, start, end }) => `<section class="sequence-group">
      <h3><span>${esc(title)}</span></h3><div>${timeline.steps.slice(start, end).map((step, i) =>
        stepMarkup(step.slot, i, `data-pos="${start + i}"`, false, false, simCmdInfo(step.cmdId))).join('')}</div></section>`).join('');
    const visibleGroups = new Set(timeline.blocks.map(b => b.title));
    missingGroups = missingGroups.filter(title => !visibleGroups.has(title));
    const notes = [invalid.length ? `Ignored incompatible saved sequences: ${invalid.join(', ')}.` : '',
      missingGroups.length ? `No playable clips for: ${missingGroups.join(', ')}.` : '',
      timeline.missing ? `Skipped ${timeline.missing} unavailable step(s).` : ''].filter(Boolean);
    message('simMessage', notes.join(' '), notes.length ? 'warn' : '');
    byId('simRun').disabled = !timeline.steps.length;
    if (!timeline.steps.length) updateSimActiveInputs(null);
    showPosition(0);
    if (shouldPlay) playSequence();
  }

  function renderActiveTab() {
    wireWorkbench();
    if (!ready()) return;
    if (activeTab === 'tabCommands') renderCombo();
    if (activeTab === 'tabSim') renderSim();
  }

  function reorder(from, to) {
    const { draft } = draftForLevel();
    if (from === to || from < 0 || to < 0 || to >= draft.length) return;
    const slots = draft.slice();
    slots.splice(to, 0, ...slots.splice(from, 1));
    selectedStep = to;
    markDraft(slots);
    renderCombo();
    byId('comboBlocks').querySelector(`[data-combo-step="${to}"]`).focus({ preventScroll: true });
  }

  function saveSequence() {
    const { base, draft } = draftForLevel();
    const next = { ...saved, [snapshot.key]: { ...saved[snapshot.key] } };
    if (same(base, draft)) delete next[snapshot.key][selectedSequence];
    else next[snapshot.key][selectedSequence] = draft.slice();
    if (!Object.keys(next[snapshot.key]).length) delete next[snapshot.key];
    try {
      persist(next);
      drafts.get(snapshot.key)?.delete(selectedSequence);
      storageIssue = '';
      message('comboMessage', 'Sequence saved for this dancer and costume.', 'ok');
      renderCombo();
    } catch (error) {
      message('comboMessage', `Could not save sequence: ${error.message}`, 'error');
    }
  }

  function applySaved() {
    const report = (text, kind) => {
      message('comboMessage', text, kind);
      host.status(text, kind);
    };
    const { overrides, invalid } = currentOverrides();
    const copies = new Map();
    for (const [key, slots] of Object.entries(overrides)) {
      const sequence = snapshot.sequences[key];
      for (const [i, source] of slots.entries()) {
        const target = sequence.slots[i];
        if (source === target) continue;
        const request = sequence.rows?.[i]?.request;
        const label = request == null ? `${sequence.title}, step ${i + 1}` : `Request ${request}`;
        if (target == null || !snapshot.original[target] || !decoded(source)) {
          report(`${label} has no compatible source and target slot in this bank.`, 'error');
          return;
        }
        if (copies.has(target) && copies.get(target).index !== source) {
          report(`${label} conflicts with ${copies.get(target).label}: both change slot ${target}.`, 'error');
          return;
        }
        copies.set(target, { type: 'copy', slot: target, index: source, source: null, label });
      }
    }
    const lastChanges = new Map();
    for (const step of host.edits) {
      if (step.type === 'swap') {
        lastChanges.delete(step.a);
        lastChanges.delete(step.b);
      } else {
        lastChanges.set(step.slot, step);
      }
    }
    // The edit engine copies from the original bank. Free space with smaller
    // copies first, so reversing a pair of different-sized clips can fit.
    const delta = step => snapshot.original[step.index].length - host.clips[step.slot].length;
    const steps = [...copies.values()].filter(step => {
      const previous = lastChanges.get(step.slot);
      return previous?.type !== 'copy' || previous.index !== step.index || previous.source !== null;
    }).sort((a, b) => delta(a) - delta(b));
    if (!steps.length) { report('No new saved changes to apply.', 'ok'); return; }
    const result = host.applySteps(steps.map(({ type, slot, index, source }) => ({ type, slot, index, source })));
    if (result.ok) {
      const note = invalid.length ? ` Skipped incompatible saved sequences: ${invalid.join(', ')}.` : '';
      report(`${result.message} Download BUST2.BIN in Game data.${note}`, invalid.length ? 'warn' : 'ok');
    } else {
      const failed = copies.get(result.step?.slot);
      const where = failed ? `${failed.label} (slot ${failed.slot} ← clip ${failed.index}, row ${result.row}): ` : '';
      report(`${where}${result.message}. No changes were applied.`, 'error');
    }
  }

  async function importConfig(file) {
    if (!file) return;
    try {
      const incoming = parseConfig(JSON.parse(await file.text()));
      const next = { ...saved };
      for (const [scope, sequences] of Object.entries(incoming)) next[scope] = { ...next[scope], ...sequences };
      persist(next);
      storageIssue = '';
      const count = Object.values(incoming).reduce((n, sequences) => n + Object.keys(sequences).length, 0);
      const invalid = ready() ? currentOverrides().invalid : [];
      message('comboMessage', `Imported ${count} sequence(s).${invalid.length ?
        ` Incompatible with this bank: ${invalid.join(', ')}.` : ''}`, invalid.length ? 'warn' : 'ok');
      renderActiveTab();
    } catch (error) {
      message('comboMessage', `Could not import commands: ${error.message}`, 'error');
    }
  }

  function exportConfig() {
    const content = JSON.stringify({ schema: CONFIG_SCHEMA, scopes: saved }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'BAG2CE_combo_config.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message('comboMessage', 'Exported saved command sequences.', 'ok');
  }

  const wire = (id, type, f) => byId(id).addEventListener(type, f);
  const click = (id, f) => wire(id, 'click', event => { if (ready()) f(event); });
  click('comboSequences', event => {
    const button = event.target.closest('[data-sequence]');
    if (!button) return;
    selectedSequence = button.dataset.sequence;
    selectedStep = 0;
    message('comboMessage', '');
    renderCombo(true);
    byId('comboSequences').querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
  });
  click('comboBlocks', event => {
    const button = event.target.closest('[data-combo-step]');
    if (!button) return;
    if (button.dataset.pos != null) {
      jumpTo(Number(button.dataset.pos));
      syncSelectedStep();
    } else {
      pause();
      player.index = -1;
      selectedStep = Number(button.dataset.comboStep);
      highlightStep(byId('comboBlocks'), button);
      updateEditButtons();
      syncWorkbenchToStep(snapshot.sequences[selectedSequence], selectedStep);
    }
  });
  wire('comboBlocks', 'dragstart', event => {
    const button = event.target.closest('[data-combo-step]');
    if (!button) return;
    pause();
    dragStep = Number(button.dataset.comboStep);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(STEP_MIME, String(dragStep));
  });
  wire('comboBlocks', 'dragover', event => {
    if (dragStep != null && event.target.closest('[data-combo-step]')) event.preventDefault();
  });
  wire('comboBlocks', 'drop', event => {
    const button = event.target.closest('[data-combo-step]');
    if (!button || dragStep == null || !ready()) return;
    event.preventDefault();
    reorder(dragStep, Number(button.dataset.comboStep));
    dragStep = null;
  });
  wire('comboBlocks', 'dragend', () => { dragStep = null; });
  click('comboReplace', () => {
    const slot = Number(byId('comboReplacement').value);
    if (!decoded(slot)) return;
    const slots = draftForLevel().draft.slice();
    slots[selectedStep] = slot;
    markDraft(slots);
    renderCombo();
  });
  click('comboEarlier', () => reorder(selectedStep, selectedStep - 1));
  click('comboLater', () => reorder(selectedStep, selectedStep + 1));
  click('comboSave', saveSequence);
  click('comboDiscard', () => {
    drafts.get(snapshot.key)?.delete(selectedSequence);
    message('comboMessage', 'Discarded unsaved changes.');
    renderCombo();
  });
  click('comboReset', () => {
    const { base } = draftForLevel();
    if (currentOverrides().invalid.includes(selectedSequence)) {
      markDraft(base);
      saveSequence();
    } else {
      markDraft(base);
      renderCombo();
    }
  });
  click('comboApply', applySaved);
  wire('comboExport', 'click', exportConfig);
  wire('comboImport', 'change', event => {
    importConfig(event.target.files[0]);
    event.target.value = '';
  });
  wire('allMovesSearch', 'input', () => { if (ready()) renderAllMoves(); });
  click('allMovesList', event => {
    const button = event.target.closest('[data-all-slot]');
    if (button) playAllMove(Number(button.dataset.allSlot));
  });
  wire('simBpm', 'input', () => {
    if (window.ThemeSync && ThemeSync.enabled) ThemeSync.setEnabled(false);
  });
  click('comboSimulate', () => {
    const sequence = snapshot.sequences[selectedSequence];
    const { draft } = draftForLevel();
    const label = selectedSequence.startsWith('L') ? selectedSequence : sequence.title;
    simSequencePlan = { key: selectedSequence, label, title: sequence.title, slots: draft.slice(), rows: sequence.rows || null, origSlots: sequence.slots.slice() };
    const presetSelect = byId('simPreset');
    let opt = presetSelect.querySelector('option[value="sequence"]');
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'sequence';
      presetSelect.append(opt);
    }
    opt.textContent = `This sequence (${label})`;
    presetSelect.value = 'sequence';
    autoPlaySim = true;
    const simTab = document.querySelector('[data-tab="tabSim"]');
    if (simTab && activeTab !== 'tabSim') simTab.click();
    else renderSim(true);
  });
  click('simRun', () => renderSim(true));
  wire('simPreset', 'change', () => { if (ready()) renderSim(); });
  wire('simMode', 'change', () => { if (ready() && activeTab === 'tabSim') refreshEditedBadges(); });
  click('simBlocks', event => {
    const button = event.target.closest('[data-pos]');
    if (button) jumpTo(Number(button.dataset.pos));
  });

  for (const prefix of ['combo', 'sim']) {
    click(prefix + 'Play', () => { if (animation) { pause(); syncSelectedStep(); } else playSequence(); });
    wire(prefix + 'Frame', 'input', event => {
      pause();
      showPosition(Number(event.target.value));
      syncSelectedStep();
    });
  }

  host.on('archive', () => { syncedStep = ''; dropSequencePlan(); });   // another disc: its slots can differ
  host.on('dancer', () => {
    if (snapshot?.dancer !== host.dancer || snapshot?.costume !== host.costume) message('comboMessage', '');
    refreshDancer();
  });
  // A clip chosen elsewhere ("Play its dance") takes the preview over from a playing sequence.
  host.on('clip', () => {
    if (player?.renderedSlot == null && allMovesSlot == null) return;
    pause();
    if (player) player.renderedSlot = null;
    clearAllMovesSelection();
    document.body.classList.remove('sequence-preview', 'sim-preview');
  });
  document.addEventListener('moveviewer:tab', event => {
    const restore = (player?.renderedSlot != null || allMovesSlot != null) ? host.clip : null;
    activeTab = event.detail;
    resetPlayer();
    if (activeTab === 'tabMoves' && restore != null) host.selectClip(restore);
    else renderActiveTab();
  });
  // The sequence owns the shared preview while its transport is on screen.
  document.addEventListener('keydown', event => {
    if (player?.renderedSlot == null || !ready() || event.target.closest('input, select, textarea')) return;
    if (event.code === 'Space') {
      event.stopPropagation();
      if (event.target.closest('button, summary, a')) return;
      event.preventDefault();
      if (animation) { pause(); syncSelectedStep(); } else playSequence();
    } else if (event.key === ',' || event.key === '.') {
      event.stopPropagation();
      pause();
      const step = event.key === '.' ? 1 : -1;
      showPosition(Math.max(0, Math.min(player.totalFrames - 1, Math.floor(player.position) + step)));
      syncSelectedStep();
    }
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    wireWorkbench();
    const tab = new URLSearchParams(location.search).get('tab');
    if (tab === 'commands' || tab === 'combos' || tab === 'sim') {
      document.querySelector(`[data-tab="${tab === 'sim' ? 'tabSim' : 'tabCommands'}"]`).click();
    }
  });
})();
