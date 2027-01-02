/* Stages of the first Bust a Groove (Bust A Move in Japan) as .glb files; view and extract only, DOM-free.

   The game stores a stage like the second one does: program, sounds, pictures, model, camera. The model goes through
   Bag1Model.convert(), BAG2StageMesh reads it and StageExport writes the file. What is different is in this file: where
   the light tables lie in each program, which parts wait out of sight, and the dance floors, which the program draws.
   All of it was checked by running the set-up and draw routines of both discs in a processor model. It holds for those
   programs only, so a program with another checksum gets no floor and a plain light.

   Community Edition runs 12 of these programs on its added stages. readAdded() gives their light and floor; it knows a
   program by its unchanged code (see markOf). The routines of Build 78 were run the same way and drew the same tiles. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Bag1Stage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before bag1-stage.js)`);
  }

  // The game draws a stage at 1536 of 4096 and a dancer of size 1.0 at 128 of 4096.
  const SIZE = Object.freeze({ stageScale: 1536 / 4096, dancer: 128 });
  const FOLDERS = Object.freeze({ us: 'STAGEE', jp: 'STAGE' });
  const PROGRAM_HEADER = 12;
  const CE_SHIFT = 0x65f8;    // in Community Edition the program of the first game starts this many bytes further on

  // Corners of a floor tile: far left, far right, near left, near right (z grows to the far side).
  const rect = (u, v, w, h) => [[u, v], [u + w, v], [u, v + h], [u + w, v + h]];
  const turned = (r, order) => [...order].map(k => r[k]);
  // Tiles that repeat every `across` columns and `along` rows, `step` picture pixels apart.
  const repeat = (u, v, step, across, along) => (c, r) => rect(u + (c % across) * step, v + (r % along) * step, step - 1, step - 1);

  function strikeTile(c, r) {
    if (r === 0) return turned(rect(64, 64, 63, 63), '2301');
    return rect(64, r === 19 ? 64 : 0, 63, 63);
  }

  // Three boards, moved on by one each row; two rows have other boards at six places.
  function fridaTile(c, r) {
    const board = c < r ? (c - r + 28) % 3 : (c - r) % 3;
    const other = (r === 6 || r === 20) && ((c >= 6 && c <= 8) || (c >= 18 && c <= 20));
    return rect(board * 64, other ? 0 : 64, 63, 63);
  }

  // A picture of 128 x 128 over 2 x 2 tiles; four neighbours show it turned in four ways.
  function pinkyTile(c, r) {
    const up = [0, 64, 127], down = [127, 64, 0];
    const right = (c >> 1) % 2, far = (r >> 1) % 2;
    return [[0, 1], [1, 1], [0, 0], [1, 0]].map(([dx, dz]) => {
      const x = c % 2 + dx, z = r % 2 + dz;
      if (right === far) return right ? [up[x], up[z]] : [down[x], down[z]];
      return right ? [down[z], up[x]] : [up[z], down[x]];
    });
  }

  /* Robo-Z's street: one byte per tile. High half: the picture, four in a row. Low half: how it is turned. */
  const ROBO_TURNS = ['2301', '3210', '0123', '1032', '0213', '3120', '1302', '2031'];
  function roboTile(byte) {
    const picture = byte >> 4;
    let turn = byte & 15;
    if (picture > 8 || turn > 7) throw new Error('The floor map of this stage is not readable.');
    if (picture === 2 || picture === 3) turn = 2;                              // plain street, never turned
    else if ([0, 4, 5].includes(picture) && turn > 3) turn += 2;
    else if (picture === 7 && turn > 3) turn = 11 - turn;
    if (turn > 7) throw new Error('The floor map of this stage is not readable.');
    return turned(rect((picture & 3) * 64, (picture >> 2) * 64, 63, 63), ROBO_TURNS[turn]);
  }

  /* light: place of the light tables in the program, by disc. program: [length, CRC-32], by disc.
     floor: columns, rows, tile size, first x and z, picture member, palette row. */
  const STAGES = Object.freeze([
    { stem: 'HEAT', name: "Heat's stage", program: { us: [12933, 0x5183966a], jp: [13385, 0xdd43fb9d] }, light: { us: 0x3140, jp: 0x3304 },
      floor: { cols: 20, rows: 20, size: 848, x: -8480, z: -8480, slot: 0, clutRow: 3, tile: repeat(192, 0, 32, 2, 2) } },
    { stem: 'STRI', name: "Strike's stage", program: { us: [4887, 0x5487da5c], jp: [5023, 0xcea1c52f] }, light: { us: 0x10bc, jp: 0x1144 },
      floor: { cols: 12, rows: 20, size: 488, x: -2928, z: -4880, slot: 0, clutRow: 2, tile: strikeTile } },
    { stem: 'FRIE', name: "Frida's stage", program: { us: [13155, 0xd62a7ba2], jp: [13903, 0x5397326c] }, light: { us: 0x2ee4, jp: 0x31d0 },
      floor: { cols: 26, rows: 26, size: 512, x: -6656, z: -6656, slot: 0, clutRow: 0, tile: fridaTile } },
    { stem: 'HAM', name: "Hamm's stage", program: { us: [10650, 0x21677a60], jp: [11306, 0xab1b8884] }, light: { us: 0x26a8, jp: 0x2938 },
      floor: { cols: 20, rows: 20, size: 524, x: -5240, z: -5240, slot: 0, clutRow: 2, tile: repeat(100, 96, 32, 4, 2) } },
    { stem: 'KERY', name: "Kelly's stage", program: { us: [8780, 0xa68eb107], jp: [9452, 0x44fd8045] }, light: { us: 0x2050, jp: 0x22f0 },
      floor: { cols: 20, rows: 20, size: 640, x: -6400, z: -6400, slot: 0, clutRow: 1, tile: repeat(0, 64, 32, 2, 2) } },
    { stem: 'SYOW', name: "Shorty's stage", program: { us: [14343, 0x90e76511], jp: [15243, 0x1d591ede] }, light: { us: 0x34e0, jp: 0x3864 },
      turns: { 0: 3584 },
      floor: { cols: 20, rows: 20, size: 640, x: -6400, z: -6400, slot: 0, clutRow: 2, tile: repeat(64, 36, 64, 1, 1) } },
    { stem: 'PINK', name: "Pinky's stage", program: { us: [7654, 0x857d2d47], jp: [8358, 0x1b11666d] }, light: { us: 0x1c90, jp: 0x1f50 },
      floor: { cols: 20, rows: 20, size: 736, x: -7360, z: -7360, slot: 1, clutRow: 10, unlit: true, tile: pinkyTile } },
    { stem: 'KITY', name: "Kitty-N's stage", program: { us: [13336, 0x03b2a022], jp: [14064, 0x19942dc0] }, light: { us: 0x30a8, jp: 0x3380 },
      floor: { cols: 18, rows: 16, size: 640, x: -5760, z: -5120, slot: 0, clutRow: 2, tile: repeat(128, 0, 64, 2, 2),
        half: [5, 5, 6, 6, 7, 8, 8, 9, 9, 8, 8, 7, 6, 6, 5, 5] } },   // tiles drawn to each side of the middle, by row
    // Hiro's program sets the light itself, without tables, and lights the floor half as bright again as its picture.
    { stem: 'HIRO', name: "Hiro's stage", program: { us: [12000, 0x436c977b], jp: [12256, 0xe2a917dd] },
      ownLight: {
        back: [128, 128, 128],
        colour: [[2048, 3856, 4761], [2048, 4608, 0], [1536, 6336, 0]].map(row => row.map(v => v / 4096)),
        lights: [[0.7, 0.7, 0], [-0.7, -0.7, 0], [0, -1, 0]]
      },
      floor: { cols: 12, rows: 12, size: 552, x: -3312, z: -3312, slot: 1, clutRow: (c, r) => ((c + r) % 2 ? 9 : 11), bright: 192,
        tile: () => rect(192, 126, 63, 63) } },
    { stem: 'GAS', name: "Gas-O's stage", program: { us: [15702, 0x71623825], jp: [16594, 0x3c76a5c6] }, light: { us: 0x3bd8, jp: 0x3f54 },
      floor: { cols: 20, rows: 20, size: 736, x: -7360, z: -7360, slot: 1, clutRow: 3, tile: (c, r) => repeat(160, 0, 32, 3, 4)(c, (4 - r % 4) % 4) } },
    { stem: 'KAPO', name: "Capoeira's stage", program: { us: [12073, 0x5d7b8b80], jp: [12705, 0x6fd48f8d] }, light: { us: 0x2c3c, jp: 0x2eb4 },
      floor: { cols: 20, rows: 20, size: 544, x: -5440, z: -5440, slot: 0, clutRow: 0, tile: (c, r) => repeat(128, 128, 32, 4, 4)(c, (4 - r % 4) % 4) } },
    // Parts 0 to 11 are the passers-by: switched off by the set-up routine, shown one at a time while they cross the street.
    { stem: 'ROBO', name: "Robo-Z's stage", program: { us: [18134, 0x06199a68], jp: [18870, 0x83778816] }, light: { us: 0x41c4, jp: 0x44a4 },
      hidden: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      floor: { cols: 19, rows: 19, size: 480, x: -4560, z: -4560, slot: 2, clutRow: 0, map: { us: 0x4400, jp: 0x46e0 } } }
  ]);

  function stages(region) {
    return STAGES.map(s => ({ name: s.name, path: `${FOLDERS[region.id]}/ST_${s.stem}.DFS`, spec: s, region: region.id }));
  }

  // A round floor (half): the set-up routine marks the corner tiles as never drawn, on both discs.
  function buildFloor(spec, program, region) {
    const f = spec.floor;
    const tiles = [];
    for (let row = 0; row < f.rows; row++) {
      for (let col = 0; col < f.cols; col++) {
        if (f.half && Math.abs(col + 0.5 - f.cols / 2) > f.half[row]) continue;
        const uv = f.map ? roboTile(program[PROGRAM_HEADER + f.map[region] + row * f.cols + col]) : f.tile(col, row);
        const tile = { col, row, slot: f.slot, clutRow: typeof f.clutRow === 'function' ? f.clutRow(col, row) : f.clutRow, uv };
        if (f.bright) tile.colors = uv.map(() => [f.bright, f.bright, f.bright]);
        tiles.push(tile);
      }
    }
    return { tiles, size: f.size, x: f.x, z: f.z, normal: [0, 1, 0], color: [128, 128, 128], unlit: Boolean(f.unlit), behind: true };
  }

  function knownProgram(spec, program, region) {
    const [length, crc] = spec.program[region];
    return program.length === length && dep('ZipWriter', './zip-writer.js').crc32(program) === crc;
  }

  function readLight(spec, program, region) {
    if (spec.ownLight) return spec.ownLight;
    const at = PROGRAM_HEADER + spec.light[region];
    return dep('BAG2StageMesh', './stage-mesh.js').readLight(program, at, at + 0x0c, at + 0x6c);
  }

  /* The code of the first game inside a program of Community Edition, as a checksum. Words that hold an address of the
     other game differ in every build; of those only the upper half counts (of a jump only the instruction).
     moved: the gaps between those words, in base 36. */
  function codeSum(program, size, moved) {
    const code = program.slice(PROGRAM_HEADER + CE_SHIFT, PROGRAM_HEADER + CE_SHIFT + size);
    if (code.length !== size) return null;
    let word = -1;
    for (const gap of moved ? moved.split(' ') : []) {
      word += parseInt(gap, 36);
      const jump = code[word * 4 + 3] >> 2;
      code.fill(0, word * 4, word * 4 + 2);
      if (jump === 2 || jump === 3) code.set([0, jump << 2], word * 4 + 2);
    }
    return dep('ZipWriter', './zip-writer.js').crc32(code);
  }

  /* first: the program on the disc of the first game, added: the one in Community Edition. -> { size, crc, moved } */
  function markOf(first, added) {
    const size = (new DataView(first.buffer, first.byteOffset).getUint32(4, true)) & ~3;
    const gaps = [];
    let last = -1;
    for (let word = 0; word * 4 < size; word++) {
      const at = PROGRAM_HEADER + word * 4;
      if ([0, 1, 2, 3].every(k => first[at + k] === added[at + CE_SHIFT + k])) continue;
      gaps.push((word - last).toString(36));
      last = word;
    }
    const moved = gaps.join(' ');
    return { size, crc: codeSum(added, size, moved), moved };
  }

  // Printed by scripts/ce_stage_marks.cjs for Build 78.
  const CE_MARKS = Object.freeze({
    HEAT: { size: 12920, crc: 0x5e844f82, moved: '13 3 2 15 8 2 1s 3 2 3 1 1c 1 5 1 6 3 2 3 1 1c 1 7 5 w y 5 5 b z l 1 7 3 3 3 17 19 7 2 8 k 7 2b 6 x 4 l 7 39 4 x 5 z 7 p 3 q 5 g i 2u f 1 2 2 1 1 1f 20 19 1 u 2d 1 3o 9 2 2 p 5 1 k 6 1 2 y 2c 19 2o 1 1 1 s 1 2 4 f 8 n c c 50 1 1 29 4 1 s 9 6 1 u 9 6 1 t 9 6 1 t 9 6 1 v 9 6 1 r 1k 4 1 s 9 6 1 u 9 6 1 t 9 6 1 v k 1 7 1 1 1 1k 1r 7 7 7 7 7 e 7 7 12 a 2 2 l 1 g' },
    STRI: { size: 4872, crc: 0xca3f9c5d, moved: 'a 1 o 36 a 2 2 1 1 1e 23 1e 1 q 5 4 u 2j 7 18 u 12 1a 18 i 6 t 5 b i f 1 z 1t h 1 1 1 7 1 1 1 1 1 3 1 1 1 1 1 1p 1 1 1 1 1 s f' },
    FRIE: { size: 13140, crc: 0x7cd19a88, moved: '2j f 1 2 2 1 1 1d 25 2g 1 c 4 i 4 5 4 5 4 5 8 8 c 35 7 5 2 b b 1 2 q 1 i j h 1u 2d a 1c 1p 6 p 4 g 1 5 9 2 h 4 u 4 n 8 1d 5 6 6 f 2 2 3 e 1 3 1 p 5 6 6 m 2m 2 1 p l 3 1 18 8 8 1 3n m 1e 2 1 3 3 d i f 1 1h 3j 1 6 1 f 1 c 7 2 4 f 9 m c c 26 33 2 1 2v 4 1 1c d 1 m 4 1 27 h m 4 1 27 l 1 1 1 7 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 8 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 h 1 1 1 1 1 3 1 1 1 1 1 17 2 1 3 3 7 3 1 7 w m c 64 1' },
    HAM: { size: 10636, crc: 0x05f09df6, moved: '2m f 1 2 2 1 1 1f 20 19 1 u 3e w 1 u s 2 w 1r a 2 9 5 3 2 5 3 3 c 1 k 9 9 b e b b b b b b g 2 2 2 4 1 b 2 2 2 2 2 c 2 2 2 2 2 b 2 2 2 2 2 e 2 1 1 1 1 1w g k e 5 i 1 2 4 g 9 m c c 4z 1 m 4 1 27 h m 4 1 29 j 1 8 9 19 w a 8 2 9 l w 7 2 7 5 1 2 7 5 1 2 7 1 3 b 3 b g 2 7 5 1 2 7 5 1 2 11 q q g 2 9 7 3 2 4 13 f a 3 2 q w 3 2 4 u i 2 9 7 9 2 9 1p w 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 4 e 2 1 j 1 j 1 j 1 5 1 5 1 5 5 5' },
    KERY: { size: 8768, crc: 0x6906c808, moved: 'd 1 g d c 2s f 1 2 2 1 1 1f 20 19 1 u 1x 2 2 2m 9 d 1 2v 1 r 9 2 6 1 t 2 3 1 1 2 6 6 5 2 2 4 2 4 4 4 4 4 4 f 9 1 1 1 7 1 1 1 1 1 3 1 1 1 1 1 16 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 5 b 1 j 1 1m h 2 18 l 2 15 8 1 2 7 2 1 2 d 3 9 12 z x 8 1 1 6 2 1 2 d 3 9 12 j 1 u 8 1 2 6 2 1 2 d 3 9 n 12 1 2 x h 7 2 i 1 16 5 1a 19 f b a 2 s 5 f h 5 2 3 6 1c f e a a e 3' },
    SYOW: { size: 14328, crc: 0x47b9b425, moved: 'g 1 i g 1 j k 1 h 2p f 1 2 2 1 1 1f 21 1z 3 7 7 10 1 26 1 e 5 4 2 2 2 5 5 1 9 1 d 6 1 c 6 1 b g g 11 1 a 1 c 1 3h e h 1d g h 1e 2c 7 2c 1q 4 p 1 4 1 2a 3 1 4 4 21 p 1 g 1 3 1 e x 4 c 15 2 2 7 6 4 2 1 i 2 2 3 2 2 2 2 3 2 2 2 2 3 2 2 2 2 3 a 5 4s 4n i f 2 o 31 1 2 4 f 8 n c c 54 2 1e 1 1 3 1 18 f h 2 1 z 4 1 1c f 1 n 4 1 1u g 5 1 1 4 10 4 1 10 f g 2 1 z 4 1 1c f 1 n 4 1 1u g 4 1 r k 1 1 1 7 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 5 n' },
    PINK: { size: 7640, crc: 0xab6c0b9d, moved: '22 f 1 2 16 1v 17 1 x 7v 1 3 5 1r 1 2 f e 3 4 10 e 4 19 2 c 8 3 4 4 v 2 2 c 8 6 1 1 3 k 3n c 6 1 2 3 y 1a 1 3 5 2 d 6 1 1 2 2 2 7 1 1h e x 1n 10 2 4 m l w 3 e 1 c j 1 b 4 e 4 2 1 2 2 10 i 5 3 5 8 4 j x 7 1 1 1 7 1 1 1 1 1 s 6 1 2 1 2 1 2 1 5 3 3 3 3 3 5 3 3 m w 3 2' },
    KITY: { size: 13324, crc: 0xd47aed52, moved: 'a 1 j 34 f 1 2 2 1 1 1f 24 1y e 8 1 m z 2 2 1q 12 5 1 2 c 3 e 8 3 d 2 l 8 5 2 2d 2l 1 d 5 4 1l 5 9 1h e l 4 o 7 25 5 8 g c u a 1f 3 j 7 b i f 1 w 5m q 2 2 1 1 2 1 2 7 1 1p 5 e 6 8 1 2 4 g 9 m c c 50 1 1 15 4 1 t 9 6 1 u 9 6 1 t 1k 4 1 s 9 6 1 t 9 6 1 u 9 6 1 v g 1 2 4 g e j c c 4x 1 1 m 4 1 29 h m 4 1 2b l 1 1 1 7 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 8 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 5 n' },
    HIRO: { size: 11988, crc: 0xda209b73, moved: '20 f 1 2 16 1x 11 2 o 1n 1 2 q 4 z 1 2 10 4 5 8p 5 1 2 h 1j 1x 3 1 5 e 1 10 5 3 1 z 1 s 1 x 1 2 c 12 7 3 a f v 7 7 16 1n t 7 b d 5 3 3 a 1 k 3 a 1 x 3 a 1 o a 4 15 4 2 5 c 19 4 1 2 m a 6 1 2 i 1 6 8 2 2f 5 2 4 q y 1 2 5 1y 3e k 4 1 2 3 16 1l 8 5 1 2 r i 4 1 2 y 1 d 1 1 4 1 1 3 1 1 1 1 1 6 1 1 4 1 1 3 1 a 1 j 5 1 3 12 1 2 2 1 2 2 1 1m 5 6 1 1 a 5 1 g c v 1 j 3 h 1 g 8 1 g 7 7 4 7 6 1 1 3 h 2t 2 1 5 1 1 4 1 1 3 1 9 1 1 4 1 1 3 1 6 1 1 4 1 1 3 1 9 1 1 4 1 1 3 1 2 2 2' },
    GAS: { size: 15688, crc: 0x9778559f, moved: 'z 1 o i 2t f 1 2 2 1 1 1f 20 19 1 14 23 1 k k 1 k 1l 3 4 m f 2 1 3 1 u y 2 1 1b 1 3 8 1 f b 2 e 2 3 1 1 2 6 6 5 2 2 4 2 4 4 4 4 4 4 7 1 f 5 1 2 1 1 1 8 1 a c i 6 r 6 m n h k 36 p 3 a h h k h p 8 1 g h j 1a 3 a h b 1h 1b 3 1 l 9 g 1y 1f 1c 3 4 h 7 c d w e 1 d e t 3 e 5 b d y s r 2 i i i 7 1 e f h 8 i i b u 4 s g j d n 1 c g n 5 g i f u p 2 g c f a 1 e f h 5 c f k 14 b 4 c 4 c 4 4q 2 1 j 1 j 1 j 1 5 1 5 1 5 5 5 1d g 2 19 7 4 4 6 4 19 r 1c c q 1 2 9 1 1k 3 y g 2 1a 7 4 4 6 8 1a u 1k c 5 q 1 2 9 1 1k 3' },
    KAPO: { size: 12060, crc: 0x76e1a336, moved: '8 3 3 26 1 l 5 r l z 2 2 1n f 19 b 8u 1q 6 1 2 i c 2 27 e 4 1i 2 6 9 3 32 f 1 2 2 1 1 1f 20 19 1 v 1w 1 j p 1 3 7 p 1 2 4 4 1 1j 1 1 1 f 1 e 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 8 1 2 1 1 1 3 1 1 1 1 1 4 1 1s 1 3 1 e 1 2 4 l 6 8 n c c 58 1 8 25 4 1 2 17 g 4 1 14 u 5 1 r l 2 2 2 1 n 4 1 27 f 1 n 4 1 25 f n 4 1 25 11 4 1 27 s 2 1 6 1 1 d 2 m' },
    ROBO: { size: 18120, crc: 0x208d6861, moved: 'n 1 i j 1 k 3e f 1 2 2 1 1 1d 24 28 2 1 t 1 3 d 2 6s c 4 z 1f 1 1 2 3d b 3 c w r 2 2 b 17 j 7 c 1 7 1 2d f 1 1s 9 1 j 2m 27 4 1j 1 1 1 1 1 1 1 1 1 1 1 1 1 2 1 1 2 2 1 1 1 1 1 1 1 2 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 2 1 1 1 1 1 2 1 1 1 1 2 1 1 1 1 1 2 4 14 8 19 8 13 1 e 6 s c w k r b 8 k p y 1 d 7 4 r q 13 z a g d n k 5 5 1y 1 d 3 h 1 f 12 j 1 e e f 4 a a 11 e 29 2s x c 2 1 5 m 2 1 2c 5 2p g 1 2 7 p 3 b 4 b i h 1 13 6l c 1 2 4 f 9 m c c 55 1 1 j 4 1 27 h m 4 1 27 l 9 a 4 2 1 7 1 6 6 5 8 4 4 5 5 5 8 4 4 3 5 5 8 4 4 3 5 5 8 4 4 3 5 5 8 4 4 16 1 8 1 2 a 1 g 4m 1 1' }
  });

  /* program: of a stage that Community Edition added. -> { light, floor } for BAG2StageMesh, or null when not known. */
  function readAdded(program, marks = CE_MARKS) {
    if (!(program instanceof Uint8Array)) return null;
    const spec = STAGES.find(({ stem }) => marks[stem] && codeSum(program, marks[stem].size, marks[stem].moved) === marks[stem].crc);
    if (!spec) return null;
    const code = program.subarray(CE_SHIFT);     // tables now lie where the first game has them
    return { light: readLight(spec, code, 'us'), floor: buildFloor(spec, code, 'us') };
  }

  /* file: the ST_ file as it is on the disc. -> what StageExport.writeGlb takes, and the warnings. */
  function read(file, spec, region) {
    const Mesh = dep('BAG2StageMesh', './stage-mesh.js');
    const members = dep('ModelEncode', './model-encode.js').kids(file);
    const isTim = b => b.length > 8 && b[0] === 0x10 && !b[1] && !b[2] && !b[3];
    let model = 2;
    while (model < members.length && isTim(members[model])) model++;
    if (model === 2 || model >= members.length) throw new Error('The stage file has no model.');
    const children = members.slice();
    try {
      children[model] = dep('Bag1Model', './bag1-model.js').convert(members[model]);
    } catch (err) {
      throw new Error(`The stage model is not readable (${err.message})`);
    }
    const input = { children, cameraChild: model + 1, kind: null, stageScale: SIZE.stageScale, hidden: spec.hidden, turns: spec.turns };
    const program = members[0];
    const known = knownProgram(spec, program, region);
    if (known) {
      input.light = readLight(spec, program, region);
      input.floor = buildFloor(spec, program, region);
    }
    const mesh = Mesh.build(input);
    if (!mesh.triangleCount) throw new Error('The stage model is empty.');
    if (!known) mesh.warnings.push('This version of the stage is not known: the dance floor is missing and a plain light is used.');
    return { mesh, size: SIZE, stand: { place: [0, 0, 0], turn: 0 } };
  }

  function exportGlb(file, stage) {
    const data = read(file, stage.spec, stage.region);
    return Object.assign(dep('StageExport', './stage-export.js').writeGlb(data, stage.name), { warnings: data.mesh.warnings });
  }

  return { SIZE, STAGES, stages, buildFloor, markOf, readAdded, read, exportGlb };
});
