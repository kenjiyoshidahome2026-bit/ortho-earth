#!/usr/bin/env node
// 惑星の光（light.ts）の常設ハーネス：満ち欠け（金星の内合・外合・火星は常に 0.84 以上）・太陽直下点の高度・直下点の緯度（自転軸の傾き）の範囲。
import { planetLight, antipode, sunAzAlt } from "../src/light.ts";
let fails = 0;
const ok = (c, label) => { if (!c) { fails++; console.error(`  ✗ ${label}`); } else console.log(`  ✓ ${label}`); };
const T = s => Date.parse(s);
// 金星：外合 2026-01-06（満ち＝ほぼ 1・遠い）・内合 2026-10-24（新＝ほぼ 0・近い）
const vs = planetLight("venus", T("2026-01-06T12:00:00Z")), vi = planetLight("venus", T("2026-10-24T12:00:00Z"));
ok(vs.phase > 0.98 && vs.distAU > 1.6, `Venus superior conjunction: phase ${vs.phase.toFixed(3)}, ${vs.distAU.toFixed(2)} AU`);
ok(vi.phase < 0.03 && vi.distAU < 0.3, `Venus inferior conjunction: phase ${vi.phase.toFixed(3)}, ${vi.distAU.toFixed(2)} AU`);
// 火星：一年を通じて満ち欠けは 0.84 以上（位相角 ≤ 約 47°）・太陽直下点の緯度は ±25.2°（自転軸の傾き）の内
let mph = 1, mlat = 0, mx = 0;
for (let d = 0; d < 700; d += 2) { const L = planetLight("mars", T("2026-01-01T00:00:00Z") + d * 864e5); mph = Math.min(mph, L.phase); mlat = Math.max(mlat, Math.abs(L.subSolar.lat)); mx = Math.max(mx, L.phaseAngle); }
ok(mph > 0.83 && mx < 48, `Mars phase ≥ ${mph.toFixed(3)} (max phase angle ${mx.toFixed(1)}°)`);
ok(mlat > 20 && mlat < 25.5, `Mars sub-solar latitude within ±${mlat.toFixed(1)}° (obliquity 25.2°)`);
// 水星：太陽直下点の緯度は ±0.1° の内（軸の傾き 0.03°）・一回り（88 日）で満ち欠けが 0.1 未満から 0.9 超まで
let hl = 0, lo = 1, hi = 0;
for (let d = 0; d < 120; d += 0.5) { const L = planetLight("mercury", T("2026-03-01T00:00:00Z") + d * 864e5); hl = Math.max(hl, Math.abs(L.subSolar.lat)); lo = Math.min(lo, L.phase); hi = Math.max(hi, L.phase); }
ok(hl < 0.2, `Mercury sub-solar latitude ≤ ${hl.toFixed(3)}°`);
ok(lo < 0.1 && hi > 0.9, `Mercury phase ${lo.toFixed(2)}..${hi.toFixed(2)}`);
// 太陽直下点では太陽が天頂・対蹠点
for (const id of ["mercury", "venus", "mars"]) { const L = planetLight(id, T("2026-12-22T00:00:00Z")); ok(Math.abs(sunAzAlt(L.sun, L.subSolar.lon, L.subSolar.lat).alt - 90) < 1e-6, `${id}: sun at 90° over the sub-solar point`); }
const a = antipode({ lon: 3, lat: -2 }); ok(a.lon === -177 && a.lat === 2, "antipode");
if (fails) { console.error(`✗ planet light: ${fails} failure(s)`); process.exit(1); }
console.log("✓ planet light: all PASS");
