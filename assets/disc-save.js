(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./disc-image.js'), require('./song-disc.js'), require('./disc-access.js'));
  } else {
    root.DiscSave = factory(root.DiscImage, root.SongDisc, root.DiscAccess);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (defaultDiscImage, defaultSongDisc, defaultDiscAccess) {
  'use strict';

  const FALLBACK_NAME = 'Bust a Groove 2 (modded).bin';
  const FORBIDDEN_WINDOWS_RE = /[<>:"/\\|?*\x00-\x1f]/g;
  const EXE_PATH = 'SLUS_011.59';
  const DEFAULT_SECTOR_SIZE = 2352;
  const DEFAULT_CE_MAX_DATA_END = 319350;
  // With a song longer than its track the data may go on to here (the same number as in song-disc.js); past
  // DEFAULT_CE_MAX_DATA_END the page then warns about early PlayStation 2 consoles.
  const SONG_CE_MAX_DATA_END = 330600;
  const MAX_CHECK_CHUNK_SECTORS = Math.floor((4 * 1024 * 1024) / DEFAULT_SECTOR_SIZE);

  function resolveDiscImage(arg) {
    const di = (arg && typeof arg.open === 'function' && typeof arg.rebuild === 'function')
      ? arg
      : (arg && arg.discImage)
        ? arg.discImage
        : (typeof globalThis !== 'undefined' && globalThis.DiscImage) || defaultDiscImage;
    if (!di || typeof di.open !== 'function' || typeof di.rebuild !== 'function') {
      throw new Error('The disc image writer did not load.');
    }
    return di;
  }

  function resolveSongDisc(arg) {
    const sd = (arg && arg.songDisc)
      ? arg.songDisc
      : (typeof globalThis !== 'undefined' && globalThis.SongDisc) || defaultSongDisc;
    if (!sd || typeof sd.applySongs !== 'function') {
      throw new Error('The song disc writer did not load.');
    }
    return sd;
  }

  function resolveCeArchiveSave(arg) {
    let mod = (arg && arg.ceArchiveSave)
      ? arg.ceArchiveSave
      : (typeof globalThis !== 'undefined' && globalThis.CeArchiveSave) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-archive-save.js');
    }
    if (!mod || typeof mod.build !== 'function' || typeof mod.checkLayout !== 'function') {
      throw new Error('The Community Edition archive writer did not load.');
    }
    return mod;
  }

  function resolveCeIdentity(arg) {
    let mod = (arg && arg.ceIdentity)
      ? arg.ceIdentity
      : (typeof globalThis !== 'undefined' && globalThis.CeIdentity) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-identity.js');
    }
    if (!mod || typeof mod.apply !== 'function' || typeof mod.matchesDisc !== 'function') {
      throw new Error('The Community Edition picture writer did not load.');
    }
    return mod;
  }

  function resolveCeVariantSave(arg) {
    let mod = (arg && arg.ceVariantSave)
      ? arg.ceVariantSave
      : (typeof globalThis !== 'undefined' && globalThis.CeVariantSave) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-variant-save.js');
    }
    if (!mod || typeof mod.prepare !== 'function') {
      throw new Error('The Community Edition custom costume writer did not load.');
    }
    return mod;
  }

  function resolveCeVariantSlots(arg) {
    let mod = (arg && arg.ceVariantSlots)
      ? arg.ceVariantSlots
      : (typeof globalThis !== 'undefined' && globalThis.CeVariantSlots) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./ce-variant-slots.js');
    }
    if (!mod || typeof mod.readDataRow !== 'function') {
      throw new Error('The custom costume engine did not load.');
    }
    return mod;
  }

  function resolveLzbEncode(arg) {
    let mod = (arg && arg.lzbEncode)
      ? arg.lzbEncode
      : (typeof globalThis !== 'undefined' && globalThis.LzbEncode) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./lzb-encode.js');
    }
    if (!mod || typeof mod.encode !== 'function') {
      throw new Error('The portrait compressor did not load.');
    }
    return mod;
  }

  function hasIdentityEdits(identity) {
    if (!identity || typeof identity !== 'object') return false;
    const edits = identity.edits;
    if (!edits || typeof edits !== 'object') return false;
    const hasPictures = Array.isArray(edits.pictures) && edits.pictures.length > 0;
    const hasTitles = Array.isArray(edits.titles) && edits.titles.length > 0;
    const hasVariants = Array.isArray(edits.variants) && edits.variants.length > 0;
    return hasPictures || hasTitles || hasVariants;
  }

  function resolveLocalBust2(arg) {
    let mod = (arg && arg.localBust2)
      ? arg.localBust2
      : (typeof globalThis !== 'undefined' && globalThis.LocalBust2) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./local-bust2.js');
    }
    if (!mod || typeof mod.open !== 'function') {
      throw new Error('The BUST2.BIN reader did not load.');
    }
    return mod;
  }

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/;\d+$/, '').toUpperCase();
  }

  function resolveAddedContent(arg) {
    let mod = (arg && arg.addedContent)
      ? arg.addedContent
      : (typeof globalThis !== 'undefined' && globalThis.AddedContent) || null;
    if (!mod && typeof require === 'function') {
      mod = require('./added-content.js');
    }
    if (
      !mod ||
      typeof mod.checkDisc !== 'function' ||
      typeof mod.place !== 'function' ||
      typeof mod.applyEdits !== 'function' ||
      typeof mod.writesToSectorPatches !== 'function'
    ) {
      throw new Error('The added-costume writer did not load.');
    }
    return mod;
  }

  function mergeSectorPatches(first, second, replacedNorms) {
    const merged = new Map();
    const byNorm = new Map();
    for (const source of [first, second]) {
      if (!source || !(source instanceof Map)) continue;
      for (const [rawPath, patchMap] of source.entries()) {
        if (!patchMap || patchMap.size === 0) continue;
        const norm = normalizePath(rawPath);
        if (replacedNorms && replacedNorms.has(norm)) {
          throw new Error(`Cannot both replace and patch sectors of ${rawPath}.`);
        }
        let key = byNorm.get(norm);
        if (!key) {
          key = rawPath;
          byNorm.set(norm, key);
          merged.set(key, new Map());
        }
        const dest = merged.get(key);
        for (const [secIdx, secBytes] of patchMap.entries()) {
          if (dest.has(secIdx)) {
            throw new Error(`Two changes modify the same sector (${secIdx}) of ${rawPath}.`);
          }
          dest.set(secIdx, secBytes);
        }
      }
    }
    return merged;
  }

  function sectorMatches(got, want, sectorSize, lba, DI) {
    if (got.length !== sectorSize || want.length !== sectorSize) return false;
    for (let i = 0; i < 12; i++) {
      if (got[i] !== want[i]) return false;
    }
    if (typeof DI.lbaToBcd === 'function') {
      const bcd = DI.lbaToBcd(lba);
      if (got[12] !== bcd[0] || got[13] !== bcd[1] || got[14] !== bcd[2]) return false;
    } else if (got[12] !== want[12] || got[13] !== want[13] || got[14] !== want[14]) {
      return false;
    }
    for (let i = 15; i < sectorSize; i++) {
      if (got[i] !== want[i]) return false;
    }
    return true;
  }

  async function computeSha256(bytes, sha256) {
    if (typeof sha256 === 'function') return sha256(bytes);
    const subtle = typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) throw new Error('SHA-256 is unavailable.');
    const buf = bytes instanceof Uint8Array
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      : bytes;
    const digest = await subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
  }

  function fileName(discName) {
    if (typeof discName !== 'string') return FALLBACK_NAME;
    let base = discName.replace(FORBIDDEN_WINDOWS_RE, '').trim().replace(/[. ]+$/, '');
    if (/\.bin$/i.test(base)) {
      base = base.slice(0, -4).trim().replace(/[. ]+$/, '');
    }
    if (!base) return FALLBACK_NAME;
    if (!/\(modded\)$/i.test(base)) base += ' (modded)';
    return `${base}.bin`;
  }

  function cueText(binName) {
    const name = String(binName || '').replace(/[\r\n"]/g, '');
    return `FILE "${name}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`;
  }

  async function openSame(file, storedSha, sha256, discImage) {
    const DI = resolveDiscImage(discImage);
    if (!storedSha || typeof storedSha !== 'string') {
      throw new Error('Cannot check this disc because the open game archive has no checksum.');
    }
    const image = await DI.open(file);
    if (!image.files || !image.files.some(f => f.path === 'BUST2.BIN')) {
      throw new Error('This disc has no BUST2.BIN, so it is not a Bust a Groove 2 disc.');
    }
    const bytes = await image.readFile('BUST2.BIN');
    const actualSha = await computeSha256(bytes, sha256);
    if (String(actualSha || '').toLowerCase() !== storedSha.toLowerCase()) {
      throw new Error('This is a different disc or version than the one you have open.');
    }
    return image;
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async function verifyFile(checkImage, path, expected, sha256) {
    if (!checkImage.files || !checkImage.files.some(f => f.path === path)) {
      throw new Error(`The rebuilt disc check failed: ${path} is missing.`);
    }
    const readBack = await checkImage.readFile(path);
    if (readBack.length !== expected.length) {
      throw new Error(`The rebuilt disc check failed: ${path} size does not match.`);
    }
    if (!bytesEqual(readBack, expected)) {
      throw new Error(`The rebuilt disc check failed: ${path} does not match.`);
    }
    if (typeof sha256 === 'function') {
      const [wantSha, gotSha] = await Promise.all([
        sha256(expected),
        sha256(readBack),
      ]);
      if (String(wantSha || '').toLowerCase() !== String(gotSha || '').toLowerCase()) {
        throw new Error(`The rebuilt disc check failed: ${path} checksum does not match.`);
      }
    }
    return readBack;
  }

  async function verifySectorPatches(blob, checkImage, sectorPatches, DI) {
    const sectorSize = DI.SECTOR_SIZE || DEFAULT_SECTOR_SIZE;
    for (const [rawPath, patchMap] of sectorPatches.entries()) {
      if (!patchMap || patchMap.size === 0) continue;
      const norm = normalizePath(rawPath);
      const entry = Array.isArray(checkImage.files)
        ? checkImage.files.find(f => normalizePath(f.path) === norm)
        : null;
      if (!entry) {
        throw new Error(`The rebuilt disc check failed: ${rawPath} is missing.`);
      }
      const indices = Array.from(patchMap.keys()).sort((a, b) => a - b);
      let pos = 0;
      while (pos < indices.length) {
        const rangeStart = indices[pos];
        let rangeEnd = rangeStart + 1;
        let next = pos + 1;
        while (next < indices.length && indices[next] - rangeEnd <= 64 && indices[next] + 1 - rangeStart <= MAX_CHECK_CHUNK_SECTORS) {
          rangeEnd = indices[next] + 1;
          next++;
        }
        if (rangeEnd > entry.sectors) {
          throw new Error(`The rebuilt disc check failed: ${rawPath} sector ${rangeEnd - 1} is missing.`);
        }
        const byteStart = (entry.lba + rangeStart) * sectorSize;
        const byteEnd = (entry.lba + rangeEnd) * sectorSize;
        const raw = new Uint8Array(await blob.slice(byteStart, byteEnd).arrayBuffer());
        for (let k = pos; k < next; k++) {
          const secIdx = indices[k];
          const want = patchMap.get(secIdx);
          const off = (secIdx - rangeStart) * sectorSize;
          const got = raw.subarray(off, off + sectorSize);
          if (!sectorMatches(got, want, sectorSize, entry.lba + secIdx, DI)) {
            throw new Error(`The rebuilt disc check failed: ${rawPath} sector ${secIdx} does not match.`);
          }
        }
        pos = next;
      }
    }
  }

  function ceErrorText(error) {
    const code = error && typeof error.code === 'string' ? error.code : '';
    const rowTag = error && Number.isInteger(error.row) ? ` [row ${error.row}]` : '';
    if (code === 'DISC_FULL') {
      const sectorsOver = Number(error.sectorsOver) > 0 ? Number(error.sectorsOver) : 1;
      const kb = Math.ceil(sectorsOver * 2);
      return `Your changes need about ${kb} KB more space than this disc has free. Remove a change or use a smaller replacement file, then try again.`;
    }
    if (code === 'AMBIGUOUS_SHARED_ENTRY') {
      return `Two items share one file on the disc, so they cannot be saved with different contents. Change both the same way or leave both unchanged, then try again.${rowTag}`;
    }
    if (code === 'CE_RECORD') {
      return `This item is an added character's file list and cannot be replaced directly. Remove it from your changes and try again.${rowTag}`;
    }
    if (code === 'CE_LIMIT') {
      return `One of your changes is too large for the game's archive format. Make that file smaller or remove it, then try again.${rowTag}`;
    }
    if (code === 'CE_LAYOUT') {
      return `This Community Edition version is not one this page knows, so it cannot safely move files on this disc. Use an unmodified Community Edition disc image or keep changes the same size.${rowTag}`;
    }
    if (code === 'BPE_ROOM') {
      const excessBytes = Number(error.excessBytes) > 0 ? Number(error.excessBytes) : 1;
      const kb = Math.ceil(excessBytes / 1024);
      return `The new character select pictures do not fit by about ${kb} KB. Use simpler pictures or make fewer changes, then try again.`;
    }
    if (error && error.message) {
      return String(error.message);
    }
    return String(error || 'Could not save the disc image.');
  }

  // grow: Map(path -> { sectors }) of the music files that got longer, as given to the disc image writer.
  function verifyOtherFilesUnchanged(origFiles, newFiles, grow) {
    const grownSize = new Map();
    for (const [rawPath, spec] of grow || []) {
      const norm = normalizePath(rawPath);
      const grown = (origFiles || []).find(f => normalizePath(f.path) === norm);
      // Several names can share one place on the disc; they all get the new size.
      for (const f of origFiles || []) {
        if (grown && f.lba === grown.lba) grownSize.set(f.path, spec.sectors * 2048);
      }
    }
    const origMap = new Map();
    for (const f of origFiles || []) {
      origMap.set(f.path, f.size);
    }
    const newMap = new Map();
    for (const f of newFiles || []) {
      newMap.set(f.path, f.size);
    }
    if (origMap.size !== newMap.size) {
      throw new Error('The rebuilt disc check failed: the list of files on the disc changed.');
    }
    for (const [p, size] of origMap.entries()) {
      if (!newMap.has(p)) {
        throw new Error(`The rebuilt disc check failed: ${p} is missing.`);
      }
      const want = grownSize.has(p) ? grownSize.get(p) : size;
      if (p !== 'BUST2.BIN' && p !== EXE_PATH && newMap.get(p) !== want) {
        throw new Error(`The rebuilt disc check failed: ${p} size changed.`);
      }
    }
  }

  async function buildCe(image, ce, options, DI, songs, identity) {
    if (!ce || typeof ce !== 'object') {
      throw new TypeError('CE options must be an object.');
    }
    if (!(ce.stored instanceof Uint8Array)) {
      throw new TypeError('CE stored BUST2.BIN data must be a Uint8Array.');
    }
    if (!Array.isArray(ce.rows)) {
      throw new TypeError('CE rows must be an array.');
    }
    if (typeof ce.encodeRow !== 'function') {
      throw new TypeError('CE encodeRow must be an async function.');
    }

    const changes = new Map();
    const ceRowChanges = new Map();
    for (const item of ce.rows) {
      if (!item || !Number.isInteger(item.row) || !(item.bytes instanceof Uint8Array)) {
        throw new TypeError('Each CE row entry must provide an integer row and Uint8Array bytes.');
      }
      if (changes.has(item.row)) {
        throw new Error(`Row ${item.row} is listed more than once.`);
      }
      changes.set(item.row, item.bytes);
      ceRowChanges.set(item.row, item.bytes);
    }

    if (!image || !image.files || !image.files.some(f => f.path === 'BUST2.BIN')) {
      throw new Error('This disc has no BUST2.BIN, so it is not a Bust a Groove 2 disc.');
    }
    const discBust2 = await image.readFile('BUST2.BIN');
    if (!bytesEqual(discBust2, ce.stored)) {
      throw new Error('This is a different disc or version than the one you have open.');
    }

    const exe = await image.readFile(EXE_PATH);
    const CeArchiveSave = resolveCeArchiveSave(options);
    const LocalBust2 = resolveLocalBust2(options);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    // A disc saved with a long song before can already end past the usual limit; it must stay editable.
    const pastUsualEnd = image.dataEnd > DEFAULT_CE_MAX_DATA_END;
    let maxDataEnd = options.maxDataEnd !== undefined ? options.maxDataEnd
      : pastUsualEnd ? SONG_CE_MAX_DATA_END : DEFAULT_CE_MAX_DATA_END;
    let grow = null;

    let CeIdentity = null;
    if (identity) {
      CeIdentity = resolveCeIdentity(options);
      const okMap = await CeIdentity.matchesDisc(identity.map, { exe, archive: ce.stored });
      if (!okMap) {
        throw new Error('The picture list does not belong to this Community Edition version.');
      }
    }

    let workExe = exe;
    let exeChanged = false;
    let sectorPatches = null;
    let songWarnings = [];
    let identityWarnings = [];
    let identityResult = null;
    let openedStored = null;
    async function openStored() {
      if (!openedStored) {
        openedStored = await LocalBust2.open(ce.stored);
      }
      return openedStored;
    }
    let identityTouchedRows = null;
    const readRow = async (r) => {
      if (identityTouchedRows) identityTouchedRows.add(r);
      if (changes.has(r)) return changes.get(r);
      const opened = await openStored();
      return opened.read(r);
    };
    async function discRowLength(row) {
      const opened = await openStored();
      if (Array.isArray(opened.entries) && opened.entries[row]) {
        return opened.entries[row].size;
      }
      return (await opened.read(row)).length;
    }

    if (Array.isArray(songs) && songs.length > 0) {
      const SD = resolveSongDisc(options);
      const chartRows = CeArchiveSave.chartRows({ archive: ce.stored, exe });
      await openStored();
      const applied = await SD.applyCeSongs(image, songs, { exe, readRow, chartRows });
      for (const [row, bytes] of applied.rows.entries()) {
        changes.set(row, bytes);
      }
      workExe = applied.exe;
      exeChanged = Boolean(applied.exeChanged);
      if (applied.sectorPatches && applied.sectorPatches.size > 0) {
        sectorPatches = applied.sectorPatches;
      }
      if (applied.grow && applied.grow.size > 0) {
        grow = applied.grow;
        if (options.maxDataEnd === undefined) maxDataEnd = SONG_CE_MAX_DATA_END;
      }
      if (Array.isArray(applied.warnings) && applied.warnings.length > 0) {
        songWarnings = applied.warnings;
      }
    }

    let variantPlan = null;
    let variantSlotsMod = null;
    let savedVariantSpecs = null;
    if (identity) {
      if (onProgress) onProgress('identity');
      const edits = identity.edits || {};
      const hasPicOrTitle = (Array.isArray(edits.pictures) && edits.pictures.length > 0) ||
        (Array.isArray(edits.titles) && edits.titles.length > 0);
      const hasVariants = Array.isArray(edits.variants) && edits.variants.length > 0;
      const pictureAppliedRows = new Set();
      let applied = null;

      if (hasPicOrTitle) {
        const touched = new Set();
        identityTouchedRows = touched;
        try {
          applied = await CeIdentity.apply(identity.map, edits, { exe: workExe, readRow });
        } catch (err) {
          identityTouchedRows = null;
          for (const row of touched) {
            if (ceRowChanges.has(row) && ceRowChanges.get(row).length !== await discRowLength(row)) {
              throw new Error(`Row ${row} was replaced with a file of another size, so its pictures cannot be changed. Remove one of the two changes.`);
            }
          }
          throw err;
        }
        identityTouchedRows = null;

        if (applied && applied.rows) {
          for (const row of applied.rows.keys()) {
            if (ceRowChanges.has(row) && ceRowChanges.get(row).length !== await discRowLength(row)) {
              throw new Error(`Row ${row} was replaced with a file of another size, so its pictures cannot be changed. Remove one of the two changes.`);
            }
          }
          for (const [row, bytes] of applied.rows.entries()) {
            changes.set(row, bytes);
            pictureAppliedRows.add(row);
          }
        }
        if (applied && applied.exeChanged && applied.exe instanceof Uint8Array) {
          workExe = applied.exe;
          exeChanged = true;
        }
        if (applied && Array.isArray(applied.warnings) && applied.warnings.length > 0) {
          identityWarnings = applied.warnings;
        }
      }

      identityResult = {
        changedIds: applied && Array.isArray(applied.changedIds) ? applied.changedIds.slice() : [],
      };

      if (hasVariants) {
        const CeVariantSave = resolveCeVariantSave(options);
        variantSlotsMod = resolveCeVariantSlots(options);
        const LzbEncode = resolveLzbEncode(options);
        const encodeLzb = (bytes) => {
          const packed = LzbEncode.encode(bytes);
          if (packed === null) return null;
          if (typeof LzbEncode.verifyInPlace === 'function' && !LzbEncode.verifyInPlace(packed, bytes)) {
            throw new Error('A custom costume portrait failed its compression check.');
          }
          return packed;
        };

        const mapVariants = identity.map && identity.map.variants;
        const slotData = mapVariants && mapVariants.slot_data;
        const customSlots = mapVariants && Array.isArray(mapVariants.custom_slots) ? mapVariants.custom_slots : null;
        if (slotData && Number.isInteger(slotData.row)) {
          if (ceRowChanges.has(slotData.row) || pictureAppliedRows.has(slotData.row)) {
            throw new Error(`Row ${slotData.row} holds custom costume data and cannot also be replaced directly. Remove one of the two changes.`);
          }
        }
        if (customSlots) {
          const kinds = ['tex1', 'tex2', 'model1', 'ending_model', 'model2'];
          for (const s of customSlots) {
            if (!s) continue;
            if (s.files) {
              for (const kind of kinds) {
                const r = s.files[kind];
                if (Number.isInteger(r) && (ceRowChanges.has(r) || pictureAppliedRows.has(r))) {
                  throw new Error(`Row ${r} belongs to a custom costume slot and cannot also be replaced directly. Remove one of the two changes.`);
                }
              }
            }
            if (s.versus && Array.isArray(s.versus.rows)) {
              for (const r of s.versus.rows) {
                if (Number.isInteger(r) && (ceRowChanges.has(r) || pictureAppliedRows.has(r))) {
                  throw new Error(`Row ${r} belongs to a custom costume slot and cannot also be replaced directly. Remove one of the two changes.`);
                }
              }
            }
          }
        }

        variantPlan = await CeVariantSave.prepare(identity.map, edits.variants, {
          readRow,
          encodeLzb,
          slots: variantSlotsMod,
          identity: CeIdentity,
        });
        for (const [row, bytes] of variantPlan.rows.entries()) {
          changes.set(row, bytes);
        }
        savedVariantSpecs = edits.variants.map((v) => ({
          slot: v.slot,
          object: v.object,
          variant: v.variant,
        })).sort((a, b) => a.slot - b.slot);
        identityResult.variants = savedVariantSpecs.map((v) => v.slot);
      }
    }

    let packedDone = 0;
    let packedTotal = 0;
    const wrappedEncodeRow = async (bytes, row, total) => {
      if (typeof total === 'number') {
        packedTotal = total;
      } else if (packedTotal < packedDone + 1) {
        packedTotal = changes.size;
      }
      if (onProgress) {
        onProgress('packing', { done: packedDone, total: packedTotal, row });
      }
      const res = await ce.encodeRow(bytes);
      packedDone++;
      return res;
    };

    let built = await CeArchiveSave.build({
      archive: ce.stored,
      exe: workExe,
      changes,
      encodeRow: wrappedEncodeRow,
      allowMove: true,
    });
    if (onProgress) {
      onProgress('packing', { done: packedDone, total: packedDone, row: null });
    }

    function readArchiveEntryBytes(archiveBytes, row) {
      const dv = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength);
      const offset = dv.getUint32(8 + row * 8, true);
      const rawSize = dv.getUint32(12 + row * 8, true);
      const entry = CeArchiveSave.ramEntry(offset, rawSize);
      const out = new Uint8Array(4);
      new DataView(out.buffer).setUint32(0, entry, true);
      return out;
    }

    if (variantPlan) {
      const dataRowBytes = variantPlan.finish((row) => readArchiveEntryBytes(built.archive, row));
      const pass2 = await CeArchiveSave.build({
        archive: built.archive,
        exe: built.exe,
        changes: new Map([[variantPlan.dataRow, dataRowBytes]]),
        encodeRow: async () => null,
        allowMove: true,
      });
      for (const m of pass2.report.moved) {
        if (m.row !== variantPlan.dataRow) {
          throw new Error(`Saving custom costume data unexpectedly moved row ${m.row}.`);
        }
      }
      for (const r of pass2.report.inPlace) {
        if (r !== variantPlan.dataRow) {
          throw new Error(`Saving custom costume data unexpectedly changed row ${r}.`);
        }
      }
      changes.set(variantPlan.dataRow, dataRowBytes);
      built = {
        archive: pass2.archive,
        exe: pass2.exe,
        exeChanged: Boolean(built.exeChanged || pass2.exeChanged),
        report: {
          inPlace: built.report.inPlace.concat(pass2.report.inPlace),
          moved: built.report.moved.concat(pass2.report.moved),
          growthSectors: built.report.growthSectors + pass2.report.growthSectors,
        },
      };
    }

    const replacements = {};
    if (changes.size > 0) {
      replacements['BUST2.BIN'] = built.archive;
    }
    if (exeChanged || built.exeChanged) {
      replacements[EXE_PATH] = built.exe;
    }

    let sawWriting = false;
    const rebuildOpts = { maxDataEnd };
    if (sectorPatches) {
      rebuildOpts.sectorPatches = sectorPatches;
    }
    if (grow) rebuildOpts.grow = grow;
    if (grow || pastUsualEnd) rebuildOpts.dataLimit = DEFAULT_CE_MAX_DATA_END;
    if (onProgress) {
      rebuildOpts.onProgress = (done, total) => {
        sawWriting = true;
        onProgress('writing', { done, total });
      };
    }

    const rebuilt = await DI.rebuild(image, replacements, rebuildOpts);
    if (onProgress && !sawWriting) {
      onProgress('writing', { done: 0, total: 0 });
    }

    const blob = new Blob(rebuilt.parts, { type: 'application/octet-stream' });

    if (onProgress) onProgress('checking');
    const checkImage = await DI.open(blob);
    const readBackBust2 = await verifyFile(checkImage, 'BUST2.BIN', built.archive, options.sha256);
    const readBackExe = await verifyFile(checkImage, EXE_PATH, built.exe, options.sha256);
    const layoutCheck = CeArchiveSave.checkLayout({ archive: readBackBust2, exe: readBackExe });
    if (!layoutCheck.ok) {
      throw new Error(`The rebuilt disc check failed: BUST2.BIN tables do not match (${layoutCheck.issues[0]}).`);
    }
    const openedBust2 = await LocalBust2.open(readBackBust2);
    for (const [row, wanted] of changes.entries()) {
      const got = await openedBust2.read(row);
      if (!bytesEqual(got, wanted)) {
        throw new Error(`The rebuilt disc check failed: BUST2.BIN row ${row} does not match.`);
      }
    }
    if (variantPlan) {
      const readDv = new DataView(readBackBust2.buffer, readBackBust2.byteOffset, readBackBust2.byteLength);
      const origDv = new DataView(ce.stored.buffer, ce.stored.byteOffset, ce.stored.byteLength);
      const dataRawSize = readDv.getUint32(12 + variantPlan.dataRow * 8, true);
      if ((dataRawSize & 0x80000000) !== 0) {
        throw new Error('The rebuilt disc check failed: custom costume data was stored packed.');
      }
      const gotDataRow = await openedBust2.read(variantPlan.dataRow);
      const readRecords = variantSlotsMod.readDataRow(identity.map, gotDataRow);
      const recordBySlot = new Map(readRecords.map((r) => [r.slot, r]));
      const customSlots = identity.map.variants.custom_slots;
      const families = identity.map.variants.families;
      const kinds = ['tex1', 'tex2', 'model1', 'ending_model', 'model2'];
      for (const spec of savedVariantSpecs) {
        const rec = recordBySlot.get(spec.slot);
        if (!rec) {
          throw new Error(`The rebuilt disc check failed: custom costume slot ${spec.slot} is missing.`);
        }
        const slotInfo = customSlots.find((s) => s.slot === spec.slot);
        const fam = families.find((f) => f.object === spec.object);
        const base = fam.variants[spec.variant];
        const sameModel = base.files.model[0] === base.files.model[1];
        const hasEnding = base.files.ending !== null && base.files.ending !== undefined;
        const expectedRows = {
          tex1: slotInfo.files.tex1,
          tex2: slotInfo.files.tex2,
          model1: slotInfo.files.model1,
          ending_model: hasEnding ? slotInfo.files.ending_model : slotInfo.files.model1,
          model2: sameModel ? slotInfo.files.model1 : slotInfo.files.model2,
        };
        for (const kind of kinds) {
          const wantEntry = readArchiveEntryBytes(readBackBust2, expectedRows[kind]);
          if (!bytesEqual(rec.entries[kind], wantEntry)) {
            throw new Error(`The rebuilt disc check failed: custom costume slot ${spec.slot} points to the wrong file.`);
          }
        }
      }
      const origOpened = await openStored();
      for (const s of customSlots) {
        if (s.used) continue;
        for (const kind of kinds) {
          const r = s.files[kind];
          if (changes.has(r)) continue;
          if (readDv.getUint32(8 + r * 8, true) !== origDv.getUint32(8 + r * 8, true) ||
              readDv.getUint32(12 + r * 8, true) !== origDv.getUint32(12 + r * 8, true)) {
            throw new Error(`The rebuilt disc check failed: unused custom slot row ${r} moved.`);
          }
          const origRowBytes = await origOpened.read(r);
          const newRowBytes = await openedBust2.read(r);
          if (!bytesEqual(newRowBytes, origRowBytes)) {
            throw new Error(`The rebuilt disc check failed: unused custom slot row ${r} changed.`);
          }
        }
      }
    }
    if (sectorPatches) {
      await verifySectorPatches(blob, checkImage, sectorPatches, DI);
    }
    verifyOtherFilesUnchanged(image.files, checkImage.files, grow);

    const result = {
      blob,
      moved: rebuilt.moved,
      warnings: (rebuilt.warnings || []).concat(songWarnings, identityWarnings),
      sectors: rebuilt.sectors,
      ce: {
        inPlace: built.report.inPlace,
        moved: built.report.moved,
        growthSectors: built.report.growthSectors,
        dataEnd: rebuilt.dataEnd,
        freeSectors: maxDataEnd - rebuilt.dataEnd,
      },
    };
    if (identityResult) {
      result.identity = identityResult;
    }
    return result;
  }

  // Names and pictures on an original disc. Every changed row keeps its size, so it is written back where it lies.
  async function applyOriginalIdentity(image, identity, archive, exe, options) {
    const edits = identity.edits || {};
    if ((Array.isArray(edits.titles) && edits.titles.length > 0) || (Array.isArray(edits.variants) && edits.variants.length > 0)) {
      throw new Error('Song titles and costume slots can only be changed on a Community Edition disc.');
    }
    const CeIdentity = resolveCeIdentity(options);
    const LocalBust2 = resolveLocalBust2(options);
    const discArchive = await image.readFile('BUST2.BIN');
    if (!await CeIdentity.matchesDisc(identity.map, { exe: await image.readFile(EXE_PATH), archive: discArchive })) {
      throw new Error('The picture list does not belong to this disc.');
    }
    const before = await LocalBust2.open(discArchive);
    const now = await LocalBust2.open(archive);
    const readRow = async (row) => {
      if (before.entries[row] && now.entries[row] && now.entries[row].size !== before.entries[row].size) {
        throw new Error(`Row ${row} was replaced with a file of another size, so its pictures cannot be changed. Remove one of the two changes.`);
      }
      return now.read(row);
    };
    const applied = await CeIdentity.apply(identity.map, edits, { exe, readRow });
    const out = archive.slice();
    for (const [row, bytes] of applied.rows.entries()) {
      const entry = now.entries[row];
      if (entry.compressed || bytes.length !== entry.size) {
        throw new Error(`The changed pictures of row ${row} do not fit in their place on the disc.`);
      }
      out.set(bytes, entry.offset);
    }
    return {
      archive: out,
      exe: applied.exeChanged ? applied.exe : exe,
      warnings: Array.isArray(applied.warnings) ? applied.warnings : [],
      changedIds: Array.isArray(applied.changedIds) ? applied.changedIds.slice() : [],
    };
  }

  // Added songs get the unused music tracks: the longest audio the roomiest one. Their order in the menu stays.
  // fits: false when one is longer than its track, so the disc has to make room (applySongs).
  async function prepareAddedSongs(image, patch, list, AC, SD, options) {
    const songs = [];
    const audio = [];
    let fits = true;
    if (!list.length) return { songs, audio, fits };
    const SC = options.songChart || (typeof SongChart !== 'undefined' ? SongChart : null) ||
      (typeof require === 'function' ? require('./song-chart.js') : null);
    if (!SC) throw new Error('The song chart writer did not load.');
    if (!patch.songs) throw new Error('This version of the patch cannot add songs.');
    if (list.length > patch.songs.tracks.length) {
      throw new Error(`An original disc has room for ${patch.songs.tracks.length} added songs.`);
    }
    const room = [];
    for (const track of patch.songs.tracks) room.push({ track, sectors: await SD.capacity(image, track) });
    room.sort((a, b) => b.sectors - a.sectors || a.track - b.track);
    const byLength = list.map((song, index) => {
      if (!song || !(song.xa instanceof Uint8Array) || !song.xa.length || song.xa.length % 2336 !== 0) {
        throw new Error(`${(song && song.name) || 'An added song'} has no usable audio.`);
      }
      return { song, index, sectors: song.xa.length / 2336 };
    }).sort((a, b) => b.sectors - a.sectors || a.index - b.index);
    byLength.forEach(({ song, index, sectors }, k) => {
      if (sectors > room[k].sectors) fits = false;
      if (song.seconds > sectors * 2016 / 37800) throw new Error(`${song.name}: the stop time is after the end of its audio.`);
      const track = room[k].track;
      songs[index] = AC.makeSong({ patch, track, name: song.name, seconds: song.seconds, chart: SC.encodeChart(song.chart) });
      audio[index] = { track, xa: song.xa };
    });
    return { songs, audio, fits };
  }

  // Last check before a disc is written: only the discs these tools can change (disc-access.js).
  function assertEditableImage(image) {
    const DA = defaultDiscAccess || (typeof globalThis !== 'undefined' && globalThis.DiscAccess);
    if (!DA) throw new Error('The disc version check did not load. Reload the page and try again.');
    DA.assertEditable(DA.ofFiles(image && image.files));
  }

  async function build(image, archiveBytes, opts) {
    assertEditableImage(image);
    const options = opts || {};
    const DI = resolveDiscImage(options);
    const songs = Array.isArray(options.songs) ? options.songs : [];
    const identity = hasIdentityEdits(options.identity) ? options.identity : null;
    let added = options.added || null;

    if (options.ce) {
      if (added) {
        throw new Error('New costumes can only be added to an original North American disc.');
      }
      return buildCe(image, options.ce, options, DI, songs, identity);
    }

    if (!(archiveBytes instanceof Uint8Array)) {
      throw new TypeError('Archive data must be a Uint8Array.');
    }

    let AC = null;
    let addedWrites = null;
    let addedSongs = { songs: [], audio: [], fits: true };
    let needsAddedModule = false;
    if (added) {
      if (typeof added !== 'object' || !added.patch || !Array.isArray(added.costumes)) {
        throw new TypeError('Added costume options must provide a patch and a costumes array.');
      }
      AC = resolveAddedContent(options);
      const hasComputer = added.computer === true;
      if (hasComputer) added = { ...added, patch: AC.withComputer(added.patch) };
      if (Array.isArray(added.songs) && added.songs.length) {
        addedSongs = await prepareAddedSongs(image, added.patch, added.songs, AC, resolveSongDisc(options), options);
      }
      const songSelectOff = added.songSelect === false;
      const hasAddedStages = Array.isArray(added.stages) && added.stages.length > 0;
      needsAddedModule = hasComputer || !songSelectOff || added.costumes.length > 0 || hasAddedStages;
      if (needsAddedModule) {
        const songsForPlace = songSelectOff ? [] : addedSongs.songs;
        let placeOpts = hasAddedStages ? { stages: added.stages } : null;
        if (added.patch.portraits && Number.isInteger(added.patch.portraits.row) && added.patch.portraits.row >= 0) {
          const dirOff = 8 + 8 * added.patch.portraits.row;
          if (dirOff + 8 <= archiveBytes.length) {
            const view = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength);
            placeOpts = { ...placeOpts, portraitRowBytes: view.getUint32(dirOff + 4, true) };
          }
        }
        addedWrites = placeOpts
          ? AC.place(added.patch, added.costumes, songsForPlace, placeOpts)
          : AC.place(added.patch, added.costumes, songsForPlace);
      }
      const discCheck = await AC.checkDisc(image, added.patch, needsAddedModule ? addedWrites : []);
      if (!discCheck.ok) {
        const err = new Error(discCheck.reason);
        if (discCheck.code) err.code = discCheck.code;
        throw err;
      }
    }

    let replacements = { 'BUST2.BIN': archiveBytes };
    let rebuildOpts = {};
    let expectedArchive = archiveBytes;
    let expectedExe = null;
    let sectorPatches = null;

    let grow = null;
    let addedAudioPlaced = false;

    if (songs.length > 0 || !addedSongs.fits) {
      const SD = resolveSongDisc(options);
      // The added content lies at a fixed sector of DUMMY.BIN, behind the music, so longer music then goes to the end.
      const applied = await SD.applySongs(image, songs, {
        archive: archiveBytes,
        extraAudio: addedSongs.audio,
        place: needsAddedModule ? 'end' : 'order',
      });
      if (applied.grow && applied.grow.size > 0) grow = applied.grow;
      addedAudioPlaced = Boolean(applied.extraPlaced);
      replacements = applied.replacements;
      sectorPatches = applied.sectorPatches;
      expectedArchive = replacements.has('BUST2.BIN') ? replacements.get('BUST2.BIN') : archiveBytes;
      expectedExe = replacements.has(EXE_PATH) ? replacements.get(EXE_PATH) : null;
      if (sectorPatches && sectorPatches.size > 0) {
        rebuildOpts = { sectorPatches };
      }
    }

    let identityResult = null;
    if (identity) {
      if (typeof options.onProgress === 'function') options.onProgress('identity');
      const exeNow = expectedExe !== null ? expectedExe : await image.readFile(EXE_PATH);
      identityResult = await applyOriginalIdentity(image, identity, expectedArchive, exeNow, options);
      replacements = replacements instanceof Map ? new Map(replacements) : new Map(Object.entries(replacements));
      replacements.set('BUST2.BIN', identityResult.archive);
      expectedArchive = identityResult.archive;
      if (identityResult.exe !== exeNow) {
        replacements.set(EXE_PATH, identityResult.exe);
        expectedExe = identityResult.exe;
      }
    }

    if (added) {
      if (needsAddedModule) {
        const finalArchive = AC.applyEdits(added.patch, 'BUST2.BIN', expectedArchive);
        const baseExe = expectedExe !== null ? expectedExe : await image.readFile(EXE_PATH);
        let finalExe = AC.applyEdits(added.patch, EXE_PATH, baseExe);
        if (addedSongs.songs.length) finalExe = AC.applySongLengths(added.patch, EXE_PATH, finalExe, addedSongs.songs);

        const nextReplacements = replacements instanceof Map
          ? new Map(replacements)
          : new Map(Object.entries(replacements));
        nextReplacements.set('BUST2.BIN', finalArchive);
        nextReplacements.set(EXE_PATH, finalExe);
        replacements = nextReplacements;
        expectedArchive = finalArchive;
        expectedExe = finalExe;
      } else if (addedSongs.songs.length) {
        const baseExe = expectedExe !== null ? expectedExe : await image.readFile(EXE_PATH);
        const finalExe = AC.applySongLengths(added.patch, EXE_PATH, baseExe, addedSongs.songs);

        const nextReplacements = replacements instanceof Map
          ? new Map(replacements)
          : new Map(Object.entries(replacements));
        nextReplacements.set(EXE_PATH, finalExe);
        replacements = nextReplacements;
        expectedExe = finalExe;
      }

      const replacedNorms = new Set();
      const replKeys = replacements instanceof Map ? replacements.keys() : Object.keys(replacements);
      for (const key of replKeys) {
        replacedNorms.add(normalizePath(key));
      }
      if (needsAddedModule) {
        const spaceFiles = [];
        if (added.patch.space && added.patch.space.file) spaceFiles.push(added.patch.space.file);
        if (added.patch.module && added.patch.module.file) spaceFiles.push(added.patch.module.file);
        const addedSectorPatches = await AC.writesToSectorPatches(image, addedWrites, spaceFiles);
        sectorPatches = mergeSectorPatches(sectorPatches, addedSectorPatches, replacedNorms);
      }
      for (const { track, xa } of addedAudioPlaced ? [] : addedSongs.audio) {
        const SD = resolveSongDisc(options);
        const one = new Map([[SD.xaPath(track), await SD.xaPatches(image, track, xa)]]);
        sectorPatches = mergeSectorPatches(sectorPatches, one, replacedNorms);
      }
      if (sectorPatches && sectorPatches.size > 0) {
        rebuildOpts = { ...rebuildOpts, sectorPatches };
      }
    }

    if (grow) rebuildOpts = { ...rebuildOpts, grow, dataLimit: DEFAULT_CE_MAX_DATA_END };
    const rebuilt = await DI.rebuild(image, replacements, rebuildOpts);
    const blob = new Blob(rebuilt.parts, { type: 'application/octet-stream' });

    if (typeof options.onProgress === 'function') options.onProgress('checking');
    const checkImage = await DI.open(blob);
    if (added && needsAddedModule && added.patch && added.patch.files) {
      for (const [fileName, info] of Object.entries(added.patch.files)) {
        const norm = normalizePath(fileName);
        const entry = Array.isArray(checkImage.files)
          ? checkImage.files.find(f => normalizePath(f.path) === norm)
          : null;
        if (!entry || entry.lba !== info.first_sector) {
          throw new Error(
            'Your other changes make the game archive larger, which moves the place where new costumes are stored. Remove a replacement and try again.'
          );
        }
      }
    }
    await verifyFile(checkImage, 'BUST2.BIN', expectedArchive, options.sha256);
    if (expectedExe !== null) {
      await verifyFile(checkImage, EXE_PATH, expectedExe, options.sha256);
    }
    if (sectorPatches && sectorPatches.size > 0) {
      await verifySectorPatches(blob, checkImage, sectorPatches, DI);
    }
    if (grow) verifyOtherFilesUnchanged(image.files, checkImage.files, grow);

    const result = {
      blob,
      moved: rebuilt.moved,
      warnings: identityResult ? (rebuilt.warnings || []).concat(identityResult.warnings) : rebuilt.warnings,
      sectors: rebuilt.sectors,
    };
    if (identityResult) result.identity = { changedIds: identityResult.changedIds };
    return result;
  }

  return {
    fileName,
    cueText,
    openSame,
    build,
    ceErrorText,
  };
});
