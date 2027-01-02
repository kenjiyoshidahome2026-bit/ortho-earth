// 線に沿う名前（道・鉄道・川）。worker が線をつないで渡し、ここで画面の線に沿って字を 1 つずつ置く。
import { Atlas } from "./atlas.ts";
import type { Cell } from "./atlas.ts";
import type { Eye } from "./camera.ts";
import { toScreen } from "./camera.ts";
import type { Data } from "./data.ts";
import { D2R, dot, ecef, len, smoothstep, sub, tilePoint, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import type { Sight } from "./sight.ts";
import { drawSign, inJapan, signSize, signsOf } from "./signs.ts";
import type { Sign } from "./signs.ts";
import { HALO, NIGHT, SIGHT, STREETS } from "./style.ts";
import type { Shown, Theme } from "./themes.ts";
import { say } from "./tongue.ts";
import { boreFade, cover, portals } from "./tunnel.ts";

/** 名前を持つ線 1 本。line＝地球の中心からの位置（m・xyz の並び） */
export interface Street {
	/** 名前ではなく、道路番号の標識を並べる線 */ signs?: Sign[];
	kind: number;
	names: Record<string, string>;
	line: Float64Array;
	/** 地中のトンネル：一番深い所の、地面からの深さ（m）。傾けると線と一緒に消える */ deep?: number;
	/** 自分で持つ見た目（外の style の字）。無ければ STREETS[kind] */ look?: {
		from: number;
		to: number;
		size: number;
		color: string;
		halo: string;
	};
}
const lookOf = (s: Street): { from: number; to?: number; size: number; color: string; halo?: string } => s.look ?? STREETS[s.kind];

// ───────── worker の中 ─────────

/** 同じ名前の線を、2 本だけが出会う端でつなぐ（束は橋やトンネルで線を分けている＝つながないと名前が収まらない） */
export function chain(lines: number[][]): number[][] {
	const key = (x: number, y: number) => Math.round(x * 16384) + "," + Math.round(y * 16384),
		head = (l: number[]) => key(l[0], l[1]),
		tail = (l: number[]) => key(l[l.length - 2], l[l.length - 1]);
	const flip = (l: number[]) => {
		const o: number[] = [];
		for (let i = l.length - 2; i >= 0; i -= 2) o.push(l[i], l[i + 1]);
		return o;
	};
	const ends = new Map<string, Set<number>>(),
		all: (number[] | null)[] = lines.map((l) => l.slice()),
		count = new Map<string, number>();
	const put = (k: string, i: number) => {
		let s = ends.get(k);
		if (!s) ends.set(k, (s = new Set()));
		s.add(i);
	};
	all.forEach((l, i) => {
		for (const k of [head(l!), tail(l!)]) {
			put(k, i);
			count.set(k, (count.get(k) ?? 0) + 1);
		}
	});
	for (const [k, s] of ends) {
		if (count.get(k) !== 2 || s.size !== 2) continue;
		const [i, j] = s;
		let a = all[i]!,
			b = all[j]!;
		if (tail(a) !== k) a = flip(a);
		if (head(b) !== k) b = flip(b);
		const l = a.concat(b.slice(2)),
			far = ends.get(tail(l))!;
		all[i] = l;
		all[j] = null;
		far.delete(j);
		far.add(i);
	}
	return all.filter((l) => !!l);
}
export async function buildStreets(data: Data, order: number, npix: number): Promise<Street[]> {
	const [layers, dem] = await Promise.all([data.named(order, npix), data.heights(order, npix)]),
		at = tilePoint(order, npix),
		groups = new Map<
			string,
			{ kind: number; names: Record<string, string>; signs?: Sign[]; lines: number[][]; bore: number[][] | null }
		>(),
		japan = inJapan(...at(0.5, 0.5));
	for (const [layer, l] of layers)
		for (const f of l.features) {
			if (f.type !== 1 || (!f.props.name && !f.props.ref)) continue;
			const kind = STREETS.findIndex((s) => s.layer === layer && (!s.kinds || s.kinds.includes(f.props.kind)));
			if (kind < 0) continue;
			// 地中のトンネルは、口の組ごとに別の線にする（短くて浅い物は、前後の道とつなぐ）
			let bore = f.props.is_tunnel ? portals(f.props.tun) : null;
			if (bore) {
				const p = f.parts[0],
					i = (p.length >> 2) << 1,
					[u, v] = [p[i], p[i + 1]];
				if (cover(bore, ...at(u, v), dem.at(u, v)) === null) bore = null;
			}
			const own = bore ? "|" + f.props.tun : "";
			const signs = f.props.kind === "highway" || f.props.kind === "major_road" ? signsOf(f.props, japan) : [];
			if (signs.length) {
				const k = "#" + kind + signs.map((s) => s.kind + s.text) + own;
				let g = groups.get(k);
				if (!g) groups.set(k, (g = { kind, names: {}, signs, lines: [], bore }));
				for (const p of f.parts) if (p.length > 3) g.lines.push([...p]);
			}
			if (!f.props.name) continue;
			const k = kind + "|" + f.props.name + own;
			let g = groups.get(k);
			if (!g)
				groups.set(
					k,
					(g = {
						kind,
						names: Object.fromEntries(
							Object.entries(f.props).filter(([k, v]) => /^name(:|$)/.test(k) && typeof v === "string"),
						) as Record<string, string>,
						lines: [],
						bore,
					}),
				);
			for (const p of f.parts) if (p.length > 3) g.lines.push([...p]);
		}
	return [...groups.values()].flatMap(({ kind, names, signs, lines, bore }) =>
		chain(lines).map((l) => {
			const line = new Float64Array((l.length / 2) * 3);
			let deep = 0;
			for (let i = 0; i < l.length / 2; i++) {
				const u = l[2 * i],
					v = l[2 * i + 1],
					[lon, lat] = at(u, v);
				const h = Math.max(0, dem.at(u, v)),
					d = cover(bore, lon, lat, h) ?? 0;
				deep = Math.max(deep, d);
				line.set(ecef(lon, lat, h - d), i * 3);
			}
			return { kind, names, line, ...(signs && { signs }), ...(bore && { deep }) };
		}),
	);
}

// ───────── 描く側 ─────────

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Box = readonly [number, number, number, number];
const FONT = "system-ui, sans-serif";
/** 縦に組める名前（漢字・かなを含む）と、縦に組む時も線に沿って寝かせる字（数字・英字・長音・括弧） */
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/,
	LIES = /[\u0000-\u024fー〜～（）「」・−]/;

/** 1 字ずつ焼いて、回して貼る */
class Glyphs {
	private atlas = new Atlas();
	private key(ch: string, size: number, dpr: number, color: string, halo: string): string {
		return `${ch}|${size}|${dpr}|${color}|${halo}`;
	}
	private cell(ch: string, size: number, dpr: number, color: string, halo: string): Cell | null {
		return this.atlas.get(this.key(ch, size, dpr, color, halo), size * 2 * dpr, size * 2 * dpr, (g) => {
			g.scale(dpr, dpr);
			g.font = `500 ${size}px ${FONT}`;
			g.textAlign = "center";
			g.textBaseline = "middle";
			g.lineJoin = "round";
			g.lineWidth = 2.8;
			g.strokeStyle = halo;
			g.strokeText(ch, size, size);
			g.fillStyle = color;
			g.fillText(ch, size, size);
		});
	}
	/** このコマで焼いてよい残りの字数。初めての街で一度に焼くと引っ掛かるので、数コマに分ける */
	left = 0;
	/** 全部の字が焼けているか。まだなら、残りの数だけ焼いておく */
	ready(chars: string[], size: number, dpr: number, color: string, halo: string): boolean {
		for (const ch of chars)
			if (!this.atlas.has(this.key(ch, size, dpr, color, halo))) {
				if (this.left <= 0) return false;
				this.left--;
				this.cell(ch, size, dpr, color, halo);
			}
		return true;
	}
	draw(g: Ctx, ch: string, x: number, y: number, a: number, size: number, dpr: number, color: string, halo: string): void {
		const q = this.cell(ch, size, dpr, color, halo),
			c = Math.cos(a) * dpr,
			n = Math.sin(a) * dpr;
		if (!q) return;
		g.setTransform(c, n, -n, c, x * dpr, y * dpr);
		g.drawImage(q.cv, q.u, q.v, q.w, q.h, -size, -size, q.w / dpr, q.h / dpr);
	}
}
interface Spot {
	alpha: number;
	seen: number;
	back: boolean;
}
interface Item {
	s: Street;
	text: string;
	chars: string[];
	/** 1 px の字での幅 */ widths: number[];
	width: number;
	upright: boolean;
	/** 頭からの長さ（m） */ run: Float64Array;
	center: V3;
	r: number;
	spots: Map<number, Spot>;
}
interface Glyph {
	ch: string;
	x: number;
	y: number;
	a: number;
}

export class Streets {
	private lang: string;
	private byTile = new WeakMap<Street[], Item[]>();
	private glyphs: Glyphs | null = null;
	private wide = new Map<string, number>();
	private frame = 0;
	private last = 0;
	constructor(lang: string) {
		this.lang = lang;
	}
	setLang(lang: string): void {
		this.lang = lang;
		this.byTile = new WeakMap();
	}
	private read(list: Street[], g: Ctx): Item[] {
		let out = this.byTile.get(list);
		if (out) return out;
		const width = (c: string) => {
			let w = this.wide.get(c);
			if (w === undefined) {
				g.font = `500 100px ${FONT}`;
				this.wide.set(c, (w = g.measureText(c).width / 100));
			}
			return w;
		};
		out = list.map((s) => {
			const text = s.signs ? "#" + s.signs.map((q) => q.text) : say(s.names, this.lang),
				chars = [...text],
				widths = chars.map(width),
				{ line } = s,
				n = line.length / 3,
				run = new Float64Array(n);
			for (let i = 1; i < n; i++)
				run[i] =
					run[i - 1] +
					Math.hypot(line[3 * i] - line[3 * i - 3], line[3 * i + 1] - line[3 * i - 2], line[3 * i + 2] - line[3 * i - 1]);
			const lo = [Infinity, Infinity, Infinity],
				hi = [-Infinity, -Infinity, -Infinity];
			line.forEach((v, i) => {
				lo[i % 3] = Math.min(lo[i % 3], v);
				hi[i % 3] = Math.max(hi[i % 3], v);
			});
			return {
				s,
				text,
				chars,
				widths,
				width: widths.reduce((a, b) => a + b, 0),
				upright: CJK.test(text),
				run,
				center: lo.map((v, i) => (v + hi[i]) / 2) as V3,
				r: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2,
				spots: new Map(),
			};
		});
		this.byTile.set(list, out);
		return out;
	}
	/** 描く。boxes＝地名が取った所（置いた分を足す）・veil＝全体の濃さ・dark＝その場所では明るい字にする。まだ現れる途中の字が在れば true */
	draw(
		g: Ctx,
		eye: Eye,
		zoom: number,
		pitch: number,
		tiles: Street[][],
		dpr: number,
		boxes: Box[],
		veil: number,
		still: boolean,
		dark: (p: V3) => boolean,
		sight?: Sight,
		shown?: Shown,
		theme?: Theme | null,
		/** 切り取られた所か */ gone?: (p: V3) => boolean,
		/** 注視点までのこの倍より遠い所には出さない（低スペックモード：遠くの道は溶けて消える） */ reach = Infinity,
	): boolean {
		const f = ++this.frame,
			now = performance.now(),
			step = still ? 1 : Math.min(0.5, (now - this.last) / 180);
		this.last = now;
		if (veil <= 0.01 || !tiles.length) return false;
		const tx = eye.w / 2 / eye.focal,
			ty = eye.h / 2 / eye.focal,
			far = eye.dist * Math.min(reach, 6 - 4.5 * smoothstep(30, 60, pitch)),
			list: { it: Item; k: number; at: V3; spot: Spot | undefined; rank: number }[] = [];
		const sunk = boreFade(-dot(eye.fwd, unit(eye.pos))) < 0.5; // 地中のトンネルの線が薄くなったら、名前も消す
		for (const t of tiles)
			for (const it of this.read(t, g)) {
				const st = lookOf(it.s),
					{ signs } = it.s;
				if (zoom < st.from || zoom > (st.to ?? 99) || (it.s.deep !== undefined && sunk)) continue;
				if (shown && !it.s.look && !(signs ? shown.road && shown.shield : shown[LAYER[it.s.kind]])) continue;
				const v = sub(it.center, eye.pos),
					z = dot(v, eye.fwd),
					{ r } = it,
					total = it.run[it.run.length - 1],
					scale = eye.focal / Math.max(eye.dist, len(v) - r);
				if (
					total * scale < (signs ? 60 : it.width * st.size) ||
					z < -r ||
					len(v) - r > far ||
					Math.abs(dot(v, eye.right)) - r * 1.5 > (z + r) * tx ||
					Math.abs(dot(v, eye.up)) - r * 1.5 > (z + r) * ty
				)
					continue;
				// 置く所は線の 2 等分・4 等分…の点。寄るほど間の点が増えるだけ＝前からの名前は動かない
				const n = 2 ** Math.max(1, Math.round(Math.log2((total * eye.focal) / eye.dist / STREETS_GAP)));
				for (let i = 1; i < n; i++) {
					const k = i / n,
						at = pointAt(it, k * total),
						s = toScreen(eye, at);
					if (!s || s[0] < 0 || s[0] > eye.w || s[1] < 0 || s[1] > eye.h || s[2] > far || gone?.(at)) continue;
					const spot = it.spots.get(k);
					list.push({ it, k, at, spot: spot && spot.seen === f - 1 ? spot : undefined, rank: it.s.kind + (signs ? 0.5 : 0) });
				}
			}
		list.sort(
			(a, b) =>
				a.rank - b.rank || (b.spot?.alpha ?? 0) - (a.spot?.alpha ?? 0) || b.it.s.line.length - a.it.s.line.length || a.k - b.k,
		);
		const placed = new Map<string, [number, number][]>();
		let count = 0,
			tries = 0,
			fading = false;
		const pens: { line: Glyph[]; alpha: number; size: number; color: string; halo: string }[] = [],
			plates: { signs: Sign[]; x: number; y: number; alpha: number }[] = [];
		(this.glyphs ??= new Glyphs()).left = still ? Infinity : 12;
		for (const { it, k, at, spot } of list) {
			if (count >= 120 || tries >= 600) break;
			const st = lookOf(it.s),
				here = toScreen(eye, at)!,
				same = placed.get(it.text);
			if (same?.some((p) => Math.hypot(p[0] - here[0], p[1] - here[1]) < STREETS_GAP * 0.8)) continue;
			const behind = !!sight?.hidden(
				`${it.text}|${at.map(Math.round)}`,
				eye,
				at,
				here,
				SIGHT.street + (it.s.deep ?? 0) * 2 * Math.tan(pitch * D2R),
				!!spot && spot.alpha > 0,
			);
			if (behind && !spot) continue;
			tries++;
			const s = spot ?? { alpha: 0, seen: 0, back: false };
			if (it.s.signs) {
				// 標識：線の上に、横に並べて立てる
				const { signs } = it.s,
					w = signs.reduce((a, q) => a + signSize(q)[0] + 2, -2),
					b = [here[0] - w / 2 - 3, here[1] - 13, here[0] + w / 2 + 3, here[1] + 13] as const,
					fits =
						!behind &&
						b[0] > 0 &&
						b[1] > 0 &&
						b[2] < eye.w &&
						b[3] < eye.h &&
						!boxes.some((o) => o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1]);
				if (fits) {
					boxes.push(b);
					count++;
					if (same) same.push([here[0], here[1]]);
					else placed.set(it.text, [[here[0], here[1]]]);
				}
				s.alpha = Math.max(0, Math.min(1, s.alpha + (fits ? step : -step)));
				s.seen = f;
				if (s.alpha <= 0) continue;
				it.spots.set(k, s);
				if (s.alpha < 1) fading = true;
				plates.push({ signs, x: here[0], y: here[1], alpha: s.alpha * veil });
				continue;
			}
			const line = layout(it, k, eye, st.size, s, !!spot);
			if (!line) continue;
			const h = st.size * 0.55,
				mine = line.map((c) => [c.x - h, c.y - h, c.x + h, c.y + h] as const),
				fits =
					!behind &&
					!mine.some(
						(m) =>
							m[0] < 0 ||
							m[1] < 0 ||
							m[2] > eye.w ||
							m[3] > eye.h ||
							boxes.some((o) => o[0] < m[2] && o[2] > m[0] && o[1] < m[3] && o[3] > m[1]),
					);
			if (fits) {
				boxes.push(...mine);
				count++;
				if (same) same.push([here[0], here[1]]);
				else placed.set(it.text, [[here[0], here[1]]]);
			}
			const night = dark(at),
				skin = it.s.look ? null : theme,
				color = night ? NIGHT.text : skin ? (STREETS[it.s.kind].layer === "water" ? skin.river : skin.ink) : st.color,
				halo = night ? NIGHT.halo : (st.halo ?? skin?.halo ?? HALO);
			if (!this.glyphs.ready(it.chars, st.size, dpr, color, halo)) {
				fading = true;
				continue;
			}
			s.alpha = Math.max(0, Math.min(1, s.alpha + (fits ? step : -step)));
			s.seen = f;
			if (s.alpha <= 0) continue;
			it.spots.set(k, s);
			if (s.alpha < 1) fading = true;
			pens.push({ line, alpha: s.alpha * veil, size: st.size, color, halo });
		}
		// 焼くのを全部済ませてから貼る（atlas.ts）
		for (const { line, alpha, size, color, halo } of pens) {
			g.globalAlpha = alpha;
			for (const c of line) this.glyphs.draw(g, c.ch, c.x, c.y, c.a, size, dpr, color, halo);
		}
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		for (const { signs, x, y, alpha } of plates) {
			g.globalAlpha = alpha;
			let l = x - signs.reduce((a, q) => a + signSize(q)[0] + 2, -2) / 2;
			for (const q of signs) {
				const [w] = signSize(q);
				drawSign(g, q, l + w / 2, y);
				l += w + 2;
			}
		}
		g.globalAlpha = 1;
		return fading;
	}
}
/** 線の名前が、どの入り切りに従うか（STREETS の番号ごと） */
const LAYER = STREETS.map((s) =>
	s.layer === "water" ? ("place" as const) : s.kinds?.includes("rail") ? ("rail" as const) : ("road" as const),
);
/** 同じ線の名前の間隔（CSS px） */
const STREETS_GAP = 300;

