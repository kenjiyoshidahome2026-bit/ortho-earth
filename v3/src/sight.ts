// 字の足元が、建物や山の後ろに在るか。描いた絵の奥行きと比べる（GPU）ので、答えは 1〜2 コマ遅れて届く。傾けて寄った時だけ働く。
import type { Eye } from "./camera.ts";
import { dot, len, along, sub } from "./math.ts";
import type { V3 } from "./math.ts";

/** 1 度に尋ねる数の上限（越えた分は、隠れていない物とする） */
export const MOST = 1024;
/** 手前に在る物の奥行きがこれより小さければ、隠れている。gap＝足元の周りの、数えない広さ（水平に m）：字の足元が載っている棟は、真上から見ると手前に在るが、隠す物ではない */
export function limitOf(eye: Eye, p: V3, z: number, gap: number): number {
	const v = sub(p, eye.pos),
		up = eye.ground,
		across = len(along(v, up, -dot(v, up))) / z; // 奥行き 1 m ごとに、水平に進む長さ
	return z - gap / Math.max(across, 1e-6);
}
export class Sight {
	/** 今の視点で調べるか（描く側が毎コマ決める） */
	on = false;
	private known = new Map<string, boolean>();
	private keys: string[] = [];
	private asks: number[] = [];
	private asked = new Set<string>();
	private out = false;
	private late = false;
	/** 字を描く前に：前のコマの問いを捨てる */
	begin(): void {
		this.keys = [];
		this.asks = [];
		this.asked.clear();
		if (!this.on && this.known.size) this.known.clear();
	}
	/** 隠れているか。s＝画面の点と奥行き・shown＝今見えている字（まだ分からない間、見えている物は残し、新しい物は待たせる） */
	hidden(key: string, eye: Eye, p: V3, s: V3, gap: number, shown: boolean): boolean {
		if (!this.on || s[0] < 0 || s[1] < 0 || s[0] >= eye.w || s[1] >= eye.h) return false;
		if (!this.asked.has(key)) {
			const limit = limitOf(eye, p, s[2], Math.max(gap, (4 * s[2]) / eye.focal));
			if (limit <= 0 || this.keys.length >= MOST) return false;
			this.asked.add(key);
			this.keys.push(key);
			this.asks.push(s[0] / eye.w, s[1] / eye.h, limit, 0);
		}
		return this.known.get(key) ?? !shown;
	}
	/** 前の問いの答えを待っていて、今は尋ねられない */
	get busy(): boolean {
		if (this.on && this.out) this.late = true;
		return this.out;
	}
	/** このコマの問いを送る。答えで何かが変わる（か、待つ間に別のコマを描いた）なら true */
	async send(test: (asks: Float32Array<ArrayBuffer>) => Promise<Uint32Array>): Promise<boolean> {
		const { keys } = this;
		if (!this.on || !keys.length) return false;
		this.out = true;
		this.late = false;
		try {
			const got = await test(new Float32Array(this.asks)),
				next = new Map(keys.map((k, i) => [k, !!got[i]]));
			if (!this.on) return false;
			const changed = keys.some((k) => this.known.get(k) !== next.get(k));
			this.known = next;
			return changed || this.late;
		} finally {
			this.out = false;
		}
	}
}
