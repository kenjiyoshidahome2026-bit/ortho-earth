// 地図の道具の入口（オプション）：右クリック・長押し・メニューのキーで開く一覧と、道具の入り切り。道具の本体と文言は、初めて使う時に読む。
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import type { Beside, Twin } from "./compare.ts";
import type { Words } from "./words.ts";
import type { Openers } from "../drop/zone.ts";
import type { LonLat } from "../src/math.ts";
import type { Menu } from "../edit/open.ts";
import { inJapan } from "../src/signs.ts";

/** これより動いたら、回す・傾ける動き（CSS px）。指は震えるので広め。長押しと見る間（ms） */
const SLOP = 6,
	TOUCH_SLOP = 10,
	HOLD = 550;
export type Tool = "measure" | "profile" | "shade" | "sight" | "satellite" | "compare" | "edit" | "japan" | "walk" | "nations";
/** 他の道具と一緒に使える物の置き場（置き場ごとに 1 つ。左上の札は 1 枚だけ）。残りは、どれか 1 つだけ */
const APART: Partial<Record<Tool, string>> = { satellite: "side", japan: "side", nations: "side", compare: "compare" };
/** 1 度きりの物。save＝画面を絵で保存・print＝平面図・share＝QR コード・full＝全画面 */
export type Once = "save" | "print" | "share" | "full";
const MAC = /Mac/.test(navigator.platform),
	FINE = !matchMedia("(pointer: coarse)").matches;
