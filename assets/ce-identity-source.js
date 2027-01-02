/*
 * Bust a Groove 2 Community Edition (CE) identity map loader, browser glyph
 * drawer, and song title letterer.
 *
 * Plain JS, UMD factory. Works in Node (CommonJS) and browsers (global
 * CeIdentitySource).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ce-identity.js'));
  } else {
    root.CeIdentitySource = factory(root.CeIdentity);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DefaultCeIdentity) {
  'use strict';

  const DEFAULT_BASE_URL = 'assets/ce-identity-maps/';
  const SUPERSAMPLE = 8;

  const REASONS = Object.freeze({
    NO_ENTRY:
      'Names and pictures can be changed on an unmodified original North American disc, or on an unmodified Community Edition disc of a version this site knows. This disc is another version or was already changed.',
    LOAD_FAILED:
      'The picture list could not be loaded. Check your connection and try again.',
    DAMAGED:
      'The picture list for this version is damaged. Please report it.',
  });

  const mapCache = new Map();

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  async function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
    throw new TypeError('Expected a Uint8Array, ArrayBuffer, or Blob.');
  }

  async function defaultSha256(input) {
    const bytes = await toUint8Array(input);
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      let hex = '';
      for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
      return hex;
    }
    if (typeof require === 'function') {
      return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    }
    throw new Error('SHA-256 is not available in this environment.');
  }

  function normalizeHash(h) {
    return typeof h === 'string' ? h.trim().toLowerCase() : '';
  }

  function normalizeBaseUrl(baseUrl) {
    if (baseUrl === undefined || baseUrl === null) return DEFAULT_BASE_URL;
    const s = String(baseUrl);
    if (!s.length || s.endsWith('/')) return s;
    return s + '/';
  }

  function isPlainFileName(name) {
    if (typeof name !== 'string') return false;
    const trimmed = name.trim();
    if (!trimmed.length || trimmed !== name) return false;
    if (name === '.' || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
    return true;
  }

  async function fetchJson(fetchFn, url) {
    let res;
    try {
      res = await fetchFn(url);
    } catch (_) {
      return { ok: false, data: null };
    }
    if (!res || !res.ok) return { ok: false, data: null };
    if (res.headers && typeof res.headers.get === 'function') {
      const ct = res.headers.get('content-type');
      if (typeof ct === 'string' && /\btext\/html\b/i.test(ct)) {
        return { ok: false, data: null };
      }
    }
    try {
      let data;
      if (typeof res.text === 'function') {
        const text = await res.text();
        if (typeof text !== 'string') return { ok: false, data: null };
        data = JSON.parse(text);
      } else if (typeof res.json === 'function') {
        data = await res.json();
      } else {
        return { ok: false, data: null };
      }
      return { ok: true, data };
    } catch (_) {
      return { ok: false, data: null };
    }
  }

  function clearMapCache() {
    mapCache.clear();
  }

  async function loadMap(options) {
    const opts = isPlainObject(options) ? options : {};
    const shaFn = typeof opts.sha256 === 'function' ? opts.sha256 : defaultSha256;
    const ceId = opts.ceIdentity || DefaultCeIdentity;
    const fetchFn =
      typeof opts.fetch === 'function'
        ? opts.fetch
        : (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null);

    let archHash = normalizeHash(opts.archiveSha);
    let exeHash = normalizeHash(opts.exeSha);
    if (!archHash && opts.archive !== undefined && opts.archive !== null) {
      archHash = normalizeHash(await shaFn(opts.archive));
    }
    if (!exeHash && opts.exe !== undefined && opts.exe !== null) {
      exeHash = normalizeHash(await shaFn(opts.exe));
    }
    if (!archHash || !exeHash) {
      return { map: null, reason: REASONS.NO_ENTRY };
    }

    if (mapCache.has(archHash)) {
      const cached = mapCache.get(archHash);
      if (cached && normalizeHash(cached.exe_sha256) === exeHash) {
        return { map: cached, reason: null };
      }
    }

    if (!fetchFn) {
      return { map: null, reason: REASONS.LOAD_FAILED };
    }

    const base = normalizeBaseUrl(opts.baseUrl);
    const indexRes = await fetchJson(fetchFn, base + 'index.json');
    if (!indexRes.ok) {
      return { map: null, reason: REASONS.LOAD_FAILED };
    }
    if (!isPlainObject(indexRes.data) || !Array.isArray(indexRes.data.maps)) {
      return { map: null, reason: REASONS.DAMAGED };
    }

    const entry = indexRes.data.maps.find(
      (m) =>
        isPlainObject(m) &&
        normalizeHash(m.archive_sha256) === archHash &&
        normalizeHash(m.exe_sha256) === exeHash
    );
    if (!entry) {
      return { map: null, reason: REASONS.NO_ENTRY };
    }

    if (!isPlainFileName(entry.file)) {
      return { map: null, reason: REASONS.DAMAGED };
    }

    const mapRes = await fetchJson(fetchFn, base + entry.file);
    if (!mapRes.ok) {
      return { map: null, reason: REASONS.LOAD_FAILED };
    }

    const map = mapRes.data;
    if (
      !isPlainObject(map) ||
      normalizeHash(map.archive_sha256) !== archHash ||
      normalizeHash(map.exe_sha256) !== exeHash
    ) {
      return { map: null, reason: REASONS.DAMAGED };
    }

    if (!ceId || typeof ceId.checkMap !== 'function') {
      return { map: null, reason: REASONS.DAMAGED };
    }

    let problems;
    try {
      problems = ceId.checkMap(map);
    } catch (_) {
      return { map: null, reason: REASONS.DAMAGED };
    }
    if (!Array.isArray(problems) || problems.length > 0) {
      return { map: null, reason: REASONS.DAMAGED };
    }

    mapCache.set(archHash, map);
    return { map, reason: null };
  }

  // ---- Browser glyph drawer ----

  function defaultCreateCanvas(w, h) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      throw new Error('Canvas creation requires document or options.createCanvas.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }

  function scanAlphaBounds(rgba, width, height) {
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (rgba[rowOff + x * 4 + 3] > 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return { minX, maxX, minY, maxY };
  }

  function medianNumber(arr, fallback) {
    if (!arr.length) return fallback;
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function measureHStem(rgba, width, minX, maxX, minY, maxY) {
    if (maxY < minY || maxX < minX) return 0;
    const h = maxY - minY + 1;
    const y0 = h >= SUPERSAMPLE * 3 ? minY + SUPERSAMPLE : minY;
    const y1 = h >= SUPERSAMPLE * 3 ? maxY - SUPERSAMPLE : maxY;
    const rowSums = [];
    for (let y = y0; y <= y1; y++) {
      const rowOff = y * width * 4;
      let sum = 0;
      for (let x = minX; x <= maxX; x++) {
        sum += rgba[rowOff + x * 4 + 3] / 255;
      }
      rowSums.push(sum);
    }
    const med = medianNumber(rowSums, 0);
    return med / (2 * SUPERSAMPLE);
  }

  function makeGlyphDrawer(options) {
    const opts = isPlainObject(options) ? options : {};
    const createCanvas = typeof opts.createCanvas === 'function' ? opts.createCanvas : defaultCreateCanvas;
    const fontFamily = typeof opts.fontFamily === 'string' && opts.fontFamily.trim()
      ? opts.fontFamily.trim()
      : 'sans-serif';
    const calibrationCache = new Map();

    function renderToCanvas(ch, fontSize, canvasW, canvasH, drawX, drawY) {
      const canvas = createCanvas(canvasW, canvasH);
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d');
      if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, canvasW, canvasH);
      ctx.font = `bold ${fontSize}px ${fontFamily}`;
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      ctx.fillText(ch, drawX, drawY);
      const img = ctx.getImageData(0, 0, canvasW, canvasH);
      return img.data;
    }

    function measureTextWidth(ch, fontSize, fallbackW) {
      const probe = createCanvas(16, 16);
      const ctx = probe.getContext('2d');
      ctx.font = `bold ${fontSize}px ${fontFamily}`;
      if (typeof ctx.measureText === 'function') {
        const m = ctx.measureText(ch);
        if (m && typeof m.width === 'number' && Number.isFinite(m.width) && m.width > 0) {
          return Math.ceil(m.width);
        }
      }
      return fallbackW;
    }

    function calibrate(rowHeight, capTop, baseline, stem) {
      const key = `${rowHeight}|${capTop}|${baseline}|${stem}`;
      if (calibrationCache.has(key)) return calibrationCache.get(key);

      const hiH = rowHeight * SUPERSAMPLE;
      const targetCapHi = Math.max(1, (baseline - capTop + 1) * SUPERSAMPLE);
      const baselineYHi = (baseline + 1) * SUPERSAMPLE;
      const padTop = Math.max(hiH, targetCapHi);
      const padBot = Math.max(hiH, targetCapHi);
      const canvasH = padTop + hiH + padBot;
      const originY = padTop + baselineYHi;
      const originX = Math.max(SUPERSAMPLE * 2, Math.ceil(targetCapHi * 0.5));

      const probeSize = Math.max(16, Math.round(targetCapHi * 1.4));
      const probeW = Math.max(hiH * 2, Math.ceil(targetCapHi * 3));
      const probeRgba = renderToCanvas('H', probeSize, probeW, canvasH, originX, originY);
      const probeBounds = scanAlphaBounds(probeRgba, probeW, canvasH);

      let fontSize = probeSize;
      let hRgba = probeRgba;
      let hBounds = probeBounds;
      let hCanvasW = probeW;

      if (probeBounds.maxY >= probeBounds.minY) {
        const measuredCap = probeBounds.maxY - probeBounds.minY + 1;
        if (measuredCap > 0 && measuredCap !== targetCapHi) {
          fontSize = probeSize * (targetCapHi / measuredCap);
          hCanvasW = Math.max(hiH * 2, Math.ceil(fontSize * 2) + originX * 2);
          hRgba = renderToCanvas('H', fontSize, hCanvasW, canvasH, originX, originY);
          hBounds = scanAlphaBounds(hRgba, hCanvasW, canvasH);
        }
      }

      const baselineShift =
        hBounds.maxY >= hBounds.minY ? originY - (hBounds.maxY + 1) : 0;
      const hStem = measureHStem(hRgba, hCanvasW, hBounds.minX, hBounds.maxX, hBounds.minY, hBounds.maxY);
      const boost =
        hStem > 0 && typeof stem === 'number' && Number.isFinite(stem) && stem > hStem
          ? stem / hStem
          : 1;

      const cal = {
        hiH,
        targetCapHi,
        baselineYHi,
        padTop,
        canvasH,
        originX,
        originY,
        fontSize,
        baselineShift,
        boost,
      };
      calibrationCache.set(key, cal);
      return cal;
    }

    return function drawGlyph(ch, metrics) {
      if (typeof ch !== 'string' || !ch.length) return null;
      const m = isPlainObject(metrics) ? metrics : {};
      const rowHeight = Number.isInteger(m.rowHeight) && m.rowHeight > 0 ? m.rowHeight : 16;
      const capTop = Number.isInteger(m.capTop) ? m.capTop : 0;
      const baseline = Number.isInteger(m.baseline) ? m.baseline : rowHeight - 1;
      const stem = typeof m.stem === 'number' && Number.isFinite(m.stem) ? m.stem : 1;

      const cal = calibrate(rowHeight, capTop, baseline, stem);
      const estW = measureTextWidth(ch, cal.fontSize, cal.targetCapHi * 2);
      const canvasW = Math.max(cal.hiH * 2, estW + cal.originX * 2 + SUPERSAMPLE * 4);
      const rgba = renderToCanvas(ch, cal.fontSize, canvasW, cal.canvasH, cal.originX, cal.originY + cal.baselineShift);
      const bounds = scanAlphaBounds(rgba, canvasW, cal.canvasH);
      if (bounds.maxX < bounds.minX || bounds.maxY < bounds.minY) return null;

      const squeeze = bounds.minY < cal.padTop && cal.baselineYHi > 0;
      const availAbove = cal.baselineYHi;
      const actualAbove = cal.originY - bounds.minY;
      const scaleY = squeeze && actualAbove > availAbove ? availAbove / actualAbove : 1;

      const tx0 = Math.floor(bounds.minX / SUPERSAMPLE);
      const tx1 = Math.floor(bounds.maxX / SUPERSAMPLE);
      const rawW = tx1 - tx0 + 1;
      if (rawW <= 0) return null;

      const rawData = new Uint8Array(rawW * rowHeight);
      const inv255 = 1 / 255;

      function sampleSubpixel(sx, subY) {
        if (sx < 0 || sx >= canvasW) return 0;
        if (scaleY < 1 && subY < cal.baselineYHi) {
          const sy0 = cal.originY - (cal.baselineYHi - subY) / scaleY;
          const sy1 = cal.originY - (cal.baselineYHi - (subY + 1)) / scaleY;
          const iy0 = Math.max(0, Math.floor(sy0));
          const iy1 = Math.min(cal.canvasH - 1, Math.ceil(sy1) - 1);
          const span = sy1 - sy0;
          if (span <= 0 || iy1 < iy0) return 0;
          let acc = 0;
          for (let iy = iy0; iy <= iy1; iy++) {
            const w = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
            if (w > 0) acc += rgba[(iy * canvasW + sx) * 4 + 3] * inv255 * w;
          }
          return acc / span;
        }
        const sy = cal.padTop + subY;
        if (sy < 0 || sy >= cal.canvasH) return 0;
        return rgba[(sy * canvasW + sx) * 4 + 3] * inv255;
      }

      for (let ty = 0; ty < rowHeight; ty++) {
        const subY0 = ty * SUPERSAMPLE;
        const dstRow = ty * rawW;
        for (let tx = 0; tx < rawW; tx++) {
          const sx0 = (tx0 + tx) * SUPERSAMPLE;
          let sum = 0;
          for (let dy = 0; dy < SUPERSAMPLE; dy++) {
            const subY = subY0 + dy;
            for (let dx = 0; dx < SUPERSAMPLE; dx++) {
              sum += sampleSubpixel(sx0 + dx, subY);
            }
          }
          let cov = sum / (SUPERSAMPLE * SUPERSAMPLE);
          if (cov > 0 && cal.boost > 1) cov = Math.min(1, cov * cal.boost);
          rawData[dstRow + tx] = Math.min(15, Math.max(0, Math.round(cov * 15)));
        }
      }

      let left = rawW;
      let right = -1;
      for (let y = 0; y < rowHeight; y++) {
        const row = y * rawW;
        for (let x = 0; x < rawW; x++) {
          if (rawData[row + x] !== 0) {
            if (x < left) left = x;
            if (x > right) right = x;
          }
        }
      }
      if (right < left) return null;

      const trimmedW = right - left + 1;
      if (trimmedW === rawW) return { width: rawW, data: rawData };
      const data = new Uint8Array(trimmedW * rowHeight);
      for (let y = 0; y < rowHeight; y++) {
        const sRow = y * rawW + left;
        const dRow = y * trimmedW;
        for (let x = 0; x < trimmedW; x++) data[dRow + x] = rawData[sRow + x];
      }
      return { width: trimmedW, data };
    };
  }

  // ---- Title lettering ----

  function normalizeTitleText(text) {
    if (typeof text !== 'string') return '';
    return text
      .normalize('NFC')
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
      .replace(/[\u2012\u2013\u2014\u2015\u2212]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripTrailingBrackets(s) {
    return s.replace(/(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]))+$/, '').trim();
  }

  function stripTrailingFeat(s) {
    return s.replace(/(?:,\s*|\s+)(?:feat\.?|ft\.?)(?:\s+.*)?$/i, '').trim();
  }

  function stripArtistPrefix(s) {
    const idx = s.indexOf(' - ');
    if (idx <= 0) return s;
    const rest = s.slice(idx + 3).trim();
    return rest.length ? rest : s;
  }

  function extractMissingChars(err) {
    if (err && Array.isArray(err.missing) && err.missing.length > 0) {
      return err.missing.slice();
    }
    if (err && typeof err.message === 'string') {
      const m = err.message.match(/Missing letters[^:]*:\s*(.+?)\.?\s*$/i);
      if (m && m[1]) {
        return m[1].split(/,\s*/).filter(Boolean);
      }
    }
    return null;
  }

  function isTooWideError(err) {
    if (!err) return false;
    if (err.code === 'TOO_WIDE') return true;
    const msg = typeof err.message === 'string' ? err.message : '';
    return /texels wide|too wide|too long|condensing|maxWidth/i.test(msg);
  }

  function estimateTitleLetters(room) {
    if (typeof room !== 'number' || !Number.isFinite(room) || room <= 0) return 0;
    return Math.max(1, Math.floor(room / 8));
  }

  function letterTitle(text, options) {
    const opts = isPlainObject(options) ? options : {};
    const ceId = opts.ceIdentity || DefaultCeIdentity;
    const normalized = normalizeTitleText(text);
    if (!normalized.length) {
      throw new Error('Type a title first.');
    }

    const hasRoom = typeof opts.room === 'number' && Number.isFinite(opts.room);
    let limit = opts.maxWidth !== undefined && opts.maxWidth !== null ? opts.maxWidth : null;
    if (hasRoom) {
      limit = limit !== null ? Math.min(limit, opts.room) : opts.room;
    }
    if (hasRoom && limit <= 0) {
      throw new Error('This disc has no room for a new title here.');
    }

    const renderOpts = { map: opts.map, titles: opts.titles };
    if (opts.drawGlyph !== undefined) renderOpts.drawGlyph = opts.drawGlyph;
    if (limit !== null) renderOpts.maxWidth = limit;

    const candidates = [normalized];
    let cur = normalized;
    const steps = [stripTrailingBrackets, stripTrailingFeat, stripArtistPrefix];
    for (const step of steps) {
      const next = step(cur);
      if (next && next !== cur) {
        cur = next;
        candidates.push(cur);
      }
    }

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      try {
        const res = ceId.renderTitle(candidate, renderOpts);
        const warnings = [];
        if (i > 0) warnings.push(`The title was shortened to "${candidate}" to fit.`);
        if (typeof res.scale === 'number' && res.scale < 1) {
          warnings.push('The title was made narrower to fit.');
        }
        const drawn = Array.isArray(res.drawn) ? res.drawn.slice() : [];
        return {
          width: res.width,
          indices: res.indices,
          text: candidate,
          drawn,
          warnings,
        };
      } catch (err) {
        const missing = extractMissingChars(err);
        if (missing) {
          const outErr = new Error(`The game cannot show these characters: ${missing.join(', ')}`);
          outErr.missing = missing;
          throw outErr;
        }
        if (isTooWideError(err)) {
          continue;
        }
        throw err;
      }
    }

    if (hasRoom) {
      const n = estimateTitleLetters(limit);
      throw new Error(`This title is too long for the room on this disc. Use at most about ${n} letters.`);
    }
    throw new Error('This title is too long for the game. Use a shorter one.');
  }

  function songTitleEdits(songs, taken, context) {
    const titles = [];
    const warnings = [];
    const list = Array.isArray(songs) ? songs : [];
    const takenSet = taken instanceof Set ? taken : (Array.isArray(taken) ? new Set(taken) : null);
    const ctx = isPlainObject(context) ? context : {};
    const ceId = ctx.ceIdentity || DefaultCeIdentity;

    const eligible = [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!isPlainObject(entry)) continue;
      const track = entry.song;
      if (!Number.isInteger(track)) continue;
      if (takenSet && takenSet.has(track)) continue;
      if (typeof entry.title !== 'string' || !entry.title.trim()) continue;
      eligible.push({ orderIdx: i, entry, track });
    }

    const canUseRoom = ceId && typeof ceId.titleRoom === 'function' &&
      isPlainObject(ctx.map) && isPlainObject(ctx.map.titles) && Array.isArray(ctx.titles);

    if (!canUseRoom) {
      for (const { entry, track } of eligible) {
        let callCtx = ctx;
        if (ctx.maxWidth === undefined && Array.isArray(ctx.titles)) {
          const existing = ctx.titles.find((t) => t && t.track === track);
          if (existing && Number.isInteger(existing.maxWidth) && existing.maxWidth > 0) {
            callCtx = { ...ctx, maxWidth: existing.maxWidth };
          }
        }
        try {
          const res = letterTitle(entry.title, callCtx);
          titles.push({ track, width: res.width, indices: res.indices, text: res.text });
          if (Array.isArray(res.warnings) && res.warnings.length > 0) {
            for (const w of res.warnings) warnings.push(w);
          }
        } catch (err) {
          const reason = err && typeof err.message === 'string' ? err.message : String(err);
          warnings.push(`The title of "${entry.title}" was not changed: ${reason}`);
        }
      }
      return { titles, warnings };
    }

    const acceptedEdits = Array.isArray(ctx.edits) ? ctx.edits.slice() : [];
    const probeCtx = { ...ctx };
    delete probeCtx.room;
    delete probeCtx.edits;
    const measured = eligible.map((item) => {
      let naturalWidth = Infinity;
      try {
        const probe = letterTitle(item.entry.title, probeCtx);
        if (probe && Number.isInteger(probe.width)) naturalWidth = probe.width;
      } catch (_) {}
      return { ...item, naturalWidth };
    });
    const order = measured.slice().sort((a, b) => (a.naturalWidth - b.naturalWidth) || (a.orderIdx - b.orderIdx));

    const byOrder = new Map();
    for (const item of order) {
      const { orderIdx, entry, track } = item;
      const room = ceId.titleRoom(ctx.map, ctx.titles, acceptedEdits, track);
      const callCtx = { ...ctx, room };
      try {
        const res = letterTitle(entry.title, callCtx);
        const edit = { track, width: res.width, indices: res.indices, text: res.text };
        acceptedEdits.push(edit);
        byOrder.set(orderIdx, { edit, warnings: Array.isArray(res.warnings) ? res.warnings : [] });
      } catch (err) {
        const reason = err && typeof err.message === 'string' ? err.message : String(err);
        byOrder.set(orderIdx, { edit: null, warnings: [`The title of "${entry.title}" was not changed: ${reason}`] });
      }
    }

    for (const item of eligible) {
      const r = byOrder.get(item.orderIdx);
      if (!r) continue;
      if (r.edit) titles.push(r.edit);
      for (const w of r.warnings) warnings.push(w);
    }

    return { titles, warnings };
  }

  return {
    DEFAULT_BASE_URL,
    REASONS,
    clearMapCache,
    loadMap,
    makeGlyphDrawer,
    estimateTitleLetters,
    letterTitle,
    songTitleEdits,
  };
});
