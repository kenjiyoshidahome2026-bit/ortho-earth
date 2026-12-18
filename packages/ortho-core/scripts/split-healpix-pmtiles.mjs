#!/usr/bin/env node
// EqualTiles の面ごとの PMTiles（pack-healpix-pmtiles.mjs の出力）から、層を別の束へ抜き出す（2026-12-05・建物を基図の束から分ける）。
// Kenji（2026-12-05）「建物を基図から分離するのはどうでしょう？」→「是非やりましょう」。
//   目的：建物だけを差し替えられる（日本は PLATEAU、海外は Overture など）・建物の段（Norder 12）より引いた所では建物の束を読まない・基図の束が軽くなる。
// 焼き直さない：MVT はタイル＝層（field 3）の並び。層のバイト列をそのまま 2 つに分けるだけ（解読も符号化もしない）＝中身は 1 ビットも変わらない。
//   抜く層を持たないタイルは、gzip 済みのバイト列をそのまま写す（縮め直さない）。
//
// 使い方（repo の根から）:
//   node packages/ortho-core/scripts/split-healpix-pmtiles.mjs --in=bake-out/hpx/world-h/pm --base=bake-out/hpx/world-base/pm --out=bake-out/hpx/world-bld/pm [--layers=buildings] [--verify=2000] 0 1 2 …
//   面の番号を省くと --in にある面を全部。済んだ面（両方の出力に face{f}.pmtiles と index-face{f}.json が在る）は飛ばす。
// 入力：<in>/face{f}.pmtiles ＋ <in>/index-face{f}.json（または <in>/index.json）
// 出力：<base>/face{f}.pmtiles ＋ index-face{f}.json（抜いた層の無い基図）・<out>/face{f}.pmtiles ＋ index-face{f}.json（抜いた層だけ）。
//   最後に両方へ、そこに在る面を全部まとめた index.json（made＝今・読み口の ?v= が変わる＝エッジの古い区間と混ざらない）。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { serializeDirectory, deserializeDirectory, zxyToTileId, tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = path.resolve(ROOT, opt("in", "bake-out/hpx/world-h/pm")), BASE = path.resolve(ROOT, opt("base", "bake-out/hpx/world-base/pm")), OUT = path.resolve(ROOT, opt("out", "bake-out/hpx/world-bld/pm"));
const TAKE = new Set(opt("layers", "buildings").split(",")), VERIFY = +opt("verify", 2000), BATCH = 4096;
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);

// ── MVT の層を分ける（protobuf の頭だけ読む）──
function varint(b, p) { let v = 0, s = 0, c; do { c = b[p.i++]; v += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80); return v; }
/** タイル → 層ごとの { name, bytes（field 3 の頭も含む生のバイト列）}。層でない頭は name null で残す */
export function mvtLayers(buf) {
	const out = [], p = { i: 0 };
	while (p.i < buf.length) {
		const start = p.i, key = varint(buf, p), wt = key & 7, field = key >>> 3;
		let body = null;
		if (wt === 2) { const len = varint(buf, p); body = [p.i, p.i + len]; p.i += len; }
		else if (wt === 0) varint(buf, p);
		else if (wt === 1) p.i += 8;
		else if (wt === 5) p.i += 4;
		else throw new Error(`mvt: wire type ${wt}`);
		let name = null;
		if (field === 3 && body) {   // Layer：name＝field 1（string）
			const q = { i: body[0] };
			while (q.i < body[1]) {
				const k = varint(buf, q), w = k & 7;
				if (k === 0x0a) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); break; }
				if (w === 2) q.i += varint(buf, q); else if (w === 0) varint(buf, q); else if (w === 1) q.i += 8; else if (w === 5) q.i += 4; else break;
			}
		}
		out.push({ name, bytes: buf.subarray(start, p.i) });
	}
	return out;
}

/** MLT（PMTiles の tile type 6）のタイル → 層ごとの { name, bytes }（2026-12-12・新版の基図は MLT）。MLT のタイルは [長さ][タグ][層名の長さ][層名]… のブロックの並び
 *  ＝MVT と同じく頭だけ見て丸ごと写せる（解読も符号化もしない）。タグ 1・2 が層（埋め込みメタ付き）・他のブロックは name null で基図側に残す */
