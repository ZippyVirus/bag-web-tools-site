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
  const state = { bytes: null, sha: null, catalog: null, manifest: null, hostedCatalog: null, hostedManifest: null, hostedChecked: false, toc: null, target: null, pending: null, changes: [], kind: 'dancers' };
  let pendingOwn = { archive: null, exe: null };
  let nextId = 1;

  function status(text, kind) { const el = $('status'); el.textContent = text; el.dataset.kind = kind || ''; }
  function check(text, kind) { const el = $('importCheck'); el.innerHTML = text; el.dataset.kind = kind || ''; }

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
    try {
      status('Reading the hosted data index…');
      const hosted = await catalogFiles();
      state.hostedChecked = true;
      if (!hosted) {
        $('loadHosted').hidden = true;
        $('dataSummary').textContent = 'Open BUST2.BIN and SLUS_011.59 from your own disc.';
        status('Open BUST2.BIN and SLUS_011.59 from your own disc. Files stay in this browser.');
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
      pendingOwn = { archive: null, exe: null };
      useData(out, sha, catalog, manifest, 'Hosted CE candidate');
    } catch (e) { status(e.message, 'error'); }
  }
  async function loadOwn(files) {
    try {
      const list = Array.from(files || []);
      if (!list.length) return;
      status(`Reading ${list.map(f => f.name).join(' and ')}…`);
      const items = await Promise.all(list.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const picked = LocalSource.classify(items);
      let archive = picked.archive;
      let exe = picked.exe;
      if (!archive && exe) {
        if (!pendingOwn.archive) {
          pendingOwn.exe = exe;
          status(`Got ${exe.name}. Now open BUST2.BIN from your disc.`);
          return;
        }
        archive = pendingOwn.archive;
      } else if (archive && !exe) {
        exe = pendingOwn.exe;
      }
      const bytes = archive.bytes;
      // Changes are written into the opened file, and a compressed disc copy cannot take them.
      if (BustPackage.isCompressedArchive(bytes)) throw new Error(`${archive.name} is the compressed copy from a disc, which cannot be rebuilt here. Open an uncompressed BUST2.BIN.`);
      const sha = archive.sha || await sha256(bytes);
      if (!state.hostedCatalog && !state.hostedChecked) {
        const hosted = await catalogFiles();
        state.hostedChecked = true;
        if (hosted) {
          state.hostedManifest = hosted.manifest;
          state.hostedCatalog = hosted.catalog;
        }
      }
      const chosen = LocalSource.chooseCatalog({ bytes, sha, exe: exe ? exe.bytes : null, hosted: state.hostedCatalog });
      if (chosen.origin === 'need-exe') {
        pendingOwn.archive = { name: archive.name, bytes, sha };
        pendingOwn.exe = null;
        status(`Got ${archive.name}. Now open SLUS_011.59 from your disc.`);
        return;
      }
      pendingOwn = { archive: null, exe: null };
      useData(bytes, sha, chosen.catalog, chosen.origin !== 'disc' ? state.hostedManifest : null, archive.name);
      if (chosen.origin === 'disc') {
        status(`Read ${chosen.catalog.characters.length} dancers from your disc files.`, 'ok');
      } else if (chosen.origin === 'hosted-mismatch') {
        status(`${archive.name} differs from the build the catalog describes; dancer and stage rows may not match it. "Any row" always works.`, 'warn');
      }
    } catch (e) { status(e.message, 'error'); }
  }
  function useData(bytes, sha, catalog, manifest, source) {
    if (!window.BAG2ArchiveEdit) { status('The archive engine did not load, so the builder cannot start.', 'error'); return; }
    state.bytes = bytes; state.sha = sha; state.catalog = catalog; state.manifest = manifest;
    state.toc = BAG2ArchiveEdit.readToc(bytes);
    $('dataSummary').innerHTML = `<strong>${esc(source)}</strong><br>BUST2.BIN · ${fmt(bytes.length)} bytes · ${state.toc.rows.length} rows<br>SHA-256 <code>${sha.slice(0, 16)}…</code>` + (catalog.missing || []).map(m => `<br>${esc(m)}`).join('');
    status('Game data ready. Pick something to replace.', 'ok');
    fillDancers(); fillStages(); fillSongs(); fillRowPages();
    renderChanges();
    renderQueue();
  }

  /* ------------------------------------------------------------------ archive helpers */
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
    $('extractRaw').hidden = !t.current; $('extractPng').hidden = t.type !== 'tim';
  }
  function extractName(t, ext) {
    const o = t.ops[0];
    return `${t.label.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}_row${o.row}${o.member != null ? '_m' + o.member : ''}.${ext}`;
  }
  function extractCurrent(png) {
    const t = state.target;
    if (!t || !t.current) return;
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
  const typeLabel = t => ({ tim: 'Texture', model: 'Model', motions: 'Motion bank', stage: 'Stage package', dfs: 'Package', code: 'Code', sound: 'Sound data', song: 'Song (mod file)', raw: 'Data' }[t] || t);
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
    $('dancerCostume').innerHTML = ch.costumes.map((k, i) => `<option value="${i}">${esc(k.label)}</option>`).join('');
    renderDancerParts();
  }
  function renderDancerParts() {
    const ch = state.catalog.characters.find(c => String(c.id) === $('dancer').value);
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
  function fillSongs() {
    const songs = state.catalog.songs || [];
    $('song').innerHTML = songs.map(s => `<option value="${s.track}">${String(s.track).padStart(2, '0')} · ${esc(s.name)}</option>`).join('');
    $('songTarget').disabled = !songs.length;
  }
  const ROWS_PER_PAGE = 50;
  function fillRowPages() {
    const n = state.toc.rows.length, pages = Math.ceil(n / ROWS_PER_PAGE);
    $('rowPage').innerHTML = Array.from({ length: pages }, (_, p) => `<option value="${p}">${p * ROWS_PER_PAGE}–${Math.min(n, (p + 1) * ROWS_PER_PAGE) - 1}</option>`).join('');
    renderRows();
  }
  function renderRows() {
    const box = $('rowList'); box.innerHTML = ''; $('memberList').innerHTML = '';
    const q = $('rowFilter').value.trim().toLowerCase();
    let list = state.toc.rows;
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
    const t = state.target, p = state.pending;
    if (!t || !p) return;
    const c = { id: nextId++, label: t.label, type: t.type, file: p.file, sha: p.sha, bytes: p.bytes, pkg: p.pkg || null };
    if (t.type === 'song') Object.assign(c, { track: t.track, songName: t.songName, format: p.format });
    else c.ops = t.ops.map(o => ({ row: o.row, member: o.member }));
    // A newer change to the same target replaces the older one.
    state.changes = state.changes.filter(o => !(o.label === c.label));
    state.changes.push(c);
    state.pending = null; $('addChange').disabled = true;
    check(`Added: ${esc(t.label)}.`, 'ok');
    renderChanges();
  }

  /* ------------------------------------------------------------------ move changes from the 3D viewer */
  function viewerMoveOps(warnings) {
    if (!$('includeMoves').checked || !window.BAG2MotionEdit) return [];
    let edits = {};
    try { edits = JSON.parse(localStorage.getItem(`bag2ce-move-viewer-edits:${state.sha}`) || '{}') || {}; } catch (e) { edits = {}; }
    const ops = [];
    const sourceCache = new Map();
    const costumeOf = key => { const [id, ci] = key.split(':').map(Number); const ch = state.catalog.characters.find(c => c.id === id); return ch && ch.costumes[ci] ? { ch, cos: ch.costumes[ci] } : null; };
    const bankSource = key => {
      if (sourceCache.has(key)) return sourceCache.get(key);
      const d = costumeOf(key), ms = members(d.cos.sides[0].model_row);
      const s = BAG2MotionEdit.bankSource({ label: `${d.ch.name} · ${d.cos.label}`, bank: ms[1], model: ms[0], slotMap: d.cos.slot_map });
      sourceCache.set(key, s); return s;
    };
    const replacedRows = new Set(state.changes.filter(c => c.ops).flatMap(c => c.ops.filter(o => o.member == null || o.member === 1).map(o => o.row)));
    for (const [key, steps] of Object.entries(edits)) {
      if (!steps || !steps.length) continue;
      const d = costumeOf(key);
      if (!d) continue;
      const sources = new Map();
      for (const s of steps) if (s.type !== 'swap' && s.source) sources.set(s.source, bankSource(s.source));
      for (const r of new Set(d.cos.sides.map(s => s.model_row))) {
        if (replacedRows.has(r)) { warnings.push(`Move changes for ${d.ch.name} (${d.cos.label}) were left out: row ${r}'s motion bank or package is replaced by an import.`); continue; }
        try { ops.push({ row: r, member: 1, bytes: BAG2MotionEdit.applyAssignments(members(r)[1], steps, sources), label: `${d.ch.name} · ${d.cos.label}: ${steps.length} move change(s) from the 3D viewer` }); }
        catch (e) { warnings.push(`Move changes for ${d.ch.name} were left out: ${e.message}`); }
      }
    }
    return ops;
  }

  /* ------------------------------------------------------------------ plan + downloads */
  function buildPlan() {
    const warnings = [];
    const ops = [];
    for (const c of state.changes) if (c.ops) for (const o of c.ops) ops.push({ row: o.row, member: o.member, bytes: c.bytes });
    const moveOps = viewerMoveOps(warnings);
    ops.push(...moveOps.map(o => ({ row: o.row, member: o.member, bytes: o.bytes })));
    const plan = ops.length ? BAG2ArchiveEdit.planImport(state.bytes, ops) : null;
    return { plan, warnings: warnings.concat(plan ? plan.warnings : []), moveOps };
  }
  function renderChanges() {
    const list = $('changeList');
    list.innerHTML = state.changes.length ? '' : '<li class="none">No imports yet.</li>';
    for (const c of state.changes) {
      const li = document.createElement('li');
      li.innerHTML = `<b>${esc(c.label)}</b> ← ${esc(c.file)} <small>${fmt(c.bytes.length)} bytes${c.type === 'song' ? ' · saved in the mod file' : ''}</small> `;
      const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove';
      rm.addEventListener('click', () => { state.changes = state.changes.filter(o => o.id !== c.id); renderChanges(); });
      li.appendChild(rm); list.appendChild(li);
    }
    let summary = 'No changes yet.', any = false;
    if (state.bytes) {
      try {
        const { plan, warnings, moveOps } = buildPlan();
        const songs = state.changes.filter(c => c.type === 'song').length;
        any = !!plan || songs > 0;
        if (plan) {
          const moved = plan.rows.filter(r => r.placement === 'appended');
          const sectors = Math.ceil(Math.max(0, plan.growth) / 2048), head = state.catalog.disc && state.catalog.disc.data_headroom_sectors;
          summary = `<strong>${plan.rows.length} archive row(s) change</strong>, ${plan.rows.length - moved.length} in place, ${moved.length} appended.<br>` +
            `BUST2.BIN ${fmt(state.bytes.length)} → ${fmt(plan.newLength)} bytes (${plan.growth >= 0 ? '+' : ''}${fmt(plan.growth)}).` +
            (head != null ? `<br>Disc free space in this build: ${fmt(head)} sectors; this uses at most ${fmt(sectors)} before compression.` : '') +
            (moveOps.length ? `<br>Includes ${moveOps.length} motion bank(s) from the 3D viewer.` : '') +
            (songs ? `<br>${songs} song(s) in the mod file.` : '') +
            warnings.map(w => `<br><span class="note">${esc(w)}</span>`).join('');
        } else if (songs) summary = `${songs} song(s): they travel in the mod file. BUST2.BIN is unchanged.` + warnings.map(w => `<br><span class="note">${esc(w)}</span>`).join('');
        else if (warnings.length) summary = warnings.map(esc).join('<br>');
      } catch (e) { summary = `Cannot build: ${esc(e.message)}`; }
    }
    $('planSummary').innerHTML = summary;
    $('downloadBin').disabled = !state.bytes || !any;
    $('downloadBundle').disabled = !state.bytes || !(state.changes.length || viewerMoveOps([]).length);
    $('clearChanges').disabled = !state.changes.length;
  }
  function save(blobOrBytes, name, type) {
    const blob = blobOrBytes instanceof Blob ? blobOrBytes : new Blob([blobOrBytes], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function downloadBin() {
    try {
      const { plan } = buildPlan();
      if (!plan) { status('No archive changes: BUST2.BIN would be unchanged (songs travel in the mod file).', 'warn'); return; }
      save(new Blob(BAG2ArchiveEdit.blobParts(state.bytes, plan)), 'BUST2.BIN');
      status(`Saved BUST2.BIN (${fmt(plan.newLength)} bytes, ${plan.rows.length} row(s) changed). Build it into a disc with the CE build workflow.`, 'ok');
    } catch (e) { status(`Could not build BUST2.BIN: ${e.message}`, 'error'); }
  }

  /* ------------------------------------------------------------------ mod file (.bust2, schema bust-mod/v1)
     One file holds every change: archive replacements (targets + native bytes), songs (track + audio) and the
     3D viewer's move edits. Loading it re-checks every change against the open BUST2.BIN. */
  const safe = s => String(s).replace(/[^A-Za-z0-9._ -]+/g, '_').slice(0, 80);
  async function saveMod() {
    try {
      const { plan, moveOps } = buildPlan();
      const changes = state.changes.map(c => (c.type === 'song'
        ? { kind: 'song', label: c.label, bytes: c.bytes, track: c.track, song: c.songName, format: c.format, source_file: c.file,
            status: 'placed on the disc by the CE build when it imports this mod' }
        : { kind: 'archive', label: c.label, type: c.type, bytes: c.bytes, targets: c.ops, source_file: c.file,
            placement: plan ? plan.rows.filter(r => c.ops.some(o => o.row === r.row)).map(r => ({ row: r.row, placement: r.placement, offset: r.newOffset })) : [] }));
      let motionEdits = {};
      try { motionEdits = JSON.parse(localStorage.getItem(`bag2ce-move-viewer-edits:${state.sha}`) || '{}') || {}; } catch (e) { motionEdits = {}; }
      if (!$('includeMoves').checked) motionEdits = {};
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
      status(`Saved ${mod.filename}: ${changes.length - songs} archive change(s), ${songs} song(s)${Object.keys(motionEdits).length ? ', move changes from the 3D viewer' : ''}. Load it here again, open it in the Asset Studio, or give it to the CE build.`, 'ok');
    } catch (e) { status(`Could not save the mod: ${e.message}`, 'error'); }
  }
  async function loadMod(file) {
    try {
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
      state.changes = loaded;
      const edits = result.manifest.extra && result.manifest.extra.motion_edits;
      if (edits && Object.keys(edits).length) localStorage.setItem(`bag2ce-move-viewer-edits:${state.sha}`, JSON.stringify(edits));
      $('modName').value = result.manifest.name;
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
    const out = [];
    const same = h => h && h.bpp === want.bpp && h.x === want.x && h.y === want.y && h.w === want.w && h.h === want.h;
    for (const r of state.toc.rows) {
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
  function queueCard(item) {
    const card = document.createElement('div');
    card.className = 'queue-card';
    card.innerHTML = `<b>${esc(item.label)}</b><small>${esc(item.tool)}, ${esc(new Date(item.created).toLocaleString())}</small>`;
    const body = document.createElement('div'), actions = document.createElement('div');
    actions.className = 'actions';
    const btn = (text, fn, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (primary) b.className = 'primary'; b.addEventListener('click', fn); actions.appendChild(b); return b; };
    const done = async msg => { await BuildQueue.remove(item.id); status(msg, 'ok'); renderChanges(); renderQueue(); };
    try {
      if (item.kind === 'texture') {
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
          state.changes.push({ id: nextId++, label: item.label, type: 'tim', file: item.tool, sha: await sha256(item.bytes), bytes: item.bytes, ops });
          await done(`Added ${item.label} to ${ops.length} texture slot(s).`);
        }, true);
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
            state.changes.push({ id: nextId++, label: item.label, type: typeOf(cur).type, file: item.tool, sha: u.manifest.payload.sha256, bytes: new Uint8Array(u.payload), ops: [op] });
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
          for (const m of r.members) state.changes.push({ id: nextId++, label: `Move Studio: ${m.labels.length} command cop${m.labels.length === 1 ? 'y' : 'ies'} in row ${m.row} member ${m.member}`, type: 'code', file: 'Move Studio', sha: await sha256(m.bytes), bytes: m.bytes, ops: [{ row: m.row, member: m.member }] });
          await done(`Added ${count} command copies from the Move Studio.`);
        }, true);
      }
    } catch (e) { body.innerHTML = `<p class="small">Cannot use this item: ${esc(e.message)}</p>`; }
    if (item.bytes && item.kind !== 'commands') btn('Use as my import', async () => {
      if (!state.target || state.target.type === 'song') return status('Pick what to replace first, then press "Use as my import".', 'warn');
      await readImport(new File([item.bytes], item.kind === 'texture' ? 'texture.tim' : 'package.bust2'));
    });
    btn('Discard', async () => { await BuildQueue.remove(item.id); renderQueue(); });
    card.append(body, actions);
    return card;
  }
  async function renderQueue() {
    if (!window.BuildQueue || !state.bytes) return;
    const box = $('queueList');
    let items = [];
    try { items = await BuildQueue.list(); } catch (e) { box.innerHTML = `<p class="small">Browser storage is unavailable: ${esc(e.message)}</p>`; return; }
    box.innerHTML = items.length ? '' : '<p class="small">Nothing sent yet. Use "Send to the BUST2.BIN builder" in the Lettering Studio, Move Studio or Asset Studio.</p>';
    for (const it of items) box.appendChild(queueCard(it));
  }

  /* ------------------------------------------------------------------ wiring */
  function init() {
    for (const t of document.querySelectorAll('.panel-tabs button[data-kind]')) t.addEventListener('click', () => {
      for (const o of document.querySelectorAll('.panel-tabs button[data-kind]')) o.setAttribute('aria-selected', String(o === t));
      for (const [k, id] of [['dancers', 'pickDancers'], ['stages', 'pickStages'], ['songs', 'pickSongs'], ['archive', 'pickArchive']]) $(id).hidden = k !== t.dataset.kind;
    });
    $('loadHosted').addEventListener('click', loadHosted);
    $('ownFile').addEventListener('change', e => { const files = Array.from(e.target.files || []); e.target.value = ''; if (files.length) loadOwn(files); });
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
    $('includeMoves').addEventListener('change', renderChanges);
    $('downloadBin').addEventListener('click', downloadBin);
    $('downloadBundle').addEventListener('click', saveMod);
    $('loadBundle').addEventListener('change', e => { if (e.target.files[0] && state.bytes) loadMod(e.target.files[0]); e.target.value = ''; });
    $('extractRaw').addEventListener('click', () => extractCurrent(false));
    $('extractPng').addEventListener('click', () => extractCurrent(true));
    $('clearChanges').addEventListener('click', () => { state.changes = []; renderChanges(); });
    loadHosted();
  }
  if (typeof module === 'object' && module.exports) module.exports = { checkCommands };
  else document.addEventListener('DOMContentLoaded', init);
})();
