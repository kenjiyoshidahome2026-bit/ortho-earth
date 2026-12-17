#!/usr/bin/env python3
# Sentinel-2 EqualTiles の全球の予算（本人 12/17「全体予算を１００GBとして、調整をしましょう」）。
# budget.json に済んだ面の PMTiles の大きさを足し、残りの面を「元がある面積の割合」×済んだ面の密度で見積もる。
#   python3 s2-budget.py <dir> add <face> <bytes> <q_keep>  ／  python3 s2-budget.py <dir> qkeep  （次の面の残す側の質を出す）
import json, os, sys
COVER = [0.841, 0.503, 0.370, 0.284, 0.507, 0.335, 0.094, 0.348, 0.132, 0.266, 0.026, 0.257]   # 面ごとの S2 の 1° 升の割合（2026-12-17 に数えた）
BUDGET, SAFE = 100e9, 95e9
d, cmd = sys.argv[1], sys.argv[2]; p = os.path.join(d, "budget.json")
B = json.load(open(p)) if os.path.exists(p) else {"faces": {}}
def proj():
    done = B["faces"]; used = sum(v["bytes"] for v in done.values())
    if not done: return used, None
    dens = used / sum(COVER[int(f)] for f in done)
    rest = sum(COVER[f] for f in range(12) if str(f) not in done)
    return used, used + dens * rest
if cmd == "add":
    f, by, qk = sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
    B["faces"][f] = {"bytes": by, "q_keep": qk}; json.dump(B, open(p, "w"), indent=1)
    u, pr = proj(); print(f"[budget] used {u/1e9:.1f} GB / projected {pr/1e9:.1f} GB (budget {BUDGET/1e9:.0f})")
elif cmd == "qkeep":
    u, pr = proj()
    print(80 if pr is None or pr <= SAFE else 70 if pr <= SAFE / 0.8 else 60)
