(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DiscImage = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SECTOR_SIZE = 2352;
  const DATA_SIZE = 2048;
  const DATA_OFFSET = 24;
  const SUBHEADER_OFFSET = 16;
  const EDC_OFFSET = 2072;
  const ECC_P_OFFSET = 2076;
  const ECC_Q_OFFSET = 2248;
  const PVD_LBA = 16;
  const GROW_TRAILING_SECTORS = 150;
  const CDR_80MIN_MAX_SECTORS = 359850;
  const MAX_CHUNK_SECTORS = Math.floor((4 * 1024 * 1024) / SECTOR_SIZE);
  const BLOB_WRAP_THRESHOLD_BYTES = 64 * 1024 * 1024;
  const DEFAULT_MAX_SLIDE_SECTORS = 40000;

  const NOTE_OFFSET = 1152;
  const NOTE_END = 1392;
  const NOTE_MAGIC = 'BAGTOOLS1';
  const NOTE_MAX_LEN = 200;

  const SYNC_BYTES = new Uint8Array([
    0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00,
  ]);

  const SUBHEADER_DATA = new Uint8Array([0x00, 0x00, 0x08, 0x00]);
  const SUBHEADER_DATA_EOF = new Uint8Array([0x00, 0x00, 0x89, 0x00]);
  const SUBHEADER_EMPTY = new Uint8Array([0x00, 0x00, 0x20, 0x00]);

  // --- EDC (CD-ROM reflected polynomial 0xD8018001) ---
  const EDC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xD8018001) : (crc >>> 1);
    }
    EDC_TABLE[i] = crc >>> 0;
  }

  function computeEdc(buf, offset, length) {
    const start = offset === undefined ? 0 : offset;
    const len = length === undefined ? buf.length - start : length;
    const end = start + len;
    let crc = 0;
    for (let i = start; i < end; i++) {
      crc = (crc >>> 8) ^ EDC_TABLE[(crc ^ buf[i]) & 0xFF];
    }
    return crc >>> 0;
  }

  // --- ECC (ECMA-130 RSPC over GF(2^8), primitive polynomial 0x11D) ---
  const ECC_F_LUT = new Uint8Array(256);
  const ECC_B_LUT = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const j = (i << 1) ^ ((i & 0x80) ? 0x11D : 0);
    ECC_F_LUT[i] = j & 0xFF;
    ECC_B_LUT[(i ^ j) & 0xFF] = i;
  }

  function computeEccBlock(sector, majorCount, minorCount, majorMult, minorInc, destOffset) {
    const size = majorCount * minorCount;
    for (let major = 0; major < majorCount; major++) {
      let index = (major >> 1) * majorMult + (major & 1);
      let eccA = 0;
      let eccB = 0;
      for (let minor = 0; minor < minorCount; minor++) {
        // Mode 2 Form 1: header bytes 12..15 (index 0..3) are taken as 0.
        const temp = index < 4 ? 0 : sector[12 + index];
        index += minorInc;
        if (index >= size) {
          index -= size;
        }
        eccA ^= temp;
        eccB ^= temp;
        eccA = ECC_F_LUT[eccA];
      }
      eccA = ECC_B_LUT[ECC_F_LUT[eccA] ^ eccB];
      sector[destOffset + major] = eccA;
      sector[destOffset + major + majorCount] = eccA ^ eccB;
    }
  }

  function computeEcc(sector) {
    computeEccBlock(sector, 86, 24, 2, 86, ECC_P_OFFSET);
    computeEccBlock(sector, 52, 43, 86, 88, ECC_Q_OFFSET);
    return sector;
  }

  // --- Address & Sector Encoding Helpers ---
  function toBcd(n) {
    return (((Math.floor(n / 10) % 10) << 4) | (n % 10)) & 0xFF;
  }

  function lbaToBcd(lba) {
    const totalFrames = lba + 150;
    const ff = totalFrames % 75;
    const totalSec = Math.floor(totalFrames / 75);
    const ss = totalSec % 60;
    const mm = Math.floor(totalSec / 60);
    return new Uint8Array([toBcd(mm), toBcd(ss), toBcd(ff)]);
  }

  function writeAddress(sector, lba) {
    const totalFrames = lba + 150;
    const ff = totalFrames % 75;
    const totalSec = Math.floor(totalFrames / 75);
    const ss = totalSec % 60;
    const mm = Math.floor(totalSec / 60);
    sector[12] = toBcd(mm);
    sector[13] = toBcd(ss);
    sector[14] = toBcd(ff);
  }

  function writeU32LE(buf, offset, value) {
    buf[offset] = value & 0xFF;
    buf[offset + 1] = (value >>> 8) & 0xFF;
    buf[offset + 2] = (value >>> 16) & 0xFF;
    buf[offset + 3] = (value >>> 24) & 0xFF;
  }

  function writeU32BE(buf, offset, value) {
    buf[offset] = (value >>> 24) & 0xFF;
    buf[offset + 1] = (value >>> 16) & 0xFF;
    buf[offset + 2] = (value >>> 8) & 0xFF;
    buf[offset + 3] = value & 0xFF;
  }

  function readU32LE(buf, offset) {
    return (
      buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)
    ) >>> 0;
  }

  function readU32BE(buf, offset) {
    return (
      (buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]
    ) >>> 0;
  }

  function writeBothU32(buf, offset, value) {
    writeU32LE(buf, offset, value);
    writeU32BE(buf, offset + 4, value);
  }

  function updateForm1EdcEcc(sector) {
    const edc = computeEdc(sector, SUBHEADER_OFFSET, DATA_SIZE + 8);
    writeU32LE(sector, EDC_OFFSET, edc);
    computeEcc(sector);
    return sector;
  }

  function encodeForm1(lba, subheader, data) {
    const sector = new Uint8Array(SECTOR_SIZE);
    sector.set(SYNC_BYTES, 0);
    writeAddress(sector, lba);
    sector[15] = 0x02;
    for (let i = 0; i < 4; i++) {
      const b = subheader[i] & 0xFF;
      sector[16 + i] = b;
      sector[20 + i] = b;
    }
    if (data && data.length > 0) {
      const copyLen = Math.min(DATA_SIZE, data.length);
      sector.set(data.subarray(0, copyLen), DATA_OFFSET);
    }
    return updateForm1EdcEcc(sector);
  }

  function encodeEmptySector(lba) {
    const sector = new Uint8Array(SECTOR_SIZE);
    sector.set(SYNC_BYTES, 0);
    writeAddress(sector, lba);
    sector[15] = 0x02;
    sector.set(SUBHEADER_EMPTY, 16);
    sector.set(SUBHEADER_EMPTY, 20);
    return sector;
  }

  // --- Source Abstraction (Blob/File or Uint8Array) ---
  function isUint8ArraySource(source) {
    return source instanceof Uint8Array;
  }

  function getSourceSize(source) {
    if (!source) {
      return 0;
    }
    if (isUint8ArraySource(source)) {
      return source.byteLength;
    }
    if (typeof source.size === 'number') {
      return source.size;
    }
    throw new TypeError('Unsupported disc image source. Expected a Blob, File, or Uint8Array.');
  }

  async function readBytes(source, start, end) {
    if (isUint8ArraySource(source)) {
      return source.subarray(start, end);
    }
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  function slicePart(source, start, end) {
    if (isUint8ArraySource(source)) {
      return source.subarray(start, end);
    }
    return source.slice(start, end);
  }

  // --- Format Validation & Error Detection ---
  function hasSync(buf, offset) {
    const off = offset || 0;
    if (buf.length < off + 12) {
      return false;
    }
    for (let i = 0; i < 12; i++) {
      if (buf[off + i] !== SYNC_BYTES[i]) {
        return false;
      }
    }
    return true;
  }

  function matchesAscii(buf, offset, str) {
    if (buf.length < offset + str.length) {
      return false;
    }
    for (let i = 0; i < str.length; i++) {
      if (buf[offset + i] !== str.charCodeAt(i)) {
        return false;
      }
    }
    return true;
  }

  function isArchiveOrContainer(head) {
    // CHD: 'MComprHD'
    if (matchesAscii(head, 0, 'MComprHD')) return true;
    // PBP: 0x00 'PBP'
    if (head.length >= 4 && head[0] === 0x00 && matchesAscii(head, 1, 'PBP')) return true;
    // CISO: 'CISO'
    if (matchesAscii(head, 0, 'CISO')) return true;
    // ZIP: PK\x03\x04, PK\x05\x06, PK\x07\x08
    if (
      head.length >= 4 &&
      head[0] === 0x50 &&
      head[1] === 0x4B &&
      ((head[2] === 0x03 && head[3] === 0x04) ||
        (head[2] === 0x05 && head[3] === 0x06) ||
        (head[2] === 0x07 && head[3] === 0x08))
    ) {
      return true;
    }
    // 7z: 37 7A BC AF 27 1C
    if (
      head.length >= 6 &&
      head[0] === 0x37 &&
      head[1] === 0x7A &&
      head[2] === 0xBC &&
      head[3] === 0xAF &&
      head[4] === 0x27 &&
      head[5] === 0x1C
    ) {
      return true;
    }
    // RAR: Rar!\x1A\x07
    if (
      head.length >= 6 &&
      head[0] === 0x52 &&
      head[1] === 0x61 &&
      head[2] === 0x72 &&
      head[3] === 0x21 &&
      head[4] === 0x1A &&
      head[5] === 0x07
    ) {
      return true;
    }
    return false;
  }

  function looksLikeCue(source, head) {
    if (hasSync(head, 0)) {
      return false;
    }
    if (source && typeof source.name === 'string' && /\.cue$/i.test(source.name.trim())) {
      return true;
    }
    let start = 0;
    if (head.length >= 3 && head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF) {
      start = 3;
    }
    let text = '';
    for (let i = start; i < head.length; i++) {
      const b = head[i];
      if (b === 0x00) {
        return false;
      }
      if (b < 0x09 || (b > 0x0D && b < 0x20) || b > 0x7E) {
        return false;
      }
      text += String.fromCharCode(b);
    }
    return /^\s*(FILE|REM|CATALOG|TRACK)\b/im.test(text) &&
      (/\b(FILE|TRACK|INDEX|BINARY|MODE1|MODE2|AUDIO)\b/i.test(text));
  }

  function decodeAscii(buf, start, length) {
    let out = '';
    const end = start + length;
    for (let i = start; i < end; i++) {
      out += String.fromCharCode(buf[i]);
    }
    return out;
  }

  function normalizePath(path) {
    if (typeof path !== 'string') {
      throw new TypeError('Path must be a string.');
    }
    let p = path.replace(/\\/g, '/').replace(/^\/+/, '');
    p = p.replace(/;\d+$/, '');
    return p.toUpperCase();
  }

  function readNoteFromPvd(pvdData) {
    if (!matchesAscii(pvdData, NOTE_OFFSET, NOTE_MAGIC)) {
      return '';
    }
    const textStart = NOTE_OFFSET + NOTE_MAGIC.length;
    let end = textStart;
    while (end < NOTE_END && pvdData[end] !== 0x00) {
      end++;
    }
    return decodeAscii(pvdData, textStart, end - textStart);
  }

  function validateNote(note) {
    if (typeof note !== 'string') {
      throw new Error('Note must be a string.');
    }
    if (note.length > NOTE_MAX_LEN) {
      throw new Error(`Note is too long (${note.length} bytes; maximum is ${NOTE_MAX_LEN} ASCII bytes).`);
    }
    for (let i = 0; i < note.length; i++) {
      const c = note.charCodeAt(i);
      if (c < 0x01 || c > 0x7F) {
        throw new Error('Note must contain only ASCII characters.');
      }
    }
  }

  function writeNoteToPvd(pvdData, note) {
    validateNote(note);
    pvdData.fill(0, NOTE_OFFSET, NOTE_END);
    for (let i = 0; i < NOTE_MAGIC.length; i++) {
      pvdData[NOTE_OFFSET + i] = NOTE_MAGIC.charCodeAt(i);
    }
    const textStart = NOTE_OFFSET + NOTE_MAGIC.length;
    for (let i = 0; i < note.length; i++) {
      pvdData[textStart + i] = note.charCodeAt(i);
    }
  }

  function formatMmSs(sectors) {
    const totalSec = Math.floor(sectors / 75);
    const mm = Math.floor(totalSec / 60);
    const ss = totalSec % 60;
    return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }

  // --- open(source) ---
  async function open(source) {
    const size = getSourceSize(source);
    if (size === 0) {
      throw new Error('This file is empty.');
    }

    const headLen = Math.min(size, 512);
    const head = await readBytes(source, 0, headLen);

    if (isArchiveOrContainer(head)) {
      throw new Error('Unpack or convert it to .bin first.');
    }

    if (looksLikeCue(source, head)) {
      throw new Error('Choose the .bin file next to this .cue.');
    }

    if (!hasSync(head, 0) && size % DATA_SIZE === 0) {
      if (size >= (PVD_LBA + 1) * DATA_SIZE) {
        const isoPvd = await readBytes(source, PVD_LBA * DATA_SIZE, PVD_LBA * DATA_SIZE + 7);
        if (isoPvd[0] === 0x01 && matchesAscii(isoPvd, 1, 'CD001')) {
          throw new Error("This .iso has no room for the game's music sectors. Use a .bin image.");
        }
      }
      if (source && typeof source.name === 'string' && /\.iso$/i.test(source.name.trim())) {
        throw new Error("This .iso has no room for the game's music sectors. Use a .bin image.");
      }
    }

    if (size % SECTOR_SIZE !== 0) {
      throw new Error(`Invalid .bin image: file size (${size} bytes) is not a multiple of ${SECTOR_SIZE}.`);
    }

    const sectors = size / SECTOR_SIZE;
    if (!hasSync(head, 0) || head[15] !== 0x02) {
      throw new Error('This is not a PlayStation data disc.');
    }

    if (sectors <= PVD_LBA) {
      throw new Error('This disc image is truncated.');
    }

    const pvdSector = await readBytes(source, PVD_LBA * SECTOR_SIZE, (PVD_LBA + 1) * SECTOR_SIZE);
    if (
      !hasSync(pvdSector, 0) ||
      pvdSector[15] !== 0x02 ||
      (pvdSector[18] & 0x20) !== 0
    ) {
      throw new Error('This is not a PlayStation data disc.');
    }

    const pvdData = pvdSector.subarray(DATA_OFFSET, DATA_OFFSET + DATA_SIZE);
    if (pvdData[0] !== 0x01 || !matchesAscii(pvdData, 1, 'CD001') || pvdData[6] !== 0x01) {
      throw new Error('This is not a PlayStation data disc.');
    }

    const volumeSpaceSize = readU32LE(pvdData, 80);
    if (volumeSpaceSize > sectors) {
      throw new Error(`This disc image is truncated (expected ${volumeSpaceSize} sectors, got ${sectors}).`);
    }

    const volumeId = decodeAscii(pvdData, 40, 32).replace(/[\x00 ]+$/, '');
    const note = readNoteFromPvd(pvdData);

    // Collect fixed extents: system area, volume descriptors, path tables
    const fixedExtents = [{ lba: 0, sectors: PVD_LBA }];

    // Walk volume descriptor set starting at sector 16 until terminator (0xFF)
    let vdLba = PVD_LBA;
    while (vdLba < sectors) {
      const sec = vdLba === PVD_LBA
        ? pvdSector
        : await readBytes(source, vdLba * SECTOR_SIZE, (vdLba + 1) * SECTOR_SIZE);
      if (!hasSync(sec, 0) || sec[15] !== 0x02 || (sec[18] & 0x20) !== 0) {
        break;
      }
      const d = sec.subarray(DATA_OFFSET, DATA_OFFSET + DATA_SIZE);
      if (!matchesAscii(d, 1, 'CD001')) {
        break;
      }
      fixedExtents.push({ lba: vdLba, sectors: 1 });
      vdLba++;
      if (d[0] === 0xFF) {
        break;
      }
    }

    // Path tables
    const pathTables = [];
    const pathTableSize = readU32LE(pvdData, 132);
    const pathTableSectors = Math.ceil(pathTableSize / DATA_SIZE);
    if (pathTableSectors > 0) {
      const ptSpecs = [
        { lba: readU32LE(pvdData, 140), littleEndian: true },
        { lba: readU32LE(pvdData, 144), littleEndian: true },
        { lba: readU32BE(pvdData, 148), littleEndian: false },
        { lba: readU32BE(pvdData, 152), littleEndian: false },
      ];
      for (const pt of ptSpecs) {
        if (pt.lba > 0) {
          if (pt.lba + pathTableSectors > sectors) {
            throw new Error('This disc image is truncated.');
          }
          fixedExtents.push({ lba: pt.lba, sectors: pathTableSectors });
          pathTables.push({
            lba: pt.lba,
            sectors: pathTableSectors,
            size: pathTableSize,
            littleEndian: pt.littleEndian,
          });
        }
      }
    }

    // Root directory record at PVD offset 156
    const rootLba = readU32LE(pvdData, 156 + 2);
    const rootSize = readU32LE(pvdData, 156 + 10);

    const files = [];
    const filesByPath = new Map();
    const directories = [];
    const dirsByLba = new Map();

    async function walkDirectory(dirLba, dirSize, prefix, parentDir, parentRecLoc) {
      const dirSectors = Math.ceil(dirSize / DATA_SIZE);
      if (dirSectors === 0) {
        return;
      }

      const existingDir = dirsByLba.get(dirLba);
      if (existingDir) {
        if (parentRecLoc) {
          existingDir.parentRecords.push(parentRecLoc);
        }
        if (dirSectors !== existingDir.sectors) {
          existingDir.immovable = true;
          if (dirSectors > existingDir.sectors) {
            existingDir.sectors = dirSectors;
          }
        }
        return;
      }

      if (dirLba + dirSectors > sectors) {
        throw new Error('This disc image is truncated.');
      }

      const dirEntry = {
        path: prefix,
        isRoot: parentDir === null,
        lba: dirLba,
        size: dirSize,
        sectors: dirSectors,
        immovable: false,
        parentDir: null,
        parentRecords: parentRecLoc ? [parentRecLoc] : [],
        dotRecords: [],
        dotDotRecords: [],
      };
      dirEntry.parentDir = parentDir || dirEntry;
      dirsByLba.set(dirLba, dirEntry);
      directories.push(dirEntry);

      const raw = await readBytes(
        source,
        dirLba * SECTOR_SIZE,
        (dirLba + dirSectors) * SECTOR_SIZE
      );

      const subdirs = [];

      for (let s = 0; s < dirSectors; s++) {
        const secBase = s * SECTOR_SIZE;
        if (!hasSync(raw, secBase) || raw[secBase + 15] !== 0x02 || (raw[secBase + 18] & 0x20) !== 0) {
          throw new Error('This disc image has an invalid directory sector.');
        }
        const dataBase = secBase + DATA_OFFSET;
        let off = 0;
        while (off < DATA_SIZE) {
          const recLen = raw[dataBase + off];
          if (recLen === 0) {
            break;
          }
          if (off + recLen > DATA_SIZE || recLen < 34) {
            throw new Error('This disc image has a malformed directory record.');
          }

          const recLba = readU32LE(raw, dataBase + off + 2);
          const recSize = readU32LE(raw, dataBase + off + 10);
          const flags = raw[dataBase + off + 25];
          const idLen = raw[dataBase + off + 32];
          const idOff = dataBase + off + 33;

          const isDotSelf = idLen === 1 && raw[idOff] === 0x00;
          const isDotParent = idLen === 1 && raw[idOff] === 0x01;
          if (isDotSelf) {
            dirEntry.dotRecords.push({ sectorIndex: s, offset: off });
          } else if (isDotParent) {
            dirEntry.dotDotRecords.push({ sectorIndex: s, offset: off });
          } else if (idLen > 0) {
            let name = decodeAscii(raw, idOff, idLen);
            name = name.replace(/;\d+$/, '').toUpperCase();
            const fullPath = prefix ? `${prefix}/${name}` : name;

            if ((flags & 0x02) !== 0) {
              subdirs.push({
                lba: recLba,
                size: recSize,
                path: fullPath,
                parentRecLoc: { dir: dirEntry, sectorIndex: s, offset: off },
              });
            } else {
              const fileSectors = Math.ceil(recSize / DATA_SIZE);
              if (recLba + fileSectors > sectors) {
                throw new Error(`This disc image is truncated (${fullPath} extends past end of image).`);
              }
              const recordLoc = { dir: dirEntry, sectorIndex: s, offset: off };
              let entry = filesByPath.get(fullPath);
              if (entry) {
                entry.records.push(recordLoc);
              } else {
                entry = {
                  path: fullPath,
                  lba: recLba,
                  size: recSize,
                  sectors: fileSectors,
                  records: [recordLoc],
                };
                filesByPath.set(fullPath, entry);
                files.push(entry);
              }
            }
          }

          off += recLen;
        }
      }

      for (const sub of subdirs) {
        await walkDirectory(sub.lba, sub.size, sub.path, dirEntry, sub.parentRecLoc);
      }
    }

    await walkDirectory(rootLba, rootSize, '', null, null);

    let dataEnd = 0;
    for (const ext of fixedExtents) {
      const end = ext.lba + ext.sectors;
      if (end > dataEnd) dataEnd = end;
    }
    for (const d of directories) {
      const end = d.lba + d.sectors;
      if (end > dataEnd) dataEnd = end;
    }
    for (const f of files) {
      const end = f.lba + f.sectors;
      if (end > dataEnd) dataEnd = end;
    }

    async function readFile(path) {
      const norm = normalizePath(path);
      const entry = filesByPath.get(norm);
      if (!entry) {
        throw new Error(`File not found in disc image: ${path}`);
      }
      if (entry.size === 0) {
        return new Uint8Array(0);
      }
      const out = new Uint8Array(entry.size);
      let written = 0;
      let remainingSectors = entry.sectors;
      let curLba = entry.lba;
      while (remainingSectors > 0) {
        const batch = Math.min(remainingSectors, MAX_CHUNK_SECTORS);
        const raw = await readBytes(
          source,
          curLba * SECTOR_SIZE,
          (curLba + batch) * SECTOR_SIZE
        );
        for (let i = 0; i < batch; i++) {
          const secBase = i * SECTOR_SIZE;
          if ((raw[secBase + 18] & 0x20) !== 0) {
            throw new Error(`Cannot decode Form 2 sector in file: ${entry.path}`);
          }
          const copyLen = Math.min(DATA_SIZE, entry.size - written);
          out.set(raw.subarray(secBase + DATA_OFFSET, secBase + DATA_OFFSET + copyLen), written);
          written += copyLen;
        }
        curLba += batch;
        remainingSectors -= batch;
      }
      return out;
    }

    return {
      sectors,
      volumeId,
      note,
      files,
      readFile,
      dataEnd,
      _internal: {
        source,
        fixedExtents,
        pathTables,
        directories,
        filesByPath,
      },
    };
  }

  // --- rebuild(image, replacements, options) ---
  async function rebuild(image, replacements, options) {
    if (!image || !image._internal) {
      throw new TypeError('Invalid disc image handle. Pass the object returned by open().');
    }

    const opts = options || {};
    if (opts.note !== undefined) {
      validateNote(opts.note);
    }
    const maxSlideSectors = typeof opts.maxSlideSectors === 'number'
      ? opts.maxSlideSectors
      : DEFAULT_MAX_SLIDE_SECTORS;
    const hasMaxDataEnd = opts.maxDataEnd !== undefined && opts.maxDataEnd !== null;
    if (hasMaxDataEnd && (!Number.isInteger(opts.maxDataEnd) || opts.maxDataEnd < 0)) {
      throw new RangeError('maxDataEnd must be a non-negative integer sector.');
    }
    const maxDataEnd = hasMaxDataEnd ? opts.maxDataEnd : null;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    function makeDiscFullError(sectorsOver) {
      const err = new Error(
        `The changes need ${sectorsOver} more ${sectorsOver === 1 ? 'sector' : 'sectors'} than this disc has free.`
      );
      err.code = 'DISC_FULL';
      err.sectorsOver = sectorsOver;
      return err;
    }

    const { source, fixedExtents, pathTables, directories, filesByPath } = image._internal;

    // Normalize replacement map
    const replacementEntries = [];
    const replacedPaths = new Set();
    if (replacements) {
      const iter = replacements instanceof Map
        ? replacements.entries()
        : Object.entries(replacements);
      for (const [rawPath, data] of iter) {
        const norm = normalizePath(rawPath);
        const file = filesByPath.get(norm);
        if (!file) {
          throw new Error(`File not found in disc image: ${rawPath}`);
        }
        if (!(data instanceof Uint8Array)) {
          throw new TypeError(`Replacement data for ${file.path} must be a Uint8Array.`);
        }
        if (replacedPaths.has(norm)) {
          throw new Error(`Duplicate replacement for ${file.path}.`);
        }
        replacedPaths.add(norm);
        replacementEntries.push({ file, data });
      }
    }

    // Build working directory copies
    const dirStateMap = new Map();
    const dirStates = directories.map((d) => {
      const ds = {
        kind: 'dir',
        path: d.path,
        isRoot: d.isRoot,
        originalLba: d.lba,
        lba: d.lba,
        size: d.size,
        sectors: d.sectors,
        immovable: d.immovable,
        parentDir: null,
        parentRecords: [],
        dotRecords: d.dotRecords,
        dotDotRecords: d.dotDotRecords,
        modifiedSectors: new Map(),
      };
      dirStateMap.set(d, ds);
      return ds;
    });
    for (let i = 0; i < directories.length; i++) {
      const orig = directories[i];
      const ds = dirStates[i];
      ds.parentDir = dirStateMap.get(orig.parentDir);
      ds.parentRecords = orig.parentRecords.map((rec) => ({
        dir: dirStateMap.get(rec.dir),
        sectorIndex: rec.sectorIndex,
        offset: rec.offset,
      }));
    }

    // Build working file copies and group by extent (exact same lba & sectors)
    const fileStates = image.files.map((f) => ({
      path: f.path,
      originalLba: f.lba,
      originalSize: f.size,
      originalSectors: f.sectors,
      lba: f.lba,
      size: f.size,
      sectors: f.sectors,
      records: f.records.map((rec) => ({
        dir: dirStateMap.get(rec.dir),
        sectorIndex: rec.sectorIndex,
        offset: rec.offset,
      })),
      group: null,
    }));

    // Group files sharing exact same lba
    const groupsByLba = new Map();
    const groups = [];
    for (const fs of fileStates) {
      let g = groupsByLba.get(fs.lba);
      if (!g) {
        g = {
          kind: 'file',
          originalLba: fs.lba,
          originalSectors: fs.sectors,
          lba: fs.lba,
          sectors: fs.sectors,
          files: [],
          immovable: false,
          replaced: false,
          newData: null,
        };
        groupsByLba.set(fs.lba, g);
        groups.push(g);
      } else if (fs.sectors !== g.sectors) {
        // Same start LBA but different lengths => partial overlap, never move
        g.immovable = true;
        if (fs.sectors > g.sectors) {
          g.sectors = fs.sectors;
          g.originalSectors = fs.sectors;
        }
      }
      g.files.push(fs);
      fs.group = g;
    }

    // Detect partial overlaps across all file groups, directories, and fixed extents
    const allFixed = fixedExtents.map((e) => ({
      kind: 'fixed',
      lba: e.lba,
      sectors: e.sectors,
      immovable: true,
    }));

    function rangesOverlap(aStart, aLen, bStart, bLen) {
      if (aLen === 0 || bLen === 0) return false;
      return aStart < bStart + bLen && bStart < aStart + aLen;
    }

    for (let i = 0; i < groups.length; i++) {
      const a = groups[i];
      for (let j = i + 1; j < groups.length; j++) {
        const b = groups[j];
        if (rangesOverlap(a.lba, a.sectors, b.lba, b.sectors)) {
          a.immovable = true;
          b.immovable = true;
        }
      }
      for (const fx of allFixed) {
        if (rangesOverlap(a.lba, a.sectors, fx.lba, fx.sectors)) {
          a.immovable = true;
        }
      }
      for (const d of dirStates) {
        if (rangesOverlap(a.lba, a.sectors, d.lba, d.sectors)) {
          a.immovable = true;
          d.immovable = true;
        }
      }
    }

    for (let i = 0; i < dirStates.length; i++) {
      const a = dirStates[i];
      for (let j = i + 1; j < dirStates.length; j++) {
        const b = dirStates[j];
        if (rangesOverlap(a.lba, a.sectors, b.lba, b.sectors)) {
          a.immovable = true;
          b.immovable = true;
        }
      }
      for (const fx of allFixed) {
        if (rangesOverlap(a.lba, a.sectors, fx.lba, fx.sectors)) {
          a.immovable = true;
        }
      }
    }

    // Validate no replaced file shares its extent with another record
    const fileStateByPath = new Map();
    for (const fs of fileStates) {
      fileStateByPath.set(fs.path, fs);
    }

    // Validate optional grow: Map(path -> { sectors, place })
    const growEntries = [];
    const grownGroups = new Map();
    if (opts.grow !== undefined && opts.grow !== null) {
      if (!(opts.grow instanceof Map)) {
        throw new TypeError('grow must be a Map.');
      }
      for (const [rawPath, spec] of opts.grow.entries()) {
        const norm = normalizePath(rawPath);
        const file = filesByPath.get(norm);
        if (!file) {
          throw new Error(`File not found in disc image: ${rawPath}`);
        }
        if (replacedPaths.has(norm)) {
          throw new Error(`Cannot both replace and grow ${file.path}.`);
        }
        if (!spec || typeof spec !== 'object') {
          throw new TypeError(`grow entry for ${file.path} must be an object.`);
        }
        const targetSectors = spec.sectors;
        if (!Number.isInteger(targetSectors) || targetSectors <= file.sectors) {
          throw new RangeError(`grow sectors for ${file.path} must be an integer greater than ${file.sectors}.`);
        }
        const place = spec.place === undefined || spec.place === null ? 'order' : spec.place;
        if (place !== 'order' && place !== 'end') {
          throw new RangeError(`grow place for ${file.path} must be 'order' or 'end'.`);
        }
        const fs = fileStateByPath.get(file.path);
        const g = fs.group;
        if (g.immovable) {
          throw new Error(`Cannot grow ${file.path}: its extent overlaps another extent.`);
        }
        if (grownGroups.has(g)) {
          throw new Error(`Duplicate grow entry for ${file.path}.`);
        }
        const entry = { file, group: g, sectors: targetSectors, place };
        grownGroups.set(g, entry);
        growEntries.push(entry);
      }
    }

    // Validate optional sectorPatches: Map(path -> Map(sectorIndex -> Uint8Array(2352)))
    if (opts.sectorPatches !== undefined && opts.sectorPatches !== null) {
      if (!(opts.sectorPatches instanceof Map)) {
        throw new TypeError('sectorPatches must be a Map.');
      }
      for (const [rawPath, patchMap] of opts.sectorPatches.entries()) {
        const norm = normalizePath(rawPath);
        const file = filesByPath.get(norm);
        if (!file) {
          throw new Error(`File not found in disc image: ${rawPath}`);
        }
        if (!(patchMap instanceof Map)) {
          throw new TypeError(`sectorPatches entry for ${file.path} must be a Map.`);
        }
        if (replacedPaths.has(norm) || patchMap.size === 0) {
          continue;
        }
        const fs = fileStateByPath.get(file.path);
        const g = fs.group;
        const grown = grownGroups.get(g);
        const maxSectors = grown ? grown.sectors : file.sectors;
        if (!g.sectorPatches) {
          g.sectorPatches = new Map();
        }
        for (const [secIdx, secBytes] of patchMap.entries()) {
          if (!Number.isInteger(secIdx) || secIdx < 0 || secIdx >= maxSectors) {
            throw new RangeError(`Sector index ${secIdx} is out of range for ${file.path} (${maxSectors} sectors).`);
          }
          if (!(secBytes instanceof Uint8Array) || secBytes.byteLength !== SECTOR_SIZE) {
            throw new TypeError(`Patch for ${file.path} sector ${secIdx} must be a ${SECTOR_SIZE}-byte Uint8Array.`);
          }
          if (g.sectorPatches.has(secIdx)) {
            throw new Error(`Duplicate sector patch for ${file.path} sector ${secIdx}.`);
          }
          g.sectorPatches.set(secIdx, secBytes);
        }
      }
    }

    // Every new sector of a grown file must come from sectorPatches
    for (const { file, group, sectors } of growEntries) {
      for (let idx = group.originalSectors; idx < sectors; idx++) {
        if (!group.sectorPatches || !group.sectorPatches.has(idx)) {
          throw new Error(`Missing sector patch for grown file ${file.path} sector ${idx}.`);
        }
      }
    }

    for (const { file } of replacementEntries) {
      const fs = fileStateByPath.get(file.path);
      if (fs.group.files.length > 1 || fs.records.length > 1) {
        throw new Error(`Cannot replace ${file.path}: its extent is shared by multiple directory records.`);
      }
    }

    // Place replacements and grown files together, sorted by original LBA ascending
    const placementItems = [
      ...replacementEntries.map((r) => ({ kind: 'replace', originalLba: r.file.lba, file: r.file, data: r.data })),
      ...growEntries.map((gr) => ({ kind: 'grow', originalLba: gr.group.originalLba, group: gr.group, sectors: gr.sectors, place: gr.place })),
    ];
    placementItems.sort((a, b) => a.originalLba - b.originalLba);

    function computeDataEnd() {
      let end = 0;
      for (const fx of allFixed) {
        if (fx.lba + fx.sectors > end) end = fx.lba + fx.sectors;
      }
      for (const d of dirStates) {
        if (d.lba + d.sectors > end) end = d.lba + d.sectors;
      }
      for (const g of groups) {
        if (g.lba + g.sectors > end) end = g.lba + g.sectors;
      }
      return end;
    }

    let dataEnd = computeDataEnd();
    const vacatedRanges = [];

    // Sectors between two files belong to no file, but the game can read them: music playback runs on past the end of
    // an XA file. When a run of extents moves up together, the sectors between them move along.
    const gapCopies = []; // { lba, src, sectors }: where the sectors go, where they are in the source image

    // `next` is the first extent that does not move along (it goes to the end of the disc); the sectors before it do.
    function moveGapsWith(extents, growth, next) {
      if (extents.length === 0) return;
      const before = vacatedRanges.slice();
      let end = extents[0].lba;
      for (const ext of next ? [...extents, next] : extents) {
        if (ext.lba > end) {
          const start = end;
          const stop = ext.lba;
          const known = gapCopies.filter((gap) => gap.lba < stop && gap.lba + gap.sectors > start);
          if (known.length > 0) {
            for (const gap of known) gap.lba += growth;
          } else if (!before.some((vr) => vr.start < stop && vr.end > start)) {
            gapCopies.push({ lba: start + growth, src: start, sectors: stop - start });
          }
          vacatedRanges.push({ start, end: stop });
        }
        end = Math.max(end, ext.lba + ext.sectors);
      }
    }
    const movedByPath = new Map();

    function recordMove(fs, from, to, sectors) {
      const existing = movedByPath.get(fs.path);
      if (existing) {
        existing.to = to;
        existing.sectors = sectors;
      } else {
        movedByPath.set(fs.path, {
          path: fs.path,
          from,
          to,
          sectors,
        });
      }
    }

    function isBetterPlan(cand, best) {
      if (cand.atEnd !== best.atEnd) {
        return cand.atEnd < best.atEnd;
      }
      return cand.shifted < best.shifted;
    }

    function planShift(g, oldLba, oldSectors, newSectors) {
      const minLaterLba = oldLba + oldSectors;
      for (const fx of allFixed) {
        if (
          fx.sectors > 0 &&
          (fx.lba + fx.sectors > minLaterLba || rangesOverlap(oldLba, newSectors, fx.lba, fx.sectors))
        ) {
          return null;
        }
      }
      for (const d of dirStates) {
        if (
          d.sectors > 0 &&
          d.lba < minLaterLba &&
          (d.lba + d.sectors > minLaterLba || rangesOverlap(oldLba, newSectors, d.lba, d.sectors))
        ) {
          return null;
        }
      }
      for (const other of groups) {
        if (
          other !== g &&
          other.sectors > 0 &&
          other.lba < minLaterLba &&
          (other.lba + other.sectors > minLaterLba || rangesOverlap(oldLba, newSectors, other.lba, other.sectors))
        ) {
          return null;
        }
      }
      const laterShift = [];
      for (const d of dirStates) {
        if (d.sectors > 0 && d.lba >= minLaterLba) laterShift.push(d);
      }
      for (const other of groups) {
        if (other !== g && other.sectors > 0 && other.lba >= minLaterLba) laterShift.push(other);
      }
      laterShift.sort((a, b) => a.lba - b.lba);
      if (laterShift.length === 0) {
        return {
          type: 'shift',
          g: 0,
          shiftedExtents: [],
          endAfter: Math.max(dataEnd, oldLba + newSectors),
        };
      }
      const shiftGrowth = (oldLba + newSectors) - laterShift[0].lba;
      if (shiftGrowth <= 0) {
        return {
          type: 'shift',
          g: 0,
          shiftedExtents: [],
          endAfter: Math.max(dataEnd, oldLba + newSectors),
        };
      }
      let maxLaterEnd = 0;
      for (const ext of laterShift) {
        if (ext.lba + ext.sectors > maxLaterEnd) {
          maxLaterEnd = ext.lba + ext.sectors;
        }
      }
      const endAfter = Math.max(dataEnd, oldLba + newSectors, maxLaterEnd + shiftGrowth);
      return {
        type: 'shift',
        g: shiftGrowth,
        shiftedExtents: laterShift,
        endAfter,
      };
    }

    function applyShift(plan) {
      if (plan.g <= 0 || plan.shiftedExtents.length === 0) return;
      moveGapsWith(plan.shiftedExtents, plan.g);
      for (const ext of plan.shiftedExtents) {
        const eOldLba = ext.lba;
        const eNewLba = eOldLba + plan.g;
        vacatedRanges.push({ start: eOldLba, end: eOldLba + ext.sectors });
        ext.lba = eNewLba;
        if (ext.kind === 'file') {
          for (const fFile of ext.files) {
            fFile.lba = eNewLba;
            recordMove(fFile, eOldLba, eNewLba, ext.sectors);
          }
        } else if (ext.kind === 'dir') {
          recordMove({ path: ext.path || '/' }, eOldLba, eNewLba, ext.sectors);
        }
      }
    }

    // Place each replacement and grown file
    for (const item of placementItems) {
      if (item.kind === 'grow') {
        const g = item.group;
        const oldLba = g.lba;
        const oldSectors = g.sectors;
        const newSectors = item.sectors;
        const newSize = newSectors * DATA_SIZE;
        const shiftPlan = item.place === 'order' ? planShift(g, oldLba, oldSectors, newSectors) : null;
        if (shiftPlan) {
          if (hasMaxDataEnd && shiftPlan.endAfter > maxDataEnd) {
            throw makeDiscFullError(shiftPlan.endAfter - maxDataEnd);
          }
          applyShift(shiftPlan);
          g.sectors = newSectors;
          for (const fFile of g.files) {
            fFile.size = newSize;
            fFile.sectors = newSectors;
          }
          dataEnd = computeDataEnd();
        } else {
          const endAfter = dataEnd + newSectors;
          if (hasMaxDataEnd && endAfter > maxDataEnd) {
            throw makeDiscFullError(endAfter - maxDataEnd);
          }
          const newLba = dataEnd;
          if (oldSectors > 0) {
            vacatedRanges.push({ start: oldLba, end: oldLba + oldSectors });
          }
          g.lba = newLba;
          g.sectors = newSectors;
          for (const fFile of g.files) {
            fFile.lba = newLba;
            fFile.size = newSize;
            fFile.sectors = newSectors;
            recordMove(fFile, oldLba, newLba, newSectors);
          }
          dataEnd = computeDataEnd();
        }
        continue;
      }

      const { file, data } = item;
      const fs = fileStateByPath.get(file.path);
      const g = fs.group;
      const oldLba = g.lba;
      const oldSectors = g.sectors;
      const newSize = data.byteLength;
      const newSectors = Math.ceil(newSize / DATA_SIZE);

      // Find any other extents overlapping [oldLba, oldLba + newSectors)
      const blockersFixed = allFixed.filter((fx) =>
        rangesOverlap(oldLba, newSectors, fx.lba, fx.sectors)
      );
      const blockersDirs = dirStates.filter((d) =>
        rangesOverlap(oldLba, newSectors, d.lba, d.sectors)
      );
      const blockersFiles = groups.filter(
        (other) => other !== g && rangesOverlap(oldLba, newSectors, other.lba, other.sectors)
      );

      if (blockersFixed.length === 0 && blockersDirs.length === 0 && blockersFiles.length === 0) {
        // Choice 1: fits in place
        if (newSectors < oldSectors) {
          vacatedRanges.push({ start: oldLba + newSectors, end: oldLba + oldSectors });
        }
        g.sectors = newSectors;
        g.replaced = true;
        g.newData = data;
        fs.size = newSize;
        fs.sectors = newSectors;
        dataEnd = computeDataEnd();
      } else {
        // Choose among: move the file itself, move the followers, or slide
        const candidates = [{ type: 'self', atEnd: newSectors, shifted: 0 }];

        // Choice: move the followers (never moves a directory or fixed extent)
        const canMoveFollowers =
          blockersFixed.length === 0 &&
          blockersDirs.length === 0 &&
          blockersFiles.every((other) => !other.immovable) &&
          oldLba + newSectors <= dataEnd;

        if (canMoveFollowers) {
          let followersSectors = 0;
          for (const other of blockersFiles) {
            followersSectors += other.sectors;
          }
          candidates.push({
            type: 'followers',
            atEnd: followersSectors,
            shifted: 0,
          });
        }

        // Choice: slide (move a later file Ek >= g to dataEnd, shift extents between by g)
        if (!g.immovable) {
          const later = [];
          const minLaterLba = oldLba + oldSectors;
          for (const fx of allFixed) {
            if (fx.sectors > 0 && fx.lba >= minLaterLba) later.push(fx);
          }
          for (const d of dirStates) {
            if (d.sectors > 0 && d.lba >= minLaterLba) later.push(d);
          }
          for (const other of groups) {
            if (other !== g && other.sectors > 0 && other.lba >= minLaterLba) later.push(other);
          }
          later.sort((a, b) => a.lba - b.lba);

          if (later.length > 0) {
            const slideGrowth = (oldLba + newSectors) - later[0].lba;
            if (slideGrowth > 0) {
              let shiftedSectors = 0;
              for (let k = 0; k < later.length; k++) {
                const ext = later[k];
                if (
                  ext.kind === 'file' &&
                  !ext.immovable &&
                  ext.sectors >= slideGrowth &&
                  shiftedSectors <= maxSlideSectors
                ) {
                  candidates.push({
                    type: 'slide',
                    g: slideGrowth,
                    ek: ext,
                    shiftedExtents: later.slice(0, k),
                    atEnd: ext.sectors,
                    shifted: shiftedSectors,
                  });
                }
                if (ext.kind === 'fixed' || ext.immovable) {
                  break;
                }
                shiftedSectors += ext.sectors;
                if (shiftedSectors > maxSlideSectors) {
                  break;
                }
              }
            }
          }
        }

        let bestPlan = null;
        let cheapestEndAfter = Infinity;
        for (const cand of candidates) {
          const endAfter = dataEnd + cand.atEnd;
          if (endAfter < cheapestEndAfter) {
            cheapestEndAfter = endAfter;
          }
          if (hasMaxDataEnd && endAfter > maxDataEnd) {
            continue;
          }
          if (!bestPlan || isBetterPlan(cand, bestPlan)) {
            bestPlan = cand;
          }
        }

        // Choice: full shift, only when maxDataEnd rules out every existing plan
        if (!bestPlan && hasMaxDataEnd) {
          const shiftPlan = planShift(g, oldLba, oldSectors, newSectors);
          if (shiftPlan && shiftPlan.g > 0) {
            if (shiftPlan.endAfter < cheapestEndAfter) {
              cheapestEndAfter = shiftPlan.endAfter;
            }
            if (shiftPlan.endAfter <= maxDataEnd) {
              bestPlan = shiftPlan;
            }
          }
          if (!bestPlan) {
            throw makeDiscFullError(cheapestEndAfter - maxDataEnd);
          }
        }

        if (bestPlan.type === 'followers') {
          // Move followers to dataEnd (ascending LBA order)
          blockersFiles.sort((a, b) => a.lba - b.lba);
          for (const follower of blockersFiles) {
            const fOldLba = follower.lba;
            const fNewLba = dataEnd;
            vacatedRanges.push({ start: fOldLba, end: fOldLba + follower.sectors });
            follower.lba = fNewLba;
            for (const fFile of follower.files) {
              fFile.lba = fNewLba;
              recordMove(fFile, fOldLba, fNewLba, follower.sectors);
            }
            dataEnd += follower.sectors;
          }
          g.sectors = newSectors;
          g.replaced = true;
          g.newData = data;
          fs.size = newSize;
          fs.sectors = newSectors;
          dataEnd = computeDataEnd();
        } else if (bestPlan.type === 'slide') {
          // Move Ek to dataEnd and shift everything between up by bestPlan.g
          const ek = bestPlan.ek;
          const ekOldLba = ek.lba;
          const ekNewLba = dataEnd;
          moveGapsWith(bestPlan.shiftedExtents, bestPlan.g, ek);
          vacatedRanges.push({ start: ekOldLba, end: ekOldLba + ek.sectors });
          ek.lba = ekNewLba;
          for (const fFile of ek.files) {
            fFile.lba = ekNewLba;
            recordMove(fFile, ekOldLba, ekNewLba, ek.sectors);
          }
          dataEnd += ek.sectors;

          for (const ext of bestPlan.shiftedExtents) {
            const eOldLba = ext.lba;
            const eNewLba = eOldLba + bestPlan.g;
            vacatedRanges.push({ start: eOldLba, end: eOldLba + ext.sectors });
            ext.lba = eNewLba;
            if (ext.kind === 'file') {
              for (const fFile of ext.files) {
                fFile.lba = eNewLba;
                recordMove(fFile, eOldLba, eNewLba, ext.sectors);
              }
            } else if (ext.kind === 'dir') {
              recordMove({ path: ext.path || '/' }, eOldLba, eNewLba, ext.sectors);
            }
          }

          g.sectors = newSectors;
          g.replaced = true;
          g.newData = data;
          fs.size = newSize;
          fs.sectors = newSectors;
          dataEnd = computeDataEnd();
        } else if (bestPlan.type === 'shift') {
          // Shift every later file group and directory up by bestPlan.g
          applyShift(bestPlan);

          g.sectors = newSectors;
          g.replaced = true;
          g.newData = data;
          fs.size = newSize;
          fs.sectors = newSectors;
          dataEnd = computeDataEnd();
        } else {
          // Move replaced file itself to dataEnd
          const newLba = dataEnd;
          if (oldSectors > 0) {
            vacatedRanges.push({ start: oldLba, end: oldLba + oldSectors });
          }
          g.lba = newLba;
          g.sectors = newSectors;
          g.replaced = true;
          g.newData = data;
          fs.lba = newLba;
          fs.size = newSize;
          fs.sectors = newSectors;
          recordMove(fs, oldLba, newLba, newSectors);
          dataEnd = computeDataEnd();
        }
      }
    }

    if (hasMaxDataEnd && dataEnd > maxDataEnd) {
      throw makeDiscFullError(dataEnd - maxDataEnd);
    }

    // Determine final image length in sectors
    let newImageSectors = image.sectors;
    const imageGrew = dataEnd > image.sectors;
    if (imageGrew) {
      newImageSectors = dataEnd + GROW_TRAILING_SECTORS;
    }

    // Helper to load an editable copy of a directory sector (from its original LBA)
    async function getEditableDirSector(dirState, sectorIndex) {
      let sec = dirState.modifiedSectors.get(sectorIndex);
      if (!sec) {
        const origLba = dirState.originalLba + sectorIndex;
        const orig = await readBytes(
          source,
          origLba * SECTOR_SIZE,
          (origLba + 1) * SECTOR_SIZE
        );
        sec = new Uint8Array(orig);
        dirState.modifiedSectors.set(sectorIndex, sec);
      }
      return sec;
    }

    // Update directory records for moved or resized files
    for (const fs of fileStates) {
      if (fs.lba !== fs.originalLba || fs.size !== fs.originalSize) {
        for (const rec of fs.records) {
          const sec = await getEditableDirSector(rec.dir, rec.sectorIndex);
          const base = DATA_OFFSET + rec.offset;
          writeBothU32(sec, base + 2, fs.lba);
          writeBothU32(sec, base + 10, fs.size);
        }
      }
    }

    // Update directory records for moved directories (parent, '.', '..', and root)
    const movedDirByOldLba = new Map();
    let rootMovedDir = null;
    for (const d of dirStates) {
      if (d.lba !== d.originalLba) {
        movedDirByOldLba.set(d.originalLba, d.lba);
        if (d.isRoot) {
          rootMovedDir = d;
        }
        for (const rec of d.parentRecords) {
          const sec = await getEditableDirSector(rec.dir, rec.sectorIndex);
          const base = DATA_OFFSET + rec.offset;
          writeBothU32(sec, base + 2, d.lba);
        }
        for (const rec of d.dotRecords) {
          const sec = await getEditableDirSector(d, rec.sectorIndex);
          const base = DATA_OFFSET + rec.offset;
          writeBothU32(sec, base + 2, d.lba);
        }
      }
      if (d.parentDir && d.parentDir.lba !== d.parentDir.originalLba) {
        for (const rec of d.dotDotRecords) {
          const sec = await getEditableDirSector(d, rec.sectorIndex);
          const base = DATA_OFFSET + rec.offset;
          writeBothU32(sec, base + 2, d.parentDir.lba);
        }
      }
    }

    // Finalize all moved or modified directory sectors with new address and EDC/ECC
    const modifiedDirSectors = new Map(); // finalLba -> Uint8Array(2352)
    for (const d of dirStates) {
      if (d.lba !== d.originalLba) {
        for (let s = 0; s < d.sectors; s++) {
          const sec = await getEditableDirSector(d, s);
          writeAddress(sec, d.lba + s);
          updateForm1EdcEcc(sec);
          modifiedDirSectors.set(d.lba + s, sec);
        }
      } else {
        for (const [s, sec] of d.modifiedSectors.entries()) {
          updateForm1EdcEcc(sec);
          modifiedDirSectors.set(d.lba + s, sec);
        }
      }
    }

    // Update all path tables (L, optional L, M, optional M) if any directory moved
    const modifiedPathTableSectors = new Map(); // lba -> Uint8Array(2352)
    if (movedDirByOldLba.size > 0) {
      const seenPtLbas = new Set();
      for (const pt of pathTables) {
        if (seenPtLbas.has(pt.lba)) {
          continue;
        }
        seenPtLbas.add(pt.lba);
        const raw = await readBytes(
          source,
          pt.lba * SECTOR_SIZE,
          (pt.lba + pt.sectors) * SECTOR_SIZE
        );
        const ptData = new Uint8Array(pt.sectors * DATA_SIZE);
        for (let s = 0; s < pt.sectors; s++) {
          ptData.set(
            raw.subarray(s * SECTOR_SIZE + DATA_OFFSET, s * SECTOR_SIZE + DATA_OFFSET + DATA_SIZE),
            s * DATA_SIZE
          );
        }
        let changed = false;
        let off = 0;
        while (off + 8 <= pt.size) {
          const idLen = ptData[off];
          if (idLen === 0) {
            break;
          }
          const recLen = 8 + idLen + (idLen & 1);
          if (off + recLen > pt.size) {
            break;
          }
          const loc = pt.littleEndian
            ? readU32LE(ptData, off + 2)
            : readU32BE(ptData, off + 2);
          const newLoc = movedDirByOldLba.get(loc);
          if (newLoc !== undefined && newLoc !== loc) {
            if (pt.littleEndian) {
              writeU32LE(ptData, off + 2, newLoc);
            } else {
              writeU32BE(ptData, off + 2, newLoc);
            }
            changed = true;
          }
          off += recLen;
        }
        if (changed) {
          for (let s = 0; s < pt.sectors; s++) {
            const sec = new Uint8Array(raw.subarray(s * SECTOR_SIZE, (s + 1) * SECTOR_SIZE));
            sec.set(ptData.subarray(s * DATA_SIZE, (s + 1) * DATA_SIZE), DATA_OFFSET);
            updateForm1EdcEcc(sec);
            modifiedPathTableSectors.set(pt.lba + s, sec);
          }
        }
      }
    }

    // Check if PVD (sector 16) needs updating
    let modifiedPvd = null;
    if (imageGrew || opts.note !== undefined || rootMovedDir) {
      const origPvd = await readBytes(
        source,
        PVD_LBA * SECTOR_SIZE,
        (PVD_LBA + 1) * SECTOR_SIZE
      );
      modifiedPvd = new Uint8Array(origPvd);
      const pvdData = modifiedPvd.subarray(DATA_OFFSET, DATA_OFFSET + DATA_SIZE);
      if (imageGrew) {
        writeBothU32(pvdData, 80, newImageSectors);
      }
      if (rootMovedDir) {
        writeBothU32(pvdData, 156 + 2, rootMovedDir.lba);
      }
      if (opts.note !== undefined) {
        writeNoteToPvd(pvdData, opts.note);
      }
      updateForm1EdcEcc(modifiedPvd);
    }

    // Build non-overlapping write descriptors over [0, newImageSectors)
    // Priority (later overrides earlier):
    // 1. Vacated ranges & newly grown trailing sectors -> empty
    // 2. Moved unreplaced file groups -> raw copy with patched BCD address
    // 3. Replaced file groups -> encodeForm1
    // 4. Modified/moved directory sectors, path table sectors & modified PVD -> prebuilt sector
    const writeOps = [];

    function addRangeOp(start, end, op) {
      if (start >= end) return;
      // Clip existing ops against [start, end)
      for (let i = writeOps.length - 1; i >= 0; i--) {
        const cur = writeOps[i];
        if (cur.end <= start || cur.start >= end) {
          continue;
        }
        writeOps.splice(i, 1);
        if (cur.start < start) {
          writeOps.push({ ...cur, end: start });
        }
        if (cur.end > end) {
          writeOps.push({ ...cur, start: end });
        }
      }
      writeOps.push({ start, end, ...op });
    }

    for (const vr of vacatedRanges) {
      const s = Math.max(0, vr.start);
      const e = Math.min(newImageSectors, vr.end);
      addRangeOp(s, e, { type: 'empty' });
    }

    if (imageGrew) {
      addRangeOp(image.sectors, newImageSectors, { type: 'empty' });
    }

    for (const gap of gapCopies) {
      addRangeOp(gap.lba, gap.lba + gap.sectors, {
        type: 'move',
        destStart: gap.lba,
        srcStart: gap.src,
        sectorPatches: null,
      });
    }

    for (const g of groups) {
      if (!g.replaced && g.lba !== g.originalLba && g.originalSectors > 0) {
        addRangeOp(g.lba, g.lba + g.originalSectors, {
          type: 'move',
          destStart: g.lba,
          srcStart: g.originalLba,
          sectorPatches: g.sectorPatches || null,
        });
      }
    }

    for (const g of groups) {
      if (!g.replaced && g.lba === g.originalLba && g.sectorPatches && g.sectorPatches.size > 0) {
        const indices = Array.from(g.sectorPatches.keys())
          .filter((idx) => idx < g.originalSectors)
          .sort((a, b) => a - b);
        if (indices.length === 0) continue;
        let rangeStart = indices[0];
        let rangeEnd = indices[0] + 1;
        for (let k = 1; k < indices.length; k++) {
          const idx = indices[k];
          if (idx - rangeEnd <= 64) {
            rangeEnd = idx + 1;
          } else {
            addRangeOp(g.lba + rangeStart, g.lba + rangeEnd, {
              type: 'patch',
              destStart: g.lba,
              srcStart: g.originalLba,
              sectorPatches: g.sectorPatches,
            });
            rangeStart = idx;
            rangeEnd = idx + 1;
          }
        }
        addRangeOp(g.lba + rangeStart, g.lba + rangeEnd, {
          type: 'patch',
          destStart: g.lba,
          srcStart: g.originalLba,
          sectorPatches: g.sectorPatches,
        });
      }
    }

    for (const g of groups) {
      if (!g.replaced && g.sectors > g.originalSectors) {
        addRangeOp(g.lba + g.originalSectors, g.lba + g.sectors, {
          type: 'patches',
          destStart: g.lba,
          sectorPatches: g.sectorPatches,
        });
      }
    }

    for (const g of groups) {
      if (g.replaced && g.sectors > 0) {
        addRangeOp(g.lba, g.lba + g.sectors, {
          type: 'replace',
          destStart: g.lba,
          totalSectors: g.sectors,
          data: g.newData,
        });
      }
    }

    for (const [dirLba, sec] of modifiedDirSectors.entries()) {
      addRangeOp(dirLba, dirLba + 1, { type: 'sector', sector: sec });
    }

    for (const [ptLba, sec] of modifiedPathTableSectors.entries()) {
      addRangeOp(ptLba, ptLba + 1, { type: 'sector', sector: sec });
    }

    if (modifiedPvd) {
      addRangeOp(PVD_LBA, PVD_LBA + 1, { type: 'sector', sector: modifiedPvd });
    }

    writeOps.sort((a, b) => a.start - b.start);

    // Assemble `parts` by interleaving untouched slices with <= 4 MB changed chunks
    let totalChangedSectors = 0;
    for (const op of writeOps) {
      totalChangedSectors += op.end - op.start;
    }
    const wrapChunksAsBlob =
      totalChangedSectors * SECTOR_SIZE > BLOB_WRAP_THRESHOLD_BYTES &&
      typeof Blob === 'function';
    let doneChangedSectors = 0;
    let emittedChunks = 0;

    const parts = [];
    let cursor = 0;

    async function emitChangedRange(ops) {
      // ops is a contiguous list of writeOps covering [ops[0].start, ops[ops.length - 1].end)
      let opIdx = 0;
      let curLba = ops[0].start;
      const rangeEnd = ops[ops.length - 1].end;

      while (curLba < rangeEnd) {
        // Yield between chunks so large shifts keep the browser responsive
        if (emittedChunks > 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const chunkSectors = Math.min(MAX_CHUNK_SECTORS, rangeEnd - curLba);
        const chunk = new Uint8Array(chunkSectors * SECTOR_SIZE);
        let writtenSectors = 0;

        while (writtenSectors < chunkSectors) {
          const op = ops[opIdx];
          const count = Math.min(chunkSectors - writtenSectors, op.end - curLba);

          if (op.type === 'empty') {
            for (let i = 0; i < count; i++) {
              const sec = encodeEmptySector(curLba + i);
              chunk.set(sec, (writtenSectors + i) * SECTOR_SIZE);
            }
          } else if (op.type === 'sector') {
            chunk.set(op.sector, writtenSectors * SECTOR_SIZE);
          } else if (op.type === 'replace') {
            for (let i = 0; i < count; i++) {
              const lba = curLba + i;
              const fileSecIdx = lba - op.destStart;
              const isLast = fileSecIdx === op.totalSectors - 1;
              const subheader = isLast ? SUBHEADER_DATA_EOF : SUBHEADER_DATA;
              const dataStart = fileSecIdx * DATA_SIZE;
              const dataEndByte = Math.min(dataStart + DATA_SIZE, op.data.byteLength);
              const slice = dataStart < op.data.byteLength
                ? op.data.subarray(dataStart, dataEndByte)
                : null;
              const sec = encodeForm1(lba, subheader, slice);
              chunk.set(sec, (writtenSectors + i) * SECTOR_SIZE);
            }
          } else if (op.type === 'move') {
            const srcOffsetSectors = curLba - op.destStart;
            const srcLba = op.srcStart + srcOffsetSectors;
            const raw = await readBytes(
              source,
              srcLba * SECTOR_SIZE,
              (srcLba + count) * SECTOR_SIZE
            );
            for (let i = 0; i < count; i++) {
              const dstOff = (writtenSectors + i) * SECTOR_SIZE;
              const fileSecIdx = (curLba + i) - op.destStart;
              const patched = op.sectorPatches && op.sectorPatches.get(fileSecIdx);
              if (patched) {
                chunk.set(patched, dstOff);
              } else {
                chunk.set(
                  raw.subarray(i * SECTOR_SIZE, (i + 1) * SECTOR_SIZE),
                  dstOff
                );
              }
              // Rewrite only the 3 BCD address bytes
              const bcd = lbaToBcd(curLba + i);
              chunk[dstOff + 12] = bcd[0];
              chunk[dstOff + 13] = bcd[1];
              chunk[dstOff + 14] = bcd[2];
            }
          } else if (op.type === 'patch') {
            const srcOffsetSectors = curLba - op.destStart;
            const srcLba = op.srcStart + srcOffsetSectors;
            const raw = await readBytes(
              source,
              srcLba * SECTOR_SIZE,
              (srcLba + count) * SECTOR_SIZE
            );
            for (let i = 0; i < count; i++) {
              const dstOff = (writtenSectors + i) * SECTOR_SIZE;
              const fileSecIdx = (curLba + i) - op.destStart;
              const patched = op.sectorPatches.get(fileSecIdx);
              if (patched) {
                chunk.set(patched, dstOff);
              } else {
                chunk.set(
                  raw.subarray(i * SECTOR_SIZE, (i + 1) * SECTOR_SIZE),
                  dstOff
                );
              }
            }
          } else if (op.type === 'patches') {
            for (let i = 0; i < count; i++) {
              const dstOff = (writtenSectors + i) * SECTOR_SIZE;
              const fileSecIdx = (curLba + i) - op.destStart;
              chunk.set(op.sectorPatches.get(fileSecIdx), dstOff);
              const bcd = lbaToBcd(curLba + i);
              chunk[dstOff + 12] = bcd[0];
              chunk[dstOff + 13] = bcd[1];
              chunk[dstOff + 14] = bcd[2];
            }
          }

          writtenSectors += count;
          curLba += count;
          if (curLba >= op.end) {
            opIdx++;
          }
        }

        parts.push(wrapChunksAsBlob ? new Blob([chunk]) : chunk);
        emittedChunks++;
        doneChangedSectors += chunkSectors;
        if (onProgress) {
          onProgress(doneChangedSectors, totalChangedSectors);
        }
      }
    }

    let i = 0;
    while (i < writeOps.length) {
      const opStart = writeOps[i].start;
      if (opStart > cursor) {
        parts.push(slicePart(source, cursor * SECTOR_SIZE, opStart * SECTOR_SIZE));
      }
      // Group contiguous writeOps into a single changed range
      const groupOps = [writeOps[i]];
      let groupEnd = writeOps[i].end;
      i++;
      while (i < writeOps.length && writeOps[i].start === groupEnd) {
        groupOps.push(writeOps[i]);
        groupEnd = writeOps[i].end;
        i++;
      }
      await emitChangedRange(groupOps);
      cursor = groupEnd;
    }

    if (cursor < newImageSectors) {
      parts.push(slicePart(source, cursor * SECTOR_SIZE, newImageSectors * SECTOR_SIZE));
    }

    // Warnings
    const warnings = [];
    if (typeof opts.dataLimit === 'number' && dataEnd > opts.dataLimit) {
      warnings.push(
        `The data now ends at ${formatMmSs(dataEnd + 150)}. Discs burned for early PlayStation 2 consoles should end before ${formatMmSs(opts.dataLimit + 150)}.`
      );
    }
    if (newImageSectors > CDR_80MIN_MAX_SECTORS) {
      warnings.push(
        'This image is too long for an 80-minute CD-R. It still works in an emulator.'
      );
    }

    const moved = Array.from(movedByPath.values());

    return {
      parts,
      sectors: newImageSectors,
      dataEnd,
      moved,
      warnings,
    };
  }

  return {
    SECTOR_SIZE,
    DATA_SIZE,
    open,
    rebuild,
    encodeForm1,
    encodeEmptySector,
    computeEdc,
    computeEcc,
    lbaToBcd,
  };
});
