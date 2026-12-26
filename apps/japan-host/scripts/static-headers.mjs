// 配信口 /japan/ の _headers と _redirects（script なしの静的配信・2026-12-26）。npm run build・build:prod の最後に走る（build:prod は lib/ を写した後）
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { writeStaticHeaders } from "../../../packages/globe/scripts/lib/static-headers.mjs";
const SITE = resolve(import.meta.dirname, "../dist/site"), LIB = resolve(SITE, "japan/lib");
// lib/*.d.ts＝拡張子 .ts をアセット配信が video/mp2t（MPEG-TS）と推定する＝型定義は text/plain で返す（2026-09-10・CDN 配信開始時に実測）
const dts = existsSync(LIB) ? readdirSync(LIB, { recursive: true }).map(String).filter(f => f.endsWith(".d.ts")).sort() : [];
// 旧 URL の転送。query は運ばれる・hash はブラウザが持ち越す。/japan/earth・quakes・sats＝地域の申告を持たない頁は globe の家へ（2026-09-24）・.html 付きの旧形も受ける。/ortho-japan/…＝初日だけの旧 URL
const moved = [["earth", "/globe/"], ["quakes", "/globe/quakes/"], ["sats", "/globe/sats"]].flatMap(([n, to]) => [[`/japan/${n}`, to, 301], [`/japan/${n}.html`, to, 301]]);
writeStaticHeaders(SITE, {
	app: "japan",
	rules: [
		...dts.map(f => [`/japan/lib/${f}`, ["Content-Type: text/plain; charset=utf-8"]]),
		// エディタ（ログイン・公開台帳・自分のファイルの操作がある頁）は他サイトの iframe に載せない＝クリックジャッキング封じ（2026-10-24 監査）。/japan/ 本体は公開台帳の地図の埋め込みを残すため付けない
		["/japan/geoedit*", ["Content-Security-Policy: frame-ancestors 'self'"]],
	],
	redirects: [["/", "/japan/", 302], ...moved, ["/ortho-japan", "/japan/", 301], ["/ortho-japan/*", "/japan/:splat", 301]],
});
