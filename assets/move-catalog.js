/* Browser builder for the Move Studio command catalog (bag2-move-catalog/v1).
   Pure functions on Uint8Array; no network, storage, or DOM. */
(function (root, factory) {
  const engine = typeof module === 'object' && module.exports
    ? require('./move-engine-data.js')
    : root.MoveEngineData;
  const api = factory(engine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MoveCatalog = api;
})(globalThis, function (MoveEngineData) {
  'use strict';

  function hexAddr(addr) {
    return '0x' + (addr >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }

  function hexBytes(buf, start, len) {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += buf[start + i].toString(16).padStart(2, '0');
    }
    return out;
  }

  function groupOf(id) {
    if (id <= 42) return 'turn';
    if (id <= 52) return 'single';
    if (id <= 64) return 'pair';
    return 'chain';
  }

  function build(opts) {
    const engine = MoveEngineData || globalThis.MoveEngineData;
    if (!engine || !engine.internals || typeof engine.detectCommandLayout !== 'function') {
      throw new Error('MoveEngineData is required to build a move catalog.');
    }

    const {
      BUTTONS, MODES, IDS, SLOT_FIRST, ROSTER_FIRST,
      u32, ex, hasMagic,
      readArchiveTable, readSequence, parseRecordBlocks, readFromBlocks
    } = engine.internals;

    const { bust2, exe, catalog, id } = opts || {};
    if (!(bust2 instanceof Uint8Array)) throw new Error('Expected BUST2.BIN as a Uint8Array.');
    if (!(exe instanceof Uint8Array)) throw new Error('Expected executable as a Uint8Array.');
    if (!hasMagic(exe, 0, 'PS-X EXE')) throw new Error('Executable does not start with PS-X EXE.');
    if (!catalog || !Array.isArray(catalog.characters)) {
      throw new Error('Expected a dancer catalog from LocalCatalog.build.');
    }

    const toc = readArchiveTable(bust2);
    const layout = engine.detectCommandLayout(exe);
    if (catalog.build && catalog.build.layout === 'jp' && layout.kind !== 'jp') {
      throw new Error('The button inputs of this Japanese version are not known.');
    }
    const modeEntries = Object.entries(MODES);
    const rowCache = new Map();

    function directDbiMembers(entry) {
      if (rowCache.has(entry)) return rowCache.get(entry);
      const res = { members: [], reason: null };
      if (!Number.isInteger(entry) || entry < 0 || entry >= toc.length) {
        res.reason = 'Archive row is out of range.';
        rowCache.set(entry, res);
        return res;
      }
      const [off, size] = toc[entry];
      const slice = bust2.subarray(off, off + size);
      if (slice.byteLength < 8 || (!hasMagic(slice, 0, 'DFS_') && !hasMagic(slice, 0, 'DF2_'))) {
        res.reason = 'Archive row is not a DFS_/DF2_ container with direct members.';
        rowCache.set(entry, res);
        return res;
      }
      const n = u32(slice, 4);
      if (n === 0 || n > 4096 || 8 + 8 * n > slice.byteLength) {
        res.reason = 'Archive row container directory is invalid or truncated.';
        rowCache.set(entry, res);
        return res;
      }
      for (let i = 0; i < n; i++) {
        const mOff = u32(slice, 8 + 8 * i), mSize = u32(slice, 12 + 8 * i);
        if (mOff + mSize > slice.byteLength) continue;
        const member = slice.subarray(mOff, mOff + mSize);
        if (member.byteLength < 12 || !hasMagic(member, 0, 'DBI_')) continue;
        const len = u32(member, 4);
        if (12 + len > member.byteLength) continue;
        res.members.push({ childPath: '/' + i, body: member.subarray(12, 12 + len) });
      }
      if (!res.members.length) res.reason = 'Archive row has no valid direct DBI_ members.';
      rowCache.set(entry, res);
      return res;
    }

    function resolveSideTables(readTablePtr, sideIdx) {
      const tables = {};
      for (const [, cfg] of modeEntries) {
        const pair = [null, null];
        for (let which = 0; which < 2; which++) {
          const info = readTablePtr(which, cfg, sideIdx);
          if (!info || info.tableAddr === null) return null;
          pair[which] = {
            exePtrHex: hexAddr(info.exePtrAddr),
            tableAddr: info.tableAddr,
            tableHex: hexAddr(info.tableAddr)
          };
        }
        tables[cfg] = pair;
      }
      return tables;
    }

    function readCopy(tableInfo, body, base, entry, childPath, costume, side) {
      const baseHex = hexAddr(base);
      const byMode = {};
      for (const [mode, cfg] of modeEntries) {
        const variants = new Array(IDS.length);
        for (let i = 0; i < IDS.length; i++) {
          const mid = IDS[i];
          const which = mid < 50 ? 0 : 1;
          const info = tableInfo[cfg][which];
          const first = which === 0 ? 0 : 50;
          const ptrAddr = (info.tableAddr + (mid - first) * 4) >>> 0;
          const ptrOffset = ptrAddr - base;
          if (ptrOffset < 0 || ptrOffset + 4 > body.byteLength) return null;
          const seqAddr = u32(body, ptrOffset);
          const seqOffset = seqAddr - base;
          const inputs = readSequence(body, seqOffset);
          if (!inputs) return null;
          variants[i] = {
            costume,
            side,
            inputs,
            source: {
              file: 'BUST2.BIN',
              entry,
              child_path: childPath,
              overlay_base: baseHex,
              exe_table_pointer_address: info.exePtrHex,
              table_address: info.tableHex,
              pointer_address: hexAddr(ptrAddr),
              pointer_offset: ptrOffset,
              sequence_address: hexAddr(seqAddr),
              sequence_offset: seqOffset,
              expected_pointer_hex: hexBytes(body, ptrOffset, 4),
              expected_sequence_hex: hexBytes(body, seqOffset, (inputs.length + 1) * 2)
            }
          };
        }
        byMode[mode] = variants;
      }
      return byMode;
    }

    const characters = [];
    const missing = [];
    const skipped = [];

    for (const ch of catalog.characters) {
      if (!ch || typeof ch !== 'object') {
        missing.push({ id: -1, name: 'Unknown dancer', reason: 'Invalid dancer entry in catalog.' });
        continue;
      }
      const cid = Number(ch.id);
      const name = ch.name || `Dancer ${cid}`;
      if (!Number.isInteger(cid)) {
        missing.push({ id: Number.isFinite(cid) ? cid : -1, name, reason: 'Invalid dancer id.' });
        continue;
      }

      const gameId = cid === 19 && layout.kind === 'ce' ? 0 : cid;
      let readTablePtr = null;

      if (cid >= ROSTER_FIRST) {
        if (layout.kind !== 'ce') {
          missing.push({ id: cid, name, reason: 'Roster command tables require the Community Edition layout.' });
          continue;
        }
        const blocks = parseRecordBlocks(bust2, toc, cid);
        if (!blocks) {
          missing.push({ id: cid, name, reason: 'Could not read this dancer’s roster record.' });
          continue;
        }
        readTablePtr = (which, cfg, sideIdx) => {
          const tb = which === 0 ? layout.short : layout.long;
          const exePtrAddr = (tb + (SLOT_FIRST + sideIdx) * 32 + cfg * 8 + sideIdx * 4) >>> 0;
          return { exePtrAddr, tableAddr: readFromBlocks(blocks[sideIdx], exePtrAddr) };
        };
      } else if (cid < 0 || cid >= layout.ids) {
        missing.push({ id: cid, name, reason: 'No command table entry for this dancer id.' });
        continue;
      } else {
        readTablePtr = (which, cfg, sideIdx) => {
          const tb = which === 0 ? layout.short : layout.long;
          const exePtrAddr = (tb + cid * 32 + cfg * 8 + sideIdx * 4) >>> 0;
          const off = ex(exePtrAddr);
          const tableAddr = off >= 0 && off + 4 <= exe.byteLength ? u32(exe, off) : null;
          return { exePtrAddr, tableAddr };
        };
      }

      const sideTables = [
        resolveSideTables(readTablePtr, 0),
        resolveSideTables(readTablePtr, 1)
      ];

      const charModes = {};
      for (const [mode] of modeEntries) {
        charModes[mode] = IDS.map(mid => ({ id: mid, group: groupOf(mid), variants: [] }));
      }

      const costumes = Array.isArray(ch.costumes) ? ch.costumes : [];
      const seenCopies = new Set();
      const copyCache = new Map();
      let variantCount = 0;
      let sawMultiple = false;

      for (let cosIdx = 0; cosIdx < costumes.length; cosIdx++) {
        const cos = costumes[cosIdx];
        for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
          const side = sideIdx + 1;
          const sideInfo = cos && Array.isArray(cos.sides) ? cos.sides[sideIdx] : null;
          if (!sideInfo || !Number.isInteger(sideInfo.overlay_row)) {
            skipped.push({ id: cid, costume: cosIdx, side, reason: 'No overlay row for this costume and side.' });
            continue;
          }
          const tableInfo = sideTables[sideIdx];
          if (!tableInfo) {
            skipped.push({ id: cid, costume: cosIdx, side, reason: 'Command table pointers for this side could not be read.' });
            continue;
          }

          const entry = sideInfo.overlay_row;
          const cacheKey = `${entry}:${sideIdx}`;
          if (copyCache.has(cacheKey)) {
            const cached = copyCache.get(cacheKey);
            if (!cached.ok) {
              skipped.push({ id: cid, costume: cosIdx, side, reason: cached.reason });
            }
            continue;
          }

          const rowData = directDbiMembers(entry);
          if (!rowData.members.length) {
            copyCache.set(cacheKey, { ok: false, reason: rowData.reason });
            skipped.push({ id: cid, costume: cosIdx, side, reason: rowData.reason });
            continue;
          }

          const base = layout.bases[sideIdx];
          const matches = [];
          for (const member of rowData.members) {
            const parsed = readCopy(tableInfo, member.body, base, entry, member.childPath, cosIdx, side);
            if (parsed) matches.push({ childPath: member.childPath, byMode: parsed });
          }

          if (matches.length !== 1) {
            const reason = matches.length > 1
              ? 'Multiple direct DBI_ members in the row match the command tables.'
              : 'No direct DBI_ member contains all 73 commands in all 3 modes.';
            if (matches.length > 1) sawMultiple = true;
            copyCache.set(cacheKey, { ok: false, reason });
            skipped.push({ id: cid, costume: cosIdx, side, reason });
            continue;
          }

          const match = matches[0];
          copyCache.set(cacheKey, { ok: true, childPath: match.childPath });
          const copyKey = `${entry}:${match.childPath}`;
          if (seenCopies.has(copyKey)) continue;
          seenCopies.add(copyKey);

          for (const [mode] of modeEntries) {
            const rows = charModes[mode];
            const variants = match.byMode[mode];
            for (let i = 0; i < IDS.length; i++) {
              rows[i].variants.push(variants[i]);
            }
          }
          variantCount++;
        }
      }

      if (!variantCount) {
        const reason = !costumes.length
          ? 'No costume overlays in the catalog.'
          : sawMultiple
            ? 'Multiple direct DBI_ members in the row match the command tables.'
            : 'No costume overlay contains valid command lists.';
        missing.push({ id: cid, name, reason });
        continue;
      }

      characters.push({ id: cid, name, game_id: gameId, modes: charModes });
    }

    return {
      schema: 'bag2-move-catalog/v1',
      catalog_id: id == null ? 'disc' : String(id),
      source: { label: 'Opened disc', files: {} },
      encoding: {
        byte_order: 'little',
        word_bits: 16,
        stored_order: 'last-input-first',
        terminator: 0,
        buttons: Object.assign({}, BUTTONS),
        mode_indices: Object.assign({}, MODES),
        max_edit_inputs: 7
      },
      characters,
      missing,
      skipped
    };
  }

  return { build };
});
