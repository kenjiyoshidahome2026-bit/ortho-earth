#!/usr/bin/env node
// 標高の EqualTiles を、メルカトルの標高タイルの PMTiles（raster-dem・mapbox の符号化）から焼く（2026-11-30・docs/design/healpix.md §7）。
// 本人（2026-11-30）「ハイプソの部分も equalTile の方式に」→ 地形と陰影の元（GEL＝Smart Maps Global Elevation Tiles・メルカトル z2〜12・512 px の WebP・196 GB）を
// 同じ地上解像度の等面積タイルへ焼き直す。最も細かい段を元からバイリニアで標本化し、粗い段は子 4 枚の 2×2 平均（src/elevation/healpixdem.ts）。
//
// 使い方（repo の根から）:
//   node packages/ortho-core/scripts/bake-healpix-dem.mjs --src=https://data.source.coop/smartmaps/gel/gel.pmtiles --box=128,30,146,46      # 日本域の試し焼き（Range で要る分だけ読む）
//   node packages/ortho-core/scripts/bake-healpix-dem.mjs --src=/path/to/gel.pmtiles                                                        # 全球（手元に落としたファイルから）
//   … --order=9 --min-order=2 --zoom=12 --tile=512 --jobs=12 --spread=12 --out=bake-out/hpx/dem --step=1 --effort=4
// 目安（タイル幅 512）：1 画素＝58.6°/(512·2^order)。order 9＝0.000224°（赤道で約 25 m＝NASADEM の 30 m 相当）。メルカトル z12・512 px は赤道で 19 m・緯度 60° で 9.6 m。
// 出力：<out>/Norder{k}/Dir{d}/Npix{n}.webp（可逆の WebP・RGB＝mapbox の符号化・無い所は透明・列＝面の ix・行＝面の iy）＋ index.json（段ごとの枚数と大きさ・読んだ元のタイルの枚数と大きさ）。
//   元に 1 枚も当たらないタイル（海・元の範囲の外）は書かない。束ねるのは pack-healpix-pmtiles.mjs（--in=<out>）。
// 途中で止まっても続きから（全球＝数時間）：済んだ枝を <out>/branches.jsonl に 1 行ずつ足す。同じ --out で走らせ直すと、済んだ枝は焼かずに
//   枝の頭を WebP から読んで親へ渡す（枝の頭は止めなくても 1 m に丸めた値を親へ渡す＝走らせ直しても結果は同じ）。設定が違う日誌は拒む（--fresh で捨てて最初から）。
//   タイルは一時名に書いてから名前を替える＝書きかけのファイルは残らない。枝が落ちたら 3 回まで焼き直し、それでもだめなら止まる（日誌は残る）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData, threadId } from "node:worker_threads";
import sharp from "sharp";   // 画像の読み書き（WebP）。repo の node_modules に在る物（apps/gishub-jp の依存）を借りる＝焼き手だけが使う
import { hpxCount, hpxPath, hpxBoundary, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
import { hpxTilePoints } from "../src/elevation/healpixbake.ts";
import { mercTilesForPoints, sampleMercTiles, hpxParentDem, encodeMapboxRGBA, decodeMapboxRGBA, ringTouchesBox, mercPx, mercPy, MERC_MAX_LAT } from "../src/elevation/healpixdem.ts";
import { openPMTiles } from "./lib/pm-read.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const CFG = isMainThread ? {
	src: opt("src", ""), zoom: opt("zoom", null), max: +opt("order", 9), min: +opt("min-order", 2), W: +opt("tile", 512), T: +opt("src-tile", 512),
	box: opt("box", null)?.split(",").map(Number) ?? null, out: path.resolve(ROOT, opt("out", "bake-out/hpx/dem")), step: +opt("step", 1), effort: +opt("effort", 4),
	jobs: +opt("jobs", Math.max(1, os.availableParallelism() - 2)), branch: opt("branch", null),
} : workerData.cfg;
const { W, T } = CFG;

