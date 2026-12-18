// 地形メッシュの LOD（perf plan P4・2026-09-27）＝両バックエンド共通の純関数。
// step B（チャンク刈り）：単位格子 G×G の index をチャンク主導（CH×CH・各チャンクの三角形が連続）に並べ替え、
// 毎フレーム CPU が各チャンクの箱（経緯度×標高 0〜hMax）を視錐台と地平線で判定＝可視チャンクの連続区間だけ drawIndexed。
// 三角形の分割（a-c-b / b-c-d）と巻きは従来と同一＝絵は不変（描かないのは「全画素が discard される／画面外」のチャンクだけ）。
// 地平線の判定＝TERRAIN FS の `front < -0.0015 → discard`（front = dot(dir, eye) − 1・dir は半径 1 の球点＝標高に依らない）を頂点側で先取り：
// チャンクの全標本点の front がその閾値を下回れば描いても全画素が捨てられる＝刈って厳密に同じ絵。
import { unit3Into, ellNormalInto, ellipsoidOn, projectClipInto, frontOf, type CameraState } from "./camera.ts";

const TERR_CH = 16;   // 一辺のチャンク数（16×16＝256・G=1536 で 96 quad/辺）
export const TERR_HMAX_M = 9000;   // 視錐台判定に使う標高の上限（m・全球＝エベレスト級）。保守的なほど刈りが甘いだけ＝絵は変わない

/** チャンク＝index の位置と数・uv の箱 */
export interface TerrainChunk { first: number; count: number; u0: number; u1: number; v0: number; v1: number }
/** 描画区間 [first, count] */
export type DrawRun = [number, number];
/** 刈りの物差し（?perf=1／HUD） */
export interface ChunkStats { drawn?: number; of?: number }

// G×G 頂点（uv = i/(G−1)）の index をチャンク主導で。chunks[k]＝{ first, count, u0, u1, v0, v1 }（index の位置と数・uv の箱）
// stride（既定 1）＝粗い格子：同じ G×G の頂点配列の上で、チャンクの中を stride 頂点おきに結ぶ（端はチャンク境界 i1/j1 で止める＝隣のチャンクと
// 頂点を共有＝隙間なし）。三角形は stride² 分の 1（stride 4＝1/16）・絵は粗いだけ。動いている間の地形（?terrcoarse・2026-11-07）に使う
export function buildChunkIndex(G: number, CH = TERR_CH, stride = 1): { idx: Uint32Array; chunks: TerrainChunk[] } {
	const Q = G - 1, s = Math.max(1, stride | 0), chunks: TerrainChunk[] = [];
	const cells = (a: number, b: number) => Math.ceil((b - a) / s);   // [a,b) を s おきに切った区間の数（最後の区間だけ短い）
	let total = 0;
	for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CH; cx++) {
		const i0 = Math.floor(cx * Q / CH), i1 = Math.floor((cx + 1) * Q / CH), j0 = Math.floor(cy * Q / CH), j1 = Math.floor((cy + 1) * Q / CH);
		total += cells(i0, i1) * cells(j0, j1) * 6;
	}
	const idx = new Uint32Array(total);
	let p = 0;
	for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CH; cx++) {
		const i0 = Math.floor(cx * Q / CH), i1 = Math.floor((cx + 1) * Q / CH), j0 = Math.floor(cy * Q / CH), j1 = Math.floor((cy + 1) * Q / CH);
		const first = p;
		for (let j = j0; j < j1; j += s) {
			const j2 = Math.min(j + s, j1);
			for (let i = i0; i < i1; i += s) {
				const i2 = Math.min(i + s, i1);
				const a = j * G + i, b = j * G + i2, c = j2 * G + i, d = j2 * G + i2;
				idx[p++] = a; idx[p++] = c; idx[p++] = b; idx[p++] = b; idx[p++] = c; idx[p++] = d;
			}
		}
		chunks.push({ first, count: p - first, u0: i0 / Q, u1: i1 / Q, v0: j0 / Q, v1: j1 / Q });
	}
	return { idx, chunks };
}

const wrapNear = (lon: number, ref: number): number => lon + 360 * Math.round((ref - lon) / 360);

