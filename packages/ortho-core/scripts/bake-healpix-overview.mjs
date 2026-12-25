#!/usr/bin/env node
// 基図の束（MLT・段飛ばし N4〜N12）に、引いた地球用の粗い段（既定 N2 と N0）を足す（2026-12-25・Kenji「OSM の Norder 0 と 2 も作りませんか」→カード「今の束に足す」）。
//   元の PBF から焼き直さない：束に在る一番粗い段（--from＝既定 4）のタイルの面（陸 earth・水 water の多角形）を親のタイルへ寄せ、
//   境目を共有したまま溶かして間引き（lib/hpx-topo.mjs・粗い段の焼きと同じ許し＝512 px の 1 px・2×2 px 未満の島と穴を捨てる）、MLT にして面の束の頭に足す。
//   線（川）・道・緑・地名は粗い段に入れない。N0 は出来た N2 から同じように作る。
//   元のタイルはバイト列のまま写す（中身は 1 バイトも変えない）。目録は minOrder を 0 に・made を今に（読む側の ?v= の控えと混ざらない）・面の大きさを書き直す。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/bake-healpix-overview.mjs --in=<束の置き場（index.json と face*.pmtiles）> --out=<置き場>
//        [--from=4] [--orders=2,0] [--layers=earth,water] [--faces=0,1,…] [--mlt=<mlt の実行ファイル>] [--check=500]
//   mlt＝Rust の `mlt convert`（pack-healpix-pmtiles.mjs --mlt と同じ・--profile web --tile-compression gzip --verify）。
//   出力：<out>/face{f}.pmtiles・<out>/index.json（tiles.txt があれば足した一覧も）。--check＝読み戻しで突き合わせる元のタイルの枚数（面ごと）。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createFaceWriter, openPm, dirs, gz } from "./lib/pm-face-writer.mjs";
import { topoSimplify } from "./lib/hpx-topo.mjs";
import { deserializeDirectory, zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { hpxLatMode, hpxLatMismatch, hpxPath, nestOf } from "../src/healpix.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = opt("in"), OUT = opt("out"), FROM = +opt("from", 4), ORDERS = opt("orders", "2,0").split(",").map(Number), LAYERS = opt("layers", "earth,water").split(",");
const MLT = opt("mlt", "mlt"), CHECK = +opt("check", 500);
if (!IN || !OUT) { console.error("--in= --out= が要ります"); process.exit(2); }
if (path.resolve(IN) === path.resolve(OUT)) { console.error("--out は --in と別の置き場に（元の束を上書きしない）"); process.exit(2); }
if (ORDERS.some((o, i) => !(o >= 0 && o < (i ? ORDERS[i - 1] : FROM)) || (((i ? ORDERS[i - 1] : FROM) - o) % 1))) { console.error(`--orders は ${FROM} より粗い段を細かい順に（例 2,0）`); process.exit(2); }
try { execFileSync(MLT, ["--version"], { stdio: "ignore" }); } catch { console.error(`mlt が無い（${MLT}）＝cargo install mlt --locked`); process.exit(1); }

const idx = JSON.parse(fs.readFileSync(path.join(IN, "index.json"), "utf8"));
if (idx.format !== "mlt") { console.error(`MLT の束だけ（format=${idx.format}）`); process.exit(1); }
if (idx.minOrder !== FROM) { console.error(`束の minOrder は ${idx.minOrder}（--from=${FROM}）＝もう粗い段がある？`); process.exit(1); }
{ const bad = hpxLatMismatch(idx.lat, idx.ellipsoid); if (bad) { console.error(bad); process.exit(1); } }
const EXT = idx.extent ?? 4096, TOL = EXT / 512, MIN_AREA = 4 * TOL ** 2;
const FACES = opt("faces") ? opt("faces").split(",").map(Number) : idx.faces.map(f => f.face);
fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
console.log(`[overview] ${IN} → ${OUT}・段 ${ORDERS.join(",")} を N${FROM} から・層 ${LAYERS.join(",")}・面 ${FACES.join(",")}・緯度 ${hpxLatMode()}`);

/** 子のタイル（段 k+d・ix, iy）の面を親（段 k）の刻みへ：x＝ix の向き・y＝iy の向き（タイルの y は上向き＝SPEC 5 節） */
function lift(parts, n, dx, dy) {
	return parts.map(r => { const q = []; for (const p of r) { const x = Math.round((dx * EXT + p[0]) / n), y = Math.round((dy * EXT + p[1]) / n), l = q[q.length - 1]; if (!l || l[0] !== x || l[1] !== y) q.push([x, y]); } while (q.length > 1 && q[0][0] === q[q.length - 1][0] && q[0][1] === q[q.length - 1][1]) q.pop(); return q; }).filter(r => r.length >= 3);
}
/** MLT のタイル → 層ごとの多角形（{ type, parts, props, key }） */
function polysOfMlt(bytes) {
	const t = decodeMLT(bytes, new Set(LAYERS)), out = {};
	for (const L of LAYERS) {
		const lay = t[L]; if (!lay) continue;
		if ((lay.extent ?? EXT) !== EXT) throw new Error(`層 ${L} の extent ${lay.extent}（${EXT} のはず）`);
		for (const f of lay.features) {
			if (f.type !== "Polygon") continue;
			const parts = []; let s = 0;
			for (const e of f.geom.ends) { const r = []; for (let i = s; i < e; i += 2) r.push([f.geom.coords[i], f.geom.coords[i + 1]]); parts.push(r); s = e; }   // ends＝coords の添字（頂点の数ではない）
			if (parts.length && parts[0].length >= 3) { const a = area2(parts[0]); if (a) signVotes[a > 0 ? 0 : 1]++; }
			const props = Object.fromEntries(Object.entries(f.props).filter(([, v]) => v != null).sort(([a], [b]) => a < b ? -1 : 1));
			(out[L] ??= []).push({ type: "polygon", parts, props, key: JSON.stringify(props) });
		}
	}
	return out;
}
// 外周の向き：束の約束（タイルの最初の輪＝外周の符号）を読んだタイルの多数決で決める。境目共有の間引き（hpx-topo）は外周を正の面積で受けるので、
//   束の外周が負なら輪を裏返して渡し、出来た物を裏返して戻す（束の向きのまま書く）
const area2 = r => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const u = r[i], v = r[(i + 1) % n]; a += u[0] * v[1] - v[0] * u[1]; } return a; };
const signVotes = [0, 0];
const flipAll = layers => { for (const L of Object.keys(layers)) for (const f of layers[L]) f.parts = f.parts.map(r => [...r].reverse()); return layers; };
const ord = (a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1];
/** 子のタイル（Map: "ix,iy" → 層ごとの多角形）から段 k の 1 枚（ix, iy）を作る。d＝段の差 */
function parentOf(kids, ix, iy, d) {
	const n = 2 ** d, layers = {};
	for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) {
		const c = kids.get(`${ix * n + dx},${iy * n + dy}`); if (!c) continue;
		for (const L of Object.keys(c)) for (const f of c[L]) { const parts = lift(f.parts, n, dx, dy); if (parts.length) (layers[L] ??= []).push({ ...f, parts }); }
	}
	if (!Object.keys(layers).length) return null;
	const neg = signVotes[1] > signVotes[0];
	const r = topoSimplify(neg ? flipAll(layers) : layers, { tol: TOL, minArea: MIN_AREA, extent: EXT });
	delete r.__stats;
	if (neg) flipAll(r);
	for (const L of Object.keys(r)) { r[L] = r[L].filter(f => f.parts.length); r[L].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : ord(a.parts, b.parts)); if (!r[L].length) delete r[L]; }
	return Object.keys(r).length ? r : null;
}

