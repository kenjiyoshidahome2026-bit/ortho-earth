// V3 の頁（pages/）：それぞれを開き、描けた事と、操作に答える事を見る。node tests/pages.mjs [名前…]
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";
import { buildGeoPBF as quakeFile } from "../pages/quakes/usgs.ts";
import { surfelBundle } from "./make-surfels.mjs";
import { hexFile } from "./make-hexes.mjs";
import { gridDisk, latLngToCell } from "h3-js";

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
const step = async (name, hash, run, before, more = "") => {
	if (asked.length && !asked.includes(name)) return;
	const t = Date.now(),
		page = await browser.newPage({ viewport: { width: 1000, height: 700 }, timezoneId: "Asia/Tokyo" }),
		bad = [];
	page.on("pageerror", (e) => bad.push(e.message));
	page.on("response", (r) => r.status() >= 400 && !/favicon/.test(r.url()) && bad.push(`${r.status()} ${r.url()}`));
	try {
		await before?.(page);
		await page.goto(`${base}${name}.html?test&lang=en&src=${base}demo${more}${hash}`);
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

// WebGPU の無いブラウザでは、V2 の同じ所への道を出す
for (const [path, href] of [
	["index.html?lang=ja#16/35.68/139.77/60t", "https://www.ortho-earth.com/japan/?lang=ja#16/35.68/139.77/60t"],
	["clock.html?lang=ja", "https://www.ortho-earth.com/globe/clock?lang=ja"],
	["city.html?lang=ja&city=kyoto", "https://www.ortho-earth.com/kyoto/?lang=ja"],
]) {
	if (asked.length && !asked.includes("older")) break;
	const page = await browser.newPage();
	try {
		await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined }));
		await page.goto(base + path);
		const link = page.locator("#message a");
		await link.waitFor({ timeout: 30000 });
		assert.equal(await link.getAttribute("href"), href);
		assert.match(await page.locator("#message").innerText(), /WebGPU が要ります[^]*前の版/);
		await page.screenshot({ path: new URL(`shots/older-${path.split(".")[0]}.png`, import.meta.url).pathname });
		console.log("ok older", path);
	} catch (e) {
		failed++;
		console.log("not ok older", path, e.message);
	} finally {
		await page.close();
	}
}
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
// 升を選ぶ → 建物だけの 3D → 隣の升 → 地図
await step("studio", "#14.9/35.681/139.767", async (page) => {
	const text = () => page.locator("#panel").innerText(),
		/** 145 m の棟の真ん中 */ TOWER = [139.76756, 35.680543],
		opened = (n) => page.waitForFunction((n) => window.studioCell === n, n, { timeout: 30000 }),
		press = async (at) => {
			const [x, y] = await page.evaluate((p) => globe.project(p), at);
			await page.mouse.click(x, y);
		};
	await page.waitForFunction(() => studio.grid.cellAt(500, 350) !== null); // 地面が届くまで
	await press([139.767, 35.681]);
	await opened(20797703);
	assert.match(await text(), /Cell 1\/2003-1569[^]*LoD0: footprint only\s+1,237[^]*LoD2: with a roof shape\s+52/);
	assert.ok(!/LoD1/.test(await text()), "a kind that is not here has no row");
	assert.match(page.url(), /cell=20797703/);
	const see = (more) => page.evaluate((m) => globe.jumpTo({ lon: 139.767, lat: 35.681, zoom: 16.5, pitch: 0, bearing: 0, ...m }), more);
	await see();
	const shot = () => colors(page, "studio", [TOWER]);
	await press(TOWER);
	await page.locator(".picked b").waitFor({ timeout: 10000 });
	assert.match(await page.locator(".picked").innerText(), /^Building.*145 m/);
	const [r, , b] = (await shot())[0];
	assert.ok(b > r + 60, "the chosen building is blue");
	await page.locator(".kinds input").first().uncheck();
	assert.ok(await page.locator(".picked").isHidden());
	const [x, , z] = (await shot())[0];
	assert.ok(x > z, "without LoD0 the ground shows");
	await page.locator(".kinds input").first().check();
	assert.equal(await page.locator(".arrow:visible").count(), 4);
	const to = await page.evaluate(async () => (await import("/pages/studio/grid.ts")).neighbours(20797703).filter((n) => n.edge)[0].npix);
	await page.locator(".arrow").first().dispatchEvent("click");
	await opened(to);
	await page.getByRole("button", { name: "Map", exact: true }).click();
	assert.equal(await page.evaluate(() => globe.cut), null);
	assert.equal(await page.locator(".arrow:visible").count(), 0);
	await page.waitForFunction(() => globe.view.pitch === 0 && globe.view.zoom < 14.8);
	await page.waitForTimeout(500);
	await press(TOWER);
	await opened(20797703);
	await page.getByRole("button", { name: "Back to the globe" }).click();
	assert.ok(!/cell=/.test(page.url()));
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
// 地形：台帳と形は小さい作り物で
await step(
	"terrain",
	"#5/30/100",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText();
		assert.match(await text("#panel"), /Mountains & relief\s+3/);
		const [band, land] = await colors(page, "terrain", [
			[100, 30],
			[100, 34],
		]);
		assert.ok(Math.hypot(...[0, 1, 2].map((i) => band[i] - land[i])) > 20, `the range has a band: ${band} / ${land}`);
		await page.getByRole("button", { name: "Ranking" }).click();
		assert.deepEqual(await page.locator(".terrain li span").allInnerTexts(), ["High Peak", "Low Peak"], "by height");
		await page.locator(".terrain li").first().click();
		assert.match(await text(".detail"), /High Peak[\s\S]*8,000 m/);
		assert.match(page.url(), /q=Q1/);
		await page.keyboard.press("Escape");
		assert.ok(await page.locator(".detail").isHidden());
		await page.getByRole("button", { name: "Compare" }).click();
		assert.equal(await page.locator("#chart path").count(), 2);
		await page.evaluate(() => globe.jumpTo({ lon: 100, lat: 24, zoom: 5 }));
		await page.waitForTimeout(300);
		assert.match(await hover(page, [103, 24]), /Long River river[\s\S]*3,000 km/);
		await page.getByRole("button", { name: "Japan" }).click();
		await page.waitForFunction(
			() => /Landforms of Japan/.test(document.title) && /Highest volcanoes/.test(document.querySelector("#panel").innerText),
		);
	},
	async (page) => {
		const headers = { "access-control-allow-origin": "*" },
			names = ["qid", "category", "shape", "width"],
			form = (type, at, props) => writeShape({ type, parts: [Float64Array.from(at)], props }, names),
			world = {
				items: [
					{ qid: "Q1", category: "peak", rank: 0, name: { en: "High Peak" }, coord: [90, 28], elevation: 8000 },
					{ qid: "Q2", category: "peak", rank: 0, name: { en: "Low Peak" }, coord: [95, 38], elevation: 3000 },
					{ qid: "Q3", category: "range", rank: 0, name: { en: "Some Range" }, coord: [100, 30] },
					{ qid: "Q4", category: "river", rank: 0, name: { en: "Long River" }, coord: [100, 24], length: 3000 },
				],
			},
			forms = Buffer.from(
				buildGeoPBF(
					keysHead(names),
					Buffer.concat([
						form(1, [96, 30, 100, 30, 104, 30], { qid: "Q3", category: "range", shape: "axis", width: 200 }),
						form(1, [96, 24, 100, 24, 104, 24], { qid: "Q4", category: "river", shape: "line" }),
					]),
				),
			);
		await page.route(/ortho-data\//, (r) =>
			/json$/.test(r.request().url())
				? r.fulfill({ json: world, headers })
				: r.fulfill({ body: forms, contentType: "application/octet-stream", headers }),
		);
	},
);
// 鳥獣の捕獲記録：台帳は小さい作り物で
await step(
	"choju",
	"#11/36.6/138.6",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText();
		await page.waitForFunction(() => window.chojuReady);
		assert.match(await text("#panel"), /2 件を表示中[\s\S]*イノシシ\s+1[\s\S]*シカ\s+1/);
		const near = async (name) => (await colors(page, name, [[138.62, 36.62]]))[0];
		let [r, g, b] = await near("choju");
		assert.ok(r > 150 && b < 100, `a boar is brown: ${[r, g, b]}`);
		assert.match(await hover(page, [138.62, 36.62]), /イノシシ 2024\/12\/07 15:10[\s\S]*群馬県草津町[\s\S]*廃棄/);
		assert.match(await hover(page, [138.55, 36.56]), /作り物の森 鳥獣保護区[\s\S]*県指定/, "the protected area under the pointer");
		const [x, y] = await page.evaluate(() => globe.project([138.62, 36.62]));
		await page.mouse.click(x, y);
		assert.match(await text(".detail"), /イノシシ[\s\S]*体重\s+40 kg[\s\S]*捕獲地点/);
		await page.keyboard.press("Escape");
		await page.locator("#panel label", { hasText: "イノシシ" }).click();
		assert.match(await text("#panel"), /1 件を表示中/);
		[r, g, b] = await near("choju-off");
		assert.ok(b > 100, `it goes away with its species: ${[r, g, b]}`);
	},
	async (page) => {
		const head = "hkk_tm,市区町村コード,緯度,経度,座標の出所,獣種,利用区分,estimate_length,estimate_weight,receipt_no,hkk_user_id",
			ring = [
				[138.5, 36.5],
				[138.6, 36.5],
				[138.6, 36.6],
				[138.5, 36.6],
				[138.5, 36.5],
			],
			files = {
				"captures.csv": `\uFEFF${head}\n2024-12-07 15:10:47,10426,36.62,138.62,捕獲地点,イノシシ,廃棄（埋設・焼却）,,40,r1,\n2025-01-08 09:00:00,10426,36.65,138.7,送信位置,シカ,ジビエ（施設搬入）,,,r2,\n`,
				"munis.csv": "\uFEFF市区町村コード,都道府県,市区町村名\n10426,群馬県,群馬県草津町\n",
				"hogoku.geojson": JSON.stringify({
					type: "FeatureCollection",
					features: [
						{
							type: "Feature",
							properties: { n: "作り物の森", p: 10, a: 2, k: 1, d0: "2010-11-01", d1: "2030-10-31", y: 2015 },
							geometry: { type: "Polygon", coordinates: [ring] },
						},
					],
				}),
			};
		await page.route("**/japan/choju/*", (r) => r.fulfill({ body: files[new URL(r.request().url()).pathname.split("/").pop()] }));
	},
);