// 1 チャンクの可視判定。箱＝経緯度 [l0,l1]×[b0,b1]・半径 [1, rMax]。標本点＝4 隅＋辺の中点＋中心（球面の膨らみ）＋カメラ直下点を箱へ clamp した点（front 最大の候補）。
// 1) 全標本点が地平線の閾値以下（箱の大きさぶんの余裕込み）＝不可視。2) 全標本点がカメラ背後（w≤0）＝不可視。3) 標本点（海面と rMax）が全て同じ視錐台面の外＝不可視。
// 背後と前方が混在する箱は判定しない（描く）＝保守側。eps＝面をわずかに外へ（標本の間の膨らみ・f32 の丸め）。
const CV_L = new Float64Array(10), CV_B = new Float64Array(10), CV_C = new Float64Array(4);
export function chunkVisible(l0: number, l1: number, b0: number, b1: number, st: CameraState, rMax: number, sub: ArrayLike<number>): boolean {
	const E = st.eye;
	const lm = (l0 + l1) / 2, bm = (b0 + b1) / 2;
	const cl = Math.min(l1, Math.max(l0, wrapNear(sub[0], lm))), cb = Math.min(b1, Math.max(b0, sub[1]));
	const PL = CV_L, PB = CV_B;   // 標本点（作業域・割り当てなし＝毎フレーム数千チャンク）
	PL[0] = l0; PB[0] = b0; PL[1] = l1; PB[1] = b0; PL[2] = l0; PB[2] = b1; PL[3] = l1; PB[3] = b1; PL[4] = lm; PB[4] = b0; PL[5] = lm; PB[5] = b1; PL[6] = l0; PB[6] = bm; PL[7] = l1; PB[7] = bm; PL[8] = lm; PB[8] = bm; PL[9] = cl; PB[9] = cb;
	// 地平線：front の最大を標本点で近似＝角距離 δ（箱の対角程度）の欠け |E|(1−cos δ) ≈ |E|δ²/2 を余裕に足す
	const spanRad = Math.hypot(l1 - l0, b1 - b0) * Math.PI / 180;
	const margin = sub[2] * spanRad * spanRad / 2;
	let maxFront = -Infinity;
	for (let k = 0; k < 10; k++) { const f = frontOf(PL[k], PB[k], E); if (f > maxFront) maxFront = f; }
	if (maxFront < -0.0015 - margin) return false;
	let outL = true, outR = true, outB = true, outT = true, behind = 0, n = 0;
	const c = CV_C;
	for (let k = 0; k < 10; k++) for (let r = 0; r < 2; r++) {
		projectClipInto(st, PL[k], PB[k], r === 0 ? 1 : rMax, c); n++;
		if (c[3] <= 1e-9) { behind++; continue; }
		const w = c[3] * 1.02;
		if (c[0] >= -w) outL = false; if (c[0] <= w) outR = false; if (c[1] >= -w) outB = false; if (c[1] <= w) outT = false;
	}
	if (behind === n) return false;
	if (behind > 0) return true;
	return !(outL || outR || outB || outT);
}

