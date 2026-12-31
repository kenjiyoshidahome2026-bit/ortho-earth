// 建物のタイル（MLT）を、形を変えずに小さく書き直す（2026-12-31 Kenji「世界中の建物のMLTを形を変えずにシンプル化したい」「コンバータにもこの縮退を入れておきましょう」）。
// 書式は MLT のまま＝読む側は変わらない。変わるのは、棟の順・頂点の順・数の書き方と、無くても形の同じ物だけ。
//   立体の層（buildings3d・橋など）：mesh-tidy（重なりを無くす・三角形を帯の順に）＋添字を差で
//   足形の層（buildings）：近い棟を続ける（Hilbert）・輪の回し始めを前の点の近くに・ぴったり一直線の上の点と、形も属性も同じ棟を外す・割り切れる小数は FLOAT で（mlt convert は DOUBLE）
// 知らない列・型のある層は、バイト列のまま通す。書いた層は必ず読み戻して、書いた物と同じかを確かめる（違えば止まる）。
// 26 の都市（ヨーロッパ・中心の 25 升ずつ）で 207 → 130 MB（gzip）。立体は 39%・足形は 6% 減る
import { decodeMLT } from "./mlt.ts";
import type { MltFeature, MltLayer } from "./mlt.ts";
import { encodeMltMeshLayer, stream, W, zz } from "./mlt-mesh.ts";
import type { MltMesh } from "./mlt-mesh.ts";
import { tidyMeshes } from "./mesh-tidy.ts";

export interface TileTidyStats { /** 書き直した層の数 */ layers: number; /** drop で外した棟 */ dropped: number; /** まったく同じで 1 つにした棟 */ same: number; /** 外した、一直線の上の点 */ points: number }
/** 足形 1 棟：輪＝閉じる点の無い [x, y, x, y…]（最初の輪が外周・同じ巻き＝次の外周） */
export interface FlatFeature { rings: number[][]; props: Record<string, number> }

const FLAT = "buildings", RINGS = 3, PARTS = 2, GEOMETRIES = 1, RLE = 3, COMPONENT_DELTA = 2, VARINT = 2, VERTEX = 3;
const varintLength = (v: number): number => { let n = 1; while (v > 127) { v = Math.floor(v / 128); n++; } return n; };
/** 輪の広さの 2 倍（符号つき） */
const area2 = (r: readonly number[]): number => { let s = 0; for (let i = 0, n = r.length; i < n; i += 2) { const j = (i + 2) % n; s += r[i] * r[j + 1] - r[j] * r[i + 1]; } return s; };

/** 前と次の点を結ぶ線の上に、ぴったり乗る点を外す（折り返しの先は残す）。3 点を切るなら元のまま */
export function dropStraight(ring: readonly number[]): number[] {
	let a = ring.slice();
	for (;;) {
		const n = a.length / 2, o: number[] = []; if (n <= 3) return a;
		for (let i = 0; i < n; i++) { const p = (i + n - 1) % n, q = (i + 1) % n, ux = a[2 * i] - a[2 * p], uy = a[2 * i + 1] - a[2 * p + 1], vx = a[2 * q] - a[2 * i], vy = a[2 * q + 1] - a[2 * i + 1]; if (ux * vy !== uy * vx || ux * vx + uy * vy < 0) o.push(a[2 * i], a[2 * i + 1]); }
		if (o.length < 6 || o.length === a.length) return a; a = o;
	}
}
/** 4096 × 4096 の升目での Hilbert の番号（枠の外は縁へ寄せる） */
function hilbert(x: number, y: number): number {
	let d = 0; x = Math.max(0, Math.min(4095, x | 0)); y = Math.max(0, Math.min(4095, y | 0));
	for (let k = 2048; k; k >>= 1) { const rx = x & k ? 1 : 0, ry = y & k ? 1 : 0; d += k * k * ((3 * rx) ^ ry); if (!ry) { if (rx) { x = 4095 - x; y = 4095 - y; } [x, y] = [y, x]; } }
	return d;
}
/** 近い棟が続く順に並べ、輪の回し始めを、直前に書いた点に一番近い点にする */
export function orderFlat(fs: readonly FlatFeature[], extent: number): FlatFeature[] {
	const k = 4096 / extent, corner = (r: readonly number[]): number => { let x = Infinity, y = Infinity; for (let i = 0; i < r.length; i += 2) { x = Math.min(x, r[i]); y = Math.min(y, r[i + 1]); } return hilbert(x * k, y * k); };   // 回し始めに依らない点で並べる＝2 度書いても同じ
	const at = fs.map((f, i) => [corner(f.rings[0]), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]); let px = 0, py = 0;
	return at.map(([, i]) => ({ props: fs[i].props, rings: fs[i].rings.map(r => {
		let s = 0, best = Infinity; for (let j = 0; j < r.length; j += 2) { const d = Math.abs(r[j] - px) + Math.abs(r[j + 1] - py); if (d < best || (d === best && (r[j] < r[s] || (r[j] === r[s] && r[j + 1] < r[s + 1])))) { best = d; s = j; } }
		const o = s ? r.slice(s).concat(r.slice(0, s)) : r; px = o[o.length - 2]; py = o[o.length - 1]; return o;
	}) }));
}

