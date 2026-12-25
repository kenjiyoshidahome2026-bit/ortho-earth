// 木の型（trees.ts の森の木）：形・陰影・1 本 8 B の木を三角形へ。依存なし＝描き手（wgsl.ts）も読む
import type { BuildingsGeom } from "./scene.ts";

/** 木の形（足元からの m・R＝1 で正規化しない実寸は高さ H から）：三角形の頂点 (x, y, z) の列。種類 0＝8 角（TREE_SIDES）の円錐（6 三角形・底なし）・1/2＝上下を丸めた樽の樹冠（8 角・32 三角形） */
export const TREE_SIDES = 8;
/** 木の高さの刻み（m・8 bit で 63.75 m まで・Kenji 2026-12-24「0.25m単位でもいい」） */
export const TREE_H_STEP = 0.25;
/** 1 本の語の数（u32）：[タイルの中の座標, 高さ・向き・種類・色・足元の引き方・横の伸び, 焼いた足元（f32＝標高 m＋HAB_BIAS・0＝焼いていない）]（Kenji 2026-12-25「groundは必要です」） */
export const TREE_WORDS = 3;
export function treeTris(kind: number, H: number, rot: number, out: number[]): void {
	out.length = 0;
	const ring = (r: number, zz: number, s: number): [number, number, number] => { const a = rot + s / TREE_SIDES * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r, zz]; };
	if (kind < 0.5) {
		const R = H * 0.2, top: [number, number, number] = [0, 0, H];
		for (let s = 0; s < TREE_SIDES; s++) out.push(...ring(R, H * 0.1, s), ...ring(R, H * 0.1, s + 1), ...top);
		return;
	}
	// 広葉樹＝上下を丸めた樽（2026-12-24・ひし形の頂点が尖って見えたため）：下の輪 0.45H・上の輪 0.72H（半径 0.38H／0.36H）、底 0.2H・てっぺん H
	const R = H * 0.38, R2 = H * 0.36, lo: [number, number, number] = [0, 0, H * 0.2], hi: [number, number, number] = [0, 0, H];
	for (let s = 0; s < TREE_SIDES; s++) {
		const a = ring(R, H * 0.45, s), b = ring(R, H * 0.45, s + 1), c = ring(R2, H * 0.72, s), d = ring(R2, H * 0.72, s + 1);
		out.push(...lo, ...b, ...a, ...a, ...b, ...d, ...a, ...d, ...c, ...c, ...d, ...hi);
	}
}

const ROOF = 1.0, WALL = 0.76, MESH_SUN = 0.12;   // buildings.ts と同じ（屋根・壁・南西の光の幅）
/** 木の頂点の印：4 ＋ 足元の引き方（elev：0 elevQ・1 elev1・2 地面のタイル）＋ 種類（0〜3）／4 ＋ 明るさ（0〜1）×0.249。シェーダが 4 以上 7 未満で見分け、種類ごとの緑で塗る */
export const treeShade = (kind: number, bright: number, elev = 0): number => 4 + elev + Math.min(3, Math.max(0, kind)) / 4 + Math.min(1, Math.max(0, bright)) * 0.249;
/** 型（高さ 1・向き 0）の頂点（m・東・北・上）と頂点ごとの明るさ（同じ位置の頂点が持つ面の外向きの法線をならした法線・南西の光・下ほど少し暗い）。
 *  頂点ごと＝面の間で明るさがなめらかにつながり、角が目立たない（Kenji 2026-12-24「描いた木の角を柔らかく見せる方のぼかし」）。前は三角形ごと */
