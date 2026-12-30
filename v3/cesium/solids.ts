// Cesium の模型と立体（GLB）を V3 に置く。向きの決まりは V2 の gadget.model と同じ（ENU の回転 3x3・列優先か、右まわりの heading）。
import { Dance } from "../drop/dance.ts";
import { through } from "../drop/kept.ts";
import type { Placed } from "../drop/solid.ts";
import { around, fromAxes, sized, stand, times } from "../drop/turn.ts";
import type { Ask, Report } from "../drop/worker.ts";
import type { Globe, Pose, Solid } from "../src/globe.ts";
import { MODEL_STRIDE } from "../src/glb.ts";
import { ecef, frameAt, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Dress, Quat } from "../src/gpu.ts";

export interface Stance {
	at?: [number, number];
	altitude?: number;
	/** altitude を地面から測る */ lift?: boolean;
	heading?: number;
	rot?: number[] | null;
	scale?: number;
}
export interface Playing {
	animation?: number;
	time?: number;
	speed?: number;
	playing?: boolean;
}
export interface ModelHandle {
	clear(): void;
	setTransform(s: Stance): void;
	readonly animations: { name: string; duration: number }[];
	getAnimation(): Playing | null;
	setAnimation(a: Playing): void;
	play(a?: Playing): void;
	stop(): void;
	strike: Struck;
	/** Model.color と colorBlendMode（highlight＝掛ける・replace＝塗る・mix＝amount だけ寄せる） */
	setColor(t: { color: [number, number, number, number]; blend: "highlight" | "replace" | "mix"; amount: number } | null): void;
	setSilhouette(s: { color: [number, number, number, number]; size: number } | null): void;
}
/** 四元数で回す */
export const swing = ([x, y, z, w]: Quat, v: V3): V3 => {
	const a = 2 * (y * v[2] - z * v[1]),
		b = 2 * (z * v[0] - x * v[2]),
		c = 2 * (x * v[1] - y * v[0]);
	return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a];
};
/** 模型の、地球の上での置き方。from＝模型が自分で引いた原点 */
export function poseOf(s: Stance, from: V3): Pose {
	const [lon, lat] = s.at ?? [0, 0],
		k = s.scale ?? 1,
		r = s.rot,
		own = r ? fromAxes([r[0], r[1], r[2]], [r[3], r[4], r[5]], [r[6], r[7], r[8]]) : around([0, 0, 1], -(s.heading ?? 0)),
		turn = times(stand(lon, lat), own),
		shift = swing(turn, from).map((v) => v * k) as V3,
		far = Math.hypot(...shift);
	if (s.lift) return { at: [lon, lat], height: (s.altitude ?? 0) + (far ? dotUp(lon, lat, shift) : 0), turn: sized(turn, k) };
	const c = ecef(lon, lat, s.altitude ?? 0);
	return { center: [c[0] + shift[0], c[1] + shift[1], c[2] + shift[2]], turn: sized(turn, k) };
}
const dotUp = (lon: number, lat: number, v: V3): number => {
	const { u } = frameAt(lon, lat);
	return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
};

