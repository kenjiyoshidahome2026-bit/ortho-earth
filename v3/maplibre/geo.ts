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
/** 範囲が画面（余白を引いた分）に収まる中心と MapLibre の zoom */
export function fit(b: LngLatBounds, w: number, h: number, pad = 0, maxZoom = 22): { center: LngLat; zoom: number } {
	const y = (lat: number) => Math.asinh(Math.tan(Math.max(-85, Math.min(85, lat)) * D)) / (2 * Math.PI),
		s = y(b.getSouth()),
		n = y(b.getNorth());
	const room = (px: number, span: number) => Math.log2(Math.max(px - 2 * pad, 1) / (512 * Math.max(span, 1e-12)));
	return {
		center: new LngLat((b.getWest() + b.getEast()) / 2, Math.atan(Math.sinh((s + n) * Math.PI)) / D),
		zoom: Math.min(room(w, (b.getEast() - b.getWest()) / 360), room(h, n - s), maxZoom),
	};
}
