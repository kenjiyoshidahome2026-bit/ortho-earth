// 目録（index.json）を main から worker へ渡す控え（2026-12-17・公開の頁の実測：束ごとに 6 回＝頁 2・tile worker 4 回取っていた）。
// main が「この置き場の目録は渡す」と先に告げ（awaitHpxIndex）、読んだ中身（生の JSON）を後から渡す（seedHpxIndex）。
// 告げられた置き場は、readHpxIndex（hpx-local.ts）が取りに出ずに待つ。渡せなかった（null）時だけ自分で取る。
// 依存の無い小さな器＝tile worker が静的に読める（読み口の pmtiles-src を worker に乗せない）
const seeded = new Map<string, { p: Promise<unknown>; give: (j: unknown) => void }>();
const slash = (s: string): string => s.endsWith("/") ? s : s + "/";
/** この置き場の目録は後から渡す。渡すまで readHpxIndex は取りに出ずに待つ */
export function awaitHpxIndex(base: string): void {
	const k = slash(base); if (seeded.has(k)) return;
	let give!: (j: unknown) => void; const p = new Promise<unknown>(r => { give = r; });
	seeded.set(k, { p, give });
}
/** 読んだ目録（生の JSON）を渡す。null＝渡せない＝待っている読みは自分で取りに出る */
export function seedHpxIndex(base: string, json: unknown): void {
	const k = slash(base), s = seeded.get(k);
	if (s) s.give(json); else if (json != null) seeded.set(k, { p: Promise.resolve(json), give: () => {} });
}
/** 渡された（渡される）目録。無ければ undefined・渡せなかった＝null（その時は控えから外す＝次からは自分で取る） */
export async function seededHpxIndex(base: string): Promise<unknown> {
	const k = slash(base), s = seeded.get(k);
	if (!s) return undefined;
	const j = await s.p;
	if (j == null && seeded.get(k) === s) seeded.delete(k);
	return j;
}
