// 公開のフィーチャーサービス（ArcGIS の FeatureServer・MapServer と OGC API – Features）。読むのは V2 と同じ geopbf/featureservice。
// 5 万件までは丸ごと。それより多ければ、見えている所の升だけを読み足す（引きすぎの間は読まない）。上限と升の決め方は V2 と同じ。
import { featureId } from "geopbf/featureservice";
import type { FeatureService } from "geopbf/featureservice";

export const WHOLE = 50000;
const MOST = 100000,
	CELLS = 48;
export type Box = [number, number, number, number];
export type Feat = Awaited<ReturnType<FeatureService["readAll"]>>["features"][number];
const lonOf = (x: number, z: number): number => (x / 2 ** z) * 360 - 180,
	latOf = (y: number, z: number): number => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
/** 範囲（西 > 東＝日付変更線をまたぐ）を覆う、段 z の升 */
export function cellsFor([w, s, e, n]: Box, z: number): [number, number, number][] {
	const N = 2 ** z,
		col = (lon: number) => Math.min(N - 1, Math.max(0, Math.floor(((lon + 180) / 360) * N))),
		row = (lat: number) =>
			Math.min(
				N - 1,
				Math.max(
					0,
					Math.floor((0.5 - Math.asinh(Math.tan((Math.min(85.05, Math.max(-85.05, lat)) * Math.PI) / 180)) / 2 / Math.PI) * N),
				),
			),
		out: [number, number, number][] = [];
	for (const [a, b] of w <= e
		? [[w, e]]
		: [
				[w, 180],
				[-180, e],
			])
		for (let x = col(a); x <= col(b); x++) for (let y = row(n); y <= row(s); y++) out.push([z, x, y]);
	return out;
}
/** 見えている所を追う。see を呼ぶたびに、足りない升だけを読む。前の see は止める */
export class Follower {
	private svc: Pick<FeatureService, "count" | "countIn" | "readAll" | "idField">;
	private most: number;
	private stop = new AbortController();
	private cells = new Map<string, string[]>();
	private held = new Map<string, { f: Feat; n: number }>();
	private anon = 0;
	constructor(svc: Follower["svc"], most = MOST) {
		this.svc = svc;
		this.most = most;
	}
	get features(): Feat[] {
		return [...this.held.values()].map((h) => h.f);
	}
	/** "far"＝多すぎる（寄れば読む）・"same"＝足す物が無い・"new"＝増えた・null＝次の see に替わられた */
	async see(box: Box | null, zoom: number): Promise<"far" | "same" | "new" | null> {
		this.stop.abort();
		const { signal } = (this.stop = new AbortController());
		if (!box) return "far";
		try {
			const n = await this.svc.countIn(box, { signal }).catch((e) => {
				signal.throwIfAborted();
				console.warn(e);
				return null;
			});
			signal.throwIfAborted();
			if (n !== null && n > this.most) return "far";
			let z = Math.max(2, Math.min(16, Math.floor(zoom) - 1)),
				want = cellsFor(box, z);
			while (want.length > CELLS && z > 2) want = cellsFor(box, --z);
			const keys = new Set(want.map(String)),
				todo = want.filter((c) => !this.cells.has(String(c)));
			for (const k of keys) {
				const c = this.cells.get(k);
				if (c) {
					this.cells.delete(k);
					this.cells.set(k, c);
				}
			}
			if (!todo.length) return "same";
			let i = 0,
				lost: unknown;
			const one = async (): Promise<void> => {
				while (i < todo.length) {
					const c = todo[i++],
						[z, x, y] = c;
					try {
						const l = await this.svc.readAll({
							bbox: [lonOf(x, z), latOf(y + 1, z), lonOf(x + 1, z), latOf(y, z)],
							max: this.most,
							signal,
						});
						signal.throwIfAborted();
						this.put(String(c), l.features);
					} catch (e) {
						signal.throwIfAborted();
						lost ??= e;
					}
				}
			};
			await Promise.all([one(), one()]);
			for (const [k, ids] of this.cells) {
				if (this.held.size <= this.most) break;
				if (!keys.has(k)) this.drop(k, ids);
			}
			if (lost && todo.every((c) => !this.cells.has(String(c)))) throw lost;
			return "new";
		} catch (e) {
			if (signal.aborted) return null;
			throw e;
		}
	}
	private put(key: string, l: Feat[]): void {
		this.cells.set(
			key,
			l.map((f) => {
				const id = String(featureId(this.svc, f) ?? `?${this.anon++}`),
					h = this.held.get(id);
				if (h) h.n++;
				else this.held.set(id, { f, n: 1 });
				return id;
			}),
		);
	}
	private drop(key: string, ids: string[]): void {
		for (const id of ids) {
			const h = this.held.get(id);
			if (h && !--h.n) this.held.delete(id);
		}
		this.cells.delete(key);
	}
}
