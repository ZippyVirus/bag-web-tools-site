/* Browser-safe BAG2 rig importer: moves bone rest positions from an edited .glb into the game model. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeRig = api;
})(globalThis, function (root) {
  'use strict';

  const GLB_MAGIC = 0x46546c67; // 'glTF'
  const GLB_VERSION = 2;
  const CHUNK_JSON = 0x4e4f534a; // 'JSON'
  const CHUNK_BIN = 0x004e4942; // 'BIN\0'
  const DEFAULT_TOLERANCE = 0.0005;
  const REST_EPS = 1e-5;
  const DIRECTION_NOTE_DEG = 10.0;
  const SYMMETRY_NOTE_RATIO = 0.02;

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-rig.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);
  const getModelEncode = () => dep('ModelEncode', './model-encode.js', false);
  const getCostumeGeometry = () => dep('CostumeGeometry', './costume-geometry.js', false);
  const getCostumeTables = () => dep('CostumeTables', './costume-tables.js', true);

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

  function encodeUtf8(str) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(str);
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function writeContainer(gltf, bin) {
    const binBytes = bin ? toU8(bin, 'writeContainer: bin') : new Uint8Array(0);
    const jsRaw = encodeUtf8(JSON.stringify(gltf));
    const jsPad = (4 - (jsRaw.length % 4)) % 4;
    const jsLen = jsRaw.length + jsPad;
    const hasBin = binBytes.length > 0;
    const binPad = hasBin ? (4 - (binBytes.length % 4)) % 4 : 0;
    const binLen = binBytes.length + binPad;
    const totalLen = 12 + 8 + jsLen + (hasBin ? 8 + binLen : 0);

    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, GLB_MAGIC, true);
    dv.setUint32(4, GLB_VERSION, true);
    dv.setUint32(8, totalLen, true);

    dv.setUint32(12, jsLen, true);
    dv.setUint32(16, CHUNK_JSON, true);
    out.set(jsRaw, 20);
    for (let i = 0; i < jsPad; i++) out[20 + jsRaw.length + i] = 0x20;

    if (hasBin) {
      const binChunkOff = 20 + jsLen;
      dv.setUint32(binChunkOff, binLen, true);
      dv.setUint32(binChunkOff + 4, CHUNK_BIN, true);
      out.set(binBytes, binChunkOff + 8);
    }
    return out;
  }

  // ---------------------------------------------------------------- math helpers
  function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  }

  function add3(a, b) {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  }

  function dist3(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  function len3(v) {
    return Math.hypot(v[0], v[1], v[2]);
  }

  function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function angleDeg3(a, b) {
    const la = len3(a);
    const lb = len3(b);
    if (la < 1e-6 || lb < 1e-6) return 0;
    let c = dot3(a, b) / (la * lb);
    if (c > 1) c = 1;
    else if (c < -1) c = -1;
    return Math.acos(c) * (180 / Math.PI);
  }

  function mulRot3(m, v) {
    return [
      m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
      m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
      m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
    ];
  }

  function mulRot3T(m, v) {
    return [
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
    ];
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

  function rotToQuat(m) {
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[4], m11 = m[5], m12 = m[6];
    const m20 = m[8], m21 = m[9], m22 = m[10];
    const tr = m00 + m11 + m22;
    let x, y, z, w;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1.0) * 2.0;
      w = 0.25 * s;
      x = (m21 - m12) / s;
      y = (m02 - m20) / s;
      z = (m10 - m01) / s;
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2.0;
      w = (m21 - m12) / s;
      x = 0.25 * s;
      y = (m01 + m10) / s;
      z = (m02 + m20) / s;
    } else if (m11 > m22) {
      const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2.0;
      w = (m02 - m20) / s;
      x = (m01 + m10) / s;
      y = 0.25 * s;
      z = (m12 + m21) / s;
    } else {
      const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2.0;
      w = (m10 - m01) / s;
      x = (m02 + m20) / s;
      y = (m12 + m21) / s;
      z = 0.25 * s;
    }
    const len = Math.hypot(x, y, z, w) || 1.0;
    return [x / len, y / len, z / len, w / len];
  }

  function matFromTRS(t, r, s) {
    const [tx, ty, tz] = t;
    const [x, y, z, w] = r;
    const [sx, sy, sz] = s;
    const m = new Float64Array(16);
    m[0] = (1 - 2 * (y * y + z * z)) * sx;
    m[1] = (2 * (x * y - z * w)) * sy;
    m[2] = (2 * (x * z + y * w)) * sz;
    m[3] = tx;
    m[4] = (2 * (x * y + z * w)) * sx;
    m[5] = (1 - 2 * (x * x + z * z)) * sy;
    m[6] = (2 * (y * z - x * w)) * sz;
    m[7] = ty;
    m[8] = (2 * (x * z - y * w)) * sx;
    m[9] = (2 * (y * z + x * w)) * sy;
    m[10] = (1 - 2 * (x * x + y * y)) * sz;
    m[11] = tz;
    m[15] = 1;
    return m;
  }

  function nodeLocalMatrix(node) {
    if (node && node.matrix !== undefined) {
      const out = new Float64Array(16);
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) out[r * 4 + c] = node.matrix[c * 4 + r];
      }
      return out;
    }
    const t = (node && node.translation) || [0, 0, 0];
    const r = (node && node.rotation) || [0, 0, 0, 1];
    const s = (node && node.scale) || [1, 1, 1];
    return matFromTRS(t, r, s);
  }

  function maxDiffIdentity(m) {
    let best = 0;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const d = Math.abs(m[r * 4 + c] - (r === c ? 1 : 0));
        if (d > best) best = d;
      }
    }
    return best;
  }

  function maxDiffMat(a, b) {
    let best = 0;
    for (let i = 0; i < 16; i++) {
      const d = Math.abs(a[i] - b[i]);
      if (d > best) best = d;
    }
    return best;
  }

  function toColMajor(m) {
    const out = new Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) out[c * 4 + r] = m[r * 4 + c];
    }
    return out;
  }

  function decomposeTRS(m) {
    const t = [m[3], m[7], m[11]];
    let sx = Math.hypot(m[0], m[4], m[8]);
    let sy = Math.hypot(m[1], m[5], m[9]);
    let sz = Math.hypot(m[2], m[6], m[10]);
    const det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8]);
    if (det < 0) sx = -sx;
    if (Math.abs(sx) < 1e-12 || Math.abs(sy) < 1e-12 || Math.abs(sz) < 1e-12) {
      return null;
    }
    const R = new Float64Array(16);
    R[0] = m[0] / sx; R[1] = m[1] / sy; R[2] = m[2] / sz;
    R[4] = m[4] / sx; R[5] = m[5] / sy; R[6] = m[6] / sz;
    R[8] = m[8] / sx; R[9] = m[9] / sy; R[10] = m[10] / sz;
    R[15] = 1;
    const r = rotToQuat(R);
    const s = [sx, sy, sz];
    const recon = matFromTRS(t, r, s);
    return {t, r, s, err: maxDiffMat(m, recon)};
  }

  function glbParentMap(nodes) {
    const parent = new Int32Array(nodes.length).fill(-1);
    for (let i = 0; i < nodes.length; i++) {
      const ch = nodes[i] && nodes[i].children;
      if (!Array.isArray(ch)) continue;
      for (let k = 0; k < ch.length; k++) parent[ch[k]] = i;
    }
    return parent;
  }

  function skinMeshWorldMap(g, nodes) {
    const worldMats = g.world();
    const map = new Map();
    for (let ni = 0; ni < nodes.length; ni++) {
      const nd = nodes[ni];
      if (nd && nd.mesh !== undefined && nd.skin !== undefined && nd.skin !== null) {
        if (!map.has(nd.skin)) map.set(nd.skin, worldMats[ni]);
      }
    }
    return map;
  }

  // ---------------------------------------------------------------- 1. restGlb
  function restGlb(glbBytes) {
    const GR = getGlbReader();
    const src = toU8(glbBytes, 'restGlb: glbBytes');
    const g = new GR.Glb(src);
    const skins = Array.isArray(g.js.skins) ? g.js.skins : [];
    const nodes = Array.isArray(g.js.nodes) ? g.js.nodes : [];
    if (skins.length === 0 || nodes.length === 0) return src;

    const skinMeshWorld = skinMeshWorldMap(g, nodes);
    const restWorld = new Map();
    let alreadyAtRest = true;
    for (let si = 0; si < skins.length; si++) {
      const sk = g.skin(si);
      const meshWorld = skinMeshWorld.get(si) || GR.identity4();
      const invMeshWorld = invert4(meshWorld);
      for (let k = 0; k < sk.joints.length; k++) {
        const j = sk.joints[k];
        if (maxDiffIdentity(GR.mul4(invMeshWorld, sk.jointMatrices[k])) > REST_EPS) {
          alreadyAtRest = false;
        }
        if (!restWorld.has(j)) {
          restWorld.set(j, GR.mul4(meshWorld, invert4(sk.inverseBindMatrices[k])));
        }
      }
    }
    if (alreadyAtRest) return src;

    const parent = glbParentMap(nodes);
    const animatedNodes = new Set();
    if (Array.isArray(g.js.animations)) {
      for (let ai = 0; ai < g.js.animations.length; ai++) {
        const anim = g.js.animations[ai];
        const channels = anim && Array.isArray(anim.channels) ? anim.channels : [];
        for (let ci = 0; ci < channels.length; ci++) {
          const tgt = channels[ci] && channels[ci].target;
          if (tgt && typeof tgt.node === 'number') animatedNodes.add(tgt.node);
        }
      }
    }

    const newWorld = new Array(nodes.length).fill(null);
    function computeWorld(i) {
      if (newWorld[i] !== null) return newWorld[i];
      if (restWorld.has(i)) {
        newWorld[i] = restWorld.get(i);
        return newWorld[i];
      }
      const p = parent[i];
      const loc = nodeLocalMatrix(nodes[i]);
      newWorld[i] = p >= 0 ? GR.mul4(computeWorld(p), loc) : loc;
      return newWorld[i];
    }
    for (let i = 0; i < nodes.length; i++) computeWorld(i);

    const outJson = JSON.parse(JSON.stringify(g.js));
    for (const j of restWorld.keys()) {
      const p = parent[j];
      const pw = p >= 0 ? newWorld[p] : GR.identity4();
      const L = GR.mul4(invert4(pw), newWorld[j]);
      const nd = outJson.nodes[j];
      const trs = decomposeTRS(L);
      if (trs && (trs.err <= REST_EPS || animatedNodes.has(j))) {
        delete nd.matrix;
        nd.translation = trs.t;
        nd.rotation = trs.r;
        const unitScale =
          Math.abs(trs.s[0] - 1) <= 1e-6 &&
          Math.abs(trs.s[1] - 1) <= 1e-6 &&
          Math.abs(trs.s[2] - 1) <= 1e-6;
        if (unitScale) delete nd.scale;
        else nd.scale = trs.s;
      } else {
        delete nd.translation;
        delete nd.rotation;
        delete nd.scale;
        nd.matrix = toColMajor(L);
      }
    }

    return writeContainer(outJson, g.bin);
  }

  // ---------------------------------------------------------------- helpers for readRig
  function resolveHands(cos, nodes, options) {
    const CTables = getCostumeTables();
    if (options && options.hands !== undefined) return options.hands;
    if (cos && cos.hands !== undefined) return cos.hands;
    if (cos && cos.e !== undefined && cos.e !== null) {
      const ht = (options && (options.handTable || options.HT)) || (CTables && CTables.handTable) || null;
      if (ht && Object.prototype.hasOwnProperty.call(ht, String(cos.e))) {
        const cand = ht[String(cos.e)];
        if (!(cand && typeof cand.nodes === 'number' && cand.nodes !== nodes.length)) {
          return cand;
        }
      }
    }
    return null;
  }

  function buildHandCopyMap(hands) {
    const src = new Map();
    if (!hands || typeof hands !== 'object') return src;
    if (hands.copies) {
      for (const d of Object.keys(hands.copies)) {
        const arr = hands.copies[d];
        if (Array.isArray(arr) && arr.length > 0) src.set(Number(d), arr[0]);
      }
    }
    const codes = hands.codes ? Object.values(hands.codes) : [];
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c && c.copies) {
        for (const d of Object.keys(c.copies)) {
          const dk = Number(d);
          const arr = c.copies[d];
          if (!src.has(dk) && Array.isArray(arr) && arr.length > 0) src.set(dk, arr[0]);
        }
      }
    }
    return src;
  }

  function topoOrder(n, parentArr) {
    const depth = new Int32Array(n).fill(-1);
    function getDepth(i) {
      if (depth[i] >= 0) return depth[i];
      const p = parentArr[i];
      depth[i] = p >= 0 ? getDepth(p) + 1 : 0;
      return depth[i];
    }
    const idx = new Array(n);
    for (let i = 0; i < n; i++) {
      getDepth(i);
      idx[i] = i;
    }
    idx.sort((a, b) => (depth[a] - depth[b]) || (a - b));
    return idx;
  }

  function collectShadowSet(nodes) {
    const n = nodes.length;
    const hasVisibleMesh = new Uint8Array(n);
    const hasType4 = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (nodes[i].type === 1 || nodes[i].type === 2) {
        for (let p = i; p >= 0; p = nodes[p].a) hasVisibleMesh[p] = 1;
      }
      if (nodes[i].type === 4) {
        for (let p = i; p >= 0; p = nodes[p].a) hasType4[p] = 1;
      }
    }
    const shadowSet = new Set();
    for (let i = 0; i < n; i++) {
      if (nodes[i].type === 4 || (hasType4[i] && !hasVisibleMesh[i])) {
        shadowSet.add(i);
      }
    }
    return shadowSet;
  }

  function checkUniformScale(m) {
    const sx = Math.hypot(m[0], m[4], m[8]);
    const sy = Math.hypot(m[1], m[5], m[9]);
    const sz = Math.hypot(m[2], m[6], m[10]);
    const maxS = Math.max(sx, sy, sz);
    const minS = Math.min(sx, sy, sz);
    if (maxS < 1e-9 || (maxS - minS) / maxS > 1e-3) {
      return {ok: false, sx, sy, sz};
    }
    const c0 = [m[0] / sx, m[4] / sx, m[8] / sx];
    const c1 = [m[1] / sy, m[5] / sy, m[9] / sy];
    const c2 = [m[2] / sz, m[6] / sz, m[10] / sz];
    if (Math.abs(dot3(c0, c1)) > 1e-3 || Math.abs(dot3(c0, c2)) > 1e-3 || Math.abs(dot3(c1, c2)) > 1e-3) {
      return {ok: false, sx, sy, sz};
    }
    return {ok: true, sx, sy, sz};
  }

  function readInt32Trans(modelBytes, xfOff) {
    const dv = new DataView(modelBytes.buffer, modelBytes.byteOffset + xfOff, 40);
    return [dv.getInt32(24, true), dv.getInt32(28, true), dv.getInt32(32, true)];
  }

  function writeInt32Trans(modelBytes, xfOff, trans) {
    const dv = new DataView(modelBytes.buffer, modelBytes.byteOffset + xfOff, 40);
    dv.setInt32(24, trans[0], true);
    dv.setInt32(28, trans[1], true);
    dv.setInt32(32, trans[2], true);
  }

  // ---------------------------------------------------------------- 2. readRig
  function readRig(cos, glbBytes, options) {
    const opts = options || {};
    const GR = getGlbReader();
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const SCALE = CG.SCALE;
    const round = ME.roundHalfToEven;
    const tolerance = opts.tolerance !== undefined ? opts.tolerance : DEFAULT_TOLERANCE;

    if (!cos || typeof cos !== 'object') {
      throw new Error('readRig: cos (costume from CostumeGeometry) is required');
    }
    const origModel = toU8(
      cos.model !== undefined ? cos.model : (cos.modelBytes !== undefined ? cos.modelBytes : opts.modelBytes),
      'readRig: cos.model'
    );
    const parsedSpans = (cos.nodes && cos.spans && cos.order)
      ? {nodes: cos.nodes, order: cos.order, spans: cos.spans}
      : ME.nodeSpans(origModel);
    const nodes = parsedSpans.nodes;
    const spans = parsedSpans.spans;
    const n = nodes.length;
    const cosLike = {nodes};

    const hands = resolveHands(cos, nodes, opts);
    const altToDefault = buildHandCopyMap(hands);
    const rawBuild = CG.build(origModel, 1.0, null);
    const effBuild = hands ? CG.build(origModel, 1.0, hands) : rawBuild;
    const effParent = Array.isArray(cos.parent) && cos.parent.length === n ? cos.parent : effBuild.parent;
    const rawParent = nodes.map(nd => nd.a);

    const origWorldRaw = rawBuild.world;
    const origLocalRaw = rawBuild.local;
    const origWorldEff = effBuild.world;
    const origPosGlb = new Array(n);
    const origPosRawGlb = new Array(n);
    for (let i = 0; i < n; i++) {
      origPosGlb[i] = [origWorldEff[i][3] / SCALE, origWorldEff[i][7] / SCALE, origWorldEff[i][11] / SCALE];
      origPosRawGlb[i] = [origWorldRaw[i][3] / SCALE, origWorldRaw[i][7] / SCALE, origWorldRaw[i][11] / SCALE];
    }

    const notes = [];
    const errors = [];
    const g = glbBytes instanceof GR.Glb ? glbBytes : new GR.Glb(glbBytes);
    const gnodes = Array.isArray(g.js.nodes) ? g.js.nodes : [];
    const skins = Array.isArray(g.js.skins) ? g.js.skins : [];

    if (skins.length === 0) {
      errors.push('The .glb file has no skeleton skin.');
      return {moved: [], modelBytes: origModel.slice(), notes, errors};
    }

    // Collect which glTF joint nodes carry any vertex weight
    const weightedGltfNodes = new Set();
    for (let ni = 0; ni < gnodes.length; ni++) {
      const gn = gnodes[ni];
      if (!gn || gn.mesh === undefined || gn.skin === undefined || gn.skin === null) continue;
      const sk = g.skin(gn.skin);
      const mesh = g.js.meshes && g.js.meshes[gn.mesh];
      const prims = mesh && Array.isArray(mesh.primitives) ? mesh.primitives : [];
      for (let pi = 0; pi < prims.length; pi++) {
        const attrs = prims[pi].attributes || {};
        for (const attrKey of Object.keys(attrs)) {
          const jm = /^JOINTS_(\d+)$/.exec(attrKey);
          if (!jm) continue;
          const wKey = 'WEIGHTS_' + jm[1];
          if (attrs[wKey] === undefined) continue;
          const Jj = g.acc(attrs[attrKey]);
          const Ww = g.acc(attrs[wKey]);
          for (let v = 0; v < Jj.count; v++) {
            const base = v * 4;
            for (let c = 0; c < 4; c++) {
              if (Ww.data[base + c] > 1e-6) {
                const jk = Math.trunc(Jj.data[base + c]);
                if (jk >= 0 && jk < sk.joints.length) weightedGltfNodes.add(sk.joints[jk]);
              }
            }
          }
        }
      }
    }

    // Collect all skin joints and match by node(\d+)_ prefix
    const allSkinGltfNodes = new Set();
    const gltfToModel = new Map();
    const matched = new Map(); // model node index -> { gltfNode, name, restMat, restPos }
    const seenExtra = new Set();
    const seenNonUniform = new Set();

    const skinMeshWorld = skinMeshWorldMap(g, gnodes);
    for (let si = 0; si < skins.length; si++) {
      const sk = g.skin(si);
      const meshWorld = skinMeshWorld.get(si) || GR.identity4();
      for (let k = 0; k < sk.joints.length; k++) {
        const gj = sk.joints[k];
        allSkinGltfNodes.add(gj);
        const gname = (gnodes[gj] && gnodes[gj].name) || `joint_${gj}`;
        const m = /^node(\d+)_/.exec(gname);
        if (m) {
          const idx = Number(m[1]);
          if (idx >= 0 && idx < n) {
            if (matched.has(idx) && matched.get(idx).gltfNode !== gj) {
              errors.push(`Bone ${gname} appears more than once in the skeleton.`);
              continue;
            }
            if (!matched.has(idx)) {
              const restMat = GR.mul4(meshWorld, invert4(sk.inverseBindMatrices[k]));
              const sc = checkUniformScale(restMat);
              if (!sc.ok && !seenNonUniform.has(idx)) {
                seenNonUniform.add(idx);
                errors.push(
                  `Bone ${gname} has a non-uniform skin scale ` +
                  `(${sc.sx.toFixed(3)}, ${sc.sy.toFixed(3)}, ${sc.sz.toFixed(3)}): ` +
                  'apply uniform scale in Blender before exporting.'
                );
              }
              const restPos = [restMat[3], restMat[7], restMat[11]];
              matched.set(idx, {gltfNode: gj, name: gname, restMat, restPos});
              gltfToModel.set(gj, idx);
            }
            continue;
          }
        }
        if (!seenExtra.has(gj)) {
          seenExtra.add(gj);
          if (weightedGltfNodes.has(gj)) {
            errors.push(
              `Unknown extra bone ${gname} carries vertex weights: ` +
              'remove it or move its weights to an existing bone.'
            );
          } else {
            notes.push(`Extra bone ${gname} has no vertex weights and was ignored.`);
          }
        }
      }
    }

    const nameOf = i => (matched.has(i) ? matched.get(i).name : CG.jointName(cosLike, i));

    // Check missing joints
    for (let i = 0; i < n; i++) {
      if (!matched.has(i)) {
        errors.push(`Missing bone ${CG.jointName(cosLike, i)}: keep all original bones in the skeleton.`);
      }
    }

    // Check parent hierarchy (ignoring non-joint wrapper nodes such as an Armature object)
    const gParent = glbParentMap(gnodes);
    for (let i = 0; i < n; i++) {
      if (!matched.has(i)) continue;
      const gj = matched.get(i).gltfNode;
      let cur = gParent[gj];
      while (cur >= 0 && !allSkinGltfNodes.has(cur)) cur = gParent[cur];
      const expectedParent = effParent[i];
      if (cur < 0) {
        if (expectedParent >= 0) {
          errors.push(
            `Bone ${nameOf(i)} has no parent bone (original parent was ${nameOf(expectedParent)}): ` +
            'keep the original bone hierarchy.'
          );
        }
      } else if (gltfToModel.has(cur)) {
        const gotParent = gltfToModel.get(cur);
        if (gotParent !== expectedParent) {
          if (expectedParent < 0) {
            errors.push(
              `Bone ${nameOf(i)} was parented to ${nameOf(gotParent)} instead of staying a root bone: ` +
              'keep the original bone hierarchy.'
            );
          } else {
            errors.push(
              `Bone ${nameOf(i)} was reparented from ${nameOf(expectedParent)} to ${nameOf(gotParent)}: ` +
              'keep the original bone hierarchy.'
            );
          }
        }
      } else {
        const uname = (gnodes[cur] && gnodes[cur].name) || `joint_${cur}`;
        errors.push(
          `Bone ${nameOf(i)} was reparented to unknown bone ${uname}: keep the original bone hierarchy.`
        );
      }
    }

    if (errors.length > 0) {
      return {moved: [], modelBytes: origModel.slice(), notes, errors};
    }

    const editedPosGlb = new Array(n);
    for (let i = 0; i < n; i++) editedPosGlb[i] = matched.get(i).restPos;

    // Identify shadow skeleton and map shadow joints that sat on visible joints at rest
    const shadowSet = collectShadowSet(nodes);
    const visibleOrder = [];
    const shadowOrder = [];
    const orderRaw = topoOrder(n, rawParent);
    for (let k = 0; k < orderRaw.length; k++) {
      const i = orderRaw[k];
      if (shadowSet.has(i)) shadowOrder.push(i);
      else visibleOrder.push(i);
    }

    const visibleCandidates = [];
    for (let i = 0; i < n; i++) {
      if (!shadowSet.has(i) && !altToDefault.has(i)) visibleCandidates.push(i);
    }

    const shadowMatch = new Map(); // shadow node -> visible node
    for (let si = 0; si < shadowOrder.length; si++) {
      const s = shadowOrder[si];
      let bestV = -1;
      let bestD = Infinity;
      let bestMesh = -1;
      for (let vi = 0; vi < visibleCandidates.length; vi++) {
        const v = visibleCandidates[vi];
        const d = dist3(origPosGlb[s], origPosGlb[v]);
        if (d <= tolerance) {
          const isMesh = (nodes[v].type === 1 || nodes[v].type === 2) ? 1 : 0;
          if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && isMesh > bestMesh)) {
            bestD = d;
            bestV = v;
            bestMesh = isMesh;
          }
        }
      }
      if (bestV >= 0) shadowMatch.set(s, bestV);
    }

    // Check alternate hands moved differently from their default hand
    const diffAlts = [];
    for (const [alt, def] of altToDefault.entries()) {
      if (alt < 0 || alt >= n || def < 0 || def >= n) continue;
      const dAlt = sub3(editedPosGlb[alt], origPosGlb[alt]);
      const defMoved = dist3(editedPosGlb[def], origPosGlb[def]) > tolerance;
      const dDef = defMoved ? sub3(editedPosGlb[def], origPosGlb[def]) : [0, 0, 0];
      if (dist3(dAlt, dDef) > tolerance) {
        diffAlts.push([alt, def]);
      }
    }
    if (diffAlts.length === 1) {
      const [alt, def] = diffAlts[0];
      notes.push(
        `Alternate hand ${nameOf(alt)} was moved differently from default hand ${nameOf(def)}; ` +
        `only ${nameOf(def)} is used at run time.`
      );
    } else if (diffAlts.length > 1) {
      const names = diffAlts.map(([alt]) => nameOf(alt)).join(', ');
      notes.push(
        `Alternate hands (${names}) were moved differently from their default hands; ` +
        'only the default hand positions are used at run time.'
      );
    }

    // Determine target world positions and update transforms in modelBytes
    const outModel = origModel.slice();
    const targetPosGlb = new Array(n);
    const actualPosGlb = new Array(n);
    const posChanged = new Uint8Array(n);
    const movedVisible = new Set();

    // 1. Visible nodes (and root-2 nodes) in topological order along binary parent links
    for (let k = 0; k < visibleOrder.length; k++) {
      const i = visibleOrder[k];
      const p = rawParent[i];
      if (altToDefault.has(i)) {
        // Alternate hand bytes are never changed (game copies default hand at run time)
        targetPosGlb[i] = origPosRawGlb[i];
        actualPosGlb[i] = origPosRawGlb[i];
        posChanged[i] = 0;
        continue;
      }

      const dSelf = dist3(editedPosGlb[i], origPosGlb[i]);
      const selfMoved = dSelf > tolerance;
      if (selfMoved) movedVisible.add(i);
      targetPosGlb[i] = selfMoved ? editedPosGlb[i] : origPosGlb[i];

      const parentMoved = p >= 0 && posChanged[p] === 1;
      if (!selfMoved && !parentMoved) {
        actualPosGlb[i] = origPosRawGlb[i];
        posChanged[i] = 0;
        continue;
      }

      const xfOff = spans[i][1] - 40;
      const origTrans = readInt32Trans(origModel, xfOff);
      const newTrans = computeNewTrans(targetPosGlb[i], p, actualPosGlb, origWorldRaw, origLocalRaw, origTrans, SCALE, round);
      const transChanged = newTrans[0] !== origTrans[0] || newTrans[1] !== origTrans[1] || newTrans[2] !== origTrans[2];
      if (transChanged) writeInt32Trans(outModel, xfOff, newTrans);

      actualPosGlb[i] = forwardPos(p, actualPosGlb, origWorldRaw, origLocalRaw, newTrans, SCALE);
      posChanged[i] = dist3(actualPosGlb[i], origPosRawGlb[i]) > 1e-12 ? 1 : 0;
    }

    // 2. Shadow skeleton nodes in topological order
    for (let k = 0; k < shadowOrder.length; k++) {
      const s = shadowOrder[k];
      const p = rawParent[s];
      if (shadowMatch.has(s)) {
        const v = shadowMatch.get(s);
        const vMoved = movedVisible.has(v);
        const target = vMoved ? add3(origPosGlb[s], sub3(targetPosGlb[v], origPosGlb[v])) : origPosGlb[s];
        targetPosGlb[s] = target;

        if (dist3(editedPosGlb[s], origPosGlb[s]) > tolerance && dist3(editedPosGlb[s], target) > tolerance) {
          notes.push(`Shadow bone ${nameOf(s)} was moved, but visible bone ${nameOf(v)} takes priority.`);
        }

        const parentMoved = p >= 0 && posChanged[p] === 1;
        if (!vMoved && !parentMoved) {
          actualPosGlb[s] = origPosRawGlb[s];
          posChanged[s] = 0;
          continue;
        }

        const xfOff = spans[s][1] - 40;
        const origTrans = readInt32Trans(origModel, xfOff);
        const newTrans = computeNewTrans(target, p, actualPosGlb, origWorldRaw, origLocalRaw, origTrans, SCALE, round);
        const transChanged = newTrans[0] !== origTrans[0] || newTrans[1] !== origTrans[1] || newTrans[2] !== origTrans[2];
        if (transChanged) writeInt32Trans(outModel, xfOff, newTrans);

        actualPosGlb[s] = forwardPos(p, actualPosGlb, origWorldRaw, origLocalRaw, newTrans, SCALE);
        posChanged[s] = dist3(actualPosGlb[s], origPosRawGlb[s]) > 1e-12 ? 1 : 0;
      } else {
        // Unmatched shadow joint keeps its offset to the nearest shadow parent (original bytes achieve this)
        const target = p >= 0 ? add3(actualPosGlb[p], sub3(origPosRawGlb[s], origPosRawGlb[p])) : origPosRawGlb[s];
        targetPosGlb[s] = target;
        actualPosGlb[s] = target;
        posChanged[s] = p >= 0 ? posChanged[p] : 0;

        if (dist3(editedPosGlb[s], origPosGlb[s]) > tolerance && dist3(editedPosGlb[s], target) > tolerance) {
          notes.push(`Shadow bone ${nameOf(s)} was moved; shadow bones follow the visible skeleton.`);
        }
      }
    }

    // Build moved list and check bone direction turns (> 10 degrees)
    const moved = [];
    for (let i = 0; i < n; i++) {
      if (shadowSet.has(i) || altToDefault.has(i)) continue;
      const p = rawParent[i];
      let dirDeg = 0;
      if (p >= 0) {
        const v0 = sub3(origPosGlb[i], origPosGlb[p]);
        const v1 = sub3(targetPosGlb[i], targetPosGlb[p]);
        dirDeg = angleDeg3(v0, v1);
        if ((movedVisible.has(i) || movedVisible.has(p)) && dirDeg > DIRECTION_NOTE_DEG) {
          notes.push(
            `Bone ${nameOf(i)} turned ${dirDeg.toFixed(1)} degrees from ${nameOf(p)}: ` +
            'clips not redone for the new bones will look bent there.'
          );
        }
      }
      if (movedVisible.has(i)) {
        moved.push({
          node: i,
          name: nameOf(i),
          from: origPosGlb[i].slice(),
          to: targetPosGlb[i].slice(),
          distance: dist3(origPosGlb[i], targetPosGlb[i]),
          direction: dirDeg,
        });
      }
    }

    // Check left/right limb length symmetry (equally long originally, now > 2% different)
    const pairedRight = new Set();
    for (let i = 0; i < n; i++) {
      if (shadowSet.has(i) || altToDefault.has(i)) continue;
      const pi = rawParent[i];
      if (pi < 0) continue;
      const l0 = dist3(origPosGlb[i], origPosGlb[pi]);
      if (l0 <= tolerance) continue;
      const midX = 0.5 * (origPosGlb[i][0] + origPosGlb[pi][0]);
      if (midX <= 0.01) continue;

      const mirPos = [-origPosGlb[i][0], origPosGlb[i][1], origPosGlb[i][2]];
      const mirPar = [-origPosGlb[pi][0], origPosGlb[pi][1], origPosGlb[pi][2]];
      const posTol = Math.max(0.02, 0.25 * l0);

      let bestR = -1;
      let bestScore = Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i || pairedRight.has(j) || shadowSet.has(j) || altToDefault.has(j)) continue;
        const pj = rawParent[j];
        if (pj < 0) continue;
        const r0 = dist3(origPosGlb[j], origPosGlb[pj]);
        if (r0 <= tolerance) continue;
        const rMidX = 0.5 * (origPosGlb[j][0] + origPosGlb[pj][0]);
        if (rMidX >= -0.01) continue;
        const dp = dist3(origPosGlb[j], mirPos);
        const dpp = dist3(origPosGlb[pj], mirPar);
        if (dp <= posTol && dpp <= posTol) {
          const origDiffRatio = Math.abs(l0 - r0) / Math.max(l0, r0);
          if (origDiffRatio <= 0.01 && dp + dpp < bestScore) {
            bestScore = dp + dpp;
            bestR = j;
          }
        }
      }
      if (bestR >= 0) {
        pairedRight.add(bestR);
        const pr = rawParent[bestR];
        const l1 = dist3(targetPosGlb[i], targetPosGlb[pi]);
        const r1 = dist3(targetPosGlb[bestR], targetPosGlb[pr]);
        const max1 = Math.max(l1, r1);
        if (max1 > 1e-9) {
          const ratio = Math.abs(l1 - r1) / max1;
          if (ratio > SYMMETRY_NOTE_RATIO) {
            notes.push(
              `Left and right bones ${nameOf(i)} and ${nameOf(bestR)} were equally long ` +
              `but now differ by ${(ratio * 100).toFixed(1)} percent.`
            );
          }
        }
      }
    }

    return {moved, modelBytes: outModel, notes, errors};
  }

  function computeNewTrans(targetGlb, p, actualPosGlb, origWorldRaw, origLocalRaw, origTrans, SCALE, round) {
    if (p < 0) {
      return [
        round(targetGlb[0] * SCALE),
        round(targetGlb[1] * SCALE),
        round(targetGlb[2] * SCALE),
      ];
    }
    const delta = sub3(targetGlb, actualPosGlb[p]);
    const localDelta = mulRot3T(origWorldRaw[p], delta);
    const parentAcc = origLocalRaw[p][4];
    const out = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      if (Math.abs(parentAcc[a]) < 1e-12) {
        out[a] = origTrans[a];
      } else {
        out[a] = round((localDelta[a] / parentAcc[a]) * SCALE);
      }
    }
    return out;
  }

  function forwardPos(p, actualPosGlb, origWorldRaw, origLocalRaw, trans, SCALE) {
    if (p < 0) {
      return [trans[0] / SCALE, trans[1] / SCALE, trans[2] / SCALE];
    }
    const parentAcc = origLocalRaw[p][4];
    const local = [
      (trans[0] * parentAcc[0]) / SCALE,
      (trans[1] * parentAcc[1]) / SCALE,
      (trans[2] * parentAcc[2]) / SCALE,
    ];
    return add3(actualPosGlb[p], mulRot3(origWorldRaw[p], local));
  }

  // ---------------------------------------------------------------- 3. applyRig
  function resolveModelRows(binBytes, entryIndex, options, ME) {
    const rows = options && options.rows;
    const count = ME.toc(binBytes).length;
    if (rows === undefined || rows === null) {
      const cid = ME.characterOf(entryIndex);
      if (cid === null) {
        throw new Error(
          `entry ${entryIndex} is not a costume model entry: use the P1 copy (123..157 or 195..229, odd)`
        );
      }
      if (entryIndex + 1 >= count) {
        throw new Error(`entry ${entryIndex + 1} is not in this archive (0..${count - 1})`);
      }
      return [entryIndex, entryIndex + 1];
    }
    if (!rows || !Array.isArray(rows.model) || rows.model.length !== 2) {
      throw new Error('rows must provide {model: [m1, m2]}');
    }
    if (entryIndex !== rows.model[0]) {
      throw new Error(`entry ${entryIndex} does not match P1 model row ${rows.model[0]}`);
    }
    for (let i = 0; i < 2; i++) {
      const r = rows.model[i];
      if (!Number.isInteger(r) || r < 0 || r >= count) {
        throw new Error(`row ${r} is not in this archive (0..${count - 1})`);
      }
    }
    return rows.model[0] === rows.model[1] ? [rows.model[0]] : [rows.model[0], rows.model[1]];
  }

  function applyRig(binBytes, entryIndex, modelBytes, options) {
    const ME = getModelEncode();
    const src = toU8(binBytes, 'applyRig: binBytes');
    const newModel = toU8(modelBytes, 'applyRig: modelBytes');
    const modelRows = resolveModelRows(src, entryIndex, options, ME);
    const table = ME.toc(src);

    const [p1Off, p1Len] = table[modelRows[0]];
    const p1Entry = src.subarray(p1Off, p1Off + p1Len);
    const p1Toc = ME.toc(p1Entry);
    if (p1Toc.length === 0) {
      throw new Error(`entry ${modelRows[0]} has no model member`);
    }
    const [p1ModOff, p1ModLen] = p1Toc[0];
    if (newModel.length !== p1ModLen) {
      throw new Error(
        `applyRig requires same-size modelBytes: got ${newModel.length} bytes, expected ${p1ModLen} bytes`
      );
    }
    const origP1Model = p1Entry.subarray(p1ModOff, p1ModOff + p1ModLen);

    const writes = [];
    for (let i = 0; i < modelRows.length; i++) {
      const row = modelRows[i];
      const [eOff, eLen] = table[row];
      const entrySlice = src.subarray(eOff, eOff + eLen);
      const cToc = ME.toc(entrySlice);
      if (cToc.length === 0) {
        throw new Error(`entry ${row} has no model member`);
      }
      const [mOff, mLen] = cToc[0];
      if (mLen !== newModel.length) {
        throw new Error(
          `entry ${row} model size ${mLen} does not match modelBytes size ${newModel.length}`
        );
      }
      if (!bytesEqual(entrySlice.subarray(mOff, mOff + mLen), origP1Model)) {
        throw new Error(`entry ${row} does not hold the same model as entry ${modelRows[0]}`);
      }
      writes.push(eOff + mOff);
    }

    const out = new Uint8Array(src);
    for (let i = 0; i < writes.length; i++) {
      out.set(newModel, writes[i]);
    }
    return out;
  }

  return {
    DEFAULT_TOLERANCE,
    restGlb,
    rest_glb: restGlb,
    readRig,
    read_rig: readRig,
    applyRig,
    apply_rig: applyRig,
  };
});
