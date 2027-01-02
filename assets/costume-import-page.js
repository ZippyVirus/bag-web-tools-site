/* Browser-safe logic for the costume importer page; no DOM. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CostumeImportPage = api;
})(globalThis, function (root) {
  'use strict';

  function dep(globalName, modPath) {
    if (root && root[globalName]) return root[globalName];
    if (typeof require === 'function') return require(modPath);
    throw new Error(`${globalName} is required (load ${modPath.replace('./', '')} before costume-import-page.js)`);
  }

  const getModelEncode = () => dep('ModelEncode', './model-encode.js');
  const getGlbReader = () => dep('GlbReader', './glb-reader.js');

  // Mirrors local-catalog.js (which does not export RETAIL_NAMES) for retail
  // BUST2.BIN files opened without a catalog. When a catalog is supplied,
  // dancer names and row numbers always come from the catalog itself.
  const RETAIL_NAMES = Object.freeze([
    'Heat', 'Strike', 'Comet', 'Tsutomu', 'Kelly', 'Shorty', 'Pander', 'Kitty-N', 'Hiro',
    'Bi-O', 'Capoeira', 'Robo-Z Gold', 'Columbo', 'Sushi Boy', 'Chichi & Sally',
    'Michael Doi', 'McLoad', 'Hustle Kong',
  ]);
  const COSTUME_LABELS = Object.freeze(['Main costume', 'Second costume']);
  const RETAIL_MODEL_BASES = Object.freeze([123, 195]);
  // Model rows are not in character order: entry n is the id whose rows are base + 2n (read from SLUS_011.59).
  const RETAIL_ROW_ORDER = Object.freeze([9, 10, 2, 0, 8, 4, 7, 6, 11, 5, 1, 3, 14, 12, 17, 16, 15, 13]);

  function toU8(input, label) {
    if (input instanceof Uint8Array) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new Error(`${label}: expected Uint8Array, ArrayBufferView, or ArrayBuffer`);
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function contentHashKey(u8) {
    let h = 0x811c9dc5;
    for (let i = 0; i < u8.length; i++) {
      h ^= u8[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${u8.length}:${h}`;
  }

  function isNonNegInt(v) {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0;
  }

  function rowPresent(toc, binLen, row) {
    if (!isNonNegInt(row) || row >= toc.length) return false;
    const [off, size] = toc[row];
    return size > 0 && off + size <= binLen;
  }

  function rowSlice(bin, toc, row) {
    if (!isNonNegInt(row) || row >= toc.length) {
      throw new Error(`archive row ${row} is out of range [0, ${toc.length})`);
    }
    const [off, size] = toc[row];
    if (off + size > bin.length) {
      throw new Error(`archive row ${row} [${off}..${off + size}) exceeds buffer length ${bin.length}`);
    }
    return bin.subarray(off, off + size);
  }

  // ---------------------------------------------------------------- 1. listSlots
  function annotateShared(slots) {
    for (let i = 0; i < slots.length; i++) {
      const a = slots[i];
      const mSet = new Set(a.modelRows);
      const tSet = new Set(a.textureRows);
      for (let j = 0; j < slots.length; j++) {
        if (i === j) continue;
        const b = slots[j];
        if (b.modelRows.some(r => mSet.has(r))) {
          a.sharedModel.push({dancer: b.dancer, costume: b.costume});
        }
        if (b.textureRows.some(r => tSet.has(r))) {
          a.sharedTextures.push({dancer: b.dancer, costume: b.costume});
        }
      }
    }
  }

  function listSlots(binBytes, catalog) {
    const bin = toU8(binBytes, 'listSlots: binBytes');
    const ME = getModelEncode();
    const toc = ME.toc(bin);
    const slots = [];
    const skipped = [];

    const checkAndPush = (id, cid, dancer, costume, modelRows, textureRows) => {
      if (typeof cid !== 'number' || !Number.isInteger(cid) || !ME.KNOWN_IDS.has(cid)) {
        skipped.push({
          id,
          cid,
          dancer,
          costume,
          modelRows,
          textureRows,
          reason: `Character id ${cid} is not known to the importer yet, so its memory budget cannot be checked.`,
        });
        return;
      }
      const missingRows = [];
      for (const r of [modelRows[0], modelRows[1], textureRows[0], textureRows[1]]) {
        if (!rowPresent(toc, bin.length, r) && !missingRows.includes(r)) {
          missingRows.push(r);
        }
      }
      if (missingRows.length > 0) {
        skipped.push({
          id,
          cid,
          dancer,
          costume,
          modelRows,
          textureRows,
          missingRows,
          reason: `Archive is missing row(s) ${missingRows.join(', ')}.`,
        });
        return;
      }
      if (modelRows[1] !== modelRows[0]) {
        let sameModel = false;
        try {
          const k1 = ME.kids(rowSlice(bin, toc, modelRows[0]));
          const k2 = ME.kids(rowSlice(bin, toc, modelRows[1]));
          sameModel = k1.length > 0 && k2.length > 0 && bytesEqual(k1[0], k2[0]);
        } catch (_) {
          sameModel = false;
        }
        if (!sameModel) {
          skipped.push({
            id,
            cid,
            dancer,
            costume,
            modelRows,
            textureRows,
            reason: `Player 2's model row (${modelRows[1]}) does not hold the same model as Player 1's (${modelRows[0]}).`,
          });
          return;
        }
      }
      slots.push({
        id,
        cid,
        dancer,
        costume,
        modelRows,
        textureRows,
        sharedModel: [],
        sharedTextures: [],
      });
    };

    if (catalog === undefined || catalog === null) {
      for (let cid = 0; cid < RETAIL_NAMES.length; cid++) {
        const dancer = RETAIL_NAMES[cid];
        for (let ci = 0; ci < RETAIL_MODEL_BASES.length; ci++) {
          const p1 = RETAIL_MODEL_BASES[ci] + 2 * RETAIL_ROW_ORDER.indexOf(cid);
          const modelRows = [p1, p1 + 1];
          const textureRows = [p1 - 36, p1 - 35];
          checkAndPush(`${cid}:${ci}`, cid, dancer, COSTUME_LABELS[ci], modelRows, textureRows);
        }
      }
      annotateShared(slots);
      return {slots, skipped};
    }

    if (typeof catalog !== 'object' || !Array.isArray(catalog.characters)) {
      throw new Error('listSlots: catalog must be an object with a characters array');
    }

    for (let chIdx = 0; chIdx < catalog.characters.length; chIdx++) {
      const ch = catalog.characters[chIdx];
      if (!ch || typeof ch !== 'object') {
        skipped.push({
          id: String(chIdx),
          dancer: '',
          costume: '',
          reason: `Catalog character entry ${chIdx} is invalid.`,
        });
        continue;
      }
      const cid = ch.id !== undefined && ch.id !== null ? ch.id : chIdx;
      const dancer = typeof ch.name === 'string' && ch.name.trim() ? ch.name.trim() : '';
      if (!dancer) {
        skipped.push({
          id: String(cid),
          dancer: '',
          costume: '',
          reason: `Character ${cid} has no dancer name in the catalog.`,
        });
        continue;
      }
      if (!Array.isArray(ch.costumes) || ch.costumes.length === 0) {
        skipped.push({
          id: String(cid),
          dancer,
          costume: '',
          reason: `${dancer} has no costumes listed in the catalog.`,
        });
        continue;
      }
      for (let ci = 0; ci < ch.costumes.length; ci++) {
        const cos = ch.costumes[ci];
        const id = `${cid}:${ci}`;
        const costume = cos && typeof cos.label === 'string' && cos.label.trim() ? cos.label.trim() : '';
        if (!cos || typeof cos !== 'object' || !costume) {
          skipped.push({
            id,
            dancer,
            costume,
            reason: `${dancer} costume ${ci + 1} has no label in the catalog.`,
          });
          continue;
        }
        const sides = Array.isArray(cos.sides) ? cos.sides : [];
        const p1 = sides.find(s => s && s.side === 'P1') || sides[0];
        const p2 = sides.find(s => s && s.side === 'P2') || sides[1];
        if (!p1 || !p2 || sides.length < 2) {
          skipped.push({
            id,
            dancer,
            costume,
            reason: `Catalog does not list both P1 and P2 sides for ${dancer} (${costume}).`,
          });
          continue;
        }
        if (!isNonNegInt(p1.model_row) || !isNonNegInt(p2.model_row)) {
          skipped.push({
            id,
            dancer,
            costume,
            reason: `Catalog does not settle both P1 and P2 model rows for ${dancer} (${costume}).`,
          });
          continue;
        }
        if (!isNonNegInt(p1.overlay_row) || !isNonNegInt(p2.overlay_row)) {
          skipped.push({
            id,
            dancer,
            costume,
            reason: `Catalog does not settle both P1 and P2 texture rows for ${dancer} (${costume}).`,
          });
          continue;
        }
        checkAndPush(id, cid, dancer, costume, [p1.model_row, p2.model_row], [p1.overlay_row, p2.overlay_row]);
      }
    }

    annotateShared(slots);
    return {slots, skipped};
  }

  // ---------------------------------------------------------------- 2. checkReport
  function formatObjectList(objs) {
    if (!Array.isArray(objs) || objs.length === 0) return '';
    const clean = objs.map(o => String(o));
    const shown = clean.slice(0, 4).map(o => `"${o}"`);
    const rest = clean.length - shown.length;
    const list = rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ');
    return clean.length === 1 ? `object ${list}` : `objects ${list}`;
  }

  function parseUsedOn(jsonStr) {
    if (!jsonStr) return null;
    try {
      const arr = JSON.parse(jsonStr);
      if (!Array.isArray(arr) || arr.length === 0) return null;
      const list = formatObjectList(arr);
      return list ? [`Used on ${list}.`] : null;
    } catch (_) {
      return null;
    }
  }

  function formatImageClash(page, palette, jsonStr) {
    const shortRes = {
      text: `Two materials for texture page ${page}, palette ${palette} use different images.`,
      hint: `Make sure every material targeting page ${page} palette ${palette} points to the exact same image in Blender.`,
    };
    if (!jsonStr) return shortRes;
    let entries;
    try {
      entries = JSON.parse(jsonStr);
    } catch (_) {
      return shortRes;
    }
    if (!Array.isArray(entries) || entries.length === 0 || !entries.every(e => e && typeof e === 'object' && typeof e.material === 'string')) {
      return shortRes;
    }
    const picsByLabel = new Map();
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const lk = JSON.stringify([e.image == null || e.image === '' ? null : String(e.image), String(e.size || '')]);
      let set = picsByLabel.get(lk);
      if (!set) {
        set = new Set();
        picsByLabel.set(lk, set);
      }
      if (e.picture !== undefined && e.picture !== null) set.add(e.picture);
    }
    const lines = entries.map(e => {
      const objList = formatObjectList(e.objects);
      const onPart = objList ? ` on ${objList}` : '';
      const imgPart = e.image === null || e.image === undefined || e.image === ''
        ? `image without a name (${e.size})`
        : `image "${e.image}" (${e.size})`;
      const lk = JSON.stringify([e.image == null || e.image === '' ? null : String(e.image), String(e.size || '')]);
      const picPart = (e.picture !== undefined && e.picture !== null && picsByLabel.get(lk).size > 1)
        ? `, picture ${e.picture}`
        : '';
      return `Material "${e.material}"${onPart}: ${imgPart}${picPart}`;
    });
    return {
      text: `${entries.length} materials for texture page ${page}, palette ${palette} use different images.`,
      lines,
      hint: `The game has one image for each page and palette, and the importer ignores endings like .001. In Blender, give these materials the same image, or move the faces to a material with another palette number (tex_s${page}_p<number>) that this costume already has.`,
    };
  }

  const ERROR_RULES = [
    // costume-import.js ImportErrors & rebuild/writeBin errors
    {
      re: /^entry (\d+) is not a costume model entry:/,
      format: m => ({
        text: `Archive row ${m[1]} is not a dancer costume model entry.`,
        hint: 'Pick one of the listed dancer costumes (the Player 1 model row: odd rows 123-157 for main costumes or 195-229 for second costumes).',
      }),
    },
    {
      re: /^a new face uses bone (node\d+), which has no mesh in the game/,
      format: m => ({
        text: `A new face is weighted to ${m[1]}, which is a bone with no body-part mesh in the game.`,
        hint: `In Blender, remove weights from ${m[1]} and assign those vertices to a nearby body-part bone that has mesh geometry.`,
      }),
    },
    {
      re: /^(node\d+): a vertex is (\d+) game units from its bone \(limit 32767/,
      format: m => ({
        text: `${m[1]} has a vertex too far from its bone (${m[2]} game units; limit is 32767, about 1.3 Blender units).`,
        hint: `In Blender, move that vertex closer to ${m[1]} or re-weight it to a closer body-part bone.`,
      }),
    },
    {
      re: /^(node\d+): face shares a vertex with (node\d+), which is drawn later$/,
      format: m => ({
        text: `A face on ${m[1]} shares a vertex with ${m[2]}, which the game draws later.`,
        hint: `In Blender, re-weight the shared seam vertex to the earlier (parent) bone, or split the face so ${m[1]} does not pull vertices from ${m[2]}.`,
      }),
    },
    {
      re: /^(node\d+): seam vertex of (node\d+) at \(([^)]+)\) does not exist on node\d+ \(nearest node\d+ vertex (\d+) units away\)$/,
      format: m => ({
        text: `A seam vertex on ${m[1]} does not match any vertex on ${m[2]} (nearest vertex is ${m[4]} game units away).`,
        hint: `In Blender, snap the seam vertex on ${m[1]} directly onto the matching vertex on ${m[2]} so both parts meet at the exact same position.`,
      }),
    },
    {
      re: /^(node\d+): (\d+) vertices \+ (\d+) seam vertices = (\d+), over the limit of 256 per part$/,
      format: m => ({
        text: `${m[1]} has ${m[4]} vertices (${m[2]} own + ${m[3]} seam), which exceeds the 256-vertex limit per body part.`,
        hint: `In Blender, reduce vertices weighted to ${m[1]} (Merge by Distance, dissolve edge loops, or decimate that part) until own + seam vertices are 256 or fewer.`,
      }),
    },
    {
      re: /^seam vertices still missing after 4 passes$/,
      format: () => ({
        text: 'Seam vertices between body parts could not be resolved.',
        hint: 'In Blender, inspect the borders where body parts meet and snap shared vertices onto the parent part\'s vertices.',
      }),
    },
    {
      re: /^no free seam slots available$/,
      format: () => ({
        text: 'The costume ran out of shared seam vertex slots.',
        hint: 'In Blender, reduce the number of vertices shared across different bones.',
      }),
    },
    {
      re: /^over the (P[12]) memory budget by (\d+) bytes:/,
      format: m => ({
        text: `The costume is ${m[2]} bytes over the ${m[1]} memory budget.`,
        hint: 'Remove or simplify faces in Blender (a textured quad costs about 128 bytes and a textured triangle about 100; coplanar triangle pairs that form quads save memory).',
      }),
    },
    {
      re: /^Over the (P[12]) memory limit by (\d+) bytes \(([^)]+)\)\.?/,
      format: m => ({
        text: `The costume is ${m[2]} bytes over the ${m[1]} memory limit (${m[3]}).`,
        hint: 'Shorten or remove edited animations, or simplify faces in Blender so the costume fits in memory.',
      }),
    },
    {
      re: /^texture page (\d+) of entry (\d+) differs from entry (\d+)$/,
      format: m => ({
        text: `Texture page ${m[1]} in the Player 2 archive row (${m[2]}) does not match Player 1 (${m[3]}).`,
        hint: 'Start from an unmodified BUST2.BIN, or leave that texture page unchanged if P1 and P2 intentionally use different textures.',
      }),
    },
    {
      re: /^entry (\d+) (?:is not a copy of|does not hold the same model as) entry (\d+)$/,
      format: m => ({
        text: `The Player 2 model row (${m[1]}) in BUST2.BIN does not hold the same model as the Player 1 row (${m[2]}).`,
        hint: 'Start from an unmodified BUST2.BIN and confirm you selected the right costume slot.',
      }),
    },
    {
      re: /^character id (\S+) is unknown: its memory use cannot be computed$/,
      format: m => ({
        text: `Character id ${m[1]} is not known to the importer, so its memory budget cannot be checked.`,
        hint: 'Pick a supported dancer costume slot from the list.',
      }),
    },
    {
      re: /^entry (\d+) does not match P1 model row (\d+)$/,
      format: m => ({
        text: `Archive row ${m[1]} does not match the selected costume's Player 1 model row (${m[2]}).`,
        hint: 'Pick one of the listed dancer costumes and try again.',
      }),
    },

    // costume-geometry.js user-facing errors
    {
      re: /^mesh object (.+) is not skinned to the armature:/,
      format: m => ({
        text: `Mesh object ${m[1]} is not skinned to the armature.`,
        hint: 'In Blender, parent every mesh to the exported Armature (with an Armature modifier) and assign its vertices to the bone vertex groups before exporting.',
      }),
    },
    {
      re: /^only triangle meshes can be imported \(no loose edges or points\)$/,
      format: () => ({
        text: 'The .glb contains loose edges or vertices that are not part of any triangle.',
        hint: 'In Blender, run Mesh -> Clean Up -> Delete Loose and make sure glTF export triangulates faces.',
      }),
    },
    {
      re: /^material (.+?) is not one of the exported materials.*?(?: \[used on: (?:(.+)\]|(.+)))?$/,
      format: m => ({
        text: `Material ${m[1]} is not one of the exported costume materials.`,
        lines: parseUsedOn(m[2]),
        hint: 'In Blender, assign one of the original exported materials (tex_s<page>_p<row>, dtex_s<page>_p<row>, or col) to every face instead of creating a new material.',
      }),
    },
    {
      re: /^material (.+?) lost its texture(?: \[used on: (?:(.+)\]|(.+)))?$/,
      format: m => ({
        text: `Material ${m[1]} has no image texture attached.`,
        lines: parseUsedOn(m[2]),
        hint: `In Blender's Shader Editor, reconnect the image texture to Base Color on ${m[1]} and export as glTF Binary (.glb) so images stay embedded.`,
      }),
    },
    {
      re: /^two different images for page (\d+) palette (\d+)(?:: (.+))?$/,
      format: m => formatImageClash(m[1], m[2], m[3]),
    },
    {
      re: /^faces with material (.+?) have no UVs(?: \[used on: (?:(.+)\]|(.+)))?$/,
      format: m => ({
        text: `Faces using textured material ${m[1]} have no UV coordinates.`,
        lines: parseUsedOn(m[2]),
        hint: `Unwrap those faces in Blender's UV Editor (give the mesh a UV map), or switch them to the untextured "col" material.`,
      }),
    },
    {
      re: /^vertex weighted to bone (.+), which is not one of the costume bones/,
      format: m => ({
        text: `A vertex is weighted to bone ${m[1]}, which is not one of the costume's original bones.`,
        hint: 'Keep the exported bone names (node00_...) unchanged and remove weights from any renamed or added vertex groups.',
      }),
    },

    // glb-reader.js & texture-page-pack.js user-facing errors
    {
      re: /^Not a \.glb file/,
      format: () => ({
        text: 'This file is not a valid glTF Binary (.glb) file.',
        hint: 'In Blender, use File -> Export -> glTF 2.0 and set Format to "glTF Binary (.glb)".',
      }),
    },
    {
      re: /^Image (.+) is not embedded:/,
      format: m => ({
        text: `Texture image ${m[1]} is linked externally instead of embedded in the .glb.`,
        hint: 'In Blender, export as "glTF Binary (.glb)" so all textures are packed inside the file.',
      }),
    },
    {
      re: /^image (.+) \((\d+x\d+)\) does not fit in (\d+x\d+) texture page$/,
      format: m => ({
        text: `Custom texture image ${m[1]} (${m[2]}) does not fit on the ${m[3]} texture page.`,
        hint: 'Scale the custom texture down in your image editor (or free up space on that page) so all textures fit within 256x256.',
      }),
    },

    // costume-textures.js user-facing errors
    {
      re: /^material uses texture page (\d+), which this costume does not have$/,
      format: m => ({
        text: `A material references texture page ${m[1]}, which does not exist on this costume.`,
        hint: 'In Blender, assign a material using one of the texture page numbers (_s0, _s1, ...) that came with the exported costume.',
      }),
    },
    {
      re: /^material uses palette (\d+) of page (\d+), which has (\d+)$/,
      format: m => ({
        text: `A material references palette ${m[1]} on texture page ${m[2]}, which only has ${m[3]} palette row(s).`,
        hint: `In Blender, switch the material to a valid palette row (0 to ${Math.max(0, Number(m[3]) - 1)}) on page ${m[2]}.`,
      }),
    },
    {
      re: /^(?:invalid material name|textured material) "([^"]+)"/,
      format: m => ({
        text: `Material "${m[1]}" does not follow the exported costume material naming format.`,
        hint: 'Use one of the exported material names: tex_s<page>_p<row>, dtex_s<page>_p<row>_base, or col.',
      }),
    },
    {
      re: /^face UV \(([^)]+)\) is outside (image|TIM) bounds (\d+x\d+)/,
      format: m => ({
        text: `A face has UV coordinates (${m[1]}) outside the ${m[3]} texture bounds.`,
        hint: 'In Blender\'s UV Editor, keep all UV islands inside the 0..1 square without tiling outside the image.',
      }),
    },
    {
      re: /^packed image \(([^)]+)\) exceeds TIM bounds (\d+x\d+)$/,
      format: m => ({
        text: `A packed texture (${m[1]}) extends past the ${m[2]} texture page bounds.`,
        hint: 'Use a smaller texture image so it fits inside the costume\'s texture page.',
      }),
    },
    {
      re: /^(?:unsupported TIM bpp \d+|only 4-bit TIMs with a CLUT are supported)/,
      format: () => ({
        text: 'This costume uses a texture format that the importer does not support (only 4-bit indexed TIM pages are supported).',
        hint: 'Leave this texture page unedited, or check that you selected a standard dancer costume slot.',
      }),
    },
  ];

  function translateError(raw) {
    const msg = String(raw || '').trim();
    for (let i = 0; i < ERROR_RULES.length; i++) {
      const rule = ERROR_RULES[i];
      const m = rule.re.exec(msg);
      if (m) {
        const res = rule.format(m);
        const item = {
          level: 'error',
          text: res.text,
          hint: res.hint,
        };
        if (Array.isArray(res.lines) && res.lines.length > 0) item.lines = res.lines;
        return item;
      }
    }
    return {level: 'error', text: msg, hint: ''};
  }

  function translateLogLine(raw) {
    const line = String(raw || '').trim();
    let m;

    m = /^WARNING:\s*(\d+) vertices are not weighted 100% to one bone; the strongest bone was used$/.exec(line);
    if (m) {
      return {
        level: 'warning',
        text: `${m[1]} vertices had split bone weights; the strongest bone was kept for each.`,
        hint: 'PS1 models only allow one bone per vertex. In Blender, use Weight Paint -> Weights -> Limit Total (1) and Normalize if joints deform unexpectedly.',
      };
    }

    m = /^texture page (\d+): re-encoded; (\d+) pixels changed; WARNING (\d+) pixels got the nearest available colour instead:/.exec(line);
    if (m) {
      return {
        level: 'warning',
        text: `Texture page ${m[1]}: ${m[2]} pixels changed, but ${m[3]} pixels had to use the nearest available colour (16-colour palette limit).`,
        hint: 'Reduce the number of distinct colours in that texture image, or paint regions onto separate palette rows so fewer colours share one 16-colour palette.',
      };
    }

    m = /^(node\d+): new face with decal material (\S+) is drawn single-pass$/.exec(line);
    if (m) {
      return {
        level: 'warning',
        text: `New faces on ${m[1]} using decal material ${m[2]} will draw in a single pass instead of two-pass decal blending.`,
        hint: 'This file has the older material names. Export the costume again here and use its dtex_..._base material for new faces that need a base colour.',
      };
    }

    m = /^(node\d+): base colour of a picture face cannot be changed/.exec(line);
    if (m) {
      return {
        level: 'warning',
        text: `Some picture faces on ${m[1]} kept their old base colour, because the game uses that colour for the picture too.`,
        hint: 'Repaint the texture image instead.',
      };
    }

    if (/WARNING/i.test(line)) {
      return {level: 'warning', text: line, hint: ''};
    }

    return {level: 'info', text: line, hint: ''};
  }

  function clipLabel(index, moveNames) {
    let name = '';
    if (moveNames) {
      if (moveNames instanceof Map) name = moveNames.get(index) || '';
      else if (typeof moveNames === 'object') name = moveNames[index] || '';
    }
    name = String(name || '').trim();
    return name ? `Clip ${index} (${name})` : `Clip ${index}`;
  }

  function formatEditSummary(result, moveNames) {
    const problems = [];
    const summary = [];
    const details = [];
    const clips = Array.isArray(result.clips) ? result.clips : null;

    if (clips && clips.length > 0) {
      const edited = [];
      const kept = [];
      const replanted = [];
      const missing = [];
      const failed = [];
      for (const c of clips) {
        if (!c || typeof c !== 'object') continue;
        if (c.state === 'edited') edited.push(c);
        else if (c.state === 'replanted') replanted.push(c);
        else if (c.state === 'missing') missing.push(c);
        else if (c.state === 'error') failed.push(c);
        else kept.push(c);
      }
      if (failed.length > 0) {
        problems.push({
          level: 'warning',
          text: failed.length === 1
            ? '1 animation failed to import and kept the original.'
            : `${failed.length} animations failed to import and kept the originals.`,
          hint: 'Check the clip names and keyframes in Blender, then export again.',
        });
        const foldFailed = failed.length > 6;
        for (const c of failed) {
          const reason = Array.isArray(c.notes) && c.notes.length ? `: ${c.notes[0]}` : '.';
          const item = {level: 'warning', text: `Failed: ${clipLabel(c.index, moveNames)}${reason}`, hint: ''};
          if (foldFailed) {
            item.detail = true;
            details.push(item);
          } else {
            problems.push(item);
          }
        }
      }
      if (missing.length > 0) {
        problems.push({
          level: 'warning',
          text: missing.length === 1
            ? '1 animation is missing from this file (original kept).'
            : `${missing.length} animations are missing from this file (originals kept).`,
          hint: 'Export with Animation switched on to keep every clip in the file.',
        });
      }

      const parts = [];
      if (edited.length > 0) parts.push(`${edited.length} changed`);
      if (kept.length > 0) parts.push(`${kept.length} kept`);
      if (replanted.length > 0) parts.push(`${replanted.length} moved to fit the new bones`);
      if (missing.length > 0) parts.push(`${missing.length} missing`);
      if (failed.length > 0) parts.push(`${failed.length} failed`);
      summary.push({
        level: 'info',
        text: `Animations: ${parts.join(', ')}.`,
        hint: '',
      });
      if (edited.length > 0) {
        const foldEdited = edited.length > 6;
        for (const c of edited) {
          const item = {level: 'info', text: `Changed: ${clipLabel(c.index, moveNames)}.`, hint: ''};
          if (foldEdited) {
            item.detail = true;
            details.push(item);
          } else {
            summary.push(item);
          }
        }
      }
    }

    if (result.bones && Array.isArray(result.bones.moved)) {
      const moved = result.bones.moved;
      if (moved.length === 0) {
        summary.push({level: 'info', text: 'No bones moved.', hint: ''});
      } else {
        const names = moved.map(b => (b && b.name ? String(b.name) : `node${b ? b.node : '?'}`));
        if (names.length <= 8) {
          summary.push({
            level: 'info',
            text: names.length === 1
              ? `1 bone moved: ${names[0]}.`
              : `${names.length} bones moved: ${names.join(', ')}.`,
            hint: '',
          });
        } else {
          summary.push({level: 'info', text: `${names.length} bones moved.`, hint: ''});
          details.push({level: 'info', text: `Moved bones: ${names.join(', ')}.`, hint: '', detail: true});
        }
      }
    }

    if (Array.isArray(result.memory) && result.memory.length > 0) {
      for (const m of result.memory) {
        if (!m || typeof m !== 'object') continue;
        const sideLabel = m.side === 'P1' ? 'Player 1' : (m.side === 'P2' ? 'Player 2' : String(m.side || 'Player'));
        const spare = typeof m.spare === 'number' ? m.spare : (m.limit - m.total);
        const text = spare >= 0
          ? `${sideLabel} memory left: ${fmtInt(spare)} bytes (${fmtInt(m.total)} of ${fmtInt(m.limit)} used).`
          : `${sideLabel} memory is over the limit by ${fmtInt(-spare)} bytes (${fmtInt(m.total)} of ${fmtInt(m.limit)} used).`;
        (spare < 0 ? problems : summary).push({level: spare < 0 ? 'error' : 'info', text, hint: ''});
      }
    }

    return {problems, summary, details};
  }

  function checkReport(resultOrError, options) {
    const isErr = resultOrError instanceof Error
      || (resultOrError && typeof resultOrError === 'object' && (
        Array.isArray(resultOrError.errors)
        || (typeof resultOrError.message === 'string' && typeof resultOrError.name === 'string')
      ));
    if (isErr) {
      const rawList = Array.isArray(resultOrError.errors) && resultOrError.errors.length > 0
        ? resultOrError.errors
        : String(resultOrError.message || resultOrError).split(/\r?\n/).filter(Boolean);
      const items = (rawList.length ? rawList : ['Unknown error']).map(translateError);
      const title = items.length === 1 ? 'Import blocked (1 problem)' : `Import blocked (${items.length} problems)`;
      return {ok: false, title, items};
    }

    if (typeof resultOrError === 'string') {
      return {
        ok: false,
        title: 'Import blocked (1 problem)',
        items: [translateError(resultOrError)],
      };
    }

    if (!resultOrError || typeof resultOrError !== 'object') {
      return {
        ok: false,
        title: 'Import blocked (1 problem)',
        items: [{level: 'error', text: 'No import result was provided.', hint: ''}],
      };
    }

    const lines = Array.isArray(resultOrError.log)
      ? resultOrError.log
      : (typeof resultOrError.report === 'string' && resultOrError.report
        ? resultOrError.report.split(/\r?\n/).filter(Boolean)
        : []);
    const logItems = lines.filter(l => String(l).trim().length > 0).map(translateLogLine);
    const hasEditData = Boolean(
      (resultOrError.bones && Array.isArray(resultOrError.bones.moved))
      || (Array.isArray(resultOrError.clips))
      || (Array.isArray(resultOrError.memory))
    );

    let items;
    if (hasEditData) {
      const moveNames = options && options.moveNames ? options.moveNames : null;
      const edit = formatEditSummary(resultOrError, moveNames);
      const logWarnings = logItems.filter(it => it.level === 'warning' || it.level === 'error');
      const logDetails = logItems
        .filter(it => it.level !== 'warning' && it.level !== 'error')
        .map(it => Object.assign({}, it, {detail: true}));
      items = edit.problems.concat(logWarnings, edit.summary, edit.details, logDetails);
    } else {
      items = logItems;
    }

    const hasWarnings = items.some(it => it.level === 'warning');
    return {
      ok: true,
      title: hasWarnings ? 'Costume ready (with warnings)' : 'Costume ready',
      items,
    };
  }

  // ---------------------------------------------------------------- 3. prepareImages & browserDecode
  /*
   * Precision note for semi-transparent pixels in browserDecode:
   * Even with createImageBitmap({ colorSpaceConversion: 'none', premultiplyAlpha: 'none' }),
   * the 2D canvas backing store (OffscreenCanvas or HTMLCanvasElement) is premultiplied 8-bit RGBA.
   * Drawing the bitmap multiplies each RGB channel by alpha/255 and rounds to an 8-bit integer,
   * and getImageData() un-premultiplies back to straight RGBA.
   * - Opaque pixels (a === 255) are lossless.
   * - Fully transparent pixels (a === 0) lose their RGB values and become (0, 0, 0, 0), which is
   *   harmless for PS1 TIM encoding because c15 maps any pixel with a < 64 to 0x0000.
   * - Semi-transparent pixels (0 < a < 255, e.g. a = 128 for PS1 STP semi-transparency) lose
   *   about log2(255 / a) bits of RGB precision (~1 bit at a = 128, ~2 bits near a = 64), which
   *   can shift an 8-bit channel by 1+ and occasionally cross a 5-bit (>> 3) RGB555 step.
   */
  async function browserDecode(bytes, mimeType) {
    const u8 = toU8(bytes, 'browserDecode: bytes');
    if (typeof createImageBitmap !== 'function') {
      throw new Error('browserDecode requires createImageBitmap in this environment');
    }
    const blob = new Blob([u8], {type: mimeType || 'application/octet-stream'});
    const bitmap = await createImageBitmap(blob, {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      let canvas;
      if (typeof OffscreenCanvas === 'function') {
        canvas = new OffscreenCanvas(width, height);
      } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
      } else {
        throw new Error('browserDecode requires OffscreenCanvas or document.createElement("canvas")');
      }
      const ctx = canvas.getContext('2d', {willReadFrequently: true}) || canvas.getContext('2d');
      if (!ctx) throw new Error('browserDecode: could not create 2D canvas context');
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, width, height);
      const data = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
      return {data, width, height};
    } finally {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    }
  }

  async function prepareImages(glbBytes, decodeAsync) {
    const decoder = typeof decodeAsync === 'function' ? decodeAsync : browserDecode;
    const GR = getGlbReader();
    const glb = glbBytes instanceof GR.Glb ? glbBytes : new GR.Glb(glbBytes);
    const images = glb.images();

    // Bucketed by length + FNV-1a hash, verified with exact byte equality.
    const buckets = new Map();

    const lookup = u8 => {
      const list = buckets.get(contentHashKey(u8));
      if (!list) return null;
      for (let i = 0; i < list.length; i++) {
        if (bytesEqual(list[i].bytes, u8)) return list[i].decoded;
      }
      return null;
    };

    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      if (lookup(img.bytes) !== null) continue;
      const decoded = await decoder(img.bytes, img.mimeType);
      if (!decoded || typeof decoded !== 'object' || !Number.isInteger(decoded.width) || !Number.isInteger(decoded.height)) {
        throw new Error(`prepareImages: decoder must return {data, width, height} for image ${i}`);
      }
      const data = toU8(decoded.data, `prepareImages: image ${i}.data`);
      if (data.length !== decoded.width * decoded.height * 4) {
        throw new Error(`prepareImages: decoded RGBA length ${data.length} does not match ${decoded.width}x${decoded.height}x4`);
      }
      const key = contentHashKey(img.bytes);
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push({
        bytes: img.bytes.slice(),
        decoded: {data, width: decoded.width, height: decoded.height},
      });
    }

    return function decodeImage(bytes) {
      const u8 = toU8(bytes, 'decodeImage: bytes');
      const hit = lookup(u8);
      if (!hit) {
        throw new Error(`decodeImage: image (${u8.length} bytes) was not pre-decoded by prepareImages`);
      }
      return hit;
    };
  }

  // ---------------------------------------------------------------- 4. changesFor
  function changedModelRoles(ME, origRow, nextRow) {
    let origKids = null;
    let nextKids = null;
    try {
      origKids = ME.kids(origRow);
      nextKids = ME.kids(nextRow);
    } catch (_) {
      return null;
    }
    const roles = [];
    const hasModel = origKids.length > 0 || nextKids.length > 0;
    if (hasModel) {
      if (!origKids[0] || !nextKids[0] || !bytesEqual(origKids[0], nextKids[0])) {
        roles.push('model');
      }
    }
    const hasBank = origKids.length > 1 || nextKids.length > 1;
    if (hasBank) {
      if (!origKids[1] || !nextKids[1] || !bytesEqual(origKids[1], nextKids[1])) {
        roles.push('animations');
      }
    }
    return roles.length ? roles : null;
  }

  function changesFor(slot, originalBin, result) {
    if (!slot || typeof slot !== 'object') {
      throw new Error('changesFor: slot object is required');
    }
    const orig = toU8(originalBin, 'changesFor: originalBin');
    const next = toU8(result && result.bin ? result.bin : result, 'changesFor: result');
    const ME = getModelEncode();
    const origToc = ME.toc(orig);
    const nextToc = ME.toc(next);

    const modelRows = Array.isArray(slot.modelRows) ? slot.modelRows : [];
    const textureRows = Array.isArray(slot.textureRows) ? slot.textureRows : [];
    const byRow = new Map();
    const candidates = [];

    const addCandidate = (row, role, side) => {
      if (!isNonNegInt(row)) return;
      const prev = byRow.get(row);
      if (prev) {
        if (!prev.roles.includes(role)) prev.roles.push(role);
        if (!prev.sides.includes(side)) prev.sides.push(side);
        return;
      }
      const cand = {row, roles: [role], sides: [side]};
      byRow.set(row, cand);
      candidates.push(cand);
    };

    modelRows.forEach((r, idx) => addCandidate(r, 'model', `P${idx + 1}`));
    textureRows.forEach((r, idx) => addCandidate(r, 'textures', `P${idx + 1}`));

    const prefix = [slot.dancer, slot.costume].filter(Boolean).join(' · ') || 'Costume';
    const buckets = new Map();
    const groups = [];

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      const origRow = rowSlice(orig, origToc, cand.row);
      const nextRow = rowSlice(next, nextToc, cand.row);
      if (bytesEqual(origRow, nextRow)) continue;

      let effectiveRoles = cand.roles;
      if (cand.roles.includes('model')) {
        const subRoles = changedModelRoles(ME, origRow, nextRow);
        if (subRoles) {
          effectiveRoles = subRoles.concat(cand.roles.filter(r => r !== 'model'));
        }
      }
      const entry = {row: cand.row, roles: effectiveRoles, sides: cand.sides};

      const key = contentHashKey(nextRow);
      let list = buckets.get(key);
      let match = null;
      if (list) {
        for (let j = 0; j < list.length; j++) {
          if (bytesEqual(list[j].bytes, nextRow)) {
            match = list[j];
            break;
          }
        }
      }
      if (match) {
        match.items.push(entry);
      } else {
        const grp = {bytes: nextRow.slice(), items: [entry]};
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push(grp);
        groups.push(grp);
      }
    }

    return groups.map(grp => {
      const roles = Array.from(new Set(grp.items.flatMap(x => x.roles)));
      const sides = Array.from(new Set(grp.items.flatMap(x => x.sides)));
      const roleLabel = roles.join(' & ');
      const sideSuffix = roles.length === 1 && sides.length === 1 && grp.items.length === 1
        ? ` (${sides[0]})`
        : '';
      return {
        kind: 'archive',
        label: `${prefix}: ${roleLabel}${sideSuffix}`,
        bytes: grp.bytes,
        targets: grp.items.map(x => ({row: x.row, member: null})),
      };
    });
  }


  // ---------------------------------------------------------------- 5. isCostumeFile & fitReport
  const COSTUME_BONE_RE = /^node\d+_/;
  const COSTUME_MAT_RE = /^(?:tex_s\d+_p\d+(?:_semi)?|dtex_s\d+_p\d+(?:_semi)?(?:_base)?|col(?:_semi)?)$/;

  function isCostumeFile(glbBytes) {
    let glb;
    try {
      const GR = getGlbReader();
      glb = glbBytes instanceof GR.Glb ? glbBytes : new GR.Glb(glbBytes);
    } catch (_) {
      return true;
    }
    const js = glb.js || {};
    const nodes = Array.isArray(js.nodes) ? js.nodes : [];
    const skins = Array.isArray(js.skins) ? js.skins : [];
    const jointNames = [];
    if (skins.length > 0) {
      for (let i = 0; i < skins.length; i++) {
        const s = skins[i];
        if (!s || !Array.isArray(s.joints)) continue;
        for (let j = 0; j < s.joints.length; j++) {
          const n = nodes[s.joints[j]];
          if (n && typeof n.name === 'string') jointNames.push(n.name);
        }
      }
    } else {
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n && typeof n.name === 'string') jointNames.push(n.name);
      }
    }
    const hasBone = jointNames.some(name => COSTUME_BONE_RE.test(name));
    if (!hasBone) return false;

    const materials = Array.isArray(js.materials) ? js.materials : [];
    const hasMat = materials.some(m => {
      if (!m || typeof m.name !== 'string') return false;
      const base = m.name.replace(/\.\d{3}$/, '');
      return COSTUME_MAT_RE.test(base);
    });
    return hasMat;
  }

  function fmtInt(n) {
    return Number(n).toLocaleString('en-US');
  }

  function joinPlainList(list) {
    if (list.length <= 1) return list[0] || '';
    if (list.length === 2) return `${list[0]} and ${list[1]}`;
    return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  }

  function plainRoleName(role) {
    return String(role || '').replace(/([A-Z])/g, ' $1').toLowerCase().trim();
  }

  function fitReport(report, slot) {
    const r = report && typeof report === 'object' ? report : {};
    const items = [];

    if (typeof r.sourceTriangles === 'number' && typeof r.triangles === 'number') {
      const srcWord = r.sourceTriangles === 1 ? 'triangle' : 'triangles';
      const triWord = r.triangles === 1 ? 'triangle' : 'triangles';
      let text = r.triangles < r.sourceTriangles
        ? `${fmtInt(r.sourceTriangles)} ${srcWord} reduced to ${fmtInt(r.triangles)}.`
        : `${fmtInt(r.triangles)} ${triWord} kept.`;
      if (typeof r.originalTriangles === 'number') {
        text += ` The original costume has ${fmtInt(r.originalTriangles)}.`;
      }
      items.push({level: 'info', text, hint: ''});
    }

    if (r.skeleton === 'none') {
      items.push({
        level: 'warning',
        text: 'No usable skeleton was found, so the joints were guessed from the shape of the model.',
        hint: 'Check the 3D preview to make sure the pose lines up. If it looks off, try turning the model or adjusting the size.',
      });
    } else if (typeof r.skeleton === 'string' && r.skeleton) {
      const methodText = r.skeleton === 'vrm'
        ? "The model's skeleton was matched from its VRM bone data."
        : r.skeleton === 'names'
          ? "The model's skeleton was matched by bone names."
          : r.skeleton === 'shape'
            ? "The model's skeleton was matched by its bone layout."
            : `The model's skeleton was matched (${r.skeleton}).`;
      items.push({level: 'info', text: methodText, hint: ''});
    }

    if (Array.isArray(r.missing) && r.missing.length > 0) {
      const parts = r.missing.map(plainRoleName);
      const count = parts.length;
      const text = count === 1
        ? `1 body part was not found in the skeleton: ${parts[0]}.`
        : `${count} body parts were not found in the skeleton: ${joinPlainList(parts)}.`;
      items.push({
        level: 'warning',
        text,
        hint: 'The nearest matching part was used instead; check how that area moves in the game.',
      });
    }

    if (Array.isArray(r.notes)) {
      for (let i = 0; i < r.notes.length; i++) {
        const note = String(r.notes[i] || '').trim();
        if (note) items.push({level: 'warning', text: note, hint: ''});
      }
    }

    if (Array.isArray(r.textures)) {
      let totalPics = 0;
      let pagesUsed = 0;
      for (let i = 0; i < r.textures.length; i++) {
        const entry = r.textures[i];
        const count = entry && Array.isArray(entry.images) ? entry.images.length : 0;
        totalPics += count;
        if (count > 0) pagesUsed++;
      }
      let text;
      if (totalPics === 0) {
        text = 'No small pictures were made; the model uses flat colours only.';
      } else {
        const picWord = totalPics === 1 ? 'small picture was' : 'small pictures were';
        const pageWord = pagesUsed === 1 ? '1 texture page' : `${pagesUsed} texture pages`;
        text = `${fmtInt(totalPics)} ${picWord} made on ${pageWord}.`;
      }
      items.push({level: 'info', text, hint: ''});
    }

    if (r.handShapes && typeof r.handShapes === 'object') {
      const left = typeof r.handShapes.left === 'number' ? r.handShapes.left : 0;
      const right = typeof r.handShapes.right === 'number' ? r.handShapes.right : 0;
      if (left > 1 || right > 1) {
        let lead;
        if (left > 0 && right > 0) {
          lead = `This dancer has ${left} left and ${right} right hand shapes.`;
        } else if (left > 1) {
          lead = `This dancer has ${left} left hand shapes.`;
        } else {
          lead = `This dancer has ${right} right hand shapes.`;
        }
        items.push({
          level: 'info',
          text: `${lead} Each shows the new hand; objects held in a hand are not kept.`,
          hint: '',
        });
      }
    }

    items.push({
      level: 'info',
      text: 'This is an automatic first pass. It has not been tried in the game: check faces and hands there.',
      hint: '',
    });

    return items;
  }

  return {
    RETAIL_NAMES,
    COSTUME_LABELS,
    listSlots,
    checkReport,
    prepareImages,
    browserDecode,
    changesFor,
    isCostumeFile,
    fitReport,
  };
});
