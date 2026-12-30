// 頁：地球儀を開き、URL・ボタン・縮尺・出典をつなぐ。
// ?src=<URL>＝手元の束（map/ dem/ places/ buildings/ を並べたフォルダ）・?lang=<言語>・?flat=1（平らな世界地図）・#zoom/lat/lon/45t/30r・#moon/zoom/lat/lon（地球の他の星）・/t=2026-12-28T00:00Z（時刻）・?light=0（太陽光を切る）・?sat=0（引いた時も Sentinel-2 を使わず地図のまま）・?lite=1・0（低スペックモード。無ければ、設定で選んだ値か、端末の力を見て決める）・?figures=1（星座線）・?c=mono・dark・sepia（配色）・?l=place,road,rail,contour,shield（出す物）・?r=gsi-photo,flood-max（公共の画像タイル）・?hud=1（計器の盤。mini＝畳んで）・?scene=<URL>（シーン台本）・?over=<URL>（重ねる GeoPBF のタイル＝`geopbf equalsplit` のフォルダ。いくつでも）・?g=<URL>（開けるファイルならどれでも。フィーチャーサービスも。模型は &at=経度,緯度[,向き[,倍率]] に置く）
import { DEFAULT, NoWebGPU, buildHash, createGlobe, folder, layersToText, parseHash, parseLayers, themeOf } from "../src/globe.ts";
import { TERRAINS } from "../src/bodies.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { View } from "../src/globe.ts";
import { Finder } from "./find.ts";
import { Recent } from "./recent.ts";
import { buildSearch } from "./search.ts";
import { buildPick } from "./pick.ts";
import { buildFacts } from "./body.ts";
import { buildBodies, showCredit, showScale } from "./hud.ts";
import { liteChoice } from "./lite.ts";
import { buildSettings } from "./settings.ts";
import { buildHere } from "../kit/here.ts";
import { loadWords, sayIn } from "../kit/say.ts";
import { buildKit } from "../kit/menu.ts";
import { idsOf, parseIds, stack } from "../kit/rasters.ts";
import { buildCard } from "../drop/card.ts";
import { remote } from "../drop/remote.ts";
import type { Openers } from "../drop/zone.ts";
import { benchSeconds, strangers } from "./params.ts";

const $ = (id: string): HTMLElement => document.getElementById(id)!,
	q = new URLSearchParams(location.search),
	src = q.get("src"),
	lang = (q.get("lang") ?? navigator.language).split("-")[0].toLowerCase(),
	t = sayIn(lang),
	worded = loadWords(lang).then(() => {
		const name = (el: Element | null, text: string): void => el?.setAttribute("aria-label", t(text));
		name($("globe"), "Globe");
		name($("bodies"), "Solar System");
		name($("here"), "My location");
		$("here").title = t("My location");
		const c = document.getElementById("cover");
		if (c) c.querySelector("b")!.textContent = t("Loading EqualTiles...");
	});
