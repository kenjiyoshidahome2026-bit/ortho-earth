// 面 1 つの PMTiles（HEALPix の面・v3）を、タイルを番号（tileId）の昇順に 1 枚ずつ足して書く書き手（2026-12-19・pack-healpix-pmtiles.mjs から切り出し）。
//   ・中身は仮のファイル（<出力>.data）へ足していき、finish() で頭（ヘッダ・索引・メタ）＋中身の順に書き出す＝面が十数 GB でも記憶に載せない
//   ・同じ中身は 1 つだけ格納する（sha1＋長さ）・続く番号で同じ中身は runLength にまとめる
//   ・タイルの山（1 枚 1 ファイル）を作らずに、統合・直し込みから直に束ねるための口（merge-lod2-buildings・repair-merged-overture → assemble-face）
//   const w = createFaceWriter(file, { face, format, layers, extent, name, attribution, idx }); await w.add(z, x, y, bytes); …; const r = await w.finish();
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { serializeDirectory, deserializeDirectory, zxyToTileId } from "../../../geopbf/src/convert/pmtiles.ts";
import { hpxFaceWindow } from "../../src/healpixvt.ts";

export const gz = u8 => new Promise((ok, ng) => zlib.gzip(u8, (e, b) => e ? ng(e) : ok(b)));
const u64 = (dv, o, v) => dv.setBigUint64(o, BigInt(v), true);

export async function dirs(entries) {   // → { root, leaves }（root は 16 KB − 頭 に収める・収まらなければ葉に分ける）
	const ROOT_MAX = 16384 - 127, rootOnly = await gz(serializeDirectory(entries));
	if (rootOnly.length <= ROOT_MAX) return { root: rootOnly, leaves: Buffer.alloc(0) };
	for (let leafSize = 4096; ; leafSize *= 2) {
		const rootEntries = [], parts = []; let off = 0;
		for (let i = 0; i < entries.length; i += leafSize) { const b = await gz(serializeDirectory(entries.slice(i, i + leafSize))); rootEntries.push({ tileId: entries[i].tileId, offset: off, length: b.length, runLength: 0 }); parts.push(b); off += b.length; }
		const rb = await gz(serializeDirectory(rootEntries));
		if (rb.length <= ROOT_MAX) return { root: rb, leaves: Buffer.concat(parts) };
	}
}

/**
 * idx＝タイルの山の index.json に相当するもの（format・layers・extent・width・kind・encoding・tol・…）。画像（png／jpg／webp）と hpxd は gzip を掛けない
 * name・attribution は束のメタへ
 * passthrough＝足すバイト列がもう束の中の形（読んだ束のタイルの圧縮のまま）＝縮め直さない。値は頭のタイル圧縮の番号（1＝なし・2＝gzip）＝元の束の頭 [98] を渡す（split-healpix-parts）
 */
