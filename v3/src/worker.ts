// タイルを作る worker の入口。頼み（id つき）を受けて、作った物を transfer で返す。
import { fresh } from "./missed.ts";
import { buildBuildings } from "./buildings.ts";
import { Data } from "./data.ts";
import { buildGround } from "./ground.ts";
import type { Ground } from "./ground.ts";
import type { Buildings } from "./buildings.ts";
import type { Houses } from "./data.ts";
import type { Footprint } from "./footprint.ts";
import { loadModel } from "./glb.ts";
import type { Model, Spot } from "./glb.ts";
import { hideBuildings, hideUnder, pickBuilding } from "./pick.ts";
import type { Hit, Ray } from "./pick.ts";
import { Overlays } from "./overlay.ts";
import type { Mercator } from "./mercator.ts";
import type { Relief } from "./relief.ts";
import type { Dye, Feature, Local, Sight } from "./overlay.ts";
import { buildPower, buildTrees } from "./props.ts";
import type { Props } from "./props.ts";
import { buildRidge, forgetRidges } from "./ridge.ts";
import type { Ridge, RidgeAsk } from "./ridge.ts";
import { buildStreets } from "./streets.ts";
import type { Street } from "./streets.ts";
import type { Sources } from "./sources.ts";
import type { PlaceStyle } from "./style.ts";
import { lonLatToXYF, nestOf } from "equaltiles";
import { byId } from "./bodies.ts";
import { tilePoint, useBody } from "./math.ts";

export interface Place {
	lon: number;
	lat: number;
	h: number;
	props: Record<string, any>;
	/** 自分で持つ見た目（外の style の字）。無ければ PLACES[kind] */ look?: PlaceStyle;
}
export interface Opened {
	attribution: string[];
	placeOrders: number[];
	/** 地図の束の段 */ mapOrders: number[];
	/** 引いた時の地名が段 0 に在る */ world: boolean;
	/** 衛星の絵が読める */ satellite: boolean;
	/** 重ねるデータの名前 */ overlays: string[];
	/** その利用の条件や注意 */ overlayNotes: string[];
	powerOrder: number;
	problems: string[];
}
export interface Solids {
	model: Model | null;
	cover: [number, number][];
}
/** 頼みの種類 → [渡す物, 返る物] */
export interface Jobs {
	open: [
		{
			/** 束を読む星（1 つの worker は 1 つの星だけ） */ body: string;
			sources: Sources;
			dpr: number;
			/** 色の束（地球の他） */ color?: string;
		},
		Opened,
	];
	/** 建物の束の目録を読む（寄った時に 1 度） */
	houses: [null, Houses];
	ground: [
		{
			order: number;
			npix: number;
			/** 衛星の絵も読む */ photo?: boolean;
			/** 重ねるデータも描く */ over?: boolean;
			/** 道を地面の絵に描き込む */ pave?: boolean;
		},
		Ground,
	];
	/** 頁で開いたファイルを、重ねるデータに加える・外す */
	local: [Local | null, null];
	/** 頁のプログラムが足した層を、置く・外す */
	sheet: [{ id: string; local: Local | null }, null];
	/** 足した層の色を替える */
	dye: [{ id: string; dye: Dye | null }, null];
	/** メルカトルのタイルを敷く・外す */
	mercator: [Mercator | null, null];
	/** 別の標高データに替える・戻す */
	relief: [Relief | null, null];
	/** 開いたファイルの、押した所の地物。reach＝この長さ（m）まで近ければ当たり */
	touch: [
		{ /** NaN＝空 */ lon: number; lat: number; reach: number; /** 画面に出ている地面の、一番細かい段 */ order: number; sight?: Sight },
		Feature | null,
	];
	/** 開いたファイルの、立てた面。cover＝同じ番地の建物の、描かない三角形 */
	solids: [{ order: number; npix: number; make?: number }, Solids | null];
	buildings: [{ order: number; npix: number; /** 作り方（style.ts の FAR・TALL） */ make?: number }, Buildings | null];
	pick: [Ray, Hit | null];
	/** 建物の細かい形を 1 つ読む */
	model: [Spot & { url: string }, Model];
	/** 細かい形と入れ替える棟の三角形（外形ごと） */
	hide: [{ order: number; npix: number; footprints: Footprint[]; make?: number }, [number, number][][]];
	trees: [{ order: number; npix: number }, Props | null];
	power: [{ order: number; npix: number }, Props | null];
	places: [{ order: number; npix: number }, Place[]];
	streets: [{ order: number; npix: number }, Street[]];
	/** 山の影の高さ */ ridge: [RidgeAsk, Ridge];
	/** 地点の並び [経度, 緯度, …] の標高（m）。order＝読む段（束に無ければ、在る一番細かい段） */
	along: [{ order: number; points: Float64Array }, Float32Array];
}
export type Job = keyof Jobs;
export type Ask = { [K in Job]: { id: number; job: K; q: Jobs[K][0] } }[Job];
/** missed＝前の答えの後に、黙って諦めた読み込み（missed.ts） */
export type Answer = ({ id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }) & {
	missed?: { count: number; last: string };
};

const overlays = new Overlays();
let data: Data,
	dpr = 1,
	ready: Promise<unknown> = Promise.resolve();
