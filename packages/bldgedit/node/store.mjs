// 建物の束の置き場を読む・書く口。読むのは「本体の束（buildings/）＋差し替えの束（buildings-patch/）」、書くのは差し替えの束だけ。
//   置き場は 2 種類：手元のフォルダ（検定・下見）と、R2（読む＝https・書く＝bucket API と鍵）。どちらも同じ形で並ぶ
//     <base>/buildings/index.json・face{f}.pmtiles／<base>/buildings-patch/index.json・face{f}.pmtiles
//     <parts>/buildings-patch/ ＝同じ中身を 512 MB 未満に小分けにした写し（無ければ null）
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { openPMTiles } from "../../ortho-core/scripts/lib/pm-read.mjs";
import { cellOf } from "../../ortho-core/src/healpix.ts";

export const BASE = "buildings", PATCH = "buildings-patch";
const isUrl = s => /^https?:\/\//.test(s), slash = s => s.replace(/\/?$/, "/");
const parseJson = b => JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b).toString("utf8"));

/** dir＝置き場の根（フォルダか https）・put＝書く口（無ければ読むだけ） */
export function openDir(dir, put = null) {
	const remote = isUrl(dir), root = remote ? slash(dir) : path.resolve(dir), at = rel => remote ? root + rel : path.join(root, rel);
	return {
		dir, remote, writable: !!put || !remote, at,
		/** いまの目録。無ければ null（ほかの失敗は投げる＝「無い」と取り違えて空の束から作り直さない） */
		async json(rel) {
			if (!remote) return fs.existsSync(at(rel)) ? parseJson(fs.readFileSync(at(rel))) : null;
			const r = await fetch(`${at(rel)}?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
			if (r.status === 404) return null;
			if (!r.ok) throw new Error(`${rel}：HTTP ${r.status}`);
			return parseJson(Buffer.from(await r.arrayBuffer()));
		},
		async bytes(rel) { if (!remote) return new Uint8Array(fs.readFileSync(at(rel))); const r = await fetch(at(rel)); if (!r.ok) throw new Error(`${rel}：HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); },
		pmtiles: (rel, v) => openPMTiles(remote ? `${at(rel)}?v=${encodeURIComponent(v ?? "")}` : at(rel)),
		/** 1 本を手元へ写す。大きさが目録と違えば捨てて投げる */
		async copyTo(rel, file, bytes) {
			if (fs.existsSync(file) && fs.statSync(file).size === bytes) return file;
			fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + ".tmp";
			if (remote) { const r = await fetch(`${at(rel)}?t=${Date.now()}`); if (!r.ok) throw new Error(`${rel}：HTTP ${r.status}`); await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmp)); } else fs.copyFileSync(at(rel), tmp);
			const got = fs.statSync(tmp).size; if (got !== bytes) { fs.rmSync(tmp); throw new Error(`${rel} の大きさが目録と違う（${got}・目録 ${bytes}）`); }
			fs.renameSync(tmp, file); return file;
		},
		async put(rel, file) {
			if (put) return put(rel, file);
			if (remote) throw new Error(`${dir} には書けない（鍵が無い）`);
			fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.copyFileSync(file, at(rel) + ".tmp"); fs.renameSync(at(rel) + ".tmp", at(rel));
		},
	};
}

/** R2 へ書く口（native-bucket の Bucket・50 MB 以上は分割で送る）。root＝"GIS/hpx/jtrial/world" */
export function r2Put({ api, root, apiKey }) {
	let b = null;
	return async (rel, file) => {
		const { Bucket } = await import("../../native-bucket/src/Bucket.ts");
		b ??= await Bucket(root, { baseUrl: `${api}/bucket/`, apiKey, silent: true, lazy: true }); b.retries = 8;
		const blob = await fs.openAsBlob(file, { type: rel.endsWith(".json") ? "application/json" : rel.endsWith(".glb") ? "model/gltf-binary" : rel.endsWith(".mlt") ? "application/octet-stream" : "application/vnd.pmtiles" });
		await b.put(rel, blob);
	};
}

/** 本体と差し替えを合わせて「いま地図に出ているタイル」を読む。read＝読む置き場・write＝書く置き場（省けば read）・parts＝小分けの写し */
export function openStore({ read, write = read, parts = null }) {
	let base = null, patch = null, patchPm = new Map(), basePm = new Map(), cover = new Set();
	const S = {
		read, write, parts,
		/** 差し替えの目録を読み直す */
		async refresh() {
			const j = await write.json(`${PATCH}/index.json`);
			if (j && j.made !== patch?.made) { patchPm = new Map(); cover = new Set(j.cover?.cells ?? []); }
			return patch = j;
		},
		get patchIndex() { return patch; },
		get cover() { return cover; },
		async baseIndex() { return base ??= await read.json(`${BASE}/index.json`); },
		/** npix のいまのタイル：{ bytes, from }。建物が無い所は bytes＝null */
		async tile(order, npix) {
			if (!patch) await S.refresh();
			const c = cellOf(order, npix);
			if (patch && patch.cover.order === order && cover.has(npix)) {
				const f = patch.faces.find(f => f.face === c.face); if (!f) return { bytes: null, from: PATCH };
				let pm = patchPm.get(c.face); if (!pm) { pm = await write.pmtiles(`${PATCH}/${f.file}`, patch.made); patchPm.set(c.face, pm); }
				return { bytes: (await pm.get(order, c.ix, c.iy))?.data ?? null, from: PATCH };
			}
			const b = await S.baseIndex(), f = b?.faces.find(f => f.face === c.face); if (!f) return { bytes: null, from: BASE };
			let pm = basePm.get(c.face); if (!pm) { pm = await read.pmtiles(`${BASE}/${f.file}`, b.made); basePm.set(c.face, pm); }
			return { bytes: (await pm.get(order, c.ix, c.iy))?.data ?? null, from: BASE };
		},
	};
	return S;
}
