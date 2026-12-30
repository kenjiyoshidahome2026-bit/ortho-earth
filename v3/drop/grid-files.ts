// NetCDF（classic＝CDF-1・2・5）と Zarr（v2・v3）→ 格子（worker の中）。座標の読み方は CF の約束。読める範囲は V2 の @ortho-earth/voxel（sdk/voxel/src/sources.ts）と同じで、Zarr の zstd を足した。
// 重い物は、粗くして入れる。高さの間隔が揃っていない物（気圧面など）は、等間隔に並べ直す。
import { around, halve, spanOf, squeeze } from "./grid.ts";
import type { Dims, Grid, GridWish, Place } from "./grid.ts";

type Attrs = Record<string, unknown>;
export interface Var {
	name: string;
	dims: string[];
	shape: number[];
	attrs: Attrs;
	numeric: boolean;
}
/** first・count＝先頭の軸の範囲（無ければ全部） */
export interface Source {
	vars: Var[];
	read(name: string, first?: number, count?: number): Promise<Float32Array>;
	coord(name: string): Promise<Float64Array>;
}

const low = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : ""),
	text = (v: unknown): string => (typeof v === "string" ? v.trim() : ""),
	num = (v: unknown): number | null => {
		const x = Array.isArray(v) ? v[0] : v;
		return typeof x === "number" && !Number.isNaN(x) ? x : null;
	};
const size = (l: number[]): number => l.reduce((a, b) => a * b, 1);
/** 座標の変数が、どの向きか */
export function axisOf(name: string, a: Attrs): "x" | "y" | "z" | "t" | null {
	const x = low(a.axis),
		u = low(a.units),
		s = low(a.standard_name),
		n = name.toLowerCase();
	if (x === "x" || s === "longitude" || /^degrees?_?e(ast)?$/.test(u) || /^(lon|long|longitude|x_lon|nav_lon)$/.test(n)) return "x";
	if (x === "y" || s === "latitude" || /^degrees?_?n(orth)?$/.test(u) || /^(lat|latitude|y_lat|nav_lat)$/.test(n)) return "y";
	if (x === "t" || s === "time" || / since /.test(u) || /^(time|t)$/.test(n)) return "t";
	return x === "z" ||
		/^(height|altitude|depth|air_pressure|model_level_number)$/.test(s) ||
		/^(level|lev|plev|isobaric|pressure|height|alt|altitude|depth|z|bottom_top|pressure_level)$/.test(n) ||
		/^(up|down)$/.test(low(a.positive))
		? "z"
		: null;
}
const UNITS: [RegExp, number][] = [
	[/^(ms|millisec(ond)?s?|msecs?)$/, 1],
	[/^(s|secs?|seconds?)$/, 1e3],
	[/^(min|mins|minutes?)$/, 6e4],
	[/^(h|hrs?|hours?)$/, 3.6e6],
	[/^(d|days?)$/, 8.64e7],
];
/** "hours since 1900-01-01 00:00:0.0" の数 → ms */
export function timesOf(v: ArrayLike<number>, units: string): number[] | null {
	const at = units.toLowerCase().indexOf(" since ");
	if (at < 0) return null;
	const unit = units.slice(0, at).trim().toLowerCase(),
		k = UNITS.find(([r]) => r.test(unit))?.[1],
		m =
			/^(-?\d{1,4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}(?:\.\d*)?))?)?\s*(?:Z|UTC|([+-])(\d{1,2}):?(\d{2})?)?$/i.exec(
				units.slice(at + 7).trim(),
			);
	if (!k || !m) return null;
	const d = new Date(0);
	d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]);
	const from =
		d.getTime() +
		(+(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + parseFloat(m[6] ?? "0")) * 1000 -
		(m[7] === "-" ? -1 : 1) * (+(m[8] ?? 0) * 60 + +(m[9] ?? 0)) * 6e4;
	return Array.from(v, (x) => from + x * k);
}
/** 高さの座標 → m。気圧は、標準大気の高さに */
export function heightsOf(v: ArrayLike<number>, a: Attrs, name = ""): number[] {
	const u = low(a.units),
		sign = (low(a.positive) === "down" && !/pa|bar|mb/.test(u)) || /depth/i.test(name) || low(a.standard_name) === "depth" ? -1 : 1,
		air = (pa: number): number => 44330.8 * (1 - (Math.max(1, pa) / 101325) ** 0.190263);
	return Array.from(v, (x) =>
		/^(pa|pascals?)$/.test(u)
			? air(x)
			: /^(hpa|mbar|millibars?|mb)$/.test(u)
				? air(100 * x)
				: sign * (/^(km|kilomet(er|re)s?)$/.test(u) ? 1000 * x : x),
	);
}
/** 升の真ん中の並び → 端から端（1 つだけなら、幅 one） */
const ends = (c: ArrayLike<number>, one: number): [number, number] => {
	const n = c.length,
		a = Math.min(c[0], c[n - 1]),
		b = Math.max(c[0], c[n - 1]),
		d = n > 1 ? (b - a) / (n - 1) : one;
	return [a - d / 2, b + d / 2];
};
/** scale_factor・add_offset を掛け、空の値を NaN に */
export function clean(src: ArrayLike<number>, a: Attrs, fill: number | null): Float32Array {
	const k = num(a.scale_factor) ?? 1,
		o = num(a.add_offset) ?? 0,
		f = num(a._FillValue) ?? fill,
		miss = num(a.missing_value),
		r = Array.isArray(a.valid_range) ? (a.valid_range as number[]) : null,
		lo = r?.[0] ?? num(a.valid_min) ?? -Infinity,
		hi = r?.[1] ?? num(a.valid_max) ?? Infinity,
		out = new Float32Array(src.length);
	for (let i = 0; i < src.length; i++) {
		const x = src[i];
		out[i] = x === f || x === miss || !(x >= lo && x <= hi) || Math.abs(x) >= 9.96e36 ? NaN : x * k + o;
	}
	return out;
}
/** 描ける変数（座標でない数・2〜4 次元）。次元の多い順 */
export const paintable = (s: Source): Var[] => {
	const own = new Set(s.vars.filter((v) => v.dims.length === 1 && v.dims[0] === v.name).map((v) => v.name));
	return s.vars
		.filter((v) => v.numeric && !own.has(v.name) && !/_bnds$|_bounds$/.test(v.name) && v.dims.length >= 2 && v.dims.length <= 4)
		.sort((a, b) => b.dims.length - a.dims.length || size(b.shape) - size(a.shape));
};