/** 束の索引を全部（葉も）広げずに並べる：{ tileId, offset, length, runLength } の列（tileId の昇順） */
function rawEntries(file) {
	const fd = fs.openSync(file, "r"), rd = (o, l) => { const b = Buffer.alloc(l); let g = 0; while (g < l) { const k = fs.readSync(fd, b, g, l - g, o + g); if (!k) throw new Error("短い読み"); g += k; } return b; };
	const h = rd(0, 127), dv = new DataView(h.buffer, h.byteOffset, 127), num = o => Number(dv.getBigUint64(o, true));
	const unz = b => h[97] === 2 ? zlib.gunzipSync(b) : b, out = [];
	const walk = es => { for (const e of es) { if (e.runLength === 0) walk(deserializeDirectory(unz(rd(num(40) + e.offset, e.length)))); else out.push(e); } };
	walk(deserializeDirectory(unz(rd(num(8), num(16)))));
	const meta = JSON.parse(unz(rd(num(24), num(32))).toString("utf8"));
	fs.closeSync(fd);
	return { header: h, entries: out, meta, dataOff: num(56), dataLen: num(64), addressed: num(72), contents: num(88) };
}

const newTiles = [], faceOut = new Map();
for (const face of FACES) {
	const fe = idx.faces.find(f => f.face === face); if (!fe) { console.error(`面 ${face} が目録に無い`); process.exit(1); }
	const src = path.join(IN, fe.file ?? `face${face}.pmtiles`), pm = await openPMTiles(src);
	if (pm.header.tileType !== 6 || pm.header.tileComp !== 2) { console.error(`${src}：MLT・gzip の束ではない（type ${pm.header.tileType}・comp ${pm.header.tileComp}）`); process.exit(1); }
	// 一番粗い段のタイルを読む
	let kids = new Map(), k = FROM; const N = 2 ** FROM;
	for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) { const t = await pm.get(FROM, ix, iy); if (t) kids.set(`${ix},${iy}`, polysOfMlt(t.data)); }
	pm.close();
	if (signVotes[0] && signVotes[1] && Math.min(...signVotes) > 0.02 * (signVotes[0] + signVotes[1])) { console.error(`面 ${face}：外周の向きが揃わない（正 ${signVotes[0]}・負 ${signVotes[1]}）`); process.exit(1); }
	const made = [];   // { z, x, y, layers }
	for (const o of ORDERS) {
		const n = 2 ** o, d = k - o, next = new Map();
		for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) { const p = parentOf(kids, ix, iy, d); if (p) { next.set(`${ix},${iy}`, p); made.push({ z: o, x: ix, y: iy, layers: p }); } }
		kids = next; k = o;
	}
	made.sort((a, b) => zxyToTileId(a.z, a.x, a.y) - zxyToTileId(b.z, b.x, b.y));
	// MVT の仮の束 → MLT（Rust）
	const mvtFile = path.join(OUT, `face${face}.overview.mvt.pmtiles`), mltFile = path.join(OUT, `face${face}.overview.pmtiles`);
	const w = createFaceWriter(mvtFile, { face, idx: { format: "mvt", layers: LAYERS, extent: EXT }, name: "overview", attribution: idx.attribution ?? idx.source ?? "" });
	for (const t of made) await w.add(t.z, t.x, t.y, encodeHpxVt(LAYERS.filter(L => t.layers[L]).map(L => ({ name: L, extent: EXT, features: t.layers[L] }))));
	await w.finish();
	fs.rmSync(mltFile, { force: true });
	execFileSync(MLT, ["convert", mvtFile, mltFile, "--profile", "web", "--tile-compression", "gzip", "--verify"], { stdio: ["ignore", "ignore", "inherit"] });
	fs.rmSync(mvtFile);
	// 頭に足す：新しい束＝粗い段の中身＋元の中身（バイト列のまま・番地をずらす）
	const ov = rawEntries(mltFile), orig = rawEntries(src);
	if (ov.header[98] !== 2 || ov.header[99] !== 6) { console.error(`粗い段の MLT が gzip／MLT でない（${ov.header[98]}／${ov.header[99]}）`); process.exit(1); }
	if (ov.entries.at(-1).tileId >= orig.entries[0].tileId) { console.error("粗い段の番号が元の束の番号と重なる"); process.exit(1); }
	const entries = [...ov.entries, ...orig.entries.map(e => ({ ...e, offset: e.offset + ov.dataLen }))];
	const meta = { ...orig.meta, minzoom: Math.min(...ORDERS), vector_layers: (orig.meta.vector_layers ?? []).map(l => LAYERS.includes(l.id) ? { ...l, minzoom: Math.min(...ORDERS) } : l) };
	const { root, leaves } = await dirs(entries), metaBytes = await gz(Buffer.from(JSON.stringify(meta)));
	const header = Buffer.from(orig.header), dv = new DataView(header.buffer, header.byteOffset, 127), u64 = (o, v) => dv.setBigUint64(o, BigInt(v), true);
	const rootOff = 127, metaOff = rootOff + root.length, leafOff = metaOff + metaBytes.length, dataOff = leafOff + leaves.length;
	u64(8, rootOff); u64(16, root.length); u64(24, metaOff); u64(32, metaBytes.length); u64(40, leafOff); u64(48, leaves.length); u64(56, dataOff); u64(64, ov.dataLen + orig.dataLen);
	u64(72, ov.addressed + orig.addressed); u64(80, entries.length); u64(88, ov.contents + orig.contents);
	header[97] = 2; header[100] = Math.min(...ORDERS); header[118] = Math.min(...ORDERS);
	const outFile = path.join(OUT, `face${face}.pmtiles`), ofd = fs.openSync(outFile, "w");
	for (const b of [header, root, metaBytes, leaves]) fs.writeSync(ofd, b);
	const copy = (file, off, len) => { const ifd = fs.openSync(file, "r"), buf = Buffer.alloc(64 << 20); let at = off, left = len; while (left > 0) { const k2 = fs.readSync(ifd, buf, 0, Math.min(buf.length, left), at); if (!k2) throw new Error("短い読み"); fs.writeSync(ofd, buf, 0, k2); at += k2; left -= k2; } fs.closeSync(ifd); };
	copy(mltFile, ov.dataOff, ov.dataLen); copy(src, orig.dataOff, orig.dataLen);
	fs.closeSync(ofd);
	// 読み戻し：粗い段は全部解けるか・元のタイルは抜き取りでバイト列まで同じか・枚数
	const back = openPm(outFile), srcR = openPm(src), ovR = openPm(mltFile);
	let bad = 0;
	for (const t of made) { const b = back.getTile(t.z, t.x, t.y), a = ovR.getTile(t.z, t.x, t.y); if (!b || !a || Buffer.compare(a, b)) bad++; else decodeMLT(b); }
	const ids = orig.entries.flatMap(e => [e.tileId, e.tileId + e.runLength - 1]);
	const pick = CHECK >= ids.length ? ids : [ids[0], ids.at(-1), ...Array.from({ length: CHECK }, () => ids[Math.floor(Math.random() * ids.length)])];
	const { tileIdToZxy } = await import("../../geopbf/src/convert/pmtiles.ts");
	for (const id of pick) { const [z, x, y] = tileIdToZxy(id), a = srcR.getTile(z, x, y), b = back.getTile(z, x, y); if (!a || !b || Buffer.compare(a, b)) bad++; }
	const nb = Number(back.header.readBigUint64LE(72));
	back.close(); srcR.close(); ovR.close();
	if (bad || nb !== ov.addressed + orig.addressed) { console.error(`面 ${face}：読み戻しが合わない（${bad} 枚・枚数 ${nb}／${ov.addressed + orig.addressed}）`); process.exit(1); }
	fs.rmSync(mltFile);
	const bytes = fs.statSync(outFile).size, perOrder = ORDERS.map(o => `N${o} ${made.filter(t => t.z === o).length} 枚`).join("・");
	console.log(`  面 ${face}：${perOrder}・粗い段 ${(ov.dataLen / 1e3).toFixed(0)} KB・束 ${(fe.bytes / 1e9).toFixed(3)} → ${(bytes / 1e9).toFixed(3)} GB・読み戻し ${made.length}＋${pick.length} 枚 OK・${sec()} 秒`);
	faceOut.set(face, { bytes, added: made.length });
	for (const t of made) newTiles.push(hpxPath(t.z, nestOf(t.z, face, t.x, t.y), "mlt"));
}

