// タイル単位の地面（hpxground.ts）の「作る」を別の worker へ出す（2026-12-02・docs/design/healpix.md §8）。
// 地面 1 枚を作る仕事（標高タイルの復号 → 誤差のピラミッド → RTIN → 頂点の位置と勾配）は 1 枚あたり数〜数十 ms＝描画と同じスレッドだと、寄せた時にコマが落ちる。
// ここは 2 つの端：
//   ・serveHpxGround（worker の中）＝読み手（sharedHpxDem）を持ち、頼まれた番地の patch を作って、配列ごと返す（transfer）
//   ・remoteHpxGroundDem（描画のスレッド）＝hpxground.ts が使う読み手の形（index・patch）をした窓口。worker を数本持ち、手の空いた方へ頼む
// 描画のスレッドは標高タイルを復号しない・三角形も作らない＝届いた配列を GPU に上げるだけ。
import { spawnWorker } from "./workerFactory.ts";
import { builtinWorker } from "./builtinWorkers.ts";
import { sharedHpxDem, type HpxDem, type HpxDemIndex, type HpxGroundPatch } from "./elevation/hpxdem.ts";

/** hpxground.ts が読み手に求める口（読み手そのもの・この窓口のどちらも満たす） */
export type HpxGroundDem = Pick<HpxDem, "index" | "patch">;
/** worker の中の読み手：地面の口に加えて、call で呼ばれる口（在る物だけ） */
export type HpxServedDem = HpxGroundDem & Partial<Pick<HpxDem, HpxRemoteCall>>;
export type HpxGroundRequest =
	| { type: "init"; url: string; lowMem?: boolean; /** この worker の控えの予算（バイト）＝呼び手が本数で割った分 */ cacheBytes?: number }
	| { type: "index"; id: number }
	| { type: "patch"; id: number; order: number; npix: number; maxError: number; maxOrder?: number | null; skirt?: boolean }
	/** 読み手の口をそのまま呼ぶ（地形の標高アトラスの標本化・1 点の標高・陰影の材料など。HPX_REMOTE_CALLS に在る名だけ） */
	| { type: "call"; id: number; method: HpxRemoteCall; args: unknown[] }
	/** 別のスレッド（頁の main）への口を足す＝その port に届く頼みにも、この worker の同じ読み口・同じ控えで答える（2026-12-02・陰影の材料を main から出す） */
	| { type: "port"; port: MessagePort };
/** worker 越しに呼べる読み手の口（答えが structured clone できる物だけ） */
export const HPX_REMOTE_CALLS = ["sample", "height", "finestOrder", "mercatorTile", "surfaceHeight", "surfaceHeights", "tile", "stats"] as const;
export type HpxRemoteCall = typeof HPX_REMOTE_CALLS[number];
export type HpxGroundResponse = { id: number; ok: true; index?: HpxDemIndex; patch?: HpxGroundPatch | null; value?: unknown } | { id: number; ok: false; error: string };
/** worker の形（試験は偽物を渡す） */
export interface HpxGroundWorkerLike { postMessage(m: HpxGroundRequest, transfer?: Transferable[]): void; onmessage: ((e: { data: HpxGroundResponse }) => void) | null; onerror?: ((e: unknown) => void) | null; terminate?(): void }

