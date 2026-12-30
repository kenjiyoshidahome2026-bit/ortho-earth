// 宇宙：太陽系の天体と恒星が、今見ている星（その星に固定した座標）から見て、どこに・どの向きで・どんな大きさで在るか。
// 位置は float64 の m のまま持ち、GPU へは「目からの差」だけを渡す（地面と同じ約束）。
import { ALL, byId } from "./bodies.ts";
import type { BodyInfo } from "./bodies.ts";
import type { Eye } from "./camera.ts";
import { AU_KM, eqToEcl, moonOrbitRel, orbitPointsRel, orientation, bodyPos, satOrbitPoints, satRel } from "./ephem.ts";
import { toScreen } from "./camera.ts";
import { along, apply, clamp, dot, flip, len, rayEllipsoid, smoothstep, sub, unit } from "./math.ts";
import type { M3, V3 } from "./math.ts";

const AU = AU_KM * 1000,
	FONT = "system-ui, sans-serif";
/** 天体 1 つ。at＝今の星の中心からの位置・axes＝その天体の x, y, z 軸（どちらも今の星に固定した座標）・sun＝そこから見た太陽の向き */
export interface Placed {
	body: BodyInfo;
	at: V3;
	axes: M3;
	sun: V3;
}
export interface Ball extends Placed {
	/** 濃さ 0〜1 */ alpha: number;
	/** 大きさの倍率 */ swell: number;
	/** 太陽光を切って一様に照らす */ even: boolean;
}
/** 光の点：黄道の座標での向き・半径 CSS px・色 */
export interface Dot {
	dir: V3;
	size: number;
	color: [number, number, number, number];
}
export interface OrbitLine {
	id: string;
	/** 黄道の座標・起点からの m */ points: Float32Array;
}
/** 1 コマに描く宇宙 */
export interface Sky {
	/** 黄道 → 今の星に固定した座標 */ turn: M3;
	balls: Ball[];
	dots: Dot[];
	orbits: { line: OrbitLine; at: V3; color: [number, number, number, number] }[];
	/** 恒星の見え方 0〜1 */ stars: number;
}

const ms = (t: number): Date => new Date(t);
/** 日心の黄道での位置（m） */
export function helioAt(id: string, t: number): V3 {
	const b = byId.get(id)!,
		sat = b.parent && b.parent !== "earth",
		p = bodyPos(sat ? b.parent! : id, ms(t)),
		r = sat ? satRel(id, ms(t)) : [0, 0, 0];
	return [(p[0] + r[0]) * AU, (p[1] + r[1]) * AU, (p[2] + r[2]) * AU];
}
/** その天体に固定した座標 → 黄道 */
export const axesAt = (id: string, t: number): M3 => orientation(id, ms(t)) as M3;