export function mltLayers(buf) {
	const out = [], p = { i: 0 };
	while (p.i < buf.length) {
		const start = p.i, len = varint(buf, p), body = p.i, end = body + len;
		if (end > buf.length) throw new Error(`mlt: block overruns tile (${end} > ${buf.length})`);
		const q = { i: body }, tag = varint(buf, q);
		let name = null;
		if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); }
		out.push({ name, bytes: buf.subarray(start, end) }); p.i = end;
	}
	return out;
}
let layersOf = mvtLayers;   // 入力の束の tile type で決める（splitFace の頭）

// ── PMTiles を読む（索引を順に辿る）──
function readAt(fd, off, len) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, off + got); if (!n) throw new Error("短い読み"); got += n; } return b; }
export function openPm(file) {
	const fd = fs.openSync(file, "r"), header = readAt(fd, 0, 127), dv = new DataView(header.buffer, header.byteOffset, 127), n = o => Number(dv.getBigUint64(o, true));
	const h = { rootOff: n(8), rootLen: n(16), metaOff: n(24), metaLen: n(32), leafOff: n(40), leafLen: n(48), dataOff: n(56), dataLen: n(64), tileComp: header[98] };
	if (header.toString("latin1", 0, 7) !== "PMTiles" || header[7] !== 3) throw new Error(`PMTiles v3 ではない：${file}`);
	if (h.tileComp !== 2) throw new Error(`タイルが gzip ではない（${h.tileComp}）：${file}`);
	const root = deserializeDirectory(zlib.gunzipSync(readAt(fd, h.rootOff, h.rootLen))), metadata = JSON.parse(zlib.gunzipSync(readAt(fd, h.metaOff, h.metaLen)).toString("utf8"));
	/** 葉まで辿った索引の行を順に（tileId の昇順） */
	function* entries(es = root, depth = 0) {
		for (const e of es) {
			if (e.runLength === 0) { if (depth > 3) throw new Error("索引が深すぎる"); yield* entries(deserializeDirectory(zlib.gunzipSync(readAt(fd, h.leafOff + e.offset, e.length))), depth + 1); }
			else yield e;
		}
	}
	const leafCache = new Map();
	const find = (es, id) => { let lo = 0, hi = es.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (es[m].tileId > id) hi = m - 1; else lo = m + 1; } return hi >= 0 ? es[hi] : null; };
	/** (z, x, y) → 解いたタイル（無ければ null） */
	const getTile = (z, x, y) => {
		const id = zxyToTileId(z, x, y); let es = root;
		for (let depth = 0; depth < 4; depth++) {
			const e = find(es, id); if (!e) return null;
			if (e.runLength === 0) { let l = leafCache.get(e.offset); if (!l) { l = deserializeDirectory(zlib.gunzipSync(readAt(fd, h.leafOff + e.offset, e.length))); if (leafCache.size > 64) leafCache.clear(); leafCache.set(e.offset, l); } es = l; continue; }
			return id < e.tileId + e.runLength ? zlib.gunzipSync(readAt(fd, h.dataOff + e.offset, e.length)) : null;
		}
		return null;
	};
	return { fd, h, header, metadata, entries, getTile, readData: (off, len) => readAt(fd, h.dataOff + off, len), close: () => fs.closeSync(fd) };
}

