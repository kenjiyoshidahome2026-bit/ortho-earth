// カメラ：地面の 1 点（注視点）を、ある距離・方位・傾きから見る。
// zoom は v2 の地球と同じ目盛り（256 px で地球 1 周・緯度によらず同じ z ＝ 同じ縮尺）＝ URL の #z/lat/lon/45t/30r がそのまま通じる。
// どの星でも地球の目盛りのまま＝同じ z なら、月でも火星でも画面の 1 px は同じ m。
import {
	A,
	D2R,
	EARTH_A,
	R2D,
	along,
	clamp,
	cross,
	dot,
	ecef,
	frameAt,
	len,
	rayEllipsoid,
	slerp,
	smoothstep,
	sub,
	toLonLat,
	unit,
	wrapLon,
} from "./math.ts";
import type { LonLat, V3 } from "./math.ts";
import { CHART_MAX, chartClamp, chartHit, chartMin, dragChart, spread } from "./chart.ts";
import type { Chart } from "./chart.ts";

export interface View {
	lon: number;
	lat: number;
	zoom: number;
	/** 度・真上が 0 */ pitch: number;
	/** 度・北が 0・時計回り */ bearing: number;
}
export const FOV = 50 * D2R,
	/** いちばん引くと、海王星と冥王星の軌道まで入る */ MIN_ZOOM = -17,
	MAX_ZOOM = 20,
	MAX_PITCH = 75;
export const metersPerPixel = (zoom: number): number => (2 * Math.PI * EARTH_A) / 256 / 2 ** zoom;

/** 1 コマぶんの目の位置と向き */
export interface Eye {
	pos: V3;
	right: V3;
	up: V3;
	fwd: V3;
	/** 注視点の上向き */ ground: V3;
	dist: number;
	/** 焦点距離（CSS px） */ focal: number;
	w: number;
	h: number;
	/** 楕円体からの目の高さ */ alt: number;
	/** 平らな世界地図（開きかけも含む） */ flat?: Chart;
}

