// 共有URL（パーマリンク）codec：#zoom/lat/lon[/45t][/-30r][/15roll][/l=a.b][/c=dark][/c]。語順は地理院地図・OSMと同じ。
// 後置トークン＝ t:チルト(度) / r:方位(度) / roll:視線まわりの回転(度・2026-10-12・0 なら書かない) / l=点火チップのON集合 / c=配色テーマ名 / c:等高線（旧互換・裸のc＝別トークン）／
// t=時計の時刻（UTC・末尾 Z）/ s=時計の速度段（共通の時計＝#42・ortho-solar の hash と同じ書式）。無ければ実時間。
import type { CameraPose } from "./camera.ts";
const D2R = Math.PI / 180, R2D = 180 / Math.PI;

/** parseViewHash の戻り。角はラジアン。layers＝l= の集合（null＝未指定・[]＝全 OFF）。time＝t=（UTC 文字列）・speed＝s=。 */
export interface ParsedView {
	zoom: number; lat: number; lon: number;
	pitch: number; bearing: number; roll: number;
	layers: string[] | null; contour: boolean; theme: string | null; time: string | null; speed: number | null;
	/** 太陽系圏で注視している天体（f=moon・無し＝undefined）と寄りの総量（fz=） */
	focus?: string; focusZoom?: number;
}

// 経度を[-180,180)へ正規化（範囲内はそのまま返す＝1ulp も動かさない。180 は -180 に畳む＝geopbf/edit/sphere・equal と同じ半開区間）。
// 地球を回し続けるとlonが1周ごとに+360°累積し、シーン結合の原点相対float32の
// 前提|Δ|≤0.4°が壊れて基図が~44m格子に量子化される（「階段バグ」の正体。実測=保存カメラにlon 5539°=139°+15周）。
// 周期関数には無害＝見た目は一切変わらない。消すと再発する。
export const wrapLon = (lon: number): number => (Number.isFinite(lon) && (lon >= 180 || lon < -180)) ? ((lon + 180) % 360 + 360) % 360 - 180 : lon;

/** "#5/35.7/139.7/45t/60r" などを読む。3 項に満たない・数でなければ null。 */
export function parseViewHash(h: string | null | undefined): ParsedView | null {
	const p = (h || "").replace(/^#/, "").split("/").filter(Boolean);
	if (p.length < 3) return null;
	const zoom = +p[0], lat = +p[1], lon = +p[2];
	if (!Number.isFinite(zoom) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
	const v: ParsedView = { zoom, lat, lon, pitch: 0, bearing: 0, roll: 0, layers: null, contour: false, theme: null, time: null, speed: null };
	for (const t of p.slice(3)) {
		let m: RegExpExecArray | null;
		if ((m = /^(-?[\d.]+)t$/.exec(t))) v.pitch = +m[1] * D2R;
		else if ((m = /^(-?[\d.]+)r$/.exec(t))) v.bearing = +m[1] * D2R;
		else if ((m = /^(-?[\d.]+)roll$/.exec(t))) v.roll = +m[1] * D2R;
		else if ((m = /^l=(.*)$/.exec(t))) v.layers = m[1] ? m[1].split(".") : [];   // l=（空）＝全チップOFF も区別する
		else if ((m = /^t=([\dT:.+Z-]+)$/.exec(t))) v.time = m[1];   // 時計の時刻（UTC）＝"45t"（チルト）とは別トークン
		else if ((m = /^s=(-?\d+)$/.exec(t))) v.speed = +m[1];   // 時計の速度段
		else if ((m = /^c=([\w-]+)$/.exec(t))) v.theme = m[1];   // 配色テーマ（c=dark…台帳はアプリ側）。裸の c とは別トークン
		else if ((m = /^f=([a-z]+)$/.exec(t))) v.focus = m[1];   // 太陽系圏の注視（天体の id）
		else if ((m = /^fz=(-?[\d.]+)$/.exec(t))) v.focusZoom = +m[1];   // その寄りの総量（zoom＋spaceZoom）
		else if (t === "c") v.contour = true;
	}
	return v;
}

// 現在ビュー→ハッシュ。桁は lat/lon 5桁(≈1m)・zoom 2桁＝短く安定。既定と同じ項は省く＝素の視点はURLも素。
// extras＝アプリ固有の後置トークン（例: "l=rail.river"）。
/** 現在ビュー → hash。既定と同じ項（pitch 0・bearing 0・roll 0）は書かない。extras＝アプリ固有の後置トークン。 */
export function buildViewHash(cam: CameraPose, extras: string[] = []): string {
	const parts = [cam.zoom.toFixed(2), cam.center[1].toFixed(5), cam.center[0].toFixed(5)];
	if (cam.pitch! > 0.001) parts.push(Math.round(cam.pitch! * R2D) + "t");
	if (Math.abs(cam.bearing!) > 0.001) parts.push(Math.round(cam.bearing! * R2D) + "r");
	if (Math.abs(cam.roll || 0) > 0.001) parts.push(Math.round(cam.roll! * R2D) + "roll");
	for (const t of extras) parts.push(t);
	return "#" + parts.join("/");
}
