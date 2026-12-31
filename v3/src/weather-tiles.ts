// 雲の升の大きさと、冷たさの目盛り（端末と雲のサーバーが同じ物を使う）
/** 升：GIBS の EPSG:4326 の段 3（36 度ごと・512 画素＝1 画素 約 8 km） */
export const SPAN = 36,
	TILE = 512,
	COLS = 10,
	ROWS = 5;
/** 雲の冷たさ 1 度＝2（1 バイトで 127 度まで） */
export const COLD = 2;
