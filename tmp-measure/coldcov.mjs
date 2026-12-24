// 冷えた頁をその場所で開き、陰影・段彩の穴（何も描けていない割合）を 0.1 秒ごとに読む。引数: tag hash [extra]
import { chromium } from "playwright"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const R2 = "https://tiles.equaltiles.org/jtrial/world/";
const [tag, hash, extra = ""] = process.argv.slice(2);
const base = process.env.BASE || "http://localhost:5291/unmap-equaltiles/";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-k-")), { channel: "chrome", headless: !!process.env.HEADLESS, args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = ctx.pages()[0];
if (process.env.MBPS) { const c = await ctx.newCDPSession(page); await c.send("Network.enable"); await c.send("Network.emulateNetworkConditions", { offline: false, latency: +(process.env.RTT || 30), downloadThroughput: +process.env.MBPS * 125000, uploadThroughput: 20e6 }); }
await page.goto(`${base}?stoplog&hud=0&tiles=${R2}base/&plus=${R2}places/&demtiles=${R2}dem/&bldtiles=${R2}buildings/&gsitiles=0&plateau=0&lod2=0${extra}#${hash}`);
await page.waitForFunction(() => !!(window.__map && window.__map.raster), null, { timeout: 90000 });
const t0 = Date.now(), tl = [];
for (let i = 0; i < 100; i++) {
  const o = await page.evaluate(async () => { const s = await window.__map.raster.stats(); return (s?.layers || []).filter(l => l.cov).map(l => ({ id: l.id, sel: l.selected, cov: l.cov, ready: l.ready, loading: l.loading, draws: l.draws })); });
  tl.push([Date.now() - t0, o]); if (process.env.SHOTS && i % 5 === 0) { (await import("node:fs")).mkdirSync(`cc-${tag}`, { recursive: true }); await page.screenshot({ path: `cc-${tag}/${String(Date.now() - t0).padStart(5, "0")}.jpg`, type: "jpeg", quality: 50 }); } await page.waitForTimeout(100);
}
const hole = o => Math.max(0, ...o.map(l => { const n = l.cov[0] + l.cov[1] + l.cov[2]; return n ? l.cov[2] / n : 0; }));
const fine = o => Math.min(1, ...o.map(l => { const n = l.cov[0] + l.cov[1] + l.cov[2]; return n ? l.cov[0] / n : 1; }));
const first = tl.find(([, o]) => o.length && o[0].sel > 0);
const clear = tl.find(([, o], i) => o.length && tl.slice(i).every(([, x]) => x.length && hole(x) === 0));
const allfine = tl.find(([, o], i) => o.length && tl.slice(i).every(([, x]) => x.length && fine(x) === 1));
console.log(tag, hash, "選んだ枚数", first?.[1].map(l => l.sel).join("/"), "| 穴が消えるまで", clear ? (clear[0] / 1000).toFixed(1) : ">10", "s | 全部細かく", allfine ? (allfine[0] / 1000).toFixed(1) : ">10", "s");
console.log("  穴の割合の推移", tl.filter((_, i) => i % 5 === 0).map(([t, o]) => `${(t / 1000).toFixed(1)}:${o.length ? hole(o).toFixed(2) : "-"}`).join(" "));
await ctx.close();
console.log(JSON.stringify(tl.filter((_, i) => i % 5 === 0).map(([t, o]) => [t, o.map(l => [l.id, l.sel, l.cov.join(","), "r" + l.ready, "l" + l.loading, "d" + l.draws])])));
