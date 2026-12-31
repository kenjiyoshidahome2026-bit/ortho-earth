// ほかの頁の vite.config に入れる：plugins: [v3Part()]。npm の "@ortho-earth/v3/vite" も、このファイル。repo の中から使う時は、先に `npm ci --prefix v3` が要る（V3 の依存は v3/node_modules に在る）。
// すること：(1)"ortho-earth-v3" と "ortho-earth-v3/<名前>" を v3 の中のファイルへ（package.json の exports が一覧）
// (2) V3 が頁と一緒に配る物（public/ の空の絵・粗い世界・言葉の表）を、開発の時は配り、組み立てる時は <base>v3/ へ写す (3) worker などの決まりを揃える
import { createHash } from "node:crypto";
import { createReadStream, cpSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, ".."),
	PUBLIC = join(ROOT, "public"),
	PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")),
	/** repo の中では "ortho-earth-v3"、npm では "@ortho-earth/v3" */ NAME = PACKAGE.name;
/** public/ の中の、頁と一緒に配る物（試しの束と、V3 自身の頁だけの物は除く） */
export const SHIPPED = ["sky", "world", "japan", "words", "kit.json"];
const TYPE = { ".json": "application/json", ".webp": "image/webp", ".png": "image/png" };
/** 天体の絵の中身の印：絵を差し替えたら、端末の控え（src/coarse.ts）が取り直す */
export const pictures = () =>
	Object.fromEntries(
		readdirSync(join(PUBLIC, "sky"))
			.filter((f) => /\.(webp|png)$/.test(f))
			.map((f) => [
				f,
				createHash("sha256")
					.update(readFileSync(join(PUBLIC, "sky", f)))
					.digest("hex")
					.slice(0, 12),
			]),
	);
/** V3 を組み立てる時の決まり（V3 自身の頁も同じ物を使う）。home＝配る物の置き場 */
export const settings = (home) => ({
	define: { __PICTURES__: JSON.stringify(pictures()), __V3_HOME__: JSON.stringify(home) },
	worker: { format: "es" },
	/* worker を自分の隣のファイルから作る部品は、開発の時も束ねない */ optimizeDeps: {
		exclude: [NAME, "geoedit", "geopbf", "@ortho-earth/cesium", "@ortho-earth/globe"],
	},
});
/** Cesium の口を使う頁の optimizeDeps.include（CommonJS の部品が入っている） */
export const CESIUM = ["core", "engine", "widgets"].map((n) => `@ortho-earth/cesium > @cesium/${n}`).concat("@ortho-earth/cesium > lerc");
export function v3Part() {
	let out = "",
		prefix = "/v3/";
	return {
		name: NAME,
		enforce: "pre",
		config(c, { command }) {
			if (PACKAGE.private && !existsSync(join(ROOT, "node_modules/equaltiles")))
				throw new Error("ortho-earth-v3: run `npm ci --prefix v3` first");
			const base = c.base ?? "/";
			return {
				...settings((base === "" || base === "./" ? "" : base) + "v3/"),
				build: { target: "es2022" },
				...(command === "serve" && { server: { fs: { allow: [resolve(c.root ?? "."), ROOT] } } }),
			};
		},
		configResolved(c) {
			out = resolve(c.root, c.build.outDir);
			prefix = (c.base.startsWith("/") ? c.base : "/") + "v3/";
		},
		resolveId(id) {
			if (id !== NAME && !id.startsWith(NAME + "/")) return null;
			const e = PACKAGE.exports["." + id.slice(NAME.length)],
				to = e?.default ?? e;
			if (!to) throw new Error(`${id} is not in the exports of ${NAME}`);
			return join(ROOT, to);
		},
		configureServer(server) {
			server.middlewares.use((q, r, next) => {
				const path = decodeURIComponent(new URL(q.originalUrl ?? q.url, "http://a").pathname);
				if (!path.startsWith(prefix)) return next();
				const rel = path.slice(prefix.length),
					file = resolve(PUBLIC, rel);
				if (!SHIPPED.includes(rel.split("/")[0]) || !file.startsWith(PUBLIC + sep) || !existsSync(file) || !statSync(file).isFile())
					return next();
				const size = statSync(file).size,
					want = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? ""),
					from = want ? +want[1] : 0,
					to = want?.[2] ? Math.min(+want[2], size - 1) : size - 1;
				if (from > to) return void r.writeHead(416).end();
				r.writeHead(want ? 206 : 200, {
					"content-type": TYPE[extname(file)] ?? "application/octet-stream",
					"content-length": to - from + 1,
					"accept-ranges": "bytes",
					...(want && { "content-range": `bytes ${from}-${to}/${size}` }),
				});
				createReadStream(file, { start: from, end: to }).pipe(r);
			});
		},
		writeBundle() {
			for (const p of SHIPPED) cpSync(join(PUBLIC, p), join(out, "v3", p), { recursive: true });
		},
	};
}
