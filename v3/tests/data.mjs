// データを足す口を、本物のブラウザで描いて読み戻す。node tests/data.mjs [段の名前…]
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "playwright";
import { png } from "./make-tiles.mjs";
const only = process.argv.slice(2).flatMap((a) => a.split(",")),
	server = await (await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } })).listen();
mkdirSync(new URL("shots/", import.meta.url), { recursive: true });
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
let failed = 0;
try {
	const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (/error|warn/.test(m.type())) console.log("  console:", m.text().slice(0, 300));
	});
	await page.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
	await page.waitForFunction(() => window.ready);
	await page.evaluate(async () => {
		await start(1);
		globe.setLight(false);
		window.data = (await import("/data/index.ts")).dataLayers(globe);
		window.at = (p) => {
			const s = globe.project(p);
			return [Math.round(s[0]), Math.round(s[1])];
		};
		window.home = { lon: 138, lat: 36, zoom: 6, bearing: 0, pitch: 0 };
	});
	const step = async (name, f) => {
		if (only.length && !only.some((o) => name.startsWith(o))) return;
		const t = Date.now();
		try {
			await f();
			console.log(name.padEnd(9), "ok", Date.now() - t, "ms");
		} catch (e) {
			failed++;
			console.log(name.padEnd(9), "FAILED", e.message);
		}
		await page.evaluate(() => {
			for (const l of [...data.layers.values()]) l.remove();
		});
	};
	const shot = async (name, view = "home") => {
			const png = await page.evaluate((v) => shot(v === "home" ? home : v), view);
			writeFileSync(new URL(`shots/data-${name}.png`, import.meta.url), Buffer.from(png.split(",")[1], "base64"));
		},
		pixel = (p) => page.evaluate((p) => pixel(...at(p)), p),
		red = (c, what) => assert.ok(c[0] > 180 && c[1] < 90 && c[2] < 90, `${what}: ${c}`);
	await step("points", async () => {
		await page.evaluate(() => {
			window.l = data.addData(
				[
					{ p: [138, 36], v: 1 },
					{ p: [139, 37], v: 9 },
				],
				{ getPosition: (d) => d.p, getRadius: 12, getColor: [255, 0, 0], getFilterValue: (d) => d.v },
			);
		});
		await shot("points");
		red(await pixel([138, 36]), "dot");
		red(await pixel([139, 37]), "dot 2");
		const hit = await page.evaluate(() => l.pick(...at([139, 37])));
		assert.equal(hit[0].index, 1);
		assert.equal(hit[0].object.v, 9);
		await page.evaluate(() => l.setFilter([5, 10]));
		await shot("filter");
		assert.ok((await pixel([138, 36]))[1] > 90, "filtered out");
		assert.equal((await page.evaluate(() => l.pick(...at([138, 36])))).length, 0);
		await page.evaluate(() => {
			l.setFilter(null);
			l.setMask([
				[137, 35],
				[138.5, 35],
				[138.5, 36.5],
				[137, 36.5],
			]);
		});
		await shot("mask");
		red(await pixel([138, 36]), "in the mask");
		assert.ok((await pixel([139, 37]))[1] > 90, "out of the mask");
		await page.evaluate(() => {
			l.setMask(null);
			l.setBrush(...at([139, 37]), 30);
		});
		await shot("brush");
		red(await pixel([139, 37]), "in the brush");
		assert.ok((await pixel([138, 36]))[1] > 90, "out of the brush");
	});
	await step("move", async () => {
		await page.evaluate(() => {
			window.l = data.addData([[138, 36]], { getPosition: (d) => d, getRadius: 12, getColor: [255, 0, 0], transition: 60000 });
		});
		await shot("move");
		await page.evaluate(() => l.setData([[139, 37]]));
		await shot("move");
		red(await pixel([138, 36]), "has hardly left");
		await page.evaluate(() => l.setProps({ transition: 0 }));
		await shot("move");
		red(await pixel([139, 37]), "is there");
	});
	await step("depth", async () => {
		await page.evaluate(() => {
			data.addData(
				[
					[138, 36, 20000],
					[138, 34, -50000],
				],
				{ getPosition: (d) => d, getRadius: 12, getColor: [255, 0, 0], depthTest: true },
			);
		});
		await shot("depth");
		red(await pixel([138, 36]), "above the ground");
		assert.ok((await pixel([138, 34]))[1] > 90, "below the ground");
	});
	await step("arcs", async () => {
		await page.evaluate(() => {
			window.l = data.addData([{}], {
				kind: "arcs",
				getSourcePosition: [134, 34],
				getTargetPosition: [142, 38],
				getColor: [255, 0, 0],
				getWidth: 8,
				getHeight: 0,
			});
		});
		await shot("arcs");
		red(await pixel([134.2, 34.12]), "near the start");
		const m = await page.evaluate(() => {
			const [x, y] = at([138, 36.05]);
			return l.pick(x, y, 12);
		});
		assert.equal(m.length, 1);
		await page.evaluate(() => l.setProps({ getHeight: 0.3 }));
		await shot("arcs-up", { lon: 138, lat: 35, zoom: 5.5, bearing: 0, pitch: 60 });
	});
	await step("trips", async () => {
		await page.evaluate(() => {
			window.l = data.addData(
				[
					{
						p: [
							[134, 36],
							[138, 36],
							[142, 36],
						],
						t: [0, 10, 20],
					},
				],
				{
					kind: "trips",
					getPath: (d) => d.p,
					getTimestamps: (d) => d.t,
					getColor: [255, 0, 0],
					getWidth: 10,
					trailLength: 8,
					fadeTrail: false,
					currentTime: 12,
				},
			);
		});
		await shot("trips");
		red(await pixel([138, 36]), "passed");
		assert.ok((await pixel([141, 36]))[1] > 90, "not yet");
		assert.ok((await pixel([134.5, 36]))[1] > 90, "faded");
		assert.deepEqual(await page.evaluate(() => l.timeRange), [0, 20]);
		await page.evaluate(() => l.animate({ speed: 100, loop: false }));
		await page.waitForTimeout(500);
		await shot("trips-run");
		red(await pixel([141, 36]), "played to the end");
		await page.evaluate(() => {
			l.remove();
			window.rate = globe.rate;
			globe.setRate(0);
			globe.setTime(Date.now());
			const t = globe.time;
			window.l = data.addData(
				[
					{
						p: [
							[134, 36],
							[142, 36],
						],
						t: [t - 1000, t + 1000],
					},
				],
				{
					kind: "trips",
					getPath: (d) => d.p,
					getTimestamps: (d) => d.t,
					getColor: [255, 0, 0],
					getWidth: 10,
					trailLength: 1e9,
					fadeTrail: false,
					clock: true,
				},
			);
		});
		await shot("trips-clock");
		red(await pixel([137, 36]), "at the clock of the map");
		assert.ok((await pixel([140, 36]))[1] > 90, "the clock is in milliseconds since 1970: a second apart must still be told apart");
		await page.evaluate(() => {
			globe.setTime(null);
			globe.setRate(rate);
		});
	});
	await step("faces", async () => {
		await page.evaluate(async () => {
			window.l = data.addData(
				[
					{
						g: [
							[136, 35],
							[140, 35],
							[140, 37],
							[136, 37],
						],
						n: "a",
					},
				],
				{ kind: "polygons", getPolygon: (d) => d.g, getFillColor: [255, 0, 0], getLineColor: [0, 0, 255], getLineWidth: 4 },
			);
			await l.ready;
		});
		await shot("faces");
		red(await pixel([138, 36]), "face");
		assert.equal((await page.evaluate(() => l.pick(...at([138, 36]))))[0].object.n, "a");
		await page.evaluate(() => l.setVisible(false));
		await shot("hidden");
		assert.ok((await pixel([138, 36]))[1] > 90, "hidden");
	});
	await step("recolour", async () => {
		// 4 万の面。形を焼き直さずに、色の表だけを替える
		const first = await page.evaluate(async () => {
			const t = performance.now();
			window.cells = [];
			for (let i = 0; i < 200; i++)
				for (let j = 0; j < 200; j++) {
					const x = 137 + i * 0.01,
						y = 35 + j * 0.01;
					cells.push([
						[x, y],
						[x + 0.01, y],
						[x + 0.01, y + 0.01],
						[x, y + 0.01],
					]);
				}
			window.l = data.addData(cells, { kind: "polygons", getPolygon: (d) => d, getFillColor: [255, 0, 0, 255] });
			await l.ready;
			return performance.now() - t;
		});
		await shot("recolour-before");
		red(await pixel([138, 36]), "before");
		const again = await page.evaluate(async () => {
			const t = performance.now();
			await l.setColors({ getFillColor: (_, i) => (i < 20000 ? [0, 0, 255, 255] : i < 30000 ? [0, 255, 0, 255] : [0, 0, 0, 0]) });
			return performance.now() - t;
		});
		await shot("recolour");
		const blue = await pixel([137.5, 36]),
			green = await pixel([138.2, 36]),
			bare = await pixel([138.8, 36]);
		assert.ok(blue[2] > 180 && blue[0] < 90, `blue ${blue}`);
		assert.ok(green[1] > 180 && green[0] < 90, `green ${green}`);
		assert.ok(bare[0] > 90 && bare[2] > 60, `nothing there ${bare}`);
		console.log(`  first ${Math.round(first)} ms, new colours ${Math.round(again)} ms`);
		assert.ok(again < first, "faster than the first time");
		await page.evaluate(() => {
			l.setVisible(false);
			l.setVisible(true);
		});
		await shot("recolour-shown");
		assert.ok((await pixel([137.5, 36]))[2] > 180, "the colours stay when it is shown again");
	});
	await step("columns", async () => {
		await page.evaluate(async () => {
			window.l = data.addData(
				[
					[137, 35.5],
					[139, 36.5],
				],
				{ kind: "columns", getPosition: (d) => d, getRadius: 20000, getElevation: 100000, getFillColor: [255, 0, 0] },
			);
			await l.ready;
		});
		await shot("columns", { lon: 138, lat: 36, zoom: 6, bearing: 20, pitch: 50 });
		const p = await page.evaluate(() => l.pick(...at([139, 36.5])));
		assert.equal(p[0]?.index, 1);
		const c = await pixel([139, 36.5]);
		assert.ok(c[0] > 1.6 * c[1], `red: ${c}`);
	});
	await step("h3", async () => {
		const n = await page.evaluate(async () => {
			const pts = Array.from({ length: 900 }, (_, i) => [
				138 + Math.sin(i * 7.1) * Math.cos(i) * 2,
				36 + Math.cos(i * 3.3) * Math.cos(i) * 1.5,
			]);
			window.l = await data.addH3(pts, {
				res: 4,
				paint: { "fill-color": ["interpolate", ["linear"], ["get", "count"], 1, "#ffffb2", 60, "#bd0026"], "fill-opacity": 0.8 },
			});
			return [...l.cells.values()].reduce((n, c) => n + c.count, 0);
		});
		assert.equal(n, 900);
		await shot("h3");
		assert.ok((await page.evaluate(() => l.pick(...at([138, 36]))))[0].properties.count > 0);
		await page.evaluate(async () => {
			l.remove();
			window.l = await data.addAggregate(
				Array.from({ length: 300 }, (_, i) => [138 + Math.sin(i), 36 + Math.cos(i * 1.7)]),
				{ kind: "h3", res: 4, extrude: { height: ["*", ["get", "count"], 8000] }, paint: { "fill-color": "#ff7f0e" } },
			);
		});
		await shot("h3-up", { lon: 138, lat: 36, zoom: 6.6, bearing: 20, pitch: 55 });
	});
	await step("contour", async () => {
		const n = await page.evaluate(async () => {
			const pts = Array.from({ length: 6000 }, (_, i) => {
				const r = Math.sqrt(-2 * Math.log((i * 0.618) % 1 || 0.5)),
					a = i * 2.4;
				return [138 + r * Math.cos(a) * 0.8, 36 + r * Math.sin(a) * 0.6];
			});
			window.l = await data.addContour(pts, {
				cellSize: 15000,
				bands: [
					[2, 10],
					[10, 30],
					[30, 1000],
				],
				thresholds: [10, 30],
				smooth: 1,
			});
			return l.n;
		});
		assert.ok(n >= 4, `${n} features`);
		await shot("contour");
	});
	await step("screen", async () => {
		await page.evaluate(() => {
			window.l = data.addScreenGrid(
				Array.from({ length: 2000 }, (_, i) => [
					138 + (Math.sin(i * 1.3) * (i % 50)) / 25,
					36 + (Math.cos(i * 1.3) * (i % 50)) / 30,
				]),
				{ cellPx: 20 },
			);
		});
		await shot("screen");
		const p = await page.evaluate(() => l.pick(...at([138, 36])));
		assert.ok(p[0].properties.count > 5);
	});
	const near = { lon: 138, lat: 36, zoom: 15, bearing: 20, pitch: 60 };
	await step("instanced", async () => {
		await page.evaluate(async () => {
			(await import("/data/scene.ts")).sceneKinds(data);
			window.l = data.addData(
				Array.from({ length: 49 }, (_, i) => ({
					p: [138 + ((i % 7) - 3) * 0.0015, 36 + (Math.floor(i / 7) - 3) * 0.0012],
					h: 40 + i * 3,
				})),
				{
					kind: "instanced",
					shape: "cone",
					getPosition: (d) => d.p,
					getScale: (d) => [60, 60, d.h],
					getOrientation: (d, i) => [i * 10, 0, 0],
					getColor: [255, 40, 30],
				},
			);
			await l.ready;
		});
		await shot("instanced", near);
		const [q, c] = await page.evaluate(async () => {
			const g = globe.heightAt([138, 36]) ?? 0,
				s = globe.project([138, 36], g + 25),
				x = Math.round(s[0]),
				y = Math.round(s[1]);
			return [await l.pick(x, y, 0), pixel(x, y)];
		});
		assert.equal(q[0]?.index, 24, "the cone in the middle");
		assert.ok(c[0] > 2 * c[1], `red: ${c}`);
	});
	await step("billboards", async () => {
		await page.evaluate(async () => {
			(await import("/data/scene.ts")).sceneKinds(data);
			const c = new OffscreenCanvas(32, 48),
				g = c.getContext("2d");
			g.fillStyle = "#f00";
			g.fillRect(0, 0, 32, 48);
			window.icon = c;
			["screen", "flat", "upright"].forEach((facing, i) => {
				window["b" + i] = data.addData([[138 + (i - 1) * 0.003, 36, 20]], {
					kind: "billboards",
					getPosition: (d) => d,
					getIcon: () => icon,
					facing,
					sizeUnits: i ? "meters" : "pixels",
					getSize: i ? 160 : 48,
					anchor: "center",
				});
			});
			window.t = data.addData([{ p: [138, 36.003, 30], t: "立体の字\n2 行目" }], {
				kind: "labels3d",
				getPosition: (d) => d.p,
				getText: (d) => d.t,
				getSize: 28,
			});
			await Promise.all([b0, b1, b2, t].map((l) => l.ready));
		});
		await shot("billboards", near);
		for (const i of [0, 1, 2]) {
			const [q, c] = await page.evaluate(async (i) => {
				const p = [138 + (i - 1) * 0.003, 36],
					s = globe.project(p, (globe.heightAt(p) ?? 0) + 20),
					x = Math.round(s[0]),
					y = Math.round(s[1]);
				return [await data.pick(x, y), pixel(x, y)];
			}, i);
			assert.ok(
				q.some((h) => h.index === 0),
				`hit ${i}`,
			);
			red(c, `picture ${i}`);
		}
	});
	await step("three", async () => {
		const r = await page.evaluate(async (home) => {
			const { addThree } = await import("/data/three.ts");
			globe.jumpTo(home);
			await globe.snapshot();
			window.t3 = addThree(globe, {
				origin: [138, 36, 0],
				setup(T, scene, h) {
					const at = (lon, lat, up) => h.lnglatToLocal(lon, lat, h.groundAt(lon, lat) + up);
					scene.add(new T.AmbientLight(0xffffff, 1));
					const sun = new T.DirectionalLight(0xffffff, 2);
					sun.position.set(-1, -1, 2);
					scene.add(sun);
					const box = (name, color, p, s, basic) => {
						const m = new T.Mesh(
							new T.BoxGeometry(s, s, s),
							basic ? new T.MeshBasicNodeMaterial({ color }) : new T.MeshStandardNodeMaterial({ color }),
						);
						m.position.copy(p);
						m.name = name;
						m.userData = { floor: 3 };
						scene.add(m);
					};
					box("up", 0xff0000, at(138, 36, 60), 100, true);
					box("half", 0x00aa44, at(138.003, 36, 0), 160, false);
					box("under", 0x0000ff, at(137.997, 36, -200), 100, true);
					const k = new T.Mesh(
						new T.TorusKnotGeometry(50, 14, 100, 16),
						new T.MeshStandardNodeMaterial({ color: 0xffaa00, metalness: 0.2, roughness: 0.4 }),
					);
					k.position.copy(at(138, 36.003, 90));
					scene.add(k);
				},
			});
			await t3.ready;
			return t3.name;
		}, near);
		assert.match(r, /^three/);
		await shot("three", near);
		const see = (lon, lat, up) =>
			page.evaluate(
				([lon, lat, up]) => {
					const s = globe.project([lon, lat], (globe.heightAt([lon, lat]) ?? 0) + up),
						x = Math.round(s[0]),
						y = Math.round(s[1]);
					return [pixel(x, y), t3.pick(x, y).map((q) => q.object.name)];
				},
				[lon, lat, up],
			);
		const a = await see(138, 36, 60);
		assert.deepEqual(a[0].slice(0, 3), [255, 0, 0], "the colour comes out as given");
		assert.equal(a[1][0], "up");
		const b = await see(137.997, 36, -200);
		assert.ok(!(b[0][2] > 200 && b[0][0] < 60), `hidden under the ground: ${b[0]}`);
		await page.evaluate(() => t3.remove());
		await shot("three-off", near);
		assert.ok((await see(138, 36, 60).catch(() => [[0, 255, 0]]))[0][1] > 60, "gone");
	});
	await step("focus", async () => {
		const box = [136, 34, 140, 38];
		await page.evaluate(async ([w, s, e, n]) => {
			const { focusOn } = await import("/data/focus.ts");
			window.f = focusOn(globe);
			window.sq = { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }; // prettier-ignore
		}, box);
		await shot("focus-none");
		const lum = (c) => c[0] + c[1] + c[2],
			spots = [
				[138, 35.5],
				[142, 36],
			],
			before = await Promise.all(spots.map(pixel));
		const b = await page.evaluate(() => {
			f.outline(sq, { color: "#f00", width: 6 });
			return f.spotlight(sq);
		});
		assert.deepEqual(b, box);
		await shot("focus");
		const after = await Promise.all(spots.map(pixel));
		assert.ok(Math.abs(lum(after[0]) - lum(before[0])) < 12, `inside stays: ${before[0]} ${after[0]}`);
		assert.ok(lum(after[1]) < lum(before[1]) * 0.6, `outside is dimmed: ${before[1]} ${after[1]}`);
		red(await pixel([136, 36]), "edge");
		// 引いた地球と、平らな地図でも
		const far = { lon: 138, lat: 36, zoom: 2, bearing: 0, pitch: 0 };
		await shot("focus-far", far);
		red(await pixel([136, 36]), "edge, far");
		await shot("focus-behind", { ...far, lon: -40, lat: -30 });
		await page.evaluate(() => globe.setFlat(true, true));
		await shot("focus-flat", far);
		red(await pixel([136, 36]), "edge, flat");
		await page.evaluate(() => globe.setFlat(false, true));
		await page.evaluate(() => f.remove());
		await shot("focus-off");
		assert.ok(Math.abs(lum(await pixel(spots[1])) - lum(before[1])) < 12, "gone");
	});
	await step("pictures", async () => {
		await page.context().route("**/pic/*/*/*/*.png", (r) => {
			const c = { red: [255, 0, 0, 255], blue: [0, 0, 255, 255] }[r.request().url().split("/pic/")[1].split("/")[0]];
			return r.fulfill({ contentType: "image/png", body: png(() => c) });
		});
		const lay = (f) => page.evaluate(f);
		await lay(async () => {
			const { pictures } = await import("/data/pictures.ts");
			window.p = pictures(globe);
			const m = (name) => ({ name, type: "image", url: `/pic/${name}/{z}/{x}/{y}.png`, minZoom: 0, maxZoom: 8, credit: name });
			p.add("red", m("red"));
			p.add("blue", m("blue"), { opacity: 0.5 });
		});
		const look = async (name) => {
			await shot(`pictures-${name}`);
			return pixel([138.3, 35.7]);
		};
		let c = await look("both");
		assert.ok(c[0] > 70 && c[2] > 70 && c[1] < 60, `mixed: ${c}`);
		await lay(() => p.set("blue", { visible: false }));
		c = await look("red");
		assert.ok(c[0] > 150 && c[2] < 60, `red alone: ${c}`);
		await lay(() => {
			p.set("blue", { visible: true, opacity: 1 });
		});
		c = await look("blue");
		assert.ok(c[2] > 150 && c[0] < 60, `blue on top: ${c}`);
		await lay(() => p.order(["blue", "red"]));
		c = await look("order");
		assert.ok(c[0] > 150 && c[2] < 60, `red on top: ${c}`);
		await lay(() => {
			p.remove("red");
			p.remove("blue");
		});
		await look("off");
		assert.equal(await lay(() => globe.mercator), null);
	});
	await step("buildings", async () => {
		const count = () => page.evaluate(() => [globe.picked.buildings.length, globe.picked.trees.length]),
			town = { lon: 139.767, lat: 35.681, zoom: 16.4, bearing: 0, pitch: 58 };
		await shot("buildings", town);
		assert.ok((await count())[0] > 0, "standing at first");
		await page.evaluate(() => globe.setBuildings(false));
		await shot("buildings-off", town);
		assert.deepEqual(await count(), [0, 0]);
		await page.evaluate(() => globe.setBuildings(true));
		await shot("buildings", town);
		assert.ok((await count())[0] > 0, "back again");
	});
	await step("cut", async () => {
		const town = { lon: 139.767, lat: 35.681, zoom: 16.3, bearing: 20, pitch: 58 },
			size = 500;
		await shot("cut-before", town);
		const before = await pixel([139.7705, 35.681]);
		await page.evaluate(async (size) => {
			const { cutOut } = await import("/data/cut.ts");
			window.undo = await cutOut(globe, { box: { center: [139.767, 35.681], size: [size, size] }, wall: [200, 40, 40] });
		}, size);
		await page.waitForFunction(() => globe.gpu.openCut() && globe.gpu.modelPipes);
		await shot("cut-box", town);
		const inside = await pixel([139.767, 35.681]),
			away = await pixel([139.7705, 35.681]);
		assert.ok(Math.hypot(...away.map((v, i) => v - before[i])) > 30, `cut away: ${before} -> ${away}`);
		assert.ok(inside[0] > 60, `the middle stays: ${inside}`);
		const wall = await page.evaluate(() => {
			const { width: w, height: h } = last,
				d = last.getContext("2d").getImageData(0, 0, w, h).data;
			let n = 0;
			for (let i = 0; i < d.length; i += 4) if (d[i] > 90 && d[i + 1] < d[i] * 0.45 && d[i + 2] < d[i] * 0.45) n++;
			return n;
		});
		assert.ok(wall > 500, `the wall shows: ${wall}`);
		await page.evaluate(() => {
			undo();
			globe.setCut({
				polygon: [
					[139.765, 35.68],
					[139.769, 35.68],
					[139.769, 35.683],
					[139.765, 35.683],
				],
				keep: "outside",
			});
		});
		await shot("cut-hole", town);
		assert.equal(await page.evaluate(() => globe.pick(...at([139.767, 35.6815]))), null);
		await page.evaluate(() => globe.setCut(null));
		await shot("cut-after", town);
		assert.ok(Math.hypot(...(await pixel([139.7705, 35.681])).map((v, i) => v - before[i])) < 12, "back again");
	});
	await step("clear", async () => {
		await page.evaluate(async () => {
			window.l = data.addData([[139.5, 36.5, -300000]], {
				getPosition: (d) => d,
				getRadius: 8,
				getColor: [255, 0, 0],
				altitude: "absolute",
			});
			await l.ready;
			const { seeThrough } = await import("/data/clear.ts");
			window.view = { lon: 139.5, lat: 33, zoom: 5, bearing: 0, pitch: 55 };
			globe.jumpTo(view);
			window.clear = seeThrough(globe, 0);
		});
		await shot("clear-0", { lon: 139.5, lat: 33, zoom: 5, bearing: 0, pitch: 55 });
		const deep = () =>
				page.evaluate(() => {
					const s = globe.project([139.5, 36.5], -300000);
					return pixel(Math.round(s[0]), Math.round(s[1]));
				}),
			sum = (c) => c[0] + c[1] + c[2],
			a = sum(await pixel([138, 34]));
		red(await deep(), "the deep point is not hidden");
		await page.evaluate(() => clear.set(0.8));
		await shot("clear", { lon: 139.5, lat: 33, zoom: 5, bearing: 0, pitch: 55 });
		assert.ok(sum(await pixel([138, 34])) < a * 0.5, "the ground is dim");
		red(await deep(), "the point is not dimmed");
		await page.evaluate(() => clear.remove());
	});
	assert.deepEqual(await page.evaluate(() => errors.map(String)), []);
} catch (e) {
	failed++;
	console.log(e);
} finally {
	await browser.close();
	await server.close();
}
process.exit(failed ? 1 : 0);
