// 無いファイルだけを受ける Worker（2026-12-26）。在るファイルは静的アセットがそのまま配り、ここを通らない＝件数に数えない（wrangler.toml に run_worker_first を書かない）。
// 要る訳＝_headers の決まりは 404 にも付く。/<app>/assets/* の「1 年 immutable」が 404 に付くと、配布の途中で新しい部品がまだ無い拠点に当たった
// 閲覧者が、その 404 を 1 年握って頁が開かなくなる。ここで no-store の 404 を返す。
export default {
	fetch: () => new Response("Not found", { status: 404, headers: {
		"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
		"Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless",
		"X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin",
	} }),
};
