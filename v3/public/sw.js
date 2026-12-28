// オフラインの受け手（Service Worker）。範囲を保存した人にだけ登録される（save/panel.ts）。
// 束の頼み（Range・目録）＝端末の置き場（save/store.ts と同じ IndexedDB・同じ鍵）から、頁の部品＝Cache "ortho-v3-app" から答える。
const DB = "ortho-v3-saved", APP = "ortho-v3-app";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
let db = null;
const open = () => db ??= new Promise((ok, no) => {
	const r = indexedDB.open(DB, 1);
	r.onupgradeneeded = () => { r.result.createObjectStore("bytes"); r.result.createObjectStore("areas", { keyPath: "id" }); };
	r.onsuccess = () => { r.result.onclose = r.result.onversionchange = () => { r.result.close(); db = null; }; ok(r.result); }; r.onerror = () => { db = null; no(r.error); };
});
const saved = async key => { try { const d = await open(); return await new Promise((ok, no) => { const q = d.transaction("bytes").objectStore("bytes").get(key); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); } catch { return undefined; } };
const keyOf = (url, range) => { const u = new URL(url), m = /^bytes=(\d+-\d+)$/.exec(range ?? ""); u.searchParams.delete("t"); u.hash = ""; return u.href + (m ? "|" + m[1] : ""); };

async function bundle(req, url, range) {
	const key = keyOf(req.url, range), answer = b => b && new Response(b, { status: range ? 206 : 200 });
	if (url.searchParams.has("v") || !navigator.onLine) { const b = answer(await saved(key)); if (b) return b; }   // 版の印が付いた物は中身が変わらない＝回線があっても端末から
	try { return await fetch(req); } catch { /* 回線が無い */ }
	// 404＝「ここには無い」。通信の失敗のままにすると、読み手が何秒も頼み直して他のタイルを待たせる
	return answer(await saved(key)) ?? await (await caches.open(APP)).match(url.origin + url.pathname) ?? new Response(null, { status: 404 });
}
async function app(req, url) {
	const cache = await caches.open(APP), page = req.mode === "navigate", kept = () => cache.match(page ? self.registration.scope : req.url, { ignoreSearch: page });
	if (/\/assets\/[^/]+-[\w-]{8}\.\w+$/.test(url.pathname) || !navigator.onLine) { const r = await kept(); if (r) return r; }   // 名前に中身の印が付いた部品は変わらない
	try { return await fetch(req); } catch (e) { const r = await kept(); if (r) return r; throw e; }
}
self.addEventListener("fetch", e => {
	const { request: req } = e; if (req.method !== "GET") return;
	const url = new URL(req.url), range = req.headers.get("range");
	if (range || /\/index[^/]*\.json$|\/building-names\/|\/globe\/search\/[^/]+\.json$/.test(url.pathname)) e.respondWith(bundle(req, url, range));
	else if (url.origin === location.origin) e.respondWith(app(req, url));
});
