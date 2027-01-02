/* Browser builder for the practice command and rule tables (bag2ce-move-engine/v1).
   Pure functions on Uint8Array; no network, storage, or DOM. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MoveEngineData = api;
})(globalThis, function () {
  'use strict';

  const BUTTONS = Object.freeze({
    up: 0x1000, right: 0x2000, down: 0x4000, left: 0x8000,
    circle: 0x20, cross: 0x40, triangle: 0x10, square: 0x80
  });
  const BUTTON_NAME = new Map(Object.entries(BUTTONS).map(([k, v]) => [v, k]));
  const MODES = Object.freeze({ easy: 2, normal: 0, mix: 1 });
  const BASES = [0x801CC510, 0x801D3B64];
  const IDS = [];
  for (let i = 1; i <= 42; i++) IDS.push(i);
  for (let i = 50; i <= 80; i++) IDS.push(i);

  const RETAIL_SHORT = 0x8004EDCC, RETAIL_LONG = 0x8004F00C, RETAIL_IDS = 18;
  // Bust A Move 2 (Japan): the same tables, linked elsewhere; its two overlay places differ too.
  const JP_SHORT = 0x8004DA54, JP_LONG = 0x8004DC94, JP_BASES = [0x801CC090, 0x801D37D0];
  const CE_SHORT = 0x8005E970, CE_LONG = 0x8005ECD0, CE_IDS = 27;
  const SLOT_FIRST = 25, ROSTER_FIRST = 32, RECORD_FIRST_ROW = 501, RECORD_HEADER = 20;

  const PAIRS_HEAD = new Uint8Array([
    0x00, 0x00, 0x02, 0x02, 0x07, 0x03, 0x04, 0x04,
    0x00, 0x00, 0x06, 0x06, 0x0D, 0x07, 0x08, 0x08
  ]);
  const TIER_THRESHOLDS = new Uint8Array([0x94, 0x11, 0x54, 0x24, 0x14, 0x37, 0xD4, 0x49]);
  const TIER_STARTS = new Uint8Array([1, 5, 11, 17, 23, 0, 0, 0, 0x32, 0x33, 0x34]);

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const ex = addr => addr - 0x80010000 + 0x800;

  function hasMagic(b, o, s) {
    if (o < 0 || o + s.length > b.byteLength) return false;
    for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false;
    return true;
  }

  function findBytes(blob, needle, from, pivot) {
    const end = blob.byteLength - needle.byteLength;
    let at = Math.max(0, from) + pivot - 1;
    while ((at = blob.indexOf(needle[pivot], at + 1)) !== -1) {
      const start = at - pivot;
      if (start > end) return -1;
      let ok = true;
      for (let i = 0; i < needle.byteLength; i++) {
        if (blob[start + i] !== needle[i]) { ok = false; break; }
      }
      if (ok) return start;
    }
    return -1;
  }

  function findOne(blob, needle, what, pivot = 0) {
    const at = findBytes(blob, needle, 0, pivot);
    if (at < 0 || findBytes(blob, needle, at + 1, pivot) >= 0) {
      throw new Error(`${what}: expected exactly one match.`);
    }
    return at;
  }

  function readTables(exe, arc) {
    let cpAt = -1;
    let commandPoints = null;
    while ((cpAt = arcIndexOfPair(exe, cpAt + 1)) !== -1) {
      if (cpAt + 164 > exe.byteLength) break;
      const v = new Array(82);
      for (let i = 0; i < 82; i++) v[i] = u16(exe, cpAt + 2 * i);
      if (v[4] === 900 && v[10] === 1500 && v[42] === 2850) {
        commandPoints = v;
        break;
      }
    }
    if (!commandPoints) throw new Error('Command points table not found in the executable.');
    if (cpAt - 0x58 < 0 || cpAt + 0x458 + 18 > exe.byteLength) {
      throw new Error('Voice group or end pose table is outside the executable.');
    }
    const voiceGroup = Array.from(exe.subarray(cpAt - 0x58, cpAt - 0x58 + 18));
    const endPoseCount = Array.from(exe.subarray(cpAt + 0x458, cpAt + 0x458 + 18));
    if (!voiceGroup.every(x => x < 4) || !endPoseCount.every(x => x > 0 && x < 8)) {
      throw new Error('Voice group or end pose table has unexpected values.');
    }

    findOne(exe, TIER_THRESHOLDS, 'Tier thresholds', 0);
    const t = findOne(exe, TIER_STARTS, 'Tier starts', 0);
    if (t + 28 > exe.byteLength) throw new Error('Special groups table is truncated.');
    const tierStarts = Array.from(exe.subarray(t, t + 5));
    const specialGroups = {
      singles: Array.from(exe.subarray(t + 8, t + 11)),
      pairs: Array.from(exe.subarray(t + 16, t + 22)),
      chains: Array.from(exe.subarray(t + 24, t + 28))
    };

    // Byte 12 (0x0D) is much rarer than byte 0 (0x00), so indexOf scans the archive quickly.
    const p = findOne(arc, PAIRS_HEAD, 'Both-turn pair table', 12);
    if (p - 0x54 < 0 || p + 0x120 + 4 > arc.byteLength) {
      throw new Error('Rule tables around the both-turn pair table are truncated.');
    }
    const bothTurnPairs = new Array(43);
    for (let i = 0; i < 43; i++) bothTurnPairs[i] = [arc[p + 2 * i], arc[p + 2 * i + 1]];

    const forced = p + 0x26;
    if (forced + 81 > arc.byteLength) throw new Error('Own-turn follow-up table is truncated.');
    const ownTurnNext = {};
    for (let i = 50; i <= 80; i++) ownTurnNext[String(i)] = arc[forced + i];

    const specialClipMap = [];
    for (let k = p + 0x120; k + 4 <= arc.byteLength && arc[k + 1]; k += 4) {
      specialClipMap.push({ cmd: arc[k], bars: arc[k + 1], clip: arc[k + 2] });
      if (specialClipMap.length > 13) break;
    }
    if (specialClipMap.length !== 13 ||
        specialClipMap[0].cmd !== 50 || specialClipMap[0].bars !== 1 || specialClipMap[0].clip !== 50) {
      throw new Error('Special clip map has unexpected entries.');
    }

    const g = p - 0x54;
    const justGlowRgb = new Array(8);
    for (let i = 0; i < 8; i++) justGlowRgb[i] = [arc[g + 4 * i], arc[g + 4 * i + 1], arc[g + 4 * i + 2]];

    const vt = new Array(12);
    for (let i = 0; i < 12; i++) vt[i] = u16(arc, p + 0x100 + 2 * i);
    const voices = {
      big_move_b: vt.slice(0, 3),
      big_move_a_group1: vt.slice(4, 8),
      big_move_a_other: vt.slice(8, 11),
      source: 'Game Flow 0x8009ED98 (three zero-separated lists; order read from the bytes)',
      queued_on_beat: 'played when (beat index & 3) == 2 (Sfx_PlayQueuedOnBeat)',
      events: {
        '0x0F': 'two-bar move, special streak >= 4 (Sfx_Play, system bank)',
        '0x108': 'miss, 1 in 8',
        '0x109': '2nd consecutive miss',
        '0x107': '6th miss',
        '0x110': 'command 42',
        '0x106': 'some characters on some moves, 1 in 8'
      }
    };

    const hype0 = u32(arc, p + 0x118), hype1 = u32(arc, p + 0x11C);
    if (hype0 !== 10500 || hype1 !== 21000) {
      throw new Error('Hype thresholds have unexpected values.');
    }

    return {
      command_points: commandPoints,
      voice_group: voiceGroup,
      end_pose_count: endPoseCount,
      tier_thresholds: [4500, 9300, 14100, 18900],
      tier_starts: tierStarts,
      special_groups: specialGroups,
      both_turn_pairs: bothTurnPairs,
      own_turn_next: ownTurnNext,
      special_clip_map: specialClipMap,
      just_glow_rgb: justGlowRgb,
      voices
    };
  }

  // Matches little-endian u16 pair (0, 300) = bytes [0x00, 0x00, 0x2C, 0x01].
  function arcIndexOfPair(blob, from) {
    let at = Math.max(0, from) + 2 - 1;
    while ((at = blob.indexOf(0x2C, at + 1)) !== -1) {
      const start = at - 2;
      if (start + 4 > blob.byteLength) return -1;
      if (blob[start] === 0 && blob[start + 1] === 0 && blob[start + 3] === 1) return start;
    }
    return -1;
  }

  function readArchiveTable(arc) {
    if (arc.byteLength < 8 || !hasMagic(arc, 0, 'DF2_')) {
      throw new Error('BUST2.BIN does not start with DF2_.');
    }
    const count = u32(arc, 4);
    if (count === 0 || 8 + 8 * count > arc.byteLength) {
      throw new Error('BUST2.BIN directory is truncated.');
    }
    const toc = new Array(count);
    for (let i = 0; i < count; i++) {
      const off = u32(arc, 8 + 8 * i), size = u32(arc, 12 + 8 * i);
      if (off + size > arc.byteLength) throw new Error(`BUST2.BIN row ${i} runs past the end of the file.`);
      toc[i] = [off, size];
    }
    return toc;
  }

  function collectDbi(slice, out) {
    if (slice.byteLength < 4) return;
    if (hasMagic(slice, 0, 'DBI_')) {
      if (slice.byteLength < 12) return;
      const len = u32(slice, 4);
      if (12 + len > slice.byteLength) return;
      out.push(slice.subarray(12, 12 + len));
      return;
    }
    if (hasMagic(slice, 0, 'DFS_') || hasMagic(slice, 0, 'DF2_')) {
      if (slice.byteLength < 8) return;
      const n = u32(slice, 4);
      if (n === 0 || n > 4096 || 8 + 8 * n > slice.byteLength) return;
      for (let i = 0; i < n; i++) {
        const off = u32(slice, 8 + 8 * i), size = u32(slice, 12 + 8 * i);
        if (off + size <= slice.byteLength) collectDbi(slice.subarray(off, off + size), out);
      }
    }
  }

  function overlayBodies(arc, toc, entry) {
    if (!Number.isInteger(entry) || entry < 0 || entry >= toc.length) return [];
    const [off, size] = toc[entry];
    const out = [];
    collectDbi(arc.subarray(off, off + size), out);
    return out;
  }

  function readSequence(body, offset) {
    const values = [];
    for (let i = 0; i < 17; i++) {
      const at = offset + 2 * i;
      if (at < 0 || at + 2 > body.byteLength) return null;
      const mask = u16(body, at);
      if (mask === 0) {
        if (!values.length) return null;
        return values.reverse();
      }
      const name = BUTTON_NAME.get(mask);
      if (!name) return null;
      values.push(name);
    }
    return null;
  }

  function readLists(readPtr, body, base, tableId, side) {
    const modes = {};
    for (const [mode, cfg] of Object.entries(MODES)) {
      const moves = {};
      for (const mid of IDS) {
        const tableAddr = readPtr(mid < 50 ? 0 : 1, tableId, cfg, side);
        if (tableAddr === null) return null;
        const first = mid < 50 ? 0 : 50;
        const ptrAt = tableAddr + (mid - first) * 4;
        if (ptrAt < base || ptrAt + 4 > base + body.byteLength) return null;
        const seqAddr = u32(body, ptrAt - base);
        const inputs = readSequence(body, seqAddr - base);
        if (!inputs) return null;
        moves[String(mid)] = inputs;
      }
      modes[mode] = moves;
    }
    return modes;
  }

  // Build 74 made the record header longer (68 bytes, block counts at 6 and 8; before: 20 bytes, counts at 8 and 10).
  // Nothing in the record says which it is: it is the long one when every block parses from there.
  function recordHeader(b){
   const at=o=>b[o]|b[o+1]<<8,counts=[at(6),at(8)];
   let p=68,ok=b.byteLength>=68&&counts[0]>0&&counts[1]>0;
   for(let i=counts[0]+counts[1];ok&&i>0;i--){
    ok=p+6<=b.byteLength&&b[p+3]===0x80&&p+6+at(p+4)<=b.byteLength;
    p=p+6+at(p+4)+3&~3;
   }
   return ok?{size:68,hasStage:b[5],counts}:{size:20,hasStage:b[7],counts:[at(8),at(10)]};
  }

  function parseRecordBlocks(arc, toc, rosterId) {
    const row = RECORD_FIRST_ROW + rosterId - ROSTER_FIRST;
    if (row < 0 || row >= toc.length) return null;
    const [off, size] = toc[row];
    if (size < RECORD_HEADER) return null;
    const b = arc.subarray(off, off + size);
    const head = recordHeader(b), counts = head.counts;
    if (!counts[0] || !counts[1]) return null;
    const blocks = [[], []];
    let p = head.size;
    for (let s = 0; s < 2; s++) {
      for (let k = 0; k < counts[s]; k++) {
        if (p + 6 > b.byteLength) return null;
        const dest = u32(b, p), len = u16(b, p + 4);
        if (p + 6 + len > b.byteLength) return null;
        blocks[s].push({ dest, data: b.subarray(p + 6, p + 6 + len) });
        p = (p + 6 + len + 3) & ~3;
      }
    }
    return blocks;
  }

  function readFromBlocks(blocks, addr) {
    let found = null;
    for (const blk of blocks) {
      if (addr >= blk.dest && addr + 4 <= blk.dest + blk.data.byteLength) {
        found = u32(blk.data, addr - blk.dest);
      }
    }
    return found;
  }

  // Every dancer has six pointers into the overlays (3 modes x 2 players), then two empty words.
  function hasJapaneseTables(exe) {
    for (const table of [JP_SHORT, JP_LONG]) {
      if (ex(table) + RETAIL_IDS * 32 > exe.byteLength) return false;
      for (let i = 0; i < RETAIL_IDS * 8; i++) {
        const v = u32(exe, ex(table) + 4 * i);
        if (i % 8 < 6 ? v < JP_BASES[0] || v >= 0x801E0000 : v !== 0) return false;
      }
    }
    return true;
  }

  function detectCommandLayout(exe) {
    if (hasJapaneseTables(exe)) return { kind: 'jp', short: JP_SHORT, long: JP_LONG, ids: RETAIL_IDS, bases: JP_BASES };
    const at = ex(RETAIL_SHORT);
    if (at < 0 || at + 4 > exe.byteLength) {
      throw new Error('Executable is too small to hold command tables.');
    }
    const first = u32(exe, at);
    if (first >= 0x801C0000 && first < 0x801E0000) {
      return { kind: 'retail', short: RETAIL_SHORT, long: RETAIL_LONG, ids: RETAIL_IDS, bases: BASES };
    }
    return { kind: 'ce', short: CE_SHORT, long: CE_LONG, ids: CE_IDS, bases: BASES };
  }

  function build(opts) {
    const { bust2, exe, catalog } = opts || {};
    if (!(bust2 instanceof Uint8Array)) throw new Error('Expected BUST2.BIN as a Uint8Array.');
    if (!(exe instanceof Uint8Array)) throw new Error('Expected executable as a Uint8Array.');
    if (!hasMagic(exe, 0, 'PS-X EXE')) throw new Error('Executable does not start with PS-X EXE.');
    if (!catalog || !Array.isArray(catalog.characters)) {
      throw new Error('Expected a dancer catalog from LocalCatalog.build.');
    }
    // The command lists are known (move-catalog.js), but not where this version takes the colours of its arrow buttons from.
    if (catalog.build && catalog.build.layout === 'jp') throw new Error('the colours of the arrow buttons of the Japanese version have not been found yet.');

    const toc = readArchiveTable(bust2);
    const layout = detectCommandLayout(exe);
    const exePtr = (which, tid, cfg, side) => {
      const tb = which === 0 ? layout.short : layout.long;
      const off = ex(tb + tid * 32 + cfg * 8 + side * 4);
      if (off < 0 || off + 4 > exe.byteLength) return null;
      return u32(exe, off);
    };

    const commands = {};
    const missing = [];
    let dancer0Reason = 'Dancer 0 is missing from the catalog.';

    for (const ch of catalog.characters) {
      const cid = Number(ch.id);
      const name = ch.name || `Dancer ${cid}`;
      let tableId = cid;
      let readPtr = exePtr;
      let gameId = cid === 19 && layout.kind === 'ce' ? 0 : cid;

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
        tableId = SLOT_FIRST;
        readPtr = (which, tid, cfg, side) => {
          const tb = which === 0 ? layout.short : layout.long;
          return readFromBlocks(blocks[side], tb + (SLOT_FIRST + side) * 32 + cfg * 8 + side * 4);
        };
      } else if (cid < 0 || cid >= layout.ids) {
        missing.push({ id: cid, name, reason: 'No command table entry for this dancer id.' });
        continue;
      }

      let modes = null;
      let reason = 'No costume overlay contains valid command lists.';
      let sawMultiple = false;
      const costumes = Array.isArray(ch.costumes) ? ch.costumes : [];
      for (const cos of costumes) {
        const sideInfo = cos && Array.isArray(cos.sides) ? cos.sides[0] : null;
        if (!sideInfo || !Number.isInteger(sideInfo.overlay_row)) continue;
        const bodies = overlayBodies(bust2, toc, sideInfo.overlay_row);
        const found = [];
        for (const body of bodies) {
          const parsed = readLists(readPtr, body, BASES[0], tableId, 0);
          if (parsed) found.push(parsed);
        }
        if (found.length === 1) {
          modes = found[0];
          break;
        }
        if (found.length > 1) sawMultiple = true;
      }

      if (!modes) {
        if (sawMultiple) reason = 'Multiple overlays in the costume match the command tables.';
        if (cid === 0) dancer0Reason = reason;
        else missing.push({ id: cid, name, reason });
        continue;
      }
      if (cid === 0) dancer0Reason = null;
      commands[String(cid)] = { name, game_id: gameId, modes };
    }

    if (dancer0Reason) {
      const msg = layout.kind === 'ce'
        ? `Could not read command tables from this Community Edition executable: ${dancer0Reason}`
        : `Could not read command lists for dancer 0: ${dancer0Reason}`;
      throw new Error(msg);
    }

    const rules = readTables(exe, bust2);
    return Object.assign({
      schema: 'bag2ce-move-engine/v1',
      generated_by: 'move-engine-data.js',
      build: { source: 'disc' },
      clock_hz: 60,
      judge_windows: { just: 1, good: 5, source: 'Chart_Load 8009999C (BATTLE.md section 2)' },
      input_window_delay: 5,
      modes: {
        normal: { index: 0, final_mask: 0x006A, entry_mask: 0xF06A },
        mix: { index: 1, final_mask: 0x00FA, entry_mask: 0xF0FA },
        easy: { index: 2, final_mask: 0xF060, entry_mask: 0xF060 }
      },
      ce_bindings: {
        attack: 'R1 (0x0008)',
        dodge: 'L1 (0x0004) or R2 (0x0002)',
        source: 'notes/gameplay_fixes_20261103/HANDOFF.md items 8 and 13'
      },
      buttons: Object.assign({}, BUTTONS),
      hud: {
        sheet: { row: 8, member: 1, note: '4-bit TIM at VRAM (512,256); u/v below are relative to it' },
        clut_members: { 'g_HudSprites[3]': 4, 'g_HudSprites[4]': 5, 'g_HudSprites[9]': 10, 'g_HudSprites[1]': 2 },
        row_xy_p1: [0x1E, 0x71],
        just_popup_xy_p1: [214, 0x79],
        guidance_scale: [4608, 5120, 4864, 4352, 4096, 3968, 4032, 4096],
        source: 'flow_pause_sound_gauge.c Hud_DrawCommandRow / Hud_DrawCommandFrame, timing_display.c command_frame, hud_score_and_match_setup.c Hud_DrawButtonPopup'
      },
      sounds: {
        system: { row: 1, member: 0, ids: '0x00..0x19' },
        announcer: { row: 1, member: 1, ids: '0x100..0x111' },
        note: 'SEDT = pBAV VAB + SPU ADPCM + id table (8-byte entries; id u16, volume word >> 6 & 0x7F, note word & 0x3FFF: note = >> 7, fine = & 0x7F; all entries note 60). Playback rate = 44100 * 2^((note - tone centre + fine/128 - shift/128) / 12).'
      },
      commands,
      missing
    }, rules);
  }

  const internals = {
    BUTTONS, MODES, BASES, IDS, SLOT_FIRST, ROSTER_FIRST,
    u16, u32, ex, hasMagic,
    readArchiveTable, readSequence, parseRecordBlocks, readFromBlocks
  };

  return { build, detectCommandLayout, internals };
});
