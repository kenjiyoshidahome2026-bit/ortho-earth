// 頁そのもの（部品・星の表・国名など）を端末に置く。組み立てた頁だけ＝npm run dev には目録 offline.json が無い（その時は手元のサーバーが頁を返す）。
const APP = "ortho-v3-app",
	MARK = "offline.json";
/** 新しい版が出ていれば写し直す。写せたか */
export async function packApp(): Promise<boolean> {
	const at = (f: string) => new URL(f, document.baseURI).href,
		r = await fetch(at(MARK), { cache: "no-cache" }).catch(() => null);
	if (!r?.ok || !/json/.test(r.headers.get("content-type") ?? "")) return false;
	const text = await r.text(),
		{ build, files } = JSON.parse(text) as { build: string; files: string[] },
		cache = await caches.open(APP),
		old = (await cache.match(at(MARK)).then(
			(o) => o?.json(),
			() => null,
		)) as { build?: string } | null;
	if (old?.build === build) return true;
	const put = async (f: string, url = at(f)): Promise<void> => {
		if (/^assets\//.test(f) && (await cache.match(url))) return;
		const r = await fetch(url, { cache: "no-cache" });
		if (!r.ok) throw new Error(`HTTP ${r.status} for ${f}`);
		await cache.put(url, r);
	};
	let i = 0;
	await Promise.all(
		Array.from({ length: 6 }, async () => {
			while (i < files.length) await put(files[i++]);
		}),
	);
	const page = at(".");
	await put("", page);
	await cache.put(at(MARK), new Response(text)); // 頁は、部品がそろってから
	const keep = new Set([...files.map(at), page, at(MARK)]);
	for (const q of await cache.keys()) if (!keep.has(q.url)) await cache.delete(q);
	return true;
}
export const dropApp = (): Promise<boolean> => caches.delete(APP);
