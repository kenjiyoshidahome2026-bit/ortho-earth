// 注釈つきの GeoPBF（geoedit で描いた、@ で始まる属性を持つ地物）を読む（worker の中）。面と線は、色と太さを V3 の属性に直して地図に貼る。印・字・帯・ぼかした面は notes.ts が字の画面に描く。
import { angleBetween, slerp, toLL, toVec } from "geopbf/edit/sphere";
import { smoothRing, unwrapLons } from "geopbf/edit/spline";
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";
import { STYLES } from "../src/overlay.ts";
import type { Local } from "../src/overlay.ts";
import { DEF, size, word } from "./note.ts";
import type { Note } from "./note.ts";
import { pack } from "./pack.ts";

/** 注釈とみなす属性（V2 と同じ）。@image と @opacity は、四隅に貼る絵の物 */
const KEYS = new Set([
	"@shape",
	"@icon",
	"@text",
	"@size",
	"@fill",
	"@stroke",
	"@width",
	"@tip",
	"@pop",
	"@spline",
	"@blur",
	"@poly",
	"@start",
	"@end",
	"@cap0",
	"@cap1",
	"@cap",
]);
export const isAnno = (keys: readonly string[] | undefined): boolean => !!keys?.some((k) => KEYS.has(k));
/** 絵の印の細かさ（画素）：大きさの 3 倍まで */
const FINE = 3;

interface Geometry {
	type: string;
	coordinates: unknown;
}
export interface Raw {
	geometry: Geometry | null;
	properties: Record<string, unknown> | null;
}

/** 2 点の間を、大円に沿って 0.5 度ごとに刻む（V2 と同じ） */
export function bend(l: number[][]): Float64Array {
	const out: number[][] = [];
	l.forEach((b, i) => {
		if (i) {
			const a = l[i - 1],
				u = toVec(a[0], a[1]),
				v = toVec(b[0], b[1]),
				n = Math.min(256, Math.ceil((angleBetween(u, v) * 360) / Math.PI));
			for (let k = 1; k < n; k++) out.push(toLL(slerp(u, v, k / n)));
		}
		out.push([b[0], b[1]]);
	});
	return new Float64Array(unwrapLons(out).flatMap((p) => [p[0], p[1]]));
}
const shapeOf = ({ type, coordinates: c }: Geometry): { type: Note["type"]; parts: number[][][] } | null =>
	type === "Point"
		? { type: 0, parts: [[c as number[]]] }
		: type === "MultiPoint"
			? { type: 0, parts: [c as number[][]] }
			: type === "LineString"
				? { type: 1, parts: [c as number[][]] }
				: type === "MultiLineString"
					? { type: 1, parts: c as number[][][] }
					: type === "Polygon"
						? { type: 2, parts: c as number[][][] }
						: type === "MultiPolygon"
							? { type: 2, parts: (c as number[][][][]).flat() }
							: null;
export function noteOf({ geometry, properties }: Raw): Note | null {
	const s = geometry && shapeOf(geometry),
		p = properties ?? {};
	if (!s) return null;
	const { type } = s,
		least = [1, 2, 3][type],
		own = s.parts.map((l) => l.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]))).filter((l) => l.length >= least);
	if (!own.length) return null;
	const parts = own.map((l) =>
		type === 0 ? new Float64Array(l.flatMap((q) => [q[0], q[1]])) : bend(p["@spline"] ? smoothRing(l, type === 2) : l),
	);
	return {
		type,
		parts,
		flat: type === 1 ? !p["@poly"] : type === 2 && !size(p["@blur"], 0),
		props: Object.fromEntries(Object.entries(p).filter(([, v]) => !(v instanceof Blob))),
	};
}
/** 地図に貼る物の色と太さ */
export const lookFor = ({ type, props: p }: Pick<Note, "type" | "props">): Record<string, unknown> => ({
	...(type === 2 ? { fill: word(p["@fill"]) || DEF.fill, "fill-opacity": 1 } : {}),
	stroke: word(p["@stroke"]) || DEF.line,
	"stroke-width": size(p["@width"], 1.5),
});

/** 真ん中の正方形を、出す大きさに縮める。絵の中身（Blob か data: の字）だけで、通信はしない */
async function picture(v: unknown, px: number): Promise<ImageBitmap | undefined> {
	if (!(v instanceof Blob) && !(typeof v === "string" && /^data:image\//i.test(v))) return undefined;
	try {
		const b = v instanceof Blob ? v : await (await fetch(v as string)).blob(),
			im = await createImageBitmap(b),
			s = Math.min(im.width, im.height),
			n = Math.max(1, Math.min(s, Math.ceil(px * FINE), 1024)),
			g = new OffscreenCanvas(n, n),
			c = g.getContext("2d")!;
		c.imageSmoothingQuality = "high";
		c.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, n, n);
		im.close();
		return g.transferToImageBitmap();
	} catch (e) {
		console.warn("[anno] icon", e);
		return undefined;
	}
}
export async function annotate(features: Raw[], name: string): Promise<{ local: Local; notes: Note[] } | null> {
	const notes: Note[] = [];
	for (const f of features) {
		const n = noteOf(f);
		if (!n) continue;
		if (n.type === 0 && f.properties?.["@icon"]) n.icon = await picture(f.properties["@icon"], size(n.props["@size"], 24));
		notes.push(n);
	}
	if (!notes.length) return null;
	const b: Local["bounds"] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const n of notes)
		for (const p of n.parts)
			for (let i = 0; i < p.length; i += 2) {
				b[0] = Math.min(b[0], p[i]);
				b[1] = Math.min(b[1], p[i + 1]);
				b[2] = Math.max(b[2], p[i]);
				b[3] = Math.max(b[3], p[i + 1]);
			}
	// 面が下・線が上（V2 の順）
	const flat = [2, 1]
			.flatMap((t) => notes.filter((n) => n.flat && n.type === t))
			.map((n) => writeShape({ type: n.type, parts: n.parts, props: lookFor(n) }, STYLES)),
		all = new Uint8Array(flat.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of flat) {
		all.set(p, at);
		at += p.length;
	}
	return {
		local: {
			...pack(buildGeoPBF(keysHead(STYLES), all) as Uint8Array<ArrayBuffer>, name, undefined, { off: true }),
			bounds: b,
			count: notes.length,
			mute: true,
		},
		notes,
	};
}
