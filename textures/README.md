# textures

KTX2 (Basis Universal) textures for the cel-shaded forest. They are CC0 photos from [ambientCG](https://ambientcg.com),
stylized by `stylize.py` (blur, median, soft posterize), and painted procedurally by it.

| file | from (ambientCG, CC0) | what | encoding | size on disk |
|---|---|---|---|---|
| bark.ktx2 | Bark014 | grayscale detail map, 512², tiling | ETC1S, mips | 46 KB |
| rock.ktx2 | Rock058 | grayscale detail map, 512², tiling | ETC1S, mips | 44 KB |
| sand.ktx2 | Ground097 | grayscale detail map (ripples), 512², tiling | ETC1S, mips | 38 KB |
| foliage.ktx2 | LeafSet024 leaves + procedural needle tufts | tile, R leaves / G needles, 256² (faint detail on the crowns) | ETC1S, mips | 27 KB |
| cactus.ktx2 | — (procedural) | tile: R rib, G its spines, B pad skin, A its spines, 256² | UASTC + zstd, mips | 25 KB |
| sg-*.ktx2 (8) | the SG Environment pack (see ../models/README.md) | leaf masks (alpha) and flower atlas (its colour spread into the cut-out area: no dark fringes down the mips), UASTC + zstd; painted bark ×2, lantern, bridge, ETC1S; all 512² sRGB | | 620 KB |

Detail maps have a mean of ½: the shaders use `2 × value` as a multiplier around 1 on the world's own colours,
so the palette stays the scene's, and far away (where the mips average) the detail fades out on its own.

Regenerate (KTX-Software `toktx`; downloads unpacked as `<dl>/<AssetId>/<AssetId>_1K-JPG_Color.jpg` etc.):

    python3 -I stylize.py <dl> <out>
    toktx --t2 --encode etc1s --clevel 4 --qlevel 192 --genmipmap --assign_oetf linear --target_type RGB bark.ktx2 <out>/bark.png
    (same for rock, sand)
    toktx --t2 --encode etc1s --clevel 4 --qlevel 200 --genmipmap --assign_oetf linear --target_type RGB foliage.ktx2 <out>/foliage.png
    toktx --t2 --encode uastc --uastc_quality 2 --zcmp 19 --genmipmap --assign_oetf linear --target_type RGBA cactus.ktx2 <out>/cactus.png
