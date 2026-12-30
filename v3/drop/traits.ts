// 3D Tiles の地物の属性（worker の中）：頂点ごとの地物の番号と、番号から引く表。読むのは EXT_mesh_features・EXT_structural_metadata と、1.0 の batch table（階層つきも）。
// 決まりは V2（packages/globe の mesh-features.ts・tiles3d-metadata.ts）と同じ。番号が絵に書いてある物（featureId の texture）は読まない。
import type { GltfRead } from "../src/glb.ts";

export type Props = Record<string, unknown>;
export interface Table {
	count: number;
	columns: Record<string, unknown[]>;
}
/** 地物の無い頂点 */
export const NONE = 0xffffffff;
type Typed =
	| Int8Array
	| Uint8Array
	| Int16Array
	| Uint16Array
	| Int32Array
	| Uint32Array
	| Float32Array
	| Float64Array
	| BigInt64Array
	| BigUint64Array;
type Ctor = { new (b: ArrayBuffer, o?: number, n?: number): Typed; BYTES_PER_ELEMENT: number };
const KINDS = new Map<string, Ctor>([
	["INT8", Int8Array],
	["UINT8", Uint8Array],
	["INT16", Int16Array],
	["UINT16", Uint16Array],
	["INT32", Int32Array],
	["UINT32", Uint32Array],
	["INT64", BigInt64Array],
	["UINT64", BigUint64Array],
	["FLOAT32", Float32Array],
	["FLOAT64", Float64Array],
	["BYTE", Int8Array],
	["UNSIGNED_BYTE", Uint8Array],
	["SHORT", Int16Array],
	["UNSIGNED_SHORT", Uint16Array],
	["INT", Int32Array],
	["UNSIGNED_INT", Uint32Array],
	["FLOAT", Float32Array],
	["DOUBLE", Float64Array],
] as [string, Ctor][]);
const WIDE = new Map([
		["SCALAR", 1],
		["VEC2", 2],
		["VEC3", 3],
		["VEC4", 4],
		["MAT2", 4],
		["MAT3", 9],
		["MAT4", 16],
	]),
	MOST = new Map([
		["INT8", 127],
		["UINT8", 255],
		["INT16", 32767],
		["UINT16", 65535],
		["INT32", 2147483647],
		["UINT32", 4294967295],
	]);
const typed = (b: Uint8Array, kind: string, n: number): Typed => {
	const T = KINDS.get(kind);
	if (!T) throw new Error(`type ${kind}`);
	const need = n * T.BYTES_PER_ELEMENT;
	if (b.length < need) throw new Error("the table is cut short");
	return new T(b.slice(0, need).buffer as ArrayBuffer);
};
/** JS の数に収まらない整数は、字にする */
const plain = (v: number | bigint): number | string =>
	typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)) : v;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** 縮めた数を戻す（normalized → scale → offset）。成分ごとの値も可 */
const grown = (v: unknown, c: any, p: any, i = 0): unknown => {
	if (typeof v !== "number") return v;
	const at = (q: any): number | undefined => (Array.isArray(q) ? q[i] : q),
		most = c.normalized && MOST.get(c.componentType);
	if (most) v = Math.max((v as number) / most, -1);
	return (v as number) * (at(p?.scale ?? c.scale) ?? 1) + (at(p?.offset ?? c.offset) ?? 0);
};

