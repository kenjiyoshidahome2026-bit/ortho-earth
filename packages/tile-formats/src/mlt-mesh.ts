// 3 次元の三角形メッシュ（PLATEAU LOD2 の屋根・壁など）を MLT の層 1 つに書く／読む（2026-12-06・Kenji「書式があれば、それでつくり、描画は自作」）。
//
// MLT の幾何の列には「三角形に割った面」を入れる口がある（TRIANGLES＝地物ごとの三角形の数・INDEX＝頂点の添字・VERTEX＝頂点）。
// ただし頂点は (x, y) の 2 次元だけ（仕様の 3 次元は未実装）。そこで高さ z は次の約束で同じ頂点の列の後ろに置く：
//   ・地物 1 つ＝建物 1 棟＝Polygon・輪 1 つ（輪の頂点＝そのメッシュの頂点の並び・外形ではない）
//   ・INDEX＝三角形の頂点の添字（その地物の最初の頂点から数える）・TRIANGLES＝地物ごとの三角形の数
//   ・VERTEX＝全地物の (x, y) を並べた後ろに、同じ順の z を 1 つずつ（合計が奇数なら 0 を 1 つ足して偶数に）
//     ＝頂点の数 N に対して列の長さは 2N + 2·ceil(N/2)。z の単位は Z_UNIT_M（1 cm）・地面（建物の足元）から上向き
// 公式の解読器（@maplibre/mlt の decodeTile）でそのまま解ける（GpuVector）。z を知らない描き手は、真上から見た三角形（足形の塗り）として読める。
// 符号化は素朴（varint・頂点は成分ごとの差分）＝配る時は束（PMTiles）の gzip に任せる。

/** z の単位（m） */
export const Z_UNIT_M = 0.01;
/** メッシュ 1 つ（建物 1 棟）：xy＝タイルの中の座標（x, y, x, y…・枠の外へはみ出してよい）・z＝頂点ごとの高さ（Z_UNIT_M 単位）・tris＝三角形の頂点の添字 */
export interface MltMesh { xy: Int32Array; z: Int32Array; tris: Uint32Array }

/** バイト列の書き手（mlt-tidy.ts と分け合う） */
export class W {
	b = new Uint8Array(1 << 16); n = 0;
	private need(k: number): void { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b.subarray(0, this.n)); this.b = nb; } }
	byte(v: number): void { this.need(1); this.b[this.n++] = v; }
	varint(v: number): void { this.need(5); v >>>= 0; while (v > 0x7f) { this.b[this.n++] = (v & 0x7f) | 0x80; v >>>= 7; } this.b[this.n++] = v; }
	bytes(a: Uint8Array): void { this.need(a.length); this.b.set(a, this.n); this.n += a.length; }
	out(): Uint8Array { return this.b.slice(0, this.n); }
}
export const zz = (v: number): number => ((v << 1) ^ (v >> 31)) >>> 0;
// ストリームの頭＝[物理の型 << 4 | 論理の型][論理の技 1 << 5 | 技 2 << 2 | 物理の技][値の数][バイト数]（@maplibre/mlt の streamMetadataDecoder と同じ並び）
const LENGTH = 3, DATA = 1, OFFSET = 2, L_PARTS = 2, L_RINGS = 3, L_TRIANGLES = 4, L_DICTIONARY = 6, O_INDEX = 1, O_STRING = 2, D_SINGLE = 1, D_VERTEX = 3, VARINT = 2, CW_DELTA = 2, DELTA = 1;
export function stream(out: W, phys: number, logical: number, llt1: number, count: number, body: W): void {
	out.byte((phys << 4) | logical); out.byte((llt1 << 5) | VARINT); out.varint(count); out.varint(body.n); out.bytes(body.b.subarray(0, body.n));
}

/** メッシュの列 → MLT の層 1 つ（そのままタイルに連結できる）。ground（棟ごとの足元の地面の海抜 m）を渡すと属性の列 ground（FLOAT・null なし）を足す
 *  （2026-12-13 Kenji 裁定 A：LoD2 も Overture の建物と同じく地面の高さを持つ＝標高の束なしで立つ）。z は今どおり足元から。deltaIndex＝添字を 1 つ前との差で書く（MLT の DELTA＝公式の解読器でそのまま解ける）。
 *  source（棟ごとの出どころの符号）を渡すと属性の列 source（STRING・辞書・null なし）を足す（2026-12-27 Kenji「建物ごとにライセンスが違うことを明記すれば」）。符号の意味とライセンスは目録の sources */
