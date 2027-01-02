// 開いたファイルを読む worker：V2 と同じ geopbf で、どの形式も GeoPBF にしてから、描ける形に分ける。
import type { CogLook, Placed as Placement } from "./images.ts";
import { createGeopbf } from "geopbf";
import type { ImageFeatureLike } from "geopbf/edit/imagequad";
import type { Local } from "../src/overlay.ts";
import type { Mercator } from "../src/mercator.ts";
import { isScript, readScript } from "./scenes.ts";
import type { Script } from "./scenes.ts";
import { timedOf } from "./track.ts";
import type { Timed } from "./track.ts";
import { annotate, isAnno } from "./anno.ts";
import type { Raw } from "./anno.ts";
import type { Note } from "./note.ts";
import { compose, momentsOf, outAt } from "./moments.ts";
import type { Moments } from "./moments.ts";
import { buildGeoPBF, keysHead } from "../src/geopbf.ts";
import { clipped, KINDS, lifted, pack } from "./pack.ts";
import type { Dress, Wish } from "./pack.ts";
import { transfer } from "./splats.ts";
import { fromModel, posed } from "./solid.ts";
import type { Placed } from "./solid.ts";
import type { Model } from "../src/glb.ts";
import type { V3 } from "../src/math.ts";
import type { Cloud, CloudWish } from "./cloud.ts";
import type { CloudAsk, CloudReport } from "./swarm.ts";
import type { Splats } from "./splats.ts";
import type { Grid, GridWish } from "./grid.ts";
import type { Screen, Shot } from "./kml.ts";
import type { Slab } from "./kml-draw.ts";
import type { View } from "../src/camera.ts";
import type { Source } from "./grid-files.ts";
import type { TreeReport, TwigAsk } from "./tileset.ts";
import type { Tree, TreeAsk } from "./tree.ts";
import { Kept } from "./kept.ts";
import type { Painted } from "./kept.ts";
import { download, isZarr, nameOf, treeKind } from "./remote.ts";
import { Follower, WHOLE } from "./service.ts";
import type { Box, Feat } from "./service.ts";
import { isServiceUrl, openFeatureService } from "geopbf/featureservice";
import type { Corners } from "./quad.ts";
import { fromGeoPackage, fromMBTiles, fromPMTiles, plain } from "./tiles.ts";

/** KML の、地図の図形でない物 */
export interface Beside {
	/** 空中の面 */ slabs: Slab[];
	/** 画面に貼る絵 */ screens: Screen[];
	/** 撮った所に立てる写真 */ shots: Shot[];
	/** 文書が決めた視点（ズームは、画面の高さ 1 画素の時の値） */ view?: View;
	/** 「初めは出さない」と書いてあるので省いた数。all＝それも出した */ hidden: number;
	all: boolean;
}
export type Report =
	| { type: "grid"; grid: Grid }
	| { /** シーン台本 */ type: "scenes"; name: string; script: Script }
	| CloudReport
	| TreeReport
	| {
			/** 件数の多いサービス：見えている所を see で知らせると、view か far が返る */ type: "follow";
			name: string;
			count: number | null;
			credit: string;
			bounds: Box | null;
	  }
	| { type: "view"; local?: Local; lifted: { center: V3; model: Model }[]; count: number }
	| { type: "far" }
	| { /** 足す物が無い */ type: "near" }
	| { type: "progress"; share: number }
	| { type: "model"; model: Placed }
	| { type: "splats"; name: string; at: [number, number]; splats: Splats; credit?: string }
	| {
			type: "done";
			/** 時刻で出たり消えたりする図形（local は、始めの時刻の分） */ moments?: Moments;
			/** 注釈（local に、その面と線の地が在る） */ notes?: Note[];
			/** KML の Tour */ tour?: Script;
			local?: Local;
			/** 浮かせた広い面 */ lifted?: { center: V3; model: Model }[];
			/** 時刻で動く物 */ timed?: Timed;
			beside?: Beside;
	  }
	| {
			type: "tiles";
			notes?: Note[];
			/** KML の Tour */ tour?: Script;
			/** 置いた写真の元と四隅 */ photo?: { file: Blob; corners: Corners };
			tiles: Mercator;
			/** 同じファイルに図形も在る（KML の重ね絵） */ local?: Local;
			lifted?: { center: V3; model: Model }[];
			timed?: Timed;
			moments?: Moments;
			beside?: Beside;
	  }
	| { type: "error"; message: string };
