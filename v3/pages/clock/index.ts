// 世界時計（v2 の /globe/clock）：地球儀の上で「その場所がいま何時か」を見せる。
// 乗せる＝その時間帯の時刻。Shift を押す間（か「国」を選ぶと）＝その国の時間帯の一覧。押す＝盤に留める。盤の棒で時刻を動かすと、夏時間も夜の側も一緒に動く。
// 時間帯の面と国の形は tools/make-clock.mjs が作る。時刻と夏時間は、ブラウザの Intl が決める。
import { focusOn } from "../../data/focus.ts";
import type { FocusShape } from "../../data/focus.ts";
import { inside } from "../../data/bake.ts";
import { dataLayers } from "../../data/index.ts";
import { readGeoPBF } from "../../src/geopbf.ts";
import type { Shape } from "../../src/geopbf.ts";
import { asset } from "../../src/home.ts";
import { make } from "../../part/index.ts";
import { buildPanel, startPage, wholeEarth } from "../page.ts";
import type { Page } from "../page.ts";
import { cityOf, createResolver, describe, groupZones } from "./zones.ts";
import type { Described } from "./zones.ts";
import ZONES from "./zones.json";
import "./clock.css";

const TABLE = ZONES as unknown as Record<string, string[]>;
/** 隣り合う面が違う色になる塗り分け（Natural Earth の map_color8） */
const COLORS = [
	[232, 195, 122],
	[156, 201, 168],
	[169, 185, 230],
	[230, 169, 169],
	[201, 176, 224],
	[159, 211, 214],
	[227, 185, 143],
	[185, 207, 138],
];
interface Area {
	props: Record<string, unknown>;
	box: [number, number, number, number];
	shape: FocusShape & { coordinates: number[][][][] };
	has(lon: number, lat: number): boolean;
}
const pairs = (r: Float64Array): number[][] => {
	const out = Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]]);
	return [...out, out[0]];
};
function area({ parts, outer = [0], props }: Shape): Area {
	const rings = parts.map(pairs),
		box: Area["box"] = [180, 90, -180, -90];
	for (const [x, y] of rings.flat()) {
		box[0] = Math.min(box[0], x);
		box[1] = Math.min(box[1], y);
		box[2] = Math.max(box[2], x);
		box[3] = Math.max(box[3], y);
	}
	const coordinates = outer.map((a, i) => rings.slice(a, outer[i + 1])),
		tests = coordinates.map(inside);
	return {
		props,
		box,
		shape: { type: "MultiPolygon", coordinates },
		has: (x, y) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && tests.some((f) => f(x, y)),
	};
}
const areas = async (file: string): Promise<Area[]> => {
	const r = await fetch(asset(`pages/${file}`));
	if (!r.ok) throw new Error(`${file}: ${r.status}`);
	return readGeoPBF(new Uint8Array(await r.arrayBuffer())).map(area);
};
interface Place {
	at: [number, number];
	zone: Area | null;
	land: Area | null;
}
type Mode = "zone" | "land";

