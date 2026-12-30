// トンネルの高さ：入口と出口を直線で結ぶ（v2 の packages/ortho-core/src/tunnel.ts と同じ決まり）。山の表面をなぞらせない。
import { TUNNEL } from "./style.ts";

/** 束の属性 tun＝入口と出口の "経度,緯度,標高;…"（2〜8 つ）。無い・読めない時は null */
export function portals(tun: unknown): number[][] | null {
	if (typeof tun !== "string") return null;
	const out = tun.split(";").map((q) => q.split(",").map(Number));
	return out.length > 1 && out.every((q) => q.length === 3 && q.every(Number.isFinite)) ? out : null;
}
/** (lon, lat) でのトンネルの標高と、結んだ 2 つの口の間の長さ（m）。口が 3 つ以上なら近い 2 つを結ぶ。線へ下ろした位置で決まるので、タイルの縁で切れても続く */
export function boreAt(q: number[][], lon: number, lat: number): { h: number; span: number } {
	const m = 111195,
		k = m * Math.cos((lat * Math.PI) / 180),
		near = q.map(([x, y, h]) => {
			const dx = (((((x - lon + 180) % 360) + 360) % 360) - 180) * k,
				dy = (y - lat) * m;
			return { dx, dy, h, d: Math.hypot(dx, dy) };
		});
	const [a, b] = near.length > 2 ? near.sort((p, q) => p.d - q.d) : near,
		x = b.dx - a.dx,
		y = b.dy - a.dy,
		l = x * x + y * y,
		t = l ? Math.min(1, Math.max(0, -(a.dx * x + a.dy * y) / l)) : 0;
	return { h: a.h + (b.h - a.h) * t, span: Math.sqrt(l) };
}
/** 地面から何 m 下か（0＝地面の高さ）。null＝短くて浅い（道の下をくぐる所・雪覆い）か、口が分からない＝地面に描く */
export function cover(q: number[][] | null, lon: number, lat: number, ground: number): number | null {
	if (!q) return null;
	const { h, span } = boreAt(q, lon, lat),
		d = Math.max(0, ground - h);
	return span < TUNNEL.short && d < TUNNEL.shallow ? null : d;
}
/** 傾けるほど消える濃さ。steep＝視線がどれだけ真下を向くか（cos）。shaders.ts の ROAD も同じ式 */
export const boreFade = (steep: number): number => {
	const [a, b] = TUNNEL.steep,
		t = Math.min(1, Math.max(0, (steep - a) / (b - a)));
	return t * t * (3 - 2 * t);
};
