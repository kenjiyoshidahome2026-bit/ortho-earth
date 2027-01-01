// 建物の押し出し（LOD1相当）：bvmap の BldA フットプリントを高さ方向に立ち上げる。
// bvmap に高さ属性は無いので vt_code(建物種別)から概略高さを推定。屋根(earcut)＋壁(各辺のquad)を生成。
// 建物の実メッシュ（正確な高さ/屋根）への"扉"の叩き台。
import earcut from "earcut";
import { tileLocalToLonLat } from "./tile.ts";
import type { TileProj } from "./tilegrid.ts";
import { polygons } from "./decode.ts";   // フラットgeom({coords,ends})→[flat, holes]（build と共用）
import type { TileXYZ } from "./tile.ts";
import type { DecodedTile, DecodedGeom, DecodedFeature, TileData } from "./tileformat.ts";
import { assumedHeight } from "./bldheight.ts";
import { HAB_BIAS, type BuildingsGeom } from "./scene.ts";
import { ROAD_MESH_LAYER } from "./hpx-road-cover.ts";
import { TILE_CTL_K, quantTileLocal } from "./tilelocal.ts";
import { TREE_LAYER, TREE_ATTRS, TREE_STRIDE } from "./trees.ts";
/** 木の横の伸び（1＝高さからの形のまま）→ 8 B の上 6 bit（伸び×32・1〜63）。expandTrees・treeExpandWgsl は 0 を 32 と読む＝前の束も同じ形 */
const treeWidthQ = (w: number): number => Math.min(63, Math.max(1, Math.round((Number.isFinite(w) && w > 0 ? w : 1) * 32)));
import { TREE_TPL, TREE_SH, treeShade, TREE_H_STEP, TREE_WORDS } from "./treeshape.ts";
import { TOWER_TPL, TOWER_NRM, towerType, towerShade, towerBright, wireShade, wirePoints, earthPoints, sagOf, packSpanWord, WIRE_SEG, POWER_TW, POWER_SW, packTowerWord } from "./towershape.ts";
/** 鉄塔と径間の層（日本だけの束 japan-infra の層 power・kind＝tower／span・2026-12-25）。2D の線（kind＝line）と同じ層 */
export const POWER_LAYER = "power";

import { worldRadiusM } from "./camera.ts";
const EARTH_M = (): number => worldRadiusM();   // 単位球スケール換算（球6371000／楕円体a＝camera.js のノブに追随）
// 建物の高さの係数＝1.0（誇張しない・本人裁定 2026-09-27）。旧 1.6 は 2026-07-04 の叩き台の「見栄えの誇張」で、
// 2 日後の標高ポリシー（TERR_EXAG 1.7→1.0・地形を歪めない）に取り残されていた＝表の 9/16/34m が実際は 14.4/25.6/54.4m で立ち、
// 影は 1.6 倍長く、PLATEAU（実高さ）との被覆の切れ目に段差が出ていた。係数として残す＝見栄えの再導入でなく A/B と実験の口。
const EXAG = 1.0;
const ROOF = 1.0, WALL = 0.76;             // 陰影（屋根明／壁暗）
/** 壁の頂点の shade に辺の印を入れる（輪郭線・Kenji 2026-12-05「建物のエッジを効かせて」）：shade＝WALL_EDGE＋2k、k＝u＋2v＋4a＋8b（0〜15 の整数）。
 *  u＝壁の辺に沿って 0→1・v＝下 0／上 1・a／b＝辺の始点／終点が外形の角（折れが CORNER_DEG を超える）＝縦の線はそこだけ（丸い外形の縞を出さない）。
 *  描き手の頂点シェーダが読み解く（≥ 5 なら壁＝陰影は WALL）＝屋根（1.0）・浮いた部分の底（WALL）・線と点（1.0）はそのまま */
export const WALL_EDGE = 10;
const CORNER_DEG = 25, CORNER_COS = Math.cos(CORNER_DEG * Math.PI / 180), CORNER_MIN_M = 2.5;   // 角＝折れが 25° 超・前後の辺がどちらも 2.5 m 以上
const MESH_SUN = 0.12;   // メッシュの建物の、面の向きによる明るさの幅（南西からの光・2026-12-07〜）
// メッシュの建物の陰影を 1 つの数に詰める（2026-12-07・Kenji「まだ完全じゃない」＝建物は裏面も描く（cullMode none）。裏から見えた面
//   （1 枚だけの壁・閉じていない面の裏・巻きの誤り）が表の陰影のまま＝光と反対の暗さで出ていた）。
//   2 ＋ 明るさ（0〜1・1023 段）／1024 ＋ 光の分（±0.125・1023 段）／1024²。シェーダが読み解き、裏の面では光の分の符号を変える
//   （押し出しの建物は 0〜1 の素の値・壁の辺の印は 5 以上＝別の範囲）
export const meshShade = (base: number, sunT: number): number => 2 + Math.round(Math.min(1, Math.max(0, base)) * 1023) / 1024 + Math.round((Math.min(0.125, Math.max(-0.125, sunT)) / 0.25 + 0.5) * 1023) / 1048576;
/** 明るさに足す印＝立体の道（ROAD_MESH_LAYER）の頂点：高さの下限で平らにせず、低い建物の円で沈めない（シェーダは 3 以上 4 未満で見分ける） */
export const MESH_STAND = 1;
/** 木（trees.ts）の頂点の印：4 ＋ 足元の引き方（elev：0 elevQ・1 elev1・2 地面のタイル）＋ 種類（0〜3）／4 ＋ 明るさ（0〜1）×0.249。シェーダが 4 以上 7 未満で見分け、種類ごとの緑で塗る（建物の色を使わない）・高さの下限で平らにしない */
export { treeShade, expandTrees } from "./treeshape.ts";
export const meshShadeDecode = (a: number): [number, number] => { const x = (a - 2) * 1024, qb = Math.floor(x + 1e-4), qs = Math.round((x - qb) * 1024); return [qb / 1023, (qs / 1023 - 0.5) * 0.25]; };
const wallSh = (u: number, v: number, a: number, b: number): number => WALL_EDGE + 2 * (u + 2 * v + 4 * a + 8 * b);

