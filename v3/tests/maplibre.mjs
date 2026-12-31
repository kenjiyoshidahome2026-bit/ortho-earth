// MapLibre 風の口を、本物のブラウザで動かす（地図の絵は出さず、重ねた層・出来事・目印を見る）。node tests/maplibre.mjs
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "playwright";
const server = await (
	await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } })
).listen();
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
let failed = 0;
try {
	const page = await browser.newPage({ viewport: { width: 800, height: 600 } }),
		wrong = [];
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	await page.route("**/api.html", (r) =>
		r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><base href="/"><style>body{margin:0}#map{width:800px;height:600px}</style><div id="map"></div><script type="module">
		import * as maplibregl from "/maplibre/index.ts"; import { folder } from "/src/globe.ts"; window.maplibregl = maplibregl; window.seen = [];
		const map = window.map = new maplibregl.Map({ container: "map", center: [140, 36], zoom: 3, present: false, sources: { ...folder("/demo/"), world: "/world/" }, lang: "ja" });
		map.setZoom(4); map.on("load", () => map.globe.setTime(Date.UTC(2026, 11, 30, 15))); map.on("error", e => seen.push("error: " + e.error.message)); for (const t of ["load", "movestart", "moveend", "zoomend"]) map.on(t, () => seen.push(t));
	</script>`,
		}),
	);
	await page.goto(server.resolvedUrls.local[0] + "api.html");
	await page.waitForFunction(() => window.seen?.includes("load"), null, { timeout: 30000 });
	await page.evaluate(() => map.globe.setTime(Date.UTC(2026, 11, 28, 3))); // 日本の昼：走らせた時刻で、地図が夕方や夜の色にならない
	const step = async (name, f) => {
			try {
				await f();
				console.log(name.padEnd(8), "ok");
			} catch (e) {
				failed++;
				console.log(name.padEnd(8), "FAILED", e.message);
			}
		},
		near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
	const frame = () =>
			page.evaluate(
				() =>
					new Promise((r) => {
						map.once("render", () => r());
						map.triggerRepaint();
					}),
			),
		pixel = (x, y) =>
			page.evaluate(
				([x, y]) => {
					const c = document.querySelectorAll("#map > canvas")[2];
					return [...c.getContext("2d").getImageData(x, y, 1, 1).data];
				},
				[x, y],
			);
	await step("camera", async () => {
		const [z, lng, p, back] = await page.evaluate(() => {
			const p = map.project([145, 40]);
			return [map.getZoom(), map.getCenter().lng, p, map.unproject(p).toArray()];
		});
		near(z, 4, 1e-6, "a zoom set before load");
		near(lng, 140, 1e-9, "centre");
		near(back[0], 145, 1e-3, "unproject");
		near(back[1], 40, 1e-3, "unproject");
		await page.waitForTimeout(300);
		await page.evaluate(() => {
			seen.length = 0;
			map.flyTo({ center: [135, 35], zoom: 5 });
		});
		await page.waitForFunction(() => seen.includes("moveend"));
		const s = await page.evaluate(() => [seen, map.getZoom(), map.getCenter().toArray()]);
		assert.deepEqual(
			s[0].filter((t) => /move/.test(t)),
			["movestart", "moveend"],
		);
		near(s[1], 5, 1e-6, "zoom");
		near(s[2][0], 135, 1e-6, "lng");
		await page.evaluate(() =>
			map.fitBounds(
				[
					[130, 30],
					[146, 46],
				],
				{ animate: false, padding: 20 },
			),
		);
		const b = await page.evaluate(() => map.getBounds().toArray());
		assert.ok(b[0][0] < 130 && b[0][1] < 30 && b[1][0] > 146 && b[1][1] > 46, `the bounds are in view: ${b}`);
	});
	await step("layers", async () => {
		await page.evaluate(() => {
			map.jumpTo({ center: [140, 36], zoom: 4 });
			map.addSource("s", {
				type: "geojson",
				data: {
					type: "FeatureCollection",
					features: [
						{ type: "Feature", id: 1, properties: { n: 9 }, geometry: { type: "Point", coordinates: [140, 36] } },
						{ type: "Feature", id: 2, properties: { n: 1 }, geometry: { type: "Point", coordinates: [-40, -36] } },
						{
							type: "Feature",
							properties: { area: true },
							geometry: {
								type: "Polygon",
								coordinates: [
									[
										[136, 32],
										[144, 32],
										[144, 40],
										[136, 40],
										[136, 32],
									],
									[
										[141, 33],
										[143, 33],
										[143, 35],
										[141, 35],
										[141, 33],
									],
								],
							},
						},
					],
				},
			});
			map.addLayer({ id: "area", type: "fill", source: "s", filter: ["has", "area"], paint: { "fill-color": "#00ff00" } });
			map.addLayer({
				id: "dots",
				type: "circle",
				source: "s",
				paint: {
					"circle-radius": ["get", "n"],
					"circle-color": ["case", ["boolean", ["feature-state", "hot"], false], "#0000ff", "#ff0000"],
				},
			});
		});
		await frame();
		assert.deepEqual(await pixel(400, 300), [255, 0, 0, 255], "the dot");
		const at = (p) =>
			page.evaluate((p) => {
				const s = map.project(p);
				return [Math.round(s.x), Math.round(s.y)];
			}, p);
		assert.deepEqual(await pixel(...(await at([138, 38]))), [0, 255, 0, 255], "the area");
		assert.equal((await pixel(...(await at([142, 34]))))[3], 0, "the hole");
		assert.deepEqual(await page.evaluate(() => map.queryRenderedFeatures([400, 300]).map((f) => f.layer.id)), ["dots", "area"]);
		assert.equal(await page.evaluate(() => map.queryRenderedFeatures({ layers: ["dots"] }).length), 1, "the far side is not drawn");
		await page.evaluate(() => map.setFeatureState({ source: "s", id: 1 }, { hot: true }));
		await frame();
		assert.deepEqual(await pixel(400, 300), [0, 0, 255, 255], "feature state");
		assert.match(
			await page.evaluate(() => {
				try {
					map.addLayer({ id: "h", type: "sky", source: "s" });
				} catch (e) {
					return e.message;
				}
			}),
			/not supported here/,
		);
		await page.evaluate(() => {
			map.addLayer({ id: "wrong", type: "circle", source: "s", paint: { "circle-radius": ["nope"] } });
		});
		await frame();
		assert.ok(await page.evaluate(() => seen.some((s) => /layer wrong: unknown expression/.test(s))));
		assert.deepEqual(await pixel(400, 300), [0, 0, 255, 255], "one wrong layer does not stop the others");
		await page.evaluate(() => map.removeLayer("wrong"));
		// 傾けて寄る：面の角が目の後ろへ回っても、内と外が入れ替わらない
		const before = await page.evaluate(() => ({ center: map.getCenter().toArray(), zoom: map.getZoom() }));
		for (const [center, alpha] of [
			[[142, 34], 0],
			[[139, 34], 255],
		]) {
			await page.evaluate((center) => map.jumpTo({ center, zoom: 9, pitch: 60 }), center);
			await frame();
			assert.equal((await pixel(300, 500))[3], alpha, `tilted, near ${center}`);
		}
		await page.evaluate((v) => map.jumpTo({ ...v, pitch: 0 }), before);
		await frame();
	});
	await step("symbols", async () => {
		await page.evaluate(() => {
			const box = (color) => {
				const c = new OffscreenCanvas(40, 40),
					g = c.getContext("2d");
				g.fillStyle = color;
				g.fillRect(0, 0, 40, 40);
				return c;
			};
			map.addImage("red", box("#f00"), { pixelRatio: 2 });
			map.addImage("blue", box("#00f"), { pixelRatio: 2 });
			const pt = (lon, lat, p) => ({ type: "Feature", properties: p, geometry: { type: "Point", coordinates: [lon, lat] } });
			map.addSource("sym", {
				type: "geojson",
				data: {
					type: "FeatureCollection",
					features: [
						pt(135, 36, { i: "red", n: 2 }),
						pt(135, 36, { i: "blue", n: 1 }),
						pt(145, 36, { i: "red", n: 3, t: "とても長い山の名前" }),
						{
							type: "Feature",
							properties: { along: "N", i: "none" },
							geometry: {
								type: "LineString",
								coordinates: [
									[132, 30],
									[135, 32],
									[138, 34],
								],
							},
						},
					],
				},
			});
			map.addLayer({
				id: "sym",
				type: "symbol",
				source: "sym",
				filter: ["has", "n"],
				layout: {
					"icon-image": ["get", "i"],
					"symbol-sort-key": ["get", "n"],
					"text-field": ["get", "t"],
					"text-size": 12,
					"text-max-width": 4,
					"text-variable-anchor": ["left", "right"],
					"text-radial-offset": 1.2,
				},
			});
			map.addLayer({
				id: "way",
				type: "symbol",
				source: "sym",
				filter: ["has", "along"],
				layout: { "text-field": "{along}{along}{along}{along}{along}{along}", "symbol-placement": "line-center" },
			});
		});
		await frame();
		assert.deepEqual(await page.evaluate(() => seen.filter((s) => /layer (sym|way)/.test(s))), []);
		const at = (p) => page.evaluate((p) => map.project(p), p),
			a = await at([135, 36]);
		assert.deepEqual(await pixel(Math.round(a.x), Math.round(a.y)), [0, 0, 255, 255], "the smaller sort key is placed first");
		const hit = (q, id) =>
				page.evaluate(
					([q, id]) => map.queryRenderedFeatures([q.x, q.y], { layers: [id] }).map((f) => f.properties.n ?? "way"),
					[q, id],
				),
			b = await at([145, 36]);
		assert.deepEqual(await hit(a, "sym"), [1], "the other icon has no room");
		assert.deepEqual(await hit({ x: b.x + 25, y: b.y }, "sym"), [3], "the name stands to the right");
		assert.deepEqual(await hit({ x: b.x + 25, y: b.y + 14 }, "sym"), [3], "in two lines or more");
		assert.deepEqual(await hit({ x: b.x - 25, y: b.y }, "sym"), []);
		const [m, e] = [await at([135, 32]), await at([136, 32.67])],
			d = Math.hypot(e.x - m.x, e.y - m.y),
			on = { x: m.x + ((e.x - m.x) / d) * 24, y: m.y + ((e.y - m.y) / d) * 24 };
		assert.deepEqual(await hit(on, "way"), ["way"], "the word follows the line");
		assert.deepEqual(await hit({ x: m.x + 28, y: m.y + 8 }, "way"), []);
		writeFileSync(new URL("./shots/maplibre-symbols.png", import.meta.url), await page.screenshot());
		await page.evaluate(() => {
			map.removeLayer("sym");
			map.removeLayer("way");
		});
	});
	await step("ground", async () => {
		const color = (p) =>
			page.evaluate(async (p) => {
				const shot = await map.globe.snapshot(),
					b = await createImageBitmap(shot),
					c = new OffscreenCanvas(b.width, b.height),
					g = c.getContext("2d"),
					q = map.project(p),
					k = b.width / 800;
				g.drawImage(b, 0, 0);
				return [...g.getImageData(Math.round(q.x * k), Math.round(q.y * k), 1, 1).data].slice(0, 3);
			}, p);
		await page.evaluate(() => {
			map.jumpTo({ center: [139.7, 35.7], zoom: 8 });
			const features = [];
			for (let i = 0; i < 70; i++)
				for (let j = 0; j < 70; j++) {
					const x = 139 + i * 0.02,
						y = 35 + j * 0.02;
					features.push({
						type: "Feature",
						id: i * 70 + j,
						properties: { i },
						geometry: {
							type: "Polygon",
							coordinates: [
								[
									[x, y],
									[x + 0.02, y],
									[x + 0.02, y + 0.02],
									[x, y + 0.02],
									[x, y],
								],
							],
						},
					});
				}
			map.addSource("many", { type: "geojson", data: { type: "FeatureCollection", features } });
			map.addLayer({
				id: "many",
				type: "fill",
				source: "many",
				paint: { "fill-color": ["case", ["<", ["get", "i"], 35], "#ff0000", "#0000ff"] },
			});
		});
		const until = async (p, test, what) => {
			let c;
			for (let i = 0; i < 40; i++) {
				await frame();
				c = await color(p);
				if (test(c)) return;
				await page.waitForTimeout(150);
			}
			assert.fail(`${what}: ${c}`);
		};
		await until([139.5, 35.7], (c) => c[0] > 180 && c[2] < 90, "red on the ground");
		await until([139.9, 35.7], (c) => c[2] > 180 && c[0] < 90, "blue on the ground");
		const s = await page.evaluate(() => map.project([139.51, 35.71]));
		assert.deepEqual(
			await page.evaluate(([x, y]) => map.queryRenderedFeatures([x, y], { layers: ["many"] }).map((f) => f.properties.i), [s.x, s.y]),
			[25],
		);
		const few = await page.evaluate(
			() =>
				map.queryRenderedFeatures(
					[
						[390, 290],
						[410, 310],
					],
					{ layers: ["many"] },
				).length,
		);
		assert.ok(few > 0 && few < 60, `only those in the box: ${few}`);
		await page.evaluate(() => map.setPaintProperty("many", "fill-color", "#00ff00"));
		await until([139.5, 35.7], (c) => c[1] > 180 && c[0] < 90, "painted again");
		await page.evaluate(() => map.setFilter("many", ["<", ["get", "i"], 35]));
		await until([139.9, 35.7], (c) => !(c[1] > 180 && c[0] < 90), "filtered out");
		await page.evaluate(() => {
			map.setLayoutProperty("many", "visibility", "none");
			map.addSource("up", {
				type: "geojson",
				data: {
					type: "Feature",
					id: 1,
					properties: { h: 300 },
					geometry: {
						type: "Polygon",
						coordinates: [
							[
								[139.89, 35.39],
								[139.91, 35.39],
								[139.91, 35.41],
								[139.89, 35.41],
								[139.89, 35.39],
							],
						],
					},
				},
			});
			map.addLayer({
				id: "up",
				type: "fill-extrusion",
				source: "up",
				paint: { "fill-extrusion-color": "#ff0000", "fill-extrusion-height": ["get", "h"] },
			});
			map.jumpTo({ center: [139.9, 35.4], zoom: 12, pitch: 50 });
		});
		await until([139.9, 35.4], (c) => c[0] > 120 && c[1] < 90 && c[2] < 90, "the block stands");
		assert.deepEqual(await page.evaluate(() => map.queryRenderedFeatures([400, 300]).map((f) => f.layer.id)), ["up"]);
		await page.evaluate(() => {
			map.removeLayer("up");
			map.removeLayer("many");
			map.jumpTo({ center: [140, 36], zoom: 4, pitch: 0 });
		});
		await until([139.9, 35.4], (c) => !(c[0] > 120 && c[1] < 90), "gone");
	});
	await step("events", async () => {
		await page.evaluate(() => {
			window.hits = [];
			map.on("click", "dots", (e) => hits.push("dot " + e.features[0].id));
			map.on("click", (e) => hits.push("map " + Math.round(e.lngLat.lng)));
			map.on("mouseenter", "dots", () => hits.push("in"));
			map.on("mouseleave", "dots", () => hits.push("out"));
		});
		await page.mouse.move(200, 100);
		await page.mouse.move(400, 300);
		await page.mouse.move(200, 100);
		await page.mouse.click(400, 300);
		await page.waitForTimeout(100);
		assert.deepEqual(await page.evaluate(() => hits), ["in", "out", "in", "dot 1", "map 140"]);
		await page.evaluate(() => {
			hits.length = 0;
		});
		await page.mouse.move(400, 300);
		await page.mouse.down();
		await page.mouse.move(460, 300, { steps: 3 });
		await page.waitForTimeout(200);
		await page.mouse.up();
		assert.ok(!(await page.evaluate(() => hits)).some((h) => /map|dot/.test(h)), "a drag is not a click");
	});
	await step("controls", async () => {
		const got = await page.evaluate(async () => {
			const { ScaleControl, FullscreenControl, GeolocateControl, GlobeControl, AttributionControl, MercatorCoordinate } = maplibregl,
				start = map.getCenter(),
				all = [
					new ScaleControl({ maxWidth: 80 }),
					new FullscreenControl(),
					new GeolocateControl(),
					new GlobeControl(),
					new AttributionControl({ customAttribution: "<b>me</b><img src=x onerror=alert(1)>" }),
				];
			for (const c of all) map.addControl(c);
			const q = (n) => document.querySelector(`.maplibregl-ctrl-${n}`),
				wide = parseFloat(q("scale").style.width),
				text = q("scale").textContent,
				mine = [...document.querySelectorAll(".maplibregl-ctrl-attrib")].map((e) => e.innerHTML),
				m = MercatorCoordinate.fromLngLat([139.7, 35.6], 100),
				b = m.toLngLat(),
				// 縮尺の棒の長さを、画面の 2 点の間の距離と比べる
				w = map.getContainer().clientWidth / 2,
				h = map.getContainer().clientHeight / 2,
				far = map.unproject([w - wide / 2, h]).distanceTo(map.unproject([w + wide / 2, h]));
			for (const c of all) map.removeControl(c);
			const left = !!q("scale") || !!q("fullscreen");
			map.setProjection({ type: "equalEarth" });
			const flat = map.getProjection().type;
			map.setProjection({ type: "globe" });
			const before = map.getCenter().lng;
			map.panBy([100, 0], { duration: 0 });
			const east = map.getCenter().lng - before;
			map.panBy([-100, 0], { duration: 0 });
			map.setCenter(start);
			await map.turned;
			return { wide, text, mine, back: [b.lng, b.lat, m.toAltitude()], far, left, flat, east };
		});
		assert.ok(got.wide > 20 && got.wide <= 80, `scale ${got.wide}`);
		near(got.far / (parseFloat(got.text) * 1000), 1, 0.03, `the bar and "${got.text}"`);
		assert.ok(got.mine.includes("me"), "attribution is text: " + got.mine);
		near(got.back[0], 139.7, 1e-9, "lng");
		near(got.back[1], 35.6, 1e-9, "lat");
		near(got.back[2], 100, 1e-6, "altitude");
		assert.ok(!got.left, "removed");
		assert.equal(got.flat, "equalEarth");
		assert.ok(got.east > 0, "panBy goes east");
	});
	await step("overlay", async () => {
		// deck.gl の重ねのような、地図の全面を覆う部品
		const got = await page.evaluate(() => {
			const el = document.createElement("div"),
				c = { onAdd: () => el, onRemove: () => el.remove(), getDefaultPosition: () => "top-left" };
			Object.assign(el.style, { position: "absolute", left: 0, top: 0, width: "800px", height: "600px", pointerEvents: "none" });
			map.addControl(c);
			const { x, y } = el.getBoundingClientRect(),
				through = !el.contains(document.elementFromPoint(400, 300));
			map.removeControl(c);
			return [x, y, through, el.isConnected];
		});
		assert.deepEqual(got, [0, 0, true, false]);
	});
	await step("sources", async () => {
		const got = await page.evaluate(async () => {
			const out = {},
				until = async (f) => {
					for (let i = 0; i < 100; i++) {
						if (f()) return true;
						map.triggerRepaint();
						await new Promise((r) => setTimeout(r, 50));
					}
					return false;
				},
				pt = (id, x, y, more) => ({
					type: "Feature",
					id,
					properties: { v: id, ...more },
					geometry: { type: "Point", coordinates: [x, y] },
				});
			map.jumpTo({ center: [140, 36], zoom: 3, pitch: 0, bearing: 0 });
			// 点のまとめ
			map.addSource("crowd", {
				type: "geojson",
				cluster: true,
				clusterProperties: { sum: ["+", ["get", "v"]] },
				data: { type: "FeatureCollection", features: [pt(1, 140, 36), pt(2, 140.01, 36), pt(3, 145, 40)] },
			});
			map.addLayer({
				id: "crowd",
				type: "circle",
				source: "crowd",
				paint: { "circle-radius": ["case", ["has", "cluster_id"], 20, 5] },
			});
			await until(() => map.queryRenderedFeatures({ layers: ["crowd"] }).length);
			const both = map.queryRenderedFeatures({ layers: ["crowd"] }).find((f) => f.properties.cluster),
				src = map.getSource("crowd");
			out.cluster = [both.properties.point_count, both.properties.sum, (await src.getClusterLeaves(both.id, 9, 0)).length];
			map.jumpTo({ center: [140, 36], zoom: await src.getClusterExpansionZoom(both.id) });
			out.apart = await until(
				() => map.queryRenderedFeatures({ layers: ["crowd"] }).filter((f) => !f.properties.cluster).length === 2,
			);
			map.removeLayer("crowd").removeSource("crowd");
			map.jumpTo({ center: [140, 36], zoom: 3 });
			// 差し引きと、地図全体の値
			map.addSource("few", { type: "geojson", data: { type: "FeatureCollection", features: [pt(1, 140, 36), pt(2, 141, 36)] } });
			map.addLayer({ id: "few", type: "circle", source: "few", filter: [">", ["get", "v"], ["global-state", "least"]] });
			map.setGlobalStateProperty("least", 5);
			map.getSource("few").updateData({
				add: [pt(9, 142, 36)],
				remove: [2],
				update: [{ id: 1, addOrUpdateProperties: [{ key: "v", value: 7 }] }],
			});
			out.all = map.querySourceFeatures("few").map((f) => f.properties.v);
			await until(() => map.queryRenderedFeatures({ layers: ["few"] }).length === 2);
			map.setGlobalStateProperty("least", 8);
			out.some = await until(() => map.queryRenderedFeatures({ layers: ["few"] }).length === 1);
			map.removeLayer("few").removeSource("few");
			// 四隅で置く絵：canvas の赤が、画面の真ん中に出る
			const c = document.createElement("canvas");
			c.width = c.height = 8;
			c.getContext("2d").fillStyle = "#ff0000";
			c.getContext("2d").fillRect(0, 0, 8, 8);
			map.addSource("frame", {
				type: "canvas",
				canvas: c,
				animate: false,
				coordinates: [
					[130, 45],
					[150, 45],
					[150, 25],
					[130, 25],
				],
			});
			map.addLayer({ id: "frame", type: "raster", source: "frame" });
			const over = document.querySelectorAll("#map > canvas")[1],
				red = () => {
					const l = [...document.querySelectorAll("#map > canvas")].filter((x) => x !== over && x.getContext("2d"));
					return l.some((x) => {
						const [r, g, , a] = x.getContext("2d").getImageData(x.width >> 1, x.height >> 1, 1, 1).data;
						return r > 240 && g < 20 && a > 240;
					});
				};
			out.frame = await until(red);
			map.removeLayer("frame").removeSource("frame");
			// 頁のプログラムが作るタイル
			const asked = [];
			maplibregl.addProtocol("mine", async ({ url, type }) => {
				asked.push([type, url]);
				const o = new OffscreenCanvas(256, 256),
					g = o.getContext("2d");
				g.fillStyle = "#00ff00";
				g.fillRect(0, 0, 256, 256);
				return { data: await (await o.convertToBlob()).arrayBuffer() };
			});
			map.addSource("made", { type: "raster", tiles: ["mine://{z}/{x}/{y}"], tileSize: 256, maxzoom: 4 });
			map.addLayer({ id: "made", type: "raster", source: "made" });
			await until(() => asked.length);
			const shot = await map.globe.snapshot({ labels: false });
			out.tile = [...shot.getContext("2d").getImageData(shot.width >> 1, shot.height >> 1, 1, 1).data];
			out.asked = asked[0];
			map.removeLayer("made").removeSource("made");
			maplibregl.removeProtocol("mine");
			map.setStyle(null);
			// 無い絵を、その場で作る
			await new Promise((r) => map.once("style.load", r));
			const wanted = [];
			map.setMissingStyleImageResolver((id) => {
				wanted.push(id);
				map.addImage(id, { width: 8, height: 8, data: new Uint8Array(256).fill(255) });
			});
			map.addSource("icon", { type: "geojson", data: pt(1, 140, 36) });
			map.addLayer({ id: "icon", type: "symbol", source: "icon", layout: { "icon-image": "later" } });
			out.icon = await until(() => map.queryRenderedFeatures({ layers: ["icon"] }).length === 1);
			out.wanted = wanted;
			map.removeLayer("icon").removeSource("icon");
			// 範囲と寄りの限り
			map.setMaxBounds([139, 35, 141, 37]).setMinZoom(5);
			map.jumpTo({ center: [100, 0], zoom: 2 });
			await until(() => map.getZoom() > 4.9);
			out.held = [map.getCenter().lng, map.getCenter().lat, map.getZoom()];
			map.setMaxBounds(null).setMinZoom(null);
			map.jumpTo({ center: [140, 36], zoom: 4 });
			return out;
		});
		assert.deepEqual(got.cluster, [2, 3, 2], "cluster: count, sum, leaves");
		assert.ok(got.apart, "the cluster comes apart");
		assert.deepEqual(got.all, [7, 9], "updateData");
		assert.ok(got.some, "global-state");
		assert.ok(got.frame, "canvas source");
		assert.equal(got.asked[0], "image");
		assert.match(got.asked[1], /^mine:\/\/\d+\/\d+\/\d+$/);
		assert.ok(got.tile[1] > 150 && got.tile[0] < 90, `a tile from addProtocol: ${got.tile}`);
		assert.deepEqual(got.wanted, ["later"]);
		assert.ok(got.icon, "an image made on demand");
		near(got.held[0], 139, 1e-6, "maxBounds lng");
		near(got.held[1], 35, 1e-6, "maxBounds lat");
		near(got.held[2], 5, 1e-6, "minZoom");
	});
	await step("terrain", async () => {
		const got = await page.evaluate(async () => {
			const at = [139, 36],
				until = async (f) => {
					for (let i = 0; i < 200; i++) {
						if (f()) return true;
						map.triggerRepaint();
						await new Promise((r) => setTimeout(r, 50));
					}
					return false;
				},
				near = (h) => until(() => Math.abs((map.queryTerrainElevation(at) ?? 0) - h) < 5);
			maplibregl.addProtocol("high", async () => {
				const c = new OffscreenCanvas(256, 256),
					g = c.getContext("2d");
				g.fillStyle = "rgb(131,232,0)"; // terrarium で 1000 m
				g.fillRect(0, 0, 256, 256);
				return { data: await c.convertToBlob() };
			});
			map.jumpTo({ center: at, zoom: 9 });
			const out = [];
			map.addSource("high", { type: "raster-dem", tiles: ["high://{z}/{x}/{y}"], encoding: "terrarium", tileSize: 256, maxzoom: 10 });
			map.setTerrain({ source: "high" });
			out.push(await near(1000));
			map.setTerrain({ source: "high", exaggeration: 2 });
			out.push(await near(2000));
			map.setTerrain(null);
			out.push(await until(() => (map.queryTerrainElevation(at) ?? 0) < 900));
			map.removeSource("high");
			map.addSource("__proto__", { type: "raster", tiles: ["https://example.com/{z}/{x}/{y}.png"] });
			out.push({}.tiles === undefined && map.getSource("constructor") === undefined);
			map.removeSource("__proto__");
			maplibregl.removeProtocol("high");
			return out;
		});
		assert.deepEqual(got, [true, true, true, true]);
	});
	await step("custom", async () => {
		// WebGL で点を 1 つ打ち、地図が答える場所と比べる
		const got = await page.evaluate(async () => {
			const spot = async (type, zoom, p) => {
				map.setProjection({ type });
				map.jumpTo({ center: [140, 36], zoom, pitch: 40, bearing: 20 });
				await map.turned;
				for (let i = 0; i < 100 && !map.areTilesLoaded(); i++) await new Promise((r) => setTimeout(r, 100)); // 標高が届くと、目の高さが変わる
				const q = maplibregl.MercatorCoordinate.fromLngLat(p);
				return new Promise((done) => {
					const from = performance.now();
					let n = 0;
					map.addLayer({
						id: "dot",
						type: "custom",
						render(gl, args) {
							const { vertexShaderPrelude: head, define, variantName } = args.shaderData,
								prog = gl.createProgram(),
								d = args.defaultProjectionData;
							for (const [t, text] of [
								[
									gl.VERTEX_SHADER,
									`#version 300 es\n${head}\n${define}\nin vec2 a;\nvoid main() { gl_Position = projectTile(a); gl_PointSize = 9.0; }`,
								],
								[gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float; out vec4 c; void main() { c = vec4(1.0); }`],
							]) {
								const s = gl.createShader(t);
								gl.shaderSource(s, text);
								gl.compileShader(s);
								if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
								gl.attachShader(prog, s);
							}
							gl.linkProgram(prog);
							gl.useProgram(prog);
							const u = (k) => gl.getUniformLocation(prog, "u_projection_" + k);
							gl.uniformMatrix4fv(u("matrix"), false, new Float32Array(d.mainMatrix));
							gl.uniformMatrix4fv(u("fallback_matrix"), false, new Float32Array(d.fallbackMatrix));
							gl.uniform4f(u("tile_mercator_coords"), ...d.tileMercatorCoords);
							gl.uniform4f(u("clipping_plane"), ...d.clippingPlane);
							gl.uniform1f(u("transition"), d.projectionTransition);
							gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
							gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([q.x, q.y]), gl.STATIC_DRAW);
							gl.enableVertexAttribArray(gl.getAttribLocation(prog, "a"));
							gl.vertexAttribPointer(gl.getAttribLocation(prog, "a"), 2, gl.FLOAT, false, 0, 0);
							gl.drawArrays(gl.POINTS, 0, 1);
							if (++n < 3) return map.triggerRepaint();
							const { width: w, height: h } = gl.canvas,
								px = new Uint8Array(w * h * 4);
							gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
							let x = 0,
								y = 0,
								m = 0;
							for (let i = 0; i < w * h; i++) if (px[4 * i + 3]) (m++, (x += i % w), (y += Math.floor(i / w)));
							const k = w / map.getContainer().clientWidth,
								at = map.project(p),
								off = Math.hypot((x / m + 0.5) / k - at.x, (h - y / m - 0.5) / k - at.y);
							// 標高が今届いた所なら、目の高さが次のコマで合う。合わないままなら、下で落ちる
							if (!(off < 2.5) && performance.now() - from < 15000) return map.triggerRepaint();
							setTimeout(() => {
								map.removeLayer("dot");
								done({ variantName, m, off, n });
							});
						},
					});
				});
			};
			const out = [
				await spot("globe", 3, [130, 30]),
				await spot("globe", 7, [140.5, 35.5]),
				await spot("mercator", 14, [140.005, 36.004]),
			];
			map.setProjection({ type: "globe" });
			map.jumpTo({ center: [140, 36], zoom: 4, pitch: 0, bearing: 0 });
			return out;
		});
		assert.deepEqual(
			got.map((g) => g.variantName),
			["globe", "globe", "mercator"],
		);
		for (const g of got) assert.ok(g.m > 0 && g.off < 2.5, `custom layer: ${JSON.stringify(got)}`);
	});
	await step("hands", async () => {
		await page.mouse.move(400, 300);
		const zoom = () => page.evaluate(() => map.getZoom()),
			lng = () => page.evaluate(() => map.getCenter().lng),
			drag = async () => {
				await page.mouse.move(400, 300);
				await page.mouse.down();
				await page.mouse.move(460, 300, { steps: 4 });
				await page.mouse.up();
				await page.waitForTimeout(400);
			},
			z = await zoom(),
			x = await lng();
		await page.evaluate(() => (map.scrollZoom.disable(), map.dragPan.disable()));
		await page.mouse.wheel(0, -300);
		await drag();
		assert.equal(await zoom(), z, "scrollZoom off");
		assert.equal(await lng(), x, "dragPan off");
		await page.evaluate(() => {
			map.scrollZoom.enable();
			map.dragPan.enable();
			map.once("mousedown", (e) => e.preventDefault());
		});
		await drag();
		assert.equal(await lng(), x, "preventDefault on mousedown keeps the map still");
		await drag();
		assert.ok((await lng()) < x - 0.5, "dragPan on");
		await page.mouse.wheel(0, -300);
		await page.waitForTimeout(600);
		assert.ok((await zoom()) > z + 0.2, "scrollZoom on");
		await page.evaluate(() => map.jumpTo({ center: [140, 36], zoom: 4 }));
	});
	await step("marker", async () => {
		await page.evaluate(() => {
			map.jumpTo({ center: [140, 36], zoom: 4 });
			window.pin = new maplibregl.Marker({ draggable: true })
				.setLngLat([140, 36])
				.setPopup(new maplibregl.Popup().setText("<b>here</b>"))
				.addTo(map);
			window.far = new maplibregl.Marker().setLngLat([-40, -36]).addTo(map);
			map.addControl(new maplibregl.NavigationControl());
		});
		await frame();
		const box = await page.locator(".maplibregl-marker").first().boundingBox();
		near(box.x + box.width / 2, 400, 1, "x");
		near(box.y + box.height, 300, 1.5, "y");
		assert.equal(await page.evaluate(() => far.getElement().style.visibility), "hidden");
		mkdirSync(new URL("./shots/", import.meta.url), { recursive: true });
		writeFileSync(new URL("./shots/maplibre.png", import.meta.url), await page.screenshot().catch(() => Buffer.alloc(0)));
		await page.mouse.click(400, 280);
		assert.equal(
			await page
				.locator(".maplibregl-popup-content")
				.innerText()
				.then((s) => s.replace(/\s*×$/, "")),
			"<b>here</b>",
		);
		await page.mouse.click(100, 500);
		assert.equal(await page.locator(".maplibregl-popup").count(), 0, "a click on the map closes it");
		await page.mouse.move(400, 280);
		await page.mouse.down();
		await page.mouse.move(500, 200, { steps: 4 });
		await page.mouse.up();
		const s = await page.evaluate(() => map.project(pin.getLngLat()));
		near(s.x, 500, 1, "dragged x");
		near(s.y, 220, 1, "dragged y");
		near(await page.evaluate(() => map.getCenter().lng), 140, 1e-6, "the map stays");
		await page.click(".maplibregl-ctrl-zoom-in");
		await page.waitForFunction(() => map.getZoom() > 4.99);
		await page.evaluate(() => map.remove());
		assert.equal(
			await page.evaluate(
				() => document.getElementById("map").querySelectorAll("canvas, .maplibregl-marker, .maplibregl-ctrl").length,
			),
			0,
			"nothing is left",
		);
	});
} finally {
	await browser.close();
	await server.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
