// 月の EqualTiles（試作・2026-12-21・Kenji「月を標高入りの HEALPix で作る」）＝部品 @ortho-earth/moon を呼ぶだけの頁。
// 中身（色・陰影・地名 26 言語・太陽光と地球光・表／裏・日時）は packages/moon（Kenji「モジュールを作って、それを moon から呼ぶように」）。
// 出典（右下）はこの頁が入れる（Kenji「右下の attr は上から入れる」）。
// 頁だけの URL の決まり（切り分け・手元の焼き用）：
//   ?data=<URL>＝手元の焼き（dem-hpxd-pm/ と color-o12-pm/ の親・dev は /local/moon/＝MOON_DATA）。?shade=0..1＝陰影の濃さ。?sun=方位,高度＝照明を切った時の陰影の向き
//   ?names=0＝地名なし。?light=0＝太陽光を切って開く（画面のスイッチでも切り替わり URL に残る）。?gain=・?earthshine=＝昼側の強め・地球光
//   ?dempin=0＝標高の常駐なし・?demwarm=0＝先読みだけやめる（比べる用）。?debug=1＝window.__map 等
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { createMoon } from "@ortho-earth/moon";

const Q = new URLSearchParams(location.search);
const DATA = Q.get("data") ? new URL(Q.get("data")!.replace(/\/?$/, "/"), location.href).href : null;
const num = (k: string) => Q.get(k) != null && Number.isFinite(+Q.get(k)!) ? +Q.get(k)! : undefined;
const sun = Q.get("sun")?.split(",").map(Number);

createMoon({
	target: "#map",
	attribution: {
		dem: "LOLA: NASA LRO LOLA Team · SLDEM2015: NASA/JAXA (Barker et al. 2016) · South pole: Barker et al. 2023",
		color: "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)",
		names: "Names: IAU WGPSN / USGS Gazetteer of Planetary Nomenclature",
	},
	...(DATA ? { dem: DATA + "dem-hpxd-pm/", color: DATA + "color-o12-pm/" } : {}),
	urlState: true,
	names: Q.get("names") !== "0",
	shade: num("shade"), gain: num("gain"), earthshine: num("earthshine"),
	...(sun?.length === 2 && sun.every(Number.isFinite) ? { fixedSun: sun as [number, number] } : {}),
	...(Q.get("dempin") === "0" ? { resident: null, prefetch: null } : Q.get("demwarm") === "0" ? { prefetch: null } : {}),
	debug: Q.get("debug") === "1",
	onMap: () => dismissBoot(),
}).catch(e => { console.error("[moon] startup failed", e); dismissBoot(); });
