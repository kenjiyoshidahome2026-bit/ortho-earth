// 静岡県の点群（v2 の /pointcloud）：静岡市の広域表示（オルソ・地面の標高・円盤の束）と、県のオープンデータ（VIRTUAL SHIZUOKA）の図郭を選んで開く点群。
// 計測を選ぶ → 青い区画（4 km × 3 km）を押す → 図郭（400 m × 300 m）を押すと、点群が出る。もう一度押すと外れる。
import { dataLayers } from "../../data/index.ts";
import { Bunch, openCloud } from "../../drop/bunch.ts";
import type { Paint } from "../../drop/cloud.ts";
import { openTree, Relay } from "../../drop/open-tree.ts";
import type { Cluster } from "../../drop/swarm.ts";
import { fromPMTiles } from "../../drop/tiles.ts";
import { fit } from "../../drop/zone.ts";
import { make } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import { buildPanel, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { HF, blocksOf, sheetsOf } from "./bucket.ts";
import type { Sheet } from "./bucket.ts";
import { sheetAt, sheetBox, sheetRing, toLonLat, toPlane } from "./sheets.ts";
import "../rich.css";
import "./pointcloud.css";

const CREDIT = "VIRTUAL SHIZUOKA (Shizuoka Prefecture, CC BY 4.0)",
	/** 葵区の北部は 2022 年度の南アルプスの点群で埋めてある。その出典に求められている文言 */
	WIDE = `${CREDIT}; 2022 南アルプス：本成果の作成に当たっては、関東森林管理局長の承認を得て、航空レーザ計測データを使用した。（承認番号　5関治第142号-1）`,
	/** 円盤の束を出し始める、1 px の幅（m） */ NEAR = 4,
	BIG = 250e6;
/** 計測。2019 年と 2020 年の航空レーザは、同じ図郭に同じファイルなので、広い 2020 年だけ */
const SETS =
	"2025/LP/Original 2025/LP/Ground 2025/ALB/Original 2025/ALB/Ground 2022/LP/Ground 2021/LP/Original 2021/LP/Ground 2021/ALB/Ground 2021/MMS/Ground 2020/LP/Ground 2020/ALB/Ground 2020/MMS/Ground 2019/ALB/Ground 2019/MMS/Ground".split(
		" ",
	);
const WORDS: Record<string, string> = {
	LP: "Airborne laser",
	ALB: "Airborne bathymetric laser",
	MMS: "Mobile mapping (vehicle)",
	Original: "Original data",
	Ground: "Ground data",
};
const PAINTS: Record<Paint, string> = { rgb: "True colour (RGB)", height: "Height", class: "Classification", intensity: "Intensity" };
interface Open {
	sheet: Sheet;
	cloud: Cluster | null;
	stop: AbortController;
	share: number;
}

async function pointcloud({ globe, t, lang }: Page): Promise<void> {
	globe.setLight(false);
	const bunch = new Bunch(globe),
		data = dataLayers(globe),
		mb = (n: number): string => `${(n / 1e6).toLocaleString(lang, { maximumFractionDigits: 0 })} MB`,
		most = globe.lite ? 2 : 6,
		state = make("p", { role: "status" }),
		error = (e: unknown): string => String((e as Error)?.message ?? e);
	globe.setSwarm(bunch);

	// 広域表示
	const relay = new Relay();
	let wide = true,
		asked = false;
	const near = (): boolean => metersPerPixel(globe.view.zoom) <= NEAR,
		follow = (): void => {
			relay.on = wide && near() && !opened.size; // 開いた図郭の点と、同じ街が重なる
			if (relay.on && !asked) {
				asked = true;
				openTree(
					globe,
					{ tree: `${HF}equaltiles/2021-LP-Original/`, kind: "surfels", lift: 0 },
					{ small: globe.lite, credit: WIDE },
				).then(
					(s) => {
						relay.use(s);
						globe.redraw();
					},
					(e) => {
						state.textContent = error(e);
					},
				);
			}
			// 点群の建物と重なるので、地図の建物は伏せる
			globe.setBuildings(!relay.on && !opened.size);
		};
	const showWide = async (on: boolean): Promise<void> => {
		wide = on;
		follow();
		globe.redraw();
		if (!on) {
			globe.setMercator(null);
			return globe.setRelief(null);
		}
		void globe
			.setRelief({
				type: "raster",
				url: `${HF}raster/shizuoka-city-2021-dem.pmtiles`,
				encoding: "gsi",
				minZoom: 8,
				maxZoom: 17,
				credit: WIDE,
			})
			.catch((e: unknown) => console.warn(e));
		const photo = await fromPMTiles(`${HF}raster/shizuoka-city-2021-ortho.pmtiles`, t("Orthophoto 2021"));
		if (wide) globe.setMercator({ ...photo, credit: WIDE });
	};

	// 図郭
	const opened = new Map<string, Open>(),
		survey = make("select", {}, ...SETS.map((s) => make("option", { value: s, textContent: nameOf(s) }))),
		paint = make("select", {}, ...Object.entries(PAINTS).map(([value, s]) => make("option", { value, textContent: t(s) }))),
		hint = make("p", { textContent: t("Listing the map sheets…") }),
		list = make("div", { className: "sheets" }),
		clear = make("button", { type: "button", textContent: t("Remove all"), disabled: true }),
		outlines = make("input", { type: "checkbox", checked: true });
	survey.value = "2021/LP/Original";
	function nameOf(s: string): string {
		const [year, kind, part] = s.split("/");
		return `${year} · ${t(WORDS[kind])} · ${t(WORDS[part])}`;
	}
	let blocks = new Map<string, string>(),
		block = "",
		sheets: Sheet[] = [],
		turn = 0;
	const face = (code: string): { type: "Polygon"; coordinates: number[][][] } => ({
			type: "Polygon",
			coordinates: [sheetRing(sheetBox(code)!)],
		}),
		look = {
			kind: "polygons" as const,
			getPolygon: (d: { code: string }) => face(d.code),
			getFillColor: (d: { on?: boolean; big?: boolean }) =>
				d.on ? [255, 211, 77, 0] : d.big ? [255, 160, 80, 50] : [60, 130, 255, 45],
			getLineColor: (d: { on?: boolean }) => (d.on ? [255, 211, 77, 255] : [70, 140, 255, 220]),
			lineWidth: 1.4,
		},
		grid = data.addData([], look),
		cells = data.addData([], look);
	const draw = (): void => {
		void grid.setData([...blocks.keys()].filter((code) => code !== block).map((code) => ({ code })));
		void cells.setData(sheets.map((s) => ({ code: s.code, on: opened.has(s.url), big: !s.copc && s.size > BIG })));
		grid.setVisible(outlines.checked);
		cells.setVisible(outlines.checked);
		list.replaceChildren(
			...sheets.map((s) => {
				const o = opened.get(s.url);
				return make(
					"button",
					{ type: "button", ariaPressed: String(!!o), className: !s.copc && s.size > BIG ? "big" : "", onclick: () => toggle(s) },
					s.code,
					make("small", { textContent: o && !o.cloud ? `${Math.round(o.share * 100)}%` : (s.copc ? "COPC " : "") + mb(s.size) }),
				);
			}),
		);
		clear.disabled = !opened.size;
		follow();
	};
	const close = (url: string): void => {
		const o = opened.get(url);
		if (!o) return;
		opened.delete(url);
		o.stop.abort(new Error("closed"));
		if (o.cloud) bunch.drop(o.cloud);
	};
	function toggle(s: Sheet): void {
		if (opened.has(s.url)) close(s.url);
		else {
			// 古い物から外して、数を抑える
			while (opened.size >= most) close(opened.keys().next().value!);
			void show(s);
		}
		draw();
	}
	async function show(sheet: Sheet): Promise<void> {
		const o: Open = { sheet, cloud: null, stop: new AbortController(), share: 0 },
			[w, s, e, n] = sheetBox(sheet.code)!;
		opened.set(sheet.url, o);
		state.textContent = t("Opening $1…", sheet.code);
		try {
			const cloud = await openCloud(
				globe,
				sheet.url,
				{ crs: "EPSG:6676", paint: paint.value, near: toLonLat((w + e) / 2, (s + n) / 2) },
				{
					small: true, // いくつも同時に出すので、1 つずつの点を控える
					credit: CREDIT,
					signal: o.stop.signal,
					progress: (share) => {
						if (Math.round(share * 100) === Math.round(o.share * 100)) return;
						o.share = share;
						if (opened.get(sheet.url) === o) draw();
					},
				},
			);
			if (opened.get(sheet.url) !== o) return cloud.destroy();
			o.cloud = cloud;
			bunch.add(cloud);
			state.textContent = `${sheet.code}: ${cloud.info.count.toLocaleString(lang)}`;
			draw();
		} catch (e) {
			if (o.stop.signal.aborted) return;
			opened.delete(sheet.url);
			state.textContent = `${sheet.code}: ${error(e)}`;
			draw();
		}
	}
	async function enter(code: string, fly = true): Promise<void> {
		const my = ++turn;
		hint.textContent = t("Listing the map sheets…");
		try {
			const l = await sheetsOf(survey.value, blocks.get(code)!);
			if (my !== turn) return;
			block = code;
			sheets = l;
			hint.textContent = `${t("$1: $2 sheets.", code, l.length)} ${t("Click a sheet (400 m × 300 m) on the map or in the list. Orange ones are large downloads.")}`;
			draw();
			const [w, s, e, n] = sheetBox(code)!;
			if (fly) void globe.flyTo({ ...fit([...toLonLat(w, s), ...toLonLat(e, n)], innerWidth, innerHeight), pitch: 0, bearing: 0 });
		} catch (e) {
			if (my === turn) hint.textContent = t("Could not list the data: $1", error(e));
		}
	}
	async function choose(): Promise<void> {
		const my = ++turn;
		block = "";
		sheets = [];
		blocks = new Map();
		hint.textContent = t("Listing the map sheets…");
		draw();
		try {
			const b = await blocksOf(survey.value);
			if (my !== turn) return;
			blocks = b;
			hint.textContent = `${t("$1 blocks.", b.size)} ${t("Click a blue block (4 km × 3 km) on the map to list its sheets.")}`;
			draw();
		} catch (e) {
			if (my === turn) hint.textContent = t("Could not list the data: $1", error(e));
		}
	}
	survey.onchange = () => void choose();
	paint.onchange = () => {
		const again = [...opened.values()].map((o) => o.sheet);
		for (const s of again) {
			close(s.url);
			void show(s);
		}
		draw();
	};
	clear.onclick = () => {
		for (const url of [...opened.keys()]) close(url);
		state.textContent = "";
		draw();
	};
	outlines.onchange = draw;
	globe.claim((x, y) => {
		const at = globe.unproject(x, y);
		if (!at || !outlines.checked) return;
		const [e, n] = toPlane(at[0], at[1]),
			code = sheetAt(e, n, "500"),
			big = sheetAt(e, n, "5000"),
			s = sheets.find((s) => s.code === code);
		if (s) toggle(s);
		else if (big && big !== block && blocks.has(big)) void enter(big);
	});
	globe.on("move", follow);

	const check = make("input", { type: "checkbox", checked: true, onchange: () => void showWide(check.checked) });
	buildPanel(
		t("Shizuoka City point cloud data"),
		t,
		make("h2", { textContent: t("1. Shizuoka City at a glance") }),
		make("label", {}, check, t("Show the Shizuoka City overview")),
		make("small", {
			textContent: t(
				"Orthophoto, terrain and splats of the whole city, prepared in advance from the prefecture's surveys. Just move the map.",
			),
		}),
		make("h2", { textContent: t("2. Open map sheets (whole prefecture)") }),
		survey,
		hint,
		list,
		make("label", {}, outlines, t("Show block and sheet outlines")),
		make("label", {}, t("Colour"), paint),
		state,
		make("div", { className: "row" }, clear),
		make(
			"p",
			{},
			make(
				"small",
				{},
				`${t("Data")}: `,
				make("a", {
					href: "https://registry.opendata.aws/virtual_shizuoka/",
					target: "_blank",
					rel: "noopener",
					textContent: "VIRTUAL SHIZUOKA",
				}),
				` (${t("Shizuoka Prefecture")}, CC BY 4.0)`,
			),
		),
	).classList.add("rich", "pointcloud");
	bunch.add(relay);
	const over = showWide(true).catch((e: unknown) => {
		state.textContent = error(e);
	});
	await choose();
	Object.assign(window, { cloudPage: { enter, opened, bunch, over }, pointcloudReady: true });
}
void startPage(
	"pointcloud/{lang}.json",
	{ card: false, planets: false, view: { lon: 138.4, lat: 35.02, zoom: 11.4, pitch: 40 } },
	pointcloud,
);