// 目録
const out = { ...idx, made: new Date().toISOString(), minOrder: Math.min(...ORDERS), overview: { orders: ORDERS, from: FROM, layers: LAYERS, made: new Date().toISOString() } };
out.faces = idx.faces.map(f => { const o = faceOut.get(f.face); return o ? { ...f, bytes: o.bytes, ...(typeof f.tiles === "number" ? { tiles: f.tiles + o.added } : {}) } : f; });
if (Array.isArray(idx.tiles)) out.tiles = [...newTiles, ...idx.tiles];
else if (typeof idx.tiles === "number") {
	out.tiles = idx.tiles + newTiles.length;
	if (idx.tileList && fs.existsSync(path.join(IN, idx.tileList))) { fs.writeFileSync(path.join(OUT, idx.tileList), newTiles.join("\n") + "\n"); fs.appendFileSync(path.join(OUT, idx.tileList), fs.readFileSync(path.join(IN, idx.tileList))); }
}
if (typeof idx.bytes === "number") out.bytes = out.faces.reduce((s, f) => s + (f.bytes ?? 0), 0);
if (FACES.length < idx.faces.length) console.log(`  （面 ${idx.faces.filter(f => !faceOut.has(f.face)).map(f => f.face).join(",")} は作っていない＝目録はそのまま写すが、上げる前に全部の面を作ること）`);
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(out) + "\n");
console.log(`[overview] 済み・${sec()} 秒・目録 minOrder ${out.minOrder}`);
