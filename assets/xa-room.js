/*
 * XA room planner and sector builder for Bust a Groove 2 (retail and Community Edition).
 *
 * Pure JS, no DOM. Works in Node (CommonJS) and browsers (global XaRoom).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./disc-image.js'),
      require('./song-disc.js')
    );
  } else {
    root.XaRoom = factory(root.DiscImage, root.SongDisc);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DiscImage, SongDisc) {
  'use strict';

  const SECTOR_SIZE = DiscImage.SECTOR_SIZE;
  const XA_BODY_SIZE = 2336;
  const FORM2_BODY_LEN = 2324;
  const SUBHEADER_OFF = 16;
  const DATA_OFF = 24;
  const MAX_CHUNK_SECTORS = Math.floor((4 * 1024 * 1024) / SECTOR_SIZE);

  const SUBMODE_MEDIA_MASK = 0x0E;
  const SUBMODE_AUDIO_FORM2 = 0x24;
  const SUBMODE_AUDIO = 0x64;
  const SUBMODE_AUDIO_EOF = 0xE4;
  const SUBMODE_EOF = 0x80;

  const DEFAULT_MAX_SECTORS = 9375;

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/;\d+$/, '').toUpperCase();
  }

  function rangesOverlap(aStart, aLen, bStart, bLen) {
    if (aLen === 0 || bLen === 0) return false;
    return aStart < bStart + bLen && bStart < aStart + aLen;
  }

  async function readSourceBytes(source, start, end) {
    if (source instanceof Uint8Array) {
      return source.subarray(start, end);
    }
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  function findDiscFile(image, path) {
    const norm = normalizePath(path);
    const byPath = image._internal && image._internal.filesByPath;
    if (byPath && byPath.has(norm)) {
      return byPath.get(norm);
    }
    if (Array.isArray(image.files)) {
      return image.files.find((f) => normalizePath(f.path) === norm) || null;
    }
    return null;
  }

  function makeHeader16(lba) {
    const hdr = new Uint8Array(16);
    hdr[0] = 0x00;
    for (let i = 1; i <= 10; i++) hdr[i] = 0xFF;
    hdr[11] = 0x00;
    const bcd = DiscImage.lbaToBcd(lba);
    hdr[12] = bcd[0];
    hdr[13] = bcd[1];
    hdr[14] = bcd[2];
    hdr[15] = 0x02;
    return hdr;
  }

  // Mode 2 Form 1 ECC does not depend on header bytes 12..15, so a cached template per
  // (fileNumber, eof) only needs its 3 BCD address bytes patched for each sector.
  function createFillerMaker() {
    const cache = new Map();
    return function makeFiller(fileNumber, lba, isEof) {
      const key = (fileNumber << 1) | (isEof ? 1 : 0);
      let tpl = cache.get(key);
      if (!tpl) {
        tpl = DiscImage.encodeForm1(0, [fileNumber, 0, isEof ? SUBMODE_EOF : 0x00, 0], null);
        cache.set(key, tpl);
      }
      const sec = tpl.slice();
      const bcd = DiscImage.lbaToBcd(lba);
      sec[12] = bcd[0];
      sec[13] = bcd[1];
      sec[14] = bcd[2];
      return sec;
    };
  }

  async function readLayout(image, options) {
    if (!image || !image._internal || !image._internal.source) {
      throw new TypeError('Invalid disc image handle. Pass the object returned by DiscImage.open().');
    }
    const opts = options || {};
    const exe = opts.exe || null;
    const ce = !!(exe && SongDisc.isCeExe(exe));

    let map = null;
    let fileCount = 4;
    if (ce) {
      const tm = SongDisc.ceTrackMap(exe);
      map = tm.map;
      fileCount = tm.fileCount;
    }

    const source = image._internal.source;
    const files = [];
    const seenLbas = new Set();

    for (let fileIndex = 0; fileIndex < fileCount; fileIndex++) {
      const path = ce ? SongDisc.ceXaPath(fileIndex) : SongDisc.xaPath(fileIndex * 8);
      const entry = findDiscFile(image, path);
      if (!entry) continue;

      // Alias file names sharing one extent become a single node.
      if (seenLbas.has(entry.lba)) continue;
      seenLbas.add(entry.lba);

      const norm = normalizePath(entry.path);
      const sharedWith = [];
      for (const other of image.files) {
        if (normalizePath(other.path) === norm) continue;
        if (rangesOverlap(entry.lba, entry.sectors, other.lba, other.sectors)) {
          sharedWith.push(other.path);
        }
      }

      const audio = new Int32Array(8);
      const slot = new Int32Array(8);
      const seenSlot = new Uint8Array(8);
      const consistentSlot = new Uint8Array(8).fill(1);
      const contiguous = new Uint8Array(8).fill(1);
      const slotChannels = Array.from({ length: 8 }, () => new Set());
      const slotOtherMedia = new Uint8Array(8);
      const slotFree = new Int32Array(8);
      for (let c = 0; c < 8; c++) slot[c] = c;

      for (let at = 0; at < entry.sectors; at += MAX_CHUNK_SECTORS) {
        const batch = Math.min(entry.sectors - at, MAX_CHUNK_SECTORS);
        const raw = await readSourceBytes(
          source,
          (entry.lba + at) * SECTOR_SIZE,
          (entry.lba + at + batch) * SECTOR_SIZE
        );
        for (let i = 0; i < batch; i++) {
          const base = i * SECTOR_SIZE;
          const ch = raw[base + SUBHEADER_OFF + 1];
          const sm = raw[base + SUBHEADER_OFF + 2];
          const idx = at + i;
          const row = idx >> 3;
          const slotMod = idx & 7;
          const isAudio = (sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2;

          if (isAudio && ch < 8) {
            slotChannels[slotMod].add(ch);
            if (!seenSlot[ch]) {
              seenSlot[ch] = 1;
              slot[ch] = slotMod;
            } else if (slot[ch] !== slotMod) {
              consistentSlot[ch] = 0;
            }
            if (row !== audio[ch]) {
              contiguous[ch] = 0;
            }
            audio[ch]++;
          } else if ((sm & SUBMODE_MEDIA_MASK) !== 0) {
            slotOtherMedia[slotMod] = 1;
          } else if ((sm & SUBMODE_EOF) === 0) {
            slotFree[slotMod]++;
          }
        }
      }

      const rows = Math.floor(entry.sectors / 8);
      const aligned = (entry.sectors % 8) === 0;
      const isShared = sharedWith.length > 0;
      const fileNumber = ce ? ((fileIndex & 1) ? 9 : 1) : 1;
      const columns = new Array(8);
      for (let c = 0; c < 8; c++) {
        const s = slot[c];
        // regular: writing rows of this column by position cannot touch another track.
        const regular = aligned &&
          audio[c] > 0 &&
          consistentSlot[c] === 1 &&
          contiguous[c] === 1 &&
          slotChannels[s].size === 1 &&
          slotOtherMedia[s] === 0;
        // room: the sectors this track can use without changing the file's size.
        columns[c] = { audio: audio[c], slot: s, room: audio[c] + slotFree[s], regular, movable: regular && !isShared };
      }

      files.push({
        index: fileIndex,
        path: entry.path,
        lba: entry.lba,
        sectors: entry.sectors,
        rows,
        fileNumber,
        sharedWith,
        columns,
      });
    }

    return { ce, files, map };
  }

  function growCost(n, curRows, guardRows) {
    if (n + 1 <= curRows) return 0;
    return 8 * (n + 1 + guardRows - curRows);
  }

  function isBetter(gA, mA, fA, gB, mB, fB) {
    if (gA !== gB) return gA < gB;
    if (mA !== mB) return mA < mB;
    return fA < fB;
  }

  function plan(layout, wants, options) {
    if (!layout || !Array.isArray(layout.files)) {
      throw new TypeError('Invalid layout object.');
    }
    if (!Array.isArray(wants)) {
      throw new TypeError('wants must be an array.');
    }
    const opts = options || {};
    const guardRows = opts.guardRows === undefined || opts.guardRows === null ? 0 : opts.guardRows;
    if (!Number.isInteger(guardRows) || guardRows < 0) {
      throw new RangeError('guardRows must be a non-negative integer.');
    }

    const fileByIndex = new Map();
    const aliasToIndex = new Map();
    for (const f of layout.files) {
      fileByIndex.set(f.index, f);
      if (Array.isArray(f.sharedWith)) {
        for (const p of f.sharedWith) {
          aliasToIndex.set(normalizePath(p), f.index);
        }
      }
    }

    function resolveFileIndex(rawIndex) {
      if (fileByIndex.has(rawIndex)) return rawIndex;
      if (layout.ce && rawIndex >= 0 && rawIndex <= 27) {
        const mapped = aliasToIndex.get(normalizePath(SongDisc.ceXaPath(rawIndex)));
        if (mapped !== undefined) return mapped;
      }
      return -1;
    }

    const curRows = new Map();
    const cols = new Map();
    for (const f of layout.files) {
      curRows.set(f.index, f.rows);
      const arr = new Array(8);
      for (let c = 0; c < 8; c++) {
        arr[c] = {
          vacant: false,
          origPhysical: (f.index << 3) | c,
          length: f.columns[c].audio,
          movable: !!f.columns[c].movable,
          wantedTrack: null,
        };
      }
      cols.set(f.index, arr);
    }

    const seenTracks = new Set();
    const seenPhysical = new Set();
    const movableWants = [];
    const fixedWants = [];

    for (const w of wants) {
      if (!w || !Number.isInteger(w.track) || w.track < 0) {
        throw new RangeError('Each want must have a non-negative integer track.');
      }
      if (!Number.isInteger(w.sectors) || w.sectors < 1) {
        throw new RangeError('Each want must have a positive integer sectors count.');
      }
      if (seenTracks.has(w.track)) {
        throw new Error(`Track ${w.track} appears more than once in wants.`);
      }
      seenTracks.add(w.track);

      let origPhysical;
      if (layout.ce) {
        if (!layout.map || w.track >= layout.map.length) {
          throw new RangeError(`Track ${w.track} is outside the CE track map.`);
        }
        origPhysical = layout.map[w.track];
      } else {
        origPhysical = w.track;
      }

      if (seenPhysical.has(origPhysical)) {
        throw new Error(`Multiple wants map to the same physical track (${origPhysical}).`);
      }
      seenPhysical.add(origPhysical);

      const origFile = resolveFileIndex(origPhysical >> 3);
      const origChannel = origPhysical & 7;
      if (origFile < 0) {
        throw new Error(`XA file for track ${w.track} was not found in layout.`);
      }

      const item = {
        track: w.track,
        sectors: w.sectors,
        origPhysical,
        origFile,
        origChannel,
      };
      const origCol = cols.get(origFile)[origChannel];
      if (layout.ce && origCol.movable) {
        movableWants.push(item);
      } else {
        fixedWants.push(item);
      }
    }

    // Fixed tracks (retail or non-movable columns) stay in their own column. Longest first, so a file grows once.
    fixedWants.sort((a, b) => (b.sectors - a.sectors) || (a.track - b.track));
    for (const w of fixedWants) {
      if (fileByIndex.get(w.origFile).columns[w.origChannel].regular === false) {
        throw new Error(`Track ${w.track} has an unusual layout on this disc and cannot be replaced with longer audio.`);
      }
      const col = cols.get(w.origFile)[w.origChannel];
      col.length = w.sectors;
      col.wantedTrack = w.track;
      if (w.sectors + 1 > curRows.get(w.origFile)) {
        curRows.set(w.origFile, w.sectors + 1 + guardRows);
      }
    }

    // Step 1: take all movable wanted tracks out of their columns (now vacant).
    for (const w of movableWants) {
      cols.get(w.origFile)[w.origChannel] = {
        vacant: true,
        origPhysical: null,
        length: 0,
        movable: false,
        wantedTrack: null,
      };
    }

    // Insert longest first (ties: lower track).
    movableWants.sort((a, b) => (b.sectors - a.sectors) || (a.track - b.track));

    function firstVacant(fileIdx) {
      const arr = cols.get(fileIdx);
      for (let c = 0; c < 8; c++) {
        if (arr[c].vacant) return c;
      }
      return -1;
    }

    function shortestMovable(fileIdx) {
      const arr = cols.get(fileIdx);
      let bestC = -1;
      let bestLen = Infinity;
      for (let c = 0; c < 8; c++) {
        const col = arr[c];
        if (!col.vacant && col.movable && col.length < bestLen) {
          bestLen = col.length;
          bestC = c;
        }
      }
      return bestC === -1 ? null : { channel: bestC, col: arr[bestC] };
    }

    // Step 2: shortest path over files for each wanted track.
    for (const w of movableWants) {
      const ownCol = cols.get(w.origFile)[w.origChannel];
      if (ownCol.vacant && growCost(w.sectors, curRows.get(w.origFile), guardRows) === 0) {
        cols.get(w.origFile)[w.origChannel] = {
          vacant: false,
          origPhysical: w.origPhysical,
          length: w.sectors,
          movable: true,
          wantedTrack: w.track,
        };
        continue;
      }

      const dist = new Map();
      const visited = new Set();
      let bestEnd = { growth: Infinity, moves: Infinity, lastFile: Infinity, prev: null };

      for (const f of layout.files) {
        const gCost = growCost(w.sectors, curRows.get(f.index), guardRows);
        if (firstVacant(f.index) !== -1) {
          const mCost = (f.index === w.origFile && ownCol.vacant) ? 0 : 1;
          if (isBetter(gCost, mCost, f.index, bestEnd.growth, bestEnd.moves, bestEnd.lastFile)) {
            bestEnd = { growth: gCost, moves: mCost, lastFile: f.index, prev: null };
          }
        } else if (shortestMovable(f.index) !== null) {
          dist.set(f.index, { growth: gCost, moves: 1, prev: null });
        }
      }

      while (true) {
        let u = -1;
        let uDist = null;
        for (const [idx, d] of dist.entries()) {
          if (visited.has(idx)) continue;
          if (!uDist || isBetter(d.growth, d.moves, idx, uDist.growth, uDist.moves, u)) {
            u = idx;
            uDist = d;
          }
        }
        if (u === -1) break;
        if (uDist.growth > bestEnd.growth || (uDist.growth === bestEnd.growth && uDist.moves >= bestEnd.moves)) {
          break;
        }
        visited.add(u);

        const sm = shortestMovable(u);
        for (const v of layout.files) {
          if (v.index === u) continue;
          const gCost = uDist.growth + growCost(sm.col.length, curRows.get(v.index), guardRows);
          const mCost = uDist.moves + 1;
          if (firstVacant(v.index) !== -1) {
            if (isBetter(gCost, mCost, v.index, bestEnd.growth, bestEnd.moves, bestEnd.lastFile)) {
              bestEnd = { growth: gCost, moves: mCost, lastFile: v.index, prev: u };
            }
          } else if (!visited.has(v.index) && shortestMovable(v.index) !== null) {
            const cur = dist.get(v.index);
            if (!cur || isBetter(gCost, mCost, u, cur.growth, cur.moves, cur.prev === null ? -1 : cur.prev)) {
              dist.set(v.index, { growth: gCost, moves: mCost, prev: u });
            }
          }
        }
      }

      // Reconstruct file path [f_0, f_1, ..., f_k].
      const path = [];
      let curNode = bestEnd.prev;
      path.push(bestEnd.lastFile);
      while (curNode !== null) {
        path.push(curNode);
        curNode = dist.get(curNode).prev;
      }
      path.reverse();

      const k = path.length - 1;
      const displaced = new Array(k);
      const channels = new Array(k + 1);
      for (let i = 0; i < k; i++) {
        const sm = shortestMovable(path[i]);
        displaced[i] = sm.col;
        channels[i] = sm.channel;
      }
      channels[k] = (k === 0 && path[0] === w.origFile && ownCol.vacant)
        ? w.origChannel
        : firstVacant(path[k]);

      // Apply the path to the working columns and row counts.
      cols.get(path[0])[channels[0]] = {
        vacant: false,
        origPhysical: w.origPhysical,
        length: w.sectors,
        movable: true,
        wantedTrack: w.track,
      };
      if (w.sectors + 1 > curRows.get(path[0])) {
        curRows.set(path[0], w.sectors + 1 + guardRows);
      }
      for (let i = 1; i <= k; i++) {
        const d = displaced[i - 1];
        cols.get(path[i])[channels[i]] = d;
        if (d.length + 1 > curRows.get(path[i])) {
          curRows.set(path[i], d.length + 1 + guardRows);
        }
      }
    }

    const rows = new Map();
    let growthSectors = 0;
    for (const f of layout.files) {
      const r = curRows.get(f.index);
      if (r > f.rows) {
        rows.set(f.index, r);
        growthSectors += (r - f.rows) * 8;
      }
    }

    const assignments = [];
    const physMove = new Map();
    for (const f of layout.files) {
      const arr = cols.get(f.index);
      for (let c = 0; c < 8; c++) {
        const col = arr[c];
        const phys = (f.index << 3) | c;
        if (!col.vacant && (col.wantedTrack !== null || col.origPhysical !== phys)) {
          assignments.push({
            fileIndex: f.index,
            channel: c,
            physical: phys,
            fromPhysical: col.origPhysical,
            fromFileIndex: col.origPhysical >> 3,
            fromChannel: col.origPhysical & 7,
            track: col.wantedTrack,
            sectors: col.length,
          });
          if (col.origPhysical !== phys) {
            physMove.set(col.origPhysical, phys);
          }
        }
      }
    }

    // Compute mapChanges from the original map in one step.
    const mapChanges = new Map();
    if (layout.ce && layout.map) {
      for (let t = 0; t < layout.map.length; t++) {
        const orig = layout.map[t];
        const dest = physMove.get(orig);
        if (dest !== undefined && dest !== orig) {
          mapChanges.set(t, dest);
        }
      }
    }

    return { assignments, rows, growthSectors, mapChanges };
  }

  // The column a track plays from, or null when its file is not on the disc.
  function column(layout, track) {
    const physical = layout.ce ? layout.map[track] : track;
    const index = physical >> 3;
    const path = layout.ce ? normalizePath(SongDisc.ceXaPath(index)) : '';
    const file = layout.files.find((f) => f.index === index) ||
      layout.files.find((f) => f.sharedWith.some((p) => normalizePath(p) === path));
    return file ? file.columns[physical & 7] : null;
  }

  function maxSectors(layout, track, freeSectors, options) {
    const opts = options || {};
    const cap = opts.maxSectors === undefined || opts.maxSectors === null
      ? DEFAULT_MAX_SECTORS
      : opts.maxSectors;
    if (!Number.isInteger(cap) || cap < 0) {
      throw new RangeError('maxSectors option must be a non-negative integer.');
    }
    const free = Math.max(0, Math.floor(freeSectors || 0));

    let lo = 0;
    let hi = cap;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      const res = plan(layout, [{ track, sectors: mid }], opts);
      if (res.growthSectors <= free) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  }

  async function build(image, layout, planResult, audio) {
    if (!image || !image._internal || !image._internal.source) {
      throw new TypeError('Invalid disc image handle. Pass the object returned by DiscImage.open().');
    }
    if (!layout || !Array.isArray(layout.files)) {
      throw new TypeError('Invalid layout object.');
    }
    if (!planResult || !Array.isArray(planResult.assignments) || !(planResult.rows instanceof Map)) {
      throw new TypeError('Invalid plan object.');
    }

    const source = image._internal.source;
    const fileByIndex = new Map();
    for (const f of layout.files) {
      fileByIndex.set(f.index, f);
    }

    const grow = new Map();
    for (const [fileIndex, newRows] of planResult.rows.entries()) {
      const f = fileByIndex.get(fileIndex);
      if (!f) throw new Error(`File index ${fileIndex} not found in layout.`);
      grow.set(f.path, { sectors: newRows * 8 });
    }

    const sectorPatches = new Map();
    function getPatchMap(path) {
      let m = sectorPatches.get(path);
      if (!m) {
        m = new Map();
        sectorPatches.set(path, m);
      }
      return m;
    }

    const makeFiller = createFillerMaker();

    function targetRowsFor(f) {
      return planResult.rows.has(f.index) ? planResult.rows.get(f.index) : f.rows;
    }

    function fillColumnTail(f, slot, startRow, totalRows, patchMap) {
      const lastIdx = totalRows * 8 - 1;
      for (let row = startRow; row < totalRows; row++) {
        const idx = row * 8 + slot;
        patchMap.set(idx, makeFiller(f.fileNumber, f.lba + idx, idx === lastIdx));
      }
    }

    // Separate new audio writes from displaced tracks that must be copied from the original disc.
    const displacedBySource = new Map();

    for (const a of planResult.assignments) {
      const dstFile = fileByIndex.get(a.fileIndex);
      if (!dstFile) throw new Error(`Target file index ${a.fileIndex} not found in layout.`);
      const dstRows = targetRowsFor(dstFile);
      const dstSlot = dstFile.columns[a.channel].slot;

      if (a.track !== null && a.track !== undefined) {
        const xaBytes = audio instanceof Map ? audio.get(a.track) : null;
        if (!(xaBytes instanceof Uint8Array)) {
          throw new TypeError(`Missing audio bytes for track ${a.track}.`);
        }
        if (xaBytes.byteLength !== a.sectors * XA_BODY_SIZE) {
          throw new RangeError(
            `Audio length for track ${a.track} (${xaBytes.byteLength} bytes) does not match planned ${a.sectors} sectors.`
          );
        }
        const patchMap = getPatchMap(dstFile.path);
        for (let row = 0; row < a.sectors; row++) {
          const idx = row * 8 + dstSlot;
          const srcOff = row * XA_BODY_SIZE;
          const codingInfo = xaBytes[srcOff + 3];
          const submode = row === a.sectors - 1 ? SUBMODE_AUDIO_EOF : SUBMODE_AUDIO;
          const body = xaBytes.subarray(srcOff + 8, srcOff + 8 + FORM2_BODY_LEN);
          const sec = SongDisc.buildXaSector(
            makeHeader16(dstFile.lba + idx),
            dstFile.fileNumber,
            a.channel,
            submode,
            codingInfo,
            body
          );
          patchMap.set(idx, sec);
        }
        fillColumnTail(dstFile, dstSlot, a.sectors, dstRows, patchMap);
      } else {
        let list = displacedBySource.get(a.fromFileIndex);
        if (!list) {
          list = [];
          displacedBySource.set(a.fromFileIndex, list);
        }
        list.push(a);
      }
    }

    // Stream each source file that has displaced tracks, in chunks of at most 4 MB.
    for (const [srcFileIndex, list] of displacedBySource.entries()) {
      const srcFile = fileByIndex.get(srcFileIndex);
      if (!srcFile) throw new Error(`Source file index ${srcFileIndex} not found in layout.`);

      let maxRows = 0;
      const bySrcSlot = new Map();
      for (const a of list) {
        if (a.sectors > maxRows) maxRows = a.sectors;
        const srcSlot = srcFile.columns[a.fromChannel].slot;
        const dstFile = fileByIndex.get(a.fileIndex);
        bySrcSlot.set(srcSlot, {
          assignment: a,
          dstFile,
          dstSlot: dstFile.columns[a.channel].slot,
          dstRows: targetRowsFor(dstFile),
          patchMap: getPatchMap(dstFile.path),
        });
      }

      const readSectors = Math.min(srcFile.sectors, maxRows * 8);
      for (let at = 0; at < readSectors; at += MAX_CHUNK_SECTORS) {
        const batch = Math.min(readSectors - at, MAX_CHUNK_SECTORS);
        const raw = await readSourceBytes(
          source,
          (srcFile.lba + at) * SECTOR_SIZE,
          (srcFile.lba + at + batch) * SECTOR_SIZE
        );
        for (let i = 0; i < batch; i++) {
          const idx = at + i;
          const slotMod = idx & 7;
          const info = bySrcSlot.get(slotMod);
          if (!info) continue;
          const row = idx >> 3;
          if (row >= info.assignment.sectors) continue;

          const base = i * SECTOR_SIZE;
          const codingInfo = raw[base + SUBHEADER_OFF + 3];
          const submode = row === info.assignment.sectors - 1 ? SUBMODE_AUDIO_EOF : SUBMODE_AUDIO;
          const body = raw.subarray(base + DATA_OFF, base + DATA_OFF + FORM2_BODY_LEN);
          const dstIdx = row * 8 + info.dstSlot;
          const sec = SongDisc.buildXaSector(
            makeHeader16(info.dstFile.lba + dstIdx),
            info.dstFile.fileNumber,
            info.assignment.channel,
            submode,
            codingInfo,
            body
          );
          info.patchMap.set(dstIdx, sec);
        }
      }

      for (const info of bySrcSlot.values()) {
        fillColumnTail(info.dstFile, info.dstSlot, info.assignment.sectors, info.dstRows, info.patchMap);
      }
    }

    // Complete new rows of every grown file, and clear 0x80 on the old closing sector.
    for (const [fileIndex, newRows] of planResult.rows.entries()) {
      const f = fileByIndex.get(fileIndex);
      const patchMap = getPatchMap(f.path);
      const oldSectors = f.sectors;
      const newSectors = newRows * 8;

      if (oldSectors > 0 && !patchMap.has(oldSectors - 1)) {
        const lastRaw = await readSourceBytes(
          source,
          (f.lba + oldSectors - 1) * SECTOR_SIZE,
          (f.lba + oldSectors) * SECTOR_SIZE
        );
        const sm = lastRaw[SUBHEADER_OFF + 2];
        if ((sm & SUBMODE_MEDIA_MASK) === 0 && (sm & SUBMODE_EOF) !== 0) {
          patchMap.set(oldSectors - 1, makeFiller(f.fileNumber, f.lba + oldSectors - 1, false));
        }
      }

      for (let idx = oldSectors; idx < newSectors; idx++) {
        if (!patchMap.has(idx)) {
          patchMap.set(idx, makeFiller(f.fileNumber, f.lba + idx, idx === newSectors - 1));
        }
      }
    }

    return { grow, sectorPatches };
  }

  return {
    readLayout,
    column,
    plan,
    maxSectors,
    build,
  };
});
