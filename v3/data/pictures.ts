// 画像のタイルを何枚も重ねる：1 枚ずつ足し、濃さ・入り切り・順を替える。地図の側の席は 1 つ（globe.setMercator）なので、ここで 1 つにまとめて渡す。
// 1 枚＝src/mercator.ts の Mercator（XYZ・PMTiles・MBTiles・WMS・WMTS・GeoTIFF）。v2 の map.raster.add・set・remove に当たる。
import type { Globe } from "../src/globe.ts";
import type { Mercator } from "../src/mercator.ts";

export interface PictureOptions {
	/** 濃さ（0〜1・既定 1） */ opacity?: number;
	visible?: boolean;
}
type One = { m: Mercator; opacity: number; visible: boolean };
/** 下から順の並びを 1 つに。見せる物が無ければ null */
export function compose(list: One[]): Mercator | null {
	const all = list
		.filter((o) => o.visible && o.opacity > 0)
		.map(({ m, opacity }): Mercator => {
			// 自分も重ねた物なら、中の 1 枚ずつに濃さを掛ける
			const thin = (q: Mercator): Mercator => ({
				...q,
				...(opacity < 1 && { alpha: (q.alpha ?? 1) * opacity }),
				...(q.upon && { upon: q.upon.map(thin) }),
			});
			return { ...thin(m), sparse: true };
		});
	if (!all.length) return null;
	const [first, ...rest] = all;
	return {
		...first,
		name: all.map((m) => m.name).join(" · "),
		credit: [...new Set(all.flatMap((m) => m.credit ?? []))].join(" · ") || undefined,
		upon: [...(first.upon ?? []), ...rest],
	};
}
export interface Pictures {
	/** 一番上に足す（同じ名前なら、その場で入れ替える） */
	add(id: string, m: Mercator, o?: PictureOptions): void;
	set(id: string, o: PictureOptions): void;
	/** 下から順の名前を渡して、並べ替える（渡さない物は、その上に元の順で残る） */
	order(ids: string[]): void;
	remove(id: string): void;
	readonly ids: string[];
}
export function pictures(globe: Globe): Pictures {
	let list = new Map<string, One>(),
		mine: Mercator | null = null,
		asked = false;
	// 続けて替えた分は、1 度にまとめて渡す
	const put = (): void => {
		if (asked) return;
		asked = true;
		queueMicrotask(() => {
			asked = false;
			const m = compose([...list.values()]);
			if (!m && globe.mercator !== mine) return; // 頁の別の所が敷いた物は、消さない
			globe.setMercator((mine = m));
		});
	};
	const need = (id: string): One => {
		const o = list.get(id);
		if (!o) throw new Error(`there is no picture "${id}"`);
		return o;
	};
	return {
		add(id, m, { opacity = 1, visible = true } = {}) {
			if (m.type === "style") throw new Error("a map style cannot be laid with other pictures");
			list.set(id, { m, opacity, visible });
			put();
		},
		set(id, o) {
			Object.assign(need(id), o);
			put();
		},
		order(ids) {
			const first = ids.map((id): [string, One] => [id, need(id)]);
			list = new Map([...first, ...[...list].filter(([id]) => !ids.includes(id))]);
			put();
		},
		remove(id) {
			if (list.delete(id)) put();
		},
		get ids() {
			return [...list.keys()];
		},
	};
}
