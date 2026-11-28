# Gera todos os ícones do Valorian. Uso: python3 scripts/valorian_icons.py .
import sys
from PIL import Image, ImageDraw
R = sys.argv[1]  # repo root
S = 4096  # supersample canvas

def lerp(a,b,t): return tuple(int(a[i]+(b[i]-a[i])*t) for i in range(3))
C1, C2 = (76, 29, 149), (13, 148, 136)   # violet -> teal

def gradient(size):
    g = Image.new('RGB', (size, size))
    px = g.load()
    for y in range(size):
        for x in range(size):
            px[x, y] = lerp(C1, C2, (x + y) / (2 * size - 2))
    return g

def mark(size, color, scale=1.0):
    """White V with a node dot, on transparent, centred."""
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    c = size / 2; u = size * 0.30 * scale
    w = int(size * 0.11 * scale)
    top_l = (c - u, c - u * 0.85); bottom = (c, c + u * 0.95); top_r = (c + u, c - u * 0.85)
    d.line([top_l, bottom, top_r], fill=color, width=w, joint='curve')
    for p in (top_l, bottom, top_r):
        d.ellipse([p[0]-w/2, p[1]-w/2, p[0]+w/2, p[1]+w/2], fill=color)
    r = w * 0.95; nd = (top_r[0], top_r[1])
    d.ellipse([nd[0]-r, nd[1]-r, nd[0]+r, nd[1]+r], fill=color)
    return im

def tile(size, pad=0.0, radius=0.225):
    full = S
    bg = gradient(256).resize((full, full), Image.BICUBIC).convert('RGBA')
    m = Image.new('L', (full, full), 0)
    inset = int(full * pad)
    ImageDraw.Draw(m).rounded_rectangle([inset, inset, full - inset - 1, full - inset - 1],
                                         radius=int((full - 2 * inset) * radius), fill=255)
    out = Image.new('RGBA', (full, full), (0, 0, 0, 0))
    out.paste(bg, (0, 0), m)
    mk = mark(full, (255, 255, 255, 255), scale=1 - 2 * pad)
    out.alpha_composite(mk)
    return out.resize((size, size), Image.LANCZOS)

def save(img, path, **kw): img.save(f'{R}/{path}', **kw); print('wrote', path)

full = tile(1024)                       # edge-to-edge (matches original icon.png)
bigsur = tile(1024, pad=0.09)           # macOS Big Sur style padding
save(full, 'resources/icon.png')
save(bigsur, 'resources/icons/logseq_big_sur.png')
save(tile(512, pad=0.09), 'resources/icons/logseq.png')
save(tile(192), 'resources/img/logo.png')
mono = mark(S, (94, 94, 94, 255), scale=0.6).resize((1024, 1024), Image.LANCZOS)
save(mono, 'resources/icon_monochrome.png')
ico_sizes = [(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)]
for p in ['resources/icons/logseq.ico', 'resources/icons/logseq_big_sur.ico']:
    save(tile(256, pad=0.0 if 'big_sur' not in p else 0.09), p, sizes=ico_sizes)
for p in ['resources/icons/logseq.icns', 'resources/icons/logseq_big_sur.icns']:
    save(bigsur, p)
# Android adaptive icon: background = gradient, foreground = mark in safe zone (66%)
save(gradient(432).convert('RGBA'), 'resources/mobile/android/icon-background.png')
save(mark(S, (255,255,255,255), scale=0.62).resize((432,432), Image.LANCZOS), 'resources/mobile/android/icon-foreground.png')