/** at・width＝写真や模型を置く所と、写真の横の長さ（メートル）。dropped＝地図の上に落とした。url＝模型だけを読む（CZML） */
export type Ask =
	| TreeAsk
	| {
			file: File;
			/** 頁の道具が開く物の見た目 */ dress?: Dress;
			at: [number, number];
			dropped: boolean;
			width: number;
			/** 力の足りない端末 */ small?: boolean;
			wish: Wish;
			cloud: CloudWish;
			grid?: GridWish;
			/** KML の「初めは出さない」物も出す */ all?: boolean;
	  }
	| ({ cog: string; name?: string } & CogLook)
	| { /** 点群の URL */ copc: string; cloud: CloudWish }
	| { url: string }
	| { /** 動かした写真を焼き直す */ photo: Blob; name: string; corners: Corners }
	| {
			/** URL で開くファイルかフィーチャーサービス */ g: string;
			at: [number, number];
			placed: boolean;
			/** 模型の向き（度・右回り）と倍率 */ heading: number;
			scale: number;
			width: number;
			small?: boolean;
			wish: Wish;
			cloud: CloudWish;
			grid?: GridWish;
			all?: boolean;
	  }
	| { see: Box | null; zoom: number };
const port = self as unknown as {
	postMessage(m: Report, t?: Transferable[]): void;
	onmessage: (e: MessageEvent<Ask | CloudAsk | TwigAsk>) => void;
};
const events = new EventTarget(),
	geopbf = createGeopbf(undefined, {
		workerFactory: (name) => new Worker(new URL("./decode.ts", import.meta.url), /* @vite-ignore */ { type: "module", name }),
	});
let why = "";
events.addEventListener("ConvertProgress", (e) => {
	const { loaded, total } = (e as CustomEvent).detail ?? {};
	if (total) port.postMessage({ type: "progress", share: loaded / total });
});
events.addEventListener("ConvertEnd", (e) => {
	why = (e as CustomEvent).detail?.error ?? why;
});
const tiles = (t: Mercator, local?: Local, timed?: Timed): void => port.postMessage({ type: "tiles", tiles: t, local, timed, tour });
const parts = (m: Model): Transferable[] => [m.vertices, m.indices.buffer as ArrayBuffer, ...m.images],
	solid = (m: Placed): void => port.postMessage({ type: "model", model: m }, parts(m.model));
const SPLATS = /\.(ply|splat|spz|ksplat|sog)$/i;
/** 件数の多いサービスを追う物と、開いた物の名前・出典・立て方 */ let follower: Follower | null = null,
	title = "",
	credit: string | undefined,
	wish: Wish = {},
	turn = 0;
