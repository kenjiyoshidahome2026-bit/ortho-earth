// ファイルを開く口：地図に落とすか、設定の画面のボタンで選ぶ。読むのは worker（初めて開いた時に読み込む）。開けるのは 1 つで、次を開くと入れ替わる（V2 と同じ）。
import { make } from "../kit/make.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Local } from "../src/overlay.ts";
import type { Model } from "../src/glb.ts";
import type { V3 } from "../src/math.ts";
import type { Mercator } from "../src/mercator.ts";
import type { Globe, Solid } from "../src/globe.ts";
import { KINDS, wishOf } from "./pack.ts";
import type { Dress } from "./pack.ts";
import { nameOf, remote } from "./remote.ts";
import type { Box } from "./service.ts";
import { Cluster, Splat } from "./swarm.ts";
import type { CloudReport } from "./swarm.ts";
import { Tileset } from "./tileset.ts";
import type { TreeReport } from "./tileset.ts";
import type { TreeAsk } from "./tree.ts";
import type { Note } from "./note.ts";
import type { Notes } from "./notes.ts";
import { danceFor } from "./dance.ts";
import { Handles, holdModel, holdPhoto } from "./handles.ts";
import type { Held } from "./handles.ts";
import type { Crowd } from "./crowd.ts";
import { Player } from "./play.ts";
import type { Timed } from "./track.ts";
import type { Script } from "./scenes.ts";
import type { Stage } from "./stage.ts";
import { gridWishOf, lookOf } from "./grid.ts";
import type { GridWish, Mode } from "./grid.ts";
import { Voxels, clockOf } from "./voxels.ts";
import type { Ask, Report } from "./worker.ts";

