// V3 の頁（pages/）：それぞれを開き、描けた事と、操作に答える事を見る。node tests/pages.mjs [名前…]
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = new URL("..", import.meta.url).pathname,
	asked = process.argv.slice(2);
mkdirSync(new URL("shots/", import.meta.url), { recursive: true });
const dev = await (await createServer({ root, logLevel: "error", server: { port: 0 } })).listen(),
	base = dev.resolvedUrls.local[0],
	browser = await chromium.launch({
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
	});
let failed = 0;
const step = async (name, hash, run) => {
	if (asked.length && !asked.includes(name)) return;
	const t = Date.now(),
		page = await browser.newPage({ viewport: { width: 1000, height: 700 }, timezoneId: "Asia/Tokyo" }),
		bad = [];
	page.on("pageerror", (e) => bad.push(e.message));
	page.on("response", (r) => r.status() >= 400 && !/favicon/.test(r.url()) && bad.push(`${r.status()} ${r.url()}`));
	try {
		await page.goto(`${base}${name}.html?test&lang=en&src=${base}demo${hash}`);
		await page.waitForFunction((n) => window[`${n}Ready`], name, { timeout: 60000 });
		await run(page);
		assert.deepEqual(bad, [], "nothing is missing");
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message, bad.join(" / "));
	} finally {
		await page.close();
	}
};
/** 地図を写して、地点の画素を読む */
const colors = async (page, name, at) => {
	const { png, got } = await page.evaluate(async (at) => {
		const c = await globe.snapshot({ labels: false, wait: 30000 }),
			e = document.createElement("canvas"),
			g = e.getContext("2d");
		e.width = c.width;
		e.height = c.height;
		g.drawImage(c, 0, 0);
		const k = c.width / innerWidth;
		return {
			png: e.toDataURL().split(",")[1],
			got: at.map((p) => {
				const [x, y] = globe.project(p);
				return [...g.getImageData(x * k, y * k, 1, 1).data];
			}),
		};
	}, at);
	writeFileSync(new URL(`shots/page-${name}.png`, import.meta.url), Buffer.from(png, "base64"));
	return got;
};
/** 地点の上に、マウスを乗せる */
const hover = async (page, at) => {
	const [x, y] = await page.evaluate((p) => globe.project(p), at);
	await page.mouse.move(x, y);
	await page.waitForTimeout(300);
	return page.locator("#tip").innerText();
};

await step("clock", "#3/20/20/t=2026-07-15T12:00Z", async (page) => {
	const seas = await colors(page, "clock", [
		[-38, 0],
		[-28, 0],
		[-20, 0],
		[-10, 0],
	]);
	assert.ok(
		seas.some((a) => seas.some((b) => Math.hypot(...[0, 1, 2].map((i) => a[i] - b[i])) > 15)),
		`zones on the sea have their own colours, on the whole Earth: ${seas.join(" ")}`,
	);
	assert.match(await page.locator("#panel").innerText(), /9:00\sPM/, "the time of the viewer (Tokyo)");
	assert.match(
		await hover(page, [2.4, 47]),
		/2:00\sPM[\s\S]*Central European Summer Time[\s\S]*Daylight saving time[\s\S]*7 hr behind you[\s\S]*France/,
	);
	await page.keyboard.down("Shift");
	assert.match(await hover(page, [24, -3]), /2 time zones[\s\S]*Kinshasa/, "Shift lists the zones of a country");
	await page.keyboard.up("Shift");
	const [x, y] = await page.evaluate(() => globe.project([31, 27]));
	await page.mouse.click(x, y);
	await page.waitForFunction(() => /Egypt/.test(document.querySelector(".pin").innerText), null, { timeout: 5000 });
	await page.locator("#panel input").evaluate((e) => {
		e.value = "0";
		e.dispatchEvent(new Event("input"));
	});
	assert.ok(await page.evaluate(() => globe.live), "the slider at 0 follows the real time");
});
await browser.close();
await dev.close();
process.exit(failed ? 1 : 0);
