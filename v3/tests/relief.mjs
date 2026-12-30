// 別の標高データ（?dem=）を、本物の頁と WebGPU で：作り物の山を、XYZ・PMTiles・quantized-mesh で。node tests/relief.mjs（npm run demo の後に）。絵は tests/shots/
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer } from "vite";
import { encodeQuantizedMesh } from "../../packages/ortho-core/src/qmesh.ts";
import { png, pmtiles } from "./make-tiles.mjs";
import { chromium } from "playwright";
const out = new URL("./shots/", import.meta.url);
mkdirSync(out, { recursive: true });
const server = await (
		await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } })
	).listen(),
	browser = await chromium.launch({
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
	});
const lonOf = (x) => x * 360 - 180,
	latOf = (y) => (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI,
	IN = [139.6, 35.55, 139.9, 35.8],
	inside = (lon, lat) => lon > IN[0] && lon < IN[2] && lat > IN[1] && lat < IN[3];
const hill = (lon, lat) => 900 + 700 * Math.sin(lon * 60) * Math.cos(lat * 70),
	rgb = (h) => {
		const v = Math.round((h + 32768) * 256);
		return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
	};
const tile = (z, x, y) =>
	png((a, b) => {
		const lon = lonOf((x + a / 256) / 2 ** z),
			lat = latOf((y + b / 256) / 2 ** z);
		return inside(lon, lat) ? rgb(hill(lon, lat)) : [0, 0, 0, 0];
	});
function terrain(z, x, y) {
	const d = 180 / 2 ** z,
		n = 40,
		verts = [],
		tris = [];
	for (let r = 0; r <= n; r++)
		for (let c = 0; c <= n; c++)
			verts.push([Math.round((c / n) * 32767), Math.round((r / n) * 32767), hill(-180 + (x + c / n) * d, -90 + (y + r / n) * d)]);
	for (let r = 0; r < n; r++)
		for (let c = 0; c < n; c++) {
			const a = r * (n + 1) + c;
			tris.push([a, a + 1, a + n + 1], [a + 1, a + n + 2, a + n + 1]);
		}
	return Buffer.from(encodeQuantizedMesh({ verts, tris, minH: 0, maxH: 2000, wrap: true }));
}
const cover = (z, wide) => {
	const n = 2 ** z,
		d = 180 / n,
		my = (lat) => 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
	return wide
		? {
				startX: Math.floor((IN[0] + 180) / d),
				endX: Math.floor((IN[2] + 180) / d),
				startY: Math.floor((IN[1] + 90) / d),
				endY: Math.floor((IN[3] + 90) / d),
			}
		: {
				x0: Math.floor((IN[0] / 360 + 0.5) * n),
				x1: Math.floor((IN[2] / 360 + 0.5) * n),
				y0: Math.floor(my(IN[3]) * n),
				y1: Math.floor(my(IN[1]) * n),
			};
};
let failed = 0;
const only = process.argv[2]?.split(","),
	step = async (name, f) => {
		if (only && !only.includes(name)) return;
		const t = Date.now();
		try {
			await f();
			console.log(name.padEnd(12), "ok", Date.now() - t, "ms");
		} catch (e) {
			failed++;
			console.log(name.padEnd(12), "FAILED", e.message);
		}
	};
try {
	const base = server.resolvedUrls.local[0],
		context = await browser.newContext({ viewport: { width: 960, height: 640 } });
	let asked = [];
	await context.route(/^[^?]*\/relief\.html/, (r) =>
		r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><base href="/"><div id="globe" style="width:960px;height:640px"></div><script type="module">
		import { createGlobe, folder } from "/src/globe.ts"; import { fromQuery } from "/drop/relief.ts"; const q = new URLSearchParams(location.search); window.errors = [];
		window.globe = await createGlobe({ target: document.getElementById("globe"), sources: { ...folder("/demo/"), world: "/world/", relief: q.get("dem") ? fromQuery(q, location.href, new URL("/drop/egm96.bin", location.href).href) : null }, light: false, lang: "en", present: false, pixelRatio: 1 }); globe.on("error", e => errors.push(e));
		window.look = async v => { for (let i = 0; i < 2; i++) { globe.jumpTo(v); window.last = await globe.snapshot({ labels: false }); } }; window.up = true;</script>`,
		}),
	);
	await context.route(/^[^?]*\/hills\//, (r) => {
		const [, z, x, y, ext] = new URL(r.request().url()).pathname.match(/hills\/(\d+)\/(\d+)\/(\d+)\.(\w+)/) ?? [];
		asked.push(z);
		if (!z)
			return r.fulfill({
				json: {
					format: "quantized-mesh-1.0",
					tiles: ["{z}/{x}/{y}.terrain"],
					attribution: "Hills",
					available: Array.from({ length: 13 }, (_, k) => [cover(k, true)]),
				},
			});
		if (ext === "terrain") return r.fulfill({ body: terrain(+z, +x, +y) });
		const c = cover(+z);
		return x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1 ? r.fulfill({ status: 404 }) : r.fulfill({ body: tile(+z, +x, +y) });
	});
	const archive = () => {
		const l = [];
		for (let z = 8; z <= 11; z++) {
			const c = cover(z);
			for (let x = c.x0; x <= c.x1; x++) for (let y = c.y0; y <= c.y1; y++) l.push({ z, x, y, data: tile(z, x, y) });
		}
		return l;
	};
	const run = async (query, f) => {
		asked = [];
		const page = await context.newPage();
		page.on("console", (m) => {
			if (m.type() === "error") console.log("  page:", m.text().slice(0, 300));
		});
		page.on("pageerror", (e) => {
			failed++;
			console.log("  page error:", e.message);
		});
		try {
			await page.goto(base + "relief.html?" + query);
			await page.waitForFunction(() => window.up, null, { timeout: 15000 });
			await f(page);
		} finally {
			await page.close();
		}
	};
	const heights = (page, zoom, l) =>
		page.evaluate(
			async ([zoom, l]) => {
				await look({ lon: 139.75, lat: 35.68, zoom, pitch: 0, bearing: 0 });
				return l.map((p) => globe.heightAt(p));
			},
			[zoom, l],
		);
	const spots = [
			[139.75, 35.68],
			[139.7499, 35.6799],
			[139.72, 35.66],
			[139.78, 35.7],
			[139.7667, 35.6812],
		],
		shot = (page, name) =>
			page
				.evaluate(async () => {
					const b = (await last.convertToBlob?.()) ?? (await new Promise((r) => last.toBlob(r)));
					return Array.from(new Uint8Array(await b.arrayBuffer()));
				})
				.then(async (b) => (await import("node:fs")).writeFileSync(new URL(name + ".png", out), Buffer.from(b)));
	const match = async (page, off = () => 0) => {
		for (const [zoom, e] of [
			[10.5, 130],
			[14, 6],
		]) {
			const l = zoom > 12 ? spots.slice(0, 2) : spots,
				h = await heights(page, zoom, l);
			l.forEach((p, i) =>
				assert.ok(Math.abs(h[i] - hill(...p) + off(...p)) < e, `zoom ${zoom} ${p}: ${h[i]} / ${hill(...p) - off(...p)}`),
			);
		}
	};
	await step("xyz", () =>
		run("dem=/hills/{z}/{x}/{y}.png&demmax=12", async (page) => {
			await match(page);
			assert.ok(Math.max(...asked) <= 12);
			await page.evaluate(() => look({ lon: 139.75, lat: 35.68, zoom: 11.5, pitch: 60, bearing: 20 }));
			await shot(page, "relief");
		}),
	);
	// 範囲の外は、いつもの標高と同じ（読み終えた段が違うと値も違う＝どちらも開いた直後に見る）
	await step("outside", async () => {
		const l = [
				[139.95, 35.68],
				[139.5, 35.7],
				[139.4, 35.6],
				[139.75, 35.9],
			],
			got = [];
		for (const q of ["dem=/hills/{z}/{x}/{y}.png&demmax=12", ""]) await run(q, async (page) => got.push(await heights(page, 9.5, l)));
		got[0].forEach((h, i) => assert.ok(Math.abs(h - got[1][i]) < 0.1, `${l[i]}: ${h} / ${got[1][i]}`));
	});
	await step("pmtiles", async () => {
		const body = Buffer.from(await pmtiles(archive(), 2));
		await context.route(/^[^?]*\/hills.pmtiles/, (r) => {
			const [, a, b] = r
				.request()
				.headers()
				.range.match(/bytes=(\d+)-(\d+)/);
			return r.fulfill({ status: 206, body: body.subarray(+a, Math.min(body.length, +b + 1)) });
		});
		await run("dem=/hills.pmtiles", (page) => match(page));
	});
	await step("mesh", () =>
		run("dem=/hills/layer.json&demheights=orthometric", async (page) => {
			await match(page);
			assert.ok(await page.evaluate(() => globe.attribution.some((c) => c.text === "Hills")));
		}),
	);
	await step("ellipsoid", () => run("dem=/hills/layer.json", (page) => match(page, () => 36.7)));
	await step("broken", () =>
		run("dem=/none/layer.json", async (page) => {
			await page.waitForTimeout(300);
			assert.match(await page.evaluate(() => errors.join()), /elevation/);
			assert.equal(typeof (await heights(page, 10.5, [[139.75, 35.68]]))[0], "number");
		}),
	);
} catch (e) {
	failed++;
	console.log("FAILED", e.message);
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
