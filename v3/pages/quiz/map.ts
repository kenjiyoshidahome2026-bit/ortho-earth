// クイズの地球儀：国や地形を指す・押した所の国を当てる。始めの面には要らないので、要る時に読む（開けない端末では、地図なしで続ける）。
// 国の形は世界時計と同じ物（Natural Earth 1:50m・213 kB）、地形の形は World の ne-physical.geopbf。
import { linked } from "../../app/hud.ts";
import { boundsOf, focusOn } from "../../data/focus.ts";
import type { FocusShape, FocusStyle } from "../../data/focus.ts";
import { fitView } from "../../src/camera.ts";
import { DEFAULT, createGlobe, folder } from "../../src/globe.ts";
import { readGeoPBF } from "../../src/geopbf.ts";
import type { Shape } from "../../src/geopbf.ts";
import { asset } from "../../src/home.ts";
import { gunzip } from "../../src/mercator.ts";
import { make } from "../../kit/make.ts";
import { area, areasOf } from "../areas.ts";
import type { Area } from "../areas.ts";
import { DATA } from "./data.ts";
import { reachOf } from "./quiz.ts";
import type { QuizCountry } from "./quiz.ts";

type Box = [number, number, number, number];
const REGION: Record<string, Box> = {
	"3": [40, -10, 145, 60],
	"1": [-22, 34, 48, 70],
	"2": [-20, -36, 54, 38],
	"4": [-165, 8, -55, 72],
	"5": [-84, -56, -32, 13],
	"6": [110, -50, 210, 22],
};
/** ISO の無い国の形（Natural Earth の a3 → 台帳の鍵） */
const OWN: Record<string, string> = { SOL: "B30", CYN: "B20" };
const keyOf = (a: Area): string | null => (a.props.iso as string) ?? OWN[a.props.a3 as string] ?? null;
const HOVER: FocusStyle = { color: "#ffd126", width: 2.6 },
	MARK: FocusStyle = { color: "#f2402f", width: 2.2 },
	LAND: FocusStyle = { color: "#d92640", width: 3 };
/** 半径 km の円 */
const circle = ([lon, lat]: number[], km: number): FocusShape => {
	const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
	return {
		type: "Polygon",
		coordinates: [
			Array.from({ length: 33 }, (_, i) => {
				const a = (i / 32) * 2 * Math.PI;
				return [lon + (km / kx) * Math.cos(a), lat + (km / 110.57) * Math.sin(a)];
			}),
		],
	};
};
/** 形が無い国：面積と同じ大きさの円 */
const disc = (c: QuizCountry): FocusShape | null => (c.coord ? circle(c.coord, Math.max(20, Math.sqrt(c.area / Math.PI))) : null);

/** 寄る範囲：一番大きい面と、その近くの面（海の向こうの領土まで入れると、本国が点になる） */
export function mainBox(coordinates: number[][][][]): Box {
	// 輪を全部並べる（この国の形は、島も 1 つの面の輪として入っている）
	const boxes = coordinates.flat().map((ring) => {
			const b = boundsOf({ type: "Polygon", coordinates: [ring] })!;
			return { b, size: (b[2] - b[0]) * (b[3] - b[1]) * Math.cos(((b[1] + b[3]) * Math.PI) / 360) };
		}),
		{ b: main } = boxes.reduce((a, c) => (c.size > a.size ? c : a)),
		near = Math.max(6, main[2] - main[0], main[3] - main[1]) * 0.6,
		out: Box = [...main];
	// 島伝いに、近くの輪を取り込んで広げる
	let left = boxes.map(({ b }): Box => {
		const turn = 360 * Math.round((main[0] + main[2] - b[0] - b[2]) / 720);
		return [b[0] + turn, b[1], b[2] + turn, b[3]];
	});
	for (let n = -1; n !== left.length;) {
		n = left.length;
		left = left.filter((b) => {
			if (b[2] < out[0] - near || b[0] > out[2] + near || b[3] < out[1] - near || b[1] > out[3] + near) return true;
			for (const i of [0, 1]) out[i] = Math.min(out[i], b[i]);
			for (const i of [2, 3]) out[i] = Math.max(out[i], b[i]);
			return false;
		});
	}
	return out;
}

