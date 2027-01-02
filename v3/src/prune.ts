// タイルの見回り：画面から外れて経った物を手放す。10 秒ごとに呼ぶ（tiles.ts の ease・使う時に読む）。
import type { Tile, Tiles } from "./tiles.ts";

/** 外れて、これだけ経ったら手放す（ms） */
const KEEP_MS = 60000,
	/** 絵と網は、外れていても、予算のこの割合までは残す（新しい物から） */ SPARE = 0.3;
/** at の時に、最後に使ったコマが frame 以前のタイルは、画面から外れていた */
export interface Mark {
	at: number;
	frame: number;
}
export function ease(tiles: Tiles): void {
	const { marks, live, bare, named } = tiles,
		now = performance.now(),
		old = marks.filter((m) => now - m.at >= KEEP_MS).at(-1);
	marks.push({ at: now, frame: tiles.off ? tiles.frame : tiles.frame - 1 }); // 止まっている間も、最後に選んだタイルは見えている
	if (!old) return;
	marks.splice(0, marks.indexOf(old));
	const idle = (t: Tile): boolean => Math.abs(t.used) <= old.frame;
	tiles.trim(tiles.o.budget * SPARE, idle);
	/** 名前と空の枝を捨てる。自分も要らなければ true */
	const clean = (t: Tile): boolean => {
		if (t.kids) {
			let empty = true;
			for (const k of t.kids) if (!clean(k)) empty = false;
			if (empty) {
				for (const k of t.kids) bare.delete(k);
				t.kids = null;
			}
		}
		if (!idle(t) || t.busy.size) return false;
		if (t.order > 0) {
			t.places = t.streets = undefined;
			named.delete(t);
		}
		return !t.kids && !live.has(t) && t.retry <= now;
	};
	tiles.roots.forEach(clean);
}
