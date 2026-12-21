// /moon/＝月の部品 @ortho-earth/moon の素朴なデモ（2026-12-21・Kenji「単純なデモでいいです。仕上げは別のアプリでやりましょう」）。
// 中身（色・陰影・地名 26 言語・太陽光と地球光・表／裏・日時）は全部 packages/moon。ここは出典を入れて 1 回呼ぶだけ（Kenji「右下の attr は上から入れる」）。
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { createMoon } from "@ortho-earth/moon";

createMoon({
	target: "#map",
	attribution: {
		dem: "LOLA: NASA LRO LOLA Team · SLDEM2015: NASA/JAXA (Barker et al. 2016) · South pole: Barker et al. 2023",
		color: "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)",
		names: "Names: IAU WGPSN / USGS Gazetteer of Planetary Nomenclature",
	},
	urlState: true,   // 視点・日時（t=）・太陽光の入り切り（?light=0）を URL に残す＝共有で同じ月
	onMap: () => dismissBoot(),
}).catch(e => { console.error("[moon] startup failed", e); dismissBoot(); });
