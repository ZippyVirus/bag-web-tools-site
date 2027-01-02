/*
 * Bust a Groove 2 (PS1) stage dance-floor builder (DOM-free).
 *
 * Reads a stage program's floor light and tile tables and produces the drawn
 * floor tile grid for BAG2StageMesh.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageFloor = api;
})(globalThis, function () {
  'use strict';

  const PROGRAM_BASE = 0x801db1b8;
  const HEADER_SIZE = 12;

  const FLOOR_SPEC = {
    1:  { cols: 24, rows: 30, size: 640, x: -7680, z: -9600, behind: false, light: 0x801e39a0 },
    2:  { cols: 20, rows: 20, size: 640, x: -6400, z: -6400, behind: true,  light: 0x801e4438 },
    4:  { cols: 12, rows: 24, size: 440, x: -2640, z: -3520, behind: true,  light: 0x801e6964 },
    6:  { cols: 20, rows: 20, size: 440, x: -4400, z: -4400, behind: true,  light: 0x801e2828 },
    7:  { cols: 16, rows: 19, size: 632, x: -5056, z: -6004, behind: true,  light: 0x801e42f0 },
    9:  { cols: 10, rows: 14, size: 736, x: -3680, z: -5152, behind: true,  light: 0x801e2dec },
    10: { behind: false, light: 0x801db240 },
    12: { cols: 32, rows: 32, size: 440, x: -7040, z: -7040, behind: true,  light: 0x801e83ec }
  };

  function addrOffset(addr) {
    return addr - PROGRAM_BASE + HEADER_SIZE;
  }

  function needBytes(program, off, len) {
    if (off < 0 || off + len > program.length) {
      throw new Error('Stage program is too short for floor data.');
    }
  }

  function rectRaw(u, v, w, h) {
    return [
      [u, v],
      [u + w, v],
      [u, v + h],
      [u + w, v + h]
    ];
  }

  function rect(u, v, w, h) {
    return [
      [u & 255, v & 255],
      [(u + w) & 255, v & 255],
      [u & 255, (v + h) & 255],
      [(u + w) & 255, (v + h) & 255]
    ];
  }

  function perm(r, a, b, c, d) {
    return [r[a], r[b], r[c], r[d]];
  }

  function buildTilesKind1(program, cols, rows) {
    const tableOff = addrOffset(0x801e39b8);
    needBytes(program, tableOff, 8);
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r < 7) continue;
        if (r <= 9 && (c < 10 || c > 15)) continue;
        if (r >= 20 && (c < 9 || c > 14)) continue;

        const mid = r >= 10 && r <= 19;
        const front = c >= 9 && c <= 14 && r >= 27 && r <= 29;
        let part = 0;
        if (mid && (c === 0 || c === 23)) part = 3;
        else if (mid && (c === 1 || c === 22)) part = 2;
        else if (mid && (c === 2 || c === 21)) part = 1;
        else if (front) part = r - 26;

        const u = program[tableOff + 2 * part];
        const v = program[tableOff + 2 * part + 1];
        let uv = rect(u, v, 63, 63);
        if (mid && c >= 21 && c <= 23) uv = perm(uv, 1, 0, 3, 2);
        else if (front) uv = perm(uv, 0, 2, 1, 3);

        tiles.push({ col: c, row: r, slot: 1, clutRow: 1, uv });
      }
    }
    return tiles;
  }

  function buildTilesKind2(cols, rows) {
    const A = rect(200, 128, 55, 55);
    const B = rect(56, 56, 55, 55);
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let slot, clutRow, uv;
        if (r === 0 && c === 0) {
          slot = 5; clutRow = 6; uv = perm(A, 0, 2, 1, 3);
        } else if (r === 0 && c === 19) {
          slot = 5; clutRow = 6; uv = perm(A, 2, 0, 3, 1);
        } else if (r === 19 && c === 0) {
          slot = 5; clutRow = 6; uv = perm(A, 1, 3, 0, 2);
        } else if (r === 19 && c === 19) {
          slot = 5; clutRow = 6; uv = perm(A, 3, 1, 2, 0);
        } else if (c === 0) {
          slot = 5; clutRow = 6; uv = perm(B, 1, 3, 0, 2);
        } else if (c === 19) {
          slot = 5; clutRow = 6; uv = perm(B, 3, 1, 2, 0);
        } else if (r === 0) {
          slot = 5; clutRow = 6; uv = perm(B, 2, 3, 0, 1);
        } else if (r === 19) {
          slot = 5; clutRow = 6; uv = perm(B, 0, 1, 2, 3);
        } else if (r % 3 === 0 && (c < 6 || c > 13)) {
          slot = 5; clutRow = 1; uv = rect(0, 56, 55, 55);
        } else {
          slot = 2; clutRow = 4; uv = rect(141, 200, 55, 55);
        }
        tiles.push({ col: c, row: r, slot, clutRow, uv });
      }
    }
    return tiles;
  }

  function buildTilesKind4(program, cols, rows) {
    const tableOff = addrOffset(0x801e6f40);
    needBytes(program, tableOff, 18);
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const b = program[tableOff + (r >> 2) * 3 + (c >> 2)];
        let s = rectRaw(128 + (b & 1) * 64, 64 + (b & 6) * 32, 63, 63);
        const turn = b >> 3;
        if (turn === 1) s = perm(s, 2, 0, 3, 1);
        else if (turn === 2) s = perm(s, 3, 2, 1, 0);
        else if (turn === 3) s = perm(s, 1, 3, 0, 2);

        const dAu = (s[1][0] - s[0][0]) >> 2;
        const dAv = (s[1][1] - s[0][1]) >> 2;
        const dBu = (s[2][0] - s[0][0]) >> 2;
        const dBv = (s[2][1] - s[0][1]) >> 2;
        const i = c & 3;
        const j = 3 - (r & 3);
        const at = (a, bStep) => [
          (s[0][0] + a * dAu + bStep * dBu) & 255,
          (s[0][1] + a * dAv + bStep * dBv) & 255
        ];
        const uv = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
        tiles.push({ col: c, row: r, slot: 4, clutRow: 7, uv });
      }
    }
    return tiles;
  }

  function buildTilesKind6(cols, rows) {
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        tiles.push({
          col: c,
          row: r,
          slot: 0,
          clutRow: 5,
          uv: rect(192 + (c & 1) * 32, (r & 1) * 32, 31, 31)
        });
      }
    }
    return tiles;
  }

  function buildTilesKind7(cols, rows) {
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r < 3) continue;
        if (r === 3 && c >= 4 && c <= 11) continue;

        let slot, clutRow, uv;
        if (r <= 11 && c === 3) {
          slot = 2; clutRow = 3; uv = rect(128, 0, 55, 55);
        } else if (r <= 11 && c === 12) {
          slot = 2; clutRow = 3; uv = perm(rect(128, 0, 55, 55), 1, 0, 3, 2);
        } else if (r >= 4 && r <= 11 && c >= 4 && c <= 7) {
          slot = 2; clutRow = 0; uv = perm(rect((c - 4) * 32, (r - 4) * 32, 31, 31), 2, 3, 0, 1);
        } else if (r >= 4 && r <= 11 && c >= 8 && c <= 11) {
          slot = 2; clutRow = 0; uv = perm(rect((11 - c) * 32, (r - 4) * 32, 31, 31), 3, 2, 1, 0);
        } else {
          slot = 1;
          if ((r >= 14 && r <= 15 && c >= 0 && c <= 4) || (r >= 16 && r <= 18 && c >= 3 && c <= 4)) {
            clutRow = 14;
          } else if (r >= 16 && r <= 18 && c >= 0 && c <= 2) {
            clutRow = 15;
          } else {
            clutRow = 5;
          }
          uv = rect(200, 200, 55, 55);
        }
        tiles.push({ col: c, row: r, slot, clutRow, uv });
      }
    }
    return tiles;
  }

  function buildTilesKind9(program, cols, rows) {
    const idxOff = addrOffset(0x801e2df8);
    const uvBase = addrOffset(0x801db218);
    needBytes(program, idxOff, cols * rows * 2 - 1); // the disc leaves out the last byte, a zero
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const at = idxOff + 2 * (r * 10 + c);
        const n = program[at] | ((program[at + 1] || 0) << 8);
        const uvOff = uvBase + 4 * n;
        needBytes(program, uvOff, 3);
        const u = program[uvOff];
        const v = program[uvOff + 2];
        tiles.push({
          col: c,
          row: r,
          slot: 0,
          clutRow: 11,
          uv: rect(u, v, 47, 39)
        });
      }
    }
    return tiles;
  }

  // Round floor: 17 octagonal rings, 8 centre triangles then 16 rings of 8 quads.
  function buildTilesKind10() {
    const radii = [312];
    for (let n = 1; n <= 16; n++) {
      const c = Math.round(4096 * Math.cos((120 * n * 2 * Math.PI) / 4096));
      radii.push(radii[n - 1] + 312 + ((c * -39) >> 10));
    }

    const rings = radii.map(r => {
      const pts = [];
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        pts.push([
          Math.round(-r * Math.sin(a)) || 0,
          Math.round(-r * Math.cos(a)) || 0
        ]);
      }
      return pts;
    });

    const uvEven = k => [255, (227 + Math.floor((k * -54693) / 4096)) & 255];
    const uvOdd = k => [
      (255 + Math.floor((k * -37345) / 4096)) & 255,
      (227 + Math.floor((k * -37827) / 4096)) & 255
    ];

    const tiles = [];
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) & 7;
      const even = (i & 1) === 0 ? i : j;
      const odd = (i & 1) === 0 ? j : i;
      tiles.push({
        points: [rings[0][even].slice(), rings[0][odd].slice(), [0, 0]],
        slot: 0,
        clutRow: 2,
        uv: [uvEven(1), uvOdd(1), [255, 227]]
      });
    }

    for (let n = 0; n < 16; n++) {
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) & 7;
        const even = (i & 1) === 0 ? i : j;
        const odd = (i & 1) === 0 ? j : i;
        tiles.push({
          points: [
            rings[n + 1][even].slice(),
            rings[n + 1][odd].slice(),
            rings[n][even].slice(),
            rings[n][odd].slice()
          ],
          slot: 0,
          clutRow: 2,
          uv: [uvEven(n + 2), uvOdd(n + 2), uvEven(n + 1), uvOdd(n + 1)]
        });
      }
    }
    return tiles;
  }

  function buildTilesKind12(cols, rows) {
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        tiles.push({
          col: c,
          row: r,
          slot: 0,
          clutRow: 3,
          uv: rect(208 + (c & 1) * 48, 48 + (r & 1) * 48, 47, 47)
        });
      }
    }
    return tiles;
  }

  // Hiro's light-up floor: 14 x 14 tiles on a platform of three steps. The
  // corners come from a point list in the stage model; the program holds two
  // edge tables (4 point numbers, then the tile's row and column in the light
  // table). The model stores the two upper steps raised; during a match all three
  // lie flat on the lowest level (seen in the running game), and so do the tiles.
  // The colours are the pattern the stage starts with, a checkerboard.
  function buildTilesKind8(program, corners) {
    const at = i => corners[i].map(v => v >> 2);   // the game draws the model at a quarter of its size
    const step = at(17)[0] - at(13)[0];
    const wide = step * 2;
    const [gridX, , gridZ] = at(21);
    const level = at(13)[1];   // flat during a match
    const line = (count, fn) => Array.from({ length: count }, (_, i) => fn(i));

    const outerX = i => i < 2 ? at(13)[0] + i * step
      : i < 13 ? gridX + (i - 2) * wide : at(18)[0] + (i - 12) * step;
    const outer = [];
    for (const z of [at(13)[2], at(17)[2], at(16)[2], at(12)[2]]) {
      outer.push(...line(15, i => [outerX(i), z]));
    }
    for (const [x, z] of [[10, 18], [14, 18], [17, 21], [13, 21]]) {
      outer.push(...line(11, i => [at(x)[0], at(z)[2] + i * wide]));
    }

    const middleX = i => i === 0 ? at(17)[0] : i < 12 ? gridX + (i - 1) * wide : at(14)[0];
    const middle = [];
    for (const z of [at(17)[2], at(21)[2], at(20)[2], at(16)[2]]) {
      middle.push(...line(13, i => [middleX(i), z]));
    }
    for (const [x, z] of [[14, 18], [18, 18], [21, 21], [17, 21]]) {
      middle.push(...line(9, i => [at(x)[0], at(z)[2] + (i + 1) * wide]));
    }

    const evenOff = addrOffset(0x801e44ec);
    const oddOff = addrOffset(0x801e44e8);
    needBytes(program, oddOff, 8);
    const tiles = [];
    const add = (row, col, height, points) => tiles.push({
      col, row, slot: 2, paletteSlot: 5,
      clutRow: program[(row + col) & 1 ? oddOff : evenOff],
      points: points.map(([x, z]) => [x, height, z]),
      uv: rect(0, 128, 55, 55)
    });
    const addRing = (table, count, points, height) => {
      const off = addrOffset(table);
      needBytes(program, off, count * 8);
      for (let i = 0; i < count; i++) {
        const e = program.subarray(off + i * 8, off + i * 8 + 6);
        const quad = [e[0], e[1], e[2], e[3]].map(n => points[n]);
        if (quad.some(p => !p)) throw new Error('Floor table names a point that does not exist.');
        add(e[4], e[5], height, quad);
      }
    };
    addRing(0x801e41e8, 52, outer, level);
    addRing(0x801e4388, 44, middle, level);
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        const x = gridX + c * wide;
        const z = gridZ + r * wide;
        add(r + 2, c + 2, level, [[x, z], [x + wide, z], [x, z + wide], [x + wide, z + wide]]);
      }
    }
    return tiles;
  }

  // Robo-Z Gold's water: 6 grids (five 4 x 4 and one 8 x 8 pool = 144 tiles).
  // Corner indices in the program point into the model's point list (used raw).
  function buildTilesKind11(program, corners) {
    const rectOff = addrOffset(0x801e6414);
    const cornerOff = addrOffset(0x801e6540);
    needBytes(program, rectOff, 8);
    needBytes(program, cornerOff, 48);

    const dv = new DataView(program.buffer, program.byteOffset, program.byteLength);
    const u = dv.getUint16(rectOff, true);
    const v = dv.getUint16(rectOff + 2, true);
    const w = dv.getUint16(rectOff + 4, true);
    const h = dv.getUint16(rectOff + 6, true);
    const tileUv = rect(u, v, w - 1, h - 1);

    const tiles = [];
    for (let g = 0; g < 6; g++) {
      const shift = g === 5 ? 3 : 2;
      const n = 1 << shift;
      const A = corners[dv.getUint16(cornerOff + g * 8, true)];
      const B = corners[dv.getUint16(cornerOff + g * 8 + 2, true)];
      const C = corners[dv.getUint16(cornerOff + g * 8 + 4, true)];
      const D = corners[dv.getUint16(cornerOff + g * 8 + 6, true)];
      if (!A || !B || !C || !D) {
        throw new Error('Floor table names a point that does not exist.');
      }

      const top = [];
      const bot = [];
      for (let i = 0; i <= n; i++) {
        top.push([
          A[0] + i * ((B[0] - A[0]) >> shift),
          A[1] + i * ((B[1] - A[1]) >> shift),
          A[2] + i * ((B[2] - A[2]) >> shift)
        ]);
        bot.push([
          C[0] + i * ((D[0] - C[0]) >> shift),
          C[1] + i * ((D[1] - C[1]) >> shift),
          C[2] + i * ((D[2] - C[2]) >> shift)
        ]);
      }

      const grid = [];
      for (let r = 0; r <= n; r++) {
        const row = [];
        for (let c = 0; c <= n; c++) {
          row.push([
            top[c][0] + r * ((bot[c][0] - top[c][0]) >> shift),
            top[c][1] + r * ((bot[c][1] - top[c][1]) >> shift),
            top[c][2] + r * ((bot[c][2] - top[c][2]) >> shift)
          ]);
        }
        grid.push(row);
      }

      const blackTop = g === 0 || g === 1 || g === 2;
      const blackBottom = g === 3 || g === 4 || g === 5;
      const blackLeft = g === 0 || g === 3;
      const blackRight = g === 2 || g === 4;
      const ptColor = (r, c) =>
        (blackTop && r === 0) || (blackBottom && r === n) ||
        (blackLeft && c === 0) || (blackRight && c === n)
          ? [0, 0, 0]
          : [0, 10, 23];

      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          tiles.push({
            col: c,
            row: r,
            slot: 5,
            clutRow: 0,
            points: [
              grid[r][c].slice(),
              grid[r][c + 1].slice(),
              grid[r + 1][c].slice(),
              grid[r + 1][c + 1].slice()
            ],
            uv: tileUv.map(p => p.slice()),
            colors: [
              ptColor(r, c),
              ptColor(r, c + 1),
              ptColor(r + 1, c),
              ptColor(r + 1, c + 1)
            ]
          });
        }
      }
    }
    return tiles;
  }

  // Tsutomu's terrace: 7 x 5 stone tiles and a railing on three sides. The corners
  // and rail heights are empty nodes of the platform (node 21); the points are in
  // the platform's own space, so the caller moves them along with the ride.
  function buildTilesKind3(nodes) {
    const at = i => nodes[i].translation;
    const base = at(27), right = at(25), front = at(26), back = at(24);
    const between = (a, b, i, n) => Math.trunc(((b - a) * i) / n);
    const tiles = [];
    const deck = (c, r) => [0, 2].map(k =>
      (base[k] + between(base[k], right[k], c, 7) + between(base[k], front[k], r, 5)) >> 2);
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 7; c++) {
        tiles.push({
          col: c, row: r, slot: 5, clutRow: (r + c) & 1 ? 12 : 9,
          points: [deck(c, r), deck(c + 1, r), deck(c, r + 1), deck(c + 1, r + 1)],
          uv: rect(64, 192, 63, 63)
        });
      }
    }

    const heights = [at(23)[1] >> 2, at(22)[1] >> 2, 0];
    for (const [from, to] of [[front, base], [base, right], [right, back]]) {
      const post = (i, h) => [
        (from[0] + between(from[0], to[0], i, 4)) >> 2, heights[h], (from[2] + between(from[2], to[2], i, 4)) >> 2
      ];
      for (let i = 0; i < 4; i++) {
        for (let h = 0; h < 2; h++) {
          tiles.push({
            slot: 5, clutRow: 3, twoSided: true,
            points: [post(i, h), post(i + 1, h), post(i, h + 1), post(i + 1, h + 1)],
            uv: rect(152, 128 + h * 32, 103, 32),
            colors: [[128, 128, 128], [128, 128, 128], [128, 128, 128], [128, 128, 128]]
          });
        }
      }
    }
    return tiles;
  }

  function readUpNormal(program, off) {
    needBytes(program, off, 6);
    const dv = new DataView(program.buffer, program.byteOffset, program.byteLength);
    const normal = [0, 2, 4].map(i => dv.getInt16(off + i, true) / 4096);
    if (normal[0] !== 0 || normal[1] !== 1 || normal[2] !== 0) {
      throw new Error('Floor normal is not upward; stage program data may have moved.');
    }
    return normal;
  }

  function build(input) {
    const kind = input && typeof input === 'object' ? input.kind : undefined;
    if (kind === 8) {
      const corners = input.corners;
      if (!Array.isArray(corners) || corners.length < 22) return null;
      if (!(input.program instanceof Uint8Array)) {
        throw new Error('Stage program must be a Uint8Array.');
      }
      // The game draws these tiles at full brightness, without stage light.
      return { kind, behind: false, unlit: true, tiles: buildTilesKind8(input.program, corners) };
    }
    if (kind === 3) {
      const nodes = input.nodes;
      if (!Array.isArray(nodes) || nodes.length < 28) return null;
      if (!(input.program instanceof Uint8Array)) {
        throw new Error('Stage program must be a Uint8Array.');
      }
      const normal = readUpNormal(input.program, addrOffset(0x801e2104));
      const at = addrOffset(0x801db1fc);
      needBytes(input.program, at, 3);
      return {
        kind, behind: false, onRide: true, normal,
        color: Array.from(input.program.subarray(at, at + 3)),
        tiles: buildTilesKind3(nodes)
      };
    }
    if (kind === 11) {
      if (!(input.program instanceof Uint8Array)) {
        throw new Error('Stage program must be a Uint8Array.');
      }
      const corners = input.corners;
      if (!Array.isArray(corners) || corners.length === 0) {
        throw new Error('Stage model has no floor corner points.');
      }
      return { kind, behind: false, unlit: true, tiles: buildTilesKind11(input.program, corners) };
    }
    if (typeof kind !== 'number' || !Object.prototype.hasOwnProperty.call(FLOOR_SPEC, kind)) {
      return null;
    }
    const spec = FLOOR_SPEC[kind];

    const program = input.program;
    if (!(program instanceof Uint8Array)) {
      throw new Error('Stage program must be a Uint8Array.');
    }

    const lightOff = addrOffset(spec.light);
    needBytes(program, lightOff, 11);

    const normal = readUpNormal(program, lightOff);
    const color = [program[lightOff + 8], program[lightOff + 9], program[lightOff + 10]];

    if (kind === 10) {
      return {
        kind,
        behind: spec.behind,
        normal,
        color,
        tiles: buildTilesKind10()
      };
    }

    let tiles;
    if (kind === 1) tiles = buildTilesKind1(program, spec.cols, spec.rows);
    else if (kind === 2) tiles = buildTilesKind2(spec.cols, spec.rows);
    else if (kind === 4) tiles = buildTilesKind4(program, spec.cols, spec.rows);
    else if (kind === 6) tiles = buildTilesKind6(spec.cols, spec.rows);
    else if (kind === 7) tiles = buildTilesKind7(spec.cols, spec.rows);
    else if (kind === 9) tiles = buildTilesKind9(program, spec.cols, spec.rows);
    else tiles = buildTilesKind12(spec.cols, spec.rows);

    return {
      kind,
      cols: spec.cols,
      rows: spec.rows,
      size: spec.size,
      x: spec.x,
      z: spec.z,
      behind: spec.behind,
      normal,
      color,
      tiles
    };
  }

  return { build };
});