/** 1 コマと、全部のコマの升の数の上限 */
export interface Room {
	one: number;
	all: number;
}
export const roomFor = (small: boolean): Room => (small ? { one: 6e6, all: 16e6 } : { one: 24e6, all: 96e6 });
export async function gridOf(s: Source, name: string, w: GridWish, room: Room, onShare: (n: number) => void = () => {}): Promise<Grid> {
	const list = paintable(s),
		v = w.variable ? s.vars.find((v) => v.name === w.variable) : list[0];
	if (!v) throw new Error(w.variable ? `no variable "${w.variable}" (${list.map((v) => v.name).join(", ")})` : "no grid");
	if (v.dims.length < 2 || v.dims.length > 4 || !v.numeric || !size(v.shape)) throw new Error("no grid");
	const own = (d: string): Var | undefined => s.vars.find((c) => c.name === d && c.dims.length === 1),
		kinds = v.dims.map((d) => axisOf(d, own(d)?.attrs ?? {})),
		n = v.dims.length,
		it = n === 4 || (n === 3 && kinds[0] === "t") ? 0 : -1,
		iz = n === 4 ? 1 : n === 3 && it < 0 ? 0 : -1;
	if (kinds[n - 1] === "y" && kinds[n - 2] === "x") throw new Error("grid order");
	const at = async (i: number): Promise<Float64Array | null> => (i >= 0 && own(v.dims[i]) ? s.coord(v.dims[i]) : null),
		attrs = (i: number): Attrs => own(v.dims[i])!.attrs;
	const [cx, cy, cz, ct] = await Promise.all([at(n - 1), at(n - 2), at(iz), at(it)]);
	if (!cx || !cy) throw new Error("no coordinates");
	const span = (c: Float64Array): number => Math.max(Math.abs(c[0]), Math.abs(c[c.length - 1]));
	if (span(cy) > 90.5 || span(cx) > 540.5) throw new Error("no coordinates"); // 経緯度でない（投影された m など）
	const nx = cx.length,
		ny = cy.length,
		nz = iz < 0 ? 1 : v.shape[iz],
		total = it < 0 ? 1 : v.shape[it];
	if (v.shape[n - 1] !== nx || v.shape[n - 2] !== ny) throw new Error("no coordinates");
	const [west, east] = ends(cx, 1),
		[south, north] = ends(cy, 1),
		wide = Math.min(360, east - west),
		up = cz ? heightsOf(cz, attrs(iz), v.dims[iz]) : null;
	// 高さ：上へ昇る順に。間隔が揃っていなければ、一番狭い間隔で並べ直す（元の 4 倍まで）
	const order = Array.from({ length: nz }, (_, i) => i);
	if (up) order.sort((a, b) => up[a] - up[b]);
	const h = up && order.map((i) => up[i]),
		gaps = h?.slice(1).map((x, i) => x - h[i]) ?? [],
		least = Math.min(...gaps),
		even = !gaps.length || !(least > 0) || Math.max(...gaps) - least < 0.05 * Math.max(...gaps);
	let [bottom, top] = h ? ends(h, 1000) : [0, 1000],
		tall = nz,
		mix: [number, number, number][] = order.map((i) => [i, i, 0]);
	if (h && !even) {
		bottom = h[0] - gaps[0] / 2;
		top = h[nz - 1] + gaps[nz - 2] / 2;
		tall = Math.min(4 * nz, 256, Math.max(nz, Math.ceil((top - bottom) / least)));
		mix = Array.from({ length: tall }, (_, k) => {
			const y = bottom + ((k + 0.5) * (top - bottom)) / tall;
			let i = 0;
			while (i < nz - 2 && h[i + 1] < y) i++;
			return [order[i], order[i + 1], Math.min(1, Math.max(0, (y - h[i]) / (h[i + 1] - h[i])))];
		});
	}
	if (w.heights) [bottom, top] = w.heights;
	if (!(top > bottom)) top = bottom + 1000;
	let first = 0,
		count = total;
	if (it >= 0 && w.frames) {
		first = Math.min(total - 1, Math.max(0, Math.floor(w.frames[0])));
		count = Math.max(1, Math.min(total, Math.floor(w.frames[1])) - first);
	}
	// 粗くする：長い軸から半分に。それでも入らないコマは、後ろを読まない
	const full: Dims = [nx, ny, tall],
		cuts: number[] = [];
	let d = [...full] as Dims;
	const heavy = (c: number): boolean => size(d) > room.one || size(d) * c > room.all || Math.max(...d) > 2048;
	while (heavy(count)) {
		const a = d.indexOf(Math.max(...d));
		if (d[a] <= 128 && !heavy(1)) break;
		cuts.push(a);
		d[a] = Math.ceil(d[a] / 2);
	}
	count = Math.min(count, Math.max(1, Math.floor(room.all / size(d))));
	const flat: Float32Array[] = [],
		sheet = nx * ny,
		flipX = nx > 1 && cx[nx - 1] < cx[0],
		flipY = ny > 1 && cy[ny - 1] < cy[0];
	for (let t = 0; t < count; t++) {
		const raw = await (it < 0 ? s.read(v.name) : s.read(v.name, first + t, 1));
		if (raw.length !== sheet * nz) throw new Error("the data is cut short");
		let a: Float32Array = new Float32Array(sheet * tall),
			q: Dims = [...full];
		mix.forEach(([i, j, k], z) => {
			for (let y = 0; y < ny; y++) {
				const from = nx * (flipY ? ny - 1 - y : y),
					to = nx * (y + ny * z);
				for (let x = 0; x < nx; x++) {
					const o = from + (flipX ? nx - 1 - x : x),
						p = raw[i * sheet + o];
					a[to + x] = k ? p + (raw[j * sheet + o] - p) * k : p;
				}
			}
		});
		for (const c of cuts) ({ a, d: q } = halve(a, q, c));
		flat.push(a);
		onShare((t + 1) / count);
	}
	// 端数の升が、格子の外へ半分はみ出す分だけ、範囲を広げる
	const over = [0, 1, 2].map((k) => (d[k] * 2 ** cuts.filter((c) => c === k).length) / full[k]),
		place: Place = {
			type: "region",
			west,
			south: Math.max(-90, south),
			wide: Math.min(360, wide * over[0]),
			tall: Math.min(90, north) - Math.max(-90, south),
			low: bottom,
			high: bottom + (top - bottom) * over[2],
		};
	place.tall *= over[1];
	const range = w.range ?? spanOf(flat),
		frames = flat.map((a) => squeeze(a, range));
	let times: number[] | null = null;
	if (count > 1) {
		const l = ct && timesOf(ct.subarray(first, first + count), text(attrs(it).units));
		times = l && l.every((x, i) => Number.isFinite(x) && (!i || x > l[i - 1])) ? l : Array.from({ length: count }, (_, i) => i * 3.6e6);
	}
	return {
		name,
		dims: d,
		place,
		rgba: false,
		frames,
		times,
		range,
		what: text(v.attrs.long_name) || text(v.attrs.standard_name) || v.name,
		units: text(v.attrs.units).replace(/^1$/, ""),
		vars: [v.name, ...list.map((v) => v.name).filter((n) => n !== v.name)],
		all: total,
		...around(place),
	};
}

