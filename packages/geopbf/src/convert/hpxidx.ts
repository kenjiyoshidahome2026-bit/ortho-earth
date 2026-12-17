// convert/hpxidx.ts ── HEALPix 順の GeoParquet（toGeoParquet order "healpix"）の横に置く「描く用の小さな目録」（.hpxidx・2026-12-17）。
// 何のため：全球では footer が大きすぎる（行のまとまり 40 万個 × 約 735 B＝約 290 MB）。描く側が要るのは「どのまとまりのどのバイトを読むか」だけ＝
//   まとまりごとに 番号の最小・最大・行数・描く列のチャンクの位置と長さ（差分＋varint・1 まとまり約 26 B）を、PMTiles と同じく 2 段（根＋葉）に置く。
//   footer はそのまま残す＝DuckDB などの解析は今までどおり。目録は描く読み手（core の healpix-pq-src）だけが読む。
// 形（v1）：
//   "HPXI" ＋ u32le 頭の長さ ＋ 頭（JSON）＋ 葉の並び（バイナリ）
//   頭：{ version, parquet: { size }, key, keyOrder, lat, numRows, groups, columns: [{ name, codec, leaf }], blocks: [[段, 番号の最小, 番号の最大, 葉の位置, 葉の長さ, まとまりの数]] }
//     葉の位置は「頭の後ろ」からのバイト。blocks は段ごとに番号順（段どうしは粗い順）。1 枚の葉は 1 つの段の中だけ（段をまたがない）
//   葉：まとまりごとに varint（番号の最小 − 前のまとまりの番号の最小・葉の頭は blocks の最小から）・varint（最大 − 最小）・varint 行数 ・
//       列ごとに zigzag（チャンクの頭 − 前のチャンクの終わり）・varint 長さ・zigzag（値の数 − 行数）
import { parseFooter, decodeChunk, type Footer, type Leaf, type TStruct } from "./parquet-read.ts";
import { HPX_META_KEY, type HpxParquetMeta } from "./hpx.ts";

export const HPXIDX_MAGIC = "HPXI";
export interface HpxIdxColumn { name: string; codec: number; leaf: Leaf }
export interface HpxIdxHeader {
	version: 1; parquet: { size: number }; key: string; keyOrder: number; lat: HpxParquetMeta["lat"]; numRows: number; groups: number;
	columns: HpxIdxColumn[];
	/** 幾何の列（columns の中の名）と形：int＝描く用の整数の列（precision＝度の小数の桁）・wkb */
	geom: { column: string; encoding: "int" | "wkb"; precision?: number } | null;
	/** [段, 番号の最小, 番号の最大, 葉の位置, 葉の長さ, まとまりの数] */
	blocks: [number, number, number, number, number, number][];
}
/** 葉を解いた 1 まとまり：番号の範囲・行数・列ごとの [頭, 長さ, 値の数] */
export interface HpxIdxGroup { kmin: number; kmax: number; rows: number; chunks: [number, number, number][] }

/** Parquet の footer の在り処（末尾 8 バイト）から footer のバイト列を切り出す */
export function parquetFooterBytes(file: Uint8Array): Uint8Array {
	const n = file.length, dv = new DataView(file.buffer, file.byteOffset, n);
	if (n < 12 || String.fromCharCode(file[n - 4], file[n - 3], file[n - 2], file[n - 1]) !== "PAR1") throw new Error("hpxidx: not a Parquet file");
	const len = dv.getInt32(n - 8, true);
	return file.subarray(n - 8 - len, n - 8);
}

class W { a = new Uint8Array(1024); n = 0;
	byte(b: number) { if (this.n === this.a.length) { const b2 = new Uint8Array(this.n * 2); b2.set(this.a); this.a = b2; } this.a[this.n++] = b; }
	uv(v: number) { if (!(v >= 0) || !Number.isFinite(v)) throw new Error("hpxidx: bad varint " + v); while (v >= 0x80) { this.byte((v % 128) | 0x80); v = Math.floor(v / 128); } this.byte(v); }
	sv(v: number) { this.uv(v < 0 ? -2 * v - 1 : 2 * v); }
	bytes(u: Uint8Array) { for (const b of u) this.byte(b); }
	out() { return this.a.slice(0, this.n); } }