async function run(m: Ask): Promise<[unknown, Transferable[]]> {
	if (m.job !== "open" && m.job !== "houses") await ready; // 目録がまだの間に届いた頼みは待つ（建物の目録だけは、並べて読む）（先に開いた別の worker の答えで、地球儀は動き始める）
	switch (m.job) {
		case "open":
			useBody(byId.get(m.q.body)!);
			data = new Data(m.q.sources, m.q.color);
			dpr = m.q.dpr;
			const o = data.open().then(async (r) => {
				const { names, attribution, notes } = await overlays.open(m.q.sources.overlays ?? [], r.problems);
				return { ...r, overlays: names, overlayNotes: notes, attribution: [...r.attribution, ...attribution] };
			});
			ready = o.catch(() => {});
			return [await o, []];
		case "ground": {
			const g = await buildGround(data, m.q.order, m.q.npix, dpr, m.q.photo, m.q.over ? overlays : null, m.q.pave);
			return [
				g,
				[
					g.vertices,
					...g.picture,
					...(g.photo ? [g.photo] : []),
					...(g.over ? [g.over] : []),
					g.slope.data.buffer as ArrayBuffer,
					g.heights.buffer as ArrayBuffer,
					...(g.lines ? [g.lines.segments] : []),
				],
			];
		}
		case "houses":
			return [await data.houses(), []];
		case "local":
			overlays.setLocal(m.q);
			return [null, []];
		case "sheet":
			overlays.setSheet(m.q.id, m.q.local);
			return [null, []];
		case "dye":
			overlays.setDye(m.q.id, m.q.dye);
			return [null, []];
		case "mercator":
			overlays.setMercator(m.q);
			return [null, []];
		case "relief":
			await data.setRelief(m.q);
			forgetRidges();
			return [null, []];
		case "touch":
			return [await overlays.touch(m.q.lon, m.q.lat, m.q.reach, m.q.order, m.q.sight), []];
		case "solids": {
			const { order, npix } = m.q,
				r = await overlays.raise(order, npix, (o, n) => data.heights(o, n));
			if (!r) return [null, []];
			const v: Solids = { model: r.model, cover: await hideUnder(data, order, npix, r.near, m.q.make) };
			return [v, r.model ? [r.model.vertices, r.model.indices.buffer as ArrayBuffer] : []];
		}
		case "buildings": {
			const b = await buildBuildings(data, m.q.order, m.q.npix, undefined, m.q.make);
			return [
				b,
				b
					? [
							b.vertices.buffer as ArrayBuffer,
							b.indices.buffer as ArrayBuffer,
							b.chunks.buffer as ArrayBuffer,
							b.steps.buffer as ArrayBuffer,
						]
					: [],
			];
		}
		case "pick": {
			const h = await pickBuilding(data, m.q);
			return [h, h ? [h.building.shape.buffer as ArrayBuffer] : []];
		}
		case "model": {
			const g = await loadModel(m.q.url, m.q);
			return [g, [g.vertices, g.indices.buffer as ArrayBuffer, ...g.images]];
		}
		case "hide":
			return [await hideBuildings(data, m.q.order, m.q.npix, m.q.footprints, m.q.make), []];
		case "trees":
		case "power": {
			const p = await (m.job === "trees" ? buildTrees : buildPower)(data, m.q.order, m.q.npix);
			return [p, p ? [p.items, p.plots.buffer as ArrayBuffer, ...(p.wires ? [p.wires.buffer as ArrayBuffer] : [])] : []];
		}
		case "streets": {
			const l = await buildStreets(data, m.q.order, m.q.npix);
			return [l, l.map((s) => s.line.buffer as ArrayBuffer)];
		}
		case "ridge": {
			const r = await buildRidge(data, m.q);
			return [r, [r.data.buffer]];
		}
		case "along": {
			const { order, points } = m.q,
				n = 2 ** order,
				out = new Float32Array(points.length / 2),
				tiles = new Map<number, { i: number; u: number; v: number }[]>();
			for (let i = 0; i < out.length; i++) {
				const f = lonLatToXYF(points[2 * i], points[2 * i + 1]),
					x = Math.min(n - 1, Math.floor(f.x * n)),
					y = Math.min(n - 1, Math.floor(f.y * n)),
					k = nestOf(order, f.face, x, y);
				let l = tiles.get(k);
				if (!l) tiles.set(k, (l = []));
				l.push({ i, u: f.x * n - x, v: f.y * n - y });
			}
			await Promise.all(
				[...tiles].map(async ([k, l]) => {
					const dem = await data.heights(order, k);
					for (const { i, u, v } of l) out[i] = dem.at(u, v);
				}),
			);
			return [out, [out.buffer as ArrayBuffer]];
		}
		case "places": {
			const { order, npix } = m.q,
				[fs, dem] = await Promise.all([data.places(order, npix), data.heights(order, npix)]),
				at = tilePoint(order, npix);
			return [
				fs.flatMap((f) =>
					f.type
						? []
						: f.parts.map((p): Place => {
								const [lon, lat] = at(p[0], p[1]);
								return { lon, lat, h: Math.max(0, dem.at(p[0], p[1])), props: f.props };
							}),
				),
				[],
			];
		}
	}
}
const port = self as unknown as { onmessage: (e: MessageEvent<Ask>) => void; postMessage(m: Answer, t?: Transferable[]): void };
port.onmessage = ({ data: m }) =>
	void run(m).then(
		([value, t]) => port.postMessage({ id: m.id, ok: true, value, missed: fresh() }, t),
		(e) => port.postMessage({ id: m.id, ok: false, error: String(e?.message ?? e), missed: fresh() }),
	);
