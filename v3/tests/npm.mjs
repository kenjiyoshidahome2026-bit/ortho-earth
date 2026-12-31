// npm の利用者と同じ道：空の Vite のプロジェクトに入れ、手順書（apps/www/public/start-v3.md）のコード片をそのまま、開発の時と組み立てた時の両方で動かす。
// node tests/npm.mjs            手元の中身を npm pack した物で
// FROM_NPM=1 node tests/npm.mjs  公開済みの物で
// 地図の束は、回線の要らない試しの束（public/demo/）を、R2 の代わりにブラウザの手前で返す＝手順のコードは変えない。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const ROOT = join(import.meta.dirname, ".."),
	recipe = readFileSync(join(ROOT, "../apps/www/public/start-v3.md"), "utf8"),
	block = (n, lang) => {
		const from = recipe.indexOf(`\n## ${n}. `),
			part = recipe.slice(from, recipe.indexOf("\n## ", from + 4)),
			m = new RegExp("```" + lang + "\\n([\\s\\S]*?)```").exec(part);
		assert.ok(from > 0 && m, `step ${n} has a ${lang} block`);
		return m[1];
	},
	// 画面の無い Chromium は、WebGPU の絵を画面に出すと落ちる。出さずに動かす
	quiet = (code) =>
		code.replace('target: "#map"', 'present: false, target: "#map"').replace('container: "map"', 'present: false, container: "map"'),
	base = mkdtempSync(join(tmpdir(), "v3-npm-")),
	app = join(base, "my-earth"),
	run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
let from = "@ortho-earth/v3";
if (!process.env.FROM_NPM) {
	run("node", ["tools/npm.mjs"], ROOT);
	from = join(base, /"filename":\s*"([^"]+)"/.exec(run("npm", ["pack", "--json", "--pack-destination", base], join(ROOT, "npm")))[1]);
}
const [make, , plain, install] = block(1, "bash").trim().split("\n");
run("sh", ["-c", make], base);
run("sh", ["-c", plain], app);
run("sh", ["-c", install.replace("@ortho-earth/v3", from)], app);
writeFileSync(join(app, "vite.config.js"), block(2, "js"));
writeFileSync(join(app, "index.html"), block(3, "html"));
writeFileSync(join(app, "src/main.js"), `${quiet(block(3, "js"))}\n${block(5, "js")}\n${block(6, "js")}\nwindow.done = { globe, data };\n`);
writeFileSync(join(app, "maplibre.html"), block(3, "html").replace("/src/main.js", "/src/maplibre.js"));
writeFileSync(join(app, "src/maplibre.js"), `${quiet(block(7, "js"))}\nmap.on("load", () => (window.done = { map }));\n`);
// 型：手順のコード（JavaScript なので、引数の型は無くてよい）を TypeScript で見る
writeFileSync(join(app, "src/types.ts"), `${block(3, "js")}\n${block(5, "js")}\n${block(6, "js")}\nexport {};\n`);
writeFileSync(
	join(app, "tsconfig.json"),
	JSON.stringify({
		compilerOptions: {
			strict: true,
			noImplicitAny: false,
			noEmit: true,
			target: "es2022",
			module: "esnext",
			moduleResolution: "bundler",
			lib: ["es2022", "dom", "dom.iterable"],
			skipLibCheck: true,
			types: [],
		},
		files: ["src/types.ts"],
	}),
);
let failed = 0;
const step = async (name, fn) => {
	const t = Date.now();
	try {
		await fn();
		console.log("ok", name, Date.now() - t, "ms");
	} catch (e) {
		failed++;
		console.log("not ok", name, e.stdout ?? "", e.message);
	}
};
await step("types", () => run(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", app], app));
await step("build", () => run("npx", ["vite", "build", "--logLevel", "error", "--config", "vite.config.js"], app));
const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM,
		args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
	}),
	vite = join(app, "node_modules/vite/bin/vite.js"),
	servers = [
		["dev", 5173, [vite, "--port", "5173", "--strictPort"]],
		["built", 4173, [vite, "preview", "--port", "4173", "--strictPort"]],
	].map(([name, port, args]) => ({ name, port, child: spawn(process.execPath, args, { cwd: app, stdio: "ignore" }) }));
