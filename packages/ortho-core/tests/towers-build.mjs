// t-towers-build: 鉄塔と電線の 3D の組み立て（buildings.ts の層 power・towershape.ts・2026-12-25 の設計「鉄塔と高圧線の 3D：全国に出す作り」）。
// 守るもの＝(1) 鉄塔 1 基＝型の三角形の数だけ・陰影は 7〜7.5（シェーダが鉄塔と見分ける）・足元は焼いた gnd (2) 径間 1 本＝電線と地線の本数 × 16 分割 × 6 頂点・陰影は 7.5〜8
// (3) 電線の端は鉄塔の腕の先（高さと向きから）に来る (4) 3D の属性の無い前の束の鉄塔は立てない (5) タイルの中の座標（ctl）でも同じ頂点の数
import { buildBuildings, POWER_LAYER } from "../src/buildings.ts";
import { decodeMVT } from "../src/decode.ts";
import { encodeHpxVt, hpxTileGeoms, hpxWholeLine } from "../src/healpixvt.ts";
import { hpxToTileFrame, hpxTileProj, healpixGrid } from "../src/tilegrid.ts";
import { hpxTileCtl } from "../src/build.ts";
import { HAB_BIAS } from "../src/scene.ts";
import { worldRadiusM } from "../src/camera.ts";
import { BUILDING_WGSL } from "../src/gpu/wgsl.ts";
import { expandPower, powerExpandWgsl, towerTplData, powerVertCount, POWER_TW, POWER_SW, TOWER_MAXV, SPAN_V } from "../src/towershape.ts";
import { towerVertCount, wirePoints, earthPoints, WIRE_SEG, towerTypeOf, towerHeightOf, wireShade, TOWER_TPL } from "../src/towershape.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const schema = { buildings: { layer: "buildings", heightKey: "height", defaultHeight: 10 } };

ok(wirePoints(0, 6).length === 6 && wirePoints(2, 3).length === 3 && wirePoints(1, 3).length === 3 && earthPoints(0).length === 2 && earthPoints(2).length === 1, "吊る点：2 回線 6・1 回線 3・地線 2（型 2 は 1）");
ok(towerTypeOf(500, 6) === 3 && towerTypeOf(275, 6) === 0 && towerTypeOf(154, 6) === 1 && towerTypeOf(66, 3) === 2, "型：500 kV＝3・275＝0・154＝1・1 回線＝2");
ok(towerHeightOf(500) === 80 && towerHeightOf(275) === 60 && towerHeightOf(154) === 45 && towerHeightOf(66) === 30, "高さ：500 kV 80・275 kV 60・154 kV 45・それ以下 30 m");
ok(TOWER_TPL.every(T => T.length / 9 > 400 && T.length / 9 < 1300), `1 基の三角形 ${TOWER_TPL.map(T => T.length / 9).join("・")}（設計の約 1,200 以下）`);
ok(Math.abs(wireShade(1, Math.PI / 2) - (7.5 + 0.25 + 0.25 * 0.249)) < 1e-9 && wireShade(-1, -Math.PI / 2) < 7.75, "電線の陰影＝7.5＋側＋向き");

