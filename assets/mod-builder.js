/* New CE web tooling: Mod Builder page.
   Replace content of the CE BUST2.BIN in the browser (models, motion banks, textures, stages, any archive
   member) and download the result. A set of changes saves as one .bust2 mod file (schema bust-mod/v1:
   archive replacements, songs, move edits), which loads back here or goes to the CE build. Archive work: bag2-archive-edit.js. Packages: bust-package.js.
   Nothing is uploaded; everything stays in this browser. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n).toLocaleString('en-US');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const state = { bytes: null, sha: null, editsSha: null, stored: null, disc: null, exe: null, version: null, access: null, discSongs: null, discSongsError: null, discSongsLoading: false, addedPatch: null, identityMap: null, fileId: null, opened: 0, picks: 0, catalog: null, manifest: null, hostedCatalog: null, hostedManifest: null, hostedChecked: false, toc: null, target: null, pending: null, changes: [], kind: 'dancers', savedBar: null };
  const XA_SECTOR_BYTES = 2336;
  const SAMPLES_PER_STEREO_SECTOR = 2016;
  const XA_SAMPLE_RATE = 37800;
  const CE_DISC_NEEDED_MSG = 'Open the Community Edition disc (.bin) itself to replace its songs.';
  const LAST_STAGE_SONG = 11, LAST_CE_TRACK = 223;
  const CE_DISC_AGAIN_MSG = 'A song is written into the disc file itself, and a page cannot keep that file from another page. Choose your Community Edition disc (.bin) again to add this song.';
  const CE_IDENTITY_ONLY_MSG = 'Names and pictures can only be changed on a Community Edition disc or an original North American disc.';
  // BUST2.BIN of the original North American disc (assets/ce-identity-maps has its picture list).
  const ORIGINAL_ARCHIVE_SHA = 'e2d32cf59ea7b911d18ec945000f58378b01852ba89b90745dab34aeb1be0cf5';
  const OTHER_DISC_PICTURES_MSG = 'These pictures were made for another game disc.';
  const ORIGINAL_DISC_AGAIN_MSG = 'Names and pictures are written into the disc file itself, and a page cannot keep that file from another page. Choose your game disc (.bin) again to add them.';
  const ADDED_COSTUME_ONLY_MSG = 'New costumes can only be added to an original North American disc.';
  const ADDED_SONG_ONLY_MSG = 'New songs can only be added to an original North American disc.';
  const ADDED_STAGE_ONLY_MSG = 'New stage versions can only be added to an original North American disc.';
  const CE_IDENTITY_VERSION_MSG = 'These pictures were made for another Community Edition version.';
  const CE_IDENTITY_DISC_AGAIN_MSG = 'Names and pictures are written into the disc file itself, and a page cannot keep that file from another page. Choose your Community Edition disc (.bin) again to add them.';
  const CE_NO_VARIANT_SLOTS_MSG = 'This Community Edition version has no costume slots.';
  const VARIANT_FILE_KEYS = ['tex1', 'tex2', 'model1', 'model2'];
  // The menus and matches run at 512 x 240 on a 4:3 screen, so one picture pixel is 5/8 as wide as it is tall.
  const SCREEN_PIXEL_ASPECT = 5 / 8;
  const shownSize = (width, height, zoom) => `width:${width * zoom * SCREEN_PIXEL_ASPECT}px;height:${height * zoom}px`;
  const shownWidth = width => Math.round(width * SCREEN_PIXEL_ASPECT);
  const ADDED_MENU_SLOTS = [
    {
      key: 'versus',
      kind: 'vs-portrait',
      side: 1,
      label: 'VERSUS picture',
      button: 'VERSUS picture…',
      changeButton: 'Change VERSUS picture…',
      clearButton: "Use the dancer's VERSUS picture",
      title: 'A picture for the VERSUS screen',
      defaultWidth: 256,
      defaultHeight: 240,
      bpp: 8,
      paletteCount: 1,
      paletteSize: 256,
      shape: 'An upright picture, about 2 wide to 3 tall, fills it best.',
      previewZoom: 0.5,
      fitOptions: orig => ({ fit: 'contain', palette: 'replace', palettes: orig.palettes })
    },
    {
      key: 'versusName',
      kind: 'vs-name',
      side: 1,
      label: 'VERSUS name',
      button: 'VERSUS name…',
      changeButton: 'Change VERSUS name…',
      clearButton: "Use the dancer's VERSUS name",
      title: 'A picture for the name on the VERSUS screen',
      defaultWidth: 0,
      defaultHeight: 0,
      bpp: 4,
      paletteCount: 3,
      paletteSize: 16,
      shape: '',
      previewZoom: 2,
      fitOptions: orig => ({ fit: 'contain', mode: 'keep-palette', palettes: orig.palettes })
    },
    {
      key: 'portrait',
      kind: 'css-portrait',
      side: null,
      label: 'Character Select picture',
      button: 'Character Select picture…',
      changeButton: 'Change Character Select picture…',
      clearButton: "Use the dancer's Character Select picture",
      title: 'A picture for the Character Select screen',
      defaultWidth: 152,
      defaultHeight: 240,
      bpp: 8,
      paletteCount: 1,
      paletteSize: 256,
      shape: 'A narrow upright picture, about 2 wide to 5 tall, fills it best.',
      previewZoom: 0.5,
      fitOptions: orig => ({ fit: 'contain', palette: 'replace', palettes: orig.palettes })
    }
  ];
  const ADDED_MENU_BY_KEY = new Map(ADDED_MENU_SLOTS.map(s => [s.key, s]));
  const normalizeSha = s => (typeof s === 'string' ? s.trim().toLowerCase() : '');
  const storedArchiveSha = () => normalizeSha((state.stored && state.stored.storedSha) || '');
  const ROW_LAYOUT_CONFLICT_MSG = "This stage was replaced with one that has a different layout, so the song's chart cannot be placed in it";
  const usaOnlyMsg = () => (window.SongDisc && SongDisc.USA_ONLY_ERROR) || 'Custom songs work on the original North American disc for now.';
  const discSongName = songNum => (window.SongDisc && typeof SongDisc.songTitle === 'function') ? SongDisc.songTitle(songNum) : `Song ${songNum}`;
  function discSongLabel(songNum, ownTitle) {
    const name = discSongName(songNum) + (songNum > LAST_STAGE_SONG ? ` (track ${songNum})` : '');
    const extra = typeof ownTitle === 'string' ? ownTitle.trim() : '';
    return extra && extra !== name && extra !== discSongName(songNum) ? `${name}: ${extra}` : name;
  }
  const isCeDisc = () => !!((state.stored && state.stored.compressed) || (state.version && state.version.region === 'ce') || (state.catalog && state.catalog.build && state.catalog.build.layout === 'ce'));
  const isOriginalDisc = () => !isCeDisc() && storedArchiveSha() === ORIGINAL_ARCHIVE_SHA;
  // Names and pictures work on both; costume slots exist on a Community Edition disc only.
  const identityDiscOk = hasVariants => isCeDisc() || (!hasVariants && isOriginalDisc());
  const isJpDisc = () => !!((state.version && state.version.region === 'jp') || (state.catalog && state.catalog.build && state.catalog.build.layout === 'jp'));
  function canAddCostumes() {
    const patch = state.addedPatch;
    const bust2 = patch && patch.files && patch.files['BUST2.BIN'];
    return !!(bust2 && typeof bust2.sha256 === 'string' && state.bytes && !isCeDisc() && !isJpDisc() &&
      normalizeSha(state.sha) === normalizeSha(bust2.sha256));
  }
  const isAddedContentType = t => t === 'addedCostume' || t === 'addedSong' || t === 'addedStage';
  function addedEntryCount() {
    return state.changes.filter(c => isAddedContentType(c.type)).length;
  }
  function addedEntryLimit(patch = state.addedPatch, computer = computerOn()) {
    if (computer && computerMaxEntries(patch) !== null) return computerMaxEntries(patch);
    return patch && patch.table && Number.isInteger(patch.table.max_entries) ? patch.table.max_entries : null;
  }
  const computerMaxEntries = patch => (patch && patch.computer_opponent && Number.isInteger(patch.computer_opponent.max_entries) ? patch.computer_opponent.max_entries : null);
  const addedEntriesFullMsg = max => `An original disc${computerOn() ? ' with the computer opponent' : ''} has room for at most ${max} added costumes, songs and stages together.`;
  // The computer opponent's code takes room from the list of added content. Returns '' while everything fits.
  function computerFullMsg() {
    const max = computerMaxEntries(state.addedPatch), count = addedEntryCount();
    return max === null || count <= max ? '' : `With the computer opponent, the disc has room for at most ${max} added costumes, songs and stages together, and My changes has ${count}. Remove ${count - max} of them or leave the computer opponent out.`;
  }
  function validAddedName(s) {
    if (typeof s !== 'string' || s.length < 1 || s.length > 15 || !s.trim()) return false;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code < 0x20 || code >= 0x7F) return false;
    }
    return true;
  }
  function addedStageSpecForRow(rowIndex, patch = state.addedPatch) {
    if (!Number.isInteger(rowIndex) || !patch || !Array.isArray(patch.stages)) return null;
    return patch.stages.find(s => s && Number.isInteger(s.stage) && Array.isArray(s.rows) && s.rows.includes(rowIndex)) || null;
  }
  function addedStageSpecByNumber(stageNum, patch = state.addedPatch) {
    if (!Number.isInteger(stageNum) || !patch || !Array.isArray(patch.stages)) return null;
    return patch.stages.find(s => s && s.stage === stageNum && Array.isArray(s.rows) && s.rows.length > 0) || null;
  }
  function assembleStageRow(baseRow, stageMembers) {
    const out = new Uint8Array(baseRow);
    const kids = AddedContent.children(out);
    for (const m of stageMembers) {
      if (!Number.isInteger(m.member) || m.member < 0 || m.member >= kids.length) {
        throw new Error(`Stage row does not have member ${m.member}.`);
      }
      const kid = kids[m.member];
      if (m.bytes.length !== kid.size) {
        throw new Error(`Stage member ${m.member} is ${fmt(m.bytes.length)} bytes, expected ${fmt(kid.size)} bytes.`);
      }
      out.set(m.bytes, kid.start);
    }
    return out;
  }
  function notifyCostumeCanAdd() {
    if (window.CostumePage && typeof window.CostumePage.setCanAdd === 'function') {
      window.CostumePage.setCanAdd(canAddCostumes());
    }
  }
  async function loadAddedPatch() {
    try {
      const r = await fetch('assets/added-content-patch.json');
      if (!r || !r.ok) return;
      const patch = await r.json();
      if (!patch || typeof patch !== 'object' || !patch.files) return;
      state.addedPatch = patch;
      notifyCostumeCanAdd();
      if (state.bytes) { renderChanges(); renderQueue(); }
    } catch (e) { /* leave add button hidden if the patch JSON fails to load */ }
  }
  const isDiscSongsOpen = () => !!(Array.isArray(state.discSongs) && state.discSongs.length > 0);
  // Another page hands over BUST2.BIN and the game program, not the disc file. USA charts need only those two.
  const usaExe = () => (state.exe && state.exe.bytes && /^SLUS_011\.59$/i.test(String(state.exe.name || '').trim()) ? state.exe.bytes : null);
  const ceExe = () => (state.exe && state.exe.bytes && window.SongDisc && typeof SongDisc.isCeExe === 'function' && SongDisc.isCeExe(state.exe.bytes) ? state.exe.bytes : null);
  let nextId = 1;
  let exporting = false;
  let repickSeq = 0;
  let lastSavedCue = null;
  let canDownload = { disc: false, bin: false, mod: false, bundle: false };

  function status(text, kind) { const el = $('status'); el.textContent = text; el.dataset.kind = kind || ''; }
  function statusErrors(intro, problems, hint) {
    const el = $('status');
    el.innerHTML = `${esc(intro)}<br>${problems.map(p => `• ${esc(p)}`).join('<br>')}${hint ? `<br>${esc(hint)}` : ''}`;
    el.dataset.kind = 'error';
  }
  function check(text, kind) { const el = $('importCheck'); el.innerHTML = text; el.dataset.kind = kind || ''; }

  /* ------------------------------------------------------------------ view-only discs (disc-access.js) */
  const readOnlyReason = () => (state.access && !state.access.editable ? state.access.reason : '');
  function assertEditable() { const reason = readOnlyReason(); if (reason) throw new Error(reason); }
  function applyReadOnly() {
    const reason = readOnlyReason();
    if (window.DiscAccess) { DiscAccess.use(state.access); DiscAccess.show($('readOnlyNote')); }
    for (const id of ['importFile', 'loadBundle', 'includeMoves', 'addSongSelect', 'addComputer']) if ($(id)) $(id).disabled = !!reason;
    if (reason) $('addChange').disabled = true;
    if (window.CostumePage && typeof window.CostumePage.setReadOnly === 'function') window.CostumePage.setReadOnly(reason);
  }

  /* ------------------------------------------------------------------ saved work */
  const isUint8Array = v => v instanceof Uint8Array || Object.prototype.toString.call(v) === '[object Uint8Array]';
  const isUint16Array = v => v instanceof Uint16Array || Object.prototype.toString.call(v) === '[object Uint16Array]';
  function clonePlain(val) {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'string' || t === 'number' || t === 'boolean') return val;
    if (t !== 'object') return undefined;
    if (isUint8Array(val) || isUint16Array(val)) return val;
    if (Array.isArray(val)) return val.map(clonePlain).filter(v => v !== undefined);
    // Drop non-plain objects (DOM nodes, handles, functions) so IndexedDB can clone the snapshot.
    const proto = Object.getPrototypeOf(val);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const cloned = clonePlain(v);
      if (cloned !== undefined) out[k] = cloned;
    }
    return out;
  }
  function cloneChangeForSnapshot(c) {
    const out = {};
    for (const [k, v] of Object.entries(c)) {
      if (k === 'id' || v === undefined) continue;
      if (isUint8Array(v) || isUint16Array(v)) { out[k] = v; continue; }
      const cloned = clonePlain(v);
      if (cloned !== undefined) out[k] = cloned;
    }
    return out;
  }
  const songSelectOn = () => !$('addSongSelect') || $('addSongSelect').checked;
  const computerOn = () => !!($('addComputer') && $('addComputer').checked);
  const canAddComputer = () => canAddCostumes() && computerMaxEntries(state.addedPatch) !== null;
  // Until the patch file has loaded, a ticked box still counts, so that saved work is not dropped in between.
  const computerWanted = () => computerOn() && !isCeDisc() && !isJpDisc() && (!state.addedPatch || canAddComputer());
  const hasOwnWork = () => state.changes.length > 0 || computerWanted();
  function resetDiscOptions() {
    if ($('addSongSelect')) $('addSongSelect').checked = true;
    if ($('addComputer')) $('addComputer').checked = false;
  }
  function snapshotSavedWork() {
    const snap = { v: 1, changes: state.changes.map(cloneChangeForSnapshot), name: $('modName').value, author: $('modAuthor').value };
    if (!songSelectOn()) snap.songSelect = false;
    if (computerWanted()) snap.computer = true;
    return snap;
  }
  function touchNames() {
    state.namesTyped = true;
    if (state.savedBar && state.sha && !readOnlyReason()) state.savedBar.touch();
  }
  // Names typed on this page win over the stored ones.
  function restoreNames(data) {
    if (state.namesTyped) return;
    if (typeof data.name === 'string') $('modName').value = data.name;
    if (typeof data.author === 'string') $('modAuthor').value = data.author;
  }
  // Changes are applied in list order, and a costume replaces whole rows with the dancer's sound bank in them.
  // Voices therefore stay last. A loaded mod file has no groups, so its voices are known by their label.
  const isVoiceChange = c => (c.group ? c.group.startsWith('voices:') : c.type === 'dfs' && / · voices \(/.test(c.label));
  const voicesLast = list => [...list.filter(c => !isVoiceChange(c)), ...list.filter(isVoiceChange)];
  function setChanges(next) {
    assertEditable();
    state.changes = voicesLast(next);
    if (state.savedBar && state.sha) state.savedBar.touch();
  }
  function resetChangesOnStartOver() {
    state.changes = [];
    state.namesTyped = false;
    $('modName').value = 'My BAG2 CE mod'; $('modAuthor').value = '';
    resetDiscOptions();
    clearSavedCue();
    renderChanges(); renderQueue();
  }
  function restoreChange(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.label !== 'string' || !raw.label) return null;
    if (typeof raw.type !== 'string' || !raw.type) return null;
    const file = typeof raw.file === 'string' ? raw.file : '';
    const sha = typeof raw.sha === 'string' ? raw.sha : '';
    const madeFor = raw.madeFor && typeof raw.madeFor === 'object' &&
      typeof raw.madeFor.sha === 'string' && typeof raw.madeFor.name === 'string'
      ? { sha: raw.madeFor.sha, name: raw.madeFor.name }
      : null;
    if (raw.type === 'discSong') {
      if (!Number.isInteger(raw.song) || raw.song < 0 || raw.song > LAST_CE_TRACK) return null;
      const hasXa = raw.xa !== undefined && raw.xa !== null;
      if (hasXa && (!isUint8Array(raw.xa) || raw.xa.byteLength === 0)) return null;
      const hasChart = raw.chart !== undefined && raw.chart !== null;
      if (hasChart && typeof raw.chart !== 'object') return null;
      const hasSeconds = raw.seconds !== undefined && raw.seconds !== null;
      if (hasSeconds && (typeof raw.seconds !== 'number' || !Number.isFinite(raw.seconds))) return null;
      if (!hasXa && !hasChart && !hasSeconds) return null;
      const item = {
        id: 0,
        label: raw.label,
        type: 'discSong',
        song: raw.song,
        title: typeof raw.title === 'string' ? raw.title : '',
        chart: hasChart ? clonePlain(raw.chart) : undefined,
        seconds: hasSeconds ? raw.seconds : undefined,
        xa: hasXa ? raw.xa : undefined,
        bytes: hasXa ? raw.xa : new Uint8Array(0),
        file,
        sha,
        partsLabel: typeof raw.partsLabel === 'string' ? raw.partsLabel : '',
        warnings: Array.isArray(raw.warnings) ? raw.warnings.filter(w => typeof w === 'string') : []
      };
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (raw.type === 'identity') {
      const archiveSha = normalizeSha(raw.archiveSha);
      if (!archiveSha) return null;
      const hasPic = raw.picture !== undefined && raw.picture !== null;
      const hasTitle = raw.title !== undefined && raw.title !== null;
      const hasVariant = raw.variant !== undefined && raw.variant !== null;
      if ((hasPic ? 1 : 0) + (hasTitle ? 1 : 0) + (hasVariant ? 1 : 0) !== 1) return null;
      if (hasPic) {
        const p = raw.picture;
        if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
        if (typeof p.id !== 'string' || !p.id.trim()) return null;
        const hasIndices = p.indices !== undefined && p.indices !== null;
        if (hasIndices && (!isUint8Array(p.indices) || p.indices.byteLength === 0)) return null;
        const hasPalettes = p.palettes !== undefined && p.palettes !== null;
        let palettes = null;
        if (hasPalettes) {
          if (!Array.isArray(p.palettes) || !p.palettes.length) return null;
          palettes = [];
          for (const pal of p.palettes) {
            if (pal === null || pal === undefined) { palettes.push(null); continue; }
            if (!isUint16Array(pal) || pal.length === 0) return null;
            palettes.push(pal);
          }
        }
        if (!hasIndices && (!palettes || !palettes.some(Boolean))) return null;
        if (p.palette !== undefined && p.palette !== null && p.palette !== 'replace') return null;
        const alsoChanges = Array.isArray(p.alsoChanges)
          ? p.alsoChanges.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim())
          : [];
        const sharedWith = Array.isArray(p.sharedWith)
          ? p.sharedWith.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim())
          : [];
        const picture = {
          id: p.id.trim(),
          indices: hasIndices ? p.indices : null,
          palettes,
          label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : raw.label,
          alsoChanges
        };
        if (sharedWith.length) picture.sharedWith = sharedWith;
        if (p.palette === 'replace') picture.palette = 'replace';
        const item = { id: 0, type: 'identity', label: raw.label, file, sha, archiveSha, picture };
        if (madeFor) item.madeFor = madeFor;
        return item;
      }
      if (hasVariant) {
        const v = raw.variant;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
        if (!Number.isInteger(v.slot) || v.slot < 0) return null;
        if (!Number.isInteger(v.object) || v.object < 0) return null;
        if (!Number.isInteger(v.variant) || v.variant < 0) return null;
        const p = v.portrait;
        if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
        if (!isUint16Array(p.palette) || p.palette.length === 0) return null;
        if (!isUint8Array(p.indices) || p.indices.byteLength === 0) return null;
        const n = v.name;
        if (!n || typeof n !== 'object' || Array.isArray(n)) return null;
        if (!Number.isInteger(n.width) || n.width <= 0 || n.width > 255) return null;
        if (!Number.isInteger(n.height) || n.height <= 0 || n.height > 255) return null;
        if ((n.width * n.height) % 8 !== 0) return null;
        if (!isUint8Array(n.indices) || n.indices.length !== n.width * n.height) return null;
        for (let i = 0; i < n.indices.length; i++) if (n.indices[i] > 15) return null;
        const fRes = copyVariantFiles(v.files);
        if (!fRes.ok) return null;
        const label = typeof v.label === 'string' && v.label.trim() ? v.label.trim() : raw.label;
        const baseLabel = typeof v.baseLabel === 'string' ? v.baseLabel.trim() : '';
        const variant = {
          slot: v.slot,
          object: v.object,
          variant: v.variant,
          files: fRes.files,
          portrait: { palette: new Uint16Array(p.palette), indices: new Uint8Array(p.indices) },
          name: { width: n.width, height: n.height, indices: new Uint8Array(n.indices) },
          label,
          baseLabel
        };
        const item = { id: 0, type: 'identity', label: raw.label, file, sha, archiveSha, variant };
        if (madeFor) item.madeFor = madeFor;
        return item;
      }
      const t = raw.title;
      if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
      if (!Number.isInteger(t.track) || t.track < 0) return null;
      const maxW = (window.CeIdentity && CeIdentity.TITLE_MAX_WIDTH) || 252;
      if (!Number.isInteger(t.width) || t.width <= 0 || t.width > maxW) return null;
      if (!isUint8Array(t.indices) || t.indices.byteLength === 0 || t.indices.byteLength % t.width !== 0) return null;
      for (let i = 0; i < t.indices.length; i++) if (t.indices[i] > 15) return null;
      if (t.titleGroup !== undefined && t.titleGroup !== null && typeof t.titleGroup !== 'string') return null;
      const titleGroup = typeof t.titleGroup === 'string' && t.titleGroup.trim() ? t.titleGroup.trim() : '';
      const title = {
        track: t.track,
        width: t.width,
        indices: t.indices,
        text: typeof t.text === 'string' ? t.text : '',
        name: typeof t.name === 'string' ? t.name : ''
      };
      if (titleGroup) title.titleGroup = titleGroup;
      const item = { id: 0, type: 'identity', label: raw.label, file, sha, archiveSha, title };
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (raw.type === 'addedCostume') {
      if (!Number.isInteger(raw.dancer) || raw.dancer < 0 || raw.dancer >= 18) return null;
      if (raw.base !== 0 && raw.base !== 1) return null;
      if (typeof raw.name !== 'string' || raw.name.length < 1 || raw.name.length > 15) return null;
      for (let i = 0; i < raw.name.length; i++) {
        const code = raw.name.charCodeAt(i);
        if (code < 0x20 || code >= 0x7F) return null;
      }
      if (!Number.isInteger(raw.size) || raw.size < 0) return null;
      if (raw.bytes !== undefined && raw.bytes !== null && !isUint8Array(raw.bytes)) return null;
      if (!Array.isArray(raw.modelRows) || raw.modelRows.length !== 2) return null;
      if (!raw.modelRows.every(r => Number.isInteger(r) && r >= 0 && r < state.toc.rows.length)) return null;
      if (!Array.isArray(raw.pictures) || !Array.isArray(raw.models)) return null;
      const seenPics = new Set();
      const pictures = [];
      for (const p of raw.pictures) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
        if (!Number.isInteger(p.child) || p.child < 0 || seenPics.has(p.child)) return null;
        if (!isUint8Array(p.bytes) || p.bytes.byteLength === 0) return null;
        seenPics.add(p.child);
        pictures.push({ child: p.child, bytes: p.bytes });
      }
      const seenMods = new Set();
      const models = [];
      for (const m of raw.models) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
        if (!Number.isInteger(m.child) || m.child < 0 || seenMods.has(m.child)) return null;
        if (!isUint8Array(m.bytes) || m.bytes.byteLength === 0) return null;
        seenMods.add(m.child);
        models.push({ child: m.child, bytes: m.bytes });
      }
      let dances = null;
      if (raw.dances !== undefined && raw.dances !== null) {
        const dn = raw.dances;
        if (!dn || typeof dn !== 'object' || Array.isArray(dn)) return null;
        if (!isUint8Array(dn.bytes) || dn.bytes.byteLength === 0) return null;
        if (dn.key !== null && dn.key !== `${raw.dancer}:${raw.base}`) return null;
        if (typeof dn.steps !== 'string' || typeof dn.label !== 'string') return null;
        dances = { key: dn.key, steps: dn.steps, label: dn.label, bytes: new Uint8Array(dn.bytes) };
      }
      if (!pictures.length && !models.length && !dances) return null;
      let matchName = null;
      if (raw.matchName !== undefined && raw.matchName !== null) {
        const mn = raw.matchName;
        if (!mn || typeof mn !== 'object' || Array.isArray(mn)) return null;
        if (typeof mn.file !== 'string') return null;
        if (!Number.isInteger(mn.width) || mn.width <= 0) return null;
        if (!Number.isInteger(mn.height) || mn.height <= 0) return null;
        if (!isUint8Array(mn.indices) || mn.indices.length !== mn.width * mn.height) return null;
        for (let i = 0; i < mn.indices.length; i++) if (mn.indices[i] > 15) return null;
        matchName = {
          file: mn.file,
          width: mn.width,
          height: mn.height,
          indices: new Uint8Array(mn.indices)
        };
        if (isUint8Array(mn.preview) && mn.preview.length === mn.indices.length * 4) matchName.preview = new Uint8Array(mn.preview);
      }
      let menu = null;
      if (raw.menu !== undefined && raw.menu !== null) {
        if (!raw.menu || typeof raw.menu !== 'object' || Array.isArray(raw.menu)) return null;
        const keys = Object.keys(raw.menu);
        if (!keys.length) return null;
        menu = {};
        for (const k of keys) {
          const slot = ADDED_MENU_BY_KEY.get(k);
          if (!slot) return null;
          const p = raw.menu[k];
          if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
          if (typeof p.file !== 'string') return null;
          if (!Number.isInteger(p.width) || p.width <= 0) return null;
          if (!Number.isInteger(p.height) || p.height <= 0) return null;
          if (slot.defaultWidth && (p.width !== slot.defaultWidth || p.height !== slot.defaultHeight)) return null;
          if (!isUint8Array(p.indices) || p.indices.length !== p.width * p.height) return null;
          if (slot.bpp === 4) {
            for (let i = 0; i < p.indices.length; i++) if (p.indices[i] > 15) return null;
          }
          if (!Array.isArray(p.palettes) || p.palettes.length !== slot.paletteCount) return null;
          const palettes = [];
          for (const pal of p.palettes) {
            if (!isUint16Array(pal) || pal.length !== slot.paletteSize) return null;
            palettes.push(new Uint16Array(pal));
          }
          const copy = {
            file: p.file,
            width: p.width,
            height: p.height,
            indices: new Uint8Array(p.indices),
            palettes
          };
          if (isUint8Array(p.preview) && p.preview.length === p.indices.length * 4) copy.preview = new Uint8Array(p.preview);
          menu[k] = copy;
        }
      }
      const item = {
        id: 0,
        label: raw.label,
        type: 'addedCostume',
        file,
        sha,
        bytes: new Uint8Array(0),
        size: raw.size,
        dancer: raw.dancer,
        base: raw.base,
        name: raw.name,
        modelRows: raw.modelRows.slice(),
        pictures,
        models
      };
      if (dances) item.dances = dances;
      if (matchName) item.matchName = matchName;
      if (menu) item.menu = menu;
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (raw.type === 'addedSong') {
      if (typeof raw.name !== 'string' || raw.name.length < 1 || raw.name.length > 15 || !raw.name.trim()) return null;
      for (let i = 0; i < raw.name.length; i++) {
        const code = raw.name.charCodeAt(i);
        if (code < 0x20 || code >= 0x7F) return null;
      }
      if (!Number.isInteger(raw.seconds) || raw.seconds < 1) return null;
      if (!raw.chart || typeof raw.chart !== 'object' || Array.isArray(raw.chart)) return null;
      if (!isUint8Array(raw.xa) || raw.xa.byteLength === 0 || raw.xa.byteLength % XA_SECTOR_BYTES !== 0) return null;
      if (raw.bytes !== undefined && raw.bytes !== null && !isUint8Array(raw.bytes)) return null;
      const item = {
        id: 0,
        type: 'addedSong',
        label: raw.label,
        name: raw.name,
        seconds: raw.seconds,
        chart: clonePlain(raw.chart) || raw.chart,
        xa: raw.xa,
        bytes: raw.xa,
        file,
        sha,
        partsLabel: typeof raw.partsLabel === 'string' ? raw.partsLabel : ''
      };
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (raw.type === 'addedStage') {
      if (!Number.isInteger(raw.stage) || raw.stage < 0 || raw.stage > 11) return null;
      if (!validAddedName(raw.name)) return null;
      if (!Number.isInteger(raw.size) || raw.size < 0) return null;
      if (raw.bytes !== undefined && raw.bytes !== null && !isUint8Array(raw.bytes)) return null;
      if (!Array.isArray(raw.members) || !raw.members.length || raw.members.length > 4) return null;
      const seen = new Set();
      const stageMembers = [];
      for (const m of raw.members) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
        if (!Number.isInteger(m.member) || m.member < 0 || seen.has(m.member)) return null;
        if (!isUint8Array(m.bytes) || m.bytes.byteLength === 0) return null;
        seen.add(m.member);
        stageMembers.push({ member: m.member, bytes: new Uint8Array(m.bytes) });
      }
      const item = {
        id: 0,
        type: 'addedStage',
        label: raw.label,
        stage: raw.stage,
        name: raw.name,
        file,
        sha,
        bytes: new Uint8Array(0),
        size: raw.size,
        members: stageMembers
      };
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (!isUint8Array(raw.bytes) || raw.bytes.byteLength === 0) return null;
    if (raw.type === 'song') {
      if (!Number.isInteger(raw.track)) return null;
      const item = {
        id: 0,
        label: raw.label,
        type: 'song',
        track: raw.track,
        songName: typeof raw.songName === 'string' ? raw.songName : '',
        format: typeof raw.format === 'string' ? raw.format : '',
        file,
        sha,
        bytes: raw.bytes,
        pkg: raw.pkg && typeof raw.pkg === 'object' ? clonePlain(raw.pkg) : null
      };
      if (madeFor) item.madeFor = madeFor;
      return item;
    }
    if (!Array.isArray(raw.ops) || !raw.ops.length) return null;
    const ops = [];
    for (const o of raw.ops) {
      if (!o || typeof o !== 'object') return null;
      if (!Number.isInteger(o.row) || o.row < 0 || o.row >= state.toc.rows.length) return null;
      if (o.member !== null && o.member !== undefined) {
        if (!Number.isInteger(o.member) || o.member < 0) return null;
        let ms = null;
        try { ms = members(o.row); } catch (e) { return null; }
        if (!ms || o.member >= ms.length) return null;
        ops.push({ row: o.row, member: o.member });
      } else {
        ops.push({ row: o.row, member: null });
      }
    }
    const item = {
      id: 0,
      label: raw.label,
      type: raw.type,
      file,
      sha,
      bytes: raw.bytes,
      pkg: raw.pkg && typeof raw.pkg === 'object' ? clonePlain(raw.pkg) : null,
      ops
    };
    if (typeof raw.group === 'string' && raw.group) {
      item.group = raw.group;
      if (typeof raw.groupLabel === 'string') item.groupLabel = raw.groupLabel;
    }
    if (madeFor) item.madeFor = madeFor;
    return item;
  }
  function applySavedWork(data, replace) {
    if (readOnlyReason()) return false;
    if (!data || typeof data !== 'object' || data.v !== 1 || !Array.isArray(data.changes)) return false;
    if (!state.bytes || !state.toc || !Array.isArray(state.toc.rows)) return false;
    // "Use theirs" after a conflict with another tab: the stored work takes the place of this page's.
    const wantsComputer = data.computer === true;
    if (replace && (wantsComputer || data.changes.some(restoreChange))) { state.changes = []; state.namesTyped = false; resetDiscOptions(); clearSavedCue(); }
    // Changes already on the page (loaded mod, queue item taken during lookup, or strays from another file) win.
    const existingGroups = new Set(state.changes.filter(c => c.group).map(c => c.group));
    // Only the page's own labels count: the stored list may hold two changes with one label (two queue items of the same name).
    const pageLabels = new Set(state.changes.map(c => c.label));
    const usedSongs = new Set(state.changes.filter(c => c.type === 'discSong').map(c => c.song));
    const pagePics = state.changes.filter(c => c.type === 'identity' && c.picture).map(c => c.picture);
    const usedPicIds = new Set(pagePics.map(p => p.id));
    const usedTitleTracks = new Set(state.changes.filter(c => c.type === 'identity' && c.title).map(c => c.title.track));
    const usedAddedCostumes = new Set(state.changes.filter(c => c.type === 'addedCostume').map(c => `${c.dancer}:${c.name.toLowerCase()}`));
    const usedAddedSongs = new Set(state.changes.filter(c => c.type === 'addedSong').map(c => c.name.toLowerCase()));
    const usedAddedStages = new Set(state.changes.filter(c => c.type === 'addedStage').map(c => c.name.toLowerCase()));
    let addedSongTotal = state.changes.filter(c => c.type === 'addedSong').length;
    let addedTotal = addedEntryCount();
    // Saved work is never cut to the smaller limit of the computer opponent; the page says it when there is too much.
    const maxAddedEntries = addedEntryLimit(state.addedPatch, false);
    const maxAddedSongs = state.addedPatch && state.addedPatch.songs && Array.isArray(state.addedPatch.songs.tracks)
      ? state.addedPatch.songs.tracks.length
      : null;
    const usedVariantSlots = new Set(state.changes.filter(c => c.type === 'identity' && c.variant).map(c => c.variant.slot));
    const picsShare = (a, b) => !!(a && b && (
      (Array.isArray(a.sharedWith) && a.sharedWith.includes(b.id)) ||
      (Array.isArray(b.sharedWith) && b.sharedWith.includes(a.id)) ||
      (Array.isArray(a.alsoChanges) && a.alsoChanges.includes(b.label)) ||
      (Array.isArray(b.alsoChanges) && b.alsoChanges.includes(a.label))
    ));
    const toAdd = [];
    let usable = 0;
    for (const raw of data.changes) {
      const item = restoreChange(raw);
      if (!item) continue;
      usable++;
      if (item.group && existingGroups.has(item.group)) continue;
      if (item.type === 'discSong' && usedSongs.has(item.song)) continue;
      if (item.type === 'identity' && item.picture) {
        if (usedPicIds.has(item.picture.id)) continue;
        if (pagePics.some(p => picsShare(p, item.picture))) continue;
        for (let k = toAdd.length - 1; k >= 0; k--) {
          if (toAdd[k].type === 'identity' && toAdd[k].picture && picsShare(toAdd[k].picture, item.picture)) {
            usedPicIds.delete(toAdd[k].picture.id);
            toAdd.splice(k, 1);
          }
        }
      }
      if (item.type === 'identity' && item.title && usedTitleTracks.has(item.title.track)) continue;
      if (item.type === 'addedCostume') {
        const key = `${item.dancer}:${item.name.toLowerCase()}`;
        if (usedAddedCostumes.has(key)) continue;
        if (maxAddedEntries !== null && addedTotal >= maxAddedEntries) continue;
      }
      if (item.type === 'addedSong') {
        const key = item.name.toLowerCase();
        if (usedAddedSongs.has(key)) continue;
        if (maxAddedSongs !== null && addedSongTotal >= maxAddedSongs) continue;
        if (maxAddedEntries !== null && addedTotal >= maxAddedEntries) continue;
      }
      if (item.type === 'addedStage') {
        const key = item.name.toLowerCase();
        if (usedAddedStages.has(key)) continue;
        if (maxAddedEntries !== null && addedTotal >= maxAddedEntries) continue;
      }
      if (item.type === 'identity' && item.variant && usedVariantSlots.has(item.variant.slot)) continue;
      // Names, pictures, costumes, added songs and added stages are told apart by id, track, slot or name above; two of them may share a label.
      if (item.type !== 'identity' && !isAddedContentType(item.type) && pageLabels.has(item.label)) continue;
      item.id = nextId++;
      if (item.type === 'discSong') usedSongs.add(item.song);
      if (item.type === 'identity' && item.picture) usedPicIds.add(item.picture.id);
      if (item.type === 'identity' && item.title) usedTitleTracks.add(item.title.track);
      if (item.type === 'addedCostume') {
        usedAddedCostumes.add(`${item.dancer}:${item.name.toLowerCase()}`);
        addedTotal++;
      }
      if (item.type === 'addedSong') {
        usedAddedSongs.add(item.name.toLowerCase());
        addedSongTotal++;
        addedTotal++;
      }
      if (item.type === 'addedStage') {
        usedAddedStages.add(item.name.toLowerCase());
        addedTotal++;
      }
      if (item.type === 'identity' && item.variant) usedVariantSlots.add(item.variant.slot);
      toAdd.push(item);
    }
    if (!usable && !wantsComputer) return false;
    if (toAdd.length) {
      state.changes = voicesLast(state.changes.concat(toAdd));
      clearSavedCue();
    }
    restoreNames(data);
    if ($('addSongSelect')) $('addSongSelect').checked = data.songSelect !== false;
    if (wantsComputer && $('addComputer')) $('addComputer').checked = true;
    renderChanges();
    renderQueue();
    return true;
  }
  async function openSavedWork(fileKey, name, opened) {
    // A view-only disc has no work of its own, and changes made for another disc must not be stored under it.
    if (!state.savedBar || !fileKey || readOnlyReason()) return;
    const hadChanges = hasOwnWork();
    let hadExistingAtApply = false;
    let restored = false;
    try {
      restored = await state.savedBar.open({
        fileKey,
        name,
        snapshot: snapshotSavedWork,
        hasWork: hasOwnWork,
        apply: (data, opts) => {
          hadExistingAtApply = hasOwnWork();
          return applySavedWork(data, !!(opts && opts.replace));
        },
        onStartOver: resetChangesOnStartOver
      });
    } catch (e) {
      return;
    }
    if (state.opened !== opened) return;
    // Save carried-over or mid-lookup changes under this file's key too.
    if (hasOwnWork() && (!restored || hadChanges || hadExistingAtApply)) {
      state.savedBar.touch();
    }
  }

  /* ------------------------------------------------------------------ data */
  async function sha256(buf) {
    const d = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(d), x => x.toString(16).padStart(2, '0')).join('');
  }
  async function gunzip(buf) {
    const b = new Uint8Array(buf);
    if (b[0] !== 0x1f || b[1] !== 0x8b) return b;
    const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function catalogFiles() {
    const pointer = await LocalSource.fetchJson('data/ce/current.json', u => fetch(u, { cache: 'no-cache' }));
    if (!pointer) return null;
    const manifest = await (await fetch(pointer.folder + '/manifest.json')).json();
    const catalog = await (await fetch(pointer.folder + '/' + manifest.catalog)).json();
    return { base: pointer.folder + '/', manifest, catalog };
  }
  async function loadHosted() {
    const opened = state.opened;
    try {
      status('Reading the hosted data index…');
      const hosted = await catalogFiles();
      state.hostedChecked = true;
      if (!hosted) {
        $('loadHosted').hidden = true;
        $('dataSummary').textContent = 'Open your own Bust a Groove 2 disc image (.bin).';
        status('Open your own Bust a Groove 2 disc image (.bin). Files stay in this browser.');
        return;
      }
      const { base, manifest, catalog } = hosted;
      state.hostedManifest = manifest;
      state.hostedCatalog = catalog;
      const info = manifest.bust2_bin, out = new Uint8Array(info.bytes);
      let done = 0;
      const bar = $('dataProgress'); bar.hidden = false; bar.max = info.bytes; bar.value = 0;
      const queue = info.parts.slice();
      const worker = async () => {
        while (queue.length) {
          const p = queue.shift();
          const r = await fetch(base + p.name);
          if (!r.ok) throw new Error(`Could not download ${p.name} (HTTP ${r.status}).`);
          const raw = await gunzip(await r.arrayBuffer());
          if (raw.length !== p.bytes || await sha256(raw) !== p.sha256) throw new Error(`${p.name} failed its checksum.`);
          out.set(raw, p.offset); done += p.bytes; bar.value = done;
          status(`Downloading the CE game data: ${(done / 1048576).toFixed(1)} of ${(info.bytes / 1048576).toFixed(1)} MiB`);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      const sha = await sha256(out);
      if (sha !== info.sha256) throw new Error('The assembled BUST2.BIN does not match the published checksum.');
      bar.hidden = true;
      if (state.opened !== opened) return;   // a disc was opened during the download
      state.fileId = null;
      useData(out, sha, catalog, manifest, 'Hosted CE candidate',
        { version: window.GameVersion ? GameVersion.identify({ rows: GameVersion.archiveInfo(out).rows, bust2Sha: sha, discSha: manifest.disc_image_sha256 }) : null });
    } catch (e) { status(e.message, 'error'); }
  }

  // The builder edits an unpacked archive. The copy on a CE disc is compressed, so it is unpacked first.
  async function prepareArchive(archive) {
    if (archive.sha) return archive;
    const stored = archive.bytes, storedSha = await sha256(stored);
    if (!BustPackage.isCompressedArchive(stored)) return { ...archive, sha: storedSha, stored, storedSha, compressed: false };
    if (!window.LocalBust2) throw new Error('The compressed BUST2.BIN reader did not load.');
    status(`Unpacking the BUST2.BIN of ${archive.name}…`);
    const packed = await LocalBust2.open(stored);
    const bytes = await LocalBust2.expand(packed);
    return { ...archive, bytes, sha: await sha256(bytes), stored, storedSha, compressed: true, directory: packed.entries };
  }
  function versionFacts(archive, exe) {
    return {
      rows: GameVersion.archiveInfo(archive.stored).rows, compressed: archive.compressed, bust2Sha: archive.storedSha,
      exeName: exe && GameVersion.isBootFile(exe.name) ? exe.name : null, ceCredit: !!exe && GameVersion.hasCeCredit(exe.bytes),
    };
  }
  function showVersion(version, note) {
    const box = $('versionBox');
    box.hidden = !version;
    if (!version) return;
    const mark = { original: 'Original', modified: 'Modified', known: 'Known build', unlisted: 'Build not in the list' }[version.state];
    box.dataset.region = version.region;
    box.innerHTML = `<strong>${esc(version.label)}</strong>${mark && !note ? `<br>${esc(mark)}` : ''}` +
      `${note || version.detail ? `<br>${esc(note || version.detail)}` : ''}`;
  }
  /* Only the hash of the whole disc image names a CE build, so it is read in the background after opening. */
  async function nameCeBuild(disc, facts, opened, savedId) {
    const before = GameVersion.identify(facts);
    try {
      const discSha = await GameVersion.hashBlob(disc, { onProgress: (done, total) => {
        if (state.opened === opened) showVersion(before, `Finding out which build this is: ${Math.floor(done / total * 100)}%`);
      } });
      if (state.opened === opened) showVersion(GameVersion.identify({ ...facts, discSha }));
      const id = savedId ? await savedId : state.fileId;
      if (id && window.GameFile && typeof GameFile.setDiscSha === 'function') GameFile.setDiscSha(id, discSha).catch(() => {});
    } catch (e) {
      if (state.opened === opened) showVersion(before, `The build could not be checked: ${e.message}`);
    }
  }
  // A Japanese disc is listed by name when its game program is at hand and has the known tables.
  function jpCatalog(archive, exe) {
    if (exe && exe.bytes) {
      try { return LocalSource.chooseCatalog({ bytes: archive.bytes, sha: archive.sha, exe: exe.bytes, hosted: null, directory: archive.directory }); }
      catch (e) { /* unknown tables: every file is still reachable by row */ }
    }
    return { catalog: plainCatalog(archive.sha), origin: 'plain' };
  }
  const plainCatalog = sha => ({ build: { layout: 'jp', bust2_bin_sha256: sha }, characters: [], stages: [], songs: [],
    missing: ['Dancers and stages cannot be listed by name for this Japanese disc. "Any row" opens every file.'] });

  async function loadOwn(files, restored = null) {
    const list = restored ? [] : Array.from(files || []);
    if (!restored && !list.length) return;
    const pick = ++state.picks;   // a later pick replaces this one, also while it is still loading
    try {
      let picked;
      if (restored) {
        const label = restored.from || restored.name || 'BUST2.BIN';
        status(`Reading ${label}…`);
        picked = { archive: { name: label, bytes: restored.bytes }, exe: restored.exe || null, disc: null };
      } else {
        status(`Reading ${list.map(f => f.name).join(' and ')}…`);
        if (!window.GameFile || typeof GameFile.readPicked !== 'function') {
          throw new Error('The game disc reader did not load.');
        }
        picked = await GameFile.readPicked(list, status);
      }
      if (state.picks !== pick) return;
      let archive = picked.archive;
      const exe = picked.exe;
      const disc = picked.disc || null;
      archive = await prepareArchive(archive);
      const { bytes, sha } = archive;
      if (!state.hostedCatalog && !state.hostedChecked) {
        const hosted = await catalogFiles();
        state.hostedChecked = true;
        if (hosted) {
          state.hostedManifest = hosted.manifest;
          state.hostedCatalog = hosted.catalog;
        }
      }
      if (state.picks !== pick) return;
      const facts = window.GameVersion ? versionFacts(archive, exe) : null;
      if (facts && restored && restored.discSha) facts.discSha = restored.discSha;
      let version = facts && GameVersion.identify(facts);
      const chosen = version && version.region === 'jp' ? jpCatalog(archive, exe)
        : LocalSource.chooseCatalog({ bytes, sha, exe: exe ? exe.bytes : null, hosted: state.hostedCatalog, directory: archive.directory });
      if (chosen.origin === 'need-exe') {
        status('Choose your game disc (.bin) to continue.', 'error');
        return;
      }
      if (restored) state.fileId = restored.id || null;
      if (facts && exe && chosen.catalog.build) {
        facts.layout = chosen.catalog.build.layout || null;
        version = GameVersion.identify(facts);
      }
      const hostedMeta = chosen.origin === 'hosted' || chosen.origin === 'hosted-mismatch';
      useData(bytes, sha, chosen.catalog, hostedMeta ? state.hostedManifest : null, archive.name, { archive, version, disc, exe });
      let savedId = null;
      if (!restored && window.GameFile && typeof GameFile.save === 'function') {
        savedId = GameFile.save({
          name: disc ? 'BUST2.BIN' : archive.name,
          from: disc ? disc.name : '',
          bytes: archive.stored,
          exe: exe ? { name: exe.name, bytes: exe.bytes } : null,
          discSha: null
        }).then(id => {
          if (state.picks === pick) state.fileId = id || null;
          return id;
        }).catch(() => {
          if (state.picks === pick) status('The other pages cannot use this file because browser storage refused it. The builder itself still works.', 'warn');
          return null;
        });
      }
      if (chosen.origin === 'plain') {
        document.querySelector('.panel-tabs button[data-kind=archive]').click();
        status(`Read ${state.toc.rows.length} rows. Use "Any row" to pick a file.`, 'ok');
      } else if (chosen.origin === 'disc') {
        status(`Read ${chosen.catalog.characters.length} dancers from your disc files.`, 'ok');
      } else if (chosen.origin === 'hosted-mismatch') {
        status(`${archive.name} differs from the build the catalog describes; dancer and stage rows may not match it. "Any row" always works.`, 'warn');
      }
      const strays = state.changes.filter(fromOtherFile).length;
      if (strays && !readOnlyReason()) status(`${$('status').textContent} My changes still holds ${strays} change(s) made for another game file. Remove them, or open that file again, before you download.`, 'warn');
      if (disc && version && version.region === 'ce') nameCeBuild(disc, facts, state.opened, savedId);
    } catch (e) { if (state.picks === pick) status(e.message, 'error'); }
  }
  function useData(bytes, sha, catalog, manifest, source, { archive = null, version = null, disc = null, exe = null } = {}) {
    if (!window.BAG2ArchiveEdit) { status('The archive engine did not load, so the builder cannot start.', 'error'); return; }
    if (state.savedBar) state.savedBar.close();
    // Changes stay when another file is opened, here or on another page, but remember which file they were made for.
    if (state.sha && state.sha !== sha) for (const c of state.changes) if (!c.madeFor && c.type !== 'song') c.madeFor = { sha: state.sha, name: state.source };
    state.source = source;
    state.bytes = bytes; state.sha = sha; state.catalog = catalog; state.manifest = manifest;
    state.opened++;
    state.stored = archive; state.disc = disc || null; state.exe = exe || null; state.version = version || null;
    // Without an archive of the user's own this is the site's Community Edition data, checked against its published checksum.
    state.access = window.DiscAccess && archive ? DiscAccess.of({ archive: archive.stored, exe }) : null;
    applyReadOnly();
    state.guard = window.ExportGuard ? ExportGuard.create({ bust2: bytes, exe: exe ? exe.bytes : null }) : null;
    state.discSongs = null; state.discSongsError = null; state.discSongsLoading = false;
    state.identityMap = null;
    state.editsSha = archive ? archive.storedSha : sha;   // the 3D viewer files its edits under the hash of the file as opened
    clearSavedCue();
    hideDiscRepick();
    showVersion(version);
    $('extractBust2').hidden = !archive || ceLocked(); $('extractUnpacked').hidden = !archive || !archive.compressed || ceLocked();
    $('downloadBin').hidden = ceLocked();
    state.toc = BAG2ArchiveEdit.readToc(bytes);
    $('dataSummary').innerHTML = `<strong>${esc(source)}</strong><br>BUST2.BIN · ${fmt(bytes.length)} bytes · ${state.toc.rows.length} rows<br>SHA-256 <code>${sha.slice(0, 16)}…</code>` + (catalog.missing || []).map(m => `<br>${esc(m)}`).join('');
    status(readOnlyReason() ? 'Game data ready. Pick a file to view or download.' : 'Game data ready. Pick something to replace.', 'ok');
    fillDancers(); fillStages(); fillSongs(); fillRowPages();
    if (window.CostumePage && typeof window.CostumePage.onArchive === 'function') window.CostumePage.onArchive(catalog.characters.length ? bytes : null, catalog, state.guard);
    notifyCostumeCanAdd();
    renderChanges();
    renderQueue();
    openSavedWork(sha, source, state.opened);
    const shouldLoadSongs = isCeDisc()
      ? Boolean(state.disc && window.DiscImage && window.CeArchiveSave && window.SongDisc)
      : Boolean((usaExe() || (state.disc && window.DiscImage)) && window.SongDisc && !isJpDisc());
    if (shouldLoadSongs) {
      loadDiscSongs(state.opened);
    }
  }

  /* ------------------------------------------------------------------ archive helpers */
  // Content made for the Community Edition can be viewed and replaced, but not saved as a file (export-guard.js).
  const ceLocked = () => !!(state.guard && state.guard.locked);
  const mayExtract = bytes => !ceLocked() || state.guard.fileOk(bytes);
  const row = i => BAG2ArchiveEdit.rowBytes(state.bytes, i);
  const isDfs = b => b.length >= 8 && String.fromCharCode(...b.subarray(0, 4)) === 'DFS_';
  function members(i) { const b = row(i); return isDfs(b) ? BAG2ArchiveEdit.parseDfs(b).children : null; }
  function typeOf(b) {
    if (!b || b.length < 4) return { type: 'raw', label: 'Data' };
    const m = String.fromCharCode(...b.subarray(0, 4));
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (m === 'DFS_') return { type: 'dfs', label: 'Package (DFS_)' };
    if (m === 'DBI_') return { type: 'code', label: 'Code overlay (DBI_)' };
    if (m === 'BPE_') return { type: 'raw', label: 'Compressed (BPE_)' };
    if (m === 'SEDT' || m === 'pBAV' || m === 'VAGp') return { type: 'sound', label: 'Sound data' };
    if (b.length >= 8 && v.getUint32(0, true) === 16 && [0, 1, 8, 9].includes(v.getUint32(4, true))) return { type: 'tim', label: 'Texture (TIM)' };
    if (b.length >= 20 && v.getUint32(0, true) > 0 && v.getUint32(0, true) < 1000 && v.getInt32(4, true) === -1) return { type: 'model', label: 'Model' };
    try { if (BAG2Motion.animList(b).length > 4) return { type: 'motions', label: 'Motion bank' }; } catch (e) { /* not a bank */ }
    return { type: 'raw', label: 'Data' };
  }
  function partButton(container, text, sub, onClick, disabled) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'part'; b.disabled = !!disabled;
    b.innerHTML = `${esc(text)}${sub ? `<small>${esc(sub)}</small>` : ''}`;
    b.addEventListener('click', () => { for (const o of document.querySelectorAll('.part[aria-pressed=true]')) o.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-pressed', 'true'); onClick(); });
    container.appendChild(b);
    return b;
  }

  /* ------------------------------------------------------------------ targets */
  // target = { label, type, ops: [{row, member}] (null member = whole row), current: Uint8Array, notes: [] }
  function setTarget(t) {
    state.target = t; state.pending = null;
    $('addChange').disabled = true; check('');
    $('importPreview').innerHTML = '';
    const where = t.type === 'song' ? `CE track ${t.track}` : t.ops.map(o => `row ${o.row}${o.member != null ? ` member ${o.member}` : ' (whole row)'}`).join(', ');
    $('targetBox').innerHTML = `<strong>${esc(t.label)}</strong><br>${esc(typeLabel(t.type))} · ${esc(where)}${t.current ? ` · ${fmt(t.current.length)} bytes` : ''}${(t.notes || []).map(n => `<br><span class="note">${esc(n)}</span>`).join('')}`;
    $('importHint').textContent = hintFor(t.type);
    $('importFile').value = '';
    $('timOptions').hidden = t.type !== 'tim';
    if (t.type === 'tim') {
      const tim = BAG2Model.parseTim(t.current);
      $('clutRow').innerHTML = Array.from({ length: tim.clutRows }, (_, i) => `<option value="${i}">${i}</option>`).join('');
    }
    $('currentPreview').innerHTML = '';
    if (t.type === 'tim') $('currentPreview').appendChild(timCanvas(BAG2Model.parseTim(t.current), 0, 'Now'));
    // Extract: the file as it is now, to edit and import back.
    const kept = !!t.current && !mayExtract(t.current);
    $('extractRaw').hidden = !t.current || kept; $('extractPng').hidden = t.type !== 'tim' || kept;
    if (kept) $('targetBox').innerHTML += `<br><span class="note">${esc(state.guard.message)}</span>`;
  }
  function extractName(t, ext) {
    const o = t.ops[0];
    return `${t.label.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}_row${o.row}${o.member != null ? '_m' + o.member : ''}.${ext}`;
  }
  function extractCurrent(png) {
    const t = state.target;
    if (!t || !t.current) return;
    if (!mayExtract(t.current)) { status(state.guard.message, 'warn'); return; }
    if (!png) {
      const ext = { tim: 'tim', model: 'bin', motions: 'bin', stage: 'dfs', dfs: 'dfs', code: 'dbi' }[t.type] || 'bin';
      save(t.current.slice(), extractName(t, ext));
      status(`Saved ${extractName(t, ext)} (${fmt(t.current.length)} bytes). Edit it and import it back here.`, 'ok');
      return;
    }
    const tim = BAG2Model.parseTim(t.current), row = Number($('clutRow').value) || 0;
    const c = document.createElement('canvas'); c.width = tim.width; c.height = tim.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(BAG2Model.timRgba(tim, Math.min(row, tim.clutRows - 1))), tim.width, tim.height), 0, 0);
    c.toBlob(b => { save(b, extractName(t, 'png')); status(`Saved ${extractName(t, 'png')} (colour row ${row}). Keep the size ${tim.width}×${tim.height}; transparent pixels stay transparent.`, 'ok'); }, 'image/png');
  }
  const typeLabel = t => ({ tim: 'Texture', model: 'Model', motions: 'Motion bank', stage: 'Stage package', dfs: 'Package', code: 'Code', sound: 'Sound data', song: 'Song (mod file)', discSong: 'Song (disc)', identity: 'Name or picture', addedCostume: 'New costume', addedSong: 'New song', raw: 'Data' }[t] || t);
  const hintFor = t => ({ tim: 'A PNG of the same size, a .tim, or a .bust2 texture package',
    model: 'A .bust2 model package or a native model file (000.bin)', motions: 'A .bust2 animation package or a native motion bank (001.bin)',
    stage: 'A .bust2 stage package or a native stage DFS_', song: 'An .xa file (PS1 XA audio) or a .wav (the CE build encodes it)' }[t] || 'A .bust2 package or a native file');

  function fillDancers() {
    const chars = state.catalog.characters;
    $('dancer').innerHTML = chars.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    fillCostumes();
  }
  function fillCostumes() {
    const ch = state.catalog.characters.find(c => String(c.id) === $('dancer').value);
    if (!ch) { $('dancerCostume').innerHTML = ''; $('dancerParts').innerHTML = ''; return; }
    $('dancerCostume').innerHTML = ch.costumes.map((k, i) => `<option value="${i}">${esc(k.label)}</option>`).join('');
    renderDancerParts();
  }
  function renderDancerParts() {
    const ch = state.catalog.characters.find(c => String(c.id) === $('dancer').value);
    if (!ch) return;
    const cos = ch.costumes[Number($('dancerCostume').value) || 0];
    const box = $('dancerParts'); box.innerHTML = '';
    const modelRows = [...new Set(cos.sides.map(s => s.model_row))];
    const name = `${ch.name} · ${cos.label}`;
    const mk = members(modelRows[0]) || [];
    partButton(box, 'Model', `row ${modelRows.join('/')} member 0`, () => setTarget({ label: `${name}: model`, type: 'model', ops: modelRows.map(r => ({ row: r, member: 0 })), current: mk[0],
      notes: ['The model row loads into a fixed memory region the retail dancers already fill: keep the size close to the original and test in an emulator.'] }));
    partButton(box, 'Motion bank', `row ${modelRows.join('/')} member 1, ${mk[1] ? BAG2Motion.animList(mk[1]).length : 0} clips`, () => setTarget({ label: `${name}: motion bank`, type: 'motions', ops: modelRows.map(r => ({ row: r, member: 1 })), current: mk[1],
      notes: ['To change single moves, use the 3D viewer; this replaces the whole bank.'] }));
    for (let k = 2; k < mk.length; k++) {
      const t = typeOf(mk[k]);
      partButton(box, `Extra member ${k}`, `${t.label}, ${fmt(mk[k].length)} bytes`, () => setTarget({ label: `${name}: model package member ${k}`, type: t.type, ops: modelRows.map(r => ({ row: r, member: k })), current: mk[k] }));
    }
    // Textures: the same page in the P1 and P2 texture rows (P1 keeps a shared sheet first, P2 does not).
    const p1 = cos.sides[0], p2 = cos.sides[1];
    (p1.textures || []).forEach((m1, i) => {
      const m2 = (p2.textures || [])[i];
      const ops = [{ row: p1.overlay_row, member: m1 }];
      if (p2.overlay_row !== p1.overlay_row && m2 != null) ops.push({ row: p2.overlay_row, member: m2 });
      const cur = members(p1.overlay_row)[m1];
      let dims = '';
      try { const t = BAG2Model.parseTim(cur); dims = `${t.width}×${t.height}, ${t.bpp}-bit`; } catch (e) { dims = 'not a TIM'; }
      partButton(box, `Texture page ${i}`, `${dims}, rows ${ops.map(o => o.row).join('/')}`, () => setTarget({ label: `${name}: texture page ${i}`, type: 'tim', ops, current: cur,
        notes: ops.length > 1 ? ['Applied to the Player 1 and Player 2 copies.'] : [] }));
    });
    (ch.packages || []).forEach(pkg => {
      const cur = row(pkg.row);
      partButton(box, pkg.label, `row ${pkg.row}, ${fmt(cur.length)} bytes`, () => setTarget({ label: `${ch.name}: ${pkg.label.toLowerCase()}`, type: 'dfs', ops: [{ row: pkg.row, member: null }], current: cur }));
    });
  }
  function fillStages() {
    const st = state.catalog.stages || [];
    $('stage').innerHTML = st.map((s, i) => `<option value="${i}">${esc(s.name)}${s.note ? ' · ' + esc(s.note) : ''}</option>`).join('');
    renderStageParts();
  }
  function renderStageParts() {
    const s = (state.catalog.stages || [])[Number($('stage').value) || 0];
    const box = $('stageParts'); box.innerHTML = '';
    if (!s) return;
    partButton(box, 'Whole stage', `row ${s.row}, ${s.members} members`, () => setTarget({ label: `${s.name}: whole stage`, type: 'stage', ops: [{ row: s.row, member: null }], current: row(s.row),
      notes: ['The stage code (member 0) runs in the game: only use stage packages made for BAG2.'] }));
    (members(s.row) || []).forEach((m, k) => {
      const t = typeOf(m);
      let sub = `${t.label}, ${fmt(m.length)} bytes`;
      if (t.type === 'tim') { try { const tim = BAG2Model.parseTim(m); sub = `Texture ${tim.width}×${tim.height}, ${tim.bpp}-bit`; } catch (e) { /* keep */ } }
      partButton(box, `Member ${k}`, sub, () => setTarget({ label: `${s.name}: member ${k}`, type: t.type, ops: [{ row: s.row, member: k }], current: m,
        notes: t.type === 'code' ? ['This is the stage program. Replacing it with anything not built for this slot will crash the game.'] : [] }), false);
    });
  }
  function stageNameForSong(songEntry) {
    const stages = (state.catalog && Array.isArray(state.catalog.stages)) ? state.catalog.stages : [];
    const rows = Array.isArray(songEntry && songEntry.rows) ? songEntry.rows : [];
    const hit = stages.find(st => st && rows.includes(st.row) && st.name);
    if (!hit) return '';
    return rows.length > 1 ? hit.name.replace(/\s*\(variant \d+ of \d+\)$/i, '') : hit.name;
  }
  async function loadDiscSongs(opened) {
    const disc = state.disc;
    const bytes = state.bytes;
    const stored = state.stored;
    const ce = isCeDisc();
    const ownExe = ce ? null : usaExe();
    if (!window.SongDisc) return;
    if (ce && (!disc || !window.DiscImage || !window.CeArchiveSave)) return;
    if (!ce && !ownExe && (!disc || !window.DiscImage)) return;
    state.discSongsLoading = true;
    fillSongs();
    try {
      const image = ownExe ? null : await DiscImage.open(disc);
      if (state.opened !== opened) return;
      if (image && (!Array.isArray(image.files) || !image.files.some(f => String(f.path || '').toUpperCase() === 'SLUS_011.59'))) {
        state.discSongs = null;
        state.discSongsError = usaOnlyMsg();
      } else {
        const exe = ownExe || await image.readFile('SLUS_011.59');
        if (state.opened !== opened) return;
        const exeIsCe = typeof SongDisc.isCeExe === 'function' && SongDisc.isCeExe(exe);
        if (ce || exeIsCe) {
          if (!image) {
            state.discSongs = null;
            state.discSongsError = CE_DISC_NEEDED_MSG;
          } else if (!exeIsCe) {
            state.discSongs = null;
            state.discSongsError = 'Could not read songs from this Community Edition disc. Open a valid Community Edition disc (.bin).';
          } else if (!stored || !window.CeArchiveSave || typeof CeArchiveSave.chartRows !== 'function' || typeof SongDisc.readCeSongs !== 'function') {
            state.discSongs = null;
            state.discSongsError = 'The Community Edition song reader did not load. Reload the page and try again.';
          } else {
            const chartRows = CeArchiveSave.chartRows({ archive: stored.stored, exe });
            const songs = await SongDisc.readCeSongs({
              exe,
              readRow: r => BAG2ArchiveEdit.rowBytes(bytes, r),
              chartRows,
              image,
              allTracks: true
            });
            if (state.opened !== opened) return;
            state.discSongs = songs;
            state.discSongsError = null;
          }
        } else {
          const songs = SongDisc.readSongs({ exe, readRow: r => BAG2ArchiveEdit.rowBytes(bytes, r) });
          if (state.opened !== opened) return;
          state.discSongs = songs;
          state.discSongsError = null;
        }
      }
    } catch (e) {
      if (state.opened !== opened) return;
      state.discSongs = null;
      if (ce && e && e.code === 'CE_LAYOUT' && window.DiscSave && typeof DiscSave.ceErrorText === 'function') {
        state.discSongsError = DiscSave.ceErrorText(e);
      } else if (ce && e && e.message) {
        state.discSongsError = e.message;
      } else {
        state.discSongsError = usaOnlyMsg();
      }
    } finally {
      if (state.opened === opened) {
        state.discSongsLoading = false;
        fillSongs();
        renderChanges();
        renderQueue();
      }
    }
  }
  function fillSongs() {
    const songs = state.catalog.songs || [];
    $('song').innerHTML = songs.map(s => `<option value="${s.track}">${String(s.track).padStart(2, '0')} · ${esc(s.name)}</option>`).join('');
    $('songTarget').disabled = !songs.length;
    const ceWrap = $('ceSongWrap');
    if (ceWrap) ceWrap.hidden = !songs.length;
    const listBox = $('discSongsList');
    if (listBox) {
      listBox.innerHTML = '';
      if (isDiscSongsOpen()) {
        for (const s of state.discSongs) {
          const stageName = stageNameForSong(s);
          const title = discSongLabel(s.song, stageName);
          const bpmText = s.chart && window.SongChart && typeof SongChart.bpm === 'function'
            ? `${SongChart.bpm(s.chart).toFixed(1)} BPM`
            : '';
          const maxSections = Number.isInteger(s.maxSections) ? s.maxSections : Math.floor((s.chartBytes - 10) / 2);
          const maxSecText = Number.isInteger(s.maxSectors) && s.maxSectors > 0
            ? `max ${Math.floor((s.maxSectors * SAMPLES_PER_STEREO_SECTOR) / XA_SAMPLE_RATE)} s`
            : '';
          const details = [bpmText, `${s.seconds} s`, `${maxSections} chart sections fit`, maxSecText].filter(Boolean).join(', ');
          const rowEl = document.createElement('div');
          rowEl.className = 'part';
          rowEl.innerHTML = `${esc(title)}<small>${esc(details)}</small>`;
          listBox.appendChild(rowEl);
        }
      }
    }
    const noteEl = $('songsNote');
    if (noteEl) {
      if (isDiscSongsOpen()) {
        noteEl.textContent = 'Send audio from Song Audio or a chart from Song Charts to replace any of these songs on your saved disc.';
      } else if (state.discSongsLoading) {
        noteEl.textContent = 'Reading songs from this disc…';
      } else if (isJpDisc()) {
        noteEl.textContent = usaOnlyMsg();
      } else if (isCeDisc() && !state.disc) {
        noteEl.textContent = songs.length
          ? `${CE_DISC_NEEDED_MSG} A replacement chosen below is saved in the mod file.`
          : CE_DISC_NEEDED_MSG;
      } else if (state.discSongsError) {
        noteEl.textContent = state.discSongsError;
      } else if (!state.disc) {
        noteEl.textContent = 'Open the game disc (.bin) itself to view and replace its songs.';
      } else {
        noteEl.textContent = 'Open a North American or Community Edition game disc (.bin) to view and replace its songs.';
      }
    }
  }
  const ROWS_PER_PAGE = 50;
  const hiddenRows = () => new Set((state.catalog && state.catalog.hidden_rows) || []);
  const listedRows = () => { const h = hiddenRows(); return h.size ? state.toc.rows.filter(r => !h.has(r.index)) : state.toc.rows; };
  function fillRowPages() {
    const list = listedRows(), n = list.length, pages = Math.ceil(n / ROWS_PER_PAGE);
    $('rowPage').innerHTML = Array.from({ length: pages }, (_, p) => {
      const slice = list.slice(p * ROWS_PER_PAGE, (p + 1) * ROWS_PER_PAGE);
      return `<option value="${p}">${slice[0].index}–${slice[slice.length - 1].index}</option>`;
    }).join('');
    renderRows();
  }
  function renderRows() {
    const box = $('rowList'); box.innerHTML = ''; $('memberList').innerHTML = '';
    const q = $('rowFilter').value.trim().toLowerCase();
    let list = listedRows();
    if (q) list = list.filter(r => String(r.index) === q || typeOf(row(r.index)).label.toLowerCase().includes(q));
    else { const p = Number($('rowPage').value) || 0; list = list.slice(p * ROWS_PER_PAGE, (p + 1) * ROWS_PER_PAGE); }
    for (const r of list.slice(0, 200)) {
      const b = row(r.index), t = typeOf(b);
      partButton(box, `Row ${r.index}`, `${t.label}, ${fmt(r.size)} bytes`, () => {
        setTarget({ label: `Row ${r.index}`, type: t.type === 'dfs' ? 'dfs' : t.type, ops: [{ row: r.index, member: null }], current: b });
        renderMembers(r.index);
      });
    }
  }
  function renderMembers(i) {
    const box = $('memberList'); box.innerHTML = '';
    const ms = members(i);
    if (!ms) return;
    const h = document.createElement('p'); h.className = 'list-group'; h.textContent = `Members of row ${i}`; box.appendChild(h);
    ms.forEach((m, k) => {
      const t = typeOf(m);
      partButton(box, `Row ${i} member ${k}`, `${t.label}, ${fmt(m.length)} bytes`, () => setTarget({ label: `Row ${i} member ${k}`, type: t.type, ops: [{ row: i, member: k }], current: m }));
    });
  }

  /* ------------------------------------------------------------------ previews */
  function timCanvas(tim, clutRow, caption) {
    const wrap = document.createElement('figure');
    const c = document.createElement('canvas');
    c.width = tim.width; c.height = tim.height;
    const img = new ImageData(new Uint8ClampedArray(BAG2Model.timRgba(tim, Math.min(clutRow, tim.clutRows - 1))), tim.width, tim.height);
    c.getContext('2d').putImageData(img, 0, 0);
    c.style.width = Math.min(256, tim.width * 2) + 'px';
    wrap.appendChild(c);
    const cap = document.createElement('figcaption'); cap.textContent = caption; wrap.appendChild(cap);
    return wrap;
  }

  /* ------------------------------------------------------------------ import + validation */
  async function readImport(file) {
    if (readOnlyReason()) { check(esc(readOnlyReason()), 'error'); return; }
    const t = state.target;
    if (!t) { check('Pick what to replace first.', 'error'); return; }
    const raw = new Uint8Array(await file.arrayBuffer());
    const notes = [];
    let bytes = raw, pkg = null;
    try {
      if (t.type === 'song') return prepareSong(file, raw);
      if (BustPackage.isPackage(raw)) {
        pkg = await BustPackage.unpack(raw);
        if (pkg.manifest.game !== 'bag2') throw new Error(`This package is for ${pkg.manifest.game}, not Bust a Groove 2.`);
        bytes = new Uint8Array(pkg.payload);
        notes.push(`Package "${pkg.manifest.name}" (${pkg.manifest.kind}), checksum verified; source ${pkg.manifest.source.filename} ${pkg.manifest.source.path}.`);
      }
      if (t.type === 'tim') bytes = await prepareTim(file, bytes, notes);
      else validate(t, bytes, notes);
    } catch (e) {
      check(`Not added: ${esc(e.message)}`, 'error');
      return;
    }
    const grow = bytes.length - t.current.length;
    if (grow > 0 && (t.type === 'model' || t.type === 'motions')) notes.push(`<b>Size:</b> ${fmt(grow)} bytes larger than the original. The model row shares a fixed memory region with the dancer's run-time data; the retail dancers leave between 0 and a few KiB free. Test in an emulator.`);
    else if (grow !== 0) notes.push(`Size: ${grow > 0 ? '+' : ''}${fmt(grow)} bytes against the original.`);
    state.pending = { file: file.name, bytes, sha: await sha256(bytes), pkg: pkg && pkg.manifest };
    check(notes.map(n => `<p>${n}</p>`).join('') || 'Ready.', notes.some(n => /<b>/.test(n)) ? 'warn' : 'ok');
    $('addChange').disabled = false;
  }
  function sameLinks(a, b) {
    if (a.nodes.length !== b.nodes.length) return false;
    return a.nodes.every((n, i) => n.links.join() === b.nodes[i].links.join());
  }
  function validate(t, bytes, notes) {
    if (t.type === 'model') {
      const m = BAG2Model.parseModel(bytes, { allowZeroPadding: true }), o = BAG2Model.parseModel(t.current, { allowZeroPadding: true });
      const meshes = m.nodes.filter(n => n && n.mesh), prims = meshes.reduce((a, n) => a + n.mesh.primitives.length, 0);
      notes.push(`Model: ${m.nodes.length} nodes, ${meshes.length} meshes, ${fmt(prims)} polygons (original ${o.nodes.length} nodes).`);
      if (!sameLinks(m, o)) notes.push('<b>Skeleton:</b> the node layout differs from the original, so this dancer\'s motions and hand swaps may move the wrong parts.');
    } else if (t.type === 'motions') {
      const clips = BAG2Motion.animList(bytes), orig = BAG2Motion.animList(t.current);
      if (clips.length < 2) throw new Error('This does not look like a motion bank.');
      notes.push(`Motion bank: ${clips.length} clips (original ${orig.length}).`);
      if (clips.length < orig.length) notes.push('<b>Clips:</b> fewer clips than the original; the game asks for clips by number and may read past the end.');
    } else if (t.type === 'stage') {
      if (!isDfs(bytes) || typeOf(BAG2ArchiveEdit.parseDfs(bytes).children[0]).type !== 'code') throw new Error('A stage must be a DFS_ package whose first member is the stage program (DBI_).');
      notes.push(`Stage package: ${BAG2ArchiveEdit.parseDfs(bytes).children.length} members (original ${BAG2ArchiveEdit.parseDfs(t.current).children.length}).`);
    } else if (t.type === 'dfs') {
      if (!isDfs(bytes)) notes.push('<b>Type:</b> the original is a DFS_ package and this file is not.');
    } else if (t.type === 'code') {
      if (typeOf(bytes).type !== 'code') throw new Error('Code members must be DBI_ overlays.');
      notes.push('<b>Code:</b> overlays are linked to fixed addresses and to this executable; only use one built for this slot.');
    } else {
      const a = typeOf(bytes), b = typeOf(t.current);
      if (a.type !== b.type) notes.push(`<b>Type:</b> replacing ${b.label} with ${a.label}.`);
    }
  }
  async function prepareTim(file, bytes, notes) {
    const tmpl = BAG2Model.parseTim(state.target.current);
    $('importPreview').innerHTML = '';
    if (/\.png$|\.webp$|\.jpe?g$|\.gif$|\.bmp$/i.test(file.name) || file.type.startsWith('image/')) {
      const bmp = await createImageBitmap(new Blob([bytes]));
      const { rgba, width, height } = BAG2ArchiveEdit.rgbaFromImage(bmp);
      if (width !== tmpl.width || height !== tmpl.height) throw new Error(`The image is ${width}×${height}; this texture is ${tmpl.width}×${tmpl.height} and the game uploads it to a fixed video-memory rectangle.`);
      const mode = document.querySelector('input[name=timMode]:checked').value, clutRow = Number($('clutRow').value) || 0;
      const r = BAG2ArchiveEdit.encodeTim(rgba, state.target.current, { mode, clutRow });   // original bytes keep header and padding
      notes.push(`Converted to a ${tmpl.bpp}-bit TIM with ${mode === 'keep-palette' ? 'the game palette' : 'a new palette'} (colour row ${clutRow}): ${r.report.colours} colours${r.report.unmatched ? `, ${r.report.unmatched} pixels approximated (largest error ${r.report.maxError})` : ''}.`);
      if (mode === 'new-palette') notes.push('<b>Palette:</b> other textures that use this colour row will change colour too.');
      bytes = r.bytes;
    } else {
      const t = BAG2Model.parseTim(bytes);
      if (t.width !== tmpl.width || t.height !== tmpl.height || t.bpp !== tmpl.bpp) throw new Error(`This TIM is ${t.width}×${t.height} ${t.bpp}-bit; the original is ${tmpl.width}×${tmpl.height} ${tmpl.bpp}-bit.`);
      if (t.imageOrigin.join() !== tmpl.imageOrigin.join()) notes.push(`<b>Position:</b> video-memory position ${t.imageOrigin.join(',')} differs from the original ${tmpl.imageOrigin.join(',')}.`);
      if (t.clutOrigin.join() !== tmpl.clutOrigin.join()) notes.push(`<b>Palette position:</b> ${t.clutOrigin.join(',')} differs from the original ${tmpl.clutOrigin.join(',')}.`);
      notes.push('TIM matches the original size and colour depth.');
    }
    const after = BAG2Model.parseTim(bytes);
    $('importPreview').appendChild(timCanvas(after, Number($('clutRow').value) || 0, 'After'));
    return bytes;
  }
  async function prepareSong(file, raw) {
    const fmtName = /\.xa$/i.test(file.name) ? 'xa' : /\.wav$/i.test(file.name) ? 'wav' : null;
    if (!fmtName) { check('Not added: songs must be .xa (PS1 XA audio) or .wav files.', 'error'); return; }
    if (fmtName === 'wav' && String.fromCharCode(...raw.subarray(0, 4)) !== 'RIFF') { check('Not added: this is not a WAV file.', 'error'); return; }
    state.pending = { file: file.name, bytes: raw, sha: await sha256(raw), format: fmtName };
    check(`<p>${fmtName.toUpperCase()} audio, ${fmt(raw.length)} bytes. It is saved in the mod file; the CE build places it on the disc when it imports the mod (song import in the build is the next step on our side).</p>`, 'ok');
    $('addChange').disabled = false;
  }
  function addChange() {
    if (readOnlyReason()) { status(readOnlyReason(), 'error'); return; }
    const t = state.target, p = state.pending;
    if (!t || !p) return;
    const c = { id: nextId++, label: t.label, type: t.type, file: p.file, sha: p.sha, bytes: p.bytes, pkg: p.pkg || null };
    if (t.type === 'song') Object.assign(c, { track: t.track, songName: t.songName, format: p.format });
    else c.ops = t.ops.map(o => ({ row: o.row, member: o.member }));
    // A newer change to the same target replaces the older one.
    setChanges([...state.changes.filter(o => !(o.type !== 'identity' && !isAddedContentType(o.type) && o.label === c.label)), c]);
    state.pending = null; $('addChange').disabled = true;
    clearSavedCue();
    check(`Added: ${esc(t.label)}.`, 'ok');
    renderChanges();
  }
  async function addGroupedChanges({ group, groupLabel, file, changes }) {
    assertEditable();
    if (!changes || !changes.length) return;
    const entries = await Promise.all(changes.map(async ch => ({
      id: nextId++, label: ch.label, type: 'dfs', file, sha: await sha256(ch.bytes),
      bytes: ch.bytes, ops: ch.targets.map(t => ({ row: t.row, member: t.member })), group, groupLabel
    })));
    setChanges([...state.changes.filter(o => o.group !== group), ...entries]);
    clearSavedCue();
    renderChanges();
  }
  // Recordings from the Character Editor go into the sound banks as they are now, so voices sent earlier stay.
  async function addVoices(data) {
    assertEditable();
    const chars = (state.catalog && Array.isArray(state.catalog.characters)) ? state.catalog.characters : [];
    const ch = chars.find(x => x && x.id === data.dancer);
    if (!ch) throw new Error(`This disc has no dancer ${data.dancerName || data.dancer}.`);
    const at = (o, row, member) => o.row === row && o.member === member;
    const current = (row, member) => {
      const c = state.changes.filter(x => isVoiceChange(x) && (x.ops || []).some(o => at(o, row, member))).pop();
      return c ? c.bytes : null;
    };
    const { changes } = VoiceBank.changesFor(state.bytes, ch, data.edits, { costume: data.costume || null, current });
    if (!changes.length) throw new Error('These voices do not fit a sound bank of this disc.');
    const group = `voices:${ch.id}${data.costume ? `:${data.costume}` : ''}`;
    const groupLabel = `${ch.name} · voices${data.costume ? ` (${data.costume})` : ''}`;
    const entries = await Promise.all(changes.map(async c => ({
      id: nextId++, label: c.label, type: 'dfs', file: data.file || 'Character Editor', sha: await sha256(c.bytes),
      bytes: c.bytes, ops: c.targets.map(t => ({ row: t.row, member: t.member })), group, groupLabel
    })));
    // The new banks hold the earlier voices too, so an earlier change keeps only the banks not written again.
    const written = o => entries.some(e => e.ops.some(n => at(n, o.row, o.member)));
    const kept = state.changes.map(c => (isVoiceChange(c) ? { ...c, ops: c.ops.filter(o => !written(o)) } : c))
      .filter(c => !isVoiceChange(c) || c.ops.length);
    setChanges([...kept, ...entries]);
    clearSavedCue();
    return groupLabel;
  }
  function addedCostumeBaseText(slot, dancer, base) {
    const fromSlot = [slot && slot.dancer, slot && slot.costume].filter(Boolean).join(' · ');
    if (fromSlot) return fromSlot;
    const chars = (state.catalog && Array.isArray(state.catalog.characters)) ? state.catalog.characters : [];
    const ch = chars.find(x => x && x.id === dancer);
    const dName = ch && ch.name ? ch.name : `Dancer ${dancer}`;
    const cos = ch && Array.isArray(ch.costumes) && ch.costumes[base] ? ch.costumes[base] : null;
    const bName = cos && cos.label ? cos.label : `Costume ${base + 1}`;
    return `${dName} · ${bName}`;
  }
  async function addNewCostume({ slot, name, file, changes }) {
    if (!state.bytes || !canAddCostumes()) {
      throw new Error(ADDED_COSTUME_ONLY_MSG);
    }
    if (!window.AddedContent) {
      throw new Error('The added costume tool did not load. Reload the page and try again.');
    }
    const patch = state.addedPatch;
    const opened = state.opened;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const changed = new Map();
    for (const ch of (changes || [])) {
      for (const t of (ch.targets || [])) {
        if (t && t.member == null && Number.isInteger(t.row)) {
          changed.set(t.row, ch.bytes);
        }
      }
    }
    const readRow = async r => row(r);
    const extracted = await AddedContent.costumeFromRows({
      patch,
      modelRows: slot && slot.modelRows,
      textureRows: slot && slot.textureRows,
      readRow,
      changed
    });
    if (state.opened !== opened) return null;
    const existingAdded = state.changes.filter(c => c.type === 'addedCostume');
    const maxEntries = addedEntryLimit(patch);
    if (maxEntries !== null && addedEntryCount() >= maxEntries) {
      throw new Error(addedEntriesFullMsg(maxEntries));
    }
    if (existingAdded.some(c => c.dancer === extracted.dancer && c.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`This dancer already has a new costume named "${cleanName}". Choose another name.`);
    }
    const hasDances = isUint8Array(extracted.dances) && extracted.dances.byteLength > 0;
    const makeOpts = {
      patch,
      dancer: extracted.dancer,
      base: extracted.base,
      name: cleanName,
      pictures: extracted.pictures,
      models: extracted.models,
      readRow
    };
    if (hasDances) makeOpts.dances = extracted.dances;
    const built = await AddedContent.makeCostume(makeOpts);
    if (state.opened !== opened) return null;
    const rowFile = isUint8Array(built.rowFile) && built.rowFile.length ? built.rowFile : new Uint8Array(0);
    const packed = new Uint8Array(built.pictureFile.length + built.modelFile.length + rowFile.length);
    packed.set(built.pictureFile, 0);
    packed.set(built.modelFile, built.pictureFile.length);
    if (rowFile.length) packed.set(rowFile, built.pictureFile.length + built.modelFile.length);
    const sha = await sha256(packed);
    if (state.opened !== opened) return null;
    const label = addedCostumeBaseText(slot, extracted.dancer, extracted.base);
    const entry = {
      id: nextId++,
      label,
      type: 'addedCostume',
      file: file || 'costume.glb',
      sha,
      bytes: new Uint8Array(0),
      size: packed.length,
      dancer: extracted.dancer,
      base: extracted.base,
      name: cleanName,
      modelRows: slot.modelRows.slice(),
      pictures: Array.from(extracted.pictures.entries(), ([child, bytes]) => ({ child, bytes: new Uint8Array(bytes) })),
      models: Array.from(extracted.models.entries(), ([child, bytes]) => ({ child, bytes: new Uint8Array(bytes) }))
    };
    if (hasDances) {
      entry.dances = { key: null, steps: '', label: 'from the file', bytes: new Uint8Array(extracted.dances) };
    }
    setChanges([...state.changes, entry]);
    clearSavedCue();
    renderChanges();
    renderQueue();
    return { name: cleanName, label, animationsLeftOut: !!extracted.animationsLeftOut };
  }
  function addedCostumeLimit(patch, dancer, base) {
    const list = patch && patch.limits && Array.isArray(patch.limits.costumes) ? patch.limits.costumes : [];
    return list.find(c => c && c.dancer === dancer && c.base === base) || null;
  }
  function findMatchNameEntry(map, picRow) {
    if (!map || !Array.isArray(map.pictures) || !Number.isInteger(picRow)) return null;
    return map.pictures.find(p => p && p.kind === 'hud-name' && p.side === 1 && p.at && p.at.row === picRow) || null;
  }
  function matchNameButtonTitle(c) {
    let width = 0, height = 0;
    if (c && c.matchName && Number.isInteger(c.matchName.width) && Number.isInteger(c.matchName.height)) {
      width = c.matchName.width;
      height = c.matchName.height;
    } else if (c && state.identityMap && state.addedPatch) {
      const limit = addedCostumeLimit(state.addedPatch, c.dancer, c.base);
      const picRow = limit && limit.rows && Array.isArray(limit.rows.pictures) ? limit.rows.pictures[0] : null;
      const entry = findMatchNameEntry(state.identityMap, picRow);
      if (entry && Number.isInteger(entry.width) && Number.isInteger(entry.height)) {
        width = entry.width;
        height = entry.height;
      }
    }
    return width > 0 && height > 0
      ? `A picture for the strip that shows the name in a match, about ${shownWidth(width)} wide to ${height} tall.`
      : 'A picture for the strip that shows the name in a match.';
  }
  // The strip as the game will show it, three times its size: small letters can get lost when a picture is shrunk to it.
  function matchNamePreview(c) {
    const m = c.matchName, canvas = document.createElement('canvas');
    if (!m || !m.preview || !canvas.getContext) return null;
    canvas.width = m.width; canvas.height = m.height;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Name in a match for ${c.name}, as the game will show it`);
    canvas.style.cssText = `${shownSize(m.width, m.height, 3)};image-rendering:pixelated;background:#333;vertical-align:middle;margin:0 8px`;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(m.preview), m.width, m.height), 0, 0);
    return canvas;
  }
  async function decodeMatchNameImage(file) {
    if (!file) throw new Error('Choose a PNG, JPG, or WebP picture.');
    const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    const name = typeof file.name === 'string' ? file.name : '';
    const accepted = type === 'image/png' || type === 'image/jpeg' || type === 'image/webp' || /\.(png|jpe?g|webp)$/i.test(name);
    if (!accepted) throw new Error('Choose a PNG, JPG, or WebP picture.');
    if (typeof createImageBitmap !== 'function') {
      throw new Error('Could not read that picture in this browser.');
    }
    let bmp;
    try {
      bmp = await createImageBitmap(file);
    } catch (e) {
      throw new Error('Could not read that picture.');
    }
    try {
      const { rgba, width, height } = BAG2ArchiveEdit.rgbaFromImage(bmp);
      return { width, height, data: rgba };
    } finally {
      if (bmp && typeof bmp.close === 'function') bmp.close();
    }
  }
  function findMenuPictureEntry(map, slot, dancer, sideOverride) {
    if (!map || !Array.isArray(map.pictures) || !slot || !Number.isInteger(dancer)) return null;
    const side = sideOverride != null ? sideOverride : slot.side;
    return map.pictures.find(p => p && p.kind === slot.kind && p.object === dancer &&
      (side == null || p.side === side)) || null;
  }
  function menuPictureButtonTitle(c, slot) {
    let width = 0, height = 0;
    const existing = c && c.menu && c.menu[slot.key];
    if (existing && Number.isInteger(existing.width) && Number.isInteger(existing.height)) {
      width = existing.width;
      height = existing.height;
    } else if (c && state.identityMap) {
      const entry = findMenuPictureEntry(state.identityMap, slot, c.dancer);
      if (entry && Number.isInteger(entry.width) && Number.isInteger(entry.height)) {
        width = entry.width;
        height = entry.height;
      }
    } else if (slot.defaultWidth && slot.defaultHeight) {
      width = slot.defaultWidth;
      height = slot.defaultHeight;
    }
    if (slot.shape) return `${slot.title}. ${slot.shape}`;
    // The size as it looks on the screen: a picture of this shape fills the strip.
    return width > 0 && height > 0
      ? `${slot.title}, about ${shownWidth(width)} wide to ${height} tall.`
      : `${slot.title}.`;
  }
  function menuPicturePreview(c, slot) {
    const p = c && c.menu && c.menu[slot.key];
    const canvas = document.createElement('canvas');
    if (!p || !p.preview || !canvas.getContext) return null;
    canvas.width = p.width; canvas.height = p.height;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${slot.label} for ${c.name}, as the game will show it`);
    canvas.style.cssText = `${shownSize(p.width, p.height, slot.previewZoom)};image-rendering:pixelated;background:#333;vertical-align:middle;margin:0 8px`;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p.preview), p.width, p.height), 0, 0);
    return canvas;
  }
  async function loadIdentityMapForAdded(stillValid) {
    const storedSha = state.stored.storedSha;
    const packedArchive = state.stored.compressed ? state.stored.stored : null;
    const disc = state.disc;
    let exe = null;
    if (disc && window.DiscImage) {
      const image = await DiscImage.open(disc);
      if (!stillValid()) return null;
      exe = await image.readFile('SLUS_011.59');
      if (!stillValid()) return null;
    } else if (state.exe && state.exe.bytes) {
      exe = state.exe.bytes;
    } else {
      status('This page no longer has your disc. Choose the same disc again.', 'error');
      return null;
    }
    const loaded = await CeIdentitySource.loadMap({ archiveSha: storedSha, archive: packedArchive, exe, sha256 });
    if (!stillValid()) return null;
    if (!loaded || !loaded.map) {
      status((loaded && loaded.reason) || 'This disc has no picture list.', 'error');
      return null;
    }
    state.identityMap = loaded.map;
    return { map: loaded.map, exe };
  }
  function decodeTimImage(bytes) {
    if (!window.BAG2Model || typeof BAG2Model.parseTim !== 'function' || typeof BAG2Model.timRgba !== 'function') {
      throw new Error('The TIM reader did not load. Reload the page and try again.');
    }
    const tim = BAG2Model.parseTim(bytes);
    if (!tim || !tim.width || !tim.height) throw new Error('Could not read that TIM picture.');
    const data = BAG2Model.timRgba(tim, 0);
    if (!data || !data.length) throw new Error('Could not read that TIM picture.');
    return { width: tim.width, height: tim.height, data };
  }
  async function applyAddedMatchNameImage(changeId, imageOrLoad, fileName) {
    if (readOnlyReason()) { status(readOnlyReason(), 'error'); return null; }
    const opened = state.opened;
    const stillValid = () => state.opened === opened &&
      state.changes.some(o => o.id === changeId && o.type === 'addedCostume');
    const current = state.changes.find(o => o.id === changeId && o.type === 'addedCostume');
    if (!current) return null;
    if (!state.bytes || !state.stored) {
      status('Open your own game disc first.', 'error');
      return null;
    }
    if (!window.CeIdentitySource || typeof CeIdentitySource.loadMap !== 'function' || !window.CeIdentity) {
      status('The picture list loader did not load. Reload the page and try again.', 'error');
      return null;
    }
    const limit = addedCostumeLimit(state.addedPatch, current.dancer, current.base);
    const picRow = limit && limit.rows && Array.isArray(limit.rows.pictures) ? limit.rows.pictures[0] : null;
    if (!Number.isInteger(picRow)) {
      status('This costume does not have a name in a match slot.', 'error');
      return null;
    }
    const bytes = state.bytes;
    try {
      const loaded = await loadIdentityMapForAdded(stillValid);
      if (!loaded) return null;
      const { map, exe } = loaded;
      const entry = findMatchNameEntry(map, picRow);
      if (!entry) {
        status('This disc does not list a name in a match for this costume.', 'error');
        return null;
      }
      const orig = await CeIdentity.readPicture(map, entry.id, {
        exe,
        readRow: async r => BAG2ArchiveEdit.rowBytes(bytes, r)
      });
      if (!stillValid()) return null;
      const image = typeof imageOrLoad === 'function' ? await imageOrLoad() : imageOrLoad;
      if (!stillValid()) return null;
      const fitted = CeIdentity.fitPicture(map, entry.id, image, {
        fit: 'contain',
        mode: 'keep-palette',
        palettes: orig.palettes
      });
      const matchName = {
        file: String(fileName || 'name.png'),
        width: entry.width,
        height: entry.height,
        indices: new Uint8Array(fitted.indices),
        preview: new Uint8Array(fitted.preview)
      };
      setChanges(state.changes.map(o => (o.id === changeId ? { ...o, matchName } : o)));
      clearSavedCue();
      renderChanges();
      const msg = `Set the name in a match for ${current.name} from ${matchName.file}.`;
      status(msg, 'ok');
      return msg;
    } catch (e) {
      if (!stillValid()) return null;
      const msg = (e && typeof e.message === 'string' && e.message.trim()) ? e.message.trim() : 'Could not read that picture.';
      status(msg.endsWith('.') ? msg : `${msg}.`, 'error');
      return null;
    }
  }
  async function chooseAddedMatchName(changeId, file) {
    return applyAddedMatchNameImage(changeId, () => decodeMatchNameImage(file), String((file && file.name) || 'name.png'));
  }
  async function applyAddedMenuPictureImage(changeId, key, imageOrLoad, fileName) {
    if (readOnlyReason()) { status(readOnlyReason(), 'error'); return null; }
    const slot = ADDED_MENU_BY_KEY.get(key);
    if (!slot) return null;
    const opened = state.opened;
    const stillValid = () => state.opened === opened &&
      state.changes.some(o => o.id === changeId && o.type === 'addedCostume');
    const current = state.changes.find(o => o.id === changeId && o.type === 'addedCostume');
    if (!current) return null;
    if (!state.bytes || !state.stored) {
      status('Open your own game disc first.', 'error');
      return null;
    }
    if (!window.CeIdentitySource || typeof CeIdentitySource.loadMap !== 'function' || !window.CeIdentity) {
      status('The picture list loader did not load. Reload the page and try again.', 'error');
      return null;
    }
    const bytes = state.bytes;
    try {
      const loaded = await loadIdentityMapForAdded(stillValid);
      if (!loaded) return null;
      const { map, exe } = loaded;
      const entry = findMenuPictureEntry(map, slot, current.dancer);
      if (!entry) {
        status(`This disc does not list a ${slot.label} for this costume.`, 'error');
        return null;
      }
      const orig = await CeIdentity.readPicture(map, entry.id, {
        exe,
        readRow: async r => BAG2ArchiveEdit.rowBytes(bytes, r)
      });
      if (!stillValid()) return null;
      const image = typeof imageOrLoad === 'function' ? await imageOrLoad() : imageOrLoad;
      if (!stillValid()) return null;
      const fitted = CeIdentity.fitPicture(map, entry.id, image, slot.fitOptions(orig));
      const pic = {
        file: String(fileName || `${slot.key}.png`),
        width: entry.width,
        height: entry.height,
        indices: new Uint8Array(fitted.indices),
        palettes: fitted.palettes.map(p => new Uint16Array(p)),
        preview: new Uint8Array(fitted.preview)
      };
      setChanges(state.changes.map(o => (o.id === changeId
        ? { ...o, menu: { ...(o.menu || {}), [slot.key]: pic } }
        : o)));
      clearSavedCue();
      renderChanges();
      const msg = `Set the ${slot.label} for ${current.name} from ${pic.file}.`;
      status(msg, 'ok');
      return msg;
    } catch (e) {
      if (!stillValid()) return null;
      const msg = (e && typeof e.message === 'string' && e.message.trim()) ? e.message.trim() : 'Could not read that picture.';
      status(msg.endsWith('.') ? msg : `${msg}.`, 'error');
      return null;
    }
  }
  async function chooseAddedMenuPicture(changeId, key, file) {
    const slot = ADDED_MENU_BY_KEY.get(key);
    return applyAddedMenuPictureImage(changeId, key, () => decodeMatchNameImage(file), String((file && file.name) || `${slot ? slot.key : key}.png`));
  }

  /* ------------------------------------------------------------------ move changes from the 3D viewer */
  function readViewerMoveEdits() {
    let edits = {};
    try { edits = JSON.parse(localStorage.getItem(`bag2ce-move-viewer-edits:${state.editsSha}`) || '{}') || {}; } catch (e) { edits = {}; }
    return edits && typeof edits === 'object' ? edits : {};
  }
  function viewerCostumeOf(key) {
    if (!state.catalog || !Array.isArray(state.catalog.characters)) return null;
    const parts = String(key).split(':');
    if (parts.length !== 2) return null;
    const id = Number(parts[0]), ci = Number(parts[1]);
    if (!Number.isInteger(id) || !Number.isInteger(ci)) return null;
    const ch = state.catalog.characters.find(c => c.id === id);
    return ch && Array.isArray(ch.costumes) && ch.costumes[ci] ? { ch, cos: ch.costumes[ci], dancer: id, base: ci } : null;
  }
  function buildViewerMoveBank(key, steps, rowIndex, sourceCache = new Map()) {
    if (!window.BAG2MotionEdit) throw new Error('The motion editor did not load. Reload the page and try again.');
    const d = viewerCostumeOf(key);
    if (!d) throw new Error('Could not find this costume in the catalog.');
    const bankSource = srcKey => {
      if (sourceCache.has(srcKey)) return sourceCache.get(srcKey);
      const sd = viewerCostumeOf(srcKey), ms = members(sd.cos.sides[0].model_row);
      const s = BAG2MotionEdit.bankSource({ label: `${sd.ch.name} · ${sd.cos.label}`, bank: ms[1], model: ms[0], slotMap: sd.cos.slot_map });
      sourceCache.set(srcKey, s); return s;
    };
    const sources = new Map();
    for (const s of steps) if (s.type !== 'swap' && s.source) sources.set(s.source, bankSource(s.source));
    const targetRow = Number.isInteger(rowIndex) ? rowIndex : d.cos.sides[0].model_row;
    return BAG2MotionEdit.applyAssignments(members(targetRow)[1], steps, sources);
  }
  // Costumes whose move changes went to an added costume: the original keeps its dances.
  function keysOfAddedDances() {
    return new Set(state.changes.filter(c => c.type === 'addedCostume' && c.dances && c.dances.key).map(c => c.dances.key));
  }
  function viewerMoveOps(warnings) {
    if (!$('includeMoves').checked || !window.BAG2MotionEdit) return [];
    const edits = readViewerMoveEdits();
    const ops = [];
    const sourceCache = new Map();
    const usedDanceKeys = keysOfAddedDances();
    const replacedRows = new Set(state.changes.filter(c => c.ops).flatMap(c => c.ops.filter(o => o.member == null || o.member === 1).map(o => o.row)));
    for (const [key, steps] of Object.entries(edits)) {
      if (!steps || !steps.length) continue;
      if (usedDanceKeys.has(key)) continue;
      const d = viewerCostumeOf(key);
      if (!d) continue;
      for (const r of new Set(d.cos.sides.map(s => s.model_row))) {
        if (replacedRows.has(r)) { warnings.push(`Move changes for ${d.ch.name} (${d.cos.label}) were left out: row ${r}'s motion bank or package is replaced by an import.`); continue; }
        try { ops.push({ row: r, member: 1, bytes: buildViewerMoveBank(key, steps, r, sourceCache), label: `${d.ch.name} · ${d.cos.label}: ${steps.length} move change(s) from the 3D viewer` }); }
        catch (e) { warnings.push(`Move changes for ${d.ch.name} were left out: ${e.message}`); }
      }
    }
    return ops;
  }

  /* ------------------------------------------------------------------ plan + downloads */
  function buildPlan() {
    assertEditable();   // every download and the saved disc start here
    const warnings = [];
    const ops = [];
    const notesByRow = new Map();
    const addNote = (rowIndex, label) => {
      if (!label) return;
      if (!notesByRow.has(rowIndex)) notesByRow.set(rowIndex, new Set());
      notesByRow.get(rowIndex).add(label);
    };
    for (const c of state.changes) if (c.ops) for (const o of c.ops) {
      ops.push({ row: o.row, member: o.member, bytes: c.bytes });
      addNote(o.row, c.label);
    }
    const moveOps = viewerMoveOps(warnings);
    for (const o of moveOps) {
      ops.push({ row: o.row, member: o.member, bytes: o.bytes });
      addNote(o.row, o.label);
    }
    const plan = ops.length ? BAG2ArchiveEdit.planImport(state.bytes, ops) : null;
    return { plan, warnings: warnings.concat(plan ? plan.warnings : []), moveOps, notesByRow };
  }
  function buildEditedRows(built) {
    if (!built || !built.plan) return [];
    return built.plan.rows.map(r => {
      const entry = { row: r.row, data: r.bytes };
      const note = built.notesByRow && built.notesByRow.has(r.row) ? [...built.notesByRow.get(r.row)].join('; ') : '';
      if (note) entry.note = note;
      return entry;
    });
  }
  function isUnreadableFileError(err) {
    return !!err && (err.name === 'NotReadableError' || err.name === 'NotFoundError');
  }
  function showDiscRepick() {
    const el = $('repickDiscWrap');
    if (el) el.hidden = false;
  }
  function hideDiscRepick() {
    const el = $('repickDiscWrap');
    if (el) el.hidden = true;
  }
  function showSavedCue(binName) {
    lastSavedCue = binName;
    const btn = $('saveCue');
    if (btn) btn.hidden = false;
  }
  function clearSavedCue() {
    lastSavedCue = null;
    const btn = $('saveCue');
    if (btn) btn.hidden = true;
  }
  function saveDiscNoteText(ceSongs, discSongCount, identityCount = 0, idPicTitleCount = 0, idVariantCount = 0, addedCostumeCount = 0, addedSongCount = 0, addedStageCount = 0) {
    if (!state.bytes || readOnlyReason()) return '';
    if (!state.stored) return 'Open your own game disc to save a changed copy of it.';
    if ((addedCostumeCount > 0 || addedSongCount > 0 || addedStageCount > 0) && !canAddCostumes()) {
      const msg = addedCostumeCount > 0 ? ADDED_COSTUME_ONLY_MSG : (addedSongCount > 0 ? ADDED_SONG_ONLY_MSG : ADDED_STAGE_ONLY_MSG);
      return `${msg} Remove them from My changes, or open an original North American disc (.bin).`;
    }
    const hasPicOrTitle = idPicTitleCount > 0;
    const hasVariants = idVariantCount > 0;
    if (identityCount > 0 && !identityDiscOk(hasVariants)) return `${identityOnlyMsg(hasPicOrTitle, hasVariants)} Remove them from My changes, or open a Community Edition disc (.bin).`;
    if (identityCount > 0 && isOriginalDisc() && !state.disc) return 'Choose your game disc (.bin) again to save names and pictures.';
    if (discSongCount > 0 && isJpDisc()) return `${usaOnlyMsg()} Remove the songs from My changes, or open a North American or Community Edition disc (.bin).`;
    if ((discSongCount > 0 || identityCount > 0) && isCeDisc() && !state.disc) {
      if (discSongCount > 0 && identityCount > 0) {
        const what = hasVariants
          ? (hasPicOrTitle ? 'custom songs, names, pictures and new costumes' : 'custom songs and new costumes')
          : 'custom songs, names and pictures';
        return `Choose your Community Edition disc (.bin) to save ${what}.`;
      }
      if (identityCount > 0) return `Choose your Community Edition disc (.bin) to save ${identityKindsPhrase(hasPicOrTitle, hasVariants)}.`;
      return 'Choose your Community Edition disc (.bin) to save custom songs.';
    }
    if (!canDownload.disc && ceSongs > 0 && !isDiscSongsOpen()) return 'Songs travel in the mod file (.bust2), not on this disc copy. Click "Save mod file (.bust2)" to keep them.';
    return '';
  }
  function updateDownloadButtons() {
    const hasData = !!state.bytes;
    const discBtn = $('saveDisc');
    if (discBtn) discBtn.disabled = !hasData || !canDownload.disc || exporting;
    const repickInput = $('repickDisc');
    if (repickInput) repickInput.disabled = exporting;
    $('downloadBin').disabled = !hasData || !canDownload.bin || exporting;
    const modBtn = $('downloadMod');
    if (modBtn) modBtn.disabled = !hasData || !canDownload.mod || exporting;
    $('downloadBundle').disabled = !hasData || !canDownload.bundle || exporting;
  }
  function setExporting(busy) {
    exporting = busy;
    updateDownloadButtons();
  }
  const fromOtherFile = c => (!!c.madeFor && c.madeFor.sha !== state.sha) ||
    (c.type === 'identity' && !!c.archiveSha && !!storedArchiveSha() && normalizeSha(c.archiveSha) !== storedArchiveSha());
  const otherFileNote = c => fromOtherFile(c)
    ? `<br><span class="note">${c.madeFor ? `Made for another game file (${esc(c.madeFor.name)}). It may not fit this one.` : isOriginalDisc() || normalizeSha(c.archiveSha) === ORIGINAL_ARCHIVE_SHA ? 'Made for another game disc. It does not fit this one.' : 'Made for another Community Edition version. It may not fit this one.'}</span> `
    : '';
  const openCostumeMedia = new Set();
  function isDescendant(node, root) {
    let cur = node;
    while (cur) {
      if (cur === root) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  function walkElements(root, visit) {
    for (const child of Array.from((root && root.children) || [])) {
      if (!child || typeof child !== 'object') continue;
      visit(child);
      walkElements(child, visit);
    }
  }
  function syncOpenCostumeMedia(list) {
    walkElements(list, el => {
      if (el.tagName === 'DETAILS' && el.dataset && el.dataset.costumeId) {
        const id = Number(el.dataset.costumeId);
        if (el.open) openCostumeMedia.add(id);
        else openCostumeMedia.delete(id);
      }
    });
    const liveIds = new Set(state.changes.filter(c => c.type === 'addedCostume').map(c => c.id));
    for (const id of Array.from(openCostumeMedia)) {
      if (!liveIds.has(id)) openCostumeMedia.delete(id);
    }
  }
  function findByFocusKey(root, key) {
    let found = null;
    walkElements(root, el => {
      if (!found && el.dataset && el.dataset.focusKey === key) found = el;
    });
    return found;
  }
  function visibleFocusTarget(el, root) {
    let cur = el;
    while (cur && cur !== root) {
      if (cur.tagName === 'DETAILS' && !cur.open) {
        const summary = Array.from(cur.children || []).find(ch => ch && ch.tagName === 'SUMMARY');
        return summary || null;
      }
      cur = cur.parentNode;
    }
    return el;
  }
  function renderChanges() {
    const list = $('changeList');
    syncOpenCostumeMedia(list);
    const active = document.activeElement;
    const activeInList = active && isDescendant(active, list);
    const focusKey = activeInList && active.dataset ? active.dataset.focusKey || '' : '';
    const focusFallback = activeInList && active.dataset ? active.dataset.focusFallback || '' : '';
    list.innerHTML = state.changes.length ? '' : '<li class="none">No imports yet.</li>';
    const shownGroups = new Set();
    const shownTitles = new Set(oncePerTitle(state.changes.filter(c => c.type === 'identity' && c.title).map(c => c.title)));
    for (const c of state.changes) {
      if (c.type === 'identity' && c.title && !shownTitles.has(c.title)) continue;
      if (c.group) {
        if (shownGroups.has(c.group)) continue;
        shownGroups.add(c.group);
        const items = state.changes.filter(o => o.group === c.group);
        const totalBytes = items.reduce((a, o) => a + o.bytes.length, 0);
        const rowCount = new Set(items.flatMap(o => (o.ops || []).map(x => x.row))).size;
        const li = document.createElement('li');
        li.innerHTML = `<b>${esc(c.groupLabel || c.label)}</b> ← ${esc(c.file)} <small>${rowCount} row(s), ${fmt(totalBytes)} bytes</small> ${otherFileNote(c)}`;
        const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove';
        rm.addEventListener('click', () => { setChanges(state.changes.filter(o => o.group !== c.group)); clearSavedCue(); renderChanges(); });
        li.appendChild(rm); list.appendChild(li);
        continue;
      }
      const li = document.createElement('li');
      if (c.type === 'discSong') {
        const audioInfo = c.xa ? `, ${fmt(c.xa.byteLength)} bytes` : '';
        li.innerHTML = `<b>${esc(c.label)}</b> ← ${esc(c.file)} <small>${esc(c.partsLabel || 'song')}${audioInfo} · saved on the disc</small> ${otherFileNote(c)}`;
      } else if (c.type === 'identity') {
        const kindText = c.picture ? 'picture' : (c.variant ? 'new costume' : 'song title');
        const also = c.picture && Array.isArray(c.picture.alsoChanges) && c.picture.alsoChanges.length
          ? `<br><span class="note">Also changes: ${esc(c.picture.alsoChanges.join(', '))}</span>`
          : '';
        li.innerHTML = `<b>${esc(c.label)}</b> ← ${esc(c.file)} <small>${esc(kindText)} · saved on the disc</small>${also} ${otherFileNote(c)}`;
      } else if (c.type === 'addedCostume') {
        li.className = 'change-costume';
        const matchNote = c.matchName ? ` · name in a match: ${esc(c.matchName.file)}` : '';
        const menuNotes = c.menu
          ? ADDED_MENU_SLOTS.filter(s => c.menu[s.key]).map(s => ` · ${s.label}: ${esc(c.menu[s.key].file)}`).join('')
          : '';
        const danceNote = c.dances ? ` · own dances: ${esc(c.dances.label)}` : '';
        const head = document.createElement('div');
        head.className = 'costume-change-head';
        const info = document.createElement('span');
        info.className = 'costume-change-info';
        info.innerHTML = `<b>New costume: ${esc(c.name)}</b> · ${esc(c.label)} · ${esc(c.file)}, ${fmt(c.size)} bytes <small>saved on the disc${matchNote}${menuNotes}${danceNote}</small> ${otherFileNote(c)}`;
        head.appendChild(info);
        if (c.dances && (c.pictures.length > 0 || c.models.length > 0)) {
          const clearDanceBtn = document.createElement('button');
          clearDanceBtn.type = 'button';
          clearDanceBtn.textContent = 'Use the original dances';
          clearDanceBtn.dataset.focusKey = `costume:${c.id}:clear-dances`;
          clearDanceBtn.dataset.focusFallback = `costume:${c.id}:remove`;
          clearDanceBtn.addEventListener('click', () => removeAddedDances(c.id));
          head.appendChild(clearDanceBtn);
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'costume-change-remove';
        rm.textContent = 'Remove';
        rm.dataset.focusKey = `costume:${c.id}:remove`;
        rm.addEventListener('click', () => {
          setChanges(state.changes.filter(o => o.id !== c.id));
          clearSavedCue();
          renderChanges();
          renderQueue();
        });
        head.appendChild(rm);
        li.appendChild(head);

        const details = document.createElement('details');
        details.className = 'costume-media';
        details.dataset.costumeId = String(c.id);
        details.open = openCostumeMedia.has(c.id);
        details.addEventListener('toggle', () => {
          if (details.open) openCostumeMedia.add(c.id);
          else openCostumeMedia.delete(c.id);
        });
        const setCount = (c.matchName ? 1 : 0) + ADDED_MENU_SLOTS.filter(s => c.menu && c.menu[s.key]).length;
        const summary = document.createElement('summary');
        summary.textContent = setCount ? `Name and pictures (${setCount} set)` : 'Name and pictures';
        summary.dataset.focusKey = `costume:${c.id}:summary`;
        details.appendChild(summary);

        const rows = document.createElement('div');
        rows.className = 'costume-media-rows';
        const mediaRow = labelText => {
          const r = document.createElement('div');
          r.className = 'costume-media-row';
          const lbl = document.createElement('span');
          lbl.className = 'costume-media-label';
          lbl.textContent = labelText;
          r.appendChild(lbl);
          rows.appendChild(r);
          return r;
        };

        const nameRow = mediaRow('Name in a match');
        const nameInput = document.createElement('input');
        nameInput.type = 'file';
        nameInput.accept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
        nameInput.hidden = true;
        nameInput.setAttribute('aria-label', `Name in a match picture for ${c.name}`);
        nameInput.addEventListener('change', () => {
          const f = nameInput.files && nameInput.files[0];
          nameInput.value = '';
          if (f) chooseAddedMatchName(c.id, f);
        });
        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.textContent = c.matchName ? 'Change name in a match…' : 'Name in a match…';
        nameBtn.dataset.focusKey = `costume:${c.id}:matchName`;
        const nameTitle = matchNameButtonTitle(c);
        nameBtn.title = nameTitle;
        nameBtn.setAttribute('title', nameTitle);
        nameBtn.addEventListener('click', () => nameInput.click());
        const preview = matchNamePreview(c);
        if (preview) nameRow.appendChild(preview);
        nameRow.appendChild(nameBtn);
        nameRow.appendChild(nameInput);
        if (c.matchName) {
          const clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.textContent = "Use the dancer's name";
          clearBtn.dataset.focusKey = `costume:${c.id}:matchName-clear`;
          clearBtn.dataset.focusFallback = `costume:${c.id}:matchName`;
          clearBtn.addEventListener('click', () => {
            setChanges(state.changes.map(o => {
              if (o.id !== c.id) return o;
              const next = { ...o };
              delete next.matchName;
              return next;
            }));
            clearSavedCue();
            renderChanges();
          });
          nameRow.appendChild(clearBtn);
        }

        for (const slot of ADDED_MENU_SLOTS) {
          const picRow = mediaRow(slot.label);
          const pic = c.menu && c.menu[slot.key];
          const picInput = document.createElement('input');
          picInput.type = 'file';
          picInput.accept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
          picInput.hidden = true;
          picInput.setAttribute('aria-label', `${slot.label} for ${c.name}`);
          picInput.addEventListener('change', () => {
            const f = picInput.files && picInput.files[0];
            picInput.value = '';
            if (f) chooseAddedMenuPicture(c.id, slot.key, f);
          });
          const picBtn = document.createElement('button');
          picBtn.type = 'button';
          picBtn.textContent = pic ? slot.changeButton : slot.button;
          picBtn.dataset.focusKey = `costume:${c.id}:${slot.key}`;
          const picTitle = menuPictureButtonTitle(c, slot);
          picBtn.title = picTitle;
          picBtn.setAttribute('title', picTitle);
          picBtn.addEventListener('click', () => picInput.click());
          const picPreview = menuPicturePreview(c, slot);
          if (picPreview) picRow.appendChild(picPreview);
          picRow.appendChild(picBtn);
          picRow.appendChild(picInput);
          if (pic) {
            const clearPicBtn = document.createElement('button');
            clearPicBtn.type = 'button';
            clearPicBtn.textContent = slot.clearButton;
            clearPicBtn.dataset.focusKey = `costume:${c.id}:${slot.key}-clear`;
            clearPicBtn.dataset.focusFallback = `costume:${c.id}:${slot.key}`;
            clearPicBtn.addEventListener('click', () => {
              setChanges(state.changes.map(o => {
                if (o.id !== c.id || !o.menu) return o;
                const nextMenu = { ...o.menu };
                delete nextMenu[slot.key];
                const next = { ...o };
                if (Object.keys(nextMenu).length) next.menu = nextMenu;
                else delete next.menu;
                return next;
              }));
              clearSavedCue();
              renderChanges();
            });
            picRow.appendChild(clearPicBtn);
          }
        }
        details.appendChild(rows);
        li.appendChild(details);
        list.appendChild(li);
        continue;
      } else if (c.type === 'addedSong') {
        li.innerHTML = `<b>New song: ${esc(c.name)}</b> · ${esc(c.file)}, ${fmt(c.xa.byteLength)} bytes, ${fmt(c.seconds)} s <small>saved on the disc</small> ${otherFileNote(c)}`;
      } else if (c.type === 'addedStage') {
        li.innerHTML = `<b>New stage version: ${esc(c.name)}</b> · ${esc(c.label)} · ${esc(c.file)}, ${fmt(c.size)} bytes <small>saved on the disc</small> ${otherFileNote(c)}`;
      } else {
        li.innerHTML = `<b>${esc(c.label)}</b> ← ${esc(c.file)} <small>${fmt(c.bytes.length)} bytes${c.type === 'song' ? ' · saved in the mod file' : ''}</small> ${otherFileNote(c)}`;
      }
      const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        const tg = c.type === 'identity' && c.title && c.title.titleGroup ? c.title.titleGroup : '';
        setChanges(state.changes.filter(o => o.id !== c.id && !(tg && o.type === 'identity' && o.title && o.title.titleGroup === tg)));
        clearSavedCue();
        renderChanges();
      });
      li.appendChild(rm); list.appendChild(li);
    }
    const locked = readOnlyReason();
    if (locked) {
      for (const li of Array.from(list.children || [])) if (li && typeof li.querySelectorAll === 'function') for (const b of Array.from(li.querySelectorAll('button, input'))) b.disabled = true;
    }
    if (focusKey) {
      const wanted = findByFocusKey(list, focusKey) || (focusFallback ? findByFocusKey(list, focusFallback) : null);
      const target = wanted ? visibleFocusTarget(wanted, list) : null;
      if (target && !target.disabled && typeof target.focus === 'function') target.focus();
    }
    const ceSongs = state.changes.filter(c => c.type === 'song').length;
    const discSongs = state.changes.filter(c => c.type === 'discSong');
    const discSongCount = discSongs.length;
    const discSongXaBytes = discSongs.reduce((a, c) => a + (c.xa ? c.xa.byteLength : 0), 0);
    const identityChanges = state.changes.filter(c => c.type === 'identity');
    const idPicCount = identityChanges.filter(c => c.picture).length;
    const idTitleCount = shownTitles.size;
    const idVariantCount = identityChanges.filter(c => c.variant).length;
    const identityCount = identityChanges.length;
    const addedCostumeCount = state.changes.filter(c => c.type === 'addedCostume').length;
    const addedSongCount = state.changes.filter(c => c.type === 'addedSong').length;
    const addedStageCount = state.changes.filter(c => c.type === 'addedStage').length;
    const songSelectEnabled = songSelectOn();
    const songSelectWrap = $('songSelectOption');
    if (songSelectWrap) songSelectWrap.hidden = !(canAddCostumes() && addedSongCount > 0);
    const songSelectNote = $('songSelectNote');
    if (songSelectNote) {
      songSelectNote.textContent = songSelectEnabled
        ? 'Players press SQUARE at the stage select to pick one of your new songs.'
        : 'The new songs are stored on the disc, but the game gets no code to pick them, so they cannot be played in it.';
    }
    const computerOffered = canAddComputer(), computerAdded = computerOffered && computerOn();
    if ($('computerOption')) $('computerOption').hidden = !computerOffered;
    if ($('computerNote') && computerOffered) {
      $('computerNote').textContent = (computerAdded && computerFullMsg()) ||
        `Start VERSUS with one controller: player 1 picks both dancers and the computer dances for player 2. L1 and R1 at Character Select change its level from 10 to 100. Controller 2 joins with any button. With it, the disc has room for ${computerMaxEntries(state.addedPatch)} added costumes, songs and stages instead of ${addedEntryLimit(state.addedPatch, false)}.`;
    }
    const computerLine = computerAdded ? 'A computer opponent for 2-player VERSUS will be written to the saved disc.' : '';
    let summary = 'No changes yet.', any = false, hasRows = false;
    if (locked) summary = esc(locked) + (state.changes.length ? '<br>These changes were made for another game disc. Open that disc again to go on with them.' : '');
    else if (state.bytes) {
      try {
        const { plan, warnings, moveOps } = buildPlan();
        hasRows = !!(plan && plan.rows.length);
        any = !!plan || ceSongs > 0;
        const songWarnings = discSongs.flatMap(c => c.warnings || []);
        const allWarnings = warnings.concat(songWarnings);
        const discSongLine = discSongCount
          ? `${discSongCount} custom song${discSongCount === 1 ? '' : 's'} will be written to the saved disc${discSongXaBytes ? ` (${fmt(discSongXaBytes)} bytes of audio)` : ''}.`
          : '';
        const identityLine = identityCount
          ? `${identityCountsText(idPicCount, idTitleCount, idVariantCount)} will be written to the saved disc.`
          : '';
        const addedCostumeLine = addedCostumeCount
          ? `${addedCostumeCount} new costume${addedCostumeCount === 1 ? '' : 's'} will be written to the saved disc.`
          : '';
        const addedSongLine = addedSongCount
          ? `${addedSongCount} new song${addedSongCount === 1 ? '' : 's'} will be written to the saved disc${songSelectEnabled ? '' : ' without the song select'}.`
          : '';
        const addedStageLine = addedStageCount
          ? `${addedStageCount} new stage version${addedStageCount === 1 ? '' : 's'} will be written to the saved disc.`
          : '';
        if (plan) {
          const moved = plan.rows.filter(r => r.placement === 'appended');
          const sectors = Math.ceil(Math.max(0, plan.growth) / 2048), head = state.catalog.disc && state.catalog.disc.data_headroom_sectors;
          summary = `<strong>${plan.rows.length} archive row(s) change</strong>, ${plan.rows.length - moved.length} in place, ${moved.length} appended.<br>` +
            `BUST2.BIN ${fmt(state.bytes.length)} → ${fmt(plan.newLength)} bytes (${plan.growth >= 0 ? '+' : ''}${fmt(plan.growth)}).` +
            (head != null ? `<br>Disc free space in this build: ${fmt(head)} sectors; this uses at most ${fmt(sectors)} before compression.` : '') +
            (moveOps.length ? `<br>Includes ${moveOps.length} motion bank(s) from the 3D viewer.` : '') +
            (discSongLine ? `<br>${discSongLine}` : '') +
            (identityLine ? `<br>${esc(identityLine)}` : '') +
            (addedCostumeLine ? `<br>${esc(addedCostumeLine)}` : '') +
            (addedSongLine ? `<br>${esc(addedSongLine)}` : '') +
            (addedStageLine ? `<br>${esc(addedStageLine)}` : '') +
            (computerLine ? `<br>${esc(computerLine)}` : '') +
            (ceSongs ? `<br>${ceSongs} song(s) in the mod file.` : '') +
            allWarnings.map(w => `<br><span class="note">${esc(w)}</span>`).join('');
        } else if (discSongCount || identityCount || addedCostumeCount || addedSongCount || addedStageCount || computerAdded) {
          summary = [discSongLine, identityLine ? esc(identityLine) : '', addedCostumeLine ? esc(addedCostumeLine) : '', addedSongLine ? esc(addedSongLine) : '', addedStageLine ? esc(addedStageLine) : '', computerLine ? esc(computerLine) : ''].filter(Boolean).join('<br>') +
            (ceSongs ? `<br>${ceSongs} song(s) in the mod file.` : '') +
            allWarnings.map(w => `<br><span class="note">${esc(w)}</span>`).join('');
        } else if (ceSongs) summary = `${ceSongs} song(s): they travel in the mod file. BUST2.BIN is unchanged.` + allWarnings.map(w => `<br><span class="note">${esc(w)}</span>`).join('');
        else if (allWarnings.length) summary = allWarnings.map(esc).join('<br>');
      } catch (e) { summary = `Cannot build: ${esc(e.message)}`; }
    }
    $('planSummary').innerHTML = summary;
    const canSaveDisc = !!(state.stored && (hasRows || discSongCount > 0 || identityCount > 0 || addedCostumeCount > 0 || addedSongCount > 0 || addedStageCount > 0 || computerAdded));
    canDownload = { disc: canSaveDisc, bin: any, mod: hasRows, bundle: !!(state.changes.some(c => c.type !== 'discSong' && c.type !== 'identity' && !isAddedContentType(c.type)) || viewerMoveOps([]).length) };
    if (locked) canDownload = { disc: false, bin: false, mod: false, bundle: false };
    const discNote = $('saveDiscNote');
    if (discNote) {
      const note = saveDiscNoteText(ceSongs, discSongCount, identityCount, idPicCount + idTitleCount, idVariantCount, addedCostumeCount, addedSongCount, addedStageCount);
      discNote.textContent = note;
      discNote.hidden = !note;
    }
    updateDownloadButtons();
    $('clearChanges').disabled = !(state.changes.length || computerAdded) || !!locked;
  }
  function save(blobOrBytes, name, type, revokeMs) {
    const blob = blobOrBytes instanceof Blob ? blobOrBytes : new Blob([blobOrBytes], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), revokeMs || 30000);
  }
  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function checkAddedBaseConflicts(addedSpecs, addedPatch, bytes, editedByRow) {
    const limits = addedPatch && addedPatch.limits && Array.isArray(addedPatch.limits.costumes) ? addedPatch.limits.costumes : [];
    for (const ac of addedSpecs) {
      const entry = limits.find(c => c.dancer === ac.dancer && c.base === ac.base);
      if (!entry) return `${ac.name} is based on a costume that cannot be used here.`;
      const conflictMsg = `${ac.name} is based on a costume you also replaced. Remove one of the two.`;
      const modelRows = [...new Set([...(entry.rows.models || []), ...(Number.isInteger(entry.rows.ending) ? [entry.rows.ending] : [])])];
      for (const r of modelRows) {
        if (!editedByRow.has(r)) continue;
        const origRow = BAG2ArchiveEdit.rowBytes(bytes, r);
        const newRow = editedByRow.get(r);
        if (newRow.length > origRow.length) return conflictMsg;
        let origKids, newKids;
        try {
          origKids = AddedContent.children(origRow);
          newKids = AddedContent.children(newRow);
        } catch (e) { return conflictMsg; }
        if (origKids.length !== newKids.length) return conflictMsg;
        for (const m of (entry.models || [])) {
          const k = m.child;
          if (k >= origKids.length || k >= newKids.length) return conflictMsg;
          const ob = origRow.subarray(origKids[k].start, origKids[k].start + origKids[k].size);
          const nb = newRow.subarray(newKids[k].start, newKids[k].start + newKids[k].size);
          if (!bytesEqual(ob, nb)) return conflictMsg;
        }
      }
      const picRows = [...new Set(entry.rows.pictures || [])];
      for (const r of picRows) {
        if (!editedByRow.has(r)) continue;
        const origRow = BAG2ArchiveEdit.rowBytes(bytes, r);
        const newRow = editedByRow.get(r);
        let origKids, newKids, first;
        try {
          origKids = AddedContent.children(origRow);
          newKids = AddedContent.children(newRow);
          first = AddedContent.pictureBase(origRow);
        } catch (e) { return conflictMsg; }
        if (origKids.length !== newKids.length) return conflictMsg;
        for (const p of (entry.pictures || [])) {
          const k = first + p.child;
          if (k >= origKids.length) return conflictMsg;
          const ob = origRow.subarray(origKids[k].start, origKids[k].start + origKids[k].size);
          const nb = newRow.subarray(newKids[k].start, newKids[k].start + newKids[k].size);
          if (!bytesEqual(ob, nb)) return conflictMsg;
        }
      }
    }
    return null;
  }
  async function saveDisc(preopenedImage = null) {
    if (!state.bytes || exporting) return;
    if (readOnlyReason()) { status(readOnlyReason(), 'error'); return; }
    const ceSongs = state.changes.filter(c => c.type === 'song').length;
    const discSongs = state.changes.filter(c => c.type === 'discSong');
    const identityChanges = state.changes.filter(c => c.type === 'identity');
    const addedCostumes = state.changes.filter(c => c.type === 'addedCostume');
    const addedSongs = state.changes.filter(c => c.type === 'addedSong');
    const addedStages = state.changes.filter(c => c.type === 'addedStage');
    const identityPictures = identityChanges.filter(c => c.picture).map(c => c.picture);
    const identityTitles = identityChanges.filter(c => c.title).map(c => c.title);
    const identityVariants = identityChanges.filter(c => c.variant).map(c => c.variant);
    const hasPicOrTitle = identityPictures.length > 0 || identityTitles.length > 0;
    const hasVariants = identityVariants.length > 0;
    const hasIdentityChanges = hasPicOrTitle || hasVariants;
    if (!state.stored) {
      status('Open your own game disc to save a changed copy of it.', 'warn');
      return;
    }
    if (addedCostumes.length && !canAddCostumes()) {
      status(ADDED_COSTUME_ONLY_MSG, 'error');
      return;
    }
    if (addedSongs.length && !canAddCostumes()) {
      status(ADDED_SONG_ONLY_MSG, 'error');
      return;
    }
    if (addedStages.length && !canAddCostumes()) {
      status(ADDED_STAGE_ONLY_MSG, 'error');
      return;
    }
    const addComputer = canAddComputer() && computerOn();
    if (computerWanted() && !addComputer) {
      status('The data for the computer opponent did not load. Reload the page and try again.', 'error');
      return;
    }
    if (addComputer && computerFullMsg()) {
      status(computerFullMsg(), 'error');
      return;
    }
    if (addComputer && !window.AddedContent) {
      status('The computer opponent tool did not load. Reload the page and try again.', 'error');
      return;
    }
    if ((addedCostumes.length || addedSongs.length || addedStages.length) && !window.AddedContent) {
      status(addedCostumes.length
        ? 'The added costume tool did not load. Reload the page and try again.'
        : (addedSongs.length ? 'The added song tool did not load. Reload the page and try again.' : 'The added stage tool did not load. Reload the page and try again.'), 'error');
      return;
    }
    if (hasIdentityChanges && !identityDiscOk(hasVariants)) {
      status(identityOnlyMsg(hasPicOrTitle, hasVariants), 'error');
      return;
    }
    if (discSongs.length && isJpDisc()) {
      status(usaOnlyMsg(), 'error');
      return;
    }
    if (!window.DiscSave || (state.stored.compressed && (!window.CeArchiveSave || !window.LzbEncodeClient))) {
      status('The disc image writer did not load. Reload the page and try again.', 'error');
      return;
    }
    // Snapshot once so opening another file during the save cannot mix two games.
    const opened = state.opened;
    const bytes = state.bytes;
    const storedSha = state.stored.storedSha;
    const disc = state.disc;
    const packedArchive = state.stored.compressed ? state.stored.stored : null;
    const addedPatch = (addedCostumes.length || addedSongs.length || addedStages.length || addComputer) ? state.addedPatch : null;
    const addedSpecs = addedCostumes.slice();
    const addedSongSpecs = addedSongs.map(c => ({ name: c.name, seconds: c.seconds, chart: c.chart, xa: c.xa }));
    const addedStageSpecs = addedStages.slice();
    const addSongSelect = songSelectOn();
    if (hasIdentityChanges && !packedArchive && !isOriginalDisc()) {
      status(identityOnlyMsg(hasPicOrTitle, hasVariants), 'error');
      return;
    }
    const songSpecs = discSongs.map(c => ({ song: c.song, chart: c.chart, seconds: c.seconds, xa: c.xa }));
    const otherFileCount = state.changes.filter(fromOtherFile).length;
    let built;
    try {
      built = buildPlan();
    } catch (e) {
      status(`Could not build the disc image: ${e.message}`, 'error');
      return;
    }
    const rowCount = built.plan ? built.plan.rows.length : 0;
    if (!rowCount && !songSpecs.length && !hasIdentityChanges && !addedSpecs.length && !addedSongSpecs.length && !addedStageSpecs.length && !addComputer) {
      status('No archive changes: the disc would be unchanged (songs travel in the mod file).', 'warn');
      return;
    }
    const editedByRow = new Map();
    if (built.plan) for (const r of built.plan.rows) editedByRow.set(r.row, r.bytes);
    if (addedSpecs.length) {
      const conflict = checkAddedBaseConflicts(addedSpecs, addedPatch, bytes, editedByRow);
      if (conflict) {
        status(conflict, 'error');
        return;
      }
    }
    if (!disc) {
      showDiscRepick();
      status('This page no longer has your disc. Choose the same disc again.', 'warn');
      return;
    }
    clearSavedCue();
    setExporting(true);
    let packer = null;
    try {
      status('Opening your game disc…');
      const image = preopenedImage || await DiscSave.openSame(disc, storedSha, sha256);
      const takenTracks = new Set(identityTitles.map(t => t.track));
      const ownTitleSongs = packedArchive
        ? discSongs.filter(c => typeof c.title === 'string' && c.title.trim() && c.title.trim() !== discSongName(c.song) && !takenTracks.has(c.song))
        : [];
      const needsIdentityMap = hasIdentityChanges || ownTitleSongs.length > 0;
      const extraNotes = [];
      let identityOpt = null;
      let loadedIdentityMap = null;
      if (needsIdentityMap) {
        if (!window.CeIdentitySource || typeof CeIdentitySource.loadMap !== 'function' || !window.CeIdentity) {
          const reason = 'The picture list loader did not load. Reload the page and try again.';
          if (hasIdentityChanges) { status(reason, 'error'); return; }
          extraNotes.push(`The song title in the game was not changed: ${reason}`);
        } else {
          const exe = await image.readFile('SLUS_011.59');
          const loaded = await CeIdentitySource.loadMap({ archiveSha: storedSha, archive: packedArchive, exe, sha256 });
          if (!loaded || !loaded.map) {
            const reason = (loaded && loaded.reason) || 'This disc has no picture list.';
            if (hasIdentityChanges) { status(reason, 'error'); return; }
            extraNotes.push(`The song title in the game was not changed: ${reason}`);
          } else {
            loadedIdentityMap = loaded.map;
            if (hasVariants && !variantSlotSupport(loaded.map)) {
              status(CE_NO_VARIANT_SLOTS_MSG, 'error');
              return;
            }
            const picEdits = identityPictures.map(p => {
              const e = { id: p.id, indices: p.indices, palettes: p.palettes };
              if (p.palette === 'replace') e.palette = 'replace';
              return e;
            });
            const titleEdits = identityTitles.map(t => ({
              track: t.track,
              width: t.width,
              indices: t.indices,
              text: t.text
            }));
            const variantEdits = identityVariants.map(v => {
              const fRes = copyVariantFiles(v.files);
              return {
                slot: v.slot,
                object: v.object,
                variant: v.variant,
                files: fRes.ok ? fRes.files : null,
                portrait: {
                  palette: new Uint16Array(v.portrait.palette),
                  indices: new Uint8Array(v.portrait.indices)
                },
                name: {
                  width: v.name.width,
                  height: v.name.height,
                  indices: new Uint8Array(v.name.indices)
                }
              };
            });
            if (ownTitleSongs.length > 0) {
              try {
                const realTitles = await CeIdentity.readTitles(loaded.map, { exe, readRow: r => BAG2ArchiveEdit.rowBytes(bytes, r) });
                let drawGlyph;
                if (typeof CeIdentitySource.makeGlyphDrawer === 'function') {
                  try {
                    const c = document.createElement('canvas');
                    if (c && typeof c.getContext === 'function' && c.getContext('2d')) drawGlyph = CeIdentitySource.makeGlyphDrawer();
                  } catch (e) { /* no canvas 2d */ }
                }
                const ctx = drawGlyph
                  ? { map: loaded.map, titles: realTitles, edits: titleEdits, drawGlyph }
                  : { map: loaded.map, titles: realTitles, edits: titleEdits };
                const res = CeIdentitySource.songTitleEdits(ownTitleSongs.map(c => ({ song: c.song, title: c.title })), takenTracks, ctx);
                if (res && Array.isArray(res.titles) && res.titles.length) titleEdits.push(...res.titles);
                if (res && Array.isArray(res.warnings) && res.warnings.length) extraNotes.push(...res.warnings);
              } catch (e) {
                extraNotes.push(`The song title in the game was not changed: ${(e && e.message) || String(e)}`);
              }
            }
            if (picEdits.length || titleEdits.length || variantEdits.length) {
              const edits = { pictures: picEdits, titles: titleEdits };
              if (variantEdits.length) edits.variants = variantEdits;
              identityOpt = { map: loaded.map, edits };
            }
          }
        }
      }
      const hasSavedVariants = !!(identityOpt && Array.isArray(identityOpt.edits.variants) && identityOpt.edits.variants.length);
      const hasSavedPicOrTitle = !!(identityOpt && (identityOpt.edits.pictures.length || identityOpt.edits.titles.length));
      const identityStageMsg = hasSavedVariants
        ? (hasSavedPicOrTitle ? 'Changing names, pictures and new costumes…' : 'Adding new costumes…')
        : 'Changing names and pictures…';
      status(songSpecs.length ? 'Applying your changes and songs…' : (identityOpt && !rowCount ? identityStageMsg : 'Applying your changes to BUST2.BIN…'));
      // A Community Edition disc keeps its rows packed, so the changed rows are packed one by one instead of writing the unpacked copy.
      const archiveBytes = packedArchive ? null : built.plan ? BAG2ArchiveEdit.applyPlan(bytes, built.plan) : bytes;
      status('Writing your changed disc image…');
      const outName = DiscSave.fileName(disc.name);
      const buildOpts = {
        sha256,
        onProgress(stage, info) {
          if (stage === 'identity') status(identityStageMsg);
          else if (stage === 'packing' && info && info.done < info.total) status(`Packing changed file ${info.done + 1} of ${info.total}. A large one can take half a minute…`);
          else if (stage === 'writing') status('Writing your changed disc image…');
          else if (stage === 'checking') status('Checking the finished disc image…');
        }
      };
      if (songSpecs.length) buildOpts.songs = songSpecs;
      if (identityOpt) buildOpts.identity = identityOpt;
      if (addedSpecs.length || addedSongSpecs.length || addedStageSpecs.length || addComputer) {
        const readEditedRow = async r => (editedByRow.has(r) ? editedByRow.get(r) : BAG2ArchiveEdit.rowBytes(bytes, r));
        const costumes = [];
        const renamed = identityOpt && identityOpt.edits.pictures.length
          ? (await CeIdentity.apply(identityOpt.map, { pictures: identityOpt.edits.pictures, titles: [] },
            { exe: await image.readFile('SLUS_011.59'), readRow: readEditedRow })).rows
          : new Map();
        async function ensureSaveIdentityMap() {
          if (loadedIdentityMap) return loadedIdentityMap;
          if (!window.CeIdentitySource || typeof CeIdentitySource.loadMap !== 'function') {
            status('The picture list loader did not load. Reload the page and try again.', 'error');
            return null;
          }
          const exe = await image.readFile('SLUS_011.59');
          const loaded = await CeIdentitySource.loadMap({ archiveSha: storedSha, archive: packedArchive, exe, sha256 });
          if (!loaded || !loaded.map) {
            status((loaded && loaded.reason) || 'This disc has no picture list.', 'error');
            return null;
          }
          loadedIdentityMap = loaded.map;
          return loadedIdentityMap;
        }
        async function readRowChild(rowIndex, childIndex, costumeName) {
          const rowBytes = await readEditedRow(rowIndex);
          const kid = AddedContent.children(rowBytes)[childIndex];
          if (!kid || kid.start + kid.size > rowBytes.length) {
            throw new Error(`Could not read the original picture template for ${costumeName}.`);
          }
          return rowBytes.slice(kid.start, kid.start + kid.size);
        }
        for (const ac of addedSpecs) {
          const limit = addedPatch.limits.costumes.find(c => c.dancer === ac.dancer && c.base === ac.base);
          const picRow = limit ? limit.rows.pictures[0] : -1;
          let pictures = new Map(ac.pictures.map(p => [p.child, p.bytes]));
          if (renamed.has(picRow)) pictures = AddedContent.carryPictureEdits(pictures, await readEditedRow(picRow), renamed.get(picRow));
          const hasMenu = !!(ac.menu && ADDED_MENU_SLOTS.some(s => ac.menu[s.key]));
          if (ac.matchName || hasMenu) {
            if (!await ensureSaveIdentityMap()) return;
          }
          if (ac.matchName) {
            const entry = findMatchNameEntry(loadedIdentityMap, picRow);
            if (!entry) {
              status(`Could not find the name in a match entry for ${ac.name}.`, 'error');
              return;
            }
            if (ac.matchName.width !== entry.width || ac.matchName.height !== entry.height) {
              status(`The name in a match for ${ac.name} is ${ac.matchName.width} x ${ac.matchName.height} pixels, but this disc expects ${entry.width} x ${entry.height} pixels.`, 'error');
              return;
            }
            pictures = AddedContent.writeMatchName({
              pictures,
              row: await readEditedRow(picRow),
              entry,
              indices: ac.matchName.indices
            });
          }
          let versus = null;
          let versusP2 = null;
          let portrait = null;
          if (hasMenu) {
            const entries = new Map();
            for (const slot of ADDED_MENU_SLOTS) {
              const saved = ac.menu[slot.key];
              if (!saved) continue;
              const entry = findMenuPictureEntry(loadedIdentityMap, slot, ac.dancer);
              if (!entry) {
                status(`Could not find the ${slot.label} entry for ${ac.name}.`, 'error');
                return;
              }
              if (saved.width !== entry.width || saved.height !== entry.height) {
                status(`The ${slot.label} for ${ac.name} is ${saved.width} x ${saved.height} pixels, but this disc expects ${entry.width} x ${entry.height} pixels.`, 'error');
                return;
              }
              entries.set(slot.key, entry);
            }
            if (ac.menu.versus) {
              versus = new Map();
              const entry = entries.get('versus');
              const tmpl = await readRowChild(entry.at.row, entry.at.path[0], ac.name);
              versus.set(0, AddedContent.menuPictureTim(tmpl, entry, ac.menu.versus.indices, ac.menu.versus.palettes));
              if (addedPatch.versus && Array.isArray(addedPatch.versus.own_p2) && addedPatch.versus.own_p2.includes(ac.dancer)) {
                const p2Entry = findMenuPictureEntry(loadedIdentityMap, ADDED_MENU_BY_KEY.get('versus'), ac.dancer, 2);
                if (!p2Entry) {
                  status(`Could not find the player 2 VERSUS picture entry for ${ac.name}.`, 'error');
                  return;
                }
                if (ac.menu.versus.width !== p2Entry.width || ac.menu.versus.height !== p2Entry.height) {
                  status(`The VERSUS picture for ${ac.name} is ${ac.menu.versus.width} x ${ac.menu.versus.height} pixels, but this disc expects ${p2Entry.width} x ${p2Entry.height} pixels.`, 'error');
                  return;
                }
                const p2Tmpl = await readRowChild(p2Entry.at.row, p2Entry.at.path[0], ac.name);
                const mirrored = AddedContent.mirrorIndices(ac.menu.versus.indices, ac.menu.versus.width, ac.menu.versus.height);
                versusP2 = new Map([[0, AddedContent.menuPictureTim(p2Tmpl, p2Entry, mirrored, ac.menu.versus.palettes)]]);
              }
              const vsDancer = addedPatch.versus && Array.isArray(addedPatch.versus.dancers)
                ? addedPatch.versus.dancers.find(d => d && d.dancer === ac.dancer)
                : null;
              if (vsDancer && Array.isArray(vsDancer.parts) && vsDancer.parts.some(p => p && p.part === 2)) {
                const p1First = Array.isArray(addedPatch.versus.first_child) ? addedPatch.versus.first_child[0] : 3;
                const part2Tmpl = await readRowChild(vsDancer.rows[0], p1First + 2, ac.name);
                versus.set(2, AddedContent.blankTim(part2Tmpl));
              }
            }
            if (ac.menu.versusName) {
              if (!versus) versus = new Map();
              const entry = entries.get('versusName');
              const tmpl = await readRowChild(entry.at.row, entry.at.path[0], ac.name);
              versus.set(1, AddedContent.menuPictureTim(tmpl, entry, ac.menu.versusName.indices, ac.menu.versusName.palettes));
            }
            if (ac.menu.portrait) {
              portrait = AddedContent.portraitTim(addedPatch, ac.menu.portrait.indices, ac.menu.portrait.palettes[0]);
            }
          }
          const costumeOpts = {
            patch: addedPatch,
            dancer: ac.dancer,
            base: ac.base,
            name: ac.name,
            pictures,
            models: new Map(ac.models.map(m => [m.child, m.bytes])),
            readRow: readEditedRow
          };
          if (ac.dances && ac.dances.bytes) costumeOpts.dances = ac.dances.bytes;
          if (versus) costumeOpts.versus = versus;
          if (versusP2) costumeOpts.versusP2 = versusP2;
          if (portrait) costumeOpts.portrait = portrait;
          costumes.push(await AddedContent.makeCostume(costumeOpts));
        }
        const stages = [];
        for (const as of addedStageSpecs) {
          const spec = addedStageSpecByNumber(as.stage, addedPatch);
          if (!spec) {
            status(`${as.name}: This disc does not support stage ${as.stage}.`, 'error');
            return;
          }
          try {
            const baseRow = await readEditedRow(spec.rows[0]);
            const assembled = assembleStageRow(baseRow, as.members);
            stages.push(await AddedContent.makeStage({
              patch: addedPatch,
              stage: as.stage,
              name: as.name,
              row: assembled,
              readRow: readEditedRow
            }));
          } catch (e) {
            const msg = (e && e.message) || 'Could not build this stage version.';
            status(`${as.name}: ${msg}`, 'error');
            return;
          }
        }
        buildOpts.added = { patch: addedPatch, costumes };
        if (addedSongSpecs.length) {
          buildOpts.added.songs = addedSongSpecs;
          if (!addSongSelect) buildOpts.added.songSelect = false;
        }
        if (stages.length) buildOpts.added.stages = stages;
        if (addComputer) buildOpts.added.computer = true;
      }
      if (packedArchive) {
        packer = LzbEncodeClient.create();
        const planRows = built.plan ? built.plan.rows.map(r => ({ row: r.row, bytes: r.bytes })) : [];
        buildOpts.ce = { stored: packedArchive, rows: planRows, encodeRow: data => packer.encodeRow(data) };
      }
      const result = await DiscSave.build(image, archiveBytes, buildOpts);
      save(result.blob, outName, 'application/octet-stream', 10 * 60 * 1000);
      if (state.opened === opened) showSavedCue(outName);
      const notes = [];
      if (ceSongs) notes.push(`${ceSongs} song(s) left out: songs travel only in the mod file (.bust2).`);
      if (otherFileCount) notes.push(`Includes ${otherFileCount} change(s) made for another game file.`);
      if (extraNotes.length) notes.push(...extraNotes);
      if (result.warnings && result.warnings.length) notes.push(...result.warnings);
      const appliedPicCount = identityOpt ? identityOpt.edits.pictures.length : 0;
      const appliedTitleCount = identityOpt ? identityOpt.edits.titles.length - identityTitles.length + oncePerTitle(identityTitles).length : 0;
      const appliedVariantCount = identityOpt && Array.isArray(identityOpt.edits.variants) ? identityOpt.edits.variants.length : 0;
      const parts = [];
      if (rowCount) parts.push(`${rowCount} row change${rowCount === 1 ? '' : 's'}`);
      if (songSpecs.length) parts.push(`${songSpecs.length} song${songSpecs.length === 1 ? '' : 's'}`);
      if (appliedPicCount) parts.push(`${appliedPicCount} picture${appliedPicCount === 1 ? '' : 's'}`);
      if (appliedTitleCount) parts.push(`${appliedTitleCount} song title${appliedTitleCount === 1 ? '' : 's'}`);
      if (appliedVariantCount) parts.push(`${appliedVariantCount} new costume${appliedVariantCount === 1 ? '' : 's'}`);
      if (addedSpecs.length) parts.push(`${addedSpecs.length} new costume${addedSpecs.length === 1 ? '' : 's'}`);
      if (addedSongSpecs.length) parts.push(`${addedSongSpecs.length} new song${addedSongSpecs.length === 1 ? '' : 's'}`);
      if (addedStageSpecs.length) parts.push(`${addedStageSpecs.length} new stage version${addedStageSpecs.length === 1 ? '' : 's'}`);
      if (addComputer) parts.push('the computer opponent');
      const computerHint = addComputer ? ' In the game, start VERSUS with one controller; L1 and R1 at Character Select change the computer\'s level.' : '';
      const costumeHint = addedSpecs.length ? ' In the game, press SQUARE at Character Select to step through the costumes.' : '';
      const songHint = addedSongSpecs.length
        ? (addSongSelect
          ? ' In the game, press SQUARE at the VERSUS stage select to step through the songs.'
          : ' The new songs are on the disc without the song select, so the game cannot pick them.')
        : '';
      const stageHint = addedStageSpecs.length ? ' In the game, press L1 at the 2-player VERSUS stage select to step through the stages.' : '';
      const baseMsg = `Saved ${outName} (${fmt(result.blob.size)} bytes, ${parts.join(', ')}). You can open it in an emulator.${costumeHint}${songHint}${stageHint}${computerHint}`;
      status(notes.length ? `${baseMsg} ${notes.join(' ')}` : baseMsg, notes.length ? 'warn' : 'ok');
    } catch (e) {
      if (isUnreadableFileError(e)) {
        if (state.opened === opened && state.disc === disc) state.disc = null;
        showDiscRepick();
        status('This page can no longer read your disc (it may have been moved, changed or deleted). Choose the same disc again.', 'warn');
      } else {
        const msg = (e && e.message) || '';
        if (/Could not find chart data for |Stage row has no DFS_ members|Stage row member 0 is not a DBI_ block|is outside member 0/.test(msg)) {
          status(ROW_LAYOUT_CONFLICT_MSG, 'error');
        } else if (msg === usaOnlyMsg()) {
          status(msg, 'error');
        } else if (addComputer && e && e.code === 'no-chart-room') {
          status('The new songs do not fit beside the computer opponent. Remove a new song, costume or stage, or leave the computer opponent out.', 'error');
        } else {
          const reason = packedArchive && typeof DiscSave.ceErrorText === 'function' ? DiscSave.ceErrorText(e) : msg;
          status(`Could not save the disc image: ${reason}`, 'error');
        }
      }
    } finally {
      if (packer) packer.dispose();
      setExporting(false);
    }
  }
  async function onRepickDisc(file, andSave = true, readyMsg = null) {
    if (!file || !state.stored || !window.DiscSave) return;
    const pick = ++repickSeq;
    const opened = state.opened;
    const storedSha = state.stored.storedSha;
    setExporting(true);
    let image = null;
    try {
      status(`Checking ${file.name}…`);
      image = await DiscSave.openSame(file, storedSha, sha256);
    } catch (e) {
      if (pick !== repickSeq || state.opened !== opened) return;
      if (andSave) showDiscRepick();
      status(isUnreadableFileError(e) ? 'This page could not read that file. Choose your game disc (.bin) again.' : e.message, 'error');
      return;
    } finally {
      setExporting(false);
    }
    if (pick !== repickSeq || state.opened !== opened) return;
    state.disc = file;
    hideDiscRepick();
    if (andSave) { await saveDisc(image); return; }
    if (!isDiscSongsOpen()) await loadDiscSongs(opened);
    status(readyMsg || 'Your disc is ready. Press "Add to my changes" on the song.', 'ok');
    renderQueue();
  }
  function rememberedVersion() {
    const layout = state.catalog && state.catalog.build && state.catalog.build.layout;
    return layout === 'ce' ? 'bag2ce' : (layout === 'jp' ? 'bag2jp' : 'bag2us');
  }
  // The file shared between pages holds BUST2.BIN, not the disc. A remembered disc that opens without a question
  // fills that gap, so saving does not ask for the same disc again. Any failure leaves the page as it was.
  async function useRememberedDisc() {
    const files = window.RememberedFiles;
    if (!files || typeof files.open !== 'function' || !state.stored || state.disc || !window.DiscSave || readOnlyReason()) return;
    const opened = state.opened, seq = repickSeq;
    let file = null;
    try {
      const res = await files.open(rememberedVersion(), { ask: false });
      if (!res || res.state !== 'ready' || !res.file) return;
      file = res.file;
      await DiscSave.openSame(file, state.stored.storedSha, sha256);
    } catch (e) { return; }
    if (state.opened !== opened || seq !== repickSeq || state.disc) return;
    state.disc = file;
    hideDiscRepick();
    if (!isDiscSongsOpen()) await loadDiscSongs(opened);
    renderQueue();
  }
  function saveCue() {
    if (!lastSavedCue || !window.DiscSave) return;
    const binName = lastSavedCue;
    const cueName = binName.replace(/\.bin$/i, '') + '.cue';
    save(DiscSave.cueText(binName), cueName, 'text/plain;charset=utf-8');
    status(`Saved ${cueName} for ${binName}. Keep both files in the same folder.`, 'ok');
  }
  function downloadBin() {
    if (exporting) return;
    if (ceLocked()) { status(state.guard.message, 'warn'); return; }
    setExporting(true);
    try {
      const { plan } = buildPlan();
      const discSongCount = state.changes.filter(c => c.type === 'discSong').length;
      const idSum = identityChangeSummary();
      const addedCostumeCount = state.changes.filter(c => c.type === 'addedCostume').length;
      const addedSongCount = state.changes.filter(c => c.type === 'addedSong').length;
      const addedStageCount = state.changes.filter(c => c.type === 'addedStage').length;
      if (!plan) {
        if (addedCostumeCount || addedSongCount || addedStageCount) {
          const onlyDisc = [];
          if (discSongCount) onlyDisc.push('songs');
          if (idSum.count) onlyDisc.push(identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants));
          if (addedCostumeCount && !idSum.hasVariants) onlyDisc.push('new costumes');
          if (addedSongCount) onlyDisc.push('new songs');
          if (addedStageCount) onlyDisc.push('new stage versions');
          const what = onlyDisc.length > 1 ? `${onlyDisc.slice(0, -1).join(', ')} and ${onlyDisc[onlyDisc.length - 1]}` : onlyDisc[0];
          status(`No archive changes: BUST2.BIN would be unchanged. ${what[0].toUpperCase()}${what.slice(1)} are saved only on the disc copy (.bin) and were left out.`, 'warn');
        } else if (discSongCount && idSum.count) {
          status(`No archive changes: BUST2.BIN would be unchanged. Songs, ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin) and were left out.`, 'warn');
        } else if (idSum.count) {
          const phrase = identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants);
          status(`No archive changes: BUST2.BIN would be unchanged. ${phrase[0].toUpperCase() + phrase.slice(1)} are saved only with the disc image (.bin) and were left out.`, 'warn');
        } else {
          status(discSongCount
            ? 'No archive changes: BUST2.BIN would be unchanged. Songs need the saved disc (.bin) and were left out.'
            : 'No archive changes: BUST2.BIN would be unchanged (songs travel in the mod file).', 'warn');
        }
        return;
      }
      save(new Blob(BAG2ArchiveEdit.blobParts(state.bytes, plan)), 'BUST2.BIN');
      const leftOut = [];
      if (discSongCount) leftOut.push(`${discSongCount} song(s) need the saved disc (.bin) and were left out.`);
      if (idSum.count) {
        leftOut.push(idSum.hasVariants
          ? `${identityCountsText(idSum.picCount, idSum.titleCount, idSum.variantCount)} ${idSum.count === 1 ? 'is' : 'are'} saved only with the disc image (.bin) and ${idSum.count === 1 ? 'was' : 'were'} left out.`
          : `${idSum.count} name/picture change(s) are saved only with the disc image (.bin) and were left out.`);
      }
      if (addedCostumeCount) leftOut.push(`${addedCostumeCount} new costume(s) are saved only on the disc copy (.bin) and were left out.`);
      if (addedSongCount) leftOut.push(`${addedSongCount} new song(s) are saved only on the disc copy (.bin) and were left out.`);
      if (addedStageCount) leftOut.push(`${addedStageCount} new stage version(s) are saved only on the disc copy (.bin) and were left out.`);
      if (leftOut.length) {
        status(`Saved BUST2.BIN (${fmt(plan.newLength)} bytes, ${plan.rows.length} row(s) changed). ${leftOut.join(' ')} This is one file from inside the disc and does not boot; use "Save game disc (.bin)" to play.`, 'warn');
      } else {
        status(`Saved BUST2.BIN (${fmt(plan.newLength)} bytes, ${plan.rows.length} row(s) changed). This is one file from inside the disc and does not boot; use "Save game disc (.bin)" to play.`, 'ok');
      }
    } catch (e) { status(`Could not build BUST2.BIN: ${e.message}`, 'error'); }
    finally { setExporting(false); }
  }
  async function downloadModPackage() {
    if (!state.bytes || exporting) return;
    setExporting(true);
    let plan = null;
    try {
      if (!window.ModPackage) throw new Error('The mod package builder did not load.');
      const built = buildPlan();
      plan = built.plan;
      const entries = buildEditedRows(built);
      const discSongCount = state.changes.filter(c => c.type === 'discSong').length;
      const idSum = identityChangeSummary();
      const addedCostumeCount = state.changes.filter(c => c.type === 'addedCostume').length;
      const addedSongCount = state.changes.filter(c => c.type === 'addedSong').length;
      const addedStageCount = state.changes.filter(c => c.type === 'addedStage').length;
      const songs = state.changes.filter(c => c.type === 'song').length;
      if (!entries.length) {
        if ((addedCostumeCount || addedSongCount || addedStageCount) && !songs) {
          const onlyDisc = [];
          if (discSongCount) onlyDisc.push('songs');
          if (idSum.count) onlyDisc.push(identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants));
          if (addedCostumeCount && !idSum.hasVariants) onlyDisc.push('new costumes');
          if (addedSongCount) onlyDisc.push('new songs');
          if (addedStageCount) onlyDisc.push('new stage versions');
          const what = onlyDisc.length > 1 ? `${onlyDisc.slice(0, -1).join(', ')} and ${onlyDisc[onlyDisc.length - 1]}` : onlyDisc[0];
          status(`No archive changes: ${what} are saved only on the disc copy (.bin) and were left out.`, 'warn');
        } else if (discSongCount && idSum.count && !songs) {
          status(`No archive changes: songs, ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin) and were left out.`, 'warn');
        } else if (idSum.count && !songs) {
          status(`No archive changes: ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin) and were left out.`, 'warn');
        } else {
          status(discSongCount && !songs
            ? 'No archive changes: songs need the saved disc (.bin) and were left out.'
            : 'No archive changes: BUST2.BIN would be unchanged (songs travel in the mod file).', 'warn');
        }
        return;
      }
      const name = (($('modName') && $('modName').value) || '').trim() || 'My mod';
      const author = (($('modAuthor') && $('modAuthor').value) || '').trim();
      const pkg = await ModPackage.fromRows(state.bytes, entries, author ? { name, author } : { name });
      const filename = ModPackage.fileName(name);
      save(pkg.zip, filename, 'application/zip');
      const n = entries.length;
      const notes = [];
      if (songs) notes.push(`${songs} song(s) left out: songs travel only in the mod file (.bust2).`);
      if (discSongCount) notes.push(`${discSongCount} custom song(s) left out: they need the saved disc (.bin).`);
      if (idSum.count) {
        notes.push(idSum.hasVariants
          ? `${identityCountsText(idSum.picCount, idSum.titleCount, idSum.variantCount)} left out: ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin).`
          : `${idSum.count} name/picture change(s) left out: names and pictures are saved only with the disc image (.bin).`);
      }
      if (addedCostumeCount) notes.push(`${addedCostumeCount} new costume(s) left out: new costumes are saved only on the disc copy (.bin).`);
      if (addedSongCount) notes.push(`${addedSongCount} new song(s) left out: new songs are saved only on the disc copy (.bin).`);
      if (addedStageCount) notes.push(`${addedStageCount} new stage version(s) left out: new stage versions are saved only on the disc copy (.bin).`);
      status(`Saved ${filename} ("${name}") with ${n} row change${n === 1 ? '' : 's'}.${notes.length ? ' ' + notes.join(' ') : ''}`, notes.length ? 'warn' : 'ok');
    } catch (e) {
      if (e && Array.isArray(e.problems) && e.problems.length) {
        const hint = plan && plan.rows.length
          ? (canDownload.disc ? 'Use Save game disc (.bin) for this change.' : 'Use Save BUST2.BIN only (does not boot) for this change.')
          : '';
        statusErrors('Could not build the mod package:', e.problems, hint);
      } else {
        status(`Could not build the mod package: ${e.message}`, 'error');
      }
    } finally {
      setExporting(false);
    }
  }

  /* ------------------------------------------------------------------ mod file (.bust2, schema bust-mod/v1)
     One file holds every change: archive replacements (targets + native bytes), songs (track + audio) and the
     3D viewer's move edits. Loading it re-checks every change against the open BUST2.BIN. */
  const safe = s => String(s).replace(/[^A-Za-z0-9._ -]+/g, '_').slice(0, 80);
  async function saveMod() {
    if (exporting) return;
    setExporting(true);
    try {
      const { plan, moveOps } = buildPlan();
      const modItems = state.changes.filter(c => c.type !== 'discSong' && c.type !== 'identity' && !isAddedContentType(c.type));
      const discSongCount = state.changes.filter(c => c.type === 'discSong').length;
      const idSum = identityChangeSummary();
      const addedCostumeCount = state.changes.filter(c => c.type === 'addedCostume').length;
      const addedSongCount = state.changes.filter(c => c.type === 'addedSong').length;
      const addedStageCount = state.changes.filter(c => c.type === 'addedStage').length;
      const changes = modItems.map(c => (c.type === 'song'
        ? { kind: 'song', label: c.label, bytes: c.bytes, track: c.track, song: c.songName, format: c.format, source_file: c.file,
            status: 'placed on the disc by the CE build when it imports this mod' }
        : { kind: 'archive', label: c.label, type: c.type, bytes: c.bytes, targets: c.ops, source_file: c.file,
            placement: plan ? plan.rows.filter(r => c.ops.some(o => o.row === r.row)).map(r => ({ row: r.row, placement: r.placement, offset: r.newOffset })) : [] }));
      let motionEdits = {};
      try { motionEdits = JSON.parse(localStorage.getItem(`bag2ce-move-viewer-edits:${state.editsSha}`) || '{}') || {}; } catch (e) { motionEdits = {}; }
      if (!$('includeMoves').checked) motionEdits = {};
      for (const key of keysOfAddedDances()) delete motionEdits[key];
      if (!changes.length && !Object.keys(motionEdits).length && (discSongCount || idSum.count || addedCostumeCount || addedSongCount || addedStageCount)) {
        if (addedCostumeCount || addedSongCount || addedStageCount) {
          const onlyDisc = [];
          if (discSongCount) onlyDisc.push('custom songs');
          if (idSum.count) onlyDisc.push(identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants));
          if (addedCostumeCount && !idSum.hasVariants) onlyDisc.push('new costumes');
          if (addedSongCount) onlyDisc.push('new songs');
          if (addedStageCount) onlyDisc.push('new stage versions');
          const what = onlyDisc.length > 1 ? `${onlyDisc.slice(0, -1).join(', ')} and ${onlyDisc[onlyDisc.length - 1]}` : onlyDisc[0];
          status(`No changes for the mod file: ${what} are saved only on the disc copy (.bin). Use "Save game disc (.bin)".`, 'warn');
        } else if (discSongCount && idSum.count) {
          status(`No changes for the mod file: custom songs, ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin). Use "Save game disc (.bin)".`, 'warn');
        } else if (idSum.count) {
          status(`No changes for the mod file: ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin). Use "Save game disc (.bin)".`, 'warn');
        } else {
          status('No changes for the mod file: custom songs are left out of .bust2 files. Use "Save game disc (.bin)".', 'warn');
        }
        return;
      }
      const result = plan ? await sha256(BAG2ArchiveEdit.applyPlan(state.bytes, plan)) : state.sha;
      const name = safe($('modName').value.trim() || 'My BAG2 CE mod');
      const mod = await BustPackage.packMod(changes, {
        game: 'bag2', name, tool: 'BAG Web Tools · Mod Builder',
        base: { filename: 'BUST2.BIN', bytes: state.bytes.length, sha256: state.sha, catalog_build: state.catalog ? state.catalog.build : null },
        result: { bust2_bytes: plan ? plan.newLength : state.bytes.length, bust2_sha256: result },
        extra: { motion_edits: motionEdits, motion_banks: moveOps.map(o => ({ label: o.label, row: o.row, member: 1, bytes: o.bytes.length })),
          policy: 'Replacements only. In place when a row fits its sectors, else appended at a 0x800 boundary with its table entry repointed.' }
      });
      save(mod.bytes, mod.filename);
      const songs = changes.filter(c => c.kind === 'song').length;
      const leftOutParts = [];
      if (discSongCount) leftOutParts.push(`${discSongCount} custom song(s) left out: songs are saved on the disc, not in the .bust2 mod file.`);
      if (idSum.count) {
        leftOutParts.push(idSum.hasVariants
          ? `${identityCountsText(idSum.picCount, idSum.titleCount, idSum.variantCount)} left out: ${identityKindsPhrase(idSum.hasPicOrTitle, idSum.hasVariants)} are saved only with the disc image (.bin).`
          : `${idSum.count} name/picture change(s) left out: names and pictures are saved only with the disc image (.bin).`);
      }
      if (addedCostumeCount) leftOutParts.push(`${addedCostumeCount} new costume(s) left out: new costumes are saved only on the disc copy (.bin).`);
      if (addedSongCount) leftOutParts.push(`${addedSongCount} new song(s) left out: new songs are saved only on the disc copy (.bin).`);
      if (addedStageCount) leftOutParts.push(`${addedStageCount} new stage version(s) left out: new stage versions are saved only on the disc copy (.bin).`);
      const leftOut = leftOutParts.length ? ` ${leftOutParts.join(' ')}` : '';
      status(`Saved ${mod.filename}: ${changes.length - songs} archive change(s), ${songs} song(s)${Object.keys(motionEdits).length ? ', move changes from the 3D viewer' : ''}. Load it here again, open it in the Asset Exporter, or give it to the CE build.${leftOut}`, leftOutParts.length ? 'warn' : 'ok');
    } catch (e) { status(`Could not save the mod: ${e.message}`, 'error'); }
    finally { setExporting(false); }
  }
  async function loadMod(file) {
    try {
      assertEditable();
      const raw = new Uint8Array(await file.arrayBuffer());
      if (!BustPackage.isPackage(raw)) throw new Error('This is not a .bust2 file.');
      const result = await BustPackage.unpack(raw);
      if (!BustPackage.isMod(result.manifest)) throw new Error('This .bust2 is a single asset, not a mod. Pick a target and import it as a file instead.');
      if (result.manifest.game !== 'bag2') throw new Error(`This mod is for ${result.manifest.game}, not Bust a Groove 2.`);
      const loaded = [];
      for (const c of BustPackage.modChanges(result)) {
        if (c.kind === 'song') {
          loaded.push({ id: nextId++, label: c.label, type: 'song', track: c.track, songName: c.song || '', format: c.format, file: c.source_file || file.name, sha: c.sha256, bytes: c.bytes.slice() });
          continue;
        }
        for (const t of c.targets) if (t.row >= state.toc.rows.length) throw new Error(`${c.label}: row ${t.row} does not exist in this BUST2.BIN.`);
        loaded.push({ id: nextId++, label: c.label, type: c.type || 'raw', file: c.source_file || file.name, sha: c.sha256, bytes: c.bytes.slice(), ops: c.targets.map(t => ({ row: t.row, member: t.member })) });
      }
      setChanges(loaded);
      clearSavedCue();
      const edits = result.manifest.extra && result.manifest.extra.motion_edits;
      if (edits && Object.keys(edits).length) localStorage.setItem(`bag2ce-move-viewer-edits:${state.editsSha}`, JSON.stringify(edits));
      $('modName').value = result.manifest.name;
      touchNames();
      renderChanges();
      const base = result.manifest.base && result.manifest.base.sha256;
      const warn = base && base !== state.sha ? ' It was made for a different BUST2.BIN: every change was re-checked against this one; check the plan before downloading.' : '';
      status(`Loaded ${file.name}: ${loaded.length} change(s)${edits && Object.keys(edits).length ? ' and move changes for the 3D viewer' : ''}.${warn}`, warn ? 'warn' : 'ok');
    } catch (e) { status(`Could not load ${file.name}: ${e.message}`, 'error'); }
  }

  /* ------------------------------------------------------------------ sent from other tools (build-queue.js) */
  function timHeader(b) {
    // Cheap TIM header read: { bpp, x, y, w (pixels), h } without decoding pixels.
    if (!b || b.length < 20) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (v.getUint32(0, true) !== 16) return null;
    const flags = v.getUint32(4, true), mode = flags & 3;
    if (![0, 1, 2].includes(mode)) return null;
    let o = 8;
    if (flags & 8) { const len = v.getUint32(o, true); if (len < 12 || o + len > b.length) return null; o += len; }
    if (o + 12 > b.length) return null;
    const wWords = v.getUint16(o + 8, true);
    return { bpp: [4, 8, 16][mode], x: v.getUint16(o + 4, true), y: v.getUint16(o + 6, true), w: wWords * [4, 2, 1][mode], h: v.getUint16(o + 10, true) };
  }
  function textureSlots(timBytes) {
    const want = timHeader(timBytes);
    if (!want) throw new Error('This is not a TIM texture.');
    const out = [], hidden = hiddenRows();
    const same = h => h && h.bpp === want.bpp && h.x === want.x && h.y === want.y && h.w === want.w && h.h === want.h;
    for (const r of state.toc.rows) {
      if (hidden.has(r.index)) continue;
      const b = row(r.index);
      if (same(timHeader(b))) { out.push({ row: r.index, member: null }); continue; }
      if (!isDfs(b)) continue;
      BAG2ArchiveEdit.parseDfs(b).children.forEach((m, k) => { if (same(timHeader(m))) out.push({ row: r.index, member: k }); });
    }
    return { want, slots: out };
  }
  /* Move Studio offsets are relative to loaded code, after the 12-byte DBI_ header on disc. */
  const matches = (m, offset, bytes) => offset >= 0 && offset + bytes.length <= m.length &&
    bytes.every((byte, i) => m[offset + i] === byte);
  const viewOf = m => new DataView(m.buffer, m.byteOffset, m.byteLength);
  function decodeSequence(hex) {
    if (typeof hex !== 'string' || !/^(?:[0-9a-f]{4})+0000$/i.test(hex)) return null;
    const words = hex.match(/.{4}/g);
    if (words.slice(0, -1).includes('0000')) return null;
    return Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
  }
  function locateSequence(p, m, expected) {
    const header = String.fromCharCode(...m.subarray(0, 4)) === 'DBI_' ? 12 : 0;
    const pointerOffset = p.pointer_offset + header;
    if (!Number.isInteger(pointerOffset) || pointerOffset < header || pointerOffset % 2 || pointerOffset + 4 > m.length) return null;
    const view = viewOf(m);
    const pointer = view.getUint32(pointerOffset, true);
    const pointerHex = pointer.toString(16).padStart(8, '0').match(/../g).reverse().join('');
    const base = p.overlay_base ? parseInt(p.overlay_base, 16) : null;
    const moved = pointerHex !== p.expected_pointer_hex;
    if (!pointer || (base === null && moved)) return null;
    const offset = base === null ? p.offset + header : pointer - base + header;
    if (!Number.isInteger(offset) || offset < header || offset % 2 || !matches(m, offset, expected)) return null;

    // Count live pointers even when the catalog address matches: its sharing list may be incomplete.
    let users = 0;
    for (let i = header; i + 4 <= m.length; i += 2) if (view.getUint32(i, true) === pointer) users++;
    return { header, pointerOffset, offset, base, users, moved: moved || offset !== p.offset + header };
  }
  function findSequence(m, at, bytes, writes) {
    if (at.base === null) return null;
    const view = viewOf(m);
    for (let offset = at.header; offset + bytes.length <= m.length; offset += 2) {
      // The payload start is the only known region boundary without a preceding terminator.
      const start = offset === at.header ? offset : offset - 2;
      if (start !== offset && view.getUint16(start, true) !== 0) continue;
      if (!matches(m, offset, bytes)) continue;
      // Neither the sequence nor its preceding terminator can be changed by this queue item.
      if (writes.some(([from, to]) => start < to && from < offset + bytes.length)) continue;
      const pointer = at.base + offset - at.header;
      if (pointer > 0 && pointer <= 0xffffffff) return pointer;
    }
    return null;
  }
  function checkCommands(data, getMembers) {
    const blocked = (data.problems || []).map(p => `Not valid in the Move Studio: ${p}`);
    const byMember = new Map(), applied = [], members = [];
    for (const p of data.patches) {
      const key = `${p.row}:${p.member}`;
      if (!byMember.has(key)) byMember.set(key, { row: p.row, member: p.member, original: getMembers(p.row)?.[p.member], edits: [] });
      const group = byMember.get(key), m = group.original;
      const expected = decodeSequence(p.expected_hex), bytes = decodeSequence(p.new_hex);
      const at = m && expected && locateSequence(p, m, expected);
      if (!m) blocked.push(`${p.label}: row ${p.row} member ${p.member} is missing`);
      else if (!expected || !bytes) blocked.push(`${p.label}: the queue item must contain complete, zero-terminated input sequences`);
      else if (!at) blocked.push(`${p.label}: the command's pointer does not lead to the input bytes the Move Studio expects (regenerate the Move Studio from this BUST2.BIN)`);
      else {
        const shared = Math.max(at.users - 1, p.shared_with?.length ?? 0);
        const longer = bytes.length > expected.length;
        group.edits.push({ label: p.label, at, bytes, shared, longer });
      }
    }
    for (const { row, member, original, edits } of byMember.values()) {
      if (!edits.length) continue;
      const writes = edits.map(({ at, bytes, shared, longer }) => shared || longer
        ? [at.pointerOffset, at.pointerOffset + 4] : [at.offset, at.offset + bytes.length]);
      const output = new Uint8Array(original), labels = [];
      const view = viewOf(output);
      for (const { label, at, bytes, shared, longer } of edits) {
        if (shared || longer) {
          const pointer = findSequence(original, at, bytes, writes);
          if (pointer === null) {
            const reason = shared ? `the original sequence is shared with ${shared} other command(s)` : 'the new sequence is longer than the original';
            blocked.push(`${label}: ${reason}. No complete identical sequence is available in this member. This edit needs free space allocated by the CE build.`);
            continue;
          }
          view.setUint32(at.pointerOffset, pointer, true);
          applied.push({ label, strategy: 'repointed', moved: at.moved });
        } else {
          output.set(bytes, at.offset);
          applied.push({ label, strategy: 'in place', moved: at.moved });
        }
        labels.push(label);
      }
      if (labels.length) members.push({ row, member, bytes: output, labels });
    }
    return { members, blocked, applied };
  }
  function showSongProblems(box, problems) {
    box.innerHTML = `<ul class="blocked">${problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
    statusErrors('Could not add this song:', problems);
  }
  const songNeedsDiscText = audio => {
    if (isCeDisc()) return CE_DISC_NEEDED_MSG;
    return audio && usaExe()
      ? 'New audio is checked against the disc itself, and this page does not have the disc file. Choose the same game disc (.bin) again.'
      : 'Open a North American or Community Edition game disc (.bin) to add this song.';
  };
  function chooseDiscForQueue(readyMsg) {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.bin';
    input.addEventListener('change', () => { const f = input.files && input.files[0]; if (f) onRepickDisc(f, false, readyMsg); });
    input.click();
  }
  function chooseDiscForSong() { chooseDiscForQueue(); }
  // All queued audio shares the free space of the disc. list: [{ song: track, sectors }]. '' when it fits.
  async function songRoomProblem(image, exe, songs, list) {
    let allFit = true;
    for (const { song, sectors } of list) {
      const entry = songs.find(s => s.song === song);
      const own = entry && Number.isInteger(entry.slotSectors) ? entry.slotSectors : await SongDisc.capacity(image, song, { exe });
      if (sectors > own) { allFit = false; break; }
    }
    if (allFit) return '';
    const room = await SongDisc.checkRoom(image, list, { exe });
    return room.ok ? '' : SongDisc.roomMessage(room.overSectors);
  }
  const queuedSongAudio = () => state.changes.filter(c => c.type === 'discSong' && c.xa)
    .map(c => ({ song: c.song, sectors: c.xa.byteLength / XA_SECTOR_BYTES }));
  async function addQueuedSong(item, probBox, done) {
    probBox.innerHTML = '';
    if (isJpDisc()) { status(usaOnlyMsg(), 'error'); return; }
    if (!window.SongDisc || !window.DiscImage) { status('The song disc writer did not load.', 'error'); return; }
    const d = item.data || {};
    const songNum = d.song;
    const hasXa = item.bytes instanceof Uint8Array && item.bytes.byteLength > 0;
    const hasChart = d.chart !== undefined && d.chart !== null;
    const hasSeconds = d.seconds !== undefined && d.seconds !== null;
    if (!Number.isInteger(songNum) || songNum < 0 || songNum > LAST_CE_TRACK) {
      showSongProblems(probBox, ['This song number is not valid for this game disc.']);
      return;
    }
    if (songNum > LAST_STAGE_SONG && !isCeDisc()) {
      showSongProblems(probBox, [`${discSongLabel(songNum)} is only on a Community Edition disc.`]);
      return;
    }
    if (!hasXa && !hasChart && !hasSeconds) {
      showSongProblems(probBox, ['This item has no audio, chart, or stop time to add.']);
      return;
    }
    if (hasXa && item.bytes.byteLength % XA_SECTOR_BYTES !== 0) {
      showSongProblems(probBox, ['Audio data is not a whole number of XA sectors (2,336 bytes each).']);
      return;
    }
    const opened = state.opened;
    const disc = state.disc;
    const bytes = state.bytes;
    const stored = state.stored;
    const ce = isCeDisc();
    const prev = state.changes.find(c => c.type === 'discSong' && c.song === songNum) || null;
    // On USA only audio needs the disc file; on CE we also need the disc to read room and song tables.
    const needsDisc = ce || hasXa || !!(prev && prev.xa) || !usaExe();
    if (needsDisc && !disc) { status(songNeedsDiscText(hasXa || !!(prev && prev.xa)), 'error'); return; }
    let image = null;
    let exe = ce ? ceExe() : usaExe();
    let exeIsCe = ce;
    let songs;
    try {
      if (needsDisc) image = await DiscImage.open(disc);
      if (state.opened !== opened) return;
      if (!exe && image) {
        if (!Array.isArray(image.files) || !image.files.some(f => String(f.path || '').toUpperCase() === 'SLUS_011.59')) {
          status(usaOnlyMsg(), 'error');
          return;
        }
        exe = await image.readFile('SLUS_011.59');
        if (state.opened !== opened) return;
      }
      if (exe && typeof SongDisc.isCeExe === 'function') exeIsCe = SongDisc.isCeExe(exe);
      if (Array.isArray(state.discSongs) && state.discSongs.length > 0) {
        songs = state.discSongs;
      } else if (exeIsCe) {
        if (!image) { status(CE_DISC_NEEDED_MSG, 'error'); return; }
        if (!stored || !window.CeArchiveSave || typeof CeArchiveSave.chartRows !== 'function' || typeof SongDisc.readCeSongs !== 'function') {
          status('The Community Edition song reader did not load. Reload the page and try again.', 'error');
          return;
        }
        const chartRows = CeArchiveSave.chartRows({ archive: stored.stored, exe });
        songs = await SongDisc.readCeSongs({
          exe,
          readRow: r => BAG2ArchiveEdit.rowBytes(bytes, r),
          chartRows,
          image,
          allTracks: true
        });
      } else {
        songs = SongDisc.readSongs({ exe, readRow: r => BAG2ArchiveEdit.rowBytes(bytes, r) });
      }
    } catch (e) {
      if (state.opened !== opened) return;
      if (ce && e && e.code === 'CE_LAYOUT' && window.DiscSave && typeof DiscSave.ceErrorText === 'function') {
        status(DiscSave.ceErrorText(e), 'error');
      } else if (ce && e && e.message) {
        status(e.message, 'error');
      } else {
        status(usaOnlyMsg(), 'error');
      }
      return;
    }
    const merged = {
      song: songNum,
      title: (typeof d.title === 'string' && d.title) || (prev && prev.title) || '',
      chart: hasChart ? d.chart : (prev ? prev.chart : undefined),
      seconds: hasSeconds ? d.seconds : (prev ? prev.seconds : undefined),
      xa: hasXa ? item.bytes : (prev ? prev.xa : undefined),
    };
    let audioSectors;
    let cap;
    if (merged.xa) {
      if (merged.xa.byteLength % XA_SECTOR_BYTES !== 0) {
        showSongProblems(probBox, ['Audio data is not a whole number of XA sectors (2,336 bytes each).']);
        return;
      }
      audioSectors = merged.xa.byteLength / XA_SECTOR_BYTES;
      try {
        cap = exeIsCe
          ? await SongDisc.capacity(image, songNum, { exe })
          : await SongDisc.capacity(image, songNum);
        if (audioSectors > cap) {
          const entry = songs.find(s => s.song === songNum);
          if (entry && !Number.isInteger(entry.maxSectors)) await SongDisc.addRoom(songs, { image, exe });
          if (entry) cap = Math.max(cap, entry.maxSectors);
        }
      } catch (e) {
        if (state.opened !== opened) return;
        showSongProblems(probBox, [e.message || 'Could not read the space available for this song on the disc.']);
        return;
      }
      if (state.opened !== opened) return;
    }
    // Parts this change leaves alone stay as they are on the disc, so the new parts must fit those too.
    const onDisc = songs.find(s => s.song === songNum) || {};
    const plan = SongDisc.planSong({
      songs,
      song: songNum,
      chart: merged.chart !== undefined ? merged.chart : onDisc.chart,
      seconds: merged.seconds !== undefined ? merged.seconds : onDisc.seconds,
      audioSectors,
      capacity: cap,
    });
    if (!plan.problems.length && merged.xa) {
      try {
        const others = queuedSongAudio().filter(a => a.song !== songNum);
        const problem = await songRoomProblem(image, exe, songs, [...others, { song: songNum, sectors: audioSectors }]);
        if (problem) plan.problems.push(problem);
      } catch (e) {
        plan.problems.push(e.message || 'Could not read the space available for this song on the disc.');
      }
      if (state.opened !== opened) return;
    }
    if (plan.problems.length) {
      showSongProblems(probBox, plan.problems);
      return;
    }
    const songEntry = songs.find(s => s.song === songNum) || { rows: [] };
    const stageName = stageNameForSong(songEntry);
    const displayTitle = merged.title || stageName;
    const changeLabel = discSongLabel(songNum, displayTitle);
    const what = [];
    if (merged.xa) what.push('audio');
    if (merged.chart !== undefined) what.push('chart');
    if (merged.seconds !== undefined) what.push(`stop time ${merged.seconds} s`);
    const fileLabel = [...new Set([...(prev ? prev.file.split(' + ') : []), item.tool].filter(Boolean))].join(' + ');
    const sha = merged.xa ? await sha256(merged.xa) : '';
    if (state.opened !== opened) return;
    const next = {
      id: nextId++,
      label: changeLabel,
      type: 'discSong',
      song: songNum,
      title: merged.title,
      chart: merged.chart,
      seconds: merged.seconds,
      xa: merged.xa,
      bytes: merged.xa || new Uint8Array(0),
      file: fileLabel,
      sha,
      partsLabel: what.join(', '),
      warnings: plan.warnings.slice(),
    };
    setChanges([...state.changes.filter(c => !(c.type === 'discSong' && c.song === songNum)), next]);
    clearSavedCue();
    const warnMsg = plan.warnings.length ? ` Note: ${plan.warnings.join(' ')}` : '';
    await done(`Added ${changeLabel} (${next.partsLabel}).${warnMsg}`, plan.warnings.length ? 'warn' : 'ok');
  }
  const cleanAddedSongName = s => String(s || '').replace(/[^\x20-\x7e]/g, '').slice(0, 15);
  async function addNewSong(item, name, probBox, done) {
    probBox.innerHTML = '';
    if (!canAddCostumes() || !state.addedPatch || !state.addedPatch.songs || !Array.isArray(state.addedPatch.songs.tracks)) {
      showSongProblems(probBox, [ADDED_SONG_ONLY_MSG]);
      return;
    }
    if (!window.AddedContent || !window.SongChart || !window.SongDisc || !window.DiscImage) {
      showSongProblems(probBox, ['The added song tool did not load. Reload the page and try again.']);
      return;
    }
    const d = item.data || {};
    const hasXa = item.bytes instanceof Uint8Array && item.bytes.byteLength > 0;
    const hasChart = d.chart !== undefined && d.chart !== null && typeof d.chart === 'object' && !Array.isArray(d.chart);
    const hasSeconds = typeof d.seconds === 'number' && Number.isFinite(d.seconds);
    if (!hasXa || !hasChart || !hasSeconds) {
      showSongProblems(probBox, ['Send the song from Song Audio with its audio and chart to add it as a new song.']);
      return;
    }
    if (item.bytes.byteLength % XA_SECTOR_BYTES !== 0) {
      showSongProblems(probBox, ['Audio data is not a whole number of XA sectors (2,336 bytes each).']);
      return;
    }
    const seconds = Math.floor(d.seconds);
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const patch = state.addedPatch;
    const tracks = patch.songs.tracks;
    const existingSongs = state.changes.filter(c => c.type === 'addedSong');
    if (cleanName && existingSongs.some(c => c.name.toLowerCase() === cleanName.toLowerCase())) {
      showSongProblems(probBox, [`There is already a new song named "${cleanName}". Choose another name.`]);
      return;
    }
    if (existingSongs.length >= tracks.length) {
      showSongProblems(probBox, [`An original disc has room for ${tracks.length} added songs.`]);
      return;
    }
    const maxEntries = addedEntryLimit(patch);
    if (maxEntries !== null && addedEntryCount() >= maxEntries) {
      showSongProblems(probBox, [addedEntriesFullMsg(maxEntries)]);
      return;
    }
    const opened = state.opened;
    const disc = state.disc;
    if (!disc) {
      showSongProblems(probBox, [songNeedsDiscText(true)]);
      return;
    }
    const xa = item.bytes;
    let image;
    const rooms = [];
    try {
      image = await DiscImage.open(disc);
      if (state.opened !== opened) return;
      for (const track of tracks) {
        const cap = await SongDisc.capacity(image, track);
        if (state.opened !== opened) return;
        rooms.push({ track, sectors: cap });
      }
    } catch (e) {
      if (state.opened !== opened) return;
      showSongProblems(probBox, [(e && e.message) || 'Could not read the space available for added songs on the disc.']);
      return;
    }
    rooms.sort((a, b) => b.sectors - a.sectors || a.track - b.track);
    const candidate = { name: cleanName, seconds, chart: d.chart, xa };
    const allSongs = [...existingSongs, candidate].map((song, index) => ({
      song,
      index,
      sectors: song.xa.byteLength / XA_SECTOR_BYTES
    })).sort((a, b) => b.sectors - a.sectors || a.index - b.index);
    const assignedTrack = rooms[allSongs.findIndex(s => s.song === candidate)].track;
    try {
      const roomList = allSongs.map(({ sectors }, k) => ({ song: rooms[k].track, sectors }));
      const slots = rooms.map(r => ({ song: r.track, slotSectors: r.sectors }));
      const exe = usaExe() || await image.readFile('SLUS_011.59');
      const problem = await songRoomProblem(image, exe, slots, [...queuedSongAudio(), ...roomList]);
      if (state.opened !== opened) return;
      if (problem) {
        showSongProblems(probBox, [problem]);
        return;
      }
      const encodedChart = SongChart.encodeChart(d.chart);
      AddedContent.makeSong({ patch, track: assignedTrack, name: cleanName, seconds, chart: encodedChart });
    } catch (e) {
      showSongProblems(probBox, [(e && e.message) || 'Could not check this song.']);
      return;
    }
    const sha = await sha256(xa);
    if (state.opened !== opened) return;
    const partsLabel = `audio, chart, ${seconds} s`;
    const next = {
      id: nextId++,
      type: 'addedSong',
      label: cleanName,
      name: cleanName,
      seconds,
      chart: d.chart,
      xa,
      bytes: xa,
      file: item.tool || 'Song Audio',
      sha,
      partsLabel
    };
    setChanges([...state.changes, next]);
    clearSavedCue();
    await done(`Added the new song ${cleanName}.`);
  }
  function stageChangeKind(member) {
    return member === 0 ? 'event times' : 'camera shots';
  }
  function stageWhatText(changes) {
    if (!Array.isArray(changes) || !changes.length) return 'stage data';
    const parts = [];
    for (const ch of changes) {
      if (!ch || typeof ch !== 'object' || !Number.isInteger(ch.member) || ch.member < 0) continue;
      const name = stageChangeKind(ch.member);
      if (!parts.includes(name)) parts.push(name);
    }
    if (!parts.length) return 'stage data';
    return parts.length === 2 ? `${parts[0]} and ${parts[1]}` : parts[0];
  }
  function sameStageTarget(c, file, rows, member) {
    if (!c || c.file !== file || !Array.isArray(c.ops) || c.ops.length !== rows.length) return false;
    if (!c.ops.every(o => o.member === member)) return false;
    const a = c.ops.map(o => o.row).sort((x, y) => x - y);
    const b = rows.slice().sort((x, y) => x - y);
    return a.every((r, i) => r === b[i]);
  }
  function validateQueuedStage(item) {
    if (!state.bytes || !state.toc || !Array.isArray(state.toc.rows)) {
      return { error: 'Open a BUST2.BIN archive first.' };
    }
    const d = item.data;
    if (!d || typeof d !== 'object') {
      return { error: 'This stage item is missing its stage data.' };
    }
    if (!Array.isArray(d.rows) || d.rows.length < 1 || d.rows.length > 8) {
      return { error: 'This stage item must list between 1 and 8 archive rows.' };
    }
    const seenRows = new Set();
    for (const r of d.rows) {
      if (!Number.isInteger(r)) return { error: 'Stage rows must be whole numbers.' };
      if (r < 0 || r >= state.toc.rows.length) return { error: `Row ${r} is outside this BUST2.BIN.` };
      if (seenRows.has(r)) return { error: `Row ${r} is listed more than once in this stage item.` };
      seenRows.add(r);
    }
    if (!Array.isArray(d.changes) || d.changes.length < 1 || d.changes.length > 4) {
      return { error: 'This stage item must include between 1 and 4 member changes.' };
    }
    const seenMembers = new Set();
    for (const ch of d.changes) {
      if (!ch || typeof ch !== 'object') return { error: 'One of the stage member changes is malformed.' };
      if (!Number.isInteger(ch.member) || ch.member < 0) return { error: 'Each stage change must name a valid member number.' };
      if (seenMembers.has(ch.member)) return { error: `Member ${ch.member} is listed more than once in this stage item.` };
      seenMembers.add(ch.member);
      if (!isUint8Array(ch.bytes) || ch.bytes.byteLength === 0) return { error: `Member ${ch.member} has no valid byte data.` };
    }
    const rowMembers = new Map();
    for (const r of d.rows) {
      let ms = null;
      try { ms = members(r); } catch (e) { ms = null; }
      if (!ms || !ms.length || typeOf(ms[0]).type !== 'code') {
        return { error: `Row ${r} is not a stage package in this BUST2.BIN.` };
      }
      rowMembers.set(r, ms);
    }
    const stageName = typeof d.stage === 'string' && d.stage.trim() ? d.stage.trim() : 'Stage';
    const file = typeof item.tool === 'string' && item.tool ? item.tool : 'Stage Editor';
    const validated = [];
    for (const ch of d.changes) {
      const bytes = ch.bytes.slice();
      let type = null;
      for (const r of d.rows) {
        const ms = rowMembers.get(r);
        if (ch.member >= ms.length) return { error: `Row ${r} does not have member ${ch.member} in this BUST2.BIN.` };
        const cur = ms[ch.member];
        if (bytes.length !== cur.length) {
          return { error: `Row ${r} member ${ch.member} is ${fmt(cur.length)} bytes, not ${fmt(bytes.length)} bytes.` };
        }
        const curType = typeOf(cur).type;
        if (ch.member === 0 && (curType !== 'code' || typeOf(bytes).type !== 'code')) {
          return { error: 'Stage event times (member 0) must replace a code overlay with a code overlay.' };
        }
        if (type === null) type = curType;
      }
      validated.push({
        member: ch.member,
        label: `${stageName} stage: ${stageChangeKind(ch.member)}`,
        type,
        bytes
      });
    }
    return { d, rows: d.rows.slice(), stageName, file, validated };
  }
  function newStageStartName(stageName) {
    const base = cleanAddedSongName(stageName).trim() || 'Stage';
    const used = new Set(state.changes.filter(c => c.type === 'addedStage').map(c => c.name.toLowerCase()));
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const head = base.slice(0, Math.max(0, 15 - suffix.length)).trimEnd();
      const candidate = head + suffix;
      if (!used.has(candidate.toLowerCase())) return candidate;
    }
  }
  async function addNewStage(item, name, done) {
    if (!canAddCostumes()) {
      status(ADDED_STAGE_ONLY_MSG, 'error');
      return;
    }
    if (!window.AddedContent) {
      status('The added stage tool did not load. Reload the page and try again.', 'error');
      return;
    }
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      status('Enter a name for the new stage version.', 'error');
      return;
    }
    if (!validAddedName(cleanName)) {
      status('Use 1 to 15 plain keyboard characters for the name.', 'error');
      return;
    }
    if (state.changes.some(c => c.type === 'addedStage' && c.name.toLowerCase() === cleanName.toLowerCase())) {
      status(`There is already a new stage version named "${cleanName}". Choose another name.`, 'error');
      return;
    }
    const patch = state.addedPatch;
    const maxEntries = addedEntryLimit(patch);
    if (maxEntries !== null && addedEntryCount() >= maxEntries) {
      status(addedEntriesFullMsg(maxEntries), 'error');
      return;
    }
    const checked = validateQueuedStage(item);
    if (checked.error) {
      status(checked.error, 'error');
      return;
    }
    const stageSpec = addedStageSpecForRow(checked.rows[0], patch);
    if (!stageSpec) {
      status('This stage cannot be added as a new stage version on this disc.', 'error');
      return;
    }
    const stageMembers = checked.validated.map(v => ({ member: v.member, bytes: v.bytes }));
    const opened = state.opened;
    const readRow = async r => row(r);
    try {
      const assembled = assembleStageRow(row(stageSpec.rows[0]), stageMembers);
      await AddedContent.makeStage({
        patch,
        stage: stageSpec.stage,
        name: cleanName,
        row: assembled,
        readRow
      });
    } catch (e) {
      if (state.opened !== opened) return;
      status((e && e.message) || 'Could not check this stage version.', 'error');
      return;
    }
    if (state.opened !== opened) return;
    const totalLen = stageMembers.reduce((a, m) => a + m.bytes.length, 0);
    const packed = new Uint8Array(totalLen);
    let off = 0;
    for (const m of stageMembers) { packed.set(m.bytes, off); off += m.bytes.length; }
    const sha = await sha256(packed);
    // A second quick click passed the name check above before the first one was stored.
    if (state.opened !== opened || state.changes.some(c => c.type === 'addedStage' && c.name.toLowerCase() === cleanName.toLowerCase())) return;
    const entry = {
      id: nextId++,
      type: 'addedStage',
      label: `${checked.stageName} stage`,
      stage: stageSpec.stage,
      name: cleanName,
      file: checked.file,
      sha,
      bytes: new Uint8Array(0),
      size: packed.length,
      members: stageMembers.map(m => ({ member: m.member, bytes: m.bytes.slice() }))
    };
    setChanges([...state.changes, entry]);
    clearSavedCue();
    await done(`Added the new stage version ${cleanName}.`);
  }
  async function addQueuedStage(item, done) {
    const checked = validateQueuedStage(item);
    if (checked.error) {
      status(checked.error, 'error');
      return;
    }
    const { d, rows, stageName, file, validated } = checked;
    const opened = state.opened;
    const shas = await Promise.all(validated.map(v => sha256(v.bytes)));
    if (state.opened !== opened) return;
    const entries = validated.map((v, i) => ({
      id: nextId++,
      label: v.label,
      type: v.type,
      file,
      sha: shas[i],
      bytes: v.bytes,
      ops: rows.map(r => ({ row: r, member: v.member }))
    }));
    const replaced = [];
    const added = [];
    // The item holds everything that differs in this stage now, so an earlier part that it no longer has was undone.
    const sent = new Set(validated.map(v => v.member));
    const undone = state.changes.filter(c => c.file === file && Array.isArray(c.ops) && c.ops.length &&
      !sent.has(c.ops[0].member) && sameStageTarget(c, file, rows, c.ops[0].member));
    let nextChanges = state.changes.filter(c => !undone.includes(c));
    for (const entry of entries) {
      const m = entry.ops[0].member;
      if (nextChanges.some(c => sameStageTarget(c, file, rows, m))) {
        replaced.push(entry.label);
        let put = false;
        nextChanges = nextChanges.flatMap(c => {
          if (!sameStageTarget(c, file, rows, m)) return [c];
          if (put) return [];
          put = true;
          return [entry];
        });
      } else {
        added.push(entry.label);
        nextChanges.push(entry);
      }
    }
    setChanges(nextChanges);
    clearSavedCue();
    const copies = rows.length > 1 ? ` in all ${rows.length} copies of this stage` : '';
    const msg = replaced.length && !added.length
      ? `Replaced the earlier ${stageName} stage: ${stageWhatText(d.changes)}${copies}.`
      : replaced.length
        ? `Replaced the earlier ${replaced.join(', ')} and added ${added.join(', ')}.`
        : `Added ${stageName} stage: ${stageWhatText(d.changes)}${copies}.`;
    const gone = undone.map(c => stageChangeKind(c.ops[0].member)).join(' and ');
    await done(gone ? `${msg} Took out the earlier ${gone}, which this version does not change.` : msg);
  }
  // Two recordings of a song can share one stored title: list and count that title once.
  function oncePerTitle(titles) {
    const seen = new Set();
    return titles.filter(t => {
      if (!t || !t.titleGroup) return true;
      if (seen.has(t.titleGroup)) return false;
      seen.add(t.titleGroup);
      return true;
    });
  }
  function identityCountsText(picCount, titleCount, variantCount = 0) {
    const parts = [];
    if (picCount) parts.push(`${picCount} picture${picCount === 1 ? '' : 's'}`);
    if (titleCount) parts.push(`${titleCount} song title${titleCount === 1 ? '' : 's'}`);
    if (variantCount) parts.push(`${variantCount} new costume${variantCount === 1 ? '' : 's'}`);
    return parts.join(', ') || 'nothing';
  }
  function identityKindsPhrase(hasPicOrTitle, hasVariants) {
    if (!hasVariants) return 'names and pictures';
    return hasPicOrTitle ? 'names, pictures and new costumes' : 'new costumes';
  }
  function identityOnlyMsg(hasPicOrTitle, hasVariants) {
    if (!hasVariants) return CE_IDENTITY_ONLY_MSG;
    return hasPicOrTitle
      ? 'Names, pictures and new costumes can only be changed on a Community Edition disc.'
      : 'New costumes can only be added on a Community Edition disc.';
  }
  function identityVersionMsg(hasPicOrTitle, hasVariants, itemSha) {
    if (!hasVariants && (isOriginalDisc() || itemSha === ORIGINAL_ARCHIVE_SHA)) return OTHER_DISC_PICTURES_MSG;
    if (!hasVariants) return CE_IDENTITY_VERSION_MSG;
    return hasPicOrTitle
      ? 'These pictures and costumes were made for another Community Edition version.'
      : 'These costumes were made for another Community Edition version.';
  }
  function identityDiscAgainMsg(hasPicOrTitle, hasVariants) {
    if (isOriginalDisc()) return ORIGINAL_DISC_AGAIN_MSG;
    if (!hasVariants) return CE_IDENTITY_DISC_AGAIN_MSG;
    const what = hasPicOrTitle ? 'Names, pictures and new costumes' : 'New costumes';
    return `${what} are written into the disc file itself, and a page cannot keep that file from another page. Choose your Community Edition disc (.bin) again to add them.`;
  }
  function identityChangeSummary() {
    const idChanges = state.changes.filter(c => c.type === 'identity');
    const picCount = idChanges.filter(c => c.picture).length;
    const titleCount = oncePerTitle(idChanges.filter(c => c.title).map(c => c.title)).length;
    const variantCount = idChanges.filter(c => c.variant).length;
    return {
      count: idChanges.length,
      picCount,
      titleCount,
      variantCount,
      hasPicOrTitle: picCount > 0 || titleCount > 0,
      hasVariants: variantCount > 0
    };
  }
  function variantSlotSupport(map) {
    if (window.CeVariantSlots && typeof CeVariantSlots.support === 'function') {
      const sup = CeVariantSlots.support(map);
      return sup && sup.total > 0 ? sup : null;
    }
    if (map && typeof map === 'object' && map.variants && typeof map.variants === 'object' &&
        map.variants.slot_data && typeof map.variants.slot_data === 'object' &&
        Array.isArray(map.variants.custom_slots) && map.variants.custom_slots.length > 0) {
      return { total: map.variants.custom_slots.length };
    }
    return null;
  }
  function copyVariantFiles(rawFiles) {
    if (rawFiles === undefined || rawFiles === null) return { ok: true, files: null };
    if (typeof rawFiles !== 'object' || Array.isArray(rawFiles)) return { ok: false, files: null };
    for (const k of Object.keys(rawFiles)) {
      if (!VARIANT_FILE_KEYS.includes(k)) return { ok: false, files: null };
    }
    const out = {};
    for (const k of VARIANT_FILE_KEYS) {
      const v = rawFiles[k];
      if (v === undefined || v === null) continue;
      if (!isUint8Array(v) || v.byteLength === 0) return { ok: false, files: null };
      out[k] = new Uint8Array(v);
    }
    return { ok: true, files: Object.keys(out).length ? out : null };
  }
  function identityTitleLabel(t) {
    const name = t && typeof t.name === 'string' ? t.name.trim() : '';
    const text = t && typeof t.text === 'string' ? t.text.trim() : '';
    if (name && text) return `Song title (${name}): ${text}`;
    if (text) return `Song title: ${text}`;
    if (name) return `Song title (${name})`;
    return Number.isInteger(t && t.track) ? `Song title ${t.track}` : 'Song title';
  }
  function identityPicLabel(p) {
    if (p && typeof p.label === 'string' && p.label.trim()) return p.label.trim();
    if (p && typeof p.id === 'string' && p.id.trim()) return p.id.trim();
    return 'Picture';
  }
  function identityVariantLabel(v) {
    if (v && typeof v.label === 'string' && v.label.trim()) return v.label.trim();
    if (v && typeof v.baseLabel === 'string' && v.baseLabel.trim()) return `New costume (from ${v.baseLabel.trim()})`;
    return 'New costume';
  }
  async function hashVariantEntry(v) {
    const chunks = [];
    let total = 0;
    const addBytes = b => { chunks.push(b); total += b.byteLength; };
    const pal = v.portrait.palette;
    addBytes(new Uint8Array(pal.buffer, pal.byteOffset, pal.byteLength));
    addBytes(v.portrait.indices);
    addBytes(v.name.indices);
    if (v.files) {
      for (const k of VARIANT_FILE_KEYS) if (v.files[k]) addBytes(v.files[k]);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return sha256(buf);
  }
  async function hashIdentityEntry(indices, palettes) {
    const chunks = [];
    let total = 0;
    if (indices) { chunks.push(indices); total += indices.byteLength; }
    if (Array.isArray(palettes)) {
      for (const pal of palettes) {
        if (!pal) continue;
        const b = new Uint8Array(pal.buffer, pal.byteOffset, pal.byteLength);
        chunks.push(b);
        total += b.byteLength;
      }
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return sha256(buf);
  }
  async function loadIdentityMapForOpenDisc(opened) {
    if (!window.CeIdentitySource || typeof CeIdentitySource.loadMap !== 'function') {
      return { map: null, reason: 'The picture list loader did not load. Reload the page and try again.' };
    }
    const stored = state.stored;
    if (!stored || !stored.storedSha) return { map: null, reason: CE_IDENTITY_ONLY_MSG };
    let exe = state.exe && state.exe.bytes ? state.exe.bytes : null;
    if (!exe) {
      if (!state.disc || !window.DiscImage) return { map: null, reason: isOriginalDisc() ? ORIGINAL_DISC_AGAIN_MSG : CE_IDENTITY_DISC_AGAIN_MSG };
      const image = await DiscImage.open(state.disc);
      if (state.opened !== opened) return { cancelled: true };
      exe = await image.readFile('SLUS_011.59');
      if (state.opened !== opened) return { cancelled: true };
    }
    const loaded = await CeIdentitySource.loadMap({ archiveSha: stored.storedSha, archive: stored.stored, exe, sha256 });
    if (state.opened !== opened) return { cancelled: true };
    return loaded || { map: null, reason: 'This disc has no picture list.' };
  }
  async function addQueuedIdentity(item, done) {
    const d = item.data;
    const rawPicsPeek = d && typeof d === 'object' && Array.isArray(d.pictures) ? d.pictures : [];
    const rawTitlesPeek = d && typeof d === 'object' && Array.isArray(d.titles) ? d.titles : [];
    const rawVariantsPeek = d && typeof d === 'object' && Array.isArray(d.variants) ? d.variants : [];
    const hasPicOrTitle = rawPicsPeek.length > 0 || rawTitlesPeek.length > 0;
    const hasVariants = rawVariantsPeek.length > 0;
    if (!state.bytes || !identityDiscOk(hasVariants)) { status(identityOnlyMsg(hasPicOrTitle, hasVariants), 'error'); return; }
    if (!state.stored || !state.stored.storedSha) { status('Open your Community Edition disc (.bin) to add these changes.', 'error'); return; }
    if (!d || typeof d !== 'object' || Array.isArray(d)) { status('This item is missing its picture and title data.', 'error'); return; }
    const itemSha = normalizeSha(d.archiveSha);
    if (!itemSha || itemSha !== storedArchiveSha()) { status(identityVersionMsg(hasPicOrTitle, hasVariants, itemSha), 'error'); return; }
    if (!state.disc) { status(identityDiscAgainMsg(hasPicOrTitle, hasVariants), 'error'); return; }
    if (d.pictures !== undefined && !Array.isArray(d.pictures)) { status('The picture list in this item is damaged.', 'error'); return; }
    if (d.titles !== undefined && !Array.isArray(d.titles)) { status('The song title list in this item is damaged.', 'error'); return; }
    if (d.variants !== undefined && !Array.isArray(d.variants)) { status('The costume list in this item is damaged.', 'error'); return; }
    const rawPics = Array.isArray(d.pictures) ? d.pictures : [];
    const rawTitles = Array.isArray(d.titles) ? d.titles : [];
    const rawVariants = Array.isArray(d.variants) ? d.variants : [];
    if (!rawPics.length && !rawTitles.length && !rawVariants.length) { status('This item has no pictures or song titles to add.', 'error'); return; }
    const opened = state.opened;
    let loaded;
    try {
      loaded = await loadIdentityMapForOpenDisc(opened);
    } catch (e) {
      if (state.opened !== opened) return;
      status((e && e.message) || 'Could not load the picture list for this disc.', 'error');
      return;
    }
    if (loaded.cancelled || state.opened !== opened) return;
    if (!loaded.map) { status(loaded.reason || 'Could not load the picture list for this disc.', 'error'); return; }
    const map = loaded.map;
    const mapPics = new Map();
    for (const mp of (Array.isArray(map.pictures) ? map.pictures : [])) {
      if (mp && typeof mp.id === 'string') mapPics.set(mp.id, mp);
    }
    const tSpec = map.titles && typeof map.titles === 'object' ? map.titles : null;
    const rowHeight = tSpec && Number.isInteger(tSpec.row_height) && tSpec.row_height > 0 ? tSpec.row_height : 0;
    const slotTracks = tSpec && tSpec.slot && typeof tSpec.slot === 'object' && tSpec.slot.tracks && typeof tSpec.slot.tracks === 'object' ? tSpec.slot.tracks : null;
    const maxTitleW = (window.CeIdentity && CeIdentity.TITLE_MAX_WIDTH) || 252;
    const seenPicIds = new Set();
    const validPics = [];
    for (const p of rawPics) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) { status('One of the pictures in this item is damaged.', 'error'); return; }
      if (typeof p.id !== 'string' || !p.id.trim()) { status('One of the pictures is missing its name.', 'error'); return; }
      const pid = p.id.trim();
      if (seenPicIds.has(pid)) { status(`Picture "${pid}" is listed more than once in this item.`, 'error'); return; }
      seenPicIds.add(pid);
      const mp = mapPics.get(pid);
      if (!mp) { status(`Picture "${pid}" does not exist on this disc.`, 'error'); return; }
      const hasIndices = p.indices !== undefined && p.indices !== null;
      const hasPalettes = p.palettes !== undefined && p.palettes !== null;
      if (p.palette !== undefined && p.palette !== null && p.palette !== 'replace') {
        status(`Picture "${pid}" has an invalid colour setting.`, 'error');
        return;
      }
      let indices = null;
      if (hasIndices) {
        if (!isUint8Array(p.indices)) { status(`Picture "${pid}" has invalid pixel data.`, 'error'); return; }
        const wantLen = mp.width * mp.height;
        if (p.indices.length !== wantLen) {
          status(`Picture "${pid}" is the wrong size (${fmt(p.indices.length)} pixels, expected ${fmt(wantLen)}).`, 'error');
          return;
        }
        const maxIdx = (1 << mp.bpp) - 1;
        for (let i = 0; i < p.indices.length; i++) {
          if (p.indices[i] > maxIdx) { status(`Picture "${pid}" uses a colour number outside its ${mp.bpp}-bit range.`, 'error'); return; }
        }
        indices = new Uint8Array(p.indices);
      }
      let palettes = null;
      if (hasPalettes) {
        if (!Array.isArray(p.palettes) || !Array.isArray(mp.palettes) || p.palettes.length !== mp.palettes.length) {
          status(`Picture "${pid}" has the wrong number of colour palettes.`, 'error');
          return;
        }
        palettes = [];
        for (let pi = 0; pi < mp.palettes.length; pi++) {
          const pal = p.palettes[pi];
          if (pal === null || pal === undefined) { palettes.push(null); continue; }
          if (!isUint16Array(pal) || pal.length !== mp.palettes[pi].colours) {
            status(`Picture "${pid}" has a damaged colour palette.`, 'error');
            return;
          }
          palettes.push(new Uint16Array(pal));
        }
      }
      if (!indices && (!palettes || !palettes.some(Boolean))) {
        status(`Picture "${pid}" has no image or colour data.`, 'error');
        return;
      }
      const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : (typeof mp.label === 'string' && mp.label.trim() ? mp.label.trim() : pid);
      const alsoChanges = Array.isArray(p.alsoChanges)
        ? p.alsoChanges.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim())
        : [];
      const sharedWith = [];
      const swSeen = new Set();
      if (Array.isArray(mp.shared_with)) {
        for (const sid of mp.shared_with) if (typeof sid === 'string' && sid && sid !== pid && !swSeen.has(sid)) { swSeen.add(sid); sharedWith.push(sid); }
      }
      for (const other of mapPics.values()) {
        if (other && other.id !== pid && Array.isArray(other.shared_with) && other.shared_with.includes(pid) && !swSeen.has(other.id)) {
          swSeen.add(other.id);
          sharedWith.push(other.id);
        }
      }
      const picture = { id: pid, indices, palettes, label, alsoChanges };
      if (sharedWith.length) picture.sharedWith = sharedWith;
      if (p.palette === 'replace') picture.palette = 'replace';
      validPics.push({ label, picture, sharedSet: swSeen });
    }
    const sameTypedArr = (a, b) => {
      if (a === b) return true;
      if (!a || !b || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    };
    const samePicEdit = (a, b) => {
      if (!sameTypedArr(a.indices, b.indices)) return false;
      if (a.palettes === b.palettes) return true;
      if (!a.palettes || !b.palettes || a.palettes.length !== b.palettes.length) return false;
      for (let i = 0; i < a.palettes.length; i++) if (!sameTypedArr(a.palettes[i], b.palettes[i])) return false;
      return true;
    };
    for (let i = 0; i < validPics.length; i++) {
      for (let j = i + 1; j < validPics.length; j++) {
        const a = validPics[i], b = validPics[j];
        if ((a.sharedSet.has(b.picture.id) || b.sharedSet.has(a.picture.id)) && !samePicEdit(a.picture, b.picture)) {
          status(`"${a.label}" and "${b.label}" use the same picture in the game and cannot both be changed differently.`, 'error');
          return;
        }
      }
    }
    const seenTracks = new Set();
    const validTitles = [];
    for (const t of rawTitles) {
      if (!t || typeof t !== 'object' || Array.isArray(t)) { status('One of the song titles in this item is damaged.', 'error'); return; }
      if (!tSpec || !rowHeight) { status('This disc does not support song title changes.', 'error'); return; }
      if (!Number.isInteger(t.track) || t.track < 0) { status('Each song title must name a valid song track.', 'error'); return; }
      if (seenTracks.has(t.track)) { status(`Song track ${t.track} is listed more than once in this item.`, 'error'); return; }
      seenTracks.add(t.track);
      const tk = String(t.track);
      const inTracks = tSpec.tracks && Object.prototype.hasOwnProperty.call(tSpec.tracks, tk);
      const slotInfo = slotTracks && Object.prototype.hasOwnProperty.call(slotTracks, tk) ? slotTracks[tk] : null;
      if (!inTracks && !slotInfo) { status(`Song track ${t.track} does not exist on this disc.`, 'error'); return; }
      const limitW = slotInfo && Number.isInteger(slotInfo.stride) ? Math.min(maxTitleW, slotInfo.stride * 2) : maxTitleW;
      if (!Number.isInteger(t.width) || t.width <= 0 || t.width > limitW) {
        status(`Song title for track ${t.track} has an invalid width.`, 'error');
        return;
      }
      if (!isUint8Array(t.indices) || t.indices.length !== t.width * rowHeight) {
        status(`Song title for track ${t.track} has the wrong image size.`, 'error');
        return;
      }
      for (let i = 0; i < t.indices.length; i++) {
        if (t.indices[i] > 15) { status(`Song title for track ${t.track} uses a colour number outside its range.`, 'error'); return; }
      }
      if (t.titleGroup !== undefined && t.titleGroup !== null && typeof t.titleGroup !== 'string') {
        status(`Song title for track ${t.track} has an invalid group.`, 'error');
        return;
      }
      const titleGroup = typeof t.titleGroup === 'string' && t.titleGroup.trim() ? t.titleGroup.trim() : '';
      const text = typeof t.text === 'string' ? t.text.trim() : '';
      const name = typeof t.name === 'string' && t.name.trim()
        ? t.name.trim()
        : (inTracks && typeof tSpec.tracks[tk] === 'string' ? tSpec.tracks[tk] : '');
      const title = { track: t.track, width: t.width, indices: new Uint8Array(t.indices), text, name };
      if (titleGroup) title.titleGroup = titleGroup;
      validTitles.push({ label: identityTitleLabel(title), title });
    }
    const validVariants = [];
    if (rawVariants.length) {
      if (!variantSlotSupport(map)) { status(CE_NO_VARIANT_SLOTS_MSG, 'error'); return; }
      const slotData = map.variants.slot_data;
      const customSlots = map.variants.custom_slots;
      const families = Array.isArray(map.variants.families) ? map.variants.families : [];
      const pSpec = slotData && slotData.portrait && typeof slotData.portrait === 'object' ? slotData.portrait : null;
      const nSpec = slotData && slotData.name && typeof slotData.name === 'object' ? slotData.name : null;
      if (!pSpec || !Number.isInteger(pSpec.width) || !Number.isInteger(pSpec.height) || !Number.isInteger(pSpec.colours) ||
          !nSpec || !Array.isArray(nSpec.max) || nSpec.max.length !== 2 || !Number.isInteger(nSpec.width_step) || nSpec.width_step <= 0) {
        status(CE_NO_VARIANT_SLOTS_MSG, 'error');
        return;
      }
      const slotByNumber = new Map();
      const allSlotNumbers = [];
      const discUsedSlots = new Set();
      for (const s of customSlots) {
        if (!s || typeof s !== 'object' || !Number.isInteger(s.slot)) continue;
        slotByNumber.set(s.slot, s);
        allSlotNumbers.push(s.slot);
        if (s.used) discUsedSlots.add(s.slot);
      }
      allSlotNumbers.sort((a, b) => a - b);
      if (window.CeVariantSlots && typeof CeVariantSlots.readDataRow === 'function' &&
          Number.isInteger(slotData.row) && slotData.row >= 0 && slotData.row < state.toc.rows.length) {
        try {
          const dataRowBytes = row(slotData.row);
          if (dataRowBytes && dataRowBytes.byteLength >= slotData.pictures_at) {
            const filled = CeVariantSlots.readDataRow(map, dataRowBytes);
            for (const rec of filled) if (rec && Number.isInteger(rec.slot)) discUsedSlots.add(rec.slot);
          }
        } catch (e) {
          status((e && e.message) || 'Could not read the costume slots on this disc.', 'error');
          return;
        }
      }
      const familyByObject = new Map();
      for (const f of families) if (f && typeof f === 'object' && Number.isInteger(f.object)) familyByObject.set(f.object, f);
      const seenSlots = new Set();
      const maxNameIdx = (1 << (nSpec.bpp || 4)) - 1;
      for (const v of rawVariants) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) { status('One of the costumes in this item is damaged.', 'error'); return; }
        if (!Number.isInteger(v.slot) || !slotByNumber.has(v.slot)) { status('A costume in this item names a slot that does not exist on this disc.', 'error'); return; }
        if (seenSlots.has(v.slot)) { status('Two costumes in this item use the same slot.', 'error'); return; }
        seenSlots.add(v.slot);
        if (discUsedSlots.has(v.slot)) { status('A costume slot in this item is already in use on this disc.', 'error'); return; }
        const family = Number.isInteger(v.object) ? familyByObject.get(v.object) : null;
        if (!family || !Array.isArray(family.variants)) { status('A costume in this item names a dancer that does not exist on this disc.', 'error'); return; }
        if (!Number.isInteger(v.variant) || v.variant < 0 || v.variant >= family.variants.length) {
          status('A costume in this item names a base costume that does not exist on this disc.', 'error');
          return;
        }
        const base = family.variants[v.variant];
        if (!base || typeof base !== 'object' || Array.isArray(base)) {
          status('A costume in this item names a base costume that does not exist on this disc.', 'error');
          return;
        }
        if ((base.slot !== undefined && base.slot !== null) ||
            (Number.isInteger(base.flags) && Number.isInteger(slotData.flag) && (base.flags & slotData.flag) !== 0)) {
          status('A custom costume cannot be used as a base costume.', 'error');
          return;
        }
        if (!base.files || typeof base.files !== 'object' || !Array.isArray(base.files.texture) || base.files.texture.length < 2 ||
            !Array.isArray(base.files.model) || base.files.model.length < 2) {
          status('The chosen base costume has no files to copy from.', 'error');
          return;
        }
        const p = v.portrait;
        if (!p || typeof p !== 'object' || Array.isArray(p)) { status('A costume in this item is missing its portrait.', 'error'); return; }
        if (!isUint16Array(p.palette) || p.palette.length !== pSpec.colours) { status('A costume in this item has a damaged portrait palette.', 'error'); return; }
        const wantPortraitPixels = pSpec.width * pSpec.height;
        if (!isUint8Array(p.indices) || p.indices.length !== wantPortraitPixels) { status('A costume in this item has a portrait of the wrong size.', 'error'); return; }
        if (pSpec.colours < 256) {
          for (let i = 0; i < p.indices.length; i++) {
            if (p.indices[i] >= pSpec.colours) { status('A costume in this item has a portrait with an invalid colour.', 'error'); return; }
          }
        }
        const n = v.name;
        if (!n || typeof n !== 'object' || Array.isArray(n)) { status('A costume in this item is missing its name picture.', 'error'); return; }
        if (!Number.isInteger(n.width) || !Number.isInteger(n.height) ||
            n.width <= 0 || n.height <= 0 || n.width > nSpec.max[0] || n.height > nSpec.max[1] ||
            n.width % nSpec.width_step !== 0 || (n.width * n.height) % 8 !== 0) {
          status('A costume in this item has a name picture of an invalid size.', 'error');
          return;
        }
        if (!isUint8Array(n.indices) || n.indices.length !== n.width * n.height) {
          status('A costume in this item has a name picture of the wrong size.', 'error');
          return;
        }
        for (let i = 0; i < n.indices.length; i++) {
          if (n.indices[i] > maxNameIdx) { status('A costume in this item has a name picture with an invalid colour.', 'error'); return; }
        }
        const fRes = copyVariantFiles(v.files);
        if (!fRes.ok) { status('A costume in this item has an empty or damaged replacement file.', 'error'); return; }
        const baseLabel = typeof v.baseLabel === 'string' && v.baseLabel.trim()
          ? v.baseLabel.trim()
          : (typeof base.label === 'string' && base.label.trim() ? base.label.trim() : '');
        const label = identityVariantLabel({ label: v.label, baseLabel });
        validVariants.push({
          label,
          assigned: false,
          variant: {
            slot: v.slot,
            object: v.object,
            variant: v.variant,
            files: fRes.files,
            portrait: { palette: new Uint16Array(p.palette), indices: new Uint8Array(p.indices) },
            name: { width: n.width, height: n.height, indices: new Uint8Array(n.indices) },
            label,
            baseLabel
          }
        });
      }
      validVariants.slotMeta = { discUsedSlots, allSlotNumbers };
    }
    const file = typeof item.tool === 'string' && item.tool ? item.tool : 'Names & Portraits';
    const [picShas, titleShas, variantShas] = await Promise.all([
      Promise.all(validPics.map(v => hashIdentityEntry(v.picture.indices, v.picture.palettes))),
      Promise.all(validTitles.map(v => hashIdentityEntry(v.title.indices, null))),
      Promise.all(validVariants.map(v => hashVariantEntry(v.variant)))
    ]);
    if (state.opened !== opened) return;
    if (validVariants.length) {
      const { discUsedSlots, allSlotNumbers } = validVariants.slotMeta;
      const takenSlots = new Set(discUsedSlots);
      for (const c of state.changes) {
        if (c && c.type === 'identity' && c.variant && Number.isInteger(c.variant.slot)) takenSlots.add(c.variant.slot);
      }
      // The very same costume sent again keeps its slot and replaces the earlier one instead of filling a second slot.
      const earlier = state.changes.filter(c => c && c.type === 'identity' && c.variant);
      validVariants.forEach((vv, i) => {
        const at = earlier.findIndex(c => c.sha === variantShas[i] && c.variant.object === vv.variant.object && c.variant.variant === vv.variant.variant);
        if (at < 0) return;
        vv.variant.slot = earlier.splice(at, 1)[0].variant.slot;
        vv.assigned = true;
      });
      for (const vv of validVariants) {
        if (!vv.assigned && !takenSlots.has(vv.variant.slot)) {
          takenSlots.add(vv.variant.slot);
          vv.assigned = true;
        }
      }
      for (const vv of validVariants) {
        if (vv.assigned) continue;
        const freeSlot = allSlotNumbers.find(s => !takenSlots.has(s));
        if (freeSlot === undefined) { status('No free costume slots are left on this disc.', 'error'); return; }
        vv.variant.slot = freeSlot;
        takenSlots.add(freeSlot);
        vv.assigned = true;
      }
    }
    const entries = [
      ...validPics.map((v, i) => ({ id: nextId++, type: 'identity', label: v.label, file, sha: picShas[i], archiveSha: itemSha, picture: v.picture })),
      ...validTitles.map((v, i) => ({ id: nextId++, type: 'identity', label: v.label, file, sha: titleShas[i], archiveSha: itemSha, title: v.title })),
      ...validVariants.map((v, i) => ({ id: nextId++, type: 'identity', label: v.label, file, sha: variantShas[i], archiveSha: itemSha, variant: v.variant }))
    ];
    const sameIdentity = (a, b) => a && b && a.type === 'identity' && b.type === 'identity' && (
      (a.picture && b.picture && a.picture.id === b.picture.id) ||
      (a.title && b.title && a.title.track === b.title.track) ||
      (a.variant && b.variant && a.variant.slot === b.variant.slot)
    );
    const replaced = [];
    const removedShared = [];
    const added = [];
    let nextChanges = state.changes.slice();
    for (const entry of entries) {
      if (entry.picture && Array.isArray(entry.picture.sharedWith) && entry.picture.sharedWith.length) {
        const sw = new Set(entry.picture.sharedWith);
        nextChanges = nextChanges.filter(c => {
          if (c && c.type === 'identity' && c.picture && sw.has(c.picture.id)) {
            if (!removedShared.includes(c.label)) removedShared.push(c.label);
            return false;
          }
          return true;
        });
      }
      if (nextChanges.some(c => sameIdentity(c, entry))) {
        replaced.push(entry.label);
        let put = false;
        nextChanges = nextChanges.flatMap(c => {
          if (!sameIdentity(c, entry)) return [c];
          if (put) return [];
          put = true;
          return [entry];
        });
      } else {
        added.push(entry.label);
        nextChanges.push(entry);
      }
    }
    setChanges(nextChanges);
    clearSavedCue();
    const baseMsg = replaced.length && !added.length
      ? `Replaced the earlier ${replaced.join(', ')}.`
      : replaced.length
        ? `Replaced the earlier ${replaced.join(', ')} and added ${added.join(', ')}.`
        : `Added ${identityCountsText(validPics.length, oncePerTitle(validTitles.map(v => v.title)).length, validVariants.length)}.`;
    const sharedNote = removedShared.length
      ? ` Took out the earlier ${removedShared.join(', ')}, which ${removedShared.length === 1 ? 'uses' : 'use'} the same picture.`
      : '';
    await done(baseMsg + sharedNote);
  }
  function queueCard(item) {
    const card = document.createElement('div');
    card.className = 'queue-card';
    card.innerHTML = `<b>${esc(item.label)}</b><small>${esc(item.tool)}, ${esc(new Date(item.created).toLocaleString())}</small>`;
    const body = document.createElement('div'), actions = document.createElement('div');
    actions.className = 'actions';
    const btn = (text, fn, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (primary) b.className = 'primary'; b.addEventListener('click', () => { if (readOnlyReason() && text !== 'Discard') return status(readOnlyReason(), 'error'); return fn(); }); actions.appendChild(b); return b; };
    // Items wait for a disc they can go into; a view-only disc takes none of them.
    if (readOnlyReason()) {
      body.innerHTML = '<p class="small">Open a North American or Community Edition disc (.bin) to use this.</p>';
      btn('Discard', async () => { await BuildQueue.remove(item.id); renderQueue(); });
      card.append(body, actions);
      return card;
    }
    const done = async (msg, kind) => { await BuildQueue.remove(item.id); status(msg, kind || 'ok'); renderChanges(); renderQueue(); };
    try {
      if (item.kind === 'song') {
        const d = item.data || {};
        const what = [];
        if (item.bytes instanceof Uint8Array && item.bytes.byteLength > 0) what.push(`audio (${fmt(item.bytes.byteLength)} bytes)`);
        if (d.chart !== undefined && d.chart !== null) what.push('chart');
        if (d.seconds !== undefined && d.seconds !== null) what.push(`stop time (${d.seconds} s)`);
        const songText = Number.isInteger(d.song) ? discSongLabel(d.song, d.title) : (d.title || 'Song');
        const ownTitle = typeof d.title === 'string' ? d.title.trim() : '';
        const titleNote = isCeDisc() && ownTitle && (!Number.isInteger(d.song) || ownTitle !== discSongName(d.song))
          ? `The game will show "${ownTitle}" as the song title.`
          : '';
        const prevAudio = state.changes.some(c => c.type === 'discSong' && c.song === d.song && c.xa);
        const audio = prevAudio || (item.bytes instanceof Uint8Array && item.bytes.byteLength > 0);
        let note = '', pickDisc = false;
        if (isJpDisc()) note = `${usaOnlyMsg()} Remove this item or open a North American or Community Edition disc (.bin).`;
        else if (isCeDisc() && !state.disc) { note = CE_DISC_AGAIN_MSG; pickDisc = true; }
        else if (!isCeDisc() && !state.disc && (audio || !usaExe())) { note = songNeedsDiscText(audio); pickDisc = !!usaExe(); }
        body.innerHTML = `<p class="small">${esc(songText)}. Changes: ${esc(what.join(', ') || 'nothing')}.</p>` +
          (titleNote ? `<p class="small">${esc(titleNote)}</p>` : '') +
          (note ? `<p class="small">${esc(note)}</p>` : '');
        const probBox = document.createElement('div');
        probBox.className = 'song-problems';
        body.appendChild(probBox);
        const hasItemXa = item.bytes instanceof Uint8Array && item.bytes.byteLength > 0;
        const canAddSong = canAddCostumes() && !!(state.addedPatch && state.addedPatch.songs) && !!state.disc && hasItemXa;
        let nameInput = null;
        if (canAddSong) {
          const nameLabel = document.createElement('label');
          nameLabel.className = 'small';
          nameLabel.textContent = 'Name in the game ';
          nameInput = document.createElement('input');
          nameInput.type = 'text';
          nameInput.maxLength = 15;
          nameInput.setAttribute('maxlength', '15');
          nameInput.value = cleanAddedSongName(d.title);
          nameLabel.appendChild(nameInput);
          body.appendChild(nameLabel);
          const hint = document.createElement('p');
          hint.className = 'small';
          hint.textContent = "A new song is picked in 2-player VERSUS: press SQUARE at the stage select. The game's own songs stay.";
          body.appendChild(hint);
        }
        if (!note) btn('Add to my changes', () => addQueuedSong(item, probBox, done), true);
        else if (pickDisc) btn('Choose the disc again', chooseDiscForSong, true);
        if (canAddSong) btn('Add as a new song', () => addNewSong(item, nameInput.value, probBox, done));
      } else if (item.kind === 'texture') {
        const { want, slots } = textureSlots(item.bytes);
        body.innerHTML = `<p class="small">${want.w} x ${want.h}, ${want.bpp}-bit, video memory (${want.x}, ${want.y}). ${slots.length ? 'Matching texture slots in BUST2.BIN:' : 'No texture in BUST2.BIN has this size and position. Pick a target under "What to replace" and use "Use as my import".'}</p>`;
        const picks = slots.map(s => {
          const l = document.createElement('label'); l.className = 'check';
          l.innerHTML = `<input type="checkbox" checked> Row ${s.row}${s.member != null ? ` member ${s.member}` : ''}`;
          body.appendChild(l); return [s, l.querySelector('input')];
        });
        if (slots.length) btn('Add to my changes', async () => {
          const ops = picks.filter(([, i]) => i.checked).map(([s]) => s);
          if (!ops.length) return status('Tick at least one slot.', 'warn');
          setChanges([...state.changes, { id: nextId++, label: item.label, type: 'tim', file: item.tool, sha: await sha256(item.bytes), bytes: item.bytes, ops }]);
          await done(`Added ${item.label} to ${ops.length} texture slot(s).`);
        }, true);
        if (canAddCostumes()) {
          const addedCostumes = state.changes.filter(c => c.type === 'addedCostume');
          if (addedCostumes.length) {
            const sel = document.createElement('select');
            sel.setAttribute('aria-label', 'Added costume');
            for (const ac of addedCostumes) {
              const opt = document.createElement('option');
              opt.value = String(ac.id);
              opt.textContent = `${ac.name} · ${ac.label}`;
              sel.appendChild(opt);
            }
            body.appendChild(sel);
            const useTimForAdded = async kind => {
              const changeId = Number(sel.value);
              let image;
              try {
                image = decodeTimImage(item.bytes);
              } catch (e) {
                const msg = (e && typeof e.message === 'string' && e.message.trim()) ? e.message.trim() : 'Could not read that TIM picture.';
                status(msg.endsWith('.') ? msg : `${msg}.`, 'error');
                return;
              }
              const fileName = `${item.label}.tim`;
              const msg = kind === 'versusName'
                ? await applyAddedMenuPictureImage(changeId, 'versusName', image, fileName)
                : await applyAddedMatchNameImage(changeId, image, fileName);
              if (msg) await done(msg);
            };
            const hint = document.createElement('p');
            hint.className = 'small';
            hint.textContent = 'The name in a match is drawn very small. A short text in plain letters is the easiest to read there.';
            body.appendChild(hint);
            btn('Use as VERSUS name', () => useTimForAdded('versusName'));
            btn('Use as name in a match', () => useTimForAdded('matchName'));
          } else {
            const hint = document.createElement('p');
            hint.className = 'small';
            hint.textContent = 'To use it for an added costume, add the costume first (Dancers, "Add as new costume").';
            body.appendChild(hint);
          }
        }
      } else if (item.kind === 'package') {
        body.innerHTML = '<p class="small">Checking the package...</p>';
        BustPackage.unpack(item.bytes).then(u => {
          const path = (u.manifest.source && u.manifest.source.path) || '';
          const mt = /^\/(\d+)(?:\/(\d+))?$/.exec(path);
          body.innerHTML = `<p class="small">${esc(u.manifest.kind)}, ${fmt(u.payload.length)} bytes, source ${esc(path || 'unknown')}. ${mt ? 'It goes back where it came from.' : 'Its source is not a plain archive row/member: pick a target and use "Use as my import".'}</p>`;
          if (mt && Number(mt[1]) < state.toc.rows.length) btn('Add to my changes', async () => {
            const op = { row: Number(mt[1]), member: mt[2] != null ? Number(mt[2]) : null };
            const cur = op.member == null ? row(op.row) : (members(op.row) || [])[op.member];
            if (!cur) return status(`Row ${op.row}${op.member != null ? ' member ' + op.member : ''} does not exist in this BUST2.BIN.`, 'error');
            const notes = [];
            try { validate({ type: typeOf(cur).type, current: cur }, new Uint8Array(u.payload), notes); } catch (e) { return status(`Not added: ${e.message}`, 'error'); }
            setChanges([...state.changes, { id: nextId++, label: item.label, type: typeOf(cur).type, file: item.tool, sha: u.manifest.payload.sha256, bytes: new Uint8Array(u.payload), ops: [op] }]);
            await done(`Added ${item.label}.${notes.length ? ' ' + notes.join(' ').replace(/<[^>]+>/g, '') : ''}`);
          }, true);
        }).catch(e => { body.innerHTML = `<p class="small">Cannot open: ${esc(e.message)}</p>`; });
      } else if (item.kind === 'commands') {
        const r = checkCommands(item.data, members);
        const count = r.applied.length;
        body.innerHTML = `<p class="small">${count} command cop${count === 1 ? 'y' : 'ies'} can be applied to ${r.members.length} character code member(s).${r.blocked.length ? ` ${r.blocked.length} cannot.` : ''}</p>` +
          (count ? `<ul>${r.applied.map(a => `<li>${esc(a.label)}: ${a.strategy === 'repointed' ? 'Repoint to an existing sequence' : 'Write in place'}${a.moved ? ' (original bytes found through the current pointer)' : ''}.</li>`).join('')}</ul>` : '') +
          (r.blocked.length ? `<ul class="blocked">${r.blocked.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : '');
        if (r.members.length) btn('Add to my changes', async () => {
          const added = [];
          for (const m of r.members) added.push({ id: nextId++, label: `Move Studio: ${m.labels.length} command cop${m.labels.length === 1 ? 'y' : 'ies'} in row ${m.row} member ${m.member}`, type: 'code', file: 'Move Studio', sha: await sha256(m.bytes), bytes: m.bytes, ops: [{ row: m.row, member: m.member }] });
          setChanges([...state.changes, ...added]);
          await done(`Added ${count} command copies from the Move Studio.`);
        }, true);
      } else if (item.kind === 'voices') {
        const d = item.data && typeof item.data === 'object' ? item.data : {};
        const edits = Array.isArray(d.edits) ? d.edits : [];
        body.innerHTML = `<p class="small">${esc(d.dancerName || 'Dancer')}, ${esc(d.costume || 'all costumes')}: ${esc(edits.map(e => e.label).join(', '))}.</p>`;
        if (edits.length) btn('Add to my changes', async () => {
          try { await done(`Added ${await addVoices(d)}.`); } catch (e) { status(`Not added: ${e.message}`, 'error'); }
        }, true);
      } else if (item.kind === 'stage') {
        const d = item.data && typeof item.data === 'object' ? item.data : {};
        const stageName = typeof d.stage === 'string' && d.stage.trim() ? d.stage.trim() : 'Stage';
        const what = stageWhatText(d.changes);
        const copies = Array.isArray(d.rows) && d.rows.length > 1 ? ` in all ${d.rows.length} copies of this stage` : '';
        body.innerHTML = `<p class="small">${esc(stageName)} stage: ${esc(what)}${esc(copies)}.</p>`;
        const canAddStage = canAddCostumes() && Array.isArray(d.rows) && d.rows.length > 0 && !!addedStageSpecForRow(d.rows[0]);
        let stageNameInput = null;
        if (canAddStage) {
          const nameLabel = document.createElement('label');
          nameLabel.className = 'small';
          nameLabel.textContent = 'Name in the game ';
          stageNameInput = document.createElement('input');
          stageNameInput.type = 'text';
          stageNameInput.maxLength = 15;
          stageNameInput.setAttribute('maxlength', '15');
          stageNameInput.value = newStageStartName(stageName);
          nameLabel.appendChild(stageNameInput);
          body.appendChild(nameLabel);
          const hint = document.createElement('p');
          hint.className = 'small';
          hint.textContent = 'A new stage version is picked in 2-player VERSUS: press L1 at the stage select. The original stage stays. The game shows the name in capital letters.';
          body.appendChild(hint);
        }
        btn('Add to my changes', () => addQueuedStage(item, done), true);
        if (canAddStage) btn('Add as a new stage version', () => addNewStage(item, stageNameInput.value, done));
      } else if (item.kind === 'identity') {
        const d = item.data && typeof item.data === 'object' ? item.data : {};
        const pics = Array.isArray(d.pictures) ? d.pictures : [];
        const titles = Array.isArray(d.titles) ? d.titles : [];
        const variants = Array.isArray(d.variants) ? d.variants : [];
        const labels = [...pics.map(identityPicLabel), ...oncePerTitle(titles).map(identityTitleLabel), ...variants.map(identityVariantLabel)];
        const itemSha = normalizeSha(d.archiveSha);
        const openSha = storedArchiveSha();
        const hasPicOrTitle = pics.length > 0 || titles.length > 0;
        const hasVariants = variants.length > 0;
        let note = '', pickDisc = false;
        if (!identityDiscOk(hasVariants)) note = identityOnlyMsg(hasPicOrTitle, hasVariants);
        else if (!openSha) note = 'Open your Community Edition disc (.bin) to add these changes.';
        else if (!itemSha || itemSha !== openSha) note = identityVersionMsg(hasPicOrTitle, hasVariants, itemSha);
        else if (!state.disc) { note = identityDiscAgainMsg(hasPicOrTitle, hasVariants); pickDisc = true; }
        body.innerHTML = `<p class="small">${esc(identityCountsText(pics.length, oncePerTitle(titles).length, variants.length))}.</p>` +
          (labels.length ? `<ul>${labels.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : '') +
          (note ? `<p class="small">${esc(note)}</p>` : '');
        if (!note) btn('Add to my changes', () => addQueuedIdentity(item, done), true);
        else if (pickDisc) btn('Choose the disc again', () => chooseDiscForQueue('Your disc is ready. Press "Add to my changes" to add it.'), true);
      }
    } catch (e) { body.innerHTML = `<p class="small">Cannot use this item: ${esc(e.message)}</p>`; }
    if (item.bytes && item.kind !== 'commands' && item.kind !== 'song' && item.kind !== 'stage' && item.kind !== 'identity') btn('Use as my import', async () => {
      if (!state.target || state.target.type === 'song') return status('Pick what to replace first, then press "Use as my import".', 'warn');
      await readImport(new File([item.bytes], item.kind === 'texture' ? 'texture.tim' : 'package.bust2'));
    });
    btn('Discard', async () => { await BuildQueue.remove(item.id); renderQueue(); });
    card.append(body, actions);
    return card;
  }
  async function addDancesAsNewCostume(key, d, limit, steps, stepsJson, name) {
    if (!canAddCostumes()) {
      status(ADDED_COSTUME_ONLY_MSG, 'error');
      return;
    }
    if (!window.AddedContent) {
      status('The added costume tool did not load. Reload the page and try again.', 'error');
      return;
    }
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      status('Enter a name for the new costume.', 'error');
      return;
    }
    if (!validAddedName(cleanName)) {
      status('Use 1 to 15 plain keyboard characters for the name.', 'error');
      return;
    }
    const patch = state.addedPatch;
    const maxEntries = addedEntryLimit(patch);
    if (maxEntries !== null && addedEntryCount() >= maxEntries) {
      status(addedEntriesFullMsg(maxEntries), 'error');
      return;
    }
    if (state.changes.some(c => c.type === 'addedCostume' && c.dancer === d.dancer && c.name.toLowerCase() === cleanName.toLowerCase())) {
      status(`This dancer already has a new costume named "${cleanName}". Choose another name.`, 'error');
      return;
    }
    const opened = state.opened;
    let bankBytes, built;
    try {
      bankBytes = buildViewerMoveBank(key, steps);
      built = await AddedContent.makeCostume({
        patch,
        dancer: d.dancer,
        base: d.base,
        name: cleanName,
        pictures: new Map(),
        models: new Map(),
        dances: bankBytes,
        readRow: async r => row(r)
      });
    } catch (e) {
      if (state.opened !== opened) return;
      status((e && e.message) || 'Could not apply these dances.', 'error');
      return;
    }
    if (state.opened !== opened) return;
    const rowFile = isUint8Array(built.rowFile) && built.rowFile.length ? built.rowFile : new Uint8Array(0);
    const packed = new Uint8Array(built.pictureFile.length + built.modelFile.length + rowFile.length);
    packed.set(built.pictureFile, 0);
    packed.set(built.modelFile, built.pictureFile.length);
    if (rowFile.length) packed.set(rowFile, built.pictureFile.length + built.modelFile.length);
    const sha = await sha256(packed);
    // As in addNewStage: a second quick click must not add the same costume twice.
    if (state.opened !== opened || state.changes.some(c => c.type === 'addedCostume' && c.dancer === d.dancer && c.name.toLowerCase() === cleanName.toLowerCase())) return;
    const label = `${d.ch.name} · ${d.cos.label}`;
    const entry = {
      id: nextId++,
      label,
      type: 'addedCostume',
      file: 'Character Editor',
      sha,
      bytes: new Uint8Array(0),
      size: packed.length,
      dancer: d.dancer,
      base: d.base,
      name: cleanName,
      modelRows: limit.rows.models.slice(),
      pictures: [],
      models: [],
      dances: { key, steps: stepsJson, label: `${steps.length} move change(s)`, bytes: new Uint8Array(bankBytes) }
    };
    setChanges([...state.changes, entry]);
    clearSavedCue();
    renderChanges();
    renderQueue();
    status(`Added the new costume ${cleanName} with dances from Character Editor.`, 'ok');
  }
  function addedCostumeSize(built) {
    const rowLen = isUint8Array(built.rowFile) ? built.rowFile.length : 0;
    return built.pictureFile.length + built.modelFile.length + rowLen;
  }
  function buildAddedCostume(current, dances) {
    const opts = {
      patch: state.addedPatch,
      dancer: current.dancer,
      base: current.base,
      name: current.name,
      pictures: new Map(current.pictures.map(p => [p.child, p.bytes])),
      models: new Map(current.models.map(m => [m.child, m.bytes])),
      readRow: async r => row(r)
    };
    if (dances) opts.dances = dances;
    return AddedContent.makeCostume(opts);
  }
  async function applyDancesToCostume(changeId, key, steps, stepsJson) {
    if (!canAddCostumes()) {
      status(ADDED_COSTUME_ONLY_MSG, 'error');
      return;
    }
    if (!window.AddedContent) {
      status('The added costume tool did not load. Reload the page and try again.', 'error');
      return;
    }
    const opened = state.opened;
    const current = state.changes.find(o => o.id === changeId && o.type === 'addedCostume');
    if (!current) return;
    let bankBytes, built;
    try {
      bankBytes = buildViewerMoveBank(key, steps);
      built = await buildAddedCostume(current, bankBytes);
    } catch (e) {
      if (state.opened !== opened) return;
      status((e && e.message) || 'Could not apply these dances.', 'error');
      return;
    }
    if (state.opened !== opened || !state.changes.some(o => o.id === changeId && o.type === 'addedCostume')) return;
    const dances = { key, steps: stepsJson, label: `${steps.length} move change(s)`, bytes: new Uint8Array(bankBytes) };
    const size = addedCostumeSize(built);
    setChanges(state.changes.map(o => (o.id === changeId ? { ...o, dances, size } : o)));
    clearSavedCue();
    renderChanges();
    renderQueue();
    status(`Updated the dances of ${current.name}.`, 'ok');
  }
  async function removeAddedDances(changeId) {
    if (!canAddCostumes()) {
      status(ADDED_COSTUME_ONLY_MSG, 'error');
      return;
    }
    if (!window.AddedContent) {
      status('The added costume tool did not load. Reload the page and try again.', 'error');
      return;
    }
    const opened = state.opened;
    const current = state.changes.find(o => o.id === changeId && o.type === 'addedCostume');
    if (!current) return;
    let built;
    try {
      built = await buildAddedCostume(current);
    } catch (e) {
      if (state.opened !== opened) return;
      status((e && e.message) || 'Could not remove these dances.', 'error');
      return;
    }
    if (state.opened !== opened || !state.changes.some(o => o.id === changeId && o.type === 'addedCostume')) return;
    const size = addedCostumeSize(built);
    setChanges(state.changes.map(o => {
      if (o.id !== changeId) return o;
      const next = { ...o, size };
      delete next.dances;
      return next;
    }));
    clearSavedCue();
    renderChanges();
    renderQueue();
  }
  function renderDanceCards() {
    if (!canAddCostumes()) return [];
    const edits = readViewerMoveEdits();
    const cards = [];
    for (const [key, steps] of Object.entries(edits)) {
      if (!Array.isArray(steps) || !steps.length) continue;
      const d = viewerCostumeOf(key);
      if (!d || (d.base !== 0 && d.base !== 1)) continue;
      const limit = addedCostumeLimit(state.addedPatch, d.dancer, d.base);
      if (!limit) continue;
      const stepsJson = JSON.stringify(steps);
      const card = document.createElement('div');
      card.className = 'queue-card';
      card.innerHTML = `<b>Dances: ${esc(d.ch.name)} · ${esc(d.cos.label)}</b><small>${steps.length} move change(s) from Character Editor.</small>`;
      const body = document.createElement('div');
      const usedBy = state.changes.filter(c => c.type === 'addedCostume' && c.dances && c.dances.key === key);
      const p = document.createElement('p');
      p.className = 'small';
      p.textContent = usedBy.length
        ? `Used for ${usedBy.map(c => c.name).join(', ')}. The original costume keeps its own dances.`
        : 'These change the original costume when "Include move changes" is ticked. You can use them for an added costume instead.';
      body.appendChild(p);
      const nameLabel = document.createElement('label');
      nameLabel.className = 'small';
      nameLabel.textContent = 'Name in the game ';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.maxLength = 15;
      nameInput.setAttribute('maxlength', '15');
      nameLabel.appendChild(nameInput);
      body.appendChild(nameLabel);
      const actions = document.createElement('div');
      actions.className = 'actions';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.textContent = 'Add as new costume';
      addBtn.addEventListener('click', () => addDancesAsNewCostume(key, d, limit, steps, stepsJson, nameInput.value));
      actions.appendChild(addBtn);
      const matching = state.changes.filter(c => c.type === 'addedCostume' && c.dancer === d.dancer && c.base === d.base);
      for (const ac of matching) {
        if (ac.dances && ac.dances.key === key && ac.dances.steps === stepsJson) continue;
        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.textContent = ac.dances && ac.dances.key === key
          ? `Update the dances of ${ac.name}`
          : `Use for ${ac.name}`;
        useBtn.addEventListener('click', () => applyDancesToCostume(ac.id, key, steps, stepsJson));
        actions.appendChild(useBtn);
      }
      card.append(body, actions);
      cards.push(card);
    }
    return cards;
  }
  async function renderQueue() {
    if (!window.BuildQueue || !state.bytes) return;
    const box = $('queueList');
    const panel = (box && typeof box.closest === 'function' ? box.closest('.queue-panel') : null) || (box && box.parentNode);
    let items = [];
    try { items = await BuildQueue.list(); } catch (e) {
      if (panel && panel.classList) panel.classList.remove('is-empty');
      box.innerHTML = `<p class="small">Browser storage is unavailable: ${esc(e.message)}</p>`;
      return;
    }
    const danceCards = renderDanceCards();
    const hasItems = danceCards.length > 0 || items.length > 0;
    if (panel && panel.classList) panel.classList.toggle('is-empty', !hasItems);
    box.innerHTML = hasItems ? '' : '<p class="small">Nothing sent yet. Use "Send to the ROM Builder" in the other tools.</p>';
    for (const dc of danceCards) box.appendChild(dc);
    for (const it of items) box.appendChild(queueCard(it));
    const note = $('queueNote');
    if (note) {
      note.hidden = !items.length;
      note.textContent = items.length ? `${items.length} item${items.length === 1 ? '' : 's'} from other tools ${items.length === 1 ? 'is' : 'are'} not in this list yet. Press "Add to my changes" under "Sent from other tools" at the top of this page.` : '';
    }
  }

  /* ------------------------------------------------------------------ wiring */
  function init() {
    for (const t of document.querySelectorAll('.panel-tabs button[data-kind]')) t.addEventListener('click', () => {
      for (const o of document.querySelectorAll('.panel-tabs button[data-kind]')) o.setAttribute('aria-selected', String(o === t));
      for (const [k, id] of [['dancers', 'pickDancers'], ['stages', 'pickStages'], ['songs', 'pickSongs'], ['archive', 'pickArchive']]) $(id).hidden = k !== t.dataset.kind;
    });
    $('loadHosted').addEventListener('click', loadHosted);
    $('ownFile').addEventListener('change', e => { const files = Array.from(e.target.files || []); e.target.value = ''; if (files.length) loadOwn(files); });
    $('extractBust2').addEventListener('click', () => { if (ceLocked()) return; save(state.stored.stored, 'BUST2.BIN'); status(`Saved BUST2.BIN as it is on the disc (${fmt(state.stored.stored.length)} bytes).`, 'ok'); });
    $('extractUnpacked').addEventListener('click', () => { if (ceLocked()) return; save(state.stored.bytes, 'BUST2.BIN'); status(`Saved an unpacked BUST2.BIN (${fmt(state.stored.bytes.length)} bytes).`, 'ok'); });
    $('dancer').addEventListener('change', fillCostumes);
    $('dancerCostume').addEventListener('change', renderDancerParts);
    $('stage').addEventListener('change', renderStageParts);
    $('songTarget').addEventListener('click', () => {
      if (!state.catalog) return;
      const tr = Number($('song').value), s = (state.catalog.songs || []).find(x => x.track === tr);
      if (!s) return;
      setTarget({ label: `Song ${tr}: ${s.name}`, type: 'song', track: tr, songName: s.name, ops: [] });
    });
    $('rowFilter').addEventListener('input', renderRows);
    $('rowPage').addEventListener('change', renderRows);
    $('importFile').addEventListener('change', e => e.target.files[0] && readImport(e.target.files[0]));
    for (const r of document.querySelectorAll('input[name=timMode]')) r.addEventListener('change', () => $('importFile').files[0] && readImport($('importFile').files[0]));
    $('clutRow').addEventListener('change', () => $('importFile').files[0] && readImport($('importFile').files[0]));
    $('addChange').addEventListener('click', addChange);
    $('includeMoves').addEventListener('change', () => { clearSavedCue(); renderChanges(); });
    if ($('addSongSelect')) {
      $('addSongSelect').checked = true;
      $('addSongSelect').addEventListener('change', () => {
        clearSavedCue();
        renderChanges();
        if (state.savedBar && state.sha && !readOnlyReason()) state.savedBar.touch();
      });
    }
    if ($('addComputer')) {
      $('addComputer').checked = false;
      $('addComputer').addEventListener('change', () => {
        if (computerOn() && computerFullMsg()) {
          status(computerFullMsg(), 'error');
          $('addComputer').checked = false;
          return;
        }
        clearSavedCue();
        renderChanges();
        if (state.savedBar && state.sha && !readOnlyReason()) state.savedBar.touch();
      });
    }
    if ($('saveDisc')) $('saveDisc').addEventListener('click', () => saveDisc());
    if ($('repickDisc')) $('repickDisc').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) onRepickDisc(f); });
    if ($('saveCue')) $('saveCue').addEventListener('click', saveCue);
    $('downloadBin').addEventListener('click', downloadBin);
    if ($('downloadMod')) $('downloadMod').addEventListener('click', downloadModPackage);
    $('downloadBundle').addEventListener('click', saveMod);
    $('loadBundle').addEventListener('change', e => { if (e.target.files[0] && state.bytes) loadMod(e.target.files[0]); e.target.value = ''; });
    $('extractRaw').addEventListener('click', () => extractCurrent(false));
    $('extractPng').addEventListener('click', () => extractCurrent(true));
    $('clearChanges').addEventListener('click', () => { resetDiscOptions(); setChanges([]); clearSavedCue(); renderChanges(); renderQueue(); });
    if (window.CostumePage && typeof window.CostumePage.init === 'function') window.CostumePage.init({ addChanges: addGroupedChanges, addCostume: addNewCostume });
    loadAddedPatch();
    if (window.SavedWorkBar && typeof SavedWorkBar.attach === 'function') {
      state.savedBar = SavedWorkBar.attach({
        container: $('savedWorkBar'),
        page: 'mod-builder'
      });
      for (const id of ['modName', 'modAuthor']) $(id).addEventListener('input', touchNames);
    }
    if (typeof window.addEventListener === 'function') window.addEventListener('pagetab:show', () => { if (state.bytes) { renderChanges(); renderQueue(); } });
    if (window.GameFile && typeof GameFile.follow === 'function') GameFile.follow({ current: () => state.fileId, apply: async rec => { await loadOwn(null, rec); await useRememberedDisc(); } });
    const gamesBar = window.GameFilesBar && typeof GameFilesBar.attach === 'function'
      ? GameFilesBar.attach({
        input: $('ownFile'),
        container: $('gameFilesBar'),
        load: files => loadOwn(files),
        accepts: ['bag2us', 'bag2ce', 'bag2jp'],
        onStatus: msg => status(msg, 'warn')
      })
      : null;
    let repickTryRemembered = !!gamesBar;
    if ($('repickDisc') && gamesBar) {
      $('repickDisc').addEventListener('click', e => {
        if (!repickTryRemembered) {
          repickTryRemembered = true;
          return;
        }
        e.preventDefault();
        gamesBar.openVersion(rememberedVersion()).then(file => {
          if (file) {
            onRepickDisc(file);
          } else {
            repickTryRemembered = false;
            status('Click the button once more to choose your game disc (.bin).', 'warn');
          }
        });
      });
    }
    (async () => {
      const pick = state.picks;
      if (window.GameFile && typeof GameFile.load === 'function') {
        try {
          const rec = await GameFile.load();
          if (state.picks !== pick) return;
          if (rec) { await loadOwn(null, rec); await useRememberedDisc(); return; }
        } catch (e) { /* storage unavailable: fall back to remembered disc or hosted data */ }
        if (state.picks !== pick) return;
      }
      if (gamesBar) {
        const opened = await gamesBar.autoOpen();
        if (opened || state.picks !== pick) return;
      }
      loadHosted();
    })();
  }
  if (typeof module === 'object' && module.exports) module.exports = { checkCommands };
  else document.addEventListener('DOMContentLoaded', init);
})();
