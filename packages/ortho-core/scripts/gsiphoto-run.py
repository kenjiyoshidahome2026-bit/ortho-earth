#!/usr/bin/env python3
# 地理院写真の EqualTiles を日本全体で焼いて HF へ上げる（2026-12-22・Kenji「M５でデータを上げてください」「しばらく全速力でいいです」）。
#   N3 の区画ごとに：元を切り出す（次の区画の分は焼いている間に先に落とす）→ N16〜N3 を焼く → 束ねる（45 GB を超えたら N4 ごとに分ける）
#   → HF へ上げる → HF の大きさを確かめて手元を消す。区画の N3 のタイルだけ keep/ に残し、最後に N0〜N2 の束（top）を作って上げる。
#   途中で止めても同じコマンドで続きから（済んだ区画は <work>/blocks-done.txt）。止める：touch <work>/STOP（今の区画を上げ終えて止まる）
#   使い方：python3 gsiphoto-run.py --work=~/gis-hub/gsiphoto/run --land=~/gis-hub/gsiphoto/land-japan.gpkg --jobs=16
import argparse, json, os, shutil, subprocess, sys, threading, time
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv; sys.argv = [sys.argv[0]]
import importlib.util
_spec = importlib.util.spec_from_file_location("gsi", os.path.join(HERE, "bake-healpix-gsiphoto.py")); G = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(G)
sys.argv = _argv

URL = "https://data.source.coop/smartmaps/japan-seamlessphoto/pmtiles/z18.pmtiles"
REPO = "KenjiYoshida/equaltiles-gsiphoto"
LIMIT = 45e9
ORTHO = os.path.abspath(os.path.join(HERE, "../../.."))
# 日本に掛かる N3 の区画（面 1）＝元の z9 の在る所から（試し焼きで数えた 23 個・小さい順に試すため最初は 69）
# 元の z9 のタイルの角と中を全部見て数えた 33 個（陸の無い区画は焼いて 0 枚＝上げずに済みにする）。最初は小さい 80（南鳥島・小笠原）で通しを確かめる
BLOCKS = [80, 101, 90, 79, 88, 89, 78, 77, 82, 76, 71, 100, 75, 73, 70, 91, 112, 103, 83, 97, 102, 74,
          67, 68, 69, 72, 92, 94, 113, 114, 115, 116, 431]

def log(*a):
    print(time.strftime("%m-%d %H:%M:%S"), *a, flush=True)

def cell_of(npix):
    f = npix // 64; m = npix % 64; x = y = 0
    for b in range(3): x |= ((m >> (2 * b)) & 1) << b; y |= ((m >> (2 * b + 1)) & 1) << b
    return f, x, y

def bbox(npix, order=3):
    f, x, y = cell_of(npix) if order == 3 else npix
    k = 1 << order; t = np.linspace(0, 1, 65)
    X, Y = np.meshgrid((x + t) / k, (y + t) / k); la, lo = G.B.xyf2ll(X, Y, f)
    return lo.min() - 0.003, la.min() - 0.003, lo.max() + 0.003, la.max() + 0.003

def run(cmd, logf, **kw):
    with open(logf, "a") as fh:
        r = subprocess.run(cmd, stdout=fh, stderr=subprocess.STDOUT, **kw)
    if r.returncode != 0: raise RuntimeError(f"failed ({r.returncode}): {' '.join(map(str, cmd))[:200]}")

def region(npix, path):
    """N3 の区画の境（菱形）を少し外へ広げた多角形の GeoJSON（箱で切ると菱形の 2 倍を落とす＝落としと置き場が倍になる）"""
    f, x, y = cell_of(npix); k = 8; e = 0.004; t = np.linspace(-e, 1 + e, 129)
    edge = [(x + t, np.full_like(t, y - e)), (np.full_like(t, x + 1 + e), y + t), (x + t[::-1], np.full_like(t, y + 1 + e)), (np.full_like(t, x - e), y + t[::-1])]
    X = np.concatenate([a for a, _ in edge]) / k; Y = np.concatenate([b for _, b in edge]) / k
    la, lo = G.B.xyf2ll(X, Y, f)
    ring = [[float(o), float(a)] for a, o in zip(la, lo)]; ring.append(ring[0])
    json.dump({"type": "Polygon", "coordinates": [ring]}, open(path, "w"))

def extract(npix, dest, logf):
    if os.path.exists(dest): return
    reg = dest + ".region.geojson"; region(npix, reg)
    while shutil.disk_usage(os.path.dirname(dest)).free < 450e9:   # 先読みは置き場に余裕がある時だけ（今の区画の焼き・束ねが終わるのを待つ）
        time.sleep(120)
    for attempt in range(6):
        try:
            run(["pmtiles", "extract", URL, dest + ".part", f"--region={reg}", "--download-threads=8"], logf)
            os.replace(dest + ".part", dest); os.remove(reg); return
        except Exception as e:
            log(f"extract {npix} retry {attempt}: {e}"); time.sleep(60 * (attempt + 1))
    raise RuntimeError(f"extract {npix} failed")

