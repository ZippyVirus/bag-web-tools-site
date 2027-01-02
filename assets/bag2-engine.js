/* BAG2 single-dancer practice: pad_input.c and the result/selection tables in
   Game Flow. No browser clock, rendering or sound dependencies. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BAG2Engine = factory();
})(globalThis, function () {
  'use strict';

  const JAMMER = 0x6E, DODGE = 0xAA;
  const L1 = 0x04, R1 = 0x08, R2 = 0x02;
  const WRONG_BITS = 0xF0FA;
  const TWO_BAR = new Set([4, 10, 16, 22, 30, 36, 40, 42, 0x81]);
  const normal = id => id >= 1 && id <= 42;
  const special = id => id >= 50 && id <= 80;

  function padMasks(data, mode) {
    const masks = data.modes[mode];
    const ceDodge = mode === 'easy' ? 0 : L1;
    return {
      entry: masks.entry_mask | ceDodge,
      final: masks.final_mask | ceDodge,
      jammer: mode === 'easy' ? data.buttons.circle : R1,
      dodge: mode === 'easy' ? [data.buttons.cross] : [L1, R2]
    };
  }

  // The export is already in entry order. A sample can supply one step but
  // still spend several errors: the game counts wrong *bits* before advancing.
  function countSteps(samples, command, entry, finalOpens) {
    let matched = 0, errors = 0;
    for (const { tick, pressed } of samples) {
      const final = tick >= finalOpens;
      let expected = 0;
      if (final ? matched === command.length - 1 : matched < command.length - 1) expected = command[matched];
      if (final && matched === command.length) errors = 2;
      let wrong = pressed & entry & ~expected & WRONG_BITS;
      while (wrong) {
        if (++errors > 2) return -1;
        wrong &= wrong - 1;
      }
      if (expected && (pressed & entry & expected) === expected) {
        matched++;
        errors = 0;
      }
    }
    return matched;
  }

  function judgeBar(samples, masks, command, offered, beat4, windows) {
    const steps = countSteps(samples, command, masks.entry, beat4 - windows.good);
    const newest = samples.findLast(sample => sample.pressed & masks.final);
    if (!newest) return { kind: 'idle', cmd: 0, steps };
    const offset = newest.tick - beat4;
    const pressed = newest.pressed & masks.final;
    // MatchBackward's one-button, 0xFF-tolerance case only needs the sample
    // selected by FinishBar, including any simultaneous entry-only bits.
    const entry = newest.pressed & masks.entry;
    let cmd = 0;
    if (entry === masks.jammer) cmd = JAMMER;
    else if (masks.dodge.includes(entry)) cmd = DODGE;
    else if ((normal(offered) || special(offered)) && command.length && steps >= command.length) cmd = offered;
    if (!cmd || Math.abs(offset) > windows.good) return { kind: 'miss', cmd: 0, offset, pressed, steps };
    return { kind: Math.abs(offset) <= windows.just ? 'just' : 'good', cmd, offset, pressed, steps };
  }

  const threshold = (data, level, beats) => level ? Math.floor(data.tier_thresholds[level - 1] * beats / 256) : 0;
  function scoreTier(data, score, beats) {
    return data.tier_thresholds.filter(value => score >= Math.floor(value * beats / 256)).length;
  }

  class Session {
    constructor(data, options = {}) {
      this.data = data;
      this.charId = options.charId ?? 0;
      this.mode = options.mode ?? 'normal';
      this.practice = options.practice ?? 'level';
      this.practiceId = options.practiceId ?? (this.practice === 'solo' ? data.special_groups.singles[0] : 1);
      this.scoringBeats = options.scoringBeats ?? 256;
      this.inputsFor = options.inputsFor ?? ((charId, mode, id) => data.commands[charId]?.modes[mode]?.[id]);
      this.random = options.random ?? Math.random;
      this.masks = padMasks(data, this.mode);
      this.specialClips = new Map(data.special_clip_map.map(move => [move.cmd, move]));

      this.beatTicks = options.beatTicks ?? null;
      this.turnAt = options.turnAt ?? null;
      this.startBeat = options.startBeat ?? 0;
      this.endBeat = options.endBeat ?? null;
      this.ended = false;
      this.turn = null;

      this.bpm = options.bpm ?? 113;
      this.tempos = [{ index: 0, tick: 0, bpm: this.bpm }];
      this.pendingTempo = null;
      this.tick = this.beatTick(this.startBeat) - 1;
      this.beat = this.startBeat - 1;
      this.judgeBeat = this.startBeat + 3;
      this.openAt = this.beatTick(this.startBeat);
      this.samples = [];
      this.edges = new Map();
      this.score = threshold(data, options.level ?? 0, this.scoringBeats);
      this.streak = 0;
      this.justCount = 0;
      this.lastResult = null;
      this.busy = false;
      this.queuedVoice = null;
      this.popup = null;
      this.timingFeedback = options.timingFeedback ?? true;
      this.timingInput = null;
      this.timingAward = null;
      this.dance = { request: 0, bars: 1, startBeat: this.startBeat };
      this.preview = null;
      this.offer(this.initialOffer(this.judgeBeat));
    }

    get tier() { return scoreTier(this.data, this.score, this.scoringBeats); }
    get startCommand() { return this.practice === 'level' ? this.data.tier_starts[this.tier] : this.practiceId; }
    get steps() { return countSteps(this.samples, this.command, this.masks.entry, this.beatTick(this.judgeBeat) - this.data.judge_windows.good); }

    offer(id) {
      this.offered = id;
      this.refreshInputs();
    }

    refreshInputs() {
      this.inputs = this.offered ? this.inputsFor(this.charId, this.mode, this.offered) || [] : [];
      this.command = this.inputs.map(button => this.data.buttons[button]);
    }

    barTurn(judgeBeat) { return this.turnAt ? this.turnAt((judgeBeat - 3) / 4) : null; }
    isPlayable(judgeBeat) {
      const turn = this.barTurn(judgeBeat);
      return turn === null || turn === 'both' || turn === 'own';
    }
    randomSingle() {
      const singles = this.data.special_groups.singles;
      return singles[Math.floor(this.random() * singles.length)];
    }
    initialOffer(judgeBeat) {
      if (this.endBeat !== null && judgeBeat >= this.endBeat) return 0;
      if (!this.turnAt) return this.startCommand;
      const turn = this.barTurn(judgeBeat);
      if (turn === 'both') return this.data.tier_starts[this.tier];
      if (turn === 'own') return this.randomSingle();
      return 0;
    }

    setBpm(bpm) {
      if (this.beatTicks || !Number.isFinite(bpm) || bpm < 40 || bpm > 240) return;
      const index = (Math.floor(this.beat / 4) + 1) * 4;
      this.pendingTempo = bpm === this.bpm ? null : { index, tick: this.beatTick(index), bpm };
    }

    // Ticks are 1/60 s in metronome mode (3600/bpm per beat), or game frames from beatTicks(beat) in song mode.
    beatTick(index) {
      if (this.beatTicks) return this.beatTicks(index);
      const tempo = this.pendingTempo && this.pendingTempo.index <= index
        ? this.pendingTempo : this.tempos.findLast(segment => segment.index <= index);
      return tempo.tick + Math.round((index - tempo.index) * 3600 / tempo.bpm);
    }

    beatPosition(tick) {
      let index = Math.max(0, this.beat);
      while (index && this.beatTick(index) > tick) index--;
      while (this.beatTick(index + 1) <= tick) index++;
      const time = this.beatTick(index);
      return index + Math.max(0, (tick - time) / (this.beatTick(index + 1) - time));
    }

    press(tick, bits) {
      if (!bits) return;
      tick = Math.max(tick, this.tick + 1);
      this.edges.set(tick, (this.edges.get(tick) || 0) | bits);
    }

    setTimingFeedback(enabled) {
      this.timingFeedback = enabled;
      if (!enabled) this.timingInput = this.timingAward = null;
    }

    observeTiming(final, entered) {
      // CE_TimingRead suppresses Easy face buttons until the command can finish.
      // Easy arrows are final-mask buttons; Normal/Mix entry arrows are not.
      if (this.mode === 'easy' && (final & 0xf0) && Math.max(entered, this.steps) < this.command.length) final &= ~0xf0;
      if (!final) return;
      const bar = this.beat - this.beat % 4;
      this.timingInput = { bar, input_time: this.tick - this.beatTick(bar), tick: this.tick };
      this.timingAward = null;
    }

    advance(to) {
      const events = [];
      if (this.ended) {
        this.tick = Math.max(this.tick, to);
        this.edges.clear();
        return events;
      }
      while (this.tick < to) {
        const tick = ++this.tick;
        if (tick === this.beatTick(this.beat + 1)) {
          const index = ++this.beat;
          if (this.pendingTempo?.index === index) {
            this.bpm = this.pendingTempo.bpm;
            this.tempos.push(this.pendingTempo);
            this.pendingTempo = null;
            events.push({ type: 'tempo', bpm: this.bpm });
          }
          if (this.turnAt && index % 4 === 0 && (this.endBeat === null || index < this.endBeat)) {
            const bar = index / 4;
            const turn = this.turnAt(bar);
            if (turn !== this.turn) {
              this.turn = turn;
              if ((turn === 'other' || turn === 'rest') && !this.busy) {
                this.dance = { request: 0, bars: 1, startBeat: index };
              }
              events.push({ type: 'turn', turn, bar, tick });
            }
          }
          // The game's beat counter has already advanced (one-based here).
          if ((index + 1) % 4 === 2 && this.queuedVoice != null) {
            events.push({ type: 'voice', id: this.queuedVoice, tick });
            this.queuedVoice = null;
          }
        }
        const rawPressed = this.edges.get(tick) & this.masks.entry;
        this.edges.delete(tick);
        const playable = this.isPlayable(this.judgeBeat) && (this.endBeat === null || this.judgeBeat < this.endBeat);
        const pressed = playable ? rawPressed : 0;
        const final = this.timingFeedback ? pressed & this.masks.final : 0;
        const entered = this.mode === 'easy' && (final & 0xf0) ? this.steps + 1 : 0;
        if (pressed && !this.busy && tick >= this.openAt) this.samples.push({ tick, pressed });
        if (final) this.observeTiming(final, entered);
        const beat4 = this.beatTick(this.judgeBeat);
        if (tick === beat4 + this.data.judge_windows.good) {
          if (!this.busy && playable) events.push(this.finish(beat4));
          else {
            const wasBusy = this.busy;
            this.busy = false;
            const nextJudge = this.judgeBeat + 4;
            if (wasBusy && this.turnAt && !this.isPlayable(nextJudge)) {
              this.dance = { request: 0, bars: 1, startBeat: nextJudge - 3 };
            }
            this.offer(this.initialOffer(nextJudge));
          }
          this.judgeBeat += 4;
          this.samples = [];
          this.openAt = tick + this.data.input_window_delay;
          this.preview = null;
        } else if (!this.busy && playable && tick >= beat4 && (pressed || tick === beat4)) {
          // Start a completed command on beat 4. A later press can still revise
          // it until FinishBar; ranking and sound only use the committed result.
          const result = this.read(beat4);
          if (result.cmd && this.preview !== result.cmd) {
            this.preview = result.cmd;
            events.push({ type: 'preview', dance: this.danceFor(result) });
          }
        }
        if (this.endBeat !== null && tick >= this.beatTick(this.endBeat)) {
          const pendingJudge = !this.busy && this.judgeBeat < this.endBeat && this.isPlayable(this.judgeBeat);
          if (!pendingJudge) {
            this.ended = true;
            this.offer(0);
            events.push({ type: 'end', tick });
            this.tick = to;
            this.edges.clear();
            break;
          }
        }
      }
      return events;
    }

    read(beat4) {
      return judgeBar(this.samples, this.masks, this.command, this.offered, beat4, this.data.judge_windows);
    }

    danceFor(result) {
      let request = result.cmd, bars = 1;
      if (result.kind === 'miss') request = 0x7C + (this.lastResult?.misses || 0) % 6;
      if (TWO_BAR.has(request)) bars = 2;
      if (special(request)) {
        let opener = this.specialClips.get(request);
        if (!opener && this.practice === 'one') {
          opener = this.data.special_clip_map.find(move => move.cmd <= request && request < move.cmd + move.bars);
        }
        if (!opener) return this.dance;
        ({ clip: request, bars } = opener);
      }
      if ((this.turnAt ? this.barTurn(this.judgeBeat) === 'own' : this.practice === 'solo') && (request === JAMMER || request === DODGE)) request = 0x7B;
      return { request, bars, startBeat: this.judgeBeat };
    }

    finish(beat4) {
      const result = this.read(beat4);
      const { cmd, kind } = result;
      const just = kind === 'just';
      if (this.timingFeedback && (just || kind === 'good')) {
        const bar = this.judgeBeat - 3;
        // Keep the human press phase from the judge's signed error, even after the bar changes.
        const input_time = beat4 + result.offset - this.beatTick(bar);
        this.timingAward = { bar, input_time, tick: this.tick, kind };
        if (this.timingInput?.bar === bar && this.timingInput.input_time === input_time) this.timingInput = null;
      }
      const previous = this.lastResult;
      const dance = this.danceFor(result);
      this.dance = dance;
      let points = 0, sound = null;

      if (normal(cmd) || special(cmd)) {
        points = this.data.command_points[cmd] + (just ? (normal(cmd) ? 30 : 60) : 0);
        if (normal(cmd)) this.streak = normal(previous?.cmd) ? this.streak + 1 : 1;
        else this.streak = this.specialClips.has(cmd) ? 1 : this.streak + 1;
      } else if (kind === 'miss') {
        this.streak = dance.request - 0x7B;
        result.misses = this.streak;
        if (this.random() < 1 / 8) this.queuedVoice = 0x108;
        if (this.streak === 2) this.queuedVoice = 0x109;
        if (this.streak === 6) { points = 1; this.queuedVoice = 0x107; }
      } else {
        this.streak = 0;
      }
      if (TWO_BAR.has(dance.request)) {
        this.busy = true;
        sound = 0x0F;
        if (cmd === 42) this.queuedVoice = 0x110;
        else if ([40, 36, 30].includes(cmd)) this.queueBigMoveA();
        else if ([22, 16, 10].includes(cmd)) this.queueRandomVoice(this.data.voices.big_move_b);
      } else if (special(cmd) && this.streak >= 4) {
        sound = 0x0F;
        if (this.streak === 4) this.queueBigMoveA();
      }

      this.score += points;
      if (just) {
        this.justCount++;
        this.popup = { pressed: result.pressed, tick: this.tick };
      }
      this.lastResult = result;
      const nextJudge = this.judgeBeat + 4;
      let next = 0;
      if (!this.busy && (this.endBeat === null || nextJudge < this.endBeat)) {
        if (this.turnAt) {
          const curTurn = this.barTurn(this.judgeBeat);
          const nextTurn = this.barTurn(nextJudge);
          if (nextTurn === 'both') {
            const start = this.data.tier_starts[this.tier];
            next = curTurn === 'both' && normal(cmd) ? (this.data.both_turn_pairs[cmd][just ? 0 : 1] || start) : start;
          } else if (nextTurn === 'own') {
            next = (curTurn === 'own' && special(cmd) && this.data.own_turn_next[cmd]) || this.randomSingle();
          }
        } else {
          next = this.startCommand;
          if (this.practice === 'level' && normal(cmd)) next = this.data.both_turn_pairs[cmd][just ? 0 : 1] || next;
          if (this.practice === 'solo' && special(cmd)) next = this.data.own_turn_next[cmd] || next;
        }
      }
      this.offer(next);
      return { type: 'judge', result, dance, sound, points, tick: this.tick };
    }

    queueRandomVoice(ids) { this.queuedVoice = ids[Math.floor(this.random() * ids.length)]; }
    queueBigMoveA() {
      const voices = this.data.voices;
      this.queueRandomVoice(this.data.voice_group[this.charId] === 1 ? voices.big_move_a_group1 : voices.big_move_a_other);
    }
  }

  return { Session, countSteps, judgeBar, padMasks, scoreTier, threshold, JAMMER, DODGE, L1, R1, R2 };
});
