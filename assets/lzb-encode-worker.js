/* Web Worker for LZB2 row encoding so long encodes do not block the page. */
'use strict';

importScripts('lzb-encode.js');

self.onmessage = function (ev) {
  const msg = ev && ev.data ? ev.data : {};
  const id = msg.id;
  try {
    const input = msg.bytes instanceof Uint8Array
      ? msg.bytes
      : new Uint8Array(msg.bytes);
    const stored = self.LzbEncode.encodeRow(input);
    if (
      stored instanceof Uint8Array &&
      stored.byteOffset === 0 &&
      stored.byteLength === stored.buffer.byteLength
    ) {
      self.postMessage({ id, stored }, [stored.buffer]);
    } else {
      self.postMessage({ id, stored });
    }
  } catch (err) {
    const error = err && err.message ? String(err.message) : String(err);
    self.postMessage({ id, error });
  }
};
