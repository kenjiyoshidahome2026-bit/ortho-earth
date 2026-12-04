// Shared recorder helpers for the demo v2 clips (UN 2026-12 demo video).
//
// Two ways to take a shot, both deterministic (every output frame is one captured screenshot, so the clip is smooth
// whatever the machine or the capture speed):
//   • stepRecord  — camera-only shots (r2, r4): the camera pose is a function of time, set with jumpTo per frame.
//   • VirtualRec  — interactive shots (r1, r3): the page runs on a fake clock (Playwright clock: Date, performance.now,
//                   setTimeout, requestAnimationFrame). Each output frame advances the page clock by exactly 1/FPS s,
//                   then takes a screenshot. Pointer / wheel / keyboard input is scheduled per frame. CSS transitions
//                   follow the same pace through the DevTools animation playback rate (see RATE).
// Network and workers run in real time; with RATE < 1 the page sees the network as faster than real, never slower.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

export const FPS = +(process.env.FPS || 30), W = 1920, H = 1080;
export const ROOT = path.dirname(new URL(import.meta.url).pathname);
export const OUT = path.join(ROOT, "out");            // finished clips
export const FRAMES = path.join(ROOT, "frames");      // per-shot frame folders (jpg, kept so a clip can be re-encoded)
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const BASE = process.env.BASE || "https://www.ortho-earth.com/unmap-equaltiles/?lang=en&names=en&status=0&debug=1";
// real ms per output frame = (1000 / FPS) / RATE. 0.25 → 133 ms at 30 fps (a 60 s clip records in ~4-5 min).
// Raise it on a fast machine if frames come in under that budget (the log prints the real ms per frame).
export const RATE = +(process.env.RATE || 0.25);
const clamp01 = x => Math.max(0, Math.min(1, x));
export const easeIO = t => (t = clamp01(t), t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t+2, 3)/2);
export const easeSine = t => (t = clamp01(t), -(Math.cos(Math.PI*t) - 1)/2);
export const lerp = (a, b, t) => a + (b - a) * t;
export const angLerp = (a, b, t) => { const d = ((b - a + 540) % 360) - 180; return a + d * t; };
const EASE = { io: easeIO, sine: easeSine, lin: t => clamp01(t) };

// cursor overlay (screenshots do not show the OS cursor) + yellow ring on click
export const CURSOR_JS = `(() => {
  const mk = () => {
    if (document.getElementById("__cur")) return;
    const c = document.createElement("div"); c.id = "__cur";
    c.style.cssText = "position:fixed;left:0;top:0;width:28px;height:28px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);will-change:transform";
    c.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M3 2l15 9.5-6.6 1.3L15 20l-2.6 1.2-3.6-7.2L3 18z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    document.documentElement.append(c);
    const r = document.createElement("div"); r.id = "__ripple";
    r.style.cssText = "position:fixed;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:3px solid rgba(255,200,40,.95);z-index:2147483646;pointer-events:none;opacity:0;transition:opacity .45s, transform .45s";
    document.documentElement.append(r);
    const mv = e => { c.style.transform = "translate(" + (e.clientX - 3) + "px," + (e.clientY - 2) + "px)"; };
    addEventListener("pointermove", mv, true); addEventListener("mousemove", mv, true);
    addEventListener("pointerdown", e => { mv(e); r.style.transition = "none"; r.style.left = e.clientX + "px"; r.style.top = e.clientY + "px"; r.style.opacity = "1"; r.style.transform = "scale(.4)";
      requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transition = "opacity .5s, transform .5s"; r.style.opacity = "0"; r.style.transform = "scale(1.3)"; })); }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", mk); else mk();
})();`;

// virtual: install the fake clock (it keeps running in real time until VirtualRec.start pauses it)
export async function launch({ profile, cursor = true, virtual = false } = {}) {
  const args = [`--window-size=${W},${H + 120}`, "--window-position=0,0", "--force-device-scale-factor=1"];
  const opt = { viewport: { width: W, height: H }, deviceScaleFactor: 1 };
  let browser = null, ctx;
  if (profile) ctx = await chromium.launchPersistentContext(profile, { channel: "chrome", headless: false, args, ...opt });
  else { browser = await chromium.launch({ channel: "chrome", headless: false, args }); ctx = await browser.newContext(opt); }
  if (cursor) await ctx.addInitScript(CURSOR_JS);
  if (virtual) await ctx.clock.install();
  const p = ctx.pages()[0] ?? await ctx.newPage();
  p.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) console.log("  [console]", m.text().slice(0, 200)); });
  return { browser, ctx, p, close: () => (browser ? browser.close() : ctx.close()) };
}

