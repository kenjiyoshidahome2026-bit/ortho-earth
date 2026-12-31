// 動きを持つ模型を動かす。描き直しは 1 秒に 30 回まで（低スペックモードは 15 回）、画面に見えていない間と、小さすぎて分からない間は休む。
import "./play.css";
import { make } from "../kit/make.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Globe, Solid } from "../src/globe.ts";
import { bend } from "./rig.ts";
import type { Rig } from "./rig.ts";

/** これより小さく見える時は動かさない（px） */
const LEAST = 6;
export class Dance {
	clip = 0;
	private t = 0;
	private on = false;
	private raf = 0;
	private last = 0;
	private out: Float32Array;
	private globe: Globe;
	private solid: Solid;
	private rig: Rig;
	private size: number;
	private where: () => [number, number] | null;
	constructor(
		globe: Globe,
		solid: Solid,
		rig: Rig,
		/** 差し渡し（m） */ size: number,
		/** 今在る所。null＝出ていない */ where: () => [number, number] | null,
	) {
		this.globe = globe;
		this.solid = solid;
		this.rig = rig;
		this.size = size;
		this.where = where;
		this.out = rig.rest.slice();
	}
	get playing(): boolean {
		return this.on;
	}
	get time(): number {
		return this.t;
	}
	play(on: boolean): void {
		if (on === this.on) return;
		this.on = on;
		cancelAnimationFrame(this.raf);
		this.last = 0;
		if (on) this.raf = requestAnimationFrame(this.tick);
	}
	/** 別の動きに替えて、頭から */
	pick(i: number): void {
		this.clip = i;
		this.seek(0);
	}
	seek(t: number): void {
		this.t = t;
		bend(this.rig, this.rig.clips[this.clip], t, this.out);
		this.solid.reshape(this.out);
	}
	private tick = (now: number): void => {
		if (!this.on) return;
		this.raf = requestAnimationFrame(this.tick);
		const past = now - this.last;
		if (this.last && past < (this.globe.lite ? 62 : 30)) return;
		this.last = now;
		if (!this.seen()) return;
		this.seek((this.t + Math.min(past, 1e3) / 1000) % this.rig.clips[this.clip].duration);
	};
	private seen(): boolean {
		const { globe } = this,
			at = globe.showing && globe.body === "earth" ? this.where() : null,
			s = at && globe.project(at);
		if (!s) return false;
		const px = this.size / metersPerPixel(globe.view.zoom),
			far = Math.max(px, 100);
		return px > LEAST && s[0] > -far && s[1] > -far && s[0] < innerWidth + far && s[1] < innerHeight + far;
	}
	close(): void {
		this.play(false);
	}
}
/** 落とした模型の動きを操る棒：再生と、2 つ以上在れば動きの選び */
export function danceFor(
	globe: Globe,
	solid: Solid,
	rig: Rig,
	size: number,
	at: [number, number],
	t: (s: string) => string,
): { close(): void } {
	const d = new Dance(globe, solid, rig, size, () => at),
		play = make("button", { type: "button" }),
		pick = make("select", { ariaLabel: t("Animation"), hidden: rig.clips.length < 2 }),
		bar = make("div", { id: "dance", className: "player" }),
		tell = (): void => {
			play.textContent = d.playing ? "❚❚" : "▶";
			play.ariaLabel = play.title = t(d.playing ? "Pause" : "Play");
		};
	pick.replaceChildren(...rig.clips.map((c, i) => make("option", { value: String(i), textContent: c.name })));
	pick.onchange = () => d.pick(Number(pick.value));
	play.onclick = () => {
		d.play(!d.playing);
		tell();
	};
	const body = (): void => {
			bar.hidden = globe.body !== "earth";
		},
		off = globe.on("body", body);
	bar.replaceChildren(play, pick);
	document.body.append(bar);
	document.body.classList.add("playing");
	d.seek(0);
	d.play(!matchMedia("(prefers-reduced-motion: reduce)").matches);
	tell();
	return {
		close: () => {
			d.close();
			off();
			bar.remove();
			document.body.classList.remove("playing");
		},
	};
}
