// r1-equal: globe → Equal Earth morph → pan → zoom into East Africa and back out to the whole world →
// statistics: Choropleth "Human Development Index" (UNDP) + hover 3 countries, then "Population" (UN) with its legend → none →
// back to the globe → rotate to the Pacific → right-click "Equal Earth centered here" → hold 3 s → back to the globe.
// Recorded on a virtual clock (lib.mjs VirtualRec): exact 30 fps, smooth regardless of machine speed.
// usage: node r1-equal.mjs [test]      (test = stop after the statistics part, lower quality, out/check/)
import path from "node:path";
import { launch, VirtualRec, encode, stills, sleep, BASE, OUT, FRAMES, W, H, boxCenter, camNow } from "./lib.mjs";
const test = process.argv[2] === "test";
const { ctx, p, close } = await launch({ virtual: true });
await p.goto(`${BASE}#2/12/50`, { waitUntil: "load" }); await p.bringToFront();   // opened at the rotation end point: the flat map first draws at the page's initial view
await p.addStyleTag({ content: "#save-here{display:none!important}" });
await sleep(12000);
// ── warm-up (not recorded): Equal Earth code + base map, the statistics data, the Pacific view ──
await p.mouse.move(960, 540); await sleep(300);
await p.click("#equal"); await sleep(7000);
await p.click("#choro-btn"); await sleep(800);
for (const id of ["hdi", "population", "none"]) { await p.click(`#choro-row button[data-choro="${id}"]`); await sleep(2500); }
await p.click("#choro-btn"); await sleep(500);
await p.click(".eq-globe"); await sleep(6000);
await p.evaluate(() => window.__map.jumpTo({ center: [170, 5], zoom: 2 })); await sleep(5000);
await p.evaluate(() => window.__map.jumpTo({ center: [20, 10], zoom: 2, pitch: 0, bearing: 0 }));
await p.mouse.move(1500, 900); await sleep(6000);   // let the gadget column fade out again

// Equal Earth: lon/lat → screen px from the readout (#pos: Lon | Lat | z | Meridian); the map is centred on the meridian.
// Uses the pointer's own Lat readout to place the vertical centre (0 at the whole-world zoom).
const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796, M = Math.sqrt(3) / 2, D2R = Math.PI / 180;
const pl = lat => Math.asin(M * Math.sin(lat * D2R));
const yOf = lat => { const l = pl(lat), l2 = l * l, l6 = l2 * l2 * l2; return l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2)); };
const kOf = lat => { const l = pl(lat), l2 = l * l, l6 = l2 * l2 * l2; return Math.cos(l) / (M * (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2))); };
const deg = s => { const m = /(-?[\d.]+)\s*°?\s*([NSEW])?/.exec(s || ""); if (!m) return NaN; return +m[1] * (/[SW]/.test(m[2] || "") ? -1 : 1); };
async function eeProjector(r) {
  const td = (await p.evaluate(() => [...document.querySelectorAll("#pos tbody td")].map(t => t.textContent.trim()))).slice(-4);   // the globe has its own #pos: Equal Earth's is the last
  const z = +td[2], lon0 = deg(td[3]), plat = deg(td[1]);
  if (!Number.isFinite(z) || !Number.isFinite(lon0)) throw new Error("no Equal Earth readout: " + JSON.stringify(td));
  const s = 256 * 2 ** z / (2 * Math.PI);
  const yc = Number.isFinite(plat) ? yOf(plat) + (r.my - H / 2) / s : 0;
  console.log(`  EE view: z ${z} meridian ${lon0} (centre y ${yc.toFixed(3)})`);
  return (lon, lat) => { const d = ((lon - lon0 + 540) % 360) - 180; return [W / 2 + d * D2R * kOf(lat) * s, H / 2 - (yOf(lat) - yc) * s]; };
}