// チャンクの 9 つの標本点（4 隅・辺の中点・中心）の単位球の点 u と測地法線 m（ellNormal3D）を、網（chunks）と窓（mesh）ごとに 1 度だけ作る（2026-12-19・M1：
// 毎フレーム全チャンクで sin・cos を引き直すのが描画の worker の 3 割）。値は unit3Into・ellNormal3D と同じ式＝chunkVisible とビット同値。カメラ直下点（10 点目）は毎回
const CU_N = 9 * 6;
interface CUCache { n: number; oLng: number; oLat: number; sLng: number; sLat: number; ell: boolean; U: Float64Array }
const CU_MEMO = new WeakMap<TerrainChunk[], CUCache[]>();
function chunkUnits(chunks: TerrainChunk[], oLng: number, oLat: number, sLng: number, sLat: number): Float64Array {
	const ell = ellipsoidOn(); let list = CU_MEMO.get(chunks);
	if (list) for (const e of list) if (e.n === chunks.length && e.oLng === oLng && e.oLat === oLat && e.sLng === sLng && e.sLat === sLat && e.ell === ell) return e.U;
	const U = new Float64Array(chunks.length * CU_N), t = CV_C, PL = CV_L, PB = CV_B;
	for (let ci = 0; ci < chunks.length; ci++) {
		const c = chunks[ci], l0 = oLng + sLng * c.u0, l1 = oLng + sLng * c.u1, b0 = oLat + sLat * c.v0, b1 = oLat + sLat * c.v1, lm = (l0 + l1) / 2, bm = (b0 + b1) / 2;
		PL[0] = l0; PB[0] = b0; PL[1] = l1; PB[1] = b0; PL[2] = l0; PB[2] = b1; PL[3] = l1; PB[3] = b1; PL[4] = lm; PB[4] = b0; PL[5] = lm; PB[5] = b1; PL[6] = l0; PB[6] = bm; PL[7] = l1; PB[7] = bm; PL[8] = lm; PB[8] = bm;
		for (let k = 0; k < 9; k++) { const o = ci * CU_N + k * 6; unit3Into(PL[k], PB[k], t); U[o] = t[0]; U[o + 1] = t[1]; U[o + 2] = t[2]; ellNormalInto(PL[k], PB[k], t); U[o + 3] = t[0]; U[o + 4] = t[1]; U[o + 5] = t[2]; }
	}
	if (!list) CU_MEMO.set(chunks, list = []);
	list.push({ n: chunks.length, oLng, oLat, sLng, sLat, ell, U }); if (list.length > 8) list.shift();   // 窓は near・far・fine・foot の 4 つ＋動いた分
	return U;
}
// chunkVisible と同じ判定（同じ順・同じ式）を、9 点は前もって作った u・m から
function chunkVisibleU(U: Float64Array, o0: number, l0: number, l1: number, b0: number, b1: number, st: CameraState, rMax: number, sub: ArrayLike<number>): boolean {
	const E = st.eye, M = st.mvp, ell = ellipsoidOn();
	const lm = (l0 + l1) / 2;
	const cl = Math.min(l1, Math.max(l0, wrapNear(sub[0], lm))), cb = Math.min(b1, Math.max(b0, sub[1]));
	const spanRad = Math.hypot(l1 - l0, b1 - b0) * Math.PI / 180;
	const margin = sub[2] * spanRad * spanRad / 2;
	let maxFront = -Infinity;
	for (let k = 0; k < 9; k++) { const o = o0 + k * 6; const f = U[o] * E[0] + U[o + 1] * E[1] + U[o + 2] * E[2] - 1; if (f > maxFront) maxFront = f; }
	{ const f = frontOf(cl, cb, E); if (f > maxFront) maxFront = f; }
	if (maxFront < -0.0015 - margin) return false;
	let outL = true, outR = true, outB = true, outT = true, behind = 0, n = 0;
	const c = CV_C;
	for (let k = 0; k < 10; k++) for (let r = 0; r < 2; r++) {
		const rad = r === 0 ? 1 : rMax;
		if (k === 9) projectClipInto(st, cl, cb, rad, c);
		else {
			const o = o0 + k * 6, u0 = U[o], u1 = U[o + 1], u2 = U[o + 2];
			let w0 = u0, w1 = u1, w2 = u2;
			if (rad !== 1) { if (!ell) { w0 = u0 * rad; w1 = u1 * rad; w2 = u2 * rad; } else { w0 = u0 + (rad - 1) * U[o + 3]; w1 = u1 + (rad - 1) * U[o + 4]; w2 = u2 + (rad - 1) * U[o + 5]; } }
			c[0] = M[0] * w0 + M[4] * w1 + M[8] * w2 + M[12] * 1; c[1] = M[1] * w0 + M[5] * w1 + M[9] * w2 + M[13] * 1;
			c[2] = M[2] * w0 + M[6] * w1 + M[10] * w2 + M[14] * 1; c[3] = M[3] * w0 + M[7] * w1 + M[11] * w2 + M[15] * 1;
		}
		n++;
		if (c[3] <= 1e-9) { behind++; continue; }
		const w = c[3] * 1.02;
		if (c[0] >= -w) outL = false; if (c[0] <= w) outR = false; if (c[1] >= -w) outB = false; if (c[1] <= w) outT = false;
	}
	if (behind === n) return false;
	if (behind > 0) return true;
	return !(outL || outR || outB || outT);
}

