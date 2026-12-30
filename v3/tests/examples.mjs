// MapLibre の公式例（apps/www/public/maplibre/examples）を、V3 の MapLibre 風の口（maplibre/）で開き、止まらずに動くかを見る。
// 外のサーバーを読むので、CI では走らせない。node tests/examples.mjs [名前の一部,…]。結果は tests/shots/examples/（絵と report.json）
// 段：0＝止まる（例外・読めない）、1＝動くが、効かない頼みか描けない層が在る、2＝全部通る。絵が本物と同じかは見ない。
import { mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

/** REAL=1＝本物の MapLibre で同じ例を撮る（見比べる元） */
const REAL = !!process.env.REAL,
	GL = "https://unpkg.com/maplibre-gl@6.11.2/dist/maplibre-gl.mjs";
const root = new URL("..", import.meta.url).pathname,
	from = new URL("../../apps/www/public/maplibre/examples/", import.meta.url),
	out = new URL(REAL ? "shots/examples-real/" : "shots/examples/", import.meta.url),
	only = process.argv[2]?.split(","),
	names = readdirSync(from)
		.filter((n) => n.endsWith(".html") && (!only || only.some((o) => n.includes(o))))
		.map((n) => n.slice(0, -5));
if (!only) rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const server = await (await createServer({ root, logLevel: "error", server: { port: 0, hmr: false } })).listen(),
	base = server.resolvedUrls.local[0],
	browser = await chromium.launch({
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
	});
const report = [];
/** 例は一文字も変えず、口の住所だけを替える。検定のための包み＝画面に出さない・作った地図を覚える */
const WRAP = `export * from "/maplibre/index.ts"; import * as m from "/maplibre/index.ts"; import { folder } from "/src/globe.ts";
window.maps = []; window.said = []; document.getElementById("boot")?.remove();
export class Map extends m.Map { constructor(o) { super({ sources: { ...folder("/demo/"), world: "/world/" }, ...o, present: false }); maps.push(this); this.on("error", (e) => said.push(e.error?.message ?? String(e.error))); this.on("load", () => { this.ok = true; }); } }`;
const REAL_WRAP = `export * from "${GL}"; import * as m from "${GL}";
window.maps = []; window.said = []; document.getElementById("boot")?.remove();
export class Map extends m.Map { constructor(o) { super(o); maps.push(this); this.on("error", (e) => said.push(e.error?.message ?? String(e.error))); this.on("load", () => { this.ok = true; }); } }`;
async function look(name) {
	const page = await browser.newPage({ viewport: { width: 640, height: 480 } }),
		thrown = [],
		lacks = [];
	page.on("pageerror", (e) => thrown.push(e.message.slice(0, 200)));
	page.on("console", (m) => /^\[maplibre\]|not supported/.test(m.text()) && lacks.push(m.text().slice(0, 200)));
	page.on("dialog", (d) => d.dismiss().catch(() => {}));
	await page.route(base + "ex/**", (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p.endsWith("wrap.js")) return r.fulfill({ contentType: "text/javascript", body: REAL ? REAL_WRAP : WRAP });
		const html = readFileSync(new URL(name + ".html", from), "utf8")
			.replace(/"\/globe\/engine\/[^"]+\/maplibre.js"/, '"/ex/wrap.js"')
			.replace("<head>", '<head><base href="/">');
		return r.fulfill({ contentType: "text/html", body: html });
	});
	const row = { name, step: 0, why: [] };
	try {
		await page.goto(`${base}ex/${name}.html`, { waitUntil: "domcontentloaded", timeout: 20000 });
		await page
			.waitForFunction(() => window.maps?.length && maps.every((m) => m.ok), null, { timeout: 25000 })
			.catch(() => thrown.push("no load event"));
		await page.waitForTimeout(1200);
		const said = await page.evaluate(() => window.said ?? []);
		row.why = [...new Set([...thrown, ...said, ...lacks])];
		row.step = thrown.length || said.length ? 0 : lacks.length ? 1 : 2;
		// 地図の絵を、画面の一番下に敷いてから撮る（目印や吹き出しも入る）
		const laid =
			REAL ||
			(await page
				.evaluate(async () => {
					for (const m of maps) {
						const c = await Promise.race([
							m.globe.snapshot({ wait: 15000, labels: true }),
							new Promise((_, no) => setTimeout(() => no(new Error("the picture never settled")), 40000)),
						]);
						c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
						m.getContainer().prepend(c);
					}
					return true;
				})
				.catch((e) => (row.why.push("no picture: " + e.message.slice(0, 160)), (row.step = 0), false)));
		if (laid) await page.screenshot({ path: new URL(name + ".jpg", out).pathname, type: "jpeg", quality: 80 });
	} catch (e) {
		row.why.push(e.message.slice(0, 200));
	}
	await page.close();
	report.push(row);
	console.log(row.step, name, row.why.join(" | ").slice(0, 220));
}
const queue = [...names];
await Promise.all(
	Array.from({ length: 4 }, async () => {
		while (queue.length) await look(queue.shift());
	}),
);
report.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL("report.json", out), JSON.stringify(report, null, "\t"));
console.log(`${report.length} examples: ${[0, 1, 2].map((k) => `step ${k} = ${report.filter((r) => r.step === k).length}`).join(", ")}`);
await browser.close();
await server.close();
