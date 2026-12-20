// 地面アトラスの窓ごとの「中身の印」（2026-12-20）：地面のタイルが 1 枚入れ替わる・基図のタイルが 1 枚届くたびに窓を 4 枚とも焼き直していた
// （M1・アルプス 60° で 1 秒 18 回・1 回 13 ms）。窓に掛かる物だけから印を作り、変わらない窓は前の絵を使う。
// 印は「前の絵と同じ絵になる」時だけ同じでなければならない＝塗りは焼く順も入れる・頂点は索引の置き場（offsets）と、そこへ最後に書いた番号で見分ける。

/** 塗りの束 1 つ（renderer.ts の MDLayer の、印に要る分） */
export interface SigFill { li: number; q: boolean; pt: number; counts: ArrayLike<number>; offsets?: ArrayLike<number>; bbs?: ArrayLike<number> | null }

/** 索引のプールのどこへ、いつ書いたか（64 個の升ごと）。タイルの塊は丸ごと書かれる＝束の先頭の升だけ見ればよい。升を分け合う隣の塊の書込は余分な焼き直しになるだけ */
export function createUploadMap(): { mark(base: number, n: number): void; at(first: number): number } {
	let a = new Uint32Array(1 << 12), seq = 0;
	return {
		mark(base, n) {
			if (!(n > 0)) return;
			const lo = base >>> 6, hi = (base + n - 1) >>> 6;
			if (hi >= a.length) { const b = new Uint32Array(Math.max(hi + 1, a.length * 2)); b.set(a); a = b; }
			a.fill(++seq, lo, hi + 1);
		},
		at: first => a[first >>> 6] || 0,
	};
}

/** 外接 bb（シーンの原点からの度・先頭 o）が窓 win＝[西, 南, 幅, 高さ] に掛かるか。塗りは ±360° の写しも焼く */
export function fillHits(bb: ArrayLike<number>, o: number, org: ArrayLike<number>, win: ArrayLike<number>, shifts: readonly number[]): boolean {
	const e = 1e-3, y0 = org[1] - win[1];
	if (y0 + bb[o + 3] < -e || y0 + bb[o + 1] > win[3] + e) return false;
	for (const s of shifts) { const x = org[0] + s - win[0]; if (x + bb[o + 2] >= -e && x + bb[o] <= win[2] + e) return true; }
	return false;
}

/** 窓に掛かる塗りの印。use＝その束を焼くか（null＝焼かない・0/1＝ゲート）。gate1＝海の代用塗り（標高で捨てる＝絵が標高にも依る）が掛かる。
 *  外接の無い束があれば null＝印を作れない（呼び手は焼き直す） */
export function fillSig(layers: readonly SigFill[], org: ArrayLike<number>, win: ArrayLike<number>, shifts: readonly number[], use: (f: SigFill) => 0 | 1 | null, ups: { at(first: number): number }): { sig: string; gate1: boolean; n: number; items: GndItem[] } | null {
	const items: GndItem[] = [];
	let a = 0x811c9dc5, b = 0x9e3779b9, n = 0, gate1 = false;
	const mix = (v: number): void => { a = Math.imul(a ^ v, 16777619); a ^= a >>> 13; b = Math.imul(b ^ v, 2654435761); b ^= b >>> 15; };
	for (const f of layers) {
		const g = use(f); if (g === null) continue;
		if (!f.bbs || !f.offsets) return null;
		const tag = f.li * 8 + (f.q ? 4 : 0) + f.pt;
		for (let j = 0; j < f.counts.length; j++) {
			if (!fillHits(f.bbs, j * 4, org, win, shifts)) continue;
			const at = f.offsets[j] >>> 2;
			mix(tag); mix(at); mix(f.counts[j]); mix(ups.at(at)); n++;
			items.push({ k: `${tag}:${at}:${f.counts[j]}:${ups.at(at)}`, b: [org[0] + f.bbs[j * 4] - win[0], org[1] + f.bbs[j * 4 + 1] - win[1], org[0] + f.bbs[j * 4 + 2] - win[0], org[1] + f.bbs[j * 4 + 3] - win[1]] });
			if (g === 1) gate1 = true;
		}
	}
	return { sig: `${n}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`, gate1, n, items };
}

/** 窓に描いた物 1 つ：k＝中身の見分け・b＝窓の南西隅からの度 [西, 南, 東, 北] */
export interface GndItem { k: string; b: number[] }

/** 前に描いた列と今の列の違いが及ぶ範囲。消えた物・増えた物の範囲に、両方に在って順が入れ替わった区間の物の範囲を足す（重なりの順が変わる） */
export function diffItems(prev: readonly GndItem[], next: readonly GndItem[], ordered: boolean): number[][] {
	const P = new Map<string, number>(), N = new Map<string, number>(), out: number[][] = [];
	for (const i of prev) P.set(i.k, (P.get(i.k) || 0) + 1);
	for (const i of next) N.set(i.k, (N.get(i.k) || 0) + 1);
	const same = (i: GndItem): boolean => P.get(i.k) === N.get(i.k);
	const a = prev.filter(i => same(i) || (out.push(i.b), false)), b = next.filter(i => same(i) || (out.push(i.b), false));
	if (ordered) {
		let lo = 0, hi = a.length; while (lo < hi && a[lo].k === b[lo].k) lo++;
		while (hi > lo && a[hi - 1].k === b[hi - 1].k) hi--;
		for (let i = lo; i < hi; i++) out.push(a[i].b);
	}
	return out;
}

/** 範囲（窓の南西隅からの度）→ 焼き直す画素の矩形 [x, y, 幅, 高さ]（上が北・余白 pad・最大 max 個）。近い物はまとめる。null＝面積が窓の lim を超える＝丸ごと焼く */
export function dirtyRects(boxes: readonly number[][], win: ArrayLike<number>, size: number, pad = 4, max = 4, lim = 0.4): number[][] | null {
	const R: number[][] = [], sx = size / win[2], sy = size / win[3], area = (r: number[]): number => (r[2] - r[0]) * (r[3] - r[1]);
	const join = (a: number[], b: number[]): number[] => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
	for (const b of boxes) {
		const r = [Math.max(0, Math.floor(b[0] * sx) - pad), Math.max(0, Math.floor(size - b[3] * sy) - pad), Math.min(size, Math.ceil(b[2] * sx) + pad), Math.min(size, Math.ceil(size - b[1] * sy) + pad)];
		if (r[2] <= r[0] || r[3] <= r[1]) continue;
		let at = -1, add = Infinity;
		for (let i = 0; i < R.length; i++) { const d = area(join(R[i], r)) - area(R[i]); if (d < add) { add = d; at = i; } }
		if (at >= 0 && (R.length >= max || add <= area(r) * 1.2)) R[at] = join(R[at], r); else R.push(r);
	}
	let sum = 0; for (const r of R) sum += area(r);
	return sum > size * size * lim ? null : R.map(r => [r[0], r[1], r[2] - r[0], r[3] - r[1]]);
}
/** 1 段下のミップで、矩形の画素が効く範囲（2×2 の平均＝はみ出さない） */
export const mipRect = (r: readonly number[], size: number): number[] => { const x = r[0] >> 1, y = r[1] >> 1; return [x, y, Math.min(size, (r[0] + r[2] + 1) >> 1) - x, Math.min(size, (r[1] + r[3] + 1) >> 1) - y]; };