// ── PMTiles を書く（pack-healpix-pmtiles.mjs と同じ流し書き：中身は仮のファイルへ足し、最後に頭・索引・メタ＋中身）──
const gz = u8 => new Promise((ok, ng) => zlib.gzip(u8, (e, b) => e ? ng(e) : ok(b)));
async function dirs(entries) {
	const ROOT_MAX = 16384 - 127, rootOnly = await gz(serializeDirectory(entries));
	if (rootOnly.length <= ROOT_MAX) return { root: rootOnly, leaves: Buffer.alloc(0) };
	for (let leafSize = 4096; ; leafSize *= 2) {
		const rootEntries = [], parts = []; let off = 0;
		for (let i = 0; i < entries.length; i += leafSize) { const b = await gz(serializeDirectory(entries.slice(i, i + leafSize))); rootEntries.push({ tileId: entries[i].tileId, offset: off, length: b.length, runLength: 0 }); parts.push(b); off += b.length; }
		const rb = await gz(serializeDirectory(rootEntries));
		if (rb.length <= ROOT_MAX) return { root: rb, leaves: Buffer.concat(parts) };
	}
}
/** tileId → z（tileId は z の小さい順に (4^z−1)/3 から） */
const zOf = id => { let z = 0, acc = 0; while (acc + 4 ** z <= id) { acc += 4 ** z; z++; } return z; };
function createWriter(file) {
	const tmp = file + ".data", dfd = fs.openSync(tmp, "w"), place = new Map(), entries = [];
	let dataLen = 0, contents = 0, tiles = 0, zmin = 99, zmax = -1;
	return {
		get tiles() { return tiles; },
		/** key＝中身の印（同じ中身は 1 回だけ置く）・gzipped＝置くバイト列 */
		add(tileId, key, gzipped) {
			let rec = place.get(key);
			if (!rec) { rec = { offset: dataLen, length: gzipped.length }; place.set(key, rec); fs.writeSync(dfd, gzipped); dataLen += gzipped.length; contents++; }
			const prev = entries[entries.length - 1];
			if (prev && prev.offset === rec.offset && prev.length === rec.length && prev.tileId + prev.runLength === tileId) prev.runLength++;
			else entries.push({ tileId, offset: rec.offset, length: rec.length, runLength: 1 });
			tiles++;
		},
		async finish(srcHeader, meta) {
			fs.closeSync(dfd);
			for (const e of [entries[0], entries[entries.length - 1]]) if (e) { const a = zOf(e.tileId), b = zOf(e.tileId + e.runLength - 1); zmin = Math.min(zmin, a); zmax = Math.max(zmax, b); }
			if (!entries.length) { fs.rmSync(tmp); return null; }
			meta = { ...meta, minzoom: zmin, maxzoom: zmax, vector_layers: (meta.vector_layers ?? []).map(l => ({ ...l, minzoom: zmin, maxzoom: zmax })) };
			const { root, leaves } = await dirs(entries), metaBytes = await gz(Buffer.from(JSON.stringify(meta)));
			const rootOff = 127, metaOff = rootOff + root.length, leafOff = metaOff + metaBytes.length, dataOff = leafOff + leaves.length;
			const header = Buffer.from(srcHeader), dv = new DataView(header.buffer, header.byteOffset, 127), u64 = (o, v) => dv.setBigUint64(o, BigInt(v), true);
			u64(8, rootOff); u64(16, root.length); u64(24, metaOff); u64(32, metaBytes.length); u64(40, leafOff); u64(48, leaves.length); u64(56, dataOff); u64(64, dataLen);
			u64(72, tiles); u64(80, entries.length); u64(88, contents);
			header[96] = 1; header[100] = zmin; header[101] = zmax; header[118] = zmin;   // 96＝clustered（tileId の順に書いた）
			const ofd = fs.openSync(file, "w");
			for (const b of [header, root, metaBytes, leaves]) fs.writeSync(ofd, b);
			{ const ifd = fs.openSync(tmp, "r"), buf = Buffer.alloc(64 << 20); for (;;) { const n = fs.readSync(ifd, buf, 0, buf.length, null); if (!n) break; fs.writeSync(ofd, buf, 0, n); } fs.closeSync(ifd); }
			fs.closeSync(ofd); fs.rmSync(tmp);
			return { tiles, contents, bytes: dataOff + dataLen, zmin, zmax };
		},
	};
}

function readIndex(dir, face) {
	const p = path.join(dir, `index-face${face}.json`);
	if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
	const all = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
	return { ...all, faces: all.faces.filter(f => f.face === face) };
}

