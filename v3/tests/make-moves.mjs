// 試験用の動く模型：下に動かない赤い箱、上に動く青い箱（節の移動・骨組みの両方）。絵つきの板も。
import { glb } from "./make-solids.mjs";
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
function maker() {
	const bufferViews = [],
		bins = [],
		accessors = [];
	let at = 0;
	const put = (b) => {
		bufferViews.push({ buffer: 0, byteOffset: at, byteLength: b.length });
		const p = Buffer.concat([b, Buffer.alloc(-b.length & 3)]);
		bins.push(p);
		at += p.length;
		return bufferViews.length - 1;
	};
	return {
		put,
		acc: (a, componentType, type, k) => {
			accessors.push({ bufferView: put(bytes(a)), componentType, type, count: a.length / k });
			return accessors.length - 1;
		},
		done: (json) =>
			glb(
				{ asset: { version: "2.0" }, scene: 0, ...json, accessors, bufferViews, buffers: [{ byteLength: at }] },
				Buffer.concat(bins),
			),
	};
}
function cube(s, [r, g, b], y = 0) {
	const p = [],
		c = [],
		n = [],
		i = [];
	for (const [k, d] of [
		[0, 1],
		[0, -1],
		[1, 1],
		[1, -1],
		[2, 1],
		[2, -1],
	]) {
		const o = p.length / 3,
			u = (k + 1) % 3,
			v = (k + 2) % 3;
		for (const [a, q] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		]) {
			const t = [0, 0, 0],
				m = [0, 0, 0];
			t[k] = (d * s) / 2;
			t[u] = ((a * s) / 2) * d;
			t[v] = (q * s) / 2;
			m[k] = d;
			p.push(t[0], t[1] + s / 2 + y, t[2]);
			n.push(...m);
			c.push(r, g, b);
		}
		i.push(o, o + 1, o + 2, o, o + 2, o + 3);
	}
	return { p: Float32Array.from(p), n: Float32Array.from(n), c: Float32Array.from(c), i: Uint32Array.from(i) };
}
/** 箱（一辺 s m）が、2 秒で east m 東へ動く。clips＝動きの数。skin＝骨組みで動かす */
export function mover(s, east, { clips = 1, skin = false, bare = false } = {}) {
	const m = maker(),
		mesh = (b, more = {}) => ({
			primitives: [
				{
					attributes: {
						POSITION: m.acc(b.p, 5126, "VEC3", 3),
						...(bare ? {} : { NORMAL: m.acc(b.n, 5126, "VEC3", 3) }),
						COLOR_0: m.acc(b.c, 5126, "VEC3", 3),
						...more,
					},
					indices: m.acc(b.i, 5125, "SCALAR", 1),
				},
			],
		}),
		blue = cube(s, [0, 0, 1], skin ? 0 : s),
		n = blue.p.length / 3;
	const meshes = [
		mesh(cube(s, [1, 0, 0])),
		mesh(
			blue,
			skin
				? {
						JOINTS_0: m.acc(
							Uint16Array.from({ length: 4 * n }, (_, i) => (i % 4 ? 0 : 1)),
							5123,
							"VEC4",
							4,
						),
						WEIGHTS_0: m.acc(
							Float32Array.from({ length: 4 * n }, (_, i) => (i % 4 ? 0 : 1)),
							5126,
							"VEC4",
							4,
						),
					}
				: {},
		),
	];
	const time = m.acc(new Float32Array([0, 2]), 5126, "SCALAR", 1),
		I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
		up = skin ? s : 0,
		move = (k) => m.acc(new Float32Array([0, up, 0, k, up, 0]), 5126, "VEC3", 3),
		ibm = skin && m.acc(new Float32Array([...I, ...I]), 5126, "MAT4", 16);
	return m.done({
		scenes: [{ nodes: [0, 1, ...(skin ? [2] : [])] }],
		nodes: skin ? [{ mesh: 0 }, { mesh: 1, skin: 0 }, { children: [3] }, { translation: [0, up, 0] }] : [{ mesh: 0 }, { mesh: 1 }],
		...(skin && { skins: [{ joints: [2, 3], inverseBindMatrices: ibm }] }),
		meshes,
		animations: Array.from({ length: clips }, (_, i) => ({
			name: `clip ${i + 1}`,
			samplers: [{ input: time, output: move(i ? -east : east) }],
			channels: [{ sampler: 0, target: { node: skin ? 3 : 1, path: "translation" } }],
		})),
	});
}
/** 上を向いた一辺 s m の板（高さ 200 m）に、KTX2 の絵。北が絵の上 */
export function board(s, ktx2) {
	const m = maker(),
		h = s / 2,
		position = m.acc(new Float32Array([-h, 200, -h, h, 200, -h, h, 200, h, -h, 200, h, 0, 0, 0]), 5126, "VEC3", 3),
		uv = m.acc(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0]), 5126, "VEC2", 2),
		indices = m.acc(new Uint32Array([0, 2, 1, 0, 3, 2, 4, 4, 4]), 5125, "SCALAR", 1),
		bufferView = m.put(Buffer.from(ktx2));
	return m.done({
		extensionsUsed: ["KHR_texture_basisu"],
		extensionsRequired: ["KHR_texture_basisu"],
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: position, TEXCOORD_0: uv }, indices, material: 0 }] }],
		materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
		textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
		images: [{ bufferView, mimeType: "image/ktx2" }],
	});
}