/** 長さの列：続く同じ値が多ければ RLE、そうでなければそのまま */
function lengths(out: W, kind: number, a: readonly number[]): void {
	const runs: number[] = [], vals: number[] = []; let plain = 0; for (const v of a) { plain += varintLength(v); if (vals.length && vals[vals.length - 1] === v) runs[runs.length - 1]++; else { vals.push(v); runs.push(1); } }
	const b = new W(); for (const v of runs) b.varint(v); for (const v of vals) b.varint(v);
	if (b.n < plain) { out.byte((3 << 4) | kind); out.byte((RLE << 5) | VARINT); out.varint(2 * vals.length); out.varint(b.n); out.varint(vals.length); out.varint(a.length); out.bytes(b.b.subarray(0, b.n)); return; }
	const p = new W(); for (const v of a) p.varint(v); stream(out, 3, kind, 0, a.length, p);
}
/** 値の有無の列（バイトごとの連長） */
function present(out: W, has: readonly boolean[]): void {
	const b = new Uint8Array((has.length + 7) >> 3), o = new W(); has.forEach((v, i) => { if (v) b[i >> 3] |= 1 << (i & 7); });
	for (let i = 0; i < b.length;) { let j = i; while (j < b.length && b[j] === b[i] && j - i < 130) j++; if (j - i >= 3) { o.byte(j - i - 3); o.byte(b[i]); i = j; continue; } const s = i; while (i < b.length && i - s < 128 && !(b[i] === b[i + 1] && b[i] === b[i + 2])) i++; o.byte(256 - (i - s)); o.bytes(b.subarray(s, i)); }
	out.byte(0); out.byte(RLE << 5); out.varint(has.length); out.varint(o.n); out.bytes(o.b.subarray(0, o.n));
}
/** 足形の列 → MLT の層 1 つ */
export function encodeFlatLayer(name: string, extent: number, fs: readonly FlatFeature[]): Uint8Array {
	const types: number[] = [], polys: number[] = [], parts: number[] = [], rings: number[] = [], v = new W(); let px = 0, py = 0, nv = 0;
	for (const f of fs) {
		const first = area2(f.rings[0]), p: number[] = []; for (const r of f.rings) {
			if (!p.length || area2(r) * first > 0) p.push(0); p[p.length - 1]++; rings.push(r.length / 2); nv += r.length;
			for (let i = 0; i < r.length; i += 2) { v.varint(zz(r[i] - px)); v.varint(zz(r[i + 1] - py)); px = r[i]; py = r[i + 1]; }
		}
		types.push(p.length > 1 ? 5 : 2); parts.push(...p); polys.push(p.length);   // 5＝MULTIPOLYGON
	}
	const multi = polys.some(n => n > 1), utf8 = new TextEncoder(), head = new W(), cols = new W(), text = (s: string): void => { const b = utf8.encode(s); head.varint(b.length); head.bytes(b); }, keys = [...new Set(fs.flatMap(f => Object.keys(f.props)))].sort();
	head.varint(1); text(name); head.varint(extent); head.varint(1 + keys.length); head.varint(4);
	cols.varint(multi ? 5 : 4); lengths(cols, 0, types); if (multi) lengths(cols, GEOMETRIES, polys.filter((_, i) => types[i] === 5)); lengths(cols, PARTS, parts); lengths(cols, RINGS, rings); stream(cols, 1, VERTEX, COMPONENT_DELTA, nv, v);
	for (const k of keys) {
		const has = fs.map(f => f.props[k] !== undefined), a = fs.flatMap(f => f.props[k] ?? []), all = a.length === fs.length, float = a.every(x => Math.fround(x) === x), b = new Uint8Array((float ? Float32Array : Float64Array).from(a).buffer);
		head.varint(10 + (float ? 7 : 8) * 2 + (all ? 0 : 1)); text(k); if (!all) present(cols, has); cols.byte(1 << 4); cols.byte(0); cols.varint(a.length); cols.varint(b.length); cols.bytes(b);   // 7＝FLOAT・8＝DOUBLE
	}
	const o = new W(); o.varint(head.n + cols.n); o.bytes(head.b.subarray(0, head.n)); o.bytes(cols.b.subarray(0, cols.n)); return o.out();
}

