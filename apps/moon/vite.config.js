import { defineConfig } from "vite";
import { resolve } from "node:path";
import { createReadStream, statSync } from "node:fs";
import { crossOriginIsolation, noChunkOptimization, engineAliases, bootScreen } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// moon＝月の EqualTiles（2026-12-21・Kenji「月を標高入りの HEALPix で作る」）。試作＝まだどこにも出さない。
// 楕円体＝Moon（半径 1737.4 km の球・ellipsoid.ts）・緯度＝authalic（球では測地緯度と同じ）を組む時の定数で決める＝この頁は地球の束を読まない（読み口が止める）。
// 束の置き場＝?data=<URL>（index.json と face{f}.pmtiles を持つ moon-hpxd-pm／moon-color-pm の親）。dev では MOON_DATA（手元のディレクトリ）を /local/moon/ に出す
//   例：MOON_DATA=~/Downloads/moon-data/out npm run dev -w moon → http://localhost:5240/moon/
const ROOT = resolve(import.meta.dirname, "../..");

// /local/moon/<path> を MOON_DATA から返す（PMTiles の範囲要求＝Range に答える）
function localData() {
	const dir = process.env.MOON_DATA && resolve(process.env.MOON_DATA.replace(/^~(?=\/)/, process.env.HOME || "~"));
	return {
		name: "moon-local-data", apply: "serve",
		configureServer(server) {
			if (!dir) return;
			server.middlewares.use("/local/moon/", (req, res, next) => {
				const rel = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
				if (rel.includes("..")) return next();
				const file = resolve(dir, rel);
				let st; try { st = statSync(file); } catch { return next(); }
				if (!st.isFile()) return next();
				const type = file.endsWith(".json") ? "application/json" : "application/octet-stream";
				const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
				res.setHeader("Accept-Ranges", "bytes"); res.setHeader("Content-Type", type); res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
				if (m) {
					const a = +m[1], b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
					res.statusCode = 206; res.setHeader("Content-Range", `bytes ${a}-${b}/${st.size}`); res.setHeader("Content-Length", b - a + 1);
					createReadStream(file, { start: a, end: b }).pipe(res);
				} else { res.setHeader("Content-Length", st.size); createReadStream(file).pipe(res); }
			});
		},
	};
}

export default defineConfig({
	base: "/moon/",
	define: { __HPX_AUTHALIC__: "true", __ORTHO_ELLIPSOID__: JSON.stringify("Moon") },
	server: { port: 5240, fs: { allow: [ROOT] } },
	build: { outDir: resolve(import.meta.dirname, "dist/site/moon"), emptyOutDir: true, rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html") }, ...noChunkOptimization } },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), localData(), bootScreen],
});
