/* Browser-safe texture fitter for packing arbitrary model textures onto one PlayStation texture page. */
(function (root, factory) {
  const TPP = (typeof module === 'object' && module.exports)
    ? require('../assets/texture-page-pack.js')
    : root.TexturePagePack;
  const api = factory(TPP);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TextureFit = api;
})(globalThis, function (TPP) {
  'use strict';

  if (!TPP || typeof TPP.packImages !== 'function' || typeof TPP.quantise16 !== 'function') {
    throw new Error('TextureFit requires TexturePagePack (texture-page-pack.js)');
  }

  const QUANT_UV = 8192;
  const WRAP_EPS = 1e-6;
  const MAX_READS = 4096; // source pixels read in full for one output pixel
  const ALPHA_MODES = new Set(['OPAQUE', 'MASK', 'BLEND']);

  // Precomputed sRGB (0..255) to linear (0..1) LUT for perceptual Oklab conversion.
  const SRGB_TO_LIN = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    SRGB_TO_LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function srgbToOklab(r, g, b) {
    const lr = SRGB_TO_LIN[r < 0 ? 0 : r > 255 ? 255 : Math.round(r)];
    const lg = SRGB_TO_LIN[g < 0 ? 0 : g > 255 ? 255 : Math.round(g)];
    const lb = SRGB_TO_LIN[b < 0 ? 0 : b > 255 ? 255 : Math.round(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
  }

  function labDistSq(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - b[i];
      s += d * d;
    }
    return s;
  }

  function isArrayLike(x) { return Array.isArray(x) || ArrayBuffer.isView(x); }
  function clamp255(v) { return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v); }
  function clamp01(v) { return v <= 0 ? 0 : v >= 1 ? 1 : v; }
  function wrapMod(i, n) { const r = i % n; return r < 0 ? r + n : r; }

  function uvCornerKey(qu, qv) {
    if (qu >= -2097152 && qu < 2097152 && qv >= -2097152 && qv < 2097152) {
      return (qu + 2097152) * 4194304 + (qv + 2097152);
    }
    return `${qu},${qv}`;
  }

  function edgeKey(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

  function validateInputs(mesh, sources, options) {
    if (!mesh || typeof mesh !== 'object') {
      throw new TypeError('mesh must be an object with {uvs, materials, weights}');
    }
    const {uvs, materials, weights} = mesh;
    if (!isArrayLike(uvs)) throw new TypeError('mesh.uvs must be an array or typed array');
    if (uvs.length % 6 !== 0) throw new Error(`mesh.uvs length must be a multiple of 6, got ${uvs.length}`);
    const triCount = uvs.length / 6;
    for (let i = 0; i < uvs.length; i++) {
      if (typeof uvs[i] !== 'number' || !Number.isFinite(uvs[i])) {
        throw new Error(`mesh.uvs[${i}] must be a finite number, got ${uvs[i]}`);
      }
    }
    if (!isArrayLike(materials)) throw new TypeError('mesh.materials must be an array or typed array');
    if (materials.length !== triCount) {
      throw new Error(`mesh.materials length (${materials.length}) must match triangle count (${triCount})`);
    }
    if (weights !== undefined && weights !== null) {
      if (!isArrayLike(weights)) throw new TypeError('mesh.weights must be an array or typed array');
      if (weights.length !== triCount) {
        throw new Error(`mesh.weights length (${weights.length}) must match triangle count (${triCount})`);
      }
      for (let t = 0; t < triCount; t++) {
        if (typeof weights[t] !== 'number' || !Number.isFinite(weights[t]) || weights[t] < 0) {
          throw new Error(`mesh.weights[${t}] must be a non-negative finite number, got ${weights[t]}`);
        }
      }
    }
    if (!Array.isArray(sources)) throw new TypeError('sources must be an array');
    const normSources = new Array(sources.length);
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      if (!s || typeof s !== 'object') throw new TypeError(`sources[${i}] must be an object`);
      let img = null;
      if (s.image !== null && s.image !== undefined) {
        if (typeof s.image !== 'object') throw new TypeError(`sources[${i}].image must be null or {data, width, height}`);
        const {data, width, height} = s.image;
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
          throw new Error(`sources[${i}].image has invalid dimensions ${width}x${height}`);
        }
        if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray || Array.isArray(data))) {
          throw new TypeError(`sources[${i}].image.data must be a Uint8Array, Uint8ClampedArray, or array`);
        }
        if (data.length !== width * height * 4) {
          throw new Error(`sources[${i}].image.data length (${data.length}) must equal width*height*4 (${width * height * 4})`);
        }
        img = {data, width, height};
      }
      let factor = [1, 1, 1, 1];
      if (s.factor !== undefined && s.factor !== null) {
        if (!isArrayLike(s.factor) || (s.factor.length !== 3 && s.factor.length !== 4)) {
          throw new Error(`sources[${i}].factor must have 3 or 4 numbers`);
        }
        const f = [s.factor[0], s.factor[1], s.factor[2], s.factor.length === 4 ? s.factor[3] : 1];
        if (f.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) {
          throw new Error(`sources[${i}].factor entries must be finite numbers in 0..1`);
        }
        factor = f;
      }
      const alphaMode = s.alphaMode === undefined ? 'OPAQUE' : s.alphaMode;
      if (typeof alphaMode !== 'string' || !ALPHA_MODES.has(alphaMode)) {
        throw new Error(`sources[${i}].alphaMode must be OPAQUE, MASK, or BLEND, got ${String(alphaMode)}`);
      }
      const alphaCutoff = s.alphaCutoff === undefined ? 0.5 : s.alphaCutoff;
      if (typeof alphaCutoff !== 'number' || !Number.isFinite(alphaCutoff) || alphaCutoff < 0 || alphaCutoff > 1) {
        throw new Error(`sources[${i}].alphaCutoff must be a finite number in 0..1, got ${alphaCutoff}`);
      }
      let under = null;
      if (s.under !== undefined && s.under !== null) {
        if (!isArrayLike(s.under) || s.under.length !== 3) {
          throw new Error(`sources[${i}].under must have 3 numbers`);
        }
        const u = [s.under[0], s.under[1], s.under[2]];
        if (u.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) {
          throw new Error(`sources[${i}].under entries must be finite numbers in 0..1`);
        }
        under = u;
      }
      let tint = null;
      if (s.tint !== undefined && s.tint !== null) {
        if (!isArrayLike(s.tint) || s.tint.length !== 3) {
          throw new Error(`sources[${i}].tint must have 3 numbers`);
        }
        const t = [s.tint[0], s.tint[1], s.tint[2]];
        if (t.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
          throw new Error(`sources[${i}].tint entries must be non-negative finite numbers`);
        }
        tint = t;
      }
      normSources[i] = {image: img, factor, alphaMode, alphaCutoff: alphaMode === 'BLEND' ? 0.5 : alphaCutoff, under, tint};
    }
    for (let t = 0; t < triCount; t++) {
      const m = materials[t];
      if (!Number.isInteger(m) || m < 0 || m >= normSources.length) {
        throw new Error(`mesh.materials[${t}] (${m}) is out of range 0..${normSources.length - 1}`);
      }
    }
    if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
      throw new TypeError('options must be an object');
    }
    const opts = options || {};
    const maxImages = opts.maxImages === undefined ? 16 : opts.maxImages;
    const pageSize = opts.pageSize === undefined ? 256 : opts.pageSize;
    const padding = opts.padding === undefined ? 1 : opts.padding;
    const minIsland = opts.minIsland === undefined ? 2 : opts.minIsland;
    if (!Number.isInteger(maxImages) || maxImages <= 0) throw new Error(`options.maxImages must be a positive integer, got ${maxImages}`);
    if (!Number.isInteger(pageSize) || pageSize < 2) throw new Error(`options.pageSize must be an integer >= 2, got ${pageSize}`);
    if (!Number.isInteger(padding) || padding < 0) throw new Error(`options.padding must be a non-negative integer, got ${padding}`);
    if (!Number.isInteger(minIsland) || minIsland <= 0) throw new Error(`options.minIsland must be a positive integer, got ${minIsland}`);
    const reserved = [];
    if (opts.reserved !== undefined && opts.reserved !== null) {
      if (!Array.isArray(opts.reserved)) throw new TypeError('options.reserved must be an array');
      for (let i = 0; i < opts.reserved.length; i++) {
        const r = opts.reserved[i];
        if (!isArrayLike(r) || r.length !== 4) {
          throw new Error(`options.reserved[${i}] must be [x, y, w, h]`);
        }
        for (let k = 0; k < 4; k++) {
          if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) {
            throw new Error(`options.reserved[${i}][${k}] must be a finite number, got ${r[k]}`);
          }
        }
        const rx = Math.trunc(r[0]), ry = Math.trunc(r[1]), rw = Math.trunc(r[2]), rh = Math.trunc(r[3]);
        if (rw <= 0 || rh <= 0) continue;
        const x0 = Math.max(0, rx), y0 = Math.max(0, ry);
        const x1 = Math.min(pageSize, rx + rw), y1 = Math.min(pageSize, ry + rh);
        if (x1 > x0 && y1 > y0) reserved.push([x0, y0, x1 - x0, y1 - y0]);
      }
    }
    return {triCount, normSources, maxImages, pageSize, padding, minIsland, reserved};
  }

  function makeBaryGrid(subdiv) {
    const pts = [];
    for (let i = 0; i < subdiv; i++) {
      for (let j = 0; j < subdiv - i; j++) {
        const b0 = (i + 1 / 3) / subdiv;
        const b1 = (j + 1 / 3) / subdiv;
        pts.push([b0, b1, 1 - b0 - b1]);
      }
    }
    return pts;
  }

  function sampleSourceTexel(src, u, v) {
    const {data, width, height} = src.image;
    const off = (wrapMod(Math.floor(v * height), height) * width + wrapMod(Math.floor(u * width), width)) * 4;
    const f = src.factor;
    if (src.under) {
      const a = src.alphaMode === 'OPAQUE' ? 1 : clamp01((data[off + 3] / 255) * f[3]);
      const invA = 1 - a;
      const tr = src.tint ? f[0] * src.tint[0] : f[0];
      const tg = src.tint ? f[1] * src.tint[1] : f[1];
      const tb = src.tint ? f[2] * src.tint[2] : f[2];
      return [
        clamp255(src.under[0] * 255 * invA + clamp255(data[off] * tr) * a),
        clamp255(src.under[1] * 255 * invA + clamp255(data[off + 1] * tg) * a),
        clamp255(src.under[2] * 255 * invA + clamp255(data[off + 2] * tb) * a),
        255,
      ];
    }
    const a = src.alphaMode === 'OPAQUE' ? 255 : (((data[off + 3] / 255) * f[3]) >= src.alphaCutoff ? 255 : 0);
    return [clamp255(data[off] * f[0]), clamp255(data[off + 1] * f[1]), clamp255(data[off + 2] * f[2]), a];
  }

  // Deterministic farthest-point seeding + area-weighted k-means in Oklab (mean or mean+spread).
  function clusterOklab(items, k) {
    const n = items.length;
    const vecs = items.map(it => it.feat || it.lab);
    const dim = n > 0 ? vecs[0].length : 3;
    if (k <= 1 || n <= 1) {
      const sums = new Float64Array(dim);
      let wSum = 0;
      for (let i = 0; i < n; i++) {
        const w = items[i].weight, v = vecs[i];
        for (let d = 0; d < dim; d++) sums[d] += v[d] * w;
        wSum += w;
      }
      const c = new Array(dim);
      for (let d = 0; d < dim; d++) c[d] = wSum > 0 ? sums[d] / wSum : 0;
      let err = 0;
      for (let i = 0; i < n; i++) err += items[i].weight * labDistSq(vecs[i], c);
      return {assign: new Int32Array(n), centroids: [c], rms: wSum > 0 ? Math.sqrt(err / wSum) : 0};
    }

    const chosen = new Uint8Array(n);
    let first = 0;
    for (let i = 1; i < n; i++) if (items[i].weight > items[first].weight) first = i;
    chosen[first] = 1;
    const centroids = [vecs[first].slice()];
    const minDist = new Float64Array(n);
    for (let i = 0; i < n; i++) minDist[i] = labDistSq(vecs[i], centroids[0]);

    for (let c = 1; c < k; c++) {
      let bestIdx = -1, bestD = -1, bestW = -1;
      for (let i = 0; i < n; i++) {
        if (chosen[i]) continue;
        const d = minDist[i], w = items[i].weight;
        if (d > bestD + 1e-12 || (Math.abs(d - bestD) <= 1e-12 && w > bestW)) {
          bestD = d; bestW = w; bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      chosen[bestIdx] = 1;
      const nc = vecs[bestIdx].slice();
      centroids.push(nc);
      for (let i = 0; i < n; i++) {
        const d = labDistSq(vecs[i], nc);
        if (d < minDist[i]) minDist[i] = d;
      }
    }

    const kc = centroids.length;
    const assign = new Int32Array(n).fill(-1);
    for (let iter = 0; iter < 20; iter++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        let bestC = 0, bestD = labDistSq(vecs[i], centroids[0]);
        for (let c = 1; c < kc; c++) {
          const d = labDistSq(vecs[i], centroids[c]);
          if (d < bestD) { bestD = d; bestC = c; }
        }
        if (assign[i] !== bestC) { assign[i] = bestC; changed = true; }
      }
      if (!changed) break;

      const sums = new Float64Array(kc * dim), ws = new Float64Array(kc);
      for (let i = 0; i < n; i++) {
        const c = assign[i], w = items[i].weight, v = vecs[i], off = c * dim;
        for (let d = 0; d < dim; d++) sums[off + d] += v[d] * w;
        ws[c] += w;
      }
      for (let c = 0; c < kc; c++) {
        if (ws[c] > 0) {
          const off = c * dim;
          for (let d = 0; d < dim; d++) centroids[c][d] = sums[off + d] / ws[c];
        } else {
          let farIdx = 0, farErr = -1;
          for (let i = 0; i < n; i++) {
            const e = items[i].weight * labDistSq(vecs[i], centroids[assign[i]]);
            if (e > farErr) { farErr = e; farIdx = i; }
          }
          centroids[c] = vecs[farIdx].slice();
        }
      }
    }

    let errSum = 0, wSum = 0;
    for (let i = 0; i < n; i++) {
      errSum += items[i].weight * labDistSq(vecs[i], centroids[assign[i]]);
      wSum += items[i].weight;
    }
    return {assign, centroids, rms: wSum > 0 ? Math.sqrt(errSum / wSum) : 0};
  }

  function chooseClusterCount(items, maxK) {
    const limit = Math.min(maxK, items.length);
    let best = clusterOklab(items, 1);
    if (limit <= 1 || best.rms < 0.025) return best;
    for (let k = 2; k <= limit; k++) {
      const cand = clusterOklab(items, k);
      if (best.rms - cand.rms >= 0.015 && cand.rms <= best.rms * 0.92) best = cand;
    }
    return best;
  }

  function buildIslandMeta(sourceIdx, tris, shiftedUvs, triStats, srcW, srcH) {
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    let wSum = 0, l0 = 0, l1 = 0, l2 = 0, q0 = 0, q1 = 0, q2 = 0, userWeightSum = 0;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i], base = t * 6;
      for (let k = 0; k < 3; k++) {
        const u = shiftedUvs[base + k * 2], v = shiftedUvs[base + k * 2 + 1];
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
      const st = triStats[t];
      l0 += st.lab[0] * st.weight; l1 += st.lab[1] * st.weight; l2 += st.lab[2] * st.weight;
      q0 += st.labSq[0] * st.weight; q1 += st.labSq[1] * st.weight; q2 += st.labSq[2] * st.weight;
      wSum += st.weight; userWeightSum += st.userWeight;
    }
    const m0 = wSum > 0 ? l0 / wSum : 0;
    const m1 = wSum > 0 ? l1 / wSum : 0;
    const m2 = wSum > 0 ? l2 / wSum : 0;
    const s0 = wSum > 0 ? Math.sqrt(Math.max(0, q0 / wSum - m0 * m0)) : 0;
    const s1 = wSum > 0 ? Math.sqrt(Math.max(0, q1 / wSum - m1 * m1)) : 0;
    const s2 = wSum > 0 ? Math.sqrt(Math.max(0, q2 / wSum - m2 * m2)) : 0;
    return {
      sourceIdx, srcW, srcH, tris, minU, maxU, minV, maxV,
      natW: Math.max(1, (maxU - minU) * srcW),
      natH: Math.max(1, (maxV - minV) * srcH),
      userWeightSum,
      weight: Math.max(wSum, 1e-6),
      lab: [m0, m1, m2],
      spread: [s0, s1, s2],
      feat: [m0, m1, m2, s0, s1, s2],
      weightFactor: 1,
    };
  }

  function splitOneIsland(island, triStats, shiftedUvs, maxImages) {
    const tris = island.tris, n = tris.length;
    if (n < 4 || maxImages <= 1) return null;

    let wSum = 0, m0 = 0, m1 = 0, m2 = 0;
    for (let i = 0; i < n; i++) {
      const st = triStats[tris[i]];
      m0 += st.lab[0] * st.weight; m1 += st.lab[1] * st.weight; m2 += st.lab[2] * st.weight; wSum += st.weight;
    }
    if (wSum <= 0) return null;
    const mean = [m0 / wSum, m1 / wSum, m2 / wSum];
    let varSum = 0;
    for (let i = 0; i < n; i++) varSum += triStats[tris[i]].weight * labDistSq(triStats[tris[i]].lab, mean);
    if (Math.sqrt(varSum / wSum) < 0.06) return null;

    const items = tris.map(t => ({lab: triStats[t].lab, weight: triStats[t].weight}));
    const maxK = Math.min(maxImages, Math.floor(n / 2));
    const cl = chooseClusterCount(items, maxK);
    if (cl.centroids.length <= 1) return null;

    // Build triangle adjacency inside the island (shared quantised UV edge, plus corner fallback).
    const adj = Array.from({length: n}, () => []);
    const cornerAdj = Array.from({length: n}, () => []);
    const edgeMap = new Map(), cornerMap = new Map();
    const pushMap = (map, k, v) => { let a = map.get(k); if (!a) { a = []; map.set(k, a); } a.push(v); };
    for (let i = 0; i < n; i++) {
      const b = tris[i] * 6;
      const c0 = uvCornerKey(Math.round(shiftedUvs[b] * QUANT_UV), Math.round(shiftedUvs[b + 1] * QUANT_UV));
      const c1 = uvCornerKey(Math.round(shiftedUvs[b + 2] * QUANT_UV), Math.round(shiftedUvs[b + 3] * QUANT_UV));
      const c2 = uvCornerKey(Math.round(shiftedUvs[b + 4] * QUANT_UV), Math.round(shiftedUvs[b + 5] * QUANT_UV));
      pushMap(edgeMap, edgeKey(c0, c1), i);
      pushMap(edgeMap, edgeKey(c1, c2), i);
      pushMap(edgeMap, edgeKey(c2, c0), i);
      pushMap(cornerMap, c0, i); pushMap(cornerMap, c1, i); pushMap(cornerMap, c2, i);
    }
    let links = 0;
    const linkMap = (map, target) => {
      let count = 0;
      for (const list of map.values()) {
        for (let a = 0; a < list.length - 1; a++) {
          const u = list[a], v = list[a + 1];
          target[u].push(v); target[v].push(u); count++;
        }
      }
      return count;
    };
    links = linkMap(edgeMap, adj);
    linkMap(cornerMap, cornerAdj);
    if (links === 0) {
      for (let i = 0; i < n; i++) adj[i] = cornerAdj[i];
    }

    // Connected components of triangles sharing the same colour label.
    const compOf = new Int32Array(n).fill(-1);
    const comps = [];
    const queue = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (compOf[i] !== -1) continue;
      const cid = comps.length, lbl = cl.assign[i];
      let head = 0, tail = 0, cw = 0, s0 = 0, s1 = 0, s2 = 0;
      const members = [];
      queue[tail++] = i; compOf[i] = cid;
      while (head < tail) {
        const cur = queue[head++];
        members.push(cur);
        const st = triStats[tris[cur]];
        cw += st.weight; s0 += st.lab[0] * st.weight; s1 += st.lab[1] * st.weight; s2 += st.lab[2] * st.weight;
        for (const nb of adj[cur]) {
          if (compOf[nb] === -1 && cl.assign[nb] === lbl) { compOf[nb] = cid; queue[tail++] = nb; }
        }
      }
      comps.push({alive: true, members, weight: cw, lab: cw > 0 ? [s0 / cw, s1 / cw, s2 / cw] : [0, 0, 0]});
    }

    // Merge tiny fragments into their colour-closest neighbour component.
    const minWeight = wSum * 0.02;
    const minTris = Math.max(1, Math.min(2, Math.floor(n / (maxK * 2))));
    let merged = true;
    while (merged) {
      merged = false;
      for (let cid = 0; cid < comps.length; cid++) {
        const c = comps[cid];
        if (!c.alive || (c.members.length >= minTris && c.weight >= minWeight)) continue;
        const nbSet = new Set();
        for (const m of c.members) {
          for (const nb of adj[m]) {
            const nc = compOf[nb];
            if (nc !== cid && comps[nc].alive) nbSet.add(nc);
          }
        }
        if (nbSet.size === 0) {
          for (const m of c.members) {
            for (const nb of cornerAdj[m]) {
              const nc = compOf[nb];
              if (nc !== cid && comps[nc].alive) nbSet.add(nc);
            }
          }
        }
        let bestNb = -1, bestDist = Infinity;
        for (const nc of nbSet) {
          const d = labDistSq(c.lab, comps[nc].lab);
          if (d < bestDist || (d === bestDist && nc < bestNb)) { bestDist = d; bestNb = nc; }
        }
        if (bestNb >= 0) {
          const tgt = comps[bestNb], tw = tgt.weight + c.weight;
          if (tw > 0) {
            tgt.lab = [
              (tgt.lab[0] * tgt.weight + c.lab[0] * c.weight) / tw,
              (tgt.lab[1] * tgt.weight + c.lab[1] * c.weight) / tw,
              (tgt.lab[2] * tgt.weight + c.lab[2] * c.weight) / tw,
            ];
          }
          tgt.weight = tw;
          for (const m of c.members) { compOf[m] = bestNb; tgt.members.push(m); }
          c.alive = false; c.members = []; merged = true;
        }
      }
    }

    const alive = comps.filter(c => c.alive && c.members.length > 0);
    if (alive.length <= 1) return null;
    const subIslands = alive.map(c => buildIslandMeta(
      island.sourceIdx, c.members.map(i => tris[i]).sort((a, b) => a - b),
      shiftedUvs, triStats, island.srcW, island.srcH
    ));
    subIslands.sort((a, b) => a.tris[0] - b.tris[0]);
    return subIslands;
  }

  function freeRectWidths(reserved, pageSize) {
    if (!reserved || reserved.length === 0) return [];
    const xSet = new Set([0, pageSize]);
    const ySet = new Set([0, pageSize]);
    for (let i = 0; i < reserved.length; i++) {
      const r = reserved[i];
      xSet.add(r[0]); xSet.add(r[0] + r[2]);
      ySet.add(r[1]); ySet.add(r[1] + r[3]);
    }
    const xs = Array.from(xSet).sort((a, b) => a - b);
    const ys = Array.from(ySet).sort((a, b) => a - b);
    const cols = xs.length - 1, rows = ys.length - 1;
    const blocked = new Uint8Array(rows * cols);
    for (let ry = 0; ry < rows; ry++) {
      const y0 = ys[ry], y1 = ys[ry + 1];
      for (let cx = 0; cx < cols; cx++) {
        const x0 = xs[cx], x1 = xs[cx + 1];
        for (let i = 0; i < reserved.length; i++) {
          const r = reserved[i];
          if (x0 < r[0] + r[2] && x1 > r[0] && y0 < r[1] + r[3] && y1 > r[1]) {
            blocked[ry * cols + cx] = 1;
            break;
          }
        }
      }
    }
    const freeRects = [];
    for (let c0 = 0; c0 < cols; c0++) {
      for (let c1 = c0; c1 < cols; c1++) {
        const w = xs[c1 + 1] - xs[c0];
        let yStart = -1;
        for (let ry = 0; ry <= rows; ry++) {
          let open = ry < rows;
          if (open) {
            const rowOff = ry * cols;
            for (let cx = c0; cx <= c1; cx++) {
              if (blocked[rowOff + cx]) { open = false; break; }
            }
          }
          if (open) {
            if (yStart < 0) yStart = ry;
          } else if (yStart >= 0) {
            const h = ys[ry] - ys[yStart];
            freeRects.push({w, h, area: w * h});
            yStart = -1;
          }
        }
      }
    }
    freeRects.sort((a, b) => (b.area - a.area) || (b.w - a.w) || (b.h - a.h));
    const widths = [];
    const seen = new Set();
    for (let i = 0; i < freeRects.length && widths.length < 4; i++) {
      const w = freeRects[i].w;
      if (!seen.has(w)) { seen.add(w); widths.push(w); }
    }
    return widths;
  }

  function packGroupAtWidth(sorted, targetW, pageSize) {
    let curX = 0, curY = 0, rowH = 0, usedW = 0;
    const placed = new Array(sorted.length);
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (curX > 0 && curX + r.slotW > targetW) { curY += rowH; curX = 0; rowH = 0; }
      if (curY + r.slotH > pageSize) return null;
      placed[i] = {idx: r.idx, x: curX, y: curY, w: r.w, h: r.h};
      curX += r.slotW;
      if (curX > usedW) usedW = curX;
      if (r.slotH > rowH) rowH = r.slotH;
    }
    const usedH = curY + rowH;
    if (usedW <= 0 || usedH <= 0 || usedW > pageSize || usedH > pageSize) return null;
    if (usedW === pageSize && usedH === pageSize) return null; // PS1 limit: never 256x256
    if (usedW === 256 && usedH === 256) return null;
    return {width: usedW, height: usedH, area: usedW * usedH, placed};
  }

  function packGroupRects(rects, pageSize) {
    if (rects.length === 0) return null;
    const sorted = rects.slice().sort((a, b) => (b.slotH - a.slotH) || (b.slotW - a.slotW) || (a.idx - b.idx));
    let totalArea = 0, maxW = 0;
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (r.slotW > pageSize || r.slotH > pageSize) return null;
      totalArea += r.slotW * r.slotH;
      if (r.slotW > maxW) maxW = r.slotW;
    }
    const sqrtW = Math.ceil(Math.sqrt(totalArea * 1.1));
    const candWidths = Array.from(new Set([
      Math.min(pageSize, Math.max(maxW, sqrtW)),
      Math.min(pageSize, Math.max(maxW, Math.ceil(sqrtW * 1.35))),
      pageSize,
    ]));

    let best = null;
    for (const targetW of candWidths) {
      const cand = packGroupAtWidth(sorted, targetW, pageSize);
      if (cand && (!best || cand.area < best.area)) best = cand;
    }
    return best;
  }

  function packGroupCandidates(rects, pageSize, extraWidths) {
    if (rects.length === 0) return [];
    const sorted = rects.slice().sort((a, b) => (b.slotH - a.slotH) || (b.slotW - a.slotW) || (a.idx - b.idx));
    let totalArea = 0, maxW = 0;
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (r.slotW > pageSize || r.slotH > pageSize) return [];
      totalArea += r.slotW * r.slotH;
      if (r.slotW > maxW) maxW = r.slotW;
    }
    const sqrtW = Math.ceil(Math.sqrt(totalArea * 1.1));
    const widthSet = new Set([
      Math.min(pageSize, Math.max(maxW, sqrtW)),
      Math.min(pageSize, Math.max(maxW, Math.ceil(sqrtW * 1.35))),
      pageSize,
      maxW,
      Math.min(pageSize, Math.max(maxW, Math.ceil(sqrtW * 0.75))),
    ]);
    for (let i = 0; i < extraWidths.length; i++) {
      const fw = extraWidths[i];
      if (fw >= maxW && fw <= pageSize) widthSet.add(fw);
    }
    const byShape = new Map();
    for (const targetW of widthSet) {
      const cand = packGroupAtWidth(sorted, targetW, pageSize);
      if (!cand) continue;
      const key = `${cand.width}x${cand.height}`;
      if (!byShape.has(key)) byShape.set(key, cand);
    }
    return Array.from(byShape.values()).sort((a, b) => (a.area - b.area) || (a.width - b.width) || (a.height - b.height));
  }

  function tryLayoutAtScale(groups, islands, scale, pageSize, effPadding, effMinIsland, reserved, freeWidths) {
    const groupRects = new Array(groups.length);
    const layouts = new Array(groups.length);
    const dims = new Array(groups.length);
    let allDefaultOk = true;
    for (let g = 0; g < groups.length; g++) {
      const rects = groups[g].map(idx => {
        const isl = islands[idx];
        const maxW = Math.max(effMinIsland, Math.min(pageSize, Math.ceil(isl.natW)));
        const maxH = Math.max(effMinIsland, Math.min(pageSize, Math.ceil(isl.natH)));
        const w = Math.max(effMinIsland, Math.min(maxW, Math.round(isl.natW * isl.weightFactor * scale)));
        const h = Math.max(effMinIsland, Math.min(maxH, Math.round(isl.natH * isl.weightFactor * scale)));
        return {idx, w, h, slotW: w + effPadding * 2, slotH: h + effPadding * 2};
      });
      groupRects[g] = rects;
      const packed = packGroupRects(rects, pageSize);
      if (!packed) {
        allDefaultOk = false;
        if (!reserved || reserved.length === 0) return null;
      } else {
        layouts[g] = packed;
        dims[g] = [packed.width, packed.height];
      }
    }
    const tried = new Set();
    if (allDefaultOk) {
      const sig = dims.map(d => `${d[0]}x${d[1]}`).join('|');
      tried.add(sig);
      try { TPP.packImages(dims, pageSize, reserved); return layouts; } catch (_) {}
    }
    if (!reserved || reserved.length === 0) return null;

    const cands = new Array(groups.length);
    for (let g = 0; g < groups.length; g++) {
      cands[g] = packGroupCandidates(groupRects[g], pageSize, freeWidths);
      if (cands[g].length === 0) return null;
    }

    const MAX_TRIALS = 8;
    const tryCombo = combo => {
      if (tried.size >= MAX_TRIALS) return null;
      const cDims = combo.map(c => [c.width, c.height]);
      const sig = cDims.map(d => `${d[0]}x${d[1]}`).join('|');
      if (tried.has(sig)) return null;
      tried.add(sig);
      try { TPP.packImages(cDims, pageSize, reserved); return combo; } catch (_) { return null; }
    };

    if (groups.length === 1) {
      for (let i = 0; i < cands[0].length && tried.size < MAX_TRIALS; i++) {
        const hit = tryCombo([cands[0][i]]);
        if (hit) return hit;
      }
      return null;
    }

    for (let fi = 0; fi < freeWidths.length && tried.size < MAX_TRIALS; fi++) {
      const fw = freeWidths[fi];
      const combo = cands.map(list => list.find(c => c.width <= fw) || list[0]);
      const hit = tryCombo(combo);
      if (hit) return hit;
    }

    const strategies = [
      list => list.reduce((a, b) => (b.width > a.width ? b : a)),
      list => list.reduce((a, b) => (b.width < a.width ? b : a)),
      list => list.reduce((a, b) => (b.height < a.height ? b : a)),
    ];
    for (let si = 0; si < strategies.length && tried.size < MAX_TRIALS; si++) {
      const hit = tryCombo(cands.map(strategies[si]));
      if (hit) return hit;
    }

    let big = 0;
    for (let g = 1; g < groups.length; g++) {
      if (cands[g][0].area > cands[big][0].area) big = g;
    }
    const baseCombo = cands.map(list => list[0]);
    for (let i = 1; i < cands[big].length && tried.size < MAX_TRIALS; i++) {
      const combo = baseCombo.slice();
      combo[big] = cands[big][i];
      const hit = tryCombo(combo);
      if (hit) return hit;
    }
    return null;
  }

  function resampleIsland(dstData, dstW, dstX, dstY, iw, ih, effPadding, isl, src) {
    const {data: srcData, width: srcW, height: srcH} = src.image;
    const [fr, fg, fb, fa] = src.factor;
    const under = src.under;
    const tr = src.tint ? fr * src.tint[0] : fr;
    const tg = src.tint ? fg * src.tint[1] : fg;
    const tb = src.tint ? fb * src.tint[2] : fb;
    const ur = under ? under[0] * 255 : 0;
    const ug = under ? under[1] * 255 : 0;
    const ub = under ? under[2] * 255 : 0;
    const isOpaque = src.alphaMode === 'OPAQUE';
    const cutoff = src.alphaCutoff;
    const uSpan = isl.maxU - isl.minU, vSpan = isl.maxV - isl.minV;
    const cx = dstX + effPadding, cy = dstY + effPadding;

    let wxBuf = null, wyBuf = null;
    for (let py = 0; py < ih; py++) {
      const sy0 = (isl.minV + (py / ih) * vSpan) * srcH;
      const sy1 = (isl.minV + ((py + 1) / ih) * vSpan) * srcH;
      const degenY = sy1 <= sy0;
      const spanY = degenY ? 0 : sy1 - sy0;
      const fullY = degenY ? 0 : Math.floor(spanY / srcH);
      const iyStart = Math.floor(sy0), iyEnd = Math.max(iyStart, Math.ceil(sy1) - 1);

      for (let px = 0; px < iw; px++) {
        const sx0 = (isl.minU + (px / iw) * uSpan) * srcW;
        const sx1 = (isl.minU + ((px + 1) / iw) * uSpan) * srcW;
        const degenX = sx1 <= sx0;
        const spanX = degenX ? 0 : sx1 - sx0;
        const fullX = degenX ? 0 : Math.floor(spanX / srcW);
        const ixStart = Math.floor(sx0), ixEnd = Math.max(ixStart, Math.ceil(sx1) - 1);

        let sumR = 0, sumG = 0, sumB = 0, sumA = 0, sumW = 0;
        const reads = (fullX ? srcW : spanX) * (fullY ? srcH : spanY);
        if (reads > MAX_READS) {
          // Reading every source pixel took 90 s on a repeating 2048 texture: take spread samples instead.
          const n = 32;
          for (let j = 0; j < n * n; j++) {
            const row = Math.floor(j / n), ix = Math.floor(sx0 + ((j % n + (row * 0.618034) % 1) / n) * spanX);
            const iy = Math.floor(sy0 + ((row + ((j % n) * 0.618034) % 1) / n) * spanY);
            const off = (wrapMod(iy, srcH) * srcW + wrapMod(ix, srcW)) * 4;
            if (under) {
              const a = isOpaque ? 1 : clamp01((srcData[off + 3] / 255) * fa);
              const invA = 1 - a;
              sumR += ur * invA + clamp255(srcData[off] * tr) * a;
              sumG += ug * invA + clamp255(srcData[off + 1] * tg) * a;
              sumB += ub * invA + clamp255(srcData[off + 2] * tb) * a;
              sumA++; sumW++;
            } else {
              const aw = isOpaque ? 1 : srcData[off + 3] / 255;
              sumR += srcData[off] * aw; sumG += srcData[off + 1] * aw; sumB += srcData[off + 2] * aw;
              sumA += aw; sumW++;
            }
          }
        } else if (fullX === 0 && fullY === 0) {
          for (let iy = iyStart; iy <= iyEnd; iy++) {
            const wy = degenY ? 1 : (Math.min(iy + 1, sy1) - Math.max(iy, sy0));
            if (wy <= 0) continue;
            const rowOff = wrapMod(iy, srcH) * srcW;
            for (let ix = ixStart; ix <= ixEnd; ix++) {
              const wx = degenX ? 1 : (Math.min(ix + 1, sx1) - Math.max(ix, sx0));
              if (wx <= 0) continue;
              const w = wx * wy;
              const off = (rowOff + wrapMod(ix, srcW)) * 4;
              if (under) {
                const a = isOpaque ? 1 : clamp01((srcData[off + 3] / 255) * fa);
                const invA = 1 - a;
                sumR += (ur * invA + clamp255(srcData[off] * tr) * a) * w;
                sumG += (ug * invA + clamp255(srcData[off + 1] * tg) * a) * w;
                sumB += (ub * invA + clamp255(srcData[off + 2] * tb) * a) * w;
                sumA += w; sumW += w;
              } else if (isOpaque) {
                sumR += srcData[off] * w; sumG += srcData[off + 1] * w; sumB += srcData[off + 2] * w;
                sumA += w; sumW += w;
              } else {
                const aw = (srcData[off + 3] / 255) * w;
                sumR += srcData[off] * aw; sumG += srcData[off + 1] * aw; sumB += srcData[off + 2] * aw;
                sumA += aw; sumW += w;
              }
            }
          }
        } else {
          if (!wxBuf) wxBuf = new Float64Array(srcW);
          if (!wyBuf) wyBuf = new Float64Array(srcH);
          wxBuf.fill(fullX);
          wyBuf.fill(fullY);
          if (degenX) {
            wxBuf[wrapMod(ixStart, srcW)] += 1;
          } else {
            const rx1 = sx0 + (spanX - fullX * srcW);
            const rEnd = Math.ceil(rx1) - 1;
            for (let ix = ixStart; ix <= rEnd; ix++) {
              const wx = Math.min(ix + 1, rx1) - Math.max(ix, sx0);
              if (wx > 0) wxBuf[wrapMod(ix, srcW)] += wx;
            }
          }
          if (degenY) {
            wyBuf[wrapMod(iyStart, srcH)] += 1;
          } else {
            const ry1 = sy0 + (spanY - fullY * srcH);
            const rEnd = Math.ceil(ry1) - 1;
            for (let iy = iyStart; iy <= rEnd; iy++) {
              const wy = Math.min(iy + 1, ry1) - Math.max(iy, sy0);
              if (wy > 0) wyBuf[wrapMod(iy, srcH)] += wy;
            }
          }
          for (let iy = 0; iy < srcH; iy++) {
            const wy = wyBuf[iy];
            if (wy <= 0) continue;
            const rowOff = iy * srcW;
            for (let ix = 0; ix < srcW; ix++) {
              const wx = wxBuf[ix];
              if (wx <= 0) continue;
              const w = wx * wy;
              const off = (rowOff + ix) * 4;
              if (under) {
                const a = isOpaque ? 1 : clamp01((srcData[off + 3] / 255) * fa);
                const invA = 1 - a;
                sumR += (ur * invA + clamp255(srcData[off] * tr) * a) * w;
                sumG += (ug * invA + clamp255(srcData[off + 1] * tg) * a) * w;
                sumB += (ub * invA + clamp255(srcData[off + 2] * tb) * a) * w;
                sumA += w; sumW += w;
              } else if (isOpaque) {
                sumR += srcData[off] * w; sumG += srcData[off + 1] * w; sumB += srcData[off + 2] * w;
                sumA += w; sumW += w;
              } else {
                const aw = (srcData[off + 3] / 255) * w;
                sumR += srcData[off] * aw; sumG += srcData[off + 1] * aw; sumB += srcData[off + 2] * aw;
                sumA += aw; sumW += w;
              }
            }
          }
        }

        let outR = 0, outG = 0, outB = 0, outA = 255;
        if (under) {
          if (sumW > 0) {
            outR = clamp255(sumR / sumW);
            outG = clamp255(sumG / sumW);
            outB = clamp255(sumB / sumW);
          } else {
            outR = clamp255(ur);
            outG = clamp255(ug);
            outB = clamp255(ub);
          }
        } else if (isOpaque) {
          if (sumW > 0) {
            outR = clamp255((sumR / sumW) * fr);
            outG = clamp255((sumG / sumW) * fg);
            outB = clamp255((sumB / sumW) * fb);
          }
        } else {
          const effA = (sumW > 0 ? sumA / sumW : 0) * fa;
          if (effA >= cutoff) {
            outA = 255;
            if (sumA > 1e-9) {
              outR = clamp255((sumR / sumA) * fr);
              outG = clamp255((sumG / sumA) * fg);
              outB = clamp255((sumB / sumA) * fb);
            }
          } else {
            outA = 0;
          }
        }
        const dstOff = ((cy + py) * dstW + (cx + px)) * 4;
        dstData[dstOff] = outR; dstData[dstOff + 1] = outG; dstData[dstOff + 2] = outB; dstData[dstOff + 3] = outA;
      }
    }

    // Extend edge colours into the padding border.
    if (effPadding > 0) {
      for (let dy = -effPadding; dy < ih + effPadding; dy++) {
        const sy = dy < 0 ? 0 : dy >= ih ? ih - 1 : dy;
        for (let dx = -effPadding; dx < iw + effPadding; dx++) {
          if (dx >= 0 && dx < iw && dy >= 0 && dy < ih) continue;
          const sx = dx < 0 ? 0 : dx >= iw ? iw - 1 : dx;
          const sOff = ((cy + sy) * dstW + (cx + sx)) * 4;
          const dOff = ((cy + dy) * dstW + (cx + dx)) * 4;
          dstData[dOff] = dstData[sOff]; dstData[dOff + 1] = dstData[sOff + 1];
          dstData[dOff + 2] = dstData[sOff + 2]; dstData[dOff + 3] = dstData[sOff + 3];
        }
      }
    }
  }

  function computeMeanColourError(images) {
    let errSum = 0, count = 0;
    for (const img of images) {
      const q = TPP.quantise16(img.data, img.width, img.height);
      const {palette: pal, indices: idx} = q;
      const data = img.data, pixCount = img.width * img.height;
      for (let p = 0; p < pixCount; p++) {
        const off = p * 4;
        if (data[off + 3] < TPP.ALPHA_TRANSPARENT) continue;
        const po = idx[p] * 4;
        const dr = data[off] - pal[po], dg = data[off + 1] - pal[po + 1], db = data[off + 2] - pal[po + 2];
        errSum += Math.sqrt((dr * dr + dg * dg + db * db) / 3);
        count++;
      }
    }
    return count > 0 ? errSum / count : 0;
  }

  function fitTextures(mesh, sources, options) {
    const {triCount, normSources, maxImages, pageSize, padding, minIsland, reserved} = validateInputs(mesh, sources, options);
    const {uvs, materials, weights} = mesh;
    const notes = [];
    const triImage = new Array(triCount).fill(-1);
    const outUvs = new Array(triCount * 6).fill(0);
    const colours = new Array(triCount).fill(null);

    if (triCount === 0) {
      return {images: [], triImage, uvs: outUvs, colours, report: {islands: 0, images: 0, scale: 1, pageUse: 0, wrapped: 0, meanColourError: 0, notes}};
    }

    // Step 1: Shift each triangle by whole numbers so its minimum UV is in [0, 1).
    const shiftedUvs = new Float64Array(triCount * 6);
    const texTrisBySource = Array.from({length: normSources.length}, () => []);
    let wrapped = 0, untexturedCount = 0;

    for (let t = 0; t < triCount; t++) {
      const m = materials[t], src = normSources[m];
      if (!src.image) {
        untexturedCount++;
        colours[t] = [
          clamp255(clamp01(src.factor[0]) * 255),
          clamp255(clamp01(src.factor[1]) * 255),
          clamp255(clamp01(src.factor[2]) * 255),
        ];
        continue;
      }
      const b = t * 6;
      const u0 = uvs[b], v0 = uvs[b + 1], u1 = uvs[b + 2], v1 = uvs[b + 3], u2 = uvs[b + 4], v2 = uvs[b + 5];
      const minU = Math.min(u0, u1, u2), maxU = Math.max(u0, u1, u2);
      const minV = Math.min(v0, v1, v2), maxV = Math.max(v0, v1, v2);
      const shiftU = Math.floor(minU), shiftV = Math.floor(minV);
      shiftedUvs[b] = u0 - shiftU; shiftedUvs[b + 1] = v0 - shiftV;
      shiftedUvs[b + 2] = u1 - shiftU; shiftedUvs[b + 3] = v1 - shiftV;
      shiftedUvs[b + 4] = u2 - shiftU; shiftedUvs[b + 5] = v2 - shiftV;
      if (minU < -WRAP_EPS || maxU > 1 + WRAP_EPS || minV < -WRAP_EPS || maxV > 1 + WRAP_EPS) wrapped++;
      texTrisBySource[m].push(t);
    }

    if (untexturedCount > 0) notes.push(`${untexturedCount} untextured triangle(s) assigned flat factor colours.`);
    if (wrapped > 0) notes.push(`${wrapped} triangle(s) required UV repeat wrapping.`);

    const totalTexTris = triCount - untexturedCount;
    if (totalTexTris === 0) {
      return {images: [], triImage, uvs: outUvs, colours, report: {islands: 0, images: 0, scale: 1, pageUse: 0, wrapped, meanColourError: 0, notes}};
    }

    // Sample triangle mean colours in Oklab using a deterministic barycentric lattice.
    const approxPerTri = Math.max(3, Math.min(45, Math.floor(120000 / totalTexTris)));
    let subdiv = 1;
    while (((subdiv + 1) * (subdiv + 2)) / 2 <= approxPerTri) subdiv++;
    const baryPts = makeBaryGrid(subdiv);

    let hasPositiveWeights = false;
    if (weights) {
      for (let t = 0; t < triCount; t++) {
        if (normSources[materials[t]].image && weights[t] > 0) { hasPositiveWeights = true; break; }
      }
    }

    const triStats = new Array(triCount);
    for (let s = 0; s < normSources.length; s++) {
      const tris = texTrisBySource[s];
      if (tris.length === 0) continue;
      const src = normSources[s], srcW = src.image.width, srcH = src.image.height;
      for (const t of tris) {
        const b = t * 6;
        const u0 = shiftedUvs[b], v0 = shiftedUvs[b + 1], u1 = shiftedUvs[b + 2], v1 = shiftedUvs[b + 3], u2 = shiftedUvs[b + 4], v2 = shiftedUvs[b + 5];
        const texelArea = Math.max(0.5 * Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)) * srcW * srcH, 1e-6);
        const userWeight = weights ? weights[t] : 0;
        const weight = hasPositiveWeights ? Math.max(userWeight, 1e-6) : texelArea;

        let l0 = 0, l1 = 0, l2 = 0, q0 = 0, q1 = 0, q2 = 0, op = 0;
        let al0 = 0, al1 = 0, al2 = 0, aq0 = 0, aq1 = 0, aq2 = 0;
        for (const bp of baryPts) {
          const col = sampleSourceTexel(src, bp[0] * u0 + bp[1] * u1 + bp[2] * u2, bp[0] * v0 + bp[1] * v1 + bp[2] * v2);
          const lab = srgbToOklab(col[0], col[1], col[2]);
          al0 += lab[0]; al1 += lab[1]; al2 += lab[2];
          aq0 += lab[0] * lab[0]; aq1 += lab[1] * lab[1]; aq2 += lab[2] * lab[2];
          if (col[3] >= TPP.ALPHA_TRANSPARENT) {
            l0 += lab[0]; l1 += lab[1]; l2 += lab[2];
            q0 += lab[0] * lab[0]; q1 += lab[1] * lab[1]; q2 += lab[2] * lab[2];
            op++;
          }
        }
        const nSamp = baryPts.length;
        const lab = op > 0 ? [l0 / op, l1 / op, l2 / op] : [al0 / nSamp, al1 / nSamp, al2 / nSamp];
        const labSq = op > 0 ? [q0 / op, q1 / op, q2 / op] : [aq0 / nSamp, aq1 / nSamp, aq2 / nSamp];
        triStats[t] = {lab, labSq, userWeight, weight};
      }
    }

    // Step 2: UV islands — connected components per source sharing a quantised UV corner.
    let islands = [];
    for (let s = 0; s < normSources.length; s++) {
      const tris = texTrisBySource[s], n = tris.length;
      if (n === 0) continue;
      const parent = new Int32Array(n);
      for (let i = 0; i < n; i++) parent[i] = i;
      const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
      const cornerOwner = new Map();
      for (let i = 0; i < n; i++) {
        const b = tris[i] * 6;
        for (let k = 0; k < 3; k++) {
          const key = uvCornerKey(Math.round(shiftedUvs[b + k * 2] * QUANT_UV), Math.round(shiftedUvs[b + k * 2 + 1] * QUANT_UV));
          const prev = cornerOwner.get(key);
          if (prev === undefined) cornerOwner.set(key, i);
          else {
            const ra = find(prev), rb = find(i);
            if (ra !== rb) { if (ra < rb) parent[rb] = ra; else parent[ra] = rb; }
          }
        }
      }
      const compMap = new Map();
      for (let i = 0; i < n; i++) {
        const r = find(i);
        let list = compMap.get(r);
        if (!list) { list = []; compMap.set(r, list); }
        list.push(tris[i]);
      }
      const srcImg = normSources[s].image;
      for (const compTris of compMap.values()) {
        compTris.sort((a, b) => a - b);
        islands.push(buildIslandMeta(s, compTris, shiftedUvs, triStats, srcImg.width, srcImg.height));
      }
    }
    islands.sort((a, b) => a.tris[0] - b.tris[0]);

    // Step 3a: Split a single high-spread island into colour sub-islands.
    if (islands.length === 1 && maxImages > 1) {
      const split = splitOneIsland(islands[0], triStats, shiftedUvs, maxImages);
      if (split && split.length > 1) {
        islands = split;
        notes.push(`Split single UV island into ${islands.length} colour sub-islands.`);
      }
    }

    // Apply optional 3D area weight factors.
    let minWeightFactor = 1;
    if (weights) {
      const densities = islands
        .filter(isl => isl.userWeightSum > 0)
        .map(isl => isl.userWeightSum / Math.max(isl.natW * isl.natH, 1))
        .sort((a, b) => a - b);
      const ref = densities.length > 0 ? densities[Math.floor(densities.length / 2)] : 0;
      if (ref > 0) {
        for (const isl of islands) {
          if (isl.userWeightSum > 0) {
            const d = isl.userWeightSum / Math.max(isl.natW * isl.natH, 1);
            isl.weightFactor = Math.max(0.25, Math.min(4.0, Math.sqrt(d / ref)));
          } else {
            isl.weightFactor = 0.25;
          }
          if (isl.weightFactor < minWeightFactor) minWeightFactor = isl.weightFactor;
        }
      }
    }

    // Step 3b: Cluster islands into at most maxImages colour groups.
    const clResult = chooseClusterCount(islands, maxImages);
    const groupMap = new Map();
    for (let i = 0; i < islands.length; i++) {
      const g = clResult.assign[i];
      let list = groupMap.get(g);
      if (!list) { list = []; groupMap.set(g, list); }
      list.push(i);
    }
    let groups = Array.from(groupMap.values()).sort((a, b) => a[0] - b[0]);
    if (groups.length < maxImages && islands.length > groups.length) {
      notes.push(`Used ${groups.length} colour group(s) out of ${maxImages} because extra groups did not meaningfully reduce colour error.`);
    }

    // Step 4: Binary search on global scale so all group images fit one page together.
    let effPadding = padding, effMinIsland = minIsland;
    const hiStart = weights ? Math.max(1, 1 / minWeightFactor) : 1.0;
    let bestLayout = null, bestScale = 0;

    const attempts = [{p: padding, m: minIsland, merge: false}];
    if (padding > 0) attempts.push({p: 0, m: minIsland, merge: false});
    if (minIsland > 1) attempts.push({p: 0, m: 1, merge: false});
    if (groups.length > 1) attempts.push({p: 0, m: 1, merge: true});

    const freeWidths = freeRectWidths(reserved, pageSize);

    for (const att of attempts) {
      const tryGroups = att.merge ? [islands.map((_, idx) => idx)] : groups;
      const atMin = tryLayoutAtScale(tryGroups, islands, 0, pageSize, att.p, att.m, reserved, freeWidths);
      if (!atMin) continue;

      groups = tryGroups;
      effPadding = att.p;
      effMinIsland = att.m;
      if (att.p !== padding || att.m !== minIsland || att.merge) {
        notes.push(`Reduced layout minimum/padding to (${att.m}px, ${att.p}px) so ${islands.length} islands fit on one ${pageSize}x${pageSize} page.`);
      }

      const atMax = tryLayoutAtScale(groups, islands, hiStart, pageSize, effPadding, effMinIsland, reserved, freeWidths);
      if (atMax) {
        bestLayout = atMax;
        bestScale = 1.0;
      } else {
        let lo = 0, hi = hiStart;
        bestLayout = atMin;
        bestScale = 0;
        for (let iter = 0; iter < 24; iter++) {
          const mid = (lo + hi) * 0.5;
          const lay = tryLayoutAtScale(groups, islands, mid, pageSize, effPadding, effMinIsland, reserved, freeWidths);
          if (lay) { lo = mid; bestLayout = lay; bestScale = Math.min(1, mid); }
          else hi = mid;
        }
      }
      break;
    }

    if (!bestLayout) {
      throw new Error(`Unable to fit ${islands.length} islands into a ${pageSize}x${pageSize} texture page`);
    }

    // Step 5: Resample islands into group images, extend padding, and remap output UVs.
    const images = new Array(groups.length);
    let totalPixels = 0;
    for (let g = 0; g < groups.length; g++) {
      const lay = bestLayout[g], imgW = lay.width, imgH = lay.height;
      const data = new Uint8Array(imgW * imgH * 4);
      totalPixels += imgW * imgH;

      for (const rect of lay.placed) {
        const isl = islands[rect.idx];
        resampleIsland(data, imgW, rect.x, rect.y, rect.w, rect.h, effPadding, isl, normSources[isl.sourceIdx]);
        const cx = rect.x + effPadding, cy = rect.y + effPadding;
        const uSpan = isl.maxU - isl.minU, vSpan = isl.maxV - isl.minV;
        for (const t of isl.tris) {
          triImage[t] = g;
          const b = t * 6;
          for (let k = 0; k < 3; k++) {
            const lu = uSpan > 0 ? (shiftedUvs[b + k * 2] - isl.minU) / uSpan : 0.5;
            const lv = vSpan > 0 ? (shiftedUvs[b + k * 2 + 1] - isl.minV) / vSpan : 0.5;
            outUvs[b + k * 2] = clamp01((cx + lu * rect.w) / imgW);
            outUvs[b + k * 2 + 1] = clamp01((cy + lv * rect.h) / imgH);
          }
        }
      }
      images[g] = {data, width: imgW, height: imgH};
    }

    TPP.packImages(images, pageSize, reserved);
    return {
      images,
      triImage,
      uvs: outUvs,
      colours,
      report: {
        islands: islands.length,
        images: images.length,
        scale: bestScale,
        pageUse: totalPixels / (pageSize * pageSize),
        wrapped,
        meanColourError: computeMeanColourError(images),
        notes,
      },
    };
  }

  return {fitTextures, fit_textures: fitTextures};
});
