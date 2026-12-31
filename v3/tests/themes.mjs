// 配色テーマと表示の入り切りを、本物の WebGPU で描いて画素を見る。絵は tests/shots/theme-*.png。使い方：npm run demo → CHROMIUM=… node tests/themes.mjs [組]（組＝color・layers・windows・page）
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";
import { CITY, FUJI } from "./make-demo-places.mjs";
import { THEMES } from "../src/themes.ts";

const out = new URL("./shots/", import.meta.url),
	only = process.argv[2]?.split(",");
mkdirSync(out, { recursive: true });
let failed = 0;
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
const step = async (name, f) => {
	if (only && !only.includes(name)) return;
	const t = Date.now(),
		page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (/error|warning/.test(m.type())) console.log("  page:", m.text().slice(0, 400));
	});
	try {
		await f(page);
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message.slice(0, 700));
	}
	await page.close();
};
const open = async (page) => {
	await page.goto(base + "tests/gpu.html");
	await page.waitForFunction(() => window.ready);
	await page.evaluate(() => window.start(1, { light: false }));
};
const save = async (page, name, view) => {
		const d = await page.evaluate((v) => window.shot(v), view);
		writeFileSync(new URL(`theme-${name}.png`, out), Buffer.from(d.split(",")[1], "base64"));
	},
	hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const near = (c, want, tol, what) =>
	assert.ok(
		c.slice(0, 3).every((v, i) => Math.abs(v - want[i]) <= tol),
		`${what}: ${c.slice(0, 3)} is not near ${want}`,
	);
const [lon, lat] = CITY,
	town = { lon, lat, zoom: 14.4, pitch: 0, bearing: 0 },
	fuji = { lon: FUJI[0], lat: FUJI[1], zoom: 11.3, pitch: 45, bearing: 20 };

