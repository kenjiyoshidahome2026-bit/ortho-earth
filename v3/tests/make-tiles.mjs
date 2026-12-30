// 検定用のメルカトルのタイル：絵（PNG）と MVT を作り、XYZ・PMTiles・MBTiles の 3 通りに詰める。
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync, gzipSync } from "node:zlib";
import { writePMTiles } from "geopbf/convert";

/** 赤い四角（西・南・東・北） */
export const BOX = [139.7, 35.64, 139.8, 35.72];
const R = Math.PI / 180,
	mx = (lon) => lon / 360 + 0.5,
	my = (lat) => 0.5 - Math.asinh(Math.tan(lat * R)) / 2 / Math.PI;
export function png(color, S = 256) {
	const raw = Buffer.alloc((S * 4 + 1) * S);
	for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) raw.set(color(x + 0.5, y + 0.5), y * (S * 4 + 1) + 1 + x * 4);
	const chunk = (type, d) => {
			const b = Buffer.concat([Buffer.from(type), d]),
				o = Buffer.alloc(b.length + 8);
			o.writeUInt32BE(d.length);
			b.copy(o, 4);
			o.writeUInt32BE(crc32(b), b.length + 4);
			return o;
		},
		head = Buffer.alloc(13);
	head.writeUInt32BE(S);
	head.writeUInt32BE(S, 4);
	head.set([8, 6], 8);
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}
/** 四角の中は赤、外は青 */
export const boxTile = (z, x, y) => {
	const n = 256 * 2 ** z,
		[w, s, e, t] = [mx(BOX[0]) * n, my(BOX[1]) * n, mx(BOX[2]) * n, my(BOX[3]) * n];
	return png((a, b) => {
		a += x * 256;
		b += y * 256;
		return a > w && a < e && b > t && b < s ? [220, 30, 30, 255] : [40, 60, 220, 255];
	});
};
/** 世界：赤＝経度・緑＝メルカトルの縦 */
export const worldTile = (z, x, y) => {
	const n = 256 * 2 ** z;
	return png((a, b) => [Math.round(((x * 256 + a) / n) * 255), Math.round(((y * 256 + b) / n) * 255), 0, 255]);
};
export const worldColor = (lon, lat) => [mx(lon) * 255, my(lat) * 255, 0];

const vi = (v) => {
		const o = [];
		while (v > 127) {
			o.push((v % 128) + 128);
			v = Math.floor(v / 128);
		}
		o.push(v);
		return o;
	},
	sub = (t, b) => [...vi(t * 8 + 2), ...vi(b.length), ...b],
	str = (t, s) => sub(t, [...Buffer.from(s)]),
	zz = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
/** 層 zone（面＝四角・枠の外 64 までの余白つき）と 層 spots（点） */
export function boxMvt(z, x, y) {
	const E = 4096,
		n = 2 ** z,
		at = (lon, lat) => [Math.round((mx(lon) * n - x) * E), Math.round((my(lat) * n - y) * E)],
		c = (v) => Math.max(-64, Math.min(E + 64, v)),
		[w, t] = at(BOX[0], BOX[3]).map(c),
		[e, s] = at(BOX[2], BOX[1]).map(c),
		out = [];
	const layer = (name, type, geom, value) =>
		sub(3, [
			...str(1, name),
			...sub(2, [...sub(2, [0, 0]), 24, type, ...sub(4, geom.flatMap(vi))]),
			...str(3, "name"),
			...sub(4, str(1, value)),
			40,
			...vi(E),
			120,
			2,
		]);
	if (e > w && s > t) out.push(...layer("zone", 3, [9, zz(w), zz(t), 26, zz(e - w), 0, 0, zz(s - t), zz(w - e), 0, 15], "四角"));
	const [px, py] = at(139.75, 35.7);
	if (px >= 0 && px < E && py >= 0 && py < E) out.push(...layer("spots", 1, [9, zz(px), zz(py)], "点"));
	return Buffer.from(out);
}
/** 四角の周りのタイル */
export const around = (from, to, make) => {
	const out = [];
	for (let z = from; z <= to; z++) {
		const n = 2 ** z;
		for (let x = Math.floor(mx(139.6) * n); x <= Math.floor(mx(139.9) * n); x++)
			for (let y = Math.floor(my(35.8) * n); y <= Math.floor(my(35.56) * n); y++) {
				const data = make(z, x, y);
				if (data.length) out.push({ z, x, y, data });
			}
	}
	return out;
};
const BOUNDS = [139.6, 35.56, 139.9, 35.8],
	META = { name: "Box", attribution: '<a href="https://example.com">&copy; Example</a>' };
export const pmtiles = (tiles, tileType) =>
	writePMTiles(tiles, META, {
		tileType,
		bounds: BOUNDS,
		tileCompression: tileType === 1 ? "gzip" : "none",
		minZoom: tiles[0].z,
		maxZoom: tiles.at(-1).z,
	});
