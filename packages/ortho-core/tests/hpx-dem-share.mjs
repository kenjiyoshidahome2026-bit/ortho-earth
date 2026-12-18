// t-hpx-dem-share: 標高タイルの復号済みを worker の間で貸し借りする口（src/elevation/hpxdem.ts の setHpxDemPeers・2026-12-18）の検定。
// 守るもの＝①持ち場（hpxDemHome）が別の worker のタイルは、自分では取らず・復号せず、持ち場から借りる ②借りた値＝持ち場が復号した値そのもの（親の段も同じ）
// ③持ち場の自分のタイルは自分で読む ④同じタイルを両方から頼んでも、復号は持ち場の 1 回だけ ⑤仲間が居ない読み口は今まで通り自分で読む。
// 同じモジュールを 2 つ別々に読み込んで（?w=0・?w=1）、2 本の worker の代わりにする。
// node tests/hpx-dem-share.mjs
import zlib from "node:zlib";
const A = await import("../src/elevation/hpxdem.ts?w=0"), B = await import("../src/elevation/hpxdem.ts?w=1"), solo = await import("../src/elevation/hpxdem.ts?w=solo");
const { hpxUpsampleQuadrant, encodeHpxDemDiff } = await import("../src/elevation/healpixdemdiff.ts");
const { hpxParentDem } = await import("../src/elevation/healpixdem.ts");
const { cellOf, hpxPixelLonLat, hpxCount } = await import("../src/healpix.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const W = 16, TOP = 3, D2R = Math.PI / 180, key = (k, n) => `${k}/${n}`;
const f = (lon, lat) => 1200 + 900 * Math.sin(lat * D2R * 2) * Math.cos(lon * D2R * 3) + 300 * Math.cos(lat * D2R * 5 + lon * D2R);
const src = [];
src[TOP] = new Map(); for (let n = 0; n < hpxCount(TOP); n++) { const c = cellOf(TOP, n), h = new Float32Array(W * W), ll = [0, 0]; for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) { hpxPixelLonLat(TOP, c, W, x, r, ll); h[r * W + x] = Math.round(f(ll[0], ll[1])); } src[TOP].set(n, h); }
for (let k = TOP - 1; k >= 0; k--) { src[k] = new Map(); for (let n = 0; n < hpxCount(k); n++) { const h = hpxParentDem([0, 1, 2, 3].map(i => src[k + 1].get(n * 4 + i)), W); for (let i = 0; i < h.length; i++) h[i] = Math.round(h[i]); src[k].set(n, h); } }
const store = new Map(), recon = new Map();
for (let k = 0; k <= TOP; k++) for (const [n, h] of src[k]) { const e = encodeHpxDemDiff(h, k === 0 ? null : hpxUpsampleQuadrant(recon.get(key(k - 1, n >> 2)), n & 3, W, 1), W, 0, 1); store.set(key(k, n), new Uint8Array(zlib.deflateRawSync(e.bytes))); recon.set(key(k, n), e.recon); }
const index = A.checkHpxDemIndex({ format: "hpxd", minOrder: 0, maxOrder: TOP, width: W, attribution: "test", faces: Array.from({ length: 12 }, (_, i) => ({ face: i, file: `face${i}.pmtiles`, bytes: 1 })) });
const same = (a, b) => { if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
// 2 本の「worker」：読み口は置き場の名前（URL）で作る＝工場を差し替えて合成の束を読ませる。reads＝その worker が自分で取ったタイル
const URL0 = "https://example.test/dem/";
const mk = (mod) => { const reads = []; mod.setSharedHpxDemFactory((k, o) => mod.createHpxDem({ ...o, index, fetchRaw: async (k2, n) => { reads.push(key(k2, n)); await null; return store.get(key(k2, n)) ?? null; }, sliceMs: 0, shareKey: k })); return { reads, dem: mod.sharedHpxDem(URL0) }; };
const a = mk(A), b = mk(B), s = mk(solo);
const ch = new MessageChannel();
A.setHpxDemPeers(0, [null, ch.port1]); B.setHpxDemPeers(1, [ch.port2, null]);
const home = (k, n) => A.hpxDemHome(k, n, 2);
ok(A.hpxDemHome(TOP, 5, 4) === B.hpxDemHome(TOP, 5, 4) && [0, 1].includes(home(TOP, 5)), "持ち場はどの worker で計算しても同じ番号");
// 持ち場が A のタイルと B のタイルを 1 枚ずつ（段 3）
let nA = -1, nB = -1; for (let n = 0; n < hpxCount(TOP) && (nA < 0 || nB < 0); n++) { if (home(TOP, n) === 0 && nA < 0) nA = n; if (home(TOP, n) === 1 && nB < 0) nB = n; }
ok(nA >= 0 && nB >= 0, `持ち場が 0 と 1 のタイルが在る（${nA}・${nB}）`);
{
	const t = await b.dem.tile(TOP, nA);   // B が、A の持ち場のタイルを頼む
	ok(t && t.stored && same(t.h, recon.get(key(TOP, nA))), "① 借りた値＝符号化した値そのもの");
	ok(!b.reads.includes(key(TOP, nA)), "① 借りる側は、そのタイルを自分では取らない");
	ok(a.reads.filter(k => k === key(TOP, nA)).length === 1, "① 持ち場が 1 回だけ取って復号する");
	const chain = [[2, nA >> 2], [1, nA >> 4], [0, nA >> 6]];
	ok(chain.every(([k, n]) => (home(k, n) === 0 ? a : b).reads.filter(x => x === key(k, n)).length === 1 && !(home(k, n) === 0 ? b : a).reads.includes(key(k, n))), "② 親の段も、それぞれの持ち場が 1 回だけ読む（もう一方は読まない）");
	const t2 = await a.dem.tile(TOP, nA), t3 = await b.dem.tile(TOP, nA);
	ok(same(t2.h, t.h) && same(t3.h, t.h) && a.reads.filter(k => k === key(TOP, nA)).length === 1 && !b.reads.includes(key(TOP, nA)), "④ 両方から頼んでも復号は持ち場の 1 回");
}
{
	const t = await b.dem.tile(TOP, nB);
	ok(t && same(t.h, recon.get(key(TOP, nB))) && b.reads.includes(key(TOP, nB)) && !a.reads.includes(key(TOP, nB)), "③ 自分の持ち場のタイルは自分で読む（仲間は読まない）");
	const h = await a.dem.height(...(() => { const ll = [0, 0]; hpxPixelLonLat(TOP, cellOf(TOP, nB), W, 7, 7, ll); return ll; })());
	ok(Number.isFinite(h) && !a.reads.includes(key(TOP, nB)), "③ 1 点の標高も、借りたタイルから引く");
}
{
	const t = await s.dem.tile(TOP, nA);
	ok(t && same(t.h, recon.get(key(TOP, nA))) && s.reads.includes(key(TOP, nA)), "⑤ 仲間の居ない読み口は自分で読む");
}
ch.port1.close(); ch.port2.close();
console.log(fails ? `\n✗ ${fails} 件` : "\n✓ t-hpx-dem-share");
process.exit(fails ? 1 : 0);
