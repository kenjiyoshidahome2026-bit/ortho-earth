// 日本のデータ（japan/）を、本物の頁で動かす。登記所・町丁目・農地・鉄道・注記は、網の先の本物を読む（届かない所では、その段は落ちる）。使い方：npm run demo → CHROMIUM=… node tests/japan.mjs [段の名前]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

const only = process.argv[2]?.split(",");
mkdirSync(new URL("./shots/", import.meta.url), { recursive: true });
let failed = 0;
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"],
});
const open = async (hash, query = "lang=ja&light=0") => {
	const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (m.type() === "warning" || m.type() === "error") console.log("  ", m.text().slice(0, 200));
	});
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		assert.ok(t.includes("createGlobe({"));
		await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1,") });
	});
	await page.goto(`${base}?src=demo&${query}${hash}`);
	await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 90000 });
	await page.evaluate(() => globe.snapshot().then(() => {}));
	return page;
};
const shot = async (page, name) => {
	await page.evaluate(async () => {
		const c = await globe.snapshot();
		c.id = "under";
		c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
		document.getElementById("under")?.remove();
		document.getElementById("globe").prepend(c);
	});
	await page.screenshot({ path: new URL(`./shots/japan-${name}.png`, import.meta.url).pathname });
};
const step = async (name, f) => {
	if (only && !only.includes(name)) return;
	const t = Date.now();
	try {
		await f();
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message.slice(0, 700));
	}
};
const panel = async (page) => {
		await page.mouse.click(700, 350, { button: "right" });
		await page.locator(".kit-menu button", { hasText: "日本のデータ" }).click();
		await page.locator(".kit-side.japan").waitFor();
	},
	press = (page, text) => page.locator(".kit-side.japan button", { hasText: text }).click();
const opened = (page, name) =>
		page.waitForFunction((n) => globe.local?.name.includes(n) && !document.querySelector(".kit-side output").textContent, name, {
			timeout: 60000,
		}),
	still = (page) => page.evaluate(() => globe.snapshot().then(() => {})),
	body = (page) => page.locator(".kit-side.japan").innerText();
const card = async (page, lon, lat) => {
	const [x, y] = await page.evaluate((p) => globe.project(p), [lon, lat]);
	await page.mouse.click(x, y);
	await page.locator("#touched").waitFor({ timeout: 15000 });
	return page.locator("#touched").innerText();
};

