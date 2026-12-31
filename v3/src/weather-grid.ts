// 本物の雲の升：頁の側（weather.ts）と worker（weather-worker.ts）が同じ物を使う。
import { A, R2D, clamp, dot, ecef, toLonLat, unit } from "./math.ts";
import { hitAt, toScreen } from "./camera.ts";
import { COLS, ROWS, SPAN, TILE } from "./weather-tiles.ts";
import type { Eye } from "./camera.ts";

export { COLS, ROWS, SPAN, TILE };
export interface Ask {
	/** 時刻の印。変わったら、前の時刻の読みは捨てる */ key: string;
	/** 見たい時刻。null＝一番新しい観測 */ time: number | null;
	tiles: [row: number, col: number][];
	/** 雲のサーバーの 1 枚（全球）を読む */ whole?: { url: string; half: boolean };
}
/** 全球の 1 枚を読み終えた（lost＝読めないか、古すぎる） */
export interface Whole {
	key: string;
	whole: "half" | "full" | "lost";
}
export interface Patch {
	key: string;
	row: number;
	col: number;
	/** 512 画素から 1 画素まで、半分ずつ。空＝どの衛星も読めない */ levels: Uint8Array[];
	/** 使った観測の時刻 */ times: number[];
	/** 読めない衛星が在った */ lost: boolean;
}
/** 見えている雲の升。目の真下を中心に、画面の縁か地平線まで（雲は高い所に在るので、少し先まで） */
export function tilesIn(eye: Eye, top = 8000): [number, number][] {
	const up = unit(eye.pos),
		horizon = Math.acos(clamp(A / (A + Math.max(eye.alt, 0)), 0, 1)) + Math.acos(A / (A + top));
	let reach = 0;
	for (let i = 0; i < 16 && reach < horizon; i++) {
		const k = (i % 4) / 4,
			[x, y] = [
				[k, 0],
				[1, k],
				[1 - k, 1],
				[0, 1 - k],
			][i >> 2],
			p = hitAt(eye, x * eye.w, y * eye.h);
		reach = p ? Math.max(reach, Math.acos(clamp(dot(unit(p), up), -1, 1))) : horizon;
	}
	const far = Math.min(reach + 0.02, horizon) * R2D + 0.5,
		[lon, lat] = toLonLat(eye.pos),
		out: [number, number, number][] = [];
	const away = (lo: number, la: number) =>
		Math.acos(
			clamp(Math.sin(la / R2D) * Math.sin(lat / R2D) + Math.cos(la / R2D) * Math.cos(lat / R2D) * Math.cos((lo - lon) / R2D), -1, 1),
		) * R2D;
	for (let row = 0; row < ROWS; row++)
		for (let col = 0; col < COLS; col++) {
			const n = 90 - row * SPAN,
				w = -180 + col * SPAN,
				inside = (((lon - w) % 360) + 360) % 360 <= SPAN;
			let d = inside ? Math.max(0, lat - n, n - SPAN - lat) : Infinity;
			for (let i = 0; i <= 12 && d > 0; i++) for (const lo of [w, w + SPAN]) d = Math.min(d, away(lo, n - (i / 12) * SPAN));
			if (d > far) continue;
			if (d > 0 && far > 12) {
				// 引いた時は、円の中でも画面の外の升は要らない
				let seen = false;
				for (let i = 0; i < 169 && !seen; i++) {
					const p = ecef(w + ((i % 13) / 12) * SPAN, n - (Math.floor(i / 13) / 12) * SPAN, top),
						s = toScreen(eye, p),
						m = 0.06 * eye.w;
					seen = !!s && s[0] > -m && s[0] < eye.w + m && s[1] > -m && s[1] < eye.h + m && dot(unit(p), up) > Math.cos(horizon);
				}
				if (!seen) continue;
			}
			out.push([row, col, d]);
		}
	return out.sort((a, b) => a[2] - b[2]).map(([r, c]) => [r, c]);
}
