// node summary.mjs out-mid-<tag>.json … → 1 枚あたりの net・wire・loop（中央・90%）と止まるたびの fine
import { readFileSync } from "node:fs";
for (const f of process.argv.slice(2)) {
  const d = JSON.parse(readFileSync(f)); const all = d.rows.flatMap(r => r.tiles || []);
  const q = (k, p) => { const a = all.map(x => x[k]).filter(v => v != null).sort((a, b) => a - b); return a.length ? Math.round(a[Math.floor(a.length * p)]) : "-"; };
  console.log(f, "tiles", all.length, "| net", q("net", .5), q("net", .9), "| wire", q("wire", .5), q("wire", .9), "| loop", q("loop", .5), q("loop", .9), "| build", q("build", .5));
  console.log("  fine", d.rows.map(r => r.row.fine).join(" "));
}
