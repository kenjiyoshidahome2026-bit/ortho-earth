// 目印・吹き出し・寄り引きのボタン。class の名は MapLibre と同じ＝maplibre-gl.css の上書きがそのまま当たる。
import { LngLat } from "./geo.ts";
import type { LngLatLike } from "./geo.ts";
import type { IControl, Map, PointLike } from "./map.ts";

const div = (name: string, css = ""): HTMLElement => {
	const el = document.createElement("div");
	el.className = name;
	el.style.cssText = css;
	return el;
};
const shift = (p: PointLike = [0, 0]): [number, number] => (Array.isArray(p) ? p : [p.x, p.y]);
const ANCHOR: Record<string, string> = {
	center: "-50%,-50%",
	top: "-50%,0",
	bottom: "-50%,-100%",
	left: "0,-50%",
	right: "-100%,-50%",
	"top-left": "0,0",
	"top-right": "-100%,0",
	"bottom-left": "0,-100%",
	"bottom-right": "-100%,-100%",
};
export interface MarkerOptions {
	element?: HTMLElement;
	color?: string;
	scale?: number;
	anchor?: string;
	offset?: PointLike;
	draggable?: boolean;
	className?: string;
}

export class Marker {
	private el: HTMLElement;
	private map: Map | null = null;
	private at: LngLat | null = null;
	private pop: Popup | null = null;
	private anchor: string;
	private offset: [number, number];
	private drag: boolean;
	private hooks: [string, (e: { target: Marker }) => void][] = [];
	constructor(o: MarkerOptions = {}) {
		this.el = o.element ?? div("");
		this.anchor = o.anchor ?? (o.element ? "center" : "bottom");
		this.offset = shift(o.offset);
		this.drag = !!o.draggable;
		if (!o.element) {
			const s = o.scale ?? 1;
			this.el.innerHTML = `<svg width="${27 * s}" height="${36 * s}" viewBox="0 0 27 36" style="display:block"><path d="M13.5 35.5C10 28 1 21 1 13a12.5 12.5 0 0 1 25 0c0 8-9 15-12.5 22.5z" stroke="rgba(0,0,0,.35)"/><circle cx="13.5" cy="13" r="5" fill="#fff"/></svg>`;
			this.el.querySelector("path")!.setAttribute("fill", o.color ?? "#3FB1CE");
		}
		this.el.classList.add("maplibregl-marker", ...(o.className?.split(/\s+/).filter(Boolean) ?? []));
		Object.assign(this.el.style, {
			position: "absolute",
			left: "0",
			top: "0",
			zIndex: "1",
			cursor: "pointer",
			willChange: "transform",
		});
		this.el.addEventListener("click", (e) => {
			if (this.pop) {
				e.stopPropagation();
				this.togglePopup();
			}
		});
		this.el.addEventListener("pointerdown", (e) => this.hold(e));
	}
	private hold(e: PointerEvent): void {
		e.stopPropagation();
		if (!this.drag || !this.map) return;
		const { el, map } = this,
			off = new AbortController(),
			s = map.project(this.at!),
			dx = e.clientX - s.x,
			dy = e.clientY - s.y;
		let moved = false;
		el.setPointerCapture(e.pointerId);
		el.addEventListener(
			"pointermove",
			(m) => {
				const p = map.unproject([m.clientX - dx, m.clientY - dy]);
				if (!p) return;
				if (!moved) {
					moved = true;
					this.tell("dragstart");
				}
				this.setLngLat(p);
				this.tell("drag");
			},
			{ signal: off.signal },
		);
		for (const t of ["pointerup", "pointercancel"])
			el.addEventListener(
				t,
				() => {
					off.abort();
					if (moved) this.tell("dragend");
				},
				{ signal: off.signal },
			);
	}
	on(type: "dragstart" | "drag" | "dragend", fn: (e: { target: Marker }) => void): this {
		this.hooks.push([type, fn]);
		return this;
	}
	private tell(type: string): void {
		for (const [t, fn] of this.hooks) if (t === type) fn({ target: this });
	}
	setLngLat(p: LngLatLike): this {
		this.at = LngLat.convert(p);
		this.pop?.setLngLat(this.at);
		this.update();
		return this;
	}
	getLngLat(): LngLat {
		return this.at!;
	}
	getElement(): HTMLElement {
		return this.el;
	}
	setOffset(p: PointLike): this {
		this.offset = shift(p);
		this.update();
		return this;
	}
	setDraggable(on = true): this {
		this.drag = on;
		return this;
	}
	isDraggable(): boolean {
		return this.drag;
	}
	addTo(map: Map): this {
		this.remove();
		this.map = map;
		map.getContainer().append(this.el);
		map.pins.add(this);
		this.update();
		return this;
	}
	remove(): this {
		this.map?.pins.delete(this);
		this.map = null;
		this.el.remove();
		this.pop?.remove();
		return this;
	}
	setPopup(p?: Popup | null): this {
		this.pop?.remove();
		this.pop = p ?? null;
		if (p && this.at) p.setLngLat(this.at);
		if (p?.plain && this.anchor === "bottom") p.lift(this.el);
		return this;
	}
	getPopup(): Popup | null {
		return this.pop;
	}
	togglePopup(): this {
		if (this.pop && this.map) {
			if (this.pop.isOpen()) this.pop.remove();
			else this.pop.addTo(this.map);
		}
		return this;
	}
	/** @internal 1 コマごとに置き直す。地球の裏側では隠す */
	update(): void {
		if (!this.map || !this.at) return;
		const s = this.map.visible(this.at);
		this.el.style.visibility = s ? "" : "hidden";
		if (s)
			this.el.style.transform = `translate(${s.x + this.offset[0]}px,${s.y + this.offset[1]}px) translate(${ANCHOR[this.anchor] ?? ANCHOR.center})`;
	}
	clicked?(): void;
}

