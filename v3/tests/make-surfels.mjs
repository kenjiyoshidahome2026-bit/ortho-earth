// 試験用の円盤の束（EqualTiles の kind "surfels"・encoding surfel-block-v6）を作る
import { gzipSync } from "node:zlib";
import { lonLatToXYF } from "equaltiles";
import { writePMTiles } from "geopbf/convert";

const frame = (tag, body) => {
	const v = [];
	let n = body.length + 1;
	do {
		v.push(n > 127 ? (n % 128) | 128 : n);
		n = Math.floor(n / 128);
	} while (n);
	return Buffer.concat([Buffer.from([...v, tag]), body]);
};
/** 寝た円盤（回転なし）の並び。discs＝{ u, v, z, rgb: [0〜63]×3, tree } */
export function surfelTile(discs, { size = 2 } = {}) {
	const n = discs.length,
		z0 = Math.min(...discs.map((d) => d.z)),
		b = Buffer.alloc(44 + 12 * n);
	b.writeUInt32LE(0x46525344, 0);
	b.writeUInt16LE(6, 4);
	b.writeUInt16LE(12, 6);
	b.writeUInt32LE(n, 8);
	b.writeUInt32LE(1, 12);
	b.writeDoubleLE(z0, 16);
	b.writeDoubleLE(0.01, 24);
	b.writeFloatLE(Math.log2(size) - 6, 32);
	b[36] = 255;
	b.writeUInt32LE(n, 40);
	discs.forEach(({ u, v, z, rgb: [r, g, l], sizes = [36, 36, 0], rot = 0 | (15 << 2) | (15 << 7) | (15 << 12) }, i) => {
		const fields = [
			[Math.floor(u * 8192), 13],
			[Math.floor(v * 8192), 13],
			[Math.round((z - z0) / 0.01), 14],
			...sizes.map((s) => [s, 7]),
			[rot, 17],
			[r, 6],
			[g, 6],
			[l, 6],
		];
		let all = 0n,
			at = 0n;
		for (const [x, w] of fields) {
			all |= BigInt(x) << at;
			at += BigInt(w);
		}
		for (let k = 0; k < 12; k++) b[44 + 12 * i + k] = Number((all >> BigInt(8 * k)) & 255n);
	});
	const head = Buffer.alloc(12);
	head.writeUInt32LE(0x534c4344, 0);
	head[4] = head[5] = 1;
	head.writeUInt32LE(n, 8);
	return Buffer.concat([
		frame(0x7e, Buffer.alloc(200)), // 知らない札
		frame(0xd0, b),
		frame(0xd1, Buffer.concat([head, gzipSync(Uint8Array.from(discs, (d) => (d.tree ? 64 : 2)))])),
	]);
}
/** その地点のまわりの束：order の段は赤、次の段は青。半分より東は樹木（緑） */
export async function surfelBundle(lon, lat, order, z) {
	const p = lonLatToXYF(lon, lat),
		cell = (o) => [Math.floor(p.x * 2 ** o), Math.floor(p.y * 2 ** o)],
		N = 40,
		sheet = (rgb) =>
			surfelTile(
				Array.from({ length: N * N }, (_, i) => {
					const u = ((i % N) + 0.5) / N,
						v = (Math.floor(i / N) + 0.5) / N,
						tree = v > 0.9;
					return { u, v, z, tree, rgb: tree ? [0, 63, 0] : rgb };
				}),
				{ size: (6.5e6 / 2 ** order / N) * 0.5 },
			),
		[x, y] = cell(order),
		tiles = [{ z: order, x, y, data: sheet([63, 0, 0]) }];
	for (let k = 0; k < 4; k++) tiles.push({ z: order + 1, x: 2 * x + (k & 1), y: 2 * y + (k >> 1), data: sheet([0, 0, 63]) });
	return {
		index: {
			kind: "surfels",
			encoding: "surfel-block-v6",
			lat: "authalic",
			ellipsoid: "WGS84",
			minOrder: order,
			maxOrder: order + 1,
			bounds: [lon - 1e-5, lat - 1e-5, lon + 1e-5, lat + 1e-5],
			attribution: "Made-up discs",
			faces: [{ face: p.face, file: "face.pmtiles", tiles: 5 }],
		},
		tiles,
		face: await writePMTiles(tiles, {}, { tileType: 0, tileCompression: "none", minZoom: order, maxZoom: order + 1 }),
	};
}
