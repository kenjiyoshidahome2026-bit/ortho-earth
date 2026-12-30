// 都市のデジタルツイン（V2 では街ごとに別の頁だった /yokohama・/kyoto など 8 つ）：1 つの頁で、街を選んで見る。
// URL：?city=<街>（無ければ横浜）・?data=<台帳のフォルダ>・ほかは twin.ts
import { loadWords, sayIn } from "../../kit/say.ts";
import { wordsOf } from "../../kit/words.ts";
import { NoWebGPU, make } from "../../part/index.ts";
import { lang, share, wordsIn } from "../page.ts";
import type { CityConfig } from "./core.ts";
import { CityMap } from "./map.ts";
import { mountTwin } from "./twin.ts";
import "./city.css";

const TOWNS: Record<string, { name: string; load: () => Promise<{ CITY: CityConfig }> }> = {
	sapporo: { name: "Sapporo", load: () => import("./towns/sapporo.ts") },
	asahikawa: { name: "Asahikawa", load: () => import("./towns/asahikawa.ts") },
	kusatsu: { name: "Kusatsu", load: () => import("./towns/kusatsu.ts") },
	kawaba: { name: "Kawaba", load: () => import("./towns/kawaba.ts") },
	yokohama: { name: "Yokohama", load: () => import("./towns/yokohama.ts") },
	kyoto: { name: "Kyoto", load: () => import("./towns/kyoto.ts") },
	fukuoka: { name: "Fukuoka", load: () => import("./towns/fukuoka.ts") },
	asakura: { name: "Asakura", load: () => import("./towns/asakura.ts") },
};
const JA: Record<string, string> = {
	sapporo: "札幌市",
	asahikawa: "旭川市",
	kusatsu: "草津町",
	kawaba: "川場村",
	yokohama: "横浜市",
	kyoto: "京都市",
	fukuoka: "福岡市",
	asakura: "朝倉市",
};
const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/japan/";
const say = (text: string): void => document.body.append(make("p", { id: "message", role: "alert", textContent: text }));

document.documentElement.lang = lang;
try {
	const q = new URLSearchParams(location.search),
		asked = q.get("city") ?? "",
		id = Object.hasOwn(TOWNS, asked) ? asked : "yokohama",
		[{ CITY }, words, kit] = await Promise.all([TOWNS[id].load(), wordsIn("city/{lang}.json"), wordsOf(lang), loadWords(lang)]),
		map = await CityMap.open(document.getElementById("globe")!, CITY.view, lang, kit);
	Object.assign(window, { globe: map.globe, city: map });
	document.getElementById("globe")!.ariaLabel = sayIn(lang)("Globe");
	await mountTwin(map, CITY, words, lang, q.get("data") ?? `${DATA}${id}/`);
	// 街を替える＝台帳も名所も丸ごと替わるので、開き直す
	const pick = make(
		"select",
		{ className: "town", ariaLabel: sayIn(lang)("City") },
		...Object.entries(TOWNS).map(([value, { name }]) => make("option", { value, textContent: lang === "ja" ? JA[value] : name })),
	);
	pick.value = id;
	pick.onchange = () => {
		share({ city: pick.value, ward: null, spot: null, hz: null, tr: null });
		history.replaceState(null, "", location.pathname + location.search);
		location.reload();
	};
	document.querySelector(".oe-panel-fold")!.before(pick);
	Object.assign(window, { cityReady: true });
} catch (e) {
	await loadWords(lang);
	say(
		e instanceof NoWebGPU
			? sayIn(lang)("This page needs WebGPU. Please use a recent version of Chrome, Edge, Safari or Firefox.")
			: (e as Error).message,
	);
	throw e;
}
