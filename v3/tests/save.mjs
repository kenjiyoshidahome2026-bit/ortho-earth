// 保存とオフライン：組み立てた頁を本物のブラウザーで開き、範囲を保存し、サーバーを 2 つとも止めてから開き直す（npm run build と npm run demo の後に）。
import assert from "node:assert/strict";
import { createReadStream, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { lonLatToNest } from "equaltiles";
import { boxOf } from "../save/plan.ts";
import { CITY } from "./make-demo-places.mjs";

import { chromium } from "playwright";
const root = new URL("..", import.meta.url).pathname,
	out = new URL("./shots/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const TYPE = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".png": "image/png",
};
/** base＝置き場のパス。公開の時と同じ頭（apps/www/public/_headers の COOP/COEP）を付ける */
const serve = (dir, base = "/") =>
	new Promise((ok) => {
		const s = createServer((q, r) => {
			const path = decodeURIComponent(new URL(q.url, "http://a").pathname);
			if (!path.startsWith(base)) return r.writeHead(404).end();
			const file = join(dir, path.slice(base.length - 1).replace(/\/$/, "/index.html")),
				h = {
					"cross-origin-opener-policy": "same-origin",
					"cross-origin-embedder-policy": "credentialless",
					"access-control-allow-origin": "*",
					"access-control-allow-headers": "range",
					"content-type": TYPE[extname(file)] ?? "application/octet-stream",
				};
			s.count = (s.count ?? 0) + 1;
			if (q.method === "OPTIONS") return r.writeHead(204, h).end();
			let size;
			try {
				size = statSync(file).size;
			} catch {
				return r.writeHead(404, h).end();
			}
			const m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? "");
			if (!m) {
				r.writeHead(200, { ...h, "content-length": size });
				return createReadStream(file).pipe(r);
			}
			const a = +m[1],
				b = Math.min(+m[2], size - 1);
			r.writeHead(206, { ...h, "content-length": b - a + 1, "content-range": `bytes ${a}-${b}/${size}` });
			createReadStream(file, { start: a, end: b }).pipe(r);
		}).listen(0, "127.0.0.1", () => ok(s));
	});
const app = await serve(join(root, "dist"), "/v3/"),
	data = await serve(join(root, "public")),
	port = (s) => s.address().port;
const home = mkdtempSync(join(tmpdir(), "v3-save-")),
	url = `http://127.0.0.1:${port(app)}/v3/?src=http://127.0.0.1:${port(data)}/demo&lang=ja#16/${CITY[1]}/${CITY[0]}`;
