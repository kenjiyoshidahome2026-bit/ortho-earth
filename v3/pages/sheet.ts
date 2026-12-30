// 大きい GeoPBF を worker で読み、地面に敷ける形（globe.setSheet）にする。by＝色分けに使う属性
import type { Local } from "../src/overlay.ts";

export function openSheet(url: string, by: string): Promise<Local> {
	const w = new Worker(new URL("./sheet.worker.ts", import.meta.url), { type: "module" });
	return new Promise<Local>((ok, no) => {
		w.onmessage = ({ data }: MessageEvent<{ local?: Local; error?: string }>) =>
			data.local ? ok(data.local) : no(new Error(data.error));
		w.onerror = (e) => no(new Error(e.message));
		w.postMessage({ url, by });
	}).finally(() => w.terminate());
}
