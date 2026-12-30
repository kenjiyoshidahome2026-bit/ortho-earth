// 検定用の LAS 1.2（形式 3・1 点 34 byte）。points＝[x, y, z, r, g, b, 分類] の並び（元の座標）・epsg＝GeoTIFF のキーに書く番号（無ければ書かない）・wide＝色を 16 bit で書く
export function las(points, { epsg = 0, wide = true } = {}) {
	const at = 227 + (epsg ? 54 + 16 : 0),
		b = Buffer.alloc(at + points.length * 34),
		S = 0.001,
		lo = [0, 1, 2].map((i) => points.reduce((m, p) => Math.min(m, p[i]), Infinity)),
		hi = [0, 1, 2].map((i) => points.reduce((m, p) => Math.max(m, p[i]), -Infinity)),
		o = lo.map(Math.floor);
	b.write("LASF");
	b[24] = 1;
	b[25] = 2;
	b.writeUInt16LE(227, 94);
	b.writeUInt32LE(at, 96);
	b.writeUInt32LE(+!!epsg, 100);
	b[104] = 3;
	b.writeUInt16LE(34, 105);
	b.writeUInt32LE(points.length, 107);
	for (let i = 0; i < 3; i++) {
		b.writeDoubleLE(S, 131 + i * 8);
		b.writeDoubleLE(o[i], 155 + i * 8);
		b.writeDoubleLE(hi[i], 179 + i * 16);
		b.writeDoubleLE(lo[i], 187 + i * 16);
	}
	if (epsg) {
		b.write("LASF_Projection", 229);
		b.writeUInt16LE(34735, 245);
		b.writeUInt16LE(16, 247);
		[1, 1, 0, 1, epsg < 5000 ? 2048 : 3072, 0, 1, epsg].forEach((v, i) => b.writeUInt16LE(v, 281 + i * 2));
	}
	points.forEach((p, k) => {
		const q = at + k * 34;
		for (let i = 0; i < 3; i++) b.writeInt32LE(Math.round((p[i] - o[i]) / S), q + i * 4);
		b.writeUInt16LE(30000, q + 12);
		b[q + 15] = p[6] ?? 2;
		for (let i = 0; i < 3; i++) b.writeUInt16LE(p[3 + i] * (wide ? 256 : 1), q + 28 + i * 2);
	});
	return b;
}
/** 点の詰まった直方体の表面。w＝横と奥行き・h＝高さ・step＝点の間隔（m） */
export function block([x, y, z], w, h, step, rgb, kind = 6) {
	const out = [],
		n = Math.round(w / step),
		m = Math.round(h / step);
	for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) out.push([x - w / 2 + i * step, y - w / 2 + j * step, z + h, ...rgb, kind]);
	for (let k = 0; k <= m; k++)
		for (let i = 0; i <= n; i++)
			for (const [a, b] of [
				[i, 0],
				[i, n],
				[0, i],
				[n, i],
			])
				out.push([x - w / 2 + a * step, y - w / 2 + b * step, z + k * step, ...rgb, kind]);
	return out;
}