export async function splitFace(face) {
	const src = path.join(IN, `face${face}.pmtiles`), idx = readIndex(IN, face), r = openPm(src);
	layersOf = r.header[99] === 6 ? mltLayers : mvtLayers;   // tile type：1＝MVT・6＝MLT
	const bw = createWriter(path.join(BASE, `face${face}.pmtiles`)), ow = createWriter(path.join(OUT, `face${face}.pmtiles`));
	const byOffset = new Map();   // 元の中身（offset）→ { base: [key, gz] | null, take: [key, gz] | null }＝同じ中身を何度も分けない
	let seen = 0, split = 0, rawTake = 0;
	const pending = [];
	const flush = async () => {
		// まだ分けていない中身を読んで、層を分けて縮める（gzip は libuv の働き手で並ぶ）
		const todo = [...new Set(pending.filter(e => !byOffset.has(e.offset)).map(e => e.offset))].map(off => pending.find(e => e.offset === off));
		await Promise.all(todo.map(async e => {
			const comp = r.readData(e.offset, e.length), raw = zlib.gunzipSync(comp), ls = layersOf(raw);
			const take = ls.filter(l => l.name !== null && TAKE.has(l.name)), keep = ls.filter(l => !(l.name !== null && TAKE.has(l.name)));
			const key = b => crypto.createHash("sha1").update(b).digest("base64") + b.length;
			if (!take.length) { byOffset.set(e.offset, { base: [key(raw), comp], take: null }); return; }
			split++;
			const tb = Buffer.concat(take.map(l => l.bytes)), kb = Buffer.concat(keep.map(l => l.bytes));
			rawTake += tb.length;
			const [tg, kg] = await Promise.all([gz(tb), kb.length ? gz(kb) : null]);
			byOffset.set(e.offset, { base: kb.length ? [key(kb), kg] : null, take: [key(tb), tg] });
		}));
		for (const e of pending) {
			const s = byOffset.get(e.offset);
			for (let k = 0; k < e.runLength; k++) { if (s.base) bw.add(e.tileId + k, s.base[0], s.base[1]); if (s.take) ow.add(e.tileId + k, s.take[0], s.take[1]); }
		}
		// 覚えは中身の印と縮めたバイト列＝大きい。続けて同じ中身（海の run など）が来るのは近くだけ＝溜まり過ぎたら捨てる
		if (byOffset.size > 20000) byOffset.clear();
		pending.length = 0;
	};
	for (const e of r.entries()) {
		pending.push(e); seen += e.runLength;
		if (pending.length >= BATCH) { await flush(); if (seen % (BATCH * 64) < BATCH) process.stdout.write(`\r  面 ${face}：${seen} 枚・建物のタイル ${split}・${sec()} 秒   `); }
	}
	await flush();
	const keepLayers = (idx.layers ?? []).filter(l => !TAKE.has(l)), takeLayers = (idx.layers ?? []).filter(l => TAKE.has(l));
	const meta = r.metadata, vl = meta.vector_layers ?? [];
	const bm = await bw.finish(r.header, { ...meta, name: `${meta.name ?? "EqualTiles"} (without ${[...TAKE].join(",")})`, vector_layers: vl.filter(l => !TAKE.has(l.id)) });
	const om = await ow.finish(r.header, { ...meta, name: `${meta.name ?? "EqualTiles"} (${[...TAKE].join(",")})`, vector_layers: vl.filter(l => TAKE.has(l.id)) });
	const made = new Date().toISOString(), common = { made, lat: idx.lat ?? "geodetic", source: idx.source, attribution: idx.attribution, extent: idx.extent, ...(idx.format ? { format: idx.format } : {}), ...(idx.levels ? { levels: idx.levels } : {}) };   // 形式と段の持ち方も写す（落とすと読み手が MVT と思って何も描かない・2026-12-13）
	const write = (dir, m, layers) => m && fs.writeFileSync(path.join(dir, `index-face${face}.json`), JSON.stringify({ ...common, layers, minOrder: m.zmin, maxOrder: m.zmax, faces: [{ face, file: `face${face}.pmtiles`, tiles: m.tiles, bytes: m.bytes }], tiles: m.tiles, bytes: m.bytes }) + "\n");
	write(BASE, bm, keepLayers); write(OUT, om, takeLayers);
	if (!om) fs.writeFileSync(path.join(OUT, `face${face}.none`), "");   // 抜く層の無い面＝束を作らない（済みの印だけ）
	const inBytes = fs.statSync(src).size;
	console.log(`\r  面 ${face}：${seen} 枚（建物入り ${split}）・元 ${(inBytes / 1e6).toFixed(1)} MB → 基図 ${bm ? (bm.bytes / 1e6).toFixed(1) : 0} MB（${bm?.tiles ?? 0} 枚・Norder ${bm?.zmin}..${bm?.zmax}）＋ ${[...TAKE]} ${om ? (om.bytes / 1e6).toFixed(1) : 0} MB（${om?.tiles ?? 0} 枚・Norder ${om?.zmin}..${om?.zmax}・解いて ${(rawTake / 1e6).toFixed(0)} MB）・${sec()} 秒`);
	if (VERIFY > 0) verify(face, r, seen);
	r.close();
}

