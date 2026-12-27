#!/usr/bin/env node
// 余分な頂点を外しても形が変わらないことを、編集の記録の実物で確かめ、大きさの違いも出す（2026-12-27）。読むだけ
//   HPX_AUTHALIC=1 node packages/bldgedit/node/check-size.mjs <編集の記録の置き場（{npix}.json）> [--limit=<枚数>] [--order=12]
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
import "./setup.mjs";
import { tileFrame, toTileMesh, roundGround } from "../src/index.ts";
import { simplifyFlat, tidyMeshes } from "@ortho-earth/tile-formats/mesh-tidy";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, DIR = process.argv.slice(2).find(a => !a.startsWith("--")), ORDER = +opt("order", 12);
const at = (m, i) => m.p.slice(3 * i, 3 * i + 3), sub = (a, b) => a.map((v, k) => v - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** 底の開いた形でも比べられるように、底の高さの同じ 1 点から測る */
const volume = (m, o) => { let v = 0; for (let i = 0; i < m.t.length; i += 3) { const [a, b, c] = [0, 1, 2].map(k => sub(at(m, m.t[i + k]), o)); v += dot(a, cross(b, c)); } return v / 6; };
const segDist = (q, a, b) => { const d = sub(b, a), l = dot(d, d), t = l ? Math.max(0, Math.min(1, dot(sub(q, a), d) / l)) : 0; return Math.hypot(...sub(q, a.map((v, k) => v + t * d[k]))); };
function dist(q, m) { let best = Infinity; for (let i = 0; i < m.t.length && best > 1e-4; i += 3) { const [a, b, c] = [0, 1, 2].map(k => at(m, m.t[i + k])), n = cross(sub(b, a), sub(c, a)), l = Math.hypot(...n); if (l && [[a, b], [b, c], [c, a]].every(([u, v]) => dot(cross(sub(v, u), sub(q, u)), n) >= 0)) best = Math.min(best, Math.abs(dot(sub(q, a), n)) / l); else best = Math.min(best, segDist(q, a, b), segDist(q, b, c), segDist(q, c, a)); } return best; }
const box = m => [0, 1, 2].flatMap(k => { const v = m.p.filter((_, i) => i % 3 === k); return [Math.min(...v), Math.max(...v)]; });
let n = 0, v0 = 0, v1 = 0, far = 0, bad = 0, dv = 0, dbox = 0; const size = [0, 0, 0]; const worst = [];
for (const f of fs.readdirSync(DIR).filter(f => /^\d+\.json$/.test(f)).slice(0, +opt("limit", Infinity))) {
	const e = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")), fr = tileFrame(ORDER, +f.slice(0, -5)), was = [], now = [], g = [], h = [];
	for (const [id, { mesh: m }] of Object.entries(e.items)) {
		if (!m || !/^(new|buildings)/.test(id)) continue; const a = toTileMesh(m, fr, undefined, 0), b = toTileMesh(m, fr, undefined, 0.002); if (!a || !b) continue; was.push(a); now.push(b); g.push(m.ground); h.push(roundGround(m.ground));
		const s = simplifyFlat(m); if (!s.t.length) continue; n++; v0 += m.p.length / 3; v1 += s.p.length / 3; let d = 0; if (s.p.length < m.p.length) for (let i = 0; i < m.p.length / 3; i++) d = Math.max(d, dist(at(m, i), s));
		const o = [m.p[0], m.p[1], m.p.reduce((a, v, i) => i % 3 === 2 && v < a ? v : a, Infinity)], V = volume(m, o), dV = Math.abs(volume(s, o) - V), db = Math.max(...box(m).map((v, k) => Math.abs(v - box(s)[k]))); far = Math.max(far, d); dbox = Math.max(dbox, db); dv = Math.max(dv, dV / Math.max(1, Math.abs(V))); if (d > 0.0045 || dV > 0.005 * Math.max(1, Math.abs(V))) { bad++; worst.push([f, id, d.toFixed(4), V.toFixed(2), dV.toFixed(3)].join(" ")); }
	}
	if (!was.length) continue; const z = (ms, gs) => zlib.gzipSync(encodeMltMeshLayer("buildings3d", 16384, ms, gs)).length, t0 = tidyMeshes(was, g, { merge: false, sort: false }), t1 = tidyMeshes(now, h, { merge: false, sort: false }); size[0] += z(was, g); size[1] += z(t0.meshes, t0.ground); size[2] += z(t1.meshes, t1.ground);
}
console.log(`${n} 棟・頂点 ${v0} → ${v1}（${(100 * v1 / v0).toFixed(1)}%）\n元の頂点から新しい面まで 最大 ${(far * 1000).toFixed(2)} mm・外枠の違い 最大 ${(dbox * 1000).toFixed(2)} mm・体積の違い 最大 ${(100 * dv).toFixed(4)}%・外れ ${bad} 棟`);
worst.slice(0, 20).forEach(w => console.log("  外れ", w));
console.log(`編集した棟だけの層（gzip）：元 ${(size[0] / 1e6).toFixed(3)} MB → 整える ${(size[1] / 1e6).toFixed(3)} → ＋余分な頂点を外す ${(size[2] / 1e6).toFixed(3)} MB（${(100 * size[2] / size[0]).toFixed(1)}%）`);
