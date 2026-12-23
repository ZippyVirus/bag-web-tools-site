/* New CE web tooling ported from israelocker's BAG2JP move viewer (motion_codec.py, animlib.py, pose.py). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2Motion = api;
})(globalThis, function () {
  'use strict';

  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signed16 = value => (value << 16) >> 16;
  // The Python stream codec stops at `end`. Preserve the rest of the clip for
  // lossless round trips without adding a field to the public decoded object.
  const suffixes = new WeakMap();
  const eventBytes = new WeakMap();
  const decodedEvents = new WeakMap();

  function animList(bank) {
    const data = view(bank);
    const clips = [];
    for (let pos = 0; pos + 4 <= bank.length;) {
      const size = data.getUint32(pos, true);
      if (!size) break;
      clips.push(bank.subarray(pos + 4, pos + 4 + size));
      pos += 4 + size;
    }
    return clips;
  }

  function isEmptyMotion(bytes) {
    return bytes.length <= 8 && !bytes.some(Boolean);
  }

  function frames(bytes) {
    return bytes.length >= 8 ? view(bytes).getUint16(4, true) : 0;
  }

  function keyframes(frames, step) {
    return step <= 1 ? frames : Math.floor((frames - 2) / step) + 2;
  }

  function decodeStream(bytes, count, translation) {
    const data = view(bytes);
    let value = data.getInt16(0, true);
    let pos = 2;
    const values = [value];
    while (values.length < count) {
      const first = data.getUint8(pos++);
      let delta;
      if (translation) {
        if (first === 0x80) {
          delta = data.getUint16(pos, false);
          pos += 2;
        } else {
          delta = first < 128 ? first : first - 256;
        }
      } else if (first >= 0xf0) {
        const raw = ((first & 15) << 8) | data.getUint8(pos++);
        delta = raw < 0x800 ? raw : raw - 0x1000;
      } else {
        delta = first - 0x78;
      }
      value = signed16(value + delta);
      values.push(value);
    }
    return [values, new Uint8Array(bytes.subarray(pos))];
  }

  function decode(bytes) {
    const data = view(bytes);
    const offset = data.getUint32(0, true);
    const frames = data.getUint16(4, true);
    const step = data.getUint8(6);
    const tracks = data.getUint8(7);
    const bones = Array.from(bytes.subarray(8, 8 + tracks));
    const count = keyframes(frames, step);
    const streams = [];
    const tails = [];
    let end = offset + 4;
    for (let track = 0; track <= tracks; track++) {
      const axes = [];
      for (let axis = 0; axis < 3; axis++) {
        const length = data.getUint16(end, true);
        const [values, tail] = decodeStream(bytes.subarray(end + 2, end + length), count, track === 0);
        axes.push(values);
        tails.push(tail);
        end += length;
      }
      streams.push(axes);
    }
    const decoded = {offset, frames, step, bones, translation: streams[0], rotations: streams.slice(1), tails, end};
    if (end < bytes.length) suffixes.set(decoded, new Uint8Array(bytes.subarray(end)));
    eventBytes.set(decoded, bytes);
    return decoded;
  }

  function encodeStream(values, translation) {
    const first = values[0];
    if (!Number.isInteger(first) || first < -0x8000 || first > 0x7fff) {
      throw Error('Initial stream value is outside signed 16-bit range');
    }
    const bytes = [first & 255, (first >> 8) & 255];
    for (let i = 1; i < values.length; i++) {
      const delta = signed16(values[i] - values[i - 1]);
      if (translation) {
        if (delta >= -127 && delta <= 127) bytes.push(delta & 255);
        else bytes.push(0x80, (delta >> 8) & 255, delta & 255);
      } else if (delta >= -0x78 && delta <= 0x77) {
        bytes.push(delta + 0x78);
      } else if (delta >= -0x800 && delta <= 0x7ff) {
        bytes.push(0xf0 | ((delta >> 8) & 15), delta & 255);
      } else {
        throw Error(`Rotation delta out of range: ${delta}`);
      }
    }
    return bytes;
  }

  function encode(decoded, prefixU8) {
    const count = keyframes(decoded.frames, decoded.step);
    const tracks = [decoded.translation, ...decoded.rotations];
    const chunks = [];
    let size = prefixU8.length;
    for (const [track, axes] of tracks.entries()) {
      for (const values of axes) {
        if (values.length !== count) throw Error('Stream keyframe count does not match header');
        const bytes = encodeStream(values, track === 0);
        const tail = decoded.tails[chunks.length];
        if (tail === undefined) throw Error('Missing stream tail');
        const length = 2 + bytes.length + tail.length;
        if (length > 0xffff) throw Error('Encoded stream is too long');
        chunks.push({bytes, tail, length});
        size += length;
      }
    }
    const suffix = suffixes.get(decoded);
    const result = new Uint8Array(size + (suffix?.length ?? 0));
    result.set(prefixU8);
    const data = view(result);
    let pos = prefixU8.length;
    for (const {bytes, tail, length} of chunks) {
      data.setUint16(pos, length, true);
      result.set(bytes, pos + 2);
      result.set(tail, pos + 2 + bytes.length);
      pos += length;
    }
    if (suffix !== undefined) result.set(suffix, pos);
    return result;
  }

  function info(bytes) {
    const data = view(bytes);
    const offset = data.getUint32(0, true);
    const start = offset + data.getUint32(offset, true);
    const size = 4 + 2 * data.getUint16(start + 2, true);
    const header = new Uint8Array(bytes.subarray(start, start + size));
    const events = [];
    let pos = start + size;
    while (pos + 2 <= bytes.length) {
      const type = data.getUint16(pos, true);
      if (type === 0) return {header, events, start, end: pos + 2};
      if (pos + 6 > bytes.length) break;
      events.push([type, data.getUint16(pos + 2, true), data.getUint16(pos + 4, true)]);
      pos += 6;
    }
    throw Error('Truncated motion event list');
  }

  // Converted/synthetic poses can lack an event list and remain playable.
  function eventsFor(decoded) {
    if (!decoded || !eventBytes.has(decoded)) return [];
    if (!decodedEvents.has(decoded)) {
      let events;
      try { events = info(eventBytes.get(decoded)).events; } catch { events = []; }
      decodedEvents.set(decoded, events);
    }
    return decodedEvents.get(decoded);
  }

  return {animList, isEmptyMotion, decode, encode, keyframes, frames, info, eventsFor};
});
