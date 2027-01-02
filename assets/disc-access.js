/* New CE web tooling: the one answer to "can this disc be edited?".
   A page asks DiscAccess.of() when it opens a game and hands the answer to DiscAccess.use(). Only the discs the tools can
   change are listed here: the original North American Bust a Groove 2 and the Community Edition. Every other game, and
   anything not recognised, can be viewed and extracted but not changed.
   build-queue.js, disc-save.js and the ROM Builder ask again before they store or build a change. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./game-version.js'));
  else root.DiscAccess = factory(() => root.GameVersion);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (gameVersion) {
  'use strict';

  const EDITABLE_REGIONS = Object.freeze(['us', 'ce']);
  const EDITABLE_BOOT_FILE = 'SLUS_011.59';
  const JP_BOOT_FILE = 'SLPM_862.19';
  const JP_ROWS = 467;
  const BAG1_BOOT_FILES = Object.freeze(['SCUS_942.63', 'SLPS_012.32']);
  const DANCE_SUMMIT_BOOT_FILE = 'SLPM_620.29';
  const REASON_JP = 'This is the Japanese version. You can view and download its files here, but not change them.';
  const REASON_BAG1 = 'This is the first Bust a Groove. You can view and download its files here, but not change them.';
  const REASON_DS2001 = 'This is Dance Summit 2001. You can download its dancers and stages here, but not change them.';
  const REASON_OTHER = 'This disc is not one these tools can change. You can only view and download its files here.';

  const EDITABLE = Object.freeze({ editable: true, reason: '' });
  const readOnly = reason => Object.freeze({ editable: false, reason });

  function bootName(name) {
    const base = String(name || '').trim().replace(/^.*[\\/]/, '').replace(/;\d+$/, '').toUpperCase();
    return /^S[A-Z]{3}_\d{3}\.\d{2}$/.test(base) ? base : '';
  }

  const reasonFor = boots => (boots.includes(JP_BOOT_FILE) ? REASON_JP
    : boots.some(b => BAG1_BOOT_FILES.includes(b)) ? REASON_BAG1
    : boots.includes(DANCE_SUMMIT_BOOT_FILE) ? REASON_DS2001 : REASON_OTHER);

  /* archive: BUST2.BIN as stored on the disc or unpacked. exe: { name, bytes } of the game program, or null when only
     the archive is known. A game program of another game or region decides before anything else. */
  function of({ archive = null, exe = null } = {}) {
    const boot = bootName(exe && exe.name);
    if (boot && boot !== EDITABLE_BOOT_FILE) return readOnly(reasonFor([boot]));
    const GV = gameVersion();
    if (!GV) return readOnly(REASON_OTHER);
    let info;
    try { info = GV.archiveInfo(archive); } catch (e) { return readOnly(REASON_OTHER); }
    // Without a game program the number of rows names the Japanese archive.
    if (!boot && info.rows === JP_ROWS) return readOnly(REASON_JP);
    const version = GV.identify({
      rows: info.rows, compressed: info.compressed, exeName: boot || null,
      ceCredit: !!(exe && exe.bytes) && GV.hasCeCredit(exe.bytes), builds: []
    });
    return EDITABLE_REGIONS.includes(version.region) ? EDITABLE : readOnly(REASON_OTHER);
  }

  /* The same question for a disc image, by its list of files. Used where only the image is at hand. */
  function ofFiles(files) {
    const boots = (Array.isArray(files) ? files : []).map(f => bootName(f && f.path)).filter(Boolean);
    if (boots.length && boots.every(b => b === EDITABLE_BOOT_FILE)) return EDITABLE;
    return readOnly(reasonFor(boots));
  }

  let current = null;
  /* The page's open game. null means no game is open, so there is nothing to protect. */
  function use(access) { current = access || null; return current; }
  const isReadOnly = () => !!current && !current.editable;
  function assertEditable(access = current) {
    if (access && !access.editable) throw new Error(access.reason);
  }
  /* Shows the reason in the page's own box, or hides the box. */
  function show(box, access = current) {
    if (!box) return;
    const locked = !!access && !access.editable;
    box.textContent = locked ? access.reason : '';
    box.hidden = !locked;
  }

  return { of, ofFiles, use, isReadOnly, assertEditable, show, get current() { return current; }, REASON_JP, REASON_BAG1, REASON_DS2001, REASON_OTHER };
});
