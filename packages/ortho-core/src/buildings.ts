// 建物の押し出し（LOD1相当）：bvmap の BldA フットプリントを高さ方向に立ち上げる。
// bvmap に高さ属性は無いので vt_code(建物種別)から概略高さを推定。屋根(earcut)＋壁(各辺のquad)を生成。
// 建物の実メッシュ（正確な高さ/屋根）への"扉"の叩き台。
import earcut from "earcut";
import { tileLocalToLonLat } from "./tile.ts";
import type { TileProj } from "./tilegrid.ts";
import { polygons } from "./decode.ts";   // フラットgeom({coords,ends})→[flat, holes]（build と共用）
import type { TileXYZ } from "./tile.ts";
import type { DecodedTile, DecodedGeom, TileData } from "./tileformat.ts";
import type { BuildingsGeom } from "./scene.ts";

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
const wallSh = (u: number, v: number, a: number, b: number): number => WALL_EDGE + 2 * (u + 2 * v + 4 * a + 8 * b);

/** style.schema.buildings＝どの層のどの属性が建物の種別と階層を表すか */
export interface BuildingsSchema { layer: string; levelKey?: string | null; codeKey?: string | null; heightByCode?: Record<string, number> | null; defaultHeight?: number | null;
	/** 1 棟ごとの高さ（m）の属性の名前（OSM の EqualTiles＝"height"）。在って正の数ならそれ・無ければ heightByCode → defaultHeight */
	heightKey?: string | null;
	/** 浮いている部分の下端（m）の属性の名前（OSM の min_height）。在れば壁はそこから上だけ・底にも面を張る */
	minHeightKey?: string | null;
	/** 3 次元のメッシュの建物（PLATEAU LOD2・MLT の mlt-mesh）の層の名前。省けば layer＋"3d"。足形の層と一緒に在れば両方を描く（焼く側が重なる足形を外しておく） */
	meshLayer?: string | null;
	/** メッシュの層を全部（省けば [meshLayer, "bridges3d"]＝PLATEAU の建物と橋梁・2026-12-06） */
	meshLayers?: readonly string[] | null }
/** メッシュの建物の層の名前（申告が無ければ 足形の層＋"3d"） */
export const buildingsMeshLayer = (B: BuildingsSchema): string => B.meshLayer || B.layer + "3d";
/** メッシュの層を全部（建物と橋梁） */
export const buildingsMeshLayers = (B: BuildingsSchema): readonly string[] => B.meshLayers ?? [buildingsMeshLayer(B), "bridges3d"];
export interface BuildingsSchemaHolder { buildings?: BuildingsSchema | null; [k: string]: unknown }
export interface BuildingsTile extends TileXYZ { layers: TileData; /** メルカトルでないタイル（HEALPix）。省けばメルカトル */ proj?: TileProj | null }