await step("color", async (page) => {
	await open(page);
	await save(page, "standard", town);
	const sea = { lon: 140.6, lat: 34.6, zoom: 9, pitch: 0, bearing: 0 },
		before = await page.evaluate((v) => window.shot(v, { labels: false }), sea);
	for (const [name, t] of Object.entries(THEMES)) {
		await page.evaluate((n) => globe.setTheme(n), name);
		await page.evaluate((v) => window.shot(v, { labels: false }), sea);
		near(await page.evaluate(() => window.pixel(480, 320)), hex(t.water), 3, `${name}: the sea`);
		await save(page, name, town);
		await save(page, name + "-city", { ...town, zoom: 16.6, pitch: 50, bearing: 30 });
		assert.equal(await page.evaluate(() => globe.satellite), false);
	}
	await page.evaluate(() => globe.setTheme(null));
	assert.equal(
		await page.evaluate((v) => window.shot(v, { labels: false }), sea),
		before,
		"back to the standard colours, pixel by pixel",
	);
});
await step("layers", async (page) => {
	await open(page);
	const all = await page.evaluate((v) => window.shot(v, { labels: false }), town),
		count = () =>
			page.evaluate(() => {
				const d = last.getContext("2d").getImageData(0, 0, last.width, last.height).data;
				let n = 0;
				for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i] - d[i + 2] > 70 && d[i + 1] < 185) n++;
				return n;
			}),
		orange = await count();
	await page.evaluate(() => globe.setShown({ road: false }));
	await save(page, "noroad", town);
	assert.ok((await count()) < orange / 10, "the highway is gone");
	await page.evaluate(() => globe.setShown({ place: false, rail: false }));
	await save(page, "bare", town);
	await page.evaluate(() => globe.setShown({ place: true, road: true, rail: true, shield: true }));
	await save(page, "shield", town);
	const blue = await page.evaluate(() => {
		const d = last.getContext("2d").getImageData(0, 0, last.width, last.height).data;
		let b = 0,
			g = 0;
		for (let i = 0; i < d.length; i += 4) {
			if (d[i] < 30 && d[i + 1] < 90 && d[i + 2] > 230) b++;
			if (d[i] < 30 && d[i + 1] > 105 && d[i + 1] < 140 && d[i + 2] < 80) g++;
		}
		return [b, g];
	});
	assert.ok(blue[0] > 60 && blue[1] > 60, `the signs are there: ${blue}`);
	await page.evaluate(() => globe.setShown({ shield: false, facility: false, landform: false }));
	assert.equal(await page.evaluate(() => window.shot(null, { labels: false })), all, "everything is back as it was");
	await save(page, "fuji-plain", fuji);
	await page.evaluate(() => globe.setShown({ contour: true }));
	await save(page, "contour", fuji);
	await save(page, "contour-top", { ...fuji, pitch: 0, bearing: 0, zoom: 12.5 });
	await save(page, "contour-far", { ...fuji, pitch: 0, bearing: 0, zoom: 9 });
	await page.evaluate(() => globe.setTheme("sepia"));
	await save(page, "contour-sepia", { ...fuji, pitch: 0, zoom: 11.5 });
});
// 夜の窓明かり：URL → 設定のスイッチ → URL。にじみは窓と一緒に入り、低スペックモードと昼光の切で外れる
await step("windows", async (page) => {
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1,") });
	});
	await page.goto(`${base}?src=demo&lang=ja&windows=1#15/35.69/139.75`);
	await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 60000 });
	const glow = (on) => page.waitForFunction((on) => !!globe.finish_ === on, on, { timeout: 5000 });
	assert.equal(await page.evaluate(() => globe.windows), true);
	await page.evaluate(() => globe.setLite(false));
	await glow(true);
	await page.evaluate(() => globe.setLite(true));
	await glow(false);
	await page.evaluate(() => globe.setLite(false));
	await glow(true);
	await page.keyboard.press("Escape");
	await page.locator("#settings").waitFor();
	const s = page.locator("#settings label.row", { hasText: "夜の窓明かり" }).locator("input");
	assert.equal(await s.isChecked(), true);
	await s.click();
	await glow(false);
	assert.doesNotMatch(page.url(), /windows/);
	await s.click();
	await glow(true);
	assert.match(page.url(), /windows=1/);
	const ridge = page.getByRole("switch", { name: "山の影" });
	assert.equal(await ridge.isChecked(), true);
	await ridge.click();
	assert.equal(await page.evaluate(() => globe.ridges), false);
	assert.match(page.url(), /ridge=0/);
	await ridge.click();
	assert.doesNotMatch(page.url(), /ridge/);
	await page.evaluate(() => globe.setLight(false));
	await glow(false);
	assert.ok(await ridge.isHidden(), "no mountain shadows without sunlight");
	await page.waitForFunction(
		() => [...document.querySelectorAll("#settings label.row")].find((r) => r.textContent.includes("夜の窓明かり")).hidden,
		null,
		{ timeout: 5000 },
	);
});
await step("page", async (page) => {
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1,") });
	});
	await page.goto(`${base}?src=demo&lang=ja&light=0&c=sepia&l=place,contour#11/35.4/138.8`);
	await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 60000 });
	assert.deepEqual(await page.evaluate(() => [globe.theme, globe.shown]), [
		"sepia",
		{ place: true, road: false, rail: false, contour: true, shield: false, facility: false, landform: false },
	]);
	await page.keyboard.press("Escape");
	await page.locator("#settings").waitFor();
	const b = (n) => page.locator("#options .chips button", { hasText: n }),
		s = (name) => page.getByRole("switch", { name, exact: true });
	assert.equal(await b("セピア").getAttribute("aria-pressed"), "true");
	await b("ダーク").click();
	assert.deepEqual([await s("地名").isChecked(), await s("道路").isChecked(), await s("道路番号").isChecked()], [true, false, false]);
	await s("道路番号").click();
	assert.match(page.url(), /c=dark/);
	assert.match(decodeURIComponent(page.url()), /l=place,contour,shield/);
	await page.evaluate(async () => {
		const c = await globe.snapshot();
		c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
		document.getElementById("globe").prepend(c);
	});
	await page.screenshot({ path: new URL("theme-settings.png", out).pathname });
	// スイッチは 2 列、スマホの縦の幅では 1 列。どれも板からはみ出さない
	const lines = () =>
		page.evaluate(() => {
			const box = document.getElementById("settings"),
				l = [...document.querySelectorAll("#options > label.row:not(.wide)")].filter((e) => !e.hidden);
			return [
				new Set(l.map((e) => e.offsetLeft)).size,
				box.scrollWidth <= box.clientWidth && l.every((e) => e.scrollWidth <= e.clientWidth),
			];
		});
	assert.deepEqual(await lines(), [2, true]);
	const rows = () => page.evaluate(() => new Set([...document.querySelectorAll("#options .chips button")].map((b) => b.offsetTop)).size);
	assert.equal(await rows(), 1, "the color themes sit in one line");
	// 時間帯を替えても時刻は動かず、読み方だけが変わる。日付と棒は、選んだ時間帯で読む
	assert.equal(await page.getByRole("switch", { name: "今の雲", exact: true }).count(), 1);
	await page.evaluate(() => globe.setTime(Date.UTC(2026, 11, 30, 20, 42)));
	assert.equal(await page.getByRole("switch", { name: "雲", exact: true }).count(), 1);
	const read = () =>
		page.evaluate(() => [
			document.querySelector("#options input[type=date]").value,
			document.querySelector("#options output").textContent,
		]);
	const zone = page.locator("#options .zone select");
	await zone.selectOption("Asia/Tokyo");
	assert.deepEqual(await read(), ["2026-12-31", "05:42"]);
	assert.equal(await page.locator("#options .zone small").textContent(), "JST");
	assert.equal(await page.evaluate(() => globe.time), Date.UTC(2026, 11, 30, 20, 42));
	await page.locator("#options input[type=range]").fill("720");
	assert.equal(await page.evaluate(() => globe.time), Date.UTC(2026, 11, 31, 3));
	await zone.selectOption("America/New_York");
	assert.deepEqual(await read(), ["2026-12-30", "22:00"]);
	await page.setViewportSize({ width: 390, height: 844 });
	assert.deepEqual(await lines(), [1, true]);
	assert.equal(await rows(), 1);
	await page.screenshot({ path: new URL("theme-settings-phone.png", out).pathname });
	await page.setViewportSize({ width: 960, height: 640 });
	await b(/^標準$/).click();
	for (const n of ["道路", "鉄道", "等高線", "道路番号"]) await s(n).click();
	assert.doesNotMatch(page.url(), /[?&][cl]=/);
	// 並びは、太陽光とその関連から
	await s("太陽光").click();
	const names = await page
		.getByRole("switch")
		.evaluateAll((l) => l.map((e) => e.closest("label").firstElementChild.firstChild.nodeValue));
	assert.deepEqual(names.slice(0, 3), ["太陽光", "山の影", "夜の窓明かり"]);
});
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
