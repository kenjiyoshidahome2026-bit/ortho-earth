// npm に出す物を npm/ に組み立てる：node tools/npm.mjs（先に npm ci）。出す時は、その中で npm publish --access public。
// repo の中では exports が .ts を直に指す。npm では .js と .d.ts にする（node_modules の中の .ts は、道具によっては読めない）。並びは v3/ と同じ＝part/vite.mjs がそのまま動く。
// Cesium の口（./cesium）は入れない：下の地図を差し替えるのに "@ortho-earth/globe" という名前を使うので、V2 を入れた人の物とぶつかる。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { SHIPPED } from "../part/vite.mjs";

const NAME = "@ortho-earth/v3",
	LEFT_OUT = ["./cesium"],
	ROOT = join(import.meta.dirname, ".."),
	OUT = join(ROOT, "npm"),
	pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")),
	entries = Object.entries(pkg.exports).filter(([k]) => !LEFT_OUT.includes(k)),
	js = (path) => path.replace(/\.ts$/, ".js"),
	walk = (dir) =>
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((f) => f.isFile())
			.map((f) => join(f.parentPath, f.name));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
// 入口と、文字列で指す worker から辿れる物だけを .js と .d.ts にする
const sources = walk(ROOT).filter(
		(f) => /\.ts$/.test(f) && !/^(node_modules|dist|npm|cesium|tests|pages|cloud-server)\//.test(relative(ROOT, f)),
	),
	workers = new Set(
		sources.flatMap((f) =>
			[...readFileSync(f, "utf8").matchAll(/new URL\("(\.[^"]+\.ts)", import\.meta\.url\)/g)].map((m) => join(dirname(f), m[1])),
		),
	),
	config = join(OUT, "tsconfig.json");
writeFileSync(
	config,
	JSON.stringify({
		extends: "../tsconfig.json",
		compilerOptions: { noEmit: false, declaration: true, rewriteRelativeImportExtensions: true, rootDir: "..", outDir: "." },
		include: [],
		files: [
			...entries.map(([, p]) => join(ROOT, p)).filter((p) => p.endsWith(".ts")),
			...workers,
			...sources.filter((f) => f.endsWith(".d.ts")),
		],
	}),
);
execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", config], { stdio: "inherit" });
rmSync(config);
// tsc は文字列（worker の URL）と .d.ts の中の拡張子を直さない
const used = new Set(),
	css = new Set();
for (const f of walk(OUT)) {
	const text = readFileSync(f, "utf8")
		.replace(/(new URL\(")(\.[^"]+)\.ts(", import\.meta\.url\))/g, "$1$2.js$3")
		.replace(/((?:from|import\(|import) ?")(\.[^"]+?)(?<!\.d)\.ts"/g, '$1$2.js"');
	writeFileSync(f, text);
	for (const m of text.matchAll(/(?:from|import\(|import)\s*"([^"]+)"/g)) {
		if (!m[1].startsWith("."))
			used.add(
				m[1]
					.split("/")
					.slice(0, m[1].startsWith("@") ? 2 : 1)
					.join("/"),
			);
		else if (m[1].endsWith(".css")) css.add(join(dirname(f), m[1]));
	}
}
for (const f of css) cpSync(join(ROOT, relative(OUT, f)), f);
cpSync(join(ROOT, "part/vite.mjs"), join(OUT, "part/vite.mjs"));
for (const p of SHIPPED) cpSync(join(ROOT, "public", p), join(OUT, "public", p), { recursive: true });
cpSync(join(ROOT, "../LICENSE"), join(OUT, "LICENSE"));
cpSync(join(ROOT, "part/README.md"), join(OUT, "README.md"));
const lost = [...used].filter((n) => !pkg.dependencies[n] && !n.startsWith("node:"));
if (lost.length) throw new Error(`not in dependencies: ${lost.join(" ")}`);
const { version, description, license, type, dependencies } = pkg;
writeFileSync(
	join(OUT, "package.json"),
	JSON.stringify(
		{
			name: NAME,
			version,
			description,
			license,
			type,
			keywords: ["globe", "map", "3d", "webgpu", "equaltiles", "healpix", "gis", "maplibre", "ortho-earth"],
			homepage: "https://www.ortho-earth.com/v3/",
			repository: { type: "git", url: "git+https://github.com/kenjiyoshidahome2026-bit/ortho-earth.git", directory: "v3" },
			engines: { node: ">=20.19" },
			exports: Object.fromEntries(
				entries.map(([k, p]) => [k, p.endsWith(".ts") ? { types: p.replace(/\.ts$/, ".d.ts"), default: js(p) } : p]),
			),
			dependencies: Object.fromEntries(Object.entries(dependencies).filter(([n]) => used.has(n))),
		},
		null,
		"\t",
	) + "\n",
);
console.log(`${NAME}@${version} → ${relative(process.cwd(), OUT) || "."}（${walk(OUT).length} files）`);
