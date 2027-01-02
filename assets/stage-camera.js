/*
 * Bust a Groove 2 (PS1) stage camera path list reader, validator, editor, and writer.
 *
 * Binary layout (little-endian):
 * - List: repeated { u32 size; data[size] }, terminated by u32 0, plus optional tail bytes.
 * - Path header: u16 keyCount, u16 w.
 *   - w & 0x0FFF: lens override H (0 = leave unchanged).
 *   - (w >>> 14) & 3: format bits (bit 0 = per-key target, bit 1 = per-key roll).
 * - If format bit 0 is clear: fixed target s16[3] at +4, keys start at +10.
 * - If format bit 0 is set: keys start at +4.
 * - Key: eye s16[3], target s16[3] if format & 1, roll s16 if format & 2.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageCamera = api;
})(globalThis, function () {
  'use strict';

  const MIN_S16 = -32768;
  const MAX_S16 = 32767;
  const MAX_LENS = 4095;
  const MAX_KEYS = 65535;
  const MIN_KEYS = 2;
  const AXIS_NAMES = ['X', 'Y', 'Z'];

  function byteView(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError('Camera data must be a Uint8Array.');
    }
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function align4(n) {
    return (n + 3) & ~3;
  }

  function headerSizeForFormat(format) {
    return (format & 1) !== 0 ? 4 : 10;
  }

  function keyStrideForFormat(format) {
    return 6 + ((format & 1) !== 0 ? 6 : 0) + ((format & 2) !== 0 ? 2 : 0);
  }

  function normZero(value) {
    return value === 0 ? 0 : value;
  }

  function readVec3(view, offset) {
    return [
      view.getInt16(offset, true),
      view.getInt16(offset + 2, true),
      view.getInt16(offset + 4, true)
    ];
  }

  function writeVec3(view, offset, vec) {
    view.setInt16(offset, vec[0], true);
    view.setInt16(offset + 2, vec[1], true);
    view.setInt16(offset + 4, vec[2], true);
  }

  function cloneVec3(vec) {
    return [vec[0], vec[1], vec[2]];
  }

  function cloneKey(key) {
    return {
      eye: cloneVec3(key.eye),
      target: key.target === null ? null : cloneVec3(key.target),
      roll: key.roll === null ? null : key.roll
    };
  }

  function clonePath(path) {
    return {
      format: path.format,
      lens: path.lens,
      target: path.target === null ? null : cloneVec3(path.target),
      keys: path.keys.map(cloneKey),
      pad: path.pad instanceof Uint8Array ? path.pad.slice() : new Uint8Array(0)
    };
  }

  function padBytesFor(used, pad) {
    if (pad instanceof Uint8Array && (used + pad.length) % 4 === 0) {
      return pad;
    }
    return new Uint8Array(align4(used) - used);
  }

  function pushProblem(problems, pathIndex, keyIndex, text) {
    problems.push({ path: pathIndex, key: keyIndex, text });
  }

  function checkVec3(problems, pathIndex, keyIndex, label, vec) {
    if (!Array.isArray(vec) || vec.length !== 3) {
      pushProblem(problems, pathIndex, keyIndex, `${label} must have 3 numbers.`);
      return;
    }
    for (let axis = 0; axis < 3; axis++) {
      const value = vec[axis];
      const name = `${label} ${AXIS_NAMES[axis]}`;
      if (!Number.isInteger(value)) {
        pushProblem(problems, pathIndex, keyIndex, `${name} must be a whole number.`);
      } else if (value < MIN_S16 || value > MAX_S16) {
        pushProblem(problems, pathIndex, keyIndex, `${name} must be between ${MIN_S16} and ${MAX_S16}.`);
      }
    }
  }

  function checkS16(problems, pathIndex, keyIndex, label, value) {
    if (!Number.isInteger(value)) {
      pushProblem(problems, pathIndex, keyIndex, `${label} must be a whole number.`);
    } else if (value < MIN_S16 || value > MAX_S16) {
      pushProblem(problems, pathIndex, keyIndex, `${label} must be between ${MIN_S16} and ${MAX_S16}.`);
    }
  }

  function parseList(bytes) {
    const view = byteView(bytes);
    const paths = [];
    let pos = 0;

    while (true) {
      if (pos + 4 > bytes.length) {
        throw new Error('Camera list ended before the 0 terminator.');
      }
      const size = view.getUint32(pos, true);
      pos += 4;
      if (size === 0) {
        return {
          paths,
          tail: bytes.slice(pos)
        };
      }
      if (pos + size > bytes.length) {
        throw new Error(`Camera path ${paths.length} extends past the end of the data.`);
      }
      if (size < 4) {
        throw new Error(`Camera path ${paths.length} is shorter than the 4-byte header.`);
      }

      const keyCount = view.getUint16(pos, true);
      const word = view.getUint16(pos + 2, true);
      const lens = word & 0x0fff;
      const format = (word >>> 14) & 3;
      const hasKeyTarget = (format & 1) !== 0;
      const hasRoll = (format & 2) !== 0;
      const headerSize = headerSizeForFormat(format);
      const stride = keyStrideForFormat(format);
      const usedBytes = headerSize + keyCount * stride;

      if (usedBytes > size) {
        throw new Error(
          `Camera path ${paths.length} needs ${usedBytes} bytes for ${keyCount} keys, but its size is ${size}.`
        );
      }

      const target = hasKeyTarget ? null : readVec3(view, pos + 4);
      const keys = new Array(keyCount);
      let keyPos = pos + headerSize;
      for (let i = 0; i < keyCount; i++) {
        const eye = readVec3(view, keyPos);
        keyPos += 6;
        let keyTarget = null;
        if (hasKeyTarget) {
          keyTarget = readVec3(view, keyPos);
          keyPos += 6;
        }
        let roll = null;
        if (hasRoll) {
          roll = view.getInt16(keyPos, true);
          keyPos += 2;
        }
        keys[i] = { eye, target: keyTarget, roll };
      }

      const pad = bytes.slice(pos + usedBytes, pos + size);
      paths.push({ format, lens, target, keys, pad });
      pos += size;
    }
  }

  function validateList(list, options, minKeys) {
    const opts = options && typeof options === 'object' ? options : {};
    const maxBytes = opts.maxBytes;
    const problems = [];

    if (!list || typeof list !== 'object' || !Array.isArray(list.paths)) {
      pushProblem(problems, null, null, 'Camera list must have a paths array.');
      return problems;
    }

    let totalBytes = 4; // ending u32 0
    for (let i = 0; i < list.paths.length; i++) {
      const path = list.paths[i];
      if (!path || typeof path !== 'object') {
        pushProblem(problems, i, null, 'Path must be an object.');
        continue;
      }

      let formatValid = false;
      if (!Number.isInteger(path.format)) {
        pushProblem(problems, i, null, 'Format must be a whole number.');
      } else if (path.format < 0 || path.format > 3) {
        pushProblem(problems, i, null, 'Format must be between 0 and 3.');
      } else {
        formatValid = true;
      }

      if (!Number.isInteger(path.lens)) {
        pushProblem(problems, i, null, 'Lens must be a whole number.');
      } else if (path.lens < 0 || path.lens > MAX_LENS) {
        pushProblem(problems, i, null, `Lens must be between 0 and ${MAX_LENS}.`);
      }

      const hasKeyTarget = formatValid && (path.format & 1) !== 0;
      const hasRoll = formatValid && (path.format & 2) !== 0;

      if (formatValid) {
        if (hasKeyTarget) {
          if (path.target !== null) {
            pushProblem(problems, i, null, 'Fixed target must be empty for this format.');
          }
        } else {
          checkVec3(problems, i, null, 'Target', path.target);
        }
      }

      if (path.pad !== undefined && !(path.pad instanceof Uint8Array)) {
        pushProblem(problems, i, null, 'Padding must be a byte array.');
      }

      if (!Array.isArray(path.keys)) {
        pushProblem(problems, i, null, 'Path must have a keys array.');
        continue;
      }

      if (path.keys.length < minKeys) {
        pushProblem(
          problems,
          i,
          null,
          `This shot needs at least ${minKeys} ${minKeys === 1 ? 'point' : 'points'}.`
        );
      } else if (path.keys.length > MAX_KEYS) {
        pushProblem(problems, i, null, `This shot can have at most ${MAX_KEYS} points.`);
      }

      for (let j = 0; j < path.keys.length; j++) {
        const key = path.keys[j];
        if (!key || typeof key !== 'object') {
          pushProblem(problems, i, j, 'Key must be an object.');
          continue;
        }
        checkVec3(problems, i, j, 'Eye', key.eye);
        if (formatValid) {
          if (hasKeyTarget) {
            if (key.target === null || key.target === undefined) {
              pushProblem(problems, i, j, 'Key target is required for this format.');
            } else {
              checkVec3(problems, i, j, 'Target', key.target);
            }
          } else if (key.target !== null) {
            pushProblem(problems, i, j, 'Key target must be empty for this format.');
          }

          if (hasRoll) {
            if (key.roll === null || key.roll === undefined) {
              pushProblem(problems, i, j, 'Roll is required for this format.');
            } else {
              checkS16(problems, i, j, 'Roll', key.roll);
            }
          } else if (key.roll !== null) {
            pushProblem(problems, i, j, 'Roll must be empty for this format.');
          }
        }
      }

      if (formatValid) {
        const used = headerSizeForFormat(path.format) + path.keys.length * keyStrideForFormat(path.format);
        const pad = padBytesFor(used, path.pad);
        totalBytes += 4 + used + pad.length;
      }
    }

    if (list.tail !== undefined && list.tail !== null) {
      if (!(list.tail instanceof Uint8Array)) {
        pushProblem(problems, null, null, 'Tail must be a byte array.');
      } else {
        totalBytes += list.tail.length;
      }
    }

    if (maxBytes !== undefined && maxBytes !== null && totalBytes > maxBytes) {
      pushProblem(
        problems,
        null,
        null,
        `Camera list is ${totalBytes} bytes, over the ${maxBytes}-byte limit.`
      );
    }

    return problems;
  }

  function checkList(list, options) {
    return validateList(list, options, MIN_KEYS);
  }

  function failWithProblems(problems) {
    const err = new Error(problems.map(p => p.text).join('\n'));
    err.problems = problems.slice();
    throw err;
  }

  function encodeList(list, options) {
    // Retail discs contain static 1-key shots (e.g. stage event holds), so allow
    // encoding 1-key paths while checkList enforces the 2-key edit rule.
    const problems = validateList(list, options, 1);
    if (problems.length) failWithProblems(problems);

    const blocks = new Array(list.paths.length);
    let totalBytes = 4;
    for (let i = 0; i < list.paths.length; i++) {
      const path = list.paths[i];
      const used = headerSizeForFormat(path.format) + path.keys.length * keyStrideForFormat(path.format);
      const pad = padBytesFor(used, path.pad);
      const size = used + pad.length;
      blocks[i] = { path, size, pad };
      totalBytes += 4 + size;
    }

    const tail = list.tail instanceof Uint8Array ? list.tail : new Uint8Array(0);
    totalBytes += tail.length;

    const out = new Uint8Array(totalBytes);
    const view = new DataView(out.buffer);
    let pos = 0;

    for (let i = 0; i < blocks.length; i++) {
      const { path, size, pad } = blocks[i];
      const hasKeyTarget = (path.format & 1) !== 0;
      const hasRoll = (path.format & 2) !== 0;

      view.setUint32(pos, size, true);
      pos += 4;
      const blockStart = pos;

      view.setUint16(pos, path.keys.length, true);
      view.setUint16(pos + 2, (path.lens & 0x0fff) | ((path.format & 3) << 14), true);
      pos += 4;

      if (!hasKeyTarget) {
        writeVec3(view, pos, path.target);
        pos += 6;
      }

      for (let j = 0; j < path.keys.length; j++) {
        const key = path.keys[j];
        writeVec3(view, pos, key.eye);
        pos += 6;
        if (hasKeyTarget) {
          writeVec3(view, pos, key.target);
          pos += 6;
        }
        if (hasRoll) {
          view.setInt16(pos, key.roll, true);
          pos += 2;
        }
      }

      if (pad.length) {
        out.set(pad, pos);
        pos += pad.length;
      }
      pos = blockStart + size;
    }

    view.setUint32(pos, 0, true);
    pos += 4;
    if (tail.length) {
      out.set(tail, pos);
    }
    return out;
  }

  function lerp(a, b, f) {
    return a + (b - a) * f;
  }

  function lerpVec3(a, b, f) {
    return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
  }

  function sampleKeyTime(path, keyTime) {
    if (!path || !Array.isArray(path.keys) || path.keys.length === 0) {
      throw new Error('Cannot sample a path with no keys.');
    }
    const last = path.keys.length - 1;
    const clamped = keyTime <= 0 ? 0 : keyTime >= last ? last : keyTime;
    const i0 = Math.floor(clamped);
    const i1 = i0 < last ? i0 + 1 : i0;
    const f = clamped - i0;
    const k0 = path.keys[i0];
    const k1 = path.keys[i1];
    const hasKeyTarget = (path.format & 1) !== 0;
    const hasRoll = (path.format & 2) !== 0;

    return {
      eye: lerpVec3(k0.eye, k1.eye, f),
      target: hasKeyTarget ? lerpVec3(k0.target, k1.target, f) : cloneVec3(path.target),
      roll: hasRoll ? lerp(k0.roll, k1.roll, f) : 0,
      lens: path.lens
    };
  }

  function sample(path, t) {
    if (!path || !Array.isArray(path.keys) || path.keys.length === 0) {
      throw new Error('Cannot sample a path with no keys.');
    }
    const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t;
    return sampleKeyTime(path, clamped * (path.keys.length - 1));
  }

  function sameVec3(a, b) {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }

  function setFormat(path, format) {
    if (!path || typeof path !== 'object' || !Array.isArray(path.keys)) {
      throw new Error('Path must have a keys array.');
    }
    if (!Number.isInteger(format) || format < 0 || format > 3) {
      throw new Error('Format must be a whole number between 0 and 3.');
    }
    if (!Number.isInteger(path.format) || path.format < 0 || path.format > 3) {
      throw new Error('Current path format must be between 0 and 3.');
    }
    if (format === path.format) {
      return clonePath(path);
    }

    const oldHasKeyTarget = (path.format & 1) !== 0;
    const newHasKeyTarget = (format & 1) !== 0;
    const oldHasRoll = (path.format & 2) !== 0;
    const newHasRoll = (format & 2) !== 0;

    let newFixedTarget = null;
    if (!newHasKeyTarget) {
      if (oldHasKeyTarget) {
        if (path.keys.length > 0) {
          const first = path.keys[0].target;
          for (let i = 1; i < path.keys.length; i++) {
            if (!sameVec3(path.keys[i].target, first)) {
              throw new Error('Cannot switch to a fixed target because the key targets differ.');
            }
          }
          newFixedTarget = cloneVec3(first);
        } else {
          newFixedTarget = [0, 0, 0];
        }
      } else {
        newFixedTarget = cloneVec3(path.target);
      }
    }

    if (oldHasRoll && !newHasRoll) {
      for (let i = 0; i < path.keys.length; i++) {
        if (path.keys[i].roll !== 0) {
          throw new Error('Cannot drop roll because at least one key has a non-zero roll.');
        }
      }
    }

    const keys = path.keys.map(key => {
      const eye = cloneVec3(key.eye);
      let target = null;
      if (newHasKeyTarget) {
        target = oldHasKeyTarget ? cloneVec3(key.target) : cloneVec3(path.target);
      }
      let roll = null;
      if (newHasRoll) {
        roll = oldHasRoll ? key.roll : 0;
      }
      return { eye, target, roll };
    });

    return {
      format,
      lens: path.lens,
      target: newFixedTarget,
      keys,
      pad: new Uint8Array(0)
    };
  }

  function spread(path, from, to) {
    if (!path || typeof path !== 'object' || !Array.isArray(path.keys)) {
      throw new Error('Path must have a keys array.');
    }
    const maxIndex = path.keys.length - 1;
    if (!Number.isInteger(from) || from < 0 || from > maxIndex) {
      throw new RangeError('Start key index is out of range.');
    }
    if (!Number.isInteger(to) || to < 0 || to > maxIndex) {
      throw new RangeError('End key index is out of range.');
    }
    if (from > to) {
      throw new RangeError('Start key must be before end key.');
    }

    const out = clonePath(path);
    const span = to - from;
    if (span <= 1) {
      return out;
    }

    const startKey = out.keys[from];
    const endKey = out.keys[to];
    const hasKeyTarget = (out.format & 1) !== 0;
    const hasRoll = (out.format & 2) !== 0;

    for (let i = from + 1; i < to; i++) {
      const f = (i - from) / span;
      const key = out.keys[i];
      for (let axis = 0; axis < 3; axis++) {
        key.eye[axis] = normZero(Math.round(lerp(startKey.eye[axis], endKey.eye[axis], f)));
      }
      if (hasKeyTarget) {
        for (let axis = 0; axis < 3; axis++) {
          key.target[axis] = normZero(Math.round(lerp(startKey.target[axis], endKey.target[axis], f)));
        }
      }
      if (hasRoll) {
        key.roll = normZero(Math.round(lerp(startKey.roll, endKey.roll, f)));
      }
    }

    return out;
  }

  return {
    parseList,
    encodeList,
    checkList,
    sample,
    sampleKeyTime,
    setFormat,
    spread
  };
});