/** worker の中：届いた頼みに答える。post＝答えを返す口（配列は transfer）。demOf＝読み手を作る（試験が差し替える） */
export function serveHpxGround(post: (m: HpxGroundResponse, transfer: ArrayBuffer[]) => void, demOf: (url: string, lowMem: boolean, cacheBytes?: number) => HpxServedDem = (url, lowMem, cacheBytes) => sharedHpxDem(url, { lowMem, ...(cacheBytes ? { cacheBytes } : {}) })): (m: HpxGroundRequest) => void {
	let dem: HpxServedDem | null = null;
	return m => {
		if (m.type === "init") { dem = demOf(m.url, !!m.lowMem, m.cacheBytes); return; }
		if (m.type === "port") return;   // 口を足すのは worker の入口（serveHpxGroundPort）の仕事
		const id = m.id, fail = (e: unknown): void => post({ id, ok: false, error: String((e as Error)?.message ?? e) }, []);
		if (!dem) { fail("not initialized"); return; }
		if (m.type === "index") { dem.index().then(index => post({ id, ok: true, index }, []), fail); return; }
		if (m.type === "call") {
			const fn = HPX_REMOTE_CALLS.includes(m.method) ? (dem as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>)[m.method] : undefined;
			if (typeof fn !== "function") { fail(`unknown call "${m.method}"`); return; }
			// 答えの配列（標本の Float32Array など）は transfer＝写しを作らない。控えに持っている配列（tile の h）は渡すと控えが壊れる＝写して渡す
			Promise.resolve().then(() => fn.apply(dem, m.args)).then(value => {
				if (m.method === "tile" && value && (value as { h?: Float32Array }).h) value = { ...(value as object), h: (value as { h: Float32Array }).h.slice() };
				post({ id, ok: true, value }, buffersOf(value));
			}, fail);
			return;
		}
		dem.patch(m.order, m.npix, m.maxError, { maxOrder: m.maxOrder ?? null, ...(m.skirt === false ? { skirt: false } : {}) }).then(p => {
			if (!p) { post({ id, ok: true, patch: null }, []); return; }
			post({ id, ok: true, patch: p }, [p.pos.buffer, p.grad.buffer, p.uv?.buffer, p.skirt.buffer, p.idx.buffer, p.tex?.buffer].filter((b): b is ArrayBuffer => b instanceof ArrayBuffer));
		}, fail);
	};
}

/** port に届く頼みに、このスレッドの読み口で答える（ground worker の中・worker を作れない時は描画のスレッド） */
export function serveHpxGroundPort(port: MessagePort): void {
	const serve = serveHpxGround((m, transfer) => port.postMessage(m, transfer));
	port.onmessage = (e: MessageEvent<HpxGroundRequest>) => { if (e.data.type === "port") serveHpxGroundPort(e.data.port); else serve(e.data); };   // 足された口（頁の main から）も同じ読み口で
}
/** MessagePort を worker の形に（頁の main が、描画の worker 越しに ground worker へ頼む口・remoteHpxGroundDem の spawn に渡す） */
export function hpxGroundPortLike(port: MessagePort): HpxGroundWorkerLike {
	return { postMessage: (m, t) => port.postMessage(m, t ?? []), set onmessage(f) { port.onmessage = f as ((e: MessageEvent) => void) | null; }, get onmessage() { return port.onmessage as HpxGroundWorkerLike["onmessage"]; }, terminate: () => port.close() };
}

/** 答えの中の配列の ArrayBuffer（直下と、直下の物の欄まで）＝transfer の一覧 */
function buffersOf(v: unknown): ArrayBuffer[] {
	const out: ArrayBuffer[] = [], add = (x: unknown): void => { if (ArrayBuffer.isView(x) && x.buffer instanceof ArrayBuffer && !out.includes(x.buffer)) out.push(x.buffer); };
	add(v);
	if (v && typeof v === "object" && !ArrayBuffer.isView(v)) for (const x of Object.values(v as object)) add(x);
	return out;
}

export interface HpxGroundRemote extends HpxGroundDem {
	/** 読み手の口を worker で呼ぶ（HPX_REMOTE_CALLS）。AbortSignal は渡せない＝呼び手が外す */
	call<T = unknown>(method: HpxRemoteCall, args: unknown[]): Promise<T>;
	/** 別のスレッドへの口（port）を worker に足す（順に回して振り分ける）＝そのスレッドも同じ worker・同じ控えを使う */ attach(port: MessagePort): void; /** worker を止める（待っている頼みは失敗で返す） */ dispose(): void; readonly workers: number }
