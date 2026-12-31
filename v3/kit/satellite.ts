// 衛星画像を探す：画面の真ん中が写っている日を一覧にし、選んだ日の絵を地図に敷く。一覧に触れている間は、写っている範囲を線で示す。2 枚目からは視点を動かさない＝同じ所の別の日を見比べられる。
import "./panel.css";
import { make } from "./make.ts";
import { fromCog } from "../drop/tiles.ts";
import { fitTiles } from "../drop/zone.ts";
import type { Globe, Mercator } from "../src/globe.ts";
import type { LonLat } from "../src/math.ts";
import { arc } from "./geodesic.ts";
import { SOURCES, rangeOf, renewOf, search } from "./tellus.ts";
import type { Scene } from "./tellus.ts";
import type { Words } from "./words.ts";

const SHOWN = 15;
export function satellite(globe: Globe, el: HTMLElement, t: Words, _say: (s: string) => void, close: () => void): { destroy(): void } {
	const source = make(
			"select",
			{ ariaLabel: t("Imagery source") },
			...SOURCES.map(({ key, label }) => make("option", { value: key, textContent: label })),
		),
		from = make("input", { type: "date", ariaLabel: t("Period") }),
		to = make("input", { type: "date", ariaLabel: t("Period") }),
		go = make("button", { type: "button", textContent: t("Search at this spot") });
	const said = make("output"),
		list = make("div", { className: "scenes" }),
		credit = make("small"),
		clear = make("button", { type: "button", textContent: t("Remove imagery") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		box = make(
			"section",
			{ className: "kit-side", ariaLabel: t("Find satellite imagery (date, clouds)") },
			shut,
			source,
			make("div", { className: "span" }, from, "–", to),
			go,
			said,
			list,
			make("footer", {}, credit, clear),
		);
	document.body.append(box);
	const now = () => SOURCES.find((s) => s.key === source.value)!,
		range = (): void => {
			[from.value, to.value] = rangeOf(now());
			credit.textContent = now().credit;
		};
	let asking: AbortController | null = null,
		loading: AbortController | null = null,
		mine: Mercator | null = null,
		ring: LonLat[] | null = null,
		dead = false;
	// 写っている範囲の線
	const cv = make("canvas", { className: "trace" });
	el.append(cv);
	const draw = (): void => {
			const dpr = Math.min(devicePixelRatio || 1, 2),
				w = Math.round(cv.clientWidth * dpr),
				h = Math.round(cv.clientHeight * dpr);
			if (cv.width !== w || cv.height !== h) {
				cv.width = w;
				cv.height = h;
			}
			const g = cv.getContext("2d")!;
			g.setTransform(dpr, 0, 0, dpr, 0, 0);
			g.clearRect(0, 0, w, h);
			if (!ring) return;
			const { at, tear } = globe.projector();
			let was: [number, number] | null = null;
			g.beginPath();
			for (const p of ring) {
				const q = at(globe.place(p, globe.heightAt(p) ?? 0));
				if (q && was && Math.abs(q[0] - was[0]) < tear) g.lineTo(q[0], q[1]);
				else if (q) g.moveTo(q[0], q[1]);
				was = q;
			}
			g.lineJoin = "round";
			for (const [color, width] of [
				["rgba(255,255,255,.9)", 4.5],
				["#3f4757", 2],
			] as const) {
				g.strokeStyle = color;
				g.lineWidth = width;
				g.stroke();
			}
		},
		outline = (r: Scene["ring"]): void => {
			ring = r && r.flatMap((p, i) => arc(p, r[(i + 1) % r.length], 16));
			draw();
		};
	const marked = (): void => {
		clear.hidden = !mine || globe.mercator !== mine;
		if (clear.hidden) for (const b of list.querySelectorAll("[aria-pressed=true]")) if (!loading) b.ariaPressed = "false";
	};
	async function open(s: Scene, row: HTMLButtonElement): Promise<void> {
		loading?.abort();
		const me = (loading = new AbortController()),
			src = now();
		for (const b of list.children) b.ariaPressed = String(b === row);
		outline(null);
		said.textContent = t("Loading…");
		try {
			const renew = s.href ? undefined : renewOf(src, s.id),
				m = await fromCog(
					s.href ?? renew!,
					{ name: `${src.label.replace(" (Tellus)", "")} ${s.date}`, credit: src.credit, look: src.look, renew },
					me.signal,
				);
			if (dead || me.signal.aborted) return;
			const first = !mine || globe.mercator !== mine;
			loading = null;
			mine = m;
			globe.setMercator(m);
			said.textContent = "";
			const v = first && fitTiles(m, el.clientWidth, el.clientHeight);
			if (v && globe.view.zoom < v.zoom - 1) void globe.flyTo({ ...v, pitch: 0, bearing: 0 });
		} catch (e) {
			if (dead || me.signal.aborted) return;
			loading = null;
			row.ariaPressed = "false";
			said.textContent = `${t("Failed to load")}: ${(e as Error).message}`;
		}
	}
	async function find(): Promise<void> {
		asking?.abort();
		const me = (asking = new AbortController()),
			src = now(),
			{ lon, lat } = globe.view;
		if (!from.value || !to.value) {
			(from.value ? to : from).focus();
			return;
		}
		said.textContent = t("Searching…");
		list.replaceChildren();
		outline(null);
		try {
			const got = (await search(src, [lon, lat], [from.value, to.value], me.signal)).slice(0, SHOWN);
			if (dead || me.signal.aborted) return;
			said.textContent = got.length ? "" : t("No scenes found (try a wider area or date range)");
			list.replaceChildren(
				...got.map((s) => {
					const row = make(
						"button",
						{ type: "button", ariaPressed: "false" },
						...(s.thumb ? [make("img", { src: s.thumb, alt: "", loading: "lazy", referrerPolicy: "no-referrer" })] : []),
						make(
							"span",
							{},
							make("b", { textContent: s.date }),
							` ${[s.note === "8-day mean" ? t(s.note) : s.note, s.orbit && t(s.orbit)].filter(Boolean).join(" ")}`,
							...(src.cloud
								? [make("small", { textContent: `${t("cloud")} ${s.cloud === null ? "?" : Math.round(s.cloud) + "%"}` })]
								: []),
						),
					);
					row.onpointerenter = (e) => {
						if (e.pointerType !== "touch" && row.ariaPressed !== "true") outline(s.ring);
					};
					row.onpointerleave = () => outline(null);
					row.onclick = () => void open(s, row);
					return row;
				}),
			);
		} catch (e) {
			if (!dead && !me.signal.aborted) said.textContent = `${t("Search failed")}: ${(e as Error).message}`;
		}
	}
	source.onchange = () => {
		range();
		void find();
	};
	go.onclick = () => void find();
	clear.onclick = () => globe.setMercator(null);
	shut.onclick = close;
	const esc = (e: KeyboardEvent): void => {
		if (
			e.key !== "Escape" ||
			e.defaultPrevented ||
			e.repeat ||
			document.querySelector("dialog[open], .kit-menu, .kit-bar:not(.compare)")
		)
			return;
		e.preventDefault();
		close();
	};
	addEventListener("keydown", esc, { capture: true });
	const offs = [
		globe.on("frame", () => {
			if (ring) draw();
		}),
		globe.on("sky", marked),
		globe.on("body", (b) => {
			if (b !== "earth") close();
		}),
	];
	range();
	marked();
	void find();
	return {
		destroy() {
			dead = true;
			asking?.abort();
			loading?.abort();
			removeEventListener("keydown", esc, { capture: true });
			offs.forEach((f) => f());
			cv.remove();
			box.remove();
		},
	};
}
