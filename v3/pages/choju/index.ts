// 鳥獣の捕獲記録（v2 の /choju/）：捕獲報告アプリの書き出し 約 1.6 万件を、獣種か大分類の色で。獣種・利用区分・捕獲日で絞る。
// 塗りの丸＝捕獲地点の座標・白抜き＝送信位置か住所の座標。鳥獣保護区（国土数値情報 A15）は点の下。日本語だけの頁で、どの一覧にも載せない（Kenji 2026-10-14）。
// 台帳は、v2 と同じ GitHub Pages の ortho-data。URL：?m=<市区町村コード>
import { dataLayers } from "../../data/index.ts";
import { fit } from "../../drop/zone.ts";
import { make } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import type { Local } from "../../src/overlay.ts";
import { area } from "../areas.ts";
import type { Area } from "../areas.ts";
import { beside, buildPanel, share, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { openShapes } from "../sheet.ts";
import { GROUPS, ORIGINS, SPECIES, USES, capturesOf, groupOf, readCSV, townsOf } from "./records.ts";
import type { Capture } from "./records.ts";
import "../rich.css";

const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/japan/choju/",
	/** 鳥獣保護区の保護区分（1〜4） */ ZONES: [name: string, color: string][] = [
		["鳥獣保護区", "#3f9a62"],
		["特別保護地区", "#1d6b45"],
		["休猟区", "#c59a1c"],
		["特例休猟区", "#cf6f25"],
	],
	BY = ["", "国指定", "県指定"],
	HOME = { lon: 137.5, lat: 36.8, zoom: 5.4 };
type RGBA = [number, number, number, number];
const rgb = (hex: string, alpha = 255): RGBA => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(alpha) as RGBA,
	number = (v: number): string => v.toLocaleString("ja"),
	dashed = (d: number): string => String(d).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");

async function choju({ globe }: Page): Promise<void> {
	globe.setLight(false);
	globe.setShown({ road: false, rail: false });
	const data = dataLayers(globe),
		total = make("b"),
		card = make("div", { className: "detail", hidden: true }),
		body = make("div", { textContent: "読み込み中…" }),
		tip = make("div", { id: "tip", hidden: true }),
		panel = buildPanel("鳥獣の捕獲記録", (s) => s, body);
	panel.classList.add("rich", "choju");
	document.body.append(tip);
	const read = async (file: string): Promise<string> => {
		const r = await fetch(DATA + file, { credentials: "omit" });
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return r.text();
	};
	const failed = (e: Error): HTMLElement => make("p", { role: "alert", textContent: `読み込めませんでした：${e.message}` });
	let texts: string[];
	try {
		texts = await Promise.all([read("captures.csv"), read("munis.csv")]);
	} catch (e) {
		body.replaceChildren(failed(e as Error));
		throw e;
	}
	const captures = capturesOf(readCSV(texts[0])),
		towns = townsOf(readCSV(texts[1]), captures),
		townOf = new Map(towns.map((t) => [t.code, t])),
		where = (c: Capture): string => {
			const t = townOf.get(c.code);
			return t ? t.pref + t.name : c.code;
		},
		first = captures.reduce((a, c) => Math.min(a, c.day), Infinity),
		last = captures.reduce((a, c) => Math.max(a, c.day), 0);

	// 絞り込み
	const kinds = new Set(SPECIES.keys()),
		uses = new Set(USES.keys()),
		zones = new Set(ZONES.keys());
	let from = first,
		to = last,
		grouped = false,
		chosen: Capture | null = null,
		shown: Capture[] = [];
	const colorOf = (c: Capture): string => (grouped ? groupOf(c.use).color : SPECIES[c.kind][1]);

	interface Dot {
		at: [number, number];
		color: RGBA;
		r: number;
	}
	const WHITE: RGBA = [255, 255, 255, 235],
		dots = data.addData([] as Dot[], {
			kind: "points",
			getPosition: (d: Dot) => d.at,
			getColor: (d: Dot) => d.color,
			getRadius: (d: Dot) => d.r,
		}),
		radius = (zoom: number): number => (zoom < 8 ? 2.2 + 0.35 * Math.max(0, zoom - 4) : 3.6 + 0.6 * Math.min(4, zoom - 8)),
		step = (zoom: number): number => Math.round(Math.min(12, zoom) * 2);
	let drawn = -1;
	const draw = (): void => {
		const { zoom } = globe.view,
			r = radius(zoom),
			list: Dot[] = [];
		drawn = step(zoom);
		for (const c of shown) {
			const at: Dot["at"] = [c.lon, c.lat],
				color = rgb(colorOf(c), 215);
			if (c.origin) list.push({ at, color, r: r + 0.6 }, { at, color: WHITE, r: r - 0.8 });
			else list.push({ at, color: WHITE, r: r + 0.8 }, { at, color, r });
		}
		if (chosen) {
			const at: Dot["at"] = [chosen.lon, chosen.lat];
			list.push({ at, color: rgb("#d7263d"), r: r + 5 }, { at, color: WHITE, r: r + 2.4 }, { at, color: rgb(colorOf(chosen)), r });
		}
		void dots.setData(list);
	};
	globe.on("move", () => {
		if (step(globe.view.zoom) !== drawn) draw();
	});

	// 盤。数は、ほかの絞り込みに合う物を数える
	const counts: (() => void)[] = [],
		inDays = (c: Capture): boolean => c.day >= from && c.day <= to;
	const apply = (): void => {
		shown = captures.filter((c) => inDays(c) && kinds.has(c.kind) && uses.has(c.use));
		total.textContent = number(shown.length);
		for (const f of counts) f();
		draw();
	};
	const check = (
		text: string,
		color: string | null,
		set: Set<number>,
		ids: number[],
		run: () => void,
		count?: () => number,
	): HTMLElement => {
		const box = make("input", { type: "checkbox" }),
			n = make("small"),
			sw = make("i", { className: "sw" });
		if (color) sw.style.background = color;
		counts.push(() => {
			const on = ids.filter((i) => set.has(i)).length;
			box.checked = on === ids.length;
			box.indeterminate = on > 0 && on < ids.length;
			n.textContent = count ? number(count()) : "";
		});
		box.onchange = () => {
			for (const i of ids) box.checked ? set.add(i) : set.delete(i);
			run();
		};
		return make("label", {}, box, sw, text, n);
	};
	const every = (on: boolean): HTMLElement =>
		make("button", {
			type: "button",
			textContent: on ? "すべて" : "なし",
			onclick: () => {
				for (const i of SPECIES.keys()) on ? kinds.add(i) : kinds.delete(i);
				apply();
			},
		});
	const day = (label: string, set: (d: number) => void, get: () => number): HTMLElement => {
		const box = make("input", { type: "date", min: dashed(first), max: dashed(last), ariaLabel: label });
		counts.push(() => (box.value = dashed(get())));
		box.onchange = () => {
			if (box.value) set(Math.max(first, Math.min(last, +box.value.replaceAll("-", ""))));
			apply();
		};
		return box;
	};
	const town = make("select", { ariaLabel: "市区町村" }, make("option", { value: "", textContent: "すべての市区町村" })),
		mode = make(
			"select",
			{ ariaLabel: "色分け" },
			make("option", { value: "", textContent: "色分け：獣種" }),
			make("option", { value: "g", textContent: "色分け：大分類（ジビエ／捕獲）" }),
		);
	for (const p of new Set(towns.map((t) => t.pref)))
		town.append(
			make(
				"optgroup",
				{ label: p },
				...towns
					.filter((t) => t.pref === p)
					.map((t) =>
						make("option", {
							value: t.code,
							textContent: `${t.name}（${number(captures.filter((c) => c.code === t.code).length)}）`,
						}),
					),
			),
		);
	/** 市区町村へ飛ぶ。点は絞らない（Kenji 2026-10-14） */
	const goTo = (code: string, fly = true): void => {
		town.value = townOf.has(code) ? code : "";
		share({ m: town.value || null });
		if (!fly) return;
		if (!town.value) return void globe.flyTo({ ...beside(HOME), pitch: 0, bearing: 0 });
		const some = captures.filter((c) => c.code === code),
			lon = some.map((c) => c.lon),
			lat = some.map((c) => c.lat),
			wide = innerWidth > 640,
			v = fit(
				[Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)],
				wide ? innerWidth - 420 : innerWidth,
				wide ? innerHeight : innerHeight * 0.5,
				12,
			);
		void globe.flyTo({ ...beside({ ...v, zoom: Math.max(6, v.zoom - 0.4) }), pitch: 0, bearing: 0 });
	};
	town.onchange = () => goTo(town.value);
	mode.onchange = () => {
		grouped = mode.value === "g";
		draw();
		showCard();
	};
	const zoneState = make("p");
	body.replaceChildren(
		make("small", {
			textContent: `${dashed(first).replaceAll("-", "/")} 〜 ${dashed(last).replaceAll("-", "/")}・${number(towns.length)} 市区町村`,
		}),
		make("div", { className: "row" }, town),
		make("p", {}, total, " 件を表示中"),
		card,
		make("div", { className: "row" }, mode),
		make("h2", { textContent: "獣種" }),
		...SPECIES.map(([name, color], i) =>
			check(name, color, kinds, [i], apply, () => captures.filter((c) => c.kind === i && inDays(c) && uses.has(c.use)).length),
		),
		make("div", { className: "row" }, every(true), every(false)),
		make("h2", { textContent: "大分類・利用区分" }),
		...GROUPS.flatMap((g) =>
			[g.uses, ...g.uses.map((u) => [u])].map((ids, i) =>
				check(
					i ? USES[ids[0]] : g.name,
					i ? null : g.color,
					uses,
					ids,
					apply,
					() => captures.filter((c) => ids.includes(c.use) && inDays(c) && kinds.has(c.kind)).length,
				),
			),
		),
		make("h2", { textContent: "捕獲日" }),
		make(
			"div",
			{ className: "row" },
			day(
				"から",
				(d) => (from = d),
				() => from,
			),
			day(
				"まで",
				(d) => (to = d),
				() => to,
			),
		),
		make("h2", { textContent: "鳥獣保護区" }),
		...ZONES.map(([name, color], i) => check(name, color, zones, [i], () => paintZones())),
		zoneState,
		make("p", {
			textContent:
				"鳥獣保護区は 2015 年度（鳥取県と宮崎県は 2009 年度）の区域で、今の指定とは違うことがあります。出典：「国土数値情報（鳥獣保護区データ）」（国土交通省）を加工して作成。",
		}),
		make("p", {
			textContent:
				"白抜きの点は捕獲地点の座標が無く、送信位置か住所の座標で置いた記録です。獣種と利用区分は書き出しのコードからの推定です。",
		}),
	);

	function choose(c: Capture | null): void {
		chosen = c;
		draw();
		showCard();
	}
	function showCard(): void {
		card.hidden = !chosen;
		if (!chosen) return;
		const c = chosen,
			sw = make("i", { className: "sw" });
		sw.style.background = colorOf(c);
		card.replaceChildren(
			make(
				"header",
				{},
				sw,
				make("b", { textContent: SPECIES[c.kind][0] }),
				make("button", { type: "button", textContent: "×", ariaLabel: "閉じる", onclick: () => choose(null) }),
			),
			make("small", { textContent: c.time }),
			...(
				[
					["市区町村", `${where(c)}（${c.code}）`],
					["大分類", groupOf(c.use).name],
					["利用区分", USES[c.use]],
					["体長", c.length && `${c.length} cm`],
					["体重", c.weight && `${c.weight} kg`],
					["座標", `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}（${ORIGINS[c.origin]}）`],
					["受付番号", c.receipt],
					["捕獲者 ID", c.hunter],
				] as [string, string | null][]
			)
				.filter(([, v]) => v)
				.map(([k, v]) => make("div", { className: "m" }, make("span", { textContent: k }), make("b", { textContent: v! }))),
		);
	}

	// 鳥獣保護区：点を待たせないよう、後から
	let sheet: Local | null = null,
		areas: Area[] = [];
	const paintZones = (): void => {
		for (const f of counts) f();
		globe.setSheet(
			"zones",
			sheet && {
				...sheet,
				mute: true,
				style: {
					by: "k",
					color: null,
					colors: Object.fromEntries([...zones].map((i) => [String(i + 1), ZONES[i][1]])),
					fill: 0.24,
					width: 1,
				},
			},
		);
	};
	const zoned = openShapes(`${DATA}hogoku.geojson`, "k").then(
		({ local, shapes }) => {
			sheet = local;
			areas = shapes.map(area);
			paintZones();
		},
		(e: Error) => zoneState.replaceChildren(failed(e)),
	);

	// 地図の上で：乗せる＝札、押す＝詳しく
	const hit = (at: readonly number[]): Capture | null => {
		const { zoom } = globe.view,
			reach = ((radius(zoom) + 3) * metersPerPixel(zoom)) / 111320,
			kx = Math.cos((at[1] * Math.PI) / 180);
		let best: [number, Capture] | null = null;
		for (const c of shown) {
			const gap = Math.hypot((c.lon - at[0]) * kx, c.lat - at[1]);
			if (gap < reach && (!best || gap <= best[0])) best = [gap, c];
		}
		return best?.[1] ?? null;
	};
	const said = (x: number, y: number): (Node | string)[] | null => {
		const at = globe.unproject(x, y);
		if (!at) return null;
		const c = hit(at),
			line = (textContent: string): HTMLElement => make("div", { textContent });
		if (c)
			return [
				make("b", { textContent: SPECIES[c.kind][0] }),
				` ${c.time}`,
				line(where(c)),
				line(`${groupOf(c.use).name}・${USES[c.use]}`),
				...(c.receipt ? [line(`受付番号 ${c.receipt}`)] : []),
				...(c.hunter ? [line(`捕獲者 ID ${c.hunter}`)] : []),
			];
		const p = areas.find((a) => zones.has(Number(a.props.k) - 1) && a.has(at[0], at[1]))?.props;
		if (!p) return null;
		const date = (v: unknown): string => String(v ?? "").replaceAll("-", "/");
		return [
			make("b", { textContent: String(p.n) }),
			` ${ZONES[Number(p.k) - 1][0]}`,
			line(`${BY[Number(p.a)] ?? ""}・${String(p.y)} 年度のデータ`),
			...(p.d0 || p.d1 ? [line(`指定 ${date(p.d0)} 〜 ${date(p.d1)}`)] : []),
		];
	};
	let frame = 0;
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch" || e.buttons) return void (tip.hidden = true);
		frame ||= requestAnimationFrame(() => {
			frame = 0;
			const s = said(e.clientX, e.clientY);
			tip.hidden = !s;
			if (!s) return;
			tip.replaceChildren(...s);
			tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 260)}px`;
			tip.style.top = `${Math.min(e.clientY + 14, innerHeight - 130)}px`;
		});
	});
	globe.element.addEventListener("pointerleave", () => (tip.hidden = true));
	globe.claim((x, y) => {
		const at = globe.unproject(x, y),
			c = at && hit(at);
		if (c) choose(c);
	});
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && chosen && !(e.target as Element).closest?.("input,select")) choose(null);
	});

	apply();
	const m = new URLSearchParams(location.search).get("m");
	if (m) goTo(m, !location.hash);
	await zoned;
	Object.assign(window, { chojuReady: true });
}
void startPage(null, { card: false, planets: false, photo: false, lang: "ja", view: { ...beside(HOME), pitch: 0 } }, choju);
