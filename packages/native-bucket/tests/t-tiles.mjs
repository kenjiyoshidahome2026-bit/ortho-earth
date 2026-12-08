// EqualTiles のタイルの入口（tiles.equaltiles.org・workers/index.ts の tilesRequest）の検定。
//   node packages/native-bucket/tests/t-tiles.mjs
// 守るもの：入口から見えるのは R2 の GIS/hpx/ の下だけ／読むだけ（書けない・消せない）／中身と Range は /bucket と同じ／どこからでも読める（CORS *）
import worker, { tilesRequest } from "../workers/index.ts";

const store = new Map();
globalThis.caches = { default: {
	match: async req => store.get(new URL(req.url).href)?.clone(),
	put: async (req, res) => { store.set(new URL(req.url).href, res); },
	delete: async req => store.delete(new URL(req.url).href),
} };
const objs = new Map([["GIS/hpx/osm/index.json", '{"faces":[]}'], ["GIS/hpx/osm/face0.pmtiles", "0123456789"], ["secret.txt", "SECRET"], ["GIS/other/x.json", "OTHER"]]);
const asked = [];
const R2 = {
	get: async (k, o) => { asked.push(k); if (!objs.has(k)) return null; const v = objs.get(k); return { key: k, size: v.length, httpEtag: '"e"', httpMetadata: {}, range: o?.range, body: new Response(o?.range ? v.slice(o.range.offset, o.range.offset + o.range.length) : v).body }; },
	head: async k => { asked.push(k); return objs.has(k) ? { key: k, size: objs.get(k).length, httpEtag: '"e"', httpMetadata: {} } : null; },
	put: async k => { asked.push("PUT " + k); }, delete: async k => { asked.push("DEL " + k); },
	list: async o => { asked.push("LIST " + o.prefix); return { objects: [], truncated: false }; },
};
let pending = []; const ctx = { waitUntil: p => pending.push(p) };
const ENV = { MY_BUCKET: R2, API_KEY: "secret-key", ALLOWED_DOMAINS: "www.ortho-earth.com" };
const call = async (url, init) => { const r = await worker.fetch(new Request(url, init), ENV, ctx); await Promise.all(pending); pending = []; return r; };
const T = "https://tiles.equaltiles.org";

let pass = 0, fail = 0;
const eq = (a, b, msg) => { if (a === b) pass++; else { fail++; console.error(`✗ ${msg}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); } };

{	// 読める：束の目録と Range
	const r = await call(`${T}/osm/index.json`);
	eq(r.status, 200, "目録の status"); eq(await r.text(), '{"faces":[]}', "目録の中身");
	eq(r.headers.get("Access-Control-Allow-Origin"), "*", "CORS *"); eq(r.headers.get("X-Content-Type-Options"), "nosniff", "nosniff");
	const p = await call(`${T}/osm/face0.pmtiles`, { headers: { Range: "bytes=2-5" } });
	eq(p.status, 206, "Range の status"); eq(await p.text(), "2345", "Range の中身"); eq(p.headers.get("Content-Range"), "bytes 2-5/10", "Content-Range");
}
{	// 見えるのは GIS/hpx/ の下だけ
	asked.length = 0;
	for (const path of ["/secret.txt", "/../secret.txt", "/..%2F..%2Fsecret.txt", "/x/bucket/secret.txt", "/x/BUCKET/secret.txt", "/bucket/secret.txt", "/%2e%2e/other/x.json"]) {
		const r = await call(T + path); const body = await r.text();
		eq(body.includes("SECRET") || body.includes("OTHER"), false, `${path} で外が読めない`);
	}
	eq(asked.filter(k => !k.startsWith("GIS/hpx/") && !k.startsWith("LIST GIS/hpx/")).length, 0, `R2 に聞いた鍵は全部 GIS/hpx/ の下（${asked.join(" , ")}）`);
}
{	// 読むだけ
	asked.length = 0;
	for (const method of ["POST", "PUT", "DELETE"]) {
		const r = await call(`${T}/osm/index.json`, { method, headers: { "X-API-Key": "secret-key", "X-Action": method === "DELETE" ? "del" : "put" }, body: method === "DELETE" ? undefined : "x" });
		eq(r.status, 405, `${method} は 405`);
	}
	eq(asked.length, 0, "書く・消すは R2 に届かない");
}
{	// 根は案内へ・他のホストは今まで通り
	const r = await call(`${T}/`); eq(r.status, 302, "根は 302"); eq(r.headers.get("Location"), "https://equaltiles.org/", "行き先");
	eq(tilesRequest(new Request("https://api.ortho-earth.com/bucket/GIS/hpx/osm/index.json")), null, "api.ortho-earth.com は入口ではない");
	eq(tilesRequest(new Request("https://tiles.equaltiles.org.evil.com/osm/index.json")), null, "似た名前のホストは入口ではない");
	const a = await call("https://api.ortho-earth.com/bucket/secret.txt"); eq(await a.text(), "SECRET", "/bucket は今まで通り");
}
console.log(`\nt-tiles: ${pass} ok, ${fail} fail`);
if (fail) process.exit(1);
