// 陰影・段彩の 1 枚の絵づくり（画素の計算だけ・2026-12-03 に hillshade.ts／colorrelief.ts から分けた）。
// DOM にも地図の本体（@ortho-earth/core の入口）にも触れない＝worker（relief-worker.ts）からもそのまま読める。式と値は分ける前と同じ。

/** 色＝[r,g,b,a]（0..1） */
type RGBA = number[];
/** 計算に使う形（hillshadeParams の戻り） */
export interface HillshadeParams {
	exaggeration: number; direction: number; directions: number[]; altitudes: number[];
	shadow: RGBA; highlight: RGBA; shadows: RGBA[]; highlights: RGBA[]; accent: RGBA; method: string;
}
/** shadeTile の材料（h＝タイル本体・hN/hS/hE/hW＝隣・無ければ端を伸ばす） */
export interface ShadeInput { h: ArrayLike<number>; n: number; hN?: ArrayLike<number> | null; hS?: ArrayLike<number> | null; hE?: ArrayLike<number> | null; hW?: ArrayLike<number> | null; z: number; lat0: number; lat1: number; /** 勾配を外から渡す（画素ごとに 東, 北・m/m の並び）＝メルカトルでないタイル（EqualTiles の番地）の陰影。在れば h の差分・緯度の縮みは使わず、z は絵の細かさ（同じ実寸のメルカトルの z）だけに使う */ grad?: ArrayLike<number> | null; p: Partial<HillshadeParams> & Pick<HillshadeParams, "exaggeration" | "accent"> }

const PI = Math.PI;
/** MapLibre の色は事前乗算（CPU の shadeTile と GPU の hillshade-gl で同じ式） */
export const pm = (c: ArrayLike<number>): number[] => [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];

