// 切り抜いた地図に、切り口の壁を付ける（オプション）。`globe.setCut` は切るだけで、地面は薄い膜のまま見える。ここは箱の形も作れて、縁に沿って土の壁を立てる。
import type { Cut, Globe, LonLat, Solid } from "../src/globe.ts";
import { MODEL_STRIDE } from "../src/glb.ts";
import type { Model } from "../src/glb.ts";
import { ecef, frameAt, len, sub, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { rgba } from "./bake.ts";
import type { Color } from "./bake.ts";

export interface CutOptions extends Omit<Cut, "polygon"> {
	polygon?: LonLat[];
	/** 箱：真ん中・幅と奥行き（m）・向き（度・時計回り） */ box?: { center: LonLat; size: [number, number]; bearing?: number };
	/** 切り口の壁の色。false＝付けない（内側を消す時は、いつも付けない） */ wall?: Color | false;
	/** 壁の深さ：一番低い地面から（m）。既定は箱の大きさの 1/12 */ depth?: number;
}
const EARTH: Color = [150, 128, 104];
/** 箱の 4 つの角 */
export function corners({ center, size: [w, h], bearing = 0 }: NonNullable<CutOptions["box"]>): LonLat[] {
	const a = (bearing * Math.PI) / 180,
		east = 111320 * Math.cos((center[1] * Math.PI) / 180);
	return [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1],
	].map(([i, j]) => {
		const x = (i * w) / 2,
			y = (j * h) / 2;
		return [center[0] + (x * Math.cos(a) + y * Math.sin(a)) / east, center[1] + (y * Math.cos(a) - x * Math.sin(a)) / 110950];
	});
}
/** 輪を、間が step（m）までになるよう刻む */
export function along(ring: LonLat[], step: number): LonLat[] {
	return ring.flatMap((a, i) => {
		const b = ring[(i + 1) % ring.length],
			n = Math.max(1, Math.ceil(len(sub(ecef(...a), ecef(...b))) / step));
		return Array.from({ length: n }, (_, k): LonLat => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
	});
}
/** 壁の網。輪の点ごとに、地面の高さから floor まで。切り口より少しだけ内側に立てる */
export function walls(
	line: LonLat[],
	top: ArrayLike<number>,
	floor: number,
	center: V3,
	color: [number, number, number],
	inset: number,
): Model {
	const n = line.length,
		out = new DataView(new ArrayBuffer(n * 4 * MODEL_STRIDE)),
		indices = new Uint32Array(n * 6),
		at = line.map((p) => sub(ecef(...p), center)),
		area = line.reduce((s, p, i) => {
			const q = line[(i + 1) % n];
			return s + p[0] * q[1] - q[0] * p[1];
		}, 0),
		side = area > 0 ? 1 : -1; // 反時計回りなら、左が内側
	const inner = line.map((p, i): LonLat => {
		const { e, n: north } = frameAt(...p),
			a = at[(i + n - 1) % n],
			b = at[(i + 1) % n],
			flat = (d: V3): [number, number] => {
				const x = d[0] * e[0] + d[1] * e[1] + d[2] * e[2],
					y = d[0] * north[0] + d[1] * north[1] + d[2] * north[2],
					l = Math.hypot(x, y) || 1;
				return [x / l, y / l];
			},
			[ax, ay] = flat(sub(at[i], a)),
			[bx, by] = flat(sub(b, at[i])),
			// 前後の辺の、内側への向きの和
			mx = (-ay - by) * side,
			my = (ax + bx) * side,
			k = inset / Math.max(0.3, (mx * mx + my * my) / 2);
		return [p[0] + (mx * k) / (111320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (my * k) / 110950];
	});
	for (let i = 0; i < n; i++) {
		const j = (i + 1) % n,
			a = inner[side > 0 ? i : j],
			b = inner[side > 0 ? j : i],
			ha = top[side > 0 ? i : j],
			hb = top[side > 0 ? j : i],
			q = [ecef(...a, floor), ecef(...b, floor), ecef(...b, hb), ecef(...a, ha)].map((v) => sub(v, center)),
			d = sub(q[1], q[0]),
			u = frameAt(...a).u,
			face = unit([d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]]);
		q.forEach((v, k) => {
			const o = (4 * i + k) * MODEL_STRIDE,
				shade = k < 2 ? 0.72 : 1; // 下ほど暗く
			for (let c = 0; c < 3; c++) {
				out.setFloat32(o + 4 * c, v[c], true);
				out.setFloat32(o + 12 + 4 * c, face[c], true);
				out.setUint8(o + 32 + c, color[c] * shade);
			}
			out.setUint8(o + 35, 255);
		});
		indices.set(
			[0, 1, 2, 0, 2, 3].map((k) => 4 * i + k),
			6 * i,
		);
	}
	return { vertices: out.buffer as ArrayBuffer, indices, parts: [{ first: 0, count: indices.length, image: -1 }], images: [] };
}
/** 切り抜いて、壁を付ける。戻り値＝元に戻す */
export async function cutOut(globe: Globe, o: CutOptions): Promise<() => void> {
	const ring = o.polygon ?? (o.box && corners(o.box));
	if (!ring) throw new Error("cutOut: give a polygon or a box");
	const spec: Cut = { polygon: ring, keep: o.keep, low: o.low, high: o.high, models: o.models };
	globe.setCut(spec);
	let solid: Solid | null = null,
		off = false;
	const undo = (): void => {
		off = true;
		solid?.remove();
		if (globe.cut === spec) globe.setCut(null);
	};
	if (o.wall === false || o.keep === "outside" || o.low !== undefined) return undo;
	const a = ring[0],
		z = ring[ring.length - 1],
		open = a[0] === z[0] && a[1] === z[1] ? ring.slice(0, -1) : ring,
		round = open.reduce((s, p, i) => s + len(sub(ecef(...p), ecef(...open[(i + 1) % open.length]))), 0),
		step = Math.max(2, round / 800),
		line = along(open, step),
		top = (await globe.elevations(line, step)).map((h) => Math.min(h, o.high ?? Infinity)),
		floor = Math.min(...top) - (o.depth ?? round / 48),
		center = ecef(...open[0]),
		c = rgba(o.wall, rgba(EARTH, [0, 0, 0, 255]));
	if (!off) solid = globe.addSolid(walls(line, top, floor, center, [c[0], c[1], c[2]], round / 8000), { center }, true);
	return undo;
}
