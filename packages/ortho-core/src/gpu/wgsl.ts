import { CS_ATMO_WGSL } from "../csatmo.ts";
import { TILE_LOCAL_WGSL } from "../tilelocal.ts";
import { hpxLatWgsl } from "../healpix.ts";
import { csWgsl, type CsSpec } from "../csshader.ts";
import { BODY_A_M } from "../ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）
/** 地形の陰影・勾配の 1° の m（WGSL の数）。地球は今までの 111320.0 のまま（絵を変えない）・ほかの天体は赤道半径から */
const MDEG = BODY_A_M === 6378137 ? "111320.0" : String(BODY_A_M * Math.PI / 180);
const MDEG_RELIEF = BODY_A_M === 6378137 ? "111319.49079327357" : String(BODY_A_M * Math.PI / 180);   // 陰影の絵（RELIEF_TILE）の 1° の m＝地球は今までの数のまま
// WebGPU(WGSL) シェーダ＝gl/glsl.js の忠実移植。
// Phase 1: globe / fill / line（基図コア）。Phase 2: 標高（elev）・地形サーフェス・深度・建物押し出し・等高線。
// 数学は GLSL 版と1:1（sinP テイラー・deltaToRel の桁落ち回避 RTE・capsule SDF・対数深度・hillshade）。
// GL との差分は座標系と束ね方だけ：
//  ・クリップ z が GL の [-1,1] でなく [0,1] ＝対数深度は z01 = 0.5·log2(1+w)·coef を直接書く
//    （GL の window 深度 0.5·(z_ndc+1) と同値＝深度の互換維持。glsl.js applyLogDepth 参照）。
//  ・uniform は per-draw の gl.uniform* でなく UBO：@group(0)=Frame（スロット毎＝base/main/terrain/bld）
//    ＋標高テクスチャ、@group(1)=DrawP（描画役割毎の小物＝seaGate/lift/色ノブ）。詰め順は renderer.js と厳密対応。
//  ・VS の標高サンプルは textureSampleLevel（頂点ステージは暗黙 LOD 不可＝明示 LOD 0）。
// ⚠移植の轍：smoothstep の引数逆転（GLSL は黙認・WGSL は未定義動作の明記）は 1-smoothstep(正順) に書き換える。

// 共通フレーム uniform（1スロット=272B・512B 境界で base/main/terrain/bld の4領域を1バッファに同居）。
// params = (fogNear, fogFar, logCoef, dpr) / elevP = (elevScaleEff, hasElev, edgeFade, 0)。
// スロットの使い分け＝GL 版 setCommonUniforms＋per-program 上書きの写し：
//   base/main … fill/line（fogFar=fogFarCap 上書き済みの値・origin はシーン毎）
//   terrain  … 遠山ブルー（fogColor=distColor・near/far は地形専用式・origin=main と同じ）
//   bld      … 建物（fog 既定 2.5×/14×・origin=main と同じ）
// 全画面レイキャストの視線と球との交点（#65・2026-09-27）：視線は CPU f64 の基底（camera.js viewRays）＝invMvp（f32）の積和をしない。
// 交点は近い根を t＝2c/(−b＋√h) で（c＝|E|²−1 は CPU f64）＝桁落ちなし。後ろ向き（q≤0）＝t<0。A＝目・d＝視線（clip w＝1 の長さ）
const RAY = /* wgsl */`
struct SphereHit { A: vec3f, d: vec3f, t: f32, aa: f32, bb: f32, cc: f32, disc: f32 };
fn sphereRay(ndc: vec2f, rF: vec4f, rX: vec4f, rY: vec4f, eyeC: vec4f) -> SphereHit {
	let d = rF.xyz + ndc.x * rX.xyz + ndc.y * rY.xyz;
	let A = eyeC.xyz; let cc = eyeC.w;
	let aa = dot(d, d); let bb = 2.0 * dot(A, d);
	let disc = bb * bb - 4.0 * aa * cc;
	var t = -1.0;
	if (disc >= 0.0 && !(bb >= 0.0 && cc >= 0.0)) { let q = -bb + sqrt(disc); if (q > 0.0) { t = 2.0 * cc / q; } }   // 外から上向き＝交点なし（c≈0 で q が丸めの ±ulp＝空が地面に化けた・2026-10-28）
	return SphereHit(A, d, t, aa, bb, cc, disc);
}
// 交点の原点相対 δ（＝EO＋t·d・f32 で mm 級）から経緯度の差（deg・測地）を桁落ちなしで：O＝原点（β単位球）・rhoO＝cos β0・beta0（rad）・ell＝楕円体ゲート。
// δlon＝atan2(δz·Ox−δx·Oz, ρO²+δx·Ox+δz·Oz)（atan の差の恒等式＝O² の項は代数的に消える）。
// δβ＝atan2(δy·ρO−dρ·Oy, ρP·ρO+Py·Oy)・dρ＝ρP−ρO＝s/(ρP+ρO)・s＝2(Ox·δx+Oz·δz)+δx²+δz²（ρ の差も桁落ちなし）。測地の補正は差（sin の差）で
fn deltaLL(dl: vec3f, O: vec3f, rhoO: f32, beta0: f32, ell: f32) -> vec2f {
	let dlon = atan2(dl.z * O.x - dl.x * O.z, rhoO * rhoO + dl.x * O.x + dl.z * O.z);
	let s = 2.0 * (O.x * dl.x + O.z * dl.z) + dl.x * dl.x + dl.z * dl.z;
	let rhoP = sqrt(max(rhoO * rhoO + s, 0.0));
	let drho = s / max(rhoP + rhoO, 1e-12);
	let dbeta = atan2(dl.y * rhoO - drho * O.y, rhoP * rhoO + (O.y + dl.y) * O.y);
	let b1 = beta0 + dbeta;
	let corr = ell * (0.0016792203863837047 * (sin(2.0 * b1) - sin(2.0 * beta0)) + 0.0000014098905530233192 * (sin(4.0 * b1) - sin(4.0 * beta0)));
	return vec2f(dlon, dbeta + corr) * 57.29577951308232;
}
`;
// 地面の材質（setGroundMaterial・CesiumJS の globe.material・2026-10-28）：地形面と球の床の画像の上に、標高／傾斜／方位の
// ランプ（1 列の色の表）・等高線・「陸だけ」を重ねる（gl/glsl.ts GM と同式）。gm＝(種類 0 なし／1 標高／2 傾斜／3 方位／4 等高線だけ, 最低標高 m,
// 1/(最高−最低), 陸だけ)・gmC＝等高線の色 rgba・gmP＝(間隔 m, 太さ px, 不透明度, 0)。h＝標高 m・gEN＝勾配（東・北 m/m）・dh＝fwidth(h)
const GM_WGSL = (fn: string, tex: string, samp: string): string => /* wgsl */`
fn ${fn}(h: f32, gEN: vec2f, dh: f32, gm: vec4f, gmC: vec4f, gmP: vec4f) -> vec4f {
	let k = gm.x;
	var m = vec4f(0.0);
	if (k < 3.5) {
		var v = clamp((h - gm.y) * gm.z, 0.0, 1.0);
		if (k > 1.5 && k < 2.5) { v = acos(inverseSqrt(1.0 + dot(gEN, gEN))) / 1.5707963267948966; }
		else if (k > 2.5) { v = fract(atan2(-gEN.y, -gEN.x) / 6.283185307179586 + 1.0); }
		m = textureSampleLevel(${tex}, ${samp}, vec2f(v, 0.5), 0.0);
	}
	if (gmC.a > 0.0 && (h - floor(h / gmP.x) * gmP.x) < dh * gmP.y) { m = gmC; }   // 等高線（Cesium の ElevationContour）＝標高の画素差 × 太さ の帯
	if (gm.w > 0.5 && h <= 0.0) { m.a = 0.0; }   // 陸だけ（WaterMask の逆）＝標高 0 以下（海面）は塗らない
	m.a *= gmP.z;
	return m;
}`;
const GND_UV_WGSL = /* wgsl */`
// 窓 uv → テクスチャ uv（v 反転）。分割（Cesium の ImageryLayer.splitDirection・p.y ≥ 0）は窓が左右の半分に焼いてある＝画面の x（fx）で半分を選ぶ（gl/glsl.ts gndUV と同式）
fn gndUV0(uv: vec2f, fx: f32, sp: f32) -> vec2f {
	var t = vec2f(clamp(uv.x, 0.0, 1.0), 1.0 - clamp(uv.y, 0.0, 1.0));
	if (sp >= 0.0) { t.x = clamp(t.x * 0.5, 0.002, 0.498) + select(0.0, 0.5, fx >= sp); }
	return t;
}
`;
/** 位置の格子（ctl）の升を逆対角で割った三角形の一次（hpxCtlTri と同じ・hpxdem.ts の説明） */
const CTL_TRI_WGSL = /* wgsl */`fn ctlTri(p00: vec2f, p10: vec2f, p01: vec2f, p11: vec2f, f: vec2f) -> vec2f {
	if (f.x + f.y <= 1.0) { return p00 + f.x * (p10 - p00) + f.y * (p01 - p00); }
	return p11 + (1.0 - f.x) * (p01 - p11) + (1.0 - f.y) * (p10 - p11);
}
`;
export const FRAME = /* wgsl */`
struct Frame {
	mvp: mat4x4f,
	rayF: vec4f,       // 全画面レイキャスト（#65・旧 invMvp の枠）：視線の基底（CPU f64・camera.js viewRays）v(ndc)＝F＋x·X＋y·Y。等高線が読む
	rayX: vec4f,
	rayY: vec4f,
	eyeC: vec4f,       // xyz＝目の位置・w＝|E|²−1（f64）＝sphereRay の c
	clipT: vec4f,      // mvp*[originPt,1]（CPU double）＝RTE の錨
	trig: vec4f,       // (cosLon, sinLon, cosLat, sinLat) of origin
	originPt: vec3f,   // lonlatTo3D(origin)
	camZ: f32,         // 木の濃さ 0〜1（originPt の後ろの空き＝packFrame の f[43]・名前は前の「視点の z」のまま）。0＝木を描かない・1 未満＝網点で抜いてフェード（z18・傾き 0・切り替えは renderer.ts が決める）
	eye: vec3f,        // カメラ位置（単位球ワールド）
	pwr: f32,          // 鉄塔と電線の進み 0〜1（eye の後ろの空き＝packFrame の f[47]・2026-12-25）。0＝描かない。前半 0〜0.5＝鉄塔が背を伸ばす（建物と同じ z16〜16.5）・後半 0.5〜1＝電線が現れる（z16.5〜17・Kenji 2026-12-26「電線は16.5~17ぐらいから」）
	origin: vec2f,     // シーン原点 lon/lat (deg)
	viewport: vec2f,   // canvas 幅高 (device px)
	fogColor: vec3f,   // 霞む先の色（fill/line/bld=land基色・terrain=遠山ブルー）
	farLow: f32,       // 遠い平野の白い紙色を目立たせない量 0..1（farLowland・fogColor の詰め物の位置＝後ろの欄は動かない）
	params: vec4f,     // fogNear, fogFar, logCoef, dpr
	elevBounds: vec4f, // originLng, originLat, spanLng, spanLat（アトラス被覆）
	elevP: vec4f,      // elevScaleEff((誇張/半径)×pitchフェード), hasElev(0/1), edgeFade(deg), 負の標高をそのまま描く(0/1＝低地フェード無し)
	mesh: vec4f,       // 地形メッシュの窓：xy=原点(lon,lat) zw=幅(deg)。頂点は単位格子 uv＝窓替えで作り直さない（terrain/terrainFar slot のみ非0）
	farBounds: vec4f,  // 遠景層（far）アトラス被覆＝近窓の外を受け持つ粗い R10 第2アトラス（深ズーム×チルトで常設）
	farP: vec4f,       // hasFar(0/1), farEdgeFade(deg), farPass(1=遠景メッシュパス・terrainFar slot のみ), Cesium の霧の濃さ（csFogDensity・地形と模型の頂点で csFogV）
	ellTrig: vec4f,    // 楕円体 dβ 錨 (cos2φ0, sin2φ0, cos4φ0, sin4φ0)（CPU double・原点の測地緯度）。球=vec4(0)＝補正が厳密0
	ellP: vec4f,       // x=1:楕円体（変位方向・β→φ復元のゲート）0:球, y=案A の格子 G（fill/line 系）, z=1:建物の頂点の標高は 1 標本（?elevcheap=1）, w=near 面（単位球・?nearclip=M・0＝従来＝切らない）
	cogP: vec4f,       // ユーザ COG uv 係数（f64 前計算＝f32 絶対経緯度ジッタ根治）: fill系 slot=(off.xy, 1/span)・terrain系 slot=(off.xy, mesh.zw/span)
	gnd0: vec4f,       // 地面アトラス（近窓）uv 係数＝cogP と同形（fill系＝(off.xy, 1/span)・terrain系＝(off.xy, mesh.zw/span)）
	gnd1: vec4f,       // 同・中窓
	gnd2: vec4f,       // 同・遠窓
	gnd3: vec4f,       // 同・4 段目（前景あり＝[前景,近,中,遠]・無し＝[近,中,遠,−]）
	eyeO: vec4f,       // xyz＝目−originPt（f64 で引く＝原点相対の目）・w＝原点の β（rad）。等高線の交点 δ＝eyeO＋t·d（#65）
	elevOff: vec4f,    // 等高線の標高 uv 係数（f64 前計算）：(原点の uv, 1/span)＝uv＝off＋δll·inv
	sun: vec4f,        // 太陽（#46 段 0・2026-09-26）：xyz＝方向の単位ベクトル（地球固定・y=北極＝shadow.js sunVector と同軸）・w＝昼の度合い（原点の太陽高度 −6°→+6° の smoothstep）。夜は減光した固定光へ落とす量の鍵＝段 2 の PBR が読む。段 0 では運ぶだけ
	cg: vec4f,         // 地面の照明（setGroundLighting・2026-10-26）：xyz＝光へ向く単位ベクトル（世界）・w＝0 無し／1 地形の法線／2 楕円体の上向き（cgLambert）。sun の後ろ＝packFrame の詰め順（sun 116・cg 120）と一致させる
	cgP: vec4f,        // (lambert の倍率, 足す値, 効き 0..1＝距離のフェード済み, 大気の夜側の明るさ 0.05..1・負＝暗くしない)
	cgC: vec4f,        // 光の色（czm_lightColor）
	nearBounds: vec4f, // 近景層（near・順 1a 2026-10-28）＝目の足元の細密窓（1 セル）の被覆。末尾に足す＝前の欄の詰め順は不変（tests/frame-layout.mjs）
	nearP: vec4f,      // hasNear(0/1), nearEdgeFade(deg), 0, 1/K＝clip 空間の倍率の逆数（?clipk・0＝倍率なし・上の wTrue）
	fineBounds: vec4f, // 足元層（fine・2026-10-31）＝近景層の窓の内側の 1/512°〜1/32° の窓（近景テクスチャの右半分）
	fineP: vec4f,      // hasFine(0/1), fineEdgeFade(deg), 0, 0
};
@group(0) @binding(0) var<uniform> F: Frame;
${RAY}
@group(0) @binding(1) var elevTex: texture_2d<f32>;
@group(0) @binding(2) var elevSamp: sampler;
@group(0) @binding(3) var farElevTex: texture_2d<f32>;
@group(0) @binding(13) var csEnvTex: texture_cube<f32>;   // the model's specular environment (Cesium ImageBasedLighting.specularEnvironmentMaps, a prefiltered cube, mip = roughness; a dummy cube when none)
@group(0) @binding(14) var csEnvSamp: sampler;
@group(0) @binding(12) var nearElevTex: texture_2d<f32>;   // 近景層（elev() が静的参照＝bgl0/bglOvFrame の全レイアウトに必須・未使用は dummy）
@group(0) @binding(15) var gHArr: texture_2d_array<u32>;   // タイル単位の地面の標高（1 枚＝1 層・角 n² の左上・16 bit＝hBase＋hStep·q）＝地形の頂点と線が同じ面の高さを GPU で読む（2026-12-18）
@group(0) @binding(16) var<storage, read> gHIdx: array<vec4u>;   // 出ている地面のタイルの表（[0]＝(段の bit, 表の大きさ)・以後 2 語組＝(段|面<<8|1<<16, ix, iy, 層|n<<16)・(hBase, hStep の f32 の bit) の開番地の hash）
// ユーザ COG（等経緯度整列 RGBA・geopbf/cog が warp 済み）。FRAME を含む全モジュールが宣言＝bgl0 が常に充足
// （未使用モジュールでは宣言だけ＝コスト無し）。bbox=[west,south,spanLon,spanLat] 絶対deg・p.x=has・行0=北＝v反転。
@group(0) @binding(4) var cogTex0: texture_2d<f32>;
@group(0) @binding(5) var<uniform> CG0: Cog0P;
// 見比べ（2 枚組・2026-10-27）＝p.y＝組か・p.z＝境の u・p.w＝半テクセル（gl/glsl.ts の COG と同式）
struct Cog0P { bbox: vec4f, p: vec4f };
fn cogPairV(uv: vec2f, p: vec4f) -> f32 {
	let v = 1.0 - uv.y;
	if (p.y < 0.5) { return v; }
	return clamp(v * 0.5, p.w, 0.5 - p.w) + select(0.0, 0.5, uv.x >= p.z);
}
fn cogTexMix0(col: vec3f, uv: vec2f) -> vec3f {
	if (CG0.p.x < 0.5) { return col; }
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return col; }
	let c = textureSampleLevel(cogTex0, elevSamp, vec2f(uv.x, cogPairV(uv, CG0.p)), 0.0);
	return mix(col, c.rgb, c.a);
}
// 地面アトラス（RTT ドレープ・2026-09-21）：ラスタ基図→ベクタ塗り（3D 時）→ラスタ重ね を renderer が 3 段窓（近/中/遠・前乗算）へ合成し、
// COG と同じ場所で画素標本化（地形面そのものに写る）。行0＝北（WebGPU のレンダーターゲット）＝v 反転。3 枚とも無条件に標本化してから選ぶ（uniformity）。
@group(0) @binding(6) var gndTex0: texture_2d<f32>;
@group(0) @binding(7) var gndTex1: texture_2d<f32>;
@group(0) @binding(8) var gndTex2: texture_2d<f32>;
@group(0) @binding(9) var<uniform> GD0: GndP;
@group(0) @binding(10) var gndSamp: sampler;
@group(0) @binding(11) var gndTex3: texture_2d<f32>;
struct GndP { w0: vec4f, w1: vec4f, w2: vec4f, w3: vec4f, p: vec4f };   // w*=[W,S,spanLon,spanLat]・p.x=有効な窓の数（0..4・細かい順）・p.y=分割の画面 x（device px・負＝なし）
${GND_UV_WGSL}
fn gndMix0(col: vec3f, uv0: vec2f, uv1: vec2f, uv2: vec2f, uv3: vec2f, fx: f32) -> vec3f {
	if (GD0.p.x < 0.5) { return col; }   // 地面アトラス無し＝標本化しない（perf plan P6・2026-09-27）。GD0 は var<uniform>＝一様な分岐＝以後の textureSample は合法。GL の gndMix と同順（旧＝4 本標本化してから捨てていた）
	// 1 周以上の窓は経度 −180…180 の絵しか持たない＝頂点の経度がその外（±180° を跨ぐタイル）なら 1 周ぶん畳む（地球の FS の gndWin と同じ考え・2026-12-03：極の近くで近窓も 1 周になった）
	let q0 = gndFold(uv0, GD0.w0); let q1 = gndFold(uv1, GD0.w1); let q2 = gndFold(uv2, GD0.w2); let q3 = gndFold(uv3, GD0.w3);
	var c0: vec4f; if (GD0.w0.z < 359.6) { c0 = textureSample(gndTex0, gndSamp, gndUV0(q0.xy, fx, GD0.p.y)); } else { c0 = textureSampleGrad(gndTex0, gndSamp, gndUV0(q0.xy, fx, GD0.p.y), gndGrad(dpdx(uv0)), gndGrad(dpdy(uv0))); }
	var c1: vec4f; if (GD0.w1.z < 359.6) { c1 = textureSample(gndTex1, gndSamp, gndUV0(q1.xy, fx, GD0.p.y)); } else { c1 = textureSampleGrad(gndTex1, gndSamp, gndUV0(q1.xy, fx, GD0.p.y), gndGrad(dpdx(uv1)), gndGrad(dpdy(uv1))); }
	var c2: vec4f; if (GD0.w2.z < 359.6) { c2 = textureSample(gndTex2, gndSamp, gndUV0(q2.xy, fx, GD0.p.y)); } else { c2 = textureSampleGrad(gndTex2, gndSamp, gndUV0(q2.xy, fx, GD0.p.y), gndGrad(dpdx(uv2)), gndGrad(dpdy(uv2))); }
	var c3: vec4f; if (GD0.w3.z < 359.6) { c3 = textureSample(gndTex3, gndSamp, gndUV0(q3.xy, fx, GD0.p.y)); } else { c3 = textureSampleGrad(gndTex3, gndSamp, gndUV0(q3.xy, fx, GD0.p.y), gndGrad(dpdx(uv3)), gndGrad(dpdy(uv3))); }
	// 窓の縁 4% はひとつ外の窓へクロスフェード＝解像度の段差を溶かす（gl/glsl.js gndMix と同式）。1 周以上の窓の東西の縁は地面の縁ではない＝溶かさない
	let w0 = gndEdge1(q0, GD0.w0);
	let w1 = select(0.0, gndEdge1(q1, GD0.w1), GD0.p.x > 1.5);
	let w2 = select(0.0, gndEdge1(q2, GD0.w2), GD0.p.x > 2.5);
	let w3 = select(0.0, gndEdge1(q3, GD0.w3), GD0.p.x > 3.5);
	let c = mix(mix(mix(mix(vec4f(0.0), c3, w3), c2, w2), c1, w1), c0, w0);
	return col * (1.0 - c.a) + c.rgb;   // 前乗算＝over 合成
}
// 窓 w＝[W, S, spanLon, spanLat]。戻り＝(畳んだ uv, 1 周以上の窓なら 1)
fn gndFold(uv: vec2f, w: vec4f) -> vec3f {
	if (w.z < 359.6) {   // 1 周に満たない窓：格子の経度が窓と 1 周ずれている時（経度 ±180° を跨ぐ地形の格子）は 1 周ぶん寄せる
		let t = 360.0 / w.z; var u = uv.x;
		if (u < 0.0 && u + t <= 1.0) { u += t; } else if (u > 1.0 && u - t >= 0.0) { u -= t; }
		return vec3f(u, uv.y, 0.0);
	}
	var lon = w.x + uv.x * w.z;
	if (lon < -180.0) { lon += 360.0; } else if (lon > 180.0) { lon -= 360.0; }
	return vec3f((lon - w.x) / w.z, uv.y, 1.0);
}
// 1 周以上の窓の標本化の勾配：畳む前の uv の微分を使う（畳みの継ぎ目で跳ばない）。極の近くでは経度が画面の上で速く回り、u の微分だけが大きくなる
// ＝そのままだと粗いミップが選ばれ、極点のまわりが画面の上で決まった大きさに丸くにじむ（実機）。u の微分を v の微分の 8 倍（異方性の上限）までに抑える
fn gndGrad(d: vec2f) -> vec2f { let lim = 8.0 * abs(d.y) + 1e-7; return vec2f(clamp(d.x, -lim, lim), d.y); }
// 窓の縁の溶かし。1 周以上の窓の東西の縁と、極に在る南北の縁は地面の縁ではない＝溶かさない（溶かすと、どの窓も極で 0 になり下地が透ける＝極点に丸いにじみ・実機 2026-12-03。地球の FS の gndWin と同じ扱い）
fn gndEdge1(q: vec3f, w: vec4f) -> f32 {
	let dx = select(min(q.x, 1.0 - q.x), 1.0, q.z > 0.5);
	let dS = select(q.y, 1.0, w.y <= -89.999);
	let dN = select(1.0 - q.y, 1.0, w.y + w.w >= 89.999);
	return clamp(min(dx, min(dS, dN)) / 0.04, 0.0, 1.0);
}
fn gndEdge(uv: vec2f) -> f32 {   // 窓内 1・縁 4% で 0 へ・外 0
	let d = min(uv, vec2f(1.0) - uv);
	return clamp(min(d.x, d.y) / 0.04, 0.0, 1.0);
}
// 描画役割毎の小物（renderer.js が役割別スロットに詰める）：
//   fill/line … p0 = (seaGate, lift(m・線の接地リフト。塗りは 3D では地面アトラス側＝未使用), 0, α)
//   terrain  … p0 = (land.rgb, 0)  p1 = (hypso.rgb, hypso量)  p2 = (1/hypso最大標高, 0, 0, 0)
//   building … p0 = (bldColor.rgb, 0)
//   contour  … p0 = (cColor.rgb, 主曲線間隔m)  p1 = (計曲線間隔m, 濃さ, 0, 0)
//   fill/line の層の画面効果（style 互換 S-P1-1/3/4/5・2026-10-22・gl の u_tr/u_blur/u_cj/u_dashP/u_dashI/u_patP/u_patK と同じ意味）＝
//   tr = (東 px, 南 px, 今の zoom の 1px の弧（度）, 破線でずらす md の列のずらし（CSS px・線分プールの語 6 が距離＝paintzoom.ts の層で 1 つの値）)  lx = (blur（px か半径の割合）, blur の種類 0 線/1 円, cj＝cap|join<<2|round(ml×8)<<4, patK＝模様の 1 度の px)
//   dashP = (周期 P, 線の区間の数（0＝破線でない）, 丸い端 1/0, floor(zoom) の px ÷ z24 の px)  dashI0/1 = 区間 [a,b]×4  patP = (原点の位相 x, y, 1/幅, 1/高さ・z＝0 で模様なし)
//   役割だけのスロット（paramBG）は全部 0＝今までの絵。層ごとの値は renderer の lxBind が別のスロットに詰める
//   ズーム連続（V-Ph3＝S-P1-2・paintzoom.ts・gl の u_pz/u_pzC/u_pzO と同じ意味・2026-11-01 WebGPU 版）＝pz = (色を差し替える 1, 線幅を差し替える 1, 半幅（CSS px）, floor(z) の半幅（破線の尺）)
//   pzC = 差し替える色（RGBA・不透明度を掛けた値）  pzO = (ずらしを差し替える 1, 今の z のずらし（CSS px）, paint 表の (b) 類＝描く列が表を読む（1＝色・2＝色と線の半幅）, 画面の中央の距離＝線幅を奥行きで絞る基準（0＝絞らない）)。全部 0＝頂点の値
struct DrawP { p0: vec4f, p1: vec4f, p2: vec4f, tr: vec4f, lx: vec4f, dashP: vec4f, dashI0: vec4f, dashI1: vec4f, patP: vec4f, pz: vec4f, pzC: vec4f, pzO: vec4f, lzF: vec4f, lzW: vec4f };
@group(1) @binding(0) var<uniform> P: DrawP;
const D2R: f32 = 0.017453292519943295;
// 層の *-translate（S-P1-4/5）：地面の上でずらす（gl FX_TR の trLL と同式）＝経度だけ cos φ で割る。P.tr.z＝0 で 0
fn trLL(ll: vec2f) -> vec2f { return vec2f(P.tr.x / max(cos(ll.y * D2R), 1e-3), -P.tr.y) * P.tr.z; }
// GPU の sin() は微小角で信用できない（glsl.js sinP と同一のテイラー切替）
fn sinP(x: f32) -> f32 {
	let x2 = x * x;
	return select(sin(x), x * (1.0 - x2 * (1.0 / 6.0) * (1.0 - x2 * (1.0 / 20.0))), abs(x) < 0.1);
}
fn cosP(x: f32) -> f32 { let s = sinP(0.5 * x); return 1.0 - 2.0 * s * s; }
// ── 楕円体（?ell=1・段階B）＝glsl.js と1:1：dlat（測地緯度差分）→dβ（更成緯度差分）の閉形式差分。
// 球＝F.ellTrig=vec4(0) で補正が厳密0。F.trig は β の三角を運ぶ（renderer packFrame が配る）。
const ELL_NU: f32 = 0.0016792203863837047;
const ELL_NU2: f32 = 0.0000014098905530233192;
const ELL_INV_R: f32 = 1.0033640898209764;
fn dBeta(dp: f32) -> f32 {
	if (F.ellP.x < 0.5) { return dp; }   // 球＝恒等を早期return（uniform分岐）＝補正の三角関数を毎頂点払わない
	let sd = sinP(dp); let cd = cosP(dp); let s2d = sinP(2.0 * dp); let c2d = cosP(2.0 * dp);
	return dp - 2.0 * ELL_NU  * (F.ellTrig.x * cd  - F.ellTrig.y * sd)  * sd
	          + 2.0 * ELL_NU2 * (F.ellTrig.z * c2d - F.ellTrig.w * s2d) * s2d;
}
// 標高の変位方向：球＝β動径（従来の dir）・楕円体＝測地法線の β空間像（glsl.js liftDir と同式）
fn liftDir(ll: vec2f, dir: vec3f) -> vec3f {
	if (F.ellP.x < 0.5) { return dir; }
	let p = ll.y * D2R; let l = ll.x * D2R; let cp = cos(p);
	return vec3f(cp * cos(l), sin(p) * ELL_INV_R, cp * sin(l));
}
// β→φ 復元（deg）＝レイキャスト系（asin=β）から elev() を引く時に通す。球=恒等（glsl.js geoLat と同式）
fn geoLat(betaDeg: f32) -> f32 {
	let b = betaDeg * D2R;
	return betaDeg + F.ellP.x * degrees(ELL_NU * sin(2.0 * b) + ELL_NU2 * sin(4.0 * b));
}
// 頂点3D − originPt を桁落ちなしで直接作る（cos(θ)-1=-2sin²(θ/2)）＝glsl.js deltaToRel と同式
// dlat は dBeta で β差分へ（球では恒等）＝以降は純粋な球面幾何（β単位球）
fn deltaToRel(dDeg: vec2f) -> vec3f {
	let da = dDeg.x * D2R; let db = dBeta(dDeg.y * D2R);
	let sda = sinP(da); let sdb = sinP(db);
	let sha = sinP(da * 0.5); let shb = sinP(db * 0.5);
	let cdaM1 = -2.0 * sha * sha; let cdbM1 = -2.0 * shb * shb;
	let cda = 1.0 + cdaM1; let cdb = 1.0 + cdbM1;
	let ccM1 = cdaM1 + cdbM1 + cdaM1 * cdbM1;
	let cLon = F.trig.x; let sLon = F.trig.y; let cLat = F.trig.z; let sLat = F.trig.w;
	let rx = cLat * cLon * ccM1 - cLat * sLon * cdb * sda - sLat * cLon * sdb * cda + sLat * sLon * sdb * sda;
	let ry = sLat * cdbM1 + cLat * sdb;
	let rz = cLat * sLon * ccM1 + cLat * cLon * cdb * sda - sLat * sLon * sdb * cda - sLat * cLon * sdb * sda;
	return vec3f(rx, ry, rz);
}
fn fogOf(w: vec3f) -> f32 {
	return clamp((distance(F.eye, w) - F.params.x) / max(F.params.y - F.params.x, 1e-6), 0.0, 1.0);
}
// clip 空間の倍率 K（?clipk=N＝2^N・2026-11-05 Galaxy/Mali-G615 実機「手前の建物が足元へ細長く伸びる」）：単位球の世界では近景の clip w が 1e-6 級と極端に小さく、
// Mali の固定機能（透視除算／クリッパ）が w≈0 と扱う読み。packFrame が F.mvp と F.clipT（模型は B.clipMesh）を K 倍して渡す＝斉次座標なので x/w・z/w は不変（K は 2 のべき＝ビット同値）。
// 深度の式だけは本当の w（K 分の 1）が要る＝ここで戻す（F.nearP.w＝1/K・0＝従来＝倍率なし）
fn wTrue(w: f32) -> f32 { return select(w, w * F.nearP.w, F.nearP.w > 0.0); }
// クリップ z ← 対数深度（WebGPU z01）。GL 版 applyLogDepth の window 深度と同値
fn logDepthZ(w: f32) -> f32 {
	return log1pS(max(wTrue(w), 1e-30)) * 1.4426950 * F.params.z * 0.5 * w;   // 1.0+w を f32 で作らない（下の log1pS）：目が数 m まで寄った 1 m 級の模型は表と裏が同じ深度になり裏が透けた（2026-10-28）
}
// 画素ごとの深度（frag_depth・#62）＝z_ndc＝logDepthZ(w)/w＝0.5·logCoef·log2(1+w)。1+w を f32 で作ると w が 1.2e-7（≈0.76m）刻みに量子化され、
// 画素ごとに書くと 0.76m の階段になる（AO が横縞の壁として見た＝実 GPU 2026-09-29）。log1p を級数で（AO の expm1s と対・w<0.1＝7 次・相対 1e-9）
fn log1pS(w: f32) -> f32 { if (w < 0.1) { return w * (1.0 - w * (0.5 - w * (0.33333334 - w * (0.25 - w * (0.2 - w * (0.16666667 - w * 0.14285715)))))); } return log(1.0 + w); }
fn fragDepthOf(w: f32) -> f32 { return log1pS(max(wTrue(w), 1e-30)) * 1.4426950 * F.params.z * 0.5; }
// 近景の切り取り（?nearclip=M・2026-11-05 Galaxy/Mali-G615 実機「手前の建物が手前に伸びる」）：対数深度を頂点で書くと clip z≈0（w≪1 で z∝w²）＝
// 本当の near 面で切れず、カメラの後ろにかかる壁は w≈0 の点で切られて x/w が無限遠に飛ぶ（Apple/デスクトップは同次座標のまま耐える・Mali は固定小数点の範囲を超えて壊れる）。
// frag_depth を書くパイプライン（fragDepthWgsl）だけ、頂点の z を透視の線形（z=(w−n)·f/(f−n)＝near n・far f＝logCoef から復元）にして GPU に n で切らせる。深度の値は frag_depth が書く＝不変。
fn nearClipZ(w: f32) -> f32 { let n = F.ellP.w; let f = exp2(2.0 / F.params.z) - 1.0; let k = select(1.0, 1.0 / F.nearP.w, F.nearP.w > 0.0); return (w - n * k) * f / (f - n); }   // w は K 倍の clip w（上の wTrue）
// sRGB ⇄ リニア（#46 段 0）。模型の baseColor は rgba8unorm-srgb ビューで読む＝標本化の時点でリニア。照明の計算はリニアで、出口で符号化する。
// 出力面は素の bgra8/rgba8（sRGB ビューにしない＝基図・地形・建物は今までどおり表示空間の値をそのまま書く）。
fn srgbEncode(c: vec3f) -> vec3f {
	let x = max(c, vec3f(0.0));
	return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}
fn srgbDecode(c: vec3f) -> vec3f {
	let x = max(c, vec3f(0.0));
	return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}
// ── PBR の部品（#46 段 2・2026-09-26）。単位は「原点で水平な白が 1」（CPU が E_ref で正規化＝自動露出）。
// 環境光＝空の放射輝度（段 1 と同じ散乱式・CPU で天球を積分）の SH9（照度の係数 A_l と 1/E_ref を CPU が畳み済み）＝局所系（x=東・y=北・z=上）で評価。
// 太陽＝F.sun.xyz（地球固定）・強さ lp.rgb（透過率込み・正規化）。夜（F.sun.w→0）は段 0 の固定光（局所系・北寄り 64°）へ連続に落とす（lp.w＝固定光の重み）。
// fill＝昼でも固定光を少し混ぜて陰の壁を読めるようにする（地図の読みやすさ・view.pbrFill・sh[0].w）。
const PBR_PI: f32 = 3.14159265;
fn pbrLocal(pos: vec3f) -> mat3x3f {   // 列＝東・北・上
	let up = normalize(pos);
	let e0 = cross(vec3f(0.0, 1.0, 0.0), up);
	let east = select(normalize(e0), vec3f(1.0, 0.0, 0.0), dot(e0, e0) < 1e-12);
	return mat3x3f(east, cross(up, east), up);
}
fn pbrSH(sh: array<vec4f, 9>, nl: vec3f) -> vec3f {   // 照度 E(n)/E_ref（実数 SH の基底・係数は CPU 側で A_l/E_ref 込み）
	let x = nl.x; let y = nl.y; let z = nl.z;
	return max(sh[0].xyz * 0.282095 + sh[1].xyz * (0.488603 * y) + sh[2].xyz * (0.488603 * z) + sh[3].xyz * (0.488603 * x)
		+ sh[4].xyz * (1.092548 * x * y) + sh[5].xyz * (1.092548 * y * z) + sh[6].xyz * (0.315392 * (3.0 * z * z - 1.0))
		+ sh[7].xyz * (1.092548 * x * z) + sh[8].xyz * (0.546274 * (x * x - y * y)), vec3f(0.0));
}
fn pbrFixed(nl: vec3f) -> f32 {   // 段 0 の固定光（局所系）＝屋根 0.9・陰の壁 0.62
	return 0.62 + 0.28 * clamp(dot(nl, normalize(vec3f(0.0, 0.44, 0.90))), 0.0, 1.0);
}
fn pbrEnvBRDF(F0: vec3f, rough: f32, nv: f32) -> vec3f {   // Karis の解析近似（LUT 無し）
	let r = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
	let a004 = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
	let AB = vec2f(-1.04, 1.04) * a004 + r.zw;
	return F0 * AB.x + AB.y;
}
// Cesium の模型の照明（@ortho-earth/cesium の setMeshLighting・2026-10-26）＝gl/glsl.ts csLit と同式：czm_pbrLighting（直接光）＋環境光（SH9 の拡散＋反射の向きの SH9 の鏡面・Karis の brdf 近似）
// → czm_pbrNeutralTonemapping → pow(1/2.2)。SH は Cesium の立方体図の系（x 東・y 上・z 南）＝局所系（東・北・上）から写す
fn csSH(sh: array<vec4f, 9>, n: vec3f) -> vec3f {
	let L = sh[0].xyz + sh[1].xyz * n.y + sh[2].xyz * n.z + sh[3].xyz * n.x + sh[4].xyz * (n.y * n.x) + sh[5].xyz * (n.y * n.z)
		+ sh[6].xyz * (3.0 * n.z * n.z - 1.0) + sh[7].xyz * (n.z * n.x) + sh[8].xyz * (n.x * n.x - n.y * n.y);
	return max(L, vec3f(0.0));
}
fn csTonemap(c0: vec3f) -> vec3f {
	let x = min(c0.r, min(c0.g, c0.b));
	let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
	var color = c0 - offset;
	let peak = max(color.r, max(color.g, color.b));
	if (peak < 0.76) { return color; }
	let dd = 0.24; let newPeak = 1.0 - dd * dd / (peak + dd - 0.76);
	color *= newPeak / peak;
	let g = 1.0 - 1.0 / (0.15 * (peak - newPeak) + 1.0);
	return mix(color, vec3f(newPeak), g);
}
// CESIUM_primitive_outline (PrimitiveOutlineStageFS): an edge coordinate within 0.75 px of 1 takes the outline colour; Cesium's mip-mapped lookup
// fades the line as the coordinate's footprint grows past 1/16 (cf. glsl MESH_FS olMix). The mesh FS sets these (olC.a = 0: none)
var<private> olV: vec3f; var<private> olW: vec3f; var<private> olC: vec4f;
fn olMix(b: vec3f) -> vec3f {
	if (olC.a <= 0.0) { return b; }
	let t = max(olW, vec3f(1.0 / 4096.0));
	let o = 0.753 * clamp((olV - 1.0) / t + 1.5, vec3f(0.0), vec3f(1.0)) * min(vec3f(1.0), 1.0 / (16.0 * t));
	return mix(b, olC.rgb, olC.a * max(o.x, max(o.y, o.z)));
}
// Cesium's czm_phong (the entity geometry / Primitive appearances, csL.w 3) = gl/glsl.ts csPhong: two lights at the eye, along the view (eye z)
// and from the camera's up (eye y); ambient 0.5·diffuse; specular 0. F.rayF / F.rayY = the camera's forward and up (world)
fn csPhong(n: vec3f) -> f32 { return 0.5 + 0.5 * (max(dot(n, -normalize(F.rayF.xyz)), 0.0) + max(dot(n, normalize(F.rayY.xyz)), 0.0)); }
struct CsIn { base: vec3f, n: vec3f, pos: vec3f, v: vec3f, metallic: f32, rough: f32, ao: f32, emissive: vec3f, sunK: f32, cc: vec2f, ncc: vec3f };   // cc＝KHR_materials_clearcoat (factor, roughness)・ncc＝its normal (the geometric one)
fn csLit(i: CsIn, sh: array<vec4f, 9>, csL: vec4f, csC: vec4f, csI: vec4f) -> vec3f {   // base＝リニア。戻り＝表示空間（sRGB）
	let l = normalize(csL.xyz); let h = normalize(i.v + l);
	let M = pbrLocal(i.pos);
	let nl3 = transpose(M) * i.n; let rl3 = transpose(M) * reflect(-i.v, i.n);
	let nC = vec3f(-nl3.x, nl3.z, -nl3.y); let rC = vec3f(-rl3.x, rl3.z, -rl3.y);   // cube-map frame (x east, y up, z south): pbrLocal's first column points west (the world axes are mirrored)
	let diffuse = olMix(i.base * (1.0 - i.metallic)); let f0 = mix(vec3f(0.04), i.base, i.metallic);
	let VdotH = clamp(dot(i.v, h), 0.0, 1.0); let NdotL = clamp(dot(i.n, l), 0.001, 1.0); let NdotV = clamp(dot(i.n, i.v), 0.0, 1.0); let NdotH = clamp(dot(i.n, h), 0.0, 1.0);
	let f90 = vec3f(clamp(max(f0.r, max(f0.g, f0.b)) * 25.0, 0.0, 1.0));
	let vs = 1.0 - VdotH; let F = f0 + (f90 - f0) * vs * vs * vs * vs * vs;
	let a = i.rough * i.rough; let a2 = a * a;
	let GGX = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2) + NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
	let G = select(0.0, 0.5 / GGX, GGX > 0.0);
	let f = (NdotH * a2 - NdotH) * NdotH + 1.0;
	let D = a2 / (PBR_PI * f * f);
	var color = ((vec3f(1.0) - F) * diffuse / PBR_PI + F * G * D) * NdotL * csC.rgb * i.sunK + i.emissive;
	let rr = i.rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
	let a004 = min(rr.x * rr.x, exp2(-9.28 * NdotV)) * rr.x + rr.y;
	let AB = vec2f(-1.04, 1.04) * a004 + rr.zw;
	let f90i = max(vec3f(1.0 - i.rough), f0); let vn = 1.0 - NdotV; let Fn = f0 + (f90i - f0) * vn * vn * vn * vn * vn;
	let FssEss = Fn * AB.x + AB.y;
	let avgF = f0 + (vec3f(1.0) - f0) / 21.0; let Ems = 1.0 - AB.x - AB.y;
	let FmsEms = FssEss * avgF * Ems / (vec3f(1.0) - avgF * Ems);
	color += (csSH(sh, nC) * (FmsEms + (vec3f(1.0) - FssEss - FmsEms) * diffuse) * csI.x + select(csSH(sh, rC) * csC.w, textureSampleLevel(csEnvTex, csEnvSamp, rC, i.rough * csI.w).rgb, csI.z > 0.5) * FssEss * csI.y) * i.ao;
	if (i.cc.x > 0.0) {   // KHR_materials_clearcoat (Cesium's clearcoat layer): GGX with f0 0.04 on the geometric normal, its Fresnel taking from the base under it
		let cn = i.ncc; let cNdotL = clamp(dot(cn, l), 0.001, 1.0); let cNdotV = clamp(dot(cn, i.v), 0.0, 1.0); let cNdotH = clamp(dot(cn, h), 0.0, 1.0);
		let crl = transpose(M) * reflect(-i.v, cn); let crC = vec3f(-crl.x, crl.z, -crl.y);
		let cr = clamp(i.cc.y, 0.0, 1.0); let ca = cr * cr; let ca2 = ca * ca; let cF = 0.04 + 0.96 * pow(1.0 - VdotH, 5.0);
		let cGGX = cNdotL * sqrt(cNdotV * cNdotV * (1.0 - ca2) + ca2) + cNdotV * sqrt(cNdotL * cNdotL * (1.0 - ca2) + ca2); let cG = select(0.0, 0.5 / cGGX, cGGX > 0.0);
		let cf = (cNdotH * ca2 - cNdotH) * cNdotH + 1.0; let cD = ca2 / (PBR_PI * cf * cf);
		let crr = cr * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
		let ca004 = min(crr.x * crr.x, exp2(-9.28 * cNdotV)) * crr.x + crr.y; let cAB = vec2f(-1.04, 1.04) * ca004 + crr.zw;
		let cFv = 0.04 + 0.96 * pow(1.0 - cNdotV, 5.0);
		let cEnv = select(csSH(sh, crC) * csC.w, textureSampleLevel(csEnvTex, csEnvSamp, crC, cr * csI.w).rgb, csI.z > 0.5);
		color = color * (1.0 - i.cc.x * cFv) + i.cc.x * (cF * cG * cD * cNdotL * csC.rgb * i.sunK + cEnv * (0.04 * cAB.x + cAB.y) * csI.y * i.ao);
	}
	return pow(max(csTonemap(color), vec3f(0.0)), vec3f(1.0 / 2.2));
}
struct PbrIn { base: vec3f, n: vec3f, pos: vec3f, v: vec3f, metallic: f32, rough: f32, ao: f32, sunK: f32, lp: vec4f, fill: f32 };
// 戻り＝リニアの放射輝度（正規化）。metallic 0・rough 1・ao 1＝拡散だけ（素の建物メッシュ）
fn pbrShade(i: PbrIn, sh: array<vec4f, 9>) -> vec3f {
	let M = pbrLocal(i.pos);
	let nl3 = transpose(M) * i.n;
	let s = F.sun.xyz;
	let nv = max(dot(i.n, i.v), 1e-4); let nl = max(dot(i.n, s), 0.0);
	let h = normalize(i.v + s); let nh = max(dot(i.n, h), 0.0); let vh = max(dot(i.v, h), 0.0);
	let F0 = mix(vec3f(0.04), i.base, i.metallic);
	let a = max(i.rough * i.rough, 0.002); let a2 = a * a;
	let dd = nh * nh * (a2 - 1.0) + 1.0;
	let D = a2 / (PBR_PI * dd * dd);
	let k = (i.rough + 1.0) * (i.rough + 1.0) / 8.0;
	let G = (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
	let Fr = F0 + (vec3f(1.0) - F0) * pow(1.0 - vh, 5.0);
	let spec = D * G * Fr / (4.0 * nv * nl + 1e-4);
	let kd = (vec3f(1.0) - Fr) * (1.0 - i.metallic);
	let sunE = i.lp.rgb * i.sunK;
	let Esky = pbrSH(sh, nl3) * i.ao;
	let r = reflect(-i.v, i.n);
	let envSpec = pbrSH(sh, transpose(M) * r) * pbrEnvBRDF(F0, i.rough, nv) * i.ao;
	let phys = kd * i.base * (nl * sunE + Esky) + PBR_PI * spec * nl * sunE + envSpec * (1.0 - i.metallic * 0.0);
	let wP = (1.0 - i.fill) * (1.0 - i.lp.w);   // 物理の重み＝昼×(1−fill)。残りは固定光
	return phys * wP + i.base * pbrFixed(nl3) * (1.0 - wP);
}
// 標高サンプラ（アトラス範囲内なら高さm・外は0）。窓の縁の edgeFade 込み＝glsl.js ELEV と同式。
// textureSampleLevel＝頂点/フラグメント両ステージで合法（暗黙 LOD 不要。mip 無し＝GL の texture() と同値）
fn elevFadeAt(uv: vec2f) -> f32 {
	if (F.elevP.z <= 0.0) { return 1.0; }
	let w = vec2f(F.elevP.z) / F.elevBounds.zw;
	return min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y)));
}
// 遠景層＝近窓の縁は「0 へ落とす」でなく「遠層の値へ溶かす」（ズームインで近窓が縮んでも遠方の山が
// 消えない一般則）。遠層なし（farP.x=0）は elevFar=0 で従来式 near×fade に厳密一致＝挙動不変。glsl.js ELEV と同式。
// 経度を窓の中心から ±180° の内へ折り返してから窓に当てる（2026-12-21・Kenji「スリットが気になる」）：東経 179.99° の点の勾配は東どなり（＋180° の先）を読む＝
// 窓（−180〜180）の外＝0 m と読んで裏側の高地に崖ができ、太陽光の陰影が経度 180° に点々の線を出した（月の裏・地球なら日付変更線）。窓は 360° 以下＝折り返しは一意。glsl.ts ELEV と同式
fn llWin(ll: vec2f, b: vec4f) -> vec2f { return vec2f(ll.x - 360.0 * floor((ll.x - b.x - 0.5 * b.z) / 360.0 + 0.5), ll.y); }
fn elevFar(ll: vec2f) -> f32 {
	if (F.farP.x < 0.5) { return 0.0; }
	let uv = (llWin(ll, F.farBounds) - F.farBounds.xy) / F.farBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 0.0; }
	var f = 1.0;
	if (F.farP.y > 0.0) {   // 遠窓自身の縁は従来どおり 0 へフェード（その先は覆いが無い）
		let w = vec2f(F.farP.y) / F.farBounds.zw;
		f = min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y)));
	}
	return textureSampleLevel(farElevTex, elevSamp, uv, 0.0).r * f;
}
// 近景層（near）＝近窓の内側に重ねる細密窓。縁は近窓の値へ溶かす（far の一般則の内側版）。無し（nearP.x=0）は base＝挙動不変。glsl.ts ELEV と同式
// 近景テクスチャは 2 セル幅：左半分＝近景層・右半分＝足元層（fine）。足元層は近景層の値へ縁で溶かす。無し（fineP.x=0）は近景層のまま。glsl.ts ELEV と同式
fn elevFine(ll: vec2f, base: f32) -> f32 {
	if (F.fineP.x < 0.5) { return base; }
	let uv = (llWin(ll, F.fineBounds) - F.fineBounds.xy) / F.fineBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return base; }
	let w = vec2f(F.fineP.y) / F.fineBounds.zw;
	let f = min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y)));
	return mix(base, textureSampleLevel(nearElevTex, elevSamp, vec2f(0.5 + uv.x * 0.5, uv.y), 0.0).r, f);
}
fn elevNear(ll: vec2f, base: f32) -> f32 {
	if (F.nearP.x < 0.5) { return base; }
	let uv = (llWin(ll, F.nearBounds) - F.nearBounds.xy) / F.nearBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return base; }
	let w = vec2f(F.nearP.y) / F.nearBounds.zw;
	let f = min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y)));
	return elevFine(ll, mix(base, textureSampleLevel(nearElevTex, elevSamp, vec2f(uv.x * 0.5, uv.y), 0.0).r, f));
}
// 窓の縁の溶かし幅の内側か（＝その層の重みが 1）。elevNear／elevFine の f と同じ式
fn elevIn(uv: vec2f, wDeg: f32, span: vec2f) -> bool {
	let w = vec2f(wDeg) / span;
	return min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y))) >= 1.0;
}
// 層を重ねた標高。どの層も「窓の縁だけ下の層へ溶かす」＝縁の帯の外では一番上の層の値そのもの（重み 1）＝その 1 標本だけ引く
// （2026-11-30・M1 の傾けた眺め：線・塗り・建物の頂点ごとの標高読みが 1 描画 39 ms のうち約 20 ms。足元まで寄ると 1 点で主・遠・近景・足元の 4 標本、
// elevQ の 4 隅で 16 標本だった）。縁の帯の中だけ従来どおり全部の層を引いて溶かす＝値は同じ
fn elev(ll: vec2f) -> f32 {
	if (F.elevP.y < 0.5) { return 0.0; }
	let uv = (llWin(ll, F.elevBounds) - F.elevBounds.xy) / F.elevBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return elevFar(ll); }
	var inNear = false;
	if (F.nearP.x > 0.5) {
		let un = (llWin(ll, F.nearBounds) - F.nearBounds.xy) / F.nearBounds.zw;
		if (un.x >= 0.0 && un.x <= 1.0 && un.y >= 0.0 && un.y <= 1.0) {
			inNear = true;
			var inFine = false;
			if (F.fineP.x > 0.5) {
				let uf = (llWin(ll, F.fineBounds) - F.fineBounds.xy) / F.fineBounds.zw;
				if (uf.x >= 0.0 && uf.x <= 1.0 && uf.y >= 0.0 && uf.y <= 1.0) {
					inFine = true;
					if (elevIn(uf, F.fineP.y, F.fineBounds.zw)) { return textureSampleLevel(nearElevTex, elevSamp, vec2f(0.5 + uf.x * 0.5, uf.y), 0.0).r; }
				}
			}
			if (!inFine && elevIn(un, F.nearP.y, F.nearBounds.zw)) { return textureSampleLevel(nearElevTex, elevSamp, vec2f(un.x * 0.5, un.y), 0.0).r; }
		}
	}
	if (!inNear && elevFadeAt(uv) >= 1.0) { return textureSampleLevel(elevTex, elevSamp, uv, 0.0).r; }
	return elevNear(ll, mix(elevFar(ll), textureSampleLevel(elevTex, elevSamp, uv, 0.0).r, elevFadeAt(uv)));
}
// 軽い標高（?elevcheap=1・F.ellP.z＝1・2026-11-04 実機 Mali：建物の頂点ごとの elev/elevQ（3〜12 標本）が床だった）＝主アトラス 1 標本だけ。
// 近景・足元層と縁フェードは引かない＝建物の足元が描画メッシュ面と数十 cm〜数 m ずれ得る（非力 GPU の見た目の代償）。窓の外は遠層 1 標本。
fn elev1(ll: vec2f) -> f32 {
	if (F.elevP.y < 0.5) { return 0.0; }
	let uv = (llWin(ll, F.elevBounds) - F.elevBounds.xy) / F.elevBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return elevFar(ll); }
	return textureSampleLevel(elevTex, elevSamp, uv, 0.0).r;
}
// 案A（gl/glsl.js QELEV と 1:1）: 線・塗りのドレープ標高を「地形メッシュと同じ折れ線面」に量子化＝
// 同じ格子頂点で elev() を取り同じ三角形分割（対角 a-c-b / b-c-d）で補間＝描画されている面に厳密に乗る。
// fill系 slot は packFrame が F.mesh=近メッシュ窓・F.ellP.y=G を配る（地形なしは G=0＝素の elev()）。
fn elevQ(ll: vec2f) -> f32 {
	let G = F.ellP.y;
	if (G < 1.5) { return elev(ll); }
	// 近景層（順 1a）の窓の内側は近景メッシュパス（同じ単位格子を窓へ縮めた物）が地面＝その格子で量子化（主パスはそこを discard 済み・2026-10-28）
	var win = F.mesh;
	if (F.nearP.x > 0.5) { let gn = (ll - F.nearBounds.xy) / F.nearBounds.zw; if (gn.x >= 0.0 && gn.x <= 1.0 && gn.y >= 0.0 && gn.y <= 1.0) { win = F.nearBounds; } }
	if (F.fineP.x > 0.5) { let gf = (ll - F.fineBounds.xy) / F.fineBounds.zw; if (gf.x >= 0.0 && gf.x <= 1.0 && gf.y >= 0.0 && gf.y <= 1.0) { win = F.fineBounds; } }   // 足元層の窓の内側は足元メッシュパスの格子
	let g = (ll - win.xy) / win.zw;
	if (g.x < 0.0 || g.x > 1.0 || g.y < 0.0 || g.y > 1.0) { return elev(ll); }
	let N = G - 1.0;
	let gc = min(g * N, vec2f(N - 1e-4));
	let gi = floor(gc);
	let gf = gc - gi;
	let st = win.zw / N;
	let b0 = win.xy + gi * st;
	// 三角形の 3 頂点だけ引く（4 隅のうち、点が乗っている側の三角形に無い 1 隅は式に出ない）＝標本 4→3・値は同じ
	let lo = gf.x + gf.y < 1.0;
	let pc = b0 + select(st, vec2f(0.0), lo);   // 直角の頂点＝下の三角形は h00・上の三角形は h11
	let p1 = b0 + vec2f(st.x, 0.0);
	let p2 = b0 + vec2f(0.0, st.y);
	var hc = 0.0; var h10 = 0.0; var h01 = 0.0;
	// 近景・足元の層が無く（外来 DEM の地形など）、点が主窓の縁の帯から格子 1 升より内側＝3 頂点とも主アトラスの値そのもの（elev の速い道と同じ値）。
	// 層と帯の判定を 1 頂点 1 回にする（2026-11-30・M1：1 標本にしても elev を 4 回呼ぶ分が残った＝線 1 頂点で elevQ 5 回・建物の全頂点で 1 回）
	let dm = min(min(ll.x - F.elevBounds.x, F.elevBounds.x + F.elevBounds.z - ll.x), min(ll.y - F.elevBounds.y, F.elevBounds.y + F.elevBounds.w - ll.y));
	if (F.nearP.x < 0.5 && F.elevP.y > 0.5 && dm >= max(F.elevP.z, 0.0) + max(st.x, st.y)) {
		hc = textureSampleLevel(elevTex, elevSamp, (pc - F.elevBounds.xy) / F.elevBounds.zw, 0.0).r;
		h10 = textureSampleLevel(elevTex, elevSamp, (p1 - F.elevBounds.xy) / F.elevBounds.zw, 0.0).r;
		h01 = textureSampleLevel(elevTex, elevSamp, (p2 - F.elevBounds.xy) / F.elevBounds.zw, 0.0).r;
	} else { hc = elev(pc); h10 = elev(p1); h01 = elev(p2); }
	if (lo) { return hc + gf.x * (h10 - hc) + gf.y * (h01 - hc); }
	return hc + (1.0 - gf.x) * (h01 - hc) + (1.0 - gf.y) * (h10 - hc);
}
// 線の深度の余白が引く端点の標高：位置に使った値（elevL）が elevQ そのもの（F.fineP.z＝0・既定）なら、それを使い回す＝同じ点を 2 度引かない
fn elevQr(ll: vec2f, prev: f32) -> f32 {
	if (F.fineP.z < 0.5) { return prev; }
	return elevQ(ll);
}
// 深度の余白のたるみを測る中点の標高＝両端（elevQr）と同じ面から引く（2026-12-19 Kenji「山の向こうの川が透けて見える」）。
// #1473 で両端は地面タイル（elevLine）になったが中点は標高アトラス（elevQ）のままだった＝別の面どうしの差が谷底の線に偽のたるみ（50 m 超）を作り、
// lineGroundW がそれを手前へ広げて線が尾根より前に出ていた
fn elevQm(ll: vec2f) -> f32 {
	if (F.fineP.z < 0.5) { return elevLine(ll); }
	return elevQ(ll);
}
// 線・overlay 塗りの標高の軽い版（F.fineP.z＝?lineelev・2026-11-07）：1＝elevQ と同じ格子量子化だが 4 隅を elev1（主アトラス 1 標本）で引く＝標本 16→4、
// 2＝elev1 そのまま＝標本 1（格子に乗らない＝線が地形の三角形の間で浮き沈みし得る）。0＝elevQ（従来）。
// 動機：Galaxy の滑走（京都→日本）で、線・塗りの頂点ごとの標高読み（elevQ＝elev×4＝近・遠・近景・足元で最大 16 標本）が地図の描画 125 ms のうち約 50 ms。
fn elevQ1(ll: vec2f) -> f32 {
	let G = F.ellP.y;
	if (G < 1.5) { return elev1(ll); }
	var win = F.mesh;
	if (F.nearP.x > 0.5) { let gn = (ll - F.nearBounds.xy) / F.nearBounds.zw; if (gn.x >= 0.0 && gn.x <= 1.0 && gn.y >= 0.0 && gn.y <= 1.0) { win = F.nearBounds; } }
	if (F.fineP.x > 0.5) { let gf = (ll - F.fineBounds.xy) / F.fineBounds.zw; if (gf.x >= 0.0 && gf.x <= 1.0 && gf.y >= 0.0 && gf.y <= 1.0) { win = F.fineBounds; } }
	let g = (ll - win.xy) / win.zw;
	if (g.x < 0.0 || g.x > 1.0 || g.y < 0.0 || g.y > 1.0) { return elev1(ll); }
	let N = G - 1.0;
	let gc = min(g * N, vec2f(N - 1e-4));
	let gi = floor(gc);
	let gf = gc - gi;
	let st = win.zw / N;
	let b0 = win.xy + gi * st;
	let h00 = elev1(b0);
	let h10 = elev1(b0 + vec2f(st.x, 0.0));
	let h01 = elev1(b0 + vec2f(0.0, st.y));
	let h11 = elev1(b0 + st);
	if (gf.x + gf.y < 1.0) { return h00 + gf.x * (h10 - h00) + gf.y * (h01 - h00); }
	return h11 + (1.0 - gf.x) * (h01 - h11) + (1.0 - gf.y) * (h10 - h11);
}
// 線・overlay 塗りの頂点が引く標高＝F.fineP.z（0 従来 elevQ／1 elevQ1／2 elev1）で選ぶ。uniform＝一様な分岐
fn elevL(ll: vec2f) -> f32 {
	if (F.fineP.z > 1.5) { return elev1(ll); }
	if (F.fineP.z > 0.5) { return elevQ1(ll); }
	return elevQ(ll);
}
// 経緯度（度）→ HEALPix の (面, x, y)（healpix.ts の lonLatToXYF と同じ式・f32・極の際は √6·sin(余緯度/2)）
${hpxLatWgsl("hpxLatG")}fn hpxXYF(ll: vec2f) -> vec3f {
	let lat = hpxLatG(clamp(ll.y, -90.0, 90.0)); let z = sin(lat * 0.017453292519943295);
	var tt = ll.x / 90.0; tt = tt - 4.0 * floor(tt / 4.0);
	var f: f32; var x: f32; var y: f32;
	if (abs(z) <= 0.6666667) {
		let jP = 0.5 + tt - 0.75 * z; let jM = 0.5 + tt + 0.75 * z; let ifp = floor(jP); let ifm = floor(jM);
		f = select(select(ifm + 8.0, ifp, ifp < ifm), ifp + 4.0, ifp == ifm); f = select(f, f - 4.0, ifp == ifm && ifp >= 4.0);
		x = jM - ifm; y = 1.0 - (jP - ifp);
	} else {
		let ntt = min(3.0, floor(tt)); let tp = tt - ntt;
		let tmp = 2.449489742783178 * sin((90.0 - abs(lat)) * 0.008726646259971648);
		let jP = tp * tmp; let jM = (1.0 - tp) * tmp;
		if (z > 0.0) { f = ntt; x = 1.0 - jM; y = 1.0 - jP; } else { f = ntt + 8.0; x = jP; y = jM; }
	}
	return vec3f(f, clamp(x, 0.0, 0.99999994), clamp(y, 0.0, 0.99999994));
}
// 地面の 1 枚（層 L・角 nc²）の角 (i, j) の標高 m（16 bit＝b＋st·q）
fn groundQ(L: u32, c: vec2i, b: f32, st: f32) -> f32 { return b + st * f32(textureLoad(gHArr, c, i32(L), 0).r); }
// 同じ 1 枚の (u, v)（0〜1）の高さ＝描いている格子と同じ三角形（セル (i, j) の対角は i＋j が偶数なら (0,0)-(1,1)）。
// 描く面は、画面のずれ 0.5 画素以内なら角を間引く（groundmesh.ts）。線はいつも全部の角の面を読む＝線の位置は間引きで動かない
fn groundTri(L: u32, nc: u32, u: f32, v: f32, b: f32, st: f32) -> f32 {
	let S = f32(nc - 1u); let gx = clamp(u, 0.0, 1.0) * S; let gy = clamp(v, 0.0, 1.0) * S;
	let i = min(floor(gx), S - 1.0); let j = min(floor(gy), S - 1.0); let fx = gx - i; let fy = gy - j;
	let c = vec2i(i32(i), i32(j));
	let h00 = groundQ(L, c, b, st); let h10 = groundQ(L, c + vec2i(1, 0), b, st);
	let h01 = groundQ(L, c + vec2i(0, 1), b, st); let h11 = groundQ(L, c + vec2i(1, 1), b, st);
	if (((c.x + c.y) & 1) == 0) {
		if (fx >= fy) { return h00 + fx * (h10 - h00) + fy * (h11 - h10); }
		return h00 + fy * (h01 - h00) + fx * (h11 - h01);
	}
	if (fx + fy <= 1.0) { return h00 + fx * (h10 - h00) + fy * (h01 - h00); }
	return h11 + (1.0 - fx) * (h01 - h11) + (1.0 - fy) * (h10 - h11);
}
// その点を覆う、出ている地面のタイルの面の高さ＝(高さ m, 在る 1/無い 0)。細かい段から順に表を引く
fn groundAt(ll: vec2f) -> vec2f {
	let hd = gHIdx[0]; if (hd.x == 0u || hd.y == 0u) { return vec2f(0.0, 0.0); }
	let q = hpxXYF(ll); let f = u32(q.x); let msk = hd.y - 1u;
	for (var o = 20; o >= 0; o--) {
		if ((hd.x & (1u << u32(o))) == 0u) { continue; }
		let n = f32(1u << u32(o)); let px = q.y * n; let py = q.z * n;
		let ix = u32(min(floor(px), n - 1.0)); let iy = u32(min(floor(py), n - 1.0)); let key = u32(o) | (f << 8u) | 65536u;
		var s = ((ix * 2654435761u) ^ (iy * 2246822519u) ^ (key * 3266489917u)) & msk;
		for (var k = 0u; k < 32u; k++) {
			let e = gHIdx[1u + 2u * s];
			if (e.x == 0u) { break; }
			if (e.x == key && e.y == ix && e.z == iy) { let q = gHIdx[2u + 2u * s]; return vec2f(groundTri(e.w & 65535u, e.w >> 16u, px - f32(ix), py - f32(iy), bitcast<f32>(q.x), bitcast<f32>(q.y)), 1.0); }
			s = (s + 1u) & msk;
		}
	}
	return vec2f(0.0, 0.0);
}
// その点を、出ている地面のタイルが覆っているか（表を引くだけ・高さは読まない＝gHArr を使わない）。groundAt と同じ引き方
fn groundHas(ll: vec2f) -> bool {
	let hd = gHIdx[0]; if (hd.x == 0u || hd.y == 0u) { return false; }
	let q = hpxXYF(ll); let f = u32(q.x); let msk = hd.y - 1u;
	for (var o = 20; o >= 0; o--) {
		if ((hd.x & (1u << u32(o))) == 0u) { continue; }
		let n = f32(1u << u32(o));
		let ix = u32(min(floor(q.y * n), n - 1.0)); let iy = u32(min(floor(q.z * n), n - 1.0)); let key = u32(o) | (f << 8u) | 65536u;
		var s = ((ix * 2654435761u) ^ (iy * 2246822519u) ^ (key * 3266489917u)) & msk;
		for (var k = 0u; k < 32u; k++) {
			let e = gHIdx[1u + 2u * s];
			if (e.x == 0u) { break; }
			if (e.x == key && e.y == ix && e.z == iy) { return true; }
			s = (s + 1u) & msk;
		}
	}
	return false;
}
// 線の頂点の標高：出ている地面のタイル（GPU が読む面）＞ 標高アトラス
fn elevLine(ll: vec2f) -> f32 { let g = groundAt(ll); if (g.y > 0.5) { return g.x; } return elevL(ll); }
`;

// ?gndfast=0 の逃げ道（perf plan P6）＝gndMix0 を旧順序（4 本標本化してから GD0.p.x で捨てる）へ機械変換する。renderer の mkMod が rOpts.gndFast===false の時だけ通す。
// 変換漏れ（原本の書式が変わった）は例外で知らせる＝黙って新順序のまま走らない
const GND_FAST_HEAD = "\tif (GD0.p.x < 0.5) { return col; }   // 地面アトラス無し＝標本化しない（perf plan P6・2026-09-27）。GD0 は var<uniform>＝一様な分岐＝以後の textureSample は合法。GL の gndMix と同順（旧＝4 本標本化してから捨てていた）\n";
const GND_SAMPLE_TAIL = "\tvar c3: vec4f; if (GD0.w3.z < 359.6) { c3 = textureSample(gndTex3, gndSamp, gndUV0(q3.xy, fx, GD0.p.y)); } else { c3 = textureSampleGrad(gndTex3, gndSamp, gndUV0(q3.xy, fx, GD0.p.y), gndGrad(dpdx(uv3)), gndGrad(dpdy(uv3))); }\n";
export function gndMixSlow(code: string): string {
	if (!code.includes("fn gndMix0(")) return code;   // FRAME を含まないモジュール（AO・深度の書き出し等）はそのまま
	if (!code.includes(GND_FAST_HEAD) || !code.includes(GND_SAMPLE_TAIL)) throw new Error("gndMixSlow: rewrite markers missing = the gndMix0 source format changed");   // runtime 文字列は英語（verify:regionless の和文の爪車）
	return code.replace(GND_FAST_HEAD, "").replace(GND_SAMPLE_TAIL, GND_SAMPLE_TAIL + "\tif (GD0.p.x < 0.5) { return col; }\n");
}

// 軽い標高（?elevcheap・LOW_MEM 既定）の特化＝`if (F.ellP.z > 0.5) { A } else { B }` を A だけに書き換える（2026-11-07 Galaxy のトレース：
// シェーダキャッシュ外れの初回は Mali の直列コンパイルが 6〜14 s で、線の VS（lineOff 2〜4 s・lineTest 1.7〜2.4 s）が最長＝両枝（elevQ×3＝elev 15 展開）を
// 捨てずに持つ分だけ重い。F.ellP.z は uniform＝実行時は片方しか走らないので絵は変わらない。elevcheap 無しの機械（desktop）は原本のまま＝gate の bit 同一を崩さない）。
// 書式が変わって 1 つも置き換わらなければ呼び手が気付けるよう件数を返す版（elevCheapWgslN）も出す
const ELEV_CHEAP_IF = /if \(F\.ellP\.z > 0\.5\) \{([^{}]*)\} else \{([^{}]*)\}/g;
export function elevCheapWgsl(code: string): string { return code.replace(ELEV_CHEAP_IF, (_m, a: string) => `{${a}}`); }
export function elevCheapWgslN(code: string): number { return (code.match(ELEV_CHEAP_IF) || []).length; }

// ?linedbg=語,語…（語の区切りは , か .・診断・既定は何もしない）＝線の頂点シェーダから仕事を 1 つずつ抜いて、端末の GPU 時間がどれに付くかを量る（2026-11-17・Mali は線の三角形 1000 個あたり 0.24 ms）。
// 絵は崩れる＝計測だけに使う。noelev＝頂点の標高を引かない・nolift＝深度の余白（標高 3 標本）を抜く・nogw＝四隅の地面の深さ（lineGroundW）を端点の深さに・
// nojoin＝端と継ぎの形を丸に倒す・none＝全頂点を画面の外へ（描かない＝頂点を運ぶだけの費用）。線の頂点シェーダを持たないモジュールはそのまま
const LINE_DBG: Record<string, [string, string][]> = {
	noelev: [["(elA + liftP)", "(liftP)"], ["(elB + liftP)", "(liftP)"]],
	nolift: [["\tif (liftZ > 0.0) {\n", "\tif (false) {\n"]],
	nogw: [["let wz = select(lineGroundW(relDb, la2, db, cdb, posS - toScreen(cdb)), lineGroundW(relDa, la1, da, cda, posS - toScreen(cda)), corner.x < 0.5);", "let wz = select(cdb.w, cda.w, corner.x < 0.5);"]],
	nojoin: [["\tif (P.lx.z > 0.5) {\n\t\tlet hp = hw0 * F.params.w;", "\tif (false) {\n\t\tlet hp = hw0 * F.params.w;"]],
	// joinfs0＝継ぎの計算は頂点でそのまま行い、画素の側だけ丸（capsule）に倒す＝継ぎの費用が頂点か画素かを分ける（絵は崩れる）
	joinfs0: [["o.jk = vec4f(ra.k, rb.k, ra.bev, rb.bev);", "o.jk = vec4f(0.0, 0.0, ra.bev, rb.bev);"]],
	// joinflag0＝旗を 0 にして継ぎの枝に入らない（診断）。joinold＝継ぎの向きを前後の点の投影から作る旧来の式へ戻す（2026-11-17 までの既定・逃げ道）
	joinflag0: [["\tlet la1 = F.origin + q1; let la2 = F.origin + q2;", "\tjf0 = 0u;\n\tlet la1 = F.origin + q1; let la2 = F.origin + q2;"]],
	joinold: [
		["struct LineEnd { k: f32, j: vec4f, bev: f32, ext: f32 };\nstruct RelD { r: vec3f, e: vec3f, n: vec3f };\nfn relD(dDeg: vec2f) -> RelD {\n\tlet da = dDeg.x * D2R; let db = dBeta(dDeg.y * D2R);\n\tlet sda = sinP(da); let sdb = sinP(db);\n\tlet sha = sinP(da * 0.5); let shb = sinP(db * 0.5);\n\tlet cdaM1 = -2.0 * sha * sha; let cdbM1 = -2.0 * shb * shb;\n\tlet cda = 1.0 + cdaM1; let cdb = 1.0 + cdbM1;\n\tlet ccM1 = cdaM1 + cdbM1 + cdaM1 * cdbM1;\n\tlet cLon = F.trig.x; let sLon = F.trig.y; let cLat = F.trig.z; let sLat = F.trig.w;\n\tvar o: RelD;\n\to.r = vec3f(cLat * cLon * ccM1 - cLat * sLon * cdb * sda - sLat * cLon * sdb * cda + sLat * sLon * sdb * sda, sLat * cdbM1 + cLat * sdb, cLat * sLon * ccM1 + cLat * cLon * cdb * sda - sLat * sLon * sdb * cda - sLat * cLon * sdb * sda);\n\to.e = D2R * vec3f(-cLat * cLon * sda * cdb - cLat * sLon * cdb * cda + sLat * cLon * sdb * sda + sLat * sLon * sdb * cda, 0.0, -cLat * sLon * sda * cdb + cLat * cLon * cdb * cda + sLat * sLon * sdb * sda - sLat * cLon * sdb * cda);\n\to.n = D2R * vec3f(-cLat * cLon * cda * sdb + cLat * sLon * sdb * sda - sLat * cLon * cdb * cda + sLat * sLon * cdb * sda, -sLat * sdb + cLat * cdb, -cLat * sLon * cda * sdb - cLat * cLon * sdb * sda - sLat * sLon * cdb * cda - sLat * cLon * cdb * sda);\n\treturn o;\n}\nfn jDir(c: vec4f, R: RelD, dq: vec2f) -> vec2f {\n\tlet dc = F.mvp * vec4f(R.e * dq.x + R.n * dq.y, 0.0);\n\tlet g = (dc.xy * c.w - c.xy * dc.w) / (c.w * c.w);\n\treturn vec2f(g.x * 0.5 * F.viewport.x, -g.y * 0.5 * F.viewport.y);\n}\n", "struct LineEnd { k: f32, j: vec4f, bev: f32, ext: f32 };\n"],
		["fn lineEnd(d0in: vec2f, sj: vec2f, d1in: vec2f, hp: f32, start: bool, link: u32) -> LineEnd {", "fn lineEnd(x: vec2f, jt: vec2f, y: vec2f, h: f32, hp: f32, start: bool, link: u32) -> LineEnd {"],
		["\tvar d0 = d0in; var d1 = d1in;\n", "\tlet sx = jScr(x, h); let sj = jScr(jt, h); let sy = jScr(y, h);\n\tvar d0 = sj.xy - sx.xy; var d1 = sy.xy - sj.xy;\n"],
		["if (l0 < 1e-4 || l1 < 1e-4) { return r; }", "if (sx.z * sj.z * sy.z < 0.5 || l0 < 1e-4 || l1 < 1e-4) { return r; }"],
		["\tr.j = vec4f(sj, N);\n", "\tr.j = vec4f(sj.xy, N);\n"],
		["\tlet RA = relD(q1); let RB = relD(q2); let rela = RA.r; let relb = RB.r;", "\tlet rela = deltaToRel(q1); let relb = deltaToRel(q2);"],
		["let ra = lineEnd(jDir(ca, RA, q1 - q0), toScreen(ca), jDir(ca, RA, q2 - q1), hp, true, lA);", "let ra = lineEnd(q0, q1, q2, ha, hp, true, lA);"],
		["let rb = lineEnd(jDir(cb, RB, q2 - q1), toScreen(cb), jDir(cb, RB, q3 - q2), hp, false, lB);", "let rb = lineEnd(q1, q2, q3, hb, hp, false, lB);"],
	],
	none: [["\tvar hw0 = halfPx; var off0 = offT; var q1 = p1; var q2 = p2;\n", "\tif (F.viewport.x > 0.0) { o.front = -1.0; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }\n\tvar hw0 = halfPx; var off0 = offT; var q1 = p1; var q2 = p2;\n"]],
};
export function lineDbgWgsl(code: string, words: string): string {
	if (!code.includes("fn lineGroundW(") || !code.includes("-> LineOut {")) return code;
	for (const w of words.split(/[,.]/)) for (const [a, b] of LINE_DBG[w] || []) {
		if (!code.includes(a)) console.warn(`[linedbg] ${w}: anchor not found, no effect in this module`);
		code = code.replace(a, b);
	}
	return code;
}

// 塗り（earcut 三角形・premultiplied）。FILL_VS/FILL_FS の移植：図郭外フォールバック水域（seaGate＝FS標高ゲート）。
// 直描きは 2D（地形なし）だけ＝3D の塗りは地面アトラスへ焼く（ATLAS_FILL_WGSL・2026-09-21）。かつての標高ドレープ・
// 水面リフト・水域の厳密対数深度（fsExact）は塗りには不要となり撤去。
export const FILL_WGSL = /* wgsl */`
${FRAME}
struct FillOut {
	@builtin(position) pos: vec4f,
	@location(0) color: vec4f,
	@location(1) front: f32,
	@location(2) fog: f32,
	@location(3) ll: vec2f,
	@location(4) pat: vec2f,   // fill-pattern（S-P1-4/5）＝模様の px（原点からの差＝メルカトルの px・縦は中ほどの緯度の cos で割る）
	@location(5) cuv: vec2f,   // COG uv（F.cogP＝f64 前計算係数×原点相対 dLL）
	@location(6) guv0: vec2f,  // 地面アトラス uv（前景/近/中/遠＝F.gnd0..3・同じ前計算）
	@location(7) guv1: vec2f,
	@location(8) guv2: vec2f,
	@location(9) guv3: vec2f,
};
@group(1) @binding(1) var patTex: texture_2d<f32>;   // fill-pattern（S-P1-4/5）＝記号帳の画像 1 枚（repeat）・模様の無い層は 1×1 の透明
@group(1) @binding(2) var patSamp: sampler;
@vertex fn vs(@location(0) a_delta: vec2f, @location(1) a_color: vec4f) -> FillOut {
	var o: FillOut;
	let dLL = a_delta + trLL(F.origin + a_delta);   // fill-translate（S-P1-4/5）＝原点相対 delta をずらす（md は a_tile を足した後）
	o.pat = vec2f(dLL.x, -dLL.y / cos((F.origin.y + dLL.y * 0.5) * D2R)) * P.lx.w;
	let ll = F.origin + dLL;                  // elev 参照用の絶対（粗くて可）
	let rel = deltaToRel(dLL);                // 頂点3D − 原点3D（小・正確）
	let dir = F.originPt + rel;               // 絶対単位球点（front/fog 用＝粗くて可）
	var p = F.clipT + F.mvp * vec4f(rel, 0.0);   // RTE：mvp*[w,1] を相殺なしで（海抜0の球面）
	p.z = logDepthZ(p.w);
	o.pos = p;
	o.color = a_color;
	if (P.pz.x > 0.5) { o.color = P.pzC; }   // ズーム連続の色（V-Ph3＝S-P1-2・paint 表の (b) 類は md の派生がここを差し替える）
	o.front = select(dot(dir, F.eye) - 1.0, 1.0, dot(F.eye, F.eye) < 1.0);
	o.fog = fogOf(dir);
	o.ll = ll;
	o.cuv = F.cogP.xy + dLL * F.cogP.zw;
	o.guv0 = F.gnd0.xy + dLL * F.gnd0.zw;
	o.guv1 = F.gnd1.xy + dLL * F.gnd1.zw;
	o.guv2 = F.gnd2.xy + dLL * F.gnd2.zw;
	o.guv3 = F.gnd3.xy + dLL * F.gnd3.zw;
	return o;
}
fn fillColor(in0: FillOut) -> vec4f {
	var in = in0;
	// 霧はフェードアウト（透明化）＝地平線の先の塗りが空に浮かない（glsl.js FILL_FS と同式）
	// ×P.p0.w＝グローバルα（シーン差し替えクロスフェード用。通常は1）
	var af = in.color.a * clamp(1.0 - 1.2 * in.fog, 0.0, 1.0) * P.p0.w;
	// 模様（S-P1-4/5）＝画像の色と α（MapLibre と同じく fill-color は読まない・fill-opacity は掛ける）。画像は前乗算で届く。P は uniform＝標本化は一様な分岐
	let pt = textureSample(patTex, patSamp, fract((P.patP.xy + in.pat) * P.patP.zw));
	if (P.patP.z > 0.0) { af *= pt.a; in.color = vec4f(select(vec3f(0.0), pt.rgb / max(pt.a, 1e-6), pt.a > 0.0), in.color.a); }
	if (af <= 0.003) { discard; }
	// p0.z＝1：地面アトラス（2D のラスタ重ね＝段彩・陰影・衛星画像）を混ぜない塗り（style の metadata "ortho:over-raster"・水が湖面の標高の色に染まらない・2026-12-17）。P は uniform＝一様な分岐
	if (P.p0.z > 0.5) { return vec4f(mix(cogTexMix0(in.color.rgb, in.cuv), F.fogColor, in.fog) * af, af); }
	return vec4f(mix(gndMix0(cogTexMix0(in.color.rgb, in.cuv), in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x), F.fogColor, in.fog) * af, af);   // ユーザ COG／地面アトラス（2D のラスタ重ね）＝塗りの上・線/建物/ラベルの下
}
@fragment fn fs(in: FillOut) -> @location(0) vec4f {
	if (in.front < -0.0015) { discard; }
	if (P.p0.x > 0.5 && elev(in.ll) > 0.0) { discard; }   // 図郭外＝陸は塗り残す（紙色+等高線に委ねる）
	return fillColor(in);
}
`;

// 線（capsule SDF・インスタンス6頂点）。LINE_VS/LINE_FS の移植：標高ドレープ（端点毎 df）＋接地リフト(P.p0.y)。
// corner=(end 0/1, side ±1) は頂点ステップ、p1/p2/color/half/off はインスタンスステップ。
// 端と継ぎ（S-P1-1）・破線（S-P1-3）・translate とぼかし（S-P1-4/5）は 2026-10-22 に gl の LINE_VARY／LINE_MAIN／LINE_FS から 1:1 で写した
// （層の値は P.lx/P.dashP/P.dashI/P.tr＝描く列の uniform）。基の署名は 6 属性（オーバーレイの線が使う）＝p0/p3/jf/dist は 0 の既定＝丸い端・丸い継ぎ・実線。
// 基図の classic は lineXWgsl（属性 6〜8 で前後の点と旗・距離）・md は mdLineWgsl（線分プールの隣のレコード）が LINEX の行を差し替える。
export const LINE_WGSL = /* wgsl */`
${FRAME}
struct LineOut {
	@builtin(position) pos: vec4f,
	@location(0) @interpolate(flat) a: vec2f,
	@location(1) @interpolate(flat) b: vec2f,
	@location(2) @interpolate(flat) halfw: f32,
	@location(3) sp: vec2f,
	@location(4) color: vec4f,
	@location(5) front: f32,
	@location(10) @interpolate(flat) ja: vec4f,   // 端 A の継ぎの切り口（二等分線）：点 xy・線分の側を向く法線 zw（S-P1-1）
	@location(11) @interpolate(flat) jb: vec4f,   // 端 B の同じ物
	@location(12) @interpolate(flat) jk: vec4f,   // 端の形 x＝A・y＝B（0 丸＝capsule・1 butt・2 square・3 miter・4 bevel・5 丸い継ぎ）・zw＝bevel の切り線の距離（符号＝外側の向き）
	@location(13) @interpolate(flat) dd: vec2f,   // 破線（S-P1-3）：始点の位相・線分の長さ（線幅の倍数）
	@location(14) @interpolate(flat) gp: vec2f,   // line-gradient（G-3）：始点・終点の進み（0..1）
	@location(6) fog: f32,
};
// 線の色の見本（G-3＝line-gradient の 256 段・RGBA8・前乗算しない）＝塗りの模様と同じ group(1) の binding 1/2（P.patP.x＝1 の層だけ読む・他は 1×1 の透明）。
// P.patP.x＝2 は line-pattern（G-4）＝模様の画像（塗りの模様と同じテクスチャ）・patP.y＝破線と同じ尺・patP.z＝層の line-opacity
@group(1) @binding(1) var ltTex: texture_2d<f32>;
@group(1) @binding(2) var ltSamp: sampler;
fn toScreen(c: vec4f) -> vec2f {
	let ndc = c.xy / c.w;
	return vec2f((ndc.x * 0.5 + 0.5) * F.viewport.x, (1.0 - (ndc.y * 0.5 + 0.5)) * F.viewport.y);
}
// 継ぎの 3 点を画面へ（高さは継ぎ目の高さで揃える＝継ぎ目を共有する 2 本の線分が同じ値を得る）。z＝1 なら有効（カメラの背後は 0）
fn jScr(p: vec2f, h: f32) -> vec3f {
	let rel = deltaToRel(p);
	let c = F.clipT + F.mvp * vec4f(rel + h * liftDir(F.origin + p, F.originPt + rel), 0.0);
	return vec3f(toScreen(c), select(1.0, 0.0, c.w <= 0.0));
}
// 太い線の四隅の深度＝その画素の下の地面（端点の接平面）の深さ（gl LINE_VARY の lineGroundW と同式・2026-11-06「傾けた高速道路の縁がギザギザ」）。
// 端点の深度のままだと手前側の縁が地形の深度テストに食われて波打つ。手前へ寄せるだけ（奥へは押さない）
fn lineGroundW(relW: vec3f, ll: vec2f, dAbs: vec3f, c: vec4f, off: vec2f) -> f32 {
	let up = normalize(liftDir(ll, dAbs));
	let t1 = normalize(cross(up, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(up.y) < 0.9)));
	let t2 = cross(up, t1);
	let e = 0.01 * wTrue(c.w);
	let c1 = F.clipT + F.mvp * vec4f(relW + e * t1, 0.0); let c2 = F.clipT + F.mvp * vec4f(relW + e * t2, 0.0);
	if (c1.w <= 0.0 || c2.w <= 0.0) { return c.w; }
	let s0 = toScreen(c); let d1 = toScreen(c1) - s0; let d2 = toScreen(c2) - s0;
	let det = d1.x * d2.y - d1.y * d2.x;
	if (abs(det) < 1e-3) { return c.w; }
	let a = (off.x * d2.y - off.y * d2.x) / det; let b = (d1.x * off.y - d1.y * off.x) / det;
	return max(c.w + min(a * (c1.w - c.w) + b * (c2.w - c.w), 0.0), c.w * 0.5);
}
// 継ぎの向きは、継ぎ目の点での「経緯度 1 度あたりの画面の動き」（投影の微分）から作る（2026-11-17）。前後の点を球面から投影し直すと 1 点あたり sin が 4 回かかり、
// Galaxy（4GB・Mali）では基図の線の GPU 時間の半分がそれだった（都心 z12：34 → 25 ms・絵は画素比較で同じ）。gl LINE_VARY の lineEnd は旧来の式のまま。?linedbg=joinold で旧来
// relD＝deltaToRel と同じ値（r）と、その経度・緯度 1 度あたりの変化（e・n）。三角関数は deltaToRel と同じ回数
// jDir＝点（clip＝c）から経緯度で dq 度だけ動いたときの画面の動き（px・y 下向き＝toScreen と同じ向き）
struct LineEnd { k: f32, j: vec4f, bev: f32, ext: f32 };
struct RelD { r: vec3f, e: vec3f, n: vec3f };
fn relD(dDeg: vec2f) -> RelD {
	let da = dDeg.x * D2R; let db = dBeta(dDeg.y * D2R);
	let sda = sinP(da); let sdb = sinP(db);
	let sha = sinP(da * 0.5); let shb = sinP(db * 0.5);
	let cdaM1 = -2.0 * sha * sha; let cdbM1 = -2.0 * shb * shb;
	let cda = 1.0 + cdaM1; let cdb = 1.0 + cdbM1;
	let ccM1 = cdaM1 + cdbM1 + cdaM1 * cdbM1;
	let cLon = F.trig.x; let sLon = F.trig.y; let cLat = F.trig.z; let sLat = F.trig.w;
	var o: RelD;
	o.r = vec3f(cLat * cLon * ccM1 - cLat * sLon * cdb * sda - sLat * cLon * sdb * cda + sLat * sLon * sdb * sda, sLat * cdbM1 + cLat * sdb, cLat * sLon * ccM1 + cLat * cLon * cdb * sda - sLat * sLon * sdb * cda - sLat * cLon * sdb * sda);
	o.e = D2R * vec3f(-cLat * cLon * sda * cdb - cLat * sLon * cdb * cda + sLat * cLon * sdb * sda + sLat * sLon * sdb * cda, 0.0, -cLat * sLon * sda * cdb + cLat * cLon * cdb * cda + sLat * sLon * sdb * sda - sLat * cLon * sdb * cda);
	o.n = D2R * vec3f(-cLat * cLon * cda * sdb + cLat * sLon * sdb * sda - sLat * cLon * cdb * cda + sLat * sLon * cdb * sda, -sLat * sdb + cLat * cdb, -cLat * sLon * cda * sdb - cLat * cLon * sdb * sda - sLat * sLon * cdb * cda - sLat * cLon * cdb * sda);
	return o;
}
fn jDir(c: vec4f, R: RelD, dq: vec2f) -> vec2f {
	let dc = F.mvp * vec4f(R.e * dq.x + R.n * dq.y, 0.0);
	let g = (dc.xy * c.w - c.xy * dc.w) / (c.w * c.w);
	return vec2f(g.x * 0.5 * F.viewport.x, -g.y * 0.5 * F.viewport.y);
}
// 端 1 つの形（gl LINE_VARY の lineEnd と同式＝MapLibre の LineBucket と同じ選び方）。x→jt→y＝前の点・この端・次の点（start＝始点の端）。
// link＝0：端（line-cap）・1：隣と継ぐ・2：閉じた環の継ぎ目（隣が並びの前後に無い＝丸に倒す）。
// 継ぎは二等分線で切る：j＝切り口（点・線分の側を向く法線）・bev＝bevel の切り線・ext＝四角形を端から伸ばす長さ
fn lineEnd(d0in: vec2f, sj: vec2f, d1in: vec2f, hp: f32, start: bool, link: u32) -> LineEnd {
	let cj = u32(P.lx.z);
	let capK = cj & 3u; let joinK = (cj >> 2u) & 3u; let ml = f32(cj >> 4u) / 8.0;
	var r: LineEnd; r.k = 0.0; r.j = vec4f(0.0); r.bev = 0.0; r.ext = hp + 1.0;
	if (link == 0u) {   // 端
		if (capK == 1u) { r.ext = 1.0; r.k = 1.0; return r; }   // butt＝端で切る（AA の 1px だけ伸ばす）
		r.k = select(0.0, 2.0, capK == 2u); return r;
	}
	if (link == 2u) { return r; }
	var d0 = d0in; var d1 = d1in;
	let l0 = length(d0); let l1 = length(d1);
	if (l0 < 1e-4 || l1 < 1e-4) { return r; }   // カメラの背後・画面で長さ 0＝丸（capsule）に倒す
	d0 = d0 / l0; d1 = d1 / l1;
	let sv = d0 + d1; let ls = length(sv);
	if (ls < 1e-3) { return r; }   // 折り返し（180°）＝丸に倒す
	let n = sv / ls;               // 二等分線の法線（前→次の向き）
	let N = select(-n, n, start);  // 線分の側を向く
	r.j = vec4f(sj, N);
	if (joinK == 0u) { r.k = 5.0; return r; }
	let c = dot(n, d1); let mlen = 1.0 / max(c, 1e-6);   // 曲がりの半角の cos・マイターの長さ（半幅の何倍）
	r.bev = sign(dot(d0 - d1, vec2f(-N.y, N.x))) * hp * c;   // 外の角どうしを結ぶ線＝二等分線の点から外へ hp·c
	// miter は限界を超えたら bevel・bevel は限界未満なら miter（見分けられない＝MapLibre と同じ）
	if (r.bev == 0.0 || select(mlen < ml, mlen <= ml, joinK == 1u)) { r.ext = hp * max(1.0, sqrt(max(mlen * mlen - 1.0, 0.0))) + 1.0; r.k = 3.0; return r; }
	r.k = 4.0; return r;
}
@vertex fn vs(
	@location(0) corner: vec2f,
	@location(1) p1: vec2f, @location(2) p2: vec2f,
	@location(3) col: vec4f, @location(4) halfPx: f32, @location(5) offT: vec3f, @location(9) hab: vec2f,
) -> LineOut {
	var o: LineOut;
	var hw0 = halfPx; var off0 = offT; var q1 = p1; var q2 = p2;
	var col0 = col; let hwD = select(hw0, P.pz.w, P.pz.y > 0.5);   // ズーム連続（V-Ph3＝S-P1-2・gl LINE_MAIN と同式）：破線の尺の線幅＝floor(z) の線幅（MapLibre の floorwidth）・差し替えない層は作ったタイルの z の値
	if (P.pz.y > 0.5) { hw0 = P.pz.z; }   // 今の z の線幅と色
	if (P.pz.x > 0.5) { col0 = P.pzC; }
	if (P.pzO.x > 0.5) { off0.x = P.pzO.y; }   // 今の z のずらし（破線の列は md の派生が P.tr.w＝同じ値を入れる）
	o.gp = select(vec2f(0.0), vec2f(col.x + col.y * 256.0, col.z + col.w * 256.0) * (255.0 / 65535.0), P.patP.x > 0.5 && P.patP.x < 1.5);   // line-gradient（G-3）＝色の語の 4 バイト → unorm16×2（gl LINE_MAIN と同式）
	var q0 = p1; var q3 = p2; var jf0 = 0u; var dist0 = 0.0;   // LINEX：端と継ぎの相手の点と旗・破線の距離（classic の X 派生と md の派生が差し替える）
	if (P.tr.z != 0.0) { let tr = trLL(F.origin + q1); q0 += tr; q1 += tr; q2 += tr; q3 += tr; }   // line-translate（S-P1-4/5）＝線分ごとに同じだけ（継ぎの相手も）
	let la1 = F.origin + q1; let la2 = F.origin + q2;   // elev 参照用の絶対（粗くて可）
	let RA = relD(q1); let RB = relD(q2); let rela = RA.r; let relb = RB.r;
	let da = F.originPt + rela; let db = F.originPt + relb;
	// ズーム連続の線幅を奥行きで絞る（2026-12-12 Kenji「遠くの方がオレンジ色一色に！」）：今の z の幅は画面の中央の距離（P.pzO.w＝camDist）での値＝それより遠い所は距離に反比例して細く、
	// 焼いた幅（タイルの段の z）より細くはしない。pzO.w＝0（未設定）は従来どおり画面のどこでも同じ px
	if (P.pz.y > 0.5 && P.pzO.w > 0.0) { hw0 = max(0.15, P.pz.z * clamp(P.pzO.w / max(distance(F.eye, 0.5 * (da + db)), 1e-9), 0.0, 1.0)); }   // 下限は焼いた幅でなく 0.15 px（Kenji「遠くに行っても道の幅が同じことが原因」）
	// その場所の z で層を出し入れ（2026-12-16 Kenji「タイルのレベルによる差の見た目を小さく」）：lz＝画面の中央の z＋log2(中央までの距離／この線分までの距離)。
	//   層の minzoom の 1 つ手前から minzoom まで薄く出す＝段の境目で細い道の量が跳ねない。P.lzF＝(始め, 終わり, 今の z, camDist)・y≤x は使わない
	// 線幅もその場所の z で（2026-12-16 Kenji「道の太さも重要」「太さはチルトで変わってないかも」）：今の z の幅×2^(g×(lz−z))・g＝style の線幅の z 1 つあたりの倍率の log2（描き手が今の z の前後で測る）。
	//   手前は style の線幅の z の傾きで太く（lz−z は +2 まで）・奥は距離に比例の絞りと style の細い方（下限 0.15 px）。上の距離に比例の絞りを置き換える
	if (P.lzW.y > 0.5 && P.pzO.w > 0.0) { let lzw = P.lzW.z + log2(P.pzO.w / max(distance(F.eye, 0.5 * (da + db)), 1e-9)); let dz = clamp(lzw - P.lzW.z, -8.0, 2.0); hw0 = max(0.15, P.pz.z * exp2(select(P.lzW.x * dz, min(P.lzW.x * dz, dz), dz < 0.0))); }   // 奥は距離に比例の絞り（2026-12-12「遠くがオレンジ一色」）より太くしない
	if (P.lzF.y > P.lzF.x) { let lz = P.lzF.z + log2(max(P.lzF.w, 1e-9) / max(distance(F.eye, 0.5 * (da + db)), 1e-9)); col0.a *= smoothstep(P.lzF.x, P.lzF.y, lz); }
	// 標高変位は地形と同じ距離フェード＝遠景の平ら化に追随（無いと地平線に「漂う点線の鎖」）
	let dfa = 1.0 - smoothstep(F.params.y * 0.8, F.params.y * 2.0, distance(F.eye, da));
	let dfb = 1.0 - smoothstep(F.params.y * 0.8, F.params.y * 2.0, distance(F.eye, db));
	// p0.y＜0＝深度だけのリフト（基図・利用者の vector の層＝gl LINE_MAIN と同式・2026-11-11「チルトを深くすると、基図と建物がズレる？」）：位置は地面のまま
	let liftP = max(P.p0.y, 0.0); let liftZ = abs(P.p0.y);
	// 端点の標高：焼いてあれば（hab＝m＋20000・0＝焼いていない）それを使う＝タイル単位の地面（EqualTiles の標高の RTIN）と同じ面・標高テクスチャを引かない
	var elA: f32; var elB: f32;   // 下の深度の余白でも使う（elevQr）
	if (hab.x > 1.0 && hab.y > 1.0) { elA = hab.x - 20000.0; elB = hab.y - 20000.0; } else { elA = elevLine(la1); elB = elevLine(la2); }   // 焼いていない線（トンネル以外）＝GPU が地面のタイルから読む
	let ha = (elA + liftP) * F.elevP.x * dfa;   // 案A（F.fineP.z＝?lineelev で軽い版）
	let hb = (elB + liftP) * F.elevP.x * dfb;
	let relWa = rela + ha * liftDir(la1, da); let relWb = relb + hb * liftDir(la2, db);   // 楕円体＝測地法線
	let wa = F.originPt + relWa; let wb = F.originPt + relWb;
	let ca = F.clipT + F.mvp * vec4f(relWa, 0.0);
	let cb = F.clipT + F.mvp * vec4f(relWb, 0.0);
	let fa = dot(da, F.eye) - 1.0; let fb = dot(db, F.eye) - 1.0;
	if (ca.w <= 0.0 || cb.w <= 0.0) {        // カメラ背後（var o はゼロ初期化済）
		o.front = -1.0; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o;
	}
	var sa = toScreen(ca); var sb = toScreen(cb);
	let d = sb - sa; let len = length(d);
	var dirS = vec2f(1.0, 0.0);
	if (len > 1e-6) { dirS = d / len; }
	let perp = vec2f(-dirS.y, dirS.x);   // 画面は y 下向き＝進行方向の右
	// line-offset（#49・glsl.js LINE_MAIN と同式）：端点を perp＋dir×t だけ（t＝角の継ぎ）
	let offPx = off0.x * F.params.w;
	sa += (perp + dirS * off0.y) * offPx; sb += (perp + dirS * off0.z) * offPx;
	let hw = hw0 * F.params.w + 1.0;      // +1px の AA/丸端余白
	// 端と継ぎ（S-P1-1）：丸でない層（P.lx.z≠0）だけ端ごとに形を決め、四角形を端から伸ばす長さ（eA・eB）を変える
	var eA = hw; var eB = hw;
	o.ja = vec4f(0.0); o.jb = vec4f(0.0); o.jk = vec4f(0.0);
	if (P.lx.z > 0.5) {
		let hp = hw0 * F.params.w;
		let lA = select(select(0u, 2u, (jf0 & 4u) != 0u), 1u, (jf0 & 1u) != 0u);   // JF_PREV／JF_RING_PREV（build.ts）
		let lB = select(select(0u, 2u, (jf0 & 8u) != 0u), 1u, (jf0 & 2u) != 0u);   // JF_NEXT／JF_RING_NEXT
		let ra = lineEnd(jDir(ca, RA, q1 - q0), toScreen(ca), jDir(ca, RA, q2 - q1), hp, true, lA);
		let rb = lineEnd(jDir(cb, RB, q2 - q1), toScreen(cb), jDir(cb, RB, q3 - q2), hp, false, lB);
		o.ja = ra.j; o.jb = rb.j; o.jk = vec4f(ra.k, rb.k, ra.bev, rb.bev); eA = ra.ext; eB = rb.ext;
	}
	// 破線（S-P1-3）：模様の位相は地面の長さ（z24 の px）を floor(zoom) の px にして線幅で割る＝MapLibre の tileRatio／floorwidth と同じ。
	// 線分の長さは経緯度から（縦は中点の緯度のメルカトル＝scene.ts の segLen24 と同式）
	o.dd = vec2f(0.0);
	if (P.dashP.y > 0.5 || P.patP.x > 1.5) {   // line-pattern（G-4）の横の位相も同じ（尺は P.patP.y）
		let my = (q2.y - q1.y) * D2R / cos((F.origin.y + (q1.y + q2.y) * 0.5) * D2R) / 6.2831853;
		o.dd = vec2f(dist0, length(vec2f((q2.x - q1.x) / 360.0, my)) * 4294967296.0) * (select(P.patP.y, P.dashP.w, P.dashP.y > 0.5) / max(2.0 * hwD, 1e-3));
	}
	var base = sb; var capSign = 1.0; var ext = eB;
	if (corner.x < 0.5) { base = sa; capSign = -1.0; ext = eA; }
	let posS = base + perp * (hw * corner.y) + dirS * (capSign * ext);
	o.a = sa; o.b = sb; o.halfw = hw0 * F.params.w; o.sp = posS;
	o.color = col0; o.front = min(fa, fb);
	o.fog = fogOf((wa + wb) * 0.5);
	// 端点の深度は対数系＝地形・建物と同じ深度空間（山岳ビューで尾根の向こうを遮蔽）
	// 深度だけの余白（gl LINE_MAIN と同式・2026-11-07）：画素は動かさず、深度テストの点だけ lift＋弦のたるみ（中点の地面−弦）だけ上げる＝市街地（lift>0）限定
	var relDa = relWa; var relDb = relWb; var cda = ca; var cdb = cb;
	if (liftZ > 0.0) {
		// 軽い標高（F.ellP.z＝?elevcheap・LOW_MEM 既定）は 3 点を 1 標本（elev1）で引く＝建物の頂点と同じ扱い。elevQ だと 1 頂点あたり
		// 標本 12×3 が足され、2026-11-07 Mali 実機で #997 公開後に基図 59 枚の最初の描画が 3.9 秒の GPU 待ちに戻った（bldrange=1.5 でも）。
		// 深度の余白は数 m 単位の話＝格子量子化（elevQ）でなく 1 標本でも縁の波打ちは抑えられる。?elevcheap=0 で従来（全機種の既定）
		var ga = 0.0; var gb = 0.0; var gm = 0.0;
		if (F.ellP.z > 0.5) { ga = elev1(la1); gb = elev1(la2); gm = elev1((la1 + la2) * 0.5); } else { ga = elevQr(la1, elA); gb = elevQr(la2, elB); gm = elevQm((la1 + la2) * 0.5); }
		let dz = 2.0 * liftZ - liftP + max(0.0, gm - 0.5 * (ga + gb));   // 地面から 2|lift|＋たるみ（位置のリフトの分は差し引く＝基図の深度は従来と同じ高さ）
		relDa = relWa + (dz * F.elevP.x * dfa) * liftDir(la1, da); relDb = relWb + (dz * F.elevP.x * dfb) * liftDir(la2, db);
		cda = F.clipT + F.mvp * vec4f(relDa, 0.0); cdb = F.clipT + F.mvp * vec4f(relDb, 0.0);
	}
	let wz = select(lineGroundW(relDb, la2, db, cdb, posS - toScreen(cdb)), lineGroundW(relDa, la1, da, cda, posS - toScreen(cda)), corner.x < 0.5);   // 四隅＝その下の地面の深さ（lineGroundW）
	let ndc = vec2f(posS.x / F.viewport.x * 2.0 - 1.0, 1.0 - posS.y / F.viewport.y * 2.0);
	o.pos = vec4f(ndc, log1pS(max(wTrue(wz), 1e-30)) * 1.4426950 * F.params.z * 0.5, 1.0);
	return o;
}
// 端の先の覆い（S-P1-1）：k＝端の形（jk）・e＝端からの距離（先へ正）・q＝端からの位置・j＝切り口・bev＝bevel の切り線。丸い形の時だけ dist（芯からの距離）を端の点からの距離に替える
fn lineTail(k: f32, e: f32, q: vec2f, j: vec4f, bev: f32, hw: f32, dist: ptr<function, f32>) -> f32 {
	if (k == 0.0 || k == 5.0) { *dist = length(q); return 1.0; }   // 丸い端・丸い継ぎ
	if (k == 1.0) { return clamp(0.5 - e * 2.0, 0.0, 1.0); }          // butt＝端で切る
	if (k == 2.0) { return clamp((hw - e) * 2.0 + 0.5, 0.0, 1.0); }   // square＝半幅だけ出す
	if (k == 4.0) { return clamp((abs(bev) - sign(bev) * dot(q, vec2f(-j.w, j.z))) * 2.0 + 0.5, 0.0, 1.0); }   // bevel＝外の角どうしを結ぶ線で切る
	return 1.0;   // miter＝切り口まで伸ばした帯そのもの
}
@fragment fn fs(in: LineOut) -> @location(0) vec4f {
	if (in.front < -0.0015) { discard; }
	let pa = in.sp - in.a; let ba = in.b - in.a;
	var dist = 0.0; var cov = 1.0;
	if (in.jk.x == 0.0 && in.jk.y == 0.0) {   // 丸い端・丸い継ぎ＝capsule（線分までの距離）
		let t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
		dist = length(pa - ba * t);
	} else {   // 端と継ぎ（S-P1-1）：継ぎは二等分線の向こうを捨てる（隣の線分の受け持ち＝同じ線で切るので隙も重なりも無い）
		// 切り口は画素の中心（framebuffer 座標＝左上原点・y 下向き＝toScreen と同じ向き）で測る＝補間した sp の三角形ごとの丸めの差で継ぎ目に二度塗り・塗り残しを出さない。
		// 線の上の画素（ちょうど 0）は始点の側（次の線分）が取る＝終点の側は 0 も捨てる
		let fp = in.pos.xy;
		if (in.jk.x >= 3.0 && dot(fp - in.ja.xy, in.ja.zw) < 0.0) { discard; }
		if (in.jk.y >= 3.0 && dot(fp - in.jb.xy, in.jb.zw) <= 0.0) { discard; }
		let L = length(ba);
		if (L < 1e-3 && (in.jk.x == 1.0 || in.jk.x == 2.0)) { discard; }   // 長さ 0 の線分の角い端＝描かない（MapLibre は重なった点を捨てる）
		var dir = vec2f(1.0, 0.0);
		if (L > 1e-6) { dir = ba / L; }
		let u = dot(pa, dir);
		dist = abs(dot(pa, vec2f(-dir.y, dir.x)));
		let hw0 = max(in.halfw, 0.5);
		// 端の先の位置は、継ぎなら切り口の点から（両隣で同じ点）・端なら自分の端点から
		if (u < 0.0) { cov = lineTail(in.jk.x, -u, in.sp - select(in.a, in.ja.xy, in.jk.x >= 3.0), in.ja, in.jk.z, hw0, &dist); }
		else if (u > L) { cov = lineTail(in.jk.y, u - L, in.sp - select(in.b, in.jb.xy, in.jk.y >= 3.0), in.jb, in.jk.w, hw0, &dist); }
	}
	// 破線（S-P1-3）：画素の線に沿う位相 x を模様の周期に畳み、線の区間までの距離で切る。butt・square＝区間の端で切る（MapLibre の addRegularDash）・
	// round＝区間の芯からの距離を半幅で丸く切る（長さ 0 の線＝点・MapLibre の addRoundDash）。線分の外（端と継ぎ）は端点の位相のまま
	if (P.dashP.y > 0.5) {
		let Ls = length(ba);
		var k = 0.0;
		if (Ls > 1e-3) { k = in.dd.y / Ls; }   // 線幅の倍数／画素（地面の尺＝傾いた画面では縮む＝MapLibre と同じ）
		if (k > 1e-7) {
			var x = in.dd.x + clamp(dot(pa, ba / Ls), 0.0, Ls) * k;
			x -= P.dashP.x * floor(x / P.dashP.x);
			var s = -1e9;   // 線の区間までの符号つき距離（画素・内が正）
			for (var i = 0; i < 4; i++) {
				if (f32(i) >= P.dashP.y) { break; }
				var ab = P.dashI1.zw;
				if (i == 0) { ab = P.dashI0.xy; } else if (i == 1) { ab = P.dashI0.zw; } else if (i == 2) { ab = P.dashI1.xy; }
				for (var m = -1; m <= 1; m++) {
					let xm = x + f32(m) * P.dashP.x;
					if (P.dashP.z > 0.5) { s = max(s, -length(vec2f(max(max(ab.x - xm, xm - ab.y), 0.0) / k, dist))); }
					else { s = max(s, min(xm - ab.x, ab.y - xm) / k); }
				}
			}
			if (P.dashP.z > 0.5) { dist = -s; } else { cov *= clamp(s * 2.0 + 0.5, 0.0, 1.0); }
		}
	}
	// 細線のシャープ化（glsl.js LINE_FS と同式）：幾何幅±0.5px保証＋細さはカバレッジ・フェザー半減
	let hw = max(in.halfw, 0.5);
	var edge = clamp((hw - dist) * 2.0 + 0.5, 0.0, 1.0);
	// ぼかし（S-P1-4/5）：line-blur＝縁（＋半画素）から内へ blur＋1 画素で線形（MapLibre の blur2）・circle-blur＝半径の (1−blur) から縁へ smoothstep（MapLibre の circle）
	if (P.lx.x > 0.0) { edge = select(clamp((hw + 0.5 - dist) / (P.lx.x + 1.0), 0.0, 1.0), 1.0 - smoothstep(hw * (1.0 - P.lx.x), hw, dist), P.lx.y > 0.5); }
	let alpha = edge * cov * min(in.halfw * 2.0, 1.0);
	if (alpha <= 0.0) { discard; }
	// line-gradient（G-3・gl LINE_FS と同式）：画素の進み＝線分の上の位置で始点・終点の進みを補う → 見本の 256 段の真ん中を引く（Level＝一様な流れを要さない）
	var lc = in.color;
	if (P.patP.x > 1.5) {   // line-pattern（G-4・gl LINE_FS と同式）：横＝線に沿う位相（floor(zoom) の線幅の倍数）×画像の高さ÷幅、縦＝線の幅（右が下）。線分の外（端と継ぎ）は位相を延ばす＝隣の線分と続く。line-color は読まない
		let Ls = length(ba);
		var k = 0.0;
		if (Ls > 1e-3) { k = in.dd.y / Ls; }
		let ts = vec2f(textureDimensions(ltTex, 0));
		let x = in.dd.x + dot(pa, ba) / max(Ls, 1e-6) * k;
		let sd = select(0.0, dot(pa, vec2f(-ba.y, ba.x)) / max(Ls, 1e-6), Ls > 1e-6);
		let t = textureSampleLevel(ltTex, ltSamp, vec2f(fract(x * ts.y / ts.x), clamp(0.5 + sd / (2.0 * max(in.halfw, 0.5)), 0.5 / ts.y, 1.0 - 0.5 / ts.y)), 0.0);
		lc = vec4f(select(vec3f(0.0), t.rgb / max(t.a, 1e-6), t.a > 0.0), t.a * P.patP.z);
	} else if (P.patP.x > 0.5) { lc = textureSampleLevel(ltTex, ltSamp, vec2f(mix(in.gp.x, in.gp.y, clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0)) * (255.0 / 256.0) + 0.5 / 256.0, 0.5), 0.0); }
	let a = lc.a * alpha * clamp(1.0 - 1.2 * in.fog, 0.0, 1.0) * P.p0.w;   // p0.w＝クロスフェード×基図の濃さ
	if (a <= 0.003) { discard; }
	let ga = a * P.p0.w;   // ×グローバルα（クロスフェード用・通常1）
	return vec4f(mix(lc.rgb, F.fogColor, in.fog) * ga, ga);
}
`;

// 地形サーフェス（TERRAIN_VS/FS の移植）：標高変位した格子メッシュ・hillshade は FS per-pixel（前方差分・
// texel歩幅）・海〜低地は透明化・遠景は距離フェードで平ら化・標高ティント（hypso）。深度は書く（尾根の遮蔽）。
// 全球ハイプソ（gl/glsl.js WORLD_HYPSO の1:1移植・純関数＝バインド無し）：標高×気候の cross-blend。
// clim＝気候場テクスチャの (乾燥度, 極地) サンプル値（呼び出し側が自前バインドで引く）。hasClim=0 は
// 緯度近似フォールバック（気候場未着の1-2フレーム用）。逆順 smoothstep は 1-smoothstep(正順) へ書換済（WGSL未定義）。
const WORLD_HYPSO_WGSL = /* wgsl */`
// テーマパレット（正準既定＝worldpal.js・view.worldHypso で部分上書き）。struct はここ・var<uniform> WP は
// 注入先モジュールが自分の group/binding で宣言（globe=group(0)binding(4)・terrain=group(2)binding(2)＝同一バッファ）。
// vec3 は align16 の踏み抜き防止で全部 vec4f（rgb のみ使用・grat だけ w=α係数）＝12×vec4f=192B
struct WorldPal {
	lowHumid: vec4f, lowArid: vec4f,   // 低地 湿潤/乾燥
	midHumid: vec4f, midArid: vec4f,   // 〜400m 湿潤/乾燥
	ramp1: vec4f, ramp2: vec4f, peak: vec4f, snow: vec4f,   // 400-1300 / 1300-2800 / 2800-4800 / 氷床
	belowSea: vec4f,   // wdepr 専用＝海面下の締め（乗算ティント）
	grat: vec4f,       // レチクル rgb＋α係数
	hpx: vec4f,        // EqualTiles の段彩の絵（set("hpxHypso")）＝(在る 1・写実の色の段つき 2／無い 0, 粗さの段, 面の絵の幅 ÷ 枠, 縁取り ÷ 枠)。在る間は気候場の枠にその絵が張ってある
	hpxLow: vec4f,     // 同・低地の色（海面下の陸＝wdepr が塗る色）・w＝写実の色の割合（0〜1）
};
// EqualTiles の段彩の絵の上の位置（2026-12-03）：経緯度（度）→ HEALPix の面と面内の (x, y)（healpix.ts の locToXYF と同じ式）→ 面を 4×3 に並べた絵の uv（hpxhypso.ts の hpxHypsoAtlasUV と同じ式）。
// 絵は面の (x, y) のまま持つ＝経緯度の格子へ直さない。面の縁は縁取り（縁の画素を伸ばした帯）で止まる＝隣の面の色は混ざらない
${hpxLatWgsl()}fn hpxHypsoUV(ll: vec2f) -> vec2f {
	let z = sin(hpxLat(clamp(ll.y, -90.0, 90.0)) * 0.017453292519943295);
	let za = abs(z);
	var tt = ll.x / 90.0; tt = tt - 4.0 * floor(tt / 4.0);
	var face = 0.0; var x = 0.0; var y = 0.0;
	if (za <= 0.6666666666666666) {   // 赤道帯
		let jP = 0.5 + tt - 0.75 * z; let jM = 0.5 + tt + 0.75 * z;
		let ifp = floor(jP); let ifm = floor(jM);
		if (ifp == ifm) { face = 4.0 + (ifp - 4.0 * floor(ifp / 4.0)); } else if (ifp < ifm) { face = ifp; } else { face = ifm + 8.0; }
		x = jM - ifm; y = 1.0 - (jP - ifp);
	} else {   // 極の冠
		let ntt = min(3.0, floor(tt)); let tp = tt - ntt; let tmp = sqrt(3.0 * (1.0 - za));
		let jP = tp * tmp; let jM = (1.0 - tp) * tmp;
		if (z > 0.0) { face = ntt; x = 1.0 - jM; y = 1.0 - jP; } else { face = ntt + 8.0; x = jP; y = jM; }
	}
	let row = floor(face / 4.0); let col = face - 4.0 * row;
	return vec2f((col + WP.hpx.w + clamp(x, 0.0, 1.0) * WP.hpx.z) * 0.25, (row + WP.hpx.w + clamp(y, 0.0, 1.0) * WP.hpx.z) / 3.0);
}
fn wetBox(ll: vec2f, b: vec4f) -> f32 {   // b=(lon0,lon1,lat0,lat1)・縁3°ソフト
	return smoothstep(b.x - 3.0, b.x + 3.0, ll.x) * (1.0 - smoothstep(b.y - 3.0, b.y + 3.0, ll.x))
	     * smoothstep(b.z - 3.0, b.z + 3.0, ll.y) * (1.0 - smoothstep(b.w - 3.0, b.w + 3.0, ll.y));
}
fn worldHypsoColor(e: f32, ll: vec2f, clim: vec2f, hasClim: f32) -> vec3f {
	let latD = ll.y;
	var arid: f32; var pol: f32;
	if (hasClim > 0.5) {
		arid = clim.x; pol = clim.y;
	} else {
		let al = abs(latD);
		arid = smoothstep(10.0, 17.0, al) * (1.0 - smoothstep(32.0, 45.0, al));
		var wet = wetBox(ll, vec4f(95.0, 148.0, 17.0, 40.0));
		wet = max(wet, wetBox(ll, vec4f(118.0, 150.0, 40.0, 55.0)));
		wet = max(wet, wetBox(ll, vec4f(-100.0, -70.0, 24.0, 40.0)));
		wet = max(wet, wetBox(ll, vec4f(-63.0, -35.0, -35.0, -15.0)));
		wet = max(wet, wetBox(ll, vec4f(74.0, 95.0, 8.0, 30.0)));
		arid = arid * (1.0 - wet);
		pol = 1.0 - smoothstep(-64.0, -58.0, latD);
	}
	let lowc = mix(WP.lowHumid.rgb, WP.lowArid.rgb, arid);
	let midc = mix(WP.midHumid.rgb, WP.midArid.rgb, arid);
	var c = mix(lowc, midc, smoothstep(0.0, 400.0, e));
	c = mix(c, WP.ramp1.rgb, smoothstep(400.0, 1300.0, e));
	c = mix(c, WP.ramp2.rgb, smoothstep(1300.0, 2800.0, e));
	c = mix(c, WP.peak.rgb, smoothstep(2800.0, 4800.0, e));
	let snow = pol + smoothstep(56.0, 62.0, latD) * smoothstep(1100.0, 1900.0, e);
	c = mix(c, WP.snow.rgb, clamp(snow, 0.0, 1.0));
	return mix(c, vec3f(dot(c, vec3f(0.299, 0.587, 0.114))), 0.10);
}
fn climUV(ll: vec2f) -> vec2f { return vec2f(fract(ll.x / 360.0 + 0.5), 0.5 - ll.y / 180.0); }   // 経度は一周で折り返す（原点相対の経度は ±180 を越えうる）
`;

// 遠い平野（2026-12-19 Kenji「もう少し狭く、少し色をつけ、フォグをかけ、目立たないように」）：道を描かない奥の平野は紙の色（ほぼ白）だけになり、青い海と緑の山の間で白い帯に見えた。
// 紙の色の画素だけを、霧が掛かり始める所から淡い緑へ寄せる（farLowland）。水は色で、山は高さで外す＝山は今までどおり残る。
// 地形（TERRAIN_WGSL とタイルの地面）と球の床（GLOBE_WGSL＝低地で地形が透ける所）が同じ式を使う＝境目が出ない。球の床には地形の霧が無かったので、床だけここで霧も掛ける（半分まで＝陸が海に見えない）。k＝0 は恒等
const FAR_LOW_WGSL = /* wgsl */`
fn farLowland(c: vec3f, fog: f32, k: f32) -> vec3f {
	return mix(c, vec3f(0.78, 0.84, 0.73), 0.75 * k * smoothstep(0.73, 0.84, min(c.r, min(c.g, c.b))) * smoothstep(0.0, 0.35, fog));
}`;

export const TERRAIN_WGSL = /* wgsl */`
${FRAME}
const TERR_HIDE_UNDER_GROUND = true;   // 地面のタイルが出ている所はアトラスの地形を描かない（?groundatlas=1 で false・renderer の mkMod）
// 地面の照明（setGroundLighting・Cesium の globe.enableLighting・2026-10-26）：経緯度（deg）の点の東・北・上（世界軸＝ECEF の (x, z, y)）での lambert。
//   cg＝xyz 光へ向く単位ベクトル（世界）・w 0 無し／1 地形の法線（gEN＝勾配 東・北 m/m）／2 楕円体の上向き。cgP＝(倍率, 足す値, 効き 0..1＝距離のフェード済み, 大気の夜側の明るさ)
fn cgLambert(ll: vec2f, gEN: vec2f, cg: vec4f, cgP: vec4f) -> f32 {
	let lr = ll * 0.017453292519943295;
	let cl = cos(lr.y); let sl = sin(lr.y); let co = cos(lr.x); let so = sin(lr.x);
	let L = vec3f(dot(cg.xyz, vec3f(-so, 0.0, co)), dot(cg.xyz, vec3f(-sl * co, cl, -sl * so)), dot(cg.xyz, vec3f(cl * co, sl, cl * so)));
	let n = select(normalize(vec3f(-gEN, 1.0)), vec3f(0.0, 0.0, 1.0), cg.w > 1.5);
	let diff = clamp(max(dot(n, L), 0.0) * cgP.x + cgP.y, 0.0, 1.0);
	return mix(1.0, diff, cgP.z);
}
${WORLD_HYPSO_WGSL}
${CS_ATMO_WGSL}
// 気候場（全球ハイプソの cross-blend）＝terrain 専用 group(2)。未着は dummy（hasClim=P.p2.z=0 で不使用）
${FAR_LOW_WGSL}
@group(2) @binding(0) var climTex: texture_2d<f32>;
@group(2) @binding(1) var climSamp: sampler;
@group(2) @binding(3) var gmRamp: texture_2d<f32>;   // 地面の材質のランプ（n×1・無ければ dummy＝P.tr.x=0 で不使用）
${GM_WGSL("gmColor", "gmRamp", "climSamp")}
@group(2) @binding(2) var<uniform> WP: WorldPal;   // 世界パレット＝globe 側 binding(4) と同一バッファ（同色契約）
fn tHpxHypso(ll: vec2f) -> vec3f {   // EqualTiles の段彩の絵（気候場の枠に張ってある・WP.hpx.x が門）。粗さの段は 2 段を混ぜる（標本器は段の間を補間しない）
	var uv = hpxHypsoUV(ll); let l0 = floor(WP.hpx.y); let f = WP.hpx.y - l0;
	if (WP.hpx.x < 1.5) { return mix(textureSampleLevel(climTex, climSamp, uv, l0), textureSampleLevel(climTex, climSamp, uv, l0 + 1.0), f).rgb; }
	// 写実の色の段つき（絵は 4×6＝上 3 段が地図の色・下 3 段が写実の色）。WP.hpxLow.w＝写実の割合（引くほど 1）
	uv.y = uv.y * 0.5; let k = WP.hpxLow.w; var c = vec3f(0.0);
	if (k < 0.999) { c = mix(textureSampleLevel(climTex, climSamp, uv, l0), textureSampleLevel(climTex, climSamp, uv, l0 + 1.0), f).rgb; }
	if (k > 0.001) { let u2 = uv + vec2f(0.0, 0.5); c = mix(c, mix(textureSampleLevel(climTex, climSamp, u2, l0), textureSampleLevel(climTex, climSamp, u2, l0 + 1.0), f).rgb, k); }
	return c;
}
struct TerrOut {
	@builtin(position) pos: vec4f,
	@location(0) ll: vec2f,
	@location(1) front: f32,
	@location(2) fog: f32,
	@location(3) h: f32,
	@location(4) cuv: vec2f,   // COG uv（terrain slot の F.cogP＝メッシュ窓→bbox の f64 前計算係数×a_uv）
	@location(5) guv0: vec2f,  // 地面アトラス uv（前景/近/中/遠＝F.gnd0..3）
	@location(6) guv1: vec2f,
	@location(7) guv2: vec2f,
	@location(12) csFog: vec4f,   // Cesium の霧（頂点で色と量・csFogV）＝派生（影 9・切り抜き 10〜11・cw 15）と重ならない番号
	@location(8) guv3: vec2f,
};
// 画素の地上寸法(m)の目安＝緯度の画面微分（fwidth＝x/y 両方向の和・方位に依らず拾う）。経度は使わない：
// 絶対経度の f32 刻み（135°で 1.7m）が深ズームの画素と同オーダー＝揺れる。緯度は 0.4m 刻み・深ズームは下限 2m に埋もれる
fn terrMpp(ll: vec2f) -> f32 { return fwidth(ll.y) * ${MDEG}; }
@vertex fn vs(@location(0) a_uv: vec2f) -> TerrOut {
	var o: TerrOut;
	let a_ll = F.mesh.xy + F.mesh.zw * a_uv;   // 単位格子 uv→絶対 lon/lat（頂点属性でなく uniform 窓＝窓替えで作り直さない）
	let dDeg = a_ll - F.origin;               // 原点相対 (deg)。renderer は main シーン原点を渡す
	let rel = deltaToRel(dDeg);
	let dir = F.originPt + rel;
	// 遠景は変位を距離フェードで平ら化＝grazing で粗い格子が縦壁に見えるのを消す（glsl.js と同式）
	let df = 1.0 - smoothstep(F.params.y * 0.8, F.params.y * 2.0, distance(F.eye, dir));
	let h = elev(a_ll) * df;
	o.h = h;
	o.ll = a_ll;
	o.cuv = F.cogP.xy + a_uv * F.cogP.zw;
	o.guv0 = F.gnd0.xy + a_uv * F.gnd0.zw;
	o.guv1 = F.gnd1.xy + a_uv * F.gnd1.zw;
	o.guv2 = F.gnd2.xy + a_uv * F.gnd2.zw;
	o.guv3 = F.gnd3.xy + a_uv * F.gnd3.zw;
	let relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線
	o.front = select(dot(dir, F.eye) - 1.0, 1.0, dot(F.eye, F.eye) < 1.0);
	o.fog = fogOf(F.originPt + relW);
	o.csFog = csFogV(F.eye * CS_R, (F.originPt + relW) * CS_R, F.farP.w, F.cg.xyz, select(-1.0, 1.0, F.cg.w > 0.5 && F.cgP.w >= 0.0));
	var p = F.clipT + F.mvp * vec4f(relW, 0.0);
	p.z = logDepthZ(p.w);
	o.pos = p;
	return o;
}
@fragment fn fs(in: TerrOut) -> @location(0) vec4f {
	let mpp = terrMpp(in.ll);   // 画素の地上寸法(m)＝下の低地フェード帯の上端。微分は discard より前（一様制御フロー）
	if (in.front < -0.0015) { discard; }   // 接線より少し先まで許容＝地平線に頭を出す高山。遮蔽は深度とフォグ
	if (F.farP.z > 0.5 && F.farP.z < 1.5) {   // 遠景メッシュパス：近窓の内側は近メッシュの担当＝discard（縁の連続は elev() が保証）
		let uvN = (in.ll - F.elevBounds.xy) / F.elevBounds.zw;
		if (uvN.x >= 0.0 && uvN.x <= 1.0 && uvN.y >= 0.0 && uvN.y <= 1.0) { discard; }
	}
	if (F.farP.z < 0.5 && F.nearP.x > 0.5) {   // 主パス：近景層の窓の内側は近景メッシュパス（farP.z=2）の担当＝discard（縁の連続は elevNear の溶かし）
		let uvF = (in.ll - F.nearBounds.xy) / F.nearBounds.zw;
		if (uvF.x >= 0.0 && uvF.x <= 1.0 && uvF.y >= 0.0 && uvF.y <= 1.0) { discard; }
	}
	if (F.farP.z > 1.5 && F.farP.z < 2.5 && F.fineP.x > 0.5) {   // 近景メッシュパス：足元層の窓の内側は足元メッシュパス（farP.z=3）の担当＝discard
		let uvG = (in.ll - F.fineBounds.xy) / F.fineBounds.zw;
		if (uvG.x >= 0.0 && uvG.x <= 1.0 && uvG.y >= 0.0 && uvG.y <= 1.0) { discard; }
	}
	// 標高アトラスの地形（主・遠景・近景・足元のパス＝farP.z 0〜3）は、タイルの地面が欲しい所を穴なく覆っていない時の埋め草。
	// 覆っている所（出ている地面のタイルがある所）は描かない＝欠けた所だけに出す。画面全体に描くと、下げてあるアトラスの陸が
	// 海の上へずれた二重像になり、タイル 1 枚が届くまでの 1 コマだけ海岸がちらついた（2026-12-20・宇和島 75°・M5 で 5 回とも一致）。
	// タイルの地面のパス（farP.z＝4）はこの FS を写して使う＝対象外。?groundatlas=1（比べる用）は renderer が const を false に替える
	if (TERR_HIDE_UNDER_GROUND && F.farP.z < 3.5 && groundHas(in.ll)) { discard; }
	// 海〜低地は地形を透明化し海岸線は精細なベクタに委ねる（粗いメッシュの海岸の崖・平野ノイズを消す）。
	// 帯の上端＝画素 2 個分の標高（1〜100m）：透けた先は海抜0の球の床（同じ地面アトラスを貼る）＝チルトで
	// h·tanθ ずれた二重像になる（京都 40m×60° で堀が 70m ずれて水色の四角が浮く）。ずれが 2px 未満の高さでだけ透かす＝
	// 低ズーム（1px≧50m）は従来の 1〜100m のまま・寄るほど帯が縮む。gl/glsl.js TERRAIN_FS と同式。
	let t = select(smoothstep(1.0, clamp(2.0 * mpp, 2.0, 100.0), in.h), 1.0, F.elevP.w > 0.5);   // 負の標高をそのまま描く DEM（CWT の楕円体高・海底）＝フェード無し（gl TERRAIN_FS u_terrNeg と同じ）
	if (t <= 0.0) { discard; }
	// 北西光の hillshade（前方差分）。歩幅＝アトラス1texel（下限0.004°≈R10 texel＝遠層域の歩幅としても妥当）
	let tsz = vec2f(textureDimensions(elevTex, 0));
	var d = max(0.004, F.elevBounds.w / tsz.y);
	var dTex = F.elevBounds.w / tsz.y;   // アトラス 1 texel（勾配・材質用）
	var shadeK = 1.0;
	let h0 = elev(in.ll);
	if (F.farP.z > 1.5) {   // 近景メッシュパス：歩幅は近景層の 1 texel（下限 0.004° を外す）・陰影の利得は歩幅比で揃える（gl と同式）
		// ただし r16float の刻み q（1024〜2048 m で 1 m）の 32 倍を下限に＝1 texel 差分が丸め 1 段を勾配に化けさせて粒々の陰影になった（2026-10-31・MapLibre 例 adding-3d-models-using-threejs-on-terrain）。低地（q≤1/32 m）は 1 texel のまま
		let q = exp2(floor(log2(max(abs(h0), 1.0))) - 10.0);
		let nbw = select(F.nearBounds.w, F.fineBounds.w, F.farP.z > 2.5);   // 足元メッシュパス（3）は足元層の 1 texel
		dTex = max(nbw / f32(textureDimensions(nearElevTex, 0).y), q * 32.0 / ${MDEG});
		shadeK = 0.004 / max(dTex, 1e-6); d = dTex;
	}
	let hx = elev(in.ll + vec2f(d, 0.0)) - h0;
	let hy = elev(in.ll + vec2f(0.0, d)) - h0;
	var shade = clamp(0.82 + (-hx + hy) * 0.0007 * shadeK, 0.45, 1.15);
	var cgK = 1.0;   // 地面の照明（Cesium）＝北西の陰影の代わりに太陽の lambert を画像ごと掛ける
	let gmDh = fwidth(h0);   // 地面の材質の等高線＝標高の画素差（一様な制御の流れで）
	var gmEN = vec2f(0.0);   // 勾配（東・北 m/m）＝地面の照明と材質（傾斜・方位）が使う。アトラスの 1 texel 差分（陰影の 0.004° の下限を使わない＝近景の急斜面が鈍らない）
	if (F.cg.w > 0.5 || P.tr.x > 1.5) {
		let dL = dTex; let hxL = elev(in.ll + vec2f(dL, 0.0)) - h0; let hyL = elev(in.ll + vec2f(0.0, dL)) - h0;
		gmEN = vec2f(hxL / (dL * ${MDEG} * max(cos(in.ll.y * 0.017453292519943295), 0.01)), hyL / (dL * ${MDEG}));
	}
	if (F.cg.w > 0.5) { shade = 1.0; cgK = cgLambert(in.ll, gmEN, F.cg, F.cgP); }
	// 標高ティント：land を高所ほど hypso 色へ寄せる（テーマのノブ・未指定は量0で恒等）。陰影の前
	var landC = mix(P.p0.rgb, P.p1.rgb, clamp(h0 * P.p2.x, 0.0, 1.0) * P.p1.w);
	// 全球ハイプソ（低ズーム帯・p2.y=出現度/p2.z=hasClim）＝globe パスと同色でピッチ不変（gl 側と同式）
	if (P.p2.y > 0.001) {
		// EqualTiles の段彩の絵＝球の床（globe）と同じ絵・同じ位置。球の床は絵を貼るだけ（陰影は絵に焼いてある）＝ここの陰影も出現度のぶん外す
		//（外さないと平地でも 0.82 倍＝傾けた瞬間に陸が暗くなった・2026-12-03 実機）
		if (WP.hpx.x > 0.5) { landC = mix(landC, tHpxHypso(in.ll), P.p2.y); shade = mix(shade, 1.0, P.p2.y); }
		else {
			let clim = textureSampleLevel(climTex, climSamp, climUV(in.ll), 0.0).rg;
			landC = mix(landC, worldHypsoColor(h0, in.ll, clim, P.p2.z), P.p2.y);
		}
	}
	// 陰影の立ち上がりは従来の 1〜100m 帯のまま（低地＝陰影なしの紙色）：不透明化した分（t≧tS）を「床と同色＝陰影なし」で埋める
	// ＝ t·X + (1−t)·床 が旧 tS·地形 + (1−tS)·床 と一致（床≈landC）。低ズーム（t＝tS）は旧式と恒等
	let tS = smoothstep(1.0, 100.0, in.h);
	var colBase = gndMix0(cogTexMix0(landC * mix(1.0, shade, min(tS / t, 1.0)), in.cuv), in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x);
	if (P.tr.x > 0.5) { let m = gmColor(h0, gmEN, gmDh, P.tr, P.lx, P.dashP); colBase = mix(colBase, m.rgb, m.a); }   // 地面の材質（Cesium の globe.material）＝画像の上・照明の下
	colBase = farLowland(colBase, in.fog, F.farLow * (1.0 - smoothstep(100.0, 400.0, h0)));
	if (F.cg.w > 0.5) { colBase *= F.cgC.rgb * cgK; }   // ユーザ COG／地面アトラス（ラスタ＋3D の塗り）＝陰影の上・フォグの下
	var col = mix(colBase, F.fogColor, in.fog);
	col = mix(col, in.csFog.rgb, in.csFog.a);   // Cesium の霧（800 km より下・globe の csFogL と同じ式）
	return vec4f(col * t * P.p2.w, t * P.p2.w);   // premultiplied（globe基色→地形へ滑らかに）× 球体の不透明度（p2.w）
}
`;

// タイル単位の地面（EqualTiles の標高の RTIN・2026-12-02・docs/design/healpix.md §8）＝TERRAIN_WGSL の派生。
// 頂点＝(経度の差, 緯度の差, 標高 m)・(勾配 東, 勾配 北, スカートの深さ m)・a_tile＝タイルの原点 − フレームの原点（インスタンスごと）。
// 高さも勾配も頂点に焼いてある＝VS・FS とも標高テクスチャを引かない（陰影は勾配から・式は主パスの「0.004° 先との差」と同じ値）。
// Frame は塗りと同じ詰め方（mesh 無し＝uv 係数が dLL の形）で farP.z＝4（窓の切り分けの discard がどれも掛からない）。
export function terrTileWgsl(src: string = TERRAIN_WGSL): string {
	const iVs = src.indexOf("@vertex fn vs(@location(0) a_uv: vec2f) -> TerrOut {"), iFs = src.indexOf("@fragment fn fs(in: TerrOut)");
	if (iVs < 0 || iFs < iVs) throw new Error("terrTileWgsl: vs/fs not found");
	const vs = `${CTL_TRI_WGSL}@group(3) @binding(0) var gTileTex: texture_2d<f32>;   // 色と陰影の絵（タイルごと・r＝標高 m・g, b＝勾配 東・北）
@group(3) @binding(1) var gTileSamp: sampler;
@group(3) @binding(2) var gColTex: texture_2d<f32>;   // 地面の色（タイルごとに焼いた絵・前乗算）。1×1＝まだ焼いていない＝地面アトラスから引く
@group(3) @binding(3) var gColSamp: sampler;
@group(3) @binding(4) var gCtl: texture_2d<f32>;   // 位置の格子（面の座標の粗い格子点の (経度の差, 緯度の差)・タイルの原点から・CPU が f64 で数十点）
// 頂点＝どのタイルも同じ塊（groundmesh.ts）の角 (i, j, スカート 0/1)。標高は共通の束（16 bit）・位置は位置の格子の逆対角の三角形（ctlTri）・勾配はこのタイルの絵＝CPU は網も角ごとの経緯度も作らない（2026-12-18 Kenji）
@vertex fn vs(@location(0) a_ij: vec3f, @location(2) a_tile: vec4f, @location(3) a_q: vec4f) -> TerrOut {
	var o: TerrOut;
	let qz = i32(a_q.z); let ij = vec2i(a_ij.xy) + vec2i(qz & 1023, i32(a_q.w));   // a_q.zw＝塊の左下の角（z の 1024 の位＝地面アトラスの窓・terrTileSolidWgsl が読む）
	let gs = textureLoad(gTileTex, ij, 0);
	let nC = f32(textureDimensions(gTileTex, 0).x) - 1.0;
	o.tuv = vec2f(ij) / nC;
	let cN = f32(textureDimensions(gCtl, 0).x) - 1.0;
	let cu = o.tuv * cN; let c0 = vec2i(min(floor(cu), vec2f(cN - 1.0))); let cf = cu - vec2f(c0);
	let gxy = ctlTri(textureLoad(gCtl, c0, 0).xy, textureLoad(gCtl, c0 + vec2i(1, 0), 0).xy, textureLoad(gCtl, c0 + vec2i(0, 1), 0).xy, textureLoad(gCtl, c0 + vec2i(1, 1), 0).xy, cf);   // 逆対角の三角形（hpxCtlTri と同じ）
	let g = vec3f(gxy, groundQ(u32(a_q.y), ij, a_tile.w, a_q.x));
	let dDeg = a_tile.xy + g.xy;             // フレームの原点からの差（deg）
	let a_ll = F.origin + dDeg;
	let rel = deltaToRel(dDeg);
	let dir = F.originPt + rel;
	let h = g.z;
	let a_gs = vec3f(gs.g, gs.b, a_ij.z * a_tile.z);   // 勾配（東・北）・スカートの深さ（m）
	o.h = h;
	o.ll = a_ll;
	o.grad = a_gs.xy;
	o.cuv = F.cogP.xy + dDeg * F.cogP.zw;
	o.guv0 = F.gnd0.xy + dDeg * F.gnd0.zw;
	o.guv1 = F.gnd1.xy + dDeg * F.gnd1.zw;
	o.guv2 = F.gnd2.xy + dDeg * F.gnd2.zw;
	o.guv3 = F.gnd3.xy + dDeg * F.gnd3.zw;
	let relW = rel + ((h - a_gs.z) * F.elevP.x) * liftDir(a_ll, dir);   // スカートの頂点は a_gs.z（m）だけ下げる
	o.front = select(dot(dir, F.eye) - 1.0, 1.0, dot(F.eye, F.eye) < 1.0);
	o.fog = fogOf(F.originPt + relW);
	o.csFog = csFogV(F.eye * CS_R, (F.originPt + relW) * CS_R, F.farP.w, F.cg.xyz, select(-1.0, 1.0, F.cg.w > 0.5 && F.cgP.w >= 0.0));
	var p = F.clipT + F.mvp * vec4f(relW, 0.0);
	p.z = logDepthZ(p.w);
	o.pos = p;
	return o;
}
`;
	let s = src.slice(0, iVs) + vs + src.slice(iFs);
	const rep = (a: string, b: string): void => { if (s.split(a).length !== 2) throw new Error(`terrTileWgsl: anchor missing/ambiguous: ${a.slice(0, 40)}`); s = s.replace(a, b); };
	rep("\t@location(8) guv3: vec2f,\n};", "\t@location(8) guv3: vec2f,\n\t@location(13) grad: vec2f,   // 勾配（東・北 m/m・頂点に焼いた値）\n\t@location(14) tuv: vec2f,   // 色と陰影の絵の上の位置（0〜1・角から角）\n};");
	// 標高と勾配は画素ごとに絵から（三角形が粗い引いた視点でも、海岸と陰影が三角形に引きずられない）。角 n 個＝角の中心から中心まで
	rep("\tlet mpp = terrMpp(in.ll);", "\tlet mpp = terrMpp(in.ll);\n\tlet gN = f32(textureDimensions(gTileTex, 0).x);\n\tlet gT = textureSampleLevel(gTileTex, gTileSamp, (in.tuv * (gN - 1.0) + 0.5) / gN, 0.0);");
	rep("2.0, 100.0), in.h), 1.0, F.elevP.w > 0.5);", "2.0, 100.0), gT.r), 1.0, F.elevP.w > 0.5);");
	rep("\tlet tS = smoothstep(1.0, 100.0, in.h);", "\tlet tS = smoothstep(1.0, 100.0, gT.r);");
	// 地面の色＝このタイルに焼いた絵（面の座標のまま＝経緯度の窓を通らない）。まだ焼いていないタイルだけ地面アトラスの窓から（1×1 の絵＝一様な分岐）
	rep("\tvar colBase = gndMix0(cogTexMix0(landC * mix(1.0, shade, min(tS / t, 1.0)), in.cuv), in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x);\n",
		"\tlet gBase = cogTexMix0(landC * mix(1.0, shade, min(tS / t, 1.0)), in.cuv);\n\tvar colBase: vec3f;\n\tif (textureDimensions(gColTex, 0).x > 1u) { let gc = textureSample(gColTex, gColSamp, in.tuv); colBase = gBase * (1.0 - gc.a) + gc.rgb; } else { colBase = gndMix0(gBase, in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x); }\n");
	rep("\tlet h0 = elev(in.ll);\n", "\tlet h0 = gT.r;\n");
	rep("\tlet hx = elev(in.ll + vec2f(d, 0.0)) - h0;\n", "\tlet hx = gT.g * d * " + MDEG + " * max(cos(in.ll.y * 0.017453292519943295), 0.01);\n");
	rep("\tlet hy = elev(in.ll + vec2f(0.0, d)) - h0;\n", "\tlet hy = gT.b * d * " + MDEG + ";\n");
	rep("\t\tlet dL = dTex; let hxL = elev(in.ll + vec2f(dL, 0.0)) - h0; let hyL = elev(in.ll + vec2f(0.0, dL)) - h0;\n", "");
	rep("\t\tgmEN = vec2f(hxL / (dL * " + MDEG + " * max(cos(in.ll.y * 0.017453292519943295), 0.01)), hyL / (dL * " + MDEG + "));\n", "\t\tgmEN = gT.gb;\n");
	return s;
}
/** 画素を捨てない版＝標高が 100 m 以上（透かしの t が必ず 1）で接線の手前にあるタイルだけに使う。重ね（blend）も切れる＝隠れる面の画素を GPU が塗らずに済む。
 *  頂点から画素へ渡す数も 23 → 6 に減らす：絵の上の位置はどれも「原点からの差（度）」の一次式＝画素で作っても同じ値。三角形が画素より小さい景色では、渡す量がそのまま GPU の時間になる。
 *  Cesium の霧（csFog）は渡さない＝霧がある間（F.farP.w ≠ 0）は使わない（renderer の groundSelect） */
export function terrTileSolidWgsl(code: string): string {
	let s = code.replace(/\bdiscard;/g, ";");
	const i = s.indexOf("struct TerrOut {"), j = s.indexOf("};", i); if (i < 0 || j < 0) throw new Error("terrTileSolidWgsl: TerrOut not found");
	s = s.slice(0, i) + "struct TerrOut {\n\t@builtin(position) pos: vec4f,\n\t@location(0) dd: vec2f,   // 原点からの差（度）\n\t@location(1) fog: f32,\n\t@location(2) @interpolate(flat) win: i32,   // 塊がまるごと重み 1 で入る窓（1〜4）・0＝窓を混ぜる\n\t@location(14) tuv: vec2f,\n" + s.slice(j);
	const rep = (a: RegExp, b: string): void => { if (!a.test(s)) throw new Error("terrTileSolidWgsl: anchor missing: " + a); a.lastIndex = 0; s = s.replace(a, b); };
	rep(/\to\.ll = a_ll;\n/g, "\to.dd = dDeg;\n\to.win = qz >> 10u;\n");
	rep(/\to\.(h|grad|cuv|guv\d|front|csFog) = [^\n]*\n/g, "");
	rep(/\bin\.ll\b/g, "(F.origin + in.dd)");
	rep(/\bin\.cuv\b/g, "(F.cogP.xy + in.dd * F.cogP.zw)");
	// 地面アトラスは、塊が 1 つの窓に丸ごと（重み 1 で）入り、それより細かい窓に掛からなければ、その 1 枚だけを読む＝混ぜた結果と同じ値（重み 1 の窓が下を全部隠す）
	// in.win は三角形の中で一定＝2×2 画素の組が同じ枝を通る＝微分は正しい（一様性の検査だけ外す）
	rep(/colBase = (gndMix0\(gBase[^\n]*?in\.pos\.x\));/g, "if (in.win > 0) { colBase = gndOne(gBase, in.dd, in.win, in.pos.x); } else { colBase = $1; }");
	rep(/\nfn gndMix0\(/g, "\n@diagnostic(off, derivative_uniformity) fn gndMix0(");   // 上の枝（in.win）の中で呼ぶ
	const one = (k: number): string => `\tif (win == ${k + 1}) { let c = textureSample(gndTex${k}, gndSamp, gndUV0(F.gnd${k}.xy + dd * F.gnd${k}.zw, fx, GD0.p.y)); return col * (1.0 - c.a) + c.rgb; }\n`;
	rep(/@fragment fn fs\(in: TerrOut\)/g, "@diagnostic(off, derivative_uniformity) fn gndOne(col: vec3f, dd: vec2f, win: i32, fx: f32) -> vec3f {\n" + [0, 1, 2, 3].map(one).join("") + "\treturn col;\n}\n@fragment fn fs(in: TerrOut)");
	rep(/\bin\.guv(\d)\b/g, "(F.gnd$1.xy + in.dd * F.gnd$1.zw)");
	rep(/\n[^\n]*in\.front[^\n]*/g, "");
	rep(/\n[^\n]*in\.csFog[^\n]*/g, "");
	return s;
}

// 建物（BUILDING_VS/FS の移植）：フットプリント押し出し・基準点(anchor)の単一標高で足元を揃える（屋根水平・
// 壁垂直）。メッシュ被覆マスクは Phase 2 未搭載（u_meshCount=0 相当）＝メッシュ移植時に追加。
export const BUILDING_WGSL = /* wgsl */`
const TREE_DEPTH_K = 1.01;
const WIRE_HALF_PX = 0.6;   // 電線の幅の半分（CSS px・幅 1.2 px）
// 遠くの電線は薄く（2026-12-25・遠くで 6〜8 本が重なって黒い帯に見えた）：相の間隔（横に約 8 m・縦に約 8 m）が画面で何画素かを頂点で測り、
// WIRE_GAP_HI 画素（CSS px）から色を地図に馴染む明るい灰へ寄せ、濃さ WIRE_DITHER より下は網点で抜いて WIRE_GAP_LO 画素で消す（不透明の描き手＝網点は最後の消え際だけ）。値は eg.z で画素へ渡す
const WIRE_GAP_M = 8.0;
const WIRE_GAP_LO = 2.5;   // 1.0 → 2.5：すごく遠くの電線は出さない（Kenji 2026-12-26）
const WIRE_GAP_HI = 9.0;
const WIRE_DITHER = 0.3;
const BLD_BACK_IS_FRONT = false;   // 経緯度・高さの表の向きが画面の front_facing と逆なら true（2026-12-07 に絵で確かめる）
${FRAME}
// メッシュ被覆マスク（group(2)）：実フットプリントが立つ区（最大4）を uv 正規化で参照し、基図の押し出し
// 建物を伏せる＝同一体積の全面 z-fight を断ちつつ範囲外は残す（GL BUILDING_FS の u_meshMaskN 移植）。
// mparams.count=0（メッシュ無し）なら discard は起きない＝素通し。
struct MaskP { count: vec4u, bbox: array<vec4f, 4> };
@group(2) @binding(0) var<uniform> M: MaskP;
@group(2) @binding(1) var maskTex0: texture_2d<f32>;
@group(2) @binding(2) var maskTex1: texture_2d<f32>;
@group(2) @binding(3) var maskTex2: texture_2d<f32>;
@group(2) @binding(4) var maskTex3: texture_2d<f32>;
@group(2) @binding(5) var maskSamp: sampler;
fn maskedBy(offInv: vec4f, uvOK: vec2f, hit: f32) -> bool {   // offInv.xy=(origin−bboxMin)/span・zw=1/span（空きスロット=uv圏外）
	return uvOK.x >= 0.0 && uvOK.x <= 1.0 && uvOK.y >= 0.0 && uvOK.y <= 1.0 && hit > 0.5;
}
struct BldOut {
	@builtin(position) pos: vec4f,
	@location(0) shade: f32,
	@location(1) front: f32,
	@location(2) fog: f32,
	@location(12) eg: vec4f,   // 壁の辺の座標（x＝始点の角からの 0→1・y＝終点の角までの 1→0（角でない側は 1e3＝線なし）・z＝下 0／上 1・w＝1 で壁）＝輪郭線（派生の 4〜8 と重ならない番号）
	@location(13) sun: f32,   // 派生（4〜8・cw 15）と重ならない番号。メッシュの建物の光の向きの分（表の面の値・裏から見えた面は符号を変える＝buildings.ts の meshShade）
	@location(3) ll: vec2f,   // 絶対 lon/lat＝被覆マスクの uv 参照
};
@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_shade: f32, @location(2) a_anchor: vec2f) -> BldOut {
	var o: BldOut;
	if (a_shade >= 4.0 && a_shade < 7.0 && F.camZ <= 0.0) { o.pos = vec4f(0.0, 0.0, -2.0, 1.0); return o; }   // 木の濃さ 0（z18 未満・傾き 0・切り）＝手前で捨てる（標高も引かない）
	let pw = a_shade >= 7.0 && a_shade < 8.0;   // 鉄塔（7〜7.5）と電線（7.5〜8）＝towershape.ts。F.pwr で背を伸ばす・真上では高さを 0 へ縮めて平面図の形にする（Kenji 2026-12-26「チルト０は別扱いで平面図的に」）
	let pwW = a_shade >= 7.5 && a_shade < 8.0;   // 電線
	let pwr = floor(F.pwr) / 1000.0; let pwK = min(1.0, fract(F.pwr) / 0.999);   // 進み（0〜1）と、立つ度合い（0＝真上の平面図・1＝傾けた時の本来の高さ・renderer の POWER_PLAN）
	let pwT = clamp(pwr * 2.0, 0.0, 1.0);   // 鉄塔の伸び（前半）
	let pwWire = clamp(pwr * 2.0 - 1.0, 0.0, 1.0);   // 電線の出（後半）
	if (pw && (pwr <= 0.0 || (pwW && pwWire <= 0.0))) { o.pos = vec4f(0.0, 0.0, -2.0, 1.0); return o; }
	let rel = deltaToRel(a_pos.xy);
	let dir = F.originPt + rel;
	var base = 0.0;   // 基準点の標高で足元を揃える（案A＝描画メッシュ面）。軽い標高（ellP.z）は 1 標本＝if で分ける（select は両方を評価する）
	// 焼いた足元の高さ（a_anchor.x＝m＋20000・基準点の経緯度の差は小さい値＝1000 を超えない）が在れば標高テクスチャを引かない＝タイル単位の地面と同じ面
	if (a_anchor.x > 1000.0) { base = (a_anchor.x - 20000.0) * F.elevP.x; } else if (a_shade >= 5.0 && a_shade < 6.0) { base = elev1(F.origin + a_anchor) * F.elevP.x; } else if (a_shade >= 6.0 && a_shade < 7.0) { base = elevLine(F.origin + a_anchor) * F.elevP.x; } else if (F.ellP.z > 0.5) { base = elev1(F.origin + a_anchor) * F.elevP.x; } else { base = elevQ(F.origin + a_anchor) * F.elevP.x; }
	// 建物を出す範囲の縁（EqualTiles・F.nearP.z〜F.fineP.w＝シーンの原点から r0〜r1 度・bld の枠だけ・0＝切）：r0 から r1 へ高さを 0 へ縮め、r1 の外は描かない
	//   ＝範囲の外はタイル単位で建物を外す（流れの far）ので、縁がタイルの菱形の形に出ていた（2026-12-02）→ 原点からの円で消す。距離は原点からの経緯度の差（数 km＝平面で足りる）
	let stand = a_shade >= 3.0 && a_shade < 4.0;   // 立体の道（buildings.ts の MESH_STAND）＝平らにしない・範囲の円でも消さない（下の道の線は切ってある）
	let tree = a_shade >= 4.0 && a_shade < 7.0;   // 森の木（trees.ts・buildings.ts の treeShade）＝平らにしない（低い建物の円では沈める）。4〜5＝足元を elevQ・5〜6＝elev1（1 標本）・6〜7＝地面のタイル（elevLine）
	var bk = 1.0; var ring = 0.0; var sink = 0.0;
	if (F.fineP.w > 0.0 && !stand) {
		let bd = length(vec2f(a_pos.x * F.trig.z, a_pos.y));
		if (F.nearP.z >= 0.0) { ring = smoothstep(F.nearP.z, F.fineP.w, bd); bk = 1.0 - ring; }
		else {
			// 沈める形（2026-12-20 Kenji「高い建物はなるだけ残したい」「ぼかしと組み合わせていい」）：−F.nearP.z＝低い建物も描く円 hR・F.fineP.w＝建物の円 R。
			//   低い建物（屋根 30 m 未満）は hR の 8 割から hR へ、高い建物は R の 9 割から R へ、背を縮めて地面の下へ沈める＝縁は円・タイルの菱形は見えない（低い建物が欠けたタイルは hR の外だけ）。
			//   下の頂点（a_pos.z＝0）は建物の高さが分からない＝低い建物と同じだけ沈める（地面の下なので見えない）
			let hR = -F.nearP.z;
			let lowK = smoothstep(hR * 0.8, hR, bd); let allK = smoothstep(F.fineP.w * 0.9, F.fineP.w, bd);
			let tallW = select(smoothstep(25.0 / 6371000.0, 30.0 / 6371000.0, a_pos.z), 1.0, pw);   // 鉄塔と電線は 1 基・1 本ごと高い建物と同じ円で沈める（足と頂で沈み方が割れない）
			sink = max(allK, mix(lowK, 0.0, tallW));
			if (a_pos.z <= 0.0 && !pw) { sink = max(allK, lowK); }
			bk = select(1.0, 0.0, bd > F.fineP.w);
		}
	}
	// 高さの倍率（F.fineP.z＝view.bldHeight・建物の枠だけ・1＝本来の高さ）：0 へ近づくほど足形だけ（平ら）＝引いた視点で建物を足形で見せる（EqualTiles・Kenji 2026-12-05「15〜16 はフットプリントだけ」）。
	//   平らな時は地面との z-fight を避けて 2 m 浮かせる（単位球の値）
	//   ↑旧（倍率で全部いっしょに伸ばす）。2026-12-05 Kenji「16〜17 の建物が伸びるやり方より、建物の高さで判断して建てる方がいい。円形のフィルターとの相性があまりよくない」
	//   → F.fineP.z＝立てる高さの下限（単位球・view.bldMinH）：屋根の高さ a_pos.z が下限より低い建物は平ら、高い建物は本来の高さ（縮めない）。
	//   円（r0〜r1）では縮める代わりに下限を 300 m 上げる＝縁へ行くほど高い建物だけが残る。下の頂点（a_pos.z＝0）は浮かせない
	if (stand && F.fineP.z < 0.0) { bk = 0.0; }   // 引いた視点＝立体の道は描かない（view.roadMeshMinZoom・道の線が代わりに出る）
	let thr = abs(F.fineP.z) + ring * (300.0 / 6371000.0);
	let kz = select(smoothstep(thr * 0.85, thr + 1e-12, a_pos.z), 1.0, stand || tree || pw);
	let flatAll = abs(F.fineP.z) > 0.5 && !stand && !pw;   // 真上（renderer の BLD_FLAT_PITCH）＝全部平らな足形：下の頂点も屋根と同じ 2 m 浮かす＝高さ 2 m の壁を残さない（2026-12-24 z20 の画面の端で壁が倒れて見えた）
	let zz = select(a_pos.z, a_pos.z * pwT * pwK + (1.0 - pwK) * (2.0 / 6371000.0), pw);   // 電線の高さは両端の足元を結ぶ直線から測ってある＝0 にすると足元どうしを結ぶ
	let h = base + (zz * kz + select(0.0, (1.0 - kz) * (2.0 / 6371000.0), a_pos.z > 0.0 || flatAll)) * (1.0 - sink) - sink * (4.0 / 6371000.0);   // 地形標高 + 建物高さ（平らな屋根は 2 m 浮かす＝地面との z-fight 避け）・沈める分（sink）は背を縮めて地面の 4 m 下へ
	let relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線
	// 壁の頂点は shade に辺の印（buildings.ts の WALL_EDGE＋u×2＋v×20）＝読み解いて陰影は壁の 0.76・辺の座標は画素へ
	if (a_shade >= 8.0) {   // 壁（WALL_EDGE＝10 以上）
		let k = u32(round((a_shade - 10.0) * 0.5)); let u = f32(k & 1u); let v = f32((k >> 1u) & 1u);
		o.shade = 0.76; o.eg = vec4f(select(1e3, u, (k & 4u) != 0u), select(1e3, 1.0 - u, (k & 8u) != 0u), v, 1.0);
	} else if (tree) {   // 木：明るさと種類（eg.w＝−1−種類＝画素の側が種類の緑で塗る）
		let v = fract(a_shade) * 4.0; let k = floor(v + 1e-4);
		o.shade = min(1.0, (v - k) / 0.996); o.sun = 0.0; o.eg = vec4f(1e3, 1e3, 0.5, -1.0 - k);
	} else if (pw) {   // 鉄塔（明るさ）と電線（光なし）：eg.w＝−6 鉄塔・−7 電線＝画素の側が鉄骨の灰色で塗る
		o.shade = select(min(1.0, (a_shade - 7.0) / 0.49), 1.0, a_shade >= 7.5); o.sun = 0.0; o.eg = vec4f(1e3, 1e3, 0.5, select(-6.0, -7.0, a_shade >= 7.5));
	} else if (a_shade >= 2.0) {   // メッシュの建物（buildings.ts の meshShade）＝明るさと光の分
		let x = (a_shade - select(2.0, 3.0, stand)) * 1024.0; let qb = floor(x + 1e-4); let qs = round((x - qb) * 1024.0);
		o.shade = qb / 1023.0; o.sun = (qs / 1023.0 - 0.5) * 0.25; o.eg = vec4f(1e3, 1e3, 0.5, 0.0);
	} else { o.shade = a_shade; o.eg = vec4f(1e3, 1e3, 0.5, 0.0); }
	if (flatAll) { o.shade = 1.0; o.sun = 0.0; o.eg = vec4f(1e3, 1e3, 0.5, 0.0); }   // 真上の足形は屋根の明るさ 1 色（LoD2 の三角形の向きの陰や輪郭線が残ると、平らでも立体に見えた）
	o.front = select(dot(dir, F.eye) - 1.0, 1.0, dot(F.eye, F.eye) < 1.0);
	if (bk <= 0.0) { o.front = -1.0; }   // 範囲の外（高さ 0 の屋根が地面に貼り付くのも描かない）
	o.fog = max(fogOf(F.originPt + relW), sink * 0.85);   // 沈める間は色も霧へ寄せる（縁が横一線の色の段にならない・2026-12-20）
	// ⚠絶対経緯度を varying で運ばない：f32 ulp≈1.4m(経度139°)がマスクセル境界の画素ジッタ＝深ズームの点描ゴースト。
	// 原点相対の小値を渡し、大きい定数部は MaskP 側（CPU f64 前計算の off）に持たせる（glsl.js BUILDING_VS と同文）。
	o.ll = a_pos.xy;
	var p = F.clipT + F.mvp * vec4f(relW, 0.0);
	if (pw && a_shade >= 7.5 && p.w > 0.0) {   // 電線：向き（東から反時計回り）の先の点も画面へ写し、画面の上で直角に幅の半分（CSS px × dpr）だけ寄せる＝近くても平たい帯にならず、遠くても途切れない
		let wq = a_shade - 7.5; let up = wq >= 0.25; let ang = (wq - select(0.0, 0.25, up)) / 0.249 * 6.283185307;
		let la = (F.origin.y + a_pos.y) * 0.017453292519943;
		let dl = vec2f(cos(ang) / max(cos(la), 0.05), sin(ang)) * 0.0001;
		let rel2 = deltaToRel(a_pos.xy + dl);
		let q = F.clipT + F.mvp * vec4f(rel2 + h * liftDir(F.origin + a_pos.xy + dl, F.originPt + rel2), 0.0);
		if (q.w > 0.0) {
			let sv = (q.xy / q.w - p.xy / p.w) * F.viewport; let ls = length(sv);
			if (ls > 1e-6) { let nr = vec2f(-sv.y, sv.x) / ls; p = vec4f(p.xy + nr * select(-1.0, 1.0, up) * (WIRE_HALF_PX * F.params.w) * 2.0 / F.viewport * p.w, p.z, p.w); }
		}
		// 相の間隔の画素（CSS px）：電線に直角の横 WIRE_GAP_M と、真上へ WIRE_GAP_M の、画面での長さの大きい方
		let dn = vec2f(-sin(ang) / max(cos(la), 0.05), cos(ang)) * (WIRE_GAP_M / 111320.0);
		let reln = deltaToRel(a_pos.xy + dn);
		let qn = F.clipT + F.mvp * vec4f(reln + h * liftDir(F.origin + a_pos.xy + dn, F.originPt + reln), 0.0);
		let qu = F.clipT + F.mvp * vec4f(relW + (WIRE_GAP_M / 6371000.0) * liftDir(F.origin + a_pos.xy, dir), 0.0);
		var gap = 0.0;
		if (qn.w > 0.0) { gap = max(gap, length((qn.xy / qn.w - p.xy / p.w) * F.viewport)); }
		if (qu.w > 0.0) { gap = max(gap, length((qu.xy / qu.w - p.xy / p.w) * F.viewport)); }
		o.eg.z = smoothstep(WIRE_GAP_LO, WIRE_GAP_HI, gap * 0.5 / max(F.params.w, 1e-3));
		o.eg.z = mix(max(o.eg.z, 0.6), o.eg.z, pwK) * pwWire;   // 真上は網点で抜かない（途切れない線）。   // 現れる間（pwWire＜1）は遠くの電線と同じく薄い灰から網点で出す   // viewport＝装置の画素の半分の単位（NDC 2 で全幅）→ CSS px
	}
	p.z = logDepthZ(p.w);
	o.pos = p;
	if (pw && pwK < 1.0) { let dk = mix(0.5, 1.0, pwK); o.pos.z = logDepthZ(p.w * dk) / dk; }   // 真上の平面図＝手前として比べる（径間の途中の山に隠れて線が途切れない）
	if (tree) { o.pos.z = logDepthZ(p.w * TREE_DEPTH_K) / TREE_DEPTH_K; }   // 木は建物より奥として深度を比べる（距離の 1% 奥）＝樹冠が壁や屋根にめり込む所は建物が前（Kenji 2026-12-24「木を先に描いて建物に」）
	return o;
}
@fragment fn fs(in: BldOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
	let egW = fwidth(in.eg.xyz);   // 輪郭線の微分＝discard より前（WGSL は分岐の外でしか fwidth を許さない）
	if (in.front < 0.0) { discard; }
	// 木のフェード（F.camZ＝濃さ 0〜1・Kenji 2026-12-25「出す−出さないの間に短くていいのでフェードを」）：不透明の描き手なので 4×4 の網点で抜く＝0.3 秒だけの見え方
	if (in.eg.w < -6.5 && in.eg.z < WIRE_DITHER) { let q = vec2u(in.pos.xy) & vec2u(3u); let e = q.x ^ q.y; let b = ((e & 1u) << 3u) | ((q.y & 1u) << 2u) | (e & 2u) | ((q.y >> 1u) & 1u); if ((f32(b) + 0.5) / 16.0 >= in.eg.z / WIRE_DITHER) { discard; } }   // 遠くの電線（eg.z＝濃さ・WIRE_GAP_LO〜HI）＝同じ Bayer 4×4 で抜く
	if (in.eg.w < -0.5 && in.eg.w > -4.5 && F.camZ < 1.0) { let q = vec2u(in.pos.xy) & vec2u(3u); let e = q.x ^ q.y; let b = ((e & 1u) << 3u) | ((q.y & 1u) << 2u) | (e & 2u) | ((q.y >> 1u) & 1u); if ((f32(b) + 0.5) / 16.0 >= F.camZ) { discard; } }   // Bayer 4×4
	// 実フットプリントが立つセルだけ基図建物を伏せる（矩形でなく被覆マスク＝空白地帯なし）。GLSL ES の
	// sampler 配列動的添字不可に倣い 4本アンロール（uv は各 bbox 正規化・textureSampleLevel＝FS でも明示 LOD）。
	if (M.count.x > 0u) {
		let uv0 = M.bbox[0].xy + in.ll * M.bbox[0].zw;   // (off,inv)方式＝uv=off+rel×inv（off/invはCPUのf64前計算）
		if (maskedBy(M.bbox[0], uv0, textureSampleLevel(maskTex0, maskSamp, uv0, 0.0).r)) { discard; }
	}
	if (M.count.x > 1u) {
		let uv1 = M.bbox[1].xy + in.ll * M.bbox[1].zw;   // (off,inv)方式＝uv=off+rel×inv（off/invはCPUのf64前計算）
		if (maskedBy(M.bbox[1], uv1, textureSampleLevel(maskTex1, maskSamp, uv1, 0.0).r)) { discard; }
	}
	if (M.count.x > 2u) {
		let uv2 = M.bbox[2].xy + in.ll * M.bbox[2].zw;   // (off,inv)方式＝uv=off+rel×inv（off/invはCPUのf64前計算）
		if (maskedBy(M.bbox[2], uv2, textureSampleLevel(maskTex2, maskSamp, uv2, 0.0).r)) { discard; }
	}
	if (M.count.x > 3u) {
		let uv3 = M.bbox[3].xy + in.ll * M.bbox[3].zw;   // (off,inv)方式＝uv=off+rel×inv（off/invはCPUのf64前計算）
		if (maskedBy(M.bbox[3], uv3, textureSampleLevel(maskTex3, maskSamp, uv3, 0.0).r)) { discard; }
	}
	let c = mix(bldBase(in) * (in.shade + select(-in.sun, in.sun, ff != BLD_BACK_IS_FRONT)), F.fogColor, in.fog);   // 裏から見えた面は光の分を裏返す（meshShade）
	return vec4f(bldEdge(c, in, egW) * P.p0.w, P.p0.w);   // ×グローバルα（クロスフェード・通常1＝不変）
}
// 面の地の色：建物は P.p0（建物の色）・木（eg.w＜0）は薄い緑（Kenji 2026-12-24「色は薄めに」「薄緑にして」・針葉樹は少しだけ濃い）
fn bldBase(in: BldOut) -> vec3f {
	if (in.eg.w > -0.5) { return P.p0.rgb; }
	if (in.eg.w < -5.5) { return select(vec3f(0.64, 0.65, 0.67), mix(vec3f(0.84, 0.85, 0.86), vec3f(0.68, 0.69, 0.71), clamp(in.eg.z, 0.0, 1.0)), in.eg.w < -6.5); }   // 鉄塔＝鉄骨の灰色・電線＝中くらいの灰色（色の情報は持たない・Kenji 2026-12-25）。電線は前の濃い灰 0.36 から薄く（Kenji 2026-12-26「電線の色はもっと薄くでいいかも」）
	return select(vec3f(0.86, 0.92, 0.82), vec3f(0.82, 0.89, 0.79), -in.eg.w - 1.0 < 0.5);   // 薄い緑（Kenji 12/24「色は少し薄くて大丈夫」で更に薄く）
}
// 輪郭線（F.fineP.y＝濃さ 0〜1・建物の枠だけ・0＝切・?bldedge）：外形の角の縦の辺と壁の上下の辺から 1 画素ほどを暗く。
//   画面で低い壁（高さ 20 px 未満）ほど薄く＝遠くの密集地が線だらけにならない・霧の中でも薄く
fn bldEdge(c: vec3f, in: BldOut, egW: vec3f) -> vec3f {
	let w = max(egW, vec3f(1e-6));
	let d = min(min(in.eg.x / w.x, in.eg.y / w.y), min(in.eg.z, 1.0 - in.eg.z) / w.z);   // 辺までの画素
	let px = max(F.params.w, 1.0);
	let far = smoothstep(6.0 * px, 20.0 * px, 1.0 / w.z);   // 壁の高さ（画素）
	let e = (1.0 - smoothstep(0.6 * px, 1.4 * px, d)) * max(in.eg.w, 0.0) * far * F.fineP.y * (1.0 - in.fog);
	return c * (1.0 - e);
}
`;

// 建物メッシュ（LOD2 等）（MESH_VS/FS の移植）。頂点は重心(u_meshOrigin)相対 delta（RTE-lite＝
// 小さい値＝float32 仮数フル活用）、法線は int8 量子化（FS で normalize＝精度 1/127 で十分）。
// 投影は基図(fill/line/terrain)と別＝重心相対（scene 原点相対でない）：絶対位置 = meshOrigin + a_pos、
// clip 錨は u_clipMesh（CPU double・相殺回避）。接地リフトは DTM 保証域(P.p0=liftBounds)内だけ。
// フレーム共通 uniform は建物 bld スロットの Frame を流用（mvp/eye/fog/elev が同一）＝group(0)=bld。
// group(1)=DrawP（p0=liftBounds・p1=bldColor）、group(2)=per-batch（meshOrigin+cullBack・clipMesh）。
export const MESH_WGSL = /* wgsl */`
${FRAME}
${CS_ATMO_WGSL}
struct PB { meshOrigin: vec4f, clipMesh: vec4f, alpha: vec4f, pbr0: vec4f, emis: vec4f, lp: vec4f, sh: array<vec4f, 9>, pad: vec4f, ln: vec4f, lt: array<vec4f, 32>, xf: mat3x3f, xt: vec4f, sl0: vec4f, sl1: vec4f, cs: vec4f, csL: vec4f, csC: vec4f, csI: vec4f, eyeRel: vec4f, tint: vec4f, tintB: vec4f, sil: vec4f, cc: vec4f, dr0: vec4f, dr1: vec4f, dr2: vec4f };   // dr0/dr1＝重ねる絵の uv の平面写像（原点相対の位置 → u・v＝float 256〜263）・dr2.x＝重ねる絵あり（set "meshDrape"）   // tint/tintB＝Cesium の Model.color（float 240〜245）：tint＝色 rgba・tintB.x＝混ぜ方（−1 無し・0 HIGHLIGHT・1 REPLACE・間 MIX の量）・tintB.y＝輪郭線の太さ（device px）・sil＝輪郭線の色 rgba（float 248〜251・Model.silhouetteColor）   // eyeRel＝F.eye − meshOrigin（CPU double・float 236〜238）＝toEye を原点相対で組む（近接の裏面判定）   // csL/csC/csI＝Cesium の模型の照明（setMeshLighting・float 224〜235）：csL＝(光へ向く世界系の単位ベクトル, on)・csC＝(光の色×強さ HDR, 一様な環境で L00 が 1 になる倍率)・csI＝(拡散の係数, 鏡面の係数, 鏡面の環境の立方体図あり, その最大 mip)・sh[9] の xyz には Cesium の並びの SH9   // sl0/sl1＝style の light（setLight・float 212〜219）：sl0＝(東, 北, 上, on)・sl1＝(色 rgb, 強さ)／cs.x＝1 で頂点色は sRGB（押し出し＝表示空間の色・float 220）・cs.y＝街明かりの強さ（float 221）・cs.z＝1 で窓の明かりを canvas の α に印す（夜の色 grade の間・float 222）   // xf/xt＝バッチの剛体変換（glTF の rigid アニメ・W4・float 196〜211・xt.w＝on）   // pad＝clipO の枠（断面の派生が clipO に替える）・ln.x＝局所の光源の数（W2）・lt＝8 灯×(A,B,C,D)（light.js localLightsPayload と同じ並び）   // xyz+cullBack, clip錨, alpha.z＝noLift（1＝地形へ持ち上げない）・alpha.w＝drape（1＝DTM 保証域に縛らず持ち上げる・2026-09-22）。
// #46 段 2：pbr0=(metallic, roughness, normalScale, occlusionStrength)・emis=(発光 rgb, fx.pbr の旗)・lp=(太陽の強さ rgb 正規化, 固定光の重み)・sh=空の SH9（sh[0].w＝fill）
@group(2) @binding(0) var<uniform> B: PB;
struct PlOut {
	@builtin(position) pos: vec4f,
	@location(12) wl: vec3f,     // バッチ原点からの位置（m）＝街明かりの窓の格子（派生が使う 4〜8 と重ならない番号）
	@location(0) n: vec3f,       // 実法線（巻き順非依存で表向きへ）
	@location(1) toEye: vec3f,
	@location(2) front: f32,
	@location(13) csFog: vec4f,   // Cesium の霧（頂点で色と量・csFogV）＝派生（uv/col 4〜5・影 4/6・切り抜き 5〜8・wl 12・cw 15）と重ならない番号
	@location(14) ol: vec3f,     // CESIUM_primitive_outline の辺の座標（法線の 4 バイト目の 3 bit）
	@location(3) fog: f32,
};
@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f) -> PlOut {
	var o: PlOut;
	let ap = select(a_pos, B.xf * a_pos + B.xt.xyz, B.xt.w > 0.5);   // バッチの剛体変換（W4）＝原点相対のまま
	let wp = B.meshOrigin.xyz + ap;                    // 絶対位置（陰影/フォグ/半球判定＝粗くて可）
	let dir = normalize(wp);
	o.wl = ap * 6371000.0;   // 原点相対＝f32 でも mm 級（絶対位置の f32 は 0.4m 刻み＝窓の格子が揺れる）
	o.n = select(a_normal.xyz, B.xf * a_normal.xyz, B.xt.w > 0.5);
	let olK = floor(a_normal.w * 127.0 + 0.5);
	o.ol = vec3f(olK % 2.0, floor(olK / 2.0) % 2.0, floor(olK / 4.0));
	o.toEye = B.eyeRel.xyz - ap;                      // ＝F.eye − wp を原点相対で（≈1 同士の差は float32 で 0.4 m 級の誤差＝数 m まで寄った 1 m 級の模型で裏面判定が乱れた・2026-10-28）
	o.front = select(dot(dir, F.eye) - 1.0, 1.0, dot(F.eye, F.eye) < 1.0);
	o.fog = fogOf(wp);
	o.csFog = csFogV(F.eye * CS_R, wp * CS_R, F.farP.w, F.cg.xyz, select(-1.0, 1.0, F.cg.w > 0.5 && F.cgP.w >= 0.0));
	// 接地リフト（DTM 保証域 P.p0=liftBounds 内だけ・境界 0.05° smoothstep）。域外/bounds無しは h=0（r=1 接地）
	let lat = geoLat(degrees(asin(clamp(dir.y, -1.0, 1.0))));   // β球点→測地緯度（elev/リフト域は測地の台帳。球=恒等）
	let lon = degrees(atan2(dir.z, dir.x));
	let lb = P.p0;   // [lng0, lat0, spanLng, spanLat]
	let inX = smoothstep(0.0, 0.05, min(lon - lb.x, lb.x + lb.z - lon));
	let inY = smoothstep(0.0, 0.05, min(lat - lb.y, lb.y + lb.w - lat));
	var hE = 0.0;   // 軽い標高（F.ellP.z＝?elevcheap=1）は 1 標本（if＝select は両方を評価する）。noLift／焼き済み（B.alpha.z・?bakelift=1）は引かない
	if (B.alpha.z < 0.5) { if (F.ellP.z > 0.5) { hE = elev1(vec2f(lon, lat)); } else { hE = elev(vec2f(lon, lat)); } }
	let h = hE * F.elevP.x * select(inX * inY, 1.0, B.alpha.w > 0.5) * (1.0 - B.alpha.z);   // noLift＝平面に浮かせた統計・drape＝全域で地形に沿わせる
	var p = B.clipMesh + F.mvp * vec4f(ap + h * liftDir(vec2f(lon, lat), dir), 0.0);   // 楕円体＝測地法線
	if (a_normal.w < -0.004) {   // a glTF line's ribbon (gl/glsl.ts LINE_RIBBON): across the line's direction on screen by half its width (CSS px × dpr)
		let lb = floor(-a_normal.w * 127.0 + 0.5); let hp = floor(lb * 0.5) * 0.125 * max(F.params.w, 1.0);
		let dc = F.mvp * vec4f(o.n, 0.0);
		var sd = (dc.xy * p.w - p.xy * dc.w) * F.viewport;
		if (dot(sd, sd) < 1e-30) { sd = vec2f(1.0, 0.0); }
		p = vec4f(p.xy + normalize(vec2f(-sd.y, sd.x)) * ((lb % 2.0) * 2.0 - 1.0) * hp * 2.0 / F.viewport * p.w, p.zw) * 0.999;   // 0.1% nearer the eye (gl/glsl.ts LINE_RIBBON)
		o.ol = vec3f(0.0);
		o.n = o.toEye;   // faces the eye (the FS's back-face test; lines are unlit in Cesium)
	}
	p.z = logDepthZ(p.w);
	o.pos = p;
	return o;
}
// 局所の光源（第 3 波 W2・2026-10-12）＝陰影の係数に足す（gl/glsl.js localLights と同式）。pos＝画素の世界座標（単位球）
fn localLights(n: vec3f, pos: vec3f) -> vec3f {
	var acc = vec3f(0.0);
	let up = normalize(pos);
	let cnt = u32(B.ln.x + 0.5);
	for (var i = 0u; i < 8u; i++) {
		if (i >= cnt) { break; }
		let A = B.lt[i * 4u]; let Bc = B.lt[i * 4u + 1u]; let C = B.lt[i * 4u + 2u]; let D = B.lt[i * 4u + 3u];
		let kind = i32(A.w + 0.5);
		if (kind == 3) { acc += Bc.rgb * Bc.w; }
		else if (kind == 4) { acc += mix(C.rgb, Bc.rgb, dot(n, up) * 0.5 + 0.5) * Bc.w; }
		else {
			let dv = A.xyz - pos; let dist = length(dv); let L = dv / max(dist, 1e-9);
			var at = select(1.0, pow(clamp(1.0 - dist / C.w, 0.0, 1.0), D.z), C.w > 0.0);
			if (kind == 2) { at *= smoothstep(D.x, D.y, dot(-L, C.xyz)); }
			acc += Bc.rgb * Bc.w * at * max(dot(n, L), 0.0);
		}
	}
	return acc;
}
// 夜の街明かり（2026-10-24）＝壁に窓の格子（幅 3.4m × 階 3.6m・窓は横長 80%×45%）を敷き、窓ごとに点く/点かない・色を hash で決める（建物の用途は PLQ に無い＝見た目の夜景）。
// 点く割合は高さで変える（低層 28%→高層 50%・高い所ほど冷たい白の事務所の灯りが混じる）。強さ＝B.cs.y（素の建物メッシュのバッチだけ CPU が詰める・橋は 0）×
// 夜の度合い（太陽高度 +2°→−8°＝日没後の薄暮から点き始めて夜に満ちる）。窓が 1〜3 画素を切る遠くは「点いた割合」の平均へ溶かす（ちらつかない・遠景の高層群も夜に沈まない）。
// wx/wy＝wl の画面微分（fs の頭＝一様制御フローで取る）。戻り＝(色, 混ぜる量)
fn cwHash(c: vec3i) -> f32 {
	var h = (bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u);
	h = (h ^ (h >> 16u)) * 0x7feb352du; h = (h ^ (h >> 15u)) * 0x846ca68bu; h = h ^ (h >> 16u);
	return f32(h >> 8u) / 16777216.0;
}
fn cityWin(n: vec3f, wl: vec3f, wx: vec3f, wy: vec3f) -> vec4f {
	if (B.cs.y <= 0.0) { return vec4f(0.0); }
	let up = normalize(B.meshOrigin.xyz);
	let k = B.cs.y * (1.0 - smoothstep(-0.139, 0.035, dot(up, F.sun.xyz)));   // sin(−8°)〜sin(+2°)
	if (k <= 0.0) { return vec4f(0.0); }
	if (abs(dot(n, up)) > 0.35) { return vec4f(0.0); }   // 壁だけ（屋根・床は点けない）
	let t = normalize(cross(up, n));
	let sz = vec2f(3.4, 3.6);
	let hgt = dot(wl, up);   // バッチ原点（地面の近く）からの高さ m
	let uv = vec2f(dot(wl, t), hgt) / sz;
	let fw = max(vec2f(length(vec2f(dot(wx, t), dot(wy, t))), length(vec2f(dot(wx, up), dot(wy, up)))) / sz, vec2f(1e-4));
	let cell = vec2i(floor(uv)); let f = fract(uv);
	let face = i32(floor(dot(wl, n) * 0.5));   // 壁ごとに別の並び（壁の面の位置＝面内で一定）
	let h0 = cwHash(vec3i(cell, face)); let h1 = cwHash(vec3i(cell.x + 7919, cell.y - 104729, face + 31));
	let tall = smoothstep(25.0, 90.0, hgt);
	let rate = mix(0.28, 0.5, tall);
	let on = select(0.0, 1.0, h0 < rate);
	let ex = smoothstep(0.10 - fw.x, 0.10 + fw.x, f.x) * (1.0 - smoothstep(0.90 - fw.x, 0.90 + fw.x, f.x));
	let ey = smoothstep(0.28 - fw.y, 0.28 + fw.y, f.y) * (1.0 - smoothstep(0.73 - fw.y, 0.73 + fw.y, f.y));
	let warm = vec3f(1.0, 0.70, 0.36); let cool = vec3f(0.90, 0.94, 1.0);
	let col = mix(warm, cool, select(0.0, 1.0, h1 > mix(0.85, 0.55, tall))) * (0.75 + 0.25 * fract(h1 * 7.0));
	let far = smoothstep(0.35, 0.9, max(fw.x, fw.y));   // 窓の格子が 1〜3 画素を切る＝平均へ
	// 遠景の平均＝暗めの暖色を、4 列×4 階の塊ごとに明るさを揺らす（一様な乳白の面でなく「灯りの並ぶ高層」に読める・塊は数画素以上＝動いても揺れない）
	let blk = cwHash(vec3i(cell.x >> 2u, cell.y >> 2u, face + 97));
	let farCol = vec3f(0.95, 0.70, 0.40) * (0.35 + 0.65 * blk);
	let m = mix(on * ex * ey, rate * 1.1, far);
	return vec4f(mix(col, farCol, far), clamp(m * k, 0.0, 1.0));
}
@fragment fn fs(in: PlOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
	let wlx = dpdx(in.wl); let wly = dpdy(in.wl);   // 街明かりの窓の画素幅（discard より前＝一様制御フロー）
	olV = in.ol; olW = fwidth(in.ol);   // the outline's screen-space width (uniform control flow: before any discard)
	let olPk = u32(B.cc.w); olC = vec4f(f32((olPk >> 16u) & 255u), f32((olPk >> 8u) & 255u), f32(olPk & 255u), 255.0 * B.cc.z) / 255.0;   // cc.z = alpha, cc.w = rgb packed 8 bits each
	// 面の幾何法線＝スクリーン微分（FS冒頭＝uniform control flow・discard より前＝fwidth の轍と同じ掟）。
	// toEye = eye − pos で eye は定数＝微分は −dPos、cross で符号相殺＝位置微分の面法線と等価（varying追加不要）。
	let gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));
	if (in.front < 0.0) { discard; }
	if (B.tintB.w != 0.0 && sign(B.tintB.w) * (in.pos.x - (abs(B.tintB.w) - 1.0) * F.viewport.x) < 0.0) { discard; }   // Cesium splitDirection (tintB.w: sign = side kept, |w| - 1 = the split as a fraction of the width)
	var n = normalize(in.n);
	var ltBase = P.p1.rgb;   // 局所の光源（W2）が掛かる素の色（模型の派生＝頂点色×テクスチャ）
	// 裏面カリングは幾何法線＝面内で一定＝画素毎の揺れゼロ。旧・補間int8法線のdot閾値は「すれすれ帯≈1px」
	// 前提が深ズーム(z20)で崩れ点描ゴーストになった（glsl.js MESH_FS と同文・2026-08-02）。
	// 向きは属性法線で採決＝巻き順非依存。退化面（微分ゼロ）だけ旧判定へフォールバック。
	let g2 = dot(gnRaw, gnRaw);
	var fe = select(dot(n, normalize(in.toEye)), dot(normalize(gnRaw * sign(dot(gnRaw, n))), normalize(in.toEye)), g2 > 1e-18);
	if (B.meshOrigin.w > 1.5) { fe = select(-1.0, max(abs(fe), 1e-3), ff); }   // 2＝Cesium の表裏（gl/glsl.ts MESH_FS と同文）：巻き順で裏を捨て、法線は書かれたまま。glTF の表（反時計回り）＝front_facing
	// 裏面カリング。cullBack=B.meshOrigin.w
	if (B.meshOrigin.w > 0.5 && fe < -0.02) { discard; }
	if (fe < 0.0) { n = -n; }   // 両面時は法線を視線側へ＝裏から見ても陰影が成立
	// 光の向き＝接地の局所系（上＝その画素の動径・東・北）で固定（#46 段 0・2026-09-26）。旧＝地球固定の定数 (-0.35,0.85,0.30)＝
	// 置いた経度で当たる面が変わっていた（東京では北寄り・仰角 64° の光＝その向きを局所系で写した値が下の 0.44/0.90）。
	// 段 2 で太陽（F.sun）＋環境光へ寄せる（本人裁定）。gl/glsl.js は据え置き（WebGPU だけ）。
	let up = normalize(F.eye - in.toEye);   // = 画素の絶対位置の向き（toEye = eye − pos）
	let e0 = cross(vec3f(0.0, 1.0, 0.0), up);
	let east = select(normalize(e0), vec3f(1.0, 0.0, 0.0), dot(e0, e0) < 1e-12);   // 極では退化＝任意の水平
	let north = cross(up, east);
	let L = normalize(north * 0.44 + up * 0.90);   // 斜め上の光＝屋根が立つ
	var d = vec3f(clamp(dot(n, L) * 0.28 + 0.76, 0.72, 1.0));   // 基図建物の屋根1.0/壁0.76に合わせる
	if (B.sl0.w > 0.5) {   // style の light（MapLibre の setLight・2026-10-13）＝gl/glsl.js MESH_FS と同式：局所系で向きを写し mix(1−強さ, 1, max(dot, 0))×色。fx.pbr の経路（太陽＋環境光）には掛けない
		let Ls = normalize(east * B.sl0.x + north * B.sl0.y + up * B.sl0.z);
		d = B.sl1.rgb * mix(1.0 - B.sl1.w, 1.0, clamp(dot(n, Ls), 0.0, 1.0));
	}
	let sunK = 1.0;   // 影の受け手（MESH_SH）は shLit(in.sc) に差し替える＝太陽の項だけ影が消す（環境光は残る）
	var lit = P.p1.rgb * d;   // 従来（fx.pbr off）
	if (B.emis.w > 0.5) {   // #46 段 2＝太陽＋空の環境光（拡散だけ・rough 1・metallic 0）。夜は固定光へ
		var pi: PbrIn; pi.base = srgbDecode(P.p1.rgb); pi.n = n; pi.pos = F.eye - in.toEye; pi.v = normalize(in.toEye); pi.metallic = 0.0; pi.rough = 1.0; pi.ao = 1.0; pi.sunK = sunK; pi.lp = B.lp; pi.fill = B.sh[0].w;
		lit = srgbEncode(min(pbrShade(pi, B.sh), vec3f(1.0)));
	}
	if (B.csL.w > 1.5) { lit = P.p1.rgb; }   // Cesium の unlit（KHR_materials_unlit・法線無し）＝素の色
	else if (B.csL.w > 0.5) {   // Cesium の模型の照明（@ortho-earth/cesium の setMeshLighting）＝固定光・style の light・fx.pbr の代わり
		var ci: CsIn; ci.base = srgbDecode(P.p1.rgb); ci.n = n; ci.pos = F.eye - in.toEye; ci.v = normalize(in.toEye); ci.metallic = B.pbr0.x; ci.rough = B.pbr0.y; ci.ao = 1.0; ci.emissive = vec3f(0.0); ci.sunK = sunK; ci.cc = B.cc.xy; ci.ncc = n;
		lit = csLit(ci, B.sh, B.csL, B.csC, B.csI);
	}
	if (B.csL.w > 2.5) { lit = min(ltBase * csPhong(select(n, -n, B.csL.w > 3.5 && fe < 0.0)), vec3f(1.0)); }   /* clamped as Cesium's 8-bit target does before blending: a translucent face lit over 1 is not brighter */   // czm_phong（entity geometry）・4＝閉じた外観（faceForward なし＝裏は書かれた法線のまま）
	if (B.ln.x > 0.5) { lit += ltBase * localLights(n, F.eye - in.toEye); }   // 局所の光源（W2）
	let cwin = cityWin(select(n, normalize(gnRaw * sign(dot(gnRaw, n))), g2 > 1e-18), in.wl, wlx, wly);   // 夜の街明かり（cs.y＝0 のバッチ＝模型などは何もしない）・向きは面の幾何法線（面内で一定＝角で丸めた頂点法線でも壁は壁）
	lit = mix(lit, cwin.rgb, cwin.w);
	let wm = cwin.w * B.cs.z * (1.0 - in.fog);   // 窓の印＝canvas の α を 1−wm に（後処理の夜の色が窓だけ暗くしない・cs.z＝grade の間だけ）
	var c = mix(lit, F.fogColor, in.fog);
	c = mix(c, in.csFog.rgb, in.csFog.a);   // Cesium の霧
	return vec4f(c, 1.0 - wm);
}
`;

// 星空劇場（z<4 の世界ビュー・STARS_VS/FS・STARLINE_FS・NIGHT_FS の移植）。
// ・星/惑星＝GL は gl_PointSize の点。WebGPU に点サイズが無い＝**インスタンス四角形**（6頂点/星・
//   corner を size×device px で screen 空間に広げ、FS で soft disc）。
// ・星座線/黄道/天の赤道＝gl.LINES → topology "line-list"（1px・GL と同じ）。色は per-buffer uniform（LC）。
// ・夜面＝フルスクリーン・単位球レイキャストで夜半球を夜紺で減光（globe/contour と同じ全画面パス）。
// 天球の向きは恒星時 GMST の y 軸回転（バッファ不変・時刻は uniform）。u_sky＝遠近表現（ズームに線形）。
export const SKY_WGSL = /* wgsl */`
struct Sky {
	mvp: mat4x4f,
	rayF: vec4f,       // 夜面レイキャスト（#65・旧 invMvp の枠）：視線の基底（CPU f64）
	rayX: vec4f,
	rayY: vec4f,
	eyeC: vec4f,       // xyz＝目・w＝|E|²−1
	gmst: vec2f,       // (cos, sin) 恒星時
	fadeSky: vec2f,    // (fade=出現α, sky=天球倍率)
	viewport: vec2f,   // device px（星の四角形展開）
	pad: vec2f,
	sun: vec3f,        // 夜面の太陽方向（地球固定・単位）
	alpha: f32,        // 夜面の濃さ
};
${RAY}
@group(0) @binding(0) var<uniform> SK: Sky;
@group(1) @binding(0) var<uniform> LC: vec4f;   // 星座線の色（per-buffer）
fn rotY(cel: vec3f) -> vec3f {   // 天球→地球固定＝GMST の y 軸回転（STARS_VS と同式）
	return vec3f(cel.x * SK.gmst.x + cel.z * SK.gmst.y, cel.y, cel.z * SK.gmst.x - cel.x * SK.gmst.y);
}
const QUAD = array<vec2f, 6>(vec2f(-0.5, -0.5), vec2f(0.5, -0.5), vec2f(-0.5, 0.5), vec2f(-0.5, 0.5), vec2f(0.5, -0.5), vec2f(0.5, 0.5));
struct StarOut { @builtin(position) pos: vec4f, @location(0) col: vec4f, @location(1) uv: vec2f };
@vertex fn vsStar(@builtin(vertex_index) vi: u32, @location(0) a_cel: vec3f, @location(1) a_col: vec4f, @location(2) a_size: f32) -> StarOut {
	var o: StarOut;
	let d = rotY(a_cel);
	let p = SK.mvp * vec4f(d, 0.0);
	let corner = QUAD[vi];
	// GL: gl_Position=vec4(p.xy*sky,0,p.w) の点を、corner を size×2/viewport（NDC）で広げる（×p.w＝rasterの/w相殺）
	o.pos = vec4f(p.xy * SK.fadeSky.y + corner * (a_size * 2.0 / SK.viewport) * p.w, 0.0, p.w);
	o.uv = corner;
	o.col = vec4f(a_col.rgb, a_col.a * SK.fadeSky.x);
	return o;
}
@fragment fn fsStar(in: StarOut) -> @location(0) vec4f {
	let r = length(in.uv) * 2.0;                     // GL gl_PointCoord 相当（edge-mid=1・corner=1.41）
	let a = in.col.a * smoothstep(1.0, 0.3, r);      // 柔らかい円盤＝回転中のシマーを抑える
	return vec4f(in.col.rgb * a, a);                 // premultiplied
}
struct LineOut { @builtin(position) pos: vec4f, @location(0) col: vec4f };
@vertex fn vsLine(@location(0) a_cel: vec3f) -> LineOut {
	var o: LineOut;
	let d = rotY(a_cel);
	let p = SK.mvp * vec4f(d, 0.0);
	o.pos = vec4f(p.xy * SK.fadeSky.y, 0.0, p.w);    // w<0（背後）は自然にクリップ
	o.col = vec4f(LC.rgb, LC.a * SK.fadeSky.x);
	return o;
}
@fragment fn fsLine(in: LineOut) -> @location(0) vec4f {
	return vec4f(in.col.rgb * in.col.a, in.col.a);   // premultiplied
}
struct NOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex fn vsNight(@builtin(vertex_index) vi: u32) -> NOut {
	var o: NOut;
	let p = vec2f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u));
	o.ndc = p;
	o.pos = vec4f(p, 0.0, 1.0);
	return o;
}
@fragment fn fsNight(in: NOut) -> @location(0) vec4f {
	let h = sphereRay(in.ndc, SK.rayF, SK.rayX, SK.rayY, SK.eyeC);   // #65
	if (h.t < 0.0) { discard; }
	let Pt = h.A + h.t * h.d;
	let night = smoothstep(0.08, -0.18, dot(Pt, SK.sun));   // 太陽直下から遠い半球ほど夜
	let a = night * SK.alpha;
	if (a <= 0.001) { discard; }
	return vec4f(vec3f(0.0, 0.02, 0.078) * a, a);           // v1 の夜紺（premultiplied）
}
`;

// overlay（外部ベクタ=geopbf/e-Stat/N02）の stencil-then-cover 塗り（STENCIL_VS/FS・COVER_FS の移植）。
// 塗りは巻き数（FRONT+1/BACK-1・NOTEQUAL 0）で決まる＝earcut 不要でロバスト。フレーム（origin/mvp/elev/fog）は
// per-scene で違う＝呼び出し側が dynamic offset で Frame(group0)＋DrawP(group1) を切替。塗り色は DrawP.p1。
// 線は LINE_WGSL を流用（同じ dynamic frame レイアウトで別パイプライン）＝ここには面（stencil/cover）だけ。
export const OVERLAY_WGSL = /* wgsl */`
${FRAME}
struct SOut { @builtin(position) pos: vec4f };
@vertex fn vsStencil(@location(0) a_delta: vec2f) -> SOut {
	var o: SOut;
	// 塗り(fan)を地形にドレープ＝FILL_WGSL と同じ標高変位。elev 無しだと塗りが海抜0の平面に貼られ、
	// 地形に沿う境界線と乖離して浮く（本人報告 2026-08-12・豊浦町ハイライト）。p0.y=線と同じリフト(3m)で一致。
	let ll = F.origin + a_delta;
	let rel = deltaToRel(a_delta);
	let dir = F.originPt + rel;
	let df = 1.0 - smoothstep(F.params.y * 0.8, F.params.y * 2.0, distance(F.eye, dir));
	let h = (elevL(ll) + P.p0.y) * F.elevP.x * df;   // 案A＝overlay 塗りも描画メッシュ面に乗せる（F.fineP.z＝?lineelev で軽い版）
	var relW = rel + h * liftDir(ll, dir);
	// p0.z=1（wdepr＝全球スケールのポリゴン）＝裏半球の頂点を地平円へ射影クランプ＝球体カリング
	// （gl/glsl.js STENCIL_VS u_sphereClip と対＝裏側は円周に縮退・地平線跨ぎは可視部だけを囲む＝
	// 投影折返しの±1巻き数斑を根絶）。通常 overlay は p0.z=0＝完全不変。
	if (P.p0.z > 0.5) {
		var Pt = F.originPt + relW;
		let e2 = dot(F.eye, F.eye);
		if (dot(Pt, F.eye) < 1.0) {
			let Pp = Pt - F.eye * (dot(Pt, F.eye) / e2);
			let lp = length(Pp);
			var t = normalize(vec3f(-F.eye.z, 0.0, F.eye.x));
			if (lp > 1e-6) { t = Pp / lp; }
			Pt = F.eye / e2 + sqrt(max(1.0 - 1.0 / e2, 0.0)) * t;
			relW = Pt - F.originPt;
		}
	}
	// 巻き数で塗る＝fan の形は問わない。クリップ座標のまま（GL[-w,w]→WebGPU[0,w] へ z 写像・深度は off）
	let c = F.clipT + F.mvp * vec4f(relW, 0.0);
	o.pos = vec4f(c.xy, (c.z + c.w) * 0.5, c.w);
	return o;
}
@fragment fn fsNull(in: SOut) -> @location(0) vec4f { return vec4f(0.0); }   // colorWriteMask 0 で無視
struct CoOut { @builtin(position) pos: vec4f };
@vertex fn vsCover(@builtin(vertex_index) vi: u32) -> CoOut {
	var o: CoOut;
	o.pos = vec4f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u), 0.5, 1.0);
	return o;
}
@fragment fn fsCover(in: CoOut) -> @location(0) vec4f {
	return vec4f(P.p1.rgb * P.p1.a, P.p1.a);   // premultiplied 塗り色（DrawP.p1）
}
`;

// 等高線（CONTOUR_FS の移植）：真俯瞰でだけ、フルスクリーン各画素でカメラ光線×単位球→lon/lat→elev→iso線を
// fwidth で AA。紙の地形図の等高線＝平面で標高を語る。ベクタの下に敷く。
export const CONTOUR_WGSL = /* wgsl */`
${FRAME}
struct COut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> COut {
	var o: COut;
	let p = vec2f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u));
	o.ndc = p;
	o.pos = vec4f(p, 0.0, 1.0);
	return o;
}
const R2D: f32 = 57.29577951308232;
fn elevAt(uv: vec2f) -> f32 {   // 等高線は edgeFade 無し（GL CONTOUR_FS と同じ・uv 範囲外=0）。uv＝原点相対（#65）
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 0.0; }
	return textureSampleLevel(elevTex, elevSamp, uv, 0.0).r;
}
fn band(g: f32) -> f32 {   // iso線：整数の g で 1（fwidth で画面一定幅・AA）。勾配ゼロ抑制＝平坦地に等高線の面は無い
	let dd = abs(fract(g + 0.5) - 0.5);
	let fw = fwidth(g);
	let w = fw * 0.5 + 1e-5;
	return (1.0 - smoothstep(0.0, w, dd)) * smoothstep(0.0, 1e-4, fw);
}
@fragment fn fs(in: COut) -> @location(0) vec4f {
	if (P.p1.y <= 0.002 || F.elevP.y < 0.5) { discard; }
	let h = sphereRay(in.ndc, F.rayF, F.rayX, F.rayY, F.eyeC);   // #65：視線は CPU f64 の基底・交点は原点相対 δ で持つ（絶対経緯度を経ない）
	if (h.t < 0.0) { discard; }
	let dl = F.eyeO.xyz + h.t * h.d;
	let dll = deltaLL(dl, F.originPt, F.trig.z, F.eyeO.w, F.ellP.x);   // 経緯度の差（deg・測地）
	let e = elevAt(F.elevOff.xy + dll * F.elevOff.zw);
	let landMask = smoothstep(0.5, 4.0, e);   // 海/データ無し(≈0)は等高線を出さない
	if (landMask <= 0.0) { discard; }
	let line = max(band(e / P.p0.w) * 0.2, band(e / P.p1.x) * 0.4);   // 主曲線ごく薄・計曲線も薄め
	let a = line * landMask * P.p1.y;
	if (a <= 0.003) { discard; }
	return vec4f(P.p0.rgb * a, a);   // premultiplied
}
`;

// 球体本体（フルスクリーン・レイキャスト）。GLOBE_VS/GLOBE_FS の忠実移植（Frame 非依存＝専用 UBO）。
// smoothstep の逆順引数（GLSL 黙認・WGSL 未定義）は 1-smoothstep(正順) へ等価書換済み。
export const GLOBE_WGSL = /* wgsl */`
struct Globe {
	rayF: vec4f,         // 全画面レイキャスト（#65・旧 invMvp の枠）：視線の基底（CPU f64・camera.js viewRays）
	rayX: vec4f,
	rayY: vec4f,
	eyeC: vec4f,         // xyz＝目の位置・w＝|E|²−1（f64）
	land: vec4f,
	atmo: vec4f,   // 大気色 rgb + 強さ(a)
	elevBounds: vec4f,   // 全球ハイプソ用（R90 全球窓の被覆）
	whP: vec4f,          // (出現度whK, hasElev, ell, hasClim)
	seaC: vec4f,         // 海の平色（NE流の淡青）
	farBounds: vec4f,    // far床（世界帯z<8=R90全球固定窓）の被覆＝近窓の外を受ける（タイラーのバグ根治 9/2）
	farP: vec4f,         // (hasFar, 近窓縁フェード幅deg, Cesium の霧の濃さ＝csFogDensity, 0)
	misc: vec4f,         // (globeAlpha=球体の不透明度・本人裁定 2026-09-13, Cesium の地面の大気の効き 0..1, Cesium の大気を点ける 0/1, Cesium の空の大気 0/1)＝view.csAtmo（../csatmo.ts）
	sun: vec4f,          // 大気散乱（#46 段 1）：xyz＝太陽の方向（地球固定）・w＝散乱を点ける度合い（fx.atmosphere × 全球ハイプソの出現度＝0 は従来のリム光と霞）
	anc: vec4f,          // 錨（#65）：xyz＝シーン原点の β単位球の点 O・w＝cos β0
	anc2: vec4f,         // xy＝原点 lon/lat（deg・測地）・z＝β0（rad）
	eyeO: vec4f,         // xyz＝目−O（f64 で引く）＝交点 δ＝eyeO＋t·d（原点相対・f32 で mm 級）
	atmP: vec4f,         // (太陽の強さ, 露出, 球の床の空気遠近の強さ 0..1＝地理の読みやすさのため既定は半分, 帯の幅 k＝殻を k 倍に広げ係数を 1/k＝色は物理のまま)
	cogOff: vec4f,       // 球の床の uv 係数（f64 前計算・#65）：ユーザ COG＝(原点の uv, 1/span)＝uv＝off＋δll·inv
	gndOff0: vec4f,      // 地面アトラス（前景/近/中/遠）＝同形
	gndOff1: vec4f,
	gndOff2: vec4f,
	gndOff3: vec4f,
	elevOff: vec4f,      // 近窓の標高（海面下 fsWdepr）＝同形
	cg: vec4f,           // 地面の照明（setGroundLighting・2026-10-26）＝Frame.cg と同形
	cgP: vec4f,
	cgC: vec4f,
	gm: vec4f,           // 地面の材質（setGroundMaterial・2026-10-28）＝terrain の P.tr/P.lx/P.dashP と同形（GM_WGSL）
	gmC: vec4f,
	gmP: vec4f,
	ugC: vec4f,          // 地下から見た球の裏面（Cesium の globe.undergroundColor）：rgb＋α・α<0＝切
	ugNF: vec4f,         // その α の距離 (near, nearValue, far, farValue)・距離は世界単位
	csHsb: vec4f,        // xyz＝空の大気の色相・彩度・明るさのずらし（Cesium の skyAtmosphere.hueShift…・csHsbShift）
	farLow: vec4f,       // 遠い平野（farLowland）：rgb＝地形の霧の色・w＝量 0..1（Frame.farLow と同じ値）
	farFog: vec4f,       // 同：(地形の霧の近端, 遠端)
};
@group(0) @binding(0) var<uniform> G: Globe;
// 地面の照明（setGroundLighting・Cesium の globe.enableLighting・2026-10-26）：経緯度（deg）の点の東・北・上（世界軸＝ECEF の (x, z, y)）での lambert。
//   cg＝xyz 光へ向く単位ベクトル（世界）・w 0 無し／1 地形の法線（gEN＝勾配 東・北 m/m）／2 楕円体の上向き。cgP＝(倍率, 足す値, 効き 0..1＝距離のフェード済み, 大気の夜側の明るさ)
fn cgLambert(ll: vec2f, gEN: vec2f, cg: vec4f, cgP: vec4f) -> f32 {
	let lr = ll * 0.017453292519943295;
	let cl = cos(lr.y); let sl = sin(lr.y); let co = cos(lr.x); let so = sin(lr.x);
	let L = vec3f(dot(cg.xyz, vec3f(-so, 0.0, co)), dot(cg.xyz, vec3f(-sl * co, cl, -sl * so)), dot(cg.xyz, vec3f(cl * co, sl, cl * so)));
	let n = select(normalize(vec3f(-gEN, 1.0)), vec3f(0.0, 0.0, 1.0), cg.w > 1.5);
	let diff = clamp(max(dot(n, L), 0.0) * cgP.x + cgP.y, 0.0, 1.0);
	return mix(1.0, diff, cgP.z);
}
${CS_ATMO_WGSL}
${RAY}
${FAR_LOW_WGSL}
// 全球ハイプソ：標高（R90全球窓）＋気候場。未着/K=0 は dummy（whP が使用をゲート）
@group(0) @binding(1) var gElevTex: texture_2d<f32>;
@group(0) @binding(2) var gSamp: sampler;
@group(0) @binding(3) var gClimTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> WP: WorldPal;   // 世界パレット＝terrain 側 binding(2) と同一バッファ（同色契約）
fn gHpxHypso(ll: vec2f) -> vec3f {   // EqualTiles の段彩の絵（気候場の枠に張ってある・WP.hpx.x が門）＝terrain の tHpxHypso と同じ式
	var uv = hpxHypsoUV(ll); let l0 = floor(WP.hpx.y); let f = WP.hpx.y - l0;
	if (WP.hpx.x < 1.5) { return mix(textureSampleLevel(gClimTex, gSamp, uv, l0), textureSampleLevel(gClimTex, gSamp, uv, l0 + 1.0), f).rgb; }
	// 写実の色の段つき（絵は 4×6＝上 3 段が地図の色・下 3 段が写実の色）。WP.hpxLow.w＝写実の割合（引くほど 1）
	uv.y = uv.y * 0.5; let k = WP.hpxLow.w; var c = vec3f(0.0);
	if (k < 0.999) { c = mix(textureSampleLevel(gClimTex, gSamp, uv, l0), textureSampleLevel(gClimTex, gSamp, uv, l0 + 1.0), f).rgb; }
	if (k > 0.001) { let u2 = uv + vec2f(0.0, 0.5); c = mix(c, mix(textureSampleLevel(gClimTex, gSamp, u2, l0), textureSampleLevel(gClimTex, gSamp, u2, l0 + 1.0), f).rgb, k); }
	return c;
}
@group(0) @binding(5) var gFarTex: texture_2d<f32>;   // far床（未使用時は dummy。farP.x=0 ガード）
// ユーザ COG（terrain 側 group(2) binding(3-4) と同じ素材・低地は terrain の t フェードで抜けるためここが床）
@group(0) @binding(6) var gCogTex: texture_2d<f32>;
@group(0) @binding(7) var<uniform> GCG: GCogP;
struct GCogP { bbox: vec4f, p: vec4f };   // p＝(has, 組か, 境の u, 半テクセル)＝Cog0P と同じバッファ
// 地面アトラス（近/中/遠）＝基球の床（真俯瞰 2D の下地・地形の低地フェードの穴）。絶対経緯度→uv・行0＝北
@group(0) @binding(8) var gGnd0: texture_2d<f32>;
@group(0) @binding(9) var gGnd1: texture_2d<f32>;
@group(0) @binding(10) var gGnd2: texture_2d<f32>;
@group(0) @binding(11) var<uniform> GGD: GGndP;
@group(0) @binding(12) var gGnd3: texture_2d<f32>;
@group(0) @binding(13) var gGmRamp: texture_2d<f32>;   // 地面の材質のランプ（無ければ dummy＝G.gm.x=0 で不使用）
@group(0) @binding(14) var gGndSamp: sampler;   // 床の地面アトラス（ミップ・異方性 8＝地形の gndSamp と同じ）
${GM_WGSL("gGmColor", "gGmRamp", "gSamp")}
struct GGndP { w0: vec4f, w1: vec4f, w2: vec4f, w3: vec4f, p: vec4f };   // GndP と同じバッファ（p.y＝分割の画面 x）
${GND_UV_WGSL}
${WORLD_HYPSO_WGSL}
const R2Dg: f32 = 57.29577951308232;
fn gElevFar(ll0: vec2f) -> f32 {   // far床＝近窓の外の受け（GL elevFar と同式）
	if (G.farP.x < 0.5) { return 0.0; }
	let ll = vec2f(ll0.x - 360.0 * floor((ll0.x + 180.0) / 360.0), ll0.y);   // 経度を -180..180 へ（原点相対の経度は ±180 を越えうる）
	let uv = (ll - G.farBounds.xy) / G.farBounds.zw;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 0.0; }
	return textureSampleLevel(gFarTex, gSamp, uv, 0.0).r;
}
fn gElevAt(ll: vec2f) -> f32 { return gElevUV((ll - G.elevBounds.xy) / G.elevBounds.zw, ll); }
fn gElevUV(uv0: vec2f, ll: vec2f) -> f32 {   // uv＝原点相対で作った近窓の uv（#65）・ll＝far 床の受け（粗くて可）
	// 全球の窓（R90＝経度幅 360°）は経度が一周＝uv.x を折り返す。原点（最初の視点）から 180° 超回った先は原点相対の uv/経度が窓の外
	//（例 原点 138°E→米州で 276°）に出て far 床（世界帯では未読込＝0）へ落ち、陸が海色に抜けた（本人 2026-10-01「回すと欠ける」）
	var uv = uv0;
	if (G.elevBounds.z > 359.0) { uv.x = fract(uv.x); }
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return gElevFar(ll); }
	var fade = 1.0;
	if (G.farP.y > 0.0) {   // 近窓縁＝far値へ溶かす（R90全球窓=0＝従来どおり）
		let w = vec2f(G.farP.y) / G.elevBounds.zw;
		fade = min(smoothstep(0.0, w.x, min(uv.x, 1.0 - uv.x)), smoothstep(0.0, w.y, min(uv.y, 1.0 - uv.y)));
	}
	return mix(gElevFar(ll), textureSampleLevel(gElevTex, gSamp, uv, 0.0).r, fade);
}
// ── 大気散乱（#46 段 1・2026-09-26）＝Rayleigh＋Mie の単散乱・Nishita 流のレイマーチ。単位＝地球半径（1.0）。誇張しない＝実寸の殻と実測の係数。
// 視線 ATM_N 段・各段から太陽への透過は ATM_NS 段。太陽の方向は G.sun.xyz（地球固定）。露出＝1−exp(−L×露出)・出口で sRGB 符号化。
// 点ける度合い G.sun.w＝0 なら呼ばれない（従来のリム光と霞）。fsWdepr も同じ関数＝球の床と画素一致。
// 帯の幅 k＝G.atmP.w（本人裁定 2026-09-26＝4）：殻の上端とスケール高を k 倍・散乱係数を 1/k＝光学的厚みは不変＝色と明るさは物理のまま、帯の幅だけ k 倍
//（実寸 100 km は z2 で 1〜2px＝「寂しい」。k=4 で 6〜8px・旧リム光 1.09R は k≈6 相当）
const ATM_RT0: f32 = 0.0157;                         // 大気の上端 ≈ 100 km（半径比）
const ATM_HR0: f32 = 0.001256;                       // Rayleigh のスケール高 8 km
const ATM_HM0: f32 = 0.000188;                       // Mie 1.2 km
const ATM_BR0: vec3f = vec3f(36.9, 86.0, 210.9);     // Rayleigh 散乱係数（5.8/13.5/33.1 e-6 /m × 6371 km）
const ATM_BM0: f32 = 133.8;                          // Mie 散乱（21e-6 /m）
const ATM_BME0: f32 = 147.2;                         // Mie 消散（散乱×1.1）
fn atmK() -> f32 { return max(G.atmP.w, 1.0); }
fn atmRt() -> f32 { return 1.0 + ATM_RT0 * atmK(); }
const ATM_G: f32 = 0.76;                             // Mie の非対称
const ATM_N: i32 = 8;
const ATM_NS: i32 = 3;
struct AtmR { L: vec3f, T: vec3f };
// 球（半径 r）と半直線 o+t·d（d は単位）の交点 (t0,t1)。交わらなければ (-1,-1)
fn atmShell(o: vec3f, d: vec3f, r: f32) -> vec2f {
	let b = dot(o, d); let c = dot(o, o) - r * r; let h = b * b - c;
	if (h < 0.0) { return vec2f(-1.0); }
	let sq = sqrt(h);
	return vec2f(-b - sq, -b + sq);
}
fn atmDensity(p: vec3f) -> vec2f { let h = max(length(p) - 1.0, 0.0) / atmK(); return vec2f(exp(-h / ATM_HR0), exp(-h / ATM_HM0)); }
// p から太陽の方向へ上端までの光学的厚み（Rayleigh, Mie）。地球に遮られれば ∞ 扱い
fn atmOptSun(p: vec3f, s: vec3f) -> vec2f {
	let b = dot(p, s);
	if (b < 0.0 && dot(p, p) - b * b < 1.0) { return vec2f(1e9); }   // 最接近が前方かつ球の中＝地球の影
	let sh = atmShell(p, s, atmRt());
	let ds = max(sh.y, 0.0) / f32(ATM_NS);
	var od = vec2f(0.0);
	for (var i = 0; i < ATM_NS; i++) { od += atmDensity(p + s * (ds * (f32(i) + 0.5))) * ds; }
	return od;
}
// o+t·d の t∈[t0,t1] を積分。戻り＝散乱光 L（リニア・放射輝度）と透過率 T（rgb）
fn atmScatter(o: vec3f, d: vec3f, t0: f32, t1: f32, s: vec3f) -> AtmR {
	let mu = dot(d, s);
	let phR = 3.0 / (16.0 * 3.14159265) * (1.0 + mu * mu);
	let g2 = ATM_G * ATM_G;
	let phM = 3.0 / (8.0 * 3.14159265) * (1.0 - g2) * (1.0 + mu * mu) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * ATM_G * mu, 1.5));
	let ds = (t1 - t0) / f32(ATM_N);
	let BR = ATM_BR0 / atmK(); let BM = ATM_BM0 / atmK(); let BME = ATM_BME0 / atmK();
	var odV = vec2f(0.0); var sumR = vec3f(0.0); var sumM = vec3f(0.0);
	for (var i = 0; i < ATM_N; i++) {
		let p = o + d * (t0 + ds * (f32(i) + 0.5));
		let dn = atmDensity(p) * ds;
		odV += dn;
		let od = odV + atmOptSun(p, s);
		let tr = exp(-(BR * od.x + vec3f(BME * od.y)));
		sumR += tr * dn.x; sumM += tr * dn.y;
	}
	var r: AtmR;
	r.L = (sumR * BR * phR + sumM * BM * phM) * G.atmP.x;
	r.T = exp(-(BR * odV.x + vec3f(BME * odV.y)));
	return r;
}
fn atmTone(L: vec3f) -> vec3f { return srgbEncodeG(vec3f(1.0) - exp(-L * G.atmP.y)); }
fn srgbEncodeG(c: vec3f) -> vec3f { let x = max(c, vec3f(0.0)); return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308)); }
fn srgbDecodeG(c: vec3f) -> vec3f { let x = max(c, vec3f(0.0)); return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045)); }
// 球に当たった画素の空気遠近＝base（表示空間）を透過率で減らし散乱光を足す（リニアで合成し戻す）。k＝点ける度合い（従来の霞と混ぜる）
fn atmGround(base: vec3f, A: vec3f, Pt: vec3f, viewDir: vec3f, k: f32) -> vec3f {
	let ndv = clamp(dot(Pt, viewDir), 0.0, 1.0);
	let haze = pow(1.0 - ndv, 3.0);
	let old = mix(base, G.atmo.rgb, haze * G.atmo.a * 0.9);
	if (k <= 0.0) { return old; }
	let dn = normalize(Pt - A);
	let sh = atmShell(A, dn, atmRt());
	let t0 = max(sh.x, 0.0); let t1 = length(Pt - A);
	let r = atmScatter(A, dn, t0, t1, G.sun.xyz);
	let kg = G.atmP.z;   // 床の空気遠近の強さ（宇宙から見た陸の青い霞は物理どおりだと段彩が読みにくい＝既定は半分・view.atmGround で調整）
	// 露出のトーン（1−exp）は散乱光だけに掛ける＝地の色（表示用の段彩）は透過率で減らすだけ（トーンまで掛けると 0.91→0.6 に潰れる・2026-09-26 実機）
	let lin = srgbDecodeG(base) * mix(vec3f(1.0), r.T, kg) + (vec3f(1.0) - exp(-r.L * G.atmP.y)) * kg;
	let phys = srgbEncodeG(min(lin, vec3f(1.0)));
	return mix(old, phys, k);
}
struct GOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> GOut {
	var o: GOut;
	let p = vec2f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u));
	o.ndc = p;
	o.pos = vec4f(p, 0.0, 1.0);
	return o;
}
// 球の床が深度を書く変種（view.globeDepth・gl の u_gDepth と同じ）：G.farP.w＝0.5·logCoef。不透明な地面（α≥0.5）だけ球の交点の対数深度・他は 1（＝消した値）。
// 光線は t あたり clip w が 1 増える（viewRays の正規化・f64 の mvp）＝w＝t。地下の目（裏面）は書かない
struct GFragD { @location(0) c: vec4f, @builtin(frag_depth) d: f32 };
@fragment fn fsDepth(in: GOut) -> GFragD {
	var o: GFragD;
	let c = globeColor(in);
	o.d = 1.0;
	let h = sphereRay(in.ndc, G.rayF, G.rayX, G.rayY, G.eyeC);
	if (h.t > 0.0 && c.a >= 0.5) { o.d = clamp(log2(1.0 + h.t) * G.farP.w, 0.0, 1.0); }   // 深度は手前の面の α で（裏面は模型の後ろ）
	o.c = globeBack(in, c);
	return o;
}
@fragment fn fs(in: GOut) -> @location(0) vec4f { return globeBack(in, globeColor(in)); }
// 球の裏面（Cesium の translucency の backFace・G.cgC.w）：手前の地面の色の穴（colorToAlpha）の向こう＝遠い根の床の画像を下に敷く（霞・照明なし・gl と同じ）
// a ground atlas window at the origin-relative lon/lat dll: xy = its uv, z = its weight (1 inside, fading to 0 over the outer 4%, 0 outside).
// An edge at a pole is no edge of the ground (the pole cap is in the window) and keeps the weight: faded there, the coarsest window let
// the floor through (a dark smudge at the pole). u is not wrapped (#1063): a window a turn wide or more holds imagery only in −180…180,
// so the longitude is folded into that range instead (#1065, below)
fn gndWin(dll: vec2f, off: vec4f) -> vec3f {
	// a window a turn wide or more (globe zoom) holds imagery only for lon −180…180, but dll is relative to the floor anchor (the view
	// centre since #1062): anchor ± 180° reaches past ±180 → fold that lon back by a turn (else the far side samples empty atlas = navy)
	var dl = dll;
	if (abs(off.z) * 360.0 <= 1.001) { let lon = G.anc2.x + dl.x; if (lon < -180.0) { dl.x += 360.0; } else if (lon > 180.0) { dl.x -= 360.0; } }
	let u = off.xy + dl * off.zw;
	let vS = off.y + (-90.0 - G.anc2.y) * off.w; let vN = off.y + (90.0 - G.anc2.y) * off.w;
	let e0 = select(u.y, 1.0, min(abs(vS), abs(vN)) < 1e-3 && u.y >= -1e-3);
	let e1 = select(1.0 - u.y, 1.0, min(abs(vS - 1.0), abs(vN - 1.0)) < 1e-3 && u.y <= 1.0 + 1e-3);
	// 1 周以上の窓の東西の縁は地面の縁ではない（経度を畳んだ継ぎ目）＝溶かさない。溶かすと全部の窓が経度 ±180° で 0 に寄り、極の向こう側に V 字の抜けが出た（2026-12-03 実機・gndMix0 の gndEdge1 と同じ扱い）
	let ex = select(min(u.x, 1.0 - u.x), 1.0, abs(off.z) * 360.0 <= 1.001);
	return vec3f(u, clamp(min(ex, min(e0, e1)) / 0.04, 0.0, 1.0));
}
// the ground atlas (up to 4 windows, finest first) at the origin-relative lon/lat dll, premultiplied: one copy for the near side
// (globeColor) and the far side (globeBack), so a change to the window weights reaches both (#1061 had to patch two copies)
fn gndAtlas(dll: vec2f, px: f32) -> vec4f { return gndAtlasG(dll, px, vec2f(0.0), vec2f(0.0)); }
// 床の絵の標本化の勾配：画素の経緯度の微分（deg）→ 窓の uv の微分（gndUV0 と同じく v は上下逆・見比べの半分幅は x を半分）。
// 傾けた低地で床の絵が 1 画素に数 texel 入る所を LOD 0 の 1 点で読むと、海岸の地色の細い縁がギザギザに抜け、動くと揺れた（2026-12-20・宇和島 75°）
// ＝地形の側（gndMix0 の textureSample）と同じく縮小版と異方性で読む。地平の縁（隣の画素が空）で微分が跳ぶ所は 0.05 で頭打ち
fn gndUVGrad(d: vec2f, off: vec4f) -> vec2f {
	var g = vec2f(d.x * off.z, -d.y * off.w);
	if (GGD.p.y >= 0.0) { g.x = g.x * 0.5; }
	let lim = 8.0 * abs(g.y) + 1e-7; g.x = clamp(g.x, -lim, lim);   // 地形の gndGrad と同じ（極の近くで u の微分だけが大きい＝異方性の上限 8 倍まで）
	let L = length(g); if (L > 0.05) { g = g * (0.05 / L); }
	return g;
}
fn gndAtlasG(dll: vec2f, px: f32, dX: vec2f, dY: vec2f) -> vec4f {
	let k0 = gndWin(dll, G.gndOff0); let k1 = gndWin(dll, G.gndOff1); let k2 = gndWin(dll, G.gndOff2); let k3 = gndWin(dll, G.gndOff3);
	let w0 = k0.z;
	let w1 = select(0.0, k1.z, GGD.p.x > 1.5);
	let w2 = select(0.0, k2.z, GGD.p.x > 2.5);
	let w3 = select(0.0, k3.z, GGD.p.x > 3.5);
	let g0 = textureSampleGrad(gGnd0, gGndSamp, gndUV0(k0.xy, px, GGD.p.y), gndUVGrad(dX, G.gndOff0), gndUVGrad(dY, G.gndOff0));
	let g1 = textureSampleGrad(gGnd1, gGndSamp, gndUV0(k1.xy, px, GGD.p.y), gndUVGrad(dX, G.gndOff1), gndUVGrad(dY, G.gndOff1));
	let g2 = textureSampleGrad(gGnd2, gGndSamp, gndUV0(k2.xy, px, GGD.p.y), gndUVGrad(dX, G.gndOff2), gndUVGrad(dY, G.gndOff2));
	let g3 = textureSampleGrad(gGnd3, gGndSamp, gndUV0(k3.xy, px, GGD.p.y), gndUVGrad(dX, G.gndOff3), gndUVGrad(dY, G.gndOff3));
	return mix(mix(mix(mix(vec4f(0.0), g3, w3), g2, w2), g1, w1), g0, w0);
}
fn globeBack(in: GOut, c: vec4f) -> vec4f {
	if (G.cgC.w < 0.5 || c.a >= 0.999) { return c; }
	let h = sphereRay(in.ndc, G.rayF, G.rayX, G.rayY, G.eyeC);
	if (h.t <= 0.0 || h.disc < 0.0) { return c; }
	let t2 = (-h.bb + sqrt(h.disc)) / (2.0 * h.aa);
	let dll = deltaLL(G.eyeO.xyz + t2 * h.d, G.anc.xyz, G.anc.w, G.anc2.z, G.whP.z);
	var b = vec4f(G.land.rgb * G.land.a, G.land.a);
	if (GGD.p.x > 0.5) {
		let gc = gndAtlas(dll, in.pos.x);
		b = b * (1.0 - gc.a) + gc;
	}
	return c + b * G.misc.x * (1.0 - c.a);
}
fn globeColor(in: GOut) -> vec4f {
	let h = sphereRay(in.ndc, G.rayF, G.rayX, G.rayY, G.eyeC);   // #65：視線は CPU f64 の基底・交点は桁落ちなし
	let A = h.A; let d = h.d; let aa = h.aa; let bb = h.bb; let cc = h.cc;
	let aDotd = bb * 0.5; let tstar = -aDotd / aa;
	var t = h.t;
	var ug = false;   // 目が球の中（地下）＝前方の遠い根＝球の裏面（Cesium の globe.undergroundColor・gl と同じ）
	let disc = bb * bb - 4.0 * aa * cc;
	if (t < 0.0 && G.ugC.a >= 0.0 && cc < 0.0 && disc >= 0.0) { t = (-bb + sqrt(disc)) / (2.0 * aa); ug = true; }
	// 地面の材質の等高線用 fwidth(標高)＝ここ（空の return より前＝一様な制御の流れ）で。WGSL の掟：微分は画素ごとの分岐の後では呼べず、
	// Tint が 'fwidth' must only be called from uniform control flow でパイプラインごと落とす（Metal の実 WebGPU で地球が真っ黒）。naga は見逃す
	// 床の絵（地面アトラス）を読む勾配＝画素の経緯度の微分（ここ＝一様な制御の流れで取る。空の画素は目の真下の点＝地平の縁だけ跳ぶ・gndUVGrad で頭打ち）
	let dllG = deltaLL(G.eyeO.xyz + max(t, 0.0) * d, G.anc.xyz, G.anc.w, G.anc2.z, G.whP.z);
	let gndDX = dpdx(dllG); let gndDY = dpdy(dllG);
	var gmDe = 0.0;
	if (G.gm.x > 0.5 && G.whP.y > 0.5) {
		let dllS = deltaLL(G.eyeO.xyz + max(t, 0.0) * d, G.anc.xyz, G.anc.w, G.anc2.z, G.whP.z);
		gmDe = fwidth(gElevAt(G.anc2.xy + dllS));
	}
	if (t < 0.0) {                             // 前方に球ヒット無し＝空：地平の霞から宇宙へ連続減衰
		if (G.misc.z > 0.5) {   // Cesium の空の大気（gl と同じ）
			if (G.misc.w < 0.5) { discard; }
			let cs = csSkyL(A * CS_R, normalize(d), 0.0, G.cg.xyz, select(-1.0, G.cgP.w, G.cg.w > 0.5), G.csHsb.xyz);   // lit by the sun with the globe's lighting (Cesium's dynamic atmosphere)
			if (cs.a <= 0.002) { discard; }
			return cs;
		}
		let lenA = length(A);
		var m = lenA;
		if (tstar > 0.0) { m = sqrt(max((cc + 1.0) - aDotd * aDotd / aa, 0.0)); }
		var g = 1.0 - smoothstep(1.0, 1.09, m);
		g = g * (1.0 - smoothstep(0.0, 0.55, dot(normalize(d), A / lenA)));
		let limbCol = mix(G.land.rgb, G.atmo.rgb, G.atmo.a * 0.9);
		let oa = g * g * mix(G.atmo.a, 1.0, g);
		let old = vec4f(mix(G.atmo.rgb, limbCol, g) * oa, oa);   // premultiplied（従来のリム光）
		let k = G.sun.w;
		if (k <= 0.0) { if (g <= 0.0 || G.atmo.a <= 0.0) { discard; } return old; }   // 大気の強さ 0（MapLibre の口＝sky の無い style）＝リム光も描かない（B5・gl と同じ）
		// 大気散乱（#46 段 1）：大気殻を通る区間だけ積分。殻の外＝宇宙＝discard（星がそのまま）。星は透過率のぶん透ける（α＝1−平均透過率）
		let dn = normalize(d);
		let sh = atmShell(A, dn, atmRt());
		var phys = vec4f(0.0);
		if (sh.y > 0.0) {
			let r = atmScatter(A, dn, max(sh.x, 0.0), sh.y, G.sun.xyz);
			let a = clamp(1.0 - (r.T.x + r.T.y + r.T.z) / 3.0, 0.0, 1.0);
			phys = vec4f(atmTone(r.L), a);
		}
		let o = mix(old, phys, k);
		if (o.a <= 0.002) { discard; }
		return o;
	}
	let Pt = A + t * d;                                                       // 絶対（霞・大気・低ズームの粗い用途）
	let dll = deltaLL(G.eyeO.xyz + t * d, G.anc.xyz, G.anc.w, G.anc2.z, G.whP.z);   // 原点相対の経緯度差（deg・測地）＝uv の正本（#65）
	let ll = G.anc2.xy + dll;                                                  // 絶対経緯度（粗くて可＝ハイプソ・気候）
	var base = G.land.rgb;
	// 床の不透明度（B5・gl の ba と同じ）＝G.land.a。透明を明示した地図（clearAlpha・Cesium の globe.baseColor TRANSPARENT）だけ CPU が land.a を載せる（他は 1＝従来とビット同一）
	var ba = mix(G.land.a, 1.0, G.whP.x);
	if (G.whP.x > 0.001 && WP.hpx.x > 0.5) {   // EqualTiles の段彩の絵を貼るだけ（海の色も絵の中・標高アトラスを待たない）
		base = mix(base, gHpxHypso(ll), G.whP.x);
	} else if (G.whP.x > 0.001 && G.whP.y > 0.5) {   // 全球ハイプソ：標高×気候→配色＋陰影（gl/glsl.js GLOBE_FS と同式）
		let e = gElevAt(ll);
		let tsz = vec2f(textureDimensions(gElevTex, 0));
		let dstep = G.elevBounds.w / tsz.y;
		let hx = gElevAt(ll + vec2f(dstep, 0.0)) - e;
		let hy = gElevAt(ll + vec2f(0.0, dstep)) - e;
		let shade = select(clamp(0.86 + (-hx + hy) * 0.00013, 0.62, 1.08), 1.0, G.cg.w > 0.5);   // 地面の照明（Cesium）の間は陰影は lambert が受け持つ
		let landK = smoothstep(0.2, 4.0, e);   // 海(=0クランプ)↔陸の境（低平地を海に沈めない・干拓地級のみ海側）
		let clim = textureSampleLevel(gClimTex, gSamp, climUV(ll), 0.0).rg;
		let hyp = mix(G.seaC.rgb, worldHypsoColor(e, ll, clim, G.whP.w) * shade, landK);
		base = mix(base, hyp, G.whP.x);
	}
	if (GCG.p.x > 0.5) {   // ユーザ COG（uv＝原点相対の係数＝f32 の絶対経緯度を経ない・#65）
		let cuv = G.cogOff.xy + dll * G.cogOff.zw;
		if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
			var cv = 1.0 - cuv.y;
			if (GCG.p.y > 0.5) { cv = clamp(cv * 0.5, GCG.p.w, 0.5 - GCG.p.w) + select(0.0, 0.5, cuv.x >= GCG.p.z); }   // 見比べ（cogPairV と同式）
			let cc = textureSampleLevel(gCogTex, gSamp, vec2f(cuv.x, cv), 0.0);
			base = mix(base, cc.rgb, cc.a);
		}
		ba = 1.0;
	}
	if (GGD.p.x > 0.5) {   // 地面アトラス（球の床）：uv＝原点相対の係数（#65＝写真の床がズーム摂動で揺れない）
		let gc = gndAtlasG(dll, in.pos.x, gndDX, gndDY);
		if (ba < 1.0) {   // 前乗算の重ね（gl の gndOver と同じ）＝穴（Cesium の colorToAlpha）は床の α のまま
			let ga = ba * (1.0 - gc.a) + gc.a;
			base = (base * ba * (1.0 - gc.a) + gc.rgb) / max(ga, 1e-4);
			ba = ga;
		} else { base = base * (1.0 - gc.a) + gc.rgb; }
	}
	if (G.gm.x > 0.5) {   // 地面の材質（Cesium の globe.material）＝球の床（低地の t フェードの穴と真俯瞰）にも地形面と同じ式で。標高が無い所は Cesium と同じく高さ 0 の色
		var e = 0.0; var gEN = vec2f(0.0);
		if (G.whP.y > 0.5) {
			e = gElevAt(ll); let dstep = G.elevBounds.w / vec2f(textureDimensions(gElevTex, 0)).y;
			gEN = vec2f((gElevAt(ll + vec2f(dstep, 0.0)) - e) / (dstep * ${MDEG} * max(cos(ll.y * 0.017453292519943295), 0.01)), (gElevAt(ll + vec2f(0.0, dstep)) - e) / (dstep * ${MDEG}));
		}
		let m = gGmColor(e, gEN, gmDe, G.gm, G.gmC, G.gmP); if (ba < 1.0) { base = (base * ba * (1.0 - m.a) + m.rgb * m.a) / max(ba * (1.0 - m.a) + m.a, 1e-4); ba = max(ba, m.a); } else { base = mix(base, m.rgb, m.a); }   // 標高の画素差は冒頭で（一様な制御の流れ）
	}
	if (G.cg.w > 0.5) { base *= G.cgC.rgb * cgLambert(ll, vec2f(0.0), vec4f(G.cg.xyz, 2.0), G.cgP); }   // 地面の照明（Cesium の globe.enableLighting）：遠景球は楕円体の上向きで
	if (G.farLow.w > 0.0) {   // 遠い平野：地形と同じ霧の近端・遠端・色で。紙の色の画素だけ、地形の霧（1 回目の fog）も同じに掛ける
		let ff = clamp((distance(A, Pt) - G.farFog.x) / max(G.farFog.y - G.farFog.x, 1e-6), 0.0, 1.0);
		base = mix(farLowland(base, ff, G.farLow.w), G.farLow.rgb, 0.5 * ff * G.farLow.w * smoothstep(0.73, 0.84, min(base.r, min(base.g, base.b))));   // 半分まで＝陸が海に見えない
	}
	let col = atmGround(base, A, Pt, normalize(A - Pt), G.sun.w);   // 空気遠近＝従来の霞か大気散乱（#46 段 1・G.sun.w）
	var colC = col;
	if (G.misc.z > 0.5) { let night = select(-1.0, G.cgP.w, G.cg.w > 0.5); colC = csFogL(csGroundL(base, A * CS_R, Pt * CS_R, G.misc.y, G.cg.xyz, night), A * CS_R, Pt * CS_R, G.farP.z, G.cg.xyz, night); }   // Cesium の地面の大気（遠くから）と霧（800 km より下・farP.z＝濃さ）＝従来の霞の代わり
	if (ug) {   // 裏面：霞・大気は掛けない＝床の色に undergroundColor を距離の α で重ねる（gl と同じ）
		let kd = clamp((t * sqrt(aa) - G.ugNF.x) / max(G.ugNF.z - G.ugNF.x, 1e-12), 0.0, 1.0);
		let ua = max(G.ugC.a, 0.0) * mix(G.ugNF.y, G.ugNF.w, kd);   // α<0＝undergroundColor 無し（切った面の向こうの裏面＝cgC.w）
		colC = G.ugC.rgb * ua + base * (1.0 - ua);
	}
	var outC = vec4f(colC * ba * G.misc.x, ba * G.misc.x);   // 球体の不透明度（地中の震源等を透かす）
	// 球が透ける時（globe:false・translucency）は Cesium と同じく空の大気の殻が地面の向こうに見える（gl と同じ）
	if (G.misc.z > 0.5 && G.misc.w > 0.5 && G.misc.x < 1.0) { let cs = csSky2(A * CS_R, normalize(d), select(1.0, 2.0, G.misc.x > 0.0)); outC += cs * (1.0 - outC.a); }
	return outC;
}
// 海面下の陸地（wdepr）カバー：stencil-then-cover の cover 側を「landK=1 強制のハイプソ本体」で塗る＝
// 海→海面下→陸の描画順（2026-09-01 本人設計・gl/glsl.js WDEPR_FS と対）。同モジュール＝globe と同一バインド
//（G/gElevTex/gSamp/gClimTex）を共有し、色は globe パスの陸側と画素単位で厳密一致＝ポリゴン境界が
// e≳4m（landK≈1）の土地に落ちれば継ぎ目が消える。α＝whP.x（whK フェード）。
@fragment fn fsWdepr(in: GOut) -> @location(0) vec4f {
	let h = sphereRay(in.ndc, G.rayF, G.rayX, G.rayY, G.eyeC);   // #65
	let A = h.A; let d = h.d; let aa = h.aa; let bb = h.bb; let disc = h.disc;
	if (disc < 0.0) { discard; }
	let t = (-bb - sqrt(disc)) / (2.0 * aa);
	if (t < 0.0) { discard; }
	let Pt = A + t * d;
	let dll = deltaLL(G.eyeO.xyz + t * d, G.anc.xyz, G.anc.w, G.anc2.z, G.whP.z);   // 原点相対（#65）
	let ll = G.anc2.xy + dll;
	let uv = G.elevOff.xy + dll * G.elevOff.zw;
	let e = gElevUV(uv, ll);
	let tsz = vec2f(textureDimensions(gElevTex, 0));
	let dstep = G.elevBounds.w / tsz.y;
	let hx = gElevUV(uv + vec2f(dstep * G.elevOff.z, 0.0), ll + vec2f(dstep, 0.0)) - e;
	let hy = gElevUV(uv + vec2f(0.0, dstep * G.elevOff.w), ll + vec2f(0.0, dstep)) - e;
	let shade = clamp(0.86 + (-hx + hy) * 0.00013, 0.62, 1.08);
	let clim = textureSampleLevel(gClimTex, gSamp, climUV(ll), 0.0).rg;
	// 以降は fs（globe）の末尾と厳密同式（landK=1 だけが違い）：紙とのwhK混合も大気ヘイズも同じに通し、
	// α=1 の不透明で置く＝ポリゴン境界の e≳4m では画素値が globe と bit 一致し縁が完全に消える。
	var hyp = worldHypsoColor(e, ll, clim, G.whP.w) * shade;   // landK=1 強制＝「陸」の上塗り
	// 海面下の締め（NE流「最深帯」）：0→-60m で僅かに暗く・緑側へ＝乾燥帯でも読める（gl WDEPR_FS と同式）
	hyp = mix(hyp, hyp * WP.belowSea.rgb, clamp(-e / 60.0, 0.0, 1.0));
	if (WP.hpx.x > 0.5) { hyp = WP.hpxLow.rgb; }   // EqualTiles の段彩の絵の時＝絵の低地の色（絵の中では標高 0 以下は海の色＝海面下の陸はここが塗る）
	let base = mix(G.land.rgb, hyp, G.whP.x);
	return vec4f(atmGround(base, A, Pt, normalize(A - Pt), G.sun.w) * G.misc.x, G.misc.x);   // 球体の不透明度に従う・空気遠近は globe fs と同じ関数（画素一致）
}
// 10度レチクル（v1 ortho-map geoGraticule10/Canvas2D の移植・gl GRAT_FS と対）：レイ→球→測地経緯度→
// 10°格子への画素距離を fwidth で解析AA（≈0.7px 白細線）。度距離の上限ゲート＝極（経線収束）と atan 継ぎ目で
// fwidth が爆発して線が面に化けるのを防ぐ。d3.geoGraticule10 と同じ約束＝±80°打切り・90°毎の経線だけ極まで。
// 出現度＝G.seaC.w（レンダラが z帯フェード×基礎αを書く）。
@fragment fn fsGrat(in: GOut) -> @location(0) vec4f {
	let h = sphereRay(in.ndc, G.rayF, G.rayX, G.rayY, G.eyeC);   // #65
	let A = h.A; let d = h.d; let aa = h.aa; let bb = h.bb; let disc = h.disc;
	if (disc < 0.0) { discard; }
	let t = (-bb - sqrt(disc)) / (2.0 * aa);
	if (t < 0.0) { discard; }
	let Pt = A + t * d;
	let bl = asin(clamp(Pt.y, -1.0, 1.0));
	let latD = bl * R2Dg + G.whP.z * (0.0016792203863837047 * sin(2.0 * bl) + 0.0000014098905530233192 * sin(4.0 * bl)) * R2Dg;
	let ll = vec2f(atan2(Pt.z, Pt.x) * R2Dg, latD);
	let fw = max(fwidth(ll), vec2f(1e-6));
	let g10 = abs(fract(ll / 10.0 + 0.5) - 0.5) * 10.0;
	var mer = (1.0 - smoothstep(0.25, 0.75, g10.x / fw.x)) * (1.0 - smoothstep(0.8, 1.6, g10.x));
	let par = (1.0 - smoothstep(0.25, 0.75, g10.y / fw.y)) * (1.0 - smoothstep(0.8, 1.6, g10.y)) * step(abs(latD), 80.0);
	let in80 = step(abs(latD), 80.0);
	let g90 = abs(fract(ll.x / 90.0 + 0.5) - 0.5) * 90.0;
	let mer90 = (1.0 - smoothstep(0.25, 0.75, g90 / fw.x)) * (1.0 - smoothstep(0.8, 1.6, g90));
	mer = mer * in80 + mer90 * (1.0 - in80);
	let a = max(mer, par) * G.seaC.w * WP.grat.w;
	if (a <= 0.003) { discard; }
	return vec4f(WP.grat.rgb * a, a);   // premultiplied（既定=白）
}
`;

// テクスチャ/マテリアル付きの派生（glTF/GLB 直読み・2026-09-20）＝MESH_WGSL からの文字列派生（本体は不変・gl/glsl.js MESH_TEX_* と同じ考え）。
// 頂点に a_uv(f32x2)・a_col(unorm8x4＝baseColorFactor×COLOR_0＝glTF の規約どおりリニア)、group(3)＝サンプラ＋テクスチャ（rgba8unorm-srgb ビュー＝標本はリニア・出口で srgbEncode・#46 段 0）。色だけ「建物色」→「頂点色×テクスチャ」、α は alphaMode ごと（OPAQUE=無視・MASK=cutoff で discard・BLEND=前乗算で合成＝target の blend は既定で premultiplied）。
/** 置き換えの対：[錨（ちょうど 1 度だけ出る）, 置換]。 */
type WgslPair = readonly [string, string];
const deriveWgsl = (src: string, pairs: readonly WgslPair[], label: string): string => pairs.reduce((s, [a, b]) => { if (s.split(a).length !== 2) throw new Error(`wgsl derive(${label}): anchor missing/ambiguous: ${a.slice(0, 50)}`); return s.replace(a, b); }, src);
// 動いている間だけの軽いピクセルシェーダ（?meshlitefs・2026-11-08）＝素の建物メッシュを、間引き（meshshed）が点いている間だけこの派生で描く。
// 落としたもの：discard（裏面は巻き順を揃えた束をラスタライザが捨てる＝cullMode front・meshwind.ts）・画面微分・街明かり・PBR／Cesium／style の光・局所の光源・輪郭線・Cesium の霧・
// varying 7 本→2 本。残したもの：接地リフト（頂点）・固定光の陰影・霧。1＝深度は画素で書く（fragDepthWgsl＝他の層と同じ）・2＝深度は頂点だけ（early-Z が戻る代わりに地形との境に帯が出うる）
export const MESH_LITE_WGSL = /* wgsl */`
${FRAME}
struct PB { meshOrigin: vec4f, clipMesh: vec4f, alpha: vec4f, pbr0: vec4f, emis: vec4f, lp: vec4f, sh: array<vec4f, 9>, pad: vec4f, ln: vec4f, lt: array<vec4f, 32>, xf: mat3x3f, xt: vec4f, sl0: vec4f, sl1: vec4f, cs: vec4f, csL: vec4f, csC: vec4f, csI: vec4f, eyeRel: vec4f, tint: vec4f, tintB: vec4f, sil: vec4f, cc: vec4f, dr0: vec4f, dr1: vec4f, dr2: vec4f };   // dr0/dr1＝重ねる絵の uv の平面写像（原点相対の位置 → u・v＝float 256〜263）・dr2.x＝重ねる絵あり（set "meshDrape"）   // tint/tintB＝Cesium の Model.color（float 240〜245）：tint＝色 rgba・tintB.x＝混ぜ方（−1 無し・0 HIGHLIGHT・1 REPLACE・間 MIX の量）・tintB.y＝輪郭線の太さ（device px）・sil＝輪郭線の色 rgba（float 248〜251・Model.silhouetteColor）   // eyeRel＝F.eye − meshOrigin（CPU double・float 236〜238）＝toEye を原点相対で組む（近接の裏面判定）   // csL/csC/csI＝Cesium の模型の照明（setMeshLighting・float 224〜235）：csL＝(光へ向く世界系の単位ベクトル, on)・csC＝(光の色×強さ HDR, 一様な環境で L00 が 1 になる倍率)・csI＝(拡散の係数, 鏡面の係数, 鏡面の環境の立方体図あり, その最大 mip)・sh[9] の xyz には Cesium の並びの SH9   // sl0/sl1＝style の light（setLight・float 212〜219）：sl0＝(東, 北, 上, on)・sl1＝(色 rgb, 強さ)／cs.x＝1 で頂点色は sRGB（押し出し＝表示空間の色・float 220）・cs.y＝街明かりの強さ（float 221）・cs.z＝1 で窓の明かりを canvas の α に印す（夜の色 grade の間・float 222）   // xf/xt＝バッチの剛体変換（glTF の rigid アニメ・W4・float 196〜211・xt.w＝on）   // pad＝clipO の枠（断面の派生が clipO に替える）・ln.x＝局所の光源の数（W2）・lt＝8 灯×(A,B,C,D)（light.js localLightsPayload と同じ並び）   // xyz+cullBack, clip錨, alpha.z＝noLift（1＝地形へ持ち上げない）・alpha.w＝drape（1＝DTM 保証域に縛らず持ち上げる・2026-09-22）。
@group(2) @binding(0) var<uniform> B: PB;
struct PlLiteOut {
	@builtin(position) pos: vec4f,
	@location(0) n: vec3f,
	@location(3) fog: f32,
};
@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f) -> PlLiteOut {
	var o: PlLiteOut;
	let ap = select(a_pos, B.xf * a_pos + B.xt.xyz, B.xt.w > 0.5);
	let wp = B.meshOrigin.xyz + ap;
	let dir = normalize(wp);
	o.n = select(a_normal.xyz, B.xf * a_normal.xyz, B.xt.w > 0.5);
	o.fog = fogOf(wp);
	let lat = geoLat(degrees(asin(clamp(dir.y, -1.0, 1.0))));
	let lon = degrees(atan2(dir.z, dir.x));
	let lb = P.p0;
	let inX = smoothstep(0.0, 0.05, min(lon - lb.x, lb.x + lb.z - lon));
	let inY = smoothstep(0.0, 0.05, min(lat - lb.y, lb.y + lb.w - lat));
	var hE = 0.0;
	if (B.alpha.z < 0.5) { if (F.ellP.z > 0.5) { hE = elev1(vec2f(lon, lat)); } else { hE = elev(vec2f(lon, lat)); } }
	let h = hE * F.elevP.x * select(inX * inY, 1.0, B.alpha.w > 0.5) * (1.0 - B.alpha.z);
	var p = B.clipMesh + F.mvp * vec4f(ap + h * liftDir(vec2f(lon, lat), dir), 0.0);
	p.z = logDepthZ(p.w);
	o.pos = p;
	return o;
}
@fragment fn fs(in: PlLiteOut) -> @location(0) vec4f {
	let n = normalize(in.n);
	let up = normalize(B.meshOrigin.xyz);   // 束の原点の動径＝束の中では一定（画素の動径との差は数 km で 0.05° 以下）
	let e0 = cross(vec3f(0.0, 1.0, 0.0), up);
	let east = select(normalize(e0), vec3f(1.0, 0.0, 0.0), dot(e0, e0) < 1e-12);
	let north = cross(up, east);
	let L = normalize(north * 0.44 + up * 0.90);
	let d = clamp(dot(n, L) * 0.28 + 0.76, 0.72, 1.0);   // MESH_WGSL の固定光と同じ式
	return vec4f(mix(P.p1.rgb * d, F.fogColor, in.fog), 1.0);
}
`;
// 模型（3D Tiles・glb・I3S・押し出し）の「素の束」の速い道（2026-11-11・Galaxy Tab A11+／Mali で PLATEAU の 3D Tiles の周回が 30 fps＝Navara の半分）。
// 3D Tiles の束は材質が何であれ MESH_TEX_WGSL（テクスチャ 5 枚の標本・法線マップの接線・PBR／Cesium／style の光・街明かり・輪郭線・Cesium の霧・塗る絵・重ねる絵）で
// 描いていた＝テクスチャの無い白い建物でも 1 画素ごとに既定の 1×1 を 5 回標本化し、頂点ごとに asin・atan2・Cesium の霧を計算する。
// この版は「その束がこのフレームで実際に使う物」だけを残す＝絵は MESH_TEX_WGSL の同じ条件の枝と同じ式（renderer の fastOf が条件を全部見てから選ぶ）：
//   束＝テクスチャ・塗る絵・重ねる絵・tint・輪郭線・split・CustomShader・剛体変換・線のリボンが無い／不透明（MASK・BLEND でない）／両面（FS の裏面捨てが無い）／地平線の手前に全部ある（front の discard が無い）
//   フレーム＝影・断面の派生でない／Cesium の照明・style の light・局所の光源・fx.pbr・Cesium の霧が無い
// 残る物：固定光（局所系・画素の動径）・法線を視線側へ返す判定（幾何法線＝画面微分）・霞（頂点）・頂点色（リニア → 表示空間。束が 1 色なら CPU が済ませた B.fc）。
// 落とした物：discard（＝早期深度・Mali の隠面除去を妨げる物が FS に無い。深度を画素で書く #62 は fragDepthWgsl が従来どおり足す）・テクスチャ標本 5＋1・varying 9→4（uv・wl・ol・csFog・front）・
// 頂点の asin／atan2／smoothstep（持ち上げない束＝B.alpha.z＝noLift／焼き済みは一様な分岐で丸ごと飛ばす＝3D Tiles の絶対高さは常にここ）。
// 頂点＝a_pos・a_normal・a_col（uv は結ばない）。group(3)（テクスチャ）は無い＝plLayout。逃げ道＝?meshfast=0
export const MESH_TEX_FAST_WGSL = /* wgsl */`
${FRAME}
struct PB { meshOrigin: vec4f, clipMesh: vec4f, alpha: vec4f, pbr0: vec4f, emis: vec4f, lp: vec4f, sh: array<vec4f, 9>, pad: vec4f, ln: vec4f, lt: array<vec4f, 32>, xf: mat3x3f, xt: vec4f, sl0: vec4f, sl1: vec4f, cs: vec4f, csL: vec4f, csC: vec4f, csI: vec4f, eyeRel: vec4f, tint: vec4f, tintB: vec4f, sil: vec4f, cc: vec4f, dr0: vec4f, dr1: vec4f, dr2: vec4f, fc: vec4f };   // MESH_WGSL の PB＋fc（float 268〜271）＝束が 1 色の時の表示空間の色（w＝1・CPU が sRGB へ符号化済み）
@group(2) @binding(0) var<uniform> B: PB;
struct PlFastOut {
	@builtin(position) pos: vec4f,
	@location(0) n: vec3f,
	@location(1) toEye: vec3f,
	@location(3) fog: f32,
	@location(5) col: vec4f,
};
@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f, @location(3) a_col: vec4f) -> PlFastOut {
	var o: PlFastOut;
	let wp = B.meshOrigin.xyz + a_pos;
	o.n = a_normal.xyz;
	o.toEye = B.eyeRel.xyz - a_pos;
	o.fog = fogOf(wp);
	o.col = a_col;
	var lift = vec3f(0.0);
	if (B.alpha.z < 0.5) {   // 地形へ持ち上げる束だけ（MESH_WGSL と同じ式）。noLift／焼き済み＝h は厳密に 0＝足さないのと同じ
		let dir = normalize(wp);
		let lat = geoLat(degrees(asin(clamp(dir.y, -1.0, 1.0))));
		let lon = degrees(atan2(dir.z, dir.x));
		let lb = P.p0;
		let inX = smoothstep(0.0, 0.05, min(lon - lb.x, lb.x + lb.z - lon));
		let inY = smoothstep(0.0, 0.05, min(lat - lb.y, lb.y + lb.w - lat));
		var hE = 0.0;
		if (F.ellP.z > 0.5) { hE = elev1(vec2f(lon, lat)); } else { hE = elev(vec2f(lon, lat)); }
		lift = (hE * F.elevP.x * select(inX * inY, 1.0, B.alpha.w > 0.5)) * liftDir(vec2f(lon, lat), dir);
	}
	var p = B.clipMesh + F.mvp * vec4f(a_pos + lift, 0.0);
	p.z = logDepthZ(p.w);
	o.pos = p;
	return o;
}
@fragment fn fs(in: PlFastOut) -> @location(0) vec4f {
	let gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));   // 面の幾何法線（MESH_WGSL と同じ）
	var n = normalize(in.n);
	let g2 = dot(gnRaw, gnRaw);
	let fe = select(dot(n, normalize(in.toEye)), dot(normalize(gnRaw * sign(dot(gnRaw, n))), normalize(in.toEye)), g2 > 1e-18);
	if (fe < 0.0) { n = -n; }   // 両面＝法線を視線側へ
	let up = normalize(F.eye - in.toEye);
	let e0 = cross(vec3f(0.0, 1.0, 0.0), up);
	let east = select(normalize(e0), vec3f(1.0, 0.0, 0.0), dot(e0, e0) < 1e-12);
	let north = cross(up, east);
	let L = normalize(north * 0.44 + up * 0.90);
	let d = clamp(dot(n, L) * 0.28 + 0.76, 0.72, 1.0);
	var base = B.fc.rgb;
	if (B.fc.w < 0.5) { base = srgbEncode(select(in.col.rgb, srgbDecode(in.col.rgb), B.cs.x > 0.5)); }   // 色の混じる束＝画素ごとに（MESH_TEX_WGSL の tx → srgbEncode と同じ）
	return vec4f(mix(base * d, F.fogColor, in.fog), 1.0);
}
`;
export const MESH_TEX_WGSL = deriveWgsl(MESH_WGSL, [
	["@group(2) @binding(0) var<uniform> B: PB;\n", "@group(2) @binding(0) var<uniform> B: PB;\nfn tintW(c: vec3f) -> vec3f { if (B.tintB.x < -0.5) { return c; } let m = mix(c, B.tint.rgb, B.tintB.x); return m * mix(B.tint.rgb, vec3f(1.0), ceil(B.tintB.x)); }   // Cesium の ModelColorStage（diffuse はリニア）\n@group(3) @binding(0) var texS: sampler;\n@group(3) @binding(1) var texT: texture_2d<f32>;\n@group(3) @binding(2) var texMR: texture_2d<f32>;\n@group(3) @binding(3) var texN: texture_2d<f32>;\n@group(3) @binding(4) var texOcc: texture_2d<f32>;\n@group(3) @binding(5) var texEm: texture_2d<f32>;\n@group(3) @binding(99) var texP: texture_2d<f32>;\n// imagery draped on the mesh (set \"meshDrape\": Cesium3DTileset.imageryLayers): uv = the window's plane map of the origin-relative point, over the base colour by its alpha in display space. Level 0 = no derivatives.\n// The picture sits in texP's slot (a batch with a paint picture has no drape: one more texture would pass the 16 sampled textures per stage)\nfn drapeW(c: vec4f, p: vec3f) -> vec4f { if (B.dr2.x < 0.5) { return c; } let uv = vec2f(dot(B.dr0.xyz, p) + B.dr0.w, dot(B.dr1.xyz, p) + B.dr1.w); if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return c; } let d = textureSampleLevel(texP, texS, uv, 0.0); return vec4f(srgbDecode(mix(srgbEncode(c.rgb), d.rgb, d.a)), c.a); }\n// the style colour of the feature under this texel (feature ID texture, nearest texel; alpha 0 = no colour), blended like tintW in display space (Cesium colorBlendMode)\nfn paintW(c: vec4f, uv: vec2f) -> vec4f { if (B.tintB.z < -0.5) { return c; } let sz = vec2i(textureDimensions(texP)); let p = textureLoad(texP, clamp(vec2i(floor(uv * vec2f(sz))), vec2i(0), sz - 1), 0); if (p.a < 0.5) { return c; } let m = mix(srgbEncode(c.rgb), p.rgb, B.tintB.z) * mix(p.rgb, vec3f(1.0), ceil(B.tintB.z)); return vec4f(srgbDecode(m), c.a); }\n"],
	["\t@location(3) fog: f32,\n};", "\t@location(3) fog: f32,\n\t@location(4) uv: vec2f,\n\t@location(5) col: vec4f,\n};"],
	["@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f) -> PlOut {\n\tvar o: PlOut;\n", "@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f, @location(2) a_uv: vec2f, @location(3) a_col: vec4f) -> PlOut {\n\tvar o: PlOut;\n\to.uv = a_uv; o.col = a_col;\n"],
	["\tlet gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));\n", "\tlet gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));\n\tlet txT = drapeW(paintW(textureSample(texT, texS, in.uv), in.uv), B.eyeRel.xyz - in.toEye);   // uniform control flow（discard より前）・塗る絵（meshPaint）\n\tlet tx = vec4f(tintW(txT.rgb * select(in.col.rgb, srgbDecode(in.col.rgb), B.cs.x > 0.5)), txT.a * in.col.a);   // cs.x＝頂点色が sRGB（押し出し）＝リニアへ戻してから掛ける＝出口の srgbEncode で元の色（gl と同じ絵・2026-10-13）\n\tlet mr = textureSample(texMR, texS, in.uv); let nm = textureSample(texN, texS, in.uv); let oc = textureSample(texOcc, texS, in.uv); let em = textureSample(texEm, texS, in.uv);   // #46 段 2＝材質 4 枚（無い物は 1×1 の既定）\n\tlet dpx = dpdx(in.toEye); let dpy = dpdy(in.toEye); let dux = dpdx(in.uv); let duy = dpdy(in.uv);   // 法線マップの接線（微分＝ここで確定）\n"],
	["\tvar ltBase = P.p1.rgb;   // 局所の光源（W2）", "\tvar ltBase = srgbEncode(tx.rgb);   // 局所の光源（W2）"],
	["\tvar lit = P.p1.rgb * d;   // 従来（fx.pbr off）\n", "\tif (tx.a < B.alpha.x) { discard; }\n\tlet a = select(1.0, select(tx.a, 1.0, B.alpha.y > 1.5) * select(1.0, B.tint.a, B.tintB.x > -0.5), B.alpha.y > 0.5);   // alpha.y＝1 BLEND・2 Model.color の α だけで半透明\n\tvar lit = srgbEncode(tx.rgb) * d;   // 従来（fx.pbr off）＝tx はリニア（srgb ビュー）・陰影 d は表示空間\n"],
	["\t\tvar pi: PbrIn; pi.base = srgbDecode(P.p1.rgb); pi.n = n; pi.pos = F.eye - in.toEye; pi.v = normalize(in.toEye); pi.metallic = 0.0; pi.rough = 1.0; pi.ao = 1.0; pi.sunK = sunK; pi.lp = B.lp; pi.fill = B.sh[0].w;\n\t\tlit = srgbEncode(min(pbrShade(pi, B.sh), vec3f(1.0)));\n",
	 "\t\t// normal map via screen-space tangents (no TANGENT attribute; degenerate = plain normal). default 1x1 (128,128,255) = identity\n\t\tlet nmv = vec3f((nm.xy * 2.0 - 1.0) * B.pbr0.z, nm.z * 2.0 - 1.0);\n\t\tlet dp1 = -dpx; let dp2 = -dpy;\n\t\tlet dp2p = cross(dp2, n); let dp1p = cross(n, dp1);\n\t\tlet T = dp2p * dux.x + dp1p * duy.x; let Bt = dp2p * dux.y + dp1p * duy.y;\n\t\tlet mx = max(dot(T, T), dot(Bt, Bt));\n\t\tvar nn = n;\n\t\tif (mx > 1e-20) { let im = inverseSqrt(mx); nn = normalize(T * im * nmv.x + Bt * im * nmv.y + n * max(nmv.z, 0.05)); }\n\t\tvar pi: PbrIn; pi.base = tx.rgb; pi.n = nn; pi.pos = F.eye - in.toEye; pi.v = normalize(in.toEye); pi.metallic = clamp(B.pbr0.x * mr.b, 0.0, 1.0); pi.rough = clamp(B.pbr0.y * mr.g, 0.04, 1.0); pi.ao = mix(1.0, oc.r, B.pbr0.w); pi.sunK = sunK; pi.lp = B.lp; pi.fill = B.sh[0].w;\n\t\tlit = srgbEncode(min(pbrShade(pi, B.sh) + B.emis.rgb * em.rgb, vec3f(1.0)));   // emissive (srgb view = linear) added as is\n"],
	["\tif (B.csL.w > 1.5) { lit = P.p1.rgb; }", "\tif (B.csL.w > 1.5) { lit = srgbEncode(tx.rgb); }"],   // unlit＝テクスチャの素の色
	["\t\tvar ci: CsIn; ci.base = srgbDecode(P.p1.rgb); ci.n = n; ci.pos = F.eye - in.toEye; ci.v = normalize(in.toEye); ci.metallic = B.pbr0.x; ci.rough = B.pbr0.y; ci.ao = 1.0; ci.emissive = vec3f(0.0); ci.sunK = sunK; ci.cc = B.cc.xy; ci.ncc = n;\n",
	 "\t\tlet cnm = vec3f((nm.xy * 2.0 - 1.0) * B.pbr0.z, nm.z * 2.0 - 1.0);   // 法線マップ（fx.pbr の経路と同じ接線）\n\t\tlet cdp1 = -dpx; let cdp2 = -dpy; let cdp2p = cross(cdp2, n); let cdp1p = cross(n, cdp1);\n\t\tlet cT = cdp2p * dux.x + cdp1p * duy.x; let cB = cdp2p * dux.y + cdp1p * duy.y; let cmx = max(dot(cT, cT), dot(cB, cB));\n\t\tvar cn = n; if (cmx > 1e-20) { let im = inverseSqrt(cmx); cn = normalize(cT * im * cnm.x + cB * im * cnm.y + n * max(cnm.z, 0.05)); }\n\t\tvar ci: CsIn; ci.base = tx.rgb; ci.n = cn; ci.pos = F.eye - in.toEye; ci.v = normalize(in.toEye); ci.metallic = clamp(B.pbr0.x * mr.b, 0.0, 1.0); ci.rough = clamp(B.pbr0.y * mr.g, 0.04, 1.0); ci.ao = mix(1.0, oc.r, B.pbr0.w); ci.emissive = B.emis.rgb * em.rgb; ci.sunK = sunK; ci.cc = B.cc.xy; ci.ncc = n;\n"],
	["\tc = mix(c, in.csFog.rgb, in.csFog.a);   // Cesium の霧\n\treturn vec4f(c, 1.0 - wm);\n}\n", "\tc = mix(c, in.csFog.rgb, in.csFog.a);   // Cesium の霧\n\treturn vec4f(c * a, a);\n}\n"],
], "MESH_TEX_WGSL");
// 利用者のシェーダ（Cesium の CustomShader・2026-10-29）＝MESH_TEX_WGSL に、利用者の GLSL を WGSL へ写した物（csshader.ts csWgsl）を差し込む（gl/glsl.ts meshCustomGLSL と対）。
// group(3) の binding 6＝CU（J・V・misc＝(czm_frameNumber, 0, UNLIT, TRANSLUCENT)・利用者の uniform）・7〜＝利用者のテクスチャ（sampler と texture の対）。a_mc＝location 4・mc＝location 9。
// 材質は Cesium の MaterialStageFS と同じに組む（diffuse＝base×(1−金属)・specular＝f0・occlusion・emissive は材質 4 枚から）・照明は csLit を材質から取る形（csLitM）
export function meshCustomWGSL(spec: CsSpec): { code: string; textures: string[]; cuSize: number; layout: ReturnType<typeof csWgsl>["layout"] } {
	const w = csWgsl(spec, 3, 6);
	const s = MESH_TEX_WGSL, i = s.indexOf("fn csLit(i: CsIn, sh: array<vec4f, 9>, csL: vec4f, csC: vec4f, csI: vec4f) -> vec3f {"), j = s.indexOf("\n}\n", i);
	const csLitM = deriveWgsl(s.slice(i, j + 3), [
		["fn csLit(i: CsIn, sh: array<vec4f, 9>, csL: vec4f, csC: vec4f, csI: vec4f) -> vec3f {", "fn csLitM(i: CsIn, f0m: vec3f, sh: array<vec4f, 9>, csL: vec4f, csC: vec4f, csI: vec4f) -> vec3f {"],
		["let diffuse = olMix(i.base * (1.0 - i.metallic)); let f0 = mix(vec3f(0.04), i.base, i.metallic);", "let diffuse = olMix(i.base); let f0 = f0m;"],
	], "csLitM");
	const code = deriveWgsl(MESH_TEX_WGSL, [
		["@group(3) @binding(5) var texEm: texture_2d<f32>;\n", "@group(3) @binding(5) var texEm: texture_2d<f32>;\n" + w.decl + csLitM],
		["\t@location(5) col: vec4f,\n};", "\t@location(5) col: vec4f,\n\t@location(9) mc: vec4f,\n\t@location(10) uvm: vec2f,\n};"],
		["@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f, @location(2) a_uv: vec2f, @location(3) a_col: vec4f) -> PlOut {\n\tvar o: PlOut;\n\to.uv = a_uv; o.col = a_col;\n",
		 "@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_normal: vec4f, @location(2) a_uv: vec2f, @location(3) a_col: vec4f, @location(4) a_mc: vec4f, @location(5) a_uvm: vec2f) -> PlOut {\n\tvar o: PlOut;\n\to.uv = a_uv; o.col = a_col;\n\to.mc = a_mc; o.uvm = a_uvm;\n"],
		["\tlet ap = select(a_pos, B.xf * a_pos + B.xt.xyz, B.xt.w > 0.5);   // バッチの剛体変換（W4）＝原点相対のまま\n",
		 "\tvar ap = select(a_pos, B.xf * a_pos + B.xt.xyz, B.xt.w > 0.5);   // バッチの剛体変換（W4）＝原点相対のまま\n"
		 + (w.hasVs ? "\tcsVi.attributes = csAttrsOf(a_mc.xyz, B.meshOrigin.xyz + ap, CU.V * (ap - B.eyeRel.xyz) * 6378137.0, select(a_normal.xyz, B.xf * a_normal.xyz, B.xt.w > 0.5), a_uv, a_col, a_mc.w);\n"
			+ "\tcsVi.featureIds.featureId_0 = i32(a_mc.w + 0.5); csVi.metadata = csMetaOf(a_uvm);\n\tcsVo.positionMC = a_mc.xyz; csVo.pointSize = 1.0;\n\tvertexMain();\n"
			+ "\tap += CU.J * (csVo.positionMC - a_mc.xyz);\n\to.mc = vec4f(csVo.positionMC, a_mc.w);\n" : "")],
		["\tif (B.csL.w > 1.5) { lit = srgbEncode(tx.rgb); }",
		 "\tlet csUnlit = CU.misc.z > 0.5 || (B.csL.w > 1.5 && CU.misc.z > -0.5);\n\tlet csMet = select(clamp(B.pbr0.x * mr.b, 0.0, 1.0), 0.0, csUnlit);\n"
		 + "\tcsM.baseColor = tx; csM.diffuse = tx.rgb * (1.0 - csMet); csM.alpha = tx.a; csM.specular = mix(vec3f(0.04), tx.rgb, csMet); csM.roughness = clamp(B.pbr0.y * mr.g, 0.04, 1.0);\n"
		 + "\tcsM.normalEC = normalize(CU.V * n); csM.occlusion = mix(1.0, oc.r, B.pbr0.w); csM.emissive = B.emis.rgb * em.rgb;\n"
		 + (w.hasFs ? "\tcsFi.attributes = csAttrsOf(in.mc.xyz, F.eye - in.toEye, CU.V * (-in.toEye) * 6378137.0, n, in.uv, in.col, in.mc.w);\n\tcsFi.featureIds.featureId_0 = i32(in.mc.w + 0.5); csFi.metadata = csMetaOf(in.uvm);\n\tfragmentMain();\n" : "")
		 + "\tlet csN = normalize(transpose(CU.V) * csM.normalEC);\n\tvar csA = a;\n"
		 + "\tif (csUnlit) { lit = czm_linearToSrgb3(csM.diffuse); }   // UNLIT＝Cesium の lightingStage（diffuse を sRGB へ）\n"
		 + "\telse if (B.csL.w > 0.5) { var ci: CsIn; ci.base = csM.diffuse; ci.n = csN; ci.pos = F.eye - in.toEye; ci.v = normalize(in.toEye); ci.metallic = 0.0; ci.rough = csM.roughness; ci.ao = csM.occlusion; ci.emissive = csM.emissive; ci.sunK = sunK; lit = csLitM(ci, csM.specular, B.sh, B.csL, B.csC, B.csI); }\n"
		 + "\telse { lit = czm_linearToSrgb3(csM.diffuse) * d; }\n"
		 + "\tif (CU.misc.w > 0.5) { csA = clamp(csM.alpha, 0.0, 1.0); }\n"
		 + "\tif (true) { }"],   // 元の else if（csLit）・else を飲む
		["\treturn vec4f(c * a, a);\n}\n", "\treturn vec4f(c * csA, csA);\n}\n"],
	], "MESH_CS_WGSL");
	return { code, textures: w.textures, cuSize: w.layout.size, layout: w.layout };
}
// 模型の輪郭線（Cesium の Model.silhouetteColor／silhouetteSize・2026-10-29）＝同じ頂点を画面上で法線の向きへ tintB.y px 押し出して色で塗る殻。
// 模型の前に深度を書かずに描く＝模型が自分の上を塗り直し、外へはみ出した縁だけ残る（Cesium のステンシルの輪郭と同じ見え方）
export const MESH_SIL_WGSL = deriveWgsl(MESH_TEX_WGSL, [
	["\to.pos = p;\n\treturn o;\n}\n", "\tlet cn = (F.mvp * vec4f(o.n, 0.0)).xy;\n\tif (dot(cn, cn) > 1e-30) { p = vec4f(p.xy + normalize(cn) * B.tintB.y * 2.0 / F.viewport * p.w, p.zw); }\n\to.pos = p;\n\treturn o;\n}\n@fragment fn fsSil(in: PlOut) -> @location(0) vec4f {\n\tif (in.front < 0.0) { discard; }\n\treturn vec4f(B.sil.rgb * B.sil.a, B.sil.a);\n}\n"],
], "MESH_SIL_WGSL");


// 画像タイル層のアトラス合成（raster.js・RTT ドレープ・2026-09-21）＝gl/glsl.js RASTER_ATLAS_VS/FS と対。
// タイル（メルカトル）を経緯度整列の窓へ描く：頂点＝タイル北西隅からの dLL（格子の行は逆メルカトルの緯度）・A.off.xy＝タイル北西隅−窓南西隅（CPU f64）
// A.off.zw＝1/窓幅・A.uvT＝祖先の部分 uv・A.p.x＝不透明度。出力は前乗算。NDC y 上＝北（＝テクスチャ行0＝北＝標本化側で v 反転）。
export const RASTER_ATLAS_WGSL = /* wgsl */`
struct AP { off: vec4f, uvT: vec4f, p: vec4f };
@group(0) @binding(0) var<uniform> A: AP;
@group(1) @binding(0) var aS: sampler;
@group(1) @binding(1) var aT: texture_2d<f32>;
struct AOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) a_delta: vec2f, @location(1) a_uv: vec2f) -> AOut {
	var o: AOut;
	let p = (A.off.xy + a_delta) * A.off.zw;
	o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
	o.uv = A.uvT.xy + a_uv * A.uvT.zw;
	return o;
}
@fragment fn fs(in: AOut) -> @location(0) vec4f {
	let c = textureSample(aT, aS, in.uv);
	let a = c.a * A.p.x;
	return vec4f(c.rgb * a, a);
}
`;

// ベクタ塗りを地面アトラスへ焼く（RTT ドレープ・3D 限定・2026-09-21）＝gl/glsl.js ATLAS_FILL_VS/FS と対。頂点＝シーン原点相対 dLL（塗りの VBO そのまま）。
// group(0)＝Frame（origin・標高＝水域ゲート）・group(1)＝DrawP（未使用・レイアウト共有のため）・group(2)＝AtlP（dynamic offset：窓×スロット×ゲート）。
// A.off.xy＝シーン原点−窓南西隅（CPU f64）・A.off.zw＝1/窓幅・A.p.x＝seaGate・A.p.y＝baseAlpha。出力は前乗算。NDC y 上＝北。
export const ATLAS_FILL_WGSL = /* wgsl */`
${FRAME}
struct AtlP { off: vec4f, p: vec4f };
@group(2) @binding(0) var<uniform> A: AtlP;
struct AFOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) ll: vec2f };
@vertex fn vs(@location(0) a_delta: vec2f, @location(1) a_color: vec4f) -> AFOut {
	var o: AFOut;
	let p = (A.off.xy + a_delta) * A.off.zw;
	o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
	o.color = a_color;
	if (P.pz.x > 0.5) { o.color = P.pzC; }   // ズーム連続の色（V-Ph3＝S-P1-2・paint 表の (b) 類は md の派生がここを差し替える）
	o.ll = F.origin + a_delta;
	return o;
}
@fragment fn fs(in: AFOut) -> @location(0) vec4f {
	if (A.p.x > 0.5 && elev(in.ll) > 0.0) { discard; }   // 図郭外＝陸は塗り残す
	let a = in.color.a * A.p.y;
	if (a <= 0.003) { discard; }
	return vec4f(in.color.rgb * a, a);
}
`;

// 間引きの足元（2026-11-11・?shedfoot=0 で切る）：動いている間に建物メッシュを間引いた（meshShed）跡を、基図の建物の足形で建物の色に焼く＝地面の抜けを見せない。
// ATLAS_FILL の派生＝メッシュの被覆マスク（基図の押し出しを伏せるのと同じ 4 枚・uv は原点相対の (off, inv)）に掛かる画素だけ・色は FT.color（建物の色）。
// マスクは group(2) に AtlP と同居（md の派生が group(3) に paint 表を置く＝group を増やさない）。塗りの頂点色・paint 表は読まない
const FOOT_MASK = (i: number): string => `\tif (FT.count.x > ${i}u) { let uv${i} = FT.bbox[${i}].xy + in.rel * FT.bbox[${i}].zw; if (uv${i}.x >= 0.0 && uv${i}.x <= 1.0 && uv${i}.y >= 0.0 && uv${i}.y <= 1.0 && textureSampleLevel(footTex${i}, footSamp, uv${i}, 0.0).r > 0.5) { hit = true; } }\n`;
export const ATLAS_FOOT_WGSL = deriveWgsl(ATLAS_FILL_WGSL, [
	["@group(2) @binding(0) var<uniform> A: AtlP;\n",
	 "@group(2) @binding(0) var<uniform> A: AtlP;\nstruct FootP { count: vec4u, bbox: array<vec4f, 4>, color: vec4f };\n@group(2) @binding(1) var<uniform> FT: FootP;\n" +
	 "@group(2) @binding(2) var footTex0: texture_2d<f32>;\n@group(2) @binding(3) var footTex1: texture_2d<f32>;\n@group(2) @binding(4) var footTex2: texture_2d<f32>;\n@group(2) @binding(5) var footTex3: texture_2d<f32>;\n@group(2) @binding(6) var footSamp: sampler;\n"],
	["struct AFOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) ll: vec2f };",
	 "struct AFOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) ll: vec2f, @location(2) rel: vec2f };   // rel＝原点相対（マスクの uv・絶対経緯度の f32 ジッタを避ける＝BUILDING と同じ）"],
	["\to.ll = F.origin + a_delta;\n", "\to.ll = F.origin + a_delta;\n\to.rel = a_delta;\n"],
	["@fragment fn fs(in: AFOut) -> @location(0) vec4f {\n\tif (A.p.x > 0.5 && elev(in.ll) > 0.0) { discard; }   // 図郭外＝陸は塗り残す\n\tlet a = in.color.a * A.p.y;\n\tif (a <= 0.003) { discard; }\n\treturn vec4f(in.color.rgb * a, a);\n}",
	 "@fragment fn fs(in: AFOut) -> @location(0) vec4f {\n\tvar hit = false;\n" + [0, 1, 2, 3].map(FOOT_MASK).join("") +
	 "\tif (!hit) { discard; }   // メッシュの区の外＝基図の押し出しが立つ所（足元は塗らない＝静止の絵と同じ）\n\tlet a = FT.color.a * A.p.y;\n\treturn vec4f(FT.color.rgb * a, a);\n}"],
], "ATLAS_FOOT");

// ── 地面の色をタイルごとの絵に焼く（タイル単位の地面・2026-12-03）──
// 地面アトラス（経緯度の窓）の代わりに、地面のタイル（EqualTiles の 1 枚）の面の座標 (x, y) へ直接焼く＝極も経度 ±180° も経緯度の四角を通らない。
// 頂点は経緯度のまま（塗り・画像タイルの頂点バッファそのまま）＝VS で HEALPix の面の座標へ写す。EqualTiles の塗りは面の座標で切った直線＝頂点を写し戻せば辺もそのまま。
// ll＝(面の中心の経度からの差 度, 緯度 度)・face＝面の番号・n＝2^order・i0＝(ix, iy)。戻り＝(u, v, 有効)：u, v＝タイルの上の位置（0〜1・角から角）。
// 写し方は面ごとに続けて伸ばした式（面の縁の頂点が隣の面に丸められても途切れない）。遠い面の点（経度が 1.25 面ぶん以上離れる・反対の極の冠）は有効 0＝FS が捨てる
export const HPX_TILE_UV_WGSL = /* wgsl */`
${hpxLatWgsl("hpxLatT")}fn hpxTileUV(ll: vec2f, face: f32, n: f32, i0: vec2f) -> vec3f {
	let f = i32(face + 0.5); let row = f / 4; let k = f32(f % 4);
	let tq = ll.x / 90.0; let ttR = tq - 4.0 * floor((tq + 2.0) / 4.0);   // 面の中心からの経度（1＝90°）を ±2 に
	let lat = hpxLatT(clamp(ll.y, -90.0, 90.0)); let z = sin(lat * 0.017453292519943295);   // 測地緯度 → HEALPix の緯度（healpix.ts の hpxLat＝版が authalic なら等積緯度）
	var x: f32; var y: f32; var ok = abs(ttR) <= 1.25;
	if (row == 0 && z > 0.6666667) {   // 北の面・北の冠
		let tmp = 2.449489742783178 * sin((90.0 - lat) * 0.008726646259971648); let tp = 0.5 + ttR;   // √(3(1−z))＝√6·sin(余緯度/2)（極の際で 1−z が消えない）
		x = 1.0 - (1.0 - tp) * tmp; y = 1.0 - tp * tmp;
	} else if (row == 2 && z < -0.6666667) {   // 南の面・南の冠
		let tmp = 2.449489742783178 * sin((90.0 + lat) * 0.008726646259971648); let tp = 0.5 + ttR;
		x = tp * tmp; y = (1.0 - tp) * tmp;
	} else {   // 赤道帯の式（赤道の面は冠の点もこの式を伸ばす）。jP＝0.5＋tt−0.75z・jM＝0.5＋tt＋0.75z（tt＝面の中心＋差）
		if ((row == 0 && z < -0.6666667) || (row == 2 && z > 0.6666667)) { ok = false; }
		let c = select(k + 0.5, k, row == 1);
		let jP = 0.5 + c + ttR - 0.75 * z; let jM = 0.5 + c + ttR + 0.75 * z;
		let ifm = select(k, k + 1.0, row == 0); let ifp = select(k, k + 1.0, row == 2);
		x = jM - ifm; y = 1.0 - (jP - ifp);
	}
	return vec3f(x * n - i0.x, y * n - i0.y, select(0.0, 1.0, ok));
}
`;
// 陰影と段彩を地面アトラス（経緯度の窓）へ GPU で焼く（2026-12-18 Kenji「GO」：relief の worker〈CPU〉で 512 画素の絵を描かない）。
// 地面のタイル 1 枚ごとに、位置の格子（ctl）の升を窓の上へ置き（VS）、FS がそのタイルの標高（hf・標高の束の格子そのままの細かさ・16 bit）から陰影と段彩を出す。
// 式は relief-pure.ts の shadeGradStd（standard）と reliefTile と同じ。
// R.a＝(hfN, hfBase, hfStep, ctlN)・R.b＝(原点の緯度, 勾配の倍率 gk, 種類 0＝段彩／1＝陰影, 不透明度)・R.c＝(強さ I, k, ln(base), pb)・R.d＝(maxV, 方位 az0, 0, 0)・R.S／H／A＝事前乗算の影・光・縁の色
// R.w＝(タイルの原点 − 窓の南西隅：経度, 緯度, 1/窓の幅, 1/窓の高さ)
export const RELIEF_TILE_WGSL = /* wgsl */`${CTL_TRI_WGSL}
struct RP { a: vec4f, b: vec4f, c: vec4f, d: vec4f, S: vec4f, H: vec4f, A: vec4f, w: vec4f, e: vec4f };
@group(0) @binding(0) var<uniform> R: RP;
@group(1) @binding(0) var hfT: texture_2d<u32>;
@group(1) @binding(1) var ctlT: texture_2d<f32>;
@group(1) @binding(2) var anT: texture_2d<u32>;
struct Ramp { n: vec4f, e: array<vec4f, 16>, c: array<vec4f, 64> };
@group(2) @binding(0) var<uniform> RM: Ramp;
struct ROut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) a_ij: vec3f) -> ROut {
	var o: ROut;
	let ll = textureLoad(ctlT, vec2i(a_ij.xy + 0.5), 0).xy;
	let p = (R.w.xy + ll) * R.w.zw;
	o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
	o.uv = a_ij.xy / (R.a.w - 1.0);
	return o;
}
// 穴（65535＝海など、束の値が無い画素）は、束に在る祖先の格子（anT・R.e＝(一辺, 基準, 刻み, 0)）を同じ位置で双一次に（2026-12-18・CPU で穴を埋めない）
fn aAt(i: i32, j: i32) -> f32 { let m = i32(R.e.x) - 1; return R.e.y + R.e.z * f32(textureLoad(anT, vec2i(clamp(i, 0, m), clamp(j, 0, m)), 0).r); }
fn ancAt(i: i32, j: i32) -> f32 {
	if (R.e.x < 1.5) { return 0.0; }
	let k = (R.e.x - 1.0) / (R.a.x - 1.0); let x = f32(i) * k; let y = f32(j) * k; let am = R.e.x - 1.0;
	let a = i32(min(floor(x), am - 1.0)); let b = i32(min(floor(y), am - 1.0)); let fx = x - f32(a); let fy = y - f32(b);
	return mix(mix(aAt(a, b), aAt(a + 1, b), fx), mix(aAt(a, b + 1), aAt(a + 1, b + 1), fx), fy);
}
// hfT は外側に 1 周足した (hfN+2)²（隣のタイルの角・2026-12-19）＝角 (i, j) は hfT の (i+1, j+1)・i, j は −1〜hfN まで読める
fn hAt(i0: i32, j0: i32) -> f32 {
	let m = i32(R.a.x); let i = clamp(i0, -1, m); let j = clamp(j0, -1, m);
	let q = textureLoad(hfT, vec2i(i + 1, j + 1), 0).r;
	if (q == 65535u) { return ancAt(i, j); }
	return R.a.y + R.a.z * f32(q);
}
fn hBil(x: f32, y: f32) -> f32 {
	let m = R.a.x - 1.0; let cx = clamp(x, -1.0, m + 1.0); let cy = clamp(y, -1.0, m + 1.0);
	let i = i32(min(floor(cx), m)); let j = i32(min(floor(cy), m)); let fx = cx - f32(i); let fy = cy - f32(j);
	return mix(mix(hAt(i, j), hAt(i + 1, j), fx), mix(hAt(i, j + 1), hAt(i + 1, j + 1), fx), fy);
}
// 位置の格子（経緯度の原点からの差・度）を (u, v)（0〜1）で補う（逆対角の三角形・ctlTri）
fn posAt(u: f32, v: f32) -> vec2f {
	let cs = R.a.w - 1.0; let x = clamp(u, 0.0, 1.0) * cs; let y = clamp(v, 0.0, 1.0) * cs;
	let i = i32(min(floor(x), cs - 1.0)); let j = i32(min(floor(y), cs - 1.0)); let fx = x - f32(i); let fy = y - f32(j);
	let p00 = textureLoad(ctlT, vec2i(i, j), 0).xy; let p10 = textureLoad(ctlT, vec2i(i + 1, j), 0).xy;
	let p01 = textureLoad(ctlT, vec2i(i, j + 1), 0).xy; let p11 = textureLoad(ctlT, vec2i(i + 1, j + 1), 0).xy;
	return ctlTri(p00, p10, p01, p11, vec2f(fx, fy));
}
fn rampAt(h: f32) -> vec4f {
	let n = i32(RM.n.x);
	if (h <= RM.e[0].x) { return RM.c[0]; }
	if (h >= RM.e[(n - 1) / 4][(n - 1) % 4]) { return RM.c[n - 1]; }
	var l = 0;
	for (var k = 1; k < n; k++) { if (h >= RM.e[k / 4][k % 4]) { l = k; } else { break; } }
	let e0 = RM.e[l / 4][l % 4]; let e1 = RM.e[(l + 1) / 4][(l + 1) % 4];
	return mix(RM.c[l], RM.c[l + 1], (h - e0) / (e1 - e0));
}
@fragment fn fs(in: ROut) -> @location(0) vec4f {
	let u = in.uv.x; let v = in.uv.y; let m = R.a.x - 1.0;
	let x = u * m; let y = v * m;
	if (R.b.z < 0.5) { return rampAt(hBil(x, y)) * R.b.w; }
	// 勾配（東・北 m/m）：格子 1 歩の中央差分を、1 歩が東・北へ進む m（位置の格子の差）で直す。
	//   高さは縁でも ±1 歩（外の 1 周＝隣のタイルの角・2026-12-19 Kenji「隣のタイルの 1 列を使って勾配を中央差分に」）＝前は縁で片側の差分＝傾きの取り方が境で変わり筋に見えた。
	//   位置の格子はタイルの中だけ（縁で 0〜1 に切る）＝1 歩の m は切った区間の差をその歩数で割る（1 歩の長さは縁の前後でほぼ同じ）
	let hx = (hBil(x + 1.0, y) - hBil(x - 1.0, y)) * 0.5; let hy = (hBil(x, y + 1.0) - hBil(x, y - 1.0)) * 0.5;
	let x0 = max(x - 1.0, 0.0); let x1 = min(x + 1.0, m); let y0 = max(y - 1.0, 0.0); let y1 = min(y + 1.0, m);
	// 1 歩の東・北の m は、高さの差を取ったのと同じ区間（縁で片側に縮んだ x0〜x1・y0〜y1）の位置の差を、その歩数で割る。
	//   前は位置だけ ±1 歩（縁で 0〜1 に切られて最大 1 歩）を 2 歩とみなして半分にしていた＝縁の 1 升は 1 歩の m を最大半分に見て、傾きを最大 2 倍に描いた
	//   ＝標高のタイルの境目ごとに陰影の濃い帯が出た（2026-12-19 Kenji「また境界が見えてきました」・#1468 から）
	let pA = posAt(x0 / m, v); let pB = posAt(x1 / m, v); let pP = posAt(u, y0 / m); let pQ = posAt(u, y1 / m);
	let kx = 1.0 / max(x1 - x0, 1e-6); let ky = 1.0 / max(y1 - y0, 1e-6);
	let cl = max(1e-6, cos((R.b.x + (pA.y + pB.y) * 0.5) * 0.017453292519943295)); let MD = ${MDEG_RELIEF};
	let ex = (pB.x - pA.x) * cl * MD * kx; let nx = (pB.y - pA.y) * MD * kx; let ey = (pQ.x - pP.x) * cl * MD * ky; let ny = (pQ.y - pP.y) * MD * ky;
	let det = ex * ny - ey * nx;
	var gE = 0.0; var gN = 0.0;
	if (abs(det) > 1e-9) { gE = (hx * ny - hy * nx) / det; gN = (hy * ex - hx * ey) / det; }
	let dx = clamp(gE * R.b.y, -4.0, 4.0); let dy = clamp(-gN * R.b.y, -4.0, 4.0);
	let t = 0.625 * sqrt(dx * dx + dy * dy);
	var sinS: f32; var cosS: f32;
	if (abs(R.c.x - 0.5) < 1e-6) { cosS = 1.0 / sqrt(1.0 + t * t); sinS = t * cosS; }
	else { let sc = ((exp(R.c.z * atan(t)) - 1.0) / R.c.w) * R.d.x; sinS = sin(sc); cosS = cos(sc); }
	let PI = 3.141592653589793;
	let accentK = (1.0 - cosS) * R.c.y; let sk = sinS * R.c.y;
	var aspect = PI * 0.5 * select(-1.0, 1.0, dy > 0.0);
	if (dx != 0.0) { aspect = atan2(dy, -dx); }
	let uu = (aspect + R.d.y + PI) / PI + 0.5; let shade = abs(uu - 2.0 * floor(uu * 0.5) - 1.0);
	let sa = (R.S.a + (R.H.a - R.S.a) * shade) * sk; let ak = accentK * (1.0 - sa);
	let oa = clamp(R.A.a * ak + sa, 0.0, 1.0);
	let rgb = R.A.rgb * ak + (R.S.rgb + (R.H.rgb - R.S.rgb) * shade) * sk;
	if (oa <= 1e-6) { return vec4f(0.0); }
	return vec4f(rgb / max(R.A.a * ak + sa, 1e-6) * oa, oa) * R.b.w;
}
`;
// 画像タイル層をタイルの絵へ（RASTER_ATLAS の派生）：A.off.xy＝d.nw −（面の中心の経度, 0）・A.off.z＝面・A.off.w＝2^order・A.p.yz＝(ix, iy)
export const RASTER_TILE_WGSL = deriveWgsl(RASTER_ATLAS_WGSL, [
	["struct AOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };", HPX_TILE_UV_WGSL + "struct AOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) hv: f32 };"],
	["\tlet p = (A.off.xy + a_delta) * A.off.zw;\n\to.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n",
	 "\tlet hp = hpxTileUV(A.off.xy + a_delta, A.off.z, A.off.w, A.p.yz);\n\to.pos = vec4f(hp.x * 2.0 - 1.0, 1.0 - hp.y * 2.0, 0.0, 1.0);\n\to.hv = hp.z;\n"],
	["\tlet c = textureSample(aT, aS, in.uv);\n", "\tlet c = textureSample(aT, aS, in.uv);\n\tif (in.hv < 0.999) { discard; }   // 遠い面の頂点を持つ三角形\n"],
], "RASTER_TILE");
// ベクタの塗りをタイルの絵へ（ATLAS_FILL の派生・md の派生は mdFillWgsl を後から掛ける）：A.off.xy＝シーンの原点 −（面の中心の経度, 0）・A.off.z＝面・A.off.w＝2^order・A.p.zw＝(ix, iy)
export const ATLAS_FILL_TILE_WGSL = deriveWgsl(ATLAS_FILL_WGSL, [
	["struct AFOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) ll: vec2f };", HPX_TILE_UV_WGSL + "struct AFOut { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) ll: vec2f, @location(2) hv: f32 };"],
	["\tlet p = (A.off.xy + a_delta) * A.off.zw;\n\to.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n",
	 "\tlet hp = hpxTileUV(A.off.xy + a_delta, A.off.z, A.off.w, A.p.zw);\n\to.pos = vec4f(hp.x * 2.0 - 1.0, 1.0 - hp.y * 2.0, 0.0, 1.0);\n\to.hv = hp.z;\n"],
	["@fragment fn fs(in: AFOut) -> @location(0) vec4f {\n", "@fragment fn fs(in: AFOut) -> @location(0) vec4f {\n\tif (in.hv < 0.999) { discard; }   // 遠い面の頂点を持つ三角形\n"],
], "ATLAS_FILL_TILE");

// ── 建物の影（リアルタイム shadow map・2026-09-24）＝影を点けた時だけ使う派生シェーダ（本体は1バイトも変えない）。
// 受け手＝本体の文字列派生＋SHADOW_WGSL(g, b0)（g＝空いている group 番号・b0＝その group の最初の binding）。影なしの描画は従来の本体パイプラインのまま＝影響ゼロ。
// 模型は group 4 枚を使い切る＝影は group(2)（バッチごとの PB が binding 0）の binding 1〜3 に同居させる（#112 段 1・#111 の面も同じ置き方で使い回す）。
// SH.mvp/clipT＝太陽の正射影（shadow.js shadowWindow・CPU f64）。SH.anchor＝窓の中心（視点の注視点）の単位球点の f32 値（2026-10-27〜・旧＝main 原点）＝
// 受け手は「自分の Frame 原点からの相対位置 + (F.originPt − SH.anchor)」を渡す（main の原点が近ければ両方小さい・遠くても模型と床は自分の錨との差＝窓の幅以下）。
// SH.p＝(影の明るさ, 未使用, 未使用, 縁のフェードが始まる半径（基の窓の半幅に対する比）)。
// カスケード（2026-10-23）：深度は 2d-array（層 0＝基の窓・層 1〜＝カメラに近い地面だけの細かい窓）。受け手が渡す sc は基の窓のクリップ座標のまま＝
// 段 i のクリップ xy＝xy_b·s＋o（同じ基底・同じ奥行きなので z は共通）＝頂点の派生は 1 行も変えずに FS だけで段を選ぶ。
// SH.cs[i]＝(s, ox, oy, 層)・SH.cb[i]＝(深度の余白, 1texel(uv), 1texel(m), 面の傾きの上限（深度/uv）)・細かい順に並び最後が基の窓。SH.q＝(段の数, 奥行き(m), 半影の係数, 遮蔽物を探す半径(texel))。
// 選び方＝窓に入る一番細かい段。段の縁の帯（4%）は次の段と混ぜる＝解像度の段差を線として見せない。基の窓は従来どおり縁を丸く日向へ溶かす。
// 柔らかさ（PCSS）＝まず周り 16 点の深度を読んで遮る物までの距離を平均し、その距離×係数（太陽の視直径 0.53° と空の光）を半影の幅にして
// 16 点の比較で平均する＝建物の足元は硬く、影の先ほど柔らかい。幅は 1〜8 texel に収める。
const SHADOW_WGSL = (g: number, b0 = 0): string => /* wgsl */`
struct ShadowP { mvp: mat4x4f, clipT: vec4f, anchor: vec4f, p: vec4f, cs: array<vec4f, 3>, cb: array<vec4f, 3>, q: vec4f };
@group(${g}) @binding(${b0}) var<uniform> SH: ShadowP;
@group(${g}) @binding(${b0 + 1}) var shTex: texture_depth_2d_array;
@group(${g}) @binding(${b0 + 2}) var shSamp: sampler_comparison;
var<private> SH_PD: array<vec2f, 16> = array<vec2f, 16>(
	vec2f(-0.94201624, -0.39906216), vec2f(0.94558609, -0.76890725), vec2f(-0.09418410, -0.92938870), vec2f(0.34495938, 0.29387760),
	vec2f(-0.91588581, 0.45771432), vec2f(-0.81544232, -0.87912464), vec2f(-0.38277543, 0.27676845), vec2f(0.97484398, 0.75648379),
	vec2f(0.44323325, -0.97511554), vec2f(0.53742981, -0.47373420), vec2f(-0.26496911, -0.41893023), vec2f(0.79197514, 0.19090188),
	vec2f(-0.24188840, 0.99706507), vec2f(-0.81409955, 0.91437590), vec2f(0.19984126, 0.78641367), vec2f(0.14383161, -0.14100790));
fn shClip(relA: vec3f) -> vec4f { return SH.clipT + SH.mvp * vec4f(relA, 0.0); }
// 点をずらした先では受け手自身の深さも変わる＝ずらした距離×面の傾きの上限（SH.cb[i].w＝cot(高度)・深度/uv）を足して比べる。
// これが無いと、広い半影で平らな屋根や地面が自分の影を拾ってまだらになる（低い太陽では 1 texel 動くと深さが cot(高度) texel 変わる）。
// 画面の微分（receiver plane）は使えない＝受け手の多くが分岐の中で影を読むので dpdx が一様な流れに置けない。足元は幅 1 texel＝足す量も小さい
fn shPcss(uv: vec2f, layer: i32, d: f32, i: u32) -> f32 {
	let g = SH.cb[i].w;
	let tx = SH.cb[i].y;
	let dim = vec2f(textureDimensions(shTex));
	var zs = 0.0; var zn = 0.0;
	for (var k = 0; k < 16; k++) {
		let o = SH_PD[k] * (tx * SH.q.w);
		let q = clamp(vec2i((uv + o) * dim), vec2i(0), vec2i(dim) - 1);
		let z = textureLoad(shTex, q, layer, 0);
		if (z < d + length(o) * g) { zs += z; zn += 1.0; }
	}
	if (zn < 0.5) { return 1.0; }   // 周りに遮る物が無い＝日向（比較の 16 点も省く）
	let w = clamp((d - zs / zn) * SH.q.y * SH.q.z / SH.cb[i].z, 1.0, 8.0) * tx;   // 半影の幅（uv）＝遮る物までの距離(m)×係数 を texel に直して 1〜8
	var s = 0.0;
	for (var k = 0; k < 16; k++) { let o = SH_PD[k] * w; s += textureSampleCompareLevel(shTex, shSamp, uv + o, layer, d + length(o) * g); }
	return s / 16.0;
}
// 段 i の日向の度合い（x）と、窓の縁までの距離（y・uv・≤0＝窓の外）
fn shAt(pb: vec3f, i: u32) -> vec2f {
	let c = SH.cs[i];
	let xy = pb.xy * c.x + c.yz;
	let uv = vec2f(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
	let e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
	if (e <= 0.0) { return vec2f(1.0, e); }
	var lit = shPcss(uv, i32(c.w), pb.z - SH.cb[i].x, i);
	if (i + 1u >= u32(SH.q.x)) {   // 基の窓＝縁は中心からの距離で丸く日向へ溶かす（#112 段 3）
		lit = mix(1.0, lit, 1.0 - smoothstep(SH.p.w, 1.0, length(xy)));
	}
	return vec2f(lit, e);
}
fn shLit(sc: vec4f) -> f32 {   // 1＝日向・0＝影
	if (sc.w <= 0.0) { return 1.0; }
	let pb = sc.xyz / sc.w;
	if (pb.z <= 0.0 || pb.z >= 1.0) { return 1.0; }
	let n = u32(SH.q.x);
	for (var i = 0u; i < n; i++) {
		let a = shAt(pb, i);
		if (a.y <= 0.0) { continue; }
		if (i + 1u < n && a.y < 0.04) {   // 段の縁の帯＝次の段と混ぜる（次の段の外なら混ぜない）
			let b = shAt(pb, i + 1u);
			if (b.y > 0.0) { return mix(b.x, a.x, a.y / 0.04); }
		}
		return a.x;
	}
	return 1.0;
}
fn shShade(col: vec3f, sc: vec4f) -> vec3f { return col * mix(SH.p.x, 1.0, shLit(sc)); }
`;
export const TERRAIN_SH_WGSL = deriveWgsl(TERRAIN_WGSL, [
	["\t@location(8) guv3: vec2f,\n};", "\t@location(8) guv3: vec2f,\n\t@location(9) sc: vec4f,\n};"],
	["\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n", "\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n\to.sc = shClip(relW + (F.originPt - SH.anchor.xyz));\n"],
	["\tvar col = mix(colBase, F.fogColor, in.fog);", "\tvar col = mix(shShade(colBase, in.sc), F.fogColor, in.fog);"],
	// 影の間の陰影（#112 段 2・本人裁定）＝北西の固定光でなく影と同じ太陽の方位（SH.mvp の 3 行目＝光の進む向き/Z＝shadow.time にも従う）。
	// 強さは従来と同じ（勾配 1 あたり 0.44＝旧式 (−hx+hy)·0.0007 を歩幅 ≈445m で換算）＝平地は 0.82・向きだけ太陽へ回す。太陽の高度では強めない
	//（ランバートを平地で割ると低い太陽で日向の斜面が全部 1.15 に飽和し、窓の外の遠い山がまだらになった＝富士で確認）。日の当たらない斜面は地形の影が暗くする
	["\tvar shade = clamp(0.82 + (-hx + hy) * 0.0007 * shadeK, 0.45, 1.15);", "\tlet sdir = -normalize(vec3f(SH.mvp[0].z, SH.mvp[1].z, SH.mvp[2].z));\n\tlet lr = in.ll * 0.017453292519943295;\n\tlet cl = cos(lr.y); let sl = sin(lr.y); let co = cos(lr.x); let so = sin(lr.x);\n\tlet sH = vec2f(dot(sdir, vec3f(-so, 0.0, co)), dot(sdir, vec3f(-sl * co, cl, -sl * so)));   // 太陽の方位（東・北）\n\tlet aH = sH / max(length(sH), 1e-6);\n\tlet gEN = vec2f(hx / (d * " + MDEG + " * max(cl, 0.01)), hy / (d * " + MDEG + "));   // 勾配（東・北・m/m）\n\tvar shade = clamp(0.82 - 0.44 * dot(gEN, aH), 0.45, 1.15);"],
], "TERRAIN_SH_WGSL") + SHADOW_WGSL(3);
export const FILL_SH_WGSL = deriveWgsl(FILL_WGSL, [
	["\t@location(9) guv3: vec2f,\n};", "\t@location(9) guv3: vec2f,\n\t@location(10) sc: vec4f,\n};"],
	["\to.pos = p;\n\to.color = a_color;", "\to.pos = p;\n\to.sc = shClip(rel + (F.originPt - SH.anchor.xyz));\n\to.color = a_color;"],
	["mix(gndMix0(cogTexMix0(in.color.rgb, in.cuv), in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x), F.fogColor, in.fog)", "mix(shShade(gndMix0(cogTexMix0(in.color.rgb, in.cuv), in.guv0, in.guv1, in.guv2, in.guv3, in.pos.x), in.sc), F.fogColor, in.fog)"],
	["mix(cogTexMix0(in.color.rgb, in.cuv), F.fogColor, in.fog) * af, af); }", "mix(shShade(cogTexMix0(in.color.rgb, in.cuv), in.sc), F.fogColor, in.fog) * af, af); }"],
], "FILL_SH_WGSL") + SHADOW_WGSL(2);
export const LINE_SH_WGSL = deriveWgsl(LINE_WGSL, [
	["\t@location(6) fog: f32,\n};", "\t@location(6) fog: f32,\n\t@location(7) sc: vec4f,\n};"],
	["\to.fog = fogOf((wa + wb) * 0.5);\n", "\to.fog = fogOf((wa + wb) * 0.5);\n\to.sc = shClip(select(relWb, relWa, corner.x < 0.5) + (F.originPt - SH.anchor.xyz));\n"],
	["\treturn vec4f(mix(lc.rgb, F.fogColor, in.fog) * ga, ga);", "\treturn vec4f(mix(shShade(lc.rgb, in.sc), F.fogColor, in.fog) * ga, ga);"],
], "LINE_SH_WGSL") + SHADOW_WGSL(2);
export const BUILDING_SH_WGSL = deriveWgsl(BUILDING_WGSL, [
	["\t@location(3) ll: vec2f,   // 絶対 lon/lat＝被覆マスクの uv 参照\n};", "\t@location(3) ll: vec2f,   // 絶対 lon/lat＝被覆マスクの uv 参照\n\t@location(4) sc: vec4f,\n};"],
	["\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n", "\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n\to.sc = shClip(relW + (F.originPt - SH.anchor.xyz));\n"],
	["\tlet c = mix(bldBase(in) * (in.shade + select(-in.sun, in.sun, ff != BLD_BACK_IS_FRONT)), F.fogColor, in.fog);", "\tlet c = mix(shShade(bldBase(in) * (in.shade + select(-in.sun, in.sun, ff != BLD_BACK_IS_FRONT)), in.sc), F.fogColor, in.fog);"],
], "BUILDING_SH_WGSL") + SHADOW_WGSL(3);
export const MESH_SH_WGSL = deriveWgsl(MESH_WGSL, [
	["\t@location(3) fog: f32,\n};", "\t@location(3) fog: f32,\n\t@location(4) sc: vec4f,\n};"],
	["\tvar p = B.clipMesh + F.mvp * vec4f(ap + h * liftDir(vec2f(lon, lat), dir), 0.0);   // 楕円体＝測地法線\n", "\tlet lp = ap + h * liftDir(vec2f(lon, lat), dir);\n\to.sc = shClip(B.meshOrigin.xyz - SH.anchor.xyz + lp);   // バッチ原点−main 原点（f32 差＝バッチ内一定の ≤0.4m）\n\tvar p = B.clipMesh + F.mvp * vec4f(lp, 0.0);\n"],
	["\tlet sunK = 1.0;   // 影の受け手", "\tlet sunK = shLit(in.sc);   // 影の受け手"],
	["\tvar lit = P.p1.rgb * d;   // 従来（fx.pbr off）\n", "\tvar lit = shShade(P.p1.rgb * d, in.sc);   // 従来（fx.pbr off）＝全体を暗く\n"],
], "MESH_SH_WGSL") + SHADOW_WGSL(3);
// 模型・3D Tiles・I3S・押し出し（uv と頂点色を持つメッシュ＝MESH_TEX）の受け手（#112 段 1）。影の束縛は group(2) の binding 1〜3（PB と同居）
export const MESH_TEX_SH_WGSL = deriveWgsl(MESH_TEX_WGSL, [
	["\t@location(5) col: vec4f,\n};", "\t@location(5) col: vec4f,\n\t@location(6) sc: vec4f,\n};"],
	["\tvar p = B.clipMesh + F.mvp * vec4f(ap + h * liftDir(vec2f(lon, lat), dir), 0.0);   // 楕円体＝測地法線\n", "\tlet lp = ap + h * liftDir(vec2f(lon, lat), dir);\n\to.sc = shClip(B.meshOrigin.xyz - SH.anchor.xyz + lp);   // バッチ原点−main 原点（MESH_SH と同じ）\n\tvar p = B.clipMesh + F.mvp * vec4f(lp, 0.0);\n"],
	["\tlet sunK = 1.0;   // 影の受け手", "\tlet sunK = shLit(in.sc);   // 影の受け手"],
	["\tvar lit = srgbEncode(tx.rgb) * d;   // 従来（fx.pbr off）", "\tvar lit = shShade(srgbEncode(tx.rgb) * d, in.sc);   // 従来（fx.pbr off）"],
], "MESH_TEX_SH_WGSL") + SHADOW_WGSL(2, 1);
export const GLOBE_SH_WGSL = deriveWgsl(GLOBE_WGSL, [
	["\tlet col = atmGround(base, A, Pt, normalize(A - Pt), G.sun.w);", "\tbase = shShade(base, shClip(Pt - SH.anchor.xyz));   // 球の床（海抜0）＝低地と真俯瞰の地面\n\tlet col = atmGround(base, A, Pt, normalize(A - Pt), G.sun.w);"],
], "GLOBE_SH_WGSL") + SHADOW_WGSL(1);
// 影を落とす側（太陽からの深度だけ描く）：本体の頂点計算そのまま・対数深度だけ外す（正射影 w=1＝行列の z が線形の深度）。
// 基図の押し出し建物は被覆マスクの discard だけ残す（PLATEAU メッシュが立つ所で二重に影を落とさない）。メッシュは頂点だけのパイプライン。
export const BUILDING_CAST_WGSL = deriveWgsl(BUILDING_WGSL, [
	["\tp.z = logDepthZ(p.w);\n\to.pos = p;", "\to.pos = p;"],
	["@fragment fn fs(in: BldOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {\n\tlet egW = fwidth(in.eg.xyz);   // 輪郭線の微分＝discard より前（WGSL は分岐の外でしか fwidth を許さない）\n\tif (in.front < 0.0) { discard; }", "@fragment fn fs(in: BldOut) {"],
	["\tlet c = mix(bldBase(in) * (in.shade + select(-in.sun, in.sun, ff != BLD_BACK_IS_FRONT)), F.fogColor, in.fog);   // 裏から見えた面は光の分を裏返す（meshShade）\n\treturn vec4f(bldEdge(c, in, egW) * P.p0.w, P.p0.w);   // ×グローバルα（クロスフェード・通常1＝不変）\n}", "}"],
], "BUILDING_CAST_WGSL");
export const MESH_CAST_WGSL = deriveWgsl(MESH_WGSL, [
	["\tp.z = logDepthZ(p.w);\n", ""],
], "MESH_CAST_WGSL");
// 模型の MASK（葉などの切り抜き・alphaCutoff）の落とす側（#112 段 4）＝模型の頂点計算そのまま・対数深度だけ外す＋α で抜く FS（本体の `tx.a < B.alpha.x` と同じ判定）。
// 葉が四角い影になっていた（頂点だけのパイプラインは α を見ない）。BLEND の模型は落とさない（本人裁定）
export const MESH_TEX_CAST_WGSL = deriveWgsl(MESH_TEX_WGSL, [
	["\tp.z = logDepthZ(p.w);\n", ""],
], "MESH_TEX_CAST_WGSL") + `
@fragment fn fsCast(in: PlOut) {
	let a = textureSample(texT, texS, in.uv).a * in.col.a;
	if (a < B.alpha.x) { discard; }
}
`;
// 地形も影を落とす（#112 段 2・影の窓の中だけ）＝本体の頂点計算そのまま（同じ窓・同じ距離フェード＝画面の地形と同じ形）・対数深度だけ外す。頂点だけのパイプライン
// 落とす側の地形は SH_TERR_SINK_M だけ沈める（2026-11-14・横浜の動画で本人が見つけた「影を点けると河口の水面に斑点が出て、視点を動かすとちらつく」）：
// 画面の地形は海〜低地（標高 1m 未満〜帯の上端＝最小 2m）を透かして海抜 0 の床（球の床と塗り）に任せるが、落とす側は透かさない＝床は「見えない地形」の
// 0〜2m 下にあり、標高が余白（0.1m＋texel×cot(高度)）を越える所だけ自分の地形の影に入った。河口や内港の DEM は 0〜1m で揺れる＝細かい斑点になり、
// 段の窓が視点に付いて動くたびに模様が変わった。沈めるのは落とす側だけ＝受け手の地形・建物の影の位置は変わらない（地形の影の先が 2.5m×cot(高度) 縮むだけ）。
// 負の標高をそのまま描く DEM（elevP.w＝低地フェード無し＝床は見えない）は沈めない
export const SH_TERR_SINK_M = 2.5;
export const TERRAIN_CAST_WGSL = deriveWgsl(TERRAIN_WGSL, [
	["\tvar p = F.clipT + F.mvp * vec4f(relW, 0.0);\n\tp.z = logDepthZ(p.w);\n\to.pos = p;", `\tvar p = F.clipT + F.mvp * vec4f(relW - (select(${SH_TERR_SINK_M.toFixed(1)}, 0.0, F.elevP.w > 0.5) * F.elevP.x) * liftDir(a_ll, dir), 0.0);   // 落とす側だけ沈める（SH_TERR_SINK_M）\n\to.pos = p;`],
], "TERRAIN_CAST_WGSL");
// 地形の落とす側を画面と同じ分担で描く版（2026-11-10・Cesium 例 shadows の左の余計な影）：主メッシュ（粗い格子）は近景層の窓の内側、近景メッシュは
// 足元層の窓の内側を discard＝本体 fs と同じ判定。旧＝主メッシュだけを窓ごと落とした＝粗い三角形の平面が細かい地面（近景・足元メッシュ）より
// 数 m 上に浮く所（くぼ地）がそのまま地面へ大きな影を落とした。近景・足元メッシュも同じ単位格子を各窓へ縮めて落とす（renderer の encodeShadowCasters）
export const TERRAIN_CAST_NF_WGSL = TERRAIN_CAST_WGSL + `
@fragment fn fsCast(in: TerrOut) {
	if (F.farP.z < 0.5 && F.nearP.x > 0.5) {
		let uvF = (in.ll - F.nearBounds.xy) / F.nearBounds.zw;
		if (uvF.x >= 0.0 && uvF.x <= 1.0 && uvF.y >= 0.0 && uvF.y <= 1.0) { discard; }
	}
	if (F.farP.z > 1.5 && F.farP.z < 2.5 && F.fineP.x > 0.5) {
		let uvG = (in.ll - F.fineBounds.xy) / F.fineBounds.zw;
		if (uvG.x >= 0.0 && uvG.x <= 1.0 && uvG.y >= 0.0 && uvG.y <= 1.0) { discard; }
	}
}
`;

// ── 断面とクリッピング平面（#111 段 0〜2・2026-09-29）＝切っている時だけ使う派生シェーダ（影と同じ約束＝本体は 1 バイトも変えない・WebGPU 専用）。
// 面＝CL.pl[i]＝(n.xyz, K)・距離 d＝n·rel + K（rel＝その描画の原点からの相対位置・K＝n·originPt − c を CPU f64 で＝clip.js packClip）。全部の面で d ≥ 0 の所だけ残す（交わり＝箱）。
// 距離は VS で頂点ごと・**面ごとに**出して補間（1 枚の距離は三角形の中で線形＝FS で厳密）・最小は FS で取る（頂点で最小を取って補間すると、
// 両端が箱の外にある大きな三角形は中身ごと消える＝基図の屋根 2 枚で踏んだ）。使わない面は 1e30。discard は FS の微分より後（一様制御フロー）。
// 段 2：CL に蓋と縁の帯（capT＝地形の蓋の色・capB＝建物の疑似の蓋の色（w＝点ける）・edgeC＝帯の色・p.y＝帯の幅 CSS px）。
// 置き場は「空いている group の binding b0 から」＝影と重ねる時は影の束縛の後ろ（b0＝3・模型は 4）。
const CLIP_WGSL = (g: number, b0 = 0): string => /* wgsl */`
struct ClipP { pl: array<vec4f, 6>, p: vec4f, capT: vec4f, capB: vec4f, edgeC: vec4f, pe: vec4f, pn: vec4f, pv: array<vec4f, 64> };   // p.x＝面の枚数（clip.js CLIP_MAX と対）・p.y＝縁の帯の幅（CSS px・0＝無し）・p.z＝多角形の辺の数（CLIP_POLY_MAX と対）・p.w＝1 で内側だけ残す
@group(${g}) @binding(${b0}) var<uniform> CL: ClipP;
// 多角形（P0 #4）：pe・pn＝重心の接平面の東・北（w＝K）・pv[i]＝辺 (a.xy, b.xy)。2D の点は原点相対の位置から線形＝頂点で出して補間してよい
fn polyXY(rel: vec3f) -> vec2f { return vec2f(dot(CL.pe.xyz, rel) + CL.pe.w, dot(CL.pn.xyz, rel) + CL.pn.w); }
fn polyD(q: vec2f) -> f32 {   // 符号付きの距離（残る側が正）＝辺までの最短・内外は偶奇
	let n = u32(CL.p.z);
	if (n == 0u) { return 1e30; }
	var d2 = 1e30;
	var inside = false;
	for (var i = 0u; i < n; i++) {
		let a = CL.pv[i].xy; let b = CL.pv[i].zw;
		if ((a.y > q.y) != (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
		let v = b - a; let t = clamp(dot(q - a, v) / max(dot(v, v), 1e-30), 0.0, 1.0); let w = q - a - t * v;
		d2 = min(d2, dot(w, w));
	}
	var d = sqrt(d2);
	if (inside != (CL.p.w > 0.5)) { d = -d; }
	return d;
}
fn clipDist(rel: vec3f) -> f32 {   // 画素で位置が分かる時（球の床・蓋）＝全部の面と多角形の最小
	var d = 1e30;
	let n = u32(CL.p.x);
	for (var i = 0u; i < n; i++) { d = min(d, dot(CL.pl[i].xyz, rel) + CL.pl[i].w); }
	return min(d, polyD(polyXY(rel)));
}
fn clipD(rel: vec3f, i: u32) -> f32 { if (i < u32(CL.p.x)) { return dot(CL.pl[i].xyz, rel) + CL.pl[i].w; } return 1e30; }
fn clipA(rel: vec3f) -> vec4f { return vec4f(clipD(rel, 0u), clipD(rel, 1u), clipD(rel, 2u), clipD(rel, 3u)); }   // 面 0〜3 の距離（頂点）
fn clipB(rel: vec3f) -> vec4f { return vec4f(clipD(rel, 4u), clipD(rel, 5u), polyXY(rel)); }                    // 面 4〜5＋多角形の 2D の点
fn clipMin(a: vec4f, b: vec4f) -> f32 { return min(min(min(min(a.x, a.y), min(a.z, a.w)), min(b.x, b.y)), polyD(b.zw)); }   // 画素で最小（負＝どれかの面の外か多角形で消す側）
fn clipOut(a: vec4f, b: vec4f) -> bool { return clipMin(a, b) < 0.0; }
`;
// 切る派生を本体から作る（影の派生 *_SH_WGSL からも同じ差分で作れる＝影と重ねる版）。kind ごとの差分の表：
// ・struct には cdA/cdB を足す（場所は影の sc と重ならない番号）・VS で面ごとの距離・FS の頭で discard（＋縁の帯・建物の疑似の蓋）
// 同じ段で錨が 2 通りある所（建物メッシュの VS＝本体と影の派生で書き方が違う）は、先に見つかった方を使う
/** 段ごとの錨の候補（先に見つかった方を使う）。 */
type WgslAlts = readonly WgslPair[];
const deriveAlt = (src: string, steps: readonly WgslAlts[], label: string): string => steps.reduce((s, alts) => {
	for (const [a, b] of alts) { const k = s.split(a).length; if (k === 2) return s.replace(a, b); if (k > 2) throw new Error(`wgsl derive(${label}): anchor ambiguous: ${a.slice(0, 50)}`); }
	throw new Error(`wgsl derive(${label}): anchor missing: ${alts[0][0].slice(0, 50)}`);
}, src);
const CD = (at: string, loc: number): WgslAlts => [[at, `${at}\t@location(${loc}) cdA: vec4f,\n\t@location(${loc + 1}) cdB: vec4f,\n`]];
const CD_SET = (rel: string): string => `o.cdA = clipA(${rel}); o.cdB = clipB(${rel});`;
// 縁の帯（地形・建物・模型）＝画素で最小の距離がその画面微分の p.y 倍（CSS px×dpr）より小さい所を帯の色に。微分は discard より前
const EDGE_HEAD = "\tlet cm = clipMin(in.cdA, in.cdB); let cw = fwidth(cm);\n\tif (cm < 0.0) { discard; }\n\tif (CL.p.y > 0.0 && cm < CL.p.y * F.params.w * cw) { return vec4f(CL.edgeC.rgb, 1.0); }\n";
const EDGE_FLAG = "\tlet cm = clipMin(in.cdA, in.cdB); let cw = fwidth(cm);\n\tif (cm < 0.0) { discard; }\n\tlet edgeOn = CL.p.y > 0.0 && cm < CL.p.y * F.params.w * cw;\n";   // 帯を最後に塗る版（地形）
const DISCARD = "\tif (clipOut(in.cdA, in.cdB)) { discard; }\n";
const MESH_VS: WgslAlts = [
	["\tvar p = B.clipMesh + F.mvp * vec4f(ap + h * liftDir(vec2f(lon, lat), dir), 0.0);   // 楕円体＝測地法線\n", `\tlet lp = ap + h * liftDir(vec2f(lon, lat), dir);\n\t${CD_SET("B.clipO.xyz + lp")}\n\tvar p = B.clipMesh + F.mvp * vec4f(lp, 0.0);\n`],
	["\tvar p = B.clipMesh + F.mvp * vec4f(lp, 0.0);\n", `\t${CD_SET("B.clipO.xyz + lp")}\n\tvar p = B.clipMesh + F.mvp * vec4f(lp, 0.0);\n`],   // 影の派生（lp は既にある）
];
const PB_CLIPO: WgslAlts = [["sh: array<vec4f, 9>, pad: vec4f,", "sh: array<vec4f, 9>, clipO: vec4f,"]];   // 建物メッシュ・模型のバッチ原点 − main 原点（PB の空き 16B・CPU f64 の差）
// 建物の疑似の蓋（閉じた建物＝裏面を捨てる物だけ）：切っている間は裏面を蓋の色で塗る＝切り口から中を覗くと断面に見える（両面のデータ＝上屋・橋は今のまま）
const MESH_CAP: WgslAlts = [["\tif (B.meshOrigin.w > 0.5 && fe < -0.02) { discard; }\n", "\tif (B.meshOrigin.w > 0.5 && fe < -0.02) { if (CL.capB.w > 0.5) { return vec4f(CL.capB.rgb, 1.0); } discard; }\n"]];
type ClipKind = "terr" | "mesh" | "meshTex" | "fill" | "line" | "bld" | "globe" | "terrCast" | "meshCast" | "meshTexCast" | "bldCast";
const CLIP_STEPS: Record<ClipKind, readonly WgslAlts[]> = {
	terr: [CD("\t@location(8) guv3: vec2f,\n", 10),
		[["\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n", `\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n\t${CD_SET("relW")}\n`]],
		[["\tlet mpp = terrMpp(in.ll);   // 画素の地上寸法(m)＝下の低地フェード帯の上端。微分は discard より前（一様制御フロー）\n", "\tlet mpp = terrMpp(in.ll);   // 画素の地上寸法(m)＝下の低地フェード帯の上端。微分は discard より前（一様制御フロー）\n" + EDGE_FLAG]],
		// 地形は帯の早期 return を最後へ（この後に地面アトラスの textureSample＝暗黙の微分がある＝一様制御フローの外で呼べない）
		[["\treturn vec4f(col * t * P.p2.w, t * P.p2.w);", "\tif (edgeOn) { return vec4f(CL.edgeC.rgb, 1.0); }\n\treturn vec4f(col * t * P.p2.w, t * P.p2.w);"]]],
	mesh: [PB_CLIPO, CD("\t@location(3) fog: f32,\n", 5), MESH_VS,
		[["\tlet gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));\n", "\tlet gnRaw = cross(dpdx(in.toEye), dpdy(in.toEye));\n" + EDGE_HEAD]], MESH_CAP],
	meshTex: [PB_CLIPO, CD("\t@location(5) col: vec4f,\n", 7), MESH_VS,
		[["\tlet dpx = dpdx(in.toEye); let dpy = dpdy(in.toEye); let dux = dpdx(in.uv); let duy = dpdy(in.uv);   // 法線マップの接線（微分＝ここで確定）\n", "\tlet dpx = dpdx(in.toEye); let dpy = dpdy(in.toEye); let dux = dpdx(in.uv); let duy = dpdy(in.uv);   // 法線マップの接線（微分＝ここで確定）\n" + EDGE_HEAD]], MESH_CAP],
	fill: [CD("\t@location(9) guv3: vec2f,\n", 11),
		[["\to.color = a_color;", `\t${CD_SET("rel")}\n\to.color = a_color;`]],
		[["@fragment fn fs(in: FillOut) -> @location(0) vec4f {\n", "@fragment fn fs(in: FillOut) -> @location(0) vec4f {\n" + DISCARD]]],
	line: [CD("\t@location(6) fog: f32,\n", 8),
		[["\to.fog = fogOf((wa + wb) * 0.5);\n", `\to.fog = fogOf((wa + wb) * 0.5);\n\tlet cpos = select(relWb, relWa, corner.x < 0.5);   // 端点ごと＝線分に沿って線形（幅の張り出しは同じ値）\n\t${CD_SET("cpos")}\n`]],
		[["@fragment fn fs(in: LineOut) -> @location(0) vec4f {\n", "@fragment fn fs(in: LineOut) -> @location(0) vec4f {\n" + DISCARD]]],
	bld: [CD("\t@location(3) ll: vec2f,   // 絶対 lon/lat＝被覆マスクの uv 参照\n", 5),
		[["\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n", `\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n\t${CD_SET("relW")}\n`]],
		[["@fragment fn fs(in: BldOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {\n\tlet egW = fwidth(in.eg.xyz);   // 輪郭線の微分＝discard より前（WGSL は分岐の外でしか fwidth を許さない）\n", "@fragment fn fs(in: BldOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {\n\tlet egW = fwidth(in.eg.xyz);   // 輪郭線の微分＝discard より前（WGSL は分岐の外でしか fwidth を許さない）\n" + EDGE_HEAD]]],   // 輪郭線の fwidth（egW）は切り抜きの discard より前・基図の押し出し建物は面の向きが揃っていない（リングの向き・earcut 任せ）＝疑似の蓋は付けず帯だけ
	// 球の床（海抜 0・海面を含む）：交点の原点相対 δ＝eyeO＋t·d（#65・f32 で mm 級）で測る＝空と大気のリムは切らない
	globe: [[["\tlet Pt = A + t * d;                                                       // 絶対（霞・大気・低ズームの粗い用途）\n", "\tlet Pt = A + t * d;                                                       // 絶対（霞・大気・低ズームの粗い用途）\n\tif (clipDist(G.eyeO.xyz + t * d) < 0.0) {\n\t\tlet t2 = select(-1.0, (-bb + sqrt(max(disc, 0.0))) / (2.0 * aa), disc >= 0.0);   // 裏面（Cesium の globe.backFaceCulling=false・G.cgC.w）＝遠い根の内側を裏面の色で\n\t\tif (G.cgC.w > 0.5 && !ug && t2 > t && clipDist(G.eyeO.xyz + t2 * d) >= 0.0) { t = t2; ug = true; } else { discard; }\n\t}\n"]]],
	// 影の深度パス（落とす側）＝切った形で落とす。頂点だけのパイプラインには FS（fsClip）を足す
	terrCast: [CD("\t@location(8) guv3: vec2f,\n", 10),
		[["\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n", `\tlet relW = rel + (h * F.elevP.x) * liftDir(a_ll, dir);   // 楕円体＝測地法線\n\t${CD_SET("relW")}\n`]]],
	meshCast: [PB_CLIPO, CD("\t@location(3) fog: f32,\n", 5), MESH_VS],
	meshTexCast: [PB_CLIPO, CD("\t@location(5) col: vec4f,\n", 7), MESH_VS, [["@fragment fn fsCast(in: PlOut) {\n", "@fragment fn fsCast(in: PlOut) {\n" + DISCARD]]],
	bldCast: [CD("\t@location(3) ll: vec2f,   // 絶対 lon/lat＝被覆マスクの uv 参照\n", 5),
		[["\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n", `\tlet relW = rel + h * liftDir(F.origin + a_pos.xy, dir);   // 楕円体＝測地法線\n\t${CD_SET("relW")}\n`]],
		[["@fragment fn fs(in: BldOut) {", "@fragment fn fs(in: BldOut) {\n" + DISCARD]]],
};
const clipDerive = (src: string, kind: ClipKind, label: string, g: number, b0 = 0, tail = ""): string => deriveAlt(src, CLIP_STEPS[kind], label) + CLIP_WGSL(g, b0) + tail;
// 切るだけ（段 0〜1）
export const TERRAIN_CLIP_WGSL = clipDerive(TERRAIN_WGSL, "terr", "TERRAIN_CLIP_WGSL", 3);
export const MESH_CLIP_WGSL = clipDerive(MESH_WGSL, "mesh", "MESH_CLIP_WGSL", 3);
export const MESH_TEX_CLIP_WGSL = clipDerive(MESH_TEX_WGSL, "meshTex", "MESH_TEX_CLIP_WGSL", 2, 1);   // group 4 枚を使い切る＝group(2) の binding 1（PB と同居）
export const FILL_CLIP_WGSL = clipDerive(FILL_WGSL, "fill", "FILL_CLIP_WGSL", 2);
export const LINE_CLIP_WGSL = clipDerive(LINE_WGSL, "line", "LINE_CLIP_WGSL", 2);
export const BUILDING_CLIP_WGSL = clipDerive(BUILDING_WGSL, "bld", "BUILDING_CLIP_WGSL", 3);
export const GLOBE_CLIP_WGSL = clipDerive(GLOBE_WGSL, "globe", "GLOBE_CLIP_WGSL", 1);
// 影と重ねる（段 2）＝影の受け手の派生にさらに面を足す（面の束縛は影の後ろ＝binding 3・模型は 4）
export const TERRAIN_SH_CLIP_WGSL = clipDerive(TERRAIN_SH_WGSL, "terr", "TERRAIN_SH_CLIP_WGSL", 3, 3);
export const MESH_SH_CLIP_WGSL = clipDerive(MESH_SH_WGSL, "mesh", "MESH_SH_CLIP_WGSL", 3, 3);
export const MESH_TEX_SH_CLIP_WGSL = clipDerive(MESH_TEX_SH_WGSL, "meshTex", "MESH_TEX_SH_CLIP_WGSL", 2, 4);
export const FILL_SH_CLIP_WGSL = clipDerive(FILL_SH_WGSL, "fill", "FILL_SH_CLIP_WGSL", 2, 3);
export const LINE_SH_CLIP_WGSL = clipDerive(LINE_SH_WGSL, "line", "LINE_SH_CLIP_WGSL", 2, 3);
export const BUILDING_SH_CLIP_WGSL = clipDerive(BUILDING_SH_WGSL, "bld", "BUILDING_SH_CLIP_WGSL", 3, 3);
export const GLOBE_SH_CLIP_WGSL = clipDerive(GLOBE_SH_WGSL, "globe", "GLOBE_SH_CLIP_WGSL", 1, 3);
// 影の深度パスも切った形で（段 2）：地形は group(1)・基図の建物と建物メッシュは group(3)・模型は group(2) の binding 1
export const TERRAIN_CAST_CLIP_WGSL = clipDerive(TERRAIN_CAST_WGSL, "terrCast", "TERRAIN_CAST_CLIP_WGSL", 1, 0, `
@fragment fn fsClip(in: TerrOut) { if (clipOut(in.cdA, in.cdB)) { discard; } }
`);
export const MESH_CAST_CLIP_WGSL = clipDerive(MESH_CAST_WGSL, "meshCast", "MESH_CAST_CLIP_WGSL", 3, 0, `
@fragment fn fsClip(in: PlOut) { if (clipOut(in.cdA, in.cdB)) { discard; } }
`);
export const MESH_TEX_CAST_CLIP_WGSL = clipDerive(MESH_TEX_CAST_WGSL, "meshTexCast", "MESH_TEX_CAST_CLIP_WGSL", 2, 1);
export const BUILDING_CAST_CLIP_WGSL = clipDerive(BUILDING_CAST_WGSL, "bldCast", "BUILDING_CAST_CLIP_WGSL", 3);

// オーバーレイ（外部ベクタの塗り・周辺マスク・段 3）＝覆うパスで画素ごとに切る（扇の画素は地表の点でない＝扇では切れない）。
// 画素の視線を海抜 0 の球に当て、その地点の地表の高さ（塗りと同じ elevQ＋リフト）の球へ 2 回詰める＝ドレープした塗りの点。
// 面は group(2)（オーバーレイの原点ごとの K＝dynamic offset）。線は LINE_CLIP_WGSL をそのまま使う
export const OVERLAY_CLIP_WGSL = deriveAlt(OVERLAY_WGSL, [
	[["@fragment fn fsCover(in: CoOut) -> @location(0) vec4f {\n", "@fragment fn fsCover(in: CoOut) -> @location(0) vec4f {\n\tif (ovClipped(in.pos.xy)) { discard; }\n"]],
], "OVERLAY_CLIP_WGSL") + CLIP_WGSL(2) + /* wgsl */`
fn ovClipped(px: vec2f) -> bool {
	let ndc = vec2f(px.x / F.viewport.x * 2.0 - 1.0, 1.0 - px.y / F.viewport.y * 2.0);
	let d = F.rayF.xyz + ndc.x * F.rayX.xyz + ndc.y * F.rayY.xyz;
	let aa = dot(d, d); let bb = 2.0 * dot(F.eyeC.xyz, d);
	let O = F.originPt; let rho = length(O.xz);
	var hW = 0.0;   // 球の半径の上乗せ（単位球）＝地表の高さ
	var rel = vec3f(0.0);
	for (var k = 0; k < 3; k++) {
		let cc = F.eyeC.w - (2.0 * hW + hW * hW);   // |E|² − (1+h)²（|E|²−1 は CPU f64）
		let disc = bb * bb - 4.0 * aa * cc;
		if (disc < 0.0 || (bb >= 0.0 && cc >= 0.0)) { return true; }
		let q = -bb + sqrt(disc);
		if (q <= 0.0) { return true; }
		rel = F.eyeO.xyz + (2.0 * cc / q) * d;
		let dll = deltaLL(rel, O, rho, F.eyeO.w, F.ellP.x);
		hW = (elevQ(F.origin + dll) + P.p0.y) * F.elevP.x;
	}
	return clipDist(rel) < 0.0;
}
`;

// 地形の蓋（段 2・本人裁定＝鉛直面は縦の幕・水平面は板）：面ごとに、その面の上の大きな四角を 1 枚（instance＝面の番号）。
// FS で画素の点 X（原点相対）の「足」（測地法線に沿って地表へ下ろした点の経緯度）と高さ z を出し、床（海抜 0）≤ z ≤ 地表 の所だけ塗る＝地面の中の断面。
// 地表の高さは地形メッシュと同じ折れ線面（格子頂点で elev×距離フェード・同じ対角 a-c-b / b-c-d）＝地形の切り口と画素で合う。
// 格子の位置は原点相対（CP.g＝(原点の格子座標, 格子/度) を CPU f64 で）＝絶対経緯度（f32 で 1.4 m 刻み）を経ない。
// 四角は大きい（窓の対角ほど・隅は目の後ろにも回る）＝深度は画素ごとに書く（frag_depth＝対数深度は頂点だけで書くと大きな三角形が撓む・#62）。
// 他の面の外は捨てる（箱の角）。近窓（terrain スロット）と遠窓（terrainFar・近窓の内側は捨てる）の 2 回＝地形と同じ分担。
export const CLIP_CAP_WGSL = /* wgsl */`
${FRAME}
${CLIP_WGSL(1, 0)}
struct CapP { g: vec4f, h: vec4f, q: array<vec4f, 18> };   // g＝(原点の格子座標 xy, 格子/度 xy)・h＝(G−1, 遠窓の回, 0, 0)・q[i*3..]＝面 i の四角（中心の原点相対 xyz, 軸 A, 軸 B）
@group(1) @binding(1) var<uniform> CP: CapP;
struct CapOut { @builtin(position) pos: vec4f, @location(0) x: vec3f, @location(1) @interpolate(flat) pi: u32 };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> CapOut {
	var o: CapOut;
	var cs = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
	let c = cs[vi];
	let X = CP.q[ii * 3u].xyz + c.x * CP.q[ii * 3u + 1u].xyz + c.y * CP.q[ii * 3u + 2u].xyz;
	var p = F.clipT + F.mvp * vec4f(X, 0.0);
	p.z = 0.5 * p.w;   // 深度は FS で画素ごとに書く＝頂点の z はクリップ（0≤z≤w＝目の面 w=0 で正しく切る）のためだけ。対数深度を頂点に書くと、目の後ろへ回った隅（w<0）で z が壊れ、見えている部分まで切り落とされた
	o.pos = p; o.x = X; o.pi = ii;
	return o;
}
fn capDf(dll: vec2f) -> f32 {   // 地形の頂点と同じ距離フェード（遠景の平ら化）
	let dir = F.originPt + deltaToRel(dll);
	return 1.0 - smoothstep(F.params.y * 0.8, F.params.y * 2.0, distance(F.eye, dir));
}
fn capVert(gi: vec2f) -> f32 {   // 格子頂点 gi の高さ（地形の VS と同じ：絶対経緯度＝窓の原点＋窓の幅×uv）
	let N = CP.h.x;
	let ll = F.mesh.xy + F.mesh.zw * (gi / N);
	return elev(ll) * capDf(ll - F.origin);
}
struct CapFrag { @location(0) c: vec4f, @builtin(frag_depth) d: f32 };
@fragment fn fs(in: CapOut) -> CapFrag {
	let X = in.x;
	// 他の面の外（箱の角）
	let n = u32(CL.p.x);
	for (var i = 0u; i < n; i++) { if (i != in.pi && dot(CL.pl[i].xyz, X) + CL.pl[i].w < 0.0) { discard; } }
	if (polyD(polyXY(X)) < 0.0) { discard; }   // 多角形で消す側（P0 #4）
	// 足と高さ：動径の足から始めて、測地法線に沿って 2 回詰める（楕円体の法線は動径から最大 0.19° 開く）
	let O = F.originPt; let rho = length(O.xz);
	var dll = deltaLL(X, O, rho, F.eyeO.w, F.ellP.x);
	var z = 0.0;
	for (var k = 0; k < 2; k++) {
		let u = deltaToRel(dll);
		let L = liftDir(F.origin + dll, O + u);
		z = dot(X - u, L) / dot(L, L);
		dll = deltaLL(X - z * L, O, rho, F.eyeO.w, F.ellP.x);
	}
	let zm = z / max(F.elevP.x, 1e-30);
	if (zm < 0.0) { discard; }   // 床（海抜 0）より下＝地面の外
	if (dot(O + deltaToRel(dll), F.eye) - 1.0 < -0.0015) { discard; }   // 地平線の向こう（地形と同じ）
	// 窓の分担：近窓の回＝窓の外を捨てる／遠窓の回＝近窓（標高アトラス）の内側を捨てる
	let N = CP.h.x;
	let gc = CP.g.xy + dll * CP.g.zw;
	if (CP.h.y > 0.5) {
		let uvN = (F.origin + dll - F.elevBounds.xy) / F.elevBounds.zw;
		if (uvN.x >= 0.0 && uvN.x <= 1.0 && uvN.y >= 0.0 && uvN.y <= 1.0) { discard; }
	}
	if (gc.x < 0.0 || gc.y < 0.0 || gc.x > N || gc.y > N) { discard; }
	// 地表の高さ＝地形メッシュと同じ三角形
	let g = min(gc, vec2f(N - 1e-4));
	let gi = floor(g); let gf = g - gi;
	var ht: f32;
	if (gf.x + gf.y < 1.0) { let h00 = capVert(gi); ht = h00 + gf.x * (capVert(gi + vec2f(1.0, 0.0)) - h00) + gf.y * (capVert(gi + vec2f(0.0, 1.0)) - h00); }
	else { let h11 = capVert(gi + vec2f(1.0)); ht = h11 + (1.0 - gf.x) * (capVert(gi + vec2f(0.0, 1.0)) - h11) + (1.0 - gf.y) * (capVert(gi + vec2f(1.0, 0.0)) - h11); }
	if (zm > ht) { discard; }   // 地表より上＝空
	var out: CapFrag;
	out.c = vec4f(mix(CL.capT.rgb, F.fogColor, fogOf(O + X)), 1.0);
	let pc = F.clipT + F.mvp * vec4f(X, 0.0);
	out.d = fragDepthOf(pc.w);   // 級数の log1p（#62・0.76m の階段を作らない）
	return out;
}
`;

// 標高セルの GPU 再標本化（perf plan P1 step 1・2026-09-27）＝elevation.js downsampleFlipped／cropResample・elevation/worldatlas.js worldAtlasCell と同式。
// 生タイル（Int16＝u32 に 2 texel・Float32＝bitcast）は storage buffer（writeTexture の 256B 行整列を避ける＝再パック無し・1 タイル 1 回の上げで何セルでも切り出せる）。
// 出力＝アトラス（r16float）のセル矩形へ fullscreen 三角形 1 発（viewport/scissor＝セル）。行は南上げ（row0=南）＝CPU 経路と同じ配置。
// mode 0＝downsampleFlipped・2＝cropResample：標本位置 gx = (Ax + Bx·(2i+1)) / Dx を u32 の整数で厳密に（商＝x0・余り/Dx＝fx）＝JS の f64 と同じ位置
//（f32 で gx を作ると 3600 texel で 1e-4 texel ずれ＝急斜面や異常値の隣で cm 級の差が出た）。mode 0 は [M, w−1−M] に clamp（縁 2px の fill を読まない）・mode 2 は x0∈[0, w−2]・fx∈[0,1]。
// mode 3＝浮動小数の一般形（切り出しの幾何が整数で書けない時の退避）。mode 1＝箱平均（全球アトラスの切り出し＝k×k の和 / k²・異常値の篩なし）。
// 異常値（<−420／>9000／NaN）→0 は補間モードだけ（CPU と同じ）。出力は負値→0。
export const ELEV_RESAMPLE_WGSL = /* wgsl */`
struct RP {
	dim: vec4u,   // w, h, kind(0=Int16 1=Float32), mode(0=down 1=box 2=crop 3=float)
	a: vec4f,     // mode 3: ax, bx, ay, by（gx = ax + bx·(i+0.5)）
	lo: vec4f,    // mode 3: gx∈[x,y]・gy∈[z,w]
	o: vec4u,     // ox, oy（セル原点 texel）, N, k
	box: vec4u,   // mode 1: AW, rowN0, col0, 0／mode 0: M（読まない最外周の画素数）
	ix: vec4u,    // mode 0/2: Ax, Bx, Dx, shift（gx = (Ax + Bx·(2i+1))/Dx − shift＝画素中心の −½ を符号なしで書くための下駄・2026-10-02）
	iy: vec4u,    // mode 0/2: Ay, By, Dy, shift
};
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> raw: array<u32>;
fn rdRaw(idx: u32) -> f32 {
	if (R.dim.z == 0u) { return f32(extractBits(bitcast<i32>(raw[idx >> 1u]), (idx & 1u) * 16u, 16u)); }
	return bitcast<f32>(raw[idx]);
}
fn rd(idx: u32) -> f32 {
	let v = rdRaw(idx);
	if (!(v >= select(-420.0, -11500.0, R.box.w == 1u) && v <= 9000.0)) { return 0.0; }   // 異常値（int16 巨大値／-9999／NaN）は 0（box.w＝1：海底＝GEBCO の負値を通す）
	return v;
}
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
	return vec4f(f32(i32(vi & 1u) * 4 - 1), f32(i32(vi >> 1u) * 4 - 1), 0.0, 1.0);   // (-1,-1) (3,-1) (-1,3)
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
	let i = u32(pos.x) - R.o.x; let j = u32(pos.y) - R.o.y;   // セル内 (列, 南からの行)
	let w = R.dim.x; let h = R.dim.y; let mode = R.dim.w;
	var v: f32;
	if (mode == 1u) {
		let k = R.o.w; let C = R.o.z * k;
		let srcRow = R.box.y + (C - 1u - j * k);
		var sum = 0.0;
		for (var jj = 0u; jj < k; jj++) { let s = (srcRow - jj) * R.box.x + R.box.z + i * k; for (var ii = 0u; ii < k; ii++) { sum += rdRaw(s + ii); } }
		v = sum / f32(k * k);
	} else {
		var x0: u32; var fx: f32; var y0: u32; var fy: f32;
		if (mode == 3u) {
			let gx = clamp(R.a.x + R.a.y * (f32(i) + 0.5), R.lo.x, R.lo.y);
			let gy = clamp(R.a.z + R.a.w * (f32(j) + 0.5), R.lo.z, R.lo.w);
			x0 = u32(clamp(floor(gx), 0.0, f32(w - 2u))); fx = clamp(gx - f32(x0), 0.0, 1.0);
			y0 = u32(clamp(floor(gy), 0.0, f32(h - 2u))); fy = clamp(gy - f32(y0), 0.0, 1.0);
		} else {
			let nx = R.ix.x + R.ix.y * (2u * i + 1u); var qx = nx / R.ix.z; let rx = nx - qx * R.ix.z;
			let ny = R.iy.x + R.iy.y * (2u * j + 1u); var qy = ny / R.iy.z; let ry = ny - qy * R.iy.z;
			let negx = qx < R.ix.w; let negy = qy < R.iy.w;   // gx < 0（タイル西端・南端の半画素）＝画素 0 でクランプ（CPU の x0=0・fx=0 と同じ）
			qx = select(qx - R.ix.w, 0u, negx); qy = select(qy - R.iy.w, 0u, negy);
			x0 = qx; fx = select(f32(rx) / f32(R.ix.z), 0.0, negx); y0 = qy; fy = select(f32(ry) / f32(R.iy.z), 0.0, negy);
			if (mode == 0u) {   // downsampleFlipped：gx を [M, w−1−M] に clamp
				let M = R.box.x;
				if (qx < M) { x0 = M; fx = 0.0; } else if (qx > w - 1u - M || (qx == w - 1u - M && rx > 0u)) { x0 = w - 1u - M; fx = 0.0; }
				if (qy < M) { y0 = M; fy = 0.0; } else if (qy > h - 1u - M || (qy == h - 1u - M && ry > 0u)) { y0 = h - 1u - M; fy = 0.0; }
			} else {            // cropResample：x0 = clamp(floor, 0, w−2)・fx = clamp(gx − x0, 0, 1)
				if (qx > w - 2u) { x0 = w - 2u; fx = 1.0; }
				if (qy > h - 2u) { y0 = h - 2u; fy = 1.0; }
			}
		}
		let r0 = (h - 1u - y0) * w; let r1 = r0 - w;   // データ行（北上げ）：y0 の行と 1 行北
		let a = rd(r0 + x0); let b = rd(r0 + x0 + 1u); let c = rd(r1 + x0); let d = rd(r1 + x0 + 1u);
		let t = a + (b - a) * fx;
		v = t + ((c + (d - c) * fx) - t) * fy;
	}
	return vec4f(select(max(v, 0.0), v, R.box.w == 1u), 0.0, 0.0, 1.0);
}
`;

// ── 深度を画素で書く（#62・2026-09-29）＝対数深度を頂点だけで書くと大きな三角形の内側が撓む（z_ndc＝log(w)/w が画面上で直線補間される・
// 真は 1/w が直線）。超近景（z19 級）の地形の格子（数十 m）で撓みの傾きが AO の接平面の下駄に届き、斜めの薄い陰の帯になった。
// 深度を書く本パス（地形・押し出し建物・メッシュ・模型＝main と影の受け手と断面の派生）全部で、clip w を varying に運び FS で
// logDepthZ(w)/w を frag_depth に書く＝三角形の内側でも正確（地形の蓋 CLIP_CAP と同じ式）。**全パス揃える**のが条件＝地形だけ正確にすると
// 他パス（頂点補間のまま）との釣り合いが崩れ、手前に別の帯が出た（実験 2026-09-29）。影を落とす側（CAST＝正射影・頂点だけ）は対象外。
// 派生（deriveWgsl）の錨は触らない＝この変換は mkMod の直前に最後に掛ける（元の fs を fsColor に改名して包む＝return を書き換えない）。
// 費用＝early-Z が効かない分（東京駅 z16.5・55° で gpuMap +0.4ms・山地は差なし）。逃げ道＝?fd=0（renderer の rOpts.fragDepth=false）
// 逆向きの浮動小数深度（?depth=rz・2026-11-11・早期深度の復活）：深度を z_ndc＝near／w で持つ（手前 1・無限遠 0・depth32float-stencil8・比較は greater）。
// near／w は画面の上で直線＝頂点で書くだけで三角形の内側も正確（対数深度は内側で撓む＝#62 で画素ごとに書いた＝early-Z が効かない・タイル型 GPU の
// 隠面消去も働かない）。clip z は定数（near×K）＝GPU が本当の near 面（w＝near）で切る（?nearclip の役目も兼ねる）。精度は f32 の相対 1e-7＝1000 km 先で 10 cm。
// シェーダの原本は対数深度のまま＝モジュールを作る直前にこの置換を掛ける（対数深度の式は 3 つの形だけ・残っていたら投げる）。
// RZ_NEAR＝near 面（単位球の世界・3e-9＝約 2 cm）
export const RZ_NEAR = 3e-9;
const RZ_N = RZ_NEAR.toExponential();
/** 対数深度の式（clip z・画素の深度）を逆向きの浮動小数深度へ置き換える。logDepthZ／fragDepthOf／地面の四角・面の貼り付け・gint の線が同じ形 */
export function rzWgsl(src: string, label = ""): string {
	let s = src.split("log1pS(max(wTrue(w), 1e-30)) * 1.4426950 * F.params.z * 0.5 * w").join(`select(${RZ_N}, ${RZ_N} / F.nearP.w, F.nearP.w > 0.0)`);   // logDepthZ＝clip z（定数＝near×K）
	s = s.replace(/log1p[SG]\(max\(([\w.]+), 1e-30\)\) \* 1\.4426950 \* [\w.]+ \* 0\.5 \* \1/g, RZ_N);   // 自前の mvp（K 無し）の clip z
	s = s.replace(/log1p[SG]\(max\((wTrue\(\w+\)|[\w.]+), 1e-30\)\) \* 1\.4426950 \* [\w.]+ \* 0\.5/g, `clamp(${RZ_N} / max($1, 1e-30), 0.0, 1.0)`);   // z_ndc＝near／w
	s = s.split("\to.d = 1.0;\n\tlet h = sphereRay(").join("\to.d = 0.0;\n\tlet h = sphereRay(").split("o.d = clamp(log2(1.0 + h.t) * G.farP.w, 0.0, 1.0);").join(`o.d = clamp(${RZ_N} / max(h.t, 1e-30), 0.0, 1.0);`);   // 球の床の深度（消した値＝0）
	s = s.split("select(0.0, clamp(").join("select(1.0, clamp(");   // gint の線＝深度オフは最前面（旧 z=0）
	if (s.includes("1.4426950")) throw new Error(`rzWgsl(${label}): a log-depth expression is left`);
	return s;
}
/** 深度を読む側（AO・映り込み・場面の効果・画面の段）を逆向きの浮動小数深度に合わせる：本体の深度 tex の textureLoad を「対数深度の値へ直す関数」で包む
 *  （k＝そのシェーダが持つ 2·ln2／logCoef の式）＝後ろの式（expm1 で w へ・1 以上は深度なし）は原本のまま。tex を結んでいないシェーダは素通し */
export function rzReadWgsl(src: string, tex: string, k: string): string {
	if (!new RegExp(`var ${tex}\\s*:`).test(src)) return src;
	const fn = `rzLog_${tex}`, head = `textureLoad(${tex},`;
	let out = "", i = 0;
	for (;;) {
		const j = src.indexOf(head, i);
		if (j < 0) { out += src.slice(i); break; }
		let d = 0, e = j + "textureLoad".length;
		for (; e < src.length; e++) { const c = src[e]; if (c === "(") d++; else if (c === ")" && --d === 0) break; }
		out += src.slice(i, j) + `${fn}(${src.slice(j, e + 1)})`; i = e + 1;
	}
	return out + `
fn ${fn}(d: f32) -> f32 {   // near／w → 対数深度の値（ln(1+w)／k）。0＝消した値＝深度なし（1）
	if (d <= 0.0) { return 1.0; }
	let w = ${RZ_N} / d;
	var l = log(1.0 + w);
	if (w < 0.1) { l = w * (1.0 - w * (0.5 - w * (0.33333334 - w * (0.25 - w * (0.2 - w * (0.16666667 - w * 0.14285715)))))); }
	return min(l / (${k}), 0.99999994);
}
`;
}
export function fragDepthWgsl(src: string, label = ""): string {
	const m = /@fragment fn fs\(in: (\w+)(, @builtin\(front_facing\) ff: bool)?\) -> @location\(0\) vec4f \{/.exec(src);   // ff＝模型の fs だけ（Cesium の表裏）
	if (!m) throw new Error(`fragDepth(${label}): fs not found`);
	const out = m[1], st = src.indexOf(`struct ${out} {`);
	if (st < 0) throw new Error(`fragDepth(${label}): struct ${out} not found`);
	const close = src.indexOf("\n};", st);
	if (close < 0) throw new Error(`fragDepth(${label}): struct ${out} not closed`);
	let s = src.slice(0, close) + "\n\t@location(15) cw: f32,   // clip w（frag_depth 用・#62）" + src.slice(close);
	const vsA = "\tp.z = logDepthZ(p.w);\n\to.pos = p;";
	if (s.split(vsA).length !== 2) throw new Error(`fragDepth(${label}): vs anchor missing/ambiguous`);
	s = s.replace(vsA, "\tp.z = select(logDepthZ(p.w), nearClipZ(p.w), F.ellP.w > 0.0);\n\to.pos = p; o.cw = p.w;");   // ellP.w＞0＝?nearclip（本当の near 面で切る・上の nearClipZ）
	const ff = !!m[2];
	s = s.replace(m[0], `fn fsColor(in: ${out}${ff ? ", ff: bool" : ""}) -> vec4f {`);
	return s + `
struct ${out}Frag { @location(0) c: vec4f, @builtin(frag_depth) d: f32 };
@fragment fn fs(in: ${out}${ff ? ", @builtin(front_facing) ff: bool" : ""}) -> ${out}Frag {   // 色は元の fs（fsColor）・深度は画素ごとに対数深度（#62）
	var o: ${out}Frag;
	o.c = fsColor(in${ff ? ", ff" : ""});
	o.d = fragDepthOf(in.cw);
	return o;
}
`;
}

// ── タイル GPU 常駐プール（vt perf plan §4 step A・2026-10-22）＝gl/glsl.ts の mdize と対。
// 頂点はタイル原点相対のまま常駐し、タイル原点−シーン原点（origins）を instance step の頂点属性 a_tile で受けて**先に**足す
// （小さい値同士を先に・大きい F.origin は本体の式で 1 回＝classic と丸め回数が同じ＝GL の u_tileOff[gl_DrawID] と同順）。
// 発行＝タイルごとに draw(count, 1, first, firstInstance=j)＝a_tile は origins[j]（WEBGL_multi_draw の代わり・render bundle は step B）。
// 本体（素／影／面／影＋面）の文字列に後から掛ける＝派生の掛け順は影・面の後。anchor は vs の署名行だけ＝影・面の派生が触らない行。
// paint 表の (b) 類（painttable.ts・vt perf plan §5・gl の PT と対）：P.pzO.z＝1 の描く列は色の語が表の行（下位 16bit）＝表（storage・行ごとに 2 語＝0 色・1 線の半幅（x））から読む。
// 塗りの頂点の色は正規化した RGBA8 の属性のまま読む＝行＝r＋g×256（バイトに戻す）。表は group(3)（塗り＝binding 0・線＝線分プールの隣の binding 1）＝md の派生だけ（表を作るのは scene worker の常駐の時）
export const PT_WGSL = "fn ptRowOf(c: vec4f) -> u32 { return u32(c.r * 255.0 + 0.5) + u32(c.g * 255.0 + 0.5) * 256u; }\n";
export const mdFillWgsl = (src: string, out: "FillOut" | "AFOut", label: string): string => deriveWgsl(src, [
	[`@vertex fn vs(@location(0) a_delta: vec2f, @location(1) a_color: vec4f) -> ${out} {\n\tvar o: ${out};\n`,
	 `@group(3) @binding(0) var<storage, read> PT: array<vec4f>;   // paint 表の (b) 類（2 語/行）\n${PT_WGSL}@vertex fn vs(@location(0) a_delta0: vec2f, @location(1) a_color: vec4f, @location(2) a_tile: vec2f) -> ${out} {\n\tvar o: ${out};\n\tlet a_delta = a_tile + a_delta0;   // タイル原点差（小）を先に足す＝原点相対 delta を確定\n`],
	["\tif (P.pz.x > 0.5) { o.color = P.pzC; }", "\tif (P.pz.x > 0.5) { o.color = P.pzC; } else if (P.pzO.z > 0.5) { o.color = PT[ptRowOf(a_color) * 2u]; }   // ズーム連続の色・paint 表の (b) 類（色の語が行）"],
], label);
// 線は頂点属性を持たない（インスタンス属性の常駐プール化はタイルごとの firstInstance と両立しない）＝線分レコード（8×u32＝scene worker の
// ensureUploaded・[bits(p1.xy), bits(p2.xy)] [RGBA8, bits(half), bits(off), snorm16×2(tS/2,tE/2)]）を storage で持ち @builtin(vertex_index)/6 から引く
// （GL の LINE_MD_VS の u_segTex と同じ読み方・float は bit のまま＝bitcast）。6 頂点/線分の角は renderer の CORNERS と同順。group(3) は fill/line の派生で空いている
export const LINEX_ANCHOR = "\tvar q0 = p1; var q3 = p2; var jf0 = 0u; var dist0 = 0.0;   // LINEX：端と継ぎの相手の点と旗・破線の距離（classic の X 派生と md の派生が差し替える）\n";
export const mdLineWgsl = (src: string, label: string): string => deriveWgsl(src, [
	["@vertex fn vs(\n\t@location(0) corner: vec2f,\n\t@location(1) p1: vec2f, @location(2) p2: vec2f,\n\t@location(3) col: vec4f, @location(4) halfPx: f32, @location(5) offT: vec3f, @location(9) hab: vec2f,\n) -> LineOut {\n\tvar o: LineOut;\n",
	 "@group(3) @binding(0) var<storage, read> SEG: array<vec4u>;   // 線分プール（2 語組/線分）\n@group(3) @binding(1) var<storage, read> PT: array<vec4f>;   // paint 表の (b) 類（2 語/行）\n@group(3) @binding(2) var<storage, read> HAB: array<vec2f>;   // 焼いた高さ（線分ごと・線分プールと同じ番号・0＝焼いていない）\n@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a_tile: vec2f) -> LineOut {\n\tvar o: LineOut;\n\tlet seg = vi / 6u; let k = vi - seg * 6u;\n\tlet hab = HAB[seg];\n\tlet corner = vec2f(select(0.0, 1.0, k == 2u || k == 3u || k == 5u), select(-1.0, 1.0, k == 1u || k == 4u || k == 5u));   // CORNERS＝(0,-1)(0,1)(1,-1)(1,-1)(0,1)(1,1)\n\tlet A = SEG[seg * 2u]; let B = SEG[seg * 2u + 1u];\n\tlet p1 = bitcast<vec2f>(A.xy) + a_tile; let p2 = bitcast<vec2f>(A.zw) + a_tile;   // タイル原点差はここ（小さい値同士）で足す\n\tlet ptRow = B.x & 65535u;   // paint 表の (b) 類＝語 4 が行（P.pzO.z＝1 色・2 色と線の半幅＝段 2b・gl LINE_MD_VS と同式）\n\tlet col = select(unpack4x8unorm(B.x), PT[ptRow * 2u], P.pzO.z > 0.5); let halfPx = select(bitcast<f32>(B.y & ~15u), bitcast<f32>(bitcast<u32>(PT[ptRow * 2u + 1u].x) & ~15u), P.pzO.z > 1.5);   // 下位 4 bit＝端と継ぎの旗（S-P1-1・GL2 の LINE_MD_VS と同じ読み方）＝表の半幅も旗の 4 bit を落とす（焼いた半幅と bit 同値）\n\tlet offT = vec3f(bitcast<f32>(B.z), unpack2x16snorm(B.w) * 2.0);\n"],
	[LINEX_ANCHOR,
	 "\tvar q0 = p1; var q3 = p2; var jf0 = 0u; var dist0 = 0.0;\n\tif (P.dashP.y > 0.5 || P.patP.x > 1.5) { dist0 = bitcast<f32>(B.z); off0.x = P.tr.w; }   // 破線の列（S-P1-3）・線の模様（G-4）＝語 6 は始点までの線に沿う距離・ずらしは層で 1 つの値（P.tr.w・語 7＝角の継ぎ）\n\tif (P.lx.z > 0.5) {   // 端と継ぎ（S-P1-1）：旗は半幅の下位 4 bit・継ぐ相手は同じ塊のすぐ前後の線分（旗が立つ時だけ読む）＝p1/p2 と同じ足し算でビット同値\n\t\tjf0 = B.y & 15u;\n\t\tif ((jf0 & 1u) != 0u) { let Pv = SEG[seg * 2u - 2u]; q0 = bitcast<vec2f>(Pv.xy) + a_tile; }\n\t\tif ((jf0 & 2u) != 0u) { let Nv = SEG[seg * 2u + 2u]; q3 = bitcast<vec2f>(Nv.zw) + a_tile; }\n\t}\n"],
], label);
// 基図の classic の線＝前後の点（@location 6/7＝renderer が P1／P2 のバッファを 1 線分ずらして同じバッファを 2 つの slot で読ませる）と旗・破線の距離（@location 8＝[jf, dist]）を属性で
export const lineXWgsl = (src: string, label: string): string => deriveWgsl(src, [
	["\t@location(3) col: vec4f, @location(4) halfPx: f32, @location(5) offT: vec3f, @location(9) hab: vec2f,\n) -> LineOut {\n\tvar o: LineOut;\n",
	 "\t@location(3) col: vec4f, @location(4) halfPx: f32, @location(5) offT: vec3f, @location(9) hab: vec2f,\n\t@location(6) p0: vec2f, @location(7) p3: vec2f, @location(8) jd: vec2f,\n) -> LineOut {\n\tvar o: LineOut;\n"],
	[LINEX_ANCHOR, "\tvar q0 = p0; var q3 = p3; var jf0 = u32(jd.x); var dist0 = jd.y;   // 端と継ぎ（S-P1-1）・破線（S-P1-3）＝属性から\n"],
], label);
// 頂点がタイルの中の座標（tilelocal.ts・EqualTiles・2026-12-18）の束＝md の派生にもう一段掛ける：頂点は 1 語（u16×2）・origins は [ox, oy, 位置の格子の番号]。
// 経緯度の差（タイルの原点から）は CTL（タイルごとの (K+1)² 点）を逆対角の三角形で補って出す＝CPU は頂点ごとに経緯度を計算しない
export const mdFillQWgsl = (src: string, out: "FillOut" | "AFOut", label: string): string => deriveWgsl(mdFillWgsl(src, out, label), [
	["@group(3) @binding(0) var<storage, read> PT: array<vec4f>;",
	 `@group(3) @binding(0) var<storage, read> PT: array<vec4f>;\n@group(3) @binding(1) var<storage, read> CTL: array<vec2f>;   // 位置の格子（タイルごと）\n${TILE_LOCAL_WGSL}`],
	[`@vertex fn vs(@location(0) a_delta0: vec2f, @location(1) a_color: vec4f, @location(2) a_tile: vec2f) -> ${out} {\n\tvar o: ${out};\n\tlet a_delta = a_tile + a_delta0;`,
	 `@vertex fn vs(@location(0) a_q: u32, @location(1) a_color: vec4f, @location(2) a_tile3: vec3f) -> ${out} {\n\tvar o: ${out};\n\tlet a_tile = a_tile3.xy;\n\tlet a_delta = a_tile + tileLL(a_q, u32(a_tile3.z) * TL_N2);`],
], label + "_Q");
export const mdLineQWgsl = (src: string, label: string): string => deriveWgsl(mdLineWgsl(src, label), [
	["@group(3) @binding(0) var<storage, read> SEG: array<vec4u>;",
	 `@group(3) @binding(0) var<storage, read> SEGQ: array<u32>;   // 線分プール（6 語/線分＝[p1, p2（u16×2）, 色, 半幅, 6, 7]）\n@group(3) @binding(3) var<storage, read> CTL: array<vec2f>;   // 位置の格子（タイルごと）\n${TILE_LOCAL_WGSL}`],
	["@location(0) a_tile: vec2f) -> LineOut {\n\tvar o: LineOut;\n", "@location(0) a_tile3: vec3f) -> LineOut {\n\tvar o: LineOut;\n\tlet a_tile = a_tile3.xy; let tlBase = u32(a_tile3.z) * TL_N2;\n"],
	["let A = SEG[seg * 2u]; let B = SEG[seg * 2u + 1u];", "let s6 = seg * 6u; let B = vec4u(SEGQ[s6 + 2u], SEGQ[s6 + 3u], SEGQ[s6 + 4u], SEGQ[s6 + 5u]);"],
	["let p1 = bitcast<vec2f>(A.xy) + a_tile; let p2 = bitcast<vec2f>(A.zw) + a_tile;", "let p1 = tileLL(SEGQ[s6], tlBase) + a_tile; let p2 = tileLL(SEGQ[s6 + 1u], tlBase) + a_tile;"],
	["let Pv = SEG[seg * 2u - 2u]; q0 = bitcast<vec2f>(Pv.xy) + a_tile;", "q0 = tileLL(SEGQ[s6 - 6u], tlBase) + a_tile;"],
	["let Nv = SEG[seg * 2u + 2u]; q3 = bitcast<vec2f>(Nv.zw) + a_tile;", "q3 = tileLL(SEGQ[s6 + 7u], tlBase) + a_tile;"],
], label + "_Q");
// 線分ごとに 1 回だけ計算する版（gpu/linecs.ts・2026-12-20）＝mdLineQWgsl の頂点シェーダを 2 つに割る：cs＝位置・標高・継ぎ・四隅の深さを線分ごとに計算して SegOut へ書く／
// vs＝4 頂点（index）が SegOut を読んで四隅へ広げるだけ。画素シェーダは同じ。式は元の文字列のまま＝anchor が外れたら例外（黙って別の絵にしない）。?linedbg の nogw だけはここでは効かない
export const SEG_OUT_WGSL = "struct SegOut { color: vec4f, ja: vec4f, jb: vec4f, jk: vec4f, a: vec2f, b: vec2f, gp: vec2f, dd: vec2f, halfw: f32, front: f32, fog: f32, hw: f32, ds: vec2f, e: vec2f, wz: vec4f };   // ds＝線の向き・e＝端から伸ばす長さ（A, B）・wz＝四隅の地面の深さ（A−, A+, B−, B+）\n";
export function mdLineCsWgsl(src: string): { cs: string; vs: string } {
	const q = mdLineQWgsl(src, "LINE_CS"), i0 = q.indexOf("@vertex fn vs("), i1 = q.indexOf("// 端の先の覆い（S-P1-1）：k＝");
	if (i0 < 0 || i1 < i0) throw new Error("mdLineCsWgsl: vs not found");
	let b = q.slice(i0, i1);
	const rep = (a: string, c: string): void => { if (b.split(a).length !== 2) throw new Error(`mdLineCsWgsl: anchor missing/ambiguous: ${a.slice(0, 60)}`); b = b.replace(a, () => c); };
	const cut = (from: string, to: string): void => { const k0 = b.indexOf(from), k1 = b.indexOf(to, k0); if (k0 < 0 || k1 < 0) throw new Error(`mdLineCsWgsl: anchor missing: ${from.slice(0, 60)}`); b = b.slice(0, k0) + b.slice(k1); };
	rep("@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a_tile3: vec3f) -> LineOut {\n\tvar o: LineOut;\n", `${SEG_OUT_WGSL}struct WgT { t: vec4f, u: vec4u };   // t.xyz＝[ox, oy, 位置の格子の番号]・u＝[先頭の線分, 線分の数, 書き先, 0]
@group(2) @binding(0) var<storage, read_write> OUT: array<SegOut>;
@group(2) @binding(1) var<storage, read> WT: array<WgT>;
fn segOf(seg: u32, a_tile3: vec3f) -> SegOut {\n\tvar o: SegOut;\n`);
	rep("let seg = vi / 6u; let k = vi - seg * 6u;", "");
	cut("\tlet corner = vec2f(", "\tlet s6 = seg * 6u;");
	b = b.split("o.pos = vec4f(2.0, 2.0, 2.0, 1.0); ").join("");   // 描かない線分＝front −1
	cut("\tvar base = sb; var capSign", "\to.a = sa;");
	rep("o.sp = posS;", "o.hw = hw; o.ds = dirS; o.e = vec2f(eA, eB);");
	const k0 = b.indexOf("\tlet wz = "); if (k0 < 0) throw new Error("mdLineCsWgsl: wz not found");
	b = b.slice(0, k0) + `	let pA = sa - dirS * eA; let pB = sb + dirS * eB; let pw = perp * hw; let tA = toScreen(cda); let tB = toScreen(cdb);
	o.wz = vec4f(lineGroundW(relDa, la1, da, cda, pA - pw - tA), lineGroundW(relDa, la1, da, cda, pA + pw - tA), lineGroundW(relDb, la2, db, cdb, pB - pw - tB), lineGroundW(relDb, la2, db, cdb, pB + pw - tB));
	return o;
}
@compute @workgroup_size(64) fn cs(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) i: u32) {
	let T = WT[wg.x]; if (i >= T.u.y) { return; }
	OUT[T.u.z + i] = segOf(T.u.x + i, T.t.xyz);
}
`;
	const vs = `${SEG_OUT_WGSL}@group(2) @binding(0) var<storage, read> SEGS: array<SegOut>;
@vertex fn vs(@builtin(vertex_index) vi: u32) -> LineOut {
	var o: LineOut; let k = vi & 3u; let S = SEGS[vi >> 2u];
	if (S.front <= -1.0) { o.front = -1.0; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
	var posS = S.b + S.ds * S.e.y; if (k < 2u) { posS = S.a - S.ds * S.e.x; }
	posS += vec2f(-S.ds.y, S.ds.x) * (S.hw * select(-1.0, 1.0, (k & 1u) == 1u));
	o.a = S.a; o.b = S.b; o.halfw = S.halfw; o.sp = posS; o.color = S.color; o.front = S.front; o.fog = S.fog; o.ja = S.ja; o.jb = S.jb; o.jk = S.jk; o.dd = S.dd; o.gp = S.gp;
	let wz = S.wz[k];
	let ndc = vec2f(posS.x / F.viewport.x * 2.0 - 1.0, 1.0 - posS.y / F.viewport.y * 2.0);
	o.pos = vec4f(ndc, log1pS(max(wTrue(wz), 1e-30)) * 1.4426950 * F.params.z * 0.5, 1.0);
	return o;
}
`;
	return { cs: q.slice(0, i0) + b, vs: q.slice(0, i0) + vs + q.slice(i1) };
}
export const mdBldWgsl = (src: string, label: string): string => deriveWgsl(src, [
	["@vertex fn vs(@location(0) a_pos: vec3f, @location(1) a_shade: f32, @location(2) a_anchor: vec2f) -> BldOut {\n\tvar o: BldOut;\n",
	 "@vertex fn vs(@location(0) a_pos0: vec3f, @location(1) a_shade: f32, @location(2) a_anchor0: vec2f, @location(3) a_tile: vec2f) -> BldOut {\n\tvar o: BldOut;\n\tlet a_pos = vec3f(a_tile + a_pos0.xy, a_pos0.z); let a_anchor = select(a_tile + a_anchor0, a_anchor0, a_anchor0.x > 1000.0);   // タイル原点差（小）を先に足す（焼いた足元の高さの列は足さない）\n"],
], label);
// 建物の頂点がタイルの中の座標（tilelocal.ts・2026-12-18）の束＝md の派生にもう一段：頂点 20B＝[u16×2, 高さ, 陰影, 基準点 u16×2, 焼いた足元の高さ（0＝無し）]・origins は [ox, oy, 位置の格子の番号]。
// 位置の格子は group(2)（覆いのマスク）の binding 6（頂点から読む）
export const mdBldQWgsl = (src: string, label: string): string => deriveWgsl(mdBldWgsl(src, label), [
	["@vertex fn vs(@location(0) a_pos0: vec3f, @location(1) a_shade: f32, @location(2) a_anchor0: vec2f, @location(3) a_tile: vec2f) -> BldOut {\n\tvar o: BldOut;\n",
	 `@group(2) @binding(6) var<storage, read> CTL: array<vec2f>;   // 位置の格子（タイルごと）\n${TILE_LOCAL_WGSL}@vertex fn vs(@location(0) a_q: u32, @location(1) a_z: f32, @location(2) a_shade: f32, @location(3) a_aq: u32, @location(4) a_base: f32, @location(5) a_tile3: vec3f) -> BldOut {\n\tvar o: BldOut;\n\tlet a_tile = a_tile3.xy; let tlBase = u32(a_tile3.z) * TL_N2;\n\tlet a_pos0 = vec3f(tileLL(a_q, tlBase), a_z); let a_anchor0 = select(tileLL(a_aq, tlBase), vec2f(a_base, 0.0), a_base > 1.0);   // 焼いた足元の高さは基準点の列で渡す（scene.ts bldAnchorBaked と同じ読み方）\n`],
], label + "_Q");
