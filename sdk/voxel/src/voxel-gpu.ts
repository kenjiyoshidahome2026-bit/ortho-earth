// voxel の WebGPU の描き手（同一フレームのオーバーレイ）。@ortho-earth/voxel（第 2 段・2026-10-23）。
// ⚠ 依存ゼロ（実行時の import 文なし・型だけの import は消える）＝voxel-draw.ts が URL で import() し、create() で実体を作る。
// 本体が WebGPU なら host.gpuDevice() の device を共有し、深度は本体の詰めた GPUTexture（api.depth.gpuTexture(device)）をそのまま束ねる（コピー・読み戻しなし）。
// 本体が WebGL2 なら自前の adapter/device を取り、深度は api.depth.gpuTexture(device) が writeTexture で上げた物を読む。
// 描き方＝voxel-gl.ts と同じ数式（箱／殻の裏面＋FS の光線行進・DDA／三線形合成／等値面・断面・シーンの深度で切る）。3D テクスチャ＝r8unorm か rgba8unorm（filterable）。
// 当たり＝番号を r32uint に焼く別パス（scissor で読む画素だけ）→ buffer へ写して mapAsync（非同期＝pick は Promise）。
// cylinder（geo 2・2026-10-26）＝voxel-gl.ts と同じ（凸な箱の殻・入口と出口は円柱と上下の面・局所の半径・角度・高さ・法線は cylM の転置）。
import type { OverlayFrameApi } from "@ortho-earth/globe";
import type { VoxelMessage, VoxelLayerBody, LevelBody, VoxelPickResult, VoxelAltitude, CamState, VoxelApi, PickContext, OverlayHost } from "./voxel-gl.ts";
import type { GeoGrid, Clip } from "./grid.ts";

const BUF = { MAP_READ: 0x01, COPY_SRC: 0x04, COPY_DST: 0x08, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80 } as const;
const TEX = { COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10 } as const;
const STAGE = { VERTEX: 0x1, FRAGMENT: 0x2 } as const;
/** 本体の深度に添う海面の球の光線（ortho-core depthout.ts DepthGlobe と同じ形・依存ゼロなので写す） */
interface SceneGlobe { F: ArrayLike<number>; X: ArrayLike<number>; Y: ArrayLike<number>; E: ArrayLike<number>; c: number }
const R_SPHERE = 6371000, R_ELL = 6378137, D2R = Math.PI / 180, UB_SIZE = 528;
const LIGHT = ((): number[] => { const v = [-0.35, 0.45, 0.82], l = Math.hypot(...v); return v.map(x => x / l); })();

