// 図形の編集（edit/）を、本物の頁で動かす：描く・動かす・戻す・終えて貼る、開いたファイルの編集、一覧、クラウド（作り物の相手）。使い方：npm run demo → CHROMIUM=… node tests/edit.mjs [段]
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

const out = new URL("./shots/", import.meta.url),
	only = process.argv[2]?.split(",");
mkdirSync(out, { recursive: true });
let failed = 0;
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"],
});
const open = async (hash, { query = "lang=ja&light=0", routes, ...o } = {}) => {
	const page = await (
		await browser.newContext({ viewport: { width: 1000, height: 700 }, permissions: ["clipboard-read", "clipboard-write"], ...o })
	).newPage();
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (m.type() === "error") console.log("  console:", m.text().slice(0, 300));
	});
	await routes?.(page);
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		assert.ok(t.includes("createGlobe({"));
		await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1, ") + "\n;" });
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
		for (const x of document.querySelectorAll("#globe > canvas:not(#under, .edit-shapes, .ge-overlay)")) x.style.visibility = "hidden";
	});
	await page.waitForTimeout(300);
	writeFileSync(new URL(name + ".png", out), await page.screenshot());
	await page.evaluate(() => document.getElementById("under").remove());
};
const step = async (name, f) => {
	if (only && !only.some((o) => name.startsWith(o))) return;
	const t = Date.now();
	try {
		await f();
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message.slice(0, 900));
	}
};
const begin = async (page) => {
	await page.mouse.click(400, 300, { button: "right" });
	await page.locator(".kit-menu button", { hasText: "図形を描く・編集する" }).click();
	await page.locator("#ge-toolbar:not([hidden])").waitFor({ timeout: 60000 });
	await page.waitForTimeout(500);
};
/** 編集の絵に色が付いているか */
const ink = (page, x, y, layer = ".edit-shapes") =>
		page.evaluate(
			([x, y, l]) => [
				...document
					.querySelector(l)
					.getContext("2d")
					.getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1).data,
			],
			[x, y, layer],
		),
	sum = (page) =>
		page.evaluate(() => {
			const c = document.querySelector(".edit-shapes"),
				d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
			let n = 0;
			for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
			return n;
		});
const until = async (f, why, ms = 20000) => {
	const t = Date.now();
	while (!(await f())) {
		if (Date.now() - t > ms) throw new Error("timed out: " + why);
		await new Promise((r) => setTimeout(r, 150));
	}
};
const square = async (page, l) => {
	for (const [x, y] of l) {
		await page.mouse.click(x, y);
		await page.waitForTimeout(450);
	}
	await page.keyboard.press("Enter");
};

