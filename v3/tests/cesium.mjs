// Cesium の口（cesium/）を、本物のブラウザで動かす：Viewer の書き方のまま、視点・箱・点と字・模型に当てる計測・3D Tiles が V3 に出るか。node tests/cesium.mjs
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, mergeConfig } from "vite";
import { chromium } from "playwright";
import { CESIUM, settings } from "../part/vite.mjs";
import { meta, tileset } from "./make-traits.mjs";
const root = new URL("..", import.meta.url).pathname,
	HERE = [139.767, 35.681];
const server = await (
	await createServer(
		mergeConfig(settings("/"), {
			configFile: false,
			root,
			logLevel: "error",
			cacheDir: root + "node_modules/.vite-cesium",
			optimizeDeps: { include: CESIUM },
			server: { port: 0, hmr: false },
		}),
	)
).listen();
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
mkdirSync(new URL("shots/", import.meta.url), { recursive: true });
let failed = 0;
try {
	const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	await page.route("**/cesium-test/**", (r) => {
		const f = new URL(r.request().url()).pathname.split("/").pop();
		if (f === "tileset.json") return r.fulfill({ contentType: "application/json", body: JSON.stringify(tileset(HERE, 0, "a.glb")) });
		if (f === "a.glb") return r.fulfill({ contentType: "model/gltf-binary", body: Buffer.from(meta()) });
		return r.fulfill({
			contentType: "text/html",
			body: `<!doctype html><style>body{margin:0}#c{width:640px;height:480px}</style><div id="c"></div><script type="module">
		import * as Cesium from "/cesium/index.ts"; window.Cesium = Cesium;
		window.viewer = new Cesium.Viewer("c", { baseLayer: false, animation: false, timeline: false, baseLayerPicker: false, geocoder: false, navigationHelpButton: false,
			terrainProvider: new Cesium.EllipsoidTerrainProvider(), ortho: { present: false } });
	</script>`,
		});
	});
	await page.goto(server.resolvedUrls.local[0] + "cesium-test/index.html");
	await page.waitForFunction(() => window.viewer?.orthoMap?.globe, null, { timeout: 60000 });
	const step = async (name, f) => {
			const t = Date.now();
			try {
				await f();
				console.log(name.padEnd(8), "ok", Date.now() - t, "ms");
			} catch (e) {
				failed++;
				console.log(name.padEnd(8), "FAILED", e.message);
			}
		},
		near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
	/** 目を置く：真下を見て、height m から */
	const above = (height, [lon, lat] = HERE) =>
		page.evaluate(
			([lon, lat, h]) =>
				viewer.camera.setView({
					destination: Cesium.Cartesian3.fromDegrees(lon, lat, h),
					orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
				}),
			[lon, lat, height],
		);
	/** 絵にして、その点の色を読む */
	const colors = async (name, ...at) => {
		const { url, px } = await page.evaluate(async (at) => {
			await new Promise((r) => setTimeout(r, 300));
			const c = await viewer.orthoMap.globe.snapshot({ wait: 20000, labels: true }),
				k = c.width / 640,
				d = document.createElement("canvas");
			d.width = c.width;
			d.height = c.height;
			const g = d.getContext("2d");
			g.drawImage(c, 0, 0);
			return { url: d.toDataURL(), px: at.map(([x, y]) => [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data]) };
		}, at);
		writeFileSync(new URL(`shots/cesium-${name}.png`, import.meta.url), Buffer.from(url.split(",")[1], "base64"));
		return px;
	};
	const until = (f, what, arg) => page.waitForFunction(f, arg, { timeout: 30000 }).catch(() => assert.fail(what));

	await step("camera", async () => {
		await above(5e6);
		await until(() => Math.abs(viewer.orthoMap.getCamera().distance - 5e6) < 5e4, "the globe did not follow the camera");
		const c = await page.evaluate(() => viewer.orthoMap.getCamera());
		near(c.lng, HERE[0], 1e-3, "longitude");
		near(c.lat, HERE[1], 0.2, "latitude"); // 目の真下と、球の法線の差
		const [[r, g, b]] = await colors("camera", [320, 240]);
		assert.ok(b > 90 && r < 40 && g < 40, `Cesium's blue globe, not ${[r, g, b]}`);
	});
	await step("box", async () => {
		await page.evaluate(([lon, lat]) => {
			const box = (dx, color) =>
				viewer.entities.add({
					position: Cesium.Cartesian3.fromDegrees(lon + dx, lat, 3e5),
					box: { dimensions: new Cesium.Cartesian3(4e5, 4e5, 4e5), material: color },
				});
			box(-6, Cesium.Color.RED);
			box(6, Cesium.Color.LIME.withAlpha(0.4));
		}, HERE);
		await until(() => viewer.orthoMap.globe.solids.size === 2, "the boxes did not come");
		const at = await page.evaluate(
				([lon, lat]) =>
					[-6, 6].map((d) => {
						const p = Cesium.SceneTransforms.worldToWindowCoordinates(
							viewer.scene,
							Cesium.Cartesian3.fromDegrees(lon + d, lat, 5e5),
						);
						return [p.x, p.y];
					}),
				HERE,
			),
			[red, green] = await colors("box", ...at);
		assert.ok(red[0] > 150 && red[1] < 60, `a red box in the air, not ${red}`);
		assert.ok(green[1] > 50 && green[1] < 170 && green[2] > 40, `a clear green box over the blue, not ${green}`);
	});
	await step("height", async () => {
		const h = await page.evaluate(
				([lon, lat]) =>
					viewer.scene.sampleHeight(Cesium.Cartographic.fromDegrees(lon - 6, lat)) ??
					viewer.orthoMap.raycast([lon - 6, lat, 1e6], [lon - 6, lat, 0])[0]?.height,
				HERE,
			),
			hit = await page.evaluate(([lon, lat]) => viewer.orthoMap.raycast([lon - 6, lat, 1e6], [lon - 6, lat, 0])[0], HERE);
		near(hit.height, 5e5, 2000, "the top of the box");
		assert.ok(h !== undefined);
	});
	await step("flat", async () => {
		// 高さ 0 の面は、地球の丸みとまだらに混ざらない。大きい絵も、縮めて貼る
		await page.evaluate(([lon, lat]) => {
			viewer.entities.removeAll();
			const c = document.createElement("canvas");
			c.width = 4096;
			c.height = 2048;
			const g = c.getContext("2d");
			g.fillStyle = "rgb(255,160,0)";
			g.fillRect(0, 0, 4096, 2048);
			const face = (dx, material) =>
				viewer.entities.add({
					rectangle: {
						coordinates: Cesium.Rectangle.fromDegrees(lon + dx - 5, lat - 5, lon + dx + 5, lat + 5),
						height: 0,
						material,
					},
				});
			face(-7, Cesium.Color.RED);
			face(7, new Cesium.ImageMaterialProperty({ image: c.toDataURL() }));
		}, HERE);
		await until(() => viewer.orthoMap.globe.solids.size === 2, "the faces did not come");
		const spots = [-9, -7, -5].flatMap((dx) => [-3, 0, 3].map((dy) => [dx, dy])),
			at = await page.evaluate(
				([[lon, lat], spots]) =>
					spots.map(([dx, dy]) => {
						const p = Cesium.SceneTransforms.worldToWindowCoordinates(
							viewer.scene,
							Cesium.Cartesian3.fromDegrees(lon + dx, lat + dy, 0),
						);
						return [p.x, p.y];
					}),
				[HERE, [...spots, [7, 0]]],
			),
			px = await colors("flat", ...at),
			image = px.pop();
		for (const p of px) assert.ok(p[0] > 150 && p[1] < 60 && p[2] < 60, `a red face all over, not ${p}`);
		assert.ok(image[0] > 180 && image[1] > 90 && image[1] < 200 && image[2] < 70, `an orange picture, not ${image}`);
	});
	await step("dress", async () => {
		// 模型の色替え（掛ける・塗る）と縁取り
		const lay = (o) =>
			page.evaluate(
				([[lon, lat], o]) => {
					const { red, green, blue, alpha } = Cesium.Color.fromCssColorString(o.color);
					viewer.entities.removeAll();
					viewer.entities.add({
						position: Cesium.Cartesian3.fromDegrees(lon, lat, 0),
						model: {
							uri: "/cesium-test/a.glb",
							scale: 5000,
							color: new Cesium.Color(red, green, blue, alpha),
							colorBlendMode: Cesium.ColorBlendMode[o.mode],
							silhouetteColor: Cesium.Color.YELLOW,
							silhouetteSize: o.rim,
						},
					});
				},
				[HERE, o],
			);
		await lay({ color: "lime", mode: "REPLACE", rim: 12 });
		await until(() => viewer.orthoMap.globe.solids.size === 1, "the model did not come");
		await until(() => [...viewer.orthoMap.globe.solids][0]?.dress?.rim, "the colours did not reach the globe");
		const row = Array.from({ length: 160 }, (_, i) => [240 + i, 240]),
			px = await colors("dress", ...row),
			lime = px.filter(([r, g, b]) => g > 120 && r < 90 && b < 90).length,
			rim = px.filter(([r, g, b]) => r > 200 && g > 200 && b < 90).length;
		assert.ok(lime > 5, `a green model: ${lime} pixels`);
		assert.ok(rim > 5, `a yellow rim: ${rim} pixels`);
	});
	await step("marks", async () => {
		await page.evaluate(([lon, lat]) => {
			viewer.entities.removeAll();
			viewer.entities.add({
				position: Cesium.Cartesian3.fromDegrees(lon, lat),
				point: { pixelSize: 30, color: Cesium.Color.YELLOW },
			});
		}, HERE);
		await until(() => viewer.orthoMap.globe.solids.size === 0, "the boxes did not go");
		await page.waitForTimeout(500);
		const [p] = await colors("marks", [320, 240]);
		assert.ok(p[0] > 200 && p[1] > 200 && p[2] < 90, `a yellow point, not ${p}`);
	});
	await step("particles", async () => {
		await page.evaluate(([lon, lat]) => {
			viewer.entities.removeAll();
			viewer.clock.shouldAnimate = true;
			window.sparks = viewer.scene.primitives.add(
				new Cesium.ParticleSystem({
					image: (() => {
						const c = document.createElement("canvas");
						c.width = c.height = 4;
						c.getContext("2d").fillStyle = "white";
						c.getContext("2d").fillRect(0, 0, 4, 4);
						return c;
					})(),
					startColor: Cesium.Color.RED,
					endColor: Cesium.Color.RED,
					speed: 0,
					emissionRate: 20,
					particleLife: 1000,
					imageSize: new Cesium.Cartesian2(60, 60),
					emitter: new Cesium.CircleEmitter(1),
					modelMatrix: Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, 1e5)),
				}),
			);
		}, HERE);
		await until(() => sparks._particles.length > 2, "no particle was born");
		const at = await page.evaluate(([lon, lat]) => {
				const p = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, Cesium.Cartesian3.fromDegrees(lon, lat, 1e5));
				return [p.x, p.y];
			}, HERE),
			[p] = await colors("particles", at);
		assert.ok(p[0] > 200 && p[1] < 60 && p[2] < 60, `red particles, not ${p}`);
		await page.evaluate(() => viewer.scene.primitives.remove(sparks));
		const [q] = await colors("particles-gone", at);
		assert.ok(q[0] < 60, `no particle left, not ${q}`);
	});
	await step("clouds", async () => {
		await page.evaluate(([lon, lat]) => {
			viewer.entities.removeAll();
			window.clouds = viewer.scene.primitives.add(new Cesium.CloudCollection());
			window.cloud = clouds.add({
				position: Cesium.Cartesian3.fromDegrees(lon, lat, 1e5),
				scale: new Cesium.Cartesian2(1e5, 5e4),
				maximumSize: new Cesium.Cartesian3(50, 25, 20),
				color: Cesium.Color.RED,
			});
		}, HERE);
		await above(4e5);
		const box = Array.from({ length: 81 }, (_, i) => [280 + 10 * (i % 9), 220 + 5 * Math.floor(i / 9)]),
			red = (l) => l.filter(([r, g, b]) => r > 90 && r > g + 60 && r > b + 60).length,
			soon = async (name, good, what) => {
				let n;
				for (let i = 0; i < 12; i++) if (good((n = red(await colors(`clouds-${name}`, ...box))))) return;
				assert.fail(`${what}: ${n}`);
			};
		await soon("red", (n) => n > 20, "no red cloud");
		await page.evaluate(() => (clouds.show = false));
		await soon("off", (n) => !n, "the hidden cloud stays");
		await page.evaluate(() => (clouds.show = true));
		await soon("on", (n) => n > 20, "the cloud does not come back");
		await page.evaluate(() => viewer.scene.primitives.remove(clouds));
		await soon("gone", (n) => !n, "the removed cloud stays");
	});
	await step("stages", async () => {
		await page.evaluate(([lon, lat]) => {
			const lib = Cesium.PostProcessStageLibrary,
				add = (s) => viewer.scene.postProcessStages.add(s);
			viewer.entities.add({
				position: Cesium.Cartesian3.fromDegrees(lon, lat, 2e4),
				box: { dimensions: new Cesium.Cartesian3(3e4, 3e4, 4e4), material: Cesium.Color.RED },
			});
			window.grey = add(lib.createBlackAndWhiteStage());
			window.edge = add(lib.createSilhouetteStage());
			edge.uniforms.color = Cesium.Color.LIME;
			edge.uniforms.length = 0.1;
			grey.enabled = edge.enabled = false;
		}, HERE);
		await above(2e5);
		const middle = [320, 240],
			row = Array.from({ length: 200 }, (_, i) => [320 + i, 240]),
			green = (l) => l.filter(([r, g, b]) => g > 200 && r < 60 && b < 60).length,
			soon = async (name, at, good, what) => {
				for (let i = 0; i < 12; i++) if (good(await colors(`stages-${name}`, ...at))) return;
				assert.fail(what);
			};
		await soon("off", [middle], ([[r, g]]) => r > g + 60, "no red box");
		await page.evaluate(() => (grey.enabled = true));
		await soon("grey", [middle], ([[r, g, b]]) => Math.abs(r - g) < 3 && Math.abs(g - b) < 3, "not grey");
		await page.evaluate(() => ((grey.enabled = false), (edge.enabled = true)));
		await soon("edge", row, (l) => green(l) > 0 && green(l) < 20, "no outline");
		await page.evaluate(() => viewer.scene.postProcessStages.removeAll());
		await soon("gone", [middle, ...row], (l) => !green(l) && l[0][0] > l[0][1] + 60, "the stages stay");
	});
	await step("tiles", async () => {
		await page.evaluate(async () => {
			viewer.entities.removeAll();
			window.set = viewer.scene.primitives.add(await Cesium.Cesium3DTileset.fromUrl("/cesium-test/tileset.json"));
			viewer.zoomTo(set);
		});
		await until(() => set.tilesLoaded && set.statistics.selected > 0, "the tileset was not drawn");
		await page.evaluate(() => (set.show = false));
		await until(() => !viewer.orthoMap.globe.swarm.posed.length, "show = false did not hide it");
		await page.evaluate(() => {
			set.show = true;
			viewer.scene.primitives.remove(set);
		});
	});
	await step("clip", async () => {
		await page.evaluate(async ([lon, lat]) => {
			window.set = viewer.scene.primitives.add(await Cesium.Cesium3DTileset.fromUrl("/cesium-test/tileset.json"));
			viewer.scene.globe.clippingPolygons = new Cesium.ClippingPolygonCollection({
				polygons: [-0.01, 0.01].map(
					(d) =>
						new Cesium.ClippingPolygon({
							positions: Cesium.Cartesian3.fromDegreesArray(
								[-1, -1, 1, -1, 1, 1, -1, 1].map((v, i) => (i % 2 ? lat + v * 0.003 : lon + d + v * 0.003)),
							),
						}),
				),
			});
		}, HERE);
		const at = [-0.01, 0, 0.01].map((d) => [HERE[0] + d, HERE[1]]);
		await above(4000);
		const px = await page.evaluate(
				(at) =>
					at.map(([lon, lat]) => {
						const p = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, Cesium.Cartesian3.fromDegrees(lon, lat));
						return [p.x, p.y + 40];
					}),
				at,
			),
			blue = ([r, g, b]) => r < 20 && g < 20 && b > 100;
		let got;
		for (let i = 0; i < 12; i++) {
			got = (await colors("clip-holes", ...px)).map(blue);
			if (!got[0]) break;
		}
		assert.deepEqual(got, [false, true, false], "two holes, and the ground between them");
		await page.evaluate(() => {
			viewer.scene.globe.clippingPolygons = undefined;
			set.clippingPlanes = new Cesium.ClippingPlaneCollection({
				planes: [new Cesium.ClippingPlane(new Cesium.Cartesian3(0, 0, -1), -1e5)],
			});
		});
		const cut = () => page.evaluate(() => viewer.orthoMap.globe.cut);
		await until(() => viewer.orthoMap.globe.cut?.[0].planes, "the planes were not told");
		const [c] = await cut();
		assert.deepEqual([c.ground, c.models], [false, true]);
		// 西の半分を消し、切り口に緑の線を引く
		const white = (l) => l.filter(([r, g, b]) => r > 120 && g > 120 && b > 120).length,
			row = Array.from({ length: 81 }, (_, i) => [280 + i, 240]);
		await page.evaluate(([lon]) => {
			const a = (lon * Math.PI) / 180;
			viewer.orthoMap.globe.setCut({
				planes: [[-Math.sin(a), Math.cos(a), 0, 0]],
				edge: { width: 3, color: [0, 1, 0] },
				ground: false,
			});
		}, HERE);
		const half = await colors("clip-models", ...row);
		assert.equal(white(half.slice(0, 38)), 0, "nothing left in the west");
		assert.ok(white(half.slice(44)) > 3, "the east stays");
		assert.ok(
			half.slice(38, 46).some(([r, g, b]) => g > 200 && r < 60 && b < 60),
			"a line along the section",
		);
		await page.evaluate(() => {
			viewer.orthoMap.globe.setCut(null);
			viewer.scene.primitives.remove(set);
		});
		await until(() => !viewer.orthoMap.globe.cut, "the cut stays");
	});
	await step("destroy", async () => {
		await page.evaluate(() => viewer.destroy());
		assert.equal(await page.evaluate(() => document.querySelectorAll(".ortho-earth-v3").length), 0);
	});
} finally {
	await browser.close();
	await server.close();
}
process.exit(failed ? 1 : 0);
