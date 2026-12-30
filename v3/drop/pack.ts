// 1 つの GeoPBF を、V3 が描ける形（src/overlay.ts の Local）に分ける。小さい物はそのまま 1 つ。大きい物は、引いた時の間引いた形と、寄った時の升ごとの並び。
import { lonLatToNest, nestOf } from "equaltiles";
import { buildGeoPBF, headOf, keysHead, readGeoPBF, writeShape } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { RAISE_KEYS, extrude, prismsOf, usual } from "../src/extrude.ts";
import type { Prism, Raise } from "../src/extrude.ts";
import type { Model } from "../src/glb.ts";
import { ecef } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { KEYS, items } from "../src/overlay.ts";
import type { Field, Local, OverlayStyle } from "../src/overlay.ts";

/** これより小さければ分けない（バイト）。worker がどのタイルでも全部を見る */
const SMALL = 1.5e6;
/** 間引いた形を使う段と、その細かさ（度・その段の絵の 1 画素ほど） */
const LEVELS: [upTo: number, step: number][] = [
	[3, 0.012],
	[6, 0.0015],
];
/** 升の段。間引いた形の次の段（7）から、1 段先までのタイルを読む（overlay.ts の AHEAD）ので、8 なら抜けない */
const ORDER = 8;

/** 開ける物（名前の終わり）。.gz も可 */
export const KINDS =
	/\.(geojson|json|topojson|ndjson|geojsonl|geojsons|jsonl|zip|kml|kmz|gpx|czml|gml|xml|fgb|gpkg|parquet|geoparquet|csv|tsv|xlsx|dxf|sqlite|sqlite3|spatialite|db|geopbf|pbf|scenes)(\.gz)?$|\.(pmtiles|mbtiles|tiff?|png|jpe?g|webp|gif|avif|glb|gltf|la[sz]|ply|splat|spz|ksplat|sog|nc|nc3|cdf)$/i;
/** 前に残した点から step より離れた点だけを残す。小さい輪も、3 点は残す */
export function thin(p: Float64Array, step: number, ring: boolean): Float64Array {
	const n = p.length / 2,
		least = ring ? 3 : 2;
	if (n <= least) return p;
	const keep = [0];
	for (let i = 1, k = 0; i < n; i++)
		if (Math.abs(p[2 * i] - p[2 * k]) > step || Math.abs(p[2 * i + 1] - p[2 * k + 1]) > step || (!ring && i === n - 1)) {
			keep.push(i);
			k = i;
		}
	const at = keep.length >= least ? keep : ring ? [0, Math.floor(n / 3), Math.floor((2 * n) / 3)] : [0, n - 1],
		out = new Float64Array(at.length * 2);
	at.forEach((i, j) => {
		out[2 * j] = p[2 * i];
		out[2 * j + 1] = p[2 * i + 1];
	});
	return out;
}
/** 大きい輪の中の、画素より小さい穴や島は捨てる（1 つだけの部品は残す） */
const coarse = (s: Shape, step: number): Shape => {
	const parts =
		s.parts.length < 2 || s.type === 0
			? s.parts
			: s.parts.filter((p, i) => {
					if (!i) return true;
					let a = Infinity,
						b = -Infinity,
						c = Infinity,
						d = -Infinity;
					for (let k = 0; k < p.length; k += 2) {
						a = Math.min(a, p[k]);
						b = Math.max(b, p[k]);
						c = Math.min(c, p[k + 1]);
						d = Math.max(d, p[k + 1]);
					}
					return Math.max(b - a, d - c) > step;
				});
	return { ...s, parts: s.type === 0 ? parts : parts.map((p) => thin(p, step, s.type === 2)) };
};

