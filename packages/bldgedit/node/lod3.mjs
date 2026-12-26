// LoD3 の GLB と目録（src/lod3.ts の決まり）を組んで上げる。タイルの束より先に上げる＝途中で止まっても地図は今までどおり
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { readGlb, mergeParts, tileFrame, isNewId, readBuildings, centre, LOD3, wrapGlb, applyRef, lod3Item, lod3Owner, boxOf, zRange } from "../src/index.ts";
import { decodeMLT } from "./setup.mjs";

export const sha16 = b => createHash("sha256").update(b).digest("hex").slice(0, 16);
export const MAX_GLB = 100e6;
export const readLod3 = async store => { const j = await store.write.json(`${LOD3}/index.json`); if (j && j.version !== 1) throw new Error("buildings-lod3 の目録の版が違う"); return j ?? { version: 1, made: null, items: [] }; };

/** load＝GLB を読む口・bases＝前の版に戻す升の { bytes, lod3 }。戻り＝{ baseMade, index, files:[{rel, file}] }・変わりが無ければ null */
export async function buildLod3({ store, edits, dir, load, bases = new Map() }) {
	const now = await readLod3(store), files = []; let items = now.items, touched = false;
	for (const e of edits) {
		const old = bases.get(e.npix); if (old) { const keep = items.filter(i => i.npix !== e.npix); if (JSON.stringify(items.filter(i => i.npix === e.npix)) !== JSON.stringify(old.lod3)) touched = true; items = [...keep, ...old.lod3]; }   // GLB は置き場から消さない＝目録の行を戻すだけ
		const frame = tileFrame(e.order, e.npix), mine = items.filter(i => i.npix === e.npix && i.order === e.order), gone = new Set();
		if (mine.length) {   // 編集した建物の前の GLB は目録から外す
			const t = old ?? await store.tile(e.order, e.npix), m = t.bytes ? readBuildings(decodeMLT(new Uint8Array(t.bytes)), e.order, e.npix).buildings : [];
			for (const it of mine) { const o = lod3Owner(it, frame, m); if (o && e.items[o.id]) gone.add(it); }
		}
		const add = [];
		for (const [id, x] of Object.entries(e.items)) {
			if (!x.mesh || !x.glb) continue;
			const raw = await load(x.glb.sha), whole = mergeParts(readGlb(raw).parts), at = applyRef(whole, x.glb, x.mesh.ground), info = lod3Item(at, frame, whole.t.length / 3), out = wrapGlb(raw, x.glb, frame, centre(at), x.mesh.ground);
			const back = applyRef(mergeParts(readGlb(out).parts), { scale: 1, deg: 0, e: centre(at)[0], n: centre(at)[1], z: 0 }, x.mesh.ground); const p = [...boxOf(at), ...zRange(at)], q = [...boxOf(back), ...zRange(back)]; if (p.some((v, i) => Math.abs(v - q[i]) > 0.02)) throw new Error(`${isNewId(id) ? "新しい建物" : id} の GLB の置き方が合わない`);
			const rel = `${e.npix}/${sha16(out)}.glb`, file = path.join(dir, "lod3", rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, out); files.push({ rel, file });
			add.push({ file: rel, bytes: out.length, ...info, ...(x.source ? { source: x.source } : {}) });
		}
		if (gone.size || add.length) { touched = true; items = [...items.filter(i => !gone.has(i)), ...add]; }
	}
	return touched ? { baseMade: now.made, index: { version: 1, made: null, items }, files } : null;
}

export async function uploadLod3({ store, lod3, dir, backup, log = () => {} }) {
	const now = await readLod3(store); if (now.made !== lod3.baseMade) throw new Error("組み立てた後に LoD3 の目録が変わった。もう一度組み立ててください");
	if (now.made) fs.writeFileSync(path.join(backup, "lod3-index.json"), JSON.stringify(now));
	for (const f of lod3.files) { log(`LoD3 の GLB を上げる：${f.rel}`); await store.write.put(`${LOD3}/${f.rel}`, f.file); }
	const made = new Date().toISOString(), file = path.join(dir, "lod3-index.json"); fs.writeFileSync(file, JSON.stringify({ ...lod3.index, made }));
	await store.write.put(`${LOD3}/index.json`, file); if ((await readLod3(store)).made !== made) throw new Error("LoD3 の目録を上げたのに新しくならない。控えから戻せます");
	return made;
}
