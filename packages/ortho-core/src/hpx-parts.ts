// 面を小分けにした束（parts）を読む口（2026-12-26・SPEC 6・7 節の parts と同じ形）。
// Kenji 2026-12-26「HF はそのままでいい。R2 に置いたら高速に動かしたい」：
//   R2 を独自ドメインで直に配ると、Cloudflare のキャッシュは 1 ファイル 512 MB まで（Free）＝数 GB の面は部分読みでも拠点に置かれず、毎回 R2 本体まで行く
//   （東京 z15.5 で Worker 経由 4.2 秒 → R2 直 7.5 秒）。面を Norder P の升ごとの PMTiles（それぞれ 512 MB 未満）に分ければ、ファイルごと拠点に置ける。
//   HF の束は面ごとのまま（parts を持たない）＝この口は目録に parts がある時だけ働く。
// 目録：parts: { order: P, minOrder: M, files: [{ face, ix, iy, file, bytes? }] }
//   段 z ≥ M のタイルは、(ix, iy) を z − P だけ右へずらした升の part から読む。その part が無い＝タイルは無い。段 z < M は faces の面のファイルから。
import type { HpxCell } from "./healpix.ts";

export interface HpxPart { face: number; ix: number; iy: number; file: string; bytes?: number }
/** files＝目録のままの並び、または packHpxParts で詰めた形（[face, ix, iy, bytes] の繰り返し・ファイル名は番地から決まる） */
export interface HpxParts { order: number; minOrder: number; files: HpxPart[] | Float64Array }
const partName = (P: number, face: number, ix: number, iy: number): string => `face${face}-${P}-${ix}-${iy}.pmtiles`;

/** 読んだ目録（生の JSON）の parts.files を数の配列に詰める。建物の束は 5 万件＝main から tile worker へ渡すたびの写し（1 回 約 25 ms × worker の数）を無くす。
 *  名前が決まりどおり（face{f}-{P}-{ix}-{iy}.pmtiles）でない物・形が違う物は触らない（checkHpxParts が見る） */
export function packHpxParts<T>(index: T): T {
	const p = (index as { parts?: Partial<HpxParts> } | null)?.parts, fs = p?.files;
	if (!p || !Array.isArray(fs) || !Number.isInteger(p.order)) return index;
	const a = new Float64Array(fs.length * 4);
	for (let i = 0; i < fs.length; i++) {
		const f = fs[i]; if (!f || f.file !== partName(p.order!, f.face, f.ix, f.iy)) return index;
		a[i * 4] = f.face; a[i * 4 + 1] = f.ix; a[i * 4 + 2] = f.iy; a[i * 4 + 3] = f.bytes ?? 0;
	}
	return { ...index, parts: { ...p, files: a } };
}

/** 目録の parts を確かめる（無い・形が違う＝null＝面だけで読む。壊れた parts で黙って穴を開けない＝形が違えば投げる） */
export function checkHpxParts(p: unknown, what: string): HpxParts | null {
	if (p == null) return null;
	const q = p as Partial<HpxParts>;
	if (!Number.isInteger(q.order) || !Number.isInteger(q.minOrder) || q.order! < 0 || q.minOrder! < q.order! || !(Array.isArray(q.files) || (q.files instanceof Float64Array && q.files.length % 4 === 0))) throw new Error(`${what}: bad parts in index.json`);
	const n = 2 ** q.order!, a = q.files;
	if (a instanceof Float64Array) {
		for (let i = 0; i < a.length; i += 4) if (!Number.isInteger(a[i]) || a[i] < 0 || a[i] > 11 || !Number.isInteger(a[i + 1]) || !Number.isInteger(a[i + 2]) || a[i + 1] < 0 || a[i + 2] < 0 || a[i + 1] >= n || a[i + 2] >= n) throw new Error(`${what}: bad part entry in index.json`);
	} else for (const f of a) if (!Number.isInteger(f?.face) || f.face < 0 || f.face > 11 || !Number.isInteger(f.ix) || !Number.isInteger(f.iy) || f.ix < 0 || f.iy < 0 || f.ix >= n || f.iy >= n || !/^[\w.-]+\.pmtiles$/.test(f.file ?? "")) throw new Error(`${what}: bad part entry in index.json`);
	return { order: q.order!, minOrder: q.minOrder!, files: a };
}

/**
 * タイルの番地 → 読むファイルの URL を返す関数。faceUrl＝面のファイルの URL（今までどおり）・partUrl＝part のファイル名と大きさ → URL（初めて使う時に 1 度だけ作る）
 * parts が無ければ面だけ。返り undefined＝その番地のタイルを持つファイルは無い
 */
export function hpxFileFor(parts: HpxParts | null, faceUrl: Map<number, string>, partUrl: (face: number, file: string, bytes: number) => string | null): (order: number, c: HpxCell) => string | undefined {
	if (!parts) return (_order, c) => faceUrl.get(c.face);
	const P = parts.order, M = parts.minOrder, byKey = new Map<number, { face: number; file: string; bytes: number }>(), made = new Map<number, string | null>();
	const key = (face: number, ix: number, iy: number) => (face * 2 ** P + ix) * 2 ** P + iy;
	const fs = parts.files;
	if (fs instanceof Float64Array) for (let i = 0; i < fs.length; i += 4) byKey.set(key(fs[i], fs[i + 1], fs[i + 2]), { face: fs[i], file: partName(P, fs[i], fs[i + 1], fs[i + 2]), bytes: fs[i + 3] });
	else for (const f of fs) byKey.set(key(f.face, f.ix, f.iy), { face: f.face, file: f.file, bytes: f.bytes ?? 0 });
	return (order, c) => {
		if (order < M) return faceUrl.get(c.face);
		const s = 2 ** (order - P), k = key(c.face, Math.floor(c.ix / s), Math.floor(c.iy / s));
		let u = made.get(k);
		if (u === undefined) { const f = byKey.get(k); u = f ? partUrl(f.face, f.file, f.bytes) : null; made.set(k, u); }
		return u ?? undefined;
	};
}
