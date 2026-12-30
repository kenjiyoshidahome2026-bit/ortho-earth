// 試験用の模型：幅 w・高さ h・奥行き d の箱（底が y = 0・前の面 +Z だけ青、他は赤）を、素・meshopt・Draco の GLB で。
import { createRequire } from "node:module";
import { MeshoptEncoder } from "meshoptimizer/encoder";

export function glb(json, bin = Buffer.alloc(0)) {
	const pad = (a, c) => Buffer.concat([a, Buffer.alloc(-a.length & 3, c)]),
		j = pad(Buffer.from(JSON.stringify(json)), 32),
		b = pad(Buffer.from(bin), 0),
		u = (...v) => Buffer.from(Uint32Array.from(v).buffer);
	return new Uint8Array(Buffer.concat([u(0x46546c67, 2, 28 + j.length + b.length, j.length, 0x4e4f534a), j, u(b.length, 0x004e4942), b]));
}
function boxOf(w, h, d) {
	const p = [],
		n = [],
		c = [],
		idx = [],
		face = (o, a, b, normal, color) => {
			const s = p.length / 3;
			for (const [i, j] of [
				[0, 0],
				[1, 0],
				[1, 1],
				[0, 1],
			]) {
				p.push(...o.map((v, k) => v + a[k] * i + b[k] * j));
				n.push(...normal);
				c.push(...color);
			}
			idx.push(s, s + 1, s + 2, s, s + 2, s + 3);
		},
		red = [1, 0, 0],
		x = w / 2,
		z = d / 2;
	face([-x, 0, z], [w, 0, 0], [0, h, 0], [0, 0, 1], [0, 0, 1]);
	face([x, 0, -z], [-w, 0, 0], [0, h, 0], [0, 0, -1], red);
	face([x, 0, z], [0, 0, -d], [0, h, 0], [1, 0, 0], red);
	face([-x, 0, -z], [0, 0, d], [0, h, 0], [-1, 0, 0], red);
	face([-x, h, z], [w, 0, 0], [0, 0, -d], [0, 1, 0], red);
	face([-x, 0, -z], [w, 0, 0], [0, 0, d], [0, -1, 0], red);
	return { p: Float32Array.from(p), n: Float32Array.from(n), c: Float32Array.from(c), idx: Uint32Array.from(idx) };
}
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
/** how＝"plain"・"meshopt"・"draco"。more＝JSON に足す物・move＝箱を動かす行列 */
export async function box(w, h, d, how = "plain", more = {}, node = {}) {
	const b = boxOf(w, h, d),
		count = b.p.length / 3,
		bufferViews = [],
		bins = [],
		base = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, ...node }], ...more },
		put = (buf, extra = {}) => {
			const byteOffset = bins.reduce((s, x) => s + x.length, 0);
			bins.push(Buffer.concat([buf, Buffer.alloc(-buf.length & 3)]));
			return bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.length, ...extra }) - 1;
		};
	const acc = (bufferView, componentType, count, type) => ({
			...(bufferView === null ? {} : { bufferView }),
			componentType,
			count,
			type,
		}),
		attributes = { POSITION: 0, NORMAL: 1, COLOR_0: 2 };
	const done = (accessors, primitive, extra = {}) =>
		glb(
			{
				...base,
				...extra,
				accessors,
				bufferViews,
				buffers: extra.buffers ?? [{ byteLength: bins.reduce((s, x) => s + x.length, 0) }],
				meshes: [{ primitives: [{ attributes, indices: 3, ...primitive }] }],
			},
			Buffer.concat(bins),
		);
	if (how === "plain") {
		const v = [b.p, b.n, b.c].map((a) => put(bytes(a))),
			i = put(bytes(b.idx));
		return done([...v.map((k) => acc(k, 5126, count, "VEC3")), acc(i, 5125, b.idx.length, "SCALAR")], {});
	}
	if (how === "meshopt") {
		await MeshoptEncoder.ready;
		const EXT = "EXT_meshopt_compression",
			tight = (a, n, size, mode) => {
				const enc = Buffer.from(MeshoptEncoder.encodeGltfBuffer(bytes(a), n, size, mode)),
					at = put(enc),
					v = bufferViews.pop();
				return (
					bufferViews.push({
						buffer: 1,
						byteOffset: 0,
						byteLength: n * size,
						...(mode === "ATTRIBUTES" ? { byteStride: size } : {}),
						extensions: {
							[EXT]: { buffer: 0, byteOffset: v.byteOffset, byteLength: v.byteLength, byteStride: size, count: n, mode },
						},
					}) -
					1 +
					at * 0
				);
			};
		const v = [b.p, b.n, b.c].map((a) => tight(a, count, 12, "ATTRIBUTES")),
			i = tight(b.idx, b.idx.length, 4, "TRIANGLES"),
			total = bins.reduce((s, x) => s + x.length, 0);
		return done(
			[...v.map((k) => acc(k, 5126, count, "VEC3")), acc(i, 5125, b.idx.length, "SCALAR")],
			{},
			{
				buffers: [{ byteLength: total }, { byteLength: 1e4, extensions: { [EXT]: { fallback: true } } }],
				extensionsUsed: [EXT],
				extensionsRequired: [EXT],
			},
		);
	}
	const m = await createRequire(import.meta.url)("draco3dgltf").createEncoderModule({}),
		e = new m.Encoder(),
		mb = new m.MeshBuilder(),
		mesh = new m.Mesh(),
		out = new m.DracoInt8Array();
	mb.AddFacesToMesh(mesh, b.idx.length / 3, b.idx);
	const ids = [
		[b.p, m.POSITION],
		[b.n, m.NORMAL],
		[b.c, m.COLOR],
	].map(([a, kind]) => mb.AddFloatAttributeToMesh(mesh, kind, count, 3, a));
	e.SetEncodingMethod(m.MESH_EDGEBREAKER_ENCODING);
	const n = e.EncodeMeshToDracoBuffer(mesh, out),
		buf = Buffer.alloc(n);
	for (let i = 0; i < n; i++) buf[i] = out.GetValue(i) & 255;
	const D = "KHR_draco_mesh_compression",
		v = put(buf);
	return done(
		[...[0, 1, 2].map(() => acc(null, 5126, count, "VEC3")), acc(null, 5125, b.idx.length, "SCALAR")],
		{ extensions: { [D]: { bufferView: v, attributes: { POSITION: ids[0], NORMAL: ids[1], COLOR_0: ids[2] } } } },
		{ extensionsUsed: [D], extensionsRequired: [D] },
	);
}
