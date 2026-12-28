#!/usr/bin/env node
// geopbf CLI ── ブラウザを開かずに GeoJSON ⇄ GeoPBF を往復し、gint の効き目を数字で見るための入口。
//
// 依存はこのパッケージ自身と Node 組み込みのみ（pbf は geopbf の既存依存・圧縮は node:zlib）。
// Worker と DOM を使う src/index.ts は通さず、Node でそのまま動く pbf-base / extension/gint を直に叩く。
// ImageData は Node に無い。エンコード側は pbf-base が存在を見てから使う（1.19〜）ので、ここで補うのは IMAGE 型（型 11）の値が
// 入ったファイルを読み戻す時（readValue の image()）の器だけ。
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync, deflateSync } from "node:zlib";
import { GeoPBFBase } from "geopbf/pbf-base";   // 自分の名前で引く＝リポジトリでは src、npm では dist（段 5-9）
import { t, usageFor } from "./messages.ts";   // 表示文（英語基軸・GEOPBF_LANG=ja で日本語）
import { parseArgs, numOpt, precisionOpt, UsageError, SPEC } from "./args.ts";
import type { Opts } from "./args.ts";
import type { Feature, Geometry, Position } from "geopbf/pbf-base";
import type { CodecName } from "../convert/parquet.ts";
import type { SpatialOrderKind } from "geopbf/spatial-order";
import type { GPUInfo } from "geopbf/convert/gpu";

globalThis.ImageData ??= class ImageData {
	declare data: Uint8ClampedArray; declare width: number; declare height: number;
	constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height; }
} as unknown as typeof globalThis.ImageData;

// ── 共通ヘルパ ────────────────────────────────────────────────────────────────

const tkyArg = async (v: string | undefined) => !v ? undefined : /^https?:\/\//.test(v) ? v : new Uint8Array(await readFile(v));

const readMaybeGzip = async (path: string) => {
	const buf = await readFile(path);
	return new Uint8Array(buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf);
};

const openPbf = async (path: string) => await new GeoPBFBase().set(await readMaybeGzip(path));

// 幾何を種別によらず「リング／ライン／点」の座標列に均す（頂点勘定と gint 化の共通入口）
const eachRing = (geom: Geometry | null | undefined, fn: (ring: Position[]) => void): void => {
	if (!geom) return;
	const c = (geom as { coordinates?: unknown }).coordinates;
	switch (geom.type) {
		case "Point":            fn([c as Position]); break;
		case "MultiPoint":
		case "LineString":       fn(c as Position[]); break;
		case "MultiLineString":
		case "Polygon":          (c as Position[][]).forEach(fn); break;
		case "MultiPolygon":     (c as Position[][][]).forEach(p => p.forEach(fn)); break;
		case "GeometryCollection": geom.geometries.forEach(g => eachRing(g, fn)); break;
	}
};

const countVertices = (features: Feature[]) => {
	let n = 0;
	for (const f of features) eachRing(f.geometry, r => { n += r.length; });
	return n;
};

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
const num = (n: number) => n.toLocaleString("en-US");
// 変換系コマンドの共通行（書き出し報告・読まなかった列・他の層）
const pbfOut = (outPath: string, out: Uint8Array, gzip: boolean, s: { precision: number; ms: Record<string, number> }) => t("pbfOut", { out: outPath, size: mb(out.length), gzip: gzip ? " (gzip)" : "", precision: s.precision, read: s.ms.read.toFixed(0), encode: s.ms.encode.toFixed(0) });
const skippedList = (skipped: { name: string; reason: string | null }[]) => skipped.map(k => `${k.name}(${k.reason})`).join(" ");
const othersNote = (s: { layers: string[]; layer: string }) => s.layers.length > 1 ? t("others", { list: s.layers.filter(l => l !== s.layer).join(", ") }) : "";


// ── enc ───────────────────────────────────────────────────────────────────────

async function enc(argv: string[]) {
	const { pos: [inPath, outPath], opts } = parseArgs("enc", argv);

	const precision = precisionOpt(opts);   // 1〜9 の整数（args.ts に一元化）

	const src = await readMaybeGzip(inPath);
	const t0 = Date.now();
	let pbf;
	if (/\.(ndjson|geojsonl|geojsons|jsonl)(\.gz)?$/i.test(inPath)) {   // 1 行 1 地物 / GeoJSON Text Sequence（convert/ndjson.js）
		const { fromNdjson } = await import("geopbf/ndjson");
		const r = await fromNdjson(src, { name: opts.name ?? inPath.replace(/^.*[\\/]/, "").replace(/\.[^.]+?(\.gz)?$/i, ""), precision });
		pbf = r.pbf;
		if (r.stats.badLines) console.log(t("ndjsonBadLines", { n: num(r.stats.badLines) }));
	} else {
		const gj = JSON.parse(Buffer.from(src).toString("utf8"));
		pbf = await new GeoPBFBase({ name: gj.name || "layer", precision }).set(gj);
	}
	const gzip = !opts["no-gzip"];   // GDAL ドライバの COMPRESS=GZIP 既定・配布形に合わせる
	let out = Buffer.from(pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);

	console.log(`${inPath}  ${mb(src.length)}`);
	console.log(t("encDone", { out: outPath, size: mb(out.length), gzip: gzip ? " (gzip)" : "", ratio: (src.length / out.length).toFixed(1), ms: Date.now() - t0 }));
}

