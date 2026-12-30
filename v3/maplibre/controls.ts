// 地図の隅に置く部品：全画面・現在地・縮尺・出典・平らな地図・地形。見た目は NavigationControl と同じ白い箱。
import type { IControl, Map } from "./map.ts";

const GROUP = "display:flex;flex-direction:column;background:#fff;border-radius:4px;box-shadow:0 0 0 2px rgba(0,0,0,.1);overflow:hidden",
	KEY = "width:29px;height:29px;border:0;background:none;color:#222;font:16px/1 system-ui,sans-serif;cursor:pointer";
const box = (css: string, name = "maplibregl-ctrl maplibregl-ctrl-group"): HTMLElement => {
	const d = document.createElement("div");
	d.className = name;
	d.style.cssText = css;
	return d;
};
/** ボタン 1 つの部品 */
abstract class Key implements IControl {
	protected map: Map | null = null;
	protected el: HTMLElement | null = null;
	protected key: HTMLButtonElement | null = null;
	protected abstract name: string;
	protected abstract sign: string;
	protected abstract label: string;
	protected abstract press(): void;
	onAdd(map: Map): HTMLElement {
		this.map = map;
		const b = (this.key = document.createElement("button"));
		b.type = "button";
		b.className = `maplibregl-ctrl-${this.name}`;
		b.textContent = this.sign;
		b.title = b.ariaLabel = this.label;
		b.style.cssText = KEY;
		b.onclick = () => this.press();
		this.el = box(GROUP);
		this.el.append(b);
		return this.el;
	}
	onRemove(): void {
		this.el?.remove();
		this.map = this.el = this.key = null;
	}
}
export class FullscreenControl extends Key {
	protected name = "fullscreen";
	protected sign = "⛶";
	protected label = "Enter fullscreen";
	private o: { container?: HTMLElement };
	constructor(o: { container?: HTMLElement } = {}) {
		super();
		this.o = o;
	}
	protected press(): void {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void (this.o.container ?? this.map!.getContainer()).requestFullscreen().catch(() => {});
	}
}
export interface GeolocateOptions {
	positionOptions?: PositionOptions;
	fitBoundsOptions?: { maxZoom?: number };
	trackUserLocation?: boolean;
	showUserLocation?: boolean;
}
/** 押した時だけ、ブラウザに場所を尋ねる */
export class GeolocateControl extends Key {
	protected name = "geolocate";
	protected sign = "◎";
	protected label = "Find my location";
	private o: GeolocateOptions;
	private hooks: [string, (e: unknown) => void][] = [];
	private watch: number | null = null;
	constructor(o: GeolocateOptions = {}) {
		super();
		this.o = o;
	}
	on(type: string, fn: (e: unknown) => void): this {
		this.hooks.push([type, fn]);
		return this;
	}
	off(type: string, fn: (e: unknown) => void): this {
		this.hooks = this.hooks.filter((h) => h[0] !== type || h[1] !== fn);
		return this;
	}
	private tell(type: string, e: unknown): void {
		for (const [t, fn] of this.hooks) if (t === type) fn(e);
	}
	trigger(): boolean {
		if (!this.map || !("geolocation" in navigator)) return false;
		this.press();
		return true;
	}
	protected press(): void {
		if (this.watch !== null) return this.stop();
		const found = (p: GeolocationPosition): void => {
				if (!this.map) return;
				this.map.flyTo({
					center: [p.coords.longitude, p.coords.latitude],
					zoom: Math.min(this.o.fitBoundsOptions?.maxZoom ?? 15, 15),
				});
				this.tell("geolocate", p);
			},
			lost = (e: GeolocationPositionError): void => this.tell("error", e);
		if (this.o.trackUserLocation) {
			this.watch = navigator.geolocation.watchPosition(found, lost, this.o.positionOptions);
			this.tell("trackuserlocationstart", {});
		} else navigator.geolocation.getCurrentPosition(found, lost, this.o.positionOptions);
	}
	private stop(): void {
		if (this.watch === null) return;
		navigator.geolocation.clearWatch(this.watch);
		this.watch = null;
		this.tell("trackuserlocationend", {});
	}
	onRemove(): void {
		this.stop();
		super.onRemove();
	}
}
/** 球と、平らな世界地図（Equal Earth）を行き来する */
export class GlobeControl extends Key {
	protected name = "globe";
	protected sign = "◯";
	protected label = "Toggle globe";
	protected press(): void {
		const m = this.map!;
		m.setProjection({ type: m.getProjection().type !== "equalEarth" ? "equalEarth" : "globe" });
	}
}
/** 地形の入り切りの印。地形はいつも実の高さで立っているので、getTerrain の答えだけが変わる */
export class TerrainControl extends Key {
	protected name = "terrain";
	protected sign = "⛰";
	protected label = "Toggle terrain";
	private o: { source?: string; exaggeration?: number };
	constructor(o: { source?: string; exaggeration?: number } = {}) {
		super();
		this.o = o;
	}
	protected press(): void {
		this.map!.setTerrain(this.map!.getTerrain() ? null : this.o);
	}
}
/** 縮尺（画面の中央の、横の長さ） */
export class ScaleControl implements IControl {
	private o: { maxWidth: number; unit: string };
	private el: HTMLElement | null = null;
	private off: (() => void) | null = null;
	private draw = (): void => {};
	constructor(o: { maxWidth?: number; unit?: string } = {}) {
		this.o = { maxWidth: o.maxWidth ?? 100, unit: o.unit ?? "metric" };
	}
	setUnit(unit: string): void {
		this.o.unit = unit;
		this.draw();
	}
	onAdd(map: Map): HTMLElement {
		const el = (this.el = box(
			"background:rgba(255,255,255,.75);border:2px solid #333;border-top:0;padding:0 5px;color:#333;font:10px/1.4 system-ui,sans-serif;box-sizing:border-box;white-space:nowrap",
			"maplibregl-ctrl maplibregl-ctrl-scale",
		));
		this.draw = () => {
			const lat = map.getCenter().lat,
				metres = ((40075016.686 * Math.cos((lat * Math.PI) / 180)) / 512 / 2 ** map.getZoom()) * this.o.maxWidth,
				[per, name] =
					this.o.unit === "nautical"
						? [1852, "nm"]
						: this.o.unit === "imperial"
							? metres > 1609.344
								? [1609.344, "mi"]
								: [0.3048, "ft"]
							: metres >= 1000
								? [1000, "km"]
								: [1, "m"],
				most = metres / (per as number),
				step = 10 ** Math.floor(Math.log10(most)),
				n = [5, 3, 2, 1].map((k) => k * step).find((v) => v <= most * (1 + 1e-9)) ?? step;
			el.style.width = `${(this.o.maxWidth * n) / most}px`;
			el.textContent = `${+n.toPrecision(3)} ${name}`;
		};
		this.draw();
		const h = map.on("move", () => this.draw());
		this.off = () => h.unsubscribe();
		return el;
	}
	onRemove(): void {
		this.off?.();
		this.el?.remove();
		this.el = null;
		this.draw = () => {};
	}
}
/** 出典は、いつも地図の右下に出ている。足すと、customAttribution の文だけを出す */
export class AttributionControl implements IControl {
	private el: HTMLElement | null = null;
	private o: { compact?: boolean; customAttribution?: string | string[] };
	constructor(o: { compact?: boolean; customAttribution?: string | string[] } = {}) {
		this.o = o;
	}
	onAdd(): HTMLElement {
		this.el = box(
			"font:11px/1.5 system-ui,sans-serif;background:rgba(255,255,255,.75);color:#222;padding:0 6px;border-radius:3px",
			"maplibregl-ctrl maplibregl-ctrl-attrib",
		);
		// 文は HTML として読まない
		this.el.textContent = [this.o.customAttribution ?? []]
			.flat()
			.map((t) => new DOMParser().parseFromString(t, "text/html").body.textContent)
			.join(" · ");
		this.el.hidden = !this.el.textContent;
		return this.el;
	}
	onRemove(): void {
		this.el?.remove();
		this.el = null;
	}
}
