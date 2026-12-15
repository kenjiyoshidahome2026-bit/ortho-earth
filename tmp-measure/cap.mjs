import { chromium } from "playwright"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-c-")), { channel: "chrome", args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 1728, height: 1000 }, deviceScaleFactor: 2 });
const page = ctx.pages()[0]; const errs = []; page.on("pageerror", e => errs.push(e.message));
await page.goto(process.argv[2]); await page.waitForFunction(() => !!window.__map, null, { timeout: 90000 }); await page.waitForTimeout(8000);
const r = await page.evaluate(async () => { const m = window.__map; const t = []; let last = performance.now(); for (let i = 0; i < 90; i++) { m.jumpTo({ bearing: i * 2 }); await new Promise(r => requestAnimationFrame(r)); const n = performance.now(); t.push(n - last); last = n; } t.sort((a, b) => a - b); return { dpr: m.getPixelRatio?.(), med: t[45].toFixed(1), p90: t[81].toFixed(1) }; });
await page.screenshot({ path: process.argv[3], scale: "css" }); console.log(JSON.stringify(r), "errs", errs.length); await ctx.close();
