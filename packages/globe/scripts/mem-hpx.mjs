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

// worker のヒープ：頁の CDP に子（worker）を付け、Runtime.getHeapUsage を 1 本ずつ聞く。入れ子の worker（描画の worker が起こす地面・場面の worker など）も親を通して聞く
// 道＝"親>子>孫" の sessionId の並び。Target.sendMessageToTarget を入れ子に包んで送り、返事は Target.receivedMessageFromTarget を剥いて受ける
const workers = new Map(); let rpcId = 0; const waits = new Map(), chunks = new Map();
const wrap = (path, msg) => { const ids = path.split(">"); let m = msg; for (let i = ids.length - 1; i >= 1; i--) m = { id: ++rpcId, method: "Target.sendMessageToTarget", params: { sessionId: ids[i], message: JSON.stringify(m) } }; return { sessionId: ids[0], message: JSON.stringify(m) }; };
const onMsg = (path, m) => {
	if (m.method === "Target.attachedToTarget") { const sub = path + ">" + m.params.sessionId; workers.set(sub, m.params.targetInfo); void ask(sub, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); return; }
	if (m.method === "Target.detachedFromTarget") { workers.delete(path + ">" + m.params.sessionId); return; }
	if (m.method === "Target.receivedMessageFromTarget") { try { onMsg(path + ">" + m.params.sessionId, JSON.parse(m.params.message)); } catch {} return; }
	if (m.method === "HeapProfiler.addHeapSnapshotChunk") { (chunks.get(path) ?? chunks.set(path, []).get(path)).push(m.params.chunk); return; }
	const w = m.id != null && waits.get(path + "#" + m.id); if (w) { waits.delete(path + "#" + m.id); w(m.result ?? null); }
};
cdp.on("Target.attachedToTarget", e => { workers.set(e.sessionId, e.targetInfo); void ask(e.sessionId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); });
cdp.on("Target.detachedFromTarget", e => workers.delete(e.sessionId));
cdp.on("Target.receivedMessageFromTarget", e => { try { onMsg(e.sessionId, JSON.parse(e.message)); } catch {} });
const ask = (path, method, params = {}, ms = 3000) => new Promise(ok => { const id = ++rpcId; waits.set(path + "#" + id, ok); setTimeout(() => { if (waits.delete(path + "#" + id)) ok(null); }, ms); cdp.send("Target.sendMessageToTarget", wrap(path, { id, method, params })).catch(() => { waits.delete(path + "#" + id); ok(null); }); });
await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }).catch(() => {});
const MB = n => +(n / 1048576).toFixed(1);
const wname = (path, info) => { const t = info?.title || "", u = (info?.url || "").split("/").pop().split("?")[0]; return (t && !/^(blob:|https?:)/.test(t) ? t : u.replace(/-[A-Za-z0-9_]{6,}\.js$/, "") || info?.type) + (path.includes(">") ? `(in ${wname(path.slice(0, path.lastIndexOf(">")), workers.get(path.slice(0, path.lastIndexOf(">"))))})` : ""); };
const heaps = async () => {
	const H = { main: null, workers: [] };
	const m = await cdp.send("Runtime.getHeapUsage").catch(() => null);
	if (m) H.main = { js: MB(m.usedSize), jsTotal: MB(m.totalSize), buf: MB(m.backingStorageSize ?? 0), emb: MB(m.embedderHeapUsedSize ?? 0) };
	for (const [path, info] of workers) {
		const r = await ask(path, "Runtime.getHeapUsage");
		if (r) H.workers.push({ name: wname(path, info), path, js: MB(r.usedSize), buf: MB(r.backingStorageSize ?? 0) });
	}
	H.workers.sort((a, c) => c.js + c.buf - a.js - a.buf);
	H.workerN = workers.size; H.workerJs = +H.workers.reduce((s, w) => s + w.js, 0).toFixed(1); H.workerBuf = +H.workers.reduce((s, w) => s + w.buf, 0).toFixed(1);
	return H;
};
// ヒープの写しを撮って、大きな塊の持ち主をまとめる（SNAP=1 の時だけ・最後の段で main と大きい worker 上位 SNAP_N 本）
const snapOwners = async path => {
	let txt;
	if (!path) { const parts = []; const on = e => parts.push(e.chunk); cdp.on("HeapProfiler.addHeapSnapshotChunk", on); await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false }); cdp.off("HeapProfiler.addHeapSnapshotChunk", on); txt = parts.join(""); }
	else { chunks.set(path, []); await ask(path, "HeapProfiler.enable"); const r = await ask(path, "HeapProfiler.takeHeapSnapshot", { reportProgress: false }, 180000); if (r == null) return null; txt = chunks.get(path).join(""); chunks.delete(path); }
	const { heapOwners } = await import("./lib/heap-owners.mjs");
	return heapOwners(JSON.parse(txt));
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
	// ?gpulog=1 の頁：render worker の GPU の確保の帳簿（gpualloc.ts）
	let ga = null;
	if (/[?&]gpulog=1/.test(pageUrl)) { const rp = h.workers.find(w => w.name === "render")?.path; if (rp) { const r = await ask(rp, "Runtime.evaluate", { expression: "JSON.stringify(self.__gpuAlloc ? self.__gpuAlloc() : null)", returnByValue: true }); try { ga = JSON.parse(r?.result?.value ?? "null"); } catch {} } }
	const S = { name, t: Math.round((Date.now() - t0) / 1000), req: reqN, reqMB: +(reqBytes / 1e6).toFixed(1), proc: p, heap: h, page: i, gpuAlloc: ga };
	R.steps.push(S);
	if (shot) await page.screenshot({ path: `${out}-${R.steps.length}-${name.replace(/[^\w]+/g, "_")}.png` }).catch(() => {});
	console.log(`${String(S.t).padStart(4)}s ${name.padEnd(16)} 頁 ${String(p.renderer).padStart(7)} MB・GPU ${String(p.gpu).padStart(7)} MB・本体 ${String(p.browser).padStart(6)} MB｜main js ${h.main?.js ?? "?"}＋buf ${h.main?.buf ?? "?"}・worker ${h.workerN} 本 js ${h.workerJs}＋buf ${h.workerBuf}｜幾何 ${i?.hpxvt?.cachedMB ?? "?"} MB（${i?.hpxvt?.cached ?? "?"} 枚）・gpuMem ${JSON.stringify(i?.gpuMem ?? null)}｜要求 ${reqN} 本 ${S.reqMB} MB`);
	if (ga) console.log(`      GPU の確保（帳簿）：今 ${ga.liveMB} MB・山 ${ga.peakMB} MB｜` + ga.top.slice(0, 6).map(r => `${r.MB} MB×${r.n} ${r.at}`).join("｜"));
	return S;
};

