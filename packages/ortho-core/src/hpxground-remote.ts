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
export type HpxGroundRequest =
	| { type: "init"; url: string; lowMem?: boolean }
	| { type: "index"; id: number }
	| { type: "patch"; id: number; order: number; npix: number; maxError: number; maxOrder?: number | null; skirt?: boolean };
export type HpxGroundResponse = { id: number; ok: true; index?: HpxDemIndex; patch?: HpxGroundPatch | null } | { id: number; ok: false; error: string };
/** worker の形（試験は偽物を渡す） */
export interface HpxGroundWorkerLike { postMessage(m: HpxGroundRequest): void; onmessage: ((e: { data: HpxGroundResponse }) => void) | null; onerror?: ((e: unknown) => void) | null; terminate?(): void }

/** worker の中：届いた頼みに答える。post＝答えを返す口（配列は transfer）。demOf＝読み手を作る（試験が差し替える） */
export function serveHpxGround(post: (m: HpxGroundResponse, transfer: ArrayBuffer[]) => void, demOf: (url: string, lowMem: boolean) => HpxGroundDem = (url, lowMem) => sharedHpxDem(url, { lowMem })): (m: HpxGroundRequest) => void {
	let dem: HpxGroundDem | null = null;
	return m => {
		if (m.type === "init") { dem = demOf(m.url, !!m.lowMem); return; }
		const id = m.id, fail = (e: unknown): void => post({ id, ok: false, error: String((e as Error)?.message ?? e) }, []);
		if (!dem) { fail("not initialized"); return; }
		if (m.type === "index") { dem.index().then(index => post({ id, ok: true, index }, []), fail); return; }
		dem.patch(m.order, m.npix, m.maxError, { maxOrder: m.maxOrder ?? null, ...(m.skirt === false ? { skirt: false } : {}) }).then(p => {
			if (!p) { post({ id, ok: true, patch: null }, []); return; }
			post({ id, ok: true, patch: p }, [p.pos.buffer as ArrayBuffer, p.grad.buffer as ArrayBuffer, p.skirt.buffer as ArrayBuffer, p.idx.buffer as ArrayBuffer]);
		}, fail);
	};
}

export interface HpxGroundRemote extends HpxGroundDem { /** worker を止める（待っている頼みは失敗で返す） */ dispose(): void; readonly workers: number }
/** 描画のスレッドの窓口。spawn＝worker を 1 本作る（作れなければ null＝呼び手は同じスレッドの読み手へ戻す）。workers＝本数（既定 2） */
export function remoteHpxGroundDem(spawn: () => HpxGroundWorkerLike | null, url: string, o: { lowMem?: boolean; workers?: number } = {}): HpxGroundRemote | null {
	interface Lane { w: HpxGroundWorkerLike; busy: number }
	const lanes: Lane[] = [], wait = new Map<number, { resolve: (r: HpxGroundResponse & { ok: true }) => void; reject: (e: Error) => void; lane: Lane }>();
	let seq = 0, dead = false;
	const failLane = (lane: Lane, why: string): void => { for (const [id, p] of wait) if (p.lane === lane) { wait.delete(id); lane.busy--; p.reject(new Error(why)); } };
	for (let i = 0; i < Math.max(1, o.workers ?? 2); i++) {
		let w: HpxGroundWorkerLike | null = null;
		try { w = spawn(); } catch { w = null; }
		if (!w) break;
		const lane: Lane = { w, busy: 0 };
		w.onmessage = e => { const r = e.data, p = wait.get(r.id); if (!p) return; wait.delete(r.id); lane.busy--; if (r.ok) p.resolve(r); else p.reject(new Error(r.error)); };
		w.onerror = () => failLane(lane, "ground worker error");
		w.postMessage({ type: "init", url, lowMem: !!o.lowMem });
		lanes.push(lane);
	}
	if (!lanes.length) return null;
	const ask = (m: { type: "index" } | Omit<Extract<HpxGroundRequest, { type: "patch" }>, "id">): Promise<HpxGroundResponse & { ok: true }> => new Promise((resolve, reject) => {
		if (dead) { reject(new Error("disposed")); return; }
		let lane = lanes[0]; for (const l of lanes) if (l.busy < lane.busy) lane = l;   // 手の空いた方へ
		const id = ++seq; lane.busy++; wait.set(id, { resolve, reject, lane });
		lane.w.postMessage({ ...m, id } as HpxGroundRequest);
	});
	let indexP: Promise<HpxDemIndex> | null = null;
	return {
		workers: lanes.length,
		index: () => indexP ??= ask({ type: "index" }).then(r => r.index!, e => { indexP = null; throw e; }),
		patch: (order, npix, maxError, opts = {}) => ask({ type: "patch", order, npix, maxError, maxOrder: opts.maxOrder ?? null, ...(opts.skirt === false ? { skirt: false } : {}) }).then(r => r.patch ?? null),
		dispose() { dead = true; for (const l of lanes) { failLane(l, "disposed"); try { l.w.terminate?.(); } catch { /* 止まっている */ } } lanes.length = 0; },
	};
}
/** 役割 "ortho:ground" の worker を 1 本作る（ホストの工場 → 無ければ組み込み）。作れない環境は null */
export function spawnHpxGroundWorker(): HpxGroundWorkerLike | null {
	try { return spawnWorker("ortho:ground", () => builtinWorker("ortho:ground")) as unknown as HpxGroundWorkerLike | null; } catch { return null; }
}