// 木の型（高さ 1・向き 0）と三角形ごとの明るさ（面の向き・南西からの光＝メッシュの建物と同じ式を前もって）
/** style.schema.buildings＝どの層のどの属性が建物の種別と階層を表すか */
export interface BuildingsSchema { layer: string; levelKey?: string | null; codeKey?: string | null; heightByCode?: Record<string, number> | null; defaultHeight?: number | null;
	/** 1 棟ごとの高さ（m）の属性の名前（OSM の EqualTiles＝"height"）。在って正の数ならそれ・無ければ heightByCode → defaultHeight */
	heightKey?: string | null;
	/** 高さの記録も種別も無い棟のうち、足形が smallArea（m²）未満の物の高さ（m）。省けば広さに依らず defaultHeight（2027-01-02：物置まで 10 m の塔に見えた） */
	smallArea?: number | null; smallHeight?: number | null;
	/** 浮いている部分の下端（m）の属性の名前（OSM の min_height）。在れば壁はそこから上だけ・底にも面を張る */
	minHeightKey?: string | null;
	/** 焼いてある足元の地面の高さ（m）の属性の名前（2026-12-10・Kenji「建物 1 棟に地面の標高を N9 から焼き込む」）。在れば描く時に標高を引かない（BuildingsGeom.base） */
	groundKey?: string | null;
	/** 3 次元のメッシュの建物（PLATEAU LOD2・MLT の mlt-mesh）の層の名前。省けば layer＋"3d"。足形の層と一緒に在れば両方を描く（焼く側が重なる足形を外しておく） */
	meshLayer?: string | null;
	/** メッシュの層を全部（省けば [meshLayer, "bridges3d"]＝PLATEAU の建物と橋梁・2026-12-06） */
	meshLayers?: readonly string[] | null }
/** メッシュの建物の層の名前（申告が無ければ 足形の層＋"3d"） */
export const buildingsMeshLayer = (B: BuildingsSchema): string => B.meshLayer || B.layer + "3d";
/** メッシュの層を全部（建物と橋梁） */
export const buildingsMeshLayers = (B: BuildingsSchema): readonly string[] => B.meshLayers ?? [buildingsMeshLayer(B), "bridges3d"];
export interface BuildingsSchemaHolder { buildings?: BuildingsSchema | null; [k: string]: unknown }
export interface BuildingsTile extends TileXYZ { layers: TileData; /** メルカトルでないタイル（HEALPix）。省けばメルカトル */ proj?: TileProj | null; /** 頂点をタイルの中の座標で書く（tilelocal.ts の位置の格子・HEALPix の極に触れないタイル）＝GPU が経緯度へ直す */ ctl?: Float32Array | null }

