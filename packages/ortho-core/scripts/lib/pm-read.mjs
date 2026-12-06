// PMTiles v3 の小さな読み手（焼き手用・Node）。手元のファイルでも https の Range でも同じ口で引く。
// has(z, x, y)＝索引だけを見る（中身は取らない＝海のタイルを取りに行かずに飛ばせる）・get(z, x, y)＝中身のバイト列（タイルの圧縮が gzip なら解く）。
import fs from "node:fs";
import zlib from "node:zlib";
import { deserializeDirectory, zxyToTileId } from "../../../geopbf/src/convert/pmtiles.ts";

export async function openPMTiles(src, { retries = 6, timeoutMs = 120_000 } = {}) {
	const remote = /^https?:\/\//.test(src), fd = remote ? null : fs.openSync(src, "r");
	let fetched = 0, requests = 0;
	async function readAt(off, len) {
		if (!remote) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, off + got); if (!n) throw new Error("短い読み"); got += n; } return b; }
		for (let i = 0; ; i++) {
			try {
				const res = await fetch(src, { headers: { Range: `bytes=${off}-${off + len - 1}` }, signal: AbortSignal.timeout(timeoutMs) });   // つながったまま返らない接続で止まらない
				if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
				const b = Buffer.from(await res.arrayBuffer());
				if (b.length !== len) throw new Error(`長さ ${b.length}（${len} のはず）`);
				fetched += len; requests++;
				return b;
			} catch (e) { if (i >= retries) throw e; await new Promise(r => setTimeout(r, 500 * 2 ** i)); }
		}
	}
	const h = await readAt(0, 127), dv = new DataView(h.buffer, h.byteOffset, 127), n = o => Number(dv.getBigUint64(o, true));
	if (h.subarray(0, 7).toString() !== "PMTiles" || h[7] !== 3) throw new Error(`${src}: PMTiles v3 ではない`);
	const header = { rootOff: n(8), rootLen: n(16), metaOff: n(24), metaLen: n(32), leafOff: n(40), leafLen: n(48), dataOff: n(56), dataLen: n(64), addressed: n(72), entries: n(80), contents: n(88), internal: h[97], tileComp: h[98], tileType: h[99], minZoom: h[100], maxZoom: h[101] };
	const unz = b => header.internal === 2 ? zlib.gunzipSync(b) : b;
	const root = deserializeDirectory(unz(await readAt(header.rootOff, header.rootLen)));
	const leaves = new Map();   // 葉の索引（offset → Promise<entries>）。全部で数 MB＝捨てない
	const leaf = e => { let p = leaves.get(e.offset); if (!p) { p = readAt(header.leafOff + e.offset, e.length).then(b => deserializeDirectory(unz(b))); leaves.set(e.offset, p); } return p; };
	const find = (es, id) => { let lo = 0, hi = es.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (es[m].tileId > id) hi = m - 1; else lo = m + 1; } return hi >= 0 ? es[hi] : null; };
	async function entry(z, x, y) {
		const id = zxyToTileId(z, x, y); let es = root;
		for (let depth = 0; depth < 4; depth++) {
			const e = find(es, id); if (!e) return null;
			if (e.runLength === 0) { es = await leaf(e); continue; }
			return id < e.tileId + e.runLength ? e : null;
		}
		return null;
	}
	return {
		header,
		has: async (z, x, y) => !!(await entry(z, x, y)),
		/** 中身と、格納の鍵（offset＝同じ中身の使い回しを数え分ける） */
		async get(z, x, y) {
			const e = await entry(z, x, y); if (!e) return null;
			const b = await readAt(header.dataOff + e.offset, e.length);
			return { data: header.tileComp === 2 ? zlib.gunzipSync(b) : b, offset: e.offset, length: e.length };
		},
		/** 全部のタイルの番号（tileId の昇順・同じ中身の繰り返しは広げる）。索引だけを読む */
		async list() {
			const out = [];
			const walk = async es => { for (const e of es) { if (e.runLength === 0) await walk(await leaf(e)); else for (let k = 0; k < e.runLength; k++) out.push(e.tileId + k); } };
			await walk(root);
			return out;
		},
		stats: () => ({ fetched, requests }),
		close() { if (fd !== null) fs.closeSync(fd); },
	};
}