let ctx, page;
/** ブラウザーを開く。2 度目は閉じてから開き直した形になる（端末の置き場は home に残る） */
const launch = async (off = false) => {
	ctx = await chromium.launchPersistentContext(home, {
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
		viewport: { width: 700, height: 480 },
	});
	// 画面の無い Chromium は WebGPU の canvas を映すと落ちる＝描く先だけ、映さない絵に替える
	await ctx.addInitScript(() => {
		const get = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (k, ...a) {
			if (k !== "webgpu") return get.call(this, k, ...a);
			let c, tex;
			return {
				canvas: this,
				configure(o) {
					c = o;
				},
				unconfigure() {},
				getCurrentTexture: () => {
					if (!tex || tex.width !== this.width || tex.height !== this.height) {
						tex?.destroy();
						tex = c.device.createTexture({ size: [this.width, this.height], format: c.format, usage: 16 | 1 | 4 });
					}
					return tex;
				},
			};
		};
	});
	page = await ctx.newPage();
	page.on("pageerror", (e) => {
		console.log("page error:", e.message);
		process.exitCode = 1;
	});
	// 幕が上がる時（薄れ始める時）には、地面が揃っている
	await page.addInitScript(() => {
		new MutationObserver((_, o) => {
			if (document.querySelector("#cover.gone")) {
				o.disconnect();
				window.lifted = [window.globe?.picked.bare, window.globe?.picked.ground.length, Math.round(performance.now())];
			}
		}).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
	});
	await page.goto(url, { timeout: 15000, waitUntil: "commit" });
	await page.locator("#cover svg").waitFor({ timeout: 5000 });
	await page.waitForFunction(() => window.globe?.view && !document.getElementById("cover"), null, { timeout: 30000 });
	const [bare, , ms] = await page.evaluate(() => window.lifted);
	console.log(`cover: ${bare} missing, ${ms} ms`);
	assert.ok(off ? ms < 9000 : bare === 0, "the ground is there when the cover lifts, or nothing more comes");
};
/** 読み込みが落ち着いた時に、画面に出ているタイル（地面・建物）の番地 */
const shown = async () => {
	await page.waitForFunction(
		() => {
			const l = [...window.globe.site.tiles.live],
				n = l.filter((t) => t.mesh).length + l.filter((t) => t.buildings).length,
				w = window;
			if (w.n !== n) {
				w.n = n;
				w.since = performance.now();
			}
			return n > 5 && performance.now() - w.since > 3000;
		},
		null,
		{ timeout: 60000, polling: 200 },
	);
	return page.evaluate(() =>
		[...window.globe.site.tiles.live]
			.flatMap((t) => [t.mesh && "g" + t.order + "/" + t.npix, t.buildings && "b" + t.order + "/" + t.npix])
			.filter(Boolean)
			.sort(),
	);
};
try {
	await launch();
	const before = await shown();
	assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null, "nothing is installed before saving");
	// 設定の画面：Esc で開き、Esc で閉じる。検索の欄が開いている時の Esc は、欄だけを閉じる
	const open = () => page.locator("#settings").evaluate((d) => d.open),
		state = () => page.evaluate(() => [window.globe.light, window.globe.figures, window.globe.live]);
	await page.keyboard.press("Escape");
	assert.ok(await open());
	await page.keyboard.press("Escape");
	assert.ok(!(await open()));
	await page.keyboard.press("/");
	await page.keyboard.press("Escape");
	assert.ok((await page.locator("#search").isHidden()) && !(await open()));
	await page.click("#gear");
	assert.deepEqual(await state(), [true, false, true]);
	// 開いている間は、右上のボタンが無く、× に焦点の枠が付かず、星の並びが一番上に在る。閉じればボタンは戻る
	assert.ok(!(await page.locator("#tools button").first().isVisible()));
	assert.equal(await page.evaluate(() => document.activeElement?.id), "settings");
	assert.equal(
		await page.locator("#settings > *").evaluateAll((l) =>
			l
				.slice(0, 2)
				.map((e) => e.id || e.localName)
				.join(),
		),
		"header,bodies",
	);
	assert.equal(await page.getByRole("switch", { name: "Equal Earth" }).count(), 1);
	await page.keyboard.press("Escape");
	assert.ok(await page.locator("#gear").isVisible());
	await page.keyboard.press("Escape");
	assert.ok(await open());
	await page.screenshot({ path: out + "settings-top.png" });
	for (const name of ["太陽光", "星座線"]) await page.getByRole("switch", { name }).click();
	const clock = () =>
		page.evaluate(() => {
			const d = new Date(window.globe.time);
			return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].join();
		});
	await page.locator("#settings input[type=range]").fill("1260");
	assert.match(await clock(), /,21,0$/);
	await page.fill("#settings input[type=date]", "2026-12-28");
	await page.waitForFunction(() => new Date(window.globe.time).getDate() === 28);
	assert.equal(await clock(), "2026,12,28,21,0");
	assert.equal(await page.locator("#settings output").textContent(), "21:00");
	assert.deepEqual(await state(), [false, true, false]);
	assert.match(page.url(), /light=0.*figures=1.*t=2026-12-28T/);
	await page.locator("#help summary").click();
	assert.equal(await page.locator("#scale b").textContent(), "z 16.0");
	assert.ok((await page.locator("#help dd").count()) > 10);
	await page.screenshot({ path: out + "settings.png" });
	await page.locator("#help").evaluate((d) => d.scrollIntoView());
	await page.screenshot({ path: out + "controls.png" });
	for (const name of ["太陽光", "星座線"]) await page.getByRole("switch", { name }).click();
	await page.getByRole("button", { name: "現在" }).click();
	assert.deepEqual(await state(), [true, false, true]);
	assert.doesNotMatch(page.url(), /light=|figures=|t=2026/);
	await page.evaluate(() => {
		window.globe.goTo = (id) => {
			window.went = id;
			return Promise.resolve();
		};
	});
	await page.getByRole("button", { name: "月", exact: true }).click();
	assert.ok(!(await open()));
	assert.equal(await page.evaluate(() => window.went), "moon");
	await page.click("#gear");
	await page.click("#keep");
	await page.getByRole("button", { name: "今の画面の範囲を保存" }).click();
	const save = page.getByRole("button", { name: "保存する" });
	await save.waitFor({ timeout: 60000 });
	console.log(await page.locator("#saves [role=status]").textContent());
	await page.screenshot({ path: out + "save-size.png" });
	await save.click();
	await page.locator("#saves li").waitFor({ timeout: 60000 });
	await page.waitForFunction(() => /保存しました/.test(document.querySelector("#saves [role=status]").textContent));
	await page.screenshot({ path: out + "save-done.png" });
	console.log(await page.locator("#saves li").textContent());
	// 星へ行くと情報の札が出て、×印でも札を押しても Esc でも消える。同じ星をもう一度選ぶと、また出る。地球では出ない
	await page.keyboard.press("Escape");
	await page.evaluate(() => {
		delete window.globe.goTo;
	});
	const facts = page.locator("#facts"),
		choose = async (name) => {
			await page.click("#gear");
			await page.getByRole("button", { name, exact: true }).click();
		};
	assert.ok(await facts.isHidden());
	// 準惑星：設定の一覧には出さず、検索で行ける。英名でも途中まででも見つかる
	await page.click("#gear");
	assert.equal(await page.getByRole("button", { name: /ケレス|ハウメア|マケマケ|エリス/ }).count(), 0);
	await page.keyboard.press("Escape");
	for (const [q, name] of [
		["けれす", "ケレス"],
		["Haum", "ハウメア"],
	]) {
		await page.keyboard.press("/");
		await page.fill("#search input", q);
		await page.locator("#hits li", { hasText: name }).first().click();
		await facts.waitFor({ timeout: 15000 });
		await page.waitForFunction((n) => document.querySelector("#facts").innerText.startsWith(n), name, { timeout: 15000 });
		const said = await facts.innerText();
		console.log(said.replaceAll("\n", " / "));
		assert.match(said, /準惑星/);
		await page.waitForFunction(() => !window.globe.input.locked, null, { timeout: 30000 });
		await page.screenshot({ path: out + "dwarf.png" });
		await page.keyboard.press("Escape");
		await facts.waitFor({ state: "hidden" });
	}
	await choose("火星");
	await facts.waitFor({ timeout: 15000 });
	const told = await facts.innerText();
	assert.match(
		told,
		/^火星\n+半径 3,390 km\n+太陽から .* AU（.* 億km）\n+地球から .* AU・光で .* 分\n+自転 24\.6 時間\n+公転 687\.0 日\n+昼の面/,
	);
	await page.waitForFunction(() => !window.globe.input.locked && window.globe.lists.get("mars")?.places, null, { timeout: 30000 });
	await page.waitForTimeout(1500);
	await page.screenshot({ path: out + "mars-facts.png" });
	await page.setViewportSize({ width: 375, height: 667 });
	await page.waitForTimeout(1500);
	await page.screenshot({ path: out + "mars-facts-phone.png" });
	await page.setViewportSize({ width: 700, height: 480 });
	await facts.locator(".close").click();
	assert.ok(await facts.isHidden());
	await choose("火星");
	await facts.waitFor();
	await facts.locator("p").first().click();
	assert.ok(await facts.isHidden());
	await choose("火星");
	await facts.waitFor();
	await page.keyboard.press("Escape");
	assert.ok((await facts.isHidden()) && !(await open()));
	// 月の表と裏は札のボタンで切り替わり、札は出たまま。設定の中には無い
	await choose("月");
	await page.waitForFunction(() => window.globe.body === "moon" && !window.globe.input.locked, null, { timeout: 40000 });
	const far = () => page.evaluate(() => Math.abs(window.globe.view.lon) > 90);
	assert.ok(!(await far()));
	await page.waitForTimeout(1500);
	await page.screenshot({ path: out + "moon-facts.png" });
	await facts.getByRole("button", { name: "裏" }).click();
	await page.waitForFunction(() => Math.abs(window.globe.view.lon) > 150, null, { timeout: 20000 });
	assert.ok(await facts.isVisible());
	await facts.getByRole("button", { name: "表" }).click();
	await page.waitForFunction(() => Math.abs(window.globe.view.lon) < 20, null, { timeout: 20000 });
	await page.click("#gear");
	assert.ok(await page.locator("#options").getByRole("button", { name: "裏" }).isHidden());
	await page.keyboard.press("Escape");
	assert.ok(!(await open()) && (await facts.isVisible()), "Esc closes the dialog first");
	await choose("火星");
	await page.waitForTimeout(300);
	await choose("地球");
	await facts.waitFor({ state: "hidden", timeout: 30000 }); // 火星へ飛ぶ途中で地球を選び直す
	// 星の地名を探して選ぶと、その星のその場所へ行く（回線が在れば、地球の「オリンポス山」も先に並ぶ＝火星の行を選ぶ）
	await page.waitForFunction(() => window.globe.body === "earth" && !window.globe.input.locked, null, { timeout: 40000 });
	await page.keyboard.press("/");
	await page.fill("#search input", "オリンポス");
	const olympus = page.locator("#hits [role=option]", { hasText: "火星" }).first();
	await olympus.waitFor({ timeout: 15000 });
	const back = await page.evaluate(() => window.globe.view.zoom);
	assert.ok(back > 0 && back < 4, `the voyage home is over: zoom ${back}`);
	assert.equal(await olympus.innerText(), "オリンポス山\n火星");
	await page.screenshot({ path: out + "find-mars.png" });
	await olympus.click();
	await page.waitForFunction(() => window.globe.body === "mars" && !window.globe.input.locked, null, { timeout: 40000 });
	const seen = await page.evaluate(() => window.globe.view);
	assert.ok(Math.abs(seen.lon + 133.8) < 0.2 && Math.abs(seen.lat - 18.65) < 0.2 && seen.zoom > 3, JSON.stringify(seen));
	assert.ok(await facts.isVisible());
	await page.waitForTimeout(1500);
	await page.screenshot({ path: out + "olympus.png" });
	await ctx.close();
	app.close();
	data.close();
	app.closeAllConnections();
	data.closeAllConnections();
	const asked = data.count;
	await launch(true);
	const after = await shown();
	assert.equal(data.count, asked);
	// 画面に入る所のタイルは、全部そろう（画面の外の先読みは、保存していないので無くてよい）
	const v = { lon: CITY[0], lat: CITY[1], zoom: 16 },
		b = boxOf(v, 700, 480),
		on = new Set();
	for (let i = -1; i <= 1; i += 0.05) for (let k = -1; k <= 1; k += 0.05) on.add(lonLatToNest(b.lon + b.dx * i, b.lat + b.dy * k, 12));
	const has = (l, k, n) => l.includes(`${k}12/${n}`) || (k === "g" && [0, 1, 2, 3].every((i) => l.includes(`g13/${n * 4 + i}`))); // 地面は 1 段細かい 4 枚でもよい
	for (const n of on)
		for (const kind of "gb") if (has(before, kind, n)) assert.ok(has(after, kind, n), `${kind}12/${n} comes back offline`);
	assert.ok(on.size > 1 && [...on].every((n) => has(after, "g", n)) && after.some((k) => k[0] === "b"), `${after}`);
	console.log(`offline: ${after.length} tiles`);
	const name = await page.evaluate(
		() =>
			new Promise((ok) => {
				const r = indexedDB.open("ortho-v3-saved");
				r.onsuccess = () => {
					const q = r.result.transaction("areas").objectStore("areas").getAll();
					q.onsuccess = () => ok(q.result[0].places[0]);
				};
			}),
	);
	assert.ok(name, "place names are saved");
	// 検索の履歴：既定で残り、行った場所が空の欄に並ぶ。一覧の下の行で、消して残さない・また残す、を選ぶ。設定の画面には無い
	await page.click("#gear");
	assert.equal(await page.getByRole("switch", { name: "最近の検索" }).count(), 0);
	await page.keyboard.press("Escape");
	await page.evaluate(() => {
		window.goTo = window.globe.goTo;
		window.globe.goTo = () => Promise.resolve();
	});
	await page.keyboard.press("/");
	await page.fill("#search input", name.name);
	await page.locator("#hits [role=option]", { hasText: name.name }).first().click();
	await page.keyboard.press("/");
	assert.equal(await page.$eval("#hits .say", (e) => e.textContent), "最近の検索");
	assert.equal(await page.$eval("#hits [role=option]", (e) => e.firstChild.textContent), name.name);
	await page.screenshot({ path: out + "recent.png" });
	await page.getByRole("button", { name: "履歴を消して、今後は残さない" }).click();
	assert.equal(await page.locator("#hits [role=option]").count(), 0);
	await page.fill("#search input", name.name);
	await page.locator("#hits [role=option]").first().click();
	await page.keyboard.press("/");
	assert.equal(await page.locator("#hits [role=option]").count(), 0);
	await page.screenshot({ path: out + "recent-off.png" });
	const keep = page.getByRole("button", { name: "検索の履歴を残す" });
	await keep.focus();
	await page.keyboard.press("Escape");
	assert.ok((await page.locator("#search").isHidden()) && !(await open()));
	await page.keyboard.press("/");
	await keep.click();
	assert.equal(await page.locator("#hits li").count(), 0);
	await page.keyboard.press("Escape");
	await page.evaluate(() => {
		window.globe.goTo = window.goTo;
	});
	await page.click("#gear");
	await page.click("#keep");
	await page.locator("#saves li").waitFor();
	await page.keyboard.press("Escape");
	assert.ok(!(await open()));
	await page.keyboard.press("/");
	await page.fill("#search input", name.name);
	await page.locator("#hits [role=option]").first().waitFor();
	assert.equal(await page.$eval("#hits [role=option]", (e) => e.firstChild.textContent), name.name);
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "消す" }).click();
	await page.waitForFunction(
		async () =>
			!document.querySelector("#saves li") && !(await navigator.serviceWorker.getRegistration()) && !(await caches.keys()).length,
	);
	console.log("all passed");
} catch (e) {
	console.log(e);
	await page?.screenshot({ path: out + "save-failed.png" }).catch(() => {});
	process.exitCode = 1;
} finally {
	await ctx?.close();
	rmSync(home, { recursive: true, force: true });
	app.close();
	data.close();
	app.closeAllConnections();
	data.closeAllConnections();
}
