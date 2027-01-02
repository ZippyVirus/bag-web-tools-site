/* New CE web tooling: reusable status bar connecting a page to SavedWork.
   Takes snapshots synchronously on touch(), guards against late restores with a sequence number,
   and falls back to a harmless no-op when SavedWork or IndexedDB is unavailable. */
(function (root) {
  'use strict';

  function getDefaultStore() {
    if (root && root.SavedWork) return root.SavedWork;
    return typeof SavedWork !== 'undefined' ? SavedWork : null;
  }

  function hasIndexedDB() {
    if (root && typeof root.indexedDB !== 'undefined' && root.indexedDB !== null) return true;
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  }

  function getDocument() {
    if (root && root.document) return root.document;
    return typeof document !== 'undefined' ? document : null;
  }

  function clearEl(el) {
    if (!el) return;
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
      el.textContent = '';
      return;
    }
    while (el.firstChild && typeof el.removeChild === 'function') {
      el.removeChild(el.firstChild);
    }
    while (el.children && el.children.length && typeof el.children[el.children.length - 1].remove === 'function') {
      el.children[el.children.length - 1].remove();
    }
    el.textContent = '';
  }

  function cloneSnapshot(val) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (typeof structuredClone === 'function') {
      try { return structuredClone(val); } catch (e) {}
    }
    return val;
  }

  function attach(config = {}) {
    const container = config.container || null;
    const page = String(config.page || '');
    const store = config.store !== undefined ? config.store : getDefaultStore();
    const bindTiming = {};
    if (config.delay !== undefined) bindTiming.delay = config.delay;
    if (typeof config.setTimeout === 'function') bindTiming.setTimeout = config.setTimeout;
    if (typeof config.clearTimeout === 'function') bindTiming.clearTimeout = config.clearTimeout;
    if (typeof config.now === 'function') bindTiming.now = config.now;

    const supported = !!(store && typeof store.bind === 'function' && hasIndexedDB());
    if (!supported) {
      if (container) container.hidden = true;
      return {
        open: async () => false,
        touch: () => {},
        close: async () => {},
        startOver: async () => {}
      };
    }

    let openSeq = 0;
    let active = null;
    let closingPromise = null;
    let buttonBindings = [];
    let savedShown = false;

    function clearButtonBindings() {
      savedShown = false;
      for (const b of buttonBindings) {
        if (b.el && typeof b.el.removeEventListener === 'function') {
          b.el.removeEventListener('click', b.fn);
        }
      }
      buttonBindings = [];
    }

    function hideBar() {
      clearButtonBindings();
      if (!container) return;
      clearEl(container);
      if (container.dataset) container.dataset.kind = '';
      container.hidden = true;
    }

    function renderBar(kind, message, buttons) {
      clearButtonBindings();
      if (!container) return;
      const doc = getDocument();
      if (!doc || typeof doc.createElement !== 'function') {
        container.hidden = true;
        return;
      }
      clearEl(container);
      if (container.dataset) container.dataset.kind = kind || '';

      const p = doc.createElement('p');
      p.textContent = String(message || '');
      container.appendChild(p);

      if (Array.isArray(buttons) && buttons.length) {
        const actions = doc.createElement('div');
        actions.className = 'actions';
        for (const spec of buttons) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.textContent = String(spec.label || '');
          const onClick = () => { spec.onClick(btn); };
          btn.addEventListener('click', onClick);
          buttonBindings.push({ el: btn, fn: onClick });
          actions.appendChild(btn);
        }
        container.appendChild(actions);
      }

      container.hidden = false;
    }

    function setButtonsDisabled(disabled) {
      for (const b of buttonBindings) {
        if (b.el) b.el.disabled = !!disabled;
      }
    }

    async function closeActive() {
      if (closingPromise) {
        await closingPromise;
      }
      const prev = active;
      active = null;
      hideBar();
      if (!prev) return;
      const p = prev.close().finally(() => {
        if (closingPromise === p) closingPromise = null;
      });
      closingPromise = p;
      await p;
    }

    async function close() {
      openSeq++;
      await closeActive();
    }

    function showRestored(session) {
      showWithStartOver(session, 'Your unfinished changes to ' + session.name + ' are back.');
    }

    function showSaved(session) {
      // Every edit saves again: redrawing would repeat the message to screen readers and disarm Start over.
      if (savedShown) return;
      showWithStartOver(session, 'Your changes are saved in this browser.');
      savedShown = true;
    }

    function showWithStartOver(session, message) {
      let armed = false;
      renderBar('ok', message, [
        {
          label: 'Start over',
          onClick: btn => {
            if (active !== session) return;
            if (!armed) {
              armed = true;
              btn.textContent = 'Click again to delete your changes';
              return;
            }
            armed = false;
            runStartOver(session, session.onStartOver);
          }
        }
      ]);
    }

    function showUnusable(session) {
      renderBar('warn', 'Saved changes for ' + session.name + ' could not be used.', [
        {
          label: 'Delete them',
          onClick: async () => {
            if (active !== session) return;
            setButtonsDisabled(true);
            try {
              await session.clearRecord();
            } catch (e) {
              if (active === session) {
                renderBar('error', (e && e.message) || 'Could not delete saved changes.');
              }
              return;
            }
            if (active === session) hideBar();
          }
        }
      ]);
    }

    function showConflict(session, message) {
      const text = message || 'Another tab saved newer work for this file. Choose "Keep mine" to replace it or "Use theirs" to load the newer work.';
      renderBar('warn', text, [
        {
          label: 'Keep mine',
          onClick: async () => {
            if (active !== session) return;
            setButtonsDisabled(true);
            try {
              await session.binding.keepMine();
            } catch (e) {
              if (active === session) {
                renderBar('error', (e && e.message) || 'Could not save your changes.');
              }
            }
          }
        },
        {
          label: 'Use theirs',
          onClick: async () => {
            if (active !== session) return;
            setButtonsDisabled(true);
            let theirs;
            try {
              theirs = await session.binding.takeTheirs();
            } catch (e) {
              if (active === session) {
                renderBar('error', (e && e.message) || 'Could not load the newer work.');
              }
              return;
            }
            if (active !== session) return;
            if (theirs === null || theirs === undefined) {
              session.kept = null;
              session.hasKept = false;
              hideBar();
              return;
            }
            let applied = false;
            try {
              applied = typeof session.apply === 'function' ? !!session.apply(theirs, { replace: true }) : false;
            } catch (e) {
              applied = false;
            }
            if (active !== session) return;
            if (applied) {
              session.captureNow();
              showRestored(session);
            } else {
              showUnusable(session);
            }
          }
        }
      ]);
    }

    async function runStartOver(session, callback) {
      if (!session || active !== session) return;
      setButtonsDisabled(true);
      try {
        await session.clearRecord();
      } catch (e) {
        if (active === session) {
          renderBar('error', (e && e.message) || 'Could not delete your changes.');
        }
        return;
      }
      if (active !== session) return;
      hideBar();
      const cb = typeof callback === 'function' ? callback : session.onStartOver;
      if (typeof cb === 'function') cb();
    }

    async function open(opts = {}) {
      const seq = ++openSeq;
      await closeActive();
      if (seq !== openSeq) return false;

      const fileKey = String(opts.fileKey || '');
      const name = opts.name ? String(opts.name) : 'this file';
      const snapshotFn = typeof opts.snapshot === 'function' ? opts.snapshot : null;
      const hasWorkFn = typeof opts.hasWork === 'function' ? opts.hasWork : null;
      const applyFn = typeof opts.apply === 'function' ? opts.apply : null;
      const onStartOver = typeof opts.onStartOver === 'function' ? opts.onStartOver : null;

      let clearInFlight = null;
      let pendingTouchAfterClear = false;
      let closed = false;

      const session = {
        name,
        apply: applyFn,
        onStartOver,
        kept: null,
        hasKept: false,
        binding: null,
        captureNow() {
          const working = hasWorkFn ? !!hasWorkFn() : true;
          if (!working) {
            session.kept = null;
            session.hasKept = false;
            return;
          }
          const snap = snapshotFn ? cloneSnapshot(snapshotFn()) : null;
          session.kept = snap;
          session.hasKept = snap !== null && snap !== undefined;
        },
        touch() {
          if (closed) return;
          // Capture synchronously so clearing page state later can never overwrite the snapshot.
          session.captureNow();
          if (clearInFlight) {
            pendingTouchAfterClear = true;
            return;
          }
          session.binding.touch();
        },
        async clearRecord() {
          session.kept = null;
          session.hasKept = false;
          pendingTouchAfterClear = false;
          const run = (async () => {
            if (clearInFlight) await clearInFlight;
            await session.binding.clear();
          })();
          clearInFlight = run;
          try {
            await run;
          } finally {
            if (clearInFlight === run) clearInFlight = null;
          }
          if (pendingTouchAfterClear && !closed) {
            pendingTouchAfterClear = false;
            session.binding.touch();
          }
        },
        async close() {
          closed = true;
          if (clearInFlight) {
            try { await clearInFlight; } catch (e) {}
            if (pendingTouchAfterClear) {
              pendingTouchAfterClear = false;
              session.binding.touch();
            }
          }
          await session.binding.dispose();
        }
      };

      session.binding = store.bind(Object.assign({}, bindTiming, {
        page,
        fileKey,
        // Returning null tells SavedWork to delete the record through the same serialized save loop,
        // so alternating work / no-work touches cannot race each other.
        collect: () => (session.hasKept ? session.kept : null),
        onState: (st, msg) => {
          if (active !== session) return;
          if (st === 'saving') return;
          if (st === 'saved') {
            if (!session.hasKept) {
              hideBar();
            } else {
              showSaved(session);
            }
            return;
          }
          if (st === 'failed') {
            renderBar('error', msg || 'Your work is not saved.');
            return;
          }
          if (st === 'conflict') {
            showConflict(session, msg);
          }
        }
      }));

      active = session;

      let restored;
      try {
        restored = await session.binding.restore();
      } catch (e) {
        return false;
      }

      if (seq !== openSeq || active !== session) return false;
      if (restored === null || restored === undefined) {
        hideBar();
        return false;
      }

      let applied = false;
      try {
        applied = applyFn ? !!applyFn(restored) : false;
      } catch (e) {
        applied = false;
      }

      if (seq !== openSeq || active !== session) return false;

      if (applied) {
        session.captureNow();
        showRestored(session);
        return true;
      }

      showUnusable(session);
      return false;
    }

    function touch() {
      if (active) active.touch();
    }

    async function startOver(callback) {
      if (!active) return;
      await runStartOver(active, callback);
    }

    hideBar();
    return { open, touch, close, startOver };
  }

  const api = { attach };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SavedWorkBar = api;
})(typeof window !== 'undefined' ? window : globalThis);