// ---- NetCDF classic（大きい桁が先）----
const NC: Record<number, [number, (v: DataView, o: number) => number, number | null]> = {
	1: [1, (v, o) => v.getInt8(o), -127],
	2: [1, (v, o) => v.getUint8(o), null],
	3: [2, (v, o) => v.getInt16(o), -32767],
	4: [4, (v, o) => v.getInt32(o), -2147483647],
	5: [4, (v, o) => v.getFloat32(o), null],
	6: [8, (v, o) => v.getFloat64(o), null],
	7: [1, (v, o) => v.getUint8(o), 255],
	8: [2, (v, o) => v.getUint16(o), 65535],
	9: [4, (v, o) => v.getUint32(o), 4294967295],
	10: [8, (v, o) => Number(v.getBigInt64(o)), null],
	11: [8, (v, o) => Number(v.getBigUint64(o)), null],
};
export function readNetCDF(b: Uint8Array): Source {
	if (b[0] === 0x89 && b[1] === 0x48 && b[2] === 0x44 && b[3] === 0x46) throw new Error("NetCDF-4");
	if (b[0] !== 0x43 || b[1] !== 0x44 || b[2] !== 0x46 || ![1, 2, 5].includes(b[3])) throw new Error("could not decode");
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength),
		big = b[3] === 5;
	let p = 4;
	const u32 = (): number => {
			p += 4;
			return v.getUint32(p - 4);
		},
		u64 = (): number => {
			p += 8;
			return Number(v.getBigUint64(p - 8));
		},
		len = big ? u64 : u32,
		off = b[3] === 1 ? u32 : u64;
	const name = (): string => {
			const n = len(),
				s = new TextDecoder().decode(b.subarray(p, p + n));
			p += Math.ceil(n / 4) * 4;
			return s;
		},
		list = <T>(tag: number, f: () => T): T[] => {
			const t = u32(),
				n = len();
			if (t !== tag && (t || n)) throw new Error("could not decode");
			if (n > 1e5) throw new Error("could not decode");
			return Array.from({ length: n }, f);
		};
	const attrs = (): Attrs =>
		Object.fromEntries(
			list(12, () => {
				const k = name(),
					type = u32(),
					n = len(),
					[w, get] = NC[type] ?? [];
				if (!w || p + n * w > b.length) throw new Error("could not decode");
				const from = p;
				p += Math.ceil((n * w) / 4) * 4;
				if (type === 2) return [k, new TextDecoder().decode(b.subarray(from, from + n)).replace(/\0+$/, "")];
				const l = Array.from({ length: n }, (_, i) => get!(v, from + i * w));
				return [k, n === 1 ? l[0] : l];
			}),
		);
	const said = len(),
		dims = list(10, () => ({ name: name(), n: len() })),
		rec = dims.findIndex((d) => d.n === 0);
	attrs();
	const vars = list(11, () => {
		const n = name(),
			ids = Array.from({ length: Math.min(len(), 64) }, len),
			a = attrs(),
			type = u32(),
			vsize = len(),
			begin = off();
		if (!NC[type] || ids.some((i) => !dims[i])) throw new Error("could not decode");
		return {
			name: n,
			ids,
			attrs: a,
			type,
			vsize,
			begin,
			rec: ids.length > 0 && ids[0] === rec,
			dims: ids.map((i) => dims[i].name),
			numeric: type !== 2,
			shape: [] as number[],
		};
	});
	// 記録（たいてい時刻）ごとに、記録の変数が順に並ぶ。1 つだけなら、4 バイトに揃えずに詰める。数が書いていなければ、長さから
	const inner = (q: (typeof vars)[number]): number => size(q.ids.slice(q.rec ? 1 : 0).map((i) => dims[i].n)),
		all = vars.filter((q) => q.rec),
		slab =
			all.length === 1
				? inner(all[0]) * NC[all[0].type][0]
				: all.reduce((a, q) => a + Math.ceil((inner(q) * NC[q.type][0]) / 4) * 4, 0),
		records = said === (big ? 2 ** 64 : 2 ** 32 - 1) ? Math.floor((b.length - Math.min(...all.map((q) => q.begin))) / slab) : said;
	for (const q of vars) q.shape = q.ids.map((i) => (i === rec ? records : dims[i].n));
	const raw = (q: (typeof vars)[number], first = 0, count = q.shape[0] ?? 1): Float64Array => {
		const [w, get] = NC[q.type],
			one = size(q.shape.slice(1)),
			step = q.rec ? slab : one * w,
			out = new Float64Array(one * count);
		if (q.begin + (first + count - 1) * step + one * w > b.length) throw new Error("the data is cut short");
		for (let t = 0, k = 0; t < count; t++) for (let i = 0, o = q.begin + (first + t) * step; i < one; i++, o += w) out[k++] = get(v, o);
		return out;
	};
	const of = (n: string) => vars.find((q) => q.name === n)!;
	return {
		vars,
		read: async (n, f, c) => {
			const q = of(n);
			return clean(raw(q, f, c), q.attrs, NC[q.type][2]);
		},
		coord: async (n) => raw(of(n)),
	};
}

