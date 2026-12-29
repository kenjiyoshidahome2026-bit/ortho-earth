// 時刻の付いた位置（CZML・GPX・KML の軌跡）を引く、画面を使わない関数。V2 の czml-time.ts と同じ決まり：地球固定の直交座標（m）で補間し、標本の範囲の外は「無い」。
// 慣性系の軌道（人工衛星など）は、慣性系で補間してから、引いた時刻で地球固定へ回す。
import { FRAME_KEY, inertialToFixed, isoMs } from "geopbf/czml";
import { ecef, toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";

type Loose = Record<string, unknown>;
type Interval = [number, number];
/** t＝標本の時刻（ms・昇順）・p＝その位置（3 つずつ）・degree＝補間の次数（1＝線形）・avail＝出ている区間（null＝いつも） */
export interface Track { name: string; props: Loose; t: Float64Array; p: Float64Array; degree: number; inertial: boolean; avail: Interval[] | null; look: Look }
/** 時刻で変わる値（show・lead・trail）は CZML のまま持ち、描く時に引く */
export interface Look {
	point: { size: number; color: string; outline: string | null; outlineWidth: number; show: unknown } | null;
	image: { src: string; scale: number; offset: [number, number]; show: unknown } | null;
	label: { text: string; color: string; outline: string; px: number; offset: [number, number]; align: "left" | "center" | "right"; show: unknown } | null;
	path: { width: number; color: string; show: unknown; lead: unknown; trail: unknown; resolution: unknown } | null;
}
export interface Clock { start: number; end: number; current: number; rate: number; loop: boolean }
/** 時刻で動く物の入ったファイル */
export interface Timed { name: string; tracks: Track[]; clock: Clock; bounds: [number, number, number, number]; /** 一番高い所（m） */ high: number }
interface FeatureLike { geometry?: { type?: string; coordinates?: unknown } | null; properties?: Loose | null }

/** "始まり/終わり" かその並び → ms。null＝いつも */
export function intervals(v: unknown): Interval[] | null {
	if (v === null || v === undefined) return null; const l = (Array.isArray(v) ? v : [v]).flatMap((s): Interval[] => { const q = typeof s === "string" ? s.split("/").map(Date.parse) : []; return q.length === 2 && q.every(Number.isFinite) ? [[q[0], q[1]]] : []; }); return l.length ? l : null;
}
const within = (l: Interval[] | null, ms: number): boolean => !l || l.some(([a, b]) => ms >= a && ms <= b);
/** 時刻付きの数：数・{ number }・区間ごとの並び。標本の間は線形、外は端の値 */
export function numberAt(v: unknown, ms: number): number | null {
	if (typeof v === "number") return v; if (!v || typeof v !== "object") return null;
	if (Array.isArray(v)) { for (const q of v) if (within(intervals(q?.interval), ms)) { const r = numberAt(q, ms); if (r !== null) return r; } return null; }
	const n = (v as Loose).number; if (typeof n === "number") return n; if (!Array.isArray(n) || n.length < 2) return null;
	const from = Date.parse(String((v as Loose).epoch ?? "1970-01-01T00:00:00Z")), at = (i: number): number => typeof n[i] === "string" ? Date.parse(n[i]) : from + n[i] * 1000; if (ms <= at(0)) return n[1];
	for (let i = 2; i + 1 < n.length; i += 2) if (ms <= at(i)) return n[i - 1] + (n[i + 1] - n[i - 1]) * (ms - at(i - 2)) / (at(i) - at(i - 2)); return n[n.length - 1 - (n.length % 2)];
}
/** 時刻付きの真偽。区間の並びのどれにも入らない時は、出さない */
export function shownAt(v: unknown, ms: number): boolean {
	if (typeof v === "boolean") return v; if (!v || typeof v !== "object") return true;
	if (Array.isArray(v)) { const q = v.find(q => within(intervals(q?.interval), ms)); return !!q && shownAt(q, ms); } const b = (v as Loose).boolean; return typeof b === "boolean" ? b : true;
}
/** CZML の色や模様 → CSS の色（模様は色だけを使う） */
function colorOf(c: unknown): string | null {
	if (Array.isArray(c)) return colorOf(c[0]); if (!c || typeof c !== "object") return null; const o = c as Loose;
	for (const k of ["color", "solidColor", "polylineOutline", "polylineGlow", "polylineArrow", "polylineDash"]) if (o[k]) return colorOf(o[k]);
	const l = o.rgba ?? o.rgbaf, k = o.rgba ? 1 : 255; if (!Array.isArray(l)) return null; const q = (l.length > 4 ? l.slice(1, 5) : l).map(Number); if (q.length < 3 || !q.every(Number.isFinite)) return null;
	return `rgba(${q.slice(0, 3).map(v => Math.round(v * k)).join(",")},${q.length > 3 ? o.rgba ? q[3] / 255 : q[3] : 1})`;
}
const inner = (v: unknown, k: string): string | null => typeof v === "string" ? v : Array.isArray(v) ? inner(v[0], k) : v && typeof (v as Loose)[k] === "string" ? (v as Loose)[k] as string : null;
const offset = (v: unknown): [number, number] => { const c = (v as Loose | undefined)?.cartesian2; return Array.isArray(c) ? [Number(c[0]) || 0, Number(c[1]) || 0] : [0, 0]; };
const pixels = (font: unknown): number => { const m = /(?:^|[^\d.])(\d{1,4}(?:\.\d{1,4})?) ?(pt|px)/.exec(String(font ?? "")); return m ? Number(m[1]) * (m[2] === "pt" ? 4 / 3 : 1) : 14; };
/** 見た目。指定が無い物（GPX・KML と、模型だけの CZML）は、点と名前と、今までに通った線 */
export function lookOf(props: Loose): Look {
	const z = (props.czml ?? {}) as Record<string, Loose | undefined>, { point: p, billboard: b, label: l, path: h } = z;
	if (!p && !b && !l && !h) {
		const own = typeof props.stroke === "string" && /^#[0-9a-f]{6}$/i.test(props.stroke) ? props.stroke : "#ff7f0e";
		return { point: { size: 9, color: own, outline: "#fff", outlineWidth: 2, show: true }, image: null, label: props.name ? { text: String(props.name), color: "#fff", outline: "rgba(0,0,0,0.85)", px: 13, offset: [11, 0], align: "left", show: true } : null, path: { width: 3, color: own, show: true, lead: 0, trail: null, resolution: 60 } };
	}
	const src = inner(b?.image, "uri"), text = inner(l?.text, "string"), align = String(l?.horizontalOrigin ?? "CENTER").toLowerCase();
	return {
		point: p ? { size: Number(p.pixelSize) || 1, color: colorOf(p.color) ?? "#fff", outline: colorOf(p.outlineColor), outlineWidth: Number(p.outlineWidth) || 0, show: p.show } : null,
		image: src ? { src, scale: Number(b!.scale) || 1, offset: offset(b!.pixelOffset), show: b!.show } : null,
		label: text ? { text, color: colorOf(l!.fillColor) ?? "#fff", outline: colorOf(l!.outlineColor) ?? "#000", px: pixels(l!.font) * (Number(l!.scale) || 1), offset: offset(l!.pixelOffset), align: align === "left" || align === "right" ? align : "center", show: l!.show } : null,
		path: h ? { width: Number(h.width) || 1, color: colorOf(h.material) ?? "#fff", show: h.show, lead: h.leadTime, trail: h.trailTime, resolution: h.resolution } : null,
	};
}

/** その時刻の、慣性系 → 地球固定の回転（列が 3 つ） */
export const spin = (ms: number): [V3, V3, V3] => [inertialToFixed(1, 0, 0, ms), inertialToFixed(0, 1, 0, ms), inertialToFixed(0, 0, 1, ms)];
export const turn = (m: [V3, V3, V3], x: number, y: number, z: number): V3 => [m[0][0] * x + m[1][0] * y + m[2][0] * z, m[0][1] * x + m[1][1] * y + m[2][1] * z, m[0][2] * x + m[1][2] * y + m[2][2] * z];
const back = (m: [V3, V3, V3], p: V3): V3 => [m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2], m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2], m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2]];

