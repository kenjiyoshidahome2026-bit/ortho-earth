// 見本：ほかの頁から V3 を使う。?src=<束を並べたフォルダ> を付けると、そこから読む（無ければ公開の束）
import { DEFAULT, folder, openPage } from "ortho-earth-v3";
import { dataLayers } from "ortho-earth-v3/data";
import { wordsOf } from "ortho-earth-v3/kit/words";

const src = new URLSearchParams(location.search).get("src"),
	globe = await openPage({
		target: document.getElementById("globe")!,
		view: { lon: 139.767, lat: 35.681, zoom: 5 },
		sources: src ? { ...folder(src), world: DEFAULT.world } : DEFAULT,
		lang: "ja",
		present: !new URLSearchParams(location.search).has("test"),
	});
dataLayers(globe).addData([{ at: [139.767, 35.681] }], {
	getPosition: (d: { at: number[] }) => d.at,
	getColor: [220, 40, 40],
	getRadius: 9,
});
Object.assign(window, { globe, words: await wordsOf("ja") });
