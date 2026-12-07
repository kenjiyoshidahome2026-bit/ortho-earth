// MVT（Mapbox Vector Tile）自前デコード（pbf 直読み）。
// 返り値は source-layer 名 → { extent, features:[{type, props, geom, id}] }。
// geom はフラット表現 { coords: Int32Array([x,y,x,y,…]), ends: [各リング/線の終端coord添字…] }。
// 旧 @mapbox/vector-tile の loadGeometry() は毎頂点 {x,y} Point オブジェクトを生成し、消費側(build/buildings)が
// また flat 配列へ詰め直していた＝二度手間+GC圧。フラット直行でこの中間表現ごと消す。
// ClosePath はリング先頭点の複製を追記（loadGeometry 互換＝リングは閉じて返る）。
// 形式の差し込み口（#88）：MVT はここで自分を登録簿（tileformat.js）へ登録し、他の形式（MLT）は "#tile-formats"（package.json の imports・
// 既定＝何も足さない）をアプリの vite alias が差し替えて登録する。呼び出し元は decodeTile(bytes, need, encoding) だけを呼ぶ。
import "#tile-formats";
import Pbf from "geopbf/pbf";
import { registerTileFormat, loadTileFormat, decodeTile, tileFormatReady, type DecodedTile, type DecodedFeature, type DecodedGeom, type DecodedGeomType, type TileData } from "./tileformat.ts";
export { decodeTile, loadTileFormat, registerTileFormat, tileFormatReady };
export type { DecodedTile, DecodedFeature, DecodedGeom, DecodedLayer, TileData, EmptyTile } from "./tileformat.ts";

const GEOM_TYPE: Record<number, DecodedGeomType> = { 1: "Point", 2: "LineString", 3: "Polygon" };

/** style の最小の形（layers の type／source-layer・schema.buildings.layer） */
export interface StyleLike { layers: { type?: string; "source-layer"?: string }[]; schema?: { buildings?: { layer?: string } | null } | null }

// style が実際に参照する source-layer 集合（fill/line/symbol の source-layer ∪ 申告された建物層）。
// これ以外の層（等高線 Cntr・未使用注記など optimal_bvmap は層が多い）は features どころか
// keys/values の文字列デコードごと素通りできる（旧実装は未使用層でも keys/values を全デコードしていた）。
export function neededSourceLayers(style: StyleLike): Set<string> {
	const set = new Set<string>();
	const bl = style.schema && style.schema.buildings && style.schema.buildings.layer;
	if (bl) set.add(bl);             // 建物層は style 側の申告（buildings.js が直に引く層＝style.layers には現れない）
	for (const L of style.layers) {
		if ((L.type === "fill" || L.type === "line" || L.type === "symbol") && L["source-layer"]) set.add(L["source-layer"]);
	}
	return set;
}

// need（Set）を渡すと未参照層をスキップ。未指定なら全層デコード（後方互換）。
export function decodeMVT(buf: Uint8Array | ArrayBuffer, need?: Set<string> | null): DecodedTile {
	const pbf = new Pbf(buf);
	const out: DecodedTile = {};
	while (pbf.pos < pbf.length) {
		const tag = pbf.readVarint();
		if (tag === 26) readLayer(pbf, pbf.readVarint() + pbf.pos, out, need);   // tile.layers (field 3)
		else pbf.skip(tag);
	}
	return out;
}

function readLayer(pbf: Pbf, end: number, out: DecodedTile, need: Set<string> | null | undefined): void {
	// 1パス目：位置だけ拾う（フィールド順は仕様上不定なので name 確定後に本デコード）。
	// need 外の層はここで捨てる＝keys/values/features は生バイトのまま触らない。
	let name = "", extent = 4096;
	const featPos: number[] = [], keyPos: number[] = [], valPos: number[] = [];
	while (pbf.pos < end) {
		const tag = pbf.readVarint();
		if (tag === 10) name = pbf.readString();                    // name (field 1)
		else if (tag === 18) { featPos.push(pbf.pos); pbf.skip(tag); }   // features (field 2)
		else if (tag === 26) { keyPos.push(pbf.pos); pbf.skip(tag); }    // keys (field 3)
		else if (tag === 34) { valPos.push(pbf.pos); pbf.skip(tag); }    // values (field 4)
		else if (tag === 40) extent = pbf.readVarint();             // extent (field 5)
		else pbf.skip(tag);
	}
	if (!featPos.length || (need && !need.has(name))) return;
	const keys = new Array<string>(keyPos.length), values = new Array<unknown>(valPos.length);
	for (let i = 0; i < keyPos.length; i++) { pbf.pos = keyPos[i]; keys[i] = pbf.readString(); }
	for (let i = 0; i < valPos.length; i++) { pbf.pos = valPos[i]; values[i] = readValue(pbf); }
	const features = new Array<DecodedFeature>(featPos.length);
	for (let i = 0; i < featPos.length; i++) { pbf.pos = featPos[i]; features[i] = readFeature(pbf, keys, values); }
	pbf.pos = end;
	out[name] = { extent, features };
}

