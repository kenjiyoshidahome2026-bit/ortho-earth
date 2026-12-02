// 陰影・段彩の絵づくりを worker（relief-worker.ts）へ頼む口（2026-12-03）。main が持ち、hillshade.ts／colorrelief.ts のプロバイダへ bake として渡す。
// worker は最初の 1 枚で起こす（論理コアが 4 より多ければ 2 本・順番に配る）。worker が起きない・落ちた時は reject＝呼び手がその場（メインスレッド）で作る。
import type { ShadeInput, ReliefRamp } from "./relief-pure.ts";

/** 1 枚の頼み。shade＝EqualTiles の番地（z, x, y）の陰影（zEq＝同じ実寸のメルカトルの z）・relief＝段彩 */
export type ReliefJob = { kind: "shade"; z: number; x: number; y: number; n: number; zEq: number; p: ShadeInput["p"] } | { kind: "relief"; n: number; ramp: ReliefRamp };
/** h は写しを転送する（在庫の配列はそのまま残る） */
export type ReliefBake = (job: ReliefJob, h: Float32Array) => Promise<ImageBitmap | null>;

export function createReliefBake(spawn: (role: string) => Worker, count = (globalThis.navigator?.hardwareConcurrency || 4) > 4 ? 2 : 1): ReliefBake & { close(): void } {
	const ws: Worker[] = [], wait = new Map<number, { res: (b: ImageBitmap | null) => void; rej: (e: Error) => void; w: Worker }>();
	let seq = 0, dead = false, turn = 0;
	const fail = (w: Worker, why: string) => { dead = true; for (const [id, q] of wait) if (q.w === w) { wait.delete(id); q.rej(new Error(why)); } };
	const start = (): Worker => {
		const w = spawn("relief");
		w.onmessage = e => { const { id, bitmap, error } = e.data as { id: number; bitmap: ImageBitmap | null; error?: string }, q = wait.get(id); if (!q) { bitmap?.close?.(); return; } wait.delete(id); if (error) q.rej(new Error(error)); else q.res(bitmap); };
		w.onerror = ev => fail(w, `relief worker: ${(ev as ErrorEvent).message || "error"}`);
		return w;
	};
	const bake = ((job, h) => new Promise<ImageBitmap | null>((res, rej) => {
		if (dead) { rej(new Error("relief worker is down")); return; }
		try {
			if (ws.length < count) ws.push(start());
			const w = ws[turn++ % ws.length], id = ++seq, hc = h.slice();
			wait.set(id, { res, rej, w });
			w.postMessage({ ...job, id, h: hc }, [hc.buffer]);
		} catch (err) { dead = true; rej(err as Error); }
	})) as ReliefBake & { close(): void };
	bake.close = () => { for (const w of ws) w.terminate(); ws.length = 0; for (const q of wait.values()) q.rej(new Error("closed")); wait.clear(); dead = true; };
	return bake;
}