// ---- Zarr（v2・v3）----
interface Store {
	shape: number[];
	chunks: number[];
	type: string;
	big: boolean;
	fill: number | null;
	unpack: string[];
	key(c: number[]): string;
	attrs: Attrs;
	dims: string[];
}
const ZT: Record<string, [number, (v: DataView, o: number, le: boolean) => number]> = {
	b1: [1, (v, o) => v.getUint8(o)],
	i1: [1, (v, o) => v.getInt8(o)],
	u1: [1, (v, o) => v.getUint8(o)],
	i2: [2, (v, o, l) => v.getInt16(o, l)],
	u2: [2, (v, o, l) => v.getUint16(o, l)],
	i4: [4, (v, o, l) => v.getInt32(o, l)],
	u4: [4, (v, o, l) => v.getUint32(o, l)],
	i8: [8, (v, o, l) => Number(v.getBigInt64(o, l))],
	u8: [8, (v, o, l) => Number(v.getBigUint64(o, l))],
	f4: [4, (v, o, l) => v.getFloat32(o, l)],
	f8: [8, (v, o, l) => v.getFloat64(o, l)],
};
const V3: Record<string, string> = {
		bool: "b1",
		int8: "i1",
		uint8: "u1",
		int16: "i2",
		uint16: "u2",
		int32: "i4",
		uint32: "u4",
		int64: "i8",
		uint64: "u8",
		float32: "f4",
		float64: "f8",
	},
	fillOf = (f: unknown): number | null =>
		typeof f === "number"
			? f
			: f === "NaN"
				? NaN
				: f === "Infinity"
					? Infinity
					: f === "-Infinity"
						? -Infinity
						: f === true
							? 1
							: f === false
								? 0
								: null;
