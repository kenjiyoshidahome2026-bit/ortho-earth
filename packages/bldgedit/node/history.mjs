// 升（Norder 12）ごとの履歴。棟ごとには持たない（2026-12-27 Kenji）＝棟の変化は 2 つの版を比べて出す（src/diff.ts）。
//   <base>/buildings-history/<npix>/index.json＝{ version:1, order, npix, versions:[…古い順] }
//   <base>/buildings-history/<npix>/<中身の sha256 の頭 16 字>.mlt＝その版のタイル（中身の名前＝上書きしない・同じ中身は 1 つ）
//   版の 1 行：{ v, made, kind, sha, file, bytes, counts, lod3, from?, sources?, licenses?, restored?, edits? }
//     kind＝base（初めて直す前の形）・edit（このアプリの公開）・restore（前の版に戻した）・outside（ほかの道具が置き場を変えていた）
//   順番：中身を先に置く → 束を上げる → 行を足す。途中で止まっても、次の公開の時に「いまのタイル」と最後の行が違うのを見つけて outside として埋める
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { counts } from "./cell.mjs";
import { readLod3 } from "./lod3.mjs";

export const HISTORY = "buildings-history";
const sha = b => createHash("sha256").update(b ?? new Uint8Array()).digest("hex"), at = npix => `${HISTORY}/${npix}`;

export async function readHistory(store, order, npix) {
	const j = await store.write.json(`${at(npix)}/index.json`); if (!j) return { version: 1, order, npix, versions: [] };
	if (j.version !== 1 || j.order !== order || j.npix !== npix || !Array.isArray(j.versions)) throw new Error(`升 ${npix} の履歴の目録が違う`); return j;
}
/** 版の中身。sha が合わなければ投げる */
export async function readVersion(store, order, npix, v) {
	const row = (await readHistory(store, order, npix)).versions.find(x => x.v === v); if (!row) throw new Error(`升 ${npix} に版 ${v} は無い`);
	if (!row.file) return { row, bytes: null };
	let b = await store.write.bytes(`${at(npix)}/${row.file}`); if (sha(b) !== row.sha && b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(zlib.gunzipSync(b));
	if (sha(b) !== row.sha) throw new Error(`升 ${npix} の版 ${v} の中身が目録と違う`); return { row, bytes: b };
}

/** 束を上げる前：前と後の中身を置き、足す行を用意する。cells＝[{ npix, name, before, after（バイト列か null）, from, sources, restored, edits }] */
export async function keepVersions({ store, order, cells, dir, log = () => {} }) {
	const lod3 = (await readLod3(store)).items, plans = []; fs.mkdirSync(dir, { recursive: true });
	for (const c of cells) {
		const h = await readHistory(store, order, c.npix), last = h.versions.at(-1), have = new Set(h.versions.map(r => r.file)), rows = [];
		const row = async (bytes, more) => {
			const s = sha(bytes), file = bytes ? `${s.slice(0, 16)}.mlt` : null;
			if (file && !have.has(file)) { const f = path.join(dir, `${c.npix}-${file}`); fs.writeFileSync(f, bytes); await store.write.put(`${at(c.npix)}/${file}`, f); have.add(file); }
			rows.push({ v: (last?.v ?? -1) + rows.length + 1, sha: s, file, bytes: bytes?.length ?? 0, counts: counts(bytes), ...more });
		};
		if (last?.sha !== sha(c.before)) await row(c.before, { made: c.from.made ?? null, kind: last ? "outside" : "base", from: c.from.name, lod3: lod3.filter(i => i.npix === c.npix) });
		await row(c.after, { made: null, kind: c.restored === undefined ? "edit" : "restore", ...(c.restored === undefined ? {} : { restored: c.restored }), ...(c.sources?.length ? { sources: c.sources } : {}), ...(c.licenses?.length ? { licenses: c.licenses } : {}), edits: c.edits });
		log(`升 ${c.name} の版 ${rows.at(-1).v} を用意した`); plans.push({ h, rows });
	}
	return plans;
}
/** 束を上げて読み戻した後：行を足す */
export async function recordVersions({ store, plans, made, dir }) {
	const lod3 = (await readLod3(store)).items;
	for (const { h, rows } of plans) {
		Object.assign(rows.at(-1), { made, lod3: lod3.filter(i => i.npix === h.npix) }); const f = path.join(dir, `${h.npix}.json`);
		fs.writeFileSync(f, JSON.stringify({ ...h, versions: [...h.versions, ...rows] })); await store.write.put(`${at(h.npix)}/index.json`, f);
	}
}
