// 模型の装い（透ける所・色替え・縁取り）。使う頁だけが読む（gpu.ts が、初めて頼まれた時に import する）
import { MODEL_STRIDE } from "./glb.ts";
import type { Dress, ModelMesh, Posed } from "./gpu.ts";
import { COMMON, MODEL, TURNED } from "./shaders.ts";

const DYES = "struct Dye { @location(6) color: vec4f, @location(7) how: vec4f };"; // color＝色と濃さ・how.x＝色へ寄せる割合（負なら掛ける）・y＝縁の太さ（CSS px）
const dyed = (code: string): string =>
	code
		.replace(
			"struct V {",
			DYES + "\nstruct V { @location(5) @interpolate(flat) dye: vec4f, @location(6) @interpolate(flat) mixed: f32,",
		)
		.replace("@location(5) turn: vec4f) -> V", "@location(5) turn: vec4f, y: Dye) -> V")
		.replace("return V(F.clip * vec4f(p, 1.0),", "return V(y.color, y.how.x, F.clip * vec4f(p, 1.0),")
		.replace("textureSample(map, smp, v.uv) * v.color;", "dyeing(textureSample(map, smp, v.uv) * v.color, v.dye, v.mixed);")
		.replace(
			"@vertex fn vs",
			"fn dyeing(t: vec4f, c: vec4f, k: f32) -> vec4f { return vec4f(select(mix(t.rgb, c.rgb, k), t.rgb * c.rgb, k < 0.0), t.a * c.a); }\n@vertex fn vs",
		);
/** 色を替えた模型。CLEAR＝透ける方 */
/** 透ける模型：奥の物の上に、濃さの分だけ重ねる */
const MODEL_THIN = MODEL.replace("if (t.a < 0.5) { discard; }", "").replace("v.p), 1.0);\n}", "v.p), t.a);\n}");
const MODEL_DYED = dyed(MODEL);
const MODEL_DYED_CLEAR = dyed(MODEL_THIN);
/** 模型の縁取り：画面の上で 12 の向きへずらして重ね、太らせる。太さ 0・濃さ 0 なら、模型の形だけを覚える */
const RIM =
	COMMON +
	TURNED +
	/* wgsl */ `
${DYES}
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) @interpolate(flat) color: vec4f };
@vertex fn vs(@location(0) a: vec3f, @location(4) place: vec4f, @location(5) turn: vec4f, y: Dye, @builtin(instance_index) k: u32) -> V {
	let p = turned(turn, a) + place.xyz; var pos = F.clip * vec4f(p, 1.0); let t = f32(k) * ${(Math.PI / 6).toFixed(5)};
	pos = vec4f(pos.xy + vec2f(cos(t), sin(t)) * y.how.y / (vec2f(F.right.w, F.up.w) * F.more.y) * pos.w, pos.zw); return V(pos, p, y.color);
}
@fragment fn fs(v: V) -> @location(0) vec4f { if (beneath(v.p)) { discard; } return v.color; }
`;
type Samples = 1 | 4;
type Make = (n: Samples) => Promise<GPURenderPipeline>;
/** 本体の、描き方を組む手（gpu.ts） */
export interface Sewing {
	device: GPUDevice;
	model(code: string, thin: boolean, more: GPUVertexBufferLayout): Make;
	rim(code: string, buffers: GPUVertexBufferLayout[], stencil: GPUStencilFaceState): Make;
}
const vec4 = (shaderLocation: number, offset = 0): GPUVertexAttribute => ({ shaderLocation, offset, format: "float32x4" });
/** 1 つの模型の表：0＝色・1＝縁・2＝縁の形だけ・3＝模型の形だけ */
const ROWS = 4,
	ROW = 32;
