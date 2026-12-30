// 2 枚を比べる：今の地図の左側に、別の画像を敷いた地図を重ね、境目のつまみで見比べる（v2 の Compare と同じ形）。手の動きは、いつも元の地図が受ける。
import { make } from "../app/hud.ts";
import type { Globe, Mercator } from "../src/globe.ts";
import { RASTERS, idsOf, stack } from "./rasters.ts";
import type { Words } from "./words.ts";

/** 地図をもう 1 つ作る口（頁と同じ束で） */
export type Twin = (el: HTMLElement) => Promise<Globe>;
export interface Beside {
	readonly beside: { globe: Globe; share: number } | null;
	destroy(): void;
}
/** これまでに敷いた画像を、左に選べるように覚えておく数 */
const KEEP = 6;
export function compare(globe: Globe, el: HTMLElement, twin: Twin, t: Words, say: (s: string) => void, close: () => void): Beside {
	const pane = make("div", { className: "beside" }),
		knob = make("div", { className: "knob", tabIndex: 0 }),
		line = make("div", { className: "divide" }, knob),
		pick = make("select", { ariaLabel: t("Left") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		right = make("output"),
		credit = make("small");
	const bar = make("div", { className: "kit-bar compare" }, make("label", {}, `${t("Left")} `, pick), right, credit, shut);
	el.querySelector("canvas ~ canvas")!.after(pane);
	document.body.append(line, bar);
	const kept: Mercator[] = [];
	let left: Globe | null = null,
		undo: () => void = () => {},
		share = 0.5,
		dead = false;
	const list = (): void => {
		const v = pick.value;
		pick.replaceChildren(
			make("option", { value: "", textContent: t("Map only") }),
			...RASTERS.filter((r) => !r.over).map((r) => make("option", { value: r.id, textContent: t(r.name) })),
			...kept.map((m, i) => make("option", { value: `=${i}`, textContent: m.name })),
		);
		pick.value = v;
	};
	const chosen = (): Mercator | null => (pick.value[0] === "=" ? kept[+pick.value.slice(1)] : pick.value ? stack([pick.value], t) : null),
		put = (): void => {
			const m = chosen();
			left?.setMercator(m);
			credit.textContent = m?.credit ? `© ${m.credit}` : "";
		};
	const seen = (): void => {
		// 右の画像が替わったら、前の画像も左に選べる
		const m = globe.mercator;
		right.textContent = `${t("Right")} ${m?.name ?? t("Map only")}`;
		if (!m || (idsOf(m).length === 1 && !RASTERS.find((r) => r.id === idsOf(m)[0])!.over) || kept.includes(m)) return;
		if (kept.length < KEEP) kept.push(m);
		else {
			const held = pick.value[0] === "=" ? +pick.value.slice(1) : -1,
				i = held === 0 ? 1 : 0;
			kept.splice(i, 1);
			kept.push(m);
			if (held > i) {
				list();
				pick.value = `=${held - 1}`;
				return;
			}
		}
		list();
	};
	const place = (x: number): void => {
		share = Math.min(1, Math.max(0, x));
		pane.style.clipPath = `inset(0 ${(1 - share) * 100}% 0 0)`;
		line.style.left = share * 100 + "%";
		knob.ariaValueNow = String(Math.round(share * 100));
	};
	knob.setAttribute("role", "slider");
	knob.ariaLabel = t("Compare two maps");
	knob.ariaValueMin = "0";
	knob.ariaValueMax = "100";
	place(0.5);
	knob.onpointerdown = (e) => {
		e.preventDefault();
		knob.focus({ preventScroll: true });
		knob.setPointerCapture(e.pointerId);
	};
	knob.onpointermove = (e) => {
		if (knob.hasPointerCapture(e.pointerId)) {
			const r = el.getBoundingClientRect();
			place((e.clientX - r.left) / r.width);
		}
	};
	knob.onkeydown = (e) => {
		const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
		if (d) {
			e.preventDefault();
			e.stopPropagation();
			place(share + d);
		}
	};
	seen();
	list();
	pick.value = globe.mercator ? "" : "gsi-photo";
	pick.onchange = put;
	shut.onclick = close;
	const offs = [
			globe.on("sky", seen),
			globe.on("body", (b) => {
				if (b !== "earth") close();
			}),
		],
		esc = (e: KeyboardEvent): void => {
			if (
				e.key !== "Escape" ||
				e.defaultPrevented ||
				e.repeat ||
				document.querySelector("dialog[open], .kit-menu, .kit-bar:not(.compare), .kit-side")
			)
				return;
			e.preventDefault();
			close();
		};
	addEventListener("keydown", esc, { capture: true });
	pane.style.opacity = "0";
	void twin(pane)
		.then(async (g) => {
			// 絵がそろうまでは、左も元の地図のまま
			if (dead) {
				g.destroy();
				return;
			}
			left = g;
			g.on("error", (e) => console.warn("[compare]", e));
			undo = g.accompany(globe);
			put();
			await g.ready(undefined, 6000);
			pane.style.opacity = "";
		})
		.catch((e: Error) => {
			if (!dead) {
				say(e.message);
				close();
			}
		});
	return {
		get beside() {
			return left && { globe: left, share };
		},
		destroy() {
			dead = true;
			removeEventListener("keydown", esc, { capture: true });
			offs.forEach((f) => f());
			undo();
			left?.destroy();
			pane.remove();
			line.remove();
			bar.remove();
		},
	};
}
