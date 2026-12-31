// ほかの頁から V3 を部品として使う時の入口。頁の側は part/vite.mjs を vite の plugins に入れて、"ortho-earth-v3" と "ortho-earth-v3/<名前>" を import する（一覧は package.json の exports）。
// openPage は、地球儀と、どの頁にも要る物（出典・縮尺・押した地物の札・URL の視点）だけを置く。それ以外は、要る頁が exports の口から足す。
import "../app/style.css";
import { showCredit, showScale } from "../app/hud.ts";
import { buildCard } from "../drop/card.ts";
import { make } from "../kit/make.ts";
import { loadWords, sayIn } from "../kit/say.ts";
import { metersPerPixel } from "../src/camera.ts";
import { buildHash, createGlobe, parseHash } from "../src/globe.ts";
import type { Globe, GlobeOptions } from "../src/globe.ts";

export * from "../src/globe.ts";
export { asset } from "../src/home.ts";
export { make };

export interface PageOptions extends Omit<GlobeOptions, "target"> {
	/** 地図を入れる要素か、その CSS セレクター */
	target: HTMLElement | string;
	/** 視点を URL の # に書き、# から読む（既定 true） */
	hash?: boolean;
	/** 押した地物の属性の札を出す（既定 true）。自分で札を作る頁は false */
	card?: boolean;
}
/** 地球儀を開き、出典と縮尺を付ける。# に視点が在れば、view より先に使う */
export async function openPage({ hash = true, card = true, target: where, ...rest }: PageOptions): Promise<Globe> {
	const target = typeof where === "string" ? document.querySelector<HTMLElement>(where) : where;
	if (!target) throw new Error(`openPage: no element matches ${where}`);
	const o = { ...rest, target },
		at = hash ? parseHash(location.hash) : null,
		lang = (o.lang ?? navigator.language).split("-")[0],
		[globe] = await Promise.all([createGlobe({ ...o, ...(at && { view: at, body: at.body, time: at.time }) }), loadWords(lang)]),
		scale = make("div", { id: "scale" }),
		credit = make("div", { id: "credit" }),
		touched = make("div", { id: "touched", role: "status", hidden: true });
	document.body.append(scale, credit, touched);
	const credits = (): void => showCredit(credit, globe.attribution, sayIn(lang)),
		measure = (): void => showScale(scale, metersPerPixel(globe.view.zoom), globe.view.zoom);
	credits();
	globe.on("body", credits);
	measure();
	globe.on("move", measure);
	if (card) buildCard(touched, globe, lang);
	if (hash) {
		globe.on("idle", (v) => history.replaceState(null, "", buildHash(v, globe.body, globe.live ? undefined : globe.time)));
		addEventListener("hashchange", () => {
			const v = parseHash(location.hash);
			if (!v) return;
			globe.jumpTo(v, v.body ?? "earth");
			globe.setTime(v.time ?? null);
		});
	}
	return globe;
}
