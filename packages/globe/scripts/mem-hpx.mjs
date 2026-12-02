#!/usr/bin/env node
// EqualTiles の頁（/unmap-equaltiles/）のメモリーを、使い方の段ごとに測る（読むだけ・2026-12-03）。
// 測る物＝① OS が数える各プロセスの実メモリー（macOS は footprint の phys_footprint＝アクティビティモニタの「メモリ」・他は RSS）：頁（renderer）・GPU・ブラウザ本体
//         ② JS のヒープと ArrayBuffer（main と worker ごと・CDP の Runtime.getHeapUsage）③ 頁の中の台帳（?debug=1 の窓：__hpxvt.stats・__gpuMem・__perf・__tileStats・__hillshade・__colorRelief）
// 段取り＝開く（東京 z15・60° 傾け）→ 北へ 10 回 → 街を巡る（増え続けるかを見る・既定 12 か所）→ 日本（z6）→ 世界（z2）→ 東京へ戻る → 60 秒置く。
//   node packages/globe/scripts/mem-hpx.mjs <出力の接頭> <頁の URL（? まで含む・?debug=1 を付ける）> [巡る数=12] [幅x高さ=1600x1000] [dpr=2]
//   例：node packages/globe/scripts/mem-hpx.mjs tmp/mem-main "http://localhost:5231/?debug=1"
// ⚠ 本番（www.ortho-earth.com）へ繰り返し回さない（1 回で千本を超える要求＝Workers の課金と上限）。比べるのは手元の dev サーバー同士。
import os from "node:os";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { resolveChrome } from "./lib/chrome.mjs";

const [out, pageUrl, nS = "12", sizeS = "1600x1000", dprS = "2"] = process.argv.slice(2);
if (!out || !pageUrl) { console.error("使い方：node mem-hpx.mjs <出力の接頭> <頁の URL> [巡る数] [幅x高さ] [dpr]"); process.exit(1); }
const [VW, VH] = sizeS.split("x").map(Number), DPR = +dprS, NTOUR = +nS;
// 巡る所（建物の多い街と山を混ぜる）
const TOUR = [[34.6937, 135.5023], [35.1709, 136.8815], [35.4437, 139.638], [43.0621, 141.3544], [33.5902, 130.4017], [35.0116, 135.7681], [35.3606, 138.7274], [40.7128, -74.006], [48.8566, 2.3522], [51.5074, -0.1278], [37.5665, 126.978], [1.3521, 103.8198], [-33.8688, 151.2093], [19.4326, -99.1332], [28.6139, 77.209], [30.0444, 31.2357]].slice(0, NTOUR);

const b = await chromium.launch({ headless: true, executablePath: await resolveChrome(), args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", "--use-mock-keychain", "--enable-precise-memory-info"] });
const ctx = await b.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: DPR, locale: "ja-JP" });
const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), bcdp = await b.newBrowserCDPSession(), t0 = Date.now();
let reqN = 0, reqOpen = 0, reqLast = 0, reqBytes = 0;
const isTile = r => /hpx|pmtiles/i.test(new URL(r.url()).pathname);
page.on("request", r => { if (isTile(r)) { reqN++; reqOpen++; reqLast = Date.now(); } });
page.on("requestfinished", async r => { if (isTile(r)) { reqOpen--; reqLast = Date.now(); reqBytes += +((await r.response().catch(() => null))?.headers()["content-length"] || 0); } });
page.on("requestfailed", r => { if (isTile(r)) { reqOpen--; reqLast = Date.now(); } });

