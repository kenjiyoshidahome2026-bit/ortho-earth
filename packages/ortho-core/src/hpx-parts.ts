// 面を小分けにした束（parts）を読む口（2026-12-26・SPEC 6・7 節の parts と同じ形）。
// Kenji 2026-12-26「HF はそのままでいい。R2 に置いたら高速に動かしたい」：
//   R2 を独自ドメインで直に配ると、Cloudflare のキャッシュは 1 ファイル 512 MB まで（Free）＝数 GB の面は部分読みでも拠点に置かれず、毎回 R2 本体まで行く
//   （東京 z15.5 で Worker 経由 4.2 秒 → R2 直 7.5 秒）。面を Norder P の升ごとの PMTiles（それぞれ 512 MB 未満）に分ければ、ファイルごと拠点に置ける。
//   HF の束は面ごとのまま（parts を持たない）＝この口は目録に parts がある時だけ働く。
// 目録：parts: { order: P, minOrder: M, files: [{ face, ix, iy, file, bytes? }] }
//   段 z ≥ M のタイルは、(ix, iy) を z − P だけ右へずらした升の part から読む。その part が無い＝タイルは無い。段 z < M は faces の面のファイルから。
import type { HpxCell } from "./healpix.ts";

export interface HpxParts { order: number; minOrder: number; files: { face: number; ix: number; iy: number; file: string; bytes?: number }[] }

/** 目録の parts を確かめる（無い・形が違う＝null＝面だけで読む。壊れた parts で黙って穴を開けない＝形が違えば投げる） */
export function checkHpxParts(p: unknown, what: string): HpxParts | null {
	if (p == null) return null;
	const q = p as Partial<HpxParts>;
	if (!Number.isInteger(q.order) || !Number.isInteger(q.minOrder) || q.order! < 0 || q.minOrder! < q.order! || !Array.isArray(q.files)) throw new Error(`${what}: bad parts in index.json`);
	const n = 2 ** q.order!;
	for (const f of q.files) if (!Number.isInteger(f?.face) || f.face < 0 || f.face > 11 || !Number.isInteger(f.ix) || !Number.isInteger(f.iy) || f.ix < 0 || f.iy < 0 || f.ix >= n || f.iy >= n || !/^[\w.-]+\.pmtiles$/.test(f.file ?? "")) throw new Error(`${what}: bad part entry in index.json`);
	return { order: q.order!, minOrder: q.minOrder!, files: q.files };
}

/**
 * タイルの番地 → 読むファイルの URL を返す関数。faceUrl＝面のファイルの URL（今までどおり）・partUrl＝part のファイル名と大きさ → URL（初めて使う時に 1 度だけ作る）
 * parts が無ければ面だけ。返り undefined＝その番地のタイルを持つファイルは無い
 */
export function hpxFileFor(parts: HpxParts | null, faceUrl: Map<number, string>, partUrl: (face: number, file: string, bytes: number) => string | null): (order: number, c: HpxCell) => string | undefined {
	if (!parts) return (_order, c) => faceUrl.get(c.face);
	const P = parts.order, M = parts.minOrder, byKey = new Map<number, { face: number; file: string; bytes: number }>(), made = new Map<number, string | null>();
	const key = (face: number, ix: number, iy: number) => (face * 2 ** P + ix) * 2 ** P + iy;
	for (const f of parts.files) byKey.set(key(f.face, f.ix, f.iy), { face: f.face, file: f.file, bytes: f.bytes ?? 0 });
	return (order, c) => {
		if (order < M) return faceUrl.get(c.face);
		const s = 2 ** (order - P), k = key(c.face, Math.floor(c.ix / s), Math.floor(c.iy / s));
		let u = made.get(k);
		if (u === undefined) { const f = byKey.get(k); u = f ? partUrl(f.face, f.file, f.bytes) : null; made.set(k, u); }
		return u ?? undefined;
	};
}