/** 描画のスレッドの窓口。spawn＝worker を 1 本作る（作れなければ null＝呼び手は同じスレッドの読み手へ戻す）。workers＝本数（既定 2） */
/** 控えの予算（cacheBytes）は全 worker の合計＝1 本あたりは本数で割る（既定 192 MB・低メモリ 64 MB。2026-12-03：前は 1 本ごとに 192 MB＝2 本で同じタイルを 2 重に持っていた）。
 *  地面の 1 枚（patch）は番地で worker を決める＝近い番地は同じ worker の同じ控えに当たる（2 本で同じ標高タイルを 2 度復号しない） */
/** load＝共通の worker の混み具合（2026-12-10・Kenji「DEM も共通の worker で」）：worker ごとの抱えている仕事の数。基図の組み立て（pipeline の hpxBuild）と
 *  ほかの窓口と分け合う（SharedArrayBuffer なら全スレッドの合計・無ければこの窓口の分だけ）。lane i ＝ load[i]。
 *  番地で決まる worker が最も空いた worker より spill 件より多く抱えていれば、空いた方へ回す（控えの当たりより待たないことを優先・既定 1） */
export function remoteHpxGroundDem(spawn: (i: number) => HpxGroundWorkerLike | null, url: string, o: { lowMem?: boolean; workers?: number; cacheBytes?: number; load?: Int32Array | null; spill?: number } = {}): HpxGroundRemote | null {
	interface Lane { w: HpxGroundWorkerLike; busy: number; li: number }
	const load = o.load ?? null, shared = !!load && typeof SharedArrayBuffer !== "undefined" && load.buffer instanceof SharedArrayBuffer, spill = o.spill ?? 1;
	const loadOf = (l: Lane): number => load && l.li < load.length ? (shared ? Atomics.load(load, l.li) : load[l.li]) : l.busy;
	const bump = (l: Lane, d: number): void => { l.busy += d; if (load && l.li < load.length) { if (shared) Atomics.add(load, l.li, d); else load[l.li] += d; } };
	const lanes: Lane[] = [], wait = new Map<number, { resolve: (r: HpxGroundResponse & { ok: true }) => void; reject: (e: Error) => void; lane: Lane }>();
	let seq = 0, dead = false, rr = 0;
	const failLane = (lane: Lane, why: string): void => { for (const [id, p] of wait) if (p.lane === lane) { wait.delete(id); bump(lane, -1); p.reject(new Error(why)); } };
	const nW = Math.max(1, o.workers ?? 2), laneBytes = Math.round((o.cacheBytes ?? (o.lowMem ? 64 : 192) * 1048576) / nW);
	for (let i = 0; i < nW; i++) {
		let w: HpxGroundWorkerLike | null = null;
		try { w = spawn(i); } catch { w = null; }
		if (!w) break;
		const lane: Lane = { w, busy: 0, li: i };
		w.onmessage = e => { const r = e.data, p = wait.get(r.id); if (!p) return; wait.delete(r.id); bump(lane, -1); if (r.ok) p.resolve(r); else p.reject(new Error(r.error)); };
		w.onerror = () => failLane(lane, "ground worker error");
		w.postMessage({ type: "init", url, lowMem: !!o.lowMem, cacheBytes: laneBytes });
		lanes.push(lane);
	}
	if (!lanes.length) return null;
	const ask = (m: { type: "index" } | Omit<Extract<HpxGroundRequest, { type: "patch" }>, "id"> | Omit<Extract<HpxGroundRequest, { type: "call" }>, "id">, shard: number | null = null): Promise<HpxGroundResponse & { ok: true }> => new Promise((resolve, reject) => {
		if (dead) { reject(new Error("disposed")); return; }
		let lane = lanes[0], low = lanes[0];
		for (const l of lanes) if (loadOf(l) < loadOf(low)) low = l;   // いちばん手の空いた worker
		if (shard != null && lanes.length > 1) { lane = lanes[shard % lanes.length]; if (loadOf(lane) > loadOf(low) + spill) lane = low; }   // 番地で決める（同じ控え）・塞がっていれば空いた方へ
		else lane = low;
		const id = ++seq; bump(lane, 1); wait.set(id, { resolve, reject, lane });
		lane.w.postMessage({ ...m, id } as HpxGroundRequest);
	});
	let indexP: Promise<HpxDemIndex> | null = null;
	return {
		workers: lanes.length,
		index: () => indexP ??= ask({ type: "index" }).then(r => r.index!, e => { indexP = null; throw e; }),
		patch: (order, npix, maxError, opts = {}) => ask({ type: "patch", order, npix, maxError, maxOrder: opts.maxOrder ?? null, ...(opts.skirt === false ? { skirt: false } : {}) }, hpxShard(order, npix)).then(r => r.patch ?? null),
		call: <T>(method: HpxRemoteCall, args: unknown[]) => ask({ type: "call", method, args }).then(r => r.value as T),
		attach(port) { const l = lanes[rr++ % lanes.length]; l.w.postMessage({ type: "port", port }, [port]); },
		dispose() { dead = true; for (const l of lanes) { failLane(l, "disposed"); try { l.w.terminate?.(); } catch { /* 止まっている */ } } lanes.length = 0; },
	};
}
/** 地面の 1 枚を受け持つ worker の決め方：3 段上の祖先の番地（64 枚の兄弟と、その中の親子が同じ worker の控えに当たる）。粗い段は祖先が無い＝そのまま */
export const hpxShard = (order: number, npix: number): number => Math.floor(npix / 4 ** Math.min(order, 3));
/** 役割 "ortho:ground" の worker を 1 本作る（ホストの工場 → 無ければ組み込み）。作れない環境は null */
export function spawnHpxGroundWorker(): HpxGroundWorkerLike | null {
	try { return spawnWorker("ortho:ground", () => builtinWorker("ortho:ground")) as unknown as HpxGroundWorkerLike | null; } catch { return null; }
}