await step("cities", async () => {
	const page = await open("#8/35.7/139.6");
	await panel(page);
	await page.waitForFunction(() => /[都道府県]/.test(document.querySelector(".kit-side .group b").textContent), null, { timeout: 20000 });
	const t = Date.now();
	await press(page, "全国の市区町村");
	await opened(page, "市区町村");
	console.log("  opened in", Date.now() - t, "ms", await page.evaluate(() => globe.local.count));
	assert.match(await body(page), /人口密度/);
	await page.evaluate(() => globe.jumpTo({ lon: 139.6, lat: 35.7, zoom: 9, pitch: 0, bearing: 0 }));
	await still(page);
	await shot(page, "cities");
	const s = await card(page, 139.47, 35.71);
	assert.match(s, /国分寺市/);
	assert.match(s, /129242|129,242/);
	console.log("  ", s.replace(/\n/g, " ").slice(0, 200));
	await page.keyboard.press("Escape");
	await page.locator(".kit-side select").first().selectOption("change");
	await page.waitForTimeout(300);
	await shot(page, "change");
	assert.match(await body(page), /-10/);
	assert.equal(await page.evaluate(() => globe.local.style.colors["13214"]), "#b2182b");
	await press(page, "閉じる");
	assert.equal(await page.evaluate(() => globe.local), null);
	await page.context().close();
});
await step("towns", async () => {
	const page = await open("#13/35.69/139.753");
	await panel(page);
	await page.waitForFunction(() => /千代田区/.test(document.querySelector(".kit-side .group b").textContent), null, { timeout: 20000 });
	await press(page, "町丁目");
	await opened(page, "千代田区");
	await page.waitForTimeout(1500);
	await still(page);
	await shot(page, "towns");
	const s = await card(page, 139.7414, 35.6886);
	console.log("  ", s.replace(/\n/g, " ").slice(0, 200));
	assert.match(s, /人口/);
	await page.keyboard.press("Escape");
	await page.locator(".kit-side select").nth(1).selectOption("2015");
	await opened(page, "2015年");
	await page.context().close();
});
await step("lots", async () => {
	// 筆は作り物（台東区の升目 400 と、遠くに散らばった任意座標の 1 つ）。配布元が止まっている時と、任意座標だけの荒川区は、訳を言う
	const page = await open("#17/35.712/139.78"),
		lot = (x, y, no) => ({
			type: "Feature",
			properties: { 大字名: "上野", 地番: no, 座標値種別: "測量成果" },
			geometry: {
				type: "Polygon",
				coordinates: [
					[
						[x, y],
						[x + 0.0003, y],
						[x + 0.0003, y + 0.0003],
						[x, y + 0.0003],
						[x, y],
					],
				],
			},
		});
	let stopped = true;
	await page.route("**/proxy/**", (r) =>
		r.fulfill(
			stopped
				? { contentType: "text/html", body: "<!doctype html><p>stopped" }
				: {
						contentType: "application/json",
						body: JSON.stringify({
							type: "FeatureCollection",
							features: [
								...Array.from({ length: 400 }, (_, i) =>
									lot(139.776 + (i % 20) * 0.0004, 35.708 + Math.floor(i / 20) * 0.0004, `${i + 1}`),
								),
								lot(139.8, 36, "x"),
							],
						}),
					},
		),
	);
	await panel(page);
	await page.waitForFunction(() => /台東区/.test(document.querySelector(".kit-side .group b").textContent), null, { timeout: 20000 });
	await press(page, "登記所の地図");
	await page.waitForFunction(() => /止まっています/.test(document.querySelector(".kit-side.japan").innerText), null, { timeout: 15000 });
	stopped = false;
	await press(page, "登記所の地図");
	await opened(page, "登記所の地図");
	assert.equal(await page.evaluate(() => globe.local.count), 400);
	await page.evaluate(() => globe.jumpTo({ lon: 139.78, lat: 35.712, zoom: 17, pitch: 0, bearing: 0 }));
	await still(page);
	await page.waitForTimeout(600);
	await shot(page, "lots");
	assert.match(await card(page, 139.78015, 35.71215), /地番/);
	await page.keyboard.press("Escape");
	assert.ok(!(await page.locator("dialog[open]").count()));
	await page.evaluate(() => globe.jumpTo({ lon: 139.783, lat: 35.736, zoom: 14, pitch: 0, bearing: 0 }));
	await still(page);
	await page.waitForFunction(() => /荒川区/.test(document.querySelector(".kit-side .group b").textContent), null, { timeout: 20000 });
	await press(page, "登記所の地図");
	await page.waitForFunction(() => /任意座標/.test(document.querySelector(".kit-side.japan").innerText));
	await page.context().close();
});
await step("farm", async () => {
	const page = await open("#15/35.737/139.966");
	await panel(page);
	await page.waitForFunction(() => /市川市/.test(document.querySelector(".kit-side .group b").textContent), null, { timeout: 20000 });
	await press(page, "農地の区画");
	await opened(page, "農地の区画");
	await page.evaluate(() => globe.jumpTo({ lon: 139.966, lat: 35.7365, zoom: 16, pitch: 0, bearing: 0 }));
	await still(page);
	await shot(page, "farm");
	assert.match(await card(page, 139.9661, 35.7372), /畑/);
	await page.context().close();
});
await step("rails", async () => {
	const page = await open("#9/35.7/139.6");
	await panel(page);
	const t = Date.now();
	await press(page, "鉄道の路線と駅");
	await opened(page, "鉄道の路線と駅");
	console.log("  opened in", Date.now() - t, "ms", await page.evaluate(() => globe.local.count));
	await page.evaluate(() => globe.jumpTo({ lon: 139.7, lat: 35.69, zoom: 11, pitch: 0, bearing: 0 }));
	await still(page);
	await shot(page, "rails");
	console.log("  ", (await card(page, 139.7003, 35.6896)).replace(/\n/g, " ").slice(0, 160));
	await page.context().close();
});
await step("names", async () => {
	const page = await open("#14.6/35.685/139.752", "lang=ja&light=0&l=place,road,rail,facility,landform");
	await page.waitForFunction(() => globe.attribution.some((c) => c.text.includes("地理院タイル")), null, { timeout: 40000 });
	await page.waitForTimeout(500);
	await shot(page, "names");
	await page.evaluate(() => globe.jumpTo({ lon: 138.73, lat: 35.36, zoom: 10.5, pitch: 0, bearing: 0 }));
	await page.waitForTimeout(500);
	await still(page);
	await page.waitForTimeout(4000);
	await shot(page, "landform");
	await page.evaluate(() => globe.setShown({ facility: false, landform: false }));
	await page.waitForTimeout(300);
	assert.ok(await page.evaluate(() => !globe.attribution.some((c) => c.text.includes("地理院タイル"))));
	await page.context().close();
});
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
