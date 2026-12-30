// 国旗：縦横比と色を SVG から読む。国歌の間は、旗を縦の帯に切って波打たせる（竿の側は動かず、端ほど大きく）。
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export function ratioOf(svg: string): string {
	const m =
		/viewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(svg) ??
		/<svg[^>]*\swidth="([\d.]+)[^>]*\sheight="([\d.]+)/.exec(svg);
	if (!m || !+m[2]) return "";
	const [w, h] = [Math.round(+m[1] * 100), Math.round(+m[2] * 100)],
		g = gcd(w, h) || 1;
	return Math.max(w, h) / g > 50 ? `${(w / h).toFixed(2)}:1` : `${w / g}:${h / g}`;
}
/** 使っている色（塗りと線）。出てくる順 */
export function colorsOf(svg: string): string[] {
	const out = new Set<string>();
	for (const [, v] of svg.matchAll(/(?:fill|stroke)\s*[:=]\s*"?\s*(#[0-9a-fA-F]{3,8}|rgb\([^)]*\)|[a-zA-Z]+)/g)) {
		const c = v.toLowerCase();
		if (["none", "transparent", "currentcolor", "inherit"].includes(c) || c.startsWith("url")) continue;
		out.add(/^#[0-9a-f]{3}$/.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c);
	}
	return [...out];
}
/** 旗の絵の上で波を描く。on(true) で始め、on(false) で静かに垂れて元の絵に戻る。stop で片付ける */
export function wave(img: HTMLImageElement): { on(v: boolean): void; stop(): void } {
	const canvas = document.createElement("canvas"),
		c = canvas.getContext("2d")!;
	let frame = 0,
		goal = 0,
		size = 0,
		last = 0;
	const rest = (): void => {
		cancelAnimationFrame(frame);
		frame = 0;
		canvas.remove();
		img.style.visibility = "";
	};
	const draw = (now: number): void => {
		const dt = Math.min(0.1, (now - last) / 1000),
			w = img.clientWidth,
			h = img.clientHeight,
			dpr = Math.min(2, devicePixelRatio);
		last = now;
		size += (goal - size) * Math.min(1, dt * 2);
		if (!w || (!goal && size < 0.01)) return rest();
		const pad = h * 0.08,
			step = 3;
		if (canvas.width !== Math.round(w * dpr)) {
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round((h + 2 * pad) * dpr);
			canvas.style.cssText = `position:absolute;left:${img.offsetLeft}px;top:${img.offsetTop - pad}px;width:${w}px;height:${h + 2 * pad}px;pointer-events:none`;
		}
		c.setTransform(dpr, 0, 0, dpr, 0, 0);
		c.clearRect(0, 0, w, h + 2 * pad);
		const s = now / 1000,
			sx = img.naturalWidth / w;
		for (let x = 0; x < w; x += step) {
			const u = x / w,
				a = u * 7 - s * 4.2,
				b = u * 13 - s * 6.7,
				k = size * u,
				y = pad + h * k * (Math.sin(a) * 0.05 + Math.sin(b) * 0.015),
				light = k * (Math.cos(a) * 0.22 + Math.cos(b) * 0.07),
				wide = Math.min(step + 0.5, w - x);
			c.drawImage(img, x * sx, 0, wide * sx, img.naturalHeight, x, y, wide, h);
			c.fillStyle = light > 0 ? `rgba(255,255,255,${light * 0.6})` : `rgba(0,0,0,${-light})`;
			c.fillRect(x, y, Math.min(step, w - x), h);
		}
		if (!canvas.isConnected) {
			img.after(canvas);
			img.style.visibility = "hidden";
		}
		frame = requestAnimationFrame(draw);
	};
	return {
		on(v) {
			goal = v ? 1 : 0;
			if (!frame && v && img.naturalWidth && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
				last = performance.now();
				frame = requestAnimationFrame(draw);
			}
		},
		stop: rest,
	};
}
