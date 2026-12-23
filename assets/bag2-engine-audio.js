/* SEDT/VAB sound banks from BUST2.BIN, with PS-SPU ADPCM decoding. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BAG2EngineAudio = factory();
})(globalThis, function () {
  'use strict';

  const SPU_RATE = 44100;
  const FILTERS = [[0, 0], [60, 0], [115, -52], [98, -55], [122, -60]];

  function decodeAdpcm(bytes) {
    if (bytes.length % 16) throw new Error('Incomplete SPU ADPCM block.');
    const pcm = new Float32Array(bytes.length / 16 * 28);
    let previous = 0, older = 0, out = 0;
    for (let pos = 0; pos < bytes.length; pos += 16) {
      const filter = FILTERS[bytes[pos] >> 4];
      if (!filter) throw new Error('Invalid SPU ADPCM filter.');
      let shift = bytes[pos] & 15;
      if (shift > 12) shift = 9;
      for (let i = 0; i < 28; i++) {
        const nibble = bytes[pos + 2 + (i >> 1)] >> ((i & 1) * 4) & 15;
        const prediction = (previous * filter[0] + older * filter[1] + 32) >> 6;
        const sample = Math.max(-32768, Math.min(32767, ((nibble << 28) >> (16 + shift)) + prediction));
        pcm[out++] = sample / 32768;
        older = previous;
        previous = sample;
      }
      if (bytes[pos + 1] & 1) break;
    }
    return pcm.subarray(0, out);
  }

  function decodeSedt(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = offset => view.getUint16(offset, true);
    const u32 = offset => view.getUint32(offset, true);
    const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    if (tag(0) !== 'SEDT' || u32(4) !== 3) throw new Error('Expected one VAB bank in the SEDT.');
    const header = u32(8), body = u32(12), idTable = u32(16);
    if (header < 20 || body <= header || idTable <= body || tag(header) !== 'pBAV') throw new Error('Invalid VAB offsets.');
    const programs = u16(header + 0x12), vagCount = u16(header + 0x16);
    const tones = header + 0x820;
    const sizes = tones + 512 * programs;
    const count = u32(idTable);
    if (count > programs || idTable + 4 + count * 8 > bytes.length || sizes + 2 * (vagCount + 1) > body) {
      throw new Error('Incomplete VAB tables.');
    }
    const ranges = [];
    let offset = body;
    for (let i = 1; i <= vagCount; i++) {
      const end = offset + u16(sizes + 2 * i) * 8;
      if (end > idTable) throw new Error('Truncated VAB sample.');
      ranges[i] = [offset, end];
      offset = end;
    }
    const samples = new Map(), decoded = new Map();
    for (let i = 0; i < count; i++) {
      const entry = idTable + 4 + i * 8;
      if (bytes[header + 0x20 + 16 * i] !== 1) throw new Error('Expected one tone per practice sound.');
      const tone = tones + 512 * i;
      const vag = view.getInt16(tone + 0x16, true);
      if (!ranges[vag]) throw new Error('VAB tone points outside the sample table.');
      if (!decoded.has(vag)) decoded.set(vag, decodeAdpcm(bytes.subarray(...ranges[vag])));
      const noteWord = u16(entry + 4) & 0x3FFF;
      const note = (noteWord >> 7) + (noteWord & 127) / 128;
      const center = bytes[tone + 4] + view.getInt8(tone + 5) / 128;
      samples.set(u16(entry), {
        pcm: decoded.get(vag), rate: SPU_RATE * 2 ** ((note - center) / 12),
        gain: ((u16(entry + 2) >> 6) & 127) * bytes[tone + 2] / (127 * 127)
      });
    }
    return samples;
  }

  class PracticeAudio {
    constructor(sounds) {
      this.sounds = sounds;
      this.buffers = new Map();
      this.sources = new Map();
    }

    async unlock() {
      if (!this.context) {
        this.context = new AudioContext();
        this.master = this.context.createGain();
        this.master.connect(this.context.destination);
      }
      await this.context.resume();
    }

    setVolume(value, muted) {
      if (this.master) this.master.gain.value = muted ? 0 : value;
    }

    synth(accent) {
      const pcm = new Float32Array(Math.round(SPU_RATE * 0.045));
      const frequency = accent ? 1550 : 1040;
      for (let i = 0; i < pcm.length; i++) {
        const t = i / SPU_RATE;
        pcm[i] = Math.sin(2 * Math.PI * frequency * t) * Math.min(1, t * 1000) * Math.exp(-120 * t);
      }
      return { pcm, rate: SPU_RATE, gain: accent ? 0.65 : 0.4 };
    }

    play(id, when, click = false, accent = false) {
      if (this.context?.state !== 'running') return;
      const key = id ?? (accent ? 'accent' : 'click');
      let entry = this.buffers.get(key);
      if (!entry) {
        const sound = id == null ? this.synth(accent) : this.sounds.get(id);
        if (!sound?.pcm.length) return;
        const buffer = this.context.createBuffer(1, sound.pcm.length, SPU_RATE);
        buffer.copyToChannel(sound.pcm, 0);
        entry = { buffer, gain: sound.gain, rate: sound.rate };
        this.buffers.set(key, entry);
      }
      const source = this.context.createBufferSource();
      const gain = this.context.createGain();
      source.buffer = entry.buffer;
      // Storing at 44.1 kHz also supports pitches below AudioBuffer's minimum
      // sample rate; the source's playbackRate supplies the actual SPU pitch.
      source.playbackRate.value = entry.rate / SPU_RATE;
      gain.gain.value = entry.gain * (click && id != null && !accent ? 0.6 : 1);
      source.connect(gain);
      gain.connect(this.master);
      const start = Math.max(when, this.context.currentTime);
      this.sources.set(source, { click, start });
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        this.sources.delete(source);
      };
      source.start(start);
    }

    cancel(futureClicksOnly = false) {
      for (const [source, { click, start }] of this.sources) {
        if (!futureClicksOnly || (click && start > this.context.currentTime)) {
          source.stop();
          this.sources.delete(source);
        }
      }
    }

    close() {
      this.cancel();
      if (this.context) this.context.close().catch(() => {});
    }
  }

  return { decodeAdpcm, decodeSedt, PracticeAudio };
});
