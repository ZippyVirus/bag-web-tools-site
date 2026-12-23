/* New CE web tooling. Lossless archive editing and TIM texture import. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2ArchiveEdit = api;
})(globalThis, function () {
  'use strict';

  const SECTOR_SIZE = 0x800;
  const MAX_U32 = 0xffffffff;
  const HEADER_SIZE = 8;
  const ENTRY_SIZE = 8;
  const dfsGaps = new WeakMap();

  function byteView(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array.');
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function roundUp(value, multiple) {
    return Math.ceil(value / multiple) * multiple;
  }

  function entryOffset(index) {
    return HEADER_SIZE + index * ENTRY_SIZE;
  }

  function readDirectory(bytes, magic) {
    const view = byteView(bytes);
    if (bytes.length < HEADER_SIZE ||
        String.fromCharCode(...bytes.subarray(0, 4)) !== magic) {
      throw Error(`Expected a ${magic} directory.`);
    }
    const count = view.getUint32(4, true);
    const tableEnd = entryOffset(count);
    if (tableEnd > bytes.length) throw Error(`Truncated ${magic} table.`);
    const rows = Array.from({ length: count }, (_, index) => {
      const entry = entryOffset(index);
      const offset = view.getUint32(entry, true);
      const size = view.getUint32(entry + 4, true);
      if (magic === 'DF2_' && offset === 0 && size === 0) return { index, offset, size };
      if (offset < tableEnd || offset + size > bytes.length) {
        throw Error(`${magic} entry ${index} is outside its data range.`);
      }
      return { index, offset, size };
    });
    return { rows, tableEnd };
  }

  function readToc(bust2U8) {
    const { rows, tableEnd } = readDirectory(bust2U8, 'DF2_');
    const byOffset = new Map();
    for (const { index, offset, size } of rows) {
      if (offset === 0) continue; // Unused slots have no physical extent.
      if (!byOffset.has(offset)) byOffset.set(offset, { indices: [], size: 0 });
      const extent = byOffset.get(offset);
      extent.indices.push(index);
      extent.size = Math.max(extent.size, size);
    }
    const offsets = [...byOffset.keys()].sort((a, b) => a - b);
    const sharedOffsets = new Map();
    let previousEnd = tableEnd;
    for (const offset of offsets) {
      const { indices, size } = byOffset.get(offset);
      if (offset < previousEnd) throw Error(`Overlapping DF2_ extent at offset ${offset}.`);
      previousEnd = offset + size;
      if (indices.length > 1) sharedOffsets.set(offset, indices);
    }
    return { rows, dataStart: offsets[0] ?? tableEnd, sharedOffsets };
  }

  function requireIndex(index, count, label) {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new RangeError(`Invalid ${label}: ${index}.`);
    }
  }

  function extentView(bytes, { offset, size }) {
    return bytes.subarray(offset, offset + size);
  }

  function rowBytes(bust2U8, index) {
    const { rows } = readToc(bust2U8);
    requireIndex(index, rows.length, 'archive row');
    return extentView(bust2U8, rows[index]);
  }

  function parseDfs(u8) {
    const { rows, tableEnd } = readDirectory(u8, 'DFS_');
    const children = [];
    const offsets = [];
    const sizes = [];
    const align = [];
    const gaps = [];
    let end = tableEnd;
    for (const row of rows) {
      if (row.offset < end) throw Error(`DFS_ member ${row.index} overlaps an earlier member.`);
      gaps.push(u8.subarray(end, row.offset));
      children.push(extentView(u8, row));
      offsets.push(row.offset);
      sizes.push(row.size);
      align.push([16, 8, 4, 2, 1].find(value => row.offset % value === 0));
      end = row.offset + row.size;
    }
    const layout = {
      count: rows.length, children, offsets, sizes, align,
      headerPad: gaps[0] ?? u8.subarray(tableEnd, tableEnd),
      tailPad: u8.subarray(end)
    };
    // Preserve the contents of inter-member gaps without changing the public layout shape.
    dfsGaps.set(layout, gaps);
    return layout;
  }

  function buildDfs(children, layout) {
    const count = children.length;
    if (layout && layout.count !== count) throw Error('DFS_ member count does not match the layout.');
    const tableEnd = entryOffset(count);
    const offsets = [];
    const gapStarts = [];
    let end = tableEnd;
    let oldEnd = tableEnd;
    for (let index = 0; index < count; index++) {
      const child = children[index];
      byteView(child);
      gapStarts.push(end);
      let offset = end;
      if (layout) {
        // Keep at least the original gap. Class 4, for example, means 4 mod 8,
        // so a minimum of 25 advances to 28 while a minimum of 32 advances to 36.
        const minimum = end + layout.offsets[index] - oldEnd;
        const alignment = layout.align[index];
        offset = alignment === 16 ? roundUp(minimum, 16)
          : roundUp(minimum - alignment, alignment * 2) + alignment;
        oldEnd = layout.offsets[index] + layout.sizes[index];
      }
      if (offset > MAX_U32 || child.length > MAX_U32) throw Error('DFS_ entry exceeds 32 bits.');
      offsets.push(offset);
      end = offset + child.length;
    }
    const length = layout ? end + layout.tailPad.length : roundUp(end, 4);
    if (length > MAX_U32) throw Error('DFS_ package exceeds 32 bits.');
    const out = new Uint8Array(length);
    const view = byteView(out);
    out.set([68, 70, 83, 95]); // DFS_
    view.setUint32(4, count, true);
    const gaps = layout && dfsGaps.get(layout);
    for (let index = 0; index < count; index++) {
      const child = children[index];
      const offset = offsets[index];
      const entry = entryOffset(index);
      view.setUint32(entry, offset, true);
      view.setUint32(entry + 4, child.length, true);
      const gap = index === 0 ? layout?.headerPad : gaps?.[index];
      if (gap) out.set(gap, gapStarts[index]);
      out.set(child, offset);
    }
    if (layout) out.set(layout.tailPad, end);
    return out;
  }

  function replaceMember(rowU8, memberIndex, dataU8) {
    const layout = parseDfs(rowU8);
    requireIndex(memberIndex, layout.count, 'DFS_ member');
    const children = layout.children.slice();
    children[memberIndex] = dataU8;
    return buildDfs(children, layout);
  }

  function sameBytes(a, b) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }

  function planImport(bust2U8, ops) {
    const { rows, sharedOffsets } = readToc(bust2U8);
    const updates = new Map();
    for (const { row, member, bytes } of ops) {
      requireIndex(row, rows.length, 'archive row');
      byteView(bytes);
      const current = updates.get(row) ?? extentView(bust2U8, rows[row]);
      updates.set(row, member === null ? bytes : replaceMember(current, member, bytes));
    }

    const offsets = [...new Set(rows.map(row => row.offset))].filter(Boolean).sort((a, b) => a - b);
    const rooms = new Map(offsets.map((offset, index) =>
      [offset, (offsets[index + 1] ?? bust2U8.length) - offset]));
    const changed = [];
    const warnings = [];
    let newLength = bust2U8.length;
    for (const [row, bytes] of updates) {
      const original = rows[row];
      if (sameBytes(bytes, extentView(bust2U8, original))) continue;
      const { offset: oldOffset, size: oldSize } = original;
      const newSize = bytes.length;
      const shared = sharedOffsets.get(oldOffset);
      const inPlace = !shared && newSize <= rooms.get(oldOffset);
      const newOffset = inPlace ? oldOffset : roundUp(newLength, SECTOR_SIZE);
      if (newOffset > MAX_U32 || newSize > MAX_U32) throw Error('DF2_ entry exceeds 32 bits.');
      if (!inPlace) newLength = roundUp(newOffset + Math.max(1, newSize), SECTOR_SIZE);
      if (shared) {
        const others = shared.filter(index => index !== row);
        warnings.push(`Row ${row} shares its original offset with rows ${others.join(', ')}; those rows stay unchanged.`);
      }
      changed.push({
        row, oldOffset, oldSize, newOffset, newSize,
        placement: inPlace ? 'in-place' : 'appended', bytes
      });
    }
    return { rows: changed, newLength, growth: newLength - bust2U8.length, warnings };
  }

  function blobParts(bust2U8, plan) {
    if (!plan.rows.length) return [bust2U8];
    const count = byteView(bust2U8).getUint32(4, true);
    const header = new Uint8Array(bust2U8.subarray(0, entryOffset(count)));
    const view = byteView(header);
    const writes = [...plan.rows].sort((a, b) => a.newOffset - b.newOffset);
    const parts = [header];
    let end = header.length;
    for (const { row, newOffset, newSize, bytes } of writes) {
      const entry = entryOffset(row);
      view.setUint32(entry, newOffset, true);
      view.setUint32(entry + 4, newSize, true);
      const oldEnd = Math.min(newOffset, bust2U8.length);
      if (oldEnd > end) parts.push(bust2U8.subarray(end, oldEnd));
      const gap = newOffset - Math.max(end, oldEnd);
      if (gap > 0) parts.push(new Uint8Array(gap));
      if (newSize) parts.push(bytes);
      end = newOffset + newSize;
    }
    if (end < bust2U8.length) parts.push(bust2U8.subarray(end));
    end = Math.max(end, bust2U8.length);
    if (end < plan.newLength) parts.push(new Uint8Array(plan.newLength - end));
    return parts;
  }

  function applyPlan(bust2U8, plan) {
    const parts = blobParts(bust2U8, plan);
    const out = new Uint8Array(plan.newLength);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  function timLayout(bytes) {
    const view = byteView(bytes);
    if (bytes.length < 20 || view.getUint32(0, true) !== 0x10) throw Error('Invalid TIM header.');
    const flags = view.getUint32(4, true);
    if (flags !== 8 && flags !== 9) throw Error('Expected an indexed 4-bit or 8-bit TIM with a CLUT.');
    const capacity = flags === 8 ? 16 : 256;
    const clutWidth = view.getUint16(16, true);
    const clutHeight = view.getUint16(18, true);
    const image = 8 + view.getUint32(8, true);
    if (!clutWidth || !clutHeight || 20 + clutWidth * clutHeight * 2 > image ||
        image + 12 > bytes.length) {
      throw Error('Invalid TIM CLUT block.');
    }
    const widthWords = view.getUint16(image + 8, true);
    const height = view.getUint16(image + 10, true);
    const imageSize = view.getUint32(image, true);
    const pixelCount = widthWords * height * (flags === 8 ? 4 : 2);
    const required = 12 + widthWords * height * 2;
    // Some game TIMs include CLUT bytes in the declared image length. The VRAM
    // rectangle determines the actual pixel payload; preserve the declaration.
    if ((widthWords === 0) !== (height === 0) || required > imageSize ||
        image + required > bytes.length) {
      throw Error('Invalid TIM image block.');
    }
    return { capacity, clutWidth, clutHeight, pixelsAt: image + 12, pixelCount };
  }

  const RGB555 = 0x7fff;
  const STP = 0x8000;

  function channel(colour, shift) {
    return (colour >>> shift) & 31;
  }

  function colourDistance(a, b) {
    return (channel(a, 0) - channel(b, 0)) ** 2 +
      (channel(a, 5) - channel(b, 5)) ** 2 +
      (channel(a, 10) - channel(b, 10)) ** 2;
  }

  function rgb555(rgba, index) {
    return Math.round(rgba[index] * 31 / 255) |
      (Math.round(rgba[index + 1] * 31 / 255) << 5) |
      (Math.round(rgba[index + 2] * 31 / 255) << 10);
  }

  function measureBox(colours) {
    let population = 0;
    const low = [31, 31, 31];
    const high = [0, 0, 0];
    for (const { value, count } of colours) {
      population += count;
      for (let axis = 0; axis < 3; axis++) {
        const component = channel(value, axis * 5);
        low[axis] = Math.min(low[axis], component);
        high[axis] = Math.max(high[axis], component);
      }
    }
    const spans = high.map((max, axis) => max - low[axis]);
    const span = Math.max(...spans);
    return { colours, population, span, shift: spans.indexOf(span) * 5 };
  }

  function medianCut(colours, limit) {
    if (colours.length <= limit) return colours.map(({ value }) => value);
    if (!limit) return [];
    const boxes = [measureBox(colours)];
    while (boxes.length < limit) {
      let largest = 0;
      for (let i = 1; i < boxes.length; i++) {
        const box = boxes[i];
        const best = boxes[largest];
        if (box.span > best.span || (box.span === best.span && box.population > best.population)) {
          largest = i;
        }
      }
      const { colours: sorted, population, shift } = boxes[largest];
      sorted.sort((a, b) => channel(a.value, shift) - channel(b.value, shift) || a.value - b.value);
      let split = 0;
      let left = 0;
      do {
        left += sorted[split++].count;
      } while (split < sorted.length - 1 && left * 2 < population);
      boxes.splice(largest, 1, measureBox(sorted.slice(0, split)), measureBox(sorted.slice(split)));
    }
    return boxes.map(({ colours: group, population }) => {
      const sum = [0, 0, 0];
      for (const { value, count } of group) {
        for (let axis = 0; axis < 3; axis++) sum[axis] += channel(value, axis * 5) * count;
      }
      return Math.round(sum[0] / population) | (Math.round(sum[1] / population) << 5) |
        (Math.round(sum[2] / population) << 10);
    });
  }

  function rebuildPalette(palette, rgba, threshold, keepStp) {
    const histogram = new Uint32Array(RGB555 + 1);
    let hasTransparentPixel = false;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < threshold) hasTransparentPixel = true;
      else histogram[rgb555(rgba, i)]++;
    }
    const colours = [];
    histogram.forEach((count, value) => { if (count) colours.push({ value, count }); });
    const reserved = palette[0] === 0 || hasTransparentPixel ? 1 : 0;
    const reduced = medianCut(colours, palette.length - reserved);
    const active = new Uint8Array(palette.length);
    if (reserved) {
      palette[0] = 0;
      active[0] = 1;
    }
    reduced.forEach((colour, i) => {
      const index = i + reserved;
      const stp = keepStp ? palette[index] & STP : 0;
      // Zero is the GPU's transparent texel; visible black must use bit 15.
      palette[index] = (colour | stp) || STP;
      active[index] = 1;
    });
    return active;
  }

  function encodeTim(rgbaU8, templateTim, {
    mode = 'keep-palette', clutRow = 0, transparentAlpha = 128, keepStp = true
  } = {}) {
    const { capacity, clutWidth, clutHeight, pixelsAt, pixelCount } = timLayout(templateTim);
    if (!(rgbaU8 instanceof Uint8Array || rgbaU8 instanceof Uint8ClampedArray) ||
        rgbaU8.length !== pixelCount * 4) {
      throw Error('RGBA data must match the TIM template dimensions.');
    }
    if (mode !== 'keep-palette' && mode !== 'new-palette') throw Error(`Invalid TIM encoding mode: ${mode}.`);
    requireIndex(clutRow, clutHeight, 'TIM CLUT row');
    if (!Number.isFinite(transparentAlpha) || transparentAlpha < 0 || transparentAlpha > 255) {
      throw new RangeError('TIM transparency threshold must be between 0 and 255.');
    }

    const bytes = new Uint8Array(templateTim);
    const view = byteView(bytes);
    const clutAt = 20 + clutRow * clutWidth * 2;
    const palette = Uint16Array.from({ length: Math.min(capacity, clutWidth) },
      (_, i) => view.getUint16(clutAt + i * 2, true));
    const active = mode === 'new-palette'
      ? rebuildPalette(palette, rgbaU8, transparentAlpha, keepStp)
      : new Uint8Array(palette.length).fill(1);
    if (mode === 'new-palette') {
      palette.forEach((value, i) => view.setUint16(clutAt + i * 2, value, true));
    }
    const transparent = palette.findIndex((value, i) => active[i] && value === 0);
    const visible = [...palette.keys()].filter(i => active[i] && palette[i] !== 0);
    const cache = new Int16Array(RGB555 + 1).fill(-1);
    const used = new Set();
    let unmatched = 0;
    let maxErrorSquared = 0;
    for (let pixel = 0; pixel < pixelCount; pixel++) {
      const rgbaIndex = pixel * 4;
      const packed = capacity === 16;
      const at = pixelsAt + (packed ? Math.floor(pixel / 2) : pixel);
      const shift = packed ? (pixel % 2) * 4 : 0;
      const original = (templateTim[at] >>> shift) & (capacity - 1);
      const isTransparent = rgbaU8[rgbaIndex + 3] < transparentAlpha;
      let index = transparent;
      if (isTransparent && transparent >= 0) {
        if (active[original] && palette[original] === 0) index = original;
      } else {
        const colour = rgb555(rgbaU8, rgbaIndex);
        index = cache[colour];
        if (index < 0) {
          let best = Infinity;
          index = Math.max(0, transparent);
          for (const candidate of visible) {
            const distance = colourDistance(colour, palette[candidate]);
            if (distance < best) {
              index = candidate;
              best = distance;
            }
          }
          cache[colour] = index;
        }
        // Retain the original index on a tie, preserving duplicates and their STP variants.
        if (active[original] && palette[original] !== 0 &&
            colourDistance(colour, palette[original]) === colourDistance(colour, palette[index])) {
          index = original;
        }
        const error = colourDistance(colour, palette[index]);
        if (error || isTransparent || palette[index] === 0) unmatched++;
        maxErrorSquared = Math.max(maxErrorSquared, error);
      }
      used.add(index);
      const mask = (capacity - 1) << shift;
      bytes[at] = (bytes[at] & ~mask) | (index << shift);
    }
    return {
      bytes,
      report: { colours: new Set([...used].map(index => palette[index])).size,
        unmatched, maxError: Math.sqrt(maxErrorSquared) }
    };
  }

  function rgbaFromImage(image) {
    const { width, height, data } = image;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw Error('Expected a nonempty image.');
    }
    if (data instanceof Uint8ClampedArray && data.length === width * height * 4) {
      return { rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height };
    }
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height)
      : typeof document !== 'undefined' ? document.createElement('canvas') : null;
    if (!canvas) throw Error('A browser canvas is required to read this image.');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw Error('Could not create a 2D image canvas.');
    context.drawImage(image, 0, 0);
    return rgbaFromImage(context.getImageData(0, 0, width, height));
  }

  return {
    readToc, rowBytes, parseDfs, buildDfs, replaceMember, planImport, applyPlan, blobParts,
    encodeTim, rgbaFromImage
  };
});
