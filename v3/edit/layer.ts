// 編集中の図形の絵：地図の上に重ねた 1 枚の canvas。置いた所がすぐに見えるように、地面のタイルには貼らない（編集が終わると、開いたファイルとして貼る）。選んだ物・点・印は geoedit が、その上に描く。
import "./edit.css";
import { arc } from "../kit/geodesic.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import { readGeoPBF } from "../src/geopbf.ts";
import type { LonLat, V3 } from "../src/math.ts";
import { thin } from "../drop/pack.ts";

/** 1 つの地物。type 0＝点・1＝線・2＝面 */
export interface Held {
	type: 0 | 1 | 2;
	parts: Float64Array[];
	/** 西・南・東・北 */ box: [number, number, number, number];
}
/** 長い辺を刻む角度（度） */
const LONG = 1;
/** 辺が大円に沿うように、長い辺を刻む */
export function bent(p: Float64Array): Float64Array {
	let out: number[] | null = null;
	for (let i = 2; i < p.length; i += 2) {
		const a: LonLat = [p[i - 2], p[i - 1]],
			b: LonLat = [p[i], p[i + 1]],
			n = Math.ceil(Math.max(Math.abs(a[0] - b[0]) % 360, Math.abs(a[1] - b[1])) / LONG);
		if (n > 1) out ??= [...p.subarray(0, i)];
		if (!out) continue;
		if (n > 1) for (const q of arc(a, b, Math.min(n, 180)).slice(1, -1)) out.push(q[0], q[1]);
		out.push(b[0], b[1]);
	}
	return out ? Float64Array.from(out) : p;
}
const joined = (p: Float64Array): Float64Array => {
	const q = new Float64Array(p.length + 2);
	q.set(p);
	q.set(p.subarray(0, 2), p.length);
	return q;
};
export function heldOf(type: Held["type"], parts: Float64Array[]): Held {
	const box: Held["box"] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const p of parts)
		for (let i = 0; i < p.length; i += 2) {
			box[0] = Math.min(box[0], p[i]);
			box[1] = Math.min(box[1], p[i + 1]);
			box[2] = Math.max(box[2], p[i]);
			box[3] = Math.max(box[3], p[i + 1]);
		}
	/** 輪は、始めの点へ戻る辺も曲げる（GeoPBF の輪は、閉じる点を持たない） */
	const shut = (p: Float64Array): Float64Array => (type < 2 || (p[0] === p[p.length - 2] && p[1] === p[p.length - 1]) ? p : joined(p));
	return { type, parts: type ? parts.map((p) => bent(shut(p))) : parts, box };
}
/** GeoPBF の地物を、書いてある順（＝geoedit の番号の順）に。種類の混ざった地物は、いちばん広がる種類で描く */
export function heldIn(b: Uint8Array): Held[] {
	const out: Held[] = [];
	readGeoPBF(b, [], ({ shapes }) => {
		const type = Math.max(0, ...shapes.map((s) => s.type)) as Held["type"];
		out.push(
			heldOf(
				type,
				shapes.filter((s) => s.type === type).flatMap((s) => s.parts),
			),
		);
	});
	return out;
}
const css = (c: number): string => `rgba(${c >>> 24},${(c >>> 16) & 255},${(c >>> 8) & 255},${(c & 255) / 255})`;

