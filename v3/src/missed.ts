// 黙って諦めた読み込みを数える：控え（IndexedDB）や束の一部が読めなくても地図は続けるが、数は HUD（stats.missed）に出して、原因を追えるようにする
let count = 0,
	sent = 0,
	last = "";
/** .catch(missed(null, "dem")) の形で使う：数えて、代わりの値を返す */
export const missed =
	<T>(instead: T, what = "") =>
	(e?: unknown): T => {
		count++;
		last = `${what}${what && e ? ": " : ""}${e instanceof Error ? e.message : e ? String(e) : ""}`;
		return instead;
	};
/** 今までに諦めた数と、最後の 1 件（何を・なぜ） */
export const missing = (): { count: number; last: string } => ({ count, last });
/** worker から本体へ：前に渡した後に増えた分（無ければ undefined） */
export const fresh = (): { count: number; last: string } | undefined => {
	if (count === sent) return undefined;
	const more = { count: count - sent, last };
	sent = count;
	return more;
};
/** 本体で：worker が数えた分を足す */
export const add = (more: { count: number; last: string }): void => {
	count += more.count;
	last = more.last;
};
