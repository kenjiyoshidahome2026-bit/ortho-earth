// KML 2.3（OGC 12-007r2。2.2 と gx: の拡張も）と KMZ を読む（worker の中）。ここは「何が、どこに、どんな見た目で在るか」まで。描ける形に直すのは kml-draw.ts。
// 名前空間の URI は 2.3 でも …/kml/2.2 のまま（版は kml 要素の version が示す）。
import { entriesOf } from "./archive.ts";
import type { Entry } from "./archive.ts";
import { isoMs } from "geopbf/czml";
import type { View } from "../src/camera.ts";
import { mercX, mercY } from "../src/mercator.ts";
import type { Zipped } from "../src/quilt.ts";
import { remote } from "./remote.ts";
import { hasTour, readTour, viewIn } from "./scenes.ts";
import type { Script } from "./scenes.ts";
import type { Interval } from "./track.ts";
import { amount, kid, kids, readXML, textIn, word, yes } from "./xml.ts";
import type { Tag } from "./xml.ts";

type Props = Record<string, unknown>;
/** 点の並び：[経度, 緯度, 高さ] */
export type Line = [number, number, number][];
/** ground＝高さを使わない（地面に貼る）・above＝地面から・sea＝海抜 */
export type Mode = "ground" | "above" | "sea";
export type Part =
	| { type: "point"; at: Line; mode: Mode; wall: boolean }
	| { type: "line"; at: Line; mode: Mode; wall: boolean }
	| { type: "face"; rings: Line[]; mode: Mode; wall: boolean }
	/** hold＝区切りの間は、前の終わりで止まる */
	| { type: "track"; tracks: { at: Line; time: string[] }[]; mode: Mode; hold: boolean }
	| {
			type: "model";
			at: Line[0];
			mode: Mode;
			file: Blob | null;
			href: string;
			turn: [number, number, number];
			scale: [number, number, number];
	  };
export interface Paint {
	color: string;
	alpha: number;
}
export interface Look {
	line: Paint | null;
	width: number | null;
	outline: boolean;
	fill: Paint | null;
	filled: boolean;
	/** 絵の印。spot＝点に合わせる所（左と下から） */ icon: {
		image: Blob | null;
		paint: Paint | null;
		scale: number;
		heading: number;
		spot: [Extent, Extent];
	} | null;
	label: Paint | null;
	/** 名前の字の倍率（0＝出さない） */ letters: number;
}
/** 画面や絵の中の長さ */
export interface Extent {
	n: number;
	unit: "fraction" | "pixels" | "insetPixels";
}
export interface Mark {
	props: Props;
	parts: Part[];
	look: Look;
	avail: Interval[] | null;
}
export interface Sheet {
	props: Props;
	/** Zipped＝寄った時にだけ要る絵（まだ開いていない） */ image: Blob | Zipped | null;
	/** 世界の 1 辺がこの画素数より粗い時は出さない（Region の Lod。0＝いつも出す） */ from: number;
	/** 左上・右上・右下・左下 */ corners: [number, number][];
	alpha: number;
	order: number;
	avail: Interval[] | null;
}
/** 画面に貼る絵 */
export interface Screen {
	image: Blob;
	name: string;
	overlay: [Extent, Extent];
	screen: [Extent, Extent];
	size: [Extent, Extent];
	/** 左回りの度 */ turn: number;
	alpha: number;
	order: number;
	avail: Interval[] | null;
}
/** 何段もの細かさに切ったタイルの絵（ImagePyramid）。細かい段の大きさ（画素）と、タイルの 1 辺 */
export interface Pyramid {
	tile: number;
	width: number;
	height: number;
	/** 左下から数える */ lower: boolean;
	/** __level__・__x__・__y__ を入れ替える URL */ url: string;
	/** KMZ の中の絵（段/x/y） */ files?: Map<string, Zipped>;
}
/** 写真（PhotoOverlay）：撮った所と向き・見えている広さ・写真までの距離 */
export interface Shot {
	props: Props;
	lon: number;
	lat: number;
	height: number;
	mode: Mode;
	/** 度。tilt は真下が 0・水平が 90 */ heading: number;
	tilt: number;
	roll: number;
	/** 絵だけを左へ回す度 */ spin: number;
	shape: "rectangle" | "cylinder" | "sphere";
	/** 左・右・下・上（rad） */ fov: [number, number, number, number];
	/** m */ near: number;
	color: string;
	alpha: number;
	order: number;
	image: Blob | null;
	pyramid: Pyramid | null;
	avail: Interval[] | null;
}
export interface Kml {
	marks: Mark[];
	shots: Shot[];
	sheets: Sheet[];
	screens: Screen[];
	tour?: Script;
	view?: View;
	/** 「初めは出さない」と書いてあるので、省いた数 */ hidden: number;
}

