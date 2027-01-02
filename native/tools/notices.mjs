// 部品に入る Rust の部品の利用条件を、1 つの文にまとめる（MIT や BSD は、配る時に著作権の表示を付ける決まり）。
// node native/tools/notices.mjs [--check]   Cargo.lock を変えたら書き直す
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url)),
	cargo = (...a) => execFileSync("cargo", a, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
const used = new Set();
for (const [crate, target] of [
	["ortho-android", "aarch64-linux-android"],
	["ortho-ios", "aarch64-apple-ios"],
])
	for (const l of cargo("tree", "--locked", "-p", crate, "--target", target, "-e", "normal", "--prefix", "none", "--format", "{p}").split("\n")) {
		const [name, version] = l.split(" ");
		if (name && !name.startsWith("ortho-")) used.add(`${name} ${version.slice(1)}`);
	}
const texts = new Map(),
	all = JSON.parse(cargo("metadata", "--locked", "--format-version", "1")).packages.filter((p) => used.has(`${p.name} ${p.version}`));
for (const p of all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))) {
	const dir = dirname(p.manifest_path),
		files = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(un)?licen[sc]e|^copying|^notice|^copyright/i.test(f.name)).map((f) => f.name).sort();
	// 選べる時は MIT。無ければ、在る物を全部
	const mit = files.filter((f) => /mit/i.test(f)),
		pick = /\bMIT\b/.test(p.license ?? "") && mit.length ? mit : files,
		text = pick.map((f) => readFileSync(join(dir, f), "utf8").replace(/\r/g, "").trim()).join("\n\n") || `License: ${p.license}${p.authors.length ? `\nAuthors: ${p.authors.join(", ")}` : ""}`;
	texts.set(text, [...(texts.get(text) ?? []), `${p.name} ${p.version} (${p.license})${p.repository ? ` ${p.repository}` : ""}`]);
}
const line = "=".repeat(78),
	out = `Ortho Earth native core: third-party notices\n\n${[...texts].map(([t, who]) => `${line}\n${who.join("\n")}\n${line}\n\n${t}\n`).join("\n")}`,
	at = join(root, "NOTICES.txt");
if (!process.argv.includes("--check")) writeFileSync(at, out);
else if (readFileSync(at, "utf8") !== out) {
	console.log("NOTICES.txt is stale: run node native/tools/notices.mjs");
	process.exit(1);
}
