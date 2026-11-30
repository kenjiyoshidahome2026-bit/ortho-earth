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
//   --check=N：書いた後、無作為に N 枚を読み戻して、原版との差が tol 以内かを確かめる（既定 200）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData, threadId } from "node:worker_threads";
import sharp from "sharp";
import { decode as decodeAltpbf } from "altpbf";
import { hpxPath } from "../src/healpix.ts";
import { decodeMapboxRGBA } from "../src/elevation/healpixdem.ts";
import { hpxUpsampleQuadrant, encodeHpxDemDiff, decodeHpxDemDiff } from "../src/elevation/healpixdemdiff.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const CFG = isMainThread ? {
	in: path.resolve(ROOT, opt("in", "bake-out/hpx/dem")), out: path.resolve(ROOT, opt("out", "bake-out/hpx/dem-d1")), tol: +opt("tol", 1),
	jobs: +opt("jobs", Math.max(1, os.availableParallelism() - 2)), check: +opt("check", 200), zeroNodata: process.argv.includes("--zero-nodata"),
	sea: opt("sea", null) && path.resolve(ROOT, opt("sea")), seaMax: +opt("sea-max", 5),
} : workerData.cfg;
const IDX = JSON.parse(fs.readFileSync(path.join(CFG.in, "index.json"), "utf8"));
const W = IDX.width, MIN = IDX.minOrder, MAX = IDX.maxOrder;
if (IDX.format !== "webp" || IDX.encoding !== "mapbox") throw new Error(`${CFG.in}: 原版（format webp・encoding mapbox）ではない`);

const src = (k, n) => path.join(CFG.in, hpxPath(k, n, "webp"));
async function readMaster(k, n) {
	const f = src(k, n); if (!fs.existsSync(f)) return null;
	const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	if (info.width !== W || info.height !== W) throw new Error(`${f} が ${info.width}x${info.height}`);
	const h = decodeMapboxRGBA(data);
	if (CFG.zeroNodata) for (let i = 0; i < h.length; i++) if (Math.round(h[i]) === 0) h[i] = NaN;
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
/** 1 枚の標高：原版（陸）＋粗い段なら無い画素を海底で埋める。両方無い＝null */
async function readTile(k, n) {
	const h = await readMaster(k, n), sea = await readSea(k, n);
	if (!sea) return h;
	const out = h ?? new Float32Array(W * W).fill(NaN);
	for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = sea[i];
	return out;
}
const masterSize = (k, n) => { try { return fs.statSync(src(k, n)).size; } catch { return 0; } };
function writeOut(k, n, bytes) {
	const z = zlib.deflateRawSync(bytes, { level: 9 }), file = path.join(CFG.out, hpxPath(k, n, "hpxd")), tmp = `${file}.${process.pid}.${threadId}.tmp`;
	fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, z); fs.renameSync(tmp, file);
	return z.length;
}
/** 1 枚：原版を読み、親の復号値から予測して符号化・書く。戻り＝復号値（子の予測に使う）。原版が無い＝null */
async function one(k, n, parentRecon, written) {
	const h = await readTile(k, n); if (!h) return null;
	const pred = k === MIN ? null : hpxUpsampleQuadrant(parentRecon, n & 3, W);
	const e = encodeHpxDemDiff(h, pred, W, CFG.tol); if (!e) return null;
	written.push([k, n, writeOut(k, n, e.bytes), masterSize(k, n)]);
	return e.recon;
}
async function branch(k, n, parentRecon, written) {   // 深さ優先＝記憶は段の数×1 枚
	const r = await one(k, n, parentRecon, written); if (!r || k === MAX) return;
	for (let i = 0; i < 4; i++) await branch(k + 1, n * 4 + i, r, written);
}

