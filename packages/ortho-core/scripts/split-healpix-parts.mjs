#!/usr/bin/env node
// 面ごとの PMTiles の束を、Norder P の升ごとの PMTiles（parts）に分けて、R2 で拠点のキャッシュに載る大きさにする（2026-12-26）。
// Kenji 2026-12-26「HF はそのままでいい。R2 に置いたら高速に動かしたい」：Cloudflare のキャッシュは 1 ファイル 512 MB まで（Free）。
//   数 GB の面は R2 の独自ドメインで直に配ると部分読みでも拠点に置かれず、毎回 R2 本体まで行く（東京 z15.5 で Worker 経由 4.2 秒 → R2 直 7.5 秒）。
// 焼き直さない：タイルのバイト列は元の束の中の形のまま写す（解かない・縮め直さない）。形は SPEC 6・7 節の parts と同じ：
//   face{f}.pmtiles ＝段 z < M のタイル・face{f}-{P}-{ix}-{iy}.pmtiles ＝段 z ≥ M で、(ix, iy) を z − P だけ右へずらすとその升になるタイル。M ＝ P。
//   目録（index.json）は元のまま、faces の大きさを書き直し、parts を足す。made は元のまま（版の印 ?v= は made とファイルの大きさから）。
// P は面ごとではなく束で 1 つ（目録が 1 つの order しか持たない）：一番大きい升・面のファイルが --max 未満になる最も小さい P。
//
// 使い方（repo の根から）:
//   node packages/ortho-core/scripts/split-healpix-parts.mjs --in=<元の束の置き場> --out=<出力> [--max=400] [--order=P] [--verify=2000] [面の番号 …]
//   面の番号を省くと目録の面を全部。--max は MB（既定 400＝512 MB に余裕）。--order で P を決め打ち。
// 入力：<in>/index.json ＋ <in>/face{f}.pmtiles。出力：<out>/face{f}.pmtiles・<out>/face{f}-{P}-{ix}-{iy}.pmtiles・<out>/index.json
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { deserializeDirectory, tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = path.resolve(opt("in", "")), OUT = path.resolve(opt("out", "")), MAX = +opt("max", 400) * 1e6, FIXED = opt("order", null), VERIFY = +opt("verify", 2000);
if (!opt("in", "") || !opt("out", "")) { console.error("--in と --out が要る"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
const idx = JSON.parse(readJson(path.join(IN, "index.json")));
const want = process.argv.slice(2).filter(a => /^\d+$/.test(a)).map(Number);
const faces = idx.faces.filter(f => !want.length || want.includes(f.face));
if (idx.parts) { console.error("この束はもう parts を持っている"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

function readJson(file) { const b = fs.readFileSync(file); return (b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b).toString("utf8"); }
function readAt(fd, off, len) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const k = fs.readSync(fd, b, got, len - got, off + got); if (!k) throw new Error("短い読み"); got += k; } return b; }
const TZ = [0]; for (let z = 0; z < 27; z++) TZ.push(TZ[z] + 4 ** z);   // 段 z の最初の tileId＝TZ[z]

/** 面のファイルの索引を全部読む（葉もたどる）→ 中身の在る項目の列 { id, run, off, len }（id の昇順）と頭 */
function readEntries(file) {
	const fd = fs.openSync(file, "r"), h = readAt(fd, 0, 127), dv = new DataView(h.buffer, h.byteOffset, 127), num = o => Number(dv.getBigUint64(o, true));
	const rootOff = num(8), rootLen = num(16), leafOff = num(40), dataOff = num(56), dirGz = h[97] === 2;
	const dir = (off, len) => deserializeDirectory(dirGz ? zlib.gunzipSync(readAt(fd, off, len)) : readAt(fd, off, len));
	const out = [];
	const walk = es => { for (const e of es) { if (e.runLength === 0) walk(dir(leafOff + e.offset, e.length)); else out.push({ id: e.tileId, run: e.runLength, off: dataOff + e.offset, len: e.length }); } };
	walk(dir(rootOff, rootLen));
	return { fd, header: h, entries: out };
}

/** 項目を (z, 升) ごとの連続区間に切る：段 z の中で、Norder P の升 1 つは長さ 4^(z−P) の揃った連続区間（Hilbert の性質）。cb(id0, n, z, key|null, off, len) */
function eachSpan(entries, P, cb) {
	for (const e of entries) {
		let a = e.id; const end = e.id + e.run;
		while (a < end) {
			let z = 0; while (TZ[z + 1] <= a) z++;
			let b = Math.min(end, TZ[z + 1]), key = null;
			if (z >= P) {
				const blk = 4 ** (z - P), rel = a - TZ[z], b2 = TZ[z] + (Math.floor(rel / blk) + 1) * blk; b = Math.min(b, b2);
				const [, x, y] = tileIdToZxy(a), s = 2 ** (z - P); key = `${Math.floor(x / s)}-${Math.floor(y / s)}`;
			}
			cb(a, b - a, z, key, e.off, e.len); a = b;
		}
	}
}

/** P ごとの一番大きいファイル（升・面）の見積り（同じ中身の重なりは数えすぎ＝大きめに出る） */
function sizesAt(entries, P) {
	const m = new Map(); let top = 0; const seen = new Set();
	eachSpan(entries, P, (_a, _n, _z, key, off, len) => { const k = key ?? "face", s = k + ":" + off; if (seen.has(s)) return; seen.add(s); if (key) m.set(key, (m.get(key) ?? 0) + len); else top += len; });
	return { top, max: Math.max(top, ...m.values()), parts: m.size };
}

// ── P を決める（束で 1 つ）──
const read = faces.map(f => ({ f, ...readEntries(path.join(IN, f.file)) }));
let P = FIXED != null ? +FIXED : null;
if (P == null) {
	for (let p = 1; p <= idx.maxOrder; p++) {
		const worst = Math.max(...read.map(r => sizesAt(r.entries, p).max));
		console.log(`P=${p}：一番大きいファイル ${(worst / 1e6).toFixed(0)} MB`);
		if (worst < MAX) { P = p; break; }
	}
	if (P == null) { console.error(`どの P でも ${MAX / 1e6} MB 未満にならない`); process.exit(1); }
}
console.log(`P=${P}（M=${P}）で分ける`);

// ── 書く：面のファイル（z < P）と升のファイル（z ≥ P）を 1 つずつ（同時に開くのは 1 つ＝ファイル数の上限に当たらない）──
const newFaces = [], partFiles = [];
for (const r of read) {
	const { f, fd, header, entries } = r, plain = header[98];
	const groups = new Map();   // key → [[id0, n, off, len], …]（id の昇順）
	eachSpan(entries, P, (a, n, _z, key, off, len) => { const k = key ?? ""; let g = groups.get(k); if (!g) groups.set(k, g = []); g.push([a, n, off, len]); });
	const name = idx.name ?? path.basename(IN), att = idx.attribution;
	for (const [k, spans] of [...groups].sort((x, y) => (x[0] === "" ? -1 : y[0] === "" ? 1 : 0))) {
		const file = k === "" ? `face${f.face}.pmtiles` : `face${f.face}-${P}-${k}.pmtiles`;
		const w = createFaceWriter(path.join(OUT, file), { face: f.face, idx, name, attribution: att, passthrough: plain });
		for (const [a, n, off, len] of spans) { const b = readAt(fd, off, len); for (let i = 0; i < n; i++) { const [z, x, y] = tileIdToZxy(a + i); await w.add(z, x, y, b); } }
		const res = await w.finish();
		if (k === "") newFaces.push({ face: f.face, file, tiles: res.tiles, bytes: res.bytes });
		else { const [ix, iy] = k.split("-").map(Number); partFiles.push({ face: f.face, ix, iy, file, tiles: res.tiles, bytes: res.bytes }); }
		if (res.bytes >= 512e6) console.warn(`⚠ ${file} が ${(res.bytes / 1e6).toFixed(0)} MB（512 MB 以上）`);
	}
	// 面の段（z < P）にタイルが 1 枚も無い束（建物＝Norder 12 だけ等）も、面は目録に残す（足しの束の「この面を持つか」の判定に使う）。ファイルは作らない＝読む側は z < M を頼まない
	if (!groups.has("")) newFaces.push({ face: f.face, file: `face${f.face}.pmtiles`, tiles: 0, bytes: 0 });
	fs.closeSync(fd);
	console.log(`面 ${f.face}：升 ${groups.size - (groups.has("") ? 1 : 0)} 個（${sec()} 秒）`);
}

// ── 読み戻し：無作為の tileId を元の束と新しい束で突き合わせる ──
if (VERIFY > 0) {
	const open = new Map(), get = file => { let p = open.get(file); if (!p) { p = openPm(path.join(OUT, file)); open.set(file, p); } return p; };
	let bad = 0, n = 0;
	for (const r of read) {
		const src = openPm(path.join(IN, r.f.file)), es = r.entries;
		for (let i = 0; i < Math.ceil(VERIFY / read.length); i++) {
			const e = es[Math.floor(Math.random() * es.length)], id = e.id + Math.floor(Math.random() * e.run), [z, x, y] = tileIdToZxy(id);
			const s = 2 ** Math.max(0, z - P), file = z < P ? `face${r.f.face}.pmtiles` : `face${r.f.face}-${P}-${Math.floor(x / s)}-${Math.floor(y / s)}.pmtiles`;
			const a = src.getTile(z, x, y), b = get(file).getTile(z, x, y); n++;
			if (!a || !b || Buffer.compare(a, b) !== 0) { bad++; if (bad < 5) console.error(`✗ ${z}/${x}/${y}`); }
		}
		src.close();
	}
	for (const p of open.values()) p.close();
	console.log(`読み戻し ${n} 枚：違い ${bad}`);
	if (bad) process.exit(1);
}

const all = [...newFaces, ...partFiles];
const out = { ...idx, faces: newFaces.map(({ face, file, tiles, bytes }) => ({ face, file, tiles, bytes })), parts: { order: P, minOrder: P, files: partFiles }, tiles: all.reduce((s, f) => s + f.tiles, 0), bytes: all.reduce((s, f) => s + f.bytes, 0) };
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(out));
const big = all.reduce((m, f) => Math.max(m, f.bytes), 0);
console.log(`済み：面 ${newFaces.length}・升 ${partFiles.length}・一番大きい ${(big / 1e6).toFixed(0)} MB・計 ${(out.bytes / 1e9).toFixed(2)} GB（${sec()} 秒）`);