/** 読んだ足形の層 → 棟の列。書き直せない物（数でない属性・番号つき・面でない物）があれば null */
export function flatOf(L: MltLayer): FlatFeature[] | null {
	const out: FlatFeature[] = [];
	for (const f of L.features) {
		if (f.type !== "Polygon" || f.geom.mesh || f.id !== undefined) return null; const rings: number[][] = [], props: Record<string, number> = {}; let s = 0;
		for (const e of f.geom.ends) { const r = Array.from(f.geom.coords.subarray(s, e - 2)); s = e; if (r.length < 6 || !area2(r)) return null; rings.push(r); } if (!rings.length) return null;
		for (const k in f.props) { const v = f.props[k]; if (typeof v !== "number" || !Number.isFinite(v)) return null; props[k] = v; } out.push({ rings, props });
	}
	return out;
}
const sameList = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const sameProps = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => { const k = Object.keys(a); return k.length === Object.keys(b).length && k.every(n => a[n] === b[n]); };
const meshOf = (f: MltFeature): MltMesh => ({ xy: f.geom.coords, z: f.geom.mesh!.z, tris: f.geom.mesh!.tris });

function tidyFlat(name: string, L: MltLayer, keep: (i: number) => boolean, st: TileTidyStats): Uint8Array | null {
	const all = flatOf(L); if (!all) return null; const seen = new Set<string>(), fs: FlatFeature[] = [];
	all.forEach((f, i) => { if (!keep(i)) { st.dropped++; return; } const rings = f.rings.map(r => { const o = dropStraight(r); st.points += (r.length - o.length) / 2; return o; }), k = JSON.stringify([rings, Object.entries(f.props).sort()]); if (seen.has(k)) { st.same++; return; } seen.add(k); fs.push({ rings, props: f.props }); });
	if (!fs.length) return new Uint8Array(); const want = orderFlat(fs, L.extent), b = encodeFlatLayer(name, L.extent, want), got = decodeMLT(b)[name], back = got && flatOf(got);
	if (!back || got.extent !== L.extent || back.length !== want.length || !back.every((f, i) => f.rings.length === want[i].rings.length && f.rings.every((r, j) => sameList(r, want[i].rings[j])) && sameProps(f.props, want[i].props))) throw new Error(`mlt-tidy: layer ${name} does not read back`);
	return b;
}
function tidySolid(name: string, L: MltLayer, keep: (i: number) => boolean, st: TileTidyStats): Uint8Array | null {
	const all = L.features, ground = "ground" in all[0].props, source = "source" in all[0].props;
	if (!all.every(f => f.geom.mesh && f.id === undefined && Object.keys(f.props).length === +ground + +source && (!ground || (typeof f.props.ground === "number" && Math.fround(f.props.ground) === f.props.ground)) && (!source || typeof f.props.source === "string"))) return null;
	const fs = all.filter((_, i) => keep(i)); st.dropped += all.length - fs.length; if (!fs.length) return new Uint8Array();
	const t = tidyMeshes(fs.map(meshOf), fs.map(f => ground ? f.props.ground as number : 0)), src = source ? t.from.map(i => fs[i].props.source as string) : null; st.same += t.stats.sameMeshes;
	const b = encodeMltMeshLayer(name, L.extent, t.meshes, ground ? t.ground : null, { deltaIndex: true, source: src }), got = decodeMLT(b)[name];
	if (!got || got.features.length !== t.meshes.length || !got.features.every((f, i) => { const m = t.meshes[i]; return f.geom.mesh && sameList(f.geom.coords, m.xy) && sameList(f.geom.mesh.z, m.z) && sameList(f.geom.mesh.tris, m.tris) && (!ground || f.props.ground === t.ground[i]) && (!src || f.props.source === src[i]); })) throw new Error(`mlt-tidy: layer ${name} does not read back`);
	return b;
}

/** タイル 1 枚を書き直す。drop＝外す棟（"層|地物の番号"）。書き直す層が無ければ、渡されたバイト列をそのまま返す */
export function tidyTile(bytes: Uint8Array, { drop = null, stats = null }: { drop?: ReadonlySet<string> | null; stats?: TileTidyStats | null } = {}): Uint8Array {
	const st = stats ?? { layers: 0, dropped: 0, same: 0, points: 0 }, out = new W(), utf8 = new TextDecoder(); let pos = 0, touched = false;
	const varint = (): number => { let v = 0, s = 1, b: number; do { b = bytes[pos++]; v += (b & 127) * s; s *= 128; } while (b & 128); return v; };
	while (pos < bytes.length) {
		const start = pos, len = varint(), end = pos + len, tag = varint(), n = tag === 1 || tag === 2 ? varint() : 0, name = n ? utf8.decode(bytes.subarray(pos, pos + n)) : "", block = bytes.subarray(start, end); pos = end; let b: Uint8Array | null = null;
		if (name) {
			const L = decodeMLT(block)[name], keep = (i: number): boolean => !drop?.has(`${name}|${i}`);
			if (L?.features.length) b = L.features[0].geom.mesh ? tidySolid(name, L, keep, st) : name === FLAT ? tidyFlat(name, L, keep, st) : null;
			if (!b && drop && [...drop].some(k => k.startsWith(`${name}|`))) throw new Error(`mlt-tidy: cannot drop features of layer ${name}`);
		}
		if (b) { touched = true; st.layers++; } out.bytes(b ?? block);
	}
	return touched ? out.out() : bytes;
}
