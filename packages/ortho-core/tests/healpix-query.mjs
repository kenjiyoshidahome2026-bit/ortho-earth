// t-healpix-query: EqualTiles への点の問い合わせ（src/healpix-query.ts＝画面から地名や建物を選ぶ）の検定。
// 守るもの＝「面が違っても選べる」：両極・3 面しか集まらない角・4 面の角・面の辺をまたいで置いた地名・道・建物を、反対の面の側から押しても当てる。
// 焼き（hpxTileGeoms／hpxWholeTile＝建物は重心のタイルに丸ごと）→ 解読 → 偽の読み口（最大の段より細かい所は祖先）→ 問い合わせ、を通し、元の経緯度から測った答えと比べる。
import { encodeHpxVt, hpxTileGeoms, hpxWholeTile, hpxTilePointLonLat } from "../src/healpixvt.ts";
import { hpxParent, hpxZToLat, hpxIsAuthalic, setHpxAuthalic } from "../src/healpix.ts";
import { hpxDiscCells, hpxEcef } from "../src/healpix-near.ts";
import { queryHpxTiles } from "../src/healpix-query.ts";
import { drawnHeight } from "../src/bldrise.ts";
import { decodeTile, loadTileFormat } from "../src/decode.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
globalThis.self ??= globalThis;
await loadTileFormat("mvt");
const was = hpxIsAuthalic();
let seed = 99; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const D2R = Math.PI / 180, ORDER = 16;
// 点 c から東へ e m・北へ n m（c の接平面の上で動かして楕円体へ戻す＝極でも続いている。極の「東」は経度 c[0] の向きで決まる）
const A = 6378137, E2 = (1 / 298.257223563) * (2 - 1 / 298.257223563);
const off = (c, e, n) => {
	const p = hpxEcef(c[0], c[1]), l = c[0] * D2R, f = c[1] * D2R;
	const x = p[0] - Math.sin(l) * e - Math.sin(f) * Math.cos(l) * n, y = p[1] + Math.cos(l) * e - Math.sin(f) * Math.sin(l) * n, z = p[2] + Math.cos(f) * n;
	const r = Math.hypot(x, y); let lat = Math.atan2(z, r * (1 - E2));
	for (let i = 0; i < 6; i++) { const s2 = Math.sin(lat), N = A / Math.sqrt(1 - E2 * s2 * s2); lat = Math.atan2(z + E2 * N * s2, r); }
	return [r < 1e-9 ? c[0] : Math.atan2(y, x) / D2R, lat / D2R];
};
// 押した点の接平面の m（検定の答え＝元の経緯度から）
const enu = (q, p) => { const a = hpxEcef(q[0], q[1]), b = hpxEcef(p[0], p[1]), l = q[0] * D2R, f = q[1] * D2R, d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	return [-Math.sin(l) * d[0] + Math.cos(l) * d[1], -Math.sin(f) * Math.cos(l) * d[0] - Math.sin(f) * Math.sin(l) * d[1] + Math.cos(f) * d[2]]; };
// 焼き手は辺を経緯度の上で割って面へ置く（healpixvt.ts の hpxSplitFaces）＝データの辺は経緯度で真っ直ぐ。答えも同じ決まりで、辺を経緯度で細かく割ってから測る
const dense = (pts, closed) => { const out = [], m = closed ? pts.length : pts.length - 1; for (let i = 0; i < m; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; let d = b[0] - a[0]; d -= Math.round(d / 360) * 360; for (let k = 0; k < 400; k++) out.push([a[0] + d * k / 400, a[1] + (b[1] - a[1]) * k / 400]); } if (!closed) out.push(pts[pts.length - 1]); return out; };
const segD = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0; return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]); };
const inPoly = (p, r) => { let ins = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) ins = !ins; } return ins; };

const style = { layers: [
	{ id: "roads", type: "line", "source-layer": "roads", paint: { "line-width": 4 } },
	{ id: "places", type: "symbol", "source-layer": "places", filter: ["has", "name"] },
] };

