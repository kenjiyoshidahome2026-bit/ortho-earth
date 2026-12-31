// 本物の雲を読む（worker の中）。普段は、雲のサーバーが 30 分ごとに作る全球 1 枚（whole）。それが読めない時と、時刻を動かした時は、
// 静止気象衛星 5 機の赤外（10.4〜10.8 µm・昼も夜も写る）を直に、頼まれた升だけ読む。どちらも「雲の冷たさ」の絵になる（weather-heat.ts）。
import { COLS, ROWS, SPAN, TILE } from "./weather-grid.ts";
import { SATS, blend, greyHeat, halves, needed, paletteOf } from "./weather-heat.ts";
import type { Sat, ToHeat } from "./weather-heat.ts";
import type { Ask, Patch } from "./weather-grid.ts";

const MIN = 60e3,
	GIBS = "https://gibs.earthdata.nasa.gov/",
	WMTS = GIBS + "wmts/epsg4326/best/",
	EUMETVIEW = "https://view.eumetsat.int/geoserver/wms",
	/** 新しい絵がまだ焼けていない時に、さかのぼる刻みの数 */ BACK = 3,
	/** 読めない衛星をまた試すまで */ RETRY = MIN,
	/** 1 枚を待つ時間 */ WAIT = 10e3,
	/** サーバーの 1 枚を待つ時間・これより古い 1 枚は使わず、衛星を直に読む */ WAIT_WHOLE = 30e3,
	OLD = 4 * 60 * MIN;
const iso = (t: number): string => new Date(t).toISOString().slice(0, 19) + "Z";

/** 同じ相手へ同時に頼むのは 6 本まで（待つ時間を、相手の遅さに数えない） */
const queues = new Map<string, { busy: number; line: (() => void)[] }>();
const get = async (url: string, stop: AbortSignal): Promise<Response> => {
	const host = new URL(url).host,
		q = queues.get(host) ?? { busy: 0, line: [] };
	queues.set(host, q);
	if (q.busy >= 6) await new Promise<void>((ok) => q.line.push(ok));
	else q.busy++;
	try {
		stop.throwIfAborted();
		return await ask(url, stop);
	} finally {
		const next = q.line.shift();
		if (next) next();
		else q.busy--;
	}
};
const ask = async (url: string, stop: AbortSignal): Promise<Response> => {
	const r = await fetch(url, { signal: AbortSignal.any([stop, AbortSignal.timeout(WAIT)]) });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return r;
};
async function picture(s: Sat, row: number, col: number, t: number, stop: AbortSignal): Promise<Float32Array> {
	const n = 90 - row * SPAN,
		w = -180 + col * SPAN;
	const r = await get(
		s.gibs
			? `${WMTS}${s.id}/default/${iso(t)}/2km/3/${row}/${col}.png`
			: `${EUMETVIEW}?service=WMS&version=1.3.0&request=GetMap&layers=${encodeURIComponent(s.id)}&styles=&crs=EPSG:4326&bbox=${n - SPAN},${w},${n},${w + SPAN}&width=${TILE}&height=${TILE}&format=image/png&transparent=true&time=${iso(t)}`,
		stop,
	);
	if (!r.headers.get("content-type")?.startsWith("image/")) throw new Error("not a picture"); // WMS の断りは、200 の XML で来る
	const im = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" }),
		g = new OffscreenCanvas(TILE, TILE).getContext("2d", { willReadFrequently: true })!;
	g.drawImage(im, 0, 0);
	im.close();
	const px = g.getImageData(0, 0, TILE, TILE).data;
	return s.gibs
		? (
				await (table ??= get(GIBS + "colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml", new AbortController().signal)
					.then((r) => r.text())
					.then(paletteOf)
					.catch((e) => {
						table = null;
						throw e;
					}))
			)(px, TILE, TILE)
		: greyHeat(px, TILE, TILE);
}
let table: Promise<ToHeat> | null = null;

