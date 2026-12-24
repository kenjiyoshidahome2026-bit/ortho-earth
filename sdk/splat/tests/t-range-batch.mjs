// node の検定：隣り合うタイルのまとめ読み（src/range-batch.ts）
import { RangeBatcher, retryDelay } from "../src/range-batch.ts";
let fails = 0; const ok = (name, c, note = "") => { console.log(`${c ? "PASS" : "FAIL"} ${name}${note ? " " + note : ""}`); if (!c) fails++; };
const file = Uint8Array.from({ length: 100000 }, (_, i) => (i * 7919 + (i >> 8)) & 255), same = (r, lo, hi) => Buffer.from(r.data).equals(Buffer.from(file.subarray(lo, hi)));
const server = (over = () => null) => { const log = []; return { log, fetch: async (url, o) => {
	const m = /bytes=(\d+)-(\d+)/.exec(o.headers.range), lo = +m[1], hi = Math.min(file.length, +m[2] + 1); log.push([url, lo, hi]);
	const x = over(log.length); if (x) return x;
	const b = file.slice(lo, hi), body = new ReadableStream({ start(c) { for (let i = 0; i < b.length; i += 333) c.enqueue(b.slice(i, i + 333)); c.close(); } });
	return new Response(body, { status: 206, headers: { "content-length": String(b.length), etag: '"a"' } });
} }; };
const get = (s, list, etag) => Promise.all(list.map(([o, n]) => s.getBytes(o, n, undefined, etag)));
{
	const S = server(), b = new RangeBatcher({ fetch: S.fetch, gap: 100 }), l = [[3000, 1000], [1000, 1000], [2000, 1000], [4050, 500], [9000, 10]], r = await get(b.source("u"), l);
	ok("続きと小さな間は 1 回・離れた物は別", S.log.length === 2 && S.log[0][1] === 1000 && S.log[0][2] === 4550, JSON.stringify(S.log));
	ok("中身", r.every((x, i) => same(x, l[i][0], l[i][0] + l[i][1])) && r[0].etag === '"a"');
	await get(b.source("u"), [[0, 10], [10, 10]].concat()); await Promise.all([b.source("u").getBytes(0, 10), b.source("v").getBytes(10, 10)]);
	ok("別のファイルはまとめない", S.log.length === 5);
	const t = await b.source("u").getBytes(99990, 16384); ok("ファイルの終わりを越えたら在るだけ", same(t, 99990, 100000));
	const e = await b.source("u").getBytes(0, 10, undefined, '"b"').catch(x => x); ok("etag の食い違い", e?.constructor?.name === "EtagMismatch");
}
{
	const S = server(), b = new RangeBatcher({ fetch: S.fetch, gap: 0, maxBytes: 4000, parallel: 1 }), l = Array.from({ length: 40 }, (_, i) => [i * 1000, 1000]), r = await get(b.source("u"), l);
	ok("1 回の上限", S.log.length === 10 && S.log.every(q => q[2] - q[1] === 4000) && r.every((x, i) => same(x, i * 1000, i * 1000 + 1000)));
}
{
	const waits = [], real = Date.now; let now = 1e6; Date.now = () => now;
	const S = server(k => k <= 2 ? new Response("", { status: 429, headers: { "retry-after": "7" } }) : null), b = new RangeBatcher({ fetch: S.fetch, sleep: async ms => { waits.push(ms); now += ms; } });
	const r = await get(b.source("u"), [[0, 100], [100, 100]]); Date.now = real;
	ok("429 は待って続ける", S.log.length === 3 && same(r[1], 100, 200) && waits.join() === "7000,7000", waits.join());
	ok("待ちの読み方", retryDelay(new Headers({ ratelimit: '"resolvers";r=0;t=42' }), 0) === 42000 && retryDelay(new Headers(), 1) === 10000);
}
{
	const S = server(() => new Response("", { status: 404 })), b = new RangeBatcher({ fetch: S.fetch }), e = await b.source("u").getBytes(0, 10).catch(x => x);
	ok("404 はやり直さない", /404/.test(e.message) && S.log.length === 1);
}
{
	let k = 0; const cut = () => k++ ? null : new Response(new ReadableStream({ start(c) { c.enqueue(file.slice(0, 1500)); setTimeout(() => c.error(new Error("reset")), 5); } }), { status: 206, headers: { "content-length": "3000" } });
	const S = server(cut), b = new RangeBatcher({ fetch: S.fetch, sleep: async () => {} }), r = await get(b.source("u"), [[0, 1000], [1000, 1000], [2000, 1000]]);
	ok("途中で切れたら残りだけ取り直す", S.log.length === 2 && S.log[1][1] === 1000 && r.every((x, i) => same(x, i * 1000, i * 1000 + 1000)));
}
process.exit(fails ? 1 : 0);
