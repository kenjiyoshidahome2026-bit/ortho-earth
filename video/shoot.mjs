// 撮影：video/<作品>/shots.mjs の場面を、V3 の頁を動かして 1 コマずつ写す。できた物は video/out/<作品>/clean/<場面>.mp4（字も音も無い）。
// 使い方：node video/shoot.mjs <作品> [場面…] [--lang ja,en] [--still 秒,秒] [--headed] [--chrome <パス>] [--src demo] [--fps 30]
// 地図の束（r2.equaltiles.org）は http://localhost:5173 の頁にだけ読ませてくれるので、port は 5173 に決めてある。先に cd v3 && npm ci。
// GPU の無い機械でも写せるが、1 枚に数秒かかる（--still で構図を確かめる用）。
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL(".", import.meta.url)),
	v3 = fileURLToPath(new URL("../v3/", import.meta.url)),
	need = createRequire(v3),
	{ chromium } = need("playwright"),
	{ createServer } = await import(pathToFileURL(need.resolve("vite")).href);
const { values: o, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		lang: { type: "string", default: "ja" },
		still: { type: "string" },
		headed: { type: "boolean", default: false },
		chrome: { type: "string" },
		src: { type: "string" },
		fps: { type: "string" },
	},
});
const [film, ...only] = positionals;
if (!/^[\w-]+$/.test(film ?? "") || !existsSync(`${here}${film}/shots.mjs`)) {
	console.error("usage: node video/shoot.mjs <film> [shot…]");
	process.exit(2);
}
const script = (await import(`./${film}/shots.mjs`)).default,
	[width, height] = script.size,
	wide = width < height ? 720 : 1280, // 画面の幅（縦長は電話くらい。lib/inpage.mjs と同じ）
	fps = +(o.fps ?? script.fps),
	out = `${here}out/${film}/`,
	stills = o.still?.split(",").map(Number),
	shots = [...script.shots, ...(script.more ?? [])].filter((s) => s.mode !== "card" && (!only.length || only.includes(s.id)));
mkdirSync(`${out}clean`, { recursive: true });
mkdirSync(`${out}stills`, { recursive: true });

const server = await createServer({
	root: v3,
	logLevel: "error",
	optimizeDeps: { entries: ["index.html", "{app,kit,drop,choro,edit,save}/*.ts"] },
	server: { port: 5173, strictPort: !o.src, fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] } },
});
await server.listen();
const base = server.resolvedUrls.local[0],
	mac = process.platform === "darwin";
const launch = (lang) =>
	chromium.launch({
		env: { ...process.env, LANGUAGE: lang },
		...(o.chrome ? { executablePath: o.chrome } : mac ? { channel: "chrome" } : {}),
		headless: !o.headed,
		...(process.env.HTTPS_PROXY && { proxy: { server: process.env.HTTPS_PROXY, bypass: "localhost,127.0.0.1" } }),
		args: [
			`--lang=${lang}`, // 日付の欄の書き方
			"--enable-unsafe-webgpu",
			"--disable-features=WebAssemblyTrapHandler",
			...(mac ? ["--use-angle=metal", "--enable-gpu"] : ["--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"]),
		],
	});
let browser = null,
	failed = 0;
const credits = new Set();

async function shootGlobe(shot) {
	const context = await browser.newContext({
			viewport: { width: wide, height: Math.round((wide * height) / width) },
			deviceScaleFactor: width / wide,
		}),
		page = await context.newPage(),
		file = `${out}clean/${shot.id}.mp4`,
		part = `${file}.part`;
	rmSync(part, { force: true });
	page.on("pageerror", (e) => console.log("  page error:", e.message));
	page.on("console", (m) => {
		if (m.text().startsWith("[shoot]") || m.type() === "error") console.log("  ", m.text().slice(0, 300));
	});
	let ff = null;
	await page.exposeFunction("__file", (b64) => appendFileSync(part, Buffer.from(b64, "base64")));
	await page.exposeFunction("__frame", async (i, b64) => {
		const b = Buffer.from(b64, "base64");
		if (stills) return writeFileSync(`${out}stills/${shot.id}-${stills[i]}.jpg`, b);
		ff ??= spawn(
			"ffmpeg",
			[
				"-v",
				"error",
				"-y",
				"-f",
				"mjpeg",
				"-r",
				String(fps),
				"-i",
				"-",
				"-c:v",
				"libx264",
				"-crf",
				"14",
				"-pix_fmt",
				"yuv420p",
				"-f",
				"mp4",
				part,
			],
			{ stdio: ["pipe", "inherit", "inherit"] },
		);
		if (!ff.stdin.write(b)) await new Promise((r) => ff.stdin.once("drain", r));
	});
	// 画面へは出さない（見える窓が無くても写せるように）
	await page.route("**/app/main.ts", async (r) => {
		const a = await r.fetch();
		await r.fulfill({ response: a, body: (await a.text()).replace("createGlobe({", "createGlobe({ present: false,") });
	});
	const first = shot.keys[0].view.split("/"),
		hash = `#${first.join("/")}`,
		q = new URLSearchParams({ lang: shot.lang ?? "en", lite: "0", ...(o.src && { src: o.src }), ...shot.query }),
		url = `${base}${shot.page ?? ""}?${q}${shot.page ? "&test=1" : ""}${hash}`;
	try {
		await page.goto(url);
		await page.waitForFunction(() => window.globe && !document.getElementById("cover"), null, { timeout: 120000 });
		if (shot.ready) await page.waitForFunction(shot.ready, null, { timeout: 120000 });
		const gpu = await page.evaluate(async () => (await navigator.gpu.requestAdapter())?.info.architecture);
		const plain = { ...shot, setup: shot.setup?.toString(), each: shot.each?.toString(), ready: undefined };
		const r = await page.evaluate(
			async ([at, s, c]) => (await import(at)).shoot(s, c),
			[`/@fs${here}lib/inpage.mjs`, plain, { width, height, fps, stills }],
		);
		if (ff) {
			ff.stdin.end();
			if (await new Promise((done) => ff.on("close", done))) throw new Error("ffmpeg failed");
		}
		if (!stills) renameSync(part, file);
		for (const c of r.credit) credits.add(c);
		console.log("ok", shot.id, `${r.frames} frames, ${r.late} not complete, gpu ${gpu}, ${r.mp4 ? "h264 in page" : "jpeg"}`);
	} finally {
		ff?.kill();
		await context.close();
	}
}
for (const shot of shots) {
	const t = Date.now();
	try {
		if (shot.mode === "page") {
			const { shootPage } = await import("./page.mjs");
			for (const lang of o.lang.split(",")) {
				mkdirSync(`${out}clean/${lang}`, { recursive: true });
				const own = await launch(lang);
				try {
					const { typed } = JSON.parse(readFileSync(`${here}${film}/words/${lang}.json`, "utf8"));
					await shootPage(own, shot, {
						lang,
						size: script.size,
						fps,
						base,
						stills,
						typed,
						root: new URL(`./${film}/`, import.meta.url),
						out: `${out}clean/${lang}/${shot.id}.mp4`,
					});
				} finally {
					await own.close();
				}
			}
		} else {
			browser ??= await launch("en");
			await shootGlobe(shot);
		}
	} catch (e) {
		failed++;
		console.log("not ok", shot.id, e.message.slice(0, 600));
	}
	console.log("  ", Math.round((Date.now() - t) / 1000), "s");
}
if (credits.size) writeFileSync(`${out}credits.json`, JSON.stringify([...credits], null, "\t"));
await browser?.close();
await server.close();
process.exit(failed ? 1 : 0);