// ── dec ───────────────────────────────────────────────────────────────────────

async function dec(argv: string[]) {
	const { pos: [inPath, outPath] } = parseArgs("dec", argv);
	const gj = (await openPbf(inPath)).geojson;
	await writeFile(outPath, JSON.stringify(gj));
	console.log(t("decDone", { out: outPath, features: num(gj.features.length), vertices: num(countVertices(gj.features)) }));
}

// ── info ──────────────────────────────────────────────────────────────────────

async function info(argv: string[]) {
	const { pos: [inPath] } = parseArgs("info", argv);
	const raw = await readFile(inPath);
	const gzipped = raw[0] === 0x1f && raw[1] === 0x8b;
	const pbf = await openPbf(inPath);
	const gj = pbf.geojson;

	const types = new Map();
	for (const f of gj.features) types.set(f.geometry?.type ?? "null", (types.get(f.geometry?.type ?? "null") ?? 0) + 1);

	console.log(`size        ${mb(raw.length)}${gzipped ? " (gzip)" : ""}`);
	console.log(`features    ${num(gj.features.length)}`);
	console.log(t("infoVertices", { n: num(countVertices(gj.features)) }));
	console.log(`geometry    ${[...types].map(([t, n]) => `${t} ${num(n)}`).join("  ")}`);
	console.log(t("infoPrecision", { p: pbf.precision(), m: (1 / Math.pow(10, pbf.precision()) * 111320).toFixed(2) }));
	for (const [label, v] of [["name", pbf.name()], ["description", pbf.description()],
		["license", pbf.license()], ["attribution", pbf.attribution()],
		["minZoom", pbf.minZoom()], ["maxZoom", pbf.maxZoom()]] as const)
		if (v !== undefined && v !== null && v !== "") console.log(`${label.padEnd(11)} ${v}`);
}

// ── lod ───────────────────────────────────────────────────────────────────────
// gint の VW ランクを付けて、ズームごとに実際に描かれる頂点数を出す。
// しきい値は README の 3*(21-z)＝「その頂点が 1 ピクセル分の意味を持ち始めるズーム」。
// 注意: ここは位相解析（analyzeTopology）を通していないので、L1（常時描画）になるのは
// リングの端点だけ。隣り合う面が共有する境界の頂点は L1 に立たないので、実際の描画で
// 隙間を作らない保証まで見たい場合はブラウザ側の位相経路を通すこと。

async function lod(argv: string[]) {
	const { gint } = await import("geopbf/gint");   // wasm 無しでも純JS経路で動く
	const { pos: [inPath] } = parseArgs("lod", argv);

	const gj = (await openPbf(inPath)).geojson;
	const hist = new Array(64).fill(0);
	let total = 0, l1 = 0;
	const t0 = Date.now();
	for (const f of gj.features) eachRing(f.geometry, (ring) => {
		total += ring.length;
		const arc = new BigUint64Array(ring.length);
		for (let i = 0; i < ring.length; i++) arc[i] = gint.pack(ring[i]);
		gint.L1toL2(arc);
		for (let i = 0; i < arc.length; i++) {
			if ((arc[i] & gint.TERMINAL_BIT) !== 0n) l1++;
			else hist[Number(arc[i] & gint.WEIGHT_MASK)]++;
		}
	});
	if (!total) { console.log(t("lodEmpty")); return; }

	console.log(t("lodHead", { total: num(total), l1: num(l1), ms: Date.now() - t0, size: mb(total * 8) }));
	console.log(t("lodTable"));
	for (const z of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 21]) {
		const th = Math.max(0, (21 - z) * 3);
		let keep = l1;
		for (let r = th; r < 64; r++) keep += hist[r];
		const pct = keep / total * 100;
		console.log(`  ${String(z).padStart(2)}  ${String(th).padStart(3)}  ${num(keep).padStart(12)}   ${pct.toFixed(1).padStart(5)}%  ${"#".repeat(Math.round(pct / 2.5))}`);
	}
	console.log(t("lodNote"));
}

// ── cog ───────────────────────────────────────────────────────────────────────
// COG（Cloud Optimized GeoTIFF）＝HTTP Range 直読み。src/cog/core.js（DOM-free）を lod 方式の
// dynamic import で呼ぶ＝他コマンドはコストを払わない。JPEG/WebP タイルは Node にデコーダが
// 無いため明示エラー（ブラウザゲート tests/t-cog.html で見る）。

