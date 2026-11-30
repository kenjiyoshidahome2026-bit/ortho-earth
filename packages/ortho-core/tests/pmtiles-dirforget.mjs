// PMTiles の索引の枝の失敗を覚えっぱなしにしない（src/pmtiles-src.ts の forgetfulDirCache・2026-11-30）。node packages/ortho-core/tests/pmtiles-dirforget.mjs
// pmtiles.js の SharedPromiseCache は、失敗した枝の Promise を消さない＝回線が戻っても、その枝の下のタイルが頁を読み直すまで全部失敗した。
import assert from "node:assert/strict";
import * as m from "pmtiles";
import { forgetfulDirCache } from "../src/pmtiles-src.ts";

const dir = new Uint8Array([1, 0, 1, 10, 1]);   // 枝 1 本：タイル id 0・run 1・長さ 10・offset 0（+1 で持つ）
const header = { etag: "", internalCompression: 1 };   // 内部圧縮なし
const run = async cache => {
	let online = false, calls = 0;
	const source = { getKey: () => "k", getBytes: async () => { calls++; if (!online) throw new TypeError("Failed to fetch"); return { data: dir.buffer.slice(0) }; } };
	await assert.rejects(cache.getDirectory(source, 0, dir.length, header));
	online = true;
	const again = await cache.getDirectory(source, 0, dir.length, header).then(d => d.length, () => -1);
	const calls2 = calls; await cache.getDirectory(source, 0, dir.length, header).catch(() => {});
	return { again, calls, cached: calls === calls2 };
};
const stock = await run(new m.SharedPromiseCache()), ours = await run(forgetfulDirCache(m));
assert.equal(stock.again, -1, "元の置き場：回線が戻っても同じ失敗を返す（直す対象が今もそうであること）");
assert.equal(ours.again, 1, "失敗した枝は捨てて、次の要求で読み直す");
assert.equal(ours.calls, 2); assert.ok(ours.cached, "読めた枝は持ち続ける（取り直さない）");
// ヘッダ：タイルだけ読む道（getZxy）でも、開いた直後の失敗の後に読み直せる
{
	const buf = new Uint8Array(128), dv = new DataView(buf.buffer);
	buf.set(new TextEncoder().encode("PMTiles"), 0); buf[7] = 3;
	const u64 = (o, v) => dv.setBigUint64(o, BigInt(v), true);
	u64(8, 127); u64(16, 1); u64(24, 128); u64(32, 0); u64(40, 0); u64(48, 0); u64(56, 128); u64(64, 0);
	buf[96] = 1; buf[97] = 1; buf[98] = 1; buf[99] = 1; buf[100] = 0; buf[101] = 5;
	const mk = cache => { const st = { online: false, calls: 0 }; const source = { getKey: () => "h", getBytes: async (o, l) => { st.calls++; if (!st.online) throw new TypeError("Failed to fetch"); return { data: buf.buffer.slice(o, o + l) }; } }; return { st, pm: new m.PMTiles(source, cache) }; };
	const a = mk(new m.SharedPromiseCache()), b = mk(forgetfulDirCache(m));
	await assert.rejects(a.pm.getZxy(0, 0, 0)); await assert.rejects(b.pm.getZxy(0, 0, 0));
	a.st.online = b.st.online = true;
	await assert.rejects(a.pm.getZxy(0, 0, 0), "元の置き場：ヘッダの失敗を返し続ける");
	assert.equal(await b.pm.getZxy(0, 0, 0), undefined, "ヘッダを読み直して、無いタイルは「無い」と答える");
}
console.log("  ✔ 索引の枝とヘッダ：失敗は捨てて読み直す・成功は持ち続ける\n\n✅ pmtiles-dirforget 2 件");
