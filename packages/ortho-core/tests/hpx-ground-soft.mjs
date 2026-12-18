// t-hpx-ground-soft: 隣の標高タイルを待たない仮の地面と、着いた後の差し替え（src/elevation/hpxdem.ts の ground・groundFirm・2026-12-18）の検定。
// 守るもの＝①隣がまだ無い時の 1 枚目は仮（soft）で、隣のタイルを取り終える前に返る ②groundFirm の後は本当の地面＝隣を先に読んだ読み口の地面と同じ
// ③仮と本当で違うのは縁の頂点だけ（内側の高さは同じ） ④隣がもう手元に在れば、最初から本当の地面 ⑤高さ（groundHeights）も同じ決まり。
// node tests/hpx-ground-soft.mjs
import zlib from "node:zlib";
const M = await import("../src/elevation/hpxdem.ts");
const { hpxUpsampleQuadrant, encodeHpxDemDiff } = await import("../src/elevation/healpixdemdiff.ts");
const { hpxParentDem } = await import("../src/elevation/healpixdem.ts");
const { cellOf, hpxPixelLonLat, hpxCount, nestToLonLat } = await import("../src/healpix.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const W = 16, TOP = 3, D2R = Math.PI / 180, key = (k, n) => `${k}/${n}`;
const f = (lon, lat) => 1200 + 900 * Math.sin(lat * D2R * 2) * Math.cos(lon * D2R * 3) + 300 * Math.cos(lat * D2R * 5 + lon * D2R);
const src = [];
src[TOP] = new Map(); for (let n = 0; n < hpxCount(TOP); n++) { const c = cellOf(TOP, n), h = new Float32Array(W * W), ll = [0, 0]; for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) { hpxPixelLonLat(TOP, c, W, x, r, ll); h[r * W + x] = Math.round(f(ll[0], ll[1])); } src[TOP].set(n, h); }
for (let k = TOP - 1; k >= 0; k--) { src[k] = new Map(); for (let n = 0; n < hpxCount(k); n++) { const h = hpxParentDem([0, 1, 2, 3].map(i => src[k + 1].get(n * 4 + i)), W); for (let i = 0; i < h.length; i++) h[i] = Math.round(h[i]); src[k].set(n, h); } }
const store = new Map(), recon = new Map();
for (let k = 0; k <= TOP; k++) for (const [n, h] of src[k]) { const e = encodeHpxDemDiff(h, k === 0 ? null : hpxUpsampleQuadrant(recon.get(key(k - 1, n >> 2)), n & 3, W, 1), W, 0, 1); store.set(key(k, n), new Uint8Array(zlib.deflateRawSync(e.bytes))); recon.set(key(k, n), e.recon); }
const index = M.checkHpxDemIndex({ format: "hpxd", minOrder: 0, maxOrder: TOP, width: W, attribution: "test", faces: Array.from({ length: 12 }, (_, i) => ({ face: i, file: `face${i}.pmtiles`, bytes: 1 })) });
const same = (a, b) => { if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
// gate＝番地 n 以外のタイルの取得を止めておく栓（隣がまだ着かない間を作る）
const mk = () => { const reads = []; let open = null; const gate = new Promise(r => { open = r; }); let only = -1;
	const dem = M.createHpxDem({ index, fetchRaw: async (k, n) => { reads.push(key(k, n)); if (k === TOP && only >= 0 && n !== only) await gate; return store.get(key(k, n)) ?? null; }, sliceMs: 0 });
	return { dem, reads, hold: n => { only = n; }, open: () => open() }; };
const N = 300, ERR = 5;   // 面の内側の 1 枚（隣が 8 枚在る）
{
	const a = mk(); a.hold(N);
	const p1 = await a.dem.patch(TOP, N, ERR);
	ok(p1 && p1.soft === true, "① 隣がまだ無い＝仮の地面（soft）で返る");
	ok(a.reads.filter(k => k.startsWith(TOP + "/")).length >= 2, "① 隣の取得は始まっている（待っていないだけ）");
	let firm = false; const fp = a.dem.groundFirm(TOP, N).then(() => { firm = true; });
	await new Promise(r => setTimeout(r, 20));
	ok(!firm, "② 隣が着くまで groundFirm は終わらない");
	const ll = nestToLonLat(TOP, N), lons = [ll[0], ll[0] + 0.3, ll[0] - 0.3], lats = [ll[1], ll[1] + 0.2, ll[1] - 0.2];
	const h1 = await a.dem.groundHeights(TOP, N, lons, lats, ERR);
	ok(h1 && h1.soft === true, "⑤ その間の高さも仮の印が付く");
	a.open(); await fp;
	const p2 = await a.dem.patch(TOP, N, ERR), h2 = await a.dem.groundHeights(TOP, N, lons, lats, ERR);
	ok(p2 && !p2.soft && h2 && h2.soft === false, "② groundFirm の後は本当の地面（patch・高さとも）");
	// 隣を先に読んだ読み口（最初から本当の地面）と同じ
	const b = mk();
	const c = cellOf(TOP, N); void c;
	const p0a = await b.dem.patch(TOP, N, ERR);   // 栓なし：仮で返ることもある＝groundFirm を待って取り直す
	await b.dem.groundFirm(TOP, N); const p0 = await b.dem.patch(TOP, N, ERR); void p0a;
	ok(!p0.soft && same(p0.pos, p2.pos) && same(p0.idx, p2.idx) && same(p0.tex, p2.tex), "② 差し替えた地面＝別の読み口の本当の地面と同じ（頂点・三角形・絵）");
	const p3 = await b.dem.patch(TOP, N, ERR);
	ok(!p3.soft, "④ 隣が手元に在る読み口は、最初から本当の地面");
	// ③ 絵（角の格子の標高）：内側は同じ・違うのは縁だけ
	const G = p1.texN, hOf = (p, x, y) => p.tex[(y * G + x) * 4]; let inner = 0, edge = 0;
	for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) { if (hOf(p1, x, y) !== hOf(p2, x, y)) { if (x === 0 || y === 0 || x === G - 1 || y === G - 1) edge++; else inner++; } }
	ok(inner === 0, `③ 内側の高さは仮も本当も同じ（違い ${inner}）`);
	ok(edge > 0, `③ 縁は差し替わる（違い ${edge} 点）`);
}
console.log(fails ? `\n${fails} FAILED` : "\nall ok"); process.exit(fails ? 1 : 0);