async function cog(argv: string[]) {
	const { openCog, lonlatTarget } = await import("geopbf/cog/core");
	const { pos: [sub, inPath, outPath], opts } = parseArgs("cog", argv);
	const src = /^https?:\/\//.test(inPath) ? inPath : new Blob([await readFile(inPath)]);
	const t0 = Date.now();
	const c = await openCog(src);
	const compName = { 1: "none", 5: "LZW", 7: "JPEG", 8: "deflate", 32946: "deflate", 50001: "WebP" }[c.compression] || c.compression;

	if (sub === "info") {
		console.log(`size        ${c.width} x ${c.height} px${c.bigtiff ? "  (BigTIFF)" : ""}`);
		console.log(`tile        ${c.tileW} x ${c.tileH}`);
		console.log(`bands       ${c.samples} (${c.dtype})  compression ${compName}${c.nodata !== null ? `  nodata ${c.nodata}` : ""}`);
		console.log(`crs         EPSG:${c.epsg}`);
		console.log(`bbox        ${c.bbox.map(v => +v.toFixed(3)).join(", ")}`);
		console.log(`bboxLL      ${c.bboxLL.map(v => +v.toFixed(6)).join(", ")}`);
		if (c.citation) console.log(`citation    ${c.citation}`);
		console.log(`overviews   ${c.overviews.map(o => `${o.width}x${o.height}`).join("  ")}`);
		if (opts.bench) {
			const [w, s, e, n] = c.bboxLL;
			const W = 512, H = Math.max(32, Math.round(W * (n - s) / (e - w)));
			const dt = Date.now();
			await c.render(lonlatTarget([w, s, e, n], W, H), { level: c.overviews.length - 1 });
			const m = c.metrics();
			console.log(t("cogBench", { ttfh: m.ttfhMs.toFixed(0), w: W, ms: Date.now() - dt, requests: m.rangeRequests, coalesced: m.coalescedFrom,
				ratio: (m.coalescedFrom / Math.max(m.rangeRequests, 1)).toFixed(1), bytes: mb(m.bytesFetched), tiles: m.tilesDecoded, decode: m.decodeMs.toFixed(0) }));
		}
		return;
	}
	if (sub === "png") {
		if (!outPath) throw new UsageError(t("missingArgs", { usage: "cog png <url|file.tif> <out.png>" }));
		const level = numOpt(opts, "level", { int: true, min: 0, max: c.overviews.length - 1 }) ?? c.overviews.length - 1;
		const [w, s, e, n] = c.bboxLL;
		const W = numOpt(opts, "width", { int: true, min: 16, max: 16384 }) ?? 768, H = Math.max(16, Math.round(W * (n - s) / (e - w)));
		const rgba = await c.render(lonlatTarget([w, s, e, n], W, H), { level });
		if (!rgba) throw new Error(t("cogEmpty"));
		await writeFile(outPath, encodePNG(rgba, W, H));
		console.log(`${outPath}  ${W} x ${H}  level ${level}/${c.overviews.length - 1}  ${Date.now() - t0} ms`);
		return;
	}
	throw new UsageError(t("cogUnknownSub", { sub }));
}

// 最小 PNG エンコーダ（8bit RGBA・filter 0・node:zlib）＝依存ゼロ維持
function encodePNG(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number) {
	const crcT = [...Array(256)].map((_, nn) => { let c = nn; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
	const crc = (u8: Uint8Array) => { let c = ~0; for (const b of u8) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (~c) >>> 0; };
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(12 + data.length);
		const v = new DataView(out.buffer);
		v.setUint32(0, data.length);
		out.set([...type].map(ch => ch.charCodeAt(0)), 4);
		out.set(data, 8);
		v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
		return out;
	};
	const ihdr = new Uint8Array(13);
	const iv = new DataView(ihdr.buffer);
	iv.setUint32(0, w); iv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;   // 8bit RGBA
	const rows = new Uint8Array(h * (w * 4 + 1));
	for (let j = 0; j < h; j++) rows.set(rgba.subarray(j * w * 4, (j + 1) * w * 4), j * (w * 4 + 1) + 1);
	const idat = new Uint8Array(deflateSync(rows, { level: 6 }));   // PNG の IDAT は zlib 形式（deflateSync）
	return Buffer.concat([
		Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0)),
	]);
}

// ── pmtiles / parquet ─────────────────────────────────────────────────────────
// src/convert/*（DOM 非依存）を dynamic import。GPU は navigator.gpu（ブラウザ/Deno）か npm の webgpu（Dawn）＝
// Node 単体では CPU 経路（同じ契約・同じ出力）で動く。どちらで走ったかは必ず数字と一緒に出す。

