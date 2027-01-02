/* New CE web tooling: "Your games" bar that remembers opened game discs per version.
   Uses RememberedFiles handles without copying whole discs, and falls back untouched
   when the browser has no File System Access picker or IndexedDB. */
(function (root) {
  'use strict';

  const BOOT_VERSIONS = Object.freeze({
    'SCUS_942.63': 'bag1us',
    'SLPS_012.32': 'bag1jp',
    'SLPM_862.19': 'bag2jp',
    'SLPM_620.29': 'ds2001'
  });

  const CE_BOOT_FILE = 'SLUS_011.59';

  function getRemembered() {
    if (root && root.RememberedFiles) return root.RememberedFiles;
    return typeof RememberedFiles !== 'undefined' ? RememberedFiles : null;
  }

  function getDiscImage() {
    if (root && root.DiscImage) return root.DiscImage;
    return typeof DiscImage !== 'undefined' ? DiscImage : null;
  }

  function getGameVersion() {
    if (root && root.GameVersion) return root.GameVersion;
    return typeof GameVersion !== 'undefined' ? GameVersion : null;
  }

  function getDocument() {
    if (root && root.document) return root.document;
    return typeof document !== 'undefined' ? document : null;
  }

  function normalizeRootName(path) {
    if (typeof path !== 'string' || !path) return null;
    const trimmed = path.replace(/^\/+/, '');
    if (trimmed.includes('/') || trimmed.includes('\\')) return null;
    return trimmed.replace(/;\d+$/, '').toUpperCase();
  }

  async function versionOf(file) {
    try {
      if (!file) return null;
      const discImage = getDiscImage();
      if (!discImage || typeof discImage.open !== 'function') return null;
      const image = await discImage.open(file);
      const files = image && Array.isArray(image.files) ? image.files : null;
      if (!files) return null;

      let bootEntry = null;
      let bootName = null;
      for (const entry of files) {
        const norm = entry && normalizeRootName(entry.path);
        if (!norm) continue;
        if (Object.prototype.hasOwnProperty.call(BOOT_VERSIONS, norm) || norm === CE_BOOT_FILE) {
          bootEntry = entry;
          bootName = norm;
          break;
        }
      }
      if (!bootEntry || !bootName) return null;
      if (Object.prototype.hasOwnProperty.call(BOOT_VERSIONS, bootName)) {
        return BOOT_VERSIONS[bootName];
      }
      if (typeof image.readFile !== 'function') return null;
      const exe = await image.readFile(bootEntry.path);
      const gv = getGameVersion();
      return gv && typeof gv.hasCeCredit === 'function' && gv.hasCeCredit(exe)
        ? 'bag2ce'
        : 'bag2us';
    } catch (e) {
      return null;
    }
  }

  function clearEl(el) {
    if (!el) return;
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
      return;
    }
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function attach({ input = null, container = null, load = null, accepts = ['bag2us', 'bag2ce'], onStatus = null } = {}) {
    const rf = getRemembered();
    const acceptList = Array.isArray(accepts) ? accepts.slice() : ['bag2us', 'bag2ce'];
    const acceptSet = new Set(acceptList);

    const say = msg => {
      if (typeof onStatus === 'function') {
        try { onStatus(msg); } catch (e) {}
      }
    };

    const supported = !!(rf && typeof rf.supported === 'function' && rf.supported());
    if (!supported) {
      if (container) container.hidden = true;
      return {
        autoOpen: async () => false,
        autoOpenAll: async () => 0,
        openVersion: async () => null,
        forgetLast: async () => {},
        detach: () => {}
      };
    }

    let detached = false;
    let intercepting = true;
    let opening = false;
    let openSeq = 0;
    let renderSeq = 0;
    let lastVersion = null;
    let stopChange = null;
    let itemBindings = [];

    function versionLabel(id) {
      const list = Array.isArray(rf.VERSIONS) ? rf.VERSIONS : [];
      const found = list.find(v => v && v.id === id);
      return found && found.label ? found.label : id;
    }

    function clearItemBindings() {
      for (const b of itemBindings) {
        if (b.el && typeof b.el.removeEventListener === 'function') {
          b.el.removeEventListener('click', b.fn);
        }
      }
      itemBindings = [];
    }

    function setButtonsDisabled(disabled) {
      for (const b of itemBindings) {
        if (b.el) b.el.disabled = !!disabled;
      }
    }

    function stopIntercepting() {
      intercepting = false;
      if (input && typeof input.removeEventListener === 'function') {
        input.removeEventListener('click', onInputClick);
      }
    }

    function onInputClick(ev) {
      if (detached || !intercepting) return;
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      // A hand-picked disc wins over an automatic or remembered open that is still starting.
      openSeq++;
      if (opening) { opening = false; setButtonsDisabled(false); }
      // Call pick() synchronously inside the click handler before any await so the browser allows the picker.
      let pickPromise;
      try {
        pickPromise = rf.pick();
      } catch (err) {
        stopIntercepting();
        say('Click the button once more to choose your game disc.');
        return;
      }
      Promise.resolve(pickPromise).then(async picked => {
        if (detached || !picked || !picked.file) return;
        try {
          if (typeof load === 'function') {
            await load([picked.file], { remembered: false });
          }
        } catch (err) {
          return;
        }
        if (detached) return;
        try {
          const version = await versionOf(picked.file);
          if (version && acceptSet.has(version)) {
            await rf.remember(version, picked);
            lastVersion = version;
          }
        } catch (err) {
          // A failure to remember never shows as an error of the load.
        }
      }, () => {
        stopIntercepting();
        say('Click the button once more to choose your game disc.');
      });
    }

    async function handleOpenClick(version) {
      if (detached) return;
      const seq = ++openSeq;
      opening = true;
      setButtonsDisabled(true);
      try {
        const res = await rf.open(version, { ask: true });
        if (detached || seq !== openSeq) return;
        if (res && res.state === 'ready' && res.file) {
          lastVersion = version;
          if (typeof load === 'function') {
            await load([res.file], { remembered: true });
          }
        } else {
          const state = res && res.state ? res.state : 'none';
          const name = res ? res.name : null;
          if (typeof rf.message === 'function') say(rf.message(state, name));
        }
      } catch (err) {
        if (!detached && seq === openSeq) {
          say(err && err.message ? err.message : (typeof rf.message === 'function' ? rf.message('none', null) : 'Choose your game disc to continue.'));
        }
      } finally {
        if (seq === openSeq) {
          opening = false;
          setButtonsDisabled(false);
        }
      }
    }

    async function render() {
      if (detached || !container) return;
      const seq = ++renderSeq;
      let records = [];
      try {
        const all = await rf.list();
        records = (Array.isArray(all) ? all : []).filter(r => r && acceptSet.has(r.version));
      } catch (e) {
        records = [];
      }
      if (detached || seq !== renderSeq) return;
      clearItemBindings();
      clearEl(container);
      if (!records.length) {
        container.hidden = true;
        return;
      }
      const doc = getDocument();
      if (!doc || typeof doc.createElement !== 'function') {
        container.hidden = true;
        return;
      }

      const heading = doc.createElement('p');
      heading.className = 'game-files-heading';
      heading.textContent = 'Your games';
      container.appendChild(heading);

      const list = doc.createElement('div');
      list.className = 'game-files-list';
      for (const rec of records) {
        const item = doc.createElement('div');
        item.className = 'game-files-item';
        const name = String(rec.name || '');

        const openBtn = doc.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'game-files-open';
        const labelEl = doc.createElement('span');
        labelEl.className = 'game-files-label';
        labelEl.textContent = versionLabel(rec.version);
        const nameEl = doc.createElement('small');
        nameEl.className = 'game-files-name';
        nameEl.textContent = name;
        openBtn.appendChild(labelEl);
        openBtn.appendChild(nameEl);
        openBtn.disabled = opening;
        const onOpen = () => { handleOpenClick(rec.version); };
        openBtn.addEventListener('click', onOpen);
        itemBindings.push({ el: openBtn, fn: onOpen });

        const forgetBtn = doc.createElement('button');
        forgetBtn.type = 'button';
        forgetBtn.className = 'game-files-forget';
        forgetBtn.textContent = 'Forget';
        forgetBtn.setAttribute('aria-label', 'Forget ' + name);
        forgetBtn.disabled = opening;
        const onForget = () => {
          if (detached || opening) return;
          if (lastVersion === rec.version) lastVersion = null;
          Promise.resolve(rf.forget(rec.version)).catch(() => {});
        };
        forgetBtn.addEventListener('click', onForget);
        itemBindings.push({ el: forgetBtn, fn: onForget });

        item.appendChild(openBtn);
        item.appendChild(forgetBtn);
        list.appendChild(item);
      }
      container.appendChild(list);
      container.hidden = false;
    }

    async function autoOpen() {
      try {
        if (detached) return false;
        const seq = openSeq;
        const version = await rf.last();
        if (detached || !version || !acceptSet.has(version)) return false;
        const res = await rf.open(version, { ask: false });
        if (detached || seq !== openSeq || !res || res.state !== 'ready' || !res.file) return false;
        lastVersion = version;
        if (typeof load === 'function') {
          await load([res.file], { remembered: true });
        }
        return true;
      } catch (e) {
        return false;
      }
    }

    // For a page that shows several games at once: opens each remembered game the browser allows without a question.
    async function autoOpenAll() {
      let opened = 0;
      try {
        if (detached) return opened;
        const seq = openSeq;
        for (const rec of await rf.list()) {
          if (!rec || !acceptSet.has(rec.version)) continue;
          const res = await rf.open(rec.version, { ask: false });
          if (detached || seq !== openSeq) return opened;
          if (!res || res.state !== 'ready' || !res.file) continue;
          if (typeof load === 'function') await load([res.file], { remembered: true, auto: true });
          opened++;
        }
      } catch (e) {
        // The games opened so far stay open.
      }
      return opened;
    }

    async function openVersion(version) {
      try {
        if (detached || !version) return null;
        const res = await rf.open(version, { ask: true });
        if (!res || res.state !== 'ready' || !res.file) return null;
        lastVersion = version;
        return res.file;
      } catch (e) {
        return null;
      }
    }

    async function forgetLast() {
      try {
        const version = await rf.last();
        const target = version && acceptSet.has(version)
          ? version
          : (lastVersion && acceptSet.has(lastVersion) ? lastVersion : null);
        if (!target) return;
        if (lastVersion === target) lastVersion = null;
        await rf.forget(target);
      } catch (e) {
        // Ignore storage errors when forgetting.
      }
    }

    function detach() {
      if (detached) return;
      detached = true;
      stopIntercepting();
      clearItemBindings();
      if (typeof stopChange === 'function') {
        try { stopChange(); } catch (e) {}
        stopChange = null;
      }
    }

    if (input && typeof input.addEventListener === 'function') {
      input.addEventListener('click', onInputClick);
    }
    if (typeof rf.onChange === 'function') {
      stopChange = rf.onChange(() => {
        if (!detached) render();
      });
    }
    render();

    return { autoOpen, autoOpenAll, openVersion, forgetLast, detach };
  }

  const api = { versionOf, attach };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GameFilesBar = api;
})(typeof window !== 'undefined' ? window : globalThis);
