// 公開の束を、手元の番地（同じオリジン）から読めるように中継する。
//   R2（r2.equaltiles.org）は手元の頁（127.0.0.1）からの読み取りを CORS で断る＝頁は /r2/… を読み、手元のサーバーが取りに行く
export const RELAY_AT = "/r2/";
const HEAD = RELAY_AT + "GIS/hpx/";
const PASS = ["content-type", "content-range", "accept-ranges", "etag", "last-modified", "cache-control"];

/** 取りに行く番地。ホストと GIS/hpx/ は決め打ち・道は名前（英数字と - _ .）を 1 つずつ確かめて組み直す・問いは束の版の印（t・v）だけ。合わなければ null */
export function relayUrl(url) {
	if (!url.pathname.startsWith(HEAD)) return null; const names = url.pathname.slice(HEAD.length).split("/"); if (!names.every(n => /^[\w-][\w.-]*$/.test(n))) return null;
	const marks = ["t", "v"].filter(k => url.searchParams.has(k)).map(k => `${k}=${encodeURIComponent(url.searchParams.get(k))}`);
	return `https://r2.equaltiles.org/GIS/hpx/${names.map(n => encodeURIComponent(n)).join("/")}${marks.length ? `?${marks.join("&")}` : ""}`;
}
/** /r2/GIS/hpx/… への頼みを R2 へ渡す。読むだけ（GET・HEAD） */
export async function relay(req, res, url, { fetchFn = fetch } = {}) {
	const end = (code, text) => { if (res.headersSent) return res.destroy(); res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); res.end(text); };
	const to = relayUrl(url); if (!to || (req.method !== "GET" && req.method !== "HEAD")) return end(403, "forbidden");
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