const i64 = (b: unknown): number | undefined => b instanceof Uint8Array && b.byteLength >= 8 ? (() => { const dv = new DataView(b.buffer, b.byteOffset, 8); return dv.getInt32(4, true) * 4294967296 + dv.getUint32(0, true); })() : undefined;
const spanOf = (cm: TStruct): [number, number] => { const d = cm[11] as number | undefined, p = cm[9] as number; return [d !== undefined ? Math.min(d, p) : p, (cm[7] as number | undefined) ?? 0]; };

/** HEALPix 順の GeoParquet のバイト列（全体か footer）→ 目録。columns＝描く列（既定＝番号の列＋描く用の整数の列があればそれ・無ければ WKB の列＋高さ "height" があれば）。
 *  leafGroups＝葉 1 枚のまとまりの数（既定 256＝葉 1 枚 約 7 KB） */
export function buildHpxIdx(src: { file?: Uint8Array; footer?: Uint8Array; size?: number }, opts: { columns?: string[]; leafGroups?: number } = {}): Uint8Array {
	const foot = src.footer ?? parquetFooterBytes(src.file!), size = src.size ?? src.file?.length ?? 0;
	const F: Footer = parseFooter(foot);
	const mv = F.keyValue[HPX_META_KEY]; if (!mv) throw new Error("hpxidx: not a HEALPix-ordered GeoParquet (no " + HPX_META_KEY + ")");
	const meta = JSON.parse(mv) as HpxParquetMeta;
	let cols = opts.columns;
	if (!cols) {
		const names = new Set(F.columns.map(c => c.name)), gi = F.keyValue["geopbf:geom_int"] ? JSON.parse(F.keyValue["geopbf:geom_int"]!).column as string : null;
		let gname = "geometry"; try { gname = JSON.parse(F.keyValue.geo ?? "{}").primary_column ?? "geometry"; } catch { /* 既定 */ }
		cols = [meta.key, gi && names.has(gi) ? gi : gname, ...(names.has("height") ? ["height"] : [])];
	}
	const ci = cols.map(n => { const k = F.leaves.findIndex(l => l.name === n); if (k < 0) throw new Error("hpxidx: no column " + n); if (F.leaves[k].repeated) throw new Error("hpxidx: repeated column " + n); return k; });
	const keyCi = F.leaves.findIndex(l => l.name === meta.key);
	const columns: HpxIdxColumn[] = ci.map((k, j) => ({ name: cols![j], codec: (((F.rowGroups[0]?.chunks.find(ch => JSON.stringify((ch[3] as TStruct)?.[3]) === F.leaves[k].pathKey)?.[3]) as TStruct | undefined)?.[4] as number | undefined) ?? 0, leaf: F.leaves[k] }));
	const per = opts.leafGroups ?? 256, body = new W(), blocks: HpxIdxHeader["blocks"] = [];
	for (const L of meta.levels) {
		for (let g0 = L.rowGroups[0]; g0 < L.rowGroups[1]; g0 += per) {
			const g1 = Math.min(L.rowGroups[1], g0 + per), leaf = new W();
			let prevK = -1, prevEnd = 0, bmin = Infinity, bmax = -Infinity, n = 0;
			const ents: { kmin: number; kmax: number; rows: number; ch: [number, number, number][] }[] = [];
			for (let g = g0; g < g1; g++) {
				const rg = F.rowGroups[g], byPath = new Map(rg.chunks.map(ch => [JSON.stringify((ch[3] as TStruct)?.[3]), ch[3] as TStruct]));
				const kc = byPath.get(F.leaves[keyCi].pathKey!), st = kc?.[12] as TStruct | undefined;
				const kmin = i64(st?.[6] ?? st?.[2]), kmax = i64(st?.[5] ?? st?.[1]);
				if (kmin === undefined || kmax === undefined || kmin < 0) continue;   // 幾何の無い行（目録の末尾の段）は描かない
				const ch = ci.map(k => { const cm = byPath.get(F.leaves[k].pathKey!); if (!cm) throw new Error("hpxidx: row group " + g + " has no chunk for " + F.leaves[k].name); const [from, len] = spanOf(cm); return [from, len, (cm[5] as number | undefined) ?? rg.numRows] as [number, number, number]; });
				ents.push({ kmin, kmax, rows: rg.numRows, ch });
				if (kmin < bmin) bmin = kmin; if (kmax > bmax) bmax = kmax;
			}
			if (!ents.length) continue;
			prevK = bmin;
			for (const e of ents) {
				leaf.uv(e.kmin - prevK); leaf.uv(e.kmax - e.kmin); leaf.uv(e.rows); prevK = e.kmin;
				for (const [from, len, nv] of e.ch) { leaf.sv(from - prevEnd); leaf.uv(len); leaf.sv(nv - e.rows); prevEnd = from + len; }
				n++;
			}
			const lb = leaf.out();
			blocks.push([L.level, bmin, bmax, body.n, lb.length, n]);
			body.bytes(lb);
		}
	}
	let gi: { column: string; precision: number } | null = null; try { const v = F.keyValue["geopbf:geom_int"]; if (v) gi = JSON.parse(v); } catch { /* 無し */ }
	let gname = "geometry"; try { gname = JSON.parse(F.keyValue.geo ?? "{}").primary_column ?? "geometry"; } catch { /* 既定 */ }
	const geom: HpxIdxHeader["geom"] = gi && cols.includes(gi.column) ? { column: gi.column, encoding: "int", precision: +gi.precision } : cols.includes(gname) ? { column: gname, encoding: "wkb" } : null;
	const head: HpxIdxHeader = { version: 1, parquet: { size }, key: meta.key, keyOrder: meta.keyOrder, lat: meta.lat, numRows: F.numRows, groups: F.rowGroups.length, columns, geom, blocks };
	const hj = new TextEncoder().encode(JSON.stringify(head)), out = new Uint8Array(8 + hj.length + body.n);
	out.set(new TextEncoder().encode(HPXIDX_MAGIC), 0); new DataView(out.buffer).setUint32(4, hj.length, true); out.set(hj, 8); out.set(body.out(), 8 + hj.length);
	return out;
}

