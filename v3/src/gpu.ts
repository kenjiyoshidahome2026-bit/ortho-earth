// WebGPU の描き手。地面・道・建物・木と鉄塔・電線・空を描く。地図のことは知らない（受け取るのは頂点と絵と、目からの差）。
import type { Gowns } from "./dress.ts";
import { asset } from "./home.ts";
import { keptPicture } from "./coarse.ts";
import { EARTH_FINE, EARTH_PICTURES, RING_PICTURE } from "./bodies.ts";
import { COLS, ROWS, TILE } from "./weather-grid.ts";
import type { Sheet } from "./weather.ts";
import type { Buildings } from "./buildings.ts";
import { metersPerPixel } from "./camera.ts";
import type { Eye } from "./camera.ts";
import { GROUND_STRIDE, TEX, gridIndices } from "./ground.ts";
import type { Ground } from "./ground.ts";
import { BUILDING_STRIDE, CHUNK, STEPS } from "./buildings.ts";
import { LINE_STRIDE } from "./lines.ts";
import { A, D2R, along, clamp, dot, ecef, frameAt, len, smoothstep, sub, toLonLat, unit, wholeZoom } from "./math.ts";
import { chartY } from "./chart.ts";
import type { V3 } from "./math.ts";
import { MODELS, PLOT, PROP_STRIDE, TOWER, WIRE_STRIDE, models } from "./props.ts";
import type { Props } from "./props.ts";
import type { Ball, Dot, OrbitLine, Sky } from "./space.ts";
import { DOT_STRIDE, writeDot } from "./space.ts";
import {
	MODEL,
	BALL,
	BALL_CELLS,
	BUILDING,
	BUILDING_CHOSEN,
	CAST_BUILDING,
	CAST_MODEL,
	CAST_PROP,
	DOT,
	FIGURE,
	GRATICULE,
	GROUND,
	GROUND_MELT,
	GROUND_SHADOW,
	MIP,
	ORBIT,
	RING,
	PROP,
	POINT,
	ROAD,
	SIGHT_TEST,
	SKY,
	SKY_CUT,
	WIRE,
} from "./shaders.ts";
import { MODEL_STRIDE } from "./glb.ts";
import { CUT_FLOATS, cutting } from "./cut.ts";
import type { CutShape } from "./cut.ts";
import type { Model } from "./glb.ts";
import type { Ridge } from "./ridge.ts";
import { inPatch, sunRows, sunWindow } from "./shadow.ts";
import type { Patch, SunWindow } from "./shadow.ts";
import { lineColor, rgb01, roadShown, skinOf } from "./themes.ts";
import type { Shown, Theme } from "./themes.ts";
import { BUILDING as TONE, BUILDINGS, LITE, RIDGE, ROADS, SHADOW, TUNNEL } from "./style.ts";
import { boreFade } from "./tunnel.ts";

export interface Drawable {
	center: V3;
	bytes: number;
	destroy(): void;
}
export interface GroundMesh extends Drawable {
	vertices: GPUBuffer;
	group: GPUBindGroup;
	lines: { buffer: GPUBuffer; ranges: [number, number][]; bores: [number, number][] } | null;
	/** 重ねるデータの絵を外す */ plain(): void;
}
/** 届いた時刻（performance.now()）から短い間に背が伸びる */
interface Standing extends Drawable {
	born: number;
}
export interface PropMesh extends Standing {
	items: GPUBuffer;
	ranges: [number, number][];
	/** 升ごとのまとまり（Props.plots） */ plots: Float64Array;
	wires: GPUBuffer | null;
}
export interface BuildingMesh extends Standing {
	vertices: GPUBuffer;
	indices: GPUBuffer;
	count: number;
	/** 升ごとのまとまり（Buildings.chunks・steps） */ chunks: Float64Array;
	steps: Uint32Array;
}
export interface ModelMesh extends Drawable {
	/** 形を変えた回数（影を作り直す印） */ bent: number;
	vertices: GPUBuffer;
	indices: GPUBuffer;
	parts: { first: number; count: number; thin: boolean; group: GPUBindGroup }[];
}
/** 点の集まり（1 点 16 byte：真ん中からの差 float32×3・色 unorm8×4）。gap＝点の間隔（m） */
export interface PointMesh extends Drawable {
	points: GPUBuffer;
	count: number;
	gap: number;
}
/** 描く点の集まりと、その真ん中 */
export interface Speck {
	mesh: PointMesh;
	center: V3;
}
/** 描く模型。turn＝向き（四元数・長さの 2 乗が倍率。無ければそのまま）・center＝動く物の今の場所・flat＝影を落とさない */
export interface Posed {
	mesh: ModelMesh;
	chosen: boolean;
	center?: V3;
	turn?: Quat;
	flat?: boolean;
	dress?: Dress | null;
}
/** 模型の装い。tint：mix＝色へ寄せる割合（null＝元の色に掛ける）・rim：縁取り（size＝CSS px） */
export interface Dress {
	tint?: { color: [number, number, number, number]; mix: number | null } | null;
	rim?: { color: [number, number, number, number]; size: number } | null;
}
export type Quat = [number, number, number, number];
/** 地図の全部を描いた後に、透かして重ねる物（作るのは本体の外）。prepare＝描く前の仕事（計算）・near＝奥行きの元（奥行き＝near ÷ 目からの深さ）・n＝何倍で描くか */
export interface Veil {
	prepare(enc: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void;
	draw(p: GPURenderPassEncoder, n: Samples): void;
	/** 全部を描いた後、地図の奥行きを読みながら、出来た絵の上に重ねる */ over?(
		enc: GPUCommandEncoder,
		view: GPUTextureView,
		depth: GPUTexture,
		eye: Eye,
		w: number,
		h: number,
		near: number,
		n: Samples,
	): void;
	/** over の中で自分の命令を GPU に送る（three.js など）。その前に、地図の絵を送り終えておく */ apart?: boolean;
}
/** 描き終えた絵の仕上げ（作るのは本体の外）。wanted＝このコマに要るか（night＝見ている所の夜の深さ 0〜1）。要らないコマは、間の絵を挟まない＝負荷は無い */
export interface Finish {
	wanted(night: number): boolean;
	/** 奥行きも読む（要る時だけ残す） */ readonly deep?: boolean;
	run(enc: GPUCommandEncoder, from: GPUTextureView, to: GPUTextureView, w: number, h: number, night: number, behind: Behind): void;
	destroy(): void;
}
/** 描き終えた絵の奥行き：値は near ÷ 距離（何も無い所は 0）・n＝1 画素の標本の数・sunk＝地形の値は 1e-6 倍（Scene.ahead） */
export interface Behind {
	depth: GPUTexture;
	near: number;
	n: Samples;
	sunk: boolean;
}
/** Veil を作るのに要る物 */
export interface Paint {
	device: GPUDevice;
	format: GPUTextureFormat;
	depthFormat: GPUTextureFormat;
}
export interface Scene {
	/** 切り抜く形 */ cut?: CutShape;
	/** 仕上げ */ finish?: Finish;
	/** 夜の窓明かりの濃さ 0〜1 */ windows: number;
	/** そのうち、まだ点いている窓の割合 0〜1 */ windowsLit: number;
	/** 模型と点群を地形の前に出す */ ahead: boolean;
	/** 最後に重ねる物 */ veil?: Veil;
	/** 点群 */ specks: Speck[];
	/** 力の足りない端末（影の絵を小さくする） */ small: boolean;
	/** 山の影の効き 0〜1 */ ridge: number;
	/** 力のある端末（影の絵を細かくし、縁を太陽の大きさの分だけやわらかく） */ rich: boolean;
	/** 低スペックモード（遠くの小さい建物と木を減らす） */ lite: boolean;
	/** 太陽の光と影の効き 0〜1（0＝影は無く、建物の光は北西から） */ shade: number;
	/** 建物・木・鉄塔のタイルの半径（m） */ reach: number;
	/** 重ねるデータを見せる */ over: boolean;
	/** 道・国境・川の線を描かない（外の style の地図） */ lineless?: boolean;
	/** 奥行きを残す（この後、字が隠れているかを調べる） */ keep: boolean;
	/** 寄った地図の雲の濃さ（0＝描かない） */ clouds: number;
	/** 経緯線の濃さ（0＝描かない） */ graticule: number;
	/** 建物の細かい形。chosen＝選んだ印 */ models: Posed[];
	/** 細かい形と入れ替わった棟＝描かない三角形 */ holes: Map<BuildingMesh, [number, number][]>;
	/** 地面。rank の大きい順に並べる。大きい物が覆った画素には、小さい物（下敷きの粗い祖先など）を描かない */ ground: {
		mesh: GroundMesh;
		/** 下敷き（まだ無い所の、粗い祖先） */ back: boolean;
		/** 平らな地図の、反対の端に描くもう 1 枚 */ copy?: boolean;
		/** 溶け具合（Tile.fade） */ fade: number;
		/** 1〜255 */ rank: number;
		/** 格子を 1 つおきに使う（起伏の小さいタイル） */ coarse?: boolean;
		/** タイルの半径（m） */ r: number;
		/** このタイルが画面に出る zoom の幅（道の種類を選ぶ） */ zooms: readonly [number, number];
	}[];
	buildings: BuildingMesh[];
	/** 選んだ棟：その網と、三角形の場所 */ chosen: { mesh: BuildingMesh; first: number; count: number } | null;
	props: PropMesh[];
	/** 今の時刻（born と比べる） */ now: number;
	/** 立つ棟の下限（m・style.ts の standing） */ stand: number;
	/** 木・鉄塔・電線の出方 0〜1 */ grow: [number, number, number];
	/** 緑が現れ始める zoom */ green: number;
	/** 地面から目までの高さ */ clearance: number;
	/** 宇宙（見えない時は null） */ sky: Sky | null;
	/** 今の星から見た太陽の向き */ light: V3;
	/** 太陽光の効き 0〜1 */ sunlit: number;
	/** 夜の側の明るさ */ night: number;
	/** 地図に重ねる街の灯の濃さ 0〜1 */ lamps: number;
	/** 地球の他の星か */ bare: boolean;
	/** 衛星の絵の濃さ 0〜1 */ satellite: number;
	/** 地面を写真に替えた割合 */ photo: number;
	/** 引いた地球の雲が、決まった絵（0）から今の雲（1）へ替わった割合 */ air: number;
}
/** 引いた時の材料（初めて宇宙が見えた時に読む） */
export interface SkyAssets {
	stars: ArrayBuffer;
}
interface SpacePipes {
	ball: GPURenderPipeline;
	ring: GPURenderPipeline;
	dot: GPURenderPipeline;
	orbit: GPURenderPipeline;
	figure: GPURenderPipeline;
}

/** 動いている間は 1、止まったら 4（v2 の「遷移時 AA」：画素ごとの 4 倍の読み書きを、動くコマから消す） */
export type Samples = 1 | 4;
interface Pipes {
	ground: GPURenderPipeline;
	/** 溶けて替わる途中と、平らな世界地図の地面（画素を捨てる＝遅いので、その間だけ使う） */ melt: GPURenderPipeline;
	/** 地面に落ちた影 */ shadow: GPURenderPipeline;
	road: GPURenderPipeline;
	/** 地中のトンネル */ bore: GPURenderPipeline;
	building: GPURenderPipeline;
	chosen: GPURenderPipeline;
	prop: GPURenderPipeline;
	wire: GPURenderPipeline;
	sky: GPURenderPipeline;
	graticule: GPURenderPipeline;
}
/** 届いた建物・木・鉄塔が伸びきるまで（ms） */
export const GROW_MS = 350;
const PHOTOS = [EARTH_PICTURES.day, EARTH_PICTURES.night, EARTH_PICTURES.clouds];
export class NoWebGPU extends Error {
	override name = "NoWebGPU";
}

export class Gpu {
	readonly device: GPUDevice;
	private ctx: GPUCanvasContext | null;
	readonly format: GPUTextureFormat;
	readonly depthFormat: GPUTextureFormat;
	private pipes!: Record<Samples, Pipes>;
	private mips!: Record<"rgba8unorm" | "rg16float", GPURenderPipeline>;
	private picLayout: GPUBindGroupLayout;
	private ready: Promise<void>;
	private frame: GPUBuffer;
	private frameGroup!: GPUBindGroup;
	/** 地図の夜の灯と、衛星の絵の代わりにする昼の絵を替える */ private lamps: (night: GPUTexture, day: GPUTexture) => void;
	private kinds: GPUBindGroup;
	/** 今のコマで描いた量（頂点の数。影の絵は数えない） */ load = 0;
	/** 地面の添字：[全部, 1 つおき] */ private grids: [GPUBuffer, number][];
	private model: GPUBuffer;
	private modelRanges: [number, number][];
	private space: { pipes: Record<Samples, SpacePipes>; stars: GPUBuffer; count: number } | null = null;
	private makeSpace: () => Promise<Record<Samples, SpacePipes>>;
	private skyLayout: GPUBindGroupLayout;
	private blank: GPUTexture;
	/** 透明な 1 画素：衛星の絵の無いタイル */ private clear: GPUTexture;
	private skins = new Map<string, GPUBindGroup | null>();
	private balls: GPUBuffer | null = null;
	private lines = new Map<string, { line: OrbitLine; buffer: GPUBuffer }>();
	private cloudPipes: Record<Samples, GPURenderPipeline> | null = null;
	private makeClouds: () => void;
	private pointPipes: Record<Samples, GPURenderPipeline> | null = null;
	private makePoints: () => void;
	private modelPipes: Record<Samples, GPURenderPipeline> | null = null;
	/** 透ける模型・模型の色替えと縁取り（dress.ts。初めて使う時に読む） */ private gowns: Gowns | null = null;
	/** 装いの描き方を組んでいる */ sewing = false;
	/** 模型の描き方を組んでいる */ molding = false;
	sew!: () => void;
	/** 切り抜く時の描き方（初めて切り抜く時に組む） */ private cutPipes: Record<Samples, Pipes & { model: GPURenderPipeline }> | null =
		null;
	private makeCut: () => void;
	private cutter: GPUBuffer;
	private makeModels: () => Promise<void>;
	private modelLayout: GPUBindGroupLayout;
	private castModel: GPURenderPipeline | null = null;
	private repeat: GPUSampler;
	private white: GPUTexture;
	/** 影の絵。range＝今の絵の範囲・drawn＝手前と遠くの、描いた範囲と物の控え（同じなら描き直さない） */
	private sun!: {
		casts: { building: GPURenderPipeline; prop: GPURenderPipeline };
		group: GPUBindGroup;
		map: GPUTexture | null;
		views: GPUTextureView[];
		size: number;
		range: SunWindow | null;
		drawn: ({ patch: Patch; what: Map<unknown, unknown>; at: number } | null)[];
	};
	private useSun: (map: GPUTexture) => void;
	private useRidge: (map: GPUTexture) => void;
	private ridgeMap: GPUTexture | null = null;
	/** 今の山の影（ridge.ts） */ ridge: Ridge | null = null;
	/** 影の絵が、届いたばかりの物にまだ追い付いていない（もう 1 コマ描く） */
	stale = false;
	/** 天体の絵が届いた */
	changed: () => void = () => {};
	private offsets: GPUBuffer;
	private smooth: GPUSampler;
	private linear: GPUSampler;
	private targets: { w: number; h: number; n: Samples; color: GPUTexture | null; depth: GPUTexture } | null = null;
	private near = 1;
	private mid: GPUTexture | null = null;
	private sights: { 1: GPUComputePipeline; 4: GPUComputePipeline } | null = null;

