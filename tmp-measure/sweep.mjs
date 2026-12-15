// 総当たり：画面の大きさ×画素×閾ごとに 1 つの専用 Chrome、場所×z×傾きは jumpTo。落ち着いたら枚数・段・量を録る
import { chromium } from "playwright"; import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const base = process.env.BASE || "https://www.ortho-earth.com/unmap-equaltiles/";
const sizes = process.env.SIZES ? JSON.parse(process.env.SIZES) : [[1280, 800], [1728, 1000]], dprs = [2], fars = (process.env.FARS || "560,800").split(",");
const places = [["normandy", 0.556, 48.823], ["tokyo", 139.76, 35.68]], zs = [9.5, 11, 12.5, 14], pitches = [0, 45, 72];
const rows = []; mkdirSync("sweep", { recursive: true });
for (const [w, h] of sizes) for (const dpr of dprs) for (const far of fars) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-w-")), { channel: "chrome", headless: !!process.env.HEADLESS, args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const page = ctx.pages()[0];
  await page.goto(`${base}?stoplog&hpxfar=${far}#9/48.8/0.55/0/0`); await page.waitForFunction(() => !!(window.__map && window.__hpxvt), null, { timeout: 90000 }); await page.waitForTimeout(4000);
  for (const [name, lon, lat] of places) for (const z of zs) for (const p of pitches) {
    await page.evaluate(([lon, lat, z, p]) => window.__map.jumpTo({ center: [lon, lat], zoom: z, pitch: p, bearing: 0 }), [lon, lat, z, p]);
    const t0 = Date.now(); let s = null;
    for (let i = 0; i < 80; i++) { await page.waitForTimeout(250); s = await page.evaluate(() => { const st = window.__hpxvt.stats(); return { wanted: st.wanted, pending: st.pending, fetching: st.fetching, orders: st.orders, mb: st.cachedMB, tiles: st.tiles.map(t => t.order) }; }); if (i > 3 && s.pending === 0 && s.fetching === 0) break; }
    const cnt = {}; for (const o of s.tiles) cnt[o] = (cnt[o] || 0) + 1;
    const r = { w, h, dpr, far, name, z, p, wanted: s.wanted, byOrder: cnt, settle: (Date.now() - t0) / 1000 };
    rows.push(r); console.log(JSON.stringify(r));
    await page.screenshot({ path: `sweep/${name}-${w}-${far.replace(/[^0-9.]+/g, "_")}-z${z}-p${p}.jpg`, type: "jpeg", quality: 40, scale: "css" });
  }
  await ctx.close();
}
writeFileSync(process.env.OUT || "sweep.json", JSON.stringify(rows));
