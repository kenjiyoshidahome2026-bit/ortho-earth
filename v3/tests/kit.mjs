// 地図の道具を、本物の頁で動かす：右クリックの一覧、計測、断面図、長押し、Esc。絵は tests/shots/。使い方：npm run demo → CHROMIUM=… node tests/kit.mjs
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";
import { geotiff, png } from "./make-tiles.mjs";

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
		await browser.newContext({
			viewport: { width: 1000, height: 700 },
			permissions: ["clipboard-read", "clipboard-write"],
			acceptDownloads: true,
			...o,
		})
	).newPage();
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		assert.ok(t.includes("createGlobe({"));
		await r.fulfill({ response: a, body: t.replace("createGlobe({", "createGlobe({ present: false, pixelRatio: 1,") });
	});
	await routes?.(page);
	await page.goto(`${base}?src=demo&${query}${hash}`);
	await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 90000 });
	await page.evaluate(() => globe.snapshot().then(() => {}));
	return page;
};
/** 地図の絵を頁の下に敷いて撮る（画面の無い所では、地図そのものは写らない） */
const shot = async (page, name) => {
	await page.evaluate(async () => {
		const c = await globe.snapshot();
		c.id = "under";
		c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
		document.getElementById("under")?.remove();
		document.getElementById("globe").prepend(c);
	});
	await page.screenshot({ path: new URL(name + ".png", out).pathname });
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
		console.log(
			"not ok",
			name,
			e.message.slice(0, 700),
			e.stack.split("\n").find((l) => l.includes("kit.mjs")),
		);
	}
};
const at = (page, lon, lat) => page.evaluate((p) => globe.project(p), [lon, lat]),
	press = async (page, lon, lat) => {
		const [x, y] = await at(page, lon, lat);
		await page.mouse.click(x, y);
		await page.waitForTimeout(450);
	};
const bar = (page) => page.locator(".kit-bar output").innerText();

// ファイルを開く口は、使う時に読む：開いた時には読まれていない。読む前に落としたファイルも開く。設定を開けば「ファイルを開く」が在る
await step("name", async () => {
	const page = await open("#16/35.681/139.767", { viewport: { width: 360, height: 640 } }),
		at = () =>
			page.evaluate(() => {
				const b = document.getElementById("brand"),
					r = b.getBoundingClientRect(),
					hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("a");
				return {
					loaded: b.firstElementChild.naturalWidth > 0,
					seen: getComputedStyle(b).opacity,
					right: r.right,
					link: hit && [hit.href, hit.target],
				};
			}),
		r = await at();
	assert.ok(r.loaded && r.seen === "1", "the name is on the map");
	assert.ok(r.right < (await page.locator("#tools").boundingBox()).x, "it leaves room for the buttons on a narrow screen");
	assert.deepEqual(r.link, ["https://www.ortho-earth.com/", "_blank"], "it leads to the homepage, and the map stays open");
	await page.close();
});
await step("lazy", async () => {
	const zone = (page) => page.evaluate(() => performance.getEntriesByType("resource").some((r) => /\/drop\/zone\.ts/.test(r.name)));
	const page = await open("#11/35.68/139.75", { query: "lang=en&light=0" });
	assert.equal(await zone(page), false, "not read at the start");
	await page.evaluate(() => {
		const d = new DataTransfer();
		d.items.add(
			new File(
				[
					`<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>A</name><Polygon><outerBoundaryIs><LinearRing><coordinates>139.7,35.64 139.8,35.64 139.8,35.72 139.7,35.72 139.7,35.64</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`,
				],
				"a.kml",
			),
		);
		for (const k of ["dragenter", "dragover", "drop"])
			document.body.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: d, clientX: 500, clientY: 350 }));
	});
	await page.waitForFunction(() => globe.local, null, { timeout: 30000 });
	assert.deepEqual(await page.evaluate(() => globe.local.bounds.map((v) => +v.toFixed(4))), [139.7, 35.64, 139.8, 35.72]);
	assert.equal((await page.locator("#files button").count()) > 1, true, "the file's row is in the settings");
	await page.context().close();
	const q = await open("#11/35.68/139.75", { query: "lang=en&light=0" });
	await q.locator("#gear").click();
	await q.locator("#files button").first().waitFor({ timeout: 30000 });
	assert.equal(await zone(q), true);
	await q.context().close();
});

