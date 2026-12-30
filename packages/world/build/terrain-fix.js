// 地形の物理量の直し（seed/terrains-fix.json）と、桁の違う値の検札。Wikidata には、桁区切りを小数点と読んだ流量（8.400＝8,400 m³/s）や、ha のまま入った流域面積がある。
export function fixTerrains(TerrainDB, fix = {}) {
	for (const [qid, { why, ...values }] of Object.entries(fix)) {
		if (qid === "_doc") continue;
		const t = TerrainDB.find(t => t.qid === qid); if (!t) continue;
		for (const [k, v] of Object.entries(values)) v == null ? delete t[k] : t[k] = v;
	}
	return TerrainDB;
}
const LAND_BASIN = 7.2e6;   // いちばん広い流域（アマゾン 約 705 万 km²）より上は無い
const DRIEST = 1e-4;   // 流量 ÷ 流域面積（m³/s/km²）。乾いたリオ・グランデ・クーパー・クリークでも 0.00018 以上
export function oddTerrain(t) {
	if (t.basin > LAND_BASIN) return `流域面積が大きすぎる ${t.basin} km²`;
	if (t.basin && t.discharge && t.discharge / t.basin < DRIEST) return `流域の割に流量が小さすぎる ${t.discharge} m³/s（流域 ${t.basin} km²）`;
	return null;
}
