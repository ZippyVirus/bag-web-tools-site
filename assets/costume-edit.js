/* Browser-safe BAG2 costume editor: brings back moved bones, edited meshes, and edited clips. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeEdit = api;
})(globalThis, function (root) {
  'use strict';

  const DEFAULT_P1_BASE = 0x801CC510;
  const CLIP_INDEX_RE = /clip[_ ]?(\d{1,3})/i;

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-edit.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);
  const getModelEncode = () => dep('ModelEncode', './model-encode.js', false);
  const getArchiveEdit = () => dep('BAG2ArchiveEdit', './bag2-archive-edit.js', false);
  const getLocalCatalog = () => dep('LocalCatalog', './local-catalog.js', false);
  const getCostumeGeometry = () => dep('CostumeGeometry', './costume-geometry.js', false);
  const getCostumeTables = () => dep('CostumeTables', './costume-tables.js', true);
  const getCostumeRig = () => dep('CostumeRig', './costume-rig.js', false);
  const getCostumeClips = () => dep('CostumeClips', './costume-clips.js', false);
  const getCostumeImport = () => dep('CostumeImport', './costume-import.js', false);

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  function bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function fmtSigned(n) {
    return n >= 0 ? `+${n}` : `${n}`;
  }

  function isDbi(bytes) {
    return bytes.length >= 4 &&
      bytes[0] === 0x44 && bytes[1] === 0x42 && bytes[2] === 0x49 && bytes[3] === 0x5f;
  }

  function resolveRows(binBytes, modelRow, opts, ME, CI) {
    if (opts && opts.rows !== undefined && opts.rows !== null) {
      const r = opts.rows;
      if (!Array.isArray(r.model) || r.model.length !== 2 || !Array.isArray(r.tex) || r.tex.length !== 2) {
        throw new CI.ImportError('rows must provide {model: [m1, m2], tex: [t1, t2], cid}');
      }
      if (modelRow !== r.model[0]) {
        throw new CI.ImportError(`entry ${modelRow} does not match P1 model row ${r.model[0]}`);
      }
      const count = ME.toc(binBytes).length;
      for (const row of [...r.model, ...r.tex]) {
        if (!Number.isInteger(row) || row < 0 || row >= count) {
          throw new CI.ImportError(`row ${row} is not in this archive (0..${count - 1})`);
        }
      }
      return { model: [r.model[0], r.model[1]], tex: [r.tex[0], r.tex[1]], cid: r.cid };
    }
    const cid = ME.characterOf(modelRow);
    if (cid === null) {
      throw new CI.ImportError(
        `entry ${modelRow} is not a costume model entry: use the P1 copy (123..157 or 195..229, odd)`
      );
    }
    const count = ME.toc(binBytes).length;
    if (modelRow + 1 >= count || modelRow - 36 < 0) {
      throw new CI.ImportError(`costume rows for entry ${modelRow} are outside this archive (0..${count - 1})`);
    }
    return { model: [modelRow, modelRow + 1], tex: [modelRow - 36, modelRow - 35], cid };
  }

  function resolveTables(opts) {
    const CTables = getCostumeTables();
    const primTable = (opts && (opts.primTable || opts.PT)) || (CTables && CTables.primTable);
    const handTable = opts && opts.handTable !== undefined
      ? opts.handTable
      : (opts && opts.HT !== undefined ? opts.HT : ((CTables && CTables.handTable) || null));
    return { primTable, handTable };
  }

  function buildCostume(binBytes, modelRow, texRow, opts) {
    const CG = getCostumeGeometry();
    const { primTable, handTable } = resolveTables(opts);
    const cosOpts = { primTable, handTable, texRow };
    if (opts && opts.hands !== undefined) cosOpts.hands = opts.hands;
    return new CG.Costume(binBytes, modelRow, cosOpts);
  }

  function readSlotMap(binBytes, modelRow, options) {
    const opts = options || {};
    const ME = getModelEncode();
    const LC = getLocalCatalog();
    const src = toU8(binBytes, 'slotMapFor: binBytes');

    if (!Number.isInteger(modelRow)) {
      throw new Error(`Could not find a bone map: model row must be an integer, got ${modelRow}.`);
    }
    const overlayRow = opts.overlayRow !== undefined && opts.overlayRow !== null
      ? opts.overlayRow
      : (opts.texRow !== undefined && opts.texRow !== null
        ? opts.texRow
        : (opts.rows && Array.isArray(opts.rows.tex) ? opts.rows.tex[0] : modelRow - 36));
    const variant = opts.variant !== undefined && opts.variant !== null
      ? opts.variant
      : ((modelRow >= 195 && modelRow <= 229) ? 1 : 0);
    const baseAddr = opts.baseAddr !== undefined && opts.baseAddr !== null
      ? opts.baseAddr
      : (opts.p1Base !== undefined && opts.p1Base !== null ? opts.p1Base : DEFAULT_P1_BASE);

    let kids;
    try {
      kids = ME.kids(ME.entry(src, overlayRow));
    } catch (err) {
      throw new Error(`Could not find a bone map for row ${modelRow}: overlay row ${overlayRow} could not be read (${err.message}).`);
    }
    const dbi = kids.find(isDbi);
    if (!dbi || dbi.length < 12) {
      throw new Error(`Could not find a bone map for row ${modelRow}: overlay row ${overlayRow} has no DBI_ code block.`);
    }

    let maps;
    try {
      maps = LC.findMaps(dbi.subarray(12), baseAddr);
    } catch (err) {
      throw new Error(`Could not find a bone map for row ${modelRow}: overlay code could not be read (${err.message}).`);
    }
    if (!maps || !Array.isArray(maps[variant])) {
      throw new Error(`Could not find a bone map for row ${modelRow}: no bone map writer was found in overlay row ${overlayRow}.`);
    }
    return maps[variant].slice();
  }

  function mapClipState(status) {
    if (status === 'changed') return 'edited';
    if (status === 'planted') return 'replanted';
    if (status === 'missing') return 'missing';
    if (status === 'error') return 'error';
    return 'unchanged';
  }

  function formatClipReport(clipRes) {
    const errByClip = new Map();
    for (const msg of clipRes.errors || []) {
      const m = CLIP_INDEX_RE.exec(msg);
      if (!m) continue;
      const idx = Number(m[1]);
      if (!errByClip.has(idx)) errByClip.set(idx, []);
      errByClip.get(idx).push(msg);
    }
    const out = [];
    const matchedErrClips = new Set();
    for (const c of clipRes.clips || []) {
      const errs = errByClip.get(c.clip) || [];
      if (errs.length > 0) matchedErrClips.add(c.clip);
      const notes = Array.isArray(c.notes) ? c.notes.slice() : [];
      for (const e of errs) {
        if (!notes.includes(e)) notes.push(e);
      }
      out.push({
        index: c.clip,
        state: errs.length > 0 ? 'error' : mapClipState(c.status),
        frames: c.frames,
        notes,
      });
    }
    for (const [idx, errs] of errByClip.entries()) {
      if (!matchedErrClips.has(idx)) {
        out.push({
          index: idx,
          state: 'error',
          frames: 0,
          notes: errs.slice(),
        });
      }
    }
    return out;
  }

  function hasEdits(binBytes, modelRow, glbBytes, options) {
    const opts = options || {};
    const GR = getGlbReader();
    const ME = getModelEncode();
    const CR = getCostumeRig();
    const CC = getCostumeClips();
    const CI = getCostumeImport();

    const src = toU8(binBytes, 'hasEdits: binBytes');
    const glbSrc = toU8(glbBytes, 'hasEdits: glbBytes');
    const rows = resolveRows(src, modelRow, opts, ME, CI);
    const cos = buildCostume(src, modelRow, rows.tex[0], opts);
    const { handTable } = resolveTables(opts);

    const restBytes = CR.restGlb(glbSrc);
    const rigRes = CR.readRig(cos, restBytes, {
      hands: opts.hands !== undefined ? opts.hands : cos.hands,
      handTable,
      tolerance: opts.tolerance,
    });
    const bonesMoved = rigRes.moved.length;

    const g = new GR.Glb(glbSrc);
    const clips = Array.isArray(g.js.animations) ? g.js.animations.length : 0;
    let clipsChanged = 0;

    if (clips > 0 && cos.children && cos.children.length > 1) {
      const slotMap = opts.slotMap || readSlotMap(src, modelRow, { ...opts, rows });
      const clipRes = CC.readClips(glbSrc, {
        cos,
        rig: null,
        bank: cos.children[1],
        slotMap,
        plant: false,
      });
      for (const c of clipRes.clips) {
        if (c.status === 'changed') clipsChanged++;
      }
    }

    return { bonesMoved, clips, clipsChanged };
  }

  function collectMemory(binBytes, rows, cid, ME, CI) {
    const out = [];
    for (const [side, row] of [['P1', rows.model[0]], ['P2', rows.model[1]]]) {
      const entry = ME.entry(binBytes, row);
      const total = ME.memoryUse(entry, cid);
      const limit = CI.SLOTS[side];
      out.push({ side, total, limit, spare: limit - total });
    }
    return out;
  }

  function importEdited(binBytes, modelRow, glbBytes, options) {
    const opts = options || {};
    const ME = getModelEncode();
    const AE = getArchiveEdit();
    const CR = getCostumeRig();
    const CC = getCostumeClips();
    const CI = getCostumeImport();

    const doBones = opts.bones !== false;
    const doClips = opts.clips !== false;
    const doPlant = opts.plant !== false;

    const src = toU8(binBytes, 'importEdited: binBytes');
    const glbSrc = toU8(glbBytes, 'importEdited: glbBytes');
    const rows = resolveRows(src, modelRow, opts, ME, CI);
    const cid = rows.cid;
    const { primTable, handTable } = resolveTables(opts);

    // Step (a): move skeleton to rest pose so mesh is read at rest.
    const restBytes = CR.restGlb(glbSrc);

    // Keep caller's options intact for CostumeImport.importCostume.
    const importOpts = Object.assign({}, opts);
    delete importOpts.bones;
    delete importOpts.clips;
    delete importOpts.plant;
    delete importOpts.slotMap;
    delete importOpts.tolerance;
    delete importOpts.log;
    importOpts.primTable = primTable;
    importOpts.handTable = handTable;

    // Fast path when both bones and clips are turned off: match CostumeImport.importCostume exactly.
    if (!doBones && !doClips) {
      const imp = CI.importCostume(src, modelRow, restBytes, Object.assign({}, importOpts, opts.log ? { log: opts.log } : {}));
      const memory = collectMemory(imp.bin, rows, cid, ME, CI);
      return {
        bin: imp.bin,
        cos: imp.cos,
        newEntry: imp.newEntry,
        newTims: imp.newTims,
        log: imp.log,
        report: imp.report,
        bones: { moved: [], notes: [] },
        clips: [],
        memory,
      };
    }

    const log = Array.isArray(opts.log) ? opts.log : [];
    const origCos = buildCostume(src, modelRow, rows.tex[0], opts);
    const origP1Model = origCos.model;
    const origP1Bank = origCos.children && origCos.children.length > 1 ? origCos.children[1] : null;

    // Step (b): read and apply moved bone rest positions on a copy of the archive.
    let workBin = src;
    let rigCos = null;
    let bonesInfo = { moved: [], notes: [] };
    if (doBones) {
      const rigRes = CR.readRig(origCos, restBytes, {
        hands: opts.hands !== undefined ? opts.hands : origCos.hands,
        handTable,
        tolerance: opts.tolerance,
      });
      if (rigRes.errors.length > 0) {
        throw new CI.ImportError(rigRes.errors.join('\n'), rigRes.errors);
      }
      for (const note of rigRes.notes) log.push(note);
      bonesInfo = { moved: rigRes.moved, notes: rigRes.notes.slice() };
      if (rigRes.moved.length > 0) {
        workBin = CR.applyRig(src, modelRow, rigRes.modelBytes, { rows: opts.rows });
        rigCos = buildCostume(workBin, modelRow, rows.tex[0], opts);
      }
    }

    // Step (c): run normal costume import of the rest glb on that archive.
    const importLog = [];
    const imp = CI.importCostume(workBin, modelRow, restBytes, Object.assign({}, importOpts, { log: importLog }));
    for (const line of importLog) log.push(line);

    const newModel = ME.kids(imp.newEntry)[0];
    const modelChanged = !bytesEqual(newModel, origP1Model);
    const timKeys = imp.newTims instanceof Map
      ? Array.from(imp.newTims.keys())
      : Object.keys(imp.newTims || {});
    const texChanged = timKeys.length > 0;

    // Step (d): read clips from the original edited glb against the original costume's bank.
    let newBank = origP1Bank;
    let bankChanged = false;
    let clipReport = [];
    if (doClips) {
      if (!origP1Bank) {
        const msg = `entry ${modelRow} has no clip bank (member 1); skipped clips.`;
        log.push(msg);
      } else {
        const slotMap = opts.slotMap || readSlotMap(src, modelRow, { ...opts, rows });
        const clipRes = CC.readClips(glbSrc, {
          cos: origCos,
          rig: rigCos,
          bank: origP1Bank,
          slotMap,
          plant: doPlant,
        });
        for (const note of clipRes.notes) log.push(note);
        for (const err of clipRes.errors) log.push(err);
        clipReport = formatClipReport(clipRes);
        newBank = clipRes.bank;
        bankChanged = !bytesEqual(newBank, origP1Bank);
      }
    }

    // Build final archive using existing archive edit helpers (no custom writer).
    const ops = [];
    const p1Row = rows.model[0];
    const p2Row = rows.model[1];
    const p2DiffRow = p2Row !== p1Row;
    const p2Kids = p2DiffRow ? ME.kids(ME.entry(src, p2Row)) : null;

    if (modelChanged) {
      ops.push({ row: p1Row, member: 0, bytes: newModel });
      if (p2DiffRow) {
        if (p2Kids.length > 0 && bytesEqual(p2Kids[0], origP1Model)) {
          ops.push({ row: p2Row, member: 0, bytes: newModel });
        } else {
          log.push(`entry ${p2Row} has a different model than entry ${p1Row}; left P2 model unchanged.`);
        }
      }
    }

    let p2BankUpdated = !p2DiffRow;
    if (doClips && origP1Bank && p2DiffRow) {
      const p2Bank = p2Kids.length > 1 ? p2Kids[1] : null;
      if (p2Bank && bytesEqual(p2Bank, origP1Bank)) {
        if (bankChanged) {
          ops.push({ row: p2Row, member: 1, bytes: newBank });
          p2BankUpdated = true;
        }
      } else {
        log.push(`entry ${p2Row} has a different clip bank than entry ${p1Row}; left P2 clip bank unchanged.`);
      }
    }
    if (bankChanged) {
      ops.push({ row: p1Row, member: 1, bytes: newBank });
    }

    if (texChanged) {
      const texRows = rows.tex[0] === rows.tex[1] ? [rows.tex[0]] : [rows.tex[0], rows.tex[1]];
      for (const texRow of texRows) {
        ops.push({ row: texRow, member: null, bytes: ME.entry(imp.bin, texRow) });
      }
    }

    let finalBin;
    if (ops.length === 0) {
      finalBin = src.slice();
    } else {
      const plan = AE.planImport(src, ops);
      for (const w of plan.warnings) log.push(w);
      finalBin = AE.applyPlan(src, plan);
    }

    // Step (e): memory check for each player on the final entries.
    const memory = [];
    const memErrors = [];
    const clipDelta = (bankChanged && newBank && origP1Bank) ? CC.bankGrowth(origP1Bank, newBank) : 0;
    for (const [side, row] of [['P1', p1Row], ['P2', p2Row]]) {
      const oldEntry = ME.entry(src, row);
      const finalEntry = ME.entry(finalBin, row);
      const total = ME.memoryUse(finalEntry, cid);
      const oldTotal = ME.memoryUse(oldEntry, cid);
      const limit = CI.SLOTS[side];
      const spare = limit - total;
      memory.push({ side, total, limit, spare });
      log.push(
        `memory ${side} (final): ${total} of ${limit} bytes (${fmtSigned(spare)} spare; ` +
        `original ${fmtSigned(limit - oldTotal)} spare)`
      );
      if (total > limit) {
        const over = total - limit;
        const sideClipDelta = (side === 'P1' || p2BankUpdated) ? clipDelta : 0;
        const clipText = sideClipDelta > 0
          ? `clips added ${sideClipDelta} bytes`
          : (sideClipDelta < 0 ? `clips saved ${-sideClipDelta} bytes` : 'clips added 0 bytes');
        memErrors.push(`Over the ${side} memory limit by ${over} bytes (${clipText}).`);
      }
    }
    if (memErrors.length > 0) {
      throw new CI.ImportError(memErrors.join('\n'), memErrors);
    }

    const finalNewEntry = ME.entry(finalBin, p1Row);
    return {
      bin: finalBin,
      cos: imp.cos,
      newEntry: finalNewEntry,
      newTims: imp.newTims,
      log,
      report: log.join('\n'),
      bones: bonesInfo,
      clips: clipReport,
      memory,
    };
  }

  return {
    slotMapFor: readSlotMap,
    hasEdits,
    importEdited,
  };
});
