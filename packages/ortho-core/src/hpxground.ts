// タイル単位の地面（EqualTiles の標高の RTIN）の「出し入れ」（2026-12-02・docs/design/healpix.md §8）。
// 視点 → 選ぶ（selectHpxLOD＝ベクタのタイルと同じ選び方・同じ番地）→ 足りない分を作る（読み手の patch）→ 描き手へ渡す（set("groundTile")）→ 出す集合を伝える（set("groundShow")）。
// 高さは頂点に焼いてある＝描く側は標高テクスチャを引かない。DOM も worker も知らない（呼び手＝描画のスレッドが毎フレーム update を呼ぶ）。
//   出す集合（穴も重なりも作らない・healpix-vt-flow と同じ決まり）：
//     ・欲しいタイルのうち、まだ出来ていない物に重なる「前に出していたタイル」は、そのまま出し続ける
//     ・出来た欲しいタイルは、出し続けているタイルと重ならない物だけ出す
//   まだ 1 枚も出来ていない間は何も出さない＝描き手は今までの地形（標高アトラス）のまま。
import type { CameraPose } from "./camera.ts";
import { selectHpxLOD, tiltLod } from "./healpix-cover.ts";
import { hpxSortFromCenter, lonLatToXYF, nestOf, type HpxTile, type HpxXYF } from "./healpix.ts";
import { hpxGroundError, type HpxDem, type HpxGroundPatch } from "./elevation/hpxdem.ts";


export interface HpxGroundOptions {
	/** 標高の読み手（index と patch だけ使う）。別の worker で作る窓口（hpxground-remote.ts の remoteHpxGroundDem）でもよい */
	dem: Pick<HpxDem, "index" | "patch">;
	/** 描き手（gpu/renderer.ts の set）。groundTile＝{ key, patch | null }・groundShow＝{ keys, under, full } | null（full＝欲しいタイルを穴なく覆っている） */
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
	/** 粗い地面を先に（2026-12-22・既定 なし＝月の頁だけ）：欲しいタイルの本物が出来るまで、この段（常駐の段）までの標高だけで作った仮の地面を同じ番地に出す。
	 *  本物が出来たら差し替える・仮は出来上がりと扱わない（要らなくなったら捨て、また欲しくなれば本物を作り直す） */
	coarseOrder?: number | null;
	/** 同時に作る枚数（既定 2＝誤差の計算は重い・描画と同じスレッドの時。worker で作る時は本数 ×2 ほどに上げる＝取得の待ちを重ねる） */
	concurrency?: number;
	/** 持っておく枚数の上限（出している分・欲しい分・先に作る分は数えずに残す・既定 160）と、その合計（MB・既定 96） */
	cacheMax?: number; cacheMB?: number;
	/** 標高アトラスの地形を下げる量（m・既定 30）と、スカートを垂らす深さ（m・既定 80） */
	under?: number; skirtM?: number;
	/** 下げる量の上限（m・既定 400） */
	underMax?: number;
	/** selectHpxLOD へ渡す（ベクタの流れと同じ値にすると同じ番地が選ばれる） */
	/** 欲しいタイルを全部始めたら、1 段引いた視点で選ばれる物も作っておく（既定 true）＝引いた時に既に在り、作り待ちの間に下げたアトラスの四角が出ない（2026-12-04 実機・z9 を跨いで引く途中の淡い四角） */
	prefetchParents?: boolean;
	/** 先に作る分（prefetchParents）は、視点がこの時間（ms）止まってから作る（既定 0＝すぐ）。動いている間は欲しい物だけ＝先読みが毎コマ入れ替わって今の画面の分と worker を取り合わない
	 *  （2026-12-18 実測・東村山 z16.7・75° を 4 秒回す：先読み込みで worker の CPU 5.1 秒・無しで 3.9 秒。傾けた画面は 1 段引いた時の物が今の画面と同じだけある） */
	prefetchWaitMs?: number;
	select?: { tilePx?: number; grid?: number; maxTiles?: number; stickyRatio?: number };
	onError?: (e: unknown, t: HpxTile) => void;
}
export interface HpxGroundStats { /** 先に作る親の枚数 */ back: number; /** 欲しいのにまだ出来ていない枚数・そのうち何も出していない（下げたアトラスが見える）枚数 */ missing: number; gaps: number; want: number; shown: number; ready: number; pending: number; built: number; tris: number; bytes: number; lastMs: number }
export interface HpxGround { /** lift＝地形のリフト球（selectHpxLOD の groundR・farR） */ update(cam: CameraPose, W: number, H: number, lift?: { groundR?: number; farR?: number }): void; /** 出来ている地面のタイルの高さ（m・描く地面の角の高さの一次補間・細かい段から）。どれも無ければ null */ heightAt(lon: number, lat: number): number | null; /** 出している地面のタイルの最大の高さ（m・無ければ 0）＝遠景のリフト球（farR）の元 */ maxElev(): number; clear(): void; stats(): HpxGroundStats }

