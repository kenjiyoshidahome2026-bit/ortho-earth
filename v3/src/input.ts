// 指・マウス・キーボード → カメラ。つまんだ地面が指について来る。
import { dragGround, hitAt } from "./camera.ts";
import type { Camera } from "./camera.ts";
import { clamp, len } from "./math.ts";
import type { V3 } from "./math.ts";

export interface InputHost { cam: Camera; el: HTMLElement; /** 動かし始めた＝飛んでいる途中なら止める */ start(): void; moved(): void }
type Pt = { x: number; y: number };

export class Input {
	/** 指が触れている・まだ滑っている */
	get active(): boolean { return this.ptrs.size > 0 || this.zoomLeft !== 0 || this.slide !== null; }
	private host: InputHost; private ptrs = new Map<number, Pt>(); private grab: V3 | null = null; private turning = false;
	private zoomLeft = 0; private zoomAt: Pt = { x: 0, y: 0 }; private slide: Pt | null = null; private speed: Pt = { x: 0, y: 0 }; private lastMove = 0; private off = new AbortController();
	constructor(host: InputHost) {
		this.host = host; const { el } = host, o = { signal: this.off.signal };
		el.style.touchAction = "none"; if (el.tabIndex < 0) el.tabIndex = 0;
		el.addEventListener("pointerdown", e => this.down(e), o); el.addEventListener("pointermove", e => this.move(e), o);
		for (const t of ["pointerup", "pointercancel"] as const) el.addEventListener(t, e => this.up(e), o);
		el.addEventListener("wheel", e => { e.preventDefault(); host.start(); this.slide = null; this.zoom(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.012 : 0.0025), this.point(e)); }, { ...o, passive: false });
		el.addEventListener("dblclick", e => { host.start(); this.zoom(e.shiftKey ? -1 : 1, this.point(e)); }, o);
		el.addEventListener("contextmenu", e => e.preventDefault(), o);
		el.addEventListener("keydown", e => this.key(e), o);
	}
	private point(e: MouseEvent): Pt { const r = this.host.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
	private hit(p: Pt): V3 | null { const { cam } = this.host; return hitAt(cam.eye(), p.x, p.y, cam.height); }
	private down(e: PointerEvent): void {
		if (e.target instanceof Element && e.target.closest("button, a, input, select")) return;
		this.host.start(); this.slide = null; this.zoomLeft = 0;
		this.host.el.setPointerCapture(e.pointerId); this.ptrs.set(e.pointerId, this.point(e));
		this.turning = e.button === 2 || e.ctrlKey; this.speed = { x: 0, y: 0 }; this.lastMove = performance.now();
		this.regrab();
	}
	private regrab(): void { const p = this.middle(); this.grab = p && this.hit(p); }
	private middle(): Pt | null { const l = [...this.ptrs.values()]; return l.length ? { x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length } : null; }
	private move(e: PointerEvent): void {
		const old = this.ptrs.get(e.pointerId); if (!old) return;
		const now = this.point(e), { cam } = this.host, v = cam.view, two = [...this.ptrs.entries()].find(([id]) => id !== e.pointerId)?.[1], t = performance.now();
		if (this.turning) cam.view = cam.fix({ ...v, bearing: v.bearing + (now.x - old.x) * 0.4, pitch: v.pitch - (now.y - old.y) * 0.3 });
		else if (two) {
			const a = { x: old.x - two.x, y: old.y - two.y }, b = { x: now.x - two.x, y: now.y - two.y }, la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
			const turn = Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y) * 180 / Math.PI, flat = Math.abs(b.y) < Math.abs(b.x) * 0.6;
			const tilt = flat && Math.abs(lb - la) < Math.abs(now.y - old.y) * 0.5 && Math.abs(now.y - old.y) > Math.abs(now.x - old.x) * 1.5;
			if (tilt) cam.view = cam.fix({ ...v, pitch: v.pitch - (now.y - old.y) * 0.25 });
			else if (la > 10 && lb > 10) cam.view = cam.fix({ ...v, zoom: v.zoom + Math.log2(lb / la), bearing: v.bearing - turn });
			this.ptrs.set(e.pointerId, now);
			if (tilt) this.regrab(); else this.pull(this.middle()!);
			this.host.moved(); return;
		}
		else {
			this.pull(now);
			const dt = Math.max(1, t - this.lastMove); this.speed = { x: this.speed.x * 0.6 + (now.x - old.x) / dt * 0.4, y: this.speed.y * 0.6 + (now.y - old.y) / dt * 0.4 };
		}
		this.lastMove = t; this.ptrs.set(e.pointerId, now); this.host.moved();
	}
	private up(e: PointerEvent): void {
		if (!this.ptrs.delete(e.pointerId)) return;
		if (this.ptrs.size) { this.regrab(); return; }
		if (!this.turning && performance.now() - this.lastMove < 60 && Math.hypot(this.speed.x, this.speed.y) > 0.15) { this.slide = this.point(e); this.regrabAt(this.slide); }
		this.turning = false; this.host.moved();
	}
	private regrabAt(p: Pt): void { this.grab = this.hit(p); }
	/** つまんだ地面を p の下へ */
	private pull(p: Pt): void {
		const { cam } = this.host, to = this.grab && this.hit(p);
		if (!to || !this.grab) return;
		const max = cam.eye().dist * 0.5;   // 地平線の近くでは指の少しの動きが何百 km にもなる＝1 回の動きを抑える
		if (len([to[0] - this.grab[0], to[1] - this.grab[1], to[2] - this.grab[2]]) > max) { this.grab = to; return; }
		dragGround(cam, this.grab, to);
	}
	private zoom(d: number, p: Pt): void { this.zoomLeft = clamp(this.zoomLeft + d, -3, 3); this.zoomAt = p; this.host.moved(); }
	private key(e: KeyboardEvent): void {
		const { cam, el } = this.host, v = cam.view, k = e.key, c = { x: el.clientWidth / 2, y: el.clientHeight / 2 }, s = 80;
		if (e.target !== el || e.metaKey || e.ctrlKey) return;
		const by: Record<string, Pt> = { ArrowLeft: { x: s, y: 0 }, ArrowRight: { x: -s, y: 0 }, ArrowUp: { x: 0, y: s }, ArrowDown: { x: 0, y: -s } };
		if (k === "+" || k === "=" || k === "-") { this.host.start(); this.zoom(k === "-" ? -1 : 1, c); }
		else if (by[k]) {
			this.host.start();
			if (e.shiftKey) cam.view = cam.fix({ ...v, bearing: v.bearing - by[k].x / 8, pitch: v.pitch + by[k].y / 16 });
			else { this.regrabAt(c); this.pull({ x: c.x + by[k].x, y: c.y + by[k].y }); }
			this.host.moved();
		} else return;
		e.preventDefault();
	}
	/** 1 コマ進める（ホイールの続き・手を離した後の滑り） */
	tick(ms: number): void {
		const { cam } = this.host;
		if (this.zoomLeft) {
			const step = Math.abs(this.zoomLeft) < 0.004 ? this.zoomLeft : this.zoomLeft * (1 - Math.exp(-ms / 70)), p = this.zoomAt;
			this.regrabAt(p); cam.view = cam.fix({ ...cam.view, zoom: cam.view.zoom + step }); this.pull(p); this.zoomLeft -= step;
		}
		if (this.slide) {
			this.slide = { x: this.slide.x + this.speed.x * ms, y: this.slide.y + this.speed.y * ms }; this.pull(this.slide);
			const k = Math.exp(-ms / 220); this.speed = { x: this.speed.x * k, y: this.speed.y * k };
			if (Math.hypot(this.speed.x, this.speed.y) < 0.02) this.slide = null;
		}
	}
	destroy(): void { this.off.abort(); }
}