// ── 元のタイルが在るか（索引だけ）で枝を飛ばす：タイルの縁を含むメルカトルの窓に、1 枚も無ければその下は空 ──
// 元は「細かい段ほど陸だけ」（GEL＝z5 までは全球・z6 から陸）＝見る段は 6 以上・焼く段より 3 つ細かい所（タイル 1 枚に 2〜3 枚四方）。それより粗い枝（k＜3）は飛ばさない
async function touchesSource(pm, k, n, zoom) {
	const ring = hpxBoundary(k, n, 4);
	if (CFG.box && !ringTouchesBox(ring, CFG.box)) return false;
	const zc = Math.min(zoom, k + 3);
	if (zc < 6) return true;
	let w = 999, e = -999, s = 99, nn = -99;
	for (const [lon, lat] of ring) { if (lon < w) w = lon; if (lon > e) e = lon; if (lat < s) s = lat; if (lat > nn) nn = lat; }
	if (e - w > 180) return true;   // 180° 線・極をまたぐ＝窓にできない＝飛ばさない
	const size = 2 ** zc, cl = v => Math.max(0, Math.min(size - 1, v));
	const x0 = cl(Math.floor((mercPx(w, zc, 1) + 0.5))), x1 = cl(Math.floor((mercPx(e, zc, 1) + 0.5)));
	const y0 = cl(Math.floor(mercPy(Math.min(MERC_MAX_LAT, nn), zc, 1) + 0.5)), y1 = cl(Math.floor(mercPy(Math.max(-MERC_MAX_LAT, s), zc, 1) + 0.5));
	if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return true;
	for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (await pm.has(zc, x, y)) return true;
	return false;
}
async function writeTile(k, n, h) {   // h＝Float32（NaN＝無効）→ WebP。戻り＝バイト数（全部無効＝0＝書かない）
	const rgba = encodeMapboxRGBA(h, CFG.step); if (!rgba) return 0;
	const buf = await sharp(Buffer.from(rgba.buffer), { raw: { width: W, height: W, channels: 4 } }).webp({ lossless: true, effort: CFG.effort }).toBuffer();
	const file = path.join(CFG.out, hpxPath(k, n, "webp")), tmp = `${file}.${process.pid}.${threadId}.tmp`;
	fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, buf); fs.renameSync(tmp, file);
	return buf.length;
}
/** 標高を書いた時と同じ刻みに丸める（枝の頭＝親へ渡す値を、走らせ直しで WebP から読んだ値と揃える） */
const roundStep = h => { for (let i = 0; i < h.length; i++) { const v = h[i]; if (v === v) h[i] = Math.round(v / CFG.step) * CFG.step; } return h; };

