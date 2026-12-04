// globe-still: the zoomed-out realistic EqualTiles globe as a square still (assets/eqt-globe-1800.png).
// The realistic globe only shows below z2, where the disc is ~125 CSS px: render a small viewport at a high device
// scale factor (and the app's ?dpr= to match) so the output is SIZE px with the disc filling it.
// usage: node globe-still.mjs [out.png]      env: SIZE=1800 Z=1.7 VW=224 LAT=10 LON=20 TIME=2026-12-04T10:30:00Z
import { chromium } from "playwright";
import path from "node:path";
import { ROOT } from "./lib.mjs";
const SIZE = +(process.env.SIZE || 1800), Z = +(process.env.Z || 1.7), VW = +(process.env.VW || 224), LAT = +(process.env.LAT || 10), LON = +(process.env.LON || 20);
const TIME = process.env.TIME || "2026-12-04T10:30:00Z";   // sun over lon ~20 E (daylight on Africa/Europe)
const out = process.argv[2] || path.join(ROOT, "out", "eqt-globe.png"), dsf = SIZE / VW;
const URL = `https://www.ortho-earth.com/unmap-equaltiles/?lang=en&status=0&debug=1&dpr=${dsf.toFixed(3)}#${Z}/${LAT}/${LON}`;
const b = await chromium.launch({ channel: "chrome", headless: false, args: ["--window-size=800,800"] });
const ctx = await b.newContext({ viewport: { width: VW, height: VW }, deviceScaleFactor: dsf });
await ctx.clock.install({ time: new Date(TIME) });
const p = await ctx.newPage();
await p.goto(URL, { waitUntil: "load" });
await p.waitForTimeout(8000);
await p.evaluate(([lon, lat, z]) => window.__map.jumpTo({ center: [lon, lat], zoom: z, pitch: 0, bearing: 0 }), [LON, LAT, Z]);
await p.addStyleTag({ content: "*{visibility:hidden!important;cursor:none!important} canvas{visibility:visible!important} canvas.labels,canvas.labelsgpu,canvas#labels,canvas#labelsgpu{visibility:hidden!important}" });
const t0 = Date.now(); let ok = 0;
while (Date.now() - t0 < 60000) { if (await p.evaluate(() => window.__map.areTilesLoaded())) { if (++ok >= 5) break; } else ok = 0; await p.waitForTimeout(500); }
await p.waitForTimeout(4000);
await p.screenshot({ path: out });
console.log(out, `${SIZE}x${SIZE}`);
await b.close();