// 建物の押し出し。**どの層のどの属性が建物の種別と階層を表すかは style が申告する**（style.schema.buildings）。
// エンジンはソースの名乗り方を知らない＝申告の無いソース（?pm= の任意アーカイブ等）では建物を出さない。
//   schema.buildings = { layer, levelKey, codeKey, heightByCode:{コード:高さm}, defaultHeight }
//   1 棟ごとの高さを持つソース（OSM の EqualTiles）は heightKey（m）・minHeightKey（浮いている部分の下端 m）も申告できる
// 地理院 optimal_bvmap の申告は apps/ortho-japan/style-mono.js（3101 普通/3102 堅ろう/3103 高層/3111 無壁舎 など・2026-09-17）。
export function buildBuildings({ layers, z, x, y, proj = null, ctl = null }: BuildingsTile, origin: readonly number[], schema: BuildingsSchemaHolder | null = null, minZ = 14): BuildingsGeom | null {   // minZ＝立ち上げ始めるタイルの z（既定 14・非力な端末は上げる＝斜めの遠景の建物を平らに）
	const B = schema && schema.buildings;
	if (!B) return null;                     // 語彙の申告が無いソース＝建物は立てない
	// 足形の層と、メッシュの層（在れば）。メッシュの地物は足形の層に入っていてもよい（mesh の印で見分ける）
	const srcs = [B.layer, ...buildingsMeshLayers(B), ROAD_MESH_LAYER, TREE_LAYER].map(l => (layers as DecodedTile)[l]).filter(L => !!L);
	const powerL = (layers as DecodedTile)[POWER_LAYER], power3d = !!powerL?.features.some(f => f.props.kind === "tower" || f.props.kind === "span");   // 鉄塔と径間（3D の属性を持つ束だけ）
	if ((!srcs.length && !power3d) || z < minZ) return null;       // 建物は近景(高z)タイルのみ
	const [ox, oy] = origin, road = (layers as DecodedTile)[ROAD_MESH_LAYER], treeL = (layers as DecodedTile)[TREE_LAYER];
	// 型付き配列へ直に書く（2026-12-03）：旧は number[] へ 1 値ずつ push・頂点ごとに [lon, lat] の小さな配列を作っていた＝実タイルの組み立て（東京 N12）の 46% がこの関数の本体だった。
	//   出す値は旧と同じ（倍精度で計算 → Float32 へ丸める順も同じ）。容量は倍々に伸ばし、最後に使った長さで切る
	let cap = 0, nV = 0, pos = new Float32Array(0), shade = new Float32Array(0), anchor = new Float32Array(0), base: Float32Array | null = null, gnd = 0;   // gnd＝今の棟の焼いた地面（m＋HAB_BIAS・0＝無し）
	const reserve = (add: number): void => {
		if (nV + add <= cap) return;
		cap = Math.max(nV + add, cap * 2, cap ? 4096 : 0);   // 最初の確保は頼まれた数ちょうど（メッシュの層＝先に数えた三角形の数）
		const p = new Float32Array(cap * 3), s = new Float32Array(cap), a = new Float32Array(cap * 2);
		p.set(pos.subarray(0, nV * 3)); s.set(shade.subarray(0, nV)); a.set(anchor.subarray(0, nV * 2));
		pos = p; shade = s; anchor = a;
		if (base) { const b = new Float32Array(cap); b.set(base.subarray(0, nV)); base = b; }
	};
	let ax = 0, ay = 0;
	const vtx = (x: number, y: number, z: number, sh: number): void => { const i = nV++; pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; shade[i] = sh; anchor[i * 2] = ax; anchor[i * 2 + 1] = ay; if (gnd && !base) base = new Float32Array(cap); if (base) base[i] = gnd; };
	let src = srcs[0] ?? powerL!, pjF = proj ? proj.toLonLat(src.extent, 0, 0) : null; const tmp = [0, 0];
	let ll = new Float64Array(256);   // 輪の頂点の経緯度（原点からの差）・使い回し＝ctl の時はタイルの中の座標 (u, w)
	// ctl（タイルの中の座標・2026-12-18）：頂点ごとに経緯度へ直さない。m への換算（陰影の法線・角の判定）はタイルの中ほどの格子の傾き（1 次）で：1 棟の中の向きと長さだけに使う
	const local = !!(ctl && proj);
	let J00 = 0, J01 = 0, J10 = 0, J11 = 0;   // (du, dw) → (東 m, 北 m)
	if (local) { const N = TILE_CTL_K + 1, c = TILE_CTL_K >> 1, at = (a: number, b: number, k: number): number => ctl![(b * N + a) * 2 + k], kk = TILE_CTL_K / 2;
		const ky = 111320, kxm = ky * Math.cos((oy + at(c, c, 1)) * Math.PI / 180);
		J00 = (at(c + 1, c, 0) - at(c - 1, c, 0)) * kk * kxm; J10 = (at(c + 1, c, 1) - at(c - 1, c, 1)) * kk * ky;
		J01 = (at(c, c + 1, 0) - at(c, c - 1, 0)) * kk * kxm; J11 = (at(c, c + 1, 1) - at(c, c - 1, 1)) * kk * ky; }
	const llAt = (px: number, py: number): void => {   // tmp ← 原点からの経緯度の差（local＝タイルの中の座標）
		if (local) { tmp[0] = px / src.extent; tmp[1] = 1 - py / src.extent; return; }
		if (pjF) { pjF(px, py, tmp, 0); } else { const q = tileLocalToLonLat(x, y, z, px, py, src.extent); tmp[0] = q[0]; tmp[1] = q[1]; }
		tmp[0] -= ox; tmp[1] -= oy;
	};

	// 3 次元のメッシュの建物（MLT の mlt-mesh・PLATEAU LOD2・2026-12-06）：三角形をそのまま頂点の列へ（押し出さない）。
	//   基準点＝全頂点の平均（1 棟で 1 つの足元の高さ）。陰影は三角形の向きから：水平な屋根 1.0・鉛直な壁 0.76 を基準に、面の向きで ±MESH_SUN（勾配屋根と壁の面が見分けられる・棟ごとに巻きを揃えてから＝下の vol）
	// 速さ（2026-12-06・新宿区 168 万三角形で組み立て 131 ms → 測り直しは PR に）：層の三角形の数を先に数えて 1 回で確保（伸ばす写しなし）・頂点は m に直して使い回しの列へ・列へ直に書く
	let mN = 0, mOnly = true; for (const L of srcs) for (const f of L.features) { if (f.geom?.mesh) mN += f.geom.mesh.tris.length; else mOnly = false; }
	if (mN) reserve(mOnly ? mN : mN + 4096);
	let mm = new Float64Array(256 * 3);
	const meshFeature = (g: DecodedGeom & { mesh: NonNullable<DecodedGeom["mesh"]> }): void => {
		const c = g.coords, m = g.mesh, mz = m.z, nv = c.length >> 1, tris = m.tris, nt = tris.length, zu = m.unit, zk = zu * EXAG / EARTH_M();
		if (!nv || nt < 3) return;
		if (ll.length < nv * 2) ll = new Float64Array(Math.max(nv * 2, ll.length * 2));
		if (mm.length < nv * 3) mm = new Float64Array(Math.max(nv * 3, mm.length * 2));
		let sx = 0, sy = 0;
		for (let i = 0; i < nv; i++) { llAt(c[i * 2], c[i * 2 + 1]); sx += ll[i * 2] = tmp[0]; sy += ll[i * 2 + 1] = tmp[1]; }
		const bx = sx / nv, by = sy / nv, fbx = Math.fround(bx), fby = Math.fround(by);
		const my = 111320, mx = my * Math.cos((oy + by) * Math.PI / 180);   // 度 → m（1 棟の中＝平面で足りる）・local＝格子の傾き
		const m00 = local ? J00 : mx, m01 = local ? J01 : 0, m10 = local ? J10 : 0, m11 = local ? J11 : my;
		let sz = 0; for (let i = 0; i < nv; i++) sz += mz[i];
		const cz = sz / nv * zu;
		for (let i = 0; i < nv; i++) { const dx = ll[i * 2] - bx, dy = ll[i * 2 + 1] - by; mm[i * 3] = m00 * dx + m01 * dy; mm[i * 3 + 1] = m10 * dx + m11 * dy; mm[i * 3 + 2] = mz[i] * zu - cz; }   // 棟の重心からの m（法線も体積も原点に依らない）
		// 光の向きの分は三角形の巻き（u×v）のまま書き、裏から見えた面はシェーダが符号を変える（meshShade・2026-12-07）＝巻きが外向きか内向きか、
		//   1 棟の中で混ざっているか、閉じていない面か（中庭の壁の筒・1 枚だけの壁）に依らず、見えている側の面の向きで光が当たる。
		//   旧＝棟ごとの符号付きの体積で向きを決めていた（2026-12-06）→ 三角形ごとの union-find（#1383）→ どちらも中庭の筒や 1 枚の壁で誤った
		const sun = -MESH_SUN, stand = src === road ? MESH_STAND : 0;
		reserve(nt);
		const P = pos, S = shade, A = anchor; let n = nV;
		for (let t = 0; t + 2 < nt; t += 3) {
			const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2], a = i0 * 3, b = i1 * 3, d = i2 * 3;
			const x0 = mm[a], y0 = mm[a + 1], z0 = mm[a + 2];
			const ux = mm[b] - x0, uy = mm[b + 1] - y0, uz = mm[b + 2] - z0, vx = mm[d] - x0, vy = mm[d + 1] - y0, vz = mm[d + 2] - z0;
			const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n2 = nx * nx + ny * ny + nz * nz;
			// 上下は向きを問わない（底は屋根と同じ明るさ）。水平の向きは巻き（外向き）のまま使う：
			//   鉛直な壁は nz がほぼ 0＝符号は誤差で決まる。そこで法線を裏返すと、同じ壁の 2 枚の三角形で光の向きが逆になり、対角線で明暗に割れた（新宿の試し焼き 2026-12-06）
			let sh = WALL;   // つぶれた三角形（面積 0）も飛ばさずに書く（何も描かれない）＝頂点の数が先に数えた数と合い、最後の切り詰めの写しが要らない
			let sunT = 0;
			if (n2 > 0) { const up = Math.abs(nz) / Math.sqrt(n2), hh = nx * nx + ny * ny; sh += (ROOF - WALL) * up; if (hh > 0) sunT = sun * (hh / n2) * ((nx + ny) * Math.SQRT1_2 / Math.sqrt(hh)); }   // 光は南西の上空から（2026-12-07 本人裁定）：n＝u×v（表の側）。S·(−nₓ−n_y)/√2＝表が南西を向くと明るい   // (1 − up²)＝hh / n2・水平の単位ベクトル＝(nx, ny) / √hh
			sh = meshShade(sh, sunT) + stand;   // 明るさ（向きに依らない分）と光の分を 1 つの数に詰める（シェーダが裏の面で光の分の符号を変える）   // 明るさ（向きに依らない分）と光の分を 1 つの数に詰める（シェーダが裏の面で光の分の符号を変える）
			let p = n * 3, q = n * 2;
			P[p] = ll[i0 * 2]; P[p + 1] = ll[i0 * 2 + 1]; P[p + 2] = mz[i0] * zk; P[p + 3] = ll[i1 * 2]; P[p + 4] = ll[i1 * 2 + 1]; P[p + 5] = mz[i1] * zk; P[p + 6] = ll[i2 * 2]; P[p + 7] = ll[i2 * 2 + 1]; P[p + 8] = mz[i2] * zk;
			S[n] = sh; S[n + 1] = sh; S[n + 2] = sh;
			if (gnd && !base) base = new Float32Array(cap);
			if (base) { base[n] = gnd; base[n + 1] = gnd; base[n + 2] = gnd; }
			A[q] = fbx; A[q + 1] = fby; A[q + 2] = fbx; A[q + 3] = fby; A[q + 4] = fbx; A[q + 5] = fby;
			n += 3;
		}
		nV = n;
	};

	// 森の木（trees.ts・?trees=1 の試し）：1 本 1 点から、種類ごとの形（高さ 1・向き 0 の型を回して伸ばす）の三角形を書く。足元＝その点（1 本ずつ標高から）
	const treeFeature = (f: DecodedFeature): void => {
		const c = f.geom?.coords, A = f.props[TREE_ATTRS] as Float32Array | undefined;
		if (!c || !A) return;
		const nt = Math.min(c.length >> 1, Math.floor(A.length / TREE_STRIDE));
		// m → 位置の差（local＝タイルの中の座標・J の逆・他＝経緯度の差）
		const my = 111320, mx = my * Math.cos(oy * Math.PI / 180);
		let i00 = 1 / mx, i01 = 0, i10 = 0, i11 = 1 / my;
		if (local) { const det = J00 * J11 - J01 * J10; i00 = J11 / det; i01 = -J01 / det; i10 = -J10 / det; i11 = J00 / det; }
		let maxV = 0; for (let t = 0; t < nt; t++) maxV += A[t * TREE_STRIDE + 2] < 0.5 ? TREE_TPL[0].length / 3 : TREE_TPL[1].length / 3;
		reserve(maxV);
		const ez = EXAG / EARTH_M(), te = Math.min(2, Math.max(0, +((f.props.treeElev as number) || 0)));   // 足元の引き方（trees.ts の TreeOpts.elev）
		for (let t = 0; t < nt; t++) {
			const H = A[t * TREE_STRIDE], rot = A[t * TREE_STRIDE + 1], kind = A[t * TREE_STRIDE + 2], tint = A[t * TREE_STRIDE + 3], wd = treeWidthQ(A[t * TREE_STRIDE + 4]) / 32;
			const T = TREE_TPL[kind < 0.5 ? 0 : 1], S = TREE_SH[kind < 0.5 ? 0 : 1], cr = Math.cos(rot) * H * wd, sr = Math.sin(rot) * H * wd, k = kind < 0.5 ? 0 : kind < 1.5 ? 1 : 2;
			llAt(c[t * 2], c[t * 2 + 1]); ax = tmp[0]; ay = tmp[1]; gnd = A[t * TREE_STRIDE + 5] > 1 ? A[t * TREE_STRIDE + 5] : 0;   // 焼いた足元（無ければ 0＝標高の束から）
			for (let v = 0, q = 0; v < T.length; v += 3, q++) {
				const ex = T[v] * cr - T[v + 1] * sr, ny = T[v] * sr + T[v + 1] * cr;   // 回して伸ばした m（東・北）
				vtx(ax + i00 * ex + i01 * ny, ay + i10 * ex + i11 * ny, T[v + 2] * H * ez, treeShade(k, S[q] * (0.8 + 0.2 * tint), te));
			}
		}
	};
	// 足形の広さ（m²・穴は引く）：高さの記録が無い棟だけ
	const footArea = (g: DecodedGeom): number => {
		const a00 = local ? J00 : 111320 * Math.cos(oy * Math.PI / 180), a01 = local ? J01 : 0, a10 = local ? J10 : 0, a11 = local ? J11 : 111320; let s = 0, st = 0;
		for (const e of g.ends?.length ? g.ends : [g.coords.length]) {
			let px = 0, py = 0, x0 = 0, y0 = 0;
			for (let i = st; i < e; i += 2) { llAt(g.coords[i], g.coords[i + 1]); if (i === st) { x0 = tmp[0]; y0 = tmp[1]; } const qx = tmp[0] - x0, qy = tmp[1] - y0; s += px * qy - qx * py; px = qx; py = qy; }
			st = e;
		}
		return Math.abs(s / 2 * (a00 * a11 - a01 * a10));
	};
	const treeFs: DecodedFeature[] = [];
	for (const L of srcs) { src = L; if (L !== srcs[0]) pjF = proj ? proj.toLonLat(L.extent, 0, 0) : null;
	for (const f of src.features) {
		gnd = 0;
		if (src === treeL) { if (local) treeFs.push(f); else treeFeature(f); continue; }   // タイルの中の座標の時は 1 本 8 B で GPU へ（下の treesOut）
		if (f.geom?.mesh) { const gm = B.groundKey ? f.props[B.groundKey] : undefined; gnd = typeof gm === "number" && Number.isFinite(gm) ? gm + HAB_BIAS : 0;   // LoD2 のメッシュも棟ごとの地面（ground の列・2026-12-13 Kenji 裁定 A）＝標高の束なしで立つ
			meshFeature(f.geom as DecodedGeom & { mesh: NonNullable<DecodedGeom["mesh"]> }); continue; }   // 3 次元のメッシュ（PLATEAU LOD2）＝三角形をそのまま
		if (B.levelKey && f.props[B.levelKey] !== 0) continue;        // 地上レベルのみ（階層の属性は申告側が指名）
		const hk = B.heightKey ? +(f.props[B.heightKey] as number) : NaN, bk = B.minHeightKey ? +(f.props[B.minHeightKey] as number) : NaN;
		const hM = hk > 0 ? hk : (B.heightByCode && B.heightByCode[f.props[B.codeKey as string] as string]) || assumedHeight(B, () => footArea(f.geom!));
		const h = hM * EXAG / EARTH_M(), h0 = bk > 0 && bk < hM ? bk * EXAG / EARTH_M() : 0;   // h0＝下端（0＝地面から）
		const gk = B.groundKey ? f.props[B.groundKey] : undefined; gnd = typeof gk === "number" && Number.isFinite(gk) ? gk + HAB_BIAS : 0;
		for (const [flat, holes] of polygons(f.geom!)) {
			const nv = flat.length / 2;
			if (ll.length < nv * 2) ll = new Float64Array(Math.max(nv * 2, ll.length * 2));
			for (let i = 0; i < nv; i++) { llAt(flat[i * 2], flat[i * 2 + 1]); ll[i * 2] = tmp[0]; ll[i * 2 + 1] = tmp[1]; }
			ax = ll[0]; ay = ll[1];   // 建物の基準点：一棟の全頂点で単一標高＝垂直プリズム（屋根水平）
			const tris = earcut(flat, holes, 2), nt = tris.length;
			reserve(nt * (h0 > 0 ? 2 : 1) + nv * 6);
			// 屋根（上面, height=h）
			for (let k = 0; k < nt; k++) { const j = tris[k] * 2; vtx(ll[j], ll[j + 1], h, ROOF); }
			if (h0 > 0) for (let k = 0; k < nt; k++) { const j = tris[k] * 2; vtx(ll[j], ll[j + 1], h0, WALL); }   // 浮いている部分の底
			// 壁（各リングの辺ごとに地上0→上h の quad）
			const nr = (holes ? holes.length : 0) + 1, kx = 111320 * Math.cos((oy + ll[1]) * Math.PI / 180);   // 角の判定は m で（経度を緯度で縮めて・local＝格子の傾き）
			const m00 = local ? J00 : kx, m01 = local ? J01 : 0, m10 = local ? J10 : 0, m11 = local ? J11 : 111320;
			// 輪の頂点 i が角か（前の辺と次の辺の向きの差が CORNER_DEG を超える）。閉じた輪の最後の点＝最初の点の重複は 0 長の辺＝前後を飛ばして見る
			const corner = (i: number, a: number, b: number): number => {
				const n = b - a; if (n < 3) return 1;
				let p = i; for (let t = 0; t < n; t++) { p = p > a ? p - 1 : b - 1; if (ll[p * 2] !== ll[i * 2] || ll[p * 2 + 1] !== ll[i * 2 + 1]) break; }
				let q = i; for (let t = 0; t < n; t++) { q = q + 1 < b ? q + 1 : a; if (ll[q * 2] !== ll[i * 2] || ll[q * 2 + 1] !== ll[i * 2 + 1]) break; }
				const dux = ll[i * 2] - ll[p * 2], duy = ll[i * 2 + 1] - ll[p * 2 + 1], dwx = ll[q * 2] - ll[i * 2], dwy = ll[q * 2 + 1] - ll[i * 2 + 1];
				const ux = m00 * dux + m01 * duy, uy = m10 * dux + m11 * duy, wx = m00 * dwx + m01 * dwy, wy = m10 * dwx + m11 * dwy;
				const lu = Math.hypot(ux, uy), lw = Math.hypot(wx, wy); if (!(lu > 0) || !(lw > 0)) return 1;
				if (Math.min(lu, lw) < CORNER_MIN_M) return 0;   // 短い辺の折れ（地理院の外形の細かい階段）は角にしない＝縦の帯にならない
				return (ux * wx + uy * wy) / (lu * lw) < CORNER_COS ? 1 : 0;
			};
			for (let r = 0; r < nr; r++) {
				const a = r === 0 ? 0 : holes![r - 1], b = r < nr - 1 ? holes![r] : nv;
				let cPrev = corner(a, a, b); const cFirst = cPrev;
				for (let i = a; i < b; i++) {
					const j = (i + 1 < b) ? i + 1 : a, x0 = ll[i * 2], y0 = ll[i * 2 + 1], x1 = ll[j * 2], y1 = ll[j * 2 + 1];
					const c0 = cPrev, c1 = j === a ? cFirst : corner(j, a, b); cPrev = c1;
					vtx(x0, y0, h0, wallSh(0, 0, c0, c1)); vtx(x1, y1, h0, wallSh(1, 0, c0, c1)); vtx(x1, y1, h, wallSh(1, 1, c0, c1));
					vtx(x0, y0, h0, wallSh(0, 0, c0, c1)); vtx(x1, y1, h, wallSh(1, 1, c0, c1)); vtx(x0, y0, h, wallSh(0, 1, c0, c1));
				}
			}
		}
	}
	}
	// 鉄塔と電線（towershape.ts・2026-12-25）：鉄塔＝型を高さで伸ばし腕の向きで回して焼いた地面に立てる三角形・電線＝径間の両端の腕の先を放物線で結ぶ 16 分割の帯
	//   （2 つの頂点は同じ位置・シェーダが画面の画素で幅を広げる）。足元＝焼いた gnd（無ければ標高の束から）
	// タイルの中の座標の時（WebGPU の ctl）は三角形にせず 1 基 12 B・1 径間 8 B に詰め、GPU が広げる（下の packPower・towershape.ts の powerExpandWgsl・2026-12-25 Kenji「GPU使うべき」）。
	//   それ以外（経緯度の差の経路・16 bit に載らないタイル）は前の通りここで三角形へ
	const powerCpu = (): void => {
		src = powerL!; pjF = proj ? proj.toLonLat(powerL!.extent, 0, 0) : null;
		const my = 111320, mx = my * Math.cos(oy * Math.PI / 180), ez = EXAG / EARTH_M();
		const m00 = local ? J00 : mx, m01 = local ? J01 : 0, m10 = local ? J10 : 0, m11 = local ? J11 : my, det = m00 * m11 - m01 * m10;
		const i00 = m11 / det, i01 = -m01 / det, i10 = -m10 / det, i11 = m00 / det;   // m → 位置の差
		const num = (v: unknown): number => { const x = +(v as number); return Number.isFinite(x) ? x : NaN; };
		const gOf = (v: unknown): number => { const g = num(v); return Number.isFinite(g) ? g + HAB_BIAS : 0; };
		for (const f of powerL!.features) {
			const c = f.geom?.coords, P = f.props; if (!c) continue;
			if (P.kind === "tower") {
				const H = num(P.h), t = towerType(num(P.t)), az = num(P.az) || 0; if (!(H > 0)) continue;
				const T = TOWER_TPL[t], N = TOWER_NRM[t], ca = Math.cos(az), sa = Math.sin(az);
				llAt(c[0], c[1]); ax = tmp[0]; ay = tmp[1]; gnd = gOf(P.gnd);
				reserve(T.length / 3);
				for (let v = 0, k = 0; v < T.length; v += 9, k += 3) {
					const nx = N[k] * ca - N[k + 1] * sa, ny = N[k] * sa + N[k + 1] * ca, sh = towerShade(towerBright(nx, ny, N[k + 2]));
					for (let q = v; q < v + 9; q += 3) {
						const e = (T[q] * ca - T[q + 1] * sa) * H, n = (T[q] * sa + T[q + 1] * ca) * H;   // 腕の向き a・線の向き b → 東・北（m）
						vtx(ax + i00 * e + i01 * n, ay + i10 * e + i11 * n, T[q + 2] * H * ez, sh);
					}
				}
			} else if (P.kind === "span" && c.length >= 4) {
				const ha = num(P.ha), hb = num(P.hb); if (!(ha > 0 && hb > 0)) continue;
				const ta = towerType(num(P.ta)), tb = towerType(num(P.tb)), aa = num(P.aza) || 0, ab = num(P.azb) || 0, n = num(P.n) || 3;
				llAt(c[0], c[1]); const Ax = tmp[0], Ay = tmp[1]; llAt(c[c.length - 2], c[c.length - 1]); const Bx = tmp[0], By = tmp[1];
				const dpx = Bx - Ax, dpy = By - Ay, DE = m00 * dpx + m01 * dpy, DN = m10 * dpx + m11 * dpy, span = Math.hypot(DE, DN);
				if (!(span > 1)) continue;
				const ga = gOf(P.ga), gb = gOf(P.gb), dz = ga && gb ? gb - ga : 0, sag = sagOf(P.s) * span;
				const ua = [Math.cos(aa), Math.sin(aa)], ub = [Math.cos(ab), Math.sin(ab)], flip = ua[0] * ub[0] + ua[1] * ub[1] < 0;
				const wa = wirePoints(ta, n), wb = wirePoints(tb, n), ea = earthPoints(ta), eb = earthPoints(tb), pairs: number[][][] = [];
				for (let k = 0; k < Math.min(wa.length, wb.length); k++) pairs.push([wa[k], wb[flip && (k ^ 1) < wb.length && wa.length === 6 ? k ^ 1 : k]]);
				for (let k = 0; k < Math.min(ea.length, eb.length); k++) pairs.push([ea[k], eb[flip ? eb.length - 1 - k : k]]);
				ax = Ax; ay = Ay; gnd = ga;
				reserve(pairs.length * WIRE_SEG * 6);
				for (const [pa, pb] of pairs) {
					const e0 = ua[0] * pa[0] * ha, n0 = ua[1] * pa[0] * ha, z0 = pa[1] * ha, e1 = DE + ub[0] * pb[0] * hb, n1 = DN + ub[1] * pb[0] * hb, z1 = pb[1] * hb;
					const sm = wireShade(-1, Math.atan2(n1 - n0, e1 - e0)), sp = wireShade(1, Math.atan2(n1 - n0, e1 - e0));
					let px = 0, py = 0, pz = 0, pg = 0; const at = (x: number, y: number, z: number, s: number, g: number): void => { gnd = g; vtx(x, y, z, s); };   // 足元は頂点ごと＝両端の足元を結ぶ直線（towershape.ts と同じ）
					for (let k = 0; k <= WIRE_SEG; k++) {
						const t = k / WIRE_SEG, e = e0 + (e1 - e0) * t, nn = n0 + (n1 - n0) * t, zz = (z0 + (z1 - z0) * t - 4 * sag * t * (1 - t)) * ez;
						const x = Ax + i00 * e + i01 * nn, y = Ay + i10 * e + i11 * nn;
						const g = ga ? ga + dz * t : 0;
						if (k) { at(px, py, pz, sm, pg); at(x, y, zz, sm, g); at(x, y, zz, sp, g); at(px, py, pz, sm, pg); at(x, y, zz, sp, g); at(px, py, pz, sp, pg); }
						px = x; py = y; pz = zz; pg = g;
					}
				}
			}
		}
		gnd = 0;
	};
	if (power3d && !local) powerCpu();
	const fits = !local || (tileLocalFits2(pos, nV, 3) && tileLocalFits2(anchor, nV, 2));
	let treesOut: BuildingsGeom["trees"] = null;
	if (treeFs.length) {
		if (fits) treesOut = packTrees(treeFs, J00, J01, J10, J11, EXAG / EARTH_M(), treeL!.extent);
		else { src = treeL!; gnd = 0; for (const f of treeFs) treeFeature(f); }   // はみ出すタイル＝前の通り三角形へ（下で経緯度の差へ直す）
	}
	let powerOut: BuildingsGeom["power"] = null;
	if (power3d && local) {
		if (fits) powerOut = packPower(powerL!, J00, J01, J10, J11, EXAG / EARTH_M());
		else powerCpu();   // はみ出すタイル＝前の通り三角形へ（下で経緯度の差へ直す）
	}
	if (!nV && !treesOut && !powerOut) return null;
	if (local && !fits) {   // タイルの外へ大きくはみ出す棟＝16 bit に載らない＝このタイルは経緯度の差のまま（本来の写しで）
		const ex = proj!.toLonLat(4096, ox, oy), t = new Float64Array(2);
		for (let i = 0; i < nV; i++) { ex(pos[i * 3] * 4096, (1 - pos[i * 3 + 1]) * 4096, t, 0); pos[i * 3] = t[0]; pos[i * 3 + 1] = t[1]; ex(anchor[i * 2] * 4096, (1 - anchor[i * 2 + 1]) * 4096, t, 0); anchor[i * 2] = t[0]; anchor[i * 2 + 1] = t[1]; }
		return finish(null);
	}
	return finish(local ? ctl : null);
	function finish(ctlOut: Float32Array | null): BuildingsGeom {
	const bz = base as Float32Array | null;   // 閉じた関数の中で作る＝TS には見えない
	const c = ctlOut ? { ctl: ctlOut, ...(treesOut ? { trees: treesOut } : {}), ...(powerOut ? { power: powerOut } : {}) } : {};
	if (bz) return { pos: pos.slice(0, nV * 3), shade: shade.slice(0, nV), anchor: anchor.slice(0, nV * 2), base: bz.slice(0, nV), ...c };   // 焼いた地面（groundKey）がある
	if (nV === cap) return { pos, shade, anchor, ...c };   // ちょうどの大きさで確保した時（メッシュだけの層）は写さない
	return { pos: pos.slice(0, nV * 3), shade: shade.slice(0, nV), anchor: anchor.slice(0, nV * 2), ...c };
	}
}
/** 列の先頭 n 組（組の長さ k）の xy が [-1, 3) に収まるか */
/** 1 本 TREE_WORDS 語（12 B）：[タイルの中の座標（quantTileLocal）, 高さ÷TREE_H_STEP（8 bit・0.25 m 刻み・63.75 m まで）| 向き（8 bit）<<8 | 種類（2 bit）<<16 | 色の揺れ（6 bit）<<18 | 足元の引き方（2 bit）<<24 | 横の伸び×32（6 bit）<<26, 焼いた足元（f32＝標高 m＋HAB_BIAS・0＝焼いていない）]。
 *  針葉樹（種類 0）を先に並べる（nCon 本）＝描き手は型ごとに 1 回ずつ instance で描く。j＝[(東 m, 北 m) → タイルの中の座標の差 の 2×2, m → 高さの単位]（タイルの中ほどの傾き・1 次） */