// 可視チャンクの描画区間 [[first, count], …]（連続する可視チャンクは 1 本に併合＝draw 数を減らす）。
// mesh＝[oLng, oLat, spanLng, spanLat]（Frame.mesh／u_mesh と同じ窓）・st＝cameraState・elevScale＝m→世界単位（elev.scale）。
// stats（任意）＝{ drawn, of } を埋める（?perf=1／HUD の物差し）
export function visibleChunkRuns(chunks: TerrainChunk[], mesh: ArrayLike<number>, st: CameraState, elevScale: number | null | undefined, stats: ChunkStats | null = null): DrawRun[] {
	const oLng = mesh[0], oLat = mesh[1], sLng = mesh[2], sLat = mesh[3];
	const E = st.eye, eLen = Math.hypot(E[0], E[1], E[2]);
	const sub = [Math.atan2(E[2], E[0]) * 180 / Math.PI, Math.asin(Math.max(-1, Math.min(1, E[1] / eLen))) * 180 / Math.PI, eLen];   // カメラ直下点（β空間の近似で十分＝clamp の基準）
	const rMax = 1 + TERR_HMAX_M * (elevScale || 0);
	const runs: DrawRun[] = []; let cur: DrawRun | null = null, drawn = 0;
	const U = chunkUnits(chunks, oLng, oLat, sLng, sLat);
	for (let ci = 0; ci < chunks.length; ci++) { const c = chunks[ci];
		if (!chunkVisibleU(U, ci * CU_N, oLng + sLng * c.u0, oLng + sLng * c.u1, oLat + sLat * c.v0, oLat + sLat * c.v1, st, rMax, sub)) continue;
		drawn++;
		if (cur && cur[0] + cur[1] === c.first) cur[1] += c.count; else runs.push(cur = [c.first, c.count]);
	}
	if (stats) { stats.drawn = drawn; stats.of = chunks.length; }
	return runs;
}

// 影の深度パス（#112 段 2）で地形のチャンクを刈る＝影の窓（太陽の正射影 mvp・列優先 f64・shadow.js shadowWindow）の [−1,1]² に
// 投げた足が掛かるチャンクだけ。正射影の影では、窓の中の地面を暗くできるのは太陽方向に投げて窓に入る物だけ＝刈っても影の形は厳密に同じ。
// 標本点＝4 隅＋辺の中点＋中心 × 半径 [1, rMax]（chunkVisible と同じ）。全点が同じ外側（x<−m・x>m・y<−m・y>m）なら刈る。m＝1.05（標本の間の膨らみ）
export function shadowChunkRuns(chunks: TerrainChunk[], mesh: ArrayLike<number>, mvp: ArrayLike<number>, rMax: number, stats: ChunkStats | null = null): DrawRun[] {
	const oLng = mesh[0], oLat = mesh[1], sLng = mesh[2], sLat = mesh[3], m = mvp, M = 1.05;
	const runs: DrawRun[] = []; let cur: DrawRun | null = null, drawn = 0;
	for (const c of chunks) {
		const l0 = oLng + sLng * c.u0, l1 = oLng + sLng * c.u1, b0 = oLat + sLat * c.v0, b1 = oLat + sLat * c.v1, lm = (l0 + l1) / 2, bm = (b0 + b1) / 2;
		let outL = true, outR = true, outB = true, outT = true;
		const PL = CV_L, PB = CV_B, U = CV_C;   // 作業域（chunkVisible と同じ・割り当てなし）
		PL[0] = l0; PB[0] = b0; PL[1] = l1; PB[1] = b0; PL[2] = l0; PB[2] = b1; PL[3] = l1; PB[3] = b1; PL[4] = lm; PB[4] = b0; PL[5] = lm; PB[5] = b1; PL[6] = l0; PB[6] = bm; PL[7] = l1; PB[7] = bm; PL[8] = lm; PB[8] = bm;
		for (let k = 0; k < 9; k++) {
			unit3Into(PL[k], PB[k], U);
			for (let q = 0; q < 2; q++) { const r = q === 0 ? 1 : rMax;
				const X = U[0] * r, Y = U[1] * r, Z = U[2] * r;
				const x = m[0] * X + m[4] * Y + m[8] * Z + m[12], y = m[1] * X + m[5] * Y + m[9] * Z + m[13];
				if (x >= -M) outL = false; if (x <= M) outR = false; if (y >= -M) outB = false; if (y <= M) outT = false;
			}
		}
		if (outL || outR || outB || outT) continue;
		drawn++;
		if (cur && cur[0] + cur[1] === c.first) cur[1] += c.count; else runs.push(cur = [c.first, c.count]);
	}
	if (stats) { stats.drawn = drawn; stats.of = chunks.length; }
	return runs;
}

