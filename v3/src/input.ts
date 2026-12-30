// 指・マウス・キーボード → カメラ。つまんだ地面が指について来る。割り当て・向き・量は v2（ortho-core の input.ts）と同じ。
//   マウス  ドラッグ＝動かす・ホイール＝寄り引き・⌘（Mac 以外は Ctrl）＋ホイール＝回す・右／Ctrl＋ドラッグ＝回す（横）と傾ける（縦・下へで倒す）
//           Shift＋ドラッグ＝囲んだ所へ寄る・ダブルクリック＝1 段寄る（Shift で引く）
//   指      1 本＝動かす・2 本＝ひらく・ひねる・そろえて縦に動かす（傾き）
//   キー    矢印＝動かす・Shift＋矢印＝寄り引き（上下）と回転（左右）・⌘／Ctrl＋上下＝傾き・＋／−＝1 段・N＝北を上にして平面へ
import { dragGround, hitAt } from "./camera.ts";
import type { Camera, View } from "./camera.ts";
import { along, clamp, dot, len, smoothstep, sub, toLonLat, unit } from "./math.ts";
import type { V3 } from "./math.ts";

export interface InputHost {
	cam: Camera;
	el: HTMLElement;
	/** 動かし始めた＝飛んでいる途中なら止める */ start(): void;
	moved(): void;
	/** 飛んで行く */ fly(v: Partial<View>): void;
	/** 動かさずに押して離した。何かを押したなら true */ tap(x: number, y: number): boolean;
}
type Pt = { x: number; y: number };

/** ドラッグ 1 px・ホイール 1 px あたりの度と、ホイール 1 px あたりの zoom の段（つまむ動きは 1 回の量が小さいので強くする） */
export const TURN = 0.344,
	TILT = 0.286,
	WHEEL_TURN = 0.573,
	WHEEL_ZOOM = 0.002,
	PINCH_ZOOM = 0.012;
/** 星の見かけの半径がこれより小さければ（CSS px）、つまんで動かす代わりに周りを回る・1 px あたりの度 */
const SMALL = 60,
	ORBIT = 0.35;
const tiny = (cam: Camera): boolean => !cam.flat && cam.radius <= SMALL;
/** 押している間の 1 秒あたり：動かす px・寄り引きの段・回転の度。⌘＋上下 1 回の傾きの度 */
const KEY = { pan: 540, zoom: 1.68, turn: 75, tilt: 4 };
/** 離した後の滑り（MapLibre の定数）：効き・速さの上限・減速 */
const PAN = [0.3, 1400, 2500],
	SPIN = [0.25, 180, 720],
	TIP = [0.3, 90, 1000],
	WINDOW_MS = 160;
/** 離した時の速さ（毎秒）→ 滑る量と時間（ms） */
export function glideOf(speed: number, [ease, max, slow]: number[]): { by: number; ms: number } {
	const v = clamp(speed * ease, -max, max),
		s = Math.abs(v) / (slow * ease);
	return { by: (v * s) / 2, ms: s * 1000 };
}
/** 目から地面の点 p への視線の深さ：地面から 8 度以上なら 1、すれすれで 0（v2 の anchorWeight） */
const grazing = (eye: V3, p: V3): number => smoothstep(0, Math.sin((8 * Math.PI) / 180), dot(unit(sub(eye, p)), unit(p)));
const MAC = /Mac/.test(globalThis.navigator?.platform ?? "");
const ARROWS: Record<string, Pt> = {
	ArrowLeft: { x: -1, y: 0 },
	ArrowRight: { x: 1, y: 0 },
	ArrowUp: { x: 0, y: 1 },
	ArrowDown: { x: 0, y: -1 },
};

interface Glide {
	t: number;
	ms: number;
	done: number;
	pan: Pt;
	turn: number;
	tilt: number;
}

