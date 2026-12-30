// 画面を使う検定を、続けて全部走らせる。node tests/all.mjs [名前…]（名前を省くと全部。japan は外のサーバーを読むので、名前で頼んだ時だけ）
// drop@1/2＝drop の段を 2 組に分けた 1 組目（drop.mjs の SHARD）。
// 1 本が落ちても残りを走らせ、最後に一覧を出す。落ちた物が在れば 1 で終わる。
import { spawnSync } from "node:child_process";

/** 順＝軽い物から。build＝組み立てた頁が要る */
const ALL = ["part", "pages", "maplibre", "cesium", "themes", "data", "style", "relief", "film", "edit", "kit", "save", "gpu", "drop"],
	EXTRA = ["japan"],
	BUILT = new Set(["save"]);
const asked = process.argv
		.slice(2)
		.flatMap((a) => a.split(","))
		.filter(Boolean),
	bare = (n) => n.replace(/@\d+\/\d+$/, ""),
	unknown = asked.filter((n) => (!ALL.includes(bare(n)) && !EXTRA.includes(bare(n))) || (n !== bare(n) && bare(n) !== "drop"));
if (unknown.length) {
	console.error(`unknown: ${unknown.join(", ")}（${[...ALL, ...EXTRA].join(" ")}）`);
	process.exit(2);
}
const names = asked.length ? asked : ALL,
	root = new URL("..", import.meta.url).pathname;
const run = (cmd, args, env = {}) =>
	spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } }).status ?? 1;

if (run("node", ["tests/make-demo.mjs"])) process.exit(1);
if (names.some((n) => BUILT.has(bare(n))) && run("npx", ["vite", "build"])) process.exit(1);
const done = [];
for (const name of names) {
	console.log(`\n== ${name}`);
	const t = Date.now(),
		shard = name.split("@")[1],
		status = run("node", [`tests/${bare(name)}.mjs`], shard ? { SHARD: shard } : {});
	done.push({ name, status, secs: Math.round((Date.now() - t) / 1000) });
}
console.log("\n== 結果");
for (const d of done) console.log(`${d.status ? "FAILED" : "ok    "} ${d.name.padEnd(9)} ${d.secs} s`);
process.exit(done.some((d) => d.status) ? 1 : 0);
