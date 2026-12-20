// ?s2・?s2only＝写真の地球が z[0]〜z[1] で OSM の地図へ変わる（エンジンの z・既定 6.5〜7・?s2only=a,b か ?s2end=a,b）。
//   6.5＝世界帯から EqualTiles へ替わる z（それより引くとエンジンは基図を描かない＝重ねて薄くできるのは 6.5 から）（2026-12-20 Kenji「z=6.5の切り替えで写真・OSMの切り替えがベスト」・前 10〜11）。それより引いた所の上に載るのは地名だけ（同「6.5 までは、地名だけでいい」）
//   塗り（陸・緑）は写真の下に在って、写真が薄れると出てくる。道・川・湖の面は写真の上に描かれる＝ここで同じ z の幅で濃くする
const pair = (k: string): [number, number] | null => { const v = (new URLSearchParams(location.search).get(k) || "").split(",").map(Number); return v.length === 2 && v.every(Number.isFinite) && v[1] > v[0] ? [v[0], v[1]] : null; };
/** 世界帯（地名）が終わり、OSM の地名が始まる z（worldBelow 5.5＋1） */
export const NAMES_SWAP = 6.5;
export const s2FadeRange = (): [number, number] => pair("s2only") ?? pair("s2end") ?? [NAMES_SWAP, NAMES_SWAP + 0.5];
/** OSM のタイルを読み始める z：切り替わりの 0.5 手前（基図の門 6.5 より手前では出ない） */
export const s2TilesFrom = (): number => Math.max(NAMES_SWAP, s2FadeRange()[0] - 0.5);
type Layer = Record<string, unknown> & { id: string; type: string; paint?: Record<string, unknown>; metadata?: unknown };
export function fadeInStyle<S extends { layers: Layer[] }>(style: S, [a, b]: [number, number]): S {
	for (const L of style.layers) {
		if (L.type !== "line" && L.id !== "water") continue;
		const k = L.type === "line" ? "line-opacity" : "fill-opacity", o = L.paint?.[k];
		L.paint = { ...L.paint, [k]: ["interpolate", ["linear"], ["zoom"], a, 0, b, typeof o === "number" ? o : 1] };
		L.metadata = { ...(L.metadata as object | undefined), "ortho:origin": "ml" };   // 今の z で毎フレーム評価する印
	}
	return style;
}
