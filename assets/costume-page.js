/* Costume from Blender (.glb) panel UI for BAG2_Mod_Builder.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumePage = api;
})(globalThis, function (root) {
  'use strict';

  const $ = id => (root.document ? root.document.getElementById(id) : null);
  const state = {
    bin: null,
    catalog: null,
    slots: new Map(),
    pending: null,
    seq: 0,
    wired: false,
    onAddChanges: null,
    onAddCostume: null,
    canAdd: false,
    readOnly: '',
    nameTyped: false,
    activeFit: null,
    fittedGlb: null,
    viewport: null,
    clipPreview: null,
    clipTimer: null,
    jointsEditor: null,
    jointsGuess: null,
  };

  function clearEl(el) {
    if (!el) return;
    while (el.children && el.children.length) el.children[el.children.length - 1].remove();
    el.textContent = '';
  }

  function renderStatus(text) {
    const box = $('costumeReport');
    if (!box) return;
    clearEl(box);
    box.dataset.kind = '';
    if (!text) return;
    const p = root.document.createElement('p');
    p.appendChild(root.document.createTextNode(text));
    box.appendChild(p);
  }

  function renderReport(report) {
    const box = $('costumeReport');
    if (!box) return;
    clearEl(box);
    if (!report) {
      box.dataset.kind = '';
      return;
    }
    const items = Array.isArray(report.items) ? report.items : [];
    const hasWarn = items.some(it => it.level === 'warning');
    box.dataset.kind = report.ok ? (hasWarn ? 'warn' : 'ok') : 'error';

    const titleP = root.document.createElement('p');
    const strong = root.document.createElement('strong');
    strong.appendChild(root.document.createTextNode(String(report.title || '')));
    titleP.appendChild(strong);
    box.appendChild(titleP);

    if (items.length) {
      const ul = root.document.createElement('ul');
      ul.className = 'costume-report-list';
      let more = null; // lines for people who want the file details, folded away
      for (const item of items) {
        const li = root.document.createElement('li');
        const level = item.level || 'info';
        li.className = 'costume-item-' + level;
        li.dataset.level = level;
        const main = root.document.createElement('span');
        main.appendChild(root.document.createTextNode(String(item.text || '')));
        li.appendChild(main);
        if (Array.isArray(item.lines) && item.lines.length) {
          const sub = root.document.createElement('ul');
          sub.className = 'costume-report-lines';
          for (const line of item.lines) {
            const subLi = root.document.createElement('li');
            subLi.appendChild(root.document.createTextNode(String(line)));
            sub.appendChild(subLi);
          }
          li.appendChild(sub);
        }
        if (item.hint) {
          const hint = root.document.createElement('small');
          hint.className = 'costume-hint';
          hint.appendChild(root.document.createTextNode(String(item.hint)));
          li.appendChild(hint);
        }
        if (item.detail && !more) {
          more = root.document.createElement('ul');
          more.className = 'costume-report-list';
        }
        (item.detail ? more : ul).appendChild(li);
      }
      box.appendChild(ul);
      if (more) {
        const fold = root.document.createElement('details');
        fold.className = 'costume-report-details';
        const summary = root.document.createElement('summary');
        summary.appendChild(root.document.createTextNode('Technical details'));
        fold.appendChild(summary);
        fold.appendChild(more);
        box.appendChild(fold);
      }
    }
  }

  function cancelActiveFit() {
    if (state.activeFit && typeof state.activeFit.cancel === 'function') {
      const job = state.activeFit;
      state.activeFit = null;
      try { job.cancel(); } catch (_) {}
    } else {
      state.activeFit = null;
    }
  }

  function stopClipPreview() {
    if (state.clipTimer !== null) {
      if (typeof root.clearInterval === 'function') root.clearInterval(state.clipTimer);
      state.clipTimer = null;
    }
    const playEl = $('costumeClipPlay');
    if (playEl) playEl.textContent = 'Play';
  }

  function hideClipPreview() {
    stopClipPreview();
    state.clipPreview = null;
    const box = $('costumeClipPreview');
    if (box) box.hidden = true;
    const sel = $('costumeClipSelect');
    if (sel) clearEl(sel);
  }

  function renderClipFrame(frame) {
    const cp = state.clipPreview;
    const BP = root.BAG2Pose;
    if (!cp || !state.viewport || !BP || typeof BP.sampleMotion !== 'function') return;
    try {
      const pose = BP.sampleMotion(cp.decoded, frame);
      const poses = BP.poseModel(cp.viewModel, pose, cp.slotMap, undefined, null, { ground: cp.ground });
      const world = BP.worldMeshes(cp.viewModel, poses);
      state.viewport.setActors([{ model: cp.viewModel, world, tims: cp.tims }], { resetBounds: false });
    } catch (_) {
      stopClipPreview();
    }
  }

  function setupClipPreview(viewModel, tims, bank, slotMap, resultClips, moveNames, ground) {
    hideClipPreview();
    const BM = root.BAG2Motion;
    const BP = root.BAG2Pose;
    const box = $('costumeClipPreview');
    const sel = $('costumeClipSelect');
    if (!box || !sel || !bank || !Array.isArray(slotMap) || !BM || !BP || typeof BM.animList !== 'function' || typeof BM.decode !== 'function' || typeof BP.sampleMotion !== 'function') {
      return;
    }
    const changed = Array.isArray(resultClips) ? resultClips.filter(c => c && (c.state === 'edited' || c.state === 'replanted')) : [];
    if (!changed.length) return;
    let rawClips;
    try { rawClips = BM.animList(bank); } catch (_) { return; }
    for (const c of changed) {
      if (!rawClips[c.index]) continue;
      const opt = root.document.createElement('option');
      opt.value = String(c.index);
      const name = moveNames && moveNames.get ? moveNames.get(c.index) : '';
      opt.appendChild(root.document.createTextNode(name ? 'Clip ' + c.index + ' (' + name + ')' : 'Clip ' + c.index));
      sel.appendChild(opt);
    }
    if (!sel.children.length) return;
    sel.value = sel.children[0].value;
    state.clipPreview = { viewModel, tims, rawClips, slotMap, ground, decoded: null, frame: 0 };
    box.hidden = false;
  }

  function loadSelectedClip() {
    const cp = state.clipPreview;
    const sel = $('costumeClipSelect');
    const BM = root.BAG2Motion;
    if (!cp || !sel || !BM) return false;
    const idx = Number(sel.value);
    const bytes = cp.rawClips[idx];
    if (!bytes) return false;
    try {
      cp.decoded = BM.decode(bytes);
      cp.frame = 0;
      return true;
    } catch (_) {
      cp.decoded = null;
      return false;
    }
  }

  function toggleClipPlay() {
    if (state.clipTimer !== null) {
      stopClipPreview();
      return;
    }
    if (!loadSelectedClip()) return;
    const playEl = $('costumeClipPlay');
    if (playEl) playEl.textContent = 'Stop';
    renderClipFrame(0);
    if (typeof root.setInterval !== 'function') return;
    state.clipTimer = root.setInterval(() => {
      const cp = state.clipPreview;
      if (!cp || !cp.decoded || cp.decoded.frames <= 0) {
        stopClipPreview();
        return;
      }
      cp.frame = (cp.frame + 1) % cp.decoded.frames;
      renderClipFrame(cp.frame);
    }, 33);
  }

  function hidePreview() {
    hideClipPreview();
    const canvas = $('costumePreview');
    if (canvas) canvas.hidden = true;
    const helpEl = $('costumePreviewHelp');
    if (helpEl) helpEl.hidden = true;
    if (state.viewport && typeof state.viewport.clear === 'function') {
      try { state.viewport.clear(); } catch (_) {}
    }
  }

  function resetEditOptions() {
    const box = $('costumeEditOptions');
    if (box) box.hidden = true;
    const bonesWrap = $('costumeUseBonesWrap');
    if (bonesWrap) bonesWrap.hidden = true;
    const animsWrap = $('costumeUseAnimsWrap');
    if (animsWrap) animsWrap.hidden = true;
    const bonesEl = $('costumeUseBones');
    if (bonesEl) bonesEl.checked = true;
    const animsEl = $('costumeUseAnims');
    if (animsEl) animsEl.checked = true;
  }

  function getSlotMeta(slot) {
    const modelRow = slot && Array.isArray(slot.modelRows) ? slot.modelRows[0] : -1;
    let overlayRow = slot && Array.isArray(slot.textureRows) ? slot.textureRows[0] : -1;
    let variant = (modelRow >= 195 && modelRow <= 229) ? 1 : 0;
    let catalogSlotMap = null;
    let ground = 0;
    const moveNames = new Map();

    const cat = state.catalog;
    if (slot && cat && Array.isArray(cat.characters)) {
      let matched = null;
      const parts = typeof slot.id === 'string' ? slot.id.split(':') : [];
      if (parts.length === 2) {
        const cid = Number(parts[0]);
        const ci = Number(parts[1]);
        const ch = cat.characters.find(x => x && Number(x.id) === cid);
        if (ch && Array.isArray(ch.costumes) && ch.costumes[ci]) {
          matched = ch.costumes[ci];
        }
      }
      if (!matched) {
        for (const ch of cat.characters) {
          if (!ch || !Array.isArray(ch.costumes)) continue;
          for (const cos of ch.costumes) {
            const p1 = cos && Array.isArray(cos.sides) ? (cos.sides.find(s => s && s.side === 'P1') || cos.sides[0]) : null;
            if (p1 && p1.model_row === modelRow && p1.overlay_row === overlayRow) {
              matched = cos;
              break;
            }
          }
          if (matched) break;
        }
      }
      if (matched) {
        if (matched.variant === 0 || matched.variant === 1) variant = matched.variant;
        const p1 = Array.isArray(matched.sides) ? (matched.sides.find(s => s && s.side === 'P1') || matched.sides[0]) : null;
        if (p1 && Number.isInteger(p1.overlay_row)) overlayRow = p1.overlay_row;
        if (Number.isFinite(matched.ground)) ground = matched.ground;
        if (Array.isArray(matched.slot_map)) catalogSlotMap = matched.slot_map.slice();
        if (Array.isArray(matched.moves)) {
          for (const m of matched.moves) {
            if (m && Number.isInteger(m.slot) && m.label) moveNames.set(m.slot, String(m.label));
          }
        }
      }
    }
    if (slot && Number.isInteger(slot.overlayRow)) overlayRow = slot.overlayRow;
    if (slot && (slot.variant === 0 || slot.variant === 1)) variant = slot.variant;
    if (slot && Array.isArray(slot.slotMap)) catalogSlotMap = slot.slotMap.slice();
    return { overlayRow, variant, catalogSlotMap, moveNames, ground };
  }

  function resolveSlotMap(bin, slot, meta) {
    const m = meta || getSlotMeta(slot);
    if (Array.isArray(m.catalogSlotMap)) return { slotMap: m.catalogSlotMap, error: null };
    const CEdit = root.CostumeEdit;
    if (!CEdit || typeof CEdit.slotMapFor !== 'function') {
      return { slotMap: null, error: 'CostumeEdit did not load.' };
    }
    try {
      const map = CEdit.slotMapFor(bin, slot.modelRows[0], {
        overlayRow: m.overlayRow,
        variant: m.variant,
        rows: { model: slot.modelRows, tex: slot.textureRows, cid: slot.cid },
      });
      return { slotMap: map, error: null };
    } catch (err) {
      return { slotMap: null, error: err && err.message ? String(err.message) : String(err) };
    }
  }

  function updateFitDownloadButton() {
    const dlEl = $('costumeFitDownload');
    if (dlEl) dlEl.disabled = !state.fittedGlb;
  }

  function cloneJoints(joints) {
    const out = {};
    if (!joints || typeof joints !== 'object') return out;
    for (const r of Object.keys(joints)) {
      const p = joints[r];
      if (p && p.length === 3) out[r] = [p[0], p[1], p[2]];
    }
    return out;
  }

  function updateJointsName(info) {
    const nameEl = $('costumeJointsName');
    if (!nameEl) return;
    const CJ = root.CostumeJoints;
    const role = info && info.selected !== undefined ? info.selected : (state.jointsEditor ? state.jointsEditor.selected : null);
    nameEl.textContent = role && CJ && typeof CJ.label === 'function' ? CJ.label(role) : '';
  }

  function resetJoints() {
    if (state.jointsEditor && typeof state.jointsEditor.destroy === 'function') {
      try { state.jointsEditor.destroy(); } catch (_) {}
    }
    state.jointsEditor = null;
    state.jointsGuess = null;
    const box = $('costumeJoints');
    if (box) {
      box.hidden = true;
      box.open = false;
    }
    const nameEl = $('costumeJointsName');
    if (nameEl) nameEl.textContent = '';
    const mirrorEl = $('costumeJointsMirror');
    if (mirrorEl) mirrorEl.checked = true;
  }

  function showJointsEditor(report) {
    const CJ = root.CostumeJoints;
    const box = $('costumeJoints');
    const front = $('costumeJointsFront');
    const side = $('costumeJointsSide');
    if (!report || !report.joints || !report.outline || !CJ || typeof CJ.Editor !== 'function' || !box || !front || !side) {
      resetJoints();
      return;
    }
    if (!state.jointsGuess) state.jointsGuess = cloneJoints(report.joints);
    if (!state.jointsEditor) {
      state.jointsEditor = new CJ.Editor(front, side, { onChange: updateJointsName });
    }
    const mirrorEl = $('costumeJointsMirror');
    state.jointsEditor.setMirror(mirrorEl ? Boolean(mirrorEl.checked) : true);
    state.jointsEditor.setModel(report.outline, report.joints, state.jointsGuess);
    box.hidden = false;
    updateJointsName();
  }

  function resetFitOptions() {
    const box = $('costumeFitOptions');
    if (box) box.hidden = true;
    const sizeEl = $('costumeFitSize');
    if (sizeEl) sizeEl.value = '100';
    const brightEl = $('costumeFitBrightness');
    if (brightEl) brightEl.value = 'auto';
    const plainBrightEl = $('costumeFitPlainBrightness');
    if (plainBrightEl) plainBrightEl.value = '1';
    const seeEl = $('costumeFitSeeThrough');
    if (seeEl) seeEl.value = 'auto';
    const turnEl = $('costumeFitTurn');
    if (turnEl) turnEl.value = '0';
    const skelEl = $('costumeFitSkeleton');
    if (skelEl) skelEl.checked = true;
    state.fittedGlb = null;
    updateFitDownloadButton();
    resetJoints();
  }

  function readFitOptions() {
    const sizeEl = $('costumeFitSize');
    const brightEl = $('costumeFitBrightness');
    const plainBrightEl = $('costumeFitPlainBrightness');
    const turnEl = $('costumeFitTurn');
    const skelEl = $('costumeFitSkeleton');
    const sizePct = sizeEl && sizeEl.value !== '' ? Number(sizeEl.value) : 100;
    const size = Number.isFinite(sizePct) && sizePct > 0 ? sizePct / 100 : 1;
    const brightRaw = brightEl && brightEl.value !== '' ? brightEl.value : 'auto';
    const brightNum = brightRaw === 'auto' ? NaN : Number(brightRaw);
    const brightness = Number.isFinite(brightNum) && brightNum > 0 ? brightNum : 'auto';
    const plainBrightNum = plainBrightEl && plainBrightEl.value !== '' ? Number(plainBrightEl.value) : 1;
    const plainBrightness = Number.isFinite(plainBrightNum) && plainBrightNum > 0 ? plainBrightNum : 1;
    const turnDeg = turnEl && turnEl.value !== '' ? Number(turnEl.value) : 0;
    const turn = Number.isFinite(turnDeg) ? turnDeg : 0;
    const useSkeleton = skelEl ? Boolean(skelEl.checked) : true;
    const seeEl = $('costumeFitSeeThrough');
    const seeThrough = seeEl && ['file', 'solid'].includes(seeEl.value) ? seeEl.value : 'auto';
    const opts = { size, brightness, plainBrightness, seeThrough, turn, useSkeleton };
    const changed = state.jointsEditor ? state.jointsEditor.changed : null;
    if (changed && Object.keys(changed).length > 0) opts.joints = changed;
    return opts;
  }

  function defaultCostumeName(fileName) {
    const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.glb$/i, '');
    const cleaned = base.replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 15).trim();
    return cleaned || 'New costume';
  }

  // The open disc can only be viewed (disc-access.js): downloading a costume stays, everything that leads to a change is off.
  function setReadOnly(reason) {
    state.readOnly = reason || '';
    for (const id of ['costumeFile', 'costumeCheck']) {
      const node = $(id);
      if (node) node.disabled = Boolean(state.readOnly);
    }
    if (state.readOnly) setAddDisabled(true);
  }

  function refuseReadOnly() {
    if (!state.readOnly) return false;
    renderReport({ ok: false, title: 'This disc cannot be changed', items: [{ level: 'error', text: state.readOnly, hint: '' }] });
    return true;
  }

  function setAddDisabled(value) {
    const disabled = value || Boolean(state.readOnly);
    const addEl = $('costumeAdd');
    if (addEl) addEl.disabled = disabled;
    const addNewEl = $('costumeAddNew');
    if (addNewEl) addNewEl.disabled = disabled;
  }

  function updateAddMode() {
    const can = Boolean(state.canAdd);
    const wrap = $('costumeNewNameWrap');
    if (wrap) wrap.hidden = !can;
    const nameEl = $('costumeNewName');
    if (nameEl) nameEl.hidden = !can;
    const addNewEl = $('costumeAddNew');
    if (addNewEl) addNewEl.hidden = !can;
    const addEl = $('costumeAdd');
    if (addEl) {
      if (can) {
        if (addEl.classList && typeof addEl.classList.remove === 'function') addEl.classList.remove('primary');
        addEl.textContent = 'Replace this costume';
      } else {
        if (addEl.classList && typeof addEl.classList.add === 'function') addEl.classList.add('primary');
        addEl.textContent = 'Add to my changes';
      }
    }
  }

  function setCanAdd(can) {
    state.canAdd = Boolean(can);
    updateAddMode();
  }

  function fillDefaultName(file) {
    const nameEl = $('costumeNewName');
    if (!nameEl || state.nameTyped) return;
    nameEl.value = file && file.name ? defaultCostumeName(file.name) : '';
  }

  function clearResult() {
    cancelActiveFit();
    state.seq++;
    state.pending = null;
    state.fittedGlb = null;
    updateFitDownloadButton();
    setAddDisabled(true);
    hidePreview();
    renderReport(null);
  }

  function onFileChange() {
    clearResult();
    resetFitOptions();
    resetEditOptions();
    const fileEl = $('costumeFile');
    const file = fileEl && fileEl.files && fileEl.files[0];
    fillDefaultName(file);
  }

  function showPreview(resultBin, slot, hiddenNodes, clipInfo) {
    const canvas = $('costumePreview');
    const helpEl = $('costumePreviewHelp');
    if (!canvas) return true;
    const ME = root.ModelEncode;
    const BM = root.BAG2Model;
    const BP = root.BAG2Pose;
    const BV = root.BAG2Viewport;
    if (!ME || !BM || !BP || !BV || typeof BV.Viewport !== 'function') {
      hidePreview();
      return false;
    }
    try {
      const toc = ME.toc(resultBin);
      const [mOff, mSize] = toc[slot.modelRows[0]];
      const mKids = ME.kids(resultBin.subarray(mOff, mOff + mSize));
      const parsedModel = BM.parseModel(mKids[0], { allowZeroPadding: true });

      const [tOff, tSize] = toc[slot.textureRows[0]];
      const tKids = ME.kids(resultBin.subarray(tOff, tOff + tSize));
      const CG = root.CostumeGeometry;
      const slotIndices = CG && typeof CG.texSlots === 'function' ? CG.texSlots(tKids) : null;
      const tims = [];
      if (slotIndices) {
        for (let i = 0; i < slotIndices.length; i++) {
          try {
            tims[i] = BM.parseTim(tKids[slotIndices[i]]);
          } catch (_) {
            tims[i] = null;
          }
        }
      } else {
        for (let i = 0; i < tKids.length; i++) {
          try {
            tims.push(BM.parseTim(tKids[i]));
          } catch (_) {}
        }
      }

      const poses = BP.poseModel(parsedModel);
      const world = BP.worldMeshes(parsedModel, poses);

      let viewModel = parsedModel;
      if (Array.isArray(hiddenNodes) && hiddenNodes.length) {
        const hideSet = new Set(hiddenNodes);
        viewModel = Object.assign({}, parsedModel, {
          nodes: parsedModel.nodes.map((node, idx) => (
            node && hideSet.has(idx) ? Object.assign({}, node, { mesh: null }) : node
          )),
        });
      }

      canvas.hidden = false;
      if (helpEl) helpEl.hidden = false;
      if (!state.viewport) {
        state.viewport = new BV.Viewport(canvas);
      }
      state.viewport.setActors([{ model: viewModel, world, tims }], { resetBounds: true });
      if (clipInfo && mKids.length > 1) {
        setupClipPreview(viewModel, tims, mKids[1], clipInfo.slotMap, clipInfo.clips, clipInfo.moveNames, clipInfo.ground);
      } else {
        hideClipPreview();
      }
      return true;
    } catch (_) {
      hidePreview();
      return false;
    }
  }

  function formatSharedList(list) {
    const names = list.map(x => x.dancer + ' (' + x.costume + ')');
    if (names.length <= 1) return names[0] || '';
    if (names.length === 2) return names[0] + ' and ' + names[1];
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  function sharedSentences(slot) {
    if (!slot) return [];
    const out = [];
    if (Array.isArray(slot.sharedModel) && slot.sharedModel.length) {
      const verb = slot.sharedModel.length === 1 ? 'uses' : 'use';
      const scope = slot.sharedModel.length === 1 ? 'both' : 'all of them';
      out.push(
        formatSharedList(slot.sharedModel) + ' ' + verb +
        ' the same model. A change of shape shows on ' + scope + '; pictures change only here.'
      );
    }
    if (Array.isArray(slot.sharedTextures) && slot.sharedTextures.length) {
      const verb = slot.sharedTextures.length === 1 ? 'uses' : 'use';
      const scope = slot.sharedTextures.length === 1 ? 'both' : 'all of them';
      out.push(
        formatSharedList(slot.sharedTextures) + ' ' + verb +
        ' the same pictures. A change of picture shows on ' + scope + '.'
      );
    }
    return out;
  }

  function sharedNoteEl() {
    let el = $('costumeSharedNote');
    if (el) return el;
    const doc = root.document;
    if (!doc) return null;
    el = doc.createElement('p');
    el.id = 'costumeSharedNote';
    el.className = 'small costume-shared-note';
    el.setAttribute('role', 'note');
    const slotEl = $('costumeSlot');
    const parent = slotEl && slotEl.parentNode;
    if (parent && typeof parent.appendChild === 'function') parent.appendChild(el);
    else if (doc.body && typeof doc.body.appendChild === 'function') doc.body.appendChild(el);
    return el;
  }

  function updateSharedNote() {
    const el = sharedNoteEl();
    if (!el) return;
    const slotEl = $('costumeSlot');
    const slot = slotEl ? state.slots.get(slotEl.value) : null;
    const notes = sharedSentences(slot);
    clearEl(el);
    if (!notes.length) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.appendChild(root.document.createTextNode(notes.join(' ')));
  }

  function updateDownloadButton() {
    const dlEl = $('costumeDownload');
    if (!dlEl) return;
    const slotEl = $('costumeSlot');
    dlEl.disabled = !(state.bin && slotEl && state.slots.has(slotEl.value));
  }

  function onSlotChange() {
    clearResult();
    resetEditOptions();
    updateDownloadButton();
    updateSharedNote();
  }

  function downloadFileName(slot, fallbackName) {
    const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const dancer = slug(slot && slot.dancer);
    if (!dancer) return fallbackName || ('bag2_' + slot.modelRows[0] + '.glb');
    const costume = slug(slot && slot.costume);
    return (costume ? dancer + '_' + costume : dancer) + '.glb';
  }

  function triggerDownload(bytes, fileName) {
    const blob = new root.Blob([bytes], { type: 'model/gltf-binary' });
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

  function onArchive(bin, catalog, guard) {
    clearResult();
    resetFitOptions();
    resetEditOptions();
    state.bin = bin || null;
    state.catalog = catalog || null;
    state.guard = guard || null;
    state.slots = new Map();

    const slotEl = $('costumeSlot');
    if (!slotEl) {
      updateDownloadButton();
      updateSharedNote();
      return;
    }
    clearEl(slotEl);

    if (!bin) {
      slotEl.value = '';
      slotEl.disabled = true;
      updateDownloadButton();
      updateSharedNote();
      return;
    }

    const CIP = root.CostumeImportPage;
    if (!CIP || typeof CIP.listSlots !== 'function') {
      slotEl.value = '';
      slotEl.disabled = true;
      updateDownloadButton();
      updateSharedNote();
      renderReport({
        ok: false,
        title: 'Costume importer unavailable',
        items: [{ level: 'error', text: 'CostumeImportPage did not load.', hint: '' }],
      });
      return;
    }

    let listed;
    try {
      listed = CIP.listSlots(bin, catalog);
    } catch (err) {
      slotEl.value = '';
      slotEl.disabled = true;
      updateDownloadButton();
      updateSharedNote();
      renderReport(CIP.checkReport(err));
      return;
    }

    const slots = listed.slots || [];
    const skipped = listed.skipped || [];
    for (const s of slots) {
      state.slots.set(s.id, s);
      const opt = root.document.createElement('option');
      opt.value = s.id;
      opt.appendChild(root.document.createTextNode(s.dancer + ' — ' + s.costume));
      slotEl.appendChild(opt);
    }
    for (const sk of skipped) {
      const opt = root.document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      const label = [sk.dancer, sk.costume].filter(Boolean).join(' — ') || sk.id;
      opt.appendChild(root.document.createTextNode(label + ' (' + sk.reason + ')'));
      slotEl.appendChild(opt);
    }

    if (slots.length) {
      slotEl.value = slots[0].id;
      slotEl.disabled = false;
    } else if (skipped.length) {
      slotEl.value = '';
      slotEl.disabled = false;
    } else {
      const opt = root.document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.appendChild(root.document.createTextNode('No costume slots found'));
      slotEl.appendChild(opt);
      slotEl.value = '';
      slotEl.disabled = true;
    }
    updateDownloadButton();
    updateSharedNote();
  }

  // On a Community Edition disc only costumes (and dances) of the original game may leave the page.
  function guardAllows(slot, options) {
    const guard = state.guard;
    if (!guard || !guard.locked) return true;
    const AE = root.BAG2ArchiveEdit;
    if (!AE) return false;
    return guard.costumeOk(AE.rowBytes(state.bin, slot.modelRows[0]), AE.rowBytes(state.bin, slot.textureRows[0]), options);
  }

  function downloadCostume() {
    const CE = root.CostumeExport;
    if (!CE || typeof CE.exportCostume !== 'function') {
      renderReport({
        ok: false,
        title: 'Costume exporter unavailable',
        items: [{ level: 'error', text: 'CostumeExport did not load.', hint: '' }],
      });
      return;
    }

    const bin = state.bin;
    if (!bin) {
      renderReport({
        ok: false,
        title: 'No game archive open',
        items: [{ level: 'error', text: 'Open your game disc (.bin) before downloading a costume.', hint: '' }],
      });
      return;
    }

    const slotEl = $('costumeSlot');
    const slot = slotEl ? state.slots.get(slotEl.value) : null;
    if (!slot) {
      renderReport({
        ok: false,
        title: 'No costume slot selected',
        items: [{ level: 'error', text: 'Pick an available costume slot first.', hint: '' }],
      });
      return;
    }

    if (!guardAllows(slot)) {
      renderReport({
        ok: false,
        title: 'This costume cannot be downloaded',
        items: [{ level: 'error', text: state.guard.message, hint: 'You can still replace it with your own model.' }],
      });
      return;
    }

    try {
      const animEl = $('costumeExportAnims');
      const askedAnims = animEl ? Boolean(animEl.checked) : true;
      const keptAnims = askedAnims && !guardAllows(slot, { animations: true });
      const wantAnims = askedAnims && !keptAnims;
      const exportOpts = { texRow: slot.textureRows[0] };
      let missingMap = false;
      let withAnims = false;
      if (wantAnims) {
        const resolved = resolveSlotMap(bin, slot);
        if (resolved.slotMap) {
          exportOpts.clips = { slotMap: resolved.slotMap };
          withAnims = true;
        } else {
          missingMap = true;
        }
      }
      const exported = CE.exportCostume(bin, slot.modelRows[0], exportOpts);
      const fileName = downloadFileName(slot, exported.name);
      triggerDownload(exported.glb, fileName);
      const items = [];
      if (keptAnims) {
        items.push({
          level: 'info',
          text: 'The dances of this costume were made for the Community Edition, so it was downloaded without animations.',
          hint: '',
        });
      }
      if (missingMap) {
        items.push({
          level: 'info',
          text: 'Could not find the bone map for this costume, so it was downloaded without animations.',
          hint: '',
        });
      }
      items.push({
        level: 'info',
        text: withAnims
          ? 'Open it in Blender with File > Import > glTF 2.0, edit it, export it as .glb with Animation switched on, then choose that file here.'
          : 'Open it in Blender with File > Import > glTF 2.0, edit it, export it as .glb, then choose that file here.',
        hint: '',
      });
      renderReport({
        ok: true,
        title: 'Downloaded: ' + fileName,
        items,
      });
    } catch (err) {
      renderReport({
        ok: false,
        title: 'This costume cannot be downloaded',
        items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
      });
    }
  }

  function downloadFitted() {
    if (!state.fittedGlb) return;
    const slotEl = $('costumeSlot');
    const slot = slotEl ? state.slots.get(slotEl.value) : null;
    const base = slot ? downloadFileName(slot).replace(/\.glb$/i, '') : 'costume';
    triggerDownload(state.fittedGlb, base + '_fitted.glb');
  }

  async function runCheck() {
    if (refuseReadOnly()) return;
    cancelActiveFit();
    const seq = ++state.seq;
    state.pending = null;
    state.fittedGlb = null;
    updateFitDownloadButton();
    hidePreview();
    setAddDisabled(true);

    const CIP = root.CostumeImportPage;
    const CI = root.CostumeImport;
    if (!CIP || !CI) {
      renderReport({
        ok: false,
        title: 'Costume importer unavailable',
        items: [{ level: 'error', text: 'Required costume importer scripts did not load.', hint: '' }],
      });
      return;
    }

    const bin = state.bin;
    if (!bin) {
      renderReport({
        ok: false,
        title: 'No game archive open',
        items: [{ level: 'error', text: 'Open your game disc (.bin) before checking a costume.', hint: '' }],
      });
      return;
    }

    const slotEl = $('costumeSlot');
    const slot = slotEl ? state.slots.get(slotEl.value) : null;
    if (!slot) {
      renderReport({
        ok: false,
        title: 'No costume slot selected',
        items: [{ level: 'error', text: 'Pick an available costume slot first.', hint: '' }],
      });
      return;
    }

    const fileEl = $('costumeFile');
    const file = fileEl && fileEl.files && fileEl.files[0];
    if (!file) {
      renderReport({
        ok: false,
        title: 'No .glb file selected',
        items: [{ level: 'error', text: 'Choose a Blender .glb file to check.', hint: '' }],
      });
      return;
    }

    fillDefaultName(file);
    renderStatus('Checking costume…');
    let importBytes = null;
    let fitItems = null;
    let fitResult = null;
    try {
      const glbBytes = new Uint8Array(await file.arrayBuffer());
      if (seq !== state.seq) return;

      const isCostume = typeof CIP.isCostumeFile === 'function' ? CIP.isCostumeFile(glbBytes) : true;
      importBytes = glbBytes;

      if (!isCostume) {
        const optsEl = $('costumeFitOptions');
        if (optsEl) optsEl.hidden = false;
        const CF = root.CostumeFit;
        if (!CF || typeof CF.start !== 'function') {
          renderReport({
            ok: false,
            title: 'Automatic fitting unavailable',
            items: [{ level: 'error', text: 'CostumeFit did not load.', hint: '' }],
          });
          return;
        }
        const dancer = slot.dancer || 'dancer';
        const baseStatus = 'Fitting the model to ' + dancer + '. This can take up to half a minute.';
        renderStatus(baseStatus);
        const job = CF.start({
          bin,
          slot: {
            modelRows: slot.modelRows,
            textureRows: slot.textureRows,
            cid: slot.cid,
          },
          glb: glbBytes,
          options: readFitOptions(),
        }, round => {
          if (seq !== state.seq) return;
          renderStatus(baseStatus + ' Round ' + round);
        });
        state.activeFit = job;
        try {
          fitResult = await job.promise;
        } catch (fitErr) {
          if (state.activeFit === job) state.activeFit = null;
          if (seq !== state.seq || (fitErr && fitErr.name === 'AbortError')) return;
          renderReport(CIP.checkReport(fitErr));
          setAddDisabled(true);
          return;
        }
        if (state.activeFit === job) state.activeFit = null;
        if (seq !== state.seq) return;
        importBytes = fitResult.glb;
        state.fittedGlb = importBytes;
        updateFitDownloadButton();
        showJointsEditor(fitResult.report);
        fitItems = typeof CIP.fitReport === 'function' ? CIP.fitReport(fitResult.report, slot) : [];
      }

      const decodeImage = await CIP.prepareImages(importBytes, CIP.browserDecode);
      if (seq !== state.seq) return;
      const tables = root.CostumeTables || {};
      const rows = {
        model: slot.modelRows,
        tex: slot.textureRows,
        cid: slot.cid,
      };
      let result;
      let report;
      let clipInfo = null;
      const CEdit = root.CostumeEdit;
      if (isCostume && CEdit && typeof CEdit.importEdited === 'function') {
        const meta = getSlotMeta(slot);
        const resolved = resolveSlotMap(bin, slot, meta);
        const slotMap = resolved.slotMap;
        let glbClipCount = 0;
        if (root.GlbReader && typeof root.GlbReader.Glb === 'function') {
          try {
            const g = new root.GlbReader.Glb(importBytes);
            glbClipCount = Array.isArray(g.js.animations) ? g.js.animations.length : 0;
          } catch (_) {
            glbClipCount = 0;
          }
        }
        // Broken bones (deleted, renamed, re-parented) also count: importEdited then reports them,
        // and unticking the box still lets the shape through on the original bones.
        const fileHasClips = glbClipCount > 0;
        let bonesDiffer = false;
        if (root.CostumeRig && root.CostumeGeometry && typeof root.CostumeRig.readRig === 'function') {
          try {
            const cos = new root.CostumeGeometry.Costume(bin, slot.modelRows[0], {
              primTable: tables.primTable,
              handTable: tables.handTable,
              texRow: slot.textureRows[0],
            });
            const rigRes = root.CostumeRig.readRig(cos, root.CostumeRig.restGlb(importBytes), {
              hands: cos.hands,
              handTable: tables.handTable,
            });
            bonesDiffer = rigRes.moved.length > 0 || rigRes.errors.length > 0;
          } catch (_) {
            bonesDiffer = true;
          }
        }

        const editBox = $('costumeEditOptions');
        const bonesWrap = $('costumeUseBonesWrap');
        const animsWrap = $('costumeUseAnimsWrap');
        const bonesEl = $('costumeUseBones');
        const animsEl = $('costumeUseAnims');
        const showBonesOpt = bonesDiffer;
        const showAnimsOpt = fileHasClips;
        if (bonesWrap) bonesWrap.hidden = !showBonesOpt;
        if (animsWrap) animsWrap.hidden = !showAnimsOpt;
        if (editBox) editBox.hidden = !(showBonesOpt || showAnimsOpt);

        const useBones = showBonesOpt ? (bonesEl ? Boolean(bonesEl.checked) : true) : false;
        const wantAnims = showAnimsOpt ? (animsEl ? Boolean(animsEl.checked) : true) : false;
        const animsLeftOutForMap = Boolean(fileHasClips && wantAnims && !slotMap);
        const useAnims = Boolean(wantAnims && slotMap);

        result = CEdit.importEdited(bin, slot.modelRows[0], importBytes, {
          decodeImage,
          primTable: tables.primTable,
          handTable: tables.handTable,
          rows,
          overlayRow: meta.overlayRow,
          variant: meta.variant,
          bones: useBones,
          clips: useAnims,
          ...(slotMap ? { slotMap } : {}),
        });
        if (seq !== state.seq) return;
        report = CIP.checkReport(result, { moveNames: meta.moveNames });
        if (animsLeftOutForMap) {
          report.items = [{
            level: 'warning',
            text: 'Could not find the bone map for this costume, so the animations were left out.',
            hint: '',
          }].concat(report.items || []);
          if (report.ok) report.title = 'Costume ready (with warnings)';
        }
        if (useAnims && slotMap) {
          clipInfo = { slotMap, clips: result.clips, moveNames: meta.moveNames, ground: meta.ground };
        }
      } else {
        result = CI.importCostume(bin, slot.modelRows[0], importBytes, {
          decodeImage,
          primTable: tables.primTable,
          handTable: tables.handTable,
          rows,
        });
        if (seq !== state.seq) return;
        report = CIP.checkReport(result);
      }
      if (fitItems) {
        report.title = 'Model fitted to ' + (slot.dancer || 'dancer');
        report.items = fitItems.concat((report.items || []).map(it => (it.level === 'info' ? Object.assign({ detail: true }, it) : it)));
      }
      const notes = sharedSentences(slot);
      if (notes.length) {
        report.items = report.items.concat(notes.map(text => ({ level: 'info', text, hint: '' })));
      }
      if (report.ok) {
        const previewOk = showPreview(result.bin, slot, fitResult && fitResult.report ? fitResult.report.hidden : null, clipInfo);
        if (!previewOk) {
          report.items = report.items.concat([{ level: 'info', text: 'The 3D preview is not available here.', hint: '' }]);
        }
        state.pending = { slot, bin, fileName: file.name || 'costume.glb', result };
        setAddDisabled(false);
      }
      renderReport(report);
    } catch (err) {
      if (seq !== state.seq) return;
      const report = CIP.checkReport(err);
      if (fitItems) {
        report.items = (report.items || []).concat(fitItems);
      }
      renderReport(report);
      setAddDisabled(true);
    }
  }

  async function addPending() {
    if (refuseReadOnly()) return;
    const pending = state.pending;
    if (!pending) return;
    const CIP = root.CostumeImportPage;
    if (!CIP || typeof CIP.changesFor !== 'function') return;

    const seq = state.seq;
    state.pending = null;
    setAddDisabled(true);

    let changes;
    try {
      changes = CIP.changesFor(pending.slot, pending.bin, pending.result);
    } catch (err) {
      if (seq !== state.seq) return;
      renderReport(CIP.checkReport(err));
      return;
    }

    if (!changes.length) {
      renderReport({
        ok: true,
        title: 'No changes to add',
        items: [{ level: 'info', text: 'This .glb matches the current costume in the archive.', hint: '' }],
      });
      return;
    }

    const group = 'costume:' + pending.slot.id;
    const groupLabel = [pending.slot.dancer, pending.slot.costume].filter(Boolean).join(' · ') || 'Costume';
    if (typeof state.onAddChanges === 'function') {
      await state.onAddChanges({ group, groupLabel, file: pending.fileName, changes });
    }
    if (seq !== state.seq) return;
    renderReport({ ok: true, title: 'Added: ' + groupLabel, items: [] });
  }

  async function addNewPending() {
    if (refuseReadOnly()) return;
    const pending = state.pending;
    if (!pending) return;
    const CIP = root.CostumeImportPage;
    if (!CIP || typeof CIP.changesFor !== 'function') return;

    const seq = state.seq;
    setAddDisabled(true);

    let changes;
    try {
      changes = CIP.changesFor(pending.slot, pending.bin, pending.result);
    } catch (err) {
      if (seq !== state.seq) return;
      setAddDisabled(false);
      renderReport(CIP.checkReport(err));
      return;
    }

    if (!changes.length) {
      setAddDisabled(false);
      renderReport({
        ok: true,
        title: 'No changes to add',
        items: [{ level: 'info', text: 'This .glb matches the current costume in the archive.', hint: '' }],
      });
      return;
    }

    const nameEl = $('costumeNewName');
    const name = nameEl ? String(nameEl.value || '').trim() : '';
    if (typeof state.onAddCostume !== 'function') {
      setAddDisabled(false);
      renderReport({
        ok: false,
        title: 'Could not add new costume',
        items: [{ level: 'error', text: 'Adding new costumes is not available here.', hint: '' }],
      });
      return;
    }

    let res;
    try {
      res = await state.onAddCostume({ slot: pending.slot, name, file: pending.fileName, changes });
    } catch (err) {
      if (seq !== state.seq) return;
      setAddDisabled(false);
      renderReport({
        ok: false,
        title: 'Could not add new costume',
        items: [{ level: 'error', text: err && err.message ? String(err.message) : String(err), hint: '' }],
      });
      return;
    }

    if (seq !== state.seq) return;
    state.pending = null;
    setAddDisabled(true);
    const items = [];
    if (res && res.animationsLeftOut) {
      items.push({
        level: 'info',
        text: "The new costume uses the dancer's own animations. The changed ones were left out.",
        hint: '',
      });
    }
    const addedName = (res && res.name) || name;
    renderReport({ ok: true, title: 'Added new costume: ' + addedName, items });
  }

  function init(hooks) {
    state.onAddChanges = hooks && typeof hooks.addChanges === 'function' ? hooks.addChanges : null;
    state.onAddCostume = hooks && typeof hooks.addCostume === 'function' ? hooks.addCostume : null;
    updateAddMode();
    if (state.wired) return;
    state.wired = true;
    const slotEl = $('costumeSlot');
    const fileEl = $('costumeFile');
    const dlEl = $('costumeDownload');
    const checkEl = $('costumeCheck');
    const addEl = $('costumeAdd');
    const addNewEl = $('costumeAddNew');
    const nameEl = $('costumeNewName');
    if (slotEl) slotEl.addEventListener('change', onSlotChange);
    if (fileEl) fileEl.addEventListener('change', onFileChange);
    if (dlEl) dlEl.addEventListener('click', downloadCostume);
    if (checkEl) checkEl.addEventListener('click', runCheck);
    if (addEl) addEl.addEventListener('click', addPending);
    if (addNewEl) addNewEl.addEventListener('click', addNewPending);
    if (nameEl) nameEl.addEventListener('input', () => {
      state.nameTyped = Boolean(String(nameEl.value || '').trim());
    });
    const sizeEl = $('costumeFitSize');
    const brightEl = $('costumeFitBrightness');
    const plainBrightEl = $('costumeFitPlainBrightness');
    const turnEl = $('costumeFitTurn');
    const skelEl = $('costumeFitSkeleton');
    const againEl = $('costumeFitAgain');
    const fitDlEl = $('costumeFitDownload');
    const onJointsInvalidate = () => { resetJoints(); clearResult(); };
    if (sizeEl) sizeEl.addEventListener('change', clearResult);
    if (brightEl) brightEl.addEventListener('change', clearResult);
    if (plainBrightEl) plainBrightEl.addEventListener('change', clearResult);
    const seeEl = $('costumeFitSeeThrough');
    if (seeEl) seeEl.addEventListener('change', clearResult);
    if (turnEl) turnEl.addEventListener('change', onJointsInvalidate);
    if (skelEl) skelEl.addEventListener('change', onJointsInvalidate);
    if (againEl) againEl.addEventListener('click', runCheck);
    if (fitDlEl) fitDlEl.addEventListener('click', downloadFitted);
    const mirrorEl = $('costumeJointsMirror');
    const jointsBox = $('costumeJoints');
    if (jointsBox) jointsBox.addEventListener('toggle', () => {
      if (jointsBox.open && state.jointsEditor && state.jointsEditor.redraw) state.jointsEditor.redraw();
    });
    const applyJointsEl = $('costumeJointsApply');
    const resetJointsEl = $('costumeJointsReset');
    if (mirrorEl) mirrorEl.addEventListener('change', () => {
      if (state.jointsEditor) state.jointsEditor.setMirror(Boolean(mirrorEl.checked));
    });
    if (applyJointsEl) applyJointsEl.addEventListener('click', runCheck);
    if (resetJointsEl) resetJointsEl.addEventListener('click', () => {
      if (state.jointsEditor) state.jointsEditor.reset();
    });
    const useBonesEl = $('costumeUseBones');
    const useAnimsEl = $('costumeUseAnims');
    const clipPlayEl = $('costumeClipPlay');
    const clipSelEl = $('costumeClipSelect');
    if (useBonesEl) useBonesEl.addEventListener('change', runCheck);
    if (useAnimsEl) useAnimsEl.addEventListener('change', runCheck);
    if (clipPlayEl) clipPlayEl.addEventListener('click', toggleClipPlay);
    if (clipSelEl) clipSelEl.addEventListener('change', () => {
      if (loadSelectedClip()) renderClipFrame(0);
    });
  }

  return { init, onArchive, setCanAdd, setReadOnly, clearResult, downloadCostume, downloadFitted, runCheck, addPending, addNewPending };
});
