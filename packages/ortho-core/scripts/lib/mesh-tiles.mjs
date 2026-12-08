// 3 次元の三角形メッシュ（頂点＝経度・緯度・足元からの高さ m）を、EqualTiles のタイルごとの MLT のメッシュ（tile-formats の mlt-mesh）に分ける（2026-12-06・PLATEAU LOD2 の試し焼き）。
// ・棟＝位置を共有する三角形のつながり（連結成分）。壁を共有する隣の建物は 1 つにまとまる
// ・1 棟は切らずに、代表点（頂点の平均）を含むタイル 1 枚へ丸ごと（建物の束と同じ・座標はタイルの外へはみ出してよい）
// ・巻きは棟ごとに外向きへそろえる（orientOutward・2026-12-07＝PLATEAU は 1 棟の中で巻きが混ざっていた）。stats.flipped＝裏返した三角形の数
// ・タイルの中の座標は HEALPix の面の (x, y)（y は上向き＝他の EqualTiles の束と同じ。読む側 hpxToTileFrame が裏返す）
import { lonLatToXYF, nestOf } from "../../src/healpix.ts";
import { orientOutward } from "../../src/mesh-orient.ts";

/** 位置（経緯度 1e-7 度・高さ 1 cm）が同じ頂点を 1 つにし、つながりごとの三角形の列を返す：{ id＝頂点 → 束ねた番号, comps＝[三角形の番号の列] } */
export function meshComponents(lon, lat, h, idx) {
	const nv = lon.length, id = new Uint32Array(nv), seen = new Map(); let n = 0;
	for (let i = 0; i < nv; i++) { const k = `${Math.round(lon[i] * 1e7)},${Math.round(lat[i] * 1e7)},${Math.round(h[i] * 100)}`; let j = seen.get(k); if (j === undefined) seen.set(k, j = n++); id[i] = j; }
	const par = new Uint32Array(n); for (let i = 0; i < n; i++) par[i] = i;
	const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
	const nt = idx.length / 3;
	for (let t = 0; t < nt; t++) { const a = find(id[idx[3 * t]]), b = find(id[idx[3 * t + 1]]), c = find(id[idx[3 * t + 2]]); if (b !== a) par[b] = a; if (c !== a) par[find(c)] = a; }
	const by = new Map();
	for (let t = 0; t < nt; t++) { const r = find(id[idx[3 * t]]); let a = by.get(r); if (!a) by.set(r, a = []); a.push(t); }
	return { id, comps: [...by.values()] };
}

/** メッシュ → タイルごとのメッシュの列。戻り＝{ tiles: Map<npix, MltMesh[]>, stats }。
 *  whole＝つながりで分けずに全体を 1 棟とする（元が棟ごとに分かれている時＝3D BAG・壁を共有する長屋を 1 棟にまとめない） */
export function meshToHpxTiles({ lon, lat, h, idx }, order, extent, zUnit = 0.01, into = new Map(), { whole = false, stats: st = null } = {}) {
	const comps = whole ? [Array.from({ length: idx.length / 3 }, (_, t) => t)] : meshComponents(lon, lat, h, idx).comps, N = 2 ** order, f = { face: 0, x: 0, y: 0 };
	const stats = st ?? { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 };
	for (const tl of comps) {
		const vs = new Set(); for (const t of tl) { vs.add(idx[3 * t]); vs.add(idx[3 * t + 1]); vs.add(idx[3 * t + 2]); }
		let sx = 0, sy = 0; for (const v of vs) { sx += lon[v]; sy += lat[v]; }
		lonLatToXYF(sx / vs.size, sy / vs.size, f);
		const face = f.face, ix = Math.min(N - 1, Math.floor(f.x * N)), iy = Math.min(N - 1, Math.floor(f.y * N));
		const key = new Map(), xy = [], z = [], tris = [], src = []; let bad = false;
		const vert = v => {
			lonLatToXYF(lon[v], lat[v], f); if (f.face !== face) { bad = true; return 0; }
			const x = Math.round((f.x * N - ix) * extent), y = Math.round((f.y * N - iy) * extent), zz = Math.round(h[v] / zUnit), k = `${x},${y},${zz}`;
			let j = key.get(k); if (j === undefined) { key.set(k, j = z.length); xy.push(x, y); z.push(zz); src.push(v); }
			return j;
		};
		for (const t of tl) {
			const a = vert(idx[3 * t]), b = vert(idx[3 * t + 1]), c = vert(idx[3 * t + 2]);
			if (a === b || b === c || c === a) { stats.dropped++; continue; }   // 丸めてつぶれた三角形
			tris.push(a, b, c);
		}
		if (bad) { stats.offFace++; continue; }   // 面の境目をまたぐ（日本には無い）＝試しでは捨てる
		if (!tris.length) continue;
		{   // 巻きを外向きにそろえる：棟の重心を原点にした東・北・上の m で
			const nv = src.length, m = new Float64Array(nv * 3); let ox = 0, oy = 0, oh = 0;
			for (const v of src) { ox += lon[v]; oy += lat[v]; oh += h[v]; } ox /= nv; oy /= nv; oh /= nv;
			const kx = 111320 * Math.cos(oy * Math.PI / 180), ky = 110540;
			for (let i = 0; i < nv; i++) { const v = src[i]; m[3 * i] = (lon[v] - ox) * kx; m[3 * i + 1] = (lat[v] - oy) * ky; m[3 * i + 2] = h[v] - oh; }
			stats.flipped += orientOutward(m, tris);
		}
		const npix = nestOf(order, face, ix, iy);
		let a = into.get(npix); if (!a) into.set(npix, a = []);
		a.push({ xy: Int32Array.from(xy), z: Int32Array.from(z), tris: Uint32Array.from(tris) });
		stats.buildings++; stats.tris += tris.length / 3; stats.verts += z.length;
	}
	return { tiles: into, stats };
}
