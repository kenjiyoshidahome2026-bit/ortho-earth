// alpha.mjs in.png out.png : make the space background of a globe still transparent (keep the disc + atmosphere glow as alpha, drop stars)
import { chromium } from "playwright";
import fs from "node:fs";
const [src, out] = process.argv.slice(2);
const b = await chromium.launch({ channel: "chrome" }); const p = await b.newPage();
await p.goto("file:///tmp/");
const res = await p.evaluate(async url => {
  const img = new Image(); img.src = url; await img.decode();
  const W = img.width, H = img.height, c = new OffscreenCanvas(W, H), g = c.getContext("2d"); g.drawImage(img, 0, 0);
  const id = g.getImageData(0, 0, W, H), d = id.data;
  const lum = i => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  const run = (x0, y0, dx, dy) => { let x = x0, y = y0, n = 0; while (x >= 0 && y >= 0 && x < W && y < H) { if (lum((y * W + x) * 4) > 40) { if (++n > 20) return dx ? x - dx * 20 : y - dy * 20; } else n = 0; x += dx; y += dy; } return -1; };
  const L = run(0, H >> 1, 1, 0), R = run(W - 1, H >> 1, -1, 0), T = run(W >> 1, 0, 0, 1), B = run(W >> 1, H - 1, 0, -1);
  const cx = (L + R) / 2, cy = (T + B) / 2;
  // radial median colour (1 px bins)
  const NB = Math.ceil(Math.hypot(W, H) / 2) + 2, bins = Array.from({ length: NB }, () => [[], [], [], []]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const r = Math.round(Math.hypot(x + .5 - cx, y + .5 - cy)), i = (y * W + x) * 4, bb = bins[r]; if (bb[3].length < 4000) { bb[0].push(d[i]); bb[1].push(d[i + 1]); bb[2].push(d[i + 2]); bb[3].push(lum(i)); } }
  const med = bins.map(bb => bb.map(v => { if (!v.length) return 0; const s = v.slice().sort((a, b) => a - b); return s[s.length >> 1]; }));
  // disc edge = first radius (from centre outwards, past 0.8·half-width) where the median luminance jumps up (the limb ring)
  const half = (R - L) / 2;
  let peak = 0, rPeak = 0; for (let r = Math.round(half * 0.85); r < half * 1.1; r++) if (med[r][3] > peak) { peak = med[r][3]; rPeak = r; }
  let rDisc = rPeak; while (rDisc > 0 && med[rDisc - 1][3] > med[rPeak][3] * 0.35) rDisc--;   // inner foot of the ring
  const bg = med[Math.min(NB - 1, Math.round(half * 1.25))], bgL = bg[3];
  let rOut = rPeak; while (rOut < NB - 1 && med[rOut][3] > bgL + 1.5) rOut++;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, rf = Math.hypot(x + .5 - cx, y + .5 - cy), r = Math.round(rf);
    if (rf <= rDisc) continue;                          // globe: as is
    if (r > rOut + 2) { d[i + 3] = 0; continue; }       // space
    let C = [d[i], d[i + 1], d[i + 2]], l = lum(i);
    const m = med[Math.min(NB - 1, r)];
    if (l > m[3] * 1.25 + 6) { C = m.slice(0, 3); l = m[3]; }   // a star in the glow band
    const a = Math.max(0, Math.min(1, (l - bgL) / Math.max(1, peak - bgL)));
    if (a <= 0.004) { d[i + 3] = 0; continue; }
    for (let k = 0; k < 3; k++) d[i + k] = Math.max(0, Math.min(255, Math.round((C[k] - (1 - a) * bg[k]) / a)));
    d[i + 3] = Math.round(a * 255);
  }
  g.putImageData(id, 0, 0);
  const blob = await c.convertToBlob({ type: "image/png" });
  const buf = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode(...buf.subarray(k, k + 0x8000));
  return { cx, cy, rDisc, rPeak, rOut, peak, bgL, png: btoa(s) };
}, "data:image/png;base64," + fs.readFileSync(src).toString("base64"));
fs.writeFileSync(out, Buffer.from(res.png, "base64")); delete res.png; console.log(res);
await b.close();
