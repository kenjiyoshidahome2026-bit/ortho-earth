import { keyMatches } from './proxy.ts';
import type { CfCacheStorage, Env, ExecutionContext, R2Bucket, R2Object, R2ObjectBody, R2UploadedPart } from './types.ts';

// 中身のハッシュ（8 桁以上の 16 進）を名前に持つ共有データ（GIS/shared/…・uploader の「共有データ」ボタンが上げる）は
// 中身が変わればキーが変わる＝ブラウザに 1 年持たせてよい（2026-09-30・縮小計画 項目6b。他のキーは従来どおり max-age=60）
const IMMUTABLE = /^GIS\/shared\/.+\.[0-9a-f]{8,}\.[a-z0-9]+$/;
// 一覧（prefix/）は R2 の list を全頁なぞる＝誰でも叩けるので頁数に上限を置き、エッジに 60 秒持たせる（2026-10-24）
const MAX_LIST_PAGES = 10;
const LIST_CACHE = "public, max-age=0, s-maxage=60";
// 版つきの URL の Range をエッジに置く上限（1 区間）と持たせ方（版が URL に入っている＝中身は変わらない）
const RANGE_CACHE_MAX = 4 * 1024 * 1024, RANGE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Range ヘッダ（bytes=a-b／a-／-n の 1 区間だけ）→ R2 の {offset, length}。無い・読めない＝null（全体を返す）・範囲の外＝false（416） */
// 置いた時の縮め方。昔の put は X-Content-Encoding が無い時に null をそのまま R2 へ渡していて、R2 はそれを文字列 "null" で持つ（本番の zip で確認 2026-11-27）
//   ＝"null" を「縮めていない」と読む。これを見ないと、縮めずに置いた物でも Range が効かず全体が返る。
export const encOf = (o: { httpMetadata?: { contentEncoding?: string | null } } | null) => { const e = o?.httpMetadata?.contentEncoding; return !e || e === "null" || e === "identity" ? "" : e; };
export function parseRange(h: string | null, size: number): { offset: number; length: number } | null | false {
	const m = h && /^bytes=(\d*)-(\d*)$/.exec(h.trim());
	if (!m || (!m[1] && !m[2])) return null;
	if (!m[1]) { const n = Math.min(+m[2], size); return n > 0 ? { offset: size - n, length: n } : false; }
	const a = +m[1], b = m[2] ? Math.min(+m[2], size - 1) : size - 1;
	return a < size && a <= b ? { offset: a, length: b - a + 1 } : false;
}

