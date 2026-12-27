// 建物を描く時の高さ（gpu/wgsl.ts の建物の VS と同じ決まりを JS で）。問い合わせ（healpix-query.ts）が、本来の形でなく「今描かれている形」で当てるために使う。
// 真上で建物を全部平らな足形にする傾きの上限［rad］＝地形を平らに描く所（globe の dispPf の 0.06）と同じ（2026-12-24 Kenji「チルトなしでは建物の 3D 表示をやめ、完全にフットプリントで」：
//   旧 0.02（約 1.1°）＝ドラッグで真上へ戻すと 1〜2° 残って、地面は平らなのに建物だけ全部立っていた）
/** これより真上（傾き rad）では、建物を全部平らな足形で描く */
export const BLD_FLAT_PITCH = 0.06;
/** 平らな足形を地面から浮かせる高さ（m） */
const FLAT_M = 2;
/** 高さ z（m・足元から）の頂点を描く高さ。minH＝立てる高さの下限（m・view.bldMinH）：これより低い建物は平ら。橋と立体の道は平らにしない（呼び手がこれを通さない） */
export function drawnHeight(z: number, pitch: number, minH: number): number {
	if (pitch < BLD_FLAT_PITCH) return FLAT_M;
	if (!(minH > 0) || !(z > 0)) return z;
	const u = Math.max(0, Math.min(1, (z - minH * 0.85) / (minH * 0.15))), k = u * u * (3 - 2 * u);
	return z * k + (1 - k) * FLAT_M;
}
