// 森に木を生やす試し（2026-12-23・?trees=1・core の trees.ts）：河津ループ橋の周りで、木の出し方の違いごとに撮って回しながらの fps を測る。
// 専用 Chrome（新しい user-data-dir・Kenji のタブに触らない）。node tmp-measure/trees.mjs <頁の URL> <出力先>
// 例：node tmp-measure/trees.mjs http://localhost:5297/unmap-equaltiles/ /Users/kenji/gis-hub/bake-out/hpx/trees-shots/v2
import { chromium } from "playwright"; import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const BASE = process.argv[2] || "http://localhost:5297/unmap-equaltiles/", OUT = process.argv[3] || "/tmp/trees-shots"; mkdirSync(OUT, { recursive: true });
const C = [138.9387, 34.7919];
const VIEWS = [[16.5, 60, 20], [17.5, 60, 300]];
const CASES = [["none", ""], ["q11", "&trees=1"], ["e1", "&trees=1&treeelev=1"], ["e2", "&trees=1&treeelev=2"], ["s16", "&trees=1&treespace=16"]];
// 3 つ目の引数＝測る設定と順（例 none,q11,none,q11＝交互に 2 回ずつ・省けば全部 1 回）
const PICK = process.argv[4] ? process.argv[4].split(",").map((n, i) => [`${n}#${i}`, CASES.find(c => c[0] === n)[1]]) : CASES;
const info = {};
for (const [name0, q] of PICK) { const name = name0.replace(/#(\d+)$/, (_, i) => process.argv[4] ? `-r${i}` : "");
	const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "trees-shot-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check"], viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
	const page = ctx.pages()[0] ?? await ctx.newPage(); const logs = [];
	page.on("console", m => { if (/error|warn/i.test(m.type())) logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
	page.on("pageerror", e => logs.push(`[pageerror] ${e.message.slice(0, 300)}`));
	const [z0, p0, b0] = VIEWS[0];
	await page.goto(`${BASE}?hud=0${q}#${z0}/${C[1]}/${C[0]}/${p0}t/${b0}r`);
	await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 });
	await page.waitForTimeout(15000);
	for (const [z, p, b] of VIEWS) {
		await page.evaluate(s => window.__map.jumpTo({ center: s.c, zoom: s.z, pitch: s.p, bearing: s.b }), { c: C, z, p, b });
		await page.waitForTimeout(14000);
		const f = `${name}-z${z}-p${p}.jpg`;
		await page.screenshot({ path: `${OUT}/${f}`, type: "jpeg", quality: 88 });
		const fps = [];
		for (let r = 0; r < 2; r++) fps.push(await page.evaluate(async () => {
			const m = window.__map; let n = 0, run = true; const tick = () => { n++; if (run) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
			const b0 = m.getBearing?.() ?? 0, t0 = performance.now();
			await new Promise(r => { const step = () => { const t = performance.now() - t0; m.jumpTo({ bearing: b0 + t / 4000 * 40 }); if (t < 4000) requestAnimationFrame(step); else r(); }; requestAnimationFrame(step); });
			run = false; return +(n / 4).toFixed(1);
		}));
		info[f] = { z, p, b, rotateFps: fps, errors: logs.length };
		console.log(f, JSON.stringify(info[f]));
	}
	info[`logs-${name}`] = logs.slice(0, 20);
	await ctx.close();
}
writeFileSync(`${OUT}/log.json`, JSON.stringify({ base: BASE, info }, null, 1));