const FEATURES = new Set(["Placemark", "GroundOverlay", "ScreenOverlay", "PhotoOverlay", "NetworkLink"]),
	/** 中の地物は、書いてあるだけで、出す物ではない */ OUTSIDE = new Set(["Tour", "NetworkLinkControl", "Update"]),
	KML = /^https?:\/\/(www\.opengis\.net|earth\.google\.com|www\.google\.com)\/kml\//;
/** 読む外のファイルの数と、外へのリンクの深さの上限。KMZ の中は数えない（同じ文書は 1 度だけなので、終わる） */
const FILES = 300,
	DEEP = 6;

/** ファイルの置き場：KMZ の中（dir＝その文書のフォルダ）か、URL */
interface Place {
	key: string;
	zip?: Map<string, Entry>;
	/** 書庫そのものの key */ ark?: string;
	dir?: string;
	url?: string;
}
/** KMZ の中を指す href か */
const within = (href: string, from: Place): boolean => !!from.zip && !/^[a-z][a-z\d+.-]*:/i.test(href.trim());
interface Found {
	body: Blob;
	place: Place;
}
/** a/b/../c → a/c */
const tidy = (p: string): string => {
	const out: string[] = [];
	for (const s of p.replace(/\\/g, "/").split("/"))
		if (s === "..") out.pop();
		else if (s && s !== ".") out.push(s);
	return out.join("/");
};
const loose = (s: string): string => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};
class Files {
	private got = new Map<string, Promise<Found | null>>();
	/** 読んだ外のファイルの数 */ private far = 0;
	/** KMZ の中の物を、開かずに探す */
	entry(href: string, from: Place): Entry | null {
		const p = href.replace(/#.*$/, "").trim();
		if (!p || !within(p, from)) return null;
		return (
			from.zip!.get(tidy((from.dir ?? "") + "/" + loose(p)).toLowerCase()) ?? from.zip!.get(tidy(loose(p)).toLowerCase()) ?? null // 書庫の根から書く道具もある
		);
	}
	/** href を、書いてある文書から辿る。読めなければ null */
	find(href: string, from: Place): Promise<Found | null> {
		const bare = href.replace(/#.*$/, "").trim();
		if (!bare) return Promise.resolve(null);
		if (within(bare, from)) {
			const f = this.entry(bare, from);
			if (!f) return Promise.resolve(null);
			const key = `${from.ark}!${tidy(f.name).toLowerCase()}`;
			let r = this.got.get(key);
			if (!r)
				this.got.set(
					key,
					(r = f.open().then(
						(body) => ({ body, place: { key, zip: from.zip, ark: from.ark, dir: tidy(f.name + "/..") } }),
						(e) => {
							console.warn("[kml]", f.name, String(e?.message ?? e));
							return null;
						},
					)),
				);
			return r;
		}
		let url: string;
		try {
			url = /^data:/i.test(bare)
				? bare
				: remote(bare.replace(/^http:\/\/(?!localhost|127\.)/i, "https://"), from.url ?? "about:blank").href;
		} catch {
			return Promise.resolve(null);
		}
		let r = this.got.get(url);
		if (r) return r;
		if (this.far++ >= FILES) return Promise.resolve(null);
		r = fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000) })
			.then(async (a) => {
				if (!a.ok) throw new Error(`HTTP ${a.status}`);
				return { body: await a.blob(), place: { key: url, url } };
			})
			.catch((e) => {
				console.warn("[kml]", url.slice(0, 200), String(e?.message ?? e));
				return null;
			});
		this.got.set(url, r);
		return r;
	}
}
/** 1 つの文書。items＝地物の札・styles＝共有の見た目 */
interface Doc {
	place: Place;
	root: Tag;
	items: Tag[];
	styles: Map<string, Tag>;
	fields: Map<string, Map<string, string>>;
	tour?: Script;
}
export function parse(src: string, place: Place = { key: "" }): Doc {
	const items: Tag[] = [],
		styles: Doc["styles"] = new Map(),
		fields: Doc["fields"] = new Map();
	let outside = false;
	const inside = (t: Tag): boolean => {
		for (let p = t.up; p; p = p.up) if (OUTSIDE.has(p.name)) return true;
		return false;
	};
	const root = readXML(
		src,
		(uri, prefix) =>
			uri === undefined
				? prefix === "atom"
					? "atom:"
					: /^(|kml|gx)$/.test(prefix)
						? ""
						: null
				: KML.test(uri) || !uri
					? ""
					: /\/2005\/Atom$/.test(uri)
						? "atom:"
						: null,
		(t) => {
			if (OUTSIDE.has(t.name)) {
				outside = true;
				return false;
			}
			if (FEATURES.has(t.name)) {
				if (!inside(t)) items.push(t);
				return false;
			}
			if ((t.name === "Style" || t.name === "StyleMap") && t.at.id) styles.set(t.at.id, t);
			if (t.name === "Schema") {
				const l = new Map(kids(t, "SimpleField", "SimpleArrayField").map((f) => [f.at.name, f.at.type ?? ""]));
				for (const k of [t.at.id, t.at.name]) if (k) fields.set(k, l);
			}
			return true;
		},
	);
	const tour = outside && hasTour(src) ? (readTour(src) ?? undefined) : undefined;
	return { place, root, items, styles, fields, tour };
}