// キーボードだけで：検索・設定・右クリックの一覧を開き、動かし、閉じる。閉じたら地図へ戻る
await step("keys", async () => {
	const page = await open("#12/35.68/139.76", { query: "lang=en" }),
		active = () =>
			page.evaluate(() => {
				const a = document.activeElement;
				return {
					tag: a?.tagName,
					id: a?.id,
					role: a?.getAttribute("role"),
					inDialog: !!a?.closest("dialog"),
					inMenu: !!a?.closest(".kit-menu"),
					inMap: !!a?.closest("#globe") || a?.id === "globe",
				};
			});
	await page.locator("#globe").focus();
	assert.ok((await active()).inMap, "the map takes focus");
	// 検索
	await page.keyboard.press("/");
	let a = await active();
	assert.equal(a.role, "combobox", `"/" opens the search: ${JSON.stringify(a)}`);
	await page.keyboard.press("Escape");
	a = await active();
	assert.ok(a.role !== "combobox" && !a.inDialog, `Escape leaves the search: ${JSON.stringify(a)}`);
	// 設定：Esc で開く・Tab は中を回る・どれも見える印が付く・Esc で閉じて元へ
	await page.locator("#globe").focus();
	await page.keyboard.press("Escape");
	await page.waitForSelector("dialog#settings[open]");
	const seen = new Set();
	// 押せる物の数は時による（標高が届くまで断面図は出ない、など）。最後の物の次は、ブラウザの側（頁では body）を通って最初へ戻る
	let round = false,
		first0 = "",
		last = "";
	for (let i = 0; i < 120 && !round; i++) {
		await page.keyboard.press("Tab");
		const f = await page.evaluate(() => {
			const e = document.activeElement,
				c = getComputedStyle(e);
			return {
				key: e.tagName + "#" + e.id + "." + e.className + ":" + (e.textContent || e.getAttribute("aria-label") || "").slice(0, 20),
				inDialog: !!e.closest("dialog"),
				ring:
					e.type === "date" /* 中の欄（年・月・日）を Chrome が自分で塗る */ ||
					c.outlineStyle !== "none" ||
					c.boxShadow !== "none" ||
					c.color === "rgb(122, 165, 255)" /* × は枠でなく色で示す（Kenji の指定） */,
				why: [e.type, c.outline, c.boxShadow, e.matches(":focus-visible")],
				named: !!(
					e.textContent?.trim() ||
					e.getAttribute("aria-label") ||
					e.getAttribute("title") ||
					e.labels?.length ||
					e.getAttribute("aria-labelledby")
				),
			};
		});
		if (f.key.startsWith("BODY") || (i && f.key === first0)) {
			assert.ok(last.startsWith("SUMMARY"), `every control comes before the end: ${last}`);
			if (f.key.startsWith("BODY")) await page.keyboard.press("Tab");
			assert.ok(
				await page.evaluate(() => !!document.activeElement.closest("dialog#settings .close")),
				"Tab comes back to the first control",
			);
			round = true;
			break;
		}
		first0 ||= f.key;
		last = f.key;
		assert.ok(f.inDialog, `Tab stays in the settings: ${f.key}`);
		assert.ok(f.ring, `focus is visible on ${f.key} ${JSON.stringify(f.why)}`);
		assert.ok(f.named, `it has a name: ${f.key}`);
		seen.add(f.key);
	}
	assert.ok(round, "Tab goes round");
	assert.ok(seen.size >= 8, `${seen.size} controls reached`);
	await page.keyboard.press("Escape");
	await page.waitForSelector("dialog#settings:not([open])", { state: "attached" });
	// 右クリックの一覧：Shift+F10 で開く・矢印で動く・Esc で閉じて地図へ
	await page.locator("#globe").focus();
	await page.keyboard.press("Shift+F10");
	await page.waitForSelector(".kit-menu");
	a = await active();
	assert.ok(a.inMenu && a.role === "menuitem", JSON.stringify(a));
	const first = await page.evaluate(() => document.activeElement.textContent);
	await page.keyboard.press("ArrowDown");
	assert.notEqual(await page.evaluate(() => document.activeElement.textContent), first);
	await page.keyboard.press("ArrowUp");
	assert.equal(await page.evaluate(() => document.activeElement.textContent), first);
	await page.keyboard.press("Escape");
	assert.equal(await page.locator(".kit-menu").count(), 0);
	assert.ok((await active()).inMap, "focus is back on the map");
	await page.context().close();
});

// HUD のグラフ：6 本（最後は、読めなかった数）
await step("hud", async () => {
	const page = await open("#12/35.68/139.76", { query: "lang=ja&hud=1" });
	if (!(await page.evaluate(() => document.querySelector("#hud details").open))) await page.locator("#hud details summary").click();
	await page.waitForTimeout(2500);
	await page.waitForFunction(() => document.querySelectorAll("#hud .plot path[d^=M]").length === 6, null, { timeout: 60000 });
	const names = await page.locator("#hud .plot > span").allTextContents();
	assert.equal(names.length, 6);
	assert.ok(names[5].startsWith("読めなかった数"), names[5]);
	const s = await page.evaluate(() => window.globe.stats);
	assert.equal(typeof s.missed, "number");
	assert.equal(typeof s.missedLast, "string");
	await page.screenshot({ path: new URL("hud.png", out).pathname });
	await page.context().close();
});

// 速さを測る（?bench=）：場面を順に動かし、表を出し、元の視点へ戻る
await step("bench", async () => {
	const page = await open("#12/35.68/139.76", { query: "lang=en&light=0&bench=2" });
	await page.waitForFunction(() => window.benched, null, { timeout: 240000 });
	const r = await page.evaluate(() => window.benched);
	assert.equal(r.seconds, 2);
	assert.ok(r.rows.length >= 8, `${r.rows.length} scenes`);
	for (const row of r.rows) assert.ok(row.frames > 1 && row.fps > 0 && row.slow > 0, JSON.stringify(row));
	assert.equal(new Set(r.rows.map((x) => x.name)).size, r.rows.length);
	assert.equal(await page.locator("#bench tr").count(), r.rows.length + 1);
	await page.screenshot({ path: new URL("bench.png", out).pathname });
	const v = await page.evaluate(() => ({ ...globe.view, light: globe.light, live: globe.live }));
	assert.ok(Math.abs(v.zoom - 12) < 0.01 && Math.abs(v.lat - 35.68) < 0.01 && !v.light && v.live, JSON.stringify(v));
	await page.locator("#bench button").last().click();
	assert.ok(await page.locator("#bench").isHidden());
	await page.context().close();
});