export class Input {
	/** 指が触れている・キーを押している・まだ滑っている */
	get active(): boolean {
		return this.ptrs.size > 0 || this.held.size > 0 || this.zoomLeft !== 0 || this.tiltLeft !== 0 || this.glide !== null;
	}
	/** true＝星から星へ渡っている間（手を受けない） */
	locked = false;
	private pressed: { t: number; x: number; y: number } | null = null;
	private host: InputHost;
	private ptrs = new Map<number, Pt>();
	private grab: V3 | null = null;
	private mode: "pan" | "turn" | "box" = "pan";
	private two: { from: Map<number, Pt>; mode: "" | "tilt" | "free" } | null = null;
	private box: { from: Pt; el: HTMLElement } | null = null;
	private zoomLeft = 0;
	private zoomAt: Pt = { x: 0, y: 0 };
	private tiltLeft = 0;
	private glide: Glide | null = null;
	private trail: { t: number; x: number; y: number }[] = [];
	private held = new Set<string>();
	private shift = false;
	private mouse: Pt | null = null;
	private off = new AbortController();
	constructor(host: InputHost) {
		this.host = host;
		const { el } = host,
			o = { signal: this.off.signal };
		el.style.touchAction = "none";
		if (el.tabIndex < 0) el.tabIndex = 0;
		el.addEventListener("pointerdown", (e) => this.down(e), o);
		el.addEventListener("pointermove", (e) => this.move(e), o);
		for (const t of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.addEventListener(t, (e) => this.up(e), o);
		el.addEventListener(
			"pointerleave",
			() => {
				this.mouse = null;
			},
			o,
		);
		el.addEventListener("wheel", (e) => this.wheel(e), { ...o, passive: false });
		el.addEventListener(
			"dblclick",
			(e) => {
				if (this.locked) return;
				this.begin();
				this.zoom(e.shiftKey ? -1 : 1, this.point(e));
			},
			o,
		);
		el.addEventListener("contextmenu", (e) => e.preventDefault(), o);
		el.addEventListener("keydown", (e) => this.key(e), o);
		addEventListener(
			"keyup",
			(e) => {
				this.shift = e.shiftKey;
				this.held.delete(e.key);
			},
			o,
		);
		addEventListener("blur", () => this.held.clear(), o);
		el.addEventListener("blur", () => this.held.clear(), o);
	}
	/** 人が触れた＝飛行も滑りも止める */
	private begin(): void {
		this.host.start();
		this.glide = null;
	}
	private point(e: MouseEvent): Pt {
		const r = this.host.el.getBoundingClientRect();
		return { x: e.clientX - r.left, y: e.clientY - r.top };
	}
	private hit(p: Pt): V3 | null {
		const { cam } = this.host;
		return hitAt(cam.eye(), p.x, p.y, cam.height);
	}
	private turn(bearing: number, pitch: number): void {
		const { cam } = this.host,
			v = cam.view;
		cam.view = cam.fix({ ...v, bearing: v.bearing + bearing, pitch: v.pitch + pitch });
	}
	private get center(): Pt {
		const { cam } = this.host;
		return { x: cam.w / 2, y: cam.h / 2 };
	}

	private down(e: PointerEvent): void {
		if (this.locked || (e.target instanceof Element && e.target.closest("button, a, input, select"))) return;
		const p = this.point(e),
			touch = e.pointerType === "touch";
		this.begin();
		this.zoomLeft = this.tiltLeft = 0;
		this.dropBox();
		this.host.el.setPointerCapture(e.pointerId);
		this.ptrs.set(e.pointerId, p);
		this.trail = [];
		this.pressed = this.ptrs.size === 1 && e.button === 0 ? { t: performance.now(), ...p } : null;
		this.mode = e.button === 2 || e.ctrlKey ? "turn" : e.shiftKey && !touch ? "box" : "pan";
		if (this.mode === "box") {
			const el = document.createElement("div");
			el.style.cssText =
				"position:absolute;box-sizing:border-box;border:2px dotted #202020;background:rgba(0,0,0,.1);pointer-events:none";
			this.box = { from: p, el };
		}
		this.regroup();
	}
	/** 指の数が変わった */
	private regroup(): void {
		this.two = this.ptrs.size === 2 ? { from: new Map(this.ptrs), mode: "" } : null;
		const p = this.middle();
		this.grab = p && this.hit(p);
	}
	private middle(): Pt | null {
		const l = [...this.ptrs.values()];
		return l.length ? { x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length } : null;
	}
	private move(e: PointerEvent): void {
		const now = this.point(e),
			old = this.ptrs.get(e.pointerId);
		if (e.pointerType !== "touch") this.mouse = now;
		if (!old) return;
		if (!e.buttons) {
			this.up(e, old);
			return;
		} // 押していないのに残っている＝離した知らせがまだ、または届かなかった（窓の外・別のアプリの上で離した時など）
		const dx = now.x - old.x,
			dy = now.y - old.y,
			t = performance.now();
		if (this.two) this.pinch(e.pointerId, old, now);
		else {
			this.ptrs.set(e.pointerId, now);
			if (this.ptrs.size > 2) return;
			if (this.box) {
				this.drawBox(this.box, now);
				return;
			}
			if (this.mode === "turn") this.turn(dx * TURN, dy * TILT);
			else if (this.grab && !tiny(this.host.cam)) this.pull(now);
			else this.orbit(dx, dy);
			this.trail.push({ t, x: dx, y: dy });
			while (t - this.trail[0].t > WINDOW_MS) this.trail.shift();
		}
		this.host.moved();
	}
	/** 2 本の指：12 px 動くまで待ち、そろって縦に動いていれば傾き、違えば寄り引きと回転（途中で混ざらない） */
	private pinch(id: number, old: Pt, now: Pt): void {
		const { cam } = this.host,
			two = this.two!,
			other = [...this.ptrs].find(([k]) => k !== id)![1];
		this.ptrs.set(id, now);
		if (!two.mode) {
			const [u, v] = [...this.ptrs].map(([k, p]) => {
					const q = two.from.get(k)!;
					return { x: p.x - q.x, y: p.y - q.y };
				}),
				lu = Math.hypot(u.x, u.y),
				lv = Math.hypot(v.x, v.y);
			if (Math.max(lu, lv) <= 12) return;
			two.mode =
				lu > 4 && lv > 4 && u.x * v.x + u.y * v.y > 0.7 * lu * lv && Math.abs(u.y + v.y) > 2 * Math.abs(u.x + v.x)
					? "tilt"
					: "free";
			this.grab = this.hit(this.middle()!);
			return;
		}
		if (two.mode === "tilt") {
			this.turn(0, ((now.y - old.y) / 2) * TILT);
			return;
		} // 1 本ずつ届く＝重心の動きは半分
		const a = { x: old.x - other.x, y: old.y - other.y },
			b = { x: now.x - other.x, y: now.y - other.y },
			la = Math.hypot(a.x, a.y),
			lb = Math.hypot(b.x, b.y);
		if (la > 10 && lb > 10) {
			const v = cam.view;
			cam.view = cam.fix({
				...v,
				zoom: v.zoom + Math.log2(lb / la),
				bearing: v.bearing - (Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y) * 180) / Math.PI,
			});
		}
		this.pull(this.middle()!);
	}
	/** 離した。取り消し・捕捉の喪失なら滑らずその場で止まる。押していない動きで気付いた時は、最後に押していた所（at）で離したと見る（滑るのは、たった今まで動かしていた時だけ） */
	private up(e: PointerEvent, at = this.point(e)): void {
		if (!this.ptrs.delete(e.pointerId)) return;
		const q = this.pressed,
			lifted = e.type === "pointerup" || e.type === "pointermove";
		this.pressed = null;
		// 軽く押しただけ＝手の震えで滑らせない
		if (
			q &&
			!this.ptrs.size &&
			this.mode === "pan" &&
			lifted &&
			performance.now() - q.t < 400 &&
			Math.hypot(at.x - q.x, at.y - q.y) < 6
		) {
			this.two = null;
			if (!this.host.tap(at.x, at.y)) this.host.moved();
			return;
		}
		if (this.ptrs.size) {
			this.mode = "pan";
			this.trail = [];
			this.regroup();
			return;
		}
		const now = performance.now(),
			l = this.trail.filter((r) => now - r.t <= WINDOW_MS),
			s = l.length > 1 ? (now - l[0].t) / 1000 : 0;
		l.shift(); // 離した時までで測る＝止めてから離せば、ほとんど滑らない。初めの 1 つは測り始めの印
		if (this.box) {
			if (lifted) this.fit(this.box.from, at);
			this.dropBox();
		} else if (lifted && s > 0) {
			const vx = l.reduce((a, r) => a + r.x, 0) / s,
				vy = l.reduce((a, r) => a + r.y, 0) / s,
				g: Glide = { t: 0, ms: 0, done: 0, pan: { x: 0, y: 0 }, turn: 0, tilt: 0 };
			if (this.mode === "turn") {
				const a = glideOf(vx * TURN, SPIN),
					b = glideOf(vy * TILT, TIP);
				g.turn = a.by;
				g.tilt = b.by;
				g.ms = Math.max(a.ms, b.ms);
			} else {
				const v = Math.hypot(vx, vy),
					a = glideOf(v, PAN);
				g.pan = { x: (vx / v) * a.by || 0, y: (vy / v) * a.by || 0 };
				g.ms = a.ms;
			}
			if (g.ms > 16) this.glide = g;
		}
		this.two = null;
		this.host.moved();
	}

