/*
 * Bust a Groove 2 (PS1) audio analyzer and dance chart suggester (no DOM, no dependencies).
 *
 * Analyzes mono or stereo Float32Array PCM to find a single constant tempo, first beat,
 * bar downbeat, steadiness, per-beat energy, and rest passages, then suggests a valid
 * SongChart object that fits within the disc slot section limit.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SongAnalyze = api;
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

  const songChart = getSongChart();
  const FPS_NUM = songChart && Number.isInteger(songChart.FPS_NUM) ? songChart.FPS_NUM : 53693175;
  const FPS_DEN = songChart && Number.isInteger(songChart.FPS_DEN) ? songChart.FPS_DEN : 897619;
  const FPS = songChart && typeof songChart.FPS === 'number' ? songChart.FPS : FPS_NUM / FPS_DEN;

  const MIN_DURATION_SECONDS = 30;
  const MAX_S16 = 32767;
  const MAX_BEATS = 416; // SongChart.MAX_BEATS
  const MAX_SECTION_BEATS = 255;
  const DEFAULT_BPM_RANGE = [65, 210];
  const PREFERRED_BPM_MIN = 95;
  const PREFERRED_BPM_MAX = 165;
  const YIELD_INTERVAL_MS = 20;
  const DRIFT_THRESHOLD_SEC = 0.040;

  function nowMs() {
    if (typeof performance === 'object' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function yieldToLoop() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function makeAbortError() {
    const err = new Error('Audio analysis was aborted.');
    err.name = 'AbortError';
    return err;
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) {
      throw makeAbortError();
    }
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function roundTo(v, digits) {
    const f = Math.pow(10, digits);
    return Math.round(v * f) / f;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // Radix-2 Cooley-Tukey FFT with precomputed tables.
  function createFFT(size) {
    const bits = Math.round(Math.log2(size));
    const rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>>= 1;
      }
      rev[i] = y;
    }

    const half = size >>> 1;
    const cosTable = new Float64Array(half);
    const sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size;
      cosTable[i] = Math.cos(angle);
      sinTable[i] = Math.sin(angle);
    }

    const win = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }

    return {
      size,
      rev,
      cosTable,
      sinTable,
      win,
      re: new Float64Array(size),
      im: new Float64Array(size)
    };
  }

  function runFFT(fft) {
    const n = fft.size;
    const re = fft.re;
    const im = fft.im;
    const rev = fft.rev;
    const cosTable = fft.cosTable;
    const sinTable = fft.sinTable;

    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >>> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < halfLen; j++) {
          const k = j * step;
          const c = cosTable[k];
          const s = sinTable[k];
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + halfLen];
          const vIm = im[i + j + halfLen];
          const tRe = vRe * c - vIm * s;
          const tIm = vRe * s + vIm * c;
          re[i + j] = uRe + tRe;
          im[i + j] = uIm + tIm;
          re[i + j + halfLen] = uRe - tRe;
          im[i + j + halfLen] = uIm - tIm;
        }
      }
    }
  }

  function tempoPrior(bpm) {
    if (bpm >= PREFERRED_BPM_MIN && bpm <= PREFERRED_BPM_MAX) return 1.0;
    const dist = bpm < PREFERRED_BPM_MIN
      ? Math.log2(PREFERRED_BPM_MIN / bpm)
      : Math.log2(bpm / PREFERRED_BPM_MAX);
    return Math.exp(-0.5 * (dist / 0.55) * (dist / 0.55));
  }

  function validateAnalyzeInputs(channels, sampleRate, options) {
    if (!Array.isArray(channels) || (channels.length !== 1 && channels.length !== 2)) {
      throw new Error('Audio channels must be an array of 1 or 2 Float32Array buffers.');
    }
    for (let c = 0; c < channels.length; c++) {
      if (!(channels[c] instanceof Float32Array)) {
        throw new Error('Each audio channel must be a Float32Array.');
      }
    }
    if (channels.length === 2 && channels[0].length !== channels[1].length) {
      throw new Error('Stereo audio channels must have the same length.');
    }
    if (!isFiniteNumber(sampleRate) || sampleRate <= 0) {
      throw new Error('Sample rate must be a positive finite number.');
    }
    const opts = options && typeof options === 'object' ? options : {};
    let bpmRange = DEFAULT_BPM_RANGE;
    if (opts.bpmRange !== undefined) {
      if (
        !Array.isArray(opts.bpmRange) ||
        opts.bpmRange.length !== 2 ||
        !isFiniteNumber(opts.bpmRange[0]) ||
        !isFiniteNumber(opts.bpmRange[1]) ||
        opts.bpmRange[0] <= 0 ||
        opts.bpmRange[0] >= opts.bpmRange[1]
      ) {
        throw new Error('bpmRange must be an array of two positive numbers [minBpm, maxBpm] with minBpm < maxBpm.');
      }
      bpmRange = [opts.bpmRange[0], opts.bpmRange[1]];
    }
    const numSamples = channels[0].length;
    const durationSeconds = numSamples / sampleRate;
    if (durationSeconds < MIN_DURATION_SECONDS) {
      throw new Error(`Audio is too short (${durationSeconds.toFixed(1)} s). At least ${MIN_DURATION_SECONDS} seconds is required.`);
    }
    return {
      numSamples,
      durationSeconds,
      onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
      signal: opts.signal || null,
      bpmRange
    };
  }

  // Fold onset curve modulo periodFrames into a phase histogram with sub-frame resolution.
  function foldOnset(onset, periodFrames, startFrame, endFrame) {
    const sub = 4;
    const bins = Math.max(8, Math.round(periodFrames * sub));
    const hist = new Float64Array(bins);
    const counts = new Float64Array(bins);
    for (let f = startFrame; f < endFrame; f++) {
      const v = onset[f];
      const pos = ((f % periodFrames) / periodFrames) * bins;
      const b0 = Math.floor(pos) % bins;
      const b1 = (b0 + 1) % bins;
      const frac = pos - Math.floor(pos);
      hist[b0] += v * (1 - frac);
      hist[b1] += v * frac;
      counts[b0] += 1 - frac;
      counts[b1] += frac;
    }

    // Smooth circularly with a narrow Gaussian kernel (~1.2 frames radius -> ~14 ms).
    const radius = Math.min(Math.floor(bins / 4), sub * 2);
    const sigma = sub * 0.75;
    const kernel = new Float64Array(radius * 2 + 1);
    let kSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const w = Math.exp(-0.5 * (k / sigma) * (k / sigma));
      kernel[k + radius] = w;
      kSum += w;
    }
    for (let k = 0; k < kernel.length; k++) kernel[k] /= kSum;

    const smoothed = new Float64Array(bins);
    let sumAll = 0;
    let maxVal = -1;
    let maxBin = 0;
    for (let i = 0; i < bins; i++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const idx = (i + k + bins) % bins;
        const c = counts[idx];
        acc += (c > 0 ? hist[idx] / c : 0) * kernel[k + radius];
      }
      smoothed[i] = acc;
      sumAll += acc;
      if (acc > maxVal) {
        maxVal = acc;
        maxBin = i;
      }
    }

    // Parabolic refinement around peak bin.
    const prev = smoothed[(maxBin - 1 + bins) % bins];
    const curr = smoothed[maxBin];
    const next = smoothed[(maxBin + 1) % bins];
    const denom = prev - 2 * curr + next;
    let delta = 0;
    if (denom < -1e-12) {
      delta = clamp(0.5 * (prev - next) / denom, -0.5, 0.5);
    }
    const peakPos = (maxBin + delta + bins) % bins;
    const phaseFrames = (peakPos / bins) * periodFrames;
    const meanVal = sumAll / bins;
    const halfBin = Math.round((peakPos + bins / 2) % bins);
    const halfVal = smoothed[halfBin];
    const t1Val = smoothed[Math.round((peakPos + bins / 3) % bins)];
    const t2Val = smoothed[Math.round((peakPos + (2 * bins) / 3) % bins)];
    const q1Val = smoothed[Math.round((peakPos + bins / 4) % bins)];
    const q3Val = smoothed[Math.round((peakPos + (3 * bins) / 4) % bins)];
    const contrast = meanVal > 1e-12 ? maxVal / meanVal : 1;

    return {
      phaseFrames,
      peak: maxVal,
      mean: meanVal,
      halfPeak: halfVal,
      thirdPeak: 0.5 * (t1Val + t2Val),
      thirdMin: Math.min(t1Val, t2Val),
      quarterPeak: 0.5 * (q1Val + q3Val),
      quarterMin: Math.min(q1Val, q3Val),
      contrast
    };
  }

  // Refine beat phase using fine time-domain onset envelope around coarse phase.
  function refinePhaseFromEnvelope(env, envHopSec, bpm, coarsePhaseSec, startSec, endSec) {
    if (!env || !env.length) return coarsePhaseSec;
    const periodSec = 60 / bpm;
    const windowSec = Math.min(0.015, periodSec * 0.10);
    const stepSec = envHopSec;
    const halfSteps = Math.max(2, Math.round(windowSec / stepSec));
    const scores = new Float64Array(halfSteps * 2 + 1);

    const kStart = Math.max(0, Math.ceil((startSec - coarsePhaseSec) / periodSec));
    const kEnd = Math.floor((endSec - coarsePhaseSec) / periodSec);
    if (kEnd <= kStart) return coarsePhaseSec;

    let bestScore = -1;
    let bestIdx = halfSteps;
    for (let s = -halfSteps; s <= halfSteps; s++) {
      const shift = s * stepSec;
      let acc = 0;
      let count = 0;
      for (let k = kStart; k <= kEnd; k++) {
        const t = coarsePhaseSec + k * periodSec + shift;
        const f = t / envHopSec;
        const i0 = Math.floor(f);
        if (i0 >= 0 && i0 + 1 < env.length) {
          const frac = f - i0;
          acc += env[i0] * (1 - frac) + env[i0 + 1] * frac;
          count++;
        }
      }
      const val = count > 0 ? acc / count : 0;
      scores[s + halfSteps] = val;
      if (val > bestScore) {
        bestScore = val;
        bestIdx = s + halfSteps;
      }
    }

    // Also look for the earliest rising edge just before the peak (attack start vs energy peak).
    // For percussive hits, env is already positive energy-rise (half-wave rectified derivative),
    // so its peak aligns tightly with the transient attack.
    let refinedIdx = bestIdx;
    if (bestIdx > 0 && bestIdx + 1 < scores.length) {
      const prev = scores[bestIdx - 1];
      const curr = scores[bestIdx];
      const next = scores[bestIdx + 1];
      const denom = prev - 2 * curr + next;
      if (denom < -1e-12) {
        refinedIdx = bestIdx + clamp(0.5 * (prev - next) / denom, -0.5, 0.5);
      }
    }
    const shiftSec = (refinedIdx - halfSteps) * stepSec;
    let phase = (coarsePhaseSec + shiftSec) % periodSec;
    if (phase < 0) phase += periodSec;
    return phase;
  }

  function findActiveRange(energy) {
    const n = energy.length;
    if (n === 0) return { startFrame: 0, endFrame: 0, medianEnergy: 0 };
    const nonZero = [];
    for (let i = 0; i < n; i++) {
      if (energy[i] > 1e-6) nonZero.push(energy[i]);
    }
    if (nonZero.length === 0) return { startFrame: 0, endFrame: 0, medianEnergy: 0 };
    const med = median(nonZero);
    const thresh = Math.max(med * 0.03, 1e-4);
    let startFrame = 0;
    while (startFrame < n && energy[startFrame] < thresh) startFrame++;
    let endFrame = n;
    while (endFrame > startFrame && energy[endFrame - 1] < thresh) endFrame--;
    return { startFrame, endFrame, medianEnergy: med };
  }

  function buildBeatGrid(data, bpm, knownPhaseFrames) {
    const {
      hopSec,
      frameCenterOffsetSec,
      onset,
      energy,
      low,
      envOnset,
      envHopSec,
      durationSeconds,
      activeStartFrame,
      activeEndFrame,
      medianEnergy
    } = data;

    const periodSec = 60 / bpm;
    const periodFrames = periodSec / hopSec;

    let phaseFrames = knownPhaseFrames;
    const fold = foldOnset(onset, periodFrames, activeStartFrame, activeEndFrame);
    if (!isFiniteNumber(phaseFrames)) {
      phaseFrames = fold.phaseFrames;
    }

    // Choose between on-beat and off-beat (half-period) phase using low-frequency (kick)
    // energy folded over a 4-beat bar (8 half-beat slots). Looking at the strongest single
    // slot in the bar keeps syncopated grooves anchored to the downbeat kick even when
    // off-beat hits or loud hi-hats pull the 1-beat onset average to the half-beat.
    if (fold.peak > 1e-12 && fold.halfPeak >= fold.peak * 0.20) {
      const slotLow = new Float64Array(8);
      const slotCount = new Float64Array(8);
      const halfPeriodFrames = periodFrames * 0.5;
      const winFrames = periodFrames * 0.25;
      let slotIdx = 0;
      for (let t = phaseFrames; t < activeEndFrame; t += halfPeriodFrames) {
        const i0 = Math.floor(t);
        if (i0 >= activeStartFrame && i0 < low.length) {
          const i1 = Math.min(low.length, Math.ceil(t + winFrames));
          let sum = 0;
          for (let k = i0; k < i1; k++) sum += low[k];
          const s = slotIdx & 7;
          slotLow[s] += sum / Math.max(1, i1 - i0);
          slotCount[s]++;
        }
        slotIdx++;
      }
      for (let s = 0; s < 8; s++) {
        if (slotCount[s] > 0) slotLow[s] /= slotCount[s];
      }
      const maxEven = Math.max(slotLow[0], slotLow[2], slotLow[4], slotLow[6]);
      const maxOdd = Math.max(slotLow[1], slotLow[3], slotLow[5], slotLow[7]);
      if (maxOdd > maxEven) {
        phaseFrames = (phaseFrames + halfPeriodFrames) % periodFrames;
      }
    }

    // Map STFT frame index to seconds.
    let coarsePhaseSec = (phaseFrames * hopSec + frameCenterOffsetSec) % periodSec;
    if (coarsePhaseSec < 0) coarsePhaseSec += periodSec;

    const activeStartSec = activeStartFrame * hopSec;
    const activeEndSec = activeEndFrame * hopSec;
    const phaseSec = refinePhaseFromEnvelope(
      envOnset,
      envHopSec,
      bpm,
      coarsePhaseSec,
      activeStartSec,
      activeEndSec
    );

    // Estimate typical beat onset and peak energy so leading silence or steady noise lead-in is skipped.
    const sampleOnsets = [];
    const samplePeaks = [];
    for (let t = phaseSec; t < durationSeconds; t += periodSec) {
      const o0 = clamp(Math.floor((t - 0.035 - frameCenterOffsetSec) / hopSec), 0, onset.length - 1);
      const o1 = clamp(Math.ceil((t + 0.035 - frameCenterOffsetSec) / hopSec), o0 + 1, onset.length);
      let oMax = 0;
      for (let f = o0; f < o1; f++) {
        if (onset[f] > oMax) oMax = onset[f];
      }
      if (oMax > 0) sampleOnsets.push(oMax);

      const e0 = clamp(Math.floor((t - 0.02 - frameCenterOffsetSec) / hopSec), 0, energy.length - 1);
      const e1 = clamp(Math.ceil((t + periodSec * 0.45 - frameCenterOffsetSec) / hopSec), e0 + 1, energy.length);
      let eMax = 0;
      for (let f = e0; f < e1; f++) {
        if (energy[f] > eMax) eMax = energy[f];
      }
      if (eMax > 1e-5) samplePeaks.push(eMax);
    }
    const medianBeatOnset = sampleOnsets.length > 0 ? median(sampleOnsets) : 0;
    const medianBeatPeak = samplePeaks.length > 0 ? median(samplePeaks) : medianEnergy;
    const onsetThresh = medianBeatOnset * 0.22;
    const energyThresh = Math.max(medianBeatPeak * 0.25, 1e-4);
    const silenceFloor = Math.max(medianBeatPeak * 0.05, 1e-4);

    // Advance along the beat grid past any leading silence or noise-only lead-in.
    let firstBeatSeconds = phaseSec;
    while (firstBeatSeconds + periodSec < durationSeconds) {
      const fStart = Math.max(0, Math.floor((firstBeatSeconds - 0.02 - frameCenterOffsetSec) / hopSec));
      const fEnd = Math.min(energy.length, Math.ceil((firstBeatSeconds + periodSec * 0.45 - frameCenterOffsetSec) / hopSec));
      let maxE = 0;
      for (let f = fStart; f < fEnd; f++) {
        if (energy[f] > maxE) maxE = energy[f];
      }
      const o0 = clamp(Math.floor((firstBeatSeconds - 0.035 - frameCenterOffsetSec) / hopSec), 0, onset.length - 1);
      const o1 = clamp(Math.ceil((firstBeatSeconds + 0.035 - frameCenterOffsetSec) / hopSec), o0 + 1, onset.length);
      let maxO = 0;
      for (let f = o0; f < o1; f++) {
        if (onset[f] > maxO) maxO = onset[f];
      }
      if (maxE >= energyThresh || (maxE >= silenceFloor && maxO >= onsetThresh)) break;
      firstBeatSeconds += periodSec;
    }
    if (firstBeatSeconds >= durationSeconds) {
      firstBeatSeconds = phaseSec;
    }

    // Extract per-beat metrics across the song from firstBeatSeconds to durationSeconds.
    const beats = [];
    const numBeats = Math.floor((durationSeconds - firstBeatSeconds) / periodSec);
    for (let i = 0; i < numBeats; i++) {
      const t = firstBeatSeconds + i * periodSec;
      const tNext = t + periodSec;

      const f0 = clamp(Math.floor((t - frameCenterOffsetSec) / hopSec), 0, energy.length - 1);
      const f1 = clamp(Math.ceil((tNext - frameCenterOffsetSec) / hopSec), f0 + 1, energy.length);
      let eSum = 0;
      for (let f = f0; f < f1; f++) eSum += energy[f];
      const beatEnergy = eSum / Math.max(1, f1 - f0);

      // Low-frequency energy concentrated around the beat attack (captures kick/bass on downbeats).
      const l0 = clamp(Math.floor((t - 0.03 - frameCenterOffsetSec) / hopSec), 0, low.length - 1);
      const l1 = clamp(Math.ceil((t + periodSec * 0.35 - frameCenterOffsetSec) / hopSec), l0 + 1, low.length);
      let lSum = 0;
      for (let f = l0; f < l1; f++) lSum += low[f];
      const beatLow = lSum / Math.max(1, l1 - l0);

      // Local onset peak near the beat.
      const o0 = clamp(Math.floor((t - 0.035 - frameCenterOffsetSec) / hopSec), 0, onset.length - 1);
      const o1 = clamp(Math.ceil((t + 0.035 - frameCenterOffsetSec) / hopSec), o0 + 1, onset.length);
      let oMax = 0;
      for (let f = o0; f < o1; f++) {
        if (onset[f] > oMax) oMax = onset[f];
      }

      beats.push({
        seconds: roundTo(t, 6),
        energy: beatEnergy,
        low: beatLow,
        onset: oMax
      });
    }

    // Downbeat phase (0..3) combining low-frequency kick energy on the beat with
    // 4-beat boundary novelty (energy and low-frequency changes across bar lines).
    const phaseLow = [0, 0, 0, 0];
    const phaseNov = [0, 0, 0, 0];
    const phaseCount = [0, 0, 0, 0];
    for (let i = 0; i < beats.length; i++) {
      const p = i & 3;
      phaseLow[p] += beats[i].low;
      if (i >= 4 && i + 4 <= beats.length) {
        let ePrev = 0;
        let eNext = 0;
        let lPrev = 0;
        let lNext = 0;
        for (let k = 1; k <= 4; k++) {
          ePrev += beats[i - k].energy;
          lPrev += beats[i - k].low;
        }
        for (let k = 0; k < 4; k++) {
          eNext += beats[i + k].energy;
          lNext += beats[i + k].low;
        }
        phaseNov[p] += Math.abs(eNext - ePrev) + 2 * Math.abs(lNext - lPrev);
      }
      phaseCount[p]++;
    }
    const avgLow = [0, 0, 0, 0];
    const avgNov = [0, 0, 0, 0];
    let maxLow = 0;
    let maxNov = 0;
    for (let p = 0; p < 4; p++) {
      avgLow[p] = phaseCount[p] > 0 ? phaseLow[p] / phaseCount[p] : 0;
      avgNov[p] = phaseCount[p] > 0 ? phaseNov[p] / phaseCount[p] : 0;
      if (avgLow[p] > maxLow) maxLow = avgLow[p];
      if (avgNov[p] > maxNov) maxNov = avgNov[p];
    }
    let downbeatPhase = 0;
    let bestBarScore = -1;
    for (let p = 0; p < 4; p++) {
      const lowNorm = maxLow > 0 ? avgLow[p] / maxLow : 0;
      const novNorm = maxNov > 0 ? avgNov[p] / maxNov : 0;
      const barScore = lowNorm + novNorm;
      if (barScore > bestBarScore) {
        bestBarScore = barScore;
        downbeatPhase = p;
      }
    }

    // Steadiness check: compare beat phase in the first half vs second half (and last quarter).
    const steady = checkSteadiness(onset, periodFrames, hopSec, activeStartFrame, activeEndFrame);

    // Confidence in 0..1 from grid contrast.
    const confidence = roundTo(clamp((fold.contrast - 1.1) / 2.8, 0, 1), 4);

    // Rests from beats.
    const rests = findRests(beats, { minBeats: 4 });

    return {
      firstBeatSeconds: roundTo(firstBeatSeconds, 6),
      downbeatPhase,
      steady,
      confidence,
      beats,
      rests,
      gridScore: fold.peak
    };
  }

  function signedPhaseDiffSec(phaseA, phaseB, periodFrames, hopSec) {
    let diff = phaseA - phaseB;
    const half = periodFrames * 0.5;
    while (diff > half) diff -= periodFrames;
    while (diff < -half) diff += periodFrames;
    return diff * hopSec;
  }

  function checkSteadiness(onset, periodFrames, hopSec, startFrame, endFrame) {
    const span = endFrame - startFrame;
    if (span < periodFrames * 16) return true;

    const mid = startFrame + Math.floor(span * 0.5);
    const q3 = startFrame + Math.floor(span * 0.75);

    const fFirst = foldOnset(onset, periodFrames, startFrame, mid);
    const fSecond = foldOnset(onset, periodFrames, mid, endFrame);
    const fLastQ = foldOnset(onset, periodFrames, q3, endFrame);

    // Only judge drift on segments with meaningful rhythmic activity (measured by onset mean,
    // not grid peak, because a large tempo jump smears the peak across all phase bins).
    const minMean = fFirst.mean * 0.25;
    const minContrast = Math.min(1.6, fFirst.contrast * 0.5);
    if (fSecond.mean >= minMean) {
      if (fSecond.contrast < minContrast) return false;
      const diffHalf = Math.abs(signedPhaseDiffSec(fSecond.phaseFrames, fFirst.phaseFrames, periodFrames, hopSec));
      if (diffHalf > DRIFT_THRESHOLD_SEC) return false;
    }
    if (fLastQ.mean >= minMean) {
      if (fLastQ.contrast < minContrast) return false;
      const diffLastQ = Math.abs(signedPhaseDiffSec(fLastQ.phaseFrames, fFirst.phaseFrames, periodFrames, hopSec));
      if (diffLastQ > DRIFT_THRESHOLD_SEC) return false;
    }

    // Also check if second half has a noticeably different optimal tempo than first half.
    const bpmMid = 60 / (periodFrames * hopSec);
    const deltaBpm = 0.6;
    const pFast = 60 / ((bpmMid + deltaBpm) * hopSec);
    const pSlow = 60 / ((bpmMid - deltaBpm) * hopSec);
    const fSecondFast = foldOnset(onset, pFast, mid, endFrame);
    const fSecondSlow = foldOnset(onset, pSlow, mid, endFrame);
    if (fSecond.mean >= minMean) {
      const bestAlt = Math.max(fSecondFast.peak, fSecondSlow.peak);
      if (bestAlt > fSecond.peak * 1.15) {
        return false;
      }
    }

    return true;
  }

  function buildAlternatives(data, chosenBpm, chosenScore, extraCandidates) {
    const { hopSec, onset, activeStartFrame, activeEndFrame } = data;
    const norm = chosenScore > 1e-12 ? chosenScore : 1;

    function scoreFor(bpm) {
      const p = 60 / (bpm * hopSec);
      if (p < 4 || p > (activeEndFrame - activeStartFrame) / 4) return 0;
      const f = foldOnset(onset, p, activeStartFrame, activeEndFrame);
      return roundTo(clamp(f.peak / norm, 0, 1), 4);
    }

    const halfBpm = roundTo(chosenBpm / 2, 2);
    const doubleBpm = roundTo(chosenBpm * 2, 2);
    const alts = [
      { bpm: halfBpm, score: scoreFor(halfBpm), relation: 'half' },
      { bpm: doubleBpm, score: scoreFor(doubleBpm), relation: 'double' }
    ];

    if (Array.isArray(extraCandidates)) {
      for (let i = 0; i < extraCandidates.length && alts.length < 4; i++) {
        const cand = extraCandidates[i];
        if (
          Math.abs(cand.bpm - chosenBpm) < 2 ||
          Math.abs(cand.bpm - halfBpm) < 2 ||
          Math.abs(cand.bpm - doubleBpm) < 2
        ) {
          continue;
        }
        alts.push({
          bpm: roundTo(cand.bpm, 2),
          score: roundTo(clamp(cand.score / norm, 0, 1), 4),
          relation: 'other'
        });
      }
    }

    return alts;
  }

  function attachInternalData(result, data) {
    Object.defineProperty(result, '_data', {
      value: data,
      enumerable: false,
      configurable: false,
      writable: false
    });
    return result;
  }

  async function analyze(channels, sampleRate, options) {
    const { numSamples, durationSeconds, onProgress, signal, bpmRange } = validateAnalyzeInputs(
      channels,
      sampleRate,
      options
    );
    checkAbort(signal);

    let lastYield = nowMs();
    async function maybeYield(progress) {
      checkAbort(signal);
      if (nowMs() - lastYield >= YIELD_INTERVAL_MS) {
        if (onProgress) onProgress(clamp(progress, 0, 1));
        await yieldToLoop();
        checkAbort(signal);
        lastYield = nowMs();
      }
    }

    // 1. Mix to mono and check for silence.
    const mono = new Float32Array(numSamples);
    const ch0 = channels[0];
    const ch1 = channels.length === 2 ? channels[1] : null;
    let peakAmp = 0;
    let sumSq = 0;
    const mixChunk = 65536;
    for (let i = 0; i < numSamples; i += mixChunk) {
      const end = Math.min(numSamples, i + mixChunk);
      if (ch1) {
        for (let j = i; j < end; j++) {
          const s = 0.5 * (ch0[j] + ch1[j]);
          mono[j] = s;
          const a = s < 0 ? -s : s;
          if (a > peakAmp) peakAmp = a;
          sumSq += s * s;
        }
      } else {
        for (let j = i; j < end; j++) {
          const s = ch0[j];
          mono[j] = s;
          const a = s < 0 ? -s : s;
          if (a > peakAmp) peakAmp = a;
          sumSq += s * s;
        }
      }
      await maybeYield(0.15 * (end / numSamples));
    }

    if (!Number.isFinite(sumSq)) {
      throw new Error('Audio contains invalid (NaN or infinite) samples.');
    }
    const totalRms = Math.sqrt(sumSq / numSamples);
    if (peakAmp < 1e-4 || totalRms < 1e-5) {
      throw new Error('Audio is silent or too quiet to analyze.');
    }

    // 2. Compute fine time-domain onset envelope (~2 ms hop) for sub-frame phase refinement.
    const envHop = Math.max(16, Math.round(sampleRate * 0.002));
    const envHopSec = envHop / sampleRate;
    const numEnvFrames = Math.floor(numSamples / envHop);
    const envOnset = new Float32Array(numEnvFrames);
    let prevEnvRms = 0;
    for (let e = 0; e < numEnvFrames; e++) {
      const start = e * envHop;
      let s2 = 0;
      for (let j = 0; j < envHop; j++) {
        const v = mono[start + j];
        s2 += v * v;
      }
      const rms = Math.sqrt(s2 / envHop);
      const diff = rms - prevEnvRms;
      envOnset[e] = diff > 0 ? Math.log1p(diff * 20) : 0;
      prevEnvRms = rms;
      if ((e & 4095) === 0) {
        await maybeYield(0.15 + 0.1 * (e / numEnvFrames));
      }
    }

    // 3. STFT spectral flux + band energies.
    const fftSize = sampleRate <= 24000 ? 512 : sampleRate <= 50000 ? 1024 : 2048;
    const hopSize = fftSize >>> 1;
    const hopSec = hopSize / sampleRate;
    const frameCenterOffsetSec = (fftSize * 0.5) / sampleRate;
    const numFrames = Math.max(0, Math.floor((numSamples - fftSize) / hopSize) + 1);
    const fft = createFFT(fftSize);
    const halfBins = fftSize >>> 1;

    const binHz = sampleRate / fftSize;
    const lowStart = Math.max(1, Math.floor(30 / binHz));
    const lowEnd = Math.min(halfBins, Math.ceil(180 / binHz));
    const midEnd = Math.min(halfBins, Math.ceil(2500 / binHz));
    const highEnd = Math.min(halfBins, Math.ceil(11000 / binHz));

    const lowCount = Math.max(1, lowEnd - lowStart + 1);
    const midCount = Math.max(1, midEnd - lowEnd);
    const highCount = Math.max(1, highEnd - midEnd);

    const prevLogMag = new Float64Array(halfBins + 1);
    const rawFlux = new Float64Array(numFrames);
    const energy = new Float32Array(numFrames);
    const low = new Float32Array(numFrames);

    for (let f = 0; f < numFrames; f++) {
      const offset = f * hopSize;
      const re = fft.re;
      const im = fft.im;
      const win = fft.win;
      let frameSq = 0;
      for (let i = 0; i < fftSize; i++) {
        const s = mono[offset + i];
        frameSq += s * s;
        re[i] = s * win[i];
        im[i] = 0;
      }
      energy[f] = Math.sqrt(frameSq / fftSize);

      runFFT(fft);

      let lowFlux = 0;
      let midFlux = 0;
      let highFlux = 0;
      let lowSq = 0;
      for (let k = 1; k <= highEnd; k++) {
        const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        if (k >= lowStart && k <= lowEnd) {
          lowSq += mag * mag;
        }
        const logMag = Math.log1p(mag * 10);
        const diff = logMag - prevLogMag[k];
        prevLogMag[k] = logMag;
        if (diff > 0) {
          if (k <= lowEnd) lowFlux += diff;
          else if (k <= midEnd) midFlux += diff;
          else highFlux += diff;
        }
      }
      // Normalize each band by its bin count so kicks (few bins) and snares (many bins) balance evenly,
      // while high-frequency off-beat hi-hats carry less weight.
      rawFlux[f] = 1.6 * (lowFlux / lowCount) + 1.1 * (midFlux / midCount) + 0.35 * (highFlux / highCount);
      low[f] = Math.sqrt(lowSq) / fftSize;

      if ((f & 127) === 0) {
        await maybeYield(0.25 + 0.45 * (f / Math.max(1, numFrames)));
      }
    }

    // Adaptive local mean subtraction to suppress steady noise floor.
    const onset = new Float32Array(numFrames);
    const halfWin = Math.max(4, Math.round(0.2 / hopSec));
    const prefix = new Float64Array(numFrames + 1);
    for (let f = 0; f < numFrames; f++) {
      prefix[f + 1] = prefix[f] + rawFlux[f];
    }
    for (let f = 0; f < numFrames; f++) {
      const a = Math.max(0, f - halfWin);
      const b = Math.min(numFrames, f + halfWin + 1);
      const localMean = (prefix[b] - prefix[a]) / (b - a);
      const val = rawFlux[f] - localMean;
      onset[f] = val > 0 ? val : 0;
    }

    const { startFrame: activeStartFrame, endFrame: activeEndFrame, medianEnergy } = findActiveRange(energy);
    const activeLen = activeEndFrame - activeStartFrame;
    if (activeLen < 32) {
      throw new Error('Audio is silent or too quiet to analyze.');
    }

    await maybeYield(0.72);

    // 4. Autocorrelation of onset strength for coarse tempo candidates.
    const minBpm = bpmRange[0];
    const maxBpm = bpmRange[1];
    const minLag = Math.max(4, Math.floor(60 / (maxBpm * hopSec)));
    const maxLag = Math.min(Math.floor(activeLen / 4), Math.ceil(60 / (minBpm * hopSec)));
    const acf = new Float64Array(maxLag + 2);

    let onsetMean = 0;
    for (let f = activeStartFrame; f < activeEndFrame; f++) onsetMean += onset[f];
    onsetMean /= activeLen;

    const centered = new Float32Array(activeLen);
    let energySum = 0;
    for (let i = 0; i < activeLen; i++) {
      const v = onset[activeStartFrame + i] - onsetMean;
      centered[i] = v;
      energySum += v * v;
    }

    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0;
      const limit = activeLen - lag;
      for (let i = 0; i < limit; i++) {
        acc += centered[i] * centered[i + lag];
      }
      acf[lag] = energySum > 1e-12 ? acc / energySum : 0;
      if ((lag & 15) === 0) {
        await maybeYield(0.72 + 0.1 * ((lag - minLag) / Math.max(1, maxLag - minLag)));
      }
    }

    // Score autocorrelation lags with mild tempo prior.
    const peaks = [];
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1] && acf[lag] > 0) {
        // Parabolic interpolation of lag.
        const denom = acf[lag - 1] - 2 * acf[lag] + acf[lag + 1];
        const delta = denom < -1e-12 ? clamp(0.5 * (acf[lag - 1] - acf[lag + 1]) / denom, -0.5, 0.5) : 0;
        const refinedLag = lag + delta;
        const bpm = 60 / (refinedLag * hopSec);
        if (bpm >= minBpm && bpm <= maxBpm) {
          peaks.push({
            bpm,
            acfScore: acf[lag] * tempoPrior(bpm)
          });
        }
      }
    }
    peaks.sort((a, b) => b.acfScore - a.acfScore);

    // Build candidate list: top peaks plus their half/double if inside bpmRange.
    const candidateBpms = [];
    function addCandidate(b) {
      if (b < minBpm || b > maxBpm) return;
      for (let i = 0; i < candidateBpms.length; i++) {
        if (Math.abs(candidateBpms[i] - b) < 1.5) return;
      }
      candidateBpms.push(b);
    }
    for (let i = 0; i < Math.min(5, peaks.length); i++) {
      addCandidate(peaks[i].bpm);
      addCandidate(peaks[i].bpm * 2);
      addCandidate(peaks[i].bpm * 0.5);
    }
    if (candidateBpms.length === 0) {
      addCandidate(clamp(120, minBpm, maxBpm));
    }

    // 5. Refine each candidate tempo to < 0.01 BPM accuracy via whole-song constant beat grid fit.
    const refinedCandidates = [];
    async function refineCandidate(baseBpm, progressFrac) {
      let bestBpm = baseBpm;
      let bestFold = null;
      let bestObj = -1;

      const stages = [
        { span: 2.5, step: 0.2 },
        { span: 0.3, step: 0.02 },
        { span: 0.03, step: 0.002 }
      ];

      for (let st = 0; st < stages.length; st++) {
        const { span, step } = stages[st];
        const lo = Math.max(minBpm, bestBpm - span);
        const hi = Math.min(maxBpm, bestBpm + span);
        let stepIdx = 0;
        for (let b = lo; b <= hi + step * 0.5; b += step) {
          const p = 60 / (b * hopSec);
          const f = foldOnset(onset, p, activeStartFrame, activeEndFrame);
          const obj = f.peak;
          if (obj > bestObj) {
            bestObj = obj;
            bestBpm = b;
            bestFold = f;
          }
          if ((++stepIdx & 3) === 0) {
            await maybeYield(progressFrac);
          }
        }
        await maybeYield(progressFrac);
      }

      if (!bestFold) return null;
      const halfRatio = bestFold.peak > 1e-12 ? bestFold.halfPeak / bestFold.peak : 0;
      const thirdMinRatio = bestFold.peak > 1e-12 ? bestFold.thirdMin / bestFold.peak : 0;
      const quarterMinRatio = bestFold.peak > 1e-12 ? bestFold.quarterMin / bestFold.peak : 0;
      return {
        bpm: bestBpm,
        peak: bestFold.peak,
        phaseFrames: bestFold.phaseFrames,
        halfRatio,
        thirdMinRatio,
        quarterMinRatio,
        score: bestFold.peak * tempoPrior(bestBpm)
      };
    }

    for (let c = 0; c < candidateBpms.length; c++) {
      const ref = await refineCandidate(
        candidateBpms[c],
        0.82 + 0.12 * (c / candidateBpms.length)
      );
      if (ref) refinedCandidates.push(ref);
    }

    // Ensure harmonically related tempos (1/2, 2/3, 3/4, 4/3, 3/2, 2) of the leading candidate
    // are always considered before resolving metrical ambiguity.
    refinedCandidates.sort((a, b) => b.score - a.score);
    const seedBpm = refinedCandidates[0].bpm;
    const harmonicMultipliers = [0.5, 2 / 3, 0.75, 4 / 3, 1.5, 2];
    for (let m = 0; m < harmonicMultipliers.length; m++) {
      const targetBpm = seedBpm * harmonicMultipliers[m];
      if (targetBpm < minBpm || targetBpm > maxBpm) continue;
      if (refinedCandidates.some((rc) => Math.abs(rc.bpm - targetBpm) < 1.5)) continue;
      const ref = await refineCandidate(targetBpm, 0.94 + 0.03 * (m / harmonicMultipliers.length));
      if (ref) refinedCandidates.push(ref);
    }

    // Pairwise harmonic selection: do not penalize a candidate globally against unrelated tempos.
    // Instead, prefer a faster tempo over its 1/2, 2/3, or 3/4 subharmonic only when the slower
    // grid shows strong hits at its own 1/2, 1/3+2/3, or 1/4+3/4 subdivisions and the faster
    // grid fits comparably well across the whole song.
    refinedCandidates.sort((a, b) => b.score - a.score);
    let winner = refinedCandidates[0];

    function findNear(targetBpm) {
      let best = null;
      let bestDiff = 2.0;
      for (let i = 0; i < refinedCandidates.length; i++) {
        const cand = refinedCandidates[i];
        const diff = Math.abs(cand.bpm - targetBpm);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = cand;
        }
      }
      return best;
    }

    function isSteadyCandidate(cand) {
      return checkSteadiness(onset, 60 / (cand.bpm * hopSec), hopSec, activeStartFrame, activeEndFrame);
    }

    for (let iter = 0; iter < 3; iter++) {
      let promoted = null;
      const candDouble = findNear(winner.bpm * 2);
      if (candDouble && winner.halfRatio > 0.50) {
        const halfPenalty = 1 - 0.30 * Math.min(1, (winner.halfRatio - 0.50) / 0.50);
        if (candDouble.score >= winner.score * halfPenalty) {
          promoted = candDouble;
        }
      }
      if (!promoted) {
        const candThreeHalves = findNear(winner.bpm * 1.5);
        if (
          candThreeHalves &&
          winner.thirdMinRatio >= 0.55 &&
          candThreeHalves.peak >= winner.peak * 0.90
        ) {
          const wSteady = isSteadyCandidate(winner);
          const fSteady = isSteadyCandidate(candThreeHalves);
          if (fSteady || !wSteady) {
            promoted = candThreeHalves;
          }
        }
      }
      if (!promoted) {
        const candFourThirds = findNear(winner.bpm * (4 / 3));
        if (
          candFourThirds &&
          winner.quarterMinRatio >= 0.55 &&
          candFourThirds.peak >= winner.peak * 0.90
        ) {
          const wSteady = isSteadyCandidate(winner);
          const fSteady = isSteadyCandidate(candFourThirds);
          if (fSteady || !wSteady) {
            promoted = candFourThirds;
          }
        }
      }
      if (!promoted) break;
      winner = promoted;
    }

    // Reorder alternatives so the chosen winner is excluded and remaining candidates stay score-ordered.
    const restCandidates = refinedCandidates.filter((c) => c !== winner);
    const finalBpm = roundTo(winner.bpm, 3);

    const data = {
      hopSec,
      frameCenterOffsetSec,
      onset,
      energy,
      low,
      envOnset,
      envHopSec,
      durationSeconds,
      activeStartFrame,
      activeEndFrame,
      medianEnergy,
      bpmRange
    };

    const grid = buildBeatGrid(data, finalBpm, winner.phaseFrames);
    const alternatives = buildAlternatives(data, finalBpm, winner.peak, restCandidates);

    if (onProgress) onProgress(1);

    const result = {
      bpm: finalBpm,
      confidence: grid.confidence,
      alternatives,
      firstBeatSeconds: grid.firstBeatSeconds,
      downbeatPhase: grid.downbeatPhase,
      steady: grid.steady,
      beats: grid.beats,
      rests: grid.rests
    };
    return attachInternalData(result, data);
  }

  function retime(analysis, bpm) {
    if (!analysis || typeof analysis !== 'object' || !analysis._data) {
      throw new Error('retime requires an analysis object returned by analyze.');
    }
    if (!isFiniteNumber(bpm) || bpm <= 10 || bpm > 400) {
      throw new Error('Tempo BPM must be a finite number between 10 and 400.');
    }
    const cleanBpm = roundTo(bpm, 3);
    const data = analysis._data;
    const grid = buildBeatGrid(data, cleanBpm, null);
    const alternatives = buildAlternatives(data, cleanBpm, grid.gridScore, null);
    const result = {
      bpm: cleanBpm,
      confidence: grid.confidence,
      alternatives,
      firstBeatSeconds: grid.firstBeatSeconds,
      downbeatPhase: grid.downbeatPhase,
      steady: grid.steady,
      beats: grid.beats,
      rests: grid.rests
    };
    return attachInternalData(result, data);
  }

  function findRests(beats, options) {
    if (!Array.isArray(beats)) {
      throw new Error('beats must be an array of beat objects.');
    }
    const opts = options && typeof options === 'object' ? options : {};
    const minBeats = opts.minBeats === undefined ? 4 : opts.minBeats;
    if (!Number.isInteger(minBeats) || minBeats < 1) {
      throw new Error('minBeats must be a positive integer.');
    }
    if (beats.length < 4) return [];

    const energies = new Array(beats.length);
    for (let i = 0; i < beats.length; i++) {
      const e = beats[i] && isFiniteNumber(beats[i].energy) ? beats[i].energy : 0;
      energies[i] = e;
    }
    const med = median(energies);
    if (med <= 0) return [];

    const barThreshold = med * 0.30;
    const numBars = Math.floor(beats.length / 4);
    const isRestBar = new Uint8Array(numBars);
    for (let b = 0; b < numBars; b++) {
      const base = b * 4;
      const barMean = (energies[base] + energies[base + 1] + energies[base + 2] + energies[base + 3]) * 0.25;
      if (barMean < barThreshold) {
        isRestBar[b] = 1;
      }
    }

    const minBars = Math.ceil(minBeats / 4);
    const rests = [];
    let b = 0;
    while (b < numBars) {
      if (!isRestBar[b]) {
        b++;
        continue;
      }
      const startBar = b;
      while (b < numBars && isRestBar[b]) b++;
      const barCount = b - startBar;
      if (barCount >= minBars) {
        rests.push({
          startBeat: startBar * 4,
          beats: barCount * 4
        });
      }
    }
    return rests;
  }

  function computeChangeScores(beats, totalBeats) {
    const scores = new Float64Array(totalBeats + 1);
    if (!Array.isArray(beats) || beats.length < 8) return scores;

    const energies = beats.map((b) => (b && isFiniteNumber(b.energy) ? b.energy : 0));
    const medEnergy = Math.max(median(energies), 1e-6);
    const onsets = beats.map((b) => (b && isFiniteNumber(b.onset) ? b.onset : 0));
    const medOnset = Math.max(median(onsets), 1e-6);

    function windowStats(start, end) {
      const a = clamp(start, 0, beats.length);
      const b = clamp(end, a, beats.length);
      if (b <= a) return { e: 0, lowRatio: 0, o: 0 };
      let eSum = 0;
      let lSum = 0;
      let oSum = 0;
      for (let i = a; i < b; i++) {
        const beat = beats[i] || {};
        const e = isFiniteNumber(beat.energy) ? beat.energy : 0;
        const l = isFiniteNumber(beat.low) ? beat.low : 0;
        const o = isFiniteNumber(beat.onset) ? beat.onset : 0;
        eSum += e;
        lSum += l;
        oSum += o;
      }
      const len = b - a;
      const eMean = eSum / len;
      const lMean = lSum / len;
      return {
        e: eMean,
        lowRatio: lMean / (eMean + 1e-6),
        o: oSum / len
      };
    }

    for (let pos = 4; pos < totalBeats; pos += 4) {
      const before = windowStats(pos - 16, pos);
      const after = windowStats(pos, pos + 16);
      const eDiff = Math.abs(after.e - before.e) / medEnergy;
      const tDiff = Math.abs(after.lowRatio - before.lowRatio);
      const oDiff = Math.abs(after.o - before.o) / medOnset;
      let score = eDiff + 1.5 * tDiff + 0.5 * oDiff;
      if (pos % 16 === 0) score += 0.25;
      scores[pos] = score;
    }
    return scores;
  }

  function overlapsAnyRest(start, end, rests) {
    for (let i = 0; i < rests.length; i++) {
      const r = rests[i];
      if (start < r.startBeat + r.beats && end > r.startBeat) {
        return true;
      }
    }
    return false;
  }

  function planSoloGroups(totalBeats, introBeats, laterRests, changeScores, groupPairCounts, soloLen) {
    const pairLen = soloLen * 2;
    const minFirst = Math.max(introBeats + 4, Math.ceil((totalBeats * 0.17) / 4) * 4);
    const maxFirst = Math.floor((totalBeats * 0.40) / 4) * 4;
    const minEndMargin = totalBeats >= 80 ? 16 : 4;

    if (minFirst > maxFirst) return null;

    // Collect candidate start positions for group 0 (prefer 4-bar boundaries % 16 === 0).
    const firstCandidates16 = [];
    const firstCandidates4 = [];
    for (let pos = minFirst; pos <= maxFirst; pos += 4) {
      const groupLen = groupPairCounts[0] * pairLen;
      if (pos + groupLen > totalBeats - minEndMargin) continue;
      if (overlapsAnyRest(pos, pos + groupLen, laterRests)) continue;
      if (pos % 16 === 0) firstCandidates16.push(pos);
      else firstCandidates4.push(pos);
    }

    const firstCandidates = firstCandidates16.length > 0 ? firstCandidates16 : firstCandidates4;
    if (firstCandidates.length === 0) return null;

    // Sort group 0 candidates by change score descending.
    firstCandidates.sort((a, b) => changeScores[b] - changeScores[a]);

    function searchGroup(idx, prevEnd, chosen) {
      if (idx === groupPairCounts.length) {
        return chosen;
      }
      const groupLen = groupPairCounts[idx] * pairLen;
      const remainingMin = groupPairCounts
        .slice(idx + 1)
        .reduce((acc, p) => acc + 32 + p * pairLen, 0);

      const minStart = prevEnd + 32;
      const maxStart = Math.min(prevEnd + 128, totalBeats - minEndMargin - groupLen - remainingMin);
      if (minStart > maxStart) return null;

      const cand16 = [];
      const cand4 = [];
      for (let pos = Math.ceil(minStart / 4) * 4; pos <= maxStart; pos += 4) {
        if (overlapsAnyRest(pos, pos + groupLen, laterRests)) continue;
        if (pos % 16 === 0) cand16.push(pos);
        else cand4.push(pos);
      }
      const cands = cand16.length > 0 ? cand16 : cand4;
      cands.sort((a, b) => changeScores[b] - changeScores[a]);

      for (let i = 0; i < Math.min(6, cands.length); i++) {
        const pos = cands[i];
        const next = chosen.concat([{ start: pos, pairs: groupPairCounts[idx], soloLen }]);
        const solved = searchGroup(idx + 1, pos + groupLen, next);
        if (solved) return solved;
      }
      return null;
    }

    for (let i = 0; i < Math.min(6, firstCandidates.length); i++) {
      const g0 = firstCandidates[i];
      const g0Len = groupPairCounts[0] * pairLen;
      const solved = searchGroup(1, g0 + g0Len, [{ start: g0, pairs: groupPairCounts[0], soloLen }]);
      if (solved) return solved;
    }
    return null;
  }

  function buildSectionsFromTimeline(totalBeats, introBeats, laterRests, groups) {
    // 4-beat bar grid for easy assembly.
    const numBars = totalBeats / 4;
    const barType = new Uint8Array(numBars);
    barType.fill(3); // default: both

    const introBars = introBeats / 4;
    for (let b = 0; b < introBars; b++) barType[b] = 0;

    for (let i = 0; i < laterRests.length; i++) {
      const r = laterRests[i];
      const b0 = r.startBeat / 4;
      const b1 = (r.startBeat + r.beats) / 4;
      for (let b = b0; b < b1 && b < numBars; b++) barType[b] = 0;
    }

    // Track explicit solo boundaries so consecutive pairs don't merge into a single section.
    const sections = [];
    const soloRanges = [];
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g];
      const firstPlayer = g % 2 === 0 ? 1 : 2;
      const secondPlayer = firstPlayer === 1 ? 2 : 1;
      let cursor = grp.start;
      for (let p = 0; p < grp.pairs; p++) {
        soloRanges.push({ start: cursor, beats: grp.soloLen, type: firstPlayer });
        cursor += grp.soloLen;
        soloRanges.push({ start: cursor, beats: grp.soloLen, type: secondPlayer });
        cursor += grp.soloLen;
      }
    }
    soloRanges.sort((a, b) => a.start - b.start);

    // Emit sections in beat order.
    let pos = 0;
    let soloIdx = 0;
    while (pos < totalBeats) {
      if (soloIdx < soloRanges.length && soloRanges[soloIdx].start === pos) {
        const s = soloRanges[soloIdx++];
        sections.push({ beats: s.beats, type: s.type });
        pos += s.beats;
        continue;
      }
      const nextSoloStart = soloIdx < soloRanges.length ? soloRanges[soloIdx].start : totalBeats;
      const curType = barType[pos / 4];
      let end = pos + 4;
      while (end < nextSoloStart && barType[end / 4] === curType) {
        end += 4;
      }
      sections.push({ beats: end - pos, type: curType });
      pos = end;
    }

    return splitLongSections(sections);
  }

  function splitLongSections(sections) {
    const out = [];
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      if (sec.beats <= MAX_SECTION_BEATS) {
        out.push({ beats: sec.beats, type: sec.type });
      } else {
        let rem = sec.beats;
        while (rem > MAX_SECTION_BEATS) {
          // Split on a multiple of 4 (<= 252).
          const chunk = Math.min(252, Math.floor((rem / 2) / 4) * 4 || 252);
          out.push({ beats: chunk, type: sec.type });
          rem -= chunk;
        }
        if (rem > 0) out.push({ beats: rem, type: sec.type });
      }
    }
    return out;
  }

  function mergeAdjacentSameType(sections) {
    const out = [];
    for (let i = 0; i < sections.length; i++) {
      const cur = sections[i];
      if (
        out.length > 0 &&
        out[out.length - 1].type === cur.type &&
        cur.type !== 1 &&
        cur.type !== 2 &&
        out[out.length - 1].beats + cur.beats <= MAX_SECTION_BEATS
      ) {
        out[out.length - 1].beats += cur.beats;
      } else {
        out.push({ beats: cur.beats, type: cur.type });
      }
    }
    return out;
  }

  function reduceToMaxSections(sections, maxSections) {
    let cur = splitLongSections(mergeAdjacentSameType(sections));
    let merged = false;

    while (cur.length > maxSections) {
      merged = true;
      // 1. Try converting the shortest non-intro rest (index > 0, type 0) to type 3.
      let bestRestIdx = -1;
      let bestRestBeats = Infinity;
      for (let i = 1; i < cur.length; i++) {
        if (cur[i].type === 0 && cur[i].beats < bestRestBeats) {
          bestRestBeats = cur[i].beats;
          bestRestIdx = i;
        }
      }
      if (bestRestIdx !== -1) {
        cur[bestRestIdx] = { beats: cur[bestRestIdx].beats, type: 3 };
        cur = splitLongSections(mergeAdjacentSameType(cur));
        continue;
      }

      // 2. Try removing the last solo pair (adjacent 1,2 or 2,1) to keep equal solo beats.
      let pairIdx = -1;
      for (let i = cur.length - 2; i >= 1; i--) {
        const a = cur[i];
        const b = cur[i + 1];
        if ((a.type === 1 && b.type === 2) || (a.type === 2 && b.type === 1)) {
          pairIdx = i;
          break;
        }
      }
      if (pairIdx !== -1) {
        cur[pairIdx] = { beats: cur[pairIdx].beats, type: 3 };
        cur[pairIdx + 1] = { beats: cur[pairIdx + 1].beats, type: 3 };
        cur = splitLongSections(mergeAdjacentSameType(cur));
        continue;
      }

      // 3. Fallback for extreme maxSections (e.g. 1): merge last two sections.
      if (cur.length >= 2 && cur[cur.length - 2].beats + cur[cur.length - 1].beats <= MAX_SECTION_BEATS) {
        cur[cur.length - 2].beats += cur[cur.length - 1].beats;
        cur.pop();
        continue;
      }
      break;
    }

    return { sections: cur, merged };
  }

  function suggestChart(analysis, options) {
    if (!analysis || typeof analysis !== 'object' || !isFiniteNumber(analysis.bpm) || analysis.bpm <= 0) {
      throw new Error('suggestChart requires a valid analysis object with a positive bpm.');
    }
    if (!isFiniteNumber(analysis.firstBeatSeconds) || analysis.firstBeatSeconds < 0) {
      throw new Error('Analysis firstBeatSeconds must be a non-negative finite number.');
    }

    const opts = options && typeof options === 'object' ? options : {};
    const maxSections = opts.maxSections === undefined ? 13 : opts.maxSections;
    if (!Number.isInteger(maxSections) || maxSections < 2 || maxSections > 27) {
      throw new Error('maxSections must be an integer between 2 and 27.');
    }

    const bpm = analysis.bpm;
    const periodSec = 60 / bpm;
    const beats = Array.isArray(analysis.beats) ? analysis.beats : [];
    const rawDuration = analysis._data && isFiniteNumber(analysis._data.durationSeconds)
      ? analysis._data.durationSeconds
      : beats.length > 0
        ? beats[beats.length - 1].seconds + periodSec
        : analysis.firstBeatSeconds + 60;

    let endSeconds = opts.endSeconds !== undefined ? opts.endSeconds : rawDuration;
    if (!isFiniteNumber(endSeconds) || endSeconds <= analysis.firstBeatSeconds) {
      throw new Error('endSeconds must be a finite number greater than firstBeatSeconds.');
    }

    const firstBeat = clamp(Math.round(analysis.firstBeatSeconds * FPS), 1, MAX_S16);
    const maxBeatsFromAudio = Math.floor((endSeconds - analysis.firstBeatSeconds) / periodSec);
    const maxBeatsFromFrames = Math.floor((MAX_S16 * bpm) / (60 * FPS));
    let rawTotalBeats = Math.min(MAX_BEATS, maxBeatsFromAudio, maxBeatsFromFrames);
    if (beats.length > 0 && opts.endSeconds === undefined) {
      rawTotalBeats = Math.min(rawTotalBeats, beats.length);
    }

    let totalBeats = Math.floor(rawTotalBeats / 4) * 4;
    if (totalBeats < 8) {
      throw new Error('Song is too short to build a dance chart.');
    }

    let frames = Math.round((60 * FPS * totalBeats) / bpm);
    while (totalBeats > 8 && (frames > MAX_S16 || (firstBeat + frames) / FPS >= endSeconds)) {
      totalBeats -= 4;
      frames = Math.round((60 * FPS * totalBeats) / bpm);
    }
    if (frames > MAX_S16 || (firstBeat + frames) / FPS >= endSeconds) {
      throw new Error('Song is too short to build a dance chart.');
    }
    frames = clamp(frames, 1, MAX_S16);

    const notes = [];
    if (maxBeatsFromAudio > MAX_BEATS) {
      notes.push(`Chart was capped at ${MAX_BEATS} beats to fit the game limit.`);
    }

    // Determine introBeats (16 or 32, or 4 allowed).
    const allRests = Array.isArray(analysis.rests)
      ? analysis.rests
      : beats.length >= 4
        ? findRests(beats, { minBeats: 4 })
        : [];
    const introRest = allRests.find((r) => r.startBeat === 0);

    let introBeats;
    if (opts.introBeats !== undefined) {
      if (!Number.isInteger(opts.introBeats) || (opts.introBeats !== 4 && opts.introBeats !== 16 && opts.introBeats !== 32)) {
        throw new Error('introBeats must be 4, 16, or 32.');
      }
      if (opts.introBeats >= totalBeats) {
        throw new Error('introBeats must be smaller than the total chart beats.');
      }
      introBeats = opts.introBeats;
    } else if (introRest) {
      if (introRest.beats >= 24 && totalBeats >= 128) introBeats = 32;
      else if (introRest.beats >= 10 && totalBeats >= 64) introBeats = 16;
      else introBeats = 4;
    } else {
      if (totalBeats >= 260) introBeats = 32;
      else if (totalBeats >= 96) introBeats = 16;
      else introBeats = 4;
    }

    // If maxSections is 2, section 0 is introBeats and section 1 can hold at most 252 beats (multiple of 4 <= 255).
    if (maxSections === 2 && totalBeats > introBeats + 252) {
      totalBeats = introBeats + 252;
      frames = clamp(Math.round((60 * FPS * totalBeats) / bpm), 1, MAX_S16);
      notes.push(`Chart was capped at ${totalBeats} beats to fit the ${maxSections}-section limit.`);
    }

    // Collect non-overlapping later rests (strictly after intro + at least one "both" bar, leaving room for ending "both").
    const laterRests = [];
    const sortedRests = allRests
      .filter((r) => r && Number.isInteger(r.startBeat) && r.startBeat >= 0 && Number.isInteger(r.beats) && r.beats >= 4)
      .slice()
      .sort((a, b) => a.startBeat - b.startBeat);

    let lastRestEnd = introBeats + 4;
    const maxRestEnd = totalBeats - (totalBeats >= 80 ? 16 : 4);
    for (let i = 0; i < sortedRests.length; i++) {
      const r = sortedRests[i];
      if (r.startBeat === 0) continue;
      const s = Math.ceil(Math.max(r.startBeat, lastRestEnd) / 4) * 4;
      const e = Math.floor(Math.min(r.startBeat + r.beats, maxRestEnd) / 4) * 4;
      if (e - s >= 4) {
        laterRests.push({ startBeat: s, beats: e - s });
        lastRestEnd = e;
      }
    }

    const changeScores = computeChangeScores(beats, totalBeats);

    // Try candidate solo group layouts (2 to 4 pairs preferred, falling back to 1 or 0 if tight).
    const candidatePlans = [];
    if (totalBeats >= 340 && maxSections >= 12) {
      candidatePlans.push({ counts: [2, 2], soloLen: 16 });
      candidatePlans.push({ counts: [2, 1, 1], soloLen: 16 });
    }
    if (totalBeats >= 240 && maxSections >= 11) {
      candidatePlans.push({ counts: [1, 1, 1], soloLen: 16 });
    }
    if (totalBeats >= 220 && maxSections >= 10) {
      candidatePlans.push({ counts: [2, 1], soloLen: 16 });
    }
    if (maxSections >= 8) {
      candidatePlans.push({ counts: [1, 1], soloLen: 16 });
      candidatePlans.push({ counts: [1, 1, 1], soloLen: 8 });
      candidatePlans.push({ counts: [2, 1], soloLen: 8 });
      candidatePlans.push({ counts: [1, 1], soloLen: 8 });
    }
    if (maxSections >= 5) {
      candidatePlans.push({ counts: [1], soloLen: 16 });
      candidatePlans.push({ counts: [1], soloLen: 8 });
    }

    let chosenGroups = null;
    let activeRests = laterRests.slice();

    // First try keeping all later rests.
    for (let i = 0; i < candidatePlans.length; i++) {
      const plan = candidatePlans[i];
      const solved = planSoloGroups(totalBeats, introBeats, activeRests, changeScores, plan.counts, plan.soloLen);
      if (solved) {
        chosenGroups = solved;
        break;
      }
    }

    // If later rests blocked all solo plans, try dropping blocking rests (shortest first).
    if (!chosenGroups && activeRests.length > 0) {
      const kept = activeRests.slice();
      while (kept.length > 0 && !chosenGroups) {
        let shortestIdx = 0;
        for (let i = 1; i < kept.length; i++) {
          if (kept[i].beats < kept[shortestIdx].beats) shortestIdx = i;
        }
        kept.splice(shortestIdx, 1);
        for (let i = 0; i < candidatePlans.length; i++) {
          const plan = candidatePlans[i];
          const solved = planSoloGroups(totalBeats, introBeats, kept, changeScores, plan.counts, plan.soloLen);
          if (solved) {
            chosenGroups = solved;
            activeRests = kept;
            break;
          }
        }
      }
    }

    if (!chosenGroups) {
      chosenGroups = [];
    }

    const rawSections = buildSectionsFromTimeline(totalBeats, introBeats, activeRests, chosenGroups);
    const reduced = reduceToMaxSections(rawSections, maxSections);
    const sections = reduced.sections;

    // Ensure introBeats still matches the opening rest if it exists.
    const finalIntroBeats = sections.length > 0 && sections[0].type === 0 ? sections[0].beats : 0;

    const chart = {
      firstBeat,
      frames,
      beats: totalBeats,
      introBeats: finalIntroBeats,
      sections
    };

    if (songChart && typeof songChart.checkChart === 'function') {
      const problems = songChart.checkChart(chart);
      if (problems.length > 0) {
        throw new Error(`Suggested chart failed validation: ${problems.join('; ')}`);
      }
    }

    // Compose plain English notes (no em dashes).
    const steadyText = analysis.steady === false
      ? 'Tempo drifts in the second half, so you may want to adjust the beat grid.'
      : 'Beat grid is steady across the song.';
    notes.push(`Chart set to ${roundTo(bpm, 2)} BPM for ${totalBeats} beats with a ${finalIntroBeats}-beat intro rest. ${steadyText}`);

    const soloCount = sections.filter((s) => s.type === 1).length;
    const p1Beats = sections.filter((s) => s.type === 1).reduce((a, s) => a + s.beats, 0);
    if (soloCount > 0) {
      notes.push(`Placed ${soloCount} solo pair${soloCount === 1 ? '' : 's'} (${p1Beats} beats per player).`);
    } else {
      notes.push('No solo pairs fit within the available length and section limit.');
    }

    const midRestCount = sections.slice(1).filter((s) => s.type === 0).length;
    if (midRestCount > 0) {
      notes.push(`Included ${midRestCount} mid-song rest${midRestCount === 1 ? '' : 's'}.`);
    }
    if (reduced.merged) {
      notes.push(`Merged sections to fit within the ${maxSections}-section limit.`);
    }

    return { chart, notes };
  }

  function describe(chart) {
    if (!chart || typeof chart !== 'object') {
      throw new Error('Chart must be an object.');
    }
    if (!isFiniteNumber(chart.firstBeat)) {
      throw new Error('Chart firstBeat must be a finite number.');
    }
    if (!isFiniteNumber(chart.frames) || chart.frames <= 0) {
      throw new Error('Chart frames must be a positive finite number.');
    }
    if (!Number.isInteger(chart.beats) || chart.beats <= 0) {
      throw new Error('Chart beats must be a positive integer.');
    }
    if (!Array.isArray(chart.sections)) {
      throw new Error('Chart sections must be an array.');
    }

    const chartBpm = (60 * FPS * chart.beats) / chart.frames;
    const rests = [];
    const solos = [];

    let beatPos = 0;
    for (let i = 0; i < chart.sections.length; i++) {
      const sec = chart.sections[i];
      if (!sec || !Number.isInteger(sec.beats) || sec.beats <= 0 || !Number.isInteger(sec.type)) {
        throw new Error(`Section ${i + 1} must have positive integer beats and integer type.`);
      }
      const startFrame = chart.firstBeat + (beatPos * chart.frames) / chart.beats;
      const seconds = roundTo(startFrame / FPS, 3);
      const startBar = beatPos / 4 + 1;

      if (sec.type === 0) {
        rests.push({
          bar: startBar,
          beats: sec.beats,
          seconds
        });
      } else if (sec.type === 1 || sec.type === 2) {
        solos.push({
          player: sec.type,
          startBar,
          endBar: (beatPos + sec.beats) / 4,
          seconds
        });
      }
      beatPos += sec.beats;
    }

    return {
      bpm: roundTo(chartBpm, 3),
      rests,
      solos
    };
  }

  return {
    FPS,
    analyze,
    retime,
    findRests,
    suggestChart,
    describe
  };
});