await step("menu", async () => {
	const page = await open("#12/35.68/139.76");
	await page.mouse.click(400, 300, { button: "right" });
	const menu = page.locator(".kit-menu");
	await menu.waitFor();
	assert.deepEqual(await menu.locator("span").allInnerTexts(), [
		"この地点へ寄る",
		"座標をコピー",
		"距離・面積の測定",
		"断面図",
		"日影",
		"見える範囲",
		"この辺りを歩く",
		"衛星画像の検索（日付・雲量）",
		"日本のデータ",
		"2 枚の比較",
		"図形の作成・編集",
		"画面の画像保存",
		"平面図の印刷",
		"視点のQR共有",
		"全画面表示",
	]);
	await shot(page, "kit-menu");
	const want = await page.evaluate(() => globe.unproject(400, 300));
	await menu.locator("button").nth(1).click();
	await page.waitForTimeout(200);
	const [lat, lon] = (await page.evaluate(() => navigator.clipboard.readText())).split(", ").map(Number);
	assert.ok(Math.abs(lat - want[1]) < 1e-6 && Math.abs(lon - want[0]) < 1e-6);
	assert.match(await page.locator("#message").innerText(), /^コピーしました/);
	await page.mouse.click(5, 690, { button: "right" });
	const b = await menu.boundingBox();
	assert.ok(b.x >= 0 && b.y + b.height <= 700);
	await page.keyboard.press("Escape");
	assert.equal(await menu.count(), 0);
	assert.ok(!(await page.locator("#settings").evaluate((d) => d.open)), "Esc closes only the menu");
	// 右ドラッグは、回す・傾けるまま
	await page.mouse.move(500, 300);
	await page.mouse.down({ button: "right" });
	await page.mouse.move(560, 300, { steps: 4 });
	await page.mouse.up({ button: "right" });
	await page.waitForTimeout(200);
	assert.equal(await menu.count(), 0);
	assert.ok(await page.evaluate(() => Math.abs(globe.view.bearing) > 5));
	await page.mouse.click(400, 300, { button: "right" });
	await menu.locator("button").first().click();
	await page.waitForFunction(() => globe.view.zoom > 14.99, null, { timeout: 60000 });
	await page.locator("#globe").focus();
	await page.keyboard.press("Shift+F10");
	await menu.waitFor();
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await page.locator(".kit-bar").waitFor();
	await page.context().close();
});
await step("measure", async () => {
	const page = await open("#12/35.68/139.76");
	await page.keyboard.press("m");
	await page.locator(".kit-bar").waitFor();
	assert.match(await bar(page), /計測を開始/);
	const P = [
		[139.7, 35.65],
		[139.8, 35.65],
		[139.8, 35.71],
	];
	for (const p of P) await press(page, ...p);
	const text = await bar(page),
		{ distance, area } = await import("../kit/geodesic.ts"),
		l = distance(P[0], P[1]) + distance(P[1], P[2]) + distance(P[2], P[0]),
		got = /L = ([\d.]+) km/.exec(text),
		s = /S = ([\d.]+) km²/.exec(text);
	assert.ok(Math.abs(got[1] * 1000 - l) < l * 0.01, `${text} / ${l}`);
	assert.ok(Math.abs(s[1] * 1e6 - area(P)) < area(P) * 0.02, `${text} / ${area(P)}`);
	await page.mouse.move(420, 250);
	await page.waitForTimeout(100);
	assert.notEqual(await bar(page), text, "follows the pointer");
	const z = await page.evaluate(() => globe.view.zoom);
	await page.mouse.dblclick(420, 250);
	await page.waitForTimeout(700);
	assert.equal(await page.evaluate(() => globe.view.zoom), z, "a double click does not zoom");
	assert.doesNotMatch(await bar(page), /ダブルクリック/);
	await shot(page, "kit-measure");
	assert.ok(await page.locator("#picked").isHidden());
	await page.keyboard.press("Escape");
	assert.match(await bar(page), /計測を開始/);
	await page.keyboard.press("Escape");
	assert.equal(await page.locator(".kit-bar").count(), 0);
	assert.equal(await page.locator(".trace").count(), 0);
	assert.ok(!(await page.locator("#settings").evaluate((d) => d.open)));
	await page.mouse.dblclick(420, 250);
	await page.waitForFunction((z) => globe.view.zoom > z + 0.5, z, { timeout: 20000 });
	await page.keyboard.press("Escape");
	assert.ok(await page.locator("#settings").evaluate((d) => d.open), "Esc opens the settings again");
	await page.locator("#help summary").click();
	await shot(page, "kit-settings");
	await page.locator("#options button", { hasText: "断面図" }).click();
	await page.locator(".kit-bar.profile").waitFor();
	await page.context().close();
});
await step("profile", async () => {
	const page = await open("#10.5/35.36/138.73/40t");
	await page.mouse.click(700, 300, { button: "right" });
	await page.locator(".kit-menu button").nth(3).click();
	await page.locator(".kit-bar.profile").waitFor();
	await press(page, 138.6, 35.36);
	const [x, y] = await at(page, 138.86, 35.36);
	await page.mouse.click(x, y);
	await page.mouse.click(x, y);
	await page.waitForFunction(
		() =>
			/最高/.test(document.querySelector(".kit-bar output").innerText) &&
			!/取得中/.test(document.querySelector(".kit-bar output").innerText),
		null,
		{ timeout: 60000 },
	);
	const text = await bar(page);
	console.log(" ", text);
	const top = +/最高 ([\d,]+)m/.exec(text)[1].replace(",", "");
	const near = await page.evaluate(() => globe.elevations([[138.7274, 35.3606]], 20).then((a) => a[0]));
	console.log("  the top in the bundle", near);
	const b = await page.locator(".graph canvas").boundingBox();
	await page.mouse.move(b.x + b.width / 2, b.y + 80);
	await page.waitForTimeout(150);
	await shot(page, "kit-profile");
	assert.ok(top > 1000);
	// 経路を切り口に、地形を立体で切る
	const act = (name) => page.locator(".acts button", { hasText: name });
	assert.ok(await act("反対側を残す").isHidden());
	await act("3D で切る").click();
	await page.waitForFunction(() => globe.solids.size === 1, null, { timeout: 60000 });
	await page.waitForFunction(() => globe.view.pitch === 66 && globe.gpu.cutPipes, null, { timeout: 60000 });
	await page.waitForTimeout(1500);
	await shot(page, "kit-profile-cut");
	const seen = await page.evaluate(() => globe.view.bearing);
	await act("反対側を残す").click();
	await page.waitForFunction((b) => Math.abs(Math.abs(globe.view.bearing - b) - 180) < 3, seen, { timeout: 60000 });
	await page.waitForFunction(() => globe.solids.size === 1);
	await act("切り口を消す").click();
	assert.deepEqual(await page.evaluate(() => [globe.cut, globe.solids.size]), [null, 0]);
	for (const [name, file, check] of [
		["グラフを保存", "profile.png", (d) => assert.equal(d.subarray(1, 4).toString(), "PNG")],
		[
			"経路を保存",
			"route.geojson",
			(d) => {
				const f = JSON.parse(d).features[0];
				assert.ok(f.geometry.coordinates.length > 900);
				assert.equal(Math.round(Math.max(...f.geometry.coordinates.map((c) => c[2]))), top);
				assert.ok(f.properties.length_m > 20000);
			},
		],
	]) {
		const [d] = await Promise.all([page.waitForEvent("download"), page.locator(".acts button", { hasText: name }).click()]);
		assert.equal(d.suggestedFilename(), file);
		check(readFileSync(await d.path()));
	}
	await page.locator(".kit-bar .close").click();
	assert.equal(await page.locator(".kit-bar").count(), 0);
	await page.context().close();
});
await step("touch", async () => {
	const page = await open("#12/35.68/139.76", {
			viewport: { width: 390, height: 780 },
			hasTouch: true,
			isMobile: true,
			query: "lang=ja&light=0&lite=1",
		}),
		cdp = await page.context().newCDPSession(page),
		t = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
	await t("touchStart", 200, 300);
	await page.waitForTimeout(800);
	await t("touchEnd");
	assert.equal(await page.locator(".kit-menu").count(), 1, "a long press");
	await page.locator(".kit-menu button").nth(3).tap();
	await page.locator(".kit-bar.profile").waitFor();
	const tap = async (x, y) => {
		await t("touchStart", x, y);
		await t("touchEnd");
	};
	await tap(120, 300);
	await page.waitForTimeout(500);
	await tap(300, 380);
	await page.waitForTimeout(120);
	await tap(303, 382);
	await page.waitForFunction(
		() => document.querySelector(".kit-bar.open") && !/取得中/.test(document.querySelector(".kit-bar output").innerText),
		null,
		{ timeout: 60000 },
	);
	await shot(page, "kit-phone");
	await page.context().close();
});
await step("moon", async () => {
	const page = await open("#moon/3/0/0");
	await page.mouse.click(500, 350, { button: "right" });
	await page.locator(".kit-menu button").nth(2).click();
	await page.locator(".kit-bar").waitFor();
	await press(page, 0, 0);
	await press(page, 10, 0);
	const [, km] = /L = ([\d.]+) km/.exec(await bar(page));
	assert.ok(Math.abs(km - 303.2) < 4, km);
	await page.context().close();
});
await step("save", async () => {
	const page = await open("#12/35.68/139.76");
	await page.keyboard.press("m");
	await page.locator(".kit-bar").waitFor();
	for (const p of [
		[139.7, 35.65],
		[139.8, 35.65],
		[139.8, 35.71],
	])
		await press(page, ...p);
	const [d] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
	assert.match(d.suggestedFilename(), /^ortho-earth-.*\.webp$/);
	const file = readFileSync(await d.path());
	assert.equal(file.subarray(8, 12).toString(), "WEBP");
	writeFileSync(new URL("kit-save.webp", out), file);
	await page.context().close();
});
await step("share", async () => {
	const page = await open("#13.5/35.68/139.76/40t");
	await page.mouse.click(400, 300, { button: "right" });
	await page.locator(".kit-menu button", { hasText: "QR" }).click();
	const card = page.locator(".kit-card");
	await card.waitFor();
	const url = await card.locator("small").innerText();
	assert.match(url, /#13\.50\/35\.68000\/139\.76000\/40t$/);
	await card.screenshot({ path: new URL("kit-qr.png", out).pathname });
	await card.getByText("共有URLをコピー").click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
	assert.equal(await card.count(), 0);
	assert.ok(!(await page.locator("#settings").evaluate((d) => d.open)));
	await page.context().close();
});
await step("print", async () => {
	const page = await open("#14/35.681/139.767/50t/30r", { query: "lang=ja" }),
		done = () =>
			page.waitForFunction(
				() => {
					const i = document.querySelector(".kit-card img");
					return i?.src && !i.classList.contains("busy") && !document.querySelector(".kit-card select").disabled;
				},
				null,
				{ timeout: 90000 },
			),
		before = await page.evaluate(() => ({ hash: location.hash, v: { ...globe.view } }));
	await page.keyboard.press("Control+p");
	await done();
	assert.equal(await page.locator(".kit-card p").innerText(), "");
	await page.locator(".kit-card select").nth(2).selectOption("10000");
	await page.waitForTimeout(100);
	await done();
	await page.screenshot({ path: new URL("kit-print.png", out).pathname });
	const src = await page.evaluate(async () => {
		const b = await (await fetch(document.querySelector(".kit-card img").src)).arrayBuffer();
		let s = "";
		for (const c of new Uint8Array(b)) s += String.fromCharCode(c);
		return btoa(s);
	});
	writeFileSync(new URL("kit-sheet.png", out), Buffer.from(src, "base64"));
	const [d] = await Promise.all([page.waitForEvent("download"), page.getByText("PDF", { exact: false }).click()]),
		pdf = readFileSync(await d.path()).toString("latin1");
	assert.match(d.suggestedFilename(), /^plan-map_1-10000_A4_/);
	assert.match(pdf, /MediaBox \[0 0 841\.89 595\.28\]/);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(500);
	const after = await page.evaluate(() => ({ hash: location.hash, v: { ...globe.view }, light: globe.light }));
	assert.ok(after.light);
	for (const k of Object.keys(before.v)) assert.ok(Math.abs(after.v[k] - before.v[k]) < 1e-3, `${k}: ${before.v[k]} / ${after.v[k]}`);
	assert.equal(after.hash, before.hash);
	// 紙の幅に見合う距離が写っている
	const span = await page.evaluate(async () => {
			const r = await globe.plan({ zoom: 15, w: 800, h: 500, ratio: 1 });
			return [r.canvas.width, r.canvas.height, ...r.corners[0], ...r.corners[1]];
		}),
		{ distance } = await import("../kit/geodesic.ts"),
		m = distance([span[2], span[3]], [span[4], span[5]]),
		want = ((2 * Math.PI * 6378137) / 256 / 2 ** 15) * 800;
	assert.deepEqual(span.slice(0, 2), [800, 500]);
	assert.ok(Math.abs(m / want - 1) < 0.001, `${m} / ${want}`);
	await page.context().close();
});
await step("shade", async () => {
	const page = await open("#16.5/35.6812/139.7671", { timezoneId: "Asia/Tokyo" });
	await page.mouse.click(400, 300, { button: "right" });
	await page.getByRole("menuitem", { name: "日影" }).click();
	const box = page.locator(".kit-bar.shade"),
		out = box.locator("output");
	await box.waitFor();
	const before = await page.evaluate(() => ({ ...globe.view })),
		t = Date.now();
	await box.getByRole("button", { name: "計算" }).click();
	await page.waitForFunction(() => /最大/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 90000 });
	console.log("  ", await out.innerText(), Date.now() - t, "ms");
	assert.deepEqual(await page.evaluate(() => ({ ...globe.view })), before);
	await shot(page, "kit-shade");
	await page.evaluate(() => globe.jumpTo({ pitch: 55, bearing: 20 }));
	await shot(page, "kit-shade-tilt");
	await box.locator("select").first().selectOption("now");
	await box.locator("input").fill("2026-12-22T09:00");
	await box.getByRole("button", { name: "計算" }).click();
	await page.waitForFunction(() => !document.querySelector(".kit-bar button").disabled, null, { timeout: 90000 });
	await page.evaluate(() => globe.jumpTo({ pitch: 0, bearing: 0 }));
	await shot(page, "kit-shade-now");
	await box.locator("input").fill("2026-12-22T23:00");
	await box.getByRole("button", { name: "計算" }).click();
	assert.match(await out.innerText(), /地平線の下/);
	await page.keyboard.press("Escape");
	assert.equal(await box.count(), 0);
});
await step("sight", async () => {
	const page = await open("#15.6/35.6812/139.7671");
	await page.mouse.click(400, 300, { button: "right" });
	await page.getByRole("menuitem", { name: "見える範囲" }).click();
	const box = page.locator(".kit-bar.sight"),
		out = box.locator("output");
	await box.waitFor();
	assert.match(await out.innerText(), /視点/);
	const t = Date.now();
	await page.mouse.click(500, 330);
	await page.waitForFunction(() => /%/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 90000 });
	const low = await out.innerText();
	console.log("  ", low, Date.now() - t, "ms");
	await shot(page, "kit-sight");
	await page.evaluate(() => globe.jumpTo({ pitch: 55, zoom: 16.5 }));
	await shot(page, "kit-sight-tilt");
	await page.evaluate(() => globe.jumpTo({ pitch: 0, zoom: 15.6 }));
	await box.locator("select").nth(1).selectOption("100");
	await page.waitForFunction(
		(was) => {
			const s = document.querySelector(".kit-bar output").innerText;
			return /%/.test(s) && s !== was;
		},
		low,
		{ timeout: 90000 },
	);
	const n = (s) => +s.match(/(\d+)%/)[1];
	console.log("  ", await out.innerText());
	assert.ok(n(await out.innerText()) > n(low));
	await box.locator("select").first().selectOption("line");
	await page.mouse.click(300, 250);
	await page.waitForTimeout(450);
	assert.match(await out.innerText(), /目標/);
	await box.locator("select").nth(1).selectOption("1.6");
	await page.mouse.click(720, 480);
	await page.waitForFunction(() => /m/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 90000 });
	console.log("  ", await out.innerText());
	await shot(page, "kit-sight-line");
	// 遠い 2 点は、地形だけで
	await box.getByRole("button", { name: "消す" }).click();
	await page.evaluate(() => globe.jumpTo({ lon: 138.7274, lat: 35.45, zoom: 10.5 }));
	await page.waitForTimeout(300);
	for (const [a, b] of [
		[138.7274, 35.3606],
		[138.65, 35.62],
	])
		await press(page, a, b);
	await page.waitForFunction(() => /地形だけ/.test(document.querySelector(".kit-bar output").innerText), null, { timeout: 90000 });
	console.log("  ", await out.innerText());
	await shot(page, "kit-sight-far");
});
await step("here", async () => {
	const page = await open("#5/35.68/139.76", { geolocation: { longitude: 139.767, latitude: 35.681 }, permissions: ["geolocation"] });
	await page.locator("#here").click();
	await page.waitForFunction(() => globe.view.zoom > 14.99, null, { timeout: 60000 });
	await page.waitForTimeout(800);
	const b = await page.locator(".here").boundingBox();
	assert.ok(Math.abs(b.x + 17 - 500) < 3 && Math.abs(b.y + 17 - 350) < 3, JSON.stringify(b));
	await shot(page, "kit-here");
	await page.evaluate(() => globe.jumpTo({ lon: -40, lat: -35, zoom: 2 }));
	await page.waitForTimeout(300);
	assert.ok(await page.locator(".here").isHidden(), "behind the globe");
	await page.keyboard.press("@");
	assert.equal(await page.locator(".here").count(), 0);
	await page.context().close();
});
const four = (S) => (x, y) => (x < S / 2 ? (y < S / 2 ? [220, 40, 40] : [40, 60, 220]) : y < S / 2 ? [30, 170, 60] : [240, 210, 40]);
const tint = (page, x, y) =>
	page.evaluate(
		async ([x, y]) => {
			const c = await globe.snapshot({ labels: false });
			return [...c.getContext("2d").getImageData(x, y, 1, 1).data];
		},
		[x, y],
	);