// 都市：見本の街の上に、横浜の台帳を小さい作り物で
await step(
	"city",
	"#17/35.681/139.767/0/40",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText(),
			button = (name) => page.locator(".yk-panel").getByRole("button", { name });
		assert.match(await text(".yk-panel"), /Yokohama/);
		assert.equal(await page.locator(".town option").count(), 8, "eight towns to choose from");
		assert.ok(await page.evaluate(() => Math.abs(globe.view.zoom - 17) < 0.1), "a link with a view is kept");
		await page.waitForFunction(() => /1/.test(document.querySelector(".fac-n").innerText));
		await page.waitForTimeout(500);
		// 点は、地図の上に重ねた 2D の層に描かれる
		const [r, g, b] = await page.evaluate(() => {
			const [x, y] = globe.project([139.767, 35.681]);
			for (const c of document.querySelectorAll("#globe canvas")) {
				const k = c.width / innerWidth,
					d = c.getContext("2d")?.getImageData(x * k, y * k, 1, 1).data;
				if (d?.[3] === 255) return [...d];
			}
			return [];
		});
		assert.ok(r > 180 && g < 120 && b < 90, `the town hall is a red dot: ${[r, g, b]}`);
		const at = await page.evaluate(() => globe.project([139.767, 35.681]));
		await page.mouse.click(...at);
		await page.locator(".yk-pop").waitFor();
		assert.match(await text(".yk-pop"), /Test Hall/, "a dot tells its name");
		for (const [tab, says] of [
			["transit", "Walking distance"],
			["sight", "Landmark"],
			["risk", "Flood"],
			["tools", "Viewshed"],
		]) {
			await page.locator(`[data-tab=${tab}]`).click();
			await page.waitForFunction((t) => document.querySelector(".yk-panel").innerText.includes(t), says);
		}
		// 街の外の覆い：傾けても、街の中は塗らず、外だけを塗る
		const veil = (ll) =>
				page.evaluate((ll) => {
					const [x, y] = globe.project(ll);
					return Math.max(
						...[...document.querySelectorAll("#globe canvas")].map((c) => {
							const k = c.width / innerWidth;
							return c.getContext("2d")?.getImageData(x * k, y * k, 1, 1).data[3] ?? 0;
						}),
					);
				}, ll),
			seen = await page.evaluate(() => globe.view);
		for (const pitch of [0, 60, 80]) {
			await page.evaluate((pitch) => globe.jumpTo({ lon: 139.77, lat: 35.678, zoom: 14, pitch }), pitch);
			await page.waitForTimeout(700);
			assert.equal(await veil([139.7655, 35.6775]), 0, `inside the town, tilted ${pitch}`);
			assert.ok((await veil([139.757, 35.6785])) > 20, `outside the town, tilted ${pitch}`);
		}
		await page.evaluate((v) => globe.jumpTo(v), seen);
		await page.waitForTimeout(500);
		// 自宅のまわりを調べた地点を、名前を付けて残す
		const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("yk-places") ?? "[]").map((p) => p.n));
		await page.locator(".hm-tap").click();
		assert.ok(await page.locator(".home-out").isHidden(), "the button is not a tap on the map under it");
		await page.mouse.click(...(await page.evaluate(() => globe.project([139.768, 35.682]))));
		await page.locator(".hm-svf input").fill("Home");
		assert.match(await text(".hm-sv"), /shared device/);
		await page.locator(".hm-svf button").click();
		assert.match(await text(".hm-saved"), /Home/);
		assert.deepEqual(await kept(), ["Home"]);
		await page.locator(".pl-del").click();
		assert.deepEqual(await kept(), [], "removed from the device too");
		await button(/^Viewshed/).click();
		await button(/Clear the viewshed/).waitFor({ timeout: 30000 });
		await button(/^Clip/).click();
		assert.ok(await page.evaluate(() => !!globe.cut), "a square of the town is cut out");
		// 検索：この街の台帳から探して、そこへ飛ぶ。言語を替えると、その言語で開き直す
		await page.evaluate(() =>
			localStorage.setItem("v3.recent", JSON.stringify([{ title: "Tycho", note: "Moon", lon: 1, lat: 1, zoom: 5, body: "moon" }])),
		);
		await page.locator(".yk-panel .find").click();
		assert.equal(await page.locator("#hits [role=option]").count(), 0, "a crater of the Moon is not offered in a town");
		await page.locator("#search input").fill("Test Hall");
		await page.locator("#hits [role=option]", { hasText: "Test Hall" }).first().waitFor();
		await page.screenshot({ path: new URL("shots/page-city-search.png", import.meta.url).pathname });
		await page.locator("#hits [role=option]").first().click();
		await page.waitForFunction(() => globe.view.zoom === 16.5 && Math.abs(globe.view.lat - 35.681) < 0.001);
		assert.ok(await page.locator("#search").isHidden());
		assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("v3.recent")).map((h) => h.title)), [
			"Test Hall",
			"Tycho",
		]);
		assert.equal(await page.locator(".lang option").count(), 26);
		await page.locator(".lang select").selectOption("ja");
		await page.waitForFunction(() => window.cityReady && document.documentElement.lang === "ja" && /横浜/.test(document.title));
		await page.screenshot({ path: new URL("shots/page-city-ja.png", import.meta.url).pathname });
		await page.setViewportSize({ width: 390, height: 700 });
		await page.locator(".oe-panel-fold").click();
		await page.locator(".yk-panel .find").click();
		assert.ok(await page.locator("#search input").isVisible(), "the search opens on a folded panel");
		await page.screenshot({ path: new URL("shots/page-city-phone.png", import.meta.url).pathname });
		await page.locator(".lang select").selectOption("en");
		await page.waitForFunction(() => window.cityReady && document.documentElement.lang === "en");
	},
	async (page) => {
		const box = [139.7, 35.65, 139.82, 35.72],
			[a, b, c, d] = box,
			files = {
				"wards.json": {
					type: "FeatureCollection",
					city: [
						[
							[139.76, 35.67],
							[139.78, 35.67],
							[139.78, 35.69],
							[139.76, 35.69],
							[139.76, 35.67],
						],
					],
					features: [
						{
							type: "Feature",
							properties: { code: "14101", name: "鶴見区", bbox: box },
							geometry: {
								type: "MultiPolygon",
								coordinates: [
									[
										[
											[a, b],
											[c, b],
											[c, d],
											[a, d],
											[a, b],
										],
									],
								],
							},
						},
					],
				},
				"facilities.json": { cats: ["区役所・行政"], rows: [[139.767, 35.681, "Test Hall", 0, "1-1", "区役所"]] },
			};
		// 地点の調べは、国の地図の画素と住所も見る：外へは出さず、色の無い絵と空の答えを返す
		const clear = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
		await page.route(/\.gsi\.go\.jp\//, (r) =>
			r.fulfill({
				headers: { "access-control-allow-origin": "*" },
				...(/\.png/.test(r.request().url()) ? { contentType: "image/png", body: Buffer.from(clear, "base64") } : { json: {} }),
			}),
		);
		await page.route(/ortho-data\/japan\/yokohama\//, (r) => r.fulfill({ json: files[r.request().url().split("/").pop()] ?? null }));
	},
);
// 地震：作り物の GeoPBF 4 件。深い震源も、地面を透かして見える
await step(
	"quakes",
	"#5/20/160",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText();
		await page.waitForFunction(() => /Showing 4/.test(document.querySelector("#panel").innerText));
		assert.match(await text("#panel"), /1967–\d{4}\n/);
		assert.match(await text("#panel"), /Showing 4[\s\S]*of which 2 spheres above M6[\s\S]*4 total/);
		const [shallow, deep, none] = await colors(page, "quakes", [
			[168, 20],
			[160, 20],
			[150, 25],
		]);
		assert.ok(shallow[0] > 200 && shallow[2] < 140, `a shallow one is red: ${shallow}`);
		assert.ok(deep[2] > 100 && deep[2] > deep[0] + 40, `a deep one is blue, seen through the ground: ${deep}`);
		assert.ok(Math.max(...none.slice(0, 3)) < 90, `the ground is dark: ${none}`);
		const [x, y] = await page.evaluate(() => globe.project([160, 20]));
		await page.mouse.click(x, y);
		await page.locator("#info").waitFor({ timeout: 5000 });
		assert.match(await text("#info"), /M7\.5[\s\S]*Depth 600\.0 km[\s\S]*Deep under a test[\s\S]*2001-05-01 00:00:00 UTC/);
		await page.locator("#panel .two input").nth(3).fill("5");
		await page.waitForFunction(() => /Showing 2/.test(document.querySelector("#panel").innerText));
		await page.locator("#panel .two input").nth(3).fill("9.5");
		await page.getByRole("button", { name: "Play" }).click();
		await page.locator(".quake", { hasText: "M8.0" }).waitFor({ timeout: 30000 });
		assert.match(await text("#clock"), /2001/, "played year by year, with a tag on the great ones");
		await page.keyboard.press("Escape");
		assert.ok(await page.locator("#clock").isHidden());
	},
	async (page) => {
		const rows = [
			["2001-02-03T04:05:06Z", 168, 20, 10, 8, "Off a test"],
			["2001-05-01T00:00:00Z", 160, 20, 600, 7.5, "Deep under a test"],
			["2001-06-01T00:00:00Z", 162, 15, 30, 4, null],
			["2003-01-01T00:00:00Z", 165, 12, 30, 4.5, null],
		];
		const body = Buffer.from(
			await quakeFile(
				{
					N: rows.length,
					order: rows.map((_, i) => i),
					T: rows.map((r) => Date.parse(r[0])),
					LON: rows.map((r) => r[1]),
					LAT: rows.map((r) => r[2]),
					DEP: rows.map((r) => r[3]),
					MAG: rows.map((r) => r[4]),
					X: [rows.map((r) => r[5])],
					extra: ["place"],
				},
				{ minmag: 2, start: "2001-01-01", end: "2003-01-01" },
			),
		);
		await page.route("https://quakes.test/**", (r) => r.fulfill({ body, headers: { "access-control-allow-origin": "*" } }));
	},
	"&data=https://quakes.test/a.pbf",
);
// 世界の国：探す・並べる・大きな旗・地球儀で指す。台帳と旗は作り物
// 変換：落とす → 属性の表 → 14 の形式で書き出す → 書いた物を読み戻す
await step("geopbf", "", async (page) => {
	const press = (name) => page.locator("#panel").getByRole("button", { name, exact: true }),
		note = page.locator("#note"),
		about = page.locator("#panel .dim", { hasText: "GeoPBF" });
	const shapes = {
		type: "FeatureCollection",
		features: [
			{
				type: "Feature",
				properties: { code: "01", name: "川" },
				geometry: {
					type: "LineString",
					coordinates: [
						[139, 35],
						[139.5, 35.2],
					],
				},
			},
			{
				type: "Feature",
				properties: { code: "02", name: "池" },
				geometry: {
					type: "Polygon",
					coordinates: [
						[
							[140, 35],
							[140.2, 35],
							[140, 35.2],
							[140, 35],
						],
					],
				},
			},
		],
	};
	const file = page.locator("body > input[type=file]");
	await file.setInputFiles({ name: "waters.geojson", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(shapes)) });
	await about.waitFor();
	assert.match(await about.innerText(), /^2 · /);
	assert.equal(await page.evaluate(() => globe.local.count), 2);
	await press("Property table").click();
	await page.locator("#table .body div", { hasText: "池" }).waitFor();
	await page.keyboard.press("Escape");
	const made = {};
	for (const name of [
		"GeoPBF",
		"GeoJSON",
		"NDJSON",
		"TopoJSON",
		"FlatGeobuf",
		"Shapefile",
		"KML / KMZ",
		"GPX",
		"GML",
		"CZML",
		"GeoParquet",
		"PMTiles",
		"CSV",
		"Excel",
	]) {
		if (name === "PMTiles") await page.locator("#panel input[type=number]").fill("6");
		const [d] = await Promise.all([
			page.waitForEvent("download", { timeout: 20000 }).catch(async () => assert.fail(`${name}: ${await note.innerText()}`)),
			press(name).click(),
		]);
		made[name] = { name: d.suggestedFilename(), buffer: readFileSync(await d.path()) };
		assert.ok(made[name].buffer.length > 50, name);
		await page.waitForFunction(() => !document.querySelector(".chips button:disabled"));
	}
	assert.match(made.CSV.buffer.toString(), /"01",川,"LINESTRING \(139 35,139\.5 35\.2\)"/);
	for (const name of ["GeoPBF", "FlatGeobuf", "Shapefile", "KML / KMZ", "GeoParquet", "CSV", "Excel"]) {
		await press("Done").click();
		assert.equal(await page.evaluate(() => globe.local), null);
		await file.setInputFiles({ mimeType: "application/octet-stream", ...made[name] });
		await page.waitForFunction(() => globe.local || /Failed/.test(document.getElementById("note").textContent));
		assert.equal(await page.evaluate(() => globe.local?.count), 2, `${name}: ${await note.innerText()}`);
	}
	await press("Done").click();
	await file.setInputFiles({ name: "bad.geojson", mimeType: "application/json", buffer: Buffer.from("{") });
	await page.waitForFunction(() => /^Failed to load/.test(document.getElementById("note").textContent));
});
// 日本の公開 GIS データ：探す → ファイルを選ぶ（zip の中の要る所だけを読む）→ 描く・戻る・市区町村・アメダス
{
	const API = "https://api.ortho-earth.com",
		SET = {
			dataset_code: "T01",
			title: "試しの区域",
			license: "CC_BY_4.0",
			attributes: { T_001: "番号", T_002: "区域名" },
			files: [
				{
					target: "https://nlftp.mlit.go.jp/t.zip#t_13.geojson",
					format: "geojson",
					scope: "都道府県",
					pref_code: "13",
					year: 2020,
				},
				{
					target: "https://nlftp.mlit.go.jp/t.zip#t_14.geojson",
					format: "geojson",
					scope: "都道府県",
					pref_code: "14",
					year: 2020,
				},
			],
		},
		square = (name) =>
			JSON.stringify({
				type: "FeatureCollection",
				features: [
					{
						type: "Feature",
						properties: { T_001: "1", T_002: name },
						geometry: {
							type: "Polygon",
							coordinates: [
								[
									[139.6, 35.6],
									[139.8, 35.6],
									[139.8, 35.8],
									[139.6, 35.6],
								],
							],
						},
					},
				],
			}),
		CORS = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" };
	let ranges = 0;
	await step(
		"gishub",
		"",
		async (page) => {
			const press = (name) => page.locator("#panel").getByRole("button", { name }),
				loaded = () => page.waitForFunction(() => globe.local || /失敗/.test(document.getElementById("note").textContent));
			await page.getByPlaceholder("データを探す").fill("区域");
			assert.equal(await press("アメダス").count(), 0);
			await press("試しの区域").click();
			assert.match(page.url(), /d=T01/);
			await page.getByLabel("都道府県").selectOption("14");
			await press("神奈川").click();
			await loaded();
			assert.deepEqual(await page.evaluate(() => [globe.local.count, globe.local.fields[0][0], globe.local.credit]), [
				1,
				"T_002",
				"国土数値情報（試しの区域）（国土交通省）を加工",
			]);
			assert.ok(ranges > 2, "only parts of the zip were read");
			assert.equal(await page.locator("#panel h2:visible").first().innerText(), "試しの区域 · 神奈川（2020）");
			await press("終わる").click();
			await press("← 戻る").click();
			await page.getByPlaceholder("データを探す").fill("市区町村の");
			await press("市区町村のオープンデータ").click();
			await page.getByPlaceholder("市区町村").fill("静岡市");
			await press("静岡 静岡市").click();
			await page.getByText("地番図・地籍").first().waitFor();
			await press("← 戻る").click();
			await press("← 戻る").click();
			await page.getByPlaceholder("データを探す").fill("");
			await press("アメダス観測所").click();
			await loaded();
			await page.getByText("有線ロボット雨量計").waitFor();
		},
		async (page) => {
			const { encodeZIP } = await import("geopbf/encodeZIP"),
				files = ["t_13", "t_14"].map((n) => new File([square(n)], `${n}.geojson`)),
				zip = Buffer.from(await (await encodeZIP(files)).arrayBuffer());
			await page.route(`${API}/bucket/catalog/**`, (r) =>
				/index/.test(r.request().url())
					? r.fulfill({ headers: CORS, json: [{ dataset_code: "T01", title: SET.title, license: SET.license, file_count: 2 }] })
					: r.fulfill({ headers: CORS, json: SET }),
			);
			await page.route("https://nlftp.mlit.go.jp/**", (r) => r.abort());
			await page.route(`${API}/proxy/**`, (r) => {
				const m = r
					.request()
					.headers()
					.range?.match(/(\d+)-(\d+)/);
				if (!m) return r.fulfill({ headers: CORS, body: zip });
				ranges++;
				const to = Math.min(zip.length - 1, +m[2]);
				return r.fulfill({
					status: 206,
					headers: { ...CORS, "content-range": `bytes ${m[1]}-${to}/${zip.length}` },
					body: zip.subarray(+m[1], to + 1),
				});
			});
			await page.route("https://kenjiyoshidahome2026-bit.github.io/**", (r) =>
				r.fulfill({
					headers: CORS,
					body: readFileSync(new URL("../public/pages/clock-zones.geopbf", import.meta.url)),
				}),
			);
		},
	);
}
// シーンの編集：撮る・通過点・直す・やり直す・秒の線・試し見・貼る
await step("scene", "#12/35.68/139.75/40t/20r", async (page) => {
	const doc = () => page.evaluate(() => scene.doc()),
		button = (name) => page.getByRole("button", { name, exact: true }),
		look = (lon) => page.evaluate((lon) => globe.jumpTo({ ...globe.view, lon }, "earth"), lon);
	await button("📷 Shoot").click();
	await look(139.78);
	await button("◇ Waypoint").click();
	await look(139.8);
	await button("📷 Shoot").click();
	assert.deepEqual(
		(await doc()).scenes.map((r) => Object.keys(r).at(-1)),
		["view", "via", "view"],
	);
	// 通過点は字幕を持たない
	await page.getByPlaceholder("Caption").nth(1).fill("The end");
	assert.equal((await doc()).scenes[2].title, "The end");
	await page.keyboard.press("Tab");
	await button("↶ Undo").click();
	assert.equal((await doc()).scenes[2].title, "");
	await button("↷ Redo").click();
	assert.equal((await doc()).scenes[2].title, "The end");
	// つまみを右へ引くと、その行の止まる秒が延びる
	const grip = page.locator(".track b.hold").first(),
		b = await grip.boundingBox();
	await page.mouse.move(b.x + 4, b.y + 8);
	await page.mouse.down();
	await page.mouse.move(b.x + 80, b.y + 8, { steps: 4 });
	await page.mouse.up();
	assert.ok((await doc()).scenes[0].hold > 3.4, "the hold grew");
	// 秒の線の終わりを押す＝最後の構図
	const t = await page.locator(".track").boundingBox();
	await page.mouse.click(t.x + t.width - 2, t.y + 3);
	assert.ok(Math.abs((await page.evaluate(() => globe.view.lon)) - 139.8) < 0.001);
	// 試し見：枠の中で始まり、■ で終わる
	await page
		.locator("#rows li")
		.last()
		.click({ position: { x: 5, y: 5 } });
	await button("▶ From here").click();
	await page.waitForFunction(() => /The end/.test(document.getElementById("frame").innerText));
	await page.locator("#rows li.live").first().waitFor();
	await button("■ Stop").click();
	assert.equal(await page.locator("#rows li.live").count(), 0);
	// 共有の URL を貼ると、行が増える
	await page.evaluate(() => {
		const d = new DataTransfer();
		d.setData("text", "https://example.com/v3/#9/35.4/138.7/30t #9/34.7/135.5");
		document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true }));
	});
	assert.equal((await doc()).scenes.length, 5);
	// 下書きが残る
	await page.waitForFunction(() => JSON.parse(localStorage.getItem("v3.scene"))?.scenes.length === 5);
	// 雛形
	await page.locator("select", { hasText: "Templates…" }).selectOption({ index: 1 });
	assert.ok(await page.evaluate(() => scene.plan().reel.secs > 10));
});
await step(
	"world",
	"",
	async (page) => {
		// 札は画面に入ってから組まれる（content-visibility）ので、画面に出る字でなく中身を読む
		const names = () => page.locator(".nation h2").allTextContents();
		assert.deepEqual(
			(await names()).map((s) => s.trim()),
			["FranceG7", "JapanG7"],
		);
		await page.getByRole("button", { name: "Population" }).click();
		assert.match((await names())[0], /Japan/);
		await page.getByRole("searchbox").fill("paris");
		await page.waitForFunction(() => document.querySelectorAll(".nation").length === 1);
		await page.getByRole("searchbox").fill("");
		await page.waitForFunction(() => document.querySelectorAll(".nation").length === 2);
		await page.getByRole("button", { name: "table" }).click();
		assert.match(await page.locator("tbody tr").first().innerText(), /123,000,000[\s\S]*Tokyo/);
		await page.getByRole("button", { name: "Show the flag of 'Japan'" }).click();
		await page.locator(".about", { hasText: "3:2 · 2 colors" }).waitFor();
		assert.match(page.url(), /open=JP/);
		await page.locator("#flag .shape").click();
		await page.waitForFunction(() => world.map()?.then((m) => m.globe.view.lon > 130));
		assert.equal(await page.locator("#map b").innerText(), "Japan");
		await page.keyboard.press("Escape");
		assert.equal(await page.locator("#map").isVisible(), false);
	},
	(page) =>
		page.route("https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/**", (r) => {
			const path = new URL(r.request().url()).pathname.split("/globe/")[1],
				nation = (key, a3, name, capital, coord, people) => ({
					key,
					iso: [key, a3, 1],
					name: { en: name },
					capital,
					region: 3,
					un: "1956-12-18",
					area: 1000,
					coord,
					population: [2025, people],
				}),
				files = {
					"NationDB.json": {
						items: [nation("JP", "JPN", "Japan", "Q1", [138, 36], 123e6), nation("FR", "FRA", "France", "Q2", [2, 47], 68e6)],
					},
					"CityDB.json": {
						items: [
							{ qid: "Q1", name: { en: "Tokyo" } },
							{ qid: "Q2", name: { en: "Paris" } },
						],
					},
					"LanguageDB.json": { items: [] },
					"CurrencyDB.json": { items: [] },
					"manifest.json": { files: { "flags/JP.svg": "1", "flags/FR.svg": "1" } },
				},
				headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
			return files[path]
				? r.fulfill({ json: files[path], headers })
				: r.fulfill({
						headers,
						contentType: "image/svg+xml",
						body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 600"><path fill="#fff" d="M0 0h900v600H0z"/><circle fill="#bc002d" cx="450" cy="300" r="180"/></svg>',
					});
		}),
);
// 世界クイズ：国を押して答える問（日本だけの台帳）と、地形の問。台帳と旗は作り物
await step(
	"quiz",
	"",
	async (page) => {
		const tap = async (at) => {
			const [x, y] = await page.evaluate((p) => quiz.mapView.globe.project(p), at),
				b = await page.locator("#map").boundingBox();
			await page.mouse.click(b.x + x, b.y + y);
		};
		assert.match(await page.locator("#view-quiz").innerText(), /Japan[\s\S]*Tap this country/);
		await page.locator(".q-map-hint", { hasText: "Tap the country" }).waitFor({ timeout: 60000 });
		await page.evaluate(() => quiz.mapView.globe.snapshot({ labels: false, wait: 20000 }).then(() => 0));
		await tap([138.2, 36.3]);
		await page.locator(".q-verdict.ok").waitFor();
		assert.match(await page.locator(".q-fact").innerText(), /Capital: Tokyo/);
		await page.locator(".q-next").click();
		assert.match(await page.locator(".q-score").innerText(), /1 \/ 1 correct/);
		// 地形：正解でない名前を選ぶと、正解が出る
		await page.locator(".q-home-btn").click();
		await page.locator(".q-mode").nth(3).click();
		await page.locator("#view-home .q-start").click();
		await page.locator(".q-choice").nth(1).waitFor();
		const right = await page.evaluate(() => quiz.set[0].answer.name);
		await page.locator(".q-choice", { hasNotText: right }).click();
		await page.locator(".q-verdict.ng").waitFor();
		assert.match(await page.locator(".q-fact").innerText(), new RegExp(`${right}[\\s\\S]*You picked`));
	},
	(page) =>
		page.route("https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/**", (r) => {
			const peak = (qid, en, coord) => ({ qid, category: "peak", rank: 0, name: { en }, coord, elevation: 3000 }),
				japan = {
					key: "JP",
					iso: ["JP"],
					name: { en: "Japan" },
					capital: "Q1490",
					region: 3,
					un: "1956-12-18",
					population: [2025, 123e6],
					area: 377975,
					coord: [138, 36],
				},
				files = {
					"NationDB.json": { items: [japan] },
					"CityDB.json": { items: [{ qid: "Q1490", name: { en: "Tokyo" } }] },
					"manifest.json": { files: { "flags/JP.svg": "1" } },
					"TerrainDB.json": { items: [peak("Q1", "Mount One", [138, 36]), peak("Q2", "Mount Two", [137, 35])] },
				},
				f = new URL(r.request().url()).pathname.split("/globe/")[1];
			if (files[f]) return r.fulfill({ json: files[f] });
			if (f === "ne-physical.geopbf") return r.fulfill({ body: Buffer.from(buildGeoPBF(keysHead(["qid"]), [])) });
			return r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>' });
		}),
	"&start&mode=map&level=3",
);
// 人工衛星：4 機だけの作り物の軌道要素。時刻は、その軌道要素の時刻に合わせる
await step(
	"sats",
	"#1/0/140/t=2026-10-05T12:00Z",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText();
		assert.match(await text("#panel"), /Showing 4\b[\s\S]*Starlink\s+1[\s\S]*Geostationary orbit\s+1/);
		assert.match(await text(".sats .card"), /ISS \(ZARYA\)\s*Altitude 4\d\d km · speed 7\.6\d km\/s\s*In (sunlight|Earth's shadow)/);
		// 静止衛星は、赤道の上で動かない
		const drift = await page.evaluate(() => {
			const i = 3,
				p = dots.place(i);
			return [Math.hypot(...p) / 1000, Math.hypot(...dots.data.subarray(i * 8 + 4, i * 8 + 7))];
		});
		assert.ok(Math.abs(drift[0] - 42164) < 60 && drift[1] < 30, `a geostationary satellite stands still: ${drift}`);
		await page.locator(".sats input[type=search]").fill("himawari");
		await page.locator(".sats .hits button").click();
		await page.waitForTimeout(2500);
		await page.evaluate(() => globe.jumpTo({ ...globe.view, lon: globe.view.lon + 30, zoom: 0.4 }));
		const [x, y] = await page.evaluate(async () => {
			await globe.snapshot({ labels: false, wait: 20000 });
			return dots.where(3);
		});
		const px = await page.evaluate(
			async ([x, y]) => {
				const c = await globe.snapshot({ labels: false, wait: 20000 }),
					e = document.createElement("canvas");
				Object.assign(e, { width: c.width, height: c.height });
				const g = e.getContext("2d"),
					k = c.width / innerWidth;
				g.drawImage(c, 0, 0);
				return [...g.getImageData(x * k, y * k, 1, 1).data];
			},
			[x, y],
		);
		assert.ok(px[0] > 200 && px[1] < 130, `the chosen one is a red dot beside the Earth: ${px}`);
		assert.match(await text(".sat:not([hidden]):last-of-type"), /HIMAWARI/);
		const t = await page.evaluate(() => globe.time);
		await page.getByRole("button", { name: "Faster" }).click();
		await page.getByRole("button", { name: "Faster" }).click();
		await page.waitForFunction((t) => globe.time - t > 600000, t, { timeout: 20000 });
		await page.getByRole("button", { name: "Play / pause" }).click();
		assert.equal(await page.evaluate(() => globe.rate), 0);
	},
	(page) =>
		page.route("https://sats.test/**", (r) =>
			r.fulfill({
				headers: { "access-control-allow-origin": "*" },
				body: `OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT
ISS (ZARYA),1998-067A,2026-10-05T12:00:00,15.49,.0005,51.63,100,200,160,0,U,25544,999,1,.0002,0,0
"STARLINK-1, TEST",2020-001A,2026-10-05T12:00:00,15.06,.0001,53.05,10,90,270,0,U,44713,999,1,.0001,0,0
NAVSTAR 43,1997-035A,2026-10-05T12:00:00,2.00564,.0106,56.06,94,59,301,0,U,24876,999,1,0,0,0
HIMAWARI-9,2016-064A,2026-10-05T12:00:00,1.00273,.0001,.02,90,0,245,0,U,41836,999,1,0,0,0
`,
			}),
		),
	"&data=https://sats.test/a.csv",
);
// 温泉：台帳は小さい作り物で
await step(
	"onsen",
	"#10/36.6/138.6",
	async (page) => {
		const text = (sel) => page.locator(sel).innerText(),
			label = (name) => page.locator("#panel label", { hasText: name });
		assert.match(await text("#panel"), /Chloride spring\s+1[\s\S]*Sulfur spring\s+1/);
		const near = async (name, at) => (await colors(page, name, [at]))[0];
		let [r, g, b] = await near("onsen", [138.6, 36.62]);
		assert.ok(r > 190 && g > 150 && b < 90, `a sulfur spring is yellow: ${[r, g, b]}`);
		await label("Sulfur spring").click();
		[r, g, b] = await near("onsen-off", [138.6, 36.62]);
		assert.ok(b > 90, `it goes away with its type: ${[r, g, b]}`);
		await label("Sulfur spring").click();
		assert.match(await hover(page, [138.6, 36.62]), /Kusatsu Onsen Gunma[\s\S]*Sulfur spring[\s\S]*52 °C/);
		const [x, y] = await page.evaluate(() => globe.project([138.6, 36.62]));
		await page.mouse.click(x, y);
		await page.waitForFunction(() => /o=a/.test(location.search));
		assert.match(await text(".detail"), /Kusatsu Onsen[\s\S]*Natural flow[\s\S]*about 2 km[\s\S]*An Inn/);
		await page.getByRole("button", { name: "List", exact: true }).click();
		await page.locator("#panel input[type=search]").fill("nowhere");
		assert.deepEqual(await page.locator(".onsen ol li span").allInnerTexts(), ["Nowhere Onsen"], "search by name");
		await page.getByRole("button", { name: "Modern" }).click();
		await page.locator("#banzuke [data-id]").first().waitFor();
		assert.equal(await page.locator("#banzuke [data-id]").count(), 1, "the sheet knows the springs of the ledger");
		await page.keyboard.press("Escape");
		assert.ok(await page.locator("#banzuke").isHidden(), "Esc closes the sheet first");
	},
	async (page) => {
		const items = [
			{
				id: "a",
				k: "o",
				n: "草津温泉",
				r: "くさつおんせん",
				en: "Kusatsu Onsen",
				p: 10,
				c: [138.6, 36.62],
				a: 0,
				qc: [8],
				t: 52,
				x: [{ n: "草津", dp: -1, fl: 32300 }],
				s: { c: [138.62, 36.63], d: 2000, k: "遠隔" },
				h: [0],
				f: 0,
			},
			{ id: "b", k: "o", n: "無名温泉", en: "Nowhere Onsen", p: 10, c: [138.5, 36.55], a: 3000, e: "addr", qc: [1] },
			{
				id: "c",
				k: "g",
				n: "作り物温泉郷",
				en: "Made-up District",
				p: 10,
				c: [138.7, 36.5],
				a: 0,
				poly: [
					[138.6, 36.4],
					[138.8, 36.4],
					[138.8, 36.6],
					[138.6, 36.4],
				],
			},
		];
		await page.context().route(/ortho-data\/japan\/onsen\.json/, (r) =>
			r.fulfill({
				json: {
					items,
					inns: [{ n: "An Inn", c: [138.6, 36.63], o: "a", u: "https://inn.test/" }],
					prefNames: { 10: { ja: "群馬県", en: "Gunma" } },
				},
				headers: { "access-control-allow-origin": "*" },
			}),
		);
	},
);
// ループ橋：円盤の束は小さい作り物で、模型は本物で
await step(
	"kawazu",
	"#17.5/34.79174/138.93883",
	async (page) => {
		const status = () => page.locator("#panel [role=status]").innerText(),
			press = (name) => page.getByRole("button", { name, exact: true }).click(),
			ready = (order) =>
				page.waitForFunction((n) => relay.now?.settled && !relay.next && relay.now.tiles >= n, order, { timeout: 60000 }),
			at = [138.93883, 34.79174];
		await ready(1);
		let [[r, g, b]] = await colors(page, "kawazu", [at]);
		assert.ok(b > 150 && r < 90, `close up, the finer discs are drawn: ${[r, g, b]}`);
		assert.match(await page.locator("#credit").innerText(), /Data|Made-up/);
		const tree = await page.evaluate(() => relay.now.bytes);
		await press("Trees");
		await page.waitForFunction((n) => relay.now.bytes < n && !relay.next, tree);
		await press("3D model");
		await page.waitForFunction(() => globe.cut);
		await page.waitForTimeout(2000);
		assert.match(await status(), /measuring the point cloud/);
		[[r, g, b]] = await colors(page, "kawazu-model", [at]);
		assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 40 && r > 60, `the model stands in the hole: ${[r, g, b]}`);
		await press("Points");
		assert.equal(await page.evaluate(() => globe.cut), null, "the map is whole again");
	},
	async (page) => {
		const { index, face } = await surfelBundle(138.93883, 34.79174, 14, 60);
		await page.context().route(/equaltiles-surfels-kawazu/, (r) => {
			if (/index\.json$/.test(r.request().url())) return r.fulfill({ json: index, headers: { "access-control-allow-origin": "*" } });
			if (r.request().method() === "OPTIONS")
				return r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "range" } });
			const [, a, z] = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range).map(Number),
				end = Math.min(z, face.length - 1);
			return r.fulfill({
				status: 206,
				body: Buffer.from(face.subarray(a, end + 1)),
				headers: { "access-control-allow-origin": "*", "content-range": `bytes ${a}-${end}/${face.length}` },
			});
		});
	},
);
// 人口の六角形：柱が立ち、指すと数字が出る。落とした CSV の点は、升ごとに数える
await step(
	"hex",
	"&data=/people/#4/36/138",
	async (page) => {
		assert.match(await page.locator("#panel").innerText(), /19,000 people · 19 hexagons/);
		const spot = await page.evaluate(async () => {
			await globe.snapshot({ wait: 30000 });
			return globe.project([138, 36]);
		});
		await page.mouse.move(spot[0] + 3, spot[1]);
		await page.waitForFunction(() => /7,000 people/.test(document.querySelector("#tip").innerText));
		await page.locator("summary").click();
		await page.locator("input[type=file]").setInputFiles({
			name: "shops.csv",
			mimeType: "text/csv",
			buffer: Buffer.from("name,lat,lon,sales\na,36,138,5\nb,36.01,138.01,7\nc,-10,20,100\n"),
		});
		await page.waitForFunction(() => hex.mine.layer?.n === 2);
		assert.match(await page.locator("#panel").innerText(), /3 points from shops.csv/);
		assert.equal(await page.evaluate(() => hex.people.layer), null, "the people step aside");
		await page.getByLabel("Weight").selectOption("sales");
		await page.waitForFunction(() => [...hex.mine.layer.cells.values()].some((c) => c.sum === 12));
		await page.getByLabel("Grid").selectOption("quadkey");
		await page.waitForFunction(() => hex.mine.layer.kind === "quadkey");
		await page.getByRole("button", { name: "Remove the points" }).click();
		await page.waitForFunction(() => !hex.mine.layer && hex.people.layer);
	},
	async (page) => {
		const cells = gridDisk(latLngToCell(36, 138, 4), 2).map((c) => [c, 1000]);
		await page.route("**/people/r4.h3p.gz", (r) => r.fulfill({ body: Buffer.from(hexFile(cells)) }));
		await page.route("**/people/r6/index.json", (r) => r.fulfill({ json: {} }));
	},
);
// 点群：区画を押すと図郭が並び、図郭を押すと点群が出て、もう一度押すと外れる。置き場は作り物
await step(
	"pointcloud",
	"#13/34.985/138.385",
	async (page) => {
		await page.waitForFunction(() => /1 blocks/.test(document.querySelector("#panel").innerText));
		const at = await page.evaluate(() => globe.project([138.375, 34.99]));
		await page.mouse.click(at[0], at[1]);
		const sheet = page.locator(".sheets button", { hasText: "ND7704" });
		await sheet.waitFor();
		assert.equal(await page.locator(".sheets button").count(), 2);
		assert.match(await page.locator(".sheets .big").innerText(), /ND7705/);
		await sheet.click();
		await page.waitForFunction(() => [...cloudPage.opened.values()][0]?.cloud?.info.count > 0);
		assert.equal(await sheet.getAttribute("aria-pressed"), "true");
		await sheet.click();
		assert.deepEqual(await page.evaluate(() => cloudPage.opened.size), 0);
		assert.equal(await sheet.getAttribute("aria-pressed"), "false");
	},
	async (page) => {
		const dir = "2021/LP/Original/08/ND/",
			cloud = readFileSync(new URL("../../packages/globe/tests/fixtures/copc/ellipsoid.copc.laz", import.meta.url)),
			list = (inner) => `<ListBucketResult><IsTruncated>false</IsTruncated>${inner}</ListBucketResult>`,
			file = (code, size) => `<Contents><Key>${dir}77/08${code}.zip</Key><Size>${size}</Size></Contents>`;
		await page.route("https://virtual-shizuoka.s3.ap-northeast-1.amazonaws.com/**", (r) => {
			const p = new URL(r.request().url()).searchParams.get("prefix");
			return r.fulfill({
				contentType: "application/xml",
				body: list(
					p === `${dir}77/`
						? file("ND7704", 9e6) + file("ND7705", 9e8)
						: `<CommonPrefixes><Prefix>${p === dir ? `${dir}77/` : dir}</Prefix></CommonPrefixes>`,
				),
			});
		});
		await page.route("https://huggingface.co/**", (r) => {
			const u = r.request().url();
			if (u.endsWith("index.json"))
				return r.fulfill({ json: { version: 1, sets: { "2021/LP/Original": { "08ND7704": cloud.length } } } });
			if (!u.endsWith("08ND7704.copc.laz")) return r.fulfill({ status: 206, body: Buffer.alloc(200) }); // 広域表示は無し
			const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers().range ?? "");
			if (!m) return r.fulfill({ body: cloud });
			const to = Math.min(m[2] ? +m[2] : Infinity, cloud.length - 1);
			return r.fulfill({
				status: 206,
				headers: { "content-range": `bytes ${m[1]}-${to}/${cloud.length}` },
				body: cloud.subarray(+m[1], to + 1),
			});
		});
	},
);
// 国勢調査：町丁目・避難場所・区域の絵は外に在るので、小さい作り物で答える
await step(
	"census",
	"",
	async (page) => {
		const panel = page.locator("#panel"),
			button = (name) => page.getByRole("button", { name, exact: true });
		assert.match(await panel.innerText(), /126,146,099/, "the population of Japan");
		await button("人口").click();
		await button("都道府県").click();
		const [tokyo, tottori] = await colors(page, "census", [
			[139.3, 35.7],
			[133.85, 35.42],
		]);
		assert.ok(tokyo[2] - tokyo[0] > 30 && tokyo[0] < tottori[0] - 60, `more people, darker: ${tokyo} / ${tottori}`);
		await page.locator(".cs-drill-chip", { hasText: "神奈川" }).click();
		await page.locator(".cs-drill-chip", { hasText: "横浜市" }).click();
		await page.locator(".cs-drill-chip", { hasText: "港北区" }).click();
		assert.ok(await page.evaluate(() => ready()), "its towns are read");
		assert.match(page.url(), /area=14109/);
		assert.match(await panel.innerText(), /358,530/);
		await page.waitForFunction(() => /A ward/.test(document.querySelector("#panel").innerText));
		await button("避難場所").click();
		await page.waitForFunction(() => /避難場所 1 か所/.test(document.querySelector("#panel").innerText));
		await button("洪水（想定最大）").click();
		assert.equal(await button("洪水（想定最大）").getAttribute("aria-pressed"), "true");
		await page.evaluate(() => globe.jumpTo({ lon: 139.633, lat: 35.515, zoom: 13 }));
		const [wet] = await colors(page, "census-ward", [[139.628, 35.51]]);
		assert.ok(wet[0] > wet[1] + 40, `the flood zone is painted: ${wet}`);
		assert.match(await hover(page, [139.633, 35.515]), /A school[\s\S]*対応：洪水・土砂災害/);
		assert.match(await hover(page, [139.628, 35.51]), /One[\s\S]*1,234/);
		await page.locator(".cs-crumb", { hasText: "全国" }).click();
		assert.equal(await button("洪水（想定最大）").count(), 0, "the layers of the ward are gone");
		assert.ok(await page.evaluate(() => !globe.mercator));
	},
	async (page) => {
		const town = {
				type: "Feature",
				properties: { KEY_CODE: "14109001001", S_NAME: "One", JINKO: 1234, SETAI: 600, AREA: 1e6 },
				geometry: {
					type: "Polygon",
					coordinates: [
						[
							[139.62, 35.5],
							[139.65, 35.5],
							[139.65, 35.53],
							[139.62, 35.53],
							[139.62, 35.5],
						],
					],
				},
			},
			tile = await page.evaluate(() => {
				const c = document.createElement("canvas");
				c.width = c.height = 256;
				const g = c.getContext("2d");
				g.fillStyle = "#ff3030";
				g.fillRect(0, 0, 256, 256);
				return c.toDataURL().split(",")[1];
			});
		await page.route("https://api.ortho-earth.com/bucket/**", (r) => {
			const u = r.request().url();
			return r.fulfill(
				/estat\/2020/.test(u)
					? { body: JSON.stringify(town) + "\n" }
					: /hinan\/14/.test(u)
						? {
								json: [
									[139.633, 35.515, "A school", "1 Street", 3],
									[139.5, 35.2, "Another town", "", 1],
								],
							}
						: { json: {} },
			);
		});
		await page.route("https://disaportaldata.gsi.go.jp/**", (r) =>
			r.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: Buffer.from(tile, "base64") }),
		);
		await page.route(/wikipedia\.org/, (r) =>
			r.fulfill({ json: { extract: "A ward." }, headers: { "access-control-allow-origin": "*" } }),
		);
	},
);
// 花火：粒は、建物の屋根の下では見えず、上では見える
await step("fireworks", "#17/35.681/139.767", async (page) => {
	await page.waitForFunction(() => show.busy);
	assert.match(await page.locator("#panel").innerText(), /Launched: 1/);
	await page.getByRole("button", { name: "Willow" }).click();
	await page.getByRole("button", { name: "Launch", exact: true }).click();
	assert.match(await page.locator("#panel").innerText(), /Launched: 2/);
	await page.getByRole("button", { name: "Clear" }).click();
	assert.equal(await page.evaluate(() => show.busy), false);
	const spot = await page.evaluate(async () => {
		await globe.snapshot({ wait: 30000 });
		for (let x = 200; x < 600; x += 25)
			for (let y = 150; y < 550; y += 25) if (await globe.pick(x, y)) return globe.unproject(x, y).slice(0, 2);
		return null;
	});
	assert.ok(spot, "a building is in view");
	const put = (z) =>
		page.evaluate(
			([[lon, lat], z]) => {
				const m = 111320,
					x = (lon - 139.8065) * m * Math.cos((35.7 * Math.PI) / 180),
					y = (lat - 35.7195) * m;
				show.data.set([x, y, z, 40, 1, 0.1, 0.1, 1]);
				show.count = 1;
			},
			[spot, z],
		);
	await put(0);
	const [under] = await colors(page, "fireworks-under", [spot]);
	await put(150);
	const { lit } = await page.evaluate(async () => {
		const c = await globe.snapshot({ labels: false }),
			e = document.createElement("canvas"),
			g = e.getContext("2d");
		e.width = c.width;
		e.height = c.height;
		g.drawImage(c, 0, 0);
		const d = g.getImageData(0, 0, c.width, c.height).data;
		let lit = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 1] + 80) lit++;
		return { lit };
	});
	assert.ok(under[0] < under[1] + 40, `hidden under the roof: ${under}`);
	assert.ok(lit > 20, `it shines above the roof: ${lit}`);
});
await browser.close();
await dev.close();
process.exit(failed ? 1 : 0);