/** 開いた KML の Tour */ let tour: Script | undefined;
// 点群は、開いた後もこの worker が節を読み続ける
let cloud: Cloud | null = null;
const asked = new Map<string, AbortController>();
const openCloud = async (from: File | string, wish: CloudWish): Promise<void> => {
	cloud = await (await import("./cloud.ts")).Cloud.open(from, wish, (share) => port.postMessage({ type: "progress", share }));
	port.postMessage({ type: "cloud", info: cloud.info, root: cloud.root });
};
/** 格子データ（NetCDF・Zarr） */
const openGrid = async (
	name: string,
	small: boolean | undefined,
	w: GridWish | undefined,
	from: (k: typeof import("./grid-files.ts")) => Promise<Source>,
): Promise<void> => {
	const k = await import("./grid-files.ts"),
		grid = await k.gridOf(
			await from(k),
			name,
			w ?? { variable: null, frames: null, range: null, heights: null },
			k.roomFor(!!small),
			(share) => port.postMessage({ type: "progress", share }),
		);
	port.postMessage(
		{ type: "grid", grid: { ...grid, credit } },
		grid.frames.map((f) => f.buffer),
	);
};
async function serve(m: CloudAsk): Promise<void> {
	if (m.cloud === "drop") return asked.get(m.id)?.abort();
	const stop = new AbortController();
	if (m.cloud === "node") asked.set(m.id, stop);
	try {
		if (m.cloud === "page") return port.postMessage({ type: "page", id: m.id, page: await cloud!.more(m.page) });
		await new Promise((r) => setTimeout(r));
		stop.signal.throwIfAborted();
		const specks = await cloud!.node(m.node, stop.signal);
		port.postMessage({ type: "specks", id: m.id, specks }, [specks.data]);
	} catch (e) {
		port.postMessage({ type: "lost", id: m.id, why: stop.signal.aborted ? null : String((e as Error)?.message ?? e) });
	} finally {
		asked.delete(m.id);
	}
}
// 3D Tiles・I3S も、開いた後にこの worker が枝と中身を読み続ける
let tree: Tree | null = null;
const kept = new Kept(),
	twigs = new Map<number, AbortController>();
const openTree = async (a: TreeAsk): Promise<void> => {
	const { Tree } = await import("./tree.ts");
	tree = await Tree.open(a, async () => {
		const [{ geoidOf }, { default: url }] = await Promise.all([import("../src/geoid.ts"), import("./egm96.bin?url")]),
			r = await fetch(url);
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return geoidOf(await r.arrayBuffer());
	});
	port.postMessage({ type: "tree", info: tree.info, first: tree.first });
};
const paint = (l: Painted[]): void => {
		if (l.length)
			port.postMessage(
				{ type: "paint", list: l },
				l.map((p) => ("vertices" in p ? p.vertices : p.dots)),
			);
	},
	tell = (): void => {
		if (kept.fresh) {
			kept.fresh = false;
			port.postMessage({ type: "legend", legend: kept.legend });
		}
	};
let turns = Promise.resolve(); // 色分けは、頼まれた順に
async function branch(a: TwigAsk): Promise<void> {
	if (a.twig === "free") return kept.free(a.id);
	if (a.twig === "mark") return paint(kept.choose(a.spot));
	if (a.twig === "state") return paint(kept.state(a.spot, a.state));
	if (a.twig === "hit")
		return port.postMessage({ type: "hit", seq: a.seq, ...(kept.hit(a.eye, a.dir, a.ids, a.far) ?? { spot: null, props: {} }) });
	if (a.twig === "scheme") {
		const { scheme } = a;
		turns = turns
			.then(async () => {
				paint(await kept.use(scheme));
				tell();
			})
			.catch((e) => port.postMessage({ type: "refused", why: String((e as Error)?.message ?? e) }));
		return turns;
	}
	const { twig, id } = a;
	if (twig === "drop") return twigs.get(id)?.abort();
	const stop = new AbortController();
	if (twig === "tile") twigs.set(id, stop);
	try {
		if (twig === "more") return port.postMessage({ type: "twigs", id, instead: false, twigs: await tree!.more(id) });
		const t = await tree!.tile(id, stop.signal);
		if (Array.isArray(t)) return port.postMessage({ type: "twigs", id, instead: true, twigs: t });
		const wide = kept.take(id, t);
		port.postMessage({ type: "tile", id, tile: t }, [
			...t.solids.flatMap((s) => parts(s.model)),
			...t.dots.map((d) => d.data),
			...t.splats.flatMap(transfer),
			...t.grids.flatMap((g) => g.frames.map((f) => f.buffer)),
		]);
		if (wide) paint(kept.repaint());
		tell();
	} catch (e) {
		port.postMessage({ type: "gone", id, what: twig, why: stop.signal.aborted ? null : String((e as Error)?.message ?? e) });
	} finally {
		if (twig === "tile") twigs.delete(id);
	}
}
port.onmessage = ({ data }) =>
	"twig" in data
		? void branch(data)
		: "cloud" in data && typeof data.cloud === "string"
			? void serve(data as CloudAsk)
			: void (async (data: Ask) => {
					if ("tree" in data) return openTree(data);
					if ("photo" in data)
						return tiles(
							await (await import("./images.ts")).fromPictures([{ image: data.photo, corners: data.corners }], data.name),
						);
					if ("copc" in data) return openCloud(data.copc, data.cloud);
					if ("url" in data) {
						const r = await fetch(data.url, { credentials: "omit", referrerPolicy: "no-referrer" });
						if (!r.ok) throw new Error(`HTTP ${r.status}`);
						return solid(await fromModel(new Uint8Array(await r.arrayBuffer()), data.url, [0, 0], true));
					}
					if ("cog" in data)
						return tiles(
							await (
								await import("./images.ts")
							).fromTiff(data.cog, data.name ?? (new URL(data.cog).pathname.split("/").pop() || data.cog), data),
						);
					if ("see" in data) return look(data.see, data.zoom);
					if ("g" in data) return openUrl(data);
					return openFile(data);
				})(data as Ask).catch((e) =>
					port.postMessage({ type: "error", message: String(e?.message ?? e) + (why ? ` (${why})` : "") }),
				);

