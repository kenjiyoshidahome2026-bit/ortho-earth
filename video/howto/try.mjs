// 台本の試し撮り：node video/howto/try.mjs <言語> <カット> <秒,秒,…>（絵だけ。秒を省けば mp4 を 1 本）。絵は video/out/howto/
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { shootPage } from "../page.mjs";
import script from "./shots.mjs";
const at = (p) => new URL(p, import.meta.url).pathname,
	req = createRequire(at("../../v3/package.json")),
	{ chromium } = (() => {
		try {
			return req("playwright");
		} catch {
			return createRequire("/")("playwright");
		}
	})(),
	{ createServer } = await import(
		req.resolve("vite").replace(/index\.cjs$/, "dist/node/index.js")
	),
	[lang = "ja", ids = "", secs] = process.argv.slice(2),
	words = JSON.parse(readFileSync(at(`words/${lang}.json`), "utf8")),
	proxy = process.env.HTTPS_PROXY;
mkdirSync(at("../out/howto"), { recursive: true });
// 地図の束は http://localhost:5173 からの読み込みだけを許している
const server = await createServer({
	root: at("../../v3"),
	logLevel: "error",
	optimizeDeps: {
		entries: ["index.html", "{app,kit,drop,choro,edit,save}/*.ts"],
	},
	server: { port: 5173, host: "localhost" },
});
let base = "http://localhost:5173/";
try {
	await server.listen();
	base = server.resolvedUrls.local[0];
} catch (e) {
	console.warn(e.message);
}
if (!base.includes(":5173"))
	throw new Error(
		"port 5173 is in use; the map data is served to that address only",
	);
const browser = await chromium.launch({
	...(process.platform === "darwin" && { channel: "chromium" }), // 無いと、Mac では GPU を使わない
	...(proxy && { proxy: { server: proxy, bypass: "localhost" } }),
	env: { ...process.env, LANGUAGE: lang },
	args: [
		`--lang=${lang}`,
		"--enable-unsafe-webgpu",
		"--ignore-gpu-blocklist",
		...(process.platform === "darwin"
			? ["--use-angle=metal", "--enable-gpu"]
			: []),
		...(process.platform === "linux"
			? ["--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"]
			: []),
	],
});
await Promise.all(
	script.shots
		.filter(
			(s) => s.mode === "page" && (!ids || ids.split(",").includes(s.id)),
		)
		.map(async (s) => {
			const t = Date.now();
			try {
				await shootPage(browser, s, {
					lang,
					size: script.size,
					fps: secs ? 10 : script.fps,
					base,
					typed: words.typed,
					root: new URL("./", import.meta.url),
					out: at(`../out/howto/${s.id}-${lang}.mp4`),
					...(secs && { stills: secs.split(",").map(Number) }),
				});
				console.log("ok", s.id, Date.now() - t, "ms");
			} catch (e) {
				console.log("not ok", s.id, e.message.slice(0, 400));
				process.exitCode = 1;
			}
		}),
);
await browser.close();
await server.close();
process.exit();