export interface Kit {
	/** 使う・やめる（使っている物をもう一度＝やめる） */ toggle(tool: Tool): void;
	/** 出せる物だけ：名前とキー */ readonly offers: [Once, string, string][];
	/** 国の塗り分けを開く。file＝塗る CSV */ nations(file: File): void;
	once(what: Once): void;
	active(tool: Tool): boolean;
}
export function buildKit(
	el: HTMLElement,
	globe: Globe,
	lang: string,
	say: (text: string) => void,
	twin: Twin,
	files: () => Promise<Openers>,
): Kit {
	/** 国の塗り分けが開く CSV */ let sheet: File | null = null;
	/** 歩き始める所（一覧を開いた所） */ let foot: LonLat | null = null;
	interface On {
		tool: Tool;
		it: { destroy(): void; open?(f: File): Promise<void> } | null;
	}
	const used = new Map<string, On>(),
		slot = (tool: Tool): string => APART[tool] ?? "hand";
	let lent: Menu | null = null,
		menu: HTMLElement | null = null,
		press: { x: number; y: number; id: number; timer?: ReturnType<typeof setTimeout> } | null = null;
	const words = (): Promise<Words> => import("./words.ts").then((m) => m.wordsOf(lang)),
		focus = (): void => el.focus({ preventScroll: true });
	const stop = (s: string): void => {
		const on = used.get(s);
		used.delete(s);
		on?.it?.destroy();
		if (s === "hand") document.body.classList.remove("kitting");
	};
	const toggle = (tool: Tool): void => {
		const s = slot(tool),
			was = used.get(s)?.tool;
		stop(s);
		if (was === tool) return;
		const me: On = { tool, it: null },
			mine = (): boolean => used.get(s) === me,
			close = (): void => {
				if (mine()) stop(s);
				focus();
			};
		used.set(s, me);
		void (async () => {
			const t = await words(),
				opener = tool === "japan" || tool === "edit" ? await files() : null,
				use =
					tool === "satellite"
						? (await import("./satellite.ts")).satellite
						: tool === "compare"
							? await import("./compare.ts").then(
									(k) => (g: Globe, e: HTMLElement, t: Words, say: (s: string) => void, close: () => void) =>
										k.compare(g, e, twin, t, say, close, () => {
											if (used.get("side")?.tool !== "satellite") toggle("satellite");
										}),
								)
							: tool === "walk"
								? await import("./walk.ts").then(
										(k) => (g: Globe, e: HTMLElement, t: Words, _say: (s: string) => void, close: () => void) =>
											k.walk(g, e, t, close, foot),
									)
								: tool === "nations"
									? await import("../choro/panel.ts").then(
											(k) => (g: Globe, _e: HTMLElement, t: Words, _say: (s: string) => void, close: () => void) => {
												const c = k.choropleth(g, t, lang, close);
												if (sheet) void c.open(sheet);
												sheet = null;
												return c;
											},
										)
									: tool === "japan"
										? await import("../japan/panel.ts").then(
												(k) =>
													(g: Globe, _e: HTMLElement, _t: Words, _say: (s: string) => void, close: () => void) =>
														k.japan(g, opener!, lang, close),
											)
										: tool === "edit"
											? await import("../edit/open.ts").then(
													(k) =>
														(g: Globe, e: HTMLElement, t: Words, say: (s: string) => void, close: () => void) =>
															k.edit(
																g,
																e,
																t,
																say,
																close,
																opener!,
																(m) => {
																	lent = m;
																},
																lang,
															),
												)
											: tool === "measure"
												? (await import("./measure.ts")).measure
												: tool === "profile"
													? (await import("./profile.ts")).profile
													: tool === "shade"
														? (await import("./shade.ts")).shade
														: (await import("./sight.ts")).sight;
			if (!mine()) return;
			me.it = use(globe, el, t, say, close);
			if (s === "hand") document.body.classList.add("kitting");
		})().catch((e: Error) => {
			if (mine()) stop(s);
			say(e.message);
		});
	};
	// 指の端末は、画面の写しも紙も端末の側に在る（v2 と同じ）。全画面を持たないブラウザ（iPhone）では出さない
	const offers: Kit["offers"] = [
		...(FINE
			? ([
					["save", "Save view as image", MAC ? "⌘S" : "Ctrl+S"],
					["print", "Print plan map", MAC ? "⌘P" : "Ctrl+P"],
				] as Kit["offers"])
			: []),
		["share", "Share this view via QR", ""],
		...(document.fullscreenEnabled ? ([["full", "Full screen", "Z"]] as Kit["offers"]) : []),
	];
	const nations = (file: File): void => {
		const on = used.get("side");
		if (on?.tool === "nations" && on.it) return void on.it.open!(file);
		sheet = file;
		if (on?.tool !== "nations") toggle("nations");
	};
	let busy = false;
	const once = (what: Once): void => {
		if (what === "full") {
			void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
			return;
		}
		if (busy) return;
		busy = true;
		void (async () => {
			if (what === "save") await (await import("./shot.ts")).shot(globe, (used.get("compare")?.it as Beside | undefined)?.beside);
			else {
				const t = await words();
				if (what === "share") (await import("./share.ts")).share(globe, t, say);
				else (await import("./print.ts")).print(globe, t);
			}
		})()
			.catch((e: Error) => say(e.message))
			.finally(() => {
				busy = false;
			});
	};
	const shut = (): void => {
		menu?.remove();
		menu = null;
	};
	async function open(x: number, y: number): Promise<void> {
		shut();
		const p = globe.unproject(x, y),
			t = await words();
		shut();
		const { body } = globe;
		const item = (text: string, does: () => void, note = ""): HTMLElement => {
			const b = make(
				"button",
				{ type: "button", role: "menuitem" },
				make("span", { textContent: t(text) }),
				...(note ? [make("small", { textContent: note })] : []),
			);
			b.onclick = () => {
				shut();
				focus();
				does();
			};
			return b;
		};
		const at = p && `${p[1].toFixed(6)}, ${p[0].toFixed(6)}`,
			items = lent
				? lent({ x, y, at: p && [p[0], p[1]] }).map(([name, does]) => {
						const b = item("", does);
						b.firstElementChild!.textContent = name;
						return b;
					})
				: [
						...(p
							? [
									item("Zoom to this point", () => {
										if (globe.body === body)
											void globe.flyTo({ lon: p[0], lat: p[1], zoom: Math.max(globe.view.zoom, 15) });
									}),
									item(
										"Copy coordinates",
										() =>
											void navigator.clipboard.writeText(at!).then(
												() => {
													say(`${t("Copied")}: ${at}`);
													setTimeout(() => say(""), 2000);
												},
												(e: Error) => say(e.message),
											),
										at!,
									),
								]
							: []),
						item("Measure distance and area", () => toggle("measure"), "M"),
						...(globe.heightAt([globe.view.lon, globe.view.lat]) !== null
							? [item("Elevation profile", () => toggle("profile"))]
							: []),
						...(body === "earth" && !globe.flat
							? [
									item("Sun & shadow", () => toggle("shade")),
									item("Visibility", () => toggle("sight")),
									...(p
										? [
												item("Walk around here", () => {
													foot = [p[0], p[1]];
													toggle("walk");
												}),
											]
										: []),
								]
							: []),
						...(body === "earth"
							? [
									item("Find satellite imagery (date, clouds)", () => {
										if (used.get("side")?.tool !== "satellite") toggle("satellite");
									}),
									...(p && inJapan(p[0], p[1])
										? [
												item("Data of Japan", () => {
													if (used.get("side")?.tool !== "japan") toggle("japan");
												}),
											]
										: []),
									item("Compare two maps", () => toggle("compare")),
								]
							: []),
						...(body === "earth" && !globe.flat ? [item("Draw and edit shapes", () => toggle("edit"))] : []),
						...offers
							.filter(([id]) => id !== "print" || !globe.flat)
							.map(([id, name, key]) =>
								item(id === "full" && document.fullscreenElement ? "Exit full screen" : name, () => once(id), key),
							),
					];
		if (!items.length) return;
		const r = el.getBoundingClientRect(),
			box = (menu = make("div", { className: "kit-menu", dir: /^(ar|fa|he|ur)$/.test(lang) ? "rtl" : "ltr" }, ...items));
		box.setAttribute("role", "menu");
		document.body.append(box);
		box.style.left = Math.max(8, Math.min(r.left + x, innerWidth - box.offsetWidth - 8)) + "px";
		box.style.top = Math.max(8, Math.min(r.top + y, innerHeight - box.offsetHeight - 8)) + "px";
		items[0].focus({ preventScroll: true });
		box.oncontextmenu = (e) => e.preventDefault();
		box.onkeydown = (e) => {
			const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
			if (d) {
				e.preventDefault();
				items[(items.indexOf(document.activeElement as HTMLElement) + d + items.length) % items.length].focus();
			} else if (e.key === "Tab") {
				shut();
				focus();
			}
		};
	}
	const drop = (): void => {
			clearTimeout(press?.timer);
			press = null;
		},
		spot = (e: MouseEvent): [number, number] => {
			const r = el.getBoundingClientRect();
			return [e.clientX - r.left, e.clientY - r.top];
		};
	addEventListener(
		"pointerdown",
		(e) => {
			if (menu && !menu.contains(e.target as Node)) shut();
		},
		{ capture: true },
	);
	el.addEventListener("pointerdown", (e) => {
		const touch = e.pointerType === "touch",
			second = !!press;
		drop();
		if (
			second ||
			(touch && !e.isPrimary) ||
			(!touch && e.button !== 2 && !(e.button === 0 && e.ctrlKey)) ||
			(e.target as Element).closest("button, a, input, select")
		)
			return;
		const [x, y] = spot(e),
			p: NonNullable<typeof press> = (press = { x, y, id: e.pointerId });
		if (touch)
			p.timer = setTimeout(() => {
				if (press === p) {
					drop();
					void open(x, y);
				}
			}, HOLD);
	});
	el.addEventListener("pointermove", (e) => {
		if (press && e.pointerId === press.id) {
			const [x, y] = spot(e);
			if (Math.hypot(x - press.x, y - press.y) > (press.timer ? TOUCH_SLOP : SLOP)) drop();
		}
	});
	el.addEventListener("pointerup", (e) => {
		if (press && e.pointerId === press.id) {
			const { x, y, timer } = press;
			drop();
			if (!timer) void open(x, y);
		}
	});
	el.addEventListener("pointercancel", drop);
	el.addEventListener("wheel", shut, { passive: true });
	addEventListener("resize", shut);
	addEventListener("blur", shut);
	globe.on("body", shut);
	addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Escape" && menu && !e.defaultPrevented) {
				e.preventDefault();
				shut();
				focus();
				return;
			}
			if (
				e.isComposing ||
				e.repeat ||
				document.querySelector("dialog[open]") ||
				(e.target as Element).closest?.("input, textarea, select")
			)
				return;
			const key = e.key.toLowerCase(),
				cmd = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
			if (FINE && cmd && (key === "s" || (key === "p" && !globe.flat))) {
				e.preventDefault();
				once(key === "s" ? "save" : "print");
				return;
			}
			if (document.body.classList.contains("editing") && e.key !== "ContextMenu" && e.key !== "F10") return; // 1 文字のキーは、編集の道具の物
			if (key === "z" && document.fullscreenEnabled && !e.metaKey && !e.ctrlKey && !e.altKey) {
				once("full");
				return;
			}
			if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && el.contains(document.activeElement)) {
				e.preventDefault();
				void open(el.clientWidth / 2, el.clientHeight / 2);
			} else if (key === "m" && !e.metaKey && !e.ctrlKey && !e.altKey) toggle("measure");
		},
		{ capture: true },
	);
	return { toggle, offers, once, nations, active: (tool) => used.get(slot(tool))?.tool === tool };
}