const r = new VirtualRec(ctx, p, test ? "r1-test" : "r1");
await r.start();
await r.wait(1.2);
// 1) slow rotation, 6 s
await r.cam({ center: [20, 10], zoom: 2 }, { center: [50, 12], zoom: 2 }, 6, "sine");
await p.evaluate(() => history.replaceState(null, "", location.pathname + location.search + "#2/12/50"));   // keep the URL view in step (the flat map starts from it)
await r.wait(0.5);
// 2) Equal Earth gadget (the column shows on pointer move)
await r.move(900, 500, 0.4);
const [ex, ey] = await boxCenter(p, "#equal");
await r.move(ex, ey, 1.1); await r.wait(0.9);   // tooltip shows
await r.click(null, null, { pause: 0.05 });
// morph globe → flat. Keep the pointer moving over the map: the flat map re-centres on the globe's longitude at its first pointer move
await r.wait(0.3); await r.move(1250, 560, 2.5);
await r.frames(3.5, (u, t) => r.moveRaw(1250 + (Math.round(t * 25) % 2), 560));
// 3) pan, then zoom into East Africa and back out to the whole world
await r.drag(1250, 560, 850, 560, 3.8);
await r.wait(0.5);
const ZX = +(process.env.ZX || 490), ZY = +(process.env.ZY || 610);   // East Africa after the pan
await r.move(ZX, ZY, 0.8); await r.wait(0.2);
await r.wheel(-450, 2.6);
await r.wait(1.0);
await r.move(W / 2, H / 2 + 40, 0.8);   // zoom out around the screen centre: the world comes back centred near Africa / Indian Ocean
await r.wheel(600, 2.6);   // past the whole-world zoom (it stops there)
await r.wait(1.0);
// 4) statistics on Equal Earth: HDI + hover 3 countries, then Population with its legend, then none
const proj = await eeProjector(r);
await r.clickSel("#choro-btn", { sec: 1.0, pause: 0.3 });
await r.wait(0.8);
await r.clickSel('#choro-row button[data-choro="hdi"]', { sec: 0.9, pause: 0.3 });
await r.wait(1.2);
await r.clickSel("#choro-btn", { sec: 0.8, pause: 0.2 });   // close the list: the map and the legend stay
await r.wait(0.4);
const stops = [[8.5, 17.5], [9.5, 61.5], [78.5, 22.5]].map(([lon, lat]) => proj(lon, lat));   // Niger (lowest HDI band), Norway (highest), India
for (const [x, y] of stops) { await r.path([[x, y]], 1.0); await r.wait(1.0); }
if (test) console.log("  tooltip:", await p.evaluate(() => [...document.querySelectorAll("#tip")].map(t => t.innerText).join(" / ")));
await r.clickSel("#choro-btn", { sec: 1.0, pause: 0.3 });
await r.wait(0.5);
await r.clickSel('#choro-row button[data-choro="population"]', { sec: 0.9, pause: 0.3 });
await r.wait(0.6);
await r.clickSel("#choro-btn", { sec: 0.7, pause: 0.2 });
await r.move(1500, 860, 0.9);
await r.wait(4.0);   // Population + legend
await r.clickSel("#choro-btn", { sec: 1.0, pause: 0.3 });
await r.wait(0.4);
await r.clickSel('#choro-row button[data-choro="none"]', { sec: 0.9, pause: 0.3 });
await r.wait(0.5);
await r.clickSel("#choro-btn", { sec: 0.7, pause: 0.2 });
await r.wait(0.6);
if (!test) {
  // 5) close: back to the globe
  await r.clickSel(".eq-globe", { sec: 0.9, pause: 0.4 });
  await r.wait(4);   // fold back
  await r.move(1400, 820, 0.8);
  // 6) rotate to the Pacific
  const c0 = await camNow(p);
  console.log("  after fold", JSON.stringify(c0));
  await r.cam(c0, { center: [170, 5], zoom: 2 }, 5, "io");
  await r.wait(0.6);
  // 7) right-click the globe → "Equal Earth centered here" → hold 3 s → back
  await r.move(975, 545, 0.9); await r.wait(0.3);
  await r.press("right");
  await r.wait(1.3);
  const bb = await p.getByText("Equal Earth centered here", { exact: true }).first().boundingBox();
  if (!bb) console.log("!! context menu item not found");
  else await r.click(bb.x + Math.min(60, bb.width / 2), bb.y + bb.height / 2, { sec: 0.6, pause: 0.35 });
  await r.wait(4);   // morph
  await r.move(1500, 850, 0.9);
  await r.wait(3);   // hold 3 s
  await r.clickSel(".eq-globe", { sec: 1.0, pause: 0.4 });
  await r.wait(4.5);
  await r.move(1600, 900, 0.6);
  await r.wait(1.2);
}
const n = await r.finish();
await close();
console.log("r1", n, "frames", (n / 30).toFixed(1), "s");
if (test) encode(r.dir, path.join(OUT, "check", "r1-test.mp4"), 28);
else { encode(r.dir, path.join(OUT, "r1-equal.mp4")); stills(r.dir, path.join(OUT, "r1-equal"), [0.25, 0.5, 0.62]); }
