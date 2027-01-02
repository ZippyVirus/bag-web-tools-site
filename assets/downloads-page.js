/* Bulk downloads page controller; read-only, DOM nodes built with createElement and textContent. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DownloadsPage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const UNCOUNTED_CATEGORIES = new Set(['textures', 'songs']);

  function sourceLabel(source) {
    return source.edition ? `${source.title} (${source.edition})` : source.title;
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function clearEl(el) {
    if (!el) return;
    el.textContent = '';
    if (Array.isArray(el.children)) {
      while (el.children.length) {
        const child = el.children[el.children.length - 1];
        if (child && typeof child.remove === 'function') child.remove();
        else el.children.pop();
      }
    } else {
      while (el.firstChild) el.removeChild(el.firstChild);
    }
  }

  function editionFromVersion(ver) {
    const region = ver && ver.region ? String(ver.region).toLowerCase() : 'unknown';
    if (region === 'us') return { key: 'bag2:us', edition: 'US' };
    if (region === 'ce') return { key: 'bag2:ce', edition: 'CE' };
    if (region === 'jp') return { key: 'bag2:jp', edition: 'JP' };
    return { key: 'bag2:other', edition: '' };
  }

  async function sha256Hex(bytes, cryptoObj) {
    if (cryptoObj && cryptoObj.subtle && typeof cryptoObj.subtle.digest === 'function') {
      const digest = await cryptoObj.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
    }
    return '';
  }

  async function gunzipBytes(buf, DecompressionStreamCtor, BlobCtor, ResponseCtor) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (b.length < 2 || b[0] !== 0x1f || b[1] !== 0x8b) return b;
    if (typeof DecompressionStreamCtor !== 'function') {
      throw new Error('This browser cannot decompress gzip packs.');
    }
    const stream = new BlobCtor([b]).stream().pipeThrough(new DecompressionStreamCtor('gzip'));
    return new Uint8Array(await new ResponseCtor(stream).arrayBuffer());
  }

  function sourceHasCategory(entry, catId) {
    const src = entry.source;
    if (typeof src.hasCategory === 'function') return Boolean(src.hasCategory(catId));
    if (Array.isArray(src.categories)) return src.categories.includes(catId);
    if (catId === 'songs') {
      if (src.game !== 'bag2') return false;
      if (entry.hasDisc === false) return false;
      return src.hasSongs !== false;
    }
    if (catId === 'textures') {
      if (src.hasTextures === false) return false;
      if (typeof src.count === 'function') {
        return src.count('textures') > 0 || src.count('original') > 0 || src.count('models') > 0;
      }
      return true;
    }
    return typeof src.count === 'function' ? src.count(catId) > 0 : false;
  }

  function init(opts) {
    const o = opts || {};
    const doc = o.document || (typeof document !== 'undefined' ? document : null);
    const win = o.window || root;
    const deps = Object.assign({
      BulkAssets: root.BulkAssets,
      ZipWriter: root.ZipWriter,
      GameFile: root.GameFile,
      GameFilesBar: root.GameFilesBar,
      GameVersion: root.GameVersion,
      ExportGuard: root.ExportGuard,
      DiscAccess: root.DiscAccess,
      DiscImage: root.DiscImage,
      BustPackage: root.BustPackage,
      LocalBust2: root.LocalBust2,
      LocalCatalog: root.LocalCatalog,
      LocalSource: root.LocalSource,
      AssetStudio: root.AssetStudio,
      fetch: typeof win.fetch === 'function' ? win.fetch.bind(win) : (typeof fetch === 'function' ? fetch : null),
      URL: o.URL || win.URL || root.URL,
      Blob: o.Blob || win.Blob || root.Blob,
      Response: o.Response || win.Response || root.Response,
      AbortController: o.AbortController || win.AbortController || root.AbortController,
      DecompressionStream: o.DecompressionStream || win.DecompressionStream || root.DecompressionStream,
      crypto: o.crypto || win.crypto || root.crypto,
      setTimeout: o.setTimeout || win.setTimeout || setTimeout,
    }, o.deps || {});

    const $ = id => (doc ? doc.getElementById(id) : null);
    const gameFileInput = $('gameFile');
    const openStatusEl = $('openStatus');
    const openGamesEl = $('openGames');
    const tableNoteEl = $('tableNote');
    const tableWrapEl = $('downloadTableWrap');
    const progressPanelEl = $('progressPanel');
    const progressBarEl = $('downloadProgress');
    const progressTextEl = $('progressText');
    const cancelBtnEl = $('cancelDownloadBtn');
    const summaryEl = $('downloadSummary');

    const openEntries = [];
    let packEntries = [];
    const packCache = new Map();
    let downloading = false;
    let activeAbort = null;
    const tableButtons = [];
    const closeButtons = [];

    function setStatus(el, text, kind) {
      if (!el) return;
      clearEl(el);
      if (text) {
        const p = doc.createElement('p');
        p.textContent = text;
        el.appendChild(p);
      }
      if (el.dataset) el.dataset.kind = kind || '';
    }

    function setOpenStatus(text, kind) {
      setStatus(openStatusEl, text, kind);
    }

    function setSummaryLines(mainText, failures, notes, kind) {
      if (!summaryEl) return;
      clearEl(summaryEl);
      if (summaryEl.dataset) summaryEl.dataset.kind = kind || '';
      if (mainText) {
        const p = doc.createElement('p');
        p.textContent = mainText;
        summaryEl.appendChild(p);
      }
      if (failures && failures.length) {
        const fp = doc.createElement('p');
        fp.textContent = `Skipped ${failures.length} ${failures.length === 1 ? 'file' : 'files'}:`;
        summaryEl.appendChild(fp);
        const ul = doc.createElement('ul');
        ul.className = 'summary-list';
        for (const f of failures) {
          const li = doc.createElement('li');
          li.textContent = `${f.path}: ${f.message}`;
          ul.appendChild(li);
        }
        summaryEl.appendChild(ul);
      }
      if (notes && notes.length) {
        const ul = doc.createElement('ul');
        ul.className = 'summary-list';
        for (const note of notes) {
          const li = doc.createElement('li');
          li.textContent = note;
          ul.appendChild(li);
        }
        summaryEl.appendChild(ul);
      }
    }

    function allEntries() {
      return openEntries.concat(packEntries);
    }

    function updateDisabledState() {
      if (gameFileInput) gameFileInput.disabled = downloading;
      for (const btn of tableButtons) btn.disabled = downloading;
      for (const btn of closeButtons) btn.disabled = downloading;
      if (cancelBtnEl) cancelBtnEl.disabled = !downloading || !activeAbort;
    }

    function renderOpenGames() {
      if (!openGamesEl) return;
      clearEl(openGamesEl);
      closeButtons.length = 0;

      for (const entry of openEntries) {
        const li = doc.createElement('li');
        li.className = 'open-game-row';

        const meta = doc.createElement('div');
        meta.className = 'open-game-meta';
        const strong = doc.createElement('strong');
        strong.textContent = sourceLabel(entry.source);
        meta.appendChild(strong);
        if (entry.fileName) {
          const small = doc.createElement('small');
          small.textContent = entry.fileName;
          meta.appendChild(small);
        }
        li.appendChild(meta);

        const closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = 'Close';
        closeBtn.setAttribute('aria-label', `Close ${sourceLabel(entry.source)}`);
        closeBtn.disabled = downloading;
        closeBtn.addEventListener('click', () => closeGame(entry.key));
        closeButtons.push(closeBtn);
        li.appendChild(closeBtn);

        openGamesEl.appendChild(li);
      }
    }

    function makeDownloadButton(label, ariaLabel, sources, categories) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.setAttribute('aria-label', ariaLabel);
      btn.disabled = downloading;
      btn.addEventListener('click', () => startDownload(sources, categories));
      tableButtons.push(btn);
      return btn;
    }

    function renderTable() {
      if (!tableWrapEl) return;
      clearEl(tableWrapEl);
      tableButtons.length = 0;

      const entries = allEntries();
      if (!entries.length) {
        if (tableNoteEl) {
          tableNoteEl.hidden = false;
          setStatus(tableNoteEl, 'Open a game disc above to see available downloads.', '');
        }
        return;
      }

      if (tableNoteEl) {
        clearEl(tableNoteEl);
        tableNoteEl.hidden = true;
      }

      const showAllGames = entries.length >= 2;
      const table = doc.createElement('table');
      table.className = 'downloads-table';

      const thead = doc.createElement('thead');
      const headRow = doc.createElement('tr');
      const catTh = doc.createElement('th');
      catTh.setAttribute('scope', 'col');
      catTh.textContent = 'Category';
      headRow.appendChild(catTh);

      for (const entry of entries) {
        const th = doc.createElement('th');
        th.setAttribute('scope', 'col');
        th.textContent = sourceLabel(entry.source);
        headRow.appendChild(th);
      }

      if (showAllGames) {
        const allTh = doc.createElement('th');
        allTh.setAttribute('scope', 'col');
        allTh.textContent = 'All games';
        headRow.appendChild(allTh);
      }

      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = doc.createElement('tbody');
      const categories = deps.BulkAssets ? deps.BulkAssets.CATEGORIES : [];

      for (const cat of categories) {
        const tr = doc.createElement('tr');
        const th = doc.createElement('th');
        th.setAttribute('scope', 'row');
        const titleEl = doc.createElement('strong');
        titleEl.textContent = cat.title;
        th.appendChild(titleEl);
        const whatEl = doc.createElement('small');
        whatEl.textContent = cat.what;
        th.appendChild(whatEl);
        tr.appendChild(th);

        const rowSources = [];
        let rowCount = 0;
        const knownCount = !UNCOUNTED_CATEGORIES.has(cat.id);

        for (const entry of entries) {
          const td = doc.createElement('td');
          if (sourceHasCategory(entry, cat.id)) {
            rowSources.push(entry.source);
            let btnText = 'Download';
            if (knownCount) {
              const n = entry.source.count(cat.id);
              rowCount += n;
              btnText = `Download ${n} ${n === 1 ? 'file' : 'files'}`;
            }
            const aria = `Download ${cat.title.toLowerCase()} of ${sourceLabel(entry.source)}`;
            td.appendChild(makeDownloadButton(btnText, aria, [entry.source], [cat.id]));
          } else {
            const dash = doc.createElement('span');
            dash.className = 'dash';
            dash.textContent = '—';
            td.appendChild(dash);
          }
          tr.appendChild(td);
        }

        if (showAllGames) {
          const td = doc.createElement('td');
          if (rowSources.length > 0) {
            const btnText = knownCount ? `Download ${rowCount} ${rowCount === 1 ? 'file' : 'files'}` : 'Download';
            const aria = `Download ${cat.title.toLowerCase()} of all games`;
            td.appendChild(makeDownloadButton(btnText, aria, rowSources, [cat.id]));
          } else {
            const dash = doc.createElement('span');
            dash.className = 'dash';
            dash.textContent = '—';
            td.appendChild(dash);
          }
          tr.appendChild(td);
        }

        tbody.appendChild(tr);
      }

      // Final "Everything" row
      const allRow = doc.createElement('tr');
      allRow.className = 'everything-row';
      const allRowTh = doc.createElement('th');
      allRowTh.setAttribute('scope', 'row');
      const allTitle = doc.createElement('strong');
      allTitle.textContent = 'Everything';
      allRowTh.appendChild(allTitle);
      const allWhat = doc.createElement('small');
      allWhat.textContent = 'All categories in one .zip';
      allRowTh.appendChild(allWhat);
      allRow.appendChild(allRowTh);

      for (const entry of entries) {
        const td = doc.createElement('td');
        const aria = `Download everything of ${sourceLabel(entry.source)}`;
        td.appendChild(makeDownloadButton('Download', aria, [entry.source], null));
        allRow.appendChild(td);
      }

      if (showAllGames) {
        const td = doc.createElement('td');
        const allSources = entries.map(e => e.source);
        td.appendChild(makeDownloadButton('Download', 'Download everything of all games', allSources, null));
        allRow.appendChild(td);
      }

      tbody.appendChild(allRow);
      table.appendChild(tbody);
      tableWrapEl.appendChild(table);
    }

    function render() {
      renderOpenGames();
      renderTable();
      updateDisabledState();
    }

    function upsertOpenEntry(entry) {
      const idx = openEntries.findIndex(e => e.key === entry.key);
      if (idx >= 0) openEntries[idx] = entry;
      else openEntries.push(entry);
      render();
    }

    function closeGame(key) {
      if (downloading) return;
      const idx = openEntries.findIndex(e => e.key === key);
      if (idx < 0) return;
      const [closed] = openEntries.splice(idx, 1);
      if (deps.AssetStudio) deps.AssetStudio.closeGame(closed.fileName);
      render();
      if (!openEntries.length) {
        setOpenStatus('Open one or more Bust a Groove, Bust a Groove 2 or Dance Summit 2001 game discs (.bin) to begin.', '');
      }
    }

    function openFirstGame(picked) {
      const danceSummit = picked.image.files.some(f => /^SLPM_620\.29$/i.test(f.path));
      const source = danceSummit
        ? deps.BulkAssets.fromDanceSummitDisc({ disc: picked.image })
        : deps.BulkAssets.fromBag1Disc({ disc: picked.image });
      upsertOpenEntry({ key: `${source.game}:${source.edition}`, source, fileName: picked.disc.name, hasDisc: true });
      return source;
    }

    async function openOnePicked(picked, restored) {
      if (picked.firstGame) return openFirstGame(picked);
      const archive = picked.archive;
      const exe = picked.exe;
      const stored = archive.stored || archive.bytes;
      const from = picked.disc ? picked.disc.name : (archive.from || '');
      let bytes = archive.bytes;
      let sha = archive.sha;
      let expanded = !!archive.expanded;
      let directory = archive.directory || null;

      if (!sha) {
        sha = await sha256Hex(stored, deps.crypto);
        if (deps.BustPackage && typeof deps.BustPackage.isCompressedArchive === 'function' && deps.BustPackage.isCompressedArchive(stored)) {
          if (!deps.LocalBust2) throw new Error('The compressed BUST2.BIN reader did not load.');
          setOpenStatus(`Expanding compressed ${archive.name}…`, '');
          const opened = await deps.LocalBust2.open(stored);
          if (opened.compressed) {
            bytes = await deps.LocalBust2.expand(opened);
            expanded = true;
            directory = opened.entries;
          }
        }
      }

      let catalog = null;
      if (deps.LocalSource && typeof deps.LocalSource.chooseCatalog === 'function') {
        const chosen = deps.LocalSource.chooseCatalog({
          bytes,
          sha,
          exe: exe ? exe.bytes : null,
          hosted: null,
          directory,
        });
        if (chosen.origin === 'need-exe' || !chosen.catalog) {
          throw new Error('Choose your game disc (.bin) to continue.');
        }
        catalog = chosen.catalog;
      } else if (deps.LocalCatalog && typeof deps.LocalCatalog.build === 'function') {
        if (!exe || !exe.bytes) throw new Error('Choose your game disc (.bin) to continue.');
        catalog = deps.LocalCatalog.build({ bust2: bytes, exe: exe.bytes, directory });
      }

      let editionInfo = { key: 'bag2:other', edition: '' };
      if (deps.GameVersion && typeof deps.GameVersion.identify === 'function') {
        const info = deps.GameVersion.archiveInfo(stored);
        const ceCredit = exe && exe.bytes ? deps.GameVersion.hasCeCredit(exe.bytes) : false;
        const ver = deps.GameVersion.identify({
          rows: info.rows,
          compressed: info.compressed || expanded,
          bust2Sha: sha,
          exeName: exe ? exe.name : null,
          ceCredit,
          layout: catalog && catalog.build ? catalog.build.layout : null,
        });
        editionInfo = editionFromVersion(ver);
      }

      let disc = null;
      if (picked.disc && deps.DiscImage && typeof deps.DiscImage.open === 'function') {
        try {
          disc = await deps.DiscImage.open(picked.disc);
        } catch (_err) {
          disc = null;
        }
      }

      const source = deps.BulkAssets.fromArchive({
        bust2: bytes,
        exe: exe ? exe.bytes : null,
        disc,
        catalog,
        edition: editionInfo.edition,
        guard: deps.ExportGuard ? deps.ExportGuard.create({ bust2: bytes, exe: exe ? exe.bytes : null }) : null,
      });

      upsertOpenEntry({
        key: editionInfo.key,
        source,
        fileName: from || archive.name || 'BUST2.BIN',
        hasDisc: Boolean(disc),
      });

      const rec = {
        name: from ? 'BUST2.BIN' : archive.name,
        from,
        bytes: stored,
        exe: exe ? { name: exe.name, bytes: exe.bytes } : null,
        discSha: null,
      };
      const saved = !restored && deps.GameFile && typeof deps.GameFile.save === 'function'
        ? deps.GameFile.save(rec).catch(() => null)
        : Promise.resolve(null);
      // The archive browser further down the page shows the same game.
      if (deps.AssetStudio) saved.then(id => deps.AssetStudio.openGame({ ...rec, id }, { auto: restored }));

      return source;
    }

    // `auto` marks a game this page opened by itself: it must not become the file the other open pages follow.
    async function openFiles(files, { auto = false } = {}) {
      const raw = Array.from(files || []);
      if (!raw.length) return;
      if (downloading) {
        setOpenStatus('Wait for the download to finish, or cancel it, before you open another game.', 'warn');
        return;
      }
      if (!deps.GameFile || typeof deps.GameFile.readPicked !== 'function') {
        setOpenStatus('The game disc reader did not load.', 'error');
        return;
      }

      // A multi-file pick can include several .bin discs (optionally alongside .cue files).
      const nonCue = raw.filter(f => !/\.cue$/i.test(f.name));
      const batches = nonCue.length > 1 ? nonCue.map(f => [f]) : [raw];
      const opened = [];
      const errors = [];
      let hint = '';

      for (const batch of batches) {
        try {
          setOpenStatus(`Reading ${batch.map(f => f.name).join(' and ')}…`, '');
          const picked = await deps.GameFile.readPicked(batch, msg => setOpenStatus(msg, ''), { firstGame: true });
          const src = await openOnePicked(picked, auto);
          if (picked.firstGame && deps.DiscAccess) hint = ` ${src.game === 'ds2001' ? deps.DiscAccess.REASON_DS2001 : deps.DiscAccess.REASON_BAG1}`;
          opened.push(sourceLabel(src));
        } catch (err) {
          errors.push(err && err.message ? err.message : String(err));
        }
      }

      if (errors.length && opened.length) {
        setOpenStatus(`Opened ${opened.join(', ')}. Could not open another file: ${errors.join(' ')}`, 'warn');
      } else if (errors.length) {
        setOpenStatus(errors.join(' '), 'error');
      } else if (opened.length) {
        setOpenStatus(`Opened ${opened.join(', ')}.${hint}`, 'ok');
      }
    }

    async function restoreSharedFile() {
      if (!deps.GameFile || typeof deps.GameFile.load !== 'function') return;
      try {
        const rec = await deps.GameFile.load();
        if (!rec || !rec.bytes) return;
        const label = rec.from || rec.name || 'BUST2.BIN';
        // The remembered disc has the songs too; the shared file does not.
        if (openEntries.some(e => e.hasDisc && e.fileName === label)) return;
        const picked = {
          archive: { name: label, bytes: rec.bytes, size: rec.bytes.length },
          exe: rec.exe || null,
          disc: null,
        };
        const src = await openOnePicked(picked, true);
        setOpenStatus(`Loaded ${sourceLabel(src)} from your opened game file. To download its songs too, choose the game disc (.bin) here.`, 'ok');
      } catch (_err) {
        // Ignore missing or unreadable shared file on start.
      }
    }

    async function fetchPackBytes(dancer) {
      const cacheKey = dancer.key || dancer.file;
      if (packCache.has(cacheKey)) return packCache.get(cacheKey);
      const resp = await deps.fetch(dancer.file);
      if (!resp || !resp.ok) {
        throw new Error(`Could not download ${dancer.name} (HTTP ${resp ? resp.status : 'error'}).`);
      }
      const raw = await gunzipBytes(
        await resp.arrayBuffer(),
        deps.DecompressionStream,
        deps.Blob,
        deps.Response
      );
      if (dancer.bytes != null && raw.length !== dancer.bytes) {
        throw new Error(`${dancer.name}'s pack failed its size check.`);
      }
      if (dancer.sha256) {
        const actualSha = await sha256Hex(raw, deps.crypto);
        if (actualSha && actualSha !== dancer.sha256) {
          throw new Error(`${dancer.name}'s pack failed its checksum.`);
        }
      }
      let payload = raw;
      if (deps.BustPackage && typeof deps.BustPackage.isPackage === 'function' && deps.BustPackage.isPackage(raw)) {
        const pkg = await deps.BustPackage.unpack(raw);
        payload = new Uint8Array(pkg.payload);
      }
      if (packCache.size > 24) packCache.delete(packCache.keys().next().value);
      packCache.set(cacheKey, payload);
      return payload;
    }

    async function loadPacks() {
      if (!deps.LocalSource || typeof deps.LocalSource.fetchJson !== 'function' || !deps.fetch) return;
      try {
        const index = await deps.LocalSource.fetchJson(
          'data/packs/index.json',
          u => deps.fetch(u, { cache: 'no-cache' })
        );
        if (!index) {
          packEntries = [];
          render();
          return;
        }
        const sources = deps.BulkAssets.fromPacks(index, { fetchPack: fetchPackBytes });
        packEntries = sources.map(src => ({
          key: `pack:${src.game}`,
          source: src,
          fileName: '',
          hasDisc: false,
        }));
        render();
      } catch (_err) {
        packEntries = [];
        render();
      }
    }

    function updateProgressUi(ev) {
      if (!ev) return;
      if (progressBarEl) {
        progressBarEl.max = ev.total || 1;
        progressBarEl.value = ev.done || 0;
      }
      if (progressTextEl) {
        if (ev.phase === 'prepare') {
          progressTextEl.textContent = `Preparing ${ev.category}: ${ev.done} of ${ev.total}`;
        } else {
          progressTextEl.textContent = `${ev.path} (${ev.done} of ${ev.total})`;
        }
      }
    }

    // The save dialog creates an empty file. A file that held something before still holds it after abort(), and stays.
    async function removeEmptyFile(handle) {
      try {
        if ((await handle.getFile()).size === 0) await handle.remove();
      } catch (_err) {}
    }

    async function runDownload({ plan, filename, pickerPromise }) {
      let writable = null;
      let handle = null;
      const chunks = [];
      let writer = null;

      downloading = true;
      activeAbort = null;
      updateDisabledState();

      try {
        if (pickerPromise) {
          try {
            handle = await pickerPromise;
          } catch (err) {
            // A dismissed save dialog is not an error.
            if (err && err.name === 'AbortError') return;
            throw err;
          }
          writable = await handle.createWritable();
          writer = deps.ZipWriter.create(chunk => writable.write(chunk));
        } else {
          writer = deps.ZipWriter.create(chunk => { chunks.push(chunk); });
        }

        if (progressPanelEl) progressPanelEl.hidden = false;
        if (progressBarEl) {
          progressBarEl.max = 1;
          progressBarEl.value = 0;
        }
        if (progressTextEl) progressTextEl.textContent = `Starting ${filename}…`;
        setSummaryLines('', [], [], '');

        activeAbort = new deps.AbortController();
        updateDisabledState();

        const result = await deps.BulkAssets.run({
          plan,
          writer,
          onProgress: updateProgressUi,
          signal: activeAbort.signal,
        });

        await writer.finish();
        if (writable) {
          await writable.close();
          writable = null;
        } else {
          const blob = new deps.Blob(chunks, { type: 'application/zip' });
          const url = deps.URL.createObjectURL(blob);
          const a = doc.createElement('a');
          a.href = url;
          a.download = filename;
          if (doc.body && typeof doc.body.appendChild === 'function') doc.body.appendChild(a);
          a.click();
          if (typeof a.remove === 'function') a.remove();
          deps.setTimeout(() => {
            try { deps.URL.revokeObjectURL(url); } catch (_e) {}
          }, 0);
        }

        if (progressTextEl) progressTextEl.textContent = 'Done.';
        const fileWord = result.files.length === 1 ? 'file' : 'files';
        const mainText = `Saved ${filename}: ${result.files.length} ${fileWord} written (${formatSize(writer.bytesWritten)}).`;
        setSummaryLines(mainText, result.failures, result.notes, result.failures.length ? 'warn' : 'ok');
      } catch (err) {
        if (writable) {
          try { await writable.abort(); } catch (_abortErr) {}
          writable = null;
          await removeEmptyFile(handle);
        }
        if (err && err.name === 'AbortError') {
          if (progressTextEl) progressTextEl.textContent = 'Cancelled.';
          setSummaryLines('Download cancelled.', [], [], '');
        } else {
          if (progressTextEl) progressTextEl.textContent = 'Download failed.';
          setSummaryLines(err && err.message ? err.message : String(err), [], [], 'error');
        }
      } finally {
        downloading = false;
        activeAbort = null;
        updateDisabledState();
      }
    }

    function startDownload(sources, categories) {
      if (downloading || !sources || !sources.length) return;
      const planOpts = categories ? { categories } : undefined;
      const plan = deps.BulkAssets.plan(sources, planOpts);
      const filename = deps.BulkAssets.archiveName(sources, planOpts);
      const hasPicker = typeof win.showSaveFilePicker === 'function';

      let pickerPromise = null;
      if (hasPicker) {
        // Ask for the destination synchronously inside the click gesture before any await.
        try {
          pickerPromise = win.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
          });
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (progressPanelEl) progressPanelEl.hidden = false;
          setSummaryLines(err && err.message ? err.message : String(err), [], [], 'error');
          return;
        }
      } else {
        const needsMemWarn = !categories || categories.includes('animations');
        if (needsMemWarn && typeof win.confirm === 'function') {
          const ok = win.confirm('Your browser keeps this download in memory until it finishes. Continue?');
          if (!ok) return;
        }
      }

      runDownload({ plan, filename, pickerPromise });
    }

    if (gameFileInput) {
      gameFileInput.addEventListener('change', () => {
        const picked = gameFileInput.files;
        if (picked && picked.length) openFiles(picked);
        gameFileInput.value = '';
      });
    }

    if (cancelBtnEl) {
      cancelBtnEl.addEventListener('click', () => {
        if (activeAbort) activeAbort.abort();
      });
    }

    const gamesBar = deps.GameFilesBar && typeof deps.GameFilesBar.attach === 'function'
      ? deps.GameFilesBar.attach({
        input: gameFileInput,
        container: $('gameFilesBar'),
        load: (files, how) => openFiles(files, { auto: Boolean(how && how.auto) }),
        accepts: ['bag2us', 'bag2ce', 'bag2jp', 'bag1us', 'bag1jp', 'ds2001'],
        onStatus: msg => setOpenStatus(msg, 'warn'),
      })
      : null;

    async function openAtStart() {
      if (gamesBar) await gamesBar.autoOpenAll();
      await restoreSharedFile();
    }

    render();
    const ready = Promise.all([openAtStart(), loadPacks()]);

    return {
      ready,
      openFiles,
      closeGame,
      render,
      getSources: () => allEntries().map(e => e.source),
    };
  }

  if (typeof document !== 'undefined' && !(typeof module === 'object' && module.exports)) {
    const start = () => {
      if (document.getElementById('gameFile')) init();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }

  return { init, formatSize, sourceLabel };
});