const WGSL = /* wgsl */`
struct Uni {
	mvp: mat4x4f,        // 0
	nrm: mat3x3f,        // 16（列 4 幅）
	gradM: mat3x3f,      // 28
	eye: vec3f, R: f32,          // 40
	dims: vec3f, step: f32,      // 44
	lo: vec3f, thr: f32,         // 48
	hi: vec3f, opacity: f32,     // 52
	o: vec3f, rAx: f32,          // 56
	E: vec3f, gw: f32,           // 60
	N: vec3f, gs: f32,           // 64
	Uu: vec3f, gspanLon: f32,    // 68
	bs: vec4f,                   // 72
	gspanLat: f32, gh0: f32, gh1: f32, ceps: f32,   // 76（ceps＝cylinder の差分の幅 m）
	vp: vec2f, ddim: vec2f,      // 80
	logCoef: f32, eps: f32, aexp: f32, pad2: f32,   // 84（aexp＝volume の一刻みの α の指数＝刻み m ÷ opacityDistance・0＝刻みごと）
	light: vec3f, lit: f32,      // 88（lit＝0 で面の陰を付けない）
	mode: u32, comps: u32, maxSteps: u32, geo: u32,   // 92
	base: u32, occl: u32, depthOn: u32, pad4: u32,    // 96
	cylM: mat3x3f,       // 100（cylinder＝東北上 m → 局所 m）
	cyl: vec4f,          // 112（内外の半径・始めの角度・幅 度）
	sgF: vec3f, sgC: f32,        // 116（海面の球の光線＝本体の depthout.ts sceneGlobeW と同じ式・sgC＝|E|²−1）
	sgX: vec3f, sgOn: f32,       // 120
	sgY: vec3f, pad5: f32,       // 124
	sgE: vec3f, pad6: f32,       // 128
};
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var vol: texture_3d<f32>;
@group(0) @binding(2) var cmap: texture_2d<f32>;
@group(0) @binding(3) var lin: sampler;
@group(0) @binding(4) var dep: texture_2d<f32>;
struct VO { @builtin(position) pos: vec4f, @location(0) p: vec3f }
@vertex fn vs(@location(0) a: vec3f) -> VO {
	var o: VO;
	let p = select(a, a * U.dims, U.geo == 0u);
	o.p = p; o.pos = U.mvp * vec4f(p, 1.0);
	// 殻の裏面は本体の far を越える（全球の殻の向こう側）＝z を [0, w] に収めて far で切らない（深度は書かない・光線は p から）。切ると地球の縁に黒い穴
	if (o.pos.w > 0.0) { o.pos.z = clamp(o.pos.z, 0.0, o.pos.w); }
	return o;
}
fn cellOf(p: vec3f) -> vec3f {
	if (U.geo == 0u) { return p; }
	if (U.geo == 2u) {
		let l = U.cylM * p;
		let a = degrees(atan2(l.y, l.x)) - U.cyl.z;
		let da = a - 360.0 * floor(a / 360.0);
		return vec3f((length(l.xy) - U.cyl.x) / (U.cyl.y - U.cyl.x) * U.dims.x, da / U.cyl.w * U.dims.y, (l.z - U.gh0) / (U.gh1 - U.gh0) * U.dims.z);
	}
	let P = U.o + (U.E * p.x + U.N * p.y + U.Uu * p.z) / U.R;
	var lat = 0.0; var h = 0.0;
	if (U.rAx != 1.0) {   // 楕円体＝unitAt の逆（grid.ts geodeticAt と同じ式・Bowring の一回の式＋高さは鉛直への射影）
		let q = length(P.xz); let z = P.y * U.rAx; let e2 = (1.0 - U.rAx) * (1.0 + U.rAx);
		let b = normalize(vec2f(q, P.y)); let n = normalize(vec2f(q - e2 * b.x * b.x * b.x, z + e2 / U.rAx * b.y * b.y * b.y));
		lat = atan2(n.y, n.x); h = (q * n.x + z * n.y - sqrt(1.0 - e2 * n.y * n.y)) * U.R;
	} else { let r = length(P); lat = asin(clamp(P.y / r, -1.0, 1.0)); h = (r - 1.0) * U.R; }
	let lon = degrees(atan2(P.z, P.x));
	let dl = (lon - U.gw) - 360.0 * floor((lon - U.gw) / 360.0);
	return vec3f(dl / U.gspanLon * U.dims.x, (degrees(lat) - U.gs) / U.gspanLat * U.dims.y, (h - U.gh0) / (U.gh1 - U.gh0) * U.dims.z);
}
fn inRange(c: vec3f) -> bool { return all(c >= U.lo) && all(c < U.hi); }
fn fetchCell(c: vec3i) -> vec4f { return textureLoad(vol, c, 0); }
fn sampleAt(c: vec3f) -> vec4f { return textureSampleLevel(vol, lin, c / U.dims, 0.0); }
fn cmapAt(v: f32) -> vec4f { return textureSampleLevel(cmap, lin, vec2f(v, 0.5), 0.0); }
// セルの値（R8＝0 は空・1〜255 → 0〜1。RGBA＝そのまま・α 0 は空）＝色と solid
fn cellColor(c: vec3i) -> vec4f {
	let s = fetchCell(c);
	if (U.comps == 4u) { return s; }
	let vn = (s.r * 255.0 - 1.0) / 254.0;
	return cmapAt(vn);
}
fn cellSolid(c: vec3i) -> bool {
	let s = fetchCell(c);
	if (U.comps == 4u) { return s.a > 0.0; }
	let vn = (s.r * 255.0 - 1.0) / 254.0;
	return s.r > 0.0 && vn >= U.thr;
}
fn valueAt(c: vec3f) -> f32 {
	let s = sampleAt(c);
	if (U.comps == 4u) { return select(-1.0, s.a, s.a > 0.0); }
	return select(-1.0, (s.r * 255.0 - 1.0) / 254.0, s.r > 0.5 / 255.0);
}
fn cylN(nc: vec3f, p: vec3f) -> vec3f {
	let l = U.cylM * p; let u = select(vec2f(1.0, 0.0), normalize(l.xy), dot(l.xy, l.xy) > 0.0);
	return normalize(transpose(U.cylM) * (nc.x * vec3f(u, 0.0) + nc.y * vec3f(-u.y, u.x, 0.0) + vec3f(0.0, 0.0, nc.z)));
}
fn shade(col: vec4f, ne: vec3f) -> vec4f { let l = mix(1.0, 0.55 + 0.45 * max(0.0, dot(ne, U.light)), U.lit); let a = U.opacity; return vec4f(col.rgb * l * a, a); }
fn cellId(c: vec3i) -> u32 { return U.base + u32(c.x + i32(U.dims.x) * (c.y + i32(U.dims.y) * c.z)); }
// 本体の深度（詰めた 24 bit の対数深度・行は下から＝GL）→ 光線の w（pos＝画素・上から）
fn sceneW(pos: vec2f) -> f32 {
	if (U.depthOn == 0u) { return -1.0; }
	let uv = vec2f(pos.x / U.vp.x, 1.0 - pos.y / U.vp.y);
	let t = vec2i(clamp(uv * U.ddim, vec2f(0.0), U.ddim - 1.0));
	let c = floor(textureLoad(dep, t, 0).rgb * 255.0 + 0.5);
	let s = dot(c, vec3f(65536.0, 256.0, 1.0)) / 16777215.0;
	var ws = -1.0;
	if (s < 1.0) { ws = exp2(2.0 * s / U.logCoef) - 1.0; }
	// 海面の球（深度に書かれない）＝地球を包む箱は地球の向こうを見せない（Cesium と同じ）
	if (U.sgOn > 0.5 && U.sgC > 0.0) {
		let d = U.sgF + U.sgX * (uv.x * 2.0 - 1.0) + U.sgY * (uv.y * 2.0 - 1.0);
		let A = dot(d, d); let b = dot(U.sgE, d); let hh = b * b - A * U.sgC;
		if (hh >= 0.0 && b < 0.0) { let wg = U.sgC / (-b + sqrt(hh)); if (ws < 0.0 || wg < ws) { ws = wg; } }
	}
	return ws;
}
// 楕円体＝高さ一定の面を半軸 (a＋h, b＋h) の楕円体で（真の平行曲面との差は h の 1e-5 ほど）＝y を伸ばして球 1＋h/a に直して解く
fn shellEntryEll(P0: vec3f, Q: vec3f, sb: f32) -> f32 {
	var te = -1e30;
	for (var i = 0; i < 2; i++) {
		let h = select(U.gh0, U.gh1, i == 0) / U.R; let r = 1.0 + h; let k = vec3f(1.0, r / (1.0 + h / U.rAx), 1.0); let p = P0 * k; let q = Q * k;
		let a = dot(q, q); let b = dot(p, q); let d = b * b - a * (dot(p, p) - r * r);
		if (d > 0.0) { let s = select(-b + sqrt(d), -b - sqrt(d), i == 0) / a; if (s <= sb) { te = max(te, s); } }
	}
	return te * U.R;
}
// region の殻（h0〜h1 の球殻）にこの裏面の手前で最後に入った所（m）＝光線の区間をそこから。全球の殻は一つの画素に裏面が二枚
// （地表の手前の下の面と向こうの上の面）重なり、どちらも外から歩くと同じ区間を二度足す（Cesium の Voxel Rendering の地球が濃すぎた）
fn shellEntry(ro: vec3f, rd: vec3f, tb: f32) -> f32 {
	let P0 = U.o + (U.E * ro.x + U.N * ro.y + U.Uu * ro.z) / U.R; let Q = U.E * rd.x + U.N * rd.y + U.Uu * rd.z;
	if (U.rAx != 1.0) { return shellEntryEll(P0, Q, tb / U.R); }
	let b = dot(P0, Q); let pp = dot(P0, P0); let sb = tb / U.R;
	var te = -1e30;
	let r1 = 1.0 + U.gh1 / U.R; let d1 = b * b - (pp - r1 * r1);
	if (d1 > 0.0) { let s = -b - sqrt(d1); if (s <= sb) { te = max(te, s); } }
	let r0 = 1.0 + U.gh0 / U.R; let d0 = b * b - (pp - r0 * r0);
	if (d0 > 0.0) { let s = -b + sqrt(d0); if (s <= sb) { te = max(te, s); } }
	return te * U.R;
}
struct Hit { ok: bool, col: vec4f, id: u32 }
fn march(pos: vec2f, vp: vec3f, pick: bool) -> Hit {
	var h: Hit; h.ok = false; h.col = vec4f(0.0); h.id = 0u;
	let ro = U.eye; let rd = normalize(vp - ro);
	var t0 = 0.0; var t1 = 0.0; var axis0 = -1; var inside = false;
	if (U.geo == 0u) {
		let inv = 1.0 / rd;
		let ta = (U.lo - ro) * inv; let tb = (U.hi - ro) * inv; let tmin = min(ta, tb); let tmax = max(ta, tb);
		t0 = max(max(tmin.x, tmin.y), tmin.z); t1 = min(min(tmax.x, tmax.y), tmax.z);
		axis0 = select(select(2, 1, t0 == tmin.y), 0, t0 == tmin.x);
		inside = t0 < 0.0; t0 = max(t0, 0.0);
	} else if (U.geo == 2u) {
		t1 = length(vp - ro);
		let lp = U.cylM * ro; let ld = U.cylM * rd;
		let a = dot(ld.xy, ld.xy); let b = dot(lp.xy, ld.xy); let c = dot(lp.xy, lp.xy) - U.cyl.y * U.cyl.y;
		var ta = -1e30; var tb = 1e30;
		if (a > 1e-12) { let disc = b * b - a * c; if (disc < 0.0) { return h; } let sq = sqrt(disc); ta = (-b - sq) / a; tb = (-b + sq) / a; }
		else if (c > 0.0) { return h; }
		if (abs(ld.z) > 1e-12) { let za = (U.gh0 - lp.z) / ld.z; let zb = (U.gh1 - lp.z) / ld.z; ta = max(ta, min(za, zb)); tb = min(tb, max(za, zb)); }
		else if (lp.z < U.gh0 || lp.z > U.gh1) { return h; }
		t0 = max(ta, 0.0); t1 = min(t1, tb);
	} else {
		t1 = length(vp - ro);
		let oc = ro - U.bs.xyz; let b = dot(oc, rd); let c = dot(oc, oc) - U.bs.w * U.bs.w; let disc = b * b - c;
		t0 = select(0.0, max(0.0, -b - sqrt(disc)), disc > 0.0);
		t0 = max(t0, shellEntry(ro, rd, t1));
	}
	if (U.occl != 0u) {
		let ws = sceneW(pos);
		if (ws >= 0.0) {
			let w0 = dot(vec4f(ro, 1.0), vec4f(U.mvp[0][3], U.mvp[1][3], U.mvp[2][3], U.mvp[3][3])); let dw = dot(rd, vec3f(U.mvp[0][3], U.mvp[1][3], U.mvp[2][3]));
			if (dw > 1e-12) { t1 = min(t1, (ws - w0) / dw); }
		}
	}
	if (t1 <= t0) { return h; }
	if (U.mode == 0u && U.geo == 0u) {   // box の blocks＝DDA
		let p = ro + rd * (t0 + 1e-4);
		var c = clamp(vec3i(floor(p)), vec3i(floor(U.lo)), vec3i(ceil(U.hi)) - 1);
		let st = vec3i(sign(rd));
		let inv = 1.0 / rd;
		var tMax = (vec3f(c) + vec3f(rd > vec3f(0.0)) - ro) * inv; let tDelta = abs(inv);
		var axis = select(axis0, -1, inside);
		for (var i = 0u; i < 1024u; i++) {
			if (i >= U.maxSteps) { break; }
			if (cellSolid(c)) {
				if (pick) { h.ok = true; h.id = cellId(c); return h; }
				var nc = -rd;
				if (axis == 0) { nc = vec3f(-f32(st.x), 0.0, 0.0); } else if (axis == 1) { nc = vec3f(0.0, -f32(st.y), 0.0); } else if (axis == 2) { nc = vec3f(0.0, 0.0, -f32(st.z)); }
				h.ok = true; h.col = shade(cellColor(c), normalize(U.nrm * nc)); return h;
			}
			if (tMax.x < tMax.y && tMax.x < tMax.z) { if (tMax.x > t1) { break; } c.x += st.x; tMax.x += tDelta.x; axis = 0; }
			else if (tMax.y < tMax.z) { if (tMax.y > t1) { break; } c.y += st.y; tMax.y += tDelta.y; axis = 1; }
			else { if (tMax.z > t1) { break; } c.z += st.z; tMax.z += tDelta.z; axis = 2; }
			if (any(c < vec3i(0)) || any(c >= vec3i(U.dims))) { break; }
		}
		return h;
	}
	let jit = fract(sin(dot(pos, vec2f(12.9898, 78.233))) * 43758.5453);
	var t = t0 + U.step * (0.25 + 0.5 * jit);
	var acc = vec4f(0.0);
	var prevC = vec3i(-1); var prevV = -1.0; var prevT = t0; var havePrev = false;
	for (var i = 0u; i < 4096u; i++) {
		if (i >= U.maxSteps || t >= t1) { break; }
		let p = ro + rd * t; let c = cellOf(p);
		if (inRange(c)) {
			if (U.mode == 0u) {
				let ci = vec3i(floor(c));
				if (cellSolid(ci)) {
					if (pick) { h.ok = true; h.id = cellId(ci); return h; }
					var nc = vec3f(0.0);
					if (havePrev) { let d = ci - prevC; if (d.x != 0) { nc = vec3f(-f32(sign(d.x)), 0.0, 0.0); } else if (d.y != 0) { nc = vec3f(0.0, -f32(sign(d.y)), 0.0); } else if (d.z != 0) { nc = vec3f(0.0, 0.0, -f32(sign(d.z))); } }
					var ne = -rd;
					if (any(nc != vec3f(0.0))) { if (U.geo == 2u) { ne = cylN(nc, p); } else { ne = normalize(U.nrm * nc); } }
					h.ok = true; h.col = shade(cellColor(ci), ne); return h;
				}
				prevC = ci; havePrev = true;
			} else if (U.mode == 1u) {
				let s = sampleAt(c);
				var col = vec4f(0.0); var a = 0.0;
				if (U.comps == 4u) { col = s; a = s.a; }
				else { let vn = (s.r * 255.0 - 1.0) / 254.0; if (s.r > 0.5 / 255.0 && vn >= U.thr) { col = cmapAt(max(vn, 0.0)); a = col.a; } }
				if (a > 0.0) {
					a = 1.0 - pow(1.0 - min(a * U.opacity, 0.999), select(select(1.0, U.step, U.geo == 0u), U.aexp, U.aexp > 0.0));
					acc = vec4f(acc.rgb + (1.0 - acc.a) * col.rgb * a, acc.a + (1.0 - acc.a) * a);
					if (pick) { if (acc.a >= 0.5) { h.ok = true; h.id = cellId(clamp(vec3i(floor(c)), vec3i(0), vec3i(U.dims) - 1)); return h; } }
					else if (acc.a > 0.98) { break; }
				}
			} else {
				let v = valueAt(c);
				if (havePrev && (prevV - U.thr) * (v - U.thr) < 0.0) {
					var a = prevT; var b = t; var va = prevV;
					for (var k = 0u; k < 6u; k++) { let m = 0.5 * (a + b); let vm = valueAt(cellOf(ro + rd * m)); if ((vm - U.thr) * (va - U.thr) < 0.0) { b = m; } else { a = m; va = vm; } }
					let ch = cellOf(ro + rd * b);
					if (pick) { h.ok = true; h.id = cellId(clamp(vec3i(floor(ch)), vec3i(0), vec3i(U.dims) - 1)); return h; }
					var ne: vec3f;
					if (U.geo == 2u) {   // cylinder＝東北上 m で差分
						let ph = ro + rd * b; let e = U.ceps;
						ne = vec3f(valueAt(cellOf(ph + vec3f(e, 0.0, 0.0))) - valueAt(cellOf(ph - vec3f(e, 0.0, 0.0))), valueAt(cellOf(ph + vec3f(0.0, e, 0.0))) - valueAt(cellOf(ph - vec3f(0.0, e, 0.0))), valueAt(cellOf(ph + vec3f(0.0, 0.0, e))) - valueAt(cellOf(ph - vec3f(0.0, 0.0, e))));
					} else {
						let g = vec3f(valueAt(ch + vec3f(0.5, 0.0, 0.0)) - valueAt(ch - vec3f(0.5, 0.0, 0.0)), valueAt(ch + vec3f(0.0, 0.5, 0.0)) - valueAt(ch - vec3f(0.0, 0.5, 0.0)), valueAt(ch + vec3f(0.0, 0.0, 0.5)) - valueAt(ch - vec3f(0.0, 0.0, 0.5)));
						ne = U.gradM * g;
					}
					ne = select(-rd, normalize(ne), dot(ne, ne) > 1e-12);
					if (dot(ne, select(U.nrm * rd, rd, U.geo == 2u)) > 0.0) { ne = -ne; }
					let col = select(cmapAt(U.thr), sampleAt(ch), U.comps == 4u);
					h.ok = true; h.col = shade(col, ne); return h;
				}
				prevV = v; prevT = t; havePrev = true;
			}
		} else { havePrev = false; }
		t += U.step;
	}
	if (U.mode == 1u && !pick && acc.a >= 1.0 / 255.0) { h.ok = true; h.col = acc; }
	return h;
}
@fragment fn fs(v: VO) -> @location(0) vec4f { let h = march(v.pos.xy, v.p, false); if (!h.ok) { discard; } return h.col; }
@fragment fn fsPick(v: VO) -> @location(0) u32 { let h = march(v.pos.xy, v.p, true); if (!h.ok) { discard; } return h.id; }`;

