/* Automatic costume fit: puts any character .glb onto a dancer's skeleton and writes a normal costume .glb. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeAutofit = api;
})(globalThis, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-autofit.js)`);
  }

  const SIDES = ['left', 'right'];
  const LIMBS = ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'];
  const JOINT_ROLES = ['hips', 'neck'].concat(...SIDES.map(s => LIMBS.slice(1).map(l => s + l)));
  const JOINT_ROLE_SET = new Set(JOINT_ROLES);
  const MAX_OUTLINE_TRIANGLES = 30000;
  const REQUIRED = ['hips', 'head'].concat(...SIDES.map(s => LIMBS.slice(1).map(l => s + l)));
  const TORSO = new Set(['hips', 'spine', 'chest', 'leftShoulder', 'rightShoulder']);
  const MAX_TRIANGLES = 1600; // what the larger retail costumes use; more slows the game down
  const MIN_TRIANGLES = 120;
  const HAND_VERTICES = 26;   // every hand is stored once per hand shape, so it is kept small

  // ---------------------------------------------------------------- vectors
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mulS = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const mix = (a, b, t) => add(mulS(a, 1 - t), mulS(b, t));
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  // The smallest turn that takes direction a to direction b, as a row-major 3x3 matrix.
  function turn(a, b) {
    if (len(a) < 1e-9 || len(b) < 1e-9) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const u = unit(a), v = unit(b), c = dot(u, v);
    let axis = cross(u, v);
    if (c < -0.99999) axis = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
    const s = c < -0.99999 ? 0 : len(axis);
    if (s < 1e-9 && c > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const [x, y, z] = unit(axis), t = 1 - c;
    return [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c,
    ];
  }
  const apply3 = (m, p) => [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
  ];

  // ---------------------------------------------------------------- the dancer's own skeleton
  // The visible parts have no names. The shadow bones (type 4) are a second skeleton without extras, so the chains are
  // read there and each joint is then looked up among the visible parts.
  function targetSkeleton(cos, hands) {
    const S = dep('CostumeGeometry', './costume-geometry.js').SCALE;
    const n = cos.nodes.length;
    const at = Array.from({length: n}, (_, i) => [3, 7, 11].map(k => cos.world[i][k] / S));
    const faceCount = new Array(n).fill(0);
    const box = Array.from({length: n}, () => ({min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity]}));
    let top = 0;
    for (const f of cos.faces) {
      faceCount[f.owner]++;
      const b = box[f.owner];
      for (const [p] of f.corners) {
        top = Math.max(top, p[1] / S);
        for (let a = 0; a < 3; a++) {
          b.min[a] = Math.min(b.min[a], p[a] / S);
          b.max[a] = Math.max(b.max[a], p[a] / S);
        }
      }
    }
    const isMesh = i => cos.nodes[i].type === 1 && Object.prototype.hasOwnProperty.call(cos.meshes, i);
    const depth = i => { let d = 0; for (let j = cos.parent[i]; j >= 0; j = cos.parent[j]) d++; return d; };
    const isUnder = (i, above) => { for (let j = i; j >= 0; j = cos.parent[j]) if (j === above) return true; return false; };

    const shadow = [];
    for (let i = 0; i < n; i++) if (cos.nodes[i].type === 4) shadow.push(i);
    const isShadow = i => i >= 0 && cos.nodes[i].type === 4;
    const rootBone = shadow.find(i => !isShadow(cos.parent[i]));
    if (rootBone === undefined) throw new Error('This costume has no body skeleton that can be recognised.');
    const kids = i => shadow.filter(j => cos.parent[j] === i);
    const sideOf = i => (at[i][0] > 0.03 ? 'left' : at[i][0] < -0.03 ? 'right' : null);

    const chains = {left: [], right: []};
    for (const i of shadow) {
      const side = sideOf(i), p = cos.parent[i];
      if (!side || i === rootBone || (isShadow(p) && sideOf(p) === side)) continue;
      const chain = [i];
      for (let next = i; next !== undefined;) {
        next = kids(next).find(j => sideOf(j) === side);
        if (next !== undefined) chain.push(next);
      }
      chains[side].push(chain);
    }
    const endY = c => at[c[c.length - 1]][1];
    const chainOf = {};
    for (const side of SIDES) {
      const list = chains[side].slice().sort((a, b) => endY(a) - endY(b));
      if (list.length < 2) throw new Error('This costume has no arms and legs that can be recognised.');
      chainOf[side + 'Leg'] = list[0];
      chainOf[side + 'Arm'] = list.slice(1).sort((a, b) =>
        (b.length - a.length) || (Math.abs(at[b[0]][0]) - Math.abs(at[a[0]][0])))[0];
    }
    const chestBone = cos.parent[chainOf.leftArm[0]];
    const headBone = kids(chestBone).filter(i => !sideOf(i) && at[i][1] > at[chestBone][1])
      .sort((a, b) => at[b][1] - at[a][1])[0];

    // Nearest visible part; at equal distance the one nearest the root, so spare hands and extras lose.
    function visible(spot, under, limit = 0.16) {
      const found = [];
      for (let i = 0; i < n; i++) {
        if (!isMesh(i) || !faceCount[i] || (under >= 0 && (i === under || !isUnder(i, under)))) continue;
        const d = len(sub(at[i], spot));
        if (d < limit) found.push([i, d]);
      }
      if (!found.length) return -1;
      const near = Math.min(...found.map(f => f[1])) + 0.004;
      return found.filter(f => f[1] <= near).sort((a, b) => (depth(a[0]) - depth(b[0])) || (a[0] - b[0]))[0][0];
    }

    const bone = {hips: visible(at[rootBone], -1)};
    if (bone.hips < 0) throw new Error('This costume has no visible body part at its hips.');
    if (chestBone !== rootBone) {
      const chest = visible(at[chestBone], bone.hips);
      if (chest >= 0) {
        bone.chest = chest;
        for (let p = cos.parent[chest]; p >= 0 && p !== bone.hips; p = cos.parent[p]) if (isMesh(p) && faceCount[p]) bone.spine = p;
      }
    }
    if (headBone !== undefined) {
      const base = visible(at[headBone], bone.chest !== undefined ? bone.chest : bone.hips);
      if (base >= 0) {
        const options = [base];
        for (let i = 0; i < n; i++) if (cos.parent[i] === base && isMesh(i)) options.push(i);
        bone.head = options.sort((a, b) => faceCount[b] - faceCount[a])[0];
        if (bone.head !== base) bone.neck = base;
      }
    }
    for (const side of SIDES) {
      const leg = chainOf[side + 'Leg'], arm = chainOf[side + 'Arm'];
      const upper = visible(at[leg[0]], bone.hips);
      if (upper < 0) throw new Error(`The ${side} leg of this costume was not recognised.`);
      bone[side + 'UpperLeg'] = upper;
      const lower = leg.length > 1 ? visible(at[leg[1]], upper) : -1;
      if (lower >= 0) {
        let foot = -1;
        for (let i = 0; i < n; i++) {
          if (i !== lower && isMesh(i) && faceCount[i] && isUnder(i, lower) && at[i][1] < at[lower][1] - 0.04 &&
            (foot < 0 || depth(i) < depth(foot))) foot = i;
        }
        // Round characters have a thigh and a foot only.
        if (foot < 0) bone[side + 'Foot'] = lower;
        else { bone[side + 'LowerLeg'] = lower; bone[side + 'Foot'] = foot; }
      }
      const upperArm = visible(at[arm[0]], bone.hips);
      if (upperArm < 0) throw new Error(`The ${side} arm of this costume was not recognised.`);
      bone[side + 'UpperArm'] = upperArm;
      const collar = cos.parent[upperArm];
      if (collar >= 0 && isMesh(collar) && ![bone.chest, bone.hips, bone.spine].includes(collar)) bone[side + 'Shoulder'] = collar;
      const lowerArm = arm.length > 1 ? visible(at[arm[1]], upperArm) : -1;
      if (lowerArm >= 0) bone[side + 'LowerArm'] = lowerArm;
      const hand = arm.length > 2 && lowerArm >= 0 ? visible(at[arm[2]], lowerArm) : -1;
      if (hand >= 0) bone[side + 'Hand'] = hand;
    }

    // Parts of which the game shows one at a time: the hand shapes, all at the wrist, and for one dancer a spare head.
    const variants = {};
    const table = hands && (hands.nodes === undefined || hands.nodes === n) ? hands : null;
    const copyOf = new Map();
    const note = list => { for (const d of Object.keys(list || {})) if (!copyOf.has(Number(d))) copyOf.set(Number(d), list[d][0]); };
    if (table) { note(table.copies); for (const c of Object.values(table.codes || {})) note(c.copies); }
    for (const role of ['leftHand', 'rightHand', 'head']) {
      const main = bone[role];
      if (main === undefined) continue;
      variants[role] = [main];
      for (let i = 0; i < n; i++) {
        if (i === main || !isMesh(i) || !faceCount[i] || len(sub(at[i], at[main])) > 0.02) continue;
        if (role === 'head' ? copyOf.get(i) === main : cos.parent[i] === cos.parent[main]) variants[role].push(i);
      }
    }

    // Joint positions for every role, also where the dancer has no part of its own for it.
    const joint = {};
    for (const role of Object.keys(bone)) joint[role] = at[bone[role]].slice();
    for (const side of SIDES) {
      const ua = joint[side + 'UpperArm'];
      if (!joint[side + 'LowerArm']) {
        const b = box[bone[side + 'UpperArm']];
        const tip = [ua[0] + ((b.min[0] + b.max[0]) / 2 - ua[0]) * 1.2, b.min[1], (b.min[2] + b.max[2]) / 2];
        joint[side + 'LowerArm'] = mix(ua, tip, 0.42);
        joint[side + 'Hand'] = mix(ua, tip, 0.78);
      } else if (!joint[side + 'Hand']) {
        const low = joint[side + 'LowerArm'];
        joint[side + 'Hand'] = [low[0], box[bone[side + 'LowerArm']].min[1], low[2]];
      }
      const ul = joint[side + 'UpperLeg'];
      if (!joint[side + 'Foot']) joint[side + 'Foot'] = [ul[0], 0.12, ul[2]];
      if (!joint[side + 'LowerLeg']) joint[side + 'LowerLeg'] = mix(ul, joint[side + 'Foot'], 0.5);
    }
    const shoulderY = (joint.leftUpperArm[1] + joint.rightUpperArm[1]) / 2;
    if (!joint.neck) joint.neck = joint.head ? joint.head.slice() : [0, shoulderY + 0.04, joint.hips[2]];

    // Where one torso part ends and the next begins, taken from the original parts.
    const partBox = role => (bone[role] === undefined ? null : box[bone[role]]);
    const upperParts = ['chest', 'leftShoulder', 'rightShoulder'].map(partBox).filter(Boolean);
    const upperMin = upperParts.length ? Math.min(...upperParts.map(b => b.min[1])) : Infinity;
    const cut = {spine: Infinity, chest: Infinity};
    if (bone.spine !== undefined) {
      cut.spine = (partBox('spine').min[1] + partBox('hips').max[1]) / 2;
      cut.chest = (upperMin + partBox('spine').max[1]) / 2;
    } else {
      cut.chest = (upperMin + partBox('hips').max[1]) / 2;
    }
    return {bone, joint, variants, cut, at, box, faceCount, top};
  }

  // The dancer's part for a body role; round characters lack some, then the next part towards the body is used.
  const FALLBACK = {
    Hand: 'LowerArm', LowerArm: 'UpperArm', UpperArm: 'Shoulder', Foot: 'LowerLeg', LowerLeg: 'UpperLeg',
    head: 'neck', neck: 'chest', chest: 'spine', spine: 'hips', Shoulder: 'chest',
  };
  function partFor(target, role) {
    for (let r = role, guard = 0; r && guard < 9; guard++) {
      if (target.bone[r] !== undefined) return target.bone[r];
      const side = SIDES.find(s => r.startsWith(s)) || '';
      const next = FALLBACK[r.slice(side.length)];
      r = LIMBS.includes(next) ? side + next : next;
    }
    return target.bone.hips;
  }

  // ---------------------------------------------------------------- the new model
  const AXES = {
    y: [1, 0, 0, 0, 1, 0, 0, 0, 1], '-y': [1, 0, 0, 0, -1, 0, 0, 0, -1],
    z: [1, 0, 0, 0, 0, 1, 0, -1, 0], '-z': [1, 0, 0, 0, 0, -1, 0, 1, 0],
    x: [0, -1, 0, 1, 0, 0, 0, 0, 1], '-x': [0, 1, 0, -1, 0, 0, 0, 0, 1],
  };

  function turnModel(positions, m) {
    for (let i = 0; i < positions.length; i += 3) {
      const p = apply3(m, [positions[i], positions[i + 1], positions[i + 2]]);
      positions[i] = p[0]; positions[i + 1] = p[1]; positions[i + 2] = p[2];
    }
  }

  function bounds(positions) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const a = i % 3;
      if (positions[i] < min[a]) min[a] = positions[i];
      if (positions[i] > max[a]) max[a] = positions[i];
    }
    return {min, max};
  }

  // Joints for a model without a usable skeleton, from its outline: arms out (T or A pose) or hanging down.
  function guessJoints(positions) {
    const {min, max} = bounds(positions);
    const H = max[1] - min[1], cx = (min[0] + max[0]) / 2;
    // Mean of the vertices that pass; x from the middle, y as a share of the height.
    const mean = test => {
      let s = [0, 0, 0], k = 0;
      for (let i = 0; i < positions.length; i += 3) {
        if (!test(positions[i] - cx, (positions[i + 1] - min[1]) / H)) continue;
        s = add(s, [positions[i], positions[i + 1], positions[i + 2]]);
        k++;
      }
      return k ? mulS(s, 1 / k) : null;
    };
    const j = {};
    const y = f => min[1] + f * H;
    const mid = mean((x, h) => h > 0.45 && h < 0.6) || [cx, y(0.52), 0];
    j.hips = [cx, y(0.53), mid[2]];
    j.neck = [cx, y(0.85), (mean((x, h) => h > 0.8 && Math.abs(x) < 0.08 * H) || mid)[2]];
    const reach = Math.max(max[0] - cx, cx - min[0]);
    const armsOut = reach > 0.27 * H;
    for (const [side, s] of [['left', 1], ['right', -1]]) {
      const leg = (a, b) => mean((x, h) => x * s > 0 && x * s < 0.18 * H && h > a && h < b);
      const thigh = leg(0.3, 0.45) || [cx + s * 0.06 * H, 0, mid[2]];
      const shin = leg(0.1, 0.3) || thigh, knee = mix(thigh, shin, 0.5);
      j[side + 'UpperLeg'] = [thigh[0], y(0.5), thigh[2]];
      j[side + 'LowerLeg'] = [knee[0], y(0.27), knee[2]];
      j[side + 'Foot'] = [shin[0], y(0.05), shin[2]];
      let shoulder, tip;
      if (armsOut) {
        shoulder = mean((x, h) => x * s > 0.09 * H && x * s < 0.14 * H && h > 0.65 && h < 0.88) || [cx + s * 0.11 * H, y(0.8), mid[2]];
        tip = mean(x => x * s > reach * 0.97) || [cx + s * reach, shoulder[1], shoulder[2]];
      } else {
        shoulder = [cx + s * Math.min(0.11 * H, reach * 0.7), y(0.81), mid[2]];
        tip = mean((x, h) => x * s > reach * 0.75 && h > 0.36 && h < 0.48) || [cx + s * reach * 0.85, y(0.4), mid[2]];
      }
      j[side + 'UpperArm'] = shoulder;
      j[side + 'LowerArm'] = mix(shoulder, tip, 0.42);
      j[side + 'Hand'] = mix(shoulder, tip, 0.78);
    }
    return {joint: j, armsOut};
  }

  // Body parts as line pieces with a thickness, for vertices that no bone moves.
  function segments(joint, top) {
    const out = [
      ['hips', joint.hips, joint.neck, 1.9], ['head', joint.neck, [joint.neck[0], top, joint.neck[2]], 1.6],
    ];
    for (const s of SIDES) {
      const hand = joint[s + 'Hand'], low = joint[s + 'LowerArm'], knee = joint[s + 'LowerLeg'], foot = joint[s + 'Foot'];
      const reach = len(sub(foot, knee)) * 0.35;
      out.push(
        [s + 'UpperArm', joint[s + 'UpperArm'], low, 1], [s + 'LowerArm', low, hand, 1],
        [s + 'Hand', hand, add(hand, mulS(sub(hand, low), 0.6)), 1],
        [s + 'UpperLeg', joint[s + 'UpperLeg'], knee, 1.25], [s + 'LowerLeg', knee, foot, 1.1],
        [s + 'Foot', foot, add(foot, [0, -0.3 * reach, reach]), 1.1]);
    }
    return out;
  }

  function nearestWeights(p, segs) {
    const d = segs.map(([role, a, b, thick]) => {
      const ab = sub(b, a), t = clamp(dot(sub(p, a), ab) / (dot(ab, ab) || 1), 0, 1);
      return [role, len(sub(p, add(a, mulS(ab, t)))) / thick];
    }).sort((x, y) => x[1] - y[1]);
    const w = {}, near = d[0][1] + 1e-9;
    let sum = 0;
    for (const [role, dist] of d.slice(0, 3)) {
      const k = 1 - (dist / near - 1) / 0.35;
      if (k > 0) { w[role] = k * k; sum += w[role]; }
    }
    for (const r of Object.keys(w)) w[r] /= sum;
    return w;
  }

  /* Which vertices belong to which arm or leg, for a model without a skeleton. Distance alone cannot tell: a hanging hand is
     close to the thigh and the shoes may touch. The surface can. Vertices are added from the floor up and joined along the
     triangles (union-find). The two legs are separate pieces until the crotch, an arm is separate from the body until the
     armpit, or for good when it is a loose piece. Returns limb per vertex ('leftArm', 'rightLeg', ... or null), the heights
     where the limbs join the body, and which arms are loose. */
  function findLimbs(positions, triangles, armsOut) {
    const {min, max} = bounds(positions);
    const V = positions.length / 3, H = (max[1] - min[1]) || 1, cx = (min[0] + max[0]) / 2;
    const reach = Math.max(max[0] - cx, 1e-9) / H;
    const X = v => (positions[v * 3] - cx) / H, Y = v => (positions[v * 3 + 1] - min[1]) / H;
    // Vertices at the same place are one point: files split them where the picture or the shading changes.
    const point = new Int32Array(V), first = [], known = new Map();
    for (let v = 0; v < V; v++) {
      const key = [0, 1, 2].map(a => Math.round((positions[v * 3 + a] - min[a]) / H * 1e5)).join();
      if (!known.has(key)) { known.set(key, first.length); first.push(v); }
      point[v] = known.get(key);
    }
    const N = first.length, near = Array.from({length: N}, () => []);
    for (let t = 0; t < triangles.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = point[triangles[t + k]], b = point[triangles[t + (k + 1) % 3]];
        if (a !== b) { near[a].push(b); near[b].push(a); }
      }
    }
    const px = Float64Array.from(first, X), py = Float64Array.from(first, Y);
    const order = Array.from({length: N}, (_, i) => i).sort((a, b) => py[a] - py[b]);

    // Joins all points below a height; onJoin sees two pieces just before they become one.
    function sweep(below, onJoin) {
      const up = new Int32Array(N).fill(-1), piece = new Array(N);
      const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
      for (const p of order) {
        if (py[p] >= below) break;
        up[p] = p;
        piece[p] = {n: 1, sum: px[p], x0: px[p], x1: px[p], y0: py[p], y1: py[p]};
        for (const q of near[p]) {
          if (up[q] < 0) continue;
          const a = find(p), b = find(q);
          if (a === b) continue;
          const A = piece[a], B = piece[b];
          if (onJoin) onJoin(A, B, py[p]);
          const [keep, gone] = A.n >= B.n ? [a, b] : [b, a];
          up[gone] = keep;
          piece[keep] = {n: A.n + B.n, sum: A.sum + B.sum, x0: Math.min(A.x0, B.x0), x1: Math.max(A.x1, B.x1),
            y0: Math.min(A.y0, B.y0), y1: Math.max(A.y1, B.y1)};
        }
      }
      return {find, piece, has: p => up[p] >= 0};
    }

    const isLeg = q => q.y0 < 0.12 && q.y1 - q.y0 > 0.2;
    const armSide = q => {
      if (armsOut || q.y0 < 0.28 || q.y0 > 0.62 || q.y1 - q.y0 < 0.12) return null;
      const s = q.sum > 0 ? 1 : -1, inner = s > 0 ? q.x0 : -q.x1, outer = s > 0 ? q.x1 : -q.x0;
      return inner > 0.015 && outer > reach * 0.7 && q.sum * s / q.n > 0.06 ? (s > 0 ? 'left' : 'right') : null;
    };
    let crotch = null;
    const armpit = {left: null, right: null}, loose = {left: false, right: false};
    const all = sweep(Infinity, (A, B, h) => {
      if (crotch === null && isLeg(A) && isLeg(B) && A.sum * B.sum < 0) crotch = h;
      const a = armSide(A), b = armSide(B);
      // The other piece must be the body, not a finger or a second piece of the same arm.
      if (a && !b && armpit[a] === null && (B.y0 < A.y0 || B.x0 * B.x1 < 0)) armpit[a] = h;
      if (b && !a && armpit[b] === null && (A.y0 < B.y0 || A.x0 * A.x1 < 0)) armpit[b] = h;
    });
    for (let p = 0; p < N; p++) {
      if (all.find(p) !== p) continue;
      const side = armSide(all.piece[p]);
      if (side && all.piece[p].y1 > 0.6 && all.piece[p].y1 < 0.9) { loose[side] = true; armpit[side] = Infinity; }
    }

    const limbOf = new Array(N).fill(null);
    const legCut = crotch === null ? 0.46 : crotch;
    const legs = sweep(legCut);
    for (let p = 0; p < N; p++) {
      if (!legs.has(p)) continue;
      const q = legs.piece[legs.find(p)], s = q.sum > 0 ? 1 : -1;
      // A piece far over the middle holds both legs (a skirt, shoes joined together); it is left to the distance rule.
      if ((s > 0 ? -q.x0 : q.x1) < 0.03 && !(q.y0 > 0.28 && armSide(q))) limbOf[p] = s > 0 ? 'leftLeg' : 'rightLeg';
    }
    const place = p => [positions[first[p] * 3], positions[first[p] * 3 + 1], positions[first[p] * 3 + 2]];
    for (const side of SIDES) {
      if (armpit[side] === null) continue;
      const arms = sweep(armpit[side]), members = new Map(), arm = [], rest = [];
      for (let p = 0; p < N; p++) {
        const root = arms.has(p) ? arms.find(p) : -1;
        if (root >= 0 && armSide(arms.piece[root]) === side) { limbOf[p] = side + 'Arm'; arm.push(place(p)); continue; }
        const q = root >= 0 ? arms.piece[root] : null;
        // Small loose pieces beside the body (a hand, a cuff, a fringe) follow the surface they sit on.
        if (q && q.n < N * 0.1 && q.y0 > 0.28 && (side === 'left' ? q.x0 > 0.015 : q.x1 < -0.015)) {
          if (!members.has(root)) members.set(root, []);
          members.get(root).push(p);
        } else rest.push(place(p));
      }
      const gap = (list, others) => {
        let best = Infinity;
        for (const p of list) { const c = place(p); for (const o of others) best = Math.min(best, len(sub(o, c))); }
        return best;
      };
      for (const list of members.values()) if (gap(list, arm) < gap(list, rest)) for (const p of list) limbOf[p] = side + 'Arm';
    }
    return {
      limb: Array.from(point, p => limbOf[p]), loose,
      crotch: crotch === null ? null : min[1] + crotch * H,
      armpit: {left: armpit.left, right: armpit.right},
    };
  }

  // Shoulder, elbow and wrist from the arm that was found, instead of from average proportions.
  function armJoints(positions, joint, limbs) {
    const {min, max} = bounds(positions), H = max[1] - min[1];
    for (const side of SIDES) {
      const own = [];
      limbs.limb.forEach((l, v) => { if (l === side + 'Arm') own.push([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]); });
      if (own.length < 6) continue;
      const low = Math.min(...own.map(p => p[1])), high = Math.max(...own.map(p => p[1]));
      const middle = list => mulS(list.reduce(add, [0, 0, 0]), 1 / list.length);
      const tip = middle(own.filter(p => p[1] <= low + (high - low) * 0.1));
      tip[1] = low;
      let shoulder = joint[side + 'UpperArm'];
      if (limbs.loose[side]) {
        shoulder = middle(own.filter(p => p[1] >= high - (high - low) * 0.2));
        shoulder[1] = high - 0.035 * H;
      }
      joint[side + 'UpperArm'] = shoulder;
      joint[side + 'LowerArm'] = mix(shoulder, tip, 0.42);
      joint[side + 'Hand'] = mix(shoulder, tip, 0.75);
    }
  }

  // The distance rule, limited to the bones a vertex can belong to.
  function limbWeights(positions, joint, limbs) {
    const {min, max} = bounds(positions), H = max[1] - min[1], cx = (min[0] + max[0]) / 2;
    const segs = segments(joint, max[1]), sets = new Map();
    const allowed = (key, test) => {
      if (!sets.has(key)) sets.set(key, segs.filter(s => test(s[0])));
      return sets.get(key);
    };
    const isArm = r => /(UpperArm|LowerArm|Hand)$/.test(r), isLeg = r => /(UpperLeg|LowerLeg|Foot)$/.test(r);
    return limbs.limb.map((limb, v) => {
      const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      const side = p[0] > cx ? 'left' : 'right', h = (p[1] - min[1]) / H;
      let list;
      if (limb && limb.endsWith('Arm')) {
        const s = limb.slice(0, -3);
        list = allowed(limb, r => r.startsWith(s) && isArm(r));
      } else if (limb) {
        const s = limb.slice(0, -3), top = limbs.crotch !== null && p[1] > limbs.crotch - 0.05 * H;
        list = allowed(limb + top, r => (r.startsWith(s) && isLeg(r)) || (top && r === 'hips'));
      } else {
        const pit = limbs.armpit[side], found = pit !== null;
        const body = limbs.crotch !== null && p[1] >= limbs.crotch;
        const armOk = !found || (!limbs.loose[side] && h >= pit);
        list = allowed([side, found, body, armOk].join(), r => {
          if (isArm(r)) return r.startsWith(side) && armOk && (!found || r.endsWith('UpperArm'));
          if (isLeg(r)) return r.startsWith(side) && (!body || r.endsWith('UpperLeg'));
          return true;
        });
      }
      return nearestWeights(p, list);
    });
  }

  // Role weights per vertex and joint positions of the source, standing upright and facing +z.
  function sourceBody(model, options, report) {
    const positions = Float64Array.from(model.positions);
    const V = positions.length / 3;
    const pointAt = v => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    const spin = a => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
    const extra = (options.turn || 0) * Math.PI / 180;
    let roles = null;
    if (model.joints.length && options.useSkeleton !== false) {
      const use = new Array(model.joints.length).fill(0);
      for (let i = 0; i < model.jointIndex.length; i++) if (model.jointIndex[i] >= 0) use[model.jointIndex[i]] += model.jointWeight[i];
      roles = dep('BoneRoles', './bone-roles.js').findRoles({joints: model.joints, vrm: model.vrm, jointUse: use});
      report.notes.push(...(roles.warnings || []));
      if (roles.method === 'none') roles = null;
    }

    if (roles) {
      const jp = new Float64Array(model.joints.length * 3);
      model.joints.forEach((j, i) => jp.set(j.position, i * 3));
      const twist = spin((roles.forward === -1 ? Math.PI : 0) + extra);
      for (const arr of [positions, jp]) { turnModel(arr, AXES[roles.up] || AXES.y); turnModel(arr, twist); }
      const joint = {};
      for (const r of Object.keys(roles.roles)) joint[r] = Array.from(jp.subarray(roles.roles[r] * 3, roles.roles[r] * 3 + 3));
      report.missing = REQUIRED.filter(r => !joint[r]);
      if (!report.missing.some(r => /UpperArm|UpperLeg|LowerArm|LowerLeg|hips/.test(r))) {
        for (const s of SIDES) {
          const beyond = (a, b) => add(joint[s + b], mulS(sub(joint[s + b], joint[s + a]), 0.95));
          if (!joint[s + 'Hand']) joint[s + 'Hand'] = beyond('UpperArm', 'LowerArm');
          if (!joint[s + 'Foot']) joint[s + 'Foot'] = beyond('UpperLeg', 'LowerLeg');
        }
        const shoulders = mix(joint.leftUpperArm, joint.rightUpperArm, 0.5);
        joint.neck = joint.neck || joint.head || add(shoulders, [0, 0.1 * (shoulders[1] - joint.hips[1]), 0]);
        const weights = new Array(V);
        let loose = 0, segs = null;
        for (let v = 0; v < V; v++) {
          const w = {};
          let sum = 0;
          for (let c = v * 4; c < v * 4 + 4; c++) {
            const k = model.jointWeight[c];
            if (model.jointIndex[c] < 0 || !(k > 0)) continue;
            const r = (roles.jointRole[model.jointIndex[c]] || 'hips').replace(/Toes$/, 'Foot');
            w[r] = (w[r] || 0) + k;
            sum += k;
          }
          if (sum > 0) {
            for (const r of Object.keys(w)) w[r] /= sum;
            weights[v] = w;
          } else {
            loose++;
            segs = segs || segments(joint, bounds(positions).max[1]);
            weights[v] = nearestWeights(pointAt(v), segs);
          }
        }
        if (loose) report.notes.push(`${loose} vertices belong to no bone; each went to the nearest body part.`);
        report.skeleton = roles.method;
        return {positions, joint, weights};
      }
      report.notes.push(`The skeleton lacks ${report.missing.join(', ')}.`);
      positions.set(model.positions);
    }

    report.skeleton = 'none';
    // A standing character is taller than deep; a model lying on its back is stood up.
    const b0 = bounds(positions), size = sub(b0.max, b0.min);
    if (size[2] > size[1] * 1.6) turnModel(positions, AXES.z);
    turnModel(positions, spin(extra));
    const {joint, armsOut} = guessJoints(positions);
    report.notes.push('The model has no skeleton the site understands. Its joints were guessed from the outline ' +
      `(arms ${armsOut ? 'held out' : 'hanging down'}).`);
    const limbs = findLimbs(positions, model.triangles, armsOut);
    armJoints(positions, joint, limbs);
    const nb = bounds(positions);
    const nH = (nb.max[1] - nb.min[1]) || 1;
    const ncx = (nb.min[0] + nb.max[0]) / 2, nminY = nb.min[1], ncz = (nb.min[2] + nb.max[2]) / 2;
    let movedByHand = 0;
    if (options.joints && typeof options.joints === 'object' && !Array.isArray(options.joints)) {
      for (const role of Object.keys(options.joints)) {
        if (!JOINT_ROLE_SET.has(role)) continue;
        const p = options.joints[role];
        if ((!Array.isArray(p) && !ArrayBuffer.isView(p)) || p.length !== 3) continue;
        if (typeof p[0] !== 'number' || typeof p[1] !== 'number' || typeof p[2] !== 'number') continue;
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
        const nx = clamp(p[0], -1, 1.5), ny = clamp(p[1], -1, 1.5), nz = clamp(p[2], -1, 1.5);
        joint[role] = [ncx + nx * nH, nminY + ny * nH, ncz + nz * nH];
        movedByHand++;
      }
    }
    if (movedByHand > 0) report.notes.push(`Joints moved by hand: ${movedByHand}.`);
    report.joints = {};
    for (const role of JOINT_ROLES) {
      const p = joint[role];
      report.joints[role] = [(p[0] - ncx) / nH, (p[1] - nminY) / nH, (p[2] - ncz) / nH];
    }
    if (!armsOut) {
      const stuck = SIDES.filter(s => limbs.armpit[s] === null);
      if (stuck.length) report.notes.push(`The ${stuck.join(' and ')} arm could not be told apart from the body and may stretch. ` +
        'Move the arms away from the body in the model, or give it a skeleton.');
    }
    report.limbs = {crotch: limbs.crotch !== null, loose: limbs.loose, armpit: limbs.armpit};
    return {positions, joint, weights: limbWeights(positions, joint, limbs)};
  }

  // One movement per body region, from the source's rest pose into the dancer's.
  function regionMoves(src, target, size) {
    const s = src.joint, t = target.joint;
    const floor = bounds(src.positions).min[1];
    const g = (t.neck[1] / Math.max(1e-6, s.neck[1] - floor)) * size;
    const moves = {};
    const limb = (from, to) => {
      const a = sub(s[to], s[from]), b = sub(t[to], t[from]);
      // The stretch has no limit: the far end must meet the next joint, or the limb comes apart there.
      const R = turn(a, b), d = unit(b), k = len(a) > 1e-6 ? len(b) / len(a) : g;
      moves[from] = p => {
        const q = apply3(R, sub(p, s[from]));
        return add(t[from], add(mulS(q, g), mulS(d, dot(q, d) * (k - g))));
      };
      return R;
    };
    for (const side of SIDES) {
      const hand = side + 'Hand', foot = side + 'Foot';
      limb(side + 'UpperArm', side + 'LowerArm');
      const R = limb(side + 'LowerArm', hand);
      moves[hand] = p => add(t[hand], mulS(apply3(R, sub(p, s[hand])), g));
      limb(side + 'UpperLeg', side + 'LowerLeg');
      limb(side + 'LowerLeg', foot);
      // The sole must end on the floor, whatever the height of the ankle.
      const ankle = s[foot][1] - floor;
      const kFoot = ankle > 1e-6 ? t[foot][1] / ankle : g;
      moves[foot] = p => {
        const q = sub(p, s[foot]);
        return add(t[foot], [q[0] * g, q[1] * (q[1] < 0 ? kFoot : g), q[2] * g]);
      };
    }
    moves.head = moves.neck = p => add(t.neck, mulS(sub(p, s.neck), g));

    // Torso: height runs from the hip joints over the shoulders to the neck, width follows hips below and shoulders above.
    const mid = (o, r) => mix(o['left' + r], o['right' + r], 0.5);
    const half = (o, r) => Math.abs(o['left' + r][0] - o['right' + r][0]) / 2 || 1;
    // No upper limit: arms and legs start at the dancer's joints, so the body must reach them (round dancers are wide).
    const wide = (r, lo) => Math.max(half(t, r) / half(s, r), lo * g);
    const knots = [
      [mid(s, 'UpperLeg'), mid(t, 'UpperLeg'), wide('UpperLeg', 0.85)],
      [mid(s, 'UpperArm'), mid(t, 'UpperArm'), wide('UpperArm', 0.75)],
    ];
    if (s.neck[1] > knots[1][0][1] + 1e-6 && t.neck[1] > knots[1][1][1]) knots.push([s.neck, t.neck, g]);
    const torso = p => {
      const i = knots.length > 2 && p[1] > knots[1][0][1] ? 1 : 0;
      const [a, ta, ka] = knots[i], [b, tb, kb] = knots[i + 1];
      const f = (p[1] - a[1]) / ((b[1] - a[1]) || 1), c = clamp(f, 0, 1);
      const k = ka + (kb - ka) * c, sc = mix(a, b, c), tc = mix(ta, tb, c);
      // Below the hips and above the neck the plain scale applies.
      const y = f < 0 ? ta[1] + (p[1] - a[1]) * g : f > 1 ? tb[1] + (p[1] - b[1]) * g : tc[1];
      return [tc[0] + (p[0] - sc[0]) * k, y, tc[2] + (p[2] - sc[2]) * g * Math.sqrt(Math.max(1, k / g))];
    };
    for (const r of TORSO) moves[r] = torso;
    return {moves, scale: g};
  }

  // Moves every vertex by its blended weights, then gives it to one part of the dancer: the game has no blending.
  function pose(src, target, size) {
    const {moves, scale} = regionMoves(src, target, size);
    const V = src.weights.length;
    const out = new Float64Array(V * 3), part = new Int32Array(V);
    const middle = Math.abs(target.joint.leftUpperArm[0]) * 0.12;
    const torsoPart = p => {
      if (p[1] < Math.min(target.cut.spine, target.cut.chest)) return target.bone.hips;
      if (p[1] < target.cut.chest) return partFor(target, 'spine');
      if (Math.abs(p[0]) < middle) return partFor(target, 'chest');
      return partFor(target, p[0] > 0 ? 'leftShoulder' : 'rightShoulder');
    };
    for (let v = 0; v < V; v++) {
      const p = [src.positions[v * 3], src.positions[v * 3 + 1], src.positions[v * 3 + 2]];
      const w = src.weights[v];
      let q = [0, 0, 0], torso = 0, best = null, bestW = 0;
      for (const r of Object.keys(w)) {
        q = add(q, mulS((moves[r] || moves.hips)(p), w[r]));
        if (TORSO.has(r)) torso += w[r];
        else if (w[r] > bestW) { bestW = w[r]; best = r; }
      }
      out.set(q, v * 3);
      part[v] = best === null || torso >= bestW ? torsoPart(q) : partFor(target, best);
    }
    return {positions: out, part, scale};
  }

  // ---------------------------------------------------------------- output
  function cornerNormals(positions, triangles) {
    const P = v => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    const users = Array.from({length: positions.length / 3}, () => []);
    const face = [];
    for (let t = 0; t < triangles.length / 3; t++) {
      const [a, b, c] = triangles.slice(t * 3, t * 3 + 3);
      face.push(cross(sub(P(b), P(a)), sub(P(c), P(a))));
      for (const v of [a, b, c]) users[v].push(t);
    }
    return (t, corner) => {
      const own = unit(face[t]);
      let sum = [0, 0, 0];
      // Edges sharper than 65 degrees stay sharp.
      for (const u of users[triangles[t * 3 + corner]]) if (dot(unit(face[u]), own) > 0.42) sum = add(sum, face[u]);
      return len(sum) > 1e-12 ? unit(sum) : own;
    };
  }

  // Adds the new surfaces to a costume file that holds the dancer's skeleton and any kept original faces.
  function writeCostume(cos, keptTris, prims, images) {
    const CE = dep('CostumeExport', './costume-export.js');
    const base = CE.writeGlb(cos, keptTris);
    const dv = new DataView(base.buffer, base.byteOffset, base.byteLength);
    const jsLen = dv.getUint32(12, true);
    const js = JSON.parse(new TextDecoder().decode(base.subarray(20, 20 + jsLen)));
    const chunks = [base.subarray(28 + jsLen, 28 + jsLen + dv.getUint32(20 + jsLen, true))];
    let size = chunks[0].length;
    const put = bytes => {
      const pad = (4 - (size % 4)) % 4;
      if (pad) { chunks.push(new Uint8Array(pad)); size += pad; }
      chunks.push(bytes);
      js.bufferViews.push({buffer: 0, byteOffset: size, byteLength: bytes.length});
      size += bytes.length;
      return js.bufferViews.length - 1;
    };
    const accessor = (typed, componentType, type, count, extra) => {
      const bufferView = put(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength));
      js.accessors.push(Object.assign({bufferView, componentType, count, type}, extra));
      return js.accessors.length - 1;
    };
    js.images = js.images || [];
    js.textures = js.textures || [];
    js.samplers = js.samplers || [{magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071}];
    for (const prim of prims) {
      const material = {name: prim.material, pbrMetallicRoughness: {metallicFactor: 0, roughnessFactor: 1}};
      if (prim.image >= 0) {
        const img = images[prim.image];
        const bufferView = put(CE.encodePngRgba(img.data, img.width, img.height));
        js.images.push({bufferView, mimeType: 'image/png', name: prim.material});
        js.textures.push({source: js.images.length - 1, sampler: 0});
        material.pbrMetallicRoughness.baseColorTexture = {index: js.textures.length - 1};
        material.alphaMode = 'MASK';
        material.alphaCutoff = 0.5;
      }
      js.materials.push(material);
      const count = prim.position.length / 3;
      const position = Float32Array.from(prim.position);
      const joints = new Uint16Array(count * 4), weights = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) { joints[i * 4] = prim.joint[i]; weights[i * 4] = 1; }
      const attributes = {
        POSITION: accessor(position, 5126, 'VEC3', count, bounds(position)),
        NORMAL: accessor(Float32Array.from(prim.normal), 5126, 'VEC3', count),
        COLOR_0: accessor(Float32Array.from(prim.colour), 5126, 'VEC4', count),
        JOINTS_0: accessor(joints, 5123, 'VEC4', count),
        WEIGHTS_0: accessor(weights, 5126, 'VEC4', count),
      };
      if (prim.image >= 0) attributes.TEXCOORD_0 = accessor(Float32Array.from(prim.uv), 5126, 'VEC2', count);
      const indices = accessor(Uint32Array.from({length: count}, (_, i) => i), 5125, 'SCALAR', count);
      js.meshes[0].primitives.push({attributes, indices, material: js.materials.length - 1, mode: 4});
    }
    if (!js.images.length) for (const k of ['images', 'textures', 'samplers']) delete js[k];
    const bin = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { bin.set(c, at); at += c.length; }
    js.buffers[0].byteLength = size;
    js.asset.generator = 'BAG web tools costume fit';
    return CE.writeContainer(js, bin);
  }

  // Texture pages: the body gets the dancer's main page, the head the other full page if that has palettes to use.
  function pagePlan(cos) {
    const main = cos && typeof cos.mainSlot === 'function' ? cos.mainSlot() : -1;
    const pages = cos.tims
      .map((t, slot) => {
        const full = t.bpp === 0 && t.width === 256 && t.height === 256;
        const ko = cos && typeof cos.keepOff === 'function' ? cos.keepOff(slot) : null;
        const usableRows = ko ? ko.rows : Array.from({length: t.clutRows}, (_, i) => i);
        const spareRows = ko ? ko.spareRows : [];
        const otherRows = cos && typeof cos.otherUse === 'function' ? cos.otherUse(slot).rows.length : 0;
        return {slot, rows: t.clutRows, usableRows, spareRows, otherRows, full};
      })
      .filter(p => p.full && p.rows > 0);
    if (!pages.length) throw new Error('This costume has no full texture page.');
    const withUsable = pages
      .filter(p => p.usableRows.length > 0)
      .sort((a, b) => (Number(b.slot === main) - Number(a.slot === main)) || (b.usableRows.length - a.usableRows.length) || (b.rows - a.rows) || (a.slot - b.slot));
    if (withUsable.length) {
      // A head with one or two palettes of its own looks worse than one that shares the first page.
      return withUsable.filter((p, i) => i === 0 || p.usableRows.length > 2).slice(0, 2).map(p => Object.assign({}, p, {paletteRows: p.usableRows, mode: 'own'}));
    }
    const withSpare = pages
      .filter(p => p.spareRows.length > 0)
      .sort((a, b) => (b.spareRows.length - a.spareRows.length) || (a.slot - b.slot));
    if (withSpare.length) {
      return [Object.assign({}, withSpare[0], {paletteRows: withSpare[0].spareRows, mode: 'spare'})];
    }
    return pages
      .sort((a, b) => (b.rows - a.rows) || (a.slot - b.slot))
      .slice(0, 2)
      .map(p => Object.assign({}, p, {paletteRows: Array.from({length: p.rows}, (_, i) => i), mode: 'all'}));
  }

  // A .glb stores material colours in linear light; pictures and the game use screen (sRGB) values. Alpha stays.
  function screenFactor(value, channel) {
    const v = clamp(Number.isFinite(value) ? value : 1, 0, 1);
    if (channel === 3) return v;
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  }

  function buildOutline(positions, model, sources) {
    const {min, max} = bounds(positions);
    const H = (max[1] - min[1]) || 1;
    const cx = (min[0] + max[0]) / 2, minY = min[1], cz = (min[2] + max[2]) / 2;
    const outPos = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      outPos[i] = (positions[i] - cx) / H;
      outPos[i + 1] = (positions[i + 1] - minY) / H;
      outPos[i + 2] = (positions[i + 2] - cz) / H;
    }
    const T = model.triangles.length / 3;
    const step = T > MAX_OUTLINE_TRIANGLES ? Math.ceil(T / MAX_OUTLINE_TRIANGLES) : 1;
    const count = Math.ceil(T / step);
    const outTris = new Int32Array(count * 3);
    const outCols = new Uint8Array(count * 3);
    for (let t = 0, out = 0; t < T; t += step, out++) {
      outTris[out * 3] = model.triangles[t * 3];
      outTris[out * 3 + 1] = model.triangles[t * 3 + 1];
      outTris[out * 3 + 2] = model.triangles[t * 3 + 2];
      const src = sources[model.triMaterial[t]];
      const factor = src && src.factor;
      const img = src && src.image && src.image.width > 0 && src.image.height > 0 && src.image.data ? src.image : null;
      let px = 0, py = 0, pOff = -1;
      if (img) {
        const u = (model.uvs[t * 6] + model.uvs[t * 6 + 2] + model.uvs[t * 6 + 4]) / 3;
        const v = (model.uvs[t * 6 + 1] + model.uvs[t * 6 + 3] + model.uvs[t * 6 + 5]) / 3;
        const wu = Number.isFinite(u) ? ((u % 1) + 1) % 1 : 0;
        const wv = Number.isFinite(v) ? ((v % 1) + 1) % 1 : 0;
        px = Math.min(img.width - 1, Math.floor(wu * img.width));
        py = Math.min(img.height - 1, Math.floor(wv * img.height));
        pOff = (py * img.width + px) * 4;
      }
      for (let a = 0; a < 3; a++) {
        const vc = (model.colours[t * 9 + a] + model.colours[t * 9 + 3 + a] + model.colours[t * 9 + 6 + a]) / 3;
        let c = screenFactor(vc, a) * (factor ? factor[a] : 1);
        if (pOff >= 0) c *= img.data[pOff + a] / 255;
        outCols[out * 3 + a] = Math.round(clamp(c, 0, 1) * 255);
      }
    }
    return {positions: outPos, triangles: outTris, colours: outCols};
  }

  function placeTextures(mesh, sources, target, pages, characterId = null, costume = 0, cos = null) {
    const TF = dep('TextureFit', './texture-fit.js'), CG = dep('CostumeGeometry', './costume-geometry.js');
    const FC = dep('FaceCopies', './face-copies.js');
    const T = mesh.triangles.length / 3;
    const headParts = [target.bone.head, target.bone.neck].filter(b => b !== undefined);
    const corner = (t, k) => mesh.triangles[t * 3 + k];
    const onHead = t => [0, 1, 2].filter(k => headParts.includes(mesh.parts[corner(t, k)])).length >= 2;
    const lists = pages.length > 1 && headParts.length ? [[], []] : [[]];
    for (let t = 0; t < T; t++) lists[lists.length > 1 && onHead(t) ? 1 : 0].push(t);
    const out = {
      images: [], names: [], triImage: new Int32Array(T).fill(-1), uvs: new Float64Array(T * 6),
      colours: new Float64Array(T * 3).fill(1), detail: [], droppedLeftover: false,
    };

    const reservedFor = (slot, baseOnly) => {
      if (cos && typeof cos.keepOff === 'function') return baseOnly ? cos.keepOff(slot).base : cos.keepOff(slot).areas;
      const list = characterId === null || characterId === undefined
        ? []
        : FC.areas(characterId, costume, slot).map(a => a.r);
      if (cos && typeof cos.otherUse === 'function') list.push(...cos.otherUse(slot).areas);
      return list;
    };

    const fitList = (list, page, reserved) => {
      const uvs = new Float64Array(list.length * 6);
      const materials = Int32Array.from(list, t => mesh.groups[t]);
      const weights = Float64Array.from(list, t => {
        const p = [0, 1, 2].map(k => Array.from(mesh.positions.slice(corner(t, k) * 3, corner(t, k) * 3 + 3)));
        return len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2;
      });
      list.forEach((t, i) => { for (let k = 0; k < 6; k++) uvs[i * 6 + k] = mesh.uvs[t * 6 + k]; });
      const usable = page.paletteRows || Array.from({length: page.rows}, (_, i) => i);
      return {
        usable,
        r: TF.fitTextures({uvs, materials, weights}, sources, {
          maxImages: Math.min(usable.length, 12),
          pageSize: 256,
          reserved,
        }),
      };
    };

    const applyFit = (list, page, fit) => {
      const {usable, r} = fit;
      const first = out.images.length;
      r.images.forEach((img, i) => { out.images.push(img); out.names.push(`tex_s${page.slot}_p${usable[i]}`); });
      list.forEach((t, i) => {
        out.triImage[t] = r.triImage[i] < 0 ? -1 : first + r.triImage[i];
        for (let k = 0; k < 6; k++) out.uvs[t * 6 + k] = r.uvs[i * 6 + k];
        const flat = r.colours[i]; // [r, g, b] in 0..255, or null on a textured triangle
        // Vertex colours in a .glb are linear light (the importer turns them into screen values), so turn this one back.
        if (flat) for (let k = 0; k < 3; k++) out.colours[t * 3 + k] = CG.srgbToLin(flat[k] / 255);
      });
      out.detail.push({page: page.slot, images: r.images.map(m => `${m.width}x${m.height}`), report: r.report});
    };

    let headFit = null;
    if (lists.length > 1 && lists[1].length) {
      try {
        headFit = fitList(lists[1], pages[1], reservedFor(pages[1].slot, false));
      } catch (_) {
        // Nothing fits beside the reserved areas on the head page; put the head on the first page too.
        lists[0] = Array.from({length: T}, (_, t) => t);
        lists.length = 1;
      }
    }
    if (lists[0].length) {
      let bodyFit;
      try {
        bodyFit = fitList(lists[0], pages[0], reservedFor(pages[0].slot, false));
      } catch (_) {
        bodyFit = fitList(lists[0], pages[0], reservedFor(pages[0].slot, true));
        out.droppedLeftover = true;
      }
      applyFit(lists[0], pages[0], bodyFit);
    }
    if (headFit) applyFit(lists[1], pages[1], headFit);
    return out;
  }

  function buildPrims(target, mesh, tex, tint) {
    const normalAt = cornerNormals(mesh.positions, mesh.triangles);
    const byImage = new Map();
    const spare = new Map(); // main part -> every part that shows the same body part
    for (const list of Object.values(target.variants)) if (list.length > 1) spare.set(list[0], list);
    let written = 0;
    for (let t = 0; t < mesh.triangles.length / 3; t++) {
      const v = Array.from(mesh.triangles.slice(t * 3, t * 3 + 3));
      const main = v.map(i => mesh.parts[i]).find(b => spare.has(b));
      const image = tex.triImage[t];
      let prim = byImage.get(image);
      if (!prim) {
        prim = {image, material: image < 0 ? 'col' : tex.names[image], position: [], normal: [], colour: [], joint: [], uv: []};
        byImage.set(image, prim);
      }
      for (const shown of main === undefined ? [-1] : spare.get(main)) {
        written++;
        for (let k = 0; k < 3; k++) {
          const part = mesh.parts[v[k]];
          prim.position.push(...mesh.positions.slice(v[k] * 3, v[k] * 3 + 3));
          prim.normal.push(...normalAt(t, k));
          for (let a = 0; a < 3; a++) prim.colour.push(clamp(tint[t * 9 + k * 3 + a] * (image < 0 ? tex.colours[t * 3 + a] : 1), 0, 1));
          prim.colour.push(1);
          prim.joint.push(part === main ? shown : part);
          prim.uv.push(tex.uvs[t * 6 + k * 2], tex.uvs[t * 6 + k * 2 + 1]);
        }
      }
    }
    return {prims: Array.from(byImage.values()), written};
  }

  /* Colours for the three corners of a triangle after the simplifier. One point often has several colours (the edge of a sock),
     so a colour per point would bleed. An untouched triangle keeps its own corners. A changed one takes, at each point, the
     colour of a source face of the same group that lies closest to the triangle's average. */
  function cornerColours(triangles, colours, groups) {
    const turned = v => { const k = v.indexOf(Math.min(...v)); return [k, (k + 1) % 3, (k + 2) % 3]; };
    const own = new Map(), at = new Map();
    const colour = i => [colours[i * 3], colours[i * 3 + 1], colours[i * 3 + 2]];
    for (let t = 0; t < groups.length; t++) {
      const v = [0, 1, 2].map(k => triangles[t * 3 + k]), o = turned(v);
      own.set(groups[t] + ':' + o.map(k => v[k]), o.map(k => colour(t * 3 + k)));
      v.forEach((p, k) => {
        const key = groups[t] + ':' + p;
        if (!at.has(key)) at.set(key, []);
        at.get(key).push(colour(t * 3 + k));
      });
    }
    return (v, group) => {
      const o = turned(v), same = own.get(group + ':' + o.map(k => v[k]));
      const out = [];
      if (same) { o.forEach((k, i) => { out[k] = same[i]; }); return out; }
      const lists = v.map(p => at.get(group + ':' + p) || [[1, 1, 1]]);
      const mean = mulS(lists.map(l => mulS(l.reduce(add, [0, 0, 0]), 1 / l.length)).reduce(add, [0, 0, 0]), 1 / 3);
      return lists.map(l => l.reduce((a, b) => (len(sub(b, mean)) < len(sub(a, mean)) - 1e-9 ? b : a)));
    };
  }

  // PS1-ripped models often store 128/255 as neutral vertex colour on textured faces, making pictures dark.
  // Returns 2 when textured corners look half-bright (enough corners, low median and 98th percentile), else 1.
  function pictureBrightness(model, sources) {
    const CG = dep('CostumeGeometry', './costume-geometry.js');
    const T = model.triMaterial.length;
    const hasUnder = Boolean(model.underColours && model.underColours.length === T * 9);
    const peaks = [];
    for (let t = 0; t < T; t++) {
      const mat = model.triMaterial[t];
      if (!(sources[mat] && sources[mat].image)) continue;
      if (hasUnder && Number.isFinite(model.underColours[t * 9])) continue;
      for (let k = 0; k < 3; k++) {
        const o = t * 9 + k * 3;
        peaks.push(Math.max(
          CG.linToSrgb(model.colours[o]),
          CG.linToSrgb(model.colours[o + 1]),
          CG.linToSrgb(model.colours[o + 2])
        ));
      }
    }
    if (peaks.length < 12) return 1;
    peaks.sort((a, b) => a - b);
    const at = p => peaks[Math.floor((peaks.length - 1) * p)];
    return at(0.5) <= 128 / 255 + 1e-6 && at(0.98) <= 200 / 255 + 1e-6 ? 2 : 1;
  }

  // Precomputed 12-subdivision barycentric lattice (78 interior points) for see-through face checks.
  const SOLID_BARY = [];
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12 - i; j++) {
      const b0 = (i + 1 / 3) / 12, b1 = (j + 1 / 3) / 12;
      SOLID_BARY.push([b0, b1, 1 - b0 - b1]);
    }
  }

  // Flags source triangles whose see-through material would leave holes in the body surface.
  function solidFaces(model, sources, mode) {
    const T = model.triangles.length / 3;
    const flags = new Uint8Array(T);
    if (!T || mode === 'file') return flags;
    const hasUnder = Boolean(model.underColours && model.underColours.length === T * 9);
    const isSolidMode = mode === 'solid';
    let candCount = 0;
    for (let t = 0; t < T; t++) {
      const src = sources[model.triMaterial[t]];
      if (!(src && src.image && src.image.width > 0 && src.image.height > 0 && src.image.data)) continue;
      if (!src.alphaMode || src.alphaMode === 'OPAQUE') continue;
      if (hasUnder && Number.isFinite(model.underColours[t * 9])) continue;
      flags[t] = 1;
      candCount++;
    }
    if (!candCount || isSolidMode) return flags;

    const uvs = model.uvs;
    const hidden = new Uint8Array(T);
    const minVis = Math.ceil(SOLID_BARY.length * 0.05);
    let hiddenCount = 0;
    for (let t = 0; t < T; t++) {
      if (!flags[t]) continue;
      const src = sources[model.triMaterial[t]];
      const {data, width, height} = src.image;
      const f3 = src.factor && src.factor.length >= 4 && Number.isFinite(src.factor[3]) ? src.factor[3] : 1;
      const cutoff = src.alphaMode === 'BLEND' ? 0.5 : (Number.isFinite(src.alphaCutoff) ? clamp(src.alphaCutoff, 0, 1) : 0.5);
      const u0 = uvs ? uvs[t * 6] : 0, v0 = uvs ? uvs[t * 6 + 1] : 0;
      const u1 = uvs ? uvs[t * 6 + 2] : 0, v1 = uvs ? uvs[t * 6 + 3] : 0;
      const u2 = uvs ? uvs[t * 6 + 4] : 0, v2 = uvs ? uvs[t * 6 + 5] : 0;
      let vis = 0;
      if (f3 >= cutoff) {
        for (let p = 0; p < SOLID_BARY.length; p++) {
          const b = SOLID_BARY[p];
          const u = u0 * b[0] + u1 * b[1] + u2 * b[2];
          const v = v0 * b[0] + v1 * b[1] + v2 * b[2];
          const fu = Number.isFinite(u) ? Math.floor(u * width) : 0;
          const fv = Number.isFinite(v) ? Math.floor(v * height) : 0;
          let px = fu % width; if (px < 0) px += width;
          let py = fv % height; if (py < 0) py += height;
          if ((data[(py * width + px) * 4 + 3] / 255) * f3 >= cutoff) {
            if (++vis >= minVis) break;
          }
        }
      }
      if (vis < minVis) {
        hidden[t] = 1;
        hiddenCount++;
      } else {
        flags[t] = 0;
      }
    }
    if (!hiddenCount) return flags;

    const pos = model.positions, tris = model.triangles;
    const {min, max} = bounds(pos);
    const dx = max[0] - min[0], dy = max[1] - min[1], dz = max[2] - min[2];
    const extent = Math.max(dx, dy, dz);
    if (!(extent > 0)) {
      flags.fill(0);
      return flags;
    }
    const areaEps = 1e-12 * extent * extent;

    // Clear zero-area hidden faces and group the rest into patches joined through points at the same place.
    const up = new Int32Array(T);
    const size = new Int32Array(T);
    const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
    const pointOwner = new Map();
    const qScale = 1e5 / extent;
    let remaining = 0;
    for (let t = 0; t < T; t++) {
      if (!flags[t]) continue;
      const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
      const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
      const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      if (Math.hypot(nx, ny, nz) <= areaEps) {
        flags[t] = 0;
        continue;
      }
      up[t] = t;
      size[t] = 1;
      remaining++;
      for (let k = 0; k < 3; k++) {
        const o = tris[t * 3 + k] * 3;
        const ix = Math.round((pos[o] - min[0]) * qScale);
        const iy = Math.round((pos[o + 1] - min[1]) * qScale);
        const iz = Math.round((pos[o + 2] - min[2]) * qScale);
        const key = (ix * 131072 + iy) * 131072 + iz;
        const prev = pointOwner.get(key);
        if (prev === undefined) {
          pointOwner.set(key, t);
        } else {
          const ra = find(t), rb = find(prev);
          if (ra !== rb) {
            if (size[ra] < size[rb]) { up[ra] = rb; size[rb] += size[ra]; }
            else { up[rb] = ra; size[ra] += size[rb]; }
          }
        }
      }
    }
    if (!remaining) return flags;

    remaining = 0;
    for (let t = 0; t < T; t++) {
      if (!flags[t]) continue;
      if (size[find(t)] < 4) flags[t] = 0;
      else remaining++;
    }
    if (!remaining || hiddenCount === T) return flags;

    // Grid of visible faces so the normal-ray check stays fast on large models.
    const maxDist = 0.015 * extent;
    const cellSize = extent / 32;
    const invCell = 1 / cellSize;
    const gx = Math.max(1, Math.min(32, Math.ceil(dx * invCell)));
    const gy = Math.max(1, Math.min(32, Math.ceil(dy * invCell)));
    const gz = Math.max(1, Math.min(32, Math.ceil(dz * invCell)));
    const cells = new Array(gx * gy * gz);
    let visCount = 0;
    for (let u = 0; u < T; u++) {
      if (hidden[u]) continue;
      const a = tris[u * 3] * 3, b = tris[u * 3 + 1] * 3, c = tris[u * 3 + 2] * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      if (Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) <= areaEps) continue;
      visCount++;
      const ix0 = clamp(Math.floor((Math.min(ax, bx, cx) - min[0]) * invCell), 0, gx - 1);
      const ix1 = clamp(Math.floor((Math.max(ax, bx, cx) - min[0]) * invCell), 0, gx - 1);
      const iy0 = clamp(Math.floor((Math.min(ay, by, cy) - min[1]) * invCell), 0, gy - 1);
      const iy1 = clamp(Math.floor((Math.max(ay, by, cy) - min[1]) * invCell), 0, gy - 1);
      const iz0 = clamp(Math.floor((Math.min(az, bz, cz) - min[2]) * invCell), 0, gz - 1);
      const iz1 = clamp(Math.floor((Math.max(az, bz, cz) - min[2]) * invCell), 0, gz - 1);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iy = iy0; iy <= iy1; iy++) {
          const base = (ix * gy + iy) * gz;
          for (let iz = iz0; iz <= iz1; iz++) {
            const ci = base + iz;
            let bucket = cells[ci];
            if (!bucket) { bucket = []; cells[ci] = bucket; }
            bucket.push(u);
          }
        }
      }
    }
    if (!visCount) return flags;

    const seen = new Int32Array(T);
    const pad = 1e-6 * extent;
    const distLim = maxDist + 1e-9 * extent;
    let stamp = 0;
    for (let t = 0; t < T; t++) {
      if (!flags[t]) continue;
      const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      nx /= nl; ny /= nl; nz /= nl;
      const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
      const rx = Math.abs(nx) * maxDist + pad, ry = Math.abs(ny) * maxDist + pad, rz = Math.abs(nz) * maxDist + pad;
      const ix0 = Math.max(0, Math.floor((mx - rx - min[0]) * invCell));
      const ix1 = Math.min(gx - 1, Math.floor((mx + rx - min[0]) * invCell));
      if (ix0 > ix1) continue;
      const iy0 = Math.max(0, Math.floor((my - ry - min[1]) * invCell));
      const iy1 = Math.min(gy - 1, Math.floor((my + ry - min[1]) * invCell));
      if (iy0 > iy1) continue;
      const iz0 = Math.max(0, Math.floor((mz - rz - min[2]) * invCell));
      const iz1 = Math.min(gz - 1, Math.floor((mz + rz - min[2]) * invCell));
      if (iz0 > iz1) continue;
      stamp++;
      let hit = false;
      for (let ix = ix0; ix <= ix1 && !hit; ix++) {
        for (let iy = iy0; iy <= iy1 && !hit; iy++) {
          const base = (ix * gy + iy) * gz;
          for (let iz = iz0; iz <= iz1 && !hit; iz++) {
            const bucket = cells[base + iz];
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              const u = bucket[bi];
              if (seen[u] === stamp) continue;
              seen[u] = stamp;
              const ua = tris[u * 3] * 3, ub = tris[u * 3 + 1] * 3, uc = tris[u * 3 + 2] * 3;
              const v0x = pos[ua], v0y = pos[ua + 1], v0z = pos[ua + 2];
              const ue1x = pos[ub] - v0x, ue1y = pos[ub + 1] - v0y, ue1z = pos[ub + 2] - v0z;
              const ue2x = pos[uc] - v0x, ue2y = pos[uc + 1] - v0y, ue2z = pos[uc + 2] - v0z;
              const px = ny * ue2z - nz * ue2y, py = nz * ue2x - nx * ue2z, pz = nx * ue2y - ny * ue2x;
              const det = ue1x * px + ue1y * py + ue1z * pz;
              if (Math.abs(det) <= areaEps) continue;
              const invDet = 1 / det;
              const tx = mx - v0x, ty = my - v0y, tz = mz - v0z;
              const bu = (tx * px + ty * py + tz * pz) * invDet;
              if (bu < -1e-6 || bu > 1 + 1e-6) continue;
              const qx = ty * ue1z - tz * ue1y, qy = tz * ue1x - tx * ue1z, qz = tx * ue1y - ty * ue1x;
              const bv = (nx * qx + ny * qy + nz * qz) * invDet;
              if (bv < -1e-6 || bu + bv > 1 + 1e-6) continue;
              const dist = (ue2x * qx + ue2y * qy + ue2z * qz) * invDet;
              if (Math.abs(dist) <= distLim) {
                flags[t] = 0;
                hit = true;
                break;
              }
            }
          }
        }
      }
    }
    return flags;
  }

  /* fitCostume(cos, source, options) -> {glb, report, target}
     source: .glb bytes, or what ModelSource.readModel returns.
     options: hands (the dancer's hand table entry); images (decoded {data, width, height}, one per model image) or
       decodeImage(bytes, mimeType); check(glb) -> {ok, over, errors}, a dry run of the importer where over is the number
       of bytes too many; triangles; size (1 = the dancer's height); brightness ('auto' or 0.5..3, multiplies textured
       face vertex colours in screen values); plainBrightness (0.5..1.5, default 1, multiplies vertex colours of faces
       with no picture in screen values); seeThrough ('auto' makes large empty see-through body patches
       solid, 'file' keeps them as in the file, 'solid' makes every see-through material solid); turn (degrees);
       useSkeleton; joints;
       onRound(number), called before each trial. */
  function fitCostume(cos, source, options = {}) {
    const MS = dep('MeshSimplify', './mesh-simplify.js');
    const model = source && source.positions ? source : dep('ModelSource', './model-source.js').readModel(source);
    const report = {notes: (model.warnings || []).slice(), attempts: []};
    const target = targetSkeleton(cos, options.hands || null);
    const body = sourceBody(model, options, report);
    const posed = pose(body, target, clamp(options.size || 1, 0.5, 2));
    const T = model.triangles.length / 3;
    report.sourceTriangles = T;
    report.originalTriangles = cos.faces.reduce((s, f) => s + (f.corners.length === 4 ? 2 : 1), 0);
    report.scale = posed.scale;

    const images = options.images || model.images.map(i => options.decodeImage(i.bytes, i.mimeType));
    const sources = model.materials.map(m => ({
      image: (m.image >= 0 && images[m.image]) || null, factor: m.factor && m.factor.map(screenFactor),
      alphaMode: m.alphaMode, alphaCutoff: clamp(m.alphaCutoff, 0, 1),
    }));
    if (report.skeleton === 'none') report.outline = buildOutline(body.positions, model, sources);
    const pages = pagePlan(cos);
    if (pages[0].mode === 'spare') {
      report.notes.push('This dancer has no palette of its own to spare, so the name tag or an attack effect may show wrong colours.');
    } else if (pages[0].mode === 'all' && pages.some(p => p.otherRows > 0)) {
      report.notes.push('All texture palettes are in use, so the second dancer or a prop may show wrong colours.');
    }
    const CG = dep('CostumeGeometry', './costume-geometry.js');
    const ME = dep('ModelEncode', './model-encode.js');
    const characterId = ME.characterOf(cos && cos.e);
    const costume = cos && cos.e >= 195 ? 1 : 0;
    const hasUnder = Boolean(model.underColours && model.underColours.length === T * 9);
    const manualBright = typeof options.brightness === 'number' && Number.isFinite(options.brightness);
    const brightAuto = !manualBright;
    const brightFactor = manualBright ? clamp(options.brightness, 0.5, 3) : pictureBrightness(model, sources);
    report.brightness = {factor: brightFactor, auto: brightAuto};
    const manualPlainBright = typeof options.plainBrightness === 'number' && Number.isFinite(options.plainBrightness);
    const plainBrightFactor = manualPlainBright ? clamp(options.plainBrightness, 0.5, 1.5) : 1;
    report.plainBrightness = {factor: plainBrightFactor};
    if (brightAuto && brightFactor === 2) {
      report.notes.push('The pictures looked dark in this file, so they were brightened; change "Picture brightness" if they are now too light.');
    }
    let colours = model.colours;
    if (brightFactor !== 1 || plainBrightFactor !== 1) {
      colours = Float64Array.from(model.colours);
      for (let t = 0; t < T; t++) {
        const mat = model.triMaterial[t];
        const hasPic = Boolean(sources[mat] && sources[mat].image);
        const factor = hasPic
          ? (hasUnder && Number.isFinite(model.underColours[t * 9]) ? 1 : brightFactor)
          : plainBrightFactor;
        if (factor === 1) continue;
        for (let i = t * 9; i < t * 9 + 9; i++) {
          colours[i] = CG.srgbToLin(clamp(CG.linToSrgb(colours[i]) * factor, 0, 1));
        }
      }
    }
    const tinted = colours.some(c => c < 0.999);

    // A face with one plain colour keeps it: its colour joins the group, so points shared with other colours cannot mix them.
    // A decal face with COLOR_1 under colour gets its own texture source per (material, rounded under colour, rounded tint).
    // Its display colour rule is mix(COLOR_1, texture x COLOR_0 x 2, alpha), so COLOR_0 x 2 is baked into the texture and the
    // output vertex tint becomes 1.0 (which the importer encodes as neutral 128) so the under colour is never darkened or tinted.
    const seeMode = options.seeThrough === 'file' || options.seeThrough === 'solid' ? options.seeThrough : 'auto';
    const solid = solidFaces(model, sources, seeMode);
    let solidCount = 0;
    for (let t = 0; t < T; t++) if (solid[t]) solidCount++;
    report.seeThrough = {mode: seeMode, solidFaces: solidCount};
    if (seeMode === 'auto' && solidCount > 0) {
      report.notes.push(`${solidCount} faces are completely see-through in this file and would leave holes, so they were made solid; change "See-through parts" if they should stay open.`);
    }

    const decalSourceOf = new Map();
    const solidSourceOf = new Map();
    const NEUTRAL_TINT = [1, 1, 1, 1, 1, 1, 1, 1, 1];
    const kinds = [], kindOf = new Map(), groups = Int32Array.from({length: T}, (_, t) => {
      const mat = model.triMaterial[t];
      const c = Array.from(colours.slice(t * 9, t * 9 + 9), v => clamp(v, 0, 1));
      const plain = c.every((v, i) => Math.abs(v - c[i % 3]) < 0.02);
      const u0 = hasUnder ? model.underColours[t * 9] : NaN;
      if (hasUnder && Number.isFinite(u0) && sources[mat] && sources[mat].image) {
        const uDisp = [0, 1, 2].map(a => CG.linToSrgb(clamp(
          (model.underColours[t * 9 + a] + model.underColours[t * 9 + 3 + a] + model.underColours[t * 9 + 6 + a]) / 3,
          0, 1
        )));
        const cDisp = [0, 1, 2].map(a => CG.linToSrgb(clamp((c[a] + c[3 + a] + c[6 + a]) / 3, 0, 1)));
        const uKey = uDisp.map(v => Math.round(v * 15));
        const tKey = cDisp.map(v => Math.round(v * 15));
        const key = `${mat}:u${uKey}:t${tKey}`;
        if (!kindOf.has(key)) {
          let srcIdx = decalSourceOf.get(key);
          if (srcIdx === undefined) {
            srcIdx = sources.length;
            sources.push(Object.assign({}, sources[mat], {under: uDisp, tint: cDisp.map(v => v * 2)}));
            decalSourceOf.set(key, srcIdx);
          }
          kindOf.set(key, kinds.push({material: mat, source: srcIdx, tint: NEUTRAL_TINT}) - 1);
        }
        return kindOf.get(key);
      }
      const isSolid = Boolean(solid[t]);
      let srcIdx = mat;
      if (isSolid) {
        srcIdx = solidSourceOf.get(mat);
        if (srcIdx === undefined) {
          srcIdx = sources.length;
          sources.push(Object.assign({}, sources[mat], {alphaMode: 'OPAQUE'}));
          solidSourceOf.set(mat, srcIdx);
        }
      }
      const key = `${mat}${isSolid ? ':solid' : ''}:${plain ? c.slice(0, 3).map(v => Math.round(v * 15)) : 'mixed'}`;
      if (!kindOf.has(key)) kindOf.set(key, kinds.push({material: mat, source: srcIdx, tint: plain ? c : null}) - 1);
      return kindOf.get(key);
    });

    const coloursOf = tinted ? cornerColours(model.triangles, colours, groups) : null;

    const partLimits = {};
    for (const role of ['leftHand', 'rightHand']) if (target.variants[role]) partLimits[target.variants[role][0]] = HAND_VERTICES;
    let goal = options.triangles || Math.max(MAX_TRIANGLES, report.originalTriangles);
    let maxVertsPerPart = 200, glb = null, droppedLeftover = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (options.onRound) options.onRound(attempt + 1);
      const mesh = MS.simplify({
        positions: posed.positions, triangles: model.triangles, uvs: model.uvs, groups, parts: posed.part,
      }, {targetTriangles: Math.max(MIN_TRIANGLES, Math.round(goal)), maxVertsPerPart, partLimits});
      const count = mesh.triangles.length / 3;
      const tint = new Float64Array(count * 9).fill(1);
      if (tinted) for (let t = 0; t < count; t++) {
        const kept = kinds[mesh.groups[t]].tint;
        const three = kept ? null : coloursOf([0, 1, 2].map(k => mesh.vertexMap[mesh.triangles[t * 3 + k]]), mesh.groups[t]);
        for (let i = 0; i < 9; i++) tint[t * 9 + i] = kept ? kept[i % 3] : three[Math.floor(i / 3)][i % 3];
      }
      const tex = placeTextures({...mesh, groups: Array.from(mesh.groups, k => kinds[k].source)}, sources, target, pages, characterId, costume, cos);
      droppedLeftover = Boolean(tex.droppedLeftover);
      const {prims, written} = buildPrims(target, mesh, tex, tint);
      glb = writeCostume(cos, new Map(), prims, tex.images);
      Object.assign(report, {triangles: count, writtenTriangles: written, textures: tex.detail});
      if (!options.check) break;
      const verdict = options.check(glb);
      report.check = verdict;
      report.attempts.push({goal: Math.round(goal), triangles: count, written, over: verdict.over || 0, ok: verdict.ok});
      const crowded = (verdict.errors || []).some(e => /over the limit of 256 per part/.test(e));
      if (verdict.ok || !(verdict.over > 0 || crowded) || count <= MIN_TRIANGLES) break;
      if (crowded) maxVertsPerPart = Math.round(maxVertsPerPart * 0.82);
      // A triangle costs about 100 bytes, and a hand triangle that once per hand shape.
      if (verdict.over > 0) goal = Math.min(count * 0.95, count - (verdict.over / 100) * (count / written) * 1.05);
    }
    if (droppedLeftover) {
      report.notes.push('The new pictures did not fit beside the extra graphics on the texture page, so the name tag or an attack effect may show parts of the new pictures.');
    }
    report.parts = target.bone;
    // Parts the game shows instead of another one (hand shapes, a spare head); a preview leaves them out.
    report.hidden = [].concat(...Object.values(target.variants).map(list => list.slice(1)));
    report.handShapes = {left: (target.variants.leftHand || []).length, right: (target.variants.rightHand || []).length};
    return {glb, report, target};
  }

  return {fitCostume, targetSkeleton, partFor, guessJoints, findLimbs, turn, writeCostume, pose, sourceBody, pictureBrightness, solidFaces, REQUIRED, MAX_TRIANGLES};
});
