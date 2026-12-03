// 回線なしの地名検索（unmap の M4 の EqualTiles 版・2026-12-04）。端末に保存した「緑と地名」の束（unmap-eqt/plus/face{f}-<id>.pmtiles）の places 層
// （焼き＝packages/ortho-core/scripts/bake-healpix-osm.mjs：kind＝city／town／village／suburb／quarter／neighbourhood／hamlet／station・name・name:en・population）から索引を作り、端末の中だけで引く。
//   indexHpxPlaces(src, face) … 面のアーカイブの一番細かい段のタイルを全部読み、places 層の点を拾う（点は面の (x, y)＝y 上向き・healpixvt の hpxTilePointLonLat と同じ）
//   searchPlaces(list, q)     … 前方一致を先に・含むを後に・種類と人口で並べる（大文字小文字・アクセントを無視）
// MVT は places 層の点だけを読む最小の読み手（unmap の places.ts と同じ・アプリは他のアプリの src を読めない＝写す）。DOM 不使用＝node で検定（tests/t-places.mjs）。
import { listEntries, readTileAt, decompressTile, tileZxy, zoomOfId } from "@ortho-earth/core/pmtiles-extract";
import type { ExtractSource } from "@ortho-earth/core/pmtiles-extract";
import { xyfToLonLat } from "@ortho-earth/core/healpix";

/** 索引の 1 件（rank＝人口の桁＝並べ順） */
export interface Place { name: string; names?: Record<string, string>; kind: string; rank: number; lon: number; lat: number }
/** 索引に入れる名前の鍵（束にあるのは英語の名だけ） */
const NAME_KEYS = ["name:en"];