interface Layer {
	q: string; shape: "box" | "region" | "cylinder"; dims: [number, number, number]; comps: 1 | 4; n: number; anchor: [number, number, number]; alt: VoxelAltitude; A: Float64Array; Ainv: Float64Array; radius: number;
	mode: 0 | 1 | 2; thr: number; step: number; opacity: number; alen: number; occl: boolean; lit: boolean; clip: Clip | null; properties: Record<string, unknown> | null; range: [number, number];
	tex: GPUTexture; cmap: GPUTexture; vb: GPUBuffer; nVerts: number; ub: GPUBuffer; bg: GPUBindGroup | null; bgDep: GPUTexture | null;
	on: boolean; base: number; dist: number; nrm: Float32Array; gradM: Float32Array; geo: GeoGrid | null;
	layer: string | null; off: [number, number, number] | null; own: [number, number, number, number, number, number] | null; full: [number, number, number] | null; vmax: number;
	/** 見せているこま・段（voxel-gl.ts と同じ）＝GPU には描く段の見せるこまの一枚だけ */ frame: number; lv: number; s: number; levels: Lvl[]; cell: number; fullFine: [number, number, number];
}
interface Lvl {
	s: number; dims: [number, number, number]; off: [number, number, number] | null; own: [number, number, number, number, number, number] | null; anchor: [number, number, number]; A: Float64Array; Ainv: Float64Array; radius: number;
	nrm: Float32Array; gradM: Float32Array; geo: GeoGrid | null; vb: GPUBuffer; nVerts: number; frames: Uint8Array[]; tex: GPUTexture | null; up: number; bytes: number;
}
export interface VoxelGpuModule {
	init(canvas: OffscreenCanvas, opts: { depth?: boolean }, host: OverlayHost | null): Promise<void>;
	message(d: VoxelMessage): void;
	frame(cam: unknown, s: CamState, size: { w: number; h: number }, api: VoxelApi): boolean;
	pick(x: number, y: number, r: number, ctx: PickContext | null | undefined): Promise<VoxelPickResult | null>;
	destroy(): void;
	readonly shared: boolean;
}
export interface EnuBasis { E: number[]; N: number[]; U: number[]; u: number[] }
const unit = (lon: number, lat: number, rAx: number): number[] => { const a = lon * D2R; let b = lat * D2R; if (rAx !== 1) b = Math.atan(rAx * Math.tan(b)); const cb = Math.cos(b); return [cb * Math.cos(a), Math.sin(b), cb * Math.sin(a)]; };
export function enuBasis(lon: number, lat: number, rAx = 1): EnuBasis {
	const u = unit(lon, lat, rAx), cl = Math.hypot(u[0], u[2]), k = 1 / (rAx === 1 ? R_SPHERE : R_ELL);
	const E = cl < 1e-12 ? [1, 0, 0] : [-u[2] / cl, 0, u[0] / cl], N = [E[1] * u[2] - E[2] * u[1], E[2] * u[0] - E[0] * u[2], E[0] * u[1] - E[1] * u[0]];
	if (rAx !== 1) {   // 楕円体＝世界は S·β（S＝diag(1, b/a, 1)）＝測地の北と鉛直を S⁻¹ で写す（core の ellNormal3D と同じ）。β 空間の動径 u を鉛直に使うと高さの 0.33% だけ赤道側へずれる（北緯 35°・226 m で 0.75 m・2026-12-23）
		const a = lon * D2R, f = lat * D2R, cf = Math.cos(f), sf = Math.sin(f), ca = Math.cos(a), sa = Math.sin(a);
		return { E: [-sa * k, 0, ca * k], N: [-sf * ca * k, cf / rAx * k, -sf * sa * k], U: [cf * ca * k, sf / rAx * k, cf * sa * k], u };
	}
	return { E: E.map(v => v * k), N: N.map(v => v * k), U: u.map(v => v * k), u };
}
/** 錨の位置（単位球）＝地形の持ち上げ lift（半径の割合）＋高さ alt（m）。球＝動径の倍率・楕円体＝鉛直 B.U に沿って */
export function anchorPos(B: EnuBasis, lift: number, alt: number, rAx = 1): number[] {
	if (rAx !== 1) { const up = lift * R_ELL + alt; return [B.u[0] + B.U[0] * up, B.u[1] + B.U[1] * up, B.u[2] + B.U[2] * up]; }
	const r = 1 + lift + alt * (1 / R_SPHERE); return [B.u[0] * r, B.u[1] * r, B.u[2] * r];
}
/** 単位球の差 d → 東北上 m（基底の逆）。楕円体の基底は β 空間で直交しない＝内積の y に S² の重み（球は 1） */
export function enuOf(B: EnuBasis, d: ArrayLike<number>, rAx = 1): number[] {
	const R = rAx === 1 ? R_SPHERE : R_ELL, w = rAx * rAx;   // 列は 1/R 倍の単位ベクトル＝内積 ×R で単位球の長さ・×R で m
	return [B.E, B.N, B.U].map(c => (d[0] * c[0] + d[1] * w * c[1] + d[2] * c[2]) * R * R);
}
function inv3(m: ArrayLike<number>): Float64Array {
	const [a, b, c, d, e, f, g, h, i] = Array.from(m, Number);
	const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C, k = 1 / det;
	return Float64Array.from([A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k]);
}
const BOX = ((): Float32Array => {
	const f = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]];
	const v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
	const out: number[] = [];
	for (const [a, b, c, d] of f) for (const i of [a, c, b, a, d, c]) out.push(...v[i]);
	return new Float32Array(out);
})();
const stepsOf = (L: Layer): { step: number; maxSteps: number } => {
	if (L.geo) { const cm = Math.min(...L.geo.cellM), step = (L.mode === 0 ? Math.min(L.step, 0.25) : L.step) * cm; return { step, maxSteps: Math.min(4096, Math.ceil(2 * L.geo.bs[3] / step) + 2) }; }
	if (L.mode === 0) return { step: L.step, maxSteps: L.dims[0] + L.dims[1] + L.dims[2] + 2 };
	return { step: L.step, maxSteps: Math.min(4096, Math.ceil(Math.hypot(L.dims[0], L.dims[1], L.dims[2]) / L.step) + 2) };
};
/** volume の一刻みの α の指数（刻みの長さ m ÷ opacityDistance・0＝刻みごとの α）。box の刻みはセル＝セルの大きさ（A の列の長さの相乗平均）で m に */
const aexpOf = (L: { alen: number; geo: GeoGrid | null; A: ArrayLike<number> }, step: number): number => !(L.alen > 0) ? 0 : (L.geo ? step : step * Math.cbrt(Math.hypot(L.A[0], L.A[3], L.A[6]) * Math.hypot(L.A[1], L.A[4], L.A[7]) * Math.hypot(L.A[2], L.A[5], L.A[8]))) / L.alen;
const align256 = (v: number): number => Math.ceil(v / 256) * 256;
// ブリック（第 5 段）＝voxel-gl.ts の drawBounds／isEmpty／centerDist／pickedCell と同じ（依存ゼロ＝写し）
type BrickLike = { dims: [number, number, number]; clip: Clip | null; off: [number, number, number] | null; own: [number, number, number, number, number, number] | null; full: [number, number, number] | null; s?: number };
function drawBounds(L: BrickLike): { lo: number[]; hi: number[] } | null {
	const s = L.s ?? 1, dims = L.full && L.off && L.own ? [L.full[0] / s, L.full[1] / s, L.full[2] / s] : L.dims, c = { lo: [0, 1, 2].map(i => (L.clip ? L.clip[i * 2] : 0) * dims[i]), hi: [0, 1, 2].map(i => (L.clip ? L.clip[i * 2 + 1] : 1) * dims[i]) };
	if (!L.full || !L.off || !L.own) return c;
	const lo = [0, 1, 2].map(i => Math.max(L.own![i], c.lo[i] - L.off![i])), hi = [0, 1, 2].map(i => Math.min(L.own![3 + i], c.hi[i] - L.off![i]));
	return lo.every((v, i) => v < hi[i]) ? { lo, hi } : null;
}
const isEmpty = (L: { vmax: number; thr: number; comps: 1 | 4 }): boolean => L.vmax === 0 || (L.comps === 1 && (L.vmax - 1) / 254 < L.thr);
function centerDist(L: { dims: [number, number, number]; A: ArrayLike<number>; off: [number, number, number] | null; geo: GeoGrid | null }, enu: number[]): number {
	let c: number[];
	if (L.geo) c = [L.geo.bs[0], L.geo.bs[1], L.geo.bs[2]];
	else { const o = L.off ?? [0, 0, 0], m = [0, 1, 2].map(i => o[i] + L.dims[i] / 2), A = L.A; c = [0, 1, 2].map(r => A[r * 3] * m[0] + A[r * 3 + 1] * m[1] + A[r * 3 + 2] * m[2]); }
	return Math.hypot(enu[0] - c[0], enu[1] - c[1], enu[2] - c[2]);
}
function pickedCell(q: string, L: { layer: string | null; dims: [number, number, number]; off: [number, number, number] | null; full: [number, number, number] | null; s?: number }, index: number): { layer: string; index: number; cell: [number, number, number] } {
	const [nx, ny] = L.dims, i = index % nx, j = Math.floor(index / nx) % ny, k = Math.floor(index / (nx * ny));
	if (!L.off || !L.full) return { layer: L.layer ?? q, index, cell: [i, j, k] };
	const s = L.s ?? 1, f = (v: number, a: number): number => s === 1 ? v : Math.min(L.full![a] - 1, Math.floor((v + 0.5) * s));
	const cell: [number, number, number] = [f(i + L.off[0], 0), f(j + L.off[1], 1), f(k + L.off[2], 2)];
	return { layer: L.layer ?? q, index: cell[0] + L.full[0] * (cell[1] + L.full[1] * cell[2]), cell };
}
const cellOf = (A: ArrayLike<number>, geo: GeoGrid | null): number => geo ? Math.min(...geo.cellM) : Math.min(...[0, 1, 2].map(c => Math.hypot(A[c], A[3 + c], A[6 + c])));
function planLevels(items: ReadonlyArray<{ dist: number; cell: number; bytes: readonly number[] }>, budget: number): number[] {   // voxel-gl.ts planLevels の写し
	if (!items.length) return [];
	const g = items.map(it => Math.log2(Math.max(1e-9, it.dist) / Math.max(1e-9, it.cell)));
	const at = (x: number): number[] => items.map((it, i) => Math.min(it.bytes.length - 1, Math.max(0, Math.floor(x + g[i]))));
	const total = (lv: number[]): number => lv.reduce((a, l, i) => a + items[i].bytes[l], 0);
	let lo = -Math.max(...g) - 1, hi = -Math.min(...g) + 9;
	const fine = at(lo); if (total(fine) <= budget) return fine;
	const coarse = at(hi); if (total(coarse) > budget) return coarse;
	for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (total(at(m)) <= budget) hi = m; else lo = m; }
	return at(hi);
}