function packTrees(fs: readonly DecodedFeature[], J00: number, J01: number, J10: number, J11: number, ez: number, extent: number): NonNullable<BuildingsGeom["trees"]> {
	let n = 0;
	for (const f of fs) { const c = f.geom?.coords, A = f.props[TREE_ATTRS] as Float32Array | undefined; if (c && A) n += Math.min(c.length >> 1, Math.floor(A.length / TREE_STRIDE)); }
	const w = new Uint32Array(n * TREE_WORDS), wf = new Float32Array(w.buffer);
	let nCon = 0, ic = 0;
	for (let pass = 0; pass < 2; pass++) for (const f of fs) {
		const c = f.geom?.coords, A = f.props[TREE_ATTRS] as Float32Array | undefined;
		if (!c || !A) continue;
		const nt = Math.min(c.length >> 1, Math.floor(A.length / TREE_STRIDE)), te = Math.min(2, Math.max(0, Math.round(+((f.props.treeElev as number) || 0))));
		for (let t = 0; t < nt; t++) {
			const H = A[t * TREE_STRIDE], rot = A[t * TREE_STRIDE + 1], kind = A[t * TREE_STRIDE + 2], tint = A[t * TREE_STRIDE + 3], wq = treeWidthQ(A[t * TREE_STRIDE + 4]), gnd = A[t * TREE_STRIDE + 5];
			const k = kind < 0.5 ? 0 : kind < 1.5 ? 1 : 2;
			if ((k === 0) !== (pass === 0)) continue;
			const r = ((rot / (Math.PI * 2)) % 1 + 1) % 1;
			w[ic * TREE_WORDS] = quantTileLocal(c[t * 2] / extent, 1 - c[t * 2 + 1] / extent);
			wf[ic * TREE_WORDS + 2] = gnd > 1 ? gnd : 0;   // 焼いた足元（標高 m＋HAB_BIAS）＝標高の束を待たず建物と同じ面に立つ
			w[ic * TREE_WORDS + 1] = (Math.min(255, Math.max(1, Math.round(H / TREE_H_STEP))) | (Math.round(r * 256) & 255) << 8 | k << 16 | Math.min(63, Math.max(0, Math.round(tint * 63))) << 18 | te << 24 | wq << 26) >>> 0;
			ic++; if (k === 0) nCon++;
		}
	}
	const det = J00 * J11 - J01 * J10;
	return { w, nCon, j: new Float32Array([J11 / det, -J01 / det, -J10 / det, J00 / det, ez]) };
}
/** 鉄塔と径間を詰める（towershape.ts の POWER_TW・POWER_SW）：描く鉄塔が先の nT 基、続けて径間の端だけに使う隣のタイルの鉄塔（径間の ha/aza/ta/ga・power-span.ts が書き足した値）。
 *  径間の端は同じタイルの鉄塔と座標が同じ（同じ格子に丸めた点）なら、その番号。j＝[(東 m, 北 m) → タイルの中の座標の差 の 2×2, m → 高さの単位] */