async function clock({ globe, t, lang }: Page): Promise<void> {
	const resolve = createResolver(TABLE),
		now = (): Date => new Date(globe.time),
		hours = new Intl.NumberFormat(lang, { style: "unit", unit: "hour", unitDisplay: "short", maximumFractionDigits: 2 }),
		lands = new Intl.DisplayNames([lang, "en"], { type: "region" }),
		touch = matchMedia("(pointer: coarse)").matches;
	// 盤
	const mine = make("b"),
		mineNote = make("div"),
		status = make("small", { textContent: t("Loading…") }),
		pin = make("div", { className: "pin place" }),
		button = (text: string): HTMLButtonElement => make("button", { type: "button", textContent: text }),
		sides: Record<Mode, HTMLButtonElement> = { zone: button(t("Time zones")), land: button(t("Countries")) },
		slide = make("input", { type: "range", min: "-24", max: "24", step: "0.25", value: "0", ariaLabel: t("Date and time") }),
		today = button(t("Now"));
	buildPanel(
		t("World clock"),
		t,
		make("div", { className: "you" }, make("small", { textContent: t("Your time") }), mine, mineNote),
		make("div", { className: "when" }, slide, today),
		make("div", { className: "switch", role: "group", ariaLabel: t("Show by") }, sides.zone, sides.land),
		make("small", {
			textContent: touch
				? t("Tap the globe to see the time there.")
				: t("Hover over the globe to see the time there. Hold Shift to see a country's time zones. Click to pin."),
		}),
		pin,
		status,
		make(
			"div",
			{},
			make("small", {
				textContent: t(
					"Time zones and countries: Natural Earth. Times and daylight saving: your browser's time zone database (IANA).",
				),
			}),
		),
	);
	const tip = make("div", { id: "tip", className: "place", hidden: true });
	document.body.append(tip);

	let chosen: Mode = "zone",
		shift = false,
		over: { x: number; y: number } | null = null,
		pinned: Place | null = null,
		zones: Area[] = [],
		nations: Area[] = [],
		lit: Area | null = null;
	const mode = (): Mode => (shift ? (chosen === "zone" ? "land" : "zone") : chosen),
		focus = focusOn(globe);

	// 地点 → 見せる物
	const placeOf = ([x, y]: [number, number]): Place | null => {
		const zone = zones.find((a) => a.has(x, y)) ?? null,
			land = nations.find((a) => a.has(x, y)) ?? null;
		return zone || land ? { at: [x, y], zone, land } : null;
	};
	const keyOf = ({ zone, land }: Place) => ({
		a3: (land?.props.a3 as string) ?? null,
		iso2: (land?.props.iso as string) ?? null,
		zone: (zone?.props.zone as number) ?? null,
		tz: (zone?.props.tz as string) ?? null,
	});
	const nameOf = ({ land }: Place): string => {
		if (!land) return t("Open sea");
		return land.props.iso ? (lands.of(land.props.iso as string) ?? String(land.props.name)) : String(land.props.name);
	};
	const here = (): Described | null => describe({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now(), lang);
	const apart = (offset: number): string => {
		const d = offset - (here()?.offset ?? 0);
		if (!d) return t("Same time as you");
		return d > 0 ? t("$1 ahead of you", hours.format(d / 60)) : t("$1 behind you", hours.format(-d / 60));
	};
	const small = (text: string): HTMLElement => make("small", { textContent: text }),
		summer = (d: Described): (Node | string)[] =>
			d.dst ? [" ", make("span", { className: "dst", textContent: t("Daylight saving time") })] : [];
	const oneZone = (p: Place): Node[] => {
		const d = describe(resolve(keyOf(p), now()), now(), lang);
		if (!d) return [];
		return [
			make("div", {}, make("b", { className: "time", textContent: d.time }), " ", small(d.date)),
			// 海の上は名前が UTC±n だけ＝次の行と重なる
			...(d.name !== d.utc || d.dst ? [make("div", {}, d.name, ...summer(d))] : []),
			make("div", {}, small(`${d.utc} · ${apart(d.offset)}`)),
		];
	};
	const rowsOf = (p: Place): Node[] => {
		if (mode() === "zone" || !p.land) return [...oneZone(p), make("div", {}, small(nameOf(p)))];
		const own = resolve(keyOf(p), now()).tz,
			list = new Set(TABLE[p.land.props.iso as string] ?? []);
		if (own) list.add(own);
		const groups = groupZones([...list], now(), lang),
			head = make("div", {}, make("b", { textContent: nameOf(p) }));
		if (groups.length < 2) return [head, ...oneZone(p)];
		head.append(" ", small(t("$1 time zones", groups.length)));
		return [
			head,
			...groups
				.slice(0, 14)
				.map((g) =>
					make(
						"div",
						{ className: "row" },
						make("b", { textContent: g.time }),
						make("span", {}, g.name, ...summer(g), " ", small(`${g.utc} · ${g.zones.slice(0, 3).map(cityOf).join(", ")}`)),
					),
				),
		];
	};

	// 乗せた所の札と、面の縁
	const outline = (p: Place | null): void => {
		const a = p && (mode() === "land" ? (p.land ?? p.zone) : (p.zone ?? p.land));
		if (a === lit) return;
		lit = a;
		focus.outline(a?.shape ?? null, { color: mode() === "land" ? "#ffd873" : "#fff", width: 2 });
	};
	const hover = (): void => {
		const at = over && globe.body === "earth" ? globe.unproject(over.x, over.y) : null,
			p = at && placeOf([at[0], at[1]]);
		tip.hidden = !p;
		outline(p ?? pinned);
		if (!p || !over) return;
		tip.replaceChildren(...rowsOf(p));
		const { offsetWidth: w, offsetHeight: h } = tip;
		tip.style.left = `${over.x + 16 + w > innerWidth ? Math.max(4, over.x - 12 - w) : over.x + 16}px`;
		tip.style.top = `${Math.min(over.y + 16, innerHeight - h - 8)}px`;
	};
	const draw = (): void => {
		const d = here();
		if (d) {
			mine.textContent = d.time;
			mineNote.textContent = `${d.date} · ${d.name} (${d.utc})`;
		}
		for (const m of ["zone", "land"] as const) sides[m].ariaPressed = String(mode() === m);
		pin.replaceChildren(...(pinned ? rowsOf(pinned) : []));
		hover();
	};
	let asked = 0;
	const soon = (): void => {
		asked ||= requestAnimationFrame(() => {
			asked = 0;
			hover();
		});
	};
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch") return;
		over = { x: e.clientX, y: e.clientY };
		soon();
	});
	globe.element.addEventListener("pointerleave", () => {
		over = null;
		soon();
	});
	globe.on("move", soon);
	globe.claim((x, y) => {
		const at = globe.unproject(x, y);
		pinned = at && placeOf([at[0], at[1]]);
		draw();
	});
	const keys = (on: boolean): void => {
		if (shift === on) return;
		shift = on;
		draw();
	};
	addEventListener("keydown", (e) => e.key === "Shift" && keys(true));
	addEventListener("keyup", (e) => e.key === "Shift" && keys(false));
	addEventListener("blur", () => keys(false));
	for (const m of ["zone", "land"] as const)
		sides[m].onclick = () => {
			chosen = m;
			draw();
		};

	// 時刻：棒は今からの差（時間）。地図の時計が動いたら、字も直す
	slide.oninput = () => globe.setTime(+slide.value ? Date.now() + +slide.value * 3600000 : null);
	today.onclick = () => globe.setTime(null);
	let minute = 0;
	const tick = (): void => {
		const m = Math.floor(globe.time / 60000);
		if (m === minute) return;
		minute = m;
		if (document.activeElement !== slide || globe.live) slide.value = String(globe.live ? 0 : (globe.time - Date.now()) / 3600000);
		today.disabled = globe.live;
		draw();
	};
	globe.on("sky", tick);
	setInterval(tick, 1000);
	tick();

	try {
		[zones, nations] = await Promise.all([areas("clock-zones.geopbf"), areas("clock-lands.geopbf")]);
	} catch (e) {
		status.textContent = `${t("Failed to load")}: ${(e as Error).message}`;
		return;
	}
	status.remove();
	await dataLayers(globe).addData(zones, {
		kind: "polygons",
		getPolygon: (a: Area) => a.shape,
		getFillColor: (a: Area) => [...(COLORS[(a.props.color as number) - 1] ?? [255, 255, 255]), 56],
		getLineColor: [80, 90, 110, 140],
		lineWidth: 0.8,
	}).ready;
	draw();
	Object.assign(window, { clockReady: true });
}
// 初めは、見ている人の経度を正面に（UTC との差 1 時間＝15 度）
void startPage(
	"clock.json",
	{ card: false, planets: false, photo: false, view: { lon: -new Date().getTimezoneOffset() / 4, lat: 20, zoom: wholeEarth() } },
	clock,
);
