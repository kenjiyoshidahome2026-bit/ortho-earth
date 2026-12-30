// 頁の URL が受ける引数の名前。説明は docs/url.md に在る（足す時は両方に。tests/params.test.mjs が突き合わせる）。
export const PARAMS: readonly string[] = [
	// 見た目と道具
	"light",
	"sat",
	"c",
	"l",
	"r",
	"flat",
	"figures",
	"clouds",
	"windows",
	"ridge",
	"lite",
	"hud",
	"lang",
	"src",
	"edit",
	"bench",
	// 重ねるデータ・開くファイル
	"over",
	"g",
	"at",
	"scene",
	"crs",
	"extrude",
	"bottom",
	// 国の塗り分け
	"choro",
	"choroA",
	"year",
	"csv",
	// 点群・3D Tiles・I3S
	"copc",
	"copcattr",
	"points",
	"tiles3d",
	"i3s",
	"surfels",
	"t3dh",
	"t3dstyle",
	// メルカトルのタイルと絵
	"xyz",
	"xyzmin",
	"xyzmax",
	"xyzattr",
	"pmtiles",
	"cog",
	"wms",
	"wmslayers",
	"wmts",
	"wmtslayer",
	"iiif",
	"style",
	// 別の標高データ
	"dem",
	"demenc",
	"demmin",
	"demmax",
	"demattr",
	"demheights",
	// 格子データ（ボクセル）
	"variable",
	"render",
	"opacity",
	"colormap",
	"threshold",
	"clip",
	"frames",
	"range",
	"heights",
];
/** この頁が知らない引数の名前（綴りの間違いに気付けるように、コンソールへ知らせる） */
export const strangers = (q: URLSearchParams): string[] => [...new Set(q.keys())].filter((k) => !PARAMS.includes(k));

/** ?bench= の、1 場面の秒数：1（ただ点けただけ）と数でない物は 6 秒。数は 2〜60 秒に収める */
export const benchSeconds = (v: string | null): number => {
	const n = Number(v);
	return !Number.isFinite(n) || n <= 1 ? 6 : Math.min(60, Math.max(2, n));
};
