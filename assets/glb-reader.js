/* Browser-safe glTF Binary (.glb) reader ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py (class Glb). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GlbReader = api;
})(globalThis, function () {
  'use strict';

  const GLB_MAGIC = 0x46546c67; // 'glTF'
  const GLB_VERSION = 2;
  const CHUNK_JSON = 0x4e4f534a; // 'JSON'
  const CHUNK_BIN = 0x004e4942; // 'BIN\0'

  const COMPONENT_INFO = {
    5120: {name: 'BYTE', bytes: 1, normDiv: 127.0, signed: true},
    5121: {name: 'UNSIGNED_BYTE', bytes: 1, normDiv: 255.0, signed: false},
    5122: {name: 'SHORT', bytes: 2, normDiv: 32767.0, signed: true},
    5123: {name: 'UNSIGNED_SHORT', bytes: 2, normDiv: 65535.0, signed: false},
    5125: {name: 'UNSIGNED_INT', bytes: 4, normDiv: null, signed: false},
    5126: {name: 'FLOAT', bytes: 4, normDiv: null, signed: false},
  };

  const TYPE_COUNTS = {
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT2: 4,
    MAT3: 9,
    MAT4: 16,
  };

  const MATRIX_DIMS = {MAT2: 2, MAT3: 3, MAT4: 4};

  function toUint8Array(input) {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error('Expected an ArrayBuffer or Uint8Array');
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function isNonNegInt(n) {
    return typeof n === 'number' && Number.isInteger(n) && n >= 0;
  }

  function readComponent(dv, offset, componentType) {
    switch (componentType) {
      case 5120: return dv.getInt8(offset);
      case 5121: return dv.getUint8(offset);
      case 5122: return dv.getInt16(offset, true);
      case 5123: return dv.getUint16(offset, true);
      case 5125: return dv.getUint32(offset, true);
      case 5126: return dv.getFloat32(offset, true);
      default: throw new Error(`Unsupported accessor componentType ${componentType}`);
    }
  }

  function normalizeValue(val, comp) {
    if (comp.normDiv === null) {
      throw new Error(`Normalized accessor is not valid for componentType ${comp.name}`);
    }
    const scaled = val / comp.normDiv;
    return comp.signed && scaled < -1.0 ? -1.0 : scaled;
  }

  function elementLayout(type, compBytes) {
    const dim = MATRIX_DIMS[type];
    if (dim && compBytes < 4) {
      const colStride = Math.ceil((dim * compBytes) / 4) * 4;
      const tightStride = colStride * dim;
      const elemSpan = (dim - 1) * colStride + dim * compBytes;
      return {dim, colStride, tightStride, elemSpan};
    }
    const nc = TYPE_COUNTS[type];
    const size = compBytes * nc;
    return {dim: 0, colStride: 0, tightStride: size, elemSpan: size};
  }

  function readElement(dv, baseOffset, componentType, comp, nc, layout, normalized, out, outOffset) {
    if (layout.dim) {
      const d = layout.dim;
      let k = 0;
      for (let col = 0; col < d; col++) {
        const colBase = baseOffset + col * layout.colStride;
        for (let row = 0; row < d; row++, k++) {
          const raw = readComponent(dv, colBase + row * comp.bytes, componentType);
          out[outOffset + k] = normalized ? normalizeValue(raw, comp) : raw;
        }
      }
      return;
    }
    for (let c = 0; c < nc; c++) {
      const raw = readComponent(dv, baseOffset + c * comp.bytes, componentType);
      out[outOffset + c] = normalized ? normalizeValue(raw, comp) : raw;
    }
  }

  function identity4() {
    const m = new Float64Array(16);
    m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
    return m;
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

  function mul4(a, b) {
    const out = new Float64Array(16);
    for (let r = 0; r < 4; r++) {
      const r4 = r * 4;
      const a0 = a[r4], a1 = a[r4 + 1], a2 = a[r4 + 2], a3 = a[r4 + 3];
      for (let c = 0; c < 4; c++) {
        let s = fma(a0, b[c], 0);
        s = fma(a1, b[4 + c], s);
        s = fma(a2, b[8 + c], s);
        out[r4 + c] = fma(a3, b[12 + c], s);
      }
    }
    return out;
  }

  function transpose4(colMajor, offset) {
    const out = new Float64Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        out[r * 4 + c] = colMajor[offset + c * 4 + r];
      }
    }
    return out;
  }

  function localMatrix(node) {
    if (node && node.matrix !== undefined) {
      if (!Array.isArray(node.matrix) || node.matrix.length !== 16) {
        throw new Error('Invalid node matrix (expected 16 numbers)');
      }
      return transpose4(node.matrix, 0);
    }
    const t = (node && node.translation) || [0, 0, 0];
    const r = (node && node.rotation) || [0, 0, 0, 1];
    const s = (node && node.scale) || [1, 1, 1];
    if (t.length !== 3 || r.length !== 4 || s.length !== 3) {
      throw new Error('Invalid node TRS transform');
    }
    const [tx, ty, tz] = t;
    const [x, y, z, w] = r;
    const [sx, sy, sz] = s;

    const m = identity4();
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
    return m;
  }

  class Glb {
    constructor(input) {
      const bytes = toUint8Array(input);
      if (bytes.byteLength < 12) {
        throw new Error(`Truncated GLB header: expected at least 12 bytes, got ${bytes.byteLength}`);
      }
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const magic = dv.getUint32(0, true);
      if (magic !== GLB_MAGIC) {
        throw new Error('Not a .glb file (invalid magic; export as glTF Binary)');
      }
      const version = dv.getUint32(4, true);
      if (version !== GLB_VERSION) {
        throw new Error(`Unsupported GLB version ${version} (expected ${GLB_VERSION})`);
      }
      const totalLength = dv.getUint32(8, true);
      if (totalLength < 12) {
        throw new Error(`Invalid GLB length ${totalLength} (must be at least 12)`);
      }
      if (totalLength > bytes.byteLength) {
        throw new Error(`Truncated GLB file: header declares ${totalLength} bytes, buffer has ${bytes.byteLength}`);
      }

      let json = null;
      let bin = new Uint8Array(0);
      let pos = 12;
      while (pos < totalLength) {
        if (pos + 8 > totalLength) {
          throw new Error(`Truncated GLB chunk header at byte offset ${pos}`);
        }
        const chunkLen = dv.getUint32(pos, true);
        const chunkType = dv.getUint32(pos + 4, true);
        const dataStart = pos + 8;
        if (chunkLen > totalLength - dataStart) {
          throw new Error(`GLB chunk at offset ${pos} extends past end of file`);
        }
        const chunkData = bytes.subarray(dataStart, dataStart + chunkLen);
        if (chunkType === CHUNK_JSON) {
          let text;
          try {
            text = decodeUtf8(chunkData);
          } catch (err) {
            throw new Error(`Invalid UTF-8 in GLB JSON chunk: ${err.message}`);
          }
          try {
            json = JSON.parse(text);
          } catch (err) {
            throw new Error(`Invalid JSON in GLB JSON chunk: ${err.message}`);
          }
          if (!json || typeof json !== 'object' || Array.isArray(json)) {
            throw new Error('GLB JSON chunk must be a JSON object');
          }
        } else if (chunkType === CHUNK_BIN) {
          bin = chunkData;
        }
        pos = dataStart + chunkLen;
      }

      if (!json) {
        throw new Error('GLB is missing required JSON chunk');
      }

      this.js = json;
      this.json = json;
      this.bin = bin;
      this._binView = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    }

    _bufferViewBounds(bvIndex, label) {
      const views = this.js.bufferViews;
      if (!Array.isArray(views) || !isNonNegInt(bvIndex) || bvIndex >= views.length) {
        throw new Error(`${label}: bufferView index ${bvIndex} out of bounds`);
      }
      const v = views[bvIndex];
      if (!v || typeof v !== 'object') {
        throw new Error(`${label}: invalid bufferView ${bvIndex}`);
      }
      if (v.buffer !== undefined && v.buffer !== 0) {
        throw new Error(`${label}: unsupported external buffer index ${v.buffer}`);
      }
      const byteOffset = v.byteOffset === undefined ? 0 : v.byteOffset;
      const byteLength = v.byteLength;
      if (!isNonNegInt(byteOffset) || !isNonNegInt(byteLength)) {
        throw new Error(`${label}: invalid bufferView offset or length`);
      }
      if (byteOffset > this.bin.byteLength || byteLength > this.bin.byteLength - byteOffset) {
        throw new Error(`${label}: bufferView ${bvIndex} extends past BIN chunk bounds`);
      }
      return {view: v, byteOffset, byteLength};
    }

    acc(index) {
      const accessors = this.js.accessors;
      if (!Array.isArray(accessors) || !isNonNegInt(index) || index >= accessors.length) {
        throw new Error(`Accessor index ${index} out of bounds`);
      }
      const a = accessors[index];
      if (!a || typeof a !== 'object') {
        throw new Error(`Invalid accessor at index ${index}`);
      }
      const comp = COMPONENT_INFO[a.componentType];
      if (!comp) {
        throw new Error(`Accessor ${index}: unsupported componentType ${a.componentType}`);
      }
      const nc = TYPE_COUNTS[a.type];
      if (!nc) {
        throw new Error(`Accessor ${index}: unsupported type ${a.type}`);
      }
      const count = a.count;
      if (!isNonNegInt(count)) {
        throw new Error(`Accessor ${index}: invalid count ${count}`);
      }
      const normalized = Boolean(a.normalized);
      if (normalized && comp.normDiv === null) {
        throw new Error(`Accessor ${index}: normalized is not allowed for componentType ${comp.name}`);
      }

      const layout = elementLayout(a.type, comp.bytes);
      const out = new Float64Array(count * nc);

      if (a.bufferView !== undefined) {
        const {view: v, byteOffset: vOff, byteLength: vLen} = this._bufferViewBounds(a.bufferView, `Accessor ${index}`);
        const aOff = a.byteOffset === undefined ? 0 : a.byteOffset;
        if (!isNonNegInt(aOff)) {
          throw new Error(`Accessor ${index}: invalid byteOffset ${aOff}`);
        }
        const stride = v.byteStride === undefined ? layout.tightStride : v.byteStride;
        if (!isNonNegInt(stride) || stride < layout.elemSpan) {
          throw new Error(`Accessor ${index}: invalid byteStride ${v.byteStride}`);
        }
        if (count > 0) {
          const endInView = aOff + (count - 1) * stride + layout.elemSpan;
          if (endInView > vLen) {
            throw new Error(`Accessor ${index}: data extends past bufferView bounds`);
          }
          const base = vOff + aOff;
          for (let k = 0; k < count; k++) {
            readElement(this._binView, base + k * stride, a.componentType, comp, nc, layout, normalized, out, k * nc);
          }
        }
      }

      if (a.sparse !== undefined) {
        this._applySparse(index, a, comp, nc, layout, normalized, out);
      }

      return {
        data: out,
        count,
        numComponents: nc,
        type: a.type,
        componentType: a.componentType,
        normalized,
      };
    }

    _applySparse(accIndex, a, comp, nc, layout, normalized, out) {
      const sp = a.sparse;
      if (!sp || typeof sp !== 'object' || !sp.indices || !sp.values) {
        throw new Error(`Accessor ${accIndex}: malformed sparse object`);
      }
      const spCount = sp.count;
      if (!isNonNegInt(spCount) || spCount > a.count) {
        throw new Error(`Accessor ${accIndex}: invalid sparse count ${spCount}`);
      }
      const idxCompType = sp.indices.componentType;
      if (idxCompType !== 5121 && idxCompType !== 5123 && idxCompType !== 5125) {
        throw new Error(`Accessor ${accIndex}: unsupported sparse index componentType ${idxCompType}`);
      }
      const idxComp = COMPONENT_INFO[idxCompType];
      const {byteOffset: idxVOff, byteLength: idxVLen} = this._bufferViewBounds(
        sp.indices.bufferView, `Accessor ${accIndex} sparse indices`
      );
      const idxAOff = sp.indices.byteOffset === undefined ? 0 : sp.indices.byteOffset;
      if (!isNonNegInt(idxAOff) || idxAOff + spCount * idxComp.bytes > idxVLen) {
        throw new Error(`Accessor ${accIndex}: sparse indices extend past bufferView bounds`);
      }

      const {byteOffset: valVOff, byteLength: valVLen} = this._bufferViewBounds(
        sp.values.bufferView, `Accessor ${accIndex} sparse values`
      );
      const valAOff = sp.values.byteOffset === undefined ? 0 : sp.values.byteOffset;
      const valStride = layout.tightStride;
      const valEnd = spCount > 0 ? valAOff + (spCount - 1) * valStride + layout.elemSpan : valAOff;
      if (!isNonNegInt(valAOff) || valEnd > valVLen) {
        throw new Error(`Accessor ${accIndex}: sparse values extend past bufferView bounds`);
      }

      const idxBase = idxVOff + idxAOff;
      const valBase = valVOff + valAOff;
      for (let k = 0; k < spCount; k++) {
        const targetIdx = readComponent(this._binView, idxBase + k * idxComp.bytes, idxCompType);
        if (targetIdx < 0 || targetIdx >= a.count) {
          throw new Error(`Accessor ${accIndex}: sparse index ${targetIdx} out of bounds (count ${a.count})`);
        }
        readElement(
          this._binView, valBase + k * valStride, a.componentType, comp, nc, layout, normalized, out, targetIdx * nc
        );
      }
    }

    accessor(index) {
      return this.acc(index);
    }

    image(index) {
      const images = this.js.images;
      if (!Array.isArray(images) || !isNonNegInt(index) || index >= images.length) {
        throw new Error(`Image index ${index} out of bounds`);
      }
      const im = images[index];
      if (!im || typeof im !== 'object') {
        throw new Error(`Invalid image at index ${index}`);
      }
      if (im.bufferView === undefined) {
        throw new Error(`Image ${im.name ?? index} is not embedded: export as glTF Binary (.glb)`);
      }
      const {byteOffset, byteLength} = this._bufferViewBounds(im.bufferView, `Image ${index}`);
      return {
        index,
        name: im.name ?? null,
        mimeType: im.mimeType ?? null,
        bufferView: im.bufferView,
        bytes: this.bin.subarray(byteOffset, byteOffset + byteLength),
      };
    }

    images() {
      const list = this.js.images;
      if (!Array.isArray(list)) return [];
      return list.map((_, i) => this.image(i));
    }

    world() {
      const nodes = this.js.nodes;
      if (!Array.isArray(nodes)) return [];
      const parent = new Int32Array(nodes.length).fill(-1);
      for (let i = 0; i < nodes.length; i++) {
        const children = nodes[i] && nodes[i].children;
        if (!children) continue;
        if (!Array.isArray(children)) {
          throw new Error(`Node ${i}: children must be an array`);
        }
        for (const c of children) {
          if (!isNonNegInt(c) || c >= nodes.length) {
            throw new Error(`Node ${i}: child index ${c} out of bounds`);
          }
          if (parent[c] !== -1) {
            throw new Error(`Node ${c} has multiple parents`);
          }
          parent[c] = i;
        }
      }

      const cache = new Array(nodes.length);
      const visiting = new Uint8Array(nodes.length);
      const compute = i => {
        if (cache[i]) return cache[i];
        if (visiting[i]) throw new Error(`Cyclic node hierarchy involving node ${i}`);
        visiting[i] = 1;
        const local = localMatrix(nodes[i]);
        const mat = parent[i] >= 0 ? mul4(compute(parent[i]), local) : local;
        visiting[i] = 0;
        cache[i] = mat;
        return mat;
      };
      for (let i = 0; i < nodes.length; i++) compute(i);
      return cache;
    }

    nodeWorldMatrices() {
      return this.world();
    }

    skin(index) {
      const skins = this.js.skins;
      if (!Array.isArray(skins) || !isNonNegInt(index) || index >= skins.length) {
        throw new Error(`Skin index ${index} out of bounds`);
      }
      const s = skins[index];
      if (!s || !Array.isArray(s.joints)) {
        throw new Error(`Skin ${index}: missing joints array`);
      }
      const nodeCount = Array.isArray(this.js.nodes) ? this.js.nodes.length : 0;
      for (const j of s.joints) {
        if (!isNonNegInt(j) || j >= nodeCount) {
          throw new Error(`Skin ${index}: joint node index ${j} out of bounds`);
        }
      }
      if (s.skeleton !== undefined && (!isNonNegInt(s.skeleton) || s.skeleton >= nodeCount)) {
        throw new Error(`Skin ${index}: skeleton node index ${s.skeleton} out of bounds`);
      }

      let inverseBindMatrices;
      if (s.inverseBindMatrices !== undefined) {
        const acc = this.acc(s.inverseBindMatrices);
        if (acc.type !== 'MAT4') {
          throw new Error(`Skin ${index}: inverseBindMatrices must be MAT4, got ${acc.type}`);
        }
        if (acc.count < s.joints.length) {
          throw new Error(`Skin ${index}: inverseBindMatrices count ${acc.count} < joints length ${s.joints.length}`);
        }
        inverseBindMatrices = new Array(s.joints.length);
        for (let k = 0; k < s.joints.length; k++) {
          inverseBindMatrices[k] = transpose4(acc.data, k * 16);
        }
      } else {
        inverseBindMatrices = s.joints.map(() => identity4());
      }

      const worldMats = this.world();
      const jointMatrices = s.joints.map((j, k) => mul4(worldMats[j], inverseBindMatrices[k]));

      return {
        index,
        name: s.name ?? null,
        skeleton: s.skeleton ?? null,
        joints: s.joints.slice(),
        inverseBindMatrices,
        jointMatrices,
      };
    }

    skins() {
      const list = this.js.skins;
      if (!Array.isArray(list)) return [];
      return list.map((_, i) => this.skin(i));
    }
  }

  function parse(input) {
    return new Glb(input);
  }

  return {
    Glb,
    parse,
    COMPONENT_INFO,
    TYPE_COUNTS,
    identity4,
    mul4,
  };
});
