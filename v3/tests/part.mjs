// ほかの頁の部品としての V3：見本の頁（part/example）を、開発のサーバーと、別のパスへ組み立てた物の両方で開く。node tests/part.mjs
import assert from "node:assert/strict";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as http } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import { build, createServer } from "vite";

const root = new URL("..", import.meta.url).pathname,
	config = join(root, "part/example/vite.config.mjs"),
	out = mkdtempSync(join(tmpdir(), "v3-part-")),
	BASE = "/part-example/",
	TYPE = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp" };
mkdirSync(new URL("shots/", import.meta.url), { recursive: true });
/** /part-example/＝組み立てた頁・/demo/＝試しの束。/sky/ などの V3 自身の置き場は、わざと出さない */
const files = (path) =>
	path.startsWith("/demo/")
		? join(root, "public", path)
		: path.startsWith(BASE)
			? join(out, path.slice(BASE.length) || "index.html")
			: null;
const serve = (find) =>
	new Promise((ok) => {
		const s = http((q, r) => {
			const file = find(decodeURIComponent(new URL(q.url, "http://a").pathname));
			if (!file || !existsSync(file) || !statSync(file).isFile())
				return void r.writeHead(404, { "access-control-allow-origin": "*" }).end();
			const size = statSync(file).size,
				m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? ""),
				from = m ? +m[1] : 0,
				to = m?.[2] ? Math.min(+m[2], size - 1) : size - 1;
			r.writeHead(m ? 206 : 200, {
				"access-control-allow-origin": "*",
				"content-type": TYPE[extname(file)] ?? "application/octet-stream",
				"content-length": to - from + 1,
				...(m && { "content-range": `bytes ${from}-${to}/${size}` }),
			});
			createReadStream(file, { start: from, end: to }).pipe(r);
		}).listen(0, () => ok(s));
	});
let failed = 0;
const step = async (name, fn) => {
	const t = Date.now();
	try {
		await fn();
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message);
	}
};
const site = await serve(files),
	port = site.address().port,
	dev = await (await createServer({ configFile: config, logLevel: "error", server: { port: 0 } })).listen(),
	browser = await chromium.launch({
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
	});
/** 頁を開き、地図・V3 が配る物・足した点・札の言葉が在るのを見る */
const look = async (url, name) => {
	const page = await browser.newPage({ viewport: { width: 900, height: 600 } }),
		bad = [];
	page.on("pageerror", (e) => bad.push(e.message));
	page.on("response", (r) => r.status() >= 400 && !/favicon/.test(r.url()) && bad.push(`${r.status()} ${r.url()}`));
	try {
		await page.goto(`${url}?test&src=http://localhost:${port}/demo#15/35.681/139.767`);
		await page.waitForFunction(() => window.globe && window.words, null, { timeout: 60000 });
		const got = await page.evaluate(async () => {
			await globe.ready();
			const c = await globe.snapshot(),
				g = new OffscreenCanvas(c.width, c.height).getContext("2d");
			g.drawImage(c, 0, 0);
			const p = globe.project([139.767, 35.681]),
				k = c.width / innerWidth;
			return {
				view: globe.view,
				dot: [...g.getImageData(p[0] * k, p[1] * k, 1, 1).data],
				names: Object.keys(await globe.names()).length,
				word: words("Each file is limited to 200MB"),
				credit: document.querySelector("#credit").textContent.length,
				scale: getComputedStyle(document.querySelector("#scale")).position,
				png: await (async () => {
					const b = await new Promise((ok) => (c.toBlob ? c.toBlob(ok) : c.convertToBlob().then(ok)));
					return btoa(new Uint8Array(await b.arrayBuffer()).reduce((s, x) => s + String.fromCharCode(x), ""));
				})(),
			};
		});
		writeFileSync(new URL(`shots/part-${name}.png`, import.meta.url), Buffer.from(got.png, "base64"));
		assert.equal(Math.round(got.view.zoom), 15, "the view comes from the hash");
		assert.ok(got.dot[0] > 180 && got.dot[1] < 90, `the added point is red: ${got.dot}`);
		assert.ok(got.names > 10, "names of the worlds");
		assert.notEqual(got.word, "Each file is limited to 200MB", "the words of the tools are read");
		assert.ok(got.credit > 5, "credit");
		assert.equal(got.scale, "fixed", "the style sheet is there");
		// 引くと、空の絵と、粗い世界の地名も、V3 の置き場から来る
		await page.evaluate(async () => {
			globe.jumpTo({ lon: 139, lat: 36, zoom: 2.6 });
			await globe.ready();
		});
		assert.deepEqual(bad, [], "nothing is missing");
	} finally {
		await page.close();
	}
};
try {
	await step("dev", () => look(dev.resolvedUrls.local[0], "dev"));
	await step("build", async () => {
		await build({ configFile: config, logLevel: "error", build: { outDir: out, emptyOutDir: true } });
		assert.deepEqual(readdirSync(join(out, "v3")).sort(), ["japan", "kit.json", "sky", "words", "world"]);
		await look(`http://localhost:${port}${BASE}`, "build");
	});
} finally {
	await browser.close();
	await dev.close();
	site.close();
	rmSync(out, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
