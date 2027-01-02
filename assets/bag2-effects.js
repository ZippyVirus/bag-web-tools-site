/* Clip-local reconstructions of BAG2 attack overlays. See notes/attack-effects-20261204. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./bag2-motion.js') : root.BAG2Motion,
    node ? require('./bag2-pose.js') : root.BAG2Pose);
  if (node) module.exports = api; else root.BAG2Effects = api;
})(globalThis, function (Motion, Pose) {
  'use strict';

  const TURN = 4096, TICKS_PER_FRAME = 2, BASE = Pose.DEFAULT_PLAYER_SCALE;
  const ATTACK = 16, HAND = 1;
  const clamp = (v, max = 1) => Math.max(0, Math.min(v, max));
  const sine = angle => Math.sin(angle * 2 * Math.PI / TURN);
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const above = ([x, y, z], amount) => [x, y + amount, z];
  const tickAge = (from, to) => Math.floor(to * TICKS_PER_FRAME - from * TICKS_PER_FRAME);
  const history = new WeakMap();

  function clipEvents(decoded) {
    if (!decoded) return [];
    if (!history.has(decoded)) {
      // Several clips list all hand commands before all attack/sound commands.
      // Preserve stream order for commands sharing a frame, and drop the out-of-clip sentinel frames.
      history.set(decoded, Motion.eventsFor(decoded)
        .filter(([, frame]) => frame < decoded.frames)
        .map(([type, frame, value]) => ({type, frame, value}))
        .sort((a, b) => a.frame - b.frame));
    }
    return history.get(decoded);
  }

  function launches(decoded) {
    return clipEvents(decoded).filter(e => e.type === ATTACK);
  }

  const rightHand = {parent: 17, choices: [18, 20, 22], first: 4};
  const kellyHand = {parent: 19, choices: [20, 24, 26], first: 1};
  const strikeHands = [
    {parent: 15, choices: [16, 22, 24], first: 1, gun: 26, point: 17, hold: 1100},
    {parent: 19, choices: [20, 23, 25], first: 4, gun: 27, point: 21, hold: 1102},
  ];
  const profiles = {
    0: {name: 'Fire wave launch', tim: 2, draw: heatWave, ownSpace: true,
      note: 'This preview shows the opening fire wave. The opponent-side trail, impact and rebound need match context.'},
    7: {name: 'Crane claw', prop: 2, draw: claw, note: 'Stage-specific claw paths and grabbed/dodged reactions need a match.'},
    15: {name: 'Crane claw', prop: 2, draw: claw, note: 'Stage-specific claw paths and grabbed/dodged reactions need a match.'},
    19: {name: 'Painted wolf', tim: 1, draw: wolf},
    20: {name: 'Burger', prop: 2, hands: [rightHand], draw: burger, peak: 640, offset: -7200},
    21: {name: 'Tarot cards', tim: 1, hands: [rightHand], draw: tarot, note: 'Card selection is seeded for scrubbing.'},
    22: {name: 'Gas jar', prop: 2, tim: 0, draw: gasJar, note: 'Jar release and smoke over the victim need match context.'},
    23: {name: 'Fire column', tim: 1, draw: fire, note: 'Spark scatter is seeded for scrubbing.'},
    24: {name: 'Twin gun tracers', tim: 1, hands: strikeHands, draw: tracers, note: 'Spark scatter is seeded for scrubbing.'},
    32: {name: 'Burger', prop: 2, draw: burger, peak: 1600 * BASE / 88, offset: -8800},
    33: {name: 'Star sparkles', sharedTim: true, hands: [kellyHand], draw: stars, note: 'Sparkle scatter is seeded for scrubbing.'},
  };

  function handAt(events, hand, frame) {
    let picked = hand.choices[0];
    for (const e of events) {
      if (e.frame > frame) break;
      if (e.type !== HAND) continue;
      if (e.value === 0) picked = hand.choices[0];
      const choice = hand.choices[e.value - hand.first];
      if (choice !== undefined) picked = choice;
    }
    return picked;
  }

  function rigAt(profile, events, frame) {
    const rig = {children: new Map(), transforms: new Map(), isolated: new Set()};
    for (const hand of profile.hands || []) {
      const node = handAt(events, hand, frame);
      rig.children.set(hand.parent, node);
      rig.transforms.set(node, hand.choices[0]);
      rig.isolated.add(node);
      if (hand.gun == null) continue;
      const gear = events.findLast(e => e.frame <= frame && e.type === HAND &&
        (e.value === 0 || e.value === hand.hold || e.value === hand.hold + 1 || (hand.gun === 27 && e.value === 1104)));
      const prop = gear?.value === hand.hold ? hand.gun : gear?.value === 1104 ? 28 : -1;
      rig.children.set(node, prop);
      if (prop < 0) continue;
      rig.children.set(prop, -1);
      rig.transforms.set(prop, hand.point);
      rig.isolated.add(prop);
    }
    return rig;
  }

  function createPreview(actor, decoded, side) {
    const profile = actor?.effect?.profile;
    const events = clipEvents(decoded), attacks = launches(decoded);
    if (!profile || !attacks.length || !actor.slotMap) return null;
    const target = [side ? -1040 : 1040, 0, 0];
    const origin = [0, 0, 0];
    const poseCache = new Map();
    const posesAt = frame => {
      if (!poseCache.has(frame)) {
        const motion = Pose.sampleMotion(decoded, frame);
        const poses = Pose.poseModel(actor.model, motion, actor.slotMap, BASE, null,
          {...rigAt(profile, events, frame), ground: actor.ground});
        poseCache.set(frame, poses);
      }
      return poseCache.get(frame);
    };
    return {
      target: profile.ownSpace ? null : target, posesAt,
      at(frame, poses = posesAt(frame)) {
        const sprites = [], models = [];
        profile.draw({
          actor, profile, frame, attacks: attacks.filter(e => e.frame <= frame),
          age: e => tickAge(e.frame, frame),
          remaining: e => Math.max(1, tickAge(e.frame, decoded.frames - 1)),
          poses, posesAt, events, origin, target, side,
          sprite: desc => sprites.push({tim: actor.effect.tim, clutRow: 0, ...desc}),
          model: (translation, angles, scale, nodeAngles) => models.push({translation, angles, scale, nodeAngles}),
        });
        return {sprites, models};
      },
    };
  }

  function loadAssets(id, modelKids, tims, rowChildren, modelCodec) {
    const profile = profiles[id];
    if (!profile) return null;
    let prop, tim;
    if (profile.prop != null) prop = modelCodec.parseModel(modelKids[profile.prop], {allowZeroPadding: true});
    if (profile.tim != null) {
      tim = tims[profile.tim];
      if (!tim?.width) throw Error('Missing attack effect TIM');
    }
    if (profile.sharedTim) {
      const common = rowChildren(8);
      tim = modelCodec.withTimPalette(modelCodec.parseTim(common[1]), modelCodec.parseTim(common[4]));
    }
    return {profile, prop, tim};
  }

  function heatWave(fx) {
    // Native Heat P1: 801CC69C starts the slot; 801CCE3C builds an octagon;
    // 801CD008 sweeps its two edges in Y, and 801CD150 draws the eight FT4s.
    for (const event of fx.attacks) {
      const ticks = Math.max(1, 2 * Math.floor(fx.remaining(event) / 3));
      const angle = (fx.age(event) + 1) * Math.max(1, Math.floor(2048 / ticks));
      if (angle >= 2048) continue;
      const leadingY = 1500 * sine(Math.min(1024, angle));
      const trailingY = angle > 1024 ? 1500 * sine(angle) : 0;
      const radius = Math.floor(BASE * 25 / 16);
      const point = (index, y) => [radius * sine(index * 512), y, radius * sine(index * 512 + 1024)];
      for (let i = 0; i < 8; i++) {
        fx.sprite({points: [point(i, leadingY), point(i + 1, leadingY), point(i, trailingY), point(i + 1, trailingY)],
          rect: [0, 48, 32, 56], blend: 'add'});
      }
    }
  }

  function wolf(fx) {
    // frida_fx.py: value 0 paints and auto-launches after 50 ticks; value 1 waits for value 3.
    const event = fx.attacks.findLast(e => e.value === 0 || e.value === 1);
    const launch = fx.attacks.findLast(e => e.value === 3);
    if (!event && !launch) return;
    const at = launch && (!event || launch.frame >= event.frame) ? launch : event;
    const age = fx.age(at), delay = at.value === 0 ? 50 : 0;
    const flipX = fx.side !== 0; // Side-0 texture is mirrored in the game's screen coordinates.
    const root = fx.actor.model.roots[0];
    if (at.value === 1 || age < delay) {
      const rows = Math.min((age + 1) * 2, 64);
      const [x, y, z] = Pose.nodePoint(fx.posesAt(at.frame), root);
      fx.sprite({center: [x, y + 600 - rows * 2, z + 300], width: 440, height: rows * 4,
        rect: [0, 192, 64, rows], clutRow: 1, flipX, light: [1.99, 1.99, 1.99, 1.99]});
      return;
    }
    const duration = Math.max(8, clamp(fx.remaining(at) - delay, 120));
    const flight = age - delay;
    const progress = sine(1024 * clamp(flight / duration));
    const fade = flight - duration;
    if (fade >= 32) return;
    const light = fade <= 0 ? [1.99, 1.99, 1.99, 1.99] : [0, 1, 0, 1].map(col =>
      1.99 * (1 - clamp((fade - (col === fx.side ? 0 : 16)) / 16)));
    const [x, y, z] = Pose.nodePoint(fx.posesAt(at.frame + delay / TICKS_PER_FRAME), root);
    const center = mix([x, y + 300, z + 300], [fx.target[0], y + 300, fx.target[2] + 300], progress);
    fx.sprite({center,
      width: 440 * (1 + progress), height: 256 * (1 + progress), rect: [64, 192, 64, 64],
      clutRow: 1, flipX, light, blend: fade > 0 ? 'add' : undefined, alpha: fade > 0 ? 0.55 : 1});
  }

  function claw(fx) {
    // Native Kitty-N and Doi overlays share the ordinary descent and claw draw.
    // The stowed pause has no draw call; the visible part starts on descent.
    const event = fx.attacks.at(-1);
    if (!event) return;
    const duration = fx.remaining(event);
    const wait = Math.floor(duration / 4) * 3;
    const phaseTicks = Math.floor((duration - wait) / 4);
    const descend = phaseTicks + 13, hold = Math.max(1, phaseTicks - 15);
    const age = fx.age(event) - wait;
    if (age <= 0) return;

    const targetHeight = 700; // Isolated preview's neutral opponent root.
    const offset = 0x235;
    const speed = Math.floor((1500 - offset) / descend);
    const landedAt = Math.ceil((1500 - offset) / speed);
    const height = targetHeight + Math.max(offset, 1500 - speed * age);
    const closure = Math.max(0, age - landedAt - hold);
    const aperture = Math.max(0, 395 + (10 - Math.floor(395 / (phaseTicks + 15))) * closure);
    // The two jaw nodes rotate by equal and opposite angles around local Z.
    fx.model(above(fx.target, height), [0, 0, 0], BASE * 6,
      new Map([[1, [0, 0, -aperture]], [2, [0, 0, aperture]]]));
  }

  function burger(fx) {
    // Hamm and Burger Dog share the same hold, rise, 16-tick drop and wobble formulas.
    const event = fx.attacks.findLast(e => e.value === 1 || e.value === 2);
    if (!event) return;
    const held = fx.attacks.findLast(e => e.value === 1 && e.frame <= event.frame);
    if (!held) return;
    const goalHand = fx.profile.hands?.[0];
    const hand = (frame, poses) => Pose.nodePoint(poses,
      goalHand ? handAt(fx.events, goalHand, frame) : 10, [0, fx.profile.offset, 0]);
    const age = fx.age(event);
    if (event.value === 1) {
      const pos = hand(fx.frame, fx.poses);
      if (pos) fx.model(pos, [256, (age + 1) * 160, 0], [384, 256, 384]);
      return;
    }
    const start = hand(event.frame, fx.posesAt(event.frame));
    if (!start) return;
    const phaseSpeed = Math.max(1, Math.trunc(1024 / Math.max(1, fx.remaining(event) - 16)));
    const rise = Math.ceil(1024 / phaseSpeed);
    if (age < rise) {
      const spin = tickAge(held.frame, event.frame) * 160;
      const spinning = Math.min(16, age + 1);
      fx.model(above(start, fx.profile.peak * sine((age + 1) * phaseSpeed)),
        [256, spin + 160 * spinning - 5 * spinning * (spinning - 1), 0], [384, 256, 384]);
      return;
    }
    const drop = age - rise;
    if (drop < 16) {
      fx.model(above(fx.target, (start[1] + fx.profile.peak) * sine(1024 + drop * 64)),
        [0, 0, 0], [1536, 1536, 1536]);
      return;
    }
    const wobble = drop - 16;
    if (wobble >= 160) return;
    const shift = 384 * sine((wobble % 32) * 64) * (Math.floor(wobble / 32) % 2 ? -1 : 1);
    fx.model(fx.target, [0, 0, 0], [1544 + shift, 1544 - shift, 1544 + shift]);
  }

  // Match RNG has unrelated consumers. Seed per event so a screen reached by
  // scrubbing has the same scatter, palette and motion as it does in playback.
  function rng(seed) {
    let state = seed + 1;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  function ring(fx, age, center, scale, radius, rect, clutRow) {
    if (age < 0 || age >= 13) return;
    const decel = Math.floor(scale / 8);
    const rise = age * (scale * 2 - decel * age / 2);
    const upper = radius - 100 + age * (100 + scale);
    const [u, v, w, h] = rect;
    const point = (i, r, y) => [
      center[0] + r * sine((i + 1) * 512 + 1024),
      center[1] + y,
      center[2] + r * sine((i + 1) * 512),
    ];
    for (let i = 0; i < 8; i++) {
      fx.sprite({points: [point(i, upper, rise), point(i + 1, upper, rise),
        point(i, radius, 0), point(i + 1, radius, 0)],
      rect: [u, v, w, Math.min(64, h + Math.max(0, age - 5) * 4)], clutRow,
      blend: 'add', alpha: 1 - Math.max(0, age - 5) / 8});
    }
  }

  function gasJar(fx) {
    const event = fx.attacks.findLast(e => e.value === 1);
    if (!event) return;
    // gaso_attack.c: wait until 16 ticks before the end, then integrate the
    // jar's velocity (updated before displacement) at one tick per step.
    const age = fx.age(event) - Math.max(0, fx.remaining(event) - 16);
    if (age < 1) return;
    const unit = BASE / 116;
    const height = Math.max(0, unit * (4096 - 16 * age * (age + 2)));
    fx.model(above(fx.target, height), [0, 0, 0], [BASE * 12 + 230 * unit, 0x186 * 4 * unit, BASE * 12 + 230 * unit]);
    if (!height) ring(fx, age - 15, fx.target, BASE, BASE * 4 + 200 * unit, [174, 0, 32, 32], 15);
  }

  function tarot(fx) {
    const event = fx.attacks.findLast(e => e.value === 0 || e.value === 2);
    if (!event) return;
    const dealt = fx.attacks.findLast(e => e.value === 0 && e.frame <= event.frame);
    if (!dealt) return;
    const rand = rng(dealt.frame);
    const faces = [0, 1, 2, 3], palette = [1, 4, 2, 3];
    const take = () => faces.splice(Math.floor(rand() * faces.length), 1)[0];
    const face = take();
    const handed = (frame, poses) => Pose.nodePoint(poses, handAt(fx.events, rightHand, frame), [0, -4096, -4096]);
    const unit = BASE / 131;
    const drawCard = (center, angles, scale, card, alpha) => {
      const matrix = Pose.rotation(angles);
      const points = [[-64, 128], [64, 128], [-64, -128], [64, -128]].map(([x, y]) =>
        Pose.transform(matrix, x * scale * unit, y * scale * unit, 0).map((v, i) => v + center[i]));
      const common = {points, normal: Pose.transform(matrix, 0, 0, 1), back: [128, 64, 32, 64],
        rect: [128 + card * 32, 0, 32, 64], clutRow: palette[card]};
      if (alpha === 1) fx.sprite(common);
      else {
        fx.sprite({...common, blend: 'add', alpha});
        fx.sprite({...common, clutRow: 5, blend: 'alpha', alpha: alpha / 2});
      }
    };
    if (event.value === 0) {
      const inHand = handed(fx.frame, fx.poses);
      if (inHand) drawCard(inHand, [0, 2048, 0], 0.5, face, 1);
      return;
    }
    const age = fx.age(event);
    const tilt = () => rand() < 0.5 ? -256 : 256;
    if (age < 4) {
      const from = handed(event.frame, fx.posesAt(event.frame));
      const t = age + 1;
      if (from) drawCard(above(from, unit * (128 * t + 3 * t * (2 - t))), [0, 2048, tilt()], 0.5, face, 1);
      return;
    }
    const fall = Math.max(0, fx.remaining(event) - 4);
    const [x, y, z] = fx.target;
    const offset = 512 * unit;
    const positions = [[x, y, z + offset], [x - offset, y, z], [x + offset, y, z]];
    const cards = [face, take(), take()];
    for (let i = 0; i < 3; i++) {
      const t = age - 4 - [0, 12, 22][i];
      if (t < 0 || t >= fall + 64) continue;
      const height = unit * (512 + 32 * Math.max(0, fall * fall - t * t));
      const alpha = 1 - clamp((t - fall - 32) / 32);
      drawCard(above(positions[i], height), [0, [0, -512, 512][i], tilt()], 4, cards[i], alpha);
    }
  }

  function fire(fx) {
    const unit = BASE / 128;
    const flame = (point, t, w, h, bright, hang = false, rows = 115, flipX = false) => {
      if (bright <= 0 || w <= 0 || h <= 0) return;
      const pic = t % 14;
      fx.sprite({center: above(point, hang ? -h / 2 : h / 2), width: w, height: h,
        rect: [pic % 8 * 32, pic < 8 ? 0 : 120, 32, rows], flipX, flipY: hang,
        blend: 'add', alpha: clamp(bright)});
    };
    for (const e of fx.attacks) {
      const age = fx.age(e), duration = fx.remaining(e);
      const quarter = Math.floor(duration / 4), eighth = Math.floor(duration / 8);
      const burn = 2 * quarter + eighth;
      const fade = Math.max(1, Math.floor(duration / 16));
      const lift = burn + fade, descend = lift + eighth, landed = descend + 2 * eighth;
      if (age < lift) {
        const grow = 1 - (14 / 15) ** age;
        flame(fx.origin, age, 1 + 499 * grow, 1 + 599 * grow, 1 - clamp((age - burn) / fade));
      } else if (age < descend) {
        const t = age - lift, grow = (2 / 3) ** t;
        flame(above(fx.origin, 1000 + t * 300), age, 300 + 1200 * grow, 700 - 600 * grow, 1, true);
      } else if (age < landed) {
        flame(above(fx.target, (landed - age) * 200), age, 300, 900, 1);
      } else {
        const t = age - landed;
        const grow = (14 / 15) ** t;
        flame(fx.target, age, 400 + 600 * grow, 100 + 800 * grow,
          1 - clamp(t / Math.max(1, Math.floor(duration / 6))), false, 64);
        ring(fx, t, fx.target, BASE, BASE * 4 + 200, [192, 120, 24, 32], 1);
        if (t >= 120) continue;
        const rand = rng(e.frame);
        for (let i = 0; i < 24; i++) {
          const x = (rand() * 1024 - 512) * unit, z = (rand() * 1024 - 512) * unit;
          const vx = (rand() * 48 - 24) * unit, vy = rand() * 48 * unit, vz = (rand() * 48 - 24) * unit;
          const mirror = rand() < 0.5;
          const flight = Math.min(t, Math.max(0, Math.floor(2 * vy / unit + 2)));
          const height = Math.max(0, vy * (flight + 2) - unit * flight * (flight + 1) / 2);
          const rows = Math.max(64, 115 - 4 * (t - flight));
          const alpha = 1 - clamp((t - flight - 13) / 8);
          flame([fx.target[0] + x + vx * (flight + 2), height, z + vz * (flight + 2)],
            t, 90, 120 * rows / 115, alpha, false, rows, mirror);
        }
      }
    }
  }

  function tracers(fx) {
    for (const e of fx.attacks) {
      const age = fx.age(e);
      if (age < 3) {
        const poses = fx.posesAt(e.frame);
        for (const {gun} of strikeHands) {
          const from = Pose.nodePoint(poses, gun, [0, -4000, 0]);
          const to = Pose.nodePoint(poses, gun, [0, -32000, 0]);
          if (from && to) fx.sprite({ribbon: [from, to], width: 38, rect: [0, 0, 193, 25], clutRow: age, blend: 'add'});
        }
      }
      const t = age - 20;
      if (t < 0 || t >= 4) continue;
      const rand = rng(e.frame);
      for (let i = 0; i < 6; i++) {
        const spread = i % 3 < 2 ? 512 : 256;
        const [dx, dz] = [rand(), rand()].map(r => (r * 2 - 1) * spread);
        const [vx, vz] = [rand(), rand()].map(r => (r * 2 - 1) * (spread === 512 ? 32 : 128));
        const dy = spread === 512 ? 0 : 1000 + (rand() * 2 - 1) * 256;
        const vy = spread === 512 ? rand() * 128 : (rand() * 2 - 1) * 32;
        const [x, , z] = fx.target;
        fx.sprite({center: [x + dx + t * vx, dy + t * vy, z + dz + t * vz], width: 110, height: 82,
          rect: [64 + 16 * t, 0, 16, 16], clutRow: [3, 4, 5, 5][t], blend: 'add'});
      }
    }
  }

  function stars(fx) {
    const event = fx.attacks.findLast(e => e.value === 0 || e.value === 2);
    if (!event) return;
    const spawn = fx.attacks.findLast(e => e.value === 0 && e.frame <= event.frame);
    if (!spawn) return;
    const originHand = Pose.nodePoint(fx.posesAt(spawn.frame), handAt(fx.events, kellyHand, spawn.frame));
    if (!originHand) return;
    const flight = event.value === 2, age = fx.age(event), duration = fx.remaining(event);
    if (flight && age >= duration) return;
    const ageFromSpawn = fx.age(spawn);
    const orbitTicks = flight ? tickAge(spawn.frame, event.frame) : ageFromSpawn;
    const unit = BASE / 131, rand = rng(spawn.frame);
    for (const delay of [0, 32, 48, 59, 67, 74]) {
      const shift = () => (256 + rand() * 512) * unit * (rand() < 0.5 ? -1 : 1);
      let pos = [(originHand[0] + shift()) * 4, rand() * 512 * unit * 4, (originHand[2] + shift()) * 4];
      const angleAtStart = rand() * TURN;
      const axis = rand() < 0.5, sign = rand() < 0.5 ? -1 : 1;
      const kind = Math.floor(rand() * 4);
      if (delay > ageFromSpawn) continue;
      for (let tick = delay; tick <= orbitTicks; tick++) {
        const f = spawn.frame + tick / TICKS_PER_FRAME;
        const hand = Pose.nodePoint(fx.posesAt(f), handAt(fx.events, kellyHand, f)) || originHand;
        const angle = angleAtStart + (tick - delay + 1) * (4 - kind) * 28;
        const radius = unit * TURN / Math.min(12, tick - delay + 2);
        const angleX = axis ? angle + 1024 : angle;
        const angleZ = axis ? angle : angle + 1024;
        const goal = [hand[0] + sign * sine(angleX) * radius, hand[1] + sine(angle / 2 + (axis ? 0 : 1024)) * radius,
          hand[2] + sign * sine(angleZ) * radius];
        pos = mix(pos, goal, 1 / (6 + kind));
        pos[1] = Math.max(0, pos[1]);
      }
      if (flight) {
        const distance = Math.hypot(...pos.map((v, i) => v - fx.target[i])) || 1;
        const f = clamp(age / duration);
        const linear = unit * (kind * 2 + 48) * duration / distance;
        pos = mix(pos, fx.target, clamp(linear * f + (1 - linear) * f * f));
      }
      fx.sprite({center: pos, width: 180 * unit, height: 113 * unit, rect: [88, 96, 48, 48], clutRow: 6, blend: 'add'});
    }
  }

  return {launches, loadAssets, createPreview};
});