// worker のヒープ：頁の CDP に子（worker）を付け、Runtime.getHeapUsage を 1 本ずつ聞く（入れ子の worker も）
const workers = new Map(); let rpcId = 0; const waits = new Map();
cdp.on("Target.attachedToTarget", e => { workers.set(e.sessionId, e.targetInfo); void ask(e.sessionId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }).catch(() => {}); });
cdp.on("Target.detachedFromTarget", e => workers.delete(e.sessionId));
cdp.on("Target.receivedMessageFromTarget", e => { try { const m = JSON.parse(e.message); if (m.method === "Target.attachedToTarget") workers.set(e.sessionId + ">" + m.params.sessionId, m.params.targetInfo); const w = waits.get(m.id); if (w) { waits.delete(m.id); w(m.result ?? null); } } catch {} });
const ask = (sessionId, method, params = {}) => new Promise(ok => { const id = ++rpcId; waits.set(id, ok); setTimeout(() => { if (waits.delete(id)) ok(null); }, 3000); cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) }).catch(() => { waits.delete(id); ok(null); }); });
await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }).catch(() => {});
const MB = n => +(n / 1048576).toFixed(1);
const heaps = async () => {
	const H = { main: null, workers: [] };
	const m = await cdp.send("Runtime.getHeapUsage").catch(() => null);
	if (m) H.main = { js: MB(m.usedSize), jsTotal: MB(m.totalSize), buf: MB(m.backingStorageSize ?? 0), emb: MB(m.embedderHeapUsedSize ?? 0) };
	for (const [sid, info] of workers) {
		if (sid.includes(">")) continue;   // 入れ子は親経由でしか聞けない（数だけ数える）
		const r = await ask(sid, "Runtime.getHeapUsage");
		if (r) H.workers.push({ name: (info.url || "").split("/").pop().split("?")[0].replace(/-[A-Za-z0-9_]{6,}\.js$/, "") || info.title || info.type, js: MB(r.usedSize), buf: MB(r.backingStorageSize ?? 0) });
	}
	H.workers.sort((a, c) => c.js + c.buf - a.js - a.buf);
	H.workerN = workers.size; H.workerJs = +H.workers.reduce((s, w) => s + w.js, 0).toFixed(1); H.workerBuf = +H.workers.reduce((s, w) => s + w.buf, 0).toFixed(1);
	return H;
};
// OS が数えるプロセスの実メモリー
const footprint = (pid, raw = false) => {
	if (process.platform === "darwin") try {
		const t = execFileSync("footprint", [String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 });
		if (raw) return t;
		const m = /phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(t);
		if (m) return +(+m[1] * ({ KB: 1 / 1024, MB: 1, GB: 1024 })[m[2]]).toFixed(1);
	} catch {}
	try { return MB(+execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim() * 1024); } catch { return null; }
};
const procs = async () => {
	const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo").catch(() => ({ processInfo: [] }));
	const P = { renderer: 0, gpu: 0, browser: 0, other: 0, pids: {} };
	for (const p of processInfo) { const f = footprint(p.id) ?? 0, k = p.type === "renderer" ? "renderer" : p.type === "GPU" ? "gpu" : p.type === "browser" ? "browser" : "other"; P[k] = +(P[k] + f).toFixed(1); (P.pids[k] ??= []).push([p.id, f]); }
	P.total = +(P.renderer + P.gpu + P.browser + P.other).toFixed(1);
	return P;
};
const inPage = () => page.evaluate(() => {
	const safe = f => { try { return JSON.parse(JSON.stringify(f(), (k, v) => (k === "tiles" && Array.isArray(v) ? v.length : typeof v === "bigint" ? Number(v) : v))); } catch (e) { return undefined; } };
	const w = window, s = safe(() => w.__hpxvt?.stats?.());
	return { hpxvt: s && { shown: s.shown, cached: s.cached, cachedMB: s.cachedMB, fetched: s.fetched, bldFill: s.bldFill, pending: s.pending }, gpuMem: safe(() => w.__gpuMem?.()), perf: safe(() => { const p = w.__perf?.(); if (!p) return; const o = {}; for (const k in p) if (/mem|heap|gpu|raster|terr|tile|res|backend/i.test(k) && !/gintL|drawL/.test(k)) o[k] = p[k]; return o; }), tileStats: safe(() => { const l = console.log; console.log = () => {}; try { return w.__tileStats?.(); } finally { console.log = l; } }), hillshade: safe(() => w.__hillshade?.stats?.()), colorRelief: safe(() => w.__colorRelief?.stats?.()), heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, dom: document.getElementsByTagName("*").length, cores: navigator.hardwareConcurrency, ram: navigator.deviceMemory };
}).catch(() => null);
const pending = () => page.evaluate(() => { try { return window.__hpxvt?.stats?.().pending ?? 0; } catch { return 0; } }).catch(() => 0);
// 落ち着いた＝2.5 秒以上たち・終わっていない要求が無く・最後の要求から 2 秒・流れの待ちが 0
const settle = async (max = 45000) => { const s = Date.now(); for (;;) { await page.waitForTimeout(250); const el = Date.now() - s; if (el > max || (el > 2500 && reqOpen <= 0 && Date.now() - reqLast > 2000 && (await pending()) === 0)) return el; } };
const go = h => page.evaluate(hh => { location.hash = hh; }, h);
const R = { out, url: pageUrl, host: os.hostname(), cpu: os.cpus()[0]?.model, ramGB: +(os.totalmem() / 2 ** 30).toFixed(0), view: `${VW}x${VH}@${DPR}`, steps: [] };
const sample = async (name, shot = true) => {
	await cdp.send("HeapProfiler.collectGarbage").catch(() => {}); await page.waitForTimeout(1500);
	const [p, h, i] = [await procs(), await heaps(), await inPage()];
	const S = { name, t: Math.round((Date.now() - t0) / 1000), req: reqN, reqMB: +(reqBytes / 1e6).toFixed(1), proc: p, heap: h, page: i };
	R.steps.push(S);
	if (shot) await page.screenshot({ path: `${out}-${R.steps.length}-${name.replace(/[^\w]+/g, "_")}.png` }).catch(() => {});
	console.log(`${String(S.t).padStart(4)}s ${name.padEnd(16)} 頁 ${String(p.renderer).padStart(7)} MB・GPU ${String(p.gpu).padStart(7)} MB・本体 ${String(p.browser).padStart(6)} MB｜main js ${h.main?.js ?? "?"}＋buf ${h.main?.buf ?? "?"}・worker ${h.workerN} 本 js ${h.workerJs}＋buf ${h.workerBuf}｜幾何 ${i?.hpxvt?.cachedMB ?? "?"} MB（${i?.hpxvt?.cached ?? "?"} 枚）・gpuMem ${JSON.stringify(i?.gpuMem ?? null)}｜要求 ${reqN} 本 ${S.reqMB} MB`);
	return S;
};

