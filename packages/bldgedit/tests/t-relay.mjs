// 公開の束の中継（node/relay.mjs）：範囲読み・目録・見つからない時・読めない所
import assert from "node:assert/strict";
import http from "node:http";
import { relay, relayUrl } from "../node/relay.mjs";
const listen = h => new Promise(ok => { const s = http.createServer(h).listen(0, "127.0.0.1", () => ok([s, `http://127.0.0.1:${s.address().port}/`])); });
const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => i & 255)), seen = [];
const [up, from] = await listen((req, res) => {
	seen.push(req.url); if (!req.url.startsWith("/GIS/hpx/a/face1.pmtiles")) { res.writeHead(404); return res.end("none"); }
	const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? ""), b = m ? data.subarray(+m[1], +m[2] + 1) : data;
	res.writeHead(m ? 206 : 200, { "Content-Length": b.length, ETag: '"x"', ...(m ? { "Content-Range": `bytes ${m[1]}-${m[2]}/${data.length}` } : {}) }); res.end(b);
});
const [me, at] = await listen((req, res) => relay(req, res, new URL(req.url, "http://localhost"), { fetchFn: (u, o) => fetch(u.replace("https://r2.equaltiles.org/", from), o) }));
try {
	const r = await fetch(at + "r2/GIS/hpx/a/face1.pmtiles?t=1", { headers: { Range: "bytes=300-1299" } });
	assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 300-1299/5000"); assert.equal(r.headers.get("etag"), '"x"');
	assert.deepEqual(Buffer.from(await r.arrayBuffer()), data.subarray(300, 1300)); assert.equal(seen.at(-1), "/GIS/hpx/a/face1.pmtiles?t=1");
	assert.deepEqual(Buffer.from(await (await fetch(at + "r2/GIS/hpx/a/face1.pmtiles")).arrayBuffer()), data);
	assert.equal((await fetch(at + "r2/GIS/hpx/none")).status, 404);
	assert.equal(relayUrl(new URL("http://localhost/r2/GIS/hpx/a-1/parts/f_1.pmtiles?v=2026-12-26T02%3A57%3A23.745Z-7&x=1")), "https://r2.equaltiles.org/GIS/hpx/a-1/parts/f_1.pmtiles?v=2026-12-26T02%3A57%3A23.745Z-7");
	const n = seen.length;
	for (const [p, o] of [["r2/other/x"], ["r2/GIS/hpx/%2e%2e/x"], ["r2/GIS/hpx/a/%2e%2e%2f%2e%2e/x"], ["r2/GIS/hpx//example.com/x"], ["r2/GIS/hpx/@example.com/x"], ["r2/https://example.com/GIS/hpx/x"], ["r2/GIS/hpx/a/face1.pmtiles", { method: "PUT", body: "x" }]]) assert.equal((await fetch(at + p, o)).status, 403, p);
	assert.equal(seen.length, n, "断った頼みは上流へ行かない");
	up.closeAllConnections(); up.close(); await new Promise(ok => setTimeout(ok, 50)); assert.equal((await fetch(at + "r2/GIS/hpx/a/face1.pmtiles")).status, 502);
	console.log("✓ relay");
} finally { me.closeAllConnections(); me.close(); up.close(); }
