// 地名：画面に重ねた 2D の canvas へ描く。大事な物から置き、重なる物は置かない。
import { Atlas } from "./atlas.ts";
import type { Cell } from "./atlas.ts";
import { toScreen } from "./camera.ts";
import type { Eye } from "./camera.ts";
import { A, F, dot, ecef, len, smoothstep, sub, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { BUILDINGS, HALO, LABEL_TILT_FADE, NIGHT, PLACES, SIGHT, at } from "./style.ts";
import { tinted } from "./shading.ts";
import type { Sprite } from "./sheet.ts";
import type { Sight } from "./sight.ts";
import type { PlaceStyle } from "./style.ts";
import type { Shown, Theme } from "./themes.ts";
import { say } from "./tongue.ts";
import type { Words } from "./words.ts";
import type { Tile } from "./tiles.ts";
import type { Place } from "./worker.ts";

/** 位置を試す順（字の高さの倍）。国名だけ、ぶつかったら上下へ逃がす */
const SLOTS = [0, -1.3, 1.3];
interface Item {
	/** 外の style の字 */ look: boolean;
	key: string;
	at: [number, number];
	/** 字の大きさ（束が決めた物） */ size: number;
	slot: number;
	text: string;
	p: V3;
	style: PlaceStyle;
	from: number;
	weight: number;
	alpha: number;
	seen: number;
	/** 1 px の字での幅 */ width: number;
	/** 行 */ rows: string[];
	/** 前のコマで描いた所 */ x: number;
	y: number;
}
type Box = [number, number, number, number];
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const FONT = "system-ui, sans-serif";

export class Labels {
	private atlas = new Atlas();
	private zoom = NaN;
	/** 前の draw() で字が取った所と、傾けた時の全体の濃さ（線の名前がこれを避けて続きを描く） */
	boxes: Box[] = [];
	veil = 1;
	/** 外の style の絵 */
	sprite: { image: ImageBitmap; index: Sprite["index"] } | null = null;
	private inked = new WeakMap<object, Map<string, OffscreenCanvas>>();
	/** 絵の元と、その中の場所。形だけの絵は、色を付けた物を 1 度だけ作る */
	private picture(
		p: Sprite["index"][string],
		{ name, tint }: NonNullable<PlaceStyle["icon"]>,
		k: number,
	): [CanvasImageSource, number, number, number, number] {
		const { image } = this.sprite!;
		if (!tint) return [image, p.x, p.y, p.width, p.height];
		let all = this.inked.get(image);
		if (!all) this.inked.set(image, (all = new Map()));
		const wide = Math.round((tint.wide / Math.max(k, 0.05)) * 4) / 4,
			id = [name, tint.color, tint.halo, wide].join("|");
		let cv = all.get(id);
		if (!cv) {
			// 2 倍に伸ばしてから縁を決める＝縁が滑らか
			const w = p.width * 2,
				h = p.height * 2,
				g = (cv = new OffscreenCanvas(w, h)).getContext("2d", { willReadFrequently: true })!,
				rgb = (s: string): number[] => {
					const v = (s.match(/[\d.]+/g) ?? []).map(Number);
					return [v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1];
				};
			g.drawImage(image, p.x, p.y, p.width, p.height, 0, 0, w, h);
			const d = g.getImageData(0, 0, w, h);
			g.putImageData(new ImageData(tinted(d.data, rgb(tint.color), rgb(tint.halo), wide), w, h), 0, 0);
			if (all.size > 500) all.clear();
			all.set(id, cv);
		}
		return [cv, 0, 0, cv.width, cv.height];
	}
	/** 名前の言語（"ja" など）と、その言語の地名の表。決まりは tongue.ts。"local"＝いつも土地の名前 */
	lang: string;
	private words: Words | null = null;
	private byTile = new WeakMap<Place[], Item[]>();
	private byKey = new Map<string, WeakRef<Item>>();
	private frame = 0;
	private last = 0;
	constructor(lang: string) {
		this.lang = lang;
	}
	setLang(lang: string, words: Words | null = null): void {
		this.lang = lang;
		this.words = words;
		this.byTile = new WeakMap();
		this.byKey.clear();
	}

	/** 1 枚のタイルの字（初めて見た時だけ組む） */
	private read(places: Place[], g: Ctx): Item[] {
		const known = this.byTile.get(places),
			out: Item[] = known ?? [];
		if (known) return known;
		this.byTile.set(places, out);
		for (const { lon, lat, h, props, look } of places) {
			const style = look ?? PLACES[props.kind],
				local = props.name as string | undefined;
			if (!style) continue;
			const text = say(props, this.lang, this.words);
			if (!text && !style.icon) continue;
			// 同じ地名が粗い段と細かい段の両方のタイルに在る＝1 つにまとめる
			const key = `${props.kind}|${local}|${lon.toFixed(look ? 3 : 2)}|${lat.toFixed(look ? 3 : 2)}`;
			let it = this.byKey.get(key)?.deref();
			if (!it) {
				g.font = `${style.italic ? "italic " : ""}${style.bold ? 600 : 500} 100px ${FONT}`;
				this.byKey.set(
					key,
					new WeakRef(
						(it = {
							look: !!look,
							key,
							at: [lon, lat],
							text,
							p: ecef(lon, lat, h),
							style,
							size: +props.size || 0,
							slot: 0,
							from: Math.max(style.from, +props.minzoom || 0),
							weight: (style.rank + (+props.order || 0)) * 1e9 - Math.min(+props.population || 0, 9e8),
							alpha: 0,
							seen: 0,
							x: NaN,
							y: NaN,
							rows: text.split("\n"),
							width: Math.max(...text.split("\n").map((t) => g.measureText(t).width)) / 100,
						}),
					),
				);
			}
			if (look) it.style = look; // 細かい段のタイルが決めた大きさと色へ
			out.push(it);
		}
		if (this.byKey.size > 20000) for (const [k, r] of this.byKey) if (!r.deref()) this.byKey.delete(k);
		return out;
	}
	/** 描く。sun＝太陽の向き（地図の夜を描く時だけ）：夜の所の字は、明るい字に暗い縁（dim＝どこでもそうする）。まだ薄れていく途中の字が在れば true。still＝途中を省いて仕上がりを描く */
	draw(
		g: Ctx,
		eye: Eye,
		zoom: number,
		pitch: number,
		tiles: Pick<Tile, "places">[],
		dpr: number,
		still = false,
		ground?: (lon: number, lat: number) => number | null,
		sun?: V3,
		dim = false,
		sight?: Sight,
		shown?: Shown,
		theme?: Theme | null,
		/** 切り取られた所か */ gone?: (p: V3) => boolean,
	): boolean {
		const f = ++this.frame,
			now = performance.now(),
			step = still ? 1 : Math.min(0.5, (now - this.last) / 180);
		this.last = now;
		const items = new Set<Item>();
		for (const t of tiles) if (t.places) for (const it of this.read(t.places, g)) items.add(it);
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, eye.w, eye.h);
		const veil = zoom >= BUILDINGS.feet ? 1 - smoothstep(LABEL_TILT_FADE[0], LABEL_TILT_FADE[1], pitch) : 1;
		const laid = eye.flat?.t === 1,
			low = A * (1 - F) - 3e4,
			d = len(eye.pos),
			horizon = Math.sqrt(Math.max(0, d * d - low * low)),
			list: { it: Item; x: number; y: number; z: number }[] = [];
		for (const it of items) {
			if (
				zoom < it.from ||
				zoom > it.style.to ||
				(shown && (it.style.group ? !shown[it.style.group] : !it.look && !(it.style === PLACES.station ? shown.rail : shown.place)))
			) {
				it.alpha = 0;
				continue;
			}
			if (it.style.drape && zoom > 5 && ground) it.p = ecef(...it.at, ground(...it.at) ?? 0);
			const top = len(it.p);
			if (!laid && len(sub(it.p, eye.pos)) > horizon + Math.sqrt(Math.max(0, top * top - low * low)) * 0.5) continue;
			if (it.style.world && !laid && dot(unit(it.p), unit(sub(eye.pos, it.p))) < 0.35) continue;
			if (gone?.(it.p)) {
				it.alpha = 0;
				continue;
			}
			const s = toScreen(eye, it.p);
			if (!s || s[0] < -80 || s[0] > eye.w + 80 || s[1] < -20 || s[1] > eye.h + 20) continue;
			if (s[2] > eye.dist * 6) continue; // 奥の遠い字は出さない
			list.push({ it, x: s[0], y: s[1], z: s[2] });
		}
		list.sort((a, b) => a.it.weight - b.it.weight || b.it.alpha - a.it.alpha);
		const said = new Map<string, [number, number]>(),
			twin = (t: string, x: number, y: number): boolean => {
				const p = said.get(t);
				return !!p && Math.hypot(p[0] - x, p[1] - y) < 160;
			},
			boxes: Box[] = (this.boxes = []);
		this.veil = veil;
		let fading = false;
		const pens: (() => void)[] = [],
			zooming = !still && zoom !== this.zoom;
		this.zoom = zoom;
		for (const { it, x, y, z } of list) {
			const size = it.size || at(it.style.size, zoom),
				spot = it.style.dot,
				dark = dim || (!!sun && dot(unit(it.p), sun) < NIGHT.words),
				skin = it.look || it.style.halo ? null : theme,
				color = dark ? NIGHT.text : (skin?.ink ?? it.style.color),
				halo = (dark && it.style.shift ? null : it.style.halo) ?? (dark ? NIGHT.halo : (skin?.halo ?? HALO)),
				drawn = zooming ? Math.round(size * 2) / 2 : size,
				font = `${it.style.italic ? "italic " : ""}${it.style.bold ? 600 : 500} ${drawn}px ${FONT}`; // 拡大縮小の間だけ、0.5 px 刻みの字を使い回す
			const rows = it.rows.length,
				tall = (rows - 1) * 1.2,
				w = (it.width * size) / 2 + 6,
				h = (size * (1 + tall)) / 2 + 5,
				[ax, ay, ox, oy] = it.style.shift ?? [0, 0, 0, 0],
				cx = spot ? x + spot.r + w : x + (ax * it.width + ox) * size,
				cy = y + (ay * (1 + tall) + oy) * size;
			// 絵：字に合わせて伸ばすか、点の所に置く
			const { icon } = it.style,
				pic = icon && this.sprite?.index[icon.name],
				k = pic ? at(icon.scale, zoom) / (pic.pixelRatio ?? 1) : 0,
				art: Box | null = !pic
					? null
					: icon.fit
						? [cx - w + 6 - icon.fit[3], cy - h + 5 - icon.fit[0], cx + w - 6 + icon.fit[1], cy + h - 5 + icon.fit[2]]
						: ([0, 1].flatMap((e) => [
								x + ((icon.at[0] - 0.5 + e) * pic.width + icon.at[2] * (pic.pixelRatio ?? 1)) * k,
								y + ((icon.at[1] - 0.5 + e) * pic.height + icon.at[3] * (pic.pixelRatio ?? 1)) * k,
							]) as Box);
			if (!it.text && !art) continue;
			const box = (slot: number): Box => {
					const b: Box = !it.text ? art! : [spot ? x - spot.r - 2 : cx - w, cy - h + slot * size, cx + w, cy + h + slot * size];
					return art ? [Math.min(b[0], art[0]), Math.min(b[1], art[1]), Math.max(b[2], art[2]), Math.max(b[3], art[3])] : b;
				},
				free = (b: Box) => !boxes.some((o) => o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1]);
			// 国名は前のコマの位置から試す＝動かしても上下に跳ねない
			const slot =
					boxes.length >= 250 ||
					(it.style.once && twin(it.text, x, y)) ||
					sight?.hidden(it.key, eye, it.p, [x, y, z], SIGHT.place, it.seen === f - 1 && it.alpha > 0)
						? undefined
						: (it.style.world && !spot ? [it.slot, ...SLOTS] : [0]).find((s) => free(box(s))),
				fits = slot !== undefined;
			if (fits) {
				boxes.push(box(slot));
				it.slot = slot;
				if (it.text) said.set(it.text, [x, y]);
			}
			it.alpha = Math.max(0, Math.min(1, (it.seen === f - 1 || still ? it.alpha : 0) + (fits ? step : -step)));
			it.seen = f;
			if (it.alpha > 0 && it.alpha < 1) fading = true;
			if (it.alpha * veil <= 0.01) continue;
			const alpha = it.alpha * veil,
				ty = cy + it.slot * size,
				still_ = still || (it.x === x && it.y === y);
			it.x = x;
			it.y = y;
			/** 縁取りした字を (x, y) を真ん中に書く */
			const ink = (g: Ctx, x: number, y: number): void => {
				g.font = font;
				g.textAlign = "center";
				g.textBaseline = "middle";
				g.lineJoin = "round";
				g.lineWidth = 3;
				it.rows.forEach((t, i) => {
					const v = y + (i * 1.2 - tall / 2) * drawn;
					g.strokeStyle = halo;
					g.strokeText(t, x, v);
					g.fillStyle = color;
					g.fillText(t, x, v);
				});
			};
			const W = Math.ceil((it.width * drawn + 10) * dpr),
				H = Math.ceil((drawn * (1.6 + tall) + 8) * dpr),
				cell = !it.text
					? null
					: this.atlas.get(`${it.text}|${font}|${color}|${halo}|${dpr}`, W, H, (q) => {
							q.scale(dpr, dpr);
							ink(q, W / 2 / dpr, H / 2 / dpr);
						});
			pens.push(() => {
				g.globalAlpha = alpha;
				if (art && pic) g.drawImage(...this.picture(pic, icon!, k), art[0], art[1], art[2] - art[0], art[3] - art[1]);
				if (!it.text) return;
				if (cell) paste(g, cell, cx, ty, dpr, still_);
				else ink(g, cx, ty);
				if (spot) {
					g.beginPath();
					g.arc(x, y, spot.r, 0, 7);
					g.lineWidth = 3;
					g.strokeStyle = halo;
					g.stroke();
					g.fillStyle = spot.color;
					g.fill();
					if (spot.ring) {
						g.strokeStyle = spot.ring;
						g.lineWidth = 1.3;
						g.stroke();
					}
				}
			});
		}
		for (const pen of pens) pen(); // 焼くのを全部済ませてから貼る（atlas.ts）
		g.globalAlpha = 1;
		return fading;
	}
}
/** (x, y) を真ん中に貼る。止まっている時は画素に合わせる＝にじまない。動いている間は合わせない＝震えない */
function paste(g: Ctx, { cv, u, v, w, h }: Cell, x: number, y: number, dpr: number, snap: boolean): void {
	const l = x * dpr - w / 2,
		t = y * dpr - h / 2;
	g.drawImage(cv, u, v, w, h, (snap ? Math.round(l) : l) / dpr, (snap ? Math.round(t) : t) / dpr, w / dpr, h / dpr);
}
