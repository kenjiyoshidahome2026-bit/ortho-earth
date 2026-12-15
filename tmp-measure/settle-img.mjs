// node settle-img.mjs sf-<tag> → 最後のコマとの差が小さくなった時刻（揃い）
import sharp from "sharp"; import { readdirSync } from "node:fs";
const dir = process.argv[2], fs = readdirSync(dir).filter(f => f.endsWith(".jpg")).sort();
const px = async f => (await sharp(`${dir}/${f}`).resize(144, 70, { position: "top" }).raw().toBuffer());
const last = await px(fs.at(-1)); const out = [];
for (const f of fs) { const a = await px(f); let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - last[i]); out.push([+f.slice(0, 5), d / a.length]); }
const done = out.find(([, d], i) => out.slice(i).every(([, x]) => x < 3));
console.log(dir, "揃い", done ? (done[0] / 1000).toFixed(2) + "s" : ">end", out.filter((_, i) => i % 3 === 0).map(([t, d]) => `${(t / 1000).toFixed(1)}:${d.toFixed(0)}`).join(" "));
