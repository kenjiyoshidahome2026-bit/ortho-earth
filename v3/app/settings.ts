// 設定の画面：Esc か右上のボタンで開き、もう一度 Esc で閉じる。表示の入り切りや数の設定は、地図の上には置かず、すべてここに足す。1 つの国だけの物（日本のデータ・地理院のタイルなど）は、ここには出さない。
import type { Globe, Shown, ThemeName } from "../src/globe.ts";
import { linked } from "./hud.ts";
import { make } from "../kit/make.ts";
import { sayIn } from "../kit/say.ts";
import { keepLite } from "./lite.ts";
import type { Kit, Tool } from "../kit/menu.ts";
import type { Recent } from "./recent.ts";
import { ZONES, fromWall, wall, zoneName } from "./zone.ts";

const MAC = /Mac/.test(navigator.platform),
	MOD = MAC ? "⌘" : "Ctrl",
	ARROWS = "← ↑ ↓ →";
/** 操作法：[手の動き, 起きる事]。割り当ては src/input.ts。字の無い物（キー）は訳さない */
const TOUCH: [string[], string][] = [
	[["drag"], "pan"],
	[["spread / pinch"], "zoom"],
	[["twist"], "rotate"],
	[["pull up / down"], "3D view"],
	[["long press"], "Menu"],
];
const MOUSE: [string[], string][] = [
	[["drag"], "pan"],
	[["wheel"], "zoom"],
	[["double-click"], "zoom"],
	[[MOD, "wheel"], "rotate"],
	[["right drag"], "3D view"],
	[["right click"], "Menu"],
	[["Shift", "drag"], "zoom to the box"],
	[[ARROWS], "pan"],
	[["Shift", "↑ ↓"], "zoom"],
	[["Shift", "← →"], "rotate"],
	[[MOD, "↑ ↓"], "3D view"],
	[["N"], "North up, flat"],
	[["/"], "Search places and addresses"],
	[["H"], "Instruments"],
	[["M"], "Measure distance and area"],
	[[MOD, "S"], "Save view as image"],
	[[MOD, "P"], "Print plan map"],
	[["Z"], "Full screen"],
	[["@"], "Go to current location (GPS)"],
	[["Esc"], "Settings"],
];
/** words＝英語 → その言語（無ければ英語のまま）。戻り値＝閉じる */
export function buildSettings(
	button: HTMLElement,
	box: HTMLDialogElement,
	list: HTMLElement,
	help: HTMLElement,
	globe: Globe,
	recent: Recent,
	hud: { readonly on: boolean; set(on: boolean): void },
	kit: Kit,
	/** 衛星の絵の束が在る */ pictures: boolean,
	words: Record<string, string>,
	lang: string,
	back: () => void,
): () => void {
	const t = (s: string) => words[s] ?? s,
		pad = (n: number) => String(n).padStart(2, "0"),
		rtl = /^(ar|fa|he|ur)$/.test(lang);
	const row = (name: string, title: string, ...kids: Node[]) =>
		make("div", { className: "row", title }, make("span", { textContent: t(name) }), ...kids);
	const toggle = (name: string, title: string, set: (on: boolean) => void): [HTMLElement, HTMLInputElement] => {
		const i = make("input", { type: "checkbox" });
		i.setAttribute("role", "switch");
		i.onchange = () => set(i.checked);
		return [make("label", { className: "row", title: t(title) }, make("span", { textContent: t(name) }), i), i];
	};
	const label = t("Date and time"),
		day = make("input", { type: "date", min: "1800-01-01", max: "2049-12-31", title: label, ariaLabel: label }),
		hour = make("input", { type: "range", min: "0", max: "1435", step: "5", title: label, ariaLabel: label }),
		clock = make("output"),
		when = make("div", { className: "when" }, hour, clock),
		/** 端末の時間帯。開くたび、ここから始まる */ home = Intl.DateTimeFormat().resolvedOptions().timeZone,
		zones = make("select", { title: t("Time zones"), ariaLabel: t("Time zones") }),
		zone = make("small"),
		where = /* 板には短い名前（JST）だけを見せ、開くと一覧が出る */ make("label", { className: "zone" }, zone, zones),
		now = make("button", { type: "button", textContent: t("Now"), title: t("Back to the current time (follows real time)") });
	const [sunRow, sun] = toggle("Sunlight", "Real sunlight on/off (off = evenly lit everywhere)", (on) => globe.setLight(on)),
		[figuresRow, figures] = toggle("Constellations", "Show / hide constellations and Messier objects", (on) => globe.setFigures(on)),
		[satelliteRow, satellite] = toggle("Satellite images", "Satellite images", (on) => globe.setSatellite(on)),
		[overRow, over] = toggle("Overlay", "", (on) => globe.setOverlays(on)),
		[cloudRow, clouds] = toggle("Clouds", "Clouds", (on) => globe.setClouds(on)),
		[ridgeRow, ridges] = toggle("Mountain shadows", "Mountain shadows", (on) => globe.setRidges(on)),
		[windowRow, windows] = toggle("Lit windows at night", "Lit windows at night", (on) => globe.setWindows(on)),
		taken = /* 雲の観測の時刻 */ make("small"),
		[recentRow, past] = toggle("Recent searches", "Recent searches", (on) => recent.set(on));
	recentRow.hidden = !recent.usable;
	const [hudRow, gauges] = toggle("Instruments", "", (on) => hud.set(on));
	const [liteRow, lite] = toggle("Low-spec mode", "Fewer distant buildings and trees, for smoother motion", (on) => {
		keepLite(on, globe.liteDefault);
		globe.setLite(on === globe.liteDefault ? null : on);
	});
	const [flatRow, flat] = toggle("Equal Earth", "Flat world map", (on) => {
		close();
		void globe.setFlat(on);
	}); // 開いて平らになる所が見えるよう、画面を閉じる
	const notes = make(
		"details",
		{ className: "notes" },
		make("summary", { textContent: t("Sources and notes") }),
		...globe.overlayNotes.map((n) => make("p", { dir: "auto" }, ...linked(n))),
	);
	const front = make("button", { type: "button" }),
		far = make("button", { type: "button", textContent: t("Far side") }),
		faces = /* 他の星の分は、情報の札（body.ts）に在る */ make("div", { className: "row" }, front, far);
	let plan: HTMLElement | undefined;
	const tool = (name: string, id: Tool): HTMLButtonElement => {
			const b = make("button", { type: "button", textContent: t(name) });
			b.onclick = () => {
				close();
				if (!kit.active(id)) kit.toggle(id);
			};
			return b;
		},
		slope = tool("Elevation profile", "profile"),
		shady = tool("Sun & shadow", "shade"),
		seen = tool("Visibility", "sight"),
		finder = tool("Find satellite imagery (date, clouds)", "satellite"),
		pair = tool("Compare two maps", "compare"),
		draw = tool("Draw and edit shapes", "edit"),
		tools = make(
			"div",
			{ className: "row tools" },
			tool("Measure distance and area", "measure"),
			slope,
			shady,
			seen,
			finder,
			pair,
			draw,
			...kit.offers.map(([id, name]) => {
				const b = make("button", { type: "button", textContent: t(name) });
				b.onclick = () => {
					close();
					kit.once(id);
				};
				if (id === "print") plan = b;
				return b;
			}),
		);
	// 配色と、表示の入り切り。色の見本は、陸・水・道の 3 色
	const theme = (
			[
				["Standard", null, "#f2efe8", "#b2cad9", "#e0a66f"],
				["Blank map", "mono", "#f6f6f4", "#e2e6ea", "#b4b4b1"],
				["Dark", "dark", "#191d24", "#2b6d80", "#3f6fd8"],
				["Topographic", "topo", "#fefeff", "#bed2ff", "#3d9738"],
				["Sepia", "sepia", "#f0e6d3", "#b9c8c1", "#5f82a0"],
			] as [string, ThemeName | null, string, string, string][]
		).map(([name, id, a, b, c]) => {
			const dot = make("i", { ariaHidden: "true" });
			dot.style.background = `linear-gradient(90deg, ${a} 40%, ${c} 40% 60%, ${b} 60%)`;
			const el = make("button", { type: "button" }, dot, t(name));
			el.onclick = () => globe.setTheme(id);
			return { id, el };
		}),
		themes = make("div", { className: "chips", role: "group", ariaLabel: t("Color themes") }, ...theme.map((k) => k.el));
	const layer = (
		[
			["Places", "place"],
			["Roads", "road"],
			["Rail", "rail"],
			["Contours", "contour"],
			["Route numbers", "shield"],
		] as [string, keyof Shown][]
	).map(([name, id]) => {
		const [el, i] = toggle(name, name, (on) => globe.setShown({ [id]: on }));
		return { id, el, i };
	});
	const shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	button.title = `${t("Settings")} (Esc)`;
	button.ariaLabel = box.ariaLabel = t("Settings");
	box.dir = rtl ? "rtl" : "ltr";
	cloudRow.firstElementChild!.append(taken);
	overRow.classList.add("wide"); // 名前が長くなる
	box.prepend(make("header", {}, make("h2", { textContent: t("Settings") }), shut)); // 星の並びは、この見出しのすぐ下（index.html）
	// スイッチ（label）は 2 列に並び、他の物は横いっぱい（style.css の #options）
	list.replaceChildren(
		row("Date and time", "", day, where, now),
		when,
		themes,
		overRow,
		notes,
		...layer.map((k) => k.el),
		sunRow,
		ridgeRow,
		windowRow,
		figuresRow,
		satelliteRow,
		flatRow,
		cloudRow,
		liteRow,
		recentRow,
		hudRow,
		faces,
		tools,
	);
	help.replaceChildren(
		make("summary", { textContent: t("Controls") }),
		make(
			"dl",
			{},
			...(matchMedia("(pointer: coarse)").matches ? TOUCH : MOUSE).flatMap(([by, does]) => [
				make("dt", {}, ...by.flatMap((k, i) => [...(i ? ["＋"] : []), make("kbd", { textContent: t(k) })])),
				make("dd", { textContent: t(does) }),
			]),
		),
	);

	let tz = home,
		editing = false,
		sliding = false,
		wait: ReturnType<typeof setTimeout> | undefined;
	const show = (): void => {
		button.classList.toggle("changed", !globe.live); // 時刻を止めている間は、ボタンに印を付ける
		if (!box.open) return;
		const { body } = globe;
		const { day: date, minutes: at } = wall(globe.time, tz);
		if (!editing) day.value = date;
		if (!sliding) hour.value = String(at);
		clock.textContent = hour.ariaValueText = `${pad(Math.floor(at / 60))}:${pad(at % 60)}`;
		zone.textContent = zoneName(globe.time, tz, lang, "short");
		now.ariaPressed = String(globe.live);
		sun.checked = globe.light;
		ridges.checked = globe.ridges;
		windows.checked = globe.windows;
		figures.checked = globe.figures;
		satellite.checked = globe.satellite;
		over.checked = globe.overlays;
		overRow.firstElementChild!.textContent =
			[...globe.overlayNames, globe.mercator?.name, globe.local?.name].filter(Boolean).join(" · ") || sayIn(lang)("Overlay");
		clouds.checked = globe.clouds;
		cloudRow.firstElementChild!.firstChild!.nodeValue = t(globe.live ? "Live clouds" : "Clouds"); // 時刻を動かしている間は、その時刻の雲
		{
			const seen = globe.cloudTimes;
			taken.textContent = seen
				? t("Images for $1").replace(
						"$1",
						new Intl.DateTimeFormat(lang, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(
							seen[1],
						),
					)
				: globe.cloudsSettled
					? t("Could not load cloud images")
					: "";
		}
		flat.checked = globe.flat;
		lite.checked = globe.lite;
		past.checked = recent.on;
		gauges.checked = hud.on;
		sunRow.title = t(
			body === "moon"
				? "Real sunlight + earthshine on/off (off = evenly lit everywhere)"
				: "Real sunlight on/off (off = evenly lit everywhere)",
		);
		themes.hidden = finder.hidden = pair.hidden = body !== "earth";
		for (const { id, el } of theme) el.ariaPressed = String(globe.theme === id);
		for (const { id, el, i } of layer) {
			el.hidden = body !== "earth";
			i.checked = globe.shown[id];
		}
		if (plan) plan.hidden = globe.flat;
		shady.hidden = seen.hidden = globe.flat || globe.body !== "earth";
		slope.hidden = globe.heightAt([globe.view.lon, globe.view.lat]) === null;
		front.textContent = t("Day side");
		sunRow.hidden = body === "sun";
		ridgeRow.hidden = !globe.ridgeable;
		windowRow.hidden = body !== "earth" || !globe.light || globe.flat;
		figuresRow.hidden = globe.flat;
		faces.hidden = body !== "earth" || globe.view.zoom > 3.2;
		cloudRow.hidden = flatRow.hidden = body !== "earth";
		overRow.hidden = !(globe.overlayNames.length || globe.local || globe.mercator) || body !== "earth";
		notes.hidden = overRow.hidden || !globe.overlayNotes.length;
		satelliteRow.hidden = !pictures || !!globe.theme || body !== "earth";
	};
	/** 手元の時刻で、日にちと 0 時からの分を合わせる。日にちが打ちかけなら何もしない */
	const apply = (minutes: number): void => {
		if (!day.validity.valid || !day.value) return;
		const v = fromWall(day.value, minutes, tz);
		if (v !== globe.time) globe.setTime(v);
	};
	const kept = (): number => wall(globe.time, tz).minutes; // 日にちだけを変える時は、時刻をそのまま使う
	/** 時間帯の一覧：端末の時間帯が一番上。夏時間で名前が変わるので、開くたびに書く */
	const listZones = (): void =>
		zones.replaceChildren(
			...[home, ...ZONES.filter((z) => z !== home)].map((value) =>
				make("option", {
					value,
					selected: value === tz,
					textContent: `${zoneName(globe.time, value, lang, "long")} (${zoneName(globe.time, value, "en", "shortOffset")})`,
				}),
			),
		);
	zones.onchange = () => {
		tz = zones.value;
		editing = false;
		show();
	}; // 時刻はそのまま、読み方だけが変わる
	const close = (): void => box.close(),
		open = (): void => {
			tz = home;
			listZones();
			box.showModal();
			box.focus();
			show();
		};
	day.onfocus = () => {
		editing = true;
	};
	day.onblur = () => {
		editing = false;
		show();
	};
	day.oninput = () => {
		clearTimeout(wait);
		wait = setTimeout(() => apply(kept()), 300);
	};
	hour.oninput = () => {
		sliding = true;
		apply(+hour.value);
	};
	hour.onchange = () => {
		sliding = false;
		show();
	}; // 引いている間も、昼と夜が動く
	now.onclick = () => {
		editing = false;
		globe.setTime(null);
	};
	front.onclick = () => void globe.showFace();
	far.onclick = () => void globe.showFace(true);
	button.onclick = (e) => {
		e.stopPropagation();
		open();
	};
	shut.onclick = close;
	box.onclose = () => {
		editing = false;
		if (!document.activeElement?.closest("input, textarea")) back();
	}; // close は遅れて届く。もう検索の欄へ移っていたら、焦点を奪わない
	box.addEventListener("pointerdown", (e) => {
		const r = box.getBoundingClientRect();
		if (e.target === box && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) close();
	}); // 外を押しても閉じる
	// 検索の欄・出典・建物の札が開いている時の Esc は、先にそれを閉じる（閉じた側が preventDefault する）。開いている時の Esc は dialog が自分で閉じる
	addEventListener("keydown", (e) => {
		if (
			e.key === "Escape" &&
			!e.defaultPrevented &&
			!e.repeat &&
			!e.isComposing &&
			!document.querySelector("dialog[open]") &&
			!document.body.classList.contains("editing")
		) {
			e.preventDefault();
			open();
		}
	});
	globe.on("sky", show);
	globe.on("body", show);
	setInterval(() => {
		if (box.open && globe.live && !document.hidden) show();
	}, 30e3);
	show();
	return close;
}