console.log(`### ${out.split("/").pop()}（${R.cpu}・${R.ramGB} GB・${R.view}）`);
await page.goto(`${pageUrl}#15/35.681/139.767/60t`, { waitUntil: "load", timeout: 180000 });
await settle(90000); await sample("open-tokyo");
if (process.env.LADDER === "1") {
	// 梯子＝東京から 1 段ずつ引いて、どの z で何が増えるかを見る（巡らない）。worker の名前も並べる
	for (const z of [12, 9, 7.5, 6.6, 6, 5, 3]) { await go(`#${z}/35.681/139.767/0t`); await settle(); const S = await sample(`z${z}`, z === 6 || z === 3); console.log("      worker: " + S.heap.workers.map(w => `${w.name} ${w.js}+${w.buf}`).join("｜")); }
	await go("#15/35.681/139.767/60t"); await settle(60000); await sample("back-tokyo");
} else {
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
}
await page.waitForTimeout(60000); const last = await sample("rest-60s", false);
if (last.gpuAlloc) console.log("GPU の確保（最後の段・上位 30）：\n" + last.gpuAlloc.top.map(r => `${String(r.MB).padStart(8)} MB ×${String(r.n).padStart(5)}（山 ${r.peakMB} MB・作った ${r.made}）  ${r.at}`).join("\n"));
if (process.env.SNAP === "1") {
	const SN = +(process.env.SNAP_N || 4), list = [null, ...last.heap.workers.slice(0, SN).map(w => w.path)];
	for (const pth of list) {
		const o = await snapOwners(pth).catch(e => ({ error: String(e?.message || e) }));
		const nm = pth ? last.heap.workers.find(w => w.path === pth)?.name : "main";
		console.log(`\n===== ヒープの持ち主：${nm} =====`);
		if (!o) { console.log("（撮れなかった）"); continue; }
		if (o.error) { console.log("（失敗）" + o.error); continue; }
		console.log(`64 KB 以上の塊の計 ${o.bigMB} MB\n` + o.owners.join("\n") + "\n--- 型ごと ---\n" + o.byName.join("\n"));
		(R.snap ??= {})[nm] = o;
	}
}
// 最後の段のプロセスごとの内訳（macOS の footprint の表）と worker ごとのヒープ
let detail = "";
for (const k of ["renderer", "gpu"]) for (const [pid] of last.proc.pids[k] ?? []) { const t = footprint(pid, true); if (typeof t === "string") detail += `\n===== ${k} pid ${pid} =====\n${t}`; }
if (detail) writeFileSync(`${out}-footprint.txt`, detail);
console.log("worker（最後の段・MB）：" + last.heap.workers.map(w => `${w.name} js ${w.js}＋buf ${w.buf}`).join("｜"));
console.log("頁の中の台帳（最後の段）：" + JSON.stringify(last.page));
writeFileSync(`${out}.json`, JSON.stringify(R, null, 1));
console.log(`→ ${out}.json${detail ? `・${out}-footprint.txt` : ""}`);
await b.close();
