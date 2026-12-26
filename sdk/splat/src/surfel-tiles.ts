// EqualTiles の kind "surfels" の束を（2026-12-23 apps/kawazu から・12-24 に /japan/pointcloud と共用で sdk/splat へ）、見ている所だけ細かい段で出す（親は子が全部揃うまで残す）。1 タイル＝splat の層 1 枚。
import { lonLatToXYF, hpxCorners, nestOf, hpxLatMismatch } from "@ortho-earth/core/healpix";
import { SURFEL_ENCODING } from "./surfel-block.ts";
import type { SplatHandle } from "./index.ts";
import type { GlobeMap } from "@ortho-earth/globe";
import type { TileJob, TileReply } from "./surfel-worker.ts";

export interface SurfelIndex { kind: string; encoding?: string; lat?: string; ellipsoid?: string; minOrder: number; maxOrder: number; bounds: [number, number, number, number]; attribution: string; faces: { face: number; file: string }[]; /** 細かい段を Norder order の祖先ごとのファイルに分けた束（minOrder 以上の段はそちら・SPEC 7 節） */ parts?: { order: number; minOrder: number; files: { face: number; ix: number; iy: number; file: string }[] } }
interface Cell { order: number; face: number; ix: number; iy: number }
interface Entry { cell: Cell; state: "load" | "ready" | "none" | "error"; h: SplatHandle | null; shown: boolean; n: number; /** 円盤の重心の高さ（m）・読めるまでは親の値 */ z: number }
const FINE_PX = 512;   // 既定：画面でこれより大きく写るタイルは 1 段細かく（finePx で替える）

