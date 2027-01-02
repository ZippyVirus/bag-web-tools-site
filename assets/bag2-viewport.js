/* New CE web tooling: WebGL viewport for BAG2 dancers.
   Port of israelocker's BAG2JP move viewer tools/move_viewer/gl_viewport.py (PySide6 QOpenGLWidget)
   to WebGL 1. Same shading (texture x vertex colour x 255/128), PS1 transparent texel 0x0000 discarded,
   semi-transparency from the CLUT STP bit, opaque-then-translucent batch order and orthographic camera.
   Input: actors [{model, world, tims}] from BAG2Model / BAG2Pose (bag2-model.js, bag2-pose.js). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.BAG2Viewport = api;
})(globalThis, function () {
  'use strict';

  const VERT = `
attribute vec3 a_pos;
attribute vec3 a_col;
attribute vec2 a_uv;
uniform mat4 u_mvp;
varying vec3 v_col;
varying vec2 v_uv;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_col = a_col;
  v_uv = a_uv;
}`;
  const FRAG = `
precision mediump float;
uniform sampler2D u_tex;
uniform int u_textured;
uniform float u_alpha;
varying vec3 v_col;
varying vec2 v_uv;
void main() {
  if (u_textured != 0) {
    vec4 t = texture2D(u_tex, v_uv);
    if (t.a < 0.05) discard;
    vec3 rgb = clamp(t.rgb * v_col * 1.9921875, 0.0, 1.0);
    gl_FragColor = vec4(rgb, t.a * u_alpha);
  } else {
    gl_FragColor = vec4(clamp(v_col, 0.0, 1.0), u_alpha);
  }
}`;
  const DEFAULT_COL = 128 / 255;
  const FLOATS = 8;   // x y z r g b u v

  /* ---------------------------------------------------------------- 4x4 column-major matrices */
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
    return o;
  }
  function ortho(l, r, b, t, n, f) {
    const o = new Float32Array(16);
    o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n);
    o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1;
    return o;
  }
  function rotate(deg, x, y, z) {          // QMatrix4x4::rotate: right-handed, angle in degrees
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    const len = Math.hypot(x, y, z) || 1; x /= len; y /= len; z /= len;
    return new Float32Array([
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1]);
  }
  function translate(x, y, z) {
    const o = new Float32Array(16); o[0] = o[5] = o[10] = o[15] = 1; o[12] = x; o[13] = y; o[14] = z;
    return o;
  }

  /* ---------------------------------------------------------------- per-model draw index */
  // Groups triangles by (texture slot, CLUT row, semi-transparency); slot -1 = untextured.
  function buildDrawIndex(model, tims) {
    const buckets = new Map();
    const bucket = key => {
      const k = key.join(',');
      if (!buckets.has(k)) buckets.set(k, { key, rows: [] });
      return buckets.get(k).rows;
    };
    model.nodes.forEach((node, n) => {
      const mesh = node && node.mesh;
      if (!mesh || !mesh.primitives.length) return;
      for (const p of mesh.primitives) {
        const corners = p.quad ? [[0, 1, 2], [1, 3, 2]] : [[0, 1, 2]];
        const isTex = p.uvs && p.textureSlot != null && p.textureSlot >= 0 && p.textureSlot < tims.length;
        let tw = 1, th = 1, key;
        if (isTex) {
          const tim = tims[p.textureSlot];
          tw = Math.max(1, tim.width); th = Math.max(1, tim.height);
          key = [p.textureSlot, p.clutRow, p.semiTransparency];
        } else key = [-1, 0, p.semiTransparency];
        const rows = bucket(key);
        for (const [c0, c1, c2] of corners) {
          const v = [p.vertices[c0], p.vertices[c1], p.vertices[c2]];
          if (p.baseColors) {             // 0x2F/0x31: untextured Gouraud base under the texture
            bucket([-1, 0, 0]).push({ n, v, c: [p.baseColors[c0], p.baseColors[c1], p.baseColors[c2]],
              fixed: null, uv: [0, 0, 0, 0, 0, 0] });
          }
          let fixed = null, c = null;
          if (p.vertexRgb) fixed = [c0, c1, c2].map(i => p.vertexRgb[i].map(x => x / 255));
          else if (p.rgb) { const f = p.rgb.map(x => x / 255); fixed = [f, f, f]; }
          if (fixed) c = [-1, -1, -1]; else c = [p.colors[c0], p.colors[c1], p.colors[c2]];
          const uv = isTex
            ? [c0, c1, c2].flatMap(i => [(p.uvs[i][0] + 0.5) / tw, (p.uvs[i][1] + 0.5) / th])
            : [0, 0, 0, 0, 0, 0];
          rows.push({ n, v, c, fixed, uv });
        }
      }
    });
    // Opaque first (semi 0), untextured base (-1) before textured, translucent last.
    const ordered = [...buckets.values()].sort((a, b) =>
      (a.key[2] !== 0) - (b.key[2] !== 0) || a.key[0] - b.key[0] || a.key[1] - b.key[1]);
    return ordered.filter(b => b.rows.length);
  }

  /* ---------------------------------------------------------------- textures */
  function timRgba(tim, clutRow, semi) {
    const row = Math.min(clutRow, tim.clutRows - 1);
    const pal = tim.clut.subarray(row * tim.clutEntries, (row + 1) * tim.clutEntries);
    const out = new Uint8Array(tim.width * tim.height * 4);
    for (let i = 0; i < tim.pixels.length; i++) {
      const c = pal[tim.pixels[i]] || 0, o = i * 4;
      out[o] = Math.floor((c & 31) * 255 / 31);
      out[o + 1] = Math.floor(((c >> 5) & 31) * 255 / 31);
      out[o + 2] = Math.floor(((c >> 10) & 31) * 255 / 31);
      let a = c === 0 ? 0 : 255;
      if (semi && a && (c & 0x8000)) a = 128;
      out[o + 3] = a;
    }
    return out;
  }

  const quadTriangles = [0, 1, 2, 1, 3, 2];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  function spriteQuad(sprite, right, up) {
    if (sprite.points) return sprite.points;
    if (sprite.ribbon) {
      const [from, to] = sprite.ribbon;
      const delta = to.map((v, i) => v - from[i]);
      const x = dot(delta, right), y = dot(delta, up);
      const length = Math.hypot(x, y) || 1;
      const across = right.map((v, i) => (v * y - up[i] * x) * sprite.width / (2 * length));
      return [from, to, from, to].map((p, i) => p.map((v, j) => v + across[j] * (i < 2 ? 1 : -1)));
    }
    return [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([x, y]) =>
      sprite.center.map((v, i) => v + (right[i] * x * sprite.width + up[i] * y * sprite.height) / 2));
  }

  /* ---------------------------------------------------------------- floor */
  // The game's ground is y = 0. Checker tiles whose colour runs into the background at the edge, so no rim shows.
  const FLOOR_TILE = 250, FLOOR_TILES = 8;      // tile size in game units, tiles from the middle to the edge
  function floorVertices(background) {
    const radius = FLOOR_TILE * FLOOR_TILES, out = [];
    for (let i = -FLOOR_TILES; i < FLOOR_TILES; i++) for (let j = -FLOOR_TILES; j < FLOOR_TILES; j++) {
      const strength = (i + j) & 1 ? 0.12 : 0.24;
      for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]]) {
        const x = (i + a) * FLOOR_TILE, z = (j + b) * FLOOR_TILE;
        const mix = strength * Math.max(0, 1 - Math.hypot(x, z) / radius);
        out.push(x, 0, z, ...background.map(c => c + (1 - c) * mix), 0, 0);
      }
    }
    return new Float32Array(out);
  }

  /* ---------------------------------------------------------------- viewport */
  class Viewport {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl', { antialias: true, premultipliedAlpha: false, alpha: false });
      if (!gl) throw new Error('This browser cannot create a WebGL context, so the 3D preview is unavailable.');
      this.gl = gl;
      this.background = options.background || [40 / 255, 40 / 255, 48 / 255];
      this.onCamera = options.onCamera || null;
      this.yaw = 180; this.pitch = 0; this.zoom = 1; this.panX = 0; this.panY = 0;
      this.center = [0, 0, 0]; this.extent = 200; this.boundsLocked = false;
      this.indices = new WeakMap();
      this.textures = new Map();
      this.spriteTextureIds = new WeakMap();
      this.nextSpriteTextureId = 0;
      this.sprites = [];
      this.effectTarget = null;
      this.drawCalls = []; this.vertexCount = 0;
      this._program();
      this.vbo = gl.createBuffer();
      this.spriteBuffer = gl.createBuffer();
      this.floor = options.floor !== false;
      const floor = floorVertices(this.background);
      this.floorBuffer = gl.createBuffer(); this.floorCount = floor.length / FLOATS;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.floorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, floor, gl.STATIC_DRAW);
      this._dirty = true;
      this._bindInput();
      this._resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.requestRender()) : null;
      if (this._resizeObserver) this._resizeObserver.observe(canvas);
      this.requestRender();
    }

    _program() {
      const gl = this.gl;
      const compile = (type, src) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader error: ' + gl.getShaderInfoLog(s));
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.bindAttribLocation(p, 0, 'a_pos'); gl.bindAttribLocation(p, 1, 'a_col'); gl.bindAttribLocation(p, 2, 'a_uv');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader link error: ' + gl.getProgramInfoLog(p));
      this.program = p;
      this.loc = { mvp: gl.getUniformLocation(p, 'u_mvp'), tex: gl.getUniformLocation(p, 'u_tex'),
        textured: gl.getUniformLocation(p, 'u_textured'), alpha: gl.getUniformLocation(p, 'u_alpha') };
    }

    setCamera(yaw, pitch, zoom) {
      this.yaw = ((yaw % 360) + 360) % 360;
      if (pitch != null) this.pitch = Math.max(-75, Math.min(75, pitch));
      if (zoom != null) this.zoom = Math.max(0.35, Math.min(3.5, zoom));
      this._cameraChanged();
    }

    resetCamera() {
      this.yaw = 180; this.pitch = 0; this.zoom = 1; this.panX = 0; this.panY = 0;
      this._cameraChanged();
    }

    _cameraChanged() {
      if (this.onCamera) this.onCamera({ yaw: this.yaw, pitch: this.pitch, zoom: this.zoom });
      this.requestRender();
    }

    clear() {
      this.drawCalls = []; this.vertexCount = 0; this.boundsLocked = false;
      this.sprites = []; this.effectTarget = null;
      this._dropTextures(); this.requestRender();
    }

    /* actors: [{model, world, tims}]; world = BAG2Pose.worldMeshes(model, poses) */
    setActors(actors, { resetBounds = false, sprites = [], effectTarget = null, frameWith = [] } = {}) {
      if (resetBounds) { this.boundsLocked = false; this._dropTextures(); }
      this.sprites = sprites;
      this.effectTarget = effectTarget;
      const chunks = [], calls = [];
      let cursor = 0;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      actors.forEach((actor, ai) => {
        const { model, world, tims } = actor;
        let index = this.indices.get(model);
        if (!index) { index = buildDrawIndex(model, tims); this.indices.set(model, index); }
        const cols = world.colors, nCols = cols.length / 3;
        for (const batch of index) {
          const buf = new Float32Array(batch.rows.length * 3 * FLOATS);
          let any = false, o = 0;
          for (const row of batch.rows) {
            const pos = world.positions.get(row.n);
            for (let k = 0; k < 3; k++, o += FLOATS) {
              if (pos && pos.length) {
                const slots = pos.length / 3;
                const v = Math.max(0, Math.min(slots - 1, row.v[k]));
                buf[o] = pos[v * 3]; buf[o + 1] = pos[v * 3 + 1]; buf[o + 2] = pos[v * 3 + 2];
                any = true;
                if (!this.boundsLocked && !actor.effect) for (let a = 0; a < 3; a++) {
                  if (buf[o + a] < lo[a]) lo[a] = buf[o + a];
                  if (buf[o + a] > hi[a]) hi[a] = buf[o + a];
                }
              }
              const ci = row.c[k];
              if (ci === -1 && row.fixed) {
                buf[o + 3] = row.fixed[k][0]; buf[o + 4] = row.fixed[k][1]; buf[o + 5] = row.fixed[k][2];
              } else if (nCols > 0 && ci >= 0 && ci < nCols) {
                buf[o + 3] = cols[ci * 3] / 255; buf[o + 4] = cols[ci * 3 + 1] / 255; buf[o + 5] = cols[ci * 3 + 2] / 255;
              } else {
                buf[o + 3] = buf[o + 4] = buf[o + 5] = DEFAULT_COL;
              }
              buf[o + 6] = row.uv[k * 2]; buf[o + 7] = row.uv[k * 2 + 1];
            }
          }
          if (!any) continue;
          chunks.push(buf);
          const [slot, clutRow, semi] = batch.key;
          const tex = slot >= 0 ? { tim: tims[slot], key: `${ai}:${slot}:${clutRow}:${semi ? 1 : 0}`, clutRow, semi } : null;
          calls.push({ first: cursor, count: batch.rows.length * 3, tex, semi });
          cursor += batch.rows.length * 3;
        }
      });
      // frameWith: other poses the camera frame must hold too.
      if (!this.boundsLocked) for (const world of frameWith) for (const p of world.positions.values())
        for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
      if (!this.boundsLocked && lo.every(Number.isFinite) && hi.every(Number.isFinite)) {
        this.center = lo.map((l, i) => (l + hi[i]) / 2);
        this.extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1) * 1.35;
        this.boundsLocked = true;
      }
      const all = new Float32Array(cursor * FLOATS);
      let at = 0;
      for (const c of chunks) { all.set(c, at); at += c.length; }
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, all, gl.DYNAMIC_DRAW);
      this.drawCalls = calls; this.vertexCount = cursor;
      this.requestRender();
    }

    _texture(t) {
      let tex = this.textures.get(t.key);
      if (tex && tex.tim === t.tim) return tex.gl;
      const gl = this.gl, g = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, g);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, t.tim.width, t.tim.height, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        timRgba(t.tim, t.clutRow, t.semi));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (this.textures.size > 128) this._dropTextures();
      this.textures.set(t.key, { tim: t.tim, gl: g });
      return g;
    }

    _dropTextures() {
      for (const t of this.textures.values()) this.gl.deleteTexture(t.gl);
      this.textures.clear();
    }

    requestRender() {
      if (this._frame) return;
      this._frame = requestAnimationFrame(() => { this._frame = 0; this.render(); });
    }

    matrix(width, height) {
      const aspect = width / Math.max(1, height);
      const center = [...this.center];
      let extent = this.extent;
      if (this.effectTarget) {
        const delta = this.effectTarget[0] - center[0];
        center[0] += delta * 0.35;
        extent = Math.max(extent * 1.28, (Math.abs(delta) * 1.3 + extent * 0.5) / aspect);
      }
      const halfH = (extent * 0.5) / this.zoom, halfW = halfH * aspect;
      const far = Math.max(2000, extent * 4);
      let m;
      if (this.perspective !== false) {
        // Perspective camera: same framing as the flat view at the subject's centre, with depth.
        const fov = 35 * Math.PI / 180, dist = halfH / Math.tan(fov / 2);
        const n = Math.max(1, dist - extent * 2), f = dist + extent * 2, t = Math.tan(fov / 2) * n, r = t * aspect;
        const p = new Float32Array(16);
        p[0] = n / r; p[5] = n / t; p[10] = -(f + n) / (f - n); p[11] = -1; p[14] = -2 * f * n / (f - n);
        // x is mirrored like the flat view (ortho(left=+halfW, right=-halfW)), and the camera looks along -z.
        p[0] = -p[0];
        m = mul(p, translate(-this.panX, this.panY, -dist));
      } else {
        m = ortho(halfW + this.panX, -halfW + this.panX, -halfH - this.panY, halfH - this.panY, -far, far);
      }
      m = mul(m, rotate(this.pitch, 1, 0, 0));
      m = mul(m, rotate(this.yaw + 180, 0, 1, 0));
      return mul(m, translate(-center[0], -center[1], -center[2]));
    }

    render() {
      const gl = this.gl, canvas = this.canvas;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(this.background[0], this.background[1], this.background[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!this.vertexCount) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.program);
      gl.uniformMatrix4fv(this.loc.mvp, false, this.matrix(w, h));
      gl.uniform1i(this.loc.tex, 0);
      if (this.floor) this._drawFloor();
      this._bindVertices(this.vbo);
      gl.activeTexture(gl.TEXTURE0);
      for (const call of this.drawCalls) {
        if (call.tex && call.tex.tim) {
          gl.bindTexture(gl.TEXTURE_2D, this._texture(call.tex));
          gl.uniform1f(this.loc.alpha, 1); gl.uniform1i(this.loc.textured, 1);
        } else {
          gl.uniform1f(this.loc.alpha, call.semi ? 0.5 : 1); gl.uniform1i(this.loc.textured, 0);
        }
        gl.drawArrays(gl.TRIANGLES, call.first, call.count);
      }
      if (this.sprites.length) this._drawSprites();
    }

    // Drawn first and without depth, so the floor never hides the dancer, also when seen from below.
    _drawFloor() {
      const gl = this.gl;
      gl.depthMask(false);
      gl.uniform1f(this.loc.alpha, 1); gl.uniform1i(this.loc.textured, 0);
      this._bindVertices(this.floorBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, this.floorCount);
      gl.depthMask(true);
    }

    _bindVertices(buffer) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = FLOATS * 4;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
    }

    _drawSprites() {
      const gl = this.gl;
      const view = mul(rotate(this.pitch, 1, 0, 0), rotate(this.yaw + 180, 0, 1, 0));
      const right = [view[0], view[4], view[8]], up = [view[1], view[5], view[9]];
      const facing = [view[2], view[6], view[10]];
      const pixels = new Float32Array(this.sprites.length * 6 * FLOATS);
      const calls = [];
      // Draw opaque quads before blended particles; distant translucent sprites go first.
      const sprites = this.sprites.map(sprite => {
        const points = spriteQuad(sprite, right, up);
        const depth = points.reduce((sum, p) => sum + dot(p, facing), 0);
        return {sprite, points, depth};
      }).sort((a, b) => Boolean(a.sprite.blend) - Boolean(b.sprite.blend) || a.depth - b.depth);
      let offset = 0;
      for (const {sprite, points} of sprites) {
        const {tim} = sprite;
        const back = sprite.back && dot(sprite.normal, facing) < 0;
        const [u, v, w, h] = back ? sprite.back : sprite.rect;
        const row = back ? (sprite.backClutRow ?? sprite.clutRow) : sprite.clutRow;
        const uvX = [(u + 0.5) / tim.width, (u + w - 0.5) / tim.width];
        if (Boolean(sprite.flipX) !== Boolean(back)) uvX.reverse();
        const uvY = [(v + 0.5) / tim.height, (v + h - 0.5) / tim.height];
        if (sprite.flipY) uvY.reverse();
        if (!this.spriteTextureIds.has(tim)) this.spriteTextureIds.set(tim, this.nextSpriteTextureId++);
        const first = offset / FLOATS;
        for (const i of quadTriangles) {
          pixels.set(points[i], offset);
          pixels.fill(DEFAULT_COL * (sprite.light?.[i] ?? 1), offset + 3, offset + 6);
          pixels[offset + 6] = uvX[i % 2]; pixels[offset + 7] = uvY[i >> 1];
          offset += FLOATS;
        }
        const tex = {tim, key: `fx:${this.spriteTextureIds.get(tim)}:${row}`, clutRow: row, semi: false};
        calls.push({first, tex, blend: sprite.blend, alpha: sprite.alpha ?? 1});
      }
      this._bindVertices(this.spriteBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, pixels, gl.DYNAMIC_DRAW);
      gl.uniform1i(this.loc.textured, 1);
      for (const call of calls) {
        gl.depthMask(!call.blend);
        gl.blendFunc(gl.SRC_ALPHA, call.blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.bindTexture(gl.TEXTURE_2D, this._texture(call.tex));
        gl.uniform1f(this.loc.alpha, call.alpha);
        gl.drawArrays(gl.TRIANGLES, call.first, 6);
      }
      gl.depthMask(true);
    }

    /* Mouse: left drag moves the model, right drag rotates 360 degrees / tilts, wheel zooms,
       double-click resets. Touch: one finger rotates, two fingers pinch to zoom and drag to move. */
    _bindInput() {
      const c = this.canvas, pointers = new Map();
      let mode = null, last = null, pinch = null;
      c.style.touchAction = 'none';
      c.addEventListener('contextmenu', e => e.preventDefault());
      c.addEventListener('pointerdown', e => {
        c.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (e.pointerType === 'touch') mode = pointers.size >= 2 ? 'pinch' : 'rotate';
        else mode = e.button === 2 || e.shiftKey ? 'rotate' : 'pan';
        last = { x: e.clientX, y: e.clientY };
        if (mode === 'pinch') pinch = this._pinchState(pointers);
      });
      c.addEventListener('pointermove', e => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (mode === 'pinch' && pointers.size >= 2) {
          const now = this._pinchState(pointers);
          if (pinch && pinch.d > 0) this.zoom = Math.max(0.35, Math.min(3.5, this.zoom * now.d / pinch.d));
          this._pan(now.x - pinch.x, now.y - pinch.y);
          pinch = now; this._cameraChanged(); return;
        }
        const dx = e.clientX - last.x, dy = e.clientY - last.y;
        last = { x: e.clientX, y: e.clientY };
        if (mode === 'pan') { this._pan(dx, dy); this.requestRender(); }
        else if (mode === 'rotate') {
          this.yaw = ((this.yaw + dx * 0.7) % 360 + 360) % 360;
          this.pitch = Math.max(-75, Math.min(75, this.pitch + dy * 0.5));
          this._cameraChanged();
        }
      });
      const end = e => {
        pointers.delete(e.pointerId);
        if (!pointers.size) { mode = null; pinch = null; }
        else if (mode === 'pinch' && pointers.size === 1) { mode = 'rotate'; const p = [...pointers.values()][0]; last = { ...p }; }
      };
      c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
      c.addEventListener('dblclick', () => this.resetCamera());
      c.addEventListener('wheel', e => {
        e.preventDefault();
        if (!e.deltaY) return;
        this.zoom = Math.max(0.35, Math.min(3.5, this.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
        this._cameraChanged();
      }, { passive: false });
    }

    _pinchState(pointers) {
      const [a, b] = [...pointers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    }

    _pan(dx, dy) {
      const perPx = (this.extent / this.zoom) / Math.max(1, this.canvas.clientHeight);
      this.panX += dx * perPx; this.panY -= dy * perPx;
    }

    destroy() {
      if (this._resizeObserver) this._resizeObserver.disconnect();
      this._dropTextures();
      this.gl.deleteBuffer(this.vbo);
      this.gl.deleteBuffer(this.floorBuffer);
      this.gl.deleteProgram(this.program);
    }
  }

  return { Viewport, floorVertices, buildDrawIndex, timRgba, ortho, rotate, translate, mul };
});
