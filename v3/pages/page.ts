// V3 の頁（pages/<名前>/）の共通の器：地球儀・言葉・案内の盤。頁の HTML は v3/<名前>.html に置き、V3 と一緒に組み立てる（本体のプログラムを分け合う）。
// URL：?lang=<言語>・?src=<束を並べたフォルダ>・#zoom/lat/lon（視点）・/t=2026-12-28T00:00Z（時刻）
import { DEFAULT, NoWebGPU, folder, make, openPage } from "../part/index.ts";
import type { Globe, PageOptions } from "../part/index.ts";
import { metersPerPixel } from "../src/camera.ts";
import { asset } from "../src/home.ts";
import "./page.css";

export type Words = (text: string, ...fill: (string | number)[]) => string;
const q = new URLSearchParams(location.search);
export const lang = (q.get("lang") ?? navigator.language).split("-")[0].toLowerCase();
/** public/pages/<file> の言葉の表（言語 → 英語 → 訳。名前に {lang} が在れば、その言語だけの表）を読む。無い言葉は英語のまま */
export async function wordsIn(file: string | null): Promise<Words> {
	const own = !!file?.includes("{lang}"),
		all: Record<string, never> =
			!file || lang === "en"
				? {}
				: await fetch(asset(`pages/${file.replace("{lang}", lang)}`))
						.then((r) => (r.ok ? r.json() : {}))
						.catch(() => ({})),
		l: Record<string, string> = (own ? all : all[lang]) ?? {};
	// 訳の無い言葉は英語の鍵のまま出す（" ##…" は同じ綴りを分ける印なので落とす）
	return (text, ...fill) => (l[text] ?? text.replace(/ ?##.*$/, "")).replace(/\$(\d)/g, (_, i: string) => String(fill[+i - 1] ?? ""));
}
export interface Page {
	globe: Globe;
	t: Words;
	lang: string;
}
/** 地球全体が、画面の短い方の 4 分の 3 に収まる zoom */
export const wholeEarth = (): number => 2.4 + Math.log2((0.75 * Math.min(innerWidth, innerHeight)) / 350);
/** 頁を始める（words＝言葉の表。無ければ、書いた言葉のまま）。開けない時は、理由を画面に出す */
export async function startPage(words: string | null, options: Partial<PageOptions>, run: (p: Page) => unknown): Promise<void> {
	document.documentElement.lang = lang;
	const say = (text: string): void => document.body.append(make("p", { id: "message", role: "alert", textContent: text }));
	const src = q.get("src");
	try {
		const [t, globe] = await Promise.all([
			wordsIn(words),
			openPage({
				target: document.getElementById("globe")!,
				lang,
				...(src && { sources: { ...folder(src), world: DEFAULT.world } }),
				/* 画面の無い所での検定 */ present: !q.has("test"),
				...options,
			}),
		]);
		globe.on("error", (e) => console.warn(e));
		Object.assign(window, { globe });
		await run({ globe, t, lang });
	} catch (e) {
		say(
			e instanceof NoWebGPU ? "This page needs WebGPU. Please use a recent version of Chrome, Edge or Safari." : (e as Error).message,
		);
		throw e;
	}
}
/** 案内の盤：広い画面では右上の札、狭い画面では下のシート。畳める */
export function buildPanel(title: string, t: Words, ...kids: (Node | string)[]): HTMLElement {
	const fold = make("button", { type: "button", className: "fold", ariaExpanded: "true", ariaLabel: title }),
		body = make("div", {}, ...kids),
		el = make("section", { id: "panel", ariaLabel: title }, make("header", {}, make("h1", { textContent: title }), fold), body);
	if (["ar", "fa", "he", "ur"].includes(lang)) el.dir = "rtl";
	fold.onclick = () => {
		body.hidden = !body.hidden;
		fold.ariaExpanded = String(!body.hidden);
	};
	document.title = t(document.title);
	document.body.append(el);
	return el;
}
/** 盤（広い画面＝右の 420px・狭い画面＝下半分）を避けて、その場所が残りの真ん中に来る視点 */
export function beside(v: { lon: number; lat: number; zoom: number }): { lon: number; lat: number; zoom: number } {
	const deg = metersPerPixel(v.zoom) / 111320;
	return innerWidth > 640
		? { ...v, lon: v.lon + (210 * deg) / Math.cos((v.lat * Math.PI) / 180) }
		: { ...v, lat: Math.max(-80, v.lat - innerHeight * 0.24 * deg) };
}
/** URL の ? を書き換える（null＝消す） */
export const share = (set: Record<string, string | null>): void => {
	const u = new URL(location.href);
	for (const [k, v] of Object.entries(set)) v === null ? u.searchParams.delete(k) : u.searchParams.set(k, v);
	history.replaceState(null, "", u);
};