for (const mode of [false, true]) {
	setHpxAuthalic(mode);
	const name = mode ? "authalic" : "geodetic", lat23 = hpxZToLat(2 / 3);
	const sites = [["北極", [0, 90]], ["南極", [0, -90]], ["3 面の角 N0/E0/N1 の下", [90, lat23]], ["3 面の角 S", [180, -lat23]], ["4 面の角", [45, 0]], ["面の辺 N0/N1", [90, 60]], ["面の中（比べ）", [0, -lat23 / 2]]];
	for (const [label, s0] of sites) {
		const s = Math.abs(s0[1]) === 90 ? s0 : s0;
		// 置く物：境をまたぐ建物（80 m 角・中心は境のすぐ横）・境をまたぐ道・境の向こう 6 m の地名
		// 極では建物が極を囲まないように少し離す（極を囲む多角形は面の座標の続きで書けない＝焼き手の hpxWholeTile の外の話）
		const pole = Math.abs(s[1]) === 90, bc = pole ? off(s, 70, 0) : off(s, 25, -15), bld = [off(bc, -40, -40), off(bc, 40, -40), off(bc, 40, 40), off(bc, -40, 40)];
		const road = [off(s, -300, 70), off(s, 300, 90)], place = off(s, 6, 3);
		const tiles = new Map(), put = (t, layer, f) => { const k = `${t.order}/${t.npix}`; const m = tiles.get(k) ?? tiles.set(k, new Map()).get(k); (m.get(layer) ?? m.set(layer, []).get(layer)).push(f); };
		const whole = hpxWholeTile({ type: "polygon", coords: [bld] }, ORDER);
		// 焼き手と同じ：丸ごと入らない形（極を囲む・面の外へ大きくはみ出す）はタイルで切る（同じ id の欠片）
		for (const t of whole ? [whole] : hpxTileGeoms({ type: "polygon", coords: [bld] }, ORDER)) put(t, "buildings", { id: 7, type: "polygon", parts: t.parts, props: { name: "B", height: 30 } });
		for (const t of hpxTileGeoms({ type: "line", coords: [road] }, ORDER)) put(t, "roads", { id: 5, type: "line", parts: t.parts, props: { name: "R" } });
		for (const t of hpxTileGeoms({ type: "point", coords: [[place]] }, ORDER)) put(t, "places", { id: 3, type: "point", parts: t.parts, props: { name: "P" } });
		const enc = new Map([...tiles].map(([k, m]) => [k, encodeHpxVt([...m].map(([n, features]) => ({ name: n, features })))]));
		// 総当たりの答え：焼いたタイルを全部解いて（被覆で選ばず）、頂点を押した点の接平面へ置いて測る
		const all = [...enc].map(([k, b]) => { const [o, np] = k.split("/").map(Number); return { o, np, d: decodeTile(b, null, "mvt") }; });
		const brute = (click, mPerPx) => {
			const r = new Set();
			for (const { o, np, d } of all) for (const [ln, lay] of Object.entries(d)) for (const f of lay.features) {
				const c = f.geom.coords, pts = []; for (let i = 0; i < c.length; i += 2) pts.push(enu(click, Array.from(hpxTilePointLonLat(o, np, c[i], c[i + 1], lay.extent))));
				if (ln === "buildings") { let s0 = 0; let ins = false; for (const e of f.geom.ends) { if (inPoly([0, 0], pts.slice(s0 / 2, e / 2))) ins = !ins; s0 = e; } if (ins) r.add("buildings"); }
				else if (ln === "places") { if (pts.some(p => Math.hypot(p[0], p[1]) <= 8 * mPerPx)) r.add("places"); }
				else { let s0 = 0; for (const e of f.geom.ends) { const q = pts.slice(s0 / 2, e / 2); for (let i = 1; i < q.length; i++) if (segD([0, 0], q[i - 1], q[i]) <= 2 * mPerPx) r.add("roads"); s0 = e; } }
			}
			return r;
		};
		let calls = 0, badAll = 0;
		const source = { async nearest(order, npix, _s, need) { calls++; while (order > ORDER) { order--; npix = hpxParent(npix); } const b = enc.get(`${order}/${npix}`); return b ? { order, npix, data: decodeTile(b, need, "mvt") } : { order, npix, data: { __empty: true } }; } };
		// 今描いているタイル：周り 1.5 km の Norder 17（最大の段より細かい＝祖先を引く）
		const shown = hpxDiscCells(s[0], s[1], 1500, ORDER + 1).map(npix => ({ order: ORDER + 1, npix }));
		const cache = new Map();
		let bad = 0, n = 0, hitsB = 0, hitsR = 0, hitsP = 0;
		const faces = new Set();
		for (let t = 0; t < 160; t++) {
			// 押す所：建物・道・地名の周り（当たりと外れの両方が出る近さ）を順に
			const rd = dense(road, false), aim = [bc, rd[rd.length >> 1], place][t % 3], spread = [70, 12, 20][t % 3];
			const click = off(aim, (rnd() - 0.5) * 2 * spread, (rnd() - 0.5) * 2 * spread), mPerPx = 0.5 + rnd() * 1.5;
			const got = await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: click, mPerPx, buildings: { layer: "buildings" }, cache });
			const ids = new Set(got.map(f => f.layer.id));
			const br = brute(click, mPerPx);
			for (const L of ["buildings", "roads", "places"]) if (br.has(L) !== ids.has(L)) badAll++;
			const pB = dense(bld, true).map(p => enu(click, p)), pR = dense(road, false).map(p => enu(click, p)), pP = enu(click, place);
			const dR = Math.min(...pR.slice(1).map((a, i) => segD([0, 0], pR[i], a))) - 2 * mPerPx, dP = Math.hypot(pP[0], pP[1]) - 8 * mPerPx;
			const inB = inPoly([0, 0], pB), nearEdge = Math.min(...pB.map((a, i) => segD([0, 0], a, pB[(i + 1) % pB.length])));
			const sure = (d) => Math.abs(d) > 0.05;
			n++;
			// 元の経緯度との比べは極を除く（極の近くでは「真っ直ぐな辺」が経緯度・面の座標・地面で違う＝データの決まりの話で、問い合わせの話ではない）
			if (!pole && nearEdge > 0.05 && inB !== ids.has("buildings")) bad++;
			if (!pole && sure(dR) && (dR <= 0) !== ids.has("roads")) bad++;
			if (sure(dP) && (dP <= 0) !== ids.has("places")) bad++;
			if (got.filter(f => f.layer.id === "roads").length > 1) bad++;   // タイルで切れた道も 1 回
			if (ids.has("buildings")) { hitsB++; const g = got.find(f => f.layer.id === "buildings"); if (g.properties.height !== 30 || g.layer.type !== "fill-extrusion" || g.geometry.type !== "Polygon") bad++; }
			if (ids.has("roads")) hitsR++; if (ids.has("places")) hitsP++;
		}
		for (const k of tiles.keys()) faces.add(Math.floor(+k.split("/")[1] / 4 ** ORDER));
		ok(badAll === 0, `${name}・${label}：焼いたタイルを全部見た総当たりと同じ物を返す（面を越えた被覆で取りこぼさない・不一致 ${badAll}）`);
		ok(bad === 0 && hitsB > 5 && hitsR > 5 && hitsP > 5, `${name}・${label}（物が ${faces.size} 面に分かれて入る）：押した 160 回が元の経緯度から測った答えと一致${pole ? "（極は地名だけ）" : ""}（建物 ${hitsB}・道 ${hitsR}・地名 ${hitsP} 回当たり・不一致 ${bad}）`);
	}
}
// 層の順・近い順・絞り込み
{
	setHpxAuthalic(false);
	const c = [139.7671, 35.6812], a = off(c, 3, 0), b = off(c, 1, 0);
	const tiles = new Map();
	for (const [p, id] of [[a, 1], [b, 2]]) for (const t of hpxTileGeoms({ type: "point", coords: [[p]] }, ORDER)) { const k = `${t.order}/${t.npix}`; (tiles.get(k) ?? tiles.set(k, []).get(k)).push({ id, type: "point", parts: t.parts, props: { name: "n" + id } }); }
	const enc = new Map([...tiles].map(([k, fs]) => [k, encodeHpxVt([{ name: "places", features: fs }])]));
	const source = { async nearest(order, npix, _s, need) { const b2 = enc.get(`${order}/${npix}`); return b2 ? { order, npix, data: decodeTile(b2, need, "mvt") } : null; } };
	const shown = hpxDiscCells(c[0], c[1], 300, ORDER).map(npix => ({ order: ORDER, npix }));
	const got = await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: c, mPerPx: 1 });
	ok(got.map(f => f.properties.name).join() === "n2,n1", "同じ層の中は近い順（1 m の地名が 3 m の地名より先）");
	const none = await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: c, mPerPx: 1, layers: ["roads"] });
	ok(none.length === 0, "layers で絞れる");
	const f2 = await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: c, mPerPx: 1, filter: ["==", ["get", "name"], "n1"] });
	ok(f2.length === 1 && f2[0].properties.name === "n1", "filter で絞れる");
	const empty = await queryHpxTiles({ source, tiles: [], style, zoom: 17, ll: c, mPerPx: 1 });
	ok(empty.length === 0, "描いているタイルが無ければ空");
}
// 視線で当てる建物（傾けた地図）：手前から高いビル A（立体）・低い家 B（足形）・奥の家 C。視線は北へ伸びる地面の点から南の目へ上る
{
	setHpxAuthalic(true);
	const c = [139.7671, 35.6812], N = 12, box = (e, n, r) => [off(c, e - r, n - r), off(c, e + r, n - r), off(c, e + r, n + r), off(c, e - r, n + r)];
	const whole = hpxWholeTile({ type: "polygon", coords: [box(0, 0, 10)] }, N), ext = 65536;
	const toLocal = ring => hpxWholeTile({ type: "polygon", coords: [ring] }, N, ext).parts[0];
	const fp = (id, e, n, h) => ({ id, type: "Polygon", props: { name: id, height: h, ground: 20 }, geom: { coords: Int32Array.from(toLocal(box(e, n, 10)).flat().slice(0, 8)), ends: [8] } });
	const A = fp("A", 0, 0, 0); delete A.props.height;   // 100 m の箱（壁と屋根の三角形・刻み 0.5 m）
	{ const q = [...A.geom.coords], t = []; for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; t.push(i, j, j + 4, i, j + 4, i + 4); } t.push(4, 5, 6, 4, 6, 7); A.geom = { coords: Int32Array.from([...q, ...q]), ends: [], mesh: { z: Int32Array.from([0, 0, 0, 0, 200, 200, 200, 200]), tris: Uint32Array.from(t), unit: 0.5 } }; }
	const data = { buildings: { extent: ext, features: [fp("B", 0, 40, 8), fp("C", 0, 120, 8)] }, buildings3d: { extent: ext, features: [A] } };
	const source = { async nearest() { return { order: N, npix: whole.npix, data }; } }, shown = [{ order: N, npix: whole.npix }];
	const at = async (n, d, opt = {}) => (await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: off(c, 0, n), mPerPx: 1, buildings: { layer: "buildings", meshLayers: ["buildings3d"], heightKey: "height", groundKey: "ground", defaultHeight: 10 }, ...(d ? { ray: { d: [0, d], top: 500, ...opt } } : {}) })).map(f => f.properties.name).join();
	ok(await at(120) === "C" && await at(80) === "", "視線なし＝地面の点の真上だけ（前と同じ）");
	ok(await at(120, -2) === "A,C", "ビルの壁を押す（奥の地面には C）＝手前の A が先頭");
	ok(await at(80, -2) === "A", "ビルの壁を押す（奥の地面は道）＝A が出る（間の低い B は視線の下）");
	ok(await at(52, -2) === "A,B" , "低い家 B とビル A の両方を通る視線＝手前の A が先頭");
	ok(await at(300, -2) === "", "ビルの上を越える視線＝何も当たらない");
	ok(await at(205, -2) === "A", "屋上のすぐ下に当たる視線＝A");
	ok(await at(0, 2) === "A" && await at(-11, 10) === "B,A", "目が反対側でも、近い方から");
	ok(await at(80, -2, { base: () => -60 }) === "A" && await at(180, -2, { base: () => -60 }) === "", "足元の低い土地の分だけ立体も下がる");
	{   // 高さの記録が無い小さな棟（6 m 角）は 3 m の箱で当てる（描く高さと同じ・2027-01-02）：3 m より上を通る視線は当たらない
		const D = { ...fp("D", 0, 0), geom: { coords: Int32Array.from(toLocal(box(0, 0, 3)).flat().slice(0, 8)), ends: [8] } }; D.props.height = undefined;
		const src1 = { async nearest() { return { order: N, npix: whole.npix, data: { buildings: { extent: ext, features: [D] } } }; } }, pick = async (n, B) => (await queryHpxTiles({ source: src1, tiles: shown, style, zoom: 17, ll: off(c, 0, n), mPerPx: 0.1, buildings: { layer: "buildings", heightKey: "height", defaultHeight: 10, ...B }, ray: { d: [0, -1], top: 500 } })).length;
		ok(await pick(8, {}) === 1 && await pick(8, { smallArea: 50, smallHeight: 3 }) === 0 && await pick(4, { smallArea: 50, smallHeight: 3 }) === 1, "小さな棟は 3 m の箱で当てる"); }
	const flat = { rise: z => drawnHeight(z, 0, 0) }, low = { rise: z => drawnHeight(z, 1, 150) };
	ok(await at(80, -2, flat) === "" && await at(120, -2, flat) === "C" && await at(5, -2, flat) === "A", "真上（建物は平らに描く）＝道を押してもビルを出さない・足形で当てる");
	ok(await at(80, -2, low) === "" && await at(80, -2, { rise: z => drawnHeight(z, 1, 50) }) === "A", "引いた画面＝平らに描いている低い棟は足形・立っている棟は立体で");
	const h = await queryHpxTiles({ source, tiles: shown, style, zoom: 17, ll: c, mPerPx: 1, buildings: { layer: "buildings", meshLayers: ["buildings3d"] } });
	ok(h[0].geometry.type === "MultiPolygon" && h[0].geometry.coordinates.length === 2 && Math.hypot(...enu(off(c, -10, -10), h[0].geometry.coordinates[0][0][0])) < 0.1, "立体の棟の形＝真上から見た三角形（壁は除く）");
	ok(h[0].properties.height === 100, "立体の棟に高さ（形の一番上）が付く");
}
setHpxAuthalic(was);
if (fails) { console.error(`\n${fails} 件の不合格`); process.exit(1); }
console.log("\nt-healpix-query: 全て合格");
