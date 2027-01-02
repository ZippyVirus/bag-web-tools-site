/* New CE web tooling ported from israelocker's BAG2JP move viewer trim_motion.py, trim_dialog.py, scene.py and anim_view.py.
   Add-on for the 3D Move Viewer: uses only window.MoveViewerHost (see the end of move-viewer.js) plus the decoder globals. */
(function () {
  'use strict';
  const host = window.MoveViewerHost;
  if (!host || !window.BAG2MotionEdit || !window.BAG2Motion) return;
  const Edit = BAG2MotionEdit;
  const $ = id => document.getElementById(id);
  const esc = s => host.escape(String(s));
  const fmt = n => host.fmt(n);

  /* ------------------------------------------------------------------ trim
     Cuts the chosen source clip to a frame range before it goes into the selected slot. The preview plays the
     real trimmed bytes (same code as the download) in a loop on the target dancer. */
  const trim = { open: false, total: 1, step: 1, start: 0, end: 1, timer: 0, motion: null, title: '' };

  function sourceChoice() {
    const sel = $('sourceBank'), clip = $('sourceClip');
    if (!sel || !clip || clip.value === '') return null;
    return { key: sel.value || null, index: Number(clip.value) };
  }
  function bankOf(key) {
    // Original (unedited) banks, as the edit engine replays steps on them.
    if (key) {
      const [id, ci] = key.split(':').map(Number);
      const ch = host.catalog.characters.find(c => c.id === id);
      return host.rowChildren(ch.costumes[ci].sides[0].model_row)[1];
    }
    return host.rowChildren(host.costume.sides[host.side].model_row)[1];
  }
  function sourceMotion(choice) {
    const motion = Edit.splitBank(bankOf(choice.key)).motions[choice.index];
    return choice.key ? Edit.muteVariantCues(motion) : motion;     // the engine mutes cross-bank cues before trimming
  }
  // Largest room a new clip in the current slot can have: its present size plus the unused bank bytes.
  function slotRoom(slot) {
    let room = Infinity;
    for (const row of new Set(host.costume.sides.map(s => s.model_row))) {
      const bank = host.editedBank(host.dancer.id, host.costumeIndex, row);
      const { motions, tail } = Edit.splitBank(bank);
      room = Math.min(room, motions[slot].length + tail.length - 4);
    }
    return room;
  }
  function trimmed(motion) {
    return Edit.trimMotion(motion, trim.start, trim.end, { recentre: $('trimRecentre').checked });
  }

  function render() {
    const box = $('trimSlot');
    if (!box) return;
    box.innerHTML = `<h3>Trim a clip first</h3>
<p class="small">Cut the clip chosen above to a frame range so a longer clip can fit this slot, then put the cut in the slot. The preview plays the exact trimmed bytes in a loop.</p>
<div class="actions"><button id="trimToggle" type="button" aria-expanded="false">Trim the chosen clip…</button></div>
<div id="trimBody" hidden>
<div class="trim-bar" aria-hidden="true"><span id="trimWindow"></span></div>
<div class="trim-ranges"><label>Start frame <input id="trimStart" type="range" min="0" max="1" step="1" value="0"><output id="trimStartOut"></output></label>
<label>End frame <input id="trimEnd" type="range" min="0" max="1" step="1" value="1"><output id="trimEndOut"></output></label></div>
<label class="check"><input id="trimRecentre" type="checkbox" checked> Recentre start position (X/Z)</label>
<p id="trimInfo" class="trim-info" role="status" aria-live="polite"></p>
<div class="actions"><button id="trimFit" type="button" title="Move the end to the longest cut that fits the slot">Longest that fits</button><button id="trimAll" type="button">Whole clip</button><button id="trimApply" type="button" class="primary">Put the cut in this slot</button></div>
<p id="trimCheck" class="edit-check" role="status" aria-live="polite"></p></div>`;
    $('trimToggle').addEventListener('click', () => setOpen(!trim.open));
    $('trimStart').addEventListener('input', () => onRange('start'));
    $('trimEnd').addEventListener('input', () => onRange('end'));
    $('trimRecentre').addEventListener('change', refresh);
    $('trimFit').addEventListener('click', () => { fitEnd(); sync(); refresh(); });
    $('trimAll').addEventListener('click', () => { trim.start = 0; trim.end = trim.total; sync(); refresh(); });
    $('trimApply').addEventListener('click', apply);
  }

  function setOpen(open) {
    trim.open = open;
    $('trimBody').hidden = !open;
    $('trimToggle').setAttribute('aria-expanded', String(open));
    $('trimToggle').textContent = open ? 'Close the trimmer' : 'Trim the chosen clip…';
    if (open) load(); else { clearTimeout(trim.timer); host.stop(); if (host.clip != null) host.selectClip(host.clip); }
  }

  function load() {
    const choice = sourceChoice();
    if (!choice || host.clip == null) { $('trimInfo').textContent = 'Pick a clip above to choose the slot, and a source clip.'; return; }
    try {
      const motion = sourceMotion(choice);
      const header = Edit.motionHeader(motion);
      trim.total = header.frames; trim.step = Math.max(1, header.step);
      trim.start = 0; trim.end = trim.total;
      $('trimStart').max = $('trimEnd').max = trim.total;
      fitEnd();
      sync(); refresh();
    } catch (e) { $('trimInfo').textContent = `This clip cannot be trimmed: ${e.message}`; }
  }

  function sizeOf(motion, start, end) {
    try { return Edit.trimMotion(motion, start, end, { recentre: $('trimRecentre').checked }).length; } catch (e) { return Infinity; }
  }
  // As Python's trim dialog opens at the longest span allowed: here, the longest end (from start 0) that fits the room.
  function fitEnd() {
    const choice = sourceChoice();
    const motion = sourceMotion(choice), room = slotRoom(host.clip);
    let lo = Math.min(trim.total, trim.start + Math.max(trim.step, 2)), hi = trim.total;
    if (sizeOf(motion, trim.start, hi) <= room) { trim.end = hi; return; }
    if (sizeOf(motion, trim.start, lo) > room) { trim.end = lo; return; }
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sizeOf(motion, trim.start, mid) <= room) lo = mid; else hi = mid; }
    trim.end = lo;
  }
  const minSpan = () => Math.min(trim.total, Math.max(trim.step, 12));
  function onRange(which) {
    let s = Number($('trimStart').value), e = Number($('trimEnd').value);
    if (which === 'start') s = Math.min(s, trim.total - minSpan()), e = Math.max(e, s + minSpan());
    else e = Math.max(e, minSpan()), s = Math.min(s, e - minSpan());
    trim.start = Math.max(0, s); trim.end = Math.min(trim.total, e);
    sync(); refresh();
  }
  function sync() {
    $('trimStart').value = trim.start; $('trimEnd').value = trim.end;
    $('trimStartOut').textContent = trim.start; $('trimEndOut').textContent = trim.end;
    $('trimWindow').style.left = `${100 * trim.start / trim.total}%`;
    $('trimWindow').style.width = `${100 * (trim.end - trim.start) / trim.total}%`;
  }

  function refresh() {
    clearTimeout(trim.timer);
    trim.timer = setTimeout(() => {
      const choice = sourceChoice();
      if (!trim.open || !choice || host.clip == null) return;
      try {
        const motion = sourceMotion(choice), cut = trimmed(motion), room = slotRoom(host.clip);
        const frames = Edit.motionHeader(cut).frames;
        const fits = cut.length <= room;
        trim.motion = cut;
        $('trimInfo').innerHTML = `Frames ${trim.start} → ${trim.end} of ${trim.total} · trimmed clip ${frames} frames · size <b>${fmt(cut.length)} B</b> (clip ${fmt(motion.length)} B) · room in this slot ${fmt(room)} B · ` +
          (fits ? '<b class="ok">fits</b>' : `<b class="bad">too big by ${fmt(cut.length - room)} B</b>`) + (frames < 45 ? ' · very short' : '');
        $('trimInfo').dataset.kind = fits ? 'ok' : 'error';
        $('trimApply').disabled = !fits;
        const label = `Trim preview: clip ${choice.index}, frames ${trim.start}–${trim.end}, on slot ${host.clip}`;
        host.playMotion(BAG2Motion.decode(cut.subarray(4)), { label, meta: `${frames} frames, looping. Not applied yet.`, loop: true });
      } catch (e) {
        $('trimInfo').textContent = e.message; $('trimInfo').dataset.kind = 'error'; $('trimApply').disabled = true;
      }
    }, 120);
  }

  function apply() {
    const choice = sourceChoice();
    if (!choice || host.clip == null) return;
    const result = host.applySteps([{ type: 'trim', slot: host.clip, index: choice.index, source: choice.key,
      start: trim.start, end: trim.end, recentre: $('trimRecentre').checked }]);
    $('trimCheck').textContent = result.ok ? 'Done. The cut is in this slot; it is listed under the changes and in the download.' : `Blocked: ${result.message}`;
    $('trimCheck').dataset.kind = result.ok ? 'ok' : 'error';
    if (result.ok) { trim.open = false; $('trimBody').hidden = true; $('trimToggle').setAttribute('aria-expanded', 'false'); $('trimToggle').textContent = 'Trim the chosen clip…'; }
  }

  /* ------------------------------------------------------------------ companions
     Capoeira and Chichi & Sally dance with a second model (model row child 2, same motion bank, textures and bone map).
     Native rule (BAG2JP scene.py companion_slot, from the game's updater 8002a754..8002a874): in the paired dance
     ranges the companion plays slot + offset of the same bank. Where the pair stands comes from match context the viewer
     does not replay, so the distance below is a labelled approximation. */
  const COMPANION_DANCERS = new Set(['Capoeira', 'Chichi & Sally']);
  const PAIRED_DANCE_RANGES = [[54, 66, 47], [94, 96, 20]];     // [first slot, last slot, offset]
  const extras = { shownFor: null };                              // the clip on screen that the extra actors belong to
  const companion = { show: true, spacing: 450, active: null, models: new Map() };

  function companionSlot(slot, bankSlots) {
    for (const [first, last, offset] of PAIRED_DANCE_RANGES) if (slot >= first && slot <= last && slot + offset < bankSlots) return slot + offset;
    return null;
  }
  function companionModel(row) {
    if (!companion.models.has(row)) {
      let model = null;
      try {
        const kids = host.rowChildren(row);
        if (kids.length > 2) {
          model = BAG2Model.parseModel(kids[2], { allowZeroPadding: true });
          if (model.nodes.length !== host.actor.model.nodes.length) model = null;   // must share the bone map
        }
      } catch (e) { model = null; }
      companion.models.set(row, model);
    }
    return companion.models.get(row);
  }

  function companionUpdate() {
    const actor = host.actor;
    let list = [], note = '';
    companion.active = null;
    if (host.game === 'bag2' && host.dancer && COMPANION_DANCERS.has(host.dancer.name) && actor && actor.modelRow != null) {
      const model = companionModel(actor.modelRow);
      if (model) {
        const slot = host.clip == null ? null : companionSlot(host.clip, host.clips.length);
        if (slot == null) note = 'The companion only dances with this dancer in the paired clips (slots 54–66 and 94–96); this clip is solo.';
        else if (BAG2Motion.isEmptyMotion(host.clips[slot])) note = `The companion clip (slot ${slot}) is empty in this bank.`;
        else {
          companion.active = { slot, model };
          list = [{ model, tims: actor.tims, slotMap: actor.slotMap, ...actor.companion, decoded: host.decodeClip(slot), offset: [companion.spacing, 0, 0] }];
          note = `Companion plays slot ${slot} (clip ${host.clip} + ${slot - host.clip}), the game's own pairing.`;
        }
      }
    }
    const box = $('companionBox');
    if (box) {
      box.hidden = !companion.active && !note;
      box.querySelector('.companion-note').textContent = note;
      box.querySelector('.companion-controls').hidden = !companion.active;
    }
    if (!companion.show) list = [];
    extras.shownFor = list.length ? host.decoded : null;
    host.setExtraActors(list);
  }

  function companionRender() {
    const box = document.createElement('div');
    box.id = 'companionBox'; box.className = 'extras-box'; box.hidden = true;
    box.innerHTML = `<h3>Companion</h3><p class="small companion-note"></p>
<div class="companion-controls"><label class="check"><input id="companionShow" type="checkbox" checked> Show the companion</label>
<label>Distance <input id="companionSpacing" type="range" min="0" max="900" step="10" value="${companion.spacing}"><output id="companionSpacingOut">${companion.spacing}</output></label>
<p class="small">Approximate placement: the companion stands to the dancer's side at a fixed distance. The game positions the pair from match context that this viewer does not replay. Zoom out to see both.</p></div>`;
    $('extrasControls').appendChild(box);
    $('companionShow').addEventListener('change', e => { companion.show = e.target.checked; companionUpdate(); });
    $('companionSpacing').addEventListener('input', e => { companion.spacing = Number(e.target.value); $('companionSpacingOut').textContent = companion.spacing; companionUpdate(); });
    host.on('clip', companionUpdate);
    host.on('dancer', companionUpdate);
    // A trim or source preview replaces the clip on screen: the companion would no longer match it.
    host.on('frame', () => { if (extras.shownFor && host.decoded !== extras.shownFor) { extras.shownFor = null; compare.active = false; if ($('compareBox')) $('compareBox').hidden = true; host.setExtraActors([]); } });
  }

  /* ------------------------------------------------------------------ comparison
     "Preview it here" with a clip from another dancer: the target dancer plays the clip as a copy would, and the source
     dancer plays the same clip on its own model and bone map, unadapted, so the effect of the copy can be judged. */
  const compare = { spacing: 450, active: false };

  function compareUpdate() {
    const box = $('compareBox');
    const key = $('sourceBank').value;
    if (!key || !host.actor || host.game !== 'bag2') { compare.active = false; if (box) box.hidden = true; return; }
    try {
      const [id, ci] = key.split(':').map(Number);
      const ch = host.catalog.characters.find(c => c.id === id), cos = ch.costumes[ci], side = cos.sides[0];
      const model = BAG2Model.parseModel(host.rowChildren(side.model_row)[0], { allowZeroPadding: true });
      const overlay = host.rowChildren(side.overlay_row);
      const tims = side.textures.map(k => BAG2Model.parseTim(overlay[k]));
      const index = Number($('sourceClip').value);
      const decoded = BAG2Motion.decode(BAG2Motion.animList(host.rowChildren(side.model_row)[1])[index]);
      extras.shownFor = host.decoded;
      companion.active = null;
      compare.active = true;
      host.setExtraActors([{ model, tims, slotMap: cos.slot_map, ground: cos.ground, decoded, offset: [compare.spacing, 0, 0] }]);
      box.hidden = false;
      box.querySelector('.compare-note').innerHTML = `<b class="src">Source, unadapted</b>: ${esc(ch.name)} (${esc(cos.label)}), its own model and bone map, clip ${index}. ` +
        `<b class="tgt">Target</b>: ${esc(host.dancer.name)} (${esc(host.costume.label)}) playing the same clip, as the copy would. Both are in step; the clip's own length is ${decoded.frames} frames. ` +
        `From the front view the source stands on the left; zoom out to see both.`;
    } catch (e) {
      compare.active = false; box.hidden = true;
    }
  }

  function compareRender() {
    const box = document.createElement('div');
    box.id = 'compareBox'; box.className = 'extras-box'; box.hidden = true;
    box.innerHTML = '<h3>Comparison</h3><p class="small compare-note"></p>';
    $('extrasControls').appendChild(box);
    // Runs after the viewer's own handler, which has already started the preview.
    $('previewSource').addEventListener('click', () => setTimeout(compareUpdate, 0));
    const hide = () => { compare.active = false; box.hidden = true; };
    host.on('clip', hide);
    host.on('dancer', hide);
  }

  function bindTrim() {
    render();
    companionRender();
    compareRender();
    for (const id of ['sourceBank', 'sourceClip']) $(id).addEventListener('change', () => trim.open && load());
    host.on('clip', () => { if (trim.open) load(); });
    host.on('dancer', () => { if (trim.open) setOpen(false); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindTrim); else bindTrim();
})();
