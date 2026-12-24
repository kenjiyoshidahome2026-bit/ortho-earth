import { chromium } from "playwright"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import sharp from "sharp";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-m-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
const page = ctx.pages()[0];
await page.goto(process.argv[2] + "#7.5/46.02/7.75/0t/0r"); await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 }); await page.waitForTimeout(6000);
const patch = async () => { const b = await page.screenshot({ clip: { x: 560, y: 360, width: 80, height: 80 } }); const s = await sharp(b).stats(); return s.channels.slice(0, 3).map(c => c.mean.toFixed(0)).join(","); };
for (const z of (process.env.ZS || "7.5,8,8.5,9,9.5,10,10.5,11,11.5,12").split(",").map(Number)) {
  await page.evaluate(z => window.__map.jumpTo({ zoom: z }), z);
  const quick = []; for (let i = 0; i < 4; i++) { await page.waitForTimeout(150); quick.push(await patch()); }
  await page.waitForTimeout(3500); const settled = await patch();
  console.log(z.toFixed(1), "settled", settled, "early", quick.join(" "));
}
await ctx.close();
