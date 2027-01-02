/* Beat clock helpers and setting for keeping 3D previews in time with the Options theme. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ThemeSync = factory();
})(globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'bag2ce-theme-sync';
  const EPS = 1e-6;
  const listeners = new Set();

  function readEnabled() {
    try {
      const s = globalThis.localStorage;
      return !s || s.getItem(STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  }

  let enabled = readEnabled();

  function loopFrame(beats, clipBeats, frames) {
    if (!Number.isFinite(frames) || frames <= 1) return 0;
    if (!Number.isFinite(clipBeats) || clipBeats <= 0 || !Number.isFinite(beats)) return 0;
    const pos = ((beats % clipBeats) + clipBeats) % clipBeats;
    return Math.min(frames - 1, (pos / clipBeats) * frames);
  }

  function anchorBeat(beatsNow, phaseBeats, lead = 0) {
    const target = beatsNow + lead;
    const k = Math.ceil((target - phaseBeats - EPS) / 4);
    const beat = phaseBeats + k * 4;
    return beat === 0 ? 0 : beat;
  }

  function themeTick(clockBeats, bpm, anchor, clockHz, dtMs = 0) {
    return ((clockBeats + (dtMs / 1000) * (bpm / 60) - anchor) * 60 / bpm) * clockHz;
  }

  function clock() {
    if (!enabled) return null;
    try {
      return globalThis.SiteMusic?.clock?.() || null;
    } catch {
      return null;
    }
  }

  function setEnabled(bool) {
    const next = Boolean(bool);
    try {
      const s = globalThis.localStorage;
      if (s) s.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    if (next === enabled) return;
    enabled = next;
    for (const fn of Array.from(listeners)) {
      try {
        fn(enabled);
      } catch {
        // ignore broken subscriber
      }
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.add(fn);
    return function unsubscribe() {
      listeners.delete(fn);
    };
  }

  return {
    loopFrame,
    anchorBeat,
    themeTick,
    clock,
    get enabled() { return enabled; },
    setEnabled,
    subscribe,
  };
});
