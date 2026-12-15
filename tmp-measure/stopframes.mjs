// 止まった後のコマを 0.1 秒ごとに保存（回線を絞れる MBPS/RTT）
import { chromium } from "playwright";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const R2 = "https://tiles.equaltiles.org/jtrial/world/";
const [v, tag, extra = ""] = [JSON.parse(process.argv[2]), process.argv[3], process.argv[4]];
const url = `http://localhost:5291/unmap-equaltiles/?stoplog&hud=0&tiles=${R2}base/&plus=${R2}places/&demtiles=${R2}dem/&bldtiles=${R2}buildings/&gsitiles=0&plateau=0&lod2=0${extra}#7/35.5/138.5/0/30t`;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "eqt-s-")), { channel: "chrome", headless: false, args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu", "--no-first-run"], viewport: { width: 1440, height: 900 } });
const page = ctx.pages()[0];
if (process.env.MBPS) { const c = await ctx.newCDPSession(page); await c.send("Network.enable"); await c.send("Network.emulateNetworkConditions", { offline: false, latency: +(process.env.RTT || 30), downloadThroughput: +process.env.MBPS * 125000, uploadThroughput: 625000 }); }
await page.goto(url); await page.waitForFunction(() => !!(window.__map && window.__hpxvt), null, { timeout: 90000 }); await page.waitForTimeout(10000);
mkdirSync(`sf-${tag}`, { recursive: true });
await page.evaluate(v => window.__map.easeTo({ center: [v[0], v[1]], zoom: v[2], pitch: v[3], bearing: 0, duration: 1500 }), v);
await page.waitForTimeout(1500);
const t0 = Date.now();
for (let i = 0; i < +(process.env.NF || 30); i++) { const b = await page.screenshot({ type: "jpeg", quality: 60 }); writeFileSync(`sf-${tag}/${String(Date.now() - t0).padStart(5, "0")}.jpg`, b); await page.waitForTimeout(100); }
await ctx.close();