// ── MVT（places 層の点だけ） ──
type Val = string | number | boolean;
/** MVT の 1 枚から、ある層の点（属性・タイル内の 0..1 の位置） */
export function mvtPoints(buf: Uint8Array, layerName: string): { props: Record<string, Val>; x: number; y: number }[] {
	let p = 0;
	const varint = (): number => { let n = 0, m = 1, c: number; do { c = buf[p++]; n += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return n; };
	const out: { props: Record<string, Val>; x: number; y: number }[] = [];
	const end0 = buf.length;
	const skip = (wire: number) => { if (wire === 0) varint(); else if (wire === 1) p += 8; else if (wire === 2) p += varint(); else if (wire === 5) p += 4; else throw new Error(`mvt: wire type ${wire}`); };
	while (p < end0) {
		const tag = varint();
		if (tag >> 3 !== 3 || (tag & 7) !== 2) { skip(tag & 7); continue; }
		const len = varint(), lend = p + len;
		// 層：先に名前・鍵・値・extent を集め、地物は位置だけ覚えて後で読む
		let name = "", extent = 4096; const keys: string[] = [], vals: Val[] = [], feats: [number, number][] = [];
		while (p < lend) {
			const t = varint(), f = t >> 3, w = t & 7;
			if (f === 1 && w === 2) { const l = varint(); name = new TextDecoder().decode(buf.subarray(p, p + l)); p += l; }
			else if (f === 2 && w === 2) { const l = varint(); feats.push([p, p + l]); p += l; }
			else if (f === 3 && w === 2) { const l = varint(); keys.push(new TextDecoder().decode(buf.subarray(p, p + l))); p += l; }
			else if (f === 4 && w === 2) { const l = varint(), e = p + l; let v: Val = ""; while (p < e) { const vt = varint(), vf = vt >> 3; if (vf === 1) { const sl = varint(); v = new TextDecoder().decode(buf.subarray(p, p + sl)); p += sl; } else if (vf === 2) { v = new DataView(buf.buffer, buf.byteOffset + p, 4).getFloat32(0, true); p += 4; } else if (vf === 3) { v = new DataView(buf.buffer, buf.byteOffset + p, 8).getFloat64(0, true); p += 8; } else if (vf === 4 || vf === 5) v = varint(); else if (vf === 6) { const n = varint(); v = n % 2 ? -(n + 1) / 2 : n / 2; } else if (vf === 7) v = !!varint(); else skip(vt & 7); } vals.push(v); }
			else if (f === 5 && w === 0) extent = varint();
			else skip(w);
		}
		if (name === layerName) {
			const save = p;
			for (const [a, b] of feats) {
				p = a; const props: Record<string, Val> = {}; let type = 0, gx = NaN, gy = NaN;
				while (p < b) {
					const t = varint(), f = t >> 3, w = t & 7;
					if (f === 2 && w === 2) { const l = varint(), e = p + l; while (p < e) { const k = varint(), v = varint(); if (keys[k] != null && vals[v] != null) props[keys[k]] = vals[v]; } }
					else if (f === 3 && w === 0) type = varint();
					else if (f === 4 && w === 2) { const l = varint(), e = p + l; const cmd = varint(); if ((cmd & 7) === 1 && (cmd >> 3) >= 1) { const zz = (n: number) => (n >> 1) ^ -(n & 1); gx = zz(varint()); gy = zz(varint()); } p = e; }
					else skip(w);
				}
				if (type === 1 && Number.isFinite(gx)) out.push({ props, x: gx / extent, y: gy / extent });
			}
			p = save;
		}
		p = lend;
	}
	return out;
}

/** 面 face のアーカイブ（z＝Norder・x＝ix・y＝iy）の一番細かい段（maxOrder 以下）のタイルの places 層から索引を作る。粗い段の点は細かい段にも出る＝一番細かい段だけ読めば足りる */
export async function indexHpxPlaces(src: ExtractSource, face: number, { maxOrder = 12, signal, onProgress }: { maxOrder?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<Place[]> {
	const all = await listEntries(src, signal);
	const zs = new Set(all.map(e => zoomOfId(e.tileId)));
	let z = Math.min(maxOrder, src.header.maxZoom); while (z > 0 && !zs.has(z)) z--;
	const ents = all.filter(e => zoomOfId(e.tileId) === z), n = 2 ** z;
	const seen = new Set<string>(), out: Place[] = [], blobs = new Map<number, { props: Record<string, Val>; x: number; y: number }[]>();
	let done = 0;
	for (const e of ents) {
		signal?.throwIfAborted();
		let pts = blobs.get(e.offset);
		if (!pts) { pts = mvtPoints(await decompressTile(await readTileAt(src, e, signal), src.header.tileCompression), "places"); blobs.set(e.offset, pts); }
		for (let i = 0; i < e.runLength; i++) {
			const [, tx, ty] = tileZxy(e.tileId + i);
			for (const pt of pts) {
				const name = String(pt.props.name ?? "").trim(); if (!name) continue;
				const ll = xyfToLonLat(face, Math.min(1, (tx + pt.x) / n), Math.min(1, (ty + pt.y) / n)), lon = ll[0], lat = ll[1];
				const key = `${name}|${lon.toFixed(3)}|${lat.toFixed(3)}`; if (seen.has(key)) continue; seen.add(key);   // 隣のタイルの余白に重なって出る同じ地名
				const names: Record<string, string> = {}; for (const k of NAME_KEYS) { const v = pt.props[k]; if (typeof v === "string" && v && v !== name) names[k.slice(5)] = v; }
				const pop = +(pt.props.population ?? 0) || 0;
				out.push({ name, ...(Object.keys(names).length ? { names } : {}), kind: String(pt.props.kind ?? ""), rank: pop > 0 ? Math.round(Math.log10(pop) * 10) / 10 : 0, lon: +lon.toFixed(5), lat: +lat.toFixed(5) });
			}
		}
		if (++done % 32 === 0) onProgress?.(done, ents.length);
	}
	onProgress?.(ents.length, ents.length);
	return out;
}

/** 比べるための形（小文字・アクセントを落とす） */
export const fold = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const KIND_W: Record<string, number> = { city: 30, town: 20, station: 15, village: 10, suburb: 10, quarter: 5, neighbourhood: 5, hamlet: 2 };
/** 引く：前方一致 → 語頭一致 → 含む。同じ段の中は都市 > 町 > 駅 > 村…、人口の大きい順。lang＝見せる名前の言語（無ければ現地語・束には英語の名だけ） */
export function searchPlaces(list: Place[], q: string, { limit = 20, lang = "local" }: { limit?: number; lang?: string } = {}): (Place & { label: string })[] {
	const f = fold(q.trim()); if (!f) return [];
	const scored: [number, Place][] = [];
	for (const p of list) {
		const cand = [p.name, ...Object.values(p.names || {})].map(fold);
		let s = -1;
		for (const c of cand) { const v = c.startsWith(f) ? 3 : c.includes(" " + f) || c.includes("-" + f) ? 2 : c.includes(f) ? 1 : 0; if (v > s) s = v; }
		if (s > 0) scored.push([s * 1000 + (KIND_W[p.kind] ?? 0) + p.rank, p]);
	}
	scored.sort((a, b) => b[0] - a[0]);
	// 同じ名前・ほぼ同じ場所（地図と世界の土台の両方に在る）は 1 件に
	const seen = new Set<string>(), out: (Place & { label: string })[] = [];
	const key = lang === "zh" ? "zh-Hans" : lang;
	for (const [, p] of scored) {
		const k = `${p.name}|${Math.round(p.lon * 2)}|${Math.round(p.lat * 2)}`; if (seen.has(k)) continue; seen.add(k);
		out.push({ ...p, label: (lang !== "local" && (p.names?.[key] || (lang === "zh" ? p.names?.zh : undefined))) || p.name });
		if (out.length >= limit) break;
	}
	return out;
}
/** 種類から寄るズーム */
export const zoomForKind = (kind: string): number => kind === "city" ? 10 : kind === "town" ? 12 : kind === "station" ? 15 : 14;
