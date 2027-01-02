(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MeshSimplify = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BORDER_OPEN = 1;
  var BORDER_GROUP = 2;
  var BORDER_PART = 4;

  var NORMAL_DOT_MIN = 0.2;
  var AREA_LEN2_MIN = 1e-24;
  var UV_EPS = 1e-6;
  var CORNER_DOT_THRESHOLD = -0.25;

  function isNumericArray(value) {
    if (Array.isArray(value)) return true;
    if (!ArrayBuffer.isView(value)) return false;
    if (value instanceof DataView) return false;
    if (typeof BigInt64Array !== 'undefined' && value instanceof BigInt64Array) return false;
    if (typeof BigUint64Array !== 'undefined' && value instanceof BigUint64Array) return false;
    return true;
  }

  function validateInput(mesh, options) {
    if (!mesh || typeof mesh !== 'object') {
      throw new Error('MeshSimplify.simplify: mesh must be an object');
    }
    if (!options || typeof options !== 'object') {
      throw new Error('MeshSimplify.simplify: options must be an object');
    }

    var targetTriangles = options.targetTriangles;
    var borderWeight = options.borderWeight === undefined ? 10 : options.borderWeight;
    var maxVertsPerPart = options.maxVertsPerPart === undefined ? 0 : options.maxVertsPerPart;

    if (typeof targetTriangles !== 'number' || !Number.isFinite(targetTriangles) || !Number.isInteger(targetTriangles) || targetTriangles < 0) {
      throw new Error('MeshSimplify.simplify: targetTriangles must be a non-negative integer');
    }
    if (typeof borderWeight !== 'number' || !Number.isFinite(borderWeight) || borderWeight < 0) {
      throw new Error('MeshSimplify.simplify: borderWeight must be a non-negative finite number');
    }
    if (typeof maxVertsPerPart !== 'number' || !Number.isFinite(maxVertsPerPart) || !Number.isInteger(maxVertsPerPart) || maxVertsPerPart < 0) {
      throw new Error('MeshSimplify.simplify: maxVertsPerPart must be a non-negative integer');
    }

    var positions = mesh.positions;
    var triangles = mesh.triangles;
    var uvs = mesh.uvs === undefined ? null : mesh.uvs;
    var groups = mesh.groups;
    var parts = mesh.parts;

    if (!isNumericArray(positions)) {
      throw new Error('MeshSimplify.simplify: positions must be an array or typed array');
    }
    if (positions.length % 3 !== 0) {
      throw new Error('MeshSimplify.simplify: positions length must be a multiple of 3');
    }
    var numVerts = positions.length / 3;
    for (var i = 0; i < positions.length; i++) {
      if (typeof positions[i] !== 'number' || !Number.isFinite(positions[i])) {
        throw new Error('MeshSimplify.simplify: positions contains non-finite number at index ' + i);
      }
    }

    if (!isNumericArray(triangles)) {
      throw new Error('MeshSimplify.simplify: triangles must be an array or typed array');
    }
    if (triangles.length % 3 !== 0) {
      throw new Error('MeshSimplify.simplify: triangles length must be a multiple of 3');
    }
    var numTris = triangles.length / 3;
    for (var t = 0; t < triangles.length; t++) {
      var idx = triangles[t];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= numVerts) {
        throw new Error('MeshSimplify.simplify: triangle vertex index out of range at ' + t + ': ' + idx);
      }
    }

    if (uvs !== null) {
      if (!isNumericArray(uvs)) {
        throw new Error('MeshSimplify.simplify: uvs must be null, an array, or a typed array');
      }
      if (uvs.length !== numTris * 6) {
        throw new Error('MeshSimplify.simplify: uvs length must equal 6 * triangle count');
      }
      for (var u = 0; u < uvs.length; u++) {
        if (typeof uvs[u] !== 'number' || !Number.isFinite(uvs[u])) {
          throw new Error('MeshSimplify.simplify: uvs contains non-finite number at index ' + u);
        }
      }
    }

    if (!isNumericArray(groups)) {
      throw new Error('MeshSimplify.simplify: groups must be an array or typed array');
    }
    if (groups.length !== numTris) {
      throw new Error('MeshSimplify.simplify: groups length must equal triangle count');
    }
    for (var g = 0; g < numTris; g++) {
      if (typeof groups[g] !== 'number' || !Number.isInteger(groups[g])) {
        throw new Error('MeshSimplify.simplify: groups contains non-integer at index ' + g);
      }
    }

    if (!isNumericArray(parts)) {
      throw new Error('MeshSimplify.simplify: parts must be an array or typed array');
    }
    if (parts.length !== numVerts) {
      throw new Error('MeshSimplify.simplify: parts length must equal vertex count');
    }
    for (var p = 0; p < numVerts; p++) {
      if (typeof parts[p] !== 'number' || !Number.isInteger(parts[p])) {
        throw new Error('MeshSimplify.simplify: parts contains non-integer at index ' + p);
      }
    }

    var partLimits = new Map();
    if (options.partLimits !== undefined && options.partLimits !== null) {
      if (typeof options.partLimits !== 'object') {
        throw new Error('MeshSimplify.simplify: partLimits must be an object of part number to most vertices');
      }
      Object.keys(options.partLimits).forEach(function (key) {
        var most = options.partLimits[key];
        if (!Number.isInteger(Number(key)) || !Number.isInteger(most) || most < 1) {
          throw new Error('MeshSimplify.simplify: partLimits has a bad entry for part ' + key);
        }
        partLimits.set(Number(key), most);
      });
    }

    return {
      partLimits: partLimits,
      numVerts: numVerts,
      numTris: numTris,
      targetTriangles: targetTriangles,
      borderWeight: borderWeight,
      maxVertsPerPart: maxVertsPerPart,
      hasUVs: uvs !== null
    };
  }

  function addPlaneQuadric(Q, v, a, b, c, d, w) {
    var o = v * 10;
    Q[o] += w * a * a;
    Q[o + 1] += w * a * b;
    Q[o + 2] += w * a * c;
    Q[o + 3] += w * a * d;
    Q[o + 4] += w * b * b;
    Q[o + 5] += w * b * c;
    Q[o + 6] += w * b * d;
    Q[o + 7] += w * c * c;
    Q[o + 8] += w * c * d;
    Q[o + 9] += w * d * d;
  }

  function evalSumQuadric(Q, u, v, x, y, z) {
    var ou = u * 10;
    var ov = v * 10;
    var q00 = Q[ou] + Q[ov];
    var q01 = Q[ou + 1] + Q[ov + 1];
    var q02 = Q[ou + 2] + Q[ov + 2];
    var q03 = Q[ou + 3] + Q[ov + 3];
    var q11 = Q[ou + 4] + Q[ov + 4];
    var q12 = Q[ou + 5] + Q[ov + 5];
    var q13 = Q[ou + 6] + Q[ov + 6];
    var q22 = Q[ou + 7] + Q[ov + 7];
    var q23 = Q[ou + 8] + Q[ov + 8];
    var q33 = Q[ou + 9] + Q[ov + 9];
    var err =
      q00 * x * x + 2 * q01 * x * y + 2 * q02 * x * z + 2 * q03 * x +
      q11 * y * y + 2 * q12 * y * z + 2 * q13 * y +
      q22 * z * z + 2 * q23 * z +
      q33;
    return err > 0 ? err : 0;
  }

  function swapPop(arr, value) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] === value) {
        var last = arr.length - 1;
        if (i !== last) arr[i] = arr[last];
        arr.length = last;
        return;
      }
    }
  }

  function MinHeap(initialCapacity) {
    var cap = initialCapacity > 64 ? initialCapacity : 64;
    this.cost = new Float64Array(cap);
    this.u = new Int32Array(cap);
    this.v = new Int32Array(cap);
    this.verU = new Int32Array(cap);
    this.verV = new Int32Array(cap);
    this.size = 0;
  }

  MinHeap.prototype._grow = function () {
    var newCap = this.cost.length * 2;
    var nCost = new Float64Array(newCap);
    var nU = new Int32Array(newCap);
    var nV = new Int32Array(newCap);
    var nVerU = new Int32Array(newCap);
    var nVerV = new Int32Array(newCap);
    nCost.set(this.cost);
    nU.set(this.u);
    nV.set(this.v);
    nVerU.set(this.verU);
    nVerV.set(this.verV);
    this.cost = nCost;
    this.u = nU;
    this.v = nV;
    this.verU = nVerU;
    this.verV = nVerV;
  };

  MinHeap.prototype.push = function (c, u, v, vu, vv) {
    if (this.size === this.cost.length) this._grow();
    var i = this.size++;
    var cost = this.cost;
    var hu = this.u;
    var hv = this.v;
    var hvu = this.verU;
    var hvv = this.verV;

    while (i > 0) {
      var p = (i - 1) >> 1;
      var pc = cost[p];
      if (c > pc || (c === pc && (u > hu[p] || (u === hu[p] && v >= hv[p])))) {
        break;
      }
      cost[i] = pc;
      hu[i] = hu[p];
      hv[i] = hv[p];
      hvu[i] = hvu[p];
      hvv[i] = hvv[p];
      i = p;
    }
    cost[i] = c;
    hu[i] = u;
    hv[i] = v;
    hvu[i] = vu;
    hvv[i] = vv;
  };

  MinHeap.prototype.popInto = function (out) {
    var n = this.size;
    if (n === 0) return false;
    var cost = this.cost;
    var hu = this.u;
    var hv = this.v;
    var hvu = this.verU;
    var hvv = this.verV;

    out.cost = cost[0];
    out.u = hu[0];
    out.v = hv[0];
    out.verU = hvu[0];
    out.verV = hvv[0];

    n--;
    this.size = n;
    if (n === 0) return true;

    var c = cost[n];
    var u = hu[n];
    var v = hv[n];
    var vu = hvu[n];
    var vv = hvv[n];

    var i = 0;
    var half = n >> 1;
    while (i < half) {
      var l = (i << 1) + 1;
      var r = l + 1;
      var best = l;
      if (r < n) {
        var lc = cost[l];
        var rc = cost[r];
        if (rc < lc || (rc === lc && (hu[r] < hu[l] || (hu[r] === hu[l] && hv[r] < hv[l])))) {
          best = r;
        }
      }
      var bc = cost[best];
      if (c < bc || (c === bc && (u < hu[best] || (u === hu[best] && v <= hv[best])))) {
        break;
      }
      cost[i] = bc;
      hu[i] = hu[best];
      hv[i] = hv[best];
      hvu[i] = hvu[best];
      hvv[i] = hvv[best];
      i = best;
    }
    cost[i] = c;
    hu[i] = u;
    hv[i] = v;
    hvu[i] = vu;
    hvv[i] = vv;
    return true;
  };

  // One vertex for points of the same part that lie closer than the distance (a share of the largest side).
  function weldNear(mesh, share) {
    var P = mesh.positions;
    var n = P.length / 3;
    var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < P.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], P[i]);
      hi[i % 3] = Math.max(hi[i % 3], P[i]);
    }
    var limit = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * share;
    if (!(limit > 0)) return mesh;
    var cells = new Map();
    var to = new Int32Array(n);
    for (var v = 0; v < n; v++) {
      var c = [0, 1, 2].map(function (a) { return Math.floor((P[v * 3 + a] - lo[a]) / limit); });
      var found = -1;
      for (var k = 0; k < 27 && found < 0; k++) {
        var near = cells.get((c[0] + (k % 3) - 1) + ',' + (c[1] + (Math.floor(k / 3) % 3) - 1) + ',' + (c[2] + Math.floor(k / 9) - 1));
        for (var j = 0; near && j < near.length; j++) {
          var w = near[j];
          if (mesh.parts[w] === mesh.parts[v] &&
              Math.hypot(P[w * 3] - P[v * 3], P[w * 3 + 1] - P[v * 3 + 1], P[w * 3 + 2] - P[v * 3 + 2]) <= limit) { found = w; break; }
        }
      }
      if (found < 0) {
        var key = c.join(',');
        if (cells.has(key)) cells.get(key).push(v); else cells.set(key, [v]);
      }
      to[v] = found < 0 ? v : found;
    }
    // Take back joins that turn a triangle over, repeating until no neighbour is affected.
    var T = mesh.triangles;
    var numTris = T.length / 3;
    var changed = true;
    while (changed) {
      changed = false;
      for (var ft = 0; ft < numTris; ft++) {
        var i0 = T[ft * 3], i1 = T[ft * 3 + 1], i2 = T[ft * 3 + 2];
        var j0 = to[i0], j1 = to[i1], j2 = to[i2];
        if (j0 === j1 || j1 === j2 || j2 === j0) continue;
        if (j0 === i0 && j1 === i1 && j2 === i2) continue;
        var a1x = P[i1 * 3] - P[i0 * 3], a1y = P[i1 * 3 + 1] - P[i0 * 3 + 1], a1z = P[i1 * 3 + 2] - P[i0 * 3 + 2];
        var a2x = P[i2 * 3] - P[i0 * 3], a2y = P[i2 * 3 + 1] - P[i0 * 3 + 1], a2z = P[i2 * 3 + 2] - P[i0 * 3 + 2];
        var n0x = a1y * a2z - a1z * a2y, n0y = a1z * a2x - a1x * a2z, n0z = a1x * a2y - a1y * a2x;
        var b1x = P[j1 * 3] - P[j0 * 3], b1y = P[j1 * 3 + 1] - P[j0 * 3 + 1], b1z = P[j1 * 3 + 2] - P[j0 * 3 + 2];
        var b2x = P[j2 * 3] - P[j0 * 3], b2y = P[j2 * 3 + 1] - P[j0 * 3 + 1], b2z = P[j2 * 3 + 2] - P[j0 * 3 + 2];
        var n1x = b1y * b2z - b1z * b2y, n1y = b1z * b2x - b1x * b2z, n1z = b1x * b2y - b1y * b2x;
        if (n0x * n1x + n0y * n1y + n0z * n1z < 0) {
          if (to[i0] !== i0) { to[i0] = i0; changed = true; }
          if (to[i1] !== i1) { to[i1] = i1; changed = true; }
          if (to[i2] !== i2) { to[i2] = i2; changed = true; }
        }
      }
    }
    // Triangles that lost their area, and second copies with the same corners in the same order, go.
    var seen = new Set();
    var keep = [];
    for (var t = 0; t < mesh.triangles.length / 3; t++) {
      var a = to[mesh.triangles[t * 3]], b = to[mesh.triangles[t * 3 + 1]], d = to[mesh.triangles[t * 3 + 2]];
      if (a === b || b === d || d === a) continue;
      var id = a < b && a < d ? a + ',' + b + ',' + d : b < d && b < a ? b + ',' + d + ',' + a : d + ',' + a + ',' + b;
      id += ',' + mesh.groups[t];
      if (seen.has(id)) continue;
      seen.add(id);
      keep.push(t);
    }
    var out = {positions: P, parts: mesh.parts, triangles: new Int32Array(keep.length * 3), groups: new Int32Array(keep.length),
      uvs: mesh.uvs ? new Float32Array(keep.length * 6) : null};
    keep.forEach(function (from, at) {
      for (var q = 0; q < 3; q++) out.triangles[at * 3 + q] = to[mesh.triangles[from * 3 + q]];
      out.groups[at] = mesh.groups[from];
      if (mesh.uvs) for (var r = 0; r < 6; r++) out.uvs[at * 6 + r] = mesh.uvs[from * 6 + r];
    });
    return out;
  }

  // The strict pass keeps every outline, seam and corner. Models made of many loose pieces cannot get small that way;
  // then looser passes go on from its result: 1 lets outlines and seams move at a cost, 2 also lets surfaces join.
  function simplify(mesh, options) {
    var result = pass(mesh, options, 0);
    result.report.looseness = 0;
    for (var loose = 1; loose <= 2 && !result.report.reachedTarget; loose++) {
      var before = result;
      result = pass(loose === 1 ? weldNear(before, 0.0015) : before, options, loose);
      for (var i = 0; i < result.vertexMap.length; i++) result.vertexMap[i] = before.vertexMap[result.vertexMap[i]];
      result.report.before = before.report.before;
      result.report.maxError = Math.max(result.report.maxError, before.report.maxError);
      result.report.looseness = loose;
    }
    return result;
  }

  function pass(mesh, options, loose) {
    var info = validateInput(mesh, options);
    var numVerts = info.numVerts;
    var numTris = info.numTris;
    var targetTriangles = info.targetTriangles;
    var borderWeight = info.borderWeight;
    var maxVertsPerPart = info.maxVertsPerPart;
    var hasUVs = info.hasUVs;

    // Most vertices a part may keep: its own limit or the general one, whichever is lower.
    function limitOf(part) {
      var general = maxVertsPerPart > 0 ? maxVertsPerPart : Infinity;
      var own = info.partLimits.get(part);
      return own !== undefined && own < general ? own : general;
    }

    var inPositions = mesh.positions;
    var inTriangles = mesh.triangles;
    var inUVs = hasUVs ? mesh.uvs : null;
    var inGroups = mesh.groups;
    var inParts = mesh.parts;

    if (numTris === 0 || numVerts === 0) {
      return {
        positions: new Float64Array(0),
        triangles: new Int32Array(0),
        uvs: hasUVs ? new Float32Array(0) : null,
        groups: new Int32Array(0),
        parts: new Int32Array(0),
        vertexMap: new Int32Array(0),
        report: {
          before: numTris,
          after: 0,
          target: targetTriangles,
          reachedTarget: true,
          maxError: 0,
          partVertexCounts: {}
        }
      };
    }

    // Copy mutable working arrays (never mutate input).
    var triV = new Int32Array(numTris * 3);
    for (var i = 0; i < numTris * 3; i++) triV[i] = inTriangles[i];

    var triGroup = new Int32Array(numTris);
    for (var g = 0; g < numTris; g++) triGroup[g] = inGroups[g];

    var vertPart = new Int32Array(numVerts);
    for (var p = 0; p < numVerts; p++) vertPart[p] = inParts[p];

    var triUV = hasUVs ? new Float32Array(numTris * 6) : null;
    if (hasUVs) {
      for (var u = 0; u < numTris * 6; u++) triUV[u] = inUVs[u];
    }

    // Bounding box normalization.
    var minX = Infinity, maxX = -Infinity;
    var minY = Infinity, maxY = -Infinity;
    var minZ = Infinity, maxZ = -Infinity;
    for (var v = 0; v < numVerts; v++) {
      var x = inPositions[v * 3];
      var y = inPositions[v * 3 + 1];
      var z = inPositions[v * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    var cx = 0.5 * (minX + maxX);
    var cy = 0.5 * (minY + maxY);
    var cz = 0.5 * (minZ + maxZ);
    var extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
    var invScale = extent > 0 ? 1 / extent : 1;

    var nx = new Float64Array(numVerts);
    var ny = new Float64Array(numVerts);
    var nz = new Float64Array(numVerts);
    for (var nv = 0; nv < numVerts; nv++) {
      nx[nv] = (inPositions[nv * 3] - cx) * invScale;
      ny[nv] = (inPositions[nv * 3 + 1] - cy) * invScale;
      nz[nv] = (inPositions[nv * 3 + 2] - cz) * invScale;
    }

    // Build vertex->triangle lists and compute initial face normals & quadrics.
    var vertTris = new Array(numVerts);
    for (var vi = 0; vi < numVerts; vi++) vertTris[vi] = [];

    var triAlive = new Uint8Array(numTris);
    var triNormals = new Float64Array(numTris * 3);
    var Q = new Float64Array(numVerts * 10);
    var aliveTris = 0;

    for (var t = 0; t < numTris; t++) {
      var a = triV[t * 3];
      var b = triV[t * 3 + 1];
      var c = triV[t * 3 + 2];
      if (a === b || b === c || c === a) continue;

      var ax = nx[a], ay = ny[a], az = nz[a];
      var e1x = nx[b] - ax, e1y = ny[b] - ay, e1z = nz[b] - az;
      var e2x = nx[c] - ax, e2y = ny[c] - ay, e2z = nz[c] - az;
      var crx = e1y * e2z - e1z * e2y;
      var cry = e1z * e2x - e1x * e2z;
      var crz = e1x * e2y - e1y * e2x;
      var len2 = crx * crx + cry * cry + crz * crz;
      if (len2 <= AREA_LEN2_MIN) continue;

      var len = Math.sqrt(len2);
      var invLen = 1 / len;
      var fnx = crx * invLen;
      var fny = cry * invLen;
      var fnz = crz * invLen;
      var area = 0.5 * len;
      var d = -(fnx * ax + fny * ay + fnz * az);

      triAlive[t] = 1;
      aliveTris++;
      triNormals[t * 3] = fnx;
      triNormals[t * 3 + 1] = fny;
      triNormals[t * 3 + 2] = fnz;

      vertTris[a].push(t);
      vertTris[b].push(t);
      vertTris[c].push(t);

      addPlaneQuadric(Q, a, fnx, fny, fnz, d, area);
      addPlaneQuadric(Q, b, fnx, fny, fnz, d, area);
      addPlaneQuadric(Q, c, fnx, fny, fnz, d, area);
    }

    var beforeTris = numTris;

    // Alive vertices and per-part vertex counts.
    var vertAlive = new Uint8Array(numVerts);
    var partCountMap = new Map();
    for (var av = 0; av < numVerts; av++) {
      if (vertTris[av].length > 0) {
        vertAlive[av] = 1;
        var pt = vertPart[av];
        partCountMap.set(pt, (partCountMap.get(pt) || 0) + 1);
      }
    }

    var overLimitParts = 0;
    partCountMap.forEach(function (cnt, part) {
      if (cnt > limitOf(part)) overLimitParts++;
    });

    function buildOutput(maxError) {
      var oldToNew = new Int32Array(numVerts);
      oldToNew.fill(-1);
      var outVertCount = 0;
      for (var ov = 0; ov < numVerts; ov++) {
        if (vertAlive[ov]) {
          oldToNew[ov] = outVertCount++;
        }
      }

      var outPositions = new Float64Array(outVertCount * 3);
      var outParts = new Int32Array(outVertCount);
      var outVertexMap = new Int32Array(outVertCount);
      var finalPartCounts = new Map();

      for (var ov2 = 0; ov2 < numVerts; ov2++) {
        var nv2 = oldToNew[ov2];
        if (nv2 === -1) continue;
        outPositions[nv2 * 3] = inPositions[ov2 * 3];
        outPositions[nv2 * 3 + 1] = inPositions[ov2 * 3 + 1];
        outPositions[nv2 * 3 + 2] = inPositions[ov2 * 3 + 2];
        var pv = vertPart[ov2];
        outParts[nv2] = pv;
        outVertexMap[nv2] = ov2;
        finalPartCounts.set(pv, (finalPartCounts.get(pv) || 0) + 1);
      }

      var outTriangles = new Int32Array(aliveTris * 3);
      var outGroups = new Int32Array(aliveTris);
      var outUVs = hasUVs ? new Float32Array(aliveTris * 6) : null;
      var wt = 0;
      for (var ot = 0; ot < numTris; ot++) {
        if (!triAlive[ot]) continue;
        outTriangles[wt * 3] = oldToNew[triV[ot * 3]];
        outTriangles[wt * 3 + 1] = oldToNew[triV[ot * 3 + 1]];
        outTriangles[wt * 3 + 2] = oldToNew[triV[ot * 3 + 2]];
        outGroups[wt] = triGroup[ot];
        if (hasUVs) {
          outUVs[wt * 6] = triUV[ot * 6];
          outUVs[wt * 6 + 1] = triUV[ot * 6 + 1];
          outUVs[wt * 6 + 2] = triUV[ot * 6 + 2];
          outUVs[wt * 6 + 3] = triUV[ot * 6 + 3];
          outUVs[wt * 6 + 4] = triUV[ot * 6 + 4];
          outUVs[wt * 6 + 5] = triUV[ot * 6 + 5];
        }
        wt++;
      }

      var sortedParts = Array.from(finalPartCounts.keys()).sort(function (x1, x2) { return x1 - x2; });
      var partVertexCounts = {};
      var allPartsWithinLimit = true;
      for (var sp = 0; sp < sortedParts.length; sp++) {
        var pk = sortedParts[sp];
        var cnt = finalPartCounts.get(pk);
        partVertexCounts[pk] = cnt;
        if (cnt > limitOf(pk)) {
          allPartsWithinLimit = false;
        }
      }

      return {
        positions: outPositions,
        triangles: outTriangles,
        uvs: outUVs,
        groups: outGroups,
        parts: outParts,
        vertexMap: outVertexMap,
        report: {
          before: beforeTris,
          after: aliveTris,
          target: targetTriangles,
          reachedTarget: aliveTris <= targetTriangles && allPartsWithinLimit,
          maxError: maxError,
          partVertexCounts: partVertexCounts
        }
      };
    }

    // Fast path: already at or below target and part limits.
    if (aliveTris <= targetTriangles && overLimitParts === 0) {
      return buildOutput(0);
    }

    // Feature edge classification, border constraint planes, non-manifold & corner locking.
    var vertLocked = new Uint8Array(numVerts);
    var vertBorderMask = new Uint8Array(numVerts);
    var vertHasCrossPart = new Uint8Array(numVerts);
    var vertBorderCount = new Int32Array(numVerts);
    var vertBorderN0 = new Int32Array(numVerts);
    var vertBorderN1 = new Int32Array(numVerts);
    var vertBorderM0 = new Uint8Array(numVerts);
    var vertBorderGMin = new Int32Array(numVerts);
    var vertBorderGMax = new Int32Array(numVerts);
    var vertBorderMismatch = new Uint8Array(numVerts);

    function recordBorderEdge(v, other, mask, gMin, gMax) {
      var cnt = vertBorderCount[v];
      vertBorderCount[v] = cnt + 1;
      if (cnt === 0) {
        vertBorderN0[v] = other;
        vertBorderM0[v] = mask;
        vertBorderGMin[v] = gMin;
        vertBorderGMax[v] = gMax;
      } else if (cnt === 1) {
        vertBorderN1[v] = other;
        if (vertBorderM0[v] !== mask || ((mask & BORDER_GROUP) && (vertBorderGMin[v] !== gMin || vertBorderGMax[v] !== gMax))) {
          vertBorderMismatch[v] = 1;
        }
      }
    }

    function addBorderPlane(va, vb, triIdx, edgeLen2) {
      if (borderWeight <= 0) return;
      var ex = nx[vb] - nx[va];
      var ey = ny[vb] - ny[va];
      var ez = nz[vb] - nz[va];
      var fnx = triNormals[triIdx * 3];
      var fny = triNormals[triIdx * 3 + 1];
      var fnz = triNormals[triIdx * 3 + 2];
      var mx = ey * fnz - ez * fny;
      var my = ez * fnx - ex * fnz;
      var mz = ex * fny - ey * fnx;
      var mLen2 = mx * mx + my * my + mz * mz;
      if (mLen2 <= AREA_LEN2_MIN) return;
      var invM = 1 / Math.sqrt(mLen2);
      mx *= invM;
      my *= invM;
      mz *= invM;
      var d = -(mx * nx[va] + my * ny[va] + mz * nz[va]);
      var w = borderWeight * edgeLen2;
      addPlaneQuadric(Q, va, mx, my, mz, d, w);
      addPlaneQuadric(Q, vb, mx, my, mz, d, w);
    }

    // Reusable scratch buffers for edge grouping around each vertex a (only edges with b > a).
    var edgePairsB = [];
    var edgePairsT = [];

    for (var ea = 0; ea < numVerts; ea++) {
      var listA = vertTris[ea];
      var lenA = listA.length;
      if (lenA === 0) continue;

      edgePairsB.length = 0;
      edgePairsT.length = 0;
      for (var li = 0; li < lenA; li++) {
        var lt = listA[li];
        var v0 = triV[lt * 3];
        var v1 = triV[lt * 3 + 1];
        var v2 = triV[lt * 3 + 2];
        if (v0 > ea) { edgePairsB.push(v0); edgePairsT.push(lt); }
        if (v1 > ea) { edgePairsB.push(v1); edgePairsT.push(lt); }
        if (v2 > ea) { edgePairsB.push(v2); edgePairsT.push(lt); }
      }

      var m = edgePairsB.length;
      // Insertion sort by b (tiny array, deterministic, zero allocation).
      for (var si = 1; si < m; si++) {
        var kb = edgePairsB[si];
        var kt = edgePairsT[si];
        var sj = si - 1;
        while (sj >= 0 && edgePairsB[sj] > kb) {
          edgePairsB[sj + 1] = edgePairsB[sj];
          edgePairsT[sj + 1] = edgePairsT[sj];
          sj--;
        }
        edgePairsB[sj + 1] = kb;
        edgePairsT[sj + 1] = kt;
      }

      var idx = 0;
      while (idx < m) {
        var eb = edgePairsB[idx];
        var end = idx + 1;
        while (end < m && edgePairsB[end] === eb) end++;
        var count = end - idx;

        if (count >= 3) {
          vertLocked[ea] = 1;
          vertLocked[eb] = 1;
        } else if (vertPart[ea] !== vertPart[eb]) {
          vertHasCrossPart[ea] = 1;
          vertHasCrossPart[eb] = 1;
        } else {
          var t0 = edgePairsT[idx];
          var isOpen = count === 1;
          var isGroup = false;
          var gMin = 0;
          var gMax = 0;
          if (count === 2) {
            var t1 = edgePairsT[idx + 1];
            var g0 = triGroup[t0];
            var g1 = triGroup[t1];
            if (g0 !== g1) {
              isGroup = true;
              gMin = g0 < g1 ? g0 : g1;
              gMax = g0 < g1 ? g1 : g0;
            }
          }

          var pa = vertPart[ea];
          var isPart = false;
          for (var ti = idx; ti < end; ti++) {
            var tt = edgePairsT[ti];
            var tv0 = triV[tt * 3];
            var tv1 = triV[tt * 3 + 1];
            var tv2 = triV[tt * 3 + 2];
            var other = tv0 !== ea && tv0 !== eb ? tv0 : (tv1 !== ea && tv1 !== eb ? tv1 : tv2);
            if (vertPart[other] !== pa) {
              isPart = true;
              break;
            }
          }

          var mask = (isOpen ? BORDER_OPEN : 0) | (isGroup ? BORDER_GROUP : 0) | (isPart ? BORDER_PART : 0);
          if (mask !== 0) {
            var dx = nx[eb] - nx[ea];
            var dy = ny[eb] - ny[ea];
            var dz = nz[eb] - nz[ea];
            var edgeLen2 = dx * dx + dy * dy + dz * dz;
            if (edgeLen2 > AREA_LEN2_MIN) {
              for (var ti2 = idx; ti2 < end; ti2++) {
                addBorderPlane(ea, eb, edgePairsT[ti2], edgeLen2);
              }
            }
            recordBorderEdge(ea, eb, mask, gMin, gMax);
            recordBorderEdge(eb, ea, mask, gMin, gMax);
          }
        }
        idx = end;
      }
    }

    // Finalize vertex border masks and lock corners. In the loose passes only the cost of the border planes counts.
    if (loose) vertLocked.fill(0);
    for (var cv = 0; cv < numVerts; cv++) {
      if (loose || !vertAlive[cv] || vertLocked[cv]) continue;
      var bc = vertBorderCount[cv];
      if (bc === 0) {
        if (vertHasCrossPart[cv]) {
          vertLocked[cv] = 1;
        }
      } else if (bc === 2 && !vertBorderMismatch[cv]) {
        var n0 = vertBorderN0[cv];
        var n1 = vertBorderN1[cv];
        var d0x = nx[n0] - nx[cv], d0y = ny[n0] - ny[cv], d0z = nz[n0] - nz[cv];
        var d1x = nx[n1] - nx[cv], d1y = ny[n1] - ny[cv], d1z = nz[n1] - nz[cv];
        var l0 = Math.sqrt(d0x * d0x + d0y * d0y + d0z * d0z);
        var l1 = Math.sqrt(d1x * d1x + d1y * d1y + d1z * d1z);
        if (l0 > 0 && l1 > 0) {
          var dot = (d0x * d1x + d0y * d1y + d0z * d1z) / (l0 * l1);
          if (dot > CORNER_DOT_THRESHOLD) {
            vertLocked[cv] = 1;
          } else {
            vertBorderMask[cv] = vertBorderM0[cv];
          }
        } else {
          vertLocked[cv] = 1;
        }
      } else {
        vertLocked[cv] = 1;
      }
    }

    // Heap & versioning.
    var vertVersion = new Int32Array(numVerts);
    var vertHadReject = new Uint8Array(numVerts);
    var vertStamp = new Int32Array(numVerts);
    var currentStamp = 0;

    var heap = new MinHeap(numVerts * 6);
    var scratchNeighbors = [];

    function collectUniqueNeighbors(v, out) {
      out.length = 0;
      currentStamp++;
      var st = currentStamp;
      var tris = vertTris[v];
      for (var i = 0; i < tris.length; i++) {
        var t = tris[i];
        var a = triV[t * 3];
        var b = triV[t * 3 + 1];
        var c = triV[t * 3 + 2];
        if (a !== v && vertStamp[a] !== st) { vertStamp[a] = st; out.push(a); }
        if (b !== v && vertStamp[b] !== st) { vertStamp[b] = st; out.push(b); }
        if (c !== v && vertStamp[c] !== st) { vertStamp[c] = st; out.push(c); }
      }
      // Deterministic sort (small array, insertion sort).
      for (var s = 1; s < out.length; s++) {
        var key = out[s];
        var j = s - 1;
        while (j >= 0 && out[j] > key) {
          out[j + 1] = out[j];
          j--;
        }
        out[j + 1] = key;
      }
    }

    function pushOutgoing(u) {
      if (!vertAlive[u] || vertLocked[u]) return;
      collectUniqueNeighbors(u, scratchNeighbors);
      var pu = vertPart[u];
      var verU = vertVersion[u];
      for (var i = 0; i < scratchNeighbors.length; i++) {
        var v = scratchNeighbors[i];
        if (!vertAlive[v] || vertPart[v] !== pu) continue;
        var cost = evalSumQuadric(Q, u, v, nx[v], ny[v], nz[v]);
        heap.push(cost, u, v, verU, vertVersion[v]);
      }
    }

    // Seed heap with all candidate half-edges.
    for (var sv = 0; sv < numVerts; sv++) {
      pushOutgoing(sv);
    }

    function decrementPartCount(partId) {
      var prev = partCountMap.get(partId);
      var next = prev - 1;
      partCountMap.set(partId, next);
      if (prev === limitOf(partId) + 1) {
        overLimitParts--;
      }
    }

    // Reusable scratch buffers for collapse validation and execution.
    var sharedTris = [];
    var sharedWings = [];
    var remTris = [];
    var remCornerIdx = [];
    var remNx = [];
    var remNy = [];
    var remNz = [];
    var remUVu = [];
    var remUVv = [];
    var postNeighbors = [];
    var popItem = { cost: 0, u: 0, v: 0, verU: 0, verV: 0 };

    // The picture position a point has on the plane of a triangle, at most half a triangle outside its picture area.
    function uvAt(t, x, y, z) {
      var a = triV[t * 3], b = triV[t * 3 + 1], c = triV[t * 3 + 2];
      var e1 = [nx[b] - nx[a], ny[b] - ny[a], nz[b] - nz[a]];
      var e2 = [nx[c] - nx[a], ny[c] - ny[a], nz[c] - nz[a]];
      var q = [x - nx[a], y - ny[a], z - nz[a]];
      var d11 = e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2];
      var d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2];
      var d22 = e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2];
      var q1 = q[0] * e1[0] + q[1] * e1[1] + q[2] * e1[2];
      var q2 = q[0] * e2[0] + q[1] * e2[1] + q[2] * e2[2];
      var det = d11 * d22 - d12 * d12;
      var s = det > 0 ? (d22 * q1 - d12 * q2) / det : 0;
      var r = det > 0 ? (d11 * q2 - d12 * q1) / det : 0;
      return [0, 1].map(function (k) {
        var ua = triUV[t * 6 + k], ub = triUV[t * 6 + 2 + k], uc = triUV[t * 6 + 4 + k];
        var low = Math.min(ua, ub, uc), high = Math.max(ua, ub, uc), room = (high - low) / 2;
        return Math.max(low - room, Math.min(high + room, ua + s * (ub - ua) + r * (uc - ua)));
      });
    }

    // The picture position triangle t gets at vertex v: one that v already has there if it fits, so that
    // estimates do not add up over many steps, else the estimate.
    function uvAtVertex(t, v) {
      var guess = uvAt(t, nx[v], ny[v], nz[v]);
      var size = Math.max(
        Math.abs(triUV[t * 6] - triUV[t * 6 + 2]) + Math.abs(triUV[t * 6 + 1] - triUV[t * 6 + 3]),
        Math.abs(triUV[t * 6 + 2] - triUV[t * 6 + 4]) + Math.abs(triUV[t * 6 + 3] - triUV[t * 6 + 5]),
        Math.abs(triUV[t * 6 + 4] - triUV[t * 6]) + Math.abs(triUV[t * 6 + 5] - triUV[t * 6 + 1]));
      var best = guess, bestD = size * 2;
      var list = vertTris[v];
      for (var i = 0; i < list.length; i++) {
        var o = list[i];
        if (triGroup[o] !== triGroup[t]) continue;
        var c = triV[o * 3] === v ? 0 : (triV[o * 3 + 1] === v ? 1 : 2);
        var d = Math.abs(triUV[o * 6 + c * 2] - guess[0]) + Math.abs(triUV[o * 6 + c * 2 + 1] - guess[1]);
        if (d < bestD) { bestD = d; best = [triUV[o * 6 + c * 2], triUV[o * 6 + c * 2 + 1]]; }
      }
      return best;
    }

    function tryCollapse(u, v) {
      if (vertLocked[u]) return false;
      var pu = vertPart[u];
      if (vertPart[v] !== pu) return false;

      var trisU = vertTris[u];
      var lenU = trisU.length;
      if (lenU === 0) return false;

      sharedTris.length = 0;
      sharedWings.length = 0;
      remTris.length = 0;
      remCornerIdx.length = 0;

      for (var i = 0; i < lenU; i++) {
        var t = trisU[i];
        var v0 = triV[t * 3];
        var v1 = triV[t * 3 + 1];
        var v2 = triV[t * 3 + 2];
        var hasV = (v0 === v || v1 === v || v2 === v);
        if (hasV) {
          sharedTris.push(t);
          var wing = (v0 !== u && v0 !== v) ? v0 : ((v1 !== u && v1 !== v) ? v1 : v2);
          sharedWings.push(wing);
        } else {
          remTris.push(t);
          remCornerIdx.push(v0 === u ? 0 : (v1 === u ? 1 : 2));
        }
      }

      var numShared = sharedTris.length;
      if (numShared < 1 || (numShared > 2 && loose < 2)) return false;
      if (numShared === 2 && sharedWings[0] === sharedWings[1] && loose < 2) return false;

      // Border constraint: if u is on a border, edge (u, v) must be on the exact same border.
      var uMask = vertBorderMask[u];
      if (uMask !== 0) {
        var isOpen = numShared === 1;
        var isGroup = false;
        var gMin = 0;
        var gMax = 0;
        if (numShared === 2) {
          var g0 = triGroup[sharedTris[0]];
          var g1 = triGroup[sharedTris[1]];
          if (g0 !== g1) {
            isGroup = true;
            gMin = g0 < g1 ? g0 : g1;
            gMax = g0 < g1 ? g1 : g0;
          }
        }
        var isPart = false;
        for (var si = 0; si < numShared; si++) {
          if (vertPart[sharedWings[si]] !== pu) {
            isPart = true;
            break;
          }
        }
        var eMask = (isOpen ? BORDER_OPEN : 0) | (isGroup ? BORDER_GROUP : 0) | (isPart ? BORDER_PART : 0);
        if (eMask !== uMask) return false;
        if (isGroup && (gMin !== vertBorderGMin[u] || gMax !== vertBorderGMax[u])) return false;
      }

      // Link condition: |N(u) ∩ N(v)| must equal numShared.
      currentStamp += 2;
      var stU = currentStamp - 1;
      var stCommon = currentStamp;
      for (var iu = 0; iu < lenU; iu++) {
        var tu = trisU[iu];
        var a = triV[tu * 3];
        var b = triV[tu * 3 + 1];
        var c = triV[tu * 3 + 2];
        if (a !== u && a !== v) vertStamp[a] = stU;
        if (b !== u && b !== v) vertStamp[b] = stU;
        if (c !== u && c !== v) vertStamp[c] = stU;
      }

      var trisV = vertTris[v];
      var lenV = trisV.length;
      var commonCount = 0;
      for (var iv = 0; iv < lenV; iv++) {
        var tv = trisV[iv];
        var va = triV[tv * 3];
        var vb = triV[tv * 3 + 1];
        var vc = triV[tv * 3 + 2];
        if (va !== u && va !== v && vertStamp[va] === stU) { vertStamp[va] = stCommon; commonCount++; }
        if (vb !== u && vb !== v && vertStamp[vb] === stU) { vertStamp[vb] = stCommon; commonCount++; }
        if (vc !== u && vc !== v && vertStamp[vc] === stU) { vertStamp[vc] = stCommon; commonCount++; }
      }
      if (commonCount !== numShared && loose < 2) return false;

      // Duplicate triangle check: only possible if a remaining tri (u, a, b) has both a & b in common.
      var numRem = remTris.length;
      for (var dr = 0; dr < numRem; dr++) {
        var rt = remTris[dr];
        var rc = remCornerIdx[dr];
        var ra = triV[rt * 3 + (rc === 0 ? 1 : 0)];
        var rb = triV[rt * 3 + (rc === 2 ? 1 : 2)];
        if (vertStamp[ra] === stCommon && vertStamp[rb] === stCommon) {
          // Check if {v, ra, rb} already exists in vertTris[v].
          for (var dv = 0; dv < lenV; dv++) {
            var dt = trisV[dv];
            var d0 = triV[dt * 3];
            var d1 = triV[dt * 3 + 1];
            var d2 = triV[dt * 3 + 2];
            if ((d0 === ra || d1 === ra || d2 === ra) && (d0 === rb || d1 === rb || d2 === rb)) {
              return false;
            }
          }
        }
      }

      // Normal flip & zero-area check for all remaining triangles of u.
      remNx.length = numRem;
      remNy.length = numRem;
      remNz.length = numRem;
      var vx = nx[v], vy = ny[v], vz = nz[v];
      for (var nr = 0; nr < numRem; nr++) {
        var nt = remTris[nr];
        var nc = remCornerIdx[nr];
        var n0 = nc === 0 ? v : triV[nt * 3];
        var n1 = nc === 1 ? v : triV[nt * 3 + 1];
        var n2 = nc === 2 ? v : triV[nt * 3 + 2];
        var p0x = n0 === v ? vx : nx[n0];
        var p0y = n0 === v ? vy : ny[n0];
        var p0z = n0 === v ? vz : nz[n0];
        var e1x = (n1 === v ? vx : nx[n1]) - p0x;
        var e1y = (n1 === v ? vy : ny[n1]) - p0y;
        var e1z = (n1 === v ? vz : nz[n1]) - p0z;
        var e2x = (n2 === v ? vx : nx[n2]) - p0x;
        var e2y = (n2 === v ? vy : ny[n2]) - p0y;
        var e2z = (n2 === v ? vz : nz[n2]) - p0z;
        var crx = e1y * e2z - e1z * e2y;
        var cry = e1z * e2x - e1x * e2z;
        var crz = e1x * e2y - e1y * e2x;
        var len2 = crx * crx + cry * cry + crz * crz;
        if (len2 <= AREA_LEN2_MIN) return false;
        var invLen = 1 / Math.sqrt(len2);
        var nnx = crx * invLen;
        var nny = cry * invLen;
        var nnz = crz * invLen;
        var dot = nnx * triNormals[nt * 3] + nny * triNormals[nt * 3 + 1] + nnz * triNormals[nt * 3 + 2];
        if (dot < NORMAL_DOT_MIN) return false;
        remNx[nr] = nnx;
        remNy[nr] = nny;
        remNz[nr] = nnz;
      }

      // UV wedge preservation check.
      if (hasUVs) {
        var st0 = sharedTris[0];
        var cU0 = triV[st0 * 3] === u ? 0 : (triV[st0 * 3 + 1] === u ? 1 : 2);
        var cV0 = triV[st0 * 3] === v ? 0 : (triV[st0 * 3 + 1] === v ? 1 : 2);
        var uu0 = triUV[st0 * 6 + cU0 * 2];
        var uv0 = triUV[st0 * 6 + cU0 * 2 + 1];
        var vu0 = triUV[st0 * 6 + cV0 * 2];
        var vv0 = triUV[st0 * 6 + cV0 * 2 + 1];

        var hasSecond = numShared === 2;
        var uu1 = 0, uv1 = 0, vu1 = 0, vv1 = 0;
        if (hasSecond) {
          var st1 = sharedTris[1];
          var cU1 = triV[st1 * 3] === u ? 0 : (triV[st1 * 3 + 1] === u ? 1 : 2);
          var cV1 = triV[st1 * 3] === v ? 0 : (triV[st1 * 3 + 1] === v ? 1 : 2);
          uu1 = triUV[st1 * 6 + cU1 * 2];
          uv1 = triUV[st1 * 6 + cU1 * 2 + 1];
          vu1 = triUV[st1 * 6 + cV1 * 2];
          vv1 = triUV[st1 * 6 + cV1 * 2 + 1];

          if (Math.abs(uu0 - uu1) <= UV_EPS && Math.abs(uv0 - uv1) <= UV_EPS) {
            if (!loose && (Math.abs(vu0 - vu1) > UV_EPS || Math.abs(vv0 - vv1) > UV_EPS)) {
              return false;
            }
          }
        }

        remUVu.length = numRem;
        remUVv.length = numRem;
        for (var ur = 0; ur < numRem; ur++) {
          var ut = remTris[ur];
          var uc = remCornerIdx[ur];
          var tu = triUV[ut * 6 + uc * 2];
          var tvCoord = triUV[ut * 6 + uc * 2 + 1];
          // Only copy a shared triangle's UV when the material group matches, so UVs stay in their group.
          if (triGroup[ut] === triGroup[st0] && Math.abs(tu - uu0) <= UV_EPS && Math.abs(tvCoord - uv0) <= UV_EPS) {
            remUVu[ur] = vu0;
            remUVv[ur] = vv0;
          } else if (hasSecond && triGroup[ut] === triGroup[st1] && Math.abs(tu - uu1) <= UV_EPS && Math.abs(tvCoord - uv1) <= UV_EPS) {
            remUVu[ur] = vu1;
            remUVv[ur] = vv1;
          } else if (loose) {
            var moved = uvAtVertex(ut, v);
            remUVu[ur] = moved[0];
            remUVv[ur] = moved[1];
          } else {
            return false;
          }
        }
      }

      // Execute collapse u -> v.
      for (var ds = 0; ds < numShared; ds++) {
        var st = sharedTris[ds];
        var sw = sharedWings[ds];
        triAlive[st] = 0;
        aliveTris--;
        swapPop(vertTris[v], st);
        swapPop(vertTris[sw], st);
        if (vertTris[sw].length === 0 && vertAlive[sw]) {
          vertAlive[sw] = 0;
          decrementPartCount(vertPart[sw]);
        }
      }

      for (var er = 0; er < numRem; er++) {
        var et = remTris[er];
        var ec = remCornerIdx[er];
        triV[et * 3 + ec] = v;
        triNormals[et * 3] = remNx[er];
        triNormals[et * 3 + 1] = remNy[er];
        triNormals[et * 3 + 2] = remNz[er];
        if (hasUVs) {
          triUV[et * 6 + ec * 2] = remUVu[er];
          triUV[et * 6 + ec * 2 + 1] = remUVv[er];
        }
        vertTris[v].push(et);
      }

      vertTris[u].length = 0;
      vertAlive[u] = 0;
      decrementPartCount(pu);

      // Accumulate quadric Q[v] += Q[u].
      var ou = u * 10;
      var ov = v * 10;
      for (var qk = 0; qk < 10; qk++) {
        Q[ov + qk] += Q[ou + qk];
      }

      vertVersion[v]++;
      vertHadReject[v] = 0;
      if (vertTris[v].length === 0) {
        vertAlive[v] = 0;
        decrementPartCount(pu);
      } else {
        // Re-evaluate half-edges incident to v, and any neighbor that previously had a rejected pop.
        collectUniqueNeighbors(v, postNeighbors);
        var pv = vertPart[v];
        var verV = vertVersion[v];
        var vUnlocked = !vertLocked[v];
        for (var pn = 0; pn < postNeighbors.length; pn++) {
          var w = postNeighbors[pn];
          if (!vertAlive[w]) continue;
          if (vertPart[w] === pv) {
            if (vUnlocked) {
              var cVW = evalSumQuadric(Q, v, w, nx[w], ny[w], nz[w]);
              heap.push(cVW, v, w, verV, vertVersion[w]);
            }
            if (!vertLocked[w]) {
              var cWV = evalSumQuadric(Q, w, v, vx, vy, vz);
              heap.push(cWV, w, v, vertVersion[w], verV);
            }
          }
        }

        for (var rn = 0; rn < postNeighbors.length; rn++) {
          var rw = postNeighbors[rn];
          if (vertAlive[rw] && vertHadReject[rw] && !vertLocked[rw]) {
            vertHadReject[rw] = 0;
            pushOutgoing(rw);
          }
        }
      }

      // A wing of a removed triangle may no longer touch v, so retry its rejected edges too.
      for (var swi = 0; swi < numShared; swi++) {
        var rsw = sharedWings[swi];
        if (vertAlive[rsw] && vertHadReject[rsw] && !vertLocked[rsw]) {
          vertHadReject[rsw] = 0;
          pushOutgoing(rsw);
        }
      }

      return true;
    }

    var maxError = 0;

    // One step from the heap. With onlyOverLimit, edges of parts within their limit are put aside.
    function step(onlyOverLimit, aside) {
      var u = popItem.u;
      var v = popItem.v;
      if (!vertAlive[u] || !vertAlive[v]) return;
      if (vertVersion[u] !== popItem.verU || vertVersion[v] !== popItem.verV) return;
      if (onlyOverLimit && partCountMap.get(vertPart[u]) <= limitOf(vertPart[u])) {
        aside.push([popItem.cost, u, v, popItem.verU, popItem.verV]);
        return;
      }
      if (tryCollapse(u, v)) {
        if (popItem.cost > maxError) maxError = popItem.cost;
      } else {
        vertHadReject[u] = 1;
      }
    }

    // Parts over their limit come first, so that the triangles they lose are available to the other parts.
    var aside = [];
    while (overLimitParts > 0 && heap.popInto(popItem)) step(true, aside);
    for (var ai = 0; ai < aside.length; ai++) heap.push(aside[ai][0], aside[ai][1], aside[ai][2], aside[ai][3], aside[ai][4]);
    while (aliveTris > targetTriangles && heap.popInto(popItem)) step(false, aside);

    return buildOutput(maxError);
  }

  return {
    simplify: simplify
  };
}));
