(function () {
  const VOL_KEY = 'bag-music-volume';
  const MUTE_KEY = 'bag-music-muted';
  const DEFAULT_VOLUME = 75;
  const LOOP_START = 0.25;
  const LOOP_SEC = 1828926 / 44100;
  const LOOP_END = LOOP_START + LOOP_SEC;
  const BEATS_PER_LOOP = 80;
  const BPM = (BEATS_PER_LOOP * 60) / LOOP_SEC;
  const FADE_SEC = 0.25;
  const FADE_MS = 250;
  const TOOL_RESUME_MS = 1500;
  const TOOL_POLL_MS = 500;
  const STYLE_ID = 'siteMusicStyle';
  const PANEL_ID = 'siteOptionsPanel';
  const MUTE_ID = 'siteMusicMute';
  const VOL_ID = 'siteMusicVolume';
  const VAL_ID = 'siteMusicValue';
  const READY_EVENT = 'sitemusic:ready';
  const GESTURES = ['pointerdown', 'pointerup', 'keydown', 'click'];

  const CSS =
    '#siteOptions .site-options-heading~.site-options-heading{margin-top:10px}' +
    '#siteOptions .site-options-music{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:auto;margin:0;padding:0;border:0;background:transparent;color:inherit;font:12px "MS PGothic",Tahoma,sans-serif;line-height:1.2}' +
    '#siteOptions #siteMusicMute{flex:0 0 auto;display:inline-block;box-sizing:border-box;width:auto;min-width:58px;height:auto;margin:0;padding:5px 8px;border:1px solid #3b5415;border-radius:0;background:#d9eb86;color:#294013;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;text-decoration:none;text-align:center;letter-spacing:0;box-shadow:none;cursor:pointer}' +
    '#siteOptions #siteMusicMute:hover{background:#f5ffca;color:#263b12}' +
    'html[data-theme=dark] #siteOptions #siteMusicMute{background:#2d361d;color:#d6ebb8;border-color:#6b8b24}' +
    'html[data-theme=dark] #siteOptions #siteMusicMute:hover{background:#242b17;color:#d8ecb9}' +
    '#siteOptions #siteMusicMute[aria-pressed=true],#siteOptions #siteMusicMute[aria-pressed=true]:hover,html[data-theme=dark] #siteOptions #siteMusicMute[aria-pressed=true],html[data-theme=dark] #siteOptions #siteMusicMute[aria-pressed=true]:hover{background:#bf2325;color:#fff;border-color:#bf2325}' +
    '#siteOptions #siteMusicVolume{flex:0 1 auto;display:inline-block;box-sizing:border-box;width:110px;min-width:0;height:auto;margin:0;padding:0;border:0;border-radius:0;background:transparent;accent-color:#bf2325;box-shadow:none;cursor:pointer}' +
    '#siteOptions #siteMusicValue{flex:0 0 auto;display:inline-block;box-sizing:border-box;width:4ch;margin:0;padding:0;border:0;background:transparent;color:inherit;font:bold 12px "MS PGothic",Tahoma,sans-serif;line-height:1.2;text-align:right;white-space:nowrap}';

  const doc = globalThis.document;
  const win = typeof globalThis.addEventListener === 'function' ? globalThis : globalThis.window;
  const scriptSrc = (doc && doc.currentScript && doc.currentScript.src) || '';

  function resolveAudioUrl(base) {
    if (!base) return 'assets/audio/options-loop.mp3';
    try {
      return new URL('audio/options-loop.mp3', base).href;
    } catch {
      const clean = base.split(/[?#]/)[0];
      const i = clean.lastIndexOf('/');
      return i >= 0 ? clean.slice(0, i + 1) + 'audio/options-loop.mp3' : 'audio/options-loop.mp3';
    }
  }

  function isOffline(nctx) {
    if (!nctx) return false;
    if (typeof globalThis.OfflineAudioContext === 'function' && nctx instanceof globalThis.OfflineAudioContext) return true;
    if (typeof globalThis.webkitOfflineAudioContext === 'function' && nctx instanceof globalThis.webkitOfflineAudioContext) return true;
    return false;
  }

  function wrapToolAudio(reportFn) {
    const ctors = [
      globalThis.AudioBufferSourceNode,
      globalThis.AudioScheduledSourceNode,
      globalThis.OscillatorNode,
    ];
    const seen = [];
    let reporting = false;
    for (let i = 0; i < ctors.length; i++) {
      const ctor = ctors[i];
      const proto = ctor && ctor.prototype;
      if (!proto || seen.indexOf(proto) !== -1) continue;
      seen.push(proto);
      if (!Object.prototype.hasOwnProperty.call(proto, 'start')) continue;
      const orig = proto.start;
      if (typeof orig !== 'function' || orig.__siteMusicWrapped) continue;
      function wrappedStart() {
        const wasReporting = reporting;
        reporting = true;
        let ret;
        try {
          ret = orig.apply(this, arguments);
        } finally {
          reporting = wasReporting;
        }
        if (!wasReporting && this && !isOffline(this.context)) {
          reportFn(this);
        }
        return ret;
      }
      wrappedStart.__siteMusicWrapped = true;
      proto.start = wrappedStart;
    }
  }

  function bindGestures(onGesture) {
    const target = win || doc;
    if (!target || typeof target.addEventListener !== 'function') return function () {};
    const opts = { capture: true, passive: true };
    for (let i = 0; i < GESTURES.length; i++) {
      target.addEventListener(GESTURES[i], onGesture, opts);
    }
    return function unbind() {
      if (typeof target.removeEventListener !== 'function') return;
      for (let i = 0; i < GESTURES.length; i++) {
        target.removeEventListener(GESTURES[i], onGesture, opts);
      }
    };
  }

  function injectStyle(d) {
    if (d.getElementById && d.getElementById(STYLE_ID)) return;
    const parent = d.head || d.documentElement;
    if (!parent || !d.createElement) return;
    const style = d.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    parent.appendChild(style);
  }

  function mountControls(api) {
    if (!doc) return;
    let mounted = false;
    let unsub = null;

    function build() {
      if (mounted) return;
      const panel = doc.getElementById && doc.getElementById(PANEL_ID);
      if (!panel) return;
      mounted = true;
      injectStyle(doc);

      let muteBtn = doc.getElementById && doc.getElementById(MUTE_ID);
      let slider = doc.getElementById && doc.getElementById(VOL_ID);
      let valueEl = doc.getElementById && doc.getElementById(VAL_ID);

      if (!muteBtn) {
        const heading = doc.createElement('div');
        heading.className = 'site-options-heading';
        heading.textContent = 'Music';

        const row = doc.createElement('div');
        row.className = 'site-options-music';

        muteBtn = doc.createElement('button');
        muteBtn.type = 'button';
        muteBtn.id = MUTE_ID;
        muteBtn.setAttribute('aria-pressed', 'false');
        muteBtn.textContent = 'Mute';

        slider = doc.createElement('input');
        slider.type = 'range';
        slider.id = VOL_ID;
        slider.min = '0';
        slider.max = '100';
        slider.step = '1';
        slider.setAttribute('min', '0');
        slider.setAttribute('max', '100');
        slider.setAttribute('step', '1');
        slider.setAttribute('aria-label', 'Music volume');

        valueEl = doc.createElement('span');
        valueEl.id = VAL_ID;
        valueEl.textContent = '50%';

        row.appendChild(muteBtn);
        row.appendChild(slider);
        row.appendChild(valueEl);
        panel.appendChild(heading);
        panel.appendChild(row);

        const stopBubble = function (ev) {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        };
        if (panel.addEventListener) {
          panel.addEventListener('input', stopBubble);
          panel.addEventListener('change', stopBubble);
        }

        muteBtn.addEventListener('click', function () {
          const cur = api.get();
          api.setMuted(!cur.muted);
          if (cur.muted) api.unlock();
        });

        slider.addEventListener('input', function (ev) {
          stopBubble(ev);
          const v = Number(slider.value);
          api.setVolume(v);
          if (v > 0 && api.get().muted) api.setMuted(false);
          if (v > 0) api.unlock();
        });
        slider.addEventListener('change', stopBubble);
      }

      function render(state) {
        if (!state) return;
        muteBtn.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
        muteBtn.textContent = state.muted ? 'Unmute' : 'Mute';
        slider.value = String(state.volume);
        valueEl.textContent = state.volume + '%';
      }

      render(api.get());
      unsub = api.subscribe(render);
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', function () {
          if (unsub) {
            unsub();
            unsub = null;
          }
        });
      }
    }

    if (doc.getElementById && doc.getElementById(PANEL_ID)) {
      build();
    } else if (doc.readyState === 'loading' && doc.addEventListener) {
      doc.addEventListener('DOMContentLoaded', build);
    } else {
      build();
    }
  }

  function findShellParent() {
    try {
      const p = globalThis.parent;
      if (p && p !== globalThis && p.PageTabs && p.PageTabs._shell) return p;
    } catch {
      return null;
    }
    return null;
  }

  const shellParent = findShellParent();
  if (shellParent) {
    let shared = null;
    const pendingNodes = [];

    wrapToolAudio(function (node) {
      if (shared) {
        try {
          shared.toolStarted(node);
        } catch {
          // ignore
        }
      } else {
        pendingNodes.push(node);
      }
    });

    const unbindGestures = bindGestures(function () {
      if (shared) {
        try {
          shared.unlock();
        } catch {
          // ignore
        }
      }
    });

    function attach(parentApi) {
      if (shared || !parentApi) return;
      shared = parentApi;
      globalThis.SiteMusic = parentApi;
      while (pendingNodes.length) {
        const node = pendingNodes.shift();
        try {
          parentApi.toolStarted(node);
        } catch {
          // ignore
        }
      }
      mountControls(parentApi);
    }

    let onReady = null;
    if (shellParent.SiteMusic) {
      attach(shellParent.SiteMusic);
    } else if (typeof shellParent.addEventListener === 'function') {
      onReady = function () {
        if (typeof shellParent.removeEventListener === 'function') {
          shellParent.removeEventListener(READY_EVENT, onReady);
        }
        if (shellParent.SiteMusic) attach(shellParent.SiteMusic);
      };
      shellParent.addEventListener(READY_EVENT, onReady);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', function () {
        unbindGestures();
        if (onReady) {
          try {
            if (typeof shellParent.removeEventListener === 'function') {
              shellParent.removeEventListener(READY_EVENT, onReady);
            }
          } catch {
            // ignore
          }
        }
      });
    }
    return;
  }

  const audioUrl = resolveAudioUrl(scriptSrc);
  const ownNodes = typeof WeakSet === 'function' ? new WeakSet() : new Set();
  const listeners = new Set();
  const toolNodes = new Set();

  function parseVolume(raw) {
    if (raw === null || raw === undefined || raw === '') return DEFAULT_VOLUME;
    if (typeof raw === 'string' && !/^\s*\d+\s*$/.test(raw)) return DEFAULT_VOLUME;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100 || Math.floor(n) !== n) return DEFAULT_VOLUME;
    return n;
  }

  function parseMuted(raw) {
    return raw === '1';
  }

  function readStorage(key) {
    try {
      const s = globalThis.localStorage;
      return s ? s.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      const s = globalThis.localStorage;
      if (s) s.setItem(key, value);
    } catch {
      // ignore storage errors
    }
  }

  let volume = parseVolume(readStorage(VOL_KEY));
  let muted = parseMuted(readStorage(MUTE_KEY));
  let playing = false;
  let paused = false;

  let ctx = null;
  let gainNode = null;
  let audioBuffer = null;
  let source = null;
  let sourceStartTime = 0;
  let mixHolders = 0;
  let loading = false;
  let loadFailed = false;
  let pauseTimer = null;
  let pauseGen = 0;

  let toolSounding = false;
  let toolCoolingDown = false;
  let toolPollTimer = null;
  let toolResumeTimer = null;

  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx === 'function') {
    try {
      ctx = new AudioCtx();
      gainNode = ctx.createGain();
      gainNode.gain.value = 0;
      gainNode.connect(ctx.destination);
    } catch {
      ctx = null;
      gainNode = null;
    }
  }

  function targetGain() {
    return volume / 100;
  }

  function toolActive() {
    return mixHolders === 0 && (toolSounding || toolCoolingDown);
  }

  function wants() {
    return !muted && volume > 0 && !(doc && doc.hidden) && !toolActive();
  }

  function notify() {
    const state = { volume, muted, playing };
    const snap = Array.from(listeners);
    for (let i = 0; i < snap.length; i++) {
      try {
        snap[i](state);
      } catch {
        // ignore broken subscriber
      }
    }
  }

  function clearPauseTimer() {
    pauseGen++;
    if (pauseTimer !== null) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }
  }

  function setGainImmediate(v) {
    if (!ctx || !gainNode || !gainNode.gain) return;
    const g = gainNode.gain;
    const now = ctx.currentTime || 0;
    if (typeof g.cancelScheduledValues === 'function') g.cancelScheduledValues(now);
    if (typeof g.setValueAtTime === 'function') g.setValueAtTime(v, now);
    g.value = v;
  }

  function rampGain(v) {
    if (!ctx || !gainNode || !gainNode.gain) return;
    const g = gainNode.gain;
    const now = ctx.currentTime || 0;
    if (typeof g.cancelScheduledValues === 'function') g.cancelScheduledValues(now);
    if (typeof g.setValueAtTime === 'function') g.setValueAtTime(g.value, now);
    if (typeof g.linearRampToValueAtTime === 'function') {
      g.linearRampToValueAtTime(v, now + FADE_SEC);
    } else {
      g.value = v;
    }
  }

  function scheduleSuspend() {
    clearPauseTimer();
    const gen = pauseGen;
    pauseTimer = setTimeout(function () {
      pauseTimer = null;
      if (gen !== pauseGen || wants()) return;
      if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') {
        try {
          Promise.resolve(ctx.suspend()).catch(function () {});
        } catch {
          // ignore
        }
      }
    }, FADE_MS);
  }

  function startSource() {
    if (!ctx || !audioBuffer || source) return;
    const src = ctx.createBufferSource();
    ownNodes.add(src);
    src.buffer = audioBuffer;
    src.loop = true;
    src.loopStart = LOOP_START;
    src.loopEnd = LOOP_END;
    src.connect(gainNode);
    setGainImmediate(targetGain());
    source = src;
    paused = false;
    playing = true;
    sourceStartTime = ctx.currentTime || 0;
    src.start(0, LOOP_START);
  }

  function fetchAndDecode() {
    if (!ctx || loading || audioBuffer || source) return;
    if (typeof globalThis.fetch !== 'function') {
      loadFailed = true;
      return;
    }
    loading = true;
    loadFailed = false;
    let p;
    try {
      p = globalThis.fetch(audioUrl);
    } catch {
      loading = false;
      loadFailed = true;
      return;
    }
    Promise.resolve(p)
      .then(function (res) {
        if (!res || !res.ok) throw new Error('fetch failed');
        return res.arrayBuffer();
      })
      .then(function (buf) {
        return ctx.decodeAudioData(buf);
      })
      .then(function (decoded) {
        loading = false;
        if (!decoded) {
          loadFailed = true;
          return;
        }
        audioBuffer = decoded;
        if (wants() && ctx && ctx.state === 'running' && !source) {
          startSource();
          notify();
        }
      })
      .catch(function () {
        loading = false;
        loadFailed = true;
      });
  }

  function sync(forceNotify) {
    const prevPlaying = playing;
    if (!ctx) {
      playing = false;
      if (forceNotify || playing !== prevPlaying) notify();
      return;
    }
    if (wants()) {
      clearPauseTimer();
      if (source) {
        // Also while 'running': a suspend() from the last pause may still be on its way.
        if (typeof ctx.resume === 'function') {
          try {
            Promise.resolve(ctx.resume()).catch(function () {});
          } catch {
            // ignore
          }
        }
        if (paused) {
          paused = false;
          rampGain(targetGain());
        } else {
          setGainImmediate(targetGain());
        }
        playing = true;
      } else if (ctx.state === 'running') {
        if (audioBuffer) {
          startSource();
        } else if (!loading && !loadFailed) {
          fetchAndDecode();
        }
      }
    } else {
      if (source) {
        if (!paused) {
          paused = true;
          rampGain(0);
          scheduleSuspend();
        }
        playing = false;
      } else {
        playing = false;
      }
    }
    if (forceNotify || playing !== prevPlaying) notify();
  }

  function clearToolResumeTimer() {
    if (toolResumeTimer !== null) {
      clearTimeout(toolResumeTimer);
      toolResumeTimer = null;
    }
  }

  function recheckTools() {
    let anySounding = false;
    for (const node of Array.from(toolNodes)) {
      const state = node && node.context && node.context.state;
      if (state === 'closed') {
        toolNodes.delete(node);
      } else if (state === 'running') {
        anySounding = true;
      }
    }

    if (toolNodes.size > 0) {
      if (toolPollTimer === null) {
        toolPollTimer = setInterval(recheckTools, TOOL_POLL_MS);
      }
    } else if (toolPollTimer !== null) {
      clearInterval(toolPollTimer);
      toolPollTimer = null;
    }

    if (anySounding) {
      toolSounding = true;
      toolCoolingDown = false;
      clearToolResumeTimer();
      sync(false);
    } else if (toolSounding) {
      toolSounding = false;
      toolCoolingDown = true;
      clearToolResumeTimer();
      toolResumeTimer = setTimeout(function () {
        toolResumeTimer = null;
        toolCoolingDown = false;
        sync(false);
      }, TOOL_RESUME_MS);
    }
  }

  function unlock() {
    if (!ctx) return;
    loadFailed = false;
    if (source) {
      if (wants() && ctx.state === 'suspended') sync(false);
      return;
    }
    if (ctx.state === 'running') {
      sync(false);
      return;
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        Promise.resolve(ctx.resume()).then(
          function () {
            sync(false);
          },
          function () {}
        );
      } catch {
        // ignore
      }
      if (ctx.state === 'running') sync(false);
    }
  }

  function setVolume(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return;
    const next = Math.max(0, Math.min(100, Math.round(v)));
    volume = next;
    writeStorage(VOL_KEY, String(volume));
    sync(true);
  }

  function setMuted(b) {
    muted = Boolean(b);
    writeStorage(MUTE_KEY, muted ? '1' : '0');
    sync(true);
  }

  function toolStarted(node) {
    if (!node || ownNodes.has(node) || isOffline(node.context)) return;
    if (node.context && node.context.state === 'closed') return;
    if (!toolNodes.has(node)) {
      toolNodes.add(node);
      if (typeof node.addEventListener === 'function') {
        node.addEventListener(
          'ended',
          function () {
            toolNodes.delete(node);
            recheckTools();
          },
          { once: true }
        );
      }
    }
    recheckTools();
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.add(fn);
    return function unsubscribe() {
      listeners.delete(fn);
    };
  }

  function clock() {
    if (!playing || !source || !ctx || ctx.state !== 'running') return null;
    const latency = ctx.outputLatency || ctx.baseLatency || 0;
    const heard = Math.max(0, (ctx.currentTime || 0) - sourceStartTime - latency);
    return {
      beats: (heard * BPM) / 60,
      bpm: BPM,
      beatsPerLoop: BEATS_PER_LOOP,
    };
  }

  function mixWithTools() {
    mixHolders++;
    let released = false;
    sync(false);
    return function release() {
      if (released) return;
      released = true;
      mixHolders = Math.max(0, mixHolders - 1);
      if (mixHolders === 0) {
        recheckTools();
        sync(false);
      }
    };
  }

  const api = {
    get() {
      return { volume, muted, playing };
    },
    setVolume,
    setMuted,
    unlock,
    toolStarted,
    subscribe,
    clock,
    mixWithTools,
  };

  globalThis.SiteMusic = api;

  wrapToolAudio(toolStarted);
  bindGestures(unlock);

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', function () {
      sync(false);
    });
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('storage', function (ev) {
      if (!ev) return;
      let changed = false;
      if (ev.key === VOL_KEY) {
        const next = parseVolume(ev.newValue);
        if (next !== volume) {
          volume = next;
          changed = true;
        }
      } else if (ev.key === MUTE_KEY) {
        const next = parseMuted(ev.newValue);
        if (next !== muted) {
          muted = next;
          changed = true;
        }
      } else if (ev.key === null) {
        const nextVol = parseVolume(readStorage(VOL_KEY));
        const nextMute = parseMuted(readStorage(MUTE_KEY));
        if (nextVol !== volume || nextMute !== muted) {
          volume = nextVol;
          muted = nextMute;
          changed = true;
        }
      }
      if (changed) sync(true);
    });
  }

  if (win && typeof win.dispatchEvent === 'function') {
    const ev = typeof CustomEvent === 'function' ? new CustomEvent(READY_EVENT) : { type: READY_EVENT };
    win.dispatchEvent(ev);
  }

  mountControls(api);
  if (ctx && ctx.state === 'running') {
    sync(false);
  }
})();
