import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, staticHeadersFile, noChunkOptimization, engineAliases, bootScreen } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// moon＝月の EqualTiles（2026-12-21・Kenji「月を標高入りの HEALPix で作る」）。部品 @ortho-earth/moon の素朴なデモ（本番 www.ortho-earth.com/moon/・noindex）。
// 楕円体＝Moon（半径 1737.4 km の球・ellipsoid.ts）・緯度＝authalic（球では測地緯度と同じ）を組む時の定数で決める＝この頁は地球の束を読まない（読み口が止める）。
// 束の置き場＝R2（r2.equaltiles.org/GIS/hpx/moon-dem・moon-color）＝部品の既定。手元の焼きを見るなら createMoon の dem／color を指す
const ROOT = resolve(import.meta.dirname, "../..");

export default defineConfig({
	base: "/moon/",
	define: { __HPX_AUTHALIC__: "true", __ORTHO_ELLIPSOID__: JSON.stringify("Moon") },
	server: { port: 5240, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/moon"), emptyOutDir: true, rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html") }, ...noChunkOptimization } },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), staticHeadersFile(resolve(import.meta.dirname, "dist/site"), { app: "moon", noindex: true, immutable: true }), bootScreen],
});
