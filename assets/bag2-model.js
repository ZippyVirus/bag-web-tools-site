/* New CE web tooling ported from israelocker's BAG2JP move viewer (model_codec.py). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2Model = api;
})(globalThis, function () {
  'use strict';

  // Header word, words per triangle, words per quad.
  const PRIMITIVE_LAYOUT = [
    [0x2b, 2, 2], [0x2c, 4, 4], [0x2d, 5, 6], [0x2e, 3, 3], [0x2f, 6, 8],
    [0x30, 4, 5], [0x31, 5, 6], [0x32, 4, 5], [0x33, 2, 2], [0x34, 2, 2],
    [0x35, 3, 4], [0x36, 2, 2], [0x37, 4, 5], [0x38, 6, 8], [0x39, 6, 8],
    [0x3a, 4, 5],
  ];
  const UNSUPPORTED_KINDS = new Set([0x34, 0x36, 0x37, 0x39, 0x3a]);
  const TWO_PASS_KINDS = new Set([0x2f, 0x31, 0x32, 0x39]);
  const low = word => word & 0xffff;
  const high = word => word >>> 16;
  const rgb = word => [word & 255, (word >>> 8) & 255, (word >>> 16) & 255];
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  function decodePrimitive(data, pos, kind, quad, allPrimitives) {
    const d = data.getUint8(pos);
    const a = data.getUint8(pos + 1);
    const b = data.getUint8(pos + 2);
    const c = data.getUint8(pos + 3);
    const vertices = quad ? [c, d, b, a] : [a, b, c];
    const primitive = {
      kind, quad, vertices, colors: [], uvs: null, textureSlot: null,
      clutRow: 0, semiTransparency: 0, rgb: null, vertexRgb: null, baseColors: null,
    };
    if (allPrimitives) primitive.twoPass = TWO_PASS_KINDS.has(kind);
    const word = i => data.getUint32(pos + i * 4, true);
    const flat = color => Array(vertices.length).fill(color);
    const gouraud = (first, second) => quad
      ? [low(first), high(second), high(first), low(second)]
      : [low(first), high(first), low(second)];
    const texture = (uvOffsets, slotOffset) => {
      primitive.uvs = uvOffsets.map(i => [data.getUint8(pos + i), data.getUint8(pos + i + 1)]);
      const slot = data.getUint8(pos + slotOffset);
      primitive.textureSlot = slot & 31;
      primitive.semiTransparency = slot >>> 5;
      primitive.clutRow = data.getUint8(pos + slotOffset + 1);
    };

    switch (kind) {
      case 0x2b:
      case 0x34:
        primitive.colors = flat(low(word(1)));
        if (kind === 0x34) primitive.semiTransparency = 1;
        break;
      case 0x2c:
        primitive.colors = flat(low(word(1)));
        texture(quad ? [6, 12, 8, 10] : [8, 10, 12], 14);
        break;
      case 0x2d:
      case 0x31:
        primitive.colors = gouraud(word(1), word(2));
        if (kind === 0x31) primitive.baseColors = primitive.colors.slice();
        texture(quad ? [12, 18, 14, 16] : [12, 14, 16], quad ? 20 : 18);
        break;
      case 0x2e:
      case 0x35:
        primitive.colors = gouraud(word(1), word(2));
        if (kind === 0x35) primitive.semiTransparency = quad ? low(word(3)) : high(word(2));
        break;
      case 0x2f:
        primitive.baseColors = gouraud(word(1), word(2));
        primitive.colors = quad ? gouraud(word(3), word(4)) : [high(word(2)), low(word(3)), high(word(3))];
        texture(quad ? [20, 26, 22, 24] : [16, 18, 20], quad ? 28 : 22);
        break;
      case 0x30:
      case 0x32:
        primitive.colors = flat(kind === 0x30 ? 0 : low(word(1)));
        if (kind === 0x30) primitive.rgb = rgb(word(1));
        else if (allPrimitives) {
          // Low half: the untextured base; high half: the textured polygon on top.
          primitive.baseColors = primitive.colors;
          primitive.colors = flat(high(word(1)));
        }
        texture(quad ? [8, 14, 10, 12] : [8, 10, 12], quad ? 16 : 14);
        break;
      case 0x33:
      case 0x36:
        primitive.colors = flat(0);
        primitive.vertexRgb = vertices.map(() => rgb(word(1)));
        if (kind === 0x36) primitive.semiTransparency = 1;
        break;
      case 0x37:
      case 0x38:
      case 0x39:
      case 0x3a:
        primitive.colors = flat(0);
        primitive.vertexRgb = (quad ? [1, 4, 2, 3] : [3, 2, 1]).map(i => rgb(word(i)));
        if (kind === 0x38 || kind === 0x39) {
          texture(quad ? [20, 26, 22, 24] : [16, 18, 20], quad ? 28 : 22);
        } else if (kind === 0x3a) {
          primitive.semiTransparency = 1;
        }
        break;
    }
    return primitive;
  }

  function parseMesh(data, start, allPrimitives = false) {
    const header = i => data.getUint32(start + i * 4, true);
    let pos = start + 0x48 * 4;
    function vectors(count) {
      if (pos + count * 8 > data.byteLength) throw Error('Truncated mesh vectors');
      const result = new Int32Array(count * 3);
      for (let i = 0; i < count; i++, pos += 8) {
        for (let j = 0; j < 3; j++) result[i * 3 + j] = data.getInt16(pos + j * 2, true);
      }
      return result;
    }
    function pairs(count, unpack) {
      if (pos + count * 4 > data.byteLength) throw Error('Truncated mesh slot table');
      return Array.from({length: count}, () => {
        const pair = unpack(data.getUint32(pos, true));
        pos += 4;
        return pair;
      });
    }

    const vertexCount = header(0x25);
    const vertices = vectors(vertexCount);
    const colorBase = header(0x26);
    const groups = [];
    const litGroups = header(0x27);
    const groupCount = litGroups + header(0x28);
    for (let i = 0; i < groupCount; i++) {
      const color = data.getUint32(pos, true);
      const count = data.getUint32(pos + 4, true);
      pos += 8;
      groups.push({color: rgb(color), normals: vectors(count), specular: i < litGroups ? null : color >>> 24});
    }
    const exports = pairs(header(0x29), word => [word & 255, high(word)]);
    const imports = pairs(header(0x2a), word => [low(word), high(word)]);
    const primitives = [];
    const unsupported = {};
    for (const [kind, triWords, quadWords] of PRIMITIVE_LAYOUT) {
      const hex = `0x${kind.toString(16)}`;
      for (const [quad, words] of [[false, triWords], [true, quadWords]]) {
        const count = data.getInt16(start + kind * 4 + (quad ? 2 : 0), true);
        for (let i = 0; i < count; i++, pos += words * 4) {
          if (!allPrimitives && UNSUPPORTED_KINDS.has(kind)) unsupported[hex] = (unsupported[hex] ?? 0) + 1;
          else primitives.push(decodePrimitive(data, pos, kind, quad, allPrimitives));
        }
      }
    }
    return [{vertices, vertexCount, colorBase, groups, exports, imports, primitives, unsupported}, pos];
  }

  function walk(links, roots) {
    const order = [];
    const seen = new Set();
    for (const root of roots) {
      const pending = [root];
      while (pending.length) {
        const n = pending.pop();
        if (n < 0) continue;
        if (seen.has(n)) throw Error('Cyclic or shared model node');
        seen.add(n);
        order.push(n);
        pending.push(links[n][2], links[n][1]);
      }
    }
    if (order.length !== links.length) throw Error('Unreachable model nodes');
    return order;
  }

  function parseModel(bytes, {allowZeroPadding = false, allPrimitives = false} = {}) {
    const data = view(bytes);
    const count = data.getUint32(0, true);
    let pos = 4 + 16 * count;
    if (!count || pos > bytes.length) throw Error('Invalid model node count');
    const links = Array.from({length: count}, (_, n) =>
      Array.from({length: 4}, (_, i) => data.getInt32(4 + n * 16 + i * 4, true)));
    if (links.some(row => row.some(link => link < -1 || link >= count))) {
      throw Error('Model link outside node table');
    }
    const roots = [];
    const seen = new Set();
    for (let root = 0; root !== -1; root = links[root][3]) {
      if (seen.has(root)) throw Error('Cyclic model roots');
      seen.add(root);
      roots.push(root);
    }
    const nodes = new Array(count);
    for (const index of walk(links, roots)) {
      const kind = data.getUint32(pos, true);
      let mesh = null;
      let instanceOf = null;
      let points = null;
      switch (kind) {
        case 0: pos += 4; break;
        case 1: [mesh, pos] = parseMesh(data, pos, allPrimitives); break;
        case 2:
          instanceOf = index + data.getInt32(pos + 4, true);
          pos += 8;
          break;
        case 3: {   // a bare list of points, no polygons
          const pointCount = data.getUint32(pos + 8, true);
          pos += 12;
          if (pos + pointCount * 8 > bytes.length) throw Error('Truncated point list');
          points = Array.from({length: pointCount}, (_, i) =>
            [0, 2, 4].map(j => data.getInt16(pos + i * 8 + j, true)));
          pos += pointCount * 8;
          break;
        }
        case 4: {
          const count = data.getUint32(pos + 16, true);
          const lo = data.getInt16(pos + 20, true);
          const hi = data.getInt16(pos + 22, true);
          pos += (0x13 + count * 2 + lo * 2 + hi * 2) * 4;
          break;
        }
        default: throw Error(`Node ${index}: unknown type ${kind}`);
      }
      const restAngles = [0, 2, 4].map(i => data.getInt16(pos + i, true));
      const scale = [8, 12, 16].map(i => data.getInt32(pos + i, true));
      const translation = [24, 28, 32].map(i => data.getInt32(pos + i, true));
      if (pos + 40 > bytes.length) throw Error('Truncated node transform');
      nodes[index] = {index, links: links[index], kind, restAngles, scale, translation, mesh, instanceOf};
      if (points) nodes[index].points = points;
      pos += 40;
    }
    if (pos !== bytes.length &&
        !(allowZeroPadding && pos < bytes.length && !bytes.subarray(pos).some(Boolean))) {
      throw Error(`Model parse ended at ${pos}, file has ${bytes.length} bytes`);
    }
    return {nodes, roots, walk() { return walk(nodes.map(node => node.links), roots); }};
  }

  function parseTim(bytes) {
    const data = view(bytes);
    const magic = data.getUint32(0, true);
    const flags = data.getUint32(4, true);
    if (magic !== 0x10 || !(flags & 8) || (flags & 3) > 1) {
      throw Error('Only 4/8-bit TIMs with CLUT are supported');
    }
    const bpp = (flags & 3) === 0 ? 4 : 8;
    const clutOrigin = [data.getUint16(12, true), data.getUint16(14, true)];
    const clutEntries = data.getUint16(16, true);
    const clutRows = data.getUint16(18, true);
    const clutLength = clutRows * clutEntries;
    if (20 + clutLength * 2 > bytes.length) throw Error('Truncated TIM CLUT');
    const clut = new Uint16Array(clutLength);
    for (let i = 0; i < clut.length; i++) clut[i] = data.getUint16(20 + i * 2, true);
    const image = 8 + data.getUint32(8, true);
    const imageOrigin = [data.getUint16(image + 4, true), data.getUint16(image + 6, true)];
    const widthWords = data.getUint16(image + 8, true);
    const height = data.getUint16(image + 10, true);
    const width = widthWords * (16 / bpp);
    const start = image + 12;
    const end = start + widthWords * height * 2;
    if (end > bytes.length) throw Error('Truncated TIM pixels');
    const raw = bytes.subarray(start, end);
    const pixels = new Uint8Array(width * height);
    if (bpp === 4) {
      for (let i = 0; i < raw.length; i++) {
        pixels[i * 2] = raw[i] & 15;
        pixels[i * 2 + 1] = raw[i] >>> 4;
      }
    } else {
      pixels.set(raw);
    }
    return {bpp, width, height, pixels, clut, clutRows, clutEntries, clutOrigin, imageOrigin};
  }

  function clutToRgba(clutRow) {
    const rgba = new Uint8Array(clutRow.length * 4);
    for (let i = 0; i < clutRow.length; i++) {
      const color = clutRow[i];
      rgba[i * 4] = Math.floor((color & 31) * 255 / 31);
      rgba[i * 4 + 1] = Math.floor(((color >>> 5) & 31) * 255 / 31);
      rgba[i * 4 + 2] = Math.floor(((color >>> 10) & 31) * 255 / 31);
      rgba[i * 4 + 3] = color === 0 ? 0 : 255;
    }
    return rgba;
  }

  // Shared effect pages split their image and some of its palettes into separate TIMs.
  function withTimPalette(image, palette) {
    if (image.bpp !== palette.bpp || image.clutEntries !== palette.clutEntries || !image.width || !palette.clutRows) {
      throw Error('Incompatible TIM image and palette');
    }
    const {clut, clutRows, clutOrigin} = palette;
    return {...image, clut, clutRows, clutOrigin};
  }

  function timRgba(tim, clutRow = 0) {
    let row = Math.min(clutRow, tim.clutRows - 1);
    if (row < 0) row += tim.clutRows;
    if (!Number.isInteger(row) || row < 0 || row >= tim.clutRows) throw Error('Invalid TIM CLUT row');
    const start = row * tim.clutEntries;
    const palette = clutToRgba(tim.clut.subarray(start, start + tim.clutEntries));
    const rgba = new Uint8ClampedArray(tim.pixels.length * 4);
    for (let i = 0; i < tim.pixels.length; i++) {
      const color = tim.pixels[i] * 4;
      if (color >= palette.length) throw Error('TIM pixel outside CLUT');
      for (let j = 0; j < 4; j++) rgba[i * 4 + j] = palette[color + j];
    }
    return rgba;
  }

  function loadCharacter(modelU8, motionBankU8, timU8List) {
    // Like the desktop loader, discard the shared shadow/effect sheet.
    return {
      model: parseModel(modelU8, {allowZeroPadding: true}),
      motionBank: motionBankU8,
      tims: timU8List.slice(1).map(parseTim),
    };
  }

  return {parseModel, parseTim, withTimPalette, clutToRgba, timRgba, loadCharacter};
});
