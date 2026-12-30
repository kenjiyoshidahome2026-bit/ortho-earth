// 経緯度の部品と、zoom の換算。MapLibre の zoom（512 px・緯度で縮尺が変わる）⇔ v3 の zoom（256 px・どこでも同じ縮尺）：画面の中心の縮尺を合わせる。
const D = Math.PI / 180,
	wrap = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
const sec = (lat: number): number => -Math.log2(Math.max(Math.cos(lat * D), 1e-3));
export const toGlobeZoom = (zoom: number, lat: number): number => zoom + 1 + sec(lat);
export const fromGlobeZoom = (zoom: number, lat: number): number => zoom - 1 - sec(lat);

export type LngLatLike = LngLat | [number, number] | { lng: number; lat: number } | { lon: number; lat: number };
export class LngLat {
	lng: number;
	lat: number;
	constructor(lng: number, lat: number) {
		if (!Number.isFinite(+lng) || !Number.isFinite(+lat)) throw new Error(`Invalid LngLat object: (${lng}, ${lat})`);
		if (Math.abs(lat) > 90) throw new Error("Invalid LngLat latitude value: must be between -90 and 90");
		this.lng = +lng;
		this.lat = +lat;
	}
	static convert(p: LngLatLike): LngLat {
		return p instanceof LngLat ? p : Array.isArray(p) ? new LngLat(p[0], p[1]) : new LngLat("lng" in p ? p.lng : p.lon, p.lat);
	}
	wrap(): LngLat {
		return new LngLat(wrap(this.lng), this.lat);
	}
	toArray(): [number, number] {
		return [this.lng, this.lat];
	}
	toString(): string {
		return `LngLat(${this.lng}, ${this.lat})`;
	}
	/** 2 点の間（m・球） */
	distanceTo(o: LngLat): number {
		const a = this.lat * D,
			b = o.lat * D;
		return 6371008.8 * Math.acos(Math.min(1, Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos((o.lng - this.lng) * D)));
	}
}
export type BoundsLike = LngLatBounds | [LngLatLike, LngLatLike] | [number, number, number, number];
export class LngLatBounds {
	private box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
	constructor(sw?: LngLatLike | [LngLatLike, LngLatLike] | [number, number, number, number], ne?: LngLatLike) {
		if (sw && ne) this.extend(sw as LngLatLike).extend(ne);
		else if (Array.isArray(sw)) {
			if (sw.length === 4) this.extend([sw[0], sw[1]]).extend([sw[2], sw[3]]);
			else for (const p of sw as [LngLatLike, LngLatLike]) this.extend(p);
		}
	}
	static convert(b: BoundsLike): LngLatBounds {
		return b instanceof LngLatBounds ? b : new LngLatBounds(b as [number, number, number, number]);
	}
	extend(o: LngLatLike | LngLatBounds): this {
		if (o instanceof LngLatBounds) {
			if (!o.isEmpty()) this.extend(o.getSouthWest()).extend(o.getNorthEast());
			return this;
		}
		const { lng, lat } = LngLat.convert(o),
			b = this.box;
		this.box = [Math.min(b[0], lng), Math.min(b[1], lat), Math.max(b[2], lng), Math.max(b[3], lat)];
		return this;
	}
	isEmpty(): boolean {
		return this.box[0] > this.box[2];
	}
	getWest(): number {
		return this.box[0];
	}
	getSouth(): number {
		return this.box[1];
	}
	getEast(): number {
		return this.box[2];
	}
	getNorth(): number {
		return this.box[3];
	}
	getSouthWest(): LngLat {
		return new LngLat(this.box[0], this.box[1]);
	}
	getNorthEast(): LngLat {
		return new LngLat(this.box[2], this.box[3]);
	}
	getNorthWest(): LngLat {
		return new LngLat(this.box[0], this.box[3]);
	}
	getSouthEast(): LngLat {
		return new LngLat(this.box[2], this.box[1]);
	}
	getCenter(): LngLat {
		return new LngLat((this.box[0] + this.box[2]) / 2, (this.box[1] + this.box[3]) / 2);
	}
	contains(p: LngLatLike): boolean {
		const { lng, lat } = LngLat.convert(p),
			[w, s, e, n] = this.box;
		return lat >= s && lat <= n && lng >= w && lng <= e;
	}
	toArray(): [[number, number], [number, number]] {
		return [
			[this.box[0], this.box[1]],
			[this.box[2], this.box[3]],
		];
	}
}
type Pad = number | { top?: number; bottom?: number; left?: number; right?: number };
/** 範囲が画面（余白を引いた分）に収まる中心と MapLibre の zoom */
export function fit(b: LngLatBounds, w: number, h: number, pad: Pad = 0, maxZoom = 22): { center: LngLat; zoom: number } {
	const y = (lat: number) => Math.asinh(Math.tan(Math.max(-85, Math.min(85, lat)) * D)) / (2 * Math.PI),
		s = y(b.getSouth()),
		n = y(b.getNorth());
	const { left = 0, right = 0, top = 0, bottom = 0 } = typeof pad === "number" ? { left: pad, right: pad, top: pad, bottom: pad } : pad,
		room = (px: number, span: number) => Math.log2(Math.max(px, 1) / (512 * Math.max(span, 1e-12))),
		zoom = Math.min(room(w - left - right, (b.getEast() - b.getWest()) / 360), room(h - top - bottom, n - s), maxZoom),
		// 余白が片寄っていれば、中心もその分ずらす
		px = 1 / (512 * 2 ** zoom);
	return {
		center: new LngLat(
			(b.getWest() + b.getEast()) / 2 + ((right - left) / 2) * px * 360,
			Math.atan(Math.sinh((s + n + (top - bottom) * px) * Math.PI)) / D,
		),
		zoom,
	};
}

const EARTH = 40075016.686;
/** メルカトルの 0〜1 の座標。z＝高さ（同じ目盛り） */
export class MercatorCoordinate {
	x: number;
	y: number;
	z: number;
	constructor(x: number, y: number, z = 0) {
		this.x = +x;
		this.y = +y;
		this.z = +z;
	}
	static fromLngLat(p: LngLatLike, altitude = 0): MercatorCoordinate {
		const { lng, lat } = LngLat.convert(p);
		return new MercatorCoordinate(
			(lng + 180) / 360,
			(1 - Math.log(Math.tan(Math.PI / 4 + (lat * D) / 2)) / Math.PI) / 2,
			altitude / EARTH / Math.cos(lat * D),
		);
	}
	toLngLat(): LngLat {
		return new LngLat(this.x * 360 - 180, Math.atan(Math.sinh((1 - 2 * this.y) * Math.PI)) / D);
	}
	toAltitude(): number {
		return this.z * EARTH * Math.cos(this.toLngLat().lat * D);
	}
	meterInMercatorCoordinateUnits(): number {
		return 1 / EARTH / Math.cos(this.toLngLat().lat * D);
	}
}