// 1 タイルの陰影（MapLibre の hillshade_prepare＋hillshade fragment を画素で）。h＝タイル本体・N/S/E/W＝隣（無ければ端を伸ばす）。
// n＝タイルの幅（px）・z＝タイルの z・lat0/lat1＝タイルの上端/下端の緯度（度）。戻り＝RGBA（事前乗算なし）
// 隣へはみ出す読み（無ければ端の値）。NaN（無効）は 0 と見る。shadeTile と GPU 版（hillshade-gl.ts の縁付きの高さ）が同じ読みを使う
export function heightAt({ h, n, hN, hS, hE, hW }: Pick<ShadeInput, "h" | "n" | "hN" | "hS" | "hE" | "hW">): (x: number, y: number) => number {
	return (x, y) => {
		let v;
		if (y < 0) v = hN ? hN[(n - 1) * n + Math.max(0, Math.min(n - 1, x))] : h[Math.max(0, Math.min(n - 1, x))];
		else if (y >= n) v = hS ? hS[Math.max(0, Math.min(n - 1, x))] : h[(n - 1) * n + Math.max(0, Math.min(n - 1, x))];
		else if (x < 0) v = hW ? hW[y * n + n - 1] : h[y * n];
		else if (x >= n) v = hE ? hE[y * n] : h[y * n + n - 1];
		else v = h[y * n + x];
		return v === v ? v : 0;
	};
}
export function shadeTile(inp: ShadeInput): Uint8ClampedArray<ArrayBuffer> {
	const { n, z, lat0, lat1, p } = inp;
	const out = new Uint8ClampedArray(n * n * 4);
	const at = heightAt(inp);
	// prepare：deriv＝Sobel×tileSize÷2^(exaggeration＋28.2562−z)（tileSize＝DEM の実寸 n）→ 中間画像（RGBA8）へ deriv/8＋128/255 を 0..1 に詰める＝±4 で頭打ち・1/255 刻み（MapLibre 6.11.2 のまま）
	const ef = z < 2 ? 0.4 : z < 4.5 ? 0.35 : 0.3, ex = z < 15 ? (z - 15) * ef : 0, k0 = n / Math.pow(2, ex + (28.2562 - z)), mid = 128 / 255;
	const pack = (d: number) => Math.round(Math.max(0, Math.min(1, d / 8 + mid)) * 255) / 255;   // 中間画像の 8 ビット
	// 外から渡す勾配（東・北 m/m）→ MapLibre の deriv と同じ目盛り：メルカトルの式を解くと deriv ＝ 勾配 × 2^(−ex)（2^28.2562 ＝ 8 × 赤道の全周 m）・y は南が正。±4 で頭打ちも同じ
	const grad = inp.grad || null, gk = Math.pow(2, -ex), cl4 = (d: number) => Math.max(-4, Math.min(4, d));
	const I = p.exaggeration, method = p.method || "standard";
	const shadows = (p.shadows || [p.shadow]) as RGBA[], highlights = (p.highlights || [p.highlight]) as RGBA[], azs = (p.directions || [p.direction] as number[]).map(d => d * PI / 180), alts = (p.altitudes || [45]).map(d => d * PI / 180);
	const L = Math.max(shadows.length, highlights.length, azs.length, alts.length);
	const S = shadows.map(pm), H = highlights.map(pm), A = pm(p.accent), k = Math.max(0, Math.min(1, I * 2)), S0 = S[0], H0 = H[0];
	const base = 1.875 - I * 1.75, maxV = 0.5 * PI, pb = Math.pow(base, maxV) - 1;
	const lnBase = Math.log(base), az0 = azs[0];
	const aspectOf = (dx: number, dy: number) => dx !== 0 ? Math.atan2(dy, -dx) : PI / 2 * (dy > 0 ? 1 : -1);   // get_aspect
	const shadeOf = (aspect: number, az: number) => Math.abs(((((aspect + az + PI) / PI + 0.5) % 2) + 2) % 2 - 1);   // abs(mod((aspect+azimuth)/PI+0.5, 2)−1)・GLSL の mod は負でも 0..2
	if (grad && method === "standard") return shadeGradStd(grad, n, gk, I, k, lnBase, pb, maxV, az0, S0, H0, A, out);
	const o4 = [0, 0, 0, 0];
	const add = (c: RGBA, w: number) => { o4[0] += c[0] * w; o4[1] += c[1] * w; o4[2] += c[2] * w; o4[3] += c[3] * w; };
	for (let y = 0; y < n; y++) {
		// 緯度の縮み（u_latrange＝タイルの上端と下端の緯度・行ごとに補間）
		const lat = lat0 + (lat1 - lat0) * (y + 0.5) / n, scale = Math.cos(lat * PI / 180);
		for (let x = 0; x < n; x++) {
			let dx: number, dy: number;
			if (grad) { const o = (y * n + x) * 2; dx = cl4(grad[o] * gk); dy = cl4(-grad[o + 1] * gk); }
			else {
				const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1), d = at(x - 1, y), f = at(x + 1, y), g = at(x - 1, y + 1), hh = at(x, y + 1), i = at(x + 1, y + 1);
				// fragment：deriv＝(画素−128/255)×8÷scaleFactor
				dx = (pack(((c + f + f + i) - (a + d + d + g)) * k0) - mid) * 8 / scale; dy = (pack(((g + hh + hh + i) - (a + b + b + c)) * k0) - mid) * 8 / scale;
			}
			o4[0] = o4[1] = o4[2] = o4[3] = 0;
			if (method === "standard") {
				// 三角関数を減らした形（2026-12-07・M1 の実測で陰影が寄り引き 1 往復の CPU の 4 割＝1 枚 33 ms の大半が hypot／atan／pow／sin／cos）：
				//   slope＝atan(t)・t＝0.625×勾配の大きさ。強さ 0.5（MapLibre の既定）は scaled＝slope ＝ sin＝t/√(1+t²)・cos＝1/√(1+t²) で三角関数なし。
				//   他の強さは base^slope を exp で。方位の折り返し（GLSL の mod）は floor で。旧の式と突き合わせて 8 ビットの出力に差なし（強さ 6 通り×方位 3 通り×勾配あり／なし・944 万バイト）
				const t = 0.625 * Math.sqrt(dx * dx + dy * dy);
				let sinS: number, cosS: number;
				if (I === 0.5) { cosS = 1 / Math.sqrt(1 + t * t); sinS = t * cosS; }
				else { const scaled = ((Math.exp(lnBase * Math.atan(t)) - 1) / pb) * maxV; sinS = Math.sin(scaled); cosS = Math.cos(scaled); }
				const accentK = (1 - cosS) * k, sk = sinS * k;
				const u = ((dx !== 0 ? Math.atan2(dy, -dx) : PI / 2 * (dy > 0 ? 1 : -1)) + az0 + PI) / PI + 0.5, shade = Math.abs(u - 2 * Math.floor(u * 0.5) - 1);
				const sa = (S0[3] + (H0[3] - S0[3]) * shade) * sk;
				for (let j = 0; j < 4; j++) o4[j] = A[j] * accentK * (1 - sa) + (S0[j] + (H0[j] - S0[j]) * shade) * sk;
			} else if (method === "igor") {
				dx *= I * 2; dy *= I * 2;
				const aspect = aspectOf(dx, dy), slopeS = Math.atan(Math.hypot(dx, dy)) * 2 / PI;
				const aspS = 1 - Math.abs(((((aspect + azs[0] + PI) / PI + 0.5) % 2) + 2) % 2 - 1);
				add(S[0], slopeS * aspS); add(H[0], slopeS * (1 - aspS));
			} else {   // basic・combined・multidirectional＝光の角度（高度・方位）で cos を取る
				dx *= I * 2; dy *= I * 2;
				const nrm = Math.sqrt(1 + dx * dx + dy * dy);
				if (method === "multidirectional") {
					for (let l = 0; l < L; l++) {
						const az = azs[Math.min(l, azs.length - 1)], alt = alts[Math.min(l, alts.length - 1)];
						const cosAz = -Math.cos(az), sinAz = -Math.sin(az), cosAlt = Math.cos(alt), sinAlt = Math.sin(alt);
						const sh = Math.max(0, Math.min(1, (sinAlt - (dy * cosAz * cosAlt - dx * sinAz * cosAlt)) / nrm));
						if (sh > 0.5) add(H[Math.min(l, H.length - 1)], (2 * sh - 1) / L); else add(S[Math.min(l, S.length - 1)], (1 - 2 * sh) / L);
					}
				} else {
					const az = azs[0] + PI, cosAz = Math.cos(az), sinAz = Math.sin(az), cosAlt = Math.cos(alts[0]), sinAlt = Math.sin(alts[0]);
					const cang0 = (sinAlt - (dy * cosAz * cosAlt - dx * sinAz * cosAlt)) / nrm;
					if (method === "basic") { const sh = Math.max(0, Math.min(1, cang0)); if (sh > 0.5) add(H[0], 2 * sh - 1); else add(S[0], 1 - 2 * sh); }
					else {   // combined
						const cang = Math.max(0, Math.min(PI / 2, Math.acos(Math.max(-1, Math.min(1, cang0))))), sl = Math.atan(Math.hypot(dx, dy));
						add(S[0], cang * sl * 4 / PI / PI); add(H[0], (PI / 2 - cang) * sl * 4 / PI / PI);
					}
				}
			}
			const oa = Math.max(0, Math.min(1, o4[3])), o = (y * n + x) * 4;
			if (oa > 1e-6) { out[o] = o4[0] / oa * 255; out[o + 1] = o4[1] / oa * 255; out[o + 2] = o4[2] / oa * 255; out[o + 3] = oa * 255; }   // 事前乗算を戻す
		}
	}
	return out;
}