export async function bucket(request: Request, bucket: R2Bucket, ctx: ExecutionContext, env: Partial<Env> = {}) {
	const url = new URL(request.url);
	const path = decodeURIComponent(url.pathname.split('/bucket/').pop()!);
	const cache = (caches as CfCacheStorage).default;
	// 書いた・消した後はこの道の GET キャッシュを捨てる（B18・旧＝s-maxage=3600 の間、古い本体を返し続けた）。
	// ⚠ 本番の実測（2026-09-25・SJC）＝同じ拠点でも効かない回がある（3 回中 1 回だけ効いた・delete は "deleted" を返しても次の GET が HIT）＝best effort。
	//   確実にするには s-maxage を縮めるか、GET で R2 の ETag を照合する（未決）。結果は tail で見える（[bucket] purge …）
	// ⚠ Cache API はデータセンター単位＝消えるのは書き込みを受けた拠点の分だけ。他拠点は s-maxage（1 時間）で自然に切れる
	//   （全拠点を即時に消すにはゾーンの purge API＝API トークンが要る）。?v= 等の query 付きの版も別の鍵＝消えない
	// 親の一覧（…/prefix/）も一緒に捨てる＝一覧をエッジに持たせた分（LIST_CACHE）が書いた直後に古く見えないように
	const purgeOne = (pathname: string) => cache.delete(new Request(url.origin + pathname, { method: "GET" }))
		.then(ok => console.log(`[bucket] purge ${pathname} ${ok ? "deleted" : "not-cached"}`), (e?: Error) => console.warn(`[bucket] purge ${pathname} failed`, e?.message));
	const purge = () => ctx?.waitUntil?.(Promise.all([purgeOne(url.pathname), purgeOne(url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1))]));
	if (request.method === "GET") {
		const res = await cache.match(request); if (res) return res;
	}
	// 版つきの URL（?v=…）への Range（bytes=a-b の形だけ）は、区間ごとにエッジへ載せる（2026-11-28・HEALPix の OSM の束＝1 GB は全体がエッジに載らず、毎回 R2 へ head＋get していた）。
	//   Cache API は 206 を置けない＝区間の中身を 200 として別の鍵（…&__r=a-b）に置き、当たったら 206 に組み直す。当たれば R2 へは行かない。
	//   版なしの URL には使わない＝書き換えの後、古い区間と新しい区間が混ざる（purge は区間の鍵を数え上げられない）。版が変われば鍵ごと変わる
	const rm = request.method === "GET" && url.searchParams.has("v") ? /^bytes=(\d+)-(\d+)$/.exec((request.headers.get("Range") || "").trim()) : null;
	const rangeKey = rm && +rm[2] >= +rm[1] && +rm[2] - +rm[1] < RANGE_CACHE_MAX ? new Request(`${url.origin}${url.pathname}?v=${encodeURIComponent(url.searchParams.get("v")!)}&__r=${+rm[1]}-${+rm[2]}`, { method: "GET" }) : null;
	if (rangeKey) {
		const hit = await cache.match(rangeKey);
		if (hit) return new Response(hit.body, { status: 206, headers: {
			"Content-Type": hit.headers.get("Content-Type") || "application/octet-stream", "Content-Range": hit.headers.get("X-Content-Range") || "", "Content-Length": hit.headers.get("Content-Length") || "",
			"ETag": hit.headers.get("ETag") || "", "Accept-Ranges": "bytes", "Cache-Control": RANGE_CACHE_CONTROL, "X-Range-Cache": "HIT"
		} });
	}
	try {
		if (request.method === "GET") {
			 if (path.endsWith('/') || path === "") {
				let allObjects: R2Object[] = [];
				let cursor: string | undefined = undefined;
				let truncated = true, pages = 0;
				while (truncated && pages < MAX_LIST_PAGES) {
					const list = await bucket.list({ prefix: path || undefined, cursor: cursor, delimiter: '/' });
					allObjects.push(...(list.objects || []));
					truncated = list.truncated;
					cursor = list.cursor;
					pages++;
				}
				const response = new Response(JSON.stringify({
					data: {
						Contents: allObjects.map(o => ({
							Key: o.key,
							Size: o.size,
							LastModified: o.uploaded,
							ETag: (o.httpEtag || "").replace(/"/g, "")
						})),
						IsTruncated: truncated,   // 頁数の上限（MAX_LIST_PAGES）で打ち切った時だけ true
						NextContinuationToken: null
					}
				}), { headers: { "Content-Type": "application/json", "Cache-Control": LIST_CACHE } });
				ctx.waitUntil(cache.put(request, response.clone()));
				return response;
			}
			const isMeta = url.searchParams.has("meta");
			// 速い道＝bytes=a-b（PMTiles の部分読みはほぼこの形）は head を挟まず get(range) の 1 回で返す（2026-12-07）。
			//   旧＝head（大きさ）→ get(range) の 2 往復が直列＝エッジに無い区間は SJC で 0.9〜1.2 秒（Mac mini の実測）。
			//   get の答えに全長（size）も縮め方も載る＝head は要らない。末尾を越える b・範囲の外・gzip で置いた物は
			//   R2 が投げる／中身が使えない＝下の従来の道（head → 判定）へ落とす（結果は今までと同じ）
			const fm = !isMeta ? /^bytes=(\d+)-(\d+)$/.exec((request.headers.get("Range") || "").trim()) : null;
			if (fm && +fm[2] >= +fm[1]) {
				const want = { offset: +fm[1], length: +fm[2] - +fm[1] + 1 };
				const part = await bucket.get(path, { range: want }).catch(() => undefined);
				if (part === null) return new Response(JSON.stringify({ data: null }), { status: 404 });
				if (part && !encOf(part) && want.offset + want.length <= part.size) {
					const cr = `bytes ${want.offset}-${want.offset + want.length - 1}/${part.size}`;
					const type = part.httpMetadata?.contentType || "application/octet-stream";
					if (rangeKey) {   // 版つき＝区間をエッジに置いて返す（中身は小さい＝いったん受け切る）
						const buf = await new Response(part.body).arrayBuffer();
						const h = { "Content-Type": type, "Content-Length": String(buf.byteLength), "ETag": part.httpEtag, "Cache-Control": RANGE_CACHE_CONTROL };
						ctx.waitUntil(cache.put(rangeKey, new Response(buf.slice(0), { headers: { ...h, "X-Content-Range": cr } })));
						return new Response(buf, { status: 206, headers: { ...h, "Content-Range": cr, "Accept-Ranges": "bytes", "X-Range-Cache": "MISS" } });
					}
					return new Response(part.body, { status: 206, headers: {
						"Content-Type": type, "Content-Range": cr, "Content-Length": String(want.length), "ETag": part.httpEtag, "Accept-Ranges": "bytes",
						"Cache-Control": IMMUTABLE.test(path) ? "public, max-age=31536000, immutable" : "public, max-age=60"
					} });
				}
				// 使えなかった＝本体を読み捨てて従来の道へ
				await part?.body?.cancel?.().catch?.(() => {});
			}
			const ranged = !isMeta && request.headers.has("Range");   // Range の時はまず大きさだけ（本体は要る分だけ後で取る）
			let obj = await (isMeta || ranged ? bucket.head(path) : bucket.get(path));
			if (!obj) return new Response(JSON.stringify({ data: null }), { status: 404 });
			if (isMeta) {
				const meta = { Key: obj.key, Size: obj.size, LastModified: obj.uploaded,
					ETag: (obj.httpEtag || "").replace(/"/g, ""),
					ContentEncoding: encOf(obj)
				};
				return new Response(JSON.stringify({ data: meta }), { headers: { "Content-Type": "application/json" } });
			}
			// Range（PMTiles 等の部分読み）＝縮めずに置いた物だけ。R2 から要る分だけ取り、206 で返す（エッジには載せない＝部分は鍵が分かれない）
			const range = isMeta || encOf(obj) ? null : parseRange(request.headers.get("Range"), obj.size);
			if (range === false) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${obj.size}`, "Accept-Ranges": "bytes" } });
			if (range) {
				const part = await bucket.get(path, { range });
				if (!part) return new Response(JSON.stringify({ data: null }), { status: 404 });
				if (rangeKey) {   // 版つき＝区間をエッジに置いて返す（中身は小さい＝いったん受け切る）
					const buf = await new Response(part.body).arrayBuffer();
					const h = { "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream", "Content-Length": String(buf.byteLength), "ETag": obj.httpEtag, "Cache-Control": RANGE_CACHE_CONTROL };
					const cr = `bytes ${range.offset}-${range.offset + range.length - 1}/${obj.size}`;
					ctx.waitUntil(cache.put(rangeKey, new Response(buf.slice(0), { headers: { ...h, "X-Content-Range": cr } })));
					return new Response(buf, { status: 206, headers: { ...h, "Content-Range": cr, "Accept-Ranges": "bytes", "X-Range-Cache": "MISS" } });
				}
				return new Response(part.body, { status: 206, headers: {
					"Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
					"Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${obj.size}`,
					"Content-Length": String(range.length), "ETag": obj.httpEtag, "Accept-Ranges": "bytes",
					"Cache-Control": IMMUTABLE.test(path) ? "public, max-age=31536000, immutable" : "public, max-age=60"
				} });
			}
			if (ranged && !(obj = await bucket.get(path))) return new Response(JSON.stringify({ data: null }), { status: 404 });   // Range が使えない時（複数区間・gzip で置いた物）＝全体
			const response = new Response((obj as R2ObjectBody).body, {
				headers: {
					"Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
					"Content-Encoding": encOf(obj),
					"Content-Length": obj.size as unknown as string, "ETag": obj.httpEtag,
					"Cache-Control": IMMUTABLE.test(path) ? "public, max-age=31536000, immutable" : "public, s-maxage=3600, max-age=60"
				}
			});
			(response.status === 200) && ctx.waitUntil(cache.put(request, response.clone()));
			return response;
		}
		 if (request.method === "POST") {
			if (!keyMatches(request, env)) {   // 定数時間で比べる（API_KEY 未設定なら誰も書けない）
				return new Response(JSON.stringify({ error: "Unauthorized" }), { 
					status: 401, headers: { "Content-Type": "application/json" }
				});
			}
			const action = request.headers.get("X-Action");
			if (action === "put") { // 通常のアップロード
				const contentType = request.headers.get("X-Metadata-Type") || "application/octet-stream";
				const contentEncoding = request.headers.get("X-Content-Encoding") || undefined;   // 無い時は渡さない（null を渡すと R2 が文字列 "null" で持つ）
				await bucket.put(path, request.body, { httpMetadata: { contentType, contentEncoding } });
				purge();
				return new Response(JSON.stringify({ data: "ok" }));
			}
			if (action === "mp-create") { // マルチパートアップロード: 開始
				const contentType = request.headers.get("X-Metadata-Type") || "application/octet-stream";
				const contentEncoding = request.headers.get("X-Content-Encoding") || undefined;   // 無い時は渡さない（null を渡すと R2 が文字列 "null" で持つ）
				const upload = await bucket.createMultipartUpload(path, { httpMetadata: { contentType, contentEncoding } });
				return new Response(JSON.stringify({ uploadId: upload.uploadId }));
			}
			if (action === "mp-upload") { // マルチパートアップロード: パーツ送信
				const uploadId = request.headers.get("X-Upload-ID");
				const partNumber = parseInt(request.headers.get("X-Part-Number")!);
				if (!uploadId || isNaN(partNumber)) return new Response(JSON.stringify({ error: "Missing X-Upload-ID or X-Part-Number" }), { status: 400, headers: { "Content-Type": "application/json" } });
				const upload = bucket.resumeMultipartUpload(path, uploadId);
				const part = await upload.uploadPart(partNumber, request.body);
				return new Response(JSON.stringify({ etag: part.etag }));
			}
			if (action === "mp-complete") { // マルチパートアップロード: 完了
				const { uploadId, parts } = await request.json() as { uploadId: string; parts: R2UploadedPart[] };
				const upload = bucket.resumeMultipartUpload(path, uploadId);
				await upload.complete(parts.sort((a, b) => a.partNumber - b.partNumber));
				purge();
				return new Response(JSON.stringify({ data: "ok" }));
			}
			if (action === "del") { // 削除処理
				await bucket.delete(path);
				purge();
				return new Response(JSON.stringify({ data: "ok" }));
			}
		}
	} catch (e) {
		return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { "Content-Type": "application/json" } });
	}
	return new Response("Method Not Allowed", { status: 405 });
}