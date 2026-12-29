// 地図の道具を、本物の頁で動かす：右クリックの一覧、計測、断面図、長押し、Esc。絵は tests/shots/。使い方：npm run demo → CHROMIUM=… node tests/kit.mjs
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

const out = new URL("./shots/", import.meta.url), only = process.argv[2]?.split(","); mkdirSync(out, { recursive: true }); let failed = 0;
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } }); await server.listen(); const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"] });
const open = async (hash, { query = "lang=ja&light=0", ...o } = {}) => {
	const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true, ...o })).newPage(); page.on("pageerror", e => { failed++; console.log("  page error:", e.message); });
	await page.route("**/app/main.ts", async r => { const a = await r.fetch(), t = await a.text(); assert.ok(t.includes("createGlobe({")); await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1,") }); });
	await page.goto(`${base}?src=demo&${query}${hash}`); await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 90000 }); await page.evaluate(() => globe.snapshot().then(() => {})); return page;
};
/** 地図の絵を頁の下に敷いて撮る（画面の無い所では、地図そのものは写らない） */
const shot = async (page, name) => { await page.evaluate(async () => { const c = await globe.snapshot(); c.id = "under"; c.style.cssText = "position:absolute;inset:0;width:100%;height:100%"; document.getElementById("under")?.remove(); document.getElementById("globe").prepend(c); }); await page.screenshot({ path: new URL(name + ".png", out).pathname }); await page.evaluate(() => document.getElementById("under").remove()); };
const step = async (name, f) => { if (only && !only.some(o => name.startsWith(o))) return; const t = Date.now(); try { await f(); console.log("ok", name, Date.now() - t, "ms"); } catch (e) { failed++; console.log("not ok", name, e.message.slice(0, 700), e.stack.split("\n").find(l => l.includes("kit.mjs"))); } };
const at = (page, lon, lat) => page.evaluate(p => globe.project(p), [lon, lat]), press = async (page, lon, lat) => { const [x, y] = await at(page, lon, lat); await page.mouse.click(x, y); await page.waitForTimeout(450); };
const bar = page => page.locator(".kit-bar output").innerText();

