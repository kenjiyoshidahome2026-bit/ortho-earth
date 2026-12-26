import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, staticHeadersFile, noChunkOptimization, engineAliases, bootScreen } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// venus＝Venus の EqualTiles（2026-12-22・Kenji「月のような表示プログラムも作りましょう」）。部品 @ortho-earth/planet の素朴なデモ（月の apps/moon と同じ作り）。
// 楕円体＝VENUS（ellipsoid.ts）・緯度＝authalic を組む時の定数で決める＝この頁は他の天体の束を読まない（読み口が止める）。
// 束の置き場＝R2（r2.equaltiles.org/GIS/hpx/venus-dem・venus-color）＝部品の既定。?dem=・?color= で手元の焼きを指せる
const ROOT = resolve(import.meta.dirname, "../..");

export default defineConfig({
	base: "/venus/",
	define: { __HPX_AUTHALIC__: "true", __ORTHO_ELLIPSOID__: JSON.stringify("VENUS") },
	server: { port: 5252, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/venus"), emptyOutDir: true, rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html") }, ...noChunkOptimization } },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), staticHeadersFile(resolve(import.meta.dirname, "dist/site"), { app: "venus", noindex: true, immutable: true }), bootScreen],
});
