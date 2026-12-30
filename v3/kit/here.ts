// 現在地：寄って、点滅する印を置く。もう一度で消す。
import type { Globe } from "../src/globe.ts";
import type { LonLat } from "../src/math.ts";

const MARK = `<svg viewBox="0 0 50 50" width="34" height="34" aria-hidden="true"><circle cx="25" cy="25" r="20" fill="none" stroke="#c00" stroke-width="4"/><circle cx="25" cy="25" r="8" fill="#fff" stroke="#c00" stroke-width="2"/><circle cx="25" cy="25" r="4" fill="#c00"/></svg>`;
export function buildHere(button: HTMLElement, el: HTMLElement, globe: Globe, say: (text: string) => void, sorry: string): void {
	const mark = document.createElement("div");
	mark.className = "here";
	mark.innerHTML = MARK;
	let at: LonLat | null = null,
		asked = 0;
	const place = (): void => {
		if (!at) return;
		const q = globe.body === "earth" ? globe.projector().at(globe.place(at, globe.heightAt(at) ?? 0)) : null;
		mark.hidden = !q;
		if (q) mark.style.transform = `translate(${q[0] - 17}px, ${q[1] - 17}px)`;
	};
	const off = (): void => {
			asked++;
			at = null;
			mark.remove();
			button.ariaPressed = "false";
		},
		toggle = (): void => {
			if (button.ariaPressed === "true") {
				off();
				return;
			}
			const me = ++asked;
			button.ariaPressed = "true";
			if (!navigator.geolocation) {
				off();
				say(sorry);
				return;
			}
			navigator.geolocation.getCurrentPosition(
				(p) => {
					if (me !== asked) return;
					say("");
					const to = { lon: p.coords.longitude, lat: p.coords.latitude };
					at = [to.lon, to.lat];
					el.append(mark);
					place();
					if (globe.body === "earth") void globe.flyTo({ ...to, zoom: Math.max(globe.view.zoom, 15) });
					else void globe.goTo("earth", to).then(() => globe.flyTo({ zoom: 15 }));
				},
				() => {
					if (me === asked) {
						off();
						say(sorry);
					}
				},
				{ enableHighAccuracy: true, timeout: 10000 },
			);
		};
	button.ariaPressed = "false";
	button.onclick = toggle;
	globe.on("frame", place);
	addEventListener("keydown", (e) => {
		if (
			e.key === "@" &&
			!e.metaKey &&
			!e.ctrlKey &&
			!e.altKey &&
			!e.repeat &&
			!e.isComposing &&
			!document.querySelector("dialog[open]") &&
			!(e.target as Element).closest?.("input, textarea, select")
		) {
			e.preventDefault();
			toggle();
		}
	});
}