export async function addSurfels(map: GlobeMap, base: string, { trees = true, finePx = FINE_PX, onChange = () => {} }: { trees?: boolean; /** 画面でこれより大きく写るタイルは 1 段細かく（px・既定 512） */ finePx?: number; onChange?: (s: { shown: number; tiles: number; loading: number; errors: number; orders: number[] }) => void } = {}) {
	const r = await fetch(base + "index.json"); if (!r.ok) throw new Error(`index.json: HTTP ${r.status}`);
	const ix = await r.json() as SurfelIndex;
	if (ix.kind !== "surfels") throw new Error(`kind is ${JSON.stringify(ix.kind)}, not "surfels"`);
	if (ix.encoding !== SURFEL_ENCODING) throw new Error(`encoding ${JSON.stringify(ix.encoding)} is not supported`);
	const lm = hpxLatMismatch(ix.lat, ix.ellipsoid); if (lm) throw new Error(lm);
	const worker = new Worker(new URL("./surfel-worker.ts", import.meta.url), { type: "module" }), wait = new Map<number, (r: TileReply) => void>();
	worker.onmessage = (e: MessageEvent<TileReply>) => { wait.get(e.data.seq)?.(e.data); wait.delete(e.data.seq); };
	worker.onerror = e => { console.error("[surfels] worker", e.message); for (const f of wait.values()) f({ seq: -1, error: e.message || "worker failed" }); wait.clear(); };
	const url = new Map(ix.faces.map(f => [f.face, new URL(base + f.file, location.href).href])), P = ix.parts;
	const partUrl = new Map((P?.files ?? []).map(f => [`${f.face}/${f.ix}/${f.iy}`, new URL(base + f.file, location.href).href]));
	const urlOf = (c: Cell): string | undefined => P && c.order >= P.minOrder ? partUrl.get(`${c.face}/${c.ix >>> (c.order - P.order)}/${c.iy >>> (c.order - P.order)}`) : url.get(c.face);
	let hidden = false;
	let entries = new Map<string, Entry>(), old: Entry[] = [], seq = 0, gen = 0, removed = false, timer = 0;
	const keyOf = (c: Cell) => `${c.order}/${c.face}/${c.ix}/${c.iy}`;
	const kids = (c: Cell): Cell[] => c.order >= ix.maxOrder ? [] : [0, 1, 2, 3].map(i => ({ order: c.order + 1, face: c.face, ix: c.ix * 2 + (i & 1), iy: c.iy * 2 + (i >> 1) }));
	const roots: Cell[] = []; {
		const seen = new Set<string>(), [w, s, e, n] = ix.bounds, K = 2 ** ix.minOrder, N = 24;
		for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const p = lonLatToXYF(w + (e - w) * i / N, s + (n - s) * j / N), c = { order: ix.minOrder, face: p.face, ix: Math.floor(p.x * K), iy: Math.floor(p.y * K) }, k = keyOf(c); if (!seen.has(k) && url.has(c.face)) { seen.add(k); roots.push(c); } }
	}
	// 高さは円盤の重心の高さで置く。map.projectLL は点ごとに地形の標高タイルを 1 枚ずつ引く＝隅のたびに頼み、/japan/pointcloud の標高の読みの大半（1 画面 約 350 枚）がここから出ていた（2026-12-26）
	let proj = map.makeProjectorH({ terrain: false });
	const px = (c: Cell, z: number): number => {   // 画面での大きさ（対角の長い方）。写らない隅がある＝すぐ近く＝細かくする
		const q = hpxCorners(c.order, nestOf(c.order, c.face, c.ix, c.iy)).map(([lo, la]) => proj(lo, la, z));
		if (!q.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return Infinity;
		const W = map.mapEl.clientWidth, H = map.mapEl.clientHeight, xs = q.map(p => p[0]), ys = q.map(p => p[1]);
		if (Math.max(...xs) < -W / 4 || Math.min(...xs) > W * 1.25 || Math.max(...ys) < -H / 4 || Math.min(...ys) > H * 1.5) return 0;   // 画面の外＝粗いまま（隅は地面の高さ・上へ伸びる物のぶん下を広めに見る）
		return Math.max(Math.hypot(q[0][0] - q[2][0], q[0][1] - q[2][1]), Math.hypot(q[1][0] - q[3][0], q[1][1] - q[3][1]));
	};
	const load = (c: Cell, z: number): Entry => {
		const k = keyOf(c); let e = entries.get(k); if (e) return e;
		const en: Entry = e = { cell: c, state: "load", h: null, shown: false, n: 0, z }; entries.set(k, en); const g = gen, q = ++seq, u = urlOf(c);
		if (!u) { en.state = "none"; return en; }   // その場所の部分が無い＝点が無い
		new Promise<TileReply>(res => { wait.set(q, res); worker.postMessage({ seq: q, url: u, face: c.face, order: c.order, ix: c.ix, iy: c.iy, trees, ell: map.ellipsoidOn() } satisfies TileJob); }).then(async t => {
			if (removed || g !== gen || entries.get(k) !== en) return;
			if (t.error) { en.state = "error"; console.error(`[surfels] ${k}`, t.error); }
			else if (t.none) en.state = "none";
			else {
				en.h = map.addData({ n: t.n, positions: t.positions!, scales: t.scales!, rotations: t.rotations!, colors: t.colors!, crs: "local", transform: t.transform! }, { kind: "splat", id: `surfels:${g}:${k}`, altitude: "absolute", depthTest: false }) as unknown as SplatHandle;
				en.h.setVisible(false); await en.h.ready; if (removed || g !== gen || entries.get(k) !== en) { en.h.remove(); return; } en.n = t.n!; en.z = t.z0!; en.state = "ready";
			}
			update();
		}).catch(x => { if (g === gen) { en.state = "error"; console.error(`[surfels] ${k}`, x); update(); } });
		return en;
	};
	const settled = (e: Entry) => e.state !== "load";
	function update(): void {
		if (removed) return;
		if (hidden) { for (const e of [...old, ...entries.values()]) if (e.shown) { e.h?.setVisible(false); e.shown = false; } return; }
		proj = map.makeProjectorH({ terrain: false });   // 今の視点
		const show = new Set<string>(), seen = new Set<string>();
		// 戻り＝この枝を今の絵で埋められるか
		const walk = (c: Cell, z: number): boolean => {
			const e = load(c, z), ks = kids(c); seen.add(keyOf(c));
			if (ks.length && px(c, e.z) > finePx && e.state !== "none") {
				const mark = new Set(show), done = ks.map(k => { const kc = load(k, e.z); return settled(kc) && kc.state !== "error" && walk(k, e.z); });
				if (done.every(Boolean)) return true;
				show.clear(); for (const k of mark) show.add(k);   // 子が揃うまで親のまま
			}
			if (e.state === "ready") show.add(keyOf(c));
			return e.state === "ready" || e.state === "none";
		};
		for (const c of roots) walk(c, 0);
		for (const [k, e] of entries) { const on = show.has(k); if (e.h && e.shown !== on) { e.h.setVisible(on); e.shown = on; } }
		// 今の絵の木に入らなかった（画面から外れた・粗い段に戻った）読み終わりのタイルは手放す＝市全域を見て回っても持つ量が増え続けない（読み中の物は着いた時に捨てる）
		for (const [k, e] of entries) if (!seen.has(k) && settled(e)) { e.h?.remove(); entries.delete(k); }
		const a = [...entries.values()], on = a.filter(e => e.shown);
		if (old.length && !a.some(e => e.state === "load")) { for (const e of old) e.h?.remove(); old = []; }   // 切り替え＝新しい絵が揃ってから前の絵を外す
		onChange({ shown: on.reduce((s, e) => s + e.n, 0), tiles: on.length, loading: a.filter(e => e.state === "load").length, errors: a.filter(e => e.state === "error").length, orders: [...new Set(on.map(e => e.cell.order))].sort() });
	}
	const moved = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; update(); }, 150); };
	const again = () => { gen++; const keep = old.length > 0; for (const e of entries.values()) if (!keep && e.shown) old.push(e); else e.h?.remove(); entries = new Map(); update(); };
	map.on("move", moved); update();
	return {
		index: ix, get entries() { return entries; }, update,
		setTrees(on: boolean) { if (on !== trees) { trees = on; again(); } },
		/** 全部隠す／戻す（読んだタイルは持ったまま＝すぐ戻る。隠している間は読み足さない） */
		setVisible(on: boolean) { if (on === hidden) { hidden = !on; update(); } },
		remove() { removed = true; clearTimeout(timer); map.off("move", moved); for (const e of [...old, ...entries.values()]) e.h?.remove(); old = []; entries.clear(); worker.terminate(); },
	};
}
