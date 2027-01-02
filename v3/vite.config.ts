import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { settings } from "./part/vite.mjs";

// 通信なしで開くための目録 offline.json＝組み立てた全部のファイル（save/pack.ts が端末へ写す）。build＝中身の印
const offline = {
	name: "offline-list",
	apply: "build",
	writeBundle({ dir }) {
		const files = readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((f) => f.isFile())
			.map((f) =>
				join(f.parentPath, f.name)
					.slice(dir.length + 1)
					.replaceAll("\\", "/"),
			)
			.filter(
				(f) =>
					!/^(demo\/|pages\/|sw\.js$|offline\.json$|index\.html$|_headers$|share-card\.jpg$|apple-touch-icon\.png$)|\.map$/.test(
						f,
					),
			)
			.sort();
		const sum = createHash("sha256");
		for (const f of [...files, "index.html"]) sum.update(f).update(readFileSync(join(dir, f)));
		writeFileSync(join(dir, "offline.json"), JSON.stringify({ build: sum.digest("hex").slice(0, 12), files }));
	},
};
// シェーダーの中の説明（//…）を、配る物から外す。文字列の中なので、圧縮では消えない（起動の gzip で約 6 kB）
const quietShaders = {
	name: "quiet-shaders",
	enforce: "pre" as const,
	transform: (code: string, id: string) =>
		/\/src\/shaders\.ts(\?|$)/.test(id) ? { code: code.replace(/[ \t]*\/\/[^\n`]*/g, ""), map: null } : undefined,
};
// base "./"＝どのパスに置いても動く。worker は ES モジュール（equaltiles・MLT の復号を中で読む）
// --mode pages＝pages/ の頁（<名前>.html → /v3/<名前>）。V3 自身と別に組み立てる：一緒にすると、分け合うために部品が細かく割れて、V3 の起動に読む量が増える。頁どうしは本体を分け合う
export default defineConfig(({ mode, command }) => {
	const pages = command === "build" && mode === "pages";
	return {
		base: "./",
		...settings(""),
		plugins: pages ? [quietShaders] : [quietShaders, offline],
		build: {
			target: "es2022",
			outDir: "dist",
			...(pages && {
				emptyOutDir: false,
				copyPublicDir: false,
				rollupOptions: {
					input: readdirSync(import.meta.dirname).filter((f) => f.endsWith(".html") && f !== "index.html"),
				},
			}),
		},
	};
});
