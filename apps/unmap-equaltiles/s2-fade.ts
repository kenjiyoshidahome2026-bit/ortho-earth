// ?s2only＝写真と標高だけの地球が z[0]〜z[1]（既定 10〜11・?s2only=a,b）で OSM の地図へ変わる（2026-12-20 Kenji）。
//   塗り（陸・緑）は写真の下に在って、写真が薄れると出てくる。道・川・湖の面は写真の上に描かれる＝ここで同じ z の幅で濃くする。地名は幅の真ん中から（globe の equalTiles.labelsMinZoom）
export function s2FadeRange(): [number, number] {
	const v = (new URLSearchParams(location.search).get("s2only") || "").split(",").map(Number);
	return v.length === 2 && v.every(Number.isFinite) && v[1] > v[0] ? [v[0], v[1]] : [10, 11];
}
/** OSM のタイルを読み始めるのは、切り替わりの始まりのこれだけ手前から */
export const S2_LEAD = 0.5;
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
