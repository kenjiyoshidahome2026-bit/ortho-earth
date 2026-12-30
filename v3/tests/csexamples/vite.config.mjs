// Cesium の公式例を V3 で開く器。頁の組み立てと素材は V2 の門（packages/globe/tests/csexamples）の物を使い、"cesium" だけを V3 の口に替える。
// 使い方（要る物：リポジトリの根の npm ci・例の取り置き）：
//   npx vite --config tests/csexamples/vite.config.mjs --port 5461 --strictPort
//   CHROME=/opt/pw-browsers/chromium node ../packages/globe/tests/csexamples/run.mjs --base http://localhost:5461 --out <置き場>
import { join, resolve } from "node:path";
import { defineConfig } from "vite";
import v2 from "../../../packages/globe/tests/csexamples/vite.config.mjs";
import { CESIUM, settings } from "../../part/vite.mjs";

const ROOT = resolve(import.meta.dirname, "../.."),
	pages = v2.plugins.flat().find((p) => p?.name === "csexamples-serve"),
	own = settings("/");
export default defineConfig({
	...own,
	optimizeDeps: { ...own.optimizeDeps, include: CESIUM },
	root: ROOT,
	cacheDir: join(ROOT, process.env.VITE_CACHE ?? "node_modules/.vite-csexamples"),
	server: { hmr: false, fs: { allow: [resolve(ROOT, "..")] } },
	plugins: [
		{
			name: "v3-cesium",
			enforce: "pre",
			configureServer(server) {
				server.middlewares.use((q, _, next) => {
					if (q.url.split("?")[0] === "/cs/ortho/cesium.js") q.url = "/tests/csexamples/entry.js";
					next();
				});
			},
		},
		pages,
	],
});