/** R2 の束の名前 → 試しの束。無い物は 404 */
const DEMO = {
	"jtrial-parts/base/": "map/",
	"jtrial-parts/dem/": "dem/",
	"jtrial/world/places/": "places/",
	"jtrial-parts/buildings/": "buildings/",
	"jtrial/world/japan-infra/": "power/",
};
const answer = (route) => {
	const url = new URL(route.request().url());
	if (url.hostname === "localhost") return route.continue();
	const cors = { "access-control-allow-origin": "*", "access-control-expose-headers": "Content-Range,Content-Length,ETag" };
	if (route.request().method() === "OPTIONS")
		return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*" } });
	const key = Object.keys(DEMO).find((k) => url.pathname.startsWith(`/GIS/hpx/${k}`)),
		file = key && join(ROOT, "public/demo", DEMO[key], url.pathname.slice(`/GIS/hpx/${key}`.length));
	if (!file || !existsSync(file) || !statSync(file).isFile()) return route.fulfill({ status: 404, headers: cors });
	const all = readFileSync(file),
		m = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? ""),
		to = m?.[2] ? Math.min(+m[2], all.length - 1) : all.length - 1;
	return m
		? route.fulfill({
				status: 206,
				headers: { ...cors, "content-range": `bytes ${m[1]}-${to}/${all.length}` },
				body: all.subarray(+m[1], to + 1),
			})
		: route.fulfill({ status: 200, headers: cors, body: all });
};
const look = async (port, path) => {
	const context = await browser.newContext({ viewport: { width: 640, height: 420 } }),
		page = await context.newPage(),
		bad = [];
	await context.route("**/*", answer);
	page.on("pageerror", (e) => bad.push(e.message));
	page.on("response", (r) => r.url().includes("localhost") && r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
	try {
		for (let i = 0; ; i++)
			try {
				await page.goto(`http://localhost:${port}/${path}`);
				break;
			} catch (e) {
				if (i > 40) throw e;
				await new Promise((ok) => setTimeout(ok, 250));
			}
		await page
			.waitForFunction(() => window.done, null, { timeout: 60000 })
			.catch((e) => {
				throw new Error(`${e.message} ${bad.join(" / ")}`);
			});
		const view = await page.evaluate(() => window.done.globe?.view),
			got = await page.evaluate(async () => ({
				picked: await (async () => {
					if (!window.done.data) return;
					const { globe, data } = window.done;
					globe.jumpTo({ lon: 139.77, lat: 35.68, zoom: 5, pitch: 0 });
					await new Promise((ok) => setTimeout(ok, 500));
					return (await data.pick(...globe.project([139.77, 35.68])))[0]?.object.name;
				})(),

				credit: document.querySelector("#credit")?.textContent.length,
				layer: !!window.done.map?.getLayer("cities"),
			}));
		assert.deepEqual([...new Set(bad)], [], "no errors and nothing missing");
		return { ...got, view };
	} finally {
		await context.close();
	}
};
try {
	await Promise.all(
		servers.map(async ({ name, port }) => {
			await step(`${name}: the recipe runs to its end`, async () => {
				const got = await look(port, "");
				assert.equal(Math.round(got.view.zoom), 11, "the flight arrived");
				assert.ok(got.credit > 5, "credits");
				assert.equal(got.picked, "Tokyo", "the added point answers a click");
			});
			if (name === "dev") await step(`${name}: MapLibre code`, async () => assert.ok((await look(port, "maplibre.html")).layer));
		}),
	);
} finally {
	await browser.close();
	for (const s of servers) s.child.kill();
	rmSync(base, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
