// node の検定：Surfel Block v6・MLT の枠・分類の枠（src/surfel-block.ts）。バイトの並びは format.md の表から手で組んだ物と突き合わせる
import { gzipSync, gunzipSync } from "node:zlib";
import { surfelFrames, wrapFrame, decodeSurfels, encodeSurfels, surfelQuat, decodeClasses, encodeClasses, isVegetation } from "../src/surfel-block.ts";
let fails = 0; const ok = (name, c, note = "") => { console.log(`${c ? "PASS" : "FAIL"} ${name}${note ? " " + note : ""}`); if (!c) fails++; };
const throws = f => { try { f(); return false; } catch { return true; } };
// 1 件を BigInt で表のとおりに詰める（読み手の桁の扱いと別の作り）
const F = { x: 8191, y: 4097, z: 16001, sx: 127, sy: 64, sz: 1, rot: (2 | 15 << 2 | 30 << 7 | 0 << 12), r: 63, g: 1, b: 33 }, W = [["x", 13], ["y", 13], ["z", 14], ["sx", 7], ["sy", 7], ["sz", 7], ["rot", 17], ["r", 6], ["g", 6], ["b", 6]];
let big = 0n, at = 0n; for (const [k, w] of W) { big |= BigInt(F[k]) << at; at += BigInt(w); }
const blk = new Uint8Array(40 + 4 + 12), dv = new DataView(blk.buffer);
blk.set([0x44, 0x53, 0x52, 0x46, 6, 0, 12, 0]); dv.setUint32(8, 1, true); dv.setUint32(12, 1, true); dv.setFloat64(16, 100, true); dv.setFloat64(24, 0.01, true); dv.setFloat32(32, -6, true); blk[36] = 255; dv.setUint32(40, 1, true);
for (let i = 0; i < 12; i++) blk[44 + i] = Number((big >> BigInt(i * 8)) & 255n);
const d = decodeSurfels(blk);
ok("表の 96 bit", at === 96n && d.n === 1 && d.u[0] === F.x / 8192 && d.v[0] === F.y / 8192 && Math.abs(d.z[0] - (100 + F.z * 0.01)) < 1e-9);
ok("大きさ", [127, 64, 1].every((c, k) => Math.abs(d.s[k] / 2 ** (-6 + c / 6) - 1) < 1e-6));
ok("回転と色は詰めたまま", d.rot[0] === F.rot && d.rgb[0] === (F.r | F.g << 6 | F.b << 12));
const q = surfelQuat(F.rot);   // 最大＝y（2）・w=0・x=+1/√2・z=−1/√2 → y=0
ok("四元数（xyzw）", Math.abs(q[0] - Math.SQRT1_2) < 1e-6 && Math.abs(q[1]) < 1e-3 && Math.abs(q[2] + Math.SQRT1_2) < 1e-6 && Math.abs(q[3]) < 1e-6, q.map(v => v.toFixed(3)).join());
ok("空の block の枠＝format.md の例（2d d0）", (() => { const e = encodeSurfels({ n: 0, alpha: 255, u: [], v: [], z: [], s: [], rot: [], rgb: [] }), w = wrapFrame(0xd0, e); return e.length === 44 && w[0] === 0x2d && w[1] === 0xd0; })());
// 往復：1000 件
const n = 1000, R = (k => () => (k = (k * 16807) % 2147483647) / 2147483647)(7), a = { n, alpha: 255, u: new Float64Array(n), v: new Float64Array(n), z: new Float64Array(n), s: new Float32Array(n * 3), rot: new Uint32Array(n), rgb: new Uint32Array(n) };
for (let i = 0; i < n; i++) { a.u[i] = R(); a.v[i] = R(); a.z[i] = 130 + R() * 230; for (let k = 0; k < 3; k++) a.s[i * 3 + k] = 0.01 * 2 ** (R() * 8); a.rot[i] = Math.floor(R() * 131072); a.rgb[i] = Math.floor(R() * 262144); }
const enc = encodeSurfels(a), b = decodeSurfels(enc), mx = f => Math.max(...Array.from({ length: n }, (_, i) => f(i)));
ok("往復の位置", mx(i => Math.max(Math.abs(a.u[i] - b.u[i]), Math.abs(a.v[i] - b.v[i]))) <= 1 / 8192 && mx(i => Math.abs(a.z[i] - b.z[i])) <= 230 / 16383 / 2 + 1e-6);
ok("往復の大きさ", mx(i => Math.max(...[0, 1, 2].map(k => Math.abs(Math.log2(a.s[i * 3 + k] / b.s[i * 3 + k]))))) <= 1 / 12 + 1e-5);
ok("往復の回転と色", a.rot.every((v, i) => v === b.rot[i]) && a.rgb.every((v, i) => v === b.rgb[i]));
ok("2 度目は同じバイト", Buffer.compare(encodeSurfels(b), encodeSurfels(decodeSurfels(encodeSurfels(b)))) === 0);
// 枠：知らない札は飛ばせる・切れた枠は投げる・長い枠の varint
const cls = Uint8Array.from({ length: n }, (_, i) => i % 5 ? 2 : 64), tile = Buffer.concat([wrapFrame(0x7e, new Uint8Array(200)), wrapFrame(0xd0, enc), wrapFrame(0xd1, encodeClasses(cls, gzipSync(cls)))]), fr = surfelFrames(tile);
ok("枠", fr.map(f => f.tag).join() === "126,208,209" && fr[1].body.length === enc.length);
ok("分類", Buffer.compare(await decodeClasses(fr[2].body, n, gunzipSync), cls) === 0 && Buffer.compare(await decodeClasses(encodeClasses(cls), n, gunzipSync), cls) === 0);
ok("植生の符号", [3, 4, 5, 64].every(isVegetation) && ![0, 1, 2, 6, 9].some(isVegetation));
ok("壊れた入力は投げる", throws(() => surfelFrames(tile.subarray(0, tile.length - 1))) && throws(() => decodeSurfels(enc.subarray(0, enc.length - 1))) && throws(() => decodeSurfels(Uint8Array.from(enc, (v, i) => i === 4 ? 5 : v))) && await decodeClasses(encodeClasses(cls), n + 1, gunzipSync).then(() => false, () => true));
ok("0..1 の外は書かない", throws(() => encodeSurfels({ ...a, u: Float64Array.from(a.u, (v, i) => i ? v : 1) })));
if (fails) { console.error(`t-surfel: ${fails} fails`); process.exit(1); } console.log("t-surfel: ok");
