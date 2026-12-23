# BAG2 Display CE lettering studio, revision 2

2026-10-26 game-label correction: user-supplied complete word artwork now
provides Tweaks, Debug, Soundtrack, Rivals and Burger Dog, avoiding further
per-letter reconstruction of those words. Originals are retained under
`tools/assets/supplied_words/`; reviewed native exports are under
`tools/assets/options/retail/` and `tools/assets/burger_dog/select_name_native.*`.
The guarded import preserves the native palette, title height, outline-weight
check and Burger Dog's 177x48 draw / 180x48 TIM padding. This replaces those
game assets; it does not establish that every font glyph/export case is fixed.
Reproduction and runtime evidence: `notes/port_cleanup_20261026/HANDOFF.md`.

The web Lettering Studio now uses `fonts/Tengoku Mix Font/TengokuMix-Regular.ttf`
for its preview and PNG/SVG/TIM exports. Its interface uses the standard system
font. The generator converts the custom font's contours into embedded paths, so
the page works offline and SVG exports do not depend on an installed font.
The font download is the supplied Tengoku Mix TTF; original game references
remain available for comparison. Exported settings identify the font and its hash.
Regenerating the page requires FontTools and skia-pathops as well as Pillow and NumPy.
The rust outline is exported as a filled silhouette. Small counters covered
by the outline are closed before expansion, avoiding inverted stroke loops
that produced transparent tears in letters such as b/d/p/q. Yellow letter
shapes and their original counters remain unchanged.

The reconstructed font pack, CLI renderer, and historical workflow documented
below retain their existing game-derived glyphs. Changing the web studio's font
does not replace those assets or change existing game textures.

Updated 2026-10-19. The first renderer enlarged thresholded pixel masks and
added square outlines. Revision 2 traces curves from the original game artwork,
uses smooth contours in the browser and fonts, and retains the native color ramp
in exported game textures. It is a reconstruction from hand-lettered word images,
not a recovered complete original font. Original word-specific spacing and shapes
vary; the modular font normalizes proportions and spacing.

## Use

Open `BAG2_build/generated/typeface/BAG2_Lettering_Studio.html`. It works offline.
The existing localhost preview uses the same file, so refresh an already-open tab.

- Type words and choose the texture dimensions or a preset.
- The default preview shows smooth curves. **Show native game pixels** displays
  the actual low-resolution 4bpp output, enlarged without smoothing.
- **PNG (4x)** exports a transparent editing image at four times the game dimensions.
  **SVG** is resolution independent. **Game texture** exports a native-size TIM.
- **Original game references** displays unmodified original menu/name images.
  Character-select and VS versions are available separately for all 18 names.
- Orange character buttons and asterisks on the glyph sheet identify reconstructions.

Multiline names are centered with compact gaps, including a centered ampersand
for stacked names.

**Fit lettering** controls sizing within the texture. **Keep proportions** uses
one scale for both axes. **Fill available area (stretch)** scales each axis
separately. Character-select presets select Fill available area. This widens
the letters; choose Keep proportions when the original font proportions matter.
Natural size ignores fitting and uses the font's original proportions.

Character-select lettering has two general authoring presets: **one line,
176 × 34**, and **two lines, 177 × 48**. The single-line height follows Hiro;
the two-line area matches Hustle Kong. Retail names have varying dimensions,
so these are authoring presets rather than requirements for every existing slot.
The two-line TIM is padded to 180 × 48, with three transparent columns at the
right. Its draw record uses the 177 × 48 content area. Render from outlines at
the final draw dimensions; increasing a draw rectangle alone enlarges old pixels.
Frida's existing import slot remains 144 × 27: use Custom canvas at that size
with her existing coordinates (832,482) when replacing only that texture.

**Color palette** offers the exact retail Character select and Options titles
CLUT rows (entry 13/child 41 and entry 11/child 1). The preset selects its matching
palette; the dropdown can override it. Smooth preview, native preview, PNG, SVG
and TIM exports use the selection. Settings include the palette words and
unpadded content width. With **Use the game's resident palette** checked, the
choice describes the expected resident colors but no CLUT is uploaded. Match
the slot's resident palette, or include a CLUT and configure its loader.

Character-select outlines use five logical pixels. Options titles use a thinner
two-pixel outline, selected with the Options titles palette. Preview and
PNG/SVG/TIM exports use the matching border silhouette; settings record its
weight. Texture presets scale the complete lettering to fit their canvas.
The separate historical color font retains its original weight.