export function encodeMltMeshLayer(name: string, extent: number, meshes: readonly MltMesh[], ground?: ArrayLike<number> | null, { deltaIndex = false, source = null }: { deltaIndex?: boolean; source?: readonly string[] | null } = {}): Uint8Array {
	if (ground && ground.length !== meshes.length) throw new Error("mlt-mesh: ground length");
	if (source && source.length !== meshes.length) throw new Error("mlt-mesh: source length");
	const types = new W(), parts = new W(), rings = new W(), ntri = new W(), index = new W(), vert = new W();
	let N = 0, nIdx = 0, pi = 0, px = 0, py = 0;
	for (const m of meshes) {
		const nv = m.xy.length / 2;
		if (m.z.length !== nv || m.tris.length % 3) throw new Error("mlt-mesh: bad mesh");
		types.varint(2); parts.varint(1); rings.varint(nv); ntri.varint(m.tris.length / 3);   // 2＝POLYGON
		for (let i = 0; i < m.tris.length; i++) { if (m.tris[i] >= nv) throw new Error("mlt-mesh: index out of range"); index.varint(deltaIndex ? zz(m.tris[i] - pi) : m.tris[i]); pi = m.tris[i]; }
		for (let i = 0; i < nv; i++) { const x = m.xy[2 * i], y = m.xy[2 * i + 1]; vert.varint(zz(x - px)); vert.varint(zz(y - py)); px = x; py = y; }
		N += nv; nIdx += m.tris.length;
	}
	// z の列：成分ごとの差分は (x, y) の組で進む＝z も 2 つずつ「1 つ前の同じ成分」との差になる
	let i = 0;
	for (const m of meshes) for (let k = 0; k < m.z.length; k++, i++) { const v = m.z[k]; if (i & 1) { vert.varint(zz(v - py)); py = v; } else { vert.varint(zz(v - px)); px = v; } }
	if (N & 1) vert.varint(zz(0 - py));
	const col = new W();
	col.varint(6);
	stream(col, LENGTH, 0, 0, meshes.length, types);
	stream(col, LENGTH, L_PARTS, 0, meshes.length, parts);
	stream(col, LENGTH, L_RINGS, 0, meshes.length, rings);
	stream(col, LENGTH, L_TRIANGLES, 0, meshes.length, ntri);
	stream(col, OFFSET, O_INDEX, deltaIndex ? DELTA : 0, nIdx, index);
	stream(col, DATA, D_VERTEX, CW_DELTA, 2 * N + 2 * Math.ceil(N / 2), vert);
	const nameB = new TextEncoder().encode(name), body = new W();
	body.varint(1); body.varint(nameB.length); body.bytes(nameB); body.varint(extent); body.varint(1 + (ground ? 1 : 0) + (source ? 1 : 0)); body.varint(4);   // タグ 1・列＝幾何（型の番号 4）
	if (ground) { const gn = new TextEncoder().encode("ground"); body.varint(10 + 7 * 2); body.varint(gn.length); body.bytes(gn); }   // FLOAT（7）・null なし＝SCALAR_BASE 10 + 7·2・名前つき
	if (source) { const sn = new TextEncoder().encode("source"); body.varint(10 + 9 * 2); body.varint(sn.length); body.bytes(sn); }   // STRING（9）・null なし
	body.bytes(col.b.subarray(0, col.n));
	if (ground) {   // 浮動小数の列：ストリームの頭（DATA・論理なし・技なし）＋ float32 LE（FLOAT は列の数のストリーム数を持たない）
		const f = new Float32Array(meshes.length); for (let i = 0; i < f.length; i++) f[i] = ground[i];
		const fb = new Uint8Array(f.buffer); body.byte(DATA << 4); body.byte(0); body.varint(f.length); body.varint(fb.length); body.bytes(fb);
	}
	if (source) {   // 文字の列：ストリームの数 3 ＋ 棟ごとの辞書の番号・辞書の語の長さ・辞書の語
		const no = new Map<string, number>(), at = new W(), len = new W(), text = new W();
		for (const s of source) { let k = no.get(s); if (k === undefined) { no.set(s, k = no.size); const b = new TextEncoder().encode(s); len.varint(b.length); text.bytes(b); } at.varint(k); }
		body.varint(3); stream(body, OFFSET, O_STRING, 0, source.length, at); stream(body, LENGTH, L_DICTIONARY, 0, no.size, len);
		body.byte((DATA << 4) | D_SINGLE); body.byte(0); body.varint(no.size); body.varint(text.n); body.bytes(text.b.subarray(0, text.n));
	}
	const o = new W(); o.varint(body.n); o.bytes(body.b.subarray(0, body.n));
	return o.out();
}

/** 解読した幾何（GpuVector の中身）がこの約束のメッシュなら、地物ごとに切り分ける。違えば null（ただの三角形分割済みの面）。
 *  ringOffsets＝地物ごとの頂点の境（輪 1 つずつ）・triangleOffsets＝地物ごとの三角形の境 */
export function splitMltMeshes(n: number, vertexBuffer: ArrayLike<number>, indexBuffer: Uint32Array, triangleOffsets: ArrayLike<number>, ringOffsets: ArrayLike<number> | undefined): MltMesh[] | null {
	if (!ringOffsets || ringOffsets.length !== n + 1 || triangleOffsets.length !== n + 1) return null;
	const N = ringOffsets[n];
	if (vertexBuffer.length !== 2 * N + 2 * Math.ceil(N / 2) || N === 0) return null;
	const out = new Array<MltMesh>(n);
	// 写さずに元の列の窓（subarray）を返す（2026-12-06・新宿区で写しが解読の 1 割強だった）＝列はこの層の物・読む側が xy を書き換えてよい（タイルの枠への裏返し）
	if (vertexBuffer instanceof Int32Array) {
		for (let i = 0; i < n; i++) { const a = ringOffsets[i], b = ringOffsets[i + 1]; out[i] = { xy: vertexBuffer.subarray(2 * a, 2 * b), z: vertexBuffer.subarray(2 * N + a, 2 * N + b), tris: indexBuffer.subarray(triangleOffsets[i] * 3, triangleOffsets[i + 1] * 3) }; }
		return out;
	}
	for (let i = 0; i < n; i++) {
		const a = ringOffsets[i], b = ringOffsets[i + 1], nv = b - a, xy = new Int32Array(nv * 2), z = new Int32Array(nv);
		for (let k = 0; k < nv; k++) { xy[2 * k] = vertexBuffer[2 * (a + k)]; xy[2 * k + 1] = vertexBuffer[2 * (a + k) + 1]; z[k] = vertexBuffer[2 * N + a + k]; }
		out[i] = { xy, z, tris: indexBuffer.slice(triangleOffsets[i] * 3, triangleOffsets[i + 1] * 3) };
	}
	return out;
}
