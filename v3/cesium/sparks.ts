// Cesium の粒（ParticleSystem）を、地図の上に描く。粒の生まれ方と動きは Cesium が計算し、ここは届いた所・色・大きさで絵を並べるだけ
import type { Clouds, CloudLayer } from "./clouds.ts";
import { len, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Drawing, Globe } from "../src/globe.ts";

interface Layer {
	n: number;
	/** 地球の中心から測った、初めの粒の所（m）と、そこからのずれ */ origin: number[];
	pos: Float32Array;
	/** 色 0〜255・幅と高さ（px。meters なら m） */ rgba: Uint8Array;
	size: Float32Array;
	meters?: boolean;
}
type Message =
	| ({ type: "layer"; q: string } & Layer)
	| { type: "image"; q: string; image: ImageBitmap | null }
	| { type: "vis"; q: string; on: boolean }
	| { type: "remove"; q: string }
	| ({ type: "clouds"; q: string } & CloudLayer)
	| { type: "clear" };
interface Batch {
	on: boolean;
	image: ImageBitmap | null;
	layer: Layer | null;
	/** 色ごとに染めた絵 */ dyed: Map<number, OffscreenCanvas>;
}
/** 染めた絵の数の上限と、1 辺 px */
const DYES = 256,
	SIDE = 64;
/** 色の番号。似た色は 1 つの絵で済ませる（各 32 段） */
export const dyeOf = (r: number, g: number, b: number): number => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

export class Sparks implements Drawing {
	/** 描き終えたら知らせる（Cesium の側は、それまで次を送らない） */ onmessage: ((m: { type: string }) => void) | null = null;
	private batches = new Map<string, Batch>();
	private globe: Globe;
	/** 立体の雲。初めて頼まれた時に読む */ private clouds: Promise<Clouds> | null = null;
	private far: (() => void) | null = null;
	private off: () => void;
	constructor(globe: Globe) {
		this.globe = globe;
		this.off = globe.addDrawing(this);
	}
	private batch(q: string): Batch {
		let b = this.batches.get(q);
		if (!b) this.batches.set(q, (b = { on: true, image: null, layer: null, dyed: new Map() }));
		return b;
	}
	post(m: Message): void {
		if (m.type === "clouds" || (this.clouds && (m.type === "vis" || m.type === "remove"))) void this.cloudy(m);
		if (m.type === "clouds") return;
		if (m.type === "layer") this.batch(m.q).layer = m;
		else if (m.type === "vis") this.batch(m.q).on = m.on;
		else if (m.type === "image") {
			const b = this.batch(m.q);
			b.image?.close();
			b.image = m.image;
			b.dyed.clear();
		} else if (m.type === "remove") {
			this.batches.get(m.q)?.image?.close();
			this.batches.delete(m.q);
		} else this.clear();
		this.globe.repaint();
	}
	private async cloudy(m: Message): Promise<void> {
		const c = await (this.clouds ??= import("./clouds.ts").then(({ Clouds }) => {
			const it = new Clouds(this.globe.brush);
			if (this.gone) it.destroy();
			else this.far = this.globe.addExtra(it);
			return it;
		}));
		if (this.gone) return;
		if (m.type === "clouds") c.set(m.q, m);
		else if (m.type === "vis") c.show(m.q, m.on);
		else if (m.type === "remove") c.remove(m.q);
		this.globe.redraw();
	}
	private gone = false;
	/** 絵に色を掛ける。絵が無ければ、四角 */
	private dye(b: Batch, r: number, g: number, bl: number): CanvasImageSource {
		const key = dyeOf(r, g, bl);
		if (b.image && key === dyeOf(255, 255, 255)) return b.image;
		const old = b.dyed.get(key);
		if (old) return old;
		if (b.dyed.size >= DYES) b.dyed.clear();
		const k = b.image ? Math.min(1, SIDE / Math.max(b.image.width, b.image.height)) : 1,
			w = Math.max(1, Math.round((b.image?.width ?? 1) * k)),
			h = Math.max(1, Math.round((b.image?.height ?? 1) * k)),
			c = new OffscreenCanvas(w, h),
			x = c.getContext("2d")!;
		x.fillStyle = `rgb(${r},${g},${bl})`;
		x.fillRect(0, 0, w, h);
		if (b.image) {
			x.globalCompositeOperation = "multiply";
			x.drawImage(b.image, 0, 0, w, h);
			x.globalCompositeOperation = "destination-in";
			x.drawImage(b.image, 0, 0, w, h);
		}
		b.dyed.set(key, c);
		return c;
	}
	draw(g: CanvasRenderingContext2D): void {
		const { at } = this.globe.projector(),
			{ pos: eye, focal } = this.globe.eye,
			all: { x: number; y: number; far: number; i: number; b: Batch; l: Layer }[] = [];
		for (const b of this.batches.values()) {
			const l = b.layer;
			if (!b.on || !l) continue;
			for (let i = 0; i < l.n; i++) {
				if (!l.rgba[i * 4 + 3]) continue;
				const p = [0, 1, 2].map((k) => l.origin[k] + l.pos[i * 3 + k]) as V3,
					s = at(p);
				if (s) all.push({ x: s[0], y: s[1], far: len(sub(p, eye)), i, b, l });
			}
		}
		all.sort((a, b) => b.far - a.far);
		g.save();
		for (const { x, y, far, i, b, l } of all) {
			const k = l.meters ? focal / far : 1,
				w = l.size[i * 2] * k,
				h = l.size[i * 2 + 1] * k;
			if (!(w > 0.2) || x + w < 0 || y + h < 0 || x - w > this.globe.eye.w || y - h > this.globe.eye.h) continue;
			g.globalAlpha = l.rgba[i * 4 + 3] / 255;
			g.drawImage(this.dye(b, l.rgba[i * 4], l.rgba[i * 4 + 1], l.rgba[i * 4 + 2]), x - w / 2, y - h / 2, w, h);
		}
		g.restore();
		this.onmessage?.({ type: "drawn" });
	}
	private clear(): void {
		for (const b of this.batches.values()) b.image?.close();
		this.batches.clear();
	}
	remove(): void {
		this.gone = true;
		this.off();
		this.far?.();
		void this.clouds?.then((c) => c.destroy());
		this.clear();
	}
}
