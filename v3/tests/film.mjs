// 街を歩く道具（kit/walk.ts）と、シーン台本の動画（drop/film.ts）を、本物の頁で動かす。この Chromium は H.264 を焼けないので、符号化だけ作り物に替えて、渡ったコマの絵と、できた箱の形を見る。使い方：npm run demo → CHROMIUM=… node tests/film.mjs [walk|film]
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
	const page = await (await browser.newContext({ viewport: { width: 1000, height: 600 } })).newPage();
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	page.on("console", (m) => {
		if (m.type() === "warning" || m.type() === "error") console.log("  ", m.text().slice(0, 300));
	});
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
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
		c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
		c.id = "under";
		document.getElementById("under")?.remove();
		document.getElementById("globe").prepend(c);
	});
	await page.screenshot({ path: new URL(`./shots/${name}.png`, import.meta.url).pathname });
};
const step = async (name, f) => {
	if (only && !only.includes(name)) return;
	const t = Date.now();
	try {
		await f();
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.message.slice(0, 900));
	}
};

await step("walk", async () => {
	const page = await open("#17/35.6846/139.7527/92r");
	await page.mouse.click(500, 300, { button: "right" });
	await page.locator(".kit-menu button", { hasText: "この辺りを歩く" }).click();
	await page.waitForFunction(() => globe.standing, null, { timeout: 20000 });
	await page.evaluate(() => globe.snapshot().then(() => {}));
	const where = () =>
			page.evaluate(() => {
				const v = globe.view;
				return [v.lon * 111320 * Math.cos((v.lat * Math.PI) / 180), v.lat * 111320, v.bearing, v.pitch];
			}),
		hold = async (key, ms) => {
			await page.keyboard.down(key);
			await page.waitForTimeout(ms);
			await page.keyboard.up(key);
		};
	const a = await where();
	await shot(page, "walk");
	await hold("w", 1500);
	await hold("w", 1500);
	const b = await where(),
		gone = Math.hypot(b[0] - a[0], b[1] - a[1]);
	console.log("  walked", gone.toFixed(2), "m");
	assert.ok(gone > 0.5 && gone < 6, String(gone));
	await hold("ArrowRight", 700);
	const c = await where();
	assert.ok(c[2] > 107 && c[2] < 180, `turned ${c[2]}`);
	await hold("r", 500);
	assert.ok((await where())[3] > 95);
	await page.mouse.move(500, 300);
	await page.mouse.down();
	await page.mouse.move(600, 300);
	await page.mouse.up();
	assert.ok(Math.abs((await where())[2] - c[2] + 20) < 3);
	await hold("f", 500);
	await shot(page, "walk-turned");
	// 壁：建物の在る向きへ走っても、手前で止まる（注視点は、目の 30 m 先）
	await page.evaluate(() => globe.wall([0, 0], 1, 0));
	const feet = () =>
		page.evaluate(() => {
			const v = globe.view,
				b = (v.bearing * Math.PI) / 180,
				d = 30 * Math.sin((v.pitch * Math.PI) / 180);
			return [v.lon - (Math.sin(b) * d) / 111320 / Math.cos((v.lat * Math.PI) / 180), v.lat - (Math.cos(b) * d) / 110950];
		});
	let far = Infinity;
	for (let i = 0; i < 9 && far > 30; i++) {
		if (i) await hold("e", 450);
		far = await page.evaluate(async (at) => globe.wall(at, 0.6, globe.view.bearing), await feet());
	}
	await page.keyboard.down("Shift");
	await page.keyboard.down("W");
	await page.waitForTimeout(9000);
	await page.keyboard.up("W");
	await page.keyboard.up("Shift");
	const left = await page.evaluate(async (at) => globe.wall(at, 0.6, globe.view.bearing), await feet());
	console.log("  wall", far, "→", left);
	assert.ok(left > 0.8 && left < 1.4, String(left));
	await page.keyboard.press("Escape");
	assert.ok(await page.evaluate(() => !globe.standing));
	const e = await page.evaluate(() => globe.view);
	assert.ok(e.pitch <= 75 && e.zoom <= 20);
	assert.equal(await page.locator(".player.walk").count(), 0);
	assert.ok(!(await page.locator("dialog[open]").count()));
	await page.context().close();
});
await step("film", async () => {
	const page = await open("#5/36/138");
	await page.evaluate(() => {
		window.frames = [];
		window.VideoEncoder = class {
			static async isConfigSupported(c) {
				return { supported: true, config: c };
			}
			state = "configured";
			encodeQueueSize = 0;
			constructor(i) {
				this.i = i;
				this.n = 0;
			}
			configure(c) {
				window.config = c;
			}
			encode(f, { keyFrame }) {
				const c = new OffscreenCanvas(320, 180);
				c.getContext("2d").drawImage(f, 0, 0, 320, 180);
				if (this.n % 10 === 0) window.frames.push([f.timestamp / 1e6, c]);
				this.n++;
				const data = new Uint8Array(100);
				this.i.output(
					{
						type: keyFrame ? "key" : "delta",
						timestamp: f.timestamp,
						duration: f.duration,
						byteLength: 100,
						copyTo: (b) => b.set(data),
					},
					this.n === 1 ? { decoderConfig: { description: new Uint8Array([1, 100, 0, 40]) } } : undefined,
				);
			}
			async flush() {}
			close() {
				this.state = "closed";
			}
		};
		const real = URL.createObjectURL;
		URL.createObjectURL = (b) => {
			if (b.type === "video/mp4") window.made = b;
			return real.call(URL, b);
		};
	});
	const script = {
		type: "scenes",
		title: "試しの街",
		hold: 0.6,
		credit: "作り物の出典",
		opening: { title: "試しの街", sub: "動画の試し", hold: 0.4 },
		scenes: [
			{ view: "#16/35.6846/139.7527/60t", title: "街の中", look: "lower", sub: "一つ目" },
			{ fade: "#16/35.6846/139.7527/60t/90r", dissolve: true, travel: 0.5, title: "向きを変える", look: "center" },
			{ slide: "紙の札\n二行目", slideHold: 0.8 },
		],
	};
	await page.evaluate((s) => {
		const d = new DataTransfer();
		d.items.add(new File([JSON.stringify(s)], "town.scenes"));
		for (const k of ["dragenter", "dragover", "drop"])
			document
				.getElementById("globe")
				.dispatchEvent(new DragEvent(k, { dataTransfer: d, bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
	}, script);
	await page.locator(".player.stage").waitFor({ timeout: 20000 });
	await page.locator(".player.stage button[aria-label='動画に書き出す']").click({ timeout: 40000 });
	await page.locator(".film select").first().selectOption("720");
	await shot(page, "film-panel");
	const t = Date.now();
	await page.locator(".film button").click();
	await page.waitForFunction(
		() =>
			window.made ||
			(/[a-z]{4}|Error/.test(document.querySelector(".film output").textContent) &&
				!/残り/.test(document.querySelector(".film output").textContent)),
		null,
		{ timeout: 80000 },
	);
	console.log("  ", await page.locator(".film output").innerText(), Date.now() - t, "ms");
	const got = await page.evaluate(async () => {
		const b = new Uint8Array(await window.made.arrayBuffer()),
			v = new DataView(b.buffer),
			boxes = [];
		for (let i = 0; i < b.length;) {
			let n = v.getUint32(i);
			const k = String.fromCharCode(...b.subarray(i + 4, i + 8));
			if (n === 1) n = Number(v.getBigUint64(i + 8));
			boxes.push([k, n]);
			i += n;
		}
		const c = new OffscreenCanvas(320 * 5, 180 * Math.ceil(frames.length / 5)),
			g = c.getContext("2d");
		frames.forEach(([, f], i) => g.drawImage(f, (i % 5) * 320, Math.floor(i / 5) * 180));
		const p = new Uint8Array(await (await c.convertToBlob()).arrayBuffer());
		let s = "";
		for (const x of p) s += String.fromCharCode(x);
		return { boxes, config, n: frames.length, sheet: btoa(s) };
	});
	(await import("node:fs")).writeFileSync(new URL("./shots/film-sheet.png", import.meta.url), Buffer.from(got.sheet, "base64"));
	console.log("  ", JSON.stringify(got.boxes), got.config.codec);
	assert.deepEqual(
		got.boxes.map((b) => b[0]),
		["ftyp", "mdat", "moov"],
	);
	assert.equal(got.config.width, 1280);
	assert.ok(await page.evaluate(() => globe.view.zoom > 10));
	await page.locator(".player.stage button[aria-label='閉じる']").click();
	assert.equal(await page.locator(".film").count(), 0);
	await page.context().close();
});
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
