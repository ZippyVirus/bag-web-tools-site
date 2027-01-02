/*
 * Bust a Groove 2 (PS1, original USA disc) custom song reader, planner, and patcher.
 *
 * Pure JS, no DOM. Works in Node (CommonJS) and browsers (global SongDisc).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./song-chart.js'),
      require('./bag2-archive-edit.js'),
      require('./disc-image.js')
    );
  } else {
    root.SongDisc = factory(root.SongChart, root.BAG2ArchiveEdit, root.DiscImage);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (SongChart, ArchiveEdit, DiscImage) {
  'use strict';

  const EXE_PATH = 'SLUS_011.59';
  const ARCHIVE_PATH = 'BUST2.BIN';
  const EXE_HEADER_BYTES = 0x800;
  const EXE_LOAD_ADDR_OFF = 0x18;

  // Original USA SLUS_011.59 addresses.
  const PTR_TABLE_ADDR = 0x8004F280;
  const LENGTH_TABLE_ADDR = 0x80056B88;
  const PTR_TABLE_SONGS = 12;
  const PTR_TABLE_ENTRIES = 13; // 0-11 are stages, 12 is Fever inside the program.
  const LENGTH_TABLE_ENTRIES = 32;

  // Community Edition SLUS_011.59 addresses.
  const CE_MARKER_ADDR = 0x800357D0;
  const CE_STOP_TABLE_ADDR = 0x80048CB0;
  const CE_TRACK_MAP_ADDR = 0x8004BBC8;
  const CE_TRACK_COUNT = 224;
  const CE_MAX_XA_FILE_INDEX = 27;
  const CE_CHART_ROW_BYTES = 2048;
  const CE_CHART_SLOT_BYTES = 64;
  const CE_CHART_MAX_SLOTS = 31;
  const CE_TRACK_END_MARKER = 0xFF;
  const CE_ONLY_ERROR = 'This is not a Community Edition executable.';
  const CE_JP_TRACK_FOR_SONG = Object.freeze({
    2: 18,
    4: 20,
    5: 21,
    7: 23,
  });

  const DBI_LOAD_ADDR = 0x801DB1B8;
  const DBI_HEADER_BYTES = 12;
  const DBI_RANGE_MIN = 0x801D0000;
  const DBI_RANGE_MAX = 0x801FFFFF;

  const CHART_HOME_BYTES = 64;
  const CHART_HOME_MAX_SECTIONS = 27;

  // Where the data may end when songs need more space. A Community Edition image is 79:30 long and ends with
  // 27,000 empty sectors, so its data may reach 73:28.
  const CE_SONG_DATA_END = 330600;
  const USA_SONG_DATA_END = 333000;
  // All original XA files have the same file number: empty rows at the end keep the next file's music out.
  const USA_GUARD_ROWS = 32;

  // Dead library code regions in the original USA SLUS_011.59 for moved charts.
  const USA_CHART_REGIONS = Object.freeze([
    Object.freeze({
      id: 0,
      start: 0x8004B8FC,
      end: 0x8004BB9C,
      firstSong: 0,
      lastSong: 9,
      crc32: 0xD99F7C0F,
    }),
    Object.freeze({
      id: 1,
      start: 0x8004BEB4,
      end: 0x8004BF9C,
      firstSong: 10,
      lastSong: 11,
      crc32: 0xB0F98462,
    }),
  ]);

  const USA_SONG_ROWS = Object.freeze([
    Object.freeze([234]),
    Object.freeze([243]),
    Object.freeze([233]),
    Object.freeze([244]),
    Object.freeze([236]),
    Object.freeze([242]),
    Object.freeze([238, 239, 240]),
    Object.freeze([237]),
    Object.freeze([235]),
    Object.freeze([231]),
    Object.freeze([232]),
    Object.freeze([241]),
  ]);

  const CE_OVERLAY_END_MAX = 0x801EA000;
  const CE_STAGE_ROW_MAX_BYTES = 517844;

  const USA_REGION_CHANGED_ERROR =
    'SLUS_011.59 was changed by another tool and no longer has room for longer charts.';

  const STAGE_ROW_MIN = 231;
  const STAGE_ROW_MAX = 245;

  // Short songs are fine: on the original and the Community Edition disc nothing else looks like a chart, even from 1 beat.
  const MIN_CHART_BEATS = 16;
  const MAX_CHART_BEATS = 432; // for reading; new charts may have SongChart.MAX_BEATS
  const MIN_SECTION_TYPE = 0;
  const MAX_SECTION_TYPE = 3;

  const RAW_SECTOR_SIZE = 2352;
  const XA_BODY_SIZE = 2336;
  const SUBHEADER_OFF = 16;
  const DATA_OFF = 24;
  const FORM2_EDC_OFF = 2348;
  const FORM2_EDC_LEN = 2332;
  const MAX_CHUNK_SECTORS = Math.floor((4 * 1024 * 1024) / RAW_SECTOR_SIZE);

  const SUBMODE_MEDIA_MASK = 0x0E; // video (0x02) | audio (0x04) | data (0x08)
  const SUBMODE_AUDIO_FORM2 = 0x24; // audio (0x04) | form 2 (0x20)
  const SUBMODE_DEFAULT_AUDIO = 0x64; // real-time | form 2 | audio
  const SUBMODE_EOF = 0x80;

  const SAMPLES_PER_STEREO_SECTOR = 2016;
  const XA_SAMPLE_RATE = 37800;
  const MAX_U16 = 65535;
  const MAX_WARN_TAIL_SECONDS = 10;

  const SONG_TITLES = Object.freeze([
    "Heat's Theme",
    "Strike's Theme",
    "Comet's Theme",
    "Tsutomu's Theme",
    "Kelly's Theme",
    "Shorty's Theme",
    "Pander's Theme",
    "Kitty-N's Theme",
    "Hiro's Theme",
    "Bi-O's Theme",
    "Capoeira's Theme",
    "Robo-Z's Theme",
  ]);

  // The other songs of a Community Edition disc: every track of the track list after the 12 stage songs.
  // The list is looked up when it is needed, because a page can load song-audio-tool.js after this file.
  function otherCeTracks() {
    let tool = typeof globalThis !== 'undefined' ? globalThis.SongAudioTool : null;
    if (!tool && typeof module === 'object' && module.exports && typeof require === 'function') {
      tool = require('./song-audio-tool.js');
    }
    const tracks = tool && Array.isArray(tool.TRACKS) ? tool.TRACKS : [];
    return tracks.filter((t) => t && Number.isInteger(t.track) && t.track >= PTR_TABLE_SONGS && t.track < CE_TRACK_COUNT);
  }

  function songTitle(song) {
    if (Number.isInteger(song) && song >= 0 && song < SONG_TITLES.length) return SONG_TITLES[song];
    const other = otherCeTracks().find((t) => t.track === song);
    return other ? other.title : `Song ${song}`;
  }

  const USA_ONLY_ERROR = 'Custom songs work on the original North American disc for now.';

  function matchesAscii(bytes, offset, text) {
    if (offset + text.length > bytes.length) return false;
    for (let i = 0; i < text.length; i++) {
      if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
  }

  function crc32(bytes, start = 0, end = bytes.length) {
    let crc = 0xFFFFFFFF;
    for (let i = start; i < end; i++) {
      crc ^= bytes[i];
      for (let b = 0; b < 8; b++) {
        crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : (crc >>> 1);
      }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function usaRegionForSong(song) {
    if (!Number.isInteger(song) || song < 0 || song >= PTR_TABLE_SONGS) {
      return null;
    }
    return song <= 9 ? USA_CHART_REGIONS[0] : USA_CHART_REGIONS[1];
  }

  function usaChartHomeAddr(song) {
    const region = usaRegionForSong(song);
    if (!region) return -1;
    return region.start + CHART_HOME_BYTES * (song - region.firstSong);
  }

  function usaExpectedRegionCrc(region, options) {
    const override = options && options.usaRegionCrcs;
    if (Array.isArray(override) && Number.isInteger(override[region.id])) {
      return override[region.id] >>> 0;
    }
    return region.crc32;
  }

  function usaRegionFileRange(region, exe, loadAddr) {
    const startOff = EXE_HEADER_BYTES + (region.start - loadAddr);
    const endOff = EXE_HEADER_BYTES + (region.end - loadAddr);
    if (startOff < EXE_HEADER_BYTES || endOff > exe.byteLength || startOff >= endOff) {
      return null;
    }
    return { startOff, endOff };
  }

  function usaRegionHasSavedHome(region, ptrs) {
    for (let s = region.firstSong; s <= region.lastSong; s++) {
      if (ptrs[s] === usaChartHomeAddr(s)) return true;
    }
    return false;
  }

  function usaRegionCanHost(exe, loadAddr, ptrs, region, options) {
    const range = usaRegionFileRange(region, exe, loadAddr);
    if (!range) return false;
    if (usaRegionHasSavedHome(region, ptrs)) return true;
    const expected = usaExpectedRegionCrc(region, options);
    return crc32(exe, range.startOff, range.endOff) === expected;
  }

  function writeChartAtUsaHome(exe, song, chart, loadAddr, ptrTableOff) {
    const homeAddr = usaChartHomeAddr(song);
    const homeOff = EXE_HEADER_BYTES + (homeAddr - loadAddr);
    if (homeOff < EXE_HEADER_BYTES || homeOff + CHART_HOME_BYTES > exe.byteLength) {
      throw new Error(USA_REGION_CHANGED_ERROR);
    }
    const encoded = SongChart.encodeChart(chart, { maxBytes: CHART_HOME_BYTES });
    const out = exe.slice();
    out.fill(0, homeOff, homeOff + CHART_HOME_BYTES);
    out.set(encoded, homeOff);
    const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
    outView.setUint32(ptrTableOff + song * 4, homeAddr, true);
    return out;
  }

  function buildCeMovedRow(rowBytes, encodedChart) {
    const dfs = ArchiveEdit.parseDfs(rowBytes);
    if (dfs.count < 1) return null;
    const member0 = dfs.children[0];
    if (member0.length < DBI_HEADER_BYTES || !matchesAscii(member0, 0, 'DBI_')) return null;
    const m0View = new DataView(member0.buffer, member0.byteOffset, member0.byteLength);
    const bodySize = m0View.getUint32(4, true);
    const bssSize = m0View.getUint32(8, true);
    if (DBI_HEADER_BYTES + bodySize > member0.length) return null;

    const pad = (4 - ((bodySize + bssSize) & 3)) & 3;
    const chartRel = bodySize + bssSize + pad;
    const chartAddr = DBI_LOAD_ADDR + chartRel;
    const newBodySize = chartRel + CHART_HOME_BYTES;
    const newEndAddr = DBI_LOAD_ADDR + newBodySize;
    if (newEndAddr > CE_OVERLAY_END_MAX) return null;

    const newMember0 = new Uint8Array(DBI_HEADER_BYTES + newBodySize);
    newMember0.set(member0.subarray(0, 4), 0);
    const newM0View = new DataView(newMember0.buffer, newMember0.byteOffset, newMember0.byteLength);
    newM0View.setUint32(4, newBodySize, true);
    newM0View.setUint32(8, 0, true);
    newMember0.set(member0.subarray(DBI_HEADER_BYTES, DBI_HEADER_BYTES + bodySize), DBI_HEADER_BYTES);
    if (encodedChart) {
      newMember0.set(encodedChart, DBI_HEADER_BYTES + chartRel);
    }

    const newRow = ArchiveEdit.replaceMember(rowBytes, 0, newMember0);
    if (newRow.length > CE_STAGE_ROW_MAX_BYTES) return null;
    return { row: newRow, chartAddr, chartOffset: DBI_HEADER_BYTES + chartRel };
  }

  function isCeMovedChart(member0, chartOffset) {
    if (member0.length < DBI_HEADER_BYTES || !matchesAscii(member0, 0, 'DBI_')) return false;
    const m0View = new DataView(member0.buffer, member0.byteOffset, member0.byteLength);
    const bodySize = m0View.getUint32(4, true);
    const bssSize = m0View.getUint32(8, true);
    return (
      bssSize === 0 &&
      DBI_HEADER_BYTES + bodySize === member0.length &&
      chartOffset + CHART_HOME_BYTES === member0.length
    );
  }

  function isCeExe(exe) {
    if (!(exe instanceof Uint8Array) || exe.byteLength < EXE_HEADER_BYTES) {
      return false;
    }
    const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
    const loadAddr = view.getUint32(EXE_LOAD_ADDR_OFF, true);
    const markerOff = EXE_HEADER_BYTES + (CE_MARKER_ADDR - loadAddr);
    if (markerOff < EXE_HEADER_BYTES || markerOff + 4 > exe.byteLength) {
      return false;
    }
    return (view.getUint32(markerOff, true) >>> 26) === 2;
  }

  function validateUsaExe(exe) {
    if (!(exe instanceof Uint8Array) || exe.byteLength < EXE_HEADER_BYTES || isCeExe(exe)) {
      throw new Error(USA_ONLY_ERROR);
    }
    const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
    const loadAddr = view.getUint32(EXE_LOAD_ADDR_OFF, true);
    const progEnd = loadAddr + (exe.byteLength - EXE_HEADER_BYTES);
    const ptrTableOff = EXE_HEADER_BYTES + (PTR_TABLE_ADDR - loadAddr);
    const lenTableOff = EXE_HEADER_BYTES + (LENGTH_TABLE_ADDR - loadAddr);

    if (
      ptrTableOff < EXE_HEADER_BYTES ||
      ptrTableOff + PTR_TABLE_ENTRIES * 4 > exe.byteLength ||
      lenTableOff < EXE_HEADER_BYTES ||
      lenTableOff + LENGTH_TABLE_ENTRIES * 2 > exe.byteLength
    ) {
      throw new Error(USA_ONLY_ERROR);
    }

    const ptrs = new Array(PTR_TABLE_ENTRIES);
    for (let i = 0; i < PTR_TABLE_ENTRIES; i++) {
      ptrs[i] = view.getUint32(ptrTableOff + i * 4, true);
    }

    for (let i = 0; i < PTR_TABLE_SONGS; i++) {
      const ptr = ptrs[i];
      const inDbi = ptr >= DBI_RANGE_MIN && ptr <= DBI_RANGE_MAX;
      const homeOff = EXE_HEADER_BYTES + (ptr - loadAddr);
      const isHome = ptr === usaChartHomeAddr(i) &&
        homeOff >= EXE_HEADER_BYTES &&
        homeOff + CHART_HOME_BYTES <= exe.byteLength;
      if (!inDbi && !isHome) {
        throw new Error(USA_ONLY_ERROR);
      }
    }
    const feverPtr = ptrs[PTR_TABLE_SONGS];
    if (feverPtr < loadAddr || feverPtr >= progEnd) {
      throw new Error(USA_ONLY_ERROR);
    }

    return { view, loadAddr, ptrTableOff, lenTableOff, ptrs };
  }

  function validateCeExe(exe) {
    if (!isCeExe(exe)) {
      throw new Error(CE_ONLY_ERROR);
    }
    const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
    const loadAddr = view.getUint32(EXE_LOAD_ADDR_OFF, true);
    const progEnd = loadAddr + (exe.byteLength - EXE_HEADER_BYTES);
    const ptrTableOff = EXE_HEADER_BYTES + (PTR_TABLE_ADDR - loadAddr);
    const stopTableOff = EXE_HEADER_BYTES + (CE_STOP_TABLE_ADDR - loadAddr);
    const trackMapOff = EXE_HEADER_BYTES + (CE_TRACK_MAP_ADDR - loadAddr);

    if (
      ptrTableOff < EXE_HEADER_BYTES ||
      ptrTableOff + PTR_TABLE_ENTRIES * 4 > exe.byteLength ||
      stopTableOff < EXE_HEADER_BYTES ||
      stopTableOff + CE_TRACK_COUNT * 2 > exe.byteLength ||
      trackMapOff < EXE_HEADER_BYTES ||
      trackMapOff + CE_TRACK_COUNT > exe.byteLength
    ) {
      throw new Error(CE_ONLY_ERROR);
    }

    const ptrs = new Array(PTR_TABLE_ENTRIES);
    for (let i = 0; i < PTR_TABLE_ENTRIES; i++) {
      ptrs[i] = view.getUint32(ptrTableOff + i * 4, true);
    }
    for (let i = 0; i < PTR_TABLE_SONGS; i++) {
      if (ptrs[i] < DBI_RANGE_MIN || ptrs[i] > DBI_RANGE_MAX) {
        throw new Error(CE_ONLY_ERROR);
      }
    }
    const feverPtr = ptrs[PTR_TABLE_SONGS];
    if (feverPtr < loadAddr || feverPtr >= progEnd) {
      throw new Error(CE_ONLY_ERROR);
    }

    return { view, loadAddr, ptrTableOff, stopTableOff, trackMapOff, ptrs };
  }

  function ceXaPath(fileIndex) {
    if (!Number.isInteger(fileIndex) || fileIndex < 0 || fileIndex > CE_MAX_XA_FILE_INDEX) {
      throw new RangeError(`XA file index must be an integer from 0 to ${CE_MAX_XA_FILE_INDEX}.`);
    }
    if (fileIndex < 4) {
      return `XA/BUST2_0${fileIndex + 1}.XA`;
    }
    return `XA/BUST2E${String(fileIndex - 3).padStart(2, '0')}.XA`;
  }

  function ceTrackMap(exe) {
    const { trackMapOff } = validateCeExe(exe);
    return {
      offset: trackMapOff,
      map: exe.slice(trackMapOff, trackMapOff + CE_TRACK_COUNT),
      fileCount: CE_MAX_XA_FILE_INDEX + 1,
    };
  }

  function ceTrackInfo(exe, track) {
    const { trackMapOff } = validateCeExe(exe);
    if (!Number.isInteger(track) || track < 0 || track >= CE_TRACK_COUNT) {
      throw new RangeError(`Track must be an integer from 0 to ${CE_TRACK_COUNT - 1}.`);
    }
    const physical = exe[trackMapOff + track];
    const fileIndex = physical >> 3;
    const channel = physical & 7;
    const fileNumber = (physical & 8) | 1;
    return {
      track,
      physical,
      fileIndex,
      channel,
      fileNumber,
      path: ceXaPath(fileIndex),
    };
  }

  function isValidStageChart(chart) {
    if (!chart || !Array.isArray(chart.sections) || chart.sections.length === 0) {
      return false;
    }
    if (chart.beats < MIN_CHART_BEATS || chart.beats > MAX_CHART_BEATS) {
      return false;
    }
    let sum = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (sec.type < MIN_SECTION_TYPE || sec.type > MAX_SECTION_TYPE) {
        return false;
      }
      sum += sec.beats;
    }
    return sum === chart.beats;
  }

  function readSongs({ exe, readRow, usaRegionCrcs }) {
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be a function.');
    }
    const { view, loadAddr, lenTableOff, ptrs } = validateUsaExe(exe);

    const rowsBySong = Array.from({ length: PTR_TABLE_SONGS }, () => []);
    const chartBySong = new Array(PTR_TABLE_SONGS).fill(null);
    const offsetBySong = new Array(PTR_TABLE_SONGS).fill(-1);
    const inExeBySong = new Array(PTR_TABLE_SONGS).fill(false);

    for (let song = 0; song < PTR_TABLE_SONGS; song++) {
      if (ptrs[song] === usaChartHomeAddr(song)) {
        const homeOff = EXE_HEADER_BYTES + (ptrs[song] - loadAddr);
        let parsed;
        try {
          parsed = SongChart.parseChart(exe, homeOff);
        } catch (_err) {
          continue;
        }
        if (!isValidStageChart(parsed) || parsed.byteLength > CHART_HOME_BYTES) {
          continue;
        }
        inExeBySong[song] = true;
        chartBySong[song] = parsed;
        offsetBySong[song] = homeOff;
        rowsBySong[song] = USA_SONG_ROWS[song].slice();
      }
    }

    for (let r = STAGE_ROW_MIN; r <= STAGE_ROW_MAX; r++) {
      let row;
      try {
        row = readRow(r);
      } catch (_err) {
        continue;
      }
      if (!(row instanceof Uint8Array)) continue;

      let dfs;
      try {
        dfs = ArchiveEdit.parseDfs(row);
      } catch (_err) {
        continue;
      }
      if (dfs.count < 1) continue;
      const member0 = dfs.children[0];
      if (member0.length < DBI_HEADER_BYTES || !matchesAscii(member0, 0, 'DBI_')) {
        continue;
      }

      for (let song = 0; song < PTR_TABLE_SONGS; song++) {
        if (inExeBySong[song]) continue;
        const off = ptrs[song] - DBI_LOAD_ADDR + DBI_HEADER_BYTES;
        if (off < DBI_HEADER_BYTES || off + 10 > member0.length) {
          continue;
        }
        let parsed;
        try {
          parsed = SongChart.parseChart(member0, off);
        } catch (_err) {
          continue;
        }
        if (!isValidStageChart(parsed)) {
          continue;
        }
        rowsBySong[song].push(r);
        if (chartBySong[song] === null) {
          chartBySong[song] = parsed;
          offsetBySong[song] = off;
        }
      }
    }

    const songs = new Array(PTR_TABLE_SONGS);
    for (let song = 0; song < PTR_TABLE_SONGS; song++) {
      const chart = chartBySong[song];
      if (!chart || rowsBySong[song].length === 0) {
        throw new Error(`Could not find chart data for ${songTitle(song)}.`);
      }
      const inExe = inExeBySong[song];
      const chartBytes = inExe ? CHART_HOME_BYTES : 8 + 2 * chart.sections.length + 2;
      const canMove = inExe || usaRegionCanHost(exe, loadAddr, ptrs, usaRegionForSong(song), { usaRegionCrcs });
      const entry = {
        song,
        title: songTitle(song),
        rows: rowsBySong[song],
        chart,
        chartBytes,
        chartOffset: offsetBySong[song],
        seconds: view.getUint16(lenTableOff + song * 2, true),
        maxSections: canMove ? CHART_HOME_MAX_SECTIONS : Math.floor((chartBytes - 10) / 2),
      };
      if (inExe) {
        entry.chartInExe = true;
      }
      songs[song] = entry;
    }

    return songs;
  }

  // The planner for longer songs. Looked up when it is needed: xa-room.js loads after this file and needs it.
  function xaRoom() {
    let tool = typeof globalThis !== 'undefined' ? globalThis.XaRoom : null;
    if (!tool && typeof module === 'object' && module.exports && typeof require === 'function') {
      tool = require('./xa-room.js');
    }
    if (!tool) throw new Error('The tool that makes room for longer songs did not load. Reload the page and try again.');
    return tool;
  }

  // The disc's tracks, how many sectors the data may still grow, and the longest audio for one track.
  async function readRoom(image, exe) {
    const X = xaRoom();
    const ce = isCeExe(exe);
    const layout = await X.readLayout(image, { exe });
    const free = Math.max(0, (ce ? CE_SONG_DATA_END : USA_SONG_DATA_END) - image.dataEnd);
    const options = { guardRows: ce ? 0 : USA_GUARD_ROWS };
    const own = (track) => {
      const col = X.column(layout, track);
      return col ? col.room : 0;
    };
    const longest = (track) => {
      const col = X.column(layout, track);
      if (!col) return 0;
      return col.regular ? Math.max(col.room, X.maxSectors(layout, track, free, options)) : col.room;
    };
    return { X, layout, free, options, own, longest };
  }

  // Sets entry.slotSectors (fits without moving anything) and entry.maxSectors (when the disc makes room) on every song.
  async function addRoom(songs, { image, exe }) {
    const room = await readRoom(image, exe);
    for (const entry of songs) {
      const track = Number.isInteger(entry.track) ? entry.track : entry.song;
      entry.slotSectors = room.own(track);
      entry.maxSectors = room.longest(track);
    }
    return songs;
  }

  // Do these songs fit on the disc together? list: [{ song, sectors }].
  async function checkRoom(image, list, { exe }) {
    const room = await readRoom(image, exe);
    if (list.every(({ song, sectors }) => sectors <= room.own(song))) return { ok: true, overSectors: 0, growthSectors: 0 };
    const plan = room.X.plan(room.layout, list.map(({ song, sectors }) => ({ track: song, sectors })), room.options);
    const overSectors = Math.max(0, plan.growthSectors - room.free);
    return { ok: overSectors === 0, overSectors, growthSectors: plan.growthSectors };
  }

  // Eight tracks lie side by side in an XA file, so one more sector of one song takes eight sectors of the disc.
  function roomMessage(overSectors) {
    const more = Math.max(1, Math.ceil(overSectors / 8 * SAMPLES_PER_STEREO_SECTOR / XA_SAMPLE_RATE));
    return `These songs together need about ${more} more second${more === 1 ? '' : 's'} of space than this disc has. Shorten one of them or remove one.`;
  }

  // One plan for all new audio of a save, or null when every song fits its own track. items: [{ track, xa, slot }].
  async function planNewAudio(image, exe, items) {
    if (items.every(({ xa, slot }) => xa.byteLength / XA_BODY_SIZE <= slot)) return null;
    const room = await readRoom(image, exe);
    return {
      longest: room.longest,
      async build(place) {
        const wants = items.map(({ track, xa }) => ({ track, sectors: xa.byteLength / XA_BODY_SIZE }));
        const plan = room.X.plan(room.layout, wants, room.options);
        if (plan.growthSectors > room.free) throw new Error(roomMessage(plan.growthSectors - room.free));
        const built = await room.X.build(image, room.layout, plan, new Map(items.map(({ track, xa }) => [track, xa])));
        let sectorsAtEnd = 0;
        for (const spec of built.grow.values()) {
          spec.place = place || 'order';
          sectorsAtEnd += spec.sectors;
        }
        if (place === 'end' && sectorsAtEnd > room.free) {
          throw new Error('There is not enough space on this disc for these long songs together with the added content. Shorten one of the songs or remove one.');
        }
        return { grow: built.grow, sectorPatches: built.sectorPatches, mapChanges: plan.mapChanges };
      },
    };
  }

  // The game looks a song's chart up in row A on the Bust a Groove 2 stages and in row B on the added stages.
  // A track that is not in the row is danced with the stage's own chart.
  async function readOtherCeSongs({ exe, view, stopTableOff, readRow, chartRows, stageSongs }) {
    const charts = [];
    for (const rowIndex of chartRows) {
      charts.push(new Map(SongChart.parseRow(await readRow(rowIndex)).map((e) => [e.track, e.chart])));
    }
    const stageOfJp = new Map(Object.entries(CE_JP_TRACK_FOR_SONG).map(([song, track]) => [track, Number(song)]));
    const out = [];
    for (const { track, title } of otherCeTracks()) {
      const seconds = view.getUint16(stopTableOff + track * 2, true);
      if (seconds < 1) continue; // an older version without this song
      let info;
      try {
        info = ceTrackInfo(exe, track);
      } catch (_err) {
        continue;
      }
      const stage = stageOfJp.has(track) ? stageSongs[stageOfJp.get(track)] : null;
      out.push({
        song: track,
        title,
        other: true,
        rows: [],
        chart: charts[0].get(track) || charts[1].get(track) || (stage ? stage.chart : null),
        chartBytes: CHART_HOME_BYTES,
        chartOffset: -1,
        seconds,
        maxSections: CHART_HOME_MAX_SECTIONS,
        track,
        xaPath: info.path,
        channel: info.channel,
        fileNumber: info.fileNumber,
      });
    }
    return out;
  }

  // allTracks: also list the songs that are not one of the 12 stage songs (needs chartRows).
  async function readCeSongs({ exe, readRow, chartRows, image, allTracks }) {
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be a function.');
    }
    if (chartRows !== undefined && chartRows !== null) {
      if (!Array.isArray(chartRows) || chartRows.length !== 2 || !Number.isInteger(chartRows[0]) || !Number.isInteger(chartRows[1])) {
        throw new TypeError('chartRows must be a two-element array of row indices.');
      }
    }
    const { view, stopTableOff, ptrs } = validateCeExe(exe);

    const rowsBySong = Array.from({ length: PTR_TABLE_SONGS }, () => []);
    const chartBySong = new Array(PTR_TABLE_SONGS).fill(null);
    const offsetBySong = new Array(PTR_TABLE_SONGS).fill(-1);
    const movedBySong = new Array(PTR_TABLE_SONGS).fill(false);
    const canMoveBySong = new Array(PTR_TABLE_SONGS).fill(true);
    const moveAddrBySong = new Array(PTR_TABLE_SONGS).fill(null);

    for (let r = STAGE_ROW_MIN; r <= STAGE_ROW_MAX; r++) {
      let row;
      try {
        row = await readRow(r);
      } catch (_err) {
        continue;
      }
      if (!(row instanceof Uint8Array)) continue;

      let dfs;
      try {
        dfs = ArchiveEdit.parseDfs(row);
      } catch (_err) {
        continue;
      }
      if (dfs.count < 1) continue;
      const member0 = dfs.children[0];
      if (member0.length < DBI_HEADER_BYTES || !matchesAscii(member0, 0, 'DBI_')) {
        continue;
      }

      for (let song = 0; song < PTR_TABLE_SONGS; song++) {
        const off = ptrs[song] - DBI_LOAD_ADDR + DBI_HEADER_BYTES;
        if (off < DBI_HEADER_BYTES || off + 10 > member0.length) {
          continue;
        }
        let parsed;
        try {
          parsed = SongChart.parseChart(member0, off);
        } catch (_err) {
          continue;
        }
        if (!isValidStageChart(parsed)) {
          continue;
        }
        const alreadyMoved = isCeMovedChart(member0, off);
        rowsBySong[song].push(r);
        if (chartBySong[song] === null) {
          chartBySong[song] = parsed;
          offsetBySong[song] = off;
          movedBySong[song] = alreadyMoved;
        } else if (movedBySong[song] !== alreadyMoved) {
          movedBySong[song] = false;
        }
        if (!alreadyMoved && canMoveBySong[song]) {
          const probe = buildCeMovedRow(row, null);
          if (!probe) {
            canMoveBySong[song] = false;
          } else if (moveAddrBySong[song] === null) {
            moveAddrBySong[song] = probe.chartAddr;
          } else if (moveAddrBySong[song] !== probe.chartAddr) {
            canMoveBySong[song] = false;
          }
        }
      }
    }

    const songs = new Array(PTR_TABLE_SONGS);
    for (let song = 0; song < PTR_TABLE_SONGS; song++) {
      const chart = chartBySong[song];
      if (!chart || rowsBySong[song].length === 0) {
        throw new Error(`Could not find chart data for ${songTitle(song)}.`);
      }
      const info = ceTrackInfo(exe, song);
      const isMoved = movedBySong[song];
      const chartBytes = isMoved ? CHART_HOME_BYTES : 8 + 2 * chart.sections.length + 2;
      const canMove = isMoved || canMoveBySong[song];
      const entry = {
        song,
        title: songTitle(song),
        rows: rowsBySong[song],
        chart,
        chartBytes,
        chartOffset: offsetBySong[song],
        seconds: view.getUint16(stopTableOff + song * 2, true),
        maxSections: canMove ? CHART_HOME_MAX_SECTIONS : Math.floor((chartBytes - 10) / 2),
        track: song,
        xaPath: info.path,
        channel: info.channel,
        fileNumber: info.fileNumber,
      };
      songs[song] = entry;
    }

    if (allTracks) {
      if (!chartRows) throw new TypeError('chartRows are needed to list every song.');
      songs.push(...await readOtherCeSongs({ exe, view, stopTableOff, readRow, chartRows, stageSongs: songs.slice() }));
    }
    if (image) await addRoom(songs, { image, exe });

    return songs;
  }

  function planSong({ songs, song, chart, seconds, audioSectors, capacity }) {
    const problems = [];
    const warnings = [];

    const entry = Array.isArray(songs) ? songs.find((s) => s && s.song === song) : null;
    if (!entry) {
      problems.push(`${songTitle(song)} was not found on this disc.`);
      return { problems, warnings };
    }

    const maxSections = Number.isInteger(entry.maxSections)
      ? entry.maxSections
      : Math.floor((entry.chartBytes - 10) / 2);
    const maxBytes = Number.isInteger(entry.maxSections)
      ? 8 + 2 * entry.maxSections + 2
      : entry.chartBytes;
    let reportedSizeError = false;

    if (chart !== undefined && chart !== null) {
      if (Array.isArray(chart.sections)) {
        const neededBytes = 8 + 2 * chart.sections.length + 2;
        if (chart.sections.length > maxSections) {
          problems.push(
            `Chart has ${chart.sections.length} sections (${neededBytes} bytes), ` +
            `but only ${maxSections} sections fit (${maxBytes} bytes).`
          );
          reportedSizeError = true;
        }
      }

      const chartProblems = SongChart.checkChart(chart, { maxBytes });
      for (const msg of chartProblems) {
        if (reportedSizeError && /exceeds the \d+-byte limit\.?$/.test(msg)) {
          continue;
        }
        problems.push(msg);
      }
      // isValidStageChart finds the stage songs' charts again by this length.
      if (!entry.other && Number.isInteger(chart.beats) && chart.beats >= 1 && chart.beats < MIN_CHART_BEATS) {
        problems.push(`The chart of ${songTitle(song)} needs at least ${MIN_CHART_BEATS} beats (got ${chart.beats}).`);
      }
    }

    let audioSeconds = null;
    if (audioSectors !== undefined && audioSectors !== null) {
      if (!Number.isInteger(audioSectors) || audioSectors < 1) {
        problems.push('Audio must have at least 1 sector.');
      } else {
        audioSeconds = (audioSectors * SAMPLES_PER_STEREO_SECTOR) / XA_SAMPLE_RATE;
        if (capacity !== undefined && capacity !== null && audioSectors > capacity) {
          problems.push(
            `Audio needs ${audioSectors} sectors, but ${songTitle(song)} only has room for ${capacity} sectors.`
          );
        }
      }
    }

    let validSeconds = false;
    if (seconds !== undefined && seconds !== null) {
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_U16) {
        problems.push(`Stop time must be a whole number of seconds from 1 to ${MAX_U16}.`);
      } else {
        validSeconds = true;
        if (audioSeconds !== null && seconds > audioSeconds) {
          problems.push(
            `Stop time (${seconds} s) is longer than the audio (${audioSeconds.toFixed(1)} s).`
          );
        }
      }
    }

    if (
      validSeconds &&
      chart &&
      Number.isInteger(chart.firstBeat) &&
      chart.firstBeat >= 0 &&
      Number.isInteger(chart.frames) &&
      chart.frames >= 1
    ) {
      const chartEndSeconds = (chart.firstBeat + chart.frames) / SongChart.FPS;
      if (chartEndSeconds > seconds) {
        problems.push(
          `Chart ends at ${chartEndSeconds.toFixed(1)} s, after the stop time (${seconds} s).`
        );
      } else if (seconds - chartEndSeconds > MAX_WARN_TAIL_SECONDS) {
        warnings.push(
          `Music plays for ${(seconds - chartEndSeconds).toFixed(1)} s after the chart ends.`
        );
      }
    }

    return { problems, warnings };
  }

  function patchRow(rowBytes, chartOffset, chart, chartBytes) {
    if (!(rowBytes instanceof Uint8Array)) {
      throw new TypeError('rowBytes must be a Uint8Array.');
    }
    const dfs = ArchiveEdit.parseDfs(rowBytes);
    if (dfs.count < 1) {
      throw new Error('Stage row has no DFS_ members.');
    }
    const member0 = dfs.children[0];
    const member0Start = dfs.offsets[0];
    if (member0.length < DBI_HEADER_BYTES || !matchesAscii(member0, 0, 'DBI_')) {
      throw new Error('Stage row member 0 is not a DBI_ block.');
    }
    if (!Number.isInteger(chartBytes) || chartBytes < 10) {
      throw new RangeError(`Invalid chartBytes: ${chartBytes}.`);
    }
    if (
      !Number.isInteger(chartOffset) ||
      chartOffset < DBI_HEADER_BYTES ||
      chartOffset + chartBytes > member0.length
    ) {
      throw new RangeError(`Chart offset ${chartOffset} (${chartBytes} bytes) is outside member 0.`);
    }

    const encoded = SongChart.encodeChart(chart, { maxBytes: chartBytes });
    const out = rowBytes.slice();
    const absStart = member0Start + chartOffset;
    out.fill(0, absStart, absStart + chartBytes);
    out.set(encoded, absStart);
    return out;
  }

  function patchExe(exe, track, seconds) {
    const { lenTableOff } = validateUsaExe(exe);
    if (!Number.isInteger(track) || track < 0 || track >= LENGTH_TABLE_ENTRIES) {
      throw new RangeError(`Track must be an integer from 0 to ${LENGTH_TABLE_ENTRIES - 1}.`);
    }
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_U16) {
      throw new RangeError(`Stop time must be a whole number of seconds from 1 to ${MAX_U16}.`);
    }
    const out = exe.slice();
    const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
    outView.setUint16(lenTableOff + track * 2, seconds, true);
    return out;
  }

  function patchCeExe(exe, track, seconds) {
    const { stopTableOff } = validateCeExe(exe);
    if (!Number.isInteger(track) || track < 0 || track >= CE_TRACK_COUNT) {
      throw new RangeError(`Track must be an integer from 0 to ${CE_TRACK_COUNT - 1}.`);
    }
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_U16) {
      throw new RangeError(`Stop time must be a whole number of seconds from 1 to ${MAX_U16}.`);
    }
    const out = exe.slice();
    const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
    outView.setUint16(stopTableOff + track * 2, seconds, true);
    return out;
  }

  function appendToChartRow(rowBytes, track, chart) {
    const entries = SongChart.parseRow(rowBytes);
    if (entries.length >= CE_CHART_MAX_SLOTS) {
      throw new RangeError(`Chart row is full (${CE_CHART_MAX_SLOTS} charts).`);
    }
    if (entries.some((e) => e.track === track)) {
      throw new Error(`Track ${track} is already in the chart row.`);
    }
    const encoded = SongChart.encodeChart(chart, { maxBytes: CE_CHART_SLOT_BYTES });
    const out = new Uint8Array(Math.max(rowBytes.length, CE_CHART_ROW_BYTES));
    out.set(rowBytes, 0);
    const index = entries.length;
    out[index] = track;
    out[index + 1] = CE_TRACK_END_MARKER;
    const slotStart = (index + 1) * CE_CHART_SLOT_BYTES;
    out.fill(0, slotStart, slotStart + CE_CHART_SLOT_BYTES);
    out.set(encoded, slotStart);
    return out;
  }

  function normalizePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/;\d+$/, '').toUpperCase();
  }

  function xaPath(track) {
    if (!Number.isInteger(track) || track < 0 || track >= LENGTH_TABLE_ENTRIES) {
      throw new RangeError(`Track must be an integer from 0 to ${LENGTH_TABLE_ENTRIES - 1}.`);
    }
    const fileIndex = track >> 3;
    return `XA/BUST2_0${fileIndex + 1}.XA`;
  }

  function findDiscFile(image, path) {
    if (!image || !image._internal || !image._internal.source) {
      throw new TypeError('Invalid disc image handle. Pass the object returned by DiscImage.open().');
    }
    const norm = normalizePath(path);
    const byPath = image._internal.filesByPath;
    if (byPath && byPath.has(norm)) {
      return byPath.get(norm);
    }
    const found = Array.isArray(image.files)
      ? image.files.find((f) => normalizePath(f.path) === norm)
      : null;
    if (!found) {
      throw new Error(`File not found in disc image: ${path}`);
    }
    return found;
  }

  async function readSourceBytes(source, start, end) {
    if (source instanceof Uint8Array) {
      return source.subarray(start, end);
    }
    const buf = await source.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  function writeU32LE(buf, offset, value) {
    buf[offset] = value & 0xFF;
    buf[offset + 1] = (value >>> 8) & 0xFF;
    buf[offset + 2] = (value >>> 16) & 0xFF;
    buf[offset + 3] = (value >>> 24) & 0xFF;
  }

  function buildXaSector(header16, fileNumber, channel, submode, codingInfo, body2324) {
    const sector = new Uint8Array(RAW_SECTOR_SIZE);
    sector.set(header16, 0);
    sector[SUBHEADER_OFF] = fileNumber;
    sector[SUBHEADER_OFF + 1] = channel;
    sector[SUBHEADER_OFF + 2] = submode;
    sector[SUBHEADER_OFF + 3] = codingInfo;
    sector[SUBHEADER_OFF + 4] = fileNumber;
    sector[SUBHEADER_OFF + 5] = channel;
    sector[SUBHEADER_OFF + 6] = submode;
    sector[SUBHEADER_OFF + 7] = codingInfo;
    if (body2324) {
      sector.set(body2324, DATA_OFF);
    }
    const edc = DiscImage.computeEdc(sector, SUBHEADER_OFF, FORM2_EDC_LEN);
    writeU32LE(sector, FORM2_EDC_OFF, edc);
    return sector;
  }

  async function scanXaTrack(image, track, keepHeaders) {
    const path = xaPath(track);
    const channel = track & 7;
    const entry = findDiscFile(image, path);
    const source = image._internal.source;

    const audioSlots = [];
    let pendingFiller = [];
    let audioCount = 0;
    let fillerCount = 0;
    let origAudioSubmode = SUBMODE_DEFAULT_AUDIO;
    let hasOrigAudioSubmode = false;
    let slotMod = channel;
    let seenAudio = false;

    let remaining = entry.sectors;
    let fileSecIdx = 0;
    let curLba = entry.lba;

    while (remaining > 0) {
      const batch = Math.min(remaining, MAX_CHUNK_SECTORS);
      const raw = await readSourceBytes(
        source,
        curLba * RAW_SECTOR_SIZE,
        (curLba + batch) * RAW_SECTOR_SIZE
      );

      for (let i = 0; i < batch; i++) {
        const base = i * RAW_SECTOR_SIZE;
        const ch = raw[base + SUBHEADER_OFF + 1];
        const sm = raw[base + SUBHEADER_OFF + 2];
        const idx = fileSecIdx + i;

        if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === channel) {
          if (!hasOrigAudioSubmode) {
            origAudioSubmode = sm & ~SUBMODE_EOF;
            hasOrigAudioSubmode = true;
            slotMod = idx & 7;
          }
          seenAudio = true;
          audioCount++;
          fillerCount = 0;
          if (keepHeaders) {
            pendingFiller = [];
            audioSlots.push({
              index: idx,
              isAudio: true,
              hadEof: (sm & SUBMODE_EOF) !== 0,
              header: new Uint8Array(raw.subarray(base, base + SUBHEADER_OFF)),
            });
          }
        } else if (seenAudio && (idx & 7) === slotMod && (sm & SUBMODE_MEDIA_MASK) === 0) {
          fillerCount++;
          if (keepHeaders) {
            pendingFiller.push({
              index: idx,
              isAudio: false,
              hadEof: false,
              header: new Uint8Array(raw.subarray(base, base + SUBHEADER_OFF)),
            });
          }
        }
      }

      fileSecIdx += batch;
      curLba += batch;
      remaining -= batch;
    }

    return {
      path,
      channel,
      fileNumber: 1,
      origAudioSubmode,
      audioCount,
      capacity: audioCount + fillerCount,
      slots: keepHeaders ? audioSlots.concat(pendingFiller) : null,
    };
  }

  async function scanCeXaTrack(image, track, exe, keepHeaders) {
    const info = ceTrackInfo(exe, track);
    const entry = findDiscFile(image, info.path);
    const source = image._internal.source;

    const slots = keepHeaders ? [] : null;
    let audioCount = 0;
    let totalSlots = 0;
    let origAudioSubmode = SUBMODE_DEFAULT_AUDIO;
    let hasOrigAudioSubmode = false;
    let slotMod = info.channel;

    let remaining = entry.sectors;
    let fileSecIdx = 0;
    let curLba = entry.lba;

    while (remaining > 0) {
      const batch = Math.min(remaining, MAX_CHUNK_SECTORS);
      const raw = await readSourceBytes(
        source,
        curLba * RAW_SECTOR_SIZE,
        (curLba + batch) * RAW_SECTOR_SIZE
      );

      for (let i = 0; i < batch; i++) {
        const base = i * RAW_SECTOR_SIZE;
        const ch = raw[base + SUBHEADER_OFF + 1];
        const sm = raw[base + SUBHEADER_OFF + 2];
        const idx = fileSecIdx + i;

        if (idx === entry.sectors - 1 && (sm & SUBMODE_EOF) !== 0 && (sm & SUBMODE_MEDIA_MASK) === 0) {
          continue;
        }

        if ((sm & SUBMODE_AUDIO_FORM2) === SUBMODE_AUDIO_FORM2 && ch === info.channel) {
          if (!hasOrigAudioSubmode) {
            origAudioSubmode = sm & ~SUBMODE_EOF;
            hasOrigAudioSubmode = true;
            slotMod = idx & 7;
          }
          audioCount++;
          totalSlots++;
          if (keepHeaders) {
            slots.push({
              index: idx,
              isAudio: true,
              hadEof: (sm & SUBMODE_EOF) !== 0,
              header: new Uint8Array(raw.subarray(base, base + SUBHEADER_OFF)),
            });
          }
        } else if ((idx & 7) === slotMod && (sm & SUBMODE_MEDIA_MASK) === 0 && (sm & SUBMODE_EOF) === 0) {
          totalSlots++;
          if (keepHeaders) {
            slots.push({
              index: idx,
              isAudio: false,
              hadEof: false,
              header: new Uint8Array(raw.subarray(base, base + SUBHEADER_OFF)),
            });
          }
        }
      }

      fileSecIdx += batch;
      curLba += batch;
      remaining -= batch;
    }

    return {
      path: info.path,
      channel: info.channel,
      fileNumber: info.fileNumber,
      origAudioSubmode,
      audioCount,
      capacity: totalSlots,
      slots,
    };
  }

  async function capacity(image, track, options) {
    const scan = options && options.exe && isCeExe(options.exe)
      ? await scanCeXaTrack(image, track, options.exe, false)
      : await scanXaTrack(image, track, false);
    return scan.capacity;
  }

  function isXaAudio(xa) {
    return xa instanceof Uint8Array && xa.byteLength > 0 && xa.byteLength % XA_BODY_SIZE === 0;
  }

  async function xaPatches(image, track, xaBytes, options) {
    if (!(xaBytes instanceof Uint8Array)) {
      throw new TypeError('xaBytes must be a Uint8Array.');
    }
    if (xaBytes.byteLength === 0 || xaBytes.byteLength % XA_BODY_SIZE !== 0) {
      throw new RangeError(
        `xaBytes length must be a positive multiple of ${XA_BODY_SIZE} bytes.`
      );
    }

    const scan = options && options.exe && isCeExe(options.exe)
      ? await scanCeXaTrack(image, track, options.exe, true)
      : await scanXaTrack(image, track, true);
    const newCount = xaBytes.byteLength / XA_BODY_SIZE;
    if (newCount > scan.slots.length) {
      throw new RangeError(
        `Audio needs ${newCount} sectors, but track ${track} only has room for ${scan.slots.length} sectors.`
      );
    }

    const patches = new Map();
    let lastCodingInfo = 0;

    for (let i = 0; i < newCount; i++) {
      const slot = scan.slots[i];
      const srcOff = i * XA_BODY_SIZE;
      const codingInfo = xaBytes[srcOff + 3];
      lastCodingInfo = codingInfo;
      const isLast = i === newCount - 1;
      const submode = (isLast && slot.hadEof)
        ? (scan.origAudioSubmode | SUBMODE_EOF)
        : scan.origAudioSubmode;
      const body = xaBytes.subarray(srcOff + 8, srcOff + 8 + FORM2_EDC_LEN - 8);
      patches.set(slot.index, buildXaSector(slot.header, scan.fileNumber, scan.channel, submode, codingInfo, body));
    }

    for (let i = newCount; i < scan.slots.length; i++) {
      const slot = scan.slots[i];
      if (!slot.isAudio) continue;
      const submode = slot.hadEof
        ? (scan.origAudioSubmode | SUBMODE_EOF)
        : scan.origAudioSubmode;
      patches.set(slot.index, buildXaSector(slot.header, scan.fileNumber, scan.channel, submode, lastCodingInfo, null));
    }

    return patches;
  }

  // options.archive: BUST2.BIN with the other changes already in it. Without it the disc's own copy is used.
  // options.extraAudio: [{ track, xa }], audio of added songs. It is only written here (extraPlaced) when a song of
  // this save is longer than its track, because then all new audio shares one plan. options.place: 'order' or 'end'.
  async function applySongs(image, list, options) {
    if (!Array.isArray(list)) {
      throw new TypeError('list must be an array.');
    }

    const replacements = new Map();
    const sectorPatches = new Map();
    const extraAudio = (options && options.extraAudio) || [];
    if (list.length === 0 && extraAudio.length === 0) {
      return { replacements, sectorPatches };
    }

    const seenSongs = new Set();
    for (const item of list) {
      if (!item || typeof item !== 'object') {
        throw new TypeError('Each song entry must be an object.');
      }
      if (seenSongs.has(item.song)) {
        throw new Error(`${songTitle(item.song)} appears more than once.`);
      }
      seenSongs.add(item.song);
    }

    const hasExe = Array.isArray(image.files) &&
      image.files.some((f) => normalizePath(f.path) === EXE_PATH);
    if (!hasExe) {
      throw new Error(USA_ONLY_ERROR);
    }

    const exe = await image.readFile(EXE_PATH);
    const exeInfo = validateUsaExe(exe);
    const edited = options && options.archive;
    if (edited && !(edited instanceof Uint8Array)) throw new TypeError('archive must be a Uint8Array.');
    const usaRegionCrcs = options && options.usaRegionCrcs;
    const bust2 = edited || await image.readFile(ARCHIVE_PATH);
    const songs = readSongs({ exe, readRow: (r) => ArchiveEdit.rowBytes(bust2, r), usaRegionCrcs });

    const newAudio = [];
    for (const item of list) {
      // An unknown song number is refused by planSong below.
      if (!isXaAudio(item.xa) || !songs.some((s) => s.song === item.song)) continue;
      newAudio.push({ track: item.song, xa: item.xa, slot: await capacity(image, item.song) });
    }
    for (const { track, xa } of extraAudio) newAudio.push({ track, xa, slot: await capacity(image, track) });
    const room = await planNewAudio(image, exe, newAudio);

    // Validate every requested song before applying edits.
    for (const item of list) {
      const entry = songs.find((s) => s.song === item.song);
      if (
        entry &&
        item.chart !== undefined &&
        item.chart !== null &&
        Array.isArray(item.chart.sections) &&
        !entry.chartInExe
      ) {
        const neededBytes = 8 + 2 * item.chart.sections.length + 2;
        if (neededBytes > entry.chartBytes && neededBytes <= CHART_HOME_BYTES) {
          const region = usaRegionForSong(entry.song);
          if (!usaRegionCanHost(exe, exeInfo.loadAddr, exeInfo.ptrs, region, { usaRegionCrcs })) {
            throw new Error(USA_REGION_CHANGED_ERROR);
          }
        }
      }

      let audioSectors = null;
      let cap = null;
      if (item.xa !== undefined && item.xa !== null) {
        if (!(item.xa instanceof Uint8Array)) {
          throw new TypeError(`${songTitle(item.song)}: xa must be a Uint8Array.`);
        }
        if (item.xa.byteLength === 0 || item.xa.byteLength % XA_BODY_SIZE !== 0) {
          throw new RangeError(
            `${songTitle(item.song)}: xa length must be a positive multiple of ${XA_BODY_SIZE} bytes.`
          );
        }
        audioSectors = item.xa.byteLength / XA_BODY_SIZE;
        const own = newAudio.find((a) => a.track === item.song);
        cap = own ? own.slot : null;
        if (own && room) cap = Math.max(cap, room.longest(item.song));
      }

      const plan = planSong({
        songs,
        song: item.song,
        chart: item.chart,
        seconds: item.seconds,
        audioSectors,
        capacity: cap,
      });
      if (plan.problems.length > 0) {
        const err = new Error(plan.problems.join('; '));
        err.problems = plan.problems.slice();
        throw err;
      }
    }

    let nextExe = exe;
    let exeChanged = false;
    const rowOps = [];

    for (const item of list) {
      const entry = songs.find((s) => s.song === item.song);

      if (item.chart !== undefined && item.chart !== null) {
        const neededBytes = 8 + 2 * item.chart.sections.length + 2;
        if (entry.chartInExe || neededBytes > entry.chartBytes) {
          nextExe = writeChartAtUsaHome(nextExe, item.song, item.chart, exeInfo.loadAddr, exeInfo.ptrTableOff);
          exeChanged = true;
        } else {
          for (const rowIndex of entry.rows) {
            const origRow = ArchiveEdit.rowBytes(bust2, rowIndex);
            const patchedRow = patchRow(origRow, entry.chartOffset, item.chart, entry.chartBytes);
            rowOps.push({ row: rowIndex, member: null, bytes: patchedRow });
          }
        }
      }

      if (item.seconds !== undefined && item.seconds !== null) {
        nextExe = patchExe(nextExe, item.song, item.seconds);
        exeChanged = true;
      }

      if (!room && item.xa !== undefined && item.xa !== null) {
        const path = xaPath(item.song);
        const patches = await xaPatches(image, item.song, item.xa);
        let fileMap = sectorPatches.get(path);
        if (!fileMap) {
          fileMap = new Map();
          sectorPatches.set(path, fileMap);
        }
        for (const [secIdx, secBytes] of patches.entries()) {
          fileMap.set(secIdx, secBytes);
        }
      }
    }

    if (rowOps.length > 0) {
      const plan = ArchiveEdit.planImport(bust2, rowOps);
      if (plan.rows.length > 0) {
        replacements.set(ARCHIVE_PATH, ArchiveEdit.applyPlan(bust2, plan));
      }
    }

    if (edited && !replacements.has(ARCHIVE_PATH)) replacements.set(ARCHIVE_PATH, edited);

    if (exeChanged) {
      replacements.set(EXE_PATH, nextExe);
    }

    if (room) {
      const placed = await room.build(options && options.place);
      return { replacements, sectorPatches: placed.sectorPatches, grow: placed.grow, extraPlaced: true };
    }
    return { replacements, sectorPatches };
  }

  async function applySong(image, spec, options) {
    return applySongs(image, [spec], options);
  }

  async function applyCeSongs(image, list, options) {
    if (!Array.isArray(list)) {
      throw new TypeError('list must be an array.');
    }
    const opts = options && typeof options === 'object' ? options : {};
    const { exe, readRow, chartRows } = opts;
    const exeInfo = validateCeExe(exe);
    if (typeof readRow !== 'function') {
      throw new TypeError('readRow must be a function.');
    }
    if (!Array.isArray(chartRows) || chartRows.length !== 2 || !Number.isInteger(chartRows[0]) || !Number.isInteger(chartRows[1])) {
      throw new TypeError('chartRows must be a two-element array of row indices.');
    }

    const rows = new Map();
    const sectorPatches = new Map();
    const warnings = [];
    if (list.length === 0) {
      return { rows, exe: exe.slice(), exeChanged: false, sectorPatches, warnings };
    }

    const seenSongs = new Set();
    for (const item of list) {
      if (!item || typeof item !== 'object') {
        throw new TypeError('Each song entry must be an object.');
      }
      if (seenSongs.has(item.song)) {
        throw new Error(`${songTitle(item.song)} appears more than once.`);
      }
      seenSongs.add(item.song);
    }

    const songs = await readCeSongs({
      exe,
      readRow,
      chartRows,
      allTracks: list.some((item) => item.song >= PTR_TABLE_SONGS),
    });

    const newAudio = [];
    for (const item of list) {
      if (!isXaAudio(item.xa) || !songs.some((s) => s.song === item.song)) continue;
      newAudio.push({ track: item.song, xa: item.xa, slot: await capacity(image, item.song, { exe }) });
    }
    const room = await planNewAudio(image, exe, newAudio);

    for (const item of list) {
      let audioSectors = null;
      let cap = null;
      if (item.xa !== undefined && item.xa !== null) {
        if (!(item.xa instanceof Uint8Array)) {
          throw new TypeError(`${songTitle(item.song)}: xa must be a Uint8Array.`);
        }
        if (item.xa.byteLength === 0 || item.xa.byteLength % XA_BODY_SIZE !== 0) {
          throw new RangeError(
            `${songTitle(item.song)}: xa length must be a positive multiple of ${XA_BODY_SIZE} bytes.`
          );
        }
        audioSectors = item.xa.byteLength / XA_BODY_SIZE;
        const own = newAudio.find((a) => a.track === item.song);
        cap = own ? own.slot : null;
        if (own && room) cap = Math.max(cap, room.longest(item.song));
      }

      const plan = planSong({
        songs,
        song: item.song,
        chart: item.chart,
        seconds: item.seconds,
        audioSectors,
        capacity: cap,
      });
      if (plan.problems.length > 0) {
        const err = new Error(plan.problems.join('; '));
        err.problems = plan.problems.slice();
        throw err;
      }
    }

    async function getRow(rowIndex) {
      if (rows.has(rowIndex)) return rows.get(rowIndex);
      const data = await readRow(rowIndex);
      if (!(data instanceof Uint8Array)) {
        throw new Error(`Could not read row ${rowIndex}.`);
      }
      return data;
    }

    const [rowA, rowB] = chartRows;
    let nextExe = exe.slice();
    let exeChanged = false;

    // The other songs come first: a stage song keeps the old chart for its Japanese version only when that has none yet.
    for (const item of list) {
      const entry = songs.find((s) => s.song === item.song);
      if (!entry.other || item.chart === undefined || item.chart === null) continue;
      for (const [rowIndex, where] of [[rowA, 'Bust a Groove 2'], [rowB, 'added']]) {
        const bytes = await getRow(rowIndex);
        const entries = SongChart.parseRow(bytes);
        if (entries.some((e) => e.track === entry.track)) {
          rows.set(rowIndex, SongChart.replaceInRow(bytes, entry.track, item.chart));
        } else if (entries.length < CE_CHART_MAX_SLOTS) {
          rows.set(rowIndex, appendToChartRow(bytes, entry.track, item.chart));
        } else {
          warnings.push(
            `${entry.title} (track ${entry.track}) keeps the stage's own dance chart on the ${where} stages, because the disc has no free place for another chart. It may be off the beat there.`
          );
        }
      }
    }

    for (const item of list) {
      const entry = songs.find((s) => s.song === item.song);

      if (!entry.other && item.chart !== undefined && item.chart !== null) {
        if (Object.prototype.hasOwnProperty.call(CE_JP_TRACK_FOR_SONG, item.song)) {
          const jpTrack = CE_JP_TRACK_FOR_SONG[item.song];
          const rowABytes = await getRow(rowA);
          const entriesA = SongChart.parseRow(rowABytes);
          if (!entriesA.some((e) => e.track === jpTrack)) {
            if (entriesA.length < CE_CHART_MAX_SLOTS) {
              rows.set(rowA, appendToChartRow(rowABytes, jpTrack, entry.chart));
            } else {
              warnings.push(
                `The Japanese version of ${songTitle(item.song)} will also use the new dance chart and may be off the beat.`
              );
            }
          }
        }

        const neededBytes = 8 + 2 * item.chart.sections.length + 2;
        if (neededBytes > entry.chartBytes) {
          const encoded = SongChart.encodeChart(item.chart, { maxBytes: CHART_HOME_BYTES });
          let movedAddr = null;
          for (const rowIndex of entry.rows) {
            const origRow = await getRow(rowIndex);
            const moved = buildCeMovedRow(origRow, encoded);
            if (!moved) {
              throw new Error(`${songTitle(item.song)} has no room for a longer chart.`);
            }
            if (movedAddr !== null && movedAddr !== moved.chartAddr) {
              throw new Error(`${songTitle(item.song)} stage rows do not match.`);
            }
            movedAddr = moved.chartAddr;
            rows.set(rowIndex, moved.row);
          }
          const nextView = new DataView(nextExe.buffer, nextExe.byteOffset, nextExe.byteLength);
          nextView.setUint32(exeInfo.ptrTableOff + entry.song * 4, movedAddr, true);
          exeChanged = true;
        } else {
          for (const rowIndex of entry.rows) {
            const origRow = await getRow(rowIndex);
            rows.set(rowIndex, patchRow(origRow, entry.chartOffset, item.chart, entry.chartBytes));
          }
        }

        for (const chartRowIndex of [rowA, rowB]) {
          const crBytes = await getRow(chartRowIndex);
          const crEntries = SongChart.parseRow(crBytes);
          if (crEntries.some((e) => e.track === entry.track)) {
            rows.set(chartRowIndex, SongChart.replaceInRow(crBytes, entry.track, item.chart));
          }
        }
      }

      if (item.seconds !== undefined && item.seconds !== null) {
        nextExe = patchCeExe(nextExe, entry.track, item.seconds);
        exeChanged = true;
      }

      if (!room && item.xa !== undefined && item.xa !== null) {
        const patches = await xaPatches(image, entry.track, item.xa, { exe });
        let fileMap = sectorPatches.get(entry.xaPath);
        if (!fileMap) {
          fileMap = new Map();
          sectorPatches.set(entry.xaPath, fileMap);
        }
        for (const [secIdx, secBytes] of patches.entries()) {
          fileMap.set(secIdx, secBytes);
        }
      }
    }

    if (room) {
      const placed = await room.build();
      // The track map says in which file and channel each song is; songs that traded places get their new one.
      const { offset } = ceTrackMap(nextExe);
      for (const [track, physical] of placed.mapChanges) nextExe[offset + track] = physical;
      if (placed.mapChanges.size > 0) exeChanged = true;
      return { rows, exe: nextExe, exeChanged, sectorPatches: placed.sectorPatches, grow: placed.grow, warnings };
    }
    return { rows, exe: nextExe, exeChanged, sectorPatches, warnings };
  }

  return {
    USA_ONLY_ERROR,
    SONG_TITLES,
    songTitle,
    isCeExe,
    ceTrackMap,
    ceXaPath,
    buildXaSector,
    xaPath,
    readSongs,
    readCeSongs,
    addRoom,
    checkRoom,
    roomMessage,
    planSong,
    patchRow,
    patchExe,
    capacity,
    xaPatches,
    applySong,
    applySongs,
    applyCeSongs,
  };
});