export interface PopupOptions {
	closeButton?: boolean;
	closeOnClick?: boolean;
	closeOnMove?: boolean;
	offset?: number | PointLike;
	className?: string;
	maxWidth?: string;
}
export class Popup {
	/** offset を決めていない（目印に付けた時、その高さの分だけ上げる） */ plain: boolean;
	private el: HTMLElement;
	private inner = div(
		"maplibregl-popup-content",
		"position:relative;background:#fff;color:#222;border-radius:4px;padding:12px 14px;box-shadow:0 1px 6px rgba(0,0,0,.3);font:13px/1.5 system-ui,sans-serif",
	);
	private body = div("");
	private map: Map | null = null;
	private at: LngLat | null = null;
	private o: PopupOptions;
	private rise: number;
	private side: number;
	private hooks: [string, () => void][] = [];
	constructor(o: PopupOptions = {}) {
		this.o = o;
		this.plain = o.offset === undefined;
		const off = typeof o.offset === "number" ? [0, -o.offset] : shift(o.offset);
		this.side = off[0];
		this.rise = off[1];
		this.el = div(
			`maplibregl-popup ${o.className ?? ""}`,
			`position:absolute;left:0;top:0;z-index:3;max-width:${o.maxWidth ?? "240px"};width:max-content;will-change:transform`,
		);
		this.inner.append(this.body);
		this.el.append(
			this.inner,
			div(
				"maplibregl-popup-tip",
				"width:0;height:0;margin:0 auto;border:8px solid transparent;border-top-color:#fff;border-bottom:0",
			),
		);
		if (o.closeButton !== false) {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "maplibregl-popup-close-button";
			b.ariaLabel = "Close popup";
			b.textContent = "×";
			b.style.cssText = "position:absolute;right:2px;top:0;border:0;background:none;color:inherit;font-size:16px;cursor:pointer";
			b.onclick = () => this.remove();
			this.inner.append(b);
		}
		for (const t of ["pointerdown", "wheel", "dblclick"]) this.el.addEventListener(t, (e) => e.stopPropagation());
	}
	on(type: "open" | "close", fn: () => void): this {
		this.hooks.push([type, fn]);
		return this;
	}
	private tell(type: string): void {
		for (const [t, fn] of this.hooks) if (t === type) fn();
	}
	setLngLat(p: LngLatLike): this {
		this.at = LngLat.convert(p);
		this.update();
		return this;
	}
	getLngLat(): LngLat | null {
		return this.at;
	}
	getElement(): HTMLElement {
		return this.el;
	}
	setText(s: string): this {
		this.body.textContent = s;
		return this;
	}
	/** 渡した HTML をそのまま入れる。人が書いた字には setText を使う */ setHTML(s: string): this {
		this.body.innerHTML = s;
		return this;
	}
	setDOMContent(n: Node): this {
		this.body.replaceChildren(n);
		return this;
	}
	setMaxWidth(w: string): this {
		this.el.style.maxWidth = w;
		return this;
	}
	/** @internal */ lift(pin: HTMLElement): void {
		this.rise = -(pin.offsetHeight || 36) - 2;
	}
	addTo(map: Map): this {
		if (this.map) this.remove();
		this.map = map;
		map.getContainer().append(this.el);
		map.pins.add(this);
		this.update();
		if (this.o.closeOnMove) void map.once("move", () => this.remove());
		this.tell("open");
		return this;
	}
	remove(): this {
		if (!this.map) return this;
		this.map.pins.delete(this);
		this.map = null;
		this.el.remove();
		this.tell("close");
		return this;
	}
	isOpen(): boolean {
		return !!this.map;
	}
	/** @internal */ update(): void {
		if (!this.map || !this.at) return;
		const s = this.map.visible(this.at);
		this.el.style.visibility = s ? "" : "hidden";
		if (s) this.el.style.transform = `translate(${s.x + this.side}px,${s.y + this.rise}px) translate(-50%,-100%)`;
	}
	/** @internal 地図を押した（この後で呼ぶ on("click") の中で開いた分は、閉じない） */ clicked(): void {
		if (this.o.closeOnClick !== false) this.remove();
	}
}

/** 寄る・引く・北を上にして平面へ */
export class NavigationControl implements IControl {
	private el: HTMLElement | null = null;
	private o: { showZoom?: boolean; showCompass?: boolean };
	constructor(o: { showZoom?: boolean; showCompass?: boolean } = {}) {
		this.o = o;
	}
	onAdd(map: Map): HTMLElement {
		const el = (this.el = div(
				"maplibregl-ctrl maplibregl-ctrl-group",
				"display:flex;flex-direction:column;background:#fff;border-radius:4px;box-shadow:0 0 0 2px rgba(0,0,0,.1);overflow:hidden",
			)),
			add = (name: string, sign: string, label: string, go: () => void) => {
				const b = document.createElement("button");
				b.type = "button";
				b.className = `maplibregl-ctrl-${name}`;
				b.textContent = sign;
				b.title = b.ariaLabel = label;
				b.style.cssText =
					"width:29px;height:29px;border:0;background:none;color:#222;font:18px/1 system-ui,sans-serif;cursor:pointer";
				b.onclick = go;
				el.append(b);
			};
		if (this.o.showZoom !== false) {
			add("zoom-in", "+", "Zoom in", () => map.zoomIn());
			add("zoom-out", "−", "Zoom out", () => map.zoomOut());
		}
		if (this.o.showCompass !== false) add("compass", "▲", "Reset bearing to north", () => map.resetNorthPitch());
		return el;
	}
	onRemove(): void {
		this.el?.remove();
		this.el = null;
	}
}
