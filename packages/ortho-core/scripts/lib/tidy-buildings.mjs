// 建物の面の束（PMTiles・MLT）を 1 枚ずつ整えて書き直す（lib/tidy-tile.mjs を働き手に分けて回す）。2026-12-31
import fs from "node:fs";
import os from "node:os";
import { Worker } from "node:worker_threads";
import { openPMTiles } from "./pm-read.mjs";
import { createFaceWriter, openPm } from "./pm-face-writer.mjs";
import { tileIdToZxy } from "../../../geopbf/src/convert/pmtiles.ts";
import { nestOf } from "../../src/healpix.ts";

/** 整える層を持つ束か */
export const wantsTidy = layers => (layers ?? []).some(l => l === "buildings" || l === "buildings3d");

/** 面の束 file → out。返り＝{ tiles, before, after（バイト）, empty, stats, gone: { npix: [[番号, 残した棟, わけ], …] } }。空になった升は書かない */
export async function tidyFace(file, out, { doubles = false, jobs = Math.max(1, Math.min(8, os.availableParallelism() - 1)), log = () => {} } = {}) {
	const src = await openPMTiles(file), head = openPm(file), meta = head.metadata, face = meta.healpix?.face; head.close();
	if (meta.format !== "mlt" || !Number.isInteger(face)) throw new Error(`${file}：MLT の面の束ではない`);
	const ids = await src.list(), w = createFaceWriter(out, { face, idx: { format: "mlt", layers: (meta.vector_layers ?? []).map(l => l.id), extent: meta.healpix.extent }, name: meta.name, attribution: meta.attribution });
	const sum = { layers: 0, dropped: 0, same: 0, points: 0 }, gone = {}, wait = new Map(), pool = Array.from({ length: jobs }, () => new Worker(new URL("./tidy-worker.mjs", import.meta.url))); let empty = 0, stop = null;
	const fail = e => { stop ??= e; for (const p of wait.values()) p.ng(e); wait.clear(); };
	for (const p of pool) { p.on("message", m => { const q = wait.get(m.no); if (!q) return; wait.delete(m.no); if (m.error) q.ng(new Error(m.error)); else q.ok(m); }); p.on("error", fail); }
	const ask = (no, z, x, y) => src.get(z, x, y).then(t => new Promise((ok, ng) => { if (stop) return ng(stop); wait.set(no, { ok, ng }); pool[no % jobs].postMessage({ no, bytes: t.data, order: z, npix: nestOf(z, face, x, y), doubles }); }));
	try {
		const line = [], AHEAD = jobs * 16;   // 先に頼む枚数。書くのは番号の順
		for (let i = 0; i < ids.length || line.length;) {
			while (i < ids.length && line.length < AHEAD) { const [z, x, y] = tileIdToZxy(ids[i]), p = ask(i, z, x, y); p.catch(() => {}); line.push([z, x, y, p]); i++; }
			const [z, x, y, p] = line.shift(), r = await p; for (const k in sum) sum[k] += r.stats[k]; if (r.gone.length) gone[nestOf(z, face, x, y)] = r.gone;
			if (r.bytes.length) await w.add(z, x, y, Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.length)); else empty++;
			if (i % 20000 === 0) log(`${i}/${ids.length} 枚`);
		}
		const f = await w.finish(); return { tiles: f.tiles, before: fs.statSync(file).size, after: f.bytes, empty, stats: sum, gone };
	} finally { await Promise.all(pool.map(p => p.terminate())); src.close(); }
}
/** 同じ名前のまま置き換える（書き終えてから差し替える） */
export async function tidyFaceInPlace(file, opts) { const tmp = file + ".tidy", r = await tidyFace(file, tmp, opts); fs.renameSync(tmp, file); return r; }
export const tidyLine = r => `整え：${(r.before / 1e6).toFixed(1)} → ${(r.after / 1e6).toFixed(1)} MB（${(100 * r.after / r.before).toFixed(0)}%）・まったく同じ棟 ${r.stats.same}・二重で外した棟 ${r.stats.dropped}・空になった升 ${r.empty}`;