function packPower(L: { extent: number; features: readonly DecodedFeature[] }, J00: number, J01: number, J10: number, J11: number, ez: number): NonNullable<BuildingsGeom["power"]> {
	const ext = L.extent || 4096, num = (v: unknown): number => { const x = +(v as number); return Number.isFinite(x) ? x : NaN; };
	const gOf = (v: unknown): number => { const g = num(v); return Number.isFinite(g) ? g + HAB_BIAS : 0; };
	const T: number[][] = [], key = new Map<string, number>(), ghost: number[][] = [], spans: number[] = [];
	for (const f of L.features) {
		const c = f.geom?.coords, P = f.props; if (!c || P.kind !== "tower") continue;
		const H = num(P.h); if (!(H > 0)) continue;
		key.set(c[0] + "," + c[1], T.length);
		T.push([quantTileLocal(c[0] / ext, 1 - c[1] / ext), H, towerType(num(P.t)), num(P.az) || 0, gOf(P.gnd)]);
	}
	for (const f of L.features) {
		const c = f.geom?.coords, P = f.props; if (!c || P.kind !== "span" || c.length < 4) continue;
		const end = (x: number, y: number, h: unknown, az: unknown, t: unknown, g: unknown): number => {
			const k = key.get(x + "," + y); if (k != null) return k;
			const H = num(h); if (!(H > 0)) return -1;
			ghost.push([quantTileLocal(x / ext, 1 - y / ext), H, towerType(num(t)), num(az) || 0, gOf(g)]);
			return -2 - (ghost.length - 1);
		};
		const a = end(c[0], c[1], P.ha, P.aza, P.ta, P.ga), b = end(c[c.length - 2], c[c.length - 1], P.hb, P.azb, P.tb, P.gb);
		if (a === -1 || b === -1) continue;
		spans.push(a, b, packSpanWord(num(P.n) || 3, P.s));
	}
	const nT = T.length, all = [...T, ...ghost], w = new Uint32Array(all.length * POWER_TW), wf = new Float32Array(w.buffer);
	all.forEach((o, i) => packTowerWord(w, wf, i, o[0], o[1], o[2], o[3], o[4]));
	const ix = (k: number): number => k >= 0 ? k : nT + (-2 - k), nS = spans.length / 3, s = new Uint32Array(nS * POWER_SW);
	for (let i = 0; i < nS; i++) { s[i * POWER_SW] = (ix(spans[i * 3]) | (ix(spans[i * 3 + 1]) << 16)) >>> 0; s[i * POWER_SW + 1] = spans[i * 3 + 2]; }
	const det = J00 * J11 - J01 * J10;
	return { w, s, nT, j: new Float32Array([J11 / det, -J01 / det, -J10 / det, J00 / det, ez]) };
}
function tileLocalFits2(a: Float32Array, n: number, k: number): boolean { for (let i = 0; i < n; i++) { const u = a[i * k], w = a[i * k + 1]; if (!(u >= -1 && u < 2.9999) || !(w >= -1 && w < 2.9999)) return false; } return true; }