// ── interactive shots on a virtual clock ──
// const r = new VirtualRec(ctx, p, "r1"); await r.start(); await r.wait(1.2); await r.move(x, y, 1.1); await r.click(); …; await r.finish();
// All durations are in seconds of clip time.
export class VirtualRec {
  constructor(ctx, p, id) {
    this.ctx = ctx; this.p = p; this.id = id; this.dir = path.join(FRAMES, id);
    this.n = 0; this.mx = W / 2; this.my = H / 2; this.down = false; this.slowFrames = 0; this.realMs = 0;
  }
  get t() { return this.n / FPS; }   // clip time (s)
  async start({ fresh = true } = {}) {
    if (fresh) { fs.rmSync(this.dir, { recursive: true, force: true }); fs.mkdirSync(this.dir, { recursive: true }); }
    this.cdp = await this.ctx.newCDPSession(this.p);
    await this.cdp.send("Animation.enable");
    await this.setRate(1);
    await this.pause();
  }
  // pause the page clock a moment ahead of its current time (pauseAt cannot go back, and the clock keeps moving meanwhile)
  async pause() {
    for (let ahead = 100; ; ahead *= 4) {
      try { await this.p.clock.pauseAt(await this.p.evaluate(() => Date.now()) + ahead); return; }
      catch (e) { if (ahead > 20000 || !/past/.test(e.message)) throw e; }
    }
  }
  async setRate(k) { this.k = k; await this.cdp.send("Animation.setPlaybackRate", { playbackRate: RATE * k }); }
  // one output frame: input for this frame → page clock += k/FPS → screenshot → pace to the real-time budget
  async frame(input) {
    const t0 = Date.now(), dt = 1000 / FPS;
    if (input) await input(this.t);
    await this.p.clock.runFor(dt * this.k);
    const { data } = await this.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 92 });
    fs.writeFileSync(path.join(this.dir, String(++this.n).padStart(5, "0") + ".jpg"), Buffer.from(data, "base64"));
    const spent = Date.now() - t0, budget = dt / RATE; this.realMs += spent;   // same real time per frame; the page (JS and CSS) advances dt·k in it
    if (spent > budget * 1.15) this.slowFrames++; else await sleep(budget - spent);
    if (this.n % (FPS * 5) === 0) console.log(`  ${this.id} ${this.t.toFixed(1)} s (${(this.realMs / this.n) | 0} ms/frame real, ${this.slowFrames} over budget)`);
  }
  async frames(sec, input) { const n = Math.round(sec * FPS); for (let i = 0; i < n; i++) await this.frame(input ? t => input(i / Math.max(1, n - 1), t) : null); }
  wait(sec) { return this.frames(sec); }
  // time-lapse: each output frame advances the page clock k/FPS (CSS follows) — for long waits (download progress)
  async lapse(k, fn) { const k0 = this.k; await this.setRate(k); try { await fn(); } finally { await this.setRate(k0); } }
  // step frames until pred() is true in the page (or maxSec of clip time); returns true when it became true
  async until(pred, maxSec = 60, arg) {
    for (let i = 0; i < maxSec * FPS; i++) { if (await this.p.evaluate(pred, arg).catch(() => false)) return true; await this.frame(); }
    return false;
  }
  async moveRaw(x, y) { this.mx = x; this.my = y; await this.p.mouse.move(x, y); }
  move(x, y, sec = 0.7, ease = "sine") {
    const x0 = this.mx, y0 = this.my, E = EASE[ease];
    return this.frames(sec, u => this.moveRaw(lerp(x0, x, E(u)), lerp(y0, y, E(u))));
  }
  // a path through points [[x,y], …] (Catmull-Rom), eased over sec — for slow hovering
  path(pts, sec, ease = "sine") {
    const P = [[this.mx, this.my], ...pts], E = EASE[ease], segs = P.length - 1;
    const at = (i, k) => P[Math.max(0, Math.min(P.length - 1, i))][k];
    const cr = (i, s, k) => { const p0 = at(i - 1, k), p1 = at(i, k), p2 = at(i + 1, k), p3 = at(i + 2, k), s2 = s * s, s3 = s2 * s;
      return 0.5 * (2 * p1 + (-p0 + p2) * s + (2 * p0 - 5 * p1 + 4 * p2 - p3) * s2 + (-p0 + 3 * p1 - 3 * p2 + p3) * s3); };
    return this.frames(sec, u => { const v = E(u) * segs, i = Math.min(segs - 1, Math.floor(v)), s = v - i; return this.moveRaw(cr(i, s, 0), cr(i, s, 1)); });
  }
  async press(button = "left") { await this.frame(() => this.p.mouse.down({ button })); await this.frame(); await this.frame(() => this.p.mouse.up({ button })); }
  async click(x, y, { sec = 0.7, pause = 0.25, button = "left" } = {}) { if (x != null) await this.move(x, y, sec); await this.wait(pause); await this.press(button); }
  async clickSel(sel, opts) { const [x, y] = await boxCenter(this.p, sel); await this.click(x, y, opts); }
  async drag(x0, y0, x1, y1, sec) {
    await this.move(x0, y0, 0.5); await this.wait(0.15);
    await this.frame(() => this.p.mouse.down()); await this.wait(0.08);
    await this.frames(sec, u => this.moveRaw(lerp(x0, x1, easeSine(u)), lerp(y0, y1, easeSine(u))));
    await this.wait(0.12); await this.frame(() => this.p.mouse.up());
  }
  // wheel: pxPerSec of deltaY spread over the frames (negative = zoom in)
  wheel(pxPerSec, sec) { const dy = pxPerSec / FPS; return this.frames(sec, () => this.p.mouse.wheel(0, dy)); }
  // type text, one character every perChar seconds
  async type(text, perChar = 0.14) { for (const ch of text) { await this.frame(() => this.p.keyboard.type(ch)); await this.wait(Math.max(0, perChar - 1 / FPS)); } }
  // camera animation, one jumpTo per frame (from/to: { center, zoom, pitch, bearing })
  cam(from, to, sec, ease = "io") {
    const E = EASE[ease];
    return this.frames(sec, u => { const e = E(u); return this.p.evaluate(c => window.__map.jumpTo(c), {
      center: [angLerp(from.center[0], to.center[0], e), lerp(from.center[1], to.center[1], e)], zoom: lerp(from.zoom, to.zoom, e),
      pitch: lerp(from.pitch ?? 0, to.pitch ?? 0, e), bearing: angLerp(from.bearing ?? 0, to.bearing ?? 0, e) }); });
  }
  // the page navigated (reload / goto): attach to the new document and pause its clock again
  async reattach() { await this.cdp.detach().catch(() => {}); await this.start({ fresh: false }); }
  async finish() {
    await this.cdp.detach().catch(() => {});
    console.log(`  ${this.id}: ${this.n} frames (${this.t.toFixed(1)} s), ${(this.realMs / Math.max(1, this.n)) | 0} ms/frame real, ${this.slowFrames} frames over the ${((1000 / FPS) / RATE) | 0} ms budget`);
    return this.n;
  }
}

