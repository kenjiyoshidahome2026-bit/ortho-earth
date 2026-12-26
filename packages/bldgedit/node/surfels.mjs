// 点群の円盤の束（EqualTiles SPEC 7 節・kind "surfels"・surfel-block-v6）を、升 1 つ分だけ読む。
//   束の番地は建物と同じ HEALPix なので、升 (order, ix, iy) の中の円盤は、それより細かい段のタイルをそのまま並べれば揃う。書く口は無い（束は読むだけ）。
//   目録に parts があれば、細かい段は小分けの束（parts.order の升ごとに 1 本）にある。
import zlib from "node:zlib";
import { surfelFrames, decodeSurfels, decodeClasses, FRAME_SURFELS, FRAME_CLASSES, SURFEL_ENCODING, isVegetation } from "@ortho-earth/splat/surfel-block";
import { openDir } from "./store.mjs";
import { fitRoof, outlineOf } from "../src/index.ts";

const HF = "https://huggingface.co/datasets/KenjiYoshida/";
/** 既知の束。license＝目録の表記より優先する（VIRTUAL SHIZUOKA は CC BY 4.0 と ODbL の両方で配られている） */
export const SURFEL_SETS = {
	"surfels-shizuoka": { name: "VIRTUAL SHIZUOKA（静岡市ほか・円盤の束）", base: `${HF}shizuoka-pointcloud/resolve/main/equaltiles/2021-LP-Original/`, bbox: [138.083, 34.898, 138.639, 35.646], attribution: "VIRTUAL SHIZUOKA 静岡県 点群データ（ODbL 1.0）を加工", license: "ODbL-1.0" },
};
/** 起動の指定（"<id>=<場所>" で既知の束の場所を差し替え・"<場所>" で束を足す）→ 束の表 */
export async function surfelSets(args = []) {
	const sets = Object.fromEntries(Object.entries(SURFEL_SETS).map(([k, v]) => [k, { ...v }]));
	for (const a of args) {
		const k = Object.keys(sets).find(k => a.startsWith(`${k}=`)); if (k) { sets[k].base = a.slice(k.length + 1); continue; }
		const { index: i } = await openSurfels(a), id = `surfels-${Object.keys(sets).length}`;
		sets[id] = { name: i.name ?? `円盤の束 ${a.split("/").filter(Boolean).at(-1)}`, base: a, bbox: i.bounds ?? [-180, -90, 180, 90], attribution: i.attribution ?? "点群（出典の記入なし）", license: i.license ?? "unknown" };
	}
	return sets;
}

export async function openSurfels(base) {
	const dir = openDir(base), index = await dir.json("index.json"); if (!index) throw new Error(`円盤の束の目録が無い：${base}`);
	if (index.kind !== "surfels" || index.encoding !== SURFEL_ENCODING) throw new Error(`円盤の束（surfels・${SURFEL_ENCODING}）ではない：${base}`);
	const v = index.made ?? "", pms = new Map(), open = file => { let p = pms.get(file); if (!p) { p = dir.pmtiles(file, v); p.catch(() => pms.delete(file)); pms.set(file, p); } return p; };
	const parts = index.parts, partOf = new Map((parts?.files ?? []).map(f => [`${f.face}-${f.ix}-${f.iy}`, f.file]));
	const fileOf = (z, face, x, y) => parts && z >= parts.minOrder ? partOf.get(`${face}-${Math.floor(x / 2 ** (z - parts.order))}-${Math.floor(y / 2 ** (z - parts.order))}`) : index.faces.find(f => f.face === face)?.file;
	/** タイル 1 枚 → { d: 円盤, cls: 分類か null }。無ければ null */
	async function tile(z, face, x, y) {
		const file = fileOf(z, face, x, y), got = file && await (await open(file)).get(z, x, y); if (!got) return null;
		const fs = surfelFrames(got.data), b = fs.find(f => f.tag === FRAME_SURFELS); if (!b) return null;
		const d = decodeSurfels(b.body), c = fs.find(f => f.tag === FRAME_CLASSES); return { d, cls: c ? await decodeClasses(c.body, d.n, zlib.gunzipSync) : null };
	}
	return { index, tile, async close() { for (const p of pms.values()) (await p).close(); } };
}

/** 升（frame）の中の円盤。order＝読む段（束の範囲に収める）・boxes＝[[東0, 北0, 東1, 北1], …]（m・省けば升の全部）
 *  → { n, order, e, n_, z, cls（0＝分類なし）, rgb（18 bit） }。max を超える時は等間隔に間引き、total に元の数を残す */
