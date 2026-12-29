// 1 つの GeoPBF を、V3 が描ける形（src/overlay.ts の Local）に分ける。小さい物はそのまま 1 つ。大きい物は、引いた時の間引いた形と、寄った時の升ごとの並び。
import { lonLatToNest, nestOf } from "equaltiles";
import { buildGeoPBF, headOf, keysHead, readGeoPBF, writeShape } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { STYLES, items } from "../src/overlay.ts";
import type { Local } from "../src/overlay.ts";

/** これより小さければ分けない（バイト）。worker がどのタイルでも全部を見る */
const SMALL = 1.5e6;
/** 間引いた形を使う段と、その細かさ（度・その段の絵の 1 画素ほど） */
const LEVELS: [upTo: number, step: number][] = [[3, 0.012], [6, 0.0015]];
/** 升の段。間引いた形の次の段（7）から、1 段先までのタイルを読む（overlay.ts の AHEAD）ので、8 なら抜けない */
const ORDER = 8;

/** 前に残した点から step より離れた点だけを残す。小さい輪も、3 点は残す */
export function thin(p: Float64Array, step: number, ring: boolean): Float64Array {
	const n = p.length / 2, least = ring ? 3 : 2; if (n <= least) return p;
	const keep = [0]; for (let i = 1, k = 0; i < n; i++) if (Math.abs(p[2 * i] - p[2 * k]) > step || Math.abs(p[2 * i + 1] - p[2 * k + 1]) > step || !ring && i === n - 1) { keep.push(i); k = i; }
	const at = keep.length >= least ? keep : ring ? [0, Math.floor(n / 3), Math.floor(2 * n / 3)] : [0, n - 1], out = new Float64Array(at.length * 2); at.forEach((i, j) => { out[2 * j] = p[2 * i]; out[2 * j + 1] = p[2 * i + 1]; }); return out;
}
/** 大きい輪の中の、画素より小さい穴や島は捨てる（1 つだけの部品は残す） */
const coarse = (s: Shape, step: number): Shape => {
	const parts = s.parts.length < 2 || s.type === 0 ? s.parts : s.parts.filter((p, i) => { if (!i) return true; let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let k = 0; k < p.length; k += 2) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); c = Math.min(c, p[k + 1]); d = Math.max(d, p[k + 1]); } return Math.max(b - a, d - c) > step; });
	return { ...s, parts: s.type === 0 ? parts : parts.map(p => thin(p, step, s.type === 2)) };
};

export function pack(b: Uint8Array<ArrayBuffer>, name: string, small = SMALL): Local {
	const bounds: Local["bounds"] = [Infinity, Infinity, -Infinity, -Infinity], big = b.length > small, levels = LEVELS.map(() => [] as Uint8Array[]), groups = new Map<string, { parts: Uint8Array[]; reach: number }>(); let count = 0;
	const put = (key: string, reach: number, part: Uint8Array) => { let g = groups.get(key); if (!g) groups.set(key, g = { parts: [], reach: 0 }); g.parts.push(part); g.reach = Math.max(g.reach, reach); };
	readGeoPBF(b, STYLES, ({ from, to, shapes }) => {
		if (!shapes.length) return; count++;
		for (const s of shapes) for (const p of s.parts) for (let i = 0; i < p.length; i += 2) { bounds[0] = Math.min(bounds[0], p[i]); bounds[1] = Math.min(bounds[1], p[i + 1]); bounds[2] = Math.max(bounds[2], p[i]); bounds[3] = Math.max(bounds[3], p[i + 1]); }
		if (!big) return; LEVELS.forEach(([, step], i) => { for (const s of shapes) levels[i].push(writeShape(coarse(s, step), STYLES)); });
		// 点は座標だけで升が決まる。他は、箱の真ん中の升。箱が升より大きければ、どの升でも読む
		const first = shapes[0], part = b.subarray(from, to); if (shapes.length === 1 && first.type === 0 && first.parts[0].length === 2) return put(`${ORDER}/${lonLatToNest(first.parts[0][0], first.parts[0][1], ORDER)}`, 0, part);
		const l = items(shapes, {}), { face } = l[0], box = l.reduce((a, i) => [Math.min(a[0], i.box[0]), Math.min(a[1], i.box[1]), Math.max(a[2], i.box[2]), Math.max(a[3], i.box[3])], [Infinity, Infinity, -Infinity, -Infinity]), size = Math.max(box[2] - box[0], box[3] - box[1]) * 2 ** ORDER;
		if (size > 1 || l.some(i => !i.xy || i.face !== face)) return put("all", 1, part);
		put(`${ORDER}/${nestOf(ORDER, face, Math.floor((box[0] + box[2]) / 2 * 2 ** ORDER), Math.floor((box[1] + box[3]) / 2 * 2 ** ORDER))}`, size / 2, part);
	});
	const base = { name, count, bounds }; if (!big) return { ...base, levels: [{ upTo: Infinity, file: new Blob([b]) }] };
	const tiles: NonNullable<Local["tiles"]> = [], body: Uint8Array[] = []; let at = 0; for (const [key, g] of groups) { const from = at; for (const p of g.parts) { body.push(p); at += p.length; } tiles.push([key, from, at, g.reach]); }
	const whole = (l: Uint8Array[]): Uint8Array => { const out = new Uint8Array(l.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of l) { out.set(p, i); i += p.length; } return out; };
	return { ...base, levels: LEVELS.map(([upTo], i) => ({ upTo, file: new Blob([buildGeoPBF(keysHead(STYLES), whole(levels[i])) as BlobPart]) })), head: headOf(b), body: new Blob(body as BlobPart[]), tiles };
}
