(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GameVersion = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RETAIL_JP_SHA = '7a417bb33625cf0976bfe823ffe4a06d7687f5af624a2ad642be18f23fbf3d9c';
  const RETAIL_US_SHA = 'e2d32cf59ea7b911d18ec945000f58378b01852ba89b90745dab34aeb1be0cf5';

  const BOOT_FILE_RE = /^S[A-Z]{3}_\d{3}\.\d{2}$/;
  const CE_CREDIT_OFFSET = 0x100;
  const CE_CREDIT_TEXT = 'BAG2CE';

  const SHA256_K = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  class Sha256 {
    constructor() {
      this._state = new Int32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
      ]);
      this._w = new Int32Array(64);
      this._buf = new Uint8Array(64);
      this._bufLen = 0;
      this._bytesLo = 0;
      this._bytesHi = 0;
    }

    _compress(state, block, offset) {
      const w = this._w;
      for (let i = 0; i < 16; i++) {
        const p = offset + (i << 2);
        w[i] = (block[p] << 24) | (block[p + 1] << 16) | (block[p + 2] << 8) | block[p + 3];
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }

      let a = state[0];
      let b = state[1];
      let c = state[2];
      let d = state[3];
      let e = state[4];
      let f = state[5];
      let g = state[6];
      let h = state[7];

      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) | 0;
      }

      state[0] = (state[0] + a) | 0;
      state[1] = (state[1] + b) | 0;
      state[2] = (state[2] + c) | 0;
      state[3] = (state[3] + d) | 0;
      state[4] = (state[4] + e) | 0;
      state[5] = (state[5] + f) | 0;
      state[6] = (state[6] + g) | 0;
      state[7] = (state[7] + h) | 0;
    }

    update(chunk) {
      const bytes = chunk instanceof Uint8Array
        ? chunk
        : (chunk instanceof ArrayBuffer
          ? new Uint8Array(chunk)
          : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      const len = bytes.length;
      if (len === 0) {
        return this;
      }

      // 64-bit byte count so bit length stays exact past 512 MiB.
      const lo = this._bytesLo + len;
      if (lo >= 0x100000000) {
        this._bytesHi += Math.floor(lo / 0x100000000);
        this._bytesLo = lo >>> 0;
      } else {
        this._bytesLo = lo;
      }

      let pos = 0;
      if (this._bufLen > 0) {
        const take = Math.min(64 - this._bufLen, len);
        this._buf.set(bytes.subarray(0, take), this._bufLen);
        this._bufLen += take;
        pos += take;
        if (this._bufLen === 64) {
          this._compress(this._state, this._buf, 0);
          this._bufLen = 0;
        }
      }

      // Process full blocks straight from the input without copying.
      while (pos + 64 <= len) {
        this._compress(this._state, bytes, pos);
        pos += 64;
      }

      if (pos < len) {
        this._buf.set(bytes.subarray(pos, len), 0);
        this._bufLen = len - pos;
      }

      return this;
    }

    hex() {
      const state = new Int32Array(this._state);
      const pad = new Uint8Array(128);
      const rem = this._bufLen;
      if (rem > 0) {
        pad.set(this._buf.subarray(0, rem), 0);
      }
      pad[rem] = 0x80;
      const totalPad = rem < 56 ? 64 : 128;

      const bitHi = ((this._bytesHi << 3) | (this._bytesLo >>> 29)) >>> 0;
      const bitLo = (this._bytesLo << 3) >>> 0;
      const lenOff = totalPad - 8;
      pad[lenOff] = (bitHi >>> 24) & 0xFF;
      pad[lenOff + 1] = (bitHi >>> 16) & 0xFF;
      pad[lenOff + 2] = (bitHi >>> 8) & 0xFF;
      pad[lenOff + 3] = bitHi & 0xFF;
      pad[lenOff + 4] = (bitLo >>> 24) & 0xFF;
      pad[lenOff + 5] = (bitLo >>> 16) & 0xFF;
      pad[lenOff + 6] = (bitLo >>> 8) & 0xFF;
      pad[lenOff + 7] = bitLo & 0xFF;

      this._compress(state, pad, 0);
      if (totalPad === 128) {
        this._compress(state, pad, 64);
      }

      let out = '';
      for (let i = 0; i < 8; i++) {
        out += (state[i] >>> 0).toString(16).padStart(8, '0');
      }
      return out;
    }
  }

  async function hashBlob(blob, options) {
    const opts = options || {};
    const onProgress = opts.onProgress;
    const chunkBytes = opts.chunkBytes === undefined ? 4 * 1024 * 1024 : opts.chunkBytes;
    const total = blob.size;
    const sha = new Sha256();

    if (total === 0) {
      if (typeof onProgress === 'function') {
        onProgress(0, 0);
      }
      return sha.hex();
    }

    let offset = 0;
    while (offset < total) {
      const end = Math.min(offset + chunkBytes, total);
      const buf = await blob.slice(offset, end).arrayBuffer();
      sha.update(new Uint8Array(buf));
      offset = end;
      if (typeof onProgress === 'function') {
        onProgress(offset, total);
      }
    }

    return sha.hex();
  }

  function isBootFile(path) {
    return typeof path === 'string' && BOOT_FILE_RE.test(path);
  }

  function hasCeCredit(exe) {
    if (!(exe instanceof Uint8Array) || exe.length < CE_CREDIT_OFFSET + CE_CREDIT_TEXT.length) {
      return false;
    }
    for (let i = 0; i < CE_CREDIT_TEXT.length; i++) {
      if (exe[CE_CREDIT_OFFSET + i] !== CE_CREDIT_TEXT.charCodeAt(i)) {
        return false;
      }
    }
    return true;
  }

  function readU32LE(buf, offset) {
    return (
      buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)
    ) >>> 0;
  }

  function archiveInfo(bytes) {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length < 8 ||
      bytes[0] !== 0x44 ||
      bytes[1] !== 0x46 ||
      bytes[2] !== 0x32 ||
      bytes[3] !== 0x5F
    ) {
      throw new Error('This file is not a BUST2.BIN archive.');
    }

    const rows = readU32LE(bytes, 4);
    if (rows === 0 || 8 + rows * 8 > bytes.length) {
      throw new Error('This file is not a BUST2.BIN archive.');
    }

    let compressed = false;
    for (let i = 0; i < rows; i++) {
      if ((bytes[8 + i * 8 + 7] & 0x80) !== 0) {
        compressed = true;
        break;
      }
    }

    return { rows, compressed };
  }

  function resolveBuilds(explicit) {
    if (Array.isArray(explicit)) {
      return explicit;
    }
    if (typeof globalThis !== 'undefined' && globalThis.CE_VERSIONS && Array.isArray(globalThis.CE_VERSIONS.builds)) {
      return globalThis.CE_VERSIONS.builds;
    }
    if (typeof require === 'function') {
      try {
        const loaded = require('./ce-versions.js');
        if (loaded && Array.isArray(loaded.builds)) {
          return loaded.builds;
        }
      } catch (err) {
        // ce-versions.js is optional when not generated yet.
      }
    }
    return [];
  }

  function identify(options) {
    const {
      rows,
      compressed = false,
      bust2Sha = null,
      exeName = null,
      ceCredit = false,
      layout = null,
      discSha = null,
      builds,
    } = options || {};

    const bust2 = bust2Sha ? String(bust2Sha).toLowerCase() : null;
    const disc = discSha ? String(discSha).toLowerCase() : null;

    if (!ceCredit && bust2 === RETAIL_JP_SHA) {
      return {
        region: 'jp',
        label: 'Japanese version (JP)',
        state: 'original',
        build: null,
        detail: '',
      };
    }

    if (!ceCredit && bust2 === RETAIL_US_SHA) {
      return {
        region: 'us',
        label: 'North American version (US)',
        state: 'original',
        build: null,
        detail: '',
      };
    }

    if (ceCredit || layout === 'ce' || compressed || rows > 501) {
      const list = resolveBuilds(builds);

      if (disc) {
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (b && typeof b.disc === 'string' && disc.startsWith(b.disc.toLowerCase())) {
            return {
              region: 'ce',
              label: `Community Edition (CE), build ${b.date} (${b.disc})`,
              state: 'known',
              build: b,
              detail: '',
            };
          }
        }
      }

      if (bust2) {
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (
            b &&
            Array.isArray(b.bust2) &&
            b.bust2.some((h) => typeof h === 'string' && h.toLowerCase() === bust2)
          ) {
            const label = `Community Edition (CE), build ${b.date} (${b.disc})`;
            if (disc === null) {
              return {
                region: 'ce',
                label,
                state: 'known',
                build: b,
                detail: '',
              };
            }
            return {
              region: 'ce',
              label,
              state: 'modified',
              build: b,
              detail: 'BUST2.BIN is from this build, but other parts of the disc were changed.',
            };
          }
        }
      }

      return {
        region: 'ce',
        label: 'Community Edition (CE)',
        state: 'unlisted',
        build: null,
        detail: disc !== null
          ? 'This build is not in the list: it is newer than this page, a test build, or a changed disc.'
          : 'BUST2.BIN alone does not name this build. Open the whole disc image to find out.',
      };
    }

    if (exeName === 'SLPM_862.19' || rows === 467) {
      return {
        region: 'jp',
        label: 'Japanese version (JP)',
        state: 'modified',
        build: null,
        detail: 'Its data differs from the original game.',
      };
    }

    if (exeName === 'SLUS_011.59' || rows === 501) {
      let detail = 'Its data differs from the original game.';
      if (!exeName && !layout) {
        detail += ' A very early Community Edition build can look the same.';
      }
      return {
        region: 'us',
        label: 'North American version (US)',
        state: 'modified',
        build: null,
        detail,
      };
    }

    return {
      region: 'unknown',
      label: 'Unknown version',
      state: 'unknown',
      build: null,
      detail: '',
    };
  }

  return {
    Sha256,
    hashBlob,
    isBootFile,
    hasCeCredit,
    archiveInfo,
    identify,
  };
});
