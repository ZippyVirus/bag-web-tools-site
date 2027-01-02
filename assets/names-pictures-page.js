/* Names & Portraits page DOM wiring for BAG2_Names_Pictures.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2NamesPicturesPage = api;
})(globalThis, function (root) {
  'use strict';

  const $ = id => (root.document ? root.document.getElementById(id) : null);

  const PICTURE_GROUPS = Object.freeze([
    { kind: 'hud-name', heading: 'Name in a match' },
    { kind: 'css-name', heading: 'Name on character select' },
    { kind: 'css-portrait', heading: 'Portrait on character select' },
    { kind: 'icon', heading: 'Icon on character select' },
    { kind: 'vs-portrait', heading: 'Versus screen portrait' },
    { kind: 'vs-name', heading: 'Versus screen name' },
    { kind: 'map-icon', heading: 'Campaign map icon' },
    { kind: 'ranking-icon', heading: 'High score icon' }
  ]);

  const FIT_OPTIONS = Object.freeze([
    { value: 'contain', label: 'Whole picture' },
    { value: 'cover', label: 'Fill' },
    { value: 'stretch', label: 'Stretch' }
  ]);

  const COLOUR_OPTIONS = Object.freeze([
    { value: 'keep-palette', label: "Keep the game's colours" },
    { value: 'new-palette', label: "Use the picture's colours" }
  ]);

  const MAX_SAVED_SOURCE_BYTES = 2 * 1024 * 1024;
  const TITLE_DEBOUNCE_MS = 150;
  const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const ACCEPTED_IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

  const state = {
    openSeq: 0,
    dancerSeq: 0,
    wired: false,
    listeners: [],
    sharedId: null,
    stopFollow: null,
    gamesBar: null,
    savedBar: null,
    applyingSaved: false,
    fileName: '',
    map: null,
    source: null,
    dancers: [],
    picById: new Map(),
    selectedTab: 'dancers',
    selectedDancer: null,
    pictureCache: new Map(),
    pictureEdits: new Map(),
    cardRefs: new Map(),
    dancerIconRefs: new Map(),
    titles: null,
    titleGroups: [],
    titleGroupByTrack: new Map(),
    titlePalette: null,
    titlesLoading: false,
    titleEdits: new Map(),
    titleTimers: new Map(),
    titleRowRefs: new Map(),
    glyphDrawer: null,
    variantPanel: null,
    hasVariantSlots: false,
    sending: false
  };

  function el(tag, props, ...kids) {
    const node = root.document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null) continue;
        if (k === 'className' || k === 'id' || k === 'type' || k === 'value' || k === 'textContent' || k === 'hidden' || k === 'disabled' || k === 'href' || k === 'download' || k === 'width' || k === 'height') {
          node[k] = v;
        } else if (k === 'dataset' && node.dataset) {
          Object.assign(node.dataset, v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const k of kids) {
      if (k !== null && k !== undefined) node.appendChild(typeof k === 'string' ? root.document.createTextNode(k) : k);
    }
    return node;
  }

  function addListener(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    state.listeners.push({ target, type, fn, opts });
  }

  function removeAllListeners() {
    for (const item of state.listeners) {
      if (item.target && typeof item.target.removeEventListener === 'function') {
        item.target.removeEventListener(item.type, item.fn, item.opts);
      }
    }
    state.listeners = [];
  }

  function clearEl(node) {
    if (!node) return;
    while (node.children && node.children.length) node.children[node.children.length - 1].remove();
    node.textContent = '';
  }

  function setStatusBox(id, kind, text) {
    const box = typeof id === 'string' ? $(id) : id;
    if (!box) return;
    clearEl(box);
    if (box.dataset) box.dataset.kind = kind || '';
    if (text) {
      box.appendChild(el('p', { textContent: String(text) }));
      box.hidden = false;
    } else if (id === 'sendStatus' || id === 'songsStatus') {
      box.hidden = true;
    }
  }

  function setStatusLines(box, kind, lines) {
    if (!box) return;
    clearEl(box);
    if (box.dataset) box.dataset.kind = kind || '';
    const list = Array.isArray(lines) ? lines.filter(Boolean) : [];
    if (!list.length) { box.hidden = true; return; }
    for (const line of list) box.appendChild(el('p', { textContent: String(line) }));
    box.hidden = false;
  }

  function texelAspect() {
    return root.CeIdentity && typeof root.CeIdentity.PS1_TEXEL_ASPECT === 'number' ? root.CeIdentity.PS1_TEXEL_ASPECT : 0.625;
  }

  function wholeZoom(w, h, maxW, maxH) {
    const z = Math.floor(Math.min(maxW / Math.max(1, w * texelAspect()), maxH / Math.max(1, h)));
    return Math.max(1, Math.min(4, z));
  }

  function yieldTurn() {
    return new Promise(r => (typeof root.setTimeout === 'function' ? root.setTimeout(r, 0) : setTimeout(r, 0)));
  }

  function sanitizePlainText(text) {
    return String(text || '')
      .replace(/\bpalettes?\b/gi, 'colours')
      .replace(/\bCLUTs?\b/gi, 'colours')
      .replace(/\btexels?\b/gi, 'pixels')
      .replace(/\brows?\b/gi, 'entries')
      .replace(/\bmaps?\b/gi, 'lists');
  }

  function plainFitWarning(w) {
    const msg = String(w || '');
    if (/no 0x0000 entry|transparent pixels mapped/i.test(msg)) {
      return "Clear areas in your picture may not stay see-through with the game's colours.";
    }
    if (/Colour match error is high|RGB555/i.test(msg)) {
      return "Some colours in your picture are not close to the game's colours and may look different.";
    }
    return sanitizePlainText(msg);
  }

  function plainFitError(err, pic) {
    const msg = err && err.message ? String(err.message) : String(err || 'Could not fit this picture.');
    if (/new-palette|shared with/i.test(msg)) {
      const names = pic ? sharedColourNames(state.map, pic) : '';
      return names
        ? "Cannot use the picture's colours because these colours are shared with: " + names + '.'
        : "Cannot use the picture's colours because other pictures share the same colours.";
    }
    return sanitizePlainText(msg);
  }

  function dancerDisplayName(group) {
    if (group && typeof group.name === 'string' && group.name.trim()) return group.name.trim();
    const pics = Array.isArray(group && group.pictures) ? group.pictures : [];
    const sample = pics.find(p => p && p.kind === 'icon' && p.label) || pics.find(p => p && p.label);
    if (sample && typeof sample.label === 'string') {
      const before = sample.label.split(/[,0-9]/)[0].trim();
      if (before) return before;
      const beforeComma = sample.label.split(',')[0].trim();
      if (beforeComma) return beforeComma;
    }
    return String((group && group.dancer) || '');
  }

  function primaryPaletteIndex(pic) {
    if (!pic || !Array.isArray(pic.palettes)) return 0;
    const idx = pic.palettes.findIndex(p => p && p.use === 'normal');
    return idx >= 0 ? idx : 0;
  }

  function alsoChangesIds(map, picId) {
    if (!map || !Array.isArray(map.pictures)) return [];
    const pic = state.picById.get(picId) || map.pictures.find(p => p && p.id === picId);
    const others = new Set();
    if (pic && Array.isArray(pic.shared_with)) {
      for (const sid of pic.shared_with) if (sid && sid !== picId) others.add(sid);
    }
    for (const other of map.pictures) {
      if (other && other.id !== picId && Array.isArray(other.shared_with) && other.shared_with.includes(picId)) {
        others.add(other.id);
      }
    }
    // Pictures the game never shows are not in the dancer list, so they are not named here either.
    return Array.from(others).filter(id => { const p = map.pictures.find(q => q && q.id === id); return !p || p.shown !== false; });
  }

  function labelsForIds(ids) {
    const out = [], seen = new Set();
    for (const id of ids) {
      const other = state.picById.get(id);
      const lbl = other && other.label ? other.label : id;
      if (!seen.has(lbl)) { seen.add(lbl); out.push(lbl); }
    }
    return out;
  }

  // Match names share their colours with every other dancer's: name a few and count the rest.
  function shortLabelList(labels) {
    if (labels.length <= 4) return labels.join(', ');
    return labels.slice(0, 3).join(', ') + ' and ' + (labels.length - 3) + ' more pictures';
  }

  function alsoChangesLabels(map, picId) {
    return labelsForIds(alsoChangesIds(map, picId));
  }

  function canUsePictureColours(map, pic) {
    return !!map && !!pic && root.CeIdentity.ownColours(map, pic.id).allowed;
  }

  function sharedColourNames(map, pic) {
    const shown = root.CeIdentity.ownColours(map, pic.id).others.filter(id => (state.picById.get(id) || {}).shown !== false);
    return shortLabelList(labelsForIds(shown));
  }

  function sharedColourReason(map, pic) {
    const names = sharedColourNames(map, pic);
    return names
      ? "This picture keeps the game's colours because its colours are shared with: " + names + '.'
      : "This picture keeps the game's colours because other pictures share the same colours.";
  }

  function putRgba(canvas, rgba, w, h) {
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx || !rgba || typeof ctx.putImageData !== 'function') return;
    if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, w, h);
    let imgData;
    if (typeof ctx.createImageData === 'function') {
      imgData = ctx.createImageData(w, h);
      if (imgData && imgData.data && typeof imgData.data.set === 'function') imgData.data.set(rgba);
    } else if (typeof root.ImageData === 'function') {
      imgData = new root.ImageData(new Uint8ClampedArray(rgba), w, h);
    } else {
      imgData = { width: w, height: h, data: new Uint8ClampedArray(rgba) };
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function drawRgbaToCanvas(canvas, rgba, w, h, zoom) {
    if (!canvas || !w || !h) return;
    const z = Math.max(1, Math.floor(zoom || 1));
    const dispW = Math.max(1, Math.round(w * texelAspect() * z));
    const dispH = Math.max(1, Math.round(h * z));
    canvas.width = w;
    canvas.height = h;
    if (canvas.style) { canvas.style.width = dispW + 'px'; canvas.style.height = dispH + 'px'; }
    if (canvas.dataset) { canvas.dataset.zoom = String(z); canvas.dataset.displayWidth = String(dispW); canvas.dataset.displayHeight = String(dispH); }
    putRgba(canvas, rgba, w, h);
  }

  function drawIconCanvas(canvas, rgba, w, h) {
    if (!canvas || !w || !h) return;
    const aspect = texelAspect();
    const scale = Math.min(32 / Math.max(1, w * aspect), 32 / Math.max(1, h));
    canvas.width = w;
    canvas.height = h;
    if (canvas.style) {
      canvas.style.width = Math.max(1, Math.round(w * aspect * scale)) + 'px';
      canvas.style.height = Math.max(1, Math.round(h * scale)) + 'px';
    }
    putRgba(canvas, rgba, w, h);
  }

  function inferTitlePalette(titles) {
    const pal = Array.from({ length: 16 }, (_, i) => (i === 0 ? [0, 0, 0, 0] : [255, 255, 255, Math.round((i * 255) / 15)]));
    const seen = new Uint8Array(16);
    for (const item of titles || []) {
      if (!item || !item.indices || !item.rgba) continue;
      const len = Math.min(item.indices.length, Math.floor(item.rgba.length / 4));
      for (let i = 0; i < len; i++) {
        const idx = item.indices[i] & 0x0f;
        if (!seen[idx]) {
          seen[idx] = 1;
          const o = i * 4;
          pal[idx] = [item.rgba[o], item.rgba[o + 1], item.rgba[o + 2], item.rgba[o + 3]];
        }
      }
    }
    return pal;
  }

  function decodeTitleIndicesToRgba(indices, w, h) {
    const pal = state.titlePalette || inferTitlePalette(state.titles);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const c = pal[indices[i] & 0x0f], o = i * 4;
      out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = c[3];
    }
    return out;
  }

  function decodeIndexedWithPalette(indices, palette, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const c16 = palette[indices[i]] || 0;
      if (c16 === 0) continue;
      const o = i * 4;
      out[o] = Math.round((c16 & 31) * 255 / 31);
      out[o + 1] = Math.round(((c16 >>> 5) & 31) * 255 / 31);
      out[o + 2] = Math.round(((c16 >>> 10) & 31) * 255 / 31);
      out[o + 3] = 255;
    }
    return out;
  }

  function findSharedEditFor(picId) {
    if (!state.map || state.pictureEdits.has(picId)) return null;
    for (const sid of alsoChangesIds(state.map, picId)) {
      if (state.pictureEdits.has(sid)) return state.pictureEdits.get(sid);
    }
    return null;
  }

  const variantCount = () => (state.variantPanel ? state.variantPanel.getCount() : 0);
  const totalChanges = () => state.pictureEdits.size + state.titleEdits.size + variantCount();
  const hasChanges = () => totalChanges() > 0;

  function touchSavedWork() {
    if (state.savedBar && state.map && !state.applyingSaved) state.savedBar.touch();
  }

  function snapshotSavedWork() {
    const pictures = [];
    for (const edit of state.pictureEdits.values()) {
      const keepSrc = edit.sourceImage && typeof edit.sourceSize === 'number' && edit.sourceSize <= MAX_SAVED_SOURCE_BYTES;
      pictures.push({
        id: edit.id,
        fit: edit.fit,
        mode: edit.mode,
        indices: edit.indices.slice(),
        palettes: edit.palettes ? edit.palettes.map(p => (p ? p.slice() : null)) : null,
        preview: edit.preview ? edit.preview.slice() : null,
        warnings: Array.isArray(edit.warnings) ? edit.warnings.slice() : [],
        sourceImage: keepSrc ? { width: edit.sourceImage.width, height: edit.sourceImage.height, data: new Uint8ClampedArray(edit.sourceImage.data) } : null,
        sourceSize: keepSrc ? edit.sourceSize : null
      });
    }
    const titles = [];
    for (const edit of state.titleEdits.values()) {
      titles.push({
        track: edit.track,
        inputText: edit.inputText,
        text: edit.text,
        width: edit.width,
        indices: edit.indices.slice(),
        warnings: Array.isArray(edit.warnings) ? edit.warnings.slice() : [],
        origName: edit.origName || null
      });
    }
    const snap = { version: 1, pictures, titles };
    if (state.variantPanel) {
      const variants = state.variantPanel.snapshotSaved(MAX_SAVED_SOURCE_BYTES);
      if (variants.length > 0) snap.variants = variants;
    }
    return snap;
  }

  function applySavedWork(data) {
    if (!state.map || !data || typeof data !== 'object' || data.version !== 1) return false;
    const savedPics = Array.isArray(data.pictures) ? data.pictures : [];
    const savedTitles = Array.isArray(data.titles) ? data.titles : [];
    const savedVariants = Array.isArray(data.variants) ? data.variants : [];
    if (!savedPics.length && !savedTitles.length && !savedVariants.length) return false;

    let applied = 0;
    state.applyingSaved = true;
    try {
      state.pictureEdits.clear();
      state.titleEdits.clear();
      clearAllTitleTimers();

      for (const item of savedPics) {
        if (!item || typeof item.id !== 'string' || !state.picById.has(item.id)) continue;
        const pic = state.picById.get(item.id);
        const indices = item.indices instanceof Uint8Array ? item.indices.slice() : (Array.isArray(item.indices) ? Uint8Array.from(item.indices) : null);
        if (!indices || indices.length !== pic.width * pic.height) continue;
        const palettes = Array.isArray(item.palettes)
          ? item.palettes.map(p => (p == null ? null : (p instanceof Uint16Array ? p.slice() : Uint16Array.from(p))))
          : null;
        const preview = item.preview instanceof Uint8ClampedArray
          ? item.preview.slice()
          : (item.preview ? new Uint8ClampedArray(item.preview) : null);
        let sourceImage = null, sourceSize = null;
        if (item.sourceImage && item.sourceImage.width && item.sourceImage.height && item.sourceImage.data) {
          const sData = new Uint8ClampedArray(item.sourceImage.data);
          if (sData.length === item.sourceImage.width * item.sourceImage.height * 4) {
            sourceImage = { width: item.sourceImage.width, height: item.sourceImage.height, data: sData };
            sourceSize = typeof item.sourceSize === 'number' ? item.sourceSize : sData.byteLength;
          }
        }
        for (const sid of alsoChangesIds(state.map, item.id)) state.pictureEdits.delete(sid);
        state.pictureEdits.set(item.id, {
          id: item.id,
          fit: item.fit || 'contain',
          mode: item.mode === 'new-palette' ? 'new-palette' : 'keep-palette',
          indices,
          palettes,
          preview,
          warnings: Array.isArray(item.warnings) ? item.warnings.slice() : [],
          sourceImage,
          sourceSize,
          optionError: ''
        });
        applied++;
      }

      for (const item of savedTitles) {
        if (!item || !Number.isInteger(item.track) || !Number.isInteger(item.width) || item.width <= 0) continue;
        const indices = item.indices instanceof Uint8Array ? item.indices.slice() : (Array.isArray(item.indices) ? Uint8Array.from(item.indices) : null);
        if (!indices) continue;
        const key = primaryTrackFor(item.track);
        const title = findTitleByTrack(key);
        state.titleEdits.delete(key);
        state.titleEdits.set(key, {
          track: key,
          inputText: typeof item.inputText === 'string' ? item.inputText : String(item.text || ''),
          text: String(item.text || ''),
          width: item.width,
          indices,
          warnings: Array.isArray(item.warnings) ? item.warnings.slice() : [],
          origName: (title && title.name) || item.origName || null
        });
        applied++;
      }

      if (state.variantPanel) {
        applied += state.variantPanel.restoreSaved(savedVariants);
      }
    } finally {
      state.applyingSaved = false;
    }

    if (applied === 0) return false;
    refreshAfterStateChange();
    return true;
  }

  function refreshAfterStateChange() {
    updateDancerBadgesAndIcons();
    for (const picId of state.cardRefs.keys()) updatePictureCard(picId);
    if (state.titles) refreshTitleRoomsAndFits();
    renderSendBar();
  }

  function updateDancerBadgesAndIcons() {
    for (const group of state.dancers) {
      const ref = state.dancerIconRefs.get(group.dancer);
      if (!ref) continue;
      const count = group.pictures.filter(p => state.pictureEdits.has(p.id)).length;
      if (ref.badge) {
        ref.badge.textContent = count > 0 ? String(count) : '';
        ref.badge.hidden = count === 0;
      }
      if (group.iconPic && ref.canvas) {
        const edit = state.pictureEdits.get(group.iconPic.id);
        const orig = state.pictureCache.get(group.iconPic.id);
        if (edit && edit.preview) {
          drawIconCanvas(ref.canvas, edit.preview, group.iconPic.width, group.iconPic.height);
        } else {
          const sharedEdit = findSharedEditFor(group.iconPic.id);
          const srcPic = sharedEdit ? state.picById.get(sharedEdit.id) : null;
          const picSpec = state.picById.get(group.iconPic.id) || group.iconPic;
          if (sharedEdit && srcPic && srcPic.width === group.iconPic.width && srcPic.height === group.iconPic.height && sharedEdit.indices && orig && Array.isArray(orig.palettes) && orig.palettes[primaryPaletteIndex(picSpec)]) {
            const rgba = decodeIndexedWithPalette(sharedEdit.indices, orig.palettes[primaryPaletteIndex(picSpec)], group.iconPic.width, group.iconPic.height);
            drawIconCanvas(ref.canvas, rgba, group.iconPic.width, group.iconPic.height);
          } else if (orig && orig.rgba) {
            drawIconCanvas(ref.canvas, orig.rgba, orig.width, orig.height);
          }
        }
      }
    }
  }

  function getTitleErrorSongs() {
    const names = [];
    const seen = new Set();
    const add = track => {
      const t = findTitleByTrack(track);
      const ed = state.titleEdits.get(track);
      const name = (t && t.name) || (ed && ed.origName) || ('Song ' + (track + 1));
      if (!seen.has(name)) { seen.add(name); names.push(name); }
    };
    for (const [track, ref] of state.titleRowRefs.entries()) {
      if (ref && ref.hasError) add(track);
    }
    for (const [track, edit] of state.titleEdits.entries()) {
      if (edit && edit.fitError) add(track);
    }
    return names;
  }

  function renderSendBar() {
    const count = totalChanges();
    const hasPendingTitles = state.titleTimers.size > 0;
    const errSongs = getTitleErrorSongs();
    const countEl = $('changeCount');
    if (countEl) countEl.textContent = count === 1 ? '1 change' : count + ' changes';
    const undoAllBtn = $('undoAllBtn');
    if (undoAllBtn) undoAllBtn.disabled = count === 0 || state.sending;
    const sendBtn = $('sendToBuilderBtn');
    if (sendBtn) sendBtn.disabled = (count === 0 && !hasPendingTitles) || errSongs.length > 0 || state.sending || !state.map;
  }

  function clearAllTitleTimers() {
    for (const t of state.titleTimers.values()) (typeof root.clearTimeout === 'function' ? root.clearTimeout(t) : clearTimeout(t));
    state.titleTimers.clear();
  }

  function undoAll() {
    clearAllTitleTimers();
    state.pictureEdits.clear();
    state.titleEdits.clear();
    if (state.variantPanel) state.variantPanel.clear();
    for (const ref of state.titleRowRefs.values()) if (ref) ref.hasError = false;
    setStatusBox('sendStatus', '', '');
    refreshAfterStateChange();
    touchSavedWork();
  }

  function isAcceptedImageFile(file) {
    if (!file) return false;
    if (typeof file.width === 'number' && typeof file.height === 'number' && file.data) return true;
    const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    if (type && ACCEPTED_IMAGE_TYPES.has(type)) return true;
    return typeof file.name === 'string' && ACCEPTED_IMAGE_EXT.test(file.name);
  }

  async function decodeImageFile(file) {
    if (!isAcceptedImageFile(file)) throw new Error('Choose a PNG, JPG, or WebP picture.');
    if (typeof root.NamesPicturesDecodeImage === 'function') {
      const res = await root.NamesPicturesDecodeImage(file);
      if (!res || !res.width || !res.height || !res.data) throw new Error('Could not read that picture.');
      return { width: res.width, height: res.height, data: new Uint8ClampedArray(res.data), fileSize: typeof res.fileSize === 'number' ? res.fileSize : (typeof file.size === 'number' ? file.size : res.data.byteLength) };
    }
    if (typeof file.width === 'number' && typeof file.height === 'number' && file.data) {
      return { width: file.width, height: file.height, data: new Uint8ClampedArray(file.data), fileSize: typeof file.size === 'number' ? file.size : file.data.byteLength };
    }
    if (typeof root.createImageBitmap === 'function') {
      const bmp = await root.createImageBitmap(file);
      try {
        const c = el('canvas', { width: bmp.width, height: bmp.height });
        const ctx = c.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        const imgData = ctx.getImageData(0, 0, bmp.width, bmp.height);
        return { width: bmp.width, height: bmp.height, data: imgData.data, fileSize: typeof file.size === 'number' ? file.size : imgData.data.byteLength };
      } finally {
        if (typeof bmp.close === 'function') bmp.close();
      }
    }
    if (root.URL && typeof root.URL.createObjectURL === 'function' && typeof root.Image === 'function') {
      const url = root.URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const i = new root.Image();
          i.onload = () => resolve(i);
          i.onerror = () => reject(new Error('Could not read that picture.'));
          i.src = url;
        });
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        const c = el('canvas', { width: w, height: h });
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, w, h);
        return { width: w, height: h, data: imgData.data, fileSize: typeof file.size === 'number' ? file.size : imgData.data.byteLength };
      } finally {
        if (typeof root.URL.revokeObjectURL === 'function') root.URL.revokeObjectURL(url);
      }
    }
    throw new Error('Could not read that picture in this browser.');
  }

  async function readPictureCached(picId, seq) {
    if (state.pictureCache.has(picId)) return state.pictureCache.get(picId);
    const data = await root.CeIdentity.readPicture(state.map, picId, state.source);
    if (seq !== state.openSeq) return null;
    state.pictureCache.set(picId, data);
    return data;
  }

  function runFitAndStore(picId, sourceImage, sourceSize, fit, mode, orig) {
    const pic = state.picById.get(picId);
    if (!state.map || !pic || !orig) return false;
    let fitted;
    try {
      fitted = root.CeIdentity.fitPicture(
        state.map,
        picId,
        { width: sourceImage.width, height: sourceImage.height, data: sourceImage.data },
        { fit, mode, palettes: orig.palettes }
      );
    } catch (err) {
      const reason = plainFitError(err, pic);
      const existing = state.pictureEdits.get(picId);
      if (existing) { existing.optionError = reason; updatePictureCard(picId); }
      else { const ref = state.cardRefs.get(picId); if (ref && ref.status) setStatusLines(ref.status, 'error', [reason]); }
      return false;
    }

    const sharedIds = alsoChangesIds(state.map, picId);
    const removedLabels = [];
    for (const sid of sharedIds) {
      if (state.pictureEdits.has(sid)) {
        state.pictureEdits.delete(sid);
        const sp = state.picById.get(sid);
        const lbl = (sp && sp.label) || sid;
        if (!removedLabels.includes(lbl)) removedLabels.push(lbl);
      }
    }
    state.pictureEdits.set(picId, {
      id: picId,
      fit,
      mode,
      indices: fitted.indices.slice(),
      palettes: mode === 'new-palette' && Array.isArray(fitted.palettes) ? fitted.palettes.map(p => (p ? p.slice() : null)) : null,
      preview: fitted.preview ? new Uint8ClampedArray(fitted.preview) : null,
      warnings: Array.isArray(fitted.warnings) ? fitted.warnings.map(plainFitWarning) : [],
      replacedShared: removedLabels,
      sourceImage: { width: sourceImage.width, height: sourceImage.height, data: new Uint8ClampedArray(sourceImage.data) },
      sourceSize,
      optionError: ''
    });
    updatePictureCard(picId);
    for (const sid of sharedIds) updatePictureCard(sid);
    updateDancerBadgesAndIcons();
    renderSendBar();
    touchSavedWork();
    return true;
  }

  async function replacePicture(picId, file, opts) {
    const seq = state.openSeq;
    const pic = state.picById.get(picId);
    if (!state.map || !pic) return false;
    const ref = state.cardRefs.get(picId);
    let decoded;
    try {
      decoded = await decodeImageFile(file);
    } catch (err) {
      if (seq !== state.openSeq) return false;
      if (ref && ref.status) setStatusLines(ref.status, 'error', [err && err.message ? err.message : 'Choose a PNG, JPG, or WebP picture.']);
      return false;
    }
    if (seq !== state.openSeq) return false;
    const orig = await readPictureCached(picId, seq);
    if (seq !== state.openSeq || !orig) return false;

    const prev = state.pictureEdits.get(picId);
    const fit = (opts && opts.fit) || (prev && prev.fit) || (ref && ref.fitSelect ? ref.fitSelect.value : 'contain') || 'contain';
    let mode = (opts && opts.mode) || (prev && prev.mode) || (ref && ref.colourSelect ? ref.colourSelect.value : 'keep-palette') || 'keep-palette';
    if (mode === 'new-palette' && !canUsePictureColours(state.map, pic)) mode = 'keep-palette';
    return runFitAndStore(picId, decoded, decoded.fileSize, fit, mode, orig);
  }

  async function setPictureOption(picId, nextOpts) {
    const seq = state.openSeq;
    const pic = state.picById.get(picId);
    const edit = state.pictureEdits.get(picId);
    if (!state.map || !pic || !edit) return false;
    if (!edit.sourceImage) {
      edit.optionError = 'Choose the image again to change these options.';
      updatePictureCard(picId);
      return false;
    }
    const orig = await readPictureCached(picId, seq);
    if (seq !== state.openSeq || !orig) return false;
    return runFitAndStore(picId, edit.sourceImage, edit.sourceSize, (nextOpts && nextOpts.fit) || edit.fit, (nextOpts && nextOpts.mode) || edit.mode, orig);
  }

  function undoPicture(picId) {
    if (!state.pictureEdits.has(picId)) {
      const sharedEdit = findSharedEditFor(picId);
      if (sharedEdit) return undoPicture(sharedEdit.id);
      return;
    }
    const sharedIds = alsoChangesIds(state.map, picId);
    state.pictureEdits.delete(picId);
    updatePictureCard(picId);
    for (const sid of sharedIds) updatePictureCard(sid);
    updateDancerBadgesAndIcons();
    renderSendBar();
    touchSavedWork();
  }

  function savePictureAsPng(picId) {
    const pic = state.picById.get(picId);
    if (!pic || !root.document) return;
    const edit = state.pictureEdits.get(picId);
    const orig = state.pictureCache.get(picId);
    const rgba = (edit && edit.preview) || (orig && orig.rgba);
    if (!rgba) return;
    const canvas = el('canvas');
    drawRgbaToCanvas(canvas, rgba, pic.width, pic.height, 1);
    const trigger = href => {
      const a = el('a', { href, download: picId + '.png' });
      if (root.document.body && typeof root.document.body.appendChild === 'function') {
        root.document.body.appendChild(a);
        if (typeof a.click === 'function') a.click();
        if (typeof a.remove === 'function') a.remove();
      } else if (typeof a.click === 'function') a.click();
    };
    if (typeof canvas.toBlob === 'function' && root.URL && typeof root.URL.createObjectURL === 'function') {
      canvas.toBlob(blob => {
        if (!blob) return;
        const url = root.URL.createObjectURL(blob);
        trigger(url);
        if (typeof root.setTimeout === 'function' && typeof root.URL.revokeObjectURL === 'function') {
          root.setTimeout(() => root.URL.revokeObjectURL(url), 1000);
        }
      }, 'image/png');
    } else if (typeof canvas.toDataURL === 'function') {
      trigger(canvas.toDataURL('image/png'));
    }
  }

  function updatePictureCard(picId) {
    const ref = state.cardRefs.get(picId);
    const pic = state.picById.get(picId);
    if (!ref || !pic) return;
    const orig = state.pictureCache.get(picId);
    const edit = state.pictureEdits.get(picId);
    const zoom = wholeZoom(pic.width, pic.height, 220, 180);
    // Fit and Colours only act on a replacement picture.
    if (ref.options) ref.options.hidden = !edit;

    if (edit) {
      if (ref.origCol) ref.origCol.hidden = false;
      if (orig && orig.rgba) drawRgbaToCanvas(ref.origCanvas, orig.rgba, pic.width, pic.height, zoom);
      if (ref.mainLabel) ref.mainLabel.textContent = 'New';
      drawRgbaToCanvas(ref.mainCanvas, edit.preview || (orig && orig.rgba), pic.width, pic.height, zoom);
      if (ref.undoBtn) ref.undoBtn.hidden = false;
      if (ref.fitSelect) ref.fitSelect.value = edit.fit;
      if (ref.colourSelect) {
        const hasNew = Array.from(ref.colourSelect.children || []).some(o => o.value === 'new-palette');
        ref.colourSelect.value = edit.mode === 'new-palette' && hasNew ? 'new-palette' : 'keep-palette';
      }
      if (edit.optionError) {
        setStatusLines(ref.status, 'error', [edit.optionError]);
      } else {
        const notes = [];
        if (Array.isArray(edit.replacedShared) && edit.replacedShared.length) {
          notes.push('Replaced the earlier change to ' + edit.replacedShared.join(', ') + '.');
        }
        if (edit.warnings && edit.warnings.length) notes.push(...edit.warnings);
        setStatusLines(ref.status, notes.length ? 'warn' : '', notes);
      }
    } else {
      const sharedEdit = findSharedEditFor(picId);
      if (sharedEdit) {
        const srcPic = state.picById.get(sharedEdit.id);
        const srcLabel = (srcPic && srcPic.label) || sharedEdit.id;
        const sameSize = !!(srcPic && srcPic.width === pic.width && srcPic.height === pic.height && sharedEdit.indices);
        // A picture that brings its own colours replaces the colours here too.
        const newPal = sharedEdit.palettes && srcPic ? sharedEdit.palettes[primaryPaletteIndex(srcPic)] : null;
        const ownPal = newPal || (orig && Array.isArray(orig.palettes) ? orig.palettes[primaryPaletteIndex(pic)] : null);
        if (sameSize && ownPal) {
          const sharedRgba = decodeIndexedWithPalette(sharedEdit.indices, ownPal, pic.width, pic.height);
          if (ref.origCol) ref.origCol.hidden = false;
          if (orig && orig.rgba) drawRgbaToCanvas(ref.origCanvas, orig.rgba, pic.width, pic.height, zoom);
          if (ref.mainLabel) ref.mainLabel.textContent = 'New';
          drawRgbaToCanvas(ref.mainCanvas, sharedRgba, pic.width, pic.height, zoom);
        } else {
          if (ref.origCol) ref.origCol.hidden = true;
          if (ref.mainLabel) ref.mainLabel.textContent = 'In the game';
          if (orig && orig.rgba) drawRgbaToCanvas(ref.mainCanvas, orig.rgba, pic.width, pic.height, zoom);
        }
        if (ref.undoBtn) ref.undoBtn.hidden = false;
        setStatusLines(ref.status, 'warn', ['Changed together with ' + srcLabel + '.']);
      } else {
        if (ref.origCol) ref.origCol.hidden = true;
        if (ref.mainLabel) ref.mainLabel.textContent = 'In the game';
        if (orig && orig.rgba) drawRgbaToCanvas(ref.mainCanvas, orig.rgba, pic.width, pic.height, zoom);
        if (ref.undoBtn) ref.undoBtn.hidden = true;
        setStatusLines(ref.status, '', []);
      }
    }
  }

  function buildPictureCard(pic) {
    const safeId = pic.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const sharedLabels = alsoChangesLabels(state.map, pic.id);
    const origCanvas = el('canvas', { className: 'pic-canvas', 'aria-label': 'Original ' + (pic.label || pic.id) });
    const origCol = el('div', { className: 'pic-preview-col', hidden: true },
      el('span', { className: 'pic-preview-label', textContent: 'Original' }),
      el('div', { className: 'pic-stage' }, origCanvas)
    );
    const mainLabel = el('span', { className: 'pic-preview-label', textContent: 'In the game' });
    const mainCanvas = el('canvas', { className: 'pic-canvas', 'aria-label': pic.label || pic.id });
    const mainCol = el('div', { className: 'pic-preview-col' }, mainLabel, el('div', { className: 'pic-stage' }, mainCanvas));

    const fileInput = el('input', { id: 'picFile_' + safeId, type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Replace ' + (pic.label || pic.id) });
    const replaceLabel = el('label', { className: 'file-button', for: 'picFile_' + safeId }, 'Replace', fileInput);
    const saveBtn = el('button', { type: 'button', textContent: 'Save as PNG', 'aria-label': 'Save ' + (pic.label || pic.id) + ' as PNG' });
    const undoBtn = el('button', { type: 'button', textContent: 'Undo', hidden: true, 'aria-label': 'Undo changes to ' + (pic.label || pic.id) });

    const fitSelect = el('select', { id: 'picFit_' + safeId }, ...FIT_OPTIONS.map(o => el('option', { value: o.value, textContent: o.label })));
    fitSelect.value = 'contain';

    const allowNewColours = canUsePictureColours(state.map, pic);
    const colourSelect = el('select', { id: 'picColours_' + safeId },
      ...COLOUR_OPTIONS.filter(o => o.value !== 'new-palette' || allowNewColours).map(o => el('option', { value: o.value, textContent: o.label }))
    );
    colourSelect.value = allowNewColours ? 'new-palette' : 'keep-palette';
    const colourWrap = el('div', { className: 'pic-option' },
      el('label', { for: 'picColours_' + safeId, textContent: 'Colours' }),
      colourSelect,
      allowNewColours ? null : el('p', { className: 'pic-option-note', textContent: sharedColourReason(state.map, pic) })
    );

    const options = el('div', { className: 'pic-options', hidden: true },
      el('div', { className: 'pic-option' }, el('label', { for: 'picFit_' + safeId, textContent: 'Fit' }), fitSelect),
      colourWrap
    );
    const status = el('div', { className: 'import-check pic-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const card = el('article', { className: 'pic-card', dataset: { pictureId: pic.id } },
      el('div', { className: 'pic-card-head' },
        el('h4', { className: 'pic-card-title', textContent: pic.label || pic.id }),
        el('span', { className: 'pic-card-size', textContent: pic.width + ' × ' + pic.height })
      ),
      sharedLabels.length > 0 ? el('p', { className: 'pic-shared', textContent: 'Also changes: ' + sharedLabels.join(', ') }) : null,
      el('div', { className: 'pic-previews' }, origCol, mainCol),
      el('div', { className: 'pic-actions' }, replaceLabel, saveBtn, undoBtn),
      options,
      status
    );

    fileInput.addEventListener('change', () => {
      const files = fileInput.files ? Array.from(fileInput.files) : [];
      if (files.length > 0) replacePicture(pic.id, files[0], { fit: fitSelect.value, mode: colourSelect.value });
      fileInput.value = '';
    });
    saveBtn.addEventListener('click', () => savePictureAsPng(pic.id));
    undoBtn.addEventListener('click', () => undoPicture(pic.id));
    fitSelect.addEventListener('change', () => { if (state.pictureEdits.has(pic.id)) setPictureOption(pic.id, { fit: fitSelect.value }); });
    colourSelect.addEventListener('change', () => { if (state.pictureEdits.has(pic.id)) setPictureOption(pic.id, { mode: colourSelect.value }); });
    card.addEventListener('dragover', ev => { if (ev && ev.preventDefault) ev.preventDefault(); if (card.classList) card.classList.add('is-dragover'); });
    card.addEventListener('dragleave', () => { if (card.classList) card.classList.remove('is-dragover'); });
    card.addEventListener('drop', ev => {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (card.classList) card.classList.remove('is-dragover');
      const files = ev && ev.dataTransfer && ev.dataTransfer.files ? Array.from(ev.dataTransfer.files) : [];
      if (files.length > 0) replacePicture(pic.id, files[0], { fit: fitSelect.value, mode: colourSelect.value });
    });

    state.cardRefs.set(pic.id, { card, origCol, origCanvas, mainLabel, mainCanvas, fileInput, saveBtn, undoBtn, fitSelect, colourSelect, options, status });
    updatePictureCard(pic.id);
    return card;
  }

  function renderDancerList() {
    const listEl = $('dancerList');
    if (!listEl || !root.document) return;
    clearEl(listEl);
    state.dancerIconRefs.clear();
    for (const group of state.dancers) {
      const iconCanvas = el('canvas', { className: 'dancer-icon-canvas', width: 24, height: 24, 'aria-hidden': 'true' });
      const badge = el('span', { className: 'dancer-badge', hidden: true });
      const btn = el('button', {
        type: 'button',
        className: 'dancer-btn',
        'aria-pressed': state.selectedDancer === group.dancer ? 'true' : 'false',
        dataset: { dancer: String(group.dancer) }
      },
        el('span', { className: 'dancer-icon-wrap' }, iconCanvas),
        el('span', { className: 'dancer-name', textContent: group.displayName }),
        badge
      );
      btn.addEventListener('click', () => selectDancer(group.dancer).then(showDetailTop));
      listEl.appendChild(btn);
      state.dancerIconRefs.set(group.dancer, { btn, canvas: iconCanvas, badge });
    }
    updateDancerBadgesAndIcons();
  }

  // After choosing from the fixed list further down the page, start at the dancer's first picture.
  function showDetailTop() {
    const box = $('dancerStatus');
    if (box && box.getBoundingClientRect && box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: 'start' });
  }

  async function loadDancerIcons(seq) {
    for (const group of state.dancers) {
      if (seq !== state.openSeq) return;
      if (!group.iconPic) continue;
      await yieldTurn();
      if (seq !== state.openSeq) return;
      try {
        const data = await readPictureCached(group.iconPic.id, seq);
        if (seq !== state.openSeq || !data) return;
        const ref = state.dancerIconRefs.get(group.dancer);
        if (ref && ref.canvas) {
          const edit = state.pictureEdits.get(group.iconPic.id);
          drawIconCanvas(ref.canvas, (edit && edit.preview) || data.rgba, data.width, data.height);
        }
      } catch (_) {}
    }
  }

  async function selectDancer(dancerId) {
    if (!state.map) return;
    const group = state.dancers.find(d => d.dancer === dancerId);
    if (!group) return;
    const seq = state.openSeq;
    const dSeq = ++state.dancerSeq;
    state.selectedDancer = dancerId;
    for (const [id, ref] of state.dancerIconRefs.entries()) {
      if (ref && ref.btn) ref.btn.setAttribute('aria-pressed', id === dancerId ? 'true' : 'false');
    }

    const groupsEl = $('dancerGroups');
    clearEl(groupsEl);
    state.cardRefs.clear();
    setStatusBox('dancerStatus', '', 'Loading pictures for ' + group.displayName + '…');

    const grouped = [];
    for (const def of PICTURE_GROUPS) {
      const pics = group.pictures.filter(p => p.kind === def.kind).map(p => state.picById.get(p.id) || p);
      if (pics.length > 0) grouped.push({ kind: def.kind, heading: def.heading, pictures: pics });
    }

    try {
      for (const g of grouped) {
        for (const pic of g.pictures) {
          await readPictureCached(pic.id, seq);
          if (seq !== state.openSeq || dSeq !== state.dancerSeq) return;
        }
      }
    } catch (err) {
      if (seq !== state.openSeq || dSeq !== state.dancerSeq) return;
      setStatusBox('dancerStatus', 'error', sanitizePlainText(err && err.message ? err.message : String(err)));
      return;
    }

    if (seq !== state.openSeq || dSeq !== state.dancerSeq || !groupsEl) return;
    for (const g of grouped) {
      groupsEl.appendChild(
        el('section', { className: 'pic-group', dataset: { kind: g.kind, count: String(g.pictures.length) } },
          el('h3', { className: 'pic-group-heading', textContent: g.heading }),
          el('div', { className: 'pic-group-cards' }, ...g.pictures.map(buildPictureCard))
        )
      );
    }
    const total = grouped.reduce((s, g) => s + g.pictures.length, 0);
    setStatusBox('dancerStatus', 'ok', group.displayName + ': ' + total + (total === 1 ? ' picture.' : ' pictures.') + ' Choose Replace, or drop a PNG, JPG, or WebP picture onto a card.');
  }

  function getGlyphDrawer() {
    if (!state.glyphDrawer && root.CeIdentitySource && typeof root.CeIdentitySource.makeGlyphDrawer === 'function') {
      try { state.glyphDrawer = root.CeIdentitySource.makeGlyphDrawer(); } catch (_) { state.glyphDrawer = null; }
    }
    return state.glyphDrawer;
  }

  function findTitleByTrack(track) {
    return Array.isArray(state.titles) ? state.titles.find(t => t && t.track === track) || null : null;
  }

  function buildTitleGroups(titles) {
    state.titleGroups = [];
    state.titleGroupByTrack.clear();
    if (!Array.isArray(titles)) return;
    const raw = root.CeIdentity && typeof root.CeIdentity.titleGroups === 'function'
      ? root.CeIdentity.titleGroups(titles)
      : titles.filter(t => t && Number.isInteger(t.track)).map(t => [t.track]);
    for (const grp of raw) {
      if (!Array.isArray(grp) || !grp.length) continue;
      const tracks = grp.slice();
      state.titleGroups.push(tracks);
      for (const tr of tracks) state.titleGroupByTrack.set(tr, tracks);
    }
  }

  function titleGroupFor(track) {
    const grp = state.titleGroupByTrack.get(track);
    return grp && grp.length ? grp : [track];
  }

  function primaryTrackFor(track) {
    return titleGroupFor(track)[0];
  }

  function sharedTitleNoteText(tracks) {
    if (!Array.isArray(tracks) || tracks.length < 2) return '';
    return tracks.length === 2
      ? 'Two recordings of this song share this title. A change applies to both.'
      : 'All recordings of this song share this title. A change applies to all.';
  }

  function normalizeTitleEditsForGroups() {
    if (!state.titleEdits.size || !state.titleGroupByTrack.size) return;
    const next = new Map();
    for (const edit of state.titleEdits.values()) {
      const primary = primaryTrackFor(edit.track);
      const title = findTitleByTrack(primary);
      next.delete(primary);
      next.set(primary, {
        ...edit,
        track: primary,
        origName: (title && title.name) || edit.origName || null
      });
    }
    state.titleEdits.clear();
    for (const [k, v] of next.entries()) state.titleEdits.set(k, v);
  }

  function titleRowHeight() {
    return state.map && state.map.titles && Number.isInteger(state.map.titles.row_height) ? state.map.titles.row_height : 16;
  }

  function otherTitleEdits(excludeTrack) {
    const excludeKey = primaryTrackFor(excludeTrack);
    const out = [];
    for (const edit of state.titleEdits.values()) {
      const key = primaryTrackFor(edit.track);
      if (key === excludeKey) continue;
      for (const tr of titleGroupFor(key)) out.push({ ...edit, track: tr });
    }
    return out;
  }

  function titleRoomFor(track) {
    if (!state.map || !state.map.titles || !Array.isArray(state.titles)) return null;
    const group = titleGroupFor(track);
    const primary = group[0];
    if (root.CeIdentity && typeof root.CeIdentity.titleRoom === 'function') {
      const together = group.length > 1 ? group.slice(1) : undefined;
      return root.CeIdentity.titleRoom(state.map, state.titles, otherTitleEdits(primary), primary, together);
    }
    const title = findTitleByTrack(primary);
    if (title && Number.isInteger(title.maxWidth) && title.maxWidth > 0) return title.maxWidth;
    return (root.CeIdentity && root.CeIdentity.TITLE_MAX_WIDTH) || 252;
  }

  function roomLettersText(room) {
    const n = root.CeIdentitySource && typeof root.CeIdentitySource.estimateTitleLetters === 'function'
      ? root.CeIdentitySource.estimateTitleLetters(room)
      : (room > 0 ? Math.max(1, Math.floor(room / 8)) : 0);
    return 'Room for about ' + n + ' letters';
  }

  function updateSongRow(track, precomputedRoom) {
    const primary = primaryTrackFor(track);
    const ref = state.titleRowRefs.get(primary);
    const title = findTitleByTrack(primary);
    if (!ref || !title) return;
    const edit = state.titleEdits.get(primary);
    const rowH = titleRowHeight();
    const room = precomputedRoom !== undefined ? precomputedRoom : titleRoomFor(primary);
    if (ref.roomEl) ref.roomEl.textContent = room !== null ? roomLettersText(room) : '';
    if (edit) {
      if (ref.input && ref.input.value !== edit.inputText) ref.input.value = edit.inputText;
      if (ref.previewCol) ref.previewCol.hidden = false;
      drawRgbaToCanvas(ref.previewCanvas, decodeTitleIndicesToRgba(edit.indices, edit.width, rowH), edit.width, rowH, wholeZoom(edit.width, rowH, 240, 48));
      if (ref.undoBtn) ref.undoBtn.hidden = false;
      if (edit.fitError) setStatusLines(ref.status, 'error', [edit.fitError]);
      else setStatusLines(ref.status, edit.warnings && edit.warnings.length ? 'warn' : '', (edit.warnings || []).map(sanitizePlainText));
    } else {
      if (ref.previewCol) ref.previewCol.hidden = true;
      if (ref.undoBtn) ref.undoBtn.hidden = !ref.hasError;
      if (!ref.hasError) setStatusLines(ref.status, '', []);
    }
  }

  function refreshTitleRoomsAndFits() {
    if (!Array.isArray(state.titles)) return;
    for (const group of state.titleGroups) {
      const primary = group[0];
      if (!Number.isInteger(primary)) continue;
      const room = titleRoomFor(primary);
      const edit = state.titleEdits.get(primary);
      if (edit) {
        edit.fitError = room !== null && edit.width > room
          ? 'No longer fits with the other title changes. Shorten or undo it.'
          : '';
      }
      updateSongRow(primary, room);
    }
  }

  function flushPendingTitlePreviews() {
    if (!state.titleTimers.size) return;
    const pending = Array.from(state.titleTimers.entries());
    for (const [track, t] of pending) {
      if (typeof root.clearTimeout === 'function') root.clearTimeout(t);
      else clearTimeout(t);
      state.titleTimers.delete(track);
      const ref = state.titleRowRefs.get(track);
      if (ref && ref.input) setSongTitle(track, ref.input.value);
    }
  }

  function setSongTitle(track, text) {
    if (!state.map || !state.titles) return false;
    if (!findTitleByTrack(track)) return false;
    const primary = primaryTrackFor(track);
    const title = findTitleByTrack(primary);
    if (!title) return false;
    if (state.titleTimers.has(primary)) {
      const t = state.titleTimers.get(primary);
      if (typeof root.clearTimeout === 'function') root.clearTimeout(t);
      else clearTimeout(t);
      state.titleTimers.delete(primary);
    }
    const ref = state.titleRowRefs.get(primary);
    const raw = typeof text === 'string' ? text : '';
    const trimmed = raw.trim();
    const origName = title.name || ('Song ' + (primary + 1));

    if (!trimmed || (title.name && trimmed === title.name)) {
      state.titleEdits.delete(primary);
      if (ref) { ref.hasError = false; if (ref.input) ref.input.value = title.name || ''; }
      refreshTitleRoomsAndFits();
      renderSendBar();
      touchSavedWork();
      return true;
    }

    const opts = { map: state.map, titles: state.titles };
    const drawer = getGlyphDrawer();
    if (drawer) opts.drawGlyph = drawer;
    const room = titleRoomFor(primary);
    if (room !== null) opts.room = room;
    else if (Number.isInteger(title.maxWidth) && title.maxWidth > 0) opts.maxWidth = title.maxWidth;

    try {
      const res = root.CeIdentitySource.letterTitle(raw, opts);
      state.titleEdits.set(primary, {
        track: primary,
        inputText: raw,
        text: res.text,
        width: res.width,
        indices: res.indices.slice(),
        warnings: Array.isArray(res.warnings) ? res.warnings.slice() : [],
        origName,
        fitError: ''
      });
      if (ref) ref.hasError = false;
      refreshTitleRoomsAndFits();
      renderSendBar();
      touchSavedWork();
      return true;
    } catch (err) {
      state.titleEdits.delete(primary);
      const msg = sanitizePlainText(err && err.message ? err.message : String(err));
      if (ref) {
        ref.hasError = true;
        if (ref.previewCol) ref.previewCol.hidden = true;
        if (ref.undoBtn) ref.undoBtn.hidden = false;
        setStatusLines(ref.status, 'error', [msg]);
      }
      refreshTitleRoomsAndFits();
      renderSendBar();
      touchSavedWork();
      return false;
    }
  }

  function undoSongTitle(track) {
    const primary = primaryTrackFor(track);
    if (state.titleTimers.has(primary)) {
      const t = state.titleTimers.get(primary);
      if (typeof root.clearTimeout === 'function') root.clearTimeout(t);
      else clearTimeout(t);
      state.titleTimers.delete(primary);
    }
    state.titleEdits.delete(primary);
    const title = findTitleByTrack(primary);
    const ref = state.titleRowRefs.get(primary);
    if (ref) { ref.hasError = false; if (ref.input) ref.input.value = (title && title.name) || ''; }
    refreshTitleRoomsAndFits();
    renderSendBar();
    touchSavedWork();
  }

  function renderSongsList() {
    const listEl = $('songsList');
    if (!listEl || !root.document || !Array.isArray(state.titles)) return;
    clearEl(listEl);
    state.titleRowRefs.clear();
    const rowH = titleRowHeight();
    const hidden = state.map && state.map.titles && Array.isArray(state.map.titles.hidden) ? state.map.titles.hidden : [];

    for (const group of state.titleGroups) {
      const track = group[0];
      if (hidden.includes(track)) continue;
      const title = findTitleByTrack(track);
      if (!title) continue;
      const displayName = title.name || ('Song ' + (track + 1));
      const origCanvas = el('canvas', { className: 'pic-canvas', 'aria-label': 'Current lettering for ' + displayName });
      if (title.width > 0 && title.rgba) drawRgbaToCanvas(origCanvas, title.rgba, title.width, rowH, wholeZoom(title.width, rowH, 240, 48));
      const previewCanvas = el('canvas', { className: 'pic-canvas', 'aria-label': 'New lettering preview for ' + displayName });
      const previewCol = el('div', { className: 'pic-preview-col', hidden: true },
        el('span', { className: 'pic-preview-label', textContent: 'New lettering' }),
        el('div', { className: 'song-stage' }, previewCanvas)
      );
      const existingEdit = state.titleEdits.get(track);
      const input = el('input', { id: 'songTitle_' + track, type: 'text', value: existingEdit ? existingEdit.inputText : (title.name || '') });
      const undoBtn = el('button', { type: 'button', textContent: 'Undo', hidden: !existingEdit, 'aria-label': 'Undo title change for ' + displayName });
      const roomEl = el('span', { className: 'song-row-room' });
      const status = el('div', { className: 'import-check song-status', role: 'status', 'aria-live': 'polite', hidden: true });
      const sharedNote = sharedTitleNoteText(group);

      const card = el('article', { className: 'song-row', dataset: { track: String(track), tracks: group.join(',') } },
        el('div', { className: 'song-row-head' }, el('h3', { className: 'song-row-name', textContent: displayName }), roomEl),
        sharedNote ? el('p', { className: 'pic-shared', textContent: sharedNote }) : null,
        el('div', { className: 'song-previews' },
          el('div', { className: 'pic-preview-col' },
            el('span', { className: 'pic-preview-label', textContent: 'Current lettering' }),
            el('div', { className: 'song-stage' }, origCanvas)
          ),
          previewCol
        ),
        el('div', { className: 'song-controls' },
          el('div', { className: 'song-input-wrap' }, el('label', { for: 'songTitle_' + track, textContent: 'New title for ' + displayName }), input),
          undoBtn
        ),
        status
      );

      input.addEventListener('input', () => {
        const seq = state.openSeq;
        if (state.titleTimers.has(track)) {
          const prev = state.titleTimers.get(track);
          if (typeof root.clearTimeout === 'function') root.clearTimeout(prev);
          else clearTimeout(prev);
        }
        const setT = typeof root.setTimeout === 'function' ? root.setTimeout : setTimeout;
        state.titleTimers.set(track, setT(() => {
          state.titleTimers.delete(track);
          if (seq === state.openSeq) setSongTitle(track, input.value);
        }, TITLE_DEBOUNCE_MS));
        renderSendBar();
      });
      undoBtn.addEventListener('click', () => undoSongTitle(track));

      state.titleRowRefs.set(track, { card, origCanvas, previewCol, previewCanvas, input, undoBtn, roomEl, status, hasError: false });
      listEl.appendChild(card);
    }
    refreshTitleRoomsAndFits();
    renderSendBar();
  }

  async function loadTitles(seq) {
    if (!state.map || !state.source) return;
    state.titlesLoading = true;
    setStatusBox('songsStatus', '', 'Loading song titles…');
    try {
      const titles = await root.CeIdentity.readTitles(state.map, state.source);
      if (seq !== state.openSeq) return;
      state.titles = Array.isArray(titles) ? titles : [];
      buildTitleGroups(state.titles);
      normalizeTitleEditsForGroups();
      state.titlePalette = inferTitlePalette(state.titles);
      setStatusBox('songsStatus', '', '');
      renderSongsList();
    } catch (err) {
      if (seq !== state.openSeq) return;
      setStatusBox('songsStatus', 'error', sanitizePlainText(err && err.message ? err.message : String(err)));
    } finally {
      if (seq === state.openSeq) state.titlesLoading = false;
    }
  }

  function selectTab(tab) {
    const next = tab === 'songs' && hasSongTitles() ? 'songs' : (tab === 'variants' && state.hasVariantSlots ? 'variants' : 'dancers');
    state.selectedTab = next;
    const tabD = $('tabDancers'), tabS = $('tabSongs'), tabV = $('tabVariants');
    const pD = $('panelDancers'), pS = $('panelSongs'), pV = $('panelVariants');
    if (tabD) { tabD.setAttribute('aria-selected', next === 'dancers' ? 'true' : 'false'); tabD.tabIndex = next === 'dancers' ? 0 : -1; }
    if (tabS) { tabS.setAttribute('aria-selected', next === 'songs' ? 'true' : 'false'); tabS.tabIndex = next === 'songs' ? 0 : -1; }
    if (tabV) { tabV.setAttribute('aria-selected', next === 'variants' ? 'true' : 'false'); tabV.tabIndex = next === 'variants' ? 0 : -1; }
    if (pD) pD.hidden = next !== 'dancers';
    if (pS) pS.hidden = next !== 'songs';
    if (pV) pV.hidden = next !== 'variants';
    if (next === 'songs' && state.map && !state.titles && !state.titlesLoading) loadTitles(state.openSeq);
  }

  // An original disc shows no song title in a match, so its list has none.
  function hasSongTitles() { return !state.map || Boolean(state.map.titles); }

  function buildQueueLabel(pictures, titles, variants) {
    const parts = [];
    if (pictures.length > 0) parts.push(pictures.length === 1 ? '1 picture' : pictures.length + ' pictures');
    const titleCount = new Set(titles.map(t => t.titleGroup || t.track)).size;
    if (titleCount > 0) parts.push(titleCount === 1 ? '1 song title' : titleCount + ' song titles');
    if (Array.isArray(variants) && variants.length > 0) {
      parts.push(variants.length === 1 ? '1 new costume' : variants.length + ' new costumes');
    }
    return parts.length ? parts.join(', ') : 'Names & Portraits';
  }

  async function onSendToBuilder() {
    if (!state.map || state.sending) return;
    flushPendingTitlePreviews();
    if (state.titleEdits.size > 0 && !state.titles && !state.titlesLoading) {
      await loadTitles(state.openSeq);
    }
    if (state.titles && state.titleEdits.size > 0) refreshTitleRoomsAndFits();
    const errSongs = getTitleErrorSongs();
    if (errSongs.length > 0) {
      setStatusBox('sendStatus', 'error', 'Fix or undo the song title for ' + errSongs.join(', ') + ' before sending.');
      renderSendBar();
      return;
    }
    if (!hasChanges()) {
      renderSendBar();
      return;
    }
    if (!root.BuildQueue || typeof root.BuildQueue.add !== 'function') {
      setStatusBox('sendStatus', 'error', 'The ROM Builder queue is not available in this browser.');
      return;
    }
    const seq = state.openSeq;
    state.sending = true;
    renderSendBar();
    try {
      const pictures = Array.from(state.pictureEdits.values()).map(edit => {
        const pic = state.picById.get(edit.id);
        return {
          id: edit.id,
          indices: edit.indices.slice(),
          palettes: edit.palettes ? edit.palettes.map(p => (p ? p.slice() : null)) : null,
          label: pic && pic.label ? pic.label : edit.id,
          alsoChanges: alsoChangesLabels(state.map, edit.id),
          sharedWith: alsoChangesIds(state.map, edit.id)
        };
      });
      const titles = [];
      for (const edit of state.titleEdits.values()) {
        const primary = primaryTrackFor(edit.track);
        const group = titleGroupFor(primary);
        const titleGroup = group.length > 1 ? group.join(',') : null;
        for (const tr of group) {
          const t = findTitleByTrack(tr) || findTitleByTrack(primary);
          const entry = {
            track: tr,
            width: edit.width,
            indices: edit.indices.slice(),
            text: edit.text,
            name: (t && t.name) || edit.origName || ('Song ' + (tr + 1))
          };
          if (titleGroup) entry.titleGroup = titleGroup;
          titles.push(entry);
        }
      }
      const variants = state.variantPanel ? state.variantPanel.getQueueVariants() : [];
      const data = { archiveSha: state.map.archive_sha256, pictures, titles };
      if (variants.length > 0) data.variants = variants;
      const item = {
        tool: 'Names & Portraits',
        kind: 'identity',
        label: buildQueueLabel(pictures, titles, variants),
        data
      };
      await root.BuildQueue.add(item);
      if (seq !== state.openSeq) return;
      const box = $('sendStatus');
      if (box && root.document) {
        clearEl(box);
        if (box.dataset) box.dataset.kind = 'ok';
        box.appendChild(el('p', null, 'Sent ' + item.label + ' to the ROM Builder. ', el('a', { href: 'BAG2_Mod_Builder.html', textContent: 'Open the ROM Builder' })));
        box.hidden = false;
      }
    } catch (err) {
      if (seq !== state.openSeq) return;
      setStatusBox('sendStatus', 'error', sanitizePlainText(err && err.message ? err.message : String(err)));
    } finally {
      state.sending = false;
      if (seq === state.openSeq) renderSendBar();
    }
  }

  function clearWorkspace() {
    state.dancerSeq++;
    clearAllTitleTimers();
    if (state.savedBar) state.savedBar.close();
    if (state.variantPanel) { state.variantPanel.destroy(); state.variantPanel = null; }
    Object.assign(state, {
      sharedId: null, fileName: '', map: null, source: null, dancers: [],
      selectedDancer: null, titles: null, titleGroups: [], titlePalette: null, titlesLoading: false,
      hasVariantSlots: false, sending: false
    });
    state.picById.clear();
    state.pictureCache.clear();
    state.pictureEdits.clear();
    state.cardRefs.clear();
    state.dancerIconRefs.clear();
    state.titleGroupByTrack.clear();
    state.titleEdits.clear();
    state.titleRowRefs.clear();
    const ws = $('editorWorkspace');
    if (ws) ws.hidden = true;
    const tabV = $('tabVariants');
    if (tabV) tabV.hidden = true;
    const tabS = $('tabSongs');
    if (tabS) tabS.hidden = false;
    const pV = $('panelVariants');
    if (pV) pV.hidden = true;
    clearEl($('dancerList'));
    clearEl($('dancerGroups'));
    clearEl($('songsList'));
    clearEl($('variantsRoot'));
    setStatusBox('dancerStatus', '', 'Choose a dancer to see and change their pictures.');
    setStatusBox('songsStatus', '', '');
    setStatusBox('sendStatus', '', '');
    selectTab('dancers');
    renderSendBar();
  }

  async function saveSharedDisc({ name, bytes, exe, seq }) {
    if (!root.GameFile || typeof root.GameFile.save !== 'function') return;
    try {
      const id = await root.GameFile.save({ name: 'BUST2.BIN', from: name, bytes, exe: exe || null });
      if (seq === state.openSeq && id) state.sharedId = id;
    } catch (_) {}
  }

  async function openArchiveData({ name, bytes, exe, disc, seq, sharedId, shouldSave }) {
    let resolvedExe = exe || null;
    if ((!resolvedExe || !resolvedExe.bytes) && disc && root.DiscImage && typeof root.DiscImage.open === 'function') {
      const image = await root.DiscImage.open(disc);
      if (seq !== state.openSeq) return;
      const boot = Array.isArray(image.files) ? image.files.find(f => /^S[A-Z]{3}_\d{3}\.\d{2}$/i.test(f.path)) : null;
      if (boot) {
        const exeBytes = await image.readFile(boot.path);
        if (seq !== state.openSeq) return;
        resolvedExe = { name: boot.path, bytes: exeBytes };
      }
    }

    if (!(bytes instanceof Uint8Array) || !resolvedExe || !(resolvedExe.bytes instanceof Uint8Array)) {
      clearWorkspace();
      setStatusBox('discStatus', 'error', 'This page needs the whole game disc (.bin), not only BUST2.BIN. Choose the game disc (.bin) to continue.');
      return;
    }

    const loaded = await root.CeIdentitySource.loadMap({ archive: bytes, exe: resolvedExe.bytes });
    if (seq !== state.openSeq) return;
    const access = root.DiscAccess ? root.DiscAccess.use(root.DiscAccess.of({ archive: bytes, exe: resolvedExe })) : null;
    if (!loaded || !loaded.map || (access && !access.editable)) {
      clearWorkspace();
      setStatusBox('discStatus', 'error', (loaded && loaded.reason) || 'This game disc is not supported here.');
      return;
    }

    const archive = await root.LocalBust2.open(bytes);
    if (seq !== state.openSeq) return;

    const rowCache = new Map();
    const source = {
      exe: resolvedExe.bytes,
      bpe: root.BpeCodec,
      async readRow(r) {
        if (rowCache.has(r)) return rowCache.get(r);
        const data = await archive.read(r);
        rowCache.set(r, data);
        return data;
      }
    };

    const map = loaded.map;
    state.sharedId = sharedId || null;
    state.fileName = name;
    state.map = map;
    state.source = source;
    state.picById.clear();
    for (const p of map.pictures || []) if (p && p.id) state.picById.set(p.id, p);

    state.dancers = root.CeIdentity.list(map).map(group => ({
      dancer: group.dancer,
      displayName: dancerDisplayName(group),
      pictures: group.pictures,
      iconPic: group.pictures.find(p => p.kind === 'icon') || null
    }));

    let hasSlots = Boolean(root.CeVariantSlots && root.CeVariantEditor && root.CeVariantEditor.support(map));
    let usedOnDisc = [];
    if (hasSlots) {
      // Unreadable costume slots hide the costume tab only; names and pictures still work.
      try { usedOnDisc = await root.CeVariantEditor.readUsedSlots(map, source); } catch (_) { hasSlots = false; }
      if (seq !== state.openSeq) return;
    }
    if (hasSlots) {
      state.hasVariantSlots = true;
      const tabV = $('tabVariants');
      if (tabV) tabV.hidden = false;
      const vRoot = $('variantsRoot');
      if (vRoot && root.document) {
        state.variantPanel = root.CeVariantEditor.createPanel({
          document: root.document,
          container: vRoot,
          map,
          source,
          usedOnDisc,
          decodeImage: decodeImageFile,
          drawCanvas: drawRgbaToCanvas,
          wholeZoom,
          maxSavedBytes: MAX_SAVED_SOURCE_BYTES,
          isCurrent: () => seq === state.openSeq,
          onChange: () => { renderSendBar(); touchSavedWork(); }
        });
      }
    } else {
      state.hasVariantSlots = false;
      const tabV = $('tabVariants');
      if (tabV) tabV.hidden = true;
    }

    const ws = $('editorWorkspace');
    if (ws) ws.hidden = false;
    const tabS = $('tabSongs');
    if (tabS) tabS.hidden = !hasSongTitles();
    setStatusBox('discStatus', 'ok', 'Opened ' + name + '.' + (hasSongTitles() ? '' : ' The original game shows no song titles in a match, so there is no song tab.'));
    renderDancerList();
    renderSendBar();
    if (state.dancers.length > 0) selectDancer(state.dancers[0].dancer);

    const fileKey = 'identity:' + map.archive_sha256 + ':' + map.exe_sha256;
    const sharing = shouldSave ? saveSharedDisc({ name, bytes, exe: resolvedExe, seq }) : null;
    if (state.savedBar) {
      await state.savedBar.open({
        fileKey,
        name: state.fileName,
        snapshot: snapshotSavedWork,
        hasWork: hasChanges,
        apply: applySavedWork,
        onStartOver: undoAll
      });
    }
    if (hasSongTitles() && state.titleEdits.size > 0 && !state.titles && !state.titlesLoading && seq === state.openSeq) {
      await loadTitles(seq);
    }
    await sharing;
    if (seq !== state.openSeq) return;
    loadDancerIcons(seq);
  }

  async function openPickedFiles(files) {
    const seq = ++state.openSeq;
    clearWorkspace();
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) {
      setStatusBox('discStatus', '', 'Choose an unmodified Community Edition or original North American game disc (.bin) to change names and pictures.');
      return;
    }
    const label = list[0].name || 'game disc (.bin)';
    setStatusBox('discStatus', '', 'Reading ' + label + '…');
    try {
      if (!root.GameFile || typeof root.GameFile.readPicked !== 'function') throw new Error('Disc reader is not available.');
      const picked = await root.GameFile.readPicked(list, msg => { if (seq === state.openSeq) setStatusBox('discStatus', '', msg); });
      if (seq !== state.openSeq) return;
      await openArchiveData({
        name: (picked.archive && picked.archive.name) || label,
        bytes: picked.archive.bytes,
        exe: picked.exe || null,
        disc: picked.disc || null,
        seq,
        sharedId: null,
        shouldSave: true
      });
    } catch (err) {
      if (seq !== state.openSeq) return;
      clearWorkspace();
      setStatusBox('discStatus', 'error', sanitizePlainText(err && err.message ? err.message : String(err)));
    }
  }

  async function openFile(file) { return openPickedFiles(file ? [file] : []); }

  async function openSharedRecord(rec) {
    if (!rec || !rec.bytes) return;
    const seq = ++state.openSeq;
    clearWorkspace();
    const name = rec.from || rec.name || 'game disc (.bin)';
    setStatusBox('discStatus', '', 'Loading ' + name + '…');
    try {
      await openArchiveData({ name, bytes: rec.bytes, exe: rec.exe || null, disc: null, seq, sharedId: rec.id || null, shouldSave: false });
    } catch (err) {
      if (seq !== state.openSeq) return;
      clearWorkspace();
      setStatusBox('discStatus', 'error', sanitizePlainText(err && err.message ? err.message : String(err)));
    }
  }

  function destroy() {
    if (!state.wired) return;
    state.wired = false;
    state.openSeq++;
    state.dancerSeq++;
    clearAllTitleTimers();
    if (state.variantPanel) { state.variantPanel.destroy(); state.variantPanel = null; }
    removeAllListeners();
    if (typeof state.stopFollow === 'function') { try { state.stopFollow(); } catch (_) {} state.stopFollow = null; }
    if (state.gamesBar && typeof state.gamesBar.detach === 'function') { try { state.gamesBar.detach(); } catch (_) {} state.gamesBar = null; }
    if (state.savedBar && typeof state.savedBar.close === 'function') { try { state.savedBar.close(); } catch (_) {} state.savedBar = null; }
  }

  function init() {
    if (state.wired) return;
    state.wired = true;

    const fileEl = $('discFile');
    addListener(fileEl, 'change', () => openPickedFiles(fileEl && fileEl.files ? Array.from(fileEl.files) : []));

    const tabD = $('tabDancers'), tabS = $('tabSongs'), tabV = $('tabVariants');
    addListener(tabD, 'click', () => selectTab('dancers'));
    addListener(tabS, 'click', () => selectTab('songs'));
    addListener(tabV, 'click', () => selectTab('variants'));
    const onTabKey = ev => {
      if (!ev || !ev.key) return;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        const tabs = ['dancers'].concat(hasSongTitles() ? ['songs'] : [], state.hasVariantSlots ? ['variants'] : []);
        const cur = tabs.indexOf(state.selectedTab);
        const idx = ev.key === 'Home' ? 0 : (ev.key === 'End' ? tabs.length - 1 : ((cur < 0 ? 0 : cur) + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length);
        const next = tabs[idx];
        selectTab(next);
        const focusEl = next === 'dancers' ? tabD : (next === 'songs' ? tabS : tabV);
        if (focusEl && typeof focusEl.focus === 'function') focusEl.focus();
      }
    };
    addListener(tabD, 'keydown', onTabKey);
    addListener(tabS, 'keydown', onTabKey);
    addListener(tabV, 'keydown', onTabKey);

    addListener($('undoAllBtn'), 'click', undoAll);
    addListener($('sendToBuilderBtn'), 'click', onSendToBuilder);
    addListener(root, 'pagehide', ev => { if (!ev || !ev.persisted) destroy(); });

    if (root.SavedWorkBar && typeof root.SavedWorkBar.attach === 'function') {
      state.savedBar = root.SavedWorkBar.attach({ container: $('savedWorkBar'), page: 'names-pictures' });
    }

    clearWorkspace();

    if (root.GameFile && typeof root.GameFile.follow === 'function') {
      state.stopFollow = root.GameFile.follow({
        apply: rec => {
          if (!hasChanges()) return openSharedRecord(rec);
          setStatusBox('discStatus', 'warn', 'Another page opened a game disc. This page kept ' + state.fileName + ' because you have unsent changes here. To switch, choose the other disc here.');
        },
        current: () => state.sharedId
      });
    }

    if (root.GameFilesBar && typeof root.GameFilesBar.attach === 'function') {
      state.gamesBar = root.GameFilesBar.attach({
        input: fileEl,
        container: $('gameFilesBar'),
        load: files => openPickedFiles(files),
        accepts: ['bag2us', 'bag2ce'],
        onStatus: msg => setStatusBox('discStatus', 'warn', msg)
      });
    }

    const restoreSeq = state.openSeq;
    (async () => {
      if (root.GameFile && typeof root.GameFile.load === 'function') {
        try {
          const rec = await root.GameFile.load();
          if (state.openSeq !== restoreSeq) return;
          if (rec && rec.bytes) { await openSharedRecord(rec); return; }
        } catch (_) {}
        if (state.openSeq !== restoreSeq) return;
      }
      if (state.gamesBar) { try { await state.gamesBar.autoOpen(); } catch (_) {} }
    })();
  }

  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('DOMContentLoaded', init);
  }

  return {
    PICTURE_GROUPS,
    MAX_SAVED_SOURCE_BYTES,
    dancerDisplayName,
    init,
    destroy,
    openFile,
    openPickedFiles,
    openSharedRecord,
    selectTab,
    selectDancer,
    replacePicture,
    setPictureOption,
    undoPicture,
    setSongTitle,
    undoSongTitle,
    undoAll,
    onSendToBuilder,
    getVariantPanel: () => state.variantPanel,
    getState: () => ({
      fileName: state.fileName,
      selectedTab: state.selectedTab,
      selectedDancer: state.selectedDancer,
      dancers: state.dancers.map(d => ({ dancer: d.dancer, displayName: d.displayName })),
      pictureEditIds: Array.from(state.pictureEdits.keys()),
      titleEditTracks: Array.from(state.titleEdits.keys()),
      variantCount: variantCount(),
      hasVariantSlots: state.hasVariantSlots,
      totalChanges: totalChanges()
    })
  };
});
