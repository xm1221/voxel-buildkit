# Structure NBT formats

## Multi-palette structures (26.3+)

Some vanilla structures use a plural `palettes` list instead of a single `palette`.
Each entry is a parallel palette: block index *i* in every palette describes the
same voxel slot, but may use different block ids (for rotation/mirror variants in
worldgen).

When Voxel Buildkit loads such a file:

- The first palette drives `StructureGrid` cells.
- Additional palettes are kept in `StructureMeta.extraPalettes` together with a
  copy of the original primary palette (`originalPalette`) for remapping.

When writing back with `toRoot()`:

- The primary palette is rebuilt from the edited cells (order may change).
- Extra palettes are **remapped** so index *N* still pairs with the rebuilt
  primary entry for the same block state identity.
- If the grid introduces a **new** block state that did not exist in the
  original primary palette, the tool cannot invent rotated variants. In that case
  `meta.palettesDropped` is set and only a single palette is written — a lossy
  but explicit fallback.

Unedited round-trips through load → `toRoot` → load remain lossless for all
plural-palette fixtures in the vanilla corpus.
