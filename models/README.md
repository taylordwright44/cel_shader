# models

From the "SG Environment Asset Pack" (a Studio-Ghibli-inspired environment pack, FBX + PNG; the zip ships no
licence or readme — **check the pack's download page for its terms before distributing this repo**).

| file | from (pack) | triangles | used as |
|---|---|---|---|
| tree-oak1.glb | Foliage/Trees/Tree 1/Tree1_High | 6.3 k | broadleaf, oak bark, leaf clumps |
| tree-oak2.glb | Foliage/Trees/Tree 3 Oak/OakTree2_High | 3.3 k | broadleaf |
| tree-birch1.glb | Foliage/Trees/Tree 2/Tree2_High | 6.3 k | broadleaf, birch bark, birch leaves |
| tree-birch2.glb | Foliage/Trees/Tree 4 Brich/Tree4_High | 3.2 k | broadleaf |
| bush-large.glb, bush-small.glb | Foliage/Bushes | 1.7 k, 96 | bushes |
| flower-*.glb (5) | Foliage/Flowers/*_High | 34–78 | flowers in the grass |
| lantern.glb | Props/Lantern/Lantern_High | 1 k | stone lanterns in the meadows |
| bridge.glb | Props/Bridge/Bridge | 588 | arcades over lake necks |

Their textures are in ../textures (sg-*.ktx2: leaf masks UASTC, painted colour ETC1S, 512²).

Converted with Blender (headless) by export.py: FBX → GLB, meshes only (no images, no vertex colours), material
names kept (pack.js tells wood from leaves by them):

    blender -b --factory-startup -Y --python export.py -- <out dir> "<pack>/…/Tree1_High.fbx=>tree-oak1" …

Then Draco-compressed with glTF-Transform (Blender 4.0 as packaged here lacks the Draco library, so export.py's
own Draco option writes plain GLB), 879 KB → 163 KB:

    npm install @gltf-transform/cli
    npx gltf-transform draco in.glb out.glb --method edgebreaker --quantize-position 14 --quantize-normal 10 --quantize-texcoord 12

pack.js loads them through DRACOLoader (decoder: three/examples/jsm/libs/draco/).

The pack has no conifers: pack.js builds pines its way (a bark trunk, branch whorls of needle-sprig cards, the
sprig mask painted on a canvas at load), with the same leaf material, soft normals and shadow stand-in.

## characters

VRoid Studio (2.17) exports, textures recompressed to KTX2 by vrm-ktx2.py (`python3 vrm-ktx2.py in.vrm out.vrm`):

| file | what | used as |
|---|---|---|
| girl.vrm | VRoid's default girl, no clothes (painted underwear), short scalp cap only | creator base "girl" (the default) |
| boy.vrm | VRoid's default boy, the same | creator base "boy" |
| player.vrm | the first character (clothed; its export cut the body away under the shirt) | the girl's long hair (character.js graftHair), and `?avatar=player` |

The bases share one body mesh and face (58 expression shape keys). Hair parts are taken from another VRoid model at
load and bound to the base's bones by name (creator.js BASES).
