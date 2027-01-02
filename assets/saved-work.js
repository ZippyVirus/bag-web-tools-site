/* New CE web tooling: autosave unfinished work in IndexedDB per page and game file.
   Keeps each file's work separate by fileKey, guards against two tabs overwriting each other
   with a per-record revision counter, and flushes on page hide or tab switch. */
(function (root) {
  'use strict';

  const DB = 'bag2ce-saved-work';
  const STORE = 'work';
  const MAX_WAIT = 5000;
  const BACKUP_PREFIX = 'bag2ce-saved-work:';
  const MAX_BACKUP_CHARS = 1000000;

  function makeKey(page, fileKey) {
    return String(page) + '|' + String(fileKey);
  }

  function getIndexedDB() {
    if (root && typeof root.indexedDB !== 'undefined' && root.indexedDB !== null) return root.indexedDB;
    if (typeof indexedDB !== 'undefined' && indexedDB !== null) return indexedDB;
    return null;
  }

  function getLocalStorage() {
    try {
      if (root && typeof root.localStorage !== 'undefined' && root.localStorage !== null) return root.localStorage;
      if (typeof localStorage !== 'undefined' && localStorage !== null) return localStorage;
    } catch (e) {}
    return null;
  }

  function removeBackupKey(key) {
    try {
      const ls = getLocalStorage();
      if (ls && typeof ls.removeItem === 'function') ls.removeItem(BACKUP_PREFIX + key);
    } catch (e) {}
  }

  // IndexedDB handles binary and built-in types that JSON would mangle or drop,
  // so skip the localStorage emergency copy when any of them appear inside the data.
  function canSurviveJson(rootVal) {
    const state = new Map();
    function walk(v) {
      if (v === null || v === undefined) return true;
      const t = typeof v;
      if (t === 'number') return Number.isFinite(v);
      if (t === 'boolean' || t === 'string') return true;
      if (t !== 'object') return false;
      if (ArrayBuffer.isView(v)) return false;
      const tag = Object.prototype.toString.call(v);
      if (
        tag === '[object ArrayBuffer]' ||
        tag === '[object SharedArrayBuffer]' ||
        tag === '[object Blob]' ||
        tag === '[object File]' ||
        tag === '[object Map]' ||
        tag === '[object Set]' ||
        tag === '[object Date]' ||
        tag === '[object RegExp]'
      ) return false;
      if (typeof Blob === 'function' && v instanceof Blob) return false;
      if (root && typeof root.Blob === 'function' && v instanceof root.Blob) return false;
      const st = state.get(v);
      if (st === 1) return false;
      if (st === 2) return true;
      state.set(v, 1);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          // JSON turns a hole or undefined in a list into null.
          if (v[i] === undefined || !walk(v[i])) return false;
        }
      } else {
        const keys = Object.keys(v);
        for (let i = 0; i < keys.length; i++) {
          if (!walk(v[keys[i]])) return false;
        }
      }
      state.set(v, 2);
      return true;
    }
    return walk(rootVal);
  }

  function readBackupKey(key) {
    try {
      const ls = getLocalStorage();
      if (!ls || typeof ls.getItem !== 'function') return null;
      const raw = ls.getItem(BACKUP_PREFIX + key);
      if (typeof raw !== 'string' || !raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        removeBackupKey(key);
        return null;
      }
      if (typeof parsed.rev !== 'number' || typeof parsed.id !== 'string') {
        removeBackupKey(key);
        return null;
      }
      if (parsed.deleted !== true && !('data' in parsed)) {
        removeBackupKey(key);
        return null;
      }
      return parsed;
    } catch (e) {
      removeBackupKey(key);
      return null;
    }
  }

  function writeBackupKey(key, data, rev, id, now) {
    try {
      const ls = getLocalStorage();
      if (!ls || typeof ls.setItem !== 'function') return;
      const isDeleted = data === null;
      if (!isDeleted && !canSurviveJson(data)) {
        // Drop any older copy so a skipped newer edit cannot leave stale data behind.
        removeBackupKey(key);
        return;
      }
      const payload = {
        data: isDeleted ? null : data,
        deleted: isDeleted,
        rev,
        id,
        saved: new Date(now()).toISOString()
      };
      const json = JSON.stringify(payload);
      if (typeof json !== 'string' || json.length > MAX_BACKUP_CHARS) {
        removeBackupKey(key);
        return;
      }
      ls.setItem(BACKUP_PREFIX + key, json);
    } catch (e) {
      removeBackupKey(key);
    }
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const idb = getIndexedDB();
      if (!idb) { reject(new Error('Browser storage is unavailable.')); return; }
      const r = idb.open(DB, 1);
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
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        let done = false;
        const fail = err => { if (!done) { done = true; reject(err || new Error('Browser storage failed.')); } };
        const t = db.transaction(STORE, mode);
        const s = t.objectStore(STORE);
        let out;
        try {
          out = fn(s, t, fail);
        } catch (err) {
          try { if (typeof t.abort === 'function') t.abort(); } catch (e) {}
          fail(err);
          return;
        }
        t.oncomplete = () => { if (!done) { done = true; resolve(out && 'result' in out ? out.result : out); } };
        t.onerror = () => fail(t.error || (out && out.error));
        t.onabort = () => fail(t.error || (out && out.error) || new Error('Browser storage aborted the write.'));
      });
    } finally {
      db.close();
    }
  }

  function failMessage(err) {
    if (err && err.name === 'QuotaExceededError') {
      return 'Your work is not saved because browser storage is full. Export your work or clear space, then try again.';
    }
    return 'Your work is not saved because browser storage failed. Export your work or try again in a moment.';
  }

  async function read(page, fileKey) {
    const key = makeKey(page, fileKey);
    const rec = await tx('readonly', s => s.get(key));
    if (!rec) return null;
    return { data: rec.data, rev: rec.rev, id: rec.id || '', saved: rec.saved };
  }

  async function list(page) {
    const want = String(page);
    const all = await tx('readonly', s => {
      if (typeof s.getAll === 'function') return s.getAll();
      const rows = [];
      if (typeof s.openCursor === 'function') {
        const cur = s.openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          rows.push(c.value);
          c.continue();
        };
      }
      return rows;
    });
    const out = [];
    for (const rec of all || []) {
      if (!rec || rec.page !== want) continue;
      out.push({ fileKey: rec.fileKey, rev: rec.rev, saved: rec.saved });
    }
    out.sort((a, b) => {
      const diff = Date.parse(b.saved) - Date.parse(a.saved);
      if (diff !== 0 && !Number.isNaN(diff)) return diff;
      if (a.saved !== b.saved) return a.saved < b.saved ? 1 : -1;
      return b.rev - a.rev;
    });
    return out;
  }

  async function clear(page, fileKey) {
    const key = makeKey(page, fileKey);
    await tx('readwrite', s => s.delete(key));
    removeBackupKey(key);
  }

  // rev restarts at 1 when work is cleared and saved again, so each new record also gets its own id.
  // Without it, a tab that last saw rev 1 of the old record would overwrite rev 1 of the new one.
  function newId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  function writeRecord(page, fileKey, data, expectedRev, expectedId, force, now) {
    const key = makeKey(page, fileKey);
    // Read stored rev and write in one transaction so another tab cannot slip in between.
    return tx('readwrite', (s, t, fail) => {
      const outcome = { status: 'saved', rev: expectedRev, id: expectedId };
      const r = s.get(key);
      r.onsuccess = () => {
        try {
          const existing = r.result;
          const storedRev = existing && typeof existing.rev === 'number' ? existing.rev : 0;
          const storedId = (existing && existing.id) || '';
          if (!force && (storedRev !== expectedRev || storedId !== expectedId)) {
            outcome.status = 'conflict';
            outcome.rev = storedRev;
            outcome.id = storedId;
            return;
          }
          if (data === null) {
            s.delete(key);
            outcome.rev = 0;
            outcome.id = '';
          } else {
            const nextRev = storedRev + 1;
            const id = storedId || newId();
            s.put({
              page: String(page),
              fileKey: String(fileKey),
              data,
              rev: nextRev,
              id,
              saved: new Date(now()).toISOString()
            }, key);
            outcome.rev = nextRev;
            outcome.id = id;
          }
        } catch (err) {
          try { if (typeof t.abort === 'function') t.abort(); } catch (e) {}
          fail(err);
        }
      };
      return outcome;
    });
  }

  function bind(opts = {}) {
    const page = String(opts.page);
    const fileKey = String(opts.fileKey);
    const collect = opts.collect;
    const delay = opts.delay == null ? 800 : opts.delay;
    const onState = opts.onState;
    const setT = typeof opts.setTimeout === 'function'
      ? opts.setTimeout
      : (root && typeof root.setTimeout === 'function' ? root.setTimeout.bind(root) : setTimeout);
    const clearT = typeof opts.clearTimeout === 'function'
      ? opts.clearTimeout
      : (root && typeof root.clearTimeout === 'function' ? root.clearTimeout.bind(root) : clearTimeout);
    const now = typeof opts.now === 'function'
      ? opts.now
      : () => (root && root.Date ? root.Date.now() : Date.now());

    const key = makeKey(page, fileKey);

    // Start at 0 before restore() so existing work is never overwritten without reading it first.
    let seenRev = 0;
    let seenId = '';
    let dirty = false;
    let firstDirtyAt = null;
    let timer = null;
    let inFlight = null;
    let resaveNeeded = false;
    let disposed = false;

    function notify(state, text) {
      if (typeof onState !== 'function') return;
      try {
        onState(state, text || '');
      } catch (e) { /* Errors inside onState must not break saving. */ }
    }

    function clearTimer() {
      if (timer !== null) {
        clearT(timer);
        timer = null;
      }
    }

    function removeBackup() {
      removeBackupKey(key);
    }

    // Work from an emergency copy, until the page reports its first own edit. The page has not applied it yet, or could not:
    // collect() would give the empty page, and saving that would delete the stored work.
    let recovered = null;

    function currentData() {
      if (recovered) return recovered.data;
      return typeof collect === 'function' ? collect() : null;
    }

    function writeBackup() {
      let data;
      try {
        data = currentData();
      } catch (e) {
        removeBackup();
        return;
      }
      writeBackupKey(key, data, seenRev, seenId, now);
    }

    function runSave(force) {
      clearTimer();
      if (inFlight) {
        if (force) {
          return inFlight.then(() => runSave(true));
        }
        return inFlight;
      }
      if (!dirty && !force) return Promise.resolve(false);

      const p = (async () => {
        let doForce = !!force;
        while (true) {
          resaveNeeded = false;
          let data;
          try {
            data = currentData();
          } catch (err) {
            firstDirtyAt = null;
            notify('failed', failMessage(err));
            return false;
          }

          notify('saving', 'Saving your work…');

          try {
            const res = await writeRecord(page, fileKey, data, seenRev, seenId, doForce, now);
            if (res.status === 'conflict') {
              firstDirtyAt = null;
              notify('conflict', 'Another tab saved newer work for this file. Choose "Keep mine" to replace it or "Use theirs" to load the newer work.');
              return false;
            }
            seenRev = res.rev;
            seenId = res.id;
            if (resaveNeeded) {
              doForce = false;
              continue;
            }
            dirty = false;
            firstDirtyAt = null;
            removeBackup();
            notify('saved', 'Saved.');
            return true;
          } catch (err) {
            resaveNeeded = false;
            firstDirtyAt = null;
            notify('failed', failMessage(err));
            return false;
          }
        }
      })();

      inFlight = p;
      p.finally(() => { if (inFlight === p) inFlight = null; });
      return p;
    }

    async function restore() {
      const rec = await read(page, fileKey);
      const storedRev = rec ? rec.rev : 0;
      const storedId = rec ? rec.id : '';
      seenRev = storedRev;
      seenId = storedId;

      const backup = readBackupKey(key);
      if (backup) {
        if (backup.rev === storedRev && backup.id === storedId) {
          if (backup.deleted) {
            if (rec) {
              recovered = { data: null };
              markDirty();
            } else removeBackup();
            return null;
          }
          recovered = { data: backup.data };
          markDirty();
          return backup.data;
        }
        // Stored rev/id changed, so another tab saved newer work; discard the stale copy.
        removeBackup();
      }

      return rec ? rec.data : null;
    }

    function touch() {
      if (disposed) return;
      recovered = null;
      markDirty();
    }

    function markDirty() {
      if (disposed) return;
      const t = now();
      if (!dirty) {
        dirty = true;
        firstDirtyAt = t;
      } else if (firstDirtyAt === null) {
        firstDirtyAt = t;
      }
      if (inFlight) {
        resaveNeeded = true;
        return;
      }
      clearTimer();
      const remainingCap = Math.max(0, MAX_WAIT - (t - firstDirtyAt));
      const wait = Math.min(delay, remainingCap);
      timer = setT(() => {
        timer = null;
        runSave(false);
      }, wait);
    }

    function flush() {
      clearTimer();
      if (inFlight) return inFlight;
      if (!dirty) return Promise.resolve(false);
      return runSave(false);
    }

    function keepMine() {
      clearTimer();
      dirty = true;
      return runSave(true);
    }

    async function takeTheirs() {
      clearTimer();
      if (inFlight) await inFlight;
      const rec = await read(page, fileKey);
      seenRev = rec ? rec.rev : 0;
      seenId = rec ? rec.id : '';
      dirty = false;
      recovered = null;
      firstDirtyAt = null;
      resaveNeeded = false;
      removeBackup();
      return rec ? rec.data : null;
    }

    async function clearWork() {
      clearTimer();
      dirty = false;
      recovered = null;
      firstDirtyAt = null;
      resaveNeeded = false;
      if (inFlight) await inFlight;
      await clear(page, fileKey);
      seenRev = 0;
      seenId = '';
      removeBackup();
    }

    const doc = (root && root.document) || (typeof document !== 'undefined' ? document : null);
    const onVisibility = () => {
      if (doc && doc.visibilityState === 'hidden' && dirty) {
        writeBackup();
        flush();
      }
    };
    const onPageHide = () => {
      if (dirty) {
        writeBackup();
        flush();
      }
    };

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', onVisibility);
    }
    if (root && typeof root.addEventListener === 'function') {
      root.addEventListener('pagehide', onPageHide);
    }

    async function dispose() {
      disposed = true;
      // Write the emergency copy synchronously before awaiting IndexedDB, because
      // a page's own pagehide listener can call dispose() before ours runs.
      if (dirty) writeBackup();
      try {
        await flush();
      } finally {
        clearTimer();
        if (doc && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('visibilitychange', onVisibility);
        }
        if (root && typeof root.removeEventListener === 'function') {
          root.removeEventListener('pagehide', onPageHide);
        }
      }
    }

    return {
      restore,
      touch,
      flush,
      keepMine,
      takeTheirs,
      clear: clearWork,
      dispose
    };
  }

  const api = {
    read,
    list,
    clear,
    bind
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SavedWork = api;
})(typeof window !== 'undefined' ? window : globalThis);
