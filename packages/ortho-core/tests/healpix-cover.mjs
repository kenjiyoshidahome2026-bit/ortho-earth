// t-healpix-cover: HEALPix のタイル選び（src/healpix-cover.ts）の検定。
// 守るもの：選んだタイルは重ならない（祖先と子孫が同居しない）／画面に映る地面の点はどれかのタイルに入る（抜け無し）／近い所ほど細かい段／枚数がメルカトルの選抜と同じ桁／sticky でばたつかない
import { selectHpxLOD, tiltLod } from "../src/healpix-cover.ts";
import { selectLOD } from "../src/tilecover.ts";
import { cameraState, unproject } from "../src/camera.ts";
import { lonLatToNest, hpxId } from "../src/healpix.ts";
import { healpixGrid } from "../src/tilegrid.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const W = 1600, H = 1000, OPT = { minOrder: 0, maxOrder: 12, tilePx: 560 };
const cams = [
	["東京・真上・z15", { center: [139.767, 35.681], zoom: 15, pitch: 0, bearing: 0 }],
	["東京・真上・z11", { center: [139.767, 35.681], zoom: 11, pitch: 0, bearing: 0 }],
	["東京・傾き 60°・z14", { center: [139.767, 35.681], zoom: 14, pitch: 1.05, bearing: 0.6 }],
	["日本全体・z5", { center: [137, 37], zoom: 5, pitch: 0, bearing: 0 }],
	["地球全体・z1.5", { center: [137, 20], zoom: 1.5, pitch: 0, bearing: 0 }],
	["日付変更線・z7", { center: [179.9, -17], zoom: 7, pitch: 0.4, bearing: 2 }],
	["北極・z4", { center: [30, 89], zoom: 4, pitch: 0, bearing: 0 }],
	["面の継ぎ目（経度 135°・赤道）・z9", { center: [135, 0], zoom: 9, pitch: 0.8, bearing: 1 }],
];
for (const [name, cam] of cams) {
	const sel = selectHpxLOD(cam, W, H, OPT), st = cameraState(cam, W, H);
	// 重なりなし
	const ids = new Set(sel.map(t => hpxId(t.order, t.npix))); let overlap = 0;
	for (const t of sel) for (let o = t.order - 1, n = Math.floor(t.npix / 4); o >= 0; o--, n = Math.floor(n / 4)) if (ids.has(hpxId(o, n))) overlap++;
	// 抜け無し：画面の乱数の点 2000 個
	let miss = 0, hit = 0;
	for (let i = 0; i < 2000; i++) { const ll = unproject(st, rnd() * W, rnd() * H); if (!ll) continue; hit++; let found = false; for (let o = 0; o <= 12 && !found; o++) found = ids.has(hpxId(o, lonLatToNest(ll[0], ll[1], o))); if (!found) miss++; }
	const orders = sel.map(t => t.order), lo = Math.min(...orders), hi = Math.max(...orders), merc = selectLOD(cam, W, H, { minZ: 0, maxZ: 16, tilePx: 560 }).length;
	const home = sel.find(t => t.npix === lonLatToNest(cam.center[0], cam.center[1], t.order));
	const why = [sel.length > 0, ids.size === sel.length, overlap === 0, miss === 0, hit > 40, !!home];
	ok(why.every(Boolean), `${name}：${sel.length} 枚（N${lo}〜N${hi}・メルカトルの選抜は ${merc} 枚）・重なり 0・抜け 0／${hit} 点・注視点は N${home?.order}${why.every(Boolean) ? "" : " " + why.join()}`);
	if (sel.length > merc * 4 + 40 || sel.length > 400) { console.error("  ✗ 枚数が多すぎる"); fails++; }
}
{
	// 段は zoom に合う：真上の z15 → 注視点は N12（zoom − 3）・z11 → N8 前後
	const at = z => { const cam = { center: [139.767, 35.681], zoom: z, pitch: 0, bearing: 0 }; return selectHpxLOD(cam, W, H, OPT).find(t => t.npix === lonLatToNest(139.767, 35.681, t.order)).order; };
	const o15 = at(15), o11 = at(11), o7 = at(7);
	ok(o15 === 12 && Math.abs(o11 - 8) <= 1 && Math.abs(o7 - 4) <= 1 && healpixGrid.styleZoom({ order: o11, npix: 0 }) >= 10, `注視点の段：z15 → N${o15}・z11 → N${o11}・z7 → N${o7}（zoom − 3 の前後）`);
	// 傾けると遠くは粗い
	const tilt = selectHpxLOD({ center: [139.767, 35.681], zoom: 14, pitch: 1.2, bearing: 0 }, W, H, OPT), os = tilt.map(t => t.order);
	ok(Math.max(...os) - Math.min(...os) >= 2, `傾き 69°：近くは N${Math.max(...os)}・遠くは N${Math.min(...os)}`);
	// 範囲：maxOrder で止まる・minOrder より粗くならない
	const cl = selectHpxLOD({ center: [139.767, 35.681], zoom: 15, pitch: 0, bearing: 0 }, W, H, { minOrder: 4, maxOrder: 9 });
	ok(cl.every(t => t.order >= 4 && t.order <= 9) && cl.some(t => t.order === 9), "段の範囲（minOrder〜maxOrder）を守る");
	ok(selectHpxLOD({ center: [139.767, 35.681], zoom: 15, pitch: 0, bearing: 0 }, W, H, { ...OPT, maxTiles: 6 }).length <= 6, "maxTiles で頭打ち");
}
{
	// sticky：割る境のすぐ下まで引いても、前回割ったタイルは割ったまま
	const key = s => s.map(t => `${t.order}/${t.npix}`).sort().join();
	let flipZ = 0;
	for (let z = 12; z > 10; z -= 0.01) { const a = selectHpxLOD({ center: [139.767, 35.681], zoom: z, pitch: 0, bearing: 0 }, W, H, OPT), b = selectHpxLOD({ center: [139.767, 35.681], zoom: z - 0.01, pitch: 0, bearing: 0 }, W, H, OPT); if (Math.max(...a.map(t => t.order)) !== Math.max(...b.map(t => t.order))) { flipZ = z; break; } }
	const cam = { center: [139.767, 35.681], zoom: flipZ - 0.01, pitch: 0, bearing: 0 }, split = new Set();
	selectHpxLOD({ ...cam, zoom: flipZ }, W, H, { ...OPT, splitOut: split });
	const plain = selectHpxLOD(cam, W, H, OPT), held = selectHpxLOD(cam, W, H, { ...OPT, sticky: split });
	ok(flipZ > 0 && split.size > 0 && key(plain) !== key(held) && Math.max(...held.map(t => t.order)) > Math.max(...plain.map(t => t.order)), `sticky：段が切り替わる zoom（${flipZ.toFixed(2)}）のすぐ下でも、割ったタイルは割ったまま`);
	ok(selectHpxLOD({ center: [0, 0], zoom: 3, pitch: 0, bearing: 0 }, 0, 0, OPT).length >= 0, "画面の大きさ 0 でも落ちない");
}
{
	// near（一番手前の所の縮尺で測る）：真上は同じ答え・傾けると、画面の同じ高さの行で中央だけ粗い段になる楔が浅くなる（行の中の段の差が、楔の先のある行で無くなる）・重なりなし
	const key = s => s.map(t => `${t.order}/${t.npix}`).sort().join(), W2 = 1280, H2 = 800, O = { minOrder: 4, maxOrder: 12 };
	for (const z of [15, 13, 10, 6]) { const c = { center: [139.767, 35.681], zoom: z, pitch: 0, bearing: 0 }; ok(key(selectHpxLOD(c, W2, H2, O)) === key(selectHpxLOD(c, W2, H2, { ...O, near: true })), `near：真上（z${z}）は同じ答え`); }
	const cam = { center: [139.767, 35.681], zoom: 15, pitch: Math.PI / 3, bearing: 0 }, st = cameraState(cam, W2, H2);
	const rowsMixed = near => { const sel = selectHpxLOD(cam, W2, H2, { ...O, near }), ids = new Set(sel.map(t => hpxId(t.order, t.npix))); let n = 0;
		for (let iy = 8; iy <= 20; iy++) { const os = new Set(); for (let ix = 0; ix <= 40; ix++) { const ll = unproject(st, ix / 40 * W2, iy / 20 * H2); if (!ll) continue; for (let o = 12; o >= 0; o--) if (ids.has(hpxId(o, lonLatToNest(ll[0], ll[1], o)))) { os.add(o); break; } } if (os.size > 1) n++; } return { n, len: sel.length, ids }; };
	const a = rowsMixed(false), b = rowsMixed(true);
	ok(a.n >= 1 && b.n === 0, `near：60° の z15 で、画面の下 6 割の行に粗い段の楔が残らない（段が混ざる行 ${a.n} → ${b.n}）`);
	ok(b.len > a.len && b.len < a.len * 1.6, `near：枚数の増えは 6 割まで（${a.len} → ${b.len}）`);
	let overlap = 0;
	const selN = selectHpxLOD(cam, W2, H2, { ...O, near: true }), idsN = new Set(selN.map(t => hpxId(t.order, t.npix)));
	for (const t of selN) for (let o = t.order - 1, n = Math.floor(t.npix / 4); o >= 0; o--, n = Math.floor(n / 4)) if (idsN.has(hpxId(o, n))) overlap++;
	ok(overlap === 0, "near：重なりなし");
}
{	// 高い地面（南極の氷 3 km）：画面の下端に映る地面の点は、リフト球（groundR）を渡せば必ずどれかのタイルに入る。海面で測ると下端のタイルが「画面の外」で落ちた（2026-12-04 実機の灰色の三角）
	const Rg = 1 + 3000 / 6371008.8, W = 1280, H = 800, missOf = gr => {
		let miss = 0, tot = 0;
		for (const [lon, lat, z, p, b] of [[0, -89.5, 11, 55, 0], [0, -89.9, 11, 55, 180], [90, -88, 11, 55, 90], [0, -89, 9, 55, 0], [0, -89.95, 11, 20, 0], [0, -89.95, 11, 55, 0]]) {
			const cam = { center: [lon, lat], zoom: z, pitch: p * Math.PI / 180, bearing: b * Math.PI / 180 }, st = cameraState(cam, W, H);
			const sel = selectHpxLOD(cam, W, H, { minOrder: 2, maxOrder: 12, maxTiles: 96, groundR: gr });
			for (let y = H * 0.9; y <= H; y += 8) for (let x = 0; x <= W; x += 32) { const ll = unproject(st, x, y, Rg); if (!ll) continue; tot++; if (!sel.some(t => lonLatToNest(ll[0], ll[1], t.order) === t.npix)) miss++; }
		}
		return [miss, tot];
	};
	const [m1, t1] = missOf(1), [m2, t2] = missOf(Rg);
	ok(m1 > 0 && m2 === 0, `高い地面の下端は、海面で測ると抜け（${m1}/${t1} 点）・リフト球で測れば抜けない（${m2}/${t2}）`);
	const cam = { center: [139.7, 35.7], zoom: 12, pitch: 0, bearing: 0 };
	ok(JSON.stringify(selectHpxLOD(cam, W, H, { maxOrder: 14 })) === JSON.stringify(selectHpxLOD(cam, W, H, { maxOrder: 14, groundR: 1 })), "リフト球が 1（真上・海面）なら今までと同じ");
}
{
	// 低い目の地平線ぎわ（2026-12-05・大阪 z19.06 75°）：格子の空の行と地面の行の間に 0.7〜29 km の地面が入り、そこのタイルが選ばれず奥の陸が抜けた
	let miss = 0, tot = 0;
	for (const [z, p] of [[19.06, 75], [17.87, 75], [20, 80], [16, 82]]) {
		const cam = { center: [135.47094, 34.68524], zoom: z, pitch: p * Math.PI / 180, bearing: -12 * Math.PI / 180 }, st = cameraState(cam, W, H);
		const sel = selectHpxLOD(cam, W, H, { minOrder: 5, maxOrder: 13 });
		for (let y = 0; y <= H * 0.4; y += 0.5) for (let x = 0; x <= W; x += 40) { const ll = unproject(st, x, y); if (!ll) continue; tot++; if (!sel.some(t => lonLatToNest(ll[0], ll[1], t.order) === t.npix)) miss++; }
	}
	ok(tot > 100 && miss === 0, `低い目で地平線の手前の地面に抜けが無い（${miss}/${tot} 点）`);
}
{	// 中ズームで傾けた時の段の緩和（tiltLod・試し ?tilt=1）：既定は切＝選びは今まで通り・A は注視点の段より細かくしない・B/C は奥ほど粗く
	const cam = { center: [7.75, 46.02], zoom: 12, pitch: 75 * Math.PI / 180, bearing: 0, dpr: 1 };
	const sel = o => { Object.assign(tiltLod, { a: false, b: 0, b0: 1, c: false, cPitch: 60, cK: 8 }, o); const r = selectHpxLOD(cam, W, H, { ...OPT, zOrder: ZO }); Object.assign(tiltLod, { a: false, b: 0, c: false }); return r; };
	const ZO = z => { let o = 0; while (Math.sqrt(Math.PI / 3) / 2 ** o * 2 ** z * 512 / (2 * Math.PI) > OPT.tilePx) o++; return o; };   // 段の z（基図・地面が渡す）
	const rasterA = (() => { Object.assign(tiltLod, { a: true }); const r = selectHpxLOD(cam, W, H, OPT); tiltLod.a = false; return r; })();
	const key = l => l.map(t => hpxId(t.order, t.npix)).sort().join();
	const off = sel({}), plain = selectHpxLOD(cam, W, H, { ...OPT, zOrder: ZO }), abc = sel({ a: true, b: 2, c: true });
	const top = l => Math.max(...l.map(t => t.order)), oc = (() => { let o = 0; while (Math.sqrt(Math.PI / 3) / 2 ** o * 2 ** cam.zoom * 512 / (2 * Math.PI) > OPT.tilePx) o++; return o; })();
	ok(key(off) === key(plain), "tiltLod が切＝選びは今まで通り");
	ok(top(abc) <= oc && top(plain) > oc, `A：注視点の段（N${oc}）より細かくしない（切 N${top(plain)}→ N${top(abc)}）`);
	ok(key(rasterA) === key(selectHpxLOD(cam, W, H, OPT)), "A は段の z を渡さない呼び手（陰影などのラスター）には掛けない");
	ok(abc.length < plain.length, `A・B・C で枚数が減る（${plain.length} → ${abc.length}）`);
}
{	// 寄った視点（z15 以上）では tiltLod を使わない＝基本の z のまま（2026-12-17 エジプト z18.88・75°・方位 70 で N12 が消え、建物と細い道が消えた）
	const cam = { center: [32.65762, 26.18234], zoom: 18.88, pitch: 75 * Math.PI / 180, bearing: 70 * Math.PI / 180, dpr: 1 };
	const key = l => l.map(t => hpxId(t.order, t.npix)).sort().join();
	const plain = selectHpxLOD(cam, W, H, OPT);
	Object.assign(tiltLod, { a: true, b: 2, c: true, zMax: 15 }); const on = selectHpxLOD(cam, W, H, OPT);
	Object.assign(tiltLod, { zMax: 99 }); const forced = selectHpxLOD(cam, W, H, OPT);
	Object.assign(tiltLod, { a: false, b: 0, c: false, zMax: 15 });
	ok(key(on) === key(plain), "z15 以上では傾きの緩和を使わない（選びは今まで通り）");
	// 上限を外しても、目の真下を含むタイルは粗くしない（距離は縁と真下で測る・角と中心だけだと寄った時に真下が「遠い」と出た）
	const foot = (() => { const st = cameraState(cam, W, H), E = st.eye, r = Math.hypot(...E); return [Math.atan2(E[2], E[0]) * 180 / Math.PI, Math.asin(E[1] / r) * 180 / Math.PI]; })();
	const under = l => l.find(t => lonLatToNest(foot[0], foot[1], t.order) === t.npix)?.order;
	ok(under(forced) === under(plain), `目の真下のタイルの段は同じ（N${under(plain)} → N${under(forced)}）`);
}
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