const rank = (b: BodyInfo): number => (b.parent ? 2 : b.dwarf ? 1 : 0);
export class Space {
	/** 今の星から見た全部の天体 */
	all: Placed[] = [];
	turn: M3 = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	private key = "";
	private lines = new Map<string, OrbitLine>();
	private lineTime = NaN;
	private shown: { p: Placed; x: number; y: number; r: number }[] = [];
	/** 天体の位置を決め直す（同じ秒なら使い回す） */
	place(home: string, t: number): void {
		const key = home + Math.round(t / 1000);
		if (key === this.key) return;
		this.key = key;
		const o = helioAt(home, t),
			turn = (this.turn = flip(axesAt(home, t)));
		this.all = ALL.map((body) => {
			const h = body.id === home ? o : helioAt(body.id, t),
				at = apply(turn, sub(h, o)),
				m = flip(axesAt(body.id, t)); // m の行＝その天体の軸（黄道）
			return {
				body,
				at,
				axes: [apply(turn, m[0]), apply(turn, m[1]), apply(turn, m[2])],
				sun: body.id === "sun" ? [0, 0, 1] : unit(apply(turn, [-h[0], -h[1], -h[2]])),
			};
		});
		if (!(Math.abs(t - this.lineTime) < 6e4)) {
			this.lines.clear();
			this.lineTime = t;
		}
	}
	find(id: string): Placed {
		return this.all.find((p) => p.body.id === id)!;
	}
	private line(id: string): OrbitLine {
		let l = this.lines.get(id);
		if (!l) {
			const d = ms(this.lineTime),
				sat = byId.get(id)!.parent,
				v = id === "moon" ? moonOrbitRel(d) : sat ? satOrbitPoints(id, d, 256, true) : orbitPointsRel(id, d, 720),
				n = v.length / 3,
				points = new Float32Array(id === "moon" ? v.length : v.length + 3),
				o = sat && id !== "moon" ? satRel(id, d) : [0, 0, 0];
			for (let i = 0; i < points.length; i++) points[i] = (v[i % (n * 3)] - o[i % 3]) * AU; // 閉じる・衛星は親からの形なので、衛星からの形に直す
			this.lines.set(id, (l = { id, points }));
		}
		return l;
	}
	/** 目から見える物を選ぶ。photo＝引いた地球の絵の濃さ・covered＝今の星の地面のタイルが揃っている */
	view(eye: Eye, home: BodyInfo, photo: number, covered: boolean, deep: number, sunlight: boolean): Sky {
		const balls: Ball[] = [],
			dots: Dot[] = [],
			orbits: Sky["orbits"] = [],
			back = flip(this.turn),
			sun = this.find("sun");
		this.shown = [];
		const px = (p: V3, r: number) => (r / Math.max(len(sub(p, eye.pos)), 1)) * eye.focal,
			out = Math.log2(Math.max(len(eye.pos) / home.a, 1));
		const add = (dir: V3, size: number, color: Dot["color"]) => dots.push({ dir: apply(back, dir), size, color });
		for (const p of this.all) {
			const { body } = p,
				rel = sub(p.at, eye.pos),
				r = px(p.at, body.a),
				here = body === home,
				parent = body.parent && this.find(body.parent),
				apart = parent ? (len(sub(p.at, parent.at)) / len(rel)) * eye.focal : Infinity;
			// 軌道：天体が点に近づくほど引いてから出す。画面よりずっと大きい輪は消す。
			// 輪の内側に居る間も出さない：向こう側の弧だけが、中心の星から外れた 1 本の線に見える（今の星自身の軌道は、星を通るので出す）
			if (body.id !== "sun") {
				const hub = (parent || sun).at,
					size = len(sub(p.at, hub)),
					ring = px(hub, size),
					near = parent && (parent.body === home || here);
				const a =
					smoothstep(30, 90, ring) *
					(1 - smoothstep(8000, 40000, ring)) *
					smoothstep(...((near ? [3.4, 4.6] : [5, 8]) as [number, number]), out) *
					(here ? 1 : smoothstep(1.05, 1.6, len(sub(eye.pos, hub)) / size));
				if (a > 0.01)
					orbits.push({
						line: this.line(body.id),
						at: p.at,
						color: [...body.color, a * (body.dwarf ? 0.25 : parent ? 0.4 : 0.55)],
					});
			}
			if (dot(rel, eye.fwd) < -body.a) continue;
			const alpha = here ? (body.id === "earth" ? photo : covered ? 0 : 1) : 1;
			if (r > 0.6 && alpha > 0)
				balls.push({
					...p,
					alpha,
					even: here && !sunlight,
					swell: !here ? 1 : body.id === "earth" ? 1.002 : body.ellipsoid ? 1 - (body.low * 1.5 + 5000) / body.a : 1,
				});
			if (body.id === "sun") {
				add(unit(rel), Math.max(r * 2.6, 26), [1, 0.86, 0.62, 0.55]);
				if (r < 3) add(unit(rel), 3.4, [1, 0.97, 0.9, 1]);
			} else if (r < 2.5 && apart > 8)
				add(unit(rel), body.dwarf || (parent && body.id !== "moon") ? 1.5 : 2.3, [
					...(body.color.map((c) => 0.45 + 0.55 * c) as V3),
					smoothstep(8, 20, apart),
				]);
			const s = toScreen(eye, p.at);
			if (s && apart > 14) this.shown.push({ p, x: s[0], y: s[1], r });
		}
		balls.sort((a, b) => len(sub(b.at, eye.pos)) - len(sub(a.at, eye.pos)));
		return { turn: this.turn, balls, dots, orbits, stars: deep };
	}
	/** 画面のその点に、どれかの天体の円盤が在るか */
	covers(x: number, y: number): boolean {
		return this.shown.some((s) => s.r > 3 && Math.hypot(s.x - x, s.y - y) < s.r);
	}
	/** 手前の球に隠れているか */
	private behind(eye: Eye, p: Placed): boolean {
		const v = sub(p.at, eye.pos),
			d = len(v),
			u = unit(v);
		return this.shown.some((q) => {
			if (q.p === p || q.r < 4) return false;
			const w = sub(q.p.at, eye.pos),
				k = dot(w, u);
			return k > 0 && k < d && Math.sqrt(Math.max(0, dot(w, w) - k * k)) < q.p.body.a;
		});
	}
	/** 名前を書く（重なったら、太陽・惑星・準惑星・衛星の順に残す）。書いた所を返す */
	names(g: CanvasRenderingContext2D, eye: Eye, home: BodyInfo, name: (id: string) => string, alpha: number): number[][] {
		const boxes: number[][] = [];
		g.textAlign = "left";
		g.textBaseline = "middle";
		g.lineJoin = "round";
		g.lineWidth = 3;
		g.strokeStyle = "rgba(4,7,16,.75)";
		for (const s of [...this.shown].sort((a, b) => rank(a.p.body) - rank(b.p.body))) {
			const { p, x, y, r } = s,
				moon = p.body.dwarf || (p.body.parent && p.body.id !== "moon");
			if (r > (p.body === home ? 24 : eye.h / 5) || x < 0 || x > eye.w || y < 0 || y > eye.h) continue;
			const text = name(p.body.id),
				size = moon ? 11 : 13;
			g.font = `${moon ? 500 : 600} ${size}px ${FONT}`;
			const x0 = x + Math.max(r, 3) + 6,
				b = [x0 - 4, y - size * 0.7, x0 + g.measureText(text).width + 4, y + size * 0.7];
			if (boxes.some((q) => q[0] < b[2] && q[2] > b[0] && q[1] < b[3] && q[3] > b[1]) || this.behind(eye, p)) continue;
			boxes.push(b);
			g.globalAlpha = alpha * (moon ? 0.8 : 1);
			g.fillStyle = "#e8eefc";
			g.strokeText(text, x0, y);
			g.fillText(text, x0, y);
		}
		g.globalAlpha = 1;
		return boxes;
	}
	/** 画面の点の下（か、すぐ傍）の天体。今の星は数えない */
	hit(eye: Eye, home: BodyInfo, x: number, y: number): string | null {
		let best: string | null = null,
			near = Infinity;
		for (const s of this.shown) {
			const d = Math.hypot(s.x - x, s.y - y) - s.r;
			if (s.p.body !== home && d < 14 && Math.max(d, 0) + 2 * rank(s.p.body) < near && !this.behind(eye, s.p)) {
				near = Math.max(d, 0) + 2 * rank(s.p.body);
				best = s.p.body.id;
			}
		}
		return best;
	}
}