const A = [138.8000, 35.7450], B = [138.8030, 35.7452], H = 80, az = 0.1, t = 3, gnd = 1555.5;
const tg = hpxTileGeoms({ type: "point", coords: [[A]] }, 12, 4096)[0], sg = hpxWholeLine({ type: "line", coords: [[A, B]] }, 12, 4096);
ok(tg && sg && sg.npix === hpxWholeLine({ type: "line", coords: [[B, A]] }, 12, 4096).npix, "径間は中点のタイルに丸ごと（向きに依らない）");
const span = { kind: "span", ha: H, hb: H, aza: az, azb: az, ta: t, tb: t, ga: gnd, gb: gnd - 10, n: 6, voltage: 500 };
function tile(towerProps, spanProps) {
	const fs = [];
	if (tg.npix === sg.npix) fs.push({ type: "point", parts: tg.parts, props: towerProps });
	fs.push({ type: "line", parts: sg.parts, props: spanProps });
	return { t: { order: 12, npix: sg.npix }, bytes: encodeHpxVt([{ name: POWER_LAYER, extent: 4096, features: fs }]), withTower: tg.npix === sg.npix };
}
const { t: T, bytes, withTower } = tile({ kind: "tower", h: H, az, t, n: 6, gnd, wire: 1 }, span);
const proj = hpxTileProj(T), o = healpixGrid.origin(T), layers = () => hpxToTileFrame(decodeMVT(bytes));
const g = buildBuildings({ layers: layers(), z: 15, x: 0, y: 0, proj }, o, schema);
const nWire = (wirePoints(t, 6).length + earthPoints(t).length) * WIRE_SEG * 6, nTower = withTower ? towerVertCount(t) : 0;
ok(g && g.shade.length === nTower + nWire, `頂点の数＝鉄塔 ${nTower}＋電線 ${nWire}（${g?.shade.length}）`);
const sh = g ? Array.from(g.shade) : [];
ok(sh.filter(s => s >= 7 && s < 7.5).length === nTower && sh.filter(s => s >= 7.5 && s < 8).length === nWire, "陰影：鉄塔は 7〜7.5・電線は 7.5〜8");
ok(g?.base && Array.from(g.base).every((b, i) => i < nTower ? Math.abs(b - (gnd + HAB_BIAS)) < 0.01 : b <= gnd + HAB_BIAS + 0.01 && b >= gnd - 10 + HAB_BIAS - 0.01) && Math.abs(g.base[g.base.length - 2] - (gnd - 10 + HAB_BIAS)) < 0.01, "足元は焼いた gnd・電線は A の地面から B の地面へ（真上の平面図で両端がつながる）");
// 電線の端（最初の電線の 1 点目）＝A の腕の先：腕の向き (cos az, sin az) × 腕の長さ × 高さ・高さは吊る点
if (g) {
	const R = worldRadiusM(), w0 = wirePoints(t, 6)[0], k = 111320 * Math.cos(A[1] * Math.PI / 180), wi = nTower;
	const pa = [g.pos[wi * 3], g.pos[wi * 3 + 1], g.pos[wi * 3 + 2]], an = [g.anchor[wi * 2], g.anchor[wi * 2 + 1]];
	const dE = (pa[0] - an[0]) * k, dN = (pa[1] - an[1]) * 110950, want = [Math.cos(az) * w0[0] * H, Math.sin(az) * w0[0] * H];
	ok(Math.hypot(dE - want[0], dN - want[1]) < 0.5 && Math.abs(pa[2] * R - w0[1] * H) < 0.05, `電線の端は腕の先（ずれ ${Math.hypot(dE - want[0], dN - want[1]).toFixed(2)} m・高さ ${(pa[2] * R).toFixed(1)} m）`);
	const mid = nTower + (WIRE_SEG / 2 - 1) * 6 + 1, zMid = g.pos[mid * 3 + 2] * R, L = Math.hypot((B[0] - A[0]) * k, (B[1] - A[1]) * 110950);
	ok(Math.abs(zMid - (w0[1] * H + (wirePoints(t, 6)[0][1] * H - w0[1] * H) / 2 - 0.035 * L)) < 1, `中ほどは垂れる（${zMid.toFixed(1)} m・径間 ${L.toFixed(0)} m の 3.5%）`);
}
// タイルの中の座標（ctl・WebGPU）：三角形にせず詰める（鉄塔 12 B・径間 8 B）＝GPU が広げる。CPU で広げた物（expandPower＝GPU と同じ式）は前の三角形と同じ数・同じ高さ・同じ陰影
const gq = buildBuildings({ layers: layers(), z: 15, x: 0, y: 0, proj, ctl: hpxTileCtl(proj, o) }, o, schema);
ok(gq && gq.power && gq.shade.length === 0 && gq.power.nT === (withTower ? 1 : 0) && gq.power.s.length === POWER_SW && gq.power.w.length === POWER_TW * 2, `ctl：詰めた鉄塔 ${gq?.power?.nT} 基（隣の端 ${gq ? gq.power.w.length / POWER_TW - gq.power.nT : 0}）・径間 ${gq?.power ? gq.power.s.length / POWER_SW : 0} 本・頂点 0`);
const ge = gq && expandPower(gq);
ok(ge && ge.shade.length === g?.shade.length && !ge.power, `CPU で広げると前と同じ頂点の数（${ge?.shade.length}）`);
if (ge && g) {
	const R = worldRadiusM(); let dz = 0, ds = 0;
	for (let i = 0; i < g.shade.length; i++) { dz = Math.max(dz, Math.abs(ge.pos[i * 3 + 2] - g.pos[i * 3 + 2]) * R); ds = Math.max(ds, Math.abs(ge.shade[i] - g.shade[i])); }
	ok(dz < 0.3 && ds < 0.01, `高さ（最大の差 ${dz.toFixed(3)} m）と陰影（${ds.toFixed(4)}）が前と同じ`);
	ok(ge.base && Array.from(ge.base).every((b, i) => Math.abs(b - g.base[i]) < 0.3), "足元も同じ");
}
const W = powerExpandWgsl();
ok(/@compute @workgroup_size\(64\) fn cs/.test(W) && !/NaN|undefined/.test(W) && W.includes(`${TOWER_MAXV}u`), `GPU の計算の文（${W.length} 字・型の頂点 ${TOWER_MAXV}・径間 ${SPAN_V} 頂点）`);
ok(towerTplData().length === 4 * TOWER_MAXV * 8, "型の三角形のバッファ（4 型 × 頂点 × 8）");
ok(powerVertCount(2, 3) === 2 * TOWER_MAXV + 3 * SPAN_V, "GPU で広げる頂点の数");
// 前の束（鉄塔に h が無い・径間が無い）は立てない
const old = encodeHpxVt([{ name: POWER_LAYER, extent: 4096, features: [{ type: "point", parts: tg.parts, props: { kind: "tower", height: 60 } }, { type: "line", parts: sg.parts, props: { kind: "line", voltage: 500 } }] }]);
ok(buildBuildings({ layers: hpxToTileFrame(decodeMVT(old)), z: 15, x: 0, y: 0, proj: hpxTileProj({ order: 12, npix: tg.npix }) }, healpixGrid.origin({ order: 12, npix: tg.npix }), schema) === null, "前の束（3D の属性なし）は何も立てない");
ok(buildBuildings({ layers: layers(), z: 13, x: 0, y: 0, proj }, o, schema) === null, "立ち上げの z より下のタイルは立てない");
// 遠くの電線は薄く（相の間隔の画素で・2026-12-25）：頂点で間隔を測り eg.z へ・画素で色を明るい灰へ寄せ、消え際だけ網点で抜く
ok(/const WIRE_GAP_LO = [\d.]+;/.test(BUILDING_WGSL) && /o\.eg\.z = smoothstep\(WIRE_GAP_LO, WIRE_GAP_HI/.test(BUILDING_WGSL) && /in\.eg\.w < -6\.5 && in\.eg\.z < WIRE_DITHER/.test(BUILDING_WGSL) && /mix\(vec3f\(0\.84, 0\.85, 0\.86\), vec3f\(0\.68, 0\.69, 0\.71\), clamp\(in\.eg\.z/.test(BUILDING_WGSL), "遠くの電線：間隔の画素で明るい灰へ・消え際は網点");
ok(/pwK = min\(1\.0, fract\(F\.pwr\)/.test(BUILDING_WGSL) && /a_pos\.z \* pwT \* pwK/.test(BUILDING_WGSL) && /if \(pw && pwK < 1\.0\)/.test(BUILDING_WGSL), "真上：高さを 0 へ縮めた平面図・手前の深度（途中の山で途切れない）");
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); }
console.log("t-towers-build: all ok");
