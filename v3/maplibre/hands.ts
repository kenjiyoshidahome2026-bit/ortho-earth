// 操作の入り切り（map.scrollZoom など）：地図が受け取る前に、切ってある操作の出来事を止める。
export interface Hand {
	enable(): void;
	disable(): void;
	isEnabled(): boolean;
	isActive(): boolean;
}
export const NAMES = [
	"scrollZoom",
	"boxZoom",
	"dragRotate",
	"dragPan",
	"keyboard",
	"doubleClickZoom",
	"touchZoomRotate",
	"touchPitch",
	"cooperativeGestures",
] as const;
export type HandName = (typeof NAMES)[number];
export interface TurnHand extends Hand {
	disableRotation(): void;
	enableRotation(): void;
}
class One implements TurnHand {
	on: boolean;
	constructor(on: boolean) {
		this.on = on;
	}
	enable(): void {
		this.on = true;
	}
	disable(): void {
		this.on = false;
	}
	isEnabled(): boolean {
		return this.on;
	}
	isActive(): boolean {
		return false;
	}
	/** 2 本指の回転だけを切る事はできない（寄り引きと一緒に効く） */
	disableRotation(): void {}
	enableRotation(): void {}
}
/** first＝地図より先に出来事を見る（true を返すと、地図へ渡さない） */
export function hands(
	el: HTMLElement,
	o: Partial<Record<HandName | "interactive", unknown>>,
	signal: AbortSignal,
	first: (e: PointerEvent) => boolean,
): Record<HandName, TurnHand> {
	const all = o.interactive !== false,
		out = {} as Record<HandName, One>,
		touches = new Set<number>(),
		mac = /Mac/.test(navigator.platform),
		catching = { signal, capture: true, passive: false } as const,
		stop = (e: Event): void => e.stopImmediatePropagation();
	for (const n of NAMES) out[n] = new One(n === "cooperativeGestures" ? !!o[n] : all && o[n] !== false);
	let note: HTMLElement | null = null,
		hide: ReturnType<typeof setTimeout> | 0 = 0;
	/** 「⌘ を押しながら」の知らせ */
	const tell = (text: string): void => {
		if (!note) {
			note = document.createElement("div");
			note.className = "maplibregl-cooperative-gesture-screen";
			note.style.cssText =
				"position:absolute;inset:0;z-index:3;display:flex;align-items:center;justify-content:center;pointer-events:none;background:rgba(0,0,0,.4);color:#fff;font:20px/1.4 system-ui,sans-serif;text-align:center;transition:opacity .3s";
			el.append(note);
		}
		note.textContent = text;
		note.style.opacity = "1";
		clearTimeout(hide);
		hide = setTimeout(() => note && (note.style.opacity = "0"), 900);
	};
	el.addEventListener(
		"wheel",
		(e) => {
			if (!out.scrollZoom.on) return stop(e);
			if (out.cooperativeGestures.on && !(mac ? e.metaKey : e.ctrlKey)) {
				stop(e); // 頁の方が動く
				tell(`Use ${mac ? "⌘" : "Ctrl"} + scroll to zoom the map`);
			}
		},
		catching,
	);
	el.addEventListener("dblclick", (e) => !out.doubleClickZoom.on && stop(e), catching);
	el.addEventListener("keydown", (e) => !out.keyboard.on && stop(e), catching);
	el.addEventListener(
		"pointerdown",
		(e) => {
			const touch = e.pointerType === "touch";
			if (touch) touches.add(e.pointerId);
			if (first(e)) return stop(e);
			const turning = e.button === 2 || e.ctrlKey;
			if (touch) {
				if (touches.size > 1 ? !out.touchZoomRotate.on && !out.touchPitch.on : !out.dragPan.on || out.cooperativeGestures.on)
					stop(e);
			} else if (turning ? !out.dragRotate.on : e.shiftKey && out.boxZoom.on ? false : e.shiftKey || !out.dragPan.on) stop(e);
		},
		catching,
	);
	for (const t of ["pointerup", "pointercancel"] as const)
		addEventListener(t, (e) => void touches.delete(e.pointerId), { signal, capture: true });
	return out;
}