/** 地形メッシュ（uv＋チャンク index）を時間で切って作る＝起動の最初のフレームを 1〜2 秒止めない（タブレット実測 2026-11-05：
 * G=1024 の uv 1M 頂点＋index 6M を JS で作って 33MB を上げる同期の仕事が最初の描画の中にあった。G=1536 のヘッドレスでも 2.3 秒）。
 * step(budgetMs)＝その時間だけ進めて true（続きあり）／false（完了）。result()＝完了後の { uv, idx, chunks }＝buildChunkIndex と同一の並び。
 * 完了まで renderer は粗い格子（か今の格子）で描く＝絵は粗いだけ・止まらない。呼び手＝gpu/gl の buildTerrainMesh */
export function terrainMeshSliced(G: number, CH = TERR_CH): { step(budgetMs: number): boolean; result(): { uv: Float32Array; idx: Uint32Array; chunks: TerrainChunk[] } } {
	const Q = G - 1, uv = new Float32Array(G * G * 2), idx = new Uint32Array(Q * Q * 6), chunks: TerrainChunk[] = [];
	let j = 0, c = 0, p = 0, done = false;   // j＝uv の次の行・c＝次のチャンク（cy*CH+cx）・p＝idx の書き位置
	const step = (budgetMs: number): boolean => {
		if (done) return false;
		const t0 = performance.now();
		while (j < G) {   // uv：行ごと（1 行＝G 頂点）
			for (let i = 0; i < G; i++) { const k = (j * G + i) * 2; uv[k] = i / Q; uv[k + 1] = j / Q; }
			j++;
			if ((j & 15) === 0 && performance.now() - t0 > budgetMs) return true;
		}
		while (c < CH * CH) {   // index：チャンクごと（buildChunkIndex と同じ順・同じ三角形）
			const cx = c % CH, cy = (c - cx) / CH;
			const i0 = Math.floor(cx * Q / CH), i1 = Math.floor((cx + 1) * Q / CH), j0 = Math.floor(cy * Q / CH), j1 = Math.floor((cy + 1) * Q / CH);
			const first = p;
			for (let jj = j0; jj < j1; jj++) for (let i = i0; i < i1; i++) {
				const a = jj * G + i, b = a + 1, cc = a + G, d = cc + 1;
				idx[p++] = a; idx[p++] = cc; idx[p++] = b; idx[p++] = b; idx[p++] = cc; idx[p++] = d;
			}
			chunks.push({ first, count: p - first, u0: i0 / Q, u1: i1 / Q, v0: j0 / Q, v1: j1 / Q });
			c++;
			if (c < CH * CH && performance.now() - t0 > budgetMs) return true;   // 最後のチャンクの直後は時間切れでも下へ落ちて done を立てる（旧＝false を返して done が立たず result() が投げた・2026-11-06）
		}
		done = true;
		return false;
	};
	return { step, result: () => { if (!done) throw new Error("terrainMeshSliced: not done"); return { uv, idx, chunks }; } };
}

/** 単位格子 G×G の uv（i/(G−1), j/(G−1)）＝地形メッシュの頂点（両 renderer 共通・index は buildChunkIndex） */
export function terrainGridUV(G: number): Float32Array {
	const uv = new Float32Array(G * G * 2);
	for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) { const k = (j * G + i) * 2; uv[k] = i / (G - 1); uv[k + 1] = j / (G - 1); }
	return uv;
}
