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
				(f) => !/^(demo\/|sw\.js$|offline\.json$|index\.html$|_headers$|share-card\.jpg$|apple-touch-icon\.png$)|\.map$/.test(f),
			)
			.sort();
		const sum = createHash("sha256");
		for (const f of [...files, "index.html"]) sum.update(f).update(readFileSync(join(dir, f)));
		writeFileSync(join(dir, "offline.json"), JSON.stringify({ build: sum.digest("hex").slice(0, 12), files }));
	},
};
// base "./"＝どのパスに置いても動く。worker は ES モジュール（equaltiles・MLT の復号を中で読む）
export default defineConfig({
	base: "./",
	...settings(""),
	plugins: [offline],
	build: { target: "es2022", outDir: "dist" },
});
