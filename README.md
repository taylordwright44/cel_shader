# cel-forest

A cel-shaded, *Breath of the Wild*-style open world in the browser, on three.js r187 (WebGPU, TSL).

- **World:** 8 km walkable (terrain to 24.6 km), generated procedurally in web workers. Meadows, forests, deserts,
  lakes and snowy mountains.
- **Rendering:** three's `MeshletDrawingPipeline` does GPU culling and LOD per 64-triangle cluster. Materials are toon
  shaded with rim light. The post chain draws a painted sky, depth/normal outlines, aerial haze, screen-space sun
  shafts, optional AO and a lens flare.
- **Foliage:** trees and bushes are shaded with a crown gradient, warm and cool sides, light through the leaves, and
  wind sway. Their shadows come from shrink-wrapped proxies. There's also stylized grass and flowers.
- **Water:** colour by depth, a lakebed you can see through the shallows, caustics, ripples, Fresnel sky
  reflection, cel sun glints and shoreline foam.
- **Sky:** a day/night cycle with golden hour, moon phases, clouds and weather.
- **Compression:** KTX2 (Basis) textures and Draco-compressed GLB models.

## Run

Needs a browser with WebGPU (recent Chrome/Edge).

```sh
npm install
npm run dev        # then open http://localhost:5173/
```

**Keys:**
- WASD move, Shift run, Space jump.
- F fly (Space / C up and down).
- `[` `]` time of day, T time runs on.
- R sun shafts, O outlines, G fog, K ambient occlusion, U clouds, L lens flare.
- `-` `=` view distance, P print pose, H help.

URL options are listed at the top of `main.js`, e.g. `?time=17&pos=-760,-3150&yaw=2.4`.

## Layout

| path | what |
|---|---|
| `main.js` | renderer, camera and player, sky, day/night, post chain, keys |
| `world.js` | terrain, materials, trees, grass, flowers, water, clouds, placement |
| `terrain-gen.js`, `gen-worker.js` | the heightfield and biomes, built in workers |
| `trees.js` | procedural trees (conifers; broadleaf fallback) |
| `pack.js` | loads and prepares the GLB models |
| `meshlet-adopt.js` | hands prebuilt clusters to the meshlet pipeline |
| `lib/` | device setup, sun shafts, noise, rock geometry |
| `models/`, `textures/` | assets; each folder's README gives sources and build commands |

## Assets and licences

- **Textures:** CC0 photos from [ambientCG](https://ambientcg.com), stylized by `textures/stylize.py`. Some are
  procedural.
- **Models** in `models/` (trees, bushes, flowers, lantern, bridge) come from the "SG Environment Asset Pack". Its
  zip came with no licence; check the pack's terms before redistributing them.
