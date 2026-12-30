// MVT（Mapbox Vector Tile 2.1）を、MLT の読み手（@maplibre/mlt の getFeatures）と同じ形に解く。道の直しの束（roads-patch）のように、小さな束は MVT のままの物が在る。
type Point = { x: number; y: number };
export interface MvtLayer {
	name: string;
	extent: number;
	getFeatures(): { properties: Record<string, unknown>; geometry: { /** 0 点・1 線・2 面 */ type: number; coordinates: Point[][] } }[];
}
const text = new TextDecoder(),
	zig = (v: number): number => (v % 2 ? -(v + 1) / 2 : v / 2);
/** 1 つの入れ物の中身：[番号, 値] の列。値は、数（varint）か、バイト列（長さ付き・固定長） */
function fields(b: Uint8Array): [number, number | Uint8Array][] {
	const out: [number, number | Uint8Array][] = [];
	let p = 0;
	const varint = (): number => {
		let v = 0,
			m = 1,
			c: number;
		do {
			if (p >= b.length) throw new Error("MVT: the tile is cut short");
			c = b[p++];
			v += (c & 127) * m;
			m *= 128;
		} while (c & 128);
		return v;
	};
	while (p < b.length) {
		const tag = varint(),
			wire = tag % 8,
			id = Math.floor(tag / 8);
		if (wire === 0) {
			out.push([id, varint()]);
			continue;
		}
		const n = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
		if (!(p + n <= b.length)) throw new Error("MVT: the tile is broken");
		out.push([id, b.subarray(p, (p += n))]);
	}
	return out;
}
const numbers = (b: Uint8Array): number[] => {
	const out: number[] = [];
	let v = 0,
		m = 1;
	for (const c of b) {
		v += (c & 127) * m;
		if (c & 128) m *= 128;
		else {
			out.push(v);
			v = 0;
			m = 1;
		}
	}
	return out;
};
function value(b: Uint8Array): unknown {
	const [[id, v]] = fields(b),
		view = typeof v === "number" ? null : new DataView(v.buffer, v.byteOffset, v.length);
	return id === 1
		? text.decode(v as Uint8Array)
		: id === 2
			? view!.getFloat32(0, true)
			: id === 3
				? view!.getFloat64(0, true)
				: id === 4
					? (v as number) >= 2 ** 63
						? (v as number) - 2 ** 64
						: v
					: id === 6
						? zig(v as number)
						: id === 7
							? v !== 0
							: v;
}
function shape(cmds: number[], type: number): Point[][] {
	const parts: Point[][] = [];
	let x = 0,
		y = 0;
	for (let i = 0; i < cmds.length;) {
		const c = cmds[i] % 8,
			n = Math.floor(cmds[i++] / 8);
		if (c === 7) {
			const p = parts.at(-1)!;
			p.push({ ...p[0] });
			continue;
		}
		for (let k = 0; k < n; k++) {
			x += zig(cmds[i++]);
			y += zig(cmds[i++]);
			if (c === 1) parts.push([{ x, y }]);
			else parts.at(-1)!.push({ x, y });
		}
	}
	return type === 0 ? parts.map((p) => [p[0]]) : parts;
}
export const decodeMvt = (bytes: Uint8Array): MvtLayer[] =>
	fields(bytes)
		.filter(([id]) => id === 3)
		.map(([, b]) => {
			const f = fields(b as Uint8Array),
				all = (id: number) => f.filter((q) => q[0] === id).map((q) => q[1] as Uint8Array),
				keys = all(3).map((k) => text.decode(k)),
				values = all(4).map(value);
			return {
				name: text.decode(all(1)[0]),
				extent: (f.find((q) => q[0] === 5)?.[1] as number | undefined) ?? 4096,
				getFeatures: () =>
					all(2).map((q) => {
						const g = new Map(fields(q)),
							tags = numbers((g.get(2) as Uint8Array | undefined) ?? new Uint8Array()),
							type = (g.get(3) as number) - 1,
							properties: Record<string, unknown> = {};
						for (let i = 0; i + 1 < tags.length; i += 2) properties[keys[tags[i]]] = values[tags[i + 1]];
						return { properties, geometry: { type, coordinates: shape(numbers(g.get(4) as Uint8Array), type) } };
					}),
			};
		});
