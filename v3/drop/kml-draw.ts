// 読んだ KML（kml.ts）を、V3 が描ける物に分ける（worker の中）：地面に貼る図形 → 地物、絵の印と空中の線 → 注釈（notes.ts）、空中の面 → 網、軌跡 → track.ts。
import earcut from "earcut";
import { angleBetween, slerp, toLL, toVec } from "geopbf/edit/sphere";
import { lonLatToNest } from "equaltiles";
import { extrude } from "../src/extrude.ts";
import type { Prism } from "../src/extrude.ts";
import { MODEL_STRIDE } from "../src/glb.ts";
import type { Model } from "../src/glb.ts";
import type { Pose } from "../src/globe.ts";
import { cross, dot, ecef, len, sub, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Kml, Line, Look, Mark, Paint, Part, Extent } from "./kml.ts";
import type { Note } from "./note.ts";
import { SPAN } from "./track.ts";
import type { Interval, Still } from "./track.ts";

type Props = Record<string, unknown>;
export interface Feat {
	type: "Feature";
	geometry: { type: string; coordinates: unknown };
	properties: Props;
}
/** 空中の面。avail が在れば、その間だけ */
export interface Slab {
	pose: Pose;
	model: Model;
	avail: Interval[] | null;
}
export interface Drawn {
	/** 地面に貼る図形と軌跡 */ features: Feat[];
	notes: Note[];
	slabs: Slab[];
	stills: Still[];
	/** 地物の数（1 つの Placemark を 1 と数える） */ count: number;
	bounds: [number, number, number, number] | null;
}
/** 絵の印の大きさ（px・倍率 1）と数の上限。それより多ければ、点で描く */
const ICON = 32,
	ICONS = 3000;
/** 高さの違いがこれより小さい面は、平らとみなす（m） */
const FLAT = 0.5;
/** 平らな網の 1 辺の上限（度）。これより広い面は、丸みに沿うよう割る */
const WIDE = 0.5;

const css = ({ color, alpha }: Paint): string =>
	color +
	Math.round(alpha * 255)
		.toString(16)
		.padStart(2, "0");
/** simplestyle の名前で。書いてない物は、V3 のいつもの色 */
export function paintProps(k: Look): Props {
	const p: Props = {};
	if (k.line) {
		p.stroke = k.line.color;
		if (k.line.alpha < 1) p["stroke-opacity"] = k.line.alpha;
	}
	if (k.width !== null) p["stroke-width"] = k.width;
	if (k.fill) {
		p.fill = k.fill.color;
		p["fill-opacity"] = k.fill.alpha;
	}
	if (!k.filled) p["fill-opacity"] = 0;
	if (k.icon?.paint) p["marker-color"] = k.icon.paint.color;
	return p;
}
/** 長い辺を、大円に沿って 1 度ごとに刻む（高さも） */
function fine(l: Line): Line {
	const out: Line = [];
	l.forEach((b, i) => {
		if (i) {
			const a = l[i - 1],
				p = toVec(a[0], a[1]),
				q = toVec(b[0], b[1]),
				n = Math.min(256, Math.ceil((angleBetween(p, q) * 180) / Math.PI));
			for (let j = 1; j < n; j++) {
				const [x, y] = toLL(slerp(p, q, j / n));
				out.push([x, y, a[2] + ((b[2] - a[2]) * j) / n]);
			}
		}
		out.push(b);
	});
	return out;
}
const noteOf = (type: 0 | 1, l: Line, props: Props, over: boolean, wall: boolean, avail: Interval[] | null): Note => ({
	type,
	parts: [new Float64Array(l.flatMap(([x, y]) => [x, y]))],
	props,
	flat: false,
	air: { h: [new Float64Array(l.map((p) => p[2]))], over, wall },
	avail,
});
/** 絵の印：色を掛けて、出す大きさの 2 倍に縮める */
async function stamp(b: Blob, tint: Paint | null, w: number, h: number): Promise<{ im: ImageBitmap; w: number; h: number }> {
	const im = await createImageBitmap(b),
		k = Math.min(1, (2 * Math.max(w, h)) / Math.max(im.width, im.height)),
		c = new OffscreenCanvas(Math.max(1, Math.round(im.width * k)), Math.max(1, Math.round(im.height * k))),
		g = c.getContext("2d")!;
	g.imageSmoothingQuality = "high";
	g.drawImage(im, 0, 0, c.width, c.height);
	if (tint && tint.color !== "#ffffff") {
		g.globalCompositeOperation = "multiply";
		g.fillStyle = tint.color;
		g.fillRect(0, 0, c.width, c.height);
		g.globalCompositeOperation = "destination-in";
		g.drawImage(im, 0, 0, c.width, c.height);
	}
	if (tint && tint.alpha < 1) {
		g.globalCompositeOperation = "destination-in";
		g.fillStyle = `rgba(0,0,0,${tint.alpha})`;
		g.fillRect(0, 0, c.width, c.height);
	}
	const own = { w: im.width, h: im.height };
	im.close();
	return { im: c.transferToImageBitmap(), ...own };
}
const along = ({ n, unit }: Extent, full: number, own: number): number =>
	unit === "fraction" ? n * full : ((unit === "pixels" ? n : own - n) * full) / own;