/** 恒星の表（tools/make-sky.mjs）→ 頂点：黄道の向き f32×3・半径 f32・色 unorm8×4 */
export const DOT_STRIDE = 20;
export function readStars(file: ArrayBuffer): ArrayBuffer {
	const src = new DataView(file),
		n = Math.floor(file.byteLength / 6),
		out = new ArrayBuffer(n * DOT_STRIDE),
		dv = new DataView(out);
	for (let i = 0; i < n; i++) {
		const ra = (src.getUint16(i * 6, true) / 65536) * 360,
			dec = (src.getUint16(i * 6 + 2, true) / 65535) * 180 - 90,
			mag = src.getUint8(i * 6 + 4) * 0.04 - 2,
			bv = src.getUint8(i * 6 + 5) * 0.01 - 0.5;
		const k = clamp((7.2 - mag) / 8, 0, 1),
			warm = clamp((bv + 0.2) / 1.8, 0, 1);
		writeDot(dv, i, {
			dir: eqToEcl(ra, dec),
			size: 0.75 + 2.2 * k * k,
			color: [
				0.72 + 0.28 * Math.min(1, warm * 2.2),
				0.82 + 0.1 * Math.min(1, warm * 2) - 0.14 * warm,
				1 - 0.42 * warm,
				0.16 + 0.84 * k ** 1.3,
			],
		});
	}
	return out;
}
export function writeDot(dv: DataView, i: number, d: Dot): void {
	const o = i * DOT_STRIDE;
	d.dir.forEach((v, k) => dv.setFloat32(o + k * 4, v, true));
	dv.setFloat32(o + 12, d.size, true);
	d.color.forEach((v, k) => dv.setUint8(o + 16 + k, Math.round(clamp(v, 0, 1) * 255)));
}