// layer.values の1要素（oneof: string/float/double/int/uint/sint/bool）
function readValue(pbf: Pbf): unknown {
	const end = pbf.readVarint() + pbf.pos;
	let v: unknown = null;
	while (pbf.pos < end) {
		const tag = pbf.readVarint();
		v = tag === 10 ? pbf.readString()
			: tag === 21 ? pbf.readFloat()
			: tag === 25 ? pbf.readDouble()
			: tag === 32 ? pbf.readVarint64()
			: tag === 40 ? pbf.readVarint()
			: tag === 48 ? pbf.readSVarint()
			: tag === 56 ? pbf.readBoolean()
			: (pbf.skip(tag), null);
	}
	return v;
}

function readFeature(pbf: Pbf, keys: string[], values: unknown[]): DecodedFeature {
	const end = pbf.readVarint() + pbf.pos;
	const props: Record<string, unknown> = Object.create(null);
	let id: number | undefined, type = 0, geom: DecodedGeom | null = null;
	while (pbf.pos < end) {
		const tag = pbf.readVarint();
		if (tag === 8) id = pbf.readVarint();                        // id
		else if (tag === 18) {                                        // tags＝(keyIdx,valIdx) のペア列
			const tEnd = pbf.readVarint() + pbf.pos;
			while (pbf.pos < tEnd) props[keys[pbf.readVarint()]] = values[pbf.readVarint()];
		} else if (tag === 24) type = pbf.readVarint();              // geometry type
		else if (tag === 34) geom = readGeometry(pbf);               // geometry commands
		else pbf.skip(tag);
	}
	return { type: GEOM_TYPE[type], props, geom, id };
}

// geometry commands → フラット coords + ends。共有スクラッチに展開し feature 毎に1回の slice で確定。
let scratch = new Int32Array(1 << 12);
function grow(min: number): void { const b = new Int32Array(Math.max(scratch.length * 2, min)); b.set(scratch); scratch = b; }
// 形状の命令列は 32 ビットの varint の並び＝ここだけ器（Pbf）を通さず、バイト列を直に読む（2026-12-07）。
// 旧＝頂点ごとに pbf.readSVarint() を 2 回（readVarint の呼び出し＋ % と / の浮動小数のジグザグ）＝M1 の実測で、中間ズームの寄り引き 1 往復の
// CPU 20 秒のうち 6.7 秒（readSVarint 4.4＋readGeometry 2.3）がここだった。値は同じ（符号なし 32 ビット → ジグザグ → 符号つき 32 ビット）
let gB: Uint8Array = new Uint8Array(0), gP = 0;
function gv(): number {
	let b = gB[gP++], v = b & 0x7f; if (b < 0x80) return v;
	b = gB[gP++]; v |= (b & 0x7f) << 7; if (b < 0x80) return v;
	b = gB[gP++]; v |= (b & 0x7f) << 14; if (b < 0x80) return v;
	b = gB[gP++]; v |= (b & 0x7f) << 21; if (b < 0x80) return v;
	b = gB[gP++]; v |= (b & 0x0f) << 28;
	while (b >= 0x80) b = gB[gP++];   // 32 ビットを越える分は読み飛ばす（形状には現れない）
	return v;
}
function readGeometry(pbf: Pbf): DecodedGeom {
	const end = pbf.readVarint() + pbf.pos;
	const ends: number[] = [];
	let n = 0, lineStart = -1;   // lineStart＝現在の線/リング先頭の coords 添字（-1=未開始）
	let cmd = 1, length = 0, x = 0, y = 0, v = 0;
	gB = pbf.buf; gP = pbf.pos;
	while (gP < end) {
		if (length <= 0) {
			v = gv();
			cmd = v & 7; length = v >>> 3;
			if (length === 0) continue;
		}
		length--;
		if (cmd === 1) {          // MoveTo＝新しい線/リング開始
			v = gv(); x += (v >>> 1) ^ -(v & 1); v = gv(); y += (v >>> 1) ^ -(v & 1);
			if (lineStart >= 0) ends.push(n);
			lineStart = n;
			if (n + 2 > scratch.length) grow(n + 2);
			scratch[n++] = x; scratch[n++] = y;
		} else if (cmd === 2) {   // LineTo
			v = gv(); x += (v >>> 1) ^ -(v & 1); v = gv(); y += (v >>> 1) ^ -(v & 1);
			if (lineStart >= 0) {
				if (n + 2 > scratch.length) grow(n + 2);
				scratch[n++] = x; scratch[n++] = y;
			}
		} else if (cmd === 7) {   // ClosePath＝先頭点を複製（loadGeometry 互換）
			if (lineStart >= 0) {
				if (n + 2 > scratch.length) grow(n + 2);
				scratch[n] = scratch[lineStart]; scratch[n + 1] = scratch[lineStart + 1]; n += 2;
			}
		} else { pbf.pos = gP; throw new Error(`unknown command ${cmd}`); }
	}
	pbf.pos = gP;
	if (lineStart >= 0) ends.push(n);
	return { coords: scratch.slice(0, n), ends };
}

