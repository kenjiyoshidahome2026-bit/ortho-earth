import { defineConfig } from "vite";
import { resolve } from "node:path";
import { sharedEngine } from "../../packages/globe/scripts/lib/shared-engine.mjs";
import { crossOriginIsolation, noChunkOptimization, asyncMainCss, engineAliases, bootScreen, moduleUrlAsChunk } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり（2026-10-03）

// pointcloud＝/japan/pointcloud。2026-10-24 に ortho-japan の頁から 1 つのアプリへ（本人「全アプリが横並びで生成される方が綺麗」→「それでやりますか！」・apps/hex と同じ形）。
// 自前の Worker は持たない＝出力 dist/site/japan/ を japan-host の build（packages/globe/scripts/lib/gather-apps.mjs＝package.json の servedAt で拾う）が集めて /japan/ の Worker が配る（URL は変わらない）。
// エンジン・地域の殻（@ortho-earth/regions/app）は共有エンジン（/globe/engine/<版>/）を URL で読む＝build の時だけ（dev はソース直）。
// 日本の実行時アセット（plateau-sets.json 等）は殻の既定（packages/jp/assets＝本番はエンジンの assets/）＝この頁は持たない。
const ROOT = resolve(import.meta.dirname, "../..");

export default defineConfig(() => ({
	base: "/japan/",
	server: { port: 5224, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/japan"), emptyOutDir: true, rollupOptions: { input: { pointcloud: resolve(import.meta.dirname, "pointcloud.html") }, ...noChunkOptimization } },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	// 広域の円盤の束（EqualTiles・等積緯度）を読む @ortho-earth/splat/surfel-tiles は HEALPix の式を自分の束に持つ（2026-12-24）＝エンジンの healpix は
	//   測地緯度の版で組まれていて、この束（lat "authalic"）を読めない。版はプロセスに 1 つ（組む時の __HPX_AUTHALIC__）なので頁の側に等積緯度の写しを持つ。
	//   楕円体の選び（ellipsoid.ts の状態）はエンジンと別になるが、WGS84 と GRS80 の差は地上 0.07 mm 以下（ellipsoid-grs80）
	define: { __HPX_AUTHALIC__: "true" },
	plugins: [crossOriginIsolation(), sharedEngine({ allow: ["packages/ortho-core/src/healpix.ts", "packages/ortho-core/src/ellipsoid.ts"] }), moduleUrlAsChunk, asyncMainCss, bootScreen],   // moduleUrlAsChunk＝@ortho-earth/splat の描き手（new URL("./splat-draw.js")）を chunk に（apps/splat と同じ）
}));
