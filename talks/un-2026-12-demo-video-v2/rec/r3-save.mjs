// r3-save: Nairobi → Data card → Choose cells on map → 3×3 → estimate → Save (progress, time-lapse ×4) → auto reload
// "Cells saved" card → [cut] reload offline (&online=0) → saved cells drawing → zoom in → search "Nairobi" → fly → hold.
// Persistent profile (OPFS must survive the reload), started empty. Recorded on a virtual clock (lib.mjs VirtualRec).
// usage: node r3-save.mjs [test]      (test = stop at the estimate, before saving)
import path from "node:path";
import fs from "node:fs";
import { launch, VirtualRec, encode, stills, sleep, BASE, ROOT, OUT, FRAMES } from "./lib.mjs";
const test = process.argv[2] === "test";
const LAPSE = +(process.env.LAPSE || 4);   // the save (~2.5 min on a fast line) plays this many times faster
const PROFILE = path.join(ROOT, "profile-r3");
fs.rmSync(PROFILE, { recursive: true, force: true });
const { ctx, p, close } = await launch({ profile: PROFILE, virtual: true });
const t0 = Date.now(), T = () => ((Date.now() - t0) / 1000).toFixed(1);
await p.goto(`${BASE}#2/10/20`, { waitUntil: "load" }); await p.bringToFront();
await sleep(12000);
// warm the Nairobi tiles (not recorded)
await p.evaluate(() => window.__map.jumpTo({ center: [36.82, -1.29], zoom: 6 })); await sleep(6000);
await p.evaluate(() => window.__map.jumpTo({ center: [20, 10], zoom: 2 })); await sleep(5000);

const r = new VirtualRec(ctx, p, test ? "r3-test" : "r3");
await r.start();
await r.wait(1.2);
// to Nairobi z6: a 4.5 s camera move (the app's own flyTo covers this in under 1 s)
await r.cam({ center: [20, 10], zoom: 2 }, { center: [36.82, -1.29], zoom: 6 }, 4.5, "io");
await r.wait(2);
// Data card
await r.move(400, 300, 0.6); await r.wait(0.3);
await r.clickSel("#data-btn", { sec: 0.9, pause: 0.4 });
await r.wait(1.8);
await r.clickSel("#status button.choose", { sec: 0.9, pause: 0.5 });
console.log(T(), "picker opening");
await r.wait(5);
// expand settings, (re)pick 3×3 at Nairobi
await r.clickSel(".ap-min", { sec: 0.9, pause: 0.4 });
await r.wait(1.2);
await r.clickSel('.ap-sheet button[data-n="3"]', { sec: 0.8, pause: 0.4 });
if (!await r.until(() => !document.querySelector(".ap-save")?.disabled, 30)) console.log("!! no estimate after 30 s");
console.log(T(), "estimate:", await p.evaluate(() => document.querySelector(".ap-est")?.innerText.replace(/\n/g, " | ")));
await r.move(1300, 700, 0.9);
await r.wait(3.2);   // show the estimate ~3 s
if (!test) {
  // Save: the app reloads itself when done. Step frames (time-lapse) until the new document has loaded.
  let reloaded = false; p.once("load", () => { reloaded = true; });
  await r.clickSel(".ap-save", { sec: 0.9, pause: 0.4 });
  console.log(T(), "saving");
  let last = "";
  await r.lapse(LAPSE, async () => {
    while (!reloaded) {
      try { await r.frame(); } catch { await sleep(200); continue; }   // the document is going away
      if (r.n % 150 === 0) { const m = await p.evaluate(() => document.querySelector(".ap-msg")?.textContent).catch(() => ""); if (m !== last) console.log(T(), m); last = m; }
    }
  });
  console.log(T(), "reloaded after save");
  await sleep(500);
  await r.reattach();
  await r.wait(9);   // the "Cells saved" card
  // reload the same profile offline
  console.log(T(), "files:", await p.evaluate(async () => { const d = await navigator.storage.getDirectory(); let n = 0; const walk = async h => { for await (const [, c] of h) { if (c.kind === "directory") await walk(c); else n++; } }; await walk(d); return n; }));
  await p.goto(`${BASE}&online=0#8/-1.2900/36.8200`, { waitUntil: "load" });
  await r.reattach();
  await r.wait(8);   // saved cells drawing (offline)
  await r.cam({ center: [36.82, -1.29], zoom: 8 }, { center: [37.25, -0.55], zoom: 10.3 }, 6, "sine");
  await r.wait(2.5);
  // search "Nairobi"
  await r.clickSel("#place-search input", { sec: 0.9, pause: 0.3 });
  await r.type("Nairobi", 0.14);
  await r.wait(1.3);
  console.log(T(), "hits:", await p.evaluate(() => document.querySelector("#place-search .hits")?.innerText.replace(/\n/g, " | ")));
  const hit = p.locator("#place-search .hits button").first();
  if (await hit.count()) { const b = await hit.boundingBox(); await r.click(b.x + 60, b.y + b.height / 2, { sec: 0.7, pause: 0.4 }); }
  else console.log("!! no search hits");
  await r.move(1500, 850, 0.9);
  await r.wait(4);   // the search fly lands
  // still offline: dive into central Nairobi and tilt, to show how much detail the saved cells hold
  const here = await p.evaluate(() => { const m = window.__map, c = m.getCenter(); return { center: [c.lng ?? c[0], c.lat ?? c[1]], zoom: m.getZoom(), pitch: m.getPitch?.() ?? 0, bearing: m.getBearing?.() ?? 0 }; });
  console.log(T(), "after search:", JSON.stringify(here));
  const CBD = [36.8219, -1.2864];
  const deep = { center: CBD, zoom: +(process.env.DEEPZ || 16.3), pitch: 62, bearing: 25 };
  await r.cam(here, deep, 9, "io");
  await r.cam(deep, { ...deep, bearing: 70, zoom: deep.zoom + 0.3 }, 7, "sine");   // slow orbit
  await r.wait(1.5);
}
const n = await r.finish();
await close();
console.log("r3", n, "frames", (n / 30).toFixed(1), "s");
if (test) encode(r.dir, path.join(OUT, "check", "r3-test.mp4"), 28);
else { encode(r.dir, path.join(OUT, "r3-save.mp4")); stills(r.dir, path.join(OUT, "r3-save"), [0.1, 0.3, 0.9]); }
