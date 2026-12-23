// 森の木の試し：読み終わった後に回す時、1 コマの中で何に時間がかかるか（2026-12-24）。
// node tmp-measure/trees-perf.mjs <頁の URL> <出力先> <名前>：z16.5・60°・木あり／なし。?perf=1 の [perf] 行と window.__perf() を回しながら取る。専用 Chrome。
import { chromium } from "playwright"; import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"; import { tmpdir, loadavg } from "node:os"; import { join } from "node:path";
const BASE = process.argv[2] || "http://localhost:5297/unmap-equaltiles/", OUT = process.argv[3] || "/tmp/trees-perf", NAME = process.argv[4] || "run"; mkdirSync(OUT, { recursive: true });
const C = [138.9387, 34.7919], z = 16.5, p = 60, b = 20;
const res = { name: NAME, load0: loadavg() };
for (const [cs, q] of [["none", ""], ["q11", "&trees=1"]]) {
	const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "trees-perf-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check"], viewport: { width: 1600, height: 1000 } });
	const page = ctx.pages()[0] ?? await ctx.newPage(); const perf = [], errs = [];
	page.on("console", m => { const t = m.text(); if (t.startsWith("[perf]")) perf.push(t.slice(0, 600)); else if (/error|warn/i.test(m.type())) errs.push(t.slice(0, 300)); });
	page.on("pageerror", e => errs.push(`[pageerror] ${e.message.slice(0, 300)}`));
	await page.goto(`${BASE}?hud=0&perf=1${q}#${z}/${C[1]}/${C[0]}/${p}t/${b}r`);
	await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 });
	await page.waitForTimeout(30000);
	const rot = async () => page.evaluate(async () => {
		const m = window.__map; let n = 0, run = true; const dts = []; let last = performance.now();
		const tick = () => { const t = performance.now(); dts.push(t - last); last = t; n++; if (run) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
		const b0 = m.getBearing?.() ?? 0, t0 = performance.now(), samp = [];
		await new Promise(r => { const step = () => { const t = performance.now() - t0; m.jumpTo({ bearing: b0 + t / 4000 * 40 }); if (samp.length < Math.floor(t / 500)) { const P = window.__perf?.(); samp.push(P ? { fps: P.fps, frameMs: P.frameMs, res: P.res, gpuMap: P.gpuMap, gpuShadow: P.gpuShadow, aa: P.aa, shed: P.shed, lite: P.lite, hitch: P.hitch, drawL: P.drawL } : null); } if (t < 4000) requestAnimationFrame(step); else r(); }; requestAnimationFrame(step); });
		run = false; dts.sort((a, b) => a - b);
		return { fps: +(n / 4).toFixed(1), p50: +dts[dts.length >> 1].toFixed(1), p90: +dts[Math.floor(dts.length * 0.9)].toFixed(1), max: +dts[dts.length - 1].toFixed(1), samp };
	});
	const r1 = await rot(); perf.length = 0; const r2 = await rot(); await page.waitForTimeout(3000); const r3 = await rot();
	res[cs] = { r1: { fps: r1.fps, p50: r1.p50, p90: r1.p90 }, r2, r3: { fps: r3.fps, p50: r3.p50, p90: r3.p90, max: r3.max }, perf: perf.slice(-12), errs: errs.slice(0, 10), load: loadavg() };
	console.log(cs, JSON.stringify({ r1: res[cs].r1, r2: { fps: r2.fps, p50: r2.p50, p90: r2.p90, max: r2.max }, r3: res[cs].r3, load: res[cs].load }));
	await page.screenshot({ path: `${OUT}/${NAME}-${cs}.jpg`, type: "jpeg", quality: 80 });
	await ctx.close();
}
writeFileSync(`${OUT}/${NAME}.json`, JSON.stringify(res, null, 1));
