// r2-poles and r4-solar: frame-stepped camera shots (exact 30 fps, smooth regardless of capture speed).
// usage: node step-shots.mjs r4 [test]   |  node step-shots.mjs r2 [test]   (test = first 8 s only, out/check/)
import path from "node:path";
import { launch, stepRecord, encode, stills, sleep, BASE, OUT, FRAMES, easeIO, easeSine, lerp, angLerp } from "./lib.mjs";
const HIDE = "#save-here{display:none!important}";
const D2R = Math.PI / 180;
const toV = ([lon, lat]) => [Math.cos(lat * D2R) * Math.cos(lon * D2R), Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R)];
const toLL = ([x, y, z]) => [Math.atan2(y, x) / D2R, Math.asin(Math.max(-1, Math.min(1, z))) / D2R];
function slerp(a, b, u) {
  const A = toV(a), B = toV(b), d = Math.acos(Math.max(-1, Math.min(1, A[0]*B[0] + A[1]*B[1] + A[2]*B[2])));
  if (d < 1e-9) return b;
  const s = Math.sin(d), wa = Math.sin((1 - u) * d) / s, wb = Math.sin(u * d) / s;
  return toLL([wa*A[0] + wb*B[0], wa*A[1] + wb*B[1], wa*A[2] + wb*B[2]]);
}
// van Wijk & Nuij zoom-and-pan on the sphere (distance = great-circle angle)
function flySphere(a, b, rho = 1.42) {
  const A = toV(a.center), B = toV(b.center), ang = Math.acos(Math.max(-1, Math.min(1, A[0]*B[0] + A[1]*B[1] + A[2]*B[2])));
  const z0 = a.zoom, z1 = b.zoom, ws = 512 * 2 ** z0, w0 = 1920, w1 = w0 / 2 ** (z1 - z0);
  const u1 = ang / (2 * Math.PI) * ws, rho2 = rho * rho;
  const r = i => { const bb = (w1*w1 - w0*w0 + (i ? -1 : 1) * rho2*rho2*u1*u1) / (2 * (i ? w1 : w0) * rho2 * u1); return Math.log(Math.sqrt(bb*bb + 1) - bb); };
  const r0 = r(0), S = (r(1) - r0) / rho;
  return k => {
    const s = k * S, w = Math.cosh(r0) / Math.cosh(r0 + rho * s);
    const u = u1 ? w0 * ((Math.cosh(r0) * Math.tanh(r0 + rho * s) - Math.sinh(r0)) / rho2) / u1 : k;
    const pk = clampK((k - 0.55) / 0.45);   // tilt only in the last part of the flight
    return { center: slerp(a.center, b.center, Math.min(1, u)), zoom: k >= 1 ? z1 : z0 + Math.log2(1 / w), pitch: lerp(a.pitch, b.pitch, easeSine(pk)), bearing: angLerp(a.bearing, b.bearing, easeSine(pk)) };
  };
}
const clampK = x => Math.max(0, Math.min(1, x));
// monotone cubic interpolation through keyframes [[t, v], ...]
function monotone(keys) {
  const n = keys.length, xs = keys.map(k => k[0]), ys = keys.map(k => k[1]), d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = 0; m[n - 1] = 0;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : 3 * (xs[i + 1] - xs[i - 1]) / ((2 * xs[i + 1] - xs[i] - xs[i - 1]) / d[i - 1] + (xs[i + 1] + xs[i] - 2 * xs[i - 1]) / d[i]);
  return t => {
    if (t <= xs[0]) return ys[0]; if (t >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (t > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], s = (t - xs[i]) / h, s2 = s * s, s3 = s2 * s;
    return (2*s3 - 3*s2 + 1) * ys[i] + (s3 - 2*s2 + s) * h * m[i] + (-2*s3 + 3*s2) * ys[i + 1] + (s3 - s2) * h * m[i + 1];
  };
}

const SHOTS = {
  r4() {
    const UN = [-73.9680, 40.7489];
    const zf = monotone([[0, 17], [3, 17], [9, 12.5], [14, 7], [18.5, 2.6], [22, 0.4], [25.5, -2.6], [28.5, -4.6], [32, -8.5], [35.5, -12.5], [38.5, -16], [45, -16]]);
    // slow orbit westward once the stars appear (z<4) so the star field visibly turns while we zoom out
    // spin speed ramps 0 -> 4.5 deg/s between t=12 and t=20, then stays; latitude drifts 40.7 -> 15 for a diagonal sweep
    const spin = t => { const a = 12, b = 20, v = 4.5; if (t <= a) return 0; if (t <= b) { const u = (t - a) / (b - a); return v * (b - a) * u * u / 2; } return v * (b - a) / 2 + v * (t - b); };
    const pose = t => { const z = zf(t), k = clampK((17 - z) / 11), ky = easeSine(clampK((t - 14) / 24)); return { center: [UN[0] - spin(t), lerp(UN[1], 15, ky)], zoom: z, pitch: lerp(60, 0, easeSine(k)), bearing: lerp(30, 0, easeSine(k)) }; };
    return { url: `${BASE}#17/40.7489/-73.9680/60t/30r`, dur: 45, pose, warmStep: 0.5, warmSlowAfter: 0, waitMs: 10 };
  },
  r2() {
    // Every leg near a pole keeps one longitude: the camera is north-up, so a longitude change close to the pole spins
    // the picture (the old take flew to [0,90] from lon 20 and then to lon 15.6, a visible jerk each time).
    // Show the whole polar cap first, then zoom in. The change of longitude (Arctic → Antarctic) happens far from the poles.
    const LA = 15.646, LM = 166.676;
    const G  = { center: [LA, 20],    zoom: 1.6, pitch: 0, bearing: 0 };
    const N  = { center: [LA, 89.5],  zoom: 3.6, pitch: 0, bearing: 0 };
    const L  = { center: [LA, 78.223], zoom: 17, pitch: 50, bearing: 20 };
    const G2 = { center: [LA, 30],    zoom: 1.6, pitch: 0, bearing: 0 };
    const G3 = { center: [LM, -30],   zoom: 1.6, pitch: 0, bearing: 0 };
    const S  = { center: [LM, -89.5], zoom: 3.6, pitch: 0, bearing: 0 };
    const M  = { center: [LM, -77.846], zoom: 17, pitch: 50, bearing: -30 };
    const f1 = flySphere(G, N), f2 = flySphere(N, L), f3 = flySphere(L, G2), f5 = flySphere(G3, S), f6 = flySphere(S, M);
    const spin = u => ({ center: [lerp(G2.center[0], G3.center[0], u), lerp(G2.center[1], G3.center[1], u)], zoom: 1.6, pitch: 0, bearing: 0 });
    const seg = (t, a, b) => easeIO((t - a) / (b - a));
    // 0-1 globe | 1-4.5 to the Arctic | 4.5-7 hold | 7-13 Longyearbyen | 13-15.5 hold | 15.5-19 out | 19-21.5 turn the globe
    // 21.5-24 to the Antarctic | 24-26 hold | 26-32 McMurdo | 32-36 hold
    const pose = t => t < 1 ? G : t < 4.5 ? f1(seg(t, 1, 4.5)) : t < 7 ? N : t < 13 ? f2(seg(t, 7, 13)) : t < 15.5 ? L
      : t < 19 ? f3(seg(t, 15.5, 19)) : t < 21.5 ? spin(seg(t, 19, 21.5)) : t < 24 ? f5(seg(t, 21.5, 24)) : t < 26 ? S
      : t < 32 ? f6(seg(t, 26, 32)) : M;
    return { url: `${BASE}#1.6/20/${LA}`, dur: 36, pose, warmStep: 0.5, waitMs: 10, holdAt: [[4.5, 3000], [13, 7000], [24, 3000], [32, 9000]] };
  },
};

const id = process.argv[2], test = process.argv[3] === "test";
const s = SHOTS[id]();
const { ctx, p, close } = await launch({ cursor: false });
await p.goto(s.url, { waitUntil: "load" }); await p.bringToFront();
await p.addStyleTag({ content: HIDE });
await sleep(10000);
// rehearsal pass along the path to warm the HTTP cache, slow where the camera is close to the ground
console.log(id, "rehearsal");
for (let t = 0; t <= s.dur; t += s.warmStep) { const c = s.pose(t); if (c.zoom < 1) continue; if (process.env.TRACE) console.log("  t", t, JSON.stringify(c)); await p.evaluate(c => window.__map.jumpTo(c), c); await sleep(c.zoom > 12 ? 1200 : c.zoom > 6 ? 500 : 200); }
await sleep(5000);
await p.evaluate(c => window.__map.jumpTo(c), s.pose(0));
await sleep(8000);
const clock0 = Date.now();
const dir = path.join(FRAMES, id + (test ? "-test" : ""));
console.log(id, "recording");
const tick = setInterval(() => {}, 1000);
await stepRecord(p, ctx, dir, { dur: test ? Math.min(s.dur, 8) : s.dur, pose: s.pose, waitMs: s.waitMs, holdAt: s.holdAt, waitLoaded: t => s.pose(t).zoom > 1.5 ? 6000 : 0 });
clearInterval(tick);
await close();
const name = id === "r2" ? "r2-poles" : "r4-solar";
if (!test) { encode(dir, path.join(OUT, `${name}.mp4`)); stills(dir, path.join(OUT, name), [0.1, 0.5, 0.9]); }
else encode(dir, path.join(OUT, "check", `${id}-test.mp4`), 28);
