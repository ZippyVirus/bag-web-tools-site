/* New CE web tooling: hand-off queue between the tools and the ROM Builder.
   Every tool on the Site makes changes that end up in one BUST2.BIN. A tool calls BuildQueue.add(item); the
   ROM Builder (BAG2_Mod_Builder.html) lists the queue, checks each item against the open archive and adds
   it to the build. Items stay in this browser (IndexedDB) until the builder takes or discards them.
   Item: { tool, label, kind: 'texture'|'package'|'commands', bytes?: Uint8Array, data?: object }. */
(function (root) {
  'use strict';
  const DB = 'bag2ce-build-queue', STORE = 'items';
  function open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('Browser storage is unavailable.'));
    });
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
      const out = fn(s);
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      t.onerror = () => reject(t.error);
    });
  }
  const BuildQueue = {
    // Nothing is stored while the page shows a game that can only be viewed (disc-access.js).
    add: async item => {
      if (root.DiscAccess) root.DiscAccess.assertEditable();
      return tx('readwrite', s => s.add({ ...item, created: new Date().toISOString() }));
    },
    list: () => tx('readonly', s => s.getAll()),
    remove: id => tx('readwrite', s => s.delete(id)),
    clear: () => tx('readwrite', s => s.clear()),
    /* A standard explanation shown on every tool page under its title. */
    banner(text) {
      const h1 = document.querySelector('h1');
      const intro = document.querySelector('section.intro') || (h1 && (h1.closest('.tool-title-row, section') || h1.parentElement));
      if (!intro || document.getElementById('buildBanner')) return;
      const p = document.createElement('p');
      p.id = 'buildBanner'; p.className = 'build-banner';
      p.innerHTML = `${text} <a href="BAG2_Mod_Builder.html">Open the ROM Builder</a>`;
      intro.insertAdjacentElement('afterend', p);
    },
    /* A "Send to the ROM Builder" button placed after an existing element. */
    button(afterEl, label, make, onDone) {
      if (!afterEl) return null;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'primary send-build'; b.textContent = label;
      b.addEventListener('click', async ev => {
        ev.preventDefault(); ev.stopPropagation();
        try {
          const item = await make();
          if (!item) return;
          await BuildQueue.add(item);
          if (onDone) onDone(`Sent to the ROM Builder: ${item.label}. Open the builder to add it to your BUST2.BIN.`);
        } catch (e) { if (onDone) onDone(e.message, true); }
      });
      afterEl.insertAdjacentElement('afterend', b);
      return b;
    }
  };
  root.BuildQueue = BuildQueue;
})(globalThis);
