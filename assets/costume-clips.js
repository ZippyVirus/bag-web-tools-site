/* Browser-safe BAG2 dancer animation clips in and out of costume .glb files. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeClips = api;
})(globalThis, function (root) {
  'use strict';

  const GLB_MAGIC = 0x46546c67; // 'glTF'
  const GLB_VERSION = 2;
  const CHUNK_JSON = 0x4e4f534a; // 'JSON'
  const CHUNK_BIN = 0x004e4942; // 'BIN\0'
  const FPS = 30;
  const ANGLE_UNITS = 4096;
  const HALF_TURN = 2048;
  const ROOT_UNIT_FACTOR = 16; // (value / 2) * 32 game units per clip root unit
  const UNMAPPED_TRACK = 0xff;
  const KEEP_ANGLE_TOL = 2;
  const KEEP_ROOT_TOL = 4;
  const LENGTH_TOL_FRAMES = 0.5;
  const GIMBAL_SIN_EPS = 1e-4;
  const JOINT_RE = /^node(\d+)_/;
  const CLIP_NAME_RE = /clip[_ ]?(\d{1,3})/i;

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-clips.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);
  const getMotion = () => dep('BAG2Motion', './bag2-motion.js', false);
  const getCostumeGeometry = () => dep('CostumeGeometry', './costume-geometry.js', false);
  const getCostumeAutofit = () => dep('CostumeAutofit', './costume-autofit.js', true);

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  const dvOf = u8 => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const signed16 = v => (v << 16) >> 16;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function encodeUtf8(str) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(str);
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  // ---------------------------------------------------------------- GLB container helpers
  function parseRawGlb(input) {
    const bytes = toU8(input, 'glbBytes');
    if (bytes.length < 12) throw new Error('File is too short to be a .glb');
    const dv = dvOf(bytes);
    if (dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('Not a .glb file (invalid header)');
    if (dv.getUint32(4, true) !== GLB_VERSION) throw new Error('Unsupported .glb version (expected 2)');
    const total = dv.getUint32(8, true);
    if (total < 12 || total > bytes.length) throw new Error('Truncated .glb file');
    let json = null;
    let bin = new Uint8Array(0);
    let pos = 12;
    while (pos < total) {
      if (pos + 8 > total) throw new Error('Truncated .glb chunk header');
      const len = dv.getUint32(pos, true);
      const type = dv.getUint32(pos + 4, true);
      const start = pos + 8;
      if (len > total - start) throw new Error('Truncated .glb chunk body');
      const chunk = bytes.subarray(start, start + len);
      if (type === CHUNK_JSON) json = JSON.parse(decodeUtf8(chunk));
      else if (type === CHUNK_BIN) bin = chunk;
      pos = start + len;
    }
    if (!json || typeof json !== 'object') throw new Error('.glb is missing its JSON chunk');
    return {json, bin};
  }

  function buildRawGlb(json, binParts, binLen) {
    const jsRaw = encodeUtf8(JSON.stringify(json));
    const jsPad = (4 - (jsRaw.length % 4)) % 4;
    const jsLen = jsRaw.length + jsPad;
    const binPad = (4 - (binLen % 4)) % 4;
    const totalBinLen = binLen + binPad;
    const total = 12 + 8 + jsLen + 8 + totalBinLen;
    const out = new Uint8Array(total);
    const dv = dvOf(out);
    dv.setUint32(0, GLB_MAGIC, true);
    dv.setUint32(4, GLB_VERSION, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsLen, true);
    dv.setUint32(16, CHUNK_JSON, true);
    out.set(jsRaw, 20);
    for (let i = 0; i < jsPad; i++) out[20 + jsRaw.length + i] = 0x20;
    const binOff = 20 + jsLen;
    dv.setUint32(binOff, totalBinLen, true);
    dv.setUint32(binOff + 4, CHUNK_BIN, true);
    let p = binOff + 8;
    for (let i = 0; i < binParts.length; i++) {
      out.set(binParts[i], p);
      p += binParts[i].length;
    }
    return out;
  }

  // ---------------------------------------------------------------- math helpers
  function rotMatrix3(rx, ry, rz) {
    const k = (2 * Math.PI) / ANGLE_UNITS;
    const cx = Math.cos(rx * k), sx = Math.sin(rx * k);
    const cy = Math.cos(ry * k), sy = Math.sin(ry * k);
    const cz = Math.cos(rz * k), sz = Math.sin(rz * k);
    // Rz(rz) * Ry(ry) * Rx(rx), row-major
    return new Float64Array([
      cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
      sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
      -sy,     cy * sx,                cy * cx,
    ]);
  }

  function mul3(a, b) {
    return new Float64Array([
      a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
      a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
      a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
      a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
      a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
      a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
      a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
      a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
      a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
    ]);
  }

  function mul3T(a, b) {
    // a^T * b
    return new Float64Array([
      a[0] * b[0] + a[3] * b[3] + a[6] * b[6],
      a[0] * b[1] + a[3] * b[4] + a[6] * b[7],
      a[0] * b[2] + a[3] * b[5] + a[6] * b[8],
      a[1] * b[0] + a[4] * b[3] + a[7] * b[6],
      a[1] * b[1] + a[4] * b[4] + a[7] * b[7],
      a[1] * b[2] + a[4] * b[5] + a[7] * b[8],
      a[2] * b[0] + a[5] * b[3] + a[8] * b[6],
      a[2] * b[1] + a[5] * b[4] + a[8] * b[7],
      a[2] * b[2] + a[5] * b[5] + a[8] * b[8],
    ]);
  }

  function mul3BT(a, b) {
    // a * b^T
    return new Float64Array([
      a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
      a[0] * b[3] + a[1] * b[4] + a[2] * b[5],
      a[0] * b[6] + a[1] * b[7] + a[2] * b[8],
      a[3] * b[0] + a[4] * b[1] + a[5] * b[2],
      a[3] * b[3] + a[4] * b[4] + a[5] * b[5],
      a[3] * b[6] + a[4] * b[7] + a[5] * b[8],
      a[6] * b[0] + a[7] * b[1] + a[8] * b[2],
      a[6] * b[3] + a[7] * b[4] + a[8] * b[5],
      a[6] * b[6] + a[7] * b[7] + a[8] * b[8],
    ]);
  }

  function mat3From4(m) {
    const c0 = Math.hypot(m[0], m[4], m[8]) || 1;
    const c1 = Math.hypot(m[1], m[5], m[9]) || 1;
    const c2 = Math.hypot(m[2], m[6], m[10]) || 1;
    return new Float64Array([
      m[0] / c0, m[1] / c1, m[2] / c2,
      m[4] / c0, m[5] / c1, m[6] / c2,
      m[8] / c0, m[9] / c1, m[10] / c2,
    ]);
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
      if (maxVal === 0) throw new Error('Singular matrix in inverse bind matrices');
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

  function mat3ToQuat(m) {
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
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

  function quatToMat3(q) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    return new Float64Array([
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w),     2 * (x * z + y * w),
      2 * (x * y + z * w),     1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w),     2 * (y * z + x * w),     1 - 2 * (x * x + y * y),
    ]);
  }

  function trsToMat4(t, q, s) {
    const [tx, ty, tz] = t;
    const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    const x = q[0] / len, y = q[1] / len, z = q[2] / len, w = q[3] / len;
    const [sx, sy, sz] = s;
    return new Float64Array([
      (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y - z * w)) * sy,     (2 * (x * z + y * w)) * sz,     tx,
      (2 * (x * y + z * w)) * sx,     (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z - x * w)) * sz,     ty,
      (2 * (x * z - y * w)) * sx,     (2 * (y * z + x * w)) * sy,     (1 - 2 * (x * x + y * y)) * sz, tz,
      0, 0, 0, 1,
    ]);
  }

  function mat4TransposeFromColMajor(arr, offset) {
    const out = new Float64Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) out[r * 4 + c] = arr[offset + c * 4 + r];
    }
    return out;
  }

  function slerp(a, b, u) {
    const ax = a[0], ay = a[1], az = a[2], aw = a[3];
    let bx = b[0], by = b[1], bz = b[2], bw = b[3];
    let d = ax * bx + ay * by + az * bz + aw * bw;
    if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let s0, s1;
    if (d > 0.999995) {
      s0 = 1 - u;
      s1 = u;
    } else {
      const theta = Math.acos(Math.min(1, d));
      const sinT = Math.sin(theta);
      s0 = Math.sin((1 - u) * theta) / sinT;
      s1 = Math.sin(u * theta) / sinT;
    }
    const rx = s0 * ax + s1 * bx;
    const ry = s0 * ay + s1 * by;
    const rz = s0 * az + s1 * bz;
    const rw = s0 * aw + s1 * bw;
    const l = Math.hypot(rx, ry, rz, rw) || 1;
    return [rx / l, ry / l, rz / l, rw / l];
  }

  function nlerp(a, b, u) {
    let bx = b[0], by = b[1], bz = b[2], bw = b[3];
    if (a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw < 0) {
      bx = -bx; by = -by; bz = -bz; bw = -bw;
    }
    const x = a[0] * (1 - u) + bx * u;
    const y = a[1] * (1 - u) + by * u;
    const z = a[2] * (1 - u) + bz * u;
    const w = a[3] * (1 - u) + bw * u;
    const l = Math.hypot(x, y, z, w) || 1;
    return [x / l, y / l, z / l, w / l];
  }

  function wrapDelta4096(d) {
    return (((d + HALF_TURN) % ANGLE_UNITS) + ANGLE_UNITS) % ANGLE_UNITS - HALF_TURN;
  }

  function nearAngle(val, prev) {
    let v = Math.round(val);
    if (prev === null) {
      v = ((v % ANGLE_UNITS) + ANGLE_UNITS) % ANGLE_UNITS;
      if (v > HALF_TURN - 1) v -= ANGLE_UNITS;
      return v;
    }
    const d = wrapDelta4096(v - prev);
    return signed16(prev + d);
  }

  function angleDiff(a, b) {
    return Math.abs(wrapDelta4096(a - b));
  }

  function geodesicAngleUnits(r1, r2) {
    const tr =
      r1[0] * r2[0] + r1[3] * r2[3] + r1[6] * r2[6] +
      r1[1] * r2[1] + r1[4] * r2[4] + r1[7] * r2[7] +
      r1[2] * r2[2] + r1[5] * r2[5] + r1[8] * r2[8];
    const c = clamp((tr - 1) * 0.5, -1, 1);
    return (Math.acos(c) * ANGLE_UNITS) / (2 * Math.PI);
  }

  // Extract Rz*Ry*Rx angles (4096 a turn), picking the equivalent triple closest to prev.
  function mat3ToGameAngles(R, prev) {
    const toUnits = ANGLE_UNITS / (2 * Math.PI);
    const sy = clamp(-R[6], -1, 1);
    const cy = Math.sqrt(Math.max(0, 1 - sy * sy));
    const px = prev ? prev[0] : null;
    const py = prev ? prev[1] : null;
    const pz = prev ? prev[2] : null;

    if (cy < GIMBAL_SIN_EPS) {
      const yUnits = sy > 0 ? 1024 : -1024;
      let xUnits, zUnits;
      if (sy > 0) {
        // R[1] = sin(x - z), R[4] = cos(x - z)
        const diff = Math.atan2(R[1], R[4]) * toUnits;
        if (prev) {
          const err = wrapDelta4096(diff - (px - pz));
          xUnits = px + err * 0.5;
          zUnits = pz - err * 0.5;
        } else {
          xUnits = diff;
          zUnits = 0;
        }
      } else {
        // R[1] = -sin(x + z), R[4] = cos(x + z)
        const sum = Math.atan2(-R[1], R[4]) * toUnits;
        if (prev) {
          const err = wrapDelta4096(sum - (px + pz));
          xUnits = px + err * 0.5;
          zUnits = pz + err * 0.5;
        } else {
          xUnits = sum;
          zUnits = 0;
        }
      }
      const nx = nearAngle(xUnits, px);
      const ny = nearAngle(yUnits, py);
      const nz = nearAngle(zUnits, pz);
      return [nx, ny, nz];
    }

    const ry = Math.asin(sy) * toUnits;
    const rx = Math.atan2(R[7], R[8]) * toUnits;
    const rz = Math.atan2(R[3], R[0]) * toUnits;

    const c1 = [nearAngle(rx, px), nearAngle(ry, py), nearAngle(rz, pz)];
    if (!prev) return c1;
    const c2 = [nearAngle(rx + HALF_TURN, px), nearAngle(HALF_TURN - ry, py), nearAngle(rz + HALF_TURN, pz)];
    const cost = c => (
      Math.abs(signed16(c[0] - px)) +
      Math.abs(signed16(c[1] - py)) +
      Math.abs(signed16(c[2] - pz))
    );
    return cost(c2) < cost(c1) ? c2 : c1;
  }

  function anglesMatch(newTriple, origTriple) {
    if (
      angleDiff(newTriple[0], origTriple[0]) <= KEEP_ANGLE_TOL &&
      angleDiff(newTriple[1], origTriple[1]) <= KEEP_ANGLE_TOL &&
      angleDiff(newTriple[2], origTriple[2]) <= KEEP_ANGLE_TOL
    ) return true;
    const alt = [newTriple[0] + HALF_TURN, HALF_TURN - newTriple[1], newTriple[2] + HALF_TURN];
    if (
      angleDiff(alt[0], origTriple[0]) <= KEEP_ANGLE_TOL &&
      angleDiff(alt[1], origTriple[1]) <= KEEP_ANGLE_TOL &&
      angleDiff(alt[2], origTriple[2]) <= KEEP_ANGLE_TOL
    ) return true;
    const oyMod = ((origTriple[1] % ANGLE_UNITS) + ANGLE_UNITS) % ANGLE_UNITS;
    const nearGimbal = Math.abs(oyMod - 1024) <= 3 || Math.abs(oyMod - 3072) <= 3;
    if (nearGimbal) {
      const r1 = rotMatrix3(newTriple[0], newTriple[1], newTriple[2]);
      const r2 = rotMatrix3(origTriple[0], origTriple[1], origTriple[2]);
      return geodesicAngleUnits(r1, r2) <= KEEP_ANGLE_TOL + 0.5;
    }
    return false;
  }

  // ---------------------------------------------------------------- skeleton helpers
  function loadOrder(nodes) {
    const order = [];
    function visit(i) {
      while (i >= 0) {
        order.push(i);
        visit(nodes[i].b);
        i = nodes[i].c;
      }
    }
    for (let r = 0; r >= 0; r = nodes[r].d) visit(r);
    return order;
  }

  function slotNodes(cos) {
    const nodes = cos.nodes;
    const order = Array.isArray(cos.order) ? cos.order : loadOrder(nodes);
    const roots = [];
    for (let r = 0; r >= 0; r = nodes[r].d) roots.push(r);
    const first2 = new Set();
    function sub(i) {
      while (i >= 0) {
        first2.add(i);
        sub(nodes[i].c);
        i = nodes[i].b;
      }
    }
    for (let i = 0; i < Math.min(2, roots.length); i++) {
      first2.add(roots[i]);
      sub(nodes[roots[i]].c);
    }
    return order.filter(i => first2.has(i));
  }

  function buildTrackMaps(cos, slotMap) {
    const slots = slotNodes(cos);
    const trackToJoint = new Map();
    const jointToTrack = new Map();
    for (let s = 0; s < slotMap.length && s < slots.length; s++) {
      const tr = slotMap[s];
      if (tr !== UNMAPPED_TRACK && tr !== undefined && tr !== null) {
        trackToJoint.set(tr, slots[s]);
        jointToTrack.set(slots[s], tr);
      }
    }
    return {slots, rootJoint: slots.length > 0 ? slots[0] : 0, trackToJoint, jointToTrack};
  }

  function gltfJointMap(gltf) {
    const byModelNode = new Map();
    const byGltfNode = new Map();
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const m = JOINT_RE.exec((nodes[i] && nodes[i].name) || '');
      if (m) {
        const mn = Number(m[1]);
        if (!byModelNode.has(mn)) byModelNode.set(mn, i);
        byGltfNode.set(i, mn);
      }
    }
    return {byModelNode, byGltfNode};
  }

  function splitBank(bank) {
    const dv = dvOf(bank);
    const clips = [];
    let pos = 0;
    while (pos + 4 <= bank.length) {
      const size = dv.getUint32(pos, true);
      if (!size) break;
      const end = pos + 4 + size;
      if (end > bank.length) throw new Error(`Clip ${clips.length} runs past end of bank`);
      clips.push(bank.subarray(pos + 4, end));
      pos = end;
    }
    return {clips, tail: bank.subarray(pos)};
  }

  function joinBank(clips, tail) {
    let len = tail.length;
    for (let i = 0; i < clips.length; i++) len += 4 + clips[i].length;
    const out = new Uint8Array(len);
    const dv = dvOf(out);
    let pos = 0;
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      dv.setUint32(pos, c.length, true);
      out.set(c, pos + 4);
      pos += 4 + c.length;
    }
    out.set(tail, pos);
    return out;
  }

  function isEmptyClip(bytes) {
    const BM = getMotion();
    if (bytes.length < 8 || BM.isEmptyMotion(bytes)) return true;
    const dv = dvOf(bytes);
    return dv.getUint32(0, true) === 0 && dv.getUint16(4, true) === 0;
  }

  function clipTimes(frames, step) {
    const BM = getMotion();
    const count = BM.keyframes(frames, step);
    const times = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const frame = k === count - 1 ? frames - 1 : k * step;
      times[k] = frame / FPS;
    }
    return times;
  }

  // ---------------------------------------------------------------- bank size helpers
  function bankSize(bank) {
    return toU8(bank, 'bank').length;
  }

  function bankGrowth(oldBank, newBank) {
    return bankSize(newBank) - bankSize(oldBank);
  }

  // ---------------------------------------------------------------- encode clip
  function encodeStream(values, translation, label) {
    const first = values[0];
    if (!Number.isInteger(first) || first < -0x8000 || first > 0x7fff) {
      throw new Error(`${label}: initial value ${first} is outside signed 16-bit range`);
    }
    const bytes = [first & 0xff, (first >> 8) & 0xff];
    for (let i = 1; i < values.length; i++) {
      const delta = signed16(values[i] - values[i - 1]);
      if (translation) {
        if (delta >= -127 && delta <= 127) bytes.push(delta & 0xff);
        else bytes.push(0x80, (delta >> 8) & 0xff, delta & 0xff);
      } else if (delta >= -0x78 && delta <= 0x77) {
        bytes.push(delta + 0x78);
      } else if (delta >= -0x800 && delta <= 0x7ff) {
        bytes.push(0xf0 | ((delta >> 8) & 0x0f), delta & 0xff);
      } else {
        throw new Error(`${label}: rotation step ${delta} is outside -2048..2047`);
      }
    }
    const len = 2 + bytes.length;
    if (len > 0xffff) throw new Error(`${label}: encoded stream is too long (${len} bytes)`);
    return {len, bytes};
  }

  function buildClipBytes(origClip, {frames, step, bones, rootTracks, rotTracks, scaleEvents, clipLabel}) {
    const BM = getMotion();
    const dvOrig = dvOf(origClip);
    const origOffset = dvOrig.getUint32(0, true);
    const origFrames = dvOrig.getUint16(4, true);
    const origInfoRel = dvOrig.getUint32(origOffset, true);
    const origInfoStart = origOffset + origInfoRel;

    const headerEnd = 8 + bones.length;
    const offset = (headerEnd + 3) & ~3;

    const streams = [];
    let streamLen = 0;
    for (let axis = 0; axis < 3; axis++) {
      const st = encodeStream(rootTracks[axis], true, `${clipLabel} root axis ${axis}`);
      streams.push(st);
      streamLen += st.len;
    }
    for (let t = 0; t < bones.length; t++) {
      for (let axis = 0; axis < 3; axis++) {
        const st = encodeStream(rotTracks[t][axis], false, `${clipLabel} track ${bones[t]} axis ${axis}`);
        streams.push(st);
        streamLen += st.len;
      }
    }
    const streamPad = (4 - (streamLen % 4)) % 4;
    const paddedStreamLen = streamLen + streamPad;

    let infoBytes;
    let scaledEventCount = 0;
    if (scaleEvents && frames !== origFrames) {
      let parsed = null;
      try { parsed = BM.info(origClip); } catch { parsed = null; }
      if (parsed) {
        const evLen = parsed.events.length * 6 + 2;
        const rawLen = parsed.header.length + evLen;
        const pad = (4 - (rawLen % 4)) % 4;
        infoBytes = new Uint8Array(rawLen + pad);
        infoBytes.set(parsed.header, 0);
        const dvInfo = dvOf(infoBytes);
        let ep = parsed.header.length;
        for (let i = 0; i < parsed.events.length; i++) {
          const [type, frame, val] = parsed.events[i];
          const newFrame = origFrames > 1
            ? clamp(Math.round((frame * (frames - 1)) / (origFrames - 1)), 0, Math.max(0, frames - 1))
            : frame;
          dvInfo.setUint16(ep, type, true);
          dvInfo.setUint16(ep + 2, newFrame, true);
          dvInfo.setUint16(ep + 4, val, true);
          ep += 6;
        }
        dvInfo.setUint16(ep, 0, true);
        scaledEventCount = parsed.events.length;
      } else if (origInfoRel > 0 && origInfoStart <= origClip.length) {
        infoBytes = origClip.subarray(origInfoStart);
      } else {
        infoBytes = new Uint8Array(0);
      }
    } else if (origInfoRel > 0 && origInfoStart <= origClip.length) {
      infoBytes = origClip.subarray(origInfoStart);
    } else {
      infoBytes = new Uint8Array(0);
    }

    const totalRaw = offset + 4 + paddedStreamLen + infoBytes.length;
    const clipPad = (4 - (totalRaw % 4)) % 4;
    const out = new Uint8Array(totalRaw + clipPad);
    const dv = dvOf(out);
    dv.setUint32(0, offset, true);
    dv.setUint16(4, frames, true);
    dv.setUint8(6, step);
    dv.setUint8(7, bones.length);
    for (let i = 0; i < bones.length; i++) dv.setUint8(8 + i, bones[i]);
    dv.setUint32(offset, 4 + paddedStreamLen, true);

    let p = offset + 4;
    for (let i = 0; i < streams.length; i++) {
      const st = streams[i];
      dv.setUint16(p, st.len, true);
      out.set(st.bytes, p + 2);
      p += st.len;
    }
    p += streamPad;
    out.set(infoBytes, p);
    return {bytes: out, scaledEventCount};
  }

  // ---------------------------------------------------------------- addClips
  function addClips(glbBytes, opts) {
    const {cos, bank, slotMap, only} = opts || {};
    if (!cos || !cos.nodes) throw new Error('addClips requires cos from CostumeGeometry');
    const bankU8 = toU8(bank, 'bank');
    if (!Array.isArray(slotMap) && !ArrayBuffer.isView(slotMap)) {
      throw new Error('addClips requires slotMap');
    }
    const CG = getCostumeGeometry();
    const BM = getMotion();
    const SCALE = CG.SCALE;

    const {json, bin} = parseRawGlb(glbBytes);
    const {byModelNode} = gltfJointMap(json);
    const {rootJoint, trackToJoint} = buildTrackMaps(cos, slotMap);
    const rootGltfNode = byModelNode.get(rootJoint);

    const trackGltf = new Map();
    for (const [tr, mn] of trackToJoint.entries()) {
      const gn = byModelNode.get(mn);
      if (gn !== undefined) trackGltf.set(tr, gn);
    }

    const onlySet = only === undefined || only === null
      ? null
      : (only instanceof Set ? only : new Set(only));

    const {clips} = splitBank(bankU8);
    const binParts = [bin];
    let binLen = bin.length;
    const views = Array.isArray(json.bufferViews) ? json.bufferViews.slice() : [];
    const accs = Array.isArray(json.accessors) ? json.accessors.slice() : [];
    const anims = Array.isArray(json.animations) ? json.animations.slice() : [];

    function appendFloat32(arr, count, type, minmax) {
      const pad = (4 - (binLen % 4)) % 4;
      if (pad) { binParts.push(new Uint8Array(pad)); binLen += pad; }
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      const off = binLen;
      binParts.push(bytes);
      binLen += bytes.length;
      const bvIdx = views.length;
      views.push({buffer: 0, byteOffset: off, byteLength: bytes.length});
      const acc = {bufferView: bvIdx, componentType: 5126, count, type};
      if (minmax && count > 0) {
        const nc = arr.length / count;
        const mn = new Array(nc).fill(Infinity);
        const mx = new Array(nc).fill(-Infinity);
        for (let i = 0; i < count; i++) {
          for (let c = 0; c < nc; c++) {
            const v = arr[i * nc + c];
            if (v < mn[c]) mn[c] = v;
            if (v > mx[c]) mx[c] = v;
          }
        }
        acc.min = mn;
        acc.max = mx;
      }
      const accIdx = accs.length;
      accs.push(acc);
      return accIdx;
    }

    for (let ci = 0; ci < clips.length; ci++) {
      if (onlySet && !onlySet.has(ci)) continue;
      const clipBytes = clips[ci];
      if (isEmptyClip(clipBytes)) continue;
      const d = BM.decode(clipBytes);
      const times = clipTimes(d.frames, d.step);
      const count = times.length;
      const timeAcc = appendFloat32(times, count, 'SCALAR', true);
      const samplers = [];
      const channels = [];

      if (rootGltfNode !== undefined) {
        const tData = new Float32Array(count * 3);
        for (let k = 0; k < count; k++) {
          tData[k * 3] = (d.translation[0][k] * ROOT_UNIT_FACTOR) / SCALE;
          tData[k * 3 + 1] = (d.translation[1][k] * ROOT_UNIT_FACTOR) / SCALE;
          tData[k * 3 + 2] = (d.translation[2][k] * ROOT_UNIT_FACTOR) / SCALE;
        }
        const outAcc = appendFloat32(tData, count, 'VEC3', false);
        samplers.push({input: timeAcc, output: outAcc, interpolation: 'LINEAR'});
        channels.push({sampler: samplers.length - 1, target: {node: rootGltfNode, path: 'translation'}});
      }

      for (let ti = 0; ti < d.bones.length; ti++) {
        const tr = d.bones[ti];
        const gn = trackGltf.get(tr);
        if (gn === undefined) continue;
        const rData = new Float32Array(count * 4);
        let prev = null;
        for (let k = 0; k < count; k++) {
          const R = rotMatrix3(d.rotations[ti][0][k], d.rotations[ti][1][k], d.rotations[ti][2][k]);
          let q = mat3ToQuat(R);
          if (prev !== null && q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3] < 0) {
            q = [-q[0], -q[1], -q[2], -q[3]];
          }
          rData[k * 4] = q[0];
          rData[k * 4 + 1] = q[1];
          rData[k * 4 + 2] = q[2];
          rData[k * 4 + 3] = q[3];
          prev = q;
        }
        const outAcc = appendFloat32(rData, count, 'VEC4', false);
        samplers.push({input: timeAcc, output: outAcc, interpolation: 'LINEAR'});
        channels.push({sampler: samplers.length - 1, target: {node: gn, path: 'rotation'}});
      }

      anims.push({
        name: `clip_${String(ci).padStart(3, '0')}`,
        extras: {bag2: {clip: ci, frames: d.frames, step: d.step}},
        samplers,
        channels,
      });
    }

    const outJson = Object.assign({}, json, {
      bufferViews: views,
      accessors: accs,
      buffers: [{byteLength: binLen}],
    });
    if (anims.length > 0) outJson.animations = anims;
    return buildRawGlb(outJson, binParts, binLen);
  }

  // ---------------------------------------------------------------- sampler evaluation
  function findInterval(times, t) {
    let lo = 0;
    let hi = times.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  function sampleChannel(ch, t) {
    const times = ch.times;
    const vals = ch.values;
    const nc = ch.nc;
    const interp = ch.interp;
    const n = times.length;
    if (n === 0) return null;

    function valAt(idx) {
      const base = interp === 'CUBICSPLINE' ? (idx * 3 + 1) * nc : idx * nc;
      const out = new Array(nc);
      for (let c = 0; c < nc; c++) out[c] = vals[base + c];
      return out;
    }

    if (n === 1 || t <= times[0] + 1e-6) {
      const v = valAt(0);
      if (nc === 4) {
        const l = Math.hypot(v[0], v[1], v[2], v[3]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l, v[3] / l];
      }
      return v;
    }
    if (t >= times[n - 1] - 1e-6) {
      const v = valAt(n - 1);
      if (nc === 4) {
        const l = Math.hypot(v[0], v[1], v[2], v[3]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l, v[3] / l];
      }
      return v;
    }

    const i = findInterval(times, t);
    const t0 = times[i];
    const t1 = times[i + 1];
    if (Math.abs(t - t0) <= 1e-6) {
      const v = valAt(i);
      if (nc === 4) {
        const l = Math.hypot(v[0], v[1], v[2], v[3]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l, v[3] / l];
      }
      return v;
    }
    if (Math.abs(t - t1) <= 1e-6) {
      const v = valAt(i + 1);
      if (nc === 4) {
        const l = Math.hypot(v[0], v[1], v[2], v[3]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l, v[3] / l];
      }
      return v;
    }

    if (interp === 'STEP') {
      return valAt(i);
    }

    const dt = t1 - t0;
    const u = dt > 0 ? (t - t0) / dt : 0;

    if (interp === 'CUBICSPLINE') {
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const p0Base = (i * 3 + 1) * nc;
      const m0Base = (i * 3 + 2) * nc;
      const m1Base = ((i + 1) * 3) * nc;
      const p1Base = ((i + 1) * 3 + 1) * nc;
      const out = new Array(nc);
      for (let c = 0; c < nc; c++) {
        out[c] =
          h00 * vals[p0Base + c] +
          h10 * (dt * vals[m0Base + c]) +
          h01 * vals[p1Base + c] +
          h11 * (dt * vals[m1Base + c]);
      }
      if (nc === 4) {
        const l = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
        return [out[0] / l, out[1] / l, out[2] / l, out[3] / l];
      }
      return out;
    }

    // LINEAR
    const v0 = valAt(i);
    const v1 = valAt(i + 1);
    if (nc === 4) return slerp(v0, v1, u);
    const out = new Array(nc);
    for (let c = 0; c < nc; c++) out[c] = v0[c] + (v1[c] - v0[c]) * u;
    return out;
  }

  function collectFileTimes(nodeChannels) {
    const multi = new Set();
    const all = new Set();
    for (const chs of nodeChannels.values()) {
      if (chs.translation && chs.translation.times.length > 0) {
        all.add(chs.translation.times);
        if (chs.translation.times.length > 2) multi.add(chs.translation.times);
      }
      if (chs.rotation && chs.rotation.times.length > 0) {
        all.add(chs.rotation.times);
        if (chs.rotation.times.length > 2) multi.add(chs.rotation.times);
      }
    }
    const src = multi.size > 0 ? multi : all;
    const raw = [];
    for (const arr of src) {
      for (let i = 0; i < arr.length; i++) raw.push(arr[i]);
    }
    raw.sort((a, b) => a - b);
    const times = [];
    for (let i = 0; i < raw.length; i++) {
      const t = raw[i];
      if (times.length === 0 || t - times[times.length - 1] > 1e-5) times.push(t);
    }
    let fileGap = 0;
    for (let i = 1; i < times.length; i++) {
      const gap = times[i] - times[i - 1];
      if (gap > fileGap) fileGap = gap;
    }
    const dense = times.length >= 2 && fileGap <= 1 / 20 + 1e-4;
    return {times, fileGap, dense};
  }

  // ---------------------------------------------------------------- foot finding & planting FK
  function findFootJoints(cos, jointToTrack, rootJoint) {
    const animated = new Set(jointToTrack.keys());
    const parent = cos.parent;
    const n = cos.nodes.length;

    const CA = getCostumeAutofit();
    if (CA && typeof CA.targetSkeleton === 'function' && cos.faces && cos.meshes) {
      try {
        const skel = CA.targetSkeleton(cos);
        const found = [];
        for (const side of ['left', 'right']) {
          const stop = skel.bone[side + 'UpperLeg'];
          let cur = skel.bone[side + 'Foot'];
          while (cur !== undefined && cur >= 0) {
            if (animated.has(cur)) { found.push(cur); break; }
            if (cur === stop || cur === skel.bone.hips) break;
            cur = parent[cur];
          }
        }
        if (found.length > 0) return Array.from(new Set(found));
      } catch {
        // Fall through to lowest animated end joints.
      }
    }

    const hasAnimatedChild = new Set();
    for (const j of animated) {
      let p = parent[j];
      while (p >= 0) {
        if (animated.has(p)) { hasAnimatedChild.add(p); break; }
        p = parent[p];
      }
    }
    const ends = [];
    for (const j of animated) {
      if (j === rootJoint) continue;
      if (!hasAnimatedChild.has(j)) ends.push(j);
    }
    ends.sort((a, b) => (cos.world[a][7] - cos.world[b][7]) || (a - b));
    return ends.slice(0, 2);
  }

  function rigRestLocal(obj) {
    const n = obj.nodes.length;
    const parent = obj.parent;
    const world = obj.world;
    const invWorld = new Array(n);
    for (let i = 0; i < n; i++) invWorld[i] = invert4(world[i]);
    const localRot = new Array(n);
    const localTrans = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = parent[i];
      if (p >= 0) {
        const pw = invWorld[p];
        const w = world[i];
        const m = new Float64Array(16);
        for (let r = 0; r < 4; r++) {
          const r4 = r * 4;
          for (let c = 0; c < 4; c++) {
            m[r4 + c] =
              pw[r4] * w[c] +
              pw[r4 + 1] * w[4 + c] +
              pw[r4 + 2] * w[8 + c] +
              pw[r4 + 3] * w[12 + c];
          }
        }
        localRot[i] = mat3From4(m);
        localTrans[i] = [m[3], m[7], m[11]];
      } else {
        localRot[i] = mat3From4(world[i]);
        localTrans[i] = [world[i][3], world[i][7], world[i][11]];
      }
    }
    return {parent, localRot, localTrans};
  }

  function fkNodeHeights(localData, rootJoint, rootPos, animRotByJoint, targets) {
    const memoRot = new Map();
    const memoPos = new Map();
    function solve(i) {
      if (memoPos.has(i)) return;
      const p = localData.parent[i];
      const lr = animRotByJoint.has(i) ? animRotByJoint.get(i) : localData.localRot[i];
      if (i === rootJoint || p < 0) {
        memoRot.set(i, lr);
        memoPos.set(i, i === rootJoint ? rootPos : localData.localTrans[i]);
        return;
      }
      solve(p);
      const pr = memoRot.get(p);
      const pp = memoPos.get(p);
      const lt = localData.localTrans[i];
      memoRot.set(i, mul3(pr, lr));
      memoPos.set(i, [
        pp[0] + pr[0] * lt[0] + pr[1] * lt[1] + pr[2] * lt[2],
        pp[1] + pr[3] * lt[0] + pr[4] * lt[1] + pr[5] * lt[2],
        pp[2] + pr[6] * lt[0] + pr[7] * lt[1] + pr[8] * lt[2],
      ]);
    }
    let minY = Infinity;
    for (let ti = 0; ti < targets.length; ti++) {
      const f = targets[ti];
      solve(f);
      const y = memoPos.get(f)[1];
      if (y < minY) minY = y;
    }
    return minY;
  }

  function plantClip(origClip, decoded, clipIdx, clipLabel, oldLocal, newLocal, rootJoint, trackToJoint, footJoints) {
    const count = decoded.translation[0].length;
    const newRootY = decoded.translation[1].slice();
    let changed = false;

    for (let k = 0; k < count; k++) {
      const rotByJoint = new Map();
      for (let ti = 0; ti < decoded.bones.length; ti++) {
        const j = trackToJoint.get(decoded.bones[ti]);
        if (j === undefined) continue;
        rotByJoint.set(j, rotMatrix3(decoded.rotations[ti][0][k], decoded.rotations[ti][1][k], decoded.rotations[ti][2][k]));
      }
      const rootPos = [
        decoded.translation[0][k] * ROOT_UNIT_FACTOR,
        decoded.translation[1][k] * ROOT_UNIT_FACTOR,
        decoded.translation[2][k] * ROOT_UNIT_FACTOR,
      ];
      const oldMinY = fkNodeHeights(oldLocal, rootJoint, rootPos, rotByJoint, footJoints);
      const newMinY = fkNodeHeights(newLocal, rootJoint, rootPos, rotByJoint, footJoints);
      const dyGame = oldMinY - newMinY;
      const corrected = Math.round(decoded.translation[1][k] + dyGame / ROOT_UNIT_FACTOR);
      if (corrected < -0x8000 || corrected > 0x7fff) {
        throw new Error(`${clipLabel}: planted hip height ${corrected} is outside signed 16-bit range`);
      }
      if (corrected !== decoded.translation[1][k]) changed = true;
      newRootY[k] = corrected;
    }

    if (!changed) {
      return {bytes: origClip, changed: false};
    }
    const built = buildClipBytes(origClip, {
      frames: decoded.frames,
      step: decoded.step,
      bones: decoded.bones,
      rootTracks: [decoded.translation[0], newRootY, decoded.translation[2]],
      rotTracks: decoded.rotations,
      scaleEvents: false,
      clipLabel,
    });
    return {bytes: built.bytes, changed: true};
  }

  // ---------------------------------------------------------------- readClips
  function readClips(glbBytes, opts) {
    const {cos, rig, bank, slotMap, plant} = opts || {};
    if (!cos || !cos.nodes || !cos.world) throw new Error('readClips requires cos from CostumeGeometry');
    const bankU8 = toU8(bank, 'bank');
    if (!Array.isArray(slotMap) && !ArrayBuffer.isView(slotMap)) {
      throw new Error('readClips requires slotMap');
    }
    const GR = getGlbReader();
    const BM = getMotion();
    const CG = getCostumeGeometry();
    const SCALE = CG.SCALE;
    const doPlant = Boolean(rig) && plant !== false;

    const g = new GR.Glb(glbBytes);
    const gltf = g.js;
    const gltfNodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    const {byModelNode, byGltfNode} = gltfJointMap(gltf);
    const {rootJoint, trackToJoint, jointToTrack} = buildTrackMaps(cos, slotMap);

    // Build glTF parent array including non-joint parents (such as Blender's Armature object).
    const gltfParent = new Int32Array(gltfNodes.length).fill(-1);
    for (let i = 0; i < gltfNodes.length; i++) {
      const children = gltfNodes[i] && gltfNodes[i].children;
      if (!Array.isArray(children)) continue;
      for (let k = 0; k < children.length; k++) gltfParent[children[k]] = i;
    }

    // Rest world rotation from the skin's inverse bind matrices (never from node transforms).
    const restFileRot = new Map();
    const skins = Array.isArray(gltf.skins) ? gltf.skins : [];
    for (let si = 0; si < skins.length; si++) {
      const sk = g.skin(si);
      for (let k = 0; k < sk.joints.length; k++) {
        const gn = sk.joints[k];
        if (restFileRot.has(gn)) continue;
        const wRest = invert4(sk.inverseBindMatrices[k]);
        restFileRot.set(gn, mat3From4(wRest));
      }
    }

    const origRestRot = cos.world.map(w => mat3From4(w));
    const oldLocal = doPlant ? rigRestLocal(cos) : null;
    const newLocal = doPlant ? rigRestLocal(rig) : null;
    const footJoints = doPlant ? findFootJoints(cos, jointToTrack, rootJoint) : [];

    const {clips: origClips, tail: bankTail} = splitBank(bankU8);
    const notes = [];
    const errors = [];

    // Match glTF animations to clip indices.
    const matchedAnims = new Map();
    const duplicateClips = new Map();
    const gltfAnims = Array.isArray(gltf.animations) ? gltf.animations : [];
    for (let ai = 0; ai < gltfAnims.length; ai++) {
      const anim = gltfAnims[ai];
      const aname = (anim && anim.name) || `animation_${ai}`;
      const m = CLIP_NAME_RE.exec(aname);
      if (!m) {
        notes.push(`Ignored animation "${aname}" (no clip number in its name).`);
        continue;
      }
      const ci = Number(m[1]);
      if (ci < 0 || ci >= origClips.length || isEmptyClip(origClips[ci])) {
        notes.push(`Ignored animation "${aname}" (clip ${ci} is not a real clip in this bank).`);
        continue;
      }
      if (duplicateClips.has(ci)) {
        duplicateClips.get(ci).push(aname);
      } else if (matchedAnims.has(ci)) {
        const first = matchedAnims.get(ci).name;
        matchedAnims.delete(ci);
        duplicateClips.set(ci, [first, aname]);
      } else {
        matchedAnims.set(ci, {anim, name: aname});
      }
    }
    for (const [ci, names] of duplicateClips.entries()) {
      errors.push(`Clip ${String(ci).padStart(3, '0')}: two animations match it (${names.join(', ')}); kept original.`);
    }

    // Cache node rest matrices for non-animated nodes.
    const nodeRestMat4 = gltfNodes.map(nd => {
      if (nd && Array.isArray(nd.matrix) && nd.matrix.length === 16) {
        return mat4TransposeFromColMajor(nd.matrix, 0);
      }
      return trsToMat4(
        (nd && nd.translation) || [0, 0, 0],
        (nd && nd.rotation) || [0, 0, 0, 1],
        (nd && nd.scale) || [1, 1, 1]
      );
    });

    const outClips = origClips.slice();
    const report = [];

    for (let ci = 0; ci < origClips.length; ci++) {
      const origClip = origClips[ci];
      if (isEmptyClip(origClip)) continue;
      const defaultName = `clip_${String(ci).padStart(3, '0')}`;
      let decoded;
      try {
        decoded = BM.decode(origClip);
      } catch (err) {
        errors.push(`${defaultName}: could not read original clip (${err.message}); kept original.`);
        report.push({
          clip: ci,
          name: defaultName,
          status: 'missing',
          frames: 0,
          oldFrames: 0,
          bytes: origClip.length,
          oldBytes: origClip.length,
          notes: [],
        });
        continue;
      }

      const clipNotes = [];
      const match = matchedAnims.get(ci);

      if (!match) {
        let outBytes = origClip;
        let status = 'missing';
        if (doPlant && footJoints.length > 0 && !duplicateClips.has(ci)) {
          try {
            const p = plantClip(origClip, decoded, ci, defaultName, oldLocal, newLocal, rootJoint, trackToJoint, footJoints);
            outBytes = p.bytes;
            if (p.changed) {
              status = 'planted';
              clipNotes.push(`${defaultName}: shifted hip height to keep feet on the floor.`);
            }
          } catch (err) {
            errors.push(`${err.message}; kept original.`);
          }
        }
        outClips[ci] = outBytes;
        for (const nt of clipNotes) notes.push(nt);
        report.push({
          clip: ci,
          name: defaultName,
          status,
          frames: decoded.frames,
          oldFrames: decoded.frames,
          bytes: outBytes.length,
          oldBytes: origClip.length,
          notes: clipNotes,
        });
        continue;
      }

      const {anim, name: animName} = match;
      try {
        const samplers = Array.isArray(anim.samplers) ? anim.samplers : [];
        const channels = Array.isArray(anim.channels) ? anim.channels : [];
        const nodeChannels = new Map(); // gltfNode -> { translation, rotation, scale }
        const ignoredScale = [];
        const ignoredWeights = [];
        const ignoredJoints = [];
        const ignoredRootTrans = [];
        const accCache = new Map();
        const getAcc = idx => {
          if (!accCache.has(idx)) accCache.set(idx, g.acc(idx));
          return accCache.get(idx);
        };

        let maxTime = 0;
        const animatedJointSet = new Set(jointToTrack.keys());

        for (let k = 0; k < channels.length; k++) {
          const ch = channels[k];
          if (!ch || !ch.target) continue;
          const gn = ch.target.node;
          const path = ch.target.path;
          const nodeName = (gltfNodes[gn] && gltfNodes[gn].name) || `node_${gn}`;

          if (path === 'scale') {
            ignoredScale.push(nodeName);
            continue;
          }
          if (path === 'weights') {
            ignoredWeights.push(nodeName);
            continue;
          }
          if (path !== 'rotation' && path !== 'translation') continue;

          const sampler = samplers[ch.sampler];
          if (!sampler) throw new Error(`${animName}: missing sampler ${ch.sampler}`);
          const inAcc = getAcc(sampler.input);
          const outAcc = getAcc(sampler.output);
          if (inAcc.count === 0) continue;
          const endT = inAcc.data[inAcc.count - 1];
          if (endT > maxTime) maxTime = endT;

          const modelNode = byGltfNode.get(gn);
          if (modelNode !== undefined) {
            if (path === 'rotation' && !animatedJointSet.has(modelNode)) {
              ignoredJoints.push(nodeName);
            } else if (path === 'translation' && modelNode !== rootJoint) {
              ignoredRootTrans.push(nodeName);
            }
          }

          let entry = nodeChannels.get(gn);
          if (!entry) { entry = {}; nodeChannels.set(gn, entry); }
          entry[path] = {
            times: inAcc.data,
            values: outAcc.data,
            nc: outAcc.numComponents,
            interp: sampler.interpolation || 'LINEAR',
          };
        }

        if (ignoredScale.length) {
          clipNotes.push(`${animName}: ignored scale on ${Array.from(new Set(ignoredScale)).join(', ')}.`);
        }
        if (ignoredWeights.length) {
          clipNotes.push(`${animName}: ignored morph targets on ${Array.from(new Set(ignoredWeights)).join(', ')}.`);
        }
        if (ignoredJoints.length) {
          clipNotes.push(`${animName}: ignored unmapped bone track on ${Array.from(new Set(ignoredJoints)).join(', ')}.`);
        }
        if (ignoredRootTrans.length) {
          clipNotes.push(`${animName}: ignored position track on ${Array.from(new Set(ignoredRootTrans)).join(', ')}.`);
        }

        const oldFrames = decoded.frames;
        const step = decoded.step;
        const origEnd = (oldFrames - 1) / FPS;
        const {times: fileTimes, fileGap, dense} = collectFileTimes(nodeChannels);
        const sameLength =
          Math.abs(maxTime * FPS - (oldFrames - 1)) <= LENGTH_TOL_FRAMES ||
          (dense && maxTime <= origEnd && origEnd - maxTime <= fileGap + 0.01 / FPS);
        const newFrames = sameLength ? oldFrames : Math.max(1, Math.round(maxTime * FPS) + 1);
        if (newFrames > 0xffff) {
          throw new Error(`${animName}: clip length ${newFrames} frames exceeds game limit of 65535`);
        }
        const keyCount = BM.keyframes(newFrames, step);
        const sampleTimes = new Float64Array(keyCount);
        for (let k = 0; k < keyCount; k++) {
          sampleTimes[k] = (k === keyCount - 1 ? newFrames - 1 : k * step) / FPS;
        }

        const rootTracks = [new Array(keyCount), new Array(keyCount), new Array(keyCount)];
        const rotTracks = decoded.bones.map(() => [new Array(keyCount), new Array(keyCount), new Array(keyCount)]);
        const prevAngles = decoded.bones.map(() => null);
        const rootGltfNode = byModelNode.get(rootJoint);

        function samplePose(t, prevAngles, k) {
          const wClipCache = new Map();

          function worldClip(gn) {
            if (wClipCache.has(gn)) return wClipCache.get(gn);
            const chs = nodeChannels.get(gn);
            let local;
            if (chs) {
              const nd = gltfNodes[gn] || {};
              const tr = chs.translation ? sampleChannel(chs.translation, t) : (nd.translation || [0, 0, 0]);
              const ro = chs.rotation ? sampleChannel(chs.rotation, t) : (nd.rotation || [0, 0, 0, 1]);
              const sc = nd.scale || [1, 1, 1];
              local = trsToMat4(tr, ro, sc);
            } else {
              local = nodeRestMat4[gn];
            }
            const p = gltfParent[gn];
            let m;
            if (p >= 0) {
              const pw = worldClip(p);
              m = new Float64Array(16);
              for (let r = 0; r < 4; r++) {
                const r4 = r * 4;
                for (let c = 0; c < 4; c++) {
                  m[r4 + c] =
                    pw[r4] * local[c] +
                    pw[r4 + 1] * local[4 + c] +
                    pw[r4 + 2] * local[8 + c] +
                    pw[r4 + 3] * local[12 + c];
                }
              }
            } else {
              m = local;
            }
            wClipCache.set(gn, m);
            return m;
          }

          function newWorldRot(mn) {
            const gn = byModelNode.get(mn);
            if (gn === undefined || !restFileRot.has(gn)) return origRestRot[mn];
            const wc = mat3From4(worldClip(gn));
            const wf = restFileRot.get(gn);
            const D = mul3BT(wc, wf); // Wclip * Wrest(file)^-1
            return mul3(D, origRestRot[mn]);
          }

          let root = null;
          if (rootGltfNode !== undefined) {
            const rw = worldClip(rootGltfNode);
            root = [0, 0, 0];
            for (let axis = 0; axis < 3; axis++) {
              const pos = rw[axis * 4 + 3];
              const v = Math.round((pos * SCALE) / ROOT_UNIT_FACTOR);
              if (v < -0x8000 || v > 0x7fff) {
                throw new Error(`${animName}: root position ${v} on axis ${axis} is outside signed 16-bit range`);
              }
              root[axis] = v;
            }
          } else if (k !== null && k !== undefined) {
            root = [0, 0, 0];
            for (let axis = 0; axis < 3; axis++) {
              root[axis] = decoded.translation[axis][Math.min(k, decoded.translation[axis].length - 1)];
            }
          }

          const rots = new Array(decoded.bones.length);
          const angles = prevAngles ? new Array(decoded.bones.length) : null;
          for (let ti = 0; ti < decoded.bones.length; ti++) {
            const tr = decoded.bones[ti];
            const mn = trackToJoint.get(tr);
            if (mn === undefined || byModelNode.get(mn) === undefined) {
              rots[ti] = null;
              if (angles) {
                const src = decoded.rotations[ti];
                const ki = Math.min(k, src[0].length - 1);
                const ang = [src[0][ki], src[1][ki], src[2][ki]];
                angles[ti] = ang;
                prevAngles[ti] = ang;
              }
              continue;
            }
            const nw = newWorldRot(mn);
            const p = cos.parent[mn];
            const localR = p >= 0 ? mul3T(newWorldRot(p), nw) : nw;
            rots[ti] = localR;
            if (angles) {
              const ang = mat3ToGameAngles(localR, prevAngles[ti]);
              angles[ti] = ang;
              prevAngles[ti] = ang;
            }
          }

          return {root, rots, angles};
        }

        for (let k = 0; k < keyCount; k++) {
          const pose = samplePose(sampleTimes[k], prevAngles, k);
          for (let axis = 0; axis < 3; axis++) rootTracks[axis][k] = pose.root[axis];
          for (let ti = 0; ti < decoded.bones.length; ti++) {
            const ang = pose.angles[ti];
            rotTracks[ti][0][k] = ang[0];
            rotTracks[ti][1][k] = ang[1];
            rotTracks[ti][2][k] = ang[2];
          }
        }

        // Compare against original clip to decide if unedited ('kept' or 'planted').
        let unedited = sameLength;
        if (unedited) {
          for (let k = 0; k < keyCount && unedited; k++) {
            for (let axis = 0; axis < 3; axis++) {
              if (Math.abs(rootTracks[axis][k] - decoded.translation[axis][k]) > KEEP_ROOT_TOL) {
                unedited = false;
                break;
              }
            }
            for (let ti = 0; ti < decoded.bones.length && unedited; ti++) {
              const nA = [rotTracks[ti][0][k], rotTracks[ti][1][k], rotTracks[ti][2][k]];
              const oA = [decoded.rotations[ti][0][k], decoded.rotations[ti][1][k], decoded.rotations[ti][2][k]];
              if (!anglesMatch(nA, oA)) unedited = false;
            }
          }
        }

        if (!unedited && sameLength && dense && fileTimes[0] >= -1e-4 && fileTimes[0] <= fileGap) {
          const origKeyCount = decoded.translation[0].length;
          const origTimes = new Float64Array(origKeyCount);
          for (let k = 0; k < origKeyCount; k++) {
            origTimes[k] = Math.min(k * step, oldFrames - 1) / FPS;
          }
          const origQuats = decoded.bones.map((tr, ti) => {
            const mn = trackToJoint.get(tr);
            if (mn === undefined || byModelNode.get(mn) === undefined) return null;
            const qs = new Array(origKeyCount);
            for (let k = 0; k < origKeyCount; k++) {
              qs[k] = mat3ToQuat(rotMatrix3(
                decoded.rotations[ti][0][k],
                decoded.rotations[ti][1][k],
                decoded.rotations[ti][2][k]
              ));
            }
            return qs;
          });

          let matchDense = true;
          let checked = 0;
          for (let fi = 0; fi < fileTimes.length && matchDense; fi++) {
            const t = fileTimes[fi];
            if (t > origEnd + 1e-4) break;
            checked++;
            let i0 = 0, i1 = 0, u = 0;
            if (origKeyCount > 1) {
              if (t <= origTimes[0]) {
                i0 = 0; i1 = 0; u = 0;
              } else if (t >= origTimes[origKeyCount - 1]) {
                i0 = origKeyCount - 1; i1 = origKeyCount - 1; u = 0;
              } else {
                i0 = findInterval(origTimes, t);
                i1 = i0 + 1;
                const dt = origTimes[i1] - origTimes[i0];
                u = dt > 0 ? (t - origTimes[i0]) / dt : 0;
              }
            }
            const pose = samplePose(t, null, null);
            if (pose.root) {
              for (let axis = 0; axis < 3; axis++) {
                const origR = decoded.translation[axis][i0] * (1 - u) + decoded.translation[axis][i1] * u;
                if (Math.abs(pose.root[axis] - origR) > KEEP_ROOT_TOL) {
                  matchDense = false;
                  break;
                }
              }
            }
            for (let ti = 0; ti < decoded.bones.length && matchDense; ti++) {
              if (!pose.rots[ti]) continue;
              const qs = origQuats[ti];
              const q = i0 === i1 ? qs[i0] : nlerp(qs[i0], qs[i1], u);
              const origM = quatToMat3(q);
              if (geodesicAngleUnits(pose.rots[ti], origM) > KEEP_ANGLE_TOL + 0.5) {
                matchDense = false;
              }
            }
          }
          if (matchDense && checked > 0) unedited = true;
        }

        let outBytes;
        let status;
        if (unedited) {
          if (doPlant && footJoints.length > 0) {
            const p = plantClip(origClip, decoded, ci, animName, oldLocal, newLocal, rootJoint, trackToJoint, footJoints);
            outBytes = p.bytes;
            if (p.changed) {
              status = 'planted';
              clipNotes.push(`${animName}: shifted hip height to keep feet on the floor.`);
            } else {
              status = 'kept';
            }
          } else {
            outBytes = origClip;
            status = 'kept';
          }
        } else {
          const built = buildClipBytes(origClip, {
            frames: newFrames,
            step,
            bones: decoded.bones,
            rootTracks,
            rotTracks,
            scaleEvents: !sameLength,
            clipLabel: animName,
          });
          outBytes = built.bytes;
          status = 'changed';
          if (!sameLength) {
            clipNotes.push(
              `${animName}: length changed from ${oldFrames} to ${newFrames} frames` +
              (built.scaledEventCount
                ? `; scaled ${built.scaledEventCount} event frames (the game stretches clips to their beats).`
                : ' (the game stretches clips to their beats).')
            );
          }
        }

        outClips[ci] = outBytes;
        for (const nt of clipNotes) notes.push(nt);
        report.push({
          clip: ci,
          name: animName,
          status,
          frames: unedited ? oldFrames : newFrames,
          oldFrames,
          bytes: outBytes.length,
          oldBytes: origClip.length,
          notes: clipNotes,
        });
      } catch (err) {
        errors.push(`${animName}: ${err.message}; kept original.`);
        outClips[ci] = origClip;
        report.push({
          clip: ci,
          name: animName,
          status: 'kept',
          frames: decoded.frames,
          oldFrames: decoded.frames,
          bytes: origClip.length,
          oldBytes: origClip.length,
          notes: clipNotes,
        });
      }
    }

    return {
      bank: joinBank(outClips, bankTail),
      clips: report,
      notes,
      errors,
    };
  }

  return {
    addClips,
    readClips,
    bankSize,
    bankGrowth,
  };
});