/** 同時に読む数 */
const LINES = 4;
/** 同じ住所の模型は 1 度だけ読む */
export class Shelf {
	private read_ = new Map<string, Promise<Placed>>();
	private busy = 0;
	private queue: (() => void)[] = [];
	private workers = new Set<Worker>();
	read(url: string): Promise<Placed> {
		let p = this.read_.get(url);
		if (!p) {
			this.read_.set(url, (p = this.fetch(url)));
			p.catch(() => this.read_.delete(url));
		}
		return p;
	}
	async file(f: File): Promise<Placed> {
		const url = URL.createObjectURL(f);
		try {
			return await this.fetch(url);
		} finally {
			URL.revokeObjectURL(url);
		}
	}
	private async fetch(url: string): Promise<Placed> {
		if (this.busy >= LINES) await new Promise<void>((go) => this.queue.push(go));
		this.busy++;
		const w = new Worker(new URL("../drop/worker.ts", import.meta.url), { type: "module" });
		this.workers.add(w);
		try {
			return await new Promise<Placed>((ok, no) => {
				w.onmessage = ({ data: m }: MessageEvent<Report>) => {
					if (m.type === "model") {
						m.model.model.keep = true; // 同じ模型を何か所にも置く
						ok(m.model);
					} else if (m.type === "error") no(new Error(m.message));
				};
				w.onerror = (e) => no(new Error(e.message));
				w.postMessage({ url: new URL(url, location.href).href } satisfies Ask);
			});
		} finally {
			w.terminate();
			this.workers.delete(w);
			this.busy--;
			this.queue.shift()?.();
		}
	}
	close(): void {
		for (const w of this.workers) w.terminate();
		this.read_.clear();
	}
}
/** 線（地球の中心から・dir は長さ 1）が当たる一番近い所までの長さ */
export type Struck = (from: V3, dir: V3) => number;
function strike(m: Placed, p: { center: V3; turn: Quat }, from: V3, dir: V3): number {
	const { model } = m,
		f = new Float32Array(model.vertices),
		q = model.indices,
		N = MODEL_STRIDE / 4,
		n = Math.hypot(...p.turn) || 1, // 向きの 4 つ組は、長さの 2 乗が倍率
		back: Quat = [-p.turn[0] / n, -p.turn[1] / n, -p.turn[2] / n, p.turn[3] / n],
		small = (v: V3): V3 => [v[0] / n ** 2, v[1] / n ** 2, v[2] / n ** 2],
		o = small(swing(back, sub(from, p.center))),
		d = small(swing(back, dir));
	let best = Infinity;
	for (let i = 0; i + 2 < q.length; i += 3) {
		const t = through(o, d, f, q[i] * N, q[i + 1] * N, q[i + 2] * N);
		if (t !== null && t < best) best = t;
	}
	return best;
}
export function place(globe: Globe, m: Placed, s: Stance): ModelHandle {
	let now: Stance = { ...s },
		wear: Dress = {},
		speed = 1;
	const pose = (): Pose => (m.own ? { center: m.from, turn: [0, 0, 0, 1] } : poseOf(now, m.from)),
		solid: Solid = globe.addSolid(m.model, pose()),
		dance = m.rig?.clips.length ? new Dance(globe, solid, m.rig, m.size * (s.scale ?? 1), () => now.at ?? m.at) : null;
	const set = (a: Playing): void => {
		if (!dance) return;
		if (a.animation !== undefined && a.animation !== dance.clip) dance.pick(a.animation);
		if (a.time !== undefined) dance.seek(a.time);
		speed = a.speed ?? speed;
		if (a.playing !== undefined) dance.play(a.playing);
	};
	dance?.seek(0);
	return {
		clear: () => {
			dance?.close();
			solid.remove();
		},
		setTransform: (t) => {
			now = { ...now, ...t };
			solid.move(pose());
		},
		animations: m.rig?.clips.map(({ name, duration }) => ({ name, duration })) ?? [],
		getAnimation: () => dance && { animation: dance.clip, time: dance.time, speed, playing: dance.playing },
		setAnimation: set,
		play: (a) => set({ ...a, playing: true }),
		stop: () => dance?.play(false),
		setColor: (t) =>
			solid.dress(
				(wear = { ...wear, tint: t && { color: t.color, mix: t.blend === "highlight" ? null : t.blend === "mix" ? t.amount : 1 } }),
			),
		setSilhouette: (rim) => solid.dress((wear = { ...wear, rim })),
		strike: (from, dir) => {
			const p = pose(),
				[lon, lat] = p.at ?? [0, 0];
			return strike(
				m,
				{ center: p.center ?? ecef(lon, lat, (globe.heightAt([lon, lat]) ?? 0) + (p.height ?? 0)), turn: p.turn! },
				from,
				dir,
			);
		},
	};
}
