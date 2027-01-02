/* Browser-safe BAG2 costume geometry & edited GLB reader ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py and bag2gltf.py. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeGeometry = api;
})(globalThis, function (root) {
  'use strict';

  const SCALE = 25000.0;
  const DECAL_OFFSET = 16.0;
  const SEMI_COL_TYPES = new Set([18, 19, 20, 21, 22, 23, 30, 31]);

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-geometry.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);
  const getModelEncode = () => dep('ModelEncode', './model-encode.js', false);
  const getTexturePagePack = () => dep('TexturePagePack', './texture-page-pack.js', false);
  const getFaceCopies = () => dep('FaceCopies', './face-copies.js', false);
  const _ct = dep('CostumeTextures', './costume-textures.js', true);
  const MAT_RE = (_ct && _ct.MAT_RE) || /^(tex|dtex|col)(?:_s(\d+)_p(\d+))?(_semi)?$/;

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  const dvOf = u8 => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const clampInt = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function pyRepr(v) {
    if (v === undefined || v === null) return 'None';
    if (typeof v === 'string') {
      return v.includes("'") && !v.includes('"')
        ? '"' + v.replace(/\\/g, '\\\\') + '"'
        : "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
    }
    return String(v);
  }

  function getPrimDef(primTable, k) {
    if (!primTable || typeof primTable !== 'object') throw new Error('primTable (bag2_primtable.json) is required');
    const t = primTable instanceof Map
      ? (primTable.has(k) ? primTable.get(k) : primTable.get(String(k)))
      : (Object.prototype.hasOwnProperty.call(primTable, k) ? primTable[k] : primTable[String(k)]);
    if (!t) throw new Error(`unknown primitive type ${k} in primTable`);
    return t;
  }

  function normaliseImg(img, label) {
    if (!img || typeof img !== 'object') throw new Error(`${label}: decodeImage must return {data, width, height}`);
    const {width, height} = img;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error(`${label}: decoded image must have positive integer width and height`);
    }
    const data = toU8(img.data, `${label}.data`);
    if (data.length !== width * height * 4) {
      throw new Error(`${label}: decoded RGBA length ${data.length} does not match ${width}x${height}x4`);
    }
    return {data, width, height};
  }

  function imagesEqual(a, b) {
    if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
    return true;
  }

  function mul3(a, b) {
    const out = new Float64Array(9);
    for (let r = 0; r < 3; r++) {
      const r3 = r * 3;
      out[r3] = a[r3] * b[0] + a[r3 + 1] * b[3] + a[r3 + 2] * b[6];
      out[r3 + 1] = a[r3] * b[1] + a[r3 + 1] * b[4] + a[r3 + 2] * b[7];
      out[r3 + 2] = a[r3] * b[2] + a[r3 + 1] * b[5] + a[r3 + 2] * b[8];
    }
    return out;
  }

  // a * b + c rounded once, as numpy's matrix product does on current PCs. Rounding twice can differ in the last bit,
  // which changes a tie when a position is rounded to a whole number (4 of 20 random costumes in the tests).
  const FMA_SPLIT = 134217729;
  function fma(a, b, c) {
    if (a === 0 || b === 0) return a * b + c;
    if (c === 0) return a * b;
    const p = a * b;
    const ca = FMA_SPLIT * a, ah = ca - (ca - a), al = a - ah;
    const cb = FMA_SPLIT * b, bh = cb - (cb - b), bl = b - bh;
    const pe = ((ah * bh - p) + ah * bl + al * bh) + al * bl;
    const s = p + c, v = s - p;
    const se = (p - (s - v)) + (c - v);
    return s + (pe + se);
  }
  const xformPt = (m, x, y, z) => [
    fma(m[2], z, m[0] * x) + fma(m[3], 1, m[1] * y),
    fma(m[6], z, m[4] * x) + fma(m[7], 1, m[5] * y),
    fma(m[10], z, m[8] * x) + fma(m[11], 1, m[9] * y),
  ];

  const xformVec = (m, x, y, z) => [
    m[0] * x + m[1] * y + m[2] * z,
    m[4] * x + m[5] * y + m[6] * z,
    m[8] * x + m[9] * y + m[10] * z,
  ];

  // ---------------------------------------------------------------- bag2gltf.py ports
  function timParse(b) {
    const bytes = toU8(b, 'timParse');
    if (bytes.length < 12) throw new Error(`timParse: buffer too short (${bytes.length} bytes)`);
    const dv = dvOf(bytes);
    const flags = dv.getUint32(4, true);
    const bpp = flags & 7;
    let o = 8, clut = null, clutRows = 0, clutCols = 0;
    if (flags & 8) {
      if (o + 12 > bytes.length) throw new Error('timParse: truncated CLUT header');
      const L = dv.getUint32(o, true);
      clutCols = dv.getUint16(o + 8, true);
      clutRows = dv.getUint16(o + 10, true);
      if (o + 12 + 2 * clutCols * clutRows > bytes.length) throw new Error('timParse: truncated CLUT data');
      clut = new Uint16Array(clutCols * clutRows);
      for (let i = 0; i < clut.length; i++) clut[i] = dv.getUint16(o + 12 + 2 * i, true);
      o += L;
    }
    if (o + 12 > bytes.length) throw new Error('timParse: truncated pixel header');
    const w = dv.getUint16(o + 8, true), h = dv.getUint16(o + 10, true);
    if (o + 12 + 2 * w * h > bytes.length) throw new Error('timParse: truncated pixel data');
    let idx, width;
    if (bpp === 0) {
      width = w * 4;
      idx = new Uint8Array(h * width);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const pix = dv.getUint16(o + 12 + (y * w + x) * 2, true);
          const p = y * width + x * 4;
          idx[p] = pix & 15; idx[p + 1] = (pix >>> 4) & 15;
          idx[p + 2] = (pix >>> 8) & 15; idx[p + 3] = (pix >>> 12) & 15;
        }
      }
    } else if (bpp === 1) {
      width = w * 2;
      idx = new Uint8Array(h * width);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const pix = dv.getUint16(o + 12 + (y * w + x) * 2, true);
          const p = y * width + x * 2;
          idx[p] = pix & 255; idx[p + 1] = (pix >>> 8) & 255;
        }
      }
    } else {
      width = w;
      idx = new Uint16Array(h * w);
      for (let i = 0; i < h * w; i++) idx[i] = dv.getUint16(o + 12 + 2 * i, true);
    }
    return {bpp, clut, clutRows, clutCols, idx, width, height: h};
  }

  function rotMatrix(rx, ry, rz) {
    const k = (2 * Math.PI) / 4096;
    const ca = Math.cos(rx * k), sa = Math.sin(rx * k);
    const cb = Math.cos(ry * k), sb = Math.sin(ry * k);
    const cc = Math.cos(rz * k), sc = Math.sin(rz * k);
    const X = new Float64Array([1, 0, 0, 0, ca, -sa, 0, sa, ca]);
    const Y = new Float64Array([cb, 0, sb, 0, 1, 0, -sb, 0, cb]);
    const Z = new Float64Array([cc, -sc, 0, sc, cc, 0, 0, 0, 1]);
    return mul3(mul3(Z, Y), X);
  }

  function nodeLocal(xf, scale, parentAcc) {
    const bytes = toU8(xf, 'nodeLocal');
    if (bytes.length < 40) throw new Error(`nodeLocal: expected 40-byte transform, got ${bytes.length}`);
    const dv = dvOf(bytes);
    const R = rotMatrix(dv.getInt16(0, true), dv.getInt16(2, true), dv.getInt16(4, true));
    const sx = dv.getInt32(8, true) / 4096, sy = dv.getInt32(12, true) / 4096, sz = dv.getInt32(16, true) / 4096;
    const tx = (dv.getInt32(24, true) * parentAcc[0]) / scale;
    const ty = (dv.getInt32(28, true) * parentAcc[1]) / scale;
    const tz = (dv.getInt32(32, true) * parentAcc[2]) / scale;
    const m = new Float64Array([R[0], R[1], R[2], tx, R[3], R[4], R[5], ty, R[6], R[7], R[8], tz, 0, 0, 0, 1]);
    return [m, R, [1.0, 1.0, 1.0], [tx, ty, tz], [parentAcc[0] * sx, parentAcc[1] * sy, parentAcc[2] * sz]];
  }

  function handPlace(nodes, world, local, parent, hands, scale) {
    const {mul4} = getGlbReader();
    const cand = new Map();
    const codes = hands && hands.codes ? Object.values(hands.codes) : [];
    for (const c of codes) {
      for (const [f, h] of (c.links || [])) {
        if (h !== null && h !== undefined) {
          let arr = cand.get(h);
          if (!arr) { arr = []; cand.set(h, arr); }
          if (!arr.includes(f)) arr.push(f);
        }
      }
    }
    const src = new Map();
    if (hands && hands.copies) {
      for (const d of Object.keys(hands.copies)) src.set(Number(d), hands.copies[d][0]);
    }
    for (const c of codes) {
      if (c.copies) {
        for (const d of Object.keys(c.copies)) {
          const dk = Number(d);
          if (!src.has(dk)) src.set(dk, c.copies[d][0]);
        }
      }
    }
    const L = (k, acc) => nodeLocal(nodes[src.has(k) ? src.get(k) : k].xform, scale, acc);
    const done = new Set();
    for (let k = 0; k < nodes.length; k++) if (!cand.has(k)) done.add(k);
    const todo = new Map(cand);
    for (let pass = 0; pass < nodes.length && todo.size > 0; pass++) {
      for (const k of Array.from(todo.keys())) {
        const ps = todo.get(k);
        let p, loc, m;
        if (ps.length === 1) {
          p = ps[0];
          if (!done.has(p)) continue;
          loc = L(k, local[p][4]); m = loc[0];
        } else {
          const tops = new Set();
          let blocked = false;
          for (const q of ps) { if (!done.has(q)) { blocked = true; break; } tops.add(parent[q]); }
          if (blocked) continue;
          if (tops.size === 1) {
            p = parent[ps[0]];
            const lp = L(ps[0], local[p][4]);
            loc = L(k, lp[4]); m = mul4(lp[0], loc[0]);
          } else {
            p = ps[0]; loc = L(k, local[p][4]); m = loc[0];
          }
        }
        parent[k] = p; world[k] = mul4(world[p], m);
        local[k] = [m, null, null, null, loc[4]];
        done.add(k); todo.delete(k);
      }
    }
    return parent;
  }

  function build(modelBytes, scale, handsOrOpts, maybeOpts) {
    const ME = getModelEncode();
    const {identity4, mul4} = getGlbReader();
    let hands = null, opts = {};
    if (handsOrOpts && typeof handsOrOpts === 'object' && !Object.prototype.hasOwnProperty.call(handsOrOpts, 'codes') && maybeOpts === undefined) {
      opts = handsOrOpts; hands = opts.hands || null;
    } else {
      hands = handsOrOpts || null; opts = maybeOpts || {};
    }
    const primTable = opts.primTable || opts.PT || null;
    const decal = opts.decal === undefined ? DECAL_OFFSET : opts.decal;
    const owners = opts.owners || null;
    const mergeTwopass = Boolean(opts.mergeTwopass !== undefined ? opts.mergeTwopass : opts.merge_twopass);
    const meshScale = Boolean(opts.meshScale !== undefined ? opts.meshScale : opts.mesh_scale);

    const bytes = toU8(modelBytes, 'build');
    const {nodes, order, end} = ME.parseModel(bytes);
    if (end !== bytes.length) throw new Error('model block not fully consumed');
    const n = nodes.length;
    const world = new Array(n).fill(null), local = new Array(n).fill(null);

    function W(i) {
      if (world[i] === null) {
        const p = nodes[i].a;
        const pw = p >= 0 ? W(p) : identity4();
        local[i] = nodeLocal(nodes[i].xform, scale, p >= 0 ? local[p][4] : [1.0, 1.0, 1.0]);
        world[i] = mul4(pw, local[i][0]);
      }
      return world[i];
    }
    for (let i = 0; i < n; i++) W(i);
    const parent = nodes.map(nd => nd.a);
    if (hands) handPlace(nodes, world, local, parent, hands, scale);

    const meshes = new Map();
    for (let i = 0; i < n; i++) if (nodes[i].mesh && nodes[i].mesh.type === 1) meshes.set(i, nodes[i].mesh);
    for (let i = 0; i < n; i++) if (nodes[i].type === 2 && meshes.has(nodes[i].ref)) meshes.set(i, meshes.get(nodes[i].ref));

    const gnorm = new Map();
    for (const [i, m] of meshes.entries()) {
      let j = m.x98;
      for (const [col, ns] of m.normal_groups) {
        const rgb = [col[0], col[1], col[2]];
        for (const v of ns) {
          const nv = xformVec(world[i], v[0] / 4096.0, v[1] / 4096.0, v[2] / 4096.0);
          const l = Math.hypot(nv[0], nv[1], nv[2]);
          gnorm.set(j++, [l ? [nv[0] / l, nv[1] / l, nv[2] / l] : nv, rgb]);
        }
      }
    }

    const gvert = new Map(), borrowed = new Map(), tris = [];
    let missing = 0;
    const colour = (r, col) => {
      if (col && col[0] === 'N') { const ni = ME.nfield(r, col); return gnorm.has(ni) ? gnorm.get(ni) : [null, [128, 128, 128]]; }
      if (col && col[0] === 'RGB') return [null, [r[col[1]], r[col[1] + 1], r[col[1] + 2]]];
      return [null, [128, 128, 128]];
    };

    for (const i of order) {
      if (!meshes.has(i)) continue;
      const m = meshes.get(i), acc = local[i][4];
      const wv = m.verts.map(v => {
        let vx = v[0] / scale, vy = v[1] / scale, vz = v[2] / scale;
        if (meshScale) { vx *= acc[0]; vy *= acc[1]; vz *= acc[2]; }
        return xformPt(world[i], vx, vy, vz);
      });
      for (const w of m.copy_out) gvert.set(w >>> 16, [wv[w & 0xff], i]);
      const buf = new Map(wv.map((p, k) => [k, [p, i]]));
      const bList = borrowed.get(i) || [];
      borrowed.set(i, bList);
      for (const w of m.copy_in) {
        const g = gvert.get(w & 0xffff);
        if (g !== undefined) { bList.push(g[1]); buf.set(w >>> 16, g); } else missing++;
      }
      if (!primTable) continue;
      for (const k of Object.keys(m.prims).map(Number).sort((a, b) => a - b)) {
        const t = getPrimDef(primTable, k), two = Boolean(t.twopass);
        for (const r of m.prims[k]) {
          const cs = [], base = [];
          let miss = false;
          for (const c of t.corners) {
            const e = buf.get(ME.fld(r, c.idx));
            const pos = e ? e[0] : null, joint = e ? e[1] : i;
            if (pos === null) miss = true;
            let [nrm, rgb] = colour(r, c.col);
            if (two) {
              base.push([pos, joint, nrm, rgb, null]);
              const [n2, rgb2] = colour(r, c.ocol);
              rgb = rgb2; if (n2 !== null) nrm = n2;
            }
            cs.push([pos, joint, nrm, rgb, t.textured ? [r[c.uv], r[c.uv + 1]] : null]);
          }
          if (miss) { missing++; continue; }
          const key = t.textured
            ? ['tex', r[t.flags] & 31, r[t.flags + 1], r[t.flags] >>> 5]
            : ['col', 0, 0, SEMI_COL_TYPES.has(k) ? 1 : 0];
          const ord3 = cs.length === 3 ? [[0, 1, 2]] : [[0, 1, 2], [1, 3, 2]];
          if (two && mergeTwopass) {
            const key2 = t.textured ? ['dtex', key[1], key[2], key[3]] : key;
            const cs2 = cs.map((c, idx) => [...c, base[idx][3]]);
            for (const [a, b_, c_] of ord3) { tris.push([key2, [cs2[a], cs2[b_], cs2[c_]]]); if (owners) owners.push(i); }
            continue;
          }
          let csOut = cs;
          if (two) {
            const ns = cs.map(c => c[2]).filter(v => v !== null);
            let nvx, nvy, nvz;
            if (ns.length) {
              nvx = ns.reduce((s, v) => s + v[0], 0) / ns.length;
              nvy = ns.reduce((s, v) => s + v[1], 0) / ns.length;
              nvz = ns.reduce((s, v) => s + v[2], 0) / ns.length;
            } else {
              const [p0, p1, p2] = [cs[0][0], cs[1][0], cs[2][0]];
              const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
              const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
              nvx = ay * bz - az * by; nvy = az * bx - ax * bz; nvz = ax * by - ay * bx;
            }
            const l = Math.hypot(nvx, nvy, nvz), s = l ? (decal / scale) / l : 0;
            csOut = cs.map(c => [[c[0][0] + nvx * s, c[0][1] + nvy * s, c[0][2] + nvz * s], c[1], c[2], c[3], c[4]]);
            for (const [a, b_, c_] of ord3) { tris.push([['col', 0, 0, 0], [base[a], base[b_], base[c_]]]); if (owners) owners.push(i); }
          }
          for (const [a, b_, c_] of ord3) { tris.push([key, [csOut[a], csOut[b_], csOut[c_]]]); if (owners) owners.push(i); }
        }
      }
    }

    const roots = [];
    for (let r = 0; r >= 0; r = nodes[r].d) roots.push(r);
    const subtree = (i, acc) => { while (i >= 0) { acc.add(i); subtree(nodes[i].c, acc); i = nodes[i].b; } };
    const first = new Set([roots[0]]);
    subtree(nodes[roots[0]].c, first);
    if (roots.length > 1 && !hands) {
      const second = new Set([roots[1]]);
      subtree(nodes[roots[1]].c, second);
      const secSorted = Array.from(second).sort((a, b) => a - b);
      for (const i of secSorted) {
        const counts = new Map();
        for (const j of (borrowed.get(i) || [])) if (first.has(j)) counts.set(j, (counts.get(j) || 0) + 1);
        if (counts.size) {
          let bestJ = -1, bestC = -1;
          for (const j of Array.from(counts.keys()).sort((a, b) => a - b)) {
            if (counts.get(j) > bestC) { bestC = counts.get(j); bestJ = j; }
          }
          parent[i] = bestJ;
        }
      }
      const dep = j => (nodes[j].a < 0 ? 0 : 1 + dep(nodes[j].a));
      const thresh = 25.0 / scale;
      for (const i of secSorted) {
        if ((borrowed.get(i) || []).some(j => first.has(j))) continue;
        const px = world[i][3], py = world[i][7], pz = world[i][11];
        let bestD = -1, bestJ = -1;
        for (const j of first) {
          if (Math.hypot(world[j][3] - px, world[j][7] - py, world[j][11] - pz) < thresh) {
            const dj = dep(j);
            if (dj > bestD || (dj === bestD && j > bestJ)) { bestD = dj; bestJ = j; }
          }
        }
        if (bestJ >= 0) parent[i] = bestJ;
      }
    }
    return {nodes, world, local, tris, missing, parent};
  }

  // ---------------------------------------------------------------- bag2_model_edit.py ports
  function matName(k, r, primTable) {
    const t = getPrimDef(primTable, k);
    if (!t.textured) return 'col' + (SEMI_COL_TYPES.has(k) ? '_semi' : '');
    const bytes = toU8(r, 'matName'), fb = bytes[t.flags];
    return `${t.twopass ? 'dtex' : 'tex'}_s${fb & 31}_p${bytes[t.flags + 1]}${fb >>> 5 ? '_semi' : ''}`;
  }

  // The attack-icon sheet sits at VRAM (960, 200), or (960, 176) in CE. Strike's first texture page is at (960, 256),
  // so x alone does not tell them apart.
  function texSlots(children) {
    if (!Array.isArray(children)) throw new Error('texSlots: children must be an array');
    const out = [];
    for (let ci = 0; ci < children.length; ci++) {
      const c = toU8(children[ci], `texSlots: child ${ci}`);
      if (c.length >= 16 && c[0] === 0x10 && c[1] === 0 && c[2] === 0 && c[3] === 0) {
        const dv = dvOf(c), f = dv.getUint32(4, true), L = (f & 8) ? dv.getUint32(8, true) : 0;
        if (8 + L + 8 <= c.length && !(dv.getUint16(8 + L + 4, true) === 960 && dv.getUint16(8 + L + 6, true) < 256)) {
          out.push(ci);
        }
      }
    }
    return out;
  }

  // Per axis, how far to shift the rounding in cornerKey so that no original vertex lies near a rounding
  // boundary: the boundary goes in the middle of the widest gap between the fractional parts. Without it a vertex
  // at 4186.5 rounds one way in the game's numbers and the other way after a GLB's 32-bit numbers.
  function keyGrid(points) {
    return [0, 1, 2].map(axis => {
      const fr = Array.from(new Set(points.map(p => p[axis] - Math.floor(p[axis])))).sort((a, b) => a - b);
      let best = -1;
      let at = 0;
      for (let i = 0; i < fr.length; i++) {
        const next = i + 1 < fr.length ? fr[i + 1] : fr[0] + 1;
        if (next - fr[i] > best + 1e-9) {
          best = next - fr[i];
          at = (fr[i] + next) / 2;
        }
      }
      return at - 0.5;
    });
  }

  function cornerKey(pos, uv, grid = [0, 0, 0]) {
    const {roundHalfToEven} = getModelEncode();
    const p = pos.slice(0, 3).map((x, i) => roundHalfToEven(x - grid[i])).join(',');
    return uv === null || uv === undefined ? `${p}|null` : `${p}|${uv[0]},${uv[1]}`;
  }

  function faceKey(mat, corners, grid) {
    const uniq = new Set(corners.map(([p, uv]) => cornerKey(p, uv, grid)));
    return `${mat}::${Array.from(uniq).sort().join(';')}`;
  }

  function srgbToLin(x) {
    const c = Math.min(1.0, Math.max(0.0, x));
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linToSrgb(x) {
    const c = Math.min(1.0, Math.max(0.0, x));
    return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  function jointName(cos, i) {
    const t = cos.nodes[i].type;
    const what = t === 0 ? 'bone' : (t === 1 || t === 2) ? 'mesh' : t === 3 ? 'small' : t === 4 ? 'shadow' : 'node';
    return `node${String(i).padStart(2, '0')}_${what}`;
  }

  function mergeClashes(cos, dist = 0.0001) {
    const pts = new Map(), keys = [];
    for (const f of cos.faces) {
      for (const [p, j] of f.corners) {
        const sx = p[0] / SCALE || 0, sy = p[1] / SCALE || 0, sz = p[2] / SCALE || 0;
        const k = `${sx},${sy},${sz}`;
        let set = pts.get(k);
        if (!set) { set = new Set(); pts.set(k, set); keys.push([sx, sy, sz, set]); }
        set.add(j);
      }
    }
    const out = [];
    for (const [px, py, pz] of keys) {
      const bones = new Set();
      for (const [qx, qy, qz, bset] of keys) {
        if (Math.max(Math.abs(qx - px), Math.abs(qy - py), Math.abs(qz - pz)) < dist) {
          for (const b of bset) bones.add(b);
        }
      }
      if (bones.size > 1) out.push([px, py, pz]);
    }
    return out;
  }

  /* One costume, from an archive row or, with options.parts = { model, tims }, from a model block and parsed pictures
     that come from somewhere else (bag1-model.js). */
  class Costume {
    constructor(binbytes, e, options) {
      const opts = options || {};
      const primTable = opts.primTable || opts.PT;
      if (!primTable) throw new Error('Costume requires options.primTable (bag2_primtable.json)');
      const ME = getModelEncode();
      this.primTable = primTable;
      this.e = e;
      const parts = opts.parts || null;
      this.entry = parts ? null : ME.entry(binbytes, e);
      this.children = parts ? [parts.model] : ME.kids(this.entry);
      this.model = this.children[0];
      ({nodes: this.nodes, order: this.order, spans: this.spans} = ME.nodeSpans(this.model));
      const handTable = opts.handTable || opts.HT || null;
      let hands = opts.hands !== undefined
        ? opts.hands
        : (handTable && Object.prototype.hasOwnProperty.call(handTable, String(e)) ? handTable[String(e)] : null);
      if (opts.hands === undefined && hands && typeof hands.nodes === 'number' && hands.nodes !== this.nodes.length) {
        hands = null;
      }
      ({world: this.world, parent: this.parent} = build(this.model, 1.0, hands, {primTable}));

      this.meshes = {};
      for (let i = 0; i < this.nodes.length; i++) if (this.nodes[i].type === 1) this.meshes[i] = this.nodes[i].mesh;
      this.draw = this.order.filter(i => Object.prototype.hasOwnProperty.call(this.meshes, i));
      this.rank = {};
      this.draw.forEach((i, k) => { this.rank[i] = k; });

      if (parts) {
        this.texRow = null;
        this.tex_entry = this.texEntry = null;
        this.tex_children = this.texChildren = [];
        this.tims = parts.tims;
        this.slots = parts.tims.map((_, i) => i);
        this.faces = this._faces();
        return;
      }
      const texRow = opts.texRow !== undefined && opts.texRow !== null ? opts.texRow : (e - 36);
      this.texRow = texRow;
      this.tex_entry = this.texEntry = ME.entry(binbytes, texRow);
      this.tex_children = this.texChildren = ME.kids(this.tex_entry);
      this.slots = texSlots(this.tex_children);
      this.tims = this.slots.map(ci => timParse(this.tex_children[ci]));
      this.faces = this._faces();
    }

    _faces() {
      const ME = getModelEncode(), shared = new Map(), faces = [];
      for (const i of this.draw) {
        const m = this.meshes[i], wv = m.verts.map(v => xformPt(this.world[i], v[0], v[1], v[2]));
        for (const w of m.copy_out) shared.set(w >>> 16, [wv[w & 0xff], i]);
        const buf = new Map(wv.map((p, k) => [k, [p, i]]));
        for (const w of m.copy_in) buf.set(w >>> 16, shared.get(w & 0xffff));
        for (const k of Object.keys(m.prims).map(Number).sort((a, b) => a - b)) {
          const t = getPrimDef(this.primTable, k);
          for (const r of m.prims[k]) {
            const cs = t.corners.map(c => {
              const li = ME.fld(r, c.idx), [p, j] = buf.get(li);
              return [p, j, li, t.textured ? [r[c.uv], r[c.uv + 1]] : null];
            });
            faces.push({owner: i, type: k, rec: r, corners: cs, mat: matName(k, r, this.primTable)});
          }
        }
      }
      return faces;
    }

    normalTable() {
      const out = {};
      for (const i of this.draw) {
        const m = this.meshes[i];
        let j = m.x98;
        for (const [col, ns] of m.normal_groups) {
          const rgb = [col[0], col[1], col[2]];
          for (const n of ns) {
            const v = xformVec(this.world[i], n[0] / 4096, n[1] / 4096, n[2] / 4096);
            const l = Math.hypot(v[0], v[1], v[2]) || 1;
            out[j++] = [[v[0] / l, v[1] / l, v[2] / l], rgb];
          }
        }
      }
      return out;
    }

    normal_table() { return this.normalTable(); }

    // Faces of the other models in this costume (second dancer, props: children[2+]), cached on first use.
    _otherModelFaces() {
      if (this._otherFaces) return this._otherFaces;
      const faces = [];
      for (let i = 2; i < this.children.length; i++) {
        try {
          const sub = new Costume(null, this.e, {
            primTable: this.primTable,
            hands: null,
            parts: {model: this.children[i], tims: this.tims},
          });
          for (const f of sub.faces) faces.push(f);
        } catch (_) {
          // Skip children that cannot be parsed as a model.
        }
      }
      this._otherFaces = faces;
      return faces;
    }

    // Texture areas and palette rows on `slot` that other models in this costume (children[2+]) still use.
    otherUse(slot) {
      const areaMap = new Map();
      const rowSet = new Set();
      for (const f of this._otherModelFaces()) {
        const m = MAT_RE.exec(f.mat);
        if (!m || m[1] === 'col') continue;
        if (Number(m[2]) !== slot) continue;
        rowSet.add(Number(m[3]));
        let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
        for (const c of f.corners) {
          const uv = c[3];
          if (!uv) continue;
          if (uv[0] < minU) minU = uv[0];
          if (uv[0] > maxU) maxU = uv[0];
          if (uv[1] < minV) minV = uv[1];
          if (uv[1] > maxV) maxV = uv[1];
        }
        if (minU <= maxU && minV <= maxV) {
          const rect = [minU, minV, maxU - minU + 1, maxV - minV + 1];
          areaMap.set(rect.join(','), rect);
        }
      }
      const uniq = Array.from(areaMap.values());
      const areas = uniq.filter((a, ai) => !uniq.some((b, bi) =>
        bi !== ai && b[0] <= a[0] && b[1] <= a[1] && b[0] + b[2] >= a[0] + a[2] && b[1] + b[3] >= a[1] + a[3]
      ));
      areas.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]));
      const rows = Array.from(rowSet).sort((a, b) => a - b);
      return {areas, rows};
    }

    // The page this dancer draws most from. The other pages also hold attack effects that no model draws.
    mainSlot() {
      if (this._mainSlot !== undefined) return this._mainSlot;
      const used = new Map();
      for (const f of this.faces) {
        const m = MAT_RE.exec(f.mat);
        if (!m || m[1] === 'col' || !f.corners[0][3]) continue;
        const us = f.corners.map(c => c[3][0]), vs = f.corners.map(c => c[3][1]), slot = Number(m[2]);
        if (!used.has(slot)) used.set(slot, new Uint8Array(65536));
        for (let y = Math.min(...vs); y <= Math.max(...vs); y++) used.get(slot).fill(1, y * 256 + Math.min(...us), y * 256 + Math.max(...us) + 1);
      }
      let best = -1, most = -1; // -1: this dancer draws from no page
      for (const [slot, mask] of used) { const n = mask.reduce((a, b) => a + b, 0); if (n > most || (n === most && slot < best)) { best = slot; most = n; } }
      return (this._mainSlot = best);
    }

    // What new pictures must stay off on a page. base: other models, face copies and the name in the score bar.
    // areas: base plus, outside the main page, every other graphic that no model draws (attack effects).
    // rows: palettes that are free to use; spareRows: palettes no model uses that may belong to an effect. Cached per slot.
    keepOff(slot) {
      if (!this._keepOff) this._keepOff = new Map();
      if (this._keepOff.has(slot)) return this._keepOff.get(slot);

      const ME = getModelEncode();
      const FC = dep('FaceCopies', './face-copies.js', true);
      const characterId = ME && typeof ME.characterOf === 'function' ? ME.characterOf(this.e) : null;
      const costume = this.e >= 195 ? 1 : 0;
      const hasFc = Boolean(FC && characterId !== null && characterId !== undefined);

      // Own face boxes and rows on this page, plus face-frame source boxes (replaced, so free).
      const ownBoxes = [];
      const ownRowSet = new Set();
      for (const f of this.faces) {
        const m = MAT_RE.exec(f.mat);
        if (!m || m[1] === 'col') continue;
        if (Number(m[2]) !== slot) continue;
        ownRowSet.add(Number(m[3]));
        let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
        for (const c of f.corners) {
          const uv = c[3];
          if (!uv) continue;
          if (uv[0] < minU) minU = uv[0];
          if (uv[0] > maxU) maxU = uv[0];
          if (uv[1] < minV) minV = uv[1];
          if (uv[1] > maxV) maxV = uv[1];
        }
        if (minU <= maxU && minV <= maxV) {
          ownBoxes.push([minU, minV, maxU - minU + 1, maxV - minV + 1]);
        }
      }
      if (hasFc) {
        const maxSlot = Math.max(this.tims ? this.tims.length : 0, 4);
        for (let s = 0; s < maxSlot; s++) {
          for (const a of FC.areas(characterId, costume, s)) {
            for (const src of (a.from || [])) {
              if (src.s === slot) ownBoxes.push(src.r);
            }
          }
        }
      }

      const other = this.otherUse(slot);
      const areaMap = new Map();
      for (const r of other.areas) areaMap.set(r.join(','), r);
      if (hasFc) {
        for (const a of FC.areas(characterId, costume, slot)) {
          areaMap.set(a.r.join(','), a.r);
        }
        for (const r of FC.label(characterId, costume, slot)) areaMap.set(r.join(','), r);
      }
      const base = Array.from(areaMap.values());
      const main = slot === this.mainSlot();

      // Leftover graphics on full 4-bit pages: 8x8 cells with non-background texels outside own boxes.
      const t = this.tims && this.tims[slot];
      if (!main && t && t.bpp === 0 && t.width === 256 && t.height === 256 && t.idx) {
        const isOwn = new Uint8Array(256 * 256);
        for (const [bx, by, bw, bh] of ownBoxes) {
          const x0 = Math.max(0, bx), y0 = Math.max(0, by);
          const x1 = Math.min(256, bx + bw), y1 = Math.min(256, by + bh);
          for (let y = y0; y < y1; y++) {
            const off = y * 256;
            for (let x = x0; x < x1; x++) isOwn[off + x] = 1;
          }
        }
        // Per 8x8 cell: -1 = no texel outside own, 0..15 = one single index, -2 = mixed indices.
        const cellVal = new Int8Array(32 * 32);
        for (let cy = 0; cy < 32; cy++) {
          for (let cx = 0; cx < 32; cx++) {
            let val = -1;
            for (let dy = 0; dy < 8 && val !== -2; dy++) {
              const rowOff = (cy * 8 + dy) * 256 + cx * 8;
              for (let dx = 0; dx < 8; dx++) {
                const p = rowOff + dx;
                if (isOwn[p]) continue;
                const v = t.idx[p];
                if (val === -1) val = v;
                else if (val !== v) { val = -2; break; }
              }
            }
            cellVal[cy * 32 + cx] = val;
          }
        }
        const leftover = new Uint8Array(32 * 32);
        for (let cy = 0; cy < 32; cy++) {
          for (let cx = 0; cx < 32; cx++) {
            const val = cellVal[cy * 32 + cx];
            if (val === -1 || val === 0) continue;
            if (val === -2) { leftover[cy * 32 + cx] = 1; continue; }
            let flatBg = true;
            for (let ny = Math.max(0, cy - 1); ny <= Math.min(31, cy + 1) && flatBg; ny++) {
              for (let nx = Math.max(0, cx - 1); nx <= Math.min(31, cx + 1); nx++) {
                if (nx === cx && ny === cy) continue;
                const nval = cellVal[ny * 32 + nx];
                if (nval !== val && nval !== -1) { flatBg = false; break; }
              }
            }
            if (!flatBg) leftover[cy * 32 + cx] = 1;
          }
        }
        // Merge leftover cells into horizontal runs, then join equal runs across neighbouring rows.
        let active = new Map();
        const emitRect = r => {
          const rect = [r.cx0 * 8, r.cy0 * 8, (r.cx1 - r.cx0) * 8, (r.cy1 - r.cy0) * 8];
          areaMap.set(rect.join(','), rect);
        };
        for (let cy = 0; cy < 32; cy++) {
          const nextActive = new Map();
          let cx = 0;
          while (cx < 32) {
            if (!leftover[cy * 32 + cx]) { cx++; continue; }
            const cx0 = cx;
            while (cx < 32 && leftover[cy * 32 + cx]) cx++;
            const key = `${cx0},${cx}`;
            if (active.has(key)) {
              const r = active.get(key);
              r.cy1 = cy + 1;
              nextActive.set(key, r);
            } else {
              nextActive.set(key, {cx0, cy0: cy, cx1: cx, cy1: cy + 1});
            }
          }
          for (const [key, r] of active.entries()) {
            if (!nextActive.has(key)) emitRect(r);
          }
          active = nextActive;
        }
        for (const r of active.values()) emitRect(r);
      }

      const uniq = Array.from(areaMap.values());
      const areas = uniq.filter((a, ai) => !uniq.some((b, bi) =>
        bi !== ai && b[0] <= a[0] && b[1] <= a[1] && b[0] + b[2] >= a[0] + a[2] && b[1] + b[3] >= a[1] + a[3]
      ));
      areas.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]));

      const otherRowSet = new Set(other.rows);
      const fcRowSet = new Set(hasFc ? FC.rows(characterId, costume, slot) : []);
      const totalRows = t ? t.clutRows : 0;
      const rows = [];
      const spareRows = [];
      for (let r = 0; r < totalRows; r++) {
        if (otherRowSet.has(r) || fcRowSet.has(r)) continue;
        // Where the game copies palette rows, an unused row can be the source of such a copy.
        if (ownRowSet.has(r) || (main && !fcRowSet.size)) rows.push(r);
        else spareRows.push(r);
      }

      const res = {base, areas, rows, spareRows};
      this._keepOff.set(slot, res);
      return res;
    }
  }

  function materialProblems(g, imageOf) {
    try {
      const js = g && g.js ? g.js : {};
      const nodes = Array.isArray(js.nodes) ? js.nodes : [];
      const meshes = Array.isArray(js.meshes) ? js.meshes : [];
      const materials = Array.isArray(js.materials) ? js.materials : [];
      const textures = Array.isArray(js.textures) ? js.textures : [];
      const images = Array.isArray(js.images) ? js.images : [];

      const events = [];
      const unknown = new Map();
      const lostTex = new Map();
      const noUv = new Map();
      const clashGroups = new Map();
      const failedImg = new Set();

      const addObj = (map, type, key, objName) => {
        let list = map.get(key);
        if (!list) {
          list = [];
          map.set(key, list);
          events.push({type, key});
        }
        if (!list.includes(objName)) list.push(objName);
      };

      for (const n of nodes) {
        if (!n || n.mesh === undefined || n.mesh === null) continue;
        if (n.skin === undefined || n.skin === null) continue;
        const mesh = meshes[n.mesh];
        if (!mesh || !Array.isArray(mesh.primitives)) continue;
        const objName = String(
          (n.name !== undefined && n.name !== null && n.name !== '')
            ? n.name
            : (mesh.name !== undefined && mesh.name !== null ? mesh.name : '')
        );
        for (const prim of mesh.primitives) {
          if (!prim || (prim.mode === undefined ? 4 : prim.mode) !== 4) continue;
          const mi = prim.material;
          const hasMat = mi !== undefined && mi !== null && materials[mi];
          const origName = String(hasMat ? materials[mi].name : '(none)');
          let mname = origName.replace(/\.\d{3}$/, '');
          if (mname === 'under') continue;
          let mm = MAT_RE.exec(mname);
          if (!mm && mname.startsWith('dtex_') && mname.endsWith('_base')) {
            mm = MAT_RE.exec(mname.slice(0, -5));
            if (mm) mname = mname.slice(0, -5);
          }
          if (!mm) {
            addObj(unknown, 'unknown', origName, objName);
            continue;
          }
          const [, kind, slotStr, rowStr, semiStr] = mm;
          if (kind !== 'col') {
            const tex = (materials[mi].pbrMetallicRoughness || {}).baseColorTexture;
            if (tex === undefined || tex === null) {
              addObj(lostTex, 'lostTex', origName, objName);
            } else if (typeof imageOf === 'function') {
              const texObj = textures[tex.index];
              const imgIdx = texObj ? texObj.source : undefined;
              if (imgIdx !== undefined && imgIdx !== null && !failedImg.has(imgIdx)) {
                let img = null;
                try {
                  img = imageOf(imgIdx, `material ${mname}`);
                } catch (_) {
                  failedImg.add(imgIdx);
                }
                if (img) {
                  const keyStr = `${Number(slotStr)},${Number(rowStr)},${semiStr ? 1 : 0}`;
                  let grp = clashGroups.get(keyStr);
                  if (!grp) {
                    grp = {slotStr, rowStr, entries: new Map()};
                    clashGroups.set(keyStr, grp);
                    events.push({type: 'clash', key: keyStr});
                  }
                  let ent = grp.entries.get(mi);
                  if (!ent) {
                    const rawIm = images[imgIdx];
                    const imgName = rawIm && typeof rawIm.name === 'string' && rawIm.name.length > 0 ? rawIm.name : null;
                    ent = {
                      material: origName,
                      image: imgName,
                      size: `${img.width}x${img.height}`,
                      objects: [],
                      _img: img,
                    };
                    grp.entries.set(mi, ent);
                  }
                  if (!ent.objects.includes(objName)) ent.objects.push(objName);
                }
              }
            }
            const a = prim.attributes || {};
            if (a.TEXCOORD_0 === undefined) {
              addObj(noUv, 'noUv', origName, objName);
            }
          }
        }
      }

      const out = [];
      for (const ev of events) {
        if (ev.type === 'unknown') {
          out.push(
            `material ${pyRepr(ev.key).replace(/\r/g, '\\r').replace(/\n/g, '\\n')} is not one of the exported materials ` +
            `(tex_sS_pR, dtex_sS_pR, col): assign an existing material to new faces [used on: ${JSON.stringify(unknown.get(ev.key))}]`
          );
        } else if (ev.type === 'lostTex') {
          out.push(`material ${ev.key} lost its texture [used on: ${JSON.stringify(lostTex.get(ev.key))}]`);
        } else if (ev.type === 'noUv') {
          out.push(`faces with material ${ev.key} have no UVs [used on: ${JSON.stringify(noUv.get(ev.key))}]`);
        } else if (ev.type === 'clash') {
          const grp = clashGroups.get(ev.key);
          const pics = [];
          const list = [];
          for (const ent of grp.entries.values()) {
            let picNum = 0;
            for (let i = 0; i < pics.length; i++) {
              if (imagesEqual(pics[i], ent._img)) {
                picNum = i + 1;
                break;
              }
            }
            if (!picNum) {
              pics.push(ent._img);
              picNum = pics.length;
            }
            list.push({
              material: ent.material,
              image: ent.image,
              size: ent.size,
              objects: ent.objects,
              picture: picNum,
            });
          }
          if (pics.length > 1) {
            out.push(`two different images for page ${grp.slotStr} palette ${grp.rowStr}: ${JSON.stringify(list)}`);
          }
        }
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  function _readEdit(cos, glbInput, log, options) {
    const GR = getGlbReader(), ME = getModelEncode(), TPP = getTexturePagePack();
    const logOut = Array.isArray(log) ? log : [];
    const decodeImage = typeof options === 'function'
      ? options
      : (options && typeof options.decodeImage === 'function' ? options.decodeImage : null);

    const g = glbInput instanceof GR.Glb ? glbInput : new GR.Glb(glbInput);
    const fitted = Boolean(g.js.asset && g.js.asset.generator === 'BAG web tools costume fit');
    const nodes = Array.isArray(g.js.nodes) ? g.js.nodes : [];
    const byname = new Map();
    nodes.forEach((n, i) => {
      const m = /^node(\d+)_/.exec((n && n.name) || '');
      if (m) byname.set(i, Number(m[1]));
    });

    const faces = [], rawImages = new Map(), keyMeta = new Map(), matNames = new Map(), pendingUv = [];
    const imgCache = new Map();
    const imageOf = (imgIdx, label) => {
      if (imgCache.has(imgIdx)) return imgCache.get(imgIdx);
      const imgMeta = g.image(imgIdx);
      if (!decodeImage) throw new Error('decodeImage(bytes, mimeType) option is required to decode GLB textures');
      const img = normaliseImg(decodeImage(imgMeta.bytes, imgMeta.mimeType), label);
      imgCache.set(imgIdx, img);
      return img;
    };
    const failMaterial = msg => {
      const err = new Error(msg);
      const probs = materialProblems(g, imageOf);
      err.errors = probs.length ? probs : [msg];
      throw err;
    };
    let badWeight = 0;

    for (const n of nodes) {
      if (!n || n.mesh === undefined) continue;
      if (n.skin === undefined || n.skin === null) {
        throw new Error(
          `mesh object ${pyRepr(n.name)} is not skinned to the armature: every mesh must be ` +
          'parented to the armature with vertex groups'
        );
      }
      const {joints, jointMatrices: jm} = g.skin(n.skin);
      for (const prim of g.js.meshes[n.mesh].primitives) {
        if ((prim.mode === undefined ? 4 : prim.mode) !== 4) {
          throw new Error('only triangle meshes can be imported (no loose edges or points)');
        }
        const mi = prim.material;
        let mname = String((mi !== undefined && mi !== null) ? g.js.materials[mi].name : '(none)').replace(/\.\d{3}$/, '');
        if (mname === 'under') continue;
        let hasBase = false;
        let mm = MAT_RE.exec(mname);
        if (!mm && mname.startsWith('dtex_') && mname.endsWith('_base')) {
          mm = MAT_RE.exec(mname.slice(0, -5));
          if (mm) {
            mname = mname.slice(0, -5);
            hasBase = true;
          }
        }
        if (!mm) {
          failMaterial(
            `material ${pyRepr(mname)} is not one of the exported materials ` +
            '(tex_sS_pR, dtex_sS_pR, col): assign an existing material to new faces'
          );
        }
        const [, kind, slotStr, rowStr, semiStr] = mm;
        let keyStr = null, isFree = false;
        if (kind !== 'col') {
          const slotInt = Number(slotStr), rowInt = Number(rowStr), semiBool = Boolean(semiStr);
          keyStr = `${slotInt},${rowInt},${semiBool ? 1 : 0}`;
          const tex = (g.js.materials[mi].pbrMetallicRoughness || {}).baseColorTexture;
          if (tex === undefined || tex === null) failMaterial(`material ${mname} lost its texture`);
          const img = imageOf(g.js.textures[tex.index].source, `material ${mname}`);
          if (rawImages.has(keyStr) && !imagesEqual(rawImages.get(keyStr), img)) {
            failMaterial(`two different images for page ${slotStr} palette ${rowStr}`);
          }
          rawImages.set(keyStr, img);
          if (!keyMeta.has(keyStr)) keyMeta.set(keyStr, {slot: slotInt, row: rowInt, semi: semiBool});
          if (!matNames.has(keyStr)) matNames.set(keyStr, mname);
          isFree = img.height !== 256 || img.width !== 256;
        }

        const a = prim.attributes;
        const P = g.acc(a.POSITION);
        const Nn = a.NORMAL !== undefined ? g.acc(a.NORMAL) : null;
        const Cc = a.COLOR_0 !== undefined ? g.acc(a.COLOR_0) : null;
        const UV = a.TEXCOORD_0 !== undefined ? g.acc(a.TEXCOORD_0) : null;
        const Jj = g.acc(a.JOINTS_0), Ww = g.acc(a.WEIGHTS_0);
        if (kind !== 'col' && UV === null) failMaterial(`faces with material ${mname} have no UVs`);

        const vpos = new Array(P.count), vnode = new Array(P.count), vnorm = new Array(P.count);
        for (let v = 0; v < P.count; v++) {
          const wOff = v * 4;
          let k = 0, bestW = Ww.data[wOff];
          for (let c = 1; c < 4; c++) if (Ww.data[wOff + c] > bestW) { bestW = Ww.data[wOff + c]; k = c; }
          if (bestW < 0.999) badWeight++;
          const jk = Math.trunc(Jj.data[wOff + k]), j = joints[jk], M4 = jm[jk];
          if (!byname.has(j)) {
            throw new Error(
              `vertex weighted to bone ${pyRepr(nodes[j] && nodes[j].name)}, which is not one of ` +
              'the costume bones (node00_..)'
            );
          }
          const pOff = v * 3;
          const pt = xformPt(M4, P.data[pOff], P.data[pOff + 1], P.data[pOff + 2]);
          vpos[v] = [pt[0] * SCALE, pt[1] * SCALE, pt[2] * SCALE];
          vnode[v] = byname.get(j);
          vnorm[v] = Nn === null ? null : xformVec(M4, Nn.data[pOff], Nn.data[pOff + 1], Nn.data[pOff + 2]);
        }

        const idx = prim.indices !== undefined
          ? Array.from(g.acc(prim.indices).data, Math.trunc)
          : Array.from({length: P.count}, (_, q) => q);
        const ccNc = Cc !== null ? Cc.numComponents : 0;
        for (let t = 0; t < idx.length; t += 3) {
          const cs = [], rawUvs = [];
          for (const v of [idx[t], idx[t + 2], idx[t + 1]]) {
            const rgb = Cc !== null
              ? [linToSrgb(Cc.data[v * ccNc]), linToSrgb(Cc.data[v * ccNc + 1]), linToSrgb(Cc.data[v * ccNc + 2])]
              : [1.0, 1.0, 1.0];
            let uv = null;
            if (UV !== null && kind !== 'col') {
              const uVal = UV.data[v * 2], vVal = UV.data[v * 2 + 1];
              if (isFree) rawUvs.push([uVal, vVal]);
              else uv = [clampInt(ME.roundHalfToEven(uVal * 256 - 0.5), 0, 255), clampInt(ME.roundHalfToEven(vVal * 256 - 0.5), 0, 255)];
            }
            cs.push([vpos[v], vnode[v], vnorm[v], rgb, uv]);
          }
          if (isFree) pendingUv.push({fi: faces.length, keyStr, rawUvs});
          const face = {mat: mname, corners: cs};
          if (hasBase) face.base = true;
          faces.push(face);
        }
      }
    }

    const packed = {}, images = {};
    const freeKeys = Array.from(rawImages.entries()).filter(([, img]) => img.height !== 256 || img.width !== 256).map(([k]) => k);
    if (freeKeys.length === 0) {
      for (const [k, img] of rawImages.entries()) images[k] = img;
    } else {
      for (const [k, img] of rawImages.entries()) if (img.height === 256 && img.width === 256) images[k] = img;
      const bySlot = new Map();
      for (const k of freeKeys) {
        const s = keyMeta.get(k).slot;
        if (!bySlot.has(s)) bySlot.set(s, []);
        bySlot.get(s).push(k);
      }
      const reservedBySlot = new Map();
      for (const f of faces) {
        const mm = MAT_RE.exec(f.mat);
        if (mm[1] === 'col') continue;
        const fslot = Number(mm[2]);
        if (f.corners[0][4] === null) continue;
        const us = f.corners.map(c => c[4][0]), vs = f.corners.map(c => c[4][1]);
        const rect = [Math.min(...us), Math.min(...vs), Math.max(...us) - Math.min(...us) + 1, Math.max(...vs) - Math.min(...vs) + 1];
        if (!reservedBySlot.has(fslot)) reservedBySlot.set(fslot, new Map());
        reservedBySlot.get(fslot).set(rect.join(','), rect);
      }
      const FC = getFaceCopies();
      const characterId = cos ? ME.characterOf(cos.e) : null;
      const costume = cos && cos.e >= 195 ? 1 : 0;
      const rectsOverlap = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
      const sortRects = list => list.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]));
      for (const slot of Array.from(bySlot.keys()).sort((a, b) => a - b)) {
        const slotKeys = bySlot.get(slot).slice().sort((ka, kb) => {
          const ma = keyMeta.get(ka), mb = keyMeta.get(kb);
          return (ma.slot - mb.slot) || (ma.row - mb.row) || ((ma.semi ? 1 : 0) - (mb.semi ? 1 : 0));
        });
        const slotFree = {};
        for (const k of slotKeys) slotFree[k] = {width: rawImages.get(k).width, height: rawImages.get(k).height};
        const rmap = reservedBySlot.get(slot);
        const reserved = rmap ? sortRects(Array.from(rmap.values())) : [];
        const baseExtraMap = new Map();
        if (characterId !== null) {
          for (const a of FC.areas(characterId, costume, slot)) {
            baseExtraMap.set(a.r.join(','), a.r);
          }
          for (const [fslot, fmap] of reservedBySlot.entries()) {
            const keptRects = Array.from(fmap.values());
            for (const a of FC.areas(characterId, costume, fslot)) {
              if (!a.from || !a.from.length) continue;
              if (keptRects.some(kr => rectsOverlap(kr, a.r))) {
                for (const src of a.from) {
                  if (src.s === slot) baseExtraMap.set(src.r.join(','), src.r);
                }
              }
            }
          }
        }
        const hasFaceCopy = baseExtraMap.size > 0;
        const otherAreas = cos && typeof cos.otherUse === 'function' ? cos.otherUse(slot).areas : [];
        const hasOther = otherAreas.length > 0;
        for (const r of otherAreas) baseExtraMap.set(r.join(','), r);
        const allExtraMap = new Map(baseExtraMap);
        const keep = cos && typeof cos.keepOff === 'function' ? cos.keepOff(slot) : {base: [], areas: []};
        // An edited costume may repaint an effect on purpose; an automatically fitted one never does.
        const keepOffAreas = fitted ? keep.areas : keep.base;
        for (const r of keepOffAreas) allExtraMap.set(r.join(','), r);
        const hasLeftover = allExtraMap.size > baseExtraMap.size;
        const combineReserved = extra => {
          const m = new Map();
          for (const r of reserved) m.set(r.join(','), r);
          for (const [rk, r] of extra.entries()) m.set(rk, r);
          return sortRects(Array.from(m.values()));
        };
        let placements;
        if (allExtraMap.size > 0) {
          try {
            placements = TPP.packImages(slotFree, 256, combineReserved(allExtraMap));
          } catch (_) {
            let packedBase = false;
            if (hasLeftover) {
              try {
                placements = TPP.packImages(slotFree, 256, combineReserved(baseExtraMap));
                packedBase = true;
                logOut.push(`WARNING: the pictures on page ${slot} need the area used by other graphics on the page; the name tag or an attack effect may show parts of the new pictures`);
              } catch (_) {
                // Fall through to the last fallback below.
              }
            }
            if (!packedBase) {
              placements = TPP.packImages(slotFree, 256, reserved);
              if (hasFaceCopy && hasOther) {
                logOut.push(`WARNING: the pictures on page ${slot} need the area used for face frames and by other models; parts of them can change during a match and the second dancer or a prop of this costume may show parts of the new pictures`);
              } else if (hasOther) {
                logOut.push(`WARNING: the pictures on page ${slot} need the area used by other models; the second dancer or a prop of this costume may show parts of the new pictures`);
              } else if (hasFaceCopy) {
                logOut.push(`WARNING: the pictures on page ${slot} need the area the game uses for face frames; parts of them can change during a match`);
              }
            }
          }
        } else {
          placements = TPP.packImages(slotFree, 256, reserved);
        }
        for (const k of slotKeys) {
          const [px, py] = placements[k], img = rawImages.get(k), {width: w, height: h} = img;
          const {palette: palRgba, indices: qIdx} = TPP.quantise16(img);
          const canvas = new Uint8Array(256 * 256 * 4);
          for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
              const pOff = qIdx[dy * w + dx] * 4, dOff = ((py + dy) * 256 + (px + dx)) * 4;
              canvas[dOff] = palRgba[pOff]; canvas[dOff + 1] = palRgba[pOff + 1];
              canvas[dOff + 2] = palRgba[pOff + 2]; canvas[dOff + 3] = palRgba[pOff + 3];
            }
          }
          images[k] = {data: canvas, width: 256, height: 256};
          packed[k] = {px, py, w, h, palRgba, qIdx};
          logOut.push(`packed ${matNames.get(k)}: ${w}x${h} -> (${px}, ${py}) on page ${slot}`);
        }
      }
      for (const {fi, keyStr: k, rawUvs} of pendingUv) {
        const {px, py, w, h} = packed[k], cs = faces[fi].corners;
        rawUvs.forEach(([u, v], ci) => {
          const [pu, pv] = TPP.remapUv(u, v, [px, py], w, h, 256);
          const uv = [
            clampInt(ME.roundHalfToEven(pu * 256 - 0.5), px, px + w - 1),
            clampInt(ME.roundHalfToEven(pv * 256 - 0.5), py, py + h - 1),
          ];
          cs[ci] = [cs[ci][0], cs[ci][1], cs[ci][2], cs[ci][3], uv];
        });
      }
    }
    if (badWeight) {
      logOut.push(`WARNING: ${badWeight} vertices are not weighted 100% to one bone; the strongest bone was used`);
    }
    return {faces, images, packed};
  }

  function readEdit(cos, glbInput, log, options) {
    const {faces, images} = _readEdit(cos, glbInput, log, options);
    return {faces, images};
  }

  return {
    SCALE, DECAL_OFFSET, MAT_RE, Costume,
    matName, mat_name: matName,
    texSlots, tex_slots: texSlots,
    keyGrid, key_grid: keyGrid,
    cornerKey, corner_key: cornerKey,
    faceKey, face_key: faceKey,
    srgbToLin, srgb_to_lin: srgbToLin,
    linToSrgb, lin_to_srgb: linToSrgb,
    mergeClashes, merge_clashes: mergeClashes,
    jointName, joint_name: jointName,
    materialProblems,
    _readEdit, _read_edit: _readEdit,
    readEdit, read_edit: readEdit,
    timParse, tim_parse: timParse,
    rotMatrix, rot_matrix: rotMatrix,
    nodeLocal, node_local: nodeLocal,
    handPlace, hand_place: handPlace,
    build,
  };
});
