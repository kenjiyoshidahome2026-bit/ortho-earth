// 回数に上限のある置き場のまとめ読み（src/pmtiles-src.ts quotaSource・2026-12-26）。node packages/ortho-core/tests/pmtiles-quota.mjs
import { quotaSource } from "../src/pmtiles-src.ts";
import { isQuotaHost, isQuotaPMTiles } from "../src/quota-host.ts";
import { createDemSource } from "../src/dem-src.ts";
let fails = 0; const ok = (name, c, note = "") => { console.log(`${c ? "PASS" : "FAIL"} ${name}${note ? " " + note : ""}`); if (!c) fails++; };
const file = Uint8Array.from({ length: 200000 }, (_, i) => (i * 7919 + (i >> 8)) & 255), same = (r, o, n) => Buffer.from(r.data).equals(Buffer.from(file.subarray(o, o + n)));
const tick = ms => new Promise(r => setTimeout(r, ms));
const mk = (over = () => null, ms = 5) => { const log = []; return { log, src: { getKey: () => "u", getBytes: async (o, n, signal) => { log.push([o, n]); const k = log.length; await tick(ms); if (signal?.aborted) throw new DOMException("aborted", "AbortError"); const e = over(k); if (e) throw e; return { data: file.slice(o, o + n).buffer, etag: "a" }; } } }; };
{
	const I = mk(), s = quotaSource(I.src, { gap: 100 }), l = [[22000, 1000], [20000, 1000], [21000, 1000], [23050, 500], [90000, 10]], r = await Promise.all(l.map(([o, n]) => s.getBytes(o, n)));
	ok("続きと小さな間は 1 回", I.log.length === 2 && I.log.some(([o, n]) => o === 20000 && n === 3550), JSON.stringify(I.log));
	ok("中身と etag", r.every((x, i) => same(x, ...l[i]) && x.etag === "a"));
	await s.getBytes(0, 16384); ok("先頭はそのまま", I.log.at(-1).join() === "0,16384");
}
{
	const I = mk(undefined, 300), s = quotaSource(I.src, { parallel: 1, gap: 0, windowMs: 0 }), first = s.getBytes(100000, 10); while (!I.log.length) await tick(1);
	const rest = []; for (let i = 0; i < 20; i++) { rest.push(s.getBytes(20000 + i * 1000, 1000)); await tick(0); }
	const r = await Promise.all([first, ...rest]); ok("枠が空くまでに溜まった分もまとめる", I.log.length === 2 && r.slice(1).every((x, i) => same(x, 20000 + i * 1000, 1000)), String(I.log.length));
}
{
	const I = mk(), s = quotaSource(I.src, { parallel: 1, max: 4000, gap: 0 }), r = await Promise.all(Array.from({ length: 40 }, (_, i) => s.getBytes(20000 + i * 1000, 1000)));
	ok("1 回の上限", I.log.length === 10 && I.log.every(q => q[1] === 4000) && r.every((x, i) => same(x, 20000 + i * 1000, 1000)));
}
{
	const I = mk(), s = quotaSource(I.src), a = new AbortController(), p = s.getBytes(20000, 10, a.signal).catch(e => e.name), p2 = s.getBytes(20010, 10); a.abort();
	ok("やめた物だけ外れる", await p === "AbortError" && same(await p2, 20010, 10) && I.log.length === 1 && I.log[0][0] === 20010);
	const J = mk(undefined, 200), v = quotaSource(J.src), b = new AbortController(), c = v.getBytes(30000, 10, b.signal).catch(e => e.name), d = v.getBytes(30010, 10); while (!J.log.length) await tick(2); b.abort();
	ok("出た後にやめても残りは届く", await c === "AbortError" && same(await d, 30010, 10) && J.log.length === 1);
}
{
	const w = [], I = mk(k => k <= 2 ? new Error("Bad response code: 429") : null), s = quotaSource(I.src, { sleep: async ms => { w.push(ms); } }), r = await s.getBytes(20000, 10);
	ok("429 は待って続ける", same(r, 20000, 10) && w.join() === "5000,10000", w.join());
	const J = mk(() => new Error("Bad response code: 404")), e = await quotaSource(J.src).getBytes(20000, 10).catch(x => x); ok("404 はやり直さない", /404/.test(e.message) && J.log.length === 1);
}
ok("置き場の見分け", isQuotaHost("https://huggingface.co/datasets/a/b/resolve/main/x.pmtiles") && !isQuotaHost("https://tiles.equaltiles.org/x.pmtiles") && !isQuotaHost("https://example.com/huggingface.co/x"));
ok("標高の型紙の見分け", isQuotaPMTiles("pmtiles://https://huggingface.co/a.pmtiles") && !isQuotaPMTiles("https://huggingface.co/{z}/{x}/{y}.png"));
{   // 窓が替わったら残りの標高タイルを取りに行かない
	let n = 0; const D = createDemSource({ tiles: ["x://{z}/{x}/{y}"], tileSize: 256, minzoom: 8, maxzoom: 16 }, { load: async () => { n++; await tick(1); return { width: 256, height: 256, heights: new Float32Array(65536).fill(7) }; } });
	const all = await D.cell(138.35, 34.95, 0.03, 1025), a = n; n = 0; const cut = await D.cell(138.45, 34.95, 0.03, 1025, undefined, () => n < 10);
	ok("替わった窓は途中でやめる", all?.data[0] === 7 && a > 20 && cut === null && n < 20, `${a} → ${n}`);
}
process.exit(fails ? 1 : 0);