	/** canvas＝null なら画面に出さない（snapshot だけ） */
	static async create(canvas: HTMLCanvasElement | null, lost: (why: string) => void): Promise<Gpu> {
		if (!navigator.gpu) throw new NoWebGPU("This browser has no WebGPU.");
		const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }),
			exact = "depth32float-stencil8";
		if (!adapter) throw new NoWebGPU("WebGPU found no usable GPU on this device.");
		const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has(exact) ? [exact] : [] });
		void device.lost.then((i) => {
			if (i.reason !== "destroyed") lost(i.message || "the GPU device was lost");
		});
		const g = new Gpu(device, canvas);
		await g.ready;
		return g;
	}
	private constructor(device: GPUDevice, canvas: HTMLCanvasElement | null) {
		this.device = device;
		this.format = canvas ? navigator.gpu.getPreferredCanvasFormat() : "rgba8unorm";
		this.depthFormat = device.features.has("depth32float-stencil8") ? "depth32float-stencil8" : "depth24plus-stencil8";
		this.ctx = canvas ? canvas.getContext("webgpu") : null;
		this.ctx?.configure({ device, format: this.format, alphaMode: "opaque" });
		const frameLayout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: 3, buffer: {} },
				{ binding: 1, visibility: 2, sampler: {} },
				{ binding: 2, visibility: 2, texture: {} },
				{ binding: 3, visibility: 2, texture: {} },
				{ binding: 4, visibility: 2, texture: { sampleType: "depth", viewDimension: "2d-array" } },
				{ binding: 5, visibility: 2, sampler: { type: "comparison" } },
				{ binding: 6, visibility: 2, buffer: {} },
				{ binding: 7, visibility: 2, texture: { viewDimension: "2d-array" } },
			],
		});
		const picLayout = (this.picLayout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: 2, texture: {} },
				{ binding: 1, visibility: 2, sampler: {} },
				{ binding: 2, visibility: 2, texture: {} },
				{ binding: 3, visibility: 2, texture: {} },
				{ binding: 4, visibility: 2, texture: {} },
			],
		}));
		const kindLayout = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: 3, buffer: { hasDynamicOffset: true, minBindingSize: 32 } }],
		});
		const vec3 = (loc: number, offset = 0): GPUVertexAttribute => ({ shaderLocation: loc, offset, format: "float32x3" });
		const vec4 = (loc: number, offset = 0): GPUVertexAttribute => ({ shaderLocation: loc, offset, format: "float32x4" });
		const pipe = (
			code: string,
			layouts: GPUBindGroupLayout[],
			buffers: GPUVertexBufferLayout[],
			depth: boolean,
			over = false,
			stencil?: GPUStencilFaceState,
			topology: GPUPrimitiveTopology = over ? "triangle-strip" : "triangle-list",
			add = false,
			/** 描いてある色に掛ける */ times = false,
			/** 裏も描く */ both = false,
		) => {
			const module = device.createShaderModule({ code });
			return (count: Samples) =>
				device.createRenderPipelineAsync({
					layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
					vertex: { module, buffers },
					fragment: {
						module,
						targets: [
							{
								format: this.format,
								...(times
									? {
											blend: {
												color: { srcFactor: "dst", dstFactor: "zero" },
												alpha: { srcFactor: "zero", dstFactor: "one" },
											} as GPUBlendState,
										}
									: over
										? {
												blend: {
													color: { srcFactor: "src-alpha", dstFactor: add ? "one" : "one-minus-src-alpha" },
													alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
												} as GPUBlendState,
											}
										: {}),
							},
						],
					},
					// 地面も裏を捨てる：地球の向こう側の細かいタイルが、まだ届かない所の下敷きより先に画素を取り、内側から透けて見えるのを防ぐ
					primitive: {
						topology,
						cullMode: !both && topology === "triangle-list" && (over || stencil) ? "back" : "none",
						frontFace: over && !stencil ? "cw" : "ccw",
					},
					multisample: { count },
					depthStencil: {
						format: this.depthFormat,
						depthWriteEnabled: depth,
						depthCompare: depth ? "greater" : "greater-equal",
						stencilFront: stencil,
						stencilBack: stencil,
					},
				});
		};
		const mip = device.createShaderModule({ code: MIP });
		this.cutter = device.createBuffer({ size: CUT_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const makers = (own: (code: string) => string) => ({
			...(Object.fromEntries(
				Object.entries({ ground: GROUND, melt: GROUND_MELT }).map(([k, code]) => [
					k,
					pipe(
						own(code),
						[frameLayout, picLayout],
						[
							{
								arrayStride: GROUND_STRIDE,
								attributes: [
									vec3(0),
									{ shaderLocation: 1, offset: 12, format: "unorm16x2" },
									{ shaderLocation: 3, offset: 16, format: "float32" },
								],
							},
							{ arrayStride: 32, stepMode: "instance", attributes: [vec4(2)] },
						],
						true,
						false,
						{ compare: "greater-equal", passOp: "replace", depthFailOp: "replace" },
					),
				]),
			) as Record<"ground" | "melt", ReturnType<typeof pipe>>), // 建物に隠れた画素にも印を付ける＝そこへ下敷きが出ない
			...(Object.fromEntries(
				Object.entries({ building: BUILDING, chosen: BUILDING_CHOSEN }).map(([k, code]) => [
					k,
					pipe(
						own(code),
						[frameLayout],
						[
							{
								arrayStride: BUILDING_STRIDE,
								attributes: [
									{ shaderLocation: 0, offset: 0, format: "float32x4" },
									{ shaderLocation: 3, offset: 16, format: "float32" },
								],
							},
							{ arrayStride: 32, stepMode: "instance", attributes: [vec3(1), vec4(2, 16)] },
						],
						true,
					),
				]),
			) as Record<"building" | "chosen", ReturnType<typeof pipe>>),
			shadow: pipe(
				GROUND_SHADOW,
				[frameLayout],
				[
					{ arrayStride: GROUND_STRIDE, attributes: [vec3(0)] },
					{ arrayStride: 32, stepMode: "instance", attributes: [vec4(2)] },
				],
				false,
				true,
				{ compare: "equal" },
				"triangle-list",
				false,
				true,
			),
			road: pipe(
				own(ROAD),
				[frameLayout, kindLayout],
				[
					{ arrayStride: LINE_STRIDE, stepMode: "instance", attributes: [vec3(0), vec3(1, 12), vec4(2, 24)] },
					{ arrayStride: 0, stepMode: "instance", attributes: [vec4(3), vec3(4, 16)] },
				],
				false,
				true,
				{ compare: "equal" },
			), // 歩幅 0＝1 枚のタイルの線分は、どれも同じ差を読む
			bore: pipe(
				own(ROAD),
				[frameLayout, kindLayout],
				[
					// 道と同じ。地中の線は隣のタイルの画素へずれる＝タイルの印を見ない
					{ arrayStride: LINE_STRIDE, stepMode: "instance", attributes: [vec3(0), vec3(1, 12), vec4(2, 24)] },
					{ arrayStride: 0, stepMode: "instance", attributes: [vec4(3), vec3(4, 16)] },
				],
				false,
				true,
			),
			prop: pipe(
				own(PROP),
				[frameLayout],
				[
					{ arrayStride: 24, attributes: [vec3(0), vec3(1, 12)] },
					{ arrayStride: 0, stepMode: "instance", attributes: [vec3(5), vec4(6, 16)] },
					{
						arrayStride: PROP_STRIDE,
						stepMode: "instance",
						attributes: [vec3(2), vec3(3, 12), { shaderLocation: 4, offset: 24, format: "unorm8x4" }],
					},
				],
				true,
			),
			wire: pipe(
				own(WIRE),
				[frameLayout],
				[
					{ arrayStride: WIRE_STRIDE, stepMode: "instance", attributes: [vec4(0), vec4(1, 16)] },
					{ arrayStride: 0, stepMode: "instance", attributes: [vec3(2), vec4(3, 16)] },
				],
				false,
				true,
			),
			sky: pipe(SKY, [frameLayout], [], false),
			graticule: pipe(GRATICULE, [frameLayout], [], false, true),
		});
		// 影の絵を描く組（奥行きだけ）
		const castLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 1, buffer: {} }] });
		const cast = (code: string, buffers: GPUVertexBufferLayout[]) =>
			device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [castLayout, kindLayout] }),
				vertex: { module: device.createShaderModule({ code }), buffers },
				primitive: { topology: "triangle-list" },
				depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBiasSlopeScale: 1.5 },
			});
		const casts = Promise.all([
			cast(CAST_BUILDING, [
				{ arrayStride: BUILDING_STRIDE, attributes: [vec4(0), { shaderLocation: 3, offset: 16, format: "float32" }] },
				{ arrayStride: 32, stepMode: "instance", attributes: [vec3(1), vec4(2, 16)] },
			]),
			cast(CAST_PROP, [
				{ arrayStride: 24, attributes: [vec3(0)] },
				{ arrayStride: 0, stepMode: "instance", attributes: [vec3(5), vec4(6, 16)] },
				{
					arrayStride: PROP_STRIDE,
					stepMode: "instance",
					attributes: [vec3(2), vec3(3, 12), { shaderLocation: 4, offset: 24, format: "unorm8x4" }],
				},
			]),
		]);
		const skyLayout = (this.skyLayout = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: 2, sampler: {} }, ...[1, 2, 3].map((binding) => ({ binding, visibility: 2, texture: {} }))],
		}));
		const placed: GPUVertexBufferLayout = {
			arrayStride: 96,
			stepMode: "instance",
			attributes: [0, 1, 2, 3, 4, 5].map((i) => vec4(i, i * 16)),
		};
		// 宇宙の組は、初めて見える時に組む（街だけを見る人を待たせない）
		this.makeSpace = async () => {
			const ball = pipe(BALL, [frameLayout, skyLayout], [placed], true, true, undefined, "triangle-list"),
				ring = pipe(RING, [frameLayout, skyLayout], [placed], false, true);
			const dot = pipe(
				DOT,
				[frameLayout],
				[
					{
						arrayStride: DOT_STRIDE,
						stepMode: "instance",
						attributes: [
							vec3(0),
							{ shaderLocation: 1, offset: 12, format: "float32" },
							{ shaderLocation: 2, offset: 16, format: "unorm8x4" },
						],
					},
				],
				false,
				true,
				undefined,
				undefined,
				true,
			);
			const orbit = pipe(
				ORBIT,
				[frameLayout],
				[
					{ arrayStride: 12, attributes: [vec3(0)] },
					{ arrayStride: 32, stepMode: "instance", attributes: [vec4(1), vec4(2, 16)] },
				],
				false,
				true,
				undefined,
				"line-strip",
			);
			const figure = pipe(FIGURE, [frameLayout], [{ arrayStride: 12, attributes: [vec3(0)] }], false, true, undefined, "line-list");
			const set = async (n: Samples): Promise<SpacePipes> => {
				const [a, b, c, d, e] = await Promise.all([ball(n), ring(n), dot(n), orbit(n), figure(n)]);
				return { ball: a, ring: b, dot: c, orbit: d, figure: e };
			};
			const [one, four] = await Promise.all([set(1), set(4)]);
			return { 1: one, 4: four };
		};
		// 雲も、初めて入れた時に組む
		let cloudy = false;
		this.makeClouds = () => {
			if (cloudy) return;
			cloudy = true;
			const made = import("./cloud.wgsl.ts").then(({ CLOUD }) => {
				const make = pipe(CLOUD, [frameLayout, skyLayout], [], false, true);
				return Promise.all([make(1), make(4)]);
			});
			void made.then(([one, four]) => {
				this.cloudPipes = { 1: one, 4: four };
				this.changed();
			});
		};
		// 点群も、初めて開いた時に組む
		let dotted = false;
		this.makePoints = () => {
			if (dotted) return;
			dotted = true;
			const make = pipe(
				POINT,
				[frameLayout],
				[
					{ arrayStride: 16, stepMode: "instance", attributes: [vec3(0), { shaderLocation: 1, offset: 12, format: "unorm8x4" }] },
					{ arrayStride: 0, stepMode: "instance", attributes: [vec4(2)] },
				],
				true,
				false,
				undefined,
				"triangle-strip",
			);
			void Promise.all([make(1), make(4)]).then(([one, four]) => {
				this.pointPipes = { 1: one, 4: four };
				this.changed();
			});
		};
		// 建物の細かい形も、在る所へ初めて寄った時に組む
		const modelLayout = (this.modelLayout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: 2, texture: {} },
				{ binding: 1, visibility: 2, sampler: {} },
			],
		}));
		const modelPipe = (code: string, thin = false, more: GPUVertexBufferLayout[] = []) =>
			pipe(
				code,
				[frameLayout, modelLayout],
				[
					{
						arrayStride: MODEL_STRIDE,
						attributes: [
							vec3(0),
							vec3(1, 12),
							{ shaderLocation: 2, offset: 24, format: "float32x2" },
							{ shaderLocation: 3, offset: 32, format: "unorm8x4" },
						],
					},
					{ arrayStride: 32, stepMode: "instance", attributes: [vec4(4), vec4(5, 16)] },
					...more,
				],
				!thin,
				thin,
				undefined,
				"triangle-list",
				false,
				false,
				thin,
			);
		this.sew = () => {
			if (this.gowns || this.sewing) return;
			this.sewing = true;
			void import("./dress.ts")
				.then(({ Gowns }) =>
					Gowns.open({
						device,
						model: (code, thin, more) => modelPipe(code, thin, [more]),
						rim: (code, buffers, stencil) =>
							pipe(code, [frameLayout], buffers, false, true, stencil, "triangle-list", false, false, true),
					}),
				)
				.then((g) => (this.gowns = g))
				.finally(() => {
					this.sewing = false;
					this.changed();
				});
		};
		let making: Promise<void> | null = null;
		this.makeModels = () =>
			(making ??= (async () => {
				this.molding = true;
				const make = modelPipe(MODEL),
					[one, four, shade] = await Promise.all([
						make(1),
						make(4),
						cast(CAST_MODEL, [
							{ arrayStride: MODEL_STRIDE, attributes: [vec3(0)] },
							{ arrayStride: 32, stepMode: "instance", attributes: [vec4(4), vec4(5, 16)] },
						]),
					]);
				this.castModel = shade;
				device.queue.writeTexture({ texture: this.white }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
				this.modelPipes = { 1: one, 4: four };
			})().finally(() => (this.molding = false)));
		this.repeat = device.createSampler({
			addressModeU: "repeat",
			addressModeV: "repeat",
			minFilter: "linear",
			magFilter: "linear",
			mipmapFilter: "linear",
			maxAnisotropy: 8,
		});
		this.white = device.createTexture({
			size: [1, 1],
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		const mipPipe = (format: GPUTextureFormat) =>
			device.createRenderPipelineAsync({ layout: "auto", vertex: { module: mip }, fragment: { module: mip, targets: [{ format }] } });
		const plain = makers((c) => c);
		let cutted = false;
		this.makeCut = () => {
			if (cutted) return;
			cutted = true;
			const make = { ...makers((c) => cutting(c)), sky: pipe(SKY_CUT, [frameLayout], [], false) },
				model = modelPipe(cutting(MODEL, true)),
				all = async (n: Samples) => {
					const [pipes, m] = await Promise.all([set(n, make), model(n)]);
					return { ...pipes, model: m };
				};
			void Promise.all([all(1), all(4)]).then(([one, four]) => {
				this.cutPipes = { 1: one, 4: four };
				this.changed();
			});
		};
		// 最初の絵より前に、全部を並べて組む（描き始めてから組むと、その場で止まる）
		const set = async (n: Samples, make = plain): Promise<Pipes> => {
			const [ground, melt, shadow, road, bore, building, chosen, prop, wire, sky, graticule] = await Promise.all([
				make.ground(n),
				make.melt(n),
				make.shadow(n),
				make.road(n),
				make.bore(n),
				make.building(n),
				make.chosen(n),
				make.prop(n),
				make.wire(n),
				make.sky(n),
				make.graticule(n),
			]);
			return { ground, melt, shadow, road, bore, building, chosen, prop, wire, sky, graticule };
		};
		this.ready = Promise.all([set(1), set(4), mipPipe("rgba8unorm"), mipPipe("rg16float"), casts]).then(
			([one, four, rgba8unorm, rg16float, [building, prop]]) => {
				this.sun = {
					casts: { building, prop },
					group: device.createBindGroup({ layout: castLayout, entries: [{ binding: 0, resource: { buffer: this.frame } }] }),
					map: null,
					views: [],
					size: 0,
					range: null,
					drawn: [null, null],
				};
				this.pipes = { 1: one, 4: four };
				this.mips = { rgba8unorm, rg16float };
			},
		);
		this.frame = device.createBuffer({ size: 592, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const kinds = new Uint32Array(ROADS.length * 2 * 64);
		ROADS.forEach((_, i) => {
			kinds[i * 128] = kinds[i * 128 + 64] = i;
			kinds[i * 128 + 64 + 1] = 1;
		});
		this.kinds = device.createBindGroup({
			layout: kindLayout,
			entries: [
				{
					binding: 0,
					resource: {
						buffer: (this.kindBuffer = this.buffer(kinds, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)),
						size: 32,
					},
				},
			],
		});
		this.linear = device.createSampler({ minFilter: "linear", magFilter: "linear" });
		this.smooth = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
		this.blank = device.createTexture({
			size: [1, 1],
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		this.clear = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING });
		const wrap = device.createSampler({ addressModeU: "repeat", minFilter: "linear", magFilter: "linear" });
		const compare = device.createSampler({ compare: "less-equal", minFilter: "linear", magFilter: "linear" });
		let lit: [GPUTexture, GPUTexture],
			shade = device.createTexture({
				size: [1, 1],
				format: "depth32float",
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
			});
		let crest = device.createTexture({ size: [1, 1, 2], format: "rg16float", usage: GPUTextureUsage.TEXTURE_BINDING });
		this.useRidge = (map) => {
			crest = map;
			this.lamps(...lit);
		};
		this.useSun = (map) => {
			shade = map;
			this.lamps(...lit);
		};
		this.lamps = (night, day) => {
			lit = [night, day];
			this.frameGroup = device.createBindGroup({
				layout: frameLayout,
				entries: [
					{ binding: 0, resource: { buffer: this.frame } },
					{ binding: 1, resource: wrap },
					{ binding: 2, resource: night.createView() },
					{ binding: 3, resource: day.createView() },
					{ binding: 4, resource: shade.createView({ dimension: "2d-array" }) },
					{ binding: 5, resource: compare },
					{ binding: 6, resource: { buffer: this.cutter } },
					{ binding: 7, resource: crest.createView({ dimension: "2d-array" }) },
				],
			});
		};
		{
			const none = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING });
			this.lamps(none, none);
		}
		this.grids = [1, 2].map((step) => {
			const idx = gridIndices(step);
			return [this.buffer(idx, GPUBufferUsage.INDEX), idx.length];
		});
		const m = models();
		this.model = this.buffer(m.vertices, GPUBufferUsage.VERTEX);
		this.modelRanges = m.ranges;
		this.offsets = device.createBuffer({ size: 32 * 256, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
	}
	private buffer(data: ArrayBuffer | ArrayBufferView, usage: number): GPUBuffer {
		const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true });
		new Uint8Array(b.getMappedRange()).set(
			ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data),
		);
		b.unmap();
		return b;
	}

	private texture(format: "rgba8unorm" | "rg16float", w: number, h = w): GPUTexture {
		return this.device.createTexture({
			size: [w, h],
			format,
			mipLevelCount: Math.floor(Math.log2(Math.max(w, h))) + 1,
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
		});
	}
	/** 縮めた写しを下の段へ順に作る。from＝もう中身の在る段の数 */
	private shrink(enc: GPUCommandEncoder, tex: GPUTexture, from = 1, to = tex.mipLevelCount): void {
		const pipe = this.mips[tex.format as keyof typeof this.mips],
			layout = pipe.getBindGroupLayout(0);
		for (let i = from; i < to; i++) {
			const p = enc.beginRenderPass({
				colorAttachments: [{ view: tex.createView({ baseMipLevel: i, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }],
			});
			p.setPipeline(pipe);
			p.setBindGroup(
				0,
				this.device.createBindGroup({
					layout,
					entries: [
						{ binding: 0, resource: tex.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }) },
						{ binding: 1, resource: this.linear },
					],
				}),
			);
			p.draw(3);
			p.end();
		}
	}
	/** 宇宙を描く支度（1 度だけ） */
	async openSpace(a: SkyAssets): Promise<void> {
		const stars = this.buffer(a.stars, GPUBufferUsage.VERTEX),
			pipes = await this.makeSpace();
		this.device.queue.writeTexture({ texture: this.blank }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
		this.space = { pipes, stars, count: a.stars.byteLength / DOT_STRIDE };
		this.skin(PHOTOS); // 昼・夜・雲の絵は、寄った所から開いても先に読む＝引いた時や夜になった時に待たせない
	}
	private figures: GPUBuffer | null = null;
	/** 星座線の線分（黄道の向きの組）。null＝消す */
	setFigures(dirs: Float32Array | null): void {
		this.figures?.destroy();
		this.figures = dirs && this.buffer(dirs, GPUBufferUsage.VERTEX);
	}
	get hasSpace(): boolean {
		return !!this.space;
	}
	/** 引いた地球の絵が揃っているか（まだなら読み始める） */
	get hasPhoto(): boolean {
		return !!this.space && !!this.skin(PHOTOS);
	}
	/** 雲を描く支度。揃っていれば true（まだなら始める） */
	openClouds(): boolean {
		this.makeClouds();
		return !!this.cloudPipes;
	}
	/** 本物の雲の冷たさの絵（全球の正距円筒・1 画素 1 バイト・約 17 MB）。put で升ごとに書く */
	cloudSheet(): Sheet & { destroy(): void } {
		const { device } = this,
			last = Math.log2(TILE),
			tex = device.createTexture({
				size: [COLS * TILE, ROWS * TILE],
				format: "r8unorm",
				mipLevelCount: last + 1,
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
			});
		const put = (row: number, col: number, levels: Uint8Array[]): void =>
			levels.forEach((l, i) => {
				const n = TILE >> i;
				device.queue.writeTexture(
					{ texture: tex, mipLevel: i, origin: [col * n, row * n] },
					l as Uint8Array<ArrayBuffer>,
					{ bytesPerRow: n },
					[n, n],
				);
			});
		const smp = device.createSampler({ addressModeU: "repeat", minFilter: "linear", magFilter: "linear", mipmapFilter: "linear" });
		this.cloudGroup = device.createBindGroup({
			layout: this.skyLayout,
			entries: [
				{ binding: 0, resource: smp },
				{ binding: 1, resource: this.blank.createView() },
				{ binding: 2, resource: this.blank.createView() },
				{ binding: 3, resource: tex.createView() },
			],
		});
		this.cloudTex = tex;
		this.today_ = null;
		return {
			put,
			clear() {
				for (let i = 0; i <= last; i++)
					device.queue.writeTexture(
						{ texture: tex, mipLevel: i },
						new Uint8Array(COLS * ROWS * (TILE >> i) ** 2),
						{ bytesPerRow: COLS * (TILE >> i) },
						[COLS * (TILE >> i), ROWS * (TILE >> i)],
					);
			},
			destroy: () => {
				this.cloudGroup = this.cloudTex = this.today_ = null;
				tex.destroy();
			},
		};
	}
	private cloudGroup: GPUBindGroup | null = null;
	private cloudTex: GPUTexture | null = null;
	/** 昼・夜の絵と、今の雲の組 */
	private get today(): GPUBindGroup | null {
		return (this.today_ ??= this.photos && this.cloudTex && this.skinGroup([this.photos[0], this.photos[1], this.cloudTex]));
	}
	private today_: GPUBindGroup | null = null;
	/** 頁と一緒に置いた絵を読み、縮めた写しも作る */
	private async picture(url: string): Promise<GPUTexture> {
		const im = await createImageBitmap(await keptPicture(asset(url))),
			tex = this.texture("rgba8unorm", im.width, im.height),
			enc = this.device.createCommandEncoder();
		this.device.queue.copyExternalImageToTexture({ source: im }, { texture: tex }, [im.width, im.height]);
		im.close();
		this.shrink(enc, tex);
		this.device.queue.submit([enc.finish()]);
		return tex;
	}
	private photos: GPUTexture[] | null = null;
	private refined = false;
	/** 地球の昼・夜・雲を、細かい絵に替える（1 度だけ）。1 枚ずつ読み、揃ってから一緒に替える。読めなければ今の絵のまま */
	async refine(): Promise<void> {
		const old = this.photos;
		if (this.refined || !old) return;
		this.refined = true;
		const t: GPUTexture[] = [],
			kept = this.cloudTex && old[2]; // 今の雲が在れば、決まった雲の絵は粗いままでよい
		try {
			for (const url of EARTH_FINE.slice(0, kept ? 2 : 3)) t.push(await this.picture(url));
		} catch (e) {
			for (const x of t) x.destroy();
			console.warn(e);
			return;
		}
		if (kept) t.push(kept);
		this.photos = t;
		this.today_ = null;
		this.skins.set(PHOTOS.join(), this.skinGroup(t));
		this.lamps(t[1], t[0]);
		for (const x of old) if (x !== kept) x.destroy();
		this.changed();
	}
	/** 絵（1〜3 枚）の組。初めて使う時に読み始め、届くまでは色だけの球（null） */
	private skin(urls: string[]): GPUBindGroup | null {
		const key = urls.join(),
			got = this.skins.get(key);
		if (got !== undefined) return got;
		this.skins.set(key, null);
		this.reading++;
		void Promise.all(urls.map((u) => this.picture(u)))
			.finally(() => {
				this.reading--;
			})
			.then(
				(t) => {
					this.skins.set(key, this.skinGroup(t));
					if (urls === PHOTOS) {
						this.photos = t;
						this.lamps(t[1], t[0]);
					}
					this.changed();
				},
				(e) => console.warn(e),
			);
		return null;
	}
	private reading = 0;
	/** この空に要る絵が全部届いているか（まだなら読み始める） */
	settled(sky: Sky): boolean {
		for (const b of sky.balls) {
			this.skinOf(b);
			if (b.body.ring) this.skin([RING_PICTURE]);
		}
		return this.reading === 0;
	}
	private plain: GPUBindGroup | null = null;
	private skinGroup(t: GPUTexture[]): GPUBindGroup {
		return this.device.createBindGroup({
			layout: this.skyLayout,
			entries: [
				{ binding: 0, resource: this.smooth },
				...[0, 1, 2].map((i) => ({ binding: i + 1, resource: (t[i] ?? this.blank).createView() })),
			],
		});
	}
	/** 天体の球と環・恒星と光の点・軌道。空の前に球、空の後に残り */
	private drawSpace(p: GPURenderPassEncoder, eye: Eye, sky: Sky, n: Samples, air: number): () => void {
		const { pipes, stars, count } = this.space!,
			set = pipes[n],
			{ device } = this,
			balls = sky.balls,
			B = 24,
			data = new Float32Array(balls.length * 2 * B + sky.orbits.length * 8 + Math.ceil((sky.dots.length * DOT_STRIDE) / 4));
		// 雲は、薄れて消えてから、今の雲になって現れる
		const today = air > 0.5 && this.today;
		const skins = balls.map((b) => (today && b.body.id === "earth" && this.skinOf(b) ? today : this.skinOf(b)));
		balls.forEach((b, i) => {
			const c = sub(b.at, eye.pos),
				[x, y, z] = b.axes,
				kind = b.body.id === "sun" ? 1 : b.body.id === "earth" && skins[i] ? (today ? 3 : 2) : 0,
				tone = skins[i] ? [kind > 1 ? Math.abs(1 - 2 * (today || air <= 0.5 ? air : 0)) : 1, 1, 1] : b.body.color;
			data.set([...c, b.body.a * b.swell, ...x, b.body.f, ...y, +b.even, ...z, 0, ...b.sun, kind, ...tone, b.alpha], i * B);
			if (b.body.ring)
				data.set(
					[...c, b.body.a, ...x, 0, ...y, +b.even, ...z, 0, ...b.sun, 0, b.body.ring.inner, b.body.ring.outer, 0, 0],
					(balls.length + i) * B,
				);
		});
		const lines = balls.length * 2 * B,
			dots = lines + sky.orbits.length * 8,
			dv = new DataView(data.buffer, dots * 4);
		sky.orbits.forEach((o, i) => data.set([...sub(o.at, eye.pos), 0, ...o.color], lines + i * 8));
		sky.dots.forEach((d: Dot, i) => writeDot(dv, i, d));
		if (!this.balls || this.balls.size < data.byteLength) {
			this.balls?.destroy();
			this.balls = device.createBuffer({
				size: Math.max(data.byteLength * 2, 4096),
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
			});
		}
		device.queue.writeBuffer(this.balls, 0, data);
		const buf = this.balls;
		if (balls.length) {
			p.setPipeline(set.ball);
			p.setVertexBuffer(0, buf);
			balls.forEach((_, i) => {
				p.setBindGroup(1, skins[i] ?? (this.plain ??= this.skinGroup([])));
				p.draw(BALL_CELLS[0] * BALL_CELLS[1] * 6, 1, 0, i);
			});
		}
		return () => {
			if (this.figures && sky.stars > 0) {
				p.setPipeline(set.figure);
				p.setVertexBuffer(0, this.figures);
				p.draw(this.figures.size / 12);
			}
			p.setPipeline(set.orbit);
			p.setVertexBuffer(1, buf, lines * 4);
			sky.orbits.forEach((o, i) => {
				let b = this.lines.get(o.line.id);
				if (b?.line !== o.line) {
					b?.buffer.destroy();
					this.lines.set(o.line.id, (b = { line: o.line, buffer: this.buffer(o.line.points, GPUBufferUsage.VERTEX) }));
				}
				p.setVertexBuffer(0, b!.buffer);
				p.draw(o.line.points.length / 3, 1, 0, i);
			});
			p.setPipeline(set.dot);
			if (sky.stars > 0) {
				p.setVertexBuffer(0, stars);
				p.draw(4, count);
			}
			if (sky.dots.length) {
				p.setVertexBuffer(0, buf, dots * 4);
				p.draw(4, sky.dots.length);
			}
			const ringed = balls.findIndex((b) => b.body.ring),
				ring = ringed >= 0 ? this.skin([RING_PICTURE]) : null;
			if (ring) {
				p.setPipeline(set.ring);
				p.setVertexBuffer(0, buf);
				p.setBindGroup(1, ring);
				p.draw(4, 1, 0, balls.length + ringed);
			}
		};
	}
	private skinOf(b: Ball): GPUBindGroup | null {
		return b.body.id === "earth" ? this.skin(PHOTOS) : b.body.picture ? this.skin([b.body.picture]) : null;
	}
	private kindBuffer: GPUBuffer;
	private theme: Theme | null = null;
	private contour = false;
	private shown: boolean[] = ROADS.map(() => true);
	/** 配色テーマ（null＝標準）と、線の入り切り */
	dress(theme: Theme | null, shown: Shown): void {
		this.theme = theme;
		this.contour = shown.contour;
		this.shown = roadShown(shown);
		ROADS.forEach((_, i) => {
			for (const edge of [0, 1]) {
				const c = lineColor(theme, i, !!edge);
				this.device.queue.writeBuffer(this.kindBuffer, (i * 2 + edge) * 256 + 16, new Float32Array(c ? [...c, 1] : [0, 0, 0, 0]));
			}
		});
	}
	addGround(center: V3, g: Ground): GroundMesh {
		const { device } = this,
			vertices = this.buffer(g.vertices, GPUBufferUsage.VERTEX);
		const enc = device.createCommandEncoder();
		const tex = this.texture("rgba8unorm", TEX),
			slope = this.texture("rg16float", g.slope.size);
		const paved = g.picture.length > 1;
		g.picture.forEach((source, i) => {
			const mipLevel = i < 2 ? i : LITE.pave.bare;
			device.queue.copyExternalImageToTexture({ source }, { texture: tex, mipLevel }, [source.width, source.height]);
			source.close();
		});
		const photo = g.photo ? this.texture("rgba8unorm", TEX) : null;
		if (photo) {
			device.queue.copyExternalImageToTexture({ source: g.photo! }, { texture: photo, premultipliedAlpha: true }, [TEX, TEX]);
			g.photo!.close();
			this.shrink(enc, photo);
		}
		const over = g.over ? this.texture("rgba8unorm", TEX) : null;
		if (over) {
			device.queue.copyExternalImageToTexture({ source: g.over! }, { texture: over, premultipliedAlpha: true }, [TEX, TEX]);
			g.over!.close();
			this.shrink(enc, over);
		}
		device.queue.writeTexture({ texture: slope }, g.slope.data as BufferSource, { bytesPerRow: g.slope.size * 4 }, [
			g.slope.size,
			g.slope.size,
		]);
		if (paved) this.shrink(enc, tex, 2, LITE.pave.bare);
		this.shrink(enc, tex, paved ? LITE.pave.bare + 1 : 1);
		this.shrink(enc, slope);
		device.queue.submit([enc.finish()]);
		const lines = g.lines && {
			buffer: this.buffer(g.lines.segments, GPUBufferUsage.VERTEX),
			ranges: g.lines.ranges,
			bores: g.lines.bores,
		};
		const bind = (data: GPUTexture) =>
			device.createBindGroup({
				layout: this.picLayout,
				entries: [
					{ binding: 0, resource: tex.createView() },
					{ binding: 1, resource: this.smooth },
					{ binding: 2, resource: slope.createView() },
					{ binding: 3, resource: (photo ?? this.clear).createView() },
					{ binding: 4, resource: data.createView() },
				],
			});
		const { clear } = this;
		return {
			center,
			vertices,
			group: bind(over ?? this.clear),
			lines,
			plain() {
				if (over) this.group = bind(clear);
			},
			bytes: vertices.size + (lines?.buffer.size ?? 0) + ((TEX * TEX * (1 + +!!photo + +!!over) + g.slope.size ** 2) * 4 * 4) / 3,
			destroy() {
				vertices.destroy();
				lines?.buffer.destroy();
				tex.destroy();
				photo?.destroy();
				over?.destroy();
				slope.destroy();
			},
		};
	}
	addBuildings(center: V3, b: Buildings): BuildingMesh {
		const vertices = this.buffer(b.vertices, GPUBufferUsage.VERTEX),
			indices = this.buffer(b.indices, GPUBufferUsage.INDEX);
		return {
			center,
			vertices,
			indices,
			count: b.indices.length,
			chunks: b.chunks,
			steps: b.steps,
			born: performance.now(),
			bytes: vertices.size + indices.size,
			destroy() {
				vertices.destroy();
				indices.destroy();
			},
		};
	}
	/** 建物の細かい形を描く支度（1 度だけ） */
	openModels(): Promise<void> {
		return this.makeModels();
	}
	addModel(center: V3, m: Model): ModelMesh {
		if (m.parts.some((p) => p.thin)) this.sew();
		const vertices = this.buffer(m.vertices, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST),
			indices = this.buffer(m.indices, GPUBufferUsage.INDEX),
			enc = this.device.createCommandEncoder();
		const pics = m.images.map((im) => {
			const t = this.texture("rgba8unorm", im.width, im.height);
			this.device.queue.copyExternalImageToTexture({ source: im }, { texture: t }, [im.width, im.height]);
			this.shrink(enc, t);
			return t;
		});
		this.device.queue.submit([enc.finish()]);
		const group = (t: GPUTexture) =>
			this.device.createBindGroup({
				layout: this.modelLayout,
				entries: [
					{ binding: 0, resource: t.createView() },
					{ binding: 1, resource: this.repeat },
				],
			});
		const bytes = vertices.size + indices.size + pics.reduce((s, t) => s + (t.width * t.height * 16) / 3, 0);
		if (!m.keep) for (const im of m.images) im.close();
		return {
			bent: 0,
			center,
			vertices,
			indices,
			parts: m.parts.map((p) => ({ first: p.first, count: p.count, thin: !!p.thin, group: group(pics[p.image] ?? this.white) })),
			bytes,
			destroy() {
				vertices.destroy();
				indices.destroy();
				for (const t of pics) t.destroy();
			},
		};
	}
	/** 頂点を入れ替える（数は同じ） */
	bend(m: ModelMesh, v: Float32Array): void {
		m.bent++;
		this.device.queue.writeBuffer(m.vertices, 0, v as BufferSource);
	}
	addPoints(center: V3, data: ArrayBuffer, count: number, gap: number): PointMesh {
		this.makePoints();
		const points = this.buffer(data, GPUBufferUsage.VERTEX);
		return {
			center,
			points,
			count,
			gap,
			bytes: points.size,
			destroy() {
				points.destroy();
			},
		};
	}
	addProps(center: V3, q: Props): PropMesh {
		const items = this.buffer(q.items, GPUBufferUsage.VERTEX),
			wires = q.wires && this.buffer(q.wires, GPUBufferUsage.VERTEX);
		return {
			center,
			items,
			wires,
			ranges: q.ranges,
			plots: q.plots,
			born: performance.now(),
			bytes: items.size + (wires?.size ?? 0),
			destroy() {
				items.destroy();
				wires?.destroy();
			},
		};
	}

	private writeFrame(eye: Eye, s: Scene, /** 影の縁：0＝1 点・1＝なめらかに・2＝太陽の大きさの分だけやわらかく */ edge: number): void {
		const { right: r, up: u, fwd: f, pos } = eye,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h,
			near = (this.near = clamp(s.clearance * 0.2, 0.5, 1e5));
		const [lon, lat, alt] = toLonLat(pos),
			top = frameAt(lon, lat),
			h = Math.max(alt, 2);
		// 建物の光は、太陽が出ていれば太陽から（影と合う）・無ければ北西の上から（地面の陰影と同じ向き）
		const g = toLonLat(along(pos, f, eye.dist)),
			k = frameAt(g[0], g[1]),
			still = unit(along(along([k.u[0] * 0.8, k.u[1] * 0.8, k.u[2] * 0.8], k.n, 0.45), k.e, -0.55)),
			turn = smoothstep(0, 0.15, s.shade),
			sun = turn > 0 ? unit(along([still[0] * (1 - turn), still[1] * (1 - turn), still[2] * (1 - turn)], s.light, turn)) : still,
			w = this.sun.range;
		const horizon = Math.sqrt(2 * 6371000 * h + h * h),
			spread = eye.flat?.t ?? 0,
			foggy = s.bare ? 0 : (1 - spread) * 0.85 * (1 - smoothstep(2e5, 2e6, alt));
		this.device.queue.writeBuffer(
			this.frame,
			0,
			new Float32Array([
				sx * r[0],
				sy * u[0],
				0,
				f[0],
				sx * r[1],
				sy * u[1],
				0,
				f[1],
				sx * r[2],
				sy * u[2],
				0,
				f[2],
				0,
				0,
				near,
				0,
				...r,
				1 / sx,
				...u,
				1 / sy,
				...f,
				horizon,
				...top.u,
				h,
				...sun,
				s.stand,
				...(this.theme ? rgb01(this.theme.building) : TONE),
				foggy,
				Math.log2(metersPerPixel(s.bare ? wholeZoom(A) : 0) * eye.focal),
				eye.focal,
				s.green,
				s.lamps,
				...s.grow,
				s.satellite,
				...s.light,
				s.sunlit,
				...pos,
				+s.bare,
				s.sky?.stars ?? 0,
				s.bare ? 0 : (1 - spread) * (1 - smoothstep(5e8, 5e9, alt)),
				s.photo,
				s.night,
				...[0, 1, 2].flatMap((c) => (s.sky ? [s.sky.turn[0][c], s.sky.turn[1][c], s.sky.turn[2][c], 0] : [0, 0, 0, 0])),
				s.clouds,
				1 / eye.focal,
				+s.over,
				s.graticule,
				(eye.flat?.lon ?? 0) * D2R,
				chartY(eye.flat?.lat ?? 0),
				eye.dist,
				spread,
				...(w
					? [...sunRows(w, pos), s.shade, (2 * w.near.r[0]) / this.sun.size, w.far ? (2 * w.far.r[0]) / this.sun.size : 0, edge]
					: new Array<number>(20).fill(0)),
				...skinOf(s.bare ? null : this.theme, this.contour).slice(0, 27),
				s.windows,
				...this.ridgeRows(pos, s.ridge),
				+(s.ahead && this.depthFormat !== "depth24plus-stencil8"),
				s.windowsLit,
				+!(s.lite || s.small),
				s.lite ? LITE.slim : 0,
			]),
		);
	}
	setRidge(r: Ridge | null): void {
		this.ridge = r;
		if (!r?.any) return;
		const n = RIDGE.size;
		if (!this.ridgeMap)
			this.useRidge(
				(this.ridgeMap = this.device.createTexture({
					size: [n, n, 2],
					format: "rg16float",
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
				})),
			);
		this.device.queue.writeTexture({ texture: this.ridgeMap }, r.data, { bytesPerRow: n * 4, rowsPerImage: n }, [n, n, 2]);
	}
	private ridgeRows(eye: V3, on: number): number[] {
		const { ridge: r } = this;
		if (!r?.any || !on) return new Array<number>(16).fill(0);
		const d = sub(eye, ecef(r.lon, r.lat)),
			row = (a: V3, k: number): number[] => [a[0] * k, a[1] * k, a[2] * k, dot(d, a) * k];
		return [...row(r.x, 1 / r.half), ...row(r.y, 1 / r.half), ...row(r.u, 1), on, 1 / RIDGE.step, r.half, r.fall * RIDGE.soft];
	}
	/** 影の絵の範囲を決める。影が無ければ null */
	private aimSun(eye: Eye, s: Scene): void {
		const { sun, device } = this;
		if (!(s.shade > 0) || (!s.buildings.length && !s.props.length && !s.models.some((m) => !m.flat))) {
			sun.range = null;
			this.stale = false;
			return;
		}
		const size = s.small || s.lite ? SHADOW.small : s.rich ? SHADOW.fine : SHADOW.size;
		if (sun.map && sun.size !== size) {
			sun.map.destroy();
			sun.map = sun.range = null;
			sun.drawn = [null, null];
		}
		if (!sun.map) {
			sun.size = size;
			const map = (sun.map = device.createTexture({
				size: [sun.size, sun.size, 2],
				format: "depth32float",
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
			}));
			sun.views = [0, 1].map((baseArrayLayer) => map.createView({ dimension: "2d", baseArrayLayer, arrayLayerCount: 1 }));
			this.useSun(map);
		}
		sun.range = sunWindow(eye, s.light, sun.range, sun.size, s.lite ? LITE.spare : undefined);
	}
	/** 影の絵を描く。手前と遠くを別々に見て、範囲も中の物も前と同じなら何もしない（画面から外れただけの物は、影を残す）。物だけが変わったら（届いた・伸びている）、少し間を置いてまとめて描く */
	private castSun(enc: GPUCommandEncoder, eye: Eye, s: Scene, off: Float32Array): void {
		const { sun } = this,
			w = sun.range;
		if (!w) return;
		this.stale = false;
		const first = s.ground.length,
			props = first + s.buildings.length,
			tail = props + s.props.length,
			tall = s.reach + BUILDINGS.highest / 3,
			grown = (i: number): number => off[i * 8 + 7];
		[w.near, w.far].forEach((a, k) => {
			if (!a) return;
			const stand = 0.8 * Math.abs(s.stand), // 寝ている棟は影を落とさない
				least = s.lite ? (LITE.cast * 2 * a.r[0]) / sun.size : 0,
				old = sun.drawn[k],
				now = new Map<unknown, unknown>([
					["stand", Math.abs(s.stand)],
					["tree", s.grow[0]],
					["pylon", s.grow[1]],
					["lite", s.lite],
				]);
			const buildings = s.buildings.flatMap((b, i) => (inPatch(w, a, b.center, tall) ? [{ b, i }] : [])),
				planted = s.props.flatMap((d, i) => (inPatch(w, a, d.center, tall) ? [{ d, i }] : []));
			for (const { b, i } of buildings) now.set(b, grown(first + i) + (s.holes.get(b)?.length ?? 0) * 2);
			for (const { d, i } of planted) now.set(d, grown(props + i));
			for (const m of s.models)
				if (!m.flat)
					now.set(m.mesh, (m.center ? [...m.center, ...(m.turn ?? [])].reduce((a, v) => a + v, 1) : 1) + m.mesh.bent * Math.PI);
			if (old?.patch === a) {
				if ([...now].every(([t, v]) => old.what.get(t) === v)) return;
				if (s.now - old.at < (s.lite ? LITE.every : SHADOW.every)) {
					this.stale = true;
					return;
				}
			}
			sun.drawn[k] = { patch: a, what: now, at: performance.now() };
			const p = enc.beginRenderPass({
				colorAttachments: [],
				depthStencilAttachment: { view: sun.views[k], depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
			});
			p.setBindGroup(0, sun.group);
			p.setBindGroup(1, this.kinds, [k * 512]); // 道の種類の番号を、そのまま 0・1 として使う
			p.setPipeline(sun.casts.building);
			p.setVertexBuffer(1, this.offsets);
			for (const { b, i } of buildings) {
				const out: [number, number][] = [...(s.holes.get(b) ?? []), [b.count, 0]],
					c = b.chunks;
				for (let q = 0; q < c.length; q += CHUNK)
					if (!inPatch(w, a, [b.center[0] + c[q + 2], b.center[1] + c[q + 3], b.center[2] + c[q + 4]], c[q + 5]))
						out.push([c[q], c[q + 1]]);
					else if (least || stand) {
						const n = enough(b, q, Math.max(stand, least && Math.max(least, apparent(eye, b, q))));
						out.push([c[q] + n, c[q + 1] - n]);
					} // 範囲の外の升と、影の絵で潰れる棟と、画面に描かない棟は描かない
				p.setVertexBuffer(0, b.vertices);
				p.setIndexBuffer(b.indices, "uint32");
				let from = 0;
				for (const [at, n] of out.sort((x, y) => x[0] - y[0])) {
					if (at > from) p.drawIndexed(at - from, 1, from, 0, first + i);
					from = Math.max(from, at + n);
				}
			}
			if (s.models.length && this.castModel) {
				p.setPipeline(this.castModel);
				s.models.forEach(({ mesh: m, flat }, i) => {
					if (flat) return;
					p.setVertexBuffer(0, m.vertices);
					p.setIndexBuffer(m.indices, "uint32");
					for (const q of m.parts) p.drawIndexed(q.count, 1, q.first, 0, tail + i);
				});
			}
			p.setPipeline(sun.casts.prop);
			p.setVertexBuffer(0, this.model);
			for (const { d, i } of planted) {
				p.setVertexBuffer(1, this.offsets, (props + i) * 32, 32);
				p.setVertexBuffer(2, d.items);
				if (s.lite && k && !d.wires) continue;
				d.ranges.forEach(([at, count], m) => {
					const [v, n] = this.modelRanges[s.lite && m < TOWER ? MODELS + m : m];
					if (count) p.draw(n, count, v, at);
				});
			} // 低スペック：木の影は手前だけ
			p.end();
		});
	}
	/** 描く物の並びごとに、目からの差・濃さ・上向き（模型は向き）・伸びを GPU へ */
	private place(eye: Eye, s: Scene): Float32Array {
		const { device } = this,
			all: Drawable[] = [
				...s.ground.map((g) => g.mesh),
				...s.buildings,
				...s.props,
				...s.models.map((m) => m.mesh),
				...s.specks.map((k) => k.mesh),
			],
			dots = all.length - s.specks.length,
			tail = dots - s.models.length,
			off = new Float32Array(all.length * 8);
		all.forEach((d, i) => {
			if (i >= dots) {
				const k = s.specks[i - dots];
				off.set([...sub(k.center, eye.pos), k.mesh.gap], i * 8);
				return;
			}
			const m = i >= tail ? s.models[i - tail] : null;
			off.set(sub(m?.center ?? d.center, eye.pos), i * 8);
			if (m) {
				off[i * 8 + 3] = +m.chosen;
				off.set(m.turn ?? [0, 0, 0, 1], i * 8 + 4);
				return;
			}
			off[i * 8 + 3] = s.ground[i] ? s.ground[i].fade + (s.ground[i].copy ? 4 : 0) : 1;
			off.set(unit(d.center), i * 8 + 4);
			off[i * 8 + 7] = "born" in d ? smoothstep(0, GROW_MS, s.now - (d as Standing).born) : 1;
		});
		if (this.offsets.size < off.byteLength) {
			this.offsets.destroy();
			this.offsets = device.createBuffer({ size: off.byteLength * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		}
		device.queue.writeBuffer(this.offsets, 0, off);
		return off;
	}
	/** 真上から見た、建物と置いた立体の高さ（m・中心 o を通り u に垂直な面から）。何も無い升は NaN。size × size・行 0 が北。half＝中心から端まで（m） */
	async tops(eye: Eye, s: Scene, o: V3, { e, n, u }: { e: V3; n: V3; u: V3 }, half: number, size: number): Promise<Float32Array> {
		const { device, sun } = this,
			deep = 12000,
			patch: Patch = { c: o, r: [half, half] },
			w: SunWindow = { x: e, y: n, z: u, near: patch, far: null, o, deep, up: u },
			was = sun.range;
		sun.range = w;
		this.writeFrame(eye, { ...s, stand: 0 }, 0);
		sun.range = was;
		this.place(eye, s);
		const tex = device.createTexture({
				size: [size, size],
				format: "depth32float",
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			}),
			row = Math.ceil((size * 4) / 256) * 256,
			buf = device.createBuffer({ size: row * size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
		const enc = device.createCommandEncoder(),
			p = enc.beginRenderPass({
				colorAttachments: [],
				depthStencilAttachment: { view: tex.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
			});
		p.setBindGroup(0, sun.group);
		p.setBindGroup(1, this.kinds, [0]);
		p.setPipeline(sun.casts.building);
		p.setVertexBuffer(1, this.offsets);
		const first = s.ground.length,
			tail = first + s.buildings.length + s.props.length;
		s.buildings.forEach((b, i) => {
			p.setVertexBuffer(0, b.vertices);
			p.setIndexBuffer(b.indices, "uint32");
			let from = 0;
			for (const [at, k] of [...(s.holes.get(b) ?? []), [b.count, 0] as [number, number]].sort((x, y) => x[0] - y[0])) {
				if (at > from) p.drawIndexed(at - from, 1, from, 0, first + i);
				from = Math.max(from, at + k);
			}
		});
		if (s.models.length && this.castModel) {
			p.setPipeline(this.castModel);
			s.models.forEach(({ mesh: m, flat }, i) => {
				if (flat) return;
				p.setVertexBuffer(0, m.vertices);
				p.setIndexBuffer(m.indices, "uint32");
				for (const q of m.parts) p.drawIndexed(q.count, 1, q.first, 0, tail + i);
			});
		}
		p.end();
		enc.copyTextureToBuffer({ texture: tex, aspect: "depth-only" }, { buffer: buf, bytesPerRow: row }, [size, size]);
		device.queue.submit([enc.finish()]);
		try {
			await buf.mapAsync(GPUMapMode.READ);
			const src = new Float32Array(buf.getMappedRange()),
				out = new Float32Array(size * size);
			for (let y = 0; y < size; y++)
				for (let x = 0; x < size; x++) {
					const z = src[(y * row) / 4 + x];
					out[y * size + x] = z >= 1 ? NaN : (0.5 - z) * 2 * deep;
				}
			return out;
		} finally {
			buf.destroy();
			tex.destroy();
		}
	}
	/** 切り抜く描き方を組み始める。組み終えていれば true */
	openCut(): boolean {
		this.makeCut();
		return !!this.cutPipes;
	}
	/** 1 コマ描く。into＝渡せばその絵へ（無ければ画面へ） */
	render(eye: Eye, s: Scene, w: number, h: number, n: Samples, into?: GPUTexture): void {
		const { device } = this,
			out = into ?? this.ctx?.getCurrentTexture();
		if (!out) return;
		if (this.targets?.w !== w || this.targets.h !== h || this.targets.n !== n) {
			this.targets?.color?.destroy();
			this.targets?.depth.destroy();
			const t = (format: GPUTextureFormat, more = 0) =>
				device.createTexture({ size: [w, h], format, sampleCount: n, usage: GPUTextureUsage.RENDER_ATTACHMENT | more });
			// 滑らかにする前の色は、描き終えたら捨てる＝タイル型の GPU（Apple・スマホ）では、メモリを取らずに済む（Chrome 146 から）
			const passing = GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0;
			this.targets = {
				w,
				h,
				n,
				color: n > 1 ? t(this.format, passing) : null,
				depth: t(this.depthFormat, GPUTextureUsage.TEXTURE_BINDING),
			};
		}
		this.load = 0;
		this.aimSun(eye, s);
		this.writeFrame(eye, s, this.sun.size === SHADOW.fine ? 2 : +(n > 1));
		if (s.cut) device.queue.writeBuffer(this.cutter, 0, s.cut.pack(eye.pos, 1 / eye.focal));
		const off = this.place(eye, s);
		const ground = s.ground.map((g) => g.mesh),
			all: Drawable[] = [...ground, ...s.buildings, ...s.props, ...s.models.map((m) => m.mesh), ...s.specks.map((k) => k.mesh)],
			dots = all.length - s.specks.length,
			tail = dots - s.models.length;
		const { color } = this.targets,
			cut = s.cut ? this.cutPipes : null,
			pipes = cut && s.cut!.ground ? cut[n] : this.pipes[n],
			last = out.createView(),
			night = s.sunlit * (1 - smoothstep(-0.139, 0.035, dot(eye.ground, s.light))),
			finish = s.finish?.wanted(night) ? s.finish : null; // 太陽の高さ +2 度〜−8 度（sin）
		if (finish ? this.mid?.width !== w || this.mid.height !== h : this.mid) {
			this.mid?.destroy();
			this.mid = finish
				? device.createTexture({
						size: [w, h],
						format: this.format,
						usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
					})
				: null;
		}
		const view = finish ? this.mid!.createView() : last;
		let enc = device.createCommandEncoder();
		this.castSun(enc, eye, s, off);
		s.veil?.prepare(enc, eye, w, h, this.near);
		const p = enc.beginRenderPass({
			colorAttachments: [
				color
					? { view: color.createView(), resolveTarget: view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "discard" }
					: { view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" },
			],
			depthStencilAttachment: {
				view: this.targets.depth.createView(),
				depthClearValue: 0,
				depthLoadOp: "clear",
				depthStoreOp: s.keep || s.veil?.over || finish?.deep ? "store" : "discard",
				stencilClearValue: 0,
				stencilLoadOp: "clear",
				stencilStoreOp: "discard",
			},
		});
		p.setBindGroup(0, this.frameGroup);
		p.setVertexBuffer(1, this.offsets);
		const worn = this.gowns?.fit(s.models, n, this.offsets, tail);
		p.setPipeline(pipes.building);
		const outside = unseen(eye, s.lite, Math.max(0, -0.8 * s.stand)),
			inside = seen(eye, s.lite);
		s.buildings.forEach((b, i) => {
			p.setVertexBuffer(0, b.vertices);
			p.setIndexBuffer(b.indices, "uint32");
			const at = ground.length + i,
				c = s.chosen,
				holes = [...(s.holes.get(b) ?? []), ...outside(b)],
				own = c?.mesh === b && !s.holes.get(b)?.some(([first, n]) => c.first >= first && c.first < first + n) ? c : null;
			let from = 0;
			for (const [first, n] of [...holes, ...(own ? [[own.first, own.count]] : []), [b.count, 0]].sort((x, y) => x[0] - y[0])) {
				if (first > from) {
					p.drawIndexed(first - from, 1, from, 0, at);
					this.load += first - from;
				}
				from = Math.max(from, first + n);
			}
			if (own) {
				p.setPipeline(pipes.chosen);
				p.drawIndexed(own.count, 1, own.first, 0, at);
				p.setPipeline(pipes.building);
			}
		});
		if (s.models.length && this.modelPipes) {
			p.setPipeline(cut && s.cut!.models ? cut[n].model : this.modelPipes[n]);
			s.models.forEach(({ mesh: m }, i) => {
				if (worn?.dyed(i)) return;
				p.setVertexBuffer(0, m.vertices);
				p.setIndexBuffer(m.indices, "uint32");
				for (const q of m.parts) {
					if (q.thin) continue;
					p.setBindGroup(1, q.group);
					p.drawIndexed(q.count, 1, q.first, 0, tail + i);
				}
			});
			worn?.solid(p);
			p.setVertexBuffer(1, this.offsets);
		}
		if (s.specks.length && this.pointPipes) {
			p.setPipeline(this.pointPipes[n]);
			s.specks.forEach(({ mesh: m }, i) => {
				p.setVertexBuffer(0, m.points);
				p.setVertexBuffer(1, this.offsets, (dots + i) * 32, 32);
				p.draw(4, m.count);
			});
		}
		p.setPipeline(pipes.prop);
		const props = ground.length + s.buildings.length;
		p.setVertexBuffer(0, this.model);
		s.props.forEach((d, i) => {
			const draws = inside(d);
			if (!draws.length) return;
			p.setVertexBuffer(1, this.offsets, (props + i) * 32, 32);
			p.setVertexBuffer(2, d.items);
			for (const [m, first, count] of draws) {
				const [v, n] = this.modelRanges[m];
				p.draw(n, count, v, first);
				this.load += n * count;
			}
		});
		p.setPipeline(pipes.ground);
		p.setVertexBuffer(1, this.offsets);
		const cover = (i: number): void => {
			const [grid, count] = this.grids[+!!s.ground[i].coarse];
			p.setIndexBuffer(grid, "uint16");
			p.drawIndexed(count, 1, 0, 0, i);
			this.load += count;
		};
		let melting = false;
		ground.forEach((g, i) => {
			const m = s.ground[i].fade !== 1 || !!eye.flat;
			if (m !== melting) {
				p.setPipeline(m ? pipes.melt : pipes.ground);
				melting = m;
			}
			p.setStencilReference(s.ground[i].rank);
			p.setBindGroup(1, g.group);
			p.setVertexBuffer(0, g.vertices);
			cover(i);
		});
		// 地中のトンネル：地上の道の下に。下敷きのタイルの分は、上のタイルの線と重なるので描かない
		const lined = (g: GroundMesh, i: number, [first, count]: [number, number]): void => {
			p.setStencilReference(s.ground[i].rank);
			p.setVertexBuffer(0, g.lines!.buffer);
			p.setVertexBuffer(1, this.offsets, i * 32, 32);
			p.draw(4, count, 0, first);
			this.load += 4 * count;
		};
		if (!s.lineless && (eye.flat || boreFade(-dot(eye.fwd, unit(eye.pos))))) {
			p.setPipeline(pipes.bore);
			ROADS.forEach((_, k) => {
				if (!this.shown[k]) return;
				p.setBindGroup(1, this.kinds, [k * 2 * 256]);
				ground.forEach((g, i) => {
					const b = g.lines?.bores[k];
					if (b?.[1] && !s.ground[i].back && s.ground[i].zooms[1] > TUNNEL.from) lined(g, i, b);
				});
			});
		}
		// 道：縁を全部敷いてから、種類の低い順に中を塗る（タイルを跨いでも重なりの順が同じ）
		p.setPipeline(pipes.road);
		if (!s.lineless)
			for (const edge of [1, 0])
				ROADS.forEach((road, k) => {
					if ((edge && !road.casing) || !this.shown[k]) return;
					p.setBindGroup(1, this.kinds, [(k * 2 + edge) * 256]);
					ground.forEach((g, i) => {
						const [first, count] = g.lines?.ranges[k] ?? [0, 0],
							[far, near] = s.ground[i].zooms;
						if (s.lite && !eye.flat && len(sub(g.center, eye.pos)) - s.ground[i].r > 2.3 * eye.dist) return; // 線が薄れて消えた所（shaders.ts の ROAD）
						if (!count || near <= (edge ? road.casing!.from : road.from - (road.soft ?? 1)) || far >= (road.to ?? 99) + 1)
							return; // 太さが 0 になる所（ROAD の vs と同じ条件）は、頂点の仕事ごと省く
						lined(g, i, [first, count]);
					});
				});
		// 影：地面と道の上に 1 度だけ重ねる
		const sun = this.sun.range,
			crests = s.ridge > 0 && !!this.ridge?.any;
		if (sun || crests) {
			p.setPipeline(pipes.shadow);
			p.setVertexBuffer(1, this.offsets);
			ground.forEach((g, i) => {
				if (!crests && !inPatch(sun!, sun!.far ?? sun!.near, g.center, s.ground[i].r)) return;
				p.setStencilReference(s.ground[i].rank);
				p.setVertexBuffer(0, g.vertices);
				cover(i);
			});
		}
		const beyond = s.sky && this.space ? this.drawSpace(p, eye, s.sky, n, s.air) : null;
		p.setPipeline(pipes.sky);
		p.draw(3);
		beyond?.();
		const veil = s.clouds > 0 && this.cloudPipes ? this.cloudGroup : null;
		if (veil) {
			p.setPipeline(this.cloudPipes![n]);
			p.setBindGroup(1, veil);
			p.draw(3);
		}
		if (s.graticule > 0) {
			p.setPipeline(pipes.graticule);
			p.draw(3);
		}
		// 電線は空の後（透ける線が空の上にも乗る）
		if (s.grow[2]) {
			p.setPipeline(pipes.wire);
			s.props.forEach((d, i) => {
				if (!d.wires) return;
				p.setVertexBuffer(0, d.wires);
				p.setVertexBuffer(1, this.offsets, (props + i) * 32, 32);
				p.draw(4, d.wires.size / WIRE_STRIDE);
			});
		}
		worn?.clear(p, (m) => dot(eye.fwd, sub(m.center ?? m.mesh.center, eye.pos))); // 透ける模型：遠い物から
		worn?.rims(p);
		s.veil?.draw(p, n);
		p.end();
		if (s.veil?.apart) {
			device.queue.submit([enc.finish()]);
			enc = device.createCommandEncoder();
		}
		s.veil?.over?.(enc, view, this.targets.depth, eye, w, h, this.near, n);
		finish?.run(enc, view, last, w, h, night, {
			depth: this.targets.depth,
			near: this.near,
			n,
			sunk: s.ahead && this.depthFormat !== "depth24plus-stencil8",
		});
		device.queue.submit([enc.finish()]);
	}
	/** 直前のコマ（Scene.keep で描いた物）の奥行きと比べる。asks＝画面の点 0〜1 の x, y・奥行きの限り・0。限りより手前に何か在れば 1 */
	async behind(asks: Float32Array<ArrayBuffer>): Promise<Uint32Array> {
		const { device } = this,
			count = asks.length / 4,
			size = count * 4;
		if (!this.targets) return new Uint32Array(count);
		const { depth, n } = this.targets;
		if (!this.sights) {
			const make = (code: string) =>
				device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code }) } });
			this.sights = { 1: make(SIGHT_TEST(1)), 4: make(SIGHT_TEST(4)) };
		}
		const pipe = this.sights[n],
			input = this.buffer(asks, GPUBufferUsage.STORAGE),
			near = this.buffer(new Float32Array([this.near, 0, 0, 0]), GPUBufferUsage.UNIFORM),
			out = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }),
			back = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
		const enc = device.createCommandEncoder(),
			p = enc.beginComputePass();
		p.setPipeline(pipe);
		p.setBindGroup(
			0,
			device.createBindGroup({
				layout: pipe.getBindGroupLayout(0),
				entries: [
					{ binding: 0, resource: depth.createView({ aspect: "depth-only" }) },
					{ binding: 1, resource: { buffer: input } },
					{ binding: 2, resource: { buffer: out } },
					{ binding: 3, resource: { buffer: near } },
				],
			}),
		);
		p.dispatchWorkgroups(Math.ceil(count / 64));
		p.end();
		enc.copyBufferToBuffer(out, 0, back, 0, size);
		device.queue.submit([enc.finish()]);
		try {
			await back.mapAsync(GPUMapMode.READ);
			return new Uint32Array(back.getMappedRange().slice(0));
		} finally {
			for (const b of [input, near, out, back]) b.destroy();
		}
	}
	/** 出した仕事を GPU が終えるまで */
	done(): Promise<unknown> {
		return this.device.queue.onSubmittedWorkDone();
	}
	/** 描いて、画素を読み戻す */
	async snapshot(eye: Eye, s: Scene, w: number, h: number): Promise<ImageData> {
		const { device } = this,
			tex = device.createTexture({
				size: [w, h],
				format: this.format,
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
		this.render(eye, s, w, h, 4, tex);
		const row = Math.ceil((w * 4) / 256) * 256,
			buf = device.createBuffer({ size: row * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
		const enc = device.createCommandEncoder();
		enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: row }, [w, h]);
		device.queue.submit([enc.finish()]);
		await buf.mapAsync(GPUMapMode.READ);
		const src = new Uint8Array(buf.getMappedRange()),
			im = new ImageData(w, h),
			swap = this.format.startsWith("bgra");
		for (let y = 0; y < h; y++) im.data.set(src.subarray(y * row, y * row + w * 4), y * w * 4);
		if (swap)
			for (let i = 0; i < im.data.length; i += 4) {
				const t = im.data[i];
				im.data[i] = im.data[i + 2];
				im.data[i + 2] = t;
			}
		buf.destroy();
		tex.destroy();
		return im;
	}
	destroy(): void {
		this.ctx?.unconfigure();
		this.device.destroy();
	}
}
/** 画面の 4 辺。内側が正 */
function edges(eye: Eye): V3[] {
	const tx = eye.w / 2 / eye.focal,
		ty = eye.h / 2 / eye.focal,
		{ fwd: f, right: r, up: u } = eye;
	return [along(r, f, tx), along([-r[0], -r[1], -r[2]], f, tx), along(u, f, ty), along([-u[0], -u[1], -u[2]], f, ty)].map(unit);
}
/** 升 q の中で、大きさが least m 以上の棟の三角形の数。段の間の棟は残す */
function enough(b: BuildingMesh, q: number, least: number): number {
	let k = STEPS.length;
	while (k && STEPS[k - 1] > least) k--;
	return k ? b.steps[(q / CHUNK) * STEPS.length + k - 1] : b.chunks[q + 1];
}
/** 低スペックモードで、この升に描く棟の大きさの下限（m） */
function apparent(eye: Eye, { center, chunks: c }: BuildingMesh, i: number): number {
	const o = sub(center, eye.pos);
	return (LITE.building * Math.max(Math.hypot(o[0] + c[i + 2], o[1] + c[i + 3], o[2] + c[i + 4]) - c[i + 5], 0)) / eye.focal;
}
/** 画面の外に在る升の三角形（続く升はつなぐ）。lite＝遠くて小さく見える棟も */
function unseen(eye: Eye, lite: boolean, least: number): (b: BuildingMesh) => [number, number][] {
	const planes = edges(eye);
	return (b) => {
		const { center, chunks: c } = b,
			o = sub(center, eye.pos),
			out: [number, number][] = [];
		for (let i = 0; i < c.length; i += CHUNK) {
			const x = o[0] + c[i + 2],
				y = o[1] + c[i + 3],
				z = o[2] + c[i + 4],
				off = planes.some((n) => n[0] * x + n[1] * y + n[2] * z < -c[i + 5]);
			if (!off && !lite && !least) continue;
			const n = off ? 0 : enough(b, i, Math.max(least, lite ? apparent(eye, b, i) : 0));
			if (n === c[i + 1]) continue;
			const last = out.at(-1);
			if (last && !n && last[0] + last[1] === c[i]) last[1] += c[i + 1];
			else out.push([c[i] + n, c[i + 1] - n]);
		}
		return out;
	};
}
/** 画面に入る升の木と鉄塔：[型, 始まり, 本数]（続く升はつなぐ）。lite＝遠くの木は粗い形にし、小さく見える所ほどまばらにする */
function seen(eye: Eye, lite: boolean): (d: PropMesh) => [number, number, number][] {
	const planes = edges(eye);
	return ({ center, plots: c }) => {
		const o = sub(center, eye.pos),
			out: [number, number, number][] = [];
		for (let i = 0; i < c.length; i += PLOT) {
			const x = o[0] + c[i + 2],
				y = o[1] + c[i + 3],
				z = o[2] + c[i + 4];
			if (planes.some((n) => n[0] * x + n[1] * y + n[2] * z < -c[i + 5])) continue;
			let m = c[i + 6],
				n = c[i + 1];
			if (lite && m < TOWER) {
				const px = (LITE.tree * eye.focal) / Math.max(Math.hypot(x, y, z), 1);
				if (px < LITE.fine) m += MODELS;
				n = Math.ceil(n * Math.min(1, Math.max(LITE.least, px / LITE.thin)));
			}
			const last = out.at(-1);
			if (last && last[0] === m && last[1] + last[2] === c[i]) last[2] += n;
			else out.push([m, c[i], n]);
		}
		return out;
	};
}
