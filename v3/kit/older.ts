// WebGPU が無くて開けない時の案内：わけと、WebGL2 でも動く V2 の同じ頁への道。開けなかった時にだけ読む。
import { parseHash } from "../src/camera.ts";
import { make } from "./make.ts";
import { loadWords, sayIn } from "./say.ts";

const SITE = "https://www.ortho-earth.com/";
/** V3 の頁 → V2 の頁。点群の頁は V2 も WebGPU が要るので、無い */
const PAGES: Record<string, string> = {
	census: "japan/census2020/",
	choju: "choju/",
	clock: "globe/clock",
	fireworks: "japan/fireworks",
	geopbf: "geopbf/",
	gishub: "gishub-jp/",
	hex: "globe/hex",
	kawazu: "kawazu/",
	onsen: "japan/onsen",
	quakes: "globe/quakes/",
	quiz: "quiz/",
	sats: "globe/sats",
	scene: "japan/scene",
	world: "world/",
};
/** V2 で開く所。page＝V3 の頁の名前（空＝地図そのもの）。無ければ null */
export function olderURL(page: string, search: string, hash: string): string | null {
	const old = new URLSearchParams(search),
		lang = old.get("lang"),
		to = (path: string, tail = ""): string => `${SITE}${path}${/^[a-z]{2}$/.test(lang ?? "") ? `?lang=${lang}` : ""}${tail}`;
	if (page === "city") return to(`${/^[a-z]+$/.exec(old.get("city") ?? "")?.[0] ?? "yokohama"}/`);
	if (page === "parks") return to(old.get("in") === "us" ? "globe/parks" : "japan/parks");
	if (page === "terrain") return to(old.get("in") === "jp" ? "japan/terrain" : "globe/physical");
	if (page) return Object.hasOwn(PAGES, page) ? to(PAGES[page]) : null;
	const v = parseHash(hash);
	if (v?.body && v.body !== "earth") return to(/^(moon|mars|mercury|venus)$/.test(v.body) ? `${v.body}/` : "solar/");
	if (!v) return to("globe/");
	// 日本は、寄れば V2 の日本の地図の方が細かい
	const japan = v.zoom >= 6 && v.lon > 122 && v.lon < 154 && v.lat > 24 && v.lat < 46;
	return to(
		japan ? "japan/" : "globe/",
		`#${hash
			.replace(/^#/, "")
			.split("/")
			.filter((s) => !s.startsWith("t="))
			.join("/")}`,
	);
}
/** 案内を el に書く */
export async function sayOlder(el: HTMLElement, lang: string): Promise<void> {
	await loadWords(lang);
	const t = sayIn(lang),
		page = /([a-z]+)(?:\.html)?$/.exec(location.pathname)?.[1] ?? "",
		href = olderURL(page === "index" ? "" : page, location.search, location.hash);
	el.replaceChildren(t("This page needs WebGPU. Please use a recent version of Chrome, Edge, Safari or Firefox."));
	if (href) el.append(make("br"), make("a", { href, textContent: t("Open the previous version (V2), which works without WebGPU") }));
	el.hidden = false;
}
