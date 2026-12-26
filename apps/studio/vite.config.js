import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, engineAliases, noChunkOptimization } from "../../packages/globe/scripts/lib/vite-app.mjs";

// 手元だけで使う道具＝配信しない（wrangler.toml も servedAt も無い）。起動は server.mjs が vite を中に抱える（npm start）。
// 番地は等積緯度の版（建物の差し替えの束と同じ）
const ROOT = resolve(import.meta.dirname, "../..");
export default defineConfig({
	root: import.meta.dirname,
	envPrefix: "PUBLIC_",   // .env.local の鍵（API_KEY・VITE_API_KEY）を頁の束に入れない
	define: { __HPX_AUTHALIC__: "true", __ORTHO_ELLIPSOID__: '"WGS84"' },
	resolve: { alias: engineAliases(ROOT) },
	build: { outDir: "dist", target: "es2022", rolldownOptions: noChunkOptimization },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation()],
	server: { fs: { allow: [ROOT], deny: [".env", ".env.*", "**/*.pem"] } },
});
