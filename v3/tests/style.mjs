// 外の地図の style（?style=）を、本物の頁と WebGPU で：作り物の街のベクトルタイルと style.json で。node tests/style.mjs（npm run demo の後に）。絵は tests/shots/
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { GeoJSONVT } from "@maplibre/geojson-vt";
import { fromGeojsonVt } from "@maplibre/vt-pbf";
import { createServer } from "vite";
import { png } from "./make-tiles.mjs";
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
const f = (type, coordinates, properties = {}) => ({ type: "Feature", properties, geometry: { type, coordinates } }),
	box = (w, s, e, n, p) =>
		f(
			"Polygon",
			[
				[
					[w, s],
					[e, s],
					[e, n],
					[w, n],
					[w, s],
				],
			],
			p,
		),
	fc = (features) => ({ type: "FeatureCollection", features });
const roads = [];
for (let i = -6; i <= 6; i++) {
	const major = i % 3 === 0;
	roads.push(
		f(
			"LineString",
			[
				[139.6, 35.68 + i * 0.01],
				[139.9, 35.68 + i * 0.01],
			],
			{ class: major ? "major" : "minor", name: major ? `Avenue ${i + 7}` : "" },
		),
		f(
			"LineString",
			[
				[139.75 + i * 0.012, 35.58],
				[139.75 + i * 0.012, 35.78],
			],
			{ class: major ? "major" : "minor", name: major ? `大通り${i + 7}` : "" },
		),
	);
}
const CITY = {
	water: fc([box(139.76, 35.6, 139.88, 35.645)]),
	park: fc([box(139.7, 35.695, 139.735, 35.72)]),
	road: fc(roads),
	place: fc([
		f("Point", [139.75, 35.685], { "name:latin": "Tokyo", "name:nonlatin": "東京", class: "city" }),
		f("Point", [139.7, 35.66], { "name:latin": "Shibuya", "name:nonlatin": "渋谷", class: "town" }),
	]),
	poi: fc([f("Point", [139.72, 35.71], { icon: "star", name: "Central Park" })]),
};
const index = Object.fromEntries(
	Object.entries(CITY).map(([k, d]) => [k, new GeoJSONVT(d, { maxZoom: 14, indexMaxZoom: 5, buffer: 64, extent: 4096 })]),
);
const mvt = (z, x, y) => {
	const l = Object.fromEntries(
		Object.entries(index).flatMap(([k, i]) => {
			const t = i.getTile(z, x, y);
			return t ? [[k, t]] : [];
		}),
	);
	return Object.keys(l).length ? Buffer.from(fromGeojsonVt(l, { version: 2, extent: 4096 })) : null;
};
const text = {
	"text-field": "{name:latin}\n{name:nonlatin}",
	"text-font": ["Noto Sans Bold"],
	"text-size": {
		stops: [
			[8, 14],
			[14, 22],
		],
	},
};
const STYLE = {
	version: 8,
	name: "City",
	center: [139.75, 35.68],
	zoom: 11,
	sprite: "sprite/s",
	sources: {
		v: { type: "vector", url: "tiles.json" },
		extra: { type: "geojson", attribution: "Extra", data: fc([box(139.8, 35.7, 139.84, 35.73, { h: 2 })]) },
		r: { type: "raster", tiles: ["r/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 14, bounds: [139.62, 35.7, 139.66, 35.74] },
	},
	layers: [
		{ id: "bg", type: "background", paint: { "background-color": "#f4efe6" } },
		{ id: "park", type: "fill", source: "v", "source-layer": "park", paint: { "fill-color": "#9fd38a" } },
		{
			id: "water",
			type: "fill",
			source: "v",
			"source-layer": "water",
			paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 5, "#000", 8, "#3377cc"] },
		},
		{ id: "photo", type: "raster", source: "r" },
		{
			id: "casing",
			type: "line",
			source: "v",
			"source-layer": "road",
			filter: ["==", "class", "major"],
			layout: { "line-cap": "round", "line-join": "round" },
			paint: {
				"line-color": "#c06020",
				"line-gap-width": {
					base: 1.4,
					stops: [
						[8, 1],
						[14, 10],
					],
				},
				"line-width": 1.5,
			},
		},
		{
			id: "major",
			type: "line",
			source: "v",
			"source-layer": "road",
			filter: ["all", ["==", "$type", "LineString"], ["in", "class", "major"]],
			paint: {
				"line-color": "#ffd24d",
				"line-width": {
					base: 1.4,
					stops: [
						[8, 1],
						[14, 10],
					],
				},
			},
		},
		{
			id: "minor",
			type: "line",
			source: "v",
			"source-layer": "road",
			minzoom: 11,
			filter: ["==", ["get", "class"], "minor"],
			paint: { "line-color": "#8899aa", "line-width": 1.5, "line-dasharray": [3, 2] },
		},
		{
			id: "extra",
			type: "fill",
			source: "extra",
			filter: [">", ["get", "h"], 1],
			paint: { "fill-color": "#cc33aa", "fill-opacity": 0.5 },
		},
		{
			id: "dot",
			type: "circle",
			source: "v",
			"source-layer": "place",
			paint: { "circle-radius": 5, "circle-color": "#112244", "circle-stroke-width": 2, "circle-stroke-color": "#fff" },
		},
		{ id: "relief", type: "hillshade", source: "none" },
		{ id: "odd", type: "fill", source: "v", "source-layer": "park", paint: { "fill-color": ["nope", 1] } },
		{ id: "hidden", type: "fill", source: "v", "source-layer": "road", layout: { visibility: "none" } },
		{
			id: "street",
			type: "symbol",
			source: "v",
			"source-layer": "road",
			filter: ["==", "class", "major"],
			layout: { "symbol-placement": "line", "text-field": "{name}", "text-size": 12 },
			paint: { "text-color": "#553300", "text-halo-color": "#fff", "text-halo-width": 1 },
		},
		{
			id: "poi",
			type: "symbol",
			source: "v",
			"source-layer": "poi",
			layout: {
				"icon-image": "{icon}",
				"text-field": ["get", "name"],
				"text-size": 11,
				"text-anchor": "top",
				"text-offset": [0, 0.8],
			},
			paint: { "text-color": "#226622", "text-halo-color": "#fff", "text-halo-width": 1 },
		},
		{
			id: "city",
			type: "symbol",
			source: "v",
			"source-layer": "place",
			layout: { ...text, "text-anchor": "bottom", "text-offset": [0, -0.5] },
			paint: { "text-color": "#7a1020", "text-halo-color": "rgba(255,255,255,.9)", "text-halo-width": 1.5 },
		},
	],
};
let failed = 0;
const only = process.argv[2]?.split(","),
	step = async (name, run) => {
		if (only && !only.includes(name)) return;
		const t = Date.now();
		try {
			await run();
			console.log(name.padEnd(12), "ok", Date.now() - t, "ms");
		} catch (e) {
			failed++;
			console.log(name.padEnd(12), "FAILED", e.message);
		}
	};