export type QuizMap = Awaited<ReturnType<typeof openMap>>;
export async function openMap(host: HTMLElement, lang: string) {
	const q = new URLSearchParams(location.search),
		src = q.get("src"),
		globe = await createGlobe({
			target: host,
			lang,
			view: { lon: 0, lat: 20, zoom: 1.6 },
			light: false,
			planets: false,
			photo: false,
			...(src && { sources: { ...folder(src), world: DEFAULT.world } }),
			present: !q.has("test"),
		});
	// 名前は答えになる
	globe.setShown({ place: false, road: false, rail: false });
	const credit = make("div", { className: "q-credit", dir: "ltr" }),
		credits = (): void => credit.replaceChildren(...linked(["Natural Earth", ...globe.attribution.map((c) => c.text)].join(" · ")));
	credits();
	globe.on("body", credits);
	host.append(credit);

	const focus = focusOn(globe);
	let turn = 0,
		lands: Area[] = [],
		tap: ((key: string | null, at: [number, number]) => void) | null = null,
		over: string | null = null;
	let landsRead: Promise<void> | null = null;
	const needLands = (): Promise<void> =>
		(landsRead ??= areasOf(asset("pages/clock-lands.geopbf")).then(
			(l) => void (lands = l),
			(e: unknown) => {
				landsRead = null;
				throw e;
			},
		));
	let formsRead: Promise<Map<string, Shape[]>> | null = null;
	const needForms = (): Promise<Map<string, Shape[]>> =>
		(formsRead ??= (async () => {
			const r = await fetch(`${DATA}ne-physical.geopbf`, { credentials: "omit" });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const by = new Map<string, Shape[]>();
			for (const s of readGeoPBF(await gunzip(new Uint8Array(await r.arrayBuffer())))) {
				const id = s.props.qid as string;
				// axis＝山脈の芯の線（面も在る）
				if (id && s.props.shape !== "axis") by.set(id, [...(by.get(id) ?? []), s]);
			}
			return by;
		})().catch((e: unknown) => {
			formsRead = null;
			throw e;
		}));

	const landAt = (at: number[] | null): Area | null => (at && lands.find((a) => a.has(at[0], at[1]))) || null,
		shapeOf = (key: string): FocusShape | null => lands.find((a) => keyOf(a) === key)?.shape ?? null;
	/** 範囲が収まる視点へ。pad＝周りをどれだけ見せるか（1＝ぴったり） */
	const go = (box: Box | null, pad = 1, most = 7): void => {
		if (!box) return;
		const v = fitView(box, host.clientWidth, host.clientHeight, { pad: 20, zooms: [1.2, 20] });
		void globe.flyTo({ ...v, zoom: Math.max(1.2, Math.min(most, v.zoom - Math.log2(pad))), bearing: 0, pitch: 0 });
	};
	const clear = (): void => {
		focus.spotlight(null);
		focus.outline(null);
		over = null;
	};
	/** 地形を指す：面＝周りを覆って縁を引く・線（川）＝太い線・点（山や滝）＝円 */
	const showTerrain = async (c: QuizCountry, now: () => boolean): Promise<Box | null> => {
		const shapes = (await needForms().catch(() => null))?.get(c.key) ?? [];
		if (!now()) return null;
		const faces: FocusShape[] = shapes.filter((s) => s.type === 2).map((s) => area(s).shape),
			lines: FocusShape[] = shapes
				.filter((s) => s.type === 1)
				.map((s) => ({
					type: "MultiLineString",
					coordinates: s.parts.map((p) => Array.from({ length: p.length / 2 }, (_, i) => [p[2 * i], p[2 * i + 1]])),
				})),
			all = (features: FocusShape[]): FocusShape => ({ type: "FeatureCollection", features });
		if (!faces.length && !lines.length) {
			if (!c.coord) return null;
			const [x, y] = c.coord,
				dot = circle(c.coord, 45);
			focus.spotlight(dot, { opacity: 0.4 });
			focus.outline(dot, LAND);
			// 点だけ＝周り数百 km を見せる（山脈や海岸で分かる）
			return [x - 4, y - 3, x + 4, y + 3];
		}
		if (faces.length) focus.spotlight(all(faces), { opacity: 0.4 });
		focus.outline(all(lines.length ? lines : faces), LAND);
		return boundsOf(all([...faces, ...lines]));
	};

	globe.claim((x, y) => {
		const at = globe.unproject(x, y);
		if (!tap || !at) return;
		const a = landAt(at);
		tap(a && keyOf(a), [at[0], at[1]]);
	});
	// 押して当てる問：マウスの下の国を黄色の線で囲む。名前は出さない（出すと、答えを探し当てられる）
	let last = 0;
	host.addEventListener("pointermove", (e) => {
		if (!tap || e.pointerType === "touch" || e.buttons || performance.now() - last < 60) return;
		last = performance.now();
		const r = host.getBoundingClientRect(),
			a = landAt(globe.unproject(e.clientX - r.left, e.clientY - r.top)),
			id = (a?.props.a3 as string) ?? null;
		if (id === over) return;
		over = id;
		focus.outline(a?.shape ?? null, HOVER);
	});
	return {
		globe,
		/** 正解の所へ寄って、形を指す。keepMark＝押した所の赤い印を残す */
		async focus(c: QuizCountry, { pad = 1.6, keepMark = false } = {}): Promise<void> {
			const my = ++turn;
			if (keepMark) focus.spotlight(null);
			else clear();
			if (c.category) return go(await showTerrain(c, () => my === turn), pad);
			await needLands().catch(() => {});
			if (my !== turn) return;
			const land = lands.find((a) => keyOf(a) === c.key)?.shape,
				shape = land ?? disc(c);
			if (!shape) return;
			const all = focus.spotlight(shape);
			go(land ? mainBox(land.coordinates) : all, pad);
		},
		/** 地域の全体を見せる（国を押す問の前） */
		region(r: string): void {
			turn++;
			clear();
			if (REGION[r]) go(REGION[r], 1, 4);
			else void globe.flyTo({ lon: 10, lat: 20, zoom: 1.6, bearing: 0, pitch: 0 });
		},
		/** 画面の点の国の鍵 */
		keyAt(x: number, y: number): string | null {
			const a = landAt(globe.unproject(x, y));
			return a && keyOf(a);
		},
		/** 押した所の国を当てる用意。false＝国の形が読めない */
		async arm(f: (key: string | null, at: [number, number]) => void): Promise<boolean> {
			await needLands().catch(() => {});
			if (lands.length) tap = f;
			return lands.length > 0;
		},
		disarm(): void {
			tap = null;
			over = null;
		},
		/** 押した点から国の形までの、画面での近さと大きさ */
		reach(c: QuizCountry, [lon, lat]: [number, number]): { px: number; size: number } | null {
			const shape = shapeOf(c.key),
				at = globe.projector().at,
				put = (x: number, y: number) => at(globe.place([x, y], 0)),
				from = put(lon, lat);
			return from && (shape || c.coord) ? reachOf(shape, put, from, c.coord) : null;
		},
		/** 押した所に赤い印 */
		mark(key: string | null, at: [number, number]): void {
			focus.outline((key && shapeOf(key)) || circle(at, 60), MARK);
		},
		clear(): void {
			turn++;
			clear();
		},
	};
}