console.log(`### ${out.split("/").pop()}（${R.cpu}・${R.ramGB} GB・${R.view}）`);
await page.goto(`${pageUrl}#15/35.681/139.767/60t`, { waitUntil: "load", timeout: 180000 });
await settle(90000); await sample("open-tokyo");
for (let i = 1; i <= 10; i++) { await go(`#15/${(35.681 + 0.012 * i).toFixed(4)}/139.767/60t`); await page.waitForTimeout(300); }
await settle(60000); await sample("pan-north");
for (let i = 0; i < TOUR.length; i++) {
	const [la, lo] = TOUR[i];
	await go(`#15/${la}/${lo}/60t`); await settle();
	for (let k = 1; k <= 4; k++) { await go(`#15/${(la + 0.01 * k).toFixed(4)}/${(lo + 0.01 * k).toFixed(4)}/60t`); await page.waitForTimeout(300); }
	await settle(); await sample(`tour-${i + 1}`, i === TOUR.length - 1);
}
await go("#6/36/138/0t"); await settle(); await sample("japan-z6");
await go("#2/20/140/0t"); await settle(); await sample("world-z2");
await go("#15/35.681/139.767/60t"); await settle(60000); await sample("back-tokyo");
await page.waitForTimeout(60000); const last = await sample("rest-60s", false);
// 最後の段のプロセスごとの内訳（macOS の footprint の表）と worker ごとのヒープ
let detail = "";
for (const k of ["renderer", "gpu"]) for (const [pid] of last.proc.pids[k] ?? []) { const t = footprint(pid, true); if (typeof t === "string") detail += `\n===== ${k} pid ${pid} =====\n${t}`; }
if (detail) writeFileSync(`${out}-footprint.txt`, detail);
console.log("worker（最後の段・MB）：" + last.heap.workers.map(w => `${w.name} js ${w.js}＋buf ${w.buf}`).join("｜"));
console.log("頁の中の台帳（最後の段）：" + JSON.stringify(last.page));
writeFileSync(`${out}.json`, JSON.stringify(R, null, 1));
console.log(`→ ${out}.json${detail ? `・${out}-footprint.txt` : ""}`);
await b.close();
