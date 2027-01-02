// 開いたファイルを、本物の頁と WebGPU で：形式ごとに落として、描けた画素を見る。node tests/drop.mjs（npm run demo の後に）。絵は tests/shots/
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { crsFromWKT } from "geopbf/proj";
import { epsgToWKT } from "geopbf/epsg";
import { GeoPBFBase } from "geopbf/pbf-base";
import { block, las } from "./make-cloud.mjs";
import { layer } from "./make-i3s.mjs";
import { board, mover } from "./make-moves.mjs";
import { box } from "./make-solids.mjs";
import { b3dm, meta, tileset } from "./make-traits.mjs";
import { FILES, ply } from "./make-splats.mjs";
import { nc, zarr } from "./make-grid.mjs";
import { around, BOX, boxMvt, boxTile, geotiff, mbtiles, png, pmtiles, worldColor, worldTile, zip } from "./make-tiles.mjs";
import { chromium } from "playwright";
const out = new URL("./shots/", import.meta.url);
mkdirSync(out, { recursive: true });
const server = await (
		await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } })
	).listen(),
	/* WebAssemblyTrapHandler を切る＝画面の無い Chromium（headless shell）は、wasm の範囲外の読み書きを例外にできずに頁ごと落ちる。切れば、普通のブラウザと同じ例外になる */ browser =
		await chromium.launch({
			executablePath: process.env.CHROMIUM,
			args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--disable-features=WebAssemblyTrapHandler"],
		});
const FIX = new URL("../../packages/geopbf/tests/fixtures/", import.meta.url),
	fixture = (p) => readFileSync(new URL(p, FIX)).toString("base64");
let failed = 0,
	count = 0;
