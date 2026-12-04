// タイル単位の地面（EqualTiles の標高の RTIN）の「出し入れ」（2026-12-02・docs/design/healpix.md §8）。
// 視点 → 選ぶ（selectHpxLOD＝ベクタのタイルと同じ選び方・同じ番地）→ 足りない分を作る（読み手の patch）→ 描き手へ渡す（set("groundTile")）→ 出す集合を伝える（set("groundShow")）。
// 高さは頂点に焼いてある＝描く側は標高テクスチャを引かない。DOM も worker も知らない（呼び手＝描画のスレッドが毎フレーム update を呼ぶ）。
//   出す集合（穴も重なりも作らない・healpix-vt-flow と同じ決まり）：
//     ・欲しいタイルのうち、まだ出来ていない物に重なる「前に出していたタイル」は、そのまま出し続ける
//     ・出来た欲しいタイルは、出し続けているタイルと重ならない物だけ出す
//   まだ 1 枚も出来ていない間は何も出さない＝描き手は今までの地形（標高アトラス）のまま。
import type { CameraPose } from "./camera.ts";
import { selectHpxLOD } from "./healpix-cover.ts";
import type { HpxTile } from "./healpix.ts";
import { hpxGroundError, type HpxDem, type HpxGroundPatch } from "./elevation/hpxdem.ts";


export interface HpxGroundOptions {
	/** 標高の読み手（index と patch だけ使う）。別の worker で作る窓口（hpxground-remote.ts の remoteHpxGroundDem）でもよい */
	dem: Pick<HpxDem, "index" | "patch">;
	/** 描き手（gpu/renderer.ts の set）。groundTile＝{ key, patch | null }・groundShow＝{ keys, under } | null */
	renderer: { set(cmd: string, data?: unknown): void };
	/** 出す集合が変わった＝描き直しを頼む */
	requestDraw?: () => void;
	/** 許す誤差＝そのタイルの段の 1 画素（タイルの辺 ÷ 標高の幅）の何倍か（既定 1.5＝実機で 0.5 は富士山が 150〜180 万三角と重かった・?grounderr= で変えられる）。下限 minErrorM（既定 1 m） */
	errorPx?: number; minErrorM?: number;
	/** これより引いた視点では出さない（既定 9＝それより引くと地形は標高アトラスの粗い段で足りる） */
	minZoom?: number;
	/** 標高の束より何段細かい番地まで選ぶか（既定 2＝ベクタの最も細かい段と同じ番地まで・祖先の窓を切り出す） */
	extraOrders?: number;
	/** これより細かい標高の段を使わない（確かめ用） */
	maxOrder?: number | null;
	/** 同時に作る枚数（既定 2＝誤差の計算は重い・描画と同じスレッドの時。worker で作る時は本数 ×2 ほどに上げる＝取得の待ちを重ねる） */
	concurrency?: number;
	/** 持っておく枚数の上限（出している分は数えずに残す・既定 96）と、その合計（MB・既定 96） */
	cacheMax?: number; cacheMB?: number;
	/** 標高アトラスの地形を下げる量（m・既定 30）と、スカートを垂らす深さ（m・既定 80） */
	under?: number; skirtM?: number;
	/** selectHpxLOD へ渡す（ベクタの流れと同じ値にすると同じ番地が選ばれる） */
	select?: { tilePx?: number; grid?: number; maxTiles?: number; stickyRatio?: number };
	onError?: (e: unknown, t: HpxTile) => void;
}
export interface HpxGroundStats { want: number; shown: number; ready: number; pending: number; built: number; tris: number; bytes: number; lastMs: number }
export interface HpxGround { /** lift＝地形のリフト球（selectHpxLOD の groundR・farR） */ update(cam: CameraPose, W: number, H: number, lift?: { groundR?: number; farR?: number }): void; clear(): void; stats(): HpxGroundStats }

interface Item { key: string; order: number; npix: number; bytes: number; tris: number; used: number }
const keyOf = (t: HpxTile): string => `${t.order}/${t.npix}`;
/** 番地が重なる（粗い方が細かい方の祖先・同じ番地も） */
const overlaps = (a: HpxTile, b: HpxTile): boolean => a.order <= b.order ? Math.floor(b.npix / 4 ** (b.order - a.order)) === a.npix : Math.floor(a.npix / 4 ** (a.order - b.order)) === b.npix;

