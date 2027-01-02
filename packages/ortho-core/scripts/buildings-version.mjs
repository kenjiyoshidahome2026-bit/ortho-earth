#!/usr/bin/env node
// 建物の EqualTiles の目録に、版数と、足りない出典を書く（2027-01-02・版数 1.0）。手元の file から file へ＝置き場には書かない
//   node scripts/buildings-version.mjs --version=1.0 [--credits=scripts/lod2/credits.json] in.json out.json
//   ・変えるのは version と attribution だけ。made は変えない（読む側の控えの印＝束の中身は同じ）
//   ・版数は建物全体で 1 つ：世界の束と差し替えの束の目録（面ごと・小分け）の 4 つに同じ版数を書く。直しだけ＝1.0.1・国や街を足す＝1.1・古い読み手で読めなくなる＝2.0
//   ・出典は 1 項目ずつ「·」でつなぐ。読む側は「·」「;」改行で分けるので、文の中に入れない
import fs from "node:fs";
const args = process.argv.slice(2), opt = k => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3), [src, dst] = args.filter(a => !a.startsWith("--")), version = opt("version");
if (!src || !dst || !/^\d+\.\d+(\.\d+)?$/.test(version ?? "")) { console.error("使い方：buildings-version.mjs --version=1.0 [--credits=<json>] in.json out.json"); process.exit(1); }
const j = JSON.parse(fs.readFileSync(src, "utf8")), add = opt("credits") ? JSON.parse(fs.readFileSync(opt("credits"), "utf8")) : [], have = String(j.attribution ?? "").split(/\s*·\s*/).filter(Boolean);
for (const c of add) if (/[·;\n]/.test(c)) throw new Error("出典の文に区切りの字がある：" + c);
const more = add.filter(c => !have.includes(c)), { made, ...rest } = j; delete rest.version;
fs.writeFileSync(dst, JSON.stringify({ ...(made === undefined ? {} : { made }), version, ...rest, attribution: [...have, ...more].join(" · ") }));
console.log(`${dst}：版数 ${j.version ?? "なし"} → ${version}・出典 ${have.length} → ${have.length + more.length}`);