export function createFaceWriter(file, { face, idx, name, attribution, passthrough }) {
	const RTYPE = { png: 2, jpg: 3, jpeg: 3, webp: 4, hpxd: 0 }[idx.format], RASTER = RTYPE !== undefined, tileGz = passthrough || RASTER ? async u8 => u8 : gz;
	const dataTmp = file + ".data", dfd = fs.openSync(dataTmp, "w");
	const place = new Map(), entries = []; let dataLen = 0, contents = 0, n = 0, raw = 0, zmin = 99, zmax = 0, lastId = -1, pend = [];
	async function flush() {   // 512 枚ずつまとめて gzip（並べて）→ 足す
		const batch = pend; pend = [];
		const keys = batch.map(t => crypto.createHash("sha1").update(t.data).digest("base64") + t.data.length);
		const comps = await Promise.all(batch.map((t, j) => place.has(keys[j]) || keys.indexOf(keys[j]) < j ? null : tileGz(t.data)));
		for (let j = 0; j < batch.length; j++) {
			raw += batch[j].data.length;
			let rec = place.get(keys[j]);
			if (!rec) { const b = comps[j]; rec = { offset: dataLen, length: b.length }; place.set(keys[j], rec); fs.writeSync(dfd, b); dataLen += b.length; contents++; }
			const prev = entries[entries.length - 1];
			if (prev && prev.offset === rec.offset && prev.length === rec.length && prev.tileId + prev.runLength === batch[j].id) prev.runLength++;
			else entries.push({ tileId: batch[j].id, offset: rec.offset, length: rec.length, runLength: 1 });
		}
	}
	return {
		/** タイルを足す（tileId の昇順・同じ番号は 2 度足さない） */
		async add(z, x, y, data) {
			const id = zxyToTileId(z, x, y);
			if (id <= lastId) throw new Error(`タイルの順が逆か重なっている：${z}/${x}/${y}（${id} ≤ ${lastId}）`);
			lastId = id; n++; if (z < zmin) zmin = z; if (z > zmax) zmax = z;
			pend.push({ id, data }); if (pend.length >= 512) await flush();
		},
		get count() { return n; },
		/** 頭を組んで書き出す。返り＝{ file, tiles, bytes, contents, raw, zmin, zmax } */
		async finish() {
			if (pend.length) await flush();
			fs.closeSync(dfd);
			if (!n) { fs.rmSync(dataTmp); throw new Error(`タイルが 1 枚も無い：${file}`); }
			const w = hpxFaceWindow(face), bounds = [w[0] > 180 ? w[0] - 360 : w[0], w[1], w[2] > 180 ? w[2] - 360 : w[2], w[3]];   // 面を含む経緯度の窓（目安・メルカトルの範囲ではない）
			const meta = {
				name, format: RASTER ? idx.format : idx.format === "mlt" ? "mlt" : "pbf", type: "overlay", attribution, minzoom: zmin, maxzoom: zmax,
				vector_layers: (idx.layers ?? []).map(id => ({ id, fields: {}, minzoom: zmin, maxzoom: zmax })),
				// ★メルカトルではない：z＝Norder・x＝面の中の ix・y＝面の中の iy（北西向きに増える＝y を反転しない）。タイルの中の座標は面の (x, y)・y が上向き（docs/design/healpix.md §1・§5）
				healpix: RASTER
					// 画像＝列が ix・行が iy（行 0 が iy の小さい側＝標高の altpbf タイルと同じ向き）。kind／encoding は index.json から（標高＝raster-dem・mapbox）
					? { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", width: idx.width ?? 512, col: "ix", row: "iy", ...(idx.kind ? { kind: idx.kind } : {}), ...(idx.encoding ? { encoding: idx.encoding } : {}), ...(idx.tol != null ? { tol: idx.tol } : {}), ...(idx.fine ? { fine: idx.fine } : {}), ...(idx.rootOrder != null ? { rootOrder: idx.rootOrder } : {}) }
					: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", extent: idx.extent ?? 4096, tileY: "up" },
			};
			const { root, leaves } = await dirs(entries), metaBytes = await gz(Buffer.from(JSON.stringify(meta)));
			const rootOff = 127, metaOff = rootOff + root.length, leafOff = metaOff + metaBytes.length, dataOff = leafOff + leaves.length;
			const header = Buffer.alloc(127), dv = new DataView(header.buffer, header.byteOffset, 127);
			header.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73], 0); header[7] = 3;
			u64(dv, 8, rootOff); u64(dv, 16, root.length); u64(dv, 24, metaOff); u64(dv, 32, metaBytes.length); u64(dv, 40, leafOff); u64(dv, 48, leaves.length); u64(dv, 56, dataOff); u64(dv, 64, dataLen);
			u64(dv, 72, n); u64(dv, 80, entries.length); u64(dv, 88, contents);
			header[96] = 1; header[97] = 2; header[98] = passthrough || (RASTER ? 1 : 2); header[99] = RASTER ? RTYPE : idx.format === "mlt" ? 6 : 1; header[100] = zmin; header[101] = zmax;
			const e7 = v => Math.round(v * 1e7);
			dv.setInt32(102, e7(bounds[0]), true); dv.setInt32(106, e7(bounds[1]), true); dv.setInt32(110, e7(bounds[2]), true); dv.setInt32(114, e7(bounds[3]), true);
			header[118] = zmin; dv.setInt32(119, e7((bounds[0] + bounds[2]) / 2), true); dv.setInt32(123, e7((bounds[1] + bounds[3]) / 2), true);
			const ofd = fs.openSync(file, "w");
			for (const b of [header, root, metaBytes, leaves]) fs.writeSync(ofd, b);
			{ const ifd = fs.openSync(dataTmp, "r"), buf = Buffer.alloc(64 << 20); for (;;) { const k = fs.readSync(ifd, buf, 0, buf.length, null); if (!k) break; fs.writeSync(ofd, buf, 0, k); } fs.closeSync(ifd); }
			fs.closeSync(ofd); fs.rmSync(dataTmp);
			return { file, tiles: n, bytes: dataOff + dataLen, contents, raw, zmin, zmax };
		},
	};
}

function readAt(fd, off, len) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const k = fs.readSync(fd, b, got, len - got, off + got); if (!k) throw new Error("短い読み"); got += k; } return b; }
/** 読み戻し用の小さな読み手（同期・ファイルを丸ごと読まない） */
export function openPm(file) {
	const fd = fs.openSync(file, "r"), h = readAt(fd, 0, 127), dv = new DataView(h.buffer, h.byteOffset, 127), num = o => Number(dv.getBigUint64(o, true));
	const rootOff = num(8), rootLen = num(16), metaOff = num(24), metaLen = num(32), leafOff = num(40), dataOff = num(56), plain = h[98] === 1;   // タイルの圧縮＝none（画像・mlt convert の出力によっては）
	const root = deserializeDirectory(zlib.gunzipSync(readAt(fd, rootOff, rootLen))), metadata = JSON.parse(zlib.gunzipSync(readAt(fd, metaOff, metaLen)).toString("utf8")), leafCache = new Map();
	const find = (es, id) => { let lo = 0, hi = es.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (es[m].tileId > id) hi = m - 1; else lo = m + 1; } return hi >= 0 ? es[hi] : null; };
	const getTile = (z, x, y) => {
		const id = zxyToTileId(z, x, y); let es = root;
		for (let depth = 0; depth < 4; depth++) {
			const e = find(es, id); if (!e) return null;
			if (e.runLength === 0) { let l = leafCache.get(e.offset); if (!l) { l = deserializeDirectory(zlib.gunzipSync(readAt(fd, leafOff + e.offset, e.length))); if (leafCache.size > 64) leafCache.clear(); leafCache.set(e.offset, l); } es = l; continue; }
			return id < e.tileId + e.runLength ? (plain ? readAt(fd, dataOff + e.offset, e.length) : zlib.gunzipSync(readAt(fd, dataOff + e.offset, e.length))) : null;
		}
		return null;
	};
	return { header: h, metadata, getTile, close: () => fs.closeSync(fd) };
}