/** 高い建物とみなす高さ（m・2026-12-18 Kenji「それも高い建物のみ」＝道を描かない奥では高い建物だけ） */
export const TALL_BUILDING_M = 30;
/** 高い建物（上端 − 下端が TALL_BUILDING_M 以上）の頂点を先に並べ替え、その頂点数を tallN に書く＝描く側は奥のタイルで先頭の tallN 頂点だけ描ける。
 *  1 棟＝基準点（anchor）が同じ続きの頂点。全部高い・全部低い時は写さない。EqualTiles の組み立て（hpxbuild.ts）だけが呼ぶ＝buildBuildings の出力は前のまま */
export function tallFirst(g: BuildingsGeom): BuildingsGeom {
	const n = g.shade.length, P = g.pos, A = g.anchor, k = EARTH_M() / EXAG, runs: [number, number, boolean][] = [];
	let tallV = 0;
	for (let i = 0; i < n;) {
		let j = i + 1, lo = P[i * 3 + 2], hi = lo;
		while (j < n && A[j * 2] === A[i * 2] && A[j * 2 + 1] === A[i * 2 + 1]) { const z = P[j * 3 + 2]; if (z < lo) lo = z; else if (z > hi) hi = z; j++; }
		const tall = (hi - lo) * k >= TALL_BUILDING_M; if (tall) tallV += j - i;
		runs.push([i, j, tall]); i = j;
	}
	if (tallV === 0 || tallV === n) return { ...g, tallN: tallV };
	const pos = new Float32Array(n * 3), shade = new Float32Array(n), anchor = new Float32Array(n * 2), base = g.base ? new Float32Array(n) : null;
	let o = 0;
	for (const pass of [true, false]) for (const [i, j, t] of runs) if (t === pass) {
		pos.set(P.subarray(i * 3, j * 3), o * 3); shade.set(g.shade.subarray(i, j), o); anchor.set(A.subarray(i * 2, j * 2), o * 2); if (base) base.set(g.base!.subarray(i, j), o); o += j - i;
	}
	const c = g.ctl ? { ctl: g.ctl, ...(g.trees ? { trees: g.trees } : {}), ...(g.power ? { power: g.power } : {}) } : {};
	return base ? { pos, shade, anchor, base, tallN: tallV, ...c } : { pos, shade, anchor, tallN: tallV, ...c };
}

