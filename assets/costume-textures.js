/* Browser-safe costume texture encoder ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeTextures = api;
})(globalThis, function () {
  'use strict';

  const MAT_RE = /^(tex|dtex|col)(?:_s(\d+)_p(\d+))?(_semi)?$/;
  const PAGE_SIZE = 256;

  function isIntInRange(v, min, max) {
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  }

  function toUint8View(input, label) {
    if (input instanceof Uint8Array || input instanceof Uint8ClampedArray) {
      return input;
    }
    if (input instanceof ArrayBuffer) {
      return new Uint8Array(input);
    }
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error(`${label} must be a Uint8Array, Uint8ClampedArray, or ArrayBuffer`);
  }

  function normaliseImage(img, label) {
    if (!img || typeof img !== 'object') {
      throw new Error(`${label} must be an {data, width, height} RGBA object`);
    }
    const width = img.width;
    const height = img.height;
    if (!isIntInRange(width, 1, 65535) || !isIntInRange(height, 1, 65535)) {
      throw new Error(`${label} must have positive integer width and height`);
    }
    const data = toUint8View(img.data, `${label}.data`);
    const expected = width * height * 4;
    if (data.length !== expected) {
      throw new Error(`${label}.data length ${data.length} does not match ${width}x${height}x4 (${expected})`);
    }
    return {data, width, height};
  }

  function normaliseIdx(idx, label) {
    if (idx instanceof Uint8Array) {
      if (idx.length === PAGE_SIZE * PAGE_SIZE) {
        return {data: idx, width: PAGE_SIZE, height: PAGE_SIZE};
      }
      throw new Error(`${label} flat Uint8Array must have length ${PAGE_SIZE * PAGE_SIZE}, or pass {data, width, height}`);
    }
    if (idx && typeof idx === 'object') {
      const buf = idx.data !== undefined ? idx.data : idx.idx;
      const width = idx.width;
      const height = idx.height;
      if (!(buf instanceof Uint8Array)) {
        throw new Error(`${label}.data must be a Uint8Array`);
      }
      if (!isIntInRange(width, 1, 65535) || !isIntInRange(height, 1, 65535)) {
        throw new Error(`${label} must have positive integer width and height`);
      }
      if (buf.length !== width * height) {
        throw new Error(`${label}.data length ${buf.length} does not match ${width}x${height}`);
      }
      return {data: buf, width, height};
    }
    throw new Error(`${label} must be a Uint8Array or {data, width, height}`);
  }

  function normalisePal(pal, label) {
    if (pal instanceof Uint16Array) {
      if (pal.length === 0 || pal.length % 16 !== 0) {
        throw new Error(`${label} flat Uint16Array length must be a positive multiple of 16`);
      }
      return {data: pal, rows: pal.length / 16, cols: 16};
    }
    if (pal && typeof pal === 'object') {
      const buf = pal.data !== undefined ? pal.data : (pal.pal !== undefined ? pal.pal : pal.clut);
      const rows = pal.rows !== undefined ? pal.rows : pal.clutRows;
      const cols = pal.cols !== undefined ? pal.cols : (pal.clutCols !== undefined ? pal.clutCols : 16);
      if (!(buf instanceof Uint16Array)) {
        throw new Error(`${label}.data must be a Uint16Array`);
      }
      if (!isIntInRange(rows, 1, 65535) || !isIntInRange(cols, 1, 65535)) {
        throw new Error(`${label} must have positive integer rows and cols`);
      }
      if (buf.length !== rows * cols) {
        throw new Error(`${label}.data length ${buf.length} does not match ${rows}x${cols}`);
      }
      return {data: buf, rows, cols};
    }
    throw new Error(`${label} must be a Uint16Array or {data, rows, cols}`);
  }

  function normaliseTim(tim, slot) {
    if (!tim || typeof tim !== 'object') {
      throw new Error(`costume.tims[${slot}] must be an object`);
    }
    const bpp = tim.bpp === undefined ? 0 : tim.bpp;
    if (!isIntInRange(bpp, 0, 7)) {
      throw new Error(`costume.tims[${slot}].bpp must be an integer 0..7`);
    }
    const idx = normaliseIdx({data: tim.idx, width: tim.width, height: tim.height}, `costume.tims[${slot}].idx`);
    let clut = null;
    if (bpp === 0 || bpp === 1) {
      const cols = tim.clutCols !== undefined ? tim.clutCols : (bpp === 0 ? 16 : 256);
      if (!(tim.clut instanceof Uint16Array)) {
        throw new Error(`costume.tims[${slot}].clut must be a Uint16Array`);
      }
      const rows = tim.clutRows !== undefined ? tim.clutRows : (tim.clut.length / cols);
      if (!isIntInRange(rows, 1, 65535) || !isIntInRange(cols, 1, 65535) || tim.clut.length !== rows * cols) {
        throw new Error(`costume.tims[${slot}].clut length ${tim.clut.length} does not match ${rows}x${cols}`);
      }
      clut = {data: tim.clut, rows, cols};
    }
    return {bpp, idx, clut};
  }

  /**
   * Convert an RGBA tuple [r, g, b, a] (0..255) to a PS1 15-bit TIM colour (uint16).
   * Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:c15.
   */
  function c15(rgba, semi) {
    if (!rgba || typeof rgba.length !== 'number' || rgba.length !== 4) {
      throw new Error('rgba must be an array-like of 4 numbers [r, g, b, a]');
    }
    const r = rgba[0];
    const g = rgba[1];
    const b = rgba[2];
    const a = rgba[3];
    if (
      typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 255 ||
      typeof g !== 'number' || !Number.isFinite(g) || g < 0 || g > 255 ||
      typeof b !== 'number' || !Number.isFinite(b) || b < 0 || b > 255 ||
      typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 255
    ) {
      throw new Error(`rgba components must be finite numbers in 0..255, got [${r}, ${g}, ${b}, ${a}]`);
    }
    const ri = Math.trunc(r);
    const gi = Math.trunc(g);
    const bi = Math.trunc(b);
    const ai = Math.trunc(a);
    if (ai < 64) {
      return 0x0000;
    }
    let v = (ri >> 3) | ((gi >> 3) << 5) | ((bi >> 3) << 10);
    if (semi && ai < 192) {
      v |= 0x8000;
    } else if (v === 0) {
      v = !semi ? 0x8000 : 0x0421;
    }
    return v >>> 0;
  }

  /**
   * Equal as drawn: for opaque palettes the STP bit (15) does not matter,
   * but 0x0000 (not drawn) does. Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:same_colour.
   */
  function sameColour(a, b, semi) {
    if (!isIntInRange(a, 0, 0xffff) || !isIntInRange(b, 0, 0xffff)) {
      throw new Error(`colours must be 16-bit unsigned integers, got (${a}, ${b})`);
    }
    if (semi) {
      return a === b;
    }
    return (a === 0) === (b === 0) && (a & 0x7fff) === (b & 0x7fff);
  }

  /**
   * Squared RGB555 distance between two 15-bit PS1 colours, with 1e6 penalty
   * when transparency/STP state differs. Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:colour_cost.
   */
  function colourCost(a, b, semi) {
    if (sameColour(a, b, semi)) {
      return 0.0;
    }
    if ((a === 0) !== (b === 0) || (semi && ((a >>> 15) & 1) !== ((b >>> 15) & 1))) {
      return 1e6;
    }
    const dr = (a & 31) - (b & 31);
    const dg = ((a >>> 5) & 31) - ((b >>> 5) & 31);
    const db = ((a >>> 10) & 31) - ((b >>> 10) & 31);
    return dr * dr + dg * dg + db * db;
  }

  /**
   * Decode a parsed TIM + palette row to a 256x256 RGBA image (zero-padded).
   * Matches bust-a-groove-2-ce-dev tools/bag2gltf.py:tim_png pixel output without PNG encoding.
   */
  function timToRgba256(tim, row, semi) {
    const out = new Uint8Array(PAGE_SIZE * PAGE_SIZE * 4);
    const h = Math.min(tim.idx.height, PAGE_SIZE);
    const w = Math.min(tim.idx.width, PAGE_SIZE);
    const idxData = tim.idx.data;
    const idxStride = tim.idx.width;

    if (tim.bpp === 0 || tim.bpp === 1) {
      const clampedRow = Math.min(row, tim.clut.rows - 1);
      const cols = tim.clut.cols;
      const clutOff = clampedRow * cols;
      const palRgba = new Uint8Array(cols * 4);
      for (let i = 0; i < cols; i++) {
        const c = tim.clut.data[clutOff + i];
        const r = (c & 31) << 3;
        const g = ((c >>> 5) & 31) << 3;
        const b = ((c >>> 10) & 31) << 3;
        const a = c === 0 ? 0 : (semi && (c & 0x8000) !== 0 ? 128 : 255);
        palRgba[i * 4] = r | (r >>> 5);
        palRgba[i * 4 + 1] = g | (g >>> 5);
        palRgba[i * 4 + 2] = b | (b >>> 5);
        palRgba[i * 4 + 3] = a;
      }
      for (let y = 0; y < h; y++) {
        const srcRow = y * idxStride;
        const dstRow = y * PAGE_SIZE * 4;
        for (let x = 0; x < w; x++) {
          const p = idxData[srcRow + x] * 4;
          const d = dstRow + x * 4;
          out[d] = palRgba[p];
          out[d + 1] = palRgba[p + 1];
          out[d + 2] = palRgba[p + 2];
          out[d + 3] = palRgba[p + 3];
        }
      }
    } else {
      throw new Error(`unsupported TIM bpp ${tim.bpp}: only 4-bit and 8-bit indexed TIMs are supported`);
    }
    return {data: out, width: PAGE_SIZE, height: PAGE_SIZE};
  }

  function imagesEqual(a, b) {
    if (a.width !== b.width || a.height !== b.height) return false;
    const ad = a.data;
    const bd = b.data;
    if (ad.length !== bd.length) return false;
    for (let i = 0; i < ad.length; i++) {
      if (ad[i] !== bd[i]) return false;
    }
    return true;
  }

  /**
   * Scanline polygon rasteriser on a 256x256 1-byte mask, matching Pillow 12.3.0's
   * ImageDraw.Draw(mask).polygon(pts, fill=1, outline=1) (where outline == fill
   * runs only the filled polygon_generic / ImagingDrawPolygon path in Draw.c).
   */
  function rasterisePolygon(mask, pts) {
    const count = pts.length;
    if (count <= 0) return;

    const f32 = Math.fround;
    const roundf = v => (v >= 0 ? Math.floor(v + 0.5) : -Math.floor(-v + 0.5));
    const edgeX = (edge, y) => f32(f32((y - edge.y0) * edge.dx) + edge.x0);
    const edges = [];

    function addEdge(x0, y0, x1, y1, checkMerge, prevX, prevY) {
      if (checkMerge && y0 === y1 && prevY === y0) {
        if (x1 > x0 && prevX < x0) {
          edges[edges.length - 1].xmax = x1;
          return;
        } else if (x1 < x0 && prevX > x0) {
          edges[edges.length - 1].xmin = x1;
          return;
        }
      }
      const xmin = x0 < x1 ? x0 : x1;
      const xmax = x0 < x1 ? x1 : x0;
      const ymin = y0 < y1 ? y0 : y1;
      const ymax = y0 < y1 ? y1 : y0;
      const dx = y0 === y1 ? 0 : f32(f32(x1 - x0) / f32(y1 - y0));
      edges.push({x0, y0, x1, y1, xmin, ymin, xmax, ymax, dx});
    }

    for (let i = 0; i < count - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const prev = i > 0 ? pts[i - 1] : null;
      addEdge(p0[0], p0[1], p1[0], p1[1], i > 0, prev ? prev[0] : 0, prev ? prev[1] : 0);
    }
    const pLast = pts[count - 1];
    const pFirst = pts[0];
    if (pLast[0] !== pFirst[0] || pLast[1] !== pFirst[1]) {
      addEdge(pLast[0], pLast[1], pFirst[0], pFirst[1], false, 0, 0);
    }

    if (edges.length === 0) return;

    let ymin = PAGE_SIZE - 1;
    let ymax = 0;
    const e = [];
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      if (edge.ymin < ymin) ymin = edge.ymin;
      if (edge.ymax > ymax) ymax = edge.ymax;
      if (edge.ymin === edge.ymax) {
        const y = edge.ymin;
        if (y >= 0 && y < PAGE_SIZE) {
          const xa = edge.xmin < 0 ? 0 : edge.xmin;
          const xb = edge.xmax >= PAGE_SIZE ? PAGE_SIZE - 1 : edge.xmax;
          if (xa <= xb) {
            const rowOff = y * PAGE_SIZE;
            for (let x = xa; x <= xb; x++) mask[rowOff + x] = 1;
          }
        }
      } else {
        e.push(edge);
      }
    }

    if (ymin < 0) ymin = 0;
    if (ymax > PAGE_SIZE) ymax = PAGE_SIZE;
    const k = e.length;
    if (k === 0 || ymin > ymax) return;

    const xx = new Float32Array(2 * k);

    for (let y = ymin; y <= ymax; y++) {
      let j = 0;
      for (let i = 0; i < k; i++) {
        const edge = e[i];
        if (edge.ymin <= y && y <= edge.ymax) {
          let x = edgeX(edge, y);
          if (y === edge.ymax && y < ymax) {
            xx[j++] = x;
          } else if ((y === edge.ymin || y === edge.ymax) && edge.dx !== 0) {
            // Pull a shared corner towards the next row, so that thin polygons stay connected.
            const next = y === edge.ymax ? y - 1 : y + 1;
            for (let n = 0; n < i; n++) {
              const other = e[n];
              if ((y !== other.ymin && y !== other.ymax) || other.dx === 0) continue;
              if (roundf(x) !== roundf(edgeX(other, y))) continue;
              if (next < other.ymin || next > other.ymax) continue;
              const a = edgeX(edge, next);
              const b = edgeX(other, next);
              if (x > f32(a + 1) && x > f32(b + 1)) {
                x = roundf(Math.max(a, b)) + 1;
              } else if (x < f32(a - 1) && x < f32(b - 1)) {
                x = roundf(Math.min(a, b)) - 1;
              }
              break;
            }
          }
          xx[j++] = x;
        }
      }
      if (j <= 1 || y < 0 || y >= PAGE_SIZE) continue;

      const slice = xx.subarray(0, j);
      slice.sort();

      const rowOff = y * PAGE_SIZE;
      for (let m = 0; m + 1 < j; m += 2) {
        const x0f = slice[m];
        const x1f = slice[m + 1];
        const x1i = x1f >= 0 ? Math.ceil(f32(x1f - 0.5)) : -Math.ceil(Math.abs(x1f) - 0.5);
        const x0i = x0f >= 0 ? Math.trunc(f32(x0f + 0.5)) : -Math.trunc(Math.abs(x0f) + 0.5);
        if (x0i >= PAGE_SIZE || x1i < 0) continue;
        const xa = x0i < 0 ? 0 : x0i;
        const xb = x1i >= PAGE_SIZE ? PAGE_SIZE - 1 : x1i;
        for (let x = xa; x <= xb; x++) mask[rowOff + x] = 1;
      }
    }
  }

  function parseSigEntries(sig, width, height, palRows) {
    const entries = [];
    const parseWant = (want, pixLabel) => {
      const pairs = [];
      if (want instanceof Map) {
        for (const [r, c] of want.entries()) {
          if (!isIntInRange(r, 0, palRows - 1)) {
            throw new Error(`sig[${pixLabel}] palette row ${r} out of range 0..${palRows - 1}`);
          }
          if (!isIntInRange(c, 0, 0xffff)) {
            throw new Error(`sig[${pixLabel}][${r}] colour ${c} must be uint16`);
          }
          pairs.push([r, c]);
        }
      } else if (want && typeof want === 'object' && !Array.isArray(want)) {
        for (const rk of Object.keys(want)) {
          const r = Number(rk);
          const c = want[rk];
          if (!isIntInRange(r, 0, palRows - 1)) {
            throw new Error(`sig[${pixLabel}] palette row ${rk} out of range 0..${palRows - 1}`);
          }
          if (!isIntInRange(c, 0, 0xffff)) {
            throw new Error(`sig[${pixLabel}][${rk}] colour ${c} must be uint16`);
          }
          pairs.push([r, c]);
        }
      } else {
        throw new Error(`sig[${pixLabel}] must be a Map or plain object of {row: c15}`);
      }
      return pairs;
    };

    const parseKey = (key) => {
      if (typeof key === 'number') {
        if (!isIntInRange(key, 0, width * height - 1)) {
          throw new Error(`sig pixel index ${key} out of range 0..${width * height - 1}`);
        }
        return key;
      }
      if (typeof key === 'string') {
        const m = /^(\d+),(\d+)$/.exec(key);
        if (!m) {
          throw new Error(`sig key "${key}" must be "y,x" or a flat pixel index`);
        }
        const y = Number(m[1]);
        const x = Number(m[2]);
        if (y >= height || x >= width) {
          throw new Error(`sig pixel (${y}, ${x}) out of bounds for ${width}x${height}`);
        }
        return y * width + x;
      }
      throw new Error(`unsupported sig key: ${String(key)}`);
    };

    if (sig instanceof Map) {
      for (const [k, want] of sig.entries()) {
        const p = parseKey(k);
        entries.push([p, parseWant(want, String(k))]);
      }
    } else if (Array.isArray(sig)) {
      for (let i = 0; i < sig.length; i++) {
        const item = sig[i];
        if (!Array.isArray(item) || item.length !== 3) {
          throw new Error(`sig[${i}] must be [y, x, want]`);
        }
        const [y, x, want] = item;
        if (!isIntInRange(y, 0, height - 1) || !isIntInRange(x, 0, width - 1)) {
          throw new Error(`sig[${i}] pixel (${y}, ${x}) out of bounds for ${width}x${height}`);
        }
        entries.push([y * width + x, parseWant(want, `${y},${x}`)]);
      }
    } else if (sig && typeof sig === 'object') {
      for (const k of Object.keys(sig)) {
        const p = parseKey(k);
        entries.push([p, parseWant(sig[k], k)]);
      }
    } else {
      throw new Error('sig must be a Map, plain object, or array of [y, x, want]');
    }
    return entries;
  }

  /**
   * Assign 4-bit palette indices and update palette rows for changed pixels.
   * Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:assign_indices.
   *
   * @param {Uint8Array|{data:Uint8Array,width:number,height:number}} idx0
   * @param {Uint16Array|{data:Uint16Array,rows:number,cols?:number}} pal0
   * @param {Map|Object|Array} sig - pixel -> {row: c15}
   * @param {Set<number>|number[]} [semiRows]
   * @returns {{idx:Uint8Array, width:number, height:number, pal:Uint16Array, rows:number, cols:number, report:string}}
   */
  function assignIndices(idx0, pal0, sig, semiRows) {
    const nIdx = normaliseIdx(idx0, 'idx0');
    const nPal = normalisePal(pal0, 'pal0');
    if (nPal.cols !== 16) {
      throw new Error(`assignIndices requires a 16-entry palette per row, got ${nPal.cols}`);
    }

    const semiSet = new Set();
    if (semiRows !== undefined && semiRows !== null) {
      if (semiRows instanceof Set || Array.isArray(semiRows)) {
        for (const r of semiRows) {
          if (!isIntInRange(r, 0, nPal.rows - 1)) {
            throw new Error(`semiRows entry ${r} out of range 0..${nPal.rows - 1}`);
          }
          semiSet.add(r);
        }
      } else {
        throw new Error('semiRows must be a Set or Array of palette row indices');
      }
    }

    const sigEntries = parseSigEntries(sig, nIdx.width, nIdx.height, nPal.rows);
    const idx = new Uint8Array(nIdx.data);
    const pal = new Uint16Array(nPal.data);

    // need[k] = Map<row, c15> for palette index k in 0..15
    const need = Array.from({length: 16}, () => new Map());
    // changed = Map<canonicalKey, {want: [row, c15][], pixels: number[]}>
    const changed = new Map();

    for (let i = 0; i < sigEntries.length; i++) {
      const p = sigEntries[i][0];
      const wantPairs = sigEntries[i][1];
      const k = nIdx.data[p];
      if (k > 15) {
        throw new Error(`idx0 pixel ${p} has value ${k}, expected 0..15`);
      }

      let allSame = true;
      for (let j = 0; j < wantPairs.length; j++) {
        const r = wantPairs[j][0];
        const c = wantPairs[j][1];
        if (!sameColour(c, nPal.data[r * 16 + k], semiSet.has(r))) {
          allSame = false;
          break;
        }
      }

      if (allSame) {
        for (let j = 0; j < wantPairs.length; j++) {
          const r = wantPairs[j][0];
          need[k].set(r, nPal.data[r * 16 + k]);
        }
      } else {
        const sortedWant = wantPairs.slice().sort((a, b) => a[0] - b[0]);
        let key = '';
        for (let j = 0; j < sortedWant.length; j++) {
          if (j > 0) key += '|';
          key += `${sortedWant[j][0]}:${sortedWant[j][1]}`;
        }
        let group = changed.get(key);
        if (!group) {
          group = {want: sortedWant, pixels: []};
          changed.set(key, group);
        }
        group.pixels.push(p);
      }
    }

    // Stable sort by pixel count descending (matches Python sorted(..., key=lambda kv: -len(kv[1]))).
    const groups = Array.from(changed.values());
    groups.sort((a, b) => b.pixels.length - a.pixels.length);

    let approx = 0;
    let totalChanged = 0;
    const oldCounts = new Int32Array(16);

    for (let gi = 0; gi < groups.length; gi++) {
      const {want, pixels} = groups[gi];
      totalChanged += pixels.length;

      // Match CPython's max(set(olds), key=olds.count) tie-breaking order for ints 0..15.
      oldCounts.fill(0);
      let tableSize = 8;
      let table = new Int8Array(8).fill(-1);
      let used = 0;
      for (let pi = 0; pi < pixels.length; pi++) {
        const k = nIdx.data[pixels[pi]];
        oldCounts[k]++;
        if (tableSize === 32) {
          table[k] = k;
        } else {
          let i = k & 7;
          let perturb = k;
          while (true) {
            const entry = table[i];
            if (entry === -1) {
              table[i] = k;
              used++;
              if (used * 5 >= 21) {
                const next = new Int8Array(32).fill(-1);
                for (let ti = 0; ti < 8; ti++) {
                  if (table[ti] !== -1) next[table[ti]] = table[ti];
                }
                table = next;
                tableSize = 32;
              }
              break;
            }
            if (entry === k) break;
            perturb >>>= 5;
            i = (i * 5 + 1 + perturb) & 7;
          }
        }
      }
      let prefer = 0;
      let bestOldCount = -1;
      for (let ti = 0; ti < tableSize; ti++) {
        const k = table[ti];
        if (k !== -1 && oldCounts[k] > bestOldCount) {
          bestOldCount = oldCounts[k];
          prefer = k;
        }
      }

      const cands = [];
      for (let k = 0; k < 16; k++) {
        let fits = true;
        const nk = need[k];
        for (let wi = 0; wi < want.length; wi++) {
          const r = want[wi][0];
          const c = want[wi][1];
          if (nk.has(r) && !sameColour(nk.get(r), c, semiSet.has(r))) {
            fits = false;
            break;
          }
        }
        if (fits) cands.push(k);
      }

      let chosen;
      if (cands.length > 0) {
        if (cands.includes(prefer)) {
          chosen = prefer;
        } else {
          chosen = cands[0];
          let bestOverlap = -1;
          for (let ci = 0; ci < cands.length; ci++) {
            const k = cands[ci];
            const nk = need[k];
            let overlap = 0;
            for (let wi = 0; wi < want.length; wi++) {
              if (nk.has(want[wi][0])) overlap++;
            }
            if (overlap > bestOverlap) {
              bestOverlap = overlap;
              chosen = k;
            }
          }
        }
      } else {
        chosen = 0;
        let bestCost = Infinity;
        for (let k = 0; k < 16; k++) {
          const nk = need[k];
          let cost = 0.0;
          for (let wi = 0; wi < want.length; wi++) {
            const r = want[wi][0];
            const c = want[wi][1];
            if (nk.has(r)) {
              cost += colourCost(nk.get(r), c, semiSet.has(r));
            }
          }
          if (cost < bestCost) {
            bestCost = cost;
            chosen = k;
          }
        }
        approx += pixels.length;
      }

      const chosenNeed = need[chosen];
      for (let wi = 0; wi < want.length; wi++) {
        const r = want[wi][0];
        const c = want[wi][1];
        if (!chosenNeed.has(r)) {
          chosenNeed.set(r, c);
        }
      }
      for (let pi = 0; pi < pixels.length; pi++) {
        idx[pixels[pi]] = chosen;
      }
    }

    for (let k = 0; k < 16; k++) {
      for (const [r, c] of need[k].entries()) {
        pal[r * 16 + k] = c;
      }
    }

    let report = `${totalChanged} pixels changed`;
    if (approx > 0) {
      report += `; WARNING ${approx} pixels got the nearest available colour instead: a palette can show at most 16 colours (fewer where palettes share pixels)`;
    }
    return {
      idx,
      width: nIdx.width,
      height: nIdx.height,
      pal,
      rows: nPal.rows,
      cols: nPal.cols,
      report,
    };
  }

  /**
   * Patch a 4-bit TIM binary with updated 4-bit pixel indices and 15-bit CLUT rows.
   * Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:tim_bytes byte for byte.
   *
   * @param {Uint8Array|ArrayBuffer} orig
   * @param {Uint8Array|{data:Uint8Array,width:number,height:number}} idx
   * @param {Uint16Array|{data:Uint16Array,rows:number,cols?:number}} pal
   * @returns {Uint8Array}
   */
  function timBytes(orig, idx, pal) {
    const src = toUint8View(orig, 'orig');
    if (src.length < 20) {
      throw new Error(`TIM buffer too short: ${src.length} bytes`);
    }
    const out = new Uint8Array(src.length);
    out.set(src);
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);

    const flags = dv.getUint32(4, true);
    if ((flags & 7) !== 0 || (flags & 8) === 0) {
      throw new Error('only 4-bit TIMs with a CLUT are supported');
    }
    const clutBlockLen = dv.getUint32(8, true);
    const cw = dv.getUint16(16, true);
    const ch = dv.getUint16(18, true);
    if (clutBlockLen < 12 || 20 + 2 * cw * ch > out.length) {
      throw new Error('TIM CLUT block extends past end of buffer');
    }

    const nPal = normalisePal(pal, 'pal');
    if (nPal.rows !== ch || nPal.cols !== cw) {
      throw new Error(`pal shape (${nPal.rows}, ${nPal.cols}) does not match TIM CLUT (${ch}, ${cw})`);
    }
    for (let i = 0; i < cw * ch; i++) {
      dv.setUint16(20 + i * 2, nPal.data[i], true);
    }

    const o = 8 + clutBlockLen;
    if (o + 12 > out.length) {
      throw new Error('TIM pixel header extends past end of buffer');
    }
    const w = dv.getUint16(o + 8, true);
    const h = dv.getUint16(o + 10, true);
    if (o + 12 + 2 * w * h > out.length) {
      throw new Error('TIM pixel data extends past end of buffer');
    }

    let idxData;
    let idxWidth;
    let idxHeight;
    if (idx instanceof Uint8Array) {
      if (idx.length !== h * w * 4) {
        throw new Error(`idx length ${idx.length} does not match TIM pixel dimensions ${w * 4}x${h}`);
      }
      idxData = idx;
      idxWidth = w * 4;
      idxHeight = h;
    } else {
      const nIdx = normaliseIdx(idx, 'idx');
      idxData = nIdx.data;
      idxWidth = nIdx.width;
      idxHeight = nIdx.height;
    }
    if (idxWidth !== w * 4 || idxHeight < h) {
      throw new Error(`idx dimensions ${idxWidth}x${idxHeight} incompatible with TIM ${w * 4}x${h}`);
    }

    for (let y = 0; y < h; y++) {
      const rowOff = y * idxWidth;
      for (let x = 0; x < w; x++) {
        const px = rowOff + x * 4;
        const word =
          (idxData[px] & 15) |
          ((idxData[px + 1] & 15) << 4) |
          ((idxData[px + 2] & 15) << 8) |
          ((idxData[px + 3] & 15) << 12);
        dv.setUint16(o + 12 + (y * w + x) * 2, word, true);
      }
    }
    return out;
  }

  function parseTexKey(rawKey) {
    if (typeof rawKey === 'string') {
      const m = /^(\d+),(\d+),(0|1|false|true)$/.exec(rawKey);
      if (!m) {
        throw new Error(`invalid texture key "${rawKey}": expected "slot,row,semi" (e.g. "0,1,0" or "0,1,false")`);
      }
      const slot = Number(m[1]);
      const row = Number(m[2]);
      const semi = m[3] === '1' || m[3] === 'true';
      return {slot, row, semi, id: `${slot},${row},${semi ? 1 : 0}`};
    }
    throw new Error(`invalid texture key: ${String(rawKey)}`);
  }

  function normaliseImagesMap(images) {
    const out = new Map();
    if (images instanceof Map) {
      for (const [k, img] of images.entries()) {
        const parsed = parseTexKey(k);
        out.set(parsed.id, {key: parsed, img: normaliseImage(img, `images[${k}]`)});
      }
    } else if (Array.isArray(images)) {
      for (let i = 0; i < images.length; i++) {
        const item = images[i];
        if (!item || typeof item !== 'object') {
          throw new Error(`images[${i}] must be an object`);
        }
        const slot = item.slot;
        const row = item.row;
        const semi = Boolean(item.semi);
        if (!isIntInRange(slot, 0, 65535) || !isIntInRange(row, 0, 65535)) {
          throw new Error(`images[${i}] must have non-negative integer slot and row`);
        }
        const imgObj = item.image !== undefined ? item.image : item;
        const id = `${slot},${row},${semi ? 1 : 0}`;
        out.set(id, {key: {slot, row, semi, id}, img: normaliseImage(imgObj, `images[${i}]`)});
      }
    } else if (images && typeof images === 'object') {
      for (const k of Object.keys(images)) {
        const parsed = parseTexKey(k);
        out.set(parsed.id, {key: parsed, img: normaliseImage(images[k], `images[${k}]`)});
      }
    } else {
      throw new Error('images must be a Map, plain object, or array of {slot, row, semi, image}');
    }
    return out;
  }

  function normalisePackedEntry(val, label) {
    if (!val || typeof val !== 'object') {
      throw new Error(`${label} must be an object`);
    }
    const px = val.px;
    const py = val.py;
    const w = val.w !== undefined ? val.w : val.width;
    const h = val.h !== undefined ? val.h : val.height;
    if (!isIntInRange(px, 0, PAGE_SIZE - 1) || !isIntInRange(py, 0, PAGE_SIZE - 1)) {
      throw new Error(`${label} has invalid placement (${px}, ${py})`);
    }
    if (!isIntInRange(w, 1, PAGE_SIZE) || !isIntInRange(h, 1, PAGE_SIZE)) {
      throw new Error(`${label} has invalid size ${w}x${h}`);
    }
    const rawPal = val.palRgba !== undefined ? val.palRgba : (val.pal_rgba !== undefined ? val.pal_rgba : val.palette);
    const palRows = [];
    if (rawPal instanceof Uint8Array || rawPal instanceof Uint8ClampedArray) {
      if (rawPal.length % 4 !== 0 || rawPal.length / 4 > 16) {
        throw new Error(`${label}.palRgba length ${rawPal.length} must be a multiple of 4 with at most 16 colours`);
      }
      for (let i = 0; i < rawPal.length; i += 4) {
        palRows.push([rawPal[i], rawPal[i + 1], rawPal[i + 2], rawPal[i + 3]]);
      }
    } else if (Array.isArray(rawPal)) {
      if (rawPal.length > 16) {
        throw new Error(`${label}.palRgba cannot have more than 16 colours, got ${rawPal.length}`);
      }
      for (let i = 0; i < rawPal.length; i++) {
        palRows.push(rawPal[i]);
      }
    } else {
      throw new Error(`${label}.palRgba must be a Uint8Array or array of [r, g, b, a]`);
    }

    const rawQ = val.qIdx !== undefined ? val.qIdx : (val.q_idx !== undefined ? val.q_idx : val.indices);
    if (!(rawQ instanceof Uint8Array) || rawQ.length !== w * h) {
      throw new Error(`${label}.qIdx must be a Uint8Array of length ${w * h}`);
    }
    return {px, py, w, h, palRgba: palRows, qIdx: rawQ};
  }

  function normalisePackedMap(packed) {
    const out = new Map();
    if (packed === undefined || packed === null) return out;
    if (packed instanceof Map) {
      for (const [k, v] of packed.entries()) {
        const parsed = parseTexKey(k);
        out.set(parsed.id, {key: parsed, entry: normalisePackedEntry(v, `packed[${k}]`)});
      }
    } else if (Array.isArray(packed)) {
      for (let i = 0; i < packed.length; i++) {
        const item = packed[i];
        if (!item || typeof item !== 'object') {
          throw new Error(`packed[${i}] must be an object`);
        }
        const slot = item.slot;
        const row = item.row;
        const semi = Boolean(item.semi);
        if (!isIntInRange(slot, 0, 65535) || !isIntInRange(row, 0, 65535)) {
          throw new Error(`packed[${i}] must have non-negative integer slot and row`);
        }
        const id = `${slot},${row},${semi ? 1 : 0}`;
        out.set(id, {key: {slot, row, semi, id}, entry: normalisePackedEntry(item, `packed[${i}]`)});
      }
    } else if (typeof packed === 'object') {
      for (const k of Object.keys(packed)) {
        const parsed = parseTexKey(k);
        out.set(parsed.id, {key: parsed, entry: normalisePackedEntry(packed[k], `packed[${k}]`)});
      }
    } else {
      throw new Error('packed must be a Map, plain object, or array');
    }
    return out;
  }

  function extractFaceUvs(face, faceIdx) {
    if (!face || typeof face !== 'object') {
      throw new Error(`faces[${faceIdx}] must be an object`);
    }
    if (!Array.isArray(face.corners) || face.corners.length === 0) {
      throw new Error(`faces[${faceIdx}].corners must be a non-empty array`);
    }
    const pts = new Array(face.corners.length);
    for (let ci = 0; ci < face.corners.length; ci++) {
      const c = face.corners[ci];
      let uv;
      if (Array.isArray(c)) {
        if (c.length === 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
          uv = c;
        } else if (c.length >= 4 && Array.isArray(c[3]) && c[3].length === 2) {
          uv = c[3];
        } else {
          throw new Error(`faces[${faceIdx}].corners[${ci}] must be [u, v], {uv: [u, v]}, or [pos, joint, localIdx, [u, v]]`);
        }
      } else if (c && typeof c === 'object' && Array.isArray(c.uv) && c.uv.length === 2) {
        uv = c.uv;
      } else {
        throw new Error(`faces[${faceIdx}].corners[${ci}] must provide a [u, v] coordinate`);
      }
      if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
        throw new Error(`faces[${faceIdx}].corners[${ci}] has non-finite UV [${uv[0]}, ${uv[1]}]`);
      }
      pts[ci] = [Math.trunc(uv[0]), Math.trunc(uv[1])];
    }
    return pts;
  }

  /**
   * Re-encode texture pages whose images changed.
   * Matches bust-a-groove-2-ce-dev tools/bag2_model_edit.py:encode_textures.
   *
   * `costume` is a plain object containing only what `encodeTextures` needs from
   * Python's `Costume`:
   *   {
   *     tims: [
   *       {
   *         bpp: 0,              // 4-bit TIM
   *         idx: Uint8Array,     // flat row-major indices (width * height)
   *         width: 256,
   *         height: 256,
   *         clut: Uint16Array,   // flat row-major 15-bit colours (clutRows * clutCols)
   *         clutRows: N,
   *         clutCols: 16,        // optional, defaults to 16 for bpp=0
   *       },
   *       ...
   *     ]
   *   }
   *
   * `images`: Map / plain object keyed by "slot,row,semi" (e.g. "0,1,0" or "0,1,false")
   *           or Array of {slot, row, semi, image: {data, width, height}}.
   * `faces`:  Array of {mat: string, corners: ([u,v] | {uv:[u,v]} | [pos,joint,li,[u,v]])[]}.
   * `log`:    Optional string[] to receive status/warning messages.
   * `packed`: Optional Map / plain object / Array of packed-image entries
   *           {px, py, w, h, palRgba, qIdx}.
   *
   * @returns {Object<number, {idx:Uint8Array, width:number, height:number, pal:Uint16Array, rows:number, cols:number}>}
   */
  function encodeTextures(costume, images, faces, log, packed) {
    if (!costume || typeof costume !== 'object' || !Array.isArray(costume.tims)) {
      throw new Error('costume must be a plain object with a tims array');
    }
    if (!Array.isArray(faces)) {
      throw new Error('faces must be an array');
    }
    if (log !== undefined && log !== null && !Array.isArray(log)) {
      throw new Error('log must be an array when provided');
    }
    const logOut = log || null;

    const tims = costume.tims.map((t, i) => normaliseTim(t, i));
    const imgMap = normaliseImagesMap(images);
    const packedMap = normalisePackedMap(packed);

    const changedPages = new Set();
    for (const [id, {key, img}] of imgMap.entries()) {
      const {slot, row, semi} = key;
      if (slot >= tims.length) {
        throw new Error(`material uses texture page ${slot}, which this costume does not have`);
      }
      const tim = tims[slot];
      if (!tim.clut || row >= tim.clut.rows) {
        throw new Error(`material uses palette ${row} of page ${slot}, which has ${tim.clut ? tim.clut.rows : 0}`);
      }
      if (packedMap.has(id)) {
        changedPages.add(slot);
        continue;
      }
      const orig = timToRgba256(tim, row, semi);
      if (!imagesEqual(orig, img)) {
        changedPages.add(slot);
      }
    }

    const out = {};
    const sortedSlots = Array.from(changedPages).sort((a, b) => a - b);

    for (let si = 0; si < sortedSlots.length; si++) {
      const slot = sortedSlots[si];
      const tim = tims[slot];

      // cover: Map<`${row},${semi?1:0}`, {row, semi, mask: Uint8Array(256*256)}>
      const cover = new Map();
      for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi];
        if (!f || typeof f.mat !== 'string') {
          throw new Error(`faces[${fi}].mat must be a string`);
        }
        const m = MAT_RE.exec(f.mat);
        if (!m) {
          throw new Error(`invalid material name "${f.mat}"`);
        }
        if (m[1] === 'col') continue;
        if (m[2] === undefined || m[3] === undefined) {
          throw new Error(`textured material "${f.mat}" must specify _s<slot>_p<row>`);
        }
        if (Number(m[2]) !== slot) continue;
        const row = Number(m[3]);
        const semi = Boolean(m[4]);
        const ck = `${row},${semi ? 1 : 0}`;
        let entry = cover.get(ck);
        if (!entry) {
          entry = {row, semi, mask: new Uint8Array(PAGE_SIZE * PAGE_SIZE)};
          cover.set(ck, entry);
        }
        rasterisePolygon(entry.mask, extractFaceUvs(f, fi));
      }

      const slotPacked = new Map();
      for (const [id, item] of packedMap.entries()) {
        if (item.key.slot === slot) {
          slotPacked.set(id, item);
        }
      }

      const exclusivePacked = new Set();
      if (slotPacked.size > 0) {
        const rowKeys = new Map();
        const addRowKey = (row, id) => {
          let s = rowKeys.get(row);
          if (!s) {
            s = new Set();
            rowKeys.set(row, s);
          }
          s.add(id);
        };
        for (const {row, semi} of cover.values()) {
          addRowKey(row, `${slot},${row},${semi ? 1 : 0}`);
        }
        for (const [id, item] of slotPacked.entries()) {
          addRowKey(item.key.row, id);
        }
        for (const [id, item] of slotPacked.entries()) {
          const s = rowKeys.get(item.key.row);
          if (s && s.size === 1 && s.has(id)) {
            exclusivePacked.add(id);
          }
        }
      }

      // sig: Map<flatPixelIndex, Map<row, c15>>
      const sig = new Map();
      const semiRows = new Set();
      for (const {row, semi, mask} of cover.values()) {
        const id = `${slot},${row},${semi ? 1 : 0}`;
        if (exclusivePacked.has(id)) continue;
        if (semi) semiRows.add(row);

        let imgEntry = imgMap.get(id);
        const img = imgEntry ? imgEntry.img : timToRgba256(tim, row, semi);
        const imgData = img.data;
        const imgW = img.width;
        const imgH = img.height;

        for (let y = 0; y < PAGE_SIZE; y++) {
          const mRow = y * PAGE_SIZE;
          for (let x = 0; x < PAGE_SIZE; x++) {
            if (mask[mRow + x] === 0) continue;
            if (y >= imgH || x >= imgW) {
              throw new Error(`face UV (${x}, ${y}) is outside image bounds ${imgW}x${imgH} for slot ${slot} row ${row}`);
            }
            const pix = y * tim.idx.width + x;
            if (y >= tim.idx.height || x >= tim.idx.width) {
              throw new Error(`face UV (${x}, ${y}) is outside TIM bounds ${tim.idx.width}x${tim.idx.height} for slot ${slot}`);
            }
            const off = (y * imgW + x) * 4;
            const col = c15([imgData[off], imgData[off + 1], imgData[off + 2], imgData[off + 3]], semi);
            let want = sig.get(pix);
            if (!want) {
              want = new Map();
              sig.set(pix, want);
            }
            want.set(row, col);
          }
        }
      }

      let idx;
      let pal;
      let report;
      if (sig.size > 0 || exclusivePacked.size === 0) {
        const res = assignIndices(tim.idx, tim.clut, sig, semiRows);
        idx = res.idx;
        pal = res.pal;
        report = res.report;
      } else {
        idx = new Uint8Array(tim.idx.data);
        pal = new Uint16Array(tim.clut.data);
        report = '0 pixels changed';
      }

      if (exclusivePacked.size > 0) {
        let packedPx = 0;
        const sortedExcl = Array.from(exclusivePacked)
          .map(id => slotPacked.get(id))
          .sort((a, b) =>
            (a.key.slot - b.key.slot) ||
            (a.key.row - b.key.row) ||
            ((a.key.semi ? 1 : 0) - (b.key.semi ? 1 : 0))
          );

        for (let ei = 0; ei < sortedExcl.length; ei++) {
          const {key, entry} = sortedExcl[ei];
          const {row, semi} = key;
          const {px, py, w, h, palRgba, qIdx} = entry;
          if (px + w > tim.idx.width || py + h > tim.idx.height) {
            throw new Error(`packed image (${px},${py} ${w}x${h}) exceeds TIM bounds ${tim.idx.width}x${tim.idx.height}`);
          }
          for (let dy = 0; dy < h; dy++) {
            const dstRow = (py + dy) * tim.idx.width + px;
            const srcRow = dy * w;
            for (let dx = 0; dx < w; dx++) {
              idx[dstRow + dx] = qIdx[srcRow + dx];
            }
          }
          const palOff = row * tim.clut.cols;
          for (let ci = 0; ci < tim.clut.cols; ci++) {
            pal[palOff + ci] = 0;
          }
          for (let ci = 0; ci < palRgba.length; ci++) {
            pal[palOff + ci] = c15(palRgba[ci], semi);
          }
          packedPx += w * h;
        }
        report += `; ${exclusivePacked.size} packed images (${packedPx} pixels)`;
      }

      if (logOut) {
        logOut.push(`texture page ${slot}: re-encoded; ${report}`);
      }
      out[slot] = {
        idx,
        width: tim.idx.width,
        height: tim.idx.height,
        pal,
        rows: tim.clut.rows,
        cols: tim.clut.cols,
      };
    }

    return out;
  }

  return {
    MAT_RE,
    c15,
    sameColour,
    colourCost,
    assignIndices,
    timBytes,
    encodeTextures,
    timToRgba256,
    rasterisePolygon,
    same_colour: sameColour,
    colour_cost: colourCost,
    assign_indices: assignIndices,
    tim_bytes: timBytes,
    encode_textures: encodeTextures,
  };
});
