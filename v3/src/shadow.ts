// 建物・木・鉄塔の影：太陽から見た奥行きの絵（影の絵）を、どの範囲に取るか。範囲は地面に固定し、はみ出すまで使い回す
// ＝止まっている間も、少し動かす間も、影の絵は描き直さない。手前の細かい 1 枚と、傾けた時だけ遠くの粗い 1 枚。
import type { Eye } from "./camera.ts";
import { along, cross, dot, smoothstep, sub, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { SHADOW } from "./style.ts";

/** 影の絵の範囲。どれも太陽に向いた面の上で測る（m） */
export interface SunWindow {
	/** 手前の範囲の中心（ECEF）・面の右・面の上・太陽の向き */
	c: V3; x: V3; y: V3; z: V3;
	/** 手前の半分の幅と高さ */ near: [number, number];
	/** 遠くの半分の幅と高さ・手前の中心からのずれ。真上から見る時は null（手前だけで画面を覆う） */ far: { r: [number, number]; at: [number, number] } | null;
	/** 奥行きの半分 */ deep: number; /** 作った時の上向き */ up: V3;
}

/** 影の濃さの割合：太陽が地平線の近くなら 0（影が限りなく延びる前に消す）。sun＝太陽の向き・up＝その場所の上 */
export const sunStrength = (sun: V3, up: V3): number => smoothstep(Math.sin(SHADOW.low[0] * Math.PI / 180), Math.sin(SHADOW.low[1] * Math.PI / 180), dot(sun, up));

/** 今の視点に要る範囲。old で足りるなら old をそのまま返す */
export function sunWindow(eye: Eye, sun: V3, old: SunWindow | null, size: number): SunWindow {
	const { dist, ground: up } = eye, target = along(eye.pos, eye.fwd, dist), down = dot(eye.fwd, up), tilt = Math.sqrt(Math.max(0, 1 - down * down));
	const near = dist * Math.max(0.9, 0.55 * eye.w / eye.focal), reach = tilt > 0.2 ? SHADOW.reach * tilt * dist : 0, wide = near + reach, ahead = tilt > 0.2 ? unit(along(eye.fwd, up, -down)) : up, middle = along(target, ahead, reach);
	const same = !!old && dot(old.z, sun) > 1 - 6e-8;   // 太陽の動き 0.02 度まで
	if (old && same && !!old.far === reach > 0) {
		const flat = old.near[1] / old.near[0], fits = (p: V3, need: number, r: number, [ax, ay]: [number, number]) => { const d = sub(p, old.c); return Math.abs(dot(d, old.x) - ax) + need <= r && Math.abs(dot(d, old.y) - ay) + need * flat <= r * flat && r <= need * 1.6; };
		if (fits(target, near, old.near[0], [0, 0]) && (!old.far || fits(middle, wide, old.far.r[0], old.far.at))) return old;
	}
	// 面の右は水平に取る：太陽が低いほど、地面は面の上の向きに縮んで見える＝その分だけ範囲を薄くして、細かさを稼ぐ
	const keep = old && same && dot(old.up, up) > 1 - 1e-7, x = keep ? old.x : unit(Math.abs(dot(sun, up)) > 0.9999 ? cross([0, 0, 1], sun) : cross(up, sun)), y = keep ? old.y : cross(sun, x), z = keep ? old.z : sun;
	const high = Math.max(dot(sun, up), 0.05), thin = Math.min(1, high + SHADOW.relief), r: [number, number] = [near * SHADOW.spare, near * SHADOW.spare * thin], R: [number, number] = [wide * SHADOW.spare, wide * SHADOW.spare * thin];
	// 中心は絵の 1 画素の倍数に置く＝取り直しても影の縁が揺れない
	const snap = (v: number, half: number): number => { const step = 2 * half / size; return Math.round(v / step) * step - v; };
	const c = along(along(target, x, snap(dot(target, x), r[0])), y, snap(dot(target, y), r[1])), d = sub(middle, c), at: [number, number] = [dot(d, x), dot(d, y)];
	return { c, x, y, z, up, near: r, far: reach ? { r: R, at: [at[0] + snap(dot(middle, x), R[0]), at[1] + snap(dot(middle, y), R[1])] } : null, deep: (reach ? R[0] * 2 : r[0]) * (1 + SHADOW.relief / high) + 1000 };
}
/** 描き手に渡す数（目からの差 → 影の絵）：右・上・奥行き（0＝太陽の側）の 3 行と、手前 → 遠くの倍率とずれ */
export function sunRows(w: SunWindow, eye: V3): number[] {
	const d = sub(eye, w.c), row = (a: V3, k: number, plus: number): number[] => [a[0] * k, a[1] * k, a[2] * k, dot(d, a) * k + plus], f = w.far;
	return [...row(w.x, 1 / w.near[0], 0), ...row(w.y, 1 / w.near[1], 0), ...row(w.z, -0.5 / w.deep, 0.5), ...(f ? [w.near[0] / f.r[0], w.near[1] / f.r[1], -f.at[0] / f.r[0], -f.at[1] / f.r[1]] : [0, 0, 0, 0])];
}
/** 点 p の周り r の物が、範囲（0＝手前・1＝遠く）に掛かるか */
export function inWindow(w: SunWindow, k: number, p: V3, r: number): boolean {
	const d = sub(p, w.c), [rx, ry] = k ? w.far!.r : w.near, [ax, ay] = k ? w.far!.at : [0, 0]; return Math.abs(dot(d, w.x) - ax) < rx + r && Math.abs(dot(d, w.y) - ay) < ry + r;
}
