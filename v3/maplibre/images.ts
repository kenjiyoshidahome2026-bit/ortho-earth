// 頁のプログラムが描く絵（StyleImageInterface）：render が true を返すたびに写し直す。data の代わりに WebGL で描く物は、手元の WebGL の canvas に描かせる。
import type { Map } from "./map.ts";
import type { Image } from "./symbols.ts";

export interface StyleImage {
	width: number;
	height: number;
	data: ArrayLike<number> & {
		renderWithWebGL?(o: {
			gl: WebGL2RenderingContext;
			texture: WebGLTexture;
			x: number;
			y: number;
			width: number;
			height: number;
		}): void;
	};
	onAdd?(map: Map, id: string): void;
	onRemove?(): void;
	/** 描き替えたら true */ render?(): boolean;
}
export function sketch(map: Map, id: string, im: StyleImage, ratio: number): Image {
	const { width: w, height: h } = im,
		c = new OffscreenCanvas(w, h),
		g = c.getContext("2d")!;
	let gl: WebGL2RenderingContext | null = null,
		texture: WebGLTexture | null = null,
		frame: WebGLFramebuffer | null = null;
	const put = (): void => {
		let px: ArrayLike<number> = im.data;
		if (im.data?.renderWithWebGL) {
			gl ??= new OffscreenCanvas(w, h).getContext("webgl2");
			if (!gl) return;
			if (!texture) {
				texture = gl.createTexture();
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				frame = gl.createFramebuffer();
			}
			im.data.renderWithWebGL({ gl, texture, x: 0, y: 0, width: w, height: h });
			gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
			gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, (px = new Uint8Array(w * h * 4)));
		}
		if (px?.length === w * h * 4) g.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
	};
	im.onAdd?.(map, id);
	if (!im.render) put();
	return { source: c, wide: w / ratio, tall: h / ratio, ...(im.render && { render: () => void (im.render!() && put()) }) };
}
