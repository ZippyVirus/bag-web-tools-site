/* New CE web tooling ported from israelocker's BAG2JP move viewer (pose.py). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2Pose = api;
})(globalThis, function () {
  'use strict';

  const FIXED_ONE = 4096;
  const ANGLE_UNITS = 4096;
  const UNMAPPED_SLOT = 0xff;
  const DEFAULT_PLAYER_SCALE = 128;
  const HEAT_SLOT_MAP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, UNMAPPED_SLOT, 12, 13, 14, 15, 16, 17, 18];
  const LIGHT = [0.3, 0.6, 0.75].map(x => x / Math.sqrt(0.3 ** 2 + 0.6 ** 2 + 0.75 ** 2));
  const AMBIENT = 0.7;

  function rotation(angles) {
    const [x, y, z] = angles.map(a => a * 2 * Math.PI / ANGLE_UNITS);
    const cx = Math.cos(x), sx = Math.sin(x);
    const cy = Math.cos(y), sy = Math.sin(y);
    const cz = Math.cos(z), sz = Math.sin(z);
    // Rz(z) * Ry(y) * Rx(x), stored row-major.
    return new Float64Array([
      cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
      sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
      -sy, cy * sx, cy * cx,
    ]);
  }

  function keyframePosition(frame, frames, step) {
    if (step <= 1) return Math.min(frame, frames - 1);
    if (frame >= frames - 1) return Math.floor((frames - 2) / step) + 1;
    return frame / step;
  }

  function lerpAngles(first, second, weight) {
    const half = ANGLE_UNITS / 2;
    return first.map((a, i) => {
      const shifted = second[i] - a + half;
      const delta = shifted - ANGLE_UNITS * Math.floor(shifted / ANGLE_UNITS) - half;
      return a + delta * weight;
    });
  }

  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  function blendRotations(first, second, weight) {
    if (weight === 0) return first;
    if (weight === 1) return second;
    const mixed = first.map((value, i) => value * (1 - weight) + second[i] * weight);
    const y = mixed.subarray(3, 6);
    const x = cross(y, mixed.subarray(6, 9));
    const z = cross(x, y);
    const result = new Float64Array(9);
    for (const [i, row] of [x, y, z].entries()) {
      const length = Math.sqrt(row[0] ** 2 + row[1] ** 2 + row[2] ** 2);
      if (!Number.isFinite(length) || length <= Number.EPSILON * 16) {
        throw Error('Degenerate native rotation blend requires separate context');
      }
      for (let j = 0; j < 3; j++) result[i * 3 + j] = row[j] / length;
    }
    return result;
  }

  function sampleMotion(decoded, frame) {
    const k = keyframePosition(frame, decoded.frames, decoded.step);
    const k0 = Math.floor(k);
    const k1 = Math.min(k0 + 1, decoded.translation[0].length - 1);
    const weight = k - k0;
    const slotAngles = new Map();
    const slotRotations = new Map();
    function key(axis, index) {
      const value = axis.at(index);
      if (value === undefined) throw Error('Motion key outside track');
      return value;
    }
    for (let i = 0; i < Math.min(decoded.bones.length, decoded.rotations.length); i++) {
      const bone = decoded.bones[i];
      const axes = decoded.rotations[i];
      const first = axes.map(axis => key(axis, k0));
      const second = axes.map(axis => key(axis, k1));
      slotAngles.set(bone, lerpAngles(first, second, weight));
      slotRotations.set(bone, blendRotations(rotation(first), rotation(second), weight));
    }
    const rootTranslation = decoded.translation.map(axis =>
      key(axis, k0) * 0.5 * (1 - weight) + key(axis, k1) * 0.5 * weight);
    return {slotAngles, rootTranslation, slotRotations};
  }

  function transform(matrix, x, y, z) {
    return new Float64Array([
      matrix[0] * x + matrix[1] * y + matrix[2] * z,
      matrix[3] * x + matrix[4] * y + matrix[5] * z,
      matrix[6] * x + matrix[7] * y + matrix[8] * z,
    ]);
  }

  function compose(first, second) {
    return first.map((_, i) => {
      const row = i - i % 3;
      const col = i % 3;
      return first[row] * second[col] + first[row + 1] * second[col + 3] + first[row + 2] * second[col + 6];
    });
  }

  // rig.ground: the height the game adds to a dancer whose clips keep the body too high (catalog `ground`). The rest pose
  // already stands on the floor, so it only applies with a motion.
  function poseModel(model, motionPose = null, slotMap = null, playerScale = DEFAULT_PLAYER_SCALE, roots = null, rig = {}) {
    const poses = new Map();
    const matrixIndex = new Map(model.walk().map((node, i) => [node, i]));
    const base = Array.isArray(playerScale) ? playerScale : [playerScale, playerScale, playerScale];
    for (const root of roots ?? model.roots.slice(0, 1)) {
      const pending = [{index: root, parent: rig.placement ?? null, scale: base, root: true}];
      while (pending.length) {
        const {index, parent, root, scale: parentScale} = pending.pop();
        if (index < 0) continue;
        const node = model.nodes.at(index);
        const source = rig.transforms?.get(index) ?? index;
        const transformNode = model.nodes[source];
        const slot = slotMap?.[matrixIndex.get(source)] ?? UNMAPPED_SLOT;
        const angles = slot === UNMAPPED_SLOT ? undefined : motionPose?.slotAngles.get(slot);
        const matrix = slot === UNMAPPED_SLOT ? undefined : motionPose?.slotRotations?.get(slot);
        const localRotation = matrix ?? rotation(angles ?? rig.angles?.get(index) ?? transformNode.restAngles);
        const localTranslation = index === model.roots[0] && motionPose !== null
          ? motionPose.rootTranslation.map((value, i) => value * base[i] / DEFAULT_PLAYER_SCALE + (i === 1 ? rig.ground ?? 0 : 0))
          : transformNode.translation.map((value, i) => value * parentScale[i] / FIXED_ONE);
        const worldRotation = parent === null ? localRotation : compose(parent.rotation, localRotation);
        const translation = parent === null
          ? new Float64Array(localTranslation)
          : transform(parent.rotation, ...localTranslation).map((value, i) => value + parent.translation[i]);
        const scale = transformNode.scale.map((value, i) => parentScale[i] * value / FIXED_ONE);
        const draw = worldRotation.map((value, i) => value * (scale[i % 3] / FIXED_ONE));
        const pose = {rotation: worldRotation, translation, draw};
        poses.set(index, pose);
        pending.push({index: rig.children?.get(index) ?? node.links[2], parent: pose, scale});
        // A selected root does not visit siblings; descendants do, with the same parent.
        if (!root && !rig.isolated?.has(index)) pending.push({index: node.links[1], parent, scale: parentScale});
      }
    }
    return poses;
  }

  function worldMeshes(model, poses) {
    const globals = new Map();
    const positions = new Map();
    let colorCount = 0;
    for (const {mesh} of model.nodes) {
      if (mesh !== null) {
        const normals = mesh.groups.reduce((sum, group) => sum + group.normals.length / 3, 0);
        colorCount = Math.max(colorCount, mesh.colorBase + normals);
      }
    }
    const colors = new Float64Array((1 + colorCount) * 3);
    for (const index of model.walk()) {
      const {mesh} = model.nodes[index];
      const pose = poses.get(index);
      if (mesh === null || pose === undefined) continue;
      const slots = mesh.imports.reduce((count, [, slot]) => Math.max(count, slot + 1), mesh.vertexCount);
      const scratch = new Float64Array(slots * 3);
      for (let i = 0; i < mesh.vertices.length; i += 3) {
        const xyz = transform(pose.draw, mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]);
        for (let j = 0; j < 3; j++) scratch[i + j] = xyz[j] + pose.translation[j];
      }
      for (const [slot, globalIndex] of mesh.exports) {
        if (slot >= slots) throw Error('Mesh export outside scratch slots');
        // Keep the view: an import can update a slot that was already exported.
        globals.set(globalIndex, scratch.subarray(slot * 3, slot * 3 + 3));
      }
      for (const [globalIndex, slot] of mesh.imports) {
        if (globals.has(globalIndex)) scratch.set(globals.get(globalIndex), slot * 3);
      }
      positions.set(index, scratch);
      let colorIndex = mesh.colorBase * 3;
      for (const group of mesh.groups) {
        const {normals, color} = group;
        for (let i = 0; i < normals.length; i += 3) {
          const normal = transform(pose.rotation, normals[i] / FIXED_ONE, normals[i + 1] / FIXED_ONE, normals[i + 2] / FIXED_ONE);
          const lambert = Math.max(0, normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]);
          const intensity = Math.min(2, AMBIENT + lambert);
          for (let j = 0; j < 3; j++) colors[colorIndex++] = color[j] * intensity;
        }
      }
    }
    return {positions, colors};
  }

  function nodePoint(poses, index, offset = [0, 0, 0]) {
    const pose = poses.get(index);
    return pose && Array.from(transform(pose.draw, ...offset), (v, i) => v + pose.translation[i]);
  }

  return {ANGLE_UNITS, UNMAPPED_SLOT, DEFAULT_PLAYER_SCALE, HEAT_SLOT_MAP, rotation, transform, nodePoint, keyframePosition,
    sampleMotion, poseModel, worldMeshes};
});
