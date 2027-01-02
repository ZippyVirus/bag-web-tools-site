/* New CE web tooling: 3D Move Viewer page.
   Web port of israelocker's BAG2JP move viewer (tools/move_viewer, PySide6) for the BAG Web Tools.
   Data: the hosted CE candidate BUST2.BIN (gzip pieces + manifest + catalog under data/ce/<hash>/),
   or a BUST2.BIN the user opens. Decoding: bag2-model.js, bag2-motion.js, bag2-pose.js.
   Rendering: bag2-viewport.js (WebGL). Nothing is uploaded; all work stays in the browser. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = n => n.toLocaleString('en-US');
  const state = {
    bytes: null, sha: null, manifest: null, catalog: null, dataBase: null,
    hostedCatalog: null, hostedManifest: null, hostedDataBase: null, hostedChecked: false, packsUnavailable: false,
    rows: null, source: null, expanded: false, fileId: null, picks: 0,
    exe: null, directory: null, engineTables: null, engineError: null,
    character: null, costume: 0, side: 0, actor: null, clips: [], clip: null, decoded: null,
    frame: 0, playing: false, bpm: 113, loop: true, fps60: false, last: 0,
    edits: {}, preview: null, game: 'bag2', moves: [], packChars: {}, activeTab: 'tabMoves'
  };
  const EDIT_SCHEMA = 'bag2ce-motion-edits/v1';
  const EXPANDED_EXPORT_MSG = 'This data comes from a Community Edition disc, so it is for viewing and extracting only. Open the original game disc (.bin) to export.';
  const NOT_INCLUDED_MSG = 'Not included in this version of the site.';
  // Tempo: the game stretches each dance clip over whole bars of the song (clip_param = bar length, BATTLE.md).
  // Clips hold about 64 frames per bar (one-bar moves 55..72, two-bar moves 118..132), so a clip spans
  // round(frames / 64) bars of 4 beats. The 30/60 fps setting only changes how often the pose is redrawn.
  const FRAMES_PER_BAR = 64;
  const clipBars = d => Math.max(1, Math.round(d.frames / FRAMES_PER_BAR));
  const clipRate = (d, bpm) => d.frames / (clipBars(d) * 4 * 60 / bpm);   // clip frames per second
  let viewport = null;
  let effectPreview = null;
  let exporting = false;

  /* ------------------------------------------------------------------ status */
  function status(text, kind) {
    const el = $('status');
    el.textContent = text;
    el.dataset.kind = kind || '';
  }
  function statusErrors(intro, problems) {
    const el = $('status');
    el.innerHTML = `${escape(intro)}<br>${problems.map(p => `• ${escape(p)}`).join('<br>')}`;
    el.dataset.kind = 'error';
  }
  function progress(done, total) {
    const bar = $('dataProgress');
    bar.hidden = total == null;
    if (total != null) { bar.max = total; bar.value = done; }
  }

  /* ------------------------------------------------------------------ archive */
  function readRows(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = String.fromCharCode(...bytes.subarray(0, 4));
    if (magic !== 'DF2_') throw new Error('This file is not a BAG2 BUST2.BIN archive (no DF2_ header).');
    const n = v.getUint32(4, true), rows = [];
    for (let i = 0; i < n; i++) rows.push([v.getUint32(8 + 8 * i, true), v.getUint32(12 + 8 * i, true)]);
    return rows;
  }
  function row(i) {
    const [o, s] = state.rows[i];
    return state.bytes.subarray(o, o + s);
  }
  function children(i) {
    const b = row(i), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (String.fromCharCode(...b.subarray(0, 4)) !== 'DFS_') throw new Error(`Archive row ${i} is not a DFS_ package.`);
    const n = v.getUint32(4, true), out = [];
    for (let k = 0; k < n; k++) {
      const o = v.getUint32(8 + 8 * k, true), s = v.getUint32(12 + 8 * k, true);
      out.push(b.subarray(o, o + s));
    }
    return out;
  }

  /* ------------------------------------------------------------------ data loading */
  async function sha256(buf) {
    const d = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(d), x => x.toString(16).padStart(2, '0')).join('');
  }
  async function gunzip(buf) {
    const b = new Uint8Array(buf);
    if (b[0] !== 0x1f || b[1] !== 0x8b) return b;          // the server already decoded it
    if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot decompress the hosted data (no DecompressionStream). Use a current browser or open your game disc (.bin).');
    const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function loadHosted() {
    const pick = state.picks;
    try {
      setBusy(true);
      status('Reading the hosted data index…');
      const pointer = await LocalSource.fetchJson('data/ce/current.json', u => fetch(u, { cache: 'no-cache' }));
      if (state.picks !== pick) return;
      if (!pointer) {
        state.hostedChecked = true;
        $('loadHosted').hidden = true;
        $('dataSummary').textContent = 'Open your game disc (.bin).';
        status('Open your game disc (.bin). Files stay in this browser.');
        return;
      }
      const base = pointer.folder + '/';
      const manifest = await (await fetch(base + 'manifest.json')).json();
      const catalog = await (await fetch(base + manifest.catalog)).json();
      state.hostedChecked = true;
      state.hostedDataBase = base;
      state.hostedManifest = manifest;
      state.hostedCatalog = catalog;
      const info = manifest.bust2_bin, out = new Uint8Array(info.bytes);
      let done = 0;
      progress(0, info.bytes);
      const queue = info.parts.slice();
      async function worker() {
        while (queue.length) {
          const part = queue.shift();
          const resp = await fetch(base + part.name);
          if (!resp.ok) throw new Error(`Could not download ${part.name} (HTTP ${resp.status}).`);
          const raw = await gunzip(await resp.arrayBuffer());
          if (raw.length !== part.bytes || await sha256(raw) !== part.sha256) throw new Error(`${part.name} failed its checksum. Reload the page to try again.`);
          out.set(raw, part.offset);
          done += part.bytes;
          progress(done, info.bytes);
          status(`Downloading the CE game data: ${(done / 1048576).toFixed(1)} of ${(info.bytes / 1048576).toFixed(1)} MiB`);
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      const sha = await sha256(out);
      if (sha !== info.sha256) throw new Error('The assembled BUST2.BIN does not match the published checksum.');
      if (state.picks !== pick) return;
      state.fileId = null;
      state.disc = null;
      state.access = null;   // the site's own Community Edition data, checked against its published checksum
      useData(out, sha, catalog, manifest, base, 'Hosted CE candidate');
    } catch (e) {
      status(e.message, 'error');
    } finally {
      setBusy(false); progress(null);
    }
  }
  async function loadOwn(files, restored = null) {
    const list = restored ? [] : Array.from(files || []);
    if (!restored && !list.length) return;
    const pick = ++state.picks;
    try {
      setBusy(true);
      let picked;
      if (restored) {
        const label = restored.from || restored.name || 'BUST2.BIN';
        status(`Reading ${label}…`);
        picked = { archive: { name: label, bytes: restored.bytes, size: restored.bytes.length }, exe: restored.exe || null, disc: null };
      } else {
        status(`Reading ${list.map(f => f.name).join(' and ')}…`);
        if (!window.GameFile || typeof GameFile.readPicked !== 'function') {
          throw new Error('The game disc reader did not load.');
        }
        picked = await GameFile.readPicked(list, status);
      }
      if (state.picks !== pick) return;
      const archive = picked.archive;
      const exe = picked.exe;
      const stored = archive.stored || archive.bytes;
      const from = picked.disc ? picked.disc.name : (archive.from || '');
      let bytes = archive.bytes;
      let sha = archive.sha;
      let expanded = !!archive.expanded;
      let directory = archive.directory || null;
      if (!sha) {
        sha = await sha256(stored);
        if (BustPackage.isCompressedArchive(stored)) {
          if (!window.LocalBust2) throw new Error('The compressed BUST2.BIN reader did not load.');
          status(`Expanding compressed ${archive.name}…`);
          const opened = await window.LocalBust2.open(stored);
          if (opened.compressed) {
            bytes = await window.LocalBust2.expand(opened);
            expanded = true;
            directory = opened.entries;
          }
        }
      }
      if (!state.hostedCatalog && !state.hostedChecked) {
        const pointer = await LocalSource.fetchJson('data/ce/current.json', u => fetch(u, { cache: 'no-cache' }));
        if (pointer) {
          const base = pointer.folder + '/';
          const manifest = await (await fetch(base + 'manifest.json')).json();
          const catalog = await (await fetch(base + manifest.catalog)).json();
          state.hostedChecked = true;
          state.hostedDataBase = base;
          state.hostedManifest = manifest;
          state.hostedCatalog = catalog;
        } else {
          state.hostedChecked = true;
        }
      }
      if (state.picks !== pick) return;
      const chosen = LocalSource.chooseCatalog({ bytes, sha, exe: exe ? exe.bytes : null, hosted: state.hostedCatalog, directory });
      if (chosen.origin === 'need-exe') {
        status('Choose your game disc (.bin) to continue.', 'error');
        return;
      }
      if (restored) state.fileId = restored.id || null;
      state.disc = picked.disc || null;   // the disc file itself: the Play tab reads its songs from it
      state.access = window.DiscAccess ? DiscAccess.of({ archive: stored, exe }) : null;
      const useHostedMeta = chosen.origin !== 'disc';
      useData(bytes, sha, chosen.catalog, useHostedMeta ? state.hostedManifest : null, useHostedMeta ? state.hostedDataBase : null, archive.name, expanded, archive.size, exe ? exe.bytes : null, directory);
      if (!restored && window.GameFile && typeof GameFile.save === 'function') {
        GameFile.save({
          name: from ? 'BUST2.BIN' : archive.name,
          from,
          bytes: stored,
          exe: exe ? { name: exe.name, bytes: exe.bytes } : null,
          discSha: null
        }).then(id => { if (state.picks === pick) state.fileId = id || null; })
          .catch(() => {});
      }
      const discMsg = `Read ${chosen.catalog.characters.length} dancers from your disc files.`;
      if (expanded && chosen.origin === 'disc') {
        status(`${discMsg} ${EXPANDED_EXPORT_MSG}`, 'warn');
      } else if (expanded) {
        status(EXPANDED_EXPORT_MSG, 'warn');
      } else if (chosen.origin === 'disc') {
        status(discMsg, 'ok');
      } else if (chosen.origin === 'hosted-mismatch') {
        const hSha = chosen.catalog.build && chosen.catalog.build.bust2_bin_sha256;
        status(`${archive.name} differs from the build this catalog describes${hSha ? ` (${hSha.slice(0, 12)}…)` : ''}. Rows and slot maps may not match it.`, 'warn');
      }
    } catch (e) {
      if (state.picks === pick) status(e.message, 'error');
    } finally {
      if (state.picks === pick) setBusy(false);
    }
  }
  function useData(bytes, sha, catalog, manifest, dataBase, source, expanded = false, sourceBytes = bytes.length, exe = null, directory = null) {
    state.rows = readRows(bytes);
    if (window.DiscAccess) { DiscAccess.use(state.access); DiscAccess.show($('readOnlyNote')); }
    $('loadEdits').disabled = !!readOnlyReason();
    state.bytes = bytes; state.sha = sha; state.catalog = catalog; state.manifest = manifest;
    state.dataBase = dataBase; state.source = source; state.expanded = !!expanded; state.sourceBytes = sourceBytes;
    state.exe = exe; state.directory = directory; state.engineTables = null; state.engineError = null;
    state.guard = window.ExportGuard ? ExportGuard.create({ bust2: bytes, exe }) : null;
    bankCache.clear();
    state.edits = loadStoredEdits();
    updateEditSummary();
    $('dataSummary').innerHTML =
      `<strong>${escape(source)}</strong><br>BUST2.BIN · ${fmt(bytes.length)} bytes · ${state.rows.length} archive rows` +
      (state.expanded ? ' · expanded from compressed disc copy (view and extract only)' : '') + '<br>' +
      `SHA-256 <code>${sha.slice(0, 16)}…</code>` + (catalog.missing || []).map(m => `<br>${escape(m)}`).join('');
    const n = catalog.characters.length + Object.values(state.packChars).reduce((a, l) => a + l.length, 0);
    status(`Game data ready. ${n} dancers available.`, 'ok');
    emit('archive');
    if (state.character && state.game === 'bag2') { renderCharacters(); loadActor(); }
    maybeApplyLink();
  }
  async function loadPacks() {
    try {
      const index = await LocalSource.fetchJson('data/packs/index.json', u => fetch(u, { cache: 'no-cache' }));
      if (!index) {
        state.packsUnavailable = true;
        if (state.game !== 'bag2') {
          $('gameNote').textContent = NOT_INCLUDED_MSG;
          renderCharacters();
        }
        return;
      }
      buildPackCharacters(index);
      if (state.game !== 'bag2') renderCharacters();
      maybeApplyLink();
    } catch (e) {
      $('gameNote').textContent = `The Bust a Groove and Dance Summit dancers could not be loaded: ${e.message}`;
    }
  }
  /* Shareable links: ?game=<bag1|bag2|ds2001>&dancer=<id>&costume=<n>&side=<1|2>&clip=<slot>|request=<n>
     &frame=<n>&yaw=<deg>&pitch=<deg>. The link is applied once the data its game needs has arrived. */
  let linkApplied = false;
  async function maybeApplyLink() {
    const q = new URLSearchParams(location.search), num = k => (q.has(k) && q.get(k) !== '' ? Number(q.get(k)) : null);
    const game = ['bag1', 'bag2', 'ds2001'].includes(q.get('game')) ? q.get('game') : 'bag2';
    if (linkApplied || !state.catalog || (game !== 'bag2' && !state.packChars[game])) return;
    linkApplied = true;
    if (num('costume') != null) state.costume = Math.max(0, num('costume'));
    if (num('side') != null) { state.side = num('side') === 2 ? 1 : 0; $('side').value = state.side; }
    const fallback = game === 'bag2' ? 0 : null;
    state.game = game;
    renderCharacters();
    const list = charactersOf(game);
    const want = q.get('dancer') ?? fallback;
    const c = list.find(x => String(x.id) === String(want)) || list[0];
    setGame(game, { select: false });
    await selectCharacter(c.id);
    let slot = num('clip');
    if (slot == null && num('request') != null) {
      const m = (state.moves || []).find(x => x.request === num('request'));
      if (m) slot = m.slot;
      else status(`This dancer has no clip mapped for request ${num('request')}.`, 'warn');
    }
    if (slot != null && slot < state.clips.length) selectClip(slot);
    if (num('frame') != null && state.decoded) {
      stop(); state.frame = Math.max(0, Math.min(state.decoded.frames - 1, num('frame')));
      showPose(state.decoded, state.frame, false); updateTransport();
    }
    if (num('yaw') != null || num('pitch') != null) viewport.setCamera(num('yaw') ?? viewport.yaw, num('pitch') ?? viewport.pitch);
  }
  function currentLink() {
    const u = new URL(location.href.split('?')[0]);
    u.searchParams.set('game', state.game);
    if (state.character) u.searchParams.set('dancer', state.character.id);
    u.searchParams.set('costume', state.costume);
    if (state.game === 'bag2') u.searchParams.set('side', state.side + 1);
    if (state.clip != null) u.searchParams.set('clip', state.clip);
    if (state.decoded) u.searchParams.set('frame', Math.floor(state.frame));
    u.searchParams.set('yaw', Math.round(viewport.yaw));
    return u.toString();
  }
  function setBusy(busy) {
    for (const id of ['loadHosted', 'ownFile']) $(id).disabled = busy;
  }

  /* ------------------------------------------------------------------ dancer list */
  function escape(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  /* Games: Bust a Groove 2 comes from the CE archive (catalog.json); Bust a Groove and Dance Summit 2001
     come from israelocker's converted viewer packs (data/packs/index.json). Pack dancers are shaped like
     catalog characters (versions as costumes), so the lists, moves and playback below are shared. */
  const GAME_NOTES = {
    bag2: 'Read straight from the CE game archive. Moves can be changed and downloaded in BUST2.BIN.',
    bag1: 'Converted to BAG2 format by israelocker for viewing. Clips follow the BAG2 slot layout; names are the BAG2 roles of each slot. View only.',
    ds2001: 'Converted from the PS2 game to BAG2 format by israelocker for viewing, mirrored to BAG2 handedness. Clips follow the BAG2 slot layout. View only.'
  };
  function charactersOf(game) { return game === 'bag2' ? (state.catalog ? state.catalog.characters : []) : (state.packChars[game] || []); }
  function genericMoves(bankCount, choreoCount) {
    // BAG2 slot roles for converted banks: game request -> slot (global table), named after Heat's moves.
    const out = [], ref = state.catalog && state.catalog.characters.find(c => c.id === 0);
    const byRequest = new Map(((ref && ref.costumes[0].moves) || []).map(m => [m.request, m]));
    for (const [req, slot] of Object.entries((state.catalog && state.catalog.request_slot) || {})) {
      const m = byRequest.get(Number(req));
      if (m && slot < bankCount) out.push({ slot, role: m.role, label: m.label, request: Number(req) });
    }
    for (let i = 0; i < choreoCount; i++) out.push({ slot: bankCount + i, role: 'Fever choreography', label: `FEVER choreography ${i + 1}`, request: null });
    return out.sort((a, b) => a.slot - b.slot);
  }
  function buildPackCharacters(index) {
    state.packChars = {};
    for (const g of index.games) {
      const chars = [];
      if (g.game === 'bag1') {
        const bySlug = new Map();
        for (const d of g.dancers) {
          if (!bySlug.has(d.slug)) bySlug.set(d.slug, { id: `bag1:${d.slug}`, name: d.name, origin: 'pack', group: d.group, costumes: [] });
          bySlug.get(d.slug).costumes.push({ label: d.version, slot_map: d.slot_map, pack: d });
        }
        chars.push(...bySlug.values());
      } else {
        for (const d of g.dancers) chars.push({ id: d.key, name: d.name, origin: 'pack', group: d.group, costumes: [{ label: d.version, slot_map: d.slot_map, pack: d }] });
      }
      state.packChars[g.game] = chars;
    }
  }
  function setGame(game, opts = {}) {
    state.game = game;
    for (const b of document.querySelectorAll('.game-tabs button')) b.setAttribute('aria-selected', String(b.dataset.game === game));
    const missingPack = game !== 'bag2' && state.packsUnavailable;
    $('gameNote').textContent = missingPack ? NOT_INCLUDED_MSG : (GAME_NOTES[game] || '');
    $('costumeLabel').textContent = game === 'bag2' ? 'Costume' : game === 'bag1' ? 'Version' : 'Team';
    $('sideWrap').hidden = game !== 'bag2';
    $('costumeWrap').hidden = game === 'ds2001';
    state.side = game === 'bag2' ? Number($('side').value) : 0;
    renderCharacters();
    syncEditBox();
    if (opts.select === false) return;
    const list = charactersOf(game);
    if (!list.length) {
      if (!missingPack) status(game === 'bag2' ? (state.hostedChecked && !state.hostedCatalog ? 'Open your game disc (.bin).' : 'The CE game data is still loading.') : 'The converted dancers for this game are still loading.', 'warn');
      return;
    }
    selectCharacter(opts.dancer != null && list.some(c => String(c.id) === String(opts.dancer)) ? opts.dancer : list[0].id);
  }
  function renderCharacters() {
    const q = $('search').value.trim().toLowerCase();
    const list = $('characters');
    list.innerHTML = '';
    if (state.game !== 'bag2' && state.packsUnavailable) {
      list.innerHTML = `<p class="small">${NOT_INCLUDED_MSG}</p>`;
      $('characterSelect').innerHTML = `<option value="">${NOT_INCLUDED_MSG}</option>`;
      return;
    }
    const chars = charactersOf(state.game).filter(c => c.name.toLowerCase().includes(q) || (c.group || '').toLowerCase().includes(q));
    const groupOf = c => (state.game === 'bag2' ? (c.origin === 'retail' ? 'Bust a Groove 2' : 'Community Edition additions') : c.group);
    let last = null;
    for (const c of chars) {
      const g = groupOf(c);
      if (g !== last) { const h = document.createElement('p'); h.className = 'list-group'; h.textContent = g; list.appendChild(h); last = g; }
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = c.name; b.dataset.id = c.id;
      b.setAttribute('aria-pressed', String(!!state.character && String(state.character.id) === String(c.id)));
      if (!c.costumes.some(k => k.slot_map)) b.title = 'Animation mapping not derived yet: rest pose only';
      b.addEventListener('click', () => selectCharacter(c.id));
      list.appendChild(b);
    }
    const sel = $('characterSelect');
    sel.innerHTML = charactersOf(state.game).map(c => `<option value="${escape(c.id)}">${escape(c.name)}${state.game === 'ds2001' ? ' · ' + escape(c.group) : ''}</option>`).join('');
    if (state.character) sel.value = String(state.character.id);
  }
  function selectCharacter(id) {
    state.character = charactersOf(state.game).find(c => String(c.id) === String(id));
    if (!state.character) return;
    state.costume = Math.max(0, Math.min(state.costume, state.character.costumes.length - 1));
    $('costume').innerHTML = state.character.costumes.map((k, i) => `<option value="${i}">${escape(k.label)}</option>`).join('');
    $('costume').value = state.costume;
    for (const b of $('characters').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.id === String(state.character.id)));
    $('characterSelect').value = String(state.character.id);
    return loadActor();
  }

  /* ------------------------------------------------------------------ actor */
  function dfsChildren(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (String.fromCharCode(...b.subarray(0, 4)) !== 'DFS_') throw new Error('The dancer pack is not a DFS_ container.');
    const n = v.getUint32(4, true), out = [];
    for (let k = 0; k < n; k++) { const o = v.getUint32(8 + 8 * k, true), s = v.getUint32(12 + 8 * k, true); out.push(b.subarray(o, o + s)); }
    return out;
  }
  const packCache = new Map();
  async function packBytes(d) {
    if (packCache.has(d.key)) return packCache.get(d.key);
    const resp = await fetch(d.file);
    if (!resp.ok) throw new Error(`Could not download ${d.name} (HTTP ${resp.status}).`);
    const raw = await gunzip(await resp.arrayBuffer());
    if (raw.length !== d.bytes || await sha256(raw) !== d.sha256) throw new Error(`${d.name}'s pack failed its checksum.`);
    // Each dancer is a .bust (Bust a Groove) or .bust3 (Dance Summit 2001) package holding the converted DFS_.
    let payload = raw;
    if (window.BustPackage && BustPackage.isPackage(raw)) {
      const pkg = await BustPackage.unpack(raw);
      payload = new Uint8Array(pkg.payload);
    }
    if (packCache.size > 24) packCache.delete(packCache.keys().next().value);
    packCache.set(d.key, payload);
    return payload;
  }
  function describeModel(model) {
    const meshes = model.nodes.filter(n => n && n.mesh), prims = meshes.reduce((a, n) => a + n.mesh.primitives.length, 0);
    return `${model.nodes.length}, ${meshes.length} with meshes, ${fmt(prims)} polygons`;
  }
  let loadToken = 0;
  async function loadActor() {
    stop();
    const token = ++loadToken;
    const ch = state.character, cos = ch.costumes[state.costume];
    try {
      let details;
      if (cos.pack) {
        const d = cos.pack;
        status(`Loading ${ch.name} (${d.version})…`);
        const kids = dfsChildren(await packBytes(d));
        if (token !== loadToken) return;
        const model = BAG2Model.parseModel(kids[d.children.model], { allowZeroPadding: true });
        const tims = d.textures.map(k => BAG2Model.parseTim(kids[k]));
        const bank = BAG2Motion.animList(kids[d.children.motions]);
        const choreo = d.children.choreography != null ? BAG2Motion.animList(kids[d.children.choreography]) : [];
        state.clips = bank.concat(choreo);
        state.moves = genericMoves(bank.length, choreo.length);
        state.actor = { model, tims, slotMap: cos.slot_map, pack: d };
        details = [['Source', `${d.version}, converted pack (${fmt(d.gzip_bytes)} bytes)`], ['Nodes', describeModel(model)],
          ['Clips', `${bank.length} in the BAG2 slot layout` + (choreo.length ? ` + ${choreo.length} Fever choreography` : '')],
          ['Bone map', 'From the conversion (meta.json)'],
          ['Origin', Object.values(d.source_inputs || {}).filter(v => typeof v === 'string' && !/^[0-9a-f]{64}$/.test(v)).join(', ') || d.slug]];
        status(`${ch.name} ready.`, 'ok');
      } else {
        const side = cos.sides[state.side];
        const modelKids = children(side.model_row);
        const overlayKids = children(side.overlay_row);
        const tims = side.textures.map(k => BAG2Model.parseTim(overlayKids[k]));
        const model = BAG2Model.parseModel(modelKids[0], { allowZeroPadding: true });
        state.clips = BAG2Motion.animList(editedBank(ch.id, state.costume, side.model_row));
        // CE ports index clips by BAG2 slot (their overlays fill a clip-per-BAG2-index table), so they
        // get the BAG2 slot-role names; retail dancers keep their own frame-checked tables.
        state.moves = cos.moves && cos.moves.length ? cos.moves : genericMoves(state.clips.length, 0);
        state.actor = { model, tims, slotMap: cos.slot_map, ground: cos.ground, companion: cos.companion, modelRow: side.model_row, overlayRow: side.overlay_row };
        try {
          state.actor.effect = BAG2Effects.loadAssets(ch.id, modelKids, tims, children, BAG2Model);
        } catch (e) {
          state.actor.effectError = e.message;
        }
        details = [['Model row', `${side.model_row} (child 0 model, child 1 motions)`],
          ['Texture row', `${side.overlay_row} (children ${side.textures.join(', ')})`],
          ['Nodes', describeModel(model)], ['Clips', `${state.clips.length}`],
          ['Bone map', !cos.slot_map ? 'Not derived yet: rest pose only'
            : /CE port/.test(cos.slot_map_source || '') ? "From the port's BAG1 track table (the one its code compiles)"
            : 'Replayed from the character code (exact)'],
          ['Clip names', cos.moves && cos.moves.length ? "This dancer's own motion tables" : 'BAG2 slot roles (the port uses the BAG2 slot layout)']];
      }
      $('dancerDetails').innerHTML = details.map(([k, v]) => `<div><b>${k}</b><span>${escape(v)}</span></div>`).join('');
      $('mapNotice').hidden = !!cos.slot_map;
      $('exportModel').disabled = !!cos.pack;
      renderMoves();
      renderEditPanel();
      extraActors = [];
      setClipEffect(null);
      showPose(null, 0, true);
      selectClip(firstPlayable());
      emit('dancer', state.character);
    } catch (e) {
      if (token !== loadToken) return;
      state.actor = null;
      status(`Could not load ${ch.name}: ${e.message}`, 'error');
    }
  }
  function firstPlayable() {
    const named = state.moves.find(m => m.label === 'WAIT' && state.clips[m.slot] && !BAG2Motion.isEmptyMotion(state.clips[m.slot]));
    if (named) return named.slot;
    return state.clips.findIndex(c => !BAG2Motion.isEmptyMotion(c));
  }

  /* ------------------------------------------------------------------ moves list */
  function moveInfo(slot) { return (state.moves || []).filter(m => m.slot === slot); }
  function clipFrames(clip) {
    if (!clip || BAG2Motion.isEmptyMotion(clip)) return null;
    try { return new DataView(clip.buffer, clip.byteOffset).getUint16(4, true); } catch (e) { return null; }
  }
  function moveButton(slot, label, sub, request) {
    const clip = state.clips[slot], frames = clipFrames(clip), empty = frames == null;
    const change = state.game === 'bag2' ? changedSlots().get(slot) : null;
    const b = document.createElement('button');
    b.type = 'button'; b.disabled = empty; b.dataset.slot = slot;
    if (change) b.classList.add('changed');
    const meta = [request != null ? `req ${request}` : '', sub].filter(Boolean).join(' · ');
    b.innerHTML = `<span class="slot">${String(slot).padStart(3, '0')}</span><span class="name">${escape(label)}<small>${escape(meta)}${change ? `${meta ? ' · ' : ''}<em>${escape(change)}</em>` : ''}</small></span><span class="frames">${empty ? '' : frames + ' f'}</span>`;
    b.setAttribute('aria-pressed', String(state.clip === slot));
    b.addEventListener('click', () => selectClip(slot));
    return b;
  }
  function renderMoves() {
    const q = $('moveSearch').value.trim().toLowerCase();
    const moves = state.moves || [];
    const roles = [...new Set(moves.map(m => m.role))];
    const current = $('role').value;
    $('role').innerHTML = '<option value="">All clips</option>' + roles.map(r => `<option>${escape(r)}</option>`).join('');
    $('role').value = roles.includes(current) ? current : '';
    const role = $('role').value;
    const byRole = (document.querySelector('input[name=moveView]:checked') || {}).value !== 'slot';
    const match = (slot, label, r, req) => !q || `${slot} ${label} ${r} ${req ?? ''}`.toLowerCase().includes(q);
    const list = $('moves');
    list.innerHTML = '';
    if (byRole) {
      // His Moves tab: dancer -> role -> move, with request, slot and frames.
      const labelled = new Set(moves.map(m => m.slot));
      const groups = roles.filter(r => !role || r === role).map(r => [r, moves.filter(m => m.role === r)]);
      if (!role) {
        const other = state.clips.map((c, s) => s).filter(s => !labelled.has(s) && clipFrames(state.clips[s]) != null);
        if (other.length) groups.push(['Other clips', other.map(s => ({ slot: s, label: 'Unlabelled clip', role: 'Other clips', request: null }))]);
      }
      for (const [r, ms] of groups) {
        const items = ms.filter(m => match(m.slot, m.label, r, m.request));
        if (!items.length) continue;
        const det = document.createElement('details');
        det.open = !!(q || role || items.some(m => m.slot === state.clip) || groups.length <= 3);
        det.innerHTML = `<summary>${escape(r)} <span class="count">${items.length}</span></summary>`;
        for (const m of items) det.appendChild(moveButton(m.slot, m.label, '', m.request));
        list.appendChild(det);
      }
    } else {
      state.clips.forEach((clip, slot) => {
        const names = moveInfo(slot);
        if (role && !names.some(m => m.role === role)) return;
        const empty = clipFrames(clip) == null;
        const text = names.length ? names.map(m => m.label).join(' / ') : (empty ? 'Empty slot' : 'Unlabelled clip');
        const roleText = [...new Set(names.map(m => m.role))].join(', ');
        if (!match(slot, text, roleText, names.map(m => m.request).join(' '))) return;
        list.appendChild(moveButton(slot, text, roleText, names.length ? names.map(m => m.request).filter(x => x != null).join(', ') || null : null));
      });
    }
    if (!list.children.length) list.innerHTML = '<p class="small">No clips match.</p>';
  }
  function selectClip(slot) {
    stop();
    playbackHook = null;
    if (slot < 0 || slot == null) {
      state.clip = null; state.decoded = null;
      setClipEffect(null);
      showPose(null, 0, false);
      updateTransport();
      return;
    }
    try {
      state.clip = slot;
      state.decoded = BAG2Motion.decode(state.clips[slot]);
      state.frame = 0;
      for (const b of $('moves').querySelectorAll('button')) {
        const on = Number(b.dataset.slot) === slot;
        b.setAttribute('aria-pressed', String(on));
        if (on) {
          const det = b.closest('details');
          if (det) det.open = true;
          const list = $('moves'), top = b.offsetTop - list.offsetTop;
          if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - b.offsetHeight) list.scrollTop = Math.max(0, top - 40);
        }
      }
      const names = moveInfo(slot);
      $('clipTitle').textContent = `Clip ${slot}` + (names.length ? ` · ${names.map(m => m.label).join(' / ')}` : '');
      $('clipMeta').textContent = `${state.decoded.frames} frames, one key every ${state.decoded.step} frames, ${state.decoded.bones.length} animated bones` +
        (names.length ? ` · request ${names.map(m => m.request).join(', ')}` : '');
      setClipEffect(state.decoded, names.map(m => m.request));
      $('frame').max = Math.max(0, state.decoded.frames - 1);
      $('exportClip').disabled = state.game !== 'bag2';
      state.preview = null;
      renderEditTarget();
      showPose(state.decoded, 0, false);
      if (state.actor.slotMap) play();
      emit('clip', slot);
    } catch (e) {
      status(`Clip ${slot} could not be decoded: ${e.message}`, 'error');
    }
    updateTransport();
  }

  /* ------------------------------------------------------------------ posing + playback */
  function setClipEffect(decoded, requests = []) {
    effectPreview = state.game === 'bag2' ? BAG2Effects.createPreview(state.actor, decoded, state.side) : null;
    const label = $('clipEffect');
    const events = BAG2Effects.launches(decoded);
    let text = '', title = '';
    if (state.game === 'bag2' && events.length) {
      const frames = [...new Set(events.map(e => e.frame))].join(', ');
      if (effectPreview) {
        const {profile} = state.actor.effect;
        text = ` · Attack effect: ${profile.name}`;
        title = [`Launch events at clip frames ${frames}.`,
          effectPreview.target ? 'Opponent-directed effects aim at a fixed preview target.' : '',
          'Effect timing is limited to the clip.', profile.note].filter(Boolean).join(' ');
      } else {
        text = ' · Attack effect unavailable';
        title = `Launch events at clip frames ${frames}. ${state.actor?.effectError || 'This dancer’s attack drawing has not been verified for the viewer.'}`;
      }
    } else if (requests.includes(110)) {
      text = ' · No attack event';
      title = 'This clip has no attack-launch event.';
    } else if (state.game === 'bag2' && requests.some(r => r === 172 || (r >= 200 && r <= 204))) {
      text = ' · Match effect';
      title = 'The game starts counter rings and hit particles from the match result and attacking dancer. This clip only contains the reaction animation.';
    } else if (state.game === 'bag2' && requests.some(r => r === 170 || r === 171)) {
      text = ' · No clip effect';
      title = 'This defense clip does not launch an effect.';
    }
    label.hidden = !text;
    label.textContent = text;
    label.title = title;
  }

  function displayFrame(f) {
    const d = state.decoded;
    if (!d) return f;
    if (f >= d.frames - 1) return d.frames - 1;
    const k = state.fps60 ? 2 : 1;                           // poses per clip frame: 30 fps = 1, 60 fps = 2
    return Math.floor(f * k) / k;
  }
  // A lowered dancer's shoes can stand below the rest pose, so the camera frame also takes in the start of the first clip.
  function standingPose(a) {
    if (!a.ground || !a.slotMap) return [];
    try {
      const motion = BAG2Pose.sampleMotion(BAG2Motion.decode(state.clips[firstPlayable()]), 0);
      return [BAG2Pose.worldMeshes(a.model, BAG2Pose.poseModel(a.model, motion, a.slotMap, BAG2Pose.DEFAULT_PLAYER_SCALE, null, { ground: a.ground }))];
    } catch { return []; }
  }
  function showPose(decoded, frame, resetBounds) {
    const a = state.actor;
    if (!a) return;
    let poses;
    const sampledFrame = displayFrame(frame);
    const preview = decoded ? effectPreview : null;
    try {
      if (preview) poses = preview.posesAt(sampledFrame);
      else {
        const motion = decoded && a.slotMap ? BAG2Pose.sampleMotion(decoded, sampledFrame) : null;
        poses = BAG2Pose.poseModel(a.model, motion, motion ? a.slotMap : null, BAG2Pose.DEFAULT_PLAYER_SCALE, null, { ground: a.ground });
      }
    } catch (e) {
      status(`Pose error at frame ${frame.toFixed(1)}: ${e.message}`, 'error');
      stop();
      return;
    }
    const world = BAG2Pose.worldMeshes(a.model, poses);
    const actors = [{ model: a.model, world, tims: a.tims }];
    const effects = preview?.at(sampledFrame, poses);
    for (const prop of effects?.models || []) {
      const model = a.effect.prop;
      const placement = {translation: prop.translation, rotation: BAG2Pose.rotation(prop.angles)};
      const world = BAG2Pose.worldMeshes(model, BAG2Pose.poseModel(model, null, null, prop.scale, null,
        {placement, angles: prop.nodeAngles}));
      actors.push({model, world, tims: a.tims, effect: true});
    }
    for (const x of extraActors) {
      try {
        const f = x.frame != null ? x.frame : displayFrame(frame);
        const m = x.decoded && x.slotMap ? BAG2Pose.sampleMotion(x.decoded, Math.min(f, x.decoded.frames - 1)) : null;
        const w = BAG2Pose.worldMeshes(x.model, BAG2Pose.poseModel(x.model, m, m ? x.slotMap : null, x.scale || BAG2Pose.DEFAULT_PLAYER_SCALE, null, { ground: x.ground }));
        if (x.offset) for (const p of w.positions.values()) for (let i = 0; i < p.length; i += 3) { p[i] += x.offset[0]; p[i + 1] += x.offset[1]; p[i + 2] += x.offset[2]; }
        actors.push({ model: x.model, world: w, tims: x.tims });
      } catch (e) { console.warn('extra actor', e); }
    }
    viewport.setActors(actors, {resetBounds, sprites: effects?.sprites, effectTarget: preview?.target,
      frameWith: resetBounds ? standingPose(a) : []});
    emit('frame', { frame, decoded });
  }
  let playbackFrame = 0;
  let themeLocked = false;
  function showThemeBpm(bpm) {
    themeLocked = true;
    const text = bpm.toFixed(1);
    if ($('bpm').value !== text) $('bpm').value = text;
  }
  function clearThemeBpm() {
    if (!themeLocked) return;
    themeLocked = false;
    $('bpm').value = state.bpm;
  }
  function tick(now) {
    playbackFrame = 0;
    if (!state.playing) return;
    const dt = Math.max(0, Math.min(0.1, (now - state.last) / 1000));
    state.last = now;
    const d = state.decoded;
    let ended = false;
    if (playbackHook?.position) {
      clearThemeBpm();
      state.frame = playbackHook.position(now);
    } else {
      const clock = window.ThemeSync ? ThemeSync.clock() : null;
      const loop = playbackHook ? playbackHook.loop : state.loop;
      if (clock) {
        showThemeBpm(clock.bpm);
        if (loop) state.frame = ThemeSync.loopFrame(clock.beats, clipBars(d) * 4, d.frames);
        else state.frame += dt * clipRate(d, clock.bpm);
      } else {
        clearThemeBpm();
        state.frame += dt * clipRate(d, state.bpm);
      }
      if (!loop && state.frame > d.frames - 1) {
        state.frame = d.frames - 1; state.playing = false; ended = true;
        clearThemeBpm();
      } else if (loop && !clock && state.frame > d.frames - 1) {
        state.frame %= Math.max(1, d.frames - 1);
      }
    }
    showPose(d, state.frame, false);
    updateTransport();
    if (ended && playbackHook && playbackHook.onEnd) { const h = playbackHook; playbackHook = null; h.onEnd(); return; }
    if (state.playing && !playbackFrame) playbackFrame = requestAnimationFrame(tick);
  }
  function play() {
    if (!state.decoded || !state.actor || !state.actor.slotMap) return;
    if (state.frame >= state.decoded.frames - 1) state.frame = 0;
    state.playing = true; state.last = performance.now();
    if (!playbackFrame) playbackFrame = requestAnimationFrame(tick);
    updateTransport();
  }
  function stop() {
    state.playing = false;
    if (playbackFrame) cancelAnimationFrame(playbackFrame);
    playbackFrame = 0;
    clearThemeBpm();
    updateTransport();
  }
  function updateTransport() {
    const d = state.decoded, ok = !!(d && state.actor && state.actor.slotMap);
    $('play').disabled = $('frame').disabled = !ok || !!playbackHook?.position;
    $('play').textContent = state.playing ? 'Pause' : 'Play';
    if (d) {
      $('frame').value = Math.floor(state.frame);
      $('frameReadout').textContent = `Frame ${Math.floor(displayFrame(state.frame))} / ${d.frames - 1}`;
    } else $('frameReadout').textContent = 'No clip selected';
  }

  /* ------------------------------------------------------------------ move changes
     Steps per dancer costume ("<id>:<costume>"), always replayed on the ORIGINAL banks of the open
     archive by BAG2MotionEdit.applyAssignments: [{type:'copy', slot, index, source:key|null}
     | {type:'swap', a, b}]. Banks never grow (CE policy), so every edited archive row keeps its size. */
  const bankCache = new Map();
  // Why the open disc cannot be changed, or '' when it can (disc-access.js).
  const readOnlyReason = () => (state.access && !state.access.editable ? state.access.reason : '');
  const editable = () => !!window.BAG2MotionEdit && !readOnlyReason();
  const costumeKey = (id, ci) => `${id}:${ci}`;
  function dancerByKey(key) {
    const [id, ci] = key.split(':').map(Number);
    const ch = state.catalog.characters.find(c => c.id === id);
    return ch && ch.costumes[ci] ? { ch, ci, cos: ch.costumes[ci] } : null;
  }
  function originalBank(row) { return children(row)[1]; }
  function bankSourceFor(key) {
    if (bankCache.has(key)) return bankCache.get(key);
    const d = dancerByKey(key);
    if (!d) throw new Error(`Unknown dancer costume ${key}.`);
    const row = d.cos.sides[0].model_row, kids = children(row);
    const src = BAG2MotionEdit.bankSource({ label: `${d.ch.name} · ${d.cos.label}`, bank: kids[1], model: kids[0], slotMap: d.cos.slot_map });
    bankCache.set(key, src);
    return src;
  }
  function sourcesFor(steps) {
    const m = new Map();
    for (const s of steps) if ((s.type === 'copy' || s.type === 'trim') && s.source) m.set(s.source, bankSourceFor(s.source));
    return m;
  }
  function editedBank(id, ci, row) {
    const steps = state.edits[costumeKey(id, ci)];
    const bank = originalBank(row);
    if (!steps || !steps.length || !editable()) return bank;
    return BAG2MotionEdit.applyAssignments(bank, steps, sourcesFor(steps));
  }
  function currentKey() { return state.character ? costumeKey(state.character.id, state.costume) : null; }
  function stepText(s) {
    if (s.type === 'swap') return `Slot ${s.a} and slot ${s.b} swapped`;
    if (s.type === 'trim') {
      const who = s.source && dancerByKey(s.source) ? `${dancerByKey(s.source).ch.name} (${dancerByKey(s.source).cos.label}) clip ${s.index}` : `clip ${s.index}`;
      return `Slot ${s.slot} ← ${who} trimmed to frames ${s.start}–${s.end}${s.recentre === false ? '' : ', start recentred'}`;
    }
    const from = s.source ? (dancerByKey(s.source) ? `${dancerByKey(s.source).ch.name} (${dancerByKey(s.source).cos.label}) clip ${s.index}` : s.source) : `clip ${s.index}`;
    return `Slot ${s.slot} ← copy of ${from}`;
  }
  function changedSlots() {
    const out = new Map(), steps = state.edits[currentKey()] || [];
    for (const s of steps) {
      if (s.type === 'swap') { out.set(s.a, `swapped with ${s.b}`); out.set(s.b, `swapped with ${s.a}`); }
      else if (s.type === 'trim') out.set(s.slot, `trimmed ${s.source && dancerByKey(s.source) ? dancerByKey(s.source).ch.name + ' ' : ''}${s.index} (${s.start}–${s.end})`);
      else out.set(s.slot, s.source ? `copy from ${dancerByKey(s.source) ? dancerByKey(s.source).ch.name : s.source} ${s.index}` : `copy of ${s.index}`);
    }
    return out;
  }
  function storageKey() { return `bag2ce-move-viewer-edits:${state.sha}`; }
  function loadStoredEdits() {
    if (readOnlyReason()) return {};
    try { return JSON.parse(localStorage.getItem(storageKey()) || '{}') || {}; } catch (e) { return {}; }
  }
  function storeEdits() {
    if (readOnlyReason()) { state.edits = {}; updateEditSummary(); return; }
    try {
      const clean = Object.fromEntries(Object.entries(state.edits).filter(([, v]) => v && v.length));
      state.edits = clean;
      localStorage.setItem(storageKey(), JSON.stringify(clean));
    } catch (e) { /* storage may be unavailable; edits stay for this visit */ }
    updateEditSummary();
  }
  function editCount() { return Object.values(state.edits).reduce((a, v) => a + v.length, 0); }
  function updateDownloadButtons() {
    const hasData = !!state.bytes;
    const n = editCount();
    const refused = state.expanded;
    const reason = refused ? EXPANDED_EXPORT_MSG : '';
    $('download').disabled = !hasData || refused || exporting;
    $('download').title = reason;
    const modBtn = $('downloadMod');
    if (modBtn) {
      modBtn.disabled = !hasData || refused || !n || exporting;
      modBtn.title = reason;
    }
    $('saveEdits').disabled = !n || !hasData || exporting;
  }
  function setExporting(busy) {
    exporting = busy;
    updateDownloadButtons();
  }
  function updateEditSummary() {
    const n = editCount(), dancers = Object.keys(state.edits).length;
    $('editSummary').textContent = n ? `${n} move change${n === 1 ? '' : 's'} across ${dancers} costume${dancers === 1 ? '' : 's'}, saved in this browser.${state.expanded ? ' Full BUST2.BIN download is disabled for expanded disc copies; save edits to JSON instead.' : ' The download includes them.'}` : 'No move changes yet.';
    $('download').textContent = n ? `Download BUST2.BIN (${n} change${n === 1 ? '' : 's'})` : 'Download BUST2.BIN';
    updateDownloadButtons();
  }

  function syncEditBox() {
    const box = $('editBox');
    if (!box) return;
    box.hidden = state.activeTab !== 'tabMoves' || !editable() || state.game !== 'bag2';
  }
  function renderEditPanel() {
    const box = $('editBox');
    if (!editable() || state.game !== 'bag2') { box.hidden = true; return; }
    const cos = state.character.costumes[state.costume];
    syncEditBox();
    const key = currentKey();
    const target = cos.slot_map ? bankSourceFor(key) : null;
    const options = [`<option value="">${escape(state.character.name)} (${escape(cos.label)}), this bank</option>`];
    for (const ch of state.catalog.characters) {
      ch.costumes.forEach((k, ci) => {
        const other = costumeKey(ch.id, ci);
        if (other === key || !k.slot_map || !target) return;
        let why = [];
        try { why = BAG2MotionEdit.incompatibilities(target, bankSourceFor(other)); } catch (e) { why = [e.message]; }
        if (!why.length) options.push(`<option value="${other}">${escape(ch.name)} (${escape(k.label)})</option>`);
      });
    }
    $('sourceBank').innerHTML = options.join('');
    $('sourceBank').disabled = options.length < 2;
    $('sourceBank').title = options.length < 2 ? 'No other dancer shares this skeleton and bone map.' : '';
    fillSourceClips();
    renderEditList();
    renderEditTarget();
  }
  function sourceLabelFor(key, index) {
    const d = key ? dancerByKey(key) : { cos: state.character.costumes[state.costume] };
    const names = ((d && d.cos.moves) || []).filter(m => m.slot === index).map(m => m.label);
    return names.join(' / ');
  }
  function fillSourceClips() {
    const key = $('sourceBank').value;
    const bank = key ? bankSourceFor(key).bank : originalBank(state.character.costumes[state.costume].sides[state.side].model_row);
    const clips = BAG2Motion.animList(bank);
    $('sourceClip').innerHTML = clips.map((c, i) => {
      const empty = BAG2Motion.isEmptyMotion(c);
      let frames = '';
      if (!empty) frames = ` · ${new DataView(c.buffer, c.byteOffset).getUint16(4, true)} f`;
      const name = sourceLabelFor(key, i);
      return `<option value="${i}"${empty ? ' disabled' : ''}>${String(i).padStart(3, '0')} ${escape(name || (empty ? 'empty' : 'clip'))}${frames}</option>`;
    }).join('');
    $('assignSwap').disabled = !!key;
  }
  function renderEditTarget() {
    if (!state.character) return;
    const names = state.clip != null ? moveInfo(state.clip).map(m => m.label).join(' / ') : '';
    const ok = state.clip != null && !!state.character.costumes[state.costume].slot_map;
    $('editTarget').textContent = state.clip == null ? 'Pick a clip in the Moves list to choose the slot.'
      : `Slot ${state.clip}${names ? ` (${names})` : ''} of ${state.character.name}, ${state.character.costumes[state.costume].label}`;
    for (const id of ['assignCopy', 'previewSource']) $(id).disabled = !ok;
    $('assignSwap').disabled = !ok || !!$('sourceBank').value;
    if (!state.character.costumes[state.costume].slot_map) $('editCheck').textContent = 'This dancer has no derived bone map yet, so its moves cannot be changed here.';
  }
  function renderEditList() {
    const steps = state.edits[currentKey()] || [];
    $('editList').innerHTML = steps.length ? steps.map(s => `<li>${escape(stepText(s))}</li>`).join('') : '<li class="none">No changes.</li>';
    $('undoEdit').disabled = $('clearEdits').disabled = !steps.length;
    const cos = state.character.costumes[state.costume];
    try {
      const orig = originalBank(cos.sides[0].model_row);
      const now = steps.length ? BAG2MotionEdit.applyAssignments(orig, steps, sourcesFor(steps)) : orig;
      const free = BAG2MotionEdit.splitBank(now).tail.length - BAG2MotionEdit.splitBank(orig).tail.length;
      $('editMargin').textContent = `Bank size ${fmt(orig.length)} bytes, unchanged. Room left for longer clips: ${fmt(Math.max(0, free))} bytes.`;
    } catch (e) {
      $('editMargin').textContent = e.message;
    }
  }
  function tryStep(step) {
    if (readOnlyReason()) { $('editCheck').textContent = readOnlyReason(); $('editCheck').dataset.kind = 'error'; return; }
    const key = currentKey(), cos = state.character.costumes[state.costume];
    const steps = (state.edits[key] || []).filter(s => !(step.type === 'copy' && s.type === 'copy' && s.slot === step.slot));
    const next = [...steps, step];
    const notes = [];
    try {
      for (const side of new Set(cos.sides.map(s => s.model_row))) {
        BAG2MotionEdit.applyAssignments(originalBank(side), next, sourcesFor(next));
      }
      if (step.type === 'copy') {
        const target = bankSourceFor(key), source = step.source ? bankSourceFor(step.source) : target;
        if (step.source) {
          const why = BAG2MotionEdit.motionIncompatibility(target, source, step.index);
          if (why) throw new Error(why);
        }
        notes.push(...BAG2MotionEdit.copyWarnings(target, source, step.slot, step.index)
          .filter(w => step.source || !/come from the source bank/.test(w))
          .map(w => w.charAt(0).toUpperCase() + w.slice(1) + '.'));
      }
    } catch (e) {
      const grow = /grows by (\d+)/.exec(e.message);
      const msg = grow ? `Blocked: it does not fit. The bank would grow by ${fmt(Number(grow[1]))} bytes and banks must keep their size. Pick a shorter clip, or make room first by putting shorter clips into other slots.` : `Blocked: ${e.message}`;
      $('editCheck').textContent = msg;
      $('editCheck').dataset.kind = 'error';
      return;
    }
    state.edits[key] = next;
    storeEdits();
    $('editCheck').textContent = (step.type === 'swap' ? 'Swapped. ' : 'Done. ') + notes.join(' ');
    $('editCheck').dataset.kind = 'ok';
    const keep = state.clip;
    loadActor();
    if (keep != null) selectClip(keep);
  }
  function previewSource() {
    const key = $('sourceBank').value, index = Number($('sourceClip').value);
    const bank = key ? bankSourceFor(key).bank : originalBank(state.character.costumes[state.costume].sides[state.side].model_row);
    try {
      stop();
      state.decoded = BAG2Motion.decode(BAG2Motion.animList(bank)[index]);
      state.frame = 0; state.preview = { key, index };
      $('frame').max = Math.max(0, state.decoded.frames - 1);
      $('clipTitle').textContent = `Preview: ${key ? dancerByKey(key).ch.name + ' ' : ''}clip ${index} on slot ${state.clip}`;
      $('clipMeta').textContent = `${state.decoded.frames} frames, one key every ${state.decoded.step} frames. Not applied yet.`;
      setClipEffect(state.decoded);
      showPose(state.decoded, 0, false);
      play();
    } catch (e) {
      $('editCheck').textContent = `Preview failed: ${e.message}`;
    }
  }
  function buildEditedRows() {
    const edits = [];
    const notesByRow = new Map();
    for (const [key, steps] of Object.entries(state.edits)) {
      const d = dancerByKey(key);
      if (!d || !steps.length) continue;
      const note = d.cos.label ? `${d.ch.name} (${d.cos.label}) moves` : `${d.ch.name} moves`;
      const sources = sourcesFor(steps);
      for (const rowIndex of new Set(d.cos.sides.map(s => s.model_row))) {
        edits.push({ row: rowIndex, bank: BAG2MotionEdit.applyAssignments(originalBank(rowIndex), steps, sources) });
        if (!notesByRow.has(rowIndex)) notesByRow.set(rowIndex, new Set());
        notesByRow.get(rowIndex).add(note);
      }
    }
    return BAG2MotionEdit.planPatches(state.bytes, edits).map(patch => ({
      ...patch,
      note: [...(notesByRow.get(patch.row) || [])].join('; ')
    }));
  }
  async function downloadArchive() {
    if (state.expanded) {
      status(EXPANDED_EXPORT_MSG, 'error');
      return;
    }
    if (state.guard && state.guard.locked) { status(state.guard.message, 'warn'); return; }
    if (!state.bytes || exporting) return;
    setExporting(true);
    try {
      const patches = editCount() ? buildEditedRows() : [];
      const parts = patches.length ? BAG2MotionEdit.blobParts(state.bytes, patches) : [state.bytes];
      save(new Blob(parts), 'BUST2.BIN');
      status(patches.length
        ? `Saved BUST2.BIN with ${editCount()} move change(s) in ${patches.length} motion bank(s). Same size and layout as the original; build it into a disc with the CE build workflow.`
        : readOnlyReason() ? `Saved BUST2.BIN (${fmt(state.bytes.length)} bytes, SHA-256 ${state.sha.slice(0, 12)}…).`
        : `Saved BUST2.BIN (${fmt(state.bytes.length)} bytes, SHA-256 ${state.sha.slice(0, 12)}…). Build it into a disc with the CE build workflow.`, 'ok');
    } catch (e) {
      status(`Could not build the edited BUST2.BIN: ${e.message}`, 'error');
    } finally {
      setExporting(false);
    }
  }
  async function downloadModPackage() {
    if (state.expanded) {
      status(EXPANDED_EXPORT_MSG, 'error');
      return;
    }
    const n = editCount();
    if (!state.bytes || !n || exporting) return;
    setExporting(true);
    try {
      if (!window.ModPackage) throw new Error('The mod package builder did not load.');
      const patches = buildEditedRows();
      const entries = patches.map(patch => {
        const entry = { row: patch.row, data: BAG2MotionEdit.patchMember(row(patch.row), 1, patch.bytes) };
        if (patch.note) entry.note = patch.note;
        return entry;
      });
      const name = (($('modName') && $('modName').value) || '').trim() || 'Move changes';
      const author = (($('modAuthor') && $('modAuthor').value) || '').trim();
      const pkg = await ModPackage.fromRows(state.bytes, entries, author ? { name, author } : { name });
      const filename = ModPackage.fileName(name);
      save(pkg.zip, filename, 'application/zip');
      status(`Saved ${filename} ("${name}") with ${n} move change${n === 1 ? '' : 's'}.`, 'ok');
    } catch (e) {
      if (e && Array.isArray(e.problems) && e.problems.length) {
        statusErrors('Could not build the mod package:', e.problems);
      } else {
        status(`Could not build the mod package: ${e.message}`, 'error');
      }
    } finally {
      setExporting(false);
    }
  }
  async function saveEdits() {
    if (!state.bytes || exporting) return;
    setExporting(true);
    try {
      const patches = buildEditedRows();
      const result = await sha256(BAG2MotionEdit.applyPatches(state.bytes, patches));
      const doc = {
        schema: EDIT_SCHEMA, created: new Date().toISOString(), tool: 'BAG Web Tools · 3D Move Viewer',
        base: { filename: 'BUST2.BIN', bytes: state.sourceBytes, sha256: state.sha, compressed: state.expanded },
        // Offsets and checksums of an expanded disc copy describe no file on disk; the steps are enough to redo the edits.
        result: state.expanded ? null : { bytes: state.bytes.length, sha256: result },
        policy: 'Motion banks keep their size; rows and archive layout are unchanged.',
        changes: Object.entries(state.edits).map(([key, steps]) => {
          const d = dancerByKey(key);
          return { dancer: { id: d.ch.id, name: d.ch.name }, costume: { index: d.ci, label: d.cos.label },
            model_rows: [...new Set(d.cos.sides.map(s => s.model_row))],
            steps: steps.map(s => ({ ...s, text: stepText(s) })) };
        }),
        patches: (state.expanded ? [] : patches).map(p => ({ row: p.row, offset: p.offset, bytes: p.bytes.length, sha256: null }))
      };
      for (let i = 0; i < doc.patches.length; i++) doc.patches[i].sha256 = await sha256(patches[i].bytes);
      save(new TextEncoder().encode(JSON.stringify(doc, null, 1)), 'BAG2CE_move_changes.json', 'application/json');
      status(`Saved BAG2CE_move_changes.json (${editCount()} changes).${state.expanded ? '' : ` Result BUST2.BIN SHA-256 ${result.slice(0, 12)}…`}`, 'ok');
    } catch (e) {
      status(e.message, 'error');
    } finally {
      setExporting(false);
    }
  }
  async function loadEdits(file) {
    try {
      if (readOnlyReason()) throw new Error(readOnlyReason());
      const doc = JSON.parse(await file.text());
      if (doc.schema !== EDIT_SCHEMA || !Array.isArray(doc.changes)) throw new Error('This is not a move-changes file from the 3D Move Viewer.');
      const next = {};
      for (const c of doc.changes) {
        const ch = state.catalog.characters.find(x => x.id === c.dancer.id);
        if (!ch || !ch.costumes[c.costume.index]) throw new Error(`${c.dancer.name} (${c.costume.label}) is not in this archive's catalog.`);
        const steps = c.steps.map(({ type, slot, index, source, a, b, start, end, recentre }) => (type === 'swap' ? { type, a, b } : type === 'trim' ? { type, slot, index, source: source || null, start, end, recentre: recentre !== false } : { type, slot, index, source: source || null }));
        for (const row of new Set(ch.costumes[c.costume.index].sides.map(s => s.model_row))) {
          BAG2MotionEdit.applyAssignments(originalBank(row), steps, sourcesFor(steps));
        }
        next[costumeKey(ch.id, c.costume.index)] = steps;
      }
      state.edits = next;
      storeEdits();
      loadActor();
      const warn = doc.base && doc.base.sha256 !== state.sha ? ' It was made for a different BUST2.BIN; every change was re-checked against this one.' : '';
      status(`Loaded ${editCount()} move change(s) from ${file.name}.${warn}`, warn ? 'warn' : 'ok');
    } catch (e) {
      status(`Could not load ${file.name}: ${e.message}`, 'error');
    }
  }

  /* ------------------------------------------------------------------ downloads */
  function save(bytes, name, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type: type || 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  // The model file also holds the dances, so all of it must be original (export-guard.js).
  function mayExport(kind, side) {
    const guard = state.guard;
    if (state.game !== 'bag2' || !guard || !guard.locked) return true;
    const file = row(side.model_row);
    if (kind === 'model') return guard.costumeOk(file, row(side.overlay_row), { animations: true }) && guard.fileOk(file);
    try {
      const bank = BustPackage.directory(file)[1];
      return !!bank && bank.data.length > 0 && guard.fileOk(bank.data);
    } catch (e) { return false; }
  }
  async function exportPackage(kind) {
    if (exporting) return;
    if (!mayExport(kind, state.character.costumes[state.costume].sides[state.side])) { status(state.guard.message, 'warn'); return; }
    setExporting(true);
    try {
      const ch = state.character, cos = ch.costumes[state.costume], side = cos.sides[state.side];
      let payload, meta;
      if (kind === 'model') {
        payload = row(side.model_row);
        meta = { kind: 'model', name: `${ch.name} ${cos.label} ${side.side}`, path: `/${side.model_row}`,
          dependencies: [`${ch.name} ${cos.label} ${side.side} textures: BUST2.BIN /${side.overlay_row}`] };
      } else {
        payload = state.clips[state.clip];
        meta = { kind: 'animation', name: `${ch.name} ${cos.label} clip ${state.clip}`, path: `/${side.model_row}/1`,
          dependencies: [`${ch.name} ${cos.label} model: BUST2.BIN /${side.model_row}/0`] };
      }
      const pkg = await BustPackage.pack(payload.slice(), { game: 'bag2', filename: 'BUST2.BIN', archiveHash: state.sha, ...meta });
      save(pkg.bytes, pkg.filename);
      status(`Saved ${pkg.filename}: ${fmt(pkg.manifest.payload.bytes)} native bytes. Open it in the Asset Exporter to inspect or extract.`, 'ok');
    } catch (e) {
      status(e.message, 'error');
    } finally {
      setExporting(false);
    }
  }

  /* ------------------------------------------------------------------ host interface for add-on modules
     Combos, Simulator, Trim, companions and comparison live in their own files and use only this object.
     Events: 'archive', 'dancer' (finished loading), 'clip' (selected), 'frame' (pose shown), 'bpm'.
     Playback: host.playMotion(decoded, {label, loop, onEnd, paused}); host.stop().
     An optional position(now) supplies a clamped frame from an add-on's shared beat clock.
     Extra dancers: host.setExtraActors([{model, tims, slotMap, ground, decoded|null, frame, offset:[x,y,z]}]) draws
     them with the main dancer in the same camera (empty array removes them). */
  const listeners = { archive: [], dancer: [], clip: [], frame: [], bpm: [] };
  function emit(name, payload) { for (const f of listeners[name]) { try { f(payload); } catch (e) { console.error(e); } } }
  const validBpm = value => Number.isFinite(value) && value >= 40 && value <= 240;
  function setBpm(value) {
    if (!validBpm(value)) return;
    if (!themeLocked) $('bpm').value = value;
    if (state.bpm !== value) {
      state.bpm = value;
      emit('bpm', value);
    }
  }
  let extraActors = [];
  let playbackHook = null;              // { label, loop, onEnd } while host.playMotion drives playback
  window.MoveViewerHost = {
    version: 1,
    on(name, f) { if (listeners[name]) listeners[name].push(f); },
    get game() { return state.game; },
    get dancer() { return state.character; },
    get costumeIndex() { return state.costume; },
    get costume() { return state.character ? state.character.costumes[state.costume] : null; },
    get side() { return state.side; },
    get clips() { return state.clips; },
    get originalClips() {
      return state.game === 'bag2' && state.actor ? BAG2Motion.animList(originalBank(state.actor.modelRow)) : state.clips;
    },
    get moves() { return state.moves; },
    get clip() { return state.clip; },
    get decoded() { return state.decoded; },
    get frame() { return state.frame; },
    get actor() { return state.actor; },
    get catalog() { return state.catalog; },
    get archive() { return state.bytes; },
    get archiveSha() { return state.sha; },
    get exe() { return state.exe; },
    get disc() { return state.disc || null; },
    get engineUrl() { return state.manifest?.engine && state.dataBase != null ? state.dataBase + state.manifest.engine : null; },
    get engineTables() {
      if (!state.bytes || !state.exe || !state.catalog || !window.MoveEngineData) return null;
      if (state.engineError) throw state.engineError;
      if (!state.engineTables) {
        try {
          state.engineTables = MoveEngineData.build({
            bust2: state.bytes, exe: state.exe, catalog: state.catalog, directory: state.directory
          });
        } catch (e) {
          state.engineError = e;
          throw e;
        }
      }
      return state.engineTables;
    },
    get bpm() { return state.bpm; },
    setBpm,
    themeClock: () => (window.ThemeSync ? ThemeSync.clock() : null),
    framesPerBeat: FRAMES_PER_BAR / 4,
    get speed() { return state.decoded ? clipRate(state.decoded, state.bpm) / 30 : state.bpm / 112.5; },
    rowChildren: i => children(i),
    packChildren: async d => dfsChildren(await packBytes(d)),
    editedBank: (id, ci, rowIndex) => editedBank(id, ci, rowIndex),
    selectClip: slot => selectClip(slot),
    selectDancer: (game, id) => (game !== state.game ? (setGame(game, { dancer: id }), null) : selectCharacter(id)),
    selectCostume(index) {
      if (!state.character || !state.character.costumes[index]) return null;
      state.costume = index; $('costume').value = index;
      return loadActor();
    },
    playMotion(decoded, opts = {}) {
      stop();
      state.decoded = decoded; state.frame = opts.startFrame || 0;
      playbackHook = { label: opts.label || '', loop: !!opts.loop, onEnd: opts.onEnd || null, position: opts.position };
      $('frame').max = Math.max(0, decoded.frames - 1);
      if (opts.label) { $('clipTitle').textContent = opts.label; $('clipMeta').textContent = opts.meta || `${decoded.frames} frames`; }
      setClipEffect(decoded, opts.request == null ? [] : [opts.request]);
      showPose(decoded, state.frame, false);
      if (opts.paused) updateTransport();
      else play();
    },
    stop: () => { playbackHook = null; stop(); },
    showFrame(frame) { if (state.decoded) { state.frame = frame; showPose(state.decoded, frame, false); updateTransport(); } },
    setExtraActors(list) { extraActors = list || []; if (state.actor) showPose(state.decoded, state.frame, false); },
    status: (t, k) => status(t, k),
    escape: s => escape(s),
    fmt: n => fmt(n),
    decodeClip: (slot, clips = state.clips) => BAG2Motion.decode(clips[slot]),
    /* Add edit steps to the current BAG2 dancer costume ([{type:'copy', slot, index, source:null} |
       {type:'swap', a, b} | other types BAG2MotionEdit.applyAssignments accepts]). All are checked
       together against every model row of the costume; nothing is stored unless all fit.
       Returns { ok, message }. */
    applySteps(steps) {
      if (state.game !== 'bag2' || !editable()) return { ok: false, message: readOnlyReason() || 'Only Bust a Groove 2 dancers can be changed.' };
      const key = currentKey(), cos = state.character.costumes[state.costume];
      const next = [...(state.edits[key] || []), ...steps];
      for (const row of new Set(cos.sides.map(s => s.model_row))) {
        try {
          BAG2MotionEdit.applyAssignments(originalBank(row), next, sourcesFor(next));
        } catch (e) {
          // A failed batch leaves the bank untouched. Find the first failing
          // assignment so callers can point to the copy that needs attention.
          let good = next.length - steps.length, bad = next.length;
          while (bad - good > 1) {
            const middle = Math.floor((good + bad) / 2);
            const prefix = next.slice(0, middle);
            try {
              BAG2MotionEdit.applyAssignments(originalBank(row), prefix, sourcesFor(prefix));
              good = middle;
            } catch {
              bad = middle;
            }
          }
          return { ok: false, message: e.message, step: next[bad - 1], row };
        }
      }
      state.edits[key] = next;
      storeEdits();
      const keep = state.clip;
      loadActor().then(() => { if (keep != null) selectClip(keep); });
      return { ok: true, message: `${steps.length} change(s) added.` };
    },
    get edits() { return state.edits[currentKey()] || []; }
  };

  /* ------------------------------------------------------------------ wiring */
  function init() {
    if (!window.BAG2Model || !window.BAG2Motion || !window.BAG2Pose) {
      status('The decoder scripts did not load, so the viewer cannot start.', 'error');
      return;
    }
    try {
      viewport = new BAG2Viewport.Viewport($('view'), {
        background: [0x19 / 255, 0x26 / 255, 0x13 / 255],
        onCamera: c => {
          $('cameraReadout').textContent = `Turn ${Math.round(c.yaw)}° · Tilt ${Math.round(c.pitch)}° · Zoom ${c.zoom.toFixed(2)}×`;
          $('yawSlider').value = Math.round(c.yaw); $('pitchSlider').value = Math.round(c.pitch); $('zoomSlider').value = c.zoom;
        }
      });
    } catch (e) {
      status(e.message, 'error');
      return;
    }
    $('loadHosted').addEventListener('click', loadHosted);
    $('ownFile').addEventListener('change', e => { const files = Array.from(e.target.files || []); e.target.value = ''; if (files.length) loadOwn(files); });
    $('download').addEventListener('click', downloadArchive);
    if ($('downloadMod')) $('downloadMod').addEventListener('click', downloadModPackage);
    $('saveEdits').addEventListener('click', saveEdits);
    $('loadEdits').addEventListener('change', e => { if (e.target.files[0] && state.bytes) loadEdits(e.target.files[0]); e.target.value = ''; });
    $('sourceBank').addEventListener('change', () => { fillSourceClips(); renderEditTarget(); });
    $('previewSource').addEventListener('click', previewSource);
    $('assignCopy').addEventListener('click', () => {
      const index = Number($('sourceClip').value), source = $('sourceBank').value || null;
      if (!source && index === state.clip) { $('editCheck').textContent = 'That is already the clip in this slot.'; return; }
      tryStep({ type: 'copy', slot: state.clip, index, source });
    });
    $('assignSwap').addEventListener('click', () => {
      const b = Number($('sourceClip').value);
      if (b === state.clip) { $('editCheck').textContent = 'Pick a different clip to swap with.'; return; }
      tryStep({ type: 'swap', a: state.clip, b });
    });
    $('undoEdit').addEventListener('click', () => {
      const key = currentKey(); (state.edits[key] || []).pop(); storeEdits();
      const keep = state.clip; loadActor(); if (keep != null) selectClip(keep);
    });
    $('clearEdits').addEventListener('click', () => {
      const key = currentKey(); delete state.edits[key]; storeEdits();
      const keep = state.clip; loadActor(); if (keep != null) selectClip(keep);
    });
    $('search').addEventListener('input', renderCharacters);
    $('characterSelect').addEventListener('change', e => selectCharacter(e.target.value));
    $('costume').addEventListener('change', e => { state.costume = Number(e.target.value); loadActor(); });
    $('side').addEventListener('change', e => { state.side = Number(e.target.value); loadActor(); });
    $('role').addEventListener('change', renderMoves);
    $('moveSearch').addEventListener('input', renderMoves);
    $('play').addEventListener('click', () => (state.playing ? stop() : play()));
    $('frame').addEventListener('input', e => { stop(); state.frame = Number(e.target.value); showPose(state.decoded, state.frame, false); updateTransport(); });
    $('bpm').addEventListener('input', e => {
      if (window.ThemeSync && ThemeSync.enabled) ThemeSync.setEnabled(false);
      clearThemeBpm();
      const v = Number(e.target.value);
      if (validBpm(v) && document.dispatchEvent(new CustomEvent('moveviewer:bpm-request', { detail: v, cancelable: true }))) setBpm(v);
    });
    if ($('themeSync') && window.ThemeSync) {
      $('themeSync').checked = ThemeSync.enabled;
      $('themeSync').addEventListener('change', e => ThemeSync.setEnabled(e.target.checked));
      ThemeSync.subscribe(on => {
        $('themeSync').checked = on;
        if (!on) clearThemeBpm();
      });
    }
    $('loop').addEventListener('change', e => { state.loop = e.target.checked; });
    $('fps60').addEventListener('change', e => { state.fps60 = e.target.checked; showPose(state.decoded, state.frame, false); updateTransport(); });
    $('resetCamera').addEventListener('click', () => viewport.resetCamera());
    $('perspective').addEventListener('change', e => { viewport.perspective = e.target.checked; viewport.requestRender(); });
    $('showFloor').addEventListener('change', e => { viewport.floor = e.target.checked; viewport.requestRender(); });
    $('copyLink').addEventListener('click', async () => {
      const link = currentLink();
      try { await navigator.clipboard.writeText(link); status('Link to this dancer, clip, frame and view copied.', 'ok'); }
      catch (e) { status(link); }
    });
    for (const [id, yaw] of [['viewFront', 180], ['viewBack', 0], ['viewLeft', 90], ['viewRight', 270]]) {
      $(id).addEventListener('click', () => viewport.setCamera(yaw, 0));
    }
    $('exportModel').addEventListener('click', () => exportPackage('model'));
    $('exportClip').addEventListener('click', () => exportPackage('animation'));
    document.addEventListener('keydown', e => {
      if (playbackHook?.position || e.target.closest('input, select, textarea')) return;
      if (e.code === 'Space' && !$('play').disabled) { e.preventDefault(); state.playing ? stop() : play(); }
      if (state.decoded && (e.key === ',' || e.key === '.')) {
        stop();
        state.frame = Math.max(0, Math.min(state.decoded.frames - 1, Math.floor(state.frame) + (e.key === '.' ? 1 : -1)));
        showPose(state.decoded, state.frame, false); updateTransport();
      }
    });
    for (const b of document.querySelectorAll('.game-tabs button')) b.addEventListener('click', () => { if (b.dataset.game !== state.game) { state.costume = 0; setGame(b.dataset.game); } });
    for (const r of document.querySelectorAll('input[name=moveView]')) r.addEventListener('change', renderMoves);
    const tabs = document.querySelector('.panel-tabs');
    tabs.addEventListener('click', event => {
      const t = event.target.closest('button[data-tab]');
      if (!t) return;
      for (const o of Array.from(tabs.querySelectorAll('button[data-tab]'))) {
        o.setAttribute('aria-selected', String(o === t));
        $(o.dataset.tab).hidden = o !== t;
      }
      state.activeTab = t.dataset.tab;
      syncEditBox();
      document.dispatchEvent(new CustomEvent('moveviewer:tab', { detail: t.dataset.tab }));
    });
    document.addEventListener('moveviewer:tab', event => {
      state.activeTab = (event && event.detail) || 'tabMoves';
      syncEditBox();
    });
    $('yawSlider').addEventListener('input', e => viewport.setCamera(Number(e.target.value), viewport.pitch));
    $('pitchSlider').addEventListener('input', e => viewport.setCamera(viewport.yaw, Number(e.target.value)));
    $('zoomSlider').addEventListener('input', e => viewport.setCamera(viewport.yaw, viewport.pitch, Number(e.target.value)));
    if (window.BuildQueue) BuildQueue.banner('This tool shows every dancer in 3D, swaps dance moves and lets you edit the button commands. Your move changes are picked up by the ROM Builder automatically, and the builder combines them with the other tools\' changes into one BUST2.BIN.');
    setGame(new URLSearchParams(location.search).get('game') || 'bag2', { select: false });
    updateTransport();
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('pagetab:hide', () => { if (state.playing) stop(); });
      window.addEventListener('pagetab:show', () => {
        if (!state.bytes || !state.sha) return;
        const next = loadStoredEdits();
        if (JSON.stringify(next) === JSON.stringify(state.edits)) return;
        state.edits = next;
        updateEditSummary();
        if (state.game === 'bag2' && state.character) {
          const keep = state.clip;
          loadActor().then(() => { if (keep != null && keep < state.clips.length) selectClip(keep); });
        }
      });
    }
    if (window.GameFile && typeof GameFile.follow === 'function') GameFile.follow({ current: () => state.fileId, apply: rec => loadOwn(null, rec) });
    const gamesBar = window.GameFilesBar && typeof GameFilesBar.attach === 'function'
      ? GameFilesBar.attach({
        input: $('ownFile'),
        container: $('gameFilesBar'),
        load: files => loadOwn(files),
        accepts: ['bag2us', 'bag2ce', 'bag2jp'],
        onStatus: msg => status(msg, 'warn')
      })
      : null;
    loadPacks();
    (async () => {
      const pick = state.picks;
      if (window.GameFile && typeof GameFile.load === 'function') {
        try {
          const rec = await GameFile.load();
          if (state.picks !== pick) return;
          if (rec) { await loadOwn(null, rec); return; }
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
  document.addEventListener('DOMContentLoaded', init);
})();