/** 星座とメシエ天体：線（赤経・赤緯の並び）・名前を置く所・言語ごとの名前・天体（番号・種類・赤経・赤緯）と通称（tools/make-figures.mjs） */
export interface FigureFile {
	lines: number[][];
	centers: Record<string, [number, number]>;
	names: Record<string, Record<string, string>>;
	messier: [string, Kind, number, number][];
	called: Record<string, Record<string, string>>;
}
type Kind = "globular" | "open" | "galaxy" | "nebula";
export class Figures {
	/** 線分の両端の向き（黄道） */
	readonly segments: Float32Array;
	private marks: { text: string; dir: V3 }[];
	readonly messier: { text: string; named: boolean; kind: Kind; dir: V3 }[];
	constructor(f: FigureFile, lang: string) {
		const out: number[] = [];
		for (const l of f.lines)
			for (let i = 0; i + 3 < l.length; i += 2) out.push(...eqToEcl(l[i], l[i + 1]), ...eqToEcl(l[i + 2], l[i + 3]));
		this.segments = new Float32Array(out);
		this.marks = Object.entries(f.centers).map(([id, [ra, dec]]) => ({
			text: f.names[lang]?.[id] ?? f.names.en[id] ?? id,
			dir: eqToEcl(ra, dec),
		}));
		this.messier = f.messier
			.map(([id, kind, ra, dec]) => {
				const name = f.called[lang]?.[id] ?? f.called.en[id];
				return { text: name ? `${id} ${name}` : id, named: !!name, kind, dir: eqToEcl(ra, dec) };
			})
			.sort((a, b) => +b.named - +a.named);
	}
	/** 星座の名前と、メシエ天体の記号と名前（記号は v2 と同じ 4 種）。天体に隠れた所と、先に書いた名前 boxes の上には書かない */
	draw(g: CanvasRenderingContext2D, eye: Eye, sky: Sky, hidden: (x: number, y: number) => boolean, boxes: number[][]): void {
		const at = (dir: V3): [number, number] | null => {
			const d = apply(sky.turn, dir),
				s = toScreen(eye, along(eye.pos, d, 1e13)),
				t = rayEllipsoid(eye.pos, d);
			return !s || (t !== null && t > 0) || s[0] < 0 || s[0] > eye.w || s[1] < 0 || s[1] > eye.h || hidden(s[0], s[1])
				? null
				: [s[0], s[1]];
		};
		g.font = `500 12px ${FONT}`;
		g.textAlign = "center";
		g.textBaseline = "middle";
		g.fillStyle = "#93aee6";
		g.globalAlpha = 0.85 * sky.stars;
		for (const { text, dir } of this.marks) {
			const s = at(dir);
			if (!s) continue;
			g.fillText(text, s[0], s[1]);
			const w = g.measureText(text).width / 2;
			boxes.push([s[0] - w, s[1] - 7, s[0] + w, s[1] + 7]);
		}
		g.font = `10px ${FONT}`;
		g.lineWidth = 0.9;
		g.strokeStyle = "#ffc864";
		g.fillStyle = "#ffdc96";
		const seen: { text: string; x: number; y: number }[] = [];
		for (const { text, kind, dir } of this.messier) {
			const s = at(dir);
			if (!s) continue;
			const [x, y] = s,
				r = 4.5;
			g.globalAlpha = 0.7 * sky.stars;
			g.beginPath();
			g.setLineDash(kind === "open" ? [2, 2] : []);
			if (kind === "galaxy") g.ellipse(x, y, r * 1.5, r * 0.6, 0.4, 0, 7);
			else if (kind === "nebula") g.rect(x - r, y - r, r * 2, r * 2);
			else g.arc(x, y, r, 0, 7);
			if (kind === "globular") {
				g.moveTo(x - r, y);
				g.lineTo(x + r, y);
				g.moveTo(x, y - r);
				g.lineTo(x, y + r);
			}
			g.stroke();
			seen.push({ text, x, y });
			boxes.push([x - r, y - r, x + r, y + r]);
		}
		// 名前は通称の在る物から、下・右・左・上の順に空いた所へ。どこも塞がっていれば記号だけ
		g.setLineDash([]);
		g.globalAlpha = 0.8 * sky.stars;
		for (const { text, x, y } of seen) {
			const w = g.measureText(text).width / 2;
			for (const [cx, cy] of [
				[x, y + 13],
				[x + w + 10, y],
				[x - w - 10, y],
				[x, y - 13],
			]) {
				const b = [cx - w - 2, cy - 6, cx + w + 2, cy + 6];
				if (hidden(cx, cy) || boxes.some((q) => q[0] < b[2] && q[2] > b[0] && q[1] < b[3] && q[3] > b[1])) continue;
				boxes.push(b);
				g.fillText(text, cx, cy);
				break;
			}
		}
		g.globalAlpha = 1;
	}
}
