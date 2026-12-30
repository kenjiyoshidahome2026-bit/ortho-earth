// I3S（ArcGIS の Indexed 3D Scene Layer）の層を読む（worker の中）：節の頁（nodepages・1.6 から）と、縮めていない形、jpg・png の絵。
// 読めるのは V2 と同じく、経緯度で書かれた 3D Object と IntegratedMesh。点群の層と、節の頁の無い古い層は断る。
import { MODEL_STRIDE } from "../src/glb.ts";
import { openPictures } from "./ktx2.ts";
import { ecef, frameAt, sub, unit, cross } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Load, Tile3D } from "./tile3d.ts";
import type { Knot, Source } from "./tree.ts";

interface Page {
	index: number;
	children?: number[];
	lodThreshold?: number;
	obb?: { center: V3; halfSize: V3 };
	mbs?: number[];
	mesh?: {
		geometry?: { definition?: number; resource?: number; vertexCount?: number };
		material?: { definition?: number; resource?: number };
	};
}
const SIZE: Record<string, number> = { UInt8: 1, UInt16: 2, UInt32: 4, UInt64: 8, Float32: 4, Float64: 8 },
	json = (b: Uint8Array): any => JSON.parse(new TextDecoder().decode(b)),
	linear = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);

export class Layer implements Source {
	readonly name: string;
	readonly credit: string | undefined;
	/** 高さが、楕円体から測った物 */ readonly ellipsoidal: boolean;
	private J: any;
	private load: Load;
	private pages = new Map<number, Promise<Page[]>>();
	private constructor(J: any, load: Load) {
		this.J = J;
		this.load = load;
		this.name = J.name || J.layerType || "I3S";
		this.credit = J.copyrightText || undefined;
		this.ellipsoidal = /ellipsoid/i.test(J.heightModelInfo?.heightModel ?? "gravity_related_height");
	}
	/** load＝層の URL からの道で読む */
	static async open(load: Load): Promise<Layer> {
		const J = json(await load("?f=json"));
		if (J.error) throw new Error(J.error.message ?? "I3S");
		if (!/^(3DObject|IntegratedMesh)$/.test(J.layerType ?? "")) throw new Error("this I3S layer type");
		if (!J.nodePages) throw new Error("old I3S");
		const { wkid, latestWkid } = J.spatialReference ?? {};
		if ((wkid ?? 4326) !== 4326 && latestWkid !== 4326) throw new Error(`unsupported CRS (EPSG:${latestWkid ?? wkid})`);
		return new Layer(J, load);
	}
	private async node(i: number): Promise<Page> {
		const n = this.J.nodePages.nodesPerPage || 64,
			p = Math.floor(i / n);
		let l = this.pages.get(p);
		if (!l) {
			l = this.load(`nodepages/${p}`).then((b) => json(b).nodes);
			l.catch(() => this.pages.delete(p));
			this.pages.set(p, l);
		}
		const f = (await l)[i % n];
		if (!f) throw new Error("the node is missing");
		return f;
	}
	async knot(i: number): Promise<Knot> {
		const n = await this.node(i),
			m = n.mbs,
			t = n.lodThreshold ?? 0;
		return {
			index: i,
			at: n.obb?.center ?? (m!.slice(0, 3) as V3),
			r: m ? m[3] : Math.hypot(...n.obb!.halfSize),
			px: this.J.nodePages.lodSelectionMetricType === "maxScreenThresholdSQ" ? Math.sqrt(t / (Math.PI / 4)) : t,
			more: !!n.children?.length,
			mesh: n.mesh?.geometry?.resource !== undefined && !!n.mesh.geometry.vertexCount,
		};
	}
	async kids(i: number): Promise<number[]> {
		return (await this.node(i)).children ?? [];
	}
	/** lift＝足す高さ（m） */
	async mesh(i: number, lift: (lon: number, lat: number) => number): Promise<Tile3D> {
		const none: Tile3D = { solids: [], dots: [], splats: [], grids: [], credits: [] },
			n = await this.node(i),
			{ geometry: g, material: q } = n.mesh!,
			defs = this.J.geometryDefinitions?.[g!.definition ?? 0]?.geometryBuffers ?? [],
			k = defs.findIndex((b: any) => !b.compressedAttributes);
		if (k < 0) throw new Error("the shape is only in a compressed form");
		const mat = this.J.materialDefinitions?.[q?.definition ?? -1] ?? {},
			pbr = mat.pbrMetallicRoughness ?? {},
			set = pbr.baseColorTexture?.textureSetDefinitionId,
			l = this.J.textureSetDefinitions?.[set]?.formats,
			f = l?.find((f: any) => /^(jpe?g|png)$/i.test(f.format)) ?? l?.find((f: any) => /^ktx2$/i.test(f.format));
		const [b, image] = await Promise.all([
			this.load(`nodes/${g!.resource}/geometries/${k}`),
			f && q?.resource !== undefined ? this.load(`nodes/${q.resource}/textures/${f.name}`).catch(() => null) : null,
		]);
		// 並び：頂点の数・地物の数・位置・法線・絵の座標・色・絵の中の窓。在る物だけが、この順に続く
		const def = defs[k],
			v = new DataView(b.buffer, b.byteOffset, b.byteLength),
			count = v.getUint32(0, true),
			at: Record<string, number> = {};
		let o = def.offset ?? 8;
		if (!count) return none;
		for (const name of ["position", "normal", "uv0", "color", "uvRegion"])
			if (def[name]) {
				at[name] = o;
				o += count * SIZE[def[name].type] * def[name].component;
			}
		if (at.position === undefined || o > b.length) throw new Error("the shape is cut short");
		const [lon, lat, h] = n.obb?.center ?? (n.mbs as unknown as V3),
			up = lift(lon, lat),
			center = ecef(lon, lat, h + up),
			top = frameAt(lon, lat).u,
			base = [0, 1, 2, 3].map((i) => pbr.baseColorFactor?.[i] ?? 1).map((c, i) => (i < 3 ? linear(c) : c)),
			tris = count - (count % 3),
			out = new DataView(new ArrayBuffer(tris * MODEL_STRIDE)),
			indices = Uint32Array.from({ length: tris }, (_, i) => i),
			bare = !!image;
		for (let i = 0; i < tris; i += 3) {
			const p = [0, 1, 2].map((j) => {
					const a = at.position + 12 * (i + j);
					return sub(
						ecef(lon + v.getFloat32(a, true), lat + v.getFloat32(a + 4, true), h + up + v.getFloat32(a + 8, true)),
						center,
					);
				}),
				face = bare ? top : unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
			const uv = [0, 1, 2].map((j) =>
					at.uv0 === undefined
						? [0, 0]
						: [v.getFloat32(at.uv0 + 8 * (i + j), true), v.getFloat32(at.uv0 + 8 * (i + j) + 4, true)],
				),
				low = [0, 1].map((k) => Math.floor(Math.min(...uv.map((t) => t[k])) + 1e-6));
			for (let j = 0; j < 3; j++) {
				const w = (i + j) * MODEL_STRIDE;
				let [s, t] = uv[j];
				if (at.uvRegion !== undefined) {
					const r = [0, 2, 4, 6].map((k) => v.getUint16(at.uvRegion + 8 * (i + j) + k, true) / 65535);
					s = r[0] + Math.min(1, s - low[0]) * (r[2] - r[0]);
					t = r[1] + Math.min(1, t - low[1]) * (r[3] - r[1]);
				}
				[...p[j], ...face, s, t].forEach((x, k) => out.setFloat32(w + 4 * k, x, true));
				for (let k = 0; k < 4; k++)
					out.setUint8(
						w + 32 + k,
						Math.round(Math.min(1, base[k]) * (at.color === undefined ? 255 : v.getUint8(at.color + 4 * (i + j) + k))),
					);
			}
		}
		const images = image
			? await openPictures([new Blob([image as BlobPart])]).then(
					(p) => p.images,
					() => [],
				)
			: [];
		return {
			...none,
			solids: [
				{
					center,
					model: { vertices: out.buffer, indices, parts: [{ first: 0, count: tris, image: images.length ? 0 : -1 }], images },
				},
			],
		};
	}
}
