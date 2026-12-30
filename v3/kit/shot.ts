// 画面を絵で保存：地図・字・計測の線を 1 枚にし、右下に出典を焼き込む。
import { make } from "../app/hud.ts";
import type { Globe } from "../src/globe.ts";

export const save = (blob: Blob, name: string): void => {
	const a = make("a", { href: URL.createObjectURL(blob), download: name });
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};
export const blobOf = (c: HTMLCanvasElement, type: string, q?: number): Promise<Blob> =>
	new Promise((ok, ng) => c.toBlob((b) => (b ? ok(b) : ng(new Error("the picture could not be made"))), type, q));
/** 長い行を幅で折る */
export function wrap(g: { measureText(s: string): { width: number } }, words: string[], width: number, gap = " · "): string[] {
	const out: string[] = [];
	for (const w of words) {
		const last = out.at(-1),
			next = last === undefined ? w : last + gap + w;
		if (last !== undefined && g.measureText(next).width <= width) out[out.length - 1] = next;
		else out.push(w);
	}
	return out;
}
export const creditOf = (globe: Globe): string[] => ["© ortho-earth", ...new Set(globe.attribution.map((c) => c.text))];
/** beside＝左に並べて比べている地図と、その幅の割合 */
export async function shot(globe: Globe, beside?: { globe: Globe; share: number } | null): Promise<void> {
	const [c, left] = await Promise.all([globe.snapshot(), beside?.globe.snapshot()]),
		g = c.getContext("2d")!,
		k = c.width / document.getElementById("globe")!.clientWidth,
		x = beside ? beside.share * c.width : 0;
	if (left && x) {
		g.drawImage(left, 0, 0, x, c.height, 0, 0, x, c.height);
		g.fillStyle = "#fff";
		g.fillRect(x - k, 0, 2 * k, c.height);
	}
	const fs = 11 * k,
		pad = 6 * k;
	g.font = `${fs}px system-ui, sans-serif`;
	g.textAlign = "right";
	g.textBaseline = "middle";
	const lines = wrap(g, [...new Set([...creditOf(globe), ...(beside ? creditOf(beside.globe) : [])])], c.width * 0.6),
		w = Math.max(...lines.map((l) => g.measureText(l).width)) + 2 * pad,
		h = lines.length * fs * 1.4 + pad;
	g.fillStyle = "rgba(10,16,33,.55)";
	g.fillRect(c.width - w - pad, c.height - h - pad, w, h);
	g.fillStyle = "rgba(255,255,255,.92)";
	lines.forEach((l, i) => g.fillText(l, c.width - 2 * pad, c.height - h - pad / 2 + (i + 0.5) * fs * 1.4));
	const b = await blobOf(c, "image/webp", 0.92);
	save(b, `ortho-earth-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.${b.type === "image/webp" ? "webp" : "png"}`); // Safari は webp を書けない＝png で返る
}