const JA: Record<string, string> = {
	"Open a file": "ファイルを開く",
	"Close {0}": "{0} を閉じる",
	"Drop GIS files here": "GIS ファイルをここに落とす",
	"Reading {0}…": "{0} を読んでいます…",
	"{0}: {1} features": "{0}：{1} 件",
	"{0}: map tiles, zoom {1} to {2}": "{0}：地図のタイル（ズーム {1}〜{2}）",
	"Could not open {0}: {1}": "{0} を開けませんでした：{1}",
	"{0}: {1} features (nearby ones are read as you move)": "{0}：{1} 件（見ている所の分だけを読みます）",
	"{0}: too many features here. Zoom in to load them": "{0}：この範囲は件数が多すぎます。寄ると読み込みます",
	"{0}: loading the features here…": "{0}：この範囲を読んでいます…",
	"this kind of file is not supported yet": "この種類のファイルには、まだ対応していません",
	"{0}: a picture on the map": "{0}：絵を地図に置きました",
	"{0}: a 3D model on the map": "{0}：3D 模型を地図に置きました",
	"{0}: a 3D model on the map, without some of its pictures": "{0}：3D 模型を地図に置きました（読めない絵は、色だけで描きます）",
	"the model needs other files; put everything in one .glb": "この模型は別のファイルも要ります。1 つの .glb にまとめてください",
	"the model has no triangles": "模型に三角形が入っていません",
	"this TIFF does not say where on Earth it is": "この TIFF には、地球のどこかを示す情報が入っていません",
	"its coordinate system is not supported": "この座標系には、まだ対応していません",
	"its tiles are not on the usual Web Mercator grid": "タイルの並びが Web メルカトルの決まった形ではありません",
	"there is nothing to draw in it": "描ける図形が入っていません",
	"the file is broken, or not what its name says": "壊れているか、名前と中身が合っていません",
	"{0}: 3D tiles, read as you move": "{0}：3D のタイル（見ている所の分だけを読みます）",
	"it is not a 3D Tiles tileset": "3D Tiles の tileset.json ではありません",
	"this kind of I3S layer is not supported (only 3D objects and integrated meshes, I3S 1.6 or later)":
		"この種類の I3S の層には対応していません（読めるのは、I3S 1.6 以降の 3D オブジェクトと統合メッシュ）",
	"Points as": "点の見せ方",
	Dots: "点",
	"Heat map": "混み具合の色",
	Groups: "まとめた丸",
	"{0} points": "{0} 点",
	"Move or resize": "動かす・大きさを変える",
	Resize: "大きさ",
	Rotate: "回す",
	Move: "動かす",
	"Move this corner": "この角を動かす",
	Done: "終わる",
	Play: "再生",
	Pause: "一時停止",
	Animation: "動き",
	"{0}: a show in {1} scenes": "{0}：{1} 場面の台本を上演します",
	"there are no scenes in it": "場面が 1 つも書かれていません",
	"{0}: a 3D grid, {1}, {2} to {3}{4}": "{0}：格子データ（{1}、{2}〜{3}{4}）",
	" (the first {0} of {1} times)": "（全 {1} コマのうち、初めの {0} コマ）",
	Variable: "変数",
	Look: "見せ方",
	"Colour by": "色分け",
	"Original colours": "元の色",
	"Style file": "スタイルの指定",
	"Could not use the style: {0}": "スタイルを使えませんでした：{0}",
	Fog: "霧",
	Blocks: "升",
	Surface: "値の等しい面",
	"NetCDF-4 (HDF5) cannot be read yet; convert it with nccopy -k classic in.nc out.nc":
		"NetCDF-4（HDF5）はまだ読めません。nccopy -k classic in.nc out.nc で変換してください",
	"its values are not on a latitude and longitude grid": "緯度・経度の格子に並んだデータではありません",
	"there is no grid of values in it": "描ける格子の値が入っていません",
	"this Zarr is packed in a way that cannot be read ({0})": "この Zarr の縮め方（{0}）には対応していません",
	"this Zarr has no list of its contents; add &variable=NAME to this page's address":
		"この Zarr には中身の一覧がありません。頁の URL に &variable=変数名 を付けてください",
	"{0}: a Gaussian splat scene, {1} splats": "{0}：ガウシアンスプラット（{1} 個）",
	"the .ply is a mesh, not a Gaussian splat": "この .ply は面の模型で、ガウシアンスプラットではありません",
	"{0}: a point cloud, {1} points": "{0}：点群（{1} 点）",
	"{0}: a point cloud, {1} points. The file has no coordinate system, so it is placed in Japan's plane rectangular zone {2} (EPSG:{3})":
		"{0}：点群（{1} 点）。座標系が書かれていないので、平面直角座標の {2} 系（EPSG:{3}）として置きました",
	"the file has no coordinate system. Look at its place on the map first, or add ?crs=EPSG:6677 to this page's address":
		"座標系が書かれていません。先に地図でその場所の近くを表示してから開くか、この頁の URL に ?crs=EPSG:6677 のように付けてください",
	"too many points; convert it to COPC (.copc.laz)": "点が多すぎます。COPC（.copc.laz）に変換すると開けます",
};
/** 範囲が画面に収まる視点（3 割の余白）。引きすぎると地図でなくなり、寄りすぎると周りが分からない */
export function fit(
	[w, s, e, n]: [number, number, number, number],
	width: number,
	height: number,
	most = 17,
): { lon: number; lat: number; zoom: number } {
	const lat = (s + n) / 2,
		meters = Math.max(((e - w) * 111320 * Math.cos((lat * Math.PI) / 180)) / width, ((n - s) * 111320) / height, 1e-3) * 1.3;
	return { lon: (w + e) / 2, lat, zoom: Math.min(most, Math.max(3.6, Math.log2(metersPerPixel(0) / meters))) };
}
/** 図形と軌跡の両方が収まる視点。人工衛星のように高い所を飛ぶ物は、地球ごと見える所まで引く */
export function fitAll(
	l: { bounds: Local["bounds"] } | undefined,
	t: Timed | undefined,
	width: number,
	height: number,
): ReturnType<typeof fit> {
	const b = [l?.bounds, t?.bounds]
			.filter((b) => !!b)
			.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]),
		v = fit(b, width, height);
	return t && t.high > 1e5 ? { ...v, lat: 0, zoom: 1.2 } : { ...v, lon: ((v.lon + 540) % 360) - 180 };
}
/** タイルの範囲が収まる視点。世界全体なら動かない（null）。束の一番粗い段が出る所までは寄る */
export const fitTiles = (m: Mercator, width: number, height: number): ReturnType<typeof fit> | null => {
	if (!m.bounds) return null;
	const v = fit(m.bounds, width, height);
	return { ...v, zoom: Math.min(17, Math.max(v.zoom, m.minZoom - 1.5)) };
};