await step("draw", async () => {
	const page = await open("#12/35.68/139.76/40t");
	await begin(page);
	assert.equal(await page.evaluate(() => globe.view.pitch), 0, "looks straight down");
	assert.ok(page.url().includes("edit=1"));
	assert.ok(await page.locator("#tools").isHidden());
	await page.keyboard.press("p");
	await square(page, [
		[300, 250],
		[500, 250],
		[500, 420],
		[300, 420],
	]);
	await until(async () => (await ink(page, 400, 330))[3] > 0 || (await ink(page, 400, 330, ".ge-overlay"))[3] > 0, "the face is drawn");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await until(async () => (await ink(page, 400, 330))[3] > 0, "the committed face");
	assert.equal(await page.locator("#settings").evaluate((d) => d.open), false, "Esc belongs to the editor");
	// 地図は、つまんで動く。図形も付いて行く
	await page.mouse.move(700, 600);
	await page.mouse.down();
	await page.mouse.move(800, 600, { steps: 5 });
	await page.waitForTimeout(200);
	await page.mouse.up();
	await page.waitForTimeout(700);
	await page.evaluate(() => globe.snapshot().then(() => {}));
	await page.waitForTimeout(200);
	// 移動の道具でつかんで動かす（v）→ 戻す
	await page.keyboard.press("m");
	await page.waitForTimeout(100);
	assert.equal(await page.locator(".kit-bar").count(), 0, "M is the editor's own key");
	const n0 = await page.evaluate(() => globe.view);
	await page.mouse.move(500, 330);
	await page.mouse.down();
	await page.mouse.move(560, 400, { steps: 6 });
	await page.mouse.up();
	await page.waitForTimeout(1200);
	assert.deepEqual(await page.evaluate(() => globe.view), n0, "the map stays while a shape is dragged");
	await page.keyboard.press("v");
	await shot(page, "edit-draw");
	await page.mouse.click(520, 380, { button: "right" });
	await page.locator(".kit-menu button").first().waitFor();
	const items = await page.locator(".kit-menu span").allInnerTexts();
	console.log("  menu:", items.join(" / "));
	assert.ok(items.length > 4);
	await page.keyboard.press("Escape");
	await page.locator("#ge-toolbar .ge-close").click();
	await page.waitForFunction(() => globe.local?.count === 1, null, { timeout: 30000 });
	assert.equal(await page.locator("#ge-toolbar, .edit-shapes, .edit-dock").count(), 0);
	assert.ok(!page.url().includes("edit=1"));
	assert.ok(await page.locator("#tools").isVisible());
	// もう一度：開いている物を編集する
	await begin(page);
	await until(async () => (await sum(page)) > 5000, "the same shape again");
	assert.equal(await page.evaluate(() => globe.local), null);
	await page.locator("#ge-toolbar .ge-close").click();
	await page.waitForFunction(() => globe.local?.count === 1, null, { timeout: 30000 });
	await page.context().close();
});
await step("file", async () => {
	const ring = (x, y, d) => [
			[x, y],
			[x + d, y],
			[x + d, y + d],
			[x, y + d],
			[x, y],
		],
		f = (geometry, properties) => ({ type: "Feature", geometry, properties }),
		l = Array.from({ length: 400 }, (_, i) =>
			f(
				{ type: "Polygon", coordinates: [ring(139.6 + (i % 20) * 0.015, 35.55 + Math.floor(i / 20) * 0.012, 0.012)] },
				{ name: `区画 ${i}`, area: i * 3 },
			),
		);
	l.push(
		f(
			{ type: "Point", coordinates: [139.75, 35.68] },
			{ name: "駅", "@shape": "star", "@size": 30, "@pop": "<b>駅</b><script>window.bad=1</script>" },
		),
	);
	const page = await open("#10.5/35.68/139.76");
	await page.locator("#gear").click();
	await page.locator("#files input").waitFor({ state: "attached", timeout: 30000 }); // 「ファイルを開く」は、設定を開いた時に読まれる
	await page.setInputFiles("#files input", {
		name: "town.geojson",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify({ type: "FeatureCollection", features: l })),
	});
	await page.waitForFunction(() => globe.local?.count === 401, null, { timeout: 60000 });
	await page.waitForTimeout(1500);
	await page.evaluate(() => globe.snapshot().then(() => {}));
	await begin(page);
	await until(async () => (await sum(page)) > 5000, "the file's shapes");
	await page.locator("#ge-toolbar button[data-tip*='一覧'], #ge-toolbar button[aria-label*='一覧']").first().click();
	const rows = page.locator(".edit-table .body div");
	await rows.first().waitFor();
	const n = await rows.count();
	assert.ok(n > 5 && n < 60, `only the rows in sight (${n})`);
	await page.locator(".ge-find").fill("区画 27");
	await page.waitForTimeout(400);
	const got = (await page.locator(".ge-cnt").innerText()).match(/\d+/g).map(Number);
	console.log("  count:", got.join());
	assert.ok(Math.min(...got) > 13 && Math.min(...got) < 60, "only the rows that match");
	assert.ok((await rows.allInnerTexts()).every((r) => r.includes("27")));
	await page.locator(".edit-table .head span").nth(1).click();
	await shot(page, "edit-list");
	await rows.nth(3).click();
	await page.waitForTimeout(1500);
	assert.ok((await page.evaluate(() => globe.view.zoom)) > 12, "flies to the feature");
	await page.keyboard.press("Escape");
	await page.locator(".ge-panel.ge-list .ge-icon-btn").first().click();
	await page.evaluate(() => {
		globe.jumpTo({ lon: 139.75, lat: 35.68, zoom: 13 });
		return globe.snapshot().then(() => {});
	});
	await page.waitForTimeout(300);
	const [x, y] = await page.evaluate(() => globe.project([139.75, 35.68]));
	await page.mouse.click(x, y, { button: "right" });
	await page.locator(".kit-menu button").first().waitFor();
	await page.locator(".kit-menu button", { hasText: "吹き出し" }).click({ timeout: 3000 });
	const pop = page.locator(".edit-pop");
	await pop.waitFor();
	assert.equal(await pop.locator("b").innerText(), "駅");
	assert.equal(await page.evaluate(() => window.bad), undefined);
	await shot(page, "edit-pop");
	await pop.locator(".close").click();
	assert.equal(await pop.count(), 0);
	// 消して終える → 400 件
	await page.mouse.click(x, y);
	await page.waitForTimeout(500);
	await page.keyboard.press("Delete");
	await page.waitForTimeout(1200);
	await page.locator("#ge-toolbar .ge-close").click();
	await page.waitForFunction(() => globe.local?.count === 400, null, { timeout: 60000 });
	assert.match(await page.evaluate(() => globe.local.name), /^town/);
	await page.context().close();
});
await step("cloud", async () => {
	const files = new Map([["old.geopbf", null]]),
		log = [];
	let user = null;
	const routes = async (page) => {
		await page.route(
			(u) => /^\/(me|auth)/.test(u.pathname),
			async (r) => {
				const q = r.request(),
					p = decodeURIComponent(new URL(q.url()).pathname),
					m = q.method();
				log.push(m + " " + p);
				const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
				if (!user) return json({ error: "unauthorized" }, 401);
				if (p === "/me") return json({ user, usage: { files: files.size, bytes: 1500, maxBytes: 1e9 } });
				if (p === "/me/files") return json({ files: [...files].map(([name]) => ({ name, size: 1500, updated_at: 1.7e9 })) });
				if (p === "/me/works")
					return json(m === "POST" ? { id: "w1" } : { works: [{ id: "w1", title: "地図", url: "gh:a/b/c.geopbf" }] });
				if (p.endsWith("/thumb")) {
					log.push("thumb " + q.postDataBuffer().length);
					return json({});
				}
				const name = p.replace("/me/files/", "");
				if (m === "PUT") {
					files.set(name, q.postDataBuffer());
					return json({});
				}
				if (m === "DELETE") {
					files.delete(name);
					return json({});
				}
				return r.fulfill({ body: files.get(name) });
			},
		);
	};
	const page = await open("#12/35.68/139.76", { routes, query: "lang=ja&light=0&edit=1" });
	await page.locator("#ge-toolbar:not([hidden])").waitFor({ timeout: 60000 });
	await page.waitForTimeout(800);
	const cloud = page.locator("#ge-toolbar button[data-tip*='クラウド'], #ge-toolbar button[aria-label*='クラウド']").first();
	await cloud.click();
	const links = page.locator(".oj-cloud .login");
	await links.first().waitFor();
	assert.match(await links.first().getAttribute("href"), /^\/auth\/login\/github\?return=.*edit%3D1/);
	user = { name: "試験" };
	await page.keyboard.press("p");
	await square(page, [
		[300, 450],
		[500, 450],
		[500, 600],
		[300, 600],
	]);
	await page.waitForTimeout(1200);
	await cloud.click();
	await page.locator(".oj-cloud .row input").first().fill("新しい");
	await page.locator(".oj-cloud button", { hasText: "保存" }).first().click();
	await until(async () => !!files.get("新しい.geopbf")?.length, "saved");
	await page.locator(".oj-cloud .name", { hasText: "新しい.geopbf" }).waitFor();
	await shot(page, "edit-cloud");
	const inputs = page.locator(".oj-cloud .row input");
	await inputs.nth(1).fill("gh:a/b/c.geopbf");
	await inputs.nth(2).fill("地図");
	await page.locator(".oj-cloud button", { hasText: "公開" }).last().click();
	await until(async () => log.some((l) => /^thumb [1-9]\d{2,}/.test(l)), "a picture is sent");
	await page.locator(".oj-cloud .row", { hasText: "old.geopbf" }).locator("button").last().click();
	assert.ok(files.has("old.geopbf"), "asks once more");
	await page.locator(".oj-cloud .row", { hasText: "old.geopbf" }).locator("button").last().click();
	await until(async () => !files.has("old.geopbf"), "deleted");
	await page.locator(".oj-cloud .name", { hasText: "新しい.geopbf" }).click();
	await page.waitForTimeout(1500);
	assert.equal(await page.locator(".oj-cloud").count(), 0);
	assert.equal(await page.locator(".ge-toast", { hasText: "失敗" }).count(), 0);
	await page.locator("#ge-toolbar .ge-close").click();
	await page.waitForFunction(() => globe.local?.count === 1, null, { timeout: 30000 });
	await page.context().close();
});
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
