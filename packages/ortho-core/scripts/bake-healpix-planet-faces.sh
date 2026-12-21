#!/usr/bin/env bash
# 惑星（火星・水星・金星）の束（標高 hpxd＋色 WebP）を面ごとに「焼く → 符号化 → 束ねる → Hugging Face に上げる」（2026-12-22・Kenji「各面、作ると同時に HF に上げていきましょう」）。
# 上げは裏で走らせ、次の面の焼きと重ねる。上げ終えた面は <work>/hf-done.txt に書く＝止まっても同じ命令で続きから（焼き済みのタイル・束も飛ばす）。
# 全部の面がそろったら面ごとの目録を 1 つにまとめた index.json（と README.md があれば）を最後に上げる。R2 へは別（put スクリプト）。
# 使い方（repo の根から・GDAL の Python・node・hf（ログイン済み）が要る）：
#   bash packages/ortho-core/scripts/bake-healpix-planet-faces.sh <body> <標高.tif> <色.tif> <work> [faces=0..11]
#     body＝mars｜mercury｜venus（段の既定：mars 標高 5・色 6／mercury 3・4／venus 2・7）
#     環境：PY（GDAL の python・既定 python3）・JOBS（既定 7）・DEM_ORDER・COLOR_ORDER（既定＝天体ごと）・COLOR2（色の穴を埋める予備の元・: で区切って順に）・
#           HF_DEM／HF_COLOR（既定 KenjiYoshida/equaltiles-<body>-{dem,color}）・NO_HF=1 で上げない
set -euo pipefail
BODY=${1:?body}; DEMSRC=${2:?dem tif}; COLSRC=${3:?colour tif}; WORK=${4:?work dir}; FACES=${5:-0,1,2,3,4,5,6,7,8,9,10,11}
case "$BODY" in mars) D0=5; C0=6;; mercury) D0=3; C0=4;; venus) D0=2; C0=7;; *) echo "body: mars|mercury|venus" >&2; exit 2;; esac
PY=${PY:-python3}; JOBS=${JOBS:-7}; DO=${DEM_ORDER:-$D0}; CO=${COLOR_ORDER:-$C0}
HF_DEM=${HF_DEM:-KenjiYoshida/equaltiles-$BODY-dem}; HF_COLOR=${HF_COLOR:-KenjiYoshida/equaltiles-$BODY-color}
S=packages/ortho-core/scripts
SRC2=(); IFS=: read -ra _c2 <<<"${COLOR2:-}"; for c in "${_c2[@]}"; do [ -n "$c" ] && SRC2+=(--src2 "$c"); done   # COLOR2＝予備の元（: で区切って何本でも・順に）
export HPX_AUTHALIC=1 ORTHO_ELLIPSOID=$(echo "$BODY" | tr a-z A-Z)
mkdir -p "$WORK/dem-pm" "$WORK/color-pm"; touch "$WORK/hf-done.txt"
# hpxd の段：粗い段から 2 段おき・刻みは段ごとに 4 倍（DEM_ORDER 5 → 段 1/3/5・16/4/1 m）
ORD=""; UNI=""; for ((k = DO, u = 0; k >= 0; k -= 2, u += 2)); do ORD="$k${ORD:+,$ORD}"; UNI="$u${UNI:+,$UNI}"; done
up() {   # up <repo> <file> <name>：上げ終えたら hf-done に書く
	local key="$1 $3"; grep -qxF "$key" "$WORK/hf-done.txt" && return 0
	[ -n "${NO_HF:-}" ] && return 0
	for i in 1 2 3 4 5; do hf upload "$1" "$2" "$3" --repo-type dataset --commit-message "add $3" >>"$WORK/hf.log" 2>&1 && { echo "$key" >>"$WORK/hf-done.txt"; echo "[hf] $key"; return 0; }; sleep $((i * 20)); done
	echo "[hf] FAILED $key" >&2; return 1
}
PIDS=()
for f in ${FACES//,/ }; do
	echo "=== face $f $(date +%H:%M:%S)"
	if [ ! -f "$WORK/dem-pm/f$f/face$f.pmtiles" ]; then
		"$PY" -I $S/bake-healpix-planet-dem.py --body "$BODY" --src "$DEMSRC" --out "$WORK/dem/f$f" --faces $f --order $DO --jobs $JOBS
		node $S/encode-healpix-dem-step.mjs --in="$WORK/dem/f$f" --out="$WORK/dem-hpxd/f$f" --orders=$ORD --units=$UNI
		node $S/pack-healpix-pmtiles.mjs --in="$WORK/dem-hpxd/f$f" --out="$WORK/dem-pm/f$f.tmp" && rm -rf "$WORK/dem-pm/f$f" && mv "$WORK/dem-pm/f$f.tmp" "$WORK/dem-pm/f$f"
	fi
	if [ ! -f "$WORK/color-pm/f$f/face$f.pmtiles" ]; then
		"$PY" -I $S/bake-healpix-planet-color.py --body "$BODY" --src "$COLSRC" ${SRC2[@]+"${SRC2[@]}"} --out "$WORK/color/f$f" --faces $f --max-order $CO --jobs $JOBS
		node $S/pack-healpix-pmtiles.mjs --in="$WORK/color/f$f" --out="$WORK/color-pm/f$f.tmp" && rm -rf "$WORK/color-pm/f$f" && mv "$WORK/color-pm/f$f.tmp" "$WORK/color-pm/f$f"
	fi
	( up "$HF_DEM" "$WORK/dem-pm/f$f/face$f.pmtiles" "face$f.pmtiles" && up "$HF_COLOR" "$WORK/color-pm/f$f/face$f.pmtiles" "face$f.pmtiles" ) &
	PIDS+=($!)
done
for p in "${PIDS[@]}"; do wait "$p"; done
# 面ごとの目録を 1 つに（faces を並べ、tiles・bytes を足す）＝全部の面がそろった時だけ
for kind in dem color; do
	node -e '
		const fs = require("fs"), path = require("path"), dir = process.argv[1];
		const parts = fs.readdirSync(dir).filter(d => /^f\d+$/.test(d)).map(d => JSON.parse(fs.readFileSync(path.join(dir, d, "index.json"), "utf8")));
		const faces = parts.flatMap(p => p.faces).sort((a, b) => a.face - b.face);
		if (faces.length !== 12) { console.log(`[index] ${dir}: ${faces.length}/12 faces, index.json not written`); process.exit(0); }
		for (const p of faces) fs.copyFileSync(path.join(dir, "f" + p.face, p.file), path.join(dir, p.file));
		const idx = { ...parts[0], made: new Date().toISOString(), faces, tiles: faces.reduce((s, p) => s + p.tiles, 0), bytes: faces.reduce((s, p) => s + p.bytes, 0) };
		fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(idx) + "\n");
		console.log(`[index] ${dir}: 12 faces, ${idx.tiles} tiles, ${(idx.bytes / 1e9).toFixed(2)} GB`);' "$WORK/$kind-pm"
done
if [ -f "$WORK/dem-pm/index.json" ] && [ -f "$WORK/color-pm/index.json" ]; then
	up "$HF_DEM" "$WORK/dem-pm/index.json" index.json; up "$HF_COLOR" "$WORK/color-pm/index.json" index.json
	[ -f "$WORK/dem-pm/README.md" ] && up "$HF_DEM" "$WORK/dem-pm/README.md" README.md
	[ -f "$WORK/color-pm/README.md" ] && up "$HF_COLOR" "$WORK/color-pm/README.md" README.md
fi
echo "=== done $(date +%H:%M:%S)"
