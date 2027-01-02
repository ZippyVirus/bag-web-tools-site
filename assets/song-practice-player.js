/*
 * Bust a Groove 2 (PS1) song practice audio player.
 *
 * Drives a BAG2Engine Session from one Web Audio clock (the sound output),
 * maps input timestamps to song ticks, and handles start offsets, latency,
 * tab sleep detection, volume, and end-of-song completion.
 */
(function (root, factory) {
  const practiceApi = typeof module === 'object' && module.exports
    ? require('./song-practice.js')
    : root.BAG2SongPractice;
  const engineApi = typeof module === 'object' && module.exports
    ? require('./bag2-engine.js')
    : root.BAG2Engine;
  const api = factory(practiceApi, engineApi, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongPracticePlayer = api;
})(globalThis, function (defaultSongPractice, defaultEngine, root) {
  'use strict';

  const DEFAULT_LEAD_TIME = 0.1;
  const MAX_GAP_SECONDS = 5;
  const MAX_STAMP_AGE_MS = 250;
  const END_TAIL_SECONDS = 2;
  const INT16_SCALE = 32768;
  const DEFAULT_SAMPLE_RATE = 37800;

  function isUsableLatency(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  function getOutputLatency(audioContext) {
    if (isUsableLatency(audioContext.outputLatency)) return audioContext.outputLatency;
    if (isUsableLatency(audioContext.baseLatency)) return audioContext.baseLatency;
    return 0;
  }

  function clampVolume(value, fallback) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  function createAudioBuffer(audioContext, song) {
    const channels = song.channels;
    const numChannels = channels.length;
    const length = channels[0].length;
    const sampleRate = typeof song.sampleRate === 'number' && Number.isFinite(song.sampleRate) && song.sampleRate > 0
      ? song.sampleRate
      : DEFAULT_SAMPLE_RATE;
    const buffer = audioContext.createBuffer(numChannels, length, sampleRate);
    for (let ch = 0; ch < numChannels; ch++) {
      const src = channels[ch];
      const dst = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        dst[i] = src[i] / INT16_SCALE;
      }
    }
    return buffer;
  }

  function resolveButtonBits(session, button) {
    if (typeof button === 'number') {
      return Number.isFinite(button) ? (button | 0) : 0;
    }
    if (typeof button === 'string' && session && session.data && session.data.buttons) {
      const bits = session.data.buttons[button];
      return typeof bits === 'number' ? bits : 0;
    }
    return 0;
  }

  function buildResult(session) {
    if (!session) return { score: 0, justCount: 0, level: 0, streak: 0 };
    return {
      score: typeof session.score === 'number' ? session.score : 0,
      justCount: typeof session.justCount === 'number' ? session.justCount : 0,
      level: typeof session.tier === 'number'
        ? session.tier
        : (typeof session.level === 'number' ? session.level : 0),
      streak: typeof session.streak === 'number' ? session.streak : 0
    };
  }

  function defaultNow() {
    if (root && root.performance && typeof root.performance.now === 'function') {
      return root.performance.now();
    }
    return Date.now();
  }

  function create(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const audioContext = opts.audioContext;
    if (!audioContext || typeof audioContext !== 'object') {
      throw new Error('An AudioContext is required to play a song.');
    }

    const Session = opts.Session || (defaultEngine && defaultEngine.Session);
    if (typeof Session !== 'function') {
      throw new Error('Practice Session class is not loaded.');
    }

    const SongPractice = opts.SongPractice || defaultSongPractice;
    if (!SongPractice || typeof SongPractice.songOptions !== 'function') {
      throw new Error('Song practice timing helper is not loaded.');
    }

    const now = typeof opts.now === 'function' ? opts.now : defaultNow;
    const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
    const leadTime = typeof opts.leadTime === 'number' && Number.isFinite(opts.leadTime) && opts.leadTime >= 0
      ? opts.leadTime
      : DEFAULT_LEAD_TIME;
    let inputOffsetMs = typeof opts.inputOffsetMs === 'number' && Number.isFinite(opts.inputOffsetMs)
      ? opts.inputOffsetMs
      : 0;
    let currentVolume = clampVolume(opts.volume, 1);

    const fps = SongPractice.FPS;
    const maxGapTicks = MAX_GAP_SECONDS * fps;

    // Keep at most one decoded AudioBuffer without holding a strong reference to song.channels.
    let keptSongMap = new WeakMap();
    let keptBuffer = null;

    let activeSource = null;
    let activeGain = null;
    let session = null;
    let playing = false;
    let disposed = false;
    let runSeq = 0;

    let startTime = 0;
    let offset = 0;
    let songDuration = 0;
    let hasPosition = false;
    let lastPosition = 0;

    let sessionEnded = false;
    let endedAtPos = null;
    let soundEnded = false;
    let finishedEmitted = false;

    function emit(ev) {
      if (onEvent) onEvent(ev);
    }

    function teardownAudio() {
      if (activeSource) {
        const src = activeSource;
        activeSource = null;
        src.onended = null;
        try {
          src.stop();
        } catch (_) {
          // Source may already be stopped or not yet started.
        }
        try {
          src.disconnect();
        } catch (_) {
          // Ignore disconnect errors on already-disconnected nodes.
        }
      }
      if (activeGain) {
        const gain = activeGain;
        activeGain = null;
        try {
          gain.disconnect();
        } catch (_) {
          // Ignore disconnect errors on already-disconnected nodes.
        }
      }
    }

    function stop(reason) {
      const wasPlaying = playing;
      runSeq++;
      playing = false;
      soundEnded = false;
      sessionEnded = false;
      endedAtPos = null;
      teardownAudio();
      if (wasPlaying && reason !== undefined && reason !== null) {
        emit({ type: 'stop', reason });
      }
    }

    function finishRun() {
      if (finishedEmitted) return;
      finishedEmitted = true;
      const result = buildResult(session);
      runSeq++;
      playing = false;
      soundEnded = false;
      teardownAudio();
      emit({ type: 'finished', result });
    }

    function emitSessionEvents(events, pos) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev && ev.type === 'end' && !sessionEnded) {
          sessionEnded = true;
          endedAtPos = typeof ev.tick === 'number' && Number.isFinite(ev.tick)
            ? SongPractice.secondsAtFrame(ev.tick)
            : pos;
        }
        emit(ev);
        if (!playing) return;
      }
    }

    function advanceSessionTo(targetTick, posForEnd) {
      if (!playing || !session || targetTick <= session.tick) return playing;
      const gap = targetTick - session.tick;
      if (gap > maxGapTicks) {
        stop('slept');
        return false;
      }
      while (playing && session && session.tick < targetTick) {
        const prevTick = session.tick;
        const events = session.advance(targetTick);
        if (Array.isArray(events) && events.length > 0) {
          emitSessionEvents(events, posForEnd);
        }
        if (session && session.tick <= prevTick) break;
      }
      return playing;
    }

    function position() {
      if (!playing) return lastPosition;
      const raw = audioContext.currentTime - startTime + offset - getOutputLatency(audioContext);
      if (!Number.isFinite(raw)) return lastPosition;
      if (!hasPosition || raw > lastPosition) {
        lastPosition = raw;
        hasPosition = true;
      }
      return lastPosition;
    }

    function getBufferForSong(song) {
      const existing = keptSongMap.get(song);
      if (existing && existing === keptBuffer) {
        return existing;
      }
      const buffer = createAudioBuffer(audioContext, song);
      keptSongMap = new WeakMap();
      keptSongMap.set(song, buffer);
      keptBuffer = buffer;
      return buffer;
    }

    async function start(params) {
      if (disposed) {
        throw new Error('This song player has been disposed.');
      }
      const cfg = params && typeof params === 'object' ? params : {};
      const { song, data, mode, side, startBar, sessionOptions, volume } = cfg;

      if (!song || typeof song !== 'object' || !song.chart || !Array.isArray(song.channels) || song.channels.length === 0 || !song.channels[0] || song.channels[0].length === 0) {
        throw new Error('Song audio and chart are required.');
      }
      if (!data || typeof data !== 'object') {
        throw new Error('Practice engine data is required.');
      }

      if (playing || activeSource || activeGain) {
        stop();
      }

      if (volume !== undefined) {
        currentVolume = clampVolume(volume, currentVolume);
      }

      const myRunId = ++runSeq;

      if (audioContext.state === 'suspended') {
        if (typeof audioContext.resume !== 'function') {
          throw new Error('Audio playback is blocked and cannot be resumed.');
        }
        try {
          await audioContext.resume();
        } catch (err) {
          const detail = err && err.message ? ` ${err.message}` : '';
          throw new Error(`Could not start audio playback.${detail}`);
        }
        if (disposed || myRunId !== runSeq) {
          return null;
        }
        if (audioContext.state === 'suspended') {
          throw new Error('Audio playback could not be resumed.');
        }
      }

      if (disposed || myRunId !== runSeq) {
        return null;
      }

      const buffer = getBufferForSong(song);
      songDuration = typeof song.seconds === 'number' && Number.isFinite(song.seconds) && song.seconds > 0
        ? song.seconds
        : (typeof buffer.duration === 'number' && Number.isFinite(buffer.duration)
          ? buffer.duration
          : song.channels[0].length / (song.sampleRate || DEFAULT_SAMPLE_RATE));

      const baseOpts = SongPractice.songOptions(song.chart, { side, startBar });
      const mergedOpts = Object.assign({}, baseOpts, sessionOptions);
      if (mode !== undefined) {
        mergedOpts.mode = mode;
      }
      session = new Session(data, mergedOpts);

      const firstTick = SongPractice.startTick(song.chart, startBar);
      const startPos = SongPractice.secondsAtFrame(firstTick);
      const baseStart = audioContext.currentTime + leadTime;

      if (startPos >= 0) {
        startTime = baseStart;
        offset = startPos;
      } else {
        startTime = baseStart - startPos;
        offset = 0;
      }

      hasPosition = false;
      lastPosition = startPos;
      sessionEnded = false;
      endedAtPos = null;
      soundEnded = false;
      finishedEmitted = false;

      const gain = audioContext.createGain();
      gain.gain.value = currentVolume;
      gain.connect(audioContext.destination);

      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);

      activeGain = gain;
      activeSource = source;
      playing = true;

      source.onended = function () {
        if (source === activeSource && playing) {
          soundEnded = true;
        }
      };

      if (offset < songDuration) {
        source.start(startTime, offset);
      } else {
        soundEnded = true;
      }

      return {
        session,
        startTime,
        offset,
        firstTick
      };
    }

    function update() {
      if (!playing || !session) {
        const bp = session ? session.beatPosition(SongPractice.frameAtSeconds(lastPosition)) : 0;
        return {
          position: lastPosition,
          tick: session ? session.tick : 0,
          beatPosition: bp,
          playing: false,
          session
        };
      }

      const pos = position();
      const exactFrame = SongPractice.frameAtSeconds(pos);
      const targetTick = Math.floor(exactFrame + 1e-9);

      if (targetTick > session.tick) {
        if (!advanceSessionTo(targetTick, pos)) {
          const stoppedFrame = SongPractice.frameAtSeconds(lastPosition);
          return {
            position: lastPosition,
            tick: session ? session.tick : 0,
            beatPosition: session ? session.beatPosition(stoppedFrame) : 0,
            playing: false,
            session
          };
        }
      }

      if (playing && sessionEnded && !finishedEmitted) {
        const pastTail = endedAtPos !== null && pos >= endedAtPos + END_TAIL_SECONDS;
        const pastSound = soundEnded || (songDuration > 0 && pos >= songDuration);
        if (pastTail || pastSound) {
          finishRun();
        }
      }

      return {
        position: lastPosition,
        tick: session ? session.tick : 0,
        beatPosition: session ? session.beatPosition(exactFrame) : 0,
        playing,
        session
      };
    }

    function press(button, timeStamp) {
      if (!playing || !session || session.ended) return null;
      const bits = resolveButtonBits(session, button);
      if (!bits) return null;

      const nowMs = now();
      let stamp = nowMs;
      if (typeof timeStamp === 'number' && Number.isFinite(timeStamp)) {
        const ageMs = nowMs - timeStamp;
        if (ageMs >= 0 && ageMs <= MAX_STAMP_AGE_MS) {
          stamp = timeStamp;
        }
      }

      let heardContextTime = null;
      if (typeof audioContext.getOutputTimestamp === 'function') {
        try {
          const ts = audioContext.getOutputTimestamp();
          if (
            ts &&
            typeof ts.contextTime === 'number' && Number.isFinite(ts.contextTime) && ts.contextTime > 0 &&
            typeof ts.performanceTime === 'number' && Number.isFinite(ts.performanceTime) && ts.performanceTime > 0
          ) {
            heardContextTime = ts.contextTime + (stamp - ts.performanceTime) / 1000;
          }
        } catch (_) {
          heardContextTime = null;
        }
      }

      if (heardContextTime === null) {
        const ctxTime = audioContext.currentTime;
        const latency = getOutputLatency(audioContext);
        heardContextTime = (ctxTime - latency) + (stamp - nowMs) / 1000;
      }

      const pressPos = heardContextTime - startTime + offset + inputOffsetMs / 1000;
      const rawTick = Math.round(SongPractice.frameAtSeconds(pressPos));
      const pressTick = Math.max(rawTick, session.tick + 1);

      if (pressTick - 1 > session.tick) {
        if (!advanceSessionTo(pressTick - 1, pressPos)) {
          return null;
        }
      }

      if (!playing || !session || session.ended) return null;

      const placedTick = Math.max(pressTick, session.tick + 1);
      session.press(placedTick, bits);
      return placedTick;
    }

    function setVolume(value) {
      currentVolume = clampVolume(value, currentVolume);
      if (activeGain && activeGain.gain) {
        activeGain.gain.value = currentVolume;
      }
    }

    function setInputOffsetMs(ms) {
      if (typeof ms === 'number' && Number.isFinite(ms)) {
        inputOffsetMs = ms;
      }
    }

    function isPlaying() {
      return playing;
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      keptSongMap = new WeakMap();
      keptBuffer = null;
      session = null;
    }

    return {
      start,
      update,
      press,
      position,
      stop,
      setVolume,
      setInputOffsetMs,
      isPlaying,
      dispose
    };
  }

  return {
    DEFAULT_LEAD_TIME,
    MAX_GAP_SECONDS,
    MAX_STAMP_AGE_MS,
    END_TAIL_SECONDS,
    create
  };
});