/** polygons の 1 要素＝[そのポリゴンの coords（subarray）, 穴の頂点添字] */
export type PolygonRings = [Int32Array, number[]];
// フラット geom のリング群を [flatCoords, holeIndices] のポリゴン単位に分割（build/buildings 共用）。
// 外周リング(正の面積)が新しいポリゴンを開始し、続く負の面積リングは穴。
// ポリゴンを成すリングは coords 内で連続＝subarray のゼロコピー（earcut は穴を頂点添字 holes で受ける）。
export function polygons(geom: DecodedGeom): PolygonRings[] {
	const { coords, ends } = geom;
	const out: PolygonRings[] = [];
	let ps = -1, holes: number[] | null = null, prev = 0;
	for (let r = 0; r < ends.length; r++) {
		const s = prev, e = ends[r]; prev = e;
		if (signedArea(coords, s, e) >= 0 || ps < 0) {   // 外周（または最初）
			if (ps >= 0) out.push([coords.subarray(ps, s), holes!]);
			ps = s; holes = [];
		} else holes!.push((s - ps) >> 1);                 // 穴＝ポリゴン先頭からの頂点添字
	}
	if (ps >= 0) out.push([coords.subarray(ps, prev), holes!]);
	return out;
}

export function signedArea(c: ArrayLike<number>, s: number, e: number): number {
	let sum = 0;
	for (let i = s; i < e; i += 2) {
		const j = i + 2 < e ? i + 2 : s;
		sum += c[i] * c[j + 1] - c[j] * c[i + 1];
	}
	return sum / 2;
}

// MVT＝既定の形式（PMTiles の tileType 1）。登録は decode.js を読んだ realm（main／各 worker）ごとに済む
registerTileFormat({ name: "mvt", pmtilesType: 1, decode: decodeMVT });

/** transformRequest の結果（#37） */
export interface FetchInit { headers?: HeadersInit; credentials?: RequestCredentials }
// init＝{ headers, credentials }（transformRequest の結果・#37）。bytes＝取得済みの本体（addProtocol の読み口が main で取った物）。
// encoding＝タイルの形式（style の vector source の "encoding"・既定 "mvt"・#88）＝遅延読み込みの形式はここで待ってから同期に解く
export async function fetchMVT(url: string, signal?: AbortSignal | null, need?: Set<string> | null, init: FetchInit | null = null, bytes: ArrayBuffer | null = null, encoding = "mvt"): Promise<TileData> {
	if (bytes) { await loadTileFormat(encoding); return bytes.byteLength ? decodeTile(new Uint8Array(bytes), need, encoding) : { __empty: true }; }   // 読み口の空＝「そこに無い」
	const r = await fetch(url, { signal, ...(init?.headers ? { headers: init.headers } : {}), ...(init?.credentials ? { credentials: init.credentials } : {}) });
	// 404/204＝「そこにタイルが無い」という正当なデータ（optimal_bvmap は日本域のみ＝広域ビューでは
	// 国外・外洋のタイルが常に404）。エラーでなく空タイルとして ready 扱い＝リトライも失敗計上もしない。
	// __empty＝図郭外の印（build 側が「標高ゲート付き全面水域」を敷く判定に使う。source-layer 名とは衝突しない）
	if (r.status === 404 || r.status === 204) return { __empty: true };
	if (!r.ok) throw new Error(`${encoding.toUpperCase()} HTTP ${r.status} ${url}`);
	const buf = await r.arrayBuffer();
	await loadTileFormat(encoding);
	return decodeTile(new Uint8Array(buf), need, encoding);
}