document.documentElement.lang = lang;
{
	const odd = strangers(q);
	if (odd.length) console.warn(`[v3] unknown URL parameters: ${odd.join(", ")} (the list is in v3/docs/url.md)`);
}
const say = (text: string): void => {
	$("message").textContent = text;
	$("message").hidden = !text;
};
/** 開いた時の幕を上げる */
const lift = (): void => {
	const c = $("cover");
	c.classList.add("gone");
	setTimeout(() => c.remove(), 500);
};
let trouble = "";
try {
	const at = parseHash(location.hash),
		base = src
			? {
					...folder(src),
					world: "world/",
					...(src === "demo" && { models: "demo/models/", satellite: "demo/satellite/" }),
					bodies:
						src === "demo"
							? { moon: { dem: "demo/moon-dem/", color: "demo/moon-color/", credit: [{ text: "Made-up Moon for tests" }] } }
							: TERRAINS,
				}
			: DEFAULT,
		overlays = q.getAll("over").map((url) => ({ url })),
		relief = q.get("dem")
			? await Promise.all([import("../drop/relief.ts"), import("../drop/egm96.bin?url")])
					.then(([k, u]) => k.fromQuery(q, location.href, new URL(u.default, location.href).href))
					.catch((e: Error) => {
						trouble = e.message;
						return null;
					})
			: null,
		sources = { ...base, ...(overlays.length && { overlays }), ...(relief && { relief }) },
		start = (target: HTMLElement, at: ReturnType<typeof parseHash> | View | null) =>
			createGlobe({
				target,
				view: at ?? {},
				...(at && "body" in at && { body: at.body, time: at.time }),
				light: q.get("light") !== "0",
				satellite: q.get("sat") !== "0",
				lite: liteChoice(q),
				sources,
				lang: q.get("lang") ?? undefined,
			}),
		[globe] = await Promise.all([start($("globe"), at), worded]);
	if (themeOf(q.get("c"))) globe.setTheme(themeOf(q.get("c")));
	if (q.has("l")) globe.setShown(parseLayers(q.get("l")));
	// 施設と地形の名前（日本だけ）は、使う時に読む
	let named = false;
	const naming = (): void => {
		const s = globe.shown;
		if (named || (!s.facility && !s.landform)) return;
		named = true;
		void import("../japan/names.ts").then(
			(k) => k.names(globe),
			(e) => {
				named = false;
				console.warn(e);
			},
		);
	};
	globe.on("sky", naming);
	naming();
	const onView = (): void => {
		const v = globe.view,
			arrow = $("north").querySelector("svg")!;
		arrow.style.transform = `perspective(60px) rotateX(${v.pitch}deg) rotate(${-v.bearing}deg)`; // 針も地面と一緒に寝る
		showScale($("scale"), metersPerPixel(v.zoom), v.zoom);
	};
	const shown = globe.setFlat(q.get("flat") === "1", true);
	void shown.then(() => globe.ready((n) => $("cover").style.setProperty("--share", String(n)))).finally(lift);
	globe.on("move", onView);
	onView();
	globe.on("idle", (v) => history.replaceState(null, "", buildHash(v, globe.body, globe.live ? undefined : globe.time))); // 止まってから書く（動く間に書くと Android で引っ掛かる）
	const bad = (why: string): void => say(t("Could not open the elevation: {0}", why));
	globe.on("error", (e) => {
		console.warn(e);
		if (/device|GPU/i.test(e)) say(t("The GPU stopped. Please reload the page."));
		else if (e.startsWith("elevation: ")) bad(e.slice(11));
	});
	if (trouble) bad(trouble);
	addEventListener("hashchange", () => {
		const v = parseHash(location.hash);
		if (v) {
			globe.jumpTo(v, v.body ?? "earth");
			globe.setTime(v.time ?? null);
		}
	});
	const [names, words] = (await Promise.all([
		globe.names(),
		lang === "en"
			? {}
			: fetch("sky/ui.json")
					.then((r) => r.json())
					.then(
						(u) => u[lang] ?? {},
						() => ({}),
					),
	])) as [Record<string, string>, Record<string, string>];
	const finder = new Finder(lang, names, () => globe.body),
		recent = new Recent();
	buildSearch(
		$("find"),
		$("search"),
		globe,
		finder,
		recent,
		words,
		() => $("globe").focus({ preventScroll: true }),
		(id) => tell(id),
	);
	buildPick($("picked"), globe, words, lang, !src);
	const tell = buildFacts($("facts"), globe, names, words, lang);
	// 計器の盤（status.ts）は、使う人だけが読む。入り切りと畳んだかは URL に残す
	const panel = { box: $("hud"), built: null as Promise<void> | null },
		hud = {
			get on() {
				return !panel.box.hidden;
			},
			set(on: boolean, open = innerWidth >= 600 && innerHeight >= 600) {
				const keep = (how: string | null): void => {
					const u = new URL(location.href);
					if (how) u.searchParams.set("hud", how);
					else u.searchParams.delete("hud");
					history.replaceState(null, "", u);
				};
				panel.box.hidden = !on;
				if (!on) {
					keep(null);
					return;
				}
				if (!panel.built) {
					keep(open ? "1" : "mini");
					panel.built = import("./status.ts").then(
						(m) => m.buildStatus(panel.box, globe, words, lang, open, (how) => keep(how === null ? null : how ? "1" : "mini")),
						(e) => {
							panel.built = null;
							panel.box.hidden = true;
							say(String(e.message));
						},
					);
				} else keep(panel.box.querySelector("details")?.open ? "1" : "mini");
			},
		};
	if (q.get("hud")) hud.set(true, q.get("hud") !== "mini");
	addEventListener("keydown", (e) => {
		if (
			e.key.toLowerCase() === "h" &&
			!document.body.classList.contains("editing") &&
			!e.metaKey &&
			!e.ctrlKey &&
			!e.altKey &&
			!e.repeat &&
			!e.isComposing &&
			!document.querySelector("dialog[open]") &&
			!(e.target as Element).closest?.("input, textarea, select")
		)
			hud.set(!hud.on);
	});
	const kit = buildKit(
		$("globe"),
		globe,
		lang,
		say,
		(el) => start(el, globe.view),
		() => open(),
	);
	const close = buildSettings(
			$("gear"),
			$("settings") as HTMLDialogElement,
			$("options"),
			$("help"),
			globe,
			hud,
			kit,
			!!sources.satellite,
			words,
			lang,
			() => $("globe").focus({ preventScroll: true }),
		),
		mark = buildBodies($("bodies"), names, (id) => {
			close();
			if (id === globe.body) tell(id);
			void globe.goTo(id);
		});
	buildCard($("touched"), globe, lang);
	// ファイルを開く口（drop/zone.ts と、その先の読み手）は、使う時に読む：設定を開いた時・ファイルを掴んで来た時・URL や道具が頼んだ時
	let opened: Promise<Openers> | null = null,
		built = false;
	const zone = () => import("../drop/zone.ts"),
		open = (): Promise<Openers> =>
			(opened ??= zone()
				.then((k) => {
					const o = k.buildDrop($("files"), globe, lang, say, () => close(), kit.nations);
					built = true;
					return o;
				})
				.catch((e: Error) => {
					opened = null;
					say(e.message);
					throw e;
				}));
	new MutationObserver(() => {
		if (($("settings") as HTMLDialogElement).open) void open().catch(() => {});
	}).observe($("settings"), { attributes: true, attributeFilter: ["open"] });
	// 読み終わる前に落ちたファイルは、ここで受けて渡す（読んだ後は、口が自分で受ける）
	for (const type of ["dragenter", "dragover", "drop"] as const)
		addEventListener(type, (e) => {
			if (built || !e.dataTransfer?.types.includes("Files")) return;
			e.preventDefault();
			if (type !== "drop") {
				void open().catch(() => {});
				return;
			}
			const files = [...e.dataTransfer.files],
				p = globe.body === "earth" ? globe.unproject(e.clientX, e.clientY) : null;
			void open().then(
				(o) => o.drop(files, p ? [p[0], p[1]] : undefined),
				() => {},
			);
		});
	const gate = (spec: string, f: (u: URL) => Promise<void>): void => {
		try {
			void f(remote(spec, location.href));
		} catch (e) {
			say((e as Error).message);
		}
	};
	// 点群（?copc=<URL>&copcattr=<出典>）
	if (q.get("copc"))
		gate(q.get("copc")!, (u) =>
			open().then((o) => o.cloud(u.href, q.get("copcattr")?.slice(0, 200) || (u.host === location.host ? undefined : u.host), !!at)),
		);
	// 3D Tiles（?tiles3d=<tileset.json>）と I3S（?i3s=<SceneServer>）と、EqualTiles の円盤の束（?surfels=<フォルダー>）。&t3dh=<m>＝書いてある高さに、そのまま足す（無ければ、楕円体の高さを標高に直す）
	for (const [k, kind] of [
		["tiles3d", "3dtiles"],
		["i3s", "i3s"],
		["surfels", "surfels"],
	] as const)
		if (q.get(k))
			gate(q.get(k)!, (u) =>
				open().then((o) =>
					o.tree(
						{ tree: u.href, kind, lift: q.get("t3dh") === null ? null : Number(q.get("t3dh")) || 0 },
						u.host === location.host ? undefined : u.host,
						!!at,
					),
				),
			);
	// シーン台本（?scene=<.scenes の URL>）
	if (q.get("scene")) gate(q.get("scene")!, (u) => open().then((o) => o.url(u.href, null, true)));
	if (q.get("choro") || q.get("csv")) kit.toggle("nations");
	if (q.has("edit")) kit.toggle("edit");
	else if (q.get("g")) {
		const [lon, lat, heading, scale] = (q.get("at") ?? "").split(",").map(Number);
		gate(q.get("g")!, (u) =>
			open().then((o) =>
				o.url(
					u.href,
					q.get("at") && Math.abs(lon) <= 360 && Math.abs(lat) <= 90
						? { lon, lat, heading: heading || 0, scale: scale > 0 ? scale : 1 }
						: null,
					!!at,
				),
			),
		);
	}
	// 公共の画像タイル（?r=gsi-photo,flood-max。名前は kit/rasters.ts）
	if (q.get("r")) globe.setMercator(stack(parseIds(q.get("r")), (s) => words[s] ?? s));
	// メルカトルのタイル（?xyz= ・?pmtiles= ・?cog= ・?wms= ・?wmts= ・?iiif=）。視点が URL に無ければ、範囲へ寄る
	if (["xyz", "pmtiles", "cog", "wms", "wmts", "iiif"].some((k) => q.has(k)))
		void import("../drop/tiles.ts")
			.then((k) => k.fromQuery(q))
			.then(async (m) => {
				if (!m) return;
				globe.setMercator(m);
				const v = !at && (await zone()).fitTiles(m, innerWidth, innerHeight);
				if (v) globe.jumpTo({ ...v, pitch: 0, bearing: 0 });
			})
			.catch((e: Error) => say(t("Could not open the tiles: {0}", e.message)));
	// 外の地図の style（?style=<MapLibre の style.json>）
	if (q.get("style"))
		void import("../drop/style.ts")
			.then((k) => k.fromStyle(q.get("style")!, location.href))
			.then(({ tiles, skipped, view }) => {
				globe.setMercator(tiles);
				if (!at && view) globe.jumpTo({ ...view, pitch: 0, bearing: 0 });
				if (!skipped.length) return;
				console.info(`[style] ${tiles.name}: ${skipped.length} layers are not drawn`, skipped);
				say(t("{0}: {1} layers are not drawn", tiles.name, skipped.length));
			})
			.catch((e: Error) => say(t("Could not open the map style: {0}", e.message)));
	// 保存とオフライン（save/）は、使う人だけが読む。保存した物が在る＝Service Worker が付いている時だけ、開いた時にも読む
	if ("serviceWorker" in navigator && "indexedDB" in window) {
		const keep = () => import("../save/panel.ts").then((m) => m.buildSaves($("keep"), $("saves"), globe, sources, finder, lang, close)),
			label = t("Save for offline use");
		let ready: ReturnType<typeof keep> | null = null;
		$("keep").textContent = label;
		$("keep").onclick = () =>
			void (ready ??= keep()).then(
				(p) => p.toggle(),
				(e) => {
					ready = null;
					say(String(e.message));
				},
			);
		if (navigator.serviceWorker.controller) void (ready = keep());
	} else $("keep").hidden = true;
	const onBody = (): void => {
		showCredit($("credit"), globe.attribution, t);
		mark(globe.body);
	};
	globe.on("body", onBody);
	onBody();
	globe.on("sky", (s) => {
		const u = new URL(location.href);
		if (s.light) u.searchParams.delete("light");
		else u.searchParams.set("light", "0");
		if (s.figures) u.searchParams.set("figures", "1");
		else u.searchParams.delete("figures");
		if (s.flat) u.searchParams.set("flat", "1");
		else u.searchParams.delete("flat");
		if (!s.theme) {
			if (sources.satellite && !s.satellite) u.searchParams.set("sat", "0");
			else u.searchParams.delete("sat");
		}
		for (const [k, v] of [
			["c", s.theme],
			["l", layersToText(s.shown)],
			["r", idsOf(globe.mercator).join(",") || null],
		] as const)
			if (v === null) u.searchParams.delete(k);
			else u.searchParams.set(k, v);
		if (s.clouds) u.searchParams.set("clouds", "1");
		else u.searchParams.delete("clouds");
		if (globe.windows) u.searchParams.set("windows", "1");
		else u.searchParams.delete("windows");
		if (globe.ridges) u.searchParams.delete("ridge");
		else u.searchParams.set("ridge", "0");
		u.hash = buildHash(globe.view, globe.body, s.live ? undefined : s.time);
		history.replaceState(null, "", u);
	});
	if (q.get("figures") === "1") globe.setFigures(true);
	if (q.get("clouds") === "1") globe.setClouds(true);
	// 夜の窓明かりには、灯りのにじみも掛ける（低スペックモードでは掛けない）
	let glowing = false;
	globe.on("sky", () => {
		const on = globe.windows && globe.light && !globe.lite;
		if (on === glowing) return;
		glowing = on;
		if (!on) return globe.setFinish(null);
		void import("../kit/finish.ts").then((k) => {
			if (glowing) globe.setFinish(k.finish(k.NIGHT_GLOW));
		});
	});
	if (q.get("windows") === "1") globe.setWindows(true);
	if (q.get("ridge") === "0") globe.setRidges(false);
	$("north").title = $("north").ariaLabel = words["North up, flat"] ?? "North up, flat";
	$("north").onclick = () => void globe.flyTo({ bearing: 0, pitch: 0 }); // 平面と立体は傾きで連続＝切り替えは置かず、ここで平面へ戻す
	buildHere($("here"), $("globe"), globe, say, t("Your location is not available."));
	// キーは地球儀が持つ＝開いた時と、ボタンを押した後に戻す
	$("globe").focus({ preventScroll: true });
	$("tools").addEventListener("click", () => $("globe").focus({ preventScroll: true }));
	(window as unknown as { globe: unknown }).globe = globe; // コンソールから触る
	// 速さを測る（?bench=1・?bench=<1 場面の秒数>）。幕が上がってから始める
	if (q.has("bench"))
		void shown
			.then(() => globe.ready())
			.then(() => import("./bench.ts"))
			.then((k) => k.bench(globe, $("bench"), benchSeconds(q.get("bench")), lang))
			.catch((e: Error) => say(e.message));
} catch (e) {
	console.error(e);
	await worded;
	lift();
	if (e instanceof NoWebGPU) await import("../kit/older.ts").then((k) => k.sayOlder($("message"), lang));
	else say(t("The map could not be opened: {0}", (e as Error).message));
}
