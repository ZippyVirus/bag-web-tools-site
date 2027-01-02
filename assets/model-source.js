/* Browser-safe glTF Binary (.glb) character reader that flattens a model into one welded mesh. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ModelSource = api;
})(globalThis, function (root) {
  'use strict';

  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const BASE64_LUT = new Int8Array(128).fill(-1);
  for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_LUT[BASE64_CHARS.charCodeAt(i)] = i;

  function dep(globalName, modPath, optional) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') {
      try { return require(modPath); } catch (err) { if (!optional) throw err; return null; }
    }
    if (optional) return null;
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before model-source.js)`);
  }

  const getGlbReader = () => dep('GlbReader', './glb-reader.js', false);

  function isNonNegInt(n) {
    return typeof n === 'number' && Number.isInteger(n) && n >= 0;
  }

  function decodeBase64(str) {
    const clean = str.replace(/\s+/g, '');
    const len = clean.length;
    if (len === 0) return new Uint8Array(0);
    let pad = 0;
    if (clean.charCodeAt(len - 1) === 61) pad++;
    if (len > 1 && clean.charCodeAt(len - 2) === 61) pad++;
    const outLen = Math.max(0, ((len * 3) >> 2) - pad);
    const out = new Uint8Array(outLen);
    let p = 0;
    for (let i = 0; i < len; i += 4) {
      const a = clean.charCodeAt(i);
      const b = clean.charCodeAt(i + 1);
      const c = i + 2 < len ? clean.charCodeAt(i + 2) : 61;
      const d = i + 3 < len ? clean.charCodeAt(i + 3) : 61;
      const v0 = a < 128 ? BASE64_LUT[a] : -1;
      const v1 = b < 128 ? BASE64_LUT[b] : -1;
      const v2 = c === 61 ? 0 : (c < 128 ? BASE64_LUT[c] : -1);
      const v3 = d === 61 ? 0 : (d < 128 ? BASE64_LUT[d] : -1);
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
        throw new Error('Invalid base64 data in embedded image URI');
      }
      const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      if (p < outLen) out[p++] = (n >> 16) & 0xff;
      if (p < outLen) out[p++] = (n >> 8) & 0xff;
      if (p < outLen) out[p++] = n & 0xff;
    }
    return out;
  }

  function decodeDataUri(uri, fallbackMime) {
    const comma = uri.indexOf(',');
    if (comma < 0) throw new Error('Malformed data: URI in image');
    const meta = uri.slice(5, comma);
    const payload = uri.slice(comma + 1);
    const isBase64 = /;base64$/i.test(meta);
    const mimeRaw = (isBase64 ? meta.slice(0, -7) : meta).split(';')[0].trim();
    const mimeType = mimeRaw || fallbackMime || 'application/octet-stream';
    if (isBase64) return {bytes: decodeBase64(payload), mimeType};
    const decoded = decodeURIComponent(payload);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i) & 0xff;
    return {bytes, mimeType};
  }

  function det3(m) {
    return (
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8])
    );
  }

  function checkUnsupportedExtensions(js) {
    const req = Array.isArray(js.extensionsRequired) ? js.extensionsRequired : [];
    for (let i = 0; i < req.length; i++) {
      if (req[i] === 'KHR_draco_mesh_compression') {
        throw new Error('This .glb is compressed (Draco). Export it again without mesh compression.');
      }
      if (req[i] === 'EXT_meshopt_compression') {
        throw new Error('This .glb is compressed (Meshopt). Export it again without mesh compression.');
      }
    }
    const views = Array.isArray(js.bufferViews) ? js.bufferViews : [];
    for (let i = 0; i < views.length; i++) {
      if (views[i] && views[i].extensions && views[i].extensions.EXT_meshopt_compression) {
        throw new Error('This .glb is compressed (Meshopt). Export it again without mesh compression.');
      }
    }
  }

  function extractVrmInfo(js, nodeCount) {
    const exts = js.extensions;
    if (!exts || typeof exts !== 'object') return null;

    if (exts.VRMC_vrm && exts.VRMC_vrm.humanoid && exts.VRMC_vrm.humanoid.humanBones) {
      const hb = exts.VRMC_vrm.humanoid.humanBones;
      if (typeof hb === 'object' && !Array.isArray(hb)) {
        const boneNodes = Object.create(null);
        for (const name of Object.keys(hb)) {
          const entry = hb[name];
          if (entry && isNonNegInt(entry.node) && entry.node < nodeCount) {
            boneNodes[name] = entry.node;
          }
        }
        return {version: 1, boneNodes};
      }
    }

    if (exts.VRM && exts.VRM.humanoid && Array.isArray(exts.VRM.humanoid.humanBones)) {
      const hb = exts.VRM.humanoid.humanBones;
      const boneNodes = Object.create(null);
      for (let i = 0; i < hb.length; i++) {
        const entry = hb[i];
        if (entry && typeof entry.bone === 'string' && isNonNegInt(entry.node) && entry.node < nodeCount) {
          boneNodes[entry.bone] = entry.node;
        }
      }
      return {version: 0, boneNodes};
    }

    return null;
  }

  function parseTexTransform(texInfo) {
    const tt = texInfo && texInfo.extensions && texInfo.extensions.KHR_texture_transform;
    if (!tt || typeof tt !== 'object') return null;
    const offset = Array.isArray(tt.offset) && tt.offset.length >= 2 ? tt.offset : [0, 0];
    const scale = Array.isArray(tt.scale) && tt.scale.length >= 2 ? tt.scale : [1, 1];
    const rot = typeof tt.rotation === 'number' ? tt.rotation : 0;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    // glTF KHR_texture_transform: M = T * R * S with column vectors [cos,-sin] and [sin,cos].
    return {
      m00: c * scale[0],
      m01: s * scale[1],
      m02: offset[0],
      m10: -s * scale[0],
      m11: c * scale[1],
      m12: offset[1],
      texCoord: typeof tt.texCoord === 'number' ? tt.texCoord : undefined,
    };
  }

  function readModel(bytes) {
    const {Glb} = getGlbReader();
    const glb = new Glb(bytes);
    const js = glb.js;

    checkUnsupportedExtensions(js);

    const nodes = Array.isArray(js.nodes) ? js.nodes : [];
    const meshes = Array.isArray(js.meshes) ? js.meshes : [];
    const gltfMaterials = Array.isArray(js.materials) ? js.materials : [];
    const gltfTextures = Array.isArray(js.textures) ? js.textures : [];
    const gltfImages = Array.isArray(js.images) ? js.images : [];
    const warnings = [];
    const seenWarnings = new Set();

    function warnOnce(msg) {
      if (!seenWarnings.has(msg)) {
        seenWarnings.add(msg);
        warnings.push(msg);
      }
    }

    const nodeCount = nodes.length;
    const nodeParent = new Int32Array(nodeCount).fill(-1);
    for (let i = 0; i < nodeCount; i++) {
      const ch = nodes[i] && nodes[i].children;
      if (!Array.isArray(ch)) continue;
      for (let k = 0; k < ch.length; k++) {
        const c = ch[k];
        if (!isNonNegInt(c) || c >= nodeCount) {
          throw new Error(`Node ${i} references missing child node ${c}.`);
        }
        nodeParent[c] = i;
      }
    }

    const worldMats = glb.world();

    let sceneRoots;
    if (Array.isArray(js.scenes) && js.scenes.length > 0) {
      const sIdx = js.scene !== undefined && js.scene !== null ? js.scene : 0;
      if (!isNonNegInt(sIdx) || sIdx >= js.scenes.length) {
        throw new Error(`The default scene index (${sIdx}) is out of bounds.`);
      }
      const sc = js.scenes[sIdx];
      sceneRoots = sc && Array.isArray(sc.nodes) ? sc.nodes : [];
    } else {
      sceneRoots = [];
      for (let i = 0; i < nodeCount; i++) {
        if (nodeParent[i] === -1) sceneRoots.push(i);
      }
    }

    const reachableNodes = [];
    const visited = new Uint8Array(nodeCount);
    const stack = [];
    for (let i = sceneRoots.length - 1; i >= 0; i--) {
      const r = sceneRoots[i];
      if (isNonNegInt(r) && r < nodeCount && !visited[r]) stack.push(r);
    }
    while (stack.length > 0) {
      const ni = stack.pop();
      if (visited[ni]) continue;
      visited[ni] = 1;
      reachableNodes.push(ni);
      const ch = nodes[ni] && nodes[ni].children;
      if (Array.isArray(ch)) {
        for (let k = ch.length - 1; k >= 0; k--) {
          const c = ch[k];
          if (isNonNegInt(c) && c < nodeCount && !visited[c]) stack.push(c);
        }
      }
    }

    const images = [];
    const imageMap = new Map();
    const materials = [];
    const materialMap = new Map();
    const matMeta = [];
    let defaultMatIdx = -1;

    function resolveImage(imgIdx) {
      if (imageMap.has(imgIdx)) return imageMap.get(imgIdx);
      if (!isNonNegInt(imgIdx) || imgIdx >= gltfImages.length) {
        warnOnce(`Image ${imgIdx} is missing and was left out.`);
        imageMap.set(imgIdx, -1);
        return -1;
      }
      const im = gltfImages[imgIdx];
      if (!im || typeof im !== 'object') {
        warnOnce(`Image ${imgIdx} is invalid and was left out.`);
        imageMap.set(imgIdx, -1);
        return -1;
      }
      if (im.mimeType === 'image/ktx2') {
        warnOnce(`Texture image "${im.name || imgIdx}" uses KTX2/Basis Universal compression and was left out.`);
        imageMap.set(imgIdx, -1);
        return -1;
      }
      let outEntry = null;
      if (im.bufferView !== undefined) {
        const res = glb.image(imgIdx);
        outEntry = {bytes: res.bytes, mimeType: res.mimeType, name: res.name};
      } else if (typeof im.uri === 'string') {
        if (/^data:/i.test(im.uri)) {
          try {
            const decoded = decodeDataUri(im.uri, im.mimeType || null);
            outEntry = {bytes: decoded.bytes, mimeType: decoded.mimeType, name: im.name ?? null};
          } catch (err) {
            warnOnce(`Embedded image "${im.name || imgIdx}" could not be decoded (${err.message}).`);
          }
        } else {
          warnOnce(`External image "${im.name || im.uri}" was left out because it is not embedded in the .glb.`);
        }
      } else {
        warnOnce(`Image "${im.name || imgIdx}" has no embedded data and was left out.`);
      }
      if (!outEntry) {
        imageMap.set(imgIdx, -1);
        return -1;
      }
      const idx = images.length;
      images.push(outEntry);
      imageMap.set(imgIdx, idx);
      return idx;
    }

    function resolveMaterial(matIdx) {
      if (matIdx === undefined || matIdx === null) {
        if (defaultMatIdx === -1) {
          defaultMatIdx = materials.length;
          materials.push({
            name: 'default',
            image: -1,
            factor: [1, 1, 1, 1],
            alphaMode: 'OPAQUE',
            alphaCutoff: 0.5,
            doubleSided: false,
          });
          matMeta.push({hasTex: false, texCoord: 0, transform: null, underColour: false});
        }
        return defaultMatIdx;
      }
      if (materialMap.has(matIdx)) return materialMap.get(matIdx);
      if (!isNonNegInt(matIdx) || matIdx >= gltfMaterials.length) {
        const fallback = resolveMaterial(undefined);
        materialMap.set(matIdx, fallback);
        return fallback;
      }

      const m = gltfMaterials[matIdx] || {};
      const pbr = m.pbrMetallicRoughness || null;
      const sg = m.extensions && m.extensions.KHR_materials_pbrSpecularGlossiness || null;

      let factor = [1, 1, 1, 1];
      if (pbr && Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 4) {
        factor = [pbr.baseColorFactor[0], pbr.baseColorFactor[1], pbr.baseColorFactor[2], pbr.baseColorFactor[3]];
      } else if (sg && Array.isArray(sg.diffuseFactor) && sg.diffuseFactor.length >= 4) {
        factor = [sg.diffuseFactor[0], sg.diffuseFactor[1], sg.diffuseFactor[2], sg.diffuseFactor[3]];
      }

      const alphaMode = m.alphaMode === 'MASK' || m.alphaMode === 'BLEND' ? m.alphaMode : 'OPAQUE';
      const alphaCutoff = typeof m.alphaCutoff === 'number' ? m.alphaCutoff : 0.5;
      if (alphaMode === 'BLEND' && factor[3] === 0) {
        materialMap.set(matIdx, -2);
        return -2;
      }

      let texInfo = null;
      if (pbr && pbr.baseColorTexture) {
        texInfo = pbr.baseColorTexture;
      } else if (sg && sg.diffuseTexture) {
        texInfo = sg.diffuseTexture;
      }

      let outImg = -1;
      let hasTex = false;
      let texCoord = 0;
      let transform = null;

      if (texInfo && typeof texInfo === 'object') {
        hasTex = true;
        transform = parseTexTransform(texInfo);
        texCoord = transform && transform.texCoord !== undefined
          ? transform.texCoord
          : (typeof texInfo.texCoord === 'number' ? texInfo.texCoord : 0);

        const texIdx = texInfo.index;
        if (!isNonNegInt(texIdx) || texIdx >= gltfTextures.length) {
          warnOnce(`Material "${m.name || matIdx}" references a missing texture (${texIdx}).`);
        } else {
          const tex = gltfTextures[texIdx] || {};
          const texExt = tex.extensions || {};
          if (texExt.EXT_texture_webp && isNonNegInt(texExt.EXT_texture_webp.source)) {
            outImg = resolveImage(texExt.EXT_texture_webp.source);
          } else if (texExt.KHR_texture_basisu) {
            warnOnce(`Texture ${texIdx} uses KTX2/Basis Universal compression and was left out.`);
            outImg = -1;
          } else if (tex.source !== undefined) {
            outImg = resolveImage(tex.source);
          } else {
            warnOnce(`Texture ${texIdx} has no image source and was left out.`);
            outImg = -1;
          }
        }
      }

      const rule = m.extras && typeof m.extras.bag2_colour_rule === 'string' ? m.extras.bag2_colour_rule : '';
      const underColour = rule.startsWith('mix(COLOR_1');

      const outIdx = materials.length;
      materials.push({
        name: typeof m.name === 'string' ? m.name : `material_${matIdx}`,
        image: outImg,
        factor,
        alphaMode,
        alphaCutoff,
        doubleSided: Boolean(m.doubleSided),
      });
      matMeta.push({hasTex, texCoord, transform, underColour});
      materialMap.set(matIdx, outIdx);
      return outIdx;
    }

    const skinCache = new Map();
    function getSkin(skinIdx) {
      if (skinCache.has(skinIdx)) return skinCache.get(skinIdx);
      const s = glb.skin(skinIdx);
      skinCache.set(skinIdx, s);
      return s;
    }

    // Collect reachable mesh nodes and skins referenced by usable primitives.
    const meshNodeEntries = [];
    const jointNodeSet = new Set();
    const warnedMorphMeshes = new Set();

    function addJointWithAncestors(ni) {
      let cur = ni;
      while (cur >= 0 && !jointNodeSet.has(cur)) {
        jointNodeSet.add(cur);
        cur = nodeParent[cur];
      }
    }

    // When a model has several shapes of one hand (hand_left_A/B/C), keep only shape A.
    const handShapeRe = /^(hand_(?:left|right))_([A-Z])$/;
    const handGroups = new Map();
    for (let i = 0; i < reachableNodes.length; i++) {
      const ni = reachableNodes[i];
      const node = nodes[ni];
      if (!node || node.mesh === undefined || !isNonNegInt(node.mesh) || node.mesh >= meshes.length) continue;
      const mesh = meshes[node.mesh];
      const name = typeof node.name === 'string' && node.name ? node.name : (mesh && typeof mesh.name === 'string' ? mesh.name : '');
      const m = handShapeRe.exec(name);
      if (!m) continue;
      let list = handGroups.get(m[1]);
      if (!list) { list = []; handGroups.set(m[1], list); }
      list.push({ni, shape: m[2], name});
    }
    const skipHandNodes = new Set();
    const skippedHandNames = [];
    for (const list of handGroups.values()) {
      if (list.length > 1 && list.some(h => h.shape === 'A')) {
        for (const h of list) {
          if (h.shape !== 'A') {
            skipHandNodes.add(h.ni);
            skippedHandNames.push(h.name);
          }
        }
      }
    }
    if (skippedHandNames.length > 0) {
      warnOnce(`Used only shape A for the hands (skipped ${skippedHandNames.join(', ')}).`);
    }

    for (let i = 0; i < reachableNodes.length; i++) {
      const ni = reachableNodes[i];
      if (skipHandNodes.has(ni)) continue;
      const node = nodes[ni];
      if (!node || node.mesh === undefined) continue;
      if (!isNonNegInt(node.mesh) || node.mesh >= meshes.length) {
        throw new Error(`Node ${ni} references missing mesh ${node.mesh}.`);
      }
      const mesh = meshes[node.mesh];
      if (!mesh || !Array.isArray(mesh.primitives)) continue;

      if (Array.isArray(node.weights) && node.weights.some(w => w !== 0)) {
        warnOnce(`Morph targets on node "${node.name || ni}" were ignored.`);
      }
      if (!warnedMorphMeshes.has(node.mesh) && Array.isArray(mesh.weights) && mesh.weights.some(w => w !== 0)) {
        warnedMorphMeshes.add(node.mesh);
        warnOnce(`Morph targets on mesh "${mesh.name || node.mesh}" were ignored.`);
      }

      const usablePrims = [];
      let usesSkin = false;
      for (let pi = 0; pi < mesh.primitives.length; pi++) {
        const prim = mesh.primitives[pi];
        if (!prim || typeof prim !== 'object') continue;
        if (prim.extensions && prim.extensions.KHR_draco_mesh_compression) {
          throw new Error('This .glb is compressed (Draco). Export it again without mesh compression.');
        }
        const mode = prim.mode === undefined ? 4 : prim.mode;
        if (mode !== 4 && mode !== 5 && mode !== 6) {
          warnOnce(`Skipped a non-triangle primitive (mode ${mode}) in mesh "${mesh.name || node.mesh}".`);
          continue;
        }
        if (!prim.attributes || prim.attributes.POSITION === undefined) continue;
        const matIdx = resolveMaterial(prim.material);
        if (matIdx === -2) continue;
        const isSkinned = (
          node.skin !== undefined &&
          prim.attributes.JOINTS_0 !== undefined &&
          prim.attributes.WEIGHTS_0 !== undefined
        );
        if (isSkinned) usesSkin = true;
        usablePrims.push({prim, mode, matIdx, isSkinned});
      }

      if (usablePrims.length > 0) {
        meshNodeEntries.push({ni, meshIdx: node.mesh, skinIdx: node.skin, usablePrims});
        if (usesSkin) {
          const skinObj = getSkin(node.skin);
          for (let j = 0; j < skinObj.joints.length; j++) {
            addJointWithAncestors(skinObj.joints[j]);
          }
        }
      }
    }

    const vrmInfo = extractVrmInfo(js, nodeCount);
    if (vrmInfo) {
      for (const name of Object.keys(vrmInfo.boneNodes)) {
        addJointWithAncestors(vrmInfo.boneNodes[name]);
      }
    }

    // Build joints array in topological order (parents always before children).
    const joints = [];
    const nodeToJoint = new Int32Array(nodeCount).fill(-1);
    if (jointNodeSet.size > 0) {
      const jointChildren = new Map();
      const jointRoots = [];
      const sortedJointNodes = Array.from(jointNodeSet).sort((a, b) => a - b);
      for (let i = 0; i < sortedJointNodes.length; i++) {
        const ni = sortedJointNodes[i];
        const p = nodeParent[ni];
        if (p >= 0 && jointNodeSet.has(p)) {
          let list = jointChildren.get(p);
          if (!list) { list = []; jointChildren.set(p, list); }
          list.push(ni);
        } else {
          jointRoots.push(ni);
        }
      }

      const queue = jointRoots;
      for (let head = 0; head < queue.length; head++) {
        const ni = queue[head];
        const p = nodeParent[ni];
        const w = worldMats[ni];
        nodeToJoint[ni] = joints.length;
        joints.push({
          name: nodes[ni] && typeof nodes[ni].name === 'string' ? nodes[ni].name : `node_${ni}`,
          parent: p >= 0 ? nodeToJoint[p] : -1,
          position: [w[3], w[7], w[11]],
          node: ni,
        });
        const ch = jointChildren.get(ni);
        if (ch) {
          for (let k = 0; k < ch.length; k++) queue.push(ch[k]);
        }
      }
    }

    let vrm = null;
    if (vrmInfo) {
      const bones = {};
      for (const name of Object.keys(vrmInfo.boneNodes)) {
        bones[name] = nodeToJoint[vrmInfo.boneNodes[name]];
      }
      vrm = {version: vrmInfo.version, bones};
    }

    function nearestJoint(ni) {
      let cur = ni;
      while (cur >= 0) {
        if (nodeToJoint[cur] >= 0) return nodeToJoint[cur];
        cur = nodeParent[cur];
      }
      return -1;
    }

    // Reused scratch arrays for merging up to 8 influences per skinned vertex.
    const candJ = new Int32Array(8);
    const candW = new Float64Array(8);

    const accCache = new Map();
    function getAcc(idx) {
      let a = accCache.get(idx);
      if (!a) {
        a = glb.acc(idx);
        accCache.set(idx, a);
      }
      return a;
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const primRecords = [];
    let totalRawTris = 0;

    for (let ei = 0; ei < meshNodeEntries.length; ei++) {
      const entry = meshNodeEntries[ei];
      const worldMat = worldMats[entry.ni];
      const mirrored = det3(worldMat) < 0;
      const staticJoint = nearestJoint(entry.ni);

      for (let pi = 0; pi < entry.usablePrims.length; pi++) {
        const {prim, mode, matIdx, isSkinned} = entry.usablePrims[pi];
        const attrs = prim.attributes;
        const posAcc = getAcc(attrs.POSITION);
        if (posAcc.type !== 'VEC3') {
          throw new Error('A mesh POSITION attribute is not VEC3.');
        }
        const vertCount = posAcc.count;
        const rawPos = posAcc.data;

        // Build triangle index list for this primitive.
        let srcIdx;
        let srcCount;
        if (prim.indices !== undefined) {
          const iAcc = getAcc(prim.indices);
          if (iAcc.type !== 'SCALAR') throw new Error('A mesh index accessor is not SCALAR.');
          srcCount = iAcc.count;
          srcIdx = new Uint32Array(srcCount);
          const idata = iAcc.data;
          for (let k = 0; k < srcCount; k++) srcIdx[k] = idata[k];
        } else {
          srcCount = vertCount;
          srcIdx = null;
        }

        let triCount = 0;
        if (mode === 4) triCount = Math.floor(srcCount / 3);
        else if (srcCount >= 3) triCount = srcCount - 2;
        if (triCount <= 0) continue;

        const tris = new Uint32Array(triCount * 3);
        const flip = !isSkinned && mirrored;
        const getIdx = srcIdx ? (k => srcIdx[k]) : (k => k);
        if (mode === 4) {
          for (let t = 0; t < triCount; t++) {
            const b = t * 3;
            const i0 = getIdx(b);
            const i1 = getIdx(b + 1);
            const i2 = getIdx(b + 2);
            if (flip) {
              tris[b] = i0; tris[b + 1] = i2; tris[b + 2] = i1;
            } else {
              tris[b] = i0; tris[b + 1] = i1; tris[b + 2] = i2;
            }
          }
        } else if (mode === 5) {
          for (let t = 0; t < triCount; t++) {
            const b = t * 3;
            const i0 = getIdx(t);
            const i1 = getIdx(t + 1);
            const i2 = getIdx(t + 2);
            const swapOdd = (t & 1) === 1;
            const a = swapOdd ? i1 : i0;
            const c = swapOdd ? i0 : i1;
            if (flip) {
              tris[b] = a; tris[b + 1] = i2; tris[b + 2] = c;
            } else {
              tris[b] = a; tris[b + 1] = c; tris[b + 2] = i2;
            }
          }
        } else {
          const i0 = getIdx(0);
          for (let t = 0; t < triCount; t++) {
            const b = t * 3;
            const i1 = getIdx(t + 1);
            const i2 = getIdx(t + 2);
            if (flip) {
              tris[b] = i0; tris[b + 1] = i2; tris[b + 2] = i1;
            } else {
              tris[b] = i0; tris[b + 1] = i1; tris[b + 2] = i2;
            }
          }
        }

        for (let k = 0; k < tris.length; k++) {
          if (tris[k] >= vertCount) {
            throw new Error(`Mesh triangle references vertex ${tris[k]} out of range (count ${vertCount}).`);
          }
        }

        const outPos = new Float64Array(vertCount * 3);
        let jIdx = null;
        let jW = null;

        if (isSkinned) {
          const skinObj = getSkin(entry.skinIdx);
          const skinJM = skinObj.jointMatrices;
          const skinLen = skinObj.joints.length;
          const skinToOut = new Int32Array(skinLen);
          for (let k = 0; k < skinLen; k++) skinToOut[k] = nodeToJoint[skinObj.joints[k]];

          const j0Acc = getAcc(attrs.JOINTS_0);
          const w0Acc = getAcc(attrs.WEIGHTS_0);
          const j0 = j0Acc.data;
          const w0 = w0Acc.data;
          const hasSet1 = attrs.JOINTS_1 !== undefined && attrs.WEIGHTS_1 !== undefined;
          const j1 = hasSet1 ? getAcc(attrs.JOINTS_1).data : null;
          const w1 = hasSet1 ? getAcc(attrs.WEIGHTS_1).data : null;

          jIdx = new Int32Array(vertCount * 4);
          jW = new Float64Array(vertCount * 4);

          for (let v = 0; v < vertCount; v++) {
            const pBase = v * 3;
            const wBase = v * 4;
            const px = rawPos[pBase];
            const py = rawPos[pBase + 1];
            const pz = rawPos[pBase + 2];

            let sx = 0, sy = 0, sz = 0, totalW = 0;
            let candCount = 0;

            for (let pass = 0; pass < (hasSet1 ? 2 : 1); pass++) {
              const ja = pass === 0 ? j0 : j1;
              const wa = pass === 0 ? w0 : w1;
              for (let c = 0; c < 4; c++) {
                const w = wa[wBase + c];
                if (!(w > 0) || !Number.isFinite(w)) continue;
                const sj = Math.trunc(ja[wBase + c]);
                if (sj < 0 || sj >= skinLen) continue;
                const m = skinJM[sj];
                sx += w * (m[0] * px + m[1] * py + m[2] * pz + m[3]);
                sy += w * (m[4] * px + m[5] * py + m[6] * pz + m[7]);
                sz += w * (m[8] * px + m[9] * py + m[10] * pz + m[11]);
                totalW += w;

                const oj = skinToOut[sj];
                let merged = false;
                for (let q = 0; q < candCount; q++) {
                  if (candJ[q] === oj) {
                    candW[q] += w;
                    merged = true;
                    break;
                  }
                }
                if (!merged) {
                  candJ[candCount] = oj;
                  candW[candCount] = w;
                  candCount++;
                }
              }
            }

            if (totalW > 0) {
              const inv = 1 / totalW;
              outPos[pBase] = sx * inv;
              outPos[pBase + 1] = sy * inv;
              outPos[pBase + 2] = sz * inv;
            } else {
              outPos[pBase] = px;
              outPos[pBase + 1] = py;
              outPos[pBase + 2] = pz;
            }

            // Sort candidate influences descending by weight (tie-break ascending by joint index).
            for (let a = 1; a < candCount; a++) {
              const kw = candW[a];
              const kj = candJ[a];
              let b = a - 1;
              while (b >= 0 && (candW[b] < kw || (candW[b] === kw && candJ[b] > kj))) {
                candW[b + 1] = candW[b];
                candJ[b + 1] = candJ[b];
                b--;
              }
              candW[b + 1] = kw;
              candJ[b + 1] = kj;
            }

            const keep = candCount > 4 ? 4 : candCount;
            let keepSum = 0;
            for (let c = 0; c < keep; c++) keepSum += candW[c];
            const invKeep = keepSum > 0 ? 1 / keepSum : 0;
            for (let c = 0; c < 4; c++) {
              if (c < keep && keepSum > 0) {
                jIdx[wBase + c] = candJ[c];
                jW[wBase + c] = candW[c] * invKeep;
              } else {
                jIdx[wBase + c] = -1;
                jW[wBase + c] = 0;
              }
            }
          }
        } else {
          const m = worldMat;
          for (let v = 0; v < vertCount; v++) {
            const pBase = v * 3;
            const px = rawPos[pBase];
            const py = rawPos[pBase + 1];
            const pz = rawPos[pBase + 2];
            outPos[pBase] = m[0] * px + m[1] * py + m[2] * pz + m[3];
            outPos[pBase + 1] = m[4] * px + m[5] * py + m[6] * pz + m[7];
            outPos[pBase + 2] = m[8] * px + m[9] * py + m[10] * pz + m[11];
          }
        }

        for (let v = 0; v < vertCount; v++) {
          const pBase = v * 3;
          const x = outPos[pBase];
          const y = outPos[pBase + 1];
          const z = outPos[pBase + 2];
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
        }

        let colData = null;
        let colStride = 0;
        if (attrs.COLOR_0 !== undefined) {
          const colAcc = getAcc(attrs.COLOR_0);
          colData = colAcc.data;
          colStride = colAcc.numComponents;
        }

        let uvData = null;
        const mm = matMeta[matIdx];
        let uvTransform = null;
        if (mm.hasTex) {
          const tcAttr = `TEXCOORD_${mm.texCoord}`;
          if (attrs[tcAttr] !== undefined) {
            const uvAcc = getAcc(attrs[tcAttr]);
            if (uvAcc.type === 'VEC2') {
              uvData = uvAcc.data;
              uvTransform = mm.transform;
            }
          }
        }

        let col1Data = null;
        let col1Stride = 0;
        if (mm.underColour && attrs.COLOR_1 !== undefined) {
          const col1Acc = getAcc(attrs.COLOR_1);
          col1Data = col1Acc.data;
          col1Stride = col1Acc.numComponents;
        }

        primRecords.push({
          vertCount,
          pos: outPos,
          isSkinned,
          staticJoint,
          jIdx,
          jW,
          tris,
          triCount,
          matIdx,
          colData,
          colStride,
          col1Data,
          col1Stride,
          uvData,
          uvTransform,
        });
        totalRawTris += triCount;
      }
    }

    if (totalRawTris === 0) {
      throw new Error('This .glb contains no usable triangles.');
    }

    const diag = Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) : 0;
    const invStep = 1 / (diag > 0 ? diag * 1e-6 : 1e-6);

    const weldMap = new Map();
    const outPosList = [];
    const outJIdxList = [];
    const outJWList = [];
    let outVertCount = 0;

    // Worst-case allocation, trimmed via subarray if any triangles are dropped.
    const outTris = new Uint32Array(totalRawTris * 3);
    const outTriMat = new Int32Array(totalRawTris);
    const outColours = new Float64Array(totalRawTris * 9);
    const hasUnder = primRecords.some(r => r.col1Data !== null);
    const outUnder = hasUnder ? new Float64Array(totalRawTris * 9) : null;
    const outUvs = new Float64Array(totalRawTris * 6);
    let outTriCount = 0;

    function weldKey(rec, v) {
      const pBase = v * 3;
      const rx = Math.round(rec.pos[pBase] * invStep) || 0;
      const ry = Math.round(rec.pos[pBase + 1] * invStep) || 0;
      const rz = Math.round(rec.pos[pBase + 2] * invStep) || 0;
      if (!rec.isSkinned) {
        return `${rx},${ry},${rz}|${rec.staticJoint}`;
      }
      const wBase = v * 4;
      const ji = rec.jIdx;
      const jw = rec.jW;
      const j0 = ji[wBase];
      if (j0 < 0) return `${rx},${ry},${rz}|-1`;
      let key = `${rx},${ry},${rz}|${j0}:${Math.round(jw[wBase] * 1e6) || 0}`;
      for (let c = 1; c < 4; c++) {
        const jc = ji[wBase + c];
        if (jc < 0) break;
        key += `,${jc}:${Math.round(jw[wBase + c] * 1e6) || 0}`;
      }
      return key;
    }

    function internVertex(rec, v, localMap, key) {
      let outV = localMap[v];
      if (outV !== -1) return outV;
      const k = key !== undefined ? key : weldKey(rec, v);
      const hit = weldMap.get(k);
      if (hit !== undefined) {
        localMap[v] = hit;
        return hit;
      }
      outV = outVertCount++;
      weldMap.set(k, outV);
      localMap[v] = outV;

      const pBase = v * 3;
      outPosList.push(rec.pos[pBase], rec.pos[pBase + 1], rec.pos[pBase + 2]);
      if (rec.isSkinned) {
        const wBase = v * 4;
        outJIdxList.push(rec.jIdx[wBase], rec.jIdx[wBase + 1], rec.jIdx[wBase + 2], rec.jIdx[wBase + 3]);
        outJWList.push(rec.jW[wBase], rec.jW[wBase + 1], rec.jW[wBase + 2], rec.jW[wBase + 3]);
      } else if (rec.staticJoint >= 0) {
        outJIdxList.push(rec.staticJoint, -1, -1, -1);
        outJWList.push(1, 0, 0, 0);
      } else {
        outJIdxList.push(-1, -1, -1, -1);
        outJWList.push(0, 0, 0, 0);
      }
      return outV;
    }

    for (let ri = 0; ri < primRecords.length; ri++) {
      const rec = primRecords[ri];
      const pos = rec.pos;
      const tris = rec.tris;
      const localMap = new Int32Array(rec.vertCount).fill(-1);
      const localKeys = new Array(rec.vertCount);
      const colData = rec.colData;
      const colStride = rec.colStride;
      const col1Data = rec.col1Data;
      const col1Stride = rec.col1Stride;
      const uvData = rec.uvData;
      const tr = rec.uvTransform;

      for (let t = 0; t < rec.triCount; t++) {
        const tb = t * 3;
        const i0 = tris[tb];
        const i1 = tris[tb + 1];
        const i2 = tris[tb + 2];
        if (i0 === i1 || i1 === i2 || i0 === i2) continue;

        const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
        if (
          !Number.isFinite(pos[p0]) || !Number.isFinite(pos[p0 + 1]) || !Number.isFinite(pos[p0 + 2]) ||
          !Number.isFinite(pos[p1]) || !Number.isFinite(pos[p1 + 1]) || !Number.isFinite(pos[p1 + 2]) ||
          !Number.isFinite(pos[p2]) || !Number.isFinite(pos[p2 + 1]) || !Number.isFinite(pos[p2 + 2])
        ) {
          continue;
        }

        // Resolve weld keys before interning so degenerate triangles never leave orphan vertices.
        let k0, k1, k2;
        if (localMap[i0] === -1) {
          k0 = localKeys[i0];
          if (k0 === undefined) { k0 = weldKey(rec, i0); localKeys[i0] = k0; }
        }
        if (localMap[i1] === -1) {
          k1 = localKeys[i1];
          if (k1 === undefined) { k1 = weldKey(rec, i1); localKeys[i1] = k1; }
        }
        if (localMap[i2] === -1) {
          k2 = localKeys[i2];
          if (k2 === undefined) { k2 = weldKey(rec, i2); localKeys[i2] = k2; }
        }
        if (
          (k0 !== undefined && k0 === k1) ||
          (k1 !== undefined && k1 === k2) ||
          (k0 !== undefined && k0 === k2)
        ) {
          continue;
        }
        const v0 = localMap[i0] !== -1 ? localMap[i0] : (weldMap.has(k0) ? weldMap.get(k0) : -1);
        const v1 = localMap[i1] !== -1 ? localMap[i1] : (weldMap.has(k1) ? weldMap.get(k1) : -1);
        const v2 = localMap[i2] !== -1 ? localMap[i2] : (weldMap.has(k2) ? weldMap.get(k2) : -1);
        if (
          (v0 !== -1 && (v0 === v1 || v0 === v2)) ||
          (v1 !== -1 && v1 === v2)
        ) {
          continue;
        }

        const ov0 = internVertex(rec, i0, localMap, k0);
        const ov1 = internVertex(rec, i1, localMap, k1);
        const ov2 = internVertex(rec, i2, localMap, k2);
        if (ov0 === ov1 || ov1 === ov2 || ov0 === ov2) continue;

        const ob = outTriCount * 3;
        outTris[ob] = ov0;
        outTris[ob + 1] = ov1;
        outTris[ob + 2] = ov2;
        outTriMat[outTriCount] = rec.matIdx;

        const cb = outTriCount * 9;
        if (colData) {
          const c0 = i0 * colStride, c1 = i1 * colStride, c2 = i2 * colStride;
          outColours[cb] = colData[c0];
          outColours[cb + 1] = colData[c0 + 1];
          outColours[cb + 2] = colData[c0 + 2];
          outColours[cb + 3] = colData[c1];
          outColours[cb + 4] = colData[c1 + 1];
          outColours[cb + 5] = colData[c1 + 2];
          outColours[cb + 6] = colData[c2];
          outColours[cb + 7] = colData[c2 + 1];
          outColours[cb + 8] = colData[c2 + 2];
        } else {
          outColours[cb] = 1; outColours[cb + 1] = 1; outColours[cb + 2] = 1;
          outColours[cb + 3] = 1; outColours[cb + 4] = 1; outColours[cb + 5] = 1;
          outColours[cb + 6] = 1; outColours[cb + 7] = 1; outColours[cb + 8] = 1;
        }

        if (outUnder) {
          if (col1Data) {
            const c0 = i0 * col1Stride, c1 = i1 * col1Stride, c2 = i2 * col1Stride;
            outUnder[cb] = col1Data[c0];
            outUnder[cb + 1] = col1Data[c0 + 1];
            outUnder[cb + 2] = col1Data[c0 + 2];
            outUnder[cb + 3] = col1Data[c1];
            outUnder[cb + 4] = col1Data[c1 + 1];
            outUnder[cb + 5] = col1Data[c1 + 2];
            outUnder[cb + 6] = col1Data[c2];
            outUnder[cb + 7] = col1Data[c2 + 1];
            outUnder[cb + 8] = col1Data[c2 + 2];
          } else {
            outUnder[cb] = NaN; outUnder[cb + 1] = NaN; outUnder[cb + 2] = NaN;
            outUnder[cb + 3] = NaN; outUnder[cb + 4] = NaN; outUnder[cb + 5] = NaN;
            outUnder[cb + 6] = NaN; outUnder[cb + 7] = NaN; outUnder[cb + 8] = NaN;
          }
        }

        const ub = outTriCount * 6;
        if (uvData) {
          const u0 = uvData[i0 * 2], w0 = uvData[i0 * 2 + 1];
          const u1 = uvData[i1 * 2], w1 = uvData[i1 * 2 + 1];
          const u2 = uvData[i2 * 2], w2 = uvData[i2 * 2 + 1];
          if (tr) {
            outUvs[ub] = tr.m00 * u0 + tr.m01 * w0 + tr.m02;
            outUvs[ub + 1] = tr.m10 * u0 + tr.m11 * w0 + tr.m12;
            outUvs[ub + 2] = tr.m00 * u1 + tr.m01 * w1 + tr.m02;
            outUvs[ub + 3] = tr.m10 * u1 + tr.m11 * w1 + tr.m12;
            outUvs[ub + 4] = tr.m00 * u2 + tr.m01 * w2 + tr.m02;
            outUvs[ub + 5] = tr.m10 * u2 + tr.m11 * w2 + tr.m12;
          } else {
            outUvs[ub] = u0; outUvs[ub + 1] = w0;
            outUvs[ub + 2] = u1; outUvs[ub + 3] = w1;
            outUvs[ub + 4] = u2; outUvs[ub + 5] = w2;
          }
        }

        outTriCount++;
      }
    }

    if (outTriCount === 0) {
      throw new Error('This .glb contains no usable triangles.');
    }

    const finalTris = outTriCount === totalRawTris ? outTris : outTris.slice(0, outTriCount * 3);
    const finalTriMat = outTriCount === totalRawTris ? outTriMat : outTriMat.slice(0, outTriCount);
    const finalColours = outTriCount === totalRawTris ? outColours : outColours.slice(0, outTriCount * 9);
    const finalUnder = outUnder ? (outTriCount === totalRawTris ? outUnder : outUnder.slice(0, outTriCount * 9)) : null;
    const finalUvs = outTriCount === totalRawTris ? outUvs : outUvs.slice(0, outTriCount * 6);

    return {
      positions: Float64Array.from(outPosList),
      jointIndex: Int32Array.from(outJIdxList),
      jointWeight: Float64Array.from(outJWList),
      colours: finalColours,
      underColours: finalUnder,
      uvs: finalUvs,
      triangles: finalTris,
      triMaterial: finalTriMat,
      materials,
      images,
      joints,
      vrm,
      stats: {
        vertices: outVertCount,
        triangles: outTriCount,
        meshes: meshNodeEntries.length,
      },
      warnings,
    };
  }

  return {
    readModel,
  };
});