const gpuOpt = (opts: Opts) => opts["no-gpu"] ? false : opts.gpu ? true : undefined;
// Node で Dawn（任意依存の `webgpu` パッケージ）が入っていれば読んで setGPU() で注入する。
// ここに置く理由: CLI は Node 専用で exports にも載らない＝消費者のバンドラが辿らない唯一の場所。
// ライブラリ側（src/convert/gpu.js）に裸の `import("webgpu")` を置くと vite/rolldown が静的解決を試みて
// 消費者の dev が 500 で割れる（1.5.0 の轍・"web"+"gpu" の細工も vite 8 の定数畳み込みで戻される＝1.5.1 の轍）。
const injectDawn = async () => {
	try {
		const m = await import("webgpu");   // 型は webgpu.d.ts（任意依存＝未導入でも型検査が通る最小限）
		if (!m?.create) return false;
		if (m.globals) for (const k of Object.keys(m.globals)) (globalThis as Record<string, unknown>)[k] ??= m.globals[k];
		const { setGPU } = await import("geopbf/convert/gpu");
		setGPU(m.create([]));
		return true;
	} catch { return false; }   // 未導入＝CPU 経路（失敗ではなく通常の分岐）
};
const attrOpts = (opts: Opts) => ({ include: opts.include ? opts.include.split(",") : undefined, exclude: opts.exclude ? opts.exclude.split(",") : undefined, excludeAll: !!opts["exclude-all"] });
const engineNote = (st: { engine: string; gpu?: GPUInfo }) => st.engine === "gpu" ? `GPU ${[st.gpu?.vendor, st.gpu?.architecture].filter(Boolean).join(" ") || "webgpu"}` : "CPU";

async function pmtiles(argv: string[]) {
	const { toPMTiles } = await import("geopbf/pmtiles");
	const { pos: [inPath, outPath], opts } = parseArgs("pmtiles", argv);
	const tileOpts = {   // 数値は読み込みの前に検査（NaN が黙って通らない・args.ts の numOpt）
		minZoom: numOpt(opts, "minzoom", { int: true, min: 0, max: 30 }) ?? 0, maxZoom: numOpt(opts, "maxzoom", { int: true, min: 0, max: 30 }) ?? 14,
		extent: numOpt(opts, "extent", { int: true, min: 256, max: 65536 }), buffer: numOpt(opts, "buffer", { int: true, min: 0, max: 65536 }),
		layer: opts.layer, lodBias: numOpt(opts, "lod-bias", { min: -64, max: 64 }), workers: numOpt(opts, "workers", { int: true, min: 0, max: 1024 }), dropRate: numOpt(opts, "drop-rate", { min: 1 }),
		simplification: opts.simplification === undefined ? undefined : opts.simplification === "off" ? false as const : numOpt(opts, "simplification", { min: 0 }),
		tinyPolygon: numOpt(opts, "tiny-polygon", { min: 0 }), tinyLine: numOpt(opts, "tiny-line", { min: 0 }), ...attrOpts(opts) };
	if (tileOpts.minZoom > tileOpts.maxZoom) throw new UsageError(t("numberOption", { opt: "--minzoom", kind: t("integer"), range: ` 0..${tileOpts.maxZoom} (--maxzoom)`, got: String(tileOpts.minZoom) }));
	const t0 = Date.now();
	const pbf = await openPbf(inPath);
	let gint;
	if (opts.gint) gint = (await readMaybeGzip(opts.gint)).buffer.slice(0);
	else { const { bakeGint } = await import("geopbf/convert/node-gint"); gint = await bakeGint(pbf); }
	const t1 = Date.now();
	const wantGpu = gpuOpt(opts);
	if (wantGpu === true) { await injectDawn(); const { findGPU } = await import("geopbf/convert/gpu"); if (!(await findGPU())) console.error(t("gpuMissing")); }
	const r = await toPMTiles(pbf, { gint, gpu: wantGpu as false | undefined, ...tileOpts });   // true＝「探す」は tiler では undefined と同じ（false 以外は探す）
	await writeFile(outPath, r.buffer);
	const s = r.stats;
	console.log(t("pmIn", { in: inPath, features: num(pbf.length), how: t(opts.gint ? "gintLoaded" : "gintBaked"), ms: t1 - t0, arcs: num(s.arcs), vertices: num(s.vertices) }));
	console.log(t("pmOut", { out: outPath, size: mb(s.bytes), tiles: num(s.tiles), contents: num(s.contents!), min: r.metadata.minzoom, max: r.metadata.maxzoom, engine: engineNote(s), workers: s.workers }));
	console.log(t("pmTimes", { project: s.ms.project_lod.toFixed(0), calibrate: (s.ms.calibrate ?? 0).toFixed(0), write: s.ms.lod_write.toFixed(0), assemble: s.ms.assemble.toFixed(0), pmtiles: s.ms.pmtiles.toFixed(0), total: s.ms.total.toFixed(0), kept: num(s.kept) }));
}

