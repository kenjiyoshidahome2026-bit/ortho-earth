import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, noChunkOptimization, engineAliases, bootScreen, moduleUrlAsChunk } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// geihinkan＝迎賓館赤坂離宮（2026-12-23・Kenji「是非迎賓館を作ってみましょう」）。まだ配らない＝手元で見るだけ。
const ROOT = resolve(import.meta.dirname, "../..");

export default defineConfig(() => ({
	base: "/geihinkan/",
	server: { port: 5255, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/geihinkan"), emptyOutDir: true, rolldownOptions: noChunkOptimization },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), moduleUrlAsChunk, bootScreen],
}));
