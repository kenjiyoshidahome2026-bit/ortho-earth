// 大きい GeoPBF（か面の GeoJSON）を worker で読み、地面に敷ける形（globe.setSheet）にする。by＝色分けに使う属性
import type { Shape } from "../src/geopbf.ts";
import type { Local } from "../src/overlay.ts";

function read(url: string, by: string, keep: boolean): Promise<{ local: Local; shapes?: Shape[] }> {
	const w = new Worker(new URL("./sheet.worker.ts", import.meta.url), { type: "module" });
	return new Promise<{ local: Local; shapes?: Shape[] }>((ok, no) => {
		w.onmessage = ({ data }: MessageEvent<{ local?: Local; shapes?: Shape[]; error?: string }>) =>
			data.local ? ok({ local: data.local, shapes: data.shapes }) : no(new Error(data.error));
		w.onerror = (e) => no(new Error(e.message));
		w.postMessage({ url, by, keep });
	}).finally(() => w.terminate());
}
export const openSheet = async (url: string, by: string): Promise<Local> => (await read(url, by, false)).local;
/** 形も一緒に（どの面の中かを、頁で調べる時） */
export const openShapes = async (url: string, by: string): Promise<{ local: Local; shapes: Shape[] }> => {
	const { local, shapes = [] } = await read(url, by, true);
	return { local, shapes };
};
