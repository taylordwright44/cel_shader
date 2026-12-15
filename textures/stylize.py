# Stylizes CC0 photo textures (ambientCG) for the cel-shaded forest: tileable grayscale detail maps (bark, rock,
# sand) posterized into soft bands, and a leaf-clump atlas built from cut-out leaves. Usage: stylize.py <dl> <out>
import sys, os, glob, math, random
import numpy as np
from PIL import Image, ImageFilter
dl, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

def load(name, kind='Color'):
    return Image.open(glob.glob(os.path.join(dl, name, f'*_{kind}.jpg'))[0])

def wrap_filter(im, f):  # filter a tileable image without seams: tile 3 × 3, filter, crop the middle
    w, h = im.size
    big = Image.new(im.mode, (w * 3, h * 3))
    for i in range(3):
        for j in range(3): big.paste(im, (i * w, j * h))
    return f(big).crop((w, h, 2 * w, 2 * h))

def soft_posterize(x, levels, softness):  # x in 0..1 → `levels` bands with smooth steps between them
    y = x * (levels - 1)
    base = np.floor(y); fr = y - base
    t = np.clip((fr - 0.5) / softness + 0.5, 0, 1); t = t * t * (3 - 2 * t)
    return (base + t) / (levels - 1)

def detail(name, size, blur, levels, softness, contrast, gamma=1.0, stretch=(2, 98), med=5):
    im = load(name).convert('L')
    im = wrap_filter(im, lambda b: b.filter(ImageFilter.GaussianBlur(blur)))
    im = wrap_filter(im, lambda b: b.filter(ImageFilter.MedianFilter(med)))
    a = np.asarray(im, np.float32)
    lo, hi = np.percentile(a, stretch); a = np.clip((a - lo) / (hi - lo), 0, 1) ** gamma
    a = soft_posterize(a, levels, softness)
    a = 0.5 + (a - a.mean()) * contrast  # mean 0.5: the shader maps it to a multiplier around 1
    im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
    return wrap_filter(im, lambda b: b.resize((b.width * size // im.width, b.height * size // im.height), Image.LANCZOS)) if False else im.resize((size, size), Image.LANCZOS)

detail('Bark014', 512, 4.5, 3, 0.4, 0.6, med=9).save(os.path.join(out, 'bark.png'))
detail('Rock058', 512, 4.0, 4, 0.35, 0.7, med=9).save(os.path.join(out, 'rock.png'))
detail('Ground097', 512, 3.0, 3, 0.45, 0.45).save(os.path.join(out, 'sand.png'))

# (the leaves are the foliage tile's stamps below) leaf clumps: the 9 cut-out leaves of LeafSet024, scattered (rotated to point outward, scaled, overlapped) into
# 4 rounded clumps in a 2 × 2 atlas. RGB: the leaves' brightness posterized into 3 tones, lower leaves darker
# (depth inside the clump); A: the leaf shapes
col = load('LeafSet024').convert('L'); op = load('LeafSet024', 'Opacity').convert('L')
W = col.width; cell = W // 3; leaves = []
for j in range(3):
    for i in range(3):
        box = (i * cell, j * cell, (i + 1) * cell, (j + 1) * cell)
        c, a = col.crop(box), op.crop(box)
        bb = a.point(lambda v: 255 if v > 128 else 0).getbbox()
        leaves.append((c.crop(bb), a.crop(bb)))
N = 512; C = N // 2
rgb = Image.new('L', (N, N), 0); alpha = Image.new('L', (N, N), 0)
rnd = random.Random(7)
for k in range(4):
    ox, oy = (k % 2) * C, (k // 2) * C
    n = 44
    for m in range(n):
        depth = m / (n - 1)  # 0 bottom … 1 top layer
        r = math.sqrt(rnd.random()) * C * 0.5 * 0.8
        th = rnd.random() * math.tau
        cx, cy = C / 2 + math.cos(th) * r * 0.82, C / 2 + math.sin(th) * r * 0.82
        lc, la = leaves[rnd.randrange(9)]
        s = (0.15 + 0.06 * rnd.random()) * C / max(lc.size)
        lc = lc.resize((max(1, int(lc.width * s)), max(1, int(lc.height * s))), Image.LANCZOS)
        la = la.resize(lc.size, Image.LANCZOS)
        ang = -math.degrees(th) - 90 + rnd.uniform(-35, 35)  # the leaf's tip outward (leaf images point up)
        lc = lc.rotate(ang, Image.BICUBIC, expand=True); la = la.rotate(ang, Image.BICUBIC, expand=True)
        a = np.asarray(lc.filter(ImageFilter.GaussianBlur(2)), np.float32) / 255
        lo, hi = np.percentile(a[np.asarray(la) > 128], (5, 95)) if (np.asarray(la) > 128).any() else (0, 1)
        a = soft_posterize(np.clip((a - lo) / max(hi - lo, 1e-3), 0, 1), 2, 0.6)
        a = (0.5 + 0.5 * depth) * (0.82 + 0.18 * a)
        lc = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
        pos = (int(ox + cx - lc.width / 2), int(oy + cy - lc.height / 2))
        rgb.paste(lc, pos, la); alpha.paste(255, pos, la)

from PIL import ImageDraw
rnd = random.Random(11)

# foliage tile (for the solid crowns seen far off, mapped from three sides): R — the leaf clumps' leaves scattered
# over a 256² tile (wrapped at the edges), lighter on top of each other, dark gaps between; G — the same for needles
# (short strokes in tufts). Mean ½: a multiplier around 1; the dark gaps also ragged the crowns' silhouettes
T = 256
def tile_scatter(stamps, count, seed, base):
    rndf = random.Random(seed)
    acc = np.full((T, T), base, np.float32)
    for m in range(count):
        depth = m / (count - 1)
        lc, la = stamps[rndf.randrange(len(stamps))]
        s = rndf.uniform(0.75, 1.15)
        ang = rndf.uniform(0, 360)
        c = lc.resize((max(1, int(lc.width * s)), max(1, int(lc.height * s))), Image.LANCZOS).rotate(ang, Image.BICUBIC, expand=True)
        a = la.resize((max(1, int(la.width * s)), max(1, int(la.height * s))), Image.LANCZOS).rotate(ang, Image.BICUBIC, expand=True)
        cv = np.asarray(c, np.float32) / 255 * (0.55 + 0.45 * depth); av = np.asarray(a, np.float32) / 255
        x0, y0 = rndf.randrange(T), rndf.randrange(T)
        h, w = av.shape
        for dy in (-T, 0):
            for dx in (-T, 0):  # wrapped: paste at the 4 offsets that can reach the tile
                xs, ys = x0 + dx, y0 + dy
                ax0, ay0 = max(xs, 0), max(ys, 0); ax1, ay1 = min(xs + w, T), min(ys + h, T)
                if ax1 <= ax0 or ay1 <= ay0: continue
                sa = av[ay0 - ys:ay1 - ys, ax0 - xs:ax1 - xs]; sc = cv[ay0 - ys:ay1 - ys, ax0 - xs:ax1 - xs]
                acc[ay0:ay1, ax0:ax1] = acc[ay0:ay1, ax0:ax1] * (1 - sa) + sc * sa
    a = soft_posterize(np.clip(acc, 0, 1), 4, 0.5)
    return 0.5 + (a - a.mean()) * 0.9
# leaf stamps: the clump atlas's leaves again, small (a 256² tile ≈ 3 m)
leaf_stamps = []
for (lc, la) in leaves:
    s = 26 / max(lc.size)
    c = lc.resize((max(1, int(lc.width * s)), max(1, int(lc.height * s))), Image.LANCZOS)
    a = la.resize(c.size, Image.LANCZOS)
    cv = np.asarray(c.filter(ImageFilter.GaussianBlur(1)), np.float32)
    m = np.asarray(a) > 128
    lo, hi = np.percentile(cv[m], (5, 95)) if m.any() else (0, 255)
    cv = 0.8 + 0.2 * soft_posterize(np.clip((cv - lo) / max(hi - lo, 1), 0, 1), 2, 0.6)
    leaf_stamps.append((Image.fromarray((cv * 255).astype(np.uint8)), a))
# needle stamps: a tuft of 7 short strokes, at 4× then down
needle_stamps = []
for k in range(6):
    big = Image.new('L', (96, 96), 0); ba = Image.new('L', (96, 96), 0)
    d1, d2 = ImageDraw.Draw(big), ImageDraw.Draw(ba)
    for j in range(7):
        ang = math.radians(-90 + (j - 3) * 16 + rnd.uniform(-6, 6)); L = rnd.uniform(30, 44)
        x1, y1 = 48 + math.cos(ang) * L, 80 + math.sin(ang) * L
        tone = int(255 * rnd.uniform(0.82, 1.0))
        d1.line((48, 80, x1, y1), fill=tone, width=6); d2.line((48, 80, x1, y1), fill=255, width=6)
    needle_stamps.append((big.resize((24, 24), Image.LANCZOS), ba.resize((24, 24), Image.LANCZOS)))
fl = tile_scatter(leaf_stamps, 520, 21, 0.22)
fn = tile_scatter(needle_stamps, 2000, 23, 0.18)
z = np.full((T, T), 0.5, np.float32)
Image.merge('RGB', [Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)) for x in (fl, fn, z)]).save(os.path.join(out, 'foliage.png'))

# cactus (procedural): 256², tiles both ways. R — one rib across u (ridge lit in the middle, valleys dark at the
# edges, 3 soft bands), G — its spines: 2 areoles a tile on the ridge (a pale felt dot, 6–8 spines radiating);
# B — pad (prickly pear) skin, a faint mottle; A — its spines: areoles on an offset grid, short tufts
SS = 4; TB = T * SS
u = (np.arange(T) + 0.5) / T
rib = np.tile(soft_posterize(0.5 + 0.5 * np.cos(2 * math.pi * (u - 0.5)), 3, 0.5)[None, :], (T, 1))
rib = 0.5 + (rib - rib.mean()) * 0.55
def spines(points, rlen, count, seed):
    im = Image.new('L', (TB, TB), 0); d = ImageDraw.Draw(im); r = random.Random(seed)
    for (px, py) in points:
        for dx in (-TB, 0, TB):
            for dy in (-TB, 0, TB):
                cx, cy = px * TB + dx, py * TB + dy
                for j in range(count):
                    a = j / count * math.tau + r.uniform(-0.3, 0.3); L = rlen * TB * r.uniform(0.6, 1.0)
                    d.line((cx, cy, cx + math.cos(a) * L, cy + math.sin(a) * L), fill=235, width=int(0.014 * TB) + 1)
                rr = 0.04 * TB
                d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=255)
    return np.asarray(im.resize((T, T), Image.LANCZOS), np.float32) / 255
rib_sp = spines([(0.5, 0.25), (0.5, 0.75)], 0.34, 7, 31)
pad_sp = spines([(0.25, 0.25), (0.75, 0.25), (0.0, 0.75), (0.5, 0.75)], 0.17, 5, 37)
rp = random.Random(41); pm = np.zeros((T, T), np.float32)
yy, xx = np.mgrid[0:T, 0:T] / T
for k in range(5): pm += np.sin(2 * math.pi * (xx * rp.randint(1, 3) + yy * rp.randint(1, 3) + rp.random()))
pad = 0.5 + 0.08 * soft_posterize((pm - pm.min()) / (pm.max() - pm.min()), 3, 0.5) - 0.04
Image.merge('RGBA', [Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)) for x in (rib, rib_sp, pad, pad_sp)]).save(os.path.join(out, 'cactus.png'))
