// mercury 配信 Worker（apps/unmap-equaltiles/deploy-worker.js と同じ型）：静的アセット（dist/site）に COOP/COEP と noindex を刻んで返すだけの薄い皮。
// COOP/COEP＝crossOriginIsolated（SharedArrayBuffer）。dev（vite.config.js の crossOriginIsolation）と同じ条件。
// X-Robots-Tag: noindex＝検索に載せない（index.html の robots noindex と同じ・試作）。
export default {
	async fetch(req, env) {
		const url = new URL(req.url);
		if (url.pathname === "/mercury") return Response.redirect(url.origin + "/mercury/" + url.search + url.hash, 301);   // 裸パス＝正規の末尾スラッシュへ
		const res = await env.ASSETS.fetch(req);
		const h = new Headers(res.headers);
		h.set("Cross-Origin-Opener-Policy", "same-origin");
		h.set("Cross-Origin-Embedder-Policy", "credentialless");
		h.set("X-Content-Type-Options", "nosniff");
		h.set("Referrer-Policy", "strict-origin-when-cross-origin");
		h.set("X-Robots-Tag", "noindex, nofollow");
		// 部品（/assets/）は名前に中身の印が入る＝同じ名前の中身は変わらない
		if (res.status === 200 && url.pathname.startsWith("/mercury/assets/")) h.set("Cache-Control", "public, max-age=31536000, immutable");
		return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
	},
};