// 勾配を外から渡す standard（EqualTiles の陰影＝いつもこれ）の速い形（2026-12-07）。式は上の standard と同じ。違いは 2 つだけ：
// ・坂の分（atan・exp・sin・cos）は、勾配の大きさ t（0〜0.625×4√2）の 4096 段の表から線形補間で引く（誤差 1e-7 未満）
// ・画素ごとの配列（o4）と方法の分岐を外す
// 旧の式との差は 8 ビットで最大 1（丸めの境目だけ）＝見た目は同じ
const T_N = 4096, T_MAX = 0.625 * 4 * Math.SQRT2 * (1 + 1e-9);
function shadeGradStd(grad: ArrayLike<number>, n: number, gk: number, I: number, k: number, lnBase: number, pb: number, maxV: number, az0: number, S0: RGBA, H0: RGBA, A: RGBA, out: Uint8ClampedArray<ArrayBuffer>): Uint8ClampedArray<ArrayBuffer> {
	const AK = new Float64Array(T_N + 2), SK = new Float64Array(T_N + 2);
	for (let i = 0; i <= T_N + 1; i++) {
		const t = i * T_MAX / T_N; let sinS: number, cosS: number;
		if (I === 0.5) { cosS = 1 / Math.sqrt(1 + t * t); sinS = t * cosS; }
		else { const scaled = ((Math.exp(lnBase * Math.atan(t)) - 1) / pb) * maxV; sinS = Math.sin(scaled); cosS = Math.cos(scaled); }
		AK[i] = (1 - cosS) * k; SK[i] = sinS * k;
	}
	const tS = T_N / T_MAX, sA = S0[3], dA = H0[3] - S0[3];
	const s0 = S0[0], s1 = S0[1], s2 = S0[2], d0 = H0[0] - s0, d1 = H0[1] - s1, d2 = H0[2] - s2, a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3];
	for (let p = 0, N = n * n; p < N; p++) {
		let dx = grad[2 * p] * gk, dy = -grad[2 * p + 1] * gk;
		dx = dx < -4 ? -4 : dx > 4 ? 4 : dx; dy = dy < -4 ? -4 : dy > 4 ? 4 : dy;
		const f = 0.625 * Math.sqrt(dx * dx + dy * dy) * tS, i = f | 0, w = f - i;
		const accentK = AK[i] + (AK[i + 1] - AK[i]) * w, sk = SK[i] + (SK[i + 1] - SK[i]) * w;
		const u = ((dx !== 0 ? Math.atan2(dy, -dx) : PI / 2 * (dy > 0 ? 1 : -1)) + az0 + PI) / PI + 0.5, shade = Math.abs(u - 2 * Math.floor(u * 0.5) - 1);
		const sa = (sA + dA * shade) * sk, ak = accentK * (1 - sa);
		const o3 = a3 * ak + sa, oa = o3 < 0 ? 0 : o3 > 1 ? 1 : o3;
		if (oa > 1e-6) { const o = p * 4, m = 255 / oa; out[o] = (a0 * ak + (s0 + d0 * shade) * sk) * m; out[o + 1] = (a1 * ak + (s1 + d1 * shade) * sk) * m; out[o + 2] = (a2 * ak + (s2 + d2 * shade) * sk) * m; out[o + 3] = oa * 255; }
	}
	return out;
}