/** 読み戻し：無作為の VERIFY 枚の元のタイルの層が、基図と抜いた束の層を合わせた物とバイト単位で同じか（順は問わない）。抜いた束に他の層が無いか */
function verify(face, r, total) {
	const b = fs.existsSync(path.join(BASE, `face${face}.pmtiles`)) ? openPm(path.join(BASE, `face${face}.pmtiles`)) : null, o = fs.existsSync(path.join(OUT, `face${face}.pmtiles`)) ? openPm(path.join(OUT, `face${face}.pmtiles`)) : null;
	// 索引から無作為に選ぶ（run の中も）。元の全部を記憶に持たない＝貯水池抜き取り
	const pick = []; let i = 0, seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
	for (const e of r.entries()) for (let k = 0; k < e.runLength; k++, i++) { const id = e.tileId + k; if (pick.length < VERIFY) pick.push(id); else { const j = Math.floor(rnd() * (i + 1)); if (j < VERIFY) pick[j] = id; } }
	let bad = 0, withTake = 0;
	const sig = ls => ls.map(l => l.bytes.toString("base64")).sort().join("|");
	for (const id of pick) {
		const [z, x, y] = tileIdToZxy(id), orig = r.getTile(z, x, y), bt = b?.getTile(z, x, y) ?? null, ot = o?.getTile(z, x, y) ?? null;
		const ol = ot ? layersOf(ot) : [], bl = bt ? layersOf(bt) : [];
		if (ol.length) withTake++;
		const ok = orig && sig(layersOf(orig)) === sig([...bl, ...ol]) && ol.every(l => TAKE.has(l.name)) && bl.every(l => !TAKE.has(l.name));
		if (!ok) { bad++; if (bad < 4) console.error(`    ✗ 面 ${face} の ${z}/${x}/${y} が合わない`); }
	}
	console.log(`    読み戻し：${pick.length} 枚（うち ${[...TAKE]} あり ${withTake}）中 違い ${bad}（元 ${total} 枚）`);
	b?.close(); o?.close();
	if (bad) { console.error("読み戻しが合わない＝止める"); process.exit(1); }
}

function combine(dir) {
	const parts = fs.readdirSync(dir).filter(n => /^index-face\d+\.json$/.test(n)).map(n => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"))).sort((a, b) => a.faces[0].face - b.faces[0].face);
	if (!parts.length) return;
	const faces = parts.flatMap(p => p.faces), tiles = faces.reduce((s, f) => s + f.tiles, 0), bytes = faces.reduce((s, f) => s + f.bytes, 0);
	const j = { made: new Date().toISOString(), lat: parts[0].lat ?? "geodetic", source: parts[0].source, attribution: parts[0].attribution, ...(parts[0].format ? { format: parts[0].format } : {}), ...(parts[0].levels ? { levels: parts[0].levels } : {}), layers: parts[0].layers, minOrder: Math.min(...parts.map(p => p.minOrder)), maxOrder: Math.max(...parts.map(p => p.maxOrder)), extent: parts[0].extent, faces, tiles, bytes };
	fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(j) + "\n");
	console.log(`[split] ${path.relative(ROOT, dir)}/index.json：面 ${faces.map(f => f.face).join(",")}・${(bytes / 1e9).toFixed(2)} GB・Norder ${j.minOrder}..${j.maxOrder}`);
}

const MAIN = !!process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (MAIN && !process.execArgv.some(a => a.startsWith("--max-old-space-size"))) {   // 面 0（約 600 万枚）の索引を記憶に持つ＝pack と同じく上限を上げて起こし直す
	const { spawnSync } = await import("node:child_process");
	const r = spawnSync(process.execPath, ["--max-old-space-size=24000", ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit" });
	process.exit(r.status ?? 1);
}
if (MAIN) {
	fs.mkdirSync(BASE, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
	let faces = process.argv.slice(2).filter(s => /^\d+$/.test(s)).map(Number);
	if (!faces.length) faces = fs.readdirSync(IN).map(n => /^face(\d+)\.pmtiles$/.exec(n)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
	console.log(`[split] ${path.relative(ROOT, IN)} → 基図 ${path.relative(ROOT, BASE)}・${[...TAKE]} ${path.relative(ROOT, OUT)}・面 ${faces.join(",")}`);
	for (const f of faces) {
		const done = d => fs.existsSync(path.join(d, `index-face${f}.json`));
		if (done(BASE) && (done(OUT) || fs.existsSync(path.join(OUT, `face${f}.none`)))) { console.log(`  面 ${f}：済み`); continue; }
		await splitFace(f);
	}
	combine(BASE); combine(OUT);
}
