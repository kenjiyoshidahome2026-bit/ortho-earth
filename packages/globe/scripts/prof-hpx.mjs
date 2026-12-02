#!/usr/bin/env node
// EqualTiles（?hpxvt=only・/unmap-equaltiles/）の頁を傾けて動かし、要求の本数と量・main の長いタスク・フレームの間・出しているタイルの段の内訳を記録する（読むだけ・2026-12-02）。
// 前の高速化（#1297・#1300）と ?hpxnear=1 の計測に使った台本を repo に入れた物。測り方：1600×1000・CPU 絞り・開く → 300 ms おきに 10 回、北へ計 0.12° → 落ち着くまで待つ。
//   node packages/globe/scripts/prof-hpx.mjs <絞り> <出力の接頭> <頁の URL（? まで含む）> <z/lat/lon> <傾き>
//   例：node packages/globe/scripts/prof-hpx.mjs 4 tmp/eqt-z15 "http://localhost:5231/?debug=1" 15/35.681/139.767 60
// ⚠ 本番（www.ortho-earth.com）へ繰り返し回さない（1 回で数百の要求＝Workers の課金と上限）。比べるのは手元の dev サーバー同士・本番は最後の確認で 1 回だけ。
// ⚠ 配布（deploy）は Mac の self-hosted runner で走る＝配布の最中に回すと、機械が重くなって配布の検定が接続タイムアウトで落ちる（2026-12-02）。
// 段の並びの表＝視点の周りの経緯度を、出しているどの段のタイルが覆うか（中央の列だけ粗ければ「楔」）。__hpxvt（?debug=1 か ?hpxvt=only）が無い頁では stats は null。
import os from "node:os";
import { chromium } from "playwright";
import { resolveChrome } from "./lib/chrome.mjs";
import { lonLatToNest } from "../../ortho-core/src/healpix.ts";