/** 段の表（reliefRamp の戻り） */
export interface ReliefRamp { elev: Float64Array; rgba: Float32Array; n: number }
// 1 タイルの色（h＝標高の画素・n×n）→ RGBA（事前乗算を戻した 0〜255＝ImageData）。式は reliefAt と同じ（画素ごとに配列を作らない形・ビット同値）
export function reliefTile(h: Float32Array, n: number, R: ReliefRamp) {
	const out = new Uint8ClampedArray(n * n * 4), { elev, rgba, n: m } = R, e0 = elev[0], e1 = elev[m - 1];
	for (let i = 0; i < n * n; i++) {
		const v = h[i];
		if (!(v === v)) continue;   // NaN＝透明
		let r: number, g: number, b: number, a: number;
		if (v <= e0 || v >= e1) { const k = v <= e0 ? 0 : (m - 1) * 4; r = rgba[k]; g = rgba[k + 1]; b = rgba[k + 2]; a = rgba[k + 3]; }
		else {
			let l = 0, rr = m - 1;
			while (rr - l > 1) { const md = (l + rr) >> 1; if (v < elev[md]) rr = md; else l = md; }
			const t = (v - elev[l]) / (elev[rr] - elev[l]), p = l * 4, q = rr * 4;
			r = rgba[p] + (rgba[q] - rgba[p]) * t; g = rgba[p + 1] + (rgba[q + 1] - rgba[p + 1]) * t; b = rgba[p + 2] + (rgba[q + 2] - rgba[p + 2]) * t; a = rgba[p + 3] + (rgba[q + 3] - rgba[p + 3]) * t;
		}
		if (a > 1e-6) { const o = i * 4; out[o] = r / a * 255; out[o + 1] = g / a * 255; out[o + 2] = b / a * 255; out[o + 3] = a * 255; }
	}
	return out;
}
