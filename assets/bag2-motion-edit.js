/* New CE web tooling ported from israelocker's BAG2JP move viewer swap_mod.py / assign_panel.py. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2MotionEdit = api;
})(globalThis, function () {
  'use strict';

  const UNMAPPED_TRACK = 0xFF;
  const BANK_MEMBER = 1;
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const inRange = (index, length) => Number.isInteger(index) && index >= 0 && index < length;
  const equal = (a, b) => a === b || (a.length === b.length && a.every((value, i) => value === b[i]));
  const totalSize = motions => motions.reduce((size, motion) => size + motion.length, 0);
  const hexIndex = index => `0x${index.toString(16).toUpperCase().padStart(2, '0')}`;
  const formatList = items => `[${items.join(', ')}]`;

  function splitBank(bank) {
    const data = view(bank);
    const motions = [];
    let offset = 0;
    while (offset + 4 <= bank.length) {
      const size = data.getUint32(offset, true);
      if (!size) break;
      const end = offset + 4 + size;
      if (end > bank.length) throw Error(`motion ${motions.length} exceeds the bank`);
      motions.push(bank.subarray(offset, end));
      offset = end;
    }
    // As in Python, the tail starts at the zero size field itself.
    return { motions, tail: bank.subarray(offset) };
  }

  function joinBank(motions, tail) {
    const bank = new Uint8Array(totalSize(motions) + tail.length);
    let offset = 0;
    for (const motion of motions) {
      bank.set(motion, offset);
      offset += motion.length;
    }
    bank.set(tail, offset);
    return bank;
  }

  function motionHeader(motion) {
    if (motion.length < 12) throw Error('empty motion');
    const data = view(motion);
    const offset = data.getUint32(4, true);
    const tracks = data.getUint8(11);
    if (data.getUint32(0, true) !== motion.length - 4 ||
        12 + tracks > motion.length || 8 + offset > motion.length) {
      throw Error('malformed motion header');
    }
    return {
      frames: data.getUint16(8, true),
      step: data.getUint8(10),
      bones: Array.from(motion.subarray(12, 12 + tracks)),
    };
  }

  function skeletonOf(model, slotMap) {
    const data = view(model);
    if (model.length < 4) throw Error('model header exceeds the file');
    const count = data.getUint32(0, true);
    if (4 + 16 * count > model.length) throw Error('model header exceeds the file');
    const links = Array.from({ length: count }, (_, node) =>
      Array.from({ length: 4 }, (_, link) => data.getInt32(4 + 16 * node + 4 * link, true)));
    return { links, slotMap: slotMap == null ? null : Array.from(slotMap) };
  }

  function bankSource({ label, bank, model, slotMap }) {
    return { label, bank, skeleton: skeletonOf(model, slotMap) };
  }

  function incompatibilities(target, source) {
    const t = target.skeleton;
    const s = source.skeleton;
    const reasons = [];
    if (t.links.length !== s.links.length) {
      reasons.push(`skeleton node count differs: ${source.label} has ${s.links.length}, ${target.label} has ${t.links.length}`);
    } else {
      const bad = t.links.flatMap((links, i) => equal(links, s.links[i]) ? [] : [i]);
      if (bad.length) reasons.push(`skeleton hierarchy differs at ${bad.length} nodes (first ${formatList(bad.slice(0, 6))})`);
    }
    if (t.slotMap === null || s.slotMap === null) {
      const side = t.slotMap === null ? target.label : source.label;
      reasons.push(`node->track map of ${side} could not be derived`);
    } else if (!equal(t.slotMap, s.slotMap)) {
      const bad = t.slotMap.slice(0, s.slotMap.length).flatMap((track, i) => track === s.slotMap[i] ? [] : [i]);
      reasons.push(`node->track map differs at nodes ${formatList(bad.slice(0, 8))}`);
    }
    return reasons;
  }

  function motionProblem(target, source, motions, index) {
    if (!inRange(index, motions.length)) return `motion ${index} is not in ${source.label} (${motions.length} motions)`;
    let header;
    try {
      header = motionHeader(motions[index]);
    } catch (error) {
      return `motion ${hexIndex(index)} of ${source.label}: ${error.message}`;
    }
    if (target.skeleton.slotMap === null) return `${target.label} has no node->track map`;
    const ascending = (a, b) => a - b;
    const expected = [...new Set(target.skeleton.slotMap.filter(track => track !== UNMAPPED_TRACK))].sort(ascending);
    const bones = header.bones.sort(ascending);
    if (equal(bones, expected)) return null;
    return `motion ${hexIndex(index)} of ${source.label} has ${bones.length} tracks ` +
      `(bones ${formatList(bones)}), ${target.label} needs ${expected.length} (bones ${formatList(expected)})`;
  }

  function motionIncompatibility(target, source, index) {
    return motionProblem(target, source, splitBank(source.bank).motions, index);
  }

  function copyWarnings(target, source, slot, index) {
    const want = splitBank(target.bank).motions.at(slot);
    const got = splitBank(source.bank).motions.at(index);
    const notes = [];
    if (want && got) {
      try {
        const wantFrames = motionHeader(want).frames;
        const gotFrames = motionHeader(got).frames;
        if (wantFrames !== gotFrames) notes.push(`duration ${gotFrames} frames vs ${wantFrames} in the slot`);
      } catch {
        // Empty or malformed motions have no useful duration warning.
      }
    }
    notes.push('bone proportions, root translation and the event table (hits, sounds) ' +
      'come from the source bank and are unverified in game');
    return notes;
  }

  function muteVariantCues(motion) {
    if (motion.length < 16) return motion;
    const data = view(motion);
    const offset = 4 + data.getUint32(4, true);
    const events = offset + data.getUint32(offset, true);
    // Skip the event header and its 16-bit frame/offset table.
    let pos = events + 4 + 2 * data.getUint16(events + 2, true);
    let muted;
    for (; pos + 6 <= motion.length; pos += 6) {
      const type = data.getUint16(pos, true);
      if (!type) break;
      const cue = data.getUint16(pos + 4, true);
      if ((type === 2 || type === 3) && cue >= 0x6000 && cue < 0x8000) {
        muted ??= view(new Uint8Array(motion));
        muted.setUint16(pos + 4, 0x1FFF, true);
      }
    }
    return muted ? new Uint8Array(muted.buffer) : motion;
  }

  /* ---- Frame-range trim, ported from BAG2JP trim_motion.py with motion_codec.py and animlib.py ---- */
  const wrap16 = value => ((value + 0x8000) & 0xFFFF) - 0x8000;
  const keyframeCount = (frames, step) => (step <= 1 ? frames : Math.floor((frames - 2) / step) + 2);

  function decodeStream(chunk, translation, count) {
    const values = [(chunk[0] | (chunk[1] << 8)) << 16 >> 16];
    let i = 2;
    while (values.length < count) {
      if (i >= chunk.length) throw Error('motion stream ends early');
      const b = chunk[i];
      let delta;
      if (translation) {
        if (b === 0x80) { delta = (chunk[i + 1] << 8) | chunk[i + 2]; i += 3; }
        else { delta = b >= 128 ? b - 256 : b; i += 1; }
      } else if ((b & 0xF0) === 0xF0) {
        const raw = ((b << 8) | chunk[i + 1]) & 0xFFF;
        delta = raw & 0x800 ? raw - 0x1000 : raw;
        i += 2;
      } else { delta = b - 0x78; i += 1; }
      values.push(wrap16(values[values.length - 1] + delta));
    }
    return values;
  }

  function encodeStream(values, translation) {
    const out = [values[0] & 0xFF, (values[0] >> 8) & 0xFF];
    for (let i = 1; i < values.length; i++) {
      const delta = wrap16(values[i] - values[i - 1]);
      if (translation) {
        if (delta >= -127 && delta <= 127) out.push(delta & 0xFF);
        else out.push(0x80, (delta >> 8) & 0xFF, delta & 0xFF);
      } else if (delta >= -0x78 && delta <= 0x77) out.push(delta + 0x78);
      else if (delta >= -0x800 && delta <= 0x7FF) { const raw = delta & 0xFFF; out.push(0xF0 | (raw >> 8), raw & 0xFF); }
      else throw Error(`rotation delta out of range: ${delta}`);
    }
    return out;
  }

  // `raw` is a motion WITHOUT its u32 size prefix (the Python convention). Returns the trimmed motion, also without prefix.
  function trimMotionBytes(raw, startFrame, endFrame, { recentre = true } = {}) {
    if (raw.length < 12) throw Error('empty motion');
    const data = view(raw);
    const a = data.getUint32(0, true);
    const total = data.getUint16(4, true);
    const step = Math.max(1, data.getUint8(6));
    const tracks = data.getUint8(7);
    const totalKeys = keyframeCount(total, step);
    if (totalKeys < 2) throw Error('motion is too short to trim');
    if (8 + tracks > raw.length || a + 4 > raw.length) throw Error('malformed motion header');
    let pos = a + 4;
    const streams = [];
    for (let track = 0; track <= tracks; track++) {
      const axes = [];
      for (let axis = 0; axis < 3; axis++) {
        if (pos + 2 > raw.length) throw Error('motion stream exceeds the motion');
        const length = data.getUint16(pos, true);
        if (length < 4 || pos + length > raw.length) throw Error('motion stream exceeds the motion');
        axes.push(decodeStream(raw.subarray(pos + 2, pos + length), track === 0, totalKeys));
        pos += length;
      }
      streams.push(axes);
    }

    const s = Math.max(0, Math.min(Math.trunc(startFrame), Math.max(0, total - 1)));
    const e = Math.max(s + step, Math.min(Math.trunc(endFrame), total));
    const k0 = Math.min(Math.floor(s / step), totalKeys - 2);
    const k1 = Math.min(Math.max(k0 + 1, Math.ceil(e / step)), totalKeys - 1);
    const newKeys = k1 - k0 + 1;
    const newFrames = step <= 1 ? newKeys : Math.max(2, (newKeys - 2) * step + 2);

    const sliced = streams.map(axes => axes.map(values => values.slice(k0, k1 + 1)));
    if (recentre) {
      const [x, , z] = sliced[0];
      const x0 = x[0];
      const z0 = z[0];
      sliced[0][0] = x.map(v => wrap16(v - x0));
      sliced[0][2] = z.map(v => wrap16(v - z0));
    }

    const body = [];
    sliced.forEach((axes, track) => axes.forEach(values => {
      const chunk = encodeStream(values, track === 0);
      body.push(chunk.length + 2 & 0xFF, (chunk.length + 2) >> 8, ...chunk);
    }));
    while ((body.length & 3) !== 0) body.push(0);

    // Info block: header and events, shifted into the new range.
    const info = a + data.getUint32(a, true);
    if (info + 4 > raw.length) throw Error('malformed motion info block');
    const n = data.getUint16(info + 2, true);
    const headerEnd = info + 4 + 2 * n;
    const startActual = k0 * step;
    const endActual = startActual + newFrames;
    const events = [];
    for (let p = headerEnd; ; p += 6) {
      if (p + 2 > raw.length) throw Error('motion events are not terminated');
      const type = data.getUint16(p, true);
      if (!type) break;
      if (p + 6 > raw.length) throw Error('motion events are not terminated');
      const frame = data.getUint16(p + 2, true);
      if (frame >= startActual && frame <= endActual) events.push([type, frame - startActual, data.getUint16(p + 4, true)]);
    }
    const tail = [];
    for (const [type, frame, value] of events) tail.push(type & 0xFF, type >> 8, frame & 0xFF, frame >> 8, value & 0xFF, value >> 8);
    tail.push(0, 0);
    while (((headerEnd - info + tail.length) & 3) !== 0) tail.push(0);

    const head = Uint8Array.from(raw.subarray(0, a + 4));
    const out = new Uint8Array(head.length + body.length + (headerEnd - info) + tail.length);
    out.set(head);
    const dv = view(out);
    dv.setUint16(4, newFrames, true);
    dv.setUint32(a, 4 + body.length, true);
    out.set(body, head.length);
    out.set(raw.subarray(info, headerEnd), head.length + body.length);
    out.set(tail, head.length + body.length + (headerEnd - info));
    return out;
  }

  // Exact byte length of the trimmed motion without its size prefix, as Python's estimate_trimmed_size.
  const estimateTrimmedSize = (raw, startFrame, endFrame, options) => trimMotionBytes(raw, startFrame, endFrame, options).length;

  // Same, for a bank record: the u32 size prefix is kept and rewritten.
  function trimMotion(motion, startFrame, endFrame, options) {
    const trimmed = trimMotionBytes(motion.subarray(4), startFrame, endFrame, options);
    const out = new Uint8Array(4 + trimmed.length);
    view(out).setUint32(0, trimmed.length, true);
    out.set(trimmed, 4);
    return out;
  }

  function swapMotions(bank, pairs) {
    const { motions, tail } = splitBank(bank);
    for (const [a, b] of pairs) {
      if (a === b || !inRange(a, motions.length) || !inRange(b, motions.length)) {
        throw Error(`invalid swap ${a}:${b} for ${motions.length} motions`);
      }
      [motions[a], motions[b]] = [motions[b], motions[a]];
    }
    return joinBank(motions, tail);
  }

  function replaceMotions(motions, sources, assigns) {
    const result = motions.slice();
    for (const [slot, index] of assigns) {
      if (!inRange(slot, motions.length) || !inRange(index, sources.length)) {
        throw Error(`invalid assignment ${slot}<-${index} for ${motions.length} slots and ${sources.length} source motions`);
      }
      result[slot] = sources[index];
    }
    return result;
  }

  function copyGrowth(bank, assigns, source = null) {
    const { motions } = splitBank(bank);
    const original = source === null ? motions : splitBank(source.bank).motions;
    return totalSize(replaceMotions(motions, original, assigns)) + 4 - bank.length;
  }

  function writeFixedBank(motions, bankSize, maxGrowth) {
    const motionBytes = totalSize(motions);
    const growth = motionBytes + 4 - bankSize;
    // CE's fixed row and RAM layout prohibit growth even if an allowance is supplied.
    const allowed = Math.min(0, maxGrowth);
    if (!Number.isSafeInteger(maxGrowth)) throw Error('maxGrowth must be an integer');
    if (growth > allowed) throw Error(`does not fit: bank grows by ${growth} bytes (allowed ${allowed})`);
    return joinBank(motions, new Uint8Array(bankSize - motionBytes));
  }

  // Checks a cross-bank copy and returns the source clips with variant cues muted.
  function crossSourceMotions(bank, indexes, source, target) {
    if (target === null) throw Error('cross-bank copy requires a target bank source');
    if (!equal(target.bank, bank)) throw Error('cross-bank copy: target bank differs from the bank being patched');
    const original = splitBank(source.bank).motions;
    const reasons = incompatibilities(target, source);
    for (const index of indexes) {
      const problem = motionProblem(target, source, original, index);
      if (problem) reasons.push(problem);
    }
    if (reasons.length) {
      throw Error(`incompatible bank ${source.label} -> ${target.label}: ${reasons.join('; ')}`);
    }
    return original.map(muteVariantCues);
  }

  function copyMotions(bank, assigns, { maxGrowth = 0, source = null, target = null } = {}) {
    const { motions } = splitBank(bank);
    const original = source === null ? motions : crossSourceMotions(bank, assigns.map(([, index]) => index), source, target);
    return writeFixedBank(replaceMotions(motions, original, assigns), bank.length, maxGrowth);
  }

  function applyAssignments(bank, steps, sources = new Map()) {
    let result = bank;
    let original;
    let target;
    for (const step of steps) {
      if (step.type === 'swap') {
        result = swapMotions(result, [[step.a, step.b]]);
      } else if (step.type === 'copy') {
        const assigns = [[step.slot, step.index]];
        if (step.source === null) {
          original ??= splitBank(bank).motions;
          const { motions } = splitBank(result);
          result = writeFixedBank(replaceMotions(motions, original, assigns), result.length, 0);
        } else {
          const source = sources.get(step.source);
          if (!source) throw Error(`unknown source bank: ${String(step.source)}`);
          // Null is reserved for the target; a map entry with the original bank
          // object also supplies the metadata when the target has its own key.
          target ??= sources.get(null) ?? [...sources.values()].find(entry => entry.bank === bank);
          if (!target || !equal(target.bank, bank)) throw Error('cross-bank assignment requires the original target bank source');
          result = copyMotions(result, assigns, { source, target: { ...target, bank: result } });
        }
      } else if (step.type === 'trim') {
        const { slot, index, start, end } = step;
        if (!Number.isInteger(start) || !Number.isInteger(end)) throw Error('trim needs whole frame numbers');
        let clips;
        if (step.source === null) {
          original ??= splitBank(bank).motions;
          clips = original;
        } else {
          const source = sources.get(step.source);
          if (!source) throw Error(`unknown source bank: ${String(step.source)}`);
          target ??= sources.get(null) ?? [...sources.values()].find(entry => entry.bank === bank);
          if (!target || !equal(target.bank, bank)) throw Error('cross-bank assignment requires the original target bank source');
          clips = crossSourceMotions(result, [index], source, { ...target, bank: result });
        }
        if (!inRange(index, clips.length)) throw Error(`invalid trim ${slot}<-${index} for ${clips.length} source motions`);
        const trimmed = trimMotion(clips[index], start, end, { recentre: step.recentre !== false });
        const { motions } = splitBank(result);
        result = writeFixedBank(replaceMotions(motions, [trimmed], [[slot, 0]]), result.length, 0);
      } else {
        throw Error(`unknown assignment type: ${String(step.type)}`);
      }
    }
    return result;
  }

  function directoryEntry(bytes, magic, index, kind) {
    const data = view(bytes);
    if (bytes.length < 4 || String.fromCharCode(...bytes.subarray(0, 4)) !== magic) {
      throw Error(kind === 'member' ? 'entry is not a DFS container' : 'archive is not a DF2 container');
    }
    if (bytes.length < 8) throw Error(`truncated ${magic} directory`);
    const count = data.getUint32(4, true);
    const headerEnd = 8 + 8 * count;
    if (headerEnd > bytes.length) throw Error(`truncated ${magic} directory`);
    if (!inRange(index, count)) throw Error(`${kind} ${index} is not in the ${magic} directory`);
    const offset = data.getUint32(8 + 8 * index, true);
    const size = data.getUint32(12 + 8 * index, true);
    if (offset < headerEnd || offset + size > bytes.length) throw Error(`${kind} ${index} is outside the ${magic} data range`);
    return { offset, size };
  }

  function requireSize(data, size) {
    if (data.length !== size) throw Error('member size changed');
  }

  function patchMember(container, member, data) {
    const { offset, size } = directoryEntry(container, 'DFS_', member, 'member');
    requireSize(data, size);
    const result = new Uint8Array(container);
    result.set(data, offset);
    return result;
  }

  function planPatches(bust2, edits) {
    const byRow = new Map();
    for (const { row, bank } of edits) {
      const previous = byRow.get(row);
      if (previous) {
        if (!equal(previous.bytes, bank)) throw Error(`conflicting edits for row ${row}`);
        continue;
      }
      const entry = directoryEntry(bust2, 'DF2_', row, 'row');
      const container = bust2.subarray(entry.offset, entry.offset + entry.size);
      const member = directoryEntry(container, 'DFS_', BANK_MEMBER, 'member');
      requireSize(bank, member.size);
      byRow.set(row, { row, offset: entry.offset + member.offset, bytes: bank });
    }
    const patches = [...byRow.values()].sort((a, b) => a.offset - b.offset || a.row - b.row);
    patchSpans(bust2, patches);
    return patches;
  }

  function patchSpans(bust2, patches) {
    const spans = [];
    let last;
    let end = 0;
    for (const patch of [...patches].sort((a, b) => a.offset - b.offset)) {
      const { offset, bytes } = patch;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset + bytes.length > bust2.length) {
        throw Error('patch is outside the archive');
      }
      if (offset < end) {
        // Different DF2 rows can reference the same physical DFS extent.
        if (offset === last.offset && equal(last.bytes, bytes)) continue;
        throw Error('archive patches overlap');
      }
      spans.push(patch);
      last = patch;
      end = offset + bytes.length;
    }
    return spans;
  }

  function applyPatches(bust2, patches) {
    const spans = patchSpans(bust2, patches);
    const result = new Uint8Array(bust2);
    for (const { offset, bytes } of spans) result.set(bytes, offset);
    return result;
  }

  function blobParts(bust2, patches) {
    const parts = [];
    let end = 0;
    for (const { offset, bytes } of patchSpans(bust2, patches)) {
      if (offset > end) parts.push(bust2.subarray(end, offset));
      parts.push(bytes);
      end = offset + bytes.length;
    }
    if (end < bust2.length) parts.push(bust2.subarray(end));
    return parts;
  }

  return {
    UNMAPPED_TRACK, splitBank, joinBank, motionHeader, skeletonOf, bankSource,
    incompatibilities, motionIncompatibility, copyWarnings, muteVariantCues,
    swapMotions, copyGrowth, copyMotions, applyAssignments,
    trimMotionBytes, trimMotion, estimateTrimmedSize, patchMember,
    planPatches, applyPatches, blobParts,
  };
});
