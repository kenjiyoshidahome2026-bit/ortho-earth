// 菱形の計器：中ズームでドラッグ→止めて、陰影・段彩の「選んだタイルのうち何も描けていない割合（穴）」を 0.1 秒ごとに読む
// env: BASE（既定 localhost:5291）・MBPS/RTT（回線を絞る）・HEADLESS。引数: tag [extra]
import { chromium } from "playwright"; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const R2 = "https://tiles.equaltiles.org/jtrial/world/";
const [tag, extra = ""] = process.argv.slice(2);
const base = process.env.BASE || "http://localhost:5291/unmap-equaltiles/";
const url = `${base}?stoplog&hud=0&tiles=${R2}base/&plus=${R2}places/&demtiles=${R2}dem/&bldtiles=${R2}buildings/&gsitiles=0&plateau=0&lod2=0${extra}#11/34.69/135.5/0/45`;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-c-")), { channel: "chrome", headless: !!process.env.HEADLESS, args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = ctx.pages()[0];
if (process.env.MBPS) { const c = await ctx.newCDPSession(page); await c.send("Network.enable"); await c.send("Network.emulateNetworkConditions", { offline: false, latency: +(process.env.RTT || 30), downloadThroughput: +process.env.MBPS * 125000, uploadThroughput: 20e6 }); }
await page.goto(url); await page.waitForFunction(() => !!(window.__map && window.__hpxvt), null, { timeout: 90000 }); await page.waitForTimeout(8000);
const cov = () => page.evaluate(async () => { const s = await window.__map.raster.stats(); const o = {}; for (const l of s?.layers || []) if (l.cov) { const n = l.cov[0] + l.cov[1] + l.cov[2]; o[l.id] = n ? [l.cov[1] / n, l.cov[2] / n] : null; } return o; });
const drags = [[-500, 0], [0, -300], [500, 150], [300, -250], [-400, 300], [-200, -200], [450, 0], [0, 350]];
const out = [];
for (const [dx, dy] of drags) {
  await page.mouse.move(720, 450); await page.mouse.down();
  for (let i = 1; i <= 20; i++) { await page.mouse.move(720 + dx * i / 20, 450 + dy * i / 20); await page.waitForTimeout(25); }
  await page.mouse.up();
  const t0 = Date.now(), tl = [];
  for (let i = 0; i < 40; i++) { tl.push([Date.now() - t0, await cov()]); await page.waitForTimeout(100); }
  // 穴（何も描けていない）＝全層の最大。祖先埋め＝粗い段で描けている
  const holeAt = tl.map(([t, o]) => [t, Math.max(0, ...Object.values(o).filter(Boolean).map(v => v[1])), Math.max(0, ...Object.values(o).filter(Boolean).map(v => v[0]))]);
  const clear = holeAt.find(([, h], i) => holeAt.slice(i).every(([, x]) => x === 0));
  const exact = holeAt.find(([, h, a], i) => holeAt.slice(i).every(([, x, y]) => x === 0 && y === 0));
  out.push({ d: [dx, dy], hole0: +holeAt[0][1].toFixed(2), anc0: +holeAt[0][2].toFixed(2), clear: clear ? clear[0] / 1000 : null, exact: exact ? exact[0] / 1000 : null });
  console.log(JSON.stringify(out.at(-1)));
}
const med = k => { const a = out.map(o => o[k] ?? 4).sort((a, b) => a - b); return a[a.length >> 1]; };
console.log(tag, "穴(止めた時・中央)", med("hole0"), "| 穴が消えるまで(中央)", med("clear"), "s | 全部細かく描けるまで(中央)", med("exact"), "s");
writeFileSync(`dragcov-${tag}.json`, JSON.stringify(out));
await ctx.close();
