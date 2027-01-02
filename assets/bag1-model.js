/* Dancer models of the first Bust a Groove (Bust A Move in Japan), read from the player's own disc; view and extract only.

   The first game stores a dancer almost like the second one does. The one difference is the header of a mesh: it has 24
   polygon lists where Bust a Groove 2 has 32. convert() puts the 8 missing lists in, empty, and from there the site's
   Bust a Groove 2 code (costume-geometry.js, costume-textures.js, costume-export.js) does the rest.
   Ported from bust-a-groove-2-ce-dev tools/bag1conv.py, bag1_model_export.py and hand_tracks() of bag2gltf.py. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Bag1Model = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before bag1-model.js)`);
  }
  const tables = () => dep('Bag1Tables', './bag1-tables.js');
  const encode = () => dep('ModelEncode', './model-encode.js');

  const REGIONS = Object.freeze({
    us: Object.freeze({ id: 'us', boot: 'SCUS_942.63', title: 'Bust a Groove', edition: 'US', textures: ['PLAYER1E', 'PLAYER3E'] }),
    jp: Object.freeze({ id: 'jp', boot: 'SLPS_012.32', title: 'Bust A Move', edition: 'JP', textures: ['PLAYER1', 'PLAYER3'] }),
  });
  const MODELS = ['PLAYER2', 'PLAYER4'];

  /* The region of a disc by its list of files ([{ path }]), or null when it is not the first game. */
  function regionOf(files) {
    const paths = new Set((Array.isArray(files) ? files : []).map(f => String((f && f.path) || '').toUpperCase()));
    return Object.values(REGIONS).find(r => paths.has(r.boot)) || null;
  }

  /* Every dancer costume of a region with the two files it is made of. */
  function costumes(region) {
    const out = [];
    tables().dancers.forEach((d, id) => {
      for (const costume of [1, 2]) {
        const n = costume * 2;
        out.push({
          id, name: d.name, costume,
          modelPath: `${MODELS[costume - 1]}/P_${d.stem}A${n}.DFS`,
          texturePath: `${region.textures[costume - 1]}/P_${d.stem}A${n - 1}.DFS`,
        });
      }
    });
    return out;
  }

  const BAG1_LISTS = 24;
  const MESH_DATA = 0xF0;

  /* First game's model block -> the second game's layout. A node of type 2 has no mesh of its own: it draws the mesh of
     the node `ref` places after it. It becomes a normal node with a copy of that mesh. */
  function convert(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const bad = msg => new Error(`Not a dancer model of the first Bust a Groove: ${msg}.`);
    if (b.length < 4) throw bad('the file is too short');
    const n = dv.getInt32(0, true);
    const tableEnd = 4 + 16 * n;
    if (n <= 0 || tableEnd > b.length) throw bad('its list of parts does not fit in the file');
    const sizes = encode().PRIM_SIZE;

    const spans = [];
    const seen = new Set();
    function meshEnd(o) {
      if (o + MESH_DATA > b.length) throw bad('a mesh is cut off');
      const i32 = at => dv.getInt32(at, true);
      const count = v => { if (v < 0 || v > b.length) throw bad('a mesh has an impossible count'); return v; };
      let p = o + MESH_DATA + 8 * count(i32(o + 0x74));
      const groups = count(i32(o + 0x7C)) + count(i32(o + 0x80));
      for (let g = 0; g < groups; g++) {
        if (p + 8 > b.length) throw bad('a mesh is cut off');
        p += 8 + 8 * count(i32(p + 4));
      }
      p += 4 * (count(i32(o + 0x84)) + count(i32(o + 0x88)));
      for (let k = 0; k < BAG1_LISTS; k++) p += sizes[k] * count(dv.getInt16(o + 0x8C + 2 * k, true));
      return p;
    }
    function load(first, start) {
      let p = start;
      for (let i = first; i >= 0; i = dv.getInt32(4 + 16 * i + 8, true)) {
        if (i >= n || seen.has(i)) throw bad('its parts are linked in a circle');
        seen.add(i);
        if (p + 4 > b.length) throw bad('a part is cut off');
        const type = dv.getInt32(p, true);
        let q;
        if (type === 0) q = p + 4;
        else if (type === 1) q = meshEnd(p);
        else if (type === 2) q = p + 8;
        else if (type === 3) q = p + 0x0C + 8 * dv.getInt32(p + 8, true);
        else if (type === 4) q = p + 0x4C + 8 * (dv.getInt32(p + 0x10, true) + dv.getInt16(p + 0x14, true) + dv.getInt16(p + 0x16, true));
        else throw bad(`part ${i} has the unknown type ${type}`);
        if (q < p || q + 40 > b.length) throw bad('a part is cut off');
        spans.push({ i, type, p, q });
        p = load(dv.getInt32(4 + 16 * i + 4, true), q + 40);
      }
      return p;
    }
    let end = tableEnd;
    for (let r = 0; r >= 0; r = dv.getInt32(4 + 16 * r + 12, true)) end = load(r, end);
    if (end !== b.length) throw bad('there are bytes left over after its last part');

    const meshes = new Map(spans.filter(s => s.type === 1).map(s => [s.i, s]));
    const parts = [b.subarray(0, tableEnd)];
    const zeros = new Uint8Array(32);
    const putMesh = s => parts.push(
      b.subarray(s.p, s.p + 0x74), zeros,
      b.subarray(s.p + 0x74, s.p + 0xBC), zeros.subarray(0, 16),
      b.subarray(s.p + 0xBC, s.q));
    for (const s of spans) {
      if (s.type === 1) putMesh(s);
      else if (s.type === 2) {
        const target = meshes.get(s.i + dv.getInt32(s.p + 4, true));
        if (!target) throw bad(`part ${s.i} reuses a mesh that is not there`);
        putMesh(target);
      } else parts.push(b.subarray(s.p, s.q));
      parts.push(b.subarray(s.q, s.q + 40));
    }
    const out = new Uint8Array(parts.reduce((t, x) => t + x.length, 0));
    let at = 0;
    for (const x of parts) { out.set(x, at); at += x.length; }
    return out;
  }

  const magic = b => String.fromCharCode(b[0], b[1], b[2], b[3]);

  /* The pictures on the dancer: every TIM after the dancer's program part (DBI_). The ones before it are menu art. */
  function modelTims(children) {
    const at = children.findIndex(c => c.length >= 4 && magic(c) === 'DBI_');
    if (at < 0) throw new Error('Not a dancer texture file of the first Bust a Groove.');
    return children.slice(at + 1).filter(c => c.length > 12 && c[0] === 0x10 && !c[1] && !c[2] && !c[3]);
  }

  /* The parts the game does not draw while the dancer stands: the other hand shapes and props. The game changes a hand by
     changing which part hangs on the forearm; `start_codes` are the two changes it makes when the dancer is set up. */
  function hiddenParts(nodes, hands) {
    const child = nodes.map(nd => nd.c);
    for (let k = nodes[0].d; k >= 0;) { const next = child[k]; child[k] = -1; k = next; }
    for (const code of hands.start_codes) {
      const swap = hands.codes[String(code)];
      for (const [from, to] of (swap ? swap.links : [])) child[from] = to === null ? -1 : to;
    }
    const drawn = new Set();
    const todo = [0];
    while (todo.length) {
      const k = todo.pop();
      if (k < 0 || drawn.has(k)) continue;
      drawn.add(k);
      todo.push(nodes[k].b, child[k]);
    }
    return new Set(nodes.map((_, i) => i).filter(i => !drawn.has(i)));
  }

  /* modelFile, textureFile: the two files of a costume as they are on the disc. -> a Costume for CostumeExport. */
  function read(modelFile, textureFile, id) {
    const CG = dep('CostumeGeometry', './costume-geometry.js');
    const { primTable } = dep('CostumeTables', './costume-tables.js');
    const ME = encode();
    const dancer = tables().dancers[id];
    if (!dancer) throw new Error(`There is no dancer ${id} in the first Bust a Groove.`);
    if (magic(modelFile) !== 'DFS_' || magic(textureFile) !== 'DFS_') {
      throw new Error(`${dancer.name}'s files are not readable.`);
    }
    const model = convert(ME.kids(modelFile)[0]);
    const hands = dancer.hands;
    const tims = modelTims(ME.kids(textureFile)).map(CG.timParse);
    const cos = new CG.Costume(null, null, { primTable, hands, parts: { model, tims } });
    if (cos.nodes.length !== hands.nodes) {
      throw new Error(`${dancer.name}'s model has ${cos.nodes.length} parts, not the ${hands.nodes} of the original disc.`);
    }
    cos.hidden = hiddenParts(cos.nodes, hands);
    cos.size = dancer.size / 128;
    return cos;
  }

  function exportGlb(modelFile, textureFile, id, costume) {
    const cos = read(modelFile, textureFile, id);
    cos.glbName = `${tables().dancers[id].name} - Costume ${costume}`;
    return Object.assign({ cos }, dep('CostumeExport', './costume-export.js').export(cos, { underlay: true }));
  }

  return { REGIONS, regionOf, costumes, convert, modelTims, hiddenParts, read, exportGlb };
});