/** 開く口。stay＝視点を動かさない */
export interface Openers {
	/** 落ちて来たファイルを、順に開く。at＝落ちた所 */ drop(files: File[], at?: [number, number]): Promise<void>;
	/** 手元のファイル。dress＝頁の道具が決める見た目 */ file(f: File, stay: boolean, dress?: Dress): Promise<void>;
	/** 開いているファイルを閉じる */ shut(): void;
	/** 編集の間は、落ちたファイルを受けない（編集する道具が受ける） */ hold(on: boolean): void;
	cloud(copc: string, credit: string | undefined, stay: boolean): Promise<void>;
	/** ファイルかフィーチャーサービス。at＝模型を置く所と、向き・倍率 */ url(
		url: string,
		at: { lon: number; lat: number; heading: number; scale: number } | null,
		stay: boolean,
	): Promise<void>;
	/** 3D Tiles の tileset.json か I3S の SceneServer */ tree(ask: TreeAsk, credit: string | undefined, stay: boolean): Promise<void>;
}
type Remote =
	| { name: string; tree: TreeAsk; credit?: string; stay: boolean }
	| { name: string; copc: string; credit?: string; stay: boolean }
	| { name: string; g: string; spot: Parameters<Openers["url"]>[1]; stay: boolean };
/** Cesium のスタイル（?t3dstyle=） */
const getStyle = async (spec: string): Promise<unknown> => {
	const r = await fetch(remote(spec, location.href), { credentials: "omit", referrerPolicy: "no-referrer" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return r.json();
};
export function buildDrop(
	row: HTMLElement,
	globe: Globe,
	lang: string,
	/** 画面の下の知らせ */ say: (text: string) => void,
	/** 設定の画面を閉じる */ back: () => void,
): Openers {
	const t = (s: string, ...v: unknown[]): string => ((lang === "ja" && JA[s]) || s).replace(/\{(\d)\}/g, (_, i) => String(v[+i]));
	const input = make("input", { type: "file", hidden: true }),
		open = make("button", { type: "button", textContent: t("Open a file") }),
		shut = make("button", { type: "button", hidden: true }),
		lift = make("button", { type: "button", hidden: true }),
		nudge = make("button", { type: "button", hidden: true, textContent: t("Move or resize") }),
		grids = make("span", { className: "grids", hidden: true }),
		zone = make("div", { id: "dropzone", hidden: true, textContent: t("Drop GIS files here") });
	row.replaceChildren(input, open, shut, lift, nudge, grids);
	document.body.append(zone);
	let worker: Worker | null = null,
		wait: ReturnType<typeof setTimeout> | undefined;
	const tell = (text: string, stay = false): void => {
		clearTimeout(wait);
		say(text);
		if (!stay) wait = setTimeout(() => say(""), 5000);
	};
	const stop = (): void => {
		worker?.terminate();
		worker = null;
	};
	/** 直せる写真か模型と、出ている取っ手 */ let held: (Held & { stop?(): void }) | null = null,
		handles: Handles | null = null;
	const grip = (): void => {
			handles?.close();
			if (held)
				handles = new Handles(globe, held, t, () => {
					handles = null;
				});
		},
		hold = (h: typeof held, now = true): void => {
			handles?.close();
			handles = null;
			held?.stop?.();
			held = h;
			nudge.hidden = !h;
			if (now) grip();
		};
	/** 点だけのファイルの、別の見せ方 */ let crowd: Crowd | null = null,
		thrown = 0;
	const crowded = (l: Local): void => {
		const pick = make("select", { ariaLabel: t("Points as") }),
			label = make("label", { textContent: t("Points as") + " " }),
			blank: Local = {
				name: l.name,
				count: l.count,
				points: l.points,
				bounds: l.bounds,
				credit: l.credit,
				levels: [{ upTo: Infinity, file: new Blob([]) }],
			};
		let shown = l,
			read: ReturnType<typeof import("./groups.ts").pointsIn> | null = null;
		pick.replaceChildren(
			...[
				["dots", "Dots"],
				["heat", "Heat map"],
				["groups", "Groups"],
			].map(([value, s]) => make("option", { value, textContent: t(s) })),
		);
		label.append(pick);
		grids.replaceChildren(label);
		grids.hidden = false;
		pick.onchange = async () => {
			const how = pick.value,
				mine = ++thrown;
			crowd?.close();
			crowd = null;
			globe.setSwarm(null);
			const to = (x: Local): void => {
				if (shown !== x) globe.setLocal((shown = x));
			};
			if (how === "dots") return to(l);
			try {
				const [{ Crowd, Heat }, { pointsIn }] = await Promise.all([import("./crowd.ts"), import("./groups.ts")]),
					p = await (read ??= pointsIn(l));
				if (mine !== thrown || globe.local !== shown) return;
				to(blank);
				if (how === "heat") globe.setSwarm(new Heat(globe, p));
				else crowd = new Crowd(globe, p, l.name, (n) => t("{0} points", n.toLocaleString(lang)));
			} catch (e) {
				tell(t("Could not open {0}: {1}", l.name, String((e as Error)?.message ?? e)));
			}
		};
	};
	/** 開いたファイルの、模型と浮かせた面 */ let solids: Solid[] = [],
		model = "";
	/** 開いた注釈 */ let notes: Notes | null = null;
	/** 動く模型と、その棒 */ let dance: { close(): void } | null = null;
	let unfollow: (() => void) | null = null;
	const put = (
		local: Local | null,
		up: { center: V3; model: Model }[] = [],
		/** サービスを追う間は、追うのを止めない */ on = false,
	): void => {
		if (!on) {
			unfollow?.();
			unfollow = null;
		}
		thrown++;
		crowd?.close();
		crowd = null;
		if (held && !held.stop) hold(null);
		for (const s of solids) s.remove();
		notes?.close();
		notes = null;
		dance?.close();
		dance = null;
		model = "";
		globe.setSwarm(null);
		globe.setLocal(local);
		solids = up.map((u) => globe.addSolid(u.model, { center: u.center }, true));
	};
	const annotate = async (l: Local | undefined, list: Note[] | undefined): Promise<void> => {
		if (!l || !list) return;
		const { Notes } = await import("./notes.ts");
		if (globe.local === l) notes = new Notes(globe, l.name, list);
	};
	const player: Player = new Player(globe, lang, () => {
		put(null);
		show();
	});
	/** 上演中の台本 */ let stage: Stage | null = null;
	const act = (script: Script, name: string): Promise<void> =>
		import("./stage.ts").then(({ Stage }) => {
			if (worker) return;
			stage?.close();
			stage = new Stage(globe, script, name, lang, () => {
				stage = null;
			});
			tell(t("{0}: a show in {1} scenes", name, script.steps.length));
		});
	/** 開いている格子の、見せ方と変数を選ぶ欄 */ const choose = (v: Voxels, again: (variable: string) => void): void => {
		const pick = (label: string, l: [string, string][], now: string, f: (v: string) => void): HTMLElement => {
			const s = make("select", { ariaLabel: t(label) });
			s.replaceChildren(...l.map(([value, textContent]) => make("option", { value, textContent })));
			s.value = now;
			s.onchange = () => f(s.value);
			const b = make("label", { textContent: t(label) + " " });
			b.append(s);
			return b;
		};
		grids.replaceChildren(
			pick(
				"Look",
				[
					["volume", t("Fog")],
					["blocks", t("Blocks")],
					["iso", t("Surface")],
				],
				v.mode,
				(m) => {
					v.mode = m as Mode;
				},
			),
			...(v.grid.vars.length > 1
				? [
						pick(
							"Variable",
							v.grid.vars.map((n) => [n, n]),
							v.grid.vars[0],
							again,
						),
					]
				: []),
		);
	};
	/** 3D Tiles の、色分けに使う属性を選ぶ欄。数で塗っている間は、色の幅も出す */ const tinted = (s: Tileset, styled: unknown): void => {
		s.told = (why) => {
			if (globe.swarm !== s) return;
			if (why) {
				styled = undefined;
				tell(t("Could not use the style: {0}", why.replace(/^style: /, "")));
			}
			const { names, range } = s.legend,
				now = (s.scheme && ("by" in s.scheme ? "." + s.scheme.by : "style")) || "";
			if (!names.length && !styled) return;
			const pick = make("select", { ariaLabel: t("Colour by") }),
				label = make("label", { textContent: t("Colour by") + " " }),
				n = (v: number): string => v.toLocaleString(lang, { maximumSignificantDigits: 4 });
			pick.replaceChildren(
				make("option", { value: "", textContent: t("Original colours") }),
				...(styled ? [make("option", { value: "style", textContent: t("Style file") })] : []),
				...names.map((k) => make("option", { value: "." + k, textContent: k })),
			);
			pick.value = now;
			pick.onchange = () =>
				s.paint(pick.value === "" ? null : pick.value === "style" ? { style: styled } : { by: pick.value.slice(1) });
			label.append(pick);
			const bar = make("span", { className: "ramp" });
			if (range) bar.append(n(range[0]), make("i", {}), n(range[1]));
			grids.replaceChildren(label, ...(range ? [bar] : []));
			grids.hidden = false;
		};
		if (styled) s.paint({ style: styled });
		s.told();
	};
	const show = (): void => {
		grids.hidden = !(
			(globe.local?.points && !followed && !player.timed && grids.childElementCount) ||
			globe.swarm instanceof Voxels ||
			(globe.swarm instanceof Tileset && (globe.swarm.legend.names.length || globe.swarm.scheme))
		);
		const name = globe.local?.name ?? player.timed?.name ?? (model || followed);
		shut.hidden = !name;
		shut.textContent = name ? t("Close {0}", name) : "";
		const m = globe.mercator;
		lift.hidden = !m;
		lift.textContent = m ? t("Close {0}", m.name) : "";
	};
	const go = (v: { lon: number; lat: number; zoom: number }): void => {
		const to = { ...v, pitch: 0, bearing: 0 };
		void (globe.body === "earth" ? globe.flyTo(to) : globe.goTo("earth", to));
	};
	/** 追っているサービスの名前 */ let followed = "";
	const seen = (): Box | null => {
		// 画面の縁と中の地点を囲む。球の外が見える＝決まらない
		const { lon } = globe.view;
		if (globe.body !== "earth" || globe.view.zoom < 3) return null;
		let b: Box = [lon, 90, lon, -90];
		for (let j = 0; j <= 4; j++)
			for (let i = 0; i <= 4; i++) {
				const p = globe.unproject((innerWidth * i) / 4, (innerHeight * j) / 4);
				if (!p) {
					if (globe.view.pitch < 30) return null;
					continue;
				}
				const x = lon + ((((p[0] - lon + 540) % 360) + 360) % 360) - 180;
				b = [Math.min(b[0], x), Math.min(b[1], p[1]), Math.max(b[2], x), Math.max(b[3], p[1])];
			}
		if (b[1] > b[3] || b[2] - b[0] > 180) return null;
		const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;
		return [wrap(b[0]), b[1], wrap(b[2]), b[3]];
	};
	const follow = (w: Worker, m: Extract<Report, { type: "follow" }>): void => {
		worker = null;
		put(null);
		player.show(null);
		followed = m.name;
		let last = "",
			open = true;
		const all: Box | null = m.count !== null && m.count <= 100000 ? m.bounds : null;
		const ask = (): void => {
			const see = seen() ?? all,
				{ zoom } = globe.view,
				key = JSON.stringify([see?.map((v) => v.toFixed(4)), Math.floor(zoom)]);
			if (key === last) return;
			last = key;
			if (see) tell(t("{0}: loading the features here…", m.name), true);
			w.postMessage({ see, zoom } satisfies Ask);
		};
		const off = globe.on("idle", ask);
		unfollow = () => {
			open = false;
			off();
			w.terminate();
			followed = "";
			say("");
		};
		w.onerror = (e) => tell(t("Could not open {0}: {1}", m.name, e.message));
		w.onmessage = ({ data: r }: MessageEvent<Report>) => {
			if (!open) return;
			if (r.type === "far") return tell(t("{0}: too many features here. Zoom in to load them", m.name), true);
			if (r.type === "near") return tell("");
			if (r.type === "error") {
				last = "";
				return tell(t("Could not open {0}: {1}", m.name, r.message));
			}
			if (r.type === "view") {
				put(r.local ?? null, r.lifted, true);
				show();
				tell(t("{0}: {1} features (nearby ones are read as you move)", m.name, count(r.count)));
			}
		};
		show();
		ask();
	};
	const small = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches,
		count = (n: number): string => n.toLocaleString(lang);
	const read = (
		file: File | Remote,
		at?: [number, number],
		/** 格子の、選び直した変数 */ variable?: string,
		still = false,
		dress?: Dress,
	): Promise<void> =>
		new Promise((done) => {
			const called = dress?.name ?? file.name;
			stop();
			stage?.close();
			stage = null;
			const failed = (why: string) => {
				stop();
				tell(t("Could not open {0}: {1}", called, why));
				done();
			};
			if (file instanceof File && !KINDS.test(file.name)) return failed(t("this kind of file is not supported yet"));
			tell(t("Reading {0}…", called), true);
			const w = (worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
			w.onerror = (e) => failed(e.message || "worker");
			w.onmessage = ({ data: m }: MessageEvent<Report>) => {
				if (w !== worker) return done();
				if (m.type === "progress") return tell(t("Reading {0}…", called) + ` ${Math.round(m.share * 100)}%`, true);
				if (m.type === "error")
					return failed(
						m.message === "not a 3D Tiles tileset"
							? t("it is not a 3D Tiles tileset")
							: /I3S/.test(m.message)
								? t("this kind of I3S layer is not supported (only 3D objects and integrated meshes, I3S 1.6 or later)")
								: m.message === "NetCDF-4"
									? t("NetCDF-4 (HDF5) cannot be read yet; convert it with nccopy -k classic in.nc out.nc")
									: /^(no coordinates|grid order)$/.test(m.message)
										? t("its values are not on a latitude and longitude grid")
										: m.message === "no grid"
											? t("there is no grid of values in it")
											: m.message.startsWith("no list in the Zarr")
												? t("this Zarr has no list of its contents; add &variable=NAME to this page's address")
												: m.message.startsWith("Zarr ")
													? t("this Zarr is packed in a way that cannot be read ({0})", m.message.slice(5))
													: m.message === "no scenes"
														? t("there are no scenes in it")
														: m.message === "no CRS"
															? t(
																	"the file has no coordinate system. Look at its place on the map first, or add ?crs=EPSG:6677 to this page's address",
																)
															: /too many points/.test(m.message)
																? t("too many points; convert it to COPC (.copc.laz)")
																: /no EPSG|no georeference/.test(m.message)
																	? t("this TIFF does not say where on Earth it is")
																	: /unsupported CRS/.test(m.message)
																		? t("its coordinate system is not supported") +
																			(m.message
																				.match(/ \(?(EPSG:\d+)/)?.[1]
																				.replace(/^/, "（")
																				.concat("）") ?? "")
																		: /is a mesh/.test(m.message)
																			? t("the .ply is a mesh, not a Gaussian splat")
																			: m.message === "outside files"
																				? t(
																						"the model needs other files; put everything in one .glb",
																					)
																				: /triangles/.test(m.message)
																					? t("the model has no triangles")
																					: m.message === "tile grid"
																						? t(
																								"its tiles are not on the usual Web Mercator grid",
																							)
																						: m.message === "no shapes"
																							? t("there is nothing to draw in it")
																							: /could not decode|JSON/.test(m.message)
																								? t(
																										"the file is broken, or not what its name says",
																									)
																								: m.message,
					);
				const stay = still || ("stay" in file && file.stay);
				if (m.type === "scenes") {
					stop();
					return void act(m.script, m.script.title || m.name).then(done, (e) => failed(String(e)));
				}
				if (m.type === "follow") {
					follow(w, m);
					if (!stay && m.bounds) go(fit(m.bounds, innerWidth, innerHeight, 14));
					return done();
				}
				if (m.type === "tiles") {
					stop();
					hold(null);
					globe.setMercator(m.tiles);
					if (m.photo) {
						const { file: f, corners } = m.photo;
						void holdPhoto(globe, f, m.tiles.name, corners, () => handles?.place()).then(
							(h) => {
								if (globe.mercator === m.tiles) hold(h, !stay);
							},
							(e) => console.warn(e),
						);
					}
					if (m.local || m.timed) {
						put(m.local ?? null, m.lifted);
						player.show(m.timed ?? null);
						void annotate(m.local, m.notes);
					}
					show();
					tell(
						/\.(pmtiles|mbtiles|gpkg)$/i.test(file.name)
							? t("{0}: map tiles, zoom {1} to {2}", m.tiles.name, m.tiles.minZoom, m.tiles.maxZoom)
							: t("{0}: a picture on the map", m.tiles.name),
					);
					const v = fitTiles(m.tiles, innerWidth, innerHeight);
					if (m.tour) return void act(m.tour, m.tour.title || file.name).then(done, (e) => failed(String(e)));
					if (v && !stay) go(v);
					return done();
				}
				if (m.type === "model") {
					stop();
					player.show(null);
					put(null);
					const { model: q } = m;
					model = q.name;
					solids = [globe.addSolid(q.model, { at: q.at, height: q.height, turn: q.turn })];
					globe.setOverlays(true);
					hold(holdModel(solids[0], q), !stay && !q.own);
					if (q.rig) dance = danceFor(globe, solids[0], q.rig, q.size, q.at, t);
					show();
					tell(t(q.plain ? "{0}: a 3D model on the map, without some of its pictures" : "{0}: a 3D model on the map", q.name));
					const d = q.size / 2 / 111320,
						w = d / Math.cos((q.at[1] * Math.PI) / 180);
					if (!stay) go({ ...fit([q.at[0] - w, q.at[1] - d, q.at[0] + w, q.at[1] + d], innerWidth, innerHeight, 20) });
					return done();
				}
				if (m.type === "splats") {
					stop();
					return void import("./splat-draw.ts").then(
						({ veilFor }) => {
							if (worker) return done(); // 次のファイルを開き始めた
							player.show(null);
							put(null);
							const v = veilFor(globe),
								mesh = v.add(m.splats),
								{ r } = mesh,
								d = r / 111320,
								w = d / Math.cos((m.at[1] * Math.PI) / 180);
							model = m.name;
							globe.setSwarm(new Splat(globe, v, mesh, m.at, m.credit));
							show();
							tell(t("{0}: a Gaussian splat scene, {1} splats", m.name, count(mesh.count)));
							if (!stay) go(fit([m.at[0] - w, m.at[1] - d, m.at[0] + w, m.at[1] + d], innerWidth, innerHeight, 21));
							done();
						},
						(e) => failed(String(e)),
					);
				}
				if (m.type === "grid") {
					stop();
					return void import("./grid-draw.ts").then(
						({ gridVeil }) => {
							if (worker) return done();
							const { grid: g } = m,
								look = lookOf(new URLSearchParams(location.search)),
								old = globe.swarm;
							if (variable && old instanceof Voxels) look.mode = old.mode;
							player.show(null);
							put(null);
							const v = new Voxels(globe, gridVeil(globe, look), g, lang),
								n = (x: number): string => x.toLocaleString(lang, { maximumSignificantDigits: 4 });
							model = g.name;
							globe.setSwarm(v);
							globe.setOverlays(true);
							player.show(clockOf(g));
							choose(v, (name) => void read(file, at, name));
							show();
							tell(
								g.rgba
									? g.name
									: t(
											"{0}: a 3D grid, {1}, {2} to {3}{4}",
											g.name,
											g.what,
											n(g.range[0]),
											n(g.range[1]),
											g.units && " " + g.units,
										) +
											(g.times && !gridWish.frames && g.times.length < g.all
												? t(" (the first {0} of {1} times)", g.times.length, g.all)
												: ""),
							);
							if (!stay && !variable)
								go(
									g.bounds[2] - g.bounds[0] > 180
										? { lon: globe.view.lon, lat: globe.view.lat, zoom: 1.6 }
										: { ...fit(g.bounds, innerWidth, innerHeight, 18) },
								);
							done();
						},
						(e) => failed(String(e)),
					);
				}
				if (m.type === "cloud") {
					// 節を読み続けるので、worker は片付けずに渡す
					worker = null;
					player.show(null);
					put(null);
					const { info: i } = m,
						c = new Cluster(globe, w, i, m.root, small, "copc" in file ? file.credit : undefined);
					w.onmessage = ({ data }: MessageEvent<CloudReport>) => c.heard(data);
					w.onerror = (e) => console.warn(e.message);
					model = i.name;
					globe.setSwarm(c);
					show();
					tell(
						i.guess
							? t(
									"{0}: a point cloud, {1} points. The file has no coordinate system, so it is placed in Japan's plane rectangular zone {2} (EPSG:{3})",
									i.name,
									count(i.count),
									i.guess,
									6668 + i.guess,
								)
							: t("{0}: a point cloud, {1} points", i.name, count(i.count)),
					);
					if (!stay) go(fit(i.bounds, innerWidth, innerHeight, 18));
					return done();
				}
				if (m.type === "tree") {
					worker = null;
					player.show(null);
					put(null);
					const { info: i } = m,
						s = new Tileset(
							globe,
							w,
							i,
							m.first,
							small,
							lookOf(new URLSearchParams(location.search)),
							lang,
							"tree" in file ? file.credit : "g" in file ? new URL(file.g).host : undefined,
						);
					w.onmessage = ({ data }: MessageEvent<TreeReport>) => s.heard(data);
					w.onerror = (e) => console.warn(e.message);
					model = i.name;
					globe.setSwarm(s);
					tinted(s, undefined);
					show();
					const look = new URLSearchParams(location.search).get("t3dstyle");
					if (look)
						void getStyle(look).then(
							(j) => {
								if (globe.swarm === s) tinted(s, j);
							},
							(e) => tell(t("Could not use the style: {0}", String(e?.message ?? e))),
						);
					tell(t("{0}: 3D tiles, read as you move", i.name));
					if (!stay && i.bounds) go(fit(i.bounds, innerWidth, innerHeight, 18));
					return done();
				}
				if (m.type !== "done") return;
				stop();
				put(m.local ?? null, m.lifted);
				player.show(m.timed ?? null, m.moments);
				void annotate(m.local, m.notes);
				grids.replaceChildren();
				if (m.local && (m.local.points ?? 0) > 1 && !m.timed && !m.moments && !m.notes) crowded(m.local);
				show();
				tell(
					t(
						"{0}: {1} features",
						called,
						(
							(m.local?.count ?? 0) + (m.timed ? m.timed.tracks.length + m.timed.stills.length + m.timed.arcs.length : 0)
						).toLocaleString(lang),
					),
				);
				if (m.tour) return void act(m.tour, m.tour.title || file.name).then(done, (e) => failed(String(e)));
				if (!stay) go(fitAll(m.local, m.timed, innerWidth, innerHeight));
				done();
			};
			const v = globe.view,
				q = new URLSearchParams(location.search),
				cloud = { crs: q.get("crs"), paint: q.get("points"), near: at ?? ([v.lon, v.lat] as [number, number]) };
			const width = (metersPerPixel(v.zoom) * innerWidth) / 2,
				wish = wishOf(q),
				gridWish: GridWish = { ...gridWishOf(q), ...(variable && { variable, range: null }) };
			if ("tree" in file) return w.postMessage({ ...file.tree, grid: gridWish } satisfies Ask);
			if ("copc" in file) return w.postMessage({ copc: file.copc, cloud } satisfies Ask);
			if ("g" in file) {
				const { spot: s } = file;
				return w.postMessage({
					g: file.g,
					at: s ? [s.lon, s.lat] : [v.lon, v.lat],
					placed: !!s,
					heading: s?.heading ?? 0,
					scale: s?.scale ?? 1,
					width,
					small,
					wish,
					cloud,
					grid: gridWish,
				} satisfies Ask);
			}
			w.postMessage({
				file,
				dress,
				cloud,
				at: at ?? [v.lon, v.lat],
				dropped: !!at,
				width,
				small,
				wish,
				grid: gridWish,
			} satisfies Ask);
		});
	const all = async (files: File[], at?: [number, number]): Promise<void> => {
		for (const f of files) await read(f, at);
	}; // 順に読み、最後の 1 つが残る
	open.onclick = () => input.click();
	input.onchange = () => {
		back();
		void all([...input.files!]);
		input.value = "";
	};
	globe.on("sky", show);
	let away = false;
	const close = (): void => {
		stop();
		put(null);
		player.show(null);
		show();
	};
	shut.onclick = close;
	lift.onclick = () => {
		if (held?.stop) hold(null);
		globe.setMercator(null);
		show();
	};
	nudge.onclick = () => {
		back();
		grip();
	};
	globe.on("body", show);
	show(); // URL で敷いたタイルも、ここで外せる
	let depth = 0;
	const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files"),
		on = (type: "dragenter" | "dragover" | "dragleave" | "drop", f: (e: DragEvent) => void) =>
			addEventListener(type, (e) => {
				if (!away && files(e)) {
					e.preventDefault();
					f(e);
				}
			});
	on("dragenter", () => {
		depth++;
		zone.hidden = false;
	});
	on("dragover", (e) => {
		e.dataTransfer!.dropEffect = "copy";
	});
	on("dragleave", () => {
		if (--depth <= 0) {
			depth = 0;
			zone.hidden = true;
		}
	});
	on("drop", (e) => {
		depth = 0;
		zone.hidden = true;
		back();
		const p = globe.body === "earth" ? globe.unproject(e.clientX, e.clientY) : null;
		void all([...e.dataTransfer!.files], p ? [p[0], p[1]] : undefined);
	});
	return {
		drop: (l, at) => {
			back();
			return all(l, at);
		},
		file: (f, stay, dress) => read(f, undefined, undefined, stay, dress),
		shut: close,
		hold: (on) => {
			away = on;
		},
		tree: (tree, credit, stay) => read({ name: nameOf(tree.tree), tree, credit, stay }),
		cloud: (copc, credit, stay) => read({ name: nameOf(copc), copc, credit, stay }),
		url: (g, spot, stay) => read({ name: nameOf(g), g, spot, stay }),
	};
}
