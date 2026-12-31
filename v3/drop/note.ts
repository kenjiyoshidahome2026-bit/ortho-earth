import type { Interval } from "./track.ts";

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
	/** 空中に在る物（KML）：点ごとの高さ（m）。over＝地面から測る・wall＝地面まで幕か棒を下ろす */ air?: {
		h: Float64Array[];
		over: boolean;
		wall: boolean;
	};
	/** 絵の印の置き方（KML）：大きさと、点に合わせる所（左上から px）・右回りの度・名前の字の大きさ（0＝出さない）と色 */ pin?: {
		w: number;
		h: number;
		x: number;
		y: number;
		turn: number;
		px: number;
		ink: string;
	};
	/** 出ている間（無ければ、いつも） */ avail?: Interval[] | null;
}
