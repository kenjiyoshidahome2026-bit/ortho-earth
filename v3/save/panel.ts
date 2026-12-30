// 保存の画面（設定の画面の中に開く）：今の画面の範囲を端末に取り、一覧から飛ぶ・消す・新しくする。保存した範囲の地名は、いつもの検索の欄（app/find.ts）に混ぜる。
import { INDEX, plain } from "../app/find.ts";
import type { Finder, Hit } from "../app/find.ts";
import { NAMES } from "../app/pick.ts";
import type { Globe, Sources } from "../src/globe.ts";
import { PLACES } from "../src/style.ts";
import { dropApp, packApp } from "./pack.ts";
import { boxOf, fits, human, sizeOf } from "./plan.ts";
import type { Box } from "./plan.ts";
import { areas, dropArea, sweep } from "./store.ts";
import type { Area, SavedPlace } from "./store.ts";
import type { Order, Report } from "./worker.ts";

const JA: Record<string, string> = {
	"Save for offline use": "オフライン用に保存",
	"Save this view": "今の画面の範囲を保存",
	"about {0} × {1} km": "約 {0} × {1} km",
	"This view is too wide. Zoom in to save it.": "範囲が広すぎます。もう少し寄ると保存できます。",
	"Only the Earth can be saved.": "保存できるのは地球だけです。",
	"Checking the size… {0}%": "大きさを調べています… {0}%",
	"{0} to download. {1} free on this device.": "ダウンロードは {0} です。端末の空きは {1} です。",
	"{0} to download.": "ダウンロードは {0} です。",
	"There is not enough free space.": "端末の空きが足りません。",
	Save: "保存する",
	Cancel: "やめる",
	"Saving… {0} of {1}": "保存しています… {0} / {1}",
	"Saved. The map now opens here without a connection.": "保存しました。この範囲は、通信が無くても開けます。",
	"Saving failed: {0}": "保存できませんでした：{0}",
	"The next load of this page starts using it.": "次にこの頁を開いた時から使われます。",
	Go: "見る",
	Delete: "消す",
	Update: "新しくする",
	Continue: "続きを保存",
	"Not finished": "途中まで",
	"Newer map data is saved elsewhere": "他の範囲より古い版です",
};
/** 保存した地名から探す（前方一致を先に、大きい町を先に） */
export function lookup(list: SavedPlace[], q: string, lang: string, limit = 5): Hit[] {
	const a = plain(q);
	if (!a) return [];
	return list
		.flatMap((p) => {
			const s = Math.min(
				...[p.name, p.en].map((n) => {
					const k = n ? plain(n) : "";
					return !k ? 3 : k === a ? 0 : k.startsWith(a) ? 1 : k.includes(a) ? 2 : 3;
				}),
			);
			if (s === 3) return [];
			const local = /^(ja|zh|ko)$/.test(lang) || !p.en,
				title = local ? p.name : p.en!;
			return [
				{
					s: s * 10 + (PLACES[p.kind]?.rank ?? 6),
					hit: {
						title,
						note: title === p.name ? "" : p.name,
						lon: p.lon,
						lat: p.lat,
						zoom: p.kind === "city" ? 12 : p.kind === "town" ? 13 : 15,
						exact: s === 0,
					} as Hit,
				},
			];
		})
		.sort((x, y) => x.s - y.s)
		.slice(0, limit)
		.map((x) => x.hit);
}