/** 目録の頭を読む（先頭のバイト列＝最低 8 バイト＋頭の長さ）。足りなければ need＝要るバイト数を返す */
export function readHpxIdxHeader(u8: Uint8Array): { header: HpxIdxHeader; bodyStart: number } | { need: number } {
	if (u8.length < 8) return { need: 8 };
	if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== HPXIDX_MAGIC) throw new Error("hpxidx: bad magic");
	const hl = new DataView(u8.buffer, u8.byteOffset, 8).getUint32(4, true);
	if (u8.length < 8 + hl) return { need: 8 + hl };
	const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl))) as HpxIdxHeader;
	if (header.version !== 1) throw new Error("hpxidx: unsupported version " + header.version);
	return { header, bodyStart: 8 + hl };
}
/** 葉 1 枚を解く */
export function decodeHpxIdxLeaf(u8: Uint8Array, block: HpxIdxHeader["blocks"][number], ncol: number): HpxIdxGroup[] {
	let p = 0;
	const uv = (): number => { let b = u8[p++], v = b & 0x7f, m = 128; while (b & 0x80) { b = u8[p++]; v += (b & 0x7f) * m; m *= 128; } return v; };
	const sv = (): number => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
	const out: HpxIdxGroup[] = [];
	let prevK = block[1], prevEnd = 0;
	for (let i = 0; i < block[5]; i++) {
		const kmin = prevK + uv(), kmax = kmin + uv(), rows = uv(); prevK = kmin;
		const chunks: [number, number, number][] = [];
		for (let c = 0; c < ncol; c++) { const from = prevEnd + sv(), len = uv(), nv = rows + sv(); chunks.push([from, len, nv]); prevEnd = from + len; }
		out.push({ kmin, kmax, rows, chunks });
	}
	return out;
}
/** 目録の 1 チャンク（列 c）を解く＝footer を読まずに値の配列へ */
export function decodeHpxIdxChunk(buf: Uint8Array, col: HpxIdxColumn, chunk: [number, number, number], rows: number): Promise<unknown[]> {
	const cm: TStruct = { 4: col.codec, 5: chunk[2], 7: chunk[1], 9: chunk[0] };
	return decodeChunk(buf, cm, col.leaf, rows);
}