await step("raster", async () => {
	const page = await open("#9/35.68/139.76");
	const seen = new Set();
	const plain = await tint(page, 500, 350);
	await page.context().route(/(cyberjapandata|disaportaldata)\.gsi\.go\.jp/, (r) => {
		const u = r.request().url(),
			flood = u.includes("flood");
		seen.add(u.split("/")[4]);
		return flood && +u.match(/(\d+)\.png/)[1] % 2
			? r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } })
			: r.fulfill({
					contentType: "image/png",
					headers: { "access-control-allow-origin": "*" },
					body: Buffer.from(png(() => (flood ? [255, 0, 0, 255] : [40, 90, 40, 255]))),
				});
	});
	// 地理院のタイルなど日本だけの物は、URL で敷く。設定の画面には出さない
	const lay = (ids) =>
		page.evaluate(async (ids) => {
			const { parseIds, stack } = await import("/kit/rasters.ts"),
				words = (await (await fetch("/sky/ui.json")).json()).ja;
			globe.setMercator(stack(parseIds(ids), (s) => words[s] ?? s));
		}, ids);
	await page.keyboard.press("Escape");
	await page.locator("#settings .chips").first().waitFor();
	// 時間帯の一覧の「日本標準時」は、世界の時間帯の 1 つなので数えない
	const told = await page.locator("#settings").evaluate((d) => {
		const zones = d.querySelector(".zone select").textContent;
		return d.innerText
			.replace(zones, "")
			.split("\n")
			.filter((l) => !zones.includes(l.trim()))
			.join("\n");
	});
	assert.match(told, /計器盤/);
	assert.doesNotMatch(told, /日本|地理院|全国|淡色|洪水|施設|地形(?!図)/);
	await lay("gsi-photo");
	assert.match(page.url(), /r=gsi-photo/);
	const photo = await tint(page, 500, 350);
	assert.ok(photo[1] > photo[0] + 20 && Math.abs(photo[1] - plain[1]) > 30, `${plain} ${photo}`);
	await lay("gsi-photo,flood-max");
	assert.match(page.url(), /r=gsi-photo%2Cflood-max/);
	const both = await page.evaluate(async () => {
		const c = await globe.snapshot({ labels: false }),
			d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
		let red = 0,
			green = 0;
		for (let i = 0; i < d.length; i += 4)
			if (d[i] > 150 && d[i + 1] < 90) red++;
			else if (d[i + 1] > d[i] + 20) green++;
		return [(red / d.length) * 4, (green / d.length) * 4];
	});
	assert.ok(both[0] > 0.2 && both[1] > 0.2, `the photo shows where the flood map has no tile: ${both}`);
	await lay("gsi-pale,flood-max");
	assert.match(
		await page
			.locator("#credit")
			.innerText()
			.then(() => page.evaluate(() => globe.attribution.map((c) => c.text).join())),
		/淡色地図.*ハザードマップ/,
	);
	await shot(page, "kit-raster");
	await page.reload();
	await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 90000 });
	assert.match(await page.evaluate(() => globe.mercator?.name), /淡色地図.*洪水/);
	await page.context().close();
});
const range = (r, body) => {
	const m = r
			.request()
			.headers()
			.range?.match(/bytes=(\d+)-(\d*)/),
		headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "*" };
	if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers });
	if (!m) return r.fulfill({ body, headers });
	const a = +m[1],
		b = Math.min(body.length - 1, m[2] ? +m[2] : Infinity);
	return r.fulfill({
		status: 206,
		body: body.subarray(a, b + 1),
		headers: { ...headers, "content-range": `bytes ${a}-${b}/${body.length}` },
	});
};
// 国の塗り分け：台帳の数字で塗り、押すと値が出る。場所の列の無い CSV を落とすと、国に結び付く。閉じると、元の見た目に戻る
await step("nations", async () => {
	const page = await open("#2/10/20", {
		query: "lang=en",
		routes: async (page) => {
			await page.route("**/ortho-data/globe/NationDB.json", (r) =>
				r.fulfill({
					json: {
						updated: "2026-10-11",
						items: [
							["DZ", "DZA", "Algeria", 46e6, 2],
							["CD", "COD", "Congo", 105e6, 2],
							["EG", "EGY", "Egypt", 116e6, 2],
						].map(([key, a3, en, n, region]) => ({
							key,
							iso: [key, a3],
							name: { en },
							region,
							area: 1e6,
							population: [2025, n, null, n / 2],
						})),
					},
				}),
			);
			await page.route("**/ortho-data/globe/NationDB.i18n/*", (r) => r.fulfill({ json: { nations: { EG: { name: "エジプト" } } } }));
		},
	});
	const look = () => page.evaluate(() => [globe.light, globe.theme, globe.flat]),
		pixel = (lon, lat) =>
			page.evaluate(
				async (p) => {
					const c = await globe.snapshot({ labels: false }),
						e = document.createElement("canvas").getContext("2d", { willReadFrequently: true }),
						[x, y] = globe.project(p),
						k = c.width / innerWidth;
					e.canvas.width = c.width;
					e.canvas.height = c.height;
					e.drawImage(c, 0, 0);
					return [...e.getImageData(x * k, y * k, 1, 1).data].slice(0, 3);
				},
				[lon, lat],
			),
		near = (a, b) => assert.ok(Math.hypot(...a.map((v, i) => v - b[i])) < 60, `${a} is near ${b}`);
	await page.locator("#gear").click();
	await page.getByRole("button", { name: "Color countries by data" }).click();
	const box = page.locator(".nations");
	await box.locator(".steps span").first().waitFor();
	assert.deepEqual(await look(), [false, "mono", true]);
	assert.match(page.url(), /choro=population/);
	await page.waitForTimeout(1200);
	const low = await pixel(3, 27),
		high = await pixel(29, 26);
	assert.ok(high[0] < low[0] - 60, `more people, darker: ${low} / ${high}`);
	await press(page, 29, 26);
	assert.match(await page.locator("#touched").innerText(), /Egypt[^]*116,000,000 \(2025\)/);
	await box.locator("input[type=range]").first().fill("2024");
	assert.match(await box.innerText(), /Year: 2024[^]*No data \(3\)/);
	await shot(page, "kit-nations");
	await page.evaluate(() => {
		const d = new DataTransfer();
		d.items.add(new File(["国名,変化\nエジプト,-5\nDZA,5\n火星,1\n"], "a.csv"));
		for (const k of ["dragenter", "dragover", "drop"])
			document.body.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: d, clientX: 500, clientY: 350 }));
	});
	await page.waitForFunction(() => /2\/3 rows matched/.test(document.querySelector(".nations").innerText));
	await page.waitForTimeout(800);
	near(await pixel(29, 26), [43, 95, 147]);
	near(await pixel(3, 27), [138, 61, 23]);
	await box.locator(".close").click();
	assert.deepEqual((await look()).slice(0, 2), [true, null]);
	assert.doesNotMatch(page.url(), /choro|year=/);
	await page.close();
});
await step("satellite", async () => {
	const page = await open("#11/35.68/139.76"),
		cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
		B = [139.6, 35.55, 139.92, 35.81],
		ring = [
			[B[0], B[1]],
			[B[2], B[1]],
			[B[2], B[3]],
			[B[0], B[3]],
			[B[0], B[1]],
		],
		tif = Buffer.from(geotiff(B, 800, four(800))),
		red = Buffer.from(geotiff(B, 400, () => [200, 40, 40]));
	let asked = null,
		signed = 0;
	const ctx = page.context();
	await ctx.route("https://earth-search.aws.element84.com/**", (r) => {
		if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
		asked = r.request().postDataJSON();
		return r.fulfill({
			headers: cors,
			json: {
				features: ["2026-12-20", "2026-12-10"].map((d, i) => ({
					id: "s" + i,
					geometry: { type: "Polygon", coordinates: [ring] },
					properties: { datetime: d + "T01:00:00Z", "grid:code": "MGRS-54SUE", "eo:cloud_cover": i * 7.2 },
					assets: { visual: { href: `https://cog.example/${i}.tif` } },
				})),
			},
		});
	});
	await ctx.route("https://cog.example/**", (r) => range(r, r.request().url().includes("/0.") ? tif : red));
	await ctx.route("https://api.ortho-earth.com/**", (r) => {
		const u = r.request().url();
		if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
		if (u.includes("data-search"))
			return r.fulfill({
				headers: cors,
				json: {
					features: [
						{
							id: "t1",
							geometry: { type: "Polygon", coordinates: [ring] },
							properties: {
								start_datetime: "2025-05-05T00:00:00Z",
								"sar:polarizations": "HH",
								"sat:orbit_state": "descending",
							},
						},
					],
				},
			});
		if (u.includes("webcog")) return r.fulfill({ headers: cors, json: { download_url: "https://s3.example/x.tif?sig=" + ++signed } });
		return u.includes(encodeURIComponent("sig=1")) && signed === 1 && r.request().headers().range?.includes("=0-")
			? range(r, tif)
			: range(r, tif);
	});
	await page.mouse.click(500, 300, { button: "right" });
	await page.locator(".kit-menu button", { hasText: "衛星画像の検索" }).click();
	const rows = page.locator(".scenes button");
	await rows.nth(1).waitFor();
	assert.deepEqual(
		asked.intersects.coordinates.map((v) => +v.toFixed(2)),
		[139.76, 35.68],
	);
	assert.match(await rows.nth(1).innerText(), /2026-12-10.*54SUE\s*雲 7%/s);
	await rows.first().hover();
	await page.waitForTimeout(300);
	assert.ok(
		await page.evaluate(() => {
			const c = document.querySelector("canvas.trace"),
				d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
			return d.some((v, i) => i % 4 === 3 && v > 200);
		}),
		"the footprint",
	);
	await shot(page, "kit-satellite-find");
	const loaded = (name) => page.waitForFunction((n) => globe.mercator?.name === n, name, { timeout: 40000 });
	await rows.first().click();
	await loaded("Sentinel-2 2026-12-20");
	const [x, y] = await at(page, 139.66, 35.76),
		c = await tint(page, Math.round(x), Math.round(y));
	assert.ok(c[0] > c[2] + 60, `red in the north-west: ${c}`);
	const v = await page.evaluate(() => JSON.stringify(globe.view));
	await rows.nth(1).click();
	await loaded("Sentinel-2 2026-12-10");
	await page.waitForTimeout(300);
	assert.equal(await page.evaluate(() => JSON.stringify(globe.view)), v, "the camera stays");
	assert.equal(await rows.nth(1).getAttribute("aria-pressed"), "true");
	await shot(page, "kit-satellite");
	await page.locator(".kit-side select").selectOption("palsar");
	await page.waitForFunction(
		() => document.querySelectorAll(".scenes button").length === 1 && /下降/.test(document.querySelector(".scenes").innerText),
	);
	await rows.first().click();
	await loaded("PALSAR 2025-05-05");
	assert.ok(signed >= 1);
	await page.getByText("画像を消す").click();
	assert.equal(await page.evaluate(() => globe.mercator), null);
	await page.keyboard.press("Escape");
	assert.equal(await page.locator(".kit-side").count(), 0);
	assert.ok(!(await page.locator("#settings").evaluate((d) => d.open)));
	await ctx.close();
});
await step("compare", async () => {
	const page = await open("#9/35.68/139.76/30t");
	await page.context().route(/cyberjapandata\.gsi\.go\.jp/, (r) =>
		r.fulfill({
			contentType: "image/png",
			headers: { "access-control-allow-origin": "*" },
			body: Buffer.from(png(() => [150, 30, 150, 255])),
		}),
	);
	// 2 つ目の地球儀を外から見る
	await page.mouse.click(500, 300, { button: "right" });
	await page.locator(".kit-menu button", { hasText: "2 枚の比較" }).click();
	await page.waitForFunction(
		() => document.querySelector(".beside canvas") && document.querySelector(".beside").style.opacity === "",
		null,
		{ timeout: 90000 },
	);
	// 日本だけの地図は選択肢に出さない。画像が無い間は、探すボタンが在る
	const left = page.locator(".kit-bar.compare select"),
		seek = page.locator(".kit-bar.compare button", { hasText: "衛星画像の検索" });
	assert.deepEqual(await left.locator("option").allInnerTexts(), ["地図だけ"]);
	await seek.click();
	await page.locator(".kit-side").waitFor();
	await page.locator(".kit-side .close").click();
	// 右に敷いた画像は、右から外しても左に選べる
	await page.evaluate(async () => {
		const { stack } = await import("/kit/rasters.ts");
		globe.setMercator(stack(["gsi-photo"], (s) => s));
	});
	assert.ok(await seek.isHidden());
	await page.evaluate(() => globe.setMercator(null));
	await left.selectOption("=0");
	const save = async (name) => {
			const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.keyboard.press("Control+s")]);
			const b = readFileSync(await d.path());
			writeFileSync(new URL(name, out), b);
			return page.evaluate(async (b) => {
				const im = await createImageBitmap(await (await fetch("data:image/webp;base64," + b)).blob()),
					c = new OffscreenCanvas(im.width, im.height),
					g = c.getContext("2d");
				g.drawImage(im, 0, 0);
				return [120, 300, 700, 880].map((x) => [...g.getImageData(x, 420, 1, 1).data]);
			}, b.toString("base64"));
		},
		purple = (c) => c[0] > c[1] + 50 && c[2] > c[1] + 50;
	assert.deepEqual((await save("kit-compare.webp")).map(purple), [true, true, false, false]);
	await page.evaluate(
		(b) => {
			const i = new Image();
			i.src = "data:image/webp;base64," + b;
			i.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
			document.getElementById("globe").prepend(i);
			return i.decode();
		},
		readFileSync(new URL("kit-compare.webp", out)).toString("base64"),
	);
	await page.screenshot({ path: new URL("kit-compare.png", out).pathname });
	const k = await page.locator(".knob").boundingBox();
	await page.mouse.move(k.x + 22, k.y + 22);
	await page.mouse.down();
	await page.mouse.move(800, 300, { steps: 4 });
	await page.mouse.up();
	assert.ok(Math.abs((await page.locator(".knob").getAttribute("aria-valuenow")) - 80) <= 1);
	assert.equal(await page.evaluate(() => Math.round(globe.view.bearing)), 0, "the map stays while the knob moves");
	await page.mouse.move(300, 300);
	await page.mouse.down();
	await page.mouse.move(380, 340, { steps: 5 });
	await page.mouse.up();
	await page.waitForTimeout(400);
	assert.deepEqual((await save("kit-compare2.webp")).map(purple), [true, true, true, false]);
	await page.keyboard.press("m");
	await page.locator(".kit-bar:not(.compare)").waitFor();
	assert.equal(await page.locator(".compare").count(), 1, "measuring works beside it");
	await page.keyboard.press("m");
	await page.keyboard.press("Escape");
	assert.equal(await page.locator(".beside, .divide, .compare").count(), 0);
	await page.context().close();
});
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
