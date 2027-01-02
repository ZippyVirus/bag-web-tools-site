/*
 * Bust a Groove 2 (PS1) stage WebGL renderer (UMD, no dependencies beyond BAG2StageView).
 *
 * Draws the plain triangle batches produced by BAG2StageMesh using a projection that
 * matches BAG2StageView.project exactly.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./stage-view.js') : root.BAG2StageView);
  if (isNode) module.exports = api;
  else root.BAG2StageRender = api;
})(globalThis, function (StageView) {
  'use strict';

  const DEFAULT_NEAR = 40;
  const DEFAULT_FAR = 80000;

  const VS_TEX = [
    'attribute vec3 aPos;',
    'attribute vec3 aColor;',
    'attribute vec2 aUv;',
    'uniform mat4 uMvp;',
    'varying vec3 vColor;',
    'varying vec2 vUv;',
    'void main() {',
    '  vColor = aColor;',
    '  vUv = aUv;',
    '  gl_Position = uMvp * vec4(aPos, 1.0);',
    '}'
  ].join('\n');

  const FS_TEX = [
    'precision mediump float;',
    'uniform sampler2D uTex;',
    'uniform float uAlpha;',
    'varying vec3 vColor;',
    'varying vec2 vUv;',
    'void main() {',
    '  vec4 texel = texture2D(uTex, vUv);',
    '  if (texel.a < 0.5) discard;',
    '  gl_FragColor = vec4(clamp(texel.rgb * vColor, 0.0, 1.0), uAlpha);',
    '}'
  ].join('\n');

  const VS_UNTEX = [
    'attribute vec3 aPos;',
    'attribute vec3 aColor;',
    'uniform mat4 uMvp;',
    'varying vec3 vColor;',
    'void main() {',
    '  vColor = aColor;',
    '  gl_Position = uMvp * vec4(aPos, 1.0);',
    '}'
  ].join('\n');

  const FS_UNTEX = [
    'precision mediump float;',
    'uniform float uAlpha;',
    'varying vec3 vColor;',
    'void main() {',
    '  gl_FragColor = vec4(clamp(vColor, 0.0, 1.0), uAlpha);',
    '}'
  ].join('\n');

  function viewProjection(pose, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const h = opts.h;
    const width = opts.width === undefined ? 320 : opts.width;
    const height = opts.height === undefined ? 240 : opts.height;
    const near = opts.near === undefined ? DEFAULT_NEAR : opts.near;
    const far = opts.far === undefined ? DEFAULT_FAR : opts.far;

    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('Lens distance h must be greater than 0.');
    }
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError('Width must be greater than 0.');
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError('Height must be greater than 0.');
    }
    if (typeof near !== 'number' || !Number.isFinite(near) || near <= 0) {
      throw new RangeError('Near plane must be greater than 0.');
    }
    if (typeof far !== 'number' || !Number.isFinite(far) || far <= near) {
      throw new RangeError('Far plane must be greater than near plane.');
    }

    const { right, up, forward } = StageView.basis(pose);
    const eye = pose.eye;
    const sx = (2 * h) / width;
    const sy = (2 * h) / height;
    const a = (far + near) / (far - near);
    const b = (-2 * far * near) / (far - near);

    const er = eye[0] * right[0] + eye[1] * right[1] + eye[2] * right[2];
    const eu = eye[0] * up[0] + eye[1] * up[1] + eye[2] * up[2];
    const ef = eye[0] * forward[0] + eye[1] * forward[1] + eye[2] * forward[2];

    return [
      sx * right[0],   sy * up[0],   a * forward[0],   forward[0],
      sx * right[1],   sy * up[1],   a * forward[1],   forward[1],
      sx * right[2],   sy * up[2],   a * forward[2],   forward[2],
      -sx * er,        -sy * eu,     -a * ef + b,      -ef
    ];
  }

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (typeof gl.getShaderParameter === 'function' && gl.getShaderParameter(shader, gl.COMPILE_STATUS) === false) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function buildProgram(gl, vsSrc, fsSrc, textured) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    if (!vs) return null;
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!fs) {
      gl.deleteShader(vs);
      return null;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (typeof gl.getProgramParameter === 'function' && gl.getProgramParameter(program, gl.LINK_STATUS) === false) {
      gl.deleteProgram(program);
      return null;
    }
    return {
      program,
      aPos: gl.getAttribLocation(program, 'aPos'),
      aColor: gl.getAttribLocation(program, 'aColor'),
      aUv: textured ? gl.getAttribLocation(program, 'aUv') : -1,
      uMvp: gl.getUniformLocation(program, 'uMvp'),
      uAlpha: gl.getUniformLocation(program, 'uAlpha'),
      uTex: textured ? gl.getUniformLocation(program, 'uTex') : null
    };
  }

  function create(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return null;

    let gl = null;
    try {
      const opts = { alpha: true, depth: true, preserveDrawingBuffer: true };
      gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    } catch (_) {
      return null;
    }
    if (!gl) return null;

    let texProg = null;
    let untexProg = null;
    let currentStage = null;
    let gpuTextures = [];
    let gpuBatches = [];
    let passBehind = [];
    let passOpaque0 = [];
    let passOpaque1 = [];
    let passBlended = [];
    let uploaded = false;
    let lost = false;
    let disposed = false;
    const mvp32 = new Float32Array(16);

    function initPrograms() {
      texProg = buildProgram(gl, VS_TEX, FS_TEX, true);
      if (!texProg) return false;
      untexProg = buildProgram(gl, VS_UNTEX, FS_UNTEX, false);
      if (!untexProg) {
        gl.deleteProgram(texProg.program);
        texProg = null;
        return false;
      }
      return true;
    }

    try {
      if (!initPrograms()) return null;
    } catch (_) {
      return null;
    }

    function freeStageResources() {
      if (!lost) {
        for (let i = 0; i < gpuBatches.length; i++) {
          const b = gpuBatches[i];
          if (b.posBuf) gl.deleteBuffer(b.posBuf);
          if (b.colBuf) gl.deleteBuffer(b.colBuf);
          if (b.uvBuf) gl.deleteBuffer(b.uvBuf);
        }
        for (let i = 0; i < gpuTextures.length; i++) {
          if (gpuTextures[i]) gl.deleteTexture(gpuTextures[i]);
        }
      }
      gpuTextures = [];
      gpuBatches = [];
      passBehind = [];
      passOpaque0 = [];
      passOpaque1 = [];
      passBlended = [];
      uploaded = false;
    }

    function uploadStage(stage) {
      freeStageResources();
      if (!stage || lost || disposed) return;

      if (typeof gl.pixelStorei === 'function') {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      }

      const textures = Array.isArray(stage.textures) ? stage.textures : [];
      for (let i = 0; i < textures.length; i++) {
        const t = textures[i];
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, t.width, t.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, t.rgba);
        gpuTextures.push(tex);
      }

      const batches = Array.isArray(stage.batches) ? stage.batches : [];
      for (let i = 0; i < batches.length; i++) {
        const b = batches[i];
        if (!b || !b.triangleCount) continue;

        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, b.positions, gl.STATIC_DRAW);

        const colBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
        gl.bufferData(gl.ARRAY_BUFFER, b.colors, gl.STATIC_DRAW);

        let uvBuf = null;
        if (b.texture >= 0 && b.uvs) {
          uvBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
          gl.bufferData(gl.ARRAY_BUFFER, b.uvs, gl.STATIC_DRAW);
        }

        const entry = {
          object: b.object,
          texture: b.texture,
          blend: Boolean(b.blend),
          behind: Boolean(b.behind),
          layer: b.layer || 0,
          vertexCount: b.triangleCount * 3,
          posBuf,
          colBuf,
          uvBuf
        };
        gpuBatches.push(entry);
        if (entry.behind) {
          passBehind.push(entry);
        } else if (entry.blend) {
          passBlended.push(entry);
        } else if (entry.layer === 1) {
          passOpaque1.push(entry);
        } else {
          passOpaque0.push(entry);
        }
      }
      uploaded = true;
    }

    function setStage(stage) {
      if (disposed) return;
      const next = stage || null;
      if (next === currentStage && (uploaded || next === null)) return;
      currentStage = next;
      if (!next) {
        freeStageResources();
        return;
      }
      if (!lost) {
        uploadStage(next);
      }
    }

    function drawBatchList(list, visible, alpha) {
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (!b.vertexCount) continue;
        if (Array.isArray(visible) && b.object >= 0 && b.object < visible.length && visible[b.object] === false) {
          continue;
        }
        const isTex = b.texture >= 0 && b.uvBuf !== null && gpuTextures[b.texture];
        const prog = isTex ? texProg : untexProg;
        gl.useProgram(prog.program);
        gl.uniformMatrix4fv(prog.uMvp, false, mvp32);
        gl.uniform1f(prog.uAlpha, alpha);

        gl.bindBuffer(gl.ARRAY_BUFFER, b.posBuf);
        gl.enableVertexAttribArray(prog.aPos);
        gl.vertexAttribPointer(prog.aPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, b.colBuf);
        gl.enableVertexAttribArray(prog.aColor);
        gl.vertexAttribPointer(prog.aColor, 3, gl.FLOAT, false, 0, 0);

        if (isTex) {
          gl.bindBuffer(gl.ARRAY_BUFFER, b.uvBuf);
          gl.enableVertexAttribArray(prog.aUv);
          gl.vertexAttribPointer(prog.aUv, 2, gl.FLOAT, false, 0, 0);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, gpuTextures[b.texture]);
          gl.uniform1i(prog.uTex, 0);
        } else if (
          texProg &&
          texProg.aUv >= 0 &&
          texProg.aUv !== untexProg.aPos &&
          texProg.aUv !== untexProg.aColor &&
          typeof gl.disableVertexAttribArray === 'function'
        ) {
          gl.disableVertexAttribArray(texProg.aUv);
        }

        gl.drawArrays(gl.TRIANGLES, 0, b.vertexCount);
      }
    }

    function draw(state) {
      if (disposed || lost || !currentStage || !uploaded || !state || !state.pose) {
        return false;
      }
      if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
        lost = true;
        return false;
      }

      const width = state.width || 320;
      const height = state.height || 240;
      const pixelWidth = Math.max(1, Math.round(state.pixelWidth || width));
      const pixelHeight = Math.max(1, Math.round(state.pixelHeight || height));

      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

      const vp = viewProjection(state.pose, {
        h: state.h,
        width,
        height,
        near: state.near,
        far: state.far
      });
      for (let i = 0; i < 16; i++) mvp32[i] = vp[i];

      gl.viewport(0, 0, pixelWidth, pixelHeight);
      gl.clearColor(0, 0, 0, 0);   // empty places stay see-through: the floor grid shows there
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
      gl.cullFace(gl.BACK);
      gl.disable(gl.BLEND);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const visible = state.visible;

      // Pass 0: behind batches drawn before the stage without depth testing or depth writes
      if (passBehind.length > 0) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        drawBatchList(passBehind, visible, 1);
        gl.depthMask(true);
        gl.enable(gl.DEPTH_TEST);
      }

      // Pass 1: opaque layer 0
      if (passOpaque0.length > 0) {
        drawBatchList(passOpaque0, visible, 1);
      }

      // Pass 2: opaque layer 1 with polygonOffset(-1, -1) and LEQUAL
      if (passOpaque1.length > 0) {
        gl.depthFunc(gl.LEQUAL);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1, -1);
        drawBatchList(passOpaque1, visible, 1);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.depthFunc(gl.LESS);
      }

      // Pass 3: blended batches at alpha 0.5 without depth writes
      if (passBlended.length > 0) {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        // Alpha is summed separately, so a see-through part never opens a hole to the page behind the stage.
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        drawBatchList(passBlended, visible, 0.5);
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }

      return true;
    }

    function onContextLost(ev) {
      if (ev && typeof ev.preventDefault === 'function') {
        ev.preventDefault();
      }
      lost = true;
      uploaded = false;
      texProg = null;
      untexProg = null;
      gpuTextures = [];
      gpuBatches = [];
      passBehind = [];
      passOpaque0 = [];
      passOpaque1 = [];
      passBlended = [];
    }

    function onContextRestored() {
      if (disposed) return;
      lost = false;
      try {
        if (!initPrograms()) {
          lost = true;
          return;
        }
        if (currentStage) {
          uploadStage(currentStage);
        }
      } catch (_) {
        lost = true;
      }
    }

    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', onContextLost);
      canvas.addEventListener('webglcontextrestored', onContextRestored);
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
      }
      freeStageResources();
      if (!lost) {
        if (texProg) gl.deleteProgram(texProg.program);
        if (untexProg) gl.deleteProgram(untexProg.program);
      }
      texProg = null;
      untexProg = null;
      currentStage = null;
    }

    return {
      setStage,
      draw,
      dispose,
      get lost() {
        return lost;
      }
    };
  }

  return { viewProjection, create };
});
