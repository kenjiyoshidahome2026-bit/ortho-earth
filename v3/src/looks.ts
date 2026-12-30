// 色の属性の名前だけ：起動の時に読む札（drop/card.ts）が、描く部品（overlay.ts）まで読まないように分けてある
/** 地物が自分で持つ色（GeoJSON の simplestyle。KML の Style も、geopbf が同じ名前の属性にする）。v2 と同じ名前を読む */
export const STYLES = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "marker-color"] as const;
