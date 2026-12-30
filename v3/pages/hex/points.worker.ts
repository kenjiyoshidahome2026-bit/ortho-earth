// ファイル（CSV・GeoJSON・GeoPBF・GeoParquet など、geopbf が読む物）→ 点
import { createGeopbf } from "geopbf";
import { pointsIn } from "./points.ts";
import type { Feature } from "./points.ts";

const geopbf = createGeopbf(undefined, {
	workerFactory: (name) => new Worker(new URL("../../drop/decode.ts", import.meta.url), /* @vite-ignore */ { type: "module", name }),
});
onmessage = async ({ data }: MessageEvent<File>): Promise<void> => {
	try {
		const p = await geopbf(data, { gint: false, nocache: true });
		if (!p) throw new Error("not readable");
		postMessage({ points: pointsIn(p.geojson.features as Feature[]) });
	} catch (e) {
		postMessage({ error: (e as Error).message });
	}
};
