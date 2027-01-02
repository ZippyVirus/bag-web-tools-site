/*
 * Bust a Groove 2 (PS1) song source discovery and hand-off store for practice mode.
 *
 * Provides:
 * - openDisc(file, { signal, deps }): opens a USA or Community Edition disc image
 *   and remembers the result for the last File object.
 * - listChoices({ disc, queue, test }): builds ordered select options from the
 *   handed-over test song, the build queue, and the open disc.
 * - makeSong(choice, disc, options): loads the chosen entry via SongPracticeLoad.
 * - handoff: single-slot IndexedDB store ('bag2ce-practice-song') for handing a
 *   song or chart from Song Audio / Song Charts to Character Editor.
 *
 * Pure browser/Node UMD module, no DOM, no build step.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const deps = {
    DiscImage: isNode ? require('./disc-image.js') : root.DiscImage,
    SongDisc: isNode ? require('./song-disc.js') : root.SongDisc,
    LocalBust2: isNode ? require('./local-bust2.js') : root.LocalBust2,
    CeArchiveSave: isNode ? require('./ce-archive-save.js') : root.CeArchiveSave,
    BAG2ArchiveEdit: isNode ? require('./bag2-archive-edit.js') : root.BAG2ArchiveEdit,
    SongPracticeLoad: isNode ? require('./song-practice-load.js') : root.SongPracticeLoad
  };
  const api = factory(deps, root);
  if (isNode) module.exports = api;
  else root.SongPracticeSource = api;
})(globalThis, function (deps, root) {
  'use strict';

  const EXE_PATH = 'SLUS_011.59';
  const ARCHIVE_PATH = 'BUST2.BIN';
  const SECTOR_BYTES = 2336;

  const GROUP_TEST = 'Ready to test';
  const GROUP_QUEUE = "In the builder's queue";
  const GROUP_DISC = 'On the disc';

  const UNSUPPORTED_DISC_ERROR =
    'Open a North American or Community Edition game disc (.bin) to play its songs.';
  const NO_STORAGE_ERROR = 'Browser storage is unavailable.';

  const HANDOFF_DB = 'bag2ce-practice-song';
  const HANDOFF_VERSION = 1;
  const HANDOFF_STORE = 'song';
  const HANDOFF_KEY = 'current';

  let lastDiscFile = null;
  let lastDiscRecord = null;
  let handoffSeq = 0;

  function getDep(name, overrides, message) {
    const api = (overrides && overrides[name]) || deps[name] || (root && root[name]);
    if (!api) {
      throw new Error(message || `${name} is not loaded.`);
    }
    return api;
  }

  function getOptionalDep(name) {
    return deps[name] || (root && root[name]) || null;
  }

  function makeAbortError() {
    const err = new Error('Opening this song was cancelled.');
    err.name = 'AbortError';
    return err;
  }

  function checkAborted(signal) {
    if (signal && signal.aborted) {
      throw makeAbortError();
    }
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  function isValidChartObject(chart) {
    if (!isPlainObject(chart)) return false;
    if (!Number.isInteger(chart.firstBeat)) return false;
    if (!Number.isInteger(chart.frames) || chart.frames < 1) return false;
    if (!Number.isInteger(chart.beats) || chart.beats < 1) return false;
    if (!Number.isInteger(chart.introBeats) || chart.introBeats < 0) return false;
    if (!Array.isArray(chart.sections) || chart.sections.length === 0) return false;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!isPlainObject(sec)) return false;
      if (!Number.isInteger(sec.beats) || sec.beats < 1) return false;
      if (!Number.isInteger(sec.type) || sec.type < 0) return false;
    }
    return true;
  }

  function copyChart(chart) {
    return {
      firstBeat: chart.firstBeat,
      frames: chart.frames,
      beats: chart.beats,
      introBeats: chart.introBeats,
      sections: chart.sections.map((sec) => ({ beats: sec.beats, type: sec.type }))
    };
  }

  function songTitleFor(song) {
    const SongDisc = getOptionalDep('SongDisc');
    if (SongDisc && typeof SongDisc.songTitle === 'function') {
      return SongDisc.songTitle(song);
    }
    return `Song ${song}`;
  }

  function normalizeDiscPath(path) {
    return String(path || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/;\d+$/, '')
      .toUpperCase();
  }

  async function openDisc(file, options = {}) {
    const opts = isPlainObject(options) ? options : {};
    const signal = opts.signal || null;
    const overrides = isPlainObject(opts.deps) ? opts.deps : null;

    checkAborted(signal);

    if (!file) {
      throw new Error(UNSUPPORTED_DISC_ERROR);
    }

    if (file === lastDiscFile && lastDiscRecord !== null) {
      return lastDiscRecord;
    }

    const DiscImage = getDep('DiscImage', overrides, 'Disc image reader is not loaded.');
    const SongDisc = getDep('SongDisc', overrides, 'Disc song reader is not loaded.');

    const image = await DiscImage.open(file);
    checkAborted(signal);

    const files = Array.isArray(image && image.files) ? image.files : [];
    const exeEntry = files.find((f) => normalizeDiscPath(f && f.path) === EXE_PATH);
    if (!exeEntry) {
      throw new Error(UNSUPPORTED_DISC_ERROR);
    }

    const archiveEntry = files.find((f) => normalizeDiscPath(f && f.path) === ARCHIVE_PATH);
    if (!archiveEntry) {
      throw new Error(UNSUPPORTED_DISC_ERROR);
    }

    const exe = await image.readFile(EXE_PATH);
    checkAborted(signal);
    if (!(exe instanceof Uint8Array)) {
      throw new Error(UNSUPPORTED_DISC_ERROR);
    }

    const archiveBytes = await image.readFile(ARCHIVE_PATH);
    checkAborted(signal);
    if (!(archiveBytes instanceof Uint8Array)) {
      throw new Error(UNSUPPORTED_DISC_ERROR);
    }

    const exeIsCe = typeof SongDisc.isCeExe === 'function' && Boolean(SongDisc.isCeExe(exe));
    let record;

    if (exeIsCe) {
      const LocalBust2 = getDep('LocalBust2', overrides, 'Archive reader is not loaded.');
      const CeArchiveSave = getDep('CeArchiveSave', overrides, 'Community Edition archive helper is not loaded.');

      const archive = await LocalBust2.open(archiveBytes);
      checkAborted(signal);

      const chartRows = CeArchiveSave.chartRows({ archive: archiveBytes, exe });
      const songs = await SongDisc.readCeSongs({
        exe,
        readRow: (r) => archive.read(r),
        chartRows,
        image
      });
      checkAborted(signal);

      record = { kind: 'ce', image, exe, songs };
    } else {
      const BAG2ArchiveEdit = getDep('BAG2ArchiveEdit', overrides, 'Archive reader is not loaded.');

      const songs = SongDisc.readSongs({
        exe,
        readRow: (r) => BAG2ArchiveEdit.rowBytes(archiveBytes, r)
      });
      checkAborted(signal);

      record = { kind: 'usa', image, exe, songs };
    }

    lastDiscFile = file;
    lastDiscRecord = record;
    return record;
  }

  function buildDiscSongMap(disc) {
    const byNumber = new Map();
    if (!isPlainObject(disc) || !Array.isArray(disc.songs)) {
      return byNumber;
    }
    for (let i = 0; i < disc.songs.length; i++) {
      const song = disc.songs[i];
      if (!isPlainObject(song) || !Number.isInteger(song.song)) continue;
      if (!byNumber.has(song.song)) {
        byNumber.set(song.song, song);
      }
    }
    return byNumber;
  }

  function resolveAudioSongItem(item) {
    if (!isPlainObject(item) || item.kind !== 'song') return null;
    if (!(item.bytes instanceof Uint8Array)) return null;

    const SongPracticeLoad = getOptionalDep('SongPracticeLoad');
    if (SongPracticeLoad && typeof SongPracticeLoad.listQueue === 'function') {
      const listed = SongPracticeLoad.listQueue([item]);
      if (listed.length !== 1) return null;
      return {
        kind: 'queue',
        title: listed[0].title,
        id: listed[0].id
      };
    }

    if (item.bytes.length === 0 || item.bytes.length % SECTOR_BYTES !== 0) return null;
    if (!isPlainObject(item.data) || !isValidChartObject(item.data.chart)) return null;
    const seconds = item.data.seconds;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;

    let title = '';
    if (typeof item.data.title === 'string' && item.data.title.trim()) {
      title = item.data.title.trim();
    } else if (Number.isInteger(item.data.song)) {
      title = songTitleFor(item.data.song);
    } else if (typeof item.label === 'string' && item.label.trim()) {
      title = item.label.trim();
    } else {
      return null;
    }

    const id = item.id !== undefined
      ? item.id
      : (Number.isInteger(item.data.song) ? `queue:${item.data.song}` : `queue:${title}`);

    return { kind: 'queue', title, id };
  }

  function resolveChartOnlyItem(item, discSongsByNumber) {
    if (!isPlainObject(item) || item.kind !== 'song') return null;
    if (item.bytes !== undefined && item.bytes !== null) return null;
    if (!isPlainObject(item.data)) return null;
    if (!Number.isInteger(item.data.song)) return null;
    if (!isValidChartObject(item.data.chart)) return null;

    const discSong = discSongsByNumber.get(item.data.song);
    if (!discSong) return null;

    let title = '';
    if (typeof item.data.title === 'string' && item.data.title.trim()) {
      title = item.data.title.trim();
    } else if (typeof item.title === 'string' && item.title.trim()) {
      title = item.title.trim();
    } else if (typeof item.label === 'string' && item.label.trim()) {
      title = item.label.trim();
    } else if (typeof discSong.title === 'string' && discSong.title.trim()) {
      title = discSong.title.trim();
    } else {
      title = songTitleFor(item.data.song);
    }

    return {
      kind: 'chart',
      title,
      songNumber: item.data.song
    };
  }

  function resolveSongItem(item, discSongsByNumber) {
    if (!isPlainObject(item) || item.kind !== 'song') return null;
    if (item.bytes === undefined || item.bytes === null) {
      return resolveChartOnlyItem(item, discSongsByNumber);
    }
    return resolveAudioSongItem(item);
  }

  function listChoices(params) {
    if (!isPlainObject(params)) return [];

    const disc = params.disc;
    const queue = params.queue;
    const test = params.test;
    const discSongsByNumber = buildDiscSongMap(disc);
    const choices = [];

    // 1. Handed-over test song.
    if (isPlainObject(test) && typeof test.stamp === 'string' && test.stamp.trim()) {
      const resolved = resolveSongItem(test, discSongsByNumber);
      if (resolved) {
        const source = resolved.kind === 'chart'
          ? { kind: 'chart', item: test, songNumber: resolved.songNumber }
          : { kind: 'queue', item: test };
        choices.push({
          key: `test:${test.stamp}`,
          group: GROUP_TEST,
          title: resolved.title,
          source
        });
      }
    }

    // 2. Queued songs (newest first), both audio and chart-only.
    if (Array.isArray(queue)) {
      const validQueue = [];
      for (let idx = 0; idx < queue.length; idx++) {
        const item = queue[idx];
        const resolved = resolveSongItem(item, discSongsByNumber);
        if (!resolved) continue;

        const createdMs = typeof item.created === 'string' ? Date.parse(item.created) : NaN;
        const rawId = item.id !== undefined && item.id !== null
          ? item.id
          : (resolved.kind === 'chart' ? `chart-${resolved.songNumber}-${idx}` : resolved.id);

        validQueue.push({
          key: `queue:${rawId}`,
          group: GROUP_QUEUE,
          title: resolved.title,
          source: resolved.kind === 'chart'
            ? { kind: 'chart', item, songNumber: resolved.songNumber }
            : { kind: 'queue', item },
          createdMs: Number.isFinite(createdMs) ? createdMs : null,
          numericId: typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : null,
          idx
        });
      }

      validQueue.sort((a, b) => {
        if (a.createdMs !== null && b.createdMs !== null && a.createdMs !== b.createdMs) {
          return b.createdMs - a.createdMs;
        }
        if (a.numericId !== null && b.numericId !== null && a.numericId !== b.numericId) {
          return b.numericId - a.numericId;
        }
        return b.idx - a.idx;
      });

      for (let i = 0; i < validQueue.length; i++) {
        const entry = validQueue[i];
        choices.push({
          key: entry.key,
          group: entry.group,
          title: entry.title,
          source: entry.source
        });
      }
    }

    // 3. Songs on the open disc.
    if (isPlainObject(disc) && Array.isArray(disc.songs)) {
      for (let i = 0; i < disc.songs.length; i++) {
        const song = disc.songs[i];
        if (!isPlainObject(song) || !Number.isInteger(song.song)) continue;
        if (!isValidChartObject(song.chart)) continue;

        const title = typeof song.title === 'string' && song.title.trim()
          ? song.title.trim()
          : songTitleFor(song.song);

        choices.push({
          key: `disc:${song.song}`,
          group: GROUP_DISC,
          title,
          source: { kind: 'disc', songNumber: song.song, song }
        });
      }
    }

    return choices;
  }

  function findDiscSong(disc, songNumber) {
    if (!isPlainObject(disc) || !Array.isArray(disc.songs)) return null;
    for (let i = 0; i < disc.songs.length; i++) {
      const s = disc.songs[i];
      if (isPlainObject(s) && s.song === songNumber) {
        return s;
      }
    }
    return null;
  }

  async function makeSong(choice, disc, options) {
    const signal = isPlainObject(options) ? options.signal : null;
    checkAborted(signal);

    if (!isPlainObject(choice) || !isPlainObject(choice.source)) {
      throw new Error('Choose a valid song to play.');
    }

    const SongPracticeLoad = getDep('SongPracticeLoad', null, 'Song loader is not loaded.');
    const source = choice.source;

    if (source.kind === 'queue') {
      return SongPracticeLoad.fromQueueItem(source.item, options);
    }

    if (source.kind === 'disc') {
      if (!isPlainObject(disc)) {
        throw new Error('Open a game disc first to play this song.');
      }
      const discSong = findDiscSong(disc, source.songNumber) || source.song;
      if (!isPlainObject(discSong)) {
        throw new Error('This song was not found on the open disc.');
      }
      return SongPracticeLoad.fromDiscSong({
        kind: disc.kind,
        image: disc.image,
        exe: disc.exe,
        song: discSong,
        options
      });
    }

    if (source.kind === 'chart') {
      if (!isPlainObject(disc)) {
        throw new Error('Open a game disc first to play this chart.');
      }
      const item = source.item;
      if (!isPlainObject(item) || !isPlainObject(item.data) || !isValidChartObject(item.data.chart)) {
        throw new Error('This chart is missing or invalid.');
      }
      const songNumber = Number.isInteger(source.songNumber) ? source.songNumber : item.data.song;
      const discSong = findDiscSong(disc, songNumber);
      if (!discSong) {
        throw new Error('This chart needs its matching song on the open disc.');
      }
      const copiedSong = Object.assign({}, discSong, {
        chart: copyChart(item.data.chart)
      });
      return SongPracticeLoad.fromDiscSong({
        kind: disc.kind,
        image: disc.image,
        exe: disc.exe,
        song: copiedSong,
        options
      });
    }

    throw new Error('Choose a valid song to play.');
  }

  function getIndexedDb() {
    if (root && root.indexedDB) return root.indexedDB;
    if (typeof indexedDB !== 'undefined') return indexedDB;
    return null;
  }

  function makeStamp() {
    handoffSeq++;
    return Date.now().toString(36) + '-' + handoffSeq + '-' + Math.random().toString(36).slice(2, 10);
  }

  function openHandoffDb() {
    return new Promise((resolve, reject) => {
      const idb = getIndexedDb();
      if (!idb || typeof idb.open !== 'function') {
        reject(new Error(NO_STORAGE_ERROR));
        return;
      }
      const req = idb.open(HANDOFF_DB, HANDOFF_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames || !db.objectStoreNames.contains(HANDOFF_STORE)) {
          db.createObjectStore(HANDOFF_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error(NO_STORAGE_ERROR));
      req.onblocked = () => reject(new Error('Browser storage is blocked.'));
    });
  }

  async function handoffTx(mode, fn) {
    const db = await openHandoffDb();
    try {
      return await new Promise((resolve, reject) => {
        let done = false;
        let result;
        const fail = (err) => {
          if (!done) {
            done = true;
            reject(err || new Error('Browser storage failed.'));
          }
        };
        const t = db.transaction(HANDOFF_STORE, mode);
        const s = t.objectStore(HANDOFF_STORE);
        const out = fn(s, (v) => { result = v; });
        t.oncomplete = () => {
          if (!done) {
            done = true;
            resolve(out && 'result' in out ? out.result : result);
          }
        };
        t.onerror = () => fail(t.error || (out && out.error));
        t.onabort = () => fail(t.error || (out && out.error) || new Error('Browser storage aborted the write.'));
      });
    } finally {
      if (typeof db.close === 'function') db.close();
    }
  }

  const handoff = {
    async put(input) {
      const idb = getIndexedDb();
      if (!idb || typeof idb.open !== 'function') {
        throw new Error(NO_STORAGE_ERROR);
      }
      if (!isPlainObject(input)) {
        throw new Error('Song details are required.');
      }
      if (!isValidChartObject(input.chart)) {
        throw new Error('Song chart is missing or invalid.');
      }

      const hasBytes = input.bytes !== undefined && input.bytes !== null;
      if (hasBytes && !(input.bytes instanceof Uint8Array)) {
        throw new Error('Audio data is invalid.');
      }

      const song = Number.isInteger(input.song) ? input.song : null;
      if (!hasBytes && song === null) {
        throw new Error('Choose a song number for this chart.');
      }

      let title = '';
      if (typeof input.title === 'string' && input.title.trim()) {
        title = input.title.trim();
      } else if (song !== null) {
        title = songTitleFor(song);
      } else {
        throw new Error('Enter a song title.');
      }

      const seconds = typeof input.seconds === 'number' && Number.isFinite(input.seconds) && input.seconds > 0
        ? input.seconds
        : null;

      const stamp = makeStamp();
      const record = {
        kind: 'song',
        stamp,
        title,
        data: {
          song,
          title,
          chart: copyChart(input.chart),
          seconds
        },
        pending: true
      };
      if (hasBytes) {
        record.bytes = input.bytes.slice();
      }

      await handoffTx('readwrite', (store) => store.put(record, HANDOFF_KEY));
      return stamp;
    },

    async take() {
      const idb = getIndexedDb();
      if (!idb || typeof idb.open !== 'function') {
        return null;
      }
      return handoffTx('readwrite', (store, setResult) => {
        setResult(null);
        const req = store.get(HANDOFF_KEY);
        req.onsuccess = () => {
          const rec = req.result;
          if (rec && rec.pending === true) {
            const taken = Object.assign({}, rec);
            const updated = Object.assign({}, rec, { pending: false });
            setResult(taken);
            store.put(updated, HANDOFF_KEY);
          }
        };
      });
    },

    async peek() {
      const idb = getIndexedDb();
      if (!idb || typeof idb.open !== 'function') {
        return null;
      }
      const rec = await handoffTx('readonly', (store) => store.get(HANDOFF_KEY));
      return rec || null;
    },

    async clear() {
      const idb = getIndexedDb();
      if (!idb || typeof idb.open !== 'function') {
        return;
      }
      await handoffTx('readwrite', (store) => store.delete(HANDOFF_KEY));
    }
  };

  return {
    openDisc,
    listChoices,
    makeSong,
    handoff
  };
});
