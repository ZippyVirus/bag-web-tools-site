/*
 * Bust a Groove 2 (PS1) Stage Editor model (DOM-free).
 *
 * Holds one stage's camera shots and event timing tables, validates every edit
 * through BAG2StageCamera and BAG2StageEvents, enforces the original camera
 * byte budget, tracks undo/redo history and grouped drag edits, and builds
 * minimal child updates for BUST2.BIN.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(
    isNode ? require('./stage-camera.js') : root.BAG2StageCamera,
    isNode ? require('./stage-events.js') : root.BAG2StageEvents,
    isNode ? require('./bag2-archive-edit.js') : root.BAG2ArchiveEdit
  );
  if (isNode) module.exports = api;
  else root.StageEditorModel = api;
})(globalThis, function (StageCamera, StageEvents, ArchiveEdit) {
  'use strict';

  const GROUP_NAMES = Object.freeze([
    'Opening',
    'Dance',
    'Long solo',
    'Short solo',
    'Result',
    'Event',
    'Other'
  ]);
  const EVENT_NAMES = Object.freeze([
    'First hype level',
    'Second hype level',
    'Hype voice'
  ]);
  const MAX_UNDO = 200;
  const JSON_VERSION = 1;
  const ALLOWED_JSON_KEYS = new Set(['version', 'kind', 'shots', 'events']);
  const ALLOWED_SHOT_KEYS = new Set(['format', 'lens', 'target', 'keys']);
  const ALLOWED_KEY_KEYS = new Set(['eye', 'target', 'roll']);
  const ALLOWED_EVENT_KEYS = new Set(['cues', 'effects', 'hold']);

  function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function hasOnlyAllowedKeys(obj, allowed) {
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      if (!allowed.has(keys[i])) return false;
    }
    return true;
  }

  function normZero(value) {
    return value === 0 ? 0 : value;
  }

  function round0(value) {
    return normZero(Math.round(value));
  }

  function cloneVec3(vec) {
    return [vec[0], vec[1], vec[2]];
  }

  function sameVec3(a, b) {
    if (a === null && b === null) return true;
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }

  function cloneKey(key) {
    return {
      eye: cloneVec3(key.eye),
      target: key.target === null ? null : cloneVec3(key.target),
      roll: key.roll === null ? null : key.roll
    };
  }

  function clonePath(path) {
    return {
      format: path.format,
      lens: path.lens,
      target: path.target === null ? null : cloneVec3(path.target),
      keys: path.keys.map(cloneKey),
      pad: path.pad instanceof Uint8Array ? path.pad.slice() : new Uint8Array(0)
    };
  }

  function cloneList(list) {
    return {
      paths: list.paths.map(clonePath),
      tail: list.tail instanceof Uint8Array ? list.tail.slice() : new Uint8Array(0)
    };
  }

  function cloneEventsData(ev) {
    if (ev === null) return null;
    return {
      counts: ev.counts.slice(),
      cues: ev.cues.slice(),
      effects: ev.effects.slice(),
      hold: ev.hold.slice()
    };
  }

  function cloneState(state) {
    return {
      camera: cloneList(state.camera),
      events: cloneEventsData(state.events)
    };
  }

  function sameNumberArray(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function samePathContent(a, b) {
    if (a.format !== b.format || a.lens !== b.lens) return false;
    if (!sameVec3(a.target, b.target)) return false;
    if (a.keys.length !== b.keys.length) return false;
    for (let i = 0; i < a.keys.length; i++) {
      const ka = a.keys[i];
      const kb = b.keys[i];
      if (!sameVec3(ka.eye, kb.eye)) return false;
      if (!sameVec3(ka.target, kb.target)) return false;
      if (ka.roll !== kb.roll) return false;
    }
    return true;
  }

  function sameEventsContent(a, b) {
    if (a === null && b === null) return true;
    if (a === null || b === null) return false;
    return (
      sameNumberArray(a.cues, b.cues) &&
      sameNumberArray(a.effects, b.effects) &&
      sameNumberArray(a.hold, b.hold)
    );
  }

  function measureListBytes(list) {
    let total = 4; // ending u32 0
    for (let i = 0; i < list.paths.length; i++) {
      const path = list.paths[i];
      const header = (path.format & 1) !== 0 ? 4 : 10;
      const stride = 6 + ((path.format & 1) !== 0 ? 6 : 0) + ((path.format & 2) !== 0 ? 2 : 0);
      const used = header + path.keys.length * stride;
      const padLen =
        path.pad instanceof Uint8Array && (used + path.pad.length) % 4 === 0
          ? path.pad.length
          : ((used + 3) & ~3) - used;
      total += 4 + used + padLen;
    }
    if (list.tail instanceof Uint8Array) {
      total += list.tail.length;
    }
    return total;
  }

  function normalizeSlotNames(slotNames) {
    if (!Array.isArray(slotNames)) return [];
    const out = [];
    for (let i = 0; i < slotNames.length; i++) {
      const entry = slotNames[i];
      if (!entry || typeof entry !== 'object') continue;
      if (!Number.isInteger(entry.from) || !Number.isInteger(entry.to)) continue;
      const group = typeof entry.group === 'string' && entry.group.trim() ? entry.group.trim() : 'Other';
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null;
      out.push({ from: entry.from, to: entry.to, group, name });
    }
    return out;
  }

  function slotMetaFor(index, slotRules) {
    for (let i = 0; i < slotRules.length; i++) {
      const rule = slotRules[i];
      if (index >= rule.from && index <= rule.to) {
        const local = index - rule.from + 1;
        const single = rule.from === rule.to;
        let name;
        if (rule.name) {
          name = single ? rule.name : `${rule.name} ${local}`;
        } else if (rule.group === 'Other') {
          name = `Shot ${index}`;
        } else {
          name = single ? rule.group : `${rule.group} ${local}`;
        }
        return { group: rule.group, name };
      }
    }
    return { group: 'Other', name: `Shot ${index}` };
  }

  function resolveRowAndChild(options) {
    const { exe, kind } = options;
    const stageInfo = kind >= 0 && kind < StageEvents.STAGES.length ? StageEvents.STAGES[kind] : null;

    let row = Number.isInteger(options.row) ? options.row : null;
    if (row === null && exe instanceof Uint8Array) {
      try {
        const rows = StageEvents.stageRows(exe);
        if (kind >= 0 && kind < rows.length) row = rows[kind];
      } catch (_) {
        // Fall back to known stage table when exe is from another program or too short.
      }
    }
    if (row === null && stageInfo) {
      row = stageInfo.row;
    }
    if (row === null) {
      throw new Error(`Stage ${kind} does not have a known row number.`);
    }

    let cameraChild = Number.isInteger(options.cameraChild) ? options.cameraChild : null;
    if (cameraChild === null && stageInfo) {
      cameraChild = stageInfo.cameraChild;
    }
    if (cameraChild === null) {
      throw new Error(`Stage ${kind} does not have a known camera list slot.`);
    }

    return { row, cameraChild };
  }

  function extractChildren(rowData) {
    if (rowData instanceof Uint8Array) {
      if (!ArchiveEdit || typeof ArchiveEdit.parseDfs !== 'function') {
        throw new Error('Archive reader is not loaded to unpack the stage row.');
      }
      try {
        return ArchiveEdit.parseDfs(rowData).children;
      } catch (err) {
        throw new Error(`Could not unpack stage row: ${err.message}`);
      }
    }
    if (rowData && Array.isArray(rowData.children)) {
      return rowData.children;
    }
    if (Array.isArray(rowData)) {
      return rowData;
    }
    throw new Error('Stage row did not return readable stage data.');
  }

  function buildEventsView(ev) {
    if (ev === null) return null;
    const byEvent = [];
    let offset = 0;
    for (let i = 0; i < 3; i++) {
      const count = ev.counts[i];
      const cues = [];
      const effects = [];
      for (let k = 0; k < count; k++) {
        cues.push(StageEvents.beats(ev.cues[offset + k]));
        effects.push(StageEvents.beats(ev.effects[offset + k]));
      }
      byEvent.push({
        index: i,
        name: EVENT_NAMES[i],
        count,
        cues,
        effects,
        hold: StageEvents.beats(ev.hold[i])
      });
      offset += count;
    }
    return {
      counts: ev.counts.slice(),
      cues: ev.cues.slice(),
      effects: ev.effects.slice(),
      hold: ev.hold.slice(),
      byEvent
    };
  }

  function open(options) {
    if (!options || typeof options !== 'object') {
      throw new Error('Stage options are required to open a stage.');
    }
    const { exe, readRow, kind } = options;
    if (!Number.isInteger(kind) || kind < 0) {
      throw new Error('Stage kind must be a whole number.');
    }
    if (typeof readRow !== 'function') {
      throw new Error('A readRow function is required to open a stage.');
    }

    const { row, cameraChild } = resolveRowAndChild(options);

    let rowData;
    try {
      rowData = readRow(row);
    } catch (err) {
      throw new Error(`Could not read stage row ${row}: ${err.message}`);
    }

    const children = extractChildren(rowData);
    const camBytes = children[cameraChild];
    if (!(camBytes instanceof Uint8Array)) {
      throw new Error(`Camera list is missing from stage row ${row}.`);
    }

    let parsedCamera;
    try {
      parsedCamera = StageCamera.parseList(camBytes);
    } catch (err) {
      throw new Error(`Could not read the camera list: ${err.message}`);
    }

    const originalCamBytes = camBytes.slice();
    const originalBytesLimit = originalCamBytes.length;
    const originalCamera = cloneList(parsedCamera);

    // Events are optional: when unreadable, keep camera open and report a plain reason.
    const overlay = children[0];
    let eventMeta = null;
    let originalOverlayBytes = null;
    let originalEvents = null;
    let eventsReason = null;

    const eventPointers = options.eventPointers || null;
    if (typeof options.eventsReason === 'string' && options.eventsReason.trim()) {
      eventsReason = options.eventsReason.trim();
    } else if (!eventPointers && kind >= 1000) {
      eventsReason = 'Stage events are not available for this stage.';
    } else if (!eventPointers && !(exe instanceof Uint8Array)) {
      eventsReason = 'No game program was provided, so stage events cannot be read.';
    } else if (!(overlay instanceof Uint8Array)) {
      eventsReason = 'Stage code is missing, so stage events cannot be read.';
    } else {
      try {
        const evRes = StageEvents.readEvents(
          eventPointers ? { overlay, pointers: eventPointers } : { exe, overlay, kind }
        );
        if (evRes && evRes.events === null) {
          eventsReason = evRes.reason || 'Stage events could not be read.';
        } else if (evRes && Array.isArray(evRes.counts)) {
          eventMeta = evRes;
          originalOverlayBytes = overlay.slice();
          originalEvents = {
            counts: evRes.counts.slice(),
            cues: evRes.cues.slice(),
            effects: evRes.effects.slice(),
            hold: evRes.hold.slice()
          };
        } else {
          eventsReason = 'Stage events could not be read.';
        }
      } catch (err) {
        eventsReason = err && err.message ? err.message : 'Stage events could not be read.';
      }
    }

    const slotRules = normalizeSlotNames(options.slotNames);

    let state = {
      camera: cloneList(originalCamera),
      events: cloneEventsData(originalEvents)
    };
    const undoStack = [];
    const redoStack = [];
    let tx = null;
    const subscribers = new Set();

    function notify(liveOnly) {
      const list = Array.from(subscribers);
      for (let i = 0; i < list.length; i++) {
        const sub = list[i];
        if (!liveOnly || sub.live) {
          sub.fn();
        }
      }
    }

    function requireShotIndex(index, label) {
      if (!Number.isInteger(index) || index < 0 || index >= state.camera.paths.length) {
        throw new RangeError(`${label || 'Shot'} ${index} does not exist.`);
      }
    }

    function requireKeyIndex(path, key) {
      if (!Number.isInteger(key) || key < 0 || key >= path.keys.length) {
        throw new RangeError(`Key ${key} does not exist in this shot.`);
      }
    }

    function requireNoTx() {
      if (tx !== null) {
        throw new Error('Finish or cancel the current edit group first.');
      }
    }

    // Some of the game's own shots have one key. That is fine as long as the shot keeps that one key.
    function cameraProblems(camera, options) {
      return StageCamera.checkList(camera, options).filter(p => !(
        p.path !== null && p.key === null && /at least \d+ points/.test(p.text) &&
        camera.paths[p.path].keys.length === 1 && originalCamera.paths[p.path].keys.length === 1
      ));
    }

    function checkCandidateCamera(candidateCamera, touchedPaths) {
      // Check codec rules first (without maxBytes so we can format the size message with missing bytes).
      const problems = cameraProblems(candidateCamera);

      if (problems.length > 0) {
        const err = new Error(problems.map(p => p.text).join(' '));
        err.problems = problems.slice();
        throw err;
      }

      const used = measureListBytes(candidateCamera);
      if (used > originalBytesLimit) {
        const missing = used - originalBytesLimit;
        const unit = missing === 1 ? 'byte' : 'bytes';
        const msg = `Not enough space in the camera list: need ${missing} more ${unit} (${used} of ${originalBytesLimit} bytes).`;
        const err = new Error(msg);
        err.missingBytes = missing;
        err.problems = [{ path: null, key: null, text: msg }];
        throw err;
      }
    }

    function normalizeRestoredPads(candidateCamera) {
      for (let i = 0; i < candidateCamera.paths.length; i++) {
        if (samePathContent(candidateCamera.paths[i], originalCamera.paths[i])) {
          candidateCamera.paths[i].pad = originalCamera.paths[i].pad.slice();
        }
      }
    }

    function applyNextState(nextState, label) {
      const before = cloneState(state);
      state = nextState;
      if (tx !== null) {
        tx.dirty = true;
        notify(true);
        return;
      }
      undoStack.push({ before, after: cloneState(state), label });
      if (undoStack.length > MAX_UNDO) {
        undoStack.shift();
      }
      redoStack.length = 0;
      notify(false);
    }

    function editCamera(label, touchedIndices, mutator) {
      const nextCamera = cloneList(state.camera);
      mutator(nextCamera);
      normalizeRestoredPads(nextCamera);
      checkCandidateCamera(nextCamera, touchedIndices ? new Set(touchedIndices) : null);
      applyNextState({ camera: nextCamera, events: cloneEventsData(state.events) }, label);
    }

    function editEvents(label, mutator) {
      if (state.events === null) {
        throw new Error(eventsReason || 'This stage has no editable events.');
      }
      const nextEvents = cloneEventsData(state.events);
      mutator(nextEvents);
      const problems = StageEvents.checkEvents(nextEvents, nextEvents.counts);
      if (problems.length > 0) {
        const err = new Error(problems.join(' '));
        err.problems = problems.slice();
        throw err;
      }
      applyNextState({ camera: cloneList(state.camera), events: nextEvents }, label);
    }

    function groups() {
      const allProblems = cameraProblems(state.camera, { maxBytes: originalBytesLimit });
      const byShotProblems = new Map();
      for (let i = 0; i < allProblems.length; i++) {
        const p = allProblems[i];
        if (p.path !== null) {
          if (!byShotProblems.has(p.path)) byShotProblems.set(p.path, []);
          byShotProblems.get(p.path).push({ path: p.path, key: p.key, text: p.text });
        }
      }

      const bucketMap = new Map();
      for (let i = 0; i < state.camera.paths.length; i++) {
        const path = state.camera.paths[i];
        const meta = slotMetaFor(i, slotRules);
        if (!bucketMap.has(meta.group)) bucketMap.set(meta.group, []);
        bucketMap.get(meta.group).push({
          index: i,
          name: meta.name,
          keys: path.keys.length,
          edited: !samePathContent(path, originalCamera.paths[i]),
          problems: byShotProblems.get(i) || []
        });
      }

      const ordered = [];
      for (let i = 0; i < GROUP_NAMES.length; i++) {
        const name = GROUP_NAMES[i];
        if (bucketMap.has(name)) {
          ordered.push({ name, shots: bucketMap.get(name) });
          bucketMap.delete(name);
        }
      }
      for (const [name, shots] of bucketMap.entries()) {
        ordered.push({ name, shots });
      }
      return ordered;
    }

    function shot(index) {
      requireShotIndex(index);
      return clonePath(state.camera.paths[index]);
    }

    function sample(index, t) {
      requireShotIndex(index);
      return StageCamera.sample(state.camera.paths[index], t);
    }

    function setKey(index, key, patch) {
      requireShotIndex(index);
      if (!patch || typeof patch !== 'object') {
        throw new Error('Key changes must be an object.');
      }
      editCamera(`Edit key ${key} of shot ${index}`, [index], nextCamera => {
        const path = nextCamera.paths[index];
        requireKeyIndex(path, key);
        const k = path.keys[key];
        if (Object.prototype.hasOwnProperty.call(patch, 'eye') && patch.eye !== undefined) {
          k.eye = Array.isArray(patch.eye) ? patch.eye.slice() : patch.eye;
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'target') && patch.target !== undefined) {
          k.target = Array.isArray(patch.target) ? patch.target.slice() : patch.target;
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'roll') && patch.roll !== undefined) {
          k.roll = patch.roll;
        }
      });
    }

    function setLens(index, value) {
      requireShotIndex(index);
      editCamera(`Set lens of shot ${index}`, [index], nextCamera => {
        nextCamera.paths[index].lens = value;
      });
    }

    function addKey(index, at) {
      requireShotIndex(index);
      editCamera(`Add key to shot ${index}`, [index], nextCamera => {
        const path = nextCamera.paths[index];
        if (!Number.isInteger(at) || at < 0 || at > path.keys.length) {
          throw new RangeError(`Insert position ${at} is out of range for this shot.`);
        }
        const t = path.keys.length > 0 ? at / path.keys.length : 0;
        const sampled = StageCamera.sample(path, t);
        const hasKeyTarget = (path.format & 1) !== 0;
        const hasRoll = (path.format & 2) !== 0;
        const newKey = {
          eye: [round0(sampled.eye[0]), round0(sampled.eye[1]), round0(sampled.eye[2])],
          target: hasKeyTarget
            ? [round0(sampled.target[0]), round0(sampled.target[1]), round0(sampled.target[2])]
            : null,
          roll: hasRoll ? round0(sampled.roll) : null
        };
        path.keys.splice(at, 0, newKey);
        path.pad = new Uint8Array(0);
      });
    }

    function removeKey(index, key) {
      requireShotIndex(index);
      editCamera(`Remove key ${key} from shot ${index}`, [index], nextCamera => {
        const path = nextCamera.paths[index];
        requireKeyIndex(path, key);
        path.keys.splice(key, 1);
        path.pad = new Uint8Array(0);
      });
    }

    function spread(index) {
      requireShotIndex(index);
      editCamera(`Spread keys of shot ${index}`, [index], nextCamera => {
        const path = nextCamera.paths[index];
        nextCamera.paths[index] = StageCamera.spread(path, 0, path.keys.length - 1);
      });
    }

    function reverse(index) {
      requireShotIndex(index);
      editCamera(`Reverse shot ${index}`, [index], nextCamera => {
        nextCamera.paths[index].keys.reverse();
      });
    }

    function copyShot(from, to) {
      requireShotIndex(from, 'Source shot');
      requireShotIndex(to, 'Destination shot');
      editCamera(`Copy shot ${from} to shot ${to}`, [to], nextCamera => {
        nextCamera.paths[to] = clonePath(nextCamera.paths[from]);
      });
    }

    function moveShot(index, dx, dy, dz) {
      requireShotIndex(index);
      editCamera(`Move shot ${index}`, [index], nextCamera => {
        const path = nextCamera.paths[index];
        const hasKeyTarget = (path.format & 1) !== 0;
        if (!hasKeyTarget) {
          path.target = [path.target[0] + dx, path.target[1] + dy, path.target[2] + dz];
        }
        for (let i = 0; i < path.keys.length; i++) {
          const k = path.keys[i];
          k.eye = [k.eye[0] + dx, k.eye[1] + dy, k.eye[2] + dz];
          if (hasKeyTarget) {
            k.target = [k.target[0] + dx, k.target[1] + dy, k.target[2] + dz];
          }
        }
      });
    }

    function setTarget(index, xyz) {
      requireShotIndex(index);
      const current = state.camera.paths[index];
      if ((current.format & 1) !== 0) {
        throw new Error('This shot has a target on each key, not a fixed target.');
      }
      editCamera(`Set target of shot ${index}`, [index], nextCamera => {
        nextCamera.paths[index].target = Array.isArray(xyz) ? xyz.slice() : xyz;
      });
    }

    function restoreShot(index) {
      requireShotIndex(index);
      editCamera(`Restore shot ${index}`, [index], nextCamera => {
        nextCamera.paths[index] = clonePath(originalCamera.paths[index]);
      });
    }

    function restoreAll() {
      applyNextState(
        {
          camera: cloneList(originalCamera),
          events: cloneEventsData(originalEvents)
        },
        'Restore all'
      );
    }

    function eventOffsetAndCheck(event, n, checkCueIndex) {
      if (!Number.isInteger(event) || event < 0 || event >= 3) {
        throw new RangeError('Event must be 0, 1, or 2.');
      }
      if (!checkCueIndex) return 0;
      const counts = state.events.counts;
      const count = counts[event];
      if (!Number.isInteger(n) || n < 0 || n >= count) {
        throw new RangeError(`Cue ${n} does not exist in event ${event}.`);
      }
      let offset = 0;
      for (let i = 0; i < event; i++) offset += counts[i];
      return offset + n;
    }

    function beatsToTicks(beatsValue) {
      if (typeof beatsValue !== 'number' || !Number.isFinite(beatsValue)) {
        throw new Error('Beats must be a valid number.');
      }
      return StageEvents.fromBeats(beatsValue);
    }

    function setCue(event, n, beatsValue) {
      editEvents(`Set cue ${n} of event ${event}`, nextEvents => {
        const idx = eventOffsetAndCheck(event, n, true);
        nextEvents.cues[idx] = beatsToTicks(beatsValue);
      });
    }

    function setEffectCue(event, n, beatsValue) {
      editEvents(`Set effect cue ${n} of event ${event}`, nextEvents => {
        const idx = eventOffsetAndCheck(event, n, true);
        nextEvents.effects[idx] = beatsToTicks(beatsValue);
      });
    }

    function setHold(event, beatsValue) {
      editEvents(`Set hold of event ${event}`, nextEvents => {
        eventOffsetAndCheck(event, 0, false);
        nextEvents.hold[event] = beatsToTicks(beatsValue);
      });
    }

    function begin(label) {
      if (tx !== null) {
        throw new Error('An edit group is already open.');
      }
      tx = {
        label: typeof label === 'string' && label.trim() ? label.trim() : 'Edit',
        before: cloneState(state),
        dirty: false
      };
    }

    function commit() {
      if (tx === null) {
        throw new Error('No edit group is open.');
      }
      const finished = tx;
      tx = null;
      if (!finished.dirty) return;
      undoStack.push({
        before: finished.before,
        after: cloneState(state),
        label: finished.label
      });
      if (undoStack.length > MAX_UNDO) {
        undoStack.shift();
      }
      redoStack.length = 0;
      notify(false);
    }

    function cancel() {
      if (tx === null) {
        throw new Error('No edit group is open.');
      }
      const aborted = tx;
      tx = null;
      state = aborted.before;
      if (aborted.dirty) {
        notify(true);
      }
    }

    function canUndo() {
      return undoStack.length > 0;
    }

    function canRedo() {
      return redoStack.length > 0;
    }

    function undoLabel() {
      return undoStack.length > 0 ? undoStack[undoStack.length - 1].label : null;
    }

    function undo() {
      requireNoTx();
      if (undoStack.length === 0) return false;
      const step = undoStack.pop();
      state = cloneState(step.before);
      redoStack.push(step);
      notify(false);
      return true;
    }

    function redo() {
      requireNoTx();
      if (redoStack.length === 0) return false;
      const step = redoStack.pop();
      state = cloneState(step.after);
      undoStack.push(step);
      notify(false);
      return true;
    }

    function size() {
      const used = measureListBytes(state.camera);
      return {
        used,
        original: originalBytesLimit,
        free: originalBytesLimit - used
      };
    }

    function build() {
      const changes = [];
      if (state.events !== null && eventMeta !== null && originalOverlayBytes !== null) {
        const overlayBytes = StageEvents.writeEvents(originalOverlayBytes, eventMeta, state.events);
        if (!sameBytes(overlayBytes, originalOverlayBytes)) {
          changes.push({ child: 0, bytes: overlayBytes });
        }
      }
      const camBytes = StageCamera.encodeList(state.camera, { maxBytes: originalBytesLimit });
      if (!sameBytes(camBytes, originalCamBytes)) {
        changes.push({ child: cameraChild, bytes: camBytes });
      }
      return { row, changes };
    }

    function changed() {
      return build().changes.length > 0;
    }

    function problems() {
      const out = cameraProblems(state.camera, { maxBytes: originalBytesLimit }).map(p => ({
        path: p.path,
        key: p.key,
        text: p.text
      }));
      if (state.events !== null) {
        const evProblems = StageEvents.checkEvents(state.events, state.events.counts);
        for (let i = 0; i < evProblems.length; i++) {
          out.push({ path: null, key: null, text: evProblems[i] });
        }
      }
      return out;
    }

    function toJSON() {
      const shots = {};
      for (let i = 0; i < state.camera.paths.length; i++) {
        const path = state.camera.paths[i];
        if (!samePathContent(path, originalCamera.paths[i])) {
          shots[String(i)] = {
            format: path.format,
            lens: path.lens,
            target: path.target === null ? null : cloneVec3(path.target),
            keys: path.keys.map(cloneKey)
          };
        }
      }
      const out = {
        version: JSON_VERSION,
        kind,
        shots
      };
      if (state.events !== null && !sameEventsContent(state.events, originalEvents)) {
        out.events = {
          cues: state.events.cues.slice(),
          effects: state.events.effects.slice(),
          hold: state.events.hold.slice()
        };
      }
      return out;
    }

    function applyJSON(input) {
      requireNoTx();
      let data = input;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch (_) {
          throw new Error('Saved work is not valid JSON.');
        }
      }
      if (!isPlainObject(data)) {
        throw new Error('Saved work must be a JSON object.');
      }
      if (!hasOnlyAllowedKeys(data, ALLOWED_JSON_KEYS)) {
        throw new Error('Saved work contains unknown fields.');
      }
      if (data.version !== JSON_VERSION) {
        throw new Error(`Unsupported saved work version: ${data.version}.`);
      }
      if (data.kind !== kind) {
        throw new Error('Saved work is for a different stage.');
      }
      if (!isPlainObject(data.shots)) {
        throw new Error('Saved work must include a shots object.');
      }

      const nextCamera = cloneList(originalCamera);
      const touched = new Set();
      const shotKeys = Object.keys(data.shots);
      for (let i = 0; i < shotKeys.length; i++) {
        const keyStr = shotKeys[i];
        if (!/^(0|[1-9]\d*)$/.test(keyStr)) {
          throw new Error(`Invalid shot index "${keyStr}" in saved work.`);
        }
        const shotIdx = Number(keyStr);
        if (shotIdx < 0 || shotIdx >= nextCamera.paths.length) {
          throw new Error(`Shot ${shotIdx} in saved work does not exist in this stage.`);
        }
        const rawShot = data.shots[keyStr];
        if (!isPlainObject(rawShot) || !hasOnlyAllowedKeys(rawShot, ALLOWED_SHOT_KEYS)) {
          throw new Error(`Shot ${shotIdx} in saved work has an invalid shape.`);
        }
        if (!Array.isArray(rawShot.keys)) {
          throw new Error(`Shot ${shotIdx} in saved work is missing its keys list.`);
        }
        const keys = [];
        for (let j = 0; j < rawShot.keys.length; j++) {
          const rk = rawShot.keys[j];
          if (!isPlainObject(rk) || !hasOnlyAllowedKeys(rk, ALLOWED_KEY_KEYS)) {
            throw new Error(`Key ${j} of shot ${shotIdx} in saved work has an invalid shape.`);
          }
          keys.push({
            eye: Array.isArray(rk.eye) ? rk.eye.slice() : rk.eye,
            target: rk.target === null ? null : Array.isArray(rk.target) ? rk.target.slice() : rk.target,
            roll: rk.roll
          });
        }
        nextCamera.paths[shotIdx] = {
          format: rawShot.format,
          lens: rawShot.lens,
          target: rawShot.target === null ? null : Array.isArray(rawShot.target) ? rawShot.target.slice() : rawShot.target,
          keys,
          pad: new Uint8Array(0)
        };
        touched.add(shotIdx);
      }

      normalizeRestoredPads(nextCamera);
      checkCandidateCamera(nextCamera, touched);

      let nextEvents = cloneEventsData(originalEvents);
      if (Object.prototype.hasOwnProperty.call(data, 'events') && data.events !== null && data.events !== undefined) {
        if (nextEvents === null) {
          throw new Error('Saved work includes events, but this stage has no editable events.');
        }
        if (!isPlainObject(data.events) || !hasOnlyAllowedKeys(data.events, ALLOWED_EVENT_KEYS)) {
          throw new Error('Saved event data has an invalid shape.');
        }
        const candidateEvents = {
          counts: nextEvents.counts.slice(),
          cues: Array.isArray(data.events.cues) ? data.events.cues.slice() : data.events.cues,
          effects: Array.isArray(data.events.effects) ? data.events.effects.slice() : data.events.effects,
          hold: Array.isArray(data.events.hold) ? data.events.hold.slice() : data.events.hold
        };
        const evProblems = StageEvents.checkEvents(candidateEvents, nextEvents.counts);
        if (evProblems.length > 0) {
          const err = new Error(evProblems.join(' '));
          err.problems = evProblems.slice();
          throw err;
        }
        nextEvents = candidateEvents;
      }

      applyNextState({ camera: nextCamera, events: nextEvents }, 'Load saved work');
    }

    function subscribe(fn, subOptions) {
      if (typeof fn !== 'function') {
        throw new TypeError('Subscriber must be a function.');
      }
      const entry = {
        fn,
        live: Boolean(subOptions && subOptions.live)
      };
      subscribers.add(entry);
      return function unsubscribe() {
        subscribers.delete(entry);
      };
    }

    return {
      kind,
      row,
      cameraChild,
      get shotCount() {
        return state.camera.paths.length;
      },
      get events() {
        return buildEventsView(state.events);
      },
      eventsReason,
      groups,
      shot,
      sample,
      setKey,
      setLens,
      addKey,
      removeKey,
      spread,
      reverse,
      copyShot,
      moveShot,
      setTarget,
      restoreShot,
      restoreAll,
      setCue,
      setEffectCue,
      setHold,
      begin,
      commit,
      cancel,
      undo,
      redo,
      canUndo,
      canRedo,
      undoLabel,
      size,
      changed,
      problems,
      build,
      toJSON,
      applyJSON,
      subscribe
    };
  }

  return {
    open,
    GROUP_NAMES,
    MAX_UNDO,
    JSON_VERSION
  };
});
