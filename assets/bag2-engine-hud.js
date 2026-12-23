/* Native command sprites and CLUTs from archive row 8, plus CE timing feedback. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bag2-model.js'));
  else root.BAG2EngineHud = factory(root.BAG2Model);
})(globalThis, function (Model) {
  'use strict';
  const STRIP_Y = 0x60;
  const ICONS = {
    circle: [0xD8, 0x40, 3, 0], cross: [0x80, 0x4D, 3, 0],
    triangle: [0xB6, 0x4D, 4, 14], square: [0xCC, 0x4D, 4, 14],
    right: [0x80, 0x40, 9, 3], left: [0x96, 0x40, 9, 2],
    up: [0xAC, 0x40, 9, 0], down: [0xC2, 0x40, 9, 1]
  };
  const POPUP_ORDER = Object.keys(ICONS);
  const HINTS = {
    dodge: [156, 232, 75], jammer: [124, 224, 99],
    l1: [0, 224, 21], r1: [60, 224, 24],
    circle: [0, 232, 78], cross: [84, 232, 71]
  };
  // Game Flow colors at 0x8009ED10..ED23; CE keeps the pink cursor, green
  // target and semitransparent base, and replaces the retail input/flash colors.
  const TIMING_CURSOR = '#ff80ff', TIMING_TARGET = '#0aa014', TIMING_BASE = 'rgba(64, 112, 0, 0.5)';
  const TIMING_FLASH = ['#faf0a0', '#d2e388', '#aad670', '#82c958', '#5abc40', '#32af28'];
  const TIMING_RAINBOW = ['#ff7f7f', '#ffff7f', '#7fff7f', '#7fffff', '#7f7fff', '#ff7fff', '#ff7f7f'];
  const nativeSine = angle => Math.round(Math.sin(angle * Math.PI / 2048) * 4096);

  function timingGauge(center, barFrames, { good, just }) {
    const times = [0, center - good, center - just, center, center + just, center + good, barFrames];
    const gx = times.map(time => Math.floor((182 * time + Math.floor(center / 2)) / center));
    return { times, gx };
  }

  function timeToX({ times, gx }, time) {
    for (let i = 1; i < times.length; i++) {
      if (time < times[i]) {
        const span = times[i] - times[i - 1];
        return gx[i - 1] + Math.trunc(((time - times[i - 1]) * (gx[i] - gx[i - 1]) + Math.floor(span / 2)) / span);
      }
    }
    return gx.at(-1);
  }

  function gaugeForBar(session, bar) {
    const start = session.beatTick(bar);
    return timingGauge(session.beatTick(bar + 3) - start, session.beatTick(bar + 4) - start, session.data.judge_windows);
  }

  function rect(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }

  function drawJustBurst(ctx, x, y, age) {
    const phase = Math.min(age, 32);
    const radius = (phase * phase * (48 - phase)) >> 9;
    for (let i = 0; i < 6; i++) {
      const size = Math.min(3, (39 + 2 * i - age) >> 2);
      if (size <= 0) continue;
      const angle = age * 0x40 + i * 0x2aa;
      const px = x + ((radius * nativeSine(angle)) >> 12);
      const py = y + ((radius * nativeSine(angle + 0x400)) >> 13);
      if (size === 3) {
        rect(ctx, px - 2, py - 2, 4, 5, TIMING_RAINBOW[i]);
        rect(ctx, px - 3, py - 1, 6, 3, TIMING_RAINBOW[i]);
      } else rect(ctx, px - size, py - size, size * 2, size * 2, TIMING_RAINBOW[i]);
    }
  }

  function drawJustMarker(ctx, x, y, age) {
    const height = age < 24 ? 6 + ((nativeSine(age * 0x80) * (24 - age) + 8192) >> 14) : (50 - age) >> 2;
    const top = y + 1 - (height >> 1);
    let start = 0;
    for (let i = 0; i < 6; i++) {
      const end = Math.floor(height * (i + 1) / 6);
      if (end === start) continue;
      const gradient = ctx.createLinearGradient(0, top + start, 0, top + end);
      gradient.addColorStop(0, TIMING_RAINBOW[i]);
      gradient.addColorStop(1, TIMING_RAINBOW[i + 1]);
      rect(ctx, x, top + start, 2, end - start, gradient);
      start = end;
    }
  }

  function drawTimingGauge(ctx, session, tick, x, y, mode, animate) {
    if (mode === 'off') return;
    const bar = Math.max(0, Math.floor(session.beat / 4) * 4);
    const gauge = gaugeForBar(session, bar);
    const { gx } = gauge;
    const award = animate ? session.timingAward : null;
    const age = award ? tick - award.tick : Infinity;
    const just = award?.kind === 'just' && age >= 0 && age < 48;
    const markerX = mark => x + timeToX(mark.bar === bar ? gauge : gaugeForBar(session, mark.bar), mark.input_time);

    // The native ordering table draws the burst behind the entire row.
    if (just) drawJustBurst(ctx, x + 181, y - 11, age);
    rect(ctx, x - 2, y, 188, 3, TIMING_BASE);
    rect(ctx, x + gx[1], y, gx[5] - gx[1] + 1, 3, just ? (TIMING_FLASH[age] ?? TIMING_TARGET) : TIMING_TARGET);
    if (mode === 'full' && animate && session.beat >= 0) {
      const pos = timeToX(gauge, tick - session.beatTick(bar));
      if (pos < 197) rect(ctx, x + pos, y, 2, 3, TIMING_CURSOR);
    }
    if (just) drawJustMarker(ctx, markerX(award), y, age);
    for (const mark of [award?.kind === 'good' ? award : null, animate ? session.timingInput : null]) {
      if (!mark) continue;
      const elapsed = tick - mark.tick;
      if (elapsed < 0 || elapsed >= 24) continue;
      const level = elapsed < 9 ? 255 : 16 * (24 - elapsed);
      rect(ctx, markerX(mark), y, 2, 3, `rgb(${level}, ${mark.kind === 'good' ? level : 0}, 0)`);
    }
  }

  function loadArt(data, members) {
    const sheet = Model.parseTim(members[data.hud.sheet.member]);
    if (sheet.bpp !== 4 || sheet.width !== 256 || sheet.height !== 256 || sheet.imageOrigin.join() !== '512,256') {
      throw new Error('Archive row 8 has no compatible command TIM.');
    }
    const palettes = {};
    for (const [key, member] of Object.entries(data.hud.clut_members)) {
      const index = +key.match(/\[(\d+)\]/)[1];
      palettes[index] = Model.parseTim(members[member]);
    }
    return { sheet, palettes };
  }

  function rasterize(art, u, v, w, h, palette, row, shade, semi) {
    const { sheet, palettes } = art;
    const tim = palettes[palette];
    if (row >= tim.clutRows || tim.clutEntries !== 16 || u + w > sheet.width || v + h > sheet.height) {
      throw new Error('Command sprite is outside its TIM or CLUT.');
    }
    const colors = tim.clut.subarray(row * 16, (row + 1) * 16);
    const rgba = Model.clutToRgba(colors);
    const pixels = new Uint8ClampedArray(w * h * 4);
    const modulation = Array.isArray(shade) ? shade : [shade, shade, shade];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const entry = sheet.pixels[(v + y) * sheet.width + u + x];
        const offset = (y * w + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          pixels[offset + channel] = Math.min(255, rgba[entry * 4 + channel] * modulation[channel] >> 7);
        }
        pixels[offset + 3] = semi && (colors[entry] & 0x8000) ? 128 : rgba[entry * 4 + 3];
      }
    }
    return pixels;
  }

  function frameStyle(session, tick, animate) {
    if (!animate || !session.offered) return { green: 0, red: false, age: -1, guided: false };
    const current = Math.max(0, session.beat);
    const ahead = session.beatTick(current + 1) <= tick + 4 ? current + 1 : current;
    const phase = tick - (session.beatTick(ahead) - 4);
    const flash = phase >= 0 && phase < 5;
    if (session.mode === 'mix') {
      return { green: flash && ahead % 4 !== 3 ? 6 : 0, red: flash && ahead % 4 === 3, age: -1, guided: false };
    }
    const base = current - current % 4;
    const age = tick - session.beatTick(base + 3);
    const green = current % 4 < 3 && tick >= 0 && tick - session.beatTick(current) < 8 ? 2 * (current % 4 + 1) : 0;
    return { green, red: (flash && ahead % 4 === 3) || (age >= 0 && age < 8), age, guided: true };
  }

  class CommandHud {
    constructor(canvas, data, members) {
      this.ctx = canvas.getContext('2d');
      this.ctx.imageSmoothingEnabled = false;
      this.data = data;
      this.art = loadArt(data, members);
      this.sprites = new Map();
    }

    sprite(u, v, w, h, palette, row, shade, semi = false) {
      const key = [u, v, w, h, palette, row, shade, semi].join('/');
      let canvas = this.sprites.get(key);
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        const image = ctx.createImageData(w, h);
        image.data.set(rasterize(this.art, u, v, w, h, palette, row, shade, semi));
        ctx.putImageData(image, 0, 0);
        this.sprites.set(key, canvas);
      }
      return canvas;
    }

    centered(image, x, y, scale) {
      const width = Math.round(image.width * scale), height = Math.round(image.height * scale);
      this.ctx.drawImage(image, Math.round(x - width / 2), Math.round(y - height / 2) - STRIP_Y, width, height);
    }

    hint(word, key, x, y, dodge, age) {
      const [u, v, w] = HINTS[word];
      const [keyU, keyV, keyW] = HINTS[key];
      const shade = dodge ? [173, 56, 34] : 0x80;
      const row = dodge ? 4 : 12;
      const half = Math.max(11, Math.floor(keyW * 3 / 8));
      this.centered(this.sprite(u, v, w, 7, 1, row, shade), x - half - 10 - Math.round(w * 3 / 8), y, 0.75);
      const bounce = age >= 0 && age < 12 ? Math.sin(age * Math.PI / 12) : 0;
      this.centered(this.sprite(keyU, keyV, keyW, 7, 1, row, shade), x, y, 0.75 + bounce);
    }

    draw(session, tick = session.tick, animate = true, timingMode = 'partial') {
      const { ctx, data } = this;
      const [x, y] = data.hud.row_xy_p1;
      const [popupX, popupY] = data.hud.just_popup_xy_p1;
      const { green, red, age, guided } = frameStyle(session, tick, animate);
      const popupAge = session.popup ? tick - session.popup.tick : -1;
      const popupIcon = animate && popupAge >= 0 && popupAge < 12
        ? POPUP_ORDER.findIndex(button => data.buttons[button] === session.popup.pressed) : -1;
      ctx.fillStyle = '#142016';
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      drawTimingGauge(ctx, session, tick, x + 2, y + 19 - STRIP_Y, timingMode, animate);
      for (let i = 0; i < 7; i++) {
        const px = x + i * 28 + (i === 6 ? 1 : 0);
        const endPiece = i === 0 || i === 6;
        const paletteRow = i === 6 ? (red ? 4 : 5) : (i < green ? 2 : 3);
        const frame = this.sprite(endPiece ? 0x96 : i === 5 ? 0xA8 : 0x88, endPiece ? 0x4D : 0x70,
          28, 17, 3, paletteRow, guided && i < green ? 0xF8 : 0x7F, true);
        if (i === 6 && guided && popupIcon < 0 && age >= 0 && age < data.hud.guidance_scale.length) {
          this.centered(frame, px + 14, y + 8, data.hud.guidance_scale[age] / 4096);
        } else ctx.drawImage(frame, px, y - STRIP_Y);
      }
      const steps = session.steps;
      let px = x + 0xAD;
      for (let i = session.inputs.length - 1; i >= 0; i--) {
        const [u, v, palette, row] = ICONS[session.inputs[i]];
        const shade = steps < 0 ? 0 : i < steps && i !== session.inputs.length - 1 ? 0x40 : 0x80;
        ctx.drawImage(this.sprite(u, v, 21, 13, palette, row, shade), px, y + 2 - STRIP_Y);
        px -= i === session.inputs.length - 1 ? 30 : 28;
      }
      if (session.offered && session.practice !== 'solo') {
        this.hint('jammer', session.mode === 'easy' ? 'circle' : 'r1', popupX, 141, false, age);
        this.hint('dodge', session.mode === 'easy' ? 'cross' : 'l1', popupX, 104, true, age);
      }
      if (popupIcon >= 0) this.popup(popupIcon, popupAge + 1, popupX, popupY);
    }

    popup(index, timer, x, y) {
      const angle = Math.floor(timer * 1024 / 12) + 0x200;
      const sine = Math.sin(angle * Math.PI / 2048);
      const scale = 0.5 + sine / 2;
      const [, , palette, row] = ICONS[POPUP_ORDER[index]];
      if (angle <= 0x400) {
        const shade = this.data.just_glow_rgb[index].map(channel => Math.floor(channel * sine));
        this.ctx.globalCompositeOperation = 'lighter';
        this.centered(this.sprite(0xC8, 0xC0, 55, 32, 1, 4, shade), x, y, scale * 1.5);
        this.ctx.globalCompositeOperation = 'source-over';
      }
      if (index < 4) this.centered(this.sprite(0xC8, 0x60 + index * 24, 40, 24, palette, row, 0x80), x, y, scale);
      else this.centered(this.sprite(0x80 + 22 * (index - 4), 0x40, 21, 12, palette, row, 0x80), x, y, scale * 2);
    }
  }

  return { CommandHud, loadArt, rasterize, frameStyle, timingGauge, timeToX, drawTimingGauge };
});
