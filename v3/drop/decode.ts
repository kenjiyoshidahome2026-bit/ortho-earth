// geopbf の形式ごとの読み手の入口（役割は worker の名前で決まる）。壊れたファイルで読み手が止まった時に、答えが返らないままにしない。
import "geopbf/worker";

addEventListener("unhandledrejection", e => { e.preventDefault(); (self as unknown as { postMessage(m: null): void }).postMessage(null); });
