/* Joint editor for skeleton-free models: front and side 2D views with drag and keyboard controls. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeJoints = api;
})(globalThis, function (root) {
  'use strict';

  const ROLES = [
    'hips', 'neck',
    'leftUpperArm', 'leftLowerArm', 'leftHand',
    'rightUpperArm', 'rightLowerArm', 'rightHand',
    'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
    'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
  ];

  const LABELS = {
    hips: 'Hips',
    neck: 'Neck',
    leftUpperArm: 'Left shoulder',
    leftLowerArm: 'Left elbow',
    leftHand: 'Left wrist',
    rightUpperArm: 'Right shoulder',
    rightLowerArm: 'Right elbow',
    rightHand: 'Right wrist',
    leftUpperLeg: 'Left hip',
    leftLowerLeg: 'Left knee',
    leftFoot: 'Left ankle',
    rightUpperLeg: 'Right hip',
    rightLowerLeg: 'Right knee',
    rightFoot: 'Right ankle',
  };

  const BONES = [
    ['hips', 'neck'],
    ['neck', 'leftUpperArm'], ['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand'],
    ['neck', 'rightUpperArm'], ['rightUpperArm', 'rightLowerArm'], ['rightLowerArm', 'rightHand'],
    ['hips', 'leftUpperLeg'], ['leftUpperLeg', 'leftLowerLeg'], ['leftLowerLeg', 'leftFoot'],
    ['hips', 'rightUpperLeg'], ['rightUpperLeg', 'rightLowerLeg'], ['rightLowerLeg', 'rightFoot'],
  ];

  const DOT_RADIUS = 7;
  const PICK_MOUSE = 18;
  const PICK_TOUCH = 28;
  const KEY_STEP = 0.005;
  const KEY_STEP_FAST = 0.02;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // The same for both views, so that they show the model equally large.
  function spanOf(outline) {
    const pos = outline && outline.positions;
    let half = 0.2;
    if (pos) for (let i = 0; i < pos.length; i += 3) half = Math.max(half, Math.abs(pos[i]), Math.abs(pos[i + 2]));
    return half * 2;
  }

  function neg(v) {
    return v === 0 ? 0 : -v;
  }

  function label(role) {
    return (role && LABELS[role]) || '';
  }

  function cloneJoints(joints) {
    const out = {};
    if (!joints || typeof joints !== 'object') return out;
    for (const r of Object.keys(joints)) {
      const p = joints[r];
      if (p && p.length === 3) out[r] = [p[0], p[1], p[2]];
    }
    return out;
  }

  function viewTransform(rect) {
    const ox = (rect && typeof rect.x === 'number') ? rect.x : 0;
    const oy = (rect && typeof rect.y === 'number') ? rect.y : 0;
    const w = (rect && typeof rect.width === 'number' && rect.width > 0) ? rect.width : 250;
    const h = (rect && typeof rect.height === 'number' && rect.height > 0) ? rect.height : 340;
    const pad = Math.min(w, h) * 0.06;
    // span: width the model needs, as a share of its height. Without it there is room for arms held straight out.
    const span = (rect && rect.span > 0) ? rect.span : 1.15;
    const scale = Math.min((w - pad * 2) / span, (h - pad * 2) / 1.05);
    return {cx: ox + w / 2, cy: oy + h / 2, scale};
  }

  function project(view, point, rect) {
    const {cx, cy, scale} = viewTransform(rect);
    const horiz = view === 'side' ? point[2] : point[0];
    return [cx + horiz * scale, cy - (point[1] - 0.5) * scale];
  }

  function unproject(view, xy, rect, oldPoint) {
    const {cx, cy, scale} = viewTransform(rect);
    const base = oldPoint || [0, 0, 0];
    const h = (xy[0] - cx) / scale;
    const y = 0.5 - (xy[1] - cy) / scale;
    if (view === 'side') return [base[0], y, h];
    return [h, y, base[2]];
  }

  function mirror(role) {
    if (typeof role !== 'string') return null;
    if (role.startsWith('left')) return 'right' + role.slice(4);
    if (role.startsWith('right')) return 'left' + role.slice(5);
    return null;
  }

  function moveJoint(joints, role, point, mirrored) {
    const out = cloneJoints(joints);
    if (!role || !point || point.length !== 3) return out;
    const nx = clamp(point[0], -1, 1.5);
    const ny = clamp(point[1], -1, 1.5);
    const nz = clamp(point[2], -1, 1.5);
    out[role] = [nx, ny, nz];
    if (mirrored) {
      const opp = mirror(role);
      if (opp) out[opp] = [clamp(neg(nx), -1, 1.5), ny, nz];
    }
    return out;
  }

  function sideOf(role) {
    if (typeof role !== 'string') return null;
    if (role.startsWith('left')) return 'left';
    if (role.startsWith('right')) return 'right';
    return null;
  }

  function nearestJoint(joints, view, xy, rect, maxPixels, preferSide) {
    if (!joints || typeof joints !== 'object') return null;
    const limit = Number.isFinite(maxPixels) ? maxPixels : PICK_MOUSE;
    const hits = [];
    for (const role of Object.keys(joints)) {
      const p = joints[role];
      if (!p || p.length !== 3) continue;
      const q = project(view, p, rect);
      const dist = Math.hypot(q[0] - xy[0], q[1] - xy[1]);
      if (dist <= limit) {
        hits.push({role, dist, pref: preferSide && sideOf(role) === preferSide ? 0 : 1});
      }
    }
    if (!hits.length) return null;
    hits.sort((a, b) => {
      if (preferSide && Math.abs(a.dist - b.dist) <= 4 && a.pref !== b.pref) return a.pref - b.pref;
      return a.dist - b.dist || a.pref - b.pref;
    });
    return hits[0].role;
  }

  function makeOffscreen(canvas, pxW, pxH) {
    let el = null;
    if (canvas && canvas.ownerDocument && typeof canvas.ownerDocument.createElement === 'function') {
      el = canvas.ownerDocument.createElement('canvas');
    } else if (root && root.document && typeof root.document.createElement === 'function') {
      el = root.document.createElement('canvas');
    } else if (typeof root.OffscreenCanvas === 'function') {
      return new root.OffscreenCanvas(pxW, pxH);
    }
    if (!el || typeof el.getContext !== 'function') return null;
    el.width = pxW;
    el.height = pxH;
    return el;
  }

  function drawOutline(ctx, outline, view, rect) {
    ctx.fillStyle = '#282830';
    ctx.fillRect(0, 0, rect.width, rect.height);
    if (outline && outline.positions && outline.triangles && outline.triangles.length >= 3) {
      const pos = outline.positions;
      const tris = outline.triangles;
      const cols = outline.colours;
      const T = Math.floor(tris.length / 3);
      const depth = new Float32Array(T);
      const order = new Int32Array(T);
      const dAxis = view === 'side' ? 0 : 2;
      for (let t = 0; t < T; t++) {
        order[t] = t;
        const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
        depth[t] = (pos[a + dAxis] + pos[b + dAxis] + pos[c + dAxis]) / 3;
      }
      order.sort((i, j) => depth[i] - depth[j]);

      const {cx, cy, scale} = viewTransform(rect);
      const hAxis = view === 'side' ? 2 : 0;
      const lx = view === 'side' ? 0.85 : 0.25;
      const ly = 0.45;
      const lz = view === 'side' ? 0.25 : 0.85;
      const lLen = Math.hypot(lx, ly, lz);
      const ldx = lx / lLen, ldy = ly / lLen, ldz = lz / lLen;

      for (let k = 0; k < T; k++) {
        const t = order[k];
        const ia = tris[t * 3] * 3, ib = tris[t * 3 + 1] * 3, ic = tris[t * 3 + 2] * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const cx3 = pos[ic], cy3 = pos[ic + 1], cz3 = pos[ic + 2];
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx3 - ax, vy = cy3 - ay, vz = cz3 - az;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const nLen = Math.hypot(nx, ny, nz);
        const ndl = nLen > 1e-12 ? Math.abs((nx * ldx + ny * ldy + nz * ldz) / nLen) : 0.5;
        const shade = 0.42 + 0.58 * ndl;
        const r = cols ? cols[t * 3] : 200;
        const g = cols ? cols[t * 3 + 1] : 200;
        const b = cols ? cols[t * 3 + 2] : 200;
        ctx.fillStyle = `rgb(${Math.round(r * shade)},${Math.round(g * shade)},${Math.round(b * shade)})`;
        ctx.beginPath();
        ctx.moveTo(cx + pos[ia + hAxis] * scale, cy - (ay - 0.5) * scale);
        ctx.lineTo(cx + pos[ib + hAxis] * scale, cy - (by - 0.5) * scale);
        ctx.lineTo(cx + pos[ic + hAxis] * scale, cy - (cy3 - 0.5) * scale);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (typeof ctx.fillText === 'function') {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = 'bold 11px sans-serif';
      ctx.fillText(globalThis.SiteLanguage?.text(view === 'side' ? 'Side' : 'Front') ?? (view === 'side' ? 'Side' : 'Front'), 8, 16);
    }
  }

  function dotColour(role) {
    const s = sideOf(role);
    if (s === 'left') return '#4fd1ff';
    if (s === 'right') return '#ff9f43';
    return '#e6f7b5';
  }

  class Editor {
    constructor(frontCanvas, sideCanvas, options) {
      const opts = options || {};
      this._canvases = {front: frontCanvas, side: sideCanvas};
      this._onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
      this._outline = null;
      this._span = 0;
      this._initial = {};
      this._joints = {};
      this._mirror = true;
      this._selected = null;
      this._dragging = null;
      this._caches = {front: null, side: null};
      this._cacheMeta = {front: '', side: ''};
      this._fallbackSize = {
        front: {w: (frontCanvas && frontCanvas.width) || 250, h: (frontCanvas && frontCanvas.height) || 340},
        side: {w: (sideCanvas && sideCanvas.width) || 250, h: (sideCanvas && sideCanvas.height) || 340},
      };
      this._listeners = [];
      this._destroyed = false;

      for (const view of ['front', 'side']) {
        const canvas = this._canvases[view];
        if (!canvas || typeof canvas.addEventListener !== 'function') continue;
        const bind = (type, fn) => {
          canvas.addEventListener(type, fn);
          this._listeners.push({canvas, type, fn});
        };
        bind('pointerdown', ev => this._onPointerDown(view, ev));
        bind('pointermove', ev => this._onPointerMove(view, ev));
        bind('pointerup', ev => this._onPointerUp(view, ev));
        bind('pointercancel', ev => this._onPointerUp(view, ev));
        bind('keydown', ev => this._onKeyDown(view, ev));
      }
    }

    get selected() {
      return this._selected;
    }

    get changed() {
      const out = {};
      for (const role of Object.keys(this._joints)) {
        const cur = this._joints[role];
        const orig = this._initial[role];
        if (!orig || Math.abs(cur[0] - orig[0]) > 1e-6 || Math.abs(cur[1] - orig[1]) > 1e-6 || Math.abs(cur[2] - orig[2]) > 1e-6) {
          out[role] = cur.slice();
        }
      }
      return out;
    }

    setModel(outline, joints, initialJoints) {
      this._outline = outline || null;
      this._span = outline ? spanOf(outline) : 0;
      this._initial = cloneJoints(initialJoints || joints);
      this._joints = cloneJoints(joints);
      this._dragging = null;
      this._cacheMeta.front = '';
      this._cacheMeta.side = '';
      this._caches.front = null;
      this._caches.side = null;
      if (this._selected && !this._joints[this._selected]) this._selected = null;
      this._renderAll(true);
    }

    getJoints() {
      return cloneJoints(this._joints);
    }

    setMirror(bool) {
      this._mirror = Boolean(bool);
    }

    reset() {
      this._joints = cloneJoints(this._initial);
      this._dragging = null;
      this._renderAll(false);
      this._notify();
    }

    // For when the canvases get their size, for example when a closed section opens.
    redraw() {
      if (!this._destroyed) this._renderAll(false);
    }

    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      for (const item of this._listeners) {
        if (item.canvas && typeof item.canvas.removeEventListener === 'function') {
          item.canvas.removeEventListener(item.type, item.fn);
        }
      }
      this._listeners = [];
      this._caches.front = null;
      this._caches.side = null;
      this._dragging = null;
    }

    _notify() {
      if (this._onChange) {
        this._onChange({
          joints: this.getJoints(),
          changed: this.changed,
          selected: this._selected,
        });
      }
    }

    _metrics(view) {
      const canvas = this._canvases[view];
      const dpr = (root && typeof root.devicePixelRatio === 'number' && root.devicePixelRatio > 0) ? root.devicePixelRatio : 1;
      const box = canvas && typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
      const fb = this._fallbackSize[view];
      const cssW = (box && box.width > 0) ? box.width : ((canvas && canvas.clientWidth) || fb.w);
      const cssH = (box && box.height > 0) ? box.height : ((canvas && canvas.clientHeight) || fb.h);
      const pxW = Math.max(1, Math.round(cssW * dpr));
      const pxH = Math.max(1, Math.round(cssH * dpr));
      return {cssW, cssH, pxW, pxH, dpr, rect: {x: 0, y: 0, width: cssW, height: cssH, span: this._span}, box};
    }

    _eventXY(view, ev) {
      const m = this._metrics(view);
      const left = m.box && typeof m.box.left === 'number' ? m.box.left : 0;
      const top = m.box && typeof m.box.top === 'number' ? m.box.top : 0;
      return {xy: [ev.clientX - left, ev.clientY - top], rect: m.rect};
    }

    _onPointerDown(view, ev) {
      if (this._destroyed || !Object.keys(this._joints).length) return;
      const canvas = this._canvases[view];
      const {xy, rect} = this._eventXY(view, ev);
      const radius = ev.pointerType === 'touch' ? PICK_TOUCH : PICK_MOUSE;
      const prefer = view === 'side' ? 'left' : null;
      const role = nearestJoint(this._joints, view, xy, rect, radius, prefer);
      if (!role) return;
      this._selected = role;
      this._dragging = {view, role, pointerId: ev.pointerId};
      if (canvas && typeof canvas.setPointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
      }
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      this._renderAll(false);
      this._notify();
    }

    _onPointerMove(view, ev) {
      if (this._destroyed || !this._dragging || this._dragging.view !== view) return;
      if (this._dragging.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== this._dragging.pointerId) return;
      const role = this._dragging.role;
      const cur = this._joints[role];
      if (!cur) return;
      const {xy, rect} = this._eventXY(view, ev);
      const next = unproject(view, xy, rect, cur);
      this._joints = moveJoint(this._joints, role, next, this._mirror);
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      this._renderAll(false);
      this._notify();
    }

    _onPointerUp(view, ev) {
      if (!this._dragging || this._dragging.view !== view) return;
      const canvas = this._canvases[view];
      if (canvas && typeof canvas.releasePointerCapture === 'function' && ev.pointerId !== undefined) {
        try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
      }
      this._dragging = null;
    }

    _onKeyDown(view, ev) {
      if (this._destroyed || !Object.keys(this._joints).length) return;
      const key = ev.key;
      const available = ROLES.filter(r => Object.prototype.hasOwnProperty.call(this._joints, r));
      if (!available.length) return;

      if (key === '[' || key === ']') {
        const idx = this._selected ? available.indexOf(this._selected) : -1;
        const delta = key === ']' ? 1 : -1;
        const nextIdx = idx < 0 ? (delta > 0 ? 0 : available.length - 1) : (idx + delta + available.length) % available.length;
        this._selected = available[nextIdx];
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        this._renderAll(false);
        this._notify();
        return;
      }

      if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
        if (!this._selected || !this._joints[this._selected]) this._selected = available[0];
        const step = ev.shiftKey ? KEY_STEP_FAST : KEY_STEP;
        const cur = this._joints[this._selected].slice();
        const hAxis = view === 'side' ? 2 : 0;
        if (key === 'ArrowLeft') cur[hAxis] -= step;
        else if (key === 'ArrowRight') cur[hAxis] += step;
        else if (key === 'ArrowUp') cur[1] += step;
        else if (key === 'ArrowDown') cur[1] -= step;
        this._joints = moveJoint(this._joints, this._selected, cur, this._mirror);
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        this._renderAll(false);
        this._notify();
      }
    }

    _renderAll(rebuildCache) {
      for (const view of ['front', 'side']) this._renderView(view, rebuildCache);
    }

    _renderView(view, rebuildCache) {
      const canvas = this._canvases[view];
      if (!canvas || typeof canvas.getContext !== 'function') return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const m = this._metrics(view);
      if (canvas.width !== m.pxW) canvas.width = m.pxW;
      if (canvas.height !== m.pxH) canvas.height = m.pxH;

      const metaKey = `${m.pxW}x${m.pxH}@${m.dpr}`;
      if (rebuildCache || this._cacheMeta[view] !== metaKey) {
        const off = makeOffscreen(canvas, m.pxW, m.pxH);
        const offCtx = off && typeof off.getContext === 'function' ? off.getContext('2d') : null;
        if (off && offCtx) {
          if (typeof offCtx.setTransform === 'function') offCtx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
          drawOutline(offCtx, this._outline, view, m.rect);
          this._caches[view] = off;
          this._cacheMeta[view] = metaKey;
        } else {
          this._caches[view] = null;
          this._cacheMeta[view] = '';
        }
      }

      if (typeof ctx.setTransform === 'function') ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
      if (this._caches[view] && typeof ctx.drawImage === 'function') {
        ctx.drawImage(this._caches[view], 0, 0, m.cssW, m.cssH);
      } else {
        drawOutline(ctx, this._outline, view, m.rect);
      }

      // Draw bones
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 2;
      for (const [a, b] of BONES) {
        if (!this._joints[a] || !this._joints[b]) continue;
        const pa = project(view, this._joints[a], m.rect);
        const pb = project(view, this._joints[b], m.rect);
        ctx.beginPath();
        ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
        ctx.stroke();
      }

      // Draw joints (in side view draw right side behind center and left side)
      const order = Object.keys(this._joints).slice().sort((a, b) => {
        if (a === this._selected) return 1;
        if (b === this._selected) return -1;
        if (view === 'side') {
          const rank = r => (sideOf(r) === 'right' ? 0 : sideOf(r) === 'left' ? 2 : 1);
          return rank(a) - rank(b);
        }
        return 0;
      });
      for (const role of order) {
        const pt = project(view, this._joints[role], m.rect);
        const picked = role === this._selected;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], DOT_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = dotColour(role);
        ctx.fill();
        ctx.lineWidth = picked ? 2.5 : 1.5;
        ctx.strokeStyle = picked ? '#ffd43b' : '#192613';
        ctx.stroke();
        if (picked) {
          ctx.beginPath();
          ctx.arc(pt[0], pt[1], DOT_RADIUS + 3, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
      }
    }
  }

  return {
    ROLES,
    LABELS,
    BONES,
    label,
    spanOf,
    project,
    unproject,
    mirror,
    moveJoint,
    nearestJoint,
    Editor,
  };
});
