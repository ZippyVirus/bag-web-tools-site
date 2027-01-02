/*
 * Bust a Groove 2 (PS1) stage camera math and view helpers (DOM-free).
 *
 * Uses 3-element [x, y, z] arrays for vectors to match BAG2StageCamera poses
 * ({ eye, target, roll, lens }). Y points up in game space; roll is in 1/4096
 * turns. The game multiplies its view by RotMatrixZ(roll), so a positive roll tips the
 * scenery to the right on screen: the camera's own up vector turns towards its left.
 * A mirrored shot (player 2) negates X only; the game leaves roll as it is.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageView = api;
})(globalThis, function () {
  'use strict';

  const MIN_S16 = -32768;
  const MAX_S16 = 32767;
  const ROLL_FULL_TURN = 4096;
  const SCORE_LEAN_MAX = 0x1000;
  const EPS = 1e-12;

  function normZero(value) {
    return value === 0 ? 0 : value;
  }

  function cleanVec3(x, y, z) {
    return [normZero(x), normZero(y), normZero(z)];
  }

  function sub(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  }

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function length(v) {
    return Math.hypot(v[0], v[1], v[2]);
  }

  function normalize(v) {
    const len = length(v);
    if (len <= EPS) return null;
    return cleanVec3(v[0] / len, v[1] / len, v[2] / len);
  }

  function clampS16(value, state) {
    const rounded = normZero(Math.round(value));
    if (rounded < MIN_S16) {
      state.clamped = true;
      return MIN_S16;
    }
    if (rounded > MAX_S16) {
      state.clamped = true;
      return MAX_S16;
    }
    return rounded;
  }

  function place(pose, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const scale = opts.scale === undefined ? 256 : opts.scale;
    const dancer = opts.dancer || null;
    const mirror = Boolean(opts.mirror);

    const factor = scale / 256;
    const signX = mirror ? -1 : 1;
    const dx = dancer ? dancer[0] : 0;
    const dy = dancer ? dancer[1] : 0;
    const dz = dancer ? dancer[2] : 0;

    // follow 'target': only the look-at point moves with the dancer, the eye stays on the path.
    const e = opts.follow === 'target' ? 0 : 1;
    const eye = cleanVec3(
      pose.eye[0] * factor * signX + dx * e,
      pose.eye[1] * factor + dy * e,
      pose.eye[2] * factor + dz * e
    );
    const target = cleanVec3(
      pose.target[0] * factor * signX + dx,
      pose.target[1] * factor + dy,
      pose.target[2] * factor + dz
    );
    const roll = normZero(pose.roll || 0);

    const out = { eye, target, roll };
    if (pose.lens !== undefined) {
      out.lens = pose.lens;
    }
    return out;
  }

  function unplace(pose, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const scale = opts.scale === undefined ? 256 : opts.scale;
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale === 0) {
      throw new RangeError('Scale must be a non-zero finite number.');
    }
    const dancer = opts.dancer || null;
    const mirror = Boolean(opts.mirror);

    const invFactor = 256 / scale;
    const signX = mirror ? -1 : 1;
    const dx = dancer ? dancer[0] : 0;
    const dy = dancer ? dancer[1] : 0;
    const dz = dancer ? dancer[2] : 0;

    const state = { clamped: false };
    const e = opts.follow === 'target' ? 0 : 1;
    const eye = [
      clampS16((pose.eye[0] - dx * e) * signX * invFactor, state),
      clampS16((pose.eye[1] - dy * e) * invFactor, state),
      clampS16((pose.eye[2] - dz * e) * invFactor, state)
    ];
    const target = [
      clampS16((pose.target[0] - dx) * signX * invFactor, state),
      clampS16((pose.target[1] - dy) * invFactor, state),
      clampS16((pose.target[2] - dz) * invFactor, state)
    ];
    const roll = clampS16(pose.roll || 0, state);

    const outPose = { eye, target, roll };
    if (pose.lens !== undefined) {
      outPose.lens = pose.lens;
    }
    return { pose: outPose, clamped: state.clamped };
  }

  function basis(pose) {
    let forward = normalize(sub(pose.target, pose.eye));
    if (forward === null) {
      forward = [0, 0, -1];
    }

    let right = normalize(cross(forward, [0, 1, 0]));
    if (right === null) {
      // Looking straight up (+Y) or straight down (-Y): pick a consistent fallback up.
      const fallbackUp = forward[1] >= 0 ? [0, 0, 1] : [0, 0, -1];
      right = normalize(cross(forward, fallbackUp));
    }

    let up = normalize(cross(right, forward));

    const roll = pose.roll || 0;
    if (roll !== 0) {
      const angle = (roll * 2 * Math.PI) / ROLL_FULL_TURN;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const r0 = right;
      const u0 = up;
      // Positive roll turns the camera's up vector towards its left (scenery tips right).
      up = cleanVec3(
        c * u0[0] - s * r0[0],
        c * u0[1] - s * r0[1],
        c * u0[2] - s * r0[2]
      );
      right = cleanVec3(
        c * r0[0] + s * u0[0],
        c * r0[1] + s * u0[1],
        c * r0[2] + s * u0[2]
      );
    }

    return { right, up, forward };
  }

  function project(pose, point, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const h = opts.h;
    const width = opts.width === undefined ? 320 : opts.width;
    const height = opts.height === undefined ? 240 : opts.height;

    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('Lens distance h must be greater than 0.');
    }

    const { right, up, forward } = basis(pose);
    const rel = sub(point, pose.eye);
    const depth = normZero(dot(rel, forward));
    const cx = width / 2;
    const cy = height / 2;

    if (depth <= 0) {
      return {
        x: depth === 0 ? cx : normZero(cx + (dot(rel, right) / depth) * h),
        y: depth === 0 ? cy : normZero(cy - (dot(rel, up) / depth) * h),
        depth,
        visible: false
      };
    }

    const x = normZero(cx + (dot(rel, right) / depth) * h);
    const y = normZero(cy - (dot(rel, up) / depth) * h);
    return { x, y, depth, visible: true };
  }

  function fovY(h, height) {
    const screenHeight = height === undefined ? 240 : height;
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('Lens distance h must be greater than 0.');
    }
    if (typeof screenHeight !== 'number' || !Number.isFinite(screenHeight) || screenHeight <= 0) {
      throw new RangeError('Screen height must be greater than 0.');
    }
    return (2 * Math.atan((screenHeight / 2) / h) * 180) / Math.PI;
  }

  function playback(duration, keys, options) {
    if (!duration || typeof duration !== 'object') {
      return null;
    }
    const opts = options && typeof options === 'object' ? options : {};
    if (duration.type === 'keys') {
      if (typeof keys !== 'number' || !Number.isFinite(keys) || keys < 0) {
        return null;
      }
      if (typeof duration.ticksPerKey !== 'number' || !Number.isFinite(duration.ticksPerKey)) {
        return null;
      }
      return duration.ticksPerKey * keys;
    }
    if (duration.type === 'beats') {
      const beatTicks = opts.beatTicks;
      if (typeof beatTicks !== 'number' || !Number.isFinite(beatTicks) || beatTicks <= 0) {
        return null;
      }
      if (typeof duration.beats !== 'number' || !Number.isFinite(duration.beats)) {
        return null;
      }
      return duration.beats * beatTicks;
    }
    return null;
  }

  function scorePosition(keys, lean) {
    if (typeof keys !== 'number' || !Number.isFinite(keys) || keys <= 1) {
      return 0;
    }
    const rawLean = typeof lean === 'number' && Number.isFinite(lean) ? lean : 0;
    const clampedLean =
      rawLean < -SCORE_LEAN_MAX ? -SCORE_LEAN_MAX : rawLean > SCORE_LEAN_MAX ? SCORE_LEAN_MAX : rawLean;
    const keyPos = ((keys - 1) * (SCORE_LEAN_MAX + clampedLean)) / 2 / SCORE_LEAN_MAX;
    return keyPos / (keys - 1);
  }

  function topView(paths, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const width = opts.width;
    const height = opts.height;
    const margin = opts.margin === undefined ? 0 : opts.margin;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let hasPoint = false;

    if (Array.isArray(paths)) {
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        if (!Array.isArray(path)) continue;
        for (let j = 0; j < path.length; j++) {
          const pt = path[j];
          if (!Array.isArray(pt) || pt.length < 3) continue;
          const x = pt[0];
          const z = pt[2];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
          hasPoint = true;
        }
      }
    }

    const cx = hasPoint ? (minX + maxX) / 2 : 0;
    const cz = hasPoint ? (minZ + maxZ) / 2 : 0;
    const spanX = hasPoint ? maxX - minX : 0;
    const spanZ = hasPoint ? maxZ - minZ : 0;

    const usableW = Math.max(0, width - 2 * margin);
    const usableH = Math.max(0, height - 2 * margin);

    let scale;
    if (spanX === 0 && spanZ === 0) {
      scale = 1;
    } else if (spanX === 0) {
      scale = usableH / spanZ;
    } else if (spanZ === 0) {
      scale = usableW / spanX;
    } else {
      scale = Math.min(usableW / spanX, usableH / spanZ);
    }

    const screenCx = width / 2;
    const screenCz = height / 2;

    function toScreen(point) {
      return {
        x: normZero(screenCx + (point[0] - cx) * scale),
        y: normZero(screenCz + (point[2] - cz) * scale)
      };
    }

    function toStage(x, y, y0) {
      const stageY = y0 === undefined ? 0 : y0;
      if (scale === 0) {
        return cleanVec3(cx, stageY, cz);
      }
      return cleanVec3(
        cx + (x - screenCx) / scale,
        stageY,
        cz + (y - screenCz) / scale
      );
    }

    return { scale, toScreen, toStage };
  }

  return {
    place,
    unplace,
    basis,
    project,
    fovY,
    playback,
    scorePosition,
    topView
  };
});