type Parts = ModelMesh["parts"][number];
/** 1 コマの間の描き手 */
export interface Fitting {
	/** 色を替える＝本体は描かない */ dyed(i: number): boolean;
	/** 透けない所 */ solid(p: GPURenderPassEncoder): void;
	/** 透ける所。far＝目からの遠さ（遠い物から描く） */ clear(p: GPURenderPassEncoder, far: (m: Posed) => number): void;
	/** 縁 */ rims(p: GPURenderPassEncoder): void;
}
export class Gowns {
	private table: GPUBuffer | null = null;
	private device: GPUDevice;
	private pipes: Record<Samples, GPURenderPipeline[]>;
	private constructor(device: GPUDevice, pipes: Record<Samples, GPURenderPipeline[]>) {
		this.device = device;
		this.pipes = pipes;
	}
	static async open(s: Sewing): Promise<Gowns> {
		const dye: GPUVertexBufferLayout = { arrayStride: ROW, stepMode: "instance", attributes: [vec4(6), vec4(7, 16)] },
			rim = (compare: GPUCompareFunction): Make =>
				s.rim(
					RIM,
					[
						{ arrayStride: MODEL_STRIDE, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
						{ arrayStride: 0, stepMode: "instance", attributes: [vec4(4), vec4(5, 16)] },
						{ ...dye, arrayStride: 0 },
					],
					{ compare, failOp: "keep", depthFailOp: "keep", passOp: compare === "always" ? "replace" : "keep" },
				),
			make = [s.model(MODEL_DYED, false, dye), s.model(MODEL_DYED_CLEAR, true, dye), rim("always"), rim("not-equal")],
			[one, four] = await Promise.all(([1, 4] as const).map((n) => Promise.all(make.map((f) => f(n)))));
		return new Gowns(s.device, { 1: one, 4: four });
	}
	/** 装いの表を書く。装いのある模型が無ければ null。places＝置き場所の表・from＝その中の、模型の始まり */
	fit(l: Posed[], n: Samples, places: GPUBuffer, from: number): Fitting | null {
		const thin = (i: number): boolean => (l[i].dress?.tint?.color[3] ?? 1) < 1;
		if (!l.some((m) => m.dress?.tint || m.dress?.rim || m.mesh.parts.some((q) => q.thin))) return null;
		const a = new Float32Array((l.length * ROWS * ROW) / 4);
		l.forEach(({ dress: d }, i) => {
			a.set([...(d?.tint?.color ?? [1, 1, 1, 1]), d?.tint?.mix ?? -1], i * 32);
			if (!d?.rim) return;
			a.set([...d.rim.color, 0, d.rim.size], i * 32 + 8);
			a[i * 32 + 21] = d.rim.size;
		});
		if (!this.table || this.table.size < a.byteLength) {
			this.table?.destroy();
			this.table = this.device.createBuffer({ size: a.byteLength * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		}
		this.device.queue.writeBuffer(this.table, 0, a);
		const [solid, clear, mark, rim] = this.pipes[n],
			{ table } = this,
			tint = (i: number): Dress["tint"] => l[i].dress?.tint,
			wear = (p: GPURenderPassEncoder, i: number, row: number, want: (q: Parts) => boolean = () => true, times = 1): void => {
				const { mesh: m } = l[i];
				p.setVertexBuffer(0, m.vertices);
				p.setVertexBuffer(1, places, (from + i) * 32, 32);
				p.setVertexBuffer(2, table, (i * ROWS + row) * ROW, ROW);
				p.setIndexBuffer(m.indices, "uint32");
				for (const q of m.parts) {
					if (!want(q)) continue;
					p.setBindGroup(1, q.group);
					p.drawIndexed(q.count, times, q.first);
				}
			};
		return {
			dyed: (i) => !!tint(i),
			solid(p) {
				p.setPipeline(solid);
				l.forEach((_, i) => (tint(i)?.color[3] ?? 0) >= 1 && wear(p, i, 0, (q) => !q.thin));
			},
			clear(p, far) {
				const some = l.map((_, i) => i).filter((i) => thin(i) || l[i].mesh.parts.some((q) => q.thin));
				p.setPipeline(clear);
				for (const i of some.sort((x, y) => far(l[y]) - far(l[x]))) wear(p, i, 0, (q) => q.thin || thin(i));
			},
			// 太らせた形の場所を 0 に戻し、模型の見えている所を 255 にして、その外だけを塗る
			rims(p) {
				l.forEach(({ dress }, i) => {
					if (!dress?.rim) return;
					for (const [pipe, row, ref] of [
						[mark, 2, 0],
						[mark, 3, 255],
						[rim, 1, 255],
					] as const) {
						p.setPipeline(pipe);
						p.setStencilReference(ref);
						wear(p, i, row, undefined, row === 3 ? 1 : 12);
					}
				});
			},
		};
	}
}