// 建物の押し出し。**どの層のどの属性が建物の種別と階層を表すかは style が申告する**（style.schema.buildings）。
// エンジンはソースの名乗り方を知らない＝申告の無いソース（?pm= の任意アーカイブ等）では建物を出さない。
//   schema.buildings = { layer, levelKey, codeKey, heightByCode:{コード:高さm}, defaultHeight }
//   1 棟ごとの高さを持つソース（OSM の EqualTiles）は heightKey（m）・minHeightKey（浮いている部分の下端 m）も申告できる
// 地理院 optimal_bvmap の申告は apps/ortho-japan/style-mono.js（3101 普通/3102 堅ろう/3103 高層/3111 無壁舎 など・2026-09-17）。
export function buildBuildings({ layers, z, x, y, proj = null }: BuildingsTile, origin: readonly number[], schema: BuildingsSchemaHolder | null = null, minZ = 14): BuildingsGeom | null {   // minZ＝立ち上げ始めるタイルの z（既定 14・非力な端末は上げる＝斜めの遠景の建物を平らに）
	const B = schema && schema.buildings;
	if (!B) return null;                     // 語彙の申告が無いソース＝建物は立てない
	// 足形の層と、メッシュの層（在れば）。メッシュの地物は足形の層に入っていてもよい（mesh の印で見分ける）
	const srcs = [B.layer, ...buildingsMeshLayers(B)].map(l => (layers as DecodedTile)[l]).filter(L => !!L);
	if (!srcs.length || z < minZ) return null;       // 建物は近景(高z)タイルのみ
	const [ox, oy] = origin;
	// 型付き配列へ直に書く（2026-12-03）：旧は number[] へ 1 値ずつ push・頂点ごとに [lon, lat] の小さな配列を作っていた＝実タイルの組み立て（東京 N12）の 46% がこの関数の本体だった。
	//   出す値は旧と同じ（倍精度で計算 → Float32 へ丸める順も同じ）。容量は倍々に伸ばし、最後に使った長さで切る
	let cap = 0, nV = 0, pos = new Float32Array(0), shade = new Float32Array(0), anchor = new Float32Array(0);
	const reserve = (add: number): void => {
		if (nV + add <= cap) return;
		cap = Math.max(nV + add, cap * 2, cap ? 4096 : 0);   // 最初の確保は頼まれた数ちょうど（メッシュの層＝先に数えた三角形の数）
		const p = new Float32Array(cap * 3), s = new Float32Array(cap), a = new Float32Array(cap * 2);
		p.set(pos.subarray(0, nV * 3)); s.set(shade.subarray(0, nV)); a.set(anchor.subarray(0, nV * 2));
		pos = p; shade = s; anchor = a;
	};
	let ax = 0, ay = 0;
	const vtx = (x: number, y: number, z: number, sh: number): void => { const i = nV++; pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; shade[i] = sh; anchor[i * 2] = ax; anchor[i * 2 + 1] = ay; };
	let src = srcs[0], pjF = proj ? proj.toLonLat(src.extent, 0, 0) : null; const tmp = [0, 0];
	let ll = new Float64Array(256);   // 輪の頂点の経緯度（原点からの差）・使い回し

	// 3 次元のメッシュの建物（MLT の mlt-mesh・PLATEAU LOD2・2026-12-06）：三角形をそのまま頂点の列へ（押し出さない）。
	//   基準点＝全頂点の平均（1 棟で 1 つの足元の高さ）。陰影は三角形の向きから：水平な屋根 1.0・鉛直な壁 0.76 を基準に、面の向きで ±MESH_SUN（勾配屋根と壁の面が見分けられる・棟ごとに巻きを揃えてから＝下の vol）
	// 速さ（2026-12-06・新宿区 168 万三角形で組み立て 131 ms → 測り直しは PR に）：層の三角形の数を先に数えて 1 回で確保（伸ばす写しなし）・頂点は m に直して使い回しの列へ・列へ直に書く
	let mN = 0, mOnly = true; for (const L of srcs) for (const f of L.features) { if (f.geom?.mesh) mN += f.geom.mesh.tris.length; else mOnly = false; }
	if (mN) reserve(mOnly ? mN : mN + 4096);
	let mm = new Float64Array(256 * 3);
	let par = new Int32Array(256), flip = new Uint8Array(256), cvol = new Float64Array(256), open = new Uint8Array(256);   // 巻きを揃える union-find（三角形ごと・使い回し）
	let vdeg = new Int32Array(256), vinc = new Int32Array(256);   // 頂点 → 三角形の表（CSR）   // メッシュの頂点（東 m・北 m・上 m）・使い回し
	const meshFeature = (g: DecodedGeom & { mesh: NonNullable<DecodedGeom["mesh"]> }): void => {
		const c = g.coords, m = g.mesh, mz = m.z, nv = c.length >> 1, tris = m.tris, nt = tris.length, zu = m.unit, zk = zu * EXAG / EARTH_M();
		if (!nv || nt < 3) return;
		if (ll.length < nv * 2) ll = new Float64Array(Math.max(nv * 2, ll.length * 2));
		if (mm.length < nv * 3) mm = new Float64Array(Math.max(nv * 3, mm.length * 2));
		let sx = 0, sy = 0;
		for (let i = 0; i < nv; i++) {
			if (pjF) pjF(c[i * 2], c[i * 2 + 1], tmp, 0);
			else { const q = tileLocalToLonLat(x, y, z, c[i * 2], c[i * 2 + 1], src.extent); tmp[0] = q[0]; tmp[1] = q[1]; }
			sx += ll[i * 2] = tmp[0] - ox; sy += ll[i * 2 + 1] = tmp[1] - oy;
		}
		const bx = sx / nv, by = sy / nv, fbx = Math.fround(bx), fby = Math.fround(by);
		const my = 111320, mx = my * Math.cos((oy + by) * Math.PI / 180);   // 度 → m（1 棟の中＝平面で足りる）
		let sz = 0; for (let i = 0; i < nv; i++) sz += mz[i];
		const cz = sz / nv * zu;
		for (let i = 0; i < nv; i++) { mm[i * 3] = (ll[i * 2] - bx) * mx; mm[i * 3 + 1] = (ll[i * 2 + 1] - by) * my; mm[i * 3 + 2] = mz[i] * zu - cz; }   // 棟の重心からの m（法線も体積も原点に依らない）
		// 巻きの向きを三角形ごとに揃える（Kenji 2026-12-07「時たま黒い面」：旧＝棟ごとに符号付きの体積で 1 つの向きにしていた＝1 棟の中で巻きが混ざると、
		//   一部の壁だけ光が逆に当たって暗く出た）。辺を共有する隣どうしは、その辺を逆向きにたどるのが揃った巻き＝同じ向きなら片方が裏返し（符号付きの union-find）。
		//   つながった面ごとに符号付きの体積（Σ v0·(v1×v2)）を測り、負（この座標で内向き＝PLATEAU の大半の棟）に揃える＝大半の棟の見え方は変えない
		const nT = (nt / 3) | 0;
		if (par.length < nT) { par = new Int32Array(Math.max(nT, par.length * 2)); flip = new Uint8Array(par.length); cvol = new Float64Array(par.length); open = new Uint8Array(par.length); }
		for (let i = 0; i < nT; i++) { par[i] = i; flip[i] = 0; cvol[i] = 0; open[i] = 0; }
		let rawVol = 0;
		const find = (i: number): number => {   // 根と、根に対する裏返し（flip を根までの合成に縮める）
			let r = i, f = 0; while (par[r] !== r) { f ^= flip[r]; r = par[r]; }
			let j = i, g = f; while (par[j] !== r) { const nx = par[j], fj = flip[j]; par[j] = r; flip[j] = g; g ^= fj; j = nx; }
			return r;
		};
		// 辺ごとに共有する三角形を、頂点 → 三角形の表（CSR・型付き配列・Map を使わない）で探す。2 枚ちょうどの辺だけを向きの手掛かりにする
		//   （3 枚以上＝積み重ねた部分の境の面などで、隣の立体の面とつながってしまう）。1 枚だけ＝縁＝閉じていない面
		if (vdeg.length < nv + 1) vdeg = new Int32Array(Math.max(nv + 1, vdeg.length * 2));
		if (vinc.length < nt) vinc = new Int32Array(Math.max(nt, vinc.length * 2));
		vdeg.fill(0, 0, nv + 1);
		for (let k = 0; k < nT * 3; k++) vdeg[tris[k] + 1]++;
		for (let v = 0; v < nv; v++) vdeg[v + 1] += vdeg[v];
		for (let k = 0; k < nT * 3; k++) { const v = tris[k]; vinc[vdeg[v]++] = (k / 3) | 0; }
		for (let v = nv; v > 0; v--) vdeg[v] = vdeg[v - 1]; vdeg[0] = 0;   // 詰めた分を戻す＝vdeg[v]..vdeg[v+1] が v の三角形
		for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
			const u = tris[t * 3 + k], v = tris[t * 3 + (k + 1) % 3]; if (u === v) continue;
			let c = 1, o = -1, ofwd = 0;
			for (let q = vdeg[u], qe = vdeg[u + 1]; q < qe; q++) {
				const t2 = vinc[q]; if (t2 === t) continue;
				const b = t2 * 3, p0 = tris[b], p1 = tris[b + 1], p2 = tris[b + 2];
				const fw = (p0 === u && p1 === v) || (p1 === u && p2 === v) || (p2 === u && p0 === v), bw = (p0 === v && p1 === u) || (p1 === v && p2 === u) || (p2 === v && p0 === u);
				if (fw || bw) { c++; o = t2; ofwd = fw ? 1 : 0; }
			}
			if (c === 1) { open[t] = 1; continue; }
			if (c !== 2 || o < t) continue;   // 2 枚ちょうどの辺を、番号の小さい側から 1 回だけ
			const same = ofwd;   // t は u→v。相手も u→v＝同じ向き＝どちらかを裏返す
			const ra = find(t), fa = flip[t], rb = find(o), fb = flip[o];   // find の後の flip＝根に対する向き
			if (ra !== rb) { par[rb] = ra; flip[rb] = fa ^ fb ^ same; }
		}
		for (let t = 0; t < nT; t++) {
			const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, d = tris[t * 3 + 2] * 3, r = find(t);
			const v = mm[a] * (mm[b + 1] * mm[d + 2] - mm[b + 2] * mm[d + 1]) + mm[a + 1] * (mm[b + 2] * mm[d] - mm[b] * mm[d + 2]) + mm[a + 2] * (mm[b] * mm[d + 1] - mm[b + 1] * mm[d]);
			cvol[r] += flip[t] ? -v : v; rawVol += v;
		}
		// 閉じていない面（縁の辺がある＝壁 1 枚だけ等）は体積が当てにならない＝旧と同じく棟全体の符号付き体積（揃える前の三角形のまま）で決める
		for (let t = 0; t < nT; t++) if (open[t]) open[par[t]] = 1;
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
			const tt = t / 3, rt = par[tt], sun = (open[rt] ? rawVol > 0 : ((flip[tt] ? 1 : 0) ^ (cvol[rt] > 0 ? 1 : 0)) === 1) ? -MESH_SUN : MESH_SUN;   // 揃えた向きで内向き（体積が負）の時に +（find 済み＝par は根）
			if (n2 > 0) { const up = Math.abs(nz) / Math.sqrt(n2), hh = nx * nx + ny * ny; sh += (ROOF - WALL) * up + (hh > 0 ? sun * (hh / n2) * ((nx + ny) * Math.SQRT1_2 / Math.sqrt(hh)) : 0); }   // 光は南西の上空から（2026-12-07 本人裁定）。n は内向き（sun が + の時）＝外向き o＝−n で S·(−oₓ−o_y)/√2＝南西向きの壁が明るい。旧の (−nx＋ny) は実際には南東からだった   // (1 − up²)＝hh / n2・水平の単位ベクトル＝(nx, ny) / √hh
			let p = n * 3, q = n * 2;
			P[p] = ll[i0 * 2]; P[p + 1] = ll[i0 * 2 + 1]; P[p + 2] = mz[i0] * zk; P[p + 3] = ll[i1 * 2]; P[p + 4] = ll[i1 * 2 + 1]; P[p + 5] = mz[i1] * zk; P[p + 6] = ll[i2 * 2]; P[p + 7] = ll[i2 * 2 + 1]; P[p + 8] = mz[i2] * zk;
			S[n] = sh; S[n + 1] = sh; S[n + 2] = sh;
			A[q] = fbx; A[q + 1] = fby; A[q + 2] = fbx; A[q + 3] = fby; A[q + 4] = fbx; A[q + 5] = fby;
			n += 3;
		}
		nV = n;
	};

	for (const L of srcs) { src = L; if (L !== srcs[0]) pjF = proj ? proj.toLonLat(L.extent, 0, 0) : null;
	for (const f of src.features) {
		if (f.geom?.mesh) { meshFeature(f.geom as DecodedGeom & { mesh: NonNullable<DecodedGeom["mesh"]> }); continue; }   // 3 次元のメッシュ（PLATEAU LOD2）＝三角形をそのまま
		if (B.levelKey && f.props[B.levelKey] !== 0) continue;        // 地上レベルのみ（階層の属性は申告側が指名）
		const hk = B.heightKey ? +(f.props[B.heightKey] as number) : NaN, bk = B.minHeightKey ? +(f.props[B.minHeightKey] as number) : NaN;
		const hM = hk > 0 ? hk : (B.heightByCode && B.heightByCode[f.props[B.codeKey as string] as string]) || B.defaultHeight || 10;
		const h = hM * EXAG / EARTH_M(), h0 = bk > 0 && bk < hM ? bk * EXAG / EARTH_M() : 0;   // h0＝下端（0＝地面から）
		for (const [flat, holes] of polygons(f.geom!)) {
			const nv = flat.length / 2;
			if (ll.length < nv * 2) ll = new Float64Array(Math.max(nv * 2, ll.length * 2));
			for (let i = 0; i < nv; i++) {
				if (pjF) pjF(flat[i * 2], flat[i * 2 + 1], tmp, 0);
				else { const q = tileLocalToLonLat(x, y, z, flat[i * 2], flat[i * 2 + 1], src.extent); tmp[0] = q[0]; tmp[1] = q[1]; }
				ll[i * 2] = tmp[0] - ox; ll[i * 2 + 1] = tmp[1] - oy;
			}
			ax = ll[0]; ay = ll[1];   // 建物の基準点：一棟の全頂点で単一標高＝垂直プリズム（屋根水平）
			const tris = earcut(flat, holes, 2), nt = tris.length;
			reserve(nt * (h0 > 0 ? 2 : 1) + nv * 6);
			// 屋根（上面, height=h）
			for (let k = 0; k < nt; k++) { const j = tris[k] * 2; vtx(ll[j], ll[j + 1], h, ROOF); }
			if (h0 > 0) for (let k = 0; k < nt; k++) { const j = tris[k] * 2; vtx(ll[j], ll[j + 1], h0, WALL); }   // 浮いている部分の底
			// 壁（各リングの辺ごとに地上0→上h の quad）
			const nr = (holes ? holes.length : 0) + 1, kx = Math.cos((oy + ll[1]) * Math.PI / 180);   // 角の判定は経度を緯度で縮めて
			// 輪の頂点 i が角か（前の辺と次の辺の向きの差が CORNER_DEG を超える）。閉じた輪の最後の点＝最初の点の重複は 0 長の辺＝前後を飛ばして見る
			const corner = (i: number, a: number, b: number): number => {
				const n = b - a; if (n < 3) return 1;
				let p = i; for (let t = 0; t < n; t++) { p = p > a ? p - 1 : b - 1; if (ll[p * 2] !== ll[i * 2] || ll[p * 2 + 1] !== ll[i * 2 + 1]) break; }
				let q = i; for (let t = 0; t < n; t++) { q = q + 1 < b ? q + 1 : a; if (ll[q * 2] !== ll[i * 2] || ll[q * 2 + 1] !== ll[i * 2 + 1]) break; }
				const ux = (ll[i * 2] - ll[p * 2]) * kx, uy = ll[i * 2 + 1] - ll[p * 2 + 1], wx = (ll[q * 2] - ll[i * 2]) * kx, wy = ll[q * 2 + 1] - ll[i * 2 + 1];
				const lu = Math.hypot(ux, uy), lw = Math.hypot(wx, wy); if (!(lu > 0) || !(lw > 0)) return 1;
				if (Math.min(lu, lw) * 111320 < CORNER_MIN_M) return 0;   // 短い辺の折れ（地理院の外形の細かい階段）は角にしない＝縦の帯にならない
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
	if (!nV) return null;
	if (nV === cap) return { pos, shade, anchor };   // ちょうどの大きさで確保した時（メッシュだけの層）は写さない
	return { pos: pos.slice(0, nV * 3), shade: shade.slice(0, nV), anchor: anchor.slice(0, nV * 2) };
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
