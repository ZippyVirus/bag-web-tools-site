/*
 * Bust a Groove 2 (PS1) song chart vs. audio length cross-checks (no DOM, no dependencies).
 *
 * Works with parsed charts returned by SongChart.parseChart ({ firstBeat, frames, beats,
 * introBeats, sections }) as well as charts carrying an explicit beatFrames array (in
 * PS1 NTSC non-interlaced frames, 53693175/897619 fps). All timing thresholds not defined
 * in the repository are required parameters.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongCheck = api;
})(globalThis, function (root) {
  'use strict';

  function getSongChart() {
    if (root && root.SongChart) return root.SongChart;
    if (typeof require === 'function') {
      try {
        return require('./song-chart.js');
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  // Source: dist/assets/song-chart.js (PS1 NTSC non-interlaced frame rate: 53693175/897619 fps).
  // Falls back to the same exact ratio when loaded standalone without SongChart.
  const songChart = getSongChart();
  const FPS_NUM = songChart && Number.isInteger(songChart.FPS_NUM) ? songChart.FPS_NUM : 53693175;
  const FPS_DEN = songChart && Number.isInteger(songChart.FPS_DEN) ? songChart.FPS_DEN : 897619;
  const FPS = songChart && typeof songChart.FPS === 'number' ? songChart.FPS : FPS_NUM / FPS_DEN;
  const EPS = 1e-12;

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function normalizeZero(v) {
    return v === 0 ? 0 : v;
  }

  function resolveAudio(audio) {
    if (typeof audio === 'number') {
      if (!Number.isFinite(audio) || audio < 0) {
        throw new Error('Audio length in seconds must be a finite number of 0 or more.');
      }
      return { seconds: normalizeZero(audio), samples: null, sampleRate: null };
    }

    if (!audio || typeof audio !== 'object') {
      throw new Error('Audio length must be a number of seconds or an object with seconds or samples and sampleRate.');
    }

    const hasSeconds = audio.seconds !== undefined;
    const hasSamples = audio.samples !== undefined;
    const hasSampleCount = audio.sampleCount !== undefined;

    if (hasSamples && hasSampleCount) {
      throw new Error('Specify either samples or sampleCount, not both.');
    }
    if (hasSeconds && (hasSamples || hasSampleCount)) {
      throw new Error('Specify either seconds or samples/sampleRate, not both.');
    }

    if (hasSeconds) {
      if (!isFiniteNumber(audio.seconds) || audio.seconds < 0) {
        throw new Error('Audio length in seconds must be a finite number of 0 or more.');
      }
      return { seconds: normalizeZero(audio.seconds), samples: null, sampleRate: null };
    }

    if (hasSamples || hasSampleCount) {
      const samples = hasSamples ? audio.samples : audio.sampleCount;
      const sampleRate = audio.sampleRate;
      if (!Number.isInteger(samples) || samples < 0) {
        throw new Error('Audio sample count must be a whole number of 0 or more.');
      }
      if (!isFiniteNumber(sampleRate) || sampleRate <= 0) {
        throw new Error('Audio sample rate must be a positive finite number.');
      }
      const normSamples = normalizeZero(samples);
      const seconds = normSamples / sampleRate;
      if (!Number.isFinite(seconds)) {
        throw new Error('Audio length in seconds must be finite.');
      }
      return { seconds: normalizeZero(seconds), samples: normSamples, sampleRate };
    }

    throw new Error('Audio length object must provide seconds or samples and sampleRate.');
  }

  function audioLengthSeconds(audio) {
    return resolveAudio(audio).seconds;
  }

  function resolveOptions(options) {
    if (!options || typeof options !== 'object') {
      throw new Error('Options object with maxTrailingSeconds and maxIntervalDeviation is required.');
    }
    const { maxTrailingSeconds, maxIntervalDeviation } = options;
    if (!isFiniteNumber(maxTrailingSeconds) || maxTrailingSeconds < 0) {
      throw new Error('maxTrailingSeconds must be a finite number of 0 or more.');
    }
    if (!isFiniteNumber(maxIntervalDeviation) || maxIntervalDeviation < 0) {
      throw new Error('maxIntervalDeviation must be a finite number of 0 or more.');
    }
    return {
      maxTrailingSeconds: normalizeZero(maxTrailingSeconds),
      maxIntervalDeviation: normalizeZero(maxIntervalDeviation)
    };
  }

  function extractBeats(chart) {
    if (!chart || typeof chart !== 'object') {
      throw new Error('Chart must be an object.');
    }

    if (chart.beatFrames !== undefined) {
      if (!Array.isArray(chart.beatFrames)) {
        throw new Error('chart.beatFrames must be an array of finite frame numbers.');
      }
      const beatFrames = new Array(chart.beatFrames.length);
      for (let i = 0; i < chart.beatFrames.length; i++) {
        const frame = chart.beatFrames[i];
        if (!isFiniteNumber(frame)) {
          throw new Error(`chart.beatFrames[${i}] must be a finite number.`);
        }
        beatFrames[i] = normalizeZero(frame);
      }
      return { beatFrames, uniform: false };
    }

    if (!Number.isInteger(chart.beats) || chart.beats < 0) {
      throw new Error('chart.beats must be a whole number of 0 or more.');
    }
    if (chart.beats === 0) {
      if (chart.firstBeat !== undefined && !isFiniteNumber(chart.firstBeat)) {
        throw new Error('chart.firstBeat must be a finite number.');
      }
      if (chart.frames !== undefined && !isFiniteNumber(chart.frames)) {
        throw new Error('chart.frames must be a finite number.');
      }
      return { beatFrames: [], uniform: true };
    }
    if (!isFiniteNumber(chart.firstBeat)) {
      throw new Error('chart.firstBeat must be a finite number.');
    }
    if (!isFiniteNumber(chart.frames)) {
      throw new Error('chart.frames must be a finite number.');
    }

    if (chart.beats === 1 && chart.frames === 0) {
      return { beatFrames: [normalizeZero(chart.firstBeat)], uniform: true };
    }

    // Matches SongChart.beatFrame(chart, n) = chart.firstBeat + (n * chart.frames) / chart.beats
    // in dist/assets/song-chart.js line 348.
    const beatFrames = new Array(chart.beats + 1);
    for (let n = 0; n <= chart.beats; n++) {
      const frame = n === chart.beats
        ? chart.firstBeat + chart.frames
        : chart.firstBeat + (n * chart.frames) / chart.beats;
      beatFrames[n] = normalizeZero(frame);
    }
    return { beatFrames, uniform: true };
  }

  function chartBeatFrames(chart) {
    return extractBeats(chart).beatFrames;
  }

  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function checkSong(chart, audio, options) {
    const audioInfo = resolveAudio(audio);
    const opts = resolveOptions(options);
    const { beatFrames, uniform } = extractBeats(chart);
    const findings = [];

    if (beatFrames.length === 0) {
      return findings;
    }

    const firstBeatFrame = beatFrames[0];
    const firstBeatSeconds = firstBeatFrame / FPS;
    if (firstBeatFrame < 0) {
      findings.push({
        level: 'error',
        code: 'FIRST_BEAT_BEFORE_AUDIO',
        message: `First beat (${firstBeatFrame} frames / ${firstBeatSeconds.toFixed(3)} s) lies before audio start (0 s).`,
        firstBeatFrame,
        firstBeatSeconds,
        audioStartSeconds: 0
      });
    }

    const lastBeatFrame = beatFrames[beatFrames.length - 1];
    const lastBeatSeconds = lastBeatFrame / FPS;
    const audioSeconds = audioInfo.seconds;

    const exactSampleCheck =
      audioInfo.samples !== null &&
      Number.isSafeInteger(audioInfo.samples) &&
      Number.isSafeInteger(audioInfo.sampleRate) &&
      Number.isSafeInteger(lastBeatFrame);

    const endsAfterAudio = exactSampleCheck
      ? BigInt(lastBeatFrame) * BigInt(FPS_DEN) * BigInt(audioInfo.sampleRate) > BigInt(audioInfo.samples) * BigInt(FPS_NUM)
      : lastBeatSeconds > audioSeconds + EPS;

    if (endsAfterAudio) {
      const overflowSeconds = lastBeatSeconds - audioSeconds;
      findings.push({
        level: 'error',
        code: 'LAST_BEAT_AFTER_AUDIO',
        message: `Last beat (${lastBeatFrame} frames / ${lastBeatSeconds.toFixed(3)} s) falls after audio ends (${audioSeconds.toFixed(3)} s).`,
        lastBeatFrame,
        lastBeatSeconds,
        audioSeconds,
        overflowSeconds
      });
    } else {
      const trailingSeconds = audioSeconds - lastBeatSeconds;
      if (trailingSeconds > opts.maxTrailingSeconds + EPS) {
        findings.push({
          level: 'warning',
          code: 'AUDIO_TRAILING_AFTER_LAST_BEAT',
          message: `Audio continues ${trailingSeconds.toFixed(3)} s after last beat (${lastBeatSeconds.toFixed(3)} s vs ${audioSeconds.toFixed(3)} s), exceeding threshold ${opts.maxTrailingSeconds} s.`,
          lastBeatFrame,
          lastBeatSeconds,
          audioSeconds,
          trailingSeconds,
          maxTrailingSeconds: opts.maxTrailingSeconds
        });
      }
    }

    if (beatFrames.length >= 2) {
      const intervals = new Array(beatFrames.length - 1);
      for (let i = 0; i < beatFrames.length - 1; i++) {
        intervals[i] = beatFrames[i + 1] - beatFrames[i];
      }

      if (uniform) {
        if (intervals[0] <= 0) {
          findings.push({
            level: 'error',
            code: 'BEAT_TIME_NOT_INCREASING',
            message: `Beat 1 (${beatFrames[1]} frames) does not increase after beat 0 (${beatFrames[0]} frames).`,
            index: 1,
            previousFrame: beatFrames[0],
            currentFrame: beatFrames[1],
            previousSeconds: beatFrames[0] / FPS,
            currentSeconds: beatFrames[1] / FPS,
            deltaFrames: intervals[0]
          });
        }
      } else {
        for (let i = 0; i < intervals.length; i++) {
          if (intervals[i] <= 0) {
            findings.push({
              level: 'error',
              code: 'BEAT_TIME_NOT_INCREASING',
              message: `Beat ${i + 1} (${beatFrames[i + 1]} frames) does not increase after beat ${i} (${beatFrames[i]} frames).`,
              index: i + 1,
              previousFrame: beatFrames[i],
              currentFrame: beatFrames[i + 1],
              previousSeconds: beatFrames[i] / FPS,
              currentSeconds: beatFrames[i + 1] / FPS,
              deltaFrames: intervals[i]
            });
          }
        }
      }

      const positiveIntervals = uniform ? [] : intervals.filter(d => d > 0);
      if (positiveIntervals.length >= 2) {
        const medianFrames = median(positiveIntervals);
        const medianSeconds = medianFrames / FPS;
        for (let i = 0; i < intervals.length; i++) {
          const intervalFrames = intervals[i];
          if (intervalFrames <= 0) continue;
          const deviation = Math.abs(intervalFrames - medianFrames) / medianFrames;
          if (deviation > opts.maxIntervalDeviation + EPS) {
            const intervalSeconds = intervalFrames / FPS;
            findings.push({
              level: 'warning',
              code: 'BEAT_INTERVAL_OUTLIER',
              message: `Beat interval ${i} (${intervalFrames} frames / ${intervalSeconds.toFixed(3)} s) deviates ${(deviation * 100).toFixed(1)}% from median (${medianFrames} frames / ${medianSeconds.toFixed(3)} s), exceeding ${(opts.maxIntervalDeviation * 100).toFixed(1)}%.`,
              index: i,
              intervalFrames,
              intervalSeconds,
              medianFrames,
              medianSeconds,
              deviation,
              maxIntervalDeviation: opts.maxIntervalDeviation
            });
          }
        }
      }
    }

    return findings;
  }

  return {
    FPS,
    audioLengthSeconds,
    chartBeatFrames,
    checkSong
  };
});
