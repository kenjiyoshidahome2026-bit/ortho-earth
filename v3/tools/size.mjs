// 起動の時に読むプログラムの大きさを測り、予算（budget.json）を超えたら 1 で終わる。npm run build の後に：node tools/size.mjs
// 起動に読む物＝dist/index.html が名指しする物（入口の JS・先読みの部品・CSS）。使う時に読む部品（import()）は数えない。
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dist = new URL("../dist/", import.meta.url),
	html = readFileSync(new URL("index.html", dist), "utf8"),
	budget = JSON.parse(readFileSync(new URL("../budget.json", import.meta.url), "utf8"));
const named = (re) => [...html.matchAll(re)].map((m) => m[1]),
	js = [
		...new Set([...named(/<script[^>]+src="\.\/([^"]+\.js)"/g), ...named(/<link[^>]+rel="modulepreload"[^>]+href="\.\/([^"]+\.js)"/g)]),
	],
	css = named(/<link[^>]+rel="stylesheet"[^>]+href="\.\/([^"]+\.css)"/g);
const sum = (list) =>
	list.reduce(
		(a, f) => {
			const b = readFileSync(new URL(f, dist));
			return { raw: a.raw + b.length, gzip: a.gzip + gzipSync(b, { level: 9 }).length };
		},
		{ raw: 0, gzip: 0 },
	);
const got = { js: sum(js), css: sum(css) },
	kb = (n) => (n / 1000).toFixed(1).padStart(6) + " kB";
let over = false;
for (const k of ["js", "css"]) {
	const most = budget.startup[k],
		bad = got[k].gzip > most;
	over ||= bad;
	console.log(`${k.padEnd(3)} ${kb(got[k].raw)}  gzip ${kb(got[k].gzip)}  予算 gzip ${kb(most)}  ${bad ? "超えた" : "ok"}`);
}
if (process.argv.includes("--list"))
	for (const f of js.map((f) => [readFileSync(new URL(f, dist)).length, f]).sort((a, b) => b[0] - a[0])) console.log(kb(f[0]), f[1]);
if (over) {
	console.error("起動の大きさが予算を超えた：使う時に読む（import()）形にするか、budget.json を理由と一緒に上げる");
	process.exit(1);
}
