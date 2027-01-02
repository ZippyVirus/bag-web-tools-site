/* New CE web tooling: keep Lettering Studio text and settings across reloads in IndexedDB
   via SavedWorkBar. Falls back to a no-op when browser storage is unavailable. */
(function (root) {
  'use strict';

  const VALUE_FIELDS = ['text', 'preset', 'width', 'height', 'tracking', 'x', 'y', 'cx', 'cy', 'fit', 'palette'];
  const CHECK_FIELDS = ['noClut', 'gamePixels'];
  const SELECT_FIELDS = new Set(['preset', 'fit', 'palette']);
  const NUMBER_FIELDS = new Set(['width', 'height', 'tracking', 'x', 'y', 'cx', 'cy']);
  const DISABLED_FIELDS = ['width', 'height', 'fit'];

  const doc = (root && root.document) || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.getElementById !== 'function') return;

  const barEl = doc.getElementById('savedWorkBar');
  const savedWorkBarApi = root && root.SavedWorkBar;
  if (!barEl || !savedWorkBarApi || typeof savedWorkBarApi.attach !== 'function') return;

  const $ = id => doc.getElementById(id);
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function hasOption(select, value) {
    const opts = select && select.options;
    if (!opts) return false;
    for (let i = 0; i < opts.length; i++) {
      if (opts[i] && String(opts[i].value) === value) return true;
    }
    return false;
  }

  function readLimit(el, name) {
    let raw = null;
    if (el && typeof el.getAttribute === 'function') raw = el.getAttribute(name);
    if ((raw === null || raw === undefined || raw === '') && el && el[name] !== undefined) raw = el[name];
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function isValidWholeNumber(el, value) {
    if (typeof value !== 'string') return false;
    const s = value.trim();
    if (!/^-?\d+$/.test(s)) return false;
    const n = Number(s);
    if (!Number.isSafeInteger(n)) return false;
    const min = readLimit(el, 'min');
    const max = readLimit(el, 'max');
    if (min !== null && n < min) return false;
    if (max !== null && n > max) return false;
    return true;
  }

  function snapshot() {
    const fields = {};
    for (const id of VALUE_FIELDS) {
      const el = $(id);
      if (el) fields[id] = String(el.value);
    }
    const checks = {};
    for (const id of CHECK_FIELDS) {
      const el = $(id);
      if (el) checks[id] = !!el.checked;
    }
    return { v: 1, fields, checks };
  }

  function clearBarElement() {
    if (typeof barEl.replaceChildren === 'function') {
      barEl.replaceChildren();
    } else {
      while (barEl.firstChild && typeof barEl.removeChild === 'function') {
        barEl.removeChild(barEl.firstChild);
      }
    }
    barEl.textContent = '';
    if (barEl.dataset) barEl.dataset.kind = '';
    barEl.hidden = true;
  }

  function renderStudio() {
    if (root.BAG2Studio && typeof root.BAG2Studio.render === 'function') {
      try {
        root.BAG2Studio.render();
      } catch (e) { /* Keep restored text even if it no longer renders. */ }
    }
  }

  // Capture the state right after the page's inline script has finished its first render.
  const initial = snapshot();
  const initialDisabled = {};
  for (const id of DISABLED_FIELDS) {
    const el = $(id);
    if (el) initialDisabled[id] = !!el.disabled;
  }
  const helpEl = $('importHelp');
  const initialHelp = helpEl ? String(helpEl.textContent || '') : '';

  const bar = savedWorkBarApi.attach({ container: barEl, page: 'lettering' });

  let applying = false;
  let openPending = true;
  let editedDuringOpen = false;

  function hasWork() {
    for (const id of VALUE_FIELDS) {
      const el = $(id);
      if (el && String(el.value) !== initial.fields[id]) return true;
    }
    for (const id of CHECK_FIELDS) {
      const el = $(id);
      if (el && !!el.checked !== initial.checks[id]) return true;
    }
    return false;
  }

  function apply(data) {
    // If the user already typed while IndexedDB was still reading, keep their input instead.
    if (openPending && editedDuringOpen) return true;
    if (!data || typeof data !== 'object' || data.v !== 1) return false;
    const fields = data.fields;
    const checks = data.checks;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
    if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return false;

    applying = true;
    try {
      // Preset's onchange overwrites other fields and sets disabled states, so run it first.
      const presetEl = $('preset');
      if (presetEl && hasOwn(fields, 'preset') && typeof fields.preset === 'string' && hasOption(presetEl, fields.preset)) {
        presetEl.value = fields.preset;
        if (typeof presetEl.onchange === 'function') presetEl.onchange();
      }

      for (const id of VALUE_FIELDS) {
        if (id === 'preset') continue;
        if (!hasOwn(fields, id) || typeof fields[id] !== 'string') continue;
        const el = $(id);
        if (!el) continue;
        const val = fields[id];
        if (SELECT_FIELDS.has(id)) {
          if (!hasOption(el, val)) continue;
          el.value = val;
        } else if (NUMBER_FIELDS.has(id)) {
          if (!isValidWholeNumber(el, val)) continue;
          el.value = val.trim();
        } else {
          el.value = val;
        }
      }

      for (const id of CHECK_FIELDS) {
        if (!hasOwn(checks, id) || typeof checks[id] !== 'boolean') continue;
        const el = $(id);
        if (el) el.checked = checks[id];
      }

      renderStudio();
    } finally {
      applying = false;
    }
    return true;
  }

  function resetToInitial() {
    applying = true;
    try {
      for (const id of VALUE_FIELDS) {
        const el = $(id);
        if (el) el.value = initial.fields[id];
      }
      for (const id of CHECK_FIELDS) {
        const el = $(id);
        if (el) el.checked = initial.checks[id];
      }
      for (const id of DISABLED_FIELDS) {
        const el = $(id);
        if (el && hasOwn(initialDisabled, id)) el.disabled = initialDisabled[id];
      }
      if (helpEl) helpEl.textContent = initialHelp;
      renderStudio();
    } finally {
      applying = false;
    }
  }

  function onUserChange() {
    if (applying) return;
    if (openPending) {
      editedDuringOpen = true;
      return;
    }
    bar.touch();
  }

  for (const id of VALUE_FIELDS) {
    const el = $(id);
    if (!el || typeof el.addEventListener !== 'function') continue;
    el.addEventListener('input', onUserChange);
    el.addEventListener('change', onUserChange);
  }
  for (const id of CHECK_FIELDS) {
    const el = $(id);
    if (!el || typeof el.addEventListener !== 'function') continue;
    el.addEventListener('input', onUserChange);
    el.addEventListener('change', onUserChange);
  }

  const glyphsEl = $('glyphs');
  if (glyphsEl && typeof glyphsEl.addEventListener === 'function') {
    // Glyph buttons insert characters with setRangeText() without firing an input event.
    glyphsEl.addEventListener('click', ev => {
      const target = ev && ev.target;
      if (!target || target === glyphsEl) return;
      const btn = typeof target.closest === 'function'
        ? target.closest('button')
        : (target.tagName === 'BUTTON' ? target : null);
      if (!btn || btn === glyphsEl) return;
      onUserChange();
    });
  }

  function finishOpen() {
    openPending = false;
    if (editedDuringOpen) {
      editedDuringOpen = false;
      clearBarElement();
      bar.touch();
    }
  }

  bar.open({
    fileKey: 'lettering',
    name: 'your lettering',
    snapshot,
    hasWork,
    apply,
    onStartOver: resetToInitial
  }).then(finishOpen, finishOpen);
})(typeof window !== 'undefined' ? window : globalThis);
