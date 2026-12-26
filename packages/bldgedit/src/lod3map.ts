// 地図で LoD3 の GLB を見せる：目録（buildings-lod3/index.json）から、寄った時に近くの棟を選んで置き、タイルの同じ建物を伏せる（2026-12-27）。
//   伏せるのは GLB が載った後＝読めない・遅い時は、タイルの減らした形がそのまま見える。離れたら外して戻す。
//   地図は型だけで受ける（エンジンを読まない）＝@ortho-earth/globe の map がそのまま入る。
import type { Lod3Index, Lod3Item } from "./lod3.ts";

export interface Lod3Model { clear(): void }
export interface Lod3Map {
	readonly cam: { center: ArrayLike<number>; zoom: number };
	on(ev: "settle", cb: () => void): unknown; off(ev: "settle", cb: () => void): unknown;
	readonly gadget: {
		model(src: string, opts: { slot: string; name: string; fit: false; ground: "origin"; lift: false; altitude: number; pickable: false }): Promise<Lod3Model>;
		hideBuildings(polygons: Lod3Item["footprint"] | null, opts: { id: string }): Promise<void>;
	};
}
export interface Lod3Options { /** この zoom から出す（エンジンの zoom・既定 17＝タイルの建物が立ち切る所） */ minZoom?: number; /** 注視点からの距離（m） */ range?: number; /** 同時に出す棟・バイト・三角形の上限（近い順） */ max?: number; maxBytes?: number; maxTriangles?: number; onError?: (item: Lod3Item, e: unknown) => void }
const LIMITS = { minZoom: 17, range: 800, max: 24, maxBytes: 48e6, maxTriangles: 1.5e6 };

/** 目録の形を確かめて行を返す（合わない行は捨てる。file は置き場の中の道だけ） */
export function lod3Items(j: unknown): Lod3Item[] {
	const x = j as Partial<Lod3Index> | null; if (x?.version !== 1 || !Array.isArray(x.items)) throw new Error("LoD3 の目録ではありません");
	return x.items.filter(i => /^\d+\/[0-9a-f]{16}\.glb$/.test(i?.file) && [i.lon, i.lat, i.ground, i.bytes, i.triangles].every(Number.isFinite) && i.bbox?.length === 4 && i.bbox.every(Number.isFinite) && Array.isArray(i.footprint));
}
/** 目録を読む。置き場がまだ無い（404）＝[] */
export async function readLod3(base: string, fetchFn: typeof fetch = fetch): Promise<Lod3Item[]> {
	const r = await fetchFn(`${base}index.json?t=${Math.floor(Date.now() / 300000)}`, { credentials: "omit", cache: "no-cache" });
	if (r.status === 404) return [];
	if (!r.ok) throw new Error(`LoD3 index HTTP ${r.status}`);
	return lod3Items(await r.json());
}
/** 注視点から建物の外接矩形までの距離（m・中なら 0） */
export function lod3Distance(it: Lod3Item, lon: number, lat: number): number { const [w, s, e, n] = it.bbox; return Math.hypot(Math.max(w - lon, 0, lon - e) * 111320 * Math.cos(lat * Math.PI / 180), Math.max(s - lat, 0, lat - n) * 111320); }
/** 今の視点で出す棟＝近い順に、上限まで */
export function pickLod3(items: readonly Lod3Item[], view: { lon: number; lat: number; zoom: number }, opts: Lod3Options = {}): Lod3Item[] {
	const o = { ...LIMITS, ...opts }; if (!(view.zoom >= o.minZoom)) return [];
	const out: Lod3Item[] = []; let bytes = 0, tris = 0;
	for (const [it] of items.map(i => [i, lod3Distance(i, view.lon, view.lat)] as const).filter(x => x[1] <= o.range).sort((a, b) => a[1] - b[1])) {
		if (out.length >= o.max) break;
		if (bytes + it.bytes > o.maxBytes || tris + it.triangles > o.maxTriangles) continue;
		out.push(it); bytes += it.bytes; tris += it.triangles;
	}
	return out;
}

/** 地図に付ける。戻り値＝手綱（shown＝いま出ている棟・update＝選び直し・destroy＝全部外す） */
export function mountLod3(map: Lod3Map, base: string, items: readonly Lod3Item[], opts: Lod3Options = {}): { readonly shown: string[]; update(): Promise<void>; destroy(): void } {
	const live = new Map<string, { item: Lod3Item; model: Lod3Model }>(), busy = new Map<string, Promise<void>>(), failed = new Set<string>();
	let want = new Set<string>(), dead = false, hidden = "";
	const hide = (): void => { const key = [...live.keys()].sort().join("|"); if (key === hidden) return; hidden = key; void map.gadget.hideBuildings(live.size ? [...live.values()].flatMap(v => v.item.footprint) : null, { id: "lod3" }).catch(() => { hidden = "?"; }); };
	const load = async (it: Lod3Item): Promise<void> => {
		try {
			const model = await map.gadget.model(base + it.file, { slot: `lod3/${it.file}`, name: it.file, fit: false, ground: "origin", lift: false, altitude: it.ground, pickable: false });   // 足元は目録の海抜＝タイルの建物と同じ高さに立つ（斜面でも形が歪まない）
			if (dead || !want.has(it.file)) { model.clear(); return; }   // 読んでいる間に離れた
			live.set(it.file, { item: it, model }); hide();
		} catch (e) { failed.add(it.file); opts.onError?.(it, e); }   // タイルの形のまま。取り直すのは頁を開き直した時
	};
	const update = async (): Promise<void> => {
		if (dead) return;
		const list = pickLod3(items, { lon: map.cam.center[0], lat: map.cam.center[1], zoom: map.cam.zoom }, opts).filter(i => !failed.has(i.file));
		want = new Set(list.map(i => i.file));
		const gone = [...live].filter(([f]) => !want.has(f)); for (const [f] of gone) live.delete(f);
		hide(); for (const [, v] of gone) v.model.clear();   // 先に伏せるのをやめる＝穴が見えない
		await Promise.all(list.filter(i => !live.has(i.file)).map(i => { let p = busy.get(i.file); if (!p) busy.set(i.file, p = load(i).finally(() => busy.delete(i.file))); return p; }));
		if (!dead && list.some(i => want.has(i.file) && !live.has(i.file) && !failed.has(i.file) && !busy.has(i.file))) await update();   // 離れて捨てた直後に戻ってきた棟
	};
	const onSettle = (): void => { void update(); };
	map.on("settle", onSettle); void update();
	return { get shown() { return [...live.keys()]; }, update, destroy() { dead = true; map.off("settle", onSettle); const v = [...live.values()]; live.clear(); hide(); for (const x of v) x.model.clear(); } };
}