const known = (c: string): string => {
	if (!["gzip", "zlib", "zstd", "crc32c"].includes(c)) throw new Error(`Zarr codec ${c}`);
	return c;
};
export function storeOf(m: any, more: Attrs = {}): Store {
	if (m.zarr_format === 3) {
		const c = (m.codecs ?? []) as any[],
			sep = m.chunk_key_encoding?.configuration?.separator,
			two = m.chunk_key_encoding?.name === "v2",
			a: Attrs = m.attributes ?? {},
			type = V3[m.data_type];
		if (m.chunk_grid?.name !== "regular" || !type) throw new Error(`Zarr ${m.chunk_grid?.name} ${String(m.data_type)}`);
		return {
			shape: m.shape,
			chunks: m.chunk_grid.configuration.chunk_shape,
			type,
			big: c.find((q) => q.name === "bytes")?.configuration?.endian === "big",
			fill: fillOf(m.fill_value),
			unpack: c
				.filter((q) => q.name !== "bytes")
				.map((q) => known(q.name))
				.reverse(),
			key: (k) => (two ? k.join(sep ?? ".") : ["c", ...k].join(sep ?? "/")),
			attrs: a,
			dims: m.dimension_names ?? a._ARRAY_DIMENSIONS ?? [],
		};
	}
	const type = String(m.dtype).slice(1);
	if (m.order === "F" || m.filters?.length || !ZT[type])
		throw new Error(`Zarr ${m.order === "F" ? "order F" : m.filters?.length ? "filter " + m.filters[0].id : m.dtype}`);
	return {
		shape: m.shape,
		chunks: m.chunks,
		type,
		big: m.dtype[0] === ">",
		fill: fillOf(m.fill_value),
		unpack: m.compressor ? [known(m.compressor.id)] : [],
		key: (k) => k.join(m.dimension_separator ?? "."),
		attrs: more,
		dims: (more._ARRAY_DIMENSIONS as string[]) ?? [],
	};
}
async function open(b: Uint8Array, how: string[]): Promise<Uint8Array> {
	for (const c of how)
		b =
			c === "crc32c"
				? b.subarray(0, -4)
				: c === "zstd"
					? (await import("fzstd")).decompress(b)
					: new Uint8Array(
							await new Response(
								new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream(c === "gzip" ? "gzip" : "deflate")),
							).arrayBuffer(),
						);
	return b;
}
/** get＝置き場の中の道から（無ければ null） */
export async function readZarr(get: (path: string) => Promise<Uint8Array | null>, want: string | null): Promise<Source> {
	const json = async (p: string): Promise<any> => {
			const b = await get(p);
			return b && JSON.parse(new TextDecoder().decode(b));
		},
		all = new Map<string, Store>(),
		bad: unknown[] = [],
		put = (n: string, m: any, a?: Attrs): void => {
			try {
				all.set(n, storeOf(m, a));
			} catch (e) {
				bad.push(e);
			}
		};
	const root = await json("zarr.json"),
		three = root?.zarr_format === 3,
		old = three ? null : (await json(".zmetadata"))?.metadata;
	if (three) {
		if (root.node_type === "array") put("", root);
		for (const [k, m] of Object.entries<any>(root.consolidated_metadata?.metadata ?? {})) if (m.node_type === "array") put(k, m);
	} else
		for (const [k, m] of Object.entries<any>(old ?? {}))
			if (/(^|\/)\.zarray$/.test(k)) put(k.replace(/\/?\.zarray$/, ""), m, old[k.replace(/\.zarray$/, ".zattrs")]);
	const load = async (n: string): Promise<void> => {
		if (all.has(n)) return;
		const p = n && n + "/";
		if (three) {
			const m = await json(p + "zarr.json");
			if (m?.node_type === "array") put(n, m);
		} else {
			const m = await json(p + ".zarray");
			if (m) put(n, m, (await json(p + ".zattrs")) ?? {});
		}
	};
	if (!all.size || want) await load(want ?? "");
	if (!all.size) throw bad[0] ?? new Error("no list in the Zarr");
	await Promise.all([...new Set([...all.values()].flatMap((z) => z.dims))].map((d) => load(d).catch(() => {})));
	const read = async (n: string, first = 0, count?: number): Promise<Float64Array> => {
		const z = all.get(n)!,
			d = z.shape.length,
			lo = z.shape.map((_, i) => (i ? 0 : first)),
			hi = z.shape.map((s, i) => (i || count === undefined ? s : first + count)),
			shape = hi.map((h, i) => h - lo[i]),
			out = new Float64Array(size(shape)).fill(z.fill ?? NaN),
			[w, value] = ZT[z.type],
			jobs: number[][] = [];
		const walk = (c: number[]): void => {
			const i = c.length;
			if (i === d) {
				jobs.push(c);
				return;
			}
			for (let k = Math.floor(lo[i] / z.chunks[i]); k * z.chunks[i] < hi[i]; k++) walk([...c, k]);
		};
		walk([]);
		const one = async (c: number[]): Promise<void> => {
			const packed = await get((n && n + "/") + z.key(c));
			if (!packed) return;
			const b = await open(packed, z.unpack),
				v = new DataView(b.buffer, b.byteOffset, b.byteLength);
			if (b.length < size(z.chunks) * w) throw new Error("the data is cut short");
			const copy = (i: number, from: number, to: number): void => {
				const a = Math.max(lo[i], c[i] * z.chunks[i]),
					e = Math.min(hi[i], (c[i] + 1) * z.chunks[i]),
					f = from * z.chunks[i] - c[i] * z.chunks[i],
					t = to * shape[i] - lo[i];
				if (i === d - 1) for (let k = a; k < e; k++) out[t + k] = value(v, (f + k) * w, !z.big);
				else for (let k = a; k < e; k++) copy(i + 1, f + k, t + k);
			};
			if (d) copy(0, 0, 0);
			else out[0] = value(v, 0, !z.big);
		};
		await Promise.all(
			Array.from({ length: 8 }, async () => {
				for (let c; (c = jobs.pop());) await one(c);
			}),
		);
		return out;
	};
	return {
		vars: [...all].map(([name, z]) => ({
			name,
			dims: z.dims.length ? z.dims : z.shape.map((_, i) => `dim${i}`),
			shape: z.shape,
			attrs: z.attrs,
			numeric: true,
		})),
		read: async (n, f, c) => {
			const z = all.get(n)!;
			return clean(await read(n, f, c), z.attrs, z.fill === 0 && z.attrs._FillValue === undefined ? null : z.fill);
		},
		coord: (n) => read(n),
	};
}
export function webStore(url: string): (path: string) => Promise<Uint8Array | null> {
	const u = new URL(url),
		root = u.origin + u.pathname.replace(/\/(zarr\.json|\.zmetadata)$/, "").replace(/\/+$/, "");
	return async (p) => {
		const r = await fetch(`${root}/${p}${u.search}`, { credentials: "omit", referrerPolicy: "no-referrer" });
		if (r.status === 404 || r.status === 403) return null;
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return new Uint8Array(await r.arrayBuffer());
	};
}