/** 地物 → 軌跡。時刻の付いた線（属性 time が点と同じ並び）でなければ null */
export function trackOf(f: FeatureLike): Track | null {
	const g = f.geometry, props = f.properties ?? {}; if (!g?.type || !/^(Multi)?LineString$/.test(g.type) || !Array.isArray(props.time)) return null;
	const parts = (g.type === "LineString" ? [g.coordinates] : g.coordinates) as number[][][], at = (l: unknown, i: number, j: number): unknown => Array.isArray(l) ? Array.isArray(l[0]) || Array.isArray(l[i]) ? l[i]?.[j] : g.type === "LineString" ? l[j] : null : l, all: [number, number, number, number][] = [];
	parts.forEach((l, i) => l.forEach((c, j) => { const ms = isoMs(at(props.time, i, j)); if (Number.isFinite(ms)) all.push([ms, c[0], c[1], Number(at(props.ele, i, j) ?? c[2]) || 0]); }));   // 日付変更線で足された点は、時刻を持たない
	if (!all.length) return null; all.sort((a, b) => a[0] - b[0]); const t: number[] = [], p: number[] = [];
	const pos = ((props.czml as Loose | undefined)?.position ?? {}) as Loose, inertial = pos[FRAME_KEY] === "INERTIAL"; for (const [ms, lon, lat, h] of all) { let q = ecef(lon, lat, h); if (inertial) q = back(spin(ms), q); if (t.at(-1) === ms) p.splice(-3, 3, ...q); else { t.push(ms); p.push(...q); } }
	const { time: _t, ele: _e, czml: _c, ...rest } = props, name = String(props.name ?? props.id ?? "");
	return { name, props: rest, t: Float64Array.from(t), p: Float64Array.from(p), inertial, degree: /^(LAGRANGE|HERMITE)$/i.test(String(pos.interpolationAlgorithm)) ? Math.max(1, Math.round(Number(pos.interpolationDegree) || 1)) : 1, avail: intervals(props.availability), look: lookOf(props) };
}
/** その軌跡の座標系での位置。標本の範囲の外は null */
export function rawAt({ t, p, degree }: Pick<Track, "t" | "p" | "degree">, ms: number): V3 | null {
	const n = t.length; if (!n || !(ms >= t[0] && ms <= t[n - 1])) return null; let lo = 0, hi = n; while (lo < hi) { const m = lo + hi >> 1; if (t[m] <= ms) lo = m + 1; else hi = m; }
	if (t[lo - 1] === ms) return [p[3 * lo - 3], p[3 * lo - 2], p[3 * lo - 1]]; const d = Math.min(degree, n - 1); let a = Math.max(0, lo - (d >> 1) - 1); const b = Math.min(n - 1, a + d); a = Math.max(0, b - d);
	const out: V3 = [0, 0, 0]; for (let i = a; i <= b; i++) { let w = 1; for (let j = a; j <= b; j++) if (j !== i) w *= (ms - t[j]) / (t[i] - t[j]); for (let k = 0; k < 3; k++) out[k] += w * p[3 * i + k]; } return out;
}
export const positionAt = (k: Track, ms: number): V3 | null => { const q = within(k.avail, ms) ? rawAt(k, ms) : null; return q && k.inertial ? turn(spin(ms), ...q) : q; };
/** 線を引く時刻の範囲：[今 − trail, 今 + lead] のうち、標本と、今出ている区間の中 */
export function pathSpan(k: Track, ms: number): [number, number] | null {
	const h = k.look.path; if (!h || !within(k.avail, ms) || !shownAt(h.show, ms)) return null; const lead = numberAt(h.lead, ms), trail = numberAt(h.trail, ms), v = k.avail?.find(([a, b]) => ms >= a && ms <= b);
	const a = Math.max(k.t[0], v?.[0] ?? -Infinity, trail === null ? -Infinity : ms - trail * 1000), b = Math.min(k.t[k.t.length - 1], v?.[1] ?? Infinity, lead === null ? Infinity : ms + lead * 1000); return b > a ? [a, b] : null;
}
/** 線の点の時刻：標本と、その間を step 秒ごと。多すぎれば間引く */
export function pathTimes(k: Track, most = 20000): Float64Array {
	const { t } = k, n = t.length, every = Math.max(1, Math.ceil(n / most)), step = Math.max(numberAt(k.look.path?.resolution, t[0]) ?? 60, 1, (t[n - 1] - t[0]) / 1000 / most) * 1000, out: number[] = [];
	for (let i = 0; i < n; i += every) { const a = t[i], b = t[Math.min(n - 1, i + every)]; out.push(a); if (b - a > step) for (let x = a + step; x < b - 1; x += step) out.push(x); } if (out.at(-1) !== t[n - 1]) out.push(t[n - 1]); return Float64Array.from(out);
}
/** 時計：CZML の document に在ればそれ。無ければ全部が入る範囲を、2 分で見終わる速さで繰り返す */
export function clockOf(tracks: Track[], packets: unknown): Clock {
	const c = (Array.isArray(packets) ? packets.find(p => p?.id === "document")?.clock : null) as Loose | null | undefined, v = intervals(c?.interval)?.[0];
	if (c && v) { const at = Date.parse(String(c.currentTime)), rate = Number(c.multiplier); return { start: v[0], end: v[1], current: at >= v[0] && at <= v[1] ? at : v[0], rate: Number.isFinite(rate) ? rate : 1, loop: (c.range ?? "LOOP_STOP") === "LOOP_STOP" }; }
	const start = Math.min(...tracks.map(k => k.avail ? Math.min(...k.avail.map(a => a[0])) : k.t[0])), end = Math.max(...tracks.map(k => k.avail ? Math.max(...k.avail.map(a => a[1])) : k.t[k.t.length - 1])); return { start, end, current: start, rate: Math.min(5184000, Math.max(1, Math.round((end - start) / 120000))), loop: true };
}
export function timedOf(features: FeatureLike[], name: string, packets: unknown = null): { timed: Timed | null; rest: FeatureLike[] } {
	const tracks: Track[] = [], rest: FeatureLike[] = []; for (const f of features) { const k = trackOf(f); if (k) tracks.push(k); else rest.push(f); } if (!tracks.length) return { timed: null, rest };
	const lons: number[] = [], b = [Infinity, Infinity, -Infinity, -Infinity]; let high = 0; for (const k of tracks) for (let i = 0; i < k.t.length; i++) { const q: V3 = [k.p[3 * i], k.p[3 * i + 1], k.p[3 * i + 2]], [lon, lat, h] = toLonLat(k.inertial ? turn(spin(k.t[i]), ...q) : q); lons.push(lon); b[1] = Math.min(b[1], lat); b[3] = Math.max(b[3], lat); high = Math.max(high, h); }
	const ends = (l: number[]) => l.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]); let [w, e] = ends(lons); if (e - w > 180) { const [p, q] = ends(lons.map(v => v < 0 ? v + 360 : v)); if (q - p < e - w) [w, e] = [p, q]; }   // 日付変更線をまたぐ
	return { rest, timed: { name, tracks, clock: clockOf(tracks, packets), bounds: [w, b[1], e, b[3]], high } };
}
