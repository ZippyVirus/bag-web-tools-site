/* Browser-safe texture page packer and 16-colour quantiser ported from bust-a-groove-2-ce-dev tools/texture_page_pack.py. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TexturePagePack = api;
})(globalThis, function () {
  'use strict';

  const ALPHA_TRANSPARENT = 64; // matches bag2_model_edit.c15 (a < 64 -> 0x0000 transparent)

  function imageSize(item) {
    if (Array.isArray(item) && item.length === 2) {
      return [Math.trunc(item[0]), Math.trunc(item[1])];
    }
    if (item && typeof item === 'object') {
      if (typeof item.width === 'number' && typeof item.height === 'number') {
        return [Math.trunc(item.width), Math.trunc(item.height)];
      }
      if (typeof item.w === 'number' && typeof item.h === 'number') {
        return [Math.trunc(item.w), Math.trunc(item.h)];
      }
    }
    throw new TypeError(`unsupported image specification: ${String(item)}`);
  }

  function normaliseReserved(reserved, pageSize) {
    const out = [];
    if (!reserved) return out;
    for (const rect of reserved) {
      const rx = Math.trunc(rect[0]);
      const ry = Math.trunc(rect[1]);
      const rw = Math.trunc(rect[2]);
      const rh = Math.trunc(rect[3]);
      if (rw <= 0 || rh <= 0) continue;
      const x0 = Math.max(0, rx);
      const y0 = Math.max(0, ry);
      const x1 = Math.min(pageSize, rx + rw);
      const y1 = Math.min(pageSize, ry + rh);
      if (x1 > x0 && y1 > y0) {
        out.push([x0, y0, x1 - x0, y1 - y0]);
      }
    }
    return out;
  }

  function packImages(images, pageSize = 256, reserved = []) {
    if (typeof pageSize !== 'number' || !Number.isFinite(pageSize) || pageSize <= 0) {
      throw new Error(`pageSize must be positive, got ${pageSize}`);
    }
    const isArray = Array.isArray(images);
    if (!isArray && (!images || typeof images !== 'object')) {
      throw new TypeError('images must be an array or plain object');
    }

    const keys = isArray ? null : Object.keys(images);
    // JavaScript lists integer-like keys first and sorted, which would change the order that breaks ties.
    if (keys && keys.some(k => /^(0|[1-9]\d*)$/.test(k))) {
      throw new TypeError('images with integer-like names must be passed as an array to keep their order');
    }
    const count = isArray ? images.length : keys.length;
    const entries = new Array(count);

    for (let i = 0; i < count; i++) {
      const key = isArray ? i : keys[i];
      const item = isArray ? images[i] : images[key];
      const [w, h] = imageSize(item);
      if (w <= 0 || h <= 0) {
        throw new Error(`image ${String(key)} has non-positive size ${w}x${h}`);
      }
      if (w > pageSize || h > pageSize) {
        throw new Error(`image ${String(key)} (${w}x${h}) does not fit in ${pageSize}x${pageSize} texture page`);
      }
      entries[i] = {orderIdx: i, key, w, h};
    }

    // Deterministic order: height descending, then width descending, then original order.
    entries.sort((a, b) => (b.h - a.h) || (b.w - a.w) || (a.orderIdx - b.orderIdx));

    const occupied = normaliseReserved(reserved, pageSize);
    const placements = new Map();

    for (let ei = 0; ei < entries.length; ei++) {
      const {key, w, h} = entries[ei];
      const candSet = new Set([0]);
      const maxX = pageSize - w;
      for (let oi = 0; oi < occupied.length; oi++) {
        const edge = occupied[oi][0] + occupied[oi][2];
        if (edge >= 0 && edge <= maxX) candSet.add(edge);
      }
      const candX = Array.from(candSet).sort((a, b) => a - b);

      let bestY = -1;
      let bestX = -1;
      for (let ci = 0; ci < candX.length; ci++) {
        const x = candX[ci];
        let y = 0;
        while (y + h <= pageSize) {
          let bumped = false;
          for (let oi = 0; oi < occupied.length; oi++) {
            const r = occupied[oi];
            if (x < r[0] + r[2] && x + w > r[0] && y < r[1] + r[3] && y + h > r[1]) {
              y = r[1] + r[3];
              bumped = true;
              break;
            }
          }
          if (!bumped) break;
        }
        if (y + h <= pageSize) {
          if (bestY < 0 || y < bestY || (y === bestY && x < bestX)) {
            bestY = y;
            bestX = x;
          }
        }
      }

      if (bestY < 0) {
        throw new Error(`image ${String(key)} (${w}x${h}) does not fit in ${pageSize}x${pageSize} texture page`);
      }
      placements.set(key, [bestX, bestY]);
      occupied.push([bestX, bestY, w, h]);
    }

    if (isArray) {
      const result = new Array(count);
      for (let i = 0; i < count; i++) result[i] = placements.get(i);
      return result;
    }
    const result = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      result[k] = placements.get(k);
    }
    return result;
  }

  function remapUv(u, v, placement, imgW, imgH, pageSize = 256) {
    const px = placement[0];
    const py = placement[1];
    const cu = Math.min(1.0, Math.max(0.0, Number(u)));
    const cv = Math.min(1.0, Math.max(0.0, Number(v)));
    return [(px + cu * imgW) / pageSize, (py + cv * imgH) / pageSize];
  }

  // Matches numpy.round (IEEE 754 round-half-to-even) for non-negative values.
  function roundHalfToEven(x) {
    const f = Math.floor(x);
    const diff = x - f;
    if (diff > 0.5) return f + 1;
    if (diff < 0.5) return f;
    return (f & 1) === 0 ? f : f + 1;
  }

  function normalizeRgbaInput(input, width, height) {
    let data = input;
    let w = width;
    let h = height;
    if (input && typeof input === 'object' && !ArrayBuffer.isView(input) && !Array.isArray(input)) {
      data = input.data;
      if (w === undefined) w = input.width;
      if (h === undefined) h = input.height;
    }
    if (!data || typeof data.length !== 'number') {
      throw new Error('Expected RGBA typed array, array, or {data, width, height}');
    }

    let pixelCount;
    let channels;
    if (w !== undefined && h !== undefined) {
      if (!Number.isInteger(w) || !Number.isInteger(h) || w < 0 || h < 0) {
        throw new Error(`Invalid image dimensions ${w}x${h}`);
      }
      pixelCount = w * h;
      if (data.length === pixelCount * 4) {
        channels = 4;
      } else if (data.length === pixelCount * 3) {
        channels = 3;
      } else {
        throw new Error(`Expected ${pixelCount * 4} (RGBA) or ${pixelCount * 3} (RGB) bytes, got ${data.length}`);
      }
    } else {
      if (data.length % 4 !== 0) {
        throw new Error(`Expected RGBA array length divisible by 4, got ${data.length}`);
      }
      pixelCount = data.length / 4;
      channels = 4;
    }

    const rgba = new Uint8Array(pixelCount * 4);
    if (channels === 4) {
      for (let i = 0; i < rgba.length; i++) rgba[i] = data[i] & 0xff;
    } else {
      for (let p = 0; p < pixelCount; p++) {
        rgba[p * 4] = data[p * 3] & 0xff;
        rgba[p * 4 + 1] = data[p * 3 + 1] & 0xff;
        rgba[p * 4 + 2] = data[p * 3 + 2] & 0xff;
        rgba[p * 4 + 3] = 255;
      }
    }
    return {rgba, pixelCount};
  }

  function quantise16(input, width, height) {
    const {rgba, pixelCount} = normalizeRgbaInput(input, width, height);

    const transMask = new Uint8Array(pixelCount);
    let hasTrans = false;
    let opaqueCount = 0;
    const colorMap = new Map(); // packed uint32 -> count

    for (let p = 0; p < pixelCount; p++) {
      const off = p * 4;
      const a = rgba[off + 3];
      if (a < ALPHA_TRANSPARENT) {
        transMask[p] = 1;
        hasTrans = true;
      } else {
        opaqueCount++;
        const key = ((rgba[off] << 24) | (rgba[off + 1] << 16) | (rgba[off + 2] << 8) | a) >>> 0;
        colorMap.set(key, (colorMap.get(key) || 0) + 1);
      }
    }

    if (opaqueCount === 0) {
      return {
        palette: new Uint8Array([0, 0, 0, 0]),
        indices: new Uint8Array(pixelCount),
        colorCount: 1,
      };
    }

    // Sort unique opaque colours lexicographically by (R, G, B, A), matching np.unique(..., axis=0).
    const sortedKeys = Array.from(colorMap.keys()).sort((a, b) => a - b);
    const uniqLen = sortedKeys.length;
    const keyToUniq = new Map();
    const uniqCols = new Array(uniqLen);
    const uniqCounts = new Array(uniqLen);
    for (let i = 0; i < uniqLen; i++) {
      const k = sortedKeys[i];
      keyToUniq.set(k, i);
      uniqCols[i] = [(k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff];
      uniqCounts[i] = colorMap.get(k);
    }

    const maxOpaque = hasTrans ? 15 : 16;

    if (uniqLen <= maxOpaque) {
      const totalColors = hasTrans ? uniqLen + 1 : uniqLen;
      const palette = new Uint8Array(totalColors * 4);
      const palStart = hasTrans ? 1 : 0;
      for (let i = 0; i < uniqLen; i++) {
        const c = uniqCols[i];
        const o = (palStart + i) * 4;
        palette[o] = c[0];
        palette[o + 1] = c[1];
        palette[o + 2] = c[2];
        palette[o + 3] = c[3];
      }
      const indices = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) {
        if (transMask[p]) {
          indices[p] = 0;
        } else {
          const off = p * 4;
          const key = ((rgba[off] << 24) | (rgba[off + 1] << 16) | (rgba[off + 2] << 8) | rgba[off + 3]) >>> 0;
          indices[p] = keyToUniq.get(key) + palStart;
        }
      }
      return {palette, indices, colorCount: totalColors};
    }

    // Deterministic median cut on weighted unique opaque RGBA colours.
    const buckets = [{cols: uniqCols, cnts: uniqCounts}];
    while (buckets.length < maxOpaque) {
      let bestI = -1;
      let bestRng = -1;
      let bestSum = -1;
      for (let bi = 0; bi < buckets.length; bi++) {
        const {cols, cnts} = buckets[bi];
        if (cols.length <= 1) continue;
        let min0 = 255, max0 = 0;
        let min1 = 255, max1 = 0;
        let min2 = 255, max2 = 0;
        let min3 = 255, max3 = 0;
        let sum = 0;
        for (let i = 0; i < cols.length; i++) {
          const c = cols[i];
          if (c[0] < min0) min0 = c[0]; if (c[0] > max0) max0 = c[0];
          if (c[1] < min1) min1 = c[1]; if (c[1] > max1) max1 = c[1];
          if (c[2] < min2) min2 = c[2]; if (c[2] > max2) max2 = c[2];
          if (c[3] < min3) min3 = c[3]; if (c[3] > max3) max3 = c[3];
          sum += cnts[i];
        }
        const rng = Math.max(max0 - min0, max1 - min1, max2 - min2, max3 - min3);
        if (rng > bestRng || (rng === bestRng && sum > bestSum)) {
          bestRng = rng;
          bestSum = sum;
          bestI = bi;
        }
      }
      if (bestI < 0) break;

      const {cols, cnts} = buckets.splice(bestI, 1)[0];
      const mins = [255, 255, 255, 255];
      const maxs = [0, 0, 0, 0];
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        for (let ch = 0; ch < 4; ch++) {
          if (c[ch] < mins[ch]) mins[ch] = c[ch];
          if (c[ch] > maxs[ch]) maxs[ch] = c[ch];
        }
      }
      let splitCh = 0;
      let splitRng = maxs[0] - mins[0];
      for (let ch = 1; ch < 4; ch++) {
        const r = maxs[ch] - mins[ch];
        if (r > splitRng) {
          splitRng = r;
          splitCh = ch;
        }
      }

      const order = new Array(cols.length);
      for (let i = 0; i < cols.length; i++) order[i] = i;
      order.sort((ia, ib) => {
        const a = cols[ia];
        const b = cols[ib];
        return (a[splitCh] - b[splitCh]) ||
          (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]);
      });

      const sCols = new Array(cols.length);
      const sCnts = new Array(cols.length);
      let totalCnt = 0;
      for (let i = 0; i < order.length; i++) {
        sCols[i] = cols[order[i]];
        sCnts[i] = cnts[order[i]];
        totalCnt += sCnts[i];
      }

      const half = totalCnt / 2.0;
      let cum = 0;
      let mid = sCols.length;
      for (let i = 0; i < sCnts.length; i++) {
        cum += sCnts[i];
        if (cum > half) {
          mid = i;
          break;
        }
      }
      mid = Math.max(1, Math.min(sCols.length - 1, mid));
      buckets.push({cols: sCols.slice(0, mid), cnts: sCnts.slice(0, mid)});
      buckets.push({cols: sCols.slice(mid), cnts: sCnts.slice(mid)});
    }

    const centroidSet = new Set();
    for (let bi = 0; bi < buckets.length; bi++) {
      const {cols, cnts} = buckets[bi];
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, wSum = 0;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        const w = cnts[i];
        s0 += c[0] * w;
        s1 += c[1] * w;
        s2 += c[2] * w;
        s3 += c[3] * w;
        wSum += w;
      }
      const r = roundHalfToEven(s0 / wSum) & 0xff;
      const g = roundHalfToEven(s1 / wSum) & 0xff;
      const b = roundHalfToEven(s2 / wSum) & 0xff;
      let a = roundHalfToEven(s3 / wSum) & 0xff;
      if (a < ALPHA_TRANSPARENT) a = ALPHA_TRANSPARENT;
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      centroidSet.add(key);
    }

    const opaqueKeys = Array.from(centroidSet).sort((a, b) => a - b);
    const opaquePal = opaqueKeys.map(k => [
      (k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff,
    ]);

    const nearest = new Uint8Array(uniqLen);
    for (let u = 0; u < uniqLen; u++) {
      const c = uniqCols[u];
      let bestP = 0;
      let bestDist = Infinity;
      for (let p = 0; p < opaquePal.length; p++) {
        const pc = opaquePal[p];
        const d0 = c[0] - pc[0];
        const d1 = c[1] - pc[1];
        const d2 = c[2] - pc[2];
        const d3 = c[3] - pc[3];
        const dist = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3;
        if (dist < bestDist) {
          bestDist = dist;
          bestP = p;
        }
      }
      nearest[u] = bestP;
    }

    const palStart = hasTrans ? 1 : 0;
    const totalColors = opaquePal.length + palStart;
    const palette = new Uint8Array(totalColors * 4);
    for (let p = 0; p < opaquePal.length; p++) {
      const pc = opaquePal[p];
      const o = (palStart + p) * 4;
      palette[o] = pc[0];
      palette[o + 1] = pc[1];
      palette[o + 2] = pc[2];
      palette[o + 3] = pc[3];
    }

    const indices = new Uint8Array(pixelCount);
    for (let p = 0; p < pixelCount; p++) {
      if (transMask[p]) {
        indices[p] = 0;
      } else {
        const off = p * 4;
        const key = ((rgba[off] << 24) | (rgba[off + 1] << 16) | (rgba[off + 2] << 8) | rgba[off + 3]) >>> 0;
        indices[p] = nearest[keyToUniq.get(key)] + palStart;
      }
    }

    return {palette, indices, colorCount: totalColors};
  }

  return {
    ALPHA_TRANSPARENT,
    packImages,
    remapUv,
    quantise16,
    pack_images: packImages,
    remap_uv: remapUv,
    quantise_16: quantise16,
  };
});
