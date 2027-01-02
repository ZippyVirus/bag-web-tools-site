/* New CE web tooling: keep tool pages alive when switching tabs.
   Loaded last on every page. The first opened page stays alive as the shell;
   other tool pages open once in same-origin iframes and are hidden/revealed without reloading. */
(function (root) {
  'use strict';
  if (typeof document === 'undefined' || typeof location === 'undefined') return;

  // Chrome changes a focused number box when the wheel turns over it, so scrolling the page
  // silently altered typed values. Leaving the box first lets the page scroll instead.
  document.addEventListener('wheel', e => {
    const el = document.activeElement;
    if (el && el === e.target && el.type === 'number' && typeof el.blur === 'function') el.blur();
  }, { capture: true, passive: true });

  // Category tabs work like tab groups in Chrome: a click opens or closes the group, each on its own, and the page stays.
  // Every page has its own header, so the open groups are kept in the browser. Going to a page opens the group it is in.
  const GROUPS_KEY = 'bag-tab-groups';
  const categories = typeof document.querySelectorAll === 'function' ? Array.from(document.querySelectorAll('.nav-category')) : [];
  const groupId = tab => tab.getAttribute('aria-controls');
  const isOpen = tab => tab.getAttribute('aria-expanded') === 'true';
  function setOpen(tab, open) {
    const group = document.getElementById(groupId(tab));
    tab.setAttribute('aria-expanded', String(open));
    if (group) group.hidden = !open;
  }
  function saveGroups() {
    try { root.localStorage.setItem(GROUPS_KEY, JSON.stringify(categories.filter(isOpen).map(groupId))); } catch (e) { /* not kept */ }
  }
  function restoreGroups() {
    let saved = null;
    try { saved = JSON.parse(root.localStorage.getItem(GROUPS_KEY)); } catch (e) { /* nothing kept */ }
    for (const tab of categories) setOpen(tab, tab.classList.contains('current') || (Array.isArray(saved) ? saved.includes(groupId(tab)) : isOpen(tab)));
    saveGroups();
  }
  for (const tab of categories) tab.addEventListener('click', () => { setOpen(tab, !isOpen(tab)); saveGroups(); });
  if (categories.length) {
    restoreGroups();
    root.addEventListener('pagetab:show', restoreGroups);
  }

  const TITLES = {
    'BAG2_Play_CE.html': 'Play Bust a Groove 2 Community Edition · BAG Web Tools',
    'BAG2_Mod_Builder.html': 'Bust a Groove Mods & Modding Tools · BAG Web Tools',
    'BAG2_Move_Viewer.html': 'Character Editor for Bust a Groove · BAG Web Tools',
    'BAG2_Stage_Editor.html': 'Stage Editor for Bust a Groove 2 · BAG Web Tools',
    'BAG2_Song_Charts.html': 'Song Charts for Bust a Groove 2 · BAG Web Tools',
    'BAG2_Song_Audio.html': 'Song Audio for Bust a Groove 2 · BAG Web Tools',
    'BAG2_Lettering_Studio.html': 'Lettering for Bust a Groove 2 · BAG Web Tools',
    'BAG2_Names_Pictures.html': 'Names & Portraits for Bust a Groove 2 · BAG Web Tools',
    'BAG_Asset_Studio.html': 'Asset Exporter for Bust a Groove 2 · BAG Web Tools',
    'BAG2_Documentation.html': 'How to Mod Bust a Groove 2 · BAG Web Tools',
  };

  function dirOf(pathname) {
    const i = pathname.lastIndexOf('/');
    return i >= 0 ? pathname.slice(0, i + 1) : '/';
  }

  function resolve(input) {
    let u;
    try { u = new URL(input, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin) return null;
    const baseDir = dirOf(location.pathname);
    if (dirOf(u.pathname) !== baseDir) return null;
    let file = u.pathname.slice(baseDir.length);
    if (/^BAG[A-Za-z0-9_]*$/.test(file)) file += '.html';   // Cloudflare Pages serves the pages without .html
    let tool = null;
    if (file === '' || file === 'index.html' || file === 'BAG2_Mod_Builder.html') {
      tool = 'BAG2_Mod_Builder.html';
      u.pathname = baseDir + tool;
    } else if (file === 'BAG2_Move_Studio.html') {
      tool = 'BAG2_Move_Viewer.html';
      u.pathname = baseDir + tool;
      if (!u.searchParams.has('tab')) u.searchParams.set('tab', 'commands');
    } else if (file === 'BAG2_Downloads.html') {
      tool = 'BAG_Asset_Studio.html';
      u.pathname = baseDir + tool;
    } else if (Object.prototype.hasOwnProperty.call(TITLES, file)) {
      tool = file;
      u.pathname = baseDir + tool;
    } else {
      return null;
    }
    return { tool, url: u.href, search: u.search, hash: u.hash };
  }

  function dispatch(win, type) {
    if (!win || typeof win.dispatchEvent !== 'function') return;
    const ev = typeof CustomEvent === 'function' ? new CustomEvent(type) : { type };
    win.dispatchEvent(ev);
  }

  function focusPage(win, doc) {
    try {
      if (win && typeof win.focus === 'function') win.focus();
      const target = doc && ((typeof doc.querySelector === 'function' && doc.querySelector('main, [role="main"], h1, a, button')) || doc.body);
      if (target && typeof target.focus === 'function') {
        if (typeof target.hasAttribute === 'function' && !target.hasAttribute('tabindex') && (target.tabIndex == null || target.tabIndex < 0)) {
          if (typeof target.setAttribute === 'function') target.setAttribute('tabindex', '-1');
        }
        target.focus({ preventScroll: true });
      }
    } catch (e) { /* focus is best-effort */ }
  }

  function bindClicks(onShow) {
    document.addEventListener('click', e => {
      if (e.defaultPrevented) return;
      if (e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[href]') : null;
      if (!a) return;
      const target = typeof a.getAttribute === 'function' ? a.getAttribute('target') : a.target;
      if (target && target !== '_self') return;
      if (typeof a.hasAttribute === 'function' ? a.hasAttribute('download') : !!a.download) return;
      const href = typeof a.getAttribute === 'function' ? a.getAttribute('href') : a.href;
      if (!href) return;
      const info = resolve(href);
      if (!info) return;
      e.preventDefault();
      onShow(info.url);
    });
  }

  // Child frame path: find the shell via window.parent.PageTabs; foreign frames behave normally.
  if (root.parent && root.parent !== root) {
    let shell = null;
    try {
      if (root.parent.PageTabs && root.parent.PageTabs._shell) shell = root.parent.PageTabs;
    } catch (e) {
      return;
    }
    if (!shell) return;
    root.PageTabs = {
      show(url, opts) { return shell.show(url, opts); },
      isShowing(win) { return shell.isShowing(win || root); },
    };
    bindClicks(url => shell.show(url));
    return;
  }

  // Top document (shell) path.
  const initial = resolve(location.href);
  const topSlot = {
    kind: 'top',
    tool: initial ? initial.tool : null,
    win: root,
    search: location.search || '',
    hash: location.hash || '',
  };
  const slots = new Map();
  if (topSlot.tool) slots.set(topSlot.tool, topSlot);

  let active = topSlot;
  let topTitle = document.title || '';
  let topScrollX = 0;
  let topScrollY = 0;
  let savedOverflow = null;

  function slotLocation(slot) {
    if (slot.kind === 'frame' && slot.loaded) {
      try {
        const loc = slot.frame.contentWindow && slot.frame.contentWindow.location;
        if (loc) return { search: loc.search || '', hash: loc.hash || '' };
      } catch (e) {}
    }
    return { search: slot.search || '', hash: slot.hash || '' };
  }

  function createFrameSlot(info) {
    const frame = document.createElement('iframe');
    frame.title = TITLES[info.tool] || info.tool;
    frame.style.position = 'fixed';
    frame.style.inset = '0';
    frame.style.width = '100%';
    frame.style.height = '100%';
    frame.style.border = '0';
    frame.style.background = 'white';
    frame.style.visibility = 'hidden';
    frame.inert = true;

    const slot = { kind: 'frame', tool: info.tool, frame, loaded: false, search: info.search, hash: info.hash };
    frame.addEventListener('load', () => {
      slot.loaded = true;
      try {
        const win = frame.contentWindow;
        if (win && win.location) {
          slot.search = win.location.search || '';
          slot.hash = win.location.hash || '';
        }
        if (active === slot) {
          const doc = frame.contentDocument || (win && win.document);
          if (doc && doc.title) document.title = doc.title;
          focusPage(win, doc);
        }
      } catch (e) {}
    });

    frame.src = info.url;
    document.documentElement.appendChild(frame);
    return slot;
  }

  function hideSlot(slot) {
    if (slot.kind === 'top') {
      topTitle = document.title || topTitle;
      topScrollX = root.scrollX || 0;
      topScrollY = root.scrollY || 0;
      document.body.style.visibility = 'hidden';
      document.body.inert = true;
      if (savedOverflow === null) savedOverflow = document.documentElement.style.overflow || '';
      document.documentElement.style.overflow = 'hidden';
      dispatch(root, 'pagetab:hide');
    } else {
      slot.frame.style.visibility = 'hidden';
      slot.frame.inert = true;
      if (slot.loaded && slot.frame.contentWindow) dispatch(slot.frame.contentWindow, 'pagetab:hide');
    }
  }

  function revealSlot(slot) {
    if (slot.kind === 'top') {
      document.body.style.visibility = '';
      document.body.inert = false;
      if (savedOverflow !== null) {
        document.documentElement.style.overflow = savedOverflow;
        savedOverflow = null;
      }
      if (typeof root.scrollTo === 'function') root.scrollTo(topScrollX, topScrollY);
      document.title = topTitle;
      focusPage(root, document);
      dispatch(root, 'pagetab:show');
    } else {
      if (savedOverflow === null) savedOverflow = document.documentElement.style.overflow || '';
      document.documentElement.style.overflow = 'hidden';
      slot.frame.style.visibility = '';
      slot.frame.inert = false;
      if (slot.loaded && slot.frame.contentWindow) {
        const win = slot.frame.contentWindow;
        const doc = slot.frame.contentDocument || win.document;
        if (doc && doc.title) document.title = doc.title;
        focusPage(win, doc);
        dispatch(win, 'pagetab:show');
      } else {
        document.title = TITLES[slot.tool] || document.title;
      }
    }
  }

  function show(url, { push = true } = {}) {
    try {
      const info = resolve(url);
      if (!info) { location.href = url; return; }
      let slot = slots.get(info.tool);
      const hasParams = !!(info.search || info.hash);
      if (!slot) {
        slot = createFrameSlot(info);
        slots.set(info.tool, slot);
      } else if (hasParams) {
        const cur = slotLocation(slot);
        if (info.search !== cur.search || info.hash !== cur.hash) {
          if (slot.kind === 'frame') {
            slot.loaded = false;
            slot.search = info.search;
            slot.hash = info.hash;
            if (slot.frame.contentWindow && slot.frame.contentWindow.location) {
              slot.frame.contentWindow.location.replace(info.url);
            } else {
              slot.frame.src = info.url;
            }
          } else {
            slot = createFrameSlot(info);
            slots.set(info.tool, slot);
          }
        }
      }
      const prev = active;
      if (prev !== slot) {
        hideSlot(prev);
        active = slot;
        revealSlot(slot);
      }
      if (push && info.url !== location.href) {
        history.pushState(null, '', info.url);
      }
    } catch (e) {
      location.href = url;
    }
  }

  function isShowing(win) {
    const target = win || root;
    if (active.kind === 'top') return target === root;
    return target === active.frame.contentWindow;
  }

  const PageTabs = { _shell: true, show, isShowing };
  root.PageTabs = PageTabs;

  bindClicks(url => show(url, { push: true }));
  root.addEventListener('popstate', () => { show(location.href, { push: false }); });
})(typeof window !== 'undefined' ? window : globalThis);