await step("menu", async () => {
	const page = await open("#12/35.68/139.76"); await page.mouse.click(400, 300, { button: "right" }); const menu = page.locator(".kit-menu"); await menu.waitFor(); assert.deepEqual(await menu.locator("span").allInnerTexts(), ["この地点へ寄る", "座標をコピー", "距離・面積を測る", "断面図"]); await shot(page, "kit-menu");
	const want = await page.evaluate(() => globe.unproject(400, 300)); await menu.locator("button").nth(1).click(); await page.waitForTimeout(200); const [lat, lon] = (await page.evaluate(() => navigator.clipboard.readText())).split(", ").map(Number); assert.ok(Math.abs(lat - want[1]) < 1e-6 && Math.abs(lon - want[0]) < 1e-6); assert.match(await page.locator("#message").innerText(), /^コピーしました/);
	await page.mouse.click(5, 690, { button: "right" }); const b = await menu.boundingBox(); assert.ok(b.x >= 0 && b.y + b.height <= 700); await page.keyboard.press("Escape"); assert.equal(await menu.count(), 0); assert.ok(!await page.locator("#settings").evaluate(d => d.open), "Esc closes only the menu");
	// 右ドラッグは、回す・傾けるまま
	await page.mouse.move(500, 300); await page.mouse.down({ button: "right" }); await page.mouse.move(560, 300, { steps: 4 }); await page.mouse.up({ button: "right" }); await page.waitForTimeout(200); assert.equal(await menu.count(), 0); assert.ok(await page.evaluate(() => Math.abs(globe.view.bearing) > 5));
	await page.mouse.click(400, 300, { button: "right" }); await menu.locator("button").first().click(); await page.waitForFunction(() => globe.view.zoom > 14.99, null, { timeout: 60000 });
	await page.locator("#globe").focus(); await page.keyboard.press("Shift+F10"); await menu.waitFor(); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); await page.locator(".kit-bar").waitFor(); await page.context().close();
});
await step("measure", async () => {
	const page = await open("#12/35.68/139.76"); await page.keyboard.press("m"); await page.locator(".kit-bar").waitFor(); assert.match(await bar(page), /計測を開始/); const P = [[139.70, 35.65], [139.80, 35.65], [139.80, 35.71]]; for (const p of P) await press(page, ...p);
	const text = await bar(page), { distance, area } = await import("../kit/geodesic.ts"), l = distance(P[0], P[1]) + distance(P[1], P[2]) + distance(P[2], P[0]), got = /L = ([\d.]+) km/.exec(text), s = /S = ([\d.]+) km²/.exec(text); assert.ok(Math.abs(got[1] * 1000 - l) < l * 0.01, `${text} / ${l}`); assert.ok(Math.abs(s[1] * 1e6 - area(P)) < area(P) * 0.02, `${text} / ${area(P)}`);
	await page.mouse.move(420, 250); await page.waitForTimeout(100); assert.notEqual(await bar(page), text, "follows the pointer"); const z = await page.evaluate(() => globe.view.zoom); await page.mouse.dblclick(420, 250); await page.waitForTimeout(700); assert.equal(await page.evaluate(() => globe.view.zoom), z, "a double click does not zoom"); assert.doesNotMatch(await bar(page), /ダブルクリック/); await shot(page, "kit-measure");
	assert.ok(await page.locator("#picked").isHidden()); await page.keyboard.press("Escape"); assert.match(await bar(page), /計測を開始/); await page.keyboard.press("Escape"); assert.equal(await page.locator(".kit-bar").count(), 0); assert.equal(await page.locator(".trace").count(), 0); assert.ok(!await page.locator("#settings").evaluate(d => d.open));
	await page.mouse.dblclick(420, 250); await page.waitForFunction(z => globe.view.zoom > z + 0.5, z, { timeout: 20000 }); await page.keyboard.press("Escape"); assert.ok(await page.locator("#settings").evaluate(d => d.open), "Esc opens the settings again"); await page.locator("#help summary").click(); await shot(page, "kit-settings"); await page.locator("#options button", { hasText: "断面図" }).click(); await page.locator(".kit-bar.profile").waitFor(); await page.context().close();
});
await step("profile", async () => {
	const page = await open("#10.5/35.36/138.73/40t"); await page.mouse.click(700, 300, { button: "right" }); await page.locator(".kit-menu button").nth(3).click(); await page.locator(".kit-bar.profile").waitFor(); await press(page, 138.60, 35.36); const [x, y] = await at(page, 138.86, 35.36); await page.mouse.click(x, y); await page.mouse.click(x, y);
	await page.waitForFunction(() => /最高/.test(document.querySelector(".kit-bar output").innerText) && !/取得中/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 60000 }); const text = await bar(page); console.log(" ", text); const top = +/最高 ([\d,]+)m/.exec(text)[1].replace(",", "");
	const near = await page.evaluate(() => globe.elevations([[138.7274, 35.3606]], 20).then(a => a[0])); console.log("  the top in the bundle", near); const b = await page.locator(".graph canvas").boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + 80); await page.waitForTimeout(150); await shot(page, "kit-profile"); assert.ok(top > 1000);
	for (const [name, file, check] of [["グラフを保存", "profile.png", d => assert.equal(d.subarray(1, 4).toString(), "PNG")], ["経路を保存", "route.geojson", d => { const f = JSON.parse(d).features[0]; assert.ok(f.geometry.coordinates.length > 900); assert.equal(Math.round(Math.max(...f.geometry.coordinates.map(c => c[2]))), top); assert.ok(f.properties.length_m > 20000); }]]) { const [d] = await Promise.all([page.waitForEvent("download"), page.locator(".acts button", { hasText: name }).click()]); assert.equal(d.suggestedFilename(), file); check(readFileSync(await d.path())); }
	await page.locator(".kit-bar .close").click(); assert.equal(await page.locator(".kit-bar").count(), 0); await page.context().close();
});
await step("touch", async () => {
	const page = await open("#12/35.68/139.76", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, query: "lang=ja&light=0&lite=1" }), cdp = await page.context().newCDPSession(page), t = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
	await t("touchStart", 200, 300); await page.waitForTimeout(800); await t("touchEnd"); assert.equal(await page.locator(".kit-menu").count(), 1, "a long press"); await page.locator(".kit-menu button").nth(3).tap(); await page.locator(".kit-bar.profile").waitFor();
	const tap = async (x, y) => { await t("touchStart", x, y); await t("touchEnd"); }; await tap(120, 300); await page.waitForTimeout(500); await tap(300, 380); await page.waitForTimeout(120); await tap(303, 382); await page.waitForFunction(() => document.querySelector(".kit-bar.open") && !/取得中/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 60000 }); await shot(page, "kit-phone"); await page.context().close();
});
await step("moon", async () => { const page = await open("#moon/3/0/0"); await page.mouse.click(500, 350, { button: "right" }); await page.locator(".kit-menu button").nth(2).click(); await page.locator(".kit-bar").waitFor(); await press(page, 0, 0); await press(page, 10, 0); const [, km] = /L = ([\d.]+) km/.exec(await bar(page)); assert.ok(Math.abs(km - 303.2) < 4, km); await page.context().close(); });
await browser.close(); await server.close(); process.exit(failed ? 1 : 0);
