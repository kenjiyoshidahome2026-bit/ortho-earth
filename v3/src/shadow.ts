// 建物・木・鉄塔の影：太陽から見た奥行きの絵（影の絵）を、どの範囲に取るか。範囲は地面に固定し、はみ出すまで使い回す
// ＝止まっている間も、少し動かす間も、影の絵は描き直さない。手前の細かい 1 枚と、傾けた時だけ遠くの粗い 1 枚。
import type { Eye } from "./camera.ts";
import { along, cross, dot, smoothstep, sub, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { SHADOW, WINDOWS } from "./style.ts";

/** 影の絵の範囲。どれも太陽に向いた面の上で測る（m） */
export interface SunWindow {
	/** 面の右・面の上・太陽の向き */
	x: V3;
	y: V3;
	z: V3;
	/** 手前の 1 枚の中心（ECEF）と、半分の幅と高さ */ near: Patch;
	/** 遠くの 1 枚。真上から見る時は null（手前だけで画面を覆う） */ far: Patch | null;
	/** 奥行きの真ん中（ECEF）と、奥行きの半分。2 枚で同じ */ o: V3;
	deep: number;
	/** 作った時の上向き */ up: V3;
}
export interface Patch {
	c: V3;
	r: [number, number];
}

/** 影の濃さの割合：太陽が地平線の近くなら 0（影が限りなく延びる前に消す）。sun＝太陽の向き・up＝その場所の上 */
export const sunStrength = (sun: V3, up: V3): number =>
	smoothstep(Math.sin((SHADOW.low[0] * Math.PI) / 180), Math.sin((SHADOW.low[1] * Math.PI) / 180), dot(sun, up));

/** 夜の窓明かりのうち、まだ点いている割合：暗くなった頃は 1・深夜に WINDOWS.least・夜明け前に 1 へ戻る。時刻は時計ではなく、太陽との経度の差から（白夜・極夜の土地でも、1 日を切れ目なく回る） */
export function windowsLit(sun: V3, up: V3): number {
	const past = Math.atan2(sun[0] * up[1] - sun[1] * up[0], sun[0] * up[0] + sun[1] * up[1]) / (2 * Math.PI), // 南中から（日。−0.5〜0.5）
		hour = 12 + 24 * (past < 0 ? past + 1 : past);
	return 1 - (1 - WINDOWS.least) * smoothstep(...WINDOWS.off, hour) * (1 - smoothstep(...WINDOWS.on, hour));
}

/** 今の視点に要る範囲。old で足りる物は、そのまま使う（手前だけ外れたら、手前だけ取り直す）。描き直すのは、near・far が前と別の物になった 1 枚だけ */
export function sunWindow(eye: Eye, sun: V3, old: SunWindow | null, size: number, spare: number = SHADOW.spare): SunWindow {
	const { dist, ground: up } = eye,
		target = along(eye.pos, eye.fwd, dist),
		down = dot(eye.fwd, up),
		tilt = Math.sqrt(Math.max(0, 1 - down * down));
	const near = dist * Math.max(0.9, (0.55 * eye.w) / eye.focal),
		reach = tilt > 0.2 ? SHADOW.reach * tilt * dist : 0,
		wide = near + reach,
		ahead = tilt > 0.2 ? unit(along(eye.fwd, up, -down)) : up,
		middle = along(target, ahead, reach);
	const same = !!old && dot(old.z, sun) > 1 - 6e-8; // 太陽の動き 0.02 度まで
	const fits = (p: V3, need: number, a: Patch): boolean => {
		const d = sub(p, a.c),
			flat = a.r[1] / a.r[0];
		return (
			Math.abs(dot(d, old!.x)) + need <= a.r[0] &&
			Math.abs(dot(d, old!.y)) + need * flat <= a.r[1] &&
			a.r[0] <= (need * spare * 4) / 3
		);
	};
	const kept = !!old && same && !!old.far === reach > 0 && (!old.far || fits(middle, wide, old.far));
	if (kept && fits(target, near, old.near)) return old;
	// 面の右は水平に取る：太陽が低いほど、地面は面の上の向きに縮んで見える＝その分だけ範囲を薄くして、細かさを稼ぐ
	const far = kept ? old.far : null,
		keep = !!old && same && (!!far || dot(old.up, up) > 1 - 1e-7),
		x = keep ? old.x : unit(Math.abs(dot(sun, up)) > 0.9999 ? cross([0, 0, 1], sun) : cross(up, sun)),
		y = keep ? old.y : cross(sun, x),
		z = keep ? old.z : sun;
	const high = Math.max(dot(sun, up), 0.05),
		thin = Math.min(1, high + SHADOW.relief);
	// 中心は絵の 1 画素の倍数に置く＝取り直しても影の縁が揺れない
	const patch = (p: V3, need: number): Patch => {
		const r: [number, number] = [need * spare, need * spare * thin],
			snap = (v: number, half: number): number => {
				const step = (2 * half) / size;
				return Math.round(v / step) * step - v;
			};
		return { c: along(along(p, x, snap(dot(p, x), r[0])), y, snap(dot(p, y), r[1])), r };
	};
	if (far) return { ...old!, near: patch(target, near) };
	return {
		x,
		y,
		z,
		up,
		near: patch(target, near),
		far: reach ? patch(middle, wide) : null,
		o: target,
		deep: (reach ? wide * 2 : near) * spare * (1 + SHADOW.relief / high) + 1000,
	};
}
/** 描き手に渡す数（目からの差 → 影の絵）：右・上・奥行き（0＝太陽の側）の 3 行と、手前 → 遠くの倍率とずれ */
export function sunRows(w: SunWindow, eye: V3): number[] {
	const row = (a: V3, c: V3, k: number, plus: number): number[] => [a[0] * k, a[1] * k, a[2] * k, dot(sub(eye, c), a) * k + plus],
		{ near: n, far: f } = w,
		d = f && sub(n.c, f.c);
	return [
		...row(w.x, n.c, 1 / n.r[0], 0),
		...row(w.y, n.c, 1 / n.r[1], 0),
		...row(w.z, w.o, -0.5 / w.deep, 0.5),
		...(f ? [n.r[0] / f.r[0], n.r[1] / f.r[1], dot(d!, w.x) / f.r[0], dot(d!, w.y) / f.r[1]] : [0, 0, 0, 0]),
	];
}
/** 点 p の周り r の物が、その 1 枚に掛かるか */
export function inPatch(w: SunWindow, a: Patch, p: V3, r: number): boolean {
	const d = sub(p, a.c);
	return Math.abs(dot(d, w.x)) < a.r[0] + r && Math.abs(dot(d, w.y)) < a.r[1] + r;
}
