/* The dancers and stages of Dance Summit 2001 (Japan, PlayStation 2) as .glb files. View and extract only; no DOM.
   The game keeps a dancer as a coarse mesh and refines it while it runs. This file follows the same steps as the game's own
   drawing routine: refine once with the game's numbers, colour every corner, then read the strips it draws. How each step
   was checked: notes/dance-summit-models-20261231/PROGRESS.md. */
(function (root, factory) {
  const dep = (name, path) => (typeof require === 'function' ? require(path) : root[name]);
  const api = factory(() => dep('CostumeExport', './costume-export.js'), () => dep('CostumeGeometry', './costume-geometry.js'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Ds2001Model = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (getCostumeExport, getCostumeGeometry) {
  'use strict';

  const PROGRAM = 'SLPM_620.29';
  const REGION = Object.freeze({ title: 'Dance Summit 2001', edition: 'Japan', program: PROGRAM });
  const UNITS_PER_METRE = 100;   // the game counts in centimetres; the site's other dancer files are in metres
  const REFINE_ADDRESS = 0x28F290;
  const REFINE_ROWS = 20;
  // The game colours a corner with: stored colour + light x material. 64 is the average light measured in the running game.
  const LIGHT = 64;
  const LAYER_STEP = 0.0005;     // half a millimetre between surfaces the game draws on top of each other
  const STAGE_LAYER_STEP = 0.002;
  const ADDS_LIGHT = 0x48;       // how a see-through surface mixes with what is behind it; every other one covers it
  const TAKES_LIGHT = 0x42;

  /* prop: the pictures of the show props, as numbers in the pack. The props are the fifth model of a pack. */
  const team = (stem, title, names, prop) => ({ stem, title, names, prop });
  const TEAMS = Object.freeze([
    team('AFRI', 'Team Afro', ['Cindy', 'Sahara', 'Kei', 'Me'], [46]),
    team('BREAK', 'Team Break', ['Suzuki', 'Honda', '3D', 'G-Pan'], [49]),
    team('CAPO', 'Team Capoeira', ['Micro', 'Utan', 'Dragon', 'Texas']),
    team('DISCO', 'Team Disco', ['Miranda', 'Planet', 'Apollo', 'Orion'], [47, 50]),
    team('HIPM', 'Team Hip-hop (men)', ['Bat', 'Meat', 'Jason', 'Duck'], [49, 50]),
    team('HIPW', 'Team Hip-hop (women)', ['Banbi', 'Candy', 'Betty', 'Olive']),
    team('HOUSE', 'Team House', ['Cherry', 'Marguerite', 'Saffron', 'Jasmine']),
    team('JAZZ', 'Team Jazz', ['Imawa', 'Tomoe', 'Shogun', 'Hamamatsu'], [48, 48]),
  ]);

  /* One file holds all places of a stage, some in the same spot, because the game shows them in turn. They hang from separate
     joints; `joints` lists those of one place, and a stage without it is one place. The names of the places are ours.
     pictures: numbers in the pack. figures: the separate models of the same pack, in order; their names are ours too.

     The program moves some parts before or while the stage is shown. What is taken over from it:
     turn: parts that follow a stored movement, as [joint, movement], all at one frame. pack: where the movements are.
     height: joints the program puts at a fixed height. ground: the joint whose height becomes 0, for a stage whose dance
     floor is not there. hidden: a joint the program does not show.
     mixed: a palette the program makes out of two others: row `to` of a picture from two rows of another one. */
  const STAGES = Object.freeze([
    { stem: 'AFRI', pictures: [35, 36], places: [{ name: 'Jungle' }] },
    { stem: 'BREAK', pictures: [36, 37, 38], places: [{ name: 'Arcade' }], figures: ['Robots'] },
    { stem: 'CAPO', pictures: [42, 43, 44], places: [{ name: 'Wrestling ring', joints: [413, 95] }, { name: 'Corridor', joints: [213] }] },
    { stem: 'DISCO', pictures: [30, 31, 32, 33], places: [{
      name: 'Moon base', ground: 110, height: [[163, 1200]], mixed: { picture: 0, to: 13, from: 27, rows: [10, 11] },
      turn: { pack: 25, frame: 1080, parts: [[7, 16], [48, 17], [64, 18], [81, 19], [84, 20], [86, 21], [88, 22], [94, 23], [96, 24], [0, 25], [2, 26], [46, 27]] },
    }] },
    { stem: 'HIPM', pictures: [82, 83], places: [{ name: 'Subway station and street' }],
      figures: ['Dancer 1', 'Dancer 2', 'Dancer 3', 'Dancer 4'] },
    { stem: 'HIPW', pictures: [42, 43], places: [{ name: 'Classroom', joints: [217] }, { name: 'Stadium', joints: [10], hidden: 33, turn: { pack: 40, frame: 697, parts: [[20, 0]] } }],
      figures: ['Cheerleader 1', 'Cheerleader 2', 'Cheerleader 3', 'Football player 1', 'Football player 2', 'Football player 3'] },
    { stem: 'HOUSE', pictures: [52, 53], places: [{ name: 'Warehouse' }] },
    { stem: 'JAZZ', pictures: [121, 122, 123], places: [{ name: 'Golden room', joints: [51] }, { name: 'Round hall', joints: [169] },
      { name: 'Night sky', joints: [5, 0] }, { name: 'Flower tunnel', joints: [300] }, { name: 'Sphere of writing', joints: [298] }],
      figures: ['Ninja 1', 'Ninja 2', 'Ninja 3', 'Ninja 4', 'Ninja 5', 'Ninja 6', 'Ninja 7', 'Ninja 8'] },
  ]);

  const titleOf = stem => TEAMS.find(t => t.stem === stem).title;
  const stages = () => STAGES.flatMap(s => s.places.map(p => Object.assign({}, p, {
    name: `${titleOf(s.stem)} - ${p.name}`, path: `DFS/S_${s.stem}.DFS`, pictures: s.pictures, joints: p.joints || null,
  })));

  const regionOf = files => ((files || []).some(f => f.path.toUpperCase() === PROGRAM) ? REGION : null);

  /* pictures: which pictures of the pack the model uses, counted from the first one. Only Betty has two. */
  function dancers() {
    const out = [];
    for (const t of TEAMS) {
      t.names.forEach((name, index) => out.push({
        name, team: t.title, path: `DFS/T_${t.stem}.DFS`, index,
        pictures: t.stem !== 'HIPW' ? [index] : [[0], [1], [2, 3], [4]][index],
      }));
    }
    return out;
  }

  /* The show props of five teams, one file per team, and the moving figures of four stages. entries: their pictures, as
     numbers in the pack. */
  function extras() {
    const props = TEAMS.filter(t => t.prop).map(t => ({ name: 'Show props', team: t.title, path: `DFS/T_${t.stem}.DFS`, index: 4, entries: t.prop }));
    const figures = STAGES.flatMap(s => (s.figures || []).map((name, i) => ({
      name: `Stage - ${name}`, team: titleOf(s.stem), path: `DFS/S_${s.stem}.DFS`, index: i + 1, entries: s.stem === 'BREAK' ? [] : s.pictures,
    })));
    return [...props, ...figures];
  }

  const bad = msg => new Error(`Not a Dance Summit 2001 model: ${msg}.`);
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = b => String.fromCharCode(...b.subarray(0, 4));

  function packEntries(pack) {
    if (tag(pack) !== 'DFS\0') throw new Error('This Dance Summit 2001 file is not a pack this page can read.');
    const dv = view(pack);
    const count = dv.getUint32(4, true);
    if (8 + 8 * count > pack.length) throw new Error('The pack is cut off.');
    return Array.from({ length: count }, (_, i) => {
      const at = dv.getUint32(8 + 8 * i, true);
      const size = dv.getUint32(12 + 8 * i, true);
      if (at + size > pack.length) throw new Error('The pack is cut off.');
      return pack.subarray(at, at + size);
    });
  }

  /* The weights of the refinement step, from the game program itself (a PS2 .ELF). */
  function refineTable(elf) {
    const dv = view(elf);
    if (tag(elf) !== '\x7fELF') throw new Error(`${PROGRAM} is not a PlayStation 2 program.`);
    const at = dv.getUint32(28, true);
    const size = dv.getUint16(42, true);
    for (let i = 0; i < dv.getUint16(44, true); i++) {
      const p = at + i * size;
      const from = dv.getUint32(p + 8, true);
      if (dv.getUint32(p, true) !== 1 || REFINE_ADDRESS < from || REFINE_ADDRESS + 16 * REFINE_ROWS > from + dv.getUint32(p + 16, true)) continue;
      const o = dv.getUint32(p + 4, true) + REFINE_ADDRESS - from;
      const rows = Array.from({ length: REFINE_ROWS }, (_, r) => [0, 1, 2, 3].map(c => dv.getFloat32(o + 16 * r + 4 * c, true)));
      if (rows[0].reduce((a, b) => a + b, 0) === 1) return rows;
    }
    throw new Error(`${PROGRAM} is not the version this page knows.`);
  }

  function readPicture(b) {
    if (tag(b) !== 'POM\0') throw new Error('A picture is not where it should be in the pack.');
    const dv = view(b);
    const height = dv.getUint32(4, true);
    const width = dv.getUint32(8, true);
    const colours = dv.getUint16(0x18, true);
    const rows = dv.getUint16(0x1A, true) + 1;
    if (colours !== 16 && colours !== 256) throw new Error('A picture has a colour format this page does not know.');
    const tw = 1 << (dv.getUint32(0x20, true) >>> 26 & 15);
    const th = 1 << (dv.getUint32(0x20, true) >>> 30 | (dv.getUint32(0x24, true) & 3) << 2);
    const pixels = 0x30 + rows * colours * 4;
    const bytes = colours === 16 ? width * height / 2 : width * height;
    if (pixels + bytes > b.length) throw new Error('A picture is cut off.');
    return { width, height, tw, th, colours, rows, data: b.subarray(pixels, pixels + bytes), palettes: b.subarray(0x30, pixels) };
  }

  const solid = (r, g, b, a) => [r, g, b, a > 1 ? 255 : 0];
  const glassy = (r, g, b, a) => [r, g, b, Math.min(255, Math.round(a * 255 / 128))];
  // A .glb knows no surface that only adds or takes light. The brightest part becomes the opacity, so black disappears.
  const light = (r, g, b, a) => { const m = Math.max(r, g, b); return [r, g, b].map(v => (m ? Math.round(v * 255 / m) : 0)).concat(Math.min(255, Math.round(m * a / 128))); };
  const shade = (r, g, b, a) => [0, 0, 0, light(r, g, b, a)[3]];

  /* A palette picture as an indexed PNG. see(r, g, b, a) turns a stored colour (opacity 128 = solid) into one of the PNG. */
  async function pictureToPng(pic, row, see) {
    if (row >= pic.rows) throw new Error(`A surface asks for palette ${row} of a picture that has ${pic.rows}.`);
    const { pngChunk, PNG_SIG } = getCostumeExport();
    const plte = new Uint8Array(3 * pic.colours);
    const trns = new Uint8Array(pic.colours);
    for (let i = 0; i < pic.colours; i++) {
      // 256-colour palettes are stored with entries 8-15 and 16-23 of every 32 swapped.
      const block = i & 0x18;
      const from = pic.colours === 256 && (block === 8 || block === 16) ? i ^ 0x18 : i;
      const p = 4 * (row * pic.colours + from);
      const rgba = see(...pic.palettes.subarray(p, p + 4));
      plte.set(rgba.slice(0, 3), 3 * i);
      trns[i] = rgba[3];
    }
    const bits = pic.colours === 16 ? 4 : 8;
    const line = pic.width * bits / 8;
    const raw = new Uint8Array(pic.height * (line + 1));
    for (let y = 0; y < pic.height; y++) {
      for (let x = 0; x < line; x++) {
        const v = pic.data[y * line + x];
        raw[y * (line + 1) + 1 + x] = bits === 4 ? (v >> 4) | (v << 4) & 0xF0 : v;
      }
    }
    const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const ihdr = new Uint8Array(13);
    view(ihdr).setUint32(0, pic.width, false);
    view(ihdr).setUint32(4, pic.height, false);
    ihdr[8] = bits;
    ihdr[9] = 3;
    const parts = [PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('PLTE', plte), pngChunk('tRNS', trns), pngChunk('IDAT', packed), pngChunk('IEND', new Uint8Array(0))];
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }

  // ---------------------------------------------------------------- matrices, 3 rows of 4
  const mul = (a, b) => [0, 1, 2].map(r => [0, 1, 2, 3].map(c => a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + (c === 3 ? a[r][3] : 0)));
  const move = (m, p) => m.map(r => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]);
  const turn = (m, p) => m.map(r => r[0] * p[0] + r[1] * p[1] + r[2] * p[2]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const unit = v => { const l = Math.hypot(...v); return l > 1e-12 ? v.map(x => x / l) : null; };

  function rotation([x, y, z]) {
    const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
    return [
      [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
      [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
      [-sy, cy * sx, cy * cx],
    ];
  }

  function invert(m) {
    const [a, b, c] = m;
    const cols = [cross(b, c), cross(c, a), cross(a, b)];
    const det = dot(a, cols[0]);
    if (!(Math.abs(det) > 1e-12)) throw bad('a joint has no size');
    const r = [0, 1, 2].map(i => [cols[0][i] / det, cols[1][i] / det, cols[2][i] / det]);
    const t = turn(r, [a[3], b[3], c[3]]);
    return r.map((row, i) => [...row, -t[i]]);
  }

  /* The first track of a movement at one frame: how the joint it is played on is turned, its size, and how far it is from
     its stored place. (The other tracks of the movements used here repeat what the model stores.) A track has a list of
     turns (three angles and the frame, 16 bits each), one of places and one of sizes (three numbers and the frame). */
  function readMovement(b, frame) {
    if (!b || tag(b) !== 'ANM\0') throw bad('a movement is not where it should be in the pack');
    const dv = view(b);
    const at = k => 0x20 + 8 * dv.getUint16(0x28 + 2 * k, true);
    const range3 = o => [0, 1, 2].map(o);
    let turned = null;
    for (let o = at(0); o < at(1); o += 8) {
      if (dv.getUint16(o + 6, true) === frame) turned = range3(k => (dv.getUint16(o + 2 * k, true) / 65535 * 2 - 1) * Math.PI);
    }
    if (!turned) throw bad(`a movement has no turn stored for frame ${frame}`);
    const between = (from, to) => {
      const key = o => ({ v: range3(k => dv.getFloat32(o + 4 * k, true)), t: dv.getFloat32(o + 12, true) });
      let a = key(from);
      for (let o = from; o < to; o += 16) {
        const c = key(o);
        if (c.t >= frame) return c.t > a.t ? a.v.map((v, k) => v + (c.v[k] - v) * (frame - a.t) / (c.t - a.t)) : c.v;
        a = c;
      }
      return a.v;
    };
    return { rot: rotation(turned), trans: between(at(2), at(3)), scale: between(at(4), at(5)) };
  }

  /* What readModel does to the joints of a stage before it places the surfaces. */
  function poseOf(entries, stage) {
    const turn = new Map();
    if (stage.turn) {
      const clips = packEntries(entries[stage.turn.pack]);
      for (const [joint, clip] of stage.turn.parts) turn.set(joint, readMovement(clips[clip], stage.turn.frame));
    }
    const height = new Map(stage.height || []);
    return bones => {
      const ground = stage.ground === undefined ? 0 : bones[stage.ground].trans[1];
      bones.forEach((bone, i) => {
        const t = turn.get(i);
        if (t) Object.assign(bone, { rot: t.rot, scale: t.scale, trans: bone.trans.map((v, k) => v + t.trans[k]) });
        if (height.has(i)) bone.trans[1] = height.get(i);
        if (bone.parent < 0) bone.trans[1] -= ground;
      });
    };
  }

  // ---------------------------------------------------------------- the model
  function readBones(b, dv, pose) {
    const count = dv.getUint32(0x20, true);
    const at = dv.getUint32(0x10, true);
    if (!count || at + 0x50 * count > b.length) throw bad('its list of joints does not fit in the file');
    const f3 = o => [0, 4, 8].map(k => dv.getFloat32(o + k, true));
    const bones = [];
    for (let i = 0; i < count; i++) {
      const o = at + 0x50 * i;
      const parent = dv.getInt16(o, true);
      if (parent >= i) throw bad('a joint comes before the one it hangs from');
      bones.push({ parent, rot: rotation(f3(o + 0x20)), scale: f3(o + 0x30), trans: f3(o + 0x40) });
    }
    if (pose) pose(bones);
    for (const bone of bones) {
      const local = bone.rot.map((r, k) => [r[0] * bone.scale[0], r[1] * bone.scale[1], r[2] * bone.scale[2], bone.trans[k]]);
      bone.world = bone.parent < 0 ? local : mul(bones[bone.parent].world, local);
    }
    return bones;
  }

  /* One piece of the model. Its table holds where each list starts (in 16-byte steps) and how long it is. */
  function readPiece(c, bones, refine, out) {
    const dv = view(c);
    const u32 = o => dv.getUint32(o, true);
    const n = dv.getInt16(0x14, true);
    const ids = Array.from({ length: n }, (_, i) => dv.getInt16(0x16 + 2 * i, true));
    if (ids.some(i => i < 0 || i >= bones.length)) throw bad('a piece hangs from a joint that is not there');
    const base = ((0x16 + 2 * n + 15) >> 4 << 4) + 16 * n;
    const t = Array.from({ length: 40 }, (_, i) => u32(base + 4 * i));
    const list = k => base + 16 * t[k];
    const quad = o => [0, 4, 8, 12].map(k => u32(o + k));
    const vec = o => [0, 4, 8].map(k => dv.getFloat32(o + k, true));
    const range = k => Array.from({ length: k }, (_, i) => i);

    // Which joint moves each coarse corner and each stored direction.
    const first = range(n).map(i => quad(list(2) + 16 * i));
    const second = range(n).map(i => quad(list(2) + 16 * (n + 1 + i)));
    const slots = [];
    for (const [from, k] of [[first, 2], [second, 3], [first, 3]]) from.forEach((r, i) => { for (let j = 0; j < r[k]; j++) slots.push(i); });
    const coarse = t[19] + t[20] + t[21];
    if (slots.length !== coarse) throw bad('its corners and joints do not match');
    const place = slots.map((s, i) => move(bones[ids[s]].world, vec(list(4) + 16 * i)));

    // Refine: each new corner is a fixed mix of coarse ones.
    const points = place.map((p, i) => ({ p, w: new Map([[ids[slots[i]], 1]]) }));
    const mix = parts => {
      const p = [0, 0, 0];
      const w = new Map();
      for (const [i, k] of parts) {
        if (i >= coarse) throw bad('a refined corner uses a corner that is not there');
        for (let a = 0; a < 3; a++) p[a] += place[i][a] * k;
        const j = ids[slots[i]];
        w.set(j, (w.get(j) || 0) + k);
      }
      points.push({ p, w });
    };
    let o = list(4) + 16 * coarse;
    [4, 3, 3, 2].forEach((size, row) => {
      for (let i = 0; i < t[23 + row]; i++, o += 16) mix(range(size).map(k => [u32(o + 4 * k), refine[row][k]]));
    });
    for (let i = 0; i < t[27]; i++) {
      const count = u32(o);
      if (count < 3 || 2 + count >= refine.length || !refine[2 + count][0]) throw bad('a refined corner has too many neighbours');
      mix(range(count).map(k => [u32(o + 4 + 4 * k), refine[2 + count][k ? 1 : 0]]));
      o += (4 + 4 * count + 15) >> 4 << 4;
    }
    if (points.length !== coarse + t[22]) throw bad('its refined corners do not add up');

    // Directions for the light: some are stored, the others the game works out from the corners around them.
    const normals = [];
    first.forEach((r, i) => { for (let j = 0; j < r[0]; j++) normals.push(unit(turn(bones[ids[i]].world, vec(list(3) + 16 * normals.length)))); });
    if (normals.length !== t[16]) throw bad('its directions do not add up');
    o = list(3) + 16 * t[16];
    for (let i = 0; i < t[17]; i++) {
      const count = u32(o);
      const ring = range(count).map(k => points[u32(o + 4 + 4 * k)].p);
      let sum = [0, 0, 0];
      for (let k = 2; k < count; k++) sum = add(sum, cross(sub(ring[k - 1], ring[0]), sub(ring[k], ring[0])));
      normals.push(unit(sum));
      o += (4 + 4 * count + 15) >> 4 << 4;
    }

    // Colours: plain ones, then lit ones, then the averages of two.
    const plain = range(t[30]).map(i => quad(list(6) + 16 * i));
    const colours = plain.map(rgba => ({ rgba, n: null }));
    const lit = (normal, colour, material) => {
      const c0 = plain[colour];
      const m = vec(list(5) + 16 * material);
      colours.push({ rgba: [0, 1, 2].map(k => Math.max(0, Math.min(255, c0[k] + LIGHT * m[k]))).concat(c0[3]), n: normals[normal] });
    };
    o = list(6) + 16 * t[30];
    for (let i = 0; i < t[31]; i++, o += 16) lit(u32(o), u32(o + 4), u32(o + 12));
    let material = 0;
    for (let i = 0; i < t[32]; i++) {
      const own = u32(o + 12);
      if (own) material = u32(o + 16);
      lit(u32(o), u32(o + 4), material);
      o += own ? 32 : 16;
    }
    for (let i = 0; i < t[33]; i++) {
      const [a, b] = [colours[u32(list(7) + 8 * i)], colours[u32(list(7) + 8 * i + 4)]];
      colours.push({ rgba: a.rgba.map((v, k) => (v + b.rgba[k]) / 2), n: a.n && b.n ? unit(add(a.n, b.n)) : a.n || b.n });
    }
    if (colours.length !== t[29]) throw bad('its colours do not add up');

    const strip = (look, corners) => {
      const made = corners.map(([slot, colour, uv]) => {
        if (slot >= points.length || colour >= colours.length) throw bad('a surface uses a corner that is not there');
        return { point: points[slot], colour: colours[colour], uv };
      });
      for (let k = 0; k + 2 < made.length; k++) {
        const ids3 = [0, 1, 2].map(i => corners[k + i][0]);
        if (new Set(ids3).size === 3) out.push({ look, corners: k & 1 ? [made[k + 1], made[k], made[k + 2]] : [made[k], made[k + 1], made[k + 2]] });
      }
    };

    // Plain strips.
    const end8 = list(9);
    for (o = list(8); o + 8 <= end8;) {
      const count = u32(o);
      o += 8;
      strip({ kind: 'colour' }, range(count).map(k => [u32(o + 8 * k), u32(o + 8 * k + 4)]));
      o += 8 * count;
    }
    // Strips with a picture. A record without corners switches to another picture.
    let picture = null;
    o = list(9);
    for (let i = 0; i < t[35]; i++) {
      if (u32(o + 8) === 0) { picture = u32(o + 12); o += 64; }
      const count = u32(o + 8);
      const palette = u32(o + 12) >>> 16;
      if (picture === null) throw bad('a surface does not say which picture it uses');
      strip({ kind: 'picture', picture, palette }, range(count).map(k => {
        const v = o + 16 + 16 * k;
        return [u32(v + 8), u32(v + 12), [dv.getFloat32(v, true), dv.getFloat32(v + 4, true)]];
      }));
      o += 16 * (count + 1);
    }
    // See-through strips without a picture: a mark with the number of corners, then the corners. Mark 0x42 is the shadow shape.
    const words = range((t[11] - t[10]) * 8).map(k => dv.getUint16(list(10) + 2 * k, true));
    for (let k = 0; k < words.length; k++) {
      const count = words[k] & 0xFF;
      if (words[k] >> 8 !== 0x44 || count < 3 || k + 2 * count >= words.length) continue;
      const corners = range(count).map(i => [words[k + 1 + 2 * i], words[k + 2 + 2 * i]]);
      if (!corners.every(([slot]) => slot & 0x8000)) continue;
      strip({ kind: 'glass' }, corners.map(([slot, colour]) => [slot & 0x7FFF, colour]));
      k += 2 * count;
    }
    // See-through strips with a picture.
    picture = null;
    o = list(11) + 8 * t[37];
    for (let i = 0; i < t[37]; i++) {
      if (c[o] === 0) { picture = dv.getUint16(o + 2, true); o += 40; }
      if (picture === null) throw bad('a surface does not say which picture it uses');
      const count = c[o];
      strip({ kind: 'glassPicture', picture, palette: dv.getUint16(o + 4, true), mix: dv.getUint16(o + 2, true) }, range(count).map(k => {
        const v = o + 8 + 16 * k;
        return [dv.getUint16(v, true), dv.getUint16(v + 2, true), [dv.getFloat32(v + 8, true), dv.getFloat32(v + 12, true)]];
      }));
      o += 8 + 16 * count;
    }
  }

  function readModel(b, refine, pose) {
    const dv = view(b);
    if (b.length < 0x30 || tag(b) !== 'MDL\0') throw bad('the file does not start like one');
    if (dv.getUint32(8, true) !== 4 || dv.getUint32(12, true) !== 5) throw bad('this version of the format is not known');
    const bones = readBones(b, dv, pose);
    const triangles = [];
    for (let o = dv.getUint32(0x14, true); o + 0x30 <= b.length;) {
      const size = dv.getUint32(o, true);
      const n = dv.getInt16(o + 0x14, true);
      if (!size || o + size > b.length || n <= 0 || n > 16) break;
      readPiece(b.subarray(o, o + size), bones, refine, triangles);
      o += size;
    }
    if (!triangles.length) throw bad('it has no surfaces');
    return { bones, triangles };
  }

  /* Surfaces the game draws on exactly the same three points lie on top of each other, the last one visible. They get a
     small distance, so a viewer does not mix them. In a stage, copies of one object can wait in one place (35 balls of Team
     House); those are no layers, so there only surfaces of the same joint count. */
  function layers(triangles, still) {
    const seen = new Map();
    const rank = { colour: 0, picture: 1, glass: 2, glassPicture: 3 };
    return triangles.slice().sort((a, b) => rank[a.look.kind] - rank[b.look.kind]).map(tri => {
      const key = tri.corners.map(c => c.point.p.map(v => Math.round(v * 100)).join()).sort().join('|') + (still ? '#' + tri.corners[0].point.w.keys().next().value : '');
      const layer = seen.get(key) || 0;
      seen.set(key, layer + 1);
      return Object.assign({ layer }, tri);
    });
  }

  const topFour = w => {
    const best = Array.from(w).filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = best.reduce((s, e) => s + e[1], 0);
    return [0, 1, 2, 3].map(i => (best[i] ? [best[i][0], best[i][1] / sum] : [0, 0]));
  };

  /* still: without a skeleton, for a stage. */
  async function writeGlb({ bones, triangles }, pictures, name, still = false) {
    const CE = getCostumeExport();
    const { srgbToLin } = getCostumeGeometry();
    const chunks = [];
    let length = 0;
    const gltf = {
      asset: { version: '2.0', generator: 'BAG web tools' }, scene: 0, scenes: [{ name, nodes: [] }], nodes: [], meshes: [{ name, primitives: [] }],
      materials: [], accessors: [], bufferViews: [], buffers: [],
    };
    const put = (bytes, target) => {
      const pad = -length & 3;
      if (pad) chunks.push(new Uint8Array(pad));
      gltf.bufferViews.push(Object.assign({ buffer: 0, byteOffset: length + pad, byteLength: bytes.byteLength }, target ? { target } : {}));
      chunks.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      length += pad + bytes.byteLength;
      return gltf.bufferViews.length - 1;
    };
    const accessor = (array, type, size, target, extra) => {
      const componentType = array instanceof Float32Array ? 5126 : array instanceof Uint16Array ? 5123 : 5125;
      gltf.accessors.push(Object.assign({ bufferView: put(array, target), componentType, count: array.length / size, type }, extra));
      return gltf.accessors.length - 1;
    };

    const groups = new Map();
    for (const tri of layers(triangles, still)) {
      const l = tri.look;
      const key = l.kind + (l.picture === undefined ? '' : `_${l.picture}_${l.palette}`) + (l.mix === ADDS_LIGHT ? '_light' : l.mix === TAKES_LIGHT ? '_shade' : '');
      if (!groups.has(key)) groups.set(key, { look: l, tris: [] });
      groups.get(key).tris.push(tri);
    }
    const images = new Map();
    for (const [key, { look, tris }] of groups) {
      const glass = look.kind.startsWith('glass');
      const pic = look.picture === undefined ? null : pictures[look.picture];
      if (pic === undefined) throw bad('it uses a picture that is not in the pack');
      const material = { name: key, doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 } };
      if (glass) material.alphaMode = 'BLEND';
      if (pic) {
        const png = await pictureToPng(pic, look.palette, !glass ? solid : look.mix === ADDS_LIGHT ? light : look.mix === TAKES_LIGHT ? shade : glassy);
        images.set(key, { bufferView: put(png), mimeType: 'image/png', name: key });
        material.pbrMetallicRoughness.baseColorTexture = { index: images.size - 1 };
        if (!glass) Object.assign(material, { alphaMode: 'MASK', alphaCutoff: 0.5 });
      }
      gltf.materials.push(material);

      const index = new Map();
      const idx = [];
      const [P, N, C, J, W, U] = [[], [], [], [], [], []];
      for (const { corners, layer } of tris) {
        const face = unit(cross(sub(corners[1].point.p, corners[0].point.p), sub(corners[2].point.p, corners[0].point.p)));
        if (!face) continue;
        // The stored directions point outwards. They decide which side is the front.
        const facing = corners.reduce((s, c) => s + (c.colour.n ? dot(c.colour.n, face) : 0), 0);
        const flip = facing < 0;
        const front = flip ? face.map(v => -v) : face;
        for (const c of flip ? [corners[0], corners[2], corners[1]] : corners) {
          const n = c.colour.n || front;
          const p = c.point.p.map((v, k) => v / UNITS_PER_METRE + n[k] * (still ? STAGE_LAYER_STEP : LAYER_STEP) * layer);
          const rgb = c.colour.rgba.slice(0, 3).map(v => srgbToLin(Math.min(1, v / (pic ? 128 : 255))));
          const uv = pic ? [c.uv[0] * pic.tw / pic.width, c.uv[1] * pic.th / pic.height] : [];
          const values = [...p, ...n, ...rgb, glass ? Math.min(1, c.colour.rgba[3] / 128) : 1, ...uv];
          const w = topFour(c.point.w);
          const id = values.map(Math.fround).join() + '|' + w.map(e => `${e[0]}:${Math.fround(e[1])}`).join();
          if (!index.has(id)) {
            index.set(id, index.size);
            P.push(...p); N.push(...n); C.push(...values.slice(6, 10)); U.push(...uv);
            J.push(...w.map(e => e[0])); W.push(...w.map(e => e[1]));
          }
          idx.push(index.get(id));
        }
      }
      if (!idx.length) { gltf.materials.pop(); continue; }
      const pos = new Float32Array(P);
      const span = pick => [0, 1, 2].map(k => { let v = pos[k]; for (let i = k; i < pos.length; i += 3) v = pick(v, pos[i]); return v; });
      const attributes = {
        POSITION: accessor(pos, 'VEC3', 3, 34962, { min: span(Math.min), max: span(Math.max) }),
        NORMAL: accessor(new Float32Array(N), 'VEC3', 3, 34962),
        COLOR_0: accessor(new Float32Array(C), 'VEC4', 4, 34962),
      };
      if (!still) {
        attributes.JOINTS_0 = accessor(new Uint16Array(J), 'VEC4', 4, 34962);
        attributes.WEIGHTS_0 = accessor(new Float32Array(W), 'VEC4', 4, 34962);
      }
      if (pic) attributes.TEXCOORD_0 = accessor(new Float32Array(U), 'VEC2', 2, 34962);
      gltf.meshes[0].primitives.push({ attributes, indices: accessor(new Uint32Array(idx), 'SCALAR', 1, 34963), material: gltf.materials.length - 1, mode: 4 });
    }

    const skeleton = still ? [] : bones;
    const inverse = new Float32Array(16 * skeleton.length);
    skeleton.forEach((b, i) => {
      const m = b.world.map(r => [r[0], r[1], r[2], r[3] / UNITS_PER_METRE]);
      invert(m).forEach((r, y) => r.forEach((v, x) => { inverse[16 * i + 4 * x + y] = v; }));
      inverse[16 * i + 15] = 1;
      const q = CE.rotToQuat([...b.rot[0], 0, ...b.rot[1], 0, ...b.rot[2], 0]);
      const node = { name: `joint_${String(i).padStart(3, '0')}`, translation: b.trans.map(v => v / UNITS_PER_METRE), rotation: q };
      if (b.scale.some(s => s !== 1)) node.scale = b.scale;
      gltf.nodes.push(node);
      if (b.parent < 0) gltf.scenes[0].nodes.push(i);
      else (gltf.nodes[b.parent].children = gltf.nodes[b.parent].children || []).push(i);
    });
    if (!still) gltf.skins = [{ name: 'skeleton', joints: bones.map((_, i) => i), inverseBindMatrices: accessor(inverse, 'MAT4', 16) }];
    gltf.scenes[0].nodes.push(skeleton.length);
    gltf.nodes.push(Object.assign({ name, mesh: 0 }, still ? {} : { skin: 0 }));
    if (images.size) {
      gltf.images = Array.from(images.values());
      gltf.textures = gltf.images.map((_, source) => ({ source, sampler: 0 }));
      gltf.samplers = [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }];
    }
    gltf.buffers.push({ byteLength: length });
    return CE.writeContainer(gltf, new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }

  /* One dancer, or one of the extras. pack: the file it is in. program: SLPM_620.29. */
  async function exportGlb(pack, program, dancer) {
    const entries = packEntries(pack);
    const stored = entries.filter(e => tag(e) === 'POM\0');
    const pictures = dancer.entries ? dancer.entries.map(i => entries[i]) : dancer.pictures.map(i => stored[i]);
    if (!entries[dancer.index] || pictures.some(p => !p)) throw new Error('Its files are not in the pack.');
    const model = readModel(entries[dancer.index], refineTable(program));
    return writeGlb(model, pictures.map(readPicture), dancer.name);
  }

  /* Leaves only the surfaces of one place of a stage. */
  function placeOf({ bones, triangles }, stage) {
    const under = (joint, wanted) => { for (let j = joint; j >= 0; j = bones[j].parent) if (wanted.includes(j)) return true; return false; };
    return { bones, triangles: triangles.filter(t => {
      const joint = t.corners[0].point.w.keys().next().value;
      return !under(joint, [stage.hidden]) && (!stage.joints || under(joint, stage.joints));
    }) };
  }

  /* Adds the palette the program mixes while the stage is shown. It swings between the two rows; this is the middle. */
  function withMixedPalette(pic, source, { to, rows }) {
    const size = pic.colours * 4;
    if (source.colours !== pic.colours || pic.rows !== to || rows.some(r => r >= source.rows)) throw new Error('The palettes of a picture are not as expected.');
    const palettes = new Uint8Array(pic.palettes.length + size);
    palettes.set(pic.palettes);
    for (let i = 0; i < size; i++) {
      const [a, b] = rows.map(r => source.palettes[r * size + i]);
      palettes[pic.palettes.length + i] = (a * 127 + b * 128) >> 8;
    }
    return Object.assign({}, pic, { palettes, rows: pic.rows + 1 });
  }

  /* A place of a stage with everything where the program puts it. */
  const readStage = (entries, refine, stage) => placeOf(readModel(entries[0], refine, poseOf(entries, stage)), stage);

  async function exportStageGlb(pack, program, stage) {
    const entries = packEntries(pack);
    if (stage.pictures.some(i => !entries[i])) throw new Error('Its pictures are not in the pack.');
    const place = readStage(entries, refineTable(program), stage);
    if (!place.triangles.length) throw bad('this place is not in it');
    const pictures = stage.pictures.map(i => readPicture(entries[i]));
    const { mixed } = stage;
    if (mixed) pictures[mixed.picture] = withMixedPalette(pictures[mixed.picture], readPicture(entries[mixed.from]), mixed);
    return writeGlb(place, pictures, stage.name, true);
  }

  return { PROGRAM, regionOf, dancers, extras, stages, placeOf, readStage, readMovement, withMixedPalette, exportStageGlb, packEntries, refineTable, readPicture, pictureToPng, readModel, writeGlb, exportGlb };
});
