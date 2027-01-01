// 束（EqualTiles）の置き場。どれも index.json の在るフォルダの URL。
import { TERRAINS } from "./bodies.ts";
import type { Terrain } from "./bodies.ts";
import type { Overlay } from "./overlay.ts";
import type { Relief } from "./relief.ts";

/** 出典 1 つ。href・licence＝https の行き先 */
export interface Credit {
	text: string;
	href?: string;
	licence?: string;
	/** 目録の文にこの語があれば、この項は出さない（目録の方が詳しい） */
	unless?: string;
}
export interface Sources {
	/** 地図（earth・landuse・water・roads）。2 つ目からは「直し」＝同じタイルが在れば、持っている層を差し替える。空＝地図の無い海の色の球（上に絵を重ねて使う） */
	map: string[];
	/** map が空の時の、球の色（既定＝海の色） */ plain?: string;
	/** 海岸の在る所だけの、細かい陸（層 earth・tools/make-coast.mjs が作る）。無ければ地図の束の陸のまま */
	coast?: string | null;
	/** 標高（hpxd）。null＝平らな地球 */
	dem: string | null;
	/** 別の標高データ。在る所だけ dem に代える */
	relief?: Relief | null;
	/** 地名の点 */
	places: string | null;
	/** 言語ごとの地名の表（<言語>.json・tools/make-place-words.mjs が作る）のフォルダ。無ければ束の名前だけ */
	words?: string | null;
	/** 建物（buildings・buildings3d）。2 つ目からは「直し」＝同じタイルが在れば丸ごと差し替える */
	buildings: string[];
	/** 遠い建物用の軽い束（立体を箱にした物・tools/make-far-buildings.mjs が作る）。無い時も、束に無いタイルも、buildings から読む */
	far?: string | null;
	/** 建物ごとの細かい形（LoD3）の置き場：index.json の目録と GLB。無ければ出さない */
	models?: string | null;
	/** 鉄塔と電線（層 power）・索道（層 aerialways）。無ければ描かない */
	power?: string | null;
	/** 引いた時の地名と線（国名・首都・国境・川・湖＝tools/make-world.mjs が作る）。無ければ出さない */
	world?: string | null;
	/** 引いた時に地図の代わりに見せる衛星の絵（陸だけ）。無ければ地図のまま */
	satellite?: string | null;
	/** 雲のサーバー（cloud-server/）のフォルダ：全球 1 枚の今の雲。引いた地球の雲も、これになる。無い時と読めない時は、寄った地図の雲は衛星を直に読み、引いた地球は決まった絵のまま */
	clouds?: string | null;
	/** 地球の他の、地面まで寄れる星（月・火星・水星・金星）の標高と色。無い星は絵だけ */
	bodies?: Record<string, Terrain>;
	/** 地図の上に重ねるデータ：`geopbf equalsplit` が書いたフォルダ */
	overlays?: Overlay[];
	/** 目録の出典に足す出典（目録に書かれていない物） */
	credit?: Credit[];
}
const R2 = "https://r2.equaltiles.org/GIS/hpx/";
const OSM: Credit = { text: "© OpenStreetMap", href: "https://www.openstreetmap.org/copyright" },
	SELF: Credit = { text: "EqualTiles" };
/** R2 の建物の束に混ぜた各国の LoD2。建物の目録（版数 1.0 から）が国と州ごとに言う。目録を読む前と、遠くの箱の束だけの間はこの短い版を出す */
const LOD2: Credit[] = [
	{ text: "3DBAG by tudelft3d and 3DGI (CC BY 4.0)", href: "https://3dbag.nl/" },
	{ text: "swissBUILDINGS3D © swisstopo", href: "https://www.swisstopo.admin.ch/" },
	{ text: "Bâtiments 3D © ACT Luxembourg (CC0)", href: "https://data.public.lu/" },
	{
		text: "Building 3D model data: Republic of Estonia Land and Spatial Development Board 2026",
		href: "https://geoportaal.maaruum.ee/",
		licence: "https://geoportaal.maaruum.ee/opendata-licence",
	},
	{
		text: "LoD2 3D-Gebäudemodelle © GeoBasis-DE / Vermessungsverwaltungen der Länder (dl-de/by-2-0, dl-de/zero-2-0, CC BY 4.0)",
		licence: "https://www.govdata.de/dl-de/by-2-0",
	},
	{ text: "Modele 3D budynków LOD2 © GUGiK", href: "https://www.geoportal.gov.pl/" },
	{ text: "3D Building Model © City of New York", href: "https://opendata.cityofnewyork.us/" },
].map((c) => ({ ...c, unless: "3DBAG" }));
/** 本物の雲を入れた時だけ出す出典。年は、見ている観測の年 */
export const cloudCredit = (year: number): Credit[] => [
	{
		text: "Clouds: NASA EOSDIS GIBS (Himawari: JMA, GOES: NOAA)",
		href: "https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api",
	},
	{ text: `Contains modified EUMETSAT Meteosat data ${year}`, href: "https://view.eumetsat.int/" },
];
/** 頁と一緒に置く束（public/world/） */
export const WORLD = "world/";
/** Sentinel-2 の全陸地。段 0〜9 の軽い版（v3 が使うのは段 8 まで） */
const SENTINEL2 = R2 + "jtrial/world/sentinel2/";
const ESA: Credit = {
	text: "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0)",
	href: "https://esa-worldcover.org/",
};
/** 既定＝unmap-equaltiles と同じ束（R2） */
export const DEFAULT: Sources = {
	map: [R2 + "jtrial-parts/base/", R2 + "jtrial/world/roads-patch/"],
	coast: R2 + "jtrial/world/coast/",
	dem: R2 + "jtrial-parts/dem/",
	places: R2 + "jtrial/world/places/",
	words: R2 + "jtrial/world/places/words/",
	buildings: [R2 + "jtrial-parts/buildings/", R2 + "jtrial-parts/buildings-patch/"],
	far: R2 + "jtrial/world/buildings-far/",
	models: R2 + "jtrial/world/buildings-lod3/",
	power: R2 + "jtrial/world/japan-infra/",
	world: WORLD,
	satellite: SENTINEL2,
	clouds: "https://www.ortho-earth.com/clouds/",
	bodies: TERRAINS,
	credit: [
		OSM,
		SELF,
		{ text: "索道と送電線の形：国土地理院最適化ベクトルタイルを加工して作成", href: "https://github.com/gsi-cyberjapan/optimal_bvmap" },
		...LOD2,
		ESA,
	],
};
/** 1 つのフォルダの下に map/ dem/ places/ buildings/ power/ を並べた置き場（手元の試し・検定） */
export const folder = (base: string): Sources => {
	const b = base.replace(/\/?$/, "/");
	return { map: [b + "map/"], dem: b + "dem/", places: b + "places/", buildings: [b + "buildings/"], power: b + "power/" };
};
/** 画面に出す出典：足す分＋目録の文を項目ごとに分けた物。同じ物と、「© OpenStreetMap」だけの項の重なりは 1 つにする */
export function credits(extra: Credit[], catalogs: string[]): Credit[] {
	const osm = extra.includes(OSM),
		out = new Map(extra.filter((c) => !c.unless || !catalogs.some((t) => t.includes(c.unless!))).map((c) => [c.text, c]));
	for (const text of catalogs.flatMap((t) => t.split(/\s*(?:·|\n)\s*/)).map((t) => t.trim()))
		if (text && !out.has(text) && !(osm && /^©?\s*OpenStreetMap( contributors)?( \(ODbL\))?\.?$/i.test(text))) out.set(text, { text });
	return [...out.values()];
}
