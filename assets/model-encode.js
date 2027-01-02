/* Browser-safe BAG2 model serializer ported from bust-a-groove-2-ce-dev tools/bag2_model_edit.py and bag2model.py. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ModelEncode = api;
})(globalThis, function () {
  'use strict';

  // Input record size (bytes) of each of the 32 primitive lists (bag2model.py PRIM_SIZE).
  const PRIM_SIZE = Object.freeze([
    8, 8, 16, 16, 20, 24, 12, 12, 24, 32, 16, 20, 20, 24, 16, 20,
    8, 8, 8, 8, 12, 16, 8, 8, 16, 20, 24, 32, 24, 32, 16, 20,
  ]);

  // GPU packet bytes of primitive types 0..31, per frame buffer (bag2_model_edit.py PACKET).
  const PACKET = Object.freeze([
    20, 24, 32, 40, 40, 52, 28, 36, 64, 88, 32, 40, 60, 76, 52, 64,
    20, 24, 28, 32, 36, 44, 28, 32, 28, 36, 40, 52, 68, 88, 36, 44,
  ]);

  // Model entry of character id 0..17 (retail table 0x80056850): the P1 copy of the first costume.
  // The second costume is 72 entries later and each P2 copy is the next entry.
  const MODEL_ROWS = Object.freeze([
    129, 143, 127, 145, 133, 141, 137, 135, 131, 123, 125, 139, 149, 157, 147, 155, 153, 151,
  ]);

  // Ids that also load a second dancer.
  const PAIRS = Object.freeze([5, 6, 10, 14, 34, 37]);

  // Character id -> prop object copies.
  const PROP_OBJECTS = Object.freeze({
    3: 1,
    4: 1,
    5: 1,
    7: 2,
    8: 1,
    9: 1,
    10: 1,
    11: 1,
    12: 1,
    14: 1,
    15: 2,
    16: 1,
    20: 1,
    22: 2,
    32: 1,
    36: 1,
  });

  const KNOWN_IDS = new Set([
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    19, 20, 21, 22, 23, 24,
    32, 33, 34, 35, 36, 37, 38, 40,
  ]);

  function toUint8Array(input, label) {
    if (input instanceof Uint8Array) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input instanceof ArrayBuffer) {
      return new Uint8Array(input);
    }
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  function dataViewOf(u8) {
    return new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  }

  function isIntInRange(v, min, max) {
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  }

  function assertInt16(v, label) {
    if (!isIntInRange(v, -32768, 32767)) {
      throw new Error(`${label}: expected int16 in [-32768, 32767], got ${v}`);
    }
  }

  function assertInt32(v, label) {
    if (!isIntInRange(v, -2147483648, 2147483647)) {
      throw new Error(`${label}: expected int32 in [-2147483648, 2147483647], got ${v}`);
    }
  }

  function assertUint32(v, label) {
    if (!isIntInRange(v, 0, 4294967295)) {
      throw new Error(`${label}: expected uint32 in [0, 4294967295], got ${v}`);
    }
  }

  // IEEE-754 exact round-half-to-even matching Python 3 round() / NumPy np.round().
  function roundHalfToEven(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new Error(`roundHalfToEven: expected finite number, got ${x}`);
    }
    const f = Math.floor(x);
    const d = x - f;
    let r;
    if (d < 0.5) r = f;
    else if (d > 0.5) r = f + 1;
    else r = (f % 2 === 0) ? f : f + 1;
    return r === 0 ? 0 : r;
  }

  function readVec3(v, label) {
    if (!v || typeof v.length !== 'number' || v.length < 3) {
      throw new Error(`${label}: expected 3-element numeric vector`);
    }
    const x = Number(v[0]);
    const y = Number(v[1]);
    const z = Number(v[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`${label}: vector components must be finite numbers`);
    }
    return [x, y, z];
  }

  // ---------------------------------------------------------------- disc access
  function toc(b) {
    const bytes = toUint8Array(b, 'toc');
    if (bytes.length < 8) {
      throw new Error(`toc: buffer too short (${bytes.length} bytes, need at least 8)`);
    }
    const dv = dataViewOf(bytes);
    const n = dv.getUint32(4, true);
    const tableEnd = 8 + 8 * n;
    if (tableEnd > bytes.length) {
      throw new Error(`toc: truncated table (count=${n} needs ${tableEnd} bytes, buffer has ${bytes.length})`);
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const off = 8 + 8 * i;
      out[i] = [dv.getUint32(off, true), dv.getUint32(off + 4, true)];
    }
    return out;
  }

  function kids(b) {
    const bytes = toUint8Array(b, 'kids');
    const entries = toc(bytes);
    const out = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const [o, s] = entries[i];
      if (o + s > bytes.length) {
        throw new Error(`kids: child ${i} [${o}..${o + s}) exceeds buffer length ${bytes.length}`);
      }
      out[i] = bytes.slice(o, o + s);
    }
    return out;
  }

  function dfs(children) {
    if (!Array.isArray(children)) {
      throw new Error('dfs: expected an array of child byte buffers');
    }
    const parts = new Array(children.length);
    const head = 8 + 8 * children.length;
    const table = new Array(children.length);
    let p = head;
    for (let i = 0; i < children.length; i++) {
      const c = toUint8Array(children[i], `dfs: child ${i}`);
      parts[i] = c;
      p = ((p + 3) & ~3) >>> 0;
      table[i] = [p, c.length];
      p += c.length;
    }
    const total = ((p + 3) & ~3) >>> 0;
    const out = new Uint8Array(total);
    out[0] = 0x44; // 'D'
    out[1] = 0x46; // 'F'
    out[2] = 0x53; // 'S'
    out[3] = 0x5f; // '_'
    const dv = dataViewOf(out);
    dv.setUint32(4, children.length, true);
    for (let i = 0; i < table.length; i++) {
      const [o, s] = table[i];
      dv.setUint32(8 + 8 * i, o, true);
      dv.setUint32(12 + 8 * i, s, true);
      out.set(parts[i], o);
    }
    return out;
  }

  function entry(b, e) {
    const bytes = toUint8Array(b, 'entry');
    const entries = toc(bytes);
    if (!isIntInRange(e, 0, entries.length - 1)) {
      throw new Error(`entry: index ${e} out of range [0, ${entries.length})`);
    }
    const [o, s] = entries[e];
    if (o + s > bytes.length) {
      throw new Error(`entry: entry ${e} [${o}..${o + s}) exceeds buffer length ${bytes.length}`);
    }
    return bytes.slice(o, o + s);
  }

  // ---------------------------------------------------------------- model parser (bag2model.py)
  function parseMesh1(b, o) {
    const bytes = toUint8Array(b, 'parseMesh1');
    if (!isIntInRange(o, 0, bytes.length)) {
      throw new Error(`parseMesh1: invalid offset ${o}`);
    }
    if (o + 0x120 > bytes.length) {
      throw new Error(`parseMesh1: truncated mesh header at 0x${o.toString(16)}`);
    }
    const dv = dataViewOf(bytes);
    const nv = dv.getInt32(o + 0x94, true);
    const x98 = dv.getInt32(o + 0x98, true);
    const ga = dv.getInt32(o + 0x9c, true);
    const gb = dv.getInt32(o + 0xa0, true);
    const nco = dv.getInt32(o + 0xa4, true);
    const nci = dv.getInt32(o + 0xa8, true);
    if (nv < 0 || ga < 0 || gb < 0 || nco < 0 || nci < 0) {
      throw new Error(`parseMesh1: negative count in header at 0x${o.toString(16)}`);
    }
    const counts = new Array(32);
    for (let k = 0; k < 32; k++) {
      const c = dv.getInt16(o + 0xac + 2 * k, true);
      if (c < 0) {
        throw new Error(`parseMesh1: negative primitive count ${c} for type ${k}`);
      }
      counts[k] = c;
    }
    const xec = dv.getInt32(o + 0xec, true);
    const bbox = new Array(6);
    for (let i = 0; i < 6; i++) {
      const bo = o + 0xf0 + 8 * i;
      bbox[i] = [
        dv.getInt16(bo, true),
        dv.getInt16(bo + 2, true),
        dv.getInt16(bo + 4, true),
        dv.getInt16(bo + 6, true),
      ];
    }

    let p = o + 0x120;
    if (p + 8 * nv > bytes.length) {
      throw new Error(`parseMesh1: truncated vertices at 0x${p.toString(16)}`);
    }
    const verts = new Array(nv);
    for (let i = 0; i < nv; i++) {
      const vo = p + 8 * i;
      verts[i] = [dv.getInt16(vo, true), dv.getInt16(vo + 2, true), dv.getInt16(vo + 4, true)];
    }
    p += 8 * nv;

    const totalGroups = ga + gb;
    const groups = new Array(totalGroups);
    for (let gi = 0; gi < totalGroups; gi++) {
      if (p + 8 > bytes.length) {
        throw new Error(`parseMesh1: truncated normal group ${gi} header at 0x${p.toString(16)}`);
      }
      const col = bytes.slice(p, p + 4);
      const n = dv.getInt32(p + 4, true);
      p += 8;
      if (n < 0 || p + 8 * n > bytes.length) {
        throw new Error(`parseMesh1: invalid/truncated normal group ${gi} (count=${n}) at 0x${p.toString(16)}`);
      }
      const ns = new Array(n);
      for (let i = 0; i < n; i++) {
        const no = p + 8 * i;
        ns[i] = [dv.getInt16(no, true), dv.getInt16(no + 2, true), dv.getInt16(no + 4, true)];
      }
      p += 8 * n;
      groups[gi] = [col, ns];
    }

    if (p + 4 * nco > bytes.length) {
      throw new Error(`parseMesh1: truncated copy_out table at 0x${p.toString(16)}`);
    }
    const copyOut = new Array(nco);
    for (let i = 0; i < nco; i++) {
      copyOut[i] = dv.getUint32(p + 4 * i, true);
    }
    p += 4 * nco;

    if (p + 4 * nci > bytes.length) {
      throw new Error(`parseMesh1: truncated copy_in table at 0x${p.toString(16)}`);
    }
    const copyIn = new Array(nci);
    for (let i = 0; i < nci; i++) {
      copyIn[i] = dv.getUint32(p + 4 * i, true);
    }
    p += 4 * nci;

    const prims = {};
    for (let k = 0; k < 32; k++) {
      const n = counts[k];
      if (n) {
        const sz = PRIM_SIZE[k];
        if (p + sz * n > bytes.length) {
          throw new Error(`parseMesh1: truncated primitive list ${k} (count=${n}, size=${sz}) at 0x${p.toString(16)}`);
        }
        const recs = new Array(n);
        for (let i = 0; i < n; i++) {
          recs[i] = bytes.slice(p + sz * i, p + sz * (i + 1));
        }
        prims[k] = recs;
        p += sz * n;
      }
    }

    const mesh = {
      type: 1,
      off: o,
      x98,
      xec,
      bbox,
      verts,
      ngroups: [ga, gb],
      normal_groups: groups,
      copy_out: copyOut,
      copy_in: copyIn,
      prims,
    };
    return {mesh, end: p};
  }

  function parseModel(b) {
    const bytes = toUint8Array(b, 'parseModel');
    if (bytes.length < 4) {
      throw new Error(`parseModel: buffer too short (${bytes.length} bytes)`);
    }
    const dv = dataViewOf(bytes);
    const n = dv.getInt32(0, true);
    if (n <= 0 || 4 + 16 * n > bytes.length) {
      throw new Error(`parseModel: invalid node count ${n} for ${bytes.length}-byte buffer`);
    }
    const nodes = new Array(n);
    for (let i = 0; i < n; i++) {
      const off = 4 + 16 * i;
      const a = dv.getInt32(off, true);
      const nb = dv.getInt32(off + 4, true);
      const c = dv.getInt32(off + 8, true);
      const d = dv.getInt32(off + 12, true);
      if (a < -1 || a >= n || nb < -1 || nb >= n || c < -1 || c >= n || d < -1 || d >= n) {
        throw new Error(`parseModel: node ${i} link out of range (${a}, ${nb}, ${c}, ${d})`);
      }
      nodes[i] = {a, b: nb, c, d, type: null, mesh: null, xform: null};
    }

    let p = 4 + 16 * n;
    const order = [];
    const seen = new Set();

    function load(i) {
      while (i >= 0) {
        if (seen.has(i)) {
          throw new Error(`parseModel: cyclic or shared node reference at node ${i}`);
        }
        seen.add(i);
        if (p + 4 > bytes.length) {
          throw new Error(`parseModel: truncated node ${i} type word at 0x${p.toString(16)}`);
        }
        const t = dv.getInt32(p, true);
        const nd = nodes[i];
        nd.type = t;
        nd.mesh = null;
        if (t === 0) {
          p += 4;
        } else if (t === 2) {
          if (p + 8 > bytes.length) {
            throw new Error(`parseModel: truncated type-2 node ${i} at 0x${p.toString(16)}`);
          }
          nd.ref = dv.getInt32(p + 4, true);
          p += 8;
        } else if (t === 1) {
          const parsed = parseMesh1(bytes, p);
          nd.mesh = parsed.mesh;
          p = parsed.end;
        } else if (t === 3) {
          if (p + 0x0c > bytes.length) {
            throw new Error(`parseModel: truncated type-3 node ${i} at 0x${p.toString(16)}`);
          }
          const cnt = dv.getInt32(p + 8, true);
          if (cnt < 0 || p + 0x0c + 8 * cnt > bytes.length) {
            throw new Error(`parseModel: invalid type-3 node ${i} count ${cnt} at 0x${p.toString(16)}`);
          }
          nd.mesh = {type: 3, off: p};
          p = p + 0x0c + 8 * cnt;
        } else if (t === 4) {
          if (p + 0x4c > bytes.length) {
            throw new Error(`parseModel: truncated type-4 node ${i} at 0x${p.toString(16)}`);
          }
          const c1 = dv.getInt32(p + 0x10, true);
          const c2 = dv.getInt16(p + 0x14, true);
          const c3 = dv.getInt16(p + 0x16, true);
          if (c1 < 0 || c2 < 0 || c3 < 0 || p + 0x4c + 8 * (c1 + c2 + c3) > bytes.length) {
            throw new Error(`parseModel: invalid type-4 node ${i} counts (${c1}, ${c2}, ${c3}) at 0x${p.toString(16)}`);
          }
          nd.mesh = {type: 4, off: p};
          p = p + 0x4c + 8 * (c1 + c2 + c3);
        } else {
          throw new Error(`node ${i}: unknown type ${t} at 0x${p.toString(16)}`);
        }
        if (p + 40 > bytes.length) {
          throw new Error(`parseModel: truncated transform for node ${i} at 0x${p.toString(16)}`);
        }
        nd.xform = bytes.slice(p, p + 40);
        p += 40;
        order.push(i);
        load(nd.b); // sibling subtree first (+0x94)
        i = nd.c;   // then child (+0x98), tail-iterated
      }
    }

    let root = 0;
    const seenRoots = new Set();
    while (root >= 0) {
      if (seenRoots.has(root)) {
        throw new Error(`parseModel: cyclic root chain at node ${root}`);
      }
      seenRoots.add(root);
      load(root);
      root = nodes[root].d;
    }

    return {nodes, order, end: p};
  }

  // ---------------------------------------------------------------- model structure
  function nodeSpans(model) {
    const bytes = toUint8Array(model, 'nodeSpans');
    const {nodes, order, end} = parseModel(bytes);
    const dv = dataViewOf(bytes);
    const spans = new Array(nodes.length).fill(null);
    let p = 4 + 16 * nodes.length;
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const start = p;
      const t = dv.getInt32(p, true);
      if (t === 0) {
        p += 4;
      } else if (t === 2) {
        p += 8;
      } else if (t === 1) {
        p = parseMesh1(bytes, p).end;
      } else if (t === 3) {
        p += 0x0c + 8 * dv.getInt32(p + 8, true);
      } else if (t === 4) {
        const c1 = dv.getInt32(p + 0x10, true);
        const c2 = dv.getInt16(p + 0x14, true);
        const c3 = dv.getInt16(p + 0x16, true);
        p += 0x4c + 8 * (c1 + c2 + c3);
      } else {
        throw new Error(`nodeSpans: unknown node type ${t} at 0x${p.toString(16)}`);
      }
      p += 40;
      spans[i] = [start, p];
    }
    if (p !== end || end !== bytes.length) {
      throw new Error(`node spans do not cover the model block (parsed ${p}, end ${end}, length ${bytes.length})`);
    }
    for (let i = 0; i < spans.length; i++) {
      if (spans[i] === null) {
        throw new Error(`node spans do not cover node ${i}`);
      }
    }
    return {nodes, order, spans};
  }

  function getPrimList(prims, k) {
    if (prims instanceof Map) {
      return prims.get(k) || [];
    }
    return Object.prototype.hasOwnProperty.call(prims, k) ? prims[k] : [];
  }

  function primEntries(prims) {
    if (prims instanceof Map) {
      return Array.from(prims.entries());
    }
    const keys = Object.keys(prims);
    const out = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const k = Number(keys[i]);
      out[i] = [k, prims[keys[i]]];
    }
    return out;
  }

  function meshBytes(m) {
    if (!m || typeof m !== 'object') {
      throw new Error('meshBytes: expected mesh object');
    }
    if (!Array.isArray(m.verts)) throw new Error('meshBytes: m.verts must be an array');
    if (!Array.isArray(m.ngroups) || m.ngroups.length !== 2) {
      throw new Error('meshBytes: m.ngroups must be a 2-element array [ga, gb]');
    }
    if (!Array.isArray(m.normal_groups)) throw new Error('meshBytes: m.normal_groups must be an array');
    if (!Array.isArray(m.copy_out)) throw new Error('meshBytes: m.copy_out must be an array');
    if (!Array.isArray(m.copy_in)) throw new Error('meshBytes: m.copy_in must be an array');
    if (!Array.isArray(m.bbox) || m.bbox.length !== 6) {
      throw new Error('meshBytes: m.bbox must be a 6-element array');
    }
    if (!m.prims || typeof m.prims !== 'object') {
      throw new Error('meshBytes: m.prims must be an object or Map');
    }

    const [ga, gb] = m.ngroups;
    assertInt32(ga, 'meshBytes: ngroups[0]');
    assertInt32(gb, 'meshBytes: ngroups[1]');
    if (ga < 0 || gb < 0 || ga + gb !== m.normal_groups.length) {
      throw new Error(`meshBytes: ngroups (${ga}, ${gb}) does not match normal_groups length ${m.normal_groups.length}`);
    }
    assertInt32(m.x98, 'meshBytes: x98');
    assertInt32(m.xec, 'meshBytes: xec');

    for (const [k] of primEntries(m.prims)) {
      if (!isIntInRange(k, 0, 31)) {
        throw new Error(`meshBytes: invalid primitive type ${k} (expected integer 0..31)`);
      }
    }

    const counts = new Array(32);
    const primLists = new Array(32);
    let primTotalBytes = 0;
    for (let k = 0; k < 32; k++) {
      const recs = getPrimList(m.prims, k);
      if (!Array.isArray(recs)) {
        throw new Error(`meshBytes: prims[${k}] must be an array`);
      }
      if (recs.length > 32767) {
        throw new Error(`meshBytes: prims[${k}] count ${recs.length} exceeds int16 limit 32767`);
      }
      counts[k] = recs.length;
      const sz = PRIM_SIZE[k];
      const normRecs = new Array(recs.length);
      for (let i = 0; i < recs.length; i++) {
        const r = toUint8Array(recs[i], `meshBytes: prims[${k}][${i}]`);
        if (r.length !== sz) {
          throw new Error(`meshBytes: prims[${k}][${i}] has length ${r.length}, expected ${sz}`);
        }
        normRecs[i] = r;
      }
      primLists[k] = normRecs;
      primTotalBytes += recs.length * sz;
    }

    let normalBytes = 0;
    const normGroups = new Array(m.normal_groups.length);
    for (let gi = 0; gi < m.normal_groups.length; gi++) {
      const grp = m.normal_groups[gi];
      if (!Array.isArray(grp) || grp.length !== 2) {
        throw new Error(`meshBytes: normal_groups[${gi}] must be [col, normals]`);
      }
      const col = toUint8Array(grp[0], `meshBytes: normal_groups[${gi}][0]`);
      if (col.length !== 4) {
        throw new Error(`meshBytes: normal_groups[${gi}] colour must be 4 bytes, got ${col.length}`);
      }
      const ns = grp[1];
      if (!Array.isArray(ns)) {
        throw new Error(`meshBytes: normal_groups[${gi}][1] must be an array`);
      }
      normGroups[gi] = [col, ns];
      normalBytes += 8 + 8 * ns.length;
    }

    const totalSize =
      0x120 +
      8 * m.verts.length +
      normalBytes +
      4 * m.copy_out.length +
      4 * m.copy_in.length +
      primTotalBytes;

    const out = new Uint8Array(totalSize);
    const dv = dataViewOf(out);

    dv.setInt32(0, 1, true);
    dv.setInt32(0x94, m.verts.length, true);
    dv.setInt32(0x98, m.x98, true);
    dv.setInt32(0x9c, ga, true);
    dv.setInt32(0xa0, gb, true);
    dv.setInt32(0xa4, m.copy_out.length, true);
    dv.setInt32(0xa8, m.copy_in.length, true);
    for (let k = 0; k < 32; k++) {
      dv.setInt16(0xac + 2 * k, counts[k], true);
    }
    dv.setInt32(0xec, m.xec, true);
    for (let i = 0; i < 6; i++) {
      const b = m.bbox[i];
      if (!b || b.length !== 4) {
        throw new Error(`meshBytes: bbox[${i}] must be a 4-element int16 array`);
      }
      for (let j = 0; j < 4; j++) {
        assertInt16(b[j], `meshBytes: bbox[${i}][${j}]`);
        dv.setInt16(0xf0 + 8 * i + 2 * j, b[j], true);
      }
    }

    let p = 0x120;
    for (let i = 0; i < m.verts.length; i++) {
      const v = m.verts[i];
      if (!v || v.length !== 3) {
        throw new Error(`meshBytes: verts[${i}] must be a 3-element int16 array`);
      }
      assertInt16(v[0], `meshBytes: verts[${i}][0]`);
      assertInt16(v[1], `meshBytes: verts[${i}][1]`);
      assertInt16(v[2], `meshBytes: verts[${i}][2]`);
      dv.setInt16(p, v[0], true);
      dv.setInt16(p + 2, v[1], true);
      dv.setInt16(p + 4, v[2], true);
      dv.setInt16(p + 6, 0, true);
      p += 8;
    }

    for (let gi = 0; gi < normGroups.length; gi++) {
      const [col, ns] = normGroups[gi];
      out.set(col, p);
      dv.setInt32(p + 4, ns.length, true);
      p += 8;
      for (let i = 0; i < ns.length; i++) {
        const n = ns[i];
        if (!n || n.length !== 3) {
          throw new Error(`meshBytes: normal_groups[${gi}][1][${i}] must be a 3-element int16 array`);
        }
        assertInt16(n[0], `meshBytes: normal_groups[${gi}][1][${i}][0]`);
        assertInt16(n[1], `meshBytes: normal_groups[${gi}][1][${i}][1]`);
        assertInt16(n[2], `meshBytes: normal_groups[${gi}][1][${i}][2]`);
        dv.setInt16(p, n[0], true);
        dv.setInt16(p + 2, n[1], true);
        dv.setInt16(p + 4, n[2], true);
        dv.setInt16(p + 6, 0, true);
        p += 8;
      }
    }

    for (let i = 0; i < m.copy_out.length; i++) {
      assertUint32(m.copy_out[i], `meshBytes: copy_out[${i}]`);
      dv.setUint32(p, m.copy_out[i], true);
      p += 4;
    }

    for (let i = 0; i < m.copy_in.length; i++) {
      assertUint32(m.copy_in[i], `meshBytes: copy_in[${i}]`);
      dv.setUint32(p, m.copy_in[i], true);
      p += 4;
    }

    for (let k = 0; k < 32; k++) {
      const recs = primLists[k];
      for (let i = 0; i < recs.length; i++) {
        out.set(recs[i], p);
        p += recs[i].length;
      }
    }

    return out;
  }

  function hasMesh(meshes, i) {
    if (meshes instanceof Map) return meshes.has(i);
    return Object.prototype.hasOwnProperty.call(meshes, i);
  }

  function getMesh(meshes, i) {
    if (meshes instanceof Map) return meshes.get(i);
    return Object.prototype.hasOwnProperty.call(meshes, i) ? meshes[i] : undefined;
  }

  function modelBytes(model, nodes, order, spans, meshes) {
    const bytes = toUint8Array(model, 'modelBytes');
    if (!Array.isArray(nodes)) throw new Error('modelBytes: nodes must be an array');
    if (!Array.isArray(order)) throw new Error('modelBytes: order must be an array');
    if (!Array.isArray(spans)) throw new Error('modelBytes: spans must be an array');
    if (!meshes || typeof meshes !== 'object') {
      throw new Error('modelBytes: meshes must be an object or Map');
    }
    const headerLen = 4 + 16 * nodes.length;
    if (headerLen > bytes.length) {
      throw new Error(`modelBytes: header length ${headerLen} exceeds model length ${bytes.length}`);
    }

    const chunks = [bytes.subarray(0, headerLen)];
    let totalLen = headerLen;
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const span = spans[i];
      if (!Array.isArray(span) || span.length !== 2) {
        throw new Error(`modelBytes: missing or invalid span for node ${i}`);
      }
      const [s, e] = span;
      if (!isIntInRange(s, 0, bytes.length) || !isIntInRange(e, s, bytes.length)) {
        throw new Error(`modelBytes: span [${s}, ${e}] for node ${i} out of bounds [0, ${bytes.length}]`);
      }
      if (hasMesh(meshes, i)) {
        if (e - s < 40) {
          throw new Error(`modelBytes: span [${s}, ${e}] for node ${i} shorter than 40-byte transform`);
        }
        const mb = meshBytes(getMesh(meshes, i));
        const xf = bytes.subarray(e - 40, e);
        chunks.push(mb, xf);
        totalLen += mb.length + 40;
      } else {
        const raw = bytes.subarray(s, e);
        chunks.push(raw);
        totalLen += raw.length;
      }
    }

    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    return out;
  }

  // ---------------------------------------------------------------- run-time memory
  function align4(n) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
      throw new Error(`align4: expected non-negative integer, got ${n}`);
    }
    return n + ((4 - (n % 4)) & 3);
  }

  function characterOf(e) {
    if (typeof e !== 'number' || !Number.isInteger(e)) return null;
    const base = e >= 195 ? e - 72 : e;
    const idx = MODEL_ROWS.indexOf(base);
    return idx >= 0 ? idx : null;
  }

  function rootNodes(nodes) {
    if (!Array.isArray(nodes) || nodes.length === 0) {
      throw new Error('rootNodes: nodes must be a non-empty array');
    }
    const out = [];
    const seen = new Set();
    let r = 0;
    while (r >= 0) {
      if (!isIntInRange(r, 0, nodes.length - 1)) {
        throw new Error(`rootNodes: root index ${r} out of range [0, ${nodes.length})`);
      }
      if (seen.has(r)) {
        throw new Error(`rootNodes: node ${r} visited twice in root chain`);
      }
      seen.add(r);
      const nd = nodes[r];
      if (!nd || typeof nd !== 'object' || !Number.isInteger(nd.d)) {
        throw new Error(`rootNodes: node ${r} missing integer link d`);
      }
      out.push(r);
      r = nd.d;
    }
    if (r !== -1) {
      throw new Error(`rootNodes: root index ${r} out of range [0, ${nodes.length})`);
    }
    return out;
  }

  function packets(modelBytes, roots) {
    const bytes = toUint8Array(modelBytes, 'packets');
    const dv = dataViewOf(bytes);
    const {nodes} = parseModel(bytes);

    function one(i) {
      const nd = nodes[i];
      if (nd.type === 1 || nd.type === 2) {
        let src = nd;
        if (nd.type === 2) {
          if (!Number.isInteger(nd.ref)) {
            throw new Error(`packets: type-2 node ${i} missing integer ref`);
          }
          const target = i + nd.ref;
          if (!isIntInRange(target, 0, nodes.length - 1)) {
            throw new Error(`packets: type-2 node ${i} ref ${nd.ref} targets out-of-range node ${target}`);
          }
          src = nodes[target];
          if (!src || !src.mesh || !src.mesh.prims) {
            throw new Error(`packets: type-2 node ${i} targets node ${target} which has no mesh`);
          }
        }
        if (!src.mesh || !src.mesh.prims || typeof src.mesh.prims !== 'object') {
          throw new Error(`packets: mesh for node ${i} missing prims`);
        }
        let sum = 0;
        for (const [k, recs] of primEntries(src.mesh.prims)) {
          if (!isIntInRange(k, 0, 31)) {
            throw new Error(`packets: primitive type ${k} out of range 0..31`);
          }
          if (!Array.isArray(recs)) {
            throw new Error(`packets: prims[${k}] for node ${i} must be an array`);
          }
          sum += PACKET[k] * recs.length;
        }
        return sum;
      }
      if (nd.type === 4) {
        if (!nd.mesh || !isIntInRange(nd.mesh.off, 0, bytes.length - 0x18)) {
          throw new Error(`packets: type-4 node ${i} offset out of bounds`);
        }
        const tris = dv.getInt16(nd.mesh.off + 0x14, true);
        const quads = dv.getInt16(nd.mesh.off + 0x16, true);
        if (tris < 0 || quads < 0) {
          throw new Error(`packets: type-4 node ${i} has negative counts (${tris}, ${quads})`);
        }
        return 0x14 * tris + 0x18 * quads;
      }
      return 0;
    }

    function tree(start) {
      const seen = new Set();
      let sum = 0;
      const stack = [start];
      while (stack.length > 0) {
        const i = stack.pop();
        if (i === -1) continue;
        if (!isIntInRange(i, 0, nodes.length - 1)) {
          throw new Error(`packets: node index ${i} out of range [0, ${nodes.length})`);
        }
        if (seen.has(i)) {
          throw new Error(`packets: node ${i} visited twice in tree`);
        }
        seen.add(i);
        sum += one(i);
        stack.push(nodes[i].c);
        stack.push(nodes[i].b);
      }
      return sum;
    }

    let rootList;
    if (roots === undefined || roots === null) {
      rootList = rootNodes(nodes);
    } else {
      if (!Array.isArray(roots)) {
        throw new Error('packets: roots must be an array of node indices');
      }
      rootList = roots;
    }

    let total = 0;
    for (let ri = 0; ri < rootList.length; ri++) {
      const r = rootList[ri];
      if (!isIntInRange(r, 0, nodes.length - 1)) {
        throw new Error(`packets: root index ${r} out of range [0, ${nodes.length})`);
      }
      total += tree(r);
    }
    return total;
  }

  function runtimeBytes(children, cid) {
    if (!Array.isArray(children) || children.length < 2) {
      throw new Error('runtimeBytes: expected at least 2 child buffers');
    }
    if (!KNOWN_IDS.has(cid)) {
      throw new Error(`character id ${cid} is unknown: its memory use cannot be computed`);
    }
    const clipBuf = toUint8Array(children[1], 'runtimeBytes: children[1]');
    const clipDv = dataViewOf(clipBuf);
    let clips = 0;
    let at = 0;
    while (true) {
      if (at + 4 > clipBuf.length) {
        throw new Error(`runtimeBytes: truncated clip header at offset ${at} (length ${clipBuf.length})`);
      }
      const sz = clipDv.getUint32(at, true);
      if (sz === 0) break;
      if (at + 4 + sz > clipBuf.length) {
        throw new Error(`runtimeBytes: clip ${clips} size ${sz} at offset ${at} exceeds buffer length ${clipBuf.length}`);
      }
      at += 4 + sz;
      clips++;
    }

    function dancer(modelBuf, label) {
      const mb = toUint8Array(modelBuf, label);
      if (mb.length < 4) {
        throw new Error(`${label}: model buffer too short (${mb.length} bytes)`);
      }
      const n = dataViewOf(mb).getInt32(0, true);
      if (n <= 0) {
        throw new Error(`${label}: invalid node count ${n}`);
      }
      return 0x1728 + 0xb0 * n + 8 * clips + align4(2 * clips) + 2 * packets(mb);
    }

    const shadows = 2 * 0xc8;
    let total = dancer(children[0], 'runtimeBytes: children[0]') + shadows;
    let child = 2;
    if (PAIRS.includes(cid)) {
      if (child >= children.length) {
        throw new Error(`runtimeBytes: character ${cid} requires second dancer child at index ${child}`);
      }
      total += dancer(children[child], `runtimeBytes: children[${child}]`) + shadows;
      child += 1;
    }
    const copies = Object.prototype.hasOwnProperty.call(PROP_OBJECTS, cid) ? PROP_OBJECTS[cid] : 0;
    if (copies) {
      if (child >= children.length) {
        throw new Error(`runtimeBytes: character ${cid} requires prop model child at index ${child}`);
      }
      const model = toUint8Array(children[child], `runtimeBytes: children[${child}]`);
      const {nodes} = parseModel(model);
      let roots = rootNodes(nodes);
      if (copies === 2) {
        roots = [0].concat(roots);
      }
      total += copies * nodes.length * (0xb0 + 32) + 2 * packets(model, roots);
    }
    return total;
  }

  function memoryUse(modelEntry, cid) {
    const bytes = toUint8Array(modelEntry, 'memoryUse');
    return align4(bytes.length) + runtimeBytes(kids(bytes), cid);
  }

  // ---------------------------------------------------------------- primitive bitfields
  function fld(r, f) {
    const bytes = toUint8Array(r, 'fld');
    if (!f || typeof f.length !== 'number' || f.length < 2) {
      throw new Error('fld: field descriptor must be [offset, shift]');
    }
    const off = f[0];
    const shift = f[1];
    if (!isIntInRange(off, 0, bytes.length - 4)) {
      throw new Error(`fld: offset ${off} out of bounds for ${bytes.length}-byte record`);
    }
    if (!isIntInRange(shift, 0, 31)) {
      throw new Error(`fld: shift ${shift} out of range [0, 31]`);
    }
    const dv = dataViewOf(bytes);
    return (dv.getUint32(off, true) >>> shift) & 0xff;
  }

  function nfield(r, f) {
    const bytes = toUint8Array(r, 'nfield');
    if (!f || typeof f.length !== 'number' || f.length < 3) {
      throw new Error('nfield: field descriptor must be [tag, offset, shift]');
    }
    const off = f[1];
    const shift = f[2];
    if (!isIntInRange(off, 0, bytes.length - 4)) {
      throw new Error(`nfield: offset ${off} out of bounds for ${bytes.length}-byte record`);
    }
    if (!isIntInRange(shift, 0, 31)) {
      throw new Error(`nfield: shift ${shift} out of range [0, 31]`);
    }
    const dv = dataViewOf(bytes);
    return (dv.getUint32(off, true) >>> shift) & 0xffff;
  }

  function setNfield(r, f, v) {
    if (!(r instanceof Uint8Array)) {
      throw new Error('setNfield: record must be a writable Uint8Array');
    }
    if (!f || typeof f.length !== 'number' || f.length < 3) {
      throw new Error('setNfield: field descriptor must be [tag, offset, shift]');
    }
    const off = f[1];
    const shift = f[2];
    if (!isIntInRange(off, 0, r.length - 4)) {
      throw new Error(`setNfield: offset ${off} out of bounds for ${r.length}-byte record`);
    }
    if (!isIntInRange(shift, 0, 31)) {
      throw new Error(`setNfield: shift ${shift} out of range [0, 31]`);
    }
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      throw new Error(`setNfield: value must be an integer, got ${v}`);
    }
    const masked = v & 0xffff;
    if (shift > 16 && (masked >>> (32 - shift)) !== 0) {
      throw new Error(`setNfield: value ${v} shifted by ${shift} overflows 32-bit word`);
    }
    const dv = dataViewOf(r);
    const w = dv.getUint32(off, true);
    const next = ((w & ~(0xffff << shift)) | (masked << shift)) >>> 0;
    dv.setUint32(off, next, true);
    return r;
  }

  // ---------------------------------------------------------------- geometry helpers
  function quantizeNormal(v) {
    const [x0, x1, x2] = readVec3(v, 'quantizeNormal');
    const l = Math.sqrt(x0 * x0 + x1 * x1 + x2 * x2);
    const nx = l ? x0 / l : 0.0;
    const ny = l ? x1 / l : 1.0;
    const nz = l ? x2 / l : 0.0;
    const q0 = Math.max(-4096, Math.min(4096, roundHalfToEven(nx * 4096)));
    const q1 = Math.max(-4096, Math.min(4096, roundHalfToEven(ny * 4096)));
    const q2 = Math.max(-4096, Math.min(4096, roundHalfToEven(nz * 4096)));
    return [q0, q1, q2];
  }

  function faceNormal(cs) {
    if (!cs || typeof cs.length !== 'number' || cs.length < 3) {
      throw new Error('faceNormal: expected at least 3 corners');
    }
    const p0 = readVec3(cs[0] && cs[0][0], 'faceNormal: corner 0 position');
    const p1 = readVec3(cs[1] && cs[1][0], 'faceNormal: corner 1 position');
    const p2 = readVec3(cs[2] && cs[2][0], 'faceNormal: corner 2 position');
    const ax = p2[0] - p0[0];
    const ay = p2[1] - p0[1];
    const az = p2[2] - p0[2];
    const bx = p1[0] - p0[0];
    const by = p1[1] - p0[1];
    const bz = p1[2] - p0[2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const denom = l || 1;
    return [nx / denom, ny / denom, nz / denom];
  }

  function facingShare(q) {
    if (!q || typeof q.length !== 'number' || q.length < 4) {
      throw new Error('facingShare: expected 4 corners');
    }
    const p0 = readVec3(q[0] && q[0][0], 'facingShare: corner 0 position');
    const p1 = readVec3(q[1] && q[1][0], 'facingShare: corner 1 position');
    const p2 = readVec3(q[2] && q[2][0], 'facingShare: corner 2 position');
    const p3 = readVec3(q[3] && q[3][0], 'facingShare: corner 3 position');
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    const cx = p3[0] - p1[0], cy = p3[1] - p1[1], cz = p3[2] - p1[2];
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
    const nx = (ay * bz - az * by) + (cy * dz - cz * dy);
    const ny = (az * bx - ax * bz) + (cz * dx - cx * dz);
    const nz = (ax * by - ay * bx) + (cx * dy - cy * dx);
    const ex = p3[0] - p0[0], ey = p3[1] - p0[1], ez = p3[2] - p0[2];
    const tx = ey * bz - ez * by;
    const ty = ez * bx - ex * bz;
    const tz = ex * by - ey * bx;
    const nn = nx * nx + ny * ny + nz * nz;
    return (tx * nx + ty * ny + tz * nz) / (nn > 1e-9 ? nn : 1e-9);
  }

  function cornerKeyStr(c) {
    const p = readVec3(c[0], 'pairQuads: corner position');
    const rx = roundHalfToEven(p[0]);
    const ry = roundHalfToEven(p[1]);
    const rz = roundHalfToEven(p[2]);
    const uv = c[4];
    if (uv === null || uv === undefined) {
      return `${rx},${ry},${rz}|N`;
    }
    if (typeof uv.length !== 'number' || uv.length < 2) {
      throw new Error('pairQuads: corner UV must be null/undefined or [u, v]');
    }
    const u = Number(uv[0]);
    const v = Number(uv[1]);
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      throw new Error('pairQuads: corner UV components must be finite numbers');
    }
    return `${rx},${ry},${rz}|U:${u},${v}`;
  }

  function edgeKeyStr(k1, k2) {
    if (k1 === k2) return k1;
    return k1 < k2 ? `${k1}#${k2}` : `${k2}#${k1}`;
  }

  function pairQuads(faces) {
    if (!Array.isArray(faces)) {
      throw new Error('pairQuads: expected an array of faces');
    }
    const tris = new Array(faces.length);
    const keys = new Array(faces.length);
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      if (!f || typeof f !== 'object' || typeof f.mat !== 'string' || !Array.isArray(f.corners) || f.corners.length !== 3) {
        throw new Error(`pairQuads: face ${fi} must have string mat and 3 corners`);
      }
      const tri = new Array(3);
      const triKeys = new Array(3);
      for (let ci = 0; ci < 3; ci++) {
        const c = f.corners[ci];
        if (!Array.isArray(c) || c.length < 5) {
          throw new Error(`pairQuads: face ${fi} corner ${ci} must be a 5-element array`);
        }
        triKeys[ci] = cornerKeyStr(c);
        tri[ci] = [c[0], c[1], c[2], c[3], c[4], null, f.mat];
      }
      tris[fi] = tri;
      keys[fi] = triKeys;
    }

    const edges = new Map();
    for (let ti = 0; ti < tris.length; ti++) {
      const tk = keys[ti];
      for (let a = 0; a < 3; a++) {
        const ek = edgeKeyStr(tk[a], tk[(a + 1) % 3]);
        let list = edges.get(ek);
        if (!list) {
          list = [];
          edges.set(ek, list);
        }
        list.push([ti, a]);
      }
    }

    const partners = new Array(tris.length);
    for (let ti = 0; ti < tris.length; ti++) partners[ti] = new Map();
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      const tk = keys[ti];
      for (let a = 0; a < 3; a++) {
        const ek = edgeKeyStr(tk[a], tk[(a + 1) % 3]);
        const list = edges.get(ek);
        for (let li = 0; li < list.length; li++) {
          const [tj, b] = list[li];
          const u = tris[tj];
          if (tj === ti || partners[ti].has(tj) || u[0][6] !== t[0][6]) continue;
          const bone = t[0][1];
          if (t[1][1] !== bone || t[2][1] !== bone || u[0][1] !== bone || u[1][1] !== bone || u[2][1] !== bone) {
            continue;
          }
          const uk = keys[tj];
          const v0 = t[(a + 2) % 3];
          const v1 = t[a];
          const v2 = t[(a + 1) % 3];
          const kv1 = tk[a];
          const kv2 = tk[(a + 1) % 3];
          if (uk[b] !== kv2 || uk[(b + 1) % 3] !== kv1) continue;
          let quad = [v0, v1, v2, u[(b + 2) % 3]];
          if (!(facingShare(quad) >= 0.5)) quad = quad.slice().reverse();
          const [q0, q1, q2, q3] = quad;
          const n1 = faceNormal([q0, q1, q2]);
          const n2 = faceNormal([q1, q3, q2]);
          const tested = faceNormal([q0, q3, q2]);
          const d12 = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
          const d1t = n1[0] * tested[0] + n1[1] * tested[1] + n1[2] * tested[2];
          const d2t = n2[0] * tested[0] + n2[1] * tested[1] + n2[2] * tested[2];
          if (Math.min(d12, d1t, d2t) < 0.90) continue;
          partners[ti].set(tj, quad);
        }
      }
    }

    const left = new Set();
    for (let i = 0; i < tris.length; i++) left.add(i);
    const free = i => {
      let n = 0;
      for (const j of partners[i].keys()) if (left.has(j)) n++;
      return n;
    };
    const out = [];
    while (left.size > 0) {
      let ti = -1;
      let bestF = Infinity;
      for (const i of left) {
        const fi = free(i) || 9;
        if (fi < bestF || (fi === bestF && i < ti)) {
          bestF = fi;
          ti = i;
        }
      }
      left.delete(ti);
      let tj = -1;
      let bestM = Infinity;
      for (const j of partners[ti].keys()) {
        if (!left.has(j)) continue;
        const fj = free(j);
        if (fj < bestM || (fj === bestM && j < tj)) {
          bestM = fj;
          tj = j;
        }
      }
      if (tj >= 0) {
        left.delete(tj);
        out.push(partners[ti].get(tj));
      } else {
        out.push(tris[ti].slice());
      }
    }
    return out;
  }

  return {
    PRIM_SIZE,
    PACKET,
    MODEL_ROWS,
    PAIRS,
    PROP_OBJECTS,
    KNOWN_IDS,
    roundHalfToEven,
    kids,
    dfs,
    toc,
    entry,
    parseMesh1,
    parse_mesh1: parseMesh1,
    parseModel,
    parse_model: parseModel,
    nodeSpans,
    node_spans: nodeSpans,
    meshBytes,
    mesh_bytes: meshBytes,
    modelBytes,
    model_bytes: modelBytes,
    align4,
    characterOf,
    character_of: characterOf,
    rootNodes,
    root_nodes: rootNodes,
    packets,
    runtimeBytes,
    runtime_bytes: runtimeBytes,
    memoryUse,
    memory_use: memoryUse,
    fld,
    nfield,
    setNfield,
    set_nfield: setNfield,
    quantizeNormal,
    quantize_normal: quantizeNormal,
    faceNormal,
    face_normal: faceNormal,
    facingShare,
    facing_share: facingShare,
    pairQuads,
    pair_quads: pairQuads,
  };
});