const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>A</name><Polygon><outerBoundaryIs><LinearRing><coordinates>139.7,35.64 139.8,35.64 139.8,35.72 139.7,35.72 139.7,35.64</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
try {
	// 頁は作り直せる：1 つの段で頁が落ちても、残りの段は新しい頁で続ける（頁をまたぐ決まり＝route は context に置く）
	const ctx = await browser.newContext({ viewport: { width: 960, height: 640 } });
	let page,
		crashed = false;
	const boot = async () => {
		await page?.close().catch(() => {});
		crashed = false;
		page = await ctx.newPage();
		page.on("crash", () => {
			crashed = true;
		});
		page.on("pageerror", (e) => {
			failed++;
			console.log("  page error:", e.message);
		});
		page.on("console", (m) => {
			if (m.type() === "error") console.log("  page:", m.text().slice(0, 200));
		});
		await page.goto(server.resolvedUrls.local[0] + "drop.html");
		await page.waitForFunction(() => window.up, null, { timeout: 40000 });
	};
	await ctx.route("**/drop.html", (r) =>
		r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><base href="/"><link rel="stylesheet" href="/app/style.css"><div id="globe" style="width:960px;height:640px"></div><section id="files"></section><div id="touched" hidden></div><script type="module">
		import { createGlobe, folder } from "/src/globe.ts"; import { buildDrop } from "/drop/zone.ts"; import { buildCard } from "/drop/card.ts"; import { createGeopbf } from "/node_modules/geopbf/dist/index.js"; window.said = [];
		window.globe = await createGlobe({ target: document.getElementById("globe"), sources: { ...folder("/demo/"), world: "/world/" }, light: false, lang: "en", present: false, pixelRatio: 1 }); buildCard(document.getElementById("touched"), globe, "en"); window.openers = buildDrop(document.getElementById("files"), globe, "en", s => said.push(s), () => {});
		window.b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)); window.make = createGeopbf();
		window.drop = async (name, body) => { said.length = 0; const d = new DataTransfer(); d.items.add(new File([body], name)); for (const k of ["dragenter", "dragover", "drop"]) document.body.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: d, clientX: 480, clientY: 320 })); while (!said.some(s => /features|map tiles|a picture on|a 3D model|a point cloud|Gaussian splat|a 3D grid|a show in|not open/.test(s))) await new Promise(r => setTimeout(r, 50)); return said.at(-1); };
		window.at = async (lon, lat, zoom) => { globe.jumpTo({ lon, lat, zoom, pitch: 0, bearing: 0 }); window.last = await globe.snapshot({ labels: false }); const [x, y] = globe.project([lon, lat]); return [...last.getContext("2d").getImageData(Math.round(x), Math.round(y), 1, 1).data]; }; window.up = true;
	</script>`,
		}),
	);
	await boot();
	const red = async (lon, lat, zoom) => {
			const c = await page.evaluate(([a, b, z]) => at(a, b, z), [lon, lat, zoom]);
			return c[0] > c[2] + 45;
		},
		only = process.argv[2]?.split(","),
		/* SHARD=1/2＝段を 1 つおきに 2 組に分けた 1 組目（CI が並べて走らせる。段は互いに頼らない） */ [part, parts] = (
			process.env.SHARD ?? "1/1"
		)
			.split("/")
			.map(Number),
		step = async (name, f) => {
			if (only && !only.some((o) => name.startsWith(o))) return;
			if (count++ % parts !== part - 1) return;
			const t = Date.now();
			try {
				await f();
				console.log(name.padEnd(10), "ok", Date.now() - t, "ms");
			} catch (e) {
				failed++;
				console.log(name.padEnd(10), "FAILED", e.message);
			}
			if (crashed || page.isClosed()) {
				console.log("  the page crashed: opening a new one");
				await boot();
			}
		},
		shot = async (n) =>
			writeFileSync(new URL(n + ".png", out), Buffer.from((await page.evaluate(() => last.toDataURL())).split(",")[1], "base64"));
	const inside = async (name, n) => {
		assert.match(await page.evaluate(() => said.at(-1)), new RegExp(`: ${n} features`), name);
		assert.ok(await red(139.75, 35.68, 11), "inside");
		assert.ok(!(await red(139.85, 35.68, 11)), "outside");
	};
	await step("kml", async () => {
		await page.evaluate((k) => drop("a.kml", k), kml);
		await inside("kml", 1);
		const l = await page.evaluate(() => globe.local.bounds);
		assert.deepEqual(
			l.map((v) => +v.toFixed(4)),
			[139.7, 35.64, 139.8, 35.72],
		);
		await shot("drop-kml");
	});
	await step("dateline", async () => {
		// 編集を終えた時の GeoPBF は、日付変更線をまたぐ面を切らずに持つ
		const ring = [
				[170, 5],
				[-165, 5],
				[-165, -8],
				[170, -8],
				[170, 5],
			],
			p = await new GeoPBFBase({ name: "t", cut: false }).set({
				type: "FeatureCollection",
				features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } }],
			});
		await page.evaluate((s) => drop("a.geopbf", b64(s)), Buffer.from(p.arrayBuffer).toString("base64"));
		/** 海の青の上の赤 */ const over = async (lon, lat) => {
			const c = await page.evaluate(([a, b]) => at(a, b, 4), [lon, lat]);
			return c[0] > c[2];
		};
		for (const lon of [172, 179, -179, -167]) assert.ok(await over(lon, 0), `inside at ${lon}`);
		await shot("drop-dateline");
		for (const [lon, lat] of [
			[160, 0],
			[-155, 0],
			[178, 20],
		])
			assert.ok(!(await over(lon, lat)), `outside at ${lon}, ${lat}`);
	});
	const made = {
		"a.geojson": "geojsonFile",
		"a.topojson": "topojsonFile",
		"a.zip": "shapeFile",
		"a.kmz": "kmzFile",
		"a.gml": "gmlFile",
		"a.fgb": "fgbFile",
		"a.czml": "czmlFile",
	};
	for (const [name, how] of Object.entries(made))
		await step(name, async () => {
			await page.evaluate(
				async ([k, name, how]) => {
					window.src ??= await make(new File([k], "s.kml"), { nocache: true, gint: true });
					globe.setLocal(null);
					return drop(name, await src[how]());
				},
				[kml, name, how],
			);
			await inside(name, 1);
		});
	await step("csv", async () => {
		await page.evaluate(() => drop("a.csv", "name,lon,lat\nTokyo,139.75,35.68\n"));
		assert.ok(await red(139.75, 35.68, 13));
	});
	for (const [name, file, n] of [
		["a.gpkg", "gpkg/mixed.gpkg", "[\\d,]+"],
		["a.sqlite", "spatialite/mixed.sqlite", "300"],
		["g.gdb.zip", "gdb/testopenfilegdb.gdb.zip", "5"],
	])
		await step(name, async () =>
			assert.match(await page.evaluate(([n, b]) => drop(n, b64(b)), [name, fixture(file)]), new RegExp(`: ${n} features`)),
		);
	await step("gpx", async () => {
		await page.evaluate(() =>
			drop(
				"a.gpx",
				`<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="35.68" lon="139.75"><name>W</name></wpt></gpx>`,
			),
		);
		assert.ok(await red(139.75, 35.68, 13));
	});
	// 属性がどれも同じ地物は、geopbf が 1 つにまとめる（v2 と同じ）＝属性を変えて数える
	await step("ndjson", async () => {
		await page.evaluate(() =>
			drop(
				"a.ndjson",
				[139.75, 139.76]
					.map((x) =>
						JSON.stringify({ type: "Feature", properties: { x }, geometry: { type: "Point", coordinates: [x, 35.68] } }),
					)
					.join("\n"),
			),
		);
		assert.match(await page.evaluate(() => said.at(-1)), /: 2 features/);
		assert.ok(await red(139.76, 35.68, 13));
	});
	// 地物が自分で持つ色：GeoJSON の simplestyle と KML の Style。大きいファイルの引いた形でも同じ
	const color = (lon, lat, zoom) => page.evaluate(([a, b, z]) => at(a, b, z), [lon, lat, zoom]),
		green = (c) => c[1] > c[0] + 40 && c[1] > c[2] + 40,
		blue = (c) => c[2] > c[0] + 60;
	const styled = (big) =>
		page.evaluate((big) => {
			const sq = (x, y, r, properties) => {
				const c = [];
				for (let k = 0; k <= 240; k++) c.push([x + r * Math.cos((k / 120) * Math.PI), y + r * Math.sin((k / 120) * Math.PI)]);
				c[240] = c[0];
				return { type: "Feature", properties, geometry: { type: "Polygon", coordinates: [c] } };
			};
			const l = [
				sq(139.7, 35.68, 0.04, { name: "緑", fill: "#00c000", "fill-opacity": 0.9, stroke: "#00c000", 用途: "<b>住宅</b>" }),
				sq(139.85, 35.68, 0.04, { name: "plain" }),
				{
					type: "Feature",
					properties: { "marker-color": "0000ff", title: "Point" },
					geometry: { type: "Point", coordinates: [139.7, 35.68] },
				},
			];
			if (big)
				for (let i = 0; i < 4000; i++)
					l.push(
						sq(130 + (i % 80) * 0.05, 31 + Math.floor(i / 80) * 0.05, 0.02, { fill: "#00c000", "fill-opacity": 0.9, id: i }),
					);
			return drop("s.geojson", JSON.stringify({ type: "FeatureCollection", features: l }));
		}, big);
	await step("colors", async () => {
		await styled(false);
		assert.ok(green(await color(139.72, 35.68, 11)), "its own fill");
		assert.ok(blue(await color(139.7, 35.68, 11)), "its own marker");
		assert.ok(await red(139.85, 35.68, 11), "the default");
		await shot("drop-colors");
		await page.evaluate(
			(k) => drop("c.kml", k.replace("<Polygon>", "<Style><PolyStyle><color>ffff0000</color></PolyStyle></Style><Polygon>")),
			kml,
		);
		assert.ok(blue(await color(139.75, 35.68, 11)), "KML");
	});
	await step("big-colors", async () => {
		await styled(true);
		assert.equal(await page.evaluate(() => globe.local.levels.length), 2);
		for (const zoom of [7, 9, 11]) assert.ok(green(await color(132, 32, zoom)), `at zoom ${zoom}`);
	});
	// 地物を押す：札が出て、点が面より先。色の属性と HTML は並べない。何も無い所と Esc で消える
	const tap = async (lon, lat) => {
		const [x, y] = await page.evaluate((p) => globe.project(p), [lon, lat]);
		await page.mouse.click(x, y);
		await page.waitForTimeout(700);
		return page.evaluate(() => {
			const b = document.getElementById("touched");
			return b.hidden ? null : b.innerText;
		});
	};
	for (const big of [false, true])
		await step(big ? "big-touch" : "touch", async () => {
			await styled(big);
			assert.equal(await page.evaluate(() => !!globe.local.body), big);
			await color(139.75, 35.68, 11);
			assert.match(await tap(139.7, 35.68), /^Point/);
			const t = await tap(139.72, 35.68);
			assert.match(t, /^緑[^]*用途\s*住宅/);
			assert.ok(!/fill|stroke/.test(t), t);
			await page.evaluate(async () => {
				window.last = await globe.snapshot();
			});
			await shot(big ? "drop-big-touch" : "drop-touch");
			await page
				.locator("#touched")
				.screenshot({ path: new URL("drop-card.png", out).pathname })
				.catch(() => {});
			assert.equal(await tap(139.78, 35.75), null);
			assert.match(await tap(139.85, 35.68), /^plain/);
			await page.keyboard.press("Escape");
			assert.ok(await page.locator("#touched").isHidden());
			assert.match(await tap(139.85, 35.68), /^plain/);
			await page.evaluate(() => globe.setLocal(null));
			assert.ok(await page.locator("#touched").isHidden());
		});
	// メルカトルのタイル：絵と MVT を、MBTiles・PMTiles・XYZ で。青い地の中の赤い四角が、正しい所に出る
	const b64 = async (b) => Buffer.from(await b).toString("base64"),
		onBox = async (blueOut = true) => {
			for (const [lon, lat, zoom] of [
				[139.75, 35.68, 9],
				[139.705, 35.645, 11],
				[139.795, 35.715, 12],
				[139.75, 35.68, 15],
			])
				assert.ok(await red(lon, lat, zoom), `inside at ${zoom}`);
			for (const [lon, lat] of [
				[139.69, 35.68],
				[139.81, 35.68],
				[139.75, 35.63],
				[139.75, 35.73],
			]) {
				const c = await color(lon, lat, 12);
				assert.ok(blueOut ? blue(c) : c[0] <= c[2] + 45, `outside ${lon}, ${lat}: ${c}`);
			}
		};
	const photos = around(7, 12, boxTile),
		zones = around(8, 13, boxMvt),
		off = () =>
			page.evaluate(() => {
				globe.setMercator(null);
				globe.setLocal(null);
			});
	await step("tiles-mbtiles", async () => {
		await page.evaluate((b) => drop("a.mbtiles", b64(b)), await b64(mbtiles(photos, "png")));
		assert.ok(await page.evaluate(() => said.some((t) => /^Box: map tiles, zoom 7 to 12/.test(t))));
		assert.ok(await page.evaluate(() => globe.attribution.some((c) => c.text === "© Example")));
		await onBox();
		await page.evaluate(() => at(139.75, 35.68, 11));
		await shot("tiles-image");
		await page.evaluate(
			(k) =>
				drop(
					"a.kml",
					k.replace(
						"139.7,35.64 139.8,35.64 139.8,35.72 139.7,35.72 139.7,35.64",
						"139.82,35.64 139.88,35.64 139.88,35.72 139.82,35.72 139.82,35.64",
					),
				),
			kml,
		);
		assert.ok(!blue(await color(139.85, 35.68, 12)), "a file lies on the tiles");
		assert.ok(blue(await color(139.81, 35.68, 12)));
		await page.evaluate(() => document.querySelectorAll("#files button")[2].click());
		assert.ok(!blue(await color(139.81, 35.68, 12)), "closed");
		assert.ok(await page.evaluate(() => !globe.mercator && !!globe.local && !globe.attribution.some((c) => c.text === "© Example")));
		await off();
	});
	await step("tiles-pmtiles", async () => {
		await off();
		await page.evaluate((b) => drop("a.pmtiles", b64(b)), await b64(pmtiles(photos, 2)));
		await onBox();
		await off();
	});
	await step("tiles-mvt", async () => {
		for (const [name, file] of [
			["v.mbtiles", mbtiles(zones, "pbf")],
			["v.pmtiles", pmtiles(zones, 1)],
		]) {
			await page.evaluate(([n, b]) => drop(n, b64(b)), [name, await b64(file)]);
			const base = await page.evaluate(async () => {
				const m = globe.mercator;
				globe.setMercator(null);
				const c = await at(139.77, 35.66, 12);
				globe.setMercator(m);
				return c;
			});
			for (const zoom of [9, 12, 15]) {
				const c = await color(139.77, 35.66, zoom);
				if (zoom === 12) assert.ok(Math.hypot(...c.map((v, i) => v - base[i])) > 25, `${name} is painted: ${c} / ${base}`);
			}
			await color(139.75, 35.68, 12);
			assert.match(await tap(139.77, 35.66), /^四角\s*Box · zone/);
			assert.match(await tap(139.75, 35.7), /^点\s*Box · spots/);
			assert.equal(await tap(139.83, 35.68), null);
			await page.evaluate(() => globe.unpick());
			await shot("tiles-mvt");
		}
		await off();
	});
	await step("tiles-xyz", async () => {
		let asked = 0;
		await page.context().route("**/xyz/*/*/*.png", (r) => {
			asked++;
			const [z, x, y] = r
				.request()
				.url()
				.match(/(\d+)\/(\d+)\/(\d+)\.png/)
				.slice(1)
				.map(Number);
			return z === 6 ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: "image/png", body: worldTile(z, x, y) });
		});
		await page.evaluate(async () => {
			const { fromQuery } = await import("/drop/tiles.ts");
			globe.setMercator(await fromQuery(new URLSearchParams("xyz=/xyz/{z}/{x}/{y}.png&xyzmax=7")));
		});
		// 10 度ごとの白い罫線を避けた所で見る
		for (const [lon, lat, zoom] of [
			[134, 34, 4],
			[14, 47, 4],
			[-105, 64, 5],
			[176, 14, 4],
			[25, -66, 5],
			[45, 41.8, 7.5],
			[-100, 65, 8],
			[179.5, 10, 8],
			[139.7, 35.6, 10],
		]) {
			const c = await color(lon, lat, zoom),
				want = worldColor(lon, lat);
			assert.ok(
				want.every((v, i) => Math.abs(v - c[i]) < 6),
				`${lon}, ${lat} at ${zoom}: ${c} / ${want}`,
			);
		}
		assert.ok(asked > 0);
		await page.evaluate(() => at(100, 50, 3.6));
		await shot("tiles-world");
		await off();
	});
	// 絵：左上が赤・右上が緑・左下が青・右下が黄の 4 色で、向きと位置を見る
	const four = (S) => (x, y) => (y < S / 2 ? (x < S / 2 ? [220, 30, 30] : [30, 200, 30]) : x < S / 2 ? [30, 30, 220] : [220, 220, 30]),
		[W0, S0, E0, N0] = BOX,
		mid = [(W0 + E0) / 2, (S0 + N0) / 2];
	const corners = async (zoom, [w, s, e, n] = BOX, name = "") => {
		for (const [u, v, want] of [
			[0.25, 0.75, [220, 30, 30]],
			[0.75, 0.75, [30, 200, 30]],
			[0.25, 0.25, [30, 30, 220]],
			[0.75, 0.25, [220, 220, 30]],
		]) {
			const c = await color(w + (e - w) * u, s + (n - s) * v, zoom);
			assert.ok(
				want.every((x, i) => Math.abs(x - c[i]) < 25),
				`${name} ${u}, ${v} at ${zoom}: ${c} / ${want}`,
			);
		}
	};
	const edge = async (name, zoom = 13) => {
		for (const [lon, lat] of [
			[W0 - 0.003, mid[1]],
			[E0 + 0.003, mid[1]],
			[mid[0], N0 + 0.003],
			[mid[0], S0 - 0.003],
		]) {
			const c = await color(lon, lat, zoom);
			assert.ok(Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) < 90, `${name} ends at its edge: ${c}`);
		}
	};
	await step("image-tiff", async () => {
		await off();
		assert.match(
			await page.evaluate((b) => drop("a.tif", b64(b)), await b64(geotiff(BOX, 800, four(800)))),
			/a\.tif: a picture on the map/,
		);
		assert.equal(await page.evaluate(() => !!globe.mercator.cog), false);
		for (const zoom of [9, 12, 14.5]) await corners(zoom, BOX, "tiff");
		await edge("tiff");
		await color(...mid, 11);
		await shot("image-tiff");
		await off();
	});
	await step("image-big-tiff", async () => {
		const S = 6000;
		await page.evaluate((b) => drop("big.tif", b64(b)), await b64(geotiff(BOX, S, four(S))));
		assert.ok(await page.evaluate(() => globe.mercator.cog?.above < globe.mercator.maxZoom));
		for (const zoom of [10, 13, 16]) await corners(zoom, BOX, "big");
		await off();
	});
	await step("image-photo", async () => {
		const f = await b64(png((x, y) => [...four(256)(x, y), 255]));
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 }));
		await page.evaluate((b) => drop("p.png", b64(b)), f);
		const b = await page.evaluate(() => globe.mercator.bounds),
			across = (b[2] - b[0]) * 111320 * Math.cos((35.68 * Math.PI) / 180),
			down = (b[3] - b[1]) * 111320;
		assert.ok(Math.abs(across / down - 1) < 0.01, `${across} x ${down}`);
		const half = await page.evaluate(async () => ((await import("/src/camera.ts")).metersPerPixel(11) * innerWidth) / 2);
		assert.ok(Math.abs(across / half - 1) < 0.01);
		for (const zoom of [9, 12]) await corners(zoom, b, "photo");
		await color((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, 11);
		await shot("image-photo");
		await off();
	});
	await step("image-kmz", async () => {
		const doc = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><GroundOverlay><name>old map</name><Icon><href>p.png</href></Icon><LatLonBox><north>${N0}</north><south>${S0}</south><east>${E0}</east><west>${W0}</west></LatLonBox></GroundOverlay><Placemark><name>P</name><Point><coordinates>139.85,35.68</coordinates></Point></Placemark></Document></kml>`;
		await page.evaluate(
			(b) => drop("o.kmz", b64(b)),
			await b64(zip({ "doc.kml": doc, "p.png": png((x, y) => [...four(256)(x, y), 255]) })),
		);
		for (const zoom of [10, 13]) await corners(zoom, BOX, "kmz");
		await edge("kmz");
		assert.ok(await red(139.85, 35.68, 13), "the point beside it");
		assert.equal(await page.evaluate(() => globe.local.count), 1);
		await off();
	});
	await step("image-gpkg", async () => {
		assert.match(await page.evaluate((b) => drop("r.gpkg", b64(b)), fixture("gpkg/tiny.gpkg")), /map tiles, zoom/);
		assert.ok(await page.evaluate(() => globe.mercator.type === "image" && globe.mercator.packed.keys.length > 0));
		await off();
	});
	await step("image-refused", async () => {
		assert.match(await page.evaluate((b) => drop("n.tif", b64(b)), await b64(geotiff(BOX, 64, four(64), 0))), /does not say where/);
		assert.match(await page.evaluate((b) => drop("c.tif", b64(b)), await b64(geotiff(BOX, 64, four(64), 2000))), /not supported/);
	});
	await step("image-cog-url", async () => {
		const body = geotiff(BOX, 800, four(800));
		await page.context().route("**/far.tif", (r) => {
			const m = r
				.request()
				.headers()
				.range?.match(/bytes=(\d+)-(\d*)/);
			if (!m) return r.fulfill({ body });
			const a = +m[1],
				b = Math.min(body.length - 1, m[2] ? +m[2] : 1e9);
			return r.fulfill({
				status: 206,
				headers: { "content-range": `bytes ${a}-${b}/${body.length}` },
				body: body.subarray(a, b + 1),
			});
		});
		await page.evaluate(async () => {
			const { fromQuery } = await import("/drop/tiles.ts");
			globe.setMercator(await fromQuery(new URLSearchParams("cog=/far.tif")));
		});
		await corners(12, BOX, "url");
		await off();
	});
	// 時刻で動く軌跡：その時刻の所に点が出て、線は通った所まで。地図の絵は描き直さない。閉じると時刻も戻る
	const iso = (s) => new Date(Date.parse("2026-01-01T00:00:00Z") + s * 1000).toISOString(),
		spot = (s, dx = 0, dy = 0) =>
			page.evaluate(
				async ([s, lon, lat, dx, dy]) => {
					globe.setRate(0);
					globe.setTime(Date.parse("2026-01-01T00:00:00Z") + s * 1000);
					const c = await globe.snapshot(),
						[x, y] = globe.project([lon, lat]);
					window.last = c;
					return [...c.getContext("2d").getImageData(Math.round(x + dx), Math.round(y + dy), 1, 1).data];
				},
				[s, 139.68 + (0.14 * s) / 3600, 35.62 + (0.12 * s) / 3600, dx, dy],
			),
		orange = (c) => c[0] > 220 && c[1] > 90 && c[1] < 170 && c[2] < 60;
	const track = `<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="35.68" lon="139.85"><name>W</name></wpt><trk><name>walk</name><trkseg><trkpt lat="35.62" lon="139.68"><time>${iso(0)}</time></trkpt><trkpt lat="35.74" lon="139.82"><time>${iso(3600)}</time></trkpt></trkseg></trk></gpx>`;
	await step("time-gpx", async () => {
		assert.match(await page.evaluate((t) => drop("t.gpx", t), track), /: 2 features/);
		assert.ok(await page.locator("#player").isVisible());
		assert.equal(await page.evaluate(() => globe.rate), 30);
		await page.evaluate(() => {
			globe.setLight(false);
			globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 });
		});
		await page.evaluate(() => globe.snapshot({ labels: false }).then(() => {}));
		await page.waitForTimeout(1500);
		const [paints, drawn, time] = await page.evaluate(async () => {
			let n = 0;
			const f = () => n++;
			globe.on("frame", f);
			const a = globe.stats.frames,
				t = globe.time;
			await new Promise((r) => setTimeout(r, 1500));
			return [globe.stats.frames - a, n, globe.time - t];
		});
		assert.ok(paints <= 2 && drawn > 10, `${paints} paints in ${drawn} frames`);
		assert.ok(time > 30000 && time < 60000, `${time} ms`);
		assert.ok(orange(await spot(1800)), "the dot is there");
		await shot("time-gpx");
		const along = (k) =>
			page.evaluate((k) => {
				const [x, y] = globe.project([139.68 + 0.14 * k, 35.62 + 0.12 * k]),
					d = last.getContext("2d").getImageData(Math.round(x) - 1, Math.round(y) - 1, 3, 3).data;
				return Array.from({ length: 9 }, (_, i) => [...d.slice(4 * i, 4 * i + 3)]);
			}, k);
		assert.ok((await along(0.25)).some(orange), "the way behind it");
		assert.ok(!(await along(0.75)).some(orange), "not the way ahead");
		assert.ok(await red(139.85, 35.68, 13), "the waypoint beside it");
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 }));
		await page.waitForTimeout(600);
		assert.match(await tap(139.75, 35.68), /^walk\s*t\.gpx/);
		await page.screenshot({ path: new URL("time-bar.png", out).pathname });
		await page.locator("#player button").first().click();
		assert.equal(await page.evaluate(() => globe.rate), 30);
		await page.locator("#player button").first().click();
		assert.equal(await page.evaluate(() => globe.rate), 0);
		await page.locator("#player input").fill("1000");
		assert.equal(await page.evaluate(() => globe.time), Date.parse(iso(3600)));
		await page.locator("#player .close").click();
		assert.ok(await page.locator("#player").isHidden());
		assert.ok(await page.evaluate(() => globe.live && !globe.local && globe.rate === 0));
		assert.equal(await page.locator("#files button").nth(1).isHidden(), true);
	});
	await step("time-kml", async () => {
		const t = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><Placemark><name>ride</name><gx:Track><when>${iso(0)}</when><when>${iso(3600)}</when><gx:coord>139.68 35.62 0</gx:coord><gx:coord>139.82 35.74 0</gx:coord></gx:Track></Placemark></Document></kml>`;
		await page.evaluate((t) => drop("r.kml", t), t);
		assert.ok(await page.locator("#player").isVisible());
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 }));
		assert.ok(orange(await spot(1800)));
		await page.locator("#player .close").click();
	});
	// KML 2.3 の、地図の図形のほか：隠した物の入り切り・時刻で出入り・絵の印・画面の絵・写真・空中の面・リンク
	await step("kml-super", async () => {
		// 2 段の SuperOverlay：引けば赤、寄れば緑（緑は、地図を動かしてから開く）。画面の絵は時刻で入れ替わる
		const box = (n, s, e, w) => `<north>${n}</north><south>${s}</south><east>${e}</east><west>${w}</west>`,
			over = (i, b) => `<GroundOverlay><Icon><href>${i}.png</href></Icon><LatLonBox>${b}</LatLonBox></GroundOverlay>`,
			all = box(35.8, 35.6, 139.9, 139.7),
			part = box(35.71, 35.69, 139.81, 139.79),
			year = (y) =>
				`<Folder><TimeSpan><begin>${y}</begin><end>${y + 1}</end></TimeSpan><ScreenOverlay><name>${y}</name><Icon><href>1.png</href></Icon></ScreenOverlay></Folder>`,
			doc = (t) => `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${t}</Document></kml>`,
			flat = (c) => png(() => c);
		await page.evaluate(
			(b) => drop("s.kmz", b64(b)),
			await b64(
				zip({
					"doc.kml": doc(
						`<NetworkLink><Region><LatLonAltBox>${part}</LatLonAltBox><Lod><minLodPixels>128</minLodPixels></Lod></Region><Link><href>1.kml</href></Link></NetworkLink>${over(0, all)}${year(2000)}${year(2001)}`,
					),
					"1.kml": doc(over(1, part)),
					"0.png": flat([220, 0, 0, 255]),
					"1.png": flat([0, 160, 0, 255]),
				}),
			),
		);
		const isGreen = (c) => c[1] > 120 && c[0] < 60;
		assert.ok(!isGreen(await color(139.8, 35.7, 9)), "red from afar");
		assert.ok(isGreen(await color(139.8, 35.7, 15)), "green up close");
		assert.ok(await red(139.75, 35.65, 15), "red beside it");
		for (const y of [2000, 2001]) {
			await page.evaluate((y) => (globe.setRate(0), globe.setTime(Date.UTC(y, 6))), y);
			await color(139.8, 35.7, 15);
			await page.waitForFunction(
				(y) =>
					[...document.querySelectorAll(".screens img")]
						.filter((i) => i.style.display !== "none")
						.map((i) => i.alt)
						.join() === String(y),
				y,
				{ timeout: 5000 },
			);
		}
		await page.evaluate(() => globe.setMercator(null)); // 敷いた絵は、次のファイルを開いても残る
	});
	await step("kml-besides", async () => {
		const pt = (name, lon, more = "") =>
				`<Placemark><name>${name}</name>${more}<Point><coordinates>${lon},35.68</coordinates></Point></Placemark>`,
			wrap = (t) => `<kml xmlns="http://www.opengis.net/kml/2.2" version="2.3.0"><Document>${t}</Document></kml>`,
			green = png(() => [0, 160, 0, 255]),
			isGreen = (c) => c[1] > 120 && c[0] < 60 && c[2] < 60,
			// 絵の印は字の層に在る
			seen = (lon) =>
				page.evaluate(async (lon) => {
					globe.jumpTo({ lon, lat: 35.68, zoom: 15, pitch: 0, bearing: 0 });
					window.last = await globe.snapshot({ labels: true });
					const [x, y] = globe.project([lon, 35.68]);
					return [...last.getContext("2d").getImageData(Math.round(x) - 8, Math.round(y), 1, 1).data];
				}, lon),
			icon = (n) => `<Style><IconStyle><scale>2</scale><Icon><href>${n}</href></Icon></IconStyle></Style>`,
			face = (z) =>
				`<outerBoundaryIs><LinearRing><coordinates>${[
					[139.748, 35.678],
					[139.752, 35.678],
					[139.752, 35.682],
					[139.748, 35.682],
					[139.748, 35.678],
				]
					.map((p) => [...p, z].join())
					.join(" ")}</coordinates></LinearRing></outerBoundaryIs>`,
			kmz = async (t) => page.evaluate((b) => drop("a.kmz", b64(b)), await b64(zip({ "doc.kml": wrap(t), "i.png": green })));
		// 隠した物：初めは出さず、印を入れると出る
		await kmz(pt("on", 139.75, icon("i.png")) + pt("off", 139.76, "<visibility>0</visibility>" + icon("i.png")));
		assert.ok(isGreen(await seen(139.75)), "the icon");
		assert.ok(!isGreen(await seen(139.76)), "hidden at first");
		await page.evaluate(() => document.querySelector("#files .veil input").click());
		await page.waitForFunction(() => /2 features/.test(said.at(-1)));
		assert.ok(isGreen(await seen(139.76)), "shown");
		await page.evaluate(() => document.querySelector("#files .veil input").click());
		await page.waitForFunction(() => /: 1 features/.test(said.at(-1)));
		// TimeSpan
		await kmz(
			pt("a", 139.75, `<TimeSpan><begin>2000</begin><end>2001</end></TimeSpan>${icon("i.png")}`) +
				pt("b", 139.76, "<TimeSpan><begin>2010</begin><end>2011</end></TimeSpan>") +
				`<Placemark><name>c</name><TimeSpan><begin>2010</begin><end>2011</end></TimeSpan><Style><PolyStyle><color>ff00a000</color></PolyStyle></Style><Polygon>${face(0)}</Polygon></Placemark>`,
		);
		assert.ok(await page.locator("#player").isVisible());
		assert.ok(await page.locator("#files .veil").isHidden());
		const when = async (t, lon) => {
			await page.evaluate((t) => (globe.setRate(0), globe.setTime(Date.parse(t))), t);
			await color(lon, 35.68, 15);
			await page.waitForTimeout(100);
			return seen(lon);
		};
		assert.ok(isGreen(await when("2000-06-01", 139.75)), "a in 2000");
		assert.ok(!isGreen(await when("2005-06-01", 139.75)), "nothing in 2005");
		await when("2005-06-01", 139.76);
		assert.ok(!(await red(139.76, 35.68, 15)), "no b in 2005");
		await when("2010-06-01", 139.7515);
		assert.ok(isGreen(await color(139.7515, 35.68, 15)), "the face in 2010");
		await when("2010-06-01", 139.76);
		assert.ok(await red(139.76, 35.68, 15), "b in 2010");
		await page.locator("#player .close").click();
		// 画面の絵と、写真
		await kmz(
			`<ScreenOverlay><name>legend</name><Icon><href>i.png</href></Icon><overlayXY x="0" y="1" xunits="fraction" yunits="fraction"/><screenXY x="0" y="1" xunits="fraction" yunits="fraction"/><size x="80" y="40" xunits="pixels" yunits="pixels"/></ScreenOverlay>
			<PhotoOverlay><name>photo</name><Icon><href>i.png</href></Icon><Point><coordinates>139.75,35.68</coordinates></Point></PhotoOverlay>`,
		);
		await page.waitForFunction(() => document.querySelector(".screens img")?.style.width === "80px");
		const box = await page.locator(".screens img").boundingBox();
		assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 80, 40]);
		await color(139.75, 35.68, 15);
		await page.mouse.click(480, 320);
		await page.waitForFunction(() => document.querySelector("#touched img")?.naturalWidth > 0);
		// 空中の面：海抜 300 m の面は、真下ではなく、上に見える
		await page.evaluate(
			(t) => drop("s.kml", t),
			wrap(
				`<Placemark><name>s</name><Style><PolyStyle><color>ff00ff00</color></PolyStyle></Style><Polygon><extrude>1</extrude><altitudeMode>absolute</altitudeMode>${face(300)}</Polygon></Placemark>`,
			),
		);
		assert.equal(await page.locator(".screens").count(), 0, "the legend goes with its file");
		const up = await page.evaluate(async () => {
			for (let i = 0; i < 3; i++) {
				globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 14.5, pitch: 60, bearing: 0 });
				window.last = await globe.snapshot({ labels: false });
			}
			const p = (lon, lat, h) => {
				const q = globe.projector().at(globe.place([lon, lat], h));
				return [...last.getContext("2d").getImageData(Math.round(q[0]), Math.round(q[1]), 1, 1).data];
			};
			return [p(139.75, 35.68, 300), p(139.75, 35.678, 150), p(139.75, 35.69, 300)];
		});
		await shot("kml-air");
		assert.ok(up[0][1] > 150 && up[0][0] < 90, `the top ${up[0]}`);
		assert.ok(up[1][1] > 90 && up[1][0] < 90, `the wall ${up[1]}`);
		assert.ok(!(up[2][1] > 150 && up[2][0] < 90), `beside ${up[2]}`);
		// ネットのリンクだけのファイル
		await page
			.context()
			.route("https://kml.test/**", (r) =>
				r.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "text/xml", body: wrap(pt("linked", 139.75)) }),
			);
		assert.match(
			await page.evaluate(
				(t) => drop("n.kml", t),
				wrap(`<NetworkLink><Link><href>https://kml.test/b.kml</href></Link></NetworkLink>`),
			),
			/: 1 features/,
		);
		await off();
	});
	await step("kml-photo", async () => {
		// 撮った所から東を向いた、緑の写真。上の半分だけ、左下から数えるタイルでも
		const green = png(() => [0, 220, 0, 255], 64),
			photo = (more, href) => `<PhotoOverlay><name>green</name><Icon><href>${href}</href></Icon>
				<Camera><longitude>139.75</longitude><latitude>35.68</latitude><altitude>40</altitude><heading>90</heading><tilt>90</tilt><altitudeMode>relativeToGround</altitudeMode></Camera>
				<ViewVolume><leftFov>-20</leftFov><rightFov>20</rightFov><bottomFov>-15</bottomFov><topFov>15</topFov><near>30</near></ViewVolume>${more}
				<Point><altitudeMode>relativeToGround</altitudeMode><coordinates>139.75,35.68,40</coordinates></Point></PhotoOverlay>`,
			put = async (name, files) => page.evaluate(([n, b]) => drop(n, b64(b)), [name, Buffer.from(zip(files)).toString("base64")]),
			look = (x, y) =>
				page.evaluate(
					async ([x, y]) => {
						window.last = await globe.snapshot({ labels: false });
						return [...last.getContext("2d").getImageData(x, y, 1, 1).data];
					},
					[x, y],
				),
			into = async (ask) => {
				for (let i = 0; ; i++) {
					await ask().catch(() => {});
					try {
						return await page.waitForSelector(".player.photo", { timeout: 12000 });
					} catch (e) {
						if (i > 2) throw e;
					}
				}
			},
			isGreen = (c) => c[1] > 180 && c[0] < 60 && c[2] < 60,
			until = async (x, y, want = true) => {
				for (let i = 0; i < 40; i++) {
					if (isGreen(await look(x, y)) === want) return true;
					await page.waitForTimeout(100);
				}
				return false;
			};
		await put("p.kmz", {
			"doc.kml": `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${photo("", "i.png")}</Document></kml>`,
			"i.png": green,
		});
		// 外から：西の上から見ると、東の 30 m 先に立っている
		await page.evaluate(() => globe.jumpTo({ lon: 139.75033, lat: 35.68, zoom: 19, pitch: 70, bearing: 90 }));
		const up = await page.evaluate(async () => {
			await globe.snapshot({ labels: false });
			const g = globe.heightAt([139.75, 35.68]) ?? 0,
				q = globe.projector().at(globe.place([139.75 + 30 / (111320 * Math.cos((35.68 * Math.PI) / 180)), 35.68], g + 40));
			return [Math.round(q[0]), Math.round(q[1])];
		});
		if (up[0] > 0 && up[0] < 960 && up[1] > 0 && up[1] < 640) assert.ok(await until(...up), "the photo stands in the scene");
		// 札から中へ
		const before = await page.evaluate(() => (globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 15, pitch: 0, bearing: 0 }), globe.view));
		await page.evaluate(() => globe.snapshot({ labels: false }));
		// 印と写真の読み手は、ファイルを開いた後に届く：札が出るまで押し直す
		for (let i = 0; i < 20 && !(await page.locator("#touched .into").isVisible()); i++) {
			await page.mouse.click(480, 320);
			await page.waitForTimeout(500);
		}
		await into(() => page.locator("#touched .into").click({ timeout: 3000 }));
		assert.ok(await until(480, 320), "inside: the photo in the middle");
		assert.ok(!isGreen(await look(4, 4)), "inside: the corner is outside the photo");
		await shot("kml-photo");
		await page.locator(".photo input").evaluate((r) => ((r.value = "0"), r.oninput()));
		assert.ok(await until(480, 320, false), "the photo is clear");
		await page.locator(".photo input").evaluate((r) => ((r.value = "1"), r.oninput()));
		const fov = await page.evaluate(() => globe.gaze.fov);
		await page.mouse.move(480, 320);
		await page.mouse.wheel(0, -300);
		await page.waitForFunction((f) => globe.gaze.fov < f - 1, fov);
		await page.keyboard.press("Escape");
		await page.waitForFunction((v) => Math.abs(globe.view.zoom - v.zoom) < 1e-6 && Math.abs(globe.view.lon - v.lon) < 1e-9, before);
		assert.ok(Math.abs((await page.evaluate(() => globe.gaze.fov)) - 50) < 1e-6, "the usual angle again");
		assert.equal(await page.locator(".photo").count(), 0);
		// タイルの写真（.kml を縮めただけの .zip）
		await page.context().route("https://photo.test/**", (r) => {
			const [, l, , y] = new URL(r.request().url()).pathname.split("/").map((s) => parseInt(s)),
				c = l === 1 && y === 1 ? [0, 220, 0, 255] : [200, 0, 200, 255];
			return r.fulfill({
				headers: { "access-control-allow-origin": "*" },
				contentType: "image/png",
				body: Buffer.from(png(() => c)),
			});
		});
		await put("p.kml.zip", {
			"p.kml": `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${photo(
				"<ImagePyramid><tileSize>256</tileSize><maxWidth>512</maxWidth><maxHeight>512</maxHeight><gridOrigin>lowerLeft</gridOrigin></ImagePyramid><shape>cylinder</shape>",
				"https://photo.test/$[level]/$[x]/$[y]",
			)}</Document></kml>`,
			"__MACOSX/._p.kml": Buffer.from("x"),
		});
		await into(() => page.evaluate(() => document.dispatchEvent(new CustomEvent("photo", { detail: 0 }))));
		assert.ok(await until(480, 200), "the upper tiles");
		assert.ok(!isGreen(await look(480, 440)), "the lower tiles");
		await shot("kml-photo-tiles");
		await off();
		assert.equal(await page.locator(".photo").count(), 0, "the photo goes with its file");
		assert.ok(Math.abs((await page.evaluate(() => globe.gaze.fov)) - 50) < 1e-6);
	});
	await step("time-czml", async () => {
		const sat = [];
		for (let i = 0; i <= 60; i++) sat.push(i * 60, 139.75 - 60 + i * 2, 20, 8e6);
		const l = [
			{
				id: "document",
				version: "1.0",
				clock: { interval: `${iso(0)}/${iso(3600)}`, currentTime: iso(600), multiplier: 60, range: "CLAMPED" },
			},
			{
				id: "sat",
				name: "衛星",
				position: { epoch: iso(0), cartographicDegrees: sat },
				point: { pixelSize: 14, color: { rgba: [255, 127, 14, 255] } },
				path: { width: 3, leadTime: 600, trailTime: 600, material: { solidColor: { color: { rgba: [0, 220, 0, 255] } } } },
				label: { text: "SAT", pixelOffset: { cartesian2: [0, -18] } },
			},
		];
		await page.evaluate((t) => drop("s.czml", t), JSON.stringify(l));
		await page.waitForTimeout(300);
		const at = await page.evaluate(async () => {
			globe.setRate(0);
			globe.setTime((globe.timeAt = Date.parse("2026-01-01T00:30:00Z")));
			globe.jumpTo({ lon: 139.75, lat: 20, zoom: 1.2, pitch: 0, bearing: 0 });
			window.last = await globe.snapshot();
			const p = (h) => {
				const q = globe.projector().at(globe.place([139.75 + h, 20], 8e6));
				const d = last.getContext("2d").getImageData(Math.round(q[0]), Math.round(q[1]), 1, 1).data;
				return [...d];
			};
			return [p(0), p(12)];
		});
		assert.ok(orange(at[0]), `the satellite ${at[0]}`);
		assert.ok(at[1][1] > 180 && at[1][0] < 80, `its way ahead ${at[1]}`);
		await shot("time-czml");
		await page.evaluate(() => {
			globe.setTime(Date.parse("2026-01-01T00:59:59Z"));
			globe.setRate(60, { start: 0, end: Date.parse("2026-01-01T01:00:00Z"), loop: false });
		});
		await page.waitForTimeout(600);
		assert.equal(await page.evaluate(() => globe.rate), 0);
		assert.equal(await page.evaluate(() => globe.time), Date.parse("2026-01-01T01:00:00Z"));
		await page.evaluate((k) => drop("a.kml", k), kml);
		assert.ok(await page.locator("#player").isHidden());
		assert.ok(await page.evaluate(() => globe.live));
		await page.evaluate(() => globe.setLocal(null));
	});
	// 立体：斜めから見て、壁と屋根の画素を見る。画面の点は、地点と海抜の高さから
	const look = (view, spots) =>
			page.evaluate(
				async ([view, spots]) => {
					for (let i = 0; i < 2; i++) {
						globe.jumpTo(view);
						window.last = await globe.snapshot({ labels: false });
					}
					return spots.map(([lon, lat, h]) => {
						const [x, y] = globe.project([lon, lat], h),
							d = last.getContext("2d").getImageData(Math.round(x), Math.round(y), 1, 1).data;
						return [d[0], d[1], d[2], x, y, globe.heightAt([lon, lat])];
					});
				},
				[view, spots],
			),
		crimson = (c) => c[0] > c[1] + 50 && c[0] > c[2] + 50,
		HERE = [139.7671, 35.6812],
		M = 1 / 111320,
		ground = () => page.evaluate((p) => globe.heightAt(p) ?? 0, HERE),
		square = ([x, y], r) => [
			[
				[x - r, y - r],
				[x + r, y - r],
				[x + r, y + r],
				[x - r, y + r],
				[x - r, y - r],
			],
		],
		view = (o = {}) => ({ lon: HERE[0], lat: HERE[1], zoom: 17, pitch: 60, bearing: 0, ...o });
	const click = async ([, , , x, y]) => {
		await page.mouse.click(x, y);
		await page.waitForTimeout(700);
		return page.evaluate(() => {
			const b = document.getElementById("touched");
			return b.hidden ? null : b.innerText;
		});
	};
	await step("solid-house", async () => {
		await off();
		const far = [HERE[0] + 200 * M, HERE[1]];
		await page.evaluate(
			(t) => drop("h.geojson", t),
			JSON.stringify({
				type: "FeatureCollection",
				features: [
					{
						type: "Feature",
						properties: { name: "塔", height: 90, fill: "#00c000" },
						geometry: { type: "Polygon", coordinates: square(HERE, 30 * M) },
					},
					{
						type: "Feature",
						properties: { name: "低い", height: "12m" },
						geometry: { type: "Polygon", coordinates: square(far, 20 * M) },
					},
				],
			}),
		);
		assert.equal(await page.evaluate(() => globe.local?.raise.mode ?? said.at(-1)), "ground");
		await look(view(), []);
		const g = await ground(),
			south = HERE[1] - 30 * M,
			[wall, roof, above] = await look(view(), [
				[HERE[0], south, g + 50],
				[HERE[0], HERE[1], g + 90],
				[HERE[0], HERE[1] + 30 * M, g + 130],
			]);
		await shot("solid-house");
		assert.ok(green(wall), `wall ${wall}`);
		assert.ok(green(roof), `roof ${roof}`);
		assert.ok(!green(above), `above ${above}`);
		assert.match(await click(wall), /^塔/);
		assert.match(await click(roof), /^塔/);
		assert.equal(await click(above), null);
		await page.evaluate(() => globe.setOverlays(false));
		assert.ok(!green((await look(view(), [[HERE[0], south, g + 50]]))[0]), "hidden with the data");
		await page.evaluate(() => {
			globe.setOverlays(true);
			globe.setLocal(null);
		});
		assert.ok(!green((await look(view(), [[HERE[0], south, g + 50]]))[0]), "closed");
	});
	await step("solid-large", async () => {
		await off();
		await page.evaluate(
			([x, y, m]) => {
				const l = [],
					n = 110;
				for (let i = 0; i < n; i++)
					for (let j = 0; j < n; j++) {
						const a = [],
							u = x + (i - n / 2) * 60 * m,
							v = y + (j - n / 2) * 60 * m;
						for (let k = 0; k <= 64; k++)
							a.push([u + 18 * m * Math.cos((k / 32) * Math.PI), v + 18 * m * Math.sin((k / 32) * Math.PI)]);
						a[64] = a[0];
						l.push({
							type: "Feature",
							properties: { name: `${i}-${j}`, height: 20 + ((i * 7 + j * 3) % 60), fill: "#00c000" },
							geometry: { type: "Polygon", coordinates: [a] },
						});
					}
				return drop("l.geojson", JSON.stringify({ type: "FeatureCollection", features: l }));
			},
			[...HERE, M],
		);
		assert.equal(await page.evaluate(() => !!globe.local.body), true);
		await page.evaluate(() => {
			globe.setLight(true);
			globe.setTime(Date.parse("2026-06-21T06:30:00Z"));
		});
		const t = Date.now();
		await look(view(), []);
		const g = await ground(),
			[wall] = await look(view(), [[HERE[0], HERE[1] - 17 * M, g + 15]]);
		await shot("solid-large");
		assert.ok(green(wall), `${wall} after ${Date.now() - t} ms`);
		assert.match(await click(wall), /^55-55/);
		await page.evaluate(() => {
			globe.setLight(false);
			globe.setTime(null);
		});
		await off();
	});
	await step("solid-plane", async () => {
		await off();
		const l = [
			[0, 20000],
			[1, 60000],
		].map(([i, height]) => ({
			type: "Feature",
			properties: { name: `県${i}`, height, fill: i ? "#0000ff" : "#00c000" },
			geometry: { type: "Polygon", coordinates: square([139 + i, 36], 0.4) },
		}));
		await page.evaluate((t) => drop("p.geojson", t), JSON.stringify({ type: "FeatureCollection", features: l }));
		assert.equal(await page.evaluate(() => globe.local.raise.mode), "plane");
		const at = { lon: 139.5, lat: 36, zoom: 8, pitch: 50, bearing: 0 },
			[a, b, c] = await look(at, [
				[139, 35.6, 12000],
				[140, 35.6, 40000],
				[140, 36, 62000],
			]);
		await shot("solid-plane");
		assert.ok(green(a), `${a}`);
		assert.ok(blue(b), `${b}`);
		assert.ok(blue(c), `${c}`);
		assert.match(await click(b), /^県1/);
		await off();
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.ok(!blue((await look(at, [[140, 35.6, 40000]]))[0]), "closed");
	});
	const model = async (name, bytes) => {
		await page.evaluate(() => {
			globe.setTime(null);
			globe.setLight(false);
			globe.jumpTo({ lon: 139.7671, lat: 35.6812, zoom: 17, pitch: 0, bearing: 0 });
		});
		return page.evaluate(([n, b]) => drop(n, b64(b)), [name, Buffer.from(bytes).toString("base64")]);
	};
	for (const how of ["plain", "meshopt", "draco"])
		await step("model-" + how, async () => {
			await off();
			assert.match(await model("a.glb", await box(60, 90, 60, how)), /a\.glb: a 3D model/);
			await page.waitForTimeout(2500);
			assert.ok(await page.evaluate(() => globe.view.zoom > 16));
			await look(view(), []);
			const g = await ground(),
				[south, roof, east] = await look(view({ bearing: 0 }), [
					[HERE[0], HERE[1] - 30 * M, g + 40],
					[HERE[0], HERE[1], g + 90],
					[HERE[0] + 60 * M, HERE[1] - 30 * M, g + 40],
				]);
			await shot("model-" + how);
			assert.ok(blue(south), `the front, to the south ${south}`);
			assert.ok(crimson(roof), `roof ${roof}`);
			assert.ok(!blue(east) && !crimson(east), `beside ${east}`);
			await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
			assert.ok(!blue((await look(view(), [[HERE[0], HERE[1] - 30 * M, g + 40]]))[0]), "closed");
		});
	await step("model-czml", async () => {
		await off();
		const src = "data:model/gltf-binary;base64," + Buffer.from(await box(30, 45, 30)).toString("base64"),
			pos = [];
		for (const s of [0, 60]) pos.push(s, HERE[0] + (s - 30) * 10 * M, HERE[1], 0);
		const l = [
			{ id: "document", version: "1.0", clock: { interval: `${iso(0)}/${iso(60)}`, currentTime: iso(0), multiplier: 1 } },
			{
				id: "car",
				name: "車",
				position: { epoch: iso(0), cartographicDegrees: pos },
				orientation: { velocityReference: "#position" },
				model: { gltf: src, scale: 2, heightReference: "CLAMP_TO_GROUND" },
			},
		];
		await page.evaluate((t) => drop("m.czml", t), JSON.stringify(l));
		await page.waitForTimeout(1500);
		const then = async (s) => {
			await page.evaluate(
				(t) => {
					globe.setRate(0);
					globe.setTime(t);
				},
				Date.parse(iso(s)),
			);
			await look(view(), []);
			const g = await ground();
			return look(view(), [
				[HERE[0], HERE[1] - 30 * M, g + 40],
				[HERE[0], HERE[1], g + 90],
			]);
		};
		const [side, roof] = await then(30);
		await shot("model-czml");
		assert.ok(crimson(side), `its side, to the south ${side}`);
		assert.ok(crimson(roof), `twice the size ${roof}`);
		assert.ok(!crimson((await then(10))[0]), "it was elsewhere");
		await page.locator("#player .close").click();
	});
	// 取っ手：つまんで動かし、大きさを変え、✓ で消す
	const knob = async (name, dx, dy) => {
		const k = page.locator(".handles ." + name).first(),
			b = await k.boundingBox(),
			x = b.x + b.width / 2,
			y = b.y + b.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + dx / 2, y + dy / 2);
		await page.mouse.move(x + dx, y + dy);
		await page.mouse.up();
	};
	await step("handles-model", async () => {
		await off();
		await model("a.glb", await box(60, 90, 60));
		await page.waitForTimeout(2500);
		assert.ok(await page.locator(".handles").isVisible());
		await look(view({ pitch: 0 }), []);
		await page.waitForTimeout(200);
		await page.screenshot({ path: new URL("handles-model.png", out).pathname });
		const pose = () =>
				page.evaluate(() => {
					const [s] = globe.solids,
						{ at, turn } = s.pose;
					return { at: [...at], size: turn.reduce((n, v) => n + v * v, 0) };
				}),
			a = await pose(),
			px = await page.evaluate((p) => globe.project(p), a.at);
		await knob("move", 100, 0);
		const b = await pose(),
			to = await page.evaluate((p) => globe.project(p), b.at);
		assert.ok(Math.abs(to[0] - px[0] - 100) < 4 && Math.abs(to[1] - px[1]) < 4, `${px} ${to}`);
		const s = await page.locator(".handles .size").boundingBox(),
			far = s.x + s.width / 2 - to[0];
		await knob("size", far, 0);
		assert.ok(Math.abs((await pose()).size - 2) < 0.1, `twice: ${(await pose()).size}`);
		await page.locator(".handles button").click();
		assert.equal(await page.locator(".handles").count(), 0);
		await page.evaluate(() => [...document.querySelectorAll("#files button")].find((b) => /Move or/.test(b.textContent)).click());
		assert.equal(await page.locator(".handles").count(), 1);
		await page.evaluate((k) => drop("a.kml", k), kml);
		assert.equal(await page.locator(".handles").count(), 0);
	});
	await step("handles-photo", async () => {
		await off();
		const f = await b64(png((x, y) => [...four(256)(x, y), 255]));
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 }));
		await page.evaluate((b) => drop("p.png", b64(b)), f);
		await page.locator(".handles").waitFor();
		await page.waitForTimeout(2000);
		const was = await page.evaluate(() => globe.mercator.bounds);
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 10.5, pitch: 0, bearing: 0 }));
		await page.waitForTimeout(300);
		await knob("move", 80, 0);
		await page.screenshot({ path: new URL("handles-photo.png", out).pathname });
		await page.waitForFunction(() => globe.mercator, null, { timeout: 15000 });
		const b = await page.evaluate(() => globe.mercator.bounds);
		assert.ok(b[0] > was[0] + 0.02 && Math.abs(b[2] - b[0] - was[2] + was[0]) < 0.003, `${was} / ${b}`);
		await corners(11, b, "moved");
		await page.evaluate(() => globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 10.5, pitch: 0, bearing: 0 }));
		await page.waitForTimeout(300);
		await knob("corner", -60, -40);
		await page.waitForFunction(() => globe.mercator, null, { timeout: 15000 });
		const c = await page.evaluate(() => globe.mercator.bounds);
		assert.ok(c[0] < b[0] - 0.02 && c[3] > b[3] + 0.01, `${b} / ${c}`);
		await page.evaluate(() => [...document.querySelectorAll("#files button")].find((b) => /Close p/.test(b.textContent)).click());
		assert.equal(await page.locator(".handles").count(), 0);
	});
	await step("points-as", async () => {
		await off();
		await page.evaluate(() => {
			const l = [];
			for (let i = 0; i < 900; i++) {
				const a = i * 2.39996,
					r = 0.03 * Math.sqrt(i / 900);
				l.push({
					type: "Feature",
					properties: { name: "p" + i },
					geometry: { type: "Point", coordinates: [139.75 + r * Math.cos(a), 35.68 + r * Math.sin(a)] },
				});
			}
			l.push({ type: "Feature", properties: { name: "alone" }, geometry: { type: "Point", coordinates: [139.85, 35.68] } });
			return drop("many.geojson", JSON.stringify({ type: "FeatureCollection", features: l }));
		});
		const pick = page.locator("#files select"),
			see = async (lon, lat, zoom) => {
				const c = await color(lon, lat, zoom);
				return c;
			};
		const plain = await see(139.75, 35.62, 10.5);
		await pick.selectOption("heat");
		await page.waitForFunction(() => globe.swarm?.veil?.pipes);
		const mid = await see(139.75, 35.68, 10.5);
		await shot("points-heat");
		assert.ok(mid[0] > mid[2] + 60, `hot in the middle ${mid}`);
		assert.ok(Math.hypot(...(await see(139.75, 35.62, 10.5)).map((v, i) => v - plain[i])) < 25, "nothing far from the points");
		await pick.selectOption("groups");
		await page.waitForFunction(() => globe.drawings.size);
		await page.evaluate(() => globe.jumpTo({ lon: 139.78, lat: 35.68, zoom: 10.5, pitch: 0, bearing: 0 }));
		await page.waitForTimeout(600);
		await page.evaluate(async () => {
			window.last = await globe.snapshot();
		});
		await shot("points-groups");
		const [x, y] = await page.evaluate(() => globe.project([139.75, 35.68]));
		assert.match(await tap(139.85, 35.68), /^alone/);
		await page.mouse.click(x, y);
		await page.waitForTimeout(2500);
		assert.ok((await page.evaluate(() => globe.view.zoom)) > 11.4, "flies in");
		await pick.selectOption("dots");
		assert.ok(await page.evaluate(() => !globe.drawings.size && !globe.swarm));
		assert.ok(await red(139.85, 35.68, 13), "the dots are back");
	});
	// KTX2 の絵：左上が赤・右上が緑・左下が青・右下が黄（上が北）
	for (const kind of ["etc1s", "uastc"])
		await step("ktx2-" + kind, async () => {
			await off();
			assert.match(
				await model("k.glb", board(100, readFileSync(new URL(`./fixtures/${kind}.ktx2`, import.meta.url)))),
				/a 3D model on the map$/,
			);
			await page.waitForTimeout(2500);
			await look(view({ pitch: 0 }), []);
			const g = (await ground()) + 200,
				q = await look(
					view({ pitch: 0 }),
					[
						[-1, 1],
						[1, 1],
						[-1, -1],
						[1, -1],
					].map(([x, y]) => [HERE[0] + 25 * M * x, HERE[1] + 25 * M * y, g]),
				);
			await shot("ktx2-" + kind);
			const kinds = q.map((c) =>
				[0, 1, 2].map((i) => (c[i] > (Math.max(...c.slice(0, 3)) + Math.min(...c.slice(0, 3))) / 2 ? 1 : 0)).join(""),
			);
			assert.deepEqual(kinds, ["100", "010", "001", "110"], JSON.stringify(q));
		});
	await step("ktx2-broken", async () => {
		await off();
		const b = readFileSync(new URL("./fixtures/etc1s.ktx2", import.meta.url));
		b.fill(255, 60);
		assert.match(await model("k.glb", board(100, b)), /a 3D model/);
		assert.equal(await page.evaluate(() => globe.solids.size), 1);
	});
	// 動く模型：青い箱が、赤い箱の上から東へ 2 秒で 60 m
	for (const skin of [false, true])
		await step(skin ? "dance-skin" : "dance", async () => {
			await off();
			await model("d.glb", mover(30, 60, { clips: 2, skin }));
			await page.waitForTimeout(1500);
			const bar = page.locator("#dance"),
				play = bar.locator("button");
			assert.equal(await play.innerText(), "❚❚");
			const bent = () => page.evaluate(() => [...globe.solids][0].mesh.bent),
				a = await bent();
			await page.waitForTimeout(1500);
			assert.ok((await bent()) > a + 2, "it moves by itself");
			await play.click();
			assert.equal(await play.innerText(), "▶");
			const b = await bent();
			await page.waitForTimeout(400);
			assert.equal(await bent(), b, "paused");
			await look(view({ pitch: 0 }), []);
			const g = await ground();
			await bar.locator("select").selectOption("1");
			const [over, east] = await look(view({ pitch: 0 }), [
				[HERE[0], HERE[1], g + 60],
				[HERE[0] + 30 * M, HERE[1], g + 60],
			]);
			assert.ok(blue(over), `at the start ${over}`);
			assert.ok(!blue(east), `${east}`);
			await play.click();
			await page.waitForFunction(() => [...globe.solids][0].mesh.bent > 0);
			await page.waitForTimeout(900);
			await play.click();
			await look(view({ pitch: 45 }), []);
			await shot(skin ? "dance-skin" : "dance");
			await page.evaluate((k) => drop("a.kml", k), kml);
			assert.equal(await bar.count(), 0);
			assert.ok(!(await page.evaluate(() => document.body.classList.contains("playing"))));
		});
	await step("dance-czml", async () => {
		for (const run of [true, false]) {
			await off();
			const l = [
				{ id: "document", version: "1.0" },
				{
					id: "m",
					position: { cartographicDegrees: [...HERE, 0] },
					model: {
						gltf: "data:model/gltf-binary;base64," + Buffer.from(mover(30, 60)).toString("base64"),
						heightReference: "CLAMP_TO_GROUND",
						...(run ? {} : { runAnimations: false }),
					},
				},
			];
			await page.evaluate((t) => drop("m.czml", t), JSON.stringify(l));
			await page.evaluate((h) => globe.jumpTo({ lon: h[0], lat: h[1], zoom: 17, pitch: 0, bearing: 0 }), HERE);
			await page.waitForFunction(() => globe.solids.size === 1);
			await page.waitForTimeout(1500);
			const bent = () => page.evaluate(() => [...globe.solids][0].mesh.bent),
				a = await bent();
			await page.waitForTimeout(1500);
			assert.equal((await bent()) > a + 2, run, `runAnimations ${run}`);
		}
	});
	// 時刻で出たり消えたりする面と、空中の線
	await step("moments", async () => {
		await off();
		const face = (id, x, rgba, from, to) => ({
			id,
			name: id,
			availability: `${iso(from)}/${iso(to)}`,
			polygon: {
				positions: {
					cartographicDegrees: square([x, 35.68], 0.03)
						.flat()
						.flatMap((p) => [...p, 0]),
				},
				material: { solidColor: { color: { rgba } } },
			},
		});
		const l = [
			{ id: "document", version: "1.0", clock: { interval: `${iso(0)}/${iso(200)}`, currentTime: iso(10), multiplier: 10 } },
			face("前", 139.7, [0, 192, 0, 255], 0, 100),
			face("後", 139.8, [0, 0, 255, 255], 100, 200),
			{
				id: "空",
				polyline: {
					positions: { cartographicDegrees: [139.65, 35.74, 3000, 139.85, 35.74, 3000] },
					width: 6,
					material: { solidColor: { color: { rgba: [255, 0, 0, 255] } } },
				},
			},
		];
		assert.match(await page.evaluate((t) => drop("t.czml", t), JSON.stringify(l)), /t\.czml/);
		const then = async (s) => {
			await page.evaluate(
				(t) => {
					globe.setRate(0);
					globe.setTime(t);
				},
				Date.parse(iso(s)),
			);
			await page.evaluate(() => globe.snapshot());
			await page.waitForTimeout(300);
			return [await color(139.7, 35.68, 11), await color(139.8, 35.68, 11)];
		};
		let [a, b] = await then(50);
		assert.ok(green(a), `first ${a}`);
		assert.ok(!blue(b), `not yet ${b}`);
		[a, b] = await then(150);
		assert.ok(!green(a), `gone ${a}`);
		assert.ok(blue(b), `second ${b}`);
		assert.match(await tap(139.8, 35.68), /^後/);
		await page.evaluate(async () => {
			window.last = await globe.snapshot();
		});
		await shot("moments");
		await page.locator("#player .close").click();
	});
	await step("model-refused", async () => {
		assert.match(
			await page.evaluate(() =>
				drop("a.gltf", JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "a.bin" }], meshes: [] })),
			),
			/one \.glb/,
		);
	});
	// 点群：緑の塔。座標系が無ければ、見ている所から平面直角の系を推す。節を全部読み終えてから見る
	const settled = () => page.waitForFunction(() => globe.swarm && !globe.swarm.busy && globe.swarm.points > 0, null, { timeout: 60000 }),
		tower = (g, o, h = 120) => las(block([...crsFromWKT(epsgToWKT(6677)).fromLonLat(HERE), g], 60, h, 0.5, [0, 192, 0]), o);
	for (const [name, o, wrap] of [
		["las", { epsg: 6677 }],
		["guess", {}],
		["zip", { epsg: 6677 }, (b) => zip({ "a/09.las": b })],
	])
		await step(`cloud-${name}`, async () => {
			await off();
			await look(view(), []);
			const g = await ground(),
				b = tower(g, o);
			await page.evaluate(([n, b]) => drop(n, b64(b)), [wrap ? "a.zip" : "t.las", (wrap ? wrap(b) : b).toString("base64")]);
			assert.match(
				await page.evaluate(() => said.at(-1)),
				name === "guess" ? /zone 9 \(EPSG:6677\)/ : /: a point cloud, [\d,]+ points$/,
			);
			await look(view(), []);
			await settled();
			const [wall, roof, above] = await look(view(), [
				[HERE[0], HERE[1] - 30 * M, g + 60],
				[HERE[0], HERE[1], g + 120],
				[HERE[0], HERE[1] + 30 * M, g + 170],
			]);
			await shot(`cloud-${name}`);
			assert.ok(green(wall), `wall ${wall}`);
			assert.ok(green(roof), `roof ${roof}`);
			assert.ok(!green(above), `above ${above}`);
			await page.evaluate(() => {
				globe.setOverlays(false);
			});
			assert.ok(!green((await look(view(), [[HERE[0], HERE[1], g + 120]]))[0]), "hidden");
			await page.evaluate(() => {
				globe.setOverlays(true);
				document.querySelectorAll("#files button")[1].click();
			});
			assert.ok(await page.evaluate(() => !globe.swarm));
			assert.ok(!green((await look(view(), [[HERE[0], HERE[1], g + 120]]))[0]), "closed");
		});
	await step("cloud-nowhere", async () => {
		await page.evaluate(() => globe.jumpTo({ lon: 0, lat: 0, zoom: 5 }));
		await page.evaluate((b) => drop("t.las", b64(b)), las([[0, 0, 0, 1, 2, 3]]).toString("base64"));
		assert.match(await page.evaluate(() => said.at(-1)), /no coordinate system/);
	});
	// COPC：LAZ の節を範囲で読む。楕円体の高さなので、地面に合わせる
	const copc = () => readFileSync(new URL("../../packages/globe/tests/fixtures/copc/ellipsoid.copc.laz", import.meta.url)),
		spread = async (name) => {
			await page.evaluate(() => {
				const [w, s, e, n] = globe.swarm.info.bounds;
				globe.jumpTo({ lon: (w + e) / 2, lat: (s + n) / 2, zoom: 17.5, pitch: 60, bearing: 20 });
			});
			await page.evaluate(async () => {
				for (let i = 0; i < 3; i++) {
					window.last = await globe.snapshot({ labels: false });
					await new Promise((r) => setTimeout(r, 600));
				}
			});
			await settled();
			await page.evaluate(async () => {
				window.last = await globe.snapshot({ labels: false });
			});
			await shot(name);
			assert.ok((await page.evaluate(() => globe.swarm.points)) > 20000);
		};
	await step("cloud-copc", async () => {
		await page.evaluate((b) => drop("e.copc.laz", b64(b)), copc().toString("base64"));
		assert.match(await page.evaluate(() => said.at(-1)), /100,000 points$/);
		await spread("cloud-copc");
		await page.evaluate(() => globe.setSwarm(null));
	});
	await step("cloud-laz-whole", async () => {
		const b = copc();
		b.write("xxxx", 377);
		await page.evaluate((b) => drop("e.laz", b64(b)), b.toString("base64"));
		assert.match(await page.evaluate(() => said.at(-1)), /100,000 points$/);
		await spread("cloud-laz");
		await page.evaluate(() => globe.setSwarm(null));
	});
	// 国の形：面の境をまたぐ大きい地物が、引いても寄っても、内と外で正しい
	await step("countries", async () => {
		await page.evaluate((b) => drop("countries.fgb", b64(b)), fixture("fgb/countries.fgb"));
		for (const [lon, lat, want] of [
			[100, 60, true],
			[-100, 40, true],
			[135, -25, true],
			[-30, 30, false],
			[80, -30, false],
			[125, 28, false],
			[-62, 58, false],
			[25, 0, true],
		])
			for (const zoom of [3.7, 7]) assert.equal(await red(lon, lat, zoom), want, `${lon}, ${lat} at zoom ${zoom}`);
		await page.evaluate(() => at(60, 50, 3.7));
		await shot("drop-countries");
	});
	// 大きいファイル：引いても（間引いた形）、寄っても（升ごと）描く
	await step("large", async () => {
		await page.evaluate(() => {
			const l = [];
			for (let i = 0; i < 160; i++)
				for (let j = 0; j < 100; j++) {
					const a = [];
					for (let k = 0; k <= 40; k++)
						a.push([130 + i * 0.1 + 0.04 * Math.cos((k / 20) * Math.PI), 31 + j * 0.1 + 0.04 * Math.sin((k / 20) * Math.PI)]);
					a[40] = a[0];
					l.push({ type: "Feature", properties: { i, j }, geometry: { type: "Polygon", coordinates: [a] } });
				}
			return drop("large.geojson", JSON.stringify({ type: "FeatureCollection", features: l }));
		});
		assert.equal(await page.evaluate(() => globe.local.levels.length), 2);
		for (const zoom of [8, 11, 14]) {
			assert.ok(await red(138, 36, zoom), `inside at zoom ${zoom}`);
			assert.ok(!(await red(138.05, 36.05, zoom)), `between at zoom ${zoom}`);
		}
		await page.evaluate(() => at(138, 36, 5.5));
		await shot("drop-large");
	});
	// URL で開く：ファイル・種類の書いていない JSON・模型・フィーチャーサービス・WMS・WMTS・IIIF。置き場は作り物
	const WEB = "https://files.example/",
		web = (path, f) =>
			page.context().route(WEB + path, async (r) => {
				const v = await f(new URL(r.request().url()));
				return r.fulfill(
					typeof v === "object" && !Buffer.isBuffer(v)
						? { json: v, headers: { "Access-Control-Allow-Origin": "*" } }
						: { body: v, headers: { "Access-Control-Allow-Origin": "*" } },
				);
			});
	const open = (path, spot = null, stay = false) =>
			page.evaluate(
				async ([u, spot, stay]) => {
					said.length = 0;
					await openers.url(u, spot, stay);
					return said.filter(Boolean).at(-1);
				},
				[WEB + path, spot, stay],
			),
		credited = (t) => page.evaluate((t) => globe.attribution.some((c) => c.text.includes(t)), t);
	const query = (q) =>
			page.evaluate(async (q) => {
				const { fromQuery } = await import("/drop/tiles.ts");
				globe.setMercator(await fromQuery(new URLSearchParams(q)));
			}, q),
		plot = (id, [w, s, e, n] = BOX) => ({
			type: "Feature",
			id,
			properties: { id },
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
	await step("url-file", async () => {
		await off();
		await web("a.kml", () => kml);
		assert.match(await open("a.kml"), /^a\.kml: 1 features/);
		await inside("url", 1);
		assert.ok(await credited("files.example"));
		await page.evaluate(() => globe.jumpTo({ lon: 10, lat: 50, zoom: 6 }));
		await web("data?*", () => ({ type: "FeatureCollection", features: [plot(1)] }));
		assert.match(await open("data?f=geojson", null, true), /^data: 1 features/);
		assert.equal(Math.round(await page.evaluate(() => globe.view.lon)), 10, "the view in the address wins");
		assert.ok(await red(139.75, 35.68, 11));
		assert.match(await open("none.kml"), /Could not open/);
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.ok(!(await credited("files.example")));
	});
	await step("url-model", async () => {
		const b = await box(30, 45, 30);
		await web("a.glb", () => Buffer.from(b));
		await page.evaluate(() => {
			globe.setTime(null);
			globe.setLight(false);
		});
		assert.match(await open("a.glb", { lon: HERE[0], lat: HERE[1], heading: 0, scale: 2 }), /a 3D model/);
		await page.waitForTimeout(2000);
		await look(view(), []);
		const g = await ground(),
			[roof] = await look(view(), [[HERE[0], HERE[1], g + 90]]);
		await shot("url-model");
		assert.ok(crimson(roof), `twice the size ${roof}`);
	});
	await step("url-service", async () => {
		await off();
		const all = [plot(1)];
		for (let i = 0; i < 40; i++)
			for (let j = 0; j < 40; j++) all.push(plot(`s${i}-${j}`, [130 + i / 4, 30 + j / 4, 130.1 + i / 4, 30.1 + j / 4]));
		let asked = 0,
			many = false;
		await page.context().route(/files\.example\/collections\/zones(\/items)?(\?.*)?$/, (r) => {
			const u = new URL(r.request().url()),
				b = u.searchParams.get("bbox")?.split(",").map(Number),
				l = all.filter(
					({
						geometry: {
							coordinates: [[p, , q]],
						},
					}) => !b || (p[0] <= b[2] && q[0] >= b[0] && p[1] <= b[3] && q[1] >= b[1]),
				);
			if (u.pathname.endsWith("/items")) {
				if (!u.searchParams.has("limit") || +u.searchParams.get("limit") > 1) asked++;
				return r.fulfill({
					json: {
						type: "FeatureCollection",
						numberMatched: many ? l.length * 100 : l.length,
						features: u.searchParams.get("limit") === "1" ? l.slice(0, 1) : l,
					},
					headers: { "Access-Control-Allow-Origin": "*" },
				});
			}
			return r.fulfill({
				json: {
					id: "zones",
					title: "Zones",
					attribution: "<b>Zone office</b>",
					extent: { spatial: { bbox: [[130, 30, 140, 40]] } },
				},
				headers: { "Access-Control-Allow-Origin": "*" },
			});
		});
		assert.match(await open("collections/zones"), /1,601 features/);
		assert.ok(await credited("Zone office"));
		assert.ok(await red(139.75, 35.68, 11));
		assert.equal(asked, 1);
		await page.evaluate(() => globe.jumpTo({ lon: 135, lat: 35, zoom: 5, pitch: 0, bearing: 0 }));
		many = true;
		asked = 0;
		await open("collections/zones", null, true);
		await page.waitForFunction(() => said.some((t) => /too many features here/.test(t)), null, { timeout: 30000 });
		assert.equal(asked, 0);
		await page.evaluate(() => {
			said.length = 0;
			globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 });
		});
		await page.waitForFunction(() => globe.local, null, { timeout: 30000 });
		assert.ok(asked > 0 && (await page.evaluate(() => globe.local.count)) < 100);
		assert.ok(await red(139.75, 35.68, 11));
		await shot("url-service");
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		asked = 0;
		await page.evaluate(() => globe.jumpTo({ lon: 137, lat: 36, zoom: 11 }));
		await page.waitForTimeout(2500);
		assert.equal(asked, 0, "closed");
		assert.ok(await page.evaluate(() => !globe.local));
	});
	await step("url-wms", async () => {
		await off();
		await web("wms?*", (u) => {
			const [w, , e, n] = u.searchParams.get("BBOX").split(",").map(Number),
				H = 6378137 * Math.PI,
				z = Math.round(Math.log2((2 * H) / (e - w))),
				k = 2 ** z / 2 / H;
			assert.equal(u.searchParams.get("LAYERS"), "a,b");
			return boxTile(z, Math.round((w + H) * k), Math.round((H - n) * k));
		});
		await query(`wms=${WEB}wms&wmslayers=a,b`);
		await onBox();
		await off();
		const caps = `<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1"><Contents><Layer><ows:Title>Box</ows:Title><ows:Identifier>box</ows:Identifier><Style isDefault="true"><ows:Identifier>st</ows:Identifier></Style><Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>G</TileMatrixSet></TileMatrixSetLink><ResourceURL format="image/png" resourceType="tile" template="${WEB}t/{Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png"/></Layer><TileMatrixSet><ows:Identifier>G</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>${Array.from({ length: 13 }, (_, z) => `<TileMatrix><ows:Identifier>m${z}</ows:Identifier><ScaleDenominator>${559082264.0287178 / 2 ** z}</ScaleDenominator></TileMatrix>`).join("")}</TileMatrixSet></Contents></Capabilities>`;
		await web("caps.xml", () => caps);
		await web("t/**", (u) => {
			const [, z, y, x] = u.pathname.match(/^\/t\/st\/G\/m(\d+)\/(\d+)\/(\d+)\.png$/).map(Number);
			return boxTile(z, x, y);
		});
		await query(`wmts=${WEB}caps.xml`);
		assert.deepEqual(await page.evaluate(() => [globe.mercator.name, globe.mercator.maxZoom]), ["Box", 12]);
		await onBox();
		await off();
	});
	await step("url-iiif", async () => {
		const S = 512,
			at = four(S);
		await web("iiif/a/**", (u) => {
			if (u.pathname.endsWith("info.json"))
				return {
					"@context": "http://iiif.io/api/image/3/context.json",
					id: WEB + "iiif/a",
					type: "ImageService3",
					protocol: "http://iiif.io/api/image",
					profile: "level0",
					width: S,
					height: S,
					tiles: [{ width: 256, scaleFactors: [1, 2] }],
				};
			const [x, y, w] = u.pathname.split("/")[3].split(",").map(Number),
				k = w / 256;
			return png((a, b) => [...at(x + a * k, y + b * k), 255]);
		});
		const pin = (x, y, lon, lat) => ({
				type: "Feature",
				properties: { resourceCoords: [x, y] },
				geometry: { type: "Point", coordinates: [lon, lat] },
			}),
			note = {
				"@context": ["http://iiif.io/api/extension/georef/1/context.json", "http://iiif.io/api/presentation/3/context.json"],
				type: "Annotation",
				motivation: "georeferencing",
				target: {
					type: "SpecificResource",
					source: { id: WEB + "iiif/a", type: "ImageService3", width: S, height: S },
					selector: { type: "SvgSelector", value: `<svg><polygon points="0,0 ${S},0 ${S},${S} 0,${S}"/></svg>` },
				},
				body: {
					type: "FeatureCollection",
					transformation: { type: "polynomial", options: { order: 1 } },
					features: [pin(0, 0, W0, N0), pin(S, 0, E0, N0), pin(S, S, E0, S0), pin(0, S, W0, S0)],
				},
			};
		await web("note.json", () => note);
		await query(`iiif=${WEB}note.json`);
		for (const zoom of [9, 13]) await corners(zoom, BOX, "IIIF");
		await edge("IIIF");
		assert.ok(await credited("files.example"));
		await shot("url-iiif");
		await off();
		assert.match(await page.evaluate((t) => drop("n.json", t), JSON.stringify(note)), /a picture on the map/);
		await corners(13, BOX, "dropped");
		await off();
	});
	// 3D Tiles（v2 の見本：引くと赤い板、寄ると青い箱・緑の点・黄の箱・紫の箱）と、I3S（赤い箱 → 青い箱と、緑の絵の箱）。高さ 0 に下ろして見る
	const T3 = new URL("../../packages/globe/tests/fixtures/", import.meta.url),
		tree = async (path, kind, lift, stay = false) =>
			page.evaluate(
				async ([tree, kind, lift, stay]) => {
					said.length = 0;
					await openers.tree({ tree, kind, lift }, "files.example", stay);
					return said.filter(Boolean).at(-1);
				},
				[WEB + path, kind, lift, stay],
			),
		rest = () => page.waitForFunction(() => globe.swarm && !globe.swarm.busy && globe.swarm.tiles > 0, null, { timeout: 30000 });
	const tint = async (o, spots) => {
			await page.evaluate((v) => globe.jumpTo(v), view(o));
			for (let i = 0; i < 4; i++) {
				await look(view(o), []);
				await page.waitForTimeout(300);
			}
			await rest();
			return look(view(o), spots);
		},
		most = (c, k) => c[k] === Math.max(...c.slice(0, 3)) && c[k] > Math.min(...c.slice(0, 3)) + 50,
		away = (e, n, h) => [HERE[0] + (e * M) / Math.cos((HERE[1] * Math.PI) / 180), HERE[1] + n * M, h];
	for (const f of ["tiles3d/tileset.json", "tiles3d-implicit/tileset.json"])
		await step("url-" + f.split("/")[0], async () => {
			await off();
			await page.evaluate(() => {
				globe.setTime(null);
				globe.setLight(false);
			});
			await web("t3/**", (u) => readFileSync(new URL(u.pathname.slice(4), T3)));
			await look(view(), []);
			const g = await ground();
			assert.match(await tree("t3/" + f, "3dtiles", g - 40), /3D tiles, read as you move$/);
			assert.ok(await credited("files.example"));
			if (f.startsWith("tiles3d/")) {
				const [far] = await tint({ zoom: 12, pitch: 0 }, [away(0, 0, g + 20)]);
				assert.ok(most(far, 0), `the parent, from afar ${far}`);
				const [blue1, dots, yellow, purple] = await tint({ zoom: 16.6, pitch: 0 }, [
					away(-150, 150, g + 120),
					away(0, 0, g + 5),
					away(0, 250, g + 30),
					away(0, -280, g + 60),
				]);
				await shot("url-tiles3d-top");
				assert.ok(most(blue1, 2), `a child ${blue1}`);
				assert.ok(most(dots, 1), `points ${dots}`);
				assert.ok(yellow[0] > 150 && yellow[1] > 130 && yellow[2] < 130, `instances ${yellow}`);
				assert.ok(purple[2] > purple[1] + 50 && purple[0] > purple[1] + 30, `an outside tileset ${purple}`);
				assert.ok(await credited("Fixture Survey"));
				await tint({ zoom: 16.2 }, []);
				await shot("url-tiles3d");
			} else {
				const l = await tint({ zoom: 17, pitch: 0 }, [
					away(-200, -200, g + 40),
					...[-110, -90, -80, -70, -50].map((v) => away(v, v, g + 30)),
				]);
				await shot("url-tiles3d-implicit");
				assert.ok(most(l[0], 2), `the finest level ${l[0]}`);
				assert.ok(
					l.slice(1).some((c) => most(c, 1)),
					`one with no finer level ${l.slice(1)}`,
				);
			}
			await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
			assert.ok(await page.evaluate(() => !globe.swarm));
		});
	// 属性：押すと札が出て青くなり、選んだ属性やスタイルで色が替わる
	for (const [name, body] of [
		["b3dm", b3dm()],
		["glb", meta()],
	])
		await step("url-traits-" + name, async () => {
			await off();
			await page.evaluate(() => {
				globe.setTime(null);
				globe.setLight(false);
			});
			await look(view(), []);
			const g = await ground();
			await web("tr/**", (u) => (u.pathname.endsWith("tileset.json") ? tileset(HERE, g, "a." + name) : Buffer.from(body)));
			assert.match(await tree("tr/tileset.json", "3dtiles", 0), /3D tiles, read as you move$/);
			const spots = [away(-60, 0, g + 20), away(0, 0, g + 60), away(60, 0, g + 100)],
				see = () => look(view({ zoom: 17, pitch: 0 }), spots),
				grey = (c) => Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) < 25;
			const bare = await tint({ zoom: 17, pitch: 0 }, spots);
			assert.ok(await page.evaluate(() => globe.swarm.legend.names.length >= 3));
			assert.ok(bare.every(grey), `bare ${bare}`);
			const [, , , x, y] = bare[2];
			await page.evaluate(([x, y]) => globe.pick(x, y), [x, y]);
			await page.waitForFunction(() => !document.getElementById("touched").hidden, null, { timeout: 5000 });
			const card = await page.evaluate(() => document.getElementById("touched").innerText);
			assert.match(card, /丙[^]*height\s+100[^]*kind\s+office/);
			await page.waitForTimeout(300);
			const chosen = await see();
			assert.ok(most(chosen[2], 2), `chosen ${chosen}`);
			assert.ok(grey(chosen[1]));
			await shot("url-traits-card");
			await page.evaluate(() => globe.unpick());
			await page.waitForTimeout(300);
			const pick = (v) =>
				page.evaluate((v) => {
					const s = document.querySelector("#files .grids select");
					s.value = v;
					s.onchange();
				}, v);
			await pick(".height");
			await page.waitForTimeout(400);
			const [low, mid, high] = await see();
			assert.ok(low[2] > low[1] + 30, `low ${low}`);
			assert.ok(mid[1] > mid[0] + 40, `mid ${mid}`);
			assert.ok(high[0] > high[2] + 80 && high[1] > high[2] + 60, `high ${high}`);
			assert.match(await page.evaluate(() => document.querySelector("#files .ramp").textContent), /^20100$/);
			await tint({ zoom: 16.6, pitch: 55, bearing: 20 }, []);
			await shot("url-traits-colour");
			await page.evaluate(() =>
				globe.swarm.paint({ style: { color: "${kind} === 'shop' ? color('red') : color()", show: "${height} < 90" } }),
			);
			await page.waitForTimeout(400);
			const [, shop, gone] = await see();
			assert.ok(most(shop, 0), `shop ${shop}`);
			assert.ok(Math.abs(gone[0] - bare[2][0]) + Math.abs(gone[2] - bare[2][2]) > 12, `hidden ${gone} ${bare[2]}`);
			await page.evaluate(() => globe.swarm.paint({ style: { color: "nope(" } }));
			await page.waitForFunction(() => said.some((s) => /^Could not use the style/.test(s)));
			await off();
		});
	await step("url-i3s", async () => {
		await off();
		await look(view(), []);
		const g = await ground(),
			files = layer([HERE[0], HERE[1], g]);
		await web("s/SceneServer/**", (u) => files[u.pathname.split("/layers/0")[1].slice(1)]);
		assert.match(await open("s/SceneServer"), /^Test scene: 3D tiles/);
		assert.ok(await credited("Scene office"));
		const [far] = await tint({ zoom: 15.5, pitch: 0 }, [away(0, 0, g + 60)]);
		assert.ok(most(far, 0), `from afar ${far}`);
		const [west, east] = await tint({ zoom: 18, pitch: 0 }, [away(-30, 0, g + 80), away(30, 0, g + 80)]);
		await tint({ zoom: 17.6 }, []);
		await shot("url-i3s");
		assert.ok(most(west, 2), `the blue child ${west}`);
		assert.ok(most(east, 1), `the picture ${east}`);
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.match(await tree("none/tileset.json", "3dtiles", 0), /Could not open/);
	});
	// Gaussian splat：5 つの形式。赤い塊が南、緑が北、青い大きい板のような塊が 25m 上の真ん中（東へ寄せる）。縦は散らばりの 2% が地面
	const scene = (() => {
		const l = [];
		for (const [e, n, rgb] of [
			[0, -40, [0.95, 0.05, 0.05]],
			[0, 40, [0.05, 0.9, 0.05]],
			[60, 0, [0.05, 0.05, 0.95]],
		])
			for (let i = 0; i < 9; i++)
				for (let j = 0; j < 9; j++)
					for (let k = 0; k < 6; k++) l.push({ at: [e + (i - 4) * 3, n + (j - 4) * 3, k * 5], s: 2, rgb, a: 0.95 });
		return l;
	})();
	const splats = (name, b) => page.evaluate(([n, b]) => drop(n, b64(b)), [name, Buffer.from(b).toString("base64")]),
		AT = [10, 50],
		calm = () =>
			page.evaluate(
				(v) => {
					globe.setTime(null);
					globe.setLight(false);
					globe.jumpTo(v);
				},
				{ lon: 10, lat: 50, zoom: 17, pitch: 0, bearing: 0 },
			);
	const near = (e, n, h) => [AT[0] + (e * M) / Math.cos((AT[1] * Math.PI) / 180), AT[1] + n * M, h],
		base = () => page.evaluate((p) => globe.heightAt(p) ?? 0, AT),
		gaze = async (o, spots) => {
			const v = { lon: AT[0], lat: AT[1], zoom: 17, pitch: 0, bearing: 0, ...o };
			for (let i = 0; i < 2; i++) {
				await look(v, []);
				await page.waitForTimeout(250);
			}
			return look(v, spots);
		};
	for (const [k, f] of Object.entries(FILES))
		await step("gs-" + k, async () => {
			await off();
			await calm();
			const heavy = scene.map((r, i) => ({ ...r, a: i % 2 ? 0.95 : 0.9 }));
			assert.match(await splats("s." + k, f(heavy)), /a Gaussian splat scene, 1,458 splats/);
			await page.waitForTimeout(1500);
			const g = await base();
			// 落とした所＝横の真ん中（中央値）。赤と緑の東西は 0、青の南北は 0
			const l = await gaze({ zoom: 17.5, pitch: 0 }, [
				near(0, -40, g + 30),
				near(0, 40, g + 30),
				near(60, 0, g + 30),
				near(-60, 0, g),
			]);
			await shot("gs-" + k);
			assert.ok(most(l[0], 0), `south ${l[0]}`);
			assert.ok(most(l[1], 1), `north ${l[1]}`);
			assert.ok(most(l[2], 2), `east ${l[2]}`);
			assert.ok(!most(l[3], 0) && !most(l[3], 1), `nothing in the west ${l[3]}`);
			if (k === "ply") {
				await gaze({ zoom: 18, pitch: 45, bearing: 20 }, []);
				await shot("gs-tilted");
				await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
				assert.ok(await page.evaluate(() => !globe.swarm));
			}
		});
	// 重なる 2 つ：ファイルの順に依らず手前が勝つ。向きを変えると並べ直す
	await step("gs-order", async () => {
		const pair = [
			{ at: [0, -8, 10], s: 8, rgb: [0.95, 0.05, 0.05], a: 0.98 },
			{ at: [0, 8, 10], s: 8, rgb: [0.05, 0.05, 0.95], a: 0.98 },
			{ at: [0, 0, -30], s: 0.05, rgb: [0, 0, 0], a: 0.3 },
		];
		for (const l of [pair, [...pair].reverse()]) {
			await off();
			await calm();
			await splats("o.ply", ply(l));
			await page.waitForTimeout(1500);
			const g = await base();
			for (const [bearing, c] of l === pair
				? [
						[0, 0],
						[180, 2],
					]
				: [[0, 0]]) {
				const [p] = await gaze({ zoom: 18, pitch: 45, bearing }, [near(0, 0, g + 44)]);
				await shot("gs-order-" + bearing);
				assert.ok(most(p, c), `from ${bearing}: ${p}`);
			}
		}
	});
	await step("gs-mesh", async () => {
		await off();
		assert.match(
			await splats(
				"m.ply",
				Buffer.from(
					"ply\nformat binary_little_endian 1.0\nelement vertex 0\nproperty float x\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n",
				),
			),
			/not open|mesh/,
		);
		assert.match(await splats("s.spz", Buffer.from("broken file")), /not open|broken/);
	});
	await step("url-splat", async () => {
		await off();
		await calm();
		await web("s.ply", () => Buffer.from(ply(scene)));
		assert.match(await open("s.ply", { lon: AT[0], lat: AT[1], heading: 90, scale: 2 }), /Gaussian splat/);
		const g = await base(),
			[red2, green2] = await gaze({ zoom: 16.8, pitch: 0 }, [near(-80, 0, g + 60), near(80, 0, g + 60)]);
		await shot("url-splat");
		assert.ok(most(red2, 0), `south turned to the west ${red2}`);
		assert.ok(most(green2, 1), `${green2}`);
	});
	await step("url-tiles3dsplat", async () => {
		await off();
		await look(view(), []); // 標高は、その場所の細かいタイルが届いてから読む
		const g = await ground();
		await calm();
		await web("t3/**", (u) => readFileSync(new URL(u.pathname.slice(4), T3)));
		assert.match(await tree("t3/tiles3d-splat/tileset.json", "3dtiles", g + 110), /3D tiles, read as you move$/);
		await tint({ zoom: 13, pitch: 0 }, []);
		await page.waitForFunction(() => globe.swarm.settled, null, { timeout: 60000 });
		const [far] = await tint({ zoom: 13, pitch: 0 }, [away(0, 0, g + 116)]);
		await shot("url-splat3d-far");
		assert.ok(far[0] > far[2] + 50, `the parent ${far}`);
		const l = await tint({ zoom: 17.2, pitch: 0 }, [
			away(-50, -50, g + 116),
			away(50, -50, g + 116),
			away(-50, 50, g + 116),
			away(50, 50, g + 116),
		]);
		await shot("url-splat3d");
		assert.ok(most(l[0], 0), `red ${l[0]}`);
		assert.ok(l[1][0] < 120 && Math.max(l[1][1], l[1][2]) > 150, `green, bluer from above ${l[1]}`);
		assert.ok(most(l[2], 2), `blue ${l[2]}`);
		assert.ok(Math.min(...l[3].slice(0, 3)) > 190, `white ${l[3]}`);
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.ok(await page.evaluate(() => !globe.swarm));
	});
	// 格子データ（ボクセル）：塊が 138 度から、コマごとに 2 度ずつ東へ。描いた時と消した時の差で見る
	const still = (h) =>
			page.evaluate((h) => {
				globe.setRate(0);
				globe.setTime(Date.UTC(2026, 6, 1, h));
			}, h),
		veiled = async (o, spots) => {
			const v = { lon: 139, lat: 36, zoom: 6, pitch: 0, bearing: 0, ...o },
				on = await gaze2(v, spots);
			await page.evaluate(() => globe.setOverlays(false));
			const no = await gaze2(v, spots);
			await page.evaluate(() => globe.setOverlays(true));
			return on.map((c, i) => Math.hypot(...[0, 1, 2].map((k) => c[k] - no[i][k])));
		},
		gaze2 = async (v, spots) => {
			for (let i = 0; i < 2; i++) {
				await look(v, []);
				await page.waitForTimeout(250);
			}
			return look(v, spots);
		};
	const ask4 = (q) => page.evaluate((q) => history.replaceState(null, "", location.pathname + q), q),
		cloud = [
			[138, 36, 5000],
			[142, 36, 5000],
			[135.2, 33, 0],
		];
	await step("vox-nc", async () => {
		await off();
		await page.evaluate(() => globe.setLight(false));
		assert.match(await splats("a.nc", nc()), /^a\.nc: a 3D grid, Cloud, .* g\/kg$/);
		assert.ok(await page.evaluate(() => !document.getElementById("player").hidden));
		await page.waitForTimeout(1500);
		await still(0);
		let d = await veiled({}, cloud);
		await gaze2({ lon: 139, lat: 36, zoom: 6, pitch: 0, bearing: 0 }, []);
		await shot("vox-nc");
		assert.ok(d[0] > 40 && d[1] < 25 && d[2] < 4, `at first ${d}`);
		await still(12);
		d = await veiled({}, cloud);
		assert.ok(d[0] < 25 && d[1] > 40, `12 hours later ${d}`);
		await still(0);
		await gaze2({ lon: 138, lat: 35, zoom: 6.4, pitch: 60, bearing: 0 }, []);
		await shot("vox-nc-tilted");
		await page.evaluate((v) => globe.jumpTo(v), { lon: 138, lat: 36, zoom: 6, pitch: 0, bearing: 0 });
		assert.match(await tap(138, 36), /g\/kg/);
	});
	await step("vox-looks", async () => {
		await off();
		await page.evaluate(() => globe.setLight(false));
		await splats("a.nc", nc());
		await page.waitForTimeout(1500);
		await still(0);
		let d;
		for (const [i, mode] of ["blocks", "iso"].entries()) {
			await page.evaluate((m) => {
				const s = document.querySelector("#files select");
				s.value = m;
				s.dispatchEvent(new Event("change"));
			}, mode);
			d = await veiled({}, cloud);
			await gaze2({ lon: 138, lat: 35, zoom: 6.4, pitch: 60, bearing: 0 }, []);
			await shot("vox-" + mode);
			assert.ok(d[0] > 60 && d[2] < 4 && (i ? d[1] < 4 : d[1] > 40), `${mode} ${d}`);
		}
		await page.evaluate(() => {
			const s = document.querySelectorAll("#files select")[1];
			s.value = "top";
			s.dispatchEvent(new Event("change"));
		});
		await page.waitForFunction(() => /a 3D grid, top/.test(said.at(-1)));
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.ok(await page.evaluate(() => !globe.swarm && document.getElementById("player").hidden));
	});
	await step("vox-hidden", async () => {
		await off();
		await ask4("?heights=-90000,-20000");
		await splats("a.nc", nc());
		await page.waitForTimeout(1500);
		await still(0);
		const d = await veiled({}, cloud);
		await ask4("");
		assert.ok(Math.max(...d) < 4, `under the ground ${d}`);
	});
	await step("vox-zarr", async () => {
		await off();
		const z = zarr(true);
		await web("a.zarr/**", (u) => {
			const b = z(u.pathname.split(".zarr/")[1]);
			return b && Buffer.from(b);
		});
		assert.match(await open("a.zarr"), /^a\.zarr: a 3D grid, Cloud/);
		assert.ok(await credited("files.example"));
		await page.waitForTimeout(1500);
		await still(6);
		const d = await veiled({}, [[140, 36, 5000]]);
		assert.ok(d[0] > 40, `${d}`);
	});
	await step("vox-bad", async () => {
		await off();
		assert.match(await splats("h.nc", Buffer.from([0x89, 0x48, 0x44, 0x46, 0, 0, 0, 0])), /NetCDF-4/);
	});
	for (const [f, spots] of [
		[
			"tileset.json",
			[
				[-60, -140, 90],
				[-130, -60, 90],
			],
		],
		["tileset-content.json", [[-60, 190, 90]]],
		["tileset-cylinder.json", [[160, 250, 90]]],
		["tileset-cylinder-content.json", [[-200, 320, 90]]],
	])
		await step("vox-t3-" + f.replace(".json", ""), async () => {
			await off();
			await page.evaluate(() => {
				globe.setTime(null);
				globe.setLight(false);
			});
			await web("t3/**", (u) => readFileSync(new URL(u.pathname.slice(4), T3)));
			for (let i = 0; i < 4; i++) {
				await look(view({ zoom: 16.4, pitch: 0 }), []);
				await page.waitForTimeout(300);
			}
			const g = await ground();
			await ask4("?render=blocks");
			assert.match(await tree("t3/tiles3d-voxel/" + f, "3dtiles", g + 10), /3D tiles, read as you move$/);
			await ask4("");
			await tint({ zoom: 16.4, pitch: 0 }, []);
			await page.waitForTimeout(2000);
			const at = spots.map(([e, n, h]) => away(e, n, g + h)),
				on = await tint({ zoom: 16.4, pitch: 0 }, at);
			await shot("vox-t3-" + f.replace(".json", ""));
			await tint({ zoom: 16.4, pitch: 50 }, []);
			await shot("vox-t3-" + f.replace(".json", "") + "-tilted");
			await page.evaluate(() => globe.setOverlays(false));
			const no = await tint({ zoom: 16.4, pitch: 0 }, at);
			await page.evaluate(() => globe.setOverlays(true));
			on.forEach((c, i) => assert.ok(Math.hypot(...[0, 1, 2].map((k) => c[k] - no[i][k])) > 40, `${f} ${c} / ${no[i]}`));
		});
	await step("zstd", async () => {
		await off();
		assert.match(
			await page.evaluate(
				(b) => drop("z.parquet", b64(b)),
				readFileSync(new URL("./fixtures/zstd.parquet", import.meta.url)).toString("base64"),
			),
			/: 200 features/,
		);
		assert.ok(await red(139.75, 35.68, 15));
	});
	await step("mlt", async () => {
		await off();
		assert.match(
			await page.evaluate((b) => drop("m.pmtiles", b64(b)), readFileSync(new URL("mlcompat/vt-mlt.pmtiles", T3)).toString("base64")),
			/map tiles/,
		);
		assert.ok(await page.evaluate(() => globe.mercator.mlt));
		await page.evaluate(async () => {
			const b = globe.mercator.bounds;
			globe.jumpTo({ lon: (b[0] + b[2]) / 2, lat: (b[1] + b[3]) / 2, zoom: 16, pitch: 0, bearing: 0 });
			window.last = await globe.snapshot();
		});
		const n = await page.evaluate(() => {
			const d = last.getContext("2d").getImageData(0, 0, last.width, last.height).data,
				k = {};
			for (let i = 0; i < d.length; i += 4) {
				const c = `${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`;
				k[c] = (k[c] ?? 0) + 1;
			}
			return Object.values(k).filter((v) => v > 300).length;
		});
		await shot("mlt");
		assert.ok(n > 3, `colours ${n}`);
	});
	// シーン台本と KML の Tour：幕が上がり、字幕が出て、次の場面へ動き、終わると元の画面へ帰る
	const staged = () =>
			page.evaluate(() => ({
				on: !!document.querySelector(".stage"),
				words: [...document.querySelectorAll(".words p")].at(-1)?.textContent ?? "",
				cover: +(document.querySelector(".curtain")?.style.opacity ?? 0),
				n: document.querySelector(".stage output")?.textContent,
				play: document.querySelectorAll(".stage button")[1]?.textContent,
				view: globe.view,
				light: globe.light,
				live: globe.live,
				paper: document.querySelector(".paper:not([hidden])")?.innerText ?? "",
			})),
		until = (f, arg) => page.waitForFunction(f, arg, { timeout: 40000, polling: 50 });
	const show = {
		type: "scenes",
		title: "Test",
		light: true,
		date: "2026-06-01",
		utcOffset: 9,
		hold: 1,
		opening: { title: "Open", hold: 0.2 },
		scenes: [
			{ title: "一", en: "One", view: "#5/40/10", time: "12:00" },
			{ via: "#5/41/12", travel: 0.5 },
			{ title: "Two", glide: "#5/42/14", travel: 0.5, look: "lower", sub: "below", time: "13:00" },
			{ title: "Three", fade: "#6/43/16/30t", travel: 0.2, slide: "A paper", slideHold: 0.6 },
		],
	};
	await step("scenes", async () => {
		await off();
		await page.evaluate(() => {
			globe.setTime(null);
			globe.setLight(false);
			globe.jumpTo({ lon: 100, lat: 10, zoom: 4, pitch: 0, bearing: 0 });
		});
		const pack = await import("node:zlib");
		assert.match(
			await page.evaluate((b) => drop("a.scenes.gz", b64(b)), pack.gzipSync(JSON.stringify(show)).toString("base64")),
			/^Test: a show in 3 scenes/,
		);
		await until(() => /One/.test(document.querySelector(".words p")?.textContent));
		let q = await staged();
		assert.ok(Math.abs(q.view.lat - 40) < 1e-3, JSON.stringify(q));
		assert.ok(q.light && !q.live);
		assert.equal(q.n, "1/3");
		await until(
			() => /Twobelow/.test([...document.querySelectorAll(".words p")].at(-1)?.textContent) && Math.abs(globe.view.lat - 42) < 1e-3,
		);
		await until((t) => Math.abs(globe.time - t) < 2000, Date.parse("2026-06-01T04:00Z"));
		await until(() => document.querySelector(".paper:not([hidden])")?.innerText === "A paper");
		assert.ok(Math.abs((await staged()).view.lon - 16) < 1e-3);
		await until(
			() =>
				Math.abs(globe.view.lon - 100) < 1e-3 &&
				document.querySelectorAll(".stage button")[1].textContent === "▶" &&
				document.querySelector(".curtain").style.opacity === "0",
		);
		q = await staged();
		assert.equal(q.paper, "");
		// もう一度見て、途中で地図を動かすと止まる。棒で好きな所へ。× で時刻と光が戻る
		await page.waitForTimeout(1500);
		await page.locator(".stage button").nth(1).click();
		await until(() => Math.abs(globe.view.lat - 40) < 1e-3 && document.querySelectorAll(".stage button")[1].textContent !== "▶");
		await page.mouse.move(480, 300);
		await page.mouse.down();
		await page.mouse.move(420, 300, { steps: 4 });
		await page.mouse.up();
		await until(() => document.querySelectorAll(".stage button")[1].textContent === "▶");
		await page.locator(".stage input").fill("1000");
		assert.ok(Math.abs((await staged()).view.zoom - 6) < 1e-6);
		await page.locator(".stage input").fill("600");
		await page.evaluate(async () => {
			window.last = await globe.snapshot();
		});
		await page.screenshot({ path: new URL("scenes.png", out).pathname }).catch(() => {});
		await page.locator(".stage button").last().click();
		q = await staged();
		assert.ok(!q.on && !q.light && q.live, JSON.stringify(q));
	});
	// 先読みは、今の場面の読み込みを止めない（着く前は着く所を、全部届いてからは次の所を読む）
	await step("scenes-load", async () => {
		await off();
		const d = {
			type: "scenes",
			scenes: [
				{ title: "Tokyo", view: "#16.6/35.6812/139.7671/40t/30r", hold: 60 },
				{ title: "Two", view: "#15/35.69/139.75" },
			],
		};
		await page.evaluate((b) => drop("a.scenes", b), JSON.stringify(d));
		await until(() => globe.picked.buildings.length > 4 && !globe.picked.missing);
		await page.locator(".stage button").last().click();
	});
	await step("scenes-dissolve", async () => {
		await off();
		const d = {
			type: "scenes",
			scenes: [
				{ view: "#5/40/10", hold: 0.3 },
				{ title: "B", fade: "#5/45/20", dissolve: true, travel: 1, hold: 30 },
			],
		};
		await page.evaluate((b) => drop("a.scenes", b), JSON.stringify(d));
		await until(() => document.querySelector(".melt") && Math.abs(globe.view.lat - 45) < 1e-3);
		await until(() => !document.querySelector(".melt") && document.querySelector(".words p"));
		assert.equal((await staged()).play, "❚❚");
		await page.locator(".stage button").last().click();
	});
	await step("scenes-url", async () => {
		await off();
		await web("s.json", () => ({ ...show, opening: undefined }));
		assert.match(await open("s.json", null, true), /^Test: a show/);
		await until(() => /One/.test(document.querySelector(".words p")?.textContent));
		await page.evaluate((k) => drop("a.kml", k), kml);
		assert.ok(!(await staged()).on, "another file ends it");
		assert.match(await page.evaluate(() => drop("b.scenes", `{"type":"scenes","scenes":[]}`)), /no scenes/);
	});
	await step("tour", async () => {
		await off();
		const fly = (lon, how) =>
				`<gx:FlyTo><gx:duration>0.5</gx:duration>${how}<LookAt><longitude>${lon}</longitude><latitude>35.6</latitude><range>50000</range></LookAt></gx:FlyTo>`,
			tour = `<gx:Tour><name>T</name><gx:Playlist>${fly(139.7, "")}${fly(139.9, "<gx:flyToMode>smooth</gx:flyToMode>")}<gx:Wait><gx:duration>60</gx:duration></gx:Wait></gx:Playlist></gx:Tour>`,
			head = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>`;
		for (const [name, body] of [
			["only.kml", head + tour + "</Document></kml>"],
			[
				"with.kml",
				kml.replace("<Document>", "<Document>" + tour).replace("<kml ", `<kml xmlns:gx="http://www.google.com/kml/ext/2.2" `),
			],
			["with.kmz", null],
		]) {
			const b =
				body ??
				zip({
					"doc.kml": Buffer.from(
						kml
							.replace("<Document>", "<Document>" + tour)
							.replace("<kml ", `<kml xmlns:gx="http://www.google.com/kml/ext/2.2" `),
					),
				});
			await page.evaluate(([n, b]) => drop(n, b64(b)), [name, Buffer.from(await b).toString("base64")]);
			await until(() => document.querySelector(".stage") && Math.abs(globe.view.lon - 139.9) < 1e-4);
			assert.equal(await page.evaluate(() => globe.local?.count ?? 0), name === "only.kml" ? 0 : 1, name);
			await page.locator(".stage button").last().click();
		}
	});
	// 注釈（geoedit の @ で始まる属性）：GeoPBF にして落とす。印・字・絵・ピン・帯・ぼかした面・面・曲線
	const X = 139.75,
		Y = 35.68,
		put = (x, y, properties, geometry) => ({
			type: "Feature",
			properties,
			geometry: geometry ?? { type: "Point", coordinates: [X + x, Y + y] },
		}),
		line = (y, properties) =>
			put(0, 0, properties, {
				type: "LineString",
				coordinates: [
					[X - 0.06, Y + y],
					[X + 0.06, Y + y],
				],
			}),
		area = (x, y, r, properties) =>
			put(0, 0, properties, {
				type: "Polygon",
				coordinates: [
					[
						[X + x - r, Y + y - r],
						[X + x + r, Y + y - r],
						[X + x + r, Y + y + r],
						[X + x - r, Y + y + r],
						[X + x - r, Y + y - r],
					],
				],
			});
	const NOTES = [
		area(-0.05, 0.04, 0.012, {
			"@fill": "rgba(0,192,0,.9)",
			"@stroke": "#00c000",
			"@pop": "<b>公園</b><script>window.bad = 1</script><img src=x onerror='window.bad = 1'>",
		}),
		area(0.05, 0.04, 0.012, { "@fill": "rgba(0,0,255,.9)", "@blur": 8 }),
		line(0.015, { "@poly": true, "@width": 16, "@fill": "#ff00ff", "@stroke": "#ff00ff", "@end": "arrow", "@tip": "a <i>band</i>" }),
		line(-0.005, { "@width": 6, "@stroke": "#0000ff", name: "river" }),
		put(-0.05, -0.03, { "@shape": "star", "@size": 40, "@fill": "#ff0000", name: "Star", 用途: "x" }),
		put(-0.02, -0.03, { "@shape": "marker", "@size": 40, "@fill": "#ff0000", "@text": "Marker" }),
		put(0.01, -0.03, { "@text": "字だけ", "@size": 32, "@fill": "#ff0000" }),
		put(0.03, -0.03, { "@shape": "pin", "@size": 32, "@fill": "#ff0000", "@text": "Pin" }),
		put(0.055, -0.03, { icon: 1, "@size": 40 }),
	];
	const annotated = (name) =>
		page.evaluate(
			async ([l, name, b]) => {
				const icon = new Blob([b64(b)], { type: "image/png" });
				for (const f of l)
					if (f.properties.icon) {
						delete f.properties.icon;
						f.properties["@icon"] = icon;
					}
				const p = await make({ type: "FeatureCollection", features: l }, { nocache: true, gint: false, name: "n" });
				await drop(name, new Uint8Array(p.arrayBuffer));
				await new Promise((r) => setTimeout(r, 300));
				globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 11, pitch: 0, bearing: 0 });
				window.last = await globe.snapshot({ labels: true });
			},
			[NOTES, name, png((x, y) => (x < 128 ? [255, 160, 0, 255] : [255, 160, 0, 255])).toString("base64")],
		);
	const dotAt = (x, y, dx = 0, dy = 0) =>
			page.evaluate(
				([a, b, dx, dy]) => {
					const [u, v] = globe.project([a, b]);
					return [...last.getContext("2d").getImageData(Math.round(u + dx), Math.round(v + dy), 1, 1).data];
				},
				[X + x, Y + y, dx, dy],
			),
		like = (c, want, off = 30) => want.every((v, i) => Math.abs(v - c[i]) < off);
	await step("notes", async () => {
		await off();
		await annotated("a.geopbf");
		assert.match(await page.evaluate(() => said.at(-1)), /: 9 features/);
		await shot("notes");
		assert.ok(green(await dotAt(-0.05, 0.04)), "face");
		const soft = await dotAt(0.05, 0.04);
		assert.ok(blue(soft), `blurred ${soft}`);
		const rim = await dotAt(0.062, 0.04);
		assert.ok(rim[2] > rim[0] + 15 && rim[0] > soft[0] + 40, `soft edge ${rim}`);
		assert.ok(like(await dotAt(0, 0.015, 0, 5), [255, 0, 255]), "band");
		assert.ok(!like(await dotAt(0, 0.015, 0, 12), [255, 0, 255]), "band's width");
		assert.ok(like(await dotAt(0.06, 0.015, -20, 11), [255, 0, 255]), "arrow");
		assert.ok(blue(await dotAt(0, -0.005)), "line");
		assert.ok(like(await dotAt(-0.05, -0.03), [255, 0, 0]), "star");
		assert.ok(like(await dotAt(-0.02, -0.03, 0, -14), [255, 0, 0]), "a marker stands on its foot");
		assert.ok(like(await dotAt(0.03, -0.03), [255, 0, 0]), "a pin from above");
		assert.ok(like(await dotAt(0.055, -0.03), [255, 160, 0]), "icon");
	});
	await step("notes-tap", async () => {
		await off();
		await annotated("b.geopbf");
		assert.match(await tap(X - 0.05, Y - 0.03), /^Star[^]*用途\s*x/);
		assert.ok(!/@/.test(await page.locator("#touched").innerText()));
		const pop = await tap(X - 0.05, Y + 0.04);
		assert.match(pop, /公園/);
		assert.equal(await page.locator("#touched .balloon b").count(), 1);
		assert.equal(await page.evaluate(() => window.bad), undefined);
		assert.match(await tap(X, Y + 0.015), /a band/);
		assert.match(await tap(X + 0.045, Y - 0.005), /^river/);
		assert.equal(await tap(X, Y + 0.06), null);
		const [u, v] = await page.evaluate((p) => globe.project(p), [X, Y + 0.015]);
		await page.mouse.move(u + 5, v);
		assert.equal(await page.locator("#tip").innerText(), "a band");
		await page.mouse.move(u, v + 60);
		assert.ok(await page.locator("#tip").isHidden());
		await page.evaluate((k) => drop("a.kml", k), kml);
		assert.equal(await page.locator("#tip").count(), 0);
		assert.ok(await red(139.75, 35.68, 11));
	});
	await step("notes-tilt", async () => {
		await off();
		await annotated("c.geopbf");
		await page.evaluate(async () => {
			globe.jumpTo({ pitch: 45 });
			window.last = await globe.snapshot();
		});
		await shot("notes-tilt");
		assert.ok(!like(await dotAt(0.03, -0.03, 0, -4), [255, 0, 0]), "a pin stands up");
		assert.ok(blue(await dotAt(0.05, 0.04)));
		await page.evaluate(async () => {
			const l = [];
			for (let x = -60; x <= 60; x += 5) l.push([x, -20]);
			for (let x = 60; x >= -60; x -= 5) l.push([x, 50]);
			l.push(l[0]);
			await drop(
				"w.geojson",
				JSON.stringify({
					type: "FeatureCollection",
					features: [
						{
							type: "Feature",
							properties: { "@blur": 4, "@fill": "#0000ff" },
							geometry: { type: "Polygon", coordinates: [l] },
						},
					],
				}),
			);
			globe.jumpTo({ lon: 80, lat: 15, zoom: 2.2, pitch: 0, bearing: 0 });
			window.last = await globe.snapshot();
		});
		await shot("notes-wide");
		const c = (lon, lat) =>
			page.evaluate(
				([a, b]) => {
					const [u, v] = globe.project([a, b]);
					return [...last.getContext("2d").getImageData(Math.round(u), Math.round(v), 1, 1).data];
				},
				[lon, lat],
			);
		assert.ok(like(await c(30, 15), [0, 0, 255]), "the part in sight");
		assert.ok(!like(await c(90, 15), [0, 0, 255], 60));
		const e = await page.evaluate(() => [...last.getContext("2d").getImageData(3, 3, 1, 1).data]);
		assert.ok(!like(e, [0, 0, 255], 60), "nothing outside the globe");
		await off();
	});
	await step("close", async () => {
		await page.evaluate((k) => drop("a.kml", k), kml);
		assert.ok(await red(139.75, 35.68, 11));
		await page.evaluate(() => document.querySelectorAll("#files button")[1].click());
		assert.ok(!(await red(139.75, 35.68, 11)));
		assert.equal(await page.evaluate(() => globe.local), null);
	});
	await step("refused", async () => {
		assert.match(await page.evaluate(() => drop("a.e57", "x")), /not supported yet/);
		assert.match(await page.evaluate(() => drop("a.geojson", "{ broken")), /is broken/);
	});
} catch (e) {
	failed++;
	console.log("FAILED", e.message);
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
