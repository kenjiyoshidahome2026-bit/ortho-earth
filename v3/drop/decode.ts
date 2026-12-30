// geopbf の形式ごとの読み手の入口（役割は worker の名前で決まる）。壊れたファイルで読み手が止まった時に、答えが返らないままにしない。
import "geopbf/worker";
import { setZstdDecoder } from "geopbf/parquet";

// zstd で縮めた GeoParquet は、ブラウザ自身では解けない＝要る時だけ、解く部品を読む
setZstdDecoder(async (b) => (await import("fzstd")).decompress(b));

addEventListener("unhandledrejection", (e) => {
	e.preventDefault();
	(self as unknown as { postMessage(m: null): void }).postMessage(null);
});