if (!isMainThread) {
	parentPort.on("message", async ({ id, k, n, parent }) => {
		try { const written = []; await branch(k, n, parent, written); parentPort.postMessage({ id, written }); }
		catch (e) { parentPort.postMessage({ id, error: String(e?.stack ?? e) }); }
	});
	parentPort.postMessage({ ready: true });
} else {
	const t0 = Date.now(), L = Math.max(MIN, MAX - 3);   // 働き手へ渡す枝の段（1 本＝最も細かい段で 64 枚）
	fs.mkdirSync(CFG.out, { recursive: true });
	const DONE = path.join(CFG.out, "done.txt"), done = new Set(fs.existsSync(DONE) ? fs.readFileSync(DONE, "utf8").split("\n").filter(Boolean) : []);
	const doneFd = fs.openSync(DONE, "a");
	console.log(`[hpx-demdiff] ${path.relative(ROOT, CFG.in)}（Norder ${MIN}..${MAX}・${IDX.tiles.length} 枚）→ ${path.relative(ROOT, CFG.out)}・tol ${CFG.tol} m${CFG.zeroNodata ? "・0 m は無し" : ""}${CFG.sea ? `・海は Norder ${CFG.seaMax} まで ${path.basename(CFG.sea)} で埋める` : ""}・働き手 ${CFG.jobs}・枝の段 ${L}${done.size ? `・済んだ枝 ${done.size}` : ""}`);
	const idle = [], queue = [], waiting = new Map(); let seq = 0, nb = 0;
	const pump = () => { while (idle.length && queue.length) idle.pop().postMessage(queue.shift()); };
	const workers = Array.from({ length: CFG.jobs }, () => {
		const w = new Worker(new URL(import.meta.url), { workerData: { cfg: CFG } });
		w.on("message", m => {
			if (m.ready) { idle.push(w); pump(); return; }
			const p = waiting.get(m.id); waiting.delete(m.id); idle.push(w); pump();
			m.error ? p.ng(new Error(m.error)) : p.ok(m.written);
		});
		w.on("error", e => { console.error(e); process.exit(1); });
		return w;
	});
	const run = (k, n, parent) => new Promise((ok, ng) => { const id = ++seq; waiting.set(id, { ok, ng }); queue.push({ id, k, n, parent }); pump(); });
	// 枝の段より上は主が順に（枚数は少ない）。上の段は毎回作り直す（数百枚・済んだ枝の親の復号値が要る）
	const top = [], jobs = [];
	async function walk(k, n, parentRecon) {
		if (k === L) {
			const key = `${k}/${n}`; if (done.has(key)) return;
			jobs.push(run(k, n, parentRecon).then(w => { for (const r of w) top.push(r); fs.writeSync(doneFd, key + "\n"); if (++nb % 64 === 0) console.log(`  枝 ${nb} 本・${((Date.now() - t0) / 1000).toFixed(0)} 秒`); }));
			return;
		}
		const r = await one(k, n, parentRecon, top); if (!r) return;
		for (let i = 0; i < 4; i++) await walk(k + 1, n * 4 + i, r);
	}
	const faces = 12 * 4 ** MIN;
	for (let n = 0; n < faces; n++) await walk(MIN, n, null);
	await Promise.all(jobs);
	await Promise.all(workers.map(w => w.terminate()));
	fs.closeSync(doneFd);

	// 目録：出力のファイルを数え直す（続きからの時も、済んだ枝の分を含めて正しく）
	const orders = {}; let bytes = 0, master = 0; const tiles = [];
	const cand = IDX.tiles.map(rel => rel.match(/^Norder(\d+)\/Dir\d+\/Npix(\d+)\.webp$/)).filter(Boolean).map(m => [+m[1], +m[2]]);
	if (CFG.sea) { const seen = new Set(cand.map(([k, n]) => k + "/" + n)); for (let k = MIN; k <= Math.min(CFG.seaMax, MAX); k++) for (let n = 0; n < 12 * 4 ** k; n++) if (!seen.has(k + "/" + n)) cand.push([k, n]); }
	cand.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	for (const [k, n] of cand) {
		const f = path.join(CFG.out, hpxPath(k, n, "hpxd")); if (!fs.existsSync(f)) continue;
		const b = fs.statSync(f).size, mb = masterSize(k, n);
		const o = (orders[k] ??= { tiles: 0, bytes: 0, master: 0 }); o.tiles++; o.bytes += b; o.master += mb; bytes += b; master += mb; tiles.push(hpxPath(k, n, "hpxd"));
	}
	fs.writeFileSync(path.join(CFG.out, "index.json"), JSON.stringify({ made: new Date().toISOString(), source: `${IDX.source}（親との差・誤差 ±${CFG.tol} m${CFG.zeroNodata ? "・0 m は無し" : ""}）`, zeroNodata: CFG.zeroNodata, sea: CFG.sea ? { from: path.basename(CFG.sea), maxOrder: CFG.seaMax } : null, kind: "raster-dem", format: "hpxd", encoding: "hpxd-v1", width: W, tol: CFG.tol, minOrder: MIN, maxOrder: MAX, box: IDX.box, from: IDX.from, master: { bytes: master }, orders, bytes, tiles }) + "\n");
	console.log(`[hpx-demdiff] ${tiles.length} 枚・${(bytes / 1e9).toFixed(2)} GB（原版 ${(master / 1e9).toFixed(2)} GB の ${(bytes / master).toFixed(3)} 倍）・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
	for (const k of Object.keys(orders).sort((a, b) => a - b)) console.log(`  Norder ${k}：${orders[k].tiles} 枚・${(orders[k].bytes / 1e6).toFixed(1)} MB（原版の ${(orders[k].bytes / orders[k].master).toFixed(3)} 倍）`);

	// 読み戻し：無作為に選んだタイルを、親から順に復号して原版と比べる
	if (CFG.check > 0 && tiles.length) {
		let worst = 0, n = 0, missing = 0;
		const read = (k, i) => { const f = path.join(CFG.out, hpxPath(k, i, "hpxd")); return fs.existsSync(f) ? zlib.inflateRawSync(fs.readFileSync(f)) : null; };
		for (let c = 0; c < CFG.check; c++) {
			const rel = tiles[Math.floor(Math.random() * tiles.length)], m = rel.match(/^Norder(\d+)\/Dir\d+\/Npix(\d+)\.hpxd$/), k = +m[1], i = +m[2];
			let recon = null;
			for (let j = MIN; j <= k; j++) {
				const ij = Math.floor(i / 4 ** (k - j)), b = read(j, ij);
				if (!b) { missing++; recon = null; break; }
				recon = decodeHpxDemDiff(b, j === MIN ? null : hpxUpsampleQuadrant(recon, ij & 3, W));
			}
			if (!recon) continue;
			const h = await readTile(k, i);
			for (let p = 0; p < h.length; p++) { const a = h[p], b = recon[p]; if ((a === a) !== (b === b)) { worst = Infinity; break; } if (a === a) worst = Math.max(worst, Math.abs(Math.round(a) - b)); }
			n++;
		}
		console.log(`  読み戻し：${n} 枚・原版との差の最大 ${worst} m（tol ${CFG.tol}）${missing ? `・親が無くて読めない ${missing} 枚` : ""} ${worst <= CFG.tol ? "OK" : "✗"}`);
		if (!(worst <= CFG.tol)) process.exit(1);
	}
}