/** view＝map と images の 2 つの表に分けた形 */
export function mbtiles(tiles, format, view = false) {
	const dir = mkdtempSync(join(tmpdir(), "mb-")),
		file = join(dir, "a.mbtiles"),
		db = new DatabaseSync(file);
	db.exec("create table metadata (name text, value text)");
	const meta = db.prepare("insert into metadata values (?, ?)");
	for (const [k, v] of Object.entries({ ...META, format, bounds: BOUNDS.join(",") })) meta.run(k, v);
	const body = (t) => (format === "pbf" ? gzipSync(t.data) : t.data);
	if (view) {
		db.exec(
			"create table map (zoom_level int, tile_column int, tile_row int, tile_id text); create table images (tile_data blob, tile_id text); create view tiles as select zoom_level, tile_column, tile_row, tile_data from map join images on map.tile_id = images.tile_id",
		);
		const a = db.prepare("insert into map values (?, ?, ?, ?)"),
			b = db.prepare("insert into images values (?, ?)"),
			had = new Map();
		for (const t of tiles) {
			const d = body(t),
				k = d.toString("base64");
			if (!had.has(k)) {
				had.set(k, "i" + had.size);
				b.run(d, had.get(k));
			}
			a.run(t.z, t.x, 2 ** t.z - 1 - t.y, had.get(k));
		}
	} else {
		db.exec("create table tiles (zoom_level int, tile_column int, tile_row int, tile_data blob)");
		const a = db.prepare("insert into tiles values (?, ?, ?, ?)");
		for (const t of tiles) a.run(t.z, t.x, 2 ** t.z - 1 - t.y, body(t));
	}
	db.close();
	const out = readFileSync(file);
	rmSync(dir, { recursive: true });
	return out;
}
/** GeoTIFF（RGB・deflate の帯・縦横 S 画素）。epsg が無ければ、位置の無い TIFF */
export function geotiff([w, s, e, n], S, color, epsg = 4326) {
	const rows = 256,
		strips = [];
	for (let y = 0; y < S; y += rows) {
		const h = Math.min(rows, S - y),
			b = Buffer.alloc(S * h * 3);
		for (let j = 0; j < h; j++) for (let x = 0; x < S; x++) b.set(color(x + 0.5, y + j + 0.5), (j * S + x) * 3);
		strips.push(deflateSync(b, { level: 1 }));
	}
	const tags = [
		[256, 4, [S]],
		[257, 4, [S]],
		[258, 3, [8, 8, 8]],
		[259, 3, [8]],
		[262, 3, [2]],
		[273, 4, strips.map(() => 0)],
		[277, 3, [3]],
		[278, 4, [rows]],
		[279, 4, strips.map((b) => b.length)],
		[284, 3, [1]],
		...(epsg
			? [
					[33550, 12, [(e - w) / S, (n - s) / S, 0]],
					[33922, 12, [0, 0, 0, w, n, 0]],
					[34735, 3, [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg]],
				]
			: []),
	];
	const size = { 3: 2, 4: 4, 12: 8 },
		long = tags.map(([, t, v]) => (size[t] * v.length > 4 ? size[t] * v.length : 0));
	let at = 8 + 2 + tags.length * 12 + 4,
		data = at + long.reduce((a, b) => a + b, 0);
	const head = Buffer.alloc(data);
	head.write("II");
	head.writeUInt16LE(42, 2);
	head.writeUInt32LE(8, 4);
	head.writeUInt16LE(tags.length, 8);
	let k = data;
	tags[5][2] = strips.map((b) => {
		const o = k;
		k += b.length;
		return o;
	});
	tags.forEach(([id, t, v], i) => {
		const p = 10 + i * 12;
		head.writeUInt16LE(id, p);
		head.writeUInt16LE(t, p + 2);
		head.writeUInt32LE(v.length, p + 4);
		let q = p + 8;
		if (long[i]) {
			head.writeUInt32LE(at, q);
			q = at;
			at += long[i];
		}
		v.forEach((x, j) =>
			t === 3 ? head.writeUInt16LE(x, q + j * 2) : t === 4 ? head.writeUInt32LE(x, q + j * 4) : head.writeDoubleLE(x, q + j * 8),
		);
	});
	return Buffer.concat([head, ...strips]);
}
/** 縮めない ZIP */
export function zip(files) {
	let at = 0;
	const body = [],
		list = [];
	for (const [name, data] of Object.entries(files)) {
		const n = Buffer.from(name),
			d = Buffer.from(data),
			h = Buffer.alloc(30),
			c = Buffer.alloc(46);
		h.writeUInt32LE(0x04034b50);
		h.writeUInt16LE(20, 4);
		h.writeUInt32LE(crc32(d), 14);
		h.writeUInt32LE(d.length, 18);
		h.writeUInt32LE(d.length, 22);
		h.writeUInt16LE(n.length, 26);
		c.writeUInt32LE(0x02014b50);
		c.writeUInt16LE(20, 4);
		c.writeUInt16LE(20, 6);
		h.copy(c, 16, 14, 28);
		c.writeUInt32LE(at, 42);
		body.push(h, n, d);
		list.push(c, n);
		at += 30 + n.length + d.length;
	}
	const cd = Buffer.concat(list),
		end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50);
	end.writeUInt16LE(list.length / 2, 8);
	end.writeUInt16LE(list.length / 2, 10);
	end.writeUInt32LE(cd.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...body, cd, end]);
}
