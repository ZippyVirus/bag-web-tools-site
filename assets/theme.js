(function () {
  const KEY = 'bag-theme';
  const STYLE_ID = 'siteOptionsStyle';
  const WRAP_ID = 'siteOptions';
  const BTN_ID = 'siteOptionsButton';
  const PANEL_ID = 'siteOptionsPanel';
  const HEADER_SEL = '.masthead, .tool-masthead';
  const MUSIC_SCRIPT_ID = 'siteMusicScript';
  const scriptSrc = (globalThis.document && globalThis.document.currentScript && globalThis.document.currentScript.src) || '';

  const CSS =
    '.masthead,.tool-masthead{position:relative}' +
    '#siteOptions{position:absolute;top:12px;right:12px;z-index:60;display:block;box-sizing:border-box;margin:0;padding:0;border:0;background:transparent;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2}' +
    '#siteOptions #siteOptionsButton{display:inline-block;box-sizing:border-box;width:auto;min-width:0;height:auto;margin:0;padding:6px 12px 5px 8px;border:0;border-radius:0;border-left:4px solid #bf2325;border-bottom:2px solid #6b8b24;background:#d9eb86;color:#294013;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;text-decoration:underline;text-align:center;letter-spacing:0;box-shadow:none;cursor:pointer}' +
    '#siteOptions #siteOptionsButton:hover{background:#f5ffca;color:#263b12}' +
    '#siteOptions #siteOptionsPanel{position:absolute;top:calc(100% + 4px);right:0;display:block;box-sizing:border-box;min-width:150px;max-width:calc(100vw - 24px);margin:0;padding:10px;border:2px solid #3b5415;border-radius:0;background:#fbfff2;color:#192613;font:12px "MS PGothic",Tahoma,sans-serif;line-height:1.3;text-align:left;box-shadow:0 4px 12px rgba(0,0,0,.22)}' +
    '#siteOptions #siteOptionsPanel[hidden]{display:none}' +
    '#siteOptions .site-options-heading{display:block;margin:0 0 6px;padding:0;border:0;background:transparent;color:inherit;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;letter-spacing:0;text-transform:none}' +
    '#siteOptions .site-options-choices{display:flex;gap:6px;margin:0;padding:0;border:0;background:transparent}' +
    '#siteOptions [data-theme-choice]{flex:1 1 0;display:inline-block;box-sizing:border-box;width:auto;min-width:0;height:auto;margin:0;padding:5px 10px;border:1px solid #3b5415;border-radius:0;background:#d9eb86;color:#294013;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;text-decoration:none;text-align:center;letter-spacing:0;box-shadow:none;cursor:pointer}' +
    '#siteOptions [data-theme-choice]:hover{background:#f5ffca;color:#263b12}' +
    'html[data-theme=dark] #siteOptions #siteOptionsButton{background:#2d361d;color:#d6ebb8;border-left-color:#bf2325;border-bottom-color:#6b8b24}' +
    'html[data-theme=dark] #siteOptions #siteOptionsButton:hover{background:#242b17;color:#d8ecb9}' +
    'html[data-theme=dark] #siteOptions #siteOptionsPanel{background:#161a10;color:#d6ebb8;border-color:#6b8b24}' +
    'html[data-theme=dark] #siteOptions [data-theme-choice]{background:#2d361d;color:#d6ebb8;border-color:#6b8b24}' +
    'html[data-theme=dark] #siteOptions [data-theme-choice]:hover{background:#242b17;color:#d8ecb9}' +
    '#siteOptions [data-theme-choice][aria-pressed=true],#siteOptions [data-theme-choice][aria-pressed=true]:hover,html[data-theme=dark] #siteOptions [data-theme-choice][aria-pressed=true],html[data-theme=dark] #siteOptions [data-theme-choice][aria-pressed=true]:hover{background:#bf2325;color:#fff;border-color:#bf2325}' +
    '#siteOptions button:focus-visible{outline:3px solid #bf2325;outline-offset:2px}' +
    '@media(max-width:500px){#siteOptions #siteOptionsButton{padding:6px 7px 5px}.masthead .brand img,.tool-masthead .tool-brand img{max-width:calc(100vw - 140px)}}';

  function normalize(value) {
    return value === 'dark' ? 'dark' : 'light';
  }

  function readStorage() {
    try {
      const s = globalThis.localStorage;
      return s ? normalize(s.getItem(KEY)) : 'light';
    } catch {
      return 'light';
    }
  }

  function writeStorage(theme) {
    try {
      const s = globalThis.localStorage;
      if (s) s.setItem(KEY, theme);
    } catch {
      // ignore storage errors
    }
  }

  let current = readStorage();
  let wrap = null;
  let optionsButton = null;
  let panel = null;
  let choiceButtons = [];
  let isOpen = false;
  let docBound = false;

  function setOpen(next) {
    isOpen = Boolean(next);
    if (panel) {
      panel.hidden = !isOpen;
      if (isOpen) panel.removeAttribute('hidden');
      else panel.setAttribute('hidden', '');
    }
    if (optionsButton) {
      optionsButton.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
  }

  function applyDom(theme) {
    const doc = globalThis.document;
    const root = doc && doc.documentElement;
    if (root) {
      if (theme === 'dark') root.setAttribute('data-theme', 'dark');
      else root.removeAttribute('data-theme');
    }
    for (let i = 0; i < choiceButtons.length; i++) {
      const btn = choiceButtons[i];
      const choice = btn.getAttribute('data-theme-choice');
      btn.setAttribute('aria-pressed', choice === theme ? 'true' : 'false');
    }
  }

  function get() {
    return current;
  }

  function set(theme) {
    current = normalize(theme);
    applyDom(current);
    writeStorage(current);
    return current;
  }

  function injectStyle(doc) {
    if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
    const parent = doc.head || doc.documentElement;
    if (!parent || !doc.createElement) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    parent.appendChild(style);
  }

  function resolveSibling(base, file) {
    if (!base) return '';
    try {
      return new URL(file, base).href;
    } catch {
      const clean = base.split(/[?#]/)[0];
      const i = clean.lastIndexOf('/');
      return i >= 0 ? clean.slice(0, i + 1) + file : file;
    }
  }

  function injectMusic(doc) {
    if (!scriptSrc) return;
    if (doc.getElementById && doc.getElementById(MUSIC_SCRIPT_ID)) return;
    const parent = doc.head || doc.documentElement;
    if (!parent || !doc.createElement) return;
    const script = doc.createElement('script');
    script.id = MUSIC_SCRIPT_ID;
    script.src = resolveSibling(scriptSrc, 'site-music.js');
    parent.appendChild(script);
  }

  function mount() {
    const doc = globalThis.document;
    if (!doc || !doc.querySelector) return;
    const header = doc.querySelector(HEADER_SEL);
    if (!header) return;
    injectStyle(doc);
    const existing = doc.getElementById && doc.getElementById(WRAP_ID);
    if (existing) {
      wrap = existing;
      if (doc.getElementById) {
        optionsButton = doc.getElementById(BTN_ID) || optionsButton;
        panel = doc.getElementById(PANEL_ID) || panel;
      }
      if (wrap.querySelectorAll) {
        choiceButtons = Array.prototype.slice.call(wrap.querySelectorAll('[data-theme-choice]'));
      }
      applyDom(current);
      injectMusic(doc);
      return;
    }

    wrap = doc.createElement('div');
    wrap.id = WRAP_ID;
    wrap.className = 'site-options';

    optionsButton = doc.createElement('button');
    optionsButton.type = 'button';
    optionsButton.id = BTN_ID;
    optionsButton.setAttribute('aria-expanded', 'false');
    optionsButton.setAttribute('aria-controls', PANEL_ID);
    optionsButton.textContent = 'Options';
    optionsButton.addEventListener('click', function () {
      setOpen(!isOpen);
    });

    panel = doc.createElement('div');
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Options');
    panel.hidden = true;
    panel.setAttribute('hidden', '');

    const heading = doc.createElement('div');
    heading.className = 'site-options-heading';
    heading.textContent = 'Theme';
    panel.appendChild(heading);

    const choices = doc.createElement('div');
    choices.className = 'site-options-choices';
    choiceButtons = [];

    const defs = [
      ['light', 'Light'],
      ['dark', 'Dark'],
    ];
    for (let i = 0; i < defs.length; i++) {
      const value = defs[i][0];
      const label = defs[i][1];
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-theme-choice', value);
      btn.textContent = label;
      btn.addEventListener('click', function () {
        set(value);
      });
      choices.appendChild(btn);
      choiceButtons.push(btn);
    }

    panel.appendChild(choices);
    wrap.appendChild(optionsButton);
    wrap.appendChild(panel);
    header.appendChild(wrap);

    if (!docBound && doc.addEventListener) {
      docBound = true;
      doc.addEventListener('click', function (ev) {
        if (!isOpen || !wrap) return;
        const target = ev && ev.target;
        if (target && wrap.contains && wrap.contains(target)) return;
        setOpen(false);
      });
      doc.addEventListener('keydown', function (ev) {
        if (!isOpen || !ev || ev.key !== 'Escape') return;
        setOpen(false);
        if (optionsButton && optionsButton.focus) optionsButton.focus();
      });
    }

    setOpen(false);
    applyDom(current);
    injectMusic(doc);
  }

  applyDom(current);

  const doc = globalThis.document;
  if (doc) {
    if (doc.readyState === 'loading' && doc.addEventListener) {
      doc.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }

  const target = typeof globalThis.addEventListener === 'function' ? globalThis : globalThis.window;
  if (target && typeof target.addEventListener === 'function') {
    target.addEventListener('storage', function (ev) {
      if (!ev || ev.key !== KEY) return;
      current = normalize(ev.newValue);
      applyDom(current);
    });
  }

  globalThis.SiteTheme = { get, set };
})();