export class Camera {
	view: View;
	w = 1;
	h = 1;
	/** 注視点の高さ（m）。動かしている間は据え置き＝山の上を通っても目が上下しない */
	height = 0;
	maxPitch: number;
	maxZoom = MAX_ZOOM;
	/** 星から星へ渡る間だけ：目の位置と向きをそのまま与える */
	free: Eye | null = null;
	/** 平らな世界地図の開き具合（0＝地球儀・1＝平ら） */
	flat = 0;
	/** 望遠の倍率：大きいほど遠くから見る＝真上から見た建物が外へ倒れない。見えている広さは変わらない（紙に刷る時） */
	lens = 1;
	/** 縦の画角（rad） */
	fov = FOV;
	/** 視線のまわりの傾き（rad・上向きが右へ倒れるのが正）。頁のプログラムが look で決めた時だけ 0 でない */
	roll = 0;
	constructor(view: View, maxPitch = MAX_PITCH) {
		this.maxPitch = maxPitch;
		this.view = this.fix(view);
	}
	fix(v: View, flat = this.flat > 0): View {
		if (flat) {
			const zoom = clamp(v.zoom, Math.min(chartMin(this.w), CHART_MAX), CHART_MAX);
			return {
				lon: wrapLon(v.lon),
				lat: chartClamp(clamp(v.lat, -90, 90), this.h, metersPerPixel(zoom)),
				zoom,
				pitch: 0,
				bearing: 0,
			};
		}
		return {
			lon: wrapLon(v.lon),
			lat: clamp(v.lat, -90, 90),
			zoom: clamp(v.zoom, MIN_ZOOM, this.maxZoom),
			pitch: clamp(v.pitch, 0, this.maxPitch),
			bearing: wrapLon(v.bearing),
		};
	}
	/** その星の見かけの半径（CSS px） */
	get radius(): number {
		return A / metersPerPixel(this.view.zoom);
	}
	eye(): Eye {
		if (this.free) return this.free;
		const { lon, lat, zoom, pitch, bearing } = this.view,
			{ e, n, u } = frameAt(lon, lat);
		const focal = (this.h / 2 / Math.tan(this.fov / 2)) * this.lens,
			dist = metersPerPixel(zoom) * focal;
		const b = bearing * D2R,
			p = pitch * D2R;
		const ahead = along([e[0] * Math.sin(b), e[1] * Math.sin(b), e[2] * Math.sin(b)], n, Math.cos(b));
		const back = along([u[0] * Math.cos(p), u[1] * Math.cos(p), u[2] * Math.cos(p)], ahead, -Math.sin(p));
		const pos = along(ecef(lon, lat, this.height), back, dist),
			fwd: V3 = [-back[0], -back[1], -back[2]];
		const level = cross(ahead, u),
			above = cross(level, fwd),
			c = Math.cos(this.roll),
			s = Math.sin(this.roll);
		return {
			pos,
			right: this.roll ? along([level[0] * c, level[1] * c, level[2] * c], above, -s) : level,
			up: this.roll ? along([above[0] * c, above[1] * c, above[2] * c], level, s) : above,
			fwd,
			ground: u,
			dist,
			focal,
			w: this.w,
			h: this.h,
			alt: toLonLat(pos)[2],
			...(this.flat > 0 && { flat: { t: this.flat, lon, lat } }),
		};
	}
	/** 注視点を動かさずに、目の位置と向きから視点を付け直す（注視点の高さが変わる時） */
	aimAt(p: V3): void {
		const eye = this.eye(),
			roll = this.roll,
			[lon, lat, h] = toLonLat(p),
			{ e, n, u } = frameAt(lon, lat);
		const back = unit(sub(eye.pos, p)),
			dist = len(sub(eye.pos, p));
		const above = along(eye.up.map((v) => v * Math.cos(roll)) as V3, eye.right, -Math.sin(roll)),
			flat: V3 = along(above, eye.fwd, 1); // 真上からでも向きが決まる（上向きと前向きの和の水平成分）
		this.height = h;
		this.view = this.fix({
			lon,
			lat,
			zoom: Math.log2((metersPerPixel(0) * eye.focal) / dist),
			pitch: Math.acos(clamp(dot(back, u), -1, 1)) * R2D,
			bearing: Math.atan2(dot(flat, e), dot(flat, n)) * R2D,
		});
	}
}
/** 画面の点（CSS px）へ向かう半直線の向き */
export function rayAt(eye: Eye, x: number, y: number): V3 {
	const a = (x - eye.w / 2) / eye.focal,
		b = (eye.h / 2 - y) / eye.focal;
	return unit(along(along(eye.fwd, eye.right, a), eye.up, b));
}
/** 画面の点の下の地面（高さ h の楕円体）。空なら null */
export function hitAt(eye: Eye, x: number, y: number, h = 0): V3 | null {
	const d = rayAt(eye, x, y);
	if (eye.flat) return chartHit(eye, d);
	const t = rayEllipsoid(eye.pos, d, h);
	return t === null ? null : along(eye.pos, d, t);
}
/** 地球の点 → 画面 [x, y, 奥行き m]。目の後ろは null */
export function toScreen(eye: Eye, p: V3): V3 | null {
	const r = sub(spread(eye, p), eye.pos),
		z = dot(r, eye.fwd);
	if (z <= 0) return null;
	return [eye.w / 2 + (dot(r, eye.right) / z) * eye.focal, eye.h / 2 - (dot(r, eye.up) / z) * eye.focal, z];
}
/** 地面の点 from が to の所へ来るように地球を回す。極の近くか roll なら、方位も一緒に回す（1 回でぴったり合う） */
export function dragGround(cam: Camera, from: V3, to: V3, roll = false): void {
	if (cam.flat) {
		const [lon, lat] = dragChart({ t: 1, lon: cam.view.lon, lat: cam.view.lat }, from, to);
		cam.view = cam.fix({ ...cam.view, lon, lat });
		return;
	}
	const f = unit(from),
		t = unit(to),
		axis = cross(t, f),
		s = len(axis),
		c = dot(t, f);
	if (s < 1e-15) return;
	const k = unit(axis),
		turn = (v: V3): V3 => along(along([v[0] * c, v[1] * c, v[2] * c], cross(k, v), s), k, dot(k, v) * (1 - c));
	const { lon, lat, bearing } = cam.view,
		fr = frameAt(lon, lat),
		b = bearing * D2R;
	const [lo, la] = toLonLat(turn(ecef(lon, lat, cam.height)));
	let bear = bearing;
	if (roll || Math.abs(la) > 75) {
		const ahead = turn(along([fr.e[0] * Math.sin(b), fr.e[1] * Math.sin(b), fr.e[2] * Math.sin(b)], fr.n, Math.cos(b))),
			g = frameAt(lo, la);
		bear = Math.atan2(dot(ahead, g.e), dot(ahead, g.n)) * R2D;
	}
	cam.view = cam.fix({ ...cam.view, lon: lo, lat: la, bearing: bear });
}

/** 星から星へ渡る道：先に行き先へ向き直り、距離は対数で縮める。from・to＝行き先の星から見た目。t＝0〜1 */
export function voyage(from: Eye, to: Eye): { ms: number; at(t: number): Eye } {
	const d0 = len(from.pos),
		d1 = len(to.pos),
		u0 = unit(from.pos),
		u1 = unit(to.pos);
	return {
		ms: clamp(1800 + 260 * Math.abs(Math.log2(d0 / d1)), 2000, 5000),
		at(t) {
			if (t >= 1) return to;
			const e = t * t * t * (t * (6 * t - 15) + 10),
				dir = slerp(u0, u1, e),
				d = d0 * (d1 / d0) ** e,
				pos: V3 = [dir[0] * d, dir[1] * d, dir[2] * d];
			const look = smoothstep(0, 0.45, t),
				fwd = slerp(from.fwd, slerp([-dir[0], -dir[1], -dir[2]], to.fwd, e), look),
				up = slerp(from.up, to.up, look);
			const right = unit(cross(fwd, Math.abs(dot(fwd, up)) > 0.999 ? from.right : up));
			return { ...to, pos, fwd, right, up: cross(right, fwd), ground: dir, dist: d - A, alt: toLonLat(pos)[2] };
		},
	};
}

