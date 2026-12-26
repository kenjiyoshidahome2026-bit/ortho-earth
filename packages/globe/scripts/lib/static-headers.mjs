// 静的アセットだけで配る頁の _headers と _redirects を配信ディレクトリ（dist/site）の直下に書く（2026-12-26・vite-app.mjs の staticHeadersFile の中身）。
// 静的アセットの配信は Workers の件数に数えない（script を通すと 1 ファイル 1 件）。依存は node だけ＝vite を持たない配信口も呼べる。
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const COMMON = ["Cross-Origin-Opener-Policy: same-origin", "Cross-Origin-Embedder-Policy: credentialless", "X-Content-Type-Options: nosniff", "Referrer-Policy: strict-origin-when-cross-origin"];
/** app＝道の頭（"moon"・"japan/census2020"・null＝裸の道の転送なし）・noindex＝X-Robots-Tag・immutable＝/<app>/assets/ を 1 年（404 にも付く＝使う頁は wrangler.toml の main に miss-worker.js を置く）
 *  rules＝足す決まり [[道の型, ["名前: 値"…]]…]・redirects＝足す転送 [[元, 先, 番号]…]（先に書いた物が勝つ・query は Cloudflare が運ぶ） */
export function writeStaticHeaders(dir, { app = null, noindex = false, immutable = false, rules = [], redirects = [] } = {}) {
	mkdirSync(dir, { recursive: true });
	const all = [["/*", [...COMMON, ...(noindex ? ["X-Robots-Tag: noindex, nofollow"] : [])]], ...(immutable ? [[`/${app}/assets/*`, ["Cache-Control: public, max-age=31536000, immutable"]]] : []), ...rules];
	writeFileSync(resolve(dir, "_headers"), all.map(([path, hs]) => path + "\n" + hs.map(h => "  " + h + "\n").join("")).join(""));
	const rs = [...redirects, ...(app ? [[`/${app}`, `/${app}/`, 301]] : [])];
	if (rs.length) writeFileSync(resolve(dir, "_redirects"), rs.map(r => r.join(" ") + "\n").join(""));
}
