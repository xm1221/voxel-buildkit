# Vanilla textures

The PNGs under `26.3/` are unmodified files from the official Minecraft Java
client **26.3**.

- Version manifest: `https://piston-meta.mojang.com/mc/game/version_manifest_v2.json` (`latest.release` = `26.3`)
- Version metadata: `https://piston-meta.mojang.com/v1/packages/4142ce6c33c3325c3da35162a1db19d4dc8b4677/26.3.json`
- Client jar: `https://piston-data.mojang.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar`
- Each file keeps the name it has inside that jar, under `assets/minecraft/textures/`.

Nothing here was drawn, traced, or regenerated. `block/grass_block_top.png` is
the vanilla grayscale texture; the renderer, like the web panel, multiplies it by
the plains colour read from `colormap/grass.png` (temperature 0.8, humidity 0.4),
which is how the game tints grass. The side texture is the coloured file from the
same jar.

Those textures are copyright Mojang. Voxel Buildkit is not affiliated with
Mojang and does not own the files. They are used only to show the blocks that are
already inside the structures you load, and the same MIT-licensed code renders a
flat palette colour for any block whose texture is missing.

This arrangement, and the wording of this notice, follow the published
Pixelstage / voxel-studio convention (`xm1221/voxel-studio`, MIT).
