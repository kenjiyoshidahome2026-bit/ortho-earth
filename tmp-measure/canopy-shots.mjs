// 山の木を地面の画素で描く試し（?canopy=1・2026-12-24）の絵：河津ループ橋の周り。専用 Chrome。
// node tmp-measure/canopy-shots.mjs <頁の URL> <出力先>
import { chromium } from "playwright"; import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const BASE = process.argv[2] || "http://localhost:5297/unmap-equaltiles/", OUT = process.argv[3] || "/tmp/canopy-shots"; mkdirSync(OUT, { recursive: true });
const C = process.env.CENTER ? process.env.CENTER.split(",").map(Number) : [138.9387, 34.7919];
const VIEWS = process.argv[5] === "kokyo" ? [[17.5, 60, 0], [18.3, 50, 0], [18.3, 60, 200]] : process.argv[5] === "city" ? [[17.5, 60, 0], [18.5, 50, 0], [19.5, 55, 30], [20, 45, 300]] : process.argv[5] === "z18" ? [[17.5, 60, 300], [18.5, 45, 300], [18.5, 60, 20], [19.5, 55, 300]] : process.argv[5] === "short" ? [[16.5, 60, 20], [17.5, 60, 300]] : [[14.5, 60, 20], [15.5, 60, 20], [16.5, 60, 20], [17.5, 60, 300], [18.5, 45, 300]];
const CASES = (process.argv[4] || "base,canopy").split(",").map(n => [n, n === "base" ? "" : n === "canopy" ? "&canopy=1" : n === "all" ? "&canopy=1&trees=1" : n === "osm" ? `&trees=osm&treetiles=${encodeURIComponent(process.env.TREETILES || "/local/osm-trees/")}` : `&canopy=${n.replace("dbg", "")}`]);   // dbg2＝canopyCol に来た画素を赤・来ない地面のタイルを青／dbg3＝地面の色の絵の α
const info = {};
// lp＝点群から取った木のてっぺん（今の薄緑の木）・surf＝点群の木の円盤（kawazu の頁・SURF_PAGE と SURF の束）
for (const c of CASES) { if (c[0] === "lp") c[1] = `&trees=osm&treetiles=${encodeURIComponent(process.env.LPTREES)}`; if (c[0].startsWith("lp-")) c[1] = `&trees=osm&treetiles=${encodeURIComponent(process.env.LPBASE + c[0].slice(3) + "/")}`; if (c[0] === "surf") c[1] = `&data=${encodeURIComponent(process.env.SURF)}`; }
for (const [name, q] of CASES) {
	const PAGE = name === "surf" ? process.env.SURF_PAGE : BASE;
	const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "canopy-shot-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check"], viewport: { width: 1600, height: 1000 } });
	const page = ctx.pages()[0] ?? await ctx.newPage(); const logs = [];
	page.on("console", m => { if (/error|warn/i.test(m.type())) logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
	page.on("pageerror", e => logs.push(`[pageerror] ${e.message.slice(0, 300)}`));
	const [z0, p0, b0] = VIEWS[0];
	await page.goto(`${PAGE}?hud=0${q}#${z0}/${C[1]}/${C[0]}/${p0}t/${b0}r`);
	await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 });
	await page.waitForTimeout(15000);
	for (const [z, p, b] of VIEWS) {
		await page.evaluate(s => window.__map.jumpTo({ center: s.c, zoom: s.z, pitch: s.p, bearing: s.b }), { c: C, z, p, b });
		await page.waitForTimeout(14000);
		await page.screenshot({ path: `${OUT}/${name}-z${z}-p${p}.jpg`, type: "jpeg", quality: 88 });
	}
	info[name] = logs.slice(0, 20);
	await ctx.close();
}
writeFileSync(`${OUT}/log.json`, JSON.stringify(info, null, 1));
