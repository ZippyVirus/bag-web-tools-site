/* Play CE browser access: non-extractable ECDSA P-256 key pair, IndexedDB storage,
   and register/login signing. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.CeAccess = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DB_NAME = 'bag2ce-access';
  const DB_VERSION = 1;
  const STORE_NAME = 'device';
  const CURRENT_KEY = 'current';
  const PENDING_KEY = 'pending';
  const STORAGE_MESSAGE = 'This browser cannot save your access, for example in a private window. Use a normal browser window.';

  function storageError() {
    const e = new Error(STORAGE_MESSAGE);
    e.code = 'storage';
    return e;
  }

  function getSubtle(subtle) {
    if (subtle) return subtle;
    const c = (root && root.crypto)
      || (typeof crypto !== 'undefined' ? crypto : null)
      || (typeof module === 'object' && module.exports && typeof require === 'function' ? require('crypto').webcrypto : null);
    if (c && c.subtle) return c.subtle;
    const e = new Error('This browser is too old to sign in.');
    e.code = 'storage';
    return e;
  }

  function toBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = typeof btoa === 'function'
      ? btoa(bin)
      : Buffer.from(bytes).toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function registerText(nonce, username) {
    return `BAG2CE register\n${nonce}\n${username}`;
  }

  function loginText(nonce, device) {
    return `BAG2CE login\n${nonce}\n${device}`;
  }

  async function generateKeyPair(subtle) {
    const s = getSubtle(subtle);
    if (s instanceof Error) throw s;
    return s.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    );
  }

  async function exportPublicKey(publicKey, subtle) {
    const s = getSubtle(subtle);
    if (s instanceof Error) throw s;
    const jwk = await s.exportKey('jwk', publicKey);
    return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  }

  async function signText(privateKey, text, subtle) {
    const s = getSubtle(subtle);
    if (s instanceof Error) throw s;
    const data = new TextEncoder().encode(text);
    const sig = new Uint8Array(await s.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, data));
    return toBase64Url(sig);
  }

  function signRegister(privateKey, nonce, username, subtle) {
    return signText(privateKey, registerText(nonce, username), subtle);
  }

  function signLogin(privateKey, nonce, device, subtle) {
    return signText(privateKey, loginText(nonce, device), subtle);
  }

  function browserLabel(nav) {
    const ua = (nav && typeof nav.userAgent === 'string' ? nav.userAgent : '')
      .replace(/[^\x20-\x7E]/g, '')
      .trim();
    return (ua || 'Browser').slice(0, 80);
  }

  function openDb(idb) {
    return new Promise((resolve, reject) => {
      if (!idb || typeof idb.open !== 'function') {
        reject(storageError());
        return;
      }
      let req;
      try { req = idb.open(DB_NAME, DB_VERSION); } catch (e) { reject(storageError()); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(storageError());
      req.onblocked = () => reject(storageError());
    });
  }

  function normalizeRecord(rec) {
    return rec && rec.device && rec.privateKey ? { device: rec.device, privateKey: rec.privateKey } : null;
  }

  function normalizeKey(key) {
    return key && key.kty && key.crv && key.x && key.y
      ? { kty: key.kty, crv: key.crv, x: key.x, y: key.y }
      : null;
  }

  function normalizePending(rec) {
    const key = rec && normalizeKey(rec.key);
    return rec && rec.privateKey && key ? { privateKey: rec.privateKey, key } : null;
  }

  function idbStorage(idb) {
    const backend = idb === undefined ? (root && root.indexedDB) : idb;
    return {
      async read() {
        const db = await openDb(backend);
        try {
          return await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE_NAME, 'readonly');
              tx.onerror = () => reject(storageError());
              tx.onabort = () => reject(storageError());
              const req = tx.objectStore(STORE_NAME).get(CURRENT_KEY);
              req.onsuccess = () => resolve(normalizeRecord(req.result));
              req.onerror = () => reject(storageError());
            } catch (e) {
              reject(storageError());
            }
          });
        } finally {
          db.close();
        }
      },
      async readPending() {
        const db = await openDb(backend);
        try {
          return await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE_NAME, 'readonly');
              tx.onerror = () => reject(storageError());
              tx.onabort = () => reject(storageError());
              const req = tx.objectStore(STORE_NAME).get(PENDING_KEY);
              req.onsuccess = () => resolve(normalizePending(req.result));
              req.onerror = () => reject(storageError());
            } catch (e) {
              reject(storageError());
            }
          });
        } finally {
          db.close();
        }
      },
      async stage(claim) {
        const pending = normalizePending(claim);
        if (!pending) throw storageError();
        const db = await openDb(backend);
        try {
          await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE_NAME, 'readwrite');
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(storageError());
              tx.onabort = () => reject(storageError());
              const req = tx.objectStore(STORE_NAME).put(pending, PENDING_KEY);
              if (req) req.onerror = () => reject(storageError());
            } catch (e) {
              reject(storageError());
            }
          });
        } finally {
          db.close();
        }
      },
      async write(record) {
        const db = await openDb(backend);
        try {
          await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE_NAME, 'readwrite');
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(storageError());
              tx.onabort = () => reject(storageError());
              const store = tx.objectStore(STORE_NAME);
              const r1 = store.put({ device: record.device, privateKey: record.privateKey }, CURRENT_KEY);
              if (r1) r1.onerror = () => reject(storageError());
              const r2 = store.delete(PENDING_KEY);
              if (r2) r2.onerror = () => reject(storageError());
            } catch (e) {
              reject(storageError());
            }
          });
        } finally {
          db.close();
        }
      },
      async forget() {
        const db = await openDb(backend);
        try {
          await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE_NAME, 'readwrite');
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(storageError());
              tx.onabort = () => reject(storageError());
              const req = tx.objectStore(STORE_NAME).delete(CURRENT_KEY);
              if (req) req.onerror = () => reject(storageError());
            } catch (e) {
              reject(storageError());
            }
          });
        } finally {
          db.close();
        }
      },
    };
  }

  function memoryStorage(initial) {
    let current = normalizeRecord(initial);
    let pending = null;
    return {
      async read() { return current ? { device: current.device, privateKey: current.privateKey } : null; },
      async readPending() { return normalizePending(pending); },
      async stage(claim) {
        const rec = normalizePending(claim);
        if (!rec) throw storageError();
        pending = rec;
      },
      async write(record) {
        current = { device: record.device, privateKey: record.privateKey };
        pending = null;
      },
      async forget() { current = null; },
      get pending() { return pending; },
    };
  }

  function resolveStorage(storage) {
    if (!storage) return idbStorage();
    if (typeof storage.read === 'function'
      && typeof storage.readPending === 'function'
      && typeof storage.stage === 'function'
      && typeof storage.write === 'function'
      && typeof storage.forget === 'function') {
      return storage;
    }
    return idbStorage(storage);
  }

  function read(storage) { return resolveStorage(storage).read(); }
  function readPending(storage) { return resolveStorage(storage).readPending(); }
  function stage(claim, storage) { return resolveStorage(storage).stage(claim); }
  function write(record, storage) { return resolveStorage(storage).write(record); }
  function forget(storage) { return resolveStorage(storage).forget(); }

  return {
    DB_NAME,
    STORE_NAME,
    STORAGE_MESSAGE,
    registerText,
    loginText,
    generateKeyPair,
    exportPublicKey,
    signText,
    signRegister,
    signLogin,
    browserLabel,
    idbStorage,
    memoryStorage,
    read,
    readPending,
    stage,
    write,
    forget,
  };
});
