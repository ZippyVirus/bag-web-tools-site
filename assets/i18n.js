/* Language of the site: English, or a translation from assets/i18n/<language>.json.
   Loaded in the head of every page, before theme.js.

   The pages and scripts stay in English. This file changes the text on its way to the screen: it looks up each text
   node and label, and a MutationObserver does the same for everything the tools write later. The English text is kept
   for each node, so switching back needs no reload. Text that has no translation stays in English.

   "Saved {0} files" in the list is a pattern: {0} stands for any value, and the value is looked up too.
   data-i18n-context="game" on an element looks up "Play [game]" first, for a word with two meanings or a heading in two parts.
   Put translate="no" on an element whose text must never change (file names, text typed by the visitor).
   New or changed text: see "Languages" in CONTRIBUTING.md. */
(function (root) {
  'use strict';
  const KEY = 'bag-language';
  const LANGUAGES = { en: 'English', es: 'Español' };
  const LOCALES = { en: 'en', es: 'es-419' }; // Latin American Spanish
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'label'];
  const SKIP = 'script,style,textarea,code,pre,svg,[translate="no"],[contenteditable=""],[contenteditable="true"]';

  // ---- Looking up a text -----------------------------------------------------------------------------------------

  const normal = text => text.replace(/\s+/g, ' ').trim();
  const hasLetters = text => /[A-Za-z]{2,}/.test(text);
  const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const NUMBER = /^(\d[\d\s.·/-]*)(.*)$/s;
  const HOLES = /\{(\d+)\}/g;
  const words = text => text.toLowerCase().match(/[a-z]{2,}/g) || [];

  /** Returns translate(text): the translation, or null when there is none. */
  function createTranslator(table) {
    const exact = new Map(), byWord = new Map(), cache = new Map(), segments = [];
    for (const [source, target] of Object.entries(table)) {
      if (!/\{\d+\}/.test(source)) { exact.set(source, target); continue; }
      const parts = source.split(/\{\d+\}/), list = parts.flatMap(words);
      if (!list.length) continue;
      // The longest word of a pattern finds it again without trying every pattern.
      const key = list.reduce((a, b) => (b.length > a.length ? b : a));
      const re = new RegExp(`^${parts.map(part => escapeRe(part).replace(/^ | $/g, '\\s*')).join('([\\s\\S]*?)')}$`);
      if (!byWord.has(key)) byWord.set(key, []);
      byWord.get(key).push({ re, target, fixed: parts.join('').length, weak: list.join('').length < 8 });
      // A value can be a tag of its own ("Saved <b>3</b> files"). The page then shows the parts around it one by one.
      const out = target.split(/\{\d+\}/);
      if ((source.match(HOLES) || []).join() === (target.match(HOLES) || []).join()) parts.forEach((part, i) => segments.push([normal(part), normal(out[i])]));
    }
    for (const [source, target] of segments) if (target && words(source).join('').length > 3 && !exact.has(source)) exact.set(source, target);
    for (const list of byWord.values()) list.sort((a, b) => b.fixed - a.fixed);

    /** The values of a pattern. null: "{0} and {1}" fits many sentences, so its unknown values must look like names. */
    function fill(item, values, depth) {
      const out = [];
      for (const value of values) {
        const found = depth < 4 ? around(value, depth + 1, !item.weak) : null;
        if (found === null && item.weak && (words(value).length > 2 || /^\s*[a-z]+(\s|$)|[()·|]/.test(value))) return null;
        out.push(found ?? value);
      }
      return out;
    }
    function byPattern(text, depth) {
      let best = null;
      for (const word of new Set(words(text))) {
        for (const item of byWord.get(word) || []) {
          if (best && best.item.fixed >= item.fixed) break;
          const hit = item.re.exec(text), values = hit && fill(item, hit.slice(1), depth);
          if (values) { best = { item, values }; break; }
        }
      }
      return best && best.item.target.replace(HOLES, (all, n) => best.values[n] ?? '');
    }
    /** Messages shown one after the other are looked up one by one. */
    function bySentence(text, depth) {
      const parts = text.split(/((?:^|\s+)[·|](?:\s+|$))/);
      if (parts.length > 1) {
        const shown = parts.map((part, i) => (i % 2 || !hasLetters(part) ? null : whole(part, depth + 1)));
        return shown.some(part => part !== null) ? parts.map((part, i) => shown[i] ?? part).join('') : null;
      }
      const pieces = text.split(/(?<=[.!?:])\s+|\s+(?=\()/);
      if (pieces.length < 2 || pieces.length > 24) return null;
      const out = [];
      let known = false;
      for (let i = 0; i < pieces.length;) {
        let found = null, end = i === 0 ? pieces.length - 1 : pieces.length;
        for (; end > i; end--) if ((found = whole(pieces.slice(i, end).join(' '), depth + 1, false)) !== null) break;
        if (found === null) { out.push(pieces[i++]); continue; }
        out.push(found);
        known = true;
        i = end;
      }
      return known ? out.join(' ') : null;
    }
    function whole(text, depth, split = true) {
      if (exact.has(text)) return exact.get(text);
      return byPattern(text, depth) ?? (split && depth < 3 && text.length < 2000 ? bySentence(text, depth) : null);
    }
    function around(text, depth, split) {
      const key = normal(text);
      if (!hasLetters(key)) return null;
      let found = whole(key, depth, split);
      // "02 What to replace": the number of a heading is not part of the list.
      const number = found === null && NUMBER.exec(key);
      if (number && number[2] && (found = whole(number[2], depth)) !== null) found = number[1] + found;
      return found === null ? null : /^\s*/.exec(text)[0] + found + /\s*$/.exec(text)[0];
    }
    function translate(text) {
      if (cache.has(text)) return cache.get(text);
      const found = around(text, 0);
      if (cache.size > 5000) cache.clear();
      cache.set(text, found);
      return found;
    }
    /** The translation of "text [context]", or null. */
    translate.inContext = (text, context) => {
      const found = exact.get(`${normal(text)} [${context}]`);
      return found === undefined ? null : /^\s*/.exec(text)[0] + found + /\s*$/.exec(text)[0];
    };
    return translate;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createTranslator, LANGUAGES, ATTRS };
  const doc = root.document;
  if (!doc || !doc.documentElement || typeof root.MutationObserver !== 'function') return;

  // ---- The page --------------------------------------------------------------------------------------------------

  const scriptSrc = (doc.currentScript && doc.currentScript.src) || '';
  const texts = new WeakMap();  // text node -> { source, shown }
  const labels = new WeakMap(); // element -> { attribute: { source, shown } }
  const shownTexts = new Map(); // translation -> English, see english()
  let language = 'en', translate = null, lookup = null, observer = null, toggle = null, turn = 0;

  const read = () => {
    try { const saved = root.localStorage.getItem(KEY); return Object.prototype.hasOwnProperty.call(LANGUAGES, saved) ? saved : 'en'; } catch { return 'en'; }
  };

  /** Scripts sometimes copy text that is already on the page (a button label to put back later, a heading, the title).
      Such a copy is a translation; this gives its English text. Anything else comes back unchanged. */
  function english(text) {
    const key = normal(text), number = NUMBER.exec(key);
    let source = shownTexts.get(key);
    if (source === undefined && number && shownTexts.has(number[2])) source = number[1] + shownTexts.get(number[2]);
    return source === undefined || lookup(text) !== null ? text : /^\s*/.exec(text)[0] + source + /\s*$/.exec(text)[0];
  }

  function showText(node) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP)) return;
    let known = texts.get(node);
    if (!known || known.shown !== node.data) {
      const source = english(node.data);
      if (!known && !translate && source === node.data) return;
      texts.set(node, (known = { source, shown: node.data }));
    }
    const context = translate && parent.closest('[data-i18n-context]');
    const next = (translate && ((context && translate.inContext(known.source, context.getAttribute('data-i18n-context'))) ?? translate(known.source))) ?? known.source;
    if (next !== known.source) shownTexts.set(normal(next), normal(known.source));
    if (next === node.data) return;
    // An option without a value is read by its text, so it keeps the English text as its value.
    if (parent.tagName === 'OPTION' && !parent.hasAttribute('value')) parent.setAttribute('value', normal(known.source));
    known.shown = next;
    node.data = next;
  }

  function showLabel(el, name) {
    const value = el.getAttribute(name);
    if (value === null || el.closest('[translate="no"]')) return;
    let all = labels.get(el), known = all && all[name];
    if (!known || known.shown !== value) {
      const source = english(value);
      if (!known && !translate && source === value) return;
      if (!all) labels.set(el, (all = {}));
      all[name] = known = { source, shown: value };
    }
    const next = (translate && translate(known.source)) ?? known.source;
    if (next !== known.source) shownTexts.set(normal(next), normal(known.source));
    if (next === value) return;
    known.shown = next;
    el.setAttribute(name, next);
  }

  function showTree(top) {
    if (top.nodeType === 3) { showText(top); return; }
    if (top.nodeType !== 1) return;
    const walker = doc.createTreeWalker(top, 5 /* elements and text */);
    for (let node = top; node; node = walker.nextNode()) {
      if (node.nodeType === 3) showText(node);
      else for (const name of ATTRS) if (node.hasAttribute(name)) showLabel(node, name);
    }
  }

  function watch() {
    if (observer) return;
    observer = new root.MutationObserver(changes => {
      for (const change of changes) {
        if (change.type === 'characterData') showText(change.target);
        else if (change.type === 'attributes') showLabel(change.target, change.attributeName);
        else change.addedNodes.forEach(showTree);
      }
    });
    observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // The browser's own question and message boxes.
  for (const name of ['alert', 'confirm', 'prompt']) {
    const own = root[name];
    if (typeof own === 'function') root[name] = (text, ...rest) => own.call(root, (translate && typeof text === 'string' && translate(text)) || text, ...rest);
  }

  const reveal = () => doc.documentElement.style.removeProperty('opacity');

  function apply(next, table) {
    language = next;
    translate = table ? createTranslator(table) : null;
    if (translate) lookup = translate;
    doc.documentElement.lang = LOCALES[next];
    if (translate) watch();
    showTree(doc.documentElement);
    reveal();
    drawToggle();
    // A tool tab is a frame; the browser shows the title of the page around it.
    if (root.parent !== root && root.PageTabs && root.PageTabs.isShowing(root)) root.parent.document.title = doc.title;
  }

  async function use(next) {
    const mine = ++turn;
    if (next === 'en') { if (language !== 'en') apply('en', null); return; }
    try {
      const answer = await root.fetch(new URL(`i18n/${next}.json`, scriptSrc || doc.baseURI));
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const table = (await answer.json()).text;
      if (mine === turn) apply(next, table);
    } catch (error) {
      root.console.warn('The translation did not load:', error);
      if (mine === turn) reveal();
    }
  }

  function set(next) {
    if (!Object.prototype.hasOwnProperty.call(LANGUAGES, next)) return;
    try { root.localStorage.setItem(KEY, next); } catch { /* not kept after a reload */ }
    use(next);
  }

  // ---- The button in the page header, next to Options ---------------------------------------------------------------

  // Pixel flags, 12 x 7: one letter per pixel. Latin American Spanish has Mexico's flag.
  const COLOURS = { B: '#2b3a7a', R: '#c2262e', W: '#ffffff', G: '#1c7a45', o: '#8a5a2b', g: '#5f9a3a' };
  const FLAGS = {
    en: ['BWBWBRRRRRRR', 'BBWBBWWWWWWW', 'BWBWBRRRRRRR', 'BBBBBWWWWWWW', 'RRRRRRRRRRRR', 'WWWWWWWWWWWW', 'RRRRRRRRRRRR'],
    es: ['GGGGWWWWRRRR', 'GGGGWWWWRRRR', 'GGGGWooWRRRR', 'GGGGooWoRRRR', 'GGGGWooWRRRR', 'GGGGWggWRRRR', 'GGGGWWWWRRRR'],
  };
  function flag(name) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ class: 'site-flag', viewBox: '0 0 12 7', width: 24, height: 14, 'shape-rendering': 'crispEdges', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
    FLAGS[name].forEach((row, y) => {
      for (const run of row.matchAll(/(.)\1*/g)) {
        const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
        for (const [key, value] of Object.entries({ x: run.index, y, width: run[0].length, height: 1, fill: COLOURS[run[1]] })) rect.setAttribute(key, value);
        svg.append(rect);
      }
    });
    return svg;
  }

  function drawToggle() {
    if (!toggle) return;
    const other = language === 'en' ? 'es' : 'en';
    toggle.replaceChildren(flag(other), LANGUAGES[other]);
    toggle.lang = LOCALES[other];
    toggle.dataset.language = other;
  }
  function mount() {
    const options = doc.getElementById('siteOptions');
    if (!options || doc.getElementById('siteLanguageButton')) return;
    const style = doc.createElement('style');
    style.textContent = '#siteOptions #siteLanguageButton{display:inline-block;box-sizing:border-box;width:auto;min-width:0;height:auto;margin:0 6px 0 0;padding:6px 8px 5px;border:0;border-bottom:2px solid #6b8b24;border-radius:0;background:#d9eb86;color:#294013;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;text-decoration:underline;letter-spacing:0;box-shadow:none;cursor:pointer}' +
      '#siteLanguageButton .site-flag{display:inline-block;width:24px;height:14px;margin:-2px 7px -2px 1px;vertical-align:middle;outline:1px solid #314914}' +
      '#siteOptions #siteLanguageButton:hover{background:#f5ffca;color:#263b12}' +
      'html[data-theme=dark] #siteOptions #siteLanguageButton{background:#2d361d;color:#d6ebb8}' +
      'html[data-theme=dark] #siteOptions #siteLanguageButton:hover{background:#242b17;color:#d8ecb9}' +
      '@media(max-width:500px){#siteOptions #siteLanguageButton{display:block;margin:0 0 6px auto}}';
    doc.head.append(style);
    toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.id = 'siteLanguageButton';
    toggle.setAttribute('translate', 'no');
    toggle.addEventListener('click', () => set(toggle.dataset.language));
    options.prepend(toggle);
    drawToggle();
  }

  root.SiteLanguage = { get: () => language, set, text: value => (translate && translate(value)) ?? value };
  // The other tabs of the site are frames with their own copy of this script; they follow through the storage event.
  root.addEventListener('storage', event => { if (event.key === KEY) use(read()); });

  const start = read();
  if (start !== 'en') {
    // Nothing is shown for a moment, so the page does not flash in English first.
    doc.documentElement.style.opacity = '0';
    root.setTimeout(reveal, 1500);
    use(start);
  }
  // theme.js builds the Options button on the same event, after this listener, so wait one step.
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => root.setTimeout(mount, 0));
  else root.setTimeout(mount, 0);
})(typeof window !== 'undefined' ? window : globalThis);