// ドロップGIS/moj筆のジオメトリを地形に沿わせて描く（fillなし）＝各頂点を「自分の標高」に落とす。ポリゴン/線/点の全型。
// ★anchor をその頂点自身の位置にする＝BUILDING_VS の base=elev(anchor) が各点の実標高になり、辺/点が地形に沿う（平屋根の単一標高と対照）。
//   線（ポリゴン境界＋LineString）＝GL_LINES で辺ごと端点2つ。点（Point）＝GL_POINTS。liftM=地形へ微上げして潜り/z-fight を避ける。
//   全て BUILDING_VS/bldProg で描ける（点は gl_PointSize）。返り値 { lines:{pos,shade,anchor}|null, points:{…}|null }。
/** [lon, lat]（度） */
type Pt = number[];
/** 読む GeoJSON の形（Point…MultiPolygon・GeometryCollection） */
export interface DrapeGeometry { type: string; coordinates?: unknown; geometries?: DrapeGeometry[] | null }
export interface DrapeFeature { geometry?: DrapeGeometry | null }
export interface DrapeOptions { liftM?: number; exag?: number }
export interface DrapedGeometry { lines: BuildingsGeom | null; points: BuildingsGeom | null }
interface Acc { pos: number[]; shade: number[]; anchor: number[] }
const _pack = (a: Acc): BuildingsGeom | null => a.pos.length ? { pos: new Float32Array(a.pos), shade: new Float32Array(a.shade), anchor: new Float32Array(a.anchor) } : null;
export function buildDrapedGeometry(features: readonly (DrapeFeature | null | undefined)[] | null | undefined, origin: readonly number[], { liftM = 1, exag = 1 }: DrapeOptions = {}): DrapedGeometry {   // 持ち上げは z-fight の余白＝建物の高さ係数（EXAG）に相乗りさせない（2026-09-27・呼び出し側の liftM が実メートル）
	if (!features || !features.length) return { lines: null, points: null };
	const [ox, oy] = origin;
	const lift = liftM * exag / EARTH_M();                         // 微リフト（単位球スケール）＝a_pos.z。base(=自標高)へ上乗せ
	const L: Acc = { pos: [], shade: [], anchor: [] };               // GL_LINES
	const P: Acc = { pos: [], shade: [], anchor: [] };               // GL_POINTS
	const vtx = (t: Acc, x: number, y: number): void => { const dx = x - ox, dy = y - oy; t.pos.push(dx, dy, lift); t.shade.push(1.0); t.anchor.push(dx, dy); };   // anchor=自分＝自標高に乗る
	// 案B（長辺の適応細分・2026-09-06 本人指名）: ドレープは頂点でしか標高を取らない＝長い直線は途中の地形を無視して
	// 山を貫く/浮く（米加国境状態）。目標区間 ≈0.001°（≈100m）＝地形メッシュのセル級で中間点を挿し、各点が
	// elevQ（案A＝描画メッシュの折れ線面）に乗る＝線が面の折れ目どおりに折れる。1辺上限 256 分割（500km 級でも
	// 2km 刻み＝主要な起伏は拾う）・全体予算 60万頂点（≈14MB・超過後は端点のみ＝従来動作へ静かに縮退）。
	const SUB_STEP = 0.001, SUB_EDGE_MAX = 256, D2R = Math.PI / 180;
	let subBudget = 600000;
	// 中間点は大円上（完全球体＝頂点は大円で結ぶ・2026-09-14）。細分数は地形追従（≈100m）と大円追従（≈0.5°）の多い方。
	const gcvec = (lon: number, lat: number): number[] => { const c = Math.cos(lat * D2R); return [c * Math.cos(lon * D2R), c * Math.sin(lon * D2R), Math.sin(lat * D2R)]; };
	const edge = (a: Pt, b: Pt): void => {
		const cs = Math.cos((a[1] + b[1]) * 0.5 * D2R);
		const len = Math.hypot((b[0] - a[0]) * cs, b[1] - a[1]);
		const va = gcvec(a[0], a[1]), vb = gcvec(b[0], b[1]);
		const cx = va[1] * vb[2] - va[2] * vb[1], cy = va[2] * vb[0] - va[0] * vb[2], cz = va[0] * vb[1] - va[1] * vb[0];
		const w = Math.atan2(Math.hypot(cx, cy, cz), va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]), sw = Math.sin(w);
		let n = (subBudget > 0) ? Math.min(Math.max(Math.ceil(len / SUB_STEP), Math.ceil(w / (0.5 * D2R))), SUB_EDGE_MAX) : 1;
		if (n < 1) n = 1;
		if (n > 1) subBudget -= (n - 1) * 2;
		const at = (k: number): Pt => { if (sw < 1e-9) return [a[0] + (b[0] - a[0]) * (k / n), a[1] + (b[1] - a[1]) * (k / n)]; const t = k / n, ka = Math.sin((1 - t) * w) / sw, kb = Math.sin(t * w) / sw; const vx = va[0] * ka + vb[0] * kb, vy = va[1] * ka + vb[1] * kb, vz = va[2] * ka + vb[2] * kb; let lon = Math.atan2(vy, vx) / D2R; const lat = Math.atan2(vz, Math.hypot(vx, vy)) / D2R; while (lon - a[0] > 180) lon -= 360; while (lon - a[0] < -180) lon += 360; return [lon, lat]; };
		for (let k = 0; k < n; k++) { const p0 = at(k), p1 = at(k + 1); vtx(L, p0[0], p0[1]); vtx(L, p1[0], p1[1]); }
	};
	const polyline = (pts: Pt[] | null | undefined, closeLoop: boolean): void => {   // closeLoop=true＝ポリゴン環（末尾→先頭も結ぶ）、false＝LineString（開いた線）
		const n = (pts?.length as number) | 0; if (n < 2) return;
		let m = n;
		if (closeLoop && pts![0][0] === pts![n - 1][0] && pts![0][1] === pts![n - 1][1]) m = n - 1;   // 閉環の末尾重複を落とす
		if (m < 2) return;
		const edges = closeLoop ? m : m - 1;
		for (let i = 0; i < edges; i++) edge(pts![i], pts![(i + 1) % m]);
	};
	const geom = (g: DrapeGeometry | null | undefined): void => {
		if (!g) return;
		switch (g.type) {
			case "Point":           if (g.coordinates) vtx(P, (g.coordinates as Pt)[0], (g.coordinates as Pt)[1]); break;
			case "MultiPoint":      for (const p of (g.coordinates as Pt[] | undefined) || []) vtx(P, p[0], p[1]); break;
			case "LineString":      polyline(g.coordinates as Pt[], false); break;
			case "MultiLineString": for (const l of (g.coordinates as Pt[][] | undefined) || []) polyline(l, false); break;
			case "Polygon":         for (const r of (g.coordinates as Pt[][] | undefined) || []) polyline(r, true); break;
			case "MultiPolygon":    for (const poly of (g.coordinates as Pt[][][] | undefined) || []) for (const r of poly) polyline(r, true); break;
			case "GeometryCollection": for (const gg of g.geometries || []) geom(gg); break;
		}
	};
	for (const f of features) geom(f && f.geometry);
	return { lines: _pack(L), points: _pack(P) };
}
