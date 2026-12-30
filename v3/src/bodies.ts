// 描ける天体の表。楕円体・色・絵・標高の束・寄れる深さ。地球の他は、標高と色の束が在れば地面まで寄れる。
import { HPX_ELLIPSOIDS } from "equaltiles";
import { BODIES, SATELLITES } from "./ephem.ts";
import { wholeZoom } from "./math.ts";
import type { Credit } from "./sources.ts";

/** 標高の束（hpxd）と色の束（面ごとの PMTiles・WebP） */
export interface Terrain {
	dem: string;
	color: string;
	credit: Credit[];
}
export interface BodyInfo {
	id: string;
	name: string;
	/** 赤道半径（m）・扁平率 */ a: number;
	f: number;
	/** equaltiles の楕円体の名前（束が在る物だけ） */ ellipsoid?: string;
	color: [number, number, number];
	/** 絵（正距円筒）。無ければ色だけ */ picture?: string;
	ring?: { inner: number; outer: number };
	/** 冥王星の他の準惑星（控えめに出す） */ dwarf?: boolean;
	/** 衛星なら親 */ parent?: string;
	/** 一番低い所（基準面から下へ m）と一番高い所 */ low: number;
	high: number;
	/** 寄れる深さ（地球の目盛り）。星の大きさに対して、どれも同じ所まで */ maxZoom: number;
}
const SKY = "sky/",
	R2 = "https://r2.equaltiles.org/GIS/hpx/";
/** 引いた地球に貼る絵（正距円筒・左端＝西経 180 度・横 2048） */
export const EARTH_PICTURES = { day: SKY + "earth.webp", night: SKY + "earth-night.webp", clouds: SKY + "earth-clouds.webp" };
/** 同じ絵の横 4096（計 1.9 MB）。起動では読まず、地図が落ち着いてから替える（Gpu.refine） */
export const EARTH_FINE = [SKY + "earth-4k.webp", SKY + "earth-night-4k.webp", SKY + "earth-clouds-4k.webp"];
export const STARS = SKY + "stars.bin",
	NAMES = SKY + "names.json",
	FIGURES = SKY + "figures.json",
	RING_PICTURE = SKY + "saturn-ring.png";
const NOMENCLATURE: Credit = { text: "Place names: IAU / USGS Gazetteer of Planetary Nomenclature" };
/** 標高の在る星。束と出典は v2 の moon・mars・mercury・venus の頁と同じ */
export const TERRAINS: Record<string, Terrain> = {
	moon: {
		dem: R2 + "jtrial-parts/moon-dem/",
		color: R2 + "moon-color/",
		credit: [
			{ text: "LOLA: NASA LRO LOLA Team" },
			{ text: "SLDEM2015: NASA/JAXA (Barker et al. 2016)" },
			{ text: "South pole: Barker et al. 2023" },
			{ text: "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)" },
		],
	},
	mars: {
		dem: R2 + "mars-dem/",
		color: R2 + "mars-color/",
		credit: [
			NOMENCLATURE,
			{ text: "Elevation: NASA/GSFC MGS MOLA Science Team" },
			{ text: "ESA/DLR/FU Berlin Mars Express HRSC (CC BY-SA 3.0 IGO)" },
			{ text: "Fergason, Hare & Laura 2018 (USGS)" },
			{ text: "Colour: NASA/JPL Viking Orbiter, USGS MDIM 2.1, colorization NASA Ames" },
		],
	},
	mercury: {
		dem: R2 + "mercury-dem/",
		color: R2 + "mercury-color/",
		credit: [
			NOMENCLATURE,
			{ text: "Elevation: NASA/JHUAPL/Carnegie Institution of Washington MESSENGER, USGS Astrogeology (Becker et al. 2016)" },
			{ text: "Colour: MESSENGER MDIS enhanced colour (NASA/JHUAPL/CIW), USGS Astrogeology" },
		],
	},
	venus: {
		dem: R2 + "venus-dem/",
		color: R2 + "venus-color/",
		credit: [
			NOMENCLATURE,
			{ text: "Elevation: NASA/JPL Magellan, USGS Astrogeology" },
			{ text: "Radar: NASA/JPL Magellan SAR, USGS Astrogeology" },
		],
	},
};
/** 恒星と天体の絵の出典（いつも出す） */
export const SKY_CREDIT: Credit[] = [
	{ text: "Planet textures: Solar System Scope (CC BY 4.0)", href: "https://www.solarsystemscope.com/textures/" },
	{ text: "Pluto: NASA/JHUAPL/SwRI" },
	{
		text: "Stars, constellation lines and Messier objects: d3-celestial © Olaf Frohn (BSD)",
		href: "https://github.com/ofrohn/d3-celestial",
	},
];

const RANGE: Record<string, [number, number]> = {
	earth: [500, 9000],
	moon: [9500, 11000],
	mars: [8500, 22000],
	mercury: [6000, 5000],
	venus: [3000, 11500],
};
/** 絵の無い星：衛星と、まだ誰も全体を写していない準惑星（ケレスは絵が在るが、まだ入れていない）は色だけ */
const info = (b: { id: string; name: string; radiusKm: number; color: readonly number[]; dwarf?: boolean }, parent?: string): BodyInfo => {
	const key = b.id === "earth" ? "WGS84" : b.id.toUpperCase(),
		e = (HPX_ELLIPSOIDS as Record<string, { a: number; b: number }>)[key],
		[low, high] = RANGE[b.id] ?? [0, 0];
	const egg = b.id === "haumea"; // 速い自転で潰れた形：2,122×1,688×1,036 km の、赤道の 2 軸はならす
	const a = egg ? 952500 : (e?.a ?? b.radiusKm * 1000);
	return {
		id: b.id,
		name: b.name,
		a,
		f: egg ? 1 - 518 / 952.5 : e ? 1 - e.b / e.a : 0,
		...(e && { ellipsoid: key }),
		color: [...b.color] as [number, number, number],
		...(b.dwarf && { dwarf: true }),
		...(parent ? { parent } : b.dwarf ? {} : { picture: SKY + b.id + ".webp" }),
		low,
		high,
		maxZoom: b.id === "earth" ? 20 : (e ? 16 : 4) + wholeZoom(a),
	};
};
export const ALL: BodyInfo[] = [
	...BODIES.map((b) => ({
		...info(b, b.id === "moon" ? "earth" : undefined),
		...(b.id === "moon" && { picture: SKY + "moon.webp" }),
		...(b.ring && { ring: b.ring }),
	})),
	...SATELLITES.map((b) => info(b, b.parent)),
];
export const byId: ReadonlyMap<string, BodyInfo> = new Map(ALL.map((b) => [b.id, b]));
export const EARTH = byId.get("earth")!;