export const TREE_TPL: number[][] = [0, 1].map(k => { const o: number[] = []; treeTris(k, 1, 0, o); return o; });
export const TREE_SH: number[][] = TREE_TPL.map(T => {
	const nv = T.length / 3, key = (v: number): string => `${T[v * 3].toFixed(4)},${T[v * 3 + 1].toFixed(4)},${T[v * 3 + 2].toFixed(4)}`, acc = new Map<string, number[]>();
	for (let v = 0; v + 2 < nv; v += 3) {
		const a = v * 3, ux = T[a + 3] - T[a], uy = T[a + 4] - T[a + 1], uz = T[a + 5] - T[a + 2], wx = T[a + 6] - T[a], wy = T[a + 7] - T[a + 1], wz = T[a + 8] - T[a + 2];
		let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1;
		const cx = T[a] + T[a + 3] + T[a + 6], cy = T[a + 1] + T[a + 4] + T[a + 7], sg = nx * cx + ny * cy < 0 ? -1 : 1;   // 外向き（幹から離れる向き）にそろえる
		nx *= sg / l; ny *= sg / l; nz *= sg / l;
		for (let q = 0; q < 3; q++) { const k = key(v + q); let n = acc.get(k); if (!n) acc.set(k, n = [0, 0, 0]); n[0] += nx; n[1] += ny; n[2] += nz; }
	}
	const o: number[] = [];
	for (let v = 0; v < nv; v++) {
		const n = acc.get(key(v))!, l = Math.hypot(n[0], n[1], n[2]) || 1, nx = n[0] / l, ny = n[1] / l, nz = n[2] / l, hh = Math.hypot(nx, ny);
		const lit = WALL + (ROOF - WALL) * Math.max(0, nz) + (hh > 1e-6 ? MESH_SUN * hh * (-(nx + ny) * Math.SQRT1_2 / hh) : 0);
		o.push(Math.min(1, 0.6 + 0.4 * lit / 1.05 * (0.86 + 0.14 * Math.min(1, T[v * 3 + 2]))));   // 明暗の幅を 4 割に（Kenji 12/24「もっと陰影を抑えたほうがいい」）   // 下ほど少し暗く（木の陰の厚み）
	}
	return o;
});
/** 1 本 8 B の木（BuildingsGeom.trees）を三角形の頂点へ（instance で描けない描き手＝WebGL・CPU で結合する経路の分）。足元＝木の点・陰影は treeShade。trees は外す */
export function expandTrees(g: BuildingsGeom): BuildingsGeom {
	const T = g.trees; if (!T || !g.ctl) return g;
	const n = Math.floor(T.w.length / TREE_WORDS), j = T.j, gf = new Float32Array(T.w.buffer, T.w.byteOffset, T.w.length); let add = 0, gnd = false;
	for (let i = 0; i < n; i++) { add += TREE_TPL[((T.w[i * TREE_WORDS + 1] >> 16) & 3) ? 1 : 0].length / 3; if (gf[i * TREE_WORDS + 2] > 1) gnd = true; }
	const n0 = g.shade.length, pos = new Float32Array((n0 + add) * 3), shade = new Float32Array(n0 + add), anchor = new Float32Array((n0 + add) * 2), base = g.base || gnd ? new Float32Array(n0 + add) : null;
	pos.set(g.pos.subarray(0, n0 * 3)); shade.set(g.shade.subarray(0, n0)); anchor.set(g.anchor.subarray(0, n0 * 2)); if (base && g.base) base.set(g.base.subarray(0, n0));
	let v = n0;
	for (let i = 0; i < n; i++) {
		const q = T.w[i * TREE_WORDS], a = T.w[i * TREE_WORDS + 1], gb = gf[i * TREE_WORDS + 2] > 1 ? gf[i * TREE_WORDS + 2] : 0, ax = (q & 0xffff) / 16384 - 1, ay = (q >>> 16) / 16384 - 1;
		const H = (a & 255) * TREE_H_STEP, rot = ((a >> 8) & 255) / 256 * Math.PI * 2, k = (a >> 16) & 3, tint = ((a >> 18) & 63) / 63, te = (a >> 24) & 3, wd = ((a >>> 26) || 32) / 32;   // 上 6 bit＝横の伸び×32（0＝1）
		const P = TREE_TPL[k ? 1 : 0], S = TREE_SH[k ? 1 : 0], cr = Math.cos(rot) * H * wd, sr = Math.sin(rot) * H * wd;
		for (let t = 0, q3 = 0; t < P.length; t += 3, q3++) {
			const ex = P[t] * cr - P[t + 1] * sr, ny = P[t] * sr + P[t + 1] * cr;
			pos[v * 3] = ax + j[0] * ex + j[1] * ny; pos[v * 3 + 1] = ay + j[2] * ex + j[3] * ny; pos[v * 3 + 2] = P[t + 2] * H * j[4];
			shade[v] = treeShade(k, S[q3] * (0.8 + 0.2 * tint), te); anchor[v * 2] = ax; anchor[v * 2 + 1] = ay; if (base) base[v] = gb; v++;
		}
	}
	const { trees: _t, ...rest } = g;
	return base ? { ...rest, pos, shade, anchor, base } : { ...rest, pos, shade, anchor };
}

/** 届いた時に GPU で 1 回だけ木を三角形に開く計算（renderer.ts の mdUpload）：1 本 8 B（BuildingsGeom.trees・針葉樹が先の nCon 本）→ 建物の Q の頂点（20 B＝[タイルの中の座標 u16×2, 高さ, 陰影, 基準点 u16×2, 焼いた足元（f32・0＝焼いていない）]）。
 *  expandTrees（CPU）と同じ式・同じ型。P＝[頂点の先頭（20 B 単位）, 本の数, 針葉樹の本数, 頂点の数]・J＝[(東 m, 北 m) → タイルの中の座標の差 の 2×2]・Z.x＝m → 高さの単位 */
