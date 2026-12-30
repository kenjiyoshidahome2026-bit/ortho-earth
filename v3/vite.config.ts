import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";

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
// 天体の絵の中身の印：絵を差し替えたら、端末の控え（src/coarse.ts）が取り直す
const sky = join(import.meta.dirname, "public/sky"),
	pictures = Object.fromEntries(
		readdirSync(sky)
			.filter((f) => /\.(webp|png)$/.test(f))
			.map((f) => [
				f,
				createHash("sha256")
					.update(readFileSync(join(sky, f)))
					.digest("hex")
					.slice(0, 12),
			]),
	);
// base "./"＝どのパスに置いても動く。worker は ES モジュール（equaltiles・MLT の復号を中で読む）
export default defineConfig({
	base: "./",
	define: { __PICTURES__: JSON.stringify(pictures) },
	plugins: [offline],
	worker: { format: "es" },
	/* worker を自分の隣のファイルから作る部品は、開発の時も束ねない */ optimizeDeps: { exclude: ["geoedit", "geopbf"] },
	build: { target: "es2022", outDir: "dist" },
});
