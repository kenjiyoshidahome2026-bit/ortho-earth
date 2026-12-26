// 外形の中の基図の建物を伏せる格子（src/hidemask.ts）
import { hideMask } from "../src/hidemask.ts";
let fail = 0; const ok = (n, c, x = "") => { if (!c) fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const la = 35.7, lo = 139.76, kx = 111320 * Math.cos(la * Math.PI / 180), at = (x, y) => [lo + x / kx, la + y / 111320];
const sq = (x, y, a) => [at(x, y), at(x + a, y), at(x + a, y + a), at(x, y + a)];
const hit = (m, x, y) => { const [p, q] = at(x, y), [w, s, e, n] = m.maskBbox, c = Math.floor((p - w) / (e - w) * m.maskN), r = Math.floor((q - s) / (n - s) * m.maskN); return c >= 0 && r >= 0 && c < m.maskN && r < m.maskN && new Set(m.maskCells).has(r * m.maskN + c); };
const m = hideMask([[sq(0, 0, 20), sq(8, 8, 4)], [sq(60, 40, 10)]]);
ok("外形の中と縁は伏せる", hit(m, 3, 3) && hit(m, 0.02, 10) && hit(m, 19.98, 10) && hit(m, 65, 45));
ok("行は南から・列は西から（取り違えると 2 つ目の面が外れる）", hit(m, 61, 49) && !hit(m, 49, 61));
ok("1 m 離れた隣の建物は残す", !hit(m, 21.2, 10) && !hit(m, -1.2, 10) && !hit(m, 40, 40));
ok("穴（中庭）の中の建物は残す", !hit(m, 10, 10));
ok("目は 0.4 m 以下・格子の番号は範囲の中", (m.maskBbox[2] - m.maskBbox[0]) * kx / m.maskN <= 0.4 && m.maskCells.every(c => c < m.maskN ** 2));
ok("面が無い・つぶれている＝null", hideMask([]) === null && hideMask([[[at(0, 0), at(0, 0)]]]) === null);
process.exit(fail ? 1 : 0);