export async function buildSaves(
	button: HTMLElement,
	box: HTMLElement,
	globe: Globe,
	sources: Sources,
	finder: Finder,
	lang: string,
	/** 設定の画面を閉じる */ back: () => void,
): Promise<{ toggle(): void }> {
	const t = (s: string, ...v: unknown[]): string => ((lang === "ja" && JA[s]) || s).replace(/\{(\d)\}/g, (_, i) => String(v[+i]));
	const make = <K extends keyof HTMLElementTagNameMap>(tag: K, o: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Node[]) => {
		const e = Object.assign(document.createElement(tag), o);
		e.append(...kids);
		return e;
	};
	const button2 = (text: string, onclick: () => void, className = "") =>
		make("button", { type: "button", textContent: t(text), onclick, className });
	const now = make("p"),
		bar = make("progress", { max: 1, value: 0, hidden: true }),
		acts = make("div", { className: "row" }),
		list = make("ul");
	now.setAttribute("role", "status");
	box.setAttribute("aria-label", t("Save for offline use"));
	box.replaceChildren(now, bar, acts, list);
	const abs = (u: string) => new URL(u, document.baseURI).href,
		opt = (u?: string | null) => (u ? abs(u) : null);
	const src: Sources = {
		map: sources.map.map(abs),
		coast: opt(sources.coast),
		dem: opt(sources.dem),
		places: opt(sources.places),
		buildings: sources.buildings.map(abs),
		power: opt(sources.power),
		satellite: opt(sources.satellite),
	}; // world＝頁と一緒に置く
	const files = [
		INDEX + "base.json",
		...(lang === "en" ? [] : [`${INDEX}${lang}.json`]),
		...(src.map[0].startsWith("https://r2.") ? [NAMES] : []),
	];
	let worker: Worker | null = null,
		all: Area[] = [];
	const load = async (): Promise<void> => {
		all = await areas();
		const places = all.flatMap((a) => a.places);
		finder.saved = places.length ? async (q) => lookup(places, q, lang) : null;
	};
	const stop = (): void => {
		worker?.terminate();
		worker = null;
		bar.hidden = true;
	};
	const say = (s: string): void => {
		now.textContent = s;
	};

	/** 何もしていない時の画面。先頭の行は地球儀の動きに付いて変わる */
	const offer = (): void => {
		if (worker) return;
		const earth = globe.body === "earth",
			b = boxOf(globe.view, innerWidth, innerHeight),
			ok = earth && fits(b),
			go = button2("Save this view", () => begin(b, globe.view.zoom), "main");
		go.disabled = !ok;
		acts.replaceChildren(go);
		say(
			!earth
				? t("Only the Earth can be saved.")
				: ok
					? t("about {0} × {1} km", ...sizeOf(b).map((k) => (k < 10 ? k.toFixed(1) : Math.round(k))))
					: t("This view is too wide. Zoom in to save it."),
		);
	};
	const rows = (): void => {
		const made: Record<string, [number, string]> = {};
		for (const a of all)
			if (a.done) for (const [u, m] of Object.entries(a.made)) if (!made[u] || made[u][0] < a.at) made[u] = [a.at, m];
		list.replaceChildren(
			...[...all]
				.sort((a, b) => b.at - a.at)
				.map((a) => {
					const old = a.done && Object.entries(a.made).some(([u, m]) => made[u] && made[u][1] !== m),
						[w, h] = sizeOf(a.box).map((k) => (k < 10 ? k.toFixed(1) : Math.round(k))),
						near = nearest(a, lang);
					const text = [
						near,
						t("about {0} × {1} km", w, h),
						a.done ? human(a.bytes) : t("Not finished"),
						new Date(a.at).toLocaleDateString(lang),
						...(old ? [t("Newer map data is saved elsewhere")] : []),
					]
						.filter(Boolean)
						.join(" · ");
					const again = !a.done || old ? [button2(a.done ? "Update" : "Continue", () => begin(a.box, a.zoom, a.id))] : [];
					return make(
						"li",
						{},
						make("p", { textContent: text }),
						make(
							"div",
							{ className: "row" },
							button2("Go", () => {
								back();
								void globe.goTo("earth", { lon: a.box.lon, lat: a.box.lat, zoom: a.zoom, pitch: 0, bearing: 0 });
							}),
							...again,
							button2("Delete", () => void drop(a)),
						),
					);
				}),
		);
		for (const b of list.querySelectorAll("button")) b.disabled = !!worker;
	};
	const drop = async (a: Area): Promise<void> => {
		if (worker) return;
		await dropArea(a.id);
		await sweep();
		await load();
		rows();
		if (!all.length) {
			await dropApp();
			await (await navigator.serviceWorker.getRegistration(document.baseURI))?.unregister();
		} // 使わなくなったら跡を残さない
	};
	const fail = (e: string): void => {
		stop();
		void load().then(() => {
			rows();
			offer();
			say(t("Saving failed: {0}", e));
		});
	};
	const begin = (b: Box, zoom: number, id?: string): void => {
		stop();
		const w = (worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })),
			cancel = button2("Cancel", () => {
				stop();
				void load().then(() => {
					rows();
					offer();
				});
			});
		acts.replaceChildren(cancel);
		bar.hidden = false;
		bar.value = 0;
		say(t("Checking the size… {0}%", 0));
		rows();
		w.onerror = (e) => fail(e.message || "worker");
		w.onmessage = async ({ data: m }: MessageEvent<Report>) => {
			if (m.type === "planning") {
				bar.value = m.done / m.total;
				say(t("Checking the size… {0}%", Math.floor((100 * m.done) / m.total)));
			} else if (m.type === "planned") {
				bar.hidden = true;
				const e = await navigator.storage?.estimate?.().catch(() => null),
					free = e?.quota ? e.quota - (e.usage ?? 0) : null;
				if (worker !== w) return;
				say(
					free === null
						? t("{0} to download.", human(m.bytes))
						: free < m.bytes * 1.1
							? `${t("{0} to download.", human(m.bytes))} ${t("There is not enough free space.")}`
							: t("{0} to download. {1} free on this device.", human(m.bytes), human(free)),
				);
				const go = button2(
					"Save",
					() => {
						void navigator.storage?.persist?.();
						bar.hidden = false;
						bar.value = 0;
						acts.replaceChildren(cancel);
						w.postMessage({ type: "save" } satisfies Order);
					},
					"main",
				);
				go.disabled = free !== null && free < m.bytes * 1.1;
				acts.replaceChildren(go, cancel);
			} else if (m.type === "saving") {
				bar.value = m.total ? m.done / m.total : 1;
				say(t("Saving… {0} of {1}", human(m.done), human(m.total)));
			} else if (m.type === "error") fail(m.message);
			else {
				stop();
				try {
					await navigator.serviceWorker.register(abs("sw.js"), { updateViaCache: "none" });
					await packApp();
				} catch (e) {
					fail((e as Error).message);
					return;
				}
				await load();
				rows();
				offer();
				say(
					t("Saved. The map now opens here without a connection.") +
						(navigator.serviceWorker.controller ? "" : " " + t("The next load of this page starts using it.")),
				);
			}
		};
		w.postMessage({ type: "plan", sources: src, box: b, zoom, dpr: Math.max(2, devicePixelRatio), files, id } satisfies Order);
	};
	const toggle = (): void => {
		const open = box.hidden;
		box.hidden = !open;
		button.ariaExpanded = String(open);
		if (open)
			void load().then(() => {
				rows();
				offer();
			});
	};
	globe.on("idle", () => {
		if (!box.hidden) offer();
	});
	globe.on("body", () => {
		if (!box.hidden) offer();
	});
	await load();
	if (navigator.serviceWorker.controller && navigator.onLine) void packApp().catch((e) => console.warn("offline app:", e)); // 頁の新しい版を写しておく
	return { toggle };
}
/** 範囲の中心に一番近い町の名前 */
function nearest(a: Area, lang: string): string {
	let best: SavedPlace | null = null,
		far = Infinity;
	const c = Math.cos((a.box.lat * Math.PI) / 180);
	for (const p of a.places)
		if (/^(city|town|suburb|station)$/.test(p.kind)) {
			const d = Math.hypot((p.lon - a.box.lon) * c, p.lat - a.box.lat);
			if (d < far) {
				far = d;
				best = p;
			}
		}
	return best ? (/^(ja|zh|ko)$/.test(lang) ? best.name : (best.en ?? best.name)) : `${a.box.lat.toFixed(2)}, ${a.box.lon.toFixed(2)}`;
}
