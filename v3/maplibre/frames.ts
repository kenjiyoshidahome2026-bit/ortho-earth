// 四隅で置く源（image・canvas・video）：地図の上の canvas へ、細かい三角に分けて、毎コマ引き延ばして描く。
import type { Globe } from "../src/globe.ts";
import { MercatorCoordinate } from "./geo.ts";
import type { SourceSpec } from "./map.ts";

type P3 = [number, number, number];
type Corner = [number, number];
interface One {
	spec: SourceSpec;
	im: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;
	corners: Corner[];
	/** 升の角の地点 */ net: P3[] | null;
	playing: boolean;
}
export const FRAMED = ["image", "canvas", "video"];
const N = 8;
export class Frames {
	readonly list = new Map<string, One>();
	private globe: Globe;
	private asked = 0;
	constructor(globe: Globe) {
		this.globe = globe;
	}
	add(id: string, spec: SourceSpec, failed: (e: Error) => void): void {
		const wake = (): void => this.globe.repaint(),
			o: One = { spec, im: new Image(), corners: spec.coordinates as Corner[], net: null, playing: false };
		if (spec.type === "canvas") {
			const c = typeof spec.canvas === "string" ? document.getElementById(spec.canvas) : spec.canvas;
			if (!(c instanceof HTMLCanvasElement)) throw new Error(`Source "${id}": the canvas was not found.`);
			o.im = c;
			o.playing = spec.animate !== false;
		} else if (spec.type === "video") {
			const v = (o.im = document.createElement("video"));
			v.crossOrigin = "anonymous";
			v.muted = v.loop = v.playsInline = true;
			for (const url of (spec.urls as string[]) ?? []) {
				const s = document.createElement("source");
				s.src = url;
				v.append(s);
			}
			v.onplay = () => ((o.playing = true), wake());
			v.onpause = () => (o.playing = false);
			v.onloadeddata = wake;
			v.play().catch(() => {});
		} else {
			const im = o.im as HTMLImageElement;
			im.crossOrigin = "anonymous";
			im.onload = wake;
			im.onerror = () => failed(new Error(`source ${id}: the image cannot be read`));
			im.src = spec.url as string;
		}
		this.list.set(id, o);
	}
	remove(id: string): void {
		const o = this.list.get(id);
		if (o?.im instanceof HTMLVideoElement) o.im.pause();
		this.list.delete(id);
	}
	private net(o: One): P3[] {
		const m = o.corners.map((c) => MercatorCoordinate.fromLngLat(c)),
			out: P3[] = [];
		for (let j = 0; j <= N; j++)
			for (let i = 0; i <= N; i++) {
				const u = i / N,
					v = j / N,
					mix = (k: "x" | "y"): number => (m[0][k] * (1 - u) + m[1][k] * u) * (1 - v) + (m[3][k] * (1 - u) + m[2][k] * u) * v,
					{ lng, lat } = new MercatorCoordinate(mix("x"), mix("y")).toLngLat();
				out.push(this.globe.place([lng, lat], this.globe.heightAt([lng, lat]) ?? 0) as P3);
			}
		return out;
	}
	draw(g: CanvasRenderingContext2D, id: string, alpha: number, at: (p: P3) => [number, number] | null, tear: number): void {
		const o = this.list.get(id);
		if (!o) return;
		const { im } = o,
			w = im instanceof HTMLImageElement ? im.naturalWidth : im instanceof HTMLVideoElement ? im.videoWidth : im.width,
			h = im instanceof HTMLImageElement ? im.naturalHeight : im instanceof HTMLVideoElement ? im.videoHeight : im.height;
		if (!w || !h || (im instanceof HTMLVideoElement && im.readyState < 2)) return;
		// 地面の高さは後から届くので、時々取り直す
		const now = performance.now();
		if (!o.net || now - this.asked > 1000) {
			o.net = this.net(o);
			this.asked = now;
		}
		const p = o.net.map(at);
		g.globalAlpha = alpha;
		for (let j = 0; j < N; j++)
			for (let i = 0; i < N; i++) {
				const k = j * (N + 1) + i,
					q = [p[k], p[k + 1], p[k + N + 2], p[k + N + 1]];
				if (q.some((c) => !c)) continue;
				const [a, b, c, d] = q as [number, number][];
				if (Math.abs(a[0] - c[0]) > tear) continue;
				this.tri(
					g,
					im,
					w,
					h,
					[a, b, c],
					[
						[i, j],
						[i + 1, j],
						[i + 1, j + 1],
					],
				);
				this.tri(
					g,
					im,
					w,
					h,
					[a, c, d],
					[
						[i, j],
						[i + 1, j + 1],
						[i, j + 1],
					],
				);
			}
		if (o.playing) this.globe.repaint();
	}
	private tri(
		g: CanvasRenderingContext2D,
		im: CanvasImageSource,
		w: number,
		h: number,
		p: [number, number][],
		uv: [number, number][],
	): void {
		const mx = (p[0][0] + p[1][0] + p[2][0]) / 3,
			my = (p[0][1] + p[1][1] + p[2][1]) / 3,
			[s0, s1, s2] = uv.map(([u, v]) => [(u * w) / N, (v * h) / N]),
			det = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]),
			f = (k: 0 | 1): [number, number, number] => {
				const a = ((p[1][k] - p[0][k]) * (s2[1] - s0[1]) - (p[2][k] - p[0][k]) * (s1[1] - s0[1])) / det,
					b = ((p[2][k] - p[0][k]) * (s1[0] - s0[0]) - (p[1][k] - p[0][k]) * (s2[0] - s0[0])) / det;
				return [a, b, p[0][k] - a * s0[0] - b * s0[1]];
			},
			x = f(0),
			y = f(1);
		g.save();
		g.beginPath();
		// 隣との間が透けないよう、半画素だけ外へ
		for (const [px, py] of p) {
			const l = Math.hypot(px - mx, py - my) || 1;
			g.lineTo(px + ((px - mx) / l) * 0.6, py + ((py - my) / l) * 0.6);
		}
		g.clip();
		g.transform(x[0], y[0], x[1], y[1], x[2], y[2]);
		g.drawImage(im, 0, 0);
		g.restore();
	}
}
