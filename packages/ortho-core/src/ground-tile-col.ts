// 地面の色をタイルごとの絵に焼く時の部品（2026-12-03・タイル単位の地面＝?ground=tiles）。
// 地面アトラス（経緯度の窓）を通さず、地面のタイル（EqualTiles の 1 枚）の面の座標へ直接焼く＝極も経度 ±180° も経緯度の四角を通らない。
// ここは焼く前の下ごしらえ（どの面のどの升目か・面の中心の経度・掛かる束を選ぶ外接）と、シェーダの写し方（wgsl.ts の hpxTileUV）の JS 版（検定用）。
// DOM にも GPU にも触れない純関数。
import { cellOf, xyfToLonLat, hpxLat } from "./healpix.ts";

export interface GroundTileGeo {
	order: number; face: number; ix: number; iy: number;
	/** 2^order */
	n: number;
	/** 面の中心の経度（度・±180） */
	cLon: number;
	/** 外接 [西, 南, 東, 北]。経度は cLon からの差（度）。極に触れる 1 枚は経度が 1 周（ring） */
	bb: [number, number, number, number];
	ring: boolean;
}

const wrap180 = (d: number): number => d - 360 * Math.floor((d + 180) / 360);

/** 面の中心の経度（度）。北の面 k・南の面 8+k＝(k + 0.5)·90°・赤道の面 4+k＝k·90° */
export function faceCenterLon(face: number): number {
	const k = face % 4, row = Math.floor(face / 4);
	return wrap180((row === 1 ? k : k + 0.5) * 90);
}

/** 地面のタイル（order, npix）の下ごしらえ */
export function groundTileGeo(order: number, npix: number): GroundTileGeo {
	const c = cellOf(order, npix), n = 2 ** order, cLon = faceCenterLon(c.face);
	const north = c.face < 4 && c.ix === n - 1 && c.iy === n - 1, south = c.face >= 8 && c.ix === 0 && c.iy === 0;
	let w = Infinity, s = Infinity, e = -Infinity, nn = -Infinity;
	const ll = [0, 0], K = 8;
	for (let i = 0; i <= K; i++) for (let j = 0; j <= K; j++) {
		if (i > 0 && i < K && j > 0 && j < K) continue;   // 縁だけ（面の座標の四角の縁＝経緯度の外接は縁で決まる）
		xyfToLonLat(c.face, (c.ix + i / K) / n, (c.iy + j / K) / n, ll);
		const dl = wrap180(ll[0] - cLon);
		if (dl < w) w = dl; if (dl > e) e = dl; if (ll[1] < s) s = ll[1]; if (ll[1] > nn) nn = ll[1];
	}
	const ring = north || south;
	if (north) nn = 90;
	if (south) s = -90;
	return { order, face: c.face, ix: c.ix, iy: c.iy, n, cLon, bb: ring ? [-180, s, 180, nn] : [w, s, e, nn], ring };
}

/** 束の外接（経度は cLon からの差・1 周ずれていてもよい）がタイルの外接に掛かるか。pad＝余白（度） */
export function bbHits(t: GroundTileGeo, w: number, s: number, e: number, n: number, pad = 0): boolean {
	if (n < t.bb[1] - pad || s > t.bb[3] + pad) return false;
	if (t.ring || e - w >= 360) return true;
	for (const sh of [0, 360, -360]) if (w + sh <= t.bb[2] + pad && e + sh >= t.bb[0] - pad) return true;
	return false;
}

/** シェーダ（wgsl.ts の hpxTileUV）の JS 版：ll＝(cLon からの経度の差, 緯度)（度） → (u, v, 有効)。u, v＝タイルの上の位置（0〜1・角から角） */
export function hpxTileUV(dLon: number, lat: number, face: number, n: number, ix: number, iy: number): [number, number, number] {
	const row = Math.floor(face / 4), k = face % 4;
	const tq = dLon / 90, ttR = tq - 4 * Math.floor((tq + 2) / 4);
	lat = hpxLat(Math.max(-90, Math.min(90, lat)));   // 測地緯度 → HEALPix の緯度（版が authalic なら等積緯度）。以下の式は版によらない
	const z = Math.sin(lat * Math.PI / 180);
	let x: number, y: number, ok = Math.abs(ttR) <= 1.25;
	if (row === 0 && z > 2 / 3) {
		const tmp = Math.sqrt(6) * Math.sin((90 - lat) * Math.PI / 360), tp = 0.5 + ttR;
		x = 1 - (1 - tp) * tmp; y = 1 - tp * tmp;
	} else if (row === 2 && z < -2 / 3) {
		const tmp = Math.sqrt(6) * Math.sin((90 + lat) * Math.PI / 360), tp = 0.5 + ttR;
		x = tp * tmp; y = (1 - tp) * tmp;
	} else {
		if ((row === 0 && z < -2 / 3) || (row === 2 && z > 2 / 3)) ok = false;
		const c = row === 1 ? k : k + 0.5;
		const jP = 0.5 + c + ttR - 0.75 * z, jM = 0.5 + c + ttR + 0.75 * z;
		const ifm = row === 0 ? k + 1 : k, ifp = row === 2 ? k + 1 : k;
		x = jM - ifm; y = 1 - (jP - ifp);
	}
	return [x * n - ix, y * n - iy, ok ? 1 : 0];
}
