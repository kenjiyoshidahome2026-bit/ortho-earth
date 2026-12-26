// 公開の束を、手元の番地（同じオリジン）から読めるように中継する。
//   R2（r2.equaltiles.org）は手元の頁（127.0.0.1）からの読み取りを CORS で断る＝頁は /r2/… を読み、手元のサーバーが取りに行く
export const RELAY_FROM = "https://r2.equaltiles.org/", RELAY_AT = "/r2/";
const PASS = ["content-type", "content-range", "accept-ranges", "etag", "last-modified", "cache-control"];

/** /r2/GIS/hpx/… への頼みを from へ渡す。読むだけ（GET・HEAD）・GIS/hpx/ の下だけ */
export async function relay(req, res, url, { from = RELAY_FROM, fetchFn = fetch } = {}) {
	const end = (code, text) => { if (res.headersSent) return res.destroy(); res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); res.end(text); };
	const to = new URL(url.pathname.slice(RELAY_AT.length) + url.search, from);
	if ((req.method !== "GET" && req.method !== "HEAD") || !to.href.startsWith(new URL("GIS/hpx/", from).href)) return end(403, "forbidden");
	const stop = new AbortController(); res.on("close", () => stop.abort());   // 頁が読むのをやめたら、取りに行くのもやめる
	try {
		const r = await fetchFn(to, { method: req.method, headers: { "Accept-Encoding": "identity", ...(req.headers.range ? { Range: req.headers.range } : {}) }, signal: stop.signal });
		const h = { "X-Content-Type-Options": "nosniff" }; for (const k of PASS) if (r.headers.has(k)) h[k] = r.headers.get(k);
		if (!r.headers.has("content-encoding") && r.headers.has("content-length")) h["content-length"] = r.headers.get("content-length");   // 解かれた中身とは長さが合わない
		res.writeHead(r.status, h);
		if (r.body && req.method === "GET") for await (const c of r.body) { if (!res.write(c)) await new Promise(ok => { res.once("drain", ok); res.once("close", ok); }); }
		res.end();
	} catch (e) { if (!stop.signal.aborted) end(502, `R2 に届かない：${e.cause?.message ?? e.message}`); }
}
