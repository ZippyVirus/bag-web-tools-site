/* New CE web tooling: remember one game disc per version using File System Access handles.
   Stores handles in IndexedDB so a later visit can reopen the same file with one click,
   never copying the whole disc and never asking for write access. */
(function (root) {
  'use strict';

  const DB = 'bag2ce-remembered-files';
  const FILES = 'files';
  const META = 'meta';
  const LAST_KEY = 'last';
  const CHANNEL = 'bag2ce-remembered-files';

  const VERSIONS = Object.freeze([
    Object.freeze({ id: 'bag1us', label: 'Bust a Groove (US)' }),
    Object.freeze({ id: 'bag1jp', label: 'Bust A Move (JP)' }),
    Object.freeze({ id: 'bag2us', label: 'Bust a Groove 2 (US)' }),
    Object.freeze({ id: 'bag2jp', label: 'Bust A Move 2 (JP)' }),
    Object.freeze({ id: 'bag2ce', label: 'Bust a Groove 2 Community Edition' }),
    Object.freeze({ id: 'ds2001', label: 'Dance Summit 2001' })
  ]);

  const VERSION_IDS = new Set(VERSIONS.map(v => v.id));
  const listeners = new Set();
  const ownIds = new Set();
  let seq = 0;

  function makeId() {
    seq++;
    return Date.now().toString(36) + '-' + seq + '-' + Math.random().toString(36).slice(2, 10);
  }

  function checkVersion(version) {
    if (typeof version !== 'string' || !VERSION_IDS.has(version)) {
      throw new Error(`Unknown game version "${String(version)}".`);
    }
    return version;
  }

  function getIndexedDB() {
    if (root && typeof root.indexedDB !== 'undefined' && root.indexedDB !== null) return root.indexedDB;
    if (typeof indexedDB !== 'undefined' && indexedDB !== null) return indexedDB;
    return null;
  }

  function getBroadcastChannel() {
    if (root && typeof root.BroadcastChannel === 'function') return root.BroadcastChannel;
    if (typeof BroadcastChannel === 'function') return BroadcastChannel;
    return null;
  }

  function supported() {
    const picker = root && typeof root.showOpenFilePicker === 'function'
      ? root.showOpenFilePicker
      : (typeof showOpenFilePicker === 'function' ? showOpenFilePicker : null);
    return typeof picker === 'function' && getIndexedDB() !== null;
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const idb = getIndexedDB();
      if (!idb) { reject(new Error('Browser storage is unavailable.')); return; }
      const r = idb.open(DB, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames || !db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
        if (!db.objectStoreNames || !db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('Browser storage is unavailable.'));
      r.onblocked = () => reject(new Error('Browser storage is blocked.'));
    });
  }

  async function tx(stores, mode, fn) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        let done = false;
        const fail = err => { if (!done) { done = true; reject(err || new Error('Browser storage failed.')); } };
        const t = db.transaction(stores, mode);
        let out;
        try {
          out = fn(t);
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

  function notifyChange(detail) {
    const payload = Object.assign({ id: makeId() }, detail);
    ownIds.add(payload.id);
    for (const fn of Array.from(listeners)) {
      try { fn(detail); } catch (e) {}
    }
    const BC = getBroadcastChannel();
    if (!BC) return;
    try {
      const ch = new BC(CHANNEL);
      ch.postMessage(payload);
      if (typeof ch.close === 'function') ch.close();
    } catch (e) { /* BroadcastChannel unavailable */ }
  }

  function publicRecord(rec) {
    return {
      version: rec.version,
      name: rec.name,
      size: rec.size,
      lastModified: rec.lastModified,
      saved: rec.saved
    };
  }

  async function pick() {
    const picker = root && typeof root.showOpenFilePicker === 'function'
      ? root.showOpenFilePicker
      : (typeof showOpenFilePicker === 'function' ? showOpenFilePicker : null);
    if (typeof picker !== 'function') {
      throw new Error('This browser cannot pick remembered files. Use the file button to choose your game disc.');
    }
    let handles;
    try {
      handles = await picker.call(root, { multiple: false });
    } catch (err) {
      if (err && err.name === 'AbortError') return null;
      throw err;
    }
    if (!handles || !handles.length) return null;
    const handle = handles[0];
    const file = await handle.getFile();
    return { file, handle };
  }

  async function fromDrop(item) {
    if (!item || (item.kind && item.kind !== 'file')) return null;
    // Call synchronously before any await: the browser clears DataTransfer after the drop handler returns.
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
    const handlePromise = typeof item.getAsFileSystemHandle === 'function'
      ? item.getAsFileSystemHandle()
      : null;

    if (entry && entry.isDirectory) return null;

    let handle = null;
    if (handlePromise) {
      try {
        handle = await handlePromise;
      } catch (e) {
        handle = null;
      }
      if (handle && handle.kind && handle.kind !== 'file') return null;
    }

    let resolvedFile = file;
    if (!resolvedFile && handle && typeof handle.getFile === 'function') {
      try {
        resolvedFile = await handle.getFile();
      } catch (e) {
        resolvedFile = null;
      }
    }
    if (!resolvedFile) return null;
    return { file: resolvedFile, handle: handle || null };
  }

  async function remember(version, { handle, file } = {}) {
    checkVersion(version);
    if (!handle) throw new Error('A file handle is needed to remember this game disc.');
    const rec = {
      version,
      handle,
      name: String((file && file.name) || handle.name || ''),
      size: file && typeof file.size === 'number' ? file.size : null,
      lastModified: file && typeof file.lastModified === 'number' ? file.lastModified : null,
      saved: new Date().toISOString()
    };
    await tx([FILES, META], 'readwrite', t => {
      t.objectStore(FILES).put(rec, version);
      t.objectStore(META).put(version, LAST_KEY);
    });
    notifyChange({ action: 'remember', version });
    return publicRecord(rec);
  }

  async function list() {
    const found = await tx(FILES, 'readonly', t => {
      const store = t.objectStore(FILES);
      const out = new Map();
      for (const v of VERSIONS) {
        const r = store.get(v.id);
        r.onsuccess = () => { if (r.result) out.set(v.id, r.result); };
      }
      return out;
    });
    const records = [];
    for (const v of VERSIONS) {
      const rec = found.get(v.id);
      if (rec) records.push(publicRecord(rec));
    }
    return records;
  }

  async function last() {
    return tx([META, FILES], 'readonly', t => {
      const out = { result: null };
      const metaReq = t.objectStore(META).get(LAST_KEY);
      metaReq.onsuccess = () => {
        const version = metaReq.result;
        if (!version || !VERSION_IDS.has(version)) return;
        const fileReq = t.objectStore(FILES).get(version);
        fileReq.onsuccess = () => {
          if (fileReq.result) out.result = version;
        };
      };
      return out;
    });
  }

  async function open(version, { ask = false } = {}) {
    checkVersion(version);
    const rec = await tx(FILES, 'readonly', t => t.objectStore(FILES).get(version));
    if (!rec || !rec.handle) {
      return { state: 'none', file: null, changed: false, name: null };
    }
    const handle = rec.handle;
    const savedName = rec.name || handle.name || '';

    // Check read permission before touching the file; request only after a click when prompted.
    if (typeof handle.queryPermission === 'function') {
      let perm = await handle.queryPermission({ mode: 'read' });
      if (perm !== 'granted') {
        if (ask && perm === 'prompt' && typeof handle.requestPermission === 'function') {
          perm = await handle.requestPermission({ mode: 'read' });
        }
        if (perm !== 'granted') {
          return { state: 'needs-click', file: null, changed: false, name: savedName };
        }
      }
    }

    let file;
    try {
      file = await handle.getFile();
    } catch (err) {
      if (err && err.name === 'NotFoundError') {
        return { state: 'missing', file: null, changed: false, name: savedName };
      }
      if (err && err.name === 'NotAllowedError') {
        return { state: 'needs-click', file: null, changed: false, name: savedName };
      }
      throw err;
    }

    const size = typeof file.size === 'number' ? file.size : null;
    const lastModified = typeof file.lastModified === 'number' ? file.lastModified : null;
    const name = String(file.name || savedName);
    const changed = size !== rec.size || lastModified !== rec.lastModified;

    const updated = {
      version,
      handle,
      name,
      size,
      lastModified,
      saved: new Date().toISOString()
    };
    // The disc was read, so full browser storage must not stop the person from using it.
    try {
      await tx([FILES, META], 'readwrite', t => {
        t.objectStore(FILES).put(updated, version);
        t.objectStore(META).put(version, LAST_KEY);
      });
    } catch (e) { /* The older record stays and still opens the file. */ }

    return { state: 'ready', file, changed, name };
  }

  async function forget(version) {
    checkVersion(version);
    await tx([FILES, META], 'readwrite', t => {
      const filesStore = t.objectStore(FILES);
      const metaStore = t.objectStore(META);
      filesStore.delete(version);
      const r = metaStore.get(LAST_KEY);
      r.onsuccess = () => {
        if (r.result === version) metaStore.delete(LAST_KEY);
      };
    });
    notifyChange({ action: 'forget', version });
  }

  async function forgetAll() {
    await tx([FILES, META], 'readwrite', t => {
      t.objectStore(FILES).clear();
      t.objectStore(META).delete(LAST_KEY);
    });
    notifyChange({ action: 'forgetAll', version: null });
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    const BC = getBroadcastChannel();
    let ch = null;
    const onMessage = ev => {
      const data = ev && ev.data;
      if (data && data.id && ownIds.has(data.id)) return;
      try { fn(data || { action: 'change', version: null }); } catch (e) {}
    };
    if (BC) {
      try {
        ch = new BC(CHANNEL);
        if (typeof ch.addEventListener === 'function') ch.addEventListener('message', onMessage);
        else ch.onmessage = onMessage;
      } catch (e) {
        ch = null;
      }
    }
    return () => {
      listeners.delete(fn);
      if (ch) {
        if (typeof ch.removeEventListener === 'function') ch.removeEventListener('message', onMessage);
        else if (ch.onmessage === onMessage) ch.onmessage = null;
        if (typeof ch.close === 'function') ch.close();
        ch = null;
      }
    };
  }

  function message(state, name) {
    const label = name || 'your game disc';
    switch (state) {
      case 'none':
        return 'Choose your game disc to begin.';
      case 'ready':
        return `${label} is ready to use.`;
      case 'needs-click':
        return `Click "Open again" to let this page read ${label}.`;
      case 'missing':
        return `${label} could not be found where it was saved; choose the file again.`;
      default:
        return 'Choose your game disc to continue.';
    }
  }

  const api = {
    VERSIONS,
    supported,
    pick,
    fromDrop,
    remember,
    list,
    last,
    open,
    forget,
    forgetAll,
    onChange,
    message
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RememberedFiles = api;
})(typeof window !== 'undefined' ? window : globalThis);
