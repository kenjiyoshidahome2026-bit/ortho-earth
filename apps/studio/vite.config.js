import { defineConfig } from "vite";
import { resolve } from "node:path";
import { crossOriginIsolation, engineAliases, noChunkOptimization, staticHeadersFile } from "../../packages/globe/scripts/lib/vite-app.mjs";

// 2 つの形がある。手元の版＝server.mjs が vite を中に抱える（npm start・全部の機能）。公開版＝vite build の出力（www.ortho-earth.com/studio/・wrangler.toml・サーバー無し＝読む・直す・3D Tiles まで・web.ts）。
// 番地は等積緯度の版（建物の差し替えの束と同じ）
const ROOT = resolve(import.meta.dirname, "../.."), SITE = resolve(import.meta.dirname, "dist/site");
export default defineConfig(({ command, isPreview }) => ({
	base: command === "build" || isPreview ? "/studio/" : "/",
	root: import.meta.dirname,
	envPrefix: "PUBLIC_",   // .env.local の鍵（API_KEY・VITE_API_KEY）を頁の束に入れない
	define: { __STUDIO_WEB__: JSON.stringify(command === "build"), __HPX_AUTHALIC__: "true", __ORTHO_ELLIPSOID__: '"WGS84"' },
	resolve: { alias: engineAliases(ROOT) },
	build: { outDir: resolve(SITE, "studio"), emptyOutDir: true, target: "es2022", rolldownOptions: noChunkOptimization },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), staticHeadersFile(SITE, { app: "studio", noindex: true, immutable: true })],
	server: { fs: { allow: [ROOT], deny: [".env", ".env.*", "**/*.pem"] } },
}));