// ── 値 ──
const line = (s: string | null | undefined): Line => {
	const out: Line = [],
		t = (s ?? "").trim();
	// 組は空白、組の中はコンマで区切る（"lon, lat" のような、コンマの隣の空白も許す）
	for (const p of (/\s,|,\s/.test(t) ? t.replace(/\s*,\s*/g, ",") : t).split(/\s+/)) {
		if (!p) continue;
		const [x, y, z] = p.split(",").map(Number);
		if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(y) <= 90) out.push([x, y, Number.isFinite(z) ? z : 0]);
	}
	return out;
};
const coords = (t: Tag | null): Line => {
	const up = amount(t, "altitudeOffset") ?? 0;
	return line(kid(t, "coordinates")?.text).map(([x, y, z]) => [x, y, z + up]);
};
export const modeOf = (t: Tag | null): Mode => {
	const l = kids(t, "altitudeMode", "seaFloorAltitudeMode").map((k) => k.text.trim());
	// 海底の形は持たないので、海の上では海面（＝地面）から測る
	return l.includes("absolute") ? "sea" : l.some((m) => m === "relativeToGround" || m === "relativeToSeaFloor") ? "above" : "ground";
};
/** aabbggrr */
export function paintOf(t: Tag | null, seed: number): Paint | null {
	const h = word(t, "color")?.replace(/^#/, ""),
		wild = word(t, "colorMode") === "random";
	if ((!h || !/^([\da-f]{6}|[\da-f]{8})$/i.test(h)) && !wild) return null;
	const v = h && /^[\da-f]+$/i.test(h) ? h.padStart(8, "f") : "ffffffff",
		rnd = (k: number): number => {
			const x = Math.sin((seed + 1) * 127.1 + k * 311.7) * 43758.5453;
			return x - Math.floor(x);
		},
		part = (from: number, k: number): string =>
			Math.round(parseInt(v.slice(from, from + 2), 16) * (wild ? rnd(k) : 1))
				.toString(16)
				.padStart(2, "0");
	return { color: "#" + part(6, 0) + part(4, 1) + part(2, 2), alpha: Math.round((parseInt(v.slice(0, 2), 16) / 255) * 1000) / 1000 };
}
const extent = (t: Tag | null, k: "x" | "y", n: number, unit: Extent["unit"] = "fraction"): Extent => {
	const v = Number(t?.at[k]),
		u = t?.at[k + "units"];
	return {
		n: t?.at[k] !== undefined && Number.isFinite(v) ? v : n,
		unit: u === "pixels" || u === "insetPixels" || u === "fraction" ? u : unit,
	};
};
/** dateTime・date・gYearMonth・gYear → [始まり, 終わり]（ms） */
export function period(s: string | null): Interval | null {
	const m = /^(-?\d{4})(?:-(\d\d))?(?:-(\d\d))?(Z|[+-]\d\d:\d\d)?$/.exec(s ?? "");
	if (!m) {
		const v = s ? isoMs(s) : NaN;
		return Number.isFinite(v) ? [v, v] : null;
	}
	const y = Number(m[1]),
		mo = m[2] ? Number(m[2]) - 1 : 0,
		d = m[3] ? Number(m[3]) : 1,
		z = /^[+-]/.test(m[4] ?? "") ? (m[4][0] === "-" ? 1 : -1) * (Number(m[4].slice(1, 3)) * 60 + Number(m[4].slice(4))) * 60000 : 0,
		at = (y: number, mo: number, d: number): number => new Date(0).setUTCFullYear(y, mo, d) + z;
	return [at(y, mo, d), m[3] ? at(y, mo, d + 1) : m[2] ? at(y, mo + 1, 1) : at(y + 1, 0, 1)];
}
const FOREVER = 8e15;
/** 出ている間。自分に無ければ、入れ物の物を受け継ぐ。TimeStamp は「いつの物か」だけなので、出入りさせない */
function availOf(t: Tag): Interval[] | null {
	for (let p: Tag | null = t; p; p = p.up) {
		const s = kid(p, "TimeSpan");
		if (s) {
			const a = period(word(s, "begin")),
				b = period(word(s, "end"));
			return a || b ? [[a?.[0] ?? -FOREVER, b ? b[0] : FOREVER]] : null;
		}
		if (kid(p, "TimeStamp")) return null;
	}
	return null;
}
/** Region の Lod：その所が画面で minLodPixels より小さい間は出さない。世界の 1 辺の画素数に直す。入れ物の分も効く */
function sinceOf(t: Tag): number {
	let from = 0;
	for (let p: Tag | null = t; p; p = p.up) {
		const g = kid(p, "Region"),
			b = kid(g, "LatLonAltBox", "LatLonBox"),
			least = amount(kid(g, "Lod"), "minLodPixels") ?? 0,
			[n, s, e, w] = ["north", "south", "east", "west"].map((k) => amount(b, k));
		if (least <= 0 || n === null || s === null || e === null || w === null) continue;
		const size = Math.sqrt((mercX(e < w ? e + 360 : e) - mercX(w)) * (mercY(s) - mercY(n)));
		if (size > 0) from = Math.max(from, least / size);
	}
	return from;
}
const shown = (t: Tag): boolean => {
	for (let p: Tag | null = t; p; p = p.up) if (!yes(p, "visibility", true)) return false;
	return true;
};

// ── 形 ──
function trackIn(t: Tag): { at: Line; time: string[] } {
	const when = kids(t, "when").map((k) => k.text.trim()),
		at: Line = [],
		time: string[] = [];
	kids(t, "coord").forEach((k, i) => {
		const [x, y, z] = k.text
			.trim()
			.split(/[\s,]+/)
			.map(Number);
		if (!k.text.trim() || !Number.isFinite(x) || !Number.isFinite(y)) return; // 位置の抜けた時刻は、前後から補間される
		at.push([x, y, Number.isFinite(z) ? z : 0]);
		time.push(when[i] ?? "");
	});
	return { at, time };
}
async function partsOf(t: Tag, doc: Doc, files: Files): Promise<Part[]> {
	const out: Part[] = [];
	for (const g of t.kids) {
		const mode = modeOf(g),
			wall = yes(g, "extrude", false) && mode !== "ground";
		if (g.name === "MultiGeometry") out.push(...(await partsOf(g, doc, files)));
		else if (g.name === "Point") {
			const at = coords(g).slice(0, 1);
			if (at.length) out.push({ type: "point", at, mode, wall });
		} else if (g.name === "LineString" || g.name === "LinearRing") {
			const at = coords(g);
			if (at.length > 1) out.push({ type: "line", at, mode, wall });
		} else if (g.name === "Polygon") {
			const ring = (k: Tag): Line => coords(kid(k, "LinearRing")),
				outer = kid(g, "outerBoundaryIs"),
				first = outer ? ring(outer) : [],
				holes = kids(g, "innerBoundaryIs")
					.flatMap((k) => kids(k, "LinearRing").map(coords))
					.filter((l) => l.length > 2);
			if (first.length > 2) out.push({ type: "face", rings: [first, ...holes], mode, wall });
		} else if (g.name === "Track" || g.name === "MultiTrack") {
			const l = g.name === "Track" ? [g] : kids(g, "Track"),
				tracks = l.map(trackIn).filter((k) => k.at.length);
			if (tracks.length)
				out.push({
					type: "track",
					tracks,
					mode: mode === "ground" && l[0] ? modeOf(l[0]) : mode,
					hold: !yes(g, "interpolate", false),
				});
		} else if (g.name === "Model") {
			const at = kid(g, "Location"),
				o = kid(g, "Orientation"),
				s = kid(g, "Scale"),
				x = amount(at, "longitude"),
				y = amount(at, "latitude"),
				href = word(kid(g, "Link", "Url"), "href") ?? "";
			if (x === null || y === null) continue;
			out.push({
				type: "model",
				at: [x, y, amount(at, "altitude") ?? 0],
				mode,
				href,
				file: (await files.find(href, doc.place))?.body ?? null,
				turn: [amount(o, "heading") ?? 0, amount(o, "tilt") ?? 0, amount(o, "roll") ?? 0],
				scale: [amount(s, "x") ?? 1, amount(s, "y") ?? 1, amount(s, "z") ?? 1],
			});
		}
	}
	return out;
}

// ── 見た目 ──
class Reader {
	files = new Files();
	docs = new Map<string, Promise<Doc | null>>();
	/** 出した文書。輪になったリンクも、同じ文書への 2 本目も、もう出さない */ private seen = new Set<string>();
	out: Kml = { marks: [], shots: [], sheets: [], screens: [], hidden: 0 };
	private seed = 0;
	/** 初めは出さない物も出す */ private all: boolean;
	constructor(all: boolean) {
		this.all = all;
	}
	async doc(f: Found): Promise<Doc | null> {
		const b = new Uint8Array(await f.body.arrayBuffer());
		if (b[0] === 0x50 && b[1] === 0x4b) {
			const list = await entriesOf(f.body),
				zip = new Map(list.map((e) => [tidy(e.name).toLowerCase(), e])),
				own = list.filter((e) => /\.kml$/i.test(e.name) && !/^__MACOSX\//.test(e.name)),
				// 主な文書は、書庫の根に在る最初の .kml（附属書 C）
				main = own.find((e) => !tidy(e.name).includes("/")) ?? own[0];
			if (!main) return null;
			return parse(textIn(new Uint8Array(await (await main.open()).arrayBuffer())), {
				key: `${f.place.key}!${tidy(main.name).toLowerCase()}`,
				zip,
				ark: f.place.key,
				dir: tidy(main.name + "/.."),
			});
		}
		if (b[0] === 0x1f && b[1] === 0x8b) {
			const s = new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"));
			return parse(textIn(new Uint8Array(await new Response(s).arrayBuffer())), f.place);
		}
		return parse(textIn(b), f.place);
	}
	private other(href: string, from: Place): Promise<Doc | null> {
		const key = from.key + " " + href.replace(/#.*$/, "");
		let d = this.docs.get(key);
		if (!d)
			this.docs.set(
				key,
				(d = this.files
					.find(href, from)
					.then((f) => (f ? this.doc(f) : null))
					.catch((e) => {
						console.warn("[kml]", href.slice(0, 200), String(e?.message ?? e));
						return null;
					})),
			);
		return d;
	}
	/** 見た目の札（Style）の並び。後ろほど強い：styleUrl が指す物 → 中に書いた物。StyleMap は normal の側 */
	private async styles(t: Tag, doc: Doc, deep = 0): Promise<{ s: Tag; doc: Doc }[]> {
		if (deep > 4) return [];
		const out: { s: Tag; doc: Doc }[] = [],
			url = word(t, "styleUrl");
		if (url) {
			const i = url.indexOf("#"),
				id = i < 0 ? url : url.slice(i + 1), // 「#」を忘れた書き方も
				from = i > 0 ? await this.other(url, doc.place) : doc,
				s = from?.styles.get(id) ?? from?.styles.get(loose(id));
			if (s) out.push(...(await this.open(s, from!, deep)));
		}
		for (const s of kids(t, "Style", "StyleMap")) out.push(...(await this.open(s, doc, deep)));
		return out;
	}
	private async open(s: Tag, doc: Doc, deep: number): Promise<{ s: Tag; doc: Doc }[]> {
		if (s.name === "Style") return [{ s, doc }];
		const p = kids(s, "Pair").find((p) => (word(p, "key") ?? "normal") === "normal");
		return p ? this.styles(p, doc, deep + 1) : [];
	}
	private async look(l: { s: Tag; doc: Doc }[], seed: number): Promise<Look> {
		const out: Look = { line: null, width: null, outline: true, fill: null, filled: true, icon: null, label: null, letters: 1 };
		for (const { s, doc } of l) {
			const a = kid(s, "LineStyle"),
				f = kid(s, "PolyStyle"),
				i = kid(s, "IconStyle"),
				n = kid(s, "LabelStyle");
			out.line = paintOf(a, seed) ?? out.line;
			out.width = amount(a, "width") ?? out.width;
			out.fill = paintOf(f, seed) ?? out.fill;
			out.filled = yes(f, "fill", out.filled);
			out.outline = yes(f, "outline", out.outline);
			out.label = paintOf(n, seed) ?? out.label;
			out.letters = Math.max(0, amount(n, "scale") ?? out.letters);
			if (!i) continue;
			const href = word(kid(i, "Icon"), "href"),
				h = kid(i, "hotSpot"),
				was = out.icon;
			out.icon = {
				image: href ? ((await this.files.find(href, doc.place))?.body ?? null) : (was?.image ?? null),
				paint: paintOf(i, seed) ?? was?.paint ?? null,
				scale: Math.max(0, amount(i, "scale") ?? was?.scale ?? 1),
				heading: amount(i, "heading") ?? was?.heading ?? 0,
				spot: h || !was ? [extent(h, "x", 0.5), extent(h, "y", 0.5)] : was.spot,
			};
		}
		return out;
	}
	/** 札に出す属性と、吹き出しの字 */
	private props(t: Tag, doc: Doc, styles: { s: Tag; doc: Doc }[]): Props {
		const p: Props = {},
			put = (k: string, v: unknown): void => {
				if (v !== null && v !== undefined && v !== "" && p[k] === undefined) p[k] = v;
			},
			titles = new Map<string, string>(),
			data = [kid(t, "ExtendedData"), ...["Track", "MultiTrack"].map((n) => kid(kid(t, n), "ExtendedData"))];
		put("name", word(t, "name"));
		put("description", word(t, "description"));
		put("snippet", word(t, "Snippet", "snippet"));
		for (const d of data)
			for (const k of d?.kids ?? []) {
				if (k.name === "Data" && k.at.name) {
					put(k.at.name, word(k, "value"));
					titles.set(k.at.name, word(k, "displayName") ?? k.at.name);
				}
				if (k.name !== "SchemaData") continue;
				const types = doc.fields.get((k.at.schemaUrl ?? "").replace(/^.*#/, "")),
					cast = (name: string, s: string): unknown => {
						const type = types?.get(name) ?? "",
							n = Number(s);
						return s && /^(xsd:)?(int|uint|short|ushort|float|double)$/i.test(type) && Number.isFinite(n)
							? n
							: /^(xsd:)?bool/i.test(type)
								? /^(1|true)$/i.test(s)
								: s;
					};
				for (const f of kids(k, "SimpleData")) if (f.at.name) put(f.at.name, cast(f.at.name, f.text.trim()));
				for (const f of kids(k, "SimpleArrayData"))
					if (f.at.name)
						put(
							f.at.name,
							kids(f, "value").map((v) => cast(f.at.name, v.text.trim())),
						);
			}
		put("address", word(t, "address"));
		put("phoneNumber", word(t, "phoneNumber"));
		put("author", word(kid(t, "atom:author"), "atom:name"));
		put("link", kid(t, "atom:link")?.at.href);
		put("time", word(kid(t, "TimeStamp"), "when"));
		put("begin", word(kid(t, "TimeSpan"), "begin"));
		put("end", word(kid(t, "TimeSpan"), "end"));
		const path: string[] = [];
		for (let u = t.up; u; u = u.up) if (u.name === "Folder" || u.name === "NetworkLink") path.unshift(word(u, "name") ?? "");
		put("folder", path.filter(Boolean).join("/"));
		const b = styles
				.map(({ s }) => kid(s, "BalloonStyle"))
				.filter((b) => b)
				.at(-1),
			text = word(b, "text");
		if (text)
			p["@pop"] = text.replace(/\$\[([^\]]{1,200})\]/g, (_, k: string) => {
				if (k === "id") return t.at.id ?? "";
				if (k === "geDirections") return "";
				const [a, sub] = [k.replace(/\/[^/]*$/, ""), k.replace(/^.*\//, "")];
				if (k.includes("/")) return sub === "displayName" ? (titles.get(a) ?? "") : String(p[sub] ?? "");
				return String(p[k] ?? word(t, k) ?? "");
			});
		return p;
	}
	async read(doc: Doc, deep = 0): Promise<void> {
		const { out, files, all } = this;
		this.seen.add(doc.place.key);
		out.tour ??= doc.tour;
		// 順に並べたまま、外のファイルは一緒に待つ
		const done = await Promise.all(
			doc.items.map(async (t): Promise<(() => void | Promise<void>) | null> => {
				if (!shown(t) && !all) {
					if (t.name !== "NetworkLink") out.hidden++;
					return null;
				}
				if (t.name === "NetworkLink") {
					const href = word(kid(t, "Link", "Url"), "href"),
						far = !href || within(href, doc.place) ? 0 : 1,
						d = href && deep + far <= DEEP ? await this.other(href, doc.place) : null;
					if (!d) return null;
					return async () => {
						if (this.seen.has(d.place.key)) return;
						d.root.up = t;
						await this.read(d, deep + far);
					};
				}
				const seed = this.seed++,
					styles = await this.styles(t, doc),
					props = this.props(t, doc, styles),
					avail = availOf(t),
					icon = word(kid(t, "Icon"), "href");
				if (t.name === "Placemark") {
					const [parts, look] = await Promise.all([partsOf(t, doc, files), this.look(styles, seed)]);
					return parts.length ? () => void out.marks.push({ props, parts, look, avail }) : null;
				}
				const from = t.name === "GroundOverlay" ? sinceOf(t) : 0,
					later = from && icon ? files.entry(icon, doc.place) : null,
					image = !later && icon && !icon.includes("$[") ? ((await files.find(icon, doc.place))?.body ?? null) : null,
					alpha = paintOf(t, seed)?.alpha ?? 1,
					order = amount(t, "drawOrder") ?? 0;
				if (icon) props.image = icon.slice(0, 300);
				if (t.name === "PhotoOverlay") {
					const [parts, look] = await Promise.all([partsOf(t, doc, files), this.look(styles, seed)]),
						shot = shotIn(t),
						pyramid = icon?.includes("$[") ? pyramidIn(kid(t, "ImagePyramid"), icon, doc.place, files) : null;
					if (image) props["@photo"] = image;
					if (!parts.length && shot) {
						const { lon, lat, height, mode } = shot;
						parts.push({ type: "point", at: [[lon, lat, height]], mode, wall: false });
					}
					if (!parts.length) return null;
					return () => {
						if (shot && (image || pyramid)) {
							const { "@photo": _, ...own } = props;
							own["@shot"] = props["@shot"] = out.shots.length;
							out.shots.push({
								...shot,
								props: own,
								color: paintOf(t, seed)?.color ?? "#ffffff",
								alpha,
								order,
								image: pyramid ? null : image,
								pyramid,
								avail,
							});
						}
						out.marks.push({ props, parts, look, avail });
					};
				}
				if (t.name === "ScreenOverlay") {
					const o = kid(t, "overlayXY"),
						s = kid(t, "screenXY"),
						z = kid(t, "size"),
						name = String(props.name ?? "");
					return image
						? () =>
								void out.screens.push({
									image,
									name,
									overlay: [extent(o, "x", 0), extent(o, "y", 0)],
									screen: [extent(s, "x", 0), extent(s, "y", 0)],
									size: [extent(z, "x", -1, "pixels"), extent(z, "y", -1, "pixels")],
									turn: amount(t, "rotation") ?? 0,
									alpha,
									order,
									avail,
								})
						: null;
				}
				const corners = cornersIn(t);
				return corners
					? () => void out.sheets.push({ props, image: later ? zipped(later) : image, from, corners, alpha, order, avail })
					: null;
			}),
		);
		for (const f of done) await f?.();
	}
}
/** 撮った所と向き（Camera か LookAt）と、見えている広さ（ViewVolume）。どちらかが無ければ null */
export function shotIn(
	t: Tag,
): Pick<Shot, "lon" | "lat" | "height" | "mode" | "heading" | "tilt" | "roll" | "spin" | "shape" | "fov" | "near"> | null {
	const c = kid(t, "Camera", "LookAt"),
		v = kid(t, "ViewVolume"),
		lon = amount(c, "longitude"),
		lat = amount(c, "latitude"),
		s = word(t, "shape"),
		shape = s === "sphere" || s === "cylinder" ? s : "rectangle",
		[l, r, b, e] = ["leftFov", "rightFov", "bottomFov", "topFov"].map((k) => amount(v, k)),
		near = amount(v, "near") ?? 0;
	if (!c || lon === null || lat === null || Math.abs(lat) > 90 || l === null || r === null || b === null || e === null) return null;
	const D = Math.PI / 180,
		// 平らな面（矩形の全部と、円筒の上下）は、真横まで広げられない
		keep = (d: number, most: number): number => Math.max(-most, Math.min(most, d)) * D,
		side = shape === "rectangle" ? 89 : 180,
		high = shape === "sphere" ? 90 : 89,
		fov: Shot["fov"] = [keep(l, side), keep(r, side), keep(b, high), keep(e, high)],
		heading = amount(c, "heading") ?? 0,
		tilt = Math.max(0, Math.min(180, amount(c, "tilt") ?? 0)),
		at = { lon, lat, height: amount(c, "altitude") ?? 0 };
	if (fov[1] <= fov[0] || fov[3] <= fov[2]) return null;
	if (c.name === "LookAt") {
		// 見ている点から、range だけ後ろへ下がった所
		const d = amount(c, "range") ?? 0,
			back = d * Math.sin(tilt * D);
		at.height += d * Math.cos(tilt * D);
		at.lat -= (back * Math.cos(heading * D)) / 111320;
		at.lon -= (back * Math.sin(heading * D)) / 111320 / Math.max(0.01, Math.cos(lat * D));
	}
	return {
		...at,
		mode: modeOf(c),
		heading,
		tilt,
		roll: amount(c, "roll") ?? 0,
		spin: amount(t, "rotation") ?? 0,
		shape,
		fov,
		near: near > 0 ? near : 10,
	};
}
/** KMZ の中で探すタイルの数の上限 */
const TILES = 50000;
function pyramidIn(t: Tag | null, href: string, from: Place, files: Files): Pyramid | null {
	const width = amount(t, "maxWidth") ?? 0,
		height = amount(t, "maxHeight") ?? 0,
		tile = amount(t, "tileSize") ?? 256;
	if (!(width > 0 && height > 0 && tile >= 1)) return null;
	const out: Pyramid = { tile, width, height, lower: word(t, "gridOrigin") !== "upperLeft", url: "" },
		put = (f: (k: string) => string): string => href.trim().replace(/\$\[(level|x|y)\]/g, (_, k: string) => f(k));
	if (!within(href, from)) {
		try {
			out.url = remote(put((k) => `__${k}__`).replace(/^http:\/\/(?!localhost|127\.)/i, "https://"), from.url ?? "about:blank").href;
		} catch {
			return null;
		}
		return out;
	}
	const top = Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / tile) - 1e-9));
	out.files = new Map();
	let n = 0;
	for (let l = 0; l <= top; l++) {
		const k = tile * 2 ** (top - l),
			[w, h] = [Math.ceil(width / k - 1e-9), Math.ceil(height / k - 1e-9)];
		if ((n += w * h) > TILES) break;
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				const e = files.entry(
					put((k) => String(k === "level" ? l : k === "x" ? x : y)),
					from,
				);
				if (e) out.files.set(`${l}/${x}/${y}`, zipped(e));
			}
	}
	return out.files.size ? out : null;
}
/** worker の間で渡せる形（関数を持たない） */
const zipped = ({ raw, length, full, deflated }: Zipped): Zipped => ({ raw, length, full, deflated });
/** GroundOverlay の四隅。LatLonQuad は左下から左回り、LatLonBox は真ん中のまわりに左へ回す */
export function cornersIn(t: Tag): Sheet["corners"] | null {
	const q = line(kid(kid(t, "LatLonQuad"), "coordinates")?.text);
	if (q.length >= 4) return [q[3], q[2], q[1], q[0]].map(([x, y]) => [x, y]);
	const b = kid(t, "LatLonBox"),
		[n, s, e0, w] = ["north", "south", "east", "west"].map((k) => amount(b, k));
	if (n === null || s === null || e0 === null || w === null) return null;
	const e = e0 < w ? e0 + 360 : e0, // 日付変更線をまたぐ
		r = ((amount(b, "rotation") ?? 0) * Math.PI) / 180,
		cx = (e + w) / 2,
		cy = (n + s) / 2,
		k = Math.max(0.01, Math.cos((cy * Math.PI) / 180)); // 形を保って回す
	return (
		[
			[w, n],
			[e, n],
			[e, s],
			[w, s],
		] as [number, number][]
	).map(([x, y]) =>
		r
			? [cx + ((x - cx) * k * Math.cos(r) - (y - cy) * Math.sin(r)) / k, cy + (x - cx) * k * Math.sin(r) + (y - cy) * Math.cos(r)]
			: [x, y],
	);
}
/** url＝ネットから開いた時の、元の URL。all＝「初めは出さない」物も出す */
export async function readKml(file: File, url?: string, all = false): Promise<Kml> {
	const r = new Reader(all),
		doc = await r.doc({ body: file, place: { key: url ?? "", url } });
	if (!doc) throw new Error("no KML in the KMZ");
	await r.read(doc);
	const { out } = r,
		top = kid(kid(doc.root, "kml") ?? doc.root, "Document", "Folder") ?? doc.items[0],
		look = kid(top, "LookAt", "Camera");
	if (look)
		out.view = viewIn(`<${look.name}>${look.kids.map((k) => `<${k.name}>${k.text}</${k.name}>`).join("")}</${look.name}>`) ?? undefined;
	out.sheets.sort((a, b) => a.order - b.order || a.from - b.from); // 細かい絵ほど上
	out.screens.sort((a, b) => a.order - b.order);
	// どれも「初めは出さない」なら、全部を出す（何も無い画面にしない）
	if (out.hidden && !all && !out.marks.length && !out.sheets.length && !out.screens.length && !out.tour) return readKml(file, url, true);
	return out;
}