/** 立て方の望み（URL の `?extrude=` と `?bottom=`・V2 と同じ）。off＝立てない・key＝高さの属性・bottom＝床の高さ m か、地面 */
export interface Wish {
	off?: boolean;
	key?: string;
	scale?: number;
	bottom?: number | "ground";
}
export function wishOf(q: URLSearchParams): Wish {
	const e = q.get("extrude")?.split(","),
		b = q.get("bottom"),
		scale = Number(e?.[1]);
	return {
		...(e?.[0] ? (e[0] === "0" || e[0] === "off" ? { off: true } : { key: e[0] }) : {}),
		...(scale > 0 ? { scale } : {}),
		...(b === "ground" || b === "drape" ? { bottom: "ground" } : b && Number.isFinite(Number(b)) ? { bottom: Number(b) } : {}),
	};
}
/** 市区町村のような広い面を浮かせる高さ（m）と、建物とみなす大きさ（対角の中央値 m） */
const FLOOR = 2000,
	HOUSE = 500;

/** 頁の道具が開くファイルの、名前・色の付け方・札の見出し・出典（地物が自分で持つ色が、先に効く） */
export interface Dress {
	name: string;
	style?: OverlayStyle;
	fields?: Field[];
	credit?: string;
	/** この範囲（経緯度）の外の地物を捨てる */ within?: Local["bounds"];
}
/** 始めの点が範囲の中に在る地物だけにする */
export function clipped(b: Uint8Array<ArrayBuffer>, [w, s, e, n]: Local["bounds"]): Uint8Array<ArrayBuffer> {
	const kept: Uint8Array[] = [];
	readGeoPBF(b, [], ({ from, to, shapes }) => {
		const p = shapes[0]?.parts[0];
		if (p && p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n) kept.push(b.subarray(from, to));
	});
	const out = new Uint8Array(kept.reduce((k, p) => k + p.length, 0));
	let at = 0;
	for (const p of kept) {
		out.set(p, at);
		at += p.length;
	}
	return buildGeoPBF(headOf(b), out) as Uint8Array<ArrayBuffer>;
}
export function pack(
	b: Uint8Array<ArrayBuffer>,
	name: string,
	small = SMALL,
	wish: Wish = {},
	/** 色を決める属性 */ by?: string,
	/** 編集が作った物 */ drawn = false,
): Local {
	const own = by ? [...KEYS, by] : [...KEYS];
	const bounds: Local["bounds"] = [Infinity, Infinity, -Infinity, -Infinity],
		big = b.length > small,
		levels = LEVELS.map(() => [] as Uint8Array[]),
		groups = new Map<string, { parts: Uint8Array[]; reach: number }>();
	let count = 0,
		high = 0,
		dots = 0,
		only = true;
	const boxes: Prism["box"][] = [],
		scale = wish.scale ?? 1,
		keys = wish.off ? own : [...own, ...RAISE_KEYS, ...(wish.key ? [wish.key] : [])];
	const put = (key: string, reach: number, part: Uint8Array) => {
		let g = groups.get(key);
		if (!g) groups.set(key, (g = { parts: [], reach: 0 }));
		g.parts.push(part);
		g.reach = Math.max(g.reach, reach);
	};
	readGeoPBF(b, keys, ({ from, to, shapes }) => {
		if (!shapes.length) return;
		count++;
		if (!wish.off)
			for (const p of prismsOf(shapes, { key: wish.key, scale })) {
				boxes.push(p.box);
				high = Math.max(high, p.top);
			}
		for (const s of shapes)
			if (s.type === 0) dots += s.parts.reduce((n, p) => n + p.length / 2, 0);
			else only = false;
		for (const s of shapes)
			for (const p of s.parts)
				for (let i = 0; i < p.length; i += 2) {
					bounds[0] = Math.min(bounds[0], p[i]);
					bounds[1] = Math.min(bounds[1], p[i + 1]);
					bounds[2] = Math.max(bounds[2], p[i]);
					bounds[3] = Math.max(bounds[3], p[i + 1]);
				}
		if (!big) return;
		LEVELS.forEach(([, step], i) => {
			for (const s of shapes) levels[i].push(writeShape(coarse(s, step), own));
		});
		// 点は座標だけで升が決まる。他は、箱の真ん中の升。箱が升より大きければ、どの升でも読む
		const first = shapes[0],
			part = b.subarray(from, to);
		if (shapes.length === 1 && first.type === 0 && first.parts[0].length === 2)
			return put(`${ORDER}/${lonLatToNest(first.parts[0][0], first.parts[0][1], ORDER)}`, 0, part);
		const l = items(shapes, {}, false, drawn),
			{ face } = l[0],
			box = l.reduce(
				(a, i) => [Math.min(a[0], i.box[0]), Math.min(a[1], i.box[1]), Math.max(a[2], i.box[2]), Math.max(a[3], i.box[3])],
				[Infinity, Infinity, -Infinity, -Infinity],
			),
			size = Math.max(box[2] - box[0], box[3] - box[1]) * 2 ** ORDER;
		if (size > 1 || l.some((i) => !i.xy || i.face !== face)) return put("all", 1, part);
		put(
			`${ORDER}/${nestOf(ORDER, face, Math.floor(((box[0] + box[2]) / 2) * 2 ** ORDER), Math.floor(((box[1] + box[3]) / 2) * 2 ** ORDER))}`,
			size / 2,
			part,
		);
	});
	const mode = wish.bottom === undefined ? (usual(boxes) < HOUSE ? "ground" : "plane") : wish.bottom === "ground" ? "ground" : "plane",
		raise: Raise | undefined = boxes.length
			? {
					mode,
					scale,
					high,
					lift: mode === "ground" ? 0 : typeof wish.bottom === "number" ? wish.bottom : FLOOR,
					...(wish.key ? { key: wish.key } : {}),
				}
			: undefined;
	const base = {
		name,
		count,
		bounds,
		...(only && dots ? { points: dots } : {}),
		...(raise ? { raise } : {}),
		...(drawn ? { drawn } : {}),
	};
	if (!big) return { ...base, levels: [{ upTo: Infinity, file: new Blob([b]) }] };
	const tiles: NonNullable<Local["tiles"]> = [],
		body: Uint8Array[] = [];
	let at = 0;
	for (const [key, g] of groups) {
		const from = at;
		for (const p of g.parts) {
			body.push(p);
			at += p.length;
		}
		tiles.push([key, from, at, g.reach]);
	}
	const whole = (l: Uint8Array[]): Uint8Array => {
		const out = new Uint8Array(l.reduce((n, p) => n + p.length, 0));
		let i = 0;
		for (const p of l) {
			out.set(p, i);
			i += p.length;
		}
		return out;
	};
	return {
		...base,
		levels: LEVELS.map(([upTo], i) => ({ upTo, file: new Blob([buildGeoPBF(keysHead(own), whole(levels[i])) as BlobPart]) })),
		head: headOf(b),
		body: new Blob(body as BlobPart[]),
		tiles,
	};
}

