/* Export guard: allow viewing Community Edition content while blocking file exports of non-original data. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.ExportGuard = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const PRIVATE_HOST = 'bag-web-tools.pages.dev';
  const RETAIL_MAX_ROWS = 501;
  const MAX_DEPTH = 8;
  const CE_CREDIT_OFFSET = 0x100;
  const CE_CREDIT_TEXT = 'BAG2CE';
  const MESSAGE = 'This was made for the Community Edition. You can view it here, but not save it as a file.';

  function resolveDep(deps, name, globalName, modPath) {
    if (deps && Object.prototype.hasOwnProperty.call(deps, name)) {
      return deps[name];
    }
    if (root && root[globalName]) {
      return root[globalName];
    }
    if (typeof require === 'function' && modPath) {
      try {
        return require(modPath);
      } catch (_err) {
        return null;
      }
    }
    return null;
  }

  function resolveOriginal(options) {
    if (options && Object.prototype.hasOwnProperty.call(options, 'original') && options.original !== undefined) {
      return options.original;
    }
    if (root && root.ORIGINAL_CONTENT) {
      return root.ORIGINAL_CONTENT;
    }
    if (typeof require === 'function') {
      try {
        return require('./original-content.js');
      } catch (_err) {
        return null;
      }
    }
    return null;
  }

  function resolveHostname(options) {
    if (options && Object.prototype.hasOwnProperty.call(options, 'hostname') && options.hostname !== undefined) {
      return options.hostname;
    }
    if (root && root.location && typeof root.location.hostname === 'string') {
      return root.location.hostname;
    }
    return '';
  }

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return null;
  }

  function u16(b, o) {
    return b[o] | (b[o + 1] << 8);
  }

  function u32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function isDfs(b) {
    return (
      b !== null &&
      b.byteLength >= 4 &&
      b[0] === 0x44 &&
      b[1] === 0x46 &&
      b[2] === 0x53 &&
      b[3] === 0x5f
    );
  }

  function isTimStart(b) {
    return (
      b !== null &&
      b.byteLength >= 4 &&
      b[0] === 0x10 &&
      b[1] === 0x00 &&
      b[2] === 0x00 &&
      b[3] === 0x00
    );
  }

  // Name panel is a 256x80 4bpp TIM (flags bits 0..2 === 0; 4 pixels per 16-bit word -> widthWords === 64).
  function isNamePanelTim(b) {
    if (!isTimStart(b) || b.byteLength < 8) return false;
    const flags = u32(b, 4);
    if ((flags & 7) !== 0) return false;
    let imgOff = 8;
    if ((flags & 8) !== 0) {
      if (b.byteLength < 12) return false;
      imgOff = 8 + u32(b, 8);
    }
    if (imgOff + 12 > b.byteLength) return false;
    const widthWords = u16(b, imgOff + 8);
    const height = u16(b, imgOff + 10);
    return widthWords * 4 === 256 && height === 80;
  }

  function checkCeExe(exe, GameVersion) {
    if (!exe) return false;
    if (GameVersion && typeof GameVersion.hasCeCredit === 'function') {
      return Boolean(GameVersion.hasCeCredit(exe));
    }
    const b = toBytes(exe);
    if (!b || b.byteLength < CE_CREDIT_OFFSET + CE_CREDIT_TEXT.length) {
      return false;
    }
    for (let i = 0; i < CE_CREDIT_TEXT.length; i++) {
      if (b[CE_CREDIT_OFFSET + i] !== CE_CREDIT_TEXT.charCodeAt(i)) {
        return false;
      }
    }
    return true;
  }

  function archiveRowCount(bust2, BustPackage, GameVersion) {
    const b = toBytes(bust2);
    if (!b || b.byteLength < 8) return 0;
    if (BustPackage && typeof BustPackage.directory === 'function') {
      try {
        const entries = BustPackage.directory(b);
        if (entries) return entries.length;
      } catch (_err) {
        // Compressed CE archives fail BustPackage.directory; fall back to archiveInfo.
      }
    }
    if (GameVersion && typeof GameVersion.archiveInfo === 'function') {
      try {
        const info = GameVersion.archiveInfo(b);
        if (info && Number.isInteger(info.rows)) return info.rows;
      } catch (_err) {
        return 0;
      }
    }
    return 0;
  }

  function parseKnownHashes(original) {
    const set = new Set();
    if (!original || typeof original.hashes !== 'string') {
      return { set, digits: 12 };
    }
    const digits = original.digits;
    const raw = original.hashes;
    if (!Number.isInteger(digits) || digits <= 0 || raw.length === 0 || raw.length % digits !== 0) {
      return { set, digits: 12 };
    }
    for (let i = 0; i < raw.length; i += digits) {
      set.add(raw.slice(i, i + digits).toLowerCase());
    }
    return { set, digits };
  }

  function create(options) {
    const opts = options || {};
    const deps = opts.deps || null;
    const BustPackage = resolveDep(deps, 'BustPackage', 'BustPackage', './bust-package.js');
    const GameVersion = resolveDep(deps, 'GameVersion', 'GameVersion', './game-version.js');
    const exe = opts.exe !== undefined ? opts.exe : null;
    const hostname = resolveHostname(opts);
    const original = resolveOriginal(opts);

    const isCe = checkCeExe(exe, GameVersion) || archiveRowCount(opts.bust2, BustPackage, GameVersion) > RETAIL_MAX_ROWS;
    const locked = isCe && hostname !== PRIVATE_HOST;

    const { set: knownHashes, digits } = locked ? parseKnownHashes(original) : { set: new Set(), digits: 12 };
    const hashCache = new WeakMap();
    const fileOkCache = new WeakMap();

    function hashPrefix(bytes) {
      let h = hashCache.get(bytes);
      if (h === undefined) {
        h = new GameVersion.Sha256().update(bytes).hex().slice(0, digits);
        hashCache.set(bytes, h);
      }
      return h;
    }

    function checkFile(bytes, depth) {
      if (bytes.byteLength === 0) return true;
      if (knownHashes.size > 0 && knownHashes.has(hashPrefix(bytes))) {
        return true;
      }
      if (depth < MAX_DEPTH && isDfs(bytes) && BustPackage && typeof BustPackage.directory === 'function') {
        let entries;
        try {
          entries = BustPackage.directory(bytes);
        } catch (_err) {
          return false;
        }
        if (!entries) return false;
        let nonEmpty = 0;
        for (let i = 0; i < entries.length; i++) {
          const child = entries[i].data;
          if (!child || child.byteLength === 0) continue;
          nonEmpty++;
          if (!checkFile(child, depth + 1)) return false;
        }
        return nonEmpty > 0;
      }
      return false;
    }

    function fileOk(input) {
      if (!locked) return true;
      const bytes = toBytes(input);
      if (!bytes) return false;
      if (bytes.byteLength === 0) return true;
      let cached = fileOkCache.get(bytes);
      if (cached === undefined) {
        cached = checkFile(bytes, 0);
        fileOkCache.set(bytes, cached);
      }
      return cached;
    }

    function costumeOk(modelRowBytes, textureRowBytes, optsArg) {
      if (!locked) return true;
      const animations = Boolean(optsArg && optsArg.animations);
      const modelRow = toBytes(modelRowBytes);
      const texRow = toBytes(textureRowBytes);
      if (!isDfs(modelRow) || !isDfs(texRow) || !BustPackage || typeof BustPackage.directory !== 'function') {
        return false;
      }

      let modelEntries;
      let texEntries;
      try {
        modelEntries = BustPackage.directory(modelRow);
        texEntries = BustPackage.directory(texRow);
      } catch (_err) {
        return false;
      }
      if (!modelEntries || !texEntries) return false;

      if (modelEntries.length < 1 || !modelEntries[0].data || modelEntries[0].data.byteLength === 0) {
        return false;
      }
      if (!fileOk(modelEntries[0].data)) {
        return false;
      }
      if (animations) {
        if (modelEntries.length < 2 || !modelEntries[1].data || modelEntries[1].data.byteLength === 0) {
          return false;
        }
        if (!fileOk(modelEntries[1].data)) {
          return false;
        }
      }

      let timIndex = 0;
      let checkedTims = 0;
      for (let i = 0; i < texEntries.length; i++) {
        const child = texEntries[i].data;
        if (!isTimStart(child)) continue;
        const idx = timIndex++;
        if (idx === 0 && isNamePanelTim(child)) continue;
        checkedTims++;
        if (!fileOk(child)) return false;
      }
      return checkedTims > 0;
    }

    return {
      locked,
      message: MESSAGE,
      fileOk,
      costumeOk,
    };
  }

  return {
    create,
    message: MESSAGE,
  };
});
