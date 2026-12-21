#!/usr/bin/env node
// 標高の EqualTiles の原版（bake-healpix-dem.mjs の出力＝可逆 WebP・整数 m）を、「親との差」の形（hpxd・src/elevation/healpixdemdiff.ts）へ作り直す（2026-11-30）。
// 本人（2026-11-30）カードで「親との差・誤差 1m」＝全球の原版 約 110 GB を 4 分の 1 前後へ（東アフリカ〜イランの標本で 0.25 倍・陰影差 p99 約 6/255）。
// 上の段から順に：いちばん粗い段（--in の minOrder）は高さそのもの、その下は「復号した親」の象限を 2 倍に引き伸ばした予測との差。GEL は読み直さない。
//
// 使い方（repo の根から）:
//   node packages/ortho-core/scripts/encode-healpix-demdiff.mjs --in=bake-out/hpx/dem-world --out=bake-out/hpx/dem-world-d1 --tol=1 --jobs=14
//   続けて束ねる：node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/dem-world-d1 --out=…
// 出力：<out>/Norder{k}/Dir{d}/Npix{n}.hpxd（deflate-raw 済み）＋ index.json（format hpxd・tol・段ごとの枚数と大きさ・原版との比）。
//   原版に無いタイルは作らない（子が無い＝読む側は親を引き伸ばす）。途中で止まったら同じコマンドで続きから（済んだ枝を <out>/done.txt に足す）。
//   --zero-nodata：ちょうど 0 m の画素を無し（透明）にする。GEL の海は「不透明の 0 m」＝海岸の海が平らな板になる → 透明にして下の海底地形（GEBCO）を見せる（2026-12-01）
//   --sea=<dir> --sea-max=5：粗い段（Norder ≤ sea-max）の無い画素（海）を、同じ升目の海底込みの標高タイル（altpbf・GEBCO から・GIS/hpx/elev と同じ物）で埋める。
//     Norder 5＝1 画素 約 400 m＝GEBCO（15″≒450 m）の素の細かさ。細かい段の海は透明のまま＝読む側は親を引き伸ばす（2026-12-01 本人「海の部分も荒くデータを持つ」）
//   --skip-flat [--skip-min=6]：親を引き伸ばすだけで誤差 tol 以内に収まり、子も無いタイルは書かない（平らな氷床・平野の細かい段が消える）。
//     読む側は「無いタイル＝親の引き伸ばし」なので見え方は同じ。Norder skip-min より粗い段は省かない（2026-12-01）
//   出典表記：原版の index.json の attribution をそのまま引き継ぐ。--attribution=<文> か --attribution-file=<ファイル> で置き換える
//     （GLO-30 を混ぜた版は Copernicus の表記が必須＝2026-12-01 に目録から抜けていた）
//   --fine-order=10 [--fine-unit=0.25 --fine-tol=0]：Norder fine-order 以上のタイルを版 2（高さの刻み fine-unit m・誤差 fine-tol 刻み）で書く
//     （2026-12-02・本人「日本は N9 以下も地理院の 10 m 標高から作り直して N10 を足し、高さの刻みを 0.25 m 以下に」）。
//     Norder 10 は日本（地理院 DEM10B・0.1 m）にしか無い＝世界の他の所は 1 バイトも変わらない。tol 0＝0.25 m 刻みでそのまま（丸めの誤差 ±0.125 m）。
//     それより粗い段は今まで通り整数 m・誤差 ±tol（原版が 0.1 m の値を持っていても 1 m に丸める）。細かいタイルは平らでも省かない。
//   --overview-min=0：原版の minOrder より粗い段（Norder 0・1）を「見渡し用」に足す（2026-12-02・本人「Norder0/1も作ったほうがいいのでは？」）。
//     原版の minOrder の段（陸＋海で埋めた物）を 2×2 平均で上げ、高さそのもの（予測なし・誤差 ±tol）で持つ。親との差の起点は原版の minOrder のまま
//     （目録の rootOrder）＝他のタイルは 1 バイトも変わらない。済んだ出力に同じコマンドで足せる（済んだ枝は飛ばす・上の段と見渡し用だけ作り直す）。
//     読む側：Norder ≤ rootOrder のタイルは予測なし（高さそのもの）で復号する。
//   --sea-mask=<西,南,東,北>[;…] [--sea-mask-max=30]：箱の中で高さ sea-mask-max m 以下の画素を海（無し）にする＝粗い段は --sea の海底で、細かい段は親の引き伸ばしで埋まる。
//     元（GEL＝NASADEM の 1° 升目）が外洋の升目を 0 m 前後の雑音で埋めている所＝深い海の中に四角い台が立つ（2026-12-03・孀婦岩の升目 東経 140〜141°・北緯 29〜30°）。
//     済んだ出力に同じコマンドで掛け直せる：箱に触れる枝（と隣の 1 枚分）は済んでいても作り直し、その枝の古い出力は先に消す（平らで省くタイルが前の版で残らないように）。
//     箱から遠いタイルは 1 バイトも変わらない（予測は親の同じ象限からしか来ない）。上の段（枝の段より粗い）は毎回作り直す。
//   --check=N：書いた後、無作為に N 枚を読み戻して、原版との差が tol 以内かを確かめる（既定 200）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData, threadId } from "node:worker_threads";
import sharp from "sharp";
import { decode as decodeAltpbf } from "altpbf";
import { hpxPath, cellOf, hpxPixelLonLat, nestToLonLat, hpxLatMismatch, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
import { decodeMapboxRGBA, hpxParentDem } from "../src/elevation/healpixdem.ts";
import { hpxUpsampleQuadrant, encodeHpxDemDiff, decodeHpxDemDiff, hpxDemDiffDiv } from "../src/elevation/healpixdemdiff.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const CFG = isMainThread ? {
	in: path.resolve(ROOT, opt("in", "bake-out/hpx/dem")), out: path.resolve(ROOT, opt("out", "bake-out/hpx/dem-d1")), tol: +opt("tol", 1),
	jobs: +opt("jobs", Math.max(1, os.availableParallelism() - 2)), check: +opt("check", 200), zeroNodata: process.argv.includes("--zero-nodata"),
	sea: opt("sea", null) && path.resolve(ROOT, opt("sea")), seaMax: +opt("sea-max", 5),
	skipFlat: process.argv.includes("--skip-flat"), skipMin: +opt("skip-min", 6), overviewMin: opt("overview-min", null) === null ? null : +opt("overview-min"), fineOrder: opt("fine-order", null) === null ? null : +opt("fine-order"), fineUnit: +opt("fine-unit", 0.25), fineTol: +opt("fine-tol", 0),
	seaMask: (opt("sea-mask", "") || "").split(";").filter(Boolean).map(b => b.split(",").map(Number)), seaMaskMax: +opt("sea-mask-max", 30),
	attribution: opt("attribution-file", null) ? fs.readFileSync(path.resolve(ROOT, opt("attribution-file")), "utf8").trim() : opt("attribution", null),
} : workerData.cfg;
const IDX = JSON.parse(fs.readFileSync(path.join(CFG.in, "index.json"), "utf8"));
{ const m = hpxLatMismatch(IDX.lat, IDX.ellipsoid); if (m) { console.error(`[hpxd] ${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }   // 束の緯度の版（geodetic／authalic）がこの台本の版と違えば止める
const W = IDX.width, MIN = IDX.minOrder, MAX = IDX.maxOrder;
if (IDX.format !== "webp" || IDX.encoding !== "mapbox") throw new Error(`${CFG.in}: 原版（format webp・encoding mapbox）ではない`);
/** 細かい刻み（版 2）で書く段の下限（null＝使わない）と、高さの単位 1/FINE_DIV m */
const FINE = CFG.fineOrder !== null, FINE_DIV = Math.round(1 / CFG.fineUnit);
const OV = CFG.overviewMin === null ? MIN : CFG.overviewMin;   // 目録の minOrder（見渡し用の段を含む）。MIN＝親との差の起点（rootOrder）
if (!(Number.isInteger(OV) && OV >= 0 && OV <= MIN)) throw new Error(`--overview-min は 0〜${MIN} の整数`);
if (FINE && !(Number.isInteger(CFG.fineOrder) && FINE_DIV >= 2 && FINE_DIV <= 255 && Math.abs(FINE_DIV * CFG.fineUnit - 1) < 1e-9 && Number.isInteger(CFG.fineTol) && CFG.fineTol >= 0 && CFG.fineTol <= 255))
	throw new Error("--fine-order は整数・--fine-unit は 1/整数 m（0.5・0.25・0.1 など）・--fine-tol は 0〜255 の整数");

if (!CFG.seaMask.every(b => b.length === 4 && b.every(Number.isFinite) && b[0] < b[2] && b[1] < b[3] && b[1] >= -90 && b[3] <= 90)) throw new Error("--sea-mask は 西,南,東,北（度）を ; で区切る");
const D2R = Math.PI / 180;
/** タイル (k, n) が海の箱に（margin 枚分の余白込みで）掛かり得るか。中心どうしの角距離で粗く見る（偽＝確かに掛からない） */
function nearMask(k, n, margin = 0) {
	if (!CFG.seaMask.length) return false;
	const c = nestToLonLat(k, n), s = Math.sqrt(4 * Math.PI / (12 * 4 ** k)) / D2R;   // タイルの一辺（度）
	return CFG.seaMask.some(([w, so, e, no]) => {
		const lon = (w + e) / 2, lat = (so + no) / 2, half = Math.hypot((e - w) / 2, (no - so) / 2);
		const cosd = Math.sin(lat * D2R) * Math.sin(c[1] * D2R) + Math.cos(lat * D2R) * Math.cos(c[1] * D2R) * Math.cos((c[0] - lon) * D2R);
		return Math.acos(Math.max(-1, Math.min(1, cosd))) / D2R <= half + s * (1.5 + margin);
	});
}
/** 箱の中の sea-mask-max m 以下の画素を無し（NaN）に。戻り＝消した画素の数 */
function applySeaMask(k, n, h) {
	if (!nearMask(k, n)) return 0;
	const cell = cellOf(k, n), ll = [0, 0]; let cut = 0;
	for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) {
		const i = r * W + x, v = h[i]; if (!(v <= CFG.seaMaskMax)) continue;
		hpxPixelLonLat(k, cell, W, x, r, ll);
		if (CFG.seaMask.some(([w, so, e, no]) => ll[0] >= w && ll[0] < e && ll[1] >= so && ll[1] < no)) { h[i] = NaN; cut++; }
	}
	return cut;
}
const src = (k, n) => path.join(CFG.in, hpxPath(k, n, "webp"));
async function readMaster(k, n) {
	const f = src(k, n); if (!fs.existsSync(f)) return null;
	const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	if (info.width !== W || info.height !== W) throw new Error(`${f} が ${info.width}x${info.height}`);
	const h = decodeMapboxRGBA(data);
	if (CFG.zeroNodata) for (let i = 0; i < h.length; i++) if (Math.abs(h[i]) < 0.05) h[i] = NaN;   // ちょうど 0 m（mapbox の 0.1 m 刻みで 0）。整数 m の原版では前と同じ
	applySeaMask(k, n, h);   // 全部が海になっても h のまま返す（全部 0 m のタイルと同じ扱い＝他のタイルの道筋を変えない）
	return h;
}
/** 海底込みの標高（altpbf・gzip で包まれていても読む）。無い＝null */
async function readSea(k, n) {
	if (!CFG.sea || k > CFG.seaMax) return null;
	const f = path.join(CFG.sea, hpxPath(k, n, "altpbf")); if (!fs.existsSync(f)) return null;
	let b = fs.readFileSync(f); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
	const t = await decodeAltpbf(new Blob([b]));
	if (t.width !== W || t.height !== W) throw new Error(`${f} が ${t.width}x${t.height}（${W} のはず）`);
	return t.data;
}
/** 1 枚の標高：原版（陸）＋粗い段なら無い画素を海底で埋める。両方無い＝null。div＝このタイルの高さの単位 1/div m（Norder fine-order 以上＝細かい刻み・他は 1） */
async function readTile(k, n) {
	const h = await readMaster(k, n), sea = await readSea(k, n), div = FINE && k >= CFG.fineOrder ? FINE_DIV : 1;
	if (!sea) return h && { h, div };
	const out = h ?? new Float32Array(W * W).fill(NaN);
	for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = sea[i];
	return { h: out, div };
}
const masterSize = (k, n) => { try { return fs.statSync(src(k, n)).size; } catch { return 0; } };
function writeOut(k, n, bytes) {
	const z = zlib.deflateRawSync(bytes, { level: 9 }), file = path.join(CFG.out, hpxPath(k, n, "hpxd")), tmp = `${file}.${process.pid}.${threadId}.tmp`;
	fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, z); fs.renameSync(tmp, file);
	return z.length;
}
/** 1 枚：原版を読み、親の復号値から予測して符号化する（書くのは呼び手）。戻り＝{ recon＝復号値（子の予測に使う）・bytes・flat＝親を引き伸ばすだけで誤差 tol 以内 }。原版が無い＝null */
async function encodeOne(k, n, parentRecon) {
	const t = await readTile(k, n); if (!t) return null;
	const { h, div } = t, pred = k === MIN ? null : hpxUpsampleQuadrant(parentRecon, n & 3, W, div);
	const e = encodeHpxDemDiff(h, pred, W, div === 1 ? CFG.tol : CFG.fineTol, div); if (!e) return null;
	let flat = !!pred && div === 1;   // 細かいタイルは省かない（読む側は無いタイルを整数 m で引き伸ばす）
	// 平ら＝復号値が予測と画素ごとに同じ（無効の並びも同じ）。こうしておけば、このタイルを省いても孫の予測（＝引き伸ばしを 2 回）が変わらない
	if (flat) for (let i = 0; i < h.length; i++) { const v = h[i], q = pred[i]; if (v === v ? !(q === q && e.recon[i] === q) : q === q) { flat = false; break; } }
	return { recon: e.recon, bytes: e.bytes, flat };
}
async function one(k, n, parentRecon, written) {
	const e = await encodeOne(k, n, parentRecon); if (!e) return null;
	written.push([k, n, writeOut(k, n, e.bytes), masterSize(k, n)]);
	return e.recon;
}
/** 深さ優先＝記憶は段の数×1 枚。--skip-flat：子を 1 枚も書かず、親を引き伸ばすだけで誤差 tol 以内に収まるタイルは書かない（読む側は無いタイルを親の引き伸ばしで見せる＝同じ値）。
 *  下から順に決まる＝平らな枝はまとめて消える（2026-12-01 南極の試し焼き：ドーム A の氷床は 1 枚の高低差 16 m＝細かい段を持つ意味がほぼ無い）。戻り＝書いたか */
async function branch(k, n, parentRecon, written) {
	const e = await encodeOne(k, n, parentRecon); if (!e) return false;
	let kids = false;
	if (k < MAX) for (let i = 0; i < 4; i++) kids = (await branch(k + 1, n * 4 + i, e.recon, written)) || kids;
	if (CFG.skipFlat && e.flat && !kids && k >= CFG.skipMin) { written.skipped = (written.skipped || 0) + 1; return false; }
	written.push([k, n, writeOut(k, n, e.bytes), masterSize(k, n)]);
	return true;
}
// 古い出力に残った「今回は省いたタイル」は消さない＝続きから・やり直しは --out を新しくする

if (!isMainThread) {
	parentPort.on("message", async ({ id, k, n, parent }) => {
		try { const written = []; await branch(k, n, parent, written); parentPort.postMessage({ id, written, skipped: written.skipped || 0 }); }
		catch (e) { parentPort.postMessage({ id, error: String(e?.stack ?? e) }); }
	});
	parentPort.postMessage({ ready: true });
} else {
	const t0 = Date.now(), L = Math.max(MIN, MAX - 3);   // 働き手へ渡す枝の段（1 本＝最も細かい段で 64 枚）
	fs.mkdirSync(CFG.out, { recursive: true });
	const DONE = path.join(CFG.out, "done.txt"), done = new Set(fs.existsSync(DONE) ? fs.readFileSync(DONE, "utf8").split("\n").filter(Boolean) : []);
	const doneFd = fs.openSync(DONE, "a");
	console.log(`[hpx-demdiff] ${path.relative(ROOT, CFG.in)}（Norder ${MIN}..${MAX}・${IDX.tiles.length} 枚）→ ${path.relative(ROOT, CFG.out)}・tol ${CFG.tol} m${FINE ? `・Norder ${CFG.fineOrder} 以上は ${CFG.fineUnit} m 刻み・tol ${CFG.fineTol}` : ""}${CFG.zeroNodata ? "・0 m は無し" : ""}${CFG.sea ? `・海は Norder ${CFG.seaMax} まで ${path.basename(CFG.sea)} で埋める` : ""}・働き手 ${CFG.jobs}・枝の段 ${L}${CFG.skipFlat ? `・平らなタイルは省く（Norder ${CFG.skipMin} から）` : ""}${done.size ? `・済んだ枝 ${done.size}` : ""}`);
	const idle = [], queue = [], waiting = new Map(); let seq = 0, nb = 0, skipped = 0;
	const pump = () => { while (idle.length && queue.length) idle.pop().postMessage(queue.shift()); };
	const workers = Array.from({ length: CFG.jobs }, () => {
		const w = new Worker(new URL(import.meta.url), { workerData: { cfg: CFG } });
		w.on("message", m => {
			if (m.ready) { idle.push(w); pump(); return; }
			const p = waiting.get(m.id); waiting.delete(m.id); idle.push(w); pump();
			skipped += m.skipped || 0;
			m.error ? p.ng(new Error(m.error)) : p.ok(m.written);
		});
		w.on("error", e => { console.error(e); process.exit(1); });
		return w;
	});
	const run = (k, n, parent) => new Promise((ok, ng) => { const id = ++seq; waiting.set(id, { ok, ng }); queue.push({ id, k, n, parent }); pump(); });
	// 枝の段より上は主が順に（枚数は少ない）。上の段は毎回作り直す（数百枚・済んだ枝の親の復号値が要る）
	const top = [], jobs = [], redone = [];
	async function walk(k, n, parentRecon) {
		if (k === L) {
			const key = `${k}/${n}`, redo = nearMask(k, n, 1);
			if (done.has(key) && !redo) return;
			if (redo) { let gone = 0; for (let j = k; j <= MAX; j++) for (let i = n * 4 ** (j - k); i < (n + 1) * 4 ** (j - k); i++) { const f = path.join(CFG.out, hpxPath(j, i, "hpxd")); if (fs.existsSync(f)) { fs.unlinkSync(f); gone++; } } redone.push([key, gone]); }
			jobs.push(run(k, n, parentRecon).then(w => { for (const r of w) top.push(r); fs.writeSync(doneFd, key + "\n"); if (++nb % 64 === 0) console.log(`  枝 ${nb} 本・${((Date.now() - t0) / 1000).toFixed(0)} 秒`); }));
			return;
		}
		const r = await one(k, n, parentRecon, top); if (!r) return;
		for (let i = 0; i < 4; i++) await walk(k + 1, n * 4 + i, r);
	}
	const faces = 12 * 4 ** MIN;
	for (let n = 0; n < faces; n++) await walk(MIN, n, null);
	// 見渡し用の段（OV..MIN−1）：起点の段の高さ（陸＋海）を 2×2 平均で上げ、予測なしで書く
	let ov = 0;
	if (OV < MIN) {
		const up = async (k, n) => {   // 段 k・npix n の高さ（Float32・NaN＝無効）。k＝MIN は原版、それより粗い段は子 4 枚の平均
			if (k === MIN) return (await readTile(k, n))?.h ?? null;
			const ch = []; for (let i = 0; i < 4; i++) ch.push(await up(k + 1, n * 4 + i));
			const h = hpxParentDem(ch, W);
			if (h && k >= OV) { const e = encodeHpxDemDiff(h, null, W, CFG.tol); if (e) { top.push([k, n, writeOut(k, n, e.bytes), 0]); ov++; } }
			return h;
		};
		for (let n = 0; n < 12 * 4 ** OV; n++) await up(OV, n);
		console.log(`  見渡し用の段 Norder ${OV}..${MIN - 1}：${ov} 枚（高さそのもの・誤差 ±${CFG.tol} m）`);
	}
	await Promise.all(jobs);
	if (CFG.seaMask.length) console.log(`  海の箱 ${CFG.seaMask.map(b => b.join(",")).join(" ; ")}（${CFG.seaMaskMax} m 以下）：作り直した枝 ${redone.length} 本・先に消した古いタイル ${redone.reduce((a, r) => a + r[1], 0)} 枚`);
	await Promise.all(workers.map(w => w.terminate()));
	fs.closeSync(doneFd);

	// 目録：出力のファイルを数え直す（続きからの時も、済んだ枝の分を含めて正しく）
	const orders = {}; let bytes = 0, master = 0; const tiles = [];
	const cand = IDX.tiles.map(rel => rel.match(/^Norder(\d+)\/Dir\d+\/Npix(\d+)\.webp$/)).filter(Boolean).map(m => [+m[1], +m[2]]);
	if (CFG.sea) { const seen = new Set(cand.map(([k, n]) => k + "/" + n)); for (let k = MIN; k <= Math.min(CFG.seaMax, MAX); k++) for (let n = 0; n < 12 * 4 ** k; n++) if (!seen.has(k + "/" + n)) cand.push([k, n]); }
	for (let k = OV; k < MIN; k++) for (let n = 0; n < 12 * 4 ** k; n++) cand.push([k, n]);   // 見渡し用の段（原版には無い＝原版の大きさ 0）
	cand.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	for (const [k, n] of cand) {
		const f = path.join(CFG.out, hpxPath(k, n, "hpxd")), mb = masterSize(k, n), o = (orders[k] ??= { tiles: 0, bytes: 0, master: 0 });
		o.master += mb; master += mb;   // 原版の大きさは省いたタイルの分も数える＝比は「原版全体に対して」
		if (!fs.existsSync(f)) continue;
		const b = fs.statSync(f).size;
		o.tiles++; o.bytes += b; bytes += b; tiles.push(hpxPath(k, n, "hpxd"));
	}
	fs.writeFileSync(path.join(CFG.out, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: `${IDX.source}（親との差・誤差 ±${CFG.tol} m${CFG.zeroNodata ? "・0 m は無し" : ""}${CFG.seaMask.length ? "・外洋の雑音の升目は海" : ""}）`, zeroNodata: CFG.zeroNodata, seaMask: CFG.seaMask.length ? { boxes: CFG.seaMask, max: CFG.seaMaskMax } : undefined, skipFlat: CFG.skipFlat ? { minOrder: CFG.skipMin } : null, sea: CFG.sea ? { from: path.basename(CFG.sea), maxOrder: CFG.seaMax } : null, attribution: CFG.attribution ?? IDX.attribution ?? undefined, kind: "raster-dem", format: "hpxd", encoding: FINE ? "hpxd-v2" : "hpxd-v1", width: W, tol: CFG.tol, fine: FINE ? { minOrder: CFG.fineOrder, unit: CFG.fineUnit, div: FINE_DIV, tol: CFG.fineTol } : undefined, minOrder: OV, rootOrder: MIN, maxOrder: MAX, box: IDX.box, from: IDX.from, master: { bytes: master }, orders, bytes, tiles }) + "\n");
	if (CFG.skipFlat) console.log(`  平らで省いたタイル：${skipped} 枚（今回走った枝の分）`);
	console.log(`[hpx-demdiff] ${tiles.length} 枚・${(bytes / 1e9).toFixed(2)} GB（原版 ${(master / 1e9).toFixed(2)} GB の ${(bytes / master).toFixed(3)} 倍）・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
	for (const k of Object.keys(orders).sort((a, b) => a - b)) console.log(`  Norder ${k}：${orders[k].tiles} 枚・${(orders[k].bytes / 1e6).toFixed(1)} MB${orders[k].master ? `（原版の ${(orders[k].bytes / orders[k].master).toFixed(3)} 倍）` : "（見渡し用）"}`);

	// 読み戻し：無作為に選んだタイルを、親から順に復号して原版と比べる
	if (CFG.check > 0 && tiles.length) {
		let worst = 0, over = -Infinity, n = 0, nFine = 0, missing = 0, last = null;   // over＝誤差 − そのタイルの限り（≤ 0 なら OK）
		const read = (k, i) => { const f = path.join(CFG.out, hpxPath(k, i, "hpxd")); return fs.existsSync(f) ? zlib.inflateRawSync(fs.readFileSync(f)) : null; };
		for (let c = 0; c < CFG.check; c++) {
			const rel = tiles[Math.floor(Math.random() * tiles.length)], m = rel.match(/^Norder(\d+)\/Dir\d+\/Npix(\d+)\.hpxd$/), k = +m[1], i = +m[2];
			let recon = null;
			for (let j = MIN; j <= k; j++) {
				const ij = Math.floor(i / 4 ** (k - j)), b = read(j, ij);
				if (!b) { missing++; recon = null; break; }
				recon = decodeHpxDemDiff(b, j === MIN ? null : hpxUpsampleQuadrant(recon, ij & 3, W, hpxDemDiffDiv(b)));
				if (j === k) last = b;
			}
			if (!recon) continue;
			const { h } = await readTile(k, i), div = hpxDemDiffDiv(last), lim = last[4] / div;   // 誤差の限り（m）＝tol 単位 ÷ div
			if (div !== 1) nFine++;
			for (let p = 0; p < h.length; p++) {
				const a = h[p], b = recon[p]; if ((a === a) !== (b === b)) { worst = over = Infinity; break; }
				if (a === a) { const d = Math.abs(Math.round(a * div) / div - b); worst = Math.max(worst, d); over = Math.max(over, d - lim); }
			}
			n++;
		}
		// 省いたタイル：いちばん近い祖先を復号して引き伸ばした値が、原版と tol 以内か
		let ns = 0;
		if (CFG.skipFlat) {
			const gone = cand.filter(([k, i]) => k >= CFG.skipMin && !fs.existsSync(path.join(CFG.out, hpxPath(k, i, "hpxd"))));
			for (let c = 0; c < Math.min(CFG.check, gone.length); c++) {
				const [k, i] = gone[Math.floor(Math.random() * gone.length)];
				const t = await readTile(k, i); if (!t) continue; const { h } = t;
				let recon = null, j = MIN;
				for (; j <= k; j++) { const ij = Math.floor(i / 4 ** (k - j)), b = read(j, ij); if (!b) break; recon = decodeHpxDemDiff(b, j === MIN ? null : hpxUpsampleQuadrant(recon, ij & 3, W, hpxDemDiffDiv(b))); }
				if (!recon) continue;
				for (; j <= k; j++) recon = hpxUpsampleQuadrant(recon, Math.floor(i / 4 ** (k - j)) & 3, W);   // 無い段は整数 m で引き伸ばす（読む側と同じ）
				for (let p = 0; p < h.length; p++) { const a = h[p], b = recon[p]; if (a === a) { const d = b === b ? Math.abs(Math.round(a) - b) : Infinity; worst = Math.max(worst, d); over = Math.max(over, d - CFG.tol); } }
				ns++;
			}
		}
		const good = over <= 1e-4;
		console.log(`  読み戻し：${n} 枚${nFine ? `（細かい刻み ${nFine} 枚）` : ""}${CFG.skipFlat ? `＋省いたタイル ${ns} 枚（祖先の引き伸ばし）` : ""}・原版との差の最大 ${+worst.toFixed(3)} m（tol ${CFG.tol}${FINE ? `・Norder ${CFG.fineOrder} 以上は ${CFG.fineUnit} m 刻み・tol ${CFG.fineTol}` : ""}）${missing ? `・親が無くて読めない ${missing} 枚` : ""} ${good ? "OK" : "✗"}`);
		if (!good) process.exit(1);
	}
}