const [rateS, out, pageUrl, view, tilt = "0"] = process.argv.slice(2);
if (!rateS || !out || !pageUrl || !view) { console.error("使い方：node prof-hpx.mjs <絞り> <出力の接頭> <頁の URL> <z/lat/lon> <傾き>"); process.exit(1); }
const rate = +rateS, [z, lat0, lon0] = view.split("/").map(Number);
const b = await chromium.launch({ headless: true, executablePath: await resolveChrome(), args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", "--use-mock-keychain"] });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: "ja-JP" });
await ctx.addInitScript(() => {
	const P = (window.__probe = { long: [], gaps: [], frames: 0 });
	try { new PerformanceObserver(l => { for (const e of l.getEntries()) P.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ entryTypes: ["longtask"] }); } catch {}
	let last = performance.now();
	const tick = t => { P.frames++; const d = t - last; if (d > 34) P.gaps.push([Math.round(last), Math.round(d)]); last = t; requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
});
const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), hpx = [], t0 = Date.now();
// 数える要求＝頁の置き場（dev サーバー）の外へ出る、タイルの束への要求（hpx・pmtiles）
page.on("request", r => { const u = new URL(r.url()); if (u.host !== new URL(pageUrl).host && /hpx|pmtiles/i.test(u.pathname)) hpx.push({ r, s: Date.now() - t0 }); });
page.on("requestfinished", async r => { const q = hpx.find(x => x.r === r); if (q) { q.e = Date.now() - t0; q.len = +((await r.response().catch(() => null))?.headers()["content-length"] || 0); } });
page.on("requestfailed", r => { const q = hpx.find(x => x.r === r); if (q) { q.e = Date.now() - t0; q.failed = 1; } });   // 取りやめた要求（動かす間）も「終わった」に数える（数えないと落ち着き待ちが上限まで張り付く）
if (rate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
const stats = () => page.evaluate(() => {
	try {
		const s = window.__hpxvt?.stats?.(); if (!s) return null;
		const by = {}; for (const t of s.tiles || []) by[t.order] = (by[t.order] || 0) + 1;
		return { shown: s.shown, wanted: s.wanted, pending: s.pending, bldFill: s.bldFill, cached: s.cached, cachedMB: s.cachedMB, fetched: s.fetched, aborted: s.aborted, merges: s.merges, per: by, tiles: (s.tiles || []).map(t => [t.order, t.npix]) };
	} catch (e) { return null; }
});
const probe = () => page.evaluate(() => ({ now: Math.round(performance.now()), long: window.__probe.long.slice(), gaps: window.__probe.gaps.slice(), frames: window.__probe.frames, heap: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576) }));
// 落ち着いた＝2.5 秒以上たち・終わっていない要求が無く・最後の要求から 2 秒・流れの待ちが 0（流れの無い頁は要求だけで見る）
const settle = async (n0, s0, max = 30000) => {
	for (;;) {
		await page.waitForTimeout(250);
		const N = hpx.slice(n0), el = Date.now() - t0 - s0, lastT = Math.max(s0, ...N.map(q => q.e ?? (Date.now() - t0))), st = await stats();
		if (el > max || (el > 2500 && !N.some(q => q.e == null) && Date.now() - t0 - lastT > 2000 && (!st || st.pending === 0))) return el;
	}
};
const orderAt = (tiles, lon, lat) => { for (const [o, n] of tiles) if (lonLatToNest(lon, lat, o) === n) return o; return "-"; };
const grid = (tiles, lat, lon) => {
	const k = 2 ** (15 - z), rows = [];
	for (const dy of [0.06, 0.04, 0.024, 0.012, 0.006, 0.003, 0, -0.003, -0.006]) rows.push(`${dy >= 0 ? "+" : ""}${(dy * k).toFixed(3)}° | ` + [-0.04, -0.024, -0.016, -0.008, -0.004, 0, 0.004, 0.008, 0.016, 0.024, 0.04].map(dx => String(orderAt(tiles, lon + dx * k, lat + dy * k)).padStart(2)).join(" "));
	return rows;
};
const mb = a => (a.reduce((s, q) => s + (q.len || 0), 0) / 1e6).toFixed(1), fl = a => a.filter(q => q.failed).length;
const ls = L => `${L.length} 個/合計 ${L.reduce((s, l) => s + l[1], 0)} ms/最長 ${Math.max(0, ...L.map(l => l[1]))}`;
const slim = s => s ? { ...s, tiles: undefined } : null;

await page.goto(`${pageUrl}#${z}/${lat0}/${lon0}/${tilt}t`, { waitUntil: "load", timeout: 180000 });
const openMs = await settle(0, 0, 90000), p0 = await probe(), s0s = await stats();
await page.screenshot({ path: `${out}-open.png` });
const R = { out, rate, load: +os.loadavg()[0].toFixed(1), open: { req: hpx.length, failed: fl(hpx), MB: +mb(hpx), settleMs: openMs, long: p0.long.length, longMs: p0.long.reduce((s, l) => s + l[1], 0), longMax: Math.max(0, ...p0.long.map(l => l[1])), heap: p0.heap, stats: slim(s0s) } };
console.log(`### ${out.split("/").pop()}（絞り×${rate}・load ${R.load}）`);
console.log(`開く：要求 ${hpx.length} 本・${mb(hpx)} MB・落ち着くまで ${openMs} ms・長いタスク ${ls(p0.long)}・heap ${p0.heap} MB`);
console.log("  stats:", JSON.stringify(R.open.stats));
if (s0s) console.log("  段の並び（行＝緯度の差〔上が奥〕・列＝経度の差 西→東・中央の列が視点）:\n   " + grid(s0s.tiles, lat0, lon0).join("\n   "));
const n0 = hpx.length, s0 = Date.now() - t0;
for (let i = 1; i <= 10; i++) { await page.evaluate(hh => { location.hash = hh; }, `#${z}/${(lat0 + 0.012 * i).toFixed(4)}/${lon0}/${tilt}t`); await page.waitForTimeout(300); }
const moveMs = await settle(n0, s0, 60000);
const p1 = await probe(), N = hpx.slice(n0), L = p1.long.filter(l => l[0] >= p0.now), G = p1.gaps.filter(g => g[0] >= p0.now), s1s = await stats();
await page.screenshot({ path: `${out}-moved.png` });
R.move = { req: N.length, failed: fl(N), MB: +mb(N), settleMs: moveMs, long: L.length, longMs: L.reduce((s, l) => s + l[1], 0), longMax: Math.max(0, ...L.map(l => l[1])), gap50: G.filter(g => g[1] > 50).length, gap100: G.filter(g => g[1] > 100).length, fps: +((p1.frames - p0.frames) / ((p1.now - p0.now) / 1000)).toFixed(0), heap: p1.heap, stats: slim(s1s) };
console.log(`動かす（300 ms おきに 10 回・北へ計 0.12°）：要求 ${N.length} 本・${mb(N)} MB・落ち着くまで ${moveMs} ms・長いタスク ${ls(L)}・フレームの間 50ms 超 ${R.move.gap50}・100ms 超 ${R.move.gap100}・${R.move.fps} fps・heap ${p1.heap} MB`);
console.log("  stats:", JSON.stringify(R.move.stats));
if (s1s) console.log("  段の並び:\n   " + grid(s1s.tiles, lat0 + 0.12, lon0).join("\n   "));
console.log("JSON " + JSON.stringify(R));
await b.close();
