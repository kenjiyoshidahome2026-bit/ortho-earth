// KML の、地図の図形でない物を出す：空中の面（出ている間だけ）と、画面に貼る絵（ScreenOverlay）。
import "./zone.css";
import { make } from "../kit/make.ts";
import type { Globe, Solid } from "../src/globe.ts";
import type { Extent, Screen } from "./kml.ts";
import { inside } from "./track.ts";
import type { Beside } from "./worker.ts";

const along = ({ n, unit }: Extent, full: number): number => (unit === "fraction" ? n * full : unit === "pixels" ? n : full - n);
/** 絵の大きさ：-1＝元のまま・0＝縦横の比を保つ・ほか＝その長さ */
export function sizeOf([a, b]: Screen["size"], [w, h]: [number, number], [W, H]: [number, number]): [number, number] {
	const x = a.n === -1 ? w : a.n === 0 ? 0 : along(a, W),
		y = b.n === -1 ? h : b.n === 0 ? 0 : along(b, H);
	return x && y ? [x, y] : x ? [x, (x * h) / w] : y ? [(y * w) / h, y] : [w, h];
}
/** 絵の左下の角（画面の左下から）：絵の中の overlay の点を、画面の screen の点に合わせる */
export const cornerOf = (s: Pick<Screen, "overlay" | "screen">, [w, h]: [number, number], [W, H]: [number, number]): [number, number] => [
	along(s.screen[0], W) - along(s.overlay[0], w),
	along(s.screen[1], H) - along(s.overlay[1], h),
];
export function besides(globe: Globe, { slabs, screens }: Beside): { close(): void } {
	const solids: { s: Solid; on: boolean; slab: Beside["slabs"][number] }[] = slabs.map((slab) => ({
			s: globe.addSolid(slab.model, slab.pose, true),
			on: true,
			slab,
		})),
		off = new AbortController(),
		box = make("div", { className: "screens" }),
		shots: { s: Screen; im: HTMLImageElement }[] = [],
		urls: string[] = [];
	const step = (): void => {
			for (const o of solids) {
				const on = inside(o.slab.avail, globe.time);
				if (on !== o.on) o.s.move((o.on = on) ? o.slab.pose : null);
			}
			for (const { s, im } of shots) im.style.display = inside(s.avail, globe.time) ? "" : "none";
		},
		stops = [...slabs, ...screens].some((o) => o.avail) ? [globe.on("frame", step), globe.on("sky", step)] : [];
	const lay = (): void => {
		const all: [number, number] = [innerWidth, innerHeight];
		for (const { s, im } of shots) {
			if (!im.naturalWidth) continue;
			const size = sizeOf(s.size, [im.naturalWidth, im.naturalHeight], all),
				[x, y] = cornerOf(s, size, all);
			Object.assign(im.style, { left: `${x}px`, bottom: `${y}px`, width: `${size[0]}px`, height: `${size[1]}px` });
		}
	};
	for (const s of screens) {
		const src = URL.createObjectURL(s.image),
			im = make("img", { src, alt: s.name });
		urls.push(src);
		im.style.opacity = String(s.alpha);
		im.style.rotate = `${-s.turn}deg`;
		im.onload = lay;
		im.onerror = () => im.remove();
		box.append(im);
		shots.push({ s, im });
	}
	step();
	if (screens.length) {
		const map = document.getElementById("globe");
		if (map) map.after(box);
		else document.body.append(box);
		addEventListener("resize", lay, { signal: off.signal });
	}
	return {
		close() {
			off.abort();
			for (const f of stops) f();
			for (const o of solids) o.s.remove();
			for (const u of urls) URL.revokeObjectURL(u);
			box.remove();
		},
	};
}
