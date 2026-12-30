// EqualTiles の束（MLT・hpxd）を書く道具。make-world.mjs と tests/make-demo.mjs が使う。
import { mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { cellOf } from "equaltiles";
import { zxyToTileId } from "equaltiles/reader";

export const EXT = 4096;
/** 束を 1 つ書く（PMTiles v3・索引 1 枚・圧縮は tile ごとに kind で）。dir＝フォルダの file: URL */
export function writeBundle(dir, catalog, tiles, tileGzip) {
	mkdirSync(dir, { recursive: true });
	const faces = [];
	for (let face = 0; face < 12; face++) {
		const list = tiles
			.filter((t) => Math.floor(t.npix / 4 ** t.order) === face)
			.map((t) => {
				const c = cellOf(t.order, t.npix);
				return { bytes: tileGzip ? gzipSync(t.bytes) : t.bytes, id: zxyToTileId(t.order, c.ix, c.iy) };
			})
			.sort((a, b) => a.id - b.id);
		if (!list.length) continue;
		const varint = (o, v) => {
				while (v >= 128) {
					o.push((v % 128) | 128);
					v = Math.floor(v / 128);
				}
				o.push(v);
			},
			idx = [];
		varint(idx, list.length);
		let last = 0,
			off = 0;
		for (const t of list) {
			varint(idx, t.id - last);
			last = t.id;
		}
		for (const _ of list) varint(idx, 1);
		for (const t of list) varint(idx, t.bytes.length);
		list.forEach((_, i) => varint(idx, i ? 0 : 1)); // 隙間なく並べる
		for (const t of list) off += t.bytes.length;
		const root = gzipSync(Uint8Array.from(idx)),
			meta = gzipSync("{}"),
			head = new Uint8Array(127),
			dv = new DataView(head.buffer);
		head.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 3]);
		[
			[8, 127],
			[16, root.length],
			[24, 127 + root.length],
			[32, meta.length],
			[40, 0],
			[48, 0],
			[56, 127 + root.length + meta.length],
			[64, off],
			[72, list.length],
			[80, list.length],
			[88, list.length],
		].forEach(([o, v]) => dv.setBigUint64(o, BigInt(v), true));
		head[96] = 1;
		head[97] = 2;
		head[98] = tileGzip ? 2 : 1;
		head[100] = catalog.minOrder;
		head[101] = catalog.maxOrder;
		writeFileSync(new URL(`face${face}.pmtiles`, dir), Buffer.concat([head, root, meta, ...list.map((t) => t.bytes)]));
		faces.push({ face, file: `face${face}.pmtiles`, tiles: list.length });
	}
	writeFileSync(new URL("index.json", dir), JSON.stringify({ lat: "authalic", ellipsoid: "WGS84", ...catalog, faces }) + "\n");
	return tiles.length;
}

/** 面の座標の形 → タイルの整数座標 */
export const local =
	(c, n) =>
	([x, y]) => ({ x: Math.round((x * n - c.ix) * EXT), y: Math.round((y * n - c.iy) * EXT) });
const PAD = 128;
export function clipLine(p) {
	// 少し余らせた枠で切る（Liang–Barsky）
	const out = [];
	let cur = null;
	for (let i = 1; i < p.length; i++) {
		const a = p[i - 1],
			b = p[i],
			dx = b.x - a.x,
			dy = b.y - a.y;
		let t0 = 0,
			t1 = 1,
			ok = true;
		for (const [q, r] of [
			[-dx, a.x + PAD],
			[dx, EXT + PAD - a.x],
			[-dy, a.y + PAD],
			[dy, EXT + PAD - a.y],
		]) {
			if (q === 0) {
				if (r < 0) ok = false;
			} else if (q < 0) t0 = Math.max(t0, r / q);
			else t1 = Math.min(t1, r / q);
		}
		if (!ok || t0 >= t1) {
			cur = null;
			continue;
		}
		const at = (t) => ({ x: Math.round(a.x + dx * t), y: Math.round(a.y + dy * t) });
		if (!cur || t0 > 0) out.push((cur = [at(t0)]));
		cur.push(at(t1));
		if (t1 < 1) cur = null;
	}
	return out;
}
export function clipPoly(p) {
	// Sutherland–Hodgman
	for (const [k, lim, s] of [
		["x", -PAD, 1],
		["x", EXT + PAD, -1],
		["y", -PAD, 1],
		["y", EXT + PAD, -1],
	]) {
		const o = [],
			ins = (q) => (q[k] - lim) * s >= 0;
		p.forEach((a, i) => {
			const b = p[(i + 1) % p.length];
			if (ins(a)) o.push(a);
			if (ins(a) !== ins(b)) {
				const t = (lim - a[k]) / (b[k] - a[k]);
				o.push({ x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) });
			}
		});
		p = o;
		if (p.length < 3) return null;
	}
	return p;
}
export const feature = (type, coordinates, properties) => ({ geometry: { type, coordinates }, properties });
export const layer = (name, features) => (features.length ? [{ name, features, extent: EXT }] : []);
