#!/usr/bin/env node
// 月の光（light.ts）の常設ハーネス：地球直下点（秤動＝経緯とも ±8° 程度の内）・満ち欠けと太陽の向きの整合・方位高度の決まり。
import { moonLight, subEarthPoint, antipode, sunAzAlt } from "../src/light.ts";
let fails = 0;
const ok = (c, label) => { if (!c) { fails++; console.error(`  ✗ ${label}`); } };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// 2026 年の新月・満月（UTC）：新月＝太陽と地球がほぼ反対側（月から見て）・地球はほぼ満ちる／満月＝太陽と地球がほぼ同じ向き・地球はほぼ新
const nm = moonLight(Date.parse("2026-01-18T19:52:00Z")), fm = moonLight(Date.parse("2026-01-03T10:03:00Z"));
ok(dot(nm.sun, nm.earth) < -0.98, `new moon: sun opposite Earth (${dot(nm.sun, nm.earth).toFixed(3)})`);
ok(nm.earthPhase > 0.97, `new moon: full Earth (${nm.earthPhase.toFixed(3)})`);
ok(dot(fm.sun, fm.earth) > 0.98, `full moon: sun beside Earth (${dot(fm.sun, fm.earth).toFixed(3)})`);
ok(fm.earthPhase < 0.03, `full moon: new Earth (${fm.earthPhase.toFixed(3)})`);
// 秤動：一年を通じて地球直下点は表の中心から経度 ±8.5°・緯度 ±7° の内
let maxLon = 0, maxLat = 0;
for (let d = 0; d < 366; d += 0.5) { const p = subEarthPoint(Date.parse("2026-01-01T00:00:00Z") + d * 864e5); maxLon = Math.max(maxLon, Math.abs(p.lon)); maxLat = Math.max(maxLat, Math.abs(p.lat)); }
ok(maxLon > 5 && maxLon < 8.5, `libration in longitude ${maxLon.toFixed(2)}° (expected 5–8.5)`);
ok(maxLat > 5.5 && maxLat < 7, `libration in latitude ${maxLat.toFixed(2)}° (expected 5.5–7)`);
// JPL Horizons（2026-12-21 取得・月 301・観測点＝地心 500@399・量 14＝観測者直下点の経緯（ME 系））との照合＝0.15° 以内（ephem の平均の定数だけだと約 3° ずれる）
const HZ = { "2026-12-21T12:00:00Z": [-5.459835, -6.628867], "2026-03-01T00:00:00Z": [3.777261, -3.375717], "2027-07-15T06:00:00Z": [5.097569, 5.691542] };
for (const [d, [lon, lat]] of Object.entries(HZ)) { const p = subEarthPoint(Date.parse(d)); ok(Math.abs(p.lon - lon) < 0.15 && Math.abs(p.lat - lat) < 0.15, `sub-Earth point ${d}: ${p.lon.toFixed(3)}, ${p.lat.toFixed(3)} vs Horizons ${lon}, ${lat}`); }
const a = antipode({ lon: 3, lat: -2 }); ok(a.lon === -177 && a.lat === 2, "antipode");
ok(Math.abs(sunAzAlt([0, 0, 1], 0, 90).alt - 90) < 1e-9, "sun at the zenith over the north pole");
const s = sunAzAlt([0, 1, 0], 0, 0); ok(Math.abs(s.az - 90) < 1e-9 && Math.abs(s.alt) < 1e-9, "sun on the eastern horizon at 0°/0°");
// 太陽直下点の高度＝90°
const L = moonLight(Date.parse("2026-12-21T12:00:00Z")); ok(Math.abs(sunAzAlt(L.sun, L.subSolar.lon, L.subSolar.lat).alt - 90) < 1e-6, "sub-solar point has the sun at 90°");
if (fails) { console.error(`✗ moon light: ${fails} failure(s)`); process.exit(1); }
console.log("✓ moon light: all PASS");
