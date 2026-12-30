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
		map.setZoom(4); map.on("error", e => seen.push("error: " + e.error.message)); for (const t of ["load", "movestart", "moveend", "zoomend"]) map.on(t, () => seen.push(t));
	</script>`,
		}),
	);
	await page.goto(server.resolvedUrls.local[0] + "api.html");
	await page.waitForFunction(() => window.seen?.includes("load"), null, { timeout: 30000 });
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
					map.addLayer({ id: "h", type: "heatmap", source: "s" });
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
