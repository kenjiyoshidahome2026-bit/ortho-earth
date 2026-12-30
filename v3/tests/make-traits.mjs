// 試験用の、属性つきの 3D Tiles：幅 40 m の箱が東西に 3 つ（高さ 20・60・100 m、西から）。old＝b3dm と batch table、無ければ GLB と EXT_structural_metadata。
import { glb } from "./make-solids.mjs";

const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength),
	pad = (b, n = 8, c = 0) => Buffer.concat([b, Buffer.alloc((n - (b.length % n)) % n, c)]),
	RAD = Math.PI / 180;
export const HIGH = [20, 60, 100],
	KINDS = ["house", "shop", "office"],
	NAMES = ["甲", "乙", "丙"];
function boxes() {
	const p = [],
		ids = [],
		idx = [];
	HIGH.forEach((h, q) => {
		const x = (q - 1) * 60,
			c = (i) => [x + (i & 1 ? 20 : -20), i & 4 ? h : 0, i & 2 ? 20 : -20];
		for (const f of [
			[4, 6, 7, 5],
			[0, 1, 3, 2],
			[2, 3, 7, 6],
			[0, 4, 5, 1],
			[1, 5, 7, 3],
			[0, 2, 6, 4],
		]) {
			const s = p.length / 3;
			for (const i of f) {
				p.push(...c(i));
				ids.push(q);
			}
			idx.push(s, s + 1, s + 2, s, s + 2, s + 3);
		}
	});
	return { p: Float32Array.from(p), ids: Float32Array.from(ids), idx: Uint32Array.from(idx) };
}
/** 頂点・番号・三角形の GLB。more＝JSON に足す物、extra＝後ろに足す bufferView の中身 */
function shape(name, more = {}, extra = [], primitive = {}) {
	const { p, ids, idx } = boxes(),
		parts = [bytes(p), bytes(ids), bytes(idx), ...extra],
		bufferViews = [];
	let o = 0;
	const bin = Buffer.concat(
		parts.map((b) => {
			const q = pad(b);
			bufferViews.push({ buffer: 0, byteOffset: o, byteLength: b.length });
			o += q.length;
			return q;
		}),
	);
	return glb(
		{
			asset: { version: "2.0" },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			buffers: [{ byteLength: bin.length }],
			bufferViews,
			accessors: [
				{ bufferView: 0, componentType: 5126, count: p.length / 3, type: "VEC3" },
				{ bufferView: 1, componentType: 5126, count: ids.length, type: "SCALAR" },
				{ bufferView: 2, componentType: 5125, count: idx.length, type: "SCALAR" },
			],
			materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0, [name]: 1 }, indices: 2, material: 0, ...primitive }] }],
			...more,
		},
		bin,
	);
}
export function b3dm(table) {
	const J = (v) => pad(Buffer.from(JSON.stringify(v)), 8, 32),
		feature = J({ BATCH_LENGTH: 3 }),
		batch = J(table ?? { height: HIGH, kind: KINDS, name: NAMES }),
		body = Buffer.from(shape("_BATCHID")),
		head = Buffer.alloc(28);
	head.write("b3dm");
	[1, 28 + feature.length + batch.length + body.length, feature.length, 0, batch.length, 0].forEach((v, i) =>
		head.writeUInt32LE(v, 4 + 4 * i),
	);
	return new Uint8Array(Buffer.concat([head, feature, batch, body]));
}
export function meta() {
	const text = Buffer.from(NAMES.join("")),
		at = Uint32Array.from([0, 3, 6, 9]),
		schema = {
			classes: {
				building: {
					properties: {
						height: { type: "SCALAR", componentType: "UINT16", scale: 0.1 },
						kind: { type: "ENUM", enumType: "kinds" },
						name: { type: "STRING" },
						tall: { type: "BOOLEAN" },
						size: { type: "VEC2", componentType: "FLOAT32" },
					},
				},
			},
			enums: { kinds: { valueType: "UINT8", values: KINDS.map((name, value) => ({ name, value })) } },
		};
	return shape(
		"_FEATURE_ID_0",
		{
			extensionsUsed: ["EXT_mesh_features", "EXT_structural_metadata"],
			extensions: {
				EXT_structural_metadata: {
					schema,
					propertyTables: [
						{
							class: "building",
							count: 3,
							properties: {
								height: { values: 3 },
								kind: { values: 4 },
								name: { values: 5, stringOffsets: 6 },
								tall: { values: 7 },
								size: { values: 8 },
							},
						},
					],
				},
			},
		},
		[
			bytes(Uint16Array.from(HIGH, (h) => h * 10)),
			Buffer.from([0, 1, 2]),
			text,
			bytes(at),
			Buffer.from([0b100]),
			bytes(Float32Array.from([1, 2, 3, 4, 5, 6])),
		],
		{ extensions: { EXT_mesh_features: { featureIds: [{ featureCount: 3, attribute: 0, propertyTable: 0 }] } } },
	);
}
/** 地点に置く tileset.json。h＝地面の高さ（楕円体から） */
export function tileset([lon, lat], h, uri, more = {}) {
	const a = 6378137,
		e2 = 0.00669437999014,
		l = lon * RAD,
		f = lat * RAD,
		n = a / Math.sqrt(1 - e2 * Math.sin(f) ** 2),
		[sl, cl, sf, cf] = [Math.sin(l), Math.cos(l), Math.sin(f), Math.cos(f)],
		transform = [
			-sl,
			cl,
			0,
			0,
			-sf * cl,
			-sf * sl,
			cf,
			0,
			cf * cl,
			cf * sl,
			sf,
			0,
			(n + h) * cf * cl,
			(n + h) * cf * sl,
			(n * (1 - e2) + h) * sf,
			1,
		];
	return {
		asset: { version: "1.1" },
		geometricError: 100,
		root: {
			transform,
			boundingVolume: { box: [0, 0, 50, 90, 0, 0, 0, 30, 0, 0, 0, 55] },
			geometricError: 0,
			refine: "REPLACE",
			content: { uri },
			...more.root,
		},
		...more.top,
	};
}
