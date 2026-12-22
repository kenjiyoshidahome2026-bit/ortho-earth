#!/usr/bin/env python3
# 地理院写真の元（z18 の PMTiles）と、焼いた EqualTiles（N16）を同じ所で並べた PNG を作る（2026-12-22・試し焼きの確かめ）。
#   左：元の z18 のタイル（北が上・Web メルカトル）／中：焼いた N16 を同じ枠に引き戻した物（双一次）／右：焼いた N16 のタイル 1 枚をそのまま（面の向き＝ix 右・iy 下）
#   透明（海）は市松模様で見せる。
#   使い方：python3 gsiphoto-compare.py --src=src.pmtiles --tiles=out/x --at=lat,lon --title=新宿 --png=x.png [--size=1024]
import argparse, io, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont
HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv; sys.argv = [sys.argv[0]]
import importlib.util
_spec = importlib.util.spec_from_file_location("gsi", os.path.join(HERE, "bake-healpix-gsiphoto.py")); G = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(G)
sys.argv = _argv

def checker(h, w, s=16):
    y, x = np.mgrid[0:h, 0:w]; c = (((y // s) + (x // s)) % 2) * 40 + 190
    return np.dstack([c, c, c]).astype(np.float32)

def over(rgba):
    a = rgba[..., 3:4].astype(np.float32) / 255
    return (rgba[..., :3] * a + checker(*rgba.shape[:2]) * (1 - a)).astype(np.uint8)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src"); ap.add_argument("--tiles"); ap.add_argument("--at"); ap.add_argument("--title", default="")
    ap.add_argument("--png"); ap.add_argument("--size", type=int, default=1024)
    a = ap.parse_args()
    lat, lon = map(float, a.at.split(",")); S = a.size
    cx, cy = G.merc(np.array(lat), np.array(lon)); cx, cy = float(cx), float(cy)
    x0, y0 = cx - S / 2, cy - S / 2
    # 左：元
    pm = G.PM(a.src); left = np.zeros((S, S, 4), np.uint8)
    for ty in range(int(y0 // 256), int((y0 + S) // 256) + 1):
        for tx in range(int(x0 // 256), int((x0 + S) // 256) + 1):
            b = pm.get(18, tx, ty)
            if b is None: continue
            im = np.asarray(Image.open(io.BytesIO(b)).convert("RGBA"))
            r0, c0 = int(ty * 256 - y0), int(tx * 256 - x0)
            rs, cs = max(0, r0), max(0, c0); re_, ce = min(S, r0 + 256), min(S, c0 + 256)
            if rs < re_ and cs < ce: left[rs:re_, cs:ce] = im[rs - r0:re_ - r0, cs - c0:ce - c0]
    # 中：焼いた N16 を同じ枠へ
    gy, gx = np.mgrid[0:S, 0:S].astype(np.float64) + 0.5
    mx = x0 + gx; my = y0 + gy
    lo = mx / G.GPX * 360 - 180; la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * my / G.GPX))))
    x, y, f = G.ll2xyf(la.ravel(), lo.ravel()); f0 = int(np.bincount(f).argmax())
    K = 1 << G.PXO; px = x * K - 0.5; py = y * K - 0.5
    ix0, iy0 = int(px.min()) // 256 - 1, int(py.min()) // 256 - 1; ix1, iy1 = int(px.max()) // 256 + 1, int(py.max()) // 256 + 1
    can = np.zeros(((iy1 - iy0 + 1) * 256, (ix1 - ix0 + 1) * 256, 4), np.float32)
    for iy in range(iy0, iy1 + 1):
        for ix in range(ix0, ix1 + 1):
            p = os.path.join(a.tiles, G.tile_rel(16, G.B.npix(16, f0, ix, iy)))
            if os.path.exists(p):
                can[(iy - iy0) * 256:(iy - iy0 + 1) * 256, (ix - ix0) * 256:(ix - ix0 + 1) * 256] = np.asarray(Image.open(p).convert("RGBA"), np.float32)
    qx = px - ix0 * 256; qy = py - iy0 * 256
    qx0 = np.clip(np.floor(qx).astype(int), 0, can.shape[1] - 2); qy0 = np.clip(np.floor(qy).astype(int), 0, can.shape[0] - 2)
    fx = (qx - qx0)[:, None]; fy = (qy - qy0)[:, None]
    v = can[qy0, qx0] * (1 - fx) * (1 - fy) + can[qy0, qx0 + 1] * fx * (1 - fy) + can[qy0 + 1, qx0] * (1 - fx) * fy + can[qy0 + 1, qx0 + 1] * fx * fy
    mid = np.clip(np.rint(v), 0, 255).astype(np.uint8).reshape(S, S, 4)
    # 右：中心の N16 タイル 1 枚そのまま（2 倍）
    xc, yc, fc = G.ll2xyf(np.array([lat]), np.array([lon]))
    tix, tiy = int(xc[0] * (1 << 16)), int(yc[0] * (1 << 16)); nn = G.B.npix(16, int(fc[0]), tix, tiy)
    tp = os.path.join(a.tiles, G.tile_rel(16, nn))
    raw = np.asarray(Image.open(tp).convert("RGBA").resize((512, 512), Image.NEAREST)) if os.path.exists(tp) else np.zeros((512, 512, 4), np.uint8)
    kb = os.path.getsize(tp) / 1024 if os.path.exists(tp) else 0
    # 組む
    pad, top = 16, 56
    Wt = S * 2 + 512 + pad * 4; Ht = S + top + pad + 40
    img = Image.new("RGB", (Wt, Ht), (250, 250, 250)); d = ImageDraw.Draw(img)
    try: font = ImageFont.truetype("/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc", 22); small = ImageFont.truetype("/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", 17)
    except Exception: font = small = ImageFont.load_default()
    d.text((pad, 14), f"{a.title}  ({lat:.4f}, {lon:.4f})", fill=(20, 20, 20), font=font)
    img.paste(Image.fromarray(over(left)), (pad, top)); img.paste(Image.fromarray(over(mid)), (pad * 2 + S, top)); img.paste(Image.fromarray(over(raw)), (pad * 3 + S * 2, top))
    d.text((pad, top + S + 8), "元：地理院 seamlessphoto z18（約 0.49 m・JPEG）", fill=(40, 40, 40), font=small)
    d.text((pad * 2 + S, top + S + 8), "焼いた EqualTiles N16（0.39 m・WebP 80）を同じ枠に引き戻し", fill=(40, 40, 40), font=small)
    d.text((pad * 3 + S * 2, top + 520), f"N16 のタイル 1 枚そのまま\nNpix{nn}（{kb:.1f} KB・2 倍）", fill=(40, 40, 40), font=small)
    img.save(a.png, optimize=True)
    print(a.png, img.size)

if __name__ == "__main__": main()
