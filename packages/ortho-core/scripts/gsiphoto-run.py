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

def extract(npix, dest, logf):
    if os.path.exists(dest): return
    b = bbox(npix)
    for attempt in range(6):
        try:
            run(["pmtiles", "extract", URL, dest + ".part", f"--bbox={b[0]:.6f},{b[1]:.6f},{b[2]:.6f},{b[3]:.6f}", "--download-threads=8"], logf)
            os.replace(dest + ".part", dest); return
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

def sub_dirs(tdir, npix):
    """N3 の区画の山を N4 の 4 つに分けた入口（index.json＋tiles.txt＋Norder* への symlink）を作る"""
    idx = json.load(open(os.path.join(tdir, "index.json")))
    tl = [l.strip() for l in open(os.path.join(tdir, "tiles.txt")) if l.strip()]
    outs = []
    for c in range(4):
        n4 = npix * 4 + c; d = tdir + f"-n4-{n4}"; os.makedirs(d, exist_ok=True)
        mine = []
        for r in tl:
            o = int(r.split("/")[0][6:]); nn = int(r.rsplit("Npix", 1)[1].split(".")[0])
            if o >= 4 and nn >> (2 * (o - 4)) == n4: mine.append(r)
        for x in os.listdir(tdir):
            if x.startswith("Norder") and not os.path.exists(os.path.join(d, x)): os.symlink(os.path.join(tdir, x), os.path.join(d, x))
        open(os.path.join(d, "tiles.txt"), "w").write("\n".join(sorted(mine)) + "\n")
        j = dict(idx, minOrder=4, tiles=len(mine), tileList="tiles.txt"); j.pop("orders", None); j.pop("bytesByOrder", None); j.pop("bytes", None)
        json.dump(j, open(os.path.join(d, "index.json"), "w"), ensure_ascii=False)
        if mine: outs.append((n4, d))
    return outs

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
        # N3 のタイル（1 枚）を top 用に残す
        n3rel = G.tile_rel(3, b)
        if os.path.exists(os.path.join(tdir, n3rel)):
            os.makedirs(os.path.dirname(os.path.join(W, "keep", n3rel)), exist_ok=True); shutil.copy(os.path.join(tdir, n3rel), os.path.join(W, "keep", n3rel))
        shutil.rmtree(pdir, ignore_errors=True)
        name = "EqualTiles GSI seamlessphoto (Japan, N16 0.39 m)"
        if idx["bytes"] <= LIMIT:
            parts = [(f"N3-{b}", tdir)]
        else:
            parts = [(f"N4-{n4}", d) for n4, d in sub_dirs(tdir, b)]
            log(f"N3 {b}: over {LIMIT/1e9:.0f} GB → {len(parts)} files by N4")
        up = []
        for nm, d in parts:
            od = os.path.join(pdir, nm); pack(d, od, name, L)
            os.replace(os.path.join(od, "face1.pmtiles"), os.path.join(pdir, f"{nm}.pmtiles"))
            os.replace(os.path.join(od, "index.json"), os.path.join(pdir, f"index-{nm}.json")); shutil.rmtree(od)
            up += [f"{nm}.pmtiles", f"index-{nm}.json"]
        shutil.copy(os.path.join(tdir, "index.json"), os.path.join(pdir, f"tiles-N3-{b}.json")); up.append(f"tiles-N3-{b}.json")
        log(f"N3 {b}: uploading {[u for u in up if u.endswith('.pmtiles')]}")
        upload(pdir, up, f"N3 {b}", L)
        ok = all(hf_size(u) == os.path.getsize(os.path.join(pdir, u)) for u in up if u.endswith(".pmtiles"))
        if not ok: raise RuntimeError(f"HF size mismatch for N3 {b} — keeping local files")
        with open(done_p, "a") as fh: fh.write(f"{b} {idx['tiles']} {idx['bytes']} {time.time()-t0:.0f}\n")
        shutil.rmtree(tdir, ignore_errors=True)
        for x in os.listdir(os.path.join(W, "tiles")):
            if x.startswith(f"N3-{b}-n4-"): shutil.rmtree(os.path.join(W, "tiles", x), ignore_errors=True)
        shutil.rmtree(pdir, ignore_errors=True); os.remove(src)
        log(f"N3 {b}: done, uploaded and removed locally ({(time.time()-t0)/3600:.2f} h)")
    log("all blocks done")

if __name__ == "__main__": main()