	private drawBox({ from: a, el }: { from: Pt; el: HTMLElement }, b: Pt): void {
		if (!el.parentElement) this.host.el.append(el);
		Object.assign(el.style, {
			left: Math.min(a.x, b.x) + "px",
			top: Math.min(a.y, b.y) + "px",
			width: Math.abs(a.x - b.x) + "px",
			height: Math.abs(a.y - b.y) + "px",
		});
	}
	private dropBox(): void {
		this.box?.el.remove();
		this.box = null;
	}
	/** 囲んだ所が画面いっぱいになるまで寄る */
	private fit(a: Pt, b: Pt): void {
		const { cam } = this.host,
			w = Math.abs(a.x - b.x),
			h = Math.abs(a.y - b.y);
		if (w < 4 || h < 4) return;
		const p = this.hit({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
		if (!p) return;
		const [lon, lat] = toLonLat(p);
		this.host.fly({ lon, lat, zoom: cam.view.zoom + Math.log2(Math.min(cam.w / w, cam.h / h)) });
	}

	/** 星が小さく見える所・星の外をつまんだ時：星の周りを回る */
	private orbit(dx: number, dy: number): void {
		const { cam } = this.host,
			v = cam.view,
			b = (v.bearing * Math.PI) / 180,
			east = dx * Math.cos(b) - dy * Math.sin(b),
			north = -dx * Math.sin(b) - dy * Math.cos(b);
		cam.view = cam.fix({
			...v,
			lon: v.lon - (east * ORBIT) / Math.max(0.2, Math.cos((v.lat * Math.PI) / 180)),
			lat: v.lat - north * ORBIT,
		});
	}
	/** 画面の中心の地面を (dx, dy) だけ動かす */
	private slide(dx: number, dy: number): void {
		const c = this.center;
		if (tiny(this.host.cam)) {
			this.orbit(dx, dy);
			return;
		}
		this.grab = this.hit(c);
		this.pull({ x: c.x + dx, y: c.y + dy });
	}
	/** つまんだ地面を p の下へ */
	private pull(p: Pt): void {
		const { cam } = this.host,
			to = this.grab && this.hit(p);
		if (!to || !this.grab) return;
		const max = cam.eye().dist * 0.5; // 地平線の近くでは指の少しの動きが何百 km にもなる＝1 回の動きを抑える
		if (len(sub(to, this.grab)) > max) {
			this.grab = to;
			return;
		}
		// 方位を保って回すので、1 回では少しずれる（地球が丸く見える引いた所ほど大きい）＝ぴったり合うまで繰り返す
		const start = cam.view;
		for (let at: V3 | null = to, i = 0, off = Infinity; at && i < 12; i++, at = this.hit(p)) {
			const d = len(sub(at, this.grab));
			if (d < cam.eye().dist * 1e-6) return;
			if (d >= off) break;
			off = d;
			dragGround(cam, this.grab, at);
		}
		cam.view = start;
		dragGround(cam, this.grab, to, true); // 方位を保ったままでは合わない所（極の近く）は、方位も一緒に回す
	}
	/** p の下の地面を動かさずに変える */
	private around(p: Pt, change: () => void): void {
		const { cam } = this.host;
		if (tiny(cam)) {
			change();
			return;
		}
		const a = this.hit(p),
			wa = a && grazing(cam.eye().pos, a);
		change();
		const b = this.hit(p);
		if (!a || !b) return;
		// 地球の縁に近い地面は、わずかな違いで何百 km も動く＝縁へ向かって弱め、縁の外（中心で寄り引き）へなめらかにつなぐ
		const w = cam.flat ? 1 : Math.min(wa!, grazing(cam.eye().pos, b)),
			r = len(a),
			m = unit(along(b, sub(a, b), w));
		this.grab = [m[0] * r, m[1] * r, m[2] * r];
		this.pull(p);
	}
	private zoomBy(d: number, p: Pt): void {
		const { cam } = this.host;
		this.around(p, () => {
			cam.view = cam.fix({ ...cam.view, zoom: cam.view.zoom + d });
		});
	}
	private zoom(d: number, p: Pt): void {
		this.zoomLeft = clamp(this.zoomLeft + d, -3, 3);
		this.zoomAt = p;
		this.host.moved();
	}
	private wheel(e: WheelEvent): void {
		e.preventDefault();
		if (this.locked) return;
		this.begin();
		const px = e.deltaY * (e.deltaMode ? 40 : 1),
			p = this.point(e);
		if (MAC ? e.metaKey : e.ctrlKey) {
			this.around(p, () => this.turn(px * WHEEL_TURN, 0));
			this.host.moved();
			return;
		} // Mac の Ctrl＋ホイールはトラックパッドのつまむ動き＝寄り引き
		this.zoom(-px * (e.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM), p);
	}
	private key(e: KeyboardEvent): void {
		const { el } = this.host,
			k = e.key,
			mod = e.metaKey || e.ctrlKey,
			at = this.mouse ?? this.center;
		if (e.target !== el || e.altKey || this.locked) return;
		this.shift = e.shiftKey;
		if (ARROWS[k]) {
			this.begin();
			// ⌘ を押している間、Mac は矢印の keyup を送らない＝押しっぱなしとして数えず、届いた回数で傾ける
			if (mod) {
				this.held.clear();
				this.tiltLeft = clamp(this.tiltLeft + ARROWS[k].y * KEY.tilt, -20, 20);
			} else if (!this.held.has(k)) {
				this.held.add(k);
				this.hold(16);
			}
			this.host.moved();
		} else if (mod) return;
		else if (k === "+" || k === "=" || k === "-" || k === "_") {
			this.begin();
			this.zoom(k === "-" || k === "_" ? -1 : 1, at);
		} else if (k === "n" || k === "N") this.host.fly({ bearing: 0, pitch: 0 });
		else return;
		e.preventDefault();
	}
	/** 押している矢印の分だけ進める */
	private hold(ms: number): void {
		let x = 0,
			y = 0;
		for (const k of this.held) {
			x += ARROWS[k].x;
			y += ARROWS[k].y;
		}
		const s = ms / 1000,
			c = this.center;
		if (this.shift) {
			const { cam } = this.host;
			this.around(this.mouse ?? c, () => {
				cam.view = cam.fix({ ...cam.view, zoom: cam.view.zoom + y * KEY.zoom * s, bearing: cam.view.bearing + x * KEY.turn * s });
			});
		} else this.slide(-x * KEY.pan * s, y * KEY.pan * s);
	}
	/** 1 コマ進める（押しているキー・ホイールの続き・手を離した後の滑り） */
	tick(ms: number): void {
		const near = (left: number, tiny: number) => (Math.abs(left) < tiny ? left : left * (1 - Math.exp(-ms / 70)));
		if (this.held.size) this.hold(ms);
		if (this.zoomLeft) {
			const step = near(this.zoomLeft, 0.004);
			this.zoomBy(step, this.zoomAt);
			this.zoomLeft -= step;
		}
		if (this.tiltLeft) {
			const step = near(this.tiltLeft, 0.05);
			this.turn(0, step);
			this.tiltLeft -= step;
		}
		if (this.glide) {
			const g = this.glide;
			g.t += ms;
			const k = 1 - (1 - Math.min(1, g.t / g.ms)) ** 3,
				d = k - g.done;
			g.done = k;
			if (g.pan.x || g.pan.y) this.slide(g.pan.x * d, g.pan.y * d);
			this.turn(g.turn * d, g.tilt * d);
			if (g.t >= g.ms) this.glide = null;
		}
	}
	destroy(): void {
		this.off.abort();
		this.dropBox();
	}
}
