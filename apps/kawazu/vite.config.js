import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, noChunkOptimization, engineAliases, bootScreen, moduleUrlAsChunk } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// kawazu＝河津七滝ループ橋（2026-12-23・Kenji「せっかく仕様が決まったので、河津七滝ループ橋を立体的に作りませんか？」）。まだ配らない＝手元で見るだけ。
// 共有エンジン（sharedEngine）は使わない＝番地の計算（healpix）の緯度の版が束に合わせて authalic で、エンジンの版と違う＝この束に焼く（unmap と同じ）。
// 束＝bake-out/hpx/kawazu-surfels/（git に入れない・作り方は README）。緯度の版は束に合わせて authalic。
const ROOT = resolve(import.meta.dirname, "../..");

export default defineConfig(({ command }) => ({
	base: "/kawazu/",
	define: { __HPX_AUTHALIC__: "true", __SURFELS__: JSON.stringify(command === "serve" ? "/kawazu/@fs" + resolve(ROOT, "bake-out/hpx/kawazu-surfels") + "/" : "") },
	server: { port: 5253, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/kawazu"), emptyOutDir: true, rolldownOptions: noChunkOptimization },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), moduleUrlAsChunk, bootScreen],
}));
