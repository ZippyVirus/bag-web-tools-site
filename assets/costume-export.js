/* Browser-safe BAG2 costume exporter ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeExport = api;
})(globalThis, function (root) {
  'use strict';

  const GLB_MAGIC = 0x46546c67; // 'glTF'
  const GLB_VERSION = 2;
  const CHUNK_JSON = 0x4e4f534a; // 'JSON'
  const CHUNK_BIN = 0x004e4942; // 'BIN\0'
  const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const UNDERLAY_INSET = 4;
  const UNDERLAY_MATERIAL = 'under';

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-export.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);
  const getModelEncode = () => dep('ModelEncode', './model-encode.js', false);
  const getCostumeGeometry = () => dep('CostumeGeometry', './costume-geometry.js', false);
  const getCostumeTextures = () => dep('CostumeTextures', './costume-textures.js', false);
  const getCostumeTables = () => dep('CostumeTables', './costume-tables.js', true);
  const getCostumeClips = () => dep('CostumeClips', './costume-clips.js', false);

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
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

  function isDfs(bytes) {
    return bytes.length >= 8 && bytes[0] === 0x44 && bytes[1] === 0x46 && bytes[2] === 0x53 && bytes[3] === 0x5f;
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

  // ---------------------------------------------------------------- PNG encoder (stored DEFLATE, sync)
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes, start, end, init) {
    let c = (init === undefined ? 0xffffffff : init) >>> 0;
    for (let i = start; i < end; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function adler32(bytes) {
    let s1 = 1;
    let s2 = 0;
    const len = bytes.length;
    let i = 0;
    while (i < len) {
      const end = Math.min(i + 5552, len);
      for (; i < end; i++) {
        s1 += bytes[i];
        s2 += s1;
      }
      s1 %= 65521;
      s2 %= 65521;
    }
    return (((s2 << 16) | s1) >>> 0);
  }

  function pngChunk(typeStr, data) {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    out[4] = typeStr.charCodeAt(0);
    out[5] = typeStr.charCodeAt(1);
    out[6] = typeStr.charCodeAt(2);
    out[7] = typeStr.charCodeAt(3);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length), false);
    return out;
  }

  function encodePngRgba(rgba, width, height) {
    const rowBytes = width * 4;
    const raw = new Uint8Array(height * (1 + rowBytes));
    for (let y = 0; y < height; y++) {
      const dst = y * (1 + rowBytes);
      raw[dst] = 0; // filter type 0 (None)
      raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dst + 1);
    }

    const maxBlock = 65535;
    const numBlocks = Math.max(1, Math.ceil(raw.length / maxBlock));
    const zlibStream = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
    zlibStream[0] = 0x78; // CMF: deflate, 32K window
    zlibStream[1] = 0x01; // FLG: no dict, check bits so (0x78*256 + 0x01) % 31 === 0
    let p = 2;
    let off = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = Math.min(maxBlock, raw.length - off);
      const isFinal = b === numBlocks - 1;
      zlibStream[p++] = isFinal ? 0x01 : 0x00;
      zlibStream[p++] = len & 0xff;
      zlibStream[p++] = (len >>> 8) & 0xff;
      const nlen = (~len) & 0xffff;
      zlibStream[p++] = nlen & 0xff;
      zlibStream[p++] = (nlen >>> 8) & 0xff;
      zlibStream.set(raw.subarray(off, off + len), p);
      p += len;
      off += len;
    }
    const adler = adler32(raw);
    zlibStream[p++] = (adler >>> 24) & 0xff;
    zlibStream[p++] = (adler >>> 16) & 0xff;
    zlibStream[p++] = (adler >>> 8) & 0xff;
    zlibStream[p++] = adler & 0xff;

    const ihdrData = new Uint8Array(13);
    const ihdrDv = new DataView(ihdrData.buffer);
    ihdrDv.setUint32(0, width, false);
    ihdrDv.setUint32(4, height, false);
    ihdrData[8] = 8; // bit depth
    ihdrData[9] = 6; // RGBA
    ihdrData[10] = 0; // compression
    ihdrData[11] = 0; // filter
    ihdrData[12] = 0; // interlace

    const ihdr = pngChunk('IHDR', ihdrData);
    const idat = pngChunk('IDAT', zlibStream);
    const iend = pngChunk('IEND', new Uint8Array(0));

    const png = new Uint8Array(PNG_SIG.length + ihdr.length + idat.length + iend.length);
    let q = 0;
    png.set(PNG_SIG, q); q += PNG_SIG.length;
    png.set(ihdr, q); q += ihdr.length;
    png.set(idat, q); q += idat.length;
    png.set(iend, q);
    return png;
  }

  function timToPng(tim, row, semi) {
    const CT = getCostumeTextures();
    let rgba;
    if (tim.bpp === 0 || tim.bpp === 1) {
      rgba = CT.timToRgba256({
        bpp: tim.bpp,
        idx: {data: tim.idx, width: tim.width, height: tim.height},
        clut: {data: tim.clut, rows: tim.clutRows, cols: tim.clutCols},
      }, row, semi).data;
    } else {
      rgba = new Uint8Array(256 * 256 * 4);
      const w = Math.min(tim.width, 256);
      const h = Math.min(tim.height, 256);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = tim.idx[y * tim.width + x];
          const r = (v & 31) << 3;
          const g = ((v >>> 5) & 31) << 3;
          const b = ((v >>> 10) & 31) << 3;
          const d = (y * 256 + x) * 4;
          rgba[d] = r | (r >>> 5);
          rgba[d + 1] = g | (g >>> 5);
          rgba[d + 2] = b | (b >>> 5);
          rgba[d + 3] = v === 0 ? 0 : 255;
        }
      }
    }
    return encodePngRgba(rgba, 256, 256);
  }

  // ---------------------------------------------------------------- math helpers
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

  // ---------------------------------------------------------------- GLB writer
  function writeContainer(gltf, bin) {
    const binBytes = toU8(bin, 'writeContainer: bin');
    const jsRaw = encodeUtf8(JSON.stringify(gltf));
    const jsPad = (4 - (jsRaw.length % 4)) % 4;
    const jsLen = jsRaw.length + jsPad;
    const binPad = (4 - (binBytes.length % 4)) % 4;
    const binLen = binBytes.length + binPad;
    const totalLen = 12 + 8 + jsLen + 8 + binLen;

    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, GLB_MAGIC, true);
    dv.setUint32(4, GLB_VERSION, true);
    dv.setUint32(8, totalLen, true);

    dv.setUint32(12, jsLen, true);
    dv.setUint32(16, CHUNK_JSON, true);
    out.set(jsRaw, 20);
    for (let i = 0; i < jsPad; i++) out[20 + jsRaw.length + i] = 0x20;

    const binChunkOff = 20 + jsLen;
    dv.setUint32(binChunkOff, binLen, true);
    dv.setUint32(binChunkOff + 4, CHUNK_BIN, true);
    out.set(binBytes, binChunkOff + 8);
    return out;
  }

  /* Three optional fields of cos, used by bag1-model.js: hidden (Set of joints the game does not draw; they get size 0),
     size (how large the game draws the dancer, 1 = as stored) and glbName. */
  function writeGlb(cos, tris, options) {
    const pictureBase = !(options && options.pictureBase === false);
    const GR = getGlbReader();
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const SCALE = CG.SCALE / (cos.size || 1);
    const MAT_RE = CG.MAT_RE;
    const round = ME.roundHalfToEven;

    const binParts = [];
    let binLen = 0;
    const views = [];
    const accs = [];

    function padBin4() {
      const pad = (4 - (binLen % 4)) % 4;
      if (pad) {
        binParts.push(new Uint8Array(pad));
        binLen += pad;
      }
    }

    function appendBytes(bytes) {
      padBin4();
      const off = binLen;
      binParts.push(bytes);
      binLen += bytes.length;
      return off;
    }

    function addFloat32(values, count, target, typ, minmax) {
      const buf = new ArrayBuffer(values.length * 4);
      const dv = new DataView(buf);
      for (let i = 0; i < values.length; i++) dv.setFloat32(i * 4, values[i], true);
      const bytes = new Uint8Array(buf);
      const off = appendBytes(bytes);
      const v = {buffer: 0, byteOffset: off, byteLength: bytes.length};
      if (target) v.target = target;
      views.push(v);
      const a = {bufferView: views.length - 1, componentType: 5126, count, type: typ};
      if (minmax && count > 0) {
        const nc = values.length / count;
        const mn = new Array(nc).fill(Infinity);
        const mx = new Array(nc).fill(-Infinity);
        for (let i = 0; i < count; i++) {
          for (let c = 0; c < nc; c++) {
            const val = dv.getFloat32((i * nc + c) * 4, true);
            if (val < mn[c]) mn[c] = val;
            if (val > mx[c]) mx[c] = val;
          }
        }
        a.min = mn;
        a.max = mx;
      }
      accs.push(a);
      return accs.length - 1;
    }

    function addUint16(values, count, target, typ) {
      const buf = new ArrayBuffer(values.length * 2);
      const dv = new DataView(buf);
      for (let i = 0; i < values.length; i++) dv.setUint16(i * 2, values[i], true);
      const bytes = new Uint8Array(buf);
      const off = appendBytes(bytes);
      const v = {buffer: 0, byteOffset: off, byteLength: bytes.length};
      if (target) v.target = target;
      views.push(v);
      accs.push({bufferView: views.length - 1, componentType: 5123, count, type: typ});
      return accs.length - 1;
    }

    function addUint32(values, count, target, typ) {
      const buf = new ArrayBuffer(values.length * 4);
      const dv = new DataView(buf);
      for (let i = 0; i < values.length; i++) dv.setUint32(i * 4, values[i], true);
      const bytes = new Uint8Array(buf);
      const off = appendBytes(bytes);
      const v = {buffer: 0, byteOffset: off, byteLength: bytes.length};
      if (target) v.target = target;
      views.push(v);
      accs.push({bufferView: views.length - 1, componentType: 5125, count, type: typ});
      return accs.length - 1;
    }

    const images = [];
    const textures = [];
    const materials = [];
    const prims = [];
    const imgIndex = new Map();

    const matKeys = (tris instanceof Map ? Array.from(tris.keys()) : Object.keys(tris)).sort();
    for (const mat of matKeys) {
      let kind, slotStr, rowStr, semiStr;
      if (mat === UNDERLAY_MATERIAL) {
        kind = 'col';
      } else {
        const mm = MAT_RE.exec(mat);
        if (!mm) throw new Error(`unexpected material name ${mat}`);
        [, kind, slotStr, rowStr, semiStr] = mm;
      }
      const isDtexBase = pictureBase && kind === 'dtex';
      const m = {
        name: isDtexBase ? `${mat}_base` : mat,
        doubleSided: true,
        pbrMetallicRoughness: {metallicFactor: 0.0, roughnessFactor: 1.0},
      };
      if (kind !== 'col') {
        const slot = Number(slotStr);
        const row = Number(rowStr);
        const semi = Boolean(semiStr);
        if (slot < 0 || slot >= cos.tims.length) {
          throw new Error(`row ${cos.e} is not a costume: face references missing texture page ${slot}`);
        }
        const tim = cos.tims[slot];
        if ((tim.bpp === 0 || tim.bpp === 1) && (row < 0 || tim.clutRows <= 0)) {
          throw new Error(`row ${cos.e} is not a costume: face references missing palette row ${row} of page ${slot}`);
        }
        const keyStr = `${slot},${row},${semi ? 1 : 0}`;
        if (!imgIndex.has(keyStr)) {
          const png = timToPng(tim, row, semi);
          const off = appendBytes(png);
          views.push({buffer: 0, byteOffset: off, byteLength: png.length});
          images.push({
            bufferView: views.length - 1,
            mimeType: 'image/png',
            name: `s${slotStr}_p${rowStr}${semi ? '_semi' : ''}`,
          });
          textures.push({source: images.length - 1, sampler: 0});
          imgIndex.set(keyStr, textures.length - 1);
        }
        m.pbrMetallicRoughness.baseColorTexture = {index: imgIndex.get(keyStr)};
        m.alphaMode = semi ? 'BLEND' : 'MASK';
        if (!semi) m.alphaCutoff = 0.5;
      }
      materials.push(m);

      // Shared vertices where every attribute matches, so Blender keeps surfaces connected
      const vmap = new Map();
      const P = [];
      const N = [];
      const C = [];
      const J = [];
      const UV = [];
      const idx = [];
      const matTris = tris instanceof Map ? tris.get(mat) : tris[mat];
      for (let ti = 0; ti < matTris.length; ti++) {
        const tr = matTris[ti];
        const p0 = tr[0].p, p1 = tr[1].p, p2 = tr[2].p;
        const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
        const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
        const fx = ay * bz - az * by, fy = az * bx - ax * bz, fz = ax * by - ay * bx;
        const fl = Math.hypot(fx, fy, fz) || 1;
        const fn = [fx / fl, fy / fl, fz / fl];
        for (let ci = 0; ci < 3; ci++) {
          const c = tr[ci];
          const n = c.n !== null && c.n !== undefined ? c.n : fn;
          const div = (kind === 'col' || isDtexBase) ? 255.0 : 128.0;
          const rLin = CG.srgbToLin(c.rgb[0] / div);
          const gLin = CG.srgbToLin(c.rgb[1] / div);
          const bLin = CG.srgbToLin(c.rgb[2] / div);
          const u = c.uv ? (c.uv[0] + 0.5) / 256 : 0.0;
          const v = c.uv ? (c.uv[1] + 0.5) / 256 : 0.0;
          const key =
            `${round(c.p[0] * 1000)},${round(c.p[1] * 1000)},${round(c.p[2] * 1000)}|` +
            `${c.j}|` +
            `${round(n[0] * 10000)},${round(n[1] * 10000)},${round(n[2] * 10000)}|` +
            `${rLin},${gLin},${bLin}|${u},${v}`;
          let vi = vmap.get(key);
          if (vi === undefined) {
            vi = P.length / 3;
            vmap.set(key, vi);
            P.push(c.p[0] / SCALE, c.p[1] / SCALE, c.p[2] / SCALE);
            N.push(n[0], n[1], n[2]);
            C.push(rLin, gLin, bLin, 1.0);
            J.push(c.j, 0, 0, 0);
            UV.push(u, v);
          }
          idx.push(vi);
        }
      }

      const vertCount = P.length / 3;
      const W = new Float32Array(vertCount * 4);
      for (let i = 0; i < vertCount; i++) W[i * 4] = 1.0;

      const attrs = {
        POSITION: addFloat32(P, vertCount, 34962, 'VEC3', true),
        NORMAL: addFloat32(N, vertCount, 34962, 'VEC3', false),
        COLOR_0: addFloat32(C, vertCount, 34962, 'VEC4', false),
        JOINTS_0: addUint16(J, vertCount, 34962, 'VEC4'),
        WEIGHTS_0: addFloat32(W, vertCount, 34962, 'VEC4', false),
      };
      if (kind !== 'col') {
        attrs.TEXCOORD_0 = addFloat32(UV, vertCount, 34962, 'VEC2', false);
      }
      prims.push({
        attributes: attrs,
        indices: addUint32(idx, idx.length, 34963, 'SCALAR'),
        material: materials.length - 1,
        mode: 4,
      });
    }

    const n = cos.nodes.length;
    const world = new Array(n);
    const invWorld = new Array(n);
    for (let j = 0; j < n; j++) {
      const w = new Float64Array(cos.world[j]);
      w[3] /= SCALE;
      w[7] /= SCALE;
      w[11] /= SCALE;
      world[j] = w;
      invWorld[j] = invert4(w);
    }

    const ibm = new Float64Array(n * 16);
    for (let j = 0; j < n; j++) {
      const inv = invWorld[j];
      const base = j * 16;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          ibm[base + c * 4 + r] = inv[r * 4 + c];
        }
      }
    }

    const gnodes = [];
    for (let i = 0; i < n; i++) {
      const p = cos.parent[i];
      const L = p >= 0 ? GR.mul4(invWorld[p], world[i]) : world[i];
      const g = {
        name: CG.jointName(cos, i),
        translation: [L[3], L[7], L[11]],
        rotation: rotToQuat(L),
      };
      if (cos.hidden && cos.hidden.has(i)) g.scale = [0, 0, 0];
      const ch = [];
      for (let j = 0; j < n; j++) if (cos.parent[j] === i) ch.push(j);
      if (ch.length > 0) g.children = ch;
      gnodes.push(g);
    }

    const roots = [];
    for (let i = 0; i < n; i++) if (cos.parent[i] < 0) roots.push(i);
    const baseName = cos.glbName || `bag2_${cos.e}`;
    gnodes.push({name: baseName, mesh: 0, skin: 0});

    const joints = new Array(n);
    for (let i = 0; i < n; i++) joints[i] = i;
    const ibmAcc = addFloat32(ibm, n, null, 'MAT4', false);

    const gltf = {
      asset: {version: '2.0', generator: 'BAG2 CE bag2_model_edit.py'},
      scene: 0,
      scenes: [{name: baseName, nodes: roots.concat([n])}],
      nodes: gnodes,
      meshes: [{name: baseName, primitives: prims}],
      skins: [{name: 'skeleton', joints, inverseBindMatrices: ibmAcc}],
      materials,
      accessors: accs,
      bufferViews: views,
      buffers: [{byteLength: binLen}],
    };
    if (images.length > 0) {
      gltf.images = images;
      gltf.textures = textures;
      gltf.samplers = [{magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071}];
    }

    const binBuf = new Uint8Array(binLen);
    let pos = 0;
    for (let i = 0; i < binParts.length; i++) {
      binBuf.set(binParts[i], pos);
      pos += binParts[i].length;
    }
    return writeContainer(gltf, binBuf);
  }

  function exportFromCostume(cos, options) {
    const underlay = Boolean(options && options.underlay);
    const ME = getModelEncode();
    const PT = cos.primTable;
    const norms = cos.normalTable();
    const tris = new Map();
    let totalTris = 0;

    for (let fi = 0; fi < cos.faces.length; fi++) {
      const f = cos.faces[fi];
      const t = getPrimDef(PT, f.type);
      const r = f.rec;
      const corners = new Array(f.corners.length);
      for (let ci = 0; ci < f.corners.length; ci++) {
        const [p, j, , uv] = f.corners[ci];
        const col = t.corners[ci].col;
        let n = null;
        let rgb;
        if (col && col[0] === 'N') {
          const hit = norms[ME.nfield(r, col)];
          if (hit) {
            n = hit[0];
            rgb = hit[1];
          } else {
            rgb = [128, 128, 128];
          }
        } else if (col) {
          rgb = [r[col[1]], r[col[1] + 1], r[col[1] + 2]];
        } else {
          rgb = [128, 128, 128];
        }
        // A hidden part may share corners with a drawn one. They hide with it, or it would stay as a sliver.
        const joint = cos.hidden && cos.hidden.has(f.owner) && !cos.hidden.has(j) ? f.owner : j;
        corners[ci] = {p, j: joint, n, rgb, uv};
      }
      // Game corner order is clockwise seen from outside; glTF takes counter-clockwise as front.
      const order = corners.length === 3 ? [[0, 2, 1]] : [[0, 2, 1], [1, 2, 3]];
      const isDtex = underlay && f.mat.startsWith('dtex_');
      let arr = tris.get(f.mat);
      if (!arr) { arr = []; tris.set(f.mat, arr); }
      let underArr = null;
      if (isDtex) {
        underArr = tris.get(UNDERLAY_MATERIAL);
        if (!underArr) { underArr = []; tris.set(UNDERLAY_MATERIAL, underArr); }
      }
      for (let oi = 0; oi < order.length; oi++) {
        const [a, b, c] = order[oi];
        const ca = corners[a], cb = corners[b], cc = corners[c];
        if (isDtex) {
          const white = [128, 128, 128];
          arr.push([
            {p: ca.p, j: ca.j, n: ca.n, rgb: white, uv: ca.uv},
            {p: cb.p, j: cb.j, n: cb.n, rgb: white, uv: cb.uv},
            {p: cc.p, j: cc.j, n: cc.n, rgb: white, uv: cc.uv},
          ]);
          totalTris++;
          // Outward face normal from the glTF counter-clockwise winding; degenerate triangles get no inset.
          const p0 = ca.p, p1 = cb.p, p2 = cc.p;
          const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
          const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
          const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
          const nl = Math.hypot(nx, ny, nz);
          const s = nl > 1e-12 ? UNDERLAY_INSET / nl : 0;
          const dx = nx * s, dy = ny * s, dz = nz * s;
          underArr.push([
            {p: [ca.p[0] - dx, ca.p[1] - dy, ca.p[2] - dz], j: ca.j, n: ca.n, rgb: ca.rgb, uv: null},
            {p: [cb.p[0] - dx, cb.p[1] - dy, cb.p[2] - dz], j: cb.j, n: cb.n, rgb: cb.rgb, uv: null},
            {p: [cc.p[0] - dx, cc.p[1] - dy, cc.p[2] - dz], j: cc.j, n: cc.n, rgb: cc.rgb, uv: null},
          ]);
          totalTris++;
        } else {
          arr.push([ca, cb, cc]);
          totalTris++;
        }
      }
    }

    const glb = writeGlb(cos, tris, {pictureBase: !underlay});
    return {glb, triangles: totalTris};
  }

  function exportCostume(binBytes, modelRow, options) {
    const opts = options || {};
    const ME = getModelEncode();
    const CG = getCostumeGeometry();
    const CTables = getCostumeTables();

    const src = toU8(binBytes, 'exportCostume: binBytes');
    if (typeof modelRow !== 'number' || !Number.isInteger(modelRow)) {
      throw new Error(`row ${modelRow} is not a costume: modelRow must be an integer`);
    }
    let table;
    try {
      table = ME.toc(src);
    } catch (err) {
      throw new Error(`row ${modelRow} is not a costume: invalid archive (${err.message})`);
    }
    const hasTexRow = opts.texRow !== undefined && opts.texRow !== null;
    let texRow;
    if (hasTexRow) {
      if (typeof opts.texRow !== 'number' || !Number.isInteger(opts.texRow)) {
        throw new Error(`row ${modelRow} is not a costume: texRow must be an integer`);
      }
      if (modelRow < 0 || modelRow >= table.length) {
        throw new Error(`row ${modelRow} is not a costume: row must be in [0, ${table.length - 1}]`);
      }
      if (opts.texRow < 0 || opts.texRow >= table.length) {
        throw new Error(`row ${modelRow} is not a costume: texture row ${opts.texRow} must be in [0, ${table.length - 1}]`);
      }
      texRow = opts.texRow;
    } else {
      if (modelRow < 36 || modelRow >= table.length) {
        throw new Error(
          `row ${modelRow} is not a costume: row must be in [36, ${table.length - 1}] (texture row is modelRow - 36)`
        );
      }
      texRow = modelRow - 36;
    }

    let modelEntry;
    let texEntry;
    try {
      modelEntry = ME.entry(src, modelRow);
      texEntry = ME.entry(src, texRow);
    } catch (err) {
      throw new Error(`row ${modelRow} is not a costume: ${err.message}`);
    }
    if (!isDfs(modelEntry)) {
      throw new Error(`row ${modelRow} is not a costume: model entry is not a DFS container`);
    }
    if (!isDfs(texEntry)) {
      throw new Error(`row ${modelRow} is not a costume: texture entry ${texRow} is not a DFS container`);
    }
    let modelKids;
    try {
      modelKids = ME.kids(modelEntry);
    } catch (err) {
      throw new Error(`row ${modelRow} is not a costume: invalid model DFS (${err.message})`);
    }
    if (modelKids.length === 0 || modelKids[0].length < 4) {
      throw new Error(`row ${modelRow} is not a costume: model entry has no model block`);
    }

    const primTable = opts.primTable || opts.PT || (CTables && CTables.primTable);
    const handTable = opts.handTable !== undefined ? opts.handTable : (opts.HT !== undefined ? opts.HT : ((CTables && CTables.handTable) || null));
    const cosOpts = {primTable, handTable, texRow};
    if (opts.hands !== undefined) cosOpts.hands = opts.hands;

    let cos;
    try {
      cos = new CG.Costume(src, modelRow, cosOpts);
    } catch (err) {
      throw new Error(`row ${modelRow} is not a costume: ${err.message}`);
    }
    if (cos.draw.length === 0 || cos.faces.length === 0) {
      throw new Error(`row ${modelRow} is not a costume: model contains no drawable mesh faces`);
    }

    const {glb, triangles} = exportFromCostume(cos, opts);
    let outGlb = glb;
    if (opts.clips) {
      const CC = getCostumeClips();
      const clipOpts = typeof opts.clips === 'object' ? opts.clips : {};
      const bank = clipOpts.bank || cos.children[1];
      const slotMap = clipOpts.slotMap || opts.slotMap;
      if (!bank) throw new Error(`row ${modelRow}: no clip bank found to export clips`);
      if (!slotMap) throw new Error(`row ${modelRow}: slotMap is required to export clips`);
      outGlb = CC.addClips(glb, {cos, bank, slotMap, only: clipOpts.only});
    }
    return {
      glb: outGlb,
      name: `bag2_${modelRow}.glb`,
      triangles,
      cos,
    };
  }

  return {
    UNDERLAY_INSET,
    UNDERLAY_MATERIAL,
    exportCostume,
    export_costume: exportCostume,
    export: exportFromCostume,
    writeGlb,
    write_glb: writeGlb,
    writeContainer,
    write_container: writeContainer,
    encodePngRgba,
    pngChunk,
    PNG_SIG,
    rotToQuat,
    quat: rotToQuat,
  };
});
