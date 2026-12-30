// 3D 模型（GLB・glTF）を開く（worker の中）：縮めた形（meshopt・Draco）を解き、置く所を決める。決まりは V2 の模型（packages/globe の meshdecode.ts）と同じ：
// 地球の中の場所を自分で持つ模型（CESIUM_RTC・地球の中心から測った座標・asset.extras.orthoEarth）はそこへ、持たない模型は落とした所へ、北を上に実寸で置く。どれも一番低い点を地面に合わせる。
import { MODEL_STRIDE, openGlb, readGltf } from "../src/glb.ts";
import type { Gltf, Model } from "../src/glb.ts";
import { frameAt, toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { openPictures } from "./ktx2.ts";
import { bend, resize, rigOf } from "./rig.ts";
import type { Rig } from "./rig.ts";
import { around, stand, times } from "./turn.ts";
import type { Quat } from "./turn.ts";

/** at＝地点・height＝地面から原点まで（m）・turn＝向き。size＝横の広がり（m）。own＝場所を模型が持っていた。plain＝読めない絵を外した。rig＝動き */
export interface Placed {
	name: string;
	model: Model;
	at: [number, number];
	height: number;
	turn: Quat;
	size: number;
	own: boolean;
	plain: boolean;
	rig?: Rig;
	/** 頂点の列から引いてある原点（m）。own が地球の中心から測った模型なら、その座標 */ from: V3;
}
const LARGEST = 256e6;

const inline = (uri: string): Uint8Array => {
	const m = /^data:[^,]*?(;base64)?,([^]*)$/i.exec(uri);
	if (!m) throw new Error("outside files");
	return m[1] ? Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[2]));
};
/** 外のファイルを要る物は読めない（1 つのファイルに全部が入った glTF だけ） */
export function open(b: Uint8Array): Gltf {
	if (b.length > 20 && new DataView(b.buffer, b.byteOffset).getUint32(0, true) === 0x46546c67) return openGlb(b);
	const json = JSON.parse(new TextDecoder().decode(b));
	if (!json?.asset?.version || !Array.isArray(json.meshes)) throw new Error("not a glTF model");
	return { json, buffers: [] };
}
const addView = (g: Gltf, b: Uint8Array): number => {
	g.buffers.push(b);
	return g.json.bufferViews.push({ buffer: g.buffers.length - 1, byteOffset: 0, byteLength: b.length }) - 1;
};
/** 縮めた形を、素の glTF に直す。load＝別のファイルの読み方（無ければ断る） */
export async function unpack(g: Gltf, load?: (uri: string) => Promise<Uint8Array>): Promise<{ plain: boolean }> {
	const { json: J } = g,
		bin = g.buffers[0];
	J.bufferViews ??= [];
	let plain = false;
	if (load)
		for (const q of [...(J.buffers ?? []), ...(J.images ?? [])])
			if (q.uri && !/^data:/i.test(q.uri)) {
				q.bytes = await load(q.uri);
				if (J.images?.includes(q)) {
					q.mimeType ??= "";
					delete q.uri;
				}
			}
	g.buffers = (J.buffers ?? []).map(
		(b: { uri?: string; bytes?: Uint8Array; extensions?: Record<string, { fallback?: boolean }> }, i: number) =>
			b.bytes ? b.bytes : b.uri ? inline(b.uri) : i === 0 && bin ? bin : new Uint8Array(0),
	); // 中身の無い buffer＝meshopt の、解いた後の場所取り
	const tight = J.bufferViews
		.map((v: any, i: number) => [i, v.extensions?.EXT_meshopt_compression ?? v.extensions?.KHR_meshopt_compression])
		.filter(([, e]: [number, unknown]) => e);
	if (tight.length) {
		const { MeshoptDecoder: d } = await import("meshoptimizer/decoder");
		await d.ready;
		for (const [i, e] of tight) {
			const out = new Uint8Array(e.count * e.byteStride),
				o = e.byteOffset ?? 0;
			d.decodeGltfBuffer(out, e.count, e.byteStride, g.buffers[e.buffer].subarray(o, o + e.byteLength), e.mode, e.filter);
			const v = J.bufferViews[i],
				at = addView(g, out);
			J.bufferViews[i] = { ...J.bufferViews[at], ...(v.byteStride ? { byteStride: v.byteStride } : {}) };
		}
	}
	const DRACO = "KHR_draco_mesh_compression",
		packed = J.meshes.flatMap((m: any) => m.primitives).filter((p: any) => p.extensions?.[DRACO]);
	if (packed.length) {
		const { draco } = await import("./draco.ts"),
			read = await draco();
		for (const p of packed) {
			const { bufferView, attributes } = p.extensions[DRACO],
				v = J.bufferViews[bufferView],
				o = v.byteOffset ?? 0,
				r = read(g.buffers[v.buffer].slice(o, o + v.byteLength), attributes);
			const put = (a: Float32Array | Uint32Array, type: string, k: number): number =>
				J.accessors.push({
					bufferView: addView(g, new Uint8Array(a.buffer, a.byteOffset, a.byteLength)),
					componentType: a instanceof Uint32Array ? 5125 : 5126,
					count: a.length / k,
					type,
				}) - 1;
			for (const [name, a] of Object.entries(r.attributes)) {
				const was = J.accessors[p.attributes[name]],
					most: Record<number, number> = { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 };
				if (was?.normalized && most[was.componentType] && a.some((v) => Math.abs(v) > 1.0001))
					for (let i = 0; i < a.length; i++) a[i] = Math.max(-1, a[i] / most[was.componentType]);
				p.attributes[name] = put(a, was?.type ?? "VEC3", a.length / r.count);
			}
			p.indices = put(r.indices, "SCALAR", 1);
			p.mode = 4;
		}
	}
	for (const im of J.images ?? [])
		if (im.bytes) im.bufferView = addView(g, im.bytes);
		else if (im.uri) {
			if (/^data:/i.test(im.uri)) {
				im.mimeType ??= /^data:([^;,]+)/i.exec(im.uri)![1];
				im.bufferView = addView(g, inline(im.uri));
			} else im.outside = true;
		}
	// 別のファイルの絵は読めない＝色だけで描く
	for (const t of J.textures ?? []) {
		t.source ??= t.extensions?.KHR_texture_basisu?.source;
		for (const o of [t, t.extensions?.EXT_texture_webp, t.extensions?.EXT_texture_avif])
			if (o && J.images?.[o.source]?.outside) {
				plain = true;
				delete o.source;
			}
	}
	const done = new Set(["EXT_meshopt_compression", "KHR_meshopt_compression", DRACO, "KHR_texture_basisu", "CESIUM_RTC"]);
	J.extensionsRequired = (J.extensionsRequired ?? []).filter(
		(e: string) => !done.has(e) && !/^KHR_materials_|^EXT_(mesh_features|structural_metadata)$/.test(e),
	);
	return { plain };
}
const ZERO: V3 = [0, 0, 0];
/** at＝置く所。dropped＝人が地図の上に落とした所（模型の書いた場所 orthoEarth より勝つ） */
/** 動きの読めない模型も、止まった姿では出す */
const safe = <T>(f: () => T): T | null => {
	try {
		return f();
	} catch (e) {
		console.warn("[model] its animation cannot be read", e);
		return null;
	}
};
/** 大きさを変え、右へ heading 度まわす（自分の位置を持つ模型は、そのまま） */
export function posed(m: Placed, heading: number, scale: number): Placed {
	if (m.own) return m;
	const v = new Float32Array(m.model.vertices),
		step = MODEL_STRIDE / 4;
	for (let i = 0; i < v.length; i += step) {
		v[i] *= scale;
		v[i + 1] *= scale;
		v[i + 2] *= scale;
	}
	return {
		...m,
		...(m.rig && { rig: resize(m.rig, scale) }),
		height: m.height * scale,
		size: m.size * scale,
		turn: times(m.turn, around([0, 0, 1], -heading)),
	};
}
export async function fromModel(b: Uint8Array, name: string, at: [number, number], dropped = false): Promise<Placed> {
	if (b.length > LARGEST) throw new Error("the model is too large");
	const g = open(b),
		{ json: J } = g,
		{ plain } = await unpack(g),
		{
			origin,
			box: [lo, hi],
			images,
			vertices,
			indices,
			parts,
			spans,
			read,
		} = readGltf(g, null),
		rig = J.animations?.length || J.skins?.length ? safe(() => rigOf(g, read, spans, vertices, origin)) : null,
		pics = await openPictures(images);
	if (rig?.skins.length) {
		// 骨組みを当てた、動かす前の姿で測り直す
		const v = new Float32Array(vertices);
		bend(rig, undefined, 0, v);
		lo.fill(Infinity);
		hi.fill(-Infinity);
		for (let i = 0; i < v.length; i += MODEL_STRIDE / 4)
			for (let k = 0; k < 3; k++) {
				lo[k] = Math.min(lo[k], v[i + k]);
				hi[k] = Math.max(hi[k], v[i + k]);
			}
	}
	const model: Model = { vertices, indices, parts, images: pics.images },
		size = Math.max(hi[0] - lo[0], hi[1] - lo[1]),
		rtc = (J.extensions?.CESIUM_RTC?.center ?? null) as V3 | null,
		base = { name, model, from: origin, plain: plain || pics.plain, ...(rig?.clips.length ? { rig } : {}) },
		far = [0, 1, 2].map((k) => origin[k] + (rtc ?? ZERO)[k]) as V3,
		r = Math.hypot(...far);
	if (rtc || (r > 6.2e6 && r < 6.5e6)) {
		// 軸は地球のまま。一番低い点を地面に
		const [lon, lat] = toLonLat(far),
			{ u } = frameAt(lon, lat),
			v = new DataView(vertices);
		let low = Infinity,
			wide = 0;
		for (let i = 0; i < v.byteLength; i += MODEL_STRIDE) {
			const p = [0, 4, 8].map((k) => v.getFloat32(i + k, true)),
				h = p[0] * u[0] + p[1] * u[1] + p[2] * u[2];
			low = Math.min(low, h);
			wide = Math.max(wide, Math.hypot(...p));
		}
		return { ...base, from: far, at: [lon, lat], height: -low, turn: [0, 0, 0, 1], size: wide * 2, own: true };
	}
	const oe = J.asset?.extras?.orthoEarth,
		a = oe?.anchor,
		own = !dropped && !!a && Number.isFinite(Number(a.lon)) && Math.abs(Number(a.lat)) <= 90 && (oe.frame ?? "enu") === "enu",
		spot: [number, number] = own ? [Number(a.lon), Number(a.lat)] : at;
	return {
		...base,
		at: spot,
		height: 0 - lo[2],
		turn: times(stand(...spot), around([0, 0, 1], -(own ? Number(oe.heading) || 0 : 0))),
		size,
		own,
	};
}