/** URL で開く：範囲で読める物（タイルの束・大きい GeoTIFF・COPC）はそのまま、サービスは件数を見て、他は落としたファイルと同じに */
async function openUrl(data: Extract<Ask, { g: string }>): Promise<void> {
	const { g } = data,
		{ host, pathname } = new URL(g),
		name = nameOf(g);
	if (isZarr(g)) {
		credit = host;
		return openGrid(nameOf(g.replace(/\/(zarr\.json|\.zmetadata)(?=$|[?#])/, "")), data.small, data.grid, (k) =>
			k.readZarr(k.webStore(g), data.grid?.variable ?? null),
		);
	}
	const kind = treeKind(g);
	if (kind) return openTree({ tree: g, kind, lift: null });
	if (isServiceUrl(g)) {
		const svc = await openFeatureService(g),
			label = svc.name || host;
		credit = plain(svc.attribution) ?? host;
		if (svc.count === null || svc.count > WHOLE) {
			follower = new Follower(svc);
			title = label;
			wish = data.wish;
			return port.postMessage({ type: "follow", name: label, count: svc.count, credit, bounds: svc.bbox as Box | null });
		}
		const { features } = await svc.readAll({ max: WHOLE });
		return done(await toLocal(features, label, data.wish));
	}
	if (/\.pmtiles$/i.test(pathname)) return tiles(await fromPMTiles(g, name));
	if (/\.tiff?$/i.test(pathname)) return tiles(await (await import("./images.ts")).fromTiff(g, name));
	if (/\.copc\.laz$/i.test(pathname)) return openCloud(g, data.cloud);
	credit = host;
	const file = await download(g, KINDS, (share) => port.postMessage({ type: "progress", share }));
	return openFile(
		{
			file,
			at: data.at,
			dropped: data.placed,
			width: data.width,
			small: data.small,
			wish: data.wish,
			cloud: data.cloud,
			grid: data.grid,
			all: data.all,
		},
		data,
		g,
	);
}
type Drawn = { local?: Local; moments?: Moments; notes?: Note[]; lifted: { center: V3; model: Model }[] };
/** 地物の無い GeoPBF（印や空中の物だけの KML） */
const blank = (): Uint8Array<ArrayBuffer> => buildGeoPBF(keysHead([]), new Uint8Array(0)) as Uint8Array<ArrayBuffer>;
const draw = (
	given: Uint8Array<ArrayBuffer>,
	name: string,
	wish: Wish,
	dress?: Dress,
	drawn = false,
	/** 図形が無くても、名前と範囲のために作る */ always = false,
): Drawn => {
	const { within, ...look }: Partial<Dress> = dress ?? {},
		bytes = within ? clipped(given, within) : given,
		all = { ...pack(bytes, name, undefined, wish, look.style?.by, drawn), ...look };
	return {
		local: all.count || always ? { ...all, ...(credit && { credit }) } : undefined,
		lifted: all.raise?.mode === "plane" ? lifted(bytes, all.raise) : [],
	};
};
const toLocal = async (features: Feat[], name: string, wish: Wish): Promise<Drawn> =>
	features.length
		? draw(
				new Uint8Array(
					(await geopbf({ type: "FeatureCollection", features } as never, { gint: false, nocache: true, name }))
						.arrayBuffer as ArrayBuffer,
				),
				name,
				wish,
			)
		: { lifted: [] };
/** 渡す物。同じ絵の印を分け合う注釈もあるので、1 つずつにする */
const held = (d: Drawn): Transferable[] => [
	...new Set([...d.lifted.flatMap((l) => parts(l.model)), ...(d.notes ?? []).flatMap((n) => n.icon ?? [])]),
];
const done = (d: Drawn, timed?: Timed): void => {
	if (!d.local && !timed && !tour) throw new Error("no shapes");
	port.postMessage({ type: "done", ...d, timed, tour }, held(d));
};
async function look(see: Box | null, zoom: number): Promise<void> {
	const f = follower!,
		r = await f.see(see, zoom);
	if (r === null) return;
	if (r === "far") return port.postMessage({ type: "far" });
	const n = ++turn,
		{ features } = f;
	if (r === "same") return port.postMessage({ type: "near" });
	const d = await toLocal(features, title, wish);
	if (n === turn) port.postMessage({ type: "view", ...d, count: features.length }, held(d));
}
/** 縮めてあれば（名前でなく、中身の印で見る）解いて読む */
const textOf = async (f: Blob): Promise<string> => {
	const h = new Uint8Array(await f.slice(0, 2).arrayBuffer());
	return h[0] === 0x1f && h[1] === 0x8b ? new Response(f.stream().pipeThrough(new DecompressionStream("gzip"))).text() : f.text();
};
/** KML を縮めただけの .zip か（Shapefile の .zip は、いつもの道へ） */
const packsKml = async (f: Blob): Promise<boolean> => {
	const l = await (await import("./archive.ts")).entriesOf(f).catch(() => []),
		has = (k: RegExp): boolean => l.some((e) => k.test(e.name) && !/^__MACOSX\//.test(e.name));
	return has(/\.kml$/i) && !has(/\.shp$/i);
};
/** KML・KMZ（kml.ts）：地面の図形はいつもの道へ、印・空中の線と面・画面の絵は、それぞれの描き手へ */
async function openKml(file: File, url: string | undefined, all: boolean, wish: Wish): Promise<void> {
	const [{ readKml }, { drawn, plainOf }] = await Promise.all([import("./kml.ts"), import("./kml-draw.ts")]),
		{ name } = file,
		k = await readKml(file, url, all);
	({ tour } = k);
	const d = await drawn(k),
		pictures: Placement[] = [];
	for (const s of k.sheets) {
		if (s.from && !s.image) continue;
		const ok =
			s.image &&
			("raw" in s.image ||
				(await createImageBitmap(s.image)
					.then((i) => (i.close(), true))
					.catch(() => false)));
		if (ok) pictures.push({ image: s.image!, corners: s.corners as Corners, alpha: s.alpha, from: s.from });
		else {
			// 絵が読めなければ、枠だけ
			d.features.push({
				type: "Feature",
				geometry: { type: "Polygon", coordinates: [[...s.corners, s.corners[0]]] },
				properties: s.props,
			});
			d.count++;
		}
	}
	const { timed, rest } = timedOf(d.features, name, null, {
			stills: d.stills,
			spans: [...d.notes, ...d.slabs, ...k.screens, ...k.shots].flatMap((n) => (n.avail ? [n.avail] : [])),
			bounds: d.bounds,
		}),
		beside: Beside = { slabs: d.slabs, screens: k.screens, shots: k.shots, view: k.view, hidden: k.hidden, all };
	if (!rest.length && !timed && !d.notes.length && !d.slabs.length && !pictures.length && !k.screens.length && !tour)
		throw new Error("no shapes");
	const out: Drawn & { local?: Local } = { lifted: [], ...(d.notes.length && { notes: d.notes }) },
		when = timed?.when,
		look: Wish = { bottom: "ground", ...wish };
	if (rest.length) {
		const p = await geopbf({ type: "FeatureCollection", features: rest } as never, { gint: false, nocache: true, name }),
			bytes = new Uint8Array(p!.arrayBuffer as ArrayBuffer);
		Object.assign(out, draw(bytes, name, look));
		if (when && out.local) {
			out.moments = { ...momentsOf(bytes, name, when, out.local.bounds, look), credit };
			out.local = compose(out.moments, outAt(out.moments, timed!.clock.current));
		}
	} else if (d.notes.length || d.slabs.length) out.local = draw(blank(), name, { off: true }, undefined, false, true).local;
	if (out.local) {
		const moved = timed ? timed.tracks.length + timed.stills.length : 0;
		out.local = { ...out.local, count: Math.max(0, d.count - moved), bounds: d.bounds ?? out.local.bounds, ...(credit && { credit }) };
		if (out.moments) out.moments.bounds = out.local.bounds;
		if (d.notes.length || d.slabs.length || timed || k.marks.length !== rest.length) {
			const p = await geopbf({ type: "FeatureCollection", features: plainOf(k) } as never, { gint: false, nocache: true, name });
			if (p) out.local.whole = new Blob([p.arrayBuffer as ArrayBuffer]);
		}
	}
	const move = [...held(out), ...d.slabs.flatMap((s) => parts(s.model))];
	if (!pictures.length) return port.postMessage({ type: "done", ...out, timed: timed ?? undefined, tour, beside }, move);
	const placed = await (await import("./images.ts")).fromPictures(pictures, name, credit);
	port.postMessage({ type: "tiles", tiles: placed, ...out, timed: timed ?? undefined, tour, beside }, move);
}
async function openFile(
	data: Extract<Ask, { file: File }>,
	pose?: { heading: number; scale: number },
	/** ネットから開いた時の、元の URL */ url?: string,
): Promise<void> {
	const { file } = data,
		{ name } = file; // メルカトルのタイルと絵は、GeoPBF にはせず、そのまま敷く
	if (/\.(pm|mb)tiles$/i.test(name)) return tiles(await (/\.pmtiles$/i.test(name) ? fromPMTiles : fromMBTiles)(file, name));
	if (/\.(nc|nc3|cdf)$/i.test(name)) {
		const b = new Uint8Array(await file.arrayBuffer());
		return openGrid(name, data.small, data.grid, async (k) => k.readNetCDF(b));
	}
	if (/\.la[sz]$/i.test(name)) return openCloud(file, data.cloud);
	if (/\.zip$/i.test(name) && /\.la[sz]/i.test(await file.slice(-65536).text())) return openCloud(file, data.cloud); // 目録に .las・.laz の名前が在る
	if (/\.(glb|gltf)$/i.test(name)) {
		const m = await fromModel(new Uint8Array(await file.arrayBuffer()), name, data.at, data.dropped);
		return solid(pose ? posed(m, pose.heading, pose.scale) : m);
	}
	if (SPLATS.test(name)) {
		const [{ readSplats }, { settle }] = await Promise.all([import("./splat-files.ts"), import("./splats.ts")]),
			splats = settle(
				await readSplats(new Uint8Array(await file.arrayBuffer()), name),
				data.at,
				pose?.heading,
				pose?.scale,
				data.small,
			);
		return port.postMessage({ type: "splats", name, at: data.at, splats, credit }, transfer(splats));
	}
	if (/\.tiff?$/i.test(name)) return tiles(await (await import("./images.ts")).fromTiff(file, name));
	if (/\.(png|jpe?g|webp|gif|avif)$/i.test(name)) {
		const p = await (await import("./images.ts")).fromPhoto(file, name, data.at, data.width);
		return port.postMessage({ type: "tiles", tiles: p.tiles, photo: { file, corners: p.corners } });
	}
	if (/\.gpkg$/i.test(name)) {
		const t = await fromGeoPackage(file, name);
		if (t) return tiles(t);
	}
	if (
		/\.scenes(\.gz)?$/i.test(name) ||
		(/\.(geo)?json$/i.test(name) && /["']type["']\s*:\s*["']scenes["']/.test(await file.slice(0, 65536).text()))
	) {
		const o = JSON.parse(await textOf(file)) as Record<string, unknown>;
		if (isScript(o)) {
			const script = readScript(o);
			if (!script) throw new Error("no scenes");
			return port.postMessage({ type: "scenes", name, script });
		}
		if (/\.scenes/i.test(name)) throw new Error("no scenes");
	}
	if (/\.json$/i.test(name) && file.size < 2e7) {
		const text = await file.text(),
			k = await import("./iiif.ts");
		if (k.isGeoreference(text)) return tiles(await k.fromGeoreference(JSON.parse(text), "https://invalid/", name));
	}
	if (/\.(kml(\.gz)?|kmz)$/i.test(name) || (/\.zip$/i.test(name) && (await packsKml(file))))
		return openKml(file, url, !!data.all, data.wish);
	let pbf = await geopbf(file, { gint: false, nocache: true, eventTarget: events }),
		placed: Mercator | undefined,
		timed: Timed | undefined;
	const source = pbf,
		moving = /\.(czml|gpx)(\.gz)?$/i.test(name) && pbf.keys?.some((k) => k === "time" || k === "czml"),
		drawn = pbf.keys?.includes("@image");
	if (moving || drawn) {
		// 時刻の付いた線と、重ね絵（四隅と絵）を抜き、残りの図形だけを GeoPBF に戻す
		const { features } = pbf.geojson as { features: ImageFeatureLike[] };
		let rest = features;
		if (moving) {
			const packets = /\.czml$/i.test(name)
					? await file
							.text()
							.then(JSON.parse)
							.catch(() => null)
					: null,
				t = timedOf(rest, name, packets);
			if (t.timed) ({ timed, rest } = t as { timed: Timed; rest: ImageFeatureLike[] });
		}
		if (drawn) {
			const [{ fromPictures }, { cornersOf, isImageFeature }] = await Promise.all([
					import("./images.ts"),
					import("geopbf/edit/imagequad"),
				]),
				is = (f: ImageFeatureLike) => isImageFeature(f) && f.properties?.["@image"] instanceof Blob,
				own = rest.filter(is);
			rest = rest.filter((f) => !is(f));
			if (own.length)
				placed = await fromPictures(
					own.map((f) => {
						const o = Number(f.properties!["@opacity"]);
						return { image: f.properties!["@image"] as Blob, corners: cornersOf(f.geometry)!, alpha: o > 0 && o <= 1 ? o : 1 };
					}),
					name,
					plain(own[0].properties!.attribution),
				);
		}
		if ((placed || timed) && !rest.length)
			return placed ? tiles(placed, undefined, timed) : port.postMessage({ type: "done", timed, tour });
		if (placed || timed)
			pbf = await geopbf({ type: "FeatureCollection", features: rest } as never, { gint: false, nocache: true, name });
	}
	const marked = isAnno(pbf.keys) ? await annotate((pbf.geojson as { features: Raw[] }).features, name) : null;
	if (marked && credit) marked.local.credit = credit;
	const bytes = new Uint8Array(pbf.arrayBuffer as ArrayBuffer),
		when = timed?.when,
		d: Drawn = marked ? { ...marked, lifted: [] } : draw(bytes, name, data.wish, data.dress, !!pbf.keys?.includes("__eid"));
	if (when && d.local) {
		d.moments = { ...momentsOf(bytes, name, when, d.local.bounds, data.wish), credit };
		d.local = compose(d.moments, outAt(d.moments, timed!.clock.current));
		d.lifted = [];
	}
	if (d.local && (marked || placed || when))
		d.local = { ...d.local, whole: new Blob([(timed ? pbf : source).arrayBuffer as ArrayBuffer]) };
	if (placed)
		return port.postMessage({ type: "tiles", tiles: { ...placed, credit: placed.credit ?? credit }, ...d, timed, tour }, held(d));
	done(d, timed);
}
