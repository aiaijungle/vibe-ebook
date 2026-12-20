"""Stamp a transparent seal PNG onto a scanned document image (private use).

The seal image itself is NOT stored in this public repository. Keep it in the private
Drive folder recorded in ASSETS.md ("도장(인감) 자산") and pass its local path.

Usage:
  python scripts/apply_stamp.py DOC.jpg SEAL.png OUT.jpg --cx 827 --cy 1202 --size 84 [--clear 43]

  --cx/--cy  centre of the stamp position in DOC (pixels)
  --size     stamp diameter in pixels (match the "(인)" box or an existing stamp)
  --clear    optional radius: remove an existing red stamp at that spot first
             (neutral black text such as "(서명 또는 인)" is kept)
"""
import argparse
import numpy as np
from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('doc'); ap.add_argument('seal'); ap.add_argument('out')
    ap.add_argument('--cx', type=float, required=True); ap.add_argument('--cy', type=float, required=True)
    ap.add_argument('--size', type=int, default=84); ap.add_argument('--clear', type=float, default=0)
    a = ap.parse_args()
    doc = np.asarray(Image.open(a.doc).convert('RGB')).astype(float)
    if a.clear:
        H, W = doc.shape[:2]; Y, X = np.mgrid[0:H, 0:W]
        disk = (X - a.cx) ** 2 + (Y - a.cy) ** 2 <= a.clear ** 2
        r, g, b = doc[..., 0], doc[..., 1], doc[..., 2]
        text = (doc.max(axis=2) < 120) & ((r - np.minimum(g, b)) < 25)
        doc[disk & ~text] = 255
    s = np.asarray(Image.open(a.seal).convert('RGBA').resize((a.size, a.size), Image.LANCZOS)).astype(float) / 255
    px, py = int(round(a.cx - a.size / 2)), int(round(a.cy - a.size / 2))
    base = doc / 255
    reg = base[py:py + a.size, px:px + a.size]
    alpha = s[..., 3:4]
    reg[:] = reg * (1 - alpha) + reg * s[..., :3] * alpha   # multiply blend, like ink on paper
    Image.fromarray((base * 255).clip(0, 255).astype(np.uint8)).save(a.out, quality=95)
    print('saved', a.out)


if __name__ == '__main__':
    main()
