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
- **Player character:** a VRM avatar with its own toon shading (three-vrm's MToon), animated procedurally on its
  skeleton: idle, walk, run, jump and fly, hair physics, blinking. Third- or first-person camera.

## Play online

https://taylordwright44.github.io/cel_shader/ (a browser with WebGPU: recent Chrome or Edge). Every push to
`main` rebuilds and republishes it (`.github/workflows/deploy.yml`).

## Run

Needs a browser with WebGPU (recent Chrome/Edge).

```sh
npm install
npm run dev        # then open http://localhost:5173/
npm run build      # a static site in dist/ (what GitHub Pages serves)
```

**Keys:**
- WASD move, Shift run, Space jump, mouse look.
- V third / first person.
- F fly (Space / C up and down).
- `[` `]` time of day, T time speed: stopped / normal (a 24-minute day) / fast (4 minutes). The clock is at the bottom right; clicking it does what T does.
- R sun shafts, O outlines, G fog, K ambient occlusion, U clouds, L lens flare.
- `-` `=` view distance, P print pose, H help, I the menu (or click the readout, top left): the full readout and every setting.

**Phones and tablets** (`touch.js`; force it with `?touch=1`): landscape only. Left thumb: the joystick (bottom left; it
follows your thumb anywhere on the left half; push to the rim to run). Right side: drag to look. Buttons: jump (up while flying), fly, view. Tap the
clock for the time speed, and the readout (top left) for the menu: stats and every setting, the performance
ones included. Needs WebGPU: Chrome on Android, Safari on iOS 26+. Phones get lighter grass, no ambient occlusion or
outlines, a 2048² shadow map and 75 % resolution (`?grass=low&ao=0&outlines=0&shadow=2048&res=0.75`; the menu
changes each).

URL options are listed at the top of `main.js`, e.g. `?time=17&speed=0&pos=-760,-3150&yaw=2.4`.

## Layout

| path | what |
|---|---|
| `main.js` | renderer, camera and player, sky, day/night, post chain, keys |
| `world.js` | terrain, materials, trees, grass, flowers, water, clouds, placement |
| `terrain-gen.js`, `gen-worker.js` | the heightfield and biomes, built in workers |
| `character.js` | the player character: loading, procedural animation |
| `touch.js` | touch controls: joystick, look, buttons |
| `menu.js` | the settings menu (the readout opens it) |
| `toonshade.js` | the character's toon shading, from her own meshes at load: a clean face shadow (ellipsoid normals), an occlusion bias on the shadow line |
| `appearance.js` | the character's look at runtime: colours (texture recolour), body (bones scaled in bind space), parts |
| `creator.js` | the character creator panel (B, or the menu): sliders, colours, parts; kept in the browser |
| `forest.js` | the trees and bushes; on phones (or `?impostors=1`) real ones near, impostors baked at load beyond |
| `trees.js` | procedural trees (conifers; broadleaf fallback) |
| `pack.js` | loads and prepares the GLB models |
| `meshlet-adopt.js` | hands prebuilt clusters to the meshlet pipeline |
| `lib/` | device setup, sun shafts, noise, rock geometry |
| `models/`, `textures/` | assets; each folder's README gives sources and build commands |

## Assets and licences

- **Textures:** CC0 photos from [ambientCG](https://ambientcg.com), stylized by `textures/stylize.py`. Some are
  procedural.
- **Player character** (`models/player.vrm`): pixiv's "VRM1_Constraint_Twist_Sample", (c) 2022 pixiv Inc., from the
  [VRM samples](https://github.com/vrm-c/vrm-specification/tree/master/samples), under the
  [VRM Public License 1.0](https://vrm.dev/licenses/1.0/) (its terms: avatar use by anyone, commercial use,
  modification and redistribution allowed). Its textures are converted to KTX2 (`models/vrm-ktx2.py`:
  10.3 → 5.6 MB, and far less GPU memory); VRM editors won't open this copy, the game does.

- **Models** in `models/` (trees, bushes, flowers, lantern, bridge) come from the "SG Environment Asset Pack". Its
  zip came with no licence; check the pack's terms before redistributing them.

**Changing the character:** any VRM (0.x or 1.0, e.g. from VRoid Studio or VRoid Hub) works. To ship your own, shrink its textures the same way:
`python3 models/vrm-ktx2.py yours.vrm models/player.vrm` (needs `toktx`). Drop a `.vrm` file
on the page to swap it in live, or put it in `models/` and open `?avatar=<file name without .vrm>`; replacing
`models/player.vrm` changes the default. Check each model's terms before committing it to a public repo.
