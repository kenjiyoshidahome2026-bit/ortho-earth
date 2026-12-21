// /mars/＝惑星の部品 @ortho-earth/planet の素朴なデモ（2026-12-22）。中身（色・陰影・太陽光・満ち欠け・表／裏・日時）は全部 packages/planet。
// ここは出典を入れて 1 回呼ぶだけ（Kenji「右下の attr は上から入れる」）。?dem=・?color= で束の置き場を変えられる（手元の焼きを見る時）
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { createPlanet } from "@ortho-earth/planet";

const q = new URLSearchParams(location.search);
createPlanet({
	body: "mars",
	target: "#map",
	attribution: {
		dem: "Elevation: NASA/GSFC MGS MOLA Science Team · ESA/DLR/FU Berlin Mars Express HRSC (CC BY-SA 3.0 IGO) · Fergason, Hare &amp; Laura 2018 (USGS)",
		color: "Colour: NASA/JPL Viking Orbiter · USGS MDIM 2.1 · colorization NASA Ames",
	},
	dem: q.get("dem") ?? undefined, color: q.get("color") ?? undefined,
	urlState: true,   // 視点・日時（t=）・太陽光の入り切り（?light=0）を URL に残す
	onMap: () => dismissBoot(),
}).catch(e => { console.error("[mars] startup failed", e); dismissBoot(); });
