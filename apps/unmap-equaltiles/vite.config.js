import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, noChunkOptimization, engineAliases, bootScreen } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// unmap-equaltiles＝unmap の EqualTiles 版（実験）。本番は www.ortho-earth.com/unmap-equaltiles/（リンクなし・noindex＝unmap と同じ扱い・wrangler.toml）。
// unmap と同じく servedAt を持たない＝globe-host の gather-apps に拾われない。エンジンはこの束に焼く（unmap と同じ）。出力は dist/site/unmap-equaltiles/。
const ROOT = resolve(import.meta.dirname, "../..");
const OUT = resolve(import.meta.dirname, "dist/site/unmap-equaltiles");

export default defineConfig(() => ({
	base: "/unmap-equaltiles/",
	server: { port: 5231, host: true, fs: { allow: [ROOT] } },
	build: { outDir: OUT, emptyOutDir: true, rollupOptions: {
		input: { main: resolve(import.meta.dirname, "index.html") },
		...noChunkOptimization,
	} },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), bootScreen],
}));
