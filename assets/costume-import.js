/* Browser-safe BAG2 costume importer ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeImport = api;
})(globalThis, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-import.js)`);
  }

  const getModelEncode = () => dep('ModelEncode', './model-encode.js');
  const getCostumeGeometry = () => dep('CostumeGeometry', './costume-geometry.js');
  const getCostumeTextures = () => dep('CostumeTextures', './costume-textures.js');

  const PACKET = getModelEncode().PACKET;
  const SLOTS = Object.freeze({
    P1: 0x80155234 - 0x800DDF98,
    P2: 0x801CC4D0 - 0x80155234,
  });
  const SEAM_SNAP = 2;
  const MAX_SLOT = 5398;
  const NEW_TYPES = Object.freeze({
    'tex,3': 4,
    'tex,4': 5,
    'col,3': 6,
    'col,4': 7,
    'dtex,3': 8,
    'dtex,4': 9,
  });

  class ImportError extends Error {
    constructor(message, errors) {
      super(message);
      this.name = 'ImportError';
      if (Array.isArray(errors)) this.errors = errors.slice();
    }
  }

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function fmtSigned(n) {
    return n >= 0 ? `+${n}` : `${n}`;
  }

  function fmtFixed(val, digits, roundHalfToEven) {
    const scale = Math.pow(10, digits);
    const rounded = roundHalfToEven(val * scale);
    if (digits === 0) return String(rounded);
    const neg = rounded < 0;
    const abs = Math.abs(rounded);
    const intPart = Math.floor(abs / scale);
    const fracPart = String(abs % scale).padStart(digits, '0');
    return `${neg ? '-' : ''}${intPart}.${fracPart}`;
  }

  function clampInt(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function getPrimDef(primTable, k) {
    if (!primTable || typeof primTable !== 'object') {
      throw new Error('primTable (bag2_primtable.json) is required');
    }
    const t = primTable instanceof Map
      ? (primTable.has(k) ? primTable.get(k) : primTable.get(String(k)))
      : (Object.prototype.hasOwnProperty.call(primTable, k) ? primTable[k] : primTable[String(k)]);
    if (!t) throw new Error(`unknown primitive type ${k} in primTable`);
    return t;
  }

  function sameField(a, b) {
    return Boolean(a && b && a.length === b.length && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
  }

  function invert4(m) {
    const a = new Float64Array(32);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        a[r * 8 + c] = m[r * 4 + c];
        a[r * 8 + 4 + c] = r === c ? 1 : 0;
      }
    }
    for (let col = 0; col < 4; col++) {
      let piv = col;
      let maxVal = Math.abs(a[col * 8 + col]);
      for (let r = col + 1; r < 4; r++) {
        const v = Math.abs(a[r * 8 + col]);
        if (v > maxVal) { maxVal = v; piv = r; }
      }
      if (maxVal === 0) throw new Error('invert4: singular matrix');
      if (piv !== col) {
        for (let c = 0; c < 8; c++) {
          const tmp = a[col * 8 + c];
          a[col * 8 + c] = a[piv * 8 + c];
          a[piv * 8 + c] = tmp;
        }
      }
      const diag = a[col * 8 + col];
      for (let c = 0; c < 8; c++) a[col * 8 + c] /= diag;
      for (let r = 0; r < 4; r++) {
        if (r === col) continue;
        const f = a[r * 8 + col];
        if (f !== 0) {
          for (let c = 0; c < 8; c++) a[r * 8 + c] -= f * a[col * 8 + c];
        }
      }
    }
    const out = new Float64Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) out[r * 4 + c] = a[r * 8 + 4 + c];
    }
    return out;
  }

  function xformPt(m, x, y, z) {
    return [
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11],
    ];
  }

  function rotT(m, v) {
    return [
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
    ];
  }

  function uvStr(uv) {
    return uv === null || uv === undefined ? 'null' : `${uv[0]},${uv[1]}`;
  }

  function uvSetKey(mat, uvs) {
    const uniq = new Set(uvs.map(uvStr));
    return `${mat}::${Array.from(uniq).sort().join(';')}`;
  }

  function cmpVec3(a, b) {
    return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  }

  function sameWayRound(tri, face, ident) {
    const got = face.map(ident);
    for (let k = 0; k < 3; k++) {
      if (got[k] === tri[0] && got[(k + 1) % 3] === tri[1] && got[(k + 2) % 3] === tri[2]) {
        return true;
      }
    }
    return false;
  }

  function matchedCorners(of, fis, faces, CG, grid) {
    const imp = [];
    for (const fi of fis) {
      for (const c of faces[fi].corners) imp.push(c);
    }
    const cs = [];
    for (const [p, , , uv] of of.corners) {
      let c = null;
      if (uv !== null && uv !== undefined) {
        const pk = CG.cornerKey(p, uv, grid);
        for (let q = 0; q < imp.length; q++) {
          const ic = imp[q];
          if (CG.cornerKey(ic[0], ic[4], grid) === pk) {
            c = ic;
            break;
          }
        }
        if (c === null) {
          for (let q = 0; q < imp.length; q++) {
            const ic = imp[q];
            if (ic[4] !== null && ic[4] !== undefined && ic[4][0] === uv[0] && ic[4][1] === uv[1]) {
              c = ic;
              break;
            }
          }
        }
      } else {
        const pk = CG.cornerKey(p, null, grid);
        for (let q = 0; q < imp.length; q++) {
          if (CG.cornerKey(imp[q][0], null, grid) === pk) {
            c = imp[q];
            break;
          }
        }
      }
      if (c === null) throw new Error('matched face missing corner');
      cs.push([c[0], c[1], c[2], c[3], uv]);
    }
    return cs;
  }

  function sameTint(of, face, norms, primTable, ME, CG, grid) {
    const t = getPrimDef(primTable, of.type);
    const want = new Map();
    for (let ci = 0; ci < of.corners.length; ci++) {
      const col = t.corners[ci].col;
      if (col) {
        const rgb = col[0] === 'N' ? norms[ME.nfield(of.rec, col)][1] : of.rec.subarray(col[1], col[1] + 3);
        want.set(CG.cornerKey(of.corners[ci][0], null, grid), rgb);
      }
    }
    for (let fi = 0; fi < face.length; fi++) {
      const c = face[fi];
      const k = CG.cornerKey(c[0], null, grid);
      if (want.has(k)) {
        const w = want.get(k);
        const rgb = c[3];
        if (Math.max(Math.abs(rgb[0] * 255 - w[0]), Math.abs(rgb[1] * 255 - w[1]), Math.abs(rgb[2] * 255 - w[2])) > 2) {
          return false;
        }
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- faces_of
  function facesOf(model, cos) {
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const c2 = Object.create(CG.Costume.prototype);
    Object.assign(c2, cos);
    c2.model = model;
    ({nodes: c2.nodes, order: c2.order, spans: c2.spans} = ME.nodeSpans(model));
    c2.meshes = {};
    for (let i = 0; i < c2.nodes.length; i++) {
      if (c2.nodes[i].type === 1) c2.meshes[i] = c2.nodes[i].mesh;
    }
    c2.draw = c2.order.filter(i => Object.prototype.hasOwnProperty.call(c2.meshes, i));
    return c2._faces();
  }

  // ---------------------------------------------------------------- rebuild
  function rebuild(cos, meshes, changed, matched, faces, newFaces, ownerNew, log, errors, extraOwn, needOwn, baseEdited) {
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const PT = cos.primTable;
    const MAT_RE = CG.MAT_RE;
    const round = ME.roundHalfToEven;

    const changedSet = changed instanceof Set ? changed : new Set(changed);
    const baseEditedSet = baseEdited instanceof Set ? baseEdited : new Set(baseEdited || []);
    const matchedMap = matched instanceof Map ? matched : new Map(Object.entries(matched).map(([k, v]) => [Number(k), v]));

    const norms = cos.normalTable();
    const grid = CG.keyGrid(cos.faces.flatMap(f => f.corners.map(c => c[0])));
    const inv = new Array(cos.nodes.length);
    for (let i = 0; i < cos.nodes.length; i++) inv[i] = invert4(cos.world[i]);

    const polys = new Map();
    const pushPoly = (owner, entry) => {
      let arr = polys.get(owner);
      if (!arr) { arr = []; polys.set(owner, arr); }
      arr.push(entry);
    };

    for (let oi = 0; oi < cos.faces.length; oi++) {
      const of = cos.faces[oi];
      if (!changedSet.has(of.owner) || !matchedMap.has(oi)) continue;
      const cs = matchedCorners(of, matchedMap.get(oi), faces, CG, grid);
      pushPoly(of.owner, ['orig', of, cs, baseEditedSet.has(oi)]);
    }

    const triByOwner = new Map();
    for (let idx = 0; idx < newFaces.length; idx++) {
      const o = ownerNew[idx];
      let arr = triByOwner.get(o);
      if (!arr) { arr = []; triByOwner.set(o, arr); }
      arr.push(newFaces[idx]);
    }
    for (const [o, fs] of triByOwner.entries()) {
      const tagged = fs.map(f => (f.base ? {mat: `${f.mat}_base`, corners: f.corners} : f));
      for (const q of ME.pairQuads(tagged)) {
        pushPoly(o, ['new', null, q, false]);
      }
    }

    // Shared slots in use: (writer node, local index) -> slot
    const slotOf = new Map();
    const usedSlots = new Set();
    for (const i of cos.draw) {
      for (const w of meshes[i].copy_out) {
        const s = w >>> 16;
        slotOf.set(`${i},${w & 0xff}`, s);
        usedSlots.add(s);
      }
    }
    let freeCursor = MAX_SLOT;
    function nextFreeSlot() {
      while (freeCursor >= 0 && usedSlots.has(freeCursor)) freeCursor--;
      if (freeCursor < 0) throw new Error('no free seam slots available');
      const s = freeCursor--;
      usedSlots.add(s);
      return s;
    }

    const newMeshes = Object.assign({}, meshes);
    const seamSnaps = [];
    const sortedChanged = Array.from(changedSet).sort((a, b) => cos.rank[a] - cos.rank[b]);

    for (const i of sortedChanged) {
      const m0 = meshes[i];
      const own = new Map();
      const verts = [];
      const ownIndex = wp => {
        const lp = xformPt(inv[i], wp[0], wp[1], wp[2]);
        const key = [round(lp[0]), round(lp[1]), round(lp[2])];
        const kStr = `${key[0]},${key[1]},${key[2]}`;
        if (!own.has(kStr)) {
          const maxAbs = Math.max(Math.abs(key[0]), Math.abs(key[1]), Math.abs(key[2]));
          if (maxAbs > 32767) {
            errors.push(
              `node${pad2(i)}: a vertex is ${maxAbs} game units from its bone ` +
              '(limit 32767, about 1.3 Blender units)'
            );
          }
          own.set(kStr, verts.length);
          verts.push(key);
        }
        return own.get(kStr);
      };

      const copyIn = new Map(); // `${j},${wl}` -> {j, wl, li}
      const groups = new Map(); // rgb4Key -> {rgb4, normals}
      const gindex = new Set();
      const normalIndex = (rgb4, n) => {
        const rgbKey = `${rgb4[0]},${rgb4[1]},${rgb4[2]},${rgb4[3]}`;
        const fullKey = `${rgbKey}|${n[0]},${n[1]},${n[2]}`;
        if (!gindex.has(fullKey)) {
          gindex.add(fullKey);
          let grp = groups.get(rgbKey);
          if (!grp) {
            grp = {rgb4, normals: []};
            groups.set(rgbKey, grp);
          }
          grp.normals.push(n);
        }
        return fullKey;
      };

      const cornerRefs = [];
      const partPolys = polys.get(i) || [];
      for (const [kind, of, cs, baseEdit] of partPolys) {
        const loc = [];
        for (const c of cs) {
          const p = c[0], j = c[1];
          if (j === i) {
            loc.push(['own', ownIndex(p)]);
          } else {
            const rj = Object.prototype.hasOwnProperty.call(cos.rank, j) ? cos.rank[j] : 1e9;
            if (rj > cos.rank[i]) {
              errors.push(`node${pad2(i)}: face shares a vertex with node${pad2(j)}, which is drawn later`);
              loc.push(['own', 0]);
              continue;
            }
            loc.push(['in', j, p]);
          }
        }
        cornerRefs.push([kind, of, cs, loc, baseEdit]);
      }

      const writerLocal = (j, wp) => {
        const mj = newMeshes[j];
        const lp = xformPt(inv[j], wp[0], wp[1], wp[2]);
        const key = [round(lp[0]), round(lp[1]), round(lp[2])];
        for (let k = 0; k < mj.verts.length; k++) {
          const v = mj.verts[k];
          if (v[0] === key[0] && v[1] === key[1] && v[2] === key[2]) return k;
        }
        let bestD = Infinity;
        let bestK = 0;
        for (let k = 0; k < mj.verts.length; k++) {
          const v = mj.verts[k];
          const d = Math.hypot(v[0] - key[0], v[1] - key[1], v[2] - key[2]);
          if (d < bestD) { bestD = d; bestK = k; }
        }
        if (bestD <= SEAM_SNAP) {
          seamSnaps.push([i, j, bestD]);
          return bestK;
        }
        if (needOwn !== undefined && needOwn !== null) {
          let s = needOwn.get(j);
          if (!s) { s = new Map(); needOwn.set(j, s); }
          s.set(`${key[0]},${key[1]},${key[2]}`, key);
          return 0;
        }
        errors.push(
          `node${pad2(i)}: seam vertex of node${pad2(j)} at (${key[0]}, ${key[1]}, ${key[2]}) ` +
          `does not exist on node${pad2(j)} (nearest node${pad2(j)} vertex ${fmtFixed(bestD, 0, round)} units away)`
        );
        return 0;
      };

      const extraForI = extraOwn && extraOwn.get ? extraOwn.get(i) : null;
      if (extraForI) {
        const sortedKeys = Array.from(extraForI.values()).sort(cmpVec3);
        for (const key of sortedKeys) {
          const kStr = `${key[0]},${key[1]},${key[2]}`;
          if (!own.has(kStr)) {
            own.set(kStr, verts.length);
            verts.push(key);
          }
        }
      }

      // Renumber the part's existing copy-outs to the rebuilt vertex list
      const copyOutI = [];
      for (const w of newMeshes[i].copy_out) {
        const v0 = m0.verts[w & 0xff];
        const key = [Math.trunc(v0[0]), Math.trunc(v0[1]), Math.trunc(v0[2])];
        const kStr = `${key[0]},${key[1]},${key[2]}`;
        if (!own.has(kStr)) {
          own.set(kStr, verts.length);
          verts.push(key);
        }
        copyOutI.push((((w & ~0xff) | own.get(kStr)) >>> 0));
      }
      const slotPrefix = `${i},`;
      for (const k of Array.from(slotOf.keys())) {
        if (k.startsWith(slotPrefix)) slotOf.delete(k);
      }
      for (const w of copyOutI) {
        slotOf.set(`${i},${w & 0xff}`, w >>> 16);
      }

      const nOwn = verts.length;
      for (const [, , , loc] of cornerRefs) {
        for (const x of loc) {
          if (x[0] === 'in') {
            const wl = writerLocal(x[1], x[2]);
            const ck = `${x[1]},${wl}`;
            if (!copyIn.has(ck)) copyIn.set(ck, {j: x[1], wl, li: 0});
          }
        }
      }

      let ciIdx = 0;
      for (const entry of copyIn.values()) {
        entry.li = nOwn + ciIdx++;
      }

      if (nOwn + copyIn.size > 256) {
        errors.push(
          `node${pad2(i)}: ${nOwn} vertices + ${copyIn.size} seam vertices = ` +
          `${nOwn + copyIn.size}, over the limit of 256 per part`
        );
        continue;
      }

      const cinWords = [];
      for (const [ck, {j, wl, li}] of copyIn.entries()) {
        if (!slotOf.has(ck)) {
          const s = nextFreeSlot();
          slotOf.set(ck, s);
          const mj = Object.assign({}, newMeshes[j]);
          mj.copy_out = mj.copy_out.slice();
          mj.copy_out.push((((s << 16) | wl) >>> 0));
          newMeshes[j] = mj;
          if (!changedSet.has(j)) {
            log.push(`node${pad2(j)}: copy-out added for a new seam (slot ${s})`);
          }
        }
        cinWords.push((((li << 16) | slotOf.get(ck)) >>> 0));
      }

      const pendingNormals = [];
      let warnedSharedCol = false;
      for (const [kind, of, cs, loc, baseEdit] of cornerRefs) {
        const lidx = new Array(cs.length);
        for (let ci = 0; ci < cs.length; ci++) {
          const l = loc[ci];
          if (l[0] === 'own') {
            const lp = xformPt(inv[i], cs[ci][0][0], cs[ci][0][1], cs[ci][0][2]);
            const kStr = `${round(lp[0])},${round(lp[1])},${round(lp[2])}`;
            lidx[ci] = own.has(kStr) ? own.get(kStr) : l[1];
          } else {
            const wl = writerLocal(l[1], l[2]);
            lidx[ci] = copyIn.get(`${l[1]},${wl}`).li;
          }
        }

        if (kind === 'orig') {
          const k = of.type;
          const t = getPrimDef(PT, k);
          const r = new Uint8Array(of.rec);
          const dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
          for (let ci = 0; ci < t.corners.length; ci++) {
            const c = t.corners[ci];
            const off = c.idx[0], sh = c.idx[1];
            const w = ((dv.getUint32(off, true) & ~(0xff << sh)) | ((lidx[ci] & 0xff) << sh)) >>> 0;
            dv.setUint32(off, w, true);
          }
          if (baseEdit && t.corners.some(c => c.col && c.col[0] === 'RGB')) {
            if (!warnedSharedCol) {
              log.push(`node${pad2(i)}: base colour of a picture face cannot be changed (it also tints the picture)`);
              warnedSharedCol = true;
            }
          }
          const fields = [];
          for (let ci = 0; ci < t.corners.length; ci++) {
            const c = t.corners[ci];
            for (const fKey of ['col', 'ocol']) {
              const f = c[fKey];
              if (f && f[0] === 'N' && !fields.some(x => sameField(x[0], f))) {
                const normEntry = norms[ME.nfield(of.rec, f)];
                const n0 = normEntry[0];
                let rgb = normEntry[1];
                if (baseEdit) {
                  const isCol = t.corners.some(cq => sameField(cq.col, f));
                  const isOcol = t.corners.some(cq => sameField(cq.ocol, f));
                  if (isCol && isOcol) {
                    if (!warnedSharedCol) {
                      log.push(`node${pad2(i)}: base colour of a picture face cannot be changed (it also tints the picture)`);
                      warnedSharedCol = true;
                    }
                  } else if (isCol) {
                    const colUsers = [];
                    for (let q = 0; q < t.corners.length; q++) {
                      if (sameField(t.corners[q].col, f)) colUsers.push(cs[q][3]);
                    }
                    const mean = [0, 1, 2].map(ch => {
                      let s = 0;
                      for (let u = 0; u < colUsers.length; u++) s += colUsers[u][ch] * 255.0;
                      return s / colUsers.length;
                    });
                    const cand = [
                      clampInt(round(mean[0]), 0, 255),
                      clampInt(round(mean[1]), 0, 255),
                      clampInt(round(mean[2]), 0, 255),
                    ];
                    if (Math.max(Math.abs(cand[0] - rgb[0]), Math.abs(cand[1] - rgb[1]), Math.abs(cand[2] - rgb[2])) > 2) {
                      rgb = cand;
                    }
                  }
                }
                const users = [];
                for (let q = 0; q < t.corners.length; q++) {
                  const cq = t.corners[q];
                  if ((sameField(cq.col, f) || sameField(cq.ocol, f)) && cs[q][2] !== null && cs[q][2] !== undefined) {
                    users.push(cs[q][2]);
                  }
                }
                let n;
                if (users.length > 0) {
                  let sx = 0, sy = 0, sz = 0;
                  for (let u = 0; u < users.length; u++) {
                    sx += users[u][0]; sy += users[u][1]; sz += users[u][2];
                  }
                  n = [sx / users.length, sy / users.length, sz / users.length];
                } else {
                  n = ME.faceNormal(cs);
                }
                if (Math.hypot(n[0], n[1], n[2]) < 1e-6) n = n0;
                fields.push([f, normalIndex([rgb[0], rgb[1], rgb[2], 0], ME.quantizeNormal(rotT(cos.world[i], n)))]);
              }
            }
          }
          pendingNormals.push([k, r, fields]);
        } else {
          let kname = cs[0][6];
          const isBase = kname.endsWith('_base');
          if (isBase) kname = kname.slice(0, -5);
          const cls = kname === 'col' ? 'col' : (isBase ? 'dtex' : 'tex');
          if (kname.startsWith('dtex') && !isBase) {
            log.push(`node${pad2(i)}: new face with decal material ${kname} is drawn single-pass`);
          }
          const k = NEW_TYPES[`${cls},${cs.length}`];
          const t = getPrimDef(PT, k);
          const r = new Uint8Array(t.size);
          const dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
          const fields = [];
          for (let ci = 0; ci < t.corners.length; ci++) {
            const c = t.corners[ci];
            const off = c.idx[0], sh = c.idx[1];
            const w = (dv.getUint32(off, true) | ((lidx[ci] & 0xff) << sh)) >>> 0;
            dv.setUint32(off, w, true);
            const corner = cs[ci];
            const div = (cls === 'col' || cls === 'dtex') ? 255 : 128;
            const rgb = [
              clampInt(round(corner[3][0] * div), 0, 255),
              clampInt(round(corner[3][1] * div), 0, 255),
              clampInt(round(corner[3][2] * div), 0, 255),
              0,
            ];
            const n = corner[2] !== null && corner[2] !== undefined ? corner[2] : ME.faceNormal(cs);
            const qn = ME.quantizeNormal(rotT(cos.world[i], n));
            fields.push([c.col, normalIndex(rgb, qn)]);
            if (cls === 'dtex') {
              fields.push([c.ocol, normalIndex([128, 128, 128, 0], qn)]);
            }
            if (t.textured) {
              r[c.uv] = corner[4][0];
              r[c.uv + 1] = corner[4][1];
            }
          }
          if (t.textured) {
            const m_ = MAT_RE.exec(kname);
            r[t.flags] = (Number(m_[2]) & 31) | (m_[4] ? (1 << 5) : 0);
            r[t.flags + 1] = Number(m_[3]);
          }
          pendingNormals.push([k, r, fields]);
        }
      }

      // Normal groups (A only), then build local normal index lookup
      const base = new Map();
      const normalGroups = [];
      let nCount = 0;
      for (const [rgbKey, grp] of groups.entries()) {
        normalGroups.push([new Uint8Array(grp.rgb4), grp.normals]);
        for (const nv of grp.normals) {
          base.set(`${rgbKey}|${nv[0]},${nv[1]},${nv[2]}`, nCount++);
        }
      }

      // Bounding box over own vertices and seam vertices in local space
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const addPt = (x, y, z) => {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      };
      if (verts.length > 0) {
        for (const v of verts) addPt(v[0], v[1], v[2]);
      } else {
        addPt(0, 0, 0);
      }
      for (const {j, wl} of copyIn.values()) {
        const v = newMeshes[j].verts[wl];
        const wp = xformPt(cos.world[j], v[0], v[1], v[2]);
        const lp = xformPt(inv[i], wp[0], wp[1], wp[2]);
        addPt(lp[0], lp[1], lp[2]);
      }
      const lo = [Math.floor(minX), Math.floor(minY), Math.floor(minZ)];
      const hi = [Math.ceil(maxX), Math.ceil(maxY), Math.ceil(maxZ)];

      newMeshes[i] = {
        type: 1,
        verts,
        x98: m0.x98,
        xec: 0,
        ngroups: [normalGroups.length, 0],
        normal_groups: normalGroups,
        copy_out: copyOutI,
        copy_in: cinWords,
        prims: {},
        bbox: [
          [lo[0], lo[1], lo[2], 0],
          [hi[0], hi[1], hi[2], 0],
          [lo[0], lo[1], lo[2], 0],
          [hi[0], lo[1], lo[2], 0],
          [lo[0], lo[1], hi[2], 0],
          [lo[0], hi[1], lo[2], 0],
        ],
        _fields: pendingNormals,
        _base: base,
      };
    }

    // Assign normal bases in draw order and patch normal fields
    const normFields = k => {
      const fs = [];
      for (const c of getPrimDef(PT, k).corners) {
        for (const fKey of ['col', 'ocol']) {
          const f = c[fKey];
          if (f && f[0] === 'N' && !fs.some(x => sameField(x, f))) fs.push(f);
        }
      }
      return fs;
    };

    // Original normal slot -> {owner, origX98, rgb4, nv, fullKey}
    const origSlots = new Map();
    for (const i of cos.draw) {
      const m0 = meshes[i];
      let idx = m0.x98;
      for (const [col, ns] of m0.normal_groups) {
        const rgb4 = new Uint8Array([col[0], col[1], col[2], col[3]]);
        const rgbKey = `${rgb4[0]},${rgb4[1]},${rgb4[2]},${rgb4[3]}`;
        for (const n of ns) {
          if (!origSlots.has(idx)) {
            const nv = [Math.trunc(n[0]), Math.trunc(n[1]), Math.trunc(n[2])];
            origSlots.set(idx, {
              owner: i,
              origX98: m0.x98,
              rgb4,
              nv,
              fullKey: `${rgbKey}|${nv[0]},${nv[1]},${nv[2]}`,
            });
          }
          idx++;
        }
      }
    }

    // Keep any original normal slots still referenced by unrebuilt parts inside rebuilt owners
    const rebuiltDirty = new Set();
    for (const i of cos.draw) {
      const m = newMeshes[i];
      if (m._fields !== undefined) continue;
      const primKeys = Object.keys(m.prims).map(Number).sort((a, b) => a - b);
      for (const k of primKeys) {
        const fs = normFields(k);
        if (fs.length === 0) continue;
        for (const rec of m.prims[k]) {
          for (const f of fs) {
            const slot = origSlots.get(ME.nfield(rec, f));
            if (!slot) continue;
            const om = newMeshes[slot.owner];
            if (om._fields === undefined) continue;
            if (om._base.has(slot.fullKey)) continue;
            const ngs = om.normal_groups;
            let found = false;
            for (let gi = 0; gi < ngs.length; gi++) {
              const gcol = ngs[gi][0];
              if (
                gcol[0] === slot.rgb4[0] && gcol[1] === slot.rgb4[1] &&
                gcol[2] === slot.rgb4[2] && gcol[3] === slot.rgb4[3]
              ) {
                ngs[gi][1].push([slot.nv[0], slot.nv[1], slot.nv[2]]);
                found = true;
                break;
              }
            }
            if (!found) {
              ngs.push([new Uint8Array(slot.rgb4), [[slot.nv[0], slot.nv[1], slot.nv[2]]]]);
              om.ngroups = [ngs.length, 0];
            }
            om._base.set(slot.fullKey, -1);
            rebuiltDirty.add(slot.owner);
          }
        }
      }
    }
    for (const owner of cos.draw) {
      if (!rebuiltDirty.has(owner)) continue;
      const om = newMeshes[owner];
      const base = new Map();
      let n = 0;
      for (const [gcol, gns] of om.normal_groups) {
        const rgbKey = `${gcol[0]},${gcol[1]},${gcol[2]},${gcol[3]}`;
        for (const nv of gns) {
          base.set(`${rgbKey}|${nv[0]},${nv[1]},${nv[2]}`, n++);
        }
      }
      om._base = base;
    }

    const newX98 = new Map();
    let x98 = 0;
    for (const i of cos.draw) {
      newX98.set(i, x98);
      for (const [, ns] of newMeshes[i].normal_groups) x98 += ns.length;
    }
    const bases = new Map();
    for (const i of cos.draw) {
      if (newMeshes[i]._fields !== undefined) bases.set(i, newMeshes[i]._base);
    }
    for (const i of cos.draw) {
      let m = newMeshes[i];
      const baseI = newX98.get(i);
      if (m._fields !== undefined) {
        m.x98 = baseI;
        const prims = {};
        for (const [k, r, fields] of m._fields) {
          for (const [f, key] of fields) {
            ME.setNfield(r, f, baseI + m._base.get(key));
          }
          if (!prims[k]) prims[k] = [];
          prims[k].push(r);
        }
        m.prims = prims;
        delete m._fields;
        delete m._base;
      } else {
        let changedIdx = baseI !== m.x98;
        const prims = {};
        const primKeys = Object.keys(m.prims).map(Number).sort((a, b) => a - b);
        for (const k of primKeys) {
          const fs = normFields(k);
          const outRecs = [];
          for (const rec of m.prims[k]) {
            let r = null;
            for (const f of fs) {
              const oldIdx = ME.nfield(rec, f);
              const slot = origSlots.get(oldIdx);
              let newIdx;
              if (!slot) {
                newIdx = oldIdx;
              } else if (bases.has(slot.owner)) {
                newIdx = newX98.get(slot.owner) + bases.get(slot.owner).get(slot.fullKey);
              } else {
                newIdx = newX98.get(slot.owner) + (oldIdx - slot.origX98);
              }
              if (newIdx !== oldIdx) {
                if (r === null) r = new Uint8Array(rec);
                ME.setNfield(r, f, newIdx);
              }
            }
            if (r !== null) {
              changedIdx = true;
              outRecs.push(r);
            } else {
              outRecs.push(rec);
            }
          }
          prims[k] = outRecs;
        }
        if (changedIdx) {
          m = Object.assign({}, m);
          m.prims = prims;
          m.x98 = baseI;
          newMeshes[i] = m;
        }
      }
    }

    if (seamSnaps.length > 0) {
      let maxD = 0;
      for (let s = 0; s < seamSnaps.length; s++) {
        if (seamSnaps[s][2] > maxD) maxD = seamSnaps[s][2];
      }
      log.push(
        `${seamSnaps.length} seam corners snapped onto their parent vertex ` +
        `(at most ${fmtFixed(maxD, 1, round)} game units off)`
      );
    }

    return newMeshes;
  }

  // ---------------------------------------------------------------- write_bin
  function resolveRows(e, rows, ME, binbytes) {
    if (rows === undefined || rows === null) {
      const cid = ME.characterOf(e);
      if (cid === null) {
        throw new ImportError(`entry ${e} is not a costume model entry: use the P1 copy (123..157 or 195..229, odd)`);
      }
      return {model: [e, e + 1], tex: [e - 36, e - 35], cid};
    }
    if (!rows || !Array.isArray(rows.model) || rows.model.length !== 2 || !Array.isArray(rows.tex) || rows.tex.length !== 2) {
      throw new ImportError('rows must provide {model: [m1, m2], tex: [t1, t2], cid}');
    }
    if (e !== rows.model[0]) {
      throw new ImportError(`entry ${e} does not match P1 model row ${rows.model[0]}`);
    }
    const count = ME.toc(toU8(binbytes, 'resolveRows')).length;
    for (const row of [...rows.model, ...rows.tex]) {
      if (!Number.isInteger(row) || row < 0 || row >= count) {
        throw new ImportError(`row ${row} is not in this archive (0..${count - 1})`);
      }
    }
    return {model: [rows.model[0], rows.model[1]], tex: [rows.tex[0], rows.tex[1]], cid: rows.cid};
  }

  function writeBin(binbytes, e, newEntry, newTims, cos, rows) {
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const CT = getCostumeTextures();

    const resolved = resolveRows(e, rows, ME, binbytes);
    const src = toU8(binbytes, 'writeBin');
    const entryBytes = toU8(newEntry, 'writeBin: newEntry');
    const t = ME.toc(src);

    // model entry: appended (its size may change). Both player copies point at it; where P2's other
    // children differ (Tsutomu's prop model), P2 gets its own copy with the same new model.
    const model = ME.kids(entryBytes)[0];
    const appended = [];
    const rowWrites = [];
    let curLen = src.length;
    const modelRows = resolved.model[0] === resolved.model[1]
      ? [resolved.model[0]]
      : [resolved.model[0], resolved.model[1]];
    for (const row of modelRows) {
      const children = ME.kids(ME.entry(src, row));
      if (!bytesEqual(children[0], cos.model)) {
        throw new ImportError(`entry ${row} does not hold the same model as entry ${resolved.model[0]}`);
      }
      const data = ME.dfs([model].concat(children.slice(1)));
      let found = null;
      for (let i = 0; i < appended.length; i++) {
        if (bytesEqual(appended[i].data, data)) {
          found = appended[i];
          break;
        }
      }
      if (!found) {
        const prePad = (0x800 - (curLen % 0x800)) % 0x800;
        const off = curLen + prePad;
        const after = off + data.length;
        const postPad = (0x800 - (after % 0x800)) % 0x800;
        curLen = after + postPad;
        found = {data, off};
        appended.push(found);
      }
      rowWrites.push({row, off: found.off, len: data.length});
    }

    const out = new Uint8Array(curLen);
    out.set(src, 0);
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (let i = 0; i < appended.length; i++) {
      out.set(appended[i].data, appended[i].off);
    }
    for (let i = 0; i < rowWrites.length; i++) {
      const {row, off, len} = rowWrites[i];
      dv.setUint32(8 + 8 * row, off, true);
      dv.setUint32(12 + 8 * row, len, true);
    }

    const timEntries = newTims instanceof Map
      ? Array.from(newTims.entries())
      : Object.keys(newTims || {}).map(k => [Number(k), newTims[k]]);

    const texRows = resolved.tex[0] === resolved.tex[1]
      ? [resolved.tex[0]]
      : [resolved.tex[0], resolved.tex[1]];
    for (const row of texRows) {
      const [o, s] = t[row];
      const entrySlice = src.subarray(o, o + s);
      const ch = ME.kids(entrySlice);
      const offs = ME.toc(entrySlice);
      const slots = CG.texSlots(ch);
      for (const [slot, td] of timEntries) {
        const ci = slots[slot];
        const old = CG.timParse(ch[ci]);
        const ref = cos.tims[slot];
        if (
          old.width !== ref.width ||
          old.height !== ref.height ||
          !bytesEqual(old.idx, ref.idx) ||
          old.clutRows !== ref.clutRows ||
          old.clutCols !== ref.clutCols ||
          !bytesEqual(old.clut, ref.clut)
        ) {
          throw new ImportError(`texture page ${slot} of entry ${row} differs from entry ${resolved.tex[0]}`);
        }
        const idxArg = td.width !== undefined ? {data: td.idx, width: td.width, height: td.height} : td.idx;
        const palArg = td.rows !== undefined ? {data: td.pal, rows: td.rows, cols: td.cols} : td.pal;
        const tim = CT.timBytes(ch[ci], idxArg, palArg);
        const [co, cs] = offs[ci];
        if (tim.length !== cs) {
          throw new Error(`re-encoded TIM length ${tim.length} does not match original ${cs}`);
        }
        out.set(tim, o + co);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- import_costume
  function importCostumeCore(binbytes, e, glbBytes, options) {
    const opts = options || {};
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const CT = getCostumeTextures();

    const log = Array.isArray(opts.log) ? opts.log : [];
    const rows = resolveRows(e, opts.rows, ME, binbytes);
    const cid = rows.cid;
    if (!ME.KNOWN_IDS.has(cid)) {
      throw new ImportError(`character id ${cid} is unknown: its memory use cannot be computed`);
    }
    const cos = new CG.Costume(binbytes, e, {
      primTable: opts.primTable,
      handTable: opts.handTable,
      texRow: rows.tex[0],
    });
    const {faces, images, packed} = CG._readEdit(cos, glbBytes, log, {decodeImage: opts.decodeImage});
    const errors = [];

    // 1. Match faces to the original primitives
    const grid = CG.keyGrid(cos.faces.flatMap(f => f.corners.map(c => c[0])));
    const byKey = new Map();
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      const k = CG.faceKey(f.mat, f.corners.map(c => [c[0], c[4]]), grid);
      let arr = byKey.get(k);
      if (!arr) { arr = []; byKey.set(k, arr); }
      arr.push(fi);
    }

    const norms = cos.normalTable();
    const round = ME.roundHalfToEven;
    const used = new Set();
    const matched = new Map();
    for (let oi = 0; oi < cos.faces.length; oi++) {
      const of = cos.faces[oi];
      const cs = of.corners;
      const triSets = cs.length === 3 ? [[[0, 1, 2]]] : [[[0, 1, 2], [1, 3, 2]], [[0, 1, 3], [0, 3, 2]]];
      for (const split of triSets) {
        const got = [];
        for (const tri of split) {
          const k = CG.faceKey(of.mat, tri.map(x => [cs[x][0], cs[x][3]]), grid);
          const order = tri.map(x => CG.cornerKey(cs[x][0], cs[x][3], grid));
          const list = byKey.get(k) || [];
          let found = -1;
          for (let li = 0; li < list.length; li++) {
            const fi = list[li];
            if (
              !used.has(fi) &&
              !got.includes(fi) &&
              sameWayRound(order, faces[fi].corners, c => CG.cornerKey(c[0], c[4], grid)) &&
              (of.mat !== 'col' || sameTint(of, faces[fi].corners, norms, cos.primTable, ME, CG, grid))
            ) {
              found = fi;
              break;
            }
          }
          if (found < 0) break;
          got.push(found);
        }
        if (got.length === split.length) {
          matched.set(oi, got);
          for (const fi of got) used.add(fi);
          break;
        }
      }
    }
    const exact = new Set(matched.keys());

    // Moved faces: same material and same UV at every corner, vertices moved
    const byUv = new Map();
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      if (!used.has(fi) && f.mat !== 'col') {
        const k = uvSetKey(f.mat, f.corners.map(c => c[4]));
        let arr = byUv.get(k);
        if (!arr) { arr = []; byUv.set(k, arr); }
        arr.push(fi);
      }
    }
    for (let oi = 0; oi < cos.faces.length; oi++) {
      const of = cos.faces[oi];
      const cs = of.corners;
      if (matched.has(oi) || of.mat === 'col') continue;
      const uniqUvs = new Set(cs.map(c => uvStr(c[3])));
      if (uniqUvs.size < cs.length) continue;
      const origBones = new Set(cs.map(c => c[1]));
      const triSets = cs.length === 3 ? [[[0, 1, 2]]] : [[[0, 1, 2], [1, 3, 2]]];
      for (const split of triSets) {
        const got = [];
        const at = new Map();
        for (const tri of split) {
          const k = uvSetKey(of.mat, tri.map(x => cs[x][3]));
          const order = tri.map(x => uvStr(cs[x][3]));
          const list = byUv.get(k) || [];
          let found = -1;
          for (let li = 0; li < list.length; li++) {
            const fi = list[li];
            if (
              !used.has(fi) &&
              !got.includes(fi) &&
              faces[fi].corners.every(c => origBones.has(c[1])) &&
              sameWayRound(order, faces[fi].corners, c => uvStr(c[4])) &&
              faces[fi].corners.every(c => {
                const u = uvStr(c[4]);
                const ck = CG.cornerKey(c[0], null, grid);
                return !at.has(u) || at.get(u).key === ck;
              })
            ) {
              found = fi;
              break;
            }
          }
          if (found < 0) break;
          got.push(found);
          for (const c of faces[found].corners) {
            const p = c[0];
            at.set(uvStr(c[4]), {
              key: CG.cornerKey(p, null, grid),
              pos: [0, 1, 2].map(i => round(p[i] - grid[i])),
            });
          }
        }
        if (got.length === split.length) {
          if (cs.length === 4 && ME.facingShare(cs.map(c => [at.get(uvStr(c[3])).pos])) < 0.25) {
            break;
          }
          matched.set(oi, got);
          for (const fi of got) used.add(fi);
          break;
        }
      }
    }

    const newFaces = [];
    for (let fi = 0; fi < faces.length; fi++) if (!used.has(fi)) newFaces.push(faces[fi]);
    const lost = [];
    for (let oi = 0; oi < cos.faces.length; oi++) if (!exact.has(oi)) lost.push(oi);
    const moved = matched.size - exact.size;
    log.push(
      `faces: ${cos.faces.length} original polygons: ${exact.size} unchanged, ${moved} moved, ` +
      `${cos.faces.length - matched.size} removed or reshaped; ${newFaces.length} new triangles`
    );
    const baseEdited = new Set();
    for (const [oi, fis] of matched.entries()) {
      if (!fis.every(fi => faces[fi].base)) continue;
      const of = cos.faces[oi];
      const t = getPrimDef(cos.primTable, of.type);
      const cs = matchedCorners(of, fis, faces, CG, grid);
      for (let ci = 0; ci < t.corners.length; ci++) {
        const col = t.corners[ci].col;
        if (col) {
          const origRgb = col[0] === 'N' ? norms[ME.nfield(of.rec, col)][1] : of.rec.subarray(col[1], col[1] + 3);
          const got = cs[ci][3];
          if (Math.max(Math.abs(clampInt(round(got[0] * 255), 0, 255) - origRgb[0]), Math.abs(clampInt(round(got[1] * 255), 0, 255) - origRgb[1]), Math.abs(clampInt(round(got[2] * 255), 0, 255) - origRgb[2])) > 2) {
            baseEdited.add(oi);
            break;
          }
        }
      }
    }
    if (baseEdited.size > 0) {
      log.push(`base colour changed on ${baseEdited.size} picture faces`);
    }

    // 2. Which parts change
    for (const f of newFaces) {
      for (const c of f.corners) {
        if (!Object.prototype.hasOwnProperty.call(cos.meshes, c[1])) {
          errors.push(
            `a new face uses bone node${pad2(c[1])}, which has no mesh in the game ` +
            '(weight it to a body-part bone)'
          );
        }
      }
    }
    const changed = new Set();
    for (const oi of lost) changed.add(cos.faces[oi].owner);
    for (const oi of baseEdited) changed.add(cos.faces[oi].owner);
    const ownerNew = [];
    for (const f of newFaces) {
      let bestNode = null;
      let bestRank = -Infinity;
      const seen = new Set();
      for (const c of f.corners) {
        const j = c[1];
        if (seen.has(j)) continue;
        seen.add(j);
        const r = Object.prototype.hasOwnProperty.call(cos.rank, j) ? cos.rank[j] : -1;
        if (r > bestRank) { bestRank = r; bestNode = j; }
      }
      ownerNew.push(bestNode);
      changed.add(bestNode);
    }
    if (errors.length > 0) {
      throw new ImportError(errors.join('\n'), errors);
    }
    const sortedChangedIds = Array.from(changed).sort((a, b) => a - b);
    log.push('parts rebuilt: ' + (sortedChangedIds.map(i => `node${pad2(i)}`).join(', ') || 'none'));

    let meshes = {};
    for (const k of Object.keys(cos.meshes)) meshes[Number(k)] = Object.assign({}, cos.meshes[k]);
    if (changed.size > 0) {
      const extra = new Map();
      let trialLog = [];
      let trialErrors = [];
      let out = null;
      let converged = false;
      for (let pass = 0; pass < 4; pass++) {
        const need = new Map();
        trialLog = [];
        trialErrors = [];
        out = rebuild(cos, meshes, changed, matched, faces, newFaces, ownerNew, trialLog, trialErrors, extra, need, baseEdited);
        const added = new Map();
        for (const [j, ks] of need.entries()) {
          const prev = extra.get(j);
          const diff = [];
          for (const [kStr, vec] of ks.entries()) {
            if (!prev || !prev.has(kStr)) diff.push([kStr, vec]);
          }
          if (diff.length > 0) added.set(j, diff);
        }
        if (added.size === 0) {
          converged = true;
          break;
        }
        for (const [j, diff] of added.entries()) {
          let ex = extra.get(j);
          if (!ex) { ex = new Map(); extra.set(j, ex); }
          for (const [kStr, vec] of diff) ex.set(kStr, vec);
          changed.add(j);
        }
      }
      if (!converged) {
        trialErrors.push('seam vertices still missing after 4 passes');
      }
      for (const line of trialLog) log.push(line);
      for (const err of trialErrors) errors.push(err);
      for (const j of Array.from(extra.keys()).sort((a, b) => a - b)) {
        log.push(
          `node${pad2(j)}: ${extra.get(j).size} seam-only vertices kept as own vertices ` +
          '(used only by faces of later parts)'
        );
      }
      meshes = out;
    }
    if (errors.length > 0) {
      throw new ImportError(errors.join('\n'), errors);
    }

    const newModel = changed.size > 0
      ? ME.modelBytes(cos.model, cos.nodes, cos.order, cos.spans, meshes)
      : cos.model;
    const {end: end2} = ME.parseModel(newModel);
    if (end2 !== newModel.length) {
      throw new Error(`rebuilt model block not fully consumed (${end2} != ${newModel.length})`);
    }

    // 3. Textures
    const finalFaces = facesOf(newModel, cos);
    const newTims = CT.encodeTextures(cos, images, finalFaces, log, packed);

    // 4. Budget (each player's own copy: Tsutomu's P2 prop model differs from P1's)
    const newEntry = ME.dfs([newModel].concat(cos.children.slice(1)));
    const oldPk = ME.packets(cos.model);
    const newPk = ME.packets(newModel);
    for (const [side, row] of [['P1', rows.model[0]], ['P2', rows.model[1]]]) {
      let old = ME.entry(binbytes, row);
      if (!bytesEqual(ME.kids(old)[0], cos.model)) {
        old = cos.entry;
      }
      const nextEntry = ME.dfs([newModel].concat(ME.kids(old).slice(1)));
      const limit = SLOTS[side];
      const total = ME.memoryUse(nextEntry, cid);
      const oldTotal = ME.memoryUse(old, cid);
      log.push(
        `memory ${side}: ${total} of ${limit} bytes (${fmtSigned(limit - total)} spare; original costume ` +
        `${fmtSigned(limit - oldTotal)} spare). Model block ${cos.model.length} -> ${newModel.length} B, ` +
        `GPU packets ${oldPk} -> ${newPk} B per frame buffer`
      );
      if (total > limit) {
        errors.push(
          `over the ${side} memory budget by ${total - limit} bytes: remove faces ` +
          '(a textured quad costs about 128 bytes, a textured triangle about 100)'
        );
      }
    }
    if (errors.length > 0) {
      throw new ImportError(errors.join('\n'), errors);
    }

    return {cos, newEntry, newTims, log};
  }

  function importCostume(binBytes, entryIndex, glbBytes, options) {
    const src = toU8(binBytes, 'importCostume: binBytes');
    const {cos, newEntry, newTims, log} = importCostumeCore(src, entryIndex, glbBytes, options);
    const bin = writeBin(src, entryIndex, newEntry, newTims, cos, options && options.rows);
    return {
      bin,
      log,
      report: log.join('\n'),
      cos,
      newEntry,
      newTims,
    };
  }

  return {
    PACKET,
    SLOTS,
    SEAM_SNAP,
    MAX_SLOT,
    NEW_TYPES,
    ImportError,
    facesOf,
    faces_of: facesOf,
    rebuild,
    writeBin,
    write_bin: writeBin,
    importCostume,
    import_costume: importCostume,
  };
});
