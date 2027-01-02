/* New CE web tooling: shared BUST2.BIN across all tool pages.
   Any tool page can save the opened BUST2.BIN (and optional PS1 executable) as Blobs in IndexedDB
   so the other pages open the same file automatically without asking twice.
   One database, one store, one record ('current'). Stays in this browser. */
(function (root) {
  'use strict';
  const DB = 'bag2ce-game-file', STORE = 'file', KEY = 'current', CHANNEL = 'bag2ce-game-file';
  let chain = Promise.resolve();
  let seq = 0;
  const ownIds = new Set();

  function makeId() {
    seq++;
    return Date.now().toString(36) + '-' + seq + '-' + Math.random().toString(36).slice(2, 10);
  }

  function open() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('Browser storage is unavailable.')); return; }
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames || !db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('Browser storage is unavailable.'));
      r.onblocked = () => reject(new Error('Browser storage is blocked.'));
    });
  }

  async function tx(mode, fn) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        let done = false;
        const fail = err => { if (!done) { done = true; reject(err || new Error('Browser storage failed.')); } };
        const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
        const out = fn(s);
        t.oncomplete = () => { if (!done) { done = true; resolve(out && 'result' in out ? out.result : out); } };
        t.onerror = () => fail(t.error || (out && out.error));
        t.onabort = () => fail(t.error || (out && out.error) || new Error('Browser storage aborted the write.'));
      });
    } finally {
      db.close();
    }
  }

  function serial(fn) {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  }

  function postSaved(id) {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const ch = new BroadcastChannel(CHANNEL);
      ch.postMessage({ id });
      if (typeof ch.close === 'function') ch.close();
    } catch (e) { /* BroadcastChannel unavailable */ }
  }

  async function toBytes(blob) {
    return blob instanceof Uint8Array ? blob : new Uint8Array(await blob.arrayBuffer());
  }

  async function isDiscImage(file) {
    if (!file || typeof file.slice !== 'function' || (typeof file.size === 'number' && file.size < 12)) return false;
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (head.length < 12 || head[0] !== 0x00 || head[11] !== 0x00) return false;
    for (let i = 1; i <= 10; i++) if (head[i] !== 0xff) return false;
    return true;
  }

  const FIRST_GAME = /^(SCUS_942\.63|SLPS_012\.32)$/i;
  const DANCE_SUMMIT = /^SLPM_620\.29$/i;

  /* What a page that only works with Bust a Groove 2 says about a disc of the first game or of Dance Summit 2001, or null
     for another disc. */
  function firstGameMessage(name, files) {
    if (files.some(f => DANCE_SUMMIT.test(f.path))) {
      return `${name} is Dance Summit 2001. This page only works with Bust a Groove 2. To download its dancers and stages, open the disc in step 01 of the Asset Exporter page.`;
    }
    if (!files.some(f => FIRST_GAME.test(f.path))) return null;
    return `${name} is the first Bust a Groove. This page only works with Bust a Groove 2. To download the first game's dancer models and stages, open the disc in step 01 of the Asset Exporter page.`;
  }

  /* firstGame: true for a page that can use a disc of the first Bust a Groove or of Dance Summit 2001. It gets
     { firstGame: true, image, disc }. */
  async function readDisc(file, status, { firstGame = false } = {}) {
    if (typeof status === 'function') status(`Reading the disc image ${file.name}…`);
    const image = await root.DiscImage.open(file);
    const first = firstGameMessage(file.name, image.files);
    if (first && firstGame) return { firstGame: true, image, disc: file };
    if (first) throw new Error(first);
    const hasGame = image.files.some(f => f.path === 'BUST2.BIN');
    if (!hasGame && firstGame) throw new Error(`${file.name} is not a disc this page knows. It reads Bust a Groove, Bust a Groove 2 and Dance Summit 2001 (Japan).`);
    if (!hasGame) throw new Error(`${file.name} has no BUST2.BIN, so it is not a Bust a Groove 2 disc.`);
    const isBoot = root.GameVersion && typeof root.GameVersion.isBootFile === 'function'
      ? p => root.GameVersion.isBootFile(p)
      : p => /^S[A-Z]{3}_\d{3}\.\d{2}$/.test(p);
    const boot = image.files.find(f => isBoot(f.path));
    const bytes = await image.readFile('BUST2.BIN');
    return {
      archive: { name: file.name, bytes, size: bytes.length },
      exe: boot ? { name: boot.path, bytes: await image.readFile(boot.path) } : null,
      disc: file,
    };
  }

  async function loneFileMessage(file) {
    if (!file || typeof file.slice !== 'function') return null;
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const magic = String.fromCharCode(...head);
    if (magic.startsWith('DF2_') || magic === 'PS-X EXE') {
      return `${file.name} is only one file from inside the game disc. Choose the whole game disc (.bin) instead.`;
    }
    return null;
  }

  async function readPicked(files, status, options) {
    const raw = Array.from(files || []);
    if (!raw.length) throw new Error('Choose one game disc (.bin).');
    const list = raw.length > 1 ? raw.filter(f => !/\.cue$/i.test(f.name)) : raw;
    if (list.length === 0 || (list.length === 1 && /\.cue$/i.test(list[0].name))) {
      const cue = list[0] || raw[0];
      throw new Error(`${cue.name} is only the small text file next to the disc. Choose the .bin file beside it.`);
    }
    for (const file of list) {
      const msg = await loneFileMessage(file);
      if (msg) throw new Error(msg);
    }
    if (list.length !== 1) throw new Error('Choose one game disc (.bin).');
    const picked = await readDisc(list[0], status, options);
    if (picked && picked.disc && !picked.firstGame) shellWindow()[OPEN_DISC] = picked.disc;
    return picked;
  }

  // The tool pages share one window. A disc opened on one of them stays readable for the others until
  // the window closes, without a copy: only the reference to the file is kept.
  const OPEN_DISC = 'bag2OpenDisc';
  function shellWindow() {
    try { if (root.top && root.top.location.origin === root.location.origin) return root.top; } catch (e) {}
    return root;
  }
  const openDisc = () => shellWindow()[OPEN_DISC] || null;

  function isShowing() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
    if (root.PageTabs && typeof root.PageTabs.isShowing === 'function') {
      try { if (!root.PageTabs.isShowing(root)) return false; } catch (e) {}
    }
    return true;
  }

  function follow({ apply, current } = {}) {
    if (typeof BroadcastChannel === 'undefined' || typeof apply !== 'function') return () => {};
    let ch;
    try { ch = new BroadcastChannel(CHANNEL); } catch (e) { return () => {}; }
    let pendingId = null;
    let loading = false;
    let closed = false;

    const same = id => !id || ownIds.has(id) || (typeof current === 'function' && id === current());

    async function flush() {
      if (closed || loading || !pendingId || !isShowing()) return;
      if (same(pendingId)) { pendingId = null; return; }
      loading = true;
      try {
        while (!closed && pendingId && isShowing()) {
          if (same(pendingId)) { pendingId = null; break; }
          const want = pendingId;
          pendingId = null;
          let rec;
          try { rec = await GameFile.load(); } catch (e) { break; }
          if (closed) break;
          if (!rec || !rec.id) continue;
          if (pendingId && pendingId !== rec.id) continue;
          if (pendingId === rec.id) pendingId = null;
          if (same(rec.id)) continue;
          if (!isShowing()) { pendingId = rec.id; break; }
          try { await apply(rec); } catch (e) {}
        }
      } finally {
        loading = false;
      }
      if (!closed && pendingId && isShowing()) flush();
    }

    const onMessage = ev => {
      const id = ev && ev.data && ev.data.id;
      if (!id || same(id)) return;
      pendingId = id;
      flush();
    };
    const onShow = () => { flush(); };

    if (typeof ch.addEventListener === 'function') ch.addEventListener('message', onMessage);
    else ch.onmessage = onMessage;
    if (typeof root.addEventListener === 'function') root.addEventListener('pagetab:show', onShow);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onShow);

    return () => {
      closed = true;
      if (typeof ch.removeEventListener === 'function') ch.removeEventListener('message', onMessage);
      else if (ch.onmessage === onMessage) ch.onmessage = null;
      if (typeof ch.close === 'function') ch.close();
      if (typeof root.removeEventListener === 'function') root.removeEventListener('pagetab:show', onShow);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onShow);
    };
  }

  const GameFile = {
    save({ name, from, bytes, exe = null, discSha = null }) {
      const id = makeId();
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const blob = new Blob([data], { type: 'application/octet-stream' });
      let exeRec = null;
      if (exe && exe.bytes) {
        const exeData = exe.bytes instanceof Uint8Array ? exe.bytes : new Uint8Array(exe.bytes);
        exeRec = { name: String(exe.name || ''), blob: new Blob([exeData], { type: 'application/octet-stream' }) };
      }
      const rec = {
        id,
        name: String(name || ''),
        from: String(from || ''),
        blob,
        exe: exeRec,
        discSha: discSha ? String(discSha) : null,
        saved: new Date().toISOString()
      };
      ownIds.add(id);
      return serial(async () => {
        await tx('readwrite', s => s.delete(KEY));
        await tx('readwrite', s => s.put(rec, KEY));
        postSaved(id);
        return id;
      });
    },
    setDiscSha(id, sha) {
      // Read and write in one transaction, so a file saved by another page in between is never overwritten.
      return serial(async () => {
        let found = false;
        await tx('readwrite', s => {
          const r = s.get(KEY);
          r.onsuccess = () => {
            if (!r.result || r.result.id !== id) return;
            found = true;
            s.put(Object.assign({}, r.result, { discSha: sha ? String(sha) : null }), KEY);
          };
        });
        return found;
      });
    },
    load() {
      return serial(async () => {
        const rec = await tx('readonly', s => s.get(KEY));
        if (!rec) return null;
        const bytes = await toBytes(rec.blob);
        const exe = rec.exe && rec.exe.blob ? { name: rec.exe.name || '', bytes: await toBytes(rec.exe.blob) } : null;
        return {
          id: rec.id || null,
          name: rec.name,
          from: rec.from || '',
          bytes,
          exe,
          discSha: rec.discSha || null,
          saved: rec.saved
        };
      });
    },
    clear() {
      return serial(() => tx('readwrite', s => s.delete(KEY)));
    },
    follow,
    isDiscImage,
    loneFileMessage, firstGameMessage,
    readPicked,
    openDisc
  };
  root.GameFile = GameFile;
})(typeof window !== 'undefined' ? window : globalThis);