if (!isMainThread) {
	// ── 働き手：枝 1 本（order＝branch の 1 枚の下）を深さ優先で焼き、枝の頭のタイルを返す ──
	const pm = await openPMTiles(CFG.src), zoom = workerData.zoom;
	const cache = new Map(), KEEP = 192, used = new Map();   // 復号した元のタイル（"x,y" → Float32｜null）・読んだ元のタイル（"x,y" → 長さ。同じ中身の海のタイルも 1 枚ずつ数える＝焼いた側と同じ数え方）
	async function loadSrc(key) {
		if (cache.has(key)) { const t = cache.get(key); cache.delete(key); cache.set(key, t); return t; }
		const [x, y] = key.split(",").map(Number), rec = await pm.get(zoom, x, y);
		let t = null;
		if (rec) {
			const { data, info } = await sharp(rec.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
			if (info.width !== T || info.height !== T) throw new Error(`元のタイル ${zoom}/${x}/${y} が ${info.width}x${info.height}（--src-tile=${T} のはず）`);
			t = decodeMapboxRGBA(data); used.set(key, rec.length);
		}
		cache.set(key, t);
		return t;
	}
	async function bake(k, n, written) {
		if (!(await touchesSource(pm, k, n, zoom))) return null;
		let h;
		if (k === CFG.max) {
			const pts = hpxTilePoints(k, n, W), keys = mercTilesForPoints(pts, zoom, T);
			const got = await Promise.all([...keys].map(loadSrc));
			if (!got.some(Boolean)) return null;
			for (const key of cache.keys()) { if (cache.size <= KEEP) break; if (!keys.has(key)) cache.delete(key); }
			h = sampleMercTiles(pts, (x, y) => cache.get(x + "," + y), zoom, T);
		} else {
			const ch = []; for (let i = 0; i < 4; i++) ch.push(await bake(k + 1, n * 4 + i, written));
			h = hpxParentDem(ch, W);
			if (!h) return null;
		}
		if (k >= CFG.min) { const bytes = await writeTile(k, n, h); if (!bytes) return null; written.push([k, n, bytes]); }
		else if (!h.some(v => v === v)) return null;
		return h;
	}
	parentPort.on("message", async ({ id, k, n }) => {
		try {
			used.clear();
			const written = [], h = await bake(k, n, written), top = h && written.some(r => r[0] === k && r[1] === n) ? roundStep(h) : null, src = [...used]; used.clear();
			parentPort.postMessage({ id, top, written, src, net: pm.stats() }, top ? [top.buffer] : []);
		} catch (e) { parentPort.postMessage({ id, error: String(e?.stack ?? e) }); }
	});
	parentPort.postMessage({ ready: true });
} else {
	if (!CFG.src) { console.error("--src=<メルカトルの標高の PMTiles（ファイルか https の URL）> が要る"); process.exit(1); }
	if (!(CFG.min >= 0 && CFG.max >= CFG.min && W >= 2 && (W & (W - 1)) === 0)) { console.error("--order ≥ --min-order ≥ 0・--tile は 2 の冪"); process.exit(1); }
	if (CFG.box && !(CFG.box.length === 4 && CFG.box.every(Number.isFinite) && CFG.box[0] < CFG.box[2] && CFG.box[1] < CFG.box[3])) { console.error("--box=西,南,東,北"); process.exit(1); }
	const pm = await openPMTiles(CFG.src), zoom = CFG.zoom === null ? pm.header.maxZoom : +CFG.zoom, t0 = Date.now();
	const B = Math.max(CFG.min, Math.min(CFG.max, CFG.branch === null ? CFG.max - 3 : +CFG.branch));   // 働き手へ渡す枝の段（1 本＝最も細かい段で 64 枚）
	fs.mkdirSync(CFG.out, { recursive: true });
	console.log(`[hpx-dem] ${CFG.src}（z${pm.header.minZoom}〜${pm.header.maxZoom}・${pm.header.addressed} 枚）の z${zoom} → Norder ${CFG.min}..${CFG.max}・タイル ${W}px・働き手 ${CFG.jobs}・枝の段 ${B}${CFG.box ? `・箱 ${CFG.box.join(",")}` : ""} → ${path.relative(ROOT, CFG.out)}`);

	// 日誌（済んだ枝）：1 行目＝設定・2 行目から枝ごと {n, top, w:[[k,n,bytes]…], s:[["x,y",長さ]…]}。最後の行が書きかけなら捨てる
	const JOURNAL = path.join(CFG.out, "branches.jsonl"), conf = { src: CFG.src, zoom, max: CFG.max, min: CFG.min, W, T, box: CFG.box, step: CFG.step, B };
	const doneBranch = new Map();   // n → { top, w, s }
	const srcUsed = new Map(), written = [];
	if (process.argv.includes("--fresh") && fs.existsSync(JOURNAL)) fs.rmSync(JOURNAL);
	if (fs.existsSync(JOURNAL)) {
		const lines = fs.readFileSync(JOURNAL, "utf8").split("\n").filter(Boolean);
		const head = JSON.parse(lines[0] ?? "null");
		if (JSON.stringify(head) !== JSON.stringify(conf)) { console.error(`[hpx-dem] ${JOURNAL} の設定が今と違う（${lines[0]}）。最初から焼くなら --fresh`); process.exit(1); }
		for (const line of lines.slice(1)) { let r; try { r = JSON.parse(line); } catch { continue; } doneBranch.set(r.n, r); }
		for (const r of doneBranch.values()) { for (const w of r.w) written.push(w); for (const [key, l] of r.s) srcUsed.set(key, l); }
		console.log(`[hpx-dem] 続きから：済んだ枝 ${doneBranch.size} 本・${written.length} 枚`);
	} else fs.writeFileSync(JOURNAL, JSON.stringify(conf) + "\n");
	const journal = fs.openSync(JOURNAL, "a");
	async function readHead(n) {   // 済んだ枝の頭（WebP）→ 標高。無い＝焼き直す
		const file = path.join(CFG.out, hpxPath(B, n, "webp"));
		if (!fs.existsSync(file)) return undefined;
		const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
		if (info.width !== W || info.height !== W) return undefined;
		return decodeMapboxRGBA(data);
	}

	// 働き手の輪
	const idle = [], queue = [], waiting = new Map(); let seq = 0, done = 0, net = { fetched: 0, requests: 0 };
	const pump = () => { while (idle.length && queue.length) { const w = idle.pop(), job = queue.shift(); w.postMessage(job); } };
	const workers = Array.from({ length: CFG.jobs }, () => {
		const w = new Worker(new URL(import.meta.url), { workerData: { cfg: CFG, zoom } }); let last = { fetched: 0, requests: 0 };
		w.on("message", m => {
			if (m.ready) { idle.push(w); pump(); return; }
			const p = waiting.get(m.id); waiting.delete(m.id);
			net.fetched += m.net?.fetched - last.fetched || 0; net.requests += m.net?.requests - last.requests || 0; if (m.net) last = m.net;
			idle.push(w); pump();
			if (m.error) { p.ng(new Error(m.error)); return; }
			for (const [o, l] of m.src) srcUsed.set(o, l);
			for (const r of m.written) written.push(r);
			fs.writeSync(journal, JSON.stringify({ n: p.n, top: m.top ? 1 : 0, w: m.written, s: m.src }) + "\n");
			if (++done % 64 === 0) {
				const sec = (Date.now() - t0) / 1000, gb = written.reduce((s, r) => s + r[2], 0) / 1e9;
				console.log(`  枝 ${done} 本（済み ${doneBranch.size}）・${written.length} 枚・${gb.toFixed(2)} GB・${sec.toFixed(0)} 秒・Range ${(net.fetched / 1e9).toFixed(2)} GB・${new Date().toISOString()}`);
			}
			p.ok(m.top);
		});
		w.on("error", e => { console.error(e); process.exit(1); });
		return w;
	});
	const runOnce = (k, n) => new Promise((ok, ng) => { const id = ++seq; waiting.set(id, { ok, ng, n }); queue.push({ id, k, n }); pump(); });
	async function runBranch(k, n) {
		const r = doneBranch.get(n);
		if (r) { if (!r.top) return null; const h = await readHead(n); if (h) return h; console.log(`  枝 ${k}/${n} の頭が無い＝焼き直す`); }
		for (let i = 1; ; i++) {
			try { return await runOnce(k, n); } catch (e) {
				if (i >= 3) { console.error(`[hpx-dem] 枝 ${k}/${n} が 3 回落ちた。同じ --out で走らせ直すと続きから：\n${e.message}`); process.exit(1); }
				console.log(`  枝 ${k}/${n} が落ちた（${i} 回目）＝焼き直す：${e.message.split("\n")[0]}`);
			}
		}
	}

	async function bake(k, n) {
		if (!(await touchesSource(pm, k, n, zoom))) return null;
		if (k === B) return runBranch(k, n);
		const ch = await Promise.all([0, 1, 2, 3].map(i => bake(k + 1, n * 4 + i)));
		const h = hpxParentDem(ch, W);
		if (!h) return null;
		if (k >= CFG.min) { const bytes = await writeTile(k, n, h); if (!bytes) return null; written.push([k, n, bytes]); }
		return h;
	}
	// 頭の段のタイルを --spread 枚ずつ同時に（1 枚ずつだと、その下の枝が終わり際に細って働き手が手待ちになる＝2026-12-01 の全球で 14→28 本にしても速くならなかった。
	// 全部を同時に開くと枝の頭のタイル（1 枚 W²·4 バイト）を抱えすぎる。既定＝働き手の数）
	const top = Math.min(CFG.min, B), spread = Math.max(1, +opt("spread", CFG.jobs));
	{ let next = 0; const N = hpxCount(top); await Promise.all(Array.from({ length: Math.min(spread, N) }, async () => { while (next < N) await bake(top, next++); })); }
	await Promise.all(workers.map(w => w.terminate()));
	fs.closeSync(journal);

	// 目録
	const orders = {}; let bytes = 0;
	for (const [k, , b] of written) { (orders[k] ??= { tiles: 0, bytes: 0 }).tiles++; orders[k].bytes += b; bytes += b; }
	const from = { zoom, tileSize: T, tiles: srcUsed.size, bytes: [...srcUsed.values()].reduce((s, v) => s + v, 0) };
	const tiles = written.map(([k, n]) => hpxPath(k, n, "webp")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
	fs.writeFileSync(path.join(CFG.out, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: opt("name", `EqualTiles DEM from ${path.basename(CFG.src)}`), kind: "raster-dem", format: "webp", encoding: "mapbox", width: W, step: CFG.step, minOrder: CFG.min, maxOrder: CFG.max, box: CFG.box, orders, from, bytes, tiles }) + "\n");
	console.log(`\r[hpx-dem] ${written.length} 枚・${(bytes / 1e6).toFixed(1)} MB・${((Date.now() - t0) / 1000).toFixed(0)} 秒${net.requests ? `・Range ${net.requests} 回 ${(net.fetched / 1e6).toFixed(0)} MB` : ""}`);
	for (const k of Object.keys(orders).sort((a, b) => a - b)) console.log(`  Norder ${k}：${orders[k].tiles} 枚・${(orders[k].bytes / 1e6).toFixed(1)} MB（1 枚 ${(orders[k].bytes / orders[k].tiles / 1e3).toFixed(0)} KB）`);
	const leaf = orders[CFG.max];
	if (leaf && from.tiles) {
		// 同じ範囲の比＝最も細かい段どうし（読んだ元のタイル＝縁ではみ出す分を含む＝元に少し不利な数え方）。画素数は 1 枚 幅² で数える
		console.log(`  元（メルカトル z${zoom}・読んだ分）：${from.tiles} 枚・${(from.bytes / 1e6).toFixed(1)} MB（1 枚 ${(from.bytes / from.tiles / 1e3).toFixed(0)} KB）`);
		console.log(`  最も細かい段の比（EqualTiles ÷ メルカトル）：枚数 ${(leaf.tiles / from.tiles).toFixed(3)}・画素 ${(leaf.tiles * W * W / (from.tiles * T * T)).toFixed(3)}・バイト ${(leaf.bytes / from.bytes).toFixed(3)}`);
	}
	pm.close();
}
