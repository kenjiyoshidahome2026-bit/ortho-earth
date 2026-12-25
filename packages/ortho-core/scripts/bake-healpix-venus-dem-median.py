#!/usr/bin/env python3
# 金星の標高の点状の穴・とげ（軌道沿いの点々）を 5×5 の中央値で消した写しを作る（4641 m の格子のまま・経度は回り込み）。
#   bake-healpix-venus-color.py の --dem に渡す色付け用（2026-12-25）。入力は bake-healpix-planet-dem.py --body venus が作る穴埋めの写し。
# 使い方：python3 -I packages/ortho-core/scripts/bake-healpix-venus-dem-median.py <Venus_Magellan_Topography_Global_4641m_v02.tif.filled.tif> <dem-clean-med5.tif>
import sys, numpy as np
from numpy.lib.stride_tricks import sliding_window_view as swv
from osgeo import gdal
if len(sys.argv) != 3 or sys.argv[1] in ("-h", "--help"):
    print("usage: bake-healpix-venus-dem-median.py <in.tif> <out.tif>"); sys.exit(0 if len(sys.argv) == 2 else 2)
gdal.UseExceptions()
src, dst = sys.argv[1], sys.argv[2]
ds = gdal.Open(src); a = ds.GetRasterBand(1).ReadAsArray().astype(np.int16)
r = 2; p = np.pad(a, ((r, r), (0, 0)), mode="edge"); p = np.concatenate([p[:, -r:], p, p[:, :r]], 1)   # 経度は回り込み
out = np.empty_like(a)
for y0 in range(0, a.shape[0], 256):
    y1 = min(a.shape[0], y0 + 256)
    w = swv(p[y0:y1 + 2 * r], (2 * r + 1, 2 * r + 1)).reshape(y1 - y0, a.shape[1], -1)
    out[y0:y1] = np.median(w, -1).astype(np.int16)
d = gdal.GetDriverByName("GTiff").CreateCopy(dst, ds, options=["COMPRESS=DEFLATE", "TILED=YES"])
d.GetRasterBand(1).WriteArray(out); d.FlushCache()
print("diff>300m px:", int((np.abs(out.astype(int) - a) > 300).sum()), "of", a.size)
