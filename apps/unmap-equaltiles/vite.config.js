import { defineConfig } from "vite";
import { resolve } from "node:path";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

// 頁の見出し（2026-12-26）：以前は deploy-worker.js（Worker の script）が全応答に付けていた。script を通すと 1 要求ごとに Workers の要求数に数えられ、
//   Free の 1 日 10 万を使い切ると頁ごと 1027 で止まった（2026-12-26 01:00 JST）。静的アセットだけなら数えられない＝見出しは _headers で付ける
//   （置き場はアセットの根＝dist/site/_headers）。裸の /unmap-equaltiles → /unmap-equaltiles/ は assets の html_handling（auto-trailing-slash）がやる
function staticHeaders() {
	return {
		name: "unmap-equaltiles-static-headers", apply: "build",
		closeBundle() {
			writeFileSync(resolve(OUT, "../_headers"), [
				"/unmap-equaltiles/*",
				"  Cross-Origin-Opener-Policy: same-origin",
				"  Cross-Origin-Embedder-Policy: credentialless",
				"  X-Content-Type-Options: nosniff",
				"  Referrer-Policy: strict-origin-when-cross-origin",
				"  X-Robots-Tag: noindex, nofollow",
				"/unmap-equaltiles/assets/*",
				"  Cache-Control: public, max-age=31536000, immutable",
				"",
			].join("\n"));
		},
	};
}

// 起動に要る部品を HTML から先に頼む（2026-12-18）。初めて開く時、部品（JS）は読む側が読み終わるたびに次の段を頼む＝本番の実測（東村山 75°・M1）で、
//   タイルを作る worker の部品が揃うのが開いて 5.8 秒後・基図の最初の要求もその時だった（1 段＝1 往復 約 0.19 秒が 20 段あまり）。
//   起動で実際に読まれる 137 本・2.6 MB（ruler/measure/startset.mjs で録った）の「他から静的に読まれない物」を種にし、静的 import をたどった全部を modulepreload に並べる
//   ＝最初の 1 段で全部頼む。worker の中の読み込みは HTTP の控えから出る（/assets/ は名前に中身の印が入る＝deploy-worker.js が「変わらない」と返す）。
//   種は名前の頭（印の前）。一致が無い種は組む時に知らせる（部品の名前が変わった＝先読みが抜けるだけで、動きは変わらない）
const PRELOAD_SEEDS = ["i18n", "save-run", "globe", "worker", "hpx-local", "healpix-vt-flow", "vtops", "sceneworker", "tileworker", "renderworker", "gint", "pbf", "pmtiles-src", "esm", "hpxground-serve", "hpxbuild", "backend", "mlt", "relief-worker", "search", "pick", "app-pack", "hud"];
function preloadStartup() {
	return {
		name: "unmap-equaltiles-preload-startup", apply: "build",
		closeBundle() {
			const dir = resolve(OUT, "assets"), all = readdirSync(dir).filter(f => f.endsWith(".js"));
			const stem = f => f.replace(/-[A-Za-z0-9_-]{8}\.js$/, "");
			const deps = f => [...readFileSync(resolve(dir, f), "utf8").matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)].map(m => m[1]).filter(d => all.includes(d));
			const want = new Set(), todo = [];
			for (const s of PRELOAD_SEEDS) { const fs = all.filter(f => stem(f) === s); if (!fs.length) console.warn(`[preload] no chunk named ${s}-*.js`); todo.push(...fs); }
			while (todo.length) { const f = todo.pop(); if (want.has(f)) continue; want.add(f); todo.push(...deps(f)); }
			const html = resolve(OUT, "index.html"), src = readFileSync(html, "utf8");
			const had = new Set([...src.matchAll(/assets\/([^"']+\.js)/g)].map(m => m[1]));
			const links = [...want].filter(f => !had.has(f)).sort().map(f => `<link rel="modulepreload" crossorigin href="/unmap-equaltiles/assets/${f}">`).join("\n");
			writeFileSync(html, src.replace("</head>", links + "\n</head>"));
			console.log(`[preload] ${want.size} chunks for start-up`);
		},
	};
}

// 緯度の版（core の healpix.ts）：既定＝authalic（等積緯度・2026-12-11 裁定「今後は全て authalic」）。HPX_AUTHALIC=0 で geodetic（前の束）の版。
// 2026-12-17：既定が geodetic のままで、main の merge のたびに CI（deploy-engine.mjs）が HPX_AUTHALIC 無しで組み、手で出した authalic の頁を古い geodetic の束の頁へ戻していた。
// 版が束（index.json の lat）と違えば読み口が止める。worker の束にも同じ定数が入る
export default defineConfig(() => ({
	// 地図の楕円体（core の ellipsoid.ts）：既定 WGS84・ORTHO_ELLIPSOID=GRS80 で GRS80（2026-12-20・束はどちらで読んでも同じ＝差 0.07 mm）
	define: { __HPX_AUTHALIC__: JSON.stringify(process.env.HPX_AUTHALIC !== "0"), __ORTHO_ELLIPSOID__: JSON.stringify(process.env.ORTHO_ELLIPSOID || "WGS84") },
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
	plugins: [crossOriginIsolation(), bootScreen, preloadStartup(), offlineManifest(), staticHeaders()],
}));
