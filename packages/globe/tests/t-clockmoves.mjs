// t-clockmoves: 時計の基準の送り直しが「動き」か（src/clockmoves.ts）。等速の送り直しで 1x へ落とすと、過去の t= の頁が静まっても AA が 1x と 4x を行き来して輪郭が点滅した。
// node tests/t-clockmoves.mjs
import { clockMoves } from "../src/clockmoves.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const a = { sim: 1.6e12, wall: 1000, rate: 1 };
ok(!clockMoves(a, { sim: a.sim + 1000, wall: 2000, rate: 1 }), "等速の 1 秒ごとの送り直しは動きでない");
ok(!clockMoves(a, { sim: a.sim + 1030, wall: 2000, rate: 1 }), "壁時計との差を詰めるだけの小さなずれも動きでない");
ok(clockMoves(a, { sim: a.sim + 1000, wall: 2000, rate: 2 }), "速さが変わるのは動き");
ok(clockMoves(a, { sim: a.sim + 86400000, wall: 2000, rate: 1 }), "時刻が跳ぶのは動き");
ok(clockMoves({ ...a, rate: 3600 }, { sim: a.sim + 3600000, wall: 2000, rate: 3600 }), "速い早送りは動き（空や影が目に見えて動く）");
ok(clockMoves(null, a) && clockMoves(a, null) && !clockMoves(null, null), "基準の出入りは動き・無いまま は動きでない");
process.exit(fails ? 1 : 0);