export function createHpxGround(o: HpxGroundOptions): HpxGround {
	const { dem, renderer, requestDraw = () => {}, errorPx, minErrorM, minZoom = 9, extraOrders = 2, concurrency = 2, cacheMax = 96, under = 30, skirtM = 80 } = o;
	const cacheBytes = (o.cacheMB ?? 96) << 20;
	const ready = new Map<string, Item>(), pending = new Map<string, HpxTile>(), started = new Set<string>(), failed = new Map<string, number>();
	let index: { minOrder: number; maxOrder: number; width: number } | null = null, indexP: Promise<void> | null = null, dead = false;
	let want: HpxTile[] = [], shown: Item[] = [], shownKey = "", camKey = "", sticky: Set<number> | null = null, tick = 0, running = 0, built = 0, lastMs = 0, bytes = 0, changed = true;
	const errorOf = (order: number): number => hpxGroundError(order, index?.width || 512, errorPx, minErrorM);
	function pump(): void {
		while (running < concurrency) {
			let t: HpxTile | null = null;
			for (const w of want) { const k = keyOf(w); if (pending.has(k) && !started.has(k)) { t = pending.get(k)!; break; } }   // 欲しい順（近い所から）
			if (!t) return;
			const k = keyOf(t), t0 = performance.now(), tile = t;
			started.add(k); running++;
			dem.patch(tile.order, tile.npix, errorOf(tile.order), { maxOrder: o.maxOrder ?? null }).then(p => {
				if (dead || !pending.has(k)) return;
				pending.delete(k);
				if (!p) { failed.set(k, Infinity); return; }   // そこに標高が無い＝頼み直さない
				give(k, tile, p);
				lastMs = performance.now() - t0; built++;
			}, e => { pending.delete(k); failed.set(k, performance.now() + 5000); o.onError?.(e, tile); }).finally(() => { started.delete(k); running--; changed = true; requestDraw(); pump(); });
		}
	}
	function give(k: string, t: HpxTile, p: HpxGroundPatch): void {
		const b = p.pos.byteLength * 2 + p.idx.byteLength + (p.uv?.byteLength ?? 0) + (p.tex?.byteLength ?? 0);
		renderer.set("groundTile", { key: k, patch: { origin: p.origin, pos: p.pos, grad: p.grad, uv: p.uv, skirt: p.skirt, idx: p.idx, tex: p.tex, texN: p.texN, skirtM } });
		ready.set(k, { key: k, order: t.order, npix: t.npix, bytes: b, tris: p.nTri, used: ++tick }); bytes += b;
	}
	function drop(k: string): void { const it = ready.get(k); if (!it) return; ready.delete(k); bytes -= it.bytes; renderer.set("groundTile", { key: k, patch: null }); }
	function choose(): void {
		// 出し続ける物＝前に出していて、まだ出来ていない欲しいタイルに重なる物
		const missing = want.filter(w => !ready.has(keyOf(w)));
		const keep = shown.filter(s => ready.has(s.key) && missing.some(m => overlaps(m, s)));
		const next = keep.slice();
		for (const w of want) { const it = ready.get(keyOf(w)); if (it && !keep.includes(it) && !keep.some(s => overlaps(s, it))) next.push(it); }
		for (const it of next) it.used = ++tick;
		const key = next.map(i => i.key).join(",");
		shown = next;
		// 下げたアトラスの地形は、出しているタイルの許す誤差より深く下げる：地面の三角形は許す誤差（Norder 6 で約 330 m）まで実際の地面より沈みうる＝
		// 30 m しか下げないと、平らで粗い板（極の氷）の沈んだ所からアトラスの地形が顔を出し、傾けた南極の手前や地平線に楔が出た（2026-12-04 実機）
		if (key !== shownKey) { shownKey = key; renderer.set("groundShow", next.length ? { keys: next.map(i => i.key), under: Math.max(under, ...next.map(i => errorOf(i.order) + under)) } : null); requestDraw(); }
		// 捨てる：出していない物を古い順に（枚数・バイト）
		if (ready.size > cacheMax || bytes > cacheBytes) {
			const idle = [...ready.values()].filter(i => !next.includes(i)).sort((a, b) => a.used - b.used);
			for (const it of idle) { if (ready.size <= cacheMax && bytes <= cacheBytes) break; drop(it.key); }
		}
	}
	function update(cam: CameraPose, W: number, H: number, lift: { groundR?: number; farR?: number } = {}): void {
		if (dead) return;
		if (!index) { indexP ??= dem.index().then(i => { index = i; changed = true; requestDraw(); }, () => { indexP = null; }); return; }
		const ck = `${cam.center[0]},${cam.center[1]},${cam.zoom},${cam.pitch || 0},${cam.bearing || 0},${W},${H},${(lift.groundR ?? 1).toFixed(7)},${(lift.farR ?? 1).toFixed(7)}`;
		if (ck === camKey && !changed) return;
		camKey = ck; changed = false;
		if (!(cam.zoom >= minZoom)) want = [];
		else {
			const split = new Set<number>();
			want = selectHpxLOD(cam, W, H, { maxTiles: 96, ...o.select, minOrder: index.minOrder, maxOrder: Math.min(o.maxOrder ?? index.maxOrder, index.maxOrder) + extraOrders, sticky, splitOut: split, groundR: lift.groundR ?? 1, farR: lift.farR ?? lift.groundR ?? 1 });
			sticky = split;
		}
		const now = performance.now(), wantKeys = new Set(want.map(keyOf));
		for (const k of pending.keys()) if (!wantKeys.has(k) && !started.has(k)) pending.delete(k);   // まだ始めていない、要らなくなった物は並びから外す
		for (const w of want) { const k = keyOf(w); if (!ready.has(k) && !pending.has(k) && !((failed.get(k) ?? 0) > now)) pending.set(k, { order: w.order, npix: w.npix }); }
		pump();
		choose();
	}
	return {
		update,
		clear() { dead = true; for (const k of [...ready.keys()]) drop(k); pending.clear(); shown = []; renderer.set("groundShow", null); },
		stats: () => ({ want: want.length, shown: shown.length, ready: ready.size, pending: pending.size, built, tris: shown.reduce((s, i) => s + i.tris, 0), bytes, lastMs }),
	};
}