interface Item { key: string; order: number; npix: number; bytes: number; tris: number; used: number; /** 仮の地面（coarseOrder で作った物） */ prov?: boolean; hq: Uint16Array; hBase: number; hStep: number; n: number; hMax: number }
const keyOf = (t: HpxTile): string => `${t.order}/${t.npix}`;
/** 番地が重なる（粗い方が細かい方の祖先・同じ番地も） */
const overlaps = (a: HpxTile, b: HpxTile): boolean => a.order <= b.order ? Math.floor(b.npix / 4 ** (b.order - a.order)) === a.npix : Math.floor(a.npix / 4 ** (a.order - b.order)) === b.npix;

/** 視点の z（画面左下の z）→ 地面の段：タイルの z＝段＋3 の約束で、z の整数部 − 3（z12.x＝N9）。tiltLod の A の上限（これより細かい段を取らない）に使う（2026-12-17 Kenji「左下に出てくる z より細かい z は使わない」） */
export const GROUND_Z_ORDER = (zoom: number): number => Math.max(0, Math.floor(zoom + 1e-9) - 3 + tiltLod.gUp);   // gUp（?gup=）＝試し：左下の z に対応させる段を細かく
/** 地面（標高）は奥ほど粗く：注視点より遠い所は、距離が倍になるごとに 1 段、最大 3 段粗く（2026-12-19 Kenji「奥の DEM タイルは粗く」・基図は変えない） */
export const GROUND_FAR = { b: 3, b0: 1 };
export function createHpxGround(o: HpxGroundOptions): HpxGround {
	const { dem, renderer, requestDraw = () => {}, errorPx, minErrorM, minZoom = 9, extraOrders = 2, concurrency = 2, cacheMax = 160, under = 30, underMax = 400, skirtM = 80 } = o;
	const cacheBytes = (o.cacheMB ?? 96) << 20;
	const backWait = Math.max(0, o.prefetchWaitMs ?? 0); let lastMove = 0, backT: ReturnType<typeof setTimeout> | null = null;
	const ready = new Map<string, Item>(), pending = new Map<string, HpxTile>(), started = new Set<string>(), failed = new Map<string, number>(), provGoing = new Set<string>();
	const CO = Number.isInteger(o.coarseOrder) && o.coarseOrder! >= 0 ? o.coarseOrder! : -1;
	const isReal = (k: string): boolean => { const it = ready.get(k); return !!it && !it.prov; };
	let index: { minOrder: number; maxOrder: number; width: number } | null = null, indexP: Promise<void> | null = null, dead = false;
	let want: HpxTile[] = [], back: HpxTile[] = [], shown: Item[] = [], shownKey = "", camKey = "", sticky: Set<number> | null = null, tick = 0, running = 0, built = 0, lastMs = 0, bytes = 0, changed = true;
	const errorOf = (order: number): number => hpxGroundError(order, index?.width || 512, errorPx, minErrorM);
	function pump(): void {
		while (running < concurrency) {
			let t: HpxTile | null = null;
			for (const w of want) { const k = keyOf(w); if (pending.has(k) && !started.has(k)) { t = pending.get(k)!; break; } }   // 欲しい順（近い所から）
			if (!t) for (const w of back) { const k = keyOf(w); if (pending.has(k) && !started.has(k)) { t = pending.get(k)!; break; } }   // 欲しい物を全部始めてから、親を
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
	function give(k: string, t: HpxTile, p: HpxGroundPatch, prov = false): void {
		const old = ready.get(k); if (old) { bytes -= old.bytes; shownKey = ""; }   // 仮を本物で差し替える＝描き手は差し替えた番地を出す集合から外す（setGroundTile）＝出す集合を送り直す
		const b = p.hq.byteLength + p.ctl.byteLength + (p.tex?.byteLength ?? 0);
		renderer.set("groundTile", { key: k, patch: { origin: p.origin, hq: p.hq, hBase: p.hBase, hStep: p.hStep, geoN: p.geoN, ctl: p.ctl, ctlN: p.ctlN, skirt: p.skirt, tex: p.tex, texN: p.texN, skirtM, hf: p.hf, hfN: p.hfN, hfBase: p.hfBase, hfStep: p.hfStep, demOrder: p.demOrder, hfA: p.hfA, hfAN: p.hfAN, hfABase: p.hfABase, hfAStep: p.hfAStep } });
		ready.set(k, { key: k, order: t.order, npix: t.npix, bytes: b, tris: p.nTri, used: ++tick, prov, hq: p.hq, hBase: p.hBase, hStep: p.hStep, n: p.geoN, hMax: p.hMax }); bytes += b;
	}
	function drop(k: string): void { const it = ready.get(k); if (!it) return; ready.delete(k); bytes -= it.bytes; renderer.set("groundTile", { key: k, patch: null }); }
	function choose(): void {
		// 出し続ける物＝前に出していて、まだ出来ていない欲しいタイルに重なる物
		// 標高が無いと分かった番地（failed＝Infinity）は待たない＝前の物や祖先を出し続けない（いつまでも粗いまま・2026-12-04 実機で shown < want のまま）
		const missing = want.filter(w => !ready.has(keyOf(w)) && failed.get(keyOf(w)) !== Infinity);
		const keep = shown.filter(s => ready.has(s.key) && missing.some(m => overlaps(m, s)));
		const next = keep.slice(), fill = new Set<Item>();
		for (const w of want) { const it = ready.get(keyOf(w)); if (it && !keep.includes(it) && !keep.some(s => overlaps(s, it))) next.push(it); }
		// 何も出せない所（引いて新しく見えた所）は、出来ている祖先で埋める＝下げたアトラスの四角を見せない
		for (const w of missing) {
			if (next.some(s => overlaps(s, w))) continue;
			// 祖先と重なる物（その子孫）は外して祖先 1 枚に替える＝一時的に粗くなるが穴は開かない
			for (let d = 1; d <= w.order; d++) { const it = ready.get(`${w.order - d}/${Math.floor(w.npix / 4 ** d)}`); if (it) { for (let i = next.length - 1; i >= 0; i--) if (overlaps(next[i], it)) next.splice(i, 1); next.push(it); fill.add(it); break; } }
		}
		for (const it of next) it.used = ++tick;
		// 欲しいタイルを全部、穴なく覆っているか（自分か祖先が出ている・または 4 つの子がそれぞれ覆われている）＝描き手は標高アトラスの地形を描かずに済む
		const nk = new Set(next.map(i => i.key));
		let deepest = 0; for (const it of next) deepest = Math.max(deepest, it.order);
		const covered = (order: number, npix: number): boolean => {
			for (let d = 0; d <= order; d++) if (nk.has(`${order - d}/${Math.floor(npix / 4 ** d)}`)) return true;
			if (order >= deepest) return false;
			for (let k = 0; k < 4; k++) if (!covered(order + 1, npix * 4 + k)) return false;
			return true;
		};
		const full = want.length > 0 && want.every(w => covered(w.order, w.npix));
		const key = next.map(i => i.key).join(",") + (full ? "|full" : "");
		shown = next;
		// 下げたアトラスの地形は、出しているタイルの許す誤差より深く下げる：地面の三角形は許す誤差（Norder 6 で約 330 m）まで実際の地面より沈みうる＝
		// 30 m しか下げないと、平らで粗い板（極の氷）の沈んだ所からアトラスの地形が顔を出し、傾けた南極の手前や地平線に楔が出た（2026-12-04 実機）
		if (key !== shownKey) { shownKey = key; renderer.set("groundShow", next.length ? { keys: next.map(i => i.key), full, under: Math.min(underMax, Math.max(under, ...next.filter(i => !fill.has(i)).map(i => errorOf(i.order) + under))) } : null); requestDraw(); }
		// ただし下げる量は underMax（既定 400 m）まで：引いた視点の地平線の粗い段（Norder 3〜4 で 1.2〜2.4 km）や埋めた祖先に合わせると、
		// 低地のアトラスが海面より下に沈み、作り待ちの所が海の青になった（アルプス・2026-12-04 実機）
		// 捨てる：出していない物を古い順に（枚数・バイト）。欲しい物と先に作った物は捨てない＝祖先で埋めて隠した欲しい物を捨てて作り直す繰り返しになった（built が 1 万まで増えた）
		if (ready.size > cacheMax || bytes > cacheBytes) {
			const keepBack = new Set([...want, ...back].map(keyOf));
			const idle = [...ready.values()].filter(i => !next.includes(i) && !keepBack.has(i.key)).sort((a, b) => a.used - b.used);
			for (const it of idle) { if (ready.size <= cacheMax && bytes <= cacheBytes) break; drop(it.key); }
		}
	}
	function update(cam: CameraPose, W: number, H: number, lift: { groundR?: number; farR?: number } = {}): void {
		if (dead) return;
		if (!index) { indexP ??= dem.index().then(i => { index = i; changed = true; requestDraw(); }, () => { indexP = null; }); return; }
		const ck = `${cam.center[0]},${cam.center[1]},${cam.zoom},${cam.pitch || 0},${cam.bearing || 0},${W},${H},${(lift.groundR ?? 1).toFixed(7)},${(lift.farR ?? 1).toFixed(7)}`;
		if (ck === camKey && !changed) return;
		if (ck !== camKey) lastMove = performance.now();
		camKey = ck; changed = false;
		if (!(cam.zoom >= minZoom)) want = [];
		else {
			const split = new Set<number>();
			want = selectHpxLOD(cam, W, H, { maxTiles: 96, ...o.select, zOrder: GROUND_Z_ORDER, farLod: GROUND_FAR, minOrder: index.minOrder, maxOrder: Math.min(o.maxOrder ?? index.maxOrder, index.maxOrder) + extraOrders, sticky, splitOut: split, groundR: lift.groundR ?? 1, farR: lift.farR ?? lift.groundR ?? 1 });
			sticky = split;
			hpxSortFromCenter(want, [cam.center[0], cam.center[1]]);   // 作る順＝地図の中心から（2026-12-10 Kenji・基図と同じ）
		}
		back = [];
		const still = backWait <= 0 || performance.now() - lastMove >= backWait;
		if (!still && o.prefetchParents !== false && want.length) { if (backT) clearTimeout(backT); backT = setTimeout(() => { backT = null; if (!dead) { changed = true; requestDraw(); } }, backWait + 16); }   // 止まったら選び直す
		if (still && o.prefetchParents !== false && want.length) {
			// 1 段引いた視点で選ばれる物＝引いた時に欲しくなる物（広がる外側も含む）。親だけでは、引いて新しく見える所が作り待ちになった
			const seen = new Set(want.map(keyOf));
			const out = selectHpxLOD({ ...cam, zoom: cam.zoom - 1 }, W, H, { maxTiles: 96, ...o.select, farLod: GROUND_FAR, minOrder: index.minOrder, maxOrder: Math.min(o.maxOrder ?? index.maxOrder, index.maxOrder) + extraOrders, groundR: lift.groundR ?? 1, farR: lift.farR ?? lift.groundR ?? 1 });
			for (const p of out) { const k = keyOf(p); if (!seen.has(k)) { seen.add(k); back.push(p); } }
		}
		const now = performance.now(), wantKeys = new Set([...want, ...back].map(keyOf));
		for (const k of pending.keys()) if (!wantKeys.has(k) && !started.has(k)) pending.delete(k);   // まだ始めていない、要らなくなった物は並びから外す
		for (const w of [...want, ...back]) { const k = keyOf(w); if (!isReal(k) && !pending.has(k) && !((failed.get(k) ?? 0) > now)) pending.set(k, { order: w.order, npix: w.npix }); }
		// 仮の地面（coarseOrder）：欲しいタイルで、まだ何も無い物だけ。常駐の段の標高だけで作る＝取りに出ない＝すぐ出来る（本物の作りの枠は使わない）
		if (CO >= 0) for (const w of want) {
			const k = keyOf(w);
			if (w.order <= CO || ready.has(k) || provGoing.has(k) || (failed.get(k) ?? 0) > now) continue;
			provGoing.add(k);
			dem.patch(w.order, w.npix, errorOf(w.order), { maxOrder: Math.min(CO, o.maxOrder ?? CO), quick: true }).then(p => {
				if (dead || !p || ready.has(k) || !want.some(x => keyOf(x) === k)) return;   // 本物が先・もう要らない＝出さない
				give(k, w, p, true); changed = true; requestDraw();
			}, () => {}).finally(() => provGoing.delete(k));
		}
		// 要らなくなった仮は捨てる（控えに残すと、また欲しくなった時に本物を待たずに粗いまま出る）
		if (CO >= 0) { const wk = new Set(want.map(keyOf)); for (const [k, it] of ready) if (it.prov && !wk.has(k) && !shown.includes(it)) drop(k); }
		pump();
		choose();
	}
	// 注記・持ち上げの高さ＝描いている地面と同じ角の高さ（2026-12-19・旧＝経緯度の標高アトラスの近景を別に読んでいた＝同じ標高を 2 度読み・地面と食い違う）
	const xyf: HpxXYF = { face: 0, x: 0, y: 0 };
	let orders: number[] = [], ordersN = -1;
	function heightAt(lon: number, lat: number): number | null {
		if (!ready.size) return null;
		if (ordersN !== ready.size) { const os = new Set<number>(); for (const it of ready.values()) os.add(it.order); orders = [...os].sort((a, b) => b - a); ordersN = ready.size; }
		lonLatToXYF(lon, lat, xyf);
		for (const order of orders) {
			const m = 2 ** order, fx = xyf.x * m, fy = xyf.y * m, ix = Math.min(m - 1, Math.floor(fx)), iy = Math.min(m - 1, Math.floor(fy));
			const it = ready.get(`${order}/${nestOf(order, xyf.face, ix, iy)}`);
			if (!it) continue;
			const S = it.n - 1, u = Math.min(S, Math.max(0, (fx - ix) * S)), v = Math.min(S, Math.max(0, (fy - iy) * S)), i = Math.min(S - 1, Math.floor(u)), j = Math.min(S - 1, Math.floor(v)), a = u - i, c = v - j, r = j * it.n + i, q = it.hq;
			const h = (x: number): number => it.hBase + it.hStep * x;
			return (h(q[r]) * (1 - a) + h(q[r + 1]) * a) * (1 - c) + (h(q[r + it.n]) * (1 - a) + h(q[r + it.n + 1]) * a) * c;
		}
		return null;
	}
	return {
		update, heightAt,
		maxElev() { let m = 0; for (const it of shown) if (it.hMax > m) m = it.hMax; return m; },
		clear() { dead = true; if (backT) clearTimeout(backT); for (const k of [...ready.keys()]) drop(k); pending.clear(); shown = []; renderer.set("groundShow", null); },
		stats: () => ({ back: back.length, missing: want.filter(w => !ready.has(keyOf(w))).length, gaps: want.filter(w => !ready.has(keyOf(w)) && !shown.some(s => overlaps(s, w))).length, want: want.length, shown: shown.length, ready: ready.size, pending: pending.size, built, tris: shown.reduce((s, i) => s + i.tris, 0), bytes, lastMs, tiles: shown.map(i => [i.order, i.npix, i.tris]) }),
	};
}