export function create(): VoxelGpuModule {
	let device: GPUDevice | null = null, ctx: GPUCanvasContext | null = null, host: OverlayHost | null = null, format: GPUTextureFormat = "rgba8unorm";
	let shared = false, wantDepth = false, dead = false, budget = Infinity;
	let drawPipe: GPURenderPipeline | null = null, pickPipe: GPURenderPipeline | null = null, layout: GPUBindGroupLayout | null = null, sampler: GPUSampler | null = null, dummyDep: GPUTexture | null = null, boxVb: GPUBuffer | null = null;
	let pickTex: GPUTexture | null = null, pickW = 0, pickH = 0;
	const layers = new Map<string, Layer>(), probes: unknown[] = [];
	const uData = new ArrayBuffer(UB_SIZE), uF = new Float32Array(uData), uU = new Uint32Array(uData);
	const mvpL = new Float64Array(16), mvpC = new Float64Array(16), eyeC = [0, 0, 0], geoU = { o: [0, 0, 0], E: [0, 0, 0], N: [0, 0, 0], U: [0, 0, 0], R: 0, rAx: 1 };

	const mkBuf = (data: ArrayBufferView, usage: number, label: string): GPUBuffer => {
		const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
		const b = device!.createBuffer({ label, size, usage, mappedAtCreation: true });
		new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); b.unmap();
		return b;
	};
	async function compile(code: string, label: string): Promise<GPUShaderModule> {
		const m = device!.createShaderModule({ code, label });
		const info = await m.getCompilationInfo();
		const bad = (info.messages || []).filter(x => x.type === "error").map(x => `${x.lineNum}:${x.linePos} ${x.message}`);
		if (bad.length) throw new Error(`voxel WGSL ${label}: ${bad.join("; ")}`);
		return m;
	}
	async function init(canvas: OffscreenCanvas, opts: { depth?: boolean } = {}, h: OverlayHost | null = null): Promise<void> {
		host = h;
		const gpu = (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu;
		if (!gpu) throw new Error("WebGPU is not available (navigator.gpu)");
		const sharedDev = h?.gpuDevice?.() ?? null;
		if (sharedDev) { device = sharedDev; shared = true; }
		else { const ad = await gpu.requestAdapter({ powerPreference: "high-performance" }); if (!ad) throw new Error("WebGPU adapter unavailable"); device = await ad.requestDevice(); }
		if (dead) return;
		wantDepth = opts.depth !== false;
		format = gpu.getPreferredCanvasFormat();
		layout = device.createBindGroupLayout({ label: "voxel", entries: [
			{ binding: 0, visibility: STAGE.VERTEX | STAGE.FRAGMENT, buffer: { type: "uniform" } },
			{ binding: 1, visibility: STAGE.FRAGMENT, texture: { sampleType: "float", viewDimension: "3d" } },
			{ binding: 2, visibility: STAGE.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
			{ binding: 3, visibility: STAGE.FRAGMENT, sampler: { type: "filtering" } },
			{ binding: 4, visibility: STAGE.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } }] });
		const m = await compile(WGSL, "voxel");
		if (dead) return;
		const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
		const blend: GPUBlendState = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } };
		const vertex: GPUVertexState = { module: m, entryPoint: "vs", buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] };
		const primitive: GPUPrimitiveState = { topology: "triangle-list", cullMode: "front", frontFace: "ccw" };
		[drawPipe, pickPipe] = await Promise.all([
			device.createRenderPipelineAsync({ label: "voxel-draw", layout: pl, vertex, fragment: { module: m, entryPoint: "fs", targets: [{ format, blend }] }, primitive }),
			device.createRenderPipelineAsync({ label: "voxel-pick", layout: pl, vertex, fragment: { module: m, entryPoint: "fsPick", targets: [{ format: "r32uint" }] }, primitive }),
		]);
		if (dead) return;
		sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
		dummyDep = device.createTexture({ label: "voxel-dep0", size: [1, 1], format: "rgba8unorm", usage: TEX.TEXTURE_BINDING | TEX.COPY_DST });
		boxVb = mkBuf(BOX, BUF.VERTEX, "voxel-box");
		const c = canvas.getContext("webgpu" as "2d") as unknown as GPUCanvasContext | null;
		if (!c) throw new Error("webgpu canvas context unavailable");
		c.configure({ device, format, alphaMode: "premultiplied", usage: TEX.RENDER_ATTACHMENT | TEX.COPY_SRC });
		ctx = c;
	}
	const upCmap = (t: GPUTexture, cmap: Uint8Array): void => { device!.queue.writeTexture({ texture: t }, cmap, { bytesPerRow: 1024 }, [256, 1]); };
	function mkLvl(b: LevelBody, q: string, region: boolean, single: boolean, comps: 1 | 4): Lvl {
		const [nx, ny, nz] = b.dims, max3d = device!.limits.maxTextureDimension3D || 256;
		if (nx > max3d || ny > max3d || nz > max3d) throw new Error(`voxel: dims ${b.dims.join("×")} exceed maxTextureDimension3D ${max3d}`);
		const A = Float64Array.from(b.A as ArrayLike<number>), Ainv = inv3(A), nrm = new Float32Array(9), gradM = new Float32Array(9);
		for (let c = 0; c < 3; c++) { const l = Math.hypot(A[c], A[3 + c], A[6 + c]) || 1; nrm[c * 3] = A[c] / l; nrm[c * 3 + 1] = A[3 + c] / l; nrm[c * 3 + 2] = A[6 + c] / l; }
		for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) gradM[c * 3 + r] = Ainv[c * 3 + r];
		const geo = region ? b.geo ?? null : null;
		const vb = geo ? mkBuf(geo.shell, BUF.VERTEX, `voxel-shell-${q}@${b.s}`) : boxVb!, nVerts = geo ? geo.shell.length / 3 : 36;
		return { s: b.s, dims: [nx, ny, nz], off: single ? null : b.off, own: single ? null : b.own, anchor: b.anchor, A, Ainv, radius: b.radius || 0, nrm, gradM, geo, vb, nVerts, frames: b.frames?.length ? b.frames : [b.tex], tex: null, up: -1, bytes: nx * ny * nz * comps };
	}
	function useLevel(L: Layer, i: number): void {
		const V = L.levels[i]; L.lv = i; L.s = V.s;
		L.dims = V.dims; L.off = V.off; L.own = V.own; L.anchor = V.anchor; L.A = V.A; L.Ainv = V.Ainv; L.radius = V.radius; L.nrm = V.nrm; L.gradM = V.gradM; L.geo = V.geo; L.vb = V.vb; L.nVerts = V.nVerts;
		L.full = V.off ? L.fullFine : null;
	}
	/** いまの段の見せるこまを GPU に（無ければ作る・こまが違えば上げ直す）。tex が変われば bind group を作り直す */
	function ensure(L: Layer): void {
		const V = L.levels[L.lv], f = Math.min(V.frames.length - 1, Math.max(0, L.frame)), [nx, ny, nz] = V.dims;
		if (!V.tex) V.tex = device!.createTexture({ label: `voxel-${L.q}@${V.s}`, size: [nx, ny, nz], dimension: "3d", format: L.comps === 4 ? "rgba8unorm" : "r8unorm", usage: TEX.TEXTURE_BINDING | TEX.COPY_DST });
		if (V.up !== f) { device!.queue.writeTexture({ texture: V.tex }, V.frames[f], { bytesPerRow: nx * L.comps, rowsPerImage: ny }, [nx, ny, nz]); V.up = f; }
		if (L.tex !== V.tex) { L.tex = V.tex; L.bg = null; }
	}
	const freeTex = (V: Lvl): void => { if (V.tex) { V.tex.destroy(); V.tex = null; V.up = -1; } };
	function build(d: VoxelLayerBody, q: string): Layer {
		const region = d.shape !== "box", single = !d.off;   // region・cylinder＝殻（geo）
		const levels = [mkLvl({ s: 1, off: d.off ?? [0, 0, 0], own: d.own ?? [0, 0, 0, ...d.dims], dims: d.dims, tex: d.tex, frames: d.frames ?? null, vmax: d.vmax ?? 255, anchor: d.anchor, A: d.A as Float64Array, radius: d.radius, geo: d.geo ?? null }, q, region, single, d.comps), ...(d.lods ?? []).map(b => mkLvl(b, q, region, false, d.comps))];
		const cmap = device!.createTexture({ label: `voxel-cmap-${q}`, size: [256, 1], format: "rgba8unorm", usage: TEX.TEXTURE_BINDING | TEX.COPY_DST });
		upCmap(cmap, d.cmap);
		const ub = device!.createBuffer({ label: `voxel-u-${q}`, size: UB_SIZE, usage: BUF.UNIFORM | BUF.COPY_DST });
		const V = levels[0], fullFine = d.full ?? d.dims;
		const L: Layer = { q, shape: d.shape, dims: V.dims, comps: d.comps, n: V.dims[0] * V.dims[1] * V.dims[2], anchor: V.anchor, alt: d.alt || "relative", A: V.A, Ainv: V.Ainv, radius: V.radius, mode: d.mode, thr: d.thr || 0, step: d.step || 0.5, opacity: d.opacity ?? 1, alen: d.opacityDistance ?? 0, occl: d.depthTest !== false, lit: d.lighting !== false, clip: d.clip ?? null, properties: d.properties ?? null, range: d.range,
			tex: null as unknown as GPUTexture, cmap, vb: V.vb, nVerts: V.nVerts, ub, bg: null, bgDep: null, on: d.on !== false, base: 0, dist: 0, nrm: V.nrm, gradM: V.gradM, geo: V.geo, layer: d.layer ?? null, off: V.off, own: V.own, full: d.full ?? null, vmax: d.vmax ?? 255,
			frame: Math.max(0, d.frame ?? 0), lv: 0, s: 1, levels, cell: cellOf(V.A, V.geo), fullFine: [fullFine[0], fullFine[1], fullFine[2]] };
		useLevel(L, 0);
		return L;
	}
	const drop = (L: Layer | undefined): void => { if (!L) return; for (const V of L.levels) { freeTex(V); if (V.vb !== boxVb) V.vb.destroy(); } L.cmap.destroy(); L.ub.destroy(); };
	/** 描く層の段を決めてテクスチャを揃え、予算を越えれば描かない層のテクスチャを捨てる（voxel-gl.ts settle と同じ） */
	function settle(vis: Layer[]): void {
		const lv = planLevels(vis.map(L => ({ dist: L.dist, cell: L.cell, bytes: L.levels.map(V => V.bytes) })), budget);
		vis.forEach((L, i) => { if (L.lv !== lv[i]) useLevel(L, lv[i]); L.levels.forEach((V, k) => { if (k !== L.lv) freeTex(V); }); ensure(L); });
		let used = 0; for (const L of layers.values()) for (const V of L.levels) if (V.tex) used += V.bytes;
		if (used <= budget) return;
		const on = new Set(vis);
		for (const L of layers.values()) { if (on.has(L)) continue; for (const V of L.levels) if (V.tex) { used -= V.bytes; freeTex(V); } if (L.tex && !L.levels.some(V => V.tex === L.tex)) { L.tex = null as unknown as GPUTexture; L.bg = null; } if (used <= budget) return; }
	}
	function rebase(): void { let b = 1; for (const L of layers.values()) { L.base = b; b += L.n; } }
	function message(d: VoxelMessage): void {
		if (d.type === "probe") { probes.push(d.id); host?.requestDraw?.(); return; }
		if (d.type === "budget") { budget = d.bytes > 0 ? d.bytes : Infinity; host?.requestDraw?.(); return; }
		if (!device) return;
		if (d.type === "layer") {
			drop(layers.get(d.q)); layers.delete(d.q);
			try { layers.set(d.q, build(d, d.q)); } catch (e) { host?.post?.({ type: "error", q: d.q, error: String((e as { message?: string } | null)?.message || e) }); }
			rebase(); host?.requestDraw?.();
		}
		else if (d.type === "style") {
			const L = layers.get(d.q); if (!L) return;
			if (d.frame != null) L.frame = Math.max(0, d.frame);   // 次に描く時に上げ直す（ensure）
			if (d.mode != null) L.mode = d.mode; if (d.thr != null) L.thr = d.thr; if (d.step != null) L.step = d.step; if (d.opacity != null) L.opacity = d.opacity; if (d.opacityDistance != null) L.alen = d.opacityDistance;
			if (d.clip !== undefined) L.clip = d.clip ?? null; if (d.depthTest != null) L.occl = d.depthTest; if (d.lighting != null) L.lit = d.lighting; if (d.properties !== undefined) L.properties = d.properties ?? null;
			if (d.cmap) upCmap(L.cmap, d.cmap);
			host?.requestDraw?.();
		}
		else if (d.type === "remove") { drop(layers.get(d.q)); layers.delete(d.q); rebase(); host?.requestDraw?.(); }
		else if (d.type === "vis") { const L = layers.get(d.q); if (L) L.on = !!d.on; host?.requestDraw?.(); }
		else if (d.type === "clear") { layers.forEach(drop); layers.clear(); rebase(); host?.requestDraw?.(); }
	}
	function place(L: Layer, s: CamState, api: VoxelApi | null | undefined): boolean {
		const rAx = api?.rAx || 1, [lon, lat, alt] = L.anchor, B = enuBasis(lon, lat, rAx), R = rAx === 1 ? R_SPHERE : R_ELL, k = 1 / R;
		const ls = L.alt !== "absolute" ? (api?.liftScale || 0) : 0;
		const o = anchorPos(B, ls > 0 ? (api!.elevM(lon, lat) || 0) * ls : 0, alt || 0, rAx), M = s.mvp, cols = [B.E, B.N, B.U];
		for (let j = 0; j < 3; j++) for (let row = 0; row < 4; row++) mvpL[j * 4 + row] = M[row] * cols[j][0] + M[4 + row] * cols[j][1] + M[8 + row] * cols[j][2];
		for (let row = 0; row < 4; row++) mvpL[12 + row] = M[row] * o[0] + M[4 + row] * o[1] + M[8 + row] * o[2] + M[12 + row];
		const E = s.eye;
		if (!E) return false;
		const d = [E[0] - o[0], E[1] - o[1], E[2] - o[2]], enu = enuOf(B, d, rAx);
		if (L.geo) {
			for (let i = 0; i < 16; i++) mvpC[i] = mvpL[i];
			for (let i = 0; i < 3; i++) { eyeC[i] = enu[i]; geoU.o[i] = o[i]; geoU.E[i] = cols[0][i] * R; geoU.N[i] = cols[1][i] * R; geoU.U[i] = cols[2][i] * R; }
			geoU.R = R; geoU.rAx = rAx;
		} else {
			const A = L.A;
			for (let c = 0; c < 3; c++) for (let row = 0; row < 4; row++) mvpC[c * 4 + row] = mvpL[row] * A[c] + mvpL[4 + row] * A[3 + c] + mvpL[8 + row] * A[6 + c];
			for (let row = 0; row < 4; row++) mvpC[12 + row] = mvpL[12 + row];
			const Ai = L.Ainv, off = L.off;
			for (let i = 0; i < 3; i++) eyeC[i] = Ai[i * 3] * enu[0] + Ai[i * 3 + 1] * enu[1] + Ai[i * 3 + 2] * enu[2];
			if (off) for (let row = 0; row < 4; row++) mvpC[12 + row] += mvpC[row] * off[0] + mvpC[4 + row] * off[1] + mvpC[8 + row] * off[2];   // ブリック＝セルを off だけずらす（A·off）
			if (off) for (let i = 0; i < 3; i++) eyeC[i] -= off[i];
		}
		L.dist = centerDist(L, enu);
		const rr = L.radius * k;
		const behind = o[0] * d[0] + o[1] * d[1] + o[2] * d[2] < -rr * Math.hypot(...o) - 1e-9;
		return !behind;
	}
	function writeU(L: Layer, w: number, h: number, dep: { tex: GPUTexture; w: number; h: number; logCoef: number; globe?: SceneGlobe | null } | null, pick: boolean): void {
		const { step, maxSteps } = stepsOf(L);
		for (let i = 0; i < 16; i++) uF[i] = mvpC[i];
		for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) { uF[16 + c * 4 + r] = L.nrm[c * 3 + r]; uF[28 + c * 4 + r] = L.gradM[c * 3 + r]; }
		uF[40] = eyeC[0]; uF[41] = eyeC[1]; uF[42] = eyeC[2]; uF[43] = geoU.R;
		uF[44] = L.dims[0]; uF[45] = L.dims[1]; uF[46] = L.dims[2]; uF[47] = step;
		const bnd = drawBounds(L)!;
		for (let i = 0; i < 3; i++) { uF[48 + i] = bnd.lo[i]; uF[52 + i] = bnd.hi[i]; }
		uF[51] = L.thr; uF[55] = L.opacity;
		for (let i = 0; i < 3; i++) { uF[56 + i] = geoU.o[i]; uF[60 + i] = geoU.E[i]; uF[64 + i] = geoU.N[i]; uF[68 + i] = geoU.U[i]; }
		uF[59] = geoU.rAx; uF[63] = L.geo?.west ?? 0; uF[67] = L.geo?.south ?? 0; uF[71] = L.geo?.spanLon ?? 1;
		const bs = L.geo?.bs ?? [0, 0, 0, 0]; uF[72] = bs[0]; uF[73] = bs[1]; uF[74] = bs[2]; uF[75] = bs[3];
		uF[76] = L.geo?.spanLat ?? 1; uF[77] = L.geo?.h0 ?? 0; uF[78] = L.geo?.h1 ?? 1;
		const cy = L.geo?.cyl;
		if (cy) { uF[79] = 0.5 * Math.min(...L.geo!.cellM); for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) uF[100 + c * 4 + r] = cy.inv[r * 3 + c]; uF[112] = cy.r0; uF[113] = cy.r1; uF[114] = cy.a0; uF[115] = cy.span; }
		uF[80] = w; uF[81] = h; uF[82] = dep ? dep.w : 1; uF[83] = dep ? dep.h : 1;
		uF[84] = dep ? dep.logCoef : 1; uF[85] = 2e-6; uF[86] = aexpOf(L, step);
		uF[88] = LIGHT[0]; uF[89] = LIGHT[1]; uF[90] = LIGHT[2]; uF[91] = L.lit ? 1 : 0;
		uU[92] = L.mode; uU[93] = L.comps; uU[94] = maxSteps; uU[95] = L.geo ? (L.geo.cyl ? 2 : 1) : 0;
		uU[96] = L.base; uU[97] = L.occl ? 1 : 0; uU[98] = dep && !pick ? 1 : 0;
		const g = dep?.globe;   // 海面の球の光線（本体の depthout.ts sceneGlobeW と同じ）
		uF[123] = g ? 1 : 0;
		if (g) for (let i = 0; i < 3; i++) { uF[116 + i] = g.F[i]; uF[120 + i] = g.X[i]; uF[124 + i] = g.Y[i]; uF[128 + i] = g.E[i]; }
		uF[119] = g ? g.c : 0;
		device!.queue.writeBuffer(L.ub, 0, uData);
		const tex = dep && !pick ? dep.tex : dummyDep!;
		if (!L.bg || L.bgDep !== tex) {
			L.bg = device!.createBindGroup({ layout: layout!, entries: [{ binding: 0, resource: { buffer: L.ub } }, { binding: 1, resource: L.tex.createView({ dimension: "3d" }) }, { binding: 2, resource: L.cmap.createView() }, { binding: 3, resource: sampler! }, { binding: 4, resource: tex.createView() }] });
			L.bgDep = tex;
		}
	}
	async function readCanvas(w: number, h: number): Promise<Uint8Array> {
		const tex = ctx!.getCurrentTexture(), bpr = align256(w * 4);
		const buf = device!.createBuffer({ size: bpr * h, usage: BUF.MAP_READ | BUF.COPY_DST });
		const enc = device!.createCommandEncoder();
		enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
		device!.queue.submit([enc.finish()]);
		await buf.mapAsync(BUF.MAP_READ);
		const src = new Uint8Array(buf.getMappedRange()), out = new Uint8Array(w * h * 4), bgra = /^bgra/.test(format);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * bpr + x * 4, o = (y * w + x) * 4; out[o] = src[i + (bgra ? 2 : 0)]; out[o + 1] = src[i + 1]; out[o + 2] = src[i + (bgra ? 0 : 2)]; out[o + 3] = src[i + 3]; }
		buf.unmap(); buf.destroy();
		return out;
	}
	function answerProbes(w: number, h: number): void {
		if (!probes.length) return;
		const ids = probes.splice(0), ls = [...layers].map(([q, L]) => ({ q, on: L.on, n: L.n, dims: L.dims, mode: L.mode, shape: L.shape, dist: +L.dist.toFixed(4), anchor: L.anchor, alt: L.alt, lv: L.lv, s: L.s, gpu: L.levels.reduce((a, V) => a + (V.tex ? V.bytes : 0), 0) }));
		readCanvas(w, h).then(data => { for (const id of ids) host?.post?.({ type: "pixels", id, w, h, flipY: false, layers: ls, data: id === ids[ids.length - 1] ? data : data.slice() }); })
			.catch(e => { for (const id of ids) host?.post?.({ type: "pixels", id, error: String((e as { message?: string } | null)?.message || e) }); });
	}
	function frame(cam: unknown, s: CamState, { w, h }: { w: number; h: number }, api: VoxelApi): boolean {
		if (!device || !ctx || !drawPipe) return false;
		const d = api?.depth, dep = wantDepth && d ? { tex: d.gpuTexture(device), w: d.w, h: d.h, logCoef: d.logCoef, globe: d.globe ?? null } : null;
		const vis: Layer[] = [];
		for (const L of layers.values()) { if (!L.on || !L.n || isEmpty(L) || !drawBounds(L) || !place(L, s, api)) continue; vis.push(L); }
		settle(vis);
		vis.sort((a, b) => b.dist - a.dist);
		const enc = device.createCommandEncoder({ label: "voxel-frame" });
		const pass = enc.beginRenderPass({ label: "voxel-draw", colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
		if (vis.length) { pass.setPipeline(drawPipe); for (const L of vis) { place(L, s, api); writeU(L, w, h, dep, false); pass.setBindGroup(0, L.bg!); pass.setVertexBuffer(0, L.vb); pass.draw(L.nVerts); } }
		pass.end();
		device.queue.submit([enc.finish()]);
		answerProbes(w, h);
		return false;
	}
	async function pick(x: number, y: number, r: number, ctx0: PickContext | null | undefined): Promise<VoxelPickResult | null> {
		if (!device || !pickPipe || !layers.size || !ctx0?.s) return null;
		const { w, h } = ctx0.size;
		if (!pickTex || pickW !== w || pickH !== h) { pickTex?.destroy(); pickTex = device.createTexture({ label: "voxel-pick", size: [w, h], format: "r32uint", usage: TEX.RENDER_ATTACHMENT | TEX.COPY_SRC }); pickW = w; pickH = h; }
		const rr = Math.max(0, Math.round(r)), side = rr * 2 + 1, x0 = Math.round(x) - rr, y0 = Math.round(y) - rr;
		const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0), cx1 = Math.min(w, x0 + side), cy1 = Math.min(h, y0 + side);
		if (!(cx1 > cx0 && cy1 > cy0)) return null;
		const vis: Layer[] = [];
		for (const L of layers.values()) { if (!L.on || !L.n || isEmpty(L) || !drawBounds(L) || !place(L, ctx0.s, ctx0.api)) continue; vis.push(L); }
		settle(vis);
		vis.sort((a, b) => b.dist - a.dist);
		const enc = device.createCommandEncoder({ label: "voxel-pick" });
		const pass = enc.beginRenderPass({ colorAttachments: [{ view: pickTex.createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
		pass.setScissorRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
		if (vis.length) { pass.setPipeline(pickPipe); for (const L of vis) { place(L, ctx0.s, ctx0.api); writeU(L, w, h, null, true); pass.setBindGroup(0, L.bg!); pass.setVertexBuffer(0, L.vb); pass.draw(L.nVerts); } }
		pass.end();
		const cw = cx1 - cx0, ch = cy1 - cy0, bpr = align256(cw * 4);
		const buf = device.createBuffer({ size: bpr * ch, usage: BUF.MAP_READ | BUF.COPY_DST });
		enc.copyTextureToBuffer({ texture: pickTex, origin: [cx0, cy0] }, { buffer: buf, bytesPerRow: bpr }, [cw, ch]);
		device.queue.submit([enc.finish()]);
		await buf.mapAsync(BUF.MAP_READ);
		const u8 = new Uint8Array(buf.getMappedRange());
		let best: { id: number; distance: number } | null = null;
		for (let j = 0; j < ch; j++) { const row = new Uint32Array(u8.buffer, u8.byteOffset + j * bpr, cw); for (let i = 0; i < cw; i++) { const id = row[i]; if (!id) continue; const dd = Math.hypot(cx0 + i - (x0 + rr), cy0 + j - (y0 + rr)); if (!best || dd < best.distance) best = { id, distance: dd }; } }
		buf.unmap(); buf.destroy();
		if (!best) return null;
		for (const [q, L] of layers) if (best.id >= L.base && best.id < L.base + L.n) {
			const local = best.id - L.base, [nx, ny] = L.dims, i = local % nx, j = Math.floor(local / nx) % ny, k = Math.floor(local / (nx * ny)), cc = [i + 0.5, j + 0.5, k + 0.5];
			const { layer, index, cell } = pickedCell(q, L, local);
			let lngLat: [number, number];
			if (L.geo?.cyl) {   // voxel-gl.ts cylCellEnu の写し
				const c = L.geo.cyl, rr = c.r0 + (c.r1 - c.r0) * cc[0] / nx, g = (c.a0 + c.span * cc[1] / ny) * D2R, l = [rr * Math.cos(g), rr * Math.sin(g), c.z0 + (c.z1 - c.z0) * cc[2] / L.dims[2]], F = c.F, a = L.anchor;
				const e = F[0] * l[0] + F[1] * l[1] + F[2] * l[2], nn = F[3] * l[0] + F[4] * l[1] + F[5] * l[2];
				lngLat = [a[0] + e / (Math.cos(a[1] * D2R) * D2R * R_SPHERE), a[1] + nn / (D2R * R_SPHERE)];
			}
			else if (L.geo) lngLat = [((L.geo.west + L.geo.spanLon * cc[0] / nx + 180) % 360 + 360) % 360 - 180, L.geo.south + L.geo.spanLat * cc[1] / ny];
			else {
				if (L.off) for (let a = 0; a < 3; a++) cc[a] += L.off[a];   // ブリック＝親のセル座標へ
				const A = L.A, e = A[0] * cc[0] + A[1] * cc[1] + A[2] * cc[2], nn = A[3] * cc[0] + A[4] * cc[1] + A[5] * cc[2], a = L.anchor; lngLat = [a[0] + e / (Math.cos(a[1] * D2R) * D2R * R_SPHERE), a[1] + nn / (D2R * R_SPHERE)]; }
			return { id: best.id, q, layer, index, cell, value: null, distance: best.distance, lngLat, properties: { ...(L.properties || {}), index, cell, value: null } };
		}
		return null;
	}
	function destroy(): void {
		dead = true;
		layers.forEach(drop); layers.clear();
		dummyDep?.destroy(); pickTex?.destroy(); boxVb?.destroy();
		try { ctx?.unconfigure(); } catch { /* 古い実装 */ }
		if (device && !shared) device.destroy();
		device = null; ctx = null;
	}
	return { init, message, frame, pick, destroy, get shared() { return shared; } };
}