// ── camera-only shots (frame-stepped) ──
async function waitFrames(p, n = 2) { await p.evaluate(n => new Promise(r => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n); }
export async function stepRecord(p, ctx, outDir, { dur, pose, waitMs = 30, holdAt = [], settleFrames = 2, waitLoaded = 0 }) {
  fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
  const cdp = await ctx.newCDPSession(p);
  const frames = Math.round(dur * FPS), t0 = Date.now();
  let slow = 0;
  const holds = new Map(holdAt.map(([t, ms]) => [Math.round(t * FPS), ms]));
  for (let i = 0; i < frames; i++) {
    await p.evaluate(c => window.__map.jumpTo(c), pose(i / FPS));
    await waitFrames(p, settleFrames);
    if (holds.has(i)) await sleep(holds.get(i)); else if (waitMs) await sleep(waitMs);
    const wl = typeof waitLoaded === "function" ? waitLoaded(i / FPS) : waitLoaded;
    if (wl) { const tw = Date.now(); let ok = 0; while (Date.now() - tw < wl) { if (await p.evaluate(() => window.__map.areTilesLoaded())) { if (++ok >= 2) break; } else ok = 0; await sleep(30); } if (Date.now() - tw >= wl) slow++; await waitFrames(p, 2); }
    const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 92 });
    fs.writeFileSync(path.join(outDir, String(i + 1).padStart(5, "0") + ".jpg"), Buffer.from(data, "base64"));
    if (i % 150 === 0) console.log(`  frame ${i}/${frames} (${((Date.now() - t0) / 1000) | 0} s)`);
  }
  console.log(`  ${slow} frames hit the load cap; ${frames} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return frames;
}

// frames dir → H.264 mp4 (yuv420p, faststart)
export function encode(frameDir, out, crf = 20) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(ffmpegPath, ["-loglevel", "error", "-y", "-framerate", String(FPS), "-i", path.join(frameDir, "%05d.jpg"),
    "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], { stdio: "inherit" });
  const mb = fs.statSync(out).size / 1e6; console.log(`  -> ${out} ${mb.toFixed(1)} MB`); return mb;
}
// full-size stills at fractions of the clip
export function stills(frameDir, outPrefix, picks) {
  const n = fs.readdirSync(frameDir).length;
  return picks.map((q, i) => { const idx = Math.max(1, Math.min(n, Math.round(q * n))); const out = `${outPrefix}-${String(i + 1).padStart(2, "0")}.png`;
    execFileSync(ffmpegPath, ["-loglevel", "error", "-y", "-i", path.join(frameDir, String(idx).padStart(5, "0") + ".jpg"), out]); return out; });
}

export async function boxCenter(p, sel) { const b = await p.locator(sel).first().boundingBox(); if (!b) throw new Error("no box: " + sel); return [b.x + b.width / 2, b.y + b.height / 2]; }
export const camNow = p => p.evaluate(() => { const c = window.__map.cam; return { center: [...c.center], zoom: c.zoom, pitch: c.pitch * 180 / Math.PI, bearing: c.bearing * 180 / Math.PI }; });
