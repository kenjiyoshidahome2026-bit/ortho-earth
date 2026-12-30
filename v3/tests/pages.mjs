// V3 の頁（pages/）：それぞれを開き、描けた事と、操作に答える事を見る。node tests/pages.mjs [名前…]
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";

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
const step = async (name, hash, run, before) => {
	if (asked.length && !asked.includes(name)) return;
	const t = Date.now(),
		page = await browser.newPage({ viewport: { width: 1000, height: 700 }, timezoneId: "Asia/Tokyo" }),
		bad = [];
	page.on("pageerror", (e) => bad.push(e.message));
	page.on("response", (r) => r.status() >= 400 && !/favicon/.test(r.url()) && bad.push(`${r.status()} ${r.url()}`));
	try {
		await before?.(page);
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
// 公園の台帳・区域・写真・記事は外に在るので、小さい作り物で答える
await step(
	"parks",
	"#7/33/131",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText();
		assert.equal(await page.locator(".card").count(), 2);
		assert.match(await text("#panel"), /2 parks/);
		await page.locator("#panel input").fill("oita");
		assert.equal(await page.locator(".card").count(), 1, "search by prefecture");
		await page.locator("#panel input").fill("");
		await page.locator(".more button").click();
		await page.waitForFunction(
			() => !document.querySelector(".more button").disabled && document.querySelectorAll(".key span").length === 7,
		);
		const [red, green, blue] = (await colors(page, "parks-zones", [[131.2, 33.2]]))[0];
		assert.ok(blue > red + 60 && green > red, `the marine zone is blue: ${[red, green, blue]}`);
		await page.locator(".more button").click();
		const [x, y] = await page.evaluate(() => globe.project([131, 33]));
		await page.mouse.move(x, y);
		await page.waitForFunction(() => document.querySelector(".card.lit")?.dataset.id === "aso");
		await page.mouse.click(x, y);
		await page.waitForFunction(() => /A park with a volcano/.test(document.querySelector("#panel").innerText));
		assert.match(await text(".facts"), /December 4, 1934[\s\S]*730 km²[\s\S]*Kumamoto/);
		assert.match(page.url(), /p=aso/);
		await page.waitForFunction(() => globe.view.pitch > 40, null, { timeout: 20000 });
		await page.keyboard.press("ArrowRight");
		assert.match(await text("figcaption"), /Ise-Shima/);
		await page.keyboard.press("Escape");
		assert.equal(await page.locator(".card").count(), 2, "Esc goes back to the list");
		await page.getByRole("button", { name: "United States" }).click();
		await page.waitForFunction(
			() => document.querySelectorAll(".card").length === 1 && /Yellowstone/.test(document.querySelector(".card").innerText),
		);
		assert.match(await page.title(), /United States/);
	},
	async (page) => {
		const square = (x, y, d) => new Float64Array([x - d, y - d, x + d, y - d, x + d, y + d, x - d, y + d, x - d, y - d]),
			shapes = (key, rows) =>
				bytes(
					Buffer.from(
						buildGeoPBF(
							keysHead([key]),
							Buffer.concat(
								rows.map(([v, ...at]) => writeShape({ type: 2, parts: [square(...at)], props: { [key]: v } }, [key])),
							),
						),
					),
				),
			park = (id, name, x, y, more) => ({
				id,
				name: { en: name },
				wiki: { en: name },
				region: more.region,
				bbox: [x - 0.5, y - 0.5, x + 0.5, y + 0.5],
				photo: { src: "https://photo.test/a.png", artist: "A", license: "CC0" },
				...more,
			}),
			json = (o) => ({ json: o, headers: { "access-control-allow-origin": "*" } }),
			bytes = (body) => ({ body, contentType: "application/octet-stream", headers: { "access-control-allow-origin": "*" } });
		const answers = {
			"japan/parks.json": json({
				prefNames: { 43: { en: "Kumamoto" }, 44: { en: "Oita" }, 24: { en: "Mie" } },
				parks: [
					park("aso", "Aso-Kuju National Park", 131, 33, {
						region: "kyushu-okinawa",
						designated: "1934-12-04",
						areaHa: 73017,
						prefs: ["43", "44"],
					}),
					park("ise", "Ise-Shima National Park", 136.8, 34.4, {
						region: "kinki",
						designated: "1946-11-20",
						areaHa: 55544,
						prefs: ["24"],
					}),
				],
			}),
			"japan/parks.geopbf": shapes("id", [
				["aso", 131, 33, 0.5],
				["ise", 136.8, 34.4, 0.5],
			]),
			nps_all: shapes("地域区", [["海域公園地区", 131.2, 33.2, 0.2]]),
			"us/parks-us.json": json({
				stateNames: { WY: { en: "Wyoming" } },
				parks: [
					park("yellowstone", "Yellowstone National Park", -110.5, 44.6, {
						region: "intermountain",
						established: "1872-03-01",
						areaKm2: 8983,
						states: ["WY"],
					}),
				],
			}),
			"us/parks-us.geopbf": shapes("id", [["yellowstone", -110.5, 44.6, 0.5]]),
		};
		await page
			.context()
			.route(/ortho-data\/|\/nps_all$/, (r) =>
				r.fulfill(answers[/ortho-data\/(.*)|(nps_all)/.exec(r.request().url()).slice(1).find(Boolean)]),
			);
		await page.route(/photo\.test/, (r) => r.abort());
		await page.route(/wikipedia\.org/, (r) => r.fulfill(json({ extract: "A park with a volcano." })));
	},
);
await browser.close();
await dev.close();
process.exit(failed ? 1 : 0);
