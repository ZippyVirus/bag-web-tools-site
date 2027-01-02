/*
 * Bust a Groove 2 stages as .glb files (DOM-free, read only).
 *
 * BAG2StageMesh reads the stage, the same reader the Stage Editor draws with. This file only places the result where
 * a dancer .glb stands (feet at 0, same size, Y up) and writes it. The game's light is already in the corner colours,
 * so the materials are "unlit": a viewer shows them without a lamp of its own.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StageExport = api;
})(globalThis, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before stage-export.js)`);
  }

  // The game draws an original stage at 1024 of 4096 and most dancers at 85 of 4096; a stage from the first game at
  // 1536 and its dancers at 132. The build stores the size of each added stage; not every one is from the first game.
  // A dancer .glb has one unit per 25,000 model units.
  const ORIGINAL = { stageScale: 1024 / 4096, dancer: 85 };
  const ADDED = { stageScale: 1536 / 4096, dancer: 132 };
  function sizeOf(stage) {
    if (!isAdded(stage) || stage.size === ORIGINAL.stageScale * 4096) return ORIGINAL;
    return stage.size ? { stageScale: stage.size / 4096, dancer: ADDED.dancer } : ADDED;
  }
  // Stage units in one .glb unit.
  const unitSize = size => dep('CostumeGeometry', './costume-geometry.js').SCALE * size.dancer / 4096;

  const LAYER_GAP = 1;      // a picture drawn over a plain face lies this far in front of it (stage units)
  const FLOOR_GAP = 2;      // a floor the game draws behind everything lies this far below the scenery
  const LEVEL_RANGE = 40;   // level scenery this far below 0 still counts as lying on such a floor
  const STEPS_RANGE = 400;  // steps and edges of a stage with its own ground reach at most this far below 0
  const BRIGHT_STEP = 8;    // brightened copies of a picture come in steps of 1/8

  /* The Japanese stage programs hold the same light and floor tables as the USA ones, some bytes further on. Each table
     was found by its content (one place only), and the routines that lay out the floors were run from both discs and
     wrote the same tiles. length: size of the program on the Japanese disc; shift: Japanese place - USA place.
     own: tables near the start that moved by another amount [USA address, bytes, shift]. */
  const JP_PROGRAMS = {
    0: { length: 45322, shift: 1144 },
    1: { length: 35112, shift: -92 },
    2: { length: 38063, shift: 536 },
    3: { length: 29006, shift: -232, own: [[0x801db1fc, 3, 0]] },
    4: { length: 49178, shift: 628 },
    5: { length: 37775, shift: 472 },
    6: { length: 30128, shift: -368 },
    7: { length: 37128, shift: -556 },
    8: { length: 37259, shift: -660 },
    9: { length: 33127, shift: 1028, own: [[0x801db218, 32, -12]] },
    10: { length: 32847, shift: 396, own: [[0x801db240, 12, 0]] },
    11: { length: 47072, shift: 960 },
    12: { length: 54795, shift: 960 }
  };
  const PROGRAM_BASE = 0x801db1b8;
  const HEADER_SIZE = 12;

  /* The Japanese program with its tables moved to where the USA program has them. Only the reader of the light and the
     floor uses it. */
  function japaneseProgram(kind, program) {
    const spec = JP_PROGRAMS[kind];
    if (!spec || !(program instanceof Uint8Array) || program.length !== spec.length) {
      throw new Error('This version of the stage is not known, so its light and floor cannot be read.');
    }
    const out = new Uint8Array(program.length - spec.shift);
    if (spec.shift >= 0) out.set(program.subarray(spec.shift));
    else out.set(program, -spec.shift);
    for (const [address, size, shift] of spec.own || []) {
      const at = address - PROGRAM_BASE + HEADER_SIZE;
      out.set(program.subarray(at + shift, at + shift + size), at);
    }
    return out;
  }

  const isAdded = stage => !Number.isInteger(stage.number);

  function cameraMember(stage, children) {
    if (isAdded(stage)) return children.length - 1;
    const known = dep('BAG2StageEvents', './stage-events.js').STAGES[stage.number];
    if (!known) throw new Error('This stage is not known.');
    return known.cameraChild;
  }

  /* stage: an entry of the catalog ({ number, name, row }), children: the members of its row. */
  function read(stage, children, options) {
    const added = isAdded(stage);
    const size = sizeOf(stage);
    const kind = added ? null : stage.number;
    let members = children;
    if (!added && options && options.japanese) {
      members = children.slice();
      members[0] = japaneseProgram(kind, children[0]);
    }
    const StageMesh = dep('BAG2StageMesh', './stage-mesh.js');
    const mesh = StageMesh.build(Object.assign({
      children: members, cameraChild: cameraMember(stage, children), kind, stageScale: size.stageScale
    }, added && dep('Bag1Stage', './bag1-stage.js').readAdded(children[0])));
    if (!mesh.triangleCount) throw new Error('The stage model is empty.');
    if (added && !mesh.floor && !StageMesh.hasGround(mesh)) {
      mesh.warnings.push('This version of the stage is not known, so its dance floor is missing.');
    }
    return { mesh, size, stand: standingPlace(mesh) };
  }

  /* Where the dancers stand, in stage units: { place, turn }. Most stages have them at 0. On four stages a part of the
     stage carries them, so that part is put at 0 instead. */
  function standingPlace(mesh) {
    if (mesh.ride) return mesh.ride;                                    // Tsutomu's terrace, Shorty's wooden stage
    if (mesh.kind === 0 && mesh.objects[0] && mesh.objects[0].bounds) { // Heat's lift: the bottom of the cage
      const cage = mesh.objects[0];
      return { place: [cage.origin[0], cage.bounds.min[1], cage.origin[2]], turn: 0 };
    }
    if (mesh.kind === 8) {                                              // Hiro's dance floor after it has sunk
      const floor = mesh.batches.find(b => b.floor);
      if (floor) return { place: [0, floor.positions[1], 0], turn: 0 };
    }
    return { place: [0, 0, 0], turn: 0 };
  }

  // The way back from BAG2StageMesh.applyFrame.
  function placer(stand) {
    const a = stand.turn * 2 * Math.PI / 4096;
    const c = Math.cos(a), s = Math.sin(a);
    const [px, py, pz] = stand.place;
    return (x, y, z) => {
      const dx = x - px, dz = z - pz;
      return [c * dx - s * dz, y - py, s * dx + c * dz];
    };
  }

  /* Six floors are drawn before everything else, whatever their depth. A .glb has only depth, so such a floor goes a
     little below the lowest level scenery that lies on it. Where the stage model has ground of its own under the dancers
     (the TV studio, the ship's deck), nobody stands on that floor, and it goes below the steps and edges too. */
  function floorDrop(mesh) {
    const StageMesh = dep('BAG2StageMesh', './stage-mesh.js');
    let level = 0, steps = 0;
    for (const b of mesh.batches) {
      if (b.floor) continue;
      const p = b.positions;
      for (let i = 0; i < p.length; i += 9) {
        const lo = Math.min(p[i + 1], p[i + 4], p[i + 7]);
        const hi = Math.max(p[i + 1], p[i + 4], p[i + 7]);
        if (lo >= -STEPS_RANGE) steps = Math.min(steps, lo);
        if (hi - lo <= 2 && lo >= -LEVEL_RANGE && StageMesh.upArea(p, i) > 0) level = Math.min(level, lo);
      }
    }
    return FLOOR_GAP - (StageMesh.hasGround(mesh) ? steps : level);
  }

  /* Some stages hold two faces at exactly the same place, such as a lit and a dark sign. The first one drawn is the one
     to see (as in the Stage Editor), and pictures laid over a face come on top of both. Both stay in the file: this
     says how many steps of LAYER_GAP each triangle comes forward. -> (batch, triangle) => steps */
  function stacking(mesh) {
    const keyOf = (b, t) => {
      const c = [0, 3, 6].map(i => [0, 1, 2].map(a => Math.round(b.positions[t * 9 + i + a] * 4)).join());
      const first = c.indexOf([...c].sort()[0]);                        // same corners in the same turning direction
      return `${c[first]};${c[(first + 1) % 3]};${c[(first + 2) % 3]}`;
    };
    const plain = b => !b.floor && !b.blend && !b.layer;
    const count = new Map(), place = new Map();
    for (const b of mesh.batches) {
      if (!plain(b)) continue;
      const order = [];
      for (let t = 0; t < b.triangleCount; t++) {
        const key = keyOf(b, t);
        order.push(count.get(key) || 0);
        count.set(key, order[t] + 1);
      }
      place.set(b, order);
    }
    return (b, t) => {
      if (b.floor) return b.layer ? 1 : 0;
      const same = count.get(keyOf(b, t)) || 0;
      return plain(b) ? same - 1 - place.get(b)[t] : (b.layer ? Math.max(1, same) : 0);
    };
  }

  function faceNormal(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(n[0], n[1], n[2]);
    return len > 1e-9 ? n.map(v => v / len) : [0, 1, 0];
  }

  // Places inside a triangle where the brightness is tried: the share of each corner.
  const SAMPLES = [
    [0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8], [0.45, 0.45, 0.1], [0.45, 0.1, 0.45], [0.1, 0.45, 0.45], [0.34, 0.33, 0.33]
  ];

  /* The game may draw a picture up to twice as bright as it is stored; a .glb corner colour ends at 1. Such triangles get
     a brightened copy of the picture, and corner colours divided by the same number. Neither can go past white, so the
     number that comes closest to the game's colours inside the triangle is taken, for red, green and blue apart. */
  function brightness(batch, t, picture) {
    const color = (corner, a) => batch.colors[t * 9 + corner * 3 + a];
    const most = [0, 1, 2].map(a => Math.max(color(0, a), color(1, a), color(2, a)));
    if (Math.max(...most) <= 1.004) return [1, 1, 1];
    const samples = [];
    for (const share of SAMPLES) {
      const at = axis => share.reduce((sum, w, k) => sum + w * batch.uvs[(t * 3 + k) * 2 + axis], 0);
      const x = Math.min(picture.width - 1, Math.floor(at(0) * picture.width));
      const y = Math.min(picture.height - 1, Math.floor(at(1) * picture.height));
      const o = (y * picture.width + x) * 4;
      if (picture.rgba[o + 3] >= 128) samples.push({ share, o });
    }
    return most.map((top, a) => {
      let best = 1, bestError = Infinity;
      for (let step = BRIGHT_STEP; step <= Math.min(2, Math.max(1, Math.ceil(top * BRIGHT_STEP) / BRIGHT_STEP)) * BRIGHT_STEP; step++) {
        const bright = step / BRIGHT_STEP;
        let error = 0;
        for (const { share, o } of samples) {
          const stored = picture.rgba[o + a];
          const game = Math.min(255, stored * share.reduce((sum, w, k) => sum + w * color(k, a), 0));
          const file = Math.min(255, stored * bright) * share.reduce((sum, w, k) => sum + w * Math.min(1, color(k, a) / bright), 0);
          error += Math.abs(game - file);
        }
        if (error < bestError - 0.5) { bestError = error; best = bright; }
      }
      return best;
    });
  }

  // -> [{ bright: [r, g, b], triangles }], plain first
  function byBrightness(batch, picture) {
    const out = new Map();
    for (let t = 0; t < batch.triangleCount; t++) {
      const bright = batch.uvs ? brightness(batch, t, picture) : [1, 1, 1];
      const key = bright.join();
      if (!out.has(key)) out.set(key, { bright, triangles: [] });
      out.get(key).triangles.push(t);
    }
    return [...out.values()].sort((a, b) => (a.bright.join() < b.bright.join() ? -1 : 1));
  }

  const isBright = bright => bright.some(v => v > 1);

  // The part of the picture that the triangles use, one pixel wider: { x, y, width, height }.
  function usedPart(batch, triangles, picture) {
    let u0 = 1, v0 = 1, u1 = 0, v1 = 0;
    for (const t of triangles) {
      for (let i = t * 6; i < t * 6 + 6; i += 2) {
        u0 = Math.min(u0, batch.uvs[i]); u1 = Math.max(u1, batch.uvs[i]);
        v0 = Math.min(v0, batch.uvs[i + 1]); v1 = Math.max(v1, batch.uvs[i + 1]);
      }
    }
    const x = Math.max(0, Math.floor(u0 * picture.width) - 1), y = Math.max(0, Math.floor(v0 * picture.height) - 1);
    return {
      x, y,
      width: Math.max(1, Math.min(picture.width, Math.ceil(u1 * picture.width) + 1) - x),
      height: Math.max(1, Math.min(picture.height, Math.ceil(v1 * picture.height) + 1) - y)
    };
  }

  function brighterPart(picture, part, bright) {
    const out = new Uint8Array(part.width * part.height * 4);
    for (let y = 0; y < part.height; y++) {
      for (let x = 0; x < part.width; x++) {
        const from = ((part.y + y) * picture.width + part.x + x) * 4, to = (y * part.width + x) * 4;
        for (let a = 0; a < 3; a++) out[to + a] = Math.min(255, Math.round(picture.rgba[from + a] * bright[a]));
        out[to + 3] = picture.rgba[from + 3];
      }
    }
    return out;
  }

  /* Triangles of one batch in .glb units, front faces counter-clockwise (the game has them clockwise). */
  function corners(batch, { triangles, bright, part }, picture, place, unit, drop, steps) {
    const lin = dep('CostumeGeometry', './costume-geometry.js').srgbToLin;
    const pos = [], nor = [], col = [], uv = [], index = [];
    const seen = new Map();
    const p = batch.positions;
    const down = batch.behind ? drop : 0;
    const uvOf = id => {
      const u = batch.uvs[id * 2], v = batch.uvs[id * 2 + 1];
      return part ? [(u * picture.width - part.x) / part.width, (v * picture.height - part.y) / part.height] : [u, v];
    };
    for (const t of triangles) {
      const ids = [t * 3, t * 3 + 2, t * 3 + 1];
      const pts = ids.map(i => place(p[i * 3], p[i * 3 + 1] - down, p[i * 3 + 2]));
      const n = faceNormal(pts[0], pts[1], pts[2]);
      const gap = steps(batch, t) * LAYER_GAP;
      ids.forEach((id, k) => {
        const corner = [
          ...pts[k].map((v, a) => (v + n[a] * gap) / unit), ...n,
          ...[0, 1, 2].map(a => lin(Math.min(1, batch.colors[id * 3 + a] / bright[a]))),
          ...(batch.uvs ? uvOf(id) : [])
        ].map(Math.fround);
        const key = corner.join();
        let at = seen.get(key);
        if (at === undefined) {
          at = seen.size;
          seen.set(key, at);
          pos.push(...corner.slice(0, 3));
          nor.push(...corner.slice(3, 6));
          col.push(...corner.slice(6, 9), 1);
          uv.push(...corner.slice(9));
        }
        index.push(at);
      });
    }
    return { pos, nor, col, uv: batch.uvs ? uv : null, index };
  }

  function binary() {
    const parts = [], views = [], accessors = [];
    let length = 0;
    function view(bytes, target) {
      const pad = (4 - length % 4) % 4;
      if (pad) { parts.push(new Uint8Array(pad)); length += pad; }
      const v = { buffer: 0, byteOffset: length, byteLength: bytes.length };
      if (target) v.target = target;
      views.push(v);
      parts.push(bytes);
      length += bytes.length;
      return views.length - 1;
    }
    function accessor(values, width, { isIndex = false, bounds = false } = {}) {
      const bytes = new Uint8Array(values.length * 4);
      const dv = new DataView(bytes.buffer);
      values.forEach((v, i) => (isIndex ? dv.setUint32(i * 4, v, true) : dv.setFloat32(i * 4, v, true)));
      const a = {
        bufferView: view(bytes, isIndex ? 34963 : 34962), componentType: isIndex ? 5125 : 5126,
        count: values.length / width, type: width === 1 ? 'SCALAR' : `VEC${width}`
      };
      if (bounds) {
        a.min = [Infinity, Infinity, Infinity];
        a.max = [-Infinity, -Infinity, -Infinity];
        values.forEach((v, i) => {
          a.min[i % 3] = Math.min(a.min[i % 3], v);
          a.max[i % 3] = Math.max(a.max[i % 3], v);
        });
      }
      accessors.push(a);
      return accessors.length - 1;
    }
    function bytes() {
      const out = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { out.set(part, at); at += part.length; }
      return out;
    }
    return { view, accessor, views, accessors, bytes, size: () => length };
  }

  function writeGlb({ mesh, size, stand }, name) {
    const CE = dep('CostumeExport', './costume-export.js');
    const bin = binary();
    const place = placer(stand);
    const unit = unitSize(size);
    const drop = floorDrop(mesh);
    const steps = stacking(mesh);
    const images = [], textures = [], materials = [], meshes = [], nodes = [];
    const textureOf = new Map(), materialOf = new Map();

    // Two pictures can share slot and row when one takes its colours from another member: those get a number.
    function textureName(index) {
      const t = mesh.textures[index];
      const twins = mesh.textures.slice(0, index).filter(o => o.slot === t.slot && o.clutRow === t.clutRow).length;
      return `s${t.slot}_p${t.clutRow}${twins ? `_${twins + 1}` : ''}`;
    }
    function texture(index, group) {
      const key = group.part ? `${index}:${group.bright}:${Object.values(group.part)}` : String(index);
      if (!textureOf.has(key)) {
        const t = mesh.textures[index];
        const png = group.part
          ? CE.encodePngRgba(brighterPart(t, group.part, group.bright), group.part.width, group.part.height)
          : CE.encodePngRgba(t.rgba, t.width, t.height);
        const copies = [...textureOf.keys()].filter(k => k.startsWith(`${index}:`)).length;
        const imageName = textureName(index) + (group.part ? `_bright${copies + 1}` : '');
        images.push({ bufferView: bin.view(png), mimeType: 'image/png', name: imageName });
        textures.push({ source: images.length - 1, sampler: 0 });
        textureOf.set(key, textures.length - 1);
      }
      return textureOf.get(key);
    }
    function material(batch, group) {
      const plain = batch.texture < 0;
      const picture = plain ? -1 : texture(batch.texture, group);
      const key = `${picture}:${batch.blend ? 1 : 0}`;
      if (!materialOf.has(key)) {
        const m = {
          name: (plain ? 'colour' : images[picture].name) + (batch.blend ? '_see_through' : ''),
          pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 },
          extensions: { KHR_materials_unlit: {} }
        };
        if (!plain) m.pbrMetallicRoughness.baseColorTexture = { index: picture };
        if (batch.blend) {
          m.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 0.5];
          m.alphaMode = 'BLEND';
        } else if (!plain) {
          m.alphaMode = 'MASK';
          m.alphaCutoff = 0.5;
        }
        materials.push(m);
        materialOf.set(key, materials.length - 1);
      }
      return materialOf.get(key);
    }

    const groups = mesh.objects.map((o, i) => ({
      name: `Part ${String(i).padStart(2, '0')}`, batches: o.batches.map(b => mesh.batches[b])
    }));
    groups.push({ name: 'Floor', batches: mesh.batches.filter(b => b.floor) });
    let triangles = 0;
    for (const g of groups) {
      const primitives = [];
      for (const b of g.batches) {
        const picture = mesh.textures[b.texture];
        for (const group of byBrightness(b, picture)) {
          if (isBright(group.bright)) group.part = usedPart(b, group.triangles, picture);
          const c = corners(b, group, picture, place, unit, drop, steps);
          const attributes = {
            POSITION: bin.accessor(c.pos, 3, { bounds: true }),
            NORMAL: bin.accessor(c.nor, 3),
            COLOR_0: bin.accessor(c.col, 4)
          };
          if (c.uv) attributes.TEXCOORD_0 = bin.accessor(c.uv, 2);
          primitives.push({ attributes, indices: bin.accessor(c.index, 1, { isIndex: true }), material: material(b, group), mode: 4 });
          triangles += group.triangles.length;
        }
      }
      if (!primitives.length) continue;
      meshes.push({ name: g.name, primitives });
      nodes.push({ name: g.name, mesh: meshes.length - 1 });
    }
    nodes.push({ name, children: nodes.map((_, i) => i) });

    const gltf = {
      asset: { version: '2.0', generator: 'BAG Web Tools' },
      extensionsUsed: ['KHR_materials_unlit'],
      scene: 0,
      scenes: [{ name, nodes: [nodes.length - 1] }],
      nodes, meshes, materials,
      accessors: bin.accessors, bufferViews: bin.views, buffers: [{ byteLength: bin.size() }]
    };
    if (images.length) {
      Object.assign(gltf, { images, textures, samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }] });
    }
    return { glb: CE.writeContainer(gltf, bin.bytes()), triangles };
  }

  function exportStage(stage, children, options) {
    const data = read(stage, children, options);
    return Object.assign(writeGlb(data, stage.name), { warnings: data.mesh.warnings });
  }

  /* The members that end up in the file: the model and the pictures (not the program, the sounds or the camera). */
  function drawnMembers(stage, children) {
    const camera = cameraMember(stage, children);
    const isTim = b => b.length > 8 && b[0] === 0x10 && !b[1] && !b[2] && !b[3];
    return children.filter((b, i) => i === camera - 1 || (i >= 2 && i < camera - 1 && isTim(b)));
  }

  return { ORIGINAL, ADDED, JP_PROGRAMS, unitSize, japaneseProgram, read, standingPlace, placer, floorDrop, stacking, byBrightness, writeGlb, exportStage, drawnMembers };
});
