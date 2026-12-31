// 街を歩く：人の目の高さに立って、キーで進む。鍵と速さは V2（packages/globe/src/walk.ts）と同じ。壁は、進む先へ線を 1 本飛ばして見る（globe.wall）。
import "../drop/play.css";
import { make } from "./make.ts";
import type { Globe, Stance } from "../src/globe.ts";
import { D2R, wrapLon } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";
import { offset } from "./surface.ts";
import type { Words } from "./words.ts";

/** 歩く速さ m/秒・Shift の倍率・回る／見上げる 度/秒・目の高さ m・壁の手前で止まる m・ひざの高さ m */
const SPEED = 1.4,
	RUN = 3,
	TURN = 90,
	LOOK = 45,
	EYE = 1.7,
	STOP = 1,
	KNEE = 0.6;
const KEYS: Record<string, string> = {
	w: "ahead",
	ArrowUp: "ahead",
	s: "back",
	ArrowDown: "back",
	a: "left",
	d: "right",
	ArrowLeft: "turnL",
	q: "turnL",
	ArrowRight: "turnR",
	e: "turnR",
	r: "up",
	f: "down",
};
/** 進む向き（度・前が 0）。動かなければ null */
export function heading(on: Set<string>): number | null {
	const f = +on.has("ahead") - +on.has("back"),
		s = +on.has("right") - +on.has("left");
	return f || s ? Math.atan2(s, f) / D2R : null;
}
export function walk(globe: Globe, el: HTMLElement, t: Words, close: () => void, start: LonLat | null): { destroy(): void } {
	const v = globe.view,
		me: Stance = { lon: start?.[0] ?? v.lon, lat: start?.[1] ?? v.lat, bearing: v.bearing, look: 0, eye: EYE },
		on = new Set<string>(),
		off = new AbortController(),
		o = { signal: off.signal, capture: true };
	let raf = 0,
		last = 0,
		fast = false,
		up = false,
		dead = false,
		drag: { x: number; y: number; id: number } | null = null;
	/** 飛ばした線：どこから・どちらへ・どこまで空いているか */ let free: { at: LonLat; way: number; left: number } | null = null,
		asking = false;
	const go = make("button", { type: "button", textContent: "▲", ariaLabel: t("Walk around here") }),
		shut = make("button", { type: "button", textContent: "×", ariaLabel: t("Close"), title: t("Close") }),
		bar = make(
			"div",
			{ className: "player walk" },
			go,
			make("small", {
				textContent: t(
					matchMedia("(pointer: fine)").matches
						? "W A S D or arrows: walk. Drag: look around. Shift: run. Esc: end"
						: "Hold ▲ to walk. Drag to look around",
				),
			}),
			shut,
		);
	bar.role = "group";
	bar.ariaLabel = t("Walk around here");
	const put = (): void => globe.stand(me),
		end = (): void => {
			if (globe.standing) globe.stand(null);
			close();
		};
	const ask = (way: number): void => {
		if (asking) return;
		asking = true;
		const at: LonLat = [me.lon, me.lat];
		void globe
			.wall(at, KNEE, way)
			.then(
				(left) => {
					free = { at, way, left };
				},
				() => {},
			)
			.finally(() => {
				asking = false;
			});
	};
	const tick = (now: number): void => {
			raf = 0;
			if (dead || !up) return;
			const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
			last = now;
			if (!globe.standing) return end(); // 検索などで、ほかの所へ飛んだ
			me.bearing = wrapLon(me.bearing + (+on.has("turnR") - +on.has("turnL")) * TURN * dt);
			me.look = Math.max(-60, Math.min(80, me.look + (+on.has("down") - +on.has("up")) * LOOK * dt));
			const side = heading(on);
			if (side !== null) {
				const way = wrapLon(me.bearing + side),
					gone = free ? Math.hypot((me.lon - free.at[0]) * 111320 * Math.cos(me.lat * D2R), (me.lat - free.at[1]) * 111320) : 0,
					same = !!free && Math.abs(wrapLon(free.way - way)) < 5;
				if (!same || gone > 1) ask(way);
				if (same && gone < 10) {
					const by = Math.min(SPEED * (fast ? RUN : 1) * dt, free!.left - STOP - gone);
					if (by > 0) [me.lon, me.lat] = offset([me.lon, me.lat], Math.sin(way * D2R) * by, Math.cos(way * D2R) * by);
				}
			}
			put();
			if (on.size) raf = requestAnimationFrame(tick);
		},
		move = (): void => {
			if (!raf && up && !dead) {
				last = 0;
				raf = requestAnimationFrame(tick);
			}
		};
	addEventListener(
		"keydown",
		(e) => {
			if (
				!up ||
				e.isComposing ||
				document.querySelector("dialog[open]") ||
				(e.target as Element).closest?.("input, textarea, select")
			)
				return;
			fast = e.shiftKey;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopImmediatePropagation();
				return end();
			}
			const k = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
			if (!k || e.metaKey || e.ctrlKey || e.altKey) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			on.add(k);
			move();
		},
		o,
	);
	addEventListener(
		"keyup",
		(e) => {
			fast = e.shiftKey;
			on.delete(KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key]);
		},
		o,
	);
	addEventListener(
		"blur",
		() => {
			on.clear();
			drag = null;
		},
		o,
	);
	el.addEventListener(
		"pointerdown",
		(e) => {
			if (!up || drag || e.button || (e.target as Element).closest("button, a, input, select")) return;
			drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
			el.setPointerCapture(e.pointerId);
		},
		o,
	);
	el.addEventListener(
		"pointermove",
		(e) => {
			if (drag?.id !== e.pointerId) return;
			me.bearing = wrapLon(me.bearing - (e.clientX - drag.x) * 0.2);
			me.look = Math.max(-60, Math.min(80, me.look - (e.clientY - drag.y) * 0.2));
			drag.x = e.clientX;
			drag.y = e.clientY;
			if (globe.standing) put();
			else end();
		},
		o,
	);
	for (const k of ["pointerup", "pointercancel"] as const)
		el.addEventListener(
			k,
			() => {
				drag = null;
			},
			o,
		);
	go.onpointerdown = (e) => {
		go.setPointerCapture(e.pointerId);
		on.add("ahead");
		move();
	};
	go.onpointerup = go.onpointercancel = go.onlostpointercapture = () => on.delete("ahead");
	go.oncontextmenu = (e) => e.preventDefault();
	shut.onclick = end;
	document.body.append(bar);
	const offs = [
		globe.on("body", end),
		globe.on("sky", () => {
			if (up && !globe.standing) end();
		}),
	];
	void globe.flyTo({ lon: me.lon, lat: me.lat, zoom: 20, pitch: 75 }).then(() => {
		if (dead) return;
		try {
			put();
			up = true;
			el.focus({ preventScroll: true });
		} catch {
			end();
		}
	});
	return {
		destroy() {
			dead = true;
			cancelAnimationFrame(raf);
			off.abort();
			for (const f of offs) f();
			bar.remove();
			if (globe.standing) globe.stand(null);
		},
	};
}