/** "#5/35.7/139.7/45t/60r" を読む。地球の他は頭に星の名（"#moon/4/0/0"）。形が違えば null */
export function parseHash(hash: string): (View & { body?: string; time?: number }) | null {
	const p = hash.replace(/^#/, "").split("/"),
		body = /^[a-z]+$/.test(p[0]) ? p.shift() : undefined;
	const [zoom, lat, lon] = p.slice(0, 3).map((s) => (s === "" ? NaN : +s));
	if (![zoom, lat, lon].every(Number.isFinite)) return null;
	const when = p.find((s) => s.startsWith("t="))?.slice(2),
		time = when === undefined ? undefined : Date.parse(when);
	const tail = (k: string) => {
		const t = p.slice(3).find((s) => new RegExp(`^-?[\\d.]+${k}$`).test(s));
		return t ? parseFloat(t) : 0;
	};
	return {
		zoom,
		lat,
		lon,
		pitch: tail("t"),
		bearing: tail("r"),
		...(body && { body }),
		...(time !== undefined && Number.isFinite(time) && { time }),
	};
}
export function buildHash(v: View, body = "earth", time?: number): string {
	const s = [...(body === "earth" ? [] : [body]), v.zoom.toFixed(2), v.lat.toFixed(5), v.lon.toFixed(5)];
	if (Math.round(v.pitch)) s.push(Math.round(v.pitch) + "t");
	if (Math.round(v.bearing)) s.push(Math.round(v.bearing) + "r");
	if (time !== undefined) s.push("t=" + new Date(time).toISOString().slice(0, 16) + "Z");
	return "#" + s.join("/");
}

/** 飛ぶ道：van Wijk & Nuij 2003（引いて・動いて・寄る）。t＝0〜1 → 視点。ms＝かける時間 */
export function flight(from: View, to: View, px: number): { ms: number; at(t: number): View } {
	const a = frameAt(from.lon, from.lat).u,
		b = frameAt(to.lon, to.lat).u,
		ang = Math.acos(clamp(dot(a, b), -1, 1));
	const w0 = px * metersPerPixel(from.zoom),
		w1 = px * metersPerPixel(to.zoom),
		u1 = ang * A,
		rho = 1.42;
	const turn = wrapLon(to.bearing - from.bearing);
	const r = (i: 0 | 1) => {
		const w = i ? w1 : w0,
			q = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho ** 4 * u1 * u1) / (2 * w * rho * rho * u1);
		return Math.log(Math.sqrt(q * q + 1) - q);
	};
	const still = u1 < 1e-3 * Math.min(w0, w1),
		r0 = still ? 0 : r(0),
		S = still ? Math.abs(Math.log(w1 / w0)) / rho : (r(1) - r0) / rho;
	return {
		ms: clamp(Math.max(S * 900, Math.min(900, (Math.abs(turn) + Math.abs(to.pitch - from.pitch)) * 6)), 300, 6000), // 向きと傾きだけ変える時も、目で追える速さで回る
		at(t) {
			if (t >= 1) return to;
			const s = S * t;
			let w: number, u: number;
			if (still) {
				w = w0 * (w1 / w0) ** t;
				u = t;
			} else {
				w = (w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0);
				u = ((w0 / (rho * rho)) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0))) / u1;
			}
			const k = Math.sin(ang),
				p: LonLat =
					k < 1e-9
						? [from.lon + (to.lon - from.lon) * u, from.lat + (to.lat - from.lat) * u]
						: ((m) => [Math.atan2(m[1], m[0]) * R2D, Math.asin(clamp(m[2], -1, 1)) * R2D] as LonLat)(
								along(
									[
										(a[0] * Math.sin((1 - u) * ang)) / k,
										(a[1] * Math.sin((1 - u) * ang)) / k,
										(a[2] * Math.sin((1 - u) * ang)) / k,
									],
									b,
									Math.sin(u * ang) / k,
								),
							);
			return {
				lon: p[0],
				lat: p[1],
				zoom: Math.log2((px * metersPerPixel(0)) / w),
				pitch: from.pitch + (to.pitch - from.pitch) * t,
				bearing: from.bearing + turn * t,
			};
		},
	};
}

/** 範囲 [西, 南, 東, 北] が w×h の画面に収まる、真上からの視点。pad＝縁の余白（px） */
export function fitView(
	[west, south, east, north]: [number, number, number, number],
	w: number,
	h: number,
	{ pad = 40, zooms = [1.5, 12] }: { pad?: number; zooms?: [number, number] } = {},
): { lon: number; lat: number; zoom: number } {
	const lat = (south + north) / 2,
		dx = Math.min(180, east - west) * 111320 * Math.cos((lat * Math.PI) / 180),
		dy = Math.min(150, north - south) * 111000,
		m = Math.max(dx / Math.max(80, w - 2 * pad), dy / Math.max(80, h - 2 * pad), 1e-3);
	return {
		lon: (((west + east) / 2 + 540) % 360) - 180,
		lat,
		zoom: Math.max(zooms[0], Math.min(zooms[1], Math.log2(metersPerPixel(0) / m))),
	};
}
