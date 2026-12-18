// 標高（DEM）の頼みに答える側（hpxground-remote.ts から分けた・2026-12-10）：worker の中で読み口を持ち、port に届く頼みに答える。
// worker を作る口（builtinWorkers）を引かない＝tile worker から読んでも vite が「循環 worker」と見ない（共通の worker・tileworker.ts の groundPort）
import { sharedHpxDem, type HpxDem, type HpxDemIndex, type HpxGroundPatch } from "./elevation/hpxdem.ts";
export { setSharedHpxDemBudget, setHpxDemPeers, hpxDemHome } from "./elevation/hpxdem.ts";   // tile worker の控えの予算（hpxdem を直に動的 import すると、束ね方で render worker の塊が付いて来て tile worker の onmessage を奪った・2026-12-15）
import { nestToLonLat } from "./healpix.ts";

/** hpxground.ts が読み手に求める口（読み手そのもの・この窓口のどちらも満たす） */
export type HpxGroundDem = Pick<HpxDem, "index" | "patch"> & Partial<Pick<HpxDem, "groundFirm">>;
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
export const HPX_REMOTE_CALLS = ["sample", "height", "finestOrder", "mercatorTile", "surfaceHeight", "surfaceHeights", "groundHeights", "groundFirm", "tile", "stats"] as const;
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
			// tile の 3 つ目の引数 "warm"＝控えに読むだけ（答えに配列を載せない・main の「DEM を先に」が使う＝1 枚 1 MB の写しを作って捨てない）
			const warm = m.method === "tile" && m.args[2] === "warm", args = warm ? m.args.slice(0, 2) : m.args;
			Promise.resolve().then(() => fn.apply(dem, args)).then(value => {
				if (warm) value = value ? true : null;
				else if (m.method === "tile" && value && (value as { h?: Float32Array }).h) value = { ...(value as object), h: (value as { h: Float32Array }).h.slice() };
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

/** 答えの配列（transfer の一覧）：地面の 1 枚・呼んだ口の答え（共通の列が答えを頼み手へ渡し直す時・2026-12-11） */
export function hpxGroundTransfer(r: HpxGroundResponse): ArrayBuffer[] {
	if (!r.ok) return [];
	if (r.patch) { const p = r.patch; return [p.pos.buffer, p.grad.buffer, p.uv?.buffer, p.skirt.buffer, p.idx.buffer, p.tex?.buffer].filter((b): b is ArrayBuffer => b instanceof ArrayBuffer); }
	return r.value !== undefined ? buffersOf(r.value) : [];
}
/** 頼みの場所（共通の列の並び＝地図の中心に近い順・2026-12-11）：経緯度と、その頼みが覆う広さ（度・半径の目安）。場所の無い頼み（目録・統計）は null＝すぐ出す */
export function hpxGroundWhere(m: HpxGroundRequest): { lon: number; lat: number; r: number } | null {
	const tileAt = (order: number, npix: number) => { const ll = nestToLonLat(order, npix); return { lon: ll[0], lat: ll[1], r: 41.5 / 2 ** order }; };
	if (m.type === "patch") return tileAt(m.order, m.npix);
	if (m.type !== "call") return null;
	const a = m.args as unknown[], n = (i: number) => Number(a[i]);
	const mid = (v: unknown): number => { const x = v as ArrayLike<number>; return x && x.length ? (Number(x[0]) + Number(x[x.length - 1])) / 2 : NaN; };
	let w: { lon: number; lat: number; r: number } | null = null;
	switch (m.method) {
		case "tile": case "surfaceHeights": case "groundHeights": case "groundFirm": w = tileAt(n(0), n(1)); break;
		case "height": case "surfaceHeight": case "finestOrder": w = { lon: n(0), lat: n(1), r: 0 }; break;
		case "sample": { const lo = a[0] as ArrayLike<number>, la = a[1] as ArrayLike<number>; w = { lon: mid(lo), lat: mid(la), r: lo && la && lo.length && la.length ? Math.max(Math.abs(Number(lo[lo.length - 1]) - Number(lo[0])), Math.abs(Number(la[la.length - 1]) - Number(la[0]))) / 2 : 0 }; break; }
		case "mercatorTile": { const z = n(0), x = n(1), y = n(2), k = 2 ** z, lon = (x + 0.5) / k * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / k))) * 180 / Math.PI; w = { lon, lat, r: 180 / k }; break; }
		default: return null;
	}
	return w && Number.isFinite(w.lon) && Number.isFinite(w.lat) ? w : null;
}
