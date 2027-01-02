/* Web Worker client for LZB2 row encoding with ordered queue and page fallback. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.LzbEncodeClient = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  // Capture default worker URL at script load time while document.currentScript is set.
  let defaultWorkerUrl = 'lzb-encode-worker.js';
  if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
    try {
      defaultWorkerUrl = new URL('lzb-encode-worker.js', document.currentScript.src).href;
    } catch (_) {
      // Keep relative path if the script URL cannot be parsed.
    }
  }

  function resolveFallback(fn) {
    if (typeof fn === 'function') return fn;
    return function (bytes) {
      const enc = (root && root.LzbEncode) ||
        (typeof require === 'function' ? require('./lzb-encode.js') : null);
      if (!enc || typeof enc.encodeRow !== 'function') {
        throw new Error('LzbEncode is not loaded.');
      }
      return enc.encodeRow(bytes);
    };
  }

  function create(opts) {
    const options = opts || {};
    const workerUrl = options.workerUrl || defaultWorkerUrl;
    const WorkerCtor = options.WorkerClass !== undefined
      ? options.WorkerClass
      : (typeof root.Worker === 'function' ? root.Worker : null);
    const fallbackFn = resolveFallback(options.fallback);

    let disposed = false;
    let useFallback = false;
    let worker = null;
    let workerReady = false;
    let nextId = 1;
    let active = null;
    const queue = [];

    function terminateWorker() {
      if (!worker) return;
      const w = worker;
      worker = null;
      w.onmessage = null;
      w.onerror = null;
      if (typeof w.terminate === 'function') {
        w.terminate();
      }
    }

    function runJobOnFallback(job) {
      Promise.resolve()
        .then(() => fallbackFn(job.bytes.slice()))
        .then(
          res => {
            if (disposed || active !== job) return;
            active = null;
            job.resolve(res === undefined ? null : res);
            pump();
          },
          err => {
            if (disposed || active !== job) return;
            active = null;
            job.reject(err);
            pump();
          }
        );
    }

    function startWorker() {
      if (useFallback || worker) return;
      if (typeof WorkerCtor !== 'function') {
        useFallback = true;
        return;
      }
      try {
        worker = new WorkerCtor(workerUrl);
      } catch (_) {
        worker = null;
        useFallback = true;
        return;
      }

      worker.onmessage = function (ev) {
        if (disposed) return;
        workerReady = true;
        const msg = ev && ev.data;
        if (!active || !msg || msg.id !== active.id) return;
        const job = active;
        active = null;
        if (msg.error !== undefined && msg.error !== null) {
          job.reject(new Error(String(msg.error)));
        } else {
          job.resolve(msg.stored === undefined ? null : msg.stored);
        }
        pump();
      };

      worker.onerror = function (ev) {
        if (disposed) return;
        terminateWorker();
        const job = active;
        if (!workerReady) {
          // Worker failed to load: fall back to encoding on the page.
          useFallback = true;
          if (job) {
            runJobOnFallback(job);
          } else {
            pump();
          }
          return;
        }
        if (job) {
          active = null;
          job.reject(new Error((ev && ev.message) || 'Encoder worker failed.'));
        }
        pump();
      };
    }

    function pump() {
      if (disposed || active || queue.length === 0) return;
      const job = queue.shift();
      active = job;

      if (!useFallback && !worker) {
        startWorker();
      }
      if (useFallback || !worker) {
        runJobOnFallback(job);
        return;
      }

      // Copy before transfer so caller bytes stay intact and fallback still has them if load fails.
      const sendBytes = workerReady ? job.bytes : job.bytes.slice();
      try {
        worker.postMessage({ id: job.id, bytes: sendBytes }, [sendBytes.buffer]);
      } catch (err) {
        terminateWorker();
        if (!workerReady) {
          useFallback = true;
          runJobOnFallback(job);
        } else {
          active = null;
          job.reject(err);
          pump();
        }
      }
    }

    startWorker();

    function encodeRow(bytes) {
      if (disposed) {
        return Promise.reject(new Error('Encoder has been disposed.'));
      }
      if (!(bytes instanceof Uint8Array)) {
        return Promise.reject(new TypeError('Expected a Uint8Array.'));
      }
      const copy = bytes.slice();
      return new Promise((resolve, reject) => {
        queue.push({ id: nextId++, bytes: copy, resolve, reject });
        pump();
      });
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      terminateWorker();
      const err = new Error('Encoder was disposed.');
      if (active) {
        const job = active;
        active = null;
        job.reject(err);
      }
      while (queue.length > 0) {
        const job = queue.shift();
        job.reject(err);
      }
    }

    return { encodeRow, dispose };
  }

  return { create };
});