export async function readCellSurfels(set, frame, { order = set.index.maxOrder, boxes = null, max = Infinity, log = () => {}, signal } = {}) {
	const z = Math.min(set.index.maxOrder, Math.max(set.index.minOrder, order)), up = frame.order - z, k = 2 ** Math.max(0, -up), { face, ix, iy } = frame;
	const hit = (e0, n0, e1, n1) => !boxes || boxes.some(b => b[0] <= e1 && b[2] >= e0 && b[1] <= n1 && b[3] >= n0);
	const inBoxes = boxes ? boxIndex(boxes) : null, jobs = [];
	if (up > 0) jobs.push([Math.floor(ix / 2 ** up), Math.floor(iy / 2 ** up)]);
	else for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
		const c = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => frame.toLocal((i + a) / k, (j + b) / k)), es = c.map(p => p[0]), ns = c.map(p => p[1]);
		if (hit(Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns))) jobs.push([ix * k + i, iy * k + j]);
	}
	const got = new Array(jobs.length); let at = 0, done = 0;
	await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, async () => {
		while (at < jobs.length) {
			const q = at++, [x, y] = jobs[q]; signal?.throwIfAborted(); const t = await set.tile(z, face, x, y);
			if (t) got[q] = local(t, frame, 2 ** (frame.order - z), x, y, inBoxes); log(`点群を読んだ ${++done} / ${jobs.length}`);
		}
	}));
	const all = got.filter(Boolean), total = all.reduce((s, t) => s + t.n, 0), step = Math.max(1, Math.ceil(total / max)), n = Math.ceil(total / step);
	const o = { n, total, order: z, e: new Float64Array(n), north: new Float64Array(n), z: new Float64Array(n), cls: new Uint8Array(n), rgb: new Uint32Array(n) }; let g = 0, w = 0;
	for (const t of all) for (let i = 0; i < t.n; i++, g++) if (g % step === 0) { o.e[w] = t.e[i]; o.north[w] = t.north[i]; o.z[w] = t.z[i]; o.cls[w] = t.cls[i]; o.rgb[w++] = t.rgb[i]; }
	return o;
}
/** 範囲の列 → (e, n) がどれかの中か。20 m の升に分けて引く（棟が千を超えても遅くならない） */
function boxIndex(boxes, C = 20) {
	const m = new Map(); for (const b of boxes) for (let x = Math.floor(b[0] / C); x <= Math.floor(b[2] / C); x++) for (let y = Math.floor(b[1] / C); y <= Math.floor(b[3] / C); y++) { const k = `${x},${y}`; (m.get(k) ?? m.set(k, []).get(k)).push(b); }
	return (e, n) => m.get(`${Math.floor(e / C)},${Math.floor(n / C)}`)?.some(b => e >= b[0] && e < b[2] && n >= b[1] && n < b[3]) ?? false;
}
/** タイルの中の u, v → 升の東・北 m。升の外（粗い段のタイルは升より広い）と boxes の外は捨てる */
function local({ d, cls }, frame, s, x, y, inBoxes) {
	const o = { n: 0, e: new Float64Array(d.n), north: new Float64Array(d.n), z: new Float64Array(d.n), cls: new Uint8Array(d.n), rgb: new Uint32Array(d.n) };
	for (let i = 0; i < d.n; i++) {
		const tx = (x + d.u[i]) * s - frame.ix, ty = (y + d.v[i]) * s - frame.iy; if (tx < 0 || ty < 0 || tx >= 1 || ty >= 1) continue;
		const [e, n] = frame.toLocal(tx, ty); if (inBoxes && !inBoxes(e, n)) continue;
		const j = o.n++; o.e[j] = e; o.north[j] = n; o.z[j] = d.z[i]; o.cls[j] = cls ? cls[i] : 0; o.rgb[j] = d.rgb[i];
	}
	return o;
}

/** 画面用：東・北・標高・分類・色（18 bit をそのままの数で）の float32 */
export function surfelView(s) { const a = new Float32Array(s.n * 5); for (let i = 0; i < s.n; i++) a.set([s.e[i], s.north[i], s.z[i], s.cls[i], s.rgb[i]], 5 * i); return a; }
/** 円盤の束から、選んだ棟の屋根を当てはめる（src/rooffit.ts）。円盤は 1 m² に 1〜数個＝細かい面は起こさず、足形に屋根の形を 1 つずつ載せる
 *  → { built: 番号 → 形, skipped: 番号 → 訳, near: 使った円盤 } */
export async function surfelLod2({ buildings, ids, frame, set, log = () => {}, signal }) {
	const want = new Set(ids), pick = buildings.filter(b => want.has(b.id)).map(b => ({ id: b.id, parts: b.rings ?? outlineOf(b.mesh) })); if (!pick.length) throw new Error("建物が選ばれていない");
	for (const b of pick) { const xs = b.parts.flatMap(r => r[0].map(q => q[0])), ys = b.parts.flatMap(r => r[0].map(q => q[1])); b.box = [Math.min(...xs) - 8, Math.min(...ys) - 8, Math.max(...xs) + 8, Math.max(...ys) + 8]; }
	const near = await readCellSurfels(set, frame, { boxes: pick.map(b => b.box), log, signal }), C = 20, grid = new Map(), built = {}, skipped = {};
	for (let i = 0; i < near.n; i++) if (!isVegetation(near.cls[i])) { const k = `${Math.floor(near.e[i] / C)},${Math.floor(near.north[i] / C)}`; (grid.get(k) ?? grid.set(k, []).get(k)).push(i); }
	for (const [i, b] of pick.entries()) {
		if (i % 10 === 0) { await new Promise(r => setImmediate(r)); signal?.throwIfAborted(); log(`屋根を当てはめています ${i} / ${pick.length} 棟`); }   // 進みと中止の口を塞がない
		if (!b.parts.length) { skipped[b.id] = "足形を取り出せない"; continue; }
		const at = []; for (let x = Math.floor(b.box[0] / C); x <= Math.floor(b.box[2] / C); x++) for (let y = Math.floor(b.box[1] / C); y <= Math.floor(b.box[3] / C); y++) at.push(...grid.get(`${x},${y}`) ?? []);
		if (!at.length) { skipped[b.id] = "点群の範囲の外"; continue; }
		const r = fitRoof(b.parts, { e: at.map(i => near.e[i]), n: at.map(i => near.north[i]), z: at.map(i => near.z[i]), length: at.length }); if ("why" in r) skipped[b.id] = r.why; else built[b.id] = r.mesh;
	}
	log(`組んだ ${Object.keys(built).length} / ${pick.length} 棟`); return { built, skipped, near };
}
