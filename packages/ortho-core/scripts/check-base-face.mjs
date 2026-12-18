#!/usr/bin/env node
// 焼き直した基図の 1 面を検査する（2026-12-18・Kenji「なるだけもう焼き直しはしたくないので、よ〜くチェックしてください」）。
//   node check-base-face.mjs --new=<pm の置き場> --old=<前の束の置き場> --face=<f> [--sample=N]
//   全タイルを解いて数える（--sample で N 枚おきに間引ける）：
//   ①層は earth・landuse・water・roads だけ（建物・地名なし） ②段は 4・6・8・10・12 だけ ③細い道・小道は段 12 だけ
//   ④トンネルの線に坑口（tun）が付いている（輪になった way・標高の無い所は焼きが付けない＝描く側は地面に沿わせる。1% まで許す） ⑤水の面の中に残った川の線（頂点の中点で判定） ⑥水の面の穴の数（段ごと・前の束と比べる）
//   ⑦タイル数・大きさを前の束と比べる ⑧index.json の lat・levels・layers
import fs from "node:fs"; import path from "node:path"; import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { polyIndex } from "./lib/base-post.mjs";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const NEW = opt("new"), OLD = opt("old"), FACE = +opt("face"), SAMPLE = +opt("sample", "1");
const idxOf = d => { const p = path.join(d, `index-face${FACE}.json`); return JSON.parse(fs.readFileSync(fs.existsSync(p) ? p : path.join(d, "index.json"), "utf8")); };
async function scan(dir) {
	const pm = await openPMTiles(path.join(dir, `face${FACE}.pmtiles`)), ids = await pm.list();
	const st = { tiles: ids.length, bytes: fs.statSync(path.join(dir, `face${FACE}.pmtiles`)).size, layers: {}, levels: {}, thinBelow12: 0, tunnels: 0, tunNoPortal: 0, wlInside: 0, wlChecked: 0, holes: {}, roadV: {}, scanned: 0 };
	let i = 0;
	for (const id of ids) {
		if (i++ % SAMPLE) continue;
		const [z, x, y] = tileIdToZxy(id), t = await pm.get(z, x, y); if (!t) continue;
		const L = decodeMLT(new Uint8Array(t.data)); st.scanned++;
		st.levels[z] = (st.levels[z] ?? 0) + 1;
		for (const n of Object.keys(L)) st.layers[n] = (st.layers[n] ?? 0) + 1;
		for (const f of L.roads?.features ?? []) {
			if (f.type !== "LineString") continue;
			st.roadV[z] = (st.roadV[z] ?? 0) + f.geom.coords.length / 2;
			if (z < 12 && (f.props?.kind === "minor_road" || f.props?.kind === "path")) st.thinBelow12++;
			if (f.props?.is_tunnel) { st.tunnels++; if (!f.props.tun) st.tunNoPortal++; }
		}
		const W = L.water?.features ?? [];
		const rings = [];
		for (const f of W) if (f.type === "Polygon") { const c = f.geom.coords; let s = 0; for (const e of f.geom.ends) { const r = []; for (let k = s; k < e; k += 2) r.push([c[k], c[k + 1]]); rings.push(r);
			let A = 0; for (let a = 0, b = r.length - 1; a < r.length; b = a++) A += r[b][0] * r[a][1] - r[a][0] * r[b][1]; if (A < 0) st.holes[z] = (st.holes[z] ?? 0) + 1; s = e; } }
		const lines = W.filter(f => f.type === "LineString");
		if (rings.length && lines.length) {
			const ix = polyIndex(rings, 4096);
			for (const f of lines) { const c = f.geom.coords; for (let k = 2; k < c.length; k += 2) { if (f.geom.ends.includes(k)) continue; st.wlChecked++; if (ix.inside((c[k - 2] + c[k]) / 2, (c[k - 1] + c[k + 1]) / 2)) st.wlInside++; } }
		}
	}
	pm.close?.();
	return st;
}
const n = await scan(NEW), o = OLD ? await scan(OLD) : null, ni = idxOf(NEW);
const bad = [];
const extra = Object.keys(n.layers).filter(l => !["earth", "landuse", "water", "roads"].includes(l)); if (extra.length) bad.push(`余計な層 ${extra}`);
const lv = Object.keys(n.levels).map(Number).filter(z => ![4, 6, 8, 10, 12].includes(z)); if (lv.length) bad.push(`余計な段 ${lv}`);
if (n.thinBelow12) bad.push(`段 12 より粗い段に細い道・小道 ${n.thinBelow12}`);
if (n.tunNoPortal > Math.max(2, n.tunnels * 0.01)) bad.push(`坑口の無いトンネル ${n.tunNoPortal}/${n.tunnels}`);
if (n.wlChecked && n.wlInside / n.wlChecked > 0.002) bad.push(`水の面の中の川の線 ${n.wlInside}/${n.wlChecked}`);
if (ni.lat !== "authalic") bad.push(`lat=${ni.lat}`);
if (ni.levels?.step !== 2 || ni.levels?.zoomOffset !== 1) bad.push(`levels=${JSON.stringify(ni.levels)}`);
if (o) for (const z of [4, 6, 8]) if ((n.holes[z] ?? 0) < (o.holes[z] ?? 0)) bad.push(`段 ${z} の水の穴が減った ${o.holes[z]}→${n.holes[z] ?? 0}`);
if (o && n.tiles < o.tiles * 0.97) bad.push(`タイルが 3% 以上減った ${o.tiles}→${n.tiles}`);
const out = { face: FACE, ok: !bad.length, bad, new: n, old: o && { tiles: o.tiles, bytes: o.bytes, holes: o.holes, roadV: o.roadV, thinBelow12: o.thinBelow12, tunnels: o.tunnels, tunNoPortal: o.tunNoPortal, wlInside: o.wlInside, wlChecked: o.wlChecked } };
console.log(JSON.stringify(out));
