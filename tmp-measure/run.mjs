// 新版（jtrial/world・等積緯度）の unmap-equaltiles を M5 の専用 Chrome で動かし、止まるたびに「細かい段が揃うまで」と内訳を録る。
// node run.mjs <set> <tag> [extra query]   → out-<set>-<tag>.json
// 専用の Chrome（user-data-dir は毎回新しい＝冷えた控え）。Kenji の Chrome にはつながない。
import { chromium } from "playwright";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [set = "alps", tag = "base", extra = ""] = process.argv.slice(2);
const R2 = "https://tiles.equaltiles.org/jtrial/world/";
const SETS = {
	alps: { start: [9.5, 46.5, 5, 0], moves: [
		[7.93, 46.11, 11, 55], [8.03, 46.44, 11.5, 60], [7.91, 46.59, 12, 60], [7.67, 46.49, 10.5, 45], [7.63, 46.38, 11, 55], [8.04, 46.62, 12, 60],
		[11.05, 47.10, 11, 55], [10.90, 46.90, 11.5, 60], [11.30, 46.95, 12, 60], [11.85, 47.15, 10.5, 45], [12.30, 47.10, 11, 55], [12.69, 47.07, 12, 60],
		[9.84, 46.50, 12, 55], [9.84, 46.50, 10.5, 55], [9.84, 46.50, 9.5, 55],
		[11.40, 47.26, 12, 55], [11.40, 47.26, 10.5, 55], [11.40, 47.26, 9.5, 55]] },
	tokyo: { start: [139.75, 35.68, 10, 0], moves: [
		[139.700, 35.690, 15, 60], [139.767, 35.681, 15.5, 55], [139.701, 35.659, 16, 60], [139.811, 35.710, 15, 55], [139.765, 35.672, 16, 60], [139.711, 35.729, 15, 55],
		[139.711, 35.729, 13, 55], [139.711, 35.729, 11.5, 55]] },
	mid: { start: [139.75, 35.68, 9, 0], moves: [
		[139.70, 35.69, 11, 0], [139.70, 35.69, 12, 45], [139.76, 35.68, 13, 55], [139.76, 35.68, 14, 60], [139.65, 35.70, 12.5, 50], [139.80, 35.65, 13.5, 55],
		[135.50, 34.69, 11, 0], [135.50, 34.69, 12, 45], [135.50, 34.69, 13, 55], [135.50, 34.69, 14, 60], [135.52, 34.66, 12.5, 50], [135.48, 34.70, 13.5, 55]] },
	smoke: { start: [139.75, 35.68, 9, 0], moves: [[139.70, 35.69, 12, 45], [138.73, 35.30, 11, 60]] },
};
const S = SETS[set];
const [sl, sa, sz, sp] = S.start;
const bld = /bldtiles=/.test(extra) ? "" : `&bldtiles=${R2}buildings/`;
const url = `${process.env.BASE || `http://localhost:${process.env.PORT || 5291}/unmap-equaltiles/`}?stoplog&hud=0&tiles=${R2}base/&plus=${R2}places/&demtiles=${R2}dem/${bld}&gsitiles=0&plateau=0&lod2=0${extra}#${sz}/${sa}/${sl}/0/${sp}t`;
const dir = process.env.PROFILE || mkdtempSync(join(tmpdir(), "eqt-rig-"));
const ctx = await chromium.launchPersistentContext(dir, { channel: "chrome", headless: !!process.env.HEADLESS, args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = ctx.pages()[0] ?? await ctx.newPage();
const logs = [];
page.on("console", m => { const t = m.text(); if (/fail|error|warn/i.test(m.type() + t)) logs.push(t.slice(0, 300)); });
if (process.env.MBPS) { const c = await ctx.newCDPSession(page); await c.send("Network.enable"); await c.send("Network.emulateNetworkConditions", { offline: false, latency: +(process.env.RTT || 30), downloadThroughput: +process.env.MBPS * 125000, uploadThroughput: 5 * 125000 }); }
if (process.env.CPU) {   // 全部の worker にも CPU の絞りを掛ける（M1 の真似）
	const root = await ctx.newCDPSession(page);
	const rate = +process.env.CPU;
	await root.send("Emulation.setCPUThrottlingRate", { rate });
	const br = await ctx.browser?.() ?? null;
	page.on("worker", async w => { try { const s = await ctx.newCDPSession(w); await s.send("Emulation.setCPUThrottlingRate", { rate }); } catch (e) { console.error("throttle worker", e.message); } });
}
await page.goto(url);
await page.waitForFunction(() => !!(window.__map && window.__stopLog && window.__hpxvt), null, { timeout: 90000 });
const env = await page.evaluate(() => ({ gpu: !!navigator.gpu, coi: crossOriginIsolated, hc: navigator.hardwareConcurrency, dpr: devicePixelRatio, size: [innerWidth, innerHeight] }));
await page.waitForTimeout(12000);   // 開いた所が落ち着くまで
// 1 回の移動：easeTo 2 秒 → 止まってから細かい段が揃う（fine）と idle（settle）を待つ。その間 100ms ごとに流れの数を録る
const GO = async ([lng, lat, z, pitch, ms]) => {
	const m = window.__map, n0 = window.__stopLog.length, T = window.__hpxT;
	const tl = [], t00 = performance.now();
	const iv = setInterval(() => { const s = window.__hpxvt.stats(); tl.push([Math.round(performance.now() - t00), s.wanted, s.pending, s.shown, s.fetching, s.fetched, s.blank]); }, 100);
	m.easeTo({ center: [lng, lat], zoom: z, pitch, bearing: 0, duration: ms });
	await new Promise(r => setTimeout(r, ms + 60));
	const tStop = performance.now();
	while (performance.now() - tStop < 30000) { const r = window.__stopLog[window.__stopLog.length - 1]; if (window.__stopLog.length > n0 && r.fine != null && r.settle != null) break; await new Promise(q => setTimeout(q, 100)); }
	clearInterval(iv);
	const r = window.__stopLog.length > n0 ? window.__stopLog[window.__stopLog.length - 1] : {};
	const tiles = T.filter(x => x.at >= t00).map(x => ({ ...x, at: Math.round(x.at - tStop) }));
	return { at: `${lng},${lat} z${z} ${pitch}°`, row: r, stopAt: Math.round(tStop - t00), tl, tiles };
};
const rows = [];
for (const mv of S.moves) {
	const r = await page.evaluate(GO, [...mv, 2000]);
	const mv2 = r.tl.filter(x => x[0] <= r.stopAt), aft = r.tl.filter(x => x[0] > r.stopAt), bl = x => x[6] ?? 0;
	r.blank = { moveMax: Math.max(0, ...mv2.map(bl)), moveMean: +(mv2.reduce((a, x) => a + bl(x), 0) / Math.max(1, mv2.length)).toFixed(3), stopBlank: bl(aft[0] ?? [0,0,0,0,0,0,0]), clearAfter: (() => { const i = aft.findIndex(x => bl(x) === 0); return i < 0 ? null : +((aft[i][0] - r.stopAt) / 1000).toFixed(2); })() };
	console.log(JSON.stringify({ at: r.at, blank: r.blank, fine: r.row.fine, settle: r.row.settle, n: r.row.n, wait: r.row.wait, wait90: r.row.wait90, lag: r.row.lag, fetch: r.row.fetch, net: r.row.net, dec: r.row.dec, build: r.row.build, dem: r.row.dem, kb: r.row.kb }));
	rows.push(r);
	await page.waitForTimeout(1000);
}
writeFileSync(`out-${set}-${tag}.json`, JSON.stringify({ set, tag, url, when: new Date().toISOString(), env, rows, logs: logs.slice(0, 200) }));
await ctx.close();
