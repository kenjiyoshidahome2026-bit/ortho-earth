// 地理院の注記（Anno → places）に英語名を付ける（2026-12-08・Kenji「次の焼き直しで英語名を付ける」）。
// 地理院の最適化ベクトルタイルの注記は日本語（vt_text）だけ＝地理院の束の places に name:en が 1 件も無く、unmap-equaltiles の ?names=en が日本の中で効かなかった。
// OSM の地名・駅の点（name と name:en を持つ物）から、同じ名前で一番近い物の name:en を写す。
//   市区町村名（kind＝city／town／village／suburb）は注記の位置が OSM の点から 10〜20 km 離れる（1 つの市町村に 2〜3 点ある）＝広く探す。
//   町丁目・集落・駅は同じ名前が近くの別の町にもある＝近くだけ探す。駅は「東京」と「東京駅」のどちらの綴りでも当てる。
import fs from "node:fs";
import readline from "node:readline";

/** 探す半径（km）：市区町村名は広く・他は近くだけ */
export const NAME_RADIUS_KM = { city: 40, town: 40, village: 40, suburb: 40, state: 300 };
export const NAME_RADIUS_DEFAULT_KM = 3;
const noEki = s => s.replace(/駅$/, "");
const km = (a, b, c, d) => { const R = Math.PI / 180, x = (c - a) * R * Math.cos((b + d) / 2 * R), y = (d - b) * R; return Math.hypot(x, y) * 6371; };

/**
 * OSM の点（GeoJSONSeq・osmium export や ogr2ogr の出力・属性＝タグ）から、name と name:en を持つ地名・駅だけを 1 つの JSON（[name, en, lon, lat, 駅か] の列）へ。
 * @returns {Promise<number>} 書いた点の数
 */
export async function prepareOsmNames(src, outFile, box) {
	const rl = readline.createInterface({ input: fs.createReadStream(src), crlfDelay: Infinity }), rows = [];
	for await (let line of rl) {
		if (line.charCodeAt(0) === 0x1e) line = line.slice(1);
		if (!line || line.indexOf('"name:en"') < 0) continue;
		let f; try { f = JSON.parse(line); } catch { continue; }
		const t = f.properties, g = f.geometry; if (!t || !g || g.type !== "Point" || !t.name || !t["name:en"]) continue;
		const station = t.railway === "station" || (t.public_transport === "station" && !!t.railway);
		if (!t.place && !station) continue;
		const [lon, lat] = g.coordinates; if (box && (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3])) continue;
		rows.push([String(t.name), String(t["name:en"]), +lon.toFixed(5), +lat.toFixed(5), station ? 1 : 0]);
	}
	fs.writeFileSync(outFile, JSON.stringify(rows));
	return rows.length;
}

/** 名前の引き：rows＝prepareOsmNames の列 → (name, kind, lon, lat) → name:en か null */
export function osmNameIndex(rows) {
	const by = new Map(), add = (k, r) => { const a = by.get(k); if (a) a.push(r); else by.set(k, [r]); };
	for (const r of rows) { add(r[0], r); if (r[4] && noEki(r[0]) !== r[0]) add(noEki(r[0]), r); }
	return (name, kind, lon, lat) => {
		const station = kind === "station", keys = station ? [name, noEki(name), name + "駅"] : [name], lim = NAME_RADIUS_KM[kind] ?? NAME_RADIUS_DEFAULT_KM;
		let best = null, bd = lim;
		for (const k of new Set(keys)) for (const r of by.get(k) ?? []) {
			if (station !== !!r[4]) continue;   // 駅は駅どうし・地名は地名どうし（「渋谷」の町と駅を混ぜない）
			const d = km(lon, lat, r[2], r[3]); if (d <= bd) { bd = d; best = r; }
		}
		return best ? best[1] : null;
	};
}
/** 働き手用：ファイルから引きを作る（無ければ null） */
export const osmNameFile = file => fs.existsSync(file) ? osmNameIndex(JSON.parse(fs.readFileSync(file, "utf8"))) : null;
