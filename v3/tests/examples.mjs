// MapLibre の公式例（apps/www/public/maplibre/examples）を、V3 の MapLibre 風の口（maplibre/）で開き、止まらずに動くかを見る。
// 外のサーバーを読むので、CI では走らせない。node tests/examples.mjs [名前の一部,…]。結果は tests/shots/examples/（絵と report.json）
// 段：0＝止まる（例外・読めない）、1＝動くが、効かない頼みか描けない層が在る、2＝全部通る。絵が本物と同じかは見ない。
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = new URL("..", import.meta.url).pathname,
	from = new URL("../../apps/www/public/maplibre/examples/", import.meta.url),
	out = new URL("shots/examples/", import.meta.url),
	only = process.argv[2]?.split(","),
	names = readdirSync(from)
		.filter((n) => n.endsWith(".html") && (!only || only.some((o) => n.includes(o))))
		.map((n) => n.slice(0, -5));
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
window.maps = []; window.said = [];
export class Map extends m.Map { constructor(o) { super({ sources: { ...folder("/demo/"), world: "/world/" }, ...o, present: false }); maps.push(this); this.on("error", (e) => said.push(e.error?.message ?? String(e.error))); this.on("load", () => { this.ok = true; }); } }`;
async function look(name) {
	const page = await browser.newPage({ viewport: { width: 640, height: 480 } }),
		thrown = [],
		lacks = [];
	page.on("pageerror", (e) => thrown.push(e.message.slice(0, 200)));
	page.on("console", (m) => /^\[maplibre\]|not supported/.test(m.text()) && lacks.push(m.text().slice(0, 200)));
	page.on("dialog", (d) => d.dismiss().catch(() => {}));
	await page.route(base + "ex/**", (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p.endsWith("wrap.js")) return r.fulfill({ contentType: "text/javascript", body: WRAP });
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
		const png = await page
			.evaluate(async () => {
				const c = await Promise.race([
						maps[0].globe.snapshot(),
						new Promise((_, no) => setTimeout(() => no(new Error("snapshot")), 8000)),
					]),
					b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.8));
				return btoa(new Uint8Array(await b.arrayBuffer()).reduce((s, x) => s + String.fromCharCode(x), ""));
			})
			.catch(() => null);
		if (png) writeFileSync(new URL(name + ".jpg", out), Buffer.from(png, "base64"));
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
