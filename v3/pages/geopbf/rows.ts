// 表への書き出し（CSV・Excel）：属性の後ろに形を付ける＝読み戻せる。点だけなら lon / lat の列、それ以外は wkt の列。
export interface Shape {
	type: string;
	coordinates?: unknown;
	geometries?: Shape[];
}
type Point = number[];
const xy = (c: Point): string => `${c[0]} ${c[1]}`,
	ring = (r: Point[]): string => `(${r.map(xy).join(",")})`,
	poly = (p: Point[][]): string => `(${p.map(ring).join(",")})`;
export function wkt(g: Shape | null): string {
	const c = g?.coordinates;
	switch (g?.type) {
		case "Point":
			return `POINT (${xy(c as Point)})`;
		case "MultiPoint":
			return `MULTIPOINT (${(c as Point[]).map((p) => `(${xy(p)})`).join(",")})`;
		case "LineString":
			return `LINESTRING ${ring(c as Point[])}`;
		case "MultiLineString":
			return `MULTILINESTRING ${poly(c as Point[][])}`;
		case "Polygon":
			return `POLYGON ${poly(c as Point[][])}`;
		case "MultiPolygon":
			return `MULTIPOLYGON (${(c as Point[][][]).map(poly).join(",")})`;
		case "GeometryCollection":
			return `GEOMETRYCOLLECTION (${(g.geometries ?? []).map(wkt).join(",")})`;
	}
	return "";
}
/** Excel の 1 セルに入る字の数 */
const CELL = 32767;
const cell = (v: unknown): unknown =>
	v == null ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : v;
/** table＝1 行目が属性の名前。cut＝長すぎて空にした形の数（Excel だけ） */
export function withShapes(
	table: readonly unknown[][],
	shapeOf: (i: number) => Shape | null,
	excel = false,
): { rows: unknown[][]; cut: number } {
	const [keys, ...rows] = table,
		shapes = rows.map((_, i) => shapeOf(i)),
		points = shapes.every((g) => g?.type === "Point");
	let cut = 0;
	const out = rows.map((r, i) => {
		const base = keys.map((_, k) => cell(r[k]));
		if (points) return [...base, ...(shapes[i]!.coordinates as Point).slice(0, 2)];
		const w = wkt(shapes[i]);
		if (!excel || w.length <= CELL) return [...base, w];
		cut++;
		return [...base, ""];
	});
	return { rows: [[...keys, ...(points ? ["lon", "lat"] : ["wkt"])], ...out], cut };
}
/** 頭の 0 が消えないよう、0 で始まる番号は括る */
export const csv = (rows: readonly unknown[][]): string =>
	rows
		.map((r) =>
			r
				.map((v) => {
					const s = String(v ?? "");
					return /[",\r\n]|^0\d/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
				})
				.join(","),
		)
		.join("\r\n");
/** 経度の広い範囲を、頂点の無い一番広い経度の帯で切り直す（parts＝経度と緯度を交互に並べた物） */
export function narrow([w, s, e, n]: [number, number, number, number], parts: Iterable<Float64Array>): [number, number, number, number] {
	const used = new Uint8Array(360);
	for (const p of parts) for (let i = 0; i < p.length; i += 2) used[((Math.floor(p[i]) % 360) + 360) % 360] = 1;
	let at = 0,
		most = 0;
	for (let i = 0, run = 0; i < 720; i++) {
		run = used[i % 360] ? 0 : run + 1;
		if (run > most && run <= 360) [most, at] = [run, i];
	}
	// 180° の線を含む隙間なら、もとの範囲がそのまま一番狭い
	const west = (at + 1) % 360,
		from = west > 180 ? west - 360 : west,
		to = from + 360 - most;
	return most > 360 - (e - w) ? [from, s, to, n] : [w, s, e, n];
}