/** 1 つの時刻の読み：どの衛星が、いつの絵を持っているか */
class Moment {
	readonly key: string;
	readonly stop = new AbortController();
	private time: number | null;
	private at = new Map<number, Promise<number | null>>();
	private down = new Map<number, number>();
	constructor(key: string, time: number | null) {
		this.key = key;
		this.time = time;
	}
	/** その衛星の、頼まれた時刻か、それより前で一番新しい観測。GIBS は目録に聞き、EUMETView は目録が重いので 1 つ前の刻みから試す */
	private async latest(s: Sat): Promise<number> {
		const now = Date.now(),
			want = Math.min(this.time ?? now, now);
		if (!s.gibs) return Math.floor(Math.min(want, now - s.step) / s.step) * s.step;
		if (now - want > 6 * 3600e3) return Math.floor(want / s.step) * s.step;
		const xml = await (
				await get(`${WMTS}1.0.0/${s.id}/default/2km/all/${iso(now - 12 * 3600e3)}--${iso(now)}.xml`, this.stop.signal)
			).text(),
			last = Date.parse(/<Domain>([^<]*)<\/Domain>/.exec(xml)?.[1].split(",").at(-1)?.split("/")[1] ?? "");
		if (!last) throw new Error("no recent picture");
		return Math.floor(Math.min(want, last) / s.step) * s.step;
	}
	/** 最初の 1 枚が、読める時刻を探す。他の升は、それを待ってから同じ時刻を頼む */
	private async load(i: number, row: number, col: number): Promise<{ sat: Sat; heat: Float32Array; time: number } | null> {
		const sat = SATS[i],
			stop = this.stop.signal;
		let first: Float32Array | null = null;
		const probe = async (): Promise<number | null> => {
			try {
				const t = await this.latest(sat);
				for (let k = 0; k <= BACK; k++)
					try {
						first = await picture(sat, row, col, t - k * sat.step, stop);
						return t - k * sat.step;
					} catch (e) {
						if (stop.aborted) throw e;
					}
			} catch (e) {
				if (stop.aborted) throw e;
			}
			this.down.set(i, Date.now());
			this.at.delete(i);
			return null;
		};
		let p = this.at.get(i);
		if (!p) this.at.set(i, (p = probe()));
		const time = await p;
		if (time === null) return null;
		if (first) return { sat, heat: first, time };
		for (const t of [time, time - sat.step])
			try {
				return { sat, heat: await picture(sat, row, col, t, stop), time: t };
			} catch (e) {
				if (stop.aborted) throw e;
			}
		return null;
	}
	async tile(row: number, col: number): Promise<Patch> {
		const got = new Map<number, Awaited<ReturnType<Moment["load"]>>>();
		// 読めない衛星が在れば、残りの衛星で選び直す
		for (;;) {
			const alive = SATS.map((_, i) => i).filter((i) => got.get(i) !== null && Date.now() - (this.down.get(i) ?? 0) > RETRY),
				more = needed(row, col, alive).filter((i) => !got.has(i));
			if (!more.length) break;
			await Promise.all(more.map(async (i) => got.set(i, await this.load(i, row, col))));
		}
		const pics = [...got.values()].flatMap((g) => (g ? [g] : [])),
			ideal = needed(
				row,
				col,
				SATS.map((_, i) => i),
			);
		return {
			key: this.key,
			row,
			col,
			levels: pics.length ? halves(blend(row, col, pics)) : [],
			times: pics.map((p) => p.time),
			lost: ideal.some((i) => !got.get(i)),
		};
	}
}

/** サーバーの 1 枚を読み、升に分けて送る。half＝縦横半分の軽い方（引いた地球には、これで足りる） */
async function whole(key: string, { url, half }: NonNullable<Ask["whole"]>, send: (p: Patch) => void): Promise<void> {
	const r = await fetch(url + (half ? "half.png" : "live.png"), { signal: AbortSignal.timeout(WAIT_WHOLE) }),
		times = (r.headers.get("clouds-times") ?? "").split(",").map(Number);
	if (!r.ok || times.length !== 2 || !(Date.now() - times[1] < OLD)) throw new Error("no fresh picture of the clouds");
	const im = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" }),
		n = half ? TILE / 2 : TILE;
	if (im.width !== COLS * n || im.height !== ROWS * n) throw new Error("not the picture of the clouds");
	const g = new OffscreenCanvas(im.width, n).getContext("2d", { willReadFrequently: true })!;
	for (let row = 0; row < ROWS; row++) {
		g.drawImage(im, 0, -row * n);
		const px = g.getImageData(0, 0, im.width, n).data;
		for (let col = 0; col < COLS; col++) {
			const top = new Uint8Array(n * n);
			for (let y = 0, i = 0; y < n; y++) for (let x = 0, p = (y * im.width + col * n) * 4; x < n; x++, p += 4) top[i++] = px[p];
			const levels = halves(top);
			if (half) levels.unshift(Uint8Array.from({ length: TILE * TILE }, (_, i) => top[(i >> 10) * n + ((i % TILE) >> 1)]));
			send({ key, row, col, levels, times, lost: false });
		}
	}
	im.close();
}

let moment: Moment | null = null;
if (typeof self !== "undefined")
	self.onmessage = ({ data: m }: MessageEvent<Ask>) => {
		if (moment?.key !== m.key) {
			moment?.stop.abort();
			moment = new Moment(m.key, m.time);
		}
		const now = moment,
			send = (p: Patch): void =>
				(self as unknown as Worker).postMessage(
					p,
					p.levels.map((l) => l.buffer as ArrayBuffer),
				);
		if (m.whole) {
			const say = (is: "half" | "full" | "lost"): void => (self as unknown as Worker).postMessage({ key: m.key, whole: is });
			whole(m.key, m.whole, send).then(
				() => say(m.whole!.half ? "half" : "full"),
				() => say("lost"),
			);
		}
		for (const [row, col] of m.tiles)
			now.tile(row, col).then(send, (e) => {
				if (!now.stop.signal.aborted) send({ key: now.key, row, col, levels: [], times: [], lost: true });
				void e;
			});
	};