export function treeExpandWgsl(): string {
	const f = (x: number): string => { const s = (Math.round(x * 1e6) / 1e6).toString(); return s.includes(".") || s.includes("e") ? s : s + ".0"; };
	const arr = TREE_TPL.map((P, k) => {
		const nv = P.length / 3, vs: string[] = [];
		for (let i = 0; i < nv; i++) vs.push(`vec3f(${f(P[i * 3])}, ${f(P[i * 3 + 1])}, ${f(P[i * 3 + 2])})`);
		return `var<private> TREE_P${k}: array<vec3f, ${nv}> = array<vec3f, ${nv}>(${vs.join(", ")});\nvar<private> TREE_S${k}: array<f32, ${TREE_SH[k].length}> = array<f32, ${TREE_SH[k].length}>(${TREE_SH[k].map(f).join(", ")});\n`;
	}).join("");
	const n0 = TREE_TPL[0].length / 3, n1 = TREE_TPL[1].length / 3;
	return `struct TP { p: vec4u, j: vec4f, z: vec4f };
@group(0) @binding(0) var<uniform> P: TP;
@group(0) @binding(1) var<storage, read> W: array<u32>;
@group(0) @binding(2) var<storage, read_write> OUT: array<u32>;
${arr}fn q16(x: f32) -> u32 { return u32(clamp(round((x + 1.0) * 16384.0), 0.0, 65535.0)); }
@compute @workgroup_size(64) fn cs(@builtin(global_invocation_id) gid: vec3u) {
	let i = gid.x + gid.y * 4194240u; if (i >= P.p.w) { return; }
	let nc = P.p.z; var t: u32; var v: u32;
	if (i < nc * ${n0}u) { t = i / ${n0}u; v = i - t * ${n0}u; } else { let k = i - nc * ${n0}u; t = nc + k / ${n1}u; v = k - (t - nc) * ${n1}u; }
	let w0 = W[t * ${TREE_WORDS}u]; let w1 = W[t * ${TREE_WORDS}u + 1u]; let w2 = W[t * ${TREE_WORDS}u + 2u];
	let H = f32(w1 & 0xffu) * ${f(TREE_H_STEP)}; let rot = f32((w1 >> 8u) & 0xffu) * (6.283185307 / 256.0); let kind = (w1 >> 16u) & 3u;
	let tint = f32((w1 >> 18u) & 63u) / 63.0; let te = f32((w1 >> 24u) & 3u); let wq = w1 >> 26u; let wd = f32(select(wq, 32u, wq == 0u)) / 32.0;
	var tp: vec3f; var sb: f32;
	if (kind == 0u) { tp = TREE_P0[min(v, ${n0 - 1}u)]; sb = TREE_S0[min(v, ${n0 - 1}u)]; } else { tp = TREE_P1[min(v, ${n1 - 1}u)]; sb = TREE_S1[min(v, ${n1 - 1}u)]; }
	let cr = cos(rot) * H * wd; let sr = sin(rot) * H * wd;
	let m = vec2f(tp.x * cr - tp.y * sr, tp.x * sr + tp.y * cr);
	let c = vec2f(f32(w0 & 0xffffu), f32(w0 >> 16u)) * (1.0 / 16384.0) - 1.0;
	let u = c + vec2f(P.j.x * m.x + P.j.y * m.y, P.j.z * m.x + P.j.w * m.y);
	let o = (P.p.x + i) * 5u;
	OUT[o] = q16(u.x) | (q16(u.y) << 16u);
	OUT[o + 1u] = bitcast<u32>(tp.z * H * P.z.x);
	OUT[o + 2u] = bitcast<u32>(4.0 + te + f32(kind) * 0.25 + clamp(sb * (0.8 + 0.2 * tint), 0.0, 1.0) * 0.249);   // treeShade と同じ
	OUT[o + 3u] = w0;
	OUT[o + 4u] = select(0u, w2, bitcast<f32>(w2) > 1.0);   // 焼いた足元（標高 m＋HAB_BIAS）＝建物と同じ読み方（a_base）
}
`;
}
/** 1 本 8 B の木を開いた頂点の数（8 角＝針葉樹 24・広葉樹 96） */
export const treeVertCount = (n: number, nCon: number): number => nCon * (TREE_TPL[0].length / 3) + (n - nCon) * (TREE_TPL[1].length / 3);