function column(c: any, p: any, count: number, bytes: (view: number) => Uint8Array, enums: any): unknown[] {
	const rows = <T>(f: (r: number) => T): T[] => Array.from({ length: count }, (_, r) => f(r)),
		offsets = (view: number, kind: string | undefined, n: number): number[] =>
			Array.from(typed(bytes(view), kind ?? "UINT32", n + 1) as ArrayLike<number>, Number);
	const none = (v: unknown): unknown => (c.noData !== undefined && same(v, c.noData) ? (c.default ?? null) : v),
		starts = c.array && !c.count ? offsets(p.arrayOffsets, p.arrayOffsetType, count) : null,
		k = c.array ? (c.count ?? 0) : 1,
		total = starts ? starts[count] : k * count,
		span = (r: number): [number, number] => (starts ? [starts[r], starts[r + 1]] : [r * k, (r + 1) * k]);
	const values = <T>(one: (i: number) => T): unknown[] =>
		rows((r) => {
			const [a, b] = span(r);
			return none(c.array ? Array.from({ length: b - a }, (_, i) => one(a + i)) : one(a));
		});
	if (c.type === "STRING") {
		const b = bytes(p.values),
			at = offsets(p.stringOffsets, p.stringOffsetType, total),
			d = new TextDecoder();
		return values((i) => d.decode(b.subarray(at[i], at[i + 1])));
	}
	if (c.type === "BOOLEAN") {
		const b = bytes(p.values);
		return values((i) => !!(b[i >> 3] & (1 << (i & 7))));
	}
	if (c.type === "ENUM") {
		const e = enums?.[c.enumType];
		if (!e) throw new Error(`enum ${c.enumType}`);
		const v = typed(bytes(p.values), e.valueType ?? "UINT16", total),
			names = new Map(e.values?.map((q: any) => [q.value, q.name]));
		return values((i) => names.get(Number(v[i])) ?? Number(v[i]));
	}
	const w = WIDE.get(c.type);
	if (!w) throw new Error(`type ${c.type}`);
	const v = typed(bytes(p.values), c.componentType, total * w);
	const raw = (i: number): unknown => (w === 1 ? plain(v[i]) : Array.from({ length: w }, (_, q) => plain(v[i * w + q]))); // noData は、戻す前の値で比べる
	const one = (i: number): unknown => {
		const q = raw(i);
		if (c.noData !== undefined && same(q, c.noData)) return c.default ?? null;
		return Array.isArray(q) ? q.map((x, j) => grown(x, c, p, j)) : grown(q, c, p);
	};
	return c.array
		? rows((r) => {
				const [a, b] = span(r);
				return Array.from({ length: b - a }, (_, i) => one(a + i));
			})
		: rows(one);
}
/** EXT_structural_metadata の表。読めない列は落とす */
export function tablesOf(meta: any, bytes: (view: number) => Uint8Array): Table[] {
	return (meta?.propertyTables ?? []).map((t: any): Table => {
		const columns: Table["columns"] = Object.create(null),
			count = t.count | 0;
		for (const [name, c] of Object.entries<any>(meta.schema?.classes?.[t.class]?.properties ?? {})) {
			const p = t.properties?.[name];
			try {
				if (p) columns[name] = column(c, p, count, bytes, meta.schema.enums);
				else if (c.default !== undefined) columns[name] = Array(count).fill(c.default);
			} catch (e) {
				console.warn(`${name}: ${(e as Error).message}`);
			}
		}
		return { count, columns };
	});
}
/** batch table の 1 列：JSON の並びか、後ろのバイト列 */
function batched(v: any, bin: Uint8Array, n: number, kind?: string): unknown[] | null {
	if (Array.isArray(v)) return v.slice(0, n);
	if (typeof v?.byteOffset !== "number") return null;
	const w = WIDE.get(v.type ?? "SCALAR") ?? 1;
	try {
		const a = typed(bin.subarray(v.byteOffset), v.componentType ?? kind, n * w);
		return Array.from({ length: n }, (_, i) => (w === 1 ? plain(a[i]) : Array.from({ length: w }, (_, k) => plain(a[i * w + k]))));
	} catch {
		return null;
	}
}
export function batchTable(J: any, bin: Uint8Array, count: number): Table | null {
	if (!J || !(count > 0)) return null;
	const columns: Table["columns"] = Object.create(null);
	for (const [k, v] of Object.entries(J))
		if (k !== "extensions" && k !== "extras") {
			const c = batched(v, bin, count);
			if (c) columns[k] = c;
		}
	const h = J.extensions?.["3DTILES_batch_table_hierarchy"];
	if (h)
		try {
			family(h, bin, count, columns);
		} catch (e) {
			console.warn(`the batch table's hierarchy: ${(e as Error).message}`);
		}
	return Object.keys(columns).length ? { count, columns } : null;
}
/** 階層（3DTILES_batch_table_hierarchy）を平らに：自分の値、無ければ親を近い順に。__class＝自分の組・__classes＝自分と先祖の組 */
function family(h: any, bin: Uint8Array, count: number, columns: Table["columns"]): void {
	const n = h.instancesLength | 0,
		classes: any[] = h.classes ?? [],
		ids = batched(h.classIds, bin, n, "UNSIGNED_SHORT") as number[] | null;
	if (!n || !ids) return;
	const many = batched(h.parentCounts, bin, n, "UNSIGNED_SHORT") as number[] | null,
		start = [0];
	for (let i = 0; i < n; i++) start.push(start[i] + (many ? Number(many[i]) : 1));
	const parents = batched(h.parentIds, bin, start[n], "UNSIGNED_SHORT") as number[] | null,
		seen = classes.map(() => 0),
		at = ids.map((c) => seen[c]++);
	const own = classes.map((c) =>
			Object.entries(c.instances ?? {}).flatMap(([k, v]): [string, unknown[]][] => {
				const l = batched(v, bin, c.length | 0);
				return l ? [[k, l]] : [];
			}),
		),
		first: unknown[] = Array(count).fill(null),
		chain: unknown[] = Array(count).fill(null);
	for (let f = 0; f < Math.min(count, n); f++) {
		const done = new Set([f]),
			names: string[] = [];
		for (const i of done) {
			const c = ids[i];
			if (!classes[c]) continue;
			const name = classes[c].name ?? String(c);
			if (!names.includes(name)) names.push(name);
			for (const [k, l] of own[c]) {
				const to = (columns[k] ??= Array(count).fill(undefined));
				to[f] ??= l[at[i]];
			}
			if (parents) for (let j = start[i]; j < start[i + 1]; j++) if (parents[j] < n) done.add(Number(parents[j]));
		}
		first[f] = names[0] ?? null;
		chain[f] = names;
	}
	columns.__class = first;
	columns.__classes = chain;
}
/** JSON に書いてある値（tileset・group・タイル・中身の metadata）を、schema で読む */
export function entity(json: any, schema: any): Props {
	const raw: Props = json?.properties ?? {},
		own = schema?.classes?.[json?.class]?.properties;
	if (!own) return { ...raw };
	const out: Props = {};
	for (const [k, c] of Object.entries<any>(own)) {
		const v = Object.hasOwn(raw, k) ? raw[k] : undefined;
		if (v === undefined || (c.noData !== undefined && same(v, c.noData))) {
			if (c.default !== undefined) out[k] = c.default;
		} else out[k] = Array.isArray(v) ? v.map((x, i) => grown(x, c, null, c.array ? 0 : i)) : grown(v, c, null);
	}
	return out;
}

