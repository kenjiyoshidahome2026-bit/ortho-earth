import { defineConfig } from "vite";
import { resolve } from "node:path";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { crossOriginIsolation, noChunkOptimization, engineAliases, bootScreen } from "../../packages/globe/scripts/lib/vite-app.mjs";   // アプリ共通の決まり

// unmap-equaltiles＝unmap の EqualTiles 版（実験）。本番は www.ortho-earth.com/unmap-equaltiles/（リンクなし・noindex＝unmap と同じ扱い・wrangler.toml）。
// unmap と同じく servedAt を持たない＝globe-host の gather-apps に拾われない。エンジンはこの束に焼く（unmap と同じ）。出力は dist/site/unmap-equaltiles/。
const ROOT = resolve(import.meta.dirname, "../..");
const OUT = resolve(import.meta.dirname, "dist/site/unmap-equaltiles");

// 通信なしで開くための目録（offline.json・unmap の M4 と同じ）＝このビルドの全ファイル。app-pack.ts がこれを見て Cache "oj-pack-unmap-equaltiles" に詰め、
// 共有の Service Worker（public/sw.js＝packages/globe/scripts/lib/sw.js）が通信なしで返す。build＝ファイル名（content-hash 入り）の要約＝デプロイで変わる
function offlineManifest() {
	const walk = (dir, pre = "") => readdirSync(dir).flatMap(n => statSync(resolve(dir, n)).isDirectory() ? walk(resolve(dir, n), pre + n + "/") : [pre + n]);
	return {
		name: "unmap-equaltiles-offline-manifest", apply: "build",
		closeBundle() {
			const files = walk(OUT).filter(f => !/(\.map|\.DS_Store)$/.test(f) && !["offline.json", "sw.js", "index.html"].includes(f)).sort();
			const build = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 12);
			writeFileSync(resolve(OUT, "offline.json"), JSON.stringify({ build, base: "/unmap-equaltiles/", files }));
		},
	};
}

// 緯度の版（core の healpix.ts）：既定＝authalic（等積緯度・2026-12-11 裁定「今後は全て authalic」）。HPX_AUTHALIC=0 で geodetic（前の束）の版。
// 2026-12-17：既定が geodetic のままで、main の merge のたびに CI（deploy-engine.mjs）が HPX_AUTHALIC 無しで組み、手で出した authalic の頁を古い geodetic の束の頁へ戻していた。
// 版が束（index.json の lat）と違えば読み口が止める。worker の束にも同じ定数が入る
export default defineConfig(() => ({
	define: { __HPX_AUTHALIC__: JSON.stringify(process.env.HPX_AUTHALIC !== "0") },
	base: "/unmap-equaltiles/",
	server: { port: 5231, host: true, fs: { allow: [ROOT] } },
	// 試し焼きを家の中で見る（2026-12-10）：JTRIAL_DATA=http://127.0.0.1:8787 を付けて preview／dev すると /unmap-equaltiles/jtrial/ を手元の置き場へ回す（同じオリジン＝?tiles= の門を通る）
	...(process.env.JTRIAL_DATA ? { preview: { host: true, port: +(process.env.JTRIAL_PORT || 5232), proxy: { "/unmap-equaltiles/jtrial": { target: process.env.JTRIAL_DATA, rewrite: p => p.replace(/^\/unmap-equaltiles\/jtrial/, "") } } } } : {}),
	build: { outDir: OUT, emptyOutDir: true, rollupOptions: {
		input: { main: resolve(import.meta.dirname, "index.html") },
		...noChunkOptimization,
	} },
	resolve: { alias: engineAliases(ROOT) },
	worker: { format: "es", rolldownOptions: noChunkOptimization },
	plugins: [crossOriginIsolation(), bootScreen, offlineManifest()],
}));