/** 窓口を、読み手（HpxDem）の形にする＝地形の標高アトラス（hpxdem-src.ts の cell）・1 点の標高・地面が、同じ worker の同じ控えを使う。
 *  その場で答える口は持たない：tileSync＝undefined（まだ無い）・heightSync＝NaN（まだ無い）＝呼び手は待つ口（tile・height）へ回る。mesh は運ばない（使う所が無い） */
export function hpxDemOfRemote(r: HpxGroundRemote): HpxDem & { readonly remote: HpxGroundRemote } {
	const noSignal = <T extends { signal?: unknown } | undefined>(o: T): T => { if (!o || !("signal" in o)) return o; const c = { ...o }; delete c.signal; return c; };
	let last = { tiles: 0, fetched: 0, missing: 0, failed: 0, bytesIn: 0, cacheBytes: 0 };
	return {
		remote: r,
		index: () => r.index(), patch: (order, npix, maxError, opts) => r.patch(order, npix, maxError, opts),
		tile: (order, npix) => r.call("tile", [order, npix]),
		tileSync: () => undefined,
		finestOrder: (lon, lat, maxOrder = null) => r.call("finestOrder", [lon, lat, maxOrder]),
		sample: (lons, lats, opts) => r.call("sample", [lons, lats, noSignal(opts)]),
		height: (lon, lat, maxOrder = null) => r.call("height", [lon, lat, maxOrder]),
		heightSync: () => NaN,
		mercatorTile: (z, x, y, n) => r.call("mercatorTile", [z, x, y, n]),
		mesh: () => Promise.reject(new Error("hpx-dem: mesh is not available through the worker")),
		surfaceHeight: (lon, lat, maxError, opts) => r.call("surfaceHeight", [lon, lat, maxError, opts]),
		surfaceHeights: (order, npix, lons, lats, maxError, opts) => r.call("surfaceHeights", [order, npix, lons, lats, maxError, opts]),
		stats: () => { r.call<typeof last>("stats", []).then(s => { last = s; }, () => {}); return last; },   // 1 つ前に聞いた値（計器用）
		clear: () => {},
	};
}
