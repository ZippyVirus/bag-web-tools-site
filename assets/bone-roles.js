(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BoneRoles = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const REQUIRED_ROLES = [
    'hips', 'head',
    'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
    'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
  ];

  const ALL_ROLES = [
    'hips', 'spine', 'chest', 'neck', 'head',
    'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
    'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
    'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
    'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  ];

  // Right-handed bases turning each candidate up axis to +y'.
  const UP_BASES = [
    { name: 'y',  x: [1, 0, 0],  y: [0, 1, 0],  z: [0, 0, 1] },
    { name: '-y', x: [-1, 0, 0], y: [0, -1, 0], z: [0, 0, 1] },
    { name: 'z',  x: [1, 0, 0],  y: [0, 0, 1],  z: [0, -1, 0] },
    { name: '-z', x: [1, 0, 0],  y: [0, 0, -1], z: [0, 1, 0] },
    { name: 'x',  x: [0, -1, 0], y: [1, 0, 0],  z: [0, 0, 1] },
    { name: '-x', x: [0, 1, 0],  y: [-1, 0, 0], z: [0, 0, 1] },
  ];
  const UP_BASE_MAP = Object.fromEntries(UP_BASES.map((b) => [b.name, b]));

  const HELPER_TOKENS = new Set([
    'twist', 'roll', 'ik', 'fk', 'pole', 'target', 'ctrl', 'control', 'end', 'nub', 'tip', 'helper',
    'physics', 'phys', 'jiggle', 'spring', 'mch', 'wgt', 'gizmo', 'driver', 'corrective', 'dummy', 'socket',
    'eye', 'eyelid', 'brow', 'jaw', 'tongue', 'teeth', 'ear', 'hair', 'ponytail', 'skirt', 'coat', 'cape',
    'cloth', 'tail', 'wing', 'breast', 'finger', 'thumb', 'index', 'middle', 'ring', 'pinky', 'little',
    'metacarpal', 'carpal', 'palm', 'heel', 'metatarsal',
  ]);

  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const projectPos = (p, b) => [dot3(p, b.x), dot3(p, b.y), dot3(p, b.z)];

  function buildTree(joints) {
    const n = joints.length;
    const parent = new Int32Array(n);
    const children = Array.from({ length: n }, () => []);
    const depth = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const p = typeof joints[i].parent === 'number' ? joints[i].parent : -1;
      parent[i] = (p >= 0 && p < n && p !== i) ? p : -1;
      if (parent[i] >= 0) children[parent[i]].push(i);
    }
    for (let i = 0; i < n; i++) {
      let d = 0, cur = parent[i], guard = n;
      while (cur >= 0 && guard-- > 0) { d++; cur = parent[cur]; }
      depth[i] = d;
    }
    return { n, parent, children, depth };
  }

  function isAncestor(tree, anc, node) {
    if (anc < 0 || node < 0 || anc === node) return false;
    let cur = tree.parent[node], guard = tree.n;
    while (cur >= 0 && guard-- > 0) {
      if (cur === anc) return true;
      cur = tree.parent[cur];
    }
    return false;
  }

  function getLca(tree, a, b) {
    if (a < 0 || b < 0) return -1;
    let u = a, v = b, guard = tree.n * 2;
    while (u !== v && guard-- > 0) {
      if (tree.depth[u] > tree.depth[v]) u = tree.parent[u];
      else if (tree.depth[v] > tree.depth[u]) v = tree.parent[v];
      else { u = tree.parent[u]; v = tree.parent[v]; }
      if (u < 0 || v < 0) return -1;
    }
    return u === v ? u : -1;
  }

  function getPath(tree, anc, desc) {
    const rev = [];
    let cur = desc, guard = tree.n;
    while (cur >= 0 && guard-- > 0) {
      rev.push(cur);
      if (cur === anc) break;
      cur = tree.parent[cur];
    }
    return rev[rev.length - 1] === anc ? rev.reverse() : [];
  }

  function getJointUse(jointUse, idx) {
    if (!jointUse || idx < 0 || idx >= jointUse.length) return 0;
    const v = jointUse[idx];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }

  const countRequired = (roles) => REQUIRED_ROLES.filter((r) => typeof roles[r] === 'number').length;
  const getMissing = (roles) => REQUIRED_ROLES.filter((r) => typeof roles[r] !== 'number');

  const COINCIDENT_SIBLING_ROLES = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'head'];

  function buildJointRole(joints, tree, roles) {
    const own = new Array(tree.n).fill(null);
    for (const role of ALL_ROLES) {
      const idx = roles[role];
      if (typeof idx === 'number' && idx >= 0 && idx < tree.n) own[idx] = role;
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < tree.n; i++) {
      const p = joints[i].position;
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
    const eps = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 1e-4;
    for (const role of COINCIDENT_SIBLING_ROLES) {
      const idx = roles[role];
      if (typeof idx !== 'number' || idx < 0 || idx >= tree.n) continue;
      const p0 = joints[idx].position;
      let top = idx, guard = tree.n;
      while (tree.parent[top] >= 0 && guard-- > 0 && dist3(p0, joints[tree.parent[top]].position) <= eps) {
        top = tree.parent[top];
        if (!own[top]) own[top] = role;
      }
      const par = tree.parent[top];
      if (par >= 0) {
        for (const s of tree.children[par]) {
          if (!own[s] && dist3(p0, joints[s].position) <= eps) own[s] = role;
        }
      }
    }

    const out = new Array(tree.n);
    for (let i = 0; i < tree.n; i++) {
      let cur = i, found = null, guard = tree.n;
      while (cur >= 0 && guard-- > 0) {
        if (own[cur]) { found = own[cur]; break; }
        cur = tree.parent[cur];
      }
      out[i] = found || 'hips';
    }
    return out;
  }

  function computeUpFromRoles(joints, roles) {
    if (typeof roles.hips !== 'number' || typeof roles.head !== 'number') return 'y';
    const p0 = joints[roles.hips].position;
    const p1 = joints[roles.head].position;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    if (ay >= ax && ay >= az) return dy >= 0 ? 'y' : '-y';
    if (az >= ax && az >= ay) return dz >= 0 ? 'z' : '-z';
    return dx >= 0 ? 'x' : '-x';
  }

  function computeOrientationFromRoles(joints, roles, upName, method, warnings) {
    const basis = UP_BASE_MAP[upName] || UP_BASE_MAP.y;
    let height = (typeof roles.hips === 'number' && typeof roles.head === 'number')
      ? dist3(joints[roles.hips].position, joints[roles.head].position) * 2
      : 0;
    if (height <= 1e-6) {
      let yMin = Infinity, yMax = -Infinity;
      for (const j of joints) {
        const py = dot3(j.position, basis.y);
        if (py < yMin) yMin = py;
        if (py > yMax) yMax = py;
      }
      height = yMax > yMin ? yMax - yMin : 1;
    }

    const pairs = [
      ['leftUpperArm', 'rightUpperArm'], ['leftUpperLeg', 'rightUpperLeg'],
      ['leftFoot', 'rightFoot'], ['leftHand', 'rightHand'],
    ];
    let lx = 0, lz = 0, pairCount = 0;
    for (const [lr, rr] of pairs) {
      if (typeof roles[lr] === 'number' && typeof roles[rr] === 'number') {
        const lp = projectPos(joints[roles[lr]].position, basis);
        const rp = projectPos(joints[roles[rr]].position, basis);
        lx += lp[0] - rp[0];
        lz += lp[2] - rp[2];
        pairCount++;
      }
    }
    const forwardFromNames = (pairCount > 0 && Math.abs(lx) > 0.01 * height * pairCount) ? (lx > 0 ? 1 : -1) : 0;

    let tx = 0, tz = 0, toeCount = 0;
    for (const [fr, tr] of [['leftFoot', 'leftToes'], ['rightFoot', 'rightToes']]) {
      if (typeof roles[fr] === 'number' && typeof roles[tr] === 'number') {
        const fp = projectPos(joints[roles[fr]].position, basis);
        const tp = projectPos(joints[roles[tr]].position, basis);
        tx += tp[0] - fp[0];
        tz += tp[2] - fp[2];
        toeCount++;
      }
    }
    const hasToes = toeCount > 0 && Math.hypot(tx, tz) > 0.005 * height * toeCount;
    const forwardFromToes = (hasToes && Math.abs(tz) >= Math.abs(tx)) ? (tz > 0 ? 1 : -1) : 0;

    let mirroredNames = false;
    let forward = forwardFromNames;
    if (method === 'shape') {
      forward = forwardFromToes;
    } else if (hasToes && pairCount > 0) {
      // cross((0,1,0), toeDir) = (tz, 0, -tx) points toward anatomical left.
      if (tz * lx - tx * lz < -1e-6 * height * height) {
        mirroredNames = true;
        warnings.push('Bone left/right names contradict foot-to-toe direction.');
      }
      forward = forwardFromToes !== 0 ? forwardFromToes : forwardFromNames;
    }
    return { forward, mirroredNames };
  }

  // ---- Step 1: VRM ----

  function tryVrm(joints, vrm) {
    if (!vrm || !vrm.bones || typeof vrm.bones !== 'object') return null;
    const b = vrm.bones;
    const valid = (idx) => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < joints.length;
    const roles = {};
    const used = new Set();
    const assign = (role, idx) => {
      if (!valid(idx) || used.has(idx)) return;
      roles[role] = idx;
      used.add(idx);
    };

    // Assign spine before chest so duplicate fallback keeps spine for the lower bone.
    assign('hips', b.hips);
    assign('spine', b.spine);
    assign('chest', valid(b.upperChest) ? b.upperChest : (valid(b.chest) ? b.chest : b.spine));
    assign('neck', b.neck);
    assign('head', b.head);
    for (const role of ALL_ROLES.slice(5)) assign(role, b[role]);
    return countRequired(roles) >= 12 ? roles : null;
  }

  // ---- Step 2: Names ----

  function parseMmdName(raw) {
    if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(raw)) return null;
    const s = raw.trim();
    if (/IK|ＩＫ|捩|親指|人指|中指|薬指|小指|目|髪|スカート|胸/.test(s) ||
        (s.includes('先') && !s.includes('つま先') && !s.includes('足先'))) {
      return { helper: true, side: null, part: null };
    }
    if (s === 'センター' || s === '下半身' || s === '腰') return { helper: false, side: null, part: 'hips' };
    if (s === '上半身2' || s === '上半身２') return { helper: false, side: null, part: 'chest' };
    if (s === '上半身') return { helper: false, side: null, part: 'spine' };
    if (s === '首') return { helper: false, side: null, part: 'neck' };
    if (s === '頭') return { helper: false, side: null, part: 'head' };

    let side = null, body = s;
    if (s.startsWith('左')) { side = 'left'; body = s.slice(1); }
    else if (s.startsWith('右')) { side = 'right'; body = s.slice(1); }
    else if (s.endsWith('左')) { side = 'left'; body = s.slice(0, -1); }
    else if (s.endsWith('右')) { side = 'right'; body = s.slice(0, -1); }
    if (!side) return null;

    const map = {
      肩: 'shoulder', 腕: 'upperArm', ひじ: 'lowerArm', 肘: 'lowerArm',
      手首: 'hand', 手: 'hand', 足: 'upperLeg', ひざ: 'lowerLeg', 膝: 'lowerLeg',
      足首: 'foot', つま先: 'toes', 足先: 'toes',
    };
    return map[body] ? { helper: false, side, part: map[body] } : null;
  }

  function normalizeAsciiName(raw) {
    let s = String(raw || '').trim();
    let orgPrefix = false;
    if (/\.\d{3}$/.test(s)) s = s.slice(0, -4);

    // Strip known rig prefixes while preserving L/R side markers in J_Bip_L_/R_.
    let prev = null;
    while (s !== prev) {
      prev = s;
      if (/^DEF-/i.test(s)) s = s.slice(4);
      else if (/^ORG-/i.test(s)) { orgPrefix = true; s = s.slice(4); }
      else if (/^MCH-/i.test(s)) return { helper: true, side: null, tokens: [], orgPrefix };
      else if (/^mixamorig\d*[:_]?/i.test(s)) s = s.replace(/^mixamorig\d*[:_]?/i, '');
      else if (/^ValveBiped[._\s-]*Bip\d*[._\s-]*/i.test(s)) s = s.replace(/^ValveBiped[._\s-]*Bip\d*[._\s-]*/i, '');
      else if (/^Bip\d+[._\s-]+/i.test(s)) s = s.replace(/^Bip\d+[._\s-]+/i, '');
      else if (/^CC_Base_/i.test(s)) s = s.replace(/^CC_Base_/i, '');
      else if (/^J_Bip_C_/i.test(s)) s = s.replace(/^J_Bip_C_/i, '');
      else if (/^J_Bip_([LR])_/i.test(s)) s = s.replace(/^J_Bip_([LR])_/i, '$1_');
      else if (/^(Armature|Character\d+|rig)[_.\s-]+/i.test(s)) s = s.replace(/^(Armature|Character\d+|rig)[_.\s-]+/i, '');
    }

    s = s
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-zA-Z])(\d+)/g, '$1 $2')
      .replace(/(\d+)([a-zA-Z])/g, '$1 $2');

    const rawTokens = s.toLowerCase().split(/[_\-.\s:/]+/).filter(Boolean);
    if (rawTokens.some((t) => HELPER_TOKENS.has(t))) return { helper: true, side: null, tokens: rawTokens, orgPrefix };

    let side = null;
    const tokens = [];
    for (const t of rawTokens) {
      if (t === 'left' || t === 'l') {
        if (!side) side = 'left';
        if (side === 'left') continue;
      }
      if (t === 'right' || t === 'r') {
        if (!side) side = 'right';
        if (side === 'right') continue;
      }
      tokens.push(t);
    }
    return { helper: false, side, tokens, orgPrefix };
  }

  function classifyAsciiTokens(info, hasKnee, hasUpperLegWord) {
    if (info.helper || info.tokens.length === 0) return null;
    const joined = info.tokens.filter((t) => !/^\d+$/.test(t)).join('');
    if (!joined) return null;

    if (!info.side) {
      if (joined === 'hips' || joined === 'hip' || joined === 'pelvis') return { role: 'hips', priority: 3 };
      if (joined === 'upperchest' || joined === 'chestupper') return { role: 'chest', priority: 4 };
      if (joined === 'chest' || joined === 'chestlower' || joined === 'ribcage' || joined === 'thorax' || joined === 'torso') {
        return { role: 'chest', priority: 3 };
      }
      if (joined === 'spine' || joined === 'abdomen' || joined === 'abdomenlower' ||
          joined === 'abdomenupper' || joined === 'waist') {
        return { role: 'spine', priority: joined === 'spine' ? 3 : 2, isRawSpine: joined === 'spine' };
      }
      if (joined === 'neck') return { role: 'neck', priority: 3 };
      if (joined === 'head') return { role: 'head', priority: 3 };
      return null;
    }

    const p = info.side;
    if (joined === 'shoulder' || joined === 'clavicle' || joined === 'collar') return { role: p + 'Shoulder', priority: 3 };
    if (joined === 'upperarm' || joined === 'uparm' || joined === 'shldr' || joined === 'shldrbend') {
      return { role: p + 'UpperArm', priority: 3 };
    }
    if (joined === 'arm' || joined === 'humerus' || joined === 'bicep') return { role: p + 'UpperArm', priority: 2 };
    if (joined === 'lowerarm' || joined === 'lowarm' || joined === 'forearm' || joined === 'forearmbend') {
      return { role: p + 'LowerArm', priority: 3 };
    }
    if (joined === 'elbow') return { role: p + 'LowerArm', priority: 2 };
    if (joined === 'hand' || joined === 'wrist') return { role: p + 'Hand', priority: joined === 'hand' ? 3 : 2 };
    if (joined === 'upperleg' || joined === 'upleg' || joined === 'thigh' || joined === 'thighbend' || joined === 'femur') {
      return { role: p + 'UpperLeg', priority: 3 };
    }
    if (joined === 'lowerleg' || joined === 'lowleg' || joined === 'calf' || joined === 'shin') {
      return { role: p + 'LowerLeg', priority: 3 };
    }
    if (joined === 'knee') return { role: p + 'LowerLeg', priority: 2 };
    // 'Leg' is upperLeg only when the rig uses 'Knee' without an explicit UpperLeg/Thigh word.
    if (joined === 'leg') return { role: p + (hasKnee && !hasUpperLegWord ? 'UpperLeg' : 'LowerLeg'), priority: 2 };
    if (joined === 'foot' || joined === 'ankle') return { role: p + 'Foot', priority: joined === 'foot' ? 3 : 2 };
    if (joined === 'toe' || joined === 'toes' || joined === 'toebase' || joined === 'ball') {
      return { role: p + 'Toes', priority: 3 };
    }
    return null;
  }

  function tryNames(joints, tree, jointUse) {
    const n = joints.length;
    const parsed = new Array(n);
    let hasKnee = false, hasUpperLegWord = false;

    for (let i = 0; i < n; i++) {
      const mmd = parseMmdName(joints[i].name || '');
      if (mmd) { parsed[i] = { kind: 'mmd', data: mmd }; continue; }
      const ascii = normalizeAsciiName(joints[i].name || '');
      parsed[i] = { kind: 'ascii', data: ascii };
      if (!ascii.helper && ascii.side) {
        const j = ascii.tokens.filter((t) => !/^\d+$/.test(t)).join('');
        if (j === 'knee') hasKnee = true;
        if (j === 'upperleg' || j === 'upleg' || j === 'thigh' || j === 'thighbend') hasUpperLegWord = true;
      }
    }

    const candidates = Object.create(null);
    const spineChain = [];
    const addCand = (role, idx, priority, orgPrefix) => {
      if (!candidates[role]) candidates[role] = [];
      candidates[role].push({ idx, priority, orgPrefix: !!orgPrefix, depth: tree.depth[idx] });
    };

    for (let i = 0; i < n; i++) {
      const p = parsed[i];
      if (p.kind === 'mmd') {
        const d = p.data;
        if (d.helper || !d.part) continue;
        const role = d.side ? (d.side + d.part[0].toUpperCase() + d.part.slice(1)) : d.part;
        addCand(role, i, 3, false);
        if (role === 'spine') spineChain.push({ idx: i, depth: tree.depth[i], isRawSpine: false, orgPrefix: false });
      } else {
        const c = classifyAsciiTokens(p.data, hasKnee, hasUpperLegWord);
        if (!c) continue;
        addCand(c.role, i, c.priority, p.data.orgPrefix);
        if (c.role === 'spine') {
          spineChain.push({ idx: i, depth: tree.depth[i], isRawSpine: !!c.isRawSpine, orgPrefix: !!p.data.orgPrefix });
        }
      }
    }

    // Prefer non-ORG, higher priority, highest in hierarchy (smallest depth), then higher jointUse.
    for (const list of Object.values(candidates)) {
      list.sort((a, b) => (a.orgPrefix !== b.orgPrefix ? (a.orgPrefix ? 1 : -1)
        : a.priority !== b.priority ? b.priority - a.priority
        : a.depth !== b.depth ? a.depth - b.depth
        : getJointUse(jointUse, b.idx) - getJointUse(jointUse, a.idx) || a.idx - b.idx));
    }

    const roles = {};
    const used = new Set();
    const pickFirst = (role) => {
      const list = candidates[role];
      if (!list) return;
      for (const item of list) {
        if (!used.has(item.idx)) { roles[role] = item.idx; used.add(item.idx); return; }
      }
    };

    for (const role of ALL_ROLES.slice(5)) pickFirst(role);
    pickFirst('hips');
    pickFirst('head');
    pickFirst('neck');
    pickFirst('chest');

    // Handle Blender Rigify spine chain (DEF-spine .. DEF-spine.006) when hips/head are not named separately.
    const nonOrgSpines = spineChain.filter((s) => !s.orgPrefix);
    const activeSpines = nonOrgSpines.length > 0 ? nonOrgSpines : spineChain;
    const rawSpines = activeSpines.filter((s) => s.isRawSpine).sort((a, b) => a.depth - b.depth);
    if (rawSpines.length >= 4 && typeof roles.hips !== 'number' && typeof roles.head !== 'number') {
      roles.hips = rawSpines[0].idx; used.add(roles.hips);
      roles.head = rawSpines[rawSpines.length - 1].idx; used.add(roles.head);
      if (typeof roles.neck !== 'number' && rawSpines.length >= 5 && !used.has(rawSpines[rawSpines.length - 2].idx)) {
        roles.neck = rawSpines[rawSpines.length - 2].idx; used.add(roles.neck);
      }
      if (typeof roles.spine !== 'number' && !used.has(rawSpines[1].idx)) {
        roles.spine = rawSpines[1].idx; used.add(roles.spine);
      }
      if (typeof roles.chest !== 'number') {
        const armL = typeof roles.leftShoulder === 'number' ? roles.leftShoulder : roles.leftUpperArm;
        const armR = typeof roles.rightShoulder === 'number' ? roles.rightShoulder : roles.rightUpperArm;
        let chestIdx = (typeof armL === 'number' && typeof armR === 'number') ? getLca(tree, armL, armR) : -1;
        if (chestIdx < 0 || used.has(chestIdx)) chestIdx = rawSpines[Math.min(3, rawSpines.length - 3)].idx;
        if (chestIdx >= 0 && !used.has(chestIdx)) { roles.chest = chestIdx; used.add(chestIdx); }
      }
    } else {
      pickFirst('spine');
      if (typeof roles.chest !== 'number' && activeSpines.length >= 2) {
        const sorted = activeSpines.slice().sort((a, b) => a.depth - b.depth);
        const top = sorted[sorted.length - 1];
        if (top && !used.has(top.idx)) { roles.chest = top.idx; used.add(top.idx); }
      }
    }

    validateAndRepairNamedChains(joints, tree, roles, candidates);
    return countRequired(roles) >= 9 ? roles : null;
  }

  function validateAndRepairNamedChains(joints, tree, roles, candidates) {
    if (typeof roles.hips !== 'number' &&
        typeof roles.leftUpperLeg === 'number' && typeof roles.rightUpperLeg === 'number') {
      const lca = getLca(tree, roles.leftUpperLeg, roles.rightUpperLeg);
      if (lca >= 0) {
        if (roles.spine === lca) {
          const nextSpine = (candidates.spine || []).find((x) => x.idx !== lca && isAncestor(tree, lca, x.idx));
          if (nextSpine) roles.spine = nextSpine.idx;
          else delete roles.spine;
        }
        roles.hips = lca;
      }
    }

    const isUsedByOther = (idx, skipRole) => {
      for (const [r, v] of Object.entries(roles)) {
        if (r !== skipRole && v === idx) return true;
      }
      return false;
    };

    const chains = [
      ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand'],
      ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'],
      ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes'],
      ['rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'],
    ];

    for (let c = 0; c < chains.length; c++) {
      const ch = chains[c];
      for (let i = 0; i < ch.length; i++) {
        for (let j = i + 1; j < ch.length; j++) {
          const ri = ch[i], rj = ch[j];
          if (typeof roles[ri] === 'number' && typeof roles[rj] === 'number' && !isAncestor(tree, roles[ri], roles[rj])) {
            const altJ = (candidates[rj] || []).find((x) => !isUsedByOther(x.idx, rj) && isAncestor(tree, roles[ri], x.idx));
            const altI = altJ ? null : (candidates[ri] || []).find((x) => !isUsedByOther(x.idx, ri) && isAncestor(tree, x.idx, roles[rj]));
            if (altJ) roles[rj] = altJ.idx;
            else if (altI) roles[ri] = altI.idx;
            else if (ri === 'leftShoulder' || ri === 'rightShoulder') delete roles[ri];
            else delete roles[rj];
          }
        }
      }
      repairMiddle(joints, tree, roles, c < 2 ? ch[1] : ch[0], c < 2 ? ch[2] : ch[1], c < 2 ? ch[3] : ch[2]);
    }

    const torso = ['hips', 'spine', 'chest', 'neck', 'head'];
    for (let i = 0; i < torso.length; i++) {
      for (let j = i + 1; j < torso.length; j++) {
        const ri = torso[i], rj = torso[j];
        if (typeof roles[ri] === 'number' && typeof roles[rj] === 'number' && !isAncestor(tree, roles[ri], roles[rj])) {
          if (rj === 'chest' || rj === 'neck' || rj === 'spine') delete roles[rj];
        }
      }
    }
  }

  function repairMiddle(joints, tree, roles, upperRole, midRole, endRole) {
    if (typeof roles[midRole] === 'number') return;
    const u = roles[upperRole], e = roles[endRole];
    if (typeof u !== 'number' || typeof e !== 'number') return;
    const path = getPath(tree, u, e);
    if (path.length < 3) return;
    let best = -1, bestScore = -1;
    for (let i = 1; i < path.length - 1; i++) {
      const l1 = dist3(joints[u].position, joints[path[i]].position);
      const l2 = dist3(joints[path[i]].position, joints[e].position);
      if (l1 <= 1e-6 || l2 <= 1e-6) continue;
      const score = (Math.min(l1, l2) * Math.min(l1, l2)) / Math.max(l1, l2);
      if (score > bestScore) { bestScore = score; best = path[i]; }
    }
    if (best >= 0) roles[midRole] = best;
  }

  // ---- Step 3: Shape ----

  function getActiveJoints(joints, tree) {
    const n = joints.length;
    if (n === 0) return { active: [], activeSet: new Uint8Array(0) };

    const compStats = new Map();
    for (let i = 0; i < n; i++) {
      let r = i, guard = n;
      while (tree.parent[r] >= 0 && guard-- > 0) r = tree.parent[r];
      let st = compStats.get(r);
      if (!st) { st = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], count: 0 }; compStats.set(r, st); }
      const p = joints[i].position;
      for (let a = 0; a < 3; a++) {
        if (p[a] < st.min[a]) st.min[a] = p[a];
        if (p[a] > st.max[a]) st.max[a] = p[a];
      }
      st.count++;
    }

    let mainRoot = -1, mainDiag = -1, mainCount = -1, mainViable = false;
    for (const [r, st] of compStats.entries()) {
      const d = dist3(st.min, st.max);
      const viable = st.count >= 9;
      if ((viable && !mainViable) ||
          (viable === mainViable && (d > mainDiag * 1.001 || (Math.abs(d - mainDiag) <= 1e-6 && st.count > mainCount)))) {
        mainDiag = d; mainCount = st.count; mainRoot = r; mainViable = viable;
      }
    }

    const originEps = Math.max(1e-7, mainDiag * 1e-5);
    const atOrigin = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const p = joints[i].position;
      if (Math.hypot(p[0], p[1], p[2]) <= originEps) atOrigin[i] = 1;
    }

    // Mark subtrees whose joints all lie at the origin as unused.
    const subtreeAllOrigin = new Uint8Array(n).fill(1);
    const order = [];
    const stack = mainRoot >= 0 ? [mainRoot] : [];
    while (stack.length > 0) {
      const u = stack.pop();
      order.push(u);
      for (const c of tree.children[u]) stack.push(c);
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const u = order[i];
      if (!atOrigin[u] || tree.children[u].some((c) => !subtreeAllOrigin[c])) subtreeAllOrigin[u] = 0;
    }

    const active = [];
    const activeSet = new Uint8Array(n);
    for (const u of order) {
      if (!subtreeAllOrigin[u]) { active.push(u); activeSet[u] = 1; }
    }
    return { active, activeSet };
  }

  // Pick the best joint among coincident neighbors: larger jointUse, else higher in tree.
  function pickCoincidentBest(idx, joints, tree, activeSet, jointUse, eps) {
    let best = idx, bestUse = getJointUse(jointUse, idx), bestDepth = tree.depth[idx];
    const p0 = joints[idx].position;
    const consider = (cand) => {
      if (cand < 0 || !activeSet[cand] || dist3(p0, joints[cand].position) > eps) return;
      const u = getJointUse(jointUse, cand), d = tree.depth[cand];
      if (u > bestUse || (u === bestUse && d < bestDepth) || (u === bestUse && d === bestDepth && cand < best)) {
        best = cand; bestUse = u; bestDepth = d;
      }
    };
    const par = tree.parent[idx];
    if (par >= 0) { consider(par); for (const s of tree.children[par]) consider(s); }
    for (const c of tree.children[idx]) consider(c);
    return best;
  }

  function collapsePathCoincident(path, joints, tree, activeSet, jointUse, eps) {
    const out = [];
    for (let s = 0; s < path.length;) {
      let e = s;
      const p0 = joints[path[s]].position;
      while (e + 1 < path.length && dist3(p0, joints[path[e + 1]].position) <= eps) e++;
      let best = path[s], bestUse = getJointUse(jointUse, best), bestDepth = tree.depth[best];
      for (let k = s; k <= e; k++) {
        const cand = pickCoincidentBest(path[k], joints, tree, activeSet, jointUse, eps);
        const u = getJointUse(jointUse, cand), d = tree.depth[cand];
        if (u > bestUse || (u === bestUse && d < bestDepth)) { best = cand; bestUse = u; bestDepth = d; }
      }
      out.push(best);
      s = e + 1;
    }
    return out;
  }

  // Collect direct non-coincident descendants so coincident pivot bones do not hide branches.
  function getNonCoincidentChildren(rootIdx, tree, pos, activeSet, eps) {
    const out = [];
    const stack = [rootIdx];
    const p0 = pos[rootIdx];
    while (stack.length > 0) {
      const u = stack.pop();
      for (const c of tree.children[u]) {
        if (!activeSet[c]) continue;
        if (dist3(p0, pos[c]) <= eps) stack.push(c);
        else out.push(c);
      }
    }
    return out;
  }

  function segmentThreeJointLimb(path, pos, wantDownward, midX) {
    const k = path.length - 1;
    if (k < 2) return null;
    let best = null;
    let bestSkipFirst = null;
    for (let i = 0; i < k - 1; i++) {
      for (let j = i + 1; j < k; j++) {
        const pi = pos[path[i]], pj = pos[path[j]], pk = pos[path[k]];
        // A joint near the midline is never an upper arm when a joint farther out lies between it and the lower arm.
        if (!wantDownward && typeof midX === 'number') {
          const upperX = Math.abs(pi[0] - midX);
          const lowerX = Math.abs(pj[0] - midX);
          if (upperX < 0.25 * lowerX) {
            let hasOutward = false;
            for (let m = i + 1; m < j; m++) {
              if (Math.abs(pos[path[m]][0] - midX) > upperX) { hasOutward = true; break; }
            }
            if (hasOutward) continue;
          }
        }
        const l1 = dist3(pi, pj), l2 = dist3(pj, pk);
        if (l1 <= 1e-6 || l2 <= 1e-6) continue;
        if (wantDownward && (pi[1] <= pj[1] || pj[1] <= pk[1])) continue;
        const minL = Math.min(l1, l2), maxL = Math.max(l1, l2);
        const score = (minL * minL) / maxL;
        const cand = { i, j, k, upper: path[i], lower: path[j], end: path[k], l1, l2, eq: minL / maxL, score };
        if (!best || score > best.score) best = cand;
        if (i === 1 && (!bestSkipFirst || score > bestSkipFirst.score)) bestSkipFirst = cand;
      }
    }
    // Keep a short clavicle as shoulder when upper/lower arm segments are at least as equal without it.
    if (!wantDownward && best && best.i === 0 && bestSkipFirst) {
      const clavLen = dist3(pos[path[0]], pos[path[1]]);
      if (bestSkipFirst.eq >= best.eq && clavLen <= 0.6 * bestSkipFirst.l1 &&
          bestSkipFirst.l1 + bestSkipFirst.l2 >= 0.7 * (best.l1 + best.l2)) {
        return bestSkipFirst;
      }
    }
    return best;
  }

  function computeMirrorMap(active, pos, H) {
    let xMin = Infinity, xMax = -Infinity;
    const xs = active.map((u) => {
      const x = pos[u][0];
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      return x;
    }).sort((a, b) => a - b);
    const xMedian = xs[xs.length >> 1];
    const xCenter = 0.5 * (xMin + xMax);
    const tolSq = (0.06 * H) * (0.06 * H);

    const evalMid = (xMid) => {
      const mirror = new Int32Array(pos.length).fill(-1);
      let pairs = 0;
      for (let i = 0; i < active.length; i++) {
        const u = active[i], pu = pos[u], dxu = pu[0] - xMid;
        if (Math.abs(dxu) <= 0.02 * H) continue;
        const mx = 2 * xMid - pu[0];
        let best = -1, bestDistSq = tolSq;
        for (let j = 0; j < active.length; j++) {
          if (i === j) continue;
          const v = active[j], pv = pos[v];
          if ((pv[0] - xMid) * dxu >= 0) continue;
          const ex = pv[0] - mx, ey = pv[1] - pu[1], ez = pv[2] - pu[2];
          const dSq = ex * ex + ey * ey + ez * ez;
          if (dSq <= bestDistSq) { bestDistSq = dSq; best = v; }
        }
        if (best >= 0) { mirror[u] = best; pairs++; }
      }
      return { xMid, mirror, pairs };
    };

    const m1 = evalMid(xCenter);
    const m2 = Math.abs(xMedian - xCenter) > 0.005 * H ? evalMid(xMedian) : m1;
    return m2.pairs > m1.pairs ? m2 : m1;
  }

  function markSubtree(tree, rootIdx, flags) {
    const st = [rootIdx];
    while (st.length > 0) {
      const u = st.pop();
      flags[u] = 1;
      for (const c of tree.children[u]) st.push(c);
    }
  }

  function evaluateShapeForAxis(joints, tree, active, activeSet, jointUse, basis) {
    const n = joints.length;
    const pos = new Array(n);
    let yMin = Infinity, yMax = -Infinity;
    for (const u of active) {
      const p = projectPos(joints[u].position, basis);
      pos[u] = p;
      if (p[1] < yMin) yMin = p[1];
      if (p[1] > yMax) yMax = p[1];
    }
    const H = yMax - yMin;
    if (H <= 1e-6) return null;
    const eps = H * 1e-4;

    const { xMid, mirror, pairs } = computeMirrorMap(active, pos, H);
    if (pairs < 6) return null;

    // 1. Find leg pair: symmetric non-central chains reaching lowest y' with knee halfway.
    const legCands = [];
    const seenPairs = new Set();
    for (const u of active) {
      const v = mirror[u];
      if (v < 0 || pos[u][1] > yMin + 0.22 * H) continue;
      const a = Math.min(u, v), b = Math.max(u, v), key = a * n + b;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);

      const lca = getLca(tree, a, b);
      if (lca < 0 || !activeSet[lca] || Math.abs(pos[lca][0] - xMid) > 0.10 * H) continue;
      const hipsRel = (pos[lca][1] - yMin) / H;
      if (hipsRel < 0.25 || hipsRel > 0.72) continue;

      const rawA = getPath(tree, lca, a).slice(1);
      const rawB = getPath(tree, lca, b).slice(1);
      const pathA = collapsePathCoincident(rawA, joints, tree, activeSet, jointUse, eps);
      const pathB = collapsePathCoincident(rawB, joints, tree, activeSet, jointUse, eps);
      if (pathA.length < 3 || pathB.length < 3) continue;

      let toesA = -1, toesB = -1, legA = pathA, legB = pathB;
      while (legA.length >= 4 && legB.length >= 4) {
        const pEnd = pos[legA[legA.length - 1]], pPrev = pos[legA[legA.length - 2]];
        const seg = [pEnd[0] - pPrev[0], pEnd[1] - pPrev[1], pEnd[2] - pPrev[2]];
        const segLen = Math.hypot(seg[0], seg[1], seg[2]);
        const legDrop = pos[legA[0]][1] - pPrev[1];
        const horiz = Math.hypot(seg[0], seg[2]);
        if (segLen < 0.35 * legDrop && segLen < 0.18 * H && horiz > 0.02 * H && Math.abs(seg[1]) < 0.75 * horiz) {
          toesA = legA[legA.length - 1]; toesB = legB[legB.length - 1];
          legA = legA.slice(0, -1); legB = legB.slice(0, -1);
        } else {
          break;
        }
      }

      const segA = segmentThreeJointLimb(legA, pos, true);
      const segB = segmentThreeJointLimb(legB, pos, true);
      if (!segA || !segB) continue;
      const totalLen = 0.5 * (segA.l1 + segA.l2 + segB.l1 + segB.l2);
      const avgEq = 0.5 * (segA.eq + segB.eq);
      if (totalLen < 0.30 * H || avgEq < 0.50) continue;

      const reachBottom = Math.max(0, 1 - (Math.min(pos[a][1], pos[b][1]) - yMin) / (0.18 * H));
      const hipScore = 1 - Math.min(1, Math.abs(hipsRel - 0.50) / 0.30);
      const score = 3.0 * reachBottom + 2.5 * (totalLen / H) + 1.5 * avgEq + 0.8 * hipScore + (toesA >= 0 ? 0.35 : 0);
      legCands.push({ lca, segA, segB, toesA, toesB, branchA: rawA[0], branchB: rawB[0], score });
    }
    if (legCands.length === 0) return null;
    legCands.sort((a, b) => b.score - a.score);
    const bestLeg = legCands[0];
    const hips = pickCoincidentBest(bestLeg.lca, joints, tree, activeSet, jointUse, eps);

    const inLegSubtree = new Uint8Array(n);
    markSubtree(tree, bestLeg.branchA, inLegSubtree);
    markSubtree(tree, bestLeg.branchB, inLegSubtree);

    // 2. Highest central joint reachable from hips (bounds chest below head).
    let topCentral = hips, topCentralY = pos[hips][1];
    const st = [hips];
    while (st.length > 0) {
      const u = st.pop();
      if (inLegSubtree[u] || !activeSet[u]) continue;
      if (Math.abs(pos[u][0] - xMid) <= 0.08 * H && pos[u][1] > topCentralY) { topCentralY = pos[u][1]; topCentral = u; }
      for (const c of tree.children[u]) if (!inLegSubtree[c] && activeSet[c]) st.push(c);
    }

    // 3. Find arm pair: symmetric chains starting high from a central chest ancestor.
    const findHandEndIndex = (path) => {
      for (let i = 2; i < path.length; i++) {
        const u = path[i];
        const activeKids = getNonCoincidentChildren(u, tree, pos, activeSet, eps);
        const nextLen = i + 1 < path.length ? dist3(pos[u], pos[path[i + 1]]) : 0;
        const shortKids = activeKids.filter((c) => dist3(pos[u], pos[c]) < 0.12 * H);
        // Require short finger-like branches so forearm twist bones do not masquerade as a hand.
        if (shortKids.length >= 2 && nextLen < 0.12 * H && dist3(pos[path[0]], pos[u]) >= 0.18 * H) return i;
      }
      if (path.length >= 4) {
        const lastLen = dist3(pos[path[path.length - 2]], pos[path[path.length - 1]]);
        const prevLen = dist3(pos[path[path.length - 3]], pos[path[path.length - 2]]);
        if (lastLen < 0.35 * prevLen && lastLen < 0.06 * H) return path.length - 2;
      }
      return path.length - 1;
    };

    const armCands = [];
    const seenArmPairs = new Set();
    for (const u of active) {
      const v = mirror[u];
      if (inLegSubtree[u] || v < 0 || inLegSubtree[v]) continue;
      const lca = getLca(tree, u, v);
      if (lca < 0 || !activeSet[lca] || (lca !== hips && !isAncestor(tree, hips, lca))) continue;
      if (Math.abs(pos[lca][0] - xMid) > 0.10 * H || pos[lca][1] < pos[hips][1] + 0.05 * H) continue;
      if (topCentral !== hips && pos[lca][1] >= topCentralY - 0.03 * H) continue;

      const rawA = getPath(tree, lca, u).slice(1);
      const rawB = getPath(tree, lca, v).slice(1);
      const colA = collapsePathCoincident(rawA, joints, tree, activeSet, jointUse, eps);
      const colB = collapsePathCoincident(rawB, joints, tree, activeSet, jointUse, eps);
      if (colA.length < 3 || colB.length < 3) continue;

      const endIdxA = findHandEndIndex(colA), endIdxB = findHandEndIndex(colB);
      const handA = colA[endIdxA], handB = colB[endIdxB];
      const key = Math.min(handA, handB) * n + Math.max(handA, handB);
      if (seenArmPairs.has(key)) continue;
      seenArmPairs.add(key);

      const armPathA = colA.slice(0, endIdxA + 1), armPathB = colB.slice(0, endIdxB + 1);
      if (armPathA.length < 3 || armPathB.length < 3) continue;
      if (0.5 * (pos[armPathA[0]][1] + pos[armPathB[0]][1]) < pos[hips][1] + 0.12 * H) continue;

      const segA = segmentThreeJointLimb(armPathA, pos, false, pos[hips][0]);
      const segB = segmentThreeJointLimb(armPathB, pos, false, pos[hips][0]);
      if (!segA || !segB) continue;
      const totalLen = 0.5 * (segA.l1 + segA.l2 + segB.l1 + segB.l2);
      const avgEq = 0.5 * (segA.eq + segB.eq);
      if (totalLen < 0.18 * H || avgEq < 0.50) continue;

      const chestRel = (pos[lca][1] - yMin) / H;
      const fingerKidsA = getNonCoincidentChildren(handA, tree, pos, activeSet, eps).length;
      const score = 3.0 * (totalLen / H) + 1.8 * avgEq + 1.2 * (chestRel >= 0.55 && chestRel <= 0.85 ? 1 : 0.3) +
        Math.min(0.6, (Math.abs(pos[segA.upper][0] - xMid) / H) * 3) + (fingerKidsA >= 2 ? 0.5 : 0);

      armCands.push({
        lca, segA, segB, shoulderA: segA.i > 0 ? armPathA[0] : -1, shoulderB: segB.i > 0 ? armPathB[0] : -1,
        branchA: rawA[0], branchB: rawB[0], score,
      });
    }
    if (armCands.length === 0) return null;
    armCands.sort((a, b) => b.score - a.score);
    const bestArm = armCands[0];
    const chest = pickCoincidentBest(bestArm.lca, joints, tree, activeSet, jointUse, eps);

    // 4. Trace spine (hips -> chest) and neck/head (chest -> head).
    const torsoPath = collapsePathCoincident(getPath(tree, hips, chest), joints, tree, activeSet, jointUse, eps);
    const spine = torsoPath.length >= 3 ? torsoPath[1] : -1;

    const inArmSubtree = new Uint8Array(n);
    markSubtree(tree, bestArm.branchA, inArmSubtree);
    markSubtree(tree, bestArm.branchB, inArmSubtree);

    const headChain = [];
    let cur = chest, guard = n;
    while (guard-- > 0) {
      const upKids = getNonCoincidentChildren(cur, tree, pos, activeSet, eps).filter((c) => {
        if (inLegSubtree[c] || inArmSubtree[c]) return false;
        const dy = pos[c][1] - pos[cur][1];
        return Math.abs(pos[c][0] - xMid) <= 0.08 * H && dy > 0.005 * H && dy >= 0.45 * Math.abs(pos[c][2] - pos[cur][2]);
      });
      if (upKids.length === 0) break;
      upKids.sort((a, b) => {
        const d = Math.abs(pos[a][0] - xMid) - Math.abs(pos[b][0] - xMid);
        return Math.abs(d) > 0.01 * H ? d : pos[b][1] - pos[a][1];
      });
      headChain.push(pickCoincidentBest(upKids[0], joints, tree, activeSet, jointUse, eps));
      cur = upKids[0];
      const nextKids = getNonCoincidentChildren(cur, tree, pos, activeSet, eps);
      if (nextKids.length >= 2 && nextKids.some((c) => dist3(pos[nextKids[0]], pos[c]) > eps)) break;
    }
    if (headChain.length === 0) return null;
    // A tip bone that moves no vertices (such as "head top") only marks the end of the head.
    const moves = (top) => joints.some((_, i) => {
      if (!(getJointUse(jointUse, i) > 0)) return false;
      for (let j = i; j >= 0; j = tree.parent[j]) if (j === top) return true;
      return false;
    });
    if (jointUse) while (headChain.length >= 2 && !moves(headChain[headChain.length - 1])) headChain.pop();
    const head = headChain[headChain.length - 1];
    const neck = headChain.length >= 2 ? headChain[0] : -1;
    if (pos[head][1] <= pos[chest][1] || pos[chest][1] <= pos[hips][1]) return null;

    // 5. Decide left/right using toes (left = up x forward); without toes, left = larger x', forward = 0.
    let sideAIsLeft = pos[bestLeg.segA.end][0] >= pos[bestLeg.segB.end][0];
    let forward = 0;
    if (bestLeg.toesA >= 0 && bestLeg.toesB >= 0) {
      const fA = pos[bestLeg.segA.end], tA = pos[bestLeg.toesA];
      const fB = pos[bestLeg.segB.end], tB = pos[bestLeg.toesB];
      const tx = 0.5 * ((tA[0] - fA[0]) + (tB[0] - fB[0]));
      const tz = 0.5 * ((tA[2] - fA[2]) + (tB[2] - fB[2]));
      const tLen = Math.hypot(tx, tz);
      if (tLen > 0.01 * H) {
        const leftX = tz / tLen, leftZ = -tx / tLen;
        const dA = (fA[0] - xMid) * leftX + (fA[2] - pos[hips][2]) * leftZ;
        const dB = (fB[0] - xMid) * leftX + (fB[2] - pos[hips][2]) * leftZ;
        sideAIsLeft = dA >= dB;
        if (Math.abs(tz) >= Math.abs(tx)) forward = tz > 0 ? 1 : -1;
      }
    }

    const legLeftPos = sideAIsLeft ? pos[bestLeg.segA.upper] : pos[bestLeg.segB.upper];
    const armADist = Math.hypot(pos[bestArm.segA.upper][0] - legLeftPos[0], pos[bestArm.segA.upper][2] - legLeftPos[2]);
    const armBDist = Math.hypot(pos[bestArm.segB.upper][0] - legLeftPos[0], pos[bestArm.segB.upper][2] - legLeftPos[2]);
    const armAIsLeft = armADist <= armBDist;

    const roles = { hips, head };
    if (spine >= 0 && spine !== hips && spine !== chest) roles.spine = spine;
    if (chest >= 0 && chest !== hips) roles.chest = chest;
    if (neck >= 0 && neck !== head && neck !== chest) roles.neck = neck;

    const lLeg = sideAIsLeft ? bestLeg.segA : bestLeg.segB;
    const rLeg = sideAIsLeft ? bestLeg.segB : bestLeg.segA;
    const lToes = sideAIsLeft ? bestLeg.toesA : bestLeg.toesB;
    const rToes = sideAIsLeft ? bestLeg.toesB : bestLeg.toesA;
    roles.leftUpperLeg = lLeg.upper; roles.leftLowerLeg = lLeg.lower; roles.leftFoot = lLeg.end;
    if (lToes >= 0) roles.leftToes = lToes;
    roles.rightUpperLeg = rLeg.upper; roles.rightLowerLeg = rLeg.lower; roles.rightFoot = rLeg.end;
    if (rToes >= 0) roles.rightToes = rToes;

    const lArm = armAIsLeft ? bestArm.segA : bestArm.segB;
    const rArm = armAIsLeft ? bestArm.segB : bestArm.segA;
    const lSh = armAIsLeft ? bestArm.shoulderA : bestArm.shoulderB;
    const rSh = armAIsLeft ? bestArm.shoulderB : bestArm.shoulderA;
    if (lSh >= 0) roles.leftShoulder = lSh;
    roles.leftUpperArm = lArm.upper; roles.leftLowerArm = lArm.lower; roles.leftHand = lArm.end;
    if (rSh >= 0) roles.rightShoulder = rSh;
    roles.rightUpperArm = rArm.upper; roles.rightLowerArm = rArm.lower; roles.rightHand = rArm.end;

    const headNearTop = Math.max(0, 1 - (yMax - pos[head][1]) / (0.25 * H));
    const totalScore = bestLeg.score + bestArm.score + 1.5 * headNearTop + 1.5 * (pairs / Math.max(1, active.length));
    return { up: basis.name, roles, forward, score: totalScore };
  }

  function tryShape(joints, tree, jointUse) {
    const { active, activeSet } = getActiveJoints(joints, tree);
    if (active.length < 9) return null;
    let best = null;
    for (const basis of UP_BASES) {
      const res = evaluateShapeForAxis(joints, tree, active, activeSet, jointUse, basis);
      if (res && (!best || res.score > best.score)) best = res;
    }
    return best;
  }

  function fillMissingFromShape(roles, shapeRoles, tree) {
    if (!shapeRoles) return;
    // Align shape left/right to named sides when shape lacked toes or names are mirrored.
    let sameVotes = 0, swapVotes = 0;
    const sided = ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot', 'Toes'];
    for (const part of sided) {
      for (const [s1, s2] of [['left', 'right'], ['right', 'left']]) {
        const nr = roles[s1 + part];
        if (typeof nr !== 'number') continue;
        if (shapeRoles[s1 + part] === nr) sameVotes++;
        if (shapeRoles[s2 + part] === nr) swapVotes++;
      }
    }
    const aligned = swapVotes > sameVotes ? Object.fromEntries(Object.entries(shapeRoles).map(([r, idx]) => [
      r.startsWith('left') ? 'right' + r.slice(4) : (r.startsWith('right') ? 'left' + r.slice(5) : r), idx,
    ])) : shapeRoles;

    const used = new Set(Object.values(roles));
    const added = new Set();
    for (const role of ALL_ROLES) {
      if (typeof roles[role] !== 'number' && typeof aligned[role] === 'number' && !used.has(aligned[role])) {
        roles[role] = aligned[role];
        used.add(aligned[role]);
        added.add(role);
      }
    }
    const pairs = [
      ['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand'],
      ['rightUpperArm', 'rightLowerArm'], ['rightLowerArm', 'rightHand'],
      ['leftUpperLeg', 'leftLowerLeg'], ['leftLowerLeg', 'leftFoot'],
      ['rightUpperLeg', 'rightLowerLeg'], ['rightLowerLeg', 'rightFoot'],
    ];
    for (const [a, b] of pairs) {
      if (typeof roles[a] === 'number' && typeof roles[b] === 'number' && !isAncestor(tree, roles[a], roles[b])) {
        if (added.has(a) && !added.has(b)) delete roles[a];
        else delete roles[b];
      }
    }
  }

  function findRoles(input) {
    const joints = (input && Array.isArray(input.joints)) ? input.joints : [];
    const jointUse = (input && Array.isArray(input.jointUse)) ? input.jointUse : null;
    const tree = buildTree(joints);
    const warnings = [];

    if (joints.length === 0) {
      return {
        method: 'none', roles: {}, jointRole: [], up: 'y', mirroredNames: false, forward: 0,
        missing: REQUIRED_ROLES.slice(), confidence: 0, warnings: ['No joints provided.'],
      };
    }

    let method = 'none', roles = {}, shapeResult = null;
    const vrmRoles = tryVrm(joints, input.vrm);
    if (vrmRoles) {
      method = 'vrm';
      roles = vrmRoles;
    } else {
      const nameRoles = tryNames(joints, tree, jointUse);
      if (nameRoles) {
        method = 'names';
        roles = nameRoles;
        if (countRequired(roles) < REQUIRED_ROLES.length) {
          shapeResult = tryShape(joints, tree, jointUse);
          if (shapeResult) fillMissingFromShape(roles, shapeResult.roles, tree);
        }
      } else {
        shapeResult = tryShape(joints, tree, jointUse);
        if (shapeResult && countRequired(shapeResult.roles) >= 9) {
          method = 'shape';
          roles = shapeResult.roles;
        }
      }
    }

    const reqCount = countRequired(roles);
    if (method === 'none' || reqCount < 9) {
      warnings.push('Could not identify at least 9 required humanoid bone roles.');
      return {
        method: 'none', roles: {}, jointRole: new Array(joints.length).fill('hips'), up: 'y',
        mirroredNames: false, forward: 0, missing: REQUIRED_ROLES.slice(), confidence: 0, warnings,
      };
    }

    const up = method === 'shape' ? shapeResult.up : computeUpFromRoles(joints, roles);
    const orient = computeOrientationFromRoles(joints, roles, up, method, warnings);
    const forward = method === 'shape' ? shapeResult.forward : orient.forward;
    const mirroredNames = method === 'shape' ? false : orient.mirroredNames;
    const baseConf = method === 'vrm' ? 1.0 : (method === 'names' ? 0.92 : 0.82);
    const confidence = Math.max(0, Math.min(1, Math.round(
      baseConf * (reqCount / REQUIRED_ROLES.length) * (mirroredNames ? 0.85 : 1) * 1000
    ) / 1000));

    return {
      method, roles, jointRole: buildJointRole(joints, tree, roles), up, mirroredNames, forward,
      missing: getMissing(roles), confidence, warnings,
    };
  }

  return { findRoles };
});