export class Layer {
	readonly canvas = document.createElement("canvas");
	list: Held[] = [];
	/** 地物ごとに 4 語：塗り・線・太さと点の大きさと見えるか（下の桁）・空き（geoedit の表のまま） */ table = new Uint32Array(0);
	/** 間引いた段ごとの、地球の上の点。高さは、細かい地面が届くと変わるので読み直す */
	private kept = new Map<number, V3[][]>();
	private step = 0;
	private when = 0;
	private globe: Globe;
	constructor(globe: Globe) {
		this.globe = globe;
		this.canvas.className = "edit-shapes";
	}
	set(list: Held[]): void {
		this.list = list;
		this.kept.clear();
	}
	/** 1 つだけ形を替える */
	swap(i: number, h: Held): void {
		this.list[i] = h;
		this.kept.delete(i);
	}
	private at(i: number): V3[][] {
		let l = this.kept.get(i);
		if (l) return l;
		const { globe } = this,
			{ parts, type } = this.list[i];
		l = parts.map((p) => {
			const q = type ? thin(p, this.step, type === 2) : p;
			return Array.from({ length: q.length / 2 }, (_, k) =>
				globe.place([q[2 * k], q[2 * k + 1]], globe.heightAt([q[2 * k], q[2 * k + 1]]) ?? 0),
			);
		});
		this.kept.set(i, l);
		return l;
	}
	draw(): void {
		const { canvas, globe, list, table } = this,
			w = canvas.clientWidth,
			h = canvas.clientHeight,
			dpr = devicePixelRatio || 1,
			g = canvas.getContext("2d")!;
		if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
		}
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		if (!list.length) return;
		const { zoom } = globe.view,
			now = performance.now();
		const step = metersPerPixel(Math.round(zoom) + 1) / 111320;
		if (step !== this.step || now - this.when > 1500) {
			this.kept.clear();
			this.step = step;
			this.when = now;
		} // 画面の半分の画素より細かい曲がりは省く
		// 画面に掛からない物は飛ばす。地球が丸ごと見える所では、全部を見る
		const { lon, lat } = globe.view,
			r = (((Math.hypot(w, h) / 2) * metersPerPixel(zoom)) / 111320) * 1.5 + 0.01,
			wide = r > 30,
			rx = r / Math.max(0.05, Math.cos((Math.min(89, Math.abs(lat) + r) * Math.PI) / 180));
		const { at, ring } = globe.projector();
		g.lineJoin = g.lineCap = "round";
		for (let i = 0; i < list.length; i++) {
			const flags = table[4 * i + 2];
			if (!(flags & 1)) continue;
			const { type, box: b } = list[i];
			if (
				!wide &&
				(b[1] > lat + r ||
					b[3] < lat - r ||
					(rx < 180 && b[2] - b[0] < 180 && Math.abs((((b[0] + b[2]) / 2 - lon + 540) % 360) - 180) > (b[2] - b[0]) / 2 + rx))
			)
				continue;
			const ink = css(table[4 * i + 1]),
				l = this.at(i);
			g.beginPath();
			if (type === 0) {
				const size = ((flags >>> 8) & 255) / 4;
				for (const p of l)
					for (const q of p) {
						const s = at(q);
						if (s) {
							g.moveTo(s[0] + size, s[1]);
							g.arc(s[0], s[1], size, 0, 7);
						}
					}
				g.fillStyle = ink;
				g.fill();
				continue;
			}
			for (const p of l)
				if (type === 2) {
					ring(p).forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
					g.closePath();
				} else {
					let on = false;
					for (const q of p) {
						const s = at(q);
						if (!s) on = false;
						else if (on) g.lineTo(s[0], s[1]);
						else {
							g.moveTo(s[0], s[1]);
							on = true;
						}
					}
				}
			if (type === 2) {
				g.fillStyle = css(table[4 * i]);
				g.fill("evenodd");
			}
			g.lineWidth = (flags >>> 24) / 8;
			g.strokeStyle = ink;
			g.stroke();
		}
	}
	/** 全部が収まる範囲 */
	get bounds(): [number, number, number, number] | null {
		if (!this.list.length) return null;
		const b: Held["box"] = [Infinity, Infinity, -Infinity, -Infinity];
		for (const { box: q } of this.list) {
			b[0] = Math.min(b[0], q[0]);
			b[1] = Math.min(b[1], q[1]);
			b[2] = Math.max(b[2], q[2]);
			b[3] = Math.max(b[3], q[3]);
		}
		return b[0] <= b[2] ? b : null;
	}
}
