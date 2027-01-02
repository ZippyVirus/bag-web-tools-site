/*
 * Bust a Groove 2 (PS1) stage 3D model builder (DOM-free).
 *
 * Reads a stage's model and TIM texture members via BAG2Model and produces plain
 * typed-array batches ready for a WebGL renderer, in stage camera coordinates.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(
    isNode ? require('./bag2-model.js') : root.BAG2Model,
    isNode ? require('./stage-floor.js') : root.BAG2StageFloor
  );
  if (isNode) module.exports = api;
  else root.BAG2StageMesh = api;
})(globalThis, function (BAG2Model, BAG2StageFloor) {
  'use strict';

  const ROT_TO_RAD = (2 * Math.PI) / 4096;
  const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const TRI_CORNERS = [[0, 1, 2]];
  const QUAD_CORNERS = [[0, 1, 2], [1, 3, 2]];
  const FLOOR_CORNERS = [[0, 2, 1], [1, 2, 3]];
  const PROGRAM_BASE = 0x801db1b8;
  const HEADER_SIZE = 12;

  function blockSpec(addr) {
    return { back: addr, colour: addr + 0x0c, angles: addr + 0x6c };
  }

  // Per-stage light block addresses (kind 8 has none; kind 0 lays its block out differently).
  const LIGHT_SPEC = {
    0:  { back: 0x801e5260, colour: 0x801e5268, angles: 0x801e52a8 },
    1:  blockSpec(0x801e37c0),
    2:  blockSpec(0x801e4368),
    3:  blockSpec(0x801e1da8),
    4:  blockSpec(0x801e6804),
    5:  blockSpec(0x801e3f10),
    6:  blockSpec(0x801e26c0),
    7:  blockSpec(0x801e421c),
    9:  blockSpec(0x801e2534),
    10: blockSpec(0x801e26e0),
    11: blockSpec(0x801e61d4),
    12: blockSpec(0x801e7938)
  };

  // The game draws a stage's objects, places included, at a quarter of the model's
  // size (1024 of 4096). A few objects have a size of their own, by kind and object.
  const STAGE_SCALE = 1024 / 4096;
  const OBJECT_SCALE = { 1: { 0: 768 / 4096 }, 4: { 2: 684 / 4096 } };

  // Places and y-turns the game gives an object during a match, in game units, by kind and object.
  // Hiro's three platform steps lie flat on one level; Robo-Z Gold places the helicopter and towers.
  const HELICOPTER_PLACE = [-1500, 1670, 700];
  const HELICOPTER_TURN = 1243;
  const OBJECT_PLACE = {
    8: { 2: [0, -400, 0], 3: [0, -400, 0] },
    11: { 0: HELICOPTER_PLACE, 6: [-11160, 590, 710], 7: [-11160, 590, -963] }
  };
  const OBJECT_TURN = {
    11: { 0: HELICOPTER_TURN }
  };

  // Nodes the game keeps switched off during a match, by kind (seen in the running game).
  const HIDDEN_NODES = {
    0: [30, 33, 52, 68],
    1: [10, 11, 19],
    2: [7],
    3: [15, 16, 17, 18, 19, 28, 29, 30, 31, 32, 33, 34],
    4: [10],
    5: [1, 2, 3, 4, 5, 31],
    6: [0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21],
    7: [7, 8, 9, 10, 11],
    8: [0, 1, 2, 3, 4, 5, 7, 8],
    9: [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 13, 16, 17, 21, 26, 29, 30, 34, 36, 37, 38, 39, 40, 49, 50, 51, 52, 53],
    10: [0, 1, 2, 3, 4, 5, 6, 7, 10, 11],   // 0 to 7: the visitor that only walks in now and then
    11: [6, 9, 12, 15, 16, 27, 35, 36]
  };

  const GENERIC_LIGHT = {
    back: [128, 128, 128],
    colour: [[1, -0.5, 0], [1, -0.5, 0], [1, -0.5, 0]],
    lights: [[0.7, 0.7, 0], [-0.7, -0.7, 0], [0, 0, 0]]
  };

  function normZero(v) {
    return v === 0 ? 0 : v;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function addrOffset(addr) {
    return addr - PROGRAM_BASE + HEADER_SIZE;
  }

  function lightDir(ay, az) {
    const ry = ay * ROT_TO_RAD;
    const rz = az * ROT_TO_RAD;
    const cz = Math.cos(rz);
    return [
      normZero(cz * Math.cos(ry)),
      normZero(-Math.sin(rz)),
      normZero(cz * Math.sin(ry))
    ];
  }

  function readStageLight(kind, program) {
    if (!Number.isInteger(kind) || !Object.prototype.hasOwnProperty.call(LIGHT_SPEC, kind)) {
      return null;
    }
    const spec = LIGHT_SPEC[kind];
    return readLight(program, addrOffset(spec.back), addrOffset(spec.colour), addrOffset(spec.angles));
  }

  // The three tables of a stage's light, by their place in the program member.
  function readLight(program, backOff, colourOff, angleOff) {
    if (!(program instanceof Uint8Array)) return null;
    if (backOff < 0 || backOff + 3 > program.length) return null;
    if (colourOff < 0 || colourOff + 18 > program.length) return null;
    if (angleOff < 0 || angleOff + 24 > program.length) return null;

    const back = [program[backOff], program[backOff + 1], program[backOff + 2]];
    const dv = new DataView(program.buffer, program.byteOffset, program.byteLength);
    const colour = [];
    let allZeroMat = true;
    for (let r = 0; r < 3; r++) {
      const row = [];
      for (let c = 0; c < 3; c++) {
        const raw = dv.getInt16(colourOff + (r * 3 + c) * 2, true);
        if (Math.abs(raw) > 16384) return null;
        if (raw !== 0) allZeroMat = false;
        row.push(raw / 4096);
      }
      colour.push(row);
    }
    if (back[0] === 0 && back[1] === 0 && back[2] === 0 && allZeroMat) return null;

    // Only angle records 0 and 2 are used; light 2 is the opposite of light 1.
    const l1 = lightDir(dv.getInt16(angleOff + 2, true), dv.getInt16(angleOff + 4, true));
    const l2 = [normZero(-l1[0]), normZero(-l1[1]), normZero(-l1[2])];
    const l3 = lightDir(dv.getInt16(angleOff + 18, true), dv.getInt16(angleOff + 20, true));
    return { back, colour, lights: [l1, l2, l3] };
  }

  function evalLightFactor(light, n, spec) {
    let i0 = dot(light.lights[0], n); if (i0 < 0) i0 = 0;
    let i1 = dot(light.lights[1], n); if (i1 < 0) i1 = 0;
    let i2 = dot(light.lights[2], n); if (i2 < 0) i2 = 0;
    if (spec !== null && spec !== undefined) {
      for (let s = 0; s < spec; s++) {
        i0 *= i0;
        i1 *= i1;
        i2 *= i2;
      }
    }
    const b = light.back;
    const c = light.colour;
    return [
      clamp(b[0] / 256 + c[0][0] * i0 + c[0][1] * i1 + c[0][2] * i2, 0, 8),
      clamp(b[1] / 256 + c[1][0] * i0 + c[1][1] * i1 + c[1][2] * i2, 0, 8),
      clamp(b[2] / 256 + c[2][0] * i0 + c[2][1] * i1 + c[2][2] * i2, 0, 8)
    ];
  }

  // Rotation Rz * Ry * Rx (X applied first, column vectors, 4096 = 360 deg).
  function rotZYX(ax, ay, az) {
    const rx = ax * ROT_TO_RAD;
    const ry = ay * ROT_TO_RAD;
    const rz = az * ROT_TO_RAD;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return [
      cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
      sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
      -sy,     cy * sx,                cy * cx
    ];
  }

  function mat3Mul(a, b) {
    return [
      a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
      a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
      a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
      a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
      a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
      a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
      a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
      a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
      a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
    ];
  }

  function rotY(t) {
    const r = t * ROT_TO_RAD;
    const c = Math.cos(r);
    const s = Math.sin(r);
    return [
      c, 0, s,
      0, 1, 0,
      -s, 0, c
    ];
  }

  function applyFrame(frame, point) {
    if (!frame) return [point[0], point[1], point[2]];
    const p = frame.place || [0, 0, 0];
    const turn = frame.turn || 0;
    if (turn === 0) {
      return [
        normZero(point[0] + p[0]),
        normZero(point[1] + p[1]),
        normZero(point[2] + p[2])
      ];
    }
    const r = turn * ROT_TO_RAD;
    const c = Math.cos(r);
    const s = Math.sin(r);
    const x = point[0], y = point[1], z = point[2];
    return [
      normZero(c * x + s * z + p[0]),
      normZero(y + p[1]),
      normZero(-s * x + c * z + p[2])
    ];
  }

  function viewFrames(mesh, slot) {
    if (!mesh || typeof mesh !== 'object') return { camera: null, dancers: null };
    const kind = mesh.kind;
    if (kind === 3) {
      if (!mesh.ride) return { camera: null, dancers: null };
      if (slot === 27 || slot === 28) return { camera: null, dancers: mesh.ride };
      return { camera: mesh.ride, dancers: null };
    }
    if (kind === 5) {
      if (!mesh.ride) return { camera: null, dancers: null };
      if (slot === 0 || slot === 16) return { camera: null, dancers: mesh.ride };
      return { camera: mesh.ride, dancers: null };
    }
    if (kind === 11 && Number.isInteger(slot)) {
      if (slot >= 1 && slot <= 3) {
        return { camera: { place: HELICOPTER_PLACE.slice(), turn: (HELICOPTER_TURN + 1024) & 4095 }, dancers: null };
      }
      if (slot >= 4 && slot <= 9) {
        return { camera: { place: HELICOPTER_PLACE.slice(), turn: (HELICOPTER_TURN + 3072) & 4095 }, dancers: null };
      }
    }
    return { camera: null, dancers: null };
  }

  function mat3Vec(m, x, y, z) {
    return [
      m[0] * x + m[1] * y + m[2] * z,
      m[3] * x + m[4] * y + m[5] * z,
      m[6] * x + m[7] * y + m[8] * z
    ];
  }

  function emptyBounds() {
    return {
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity],
      hasPoint: false
    };
  }

  function extendBounds(b, pt) {
    for (let i = 0; i < 3; i++) {
      if (pt[i] < b.min[i]) b.min[i] = pt[i];
      if (pt[i] > b.max[i]) b.max[i] = pt[i];
    }
    b.hasPoint = true;
  }

  function finishBounds(b, fallbackZero) {
    if (!b.hasPoint) {
      return fallbackZero ? { min: [0, 0, 0], max: [0, 0, 0] } : null;
    }
    return {
      min: [normZero(b.min[0]), normZero(b.min[1]), normZero(b.min[2])],
      max: [normZero(b.max[0]), normZero(b.max[1]), normZero(b.max[2])]
    };
  }

  /* input: children, cameraChild (the model is the member before it), kind, stageScale, showHidden. A stage of the first
     game (bag1-stage.js) has no kind and brings its own light, floor, hidden (nodes) and turns (by object). */
  function build(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('Stage input is missing.');
    }
    const { children, cameraChild, kind } = input;
    if (!Array.isArray(children) || !Number.isInteger(cameraChild)) {
      throw new Error('Stage model member is missing.');
    }
    const modelIndex = cameraChild - 1;
    if (modelIndex < 0 || modelIndex >= children.length) {
      throw new Error('Stage model member is missing.');
    }
    const modelBytes = children[modelIndex];
    if (!(modelBytes instanceof Uint8Array) || modelBytes.length === 0) {
      throw new Error('Stage model member is missing.');
    }

    let model;
    try {
      model = BAG2Model.parseModel(modelBytes, { allowZeroPadding: true, allPrimitives: true });
    } catch (err) {
      throw new Error(`Could not parse stage model: ${err && err.message ? err.message : String(err)}`);
    }

    const warnings = [];
    const stageScale = typeof input.stageScale === 'number' && Number.isFinite(input.stageScale) && input.stageScale > 0
      ? input.stageScale
      : STAGE_SCALE;
    const hidden = new Set(input.showHidden ? [] : input.hidden || HIDDEN_NODES[kind] || []);
    const objectScales = OBJECT_SCALE[kind] || {};
    const objectPlaces = Object.assign({}, OBJECT_PLACE[kind] || {});
    const objectTurns = Object.assign({}, input.turns || OBJECT_TURN[kind] || {});
    let ride = null;
    if (kind === 3) {
      if (model.roots.length > 5) {
        const rideNode = model.nodes[model.roots[5]];
        if (rideNode) {
          ride = {
            place: [
              0,
              normZero(rideNode.translation[1] * stageScale),
              normZero(rideNode.translation[2] * stageScale)
            ],
            turn: 0
          };
        }
      }
    } else if (kind === 5) {
      const ptsNode = model.nodes[20] && Array.isArray(model.nodes[20].points)
        ? model.nodes[20]
        : model.nodes.find(n => Array.isArray(n.points));
      const pts = ptsNode ? ptsNode.points : null;
      if (model.roots.length > 0 && Array.isArray(pts) && pts.length >= 13) {
        const p = [pts[11][0] >> 2, pts[11][1] >> 2, pts[11][2] >> 2];
        const q = [pts[12][0] >> 2, pts[12][1] >> 2, pts[12][2] >> 2];
        const heading = Math.round(1024 - Math.atan2(q[2] - p[2], q[0] - p[0]) / ROT_TO_RAD) & 4095;
        objectPlaces[0] = [p[0], p[1] + 30, p[2]];
        objectTurns[0] = heading;
        ride = {
          place: [p[0], p[1] + 30 + 130, p[2]],
          turn: (heading + 2048) & 4095
        };
      }
    }
    const hasLightSpec = Number.isInteger(kind) && Object.prototype.hasOwnProperty.call(LIGHT_SPEC, kind);
    const program = children[0] instanceof Uint8Array ? children[0] : null;
    const stageLight = hasLightSpec && program ? readStageLight(kind, program) : null;
    if (hasLightSpec && !stageLight && program && program.length > 1024) {
      warnings.push('Could not read the stage light; a plain light is shown.');
    }
    const light = input.light || stageLight || GENERIC_LIGHT;
    const textures = [];
    const timCache = new Map();
    const warnedBadSlot = new Set();
    const warnedBadClut = new Set();
    const textureMap = new Map();

    // Some pictures take their colours from another member of the stage file.
    function withPalette(slot, paletteSlot) {
      const key = `${slot}/${paletteSlot}`;
      if (!timCache.has(key)) {
        timCache.set(key, BAG2Model.withTimPalette(
          BAG2Model.parseTim(children[2 + slot]), BAG2Model.parseTim(children[2 + paletteSlot])));
      }
      return key;
    }

    function resolveTexture(slot, clutRow, paletteSlot) {
      const bank = paletteSlot === undefined ? slot : withPalette(slot, paletteSlot);
      if (!Number.isInteger(slot) || slot < 0) {
        if (!warnedBadSlot.has(slot)) {
          warnedBadSlot.add(slot);
          warnings.push(`Texture slot ${slot} is invalid; drawing untextured.`);
        }
        return null;
      }
      let tim;
      if (timCache.has(bank)) {
        tim = timCache.get(bank);
      } else {
        const memberIdx = 2 + slot;
        const raw = memberIdx >= 2 && memberIdx < children.length ? children[memberIdx] : null;
        if (!(raw instanceof Uint8Array) || raw.length === 0) {
          tim = null;
          if (!warnedBadSlot.has(slot)) {
            warnedBadSlot.add(slot);
            warnings.push(`Texture slot ${slot} is missing or empty; drawing untextured.`);
          }
        } else {
          try {
            const parsed = BAG2Model.parseTim(raw);
            if (!parsed.width || !parsed.height || !parsed.clutRows) {
              tim = null;
              if (!warnedBadSlot.has(slot)) {
                warnedBadSlot.add(slot);
                warnings.push(`Texture slot ${slot} has no image pixels; drawing untextured.`);
              }
            } else {
              tim = parsed;
            }
          } catch (_err) {
            tim = null;
            if (!warnedBadSlot.has(slot)) {
              warnedBadSlot.add(slot);
              warnings.push(`Texture slot ${slot} could not be decoded; drawing untextured.`);
            }
          }
        }
        timCache.set(slot, tim);
      }

      if (!tim) return null;

      let effectiveRow = clutRow;
      if (clutRow >= tim.clutRows) {
        effectiveRow = tim.clutRows - 1;
        const warnKey = `${slot}:${clutRow}`;
        if (!warnedBadClut.has(warnKey)) {
          warnedBadClut.add(warnKey);
          warnings.push(`Texture slot ${slot} CLUT row ${clutRow} is past the end of the TIM; using row ${effectiveRow}.`);
        }
      } else if (clutRow < 0) {
        effectiveRow = 0;
      }

      const key = `${bank}:${effectiveRow}`;
      let texIndex = textureMap.get(key);
      if (texIndex === undefined) {
        const rgba = BAG2Model.timRgba(tim, effectiveRow);
        texIndex = textures.length;
        textures.push({
          slot,
          clutRow: effectiveRow,
          width: tim.width,
          height: tim.height,
          rgba
        });
        textureMap.set(key, texIndex);
      }
      return { index: texIndex, width: tim.width, height: tim.height };
    }

    const sharedTable = new Map();
    const normalTable = new Map();
    let missingVertexPrimitives = 0;
    let missingNormalCount = 0;

    function evalLitColor(colorIndex, textured) {
      const div = textured ? 128 : 255;
      const maxVal = textured ? 2 : 1;
      const entry = normalTable.get(colorIndex);
      if (!entry) {
        missingNormalCount++;
        const c = clamp(128 / div, 0, maxVal);
        return [c, c, c];
      }
      const f = entry.factor;
      return [
        clamp((entry.color[0] * f[0]) / div, 0, maxVal),
        clamp((entry.color[1] * f[1]) / div, 0, maxVal),
        clamp((entry.color[2] * f[2]) / div, 0, maxVal)
      ];
    }

    function evalBakedColor(rgbArr, textured) {
      const div = textured ? 128 : 255;
      const maxVal = textured ? 2 : 1;
      return [
        clamp(rgbArr[0] / div, 0, maxVal),
        clamp(rgbArr[1] / div, 0, maxVal),
        clamp(rgbArr[2] / div, 0, maxVal)
      ];
    }

    const objects = [];
    const batches = [];
    const stageBounds = emptyBounds();
    let totalTriangles = 0;
    let walkCursor = 0;

    for (let objIndex = 0; objIndex < model.roots.length; objIndex++) {
      const root = model.roots[objIndex];
      const rootNode = model.nodes[root];
      const origin = objectPlaces[objIndex] ? objectPlaces[objIndex].slice() : [
        normZero(rootNode.translation[0] * stageScale),
        normZero(rootNode.translation[1] * stageScale),
        normZero(rootNode.translation[2] * stageScale)
      ];
      const firstNode = walkCursor;
      let nodeCount = 0;
      const objBounds = emptyBounds();
      const buckets = new Map();

      function getBucket(texture, blend, layer) {
        const key = `${texture}:${blend ? 1 : 0}:${layer}`;
        let b = buckets.get(key);
        if (!b) {
          b = {
            texture,
            blend,
            layer,
            positions: [],
            uvs: texture >= 0 ? [] : null,
            colors: [],
            triangleCount: 0
          };
          buckets.set(key, b);
        }
        return b;
      }

      function emitPass(prim, worldVerts, texInfo, blend, layer, cornerColors) {
        const isTex = texInfo !== null;
        const bucket = getBucket(isTex ? texInfo.index : -1, blend, layer);
        const tris = prim.quad ? QUAD_CORNERS : TRI_CORNERS;
        for (let t = 0; t < tris.length; t++) {
          const tri = tris[t];
          for (let k = 0; k < 3; k++) {
            const c = tri[k];
            const pt = worldVerts[prim.vertices[c]];
            bucket.positions.push(pt[0], pt[1], pt[2]);
            extendBounds(objBounds, pt);
            extendBounds(stageBounds, pt);
            const col = cornerColors[c];
            bucket.colors.push(col[0], col[1], col[2]);
            if (isTex) {
              const uv = prim.uvs[c];
              bucket.uvs.push((uv[0] + 0.5) / texInfo.width, (uv[1] + 0.5) / texInfo.height);
            }
          }
          bucket.triangleCount++;
        }
      }

      function visit(nodeIdx, parentP, parentS, isRoot) {
        if (nodeIdx < 0) return;
        const node = model.nodes[nodeIdx];
        nodeCount++;
        walkCursor++;

        const childS = [
          parentS[0] * node.scale[0] / 4096,
          parentS[1] * node.scale[1] / 4096,
          parentS[2] * node.scale[2] / 4096
        ];
        const localR = rotZYX(node.restAngles[0], node.restAngles[1], node.restAngles[2]);
        const tx = isRoot ? 0 : node.translation[0];
        const ty = isRoot ? 0 : node.translation[1];
        const tz = isRoot ? 0 : node.translation[2];
        const scaledT = mat3Vec(parentP.R, tx * parentS[0], ty * parentS[1], tz * parentS[2]);
        const composed = {
          R: mat3Mul(parentP.R, localR),
          t: [
            parentP.t[0] + scaledT[0],
            parentP.t[1] + scaledT[1],
            parentP.t[2] + scaledT[2]
          ]
        };

        if (node.kind === 1 && node.mesh) {
          const mesh = node.mesh;
          const worldVerts = new Array(mesh.vertexCount);
          for (let i = 0; i < mesh.vertexCount; i++) {
            const rv = mat3Vec(
              composed.R,
              mesh.vertices[i * 3] * childS[0],
              mesh.vertices[i * 3 + 1] * childS[1],
              mesh.vertices[i * 3 + 2] * childS[2]
            );
            worldVerts[i] = [
              composed.t[0] + rv[0],
              composed.t[1] + rv[1],
              composed.t[2] + rv[2]
            ];
          }

          // Seams: first write exports, then read imports.
          for (let i = 0; i < mesh.exports.length; i++) {
            const localVert = mesh.exports[i][0];
            const sharedSlot = mesh.exports[i][1];
            if (localVert >= 0 && localVert < worldVerts.length && worldVerts[localVert] !== undefined) {
              sharedTable.set(sharedSlot, worldVerts[localVert]);
            }
          }
          for (let i = 0; i < mesh.imports.length; i++) {
            const sharedSlot = mesh.imports[i][0];
            const localIndex = mesh.imports[i][1];
            if (sharedTable.has(sharedSlot)) {
              worldVerts[localIndex] = sharedTable.get(sharedSlot);
            }
          }

          // Fill model-wide normal table from mesh.colorBase.
          let colorIdx = mesh.colorBase;
          for (let g = 0; g < mesh.groups.length; g++) {
            const group = mesh.groups[g];
            const normals = group.normals;
            const nCount = normals.length / 3;
            const spec = group.specular === null ? null : Math.min(8, Math.max(0, group.specular));
            for (let i = 0; i < nCount; i++) {
              const wn = mat3Vec(
                composed.R,
                normals[i * 3] / 4096,
                normals[i * 3 + 1] / 4096,
                normals[i * 3 + 2] / 4096
              );
              const factor = evalLightFactor(light, wn, spec);
              normalTable.set(colorIdx++, { color: group.color, factor });
            }
          }

          // Emit primitives. A hidden node still fills the shared tables above.
          const primCount = hidden.has(nodeIdx) ? 0 : mesh.primitives.length;
          for (let pIdx = 0; pIdx < primCount; pIdx++) {
            const prim = mesh.primitives[pIdx];
            let missingVert = false;
            for (let k = 0; k < prim.vertices.length; k++) {
              const vIdx = prim.vertices[k];
              if (vIdx < 0 || vIdx >= worldVerts.length || worldVerts[vIdx] === undefined) {
                missingVert = true;
                break;
              }
            }
            if (missingVert) {
              missingVertexPrimitives++;
              continue;
            }

            const hasTexRef = prim.uvs !== null && prim.textureSlot !== null;
            if (prim.twoPass) {
              // First pass: untextured layer 0.
              let pass0Colors;
              if (prim.vertexRgb) {
                pass0Colors = prim.vertexRgb.map(c => evalBakedColor(c, false));
              } else if (prim.rgb) {
                const c = evalBakedColor(prim.rgb, false);
                pass0Colors = prim.vertices.map(() => c);
              } else {
                const idxList = prim.baseColors || prim.colors;
                pass0Colors = idxList.map(idx => evalLitColor(idx, false));
              }
              emitPass(prim, worldVerts, null, false, 0, pass0Colors);

              // Second pass: textured layer 1.
              const texInfo = hasTexRef ? resolveTexture(prim.textureSlot, prim.clutRow) : null;
              const isTex = texInfo !== null;
              let pass1Colors;
              if (prim.kind === 0x31) {   // the game draws this texture unlit
                pass1Colors = prim.vertices.map(() => [1, 1, 1]);
              } else if (prim.vertexRgb) {
                pass1Colors = prim.vertexRgb.map(c => evalBakedColor(c, isTex));
              } else if (prim.rgb) {
                const c = evalBakedColor(prim.rgb, isTex);
                pass1Colors = prim.vertices.map(() => c);
              } else {
                pass1Colors = prim.colors.map(idx => evalLitColor(idx, isTex));
              }
              emitPass(prim, worldVerts, texInfo, prim.semiTransparency !== 0, 1, pass1Colors);
            } else {
              const texInfo = hasTexRef ? resolveTexture(prim.textureSlot, prim.clutRow) : null;
              const isTex = texInfo !== null;
              let passColors;
              if (prim.vertexRgb) {
                passColors = prim.vertexRgb.map(c => evalBakedColor(c, isTex));
              } else if (prim.rgb) {
                const c = evalBakedColor(prim.rgb, isTex);
                passColors = prim.vertices.map(() => c);
              } else {
                passColors = prim.colors.map(idx => evalLitColor(idx, isTex));
              }
              emitPass(prim, worldVerts, texInfo, prim.semiTransparency !== 0, 0, passColors);
            }
          }
        }

        // Draw order: node, then next-sibling subtree, then first-child subtree.
        visit(node.links[1], parentP, parentS, false);
        visit(node.links[2], composed, childS, false);
      }

      const size = objectScales[objIndex] || stageScale;
      const rootR = objectTurns[objIndex] ? rotY(objectTurns[objIndex]) : IDENTITY;
      visit(root, { R: rootR, t: origin }, [size, size, size], true);

      const orderedBuckets = Array.from(buckets.values()).sort(
        (a, b) => (a.blend ? 1 : 0) - (b.blend ? 1 : 0) || a.layer - b.layer || a.texture - b.texture
      );
      const objBatchIndices = [];
      for (let i = 0; i < orderedBuckets.length; i++) {
        const b = orderedBuckets[i];
        const batchIndex = batches.length;
        batches.push({
          object: objIndex,
          texture: b.texture,
          blend: b.blend,
          layer: b.layer,
          positions: new Float32Array(b.positions),
          uvs: b.uvs ? new Float32Array(b.uvs) : null,
          colors: new Float32Array(b.colors),
          triangleCount: b.triangleCount
        });
        objBatchIndices.push(batchIndex);
        totalTriangles += b.triangleCount;
      }

      objects.push({
        root,
        origin,
        firstNode,
        nodeCount,
        batches: objBatchIndices,
        bounds: finishBounds(objBounds, false)
      });
    }

    let hasFloor = false;
    if (input.floor || (BAG2StageFloor && typeof BAG2StageFloor.build === 'function' && children[0] instanceof Uint8Array)) {
      let floor = input.floor || null;
      if (!floor) try {
        const list = model.nodes.find(n => Array.isArray(n.points));
        floor = BAG2StageFloor.build({ kind, program: children[0], corners: list ? list.points : null, nodes: model.nodes });
      } catch (err) {
        warnings.push(`Could not read the floor: ${err && err.message ? err.message : String(err)}`);
      }
      if (floor && Array.isArray(floor.tiles) && floor.tiles.length > 0) {
        const floorFactor = floor.unlit ? [1, 1, 1] : evalLightFactor(light, floor.normal, null);
        const floorColor = floor.unlit ? [128, 128, 128] : floor.color;
        const texCol = [
          clamp((floorColor[0] * floorFactor[0]) / 128, 0, 2),
          clamp((floorColor[1] * floorFactor[1]) / 128, 0, 2),
          clamp((floorColor[2] * floorFactor[2]) / 128, 0, 2)
        ];
        const untexCol = [
          clamp((floorColor[0] * floorFactor[0]) / 255, 0, 1),
          clamp((floorColor[1] * floorFactor[1]) / 255, 0, 1),
          clamp((floorColor[2] * floorFactor[2]) / 255, 0, 1)
        ];
        const floorBuckets = new Map();

        for (let i = 0; i < floor.tiles.length; i++) {
          const tile = floor.tiles[i];
          const texInfo = resolveTexture(tile.slot, tile.clutRow, tile.paletteSlot);
          const isTex = texInfo !== null;
          const texIdx = isTex ? texInfo.index : -1;
          let bucket = floorBuckets.get(texIdx);
          if (!bucket) {
            bucket = {
              texture: texIdx,
              positions: [],
              uvs: isTex ? [] : null,
              colors: [],
              triangleCount: 0
            };
            floorBuckets.set(texIdx, bucket);
          }

          let pts;
          if (Array.isArray(tile.points)) {
            pts = tile.points.map(p => p.length === 3 ? p : [p[0], 0, p[1]]);
          } else {
            const x0 = floor.x + tile.col * floor.size;
            const x1 = x0 + floor.size;
            const z0 = floor.z + tile.row * floor.size;
            const z1 = z0 + floor.size;
            pts = [
              [x0, 0, z1],
              [x1, 0, z1],
              [x0, 0, z0],
              [x1, 0, z0]
            ];
          }
          if (floor.onRide) pts = pts.map(p => applyFrame(ride, p));
          let tris = pts.length === 3 ? TRI_CORNERS : FLOOR_CORNERS;
          if (tile.twoSided) tris = tris.concat(tris.map(([a, b, c]) => [a, c, b]));
          const col = isTex ? texCol : untexCol;
          const cornerCols = Array.isArray(tile.colors)
            ? tile.colors.map(rgb => evalBakedColor(rgb, isTex))
            : null;

          for (let t = 0; t < tris.length; t++) {
            const tri = tris[t];
            const p0 = pts[tri[0]];
            const p1 = pts[tri[1]];
            const p2 = pts[tri[2]];
            // Flip winding when a triangle faces down (negative XZ area).
            const area2 = (p1[0] - p0[0]) * (p2[2] - p0[2]) - (p1[2] - p0[2]) * (p2[0] - p0[0]);
            const corners = area2 < 0 && !tile.twoSided ? [tri[0], tri[2], tri[1]] : tri;
            for (let k = 0; k < 3; k++) {
              const c = corners[k];
              const pt = pts[c];
              const cCol = cornerCols ? cornerCols[c] : col;
              bucket.positions.push(pt[0], pt[1], pt[2]);
              bucket.colors.push(cCol[0], cCol[1], cCol[2]);
              if (isTex) {
                const uv = tile.uv[c];
                bucket.uvs.push((uv[0] + 0.5) / texInfo.width, (uv[1] + 0.5) / texInfo.height);
              }
            }
            bucket.triangleCount++;
          }
        }

        for (const b of floorBuckets.values()) {
          batches.push({
            object: -1,
            texture: b.texture,
            blend: false,
            layer: 0,
            floor: true,
            behind: Boolean(floor.behind),
            positions: new Float32Array(b.positions),
            uvs: b.uvs ? new Float32Array(b.uvs) : null,
            colors: new Float32Array(b.colors),
            triangleCount: b.triangleCount
          });
          totalTriangles += b.triangleCount;
        }
        hasFloor = true;
      }
    }

    if (missingVertexPrimitives > 0) {
      warnings.push(`Skipped ${missingVertexPrimitives} primitive(s) with unwritten vertex or seam indices.`);
    }
    if (missingNormalCount > 0) {
      warnings.push(`Used default grey lighting for ${missingNormalCount} missing normal index reference(s).`);
    }

    return {
      kind,
      floor: hasFloor,
      ride,
      objects,
      batches,
      textures,
      bounds: finishBounds(stageBounds, true),
      triangleCount: totalTriangles,
      warnings
    };
  }


  // Twice the area of the triangle at p[i], seen from above; not above 0 when it faces down.
  function upArea(p, i) {
    return (p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 5] - p[i + 2]) * (p[i + 6] - p[i]);
  }

  // Does the stage model have level ground of its own where the dancers stand (0, 0)?
  function hasGround(mesh) {
    return mesh.batches.some(b => {
      if (b.floor) return false;
      const p = b.positions;
      for (let i = 0; i < p.length; i += 9) {
        const lo = Math.min(p[i + 1], p[i + 4], p[i + 7]), hi = Math.max(p[i + 1], p[i + 4], p[i + 7]);
        if (hi - lo > 2 || lo < -40 || hi > 5 || upArea(p, i) <= 0) continue;
        const x0 = p[i], z0 = p[i + 2], x1 = p[i + 3], z1 = p[i + 5], x2 = p[i + 6], z2 = p[i + 8];
        if (x0 * z1 - x1 * z0 >= 0 && x1 * z2 - x2 * z1 >= 0 && x2 * z0 - x0 * z2 >= 0) return true;
      }
      return false;
    });
  }

  return { build, readStageLight, readLight, viewFrames, applyFrame, upArea, hasGround };
});
