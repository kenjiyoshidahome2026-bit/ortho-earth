// 束（EqualTiles）の置き場。どれも index.json の在るフォルダの URL。
export interface Sources {
	/** 地図（earth・landuse・water・roads）。2 つ目からは「直し」＝同じタイルが在れば、持っている層を差し替える */
	map: string[];
	/** 標高（hpxd）。null＝平らな地球 */
	dem: string | null;
	/** 地名の点 */
	places: string | null;
	/** 建物（buildings・buildings3d）。2 つ目からは「直し」＝同じタイルが在れば丸ごと差し替える */
	buildings: string[];
	/** 鉄塔と電線（層 power）。無ければ描かない */
	power?: string | null;
	/** 目録が出典を持たない束の分の出典 */
	credit?: string[];
}
const R2 = "https://r2.equaltiles.org/GIS/hpx/", HF = "https://huggingface.co/datasets/KenjiYoshida/";
/** 既定＝unmap-equaltiles と同じ束（R2） */
export const DEFAULT: Sources = {
	map: [R2 + "jtrial-parts/base/", R2 + "jtrial/world/roads-patch/"], dem: R2 + "jtrial-parts/dem/", places: R2 + "jtrial/world/places/",
	buildings: [R2 + "jtrial-parts/buildings/", R2 + "jtrial-parts/buildings-patch/"],
	power: R2 + "jtrial/world/japan-infra/", credit: ["Power lines: GSI Optimal Vector Tiles (processed), © OpenStreetMap contributors"],
};
/** 誰でも読める公開の束（Hugging Face） */
export const PUBLIC: Sources = {
	map: [HF + "equaltiles-osm-mlt/resolve/main/"], dem: HF + "equaltiles-dem/resolve/main/", places: HF + "equaltiles-osm-mlt/resolve/main/places/",
	buildings: [HF + "equaltiles-osm/resolve/main/"],
};
/** 1 つのフォルダの下に map/ dem/ places/ buildings/ power/ を並べた置き場（手元の試し・検定） */
export const folder = (base: string): Sources => {
	const b = base.replace(/\/?$/, "/");
	return { map: [b + "map/"], dem: b + "dem/", places: b + "places/", buildings: [b + "buildings/"], power: b + "power/" };
};