try {
	const base = server.resolvedUrls.local[0],
		page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (m.type() === "error") console.log("  page:", m.text().slice(0, 300));
	});
	let style = STYLE;
	const star = png(
		(x, y) =>
			Math.hypot(x - 16, y - 16) < 14
				? [230, 120, 0, 255]
				: x < 32
					? [0, 0, 0, 0]
					: [0, 0, 0, Math.max(0, Math.min(255, 192 + 32 * (10 - Math.hypot(x - 48, y - 16))))],
		64,
	);
	await page.route(/^[^?]*\/st\//, (r) => {
		const p = new URL(r.request().url()).pathname.split("/st/")[1],
			[, k, z, x, y] = p.match(/^(\w)\/(\d+)\/(\d+)\/(\d+)\./) ?? [];
		if (p === "style.json") return r.fulfill({ json: style });
		if (p === "tiles.json")
			return r.fulfill({
				json: {
					tiles: ["v/{z}/{x}/{y}.pbf"],
					minzoom: 0,
					maxzoom: 14,
					attribution: '<a href="https://example.com">&copy; City</a>',
				},
			});
		if (/^sprite\/s(@2x)?\.json$/.test(p))
			return r.fulfill({
				json: {
					star: { x: 0, y: 0, width: 32, height: 32, pixelRatio: 2 },
					pin: { x: 32, y: 0, width: 32, height: 32, pixelRatio: 2, sdf: true },
				},
			});
		if (/^sprite\/s(@2x)?\.png$/.test(p)) return r.fulfill({ contentType: "image/png", body: star });
		if (k === "r")
			return r.fulfill({
				contentType: "image/png",
				body: png((a, b) => {
					const n = 2 ** z,
						lon = ((+x + a / 256) / n - 0.5) * 360,
						lat = (Math.atan(Math.sinh((0.5 - (+y + b / 256) / n) * 2 * Math.PI)) * 180) / Math.PI;
					return lon > 139.62 && lon < 139.66 && lat > 35.7 && lat < 35.74 ? [20, 200, 200, 255] : [0, 0, 0, 0];
				}),
			});
		const b = k === "v" && mvt(+z, +x, +y);
		return b ? r.fulfill({ body: b }) : r.fulfill({ status: 404 });
	});
	await page.route(/^[^?]*\/style\.html/, (r) =>
		r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><base href="/"><div id="globe" style="width:960px;height:640px"></div><script type="module">
		import { createGlobe, folder } from "/src/globe.ts"; import { fromStyle } from "/drop/style.ts"; window.errors = [];
		window.globe = await createGlobe({ target: document.getElementById("globe"), sources: { ...folder("/demo/"), world: "/world/" }, light: false, lang: "en", present: false, pixelRatio: 1 }); globe.on("error", e => errors.push(e));
		window.load = async () => { window.got = await fromStyle("/st/style.json", location.href); globe.setMercator(got.tiles); return { skipped: got.skipped, view: got.view, credit: got.tiles.credit, covers: got.tiles.sheet.covers }; };
		window.look = async (v, labels = false) => { globe.jumpTo({ lon: 139.75, lat: 35.68, pitch: 0, bearing: 0, ...v }); window.last = await globe.snapshot({ labels }); };
		window.at = (lon, lat) => { const [x, y] = globe.project([lon, lat]); return [...last.getContext("2d").getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3); }; window.up = true;</script>`,
		}),
	);
	await page.goto(base + "style.html");
	await page.waitForFunction(() => window.up, null, { timeout: 40000 });
	const near = (a, b, e = 14) => a.every((v, i) => Math.abs(v - b[i]) <= e),
		at = (lon, lat) => page.evaluate((p) => at(...p), [lon, lat]),
		shot = async (name) =>
			writeFileSync(
				new URL(name + ".png", out),
				Buffer.from(
					await page.evaluate(async () => {
						const b = await new Promise((r) => last.toBlob(r));
						return Array.from(new Uint8Array(await b.arrayBuffer()));
					}),
				),
			);
	await step("open", async () => {
		const o = await page.evaluate(() => load());
		console.log("  ", JSON.stringify(o));
		assert.deepEqual(
			o.skipped.map((s) => s.id),
			["relief", "odd"],
		);
		assert.equal(o.credit, "© City · Extra");
		assert.ok(o.covers);
		assert.ok(Math.abs(o.view.zoom - 12.3) < 0.01);
		assert.ok(await page.evaluate(() => globe.attribution.some((c) => c.text.includes("© City"))));
	});
	await step("colors", async () => {
		for (const zoom of [11, 12.3, 13.4]) {
			await page.evaluate((z) => look({ zoom: z }), zoom);
			await shot("style-" + zoom);
			for (const [name, p, c] of [
				["ground", [139.745, 35.665], [244, 239, 230]],
				["water", [139.782, 35.642], [51, 119, 204]],
				["park", [139.733, 35.698], [159, 211, 138]],
				["major road", [139.76, 35.68], [255, 210, 77]],
			]) {
				if (name === "major road" && zoom < 12) continue;
				const got = await at(...p);
				assert.ok(near(got, c), `${name} at ${zoom}: ${got}`);
			}
		}
		await page.evaluate(() => look({ lon: 139.82, lat: 35.715, zoom: 13 }));
		assert.ok(near(await at(139.828, 35.716), [224, 145, 200]), "geojson " + (await at(139.828, 35.716)));
		await page.evaluate(() => look({ lon: 139.64, lat: 35.72, zoom: 12.5 }));
		assert.ok(near(await at(139.641, 35.721), [20, 200, 200]), "raster " + (await at(139.641, 35.721)));
	});
	await step("words", async () => {
		await page.evaluate(() => look({ zoom: 12.8 }, true));
		await shot("style-words");
		const w = await page.evaluate(() => globe.labels.boxes.length);
		assert.ok(w > 5, String(w));
	});
	await step("tilt", async () => {
		await page.evaluate(() => look({ zoom: 13.5, pitch: 60, bearing: 30 }, true));
		await shot("style-tilt");
	});
	await step("buildings", async () => {
		// 立体の層が無い style は V3 の建物も出さない。在れば出す
		const count = () =>
			page.evaluate(async () => {
				await load();
				await look({ zoom: 16, pitch: 45 }, true);
				return [globe.picked.buildings.length, globe.picked.trees.length, globe.picked.streets.length];
			});
		assert.deepEqual((await count()).slice(0, 2), [0, 0]);
		style = { ...STYLE, layers: [...STYLE.layers, { id: "b3", type: "fill-extrusion", source: "v", "source-layer": "building" }] };
		const [b] = await count();
		style = STYLE;
		assert.ok(b > 0, String(b));
		await shot("style-buildings");
	});
	await step("shading", async () => {
		// 陰影・標高の色・混み具合・色を塗り替えるアイコン・線の模様と色の移り変わり
		const cloud = fc([
				...Array.from({ length: 60 }, (_, i) =>
					f("Point", [139.72 + 0.004 * Math.cos(i), 35.68 + 0.004 * Math.sin(i * 1.7)], { w: 1 }),
				),
				f("Point", [139.8, 35.72], { w: 0.2 }),
			]),
			dem = { type: "raster-dem", tiles: ["none/{z}/{x}/{y}.png"] };
		style = {
			...STYLE,
			sources: {
				...STYLE.sources,
				dem,
				cloud: { type: "geojson", data: cloud },
				way: {
					type: "geojson",
					lineMetrics: true,
					data: fc([
						f("LineString", [
							[139.72, 35.66],
							[139.75, 35.66],
							[139.78, 35.67],
						]),
					]),
				},
			},
			layers: [
				STYLE.layers[0],
				{
					id: "tint",
					type: "color-relief",
					source: "dem",
					paint: {
						"color-relief-color": ["interpolate", ["linear"], ["elevation"], 0, "#f4efe6", 1000, "#a0c080", 3000, "#b07040"],
					},
				},
				{ id: "relief", type: "hillshade", source: "dem" },
				STYLE.layers[2],
				{ id: "heat", type: "heatmap", source: "cloud", paint: { "heatmap-weight": ["get", "w"], "heatmap-radius": 30 } },
				{
					id: "stars",
					type: "line",
					source: "way",
					layout: {},
					paint: { "line-pattern": "star", "line-width": 16, "line-offset": 0 },
				},
				{ id: "fade", type: "line", source: "v", "source-layer": "none", paint: { "line-color": "#000" } },
				{
					id: "grade",
					type: "line",
					source: "way",
					paint: { "line-width": 5, "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, "blue", 1, "red"] },
				},
				{
					id: "pin",
					type: "symbol",
					source: "v",
					"source-layer": "poi",
					layout: { "icon-image": "pin", "icon-size": 2 },
					paint: { "icon-color": "#d01060", "icon-halo-color": "#fff", "icon-halo-width": 2 },
				},
			],
		};
		const o = await page.evaluate(() => load());
		assert.deepEqual(o.skipped, []);
		await page.evaluate(() => look({ zoom: 12.3 }, true));
		await shot("style-shading");
		const mid = await at(139.72, 35.681),
			edge = await at(139.67, 35.7);
		assert.ok(mid[0] > mid[2] + 80, `hot ${mid}`);
		assert.ok(near(edge, [244, 239, 230], 30), `plain ${edge}`);
		const pin = await at(139.72, 35.71);
		assert.ok(near(pin, [208, 16, 96], 20), `pin ${pin}`);
		const [a, b] = [await at(139.7215, 35.66), await at(139.778, 35.6693)];
		assert.ok(a[2] > a[0] + 60 && b[0] > b[2] + 60, `gradient ${a} ${b}`);
		await page.evaluate(() => look({ lon: 138.73, lat: 35.36, zoom: 10.5 }));
		await shot("style-relief");
		const [l, r] = [await at(138.69, 35.4), await at(138.77, 35.32)];
		assert.ok(l.reduce((x, y) => x + y) > r.reduce((x, y) => x + y) + 40, `light from the north-west ${l} ${r}`);
		style = STYLE;
	});
	await step("night", async () => {
		await page.evaluate(async () => {
			await load();
			globe.setLight(true);
			globe.setTime(Date.UTC(2026, 11, 29, 14));
			await look({ zoom: 12.8 }, true);
		});
		await shot("style-night");
		await page.evaluate(() => globe.setLight(false));
	});
	await step("off", async () => {
		await page.evaluate(() => {
			globe.setMercator(null);
			return look({ zoom: 12.3 });
		});
		assert.ok(!near(await at(139.782, 35.642), [51, 119, 204], 6));
		assert.ok(await page.evaluate(() => !globe.picked.ground.some((t) => t.words)));
	});
	assert.deepEqual(await page.evaluate(() => errors), []);
	// MapLibre 風の口（maplibre/）に、同じ style を URL で渡す
	await page.route(/^[^?]*\/map\.html/, (r) =>
		r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><base href="/"><style>body{margin:0}#map{width:960px;height:640px}</style><div id="map"></div><script type="module">
		import * as maplibregl from "/maplibre/index.ts"; import { folder } from "/src/globe.ts"; window.errors = []; window.seen = [];
		const map = window.map = new maplibregl.Map({ container: "map", style: "/st/style.json", present: false, sources: { ...folder("/demo/"), world: "/world/" }, lang: "ja" });
		map.on("error", (e) => errors.push(e.error.message)); for (const t of ["load", "style.load"]) map.on(t, () => seen.push(t));
		window.look = async () => { await globe().ready(); window.last = await globe().snapshot(); }; const globe = () => map.globe;
		window.at = (lng, lat) => { const p = map.project([lng, lat]); return [...last.getContext("2d").getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data].slice(0, 3); };
	</script>`,
		}),
	);
	await step("map", async () => {
		style = STYLE;
		await page.goto(base + "map.html");
		await page.waitForFunction(() => window.seen?.includes("load"), null, { timeout: 40000 });
		await page.evaluate(() => look());
		const c = await page.evaluate(() => [map.getCenter().lng, map.getCenter().lat, map.getZoom()]);
		assert.ok(Math.abs(c[0] - STYLE.center[0]) < 1e-6 && Math.abs(c[2] - STYLE.zoom) < 0.01, `the style's own view: ${c}`);
		await page.evaluate(() => (map.jumpTo({ center: [139.75, 35.68], zoom: 11 }), look()));
		assert.ok(near(await at(139.745, 35.665), [244, 239, 230]), "ground");
		assert.ok(near(await at(139.782, 35.642), [51, 119, 204]), "water");
	});
	await step("map-edit", async () => {
		// 敷いた層の色を変える・隠す・GeoJSON を上へ足す・タイルの源を足す
		const n = await page.evaluate(async () => {
			map.setPaintProperty("water", "fill-color", "#cc2020");
			map.setLayoutProperty("park", "visibility", "none");
			const f = (w, s, e, n) => ({
				type: "Feature",
				properties: {},
				geometry: {
					type: "Polygon",
					coordinates: [
						[
							[w, s],
							[e, s],
							[e, n],
							[w, n],
							[w, s],
						],
					],
				},
			});
			map.addSource("mine", { type: "geojson", data: f(139.742, 35.662, 139.748, 35.668) });
			map.addLayer({ id: "mine", type: "fill", source: "mine", paint: { "fill-color": "#20cc20" } }, "city");
			await new Promise((r) => setTimeout(r, 50));
			await look();
			return [map.getStyle().layers.length, !!map.getLayer("water"), map.getPaintProperty("water", "fill-color")];
		});
		assert.deepEqual(n, [STYLE.layers.length + 1, true, "#cc2020"]);
		await page.waitForFunction(async () => (await look(), at(139.782, 35.642)[0] > 180), null, { timeout: 15000 });
		assert.ok(near(await at(139.733, 35.698), [244, 239, 230]), "the park is hidden: " + (await at(139.733, 35.698)));
		assert.equal(await page.evaluate(() => map.queryRenderedFeatures(map.project([139.745, 35.665]), { layers: ["mine"] }).length), 1);
		const why = await page.evaluate(() => {
			try {
				map.addLayer({ id: "x", type: "fill", source: "v", "source-layer": "park" }, "nowhere");
				return "";
			} catch (e) {
				return e.message;
			}
		});
		assert.match(why, /non-existing layer/);
	});
	await step("map-raster", async () => {
		// 物の style に、画像のタイルだけ
		await page.evaluate(async () => {
			map.setStyle({
				version: 8,
				sources: { r: { type: "raster", tiles: [location.origin + "/st/r/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 14 } },
				layers: [{ id: "photo", type: "raster", source: "r" }],
			});
			await map.once("style.load");
			map.jumpTo({ center: [139.64, 35.72], zoom: 11.5 });
			await look();
		});
		assert.ok(near(await at(139.641, 35.721), [20, 200, 200]), "raster " + (await at(139.641, 35.721)));
		assert.equal(await page.evaluate(() => map.getLayer("mine")), undefined);
		// style を外すと V3 の地図に戻る
		await page.evaluate(async () => {
			map.setStyle(null);
			await map.once("style.load");
			await look();
		});
		assert.ok(!near(await at(139.641, 35.721), [20, 200, 200]));
		assert.deepEqual(await page.evaluate(() => errors), []);
	});
} catch (e) {
	failed++;
	console.log("FAILED", e.message);
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
