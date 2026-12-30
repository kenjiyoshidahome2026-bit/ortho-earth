// 注釈の、読む側（anno.ts・worker）と描く側（notes.ts）の両方が使う物。
/** 色の無い物の色（V2 と同じ） */
export const DEF = { fill: "rgba(120,170,221,.25)", line: "#2b5f8f", dot: "#cc4444" };
/** 0 より大きい数。違えば or */
export const size = (v: unknown, or: number): number => {
	const n = Number(v);
	return n > 0 && Number.isFinite(n) ? n : or;
};
export const word = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** 注釈 1 つ。parts＝経緯度の並び（大円に沿って刻み、滑らかにした後の物・経度は続き番号） */
export interface Note {
	type: 0 | 1 | 2;
	parts: Float64Array[];
	props: Record<string, unknown>;
	/** 印の絵 */ icon?: ImageBitmap;
	/** 地図に貼った（字の画面には描かない） */ flat: boolean;
}
