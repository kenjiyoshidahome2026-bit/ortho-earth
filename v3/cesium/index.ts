// CesiumJS の形をした口の入口：import * as Cesium from "ortho-earth-v3/cesium"。
// API は npm の @ortho-earth/cesium（V2 と同じ物）をそのまま使い、下の地図だけを V3 に替える（package.json が "@ortho-earth/globe" を globe/ へ向ける）。
export * from "@ortho-earth/cesium";
import { Viewer } from "@ortho-earth/cesium";

// npm の 0.3 系は、全画面と VR のボタンの購読を持たずに Viewer を組む＝片付け（destroy）が途中で止まる。無い購読を、何もしない物で埋める
const { destroy } = Viewer.prototype as { destroy(): void },
	idle = { dispose() {} };
Viewer.prototype.destroy = function (this: Record<string, unknown>) {
	for (const k of ["_fullscreenSubscription", "_vrSubscription", "_vrModeSubscription"]) this[k] ??= idle;
	return destroy.call(this);
} as typeof Viewer.prototype.destroy;
