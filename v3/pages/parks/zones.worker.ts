// 大きい GeoPBF（公園の地種区分＝1.1 万面・解いて 30 MB ほど）を読み、升ごとに分ける。頁の操作を止めないよう worker で。
import { pack } from "../../drop/pack.ts";
import { gunzip } from "../../src/mercator.ts";

onmessage = async ({ data: { url, by } }: MessageEvent<{ url: string; by: string }>): Promise<void> => {
	try {
		const r = await fetch(url, { credentials: "omit" });
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		const b = (await gunzip(new Uint8Array(await r.arrayBuffer()))) as Uint8Array<ArrayBuffer>;
		postMessage({ local: pack(b, "zones", undefined, { off: true }, by) });
	} catch (e) {
		postMessage({ error: (e as Error).message });
	}
};
