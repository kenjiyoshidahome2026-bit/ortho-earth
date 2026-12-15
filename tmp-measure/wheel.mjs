import { chromium } from "playwright"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-wh-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
const page = ctx.pages()[0];
await page.goto(process.argv[2]); await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 }); await page.waitForTimeout(5000);
const at = () => page.evaluate(() => { const m = window.__map; const p = m.unproject([300, 250]); return [+(p.lng ?? p[0]).toFixed(4), +(p.lat ?? p[1]).toFixed(4), +m.getZoom().toFixed(2), m.getPixelRatio?.()]; });
await page.setViewportSize({ width: 900, height: 600 }); await page.waitForTimeout(1500); await page.setViewportSize({ width: 1728, height: 1000 }); await page.waitForTimeout(2000);
const a = await at(); await page.mouse.move(300, 250); for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -200); await page.waitForTimeout(120); } await page.waitForTimeout(1500); const b = await at();
console.log(JSON.stringify({ before: a, after: b })); await ctx.close();