async function parquet(argv: string[]) {
	const { toGeoParquet } = await import("geopbf/geoparquet");
	const { pos: [inPath, outPath], opts } = parseArgs("parquet", argv);
	const rowGroupSize = numOpt(opts, "row-group", { int: true, min: 1 });
	if (opts.compression !== undefined && !["zstd", "gzip", "none"].includes(opts.compression)) throw new UsageError(t("numberOption", { opt: "--compression", kind: "zstd|gzip|none", range: "", got: opts.compression }));
	if (opts.order !== undefined && !["str", "hilbert", "morton", "none"].includes(opts.order)) throw new UsageError(t("numberOption", { opt: "--order", kind: "str|hilbert|morton|none", range: "", got: opts.order }));
	const pbf = await openPbf(inPath);
	const wantGpu = gpuOpt(opts);
	if (wantGpu === true) { await injectDawn(); const { findGPU } = await import("geopbf/convert/gpu"); if (!(await findGPU())) console.error(t("gpuMissing")); }
	const r = await toGeoParquet(pbf, { gpu: wantGpu as false | undefined, codec: (opts.compression || undefined) as CodecName | undefined, rowGroupSize, order: opts.order as SpatialOrderKind | undefined, bboxColumn: opts["no-bbox"] ? false : undefined, ...attrOpts(opts) });
	await writeFile(outPath, r.buffer);
	const s = r.stats;
	console.log(t("pqIn", { in: inPath, features: num(s.features), vertices: num(s.vertices) }));
	console.log(`${outPath}  ${mb(s.bytes!)}  ${r.geo.columns.geometry.geometry_types!.join("/")}  order ${s.order}  ${s.codec}  ${engineNote(s)}`);
	console.log(t("pqTimes", { decode: s.ms.decode!.toFixed(0), kernels: s.ms.kernels!.toFixed(0), wkb: s.ms.wkb!.toFixed(0), parquet: s.ms.parquet!.toFixed(0), total: s.ms.total!.toFixed(0) }));
}

