// 点群の座標系：指定（?crs=）→ ファイルの WKT → GeoTIFF のキー、の順（v2 と同じ）。日本の配布物は書いていない物が多いので、どれも無ければ、見ている所に落ちる平面直角座標の系を探す。
import { crsFromWKT, parseWKTTree } from "geopbf/proj";
import type { WKTArg, WKTNode } from "geopbf/proj";
import { epsgToWKT } from "geopbf/epsg";
import { dot, ecef, unit } from "../src/math.ts";

/** ll＝元の座標 → 経緯度・unit＝高さの単位（m）・ground＝高さが楕円体から（標高でない）なので、地面に合わせる・guess＝推した平面直角の系 */
export interface Crs {
	ll(p: number[]): ArrayLike<number>;
	unit: number;
	lonlat: boolean;
	ground: boolean;
	label: string;
	guess?: number;
}
const find = (n: WKTArg | null | undefined, re: RegExp): WKTNode | null => {
	if (!n || typeof n !== "object") return null;
	if (re.test(n.name)) return n;
	for (const a of n.args ?? []) {
		const r = find(a, re);
		if (r) return r;
	}
	return null;
};
const unitOf = (n: WKTNode | null): number | null => {
	const u = (n?.args ?? []).filter((a) => a && typeof a === "object" && /^(UNIT|LENGTHUNIT)$/.test(a.name)).pop() as WKTNode | undefined;
	return typeof u?.args[1] === "number" ? u.args[1] : null;
};
/** 推してよい、見ている所からの隔たり（km） */
const NEAR = 60;

export function crsOf(o: {
	given?: string | null;
	wkt?: string | null;
	epsg?: number | null;
	/** GeoTIFF のキーに高さの系が在る */ level?: boolean;
	/** 点群の真ん中（元の座標） */ center: number[];
	/** 見ている所 */ near: [number, number];
}): Crs {
	const code = o.given?.trim().match(/^(?:EPSG:)?(\d+)$/i)?.[1] ?? (o.given || o.wkt ? null : o.epsg);
	let src = code ? epsgToWKT(+code) : o.given || o.wkt,
		guess: number | undefined;
	if (code && !src) throw new Error(`unsupported CRS (EPSG:${code})`);
	if (!src) {
		const at = unit(ecef(...o.near)),
			all = Array.from({ length: 19 }, (_, i) => {
				const wkt = epsgToWKT(6669 + i),
					ll = wkt && crsFromWKT(wkt).toLonLat?.(o.center);
				return { zone: i + 1, wkt, km: ll ? Math.acos(Math.min(1, dot(at, unit(ecef(ll[0], ll[1]))))) * 6371 : Infinity };
			})
				.filter((z) => Number.isFinite(z.km))
				.sort((a, b) => a.km - b.km);
		if (!all[0]?.wkt || all[0].km > NEAR) throw new Error("no CRS");
		({ wkt: src, zone: guess } = all[0] as { wkt: string; zone: number });
	}
	const crs = crsFromWKT(src);
	if (crs.kind === "other") throw new Error(`unsupported CRS (${crs.label})`);
	const tree = parseWKTTree(src),
		v = find(tree, /^(VERT_CS|VERTCRS|VERTICALCRS)$/),
		flat = find(tree, /^(PROJCS|PROJCRS)$/),
		web = /PROJECTION\["?(Mercator|Popular_Visualisation)|Pseudo-Mercator/i.test(src);
	return {
		ll: crs.toLonLat ?? ((p) => p),
		unit: unitOf(v) || unitOf(flat) || 1,
		lonlat: !flat,
		label: crs.label,
		guess,
		ground: v ? /ellipsoid/i.test(JSON.stringify(v)) : !(o.level && !o.given && !o.wkt) && (!flat || web),
	};
}
