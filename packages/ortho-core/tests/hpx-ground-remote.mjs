// t-hpx-ground-remote: 地面を作る仕事を別の worker へ出す窓口（src/hpxground-remote.ts）。偽の worker（同じスレッドで serveHpxGround を呼ぶ）で縛る。
// 守るもの＝①窓口は読み手と同じ答えを返す（番地・配列）②配列は transfer の一覧に入る ③手の空いた worker へ配る ④標高の無い番地は null ⑤失敗は失敗で返る
// ⑥止めたら待っている頼みは失敗で返り worker も止まる ⑦worker を作れなければ null（呼び手は同じスレッドへ戻す）⑧createHpxGround がそのまま使える
// node tests/hpx-ground-remote.mjs
const { serveHpxGround, serveHpxGroundPort, hpxGroundPortLike, remoteHpxGroundDem, hpxDemOfRemote } = await import("../src/hpxground-remote.ts");
const { sharedHpxDem, setSharedHpxDemFactory } = await import("../src/elevation/hpxdem.ts");
const { createHpxDemSource } = await import("../src/elevation/hpxdem-src.ts");
const { createHpxGround } = await import("../src/hpxground.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const tick = () => new Promise(r => setTimeout(r, 0));
const patchOf = (order, npix, err) => ({ order, npix, demOrder: Math.min(order, 9), origin: [1, 2], hq: new Uint16Array(4), hBase: 0, hStep: 1, geoN: 2, ctl: new Float32Array([order, npix, err, 0, 0, 0, 0, 0]), ctlN: 2, skirt: true, tex: new Uint16Array(16), texN: 2, nTri: 2, hMin: 0, hMax: 1, maxError: err });
function mk(o = {}) {
	const made = [], gate = { open: true, waiters: [] };
	const spawn = () => {
		if (o.noWorker) return null;
		const w = { n: made.length, got: [], transfers: [], dead: false, onmessage: null, onerror: null, terminate() { w.dead = true; } };
		const dem = { index: async () => ({ minOrder: 2, maxOrder: 9, width: 512 }),
			kept: new Float32Array([5, 6, 7]),
			sample: async (lons, lats, o) => ({ data: Float32Array.from({ length: lons.length * lats.length }, (_, i) => lons[i % lons.length] + lats[Math.floor(i / lons.length)]), order: o?.order ?? 9, sig: o && "signal" in o }),
			height: async (lon, lat, maxOrder) => lon + lat + (maxOrder ?? 0),
			tile(order, npix) { return Promise.resolve({ order, npix, stored: true, h: this.kept }); },
			stats: () => ({ tiles: 3, fetched: 4, missing: 0, failed: 0, bytesIn: 9, cacheBytes: 12 }),
			patch: async (order, npix, err) => { if (!gate.open) await new Promise(r => gate.waiters.push(r)); if (o.fail?.(order, npix)) throw new Error("boom"); return o.none?.(order, npix) ? null : patchOf(order, npix, err); } };
		const serve = serveHpxGround((m, t) => { w.transfers.push(t); queueMicrotask(() => { if (!w.dead) w.onmessage?.({ data: structuredClone(m, { transfer: t }) }); }); }, url => { w.url = url; return dem; });
		w.dem = dem; w.postMessage = m => { w.got.push(m); serve(structuredClone(m)); };
		made.push(w); return w;
	};
	const r = remoteHpxGroundDem(spawn, "https://example.test/dem/", { workers: o.workers ?? 2, ...(o.spill != null ? { spill: o.spill } : {}), ...(o.load ? { load: o.load } : {}) });
	return { r, made, gate, open() { gate.open = true; for (const f of gate.waiters.splice(0)) f(); } };
}
{
	const m = mk({ spill: Infinity });   // 番地の決め方だけを見る（塞がっていても空いた方へ回さない）
	ok(m.r && m.r.workers === 2 && m.made.every(w => w.got[0].type === "init" && w.url === "https://example.test/dem/"), "worker 2 本・初めに置き場を伝える");
	const i = await m.r.index(); ok(i.width === 512 && i.maxOrder === 9, "index が返る");
	const p = await m.r.patch(9, 1234, 7.5, { maxOrder: 9 });
	ok(p && p.order === 9 && p.npix === 1234 && p.ctl[0] === 9 && p.ctl[1] === 1234 && p.ctl[2] === 7.5 && p.geoN === 2 && p.origin[0] === 1, "patch＝読み手と同じ答え");
	const t = m.made.flatMap(w => w.transfers).find(t => t.length);
	ok(t && t.length === 3, "配列 3 本（標高 16 bit・位置の格子・色と陰影の絵）は transfer で渡す（写しを作らない）");
	m.gate.open = false;
	// 地面の 1 枚は番地で worker を決める（2026-12-03・3 段上の祖先が同じ＝同じ worker の控え）：1〜4 は同じ祖先・64 枚ずつずらすと交互
	const ps = [m.r.patch(9, 1, 1), m.r.patch(9, 2, 1), m.r.patch(9, 3, 1), m.r.patch(9, 4, 1), m.r.patch(9, 64, 1), m.r.patch(9, 128, 1), m.r.patch(9, 192, 1)];
	await tick();
	const near = m.made.map(w => w.got.filter(g => g.type === "patch" && g.npix >= 1 && g.npix <= 4).length);
	ok(near.includes(4) && near.includes(0), `近い番地は同じ worker へ（${near.join("・")}）`);
	const far = m.made.map(w => w.got.filter(g => g.type === "patch" && g.npix >= 64 && g.npix <= 192).length);
	ok(far[0] + far[1] === 3 && far[0] >= 1 && far[1] >= 1, `離れた番地は散る（${far.join("・")}）`);
	ok(m.made.every(w => w.got[0].cacheBytes === 96 * 1048576), "控えの予算は本数で割る（192 MB ÷ 2）");
	m.open(); const rs = await Promise.all(ps);
	ok(rs.every((p, k) => p.npix === [1, 2, 3, 4, 64, 128, 192][k]), "答えは頼んだ番地に戻る");
}
// 共通の worker（2026-12-10）：番地の worker が最も空いた worker より spill 件より多く抱えたら空いた方へ。load＝ほかの窓口（基図の組み立て）と分け合う数
{
	const m = mk(); m.gate.open = false;
	const ps = [1, 2, 3, 4].map(n => m.r.patch(9, n, 1));
	await tick();
	const got = m.made.map(w => w.got.filter(g => g.type === "patch").length);
	ok(got.join() === "3,1" || got.join() === "1,3", `番地の worker が 2 件多くなったら空いた方へ（${got.join("・")}）`);
	m.open(); await Promise.all(ps);
	const load = new Int32Array(2); load[0] = 5;   // worker 0 は基図の組み立てで塞がっている
	const m2 = mk({ load }); m2.gate.open = false;
	const ps2 = [m2.r.patch(9, 0, 1), m2.r.call("height", [1, 2])];   // height はすぐ返る＝残るのは patch の 1 件
	await tick();
	ok(m2.made[0].got.every(g => g.type === "init") && m2.made[1].got.filter(g => g.type !== "init").length === 2 && load[1] === 1, `分け合う数で塞がった worker を避ける（load ${[...load].join("・")}）`);
	m2.open(); await Promise.all(ps2);
	ok(load[0] === 5 && load[1] === 0, "答えが返れば分け合う数も戻る");
}
{
	const m = mk({ none: (o, n) => n === 5, fail: (o, n) => n === 6 });
	ok(await m.r.patch(9, 5, 1) === null, "標高の無い番地は null");
	ok(await m.r.patch(9, 6, 1).then(() => false, e => /boom/.test(e.message)), "失敗は失敗で返る");
	m.gate.open = false;
	const p = m.r.patch(9, 7, 1).then(() => "ok", e => e.message);
	await tick(); m.r.dispose();
	ok(await p === "disposed" && m.made.every(w => w.dead), "止めたら待ちは失敗で返り、worker も止まる");
	ok(await m.r.patch(9, 8, 1).then(() => false, () => true), "止めた後の頼みは失敗");
}
ok(mk({ noWorker: true }).r === null, "worker を作れなければ null");
{
	const m = mk(), tiles = new Map(); let show = null;
	const g = createHpxGround({ dem: m.r, concurrency: 4, renderer: { set(c, d) { if (c === "groundTile") { if (d.patch) tiles.set(d.key, d.patch); else tiles.delete(d.key); } else if (c === "groundShow") show = d; } } });
	const cam = { center: [138.7, 35.3], zoom: 11, pitch: 0, bearing: 0 };
	for (let i = 0; i < 60; i++) { g.update(cam, 1280, 800); await tick(); }
	const s = g.stats();
	ok(show && show.keys.length === s.want && s.pending === 0 && show.keys.every(k => tiles.get(k)?.ctl.length === 8), `createHpxGround がそのまま使える（${show?.keys.length} 枚）`);
}
{
	// 読み手の口を worker で呼ぶ（標高アトラスの標本化・1 点の標高）
	const m = mk(), d = hpxDemOfRemote(m.r);
	const r = await d.sample(new Float64Array([1, 2, 3]), new Float64Array([10, 20]), { order: 7, sea: true, signal: new AbortController().signal });
	ok(r.order === 7 && r.data instanceof Float32Array && r.data.length === 6 && r.data[0] === 11 && r.data[5] === 23 && r.sig === false, "sample＝格子の答えが返る（AbortSignal は運ばない）");
	ok(m.made.flatMap(w => w.transfers).some(t => t.length === 1), "標本の配列は transfer");
	ok(await d.height(1, 2, 3) === 6, "height が返る");
	const t = await d.tile(9, 4);
	ok(t.h.length === 3 && t.h[2] === 7 && m.made.every(w => w.dem.kept.length === 3), "tile＝写しを渡す（worker の控えは壊さない）");
	ok(d.tileSync(9, 4) === t && d.tileSync(9, 5) === undefined && Number.isNaN(d.heightSync(1, 2)), "読めている標高タイルはその場で返す・まだの物は「まだ無い」");
	const sent = m.made.flatMap(w => w.transfers).length;
	ok(await d.tile(9, 4) === t && m.made.flatMap(w => w.transfers).length === sent, "読めている標高タイルは worker を通さない");
	d.stats(); await tick(); await tick();
	ok(d.stats().fetched === 4, "stats＝1 つ前に聞いた値");
	ok(await m.r.call("mesh", []).then(() => false, e => /unknown call/.test(e.message)), "許していない口は呼べない");
	// 分け合う読み口の差し替え：地形の標高ソース（hpxdem-src）がそのまま worker 越しに読む
	setSharedHpxDemFactory(url => url === "https://example.test/remote/" ? d : null);
	ok(sharedHpxDem("https://example.test/remote") === d && sharedHpxDem("https://example.test/remote/") === d, "差し替えた読み口が返る（同じ置き場は同じ物）");
	ok(sharedHpxDem("https://example.test/local/") !== d && typeof sharedHpxDem("https://example.test/local/").tileSync === "function", "null を返した置き場は既定の読み口");
	const src = createHpxDemSource({ type: "equaltiles-dem", url: "https://example.test/remote/" });
	const c = await src.cell(138, 35, 1, 5);
	ok(c && c.width === 5 && c.data.length === 25 && Math.abs(c.data[0] - (138 + 36)) < 1e-4 && Math.abs(c.data[24] - (139 + 35)) < 1e-4, "標高ソースのセルが worker 越しに埋まる（row0＝北）");
	setSharedHpxDemFactory(null);
}
// ⑨ 別のスレッドへの口（port）：頁の main の陰影の材料を、描画の worker 越しに ground worker の同じ読み口で答える（2026-12-02）
{
	const lanes = [], spawn = () => { const w = { got: [], tr: [], onmessage: null, postMessage(m, t) { w.got.push(m); w.tr.push(t); } }; lanes.push(w); return w; };
	const r = remoteHpxGroundDem(spawn, "https://example.test/dem/", { workers: 2 });
	const ch = [new MessageChannel(), new MessageChannel(), new MessageChannel()];
	for (const c of ch) r.attach(c.port2);
	const ports = lanes.map(w => w.got.filter(m => m.type === "port"));
	ok(ports[0].length === 2 && ports[1].length === 1 && lanes.every(w => w.tr.slice(1).every((t, i) => t?.[0] === w.got[i + 1].port)), "attach：port を順に worker へ回し、transfer で渡す");
	for (const c of ch) { c.port1.close(); c.port2.close(); }
	r.dispose();
	// 本物の MessageChannel：port の向こうで serveHpxGroundPort（その thread の分け合う読み口）が答える
	let made = 0;
	const fake = { index: async () => ({ minOrder: 0, maxOrder: 9, width: 64 }), mercatorTile: async (z, x, y, n) => ({ h: new Float32Array(n * n).fill(z + x + y), n }), height: async (lon, lat) => lon * lat, patch: async () => null };
	setSharedHpxDemFactory(url => { made++; return url === "https://example.test/port/" ? fake : null; });
	const c = new MessageChannel(); serveHpxGroundPort(c.port2);
	const pr = remoteHpxGroundDem(() => hpxGroundPortLike(c.port1), "https://example.test/port/", { workers: 1 });
	const d = hpxDemOfRemote(pr);
	const t = await d.mercatorTile(12, 3, 4, 8), h = await d.height(2, 3);
	ok(t && t.n === 8 && t.h.length === 64 && t.h[0] === 19 && h === 6 && made === 1, "port 越しに mercatorTile・height が返る（読み口は 1 つ）");
	pr.dispose(); c.port2.close();
	setSharedHpxDemFactory(null);
}
process.exit(fails ? 1 : 0);