/** 浮かせた面の網の、頂点の元になる点の上限（1 点が 5 頂点・180 バイトほどになる） */
const POINTS = 400000;
/** 広い面を浮かせた立体。地面の高さに寄らないので、1 度だけ作る。原点から遠いと 32 ビットの数では震えるので、段 3 の升（約 800 km）ごとに分ける */
export function lifted(b: Uint8Array, raise: Raise): { center: V3; model: Model }[] {
	const list: Prism[] = [];
	readGeoPBF(b, raise.key ? [...RAISE_KEYS, raise.key] : RAISE_KEYS, ({ shapes }) => {
		for (const p of prismsOf(shapes, raise)) list.push(p);
	});
	const size = (l: Prism[]) => l.reduce((n, p) => n + p.rings.reduce((m, r) => m + r.length / 2, 0), 0);
	let cut = list;
	for (let step = 0.0005; size(cut) > POINTS && step < 1; step *= 2)
		cut = list.map((p) => ({ ...p, rings: p.rings.map((r) => thin(r, step, true)) }));
	const cells = new Map<number, Prism[]>();
	for (const p of cut) {
		const n = lonLatToNest(...p.mid, 3),
			c = cells.get(n),
			q = { ...p, base: Math.max(p.base, 1e-3) };
		if (c) c.push(q);
		else cells.set(n, [q]);
	}
	return [...cells.values()].map((l) => {
		const center = ecef(...l[0].mid, raise.lift);
		return { center, model: extrude(l, center, { foot: () => raise.lift, under: () => 0 }) };
	});
}