/** 頭から m メートルの所の、前の頂点の番号 */
const before = ({ run }: Item, m: number): number => {
	let a = 0,
		b = run.length - 1;
	while (b - a > 1) {
		const c = (a + b) >> 1;
		if (run[c] <= m) a = c;
		else b = c;
	}
	return a;
};
function pointAt(it: Item, m: number): V3 {
	const {
			run,
			s: { line },
		} = it,
		i = before(it, m),
		t = (m - run[i]) / Math.max(run[i + 1] - run[i], 1e-9),
		q = (c: number) => line[3 * i + c] + (line[3 * i + 3 + c] - line[3 * i + c]) * t;
	return [q(0), q(1), q(2)];
}
/** 線の k（0〜1）の所を真ん中に、字を画面の線に沿って並べる。収まらない・折れ過ぎなら null */
function layout(it: Item, k: number, eye: Eye, size: number, spot: Spot, known: boolean): Glyph[] | null {
	const {
			run,
			s: { line },
			chars,
		} = it,
		m = k * run[run.length - 1],
		i0 = before(it, m),
		mid = toScreen(eye, pointAt(it, m));
	if (!mid) return null;
	/** 真ん中から片側へ、画面の長さが足りるまで頂点をたどる */
	const walk = (i: number, d: 1 | -1, need: number): number[] | null => {
		const out = [mid[0], mid[1]];
		let sum = 0;
		for (; i >= 0 && i < run.length; i += d) {
			const p = toScreen(eye, [line[3 * i], line[3 * i + 1], line[3 * i + 2]]);
			if (!p) return null;
			const x = out[out.length - 2],
				y = out[out.length - 1],
				l = Math.hypot(p[0] - x, p[1] - y);
			if (l < 0.01) continue;
			out.push(p[0], p[1]);
			if ((sum += l) >= need) return out;
		}
		return null;
	};
	const high = (i: number) => (LIES.test(chars[i]) ? it.widths[i] : 1.08) * size,
		tall = chars.reduce((s, _, i) => s + high(i), 0),
		wide = it.width * size,
		need = (it.upright ? Math.max(tall, wide) : wide) / 2 + size * 0.8,
		a = walk(i0, -1, need),
		b = a && walk(i0 + 1, 1, need);
	if (!a || !b) return null;
	const xs: number[] = [],
		ys: number[] = [];
	for (let i = a.length - 2; i > 0; i -= 2) {
		xs.push(a[i]);
		ys.push(a[i + 1]);
	}
	for (let i = 0; i < b.length; i += 2) {
		xs.push(b[i]);
		ys.push(b[i + 1]);
	}
	const cum = [0];
	let zero = 0;
	for (let i = 1; i < xs.length; i++) {
		cum.push(cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
		if (i === a.length / 2 - 1) zero = cum[i];
	}
	const on = (q: number): [number, number] => {
		let i = 1;
		while (i < cum.length - 1 && cum[i] < q) i++;
		const t = (q - cum[i - 1]) / Math.max(cum[i] - cum[i - 1], 1e-6);
		return [xs[i - 1] + (xs[i] - xs[i - 1]) * t, ys[i - 1] + (ys[i] - ys[i - 1]) * t];
	};
	const p = on(zero - wide / 2),
		q = on(zero + wide / 2),
		dx = q[0] - p[0],
		dy = q[1] - p[1],
		down = it.upright && Math.abs(dy) > Math.abs(dx),
		W = down ? tall : wide;
	// 読む向き：縦書きは上から下・横は左から右。縦に近い線では、前のコマの向きを保つ（小さな揺れで裏返らない）
	const [main, side] = down ? [dy, 0] : [dx, Math.abs(dy) * 0.11];
	spot.back = known ? main < (spot.back ? side : -side) : main < 0;
	const out: Glyph[] = [];
	let s = -W / 2,
		prev: number | null = null;
	for (let i = 0; i < chars.length; i++) {
		const w = down ? high(i) : it.widths[i] * size,
			c = s + w / 2,
			sign = spot.back ? -1 : 1,
			o = Math.max(w, size * 1.5) / 2,
			at = on(zero + sign * c),
			u = on(zero + sign * (c - o)),
			v = on(zero + sign * (c + o)),
			ang = Math.atan2(v[1] - u[1], v[0] - u[0]);
		if (prev !== null) {
			const d = Math.abs(((ang - prev + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
			if (d > 0.6) return null;
		}
		prev = ang;
		s += w;
		out.push({ ch: chars[i], x: at[0], y: at[1], a: down && !LIES.test(chars[i]) ? ang - Math.PI / 2 : ang });
	}
	return out;
}