async function parquet2pbf(argv: string[]) {
	const { fromGeoParquet } = await import("geopbf/geoparquet");
	const { pos: [inPath, outPath], opts } = parseArgs("parquet2pbf", argv);
	const r = await fromGeoParquet(new Uint8Array(await readFile(inPath)), { precision: precisionOpt(opts), name: opts.name, geometryColumn: opts.geometry, ignoreCrs: !!opts["ignore-crs"], ...attrOpts(opts) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	console.log(t("pq2In", { in: inPath, features: num(s.features), dropped: s.droppedGeometries ? t("droppedRowsNoGeom", { n: num(s.droppedGeometries) }) : "", vertices: num(s.vertices), columns: s.columns.length, crs: s.crs, writer: s.created || "?" }));
	if (s.skipped.length) console.log(t("skippedColumns", { list: skippedList(s.skipped) }));
	console.log(pbfOut(outPath, out, gzip, s));
}

async function equalparquet(argv: string[]) {
	const { toEqualParquet } = await import("geopbf/equalparquet");
	const { pos: [inPath, outPath], opts } = parseArgs("equalparquet", argv);
	const rows = numOpt(opts, "row-group", { int: true, min: 1 });
	if (opts.compression !== undefined && !["zstd", "gzip", "none"].includes(opts.compression)) throw new UsageError(t("numberOption", { opt: "--compression", kind: "zstd|gzip|none", range: "", got: opts.compression }));
	const r = await toEqualParquet(await openPbf(inPath), { gpu: false, codec: opts.compression as CodecName | undefined, rows, bboxColumn: !!opts.bbox, ...attrOpts(opts) });
	await writeFile(outPath, r.buffer);
	const s = r.stats;
	console.log(t("pqIn", { in: inPath, features: num(s.features), vertices: num(s.vertices) }));
	console.log(`${outPath}  ${mb(s.bytes!)}  ${r.geo.columns.geometry.geometry_types!.join("/")}  ${s.codec}  ${s.ms.total!.toFixed(0)} ms`);
}

async function equalsplit(argv: string[]) {
	const { openEqualParquet, tileReach, Overview, EQUAL_MAX_LEVEL } = await import("geopbf/equalparquet");
	const { pos: [inPath, outDir], opts } = parseArgs("equalsplit", argv);
	const order = numOpt(opts, "order", { int: true, min: 0, max: EQUAL_MAX_LEVEL });
	if (order === undefined) throw new UsageError(t("orderRequired"));
	const t0 = Date.now(), gzip = !opts["no-gzip"], fh = await open(inPath, "r");
	try {   // 要る所だけ読む＝大きな原本を丸ごとメモリに載せない
		const size = (await fh.stat()).size;
		const eq = await openEqualParquet({ size, read: async (from, len) => { const b = new Uint8Array(len); const { bytesRead } = await fh.read(b, 0, len, from); return b.subarray(0, bytesRead); } });
		const tiles: [number, number, number, number, number][] = [], made = new Set<number>();
		let features = 0, bytes = 0, max = 0; const over = new Overview(order + 4, opts.by);
		for await (const tile of eq.split(order, { precision: precisionOpt(opts), name: opts.name, ...attrOpts(opts) })) {
			if (!made.has(tile.order)) { await mkdir(`${outDir}/${tile.order}`, { recursive: true }); made.add(tile.order); }
			let out = Buffer.from(tile.pbf.arrayBuffer);
			if (gzip) out = gzipSync(out, { level: 9 });
			await writeFile(`${outDir}/${tile.order}/${tile.npix}.geopbf`, out);
			tiles.push([tile.order, tile.npix, tile.features, out.length, tileReach(tile)]); over.add(tile.pbf); features += tile.features; bytes += out.length; max = Math.max(max, out.length);
		}
		await mkdir(outDir, { recursive: true });
		const far = await over.build(); if (far) { const b = Buffer.from(far.pbf.arrayBuffer); await writeFile(`${outDir}/overview.geopbf`, gzip ? gzipSync(b, { level: 9 }) : b); }
		const kv = eq.parquet.keyValue, head = Object.fromEntries(["name", "description", "license", "attribution"].flatMap(k => kv["geopbf:" + k] ? [[k, kv["geopbf:" + k]]] : [])); if (opts.name) head.name = opts.name;
		await writeFile(`${outDir}/index.json`, JSON.stringify({ kind: "geopbf-tiles", ...head, lat: "authalic", maxOrder: order, features, bytes, ...far ? { overview: { file: "overview.geopbf", order: far.order, ...opts.by === undefined ? {} : { by: opts.by } } } : {}, tiles }));   // tiles＝[段, 番号, 地物の数, バイト数, はみ出し]（tileReach）
		console.log(t("eqSplit", { out: outDir, tiles: num(tiles.length), features: num(features), size: mb(bytes), max: mb(max), ms: Date.now() - t0 }));
	} finally { await fh.close(); }
}

async function gpkg2pbf(argv: string[]) {
	const { fromGeoPackage, readGeoPackage } = await import("geopbf/gpkg");
	const { pos: [inPath, outPath], opts } = parseArgs("gpkg2pbf", argv);
	const u8 = new Uint8Array(await readFile(inPath));
	if (!outPath) {
		const g = readGeoPackage(u8);
		console.log(t("gpkgList", { in: inPath, encoding: g.encoding, page: g.pageSize, n: g.layers.length }));
		for (const l of g.layers) console.log(`  ${l.table}${l.identifier && l.identifier !== l.table ? ` (${l.identifier})` : ""}  ${l.geometryType}${l.z ? "Z" : ""}${l.m ? "M" : ""}  ${l.crs.label}${l.crs.kind === "other" ? t("notLonLat") : ""}  ${t("rows", { n: num(l.count) })}  ${t("columns", { list: l.columns.filter(c => c.name !== l.geometryColumn).map(c => c.name).join(",") })}`);
		for (const x of g.tiles) console.log(`  ${x.table}${x.identifier && x.identifier !== x.table ? ` (${x.identifier})` : ""}  tiles  ${x.crs.label}  z${x.zooms[0]}–${x.zooms[x.zooms.length - 1]}  ${t("tilesCount", { n: num(x.count) })}${x.description ? `  ${x.description}` : ""}`);
		for (const o of g.others) console.log(`  ${o.table}  (${o.dataType}${o.missing ? t("tableMissing") : ""})`);
		for (const w of g.warnings) console.log(`  ⚠ ${w}`);
		return;
	}
	const r = await fromGeoPackage(u8, { layer: opts.layer, precision: precisionOpt(opts), name: opts.name, ignoreCrs: !!opts["ignore-crs"], tky2jgd: await tkyArg(opts.tky2jgd), patchjgd: await tkyArg(opts.patchjgd), ...attrOpts(opts) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	console.log(t("layerLine", { in: inPath, layer: s.layer, others: othersNote(s), features: num(s.features), vertices: num(s.vertices), columns: s.columns.length, crs: s.crs, reprojected: s.reprojected ? t("toLonLat") : "" }));
	if (s.skipped.length) console.log(t("skippedColumns", { list: skippedList(s.skipped) }));
	if (s.droppedGeometries || s.z || s.m || s.bigints) console.log(t("gpkgDropped", { n: s.droppedGeometries, plain: s.droppedGeometries - s.extendedGeometries, extended: s.extendedGeometries, zm: s.z || s.m ? t("zmDropped") : "", bigints: s.bigints ? t("bigintToString", { n: s.bigints }) : "" }));
	for (const w of s.warnings) console.log(`  ⚠ ${w}`);
	console.log(pbfOut(outPath, out, gzip, s));
}

async function spatialite2pbf(argv: string[]) {
	const { fromSpatiaLite, readSpatiaLite } = await import("geopbf/spatialite");
	const { pos: [inPath, outPath], opts } = parseArgs("spatialite2pbf", argv);
	const u8 = new Uint8Array(await readFile(inPath));
	if (!outPath) {
		const g = readSpatiaLite(u8);
		console.log(t("gpkgList", { in: inPath, encoding: g.encoding, page: g.pageSize, n: g.layers.length }));
		for (const l of g.layers) console.log(`  ${l.table}  ${l.geometryType}${l.z ? "Z" : ""}${l.m ? "M" : ""}  ${l.crs.label}${l.crs.kind === "other" ? t("notLonLat") : ""}  ${t("rows", { n: num(l.count) })}  ${t("columns", { list: l.columns.filter(c => c.name !== l.geometryColumn).map(c => c.name).join(",") })}`);
		for (const m of g.missing) console.log(t("missingTable", { table: m }));
		for (const w of g.warnings) console.log(`  ⚠ ${w}`);
		return;
	}
	const r = await fromSpatiaLite(u8, { layer: opts.layer, precision: precisionOpt(opts), name: opts.name, ignoreCrs: !!opts["ignore-crs"], tky2jgd: await tkyArg(opts.tky2jgd), patchjgd: await tkyArg(opts.patchjgd), ...attrOpts(opts) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	console.log(t("layerLine", { in: inPath, layer: s.layer, others: othersNote(s), features: num(s.features), vertices: num(s.vertices), columns: s.columns.length, crs: s.crs, reprojected: s.reprojected ? t("toLonLat") : "" }));
	if (s.skipped.length) console.log(t("skippedColumns", { list: skippedList(s.skipped) }));
	if (s.droppedGeometries || s.z || s.m || s.bigints) console.log(t("spatialiteDropped", { n: s.droppedGeometries, nul: s.droppedGeometries - s.emptyGeometries - s.badGeometries, empty: s.emptyGeometries, bad: s.badGeometries, zm: s.z || s.m ? t("zmDropped") : "", bigints: s.bigints ? t("bigintToString", { n: s.bigints }) : "" }));
	for (const w of s.warnings) console.log(`  ⚠ ${w}`);
	console.log(pbfOut(outPath, out, gzip, s));
}

async function dxf2pbf(argv: string[]) {
	const { fromDxf, readDxf } = await import("geopbf/dxf");
	const { pos: [inPath, outPath], opts } = parseArgs("dxf2pbf", argv);
	const u8 = new Uint8Array(await readFile(inPath));
	if (!outPath) {
		const d = readDxf(u8, { encoding: opts.encoding });
		console.log(t("dxfList", { in: inPath, ver: d.header.acadver ?? "?", units: d.header.insunits ?? "?", range: d.header.extmin ? `${d.header.extmin.join(",")} – ${d.header.extmax!.join(",")}` : "?", entities: num(d.entities), blocks: d.blocks.length }));
		console.log(t("dxfKinds", { list: Object.entries(d.counts).map(([k, v]) => `${k}×${v}`).join(" ") }));
		console.log(t("dxfLayers", { list: d.layers.map(l => l.name).join(", ") || t("dxfNoLayerTable") }));
		return;
	}
	const r = await fromDxf(u8, { crs: opts.crs, ignoreCrs: !!opts["ignore-crs"], unitScale: numOpt(opts, "unit", { min: 0 }), encoding: opts.encoding, closedAsPolygon: !opts["closed-lines"],
		precision: precisionOpt(opts), name: opts.name ?? inPath.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, ""), tky2jgd: await tkyArg(opts.tky2jgd), patchjgd: await tkyArg(opts.patchjgd) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	console.log(t("dxfIn", { in: inPath, entities: num(s.entities), inserts: num(s.inserts), features: num(s.features), vertices: num(s.vertices), crs: s.crs, unit: s.reprojected ? t("dxfUnit", { scale: s.unitScale }) : "" }));
	const sk = Object.entries(s.skipped); if (sk.length) console.log(t("dxfSkipped", { list: sk.map(([k, v]) => `${k}×${v}`).join(" ") }));
	if (s.datumApprox) console.log(t("datumApprox"));
	console.log(pbfOut(outPath, out, gzip, s));
}

type GeomCols = { wkt?: string; lon?: string; lat?: string };   // fromTable の stats.geometry（wkt 列か経緯度の 2 列）
async function csv2pbf(argv: string[]) {
	const { fromTable } = await import("geopbf/table");
	const { pos: [inPath, outPath], opts } = parseArgs("csv2pbf", argv);
	const r = await fromTable(new Uint8Array(await readFile(inPath)), { precision: precisionOpt(opts), name: opts.name ?? inPath.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, ""), lon: opts.lon, lat: opts.lat, wkt: opts.wkt, sheet: opts.sheet, encoding: opts.encoding, fallbackEncoding: opts["fallback-encoding"], delimiter: opts.delimiter, ...attrOpts(opts) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	const geom = (s.geometry as GeomCols).wkt ? t("wktColumn", { col: (s.geometry as GeomCols).wkt }) : t("lonLatColumns", { lon: (s.geometry as GeomCols).lon, lat: (s.geometry as GeomCols).lat });
	console.log(t("csvIn", { in: inPath, kind: s.kind, sheet: s.sheet ? t("sheet", { name: s.sheet, others: s.sheets?.length! > 1 ? t("others", { list: s.sheets!.filter(x => x !== s.sheet).join(", ") }) : "" }) : "", rows: num(s.rows), features: num(s.features), dropped: s.droppedGeometries ? t("droppedNoCoords", { n: num(s.droppedGeometries) }) : "", vertices: num(s.vertices), geom, columns: s.columns.length }));
	console.log(pbfOut(outPath, out, gzip, s));
}

async function gdb2pbf(argv: string[]) {
	const { openFileGDB, fromFileGDB, gdbSourceFromFiles } = await import("geopbf/filegdb");
	const { pos: [inPath, outPath], opts } = parseArgs("gdb2pbf", argv);
	const { statSync, readdirSync, openSync, readSync, closeSync } = await import("node:fs");
	const { join } = await import("node:path");
	let source;
	if (statSync(inPath).isDirectory()) {
		const names = readdirSync(inPath);
		source = { names, read: async (name: string, offset = 0, length?: number) => { const p = join(inPath, names.find(n => n.toLowerCase() === name.toLowerCase()) ?? name); const size = statSync(p).size; const n = length === undefined ? size - offset : Math.min(length, size - offset); const buf = Buffer.alloc(Math.max(0, n)); const fd = openSync(p, "r"); try { readSync(fd, buf, 0, buf.length, offset); } finally { closeSync(fd); } return new Uint8Array(buf.buffer, buf.byteOffset, buf.length); } };
	} else {
		const { decodeZIP } = await import("geopbf/decodeZIP");
		const entries = await decodeZIP(new Blob([await readFile(inPath)]));
		if (!entries) throw new Error(t("zipOpenFailed"));
		source = gdbSourceFromFiles(entries);
	}
	if (!outPath) {
		const g = await openFileGDB(source);
		console.log(t("gdbList", { in: inPath, classes: g.layers.length, tables: g.tables.length - g.layers.length }));
		for (const x of g.tables) console.log(`  ${x.name}  ${x.error ? `⚠ ${x.error}` : x.geometryType ? `${x.geometryType}${x.hasZ ? "Z" : ""}${x.hasM ? "M" : ""}  ${x.crs!.label}${x.crs!.kind === "other" ? t("cannotToLonLat") : ""}` : "(table)"}  ${t("rows", { n: num(x.rows!) })}  ${t("columns", { list: x.fields!.filter(f => f.type !== "geometry").map(f => f.name).join(",") })}`);
		return;
	}
	const r = await fromFileGDB(source, { layer: opts.layer, precision: precisionOpt(opts), name: opts.name, ignoreCrs: !!opts["ignore-crs"], tky2jgd: await tkyArg(opts.tky2jgd), patchjgd: await tkyArg(opts.patchjgd), ...attrOpts(opts) });
	const gzip = !opts["no-gzip"];
	let out = Buffer.from(r.pbf.arrayBuffer);
	if (gzip) out = gzipSync(out, { level: 9 });
	await writeFile(outPath, out);
	const s = r.stats;
	console.log(t("gdbLayerLine", { in: inPath, layer: s.layer, others: othersNote(s), type: s.geometryType, rows: num(s.rows!), features: num(s.features), vertices: num(s.vertices), columns: s.columns.length, crs: s.crs, reprojected: s.reprojected ? t("toLonLat") : "" }));
	if (s.datumApprox) console.log(t("datumApprox"));
	if (s.datum?.tky2jgd) console.log(t("tky2jgd", { grid: num(s.datum.tky2jgd.grid), helmert: num(s.datum.tky2jgd.helmert) }));
	if (s.datum?.patchjgd) console.log(t("patchjgd", { grid: num(s.datum.patchjgd.grid), outside: num(s.datum.patchjgd.outside) }));
	if (s.droppedGeometries || s.curves || s.z || s.m || s.skipped.length) console.log(t("gdbDropped", { n: s.droppedGeometries, empty: s.emptyGeometries, multipatch: s.multipatch, curves: s.curves ? t("curvesLinearized", { n: s.curves }) : "", zm: s.z || s.m ? t("zmDropped") : "", skipped: s.skipped.length ? t("skippedColumns", { list: skippedList(s.skipped) }) : "" }));
	console.log(pbfOut(outPath, out, gzip, s));
}

// ── entry ─────────────────────────────────────────────────────────────────────

const [cmd, ...argv] = process.argv.slice(2);
const commands: Record<string, (argv: string[]) => Promise<void>> = { enc, dec, info, lod, cog, pmtiles, parquet, parquet2pbf, equalparquet, equalsplit, gpkg2pbf, spatialite2pbf, dxf2pbf, csv2pbf, gdb2pbf };
if (!cmd || cmd === "--help" || cmd === "-h") { console.log(t("usage")); process.exit(0); }
if (!commands[cmd]) { console.error(t("unknownCommand", { cmd })); console.error(t("usage")); process.exit(2); }
if (argv.includes("--help") || argv.includes("-h")) { console.log(usageFor(cmd)); process.exit(0); }   // <cmd> --help＝そのコマンドの段だけ
try {
	await commands[cmd](argv);
} catch (e) {
	console.error(`geopbf ${cmd}: ${(e as Error).message}`);
	if (e instanceof UsageError) console.error(t("seeHelp", { cmd }));
	process.exit(e instanceof UsageError ? 2 : 1);   // 使い方の誤り＝2・実行時の失敗＝1
}
void SPEC;
