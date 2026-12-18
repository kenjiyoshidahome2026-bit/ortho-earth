// t-hpx-ground: タイル単位の地面の出し入れ（src/hpxground.ts）。偽の読み手と偽の描き手で、出す集合の決まりを縛る。
// 守るもの＝①1 枚も出来ていない間は何も出さない ②出来た物から出す・重なりを作らない ③視点を寄せた時、子が出来るまで親を出し続ける（穴を作らない）
// ④要らなくなった物は上限を越えたら捨てる（描き手にも伝える）⑤引いた視点では出さない ⑥標高の無い番地は頼み直さない ⑦穴なく覆っているか（full）
// node tests/hpx-ground.mjs
const { createHpxGround } = await import("../src/hpxground.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const tick = () => new Promise(r => setTimeout(r, 0));
const mk = (extra = {}) => {
	const gate = { open: true, waiters: [] }, calls = [], tiles = new Map(); let show = null, patches = 0;
	const dem = { index: async () => ({ minOrder: 2, maxOrder: 9, width: 512 }),
		patch: async (order, npix, err) => { patches++; calls.push({ order, npix, err }); if (!gate.open) await new Promise(r => gate.waiters.push(r)); if (extra.none?.(order, npix)) return null;
			return { order, npix, demOrder: Math.min(order, 9), origin: [0, 0], hq: new Uint16Array(4), hBase: 0, hStep: 1, geoN: 2, ctl: new Float32Array(8), ctlN: 2, skirt: true, tex: new Uint16Array(16), texN: 2, nTri: 2, hMin: 0, hMax: 1, maxError: err }; } };
	const renderer = { set(cmd, d) { if (cmd === "groundTile") { if (d.patch) tiles.set(d.key, d.patch); else tiles.delete(d.key); } else if (cmd === "groundShow") show = d; } };
	const g = createHpxGround({ dem, renderer, ...extra.opts });
	return { g, gate, calls, tiles, get show() { return show; }, get patches() { return patches; }, open() { gate.open = true; for (const r of gate.waiters.splice(0)) r(); } };
};
const cam = (zoom, lon = 138.7, lat = 35.3, pitch = 0) => ({ center: [lon, lat], zoom, pitch, bearing: 0 });
const settle = async (m, c, n = 40) => { for (let i = 0; i < n; i++) { m.g.update(c, 1280, 800); await tick(); } };
const overlap = keys => { const ts = keys.map(k => k.split("/").map(Number)); for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) { const [a, b] = ts[i][0] <= ts[j][0] ? [ts[i], ts[j]] : [ts[j], ts[i]]; if (Math.floor(b[1] / 4 ** (b[0] - a[0])) === a[1]) return true; } return false; };
{
	const m = mk(); m.gate.open = false;
	await settle(m, cam(11), 6);
	ok(m.show === null && m.g.stats().want > 0 && m.g.stats().pending > 0, `出来るまで何も出さない（欲しい ${m.g.stats().want} 枚・待ち ${m.g.stats().pending}）`);
	ok(m.calls.length === 2, "同時に作るのは 2 枚まで");
	m.open(); m.gate.open = true; await settle(m, cam(11));
	const s = m.g.stats();
	ok(m.show && m.show.keys.length === s.want && s.pending === 0 && !overlap(m.show.keys) && Math.abs(m.show.under - (30 + Math.max(...m.show.keys.map(k => SIDE(+k.split("/")[0]) / 512 * 1.5)))) < 1e-6, `出来たら全部出す（${m.show?.keys.length} 枚・重なりなし・下げる量 ${m.show.under.toFixed(0)} m＝30 m＋許す誤差）`);
	ok(m.show.keys.every(k => m.tiles.has(k)), "出す物は描き手に渡してある");
	const e = m.calls.find(c => c.order === 9);
	ok(!e || Math.abs(e.err - SIDE(9) / 512 * 0.5) < 1e-6, "誤差＝その段の 1 画素の半分");
	function SIDE(k) { return 6371008.8 * Math.sqrt(Math.PI / 3) / 2 ** k; }
	// 寄せる：子が出来るまで親を出し続ける
	const before = m.show.keys.slice(); m.gate.open = false;
	await settle(m, cam(13), 4);
	ok(m.show.keys.length > 0 && m.show.keys.every(k => before.includes(k)), "寄せた直後＝子が出来るまで前のタイルを出し続ける");
	m.open(); m.gate.open = true; await settle(m, cam(13), 80);
	const top = ks => Math.max(...ks.map(k => +k.split("/")[0]));
	ok(m.g.stats().pending === 0 && !overlap(m.show.keys) && top(m.show.keys) > top(before) && !m.show.keys.some(k => before.includes(k)), `子が出来たら入れ替わる（段 ${top(before)} → ${top(m.show.keys)}）`);
	await settle(m, cam(6), 3);
	ok(m.show === null, "引いた視点（z6）では出さない");
	m.g.clear(); ok(m.tiles.size === 0, "clear＝描き手の物も全部捨てる");
}
{
	const m = mk({ opts: { cacheMax: 4 } });
	await settle(m, cam(11)); const n1 = m.tiles.size;
	await settle(m, cam(11, 120, 20)); await settle(m, cam(11, 100, 0));
	const st = m.g.stats();
	ok(m.tiles.size <= Math.max(4, st.shown + st.back) && m.tiles.size < n1 * 3, `上限を越えたら出していない物を捨てる（持ち ${m.tiles.size}・出し ${st.shown}・先に作った親 ${st.back} は残す）`);
}
{
	const m = mk({ none: () => true });
	await settle(m, cam(11)); const n = m.patches; await settle(m, cam(11), 10);
	ok(m.show === null && m.patches === n && n > 0, "標高の無い番地は頼み直さない");
}
{
	// 引く：親を先に作ってあるので、作り待ちなしで粗い段へ入れ替わる（z9 を跨いで引く途中の淡い四角＝2026-12-04 実機）
	const m = mk({ opts: { minZoom: 6 } });
	await settle(m, cam(10, 138.7, 35.3, 0.7), 80);
	const top = ks => Math.max(...ks.map(k => +k.split("/")[0]));
	const was = top(m.show.keys), n = m.patches; m.gate.open = false;
	m.g.update(cam(9, 138.7, 35.3, 0.7), 1280, 800); await tick();
	const fresh = m.show.keys.filter(k => +k.split("/")[0] < was).length;
	ok(fresh > 0 && !overlap(m.show.keys), `引いた直後に、先に作った親が出る（段 ${was} → ${top(m.show.keys)}・親 ${fresh} 枚・新しく頼んだ ${m.patches - n}）`);
	const m2 = mk({ opts: { minZoom: 6, prefetchParents: false } });
	await settle(m2, cam(10, 138.7, 35.3, 0.7), 80); const n2 = m2.patches;
	ok(m.patches - 0 > n2, `親を作る分だけ多く作る（${n2} → ${n}）`);
	m.open();
	await settle(m, cam(6.5, 10, 46, 1.2), 200);
	ok(m.show && m.show.under <= 400 && m.show.keys.some(k => +k.split("/")[0] <= 4), `引いて地平線に粗い段（Norder ≤4）が在っても、下げる量は 400 m まで（${m.show?.under.toFixed(0)} m）＝低地が海の下に沈まない`);
	const b = m.g.stats().built; await settle(m, cam(6.5, 10, 46, 1.2), 40);
	ok(m.g.stats().built === b, `落ち着いたら作り直さない（built ${b} のまま）`);
}
{
	// 穴なく覆っているか（full）＝描き手が標高アトラスの地形を描かなくてよいか（2026-12-09）
	const m = mk(); await settle(m, cam(11));
	ok(m.show?.full === true, "全部出来たら full");
	m.gate.open = false; m.g.update(cam(12.5), 1280, 800); await tick();
	ok(m.show?.full === true && m.g.stats().missing > 0, `寄せた直後（子が作り待ち・親が覆う）も full（待ち ${m.g.stats().missing} 枚）`);
	m.g.update(cam(12.5, 100, 0), 1280, 800); await tick();
	ok(!m.show || m.show.full !== true, "出来ていない所へ飛んだ（何も覆っていない）＝full でない");
	const m2 = mk({ none: (o, n) => n % 3 === 0 }); await settle(m2, cam(11));
	ok(m2.show && m2.show.full !== true, "標高の無い番地が混ざる＝full でない（そこはアトラスが要る）");
}
process.exit(fails ? 1 : 0);
