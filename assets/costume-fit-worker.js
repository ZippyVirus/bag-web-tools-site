/* Web Worker / browser global / CommonJS wrapper for automatic costume fitting. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeFit = api;
})(globalThis, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-fit-worker.js)`);
  }

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label || 'bytes'}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function contentHashKey(u8) {
    let h = 0x811c9dc5;
    for (let i = 0; i < u8.length; i++) {
      h ^= u8[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${u8.length}:${h}`;
  }

  function makeByteCache() {
    const buckets = new Map();
    return {
      get(bytes) {
        const u8 = toU8(bytes);
        const list = buckets.get(contentHashKey(u8));
        if (!list) return undefined;
        for (let i = 0; i < list.length; i++) {
          if (bytesEqual(list[i].bytes, u8)) return list[i].value;
        }
        return undefined;
      },
      set(bytes, value) {
        const u8 = toU8(bytes);
        const key = contentHashKey(u8);
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push({bytes: u8.slice(), value});
      },
    };
  }

  function makeAbortError() {
    const err = new Error('Fit cancelled');
    err.name = 'AbortError';
    return err;
  }

  async function runFit(request, onProgress) {
    if (!request || typeof request !== 'object') {
      throw new Error('runFit: request object is required');
    }
    const {bin, slot, glb, options} = request;
    if (!slot || !Array.isArray(slot.modelRows) || !slot.modelRows.length) {
      throw new Error('runFit: slot with modelRows is required');
    }
    const opts = options || {};
    const MSrc = dep('ModelSource', './model-source.js');
    const CIP = dep('CostumeImportPage', './costume-import-page.js');
    const CG = dep('CostumeGeometry', './costume-geometry.js');
    const CT = dep('CostumeTables', './costume-tables.js');
    const CA = dep('CostumeAutofit', './costume-autofit.js');
    const CI = dep('CostumeImport', './costume-import.js');
    const CE = dep('CostumeExport', './costume-export.js');

    const model = MSrc.readModel(glb);
    const srcImages = Array.isArray(model.images) ? model.images : [];
    const decodeCache = makeByteCache();
    const images = new Array(srcImages.length);
    const decodeNotes = [];

    for (let i = 0; i < srcImages.length; i++) {
      const img = srcImages[i];
      if (!img || !img.bytes) {
        images[i] = null;
        continue;
      }
      const u8 = toU8(img.bytes, `model.images[${i}]`);
      const cached = decodeCache.get(u8);
      if (cached !== undefined) {
        images[i] = cached.decoded;
        continue;
      }
      try {
        const decoded = await CIP.browserDecode(u8, img.mimeType);
        decodeCache.set(u8, {decoded});
        images[i] = decoded;
      } catch (_) {
        decodeCache.set(u8, {decoded: null});
        images[i] = null;
        decodeNotes.push(`Picture ${i + 1} could not be read and was skipped.`);
      }
    }

    const primTable = CT.primTable;
    const handTable = CT.handTable || {};
    const modelRow = slot.modelRows[0];
    const cosOpts = {primTable, handTable};
    if (Array.isArray(slot.textureRows) && slot.textureRows.length) {
      cosOpts.texRow = slot.textureRows[0];
    }
    const cos = new CG.Costume(bin, modelRow, cosOpts);
    const hands = Object.prototype.hasOwnProperty.call(handTable, String(modelRow))
      ? handTable[String(modelRow)]
      : undefined;

    const pngCache = makeByteCache();
    const origEncodePngRgba = CE.encodePngRgba;
    CE.encodePngRgba = function (rgba, width, height) {
      const png = origEncodePngRgba.call(this, rgba, width, height);
      pngCache.set(png, {data: toU8(rgba).slice(), width, height});
      return png;
    };

    const decodeImage = bytes => {
      const hit = pngCache.get(bytes);
      if (!hit) {
        throw new Error('decodeImage: fitted PNG was not found in the encoded image cache');
      }
      return hit;
    };

    const check = fittedGlb => {
      try {
        CI.importCostume(bin, modelRow, fittedGlb, {
          decodeImage,
          primTable,
          handTable,
          rows: {
            model: slot.modelRows,
            tex: slot.textureRows,
            cid: slot.cid,
          },
        });
        return {ok: true, over: 0};
      } catch (err) {
        const errors = err && Array.isArray(err.errors) && err.errors.length
          ? err.errors.map(String)
          : [err && err.message ? String(err.message) : String(err)];
        const m = /budget by (\d+) bytes/.exec(errors.join('\n'));
        const over = m ? Number(m[1]) : 0;
        return {ok: false, over, errors};
      }
    };

    let fitted;
    try {
      fitted = CA.fitCostume(cos, model, {
        hands,
        images,
        size: opts.size,
        brightness: opts.brightness,
        plainBrightness: opts.plainBrightness,
        seeThrough: opts.seeThrough,
        turn: opts.turn,
        useSkeleton: opts.useSkeleton,
        joints: opts.joints,
        onRound: typeof onProgress === 'function' ? round => onProgress(round) : undefined,
        check,
      });
    } finally {
      CE.encodePngRgba = origEncodePngRgba;
    }

    const report = fitted.report ? Object.assign({}, fitted.report) : {notes: []};
    report.notes = decodeNotes.concat(Array.isArray(report.notes) ? report.notes : []);
    return {glb: fitted.glb, report};
  }

  let nextJobId = 1;

  function start(request, onProgress) {
    const id = nextJobId++;
    let settled = false;
    let cancelled = false;
    let worker = null;
    let rejectPromise = null;

    const runInline = (resolve, reject) => {
      runFit(request, round => {
        if (!cancelled && !settled && typeof onProgress === 'function') onProgress(round);
      }).then(
        res => {
          if (cancelled || settled) return;
          settled = true;
          resolve(res);
        },
        err => {
          if (cancelled || settled) return;
          settled = true;
          reject(err);
        }
      );
    };

    const promise = new Promise((resolve, reject) => {
      rejectPromise = reject;
      if (typeof root.Worker === 'function') {
        try {
          worker = new root.Worker('assets/costume-fit-worker.js');
        } catch (_) {
          worker = null;
        }
      }
      if (!worker) {
        runInline(resolve, reject);
        return;
      }

      let gotMessage = false;
      worker.onmessage = ev => {
        if (cancelled || settled) return;
        const msg = ev && ev.data;
        if (!msg || msg.id !== id) return;
        gotMessage = true;
        if (msg.type === 'progress') {
          if (typeof onProgress === 'function') onProgress(msg.round);
        } else if (msg.type === 'done') {
          settled = true;
          const w = worker;
          worker = null;
          if (w && typeof w.terminate === 'function') w.terminate();
          resolve({glb: msg.glb, report: msg.report});
        } else if (msg.type === 'error') {
          settled = true;
          const w = worker;
          worker = null;
          if (w && typeof w.terminate === 'function') w.terminate();
          const err = new Error(msg.message || 'Automatic costume fit failed.');
          if (Array.isArray(msg.errors)) err.errors = msg.errors;
          reject(err);
        }
      };

      worker.onerror = ev => {
        if (cancelled || settled) return;
        const w = worker;
        worker = null;
        if (w && typeof w.terminate === 'function') w.terminate();
        if (!gotMessage) {
          runInline(resolve, reject);
        } else {
          settled = true;
          reject(new Error((ev && ev.message) || 'Costume fit worker failed.'));
        }
      };

      try {
        worker.postMessage({id, request});
      } catch (_) {
        const w = worker;
        worker = null;
        if (w && typeof w.terminate === 'function') w.terminate();
        runInline(resolve, reject);
      }
    });

    function cancel() {
      if (settled || cancelled) return;
      cancelled = true;
      settled = true;
      if (worker) {
        const w = worker;
        worker = null;
        if (typeof w.terminate === 'function') w.terminate();
      }
      if (rejectPromise) rejectPromise(makeAbortError());
    }

    return {promise, cancel};
  }

  if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
    importScripts(
      'glb-reader.js',
      'model-encode.js',
      'texture-page-pack.js',
      'costume-tables.js',
      'costume-textures.js',
      'face-copies.js',
      'costume-geometry.js',
      'costume-import.js',
      'costume-export.js',
      'costume-import-page.js',
      'mesh-simplify.js',
      'texture-fit.js',
      'bone-roles.js',
      'model-source.js',
      'costume-autofit.js'
    );
    self.onmessage = async function (ev) {
      const data = ev && ev.data ? ev.data : {};
      const id = data.id;
      try {
        const res = await runFit(data.request, round => {
          self.postMessage({id, type: 'progress', round});
        });
        const glb = res.glb;
        const transfer = (glb instanceof Uint8Array && glb.byteOffset === 0 && glb.byteLength === glb.buffer.byteLength)
          ? [glb.buffer]
          : [];
        self.postMessage({id, type: 'done', glb, report: res.report}, transfer);
      } catch (err) {
        const message = err && err.message ? String(err.message) : String(err);
        const errors = err && Array.isArray(err.errors) ? err.errors.map(String) : undefined;
        self.postMessage({id, type: 'error', message, errors});
      }
    };
  }

  return {runFit, start};
});