def hf_size(path):
    r = subprocess.run(["curl", "-sIL", f"https://huggingface.co/datasets/{REPO}/resolve/main/{path}"], capture_output=True, text=True)
    sz = [l.split(":", 1)[1].strip() for l in r.stdout.splitlines() if l.lower().startswith("x-linked-size:")]
    return int(sz[-1]) if sz else None

def upload(local_dir, files, msg, logf):
    inc = []
    for f in files: inc += ["--include", f]
    for i in range(5):
        try: run(["hf", "upload", REPO, local_dir, ".", "--repo-type", "dataset", *inc, "--commit-message", msg], logf); return
        except Exception as e: log(f"upload retry {i}: {e}"); time.sleep(60 * (i + 1))
    raise RuntimeError("upload failed")

def pack(tdir, outdir, name, logf):
    env = dict(os.environ, HPX_AUTHALIC="1")
    run(["node", "packages/ortho-core/scripts/pack-healpix-pmtiles.mjs", f"--in={tdir}", f"--out={outdir}", f"--name={name}", "--verify=300",
         f"--attribution={G.ATTR}"], logf, cwd=ORTHO, env=env)

def split_parts(tdir, npix):
    """N3 の区画の山を、1 ファイル LIMIT 以下になるまで細かい段（N4, N5, …）の区画に分ける。返り値＝[(名前, 入口のフォルダ, その区画のタイルの相対パスの列)]。
    入口のフォルダ＝index.json＋tiles.txt＋Norder* への symlink（pack-healpix-pmtiles.mjs がそのまま読める）"""
    idx = json.load(open(os.path.join(tdir, "index.json")))
    tl = [l.strip() for l in open(os.path.join(tdir, "tiles.txt")) if l.strip()]
    info = []
    for r in tl:
        o = int(r.split("/")[0][6:]); nn = int(r.rsplit("Npix", 1)[1].split(".")[0])
        info.append((r, o, nn, os.path.getsize(os.path.join(tdir, r))))
    def group(items, order, cell):
        tot = sum(x[3] for x in items)
        if tot <= LIMIT or order >= 8: return [(order, cell, items)]
        out = []
        for c in range(4):
            sub = cell * 4 + c
            mine = [x for x in items if x[1] >= order + 1 and x[2] >> (2 * (x[1] - order - 1)) == sub]
            if mine: out += group(mine, order + 1, sub)
        return out
    groups = group(info, 3, npix)
    res = []
    for order, cell, items in groups:
        nm = f"N{order}-{cell}"
        if order == 3: res.append((nm, tdir, [x[0] for x in items])); continue
        d = tdir + f"-part-{nm}"; os.makedirs(d, exist_ok=True)
        for x in os.listdir(tdir):
            if x.startswith("Norder") and not os.path.exists(os.path.join(d, x)): os.symlink(os.path.join(tdir, x), os.path.join(d, x))
        rels = sorted(x[0] for x in items)
        open(os.path.join(d, "tiles.txt"), "w").write("\n".join(rels) + "\n")
        j = dict(idx, minOrder=order, tiles=len(rels), tileList="tiles.txt"); j.pop("orders", None); j.pop("bytesByOrder", None); j.pop("bytes", None)
        json.dump(j, open(os.path.join(d, "index.json"), "w"), ensure_ascii=False)
        res.append((nm, d, rels))
    return res

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True); ap.add_argument("--land", required=True); ap.add_argument("--jobs", type=int, default=16)
    ap.add_argument("--blocks", default=None, help="カンマ区切りの N3 の番号（既定＝日本の 23 個）")
    a = ap.parse_args()
    W = os.path.abspath(os.path.expanduser(a.work)); os.makedirs(W, exist_ok=True)
    land = os.path.abspath(os.path.expanduser(a.land))
    for d in ("src", "tiles", "pm", "keep", "logs"): os.makedirs(os.path.join(W, d), exist_ok=True)
    done_p = os.path.join(W, "blocks-done.txt")
    done = {int(l.split()[0]) for l in open(done_p)} if os.path.exists(done_p) else set()
    blocks = [int(x) for x in a.blocks.split(",")] if a.blocks else BLOCKS
    todo = [b for b in blocks if b not in done]
    log(f"blocks to do {todo} (done {sorted(done)})")
    py = sys.executable; BAKE = os.path.join(HERE, "bake-healpix-gsiphoto.py")
    pre = {}
    def prefetch(b):
        if b not in pre:
            th = threading.Thread(target=extract, args=(b, os.path.join(W, "src", f"N3-{b}.pmtiles"), os.path.join(W, "logs", f"extract-{b}.log")), daemon=True)
            th.start(); pre[b] = th
    for i, b in enumerate(todo):
        if os.path.exists(os.path.join(W, "STOP")): log("STOP: exit"); os.remove(os.path.join(W, "STOP")); return
        t0 = time.time(); L = os.path.join(W, "logs", f"N3-{b}.log")
        src = os.path.join(W, "src", f"N3-{b}.pmtiles"); tdir = os.path.join(W, "tiles", f"N3-{b}"); pdir = os.path.join(W, "pm", f"N3-{b}")
        prefetch(b); pre[b].join()
        if not os.path.exists(src): raise RuntimeError(f"no source for {b}")
        if i + 1 < len(todo): prefetch(todo[i + 1])
        log(f"N3 {b}: source {os.path.getsize(src)/1e9:.1f} GB — baking")
        f, x, y = cell_of(b)
        run([py, BAKE, f"--src={src}", f"--land={land}", f"--out={tdir}", f"--cell=3/{f}/{x}/{y}", f"--jobs={a.jobs}"], L)
        run([py, BAKE, f"--out={tdir}", "--phase=up", "--top=3", f"--jobs={a.jobs}"], L)
        idx = json.load(open(os.path.join(tdir, "index.json")))
        log(f"N3 {b}: {idx['tiles']} tiles {idx['bytes']/1e9:.2f} GB ({(time.time()-t0)/3600:.2f} h) — packing")
        if idx["tiles"] == 0:
            with open(done_p, "a") as fh: fh.write(f"{b} 0 0 {time.time()-t0:.0f}\n")
            shutil.rmtree(tdir, ignore_errors=True); os.remove(src); log(f"N3 {b}: no land tiles — nothing to upload"); continue
        # N3〜N5 のタイル（区画に 21 枚まで）を top 用に残す（分けた束には分けた段より粗いタイルが入らない＝top で補う）
        for r in open(os.path.join(tdir, "tiles.txt")):
            r = r.strip()
            if r and int(r.split("/")[0][6:]) <= 5:
                os.makedirs(os.path.dirname(os.path.join(W, "keep", r)), exist_ok=True); shutil.copy(os.path.join(tdir, r), os.path.join(W, "keep", r))
        shutil.rmtree(pdir, ignore_errors=True); os.makedirs(pdir, exist_ok=True)
        if os.path.exists(src): os.remove(src)   # 焼き終えたら元は要らない（置き場を空ける）
        name = "EqualTiles GSI seamlessphoto (Japan, N16 0.39 m)"
        parts = split_parts(tdir, b)
        if len(parts) > 1: log(f"N3 {b}: over {LIMIT/1e9:.0f} GB → {len(parts)} files {[p[0] for p in parts]}")
        shutil.copy(os.path.join(tdir, "index.json"), os.path.join(pdir, f"tiles-N3-{b}.json"))
        for nm, d, rels in parts:
            od = os.path.join(pdir, nm); pack(d, od, name, L)
            os.replace(os.path.join(od, "face1.pmtiles"), os.path.join(pdir, f"{nm}.pmtiles"))
            os.replace(os.path.join(od, "index.json"), os.path.join(pdir, f"index-{nm}.json")); shutil.rmtree(od)
            up = [f"{nm}.pmtiles", f"index-{nm}.json"]
            log(f"N3 {b}: uploading {nm} ({os.path.getsize(os.path.join(pdir, nm + '.pmtiles'))/1e9:.1f} GB)")
            upload(pdir, up, f"N3 {b}: {nm}", L)
            if hf_size(f"{nm}.pmtiles") != os.path.getsize(os.path.join(pdir, f"{nm}.pmtiles")): raise RuntimeError(f"HF size mismatch for {nm} — keeping local files")
            os.remove(os.path.join(pdir, f"{nm}.pmtiles"))
            if d != tdir:   # 上げた区画のタイルは消す（次の区画を束ねる置き場を空ける）
                for r in rels:
                    try: os.remove(os.path.join(tdir, r))
                    except FileNotFoundError: pass
                shutil.rmtree(d, ignore_errors=True)
        upload(pdir, [f"tiles-N3-{b}.json"], f"N3 {b}: tile counts", L)
        with open(done_p, "a") as fh: fh.write(f"{b} {idx['tiles']} {idx['bytes']} {time.time()-t0:.0f}\n")
        shutil.rmtree(tdir, ignore_errors=True); shutil.rmtree(pdir, ignore_errors=True)
        log(f"N3 {b}: done, uploaded and removed locally ({(time.time()-t0)/3600:.2f} h)")
    log("all blocks done")

if __name__ == "__main__": main()