// ── 空中の面 ──
interface Sheet3 {
	rings: Line[];
	paint: Paint;
	wall: boolean;
}
const rgb = (c: string): Prism["rgb"] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Prism["rgb"];
/** 面を網に。低い所は low（m）まで壁を下ろす。origin＝頂点の原点 */
export function net(list: Sheet3[], origin: V3, low: number): Model {
	const v: number[] = [],
		index: number[] = [],
		parts: Model["parts"] = [];
	const put = (p: V3, n: V3): number => v.push(...sub(p, origin), ...n, 0, 0, 0) / 9 - 1,
		ink: number[] = [];
	const add = ({ rings, paint, wall }: Sheet3): void => {
		const [r, g, b] = rgb(paint.color),
			dye = (r | (g << 8) | (b << 16) | (Math.round(paint.alpha * 255) << 24)) >>> 0,
			at = rings.map((l) => {
				const o = l.slice(),
					[a, z] = [o[0], o[o.length - 1]];
				if (o.length > 3 && a[0] === z[0] && a[1] === z[1] && a[2] === z[2]) o.pop();
				return o;
			}),
			pts = at.map((l) => l.map(([x, y, z]) => ecef(x, y, z)));
		// 立った壁の面も割れるよう、面の向き（Newell）に合わせた平面へ写してから三角に分ける
		let n: V3 = [0, 0, 0];
		const o = pts[0][0];
		pts[0].forEach((p, i) => {
			const c = cross(sub(p, o), sub(pts[0][(i + 1) % pts[0].length], o));
			n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
		});
		if (len(n) < 1e-9) return;
		n = unit(n);
		const e = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)),
			f = cross(n, e),
			xy: number[] = [],
			holes: number[] = [];
		for (const l of pts) {
			if (xy.length) holes.push(xy.length / 2);
			for (const p of l) xy.push(dot(sub(p, o), e), dot(sub(p, o), f));
		}
		const up = dot(n, unit(o)) < -0.01 ? (n.map((x) => -x) as V3) : n,
			first = v.length / 9;
		for (const p of pts.flat()) {
			put(p, up);
			ink.push(dye);
		}
		for (const t of earcut(xy, holes)) index.push(first + t);
		if (!wall) return;
		at.forEach((l, k) =>
			l.forEach((a, i) => {
				const j = (i + 1) % l.length,
					[p, q] = [pts[k][i], pts[k][j]],
					c = ecef(l[j][0], l[j][1], Math.min(low, l[j][2])),
					d = ecef(a[0], a[1], Math.min(low, a[2])),
					w = cross(sub(q, p), sub(d, p));
				if (len(w) < 1e-9) return;
				const m = unit(w),
					s = put(p, m);
				put(q, m);
				put(c, m);
				put(d, m);
				ink.push(dye, dye, dye, dye);
				index.push(s, s + 1, s + 2, s, s + 2, s + 3);
			}),
		);
	};
	for (const thin of [false, true]) {
		const first = index.length;
		for (const s of list) if (s.paint.alpha < 0.98 === thin) add(s);
		if (index.length > first) parts.push({ first, count: index.length - first, image: -1, ...(thin && { thin }) });
	}
	const out = new DataView(new ArrayBuffer(ink.length * MODEL_STRIDE));
	ink.forEach((c, i) => {
		for (let k = 0; k < 8; k++) out.setFloat32(i * MODEL_STRIDE + 4 * k, v[9 * i + k], true);
		out.setUint32(i * MODEL_STRIDE + 32, c, true);
	});
	return { vertices: out.buffer as ArrayBuffer, indices: Uint32Array.from(index), parts, images: [] };
}
const boxOf = (l: Line): Prism["box"] => [
	Math.min(...l.map((p) => p[0])),
	Math.min(...l.map((p) => p[1])),
	Math.max(...l.map((p) => p[0])),
	Math.max(...l.map((p) => p[1])),
];
/** 広くて平らな面は、丸みに沿って割る立体（extrude.ts）に。底は、壁が在れば海面、無ければすぐ下 */
function wide({ rings, paint, wall }: Sheet3): Slab["model"] & { center: V3 } {
	const box = boxOf(rings[0]),
		top = rings[0][0][2],
		mid: [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
		center = ecef(...mid, top),
		open = (l: Line): Float64Array => {
			const o = l.flatMap(([x, y]) => [x, y]);
			return new Float64Array(o[0] === o.at(-2) && o[1] === o.at(-1) ? o.slice(0, -2) : o);
		},
		p: Prism = { rings: rings.map(open), base: wall ? 1e-3 : Math.max(1e-3, top - 1), top, rgb: rgb(paint.color), box, mid, piece: 0 },
		m = extrude([p], center, { foot: () => 0, under: () => 0 });
	if (paint.alpha < 0.98) {
		const d = new Uint8Array(m.vertices);
		for (let i = 35; i < d.length; i += MODEL_STRIDE) d[i] = Math.round(paint.alpha * 255);
		m.parts[0].thin = true;
	}
	return { ...m, center };
}

export async function drawn(k: Kml): Promise<Drawn> {
	const out: Drawn = { features: [], notes: [], slabs: [], stills: [], count: k.marks.length, bounds: null },
		b = [Infinity, Infinity, -Infinity, -Infinity],
		see = (l: Line): void => {
			for (const [x, y] of l) {
				b[0] = Math.min(b[0], x);
				b[1] = Math.min(b[1], y);
				b[2] = Math.max(b[2], x);
				b[3] = Math.max(b[3], y);
			}
		};
	let icons = 0;
	const stamps = new Map<string, Promise<Awaited<ReturnType<typeof stamp>> | null>>(),
		ids = new Map<Blob, number>(),
		urls = new Map<Blob, Promise<string>>(),
		dataUrl = (f: Blob): Promise<string> => {
			let u = urls.get(f);
			if (!u)
				urls.set(
					f,
					(u = f.arrayBuffer().then((a) => {
						const d = new Uint8Array(a);
						let s = "";
						for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
						return `data:${/^image\//.test(f.type) ? f.type : "image/png"};base64,${btoa(s)}`;
					})),
				);
			return u;
		};
	/** 絵の印 1 つ分の、大きさと絵。絵が読めなければ null */
	const pictured = async (look: Look): Promise<{ icon: ImageBitmap; pin: NonNullable<Note["pin"]> } | null> => {
		const i = look.icon;
		if (!i?.image || !i.scale) return null;
		const { image, paint, scale } = i;
		if (!ids.has(image)) ids.set(image, ids.size);
		const key = [ids.get(image), paint?.color, paint?.alpha, scale].join();
		let s = stamps.get(key);
		if (!s) stamps.set(key, (s = stamp(image, paint, ICON * scale, ICON * scale).catch(() => null)));
		const im = await s;
		if (!im) return null;
		const long = Math.max(im.w, im.h),
			w = (ICON * scale * im.w) / long,
			h = (ICON * scale * im.h) / long;
		return {
			icon: im.im,
			pin: {
				w,
				h,
				x: along(i.spot[0], w, im.w),
				y: h - along(i.spot[1], h, im.h),
				turn: i.heading,
				px: look.letters ? Math.min(40, 13 * look.letters) : 0,
				ink: look.label ? css(look.label) : "#fff",
			},
		};
	};
	/** 高さを地面から測る面は、場所ごとに。海抜で測る面は、まとめて */
	const above: { s: Sheet3; avail: Interval[] | null }[] = [],
		sea: typeof above = [];
	const point = async (m: Mark, p: Extract<Part, { type: "point" }>, props: Props): Promise<Feat | null> => {
		const { look, avail } = m,
			up = p.mode !== "ground" && p.at[0][2] !== 0,
			pic = icons < ICONS ? await pictured(look) : null;
		if (!pic && !(up && icons < ICONS))
			return { type: "Feature", geometry: { type: "Point", coordinates: p.at[0].slice(0, 2) }, properties: props };
		icons++;
		const n = noteOf(0, up ? p.at : [[p.at[0][0], p.at[0][1], 0]], { ...props }, !up || p.mode === "above", p.wall && up, avail);
		n.props["@fill"] = look.icon?.paint?.color ?? "#cc4444";
		n.props["@stroke"] = look.line ? css(look.line) : "#ffffff";
		n.pin = pic?.pin ?? { w: 8, h: 8, x: 4, y: 4, turn: 0, px: 0, ink: "#fff" };
		if (pic) n.icon = pic.icon;
		out.notes.push(n);
		return null;
	};
	for (const m of k.marks) {
		const { look, avail } = m,
			props: Props = {
				...m.props,
				...Object.fromEntries(Object.entries(paintProps(look)).filter(([k]) => m.props[k] === undefined)),
			},
			flat = new Map<string, unknown[]>();
		if (avail) props[SPAN] = avail;
		// 地物の属性は GeoPBF を通るので、字にして持たせる
		if (props["@photo"] instanceof Blob) props["@photo"] = await dataUrl(props["@photo"]);
		const lay = (type: string, c: unknown): void => void (flat.get(type) ?? flat.set(type, []).get(type)!).push(c);
		for (const p of m.parts) {
			if (p.type === "point") {
				see(p.at);
				const f = await point(m, p, props);
				if (f) lay("Point", f.geometry.coordinates);
			} else if (p.type === "line") {
				see(p.at);
				const up = p.mode !== "ground" && p.at.some((q) => q[2] !== 0);
				if (!up)
					lay(
						"LineString",
						p.at.map((q) => q.slice(0, 2)),
					);
				else {
					const n = noteOf(1, fine(p.at), { ...props }, p.mode === "above", p.wall, avail);
					n.props["@stroke"] = look.line ? css(look.line) : "#ff7f0e";
					n.props["@width"] = look.width ?? 2;
					n.props["@fill"] = css(look.filled ? (look.fill ?? { color: "#ff7f0e", alpha: 0.4 }) : { color: "#000000", alpha: 0 });
					out.notes.push(n);
				}
			} else if (p.type === "face") {
				see(p.rings[0]);
				const hs = p.rings.flat().map((q) => q[2]),
					top = Math.max(...hs),
					level = top - Math.min(...hs) < FLAT,
					c = p.rings.map((l) => l.map((q) => q.slice(0, 2)));
				if (p.mode === "ground" || (!top && level)) {
					lay("Polygon", c);
					continue;
				}
				// 地面から同じ高さに立つ面は、建物と同じ立て方で
				if (p.mode === "above" && p.wall && level && look.filled && !(look.fill && look.fill.alpha < 0.98)) {
					lay("Raised", [top, c]);
					continue;
				}
				const s: Sheet3 = {
					rings: p.rings,
					paint: look.filled
						? (look.fill ?? { color: "#ff7f0e", alpha: 1 })
						: { color: look.line?.color ?? "#ff7f0e", alpha: 0.02 },
					wall: p.wall,
				};
				(p.mode === "above" ? above : sea).push({ s, avail });
				// 押して選べるよう、真下に見えない面を置く（立った壁のような、真上から見て幅の無い面は除く）
				const box = boxOf(p.rings[0]);
				if (box[2] > box[0] && box[3] > box[1]) lay("Shadow", c);
			} else if (p.type === "track") {
				const at = p.tracks.flatMap((t) => t.at),
					time = p.tracks.flatMap((t) => t.time);
				see(at);
				const timed = time.length > 1 && time.every(Boolean);
				if (at.length === 1) {
					const f = await point(m, { type: "point", at, mode: p.mode, wall: false }, { time: time[0], ...props });
					if (f) lay("Point", f.geometry.coordinates);
				} else if (!timed) {
					for (const t of p.tracks)
						if (t.at.length > 1)
							lay(
								"LineString",
								t.at.map((q) => q.slice(0, 2)),
							);
				} else
					out.features.push({
						type: "Feature",
						geometry: { type: "LineString", coordinates: at.map((q) => q.slice(0, 2)) },
						properties: {
							...props,
							time,
							ele: at.map((q) => (p.mode === "ground" ? 0 : q[2])),
							...(p.mode === "above" && { "@over": true }),
							...(p.hold && p.tracks.length > 1 && { "@gaps": p.tracks.slice(0, -1).map((t) => Date.parse(t.time.at(-1)!)) }),
							...(look.icon?.image && (await iconOf(look.icon.image, look.icon.scale))),
						},
					});
			} else {
				see([p.at]);
				if (p.file && /\.(glb|gltf)$/i.test(p.href.replace(/[?#].*$/, ""))) {
					const u = await dataUrl(p.file);
					out.stills.push({
						at: ecef(...p.at),
						avail,
						model: {
							url: u,
							scale: p.scale[0] || 1,
							ground: p.mode === "ground" ? "clamp" : p.mode === "above" ? "above" : null,
							show: true,
							orientation: null,
							animate: true,
							turn: p.turn,
						},
					});
				} else {
					if (p.href) props.model = p.href.slice(0, 300);
					lay("Point", p.at.slice(0, 2));
				}
			}
		}
		for (const [height, c] of (flat.get("Raised") ?? []) as [number, unknown][])
			out.features.push({
				type: "Feature",
				geometry: { type: "Polygon", coordinates: c },
				properties: { fill: "#ff7f0e", ...props, height },
			});
		flat.delete("Raised");
		for (const [type, l] of flat) {
			const ghost = type === "Shadow",
				t = ghost ? "Polygon" : type;
			out.features.push({
				type: "Feature",
				geometry: l.length > 1 ? { type: "Multi" + t, coordinates: l } : { type: t, coordinates: l[0] },
				properties: ghost ? { ...props, "fill-opacity": 0, "stroke-opacity": 0 } : props,
			});
		}
	}
	async function iconOf(f: Blob, scale: number): Promise<Props> {
		const im = await createImageBitmap(f).catch(() => null);
		if (!im) return {};
		const k = (ICON * (scale || 1)) / Math.max(im.width, im.height);
		im.close();
		return { "@icon": await dataUrl(f), "@scale": k };
	}
	// 海抜の面：段 7 の升ごとに 1 つの網
	const cells = new Map<string, typeof sea>();
	for (const e of sea) {
		const { rings } = e.s,
			box = boxOf(rings[0]),
			hs = rings.flat().map((q) => q[2]);
		if ((box[2] - box[0] > WIDE || box[3] - box[1] > WIDE) && Math.max(...hs) - Math.min(...hs) < FLAT && hs[0] > 0) {
			const { center, ...model } = wide(e.s);
			out.slabs.push({ pose: { center }, model, avail: e.avail });
			continue;
		}
		const key = lonLatToNest(rings[0][0][0], rings[0][0][1], 7) + JSON.stringify(e.avail);
		(cells.get(key) ?? cells.set(key, []).get(key)!).push(e);
	}
	for (const l of cells.values()) {
		const center = ecef(...l[0].s.rings[0][0]);
		out.slabs.push({
			pose: { center },
			model: net(
				l.map((e) => e.s),
				center,
				-10,
			),
			avail: l[0].avail,
		});
	}
	// 地面からの面：約 100 m の升ごとに、その地面の高さへ
	const spots = new Map<string, typeof above>();
	for (const e of above) {
		const key = lonLatToNest(e.s.rings[0][0][0], e.s.rings[0][0][1], 16) + JSON.stringify(e.avail);
		(spots.get(key) ?? spots.set(key, []).get(key)!).push(e);
	}
	for (const l of spots.values()) {
		const [x, y] = l[0].s.rings[0][0],
			origin = ecef(x, y, 0);
		out.slabs.push({
			pose: { at: [x, y], height: 0 },
			model: net(
				l.map((e) => e.s),
				origin,
				-10,
			),
			avail: l[0].avail,
		});
	}
	for (const s of k.sheets) see(s.corners.map(([x, y]) => [x, y, 0]));
	if (b[0] <= b[2]) out.bounds = b as Drawn["bounds"];
	return out;
}

/** 編集に渡す、元のままの図形：高さは属性 ele に */
export function plainOf(k: Kml): Feat[] {
	return k.marks.flatMap(({ props, look, parts }) => {
		const l = parts.flatMap((p): { type: string; coordinates: unknown; ele: unknown }[] => {
			const xy = (l: Line): number[][] => l.map((q) => [q[0], q[1]]),
				z = (l: Line): number[] => l.map((q) => q[2]);
			if (p.type === "point") return [{ type: "Point", coordinates: xy(p.at)[0], ele: p.at[0][2] }];
			if (p.type === "line") return [{ type: "LineString", coordinates: xy(p.at), ele: z(p.at) }];
			if (p.type === "face") return [{ type: "Polygon", coordinates: p.rings.map(xy), ele: p.rings.map(z) }];
			if (p.type === "model") return [{ type: "Point", coordinates: p.at.slice(0, 2), ele: p.at[2] }];
			return p.tracks.filter((t) => t.at.length > 1).map((t) => ({ type: "LineString", coordinates: xy(t.at), ele: z(t.at) }));
		});
		const own = Object.fromEntries(Object.entries({ ...paintProps(look), ...props }).filter(([k]) => !k.startsWith("@")));
		return l.map(({ ele, ...geometry }) => ({
			type: "Feature" as const,
			geometry,
			properties: [ele].flat(3).some(Boolean) ? { ...own, ele } : own,
		}));
	});
}
