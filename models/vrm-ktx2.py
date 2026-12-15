# A VRM's (GLB's) textures → KTX2 (KHR_texture_basisu), the rest of the file (meshes, VRM extensions) as it is:
# capped at MAX px; colour textures ETC1S, normal maps and thin face line-art UASTC (+zstd); the thumbnail (not a
# texture) a 64 px JPEG. Rebuilds the binary chunk with every bufferView 4-byte aligned. Needs toktx (KTX-Software).
import sys, json, struct, io, os, subprocess, tempfile
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
MAX = 1024
b = open(src, 'rb').read()
n = struct.unpack_from('<I', b, 12)[0]; j = json.loads(b[20:20 + n])
binlen = struct.unpack_from('<I', b, 20 + n)[0]; bin0 = 20 + n + 8; blob = b[bin0:bin0 + binlen]
thumb = (j.get('extensions', {}).get('VRMC_vrm', {}).get('meta', {}) or {}).get('thumbnailImage')
texImages = { t['source'] for t in j['textures'] if 'source' in t }
tmp = tempfile.mkdtemp()
new = {}
for i, im in enumerate(j['images']):
    bv = j['bufferViews'][im['bufferView']]; o = bv.get('byteOffset', 0); data = blob[o:o + bv['byteLength']]
    p = Image.open(io.BytesIO(data)); name = (im.get('name') or f'image{i}'); low = name.lower()
    if i == thumb or i not in texImages:
        p = p.convert('RGB'); p.thumbnail((64, 64)); out = io.BytesIO(); p.save(out, 'JPEG', quality=85); new[im['bufferView']] = out.getvalue(); im['mimeType'] = 'image/jpeg'
        print(f'{i:2} {name:18} thumbnail → JPEG {len(new[im["bufferView"]])//1024} KB'); continue
    if max(p.size) > MAX: p = p.resize((p.width * MAX // max(p.size), p.height * MAX // max(p.size)), Image.LANCZOS)
    normal = low.endswith('_nml'); fine = any(k in low for k in ('eyeline', 'brow', 'highlight', 'outline', 'mouth'))
    alpha = p.mode in ('RGBA', 'LA')
    png = os.path.join(tmp, f'{i}.png'); ktx = os.path.join(tmp, f'{i}.ktx2'); p.save(png)
    enc = [ '--encode', 'uastc', '--uastc_quality', '2', '--zcmp', '19' ] if normal or fine else [ '--encode', 'etc1s', '--clevel', '4', '--qlevel', '255' ]
    subprocess.run([ 'toktx', '--t2', *enc, '--genmipmap', '--assign_oetf', 'linear' if normal else 'srgb', '--target_type', 'RGBA' if alpha else 'RGB', ktx, png ], check=True)
    new[im['bufferView']] = open(ktx, 'rb').read(); im['mimeType'] = 'image/ktx2'
    print(f'{i:2} {name:18} {p.size} {"UASTC" if normal or fine else "ETC1S"} {len(data)//1024:5} → {len(new[im["bufferView"]])//1024:5} KB')
for t in j['textures']:
    if t.get('source') in texImages and j['images'][t['source']]['mimeType'] == 'image/ktx2':
        t.setdefault('extensions', {})['KHR_texture_basisu'] = { 'source': t.pop('source') }
for k in ('extensionsUsed', 'extensionsRequired'):
    j[k] = sorted(set(j.get(k, [])) | { 'KHR_texture_basisu' })
parts, off = [], 0
for k, bv in enumerate(j['bufferViews']):
    o = bv.get('byteOffset', 0); data = new.get(k, blob[o:o + bv['byteLength']])
    pad = (-off) % 4; parts.append(b'\0' * pad); off += pad
    bv['byteOffset'] = off; bv['byteLength'] = len(data); parts.append(data); off += len(data)
blob2 = b''.join(parts); blob2 += b'\0' * ((-len(blob2)) % 4)
j['buffers'][0]['byteLength'] = len(blob2)
js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * ((-len(js)) % 4)
total = 12 + 8 + len(js) + 8 + len(blob2)
open(dst, 'wb').write(struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(blob2), b'BIN\0') + blob2)
print(f'{len(b)/1048576:.2f} MB → {total/1048576:.2f} MB')
