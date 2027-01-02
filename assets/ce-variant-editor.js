/* Custom costume slot editor (logic + DOM panel) for BAG2_Names_Pictures.html. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.CeVariantEditor = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const FIT_OPTIONS = Object.freeze([
    { value: 'contain', label: 'Whole picture' },
    { value: 'cover', label: 'Fill' },
    { value: 'stretch', label: 'Stretch' }
  ]);

  const FILE_FIELDS = Object.freeze([
    { key: 'tex1', label: 'Player 1 texture' },
    { key: 'tex2', label: 'Player 2 texture' },
    { key: 'model1', label: 'Player 1 model' },
    { key: 'model2', label: 'Player 2 model' }
  ]);

  const FLAG_FIRST_GROOVE = 1;
  const FLAG1_MAX_NAME_HEIGHT = 28;
  const DEFAULT_MAX_SAVED_BYTES = 2 * 1024 * 1024;

  function plainWarning(w) {
    const msg = String(w || '');
    if (/no 0x0000 entry|transparent pixels mapped/i.test(msg)) {
      return "Clear areas in your picture may not stay see-through with the game's colours.";
    }
    if (/Colour match error is high|RGB555/i.test(msg)) {
      return "Some colours in your picture are not close to the game's colours and may look different.";
    }
    return msg
      .replace(/\bpalettes?\b/gi, 'colours')
      .replace(/\bCLUTs?\b/gi, 'colours')
      .replace(/\btexels?\b/gi, 'pixels')
      .replace(/\brows?\b/gi, 'lines')
      .replace(/\bmaps?\b/gi, 'lists');
  }

  function isPlainObject(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
  }

  function resolveSlots(opts) {
    let mod = (opts && opts.slots) || (root && root.CeVariantSlots) || null;
    if (!mod && typeof require === 'function') {
      try { mod = require('./ce-variant-slots.js'); } catch (_) {}
    }
    return mod;
  }

  function resolveIdentity(opts) {
    let mod = (opts && opts.identity) || (root && root.CeIdentity) || null;
    if (!mod && typeof require === 'function') {
      try { mod = require('./ce-identity.js'); } catch (_) {}
    }
    return mod;
  }

  function support(map, opts) {
    const Slots = resolveSlots(opts);
    if (!Slots || typeof Slots.support !== 'function') return null;
    const sup = Slots.support(map);
    if (!sup || sup.total <= 0) return null;
    return sup;
  }

  function allSlotNumbers(map) {
    if (!isPlainObject(map) || !isPlainObject(map.variants) || !Array.isArray(map.variants.custom_slots)) return [];
    const nums = [];
    for (let i = 0; i < map.variants.custom_slots.length; i++) {
      const s = map.variants.custom_slots[i];
      if (isPlainObject(s) && Number.isInteger(s.slot)) nums.push(s.slot);
    }
    nums.sort((a, b) => a - b);
    return nums;
  }

  async function readUsedSlots(map, source, opts) {
    if (!support(map, opts)) return [];
    const Slots = resolveSlots(opts);
    if (!source || typeof source.readRow !== 'function') {
      throw new Error('Could not read costume slots from the disc.');
    }
    const rowBytes = await source.readRow(map.variants.slot_data.row);
    const filled = Slots.readDataRow(map, rowBytes);
    const out = [];
    for (let i = 0; i < filled.length; i++) {
      if (Number.isInteger(filled[i].slot) && !out.includes(filled[i].slot)) out.push(filled[i].slot);
    }
    out.sort((a, b) => a - b);
    return out;
  }

  function freeSlots(map, usedOnDisc, entries, excludeSlot) {
    const all = allSlotNumbers(map);
    const used = new Set();
    if (usedOnDisc) {
      for (const s of usedOnDisc) if (Number.isInteger(s)) used.add(s);
    }
    if (Array.isArray(entries)) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e && Number.isInteger(e.slot) && e.slot !== excludeSlot) used.add(e.slot);
      }
    }
    return all.filter(s => !used.has(s));
  }

  function lowestFreeSlot(map, usedOnDisc, entries) {
    const list = freeSlots(map, usedOnDisc, entries);
    return list.length > 0 ? list[0] : null;
  }

  function isHiddenFamily(fam) {
    if (!isPlainObject(fam)) return true;
    if (fam.shown === false) return true;
    if (fam.slug === 'random' || /^random$/i.test(String(fam.name || '').trim())) return true;
    return false;
  }

  function isEligibleBase(variant, slotFlag) {
    if (!isPlainObject(variant)) return false;
    if (variant.slot !== undefined && variant.slot !== null) return false;
    if (Number.isInteger(variant.flags) && Number.isInteger(slotFlag) && (variant.flags & slotFlag) !== 0) return false;
    if (!isPlainObject(variant.files)) return false;
    if (!Array.isArray(variant.files.texture) || variant.files.texture.length < 2) return false;
    if (!Array.isArray(variant.files.model) || variant.files.model.length < 2) return false;
    return true;
  }

  function makeLabel(dancerName, variantIndex) {
    return 'New costume for ' + String(dancerName || 'dancer') + ' (from costume ' + (variantIndex + 1) + ')';
  }

  function makeBaseLabel(dancerName, variantIndex) {
    return String(dancerName || 'dancer') + ', costume ' + (variantIndex + 1);
  }

  function listDancers(map, opts) {
    if (!support(map, opts)) return [];
    const families = map.variants.families;
    if (!Array.isArray(families)) return [];
    const slotFlag = map.variants.slot_data.flag;
    const pics = Array.isArray(map.pictures) ? map.pictures : [];
    const Identity = resolveIdentity(opts);

    let shownObjects = null;
    if (pics.length > 0 && Identity && typeof Identity.list === 'function') {
      shownObjects = new Set();
      const groups = Identity.list(map);
      for (let i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].dancer !== 'other') shownObjects.add(groups[i].dancer);
      }
    }

    const out = [];
    for (let f = 0; f < families.length; f++) {
      const fam = families[f];
      if (isHiddenFamily(fam) || !Number.isInteger(fam.object) || !Array.isArray(fam.variants)) continue;
      if (shownObjects && shownObjects.size > 0 && !shownObjects.has(fam.object)) continue;

      const cssNamesForFam = pics.filter(p => p && p.kind === 'css-name' && p.object === fam.object);
      if (cssNamesForFam.length > 0 && cssNamesForFam.every(p => p.shown === false)) continue;

      const bases = [];
      for (let idx = 0; idx < fam.variants.length; idx++) {
        const v = fam.variants[idx];
        if (!isEligibleBase(v, slotFlag)) continue;
        const portraitPic = pics.find(p => p && p.kind === 'css-portrait' && p.object === fam.object && p.variant === idx && p.shown !== false) || null;
        const namePic = pics.find(p => p && p.kind === 'css-name' && p.object === fam.object && p.variant === idx && p.shown !== false) || null;
        const flags = Number.isInteger(v.flags) ? v.flags : 0;
        bases.push({
          object: fam.object,
          dancerName: fam.name || ('Dancer ' + (fam.object + 1)),
          variant: idx,
          number: idx + 1,
          label: makeBaseLabel(fam.name || ('Dancer ' + (fam.object + 1)), idx),
          flags,
          hasFlag1: (flags & FLAG_FIRST_GROOVE) !== 0,
          hasSeparateModel2: v.files.model[0] !== v.files.model[1],
          portraitPicId: portraitPic ? portraitPic.id : null,
          namePicId: namePic ? namePic.id : null
        });
      }
      if (bases.length > 0) {
        out.push({
          object: fam.object,
          name: fam.name || ('Dancer ' + (fam.object + 1)),
          slug: fam.slug || '',
          bases
        });
      }
    }
    return out;
  }

  function findBase(map, object, variant, opts) {
    const dancers = listDancers(map, opts);
    for (let i = 0; i < dancers.length; i++) {
      if (dancers[i].object !== object) continue;
      for (let j = 0; j < dancers[i].bases.length; j++) {
        if (dancers[i].bases[j].variant === variant) return dancers[i].bases[j];
      }
    }
    return null;
  }

  function findPicSpec(map, id) {
    if (!id || !isPlainObject(map) || !Array.isArray(map.pictures)) return null;
    for (let i = 0; i < map.pictures.length; i++) {
      if (map.pictures[i] && map.pictures[i].id === id) return map.pictures[i];
    }
    return null;
  }

  function findVersusPic(pics, kind, side, row, object) {
    let first = null;
    for (let i = 0; i < pics.length; i++) {
      const p = pics[i];
      if (!p || p.kind !== kind || p.side !== side || !isPlainObject(p.at) || p.at.row !== row) continue;
      if (p.object === object) return p;
      if (!first) first = p;
    }
    return first;
  }

  function versusInfo(map, baseOrObject, variantOrOpts, maybeOpts) {
    let object;
    let variant;
    let opts;
    if (isPlainObject(baseOrObject)) {
      object = baseOrObject.object;
      variant = baseOrObject.variant;
      opts = variantOrOpts;
    } else {
      object = baseOrObject;
      variant = variantOrOpts;
      opts = maybeOpts;
    }
    if (!Number.isInteger(object) || !Number.isInteger(variant)) return null;
    if (!support(map, opts)) return null;
    const slots = map.variants.custom_slots;
    if (!Array.isArray(slots) || !slots.length) return null;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!isPlainObject(s) || !isPlainObject(s.versus) || !Array.isArray(s.versus.rows) || s.versus.rows.length < 2) {
        return null;
      }
    }
    const families = map.variants.families;
    if (!Array.isArray(families)) return null;
    let rawVariant = null;
    for (let i = 0; i < families.length; i++) {
      const fam = families[i];
      if (isPlainObject(fam) && fam.object === object && Array.isArray(fam.variants)) {
        rawVariant = fam.variants[variant] || null;
        break;
      }
    }
    if (!isPlainObject(rawVariant) || !isPlainObject(rawVariant.files)) return null;
    const rows = rawVariant.files.versus;
    if (!Array.isArray(rows) || rows.length < 2 || !Number.isInteger(rows[0]) || !Number.isInteger(rows[1])) {
      return null;
    }
    const pics = Array.isArray(map.pictures) ? map.pictures : [];
    const sides = [0, 1].map(idx => {
      const side = idx + 1;
      const pic = findVersusPic(pics, 'vs-portrait', side, rows[idx], object);
      const name = findVersusPic(pics, 'vs-name', side, rows[idx], object);
      return {
        pictureId: pic ? pic.id : null,
        nameId: name ? name.id : null
      };
    });
    return {
      shown: rawVariant.files.versus_shown !== false,
      sides
    };
  }

  function clonePalettes(palettes) {
    if (!Array.isArray(palettes)) return [];
    return palettes.map(p => (p ? Uint16Array.from(p) : null));
  }

  function cloneVersusPic(pic) {
    if (!isPlainObject(pic) || !pic.indices) return null;
    return {
      indices: pic.indices.slice(),
      palettes: clonePalettes(pic.palettes),
      preview: pic.preview ? new Uint8ClampedArray(pic.preview) : null,
      fit: pic.fit || 'contain',
      source: pic.source && pic.source.data
        ? { width: pic.source.width, height: pic.source.height, data: new Uint8ClampedArray(pic.source.data) }
        : null,
      sourceSize: typeof pic.sourceSize === 'number' ? pic.sourceSize : null
    };
  }

  function cleanVersus(versus) {
    if (!Array.isArray(versus) || versus.length < 2) return null;
    const out = [null, null];
    let any = false;
    for (let i = 0; i < 2; i++) {
      const s = versus[i];
      if (!isPlainObject(s)) continue;
      const picture = cloneVersusPic(s.picture);
      const name = cloneVersusPic(s.name);
      if (picture || name) {
        out[i] = { picture, name };
        any = true;
      }
    }
    return any ? out : null;
  }

  function hasVersus(versus) {
    if (!Array.isArray(versus) || versus.length < 2) return false;
    for (let i = 0; i < 2; i++) {
      if (isPlainObject(versus[i]) && (versus[i].picture || versus[i].name)) return true;
    }
    return false;
  }

  function countVersus(versus) {
    if (!Array.isArray(versus)) return 0;
    return versus.reduce((n, s) => n + (s && s.picture ? 1 : 0) + (s && s.name ? 1 : 0), 0);
  }

  function fitVersusPicture(map, picId, what, image, basePalettes, opts) {
    const Identity = resolveIdentity(opts);
    if (!Identity || typeof Identity.fitPicture !== 'function') {
      throw new Error('Picture fitter is not available.');
    }
    const fit = (opts && opts.fit) || 'contain';
    const screenAspect = opts && opts.screenAspect !== undefined ? Boolean(opts.screenAspect) : true;
    const fitOpts = what === 'picture'
      ? { fit, palettes: basePalettes, mode: 'new-palette', palette: 'replace', screenAspect }
      : { fit, palettes: basePalettes, mode: 'keep-palette', screenAspect };
    const fitted = Identity.fitPicture(map, picId, image, fitOpts);
    return {
      indices: new Uint8Array(fitted.indices),
      palettes: clonePalettes(fitted.palettes),
      preview: new Uint8ClampedArray(fitted.preview),
      warnings: Array.isArray(fitted.warnings) ? fitted.warnings.map(plainWarning) : []
    };
  }

  async function loadVersusBase(map, source, base, opts) {
    const info = versusInfo(map, base, opts);
    if (!info) return null;
    if (!info.shown) {
      return { info, shown: false, sides: [null, null], errors: [null, null] };
    }
    const Identity = resolveIdentity(opts);
    const sides = [{ picture: null, name: null }, { picture: null, name: null }];
    const errors = [null, null];
    for (let i = 0; i < 2; i++) {
      const sInfo = info.sides[i];
      for (const what of ['picture', 'name']) {
        const picId = what === 'picture' ? sInfo.pictureId : sInfo.nameId;
        if (!picId) continue;
        try {
          const raw = await Identity.readPicture(map, picId, source);
          sides[i][what] = {
            id: picId,
            width: raw.width,
            height: raw.height,
            palettes: clonePalettes(raw.palettes),
            preview: new Uint8ClampedArray(raw.rgba)
          };
        } catch (err) {
          if (!errors[i]) {
            errors[i] = (err && err.message) ? err.message : 'Could not load the base versus pictures.';
          }
        }
      }
    }
    return { info, shown: true, sides, errors };
  }

  function nameLimits(map, base) {
    if (!isPlainObject(map) || !isPlainObject(map.variants) || !isPlainObject(map.variants.slot_data) || !isPlainObject(map.variants.slot_data.name)) {
      throw new Error('This disc does not have costume name limits.');
    }
    const spec = map.variants.slot_data.name;
    const widthStep = spec.width_step || 4;
    const maxWidth = Math.floor(spec.max[0] / widthStep) * widthStep;
    const hasFlag1 = Boolean(base && (base.hasFlag1 || (Number.isInteger(base.flags) && (base.flags & FLAG_FIRST_GROOVE) !== 0)));
    const maxHeight = hasFlag1 ? Math.min(spec.max[1], FLAG1_MAX_NAME_HEIGHT) : spec.max[1];
    return { maxWidth, maxHeight, widthStep, hasFlag1 };
  }

  function chooseNameSize(width, height, limits) {
    const step = limits.widthStep;
    const maxW = limits.maxWidth;
    const maxH = limits.maxHeight;
    const wIn = Math.max(1, Math.floor(width || step));
    const hIn = Math.max(1, Math.floor(height || 1));

    if (wIn <= maxW && hIn <= maxH) {
      const pw = Math.ceil(wIn / step) * step;
      if (pw <= maxW) {
        for (let ph = hIn; ph <= maxH; ph++) {
          if ((pw * ph) % 8 === 0) return { width: pw, height: ph, needsFit: false };
        }
        for (let pw2 = pw + step; pw2 <= maxW; pw2 += step) {
          if ((pw2 * hIn) % 8 === 0) return { width: pw2, height: hIn, needsFit: false };
        }
      }
    }

    let fw = Math.min(maxW, Math.max(step, Math.ceil(wIn / step) * step));
    let fh = Math.min(maxH, Math.max(1, hIn));
    if ((fw * fh) % 8 !== 0) {
      let found = false;
      for (let h = fh + 1; h <= maxH; h++) {
        if ((fw * h) % 8 === 0) { fh = h; found = true; break; }
      }
      if (!found) {
        for (let h = fh - 1; h >= 1; h--) {
          if ((fw * h) % 8 === 0) { fh = h; found = true; break; }
        }
      }
      if (!found) {
        for (let w = fw - step; w >= step; w -= step) {
          if ((w * fh) % 8 === 0) { fw = w; found = true; break; }
        }
      }
    }
    return { width: fw, height: fh, needsFit: true };
  }

  function decodeIndexedToRgba(indices, palette, width, height) {
    const out = new Uint8ClampedArray(width * height * 4);
    if (!indices || !palette) return out;
    const len = Math.min(width * height, indices.length);
    for (let i = 0; i < len; i++) {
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

  function primaryPaletteIndex(pic) {
    if (!pic || !Array.isArray(pic.palettes)) return 0;
    const idx = pic.palettes.findIndex(p => p && p.use === 'normal');
    return idx >= 0 ? idx : 0;
  }

  function defaultGrayNamePalette() {
    const pal = new Uint16Array(16);
    for (let i = 1; i < 16; i++) {
      const v = Math.round((i * 31) / 15);
      pal[i] = v | (v << 5) | (v << 10);
    }
    return pal;
  }

  function normalizePortraitPalette(pal, colours, transparentIdx) {
    const out = new Uint16Array(colours);
    if (pal) out.set(pal.subarray(0, Math.min(pal.length, colours)));
    let swapWith = -1;
    if (out[0] !== 0) {
      if (Number.isInteger(transparentIdx) && transparentIdx > 0 && transparentIdx < colours && out[transparentIdx] === 0) {
        swapWith = transparentIdx;
      } else {
        for (let i = 1; i < colours; i++) {
          if (out[i] === 0) { swapWith = i; break; }
        }
      }
      if (swapWith > 0) {
        const tmp = out[0];
        out[0] = out[swapWith];
        out[swapWith] = tmp;
      }
    }
    return { palette: out, swapWith };
  }

  function fitPortrait(map, image, opts) {
    const Identity = resolveIdentity(opts);
    if (!Identity || typeof Identity.fitPicture !== 'function') {
      throw new Error('Picture fitter is not available.');
    }
    const spec = map.variants.slot_data.portrait;
    const width = spec.width;
    const height = spec.height;
    const colours = spec.colours;
    const fit = (opts && opts.fit) || 'contain';

    const syntheticMap = {
      pictures: [{
        id: 'custom-portrait',
        width,
        height,
        bpp: 8,
        stride: width,
        transparent: 0,
        palettes: [{ use: 'normal', colours, used_by: 1, at: { row: 0, offset: 0 } }],
        at: { row: 0, offset: 0 }
      }]
    };

    const basePal = new Uint16Array(colours);
    if (opts && opts.basePalette) {
      basePal.set(opts.basePalette.subarray(0, Math.min(opts.basePalette.length, colours)));
    }
    basePal[0] = 0;

    const fitted = Identity.fitPicture(syntheticMap, 'custom-portrait', image, {
      fit,
      mode: 'new-palette',
      screenAspect: !(opts && opts.gamePixels),
      palettes: [basePal]
    });

    const pal = new Uint16Array(colours);
    if (fitted.palettes && fitted.palettes[0]) {
      pal.set(fitted.palettes[0].subarray(0, Math.min(fitted.palettes[0].length, colours)));
    }
    pal[0] = 0;
    const indices = new Uint8Array(fitted.indices);
    const preview = decodeIndexedToRgba(indices, pal, width, height);
    return {
      portrait: { palette: pal, indices },
      preview,
      warnings: Array.isArray(fitted.warnings) ? fitted.warnings.map(plainWarning) : []
    };
  }

  function fitName(map, image, base, namePalette, opts) {
    const Identity = resolveIdentity(opts);
    if (!Identity || typeof Identity.fitPicture !== 'function') {
      throw new Error('Picture fitter is not available.');
    }
    const limits = nameLimits(map, base);
    const reqW = opts && Number.isInteger(opts.width) ? opts.width : image.width;
    const reqH = opts && Number.isInteger(opts.height) ? opts.height : image.height;
    const sz = chooseNameSize(reqW, reqH, limits);
    const fit = (opts && opts.fit) || 'contain';

    const pal = new Uint16Array(16);
    if (namePalette) pal.set(namePalette.subarray(0, Math.min(namePalette.length, 16)));
    else pal.set(defaultGrayNamePalette());

    const syntheticMap = {
      pictures: [{
        id: 'custom-name',
        width: sz.width,
        height: sz.height,
        bpp: 4,
        stride: Math.ceil(sz.width / 2),
        transparent: 0,
        palettes: [{ use: 'normal', colours: 16, used_by: 1, at: { row: 0, offset: 0 } }],
        at: { row: 0, offset: 0 }
      }]
    };

    const fitted = Identity.fitPicture(syntheticMap, 'custom-name', image, {
      fit,
      mode: 'keep-palette',
      screenAspect: !(opts && opts.gamePixels), // a picture from the game already has the game's pixel shape
      palettes: [pal]
    });

    const indices = new Uint8Array(fitted.indices);
    const preview = decodeIndexedToRgba(indices, pal, sz.width, sz.height);
    return {
      name: { width: sz.width, height: sz.height, indices },
      preview,
      warnings: Array.isArray(fitted.warnings) ? fitted.warnings.map(plainWarning) : []
    };
  }

  function padIndexed(indices, srcW, srcH, dstW, dstH) {
    const out = new Uint8Array(dstW * dstH);
    const copyW = Math.min(srcW, dstW);
    const copyH = Math.min(srcH, dstH);
    for (let y = 0; y < copyH; y++) {
      out.set(indices.subarray(y * srcW, y * srcW + copyW), y * dstW);
    }
    return out;
  }

  function hasInkBelow(indices, width, height, maxRowExclusive) {
    for (let y = maxRowExclusive; y < height; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        if (indices[off + x] !== 0) return true;
      }
    }
    return false;
  }

  async function loadBaseDefaults(map, source, object, variant, opts) {
    const Identity = resolveIdentity(opts);
    if (!Identity || typeof Identity.readPicture !== 'function') {
      throw new Error('Picture reader is not available.');
    }
    const base = findBase(map, object, variant, opts);
    if (!base) throw new Error('That base costume is not available on this disc.');

    const pSpec = map.variants.slot_data.portrait;
    let portrait;
    let portraitPreview;

    if (base.portraitPicId) {
      const rawP = await Identity.readPicture(map, base.portraitPicId, source);
      const picSpec = (map.pictures || []).find(p => p && p.id === base.portraitPicId) || null;
      const pIdx = primaryPaletteIndex(picSpec);
      const basePalRaw = Array.isArray(rawP.palettes) ? rawP.palettes[pIdx] : null;
      const { palette: pal, swapWith } = normalizePortraitPalette(basePalRaw, pSpec.colours, picSpec ? picSpec.transparent : 0);

      if (rawP.width === pSpec.width && rawP.height <= pSpec.height) {
        const indices = new Uint8Array(pSpec.width * pSpec.height);
        const yOff = picSpec && Number.isInteger(picSpec.y) && picSpec.y >= 0 && picSpec.y + rawP.height <= pSpec.height ? picSpec.y : 0;
        for (let y = 0; y < rawP.height; y++) {
          const srcRow = y * rawP.width;
          const dstRow = (yOff + y) * pSpec.width;
          for (let x = 0; x < rawP.width; x++) {
            let v = rawP.indices[srcRow + x];
            if (swapWith > 0) {
              if (v === 0) v = swapWith;
              else if (v === swapWith) v = 0;
            }
            indices[dstRow + x] = v;
          }
        }
        portrait = { palette: pal, indices };
        portraitPreview = decodeIndexedToRgba(indices, pal, pSpec.width, pSpec.height);
      } else {
        const fitted = fitPortrait(map, { width: rawP.width, height: rawP.height, data: rawP.rgba }, {
          fit: 'contain',
          gamePixels: true,
          basePalette: pal,
          identity: Identity
        });
        portrait = fitted.portrait;
        portraitPreview = fitted.preview;
      }
    } else {
      portrait = {
        palette: new Uint16Array(pSpec.colours),
        indices: new Uint8Array(pSpec.width * pSpec.height)
      };
      portraitPreview = new Uint8ClampedArray(pSpec.width * pSpec.height * 4);
    }

    const limits = nameLimits(map, base);
    let name;
    let namePalette;
    let namePreview;

    if (base.namePicId) {
      const rawN = await Identity.readPicture(map, base.namePicId, source);
      const picSpec = (map.pictures || []).find(p => p && p.id === base.namePicId) || null;
      const nIdx = primaryPaletteIndex(picSpec);
      const rawPal = Array.isArray(rawN.palettes) ? rawN.palettes[nIdx] : null;
      namePalette = new Uint16Array(16);
      if (rawPal) namePalette.set(rawPal.subarray(0, Math.min(rawPal.length, 16)));
      else namePalette.set(defaultGrayNamePalette());

      if (limits.hasFlag1 && rawN.height > limits.maxHeight && !hasInkBelow(rawN.indices, rawN.width, rawN.height, limits.maxHeight)) {
        const cropped = rawN.indices.slice(0, rawN.width * limits.maxHeight);
        const sz = chooseNameSize(rawN.width, limits.maxHeight, limits);
        if (!sz.needsFit) {
          const indices = padIndexed(cropped, rawN.width, limits.maxHeight, sz.width, sz.height);
          name = { width: sz.width, height: sz.height, indices };
          namePreview = decodeIndexedToRgba(indices, namePalette, sz.width, sz.height);
        } else {
          const fitted = fitName(map, { width: rawN.width, height: limits.maxHeight, data: decodeIndexedToRgba(cropped, namePalette, rawN.width, limits.maxHeight) }, base, namePalette, {
            fit: 'contain',
            gamePixels: true,
            width: sz.width,
            height: sz.height,
            identity: Identity
          });
          name = fitted.name;
          namePreview = fitted.preview;
        }
      } else {
        const sz = chooseNameSize(rawN.width, rawN.height, limits);
        if (!sz.needsFit) {
          const indices = padIndexed(rawN.indices, rawN.width, rawN.height, sz.width, sz.height);
          name = { width: sz.width, height: sz.height, indices };
          namePreview = decodeIndexedToRgba(indices, namePalette, sz.width, sz.height);
        } else {
          const fitted = fitName(map, { width: rawN.width, height: rawN.height, data: rawN.rgba }, base, namePalette, {
            fit: 'contain',
            gamePixels: true,
            width: sz.width,
            height: sz.height,
            identity: Identity
          });
          name = fitted.name;
          namePreview = fitted.preview;
        }
      }
    } else {
      namePalette = defaultGrayNamePalette();
      const sz = chooseNameSize(Math.min(limits.maxWidth, 128), Math.min(limits.maxHeight, 24), limits);
      name = { width: sz.width, height: sz.height, indices: new Uint8Array(sz.width * sz.height) };
      namePreview = new Uint8ClampedArray(sz.width * sz.height * 4);
    }

    const versus = await loadVersusBase(map, source, base, opts);
    return { base, portrait, portraitPreview, name, namePalette, namePreview, versus };
  }

  function cleanFiles(files) {
    if (!isPlainObject(files)) return null;
    const out = {};
    let count = 0;
    for (let i = 0; i < FILE_FIELDS.length; i++) {
      const k = FILE_FIELDS[i].key;
      const v = files[k];
      if (v instanceof Uint8Array && v.byteLength > 0) {
        out[k] = v.slice();
        count++;
      }
    }
    return count > 0 ? out : null;
  }

  function applyBaseChange(entry, newDefaults, map, opts) {
    const nextBase = newDefaults.base;
    const nextFiles = cleanFiles(entry.files);
    const nextFileNames = isPlainObject(entry.fileNames) ? Object.assign({}, entry.fileNames) : {};
    if (nextFiles && !nextBase.hasSeparateModel2) {
      delete nextFiles.model2;
      delete nextFileNames.model2;
    }

    const next = {
      slot: entry.slot,
      object: nextBase.object,
      variant: nextBase.variant,
      label: makeLabel(nextBase.dancerName, nextBase.variant),
      baseLabel: nextBase.label,
      hasSeparateModel2: nextBase.hasSeparateModel2,
      hasFlag1: nextBase.hasFlag1,
      portrait: entry.portraitCustom
        ? { palette: entry.portrait.palette.slice(), indices: entry.portrait.indices.slice() }
        : { palette: newDefaults.portrait.palette.slice(), indices: newDefaults.portrait.indices.slice() },
      portraitPreview: entry.portraitCustom
        ? (entry.portraitPreview ? new Uint8ClampedArray(entry.portraitPreview) : decodeIndexedToRgba(entry.portrait.indices, entry.portrait.palette, map.variants.slot_data.portrait.width, map.variants.slot_data.portrait.height))
        : new Uint8ClampedArray(newDefaults.portraitPreview),
      portraitCustom: Boolean(entry.portraitCustom),
      portraitFit: entry.portraitFit || 'contain',
      portraitSource: entry.portraitCustom && entry.portraitSource ? entry.portraitSource : null,
      portraitSourceSize: entry.portraitCustom ? (entry.portraitSourceSize || null) : null,
      namePalette: newDefaults.namePalette.slice(),
      nameCustom: Boolean(entry.nameCustom),
      nameFit: entry.nameFit || 'contain',
      nameSource: entry.nameCustom && entry.nameSource ? entry.nameSource : null,
      nameSourceSize: entry.nameCustom ? (entry.nameSourceSize || null) : null,
      files: cleanFiles(nextFiles),
      fileNames: nextFileNames,
      droppedFiles: Array.isArray(entry.droppedFiles) ? entry.droppedFiles.slice() : []
    };

    if (entry.nameCustom) {
      const limits = nameLimits(map, nextBase);
      if (next.nameSource) {
        const fitted = fitName(map, next.nameSource, nextBase, next.namePalette, {
          fit: next.nameFit,
          width: newDefaults.name.width,
          height: newDefaults.name.height,
          identity: resolveIdentity(opts)
        });
        next.name = fitted.name;
        next.namePreview = fitted.preview;
      } else {
        const curW = entry.name.width;
        const curH = entry.name.height;
        const validDirect = curW <= limits.maxWidth && curH <= limits.maxHeight &&
          curW % limits.widthStep === 0 && (curW * curH) % 8 === 0;
        if (validDirect) {
          next.name = { width: curW, height: curH, indices: entry.name.indices.slice() };
          next.namePreview = decodeIndexedToRgba(next.name.indices, next.namePalette, curW, curH);
        } else {
          const oldPal = entry.namePalette || next.namePalette;
          const oldRgba = decodeIndexedToRgba(entry.name.indices, oldPal, curW, curH);
          const fitted = fitName(map, { width: curW, height: curH, data: oldRgba }, nextBase, next.namePalette, {
            fit: next.nameFit,
            gamePixels: true,
            width: Math.min(curW, limits.maxWidth),
            height: Math.min(curH, limits.maxHeight),
            identity: resolveIdentity(opts)
          });
          next.name = fitted.name;
          next.namePreview = fitted.preview;
        }
      }
    } else {
      next.name = {
        width: newDefaults.name.width,
        height: newDefaults.name.height,
        indices: newDefaults.name.indices.slice()
      };
      next.namePreview = new Uint8ClampedArray(newDefaults.namePreview);
    }

    next.versus = null;
    if (hasVersus(entry.versus)) {
      const nextInfo = versusInfo(map, nextBase, opts);
      if (nextInfo && nextInfo.shown) {
        const oldInfo = versusInfo(map, entry.object, entry.variant, opts);
        const Identity = resolveIdentity(opts);
        const nextSides = [null, null];
        let anyVersus = false;
        for (let i = 0; i < 2; i++) {
          const curSide = entry.versus[i];
          if (!isPlainObject(curSide)) continue;
          const outSide = { picture: null, name: null };
          for (const what of ['picture', 'name']) {
            const cur = curSide[what];
            if (!cur) continue;
            const picId = what === 'picture' ? nextInfo.sides[i].pictureId : nextInfo.sides[i].nameId;
            const picSpec = findPicSpec(map, picId);
            if (!picId || !picSpec) continue;
            const defSide = newDefaults.versus && Array.isArray(newDefaults.versus.sides) ? newDefaults.versus.sides[i] : null;
            const basePalettes = defSide && defSide[what] && Array.isArray(defSide[what].palettes)
              ? defSide[what].palettes
              : (what === 'name' && Array.isArray(cur.palettes) && cur.palettes.length === picSpec.palettes.length ? cur.palettes : null);
            if (what === 'name' && !basePalettes) continue;
            const chosenFit = cur.fit || 'contain';
            let fitted = null;
            if (cur.source && cur.source.width && cur.source.height && cur.source.data) {
              fitted = fitVersusPicture(map, picId, what, cur.source, basePalettes, {
                fit: chosenFit,
                screenAspect: true,
                identity: Identity
              });
            } else {
              const oldPicId = oldInfo && oldInfo.sides[i]
                ? (what === 'picture' ? oldInfo.sides[i].pictureId : oldInfo.sides[i].nameId)
                : null;
              const oldSpec = findPicSpec(map, oldPicId) || picSpec;
              const oldW = oldSpec.width;
              const oldH = oldSpec.height;
              if (cur.indices && cur.indices.length === oldW * oldH) {
                const oldPalIdx = primaryPaletteIndex(oldSpec);
                const oldPal = Array.isArray(cur.palettes) ? (cur.palettes[oldPalIdx] || cur.palettes[0]) : null;
                if (oldPal) {
                  const rgba = decodeIndexedToRgba(cur.indices, oldPal, oldW, oldH);
                  fitted = fitVersusPicture(map, picId, what, { width: oldW, height: oldH, data: rgba }, basePalettes, {
                    fit: chosenFit,
                    screenAspect: false,
                    identity: Identity
                  });
                }
              }
            }
            if (fitted) {
              outSide[what] = {
                indices: fitted.indices,
                palettes: fitted.palettes,
                preview: fitted.preview,
                fit: chosenFit,
                source: cur.source ? { width: cur.source.width, height: cur.source.height, data: new Uint8ClampedArray(cur.source.data) } : null,
                sourceSize: typeof cur.sourceSize === 'number' ? cur.sourceSize : null
              };
            }
          }
          if (outSide.picture || outSide.name) {
            nextSides[i] = outSide;
            anyVersus = true;
          }
        }
        next.versus = anyVersus ? nextSides : null;
      }
    }

    return next;
  }

  function toQueueEntry(entry) {
    const out = {
      slot: entry.slot,
      object: entry.object,
      variant: entry.variant,
      files: cleanFiles(entry.files),
      portrait: {
        palette: entry.portrait.palette.slice(),
        indices: entry.portrait.indices.slice()
      },
      name: {
        width: entry.name.width,
        height: entry.name.height,
        indices: entry.name.indices.slice()
      },
      label: entry.label,
      baseLabel: entry.baseLabel
    };
    if (hasVersus(entry.versus)) {
      out.versus = [0, 1].map(i => {
        const s = entry.versus[i];
        if (!isPlainObject(s) || (!s.picture && !s.name)) return null;
        return {
          picture: s.picture ? { indices: s.picture.indices.slice(), palettes: clonePalettes(s.picture.palettes) } : null,
          name: s.name ? { indices: s.name.indices.slice(), palettes: clonePalettes(s.name.palettes) } : null
        };
      });
    }
    return out;
  }

  function serializeSavedEntry(entry, maxBytes) {
    const limit = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : DEFAULT_MAX_SAVED_BYTES;
    const keepPSrc = entry.portraitSource && typeof entry.portraitSourceSize === 'number' && entry.portraitSourceSize <= limit;
    const keepNSrc = entry.nameSource && typeof entry.nameSourceSize === 'number' && entry.nameSourceSize <= limit;

    const savedFiles = {};
    const savedFileNames = {};
    const dropped = [];
    let fileCount = 0;

    if (isPlainObject(entry.files)) {
      for (let i = 0; i < FILE_FIELDS.length; i++) {
        const f = FILE_FIELDS[i];
        const bytes = entry.files[f.key];
        if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) continue;
        const fname = (isPlainObject(entry.fileNames) && entry.fileNames[f.key]) || f.label;
        if (bytes.byteLength <= limit) {
          savedFiles[f.key] = bytes.slice();
          savedFileNames[f.key] = fname;
          fileCount++;
        } else {
          dropped.push(fname);
        }
      }
    }

    return {
      slot: entry.slot,
      object: entry.object,
      variant: entry.variant,
      label: entry.label,
      baseLabel: entry.baseLabel,
      portrait: {
        palette: entry.portrait.palette.slice(),
        indices: entry.portrait.indices.slice()
      },
      portraitCustom: Boolean(entry.portraitCustom),
      portraitFit: entry.portraitFit || 'contain',
      portraitSource: keepPSrc ? { width: entry.portraitSource.width, height: entry.portraitSource.height, data: new Uint8ClampedArray(entry.portraitSource.data) } : null,
      portraitSourceSize: keepPSrc ? entry.portraitSourceSize : null,
      name: {
        width: entry.name.width,
        height: entry.name.height,
        indices: entry.name.indices.slice()
      },
      namePalette: entry.namePalette ? entry.namePalette.slice() : defaultGrayNamePalette(),
      nameCustom: Boolean(entry.nameCustom),
      nameFit: entry.nameFit || 'contain',
      nameSource: keepNSrc ? { width: entry.nameSource.width, height: entry.nameSource.height, data: new Uint8ClampedArray(entry.nameSource.data) } : null,
      nameSourceSize: keepNSrc ? entry.nameSourceSize : null,
      files: fileCount > 0 ? savedFiles : null,
      fileNames: savedFileNames,
      droppedFiles: dropped,
      versus: hasVersus(entry.versus) ? [0, 1].map(i => {
        const s = entry.versus[i];
        if (!isPlainObject(s) || (!s.picture && !s.name)) return null;
        const serPic = p => {
          if (!p) return null;
          const keepSrc = p.source && typeof p.sourceSize === 'number' && p.sourceSize <= limit;
          return {
            indices: p.indices.slice(),
            palettes: clonePalettes(p.palettes),
            fit: p.fit || 'contain',
            source: keepSrc ? { width: p.source.width, height: p.source.height, data: new Uint8ClampedArray(p.source.data) } : null,
            sourceSize: keepSrc ? p.sourceSize : null
          };
        };
        return { picture: serPic(s.picture), name: serPic(s.name) };
      }) : null
    };
  }

  function toTypedU8(v) {
    if (v instanceof Uint8Array) return v.slice();
    if (Array.isArray(v)) return Uint8Array.from(v);
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    return null;
  }

  function toTypedU16(v) {
    if (v instanceof Uint16Array) return v.slice();
    if (Array.isArray(v)) return Uint16Array.from(v);
    return null;
  }

  function deserializeSavedEntry(raw, map, usedOnDisc, opts) {
    if (!isPlainObject(raw) || !support(map, opts)) return null;
    if (!Number.isInteger(raw.slot)) return null;
    const all = allSlotNumbers(map);
    if (!all.includes(raw.slot)) return null;
    const usedSet = new Set(usedOnDisc || []);
    if (usedSet.has(raw.slot)) return null;

    const base = findBase(map, raw.object, raw.variant, opts);
    if (!base) return null;

    const pSpec = map.variants.slot_data.portrait;
    if (!isPlainObject(raw.portrait)) return null;
    const pPal = toTypedU16(raw.portrait.palette);
    const pIdx = toTypedU8(raw.portrait.indices);
    if (!pPal || pPal.length !== pSpec.colours || !pIdx || pIdx.length !== pSpec.width * pSpec.height) return null;

    const limits = nameLimits(map, base);
    if (!isPlainObject(raw.name) || !Number.isInteger(raw.name.width) || !Number.isInteger(raw.name.height)) return null;
    const nW = raw.name.width;
    const nH = raw.name.height;
    if (nW <= 0 || nH <= 0 || nW > limits.maxWidth || nH > limits.maxHeight || nW % limits.widthStep !== 0 || (nW * nH) % 8 !== 0) {
      return null;
    }
    const nIdx = toTypedU8(raw.name.indices);
    if (!nIdx || nIdx.length !== nW * nH) return null;

    const nPal = toTypedU16(raw.namePalette) || defaultGrayNamePalette();
    const normNPal = new Uint16Array(16);
    normNPal.set(nPal.subarray(0, Math.min(nPal.length, 16)));

    let files = null;
    const fileNames = {};
    if (isPlainObject(raw.files)) {
      const cleaned = {};
      let cnt = 0;
      for (let i = 0; i < FILE_FIELDS.length; i++) {
        const k = FILE_FIELDS[i].key;
        if (k === 'model2' && !base.hasSeparateModel2) continue;
        const b = toTypedU8(raw.files[k]);
        if (b && b.byteLength > 0) {
          cleaned[k] = b;
          if (isPlainObject(raw.fileNames) && typeof raw.fileNames[k] === 'string') {
            fileNames[k] = raw.fileNames[k];
          }
          cnt++;
        }
      }
      if (cnt > 0) files = cleaned;
    }

    let portraitSource = null;
    let portraitSourceSize = null;
    if (raw.portraitSource && raw.portraitSource.width && raw.portraitSource.height && raw.portraitSource.data) {
      const sd = new Uint8ClampedArray(raw.portraitSource.data);
      if (sd.length === raw.portraitSource.width * raw.portraitSource.height * 4) {
        portraitSource = { width: raw.portraitSource.width, height: raw.portraitSource.height, data: sd };
        portraitSourceSize = typeof raw.portraitSourceSize === 'number' ? raw.portraitSourceSize : sd.byteLength;
      }
    }

    let nameSource = null;
    let nameSourceSize = null;
    if (raw.nameSource && raw.nameSource.width && raw.nameSource.height && raw.nameSource.data) {
      const sd = new Uint8ClampedArray(raw.nameSource.data);
      if (sd.length === raw.nameSource.width * raw.nameSource.height * 4) {
        nameSource = { width: raw.nameSource.width, height: raw.nameSource.height, data: sd };
        nameSourceSize = typeof raw.nameSourceSize === 'number' ? raw.nameSourceSize : sd.byteLength;
      }
    }

    const droppedFiles = Array.isArray(raw.droppedFiles)
      ? raw.droppedFiles.filter(x => typeof x === 'string' && x.length > 0)
      : [];

    let versus = null;
    if (Array.isArray(raw.versus) && raw.versus.length >= 2) {
      const vInfo = versusInfo(map, base, opts);
      if (vInfo && vInfo.shown) {
        const parsedSides = [null, null];
        let valid = true;
        let anyVersus = false;
        for (let i = 0; i < 2 && valid; i++) {
          const rs = raw.versus[i];
          if (rs === null || rs === undefined) continue;
          if (!isPlainObject(rs)) { valid = false; break; }
          const outSide = { picture: null, name: null };
          for (const what of ['picture', 'name']) {
            const rp = rs[what];
            if (rp === null || rp === undefined) continue;
            if (!isPlainObject(rp)) { valid = false; break; }
            const picId = what === 'picture' ? vInfo.sides[i].pictureId : vInfo.sides[i].nameId;
            const picSpec = findPicSpec(map, picId);
            if (!picSpec) { valid = false; break; }
            const idx = toTypedU8(rp.indices);
            if (!idx || idx.length !== picSpec.width * picSpec.height) { valid = false; break; }
            if (picSpec.bpp === 4 && idx.some(v => v > 15)) { valid = false; break; }
            if (!Array.isArray(rp.palettes) || rp.palettes.length !== picSpec.palettes.length) { valid = false; break; }
            const pals = [];
            for (let k = 0; k < picSpec.palettes.length; k++) {
              const pal = toTypedU16(rp.palettes[k]);
              if (!pal || pal.length !== picSpec.palettes[k].colours) { valid = false; break; }
              pals.push(pal);
            }
            if (!valid) break;
            let srcImg = null;
            let srcSize = null;
            if (rp.source && rp.source.width && rp.source.height && rp.source.data) {
              const sd = new Uint8ClampedArray(rp.source.data);
              if (sd.length === rp.source.width * rp.source.height * 4) {
                srcImg = { width: rp.source.width, height: rp.source.height, data: sd };
                srcSize = typeof rp.sourceSize === 'number' ? rp.sourceSize : sd.byteLength;
              }
            }
            const fit = FIT_OPTIONS.some(o => o.value === rp.fit) ? rp.fit : 'contain';
            const preview = decodeIndexedToRgba(idx, pals[primaryPaletteIndex(picSpec)], picSpec.width, picSpec.height);
            outSide[what] = { indices: idx, palettes: pals, preview, fit, source: srcImg, sourceSize: srcSize };
          }
          if (valid && (outSide.picture || outSide.name)) {
            parsedSides[i] = outSide;
            anyVersus = true;
          }
        }
        if (valid && anyVersus) versus = parsedSides;
      }
    }

    return {
      slot: raw.slot,
      object: base.object,
      variant: base.variant,
      label: typeof raw.label === 'string' && raw.label ? raw.label : makeLabel(base.dancerName, base.variant),
      baseLabel: typeof raw.baseLabel === 'string' && raw.baseLabel ? raw.baseLabel : base.label,
      hasSeparateModel2: base.hasSeparateModel2,
      hasFlag1: base.hasFlag1,
      portrait: { palette: pPal, indices: pIdx },
      portraitPreview: decodeIndexedToRgba(pIdx, pPal, pSpec.width, pSpec.height),
      portraitCustom: Boolean(raw.portraitCustom),
      portraitFit: raw.portraitFit || 'contain',
      portraitSource,
      portraitSourceSize,
      name: { width: nW, height: nH, indices: nIdx },
      namePalette: normNPal,
      namePreview: decodeIndexedToRgba(nIdx, normNPal, nW, nH),
      nameCustom: Boolean(raw.nameCustom),
      nameFit: raw.nameFit || 'contain',
      nameSource,
      nameSourceSize,
      files,
      fileNames,
      droppedFiles,
      versus
    };
  }

  async function readBinaryFile(file) {
    if (!file) throw new Error('Choose a file.');
    let bytes = null;
    if (file instanceof Uint8Array) bytes = file.slice();
    else if (file.bytes instanceof Uint8Array) bytes = file.bytes.slice();
    else if (typeof file.arrayBuffer === 'function') bytes = new Uint8Array(await file.arrayBuffer());
    else if (ArrayBuffer.isView(file)) bytes = new Uint8Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    else throw new Error('Could not read that file.');
    if (bytes.byteLength === 0) throw new Error('That file is empty. Choose a non-empty file.');
    return { bytes, name: (typeof file.name === 'string' && file.name) || 'file' };
  }

  // ---- DOM panel ----

  function createPanel(opts) {
    const doc = (opts && opts.document) || (root && root.document);
    const container = opts && opts.container;
    const map = opts && opts.map;
    const source = opts && opts.source;
    const usedOnDisc = Array.isArray(opts && opts.usedOnDisc) ? opts.usedOnDisc.slice() : [];
    const decodeImage = opts && opts.decodeImage;
    const drawCanvas = opts && opts.drawCanvas;
    const wholeZoom = opts && opts.wholeZoom;
    const isCurrent = (opts && opts.isCurrent) || (() => true);
    const onChange = (opts && opts.onChange) || (() => {});
    const maxSavedBytes = (opts && opts.maxSavedBytes) || DEFAULT_MAX_SAVED_BYTES;
    const Identity = resolveIdentity(opts);
    const Slots = resolveSlots(opts);

    if (!doc || !container || !map) throw new Error('createPanel requires document, container, and map.');

    const dancers = listDancers(map, { identity: Identity, slots: Slots });
    const allSlots = allSlotNumbers(map);
    const entries = [];
    let formDraft = null;
    let editingSlot = null;
    let formSeq = 0;
    // The load of another base that is running; it counts only while formSeq has not moved on.
    let loadingSeq = -1;
    const baseLoading = () => loadingSeq === formSeq;
    let versusBase = null;
    let versusBasePromise = null;
    let panelNotice = '';

    function el(tag, props, ...kids) {
      const node = doc.createElement(tag);
      if (props) {
        for (const [k, v] of Object.entries(props)) {
          if (v === undefined || v === null) continue;
          if (k === 'className' || k === 'id' || k === 'type' || k === 'value' || k === 'textContent' || k === 'hidden' || k === 'disabled' || k === 'open') {
            node[k] = v;
          } else if (k === 'dataset' && node.dataset) {
            Object.assign(node.dataset, v);
          } else {
            node.setAttribute(k, String(v));
          }
        }
      }
      for (const k of kids) {
        if (k !== null && k !== undefined) node.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
      }
      return node;
    }

    function clearEl(node) {
      if (!node) return;
      while (node.children && node.children.length) node.children[node.children.length - 1].remove();
      node.textContent = '';
    }

    function setBox(box, kind, lines) {
      if (!box) return;
      clearEl(box);
      if (box.dataset) box.dataset.kind = kind || '';
      const list = Array.isArray(lines) ? lines.filter(Boolean) : (lines ? [String(lines)] : []);
      if (!list.length) { box.hidden = true; return; }
      for (const line of list) box.appendChild(el('p', { textContent: String(line) }));
      box.hidden = false;
    }

    function renderCanvas(canvas, rgba, w, h, maxW, maxH) {
      if (!canvas || !rgba || !w || !h) return;
      const z = typeof wholeZoom === 'function' ? wholeZoom(w, h, maxW, maxH) : 1;
      if (typeof drawCanvas === 'function') {
        drawCanvas(canvas, rgba, w, h, z);
      } else {
        canvas.width = w;
        canvas.height = h;
      }
    }

    // Build static skeleton inside container
    clearEl(container);
    const summaryEl = el('div', { className: 'import-check variant-summary', role: 'status', 'aria-live': 'polite' });
    const noticeEl = el('div', { className: 'import-check variant-notice', role: 'status', 'aria-live': 'polite', hidden: true });
    const addBtn = el('button', { type: 'button', className: 'primary variant-add-btn', textContent: 'Add a costume' });
    const toolbarEl = el('div', { className: 'variant-toolbar' }, addBtn);

    // Editor form elements
    const formHeading = el('h3', { className: 'variant-form-heading', textContent: 'Add a costume' });
    const dancerSelect = el('select', { id: 'variantDancerSelect' });
    const baseSelect = el('select', { id: 'variantBaseSelect' });

    const portraitCanvas = el('canvas', { className: 'pic-canvas variant-portrait-canvas', 'aria-label': 'Costume portrait preview' });
    const portraitFileInput = el('input', { id: 'variantPortraitFile', type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Replace portrait picture' });
    const portraitReplaceLabel = el('label', { className: 'file-button', for: 'variantPortraitFile' }, 'Replace picture', portraitFileInput);
    const portraitResetBtn = el('button', { type: 'button', textContent: 'Use base portrait', hidden: true });
    const portraitFitSelect = el('select', { id: 'variantPortraitFit' }, ...FIT_OPTIONS.map(o => el('option', { value: o.value, textContent: o.label })));
    portraitFitSelect.value = 'contain';
    const portraitStatus = el('div', { className: 'import-check variant-pic-status', role: 'status', 'aria-live': 'polite', hidden: true });

    const nameCanvas = el('canvas', { className: 'pic-canvas variant-name-canvas', 'aria-label': 'Costume name preview' });
    const nameFileInput = el('input', { id: 'variantNameFile', type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Replace name picture' });
    const nameReplaceLabel = el('label', { className: 'file-button', for: 'variantNameFile' }, 'Replace picture', nameFileInput);
    const nameResetBtn = el('button', { type: 'button', textContent: 'Use base name', hidden: true });
    const nameFitSelect = el('select', { id: 'variantNameFit' }, ...FIT_OPTIONS.map(o => el('option', { value: o.value, textContent: o.label })));
    nameFitSelect.value = 'contain';
    const nameFlagNote = el('p', { className: 'pic-option-note variant-flag-note', textContent: 'Only the top 28 lines are shown above the 1st Groove line.', hidden: true });
    const nameStatus = el('div', { className: 'import-check variant-pic-status', role: 'status', 'aria-live': 'polite', hidden: true });

    const ownFileRefs = {};
    const ownFileRows = [];
    for (let i = 0; i < FILE_FIELDS.length; i++) {
      const f = FILE_FIELDS[i];
      const inp = el('input', { id: 'variantFile_' + f.key, type: 'file', 'aria-label': f.label });
      const chosen = el('span', { className: 'variant-file-chosen', textContent: 'Using base file' });
      const clearBtn = el('button', { type: 'button', textContent: 'Clear', hidden: true });
      const row = el('div', { className: 'variant-file-row', dataset: { fileKey: f.key } },
        el('label', { className: 'file-button', for: 'variantFile_' + f.key }, f.label, inp),
        chosen,
        clearBtn
      );
      inp.addEventListener('change', () => {
        const list = inp.files ? Array.from(inp.files) : [];
        if (list.length > 0) setOwnFile(f.key, list[0]);
        inp.value = '';
      });
      clearBtn.addEventListener('click', () => clearOwnFile(f.key));
      ownFileRefs[f.key] = { row, input: inp, chosen, clearBtn };
      ownFileRows.push(row);
    }
    const ownFilesStatus = el('div', { className: 'import-check variant-files-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const ownFilesDetails = el('details', { className: 'variant-own-files' },
      el('summary', { textContent: 'Own files' }),
      el('p', { className: 'small variant-own-files-note', textContent: 'Without own files, the costume looks like its base in a match.' }),
      ...ownFileRows,
      ownFilesStatus
    );

    const versusLettersNote = el('p', {
      className: 'small variant-versus-letters',
      textContent: "This dancer's versus screen shows letters, so a picture would not be seen.",
      hidden: true
    });
    const versusCopyBtn = el('button', {
      type: 'button',
      className: 'variant-versus-copy',
      textContent: "Use player 1's for player 2"
    });
    const versusSideRefs = [];
    const versusSideBoxes = [];
    for (let s = 1; s <= 2; s++) {
      const picFileId = 'variantVersusP' + s + 'PictureFile';
      const picFitId = 'variantVersusP' + s + 'PictureFit';
      const nameFileId = 'variantVersusP' + s + 'NameFile';
      const nameFitId = 'variantVersusP' + s + 'NameFit';

      const picCanvas = el('canvas', { className: 'pic-canvas variant-versus-picture-canvas', 'aria-label': 'Player ' + s + ' versus picture preview' });
      const picInput = el('input', { id: picFileId, type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Replace Player ' + s + ' versus picture' });
      const picReplaceLabel = el('label', { className: 'file-button', for: picFileId }, 'Replace picture', picInput);
      const picResetBtn = el('button', { type: 'button', textContent: 'Use base picture', hidden: true });
      const picFitSelect = el('select', { id: picFitId }, ...FIT_OPTIONS.map(o => el('option', { value: o.value, textContent: o.label })));
      picFitSelect.value = 'contain';

      const nCanvas = el('canvas', { className: 'pic-canvas variant-versus-name-canvas', 'aria-label': 'Player ' + s + ' versus name preview' });
      const nInput = el('input', { id: nameFileId, type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Replace Player ' + s + ' versus name' });
      const nReplaceLabel = el('label', { className: 'file-button', for: nameFileId }, 'Replace name', nInput);
      const nResetBtn = el('button', { type: 'button', textContent: 'Use base name', hidden: true });
      const nFitSelect = el('select', { id: nameFitId }, ...FIT_OPTIONS.map(o => el('option', { value: o.value, textContent: o.label })));
      nFitSelect.value = 'contain';

      const sideStatus = el('div', { className: 'import-check variant-pic-status variant-versus-status', role: 'status', 'aria-live': 'polite', hidden: true });

      const sideBox = el('div', { className: 'variant-art-box variant-versus-box', dataset: { side: String(s) } },
        el('h4', { textContent: 'Player ' + s }),
        el('div', { className: 'pic-stage' }, picCanvas),
        el('div', { className: 'pic-actions' }, picReplaceLabel, picResetBtn),
        el('div', { className: 'pic-option' }, el('label', { for: picFitId, textContent: 'Fit' }), picFitSelect),
        el('div', { className: 'pic-stage' }, nCanvas),
        el('div', { className: 'pic-actions' }, nReplaceLabel, nResetBtn),
        el('div', { className: 'pic-option' }, el('label', { for: nameFitId, textContent: 'Fit' }), nFitSelect),
        sideStatus
      );

      const sideNum = s;
      picInput.addEventListener('change', () => {
        const list = picInput.files ? Array.from(picInput.files) : [];
        if (list.length > 0) replaceVersus(sideNum, 'picture', list[0], picFitSelect.value);
        picInput.value = '';
      });
      picFitSelect.addEventListener('change', () => { setVersusFit(sideNum, 'picture', picFitSelect.value); });
      picResetBtn.addEventListener('click', () => { resetVersus(sideNum, 'picture'); });
      nInput.addEventListener('change', () => {
        const list = nInput.files ? Array.from(nInput.files) : [];
        if (list.length > 0) replaceVersus(sideNum, 'name', list[0], nFitSelect.value);
        nInput.value = '';
      });
      nFitSelect.addEventListener('change', () => { setVersusFit(sideNum, 'name', nFitSelect.value); });
      nResetBtn.addEventListener('click', () => { resetVersus(sideNum, 'name'); });

      versusSideRefs.push({
        box: sideBox,
        picture: { canvas: picCanvas, input: picInput, resetBtn: picResetBtn, fitSelect: picFitSelect },
        name: { canvas: nCanvas, input: nInput, resetBtn: nResetBtn, fitSelect: nFitSelect },
        status: sideStatus
      });
      versusSideBoxes.push(sideBox);
    }
    const versusBodyEl = el('div', { className: 'variant-versus-body' },
      el('p', { className: 'small variant-versus-note', textContent: "A player's side without own pictures shows the base costume." }),
      el('div', { className: 'variant-versus-actions' }, versusCopyBtn),
      el('div', { className: 'variant-art-grid variant-versus-grid' }, ...versusSideBoxes)
    );
    const versusDetails = el('details', { className: 'variant-versus', hidden: true },
      el('summary', { textContent: 'Versus screen' }),
      versusLettersNote,
      versusBodyEl
    );

    const saveFormBtn = el('button', { type: 'button', className: 'primary variant-save-btn', textContent: 'Add costume' });
    const cancelFormBtn = el('button', { type: 'button', className: 'variant-cancel-btn', textContent: 'Cancel' });
    const formStatus = el('div', { className: 'import-check variant-form-status', role: 'status', 'aria-live': 'polite', hidden: true });

    const formEl = el('section', { className: 'variant-form', hidden: true, 'aria-label': 'Costume editor' },
      formHeading,
      el('div', { className: 'variant-base-pickers' },
        el('div', { className: 'pic-option' }, el('label', { for: 'variantDancerSelect', textContent: 'Dancer' }), dancerSelect),
        el('div', { className: 'pic-option' }, el('label', { for: 'variantBaseSelect', textContent: 'Base costume' }), baseSelect)
      ),
      el('div', { className: 'variant-art-grid' },
        el('div', { className: 'variant-art-box' },
          el('h4', { textContent: 'Portrait on character select' }),
          el('div', { className: 'pic-stage' }, portraitCanvas),
          el('div', { className: 'pic-actions' }, portraitReplaceLabel, portraitResetBtn),
          el('div', { className: 'pic-option' }, el('label', { for: 'variantPortraitFit', textContent: 'Fit' }), portraitFitSelect),
          portraitStatus
        ),
        el('div', { className: 'variant-art-box' },
          el('h4', { textContent: 'Name on character select' }),
          el('div', { className: 'pic-stage' }, nameCanvas),
          el('div', { className: 'pic-actions' }, nameReplaceLabel, nameResetBtn),
          el('div', { className: 'pic-option' }, el('label', { for: 'variantNameFit', textContent: 'Fit' }), nameFitSelect),
          nameFlagNote,
          nameStatus
        )
      ),
      ownFilesDetails,
      versusDetails,
      formStatus,
      el('div', { className: 'variant-form-actions' }, saveFormBtn, cancelFormBtn)
    );

    const cardsEl = el('div', { className: 'variant-cards' });
    container.appendChild(summaryEl);
    container.appendChild(noticeEl);
    container.appendChild(toolbarEl);
    container.appendChild(formEl);
    container.appendChild(cardsEl);

    function populateDancerSelect(selectedObject) {
      clearEl(dancerSelect);
      for (let i = 0; i < dancers.length; i++) {
        dancerSelect.appendChild(el('option', { value: String(dancers[i].object), textContent: dancers[i].name }));
      }
      if (selectedObject !== undefined && selectedObject !== null) dancerSelect.value = String(selectedObject);
      else if (dancers.length > 0) dancerSelect.value = String(dancers[0].object);
    }

    function populateBaseSelect(object, selectedVariant) {
      clearEl(baseSelect);
      const d = dancers.find(x => x.object === object) || dancers[0];
      if (!d) return;
      for (let i = 0; i < d.bases.length; i++) {
        const b = d.bases[i];
        baseSelect.appendChild(el('option', { value: String(b.variant), textContent: 'Costume ' + b.number }));
      }
      if (selectedVariant !== undefined && selectedVariant !== null) baseSelect.value = String(selectedVariant);
      else if (d.bases.length > 0) baseSelect.value = String(d.bases[0].variant);
    }

    function renderSummaryAndToolbar() {
      const free = freeSlots(map, usedOnDisc, entries);
      const total = allSlots.length;
      if (free.length === 0) {
        const msg = entries.length === 0
          ? 'All costume slots on this disc are full.'
          : 'All costume slots are full. Remove a costume below to free a slot.';
        setBox(summaryEl, 'warn', [msg]);
      } else {
        const msg = free.length === total
          ? (total === 1 ? '1 costume slot free.' : total + ' costume slots free.')
          : (free.length + ' of ' + total + ' costume slots free.');
        setBox(summaryEl, 'ok', [msg]);
      }
      const canAdd = free.length > 0 && dancers.length > 0 && !formDraft;
      addBtn.hidden = !canAdd;
      toolbarEl.hidden = !canAdd;
      if (panelNotice) setBox(noticeEl, 'warn', [panelNotice]);
      else setBox(noticeEl, '', []);
    }

    function renderForm() {
      saveFormBtn.disabled = baseLoading();
      if (!formDraft) {
        formEl.hidden = true;
        renderSummaryAndToolbar();
        return;
      }
      formEl.hidden = false;
      formHeading.textContent = editingSlot !== null
        ? ('Change costume (slot ' + (formDraft.slot + 1) + ')')
        : ('Add a costume (slot ' + (formDraft.slot + 1) + ')');
      saveFormBtn.textContent = editingSlot !== null ? 'Save changes' : 'Add costume';
      if (!baseLoading()) {
        dancerSelect.value = String(formDraft.object);
        baseSelect.value = String(formDraft.variant);
      }

      const pSpec = map.variants.slot_data.portrait;
      renderCanvas(portraitCanvas, formDraft.portraitPreview, pSpec.width, pSpec.height, 220, 240);
      portraitResetBtn.hidden = !formDraft.portraitCustom;
      portraitFitSelect.value = formDraft.portraitFit || 'contain';

      renderCanvas(nameCanvas, formDraft.namePreview, formDraft.name.width, formDraft.name.height, 220, 80);
      nameResetBtn.hidden = !formDraft.nameCustom;
      nameFitSelect.value = formDraft.nameFit || 'contain';
      nameFlagNote.hidden = !formDraft.hasFlag1;

      for (let i = 0; i < FILE_FIELDS.length; i++) {
        const f = FILE_FIELDS[i];
        const ref = ownFileRefs[f.key];
        if (f.key === 'model2') ref.row.hidden = !formDraft.hasSeparateModel2;
        const hasFile = Boolean(formDraft.files && formDraft.files[f.key]);
        ref.chosen.textContent = hasFile
          ? ((formDraft.fileNames && formDraft.fileNames[f.key]) || f.label) + ' (' + formDraft.files[f.key].byteLength + ' bytes)'
          : 'Using base file';
        ref.clearBtn.hidden = !hasFile;
      }

      const vInfo = versusInfo(map, formDraft, { identity: Identity, slots: Slots });
      if (!vInfo) {
        versusDetails.hidden = true;
      } else {
        versusDetails.hidden = false;
        versusLettersNote.hidden = vInfo.shown;
        versusBodyEl.hidden = !vInfo.shown;
        if (vInfo.shown) {
          const hasP1 = Boolean(formDraft.versus && formDraft.versus[0] && (formDraft.versus[0].picture || formDraft.versus[0].name));
          versusCopyBtn.disabled = !hasP1 || baseLoading();
          for (let i = 0; i < 2; i++) {
            const ref = versusSideRefs[i];
            const curSide = formDraft.versus && formDraft.versus[i];
            const baseSide = versusBase && Array.isArray(versusBase.sides) ? versusBase.sides[i] : null;
            for (const what of ['picture', 'name']) {
              const cur = curSide && curSide[what];
              const baseItem = baseSide && baseSide[what];
              const picId = what === 'picture' ? vInfo.sides[i].pictureId : vInfo.sides[i].nameId;
              const picSpec = findPicSpec(map, picId);
              const maxW = 220;
              const maxH = what === 'picture' ? 210 : 80;
              if (cur && cur.preview && picSpec) {
                renderCanvas(ref[what].canvas, cur.preview, picSpec.width, picSpec.height, maxW, maxH);
              } else if (baseItem && baseItem.preview) {
                renderCanvas(ref[what].canvas, baseItem.preview, baseItem.width, baseItem.height, maxW, maxH);
              } else if (picSpec) {
                renderCanvas(ref[what].canvas, new Uint8ClampedArray(picSpec.width * picSpec.height * 4), picSpec.width, picSpec.height, maxW, maxH);
              }
              ref[what].resetBtn.hidden = !cur;
              if (cur && cur.fit) ref[what].fitSelect.value = cur.fit;
            }
          }
        }
      }
      renderSummaryAndToolbar();
    }

    function renderCards() {
      clearEl(cardsEl);
      const pSpec = map.variants.slot_data.portrait;
      const sorted = entries.slice().sort((a, b) => a.slot - b.slot);
      for (let i = 0; i < sorted.length; i++) {
        const entry = sorted[i];
        const pCan = el('canvas', { className: 'pic-canvas variant-card-portrait', 'aria-label': 'Portrait for ' + entry.label });
        renderCanvas(pCan, entry.portraitPreview, pSpec.width, pSpec.height, 140, 160);
        const nCan = el('canvas', { className: 'pic-canvas variant-card-name', 'aria-label': 'Name for ' + entry.label });
        renderCanvas(nCan, entry.namePreview, entry.name.width, entry.name.height, 180, 60);

        const ownLabels = [];
        if (entry.files) {
          for (let k = 0; k < FILE_FIELDS.length; k++) {
            if (entry.files[FILE_FIELDS[k].key]) ownLabels.push(FILE_FIELDS[k].label);
          }
        }
        const changeBtn = el('button', { type: 'button', textContent: 'Change', 'aria-label': 'Change ' + entry.label });
        const removeBtn = el('button', { type: 'button', textContent: 'Remove', 'aria-label': 'Remove ' + entry.label });
        changeBtn.addEventListener('click', () => openEditForm(entry.slot));
        removeBtn.addEventListener('click', () => removeEntry(entry.slot));

        const droppedNote = entry.droppedFiles && entry.droppedFiles.length > 0
          ? el('p', { className: 'pic-shared variant-dropped-note', textContent: 'Not saved because over size limit: ' + entry.droppedFiles.join(', ') + '. Choose again if needed.' })
          : null;

        const card = el('article', { className: 'pic-card variant-card', dataset: { slot: String(entry.slot) } },
          el('div', { className: 'pic-card-head' },
            el('h4', { className: 'pic-card-title', textContent: entry.label }),
            el('span', { className: 'pic-card-size', textContent: 'Slot ' + (entry.slot + 1) })
          ),
          el('p', { className: 'variant-card-base', textContent: 'Base: ' + entry.baseLabel }),
          el('div', { className: 'pic-previews' },
            el('div', { className: 'pic-preview-col' },
              el('span', { className: 'pic-preview-label', textContent: 'Portrait' }),
              el('div', { className: 'pic-stage' }, pCan)
            ),
            el('div', { className: 'pic-preview-col' },
              el('span', { className: 'pic-preview-label', textContent: 'Name' }),
              el('div', { className: 'pic-stage' }, nCan)
            )
          ),
          ownLabels.length > 0 ? el('p', { className: 'small variant-card-files', textContent: 'Own files: ' + ownLabels.join(', ') }) : null,
          (() => {
            const vs = [];
            if (Array.isArray(entry.versus)) {
              if (entry.versus[0] && (entry.versus[0].picture || entry.versus[0].name)) vs.push('player 1');
              if (entry.versus[1] && (entry.versus[1].picture || entry.versus[1].name)) vs.push('player 2');
            }
            return vs.length > 0 ? el('p', { className: 'small variant-card-versus', textContent: 'Versus screen: ' + vs.join(', ') }) : null;
          })(),
          droppedNote,
          el('div', { className: 'pic-actions' }, changeBtn, removeBtn)
        );
        cardsEl.appendChild(card);
      }
      renderSummaryAndToolbar();
    }

    function resetVersusControls() {
      for (const ref of versusSideRefs) {
        ref.picture.fitSelect.value = 'contain';
        ref.name.fitSelect.value = 'contain';
        setBox(ref.status, '', []);
      }
    }

    function syncVersusBaseStatus() {
      for (let i = 0; i < 2; i++) {
        const err = versusBase && Array.isArray(versusBase.errors) ? versusBase.errors[i] : null;
        if (err) setBox(versusSideRefs[i].status, 'error', [err]);
        else setBox(versusSideRefs[i].status, '', []);
      }
    }

    // Counts until another base or form takes its place, also when formSeq moves on.
    function startVersusBaseLoad() {
      const base = findBase(map, formDraft.object, formDraft.variant, { identity: Identity, slots: Slots });
      if (!base) { versusBase = null; versusBasePromise = null; return null; }
      const p = loadVersusBase(map, source, base, { identity: Identity, slots: Slots }).then(res => {
        if (!isCurrent() || versusBasePromise !== p || !formDraft) return null;
        versusBase = res;
        syncVersusBaseStatus();
        renderForm();
        return res;
      }, err => {
        if (!isCurrent() || versusBasePromise !== p || !formDraft) return null;
        versusBasePromise = null;
        const msg = (err && err.message) ? err.message : 'Could not load the base versus pictures.';
        setBox(versusSideRefs[0].status, 'error', [msg]);
        return null;
      });
      versusBasePromise = p;
      return p;
    }

    async function openAddForm() {
      const slot = lowestFreeSlot(map, usedOnDisc, entries);
      if (slot === null || dancers.length === 0) return false;
      const mySeq = ++formSeq;
      editingSlot = null;
      versusBase = null;
      versusBasePromise = null;
      const firstDancer = dancers[0];
      const firstBase = firstDancer.bases[0];
      populateDancerSelect(firstDancer.object);
      populateBaseSelect(firstDancer.object, firstBase.variant);
      setBox(portraitStatus, '', []);
      setBox(nameStatus, '', []);
      setBox(ownFilesStatus, '', []);
      resetVersusControls();
      setBox(formStatus, '', ['Loading base costume…']);
      formEl.hidden = false;

      let defaults;
      try {
        defaults = await loadBaseDefaults(map, source, firstBase.object, firstBase.variant, { identity: Identity, slots: Slots });
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        setBox(formStatus, 'error', [err && err.message ? err.message : 'Could not load that costume.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq) return false;

      formDraft = {
        slot,
        object: defaults.base.object,
        variant: defaults.base.variant,
        label: makeLabel(defaults.base.dancerName, defaults.base.variant),
        baseLabel: defaults.base.label,
        hasSeparateModel2: defaults.base.hasSeparateModel2,
        hasFlag1: defaults.base.hasFlag1,
        portrait: defaults.portrait,
        portraitPreview: defaults.portraitPreview,
        portraitCustom: false,
        portraitFit: 'contain',
        portraitSource: null,
        portraitSourceSize: null,
        name: defaults.name,
        namePalette: defaults.namePalette,
        namePreview: defaults.namePreview,
        nameCustom: false,
        nameFit: 'contain',
        nameSource: null,
        nameSourceSize: null,
        files: null,
        fileNames: {},
        droppedFiles: [],
        versus: null
      };
      versusBase = defaults.versus || null;
      syncVersusBaseStatus();
      setBox(formStatus, '', []);
      renderForm();
      return true;
    }

    function openEditForm(slot) {
      const existing = entries.find(e => e.slot === slot);
      if (!existing) return false;
      formSeq++;
      editingSlot = slot;
      versusBase = null;
      versusBasePromise = null;
      formDraft = {
        slot: existing.slot,
        object: existing.object,
        variant: existing.variant,
        label: existing.label,
        baseLabel: existing.baseLabel,
        hasSeparateModel2: existing.hasSeparateModel2,
        hasFlag1: existing.hasFlag1,
        portrait: { palette: existing.portrait.palette.slice(), indices: existing.portrait.indices.slice() },
        portraitPreview: new Uint8ClampedArray(existing.portraitPreview),
        portraitCustom: existing.portraitCustom,
        portraitFit: existing.portraitFit,
        portraitSource: existing.portraitSource,
        portraitSourceSize: existing.portraitSourceSize,
        name: { width: existing.name.width, height: existing.name.height, indices: existing.name.indices.slice() },
        namePalette: existing.namePalette.slice(),
        namePreview: new Uint8ClampedArray(existing.namePreview),
        nameCustom: existing.nameCustom,
        nameFit: existing.nameFit,
        nameSource: existing.nameSource,
        nameSourceSize: existing.nameSourceSize,
        files: cleanFiles(existing.files),
        fileNames: Object.assign({}, existing.fileNames),
        droppedFiles: existing.droppedFiles ? existing.droppedFiles.slice() : [],
        versus: cleanVersus(existing.versus)
      };
      populateDancerSelect(formDraft.object);
      populateBaseSelect(formDraft.object, formDraft.variant);
      setBox(portraitStatus, '', []);
      setBox(nameStatus, '', []);
      setBox(ownFilesStatus, '', []);
      resetVersusControls();
      setBox(formStatus, '', []);
      renderForm();
      const vInfo = versusInfo(map, formDraft, { identity: Identity, slots: Slots });
      if (vInfo && vInfo.shown) startVersusBaseLoad();
      return true;
    }

    function cancelForm() {
      formSeq++;
      formDraft = null;
      editingSlot = null;
      versusBase = null;
      versusBasePromise = null;
      renderForm();
    }

    async function switchBase(object, variant) {
      if (!formDraft) return false;
      const mySeq = ++formSeq;
      const base = findBase(map, object, variant, { identity: Identity, slots: Slots });
      if (!base) return false;
      loadingSeq = mySeq;
      saveFormBtn.disabled = true;
      setBox(formStatus, '', ['Loading base costume…']);
      let defaults;
      try {
        defaults = await loadBaseDefaults(map, source, object, variant, { identity: Identity, slots: Slots });
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        loadingSeq = -1;
        // The draft still has the earlier base, so the menus go back to it.
        if (formDraft) populateBaseSelect(formDraft.object, formDraft.variant);
        renderForm();
        setBox(formStatus, 'error', [err && err.message ? err.message : 'Could not load that costume.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      loadingSeq = -1;
      const versusBefore = countVersus(formDraft.versus);
      const nextVInfo = versusInfo(map, defaults.base, { identity: Identity, slots: Slots });
      formDraft = applyBaseChange(formDraft, defaults, map, { identity: Identity, slots: Slots });
      versusBase = defaults.versus || null;
      versusBasePromise = null;
      syncVersusBaseStatus();
      if (versusBefore && (!nextVInfo || !nextVInfo.shown)) {
        const msg = !nextVInfo
          ? 'Versus pictures were cleared because this base costume has no versus pictures.'
          : "Versus pictures were cleared because this dancer's versus screen shows letters only.";
        setBox(formStatus, 'warn', [msg]);
      } else if (countVersus(formDraft.versus) < versusBefore) {
        setBox(formStatus, 'warn', ['Some versus pictures could not be kept for this base costume. Please choose them again.']);
      } else {
        setBox(formStatus, '', []);
      }
      renderForm();
      return true;
    }

    async function selectDancer(object) {
      const d = dancers.find(x => x.object === Number(object));
      if (!d || !d.bases.length) return false;
      populateBaseSelect(d.object, d.bases[0].variant);
      return switchBase(d.object, d.bases[0].variant);
    }

    async function selectBase(variant) {
      if (!formDraft) return false;
      return switchBase(formDraft.object, Number(variant));
    }

    async function replacePortrait(file, fit) {
      if (!formDraft || typeof decodeImage !== 'function') return false;
      const mySeq = formSeq;
      let decoded;
      try {
        decoded = await decodeImage(file);
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        setBox(portraitStatus, 'error', [err && err.message ? err.message : 'Choose a PNG, JPG, or WebP picture.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      const chosenFit = fit || portraitFitSelect.value || formDraft.portraitFit || 'contain';
      try {
        const fitted = fitPortrait(map, { width: decoded.width, height: decoded.height, data: decoded.data }, {
          fit: chosenFit,
          basePalette: formDraft.portrait.palette,
          identity: Identity
        });
        formDraft.portrait = fitted.portrait;
        formDraft.portraitPreview = fitted.preview;
        formDraft.portraitCustom = true;
        formDraft.portraitFit = chosenFit;
        formDraft.portraitSource = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) };
        formDraft.portraitSourceSize = decoded.fileSize;
        setBox(portraitStatus, fitted.warnings.length ? 'warn' : '', fitted.warnings.map(plainWarning));
        renderForm();
        return true;
      } catch (err) {
        setBox(portraitStatus, 'error', [err && err.message ? err.message : 'Could not fit that picture.']);
        return false;
      }
    }

    function setPortraitFit(fit) {
      if (!formDraft) return false;
      formDraft.portraitFit = fit;
      if (!formDraft.portraitCustom) return true;
      if (!formDraft.portraitSource) {
        setBox(portraitStatus, 'error', ['Choose the picture again to change how it fits.']);
        return false;
      }
      const fitted = fitPortrait(map, formDraft.portraitSource, {
        fit,
        basePalette: formDraft.portrait.palette,
        identity: Identity
      });
      formDraft.portrait = fitted.portrait;
      formDraft.portraitPreview = fitted.preview;
      setBox(portraitStatus, fitted.warnings.length ? 'warn' : '', fitted.warnings.map(plainWarning));
      renderForm();
      return true;
    }

    async function resetPortraitToBase() {
      if (!formDraft || baseLoading()) return false;
      const mySeq = ++formSeq;
      const defaults = await loadBaseDefaults(map, source, formDraft.object, formDraft.variant, { identity: Identity, slots: Slots });
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      formDraft.portrait = defaults.portrait;
      formDraft.portraitPreview = defaults.portraitPreview;
      formDraft.portraitCustom = false;
      formDraft.portraitSource = null;
      formDraft.portraitSourceSize = null;
      setBox(portraitStatus, '', []);
      renderForm();
      return true;
    }

    async function replaceName(file, fit) {
      if (!formDraft || typeof decodeImage !== 'function') return false;
      const mySeq = formSeq;
      let decoded;
      try {
        decoded = await decodeImage(file);
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        setBox(nameStatus, 'error', [err && err.message ? err.message : 'Choose a PNG, JPG, or WebP picture.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      const chosenFit = fit || nameFitSelect.value || formDraft.nameFit || 'contain';
      const base = findBase(map, formDraft.object, formDraft.variant, { identity: Identity, slots: Slots });
      try {
        const fitted = fitName(map, { width: decoded.width, height: decoded.height, data: decoded.data }, base, formDraft.namePalette, {
          fit: chosenFit,
          width: formDraft.name.width,
          height: formDraft.name.height,
          identity: Identity
        });
        formDraft.name = fitted.name;
        formDraft.namePreview = fitted.preview;
        formDraft.nameCustom = true;
        formDraft.nameFit = chosenFit;
        formDraft.nameSource = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) };
        formDraft.nameSourceSize = decoded.fileSize;
        setBox(nameStatus, fitted.warnings.length ? 'warn' : '', fitted.warnings.map(plainWarning));
        renderForm();
        return true;
      } catch (err) {
        setBox(nameStatus, 'error', [err && err.message ? err.message : 'Could not fit that picture.']);
        return false;
      }
    }

    function setNameFit(fit) {
      if (!formDraft) return false;
      formDraft.nameFit = fit;
      if (!formDraft.nameCustom) return true;
      if (!formDraft.nameSource) {
        setBox(nameStatus, 'error', ['Choose the picture again to change how it fits.']);
        return false;
      }
      const base = findBase(map, formDraft.object, formDraft.variant, { identity: Identity, slots: Slots });
      const fitted = fitName(map, formDraft.nameSource, base, formDraft.namePalette, {
        fit,
        width: formDraft.name.width,
        height: formDraft.name.height,
        identity: Identity
      });
      formDraft.name = fitted.name;
      formDraft.namePreview = fitted.preview;
      setBox(nameStatus, fitted.warnings.length ? 'warn' : '', fitted.warnings.map(plainWarning));
      renderForm();
      return true;
    }

    async function resetNameToBase() {
      if (!formDraft || baseLoading()) return false;
      const mySeq = ++formSeq;
      const defaults = await loadBaseDefaults(map, source, formDraft.object, formDraft.variant, { identity: Identity, slots: Slots });
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      formDraft.name = defaults.name;
      formDraft.namePalette = defaults.namePalette;
      formDraft.namePreview = defaults.namePreview;
      formDraft.nameCustom = false;
      formDraft.nameSource = null;
      formDraft.nameSourceSize = null;
      setBox(nameStatus, '', []);
      renderForm();
      return true;
    }

    async function setOwnFile(kind, file) {
      if (!formDraft) return false;
      if (kind === 'model2' && !formDraft.hasSeparateModel2) return false;
      const mySeq = formSeq;
      let loaded;
      try {
        loaded = await readBinaryFile(file);
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        setBox(ownFilesStatus, 'error', [err && err.message ? err.message : 'Could not read that file.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      if (!formDraft.files) formDraft.files = {};
      if (!formDraft.fileNames) formDraft.fileNames = {};
      formDraft.files[kind] = loaded.bytes;
      formDraft.fileNames[kind] = loaded.name;
      setBox(ownFilesStatus, '', []);
      renderForm();
      return true;
    }

    function clearOwnFile(kind) {
      if (!formDraft) return;
      if (formDraft.files) delete formDraft.files[kind];
      if (formDraft.fileNames) delete formDraft.fileNames[kind];
      formDraft.files = cleanFiles(formDraft.files);
      setBox(ownFilesStatus, '', []);
      renderForm();
    }

    async function replaceVersus(side, what, file, fit) {
      if (!formDraft || typeof decodeImage !== 'function') return false;
      if ((side !== 1 && side !== 2) || (what !== 'picture' && what !== 'name')) return false;
      const idx = side - 1;
      const mySeq = formSeq;
      let decoded;
      try {
        decoded = await decodeImage(file);
      } catch (err) {
        if (!isCurrent() || mySeq !== formSeq) return false;
        setBox(versusSideRefs[idx].status, 'error', [err && err.message ? err.message : 'Choose a PNG, JPG, or WebP picture.']);
        return false;
      }
      if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      if (!versusBase) {
        await (versusBasePromise || startVersusBaseLoad());
        if (!isCurrent() || mySeq !== formSeq || !formDraft) return false;
      }
      // Another base can have arrived during the waits, with other places and sizes.
      const info = versusInfo(map, formDraft, { identity: Identity, slots: Slots });
      if (!info || !info.shown) return false;
      const picId = what === 'picture' ? info.sides[idx].pictureId : info.sides[idx].nameId;
      if (!picId) return false;
      const baseSide = versusBase && Array.isArray(versusBase.sides) ? versusBase.sides[idx] : null;
      const basePalettes = baseSide && baseSide[what] ? baseSide[what].palettes : null;
      if (!basePalettes) {
        setBox(versusSideRefs[idx].status, 'error', ['Could not load the base versus colours from this disc.']);
        return false;
      }
      const ref = versusSideRefs[idx][what];
      const existing = formDraft.versus && formDraft.versus[idx] && formDraft.versus[idx][what];
      const chosenFit = fit || (ref && ref.fitSelect && ref.fitSelect.value) || (existing && existing.fit) || 'contain';
      try {
        const fitted = fitVersusPicture(map, picId, what, { width: decoded.width, height: decoded.height, data: decoded.data }, basePalettes, {
          fit: chosenFit,
          screenAspect: true,
          identity: Identity
        });
        if (!formDraft.versus) formDraft.versus = [null, null];
        if (!formDraft.versus[idx]) formDraft.versus[idx] = { picture: null, name: null };
        const srcSize = typeof decoded.fileSize === 'number'
          ? decoded.fileSize
          : (typeof decoded.size === 'number' ? decoded.size : decoded.data.byteLength);
        formDraft.versus[idx][what] = {
          indices: fitted.indices,
          palettes: fitted.palettes,
          preview: fitted.preview,
          fit: chosenFit,
          source: { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) },
          sourceSize: srcSize
        };
        setBox(versusSideRefs[idx].status, fitted.warnings.length ? 'warn' : '', fitted.warnings);
        renderForm();
        return true;
      } catch (err) {
        setBox(versusSideRefs[idx].status, 'error', [err && err.message ? err.message : 'Could not fit that picture.']);
        return false;
      }
    }

    function setVersusFit(side, what, fit) {
      if (!formDraft) return false;
      if ((side !== 1 && side !== 2) || (what !== 'picture' && what !== 'name')) return false;
      const idx = side - 1;
      versusSideRefs[idx][what].fitSelect.value = fit;
      const cur = formDraft.versus && formDraft.versus[idx] && formDraft.versus[idx][what];
      if (!cur) return true;
      cur.fit = fit;
      if (!cur.source) {
        setBox(versusSideRefs[idx].status, 'error', ['Choose the picture again to change how it fits.']);
        return false;
      }
      const info = versusInfo(map, formDraft, { identity: Identity, slots: Slots });
      if (!info || !info.shown) return false;
      const picId = what === 'picture' ? info.sides[idx].pictureId : info.sides[idx].nameId;
      if (!picId) return false;
      const baseSide = versusBase && Array.isArray(versusBase.sides) ? versusBase.sides[idx] : null;
      const basePalettes = (baseSide && baseSide[what] && baseSide[what].palettes) || cur.palettes;
      const fitted = fitVersusPicture(map, picId, what, cur.source, basePalettes, {
        fit,
        screenAspect: true,
        identity: Identity
      });
      cur.indices = fitted.indices;
      cur.palettes = fitted.palettes;
      cur.preview = fitted.preview;
      setBox(versusSideRefs[idx].status, fitted.warnings.length ? 'warn' : '', fitted.warnings);
      renderForm();
      return true;
    }

    function resetVersus(side, what) {
      if (!formDraft || baseLoading()) return false;
      if ((side !== 1 && side !== 2) || (what !== 'picture' && what !== 'name')) return false;
      const idx = side - 1;
      if (formDraft.versus && formDraft.versus[idx]) {
        formDraft.versus[idx][what] = null;
        if (!formDraft.versus[idx].picture && !formDraft.versus[idx].name) {
          formDraft.versus[idx] = null;
        }
        if (!formDraft.versus[0] && !formDraft.versus[1]) {
          formDraft.versus = null;
        }
      }
      const baseErr = versusBase && Array.isArray(versusBase.errors) ? versusBase.errors[idx] : null;
      if (baseErr) setBox(versusSideRefs[idx].status, 'error', [baseErr]);
      else setBox(versusSideRefs[idx].status, '', []);
      renderForm();
      return true;
    }

    function copyVersusToPlayer2() {
      if (!formDraft || baseLoading()) return false;
      const info = versusInfo(map, formDraft, { identity: Identity, slots: Slots });
      if (!info || !info.shown) return false;
      const p1 = formDraft.versus && formDraft.versus[0];
      if (!p1 || (!p1.picture && !p1.name)) return false;
      const p2Base = versusBase && Array.isArray(versusBase.sides) ? versusBase.sides[1] : null;
      const warnings = [];
      let copied = false;
      for (const what of ['picture', 'name']) {
        const src = p1[what];
        if (!src) continue;
        const p2PicId = what === 'picture' ? info.sides[1].pictureId : info.sides[1].nameId;
        if (!p2PicId) continue;
        const p2Palettes = p2Base && p2Base[what] ? p2Base[what].palettes : null;
        if (!p2Palettes) {
          setBox(versusSideRefs[1].status, 'error', ['Could not load the base versus colours for player 2.']);
          return false;
        }
        const chosenFit = src.fit || 'contain';
        let fitted;
        if (src.source && src.source.width && src.source.height && src.source.data) {
          fitted = fitVersusPicture(map, p2PicId, what, src.source, p2Palettes, {
            fit: chosenFit,
            screenAspect: true,
            identity: Identity
          });
        } else {
          const p1PicId = what === 'picture' ? info.sides[0].pictureId : info.sides[0].nameId;
          const p1Spec = findPicSpec(map, p1PicId);
          if (!p1Spec) continue;
          const p1Pal = src.palettes[primaryPaletteIndex(p1Spec)] || src.palettes[0];
          const rgba = decodeIndexedToRgba(src.indices, p1Pal, p1Spec.width, p1Spec.height);
          fitted = fitVersusPicture(map, p2PicId, what, { width: p1Spec.width, height: p1Spec.height, data: rgba }, p2Palettes, {
            fit: chosenFit,
            screenAspect: false,
            identity: Identity
          });
        }
        if (!formDraft.versus[1]) formDraft.versus[1] = { picture: null, name: null };
        formDraft.versus[1][what] = {
          indices: fitted.indices,
          palettes: fitted.palettes,
          preview: fitted.preview,
          fit: chosenFit,
          source: src.source ? { width: src.source.width, height: src.source.height, data: new Uint8ClampedArray(src.source.data) } : null,
          sourceSize: typeof src.sourceSize === 'number' ? src.sourceSize : null
        };
        for (let w = 0; w < fitted.warnings.length; w++) warnings.push(fitted.warnings[w]);
        copied = true;
      }
      if (!copied) return false;
      setBox(versusSideRefs[1].status, warnings.length ? 'warn' : '', warnings);
      renderForm();
      return true;
    }

    function saveForm() {
      if (!formDraft || baseLoading()) return false;
      const toStore = Object.assign({}, formDraft, {
        files: cleanFiles(formDraft.files),
        droppedFiles: [],
        versus: cleanVersus(formDraft.versus)
      });
      if (editingSlot !== null) {
        const idx = entries.findIndex(e => e.slot === editingSlot);
        if (idx >= 0) entries[idx] = toStore;
        else entries.push(toStore);
      } else {
        const slot = lowestFreeSlot(map, usedOnDisc, entries);
        if (slot === null) return false;
        toStore.slot = slot;
        entries.push(toStore);
      }
      formDraft = null;
      editingSlot = null;
      versusBase = null;
      versusBasePromise = null;
      renderForm();
      renderCards();
      onChange();
      return true;
    }

    function removeEntry(slot) {
      const idx = entries.findIndex(e => e.slot === slot);
      if (idx < 0) return false;
      entries.splice(idx, 1);
      if (editingSlot === slot) cancelForm();
      renderCards();
      onChange();
      return true;
    }

    function snapshotSaved(limitBytes) {
      const lim = typeof limitBytes === 'number' ? limitBytes : maxSavedBytes;
      return entries.map(e => serializeSavedEntry(e, lim));
    }

    function restoreSaved(savedList) {
      entries.length = 0;
      formDraft = null;
      editingSlot = null;
      panelNotice = '';
      if (!Array.isArray(savedList) || savedList.length === 0) {
        renderForm();
        renderCards();
        return 0;
      }
      const seenSlots = new Set();
      const allDropped = [];
      for (let i = 0; i < savedList.length; i++) {
        const item = deserializeSavedEntry(savedList[i], map, usedOnDisc, { identity: Identity, slots: Slots });
        if (!item || seenSlots.has(item.slot)) continue;
        seenSlots.add(item.slot);
        entries.push(item);
        if (item.droppedFiles && item.droppedFiles.length) {
          for (let d = 0; d < item.droppedFiles.length; d++) {
            if (!allDropped.includes(item.droppedFiles[d])) allDropped.push(item.droppedFiles[d]);
          }
        }
      }
      if (allDropped.length > 0) {
        panelNotice = 'Some costume files were not saved because they are over the size limit: ' + allDropped.join(', ') + '. Choose them again if you still want them.';
      }
      renderForm();
      renderCards();
      return entries.length;
    }

    function clear() {
      formSeq++;
      entries.length = 0;
      formDraft = null;
      editingSlot = null;
      versusBase = null;
      versusBasePromise = null;
      panelNotice = '';
      renderForm();
      renderCards();
    }

    function destroy() {
      formSeq++;
      entries.length = 0;
      formDraft = null;
      editingSlot = null;
      versusBase = null;
      versusBasePromise = null;
      clearEl(container);
    }

    // Wire events
    addBtn.addEventListener('click', () => { openAddForm(); });
    dancerSelect.addEventListener('change', () => { selectDancer(Number(dancerSelect.value)); });
    baseSelect.addEventListener('change', () => { selectBase(Number(baseSelect.value)); });
    portraitFileInput.addEventListener('change', () => {
      const list = portraitFileInput.files ? Array.from(portraitFileInput.files) : [];
      if (list.length > 0) replacePortrait(list[0], portraitFitSelect.value);
      portraitFileInput.value = '';
    });
    portraitFitSelect.addEventListener('change', () => { setPortraitFit(portraitFitSelect.value); });
    portraitResetBtn.addEventListener('click', () => { resetPortraitToBase(); });
    nameFileInput.addEventListener('change', () => {
      const list = nameFileInput.files ? Array.from(nameFileInput.files) : [];
      if (list.length > 0) replaceName(list[0], nameFitSelect.value);
      nameFileInput.value = '';
    });
    nameFitSelect.addEventListener('change', () => { setNameFit(nameFitSelect.value); });
    nameResetBtn.addEventListener('click', () => { resetNameToBase(); });
    versusCopyBtn.addEventListener('click', () => { copyVersusToPlayer2(); });
    saveFormBtn.addEventListener('click', () => { saveForm(); });
    cancelFormBtn.addEventListener('click', () => { cancelForm(); });

    renderForm();
    renderCards();

    return {
      getEntries: () => entries.slice(),
      getCount: () => entries.length,
      getQueueVariants: () => entries.slice().sort((a, b) => a.slot - b.slot).map(toQueueEntry),
      getFreeSlots: () => freeSlots(map, usedOnDisc, entries),
      getFormState: () => formDraft ? Object.assign({}, formDraft) : null,
      openAddForm,
      openEditForm,
      cancelForm,
      selectDancer,
      selectBase,
      replacePortrait,
      setPortraitFit,
      resetPortraitToBase,
      replaceName,
      setNameFit,
      resetNameToBase,
      setOwnFile,
      clearOwnFile,
      replaceVersus,
      setVersusFit,
      resetVersus,
      copyVersusToPlayer2,
      saveForm,
      removeEntry,
      snapshotSaved,
      restoreSaved,
      clear,
      destroy
    };
  }

  return {
    FIT_OPTIONS,
    FILE_FIELDS,
    FLAG_FIRST_GROOVE,
    FLAG1_MAX_NAME_HEIGHT,
    support,
    readUsedSlots,
    freeSlots,
    lowestFreeSlot,
    listDancers,
    findBase,
    versusInfo,
    makeLabel,
    makeBaseLabel,
    nameLimits,
    chooseNameSize,
    decodeIndexedToRgba,
    fitPortrait,
    fitName,
    loadBaseDefaults,
    applyBaseChange,
    toQueueEntry,
    serializeSavedEntry,
    deserializeSavedEntry,
    createPanel
  };
});
