// t-hpx-ground-remote: 地面を作る仕事を別の worker へ出す窓口（src/hpxground-remote.ts）。偽の worker（同じスレッドで serveHpxGround を呼ぶ）で縛る。
// 守るもの＝①窓口は読み手と同じ答えを返す（番地・配列）②配列は transfer の一覧に入る ③手の空いた worker へ配る ④標高の無い番地は null ⑤失敗は失敗で返る
// ⑥止めたら待っている頼みは失敗で返り worker も止まる ⑦worker を作れなければ null（呼び手は同じスレッドへ戻す）⑧createHpxGround がそのまま使える
// node tests/hpx-ground-remote.mjs
const { serveHpxGround, remoteHpxGroundDem } = await import("../src/hpxground-remote.ts");
const { createHpxGround } = await import("../src/hpxground.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const tick = () => new Promise(r => setTimeout(r, 0));
const patchOf = (order, npix, err) => ({ order, npix, demOrder: Math.min(order, 9), origin: [1, 2], pos: new Float32Array([order, npix, err, 0, 0, 0, 0, 0, 0]), grad: new Float32Array(6), skirt: new Uint8Array(3), idx: new Uint32Array([0, 1, 2]), nTri: 1, nSkirtTri: 0, hMin: 0, hMax: 1, maxError: err });
function mk(o = {}) {
	const made = [], gate = { open: true, waiters: [] };
	const spawn = () => {
		if (o.noWorker) return null;
		const w = { n: made.length, got: [], transfers: [], dead: false, onmessage: null, onerror: null, terminate() { w.dead = true; } };
		const dem = { index: async () => ({ minOrder: 2, maxOrder: 9, width: 512 }),
			patch: async (order, npix, err) => { if (!gate.open) await new Promise(r => gate.waiters.push(r)); if (o.fail?.(order, npix)) throw new Error("boom"); return o.none?.(order, npix) ? null : patchOf(order, npix, err); } };
		const serve = serveHpxGround((m, t) => { w.transfers.push(t); queueMicrotask(() => { if (!w.dead) w.onmessage?.({ data: structuredClone(m, { transfer: t }) }); }); }, url => { w.url = url; return dem; });
		w.postMessage = m => { w.got.push(m); serve(structuredClone(m)); };
		made.push(w); return w;
	};
	const r = remoteHpxGroundDem(spawn, "https://example.test/dem/", { workers: o.workers ?? 2 });
	return { r, made, gate, open() { gate.open = true; for (const f of gate.waiters.splice(0)) f(); } };
}
{
	const m = mk();
	ok(m.r && m.r.workers === 2 && m.made.every(w => w.got[0].type === "init" && w.url === "https://example.test/dem/"), "worker 2 本・初めに置き場を伝える");
	const i = await m.r.index(); ok(i.width === 512 && i.maxOrder === 9, "index が返る");
	const p = await m.r.patch(9, 1234, 7.5, { maxOrder: 9 });
	ok(p && p.order === 9 && p.npix === 1234 && p.pos[0] === 9 && p.pos[1] === 1234 && p.pos[2] === 7.5 && p.idx.length === 3 && p.origin[0] === 1, "patch＝読み手と同じ答え");
	const t = m.made.flatMap(w => w.transfers).find(t => t.length);
	ok(t && t.length === 4, "配列 4 本は transfer で渡す（写しを作らない）");
	m.gate.open = false;
	const ps = [m.r.patch(9, 1, 1), m.r.patch(9, 2, 1), m.r.patch(9, 3, 1), m.r.patch(9, 4, 1)];
	await tick();
	const n = m.made.map(w => w.got.filter(g => g.type === "patch" && g.npix <= 4).length);
	ok(n[0] === 2 && n[1] === 2, `手の空いた方へ配る（${n.join("・")}）`);
	m.open(); const rs = await Promise.all(ps);
	ok(rs.every((p, k) => p.npix === k + 1), "答えは頼んだ番地に戻る");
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
	ok(show && show.keys.length === s.want && s.pending === 0 && show.keys.every(k => tiles.get(k)?.pos.length === 9), `createHpxGround がそのまま使える（${show?.keys.length} 枚）`);
}
process.exit(fails ? 1 : 0);
