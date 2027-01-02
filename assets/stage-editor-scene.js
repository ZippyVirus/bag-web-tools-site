/*
 * Bust a Groove 2 (PS1) Stage Editor canvas drawing, near-plane clipping, and hit testing.
 *
 * Pure drawing and geometry helpers that take a 2D canvas context and plain data so they
 * can run in the browser or be tested in Node with a fake context.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./stage-view.js') : root.BAG2StageView);
  if (isNode) module.exports = api;
  else root.BAG2StageScene = api;
})(globalThis, function (StageView) {
  'use strict';

  const DEFAULT_LENS = 384;
  const DEFAULT_NEAR = 20;
  const GRID_STEP = 500;
  const GRID_EXTENT = 8000;
  const DANCER_HEIGHT = 1000;
  const DEFAULT_HIT_RADIUS = 12;

  function sub(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  }

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function lerpVec3(a, b, t) {
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t
    ];
  }

  function effectiveLens(lens) {
    return typeof lens === 'number' && Number.isFinite(lens) && lens > 0 ? lens : DEFAULT_LENS;
  }

  function clipLineNear(pose, a, b, near) {
    const plane = typeof near === 'number' && Number.isFinite(near) && near > 0 ? near : DEFAULT_NEAR;
    const { forward } = StageView.basis(pose);
    const da = dot(sub(a, pose.eye), forward);
    const db = dot(sub(b, pose.eye), forward);

    if (da < plane && db < plane) {
      return null;
    }
    if (da >= plane && db >= plane) {
      return [a, b];
    }
    const denom = db - da;
    if (denom === 0) return null;
    const t = (plane - da) / denom;
    const clipped = lerpVec3(a, b, t);
    return da < plane ? [clipped, b] : [a, clipped];
  }

  function hitTestTopView(hits, x, y, radius) {
    if (!Array.isArray(hits) || hits.length === 0) return null;
    const maxDist = typeof radius === 'number' && Number.isFinite(radius) && radius > 0 ? radius : DEFAULT_HIT_RADIUS;
    let best = null;
    let bestDist = maxDist;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      if (!h) continue;
      const d = Math.hypot(h.x - x, h.y - y);
      if (d <= bestDist) {
        bestDist = d;
        best = h;
      }
    }
    return best;
  }

  function drawLine3D(ctx, pose, a, b, projOpts, near) {
    const seg = clipLineNear(pose, a, b, near);
    if (!seg) return;
    const p0 = StageView.project(pose, seg[0], projOpts);
    const p1 = StageView.project(pose, seg[1], projOpts);
    if (!p0.visible || !p1.visible) return;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();
  }

  function drawDancer3D(ctx, pose, dancer, projOpts, near) {
    const pos = dancer.pos || [0, 0, 0];
    const x = pos[0];
    const y = pos[1];
    const z = pos[2];
    const h = DANCER_HEIGHT;
    const hipY = y + h * 0.45;
    const shoulderY = y + h * 0.78;
    const neckY = y + h * 0.84;
    const headY = y + h * 0.92;
    const legSpan = h * 0.14;
    const armSpan = h * 0.24;

    ctx.strokeStyle = dancer.color || '#ffd23f';
    ctx.lineWidth = 2;

    // Legs
    drawLine3D(ctx, pose, [x - legSpan, y, z], [x, hipY, z], projOpts, near);
    drawLine3D(ctx, pose, [x + legSpan, y, z], [x, hipY, z], projOpts, near);
    // Torso
    drawLine3D(ctx, pose, [x, hipY, z], [x, neckY, z], projOpts, near);
    // Arms
    drawLine3D(ctx, pose, [x - armSpan, shoulderY - h * 0.12, z], [x, shoulderY, z], projOpts, near);
    drawLine3D(ctx, pose, [x + armSpan, shoulderY - h * 0.12, z], [x, shoulderY, z], projOpts, near);

    // Head marker
    const headProj = StageView.project(pose, [x, headY, z], projOpts);
    if (headProj.visible && headProj.depth >= near) {
      const r = Math.max(3, Math.min(18, (h * 0.08 * projOpts.h) / headProj.depth));
      ctx.beginPath();
      ctx.arc(headProj.x, headProj.y, r, 0, Math.PI * 2);
      ctx.fillStyle = dancer.color || '#ffd23f';
      ctx.fill();
      if (dancer.label && typeof ctx.fillText === 'function') {
        ctx.font = 'bold 11px sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(dancer.label, headProj.x + r + 3, headProj.y + 4);
      }
    }
  }

  function drawCameraView(ctx, state) {
    if (!ctx || !state) return;
    const width = state.width || 320;
    const height = state.height || 240;
    const near = state.near || DEFAULT_NEAR;
    const pose = state.pose;

    ctx.fillStyle = '#141c11';
    ctx.fillRect(0, 0, width, height);

    if (!pose) return;

    const lens = effectiveLens(state.lens !== undefined ? state.lens : pose.lens);
    const projOpts = { h: lens * (height / 240), width, height };

    // Floor grid at y = 0, spacing 500, 8000 to each side
    ctx.lineWidth = 1;
    for (let v = -GRID_EXTENT; v <= GRID_EXTENT; v += GRID_STEP) {
      const isMajor = v === 0 || v % 2000 === 0;
      ctx.strokeStyle = v === 0 ? '#4d6b38' : isMajor ? '#304524' : '#22321a';
      drawLine3D(ctx, pose, [-GRID_EXTENT, 0, v], [GRID_EXTENT, 0, v], projOpts, near);
      drawLine3D(ctx, pose, [v, 0, -GRID_EXTENT], [v, 0, GRID_EXTENT], projOpts, near);
    }

    if (state.stageImage && typeof ctx.drawImage === 'function') {
      // The stage covers the grid, which stays visible where the stage has nothing.
      ctx.drawImage(state.stageImage, 0, 0, width, height);
    } else {
      // Coloured axis marks at origin
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#e05252'; // +X
      drawLine3D(ctx, pose, [0, 0, 0], [1500, 0, 0], projOpts, near);
      ctx.strokeStyle = '#52c46a'; // +Y
      drawLine3D(ctx, pose, [0, 0, 0], [0, 1500, 0], projOpts, near);
      ctx.strokeStyle = '#4e9af1'; // +Z
      drawLine3D(ctx, pose, [0, 0, 0], [0, 0, 1500], projOpts, near);
    }

    // Standing dancer figures (~1000 units tall)
    const dancers = Array.isArray(state.dancers) ? state.dancers : [];
    for (let i = 0; i < dancers.length; i++) {
      drawDancer3D(ctx, pose, dancers[i], projOpts, near);
    }
  }

  function computeTopViewLayout(state) {
    const width = state.width || 320;
    const height = state.height || 240;
    const margin = state.margin === undefined ? 28 : state.margin;
    const placedKeys = Array.isArray(state.placedKeys) ? state.placedKeys : [];
    const fixedTarget = Boolean(state.fixedTarget);
    const dancers = Array.isArray(state.dancers) ? state.dancers : [];

    let tv = state.transform || null;
    if (!tv) {
      const paths = [];
      const eyeList = [];
      const targetList = [];
      for (let i = 0; i < placedKeys.length; i++) {
        eyeList.push(placedKeys[i].eye);
        if (!fixedTarget || i === 0) {
          targetList.push(placedKeys[i].target);
        }
      }
      if (eyeList.length) paths.push(eyeList);
      if (targetList.length) paths.push(targetList);
      if (dancers.length) {
        paths.push(dancers.map(d => d.pos || [0, 0, 0]));
      }
      // Keep a sensible minimum framing when all points are very close
      paths.push([[-600, 0, -600], [600, 0, 600]]);
      tv = StageView.topView(paths, { width, height, margin });
    }

    const eyePts = [];
    const targetPts = [];
    const hits = [];

    for (let i = 0; i < placedKeys.length; i++) {
      const sp = tv.toScreen(placedKeys[i].eye);
      eyePts.push(sp);
      hits.push({ kind: 'eye', key: i, x: sp.x, y: sp.y });
    }

    if (placedKeys.length > 0) {
      if (fixedTarget) {
        const tp = tv.toScreen(placedKeys[0].target);
        targetPts.push(tp);
        hits.push({ kind: 'target', key: 0, x: tp.x, y: tp.y });
      } else {
        for (let i = 0; i < placedKeys.length; i++) {
          const tp = tv.toScreen(placedKeys[i].target);
          targetPts.push(tp);
          hits.push({ kind: 'target', key: i, x: tp.x, y: tp.y });
        }
      }
    }

    return { tv, eyePts, targetPts, hits };
  }

  function drawTopView(ctx, state) {
    if (!ctx || !state) return { tv: null, hits: [] };
    const width = state.width || 320;
    const height = state.height || 240;
    const placedKeys = Array.isArray(state.placedKeys) ? state.placedKeys : [];
    const fixedTarget = Boolean(state.fixedTarget);
    const dancers = Array.isArray(state.dancers) ? state.dancers : [];
    const selectedKey = Number.isInteger(state.selectedKey) ? state.selectedKey : 0;
    const selectedPart = state.selectedPart === 'target' ? 'target' : 'eye';

    ctx.fillStyle = '#fafff1';
    ctx.fillRect(0, 0, width, height);

    const layout = computeTopViewLayout(state);
    const { tv, eyePts, targetPts, hits } = layout;

    // Reference axes at origin
    const o = tv.toScreen([0, 0, 0]);
    const px = tv.toScreen([1000, 0, 0]);
    const pz = tv.toScreen([0, 0, 1000]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#d7e8ba';
    ctx.beginPath();
    ctx.moveTo(0, o.y);
    ctx.lineTo(width, o.y);
    ctx.moveTo(o.x, 0);
    ctx.lineTo(o.x, height);
    ctx.stroke();

    ctx.lineWidth = 2;
    ctx.strokeStyle = '#c83e3e';
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(px.x, px.y);
    ctx.stroke();

    ctx.strokeStyle = '#2d72c4';
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(pz.x, pz.y);
    ctx.stroke();

    // View cone at current moment
    if (state.currentPose) {
      const cp = state.currentPose;
      const lens = effectiveLens(state.lens !== undefined ? state.lens : cp.lens);
      const halfAngle = Math.atan(160 / lens);
      const ce = tv.toScreen(cp.eye);
      const ct = tv.toScreen(cp.target);
      const dx = ct.x - ce.x;
      const dy = ct.y - ce.y;
      const dist = Math.max(36, Math.hypot(dx, dy));
      const ang = dist > 1e-6 && (dx !== 0 || dy !== 0) ? Math.atan2(dy, dx) : -Math.PI / 2;
      const leftX = ce.x + Math.cos(ang - halfAngle) * dist;
      const leftY = ce.y + Math.sin(ang - halfAngle) * dist;
      const rightX = ce.x + Math.cos(ang + halfAngle) * dist;
      const rightY = ce.y + Math.sin(ang + halfAngle) * dist;

      ctx.fillStyle = 'rgba(138, 207, 27, 0.22)';
      ctx.beginPath();
      ctx.moveTo(ce.x, ce.y);
      ctx.lineTo(leftX, leftY);
      ctx.lineTo(rightX, rightY);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#4a6b1b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ce.x, ce.y);
      ctx.lineTo(leftX, leftY);
      ctx.moveTo(ce.x, ce.y);
      ctx.lineTo(rightX, rightY);
      ctx.stroke();
    }

    // Dancers
    for (let i = 0; i < dancers.length; i++) {
      const d = dancers[i];
      const dp = tv.toScreen(d.pos || [0, 0, 0]);
      ctx.fillStyle = d.color || '#d97706';
      ctx.beginPath();
      ctx.arc(dp.x, dp.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#192613';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (d.label && typeof ctx.fillText === 'function') {
        ctx.font = 'bold 11px sans-serif';
        ctx.fillStyle = '#192613';
        ctx.fillText(d.label, dp.x + 8, dp.y + 4);
      }
    }

    // Target path or link lines
    if (targetPts.length > 1) {
      ctx.strokeStyle = '#7c8f5e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(targetPts[0].x, targetPts[0].y);
      for (let i = 1; i < targetPts.length; i++) {
        ctx.lineTo(targetPts[i].x, targetPts[i].y);
      }
      ctx.stroke();
    }

    // Eye path polyline
    if (eyePts.length > 1) {
      ctx.strokeStyle = '#192613';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(eyePts[0].x, eyePts[0].y);
      for (let i = 1; i < eyePts.length; i++) {
        ctx.lineTo(eyePts[i].x, eyePts[i].y);
      }
      ctx.stroke();
    }

    // A long flight has 60 to 150 keys: small dots, and a number only at the selected one.
    const crowded = placedKeys.length > 16;

    // Look-at dots
    for (let i = 0; i < targetPts.length; i++) {
      const tp = targetPts[i];
      const isSelected = selectedPart === 'target' && (fixedTarget ? i === 0 : i === selectedKey);
      ctx.fillStyle = isSelected ? '#bf2325' : '#2d72c4';
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, isSelected ? 6.5 : crowded ? 1.8 : 4.5, 0, Math.PI * 2);
      ctx.fill();
      if (!isSelected && crowded) continue;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Eye dots
    for (let i = 0; i < eyePts.length; i++) {
      const ep = eyePts[i];
      const isSelected = selectedPart === 'eye' && i === selectedKey;
      ctx.fillStyle = isSelected ? '#bf2325' : '#192613';
      ctx.beginPath();
      ctx.arc(ep.x, ep.y, isSelected ? 7 : crowded ? 1.8 : 5, 0, Math.PI * 2);
      ctx.fill();
      if (!isSelected && crowded) continue;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (typeof ctx.fillText === 'function') {
        ctx.font = 'bold 10px monospace';
        ctx.fillStyle = '#192613';
        ctx.fillText(String(i + 1), ep.x + 8, ep.y - 6);
      }
    }

    return { tv, hits };
  }

  function eventRulerMaxBeats(ev) {
    let maxVal = 8;
    if (!ev) return maxVal;
    const all = [].concat(ev.cues || [], ev.effects || [], [ev.hold || 0]);
    for (let i = 0; i < all.length; i++) {
      if (typeof all[i] === 'number' && Number.isFinite(all[i]) && all[i] > maxVal) {
        maxVal = Math.ceil(all[i] + 1);
      }
    }
    return maxVal;
  }

  function drawEventRuler(ctx, state) {
    if (!ctx || !state) return { hits: [], maxBeats: 8, padLeft: 16, padRight: 16, usableW: 200 };
    const width = state.width || 320;
    const height = state.height || 84;
    const ev = state.event || { cues: [], effects: [], hold: 0 };
    const maxBeats = eventRulerMaxBeats(ev);
    const padLeft = 16;
    const padRight = 16;
    const usableW = Math.max(20, width - padLeft - padRight);
    const toX = b => padLeft + (b / maxBeats) * usableW;

    ctx.fillStyle = '#fafff1';
    ctx.fillRect(0, 0, width, height);

    // Hold bar at bottom lane
    const holdY = 62;
    const holdX = toX(Math.max(0, ev.hold || 0));
    ctx.fillStyle = 'rgba(138, 207, 27, 0.35)';
    ctx.fillRect(padLeft, holdY - 7, Math.max(0, holdX - padLeft), 14);

    // Beat ticks
    ctx.strokeStyle = '#9ab371';
    ctx.lineWidth = 1;
    for (let b = 0; b <= maxBeats; b++) {
      const x = toX(b);
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.lineTo(x, height - 12);
      ctx.stroke();
      if (typeof ctx.fillText === 'function') {
        ctx.font = '10px monospace';
        ctx.fillStyle = '#4a5832';
        ctx.fillText(String(b), x - 3, 10);
      }
    }

    const hits = [];
    const cueY = 26;
    const effectY = 44;

    // Cues
    const cues = Array.isArray(ev.cues) ? ev.cues : [];
    for (let i = 0; i < cues.length; i++) {
      const x = toX(cues[i]);
      ctx.fillStyle = '#bf2325';
      ctx.beginPath();
      ctx.arc(x, cueY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      hits.push({ kind: 'cue', index: i, x, y: cueY });
    }

    // Effect cues
    const effects = Array.isArray(ev.effects) ? ev.effects : [];
    for (let i = 0; i < effects.length; i++) {
      const x = toX(effects[i]);
      ctx.fillStyle = '#2d72c4';
      ctx.beginPath();
      ctx.arc(x, effectY, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      hits.push({ kind: 'effect', index: i, x, y: effectY });
    }

    // Hold handle
    ctx.fillStyle = '#192613';
    ctx.fillRect(holdX - 4, holdY - 8, 8, 16);
    hits.push({ kind: 'hold', index: 0, x: holdX, y: holdY });

    return { hits, maxBeats, padLeft, padRight, usableW };
  }

  function hitTestEventRuler(hits, x, y, radius) {
    return hitTestTopView(hits, x, y, radius || 12);
  }

  function snapBeatsForDrag(beats) {
    if (typeof beats !== 'number' || !Number.isFinite(beats) || beats < 0) return 0;
    return Math.round(beats * 16) / 16;
  }

  return {
    DEFAULT_LENS,
    DEFAULT_NEAR,
    clipLineNear,
    hitTestTopView,
    computeTopViewLayout,
    drawCameraView,
    drawTopView,
    eventRulerMaxBeats,
    drawEventRuler,
    hitTestEventRuler,
    snapBeatsForDrag
  };
});
