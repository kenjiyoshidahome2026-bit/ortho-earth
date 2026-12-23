#!/usr/bin/env node
// 出荷物の門（vite build の後・wrangler deploy の前）：dev の置き場（@fs）を指したまま出さない・3D モデルと worker と印が揃っている
import fs from "node:fs";
import path from "node:path";
const D = path.resolve(import.meta.dirname, "../dist/site/kawazu"), bad = [];
const files = fs.existsSync(D) ? fs.readdirSync(D, { recursive: true }).map(String) : [];
for (const f of ["index.html", "bridge.glb", "bridge.json", "favicon-healpix.svg"]) if (!files.includes(f)) bad.push(`${f} が無い`);
const js = files.filter(f => f.endsWith(".js")).map(f => fs.readFileSync(path.join(D, f), "utf8"));
const urls = new Set(js.flatMap(s => [...s.matchAll(/["'`](https:[^"'`\s]+)["'`]/g)].map(m => m[1])));   // 部分一致でなく、書いてある URL そのものと比べる
if (!urls.has("https://huggingface.co/datasets/KenjiYoshida/equaltiles-surfels-kawazu/resolve/main/")) bad.push("点群の束の URL が入っていない");
if (js.some(s => s.includes("/@fs/"))) bad.push("手元の置き場（/@fs/）を指している");
if (!files.some(f => /surfel-worker.*\.js$/.test(f))) bad.push("点群の読み手（surfel-worker）が無い");
for (const f of files) { const n = fs.statSync(path.join(D, f)).size; if (n > 25 * 1024 * 1024) bad.push(`${f} が 25 MiB を超える（Workers の静的アセットの上限）`); }
if (bad.length) { console.error(bad.map(b => "✗ " + b).join("\n")); process.exit(1); }
console.log(`✓ kawazu の出荷物 ${files.length} 個`);
