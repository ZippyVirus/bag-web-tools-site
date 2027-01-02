# BUST native asset packages, version 1

These are new project-defined interchange wrappers, not original game formats.
They preserve native bytes. They do not retarget animations, convert models, or
grant a game the ability to load the wrapper directly. `.bam` remains reserved;
there is no universal representation or `.bam` writer in this version.

| Game identifier | Extension | Example |
|---|---|---|
| `bag1` | `.bust` | `Strike.model.bust` |
| `bag2` | `.bust2` | `Strike.commands.bust2` |
| `ds2001` | `.bust3` | `School_Mates.stage.bust3` |

The suffix indicates the intended game family. The header and JSON fields are
authoritative when filenames are renamed. Assigning a game family is metadata;
it does not prove that the payload is valid for that game.

## Binary layout

All integer fields are unsigned little-endian. No implicit alignment or padding.

| Offset | Bytes | Meaning |
|---|---:|---|
| 0 | 8 | ASCII `BUSTPKG` followed by a zero byte |
| 8 | 2 | Container version, currently 1 |
| 10 | 2 | Flags, zero; unknown flags must be rejected |
| 12 | 4 | UTF-8 JSON manifest length |
| 16 | 4 | Native payload length |
| 20 | 4 | Reserved, zero |
| 24 | variable | UTF-8 manifest |
| 24 + manifest length | variable | Exact native payload bytes |

Reject truncated files, trailing data, unknown versions, invalid UTF-8, invalid
JSON, unrecognized game/type, mismatched lengths, and failed payload checksums.
Limits: 256 KiB manifest, 256 MiB payload, 256 dependency references. Browser
opening currently caps the complete input file at 256 MiB, including its wrapper.

## Manifest

```json
{
  "schema": "bust-asset/v1",
  "game": "bag2",
  "kind": "model",
  "name": "Strike",
  "source": {
    "filename": "BUST2.BIN",
    "path": "/143/0",
    "archive_sha256": "<64 lowercase hex characters>",
    "transforms": []
  },
  "dependencies": ["Strike.textures.bust2"],
  "payload": { "bytes": 1234, "sha256": "<64 lowercase hex characters>" },
  "representation": "native",
  "compatibility": "Requires a target-game importer; wrapping does not convert game formats."
}
```

Kinds: `package`, `model`, `animation`, `camera`, `commands`, `stage`, `texture`,
`sound`, `code`, `data`. Schema changes require a new schema/version contract.
Unknown additive manifest fields are retained on inspection but not guaranteed
to survive re-export in v1. Payload integrity is a checksum, not a signature;
metadata is not authenticated.

`source.path` records archive entry numbers. A decompression inspection adds
`/decoded` to the displayed path and records `{ "at": "/9", "method": "bpe" }`
or `lzss` in `transforms`. Such a package preserves the selected decompressed
payload, not the original compressed stream. Back navigation returns to the
unchanged compressed source. This tool does not recompress or rebuild discs.

Dependencies are references, not embedded files. A complete native DFS package
can be wrapped to retain assets together without inventing their relationships.
External dependencies remain external. A standalone model may need its texture,
animation, mapping, and event data to be useful.

## Archive inspection

- BAG2 `DF2_` and BAG1/BAG2 `DFS_`: count followed by offset/size pairs.
- BAG2/BAG1 `BPE_`: Byte Pair Encoding; ported from project `tools/bpe.py`.
- DS2001 `DFS\0`: count followed by offset/size pairs.
- DS2001 `DFS\1`: LZSS wrapper; the reference layout is documented in the
  Dance Summit project's `doc/RESEARCH.md`, with a 4096-byte ring and 0xFEE start.
- Maximum nesting depth: 16. All entry bounds are checked before inspection.
- Type detection is advisory, especially untagged PS1 model blocks and custom
  command, animation and camera payloads. Wrapping is supported even when their
  detailed native structure is not decoded.

## Original game packaging

BAG1 USA/JPN use multiple named DFS packages, not a `BUST.BIN` archive. BAG2
uses `BUST2.BIN`. DS2001 has its own DFS packages and PS2 model/animation formats.
The new extensions organize tooling exports; the native game formats remain
the import targets.

## Converted payloads

`representation` is `native` when the payload is the game's own bytes. It is `converted` when a tool turned
the source into another game's format; then a `conversion` object is required: `to` (the payload format,
for example `bag2-model-package`), `tool` (what converted it) and anything that documents it (`inputs` with
source hashes, `outputs`, `layout`, `slot_map`, `viewer_only`). The `game` field and the extension still name
the game the content comes from: a Bust a Groove dancer converted to BAG2's model format is a `.bust`, a
Dance Summit 2001 dancer a `.bust3`. The Site's 3D viewer hosts israelocker's converted BAG1 and DS2001
dancers this way (`dist/data/packs/<game>/<dancer>/<variant>.package.bust[3].gz`, gzip only for hosting).

## Mod files (bust-mod/v1)

A mod file uses the same 24-byte container and extension (`.bust2` for BAG2, saved as `<name>.mod.bust2`),
but its manifest has `schema: "bust-mod/v1"` and `kind: "mod"`. It records a set of changes to one game
archive instead of one asset:

- `changes[]`: each with `kind` (`archive` or `song`), `label`, `offset` and `size` inside the payload, and
  the SHA-256 of those bytes. Archive changes list `targets` (`{row, member}`; `member: null` replaces the
  whole row). Song changes give `track` and `format` (`xa` or `wav`).
- `base`: the BUST2.BIN the mod was made against (bytes, SHA-256); `result`: the archive it produces.
- `extra`: tool data kept with the mod, for example the 3D viewer's move edits.
- The payload is every change's native bytes back to back, 4-byte aligned. Readers verify the payload
  checksum and every change's checksum, and re-check each change against the archive they apply it to.

The Mod Builder writes and reads mod files; the Asset Exporter lists their changes. A replacement that fits
its row's sectors is applied in place; a larger one is appended at a 0x800 boundary and its row pointed at
it. Songs are not inside BUST2.BIN: the CE build places them when it imports the mod.

## Future work

Native command/animation schema adapters, GLB conversion through the existing
guarded model importer, dependency resolution, and optional `.bam` normalized
representation require separate implementations and validation. Do not infer
cross-game compatibility from a shared wrapper or matching suffix.
