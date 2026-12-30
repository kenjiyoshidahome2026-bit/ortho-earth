// 落としたファイルの地物を、数えるための点にする（線と面は、外側の頂点の平均）
export interface Point {
	lon: number;
	lat: number;
	props: Record<string, unknown>;
}
interface Geometry {
	type: string;
	coordinates: unknown;
	geometries?: Geometry[];
}
export interface Feature {
	properties: Record<string, unknown> | null;
	geometry: Geometry | null;
}
const spots = (g: Geometry): number[][] => {
	const c = g.coordinates as never;
	switch (g.type) {
		case "Point":
			return [c];
		case "MultiPoint":
			return c;
		case "LineString":
			return mean(c);
		case "MultiLineString":
			return mean((c as number[][][]).flat());
		case "Polygon":
			return mean((c as number[][][])[0]?.slice(1) ?? []);
		case "MultiPolygon":
			return mean((c as number[][][][]).flatMap((p) => p[0].slice(1)));
		default:
			return (g.geometries ?? []).flatMap(spots).slice(0, 1);
	}
};
function mean(l: number[][]): number[][] {
	if (!l.length) return [];
	// 日付変更線をまたぐ形は、1 つ目の頂点の側へ寄せて平均する
	const near = (x: number): number => x - 360 * Math.round((x - l[0][0]) / 360),
		x = l.reduce((a, p) => a + near(p[0]), 0) / l.length;
	return [[x - 360 * Math.round(x / 360), l.reduce((a, p) => a + p[1], 0) / l.length]];
}
export const pointsIn = (features: Feature[]): Point[] =>
	features.flatMap((f) =>
		(f.geometry ? spots(f.geometry) : [])
			.filter((p) => Number.isFinite(p[0]) && Math.abs(p[1]) <= 90)
			.map((p) => ({ lon: p[0], lat: p[1], props: f.properties ?? {} })),
	);
/** 数の入った属性の名前 */
export const numbersIn = (points: Point[]): string[] => {
	const found = new Set<string>();
	for (const p of points.slice(0, 500))
		for (const [k, v] of Object.entries(p.props)) if (typeof v === "number" && Number.isFinite(v)) found.add(k);
	return [...found];
};
