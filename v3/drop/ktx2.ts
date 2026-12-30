// 模型と 3D のタイルの絵を開く。KTX2（Basis Universal）は、素の画素に解く。解く道具（wasm）は、KTX2 の絵を初めて開いた時にだけ読む。
import { LARGEST, openImages } from "../src/glb.ts";

const MARK = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb],
	RGBA = 13;
export const isKtx2 = (b: Uint8Array): boolean => MARK.every((v, i) => b[i] === v);
/** 使う口だけ */
interface File2 {
	isValid(): boolean;
	getWidth(): number;
	getHeight(): number;
	getLevels(): number;
	startTranscoding(): boolean;
	getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
	transcodeImage(
		to: Uint8Array,
		level: number,
		layer: number,
		face: number,
		format: number,
		alpha: number,
		a: number,
		b: number,
	): boolean;
	close(): void;
	delete(): void;
}
interface Basis {
	initializeBasis(): void;
	KTX2File: new (b: Uint8Array) => File2;
}
let ready: Promise<Basis> | null = null;
const basis = (): Promise<Basis> =>
	(ready ??= (async () => {
		const [{ default: script }, { default: wasm }] = await Promise.all([
				import("three/examples/jsm/libs/basis/basis_transcoder.js?url"),
				import("three/examples/jsm/libs/basis/basis_transcoder.wasm?url"),
			]),
			get = async (u: string): Promise<Response> => {
				const r = await fetch(u);
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				return r;
			},
			[text, wasmBinary] = await Promise.all([get(script).then((r) => r.text()), get(wasm).then((r) => r.arrayBuffer())]);
		const url = URL.createObjectURL(new Blob([text, "\nexport default BASIS;"], { type: "text/javascript" })); // 元は、大域の変数 BASIS を作るだけの書き方
		try {
			const m = (await (await import(/* @vite-ignore */ url)).default({ wasmBinary })) as Basis;
			m.initializeBasis();
			return m;
		} finally {
			URL.revokeObjectURL(url);
		}
	})().catch((e) => {
		ready = null;
		throw e;
	}));

async function transcode(b: Uint8Array): Promise<ImageBitmap> {
	const f = new (await basis()).KTX2File(b);
	try {
		if (!f.isValid() || !f.startTranscoding()) throw new Error("the KTX2 picture cannot be read");
		const W = f.getWidth(),
			H = f.getHeight();
		let level = 0;
		while (level + 1 < f.getLevels() && Math.max(W, H) >> level > LARGEST) level++;
		const w = Math.max(1, W >> level),
			h = Math.max(1, H >> level),
			n = f.getImageTranscodedSizeInBytes(level, 0, 0, RGBA),
			px = new Uint8Array(n);
		if (n < w * h * 4 || !f.transcodeImage(px, level, 0, 0, RGBA, 0, -1, -1)) throw new Error("the KTX2 picture cannot be read");
		const k = Math.min(1, LARGEST / Math.max(w, h));
		return await createImageBitmap(new ImageData(new Uint8ClampedArray(px.buffer, 0, w * h * 4), w, h), {
			premultiplyAlpha: "none",
			colorSpaceConversion: "none",
			...(k < 1
				? {
						resizeWidth: Math.max(1, Math.round(w * k)),
						resizeHeight: Math.max(1, Math.round(h * k)),
						resizeQuality: "high" as const,
					}
				: {}),
		});
	} finally {
		f.close();
		f.delete();
	}
}
/** 絵を順に開く。読めない KTX2 は白（＝色だけ）にして、plain で知らせる */
export async function openPictures(l: Blob[]): Promise<{ images: ImageBitmap[]; plain: boolean }> {
	let plain = false;
	const images = await Promise.all(
		l.map(async (b) => {
			if (!isKtx2(new Uint8Array(await b.slice(0, 8).arrayBuffer()))) return (await openImages([b]))[0];
			try {
				return await transcode(new Uint8Array(await b.arrayBuffer()));
			} catch (e) {
				console.warn("[ktx2]", e);
				plain = true;
				return createImageBitmap(new ImageData(new Uint8ClampedArray([255, 255, 255, 255]), 1, 1));
			}
		}),
	);
	return { images, plain };
}
