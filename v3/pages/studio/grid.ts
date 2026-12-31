// EqualTiles の升の枠：引いた世界は Norder 0（基本の 12 面）から、寄るほど細かく、Norder 12 まで。見せ方は EqualTiles のビューア（equaltiles の site/viewer/globe.js）と同じ。
import { cellOf, hpxBoundary, hpxNeighbors, lonLatToNest, nestToLonLat } from "equaltiles";
import type { Drawing, Globe, LonLat } from "../../src/globe.ts";
import { metersPerPixel } from "../../src/camera.ts";
import type { V3 } from "../../src/math.ts";
import { tileSide } from "../../src/math.ts";

export const ORDER = 12;
/** 升が画面でこれ（端末の画素）を超えたら、次の段に割る・一度に描く升の上限 */
const SPLIT = 420,
	MOST = 1500;
const FACES = ["N0", "N1", "N2", "N3", "E0", "E1", "E2", "E3", "S0", "S1", "S2", "S3"];

export const centerOf = (order: number, npix: number): LonLat => {
	const p = nestToLonLat(order, npix);
	return [p[0], p[1]];
};
export const cellName = (npix: number): string => {
	const { face, ix, iy } = cellOf(ORDER, npix);
	return `${face}/${ix}-${iy}`;
};
/** まわりの升。edge＝辺で接する（4 つ）。面の角では、角の隣が 1 つ無い所がある */
export const neighbours = (npix: number): { npix: number; edge: boolean }[] =>
	hpxNeighbors(ORDER, npix).flatMap((n, i) => (n < 0 ? [] : [{ npix: n, edge: i % 2 === 0 }]));
/** いまの枠の段：升の 1 辺が画面で SPLIT に収まる、一番粗い段 */
export const gridOrder = (zoom: number, dpr: number): number =>
	Math.max(0, Math.min(ORDER, Math.ceil(Math.log2((tileSide(0) / metersPerPixel(zoom)) * (Math.min(dpr, 2) / SPLIT)))));

type Line = { at: V3[]; order: number; npix: number };
export class Grid implements Drawing {
	/** 見せている升（ORDER）と、そのまわり。無ければ null */ open: number | null = null;
	/** 枠を出すか（3D で升を見ている間は出さない） */ shown = true;
	hover = -1;
	private globe: Globe;
	private lines = new Map<string, Line>();
	private faces: Line[];
	private names: V3[];
	constructor(globe: Globe) {
		this.globe = globe;
		this.faces = FACES.map((_, f) => this.line(0, f));
		this.names = FACES.map((_, f) => globe.place(centerOf(0, f)));
		// 細かい地面が届いたら、枠をその高さに置き直す
		globe.on("idle", () => {
			if (this.order < 8 || !this.lines.size) return;
			this.lines.clear();
			globe.repaint();
		});
	}
	private line(order: number, npix: number): Line {
		const ring = hpxBoundary(order, npix, Math.max(2, 64 >> order));
		return { order, npix, at: ring.map((p) => this.globe.place(p, order < 8 ? 0 : (this.globe.heightAt(p) ?? 0))) };
	}
	private get(order: number, npix: number): Line {
		const key = order + "/" + npix;
		let l = this.lines.get(key);
		if (!l) {
			if (this.lines.size > 4 * MOST) this.lines.clear();
			this.lines.set(key, (l = this.line(order, npix)));
		}
		return l;
	}
	/** 今の枠の段。升を開いている間は、まわりの 8 升まで見える広さでも、選べる段を出す */
	get order(): number {
		const { zoom } = this.globe.view;
		return this.open !== null && zoom > 13 ? ORDER : gridOrder(zoom, devicePixelRatio || 1);
	}
	/** 画面の点の升（ORDER の段が出ている時だけ） */
	cellAt(x: number, y: number): number | null {
		const p = this.order === ORDER ? this.globe.unproject(x, y) : null;
		return p && lonLatToNest(p[0], p[1], ORDER);
	}
	draw(g: CanvasRenderingContext2D): void {
		const { view, element: el } = this.globe,
			w = el.clientWidth,
			h = el.clientHeight;
		if (!this.shown) return;
		const { at } = this.globe.projector();
		/** 線の道。裏側の点で切る。画面に掛からなければ null */
		const path = (l: Line): Path2D | null => {
			const p = new Path2D();
			let on = false,
				x0 = Infinity,
				x1 = -Infinity,
				y0 = Infinity,
				y1 = -Infinity;
			for (let i = 0; i <= l.at.length; i++) {
				const s = at(l.at[i % l.at.length]);
				if (s) {
					on ? p.lineTo(s[0], s[1]) : p.moveTo(s[0], s[1]);
					x0 = Math.min(x0, s[0]);
					x1 = Math.max(x1, s[0]);
					y0 = Math.min(y0, s[1]);
					y1 = Math.max(y1, s[1]);
				}
				on = !!s;
			}
			return x1 < 0 || y1 < 0 || x0 > w || y0 > h || x0 === Infinity ? null : p;
		};
		const seen: { l: Line; p: Path2D }[] = [];
		if (this.order < 2)
			for (let n = 0; n < 12 * 4 ** this.order; n++) {
				const l = this.get(this.order, n),
					p = path(l);
				if (p) seen.push({ l, p });
			}
		else {
			// 画面の真ん中から、隣へ広げる
			const first = lonLatToNest(view.lon, view.lat, this.order),
				known = new Set([first]);
			for (let q = [first], i = 0; i < q.length && seen.length < MOST; i++) {
				const l = this.get(this.order, q[i]),
					p = path(l);
				if (!p) continue;
				seen.push({ l, p });
				for (const n of hpxNeighbors(this.order, q[i]))
					if (n >= 0 && !known.has(n)) {
						known.add(n);
						q.push(n);
					}
			}
		}
		const near = new Set(this.open === null ? [] : neighbours(this.open).map((n) => n.npix));
		for (const { l, p } of this.order === ORDER ? seen : []) {
			if (l.npix !== this.hover || l.npix === this.open) continue;
			g.fillStyle = "rgba(47, 111, 237, 0.3)";
			g.fill(p);
		}
		g.lineJoin = "round";
		// 白い枠。明るい陸でも沈まないよう、濃い縁を下に敷く
		for (const [style, width] of [
			["rgba(31, 58, 110, 0.45)", 2.8],
			["rgba(255, 255, 255, 0.95)", 1.5],
		] as const) {
			g.strokeStyle = style;
			for (const { l, p } of seen) {
				g.lineWidth = width + (near.has(l.npix) && this.order === ORDER ? 1 : 0);
				g.stroke(p);
			}
		}
		g.strokeStyle = "#ff731a";
		g.lineWidth = 3;
		for (const f of this.faces) {
			const p = path(f);
			if (p) g.stroke(p);
		}
		if (this.open !== null && this.order === ORDER) {
			const p = path(this.get(ORDER, this.open));
			g.strokeStyle = "#2f6fed";
			g.lineWidth = 4;
			if (p) g.stroke(p);
		}
		if (this.order > 1) return;
		g.font = "600 15px system-ui, sans-serif";
		g.textAlign = "center";
		g.textBaseline = "middle";
		g.lineWidth = 3;
		g.strokeStyle = "rgba(12, 17, 32, 0.7)";
		g.fillStyle = "#fff";
		this.names.forEach((v, f) => {
			const s = at(v);
			if (!s) return;
			g.strokeText(FACES[f], s[0], s[1]);
			g.fillText(FACES[f], s[0], s[1]);
		});
	}
}