The tool only exports assets. Importing one into a game slot still needs the
correct upload coordinates, archive insertion, and an existing or new draw record.

## Original game sources

Everything is read from `extracted/USA/BUST2.BIN` without altering it.

- Character-select names: entry 13, children 41-43, with rectangles from overlay 5
  at `0x80096B00`, stride eight. These supply most letter shapes.
- Options / Sound Option / Memory Card / Load Save headings: entry 11, child 1.
  These supply additional lowercase e/m/n/o/p/v variants and an O without adjacent
  character-name fragments.
- VS names: entries 51-85, child 4, cross-checked against the corresponding
  select-screen names. All 18 pairs are exported as original references.
- Gameplay messages: entry 8, child 3, supplying F/V/W plus original 3/4/5 and !.
- GAME OVER: entry 8, child 8, supplying G.

`font.json` records the exact selected crop, source entry, other references,
shared cases, and provenance for each glyph. `references/` contains the original
crops and complete word graphics. `source_reference_sheet.png` pairs select and
VS lettering for visual comparison. Original crops are preserved pixel for pixel;
the scalable contours are traced approximations of those crops.

J/Q/X were not identified in the inspected matching display artwork. They are
reconstructed using the source's tapered I/K strokes, O bowls, and irregular
terminals. Q derives from O with a tail. Digits 0/1/2/6/7/8/9 and punctuation
`?.,:'` are reconstructed. Original 3/4/5/!, ampersand and hyphen are source-derived.
A missing glyph never silently falls back to a different system font.

## Rendering and font files

The source palette's intermediate colors are used to recover edge coverage before
tracing. The build uses VTracer spline contours with limited smoothing to remove
pixel stair steps. Round contour offsets replace square mask dilation.

The TTF files now contain quadratic curves, rather than horizontal pixel-row
rectangles. `BAG2DisplayCE-Regular.ttf` is monochrome; `BAG2DisplayCE-Color.ttf`
uses COLR/CPAL layers. Color-font support depends on the editor. Use SVG or the
studio for consistent colored lettering.

The pack has 70 visible characters plus space. Some letter cases share shapes;
this reflects the mixed-case hand lettering in the source images. PNG masks in
`glyphs/` are 8x coverage caches, including padding. Their scale, padding, path,
advance and baseline are recorded in `font.json`. Editing just a cache does not
change the vector preview. Change source crops or reconstruction paths and rebuild
when updating the font consistently.

Game textures remain 4bpp: transparency is index 0, rust is index 5, yellow is
index 15, and indices 7-14 supply the native transition ramp. Low-resolution TIM
output still has a finite pixel grid; smooth SVG/TTF output is independent of it.
Template exports preserve dimensions, all palette rows, upload coordinates and
PS1 semi-transparency bits.

## Commands

A font-pack build needs Pillow, NumPy, FontTools, skia-pathops, VTracer and aggdraw:

```powershell
uv run --with pillow --with numpy --with fonttools --with skia-pathops --with vtracer --with aggdraw python tools/bag2font.py build
```

Ordinary rendering from an existing pack needs only Pillow and NumPy:

```powershell
python tools/bag2font.py render "Groove Mix!" --out BAG2_build/generated/typeface/custom/groove_mix
python tools/bag2font.py render "Chichi\n&\nSally" --out BAG2_build/generated/typeface/custom/chichi_sally --fit 160x64 --canvas 160x64
```

CLI renders export native PNG, SVG, TIM, packed `.4bpp` pixels and JSON metadata.
The studio's PNG is explicitly 4x instead. Widths are padded to a multiple of four
pixels for TIM packing. `--template FILE.tim` fits an existing 4bpp TIM and preserves
its headers/palette. It replaces that texture's entire pixel payload, so use an
individual label template rather than a sheet containing unrelated graphics.

`--image-xy X Y` uses VRAM word coordinates for X; `--clut-xy X Y` sets the palette.
Default zero positions are standalone export placeholders, not tested safe slots.

## Frida import

Frida's existing loader expects 144x27, no CLUT, image position (832,482):

```powershell
python tools/bag2font.py render "Frida" --out BAG2_build/generated/typeface/import/frida_select --fit 144x27 --canvas 144x27 --image-xy 832 482 --no-clut
```

