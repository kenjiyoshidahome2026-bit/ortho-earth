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
	await step("destroy", async () => {
		await page.evaluate(() => viewer.destroy());
		assert.equal(await page.evaluate(() => document.querySelectorAll(".ortho-earth-v3").length), 0);
	});
} finally {
	await browser.close();
	await server.close();
}
process.exit(failed ? 1 : 0);