/** 1 つの中身の地物：表を縦につないだ並び（頂点には、その通し番号を付ける）。about＝中身の全部に効く値 */
export class Traits {
	readonly tables: Table[];
	private starts: number[] = [];
	private end = 0;
	private spare = -1;
	readonly about: Props;
	constructor(tables: Table[], about: Props = {}) {
		this.tables = [];
		this.about = about;
		for (const t of tables) this.add(t);
	}
	private add(t: Table): number {
		this.starts.push(this.end);
		this.end += t.count;
		return this.tables.push(t) - 1;
	}
	/** 表の番号と行 → 通し番号 */
	row(table: number, i: number): number {
		return i >= 0 && i < (this.tables[table]?.count ?? 0) ? this.starts[table] + i : NONE;
	}
	/** 値だけが在って、番号の無い中身：全体で 1 つの地物 */
	whole(): number {
		if (!Object.keys(this.about).length) return NONE;
		if (this.spare < 0) this.spare = this.add({ count: 1, columns: {} });
		return this.starts[this.spare];
	}
	props(row: number): Props {
		const out: Props = { ...this.about };
		for (let t = 0; t < this.tables.length; t++) {
			const i = row - this.starts[t];
			if (i >= 0 && i < this.tables[t].count)
				for (const [k, l] of Object.entries(this.tables[t].columns)) if (l[i] !== undefined) out[k] = l[i];
		}
		return out;
	}
	/** 三角形の束か点の束（glTF の primitive）の、頂点ごとの通し番号。from＝頂点を分けた時の、元の番号。表の無い番号は、地物としない */
	rows(prim: any, read: GltfRead, count: number, from?: ArrayLike<number>): Uint32Array | null {
		const sets: any[] = (prim.extensions?.EXT_mesh_features?.featureIds ?? []).filter((f: any) => f && f.texture === undefined),
			f = sets.find((f) => f.propertyTable !== undefined) ?? null,
			old = prim.attributes?._BATCHID ?? prim.attributes?.BATCHID,
			none = this.whole();
		let at: ((i: number) => number) | null = null,
			table = 0,
			nul = -1;
		if (f && this.tables[f.propertyTable]) {
			table = f.propertyTable;
			nul = f.nullFeatureId ?? -1;
			if (f.attribute === undefined) at = (i) => i;
			else if (prim.attributes[`_FEATURE_ID_${f.attribute}`] !== undefined) {
				const { a, k } = read(prim.attributes[`_FEATURE_ID_${f.attribute}`]);
				at = (i) => a[i * k];
			}
		} else if (old !== undefined && this.tables.length) {
			const { a, k } = read(old);
			at = (i) => a[i * k];
		}
		if (!at) return none === NONE ? null : new Uint32Array(count).fill(none);
		const id = at;
		return Uint32Array.from({ length: count }, (_, i) => {
			const v = Math.round(id(from ? from[i] : i)),
				r = v === nul ? NONE : this.row(table, v);
			return r === NONE ? none : r;
		});
	}
}