To use the new texture in a disc build, copy its TIM to
`BAG2_build/generated/frida_assets/frida_out/select_name_label.tim`, then use the
normal candidate build/test workflow. The ready-made override takes priority;
otherwise the select-art generator assembles Frida from the current font pack.
This revision updated the studio/font pack only. It did not replace the active
Frida override, rebuild a disc, or change a memory card.

## Verification

Eleven tests pass with:

```powershell
uv run --with pillow --with numpy --with fonttools --with skia-pathops --with vtracer --with aggdraw python tools/test_bag2font.py
```

Coverage includes every declared character, exact retail reference pixels,
nonempty antialiased coverage masks, real off-curve TTF control points, native
palette edge shades, packed TIM round trips, template palette/header preservation,
Frida container insertion, export bounds, actual font rasterization, and byte
agreement between the browser and Python TIM encoders. Browser previews, source
reference selection, pixel-preview mode, preset sizing and invalid-character
handling were checked visually. The revision's new game textures have not yet
been cold-boot tested in a disc.

## Options heading calibration (2026-10-25)

The default Studio preset is **Options heading · retail lettering size**, with
TWEAKS as its sample. It includes the exact retail Options CLUT. Solid outline
uses palette index 9, fill uses index 15, and edge shades stay within that ramp.
Character-select presets retain their separate palette and export behavior.

The Options preset uses one fixed glyph scale calibrated to the native OPTION
MODE artwork's visible 208x20 pixels inside its 220x25 packet. Each new word has
its natural width, 25-pixel canvas height, and final-size thin outline. It does
not expand short words to 220 pixels. In-game headings draw 1:1 at x=48, y=27
with neutral RGB 128. Four reviewed assets are in tools/assets/options/retail/.
The previous x=48, y=19 and width*38/height rendering is superseded.

Fourteen font/Studio tests passed for this revision, including JavaScript
exports from the Options preset with its own CLUT and outline index 9. Disc
asset palette/bounds checks run in the mandatory port compatibility gate.

The 2026-10-25 final Options calibration also matches the native solid-outline
weight, measured independently from the TIM pixels: TWEAKS and OPTION MODE have
equal 25/50/75/90-percentile distances from outline color9 to pale fill14/15.
The mandatory port gate now checks that alongside the exact full CLUT and 20px
visible TWEAKS height. See notes/options_vs_debug_20261025/HANDOFF.md for the
candidate, actual controller/campaign tests and remaining coverage limits.

## First Groove label (2026-11-01)

The Studio preset **First Groove label · 132 × 16** renders the shared label drawn
beneath the character-select name of every BAG1 (Bust A Groove) variant. It is one
separate texture: it is never baked into a character's name texture, and the game
never shows "SECOND GROOVE".

- Text `FIRST GROOVE`, 132 × 16 pixels, 4 bpp, **no CLUT**: the game draws it with the
  name's own resident character-select palette, including the command-mode colour row,
  so it always matches the name above it. Keep proportions (not stretch).
- Upload position: VRAM words (960,376), texture page 31 at u 0, v 120. These rows below
  Gas-O's name were empty at the select screen (runtime VRAM read 2026-11-01).
- Visible lettering is 127 × 16 with 2 px margins; the label fits the 24 free lines under
  a one-line or two-line name without reaching the centre grid.

To regenerate or restyle it:

1. Open the Studio, choose the First Groove preset (it fills the text, size, palette,
   resident-palette setting and upload position).
2. **Download game texture** → save as `tools/assets/select/first_groove.tim`.
   **Download settings** → save as `tools/assets/select/first_groove.json`.
   Both are committed (`*.tim` is git-ignored: `git add -f`).
3. Build normally. `tools/select_variants.py` validates the pair (preset name, text,
   132 × 16, no CLUT, (960,376), select palette) and compiles the pixels into the select
   variant package (archive row 212); a non-matching export stops the build.

The committed export was produced by the Studio's own encoder (`BAG2Studio.encodeTim()`
and `metadata()` with the preset selected), not by a separate rasterizer.

`python tools/bag2font.py studio` rebuilds only the Studio page from
`tools/font_assets/text_studio.html`, reusing the font data already embedded in the
generated page. Template-only changes therefore do not need skia-pathops; the full
`build` command is still required when outlines or palettes change. The refresh was
checked to reproduce the previous page byte for byte from the previous template.
