// 画面を使う検定を、続けて全部走らせる。node tests/all.mjs [名前…]（名前を省くと全部。japan は外のサーバーを読むので、名前で頼んだ時だけ）
// 1 本が落ちても残りを走らせ、最後に一覧を出す。落ちた物が在れば 1 で終わる。
import { spawnSync } from "node:child_process";

/** 順＝軽い物から。build＝組み立てた頁が要る */
const ALL = ["maplibre", "themes", "data", "style", "relief", "film", "edit", "kit", "save", "gpu", "drop"], EXTRA = ["japan"], BUILT = new Set(["save"]);
const asked = process.argv.slice(2).flatMap(a => a.split(",")).filter(Boolean), unknown = asked.filter(n => !ALL.includes(n) && !EXTRA.includes(n));
if (unknown.length) { console.error(`unknown: ${unknown.join(", ")}（${[...ALL, ...EXTRA].join(" ")}）`); process.exit(2); }
const names = asked.length ? asked : ALL, root = new URL("..", import.meta.url).pathname;
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" }).status ?? 1;

if (run("node", ["tests/make-demo.mjs"])) process.exit(1);
if (names.some(n => BUILT.has(n)) && run("npx", ["vite", "build"])) process.exit(1);
const done = [];
for (const name of names) { console.log(`\n== ${name}`); const t = Date.now(), status = run("node", [`tests/${name}.mjs`]); done.push({ name, status, secs: Math.round((Date.now() - t) / 1000) }); }
console.log("\n== 結果"); for (const d of done) console.log(`${d.status ? "FAILED" : "ok    "} ${d.name.padEnd(9)} ${d.secs} s`);
process.exit(done.some(d => d.status) ? 1 : 0);
