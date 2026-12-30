// 施設と地形の名前（日本の中だけ）：地理院の最適化ベクトルタイルの注記（Anno）と、施設の台帳（v2 と同じ bucket の poi/14）から、見えている所の字を足す。
// どれを施設・地形とみなすかと色は v2（packages/globe の themes.ts・palettes.ts、packages/jp の poi.ts）と同じ。
import { cellsFor } from "../drop/service.ts";
import type { Box } from "../drop/service.ts";
import { metersPerPixel } from "../src/camera.ts";
import { readGeoPBF } from "../src/geopbf.ts";
import type { Globe, ThemeName } from "../src/globe.ts";
import { gunzip, latOf, lonOf } from "../src/mercator.ts";
import { decodeMvt } from "../src/mvt.ts";
import { inJapan } from "../src/signs.ts";
import type { PlaceStyle } from "../src/style.ts";
import { THEMES } from "../src/themes.ts";
import type { Place } from "../src/worker.ts";
import { load } from "./data.ts";

const GSI = "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/",
	POI = "https://api.ortho-earth.com/bucket/GIS/pbf/poi/14/";
/** 出し始める zoom・1 度に読む枚数・持っておく枚数 */
const FROM = { landform: 7, facility: 12, poi: 14 },
	MOST = 24,
	KEEP = 200;
type Group = "facility" | "landform";
// 他の入り切りに属する注記：地名・丁目・道路・鉄道と港と空港・郡。測量の点は、どこにも出さない
const TAKEN = new Set([
	140, 1301, 1302, 1303, 1401, 1402, 1403, 220, 110, 210, 800, 2941, 2942, 2943, 2944, 2945, 412, 411, 2901, 2902, 2903, 2904, 422, 421,
	431, 441, 130, 7101, 7102, 7103, 7201, 7221, 7701, 7711,
]);
/** 注記の番号と字 → どちらの名前か（どちらでもなければ null） */
export function groupOf(code: number, text: string): Group | null {
	return !text || /^\d+(\.\d+)?$/.test(text)
		? null
		: (code >= 300 && code <= 399) || code === 810 || code === 832
			? "landform"
			: TAKEN.has(code)
				? null
				: "facility";
}
/** 台帳の重み（0〜255）→ 出し始める zoom */
export const poiFrom = (rank: number): number => 14 + ((255 - rank) * 3) / 255;
const INKS: Record<ThemeName | "standard", Record<Group, string>> = {
	standard: { facility: "#6a3d9a", landform: "#754c24" },
	mono: { facility: "#6a3d9a", landform: "#754c24" },
	dark: { facility: "#b58ce0", landform: "#c7a173" },
	topo: { facility: "#601986", landform: "#754c24" },
	sepia: { facility: "#7a596b", landform: "#735433" },
};
interface Name {
	lon: number;
	lat: number;
	text: string;
	group: Group;
	from: number;
	rank: number;
}
/** 注記のタイル 1 枚 → 名前 */
export function namesIn(bytes: Uint8Array, z: number, x: number, y: number): Name[] {
	const layer = decodeMvt(bytes).find((l) => l.name === "Anno");
	if (!layer) return [];
	return layer.getFeatures().flatMap(({ properties: p, geometry: { type, coordinates } }): Name[] => {
		const text = typeof p.vt_text === "string" ? p.vt_text.trim() : "",
			group = groupOf(Number(p.vt_code), text),
			at = type === 0 ? coordinates[0]?.[0] : undefined;
		if (!group || !at || at.x < 0 || at.y < 0 || at.x >= layer.extent || at.y >= layer.extent) return [];
		return [
			{
				lon: lonOf((x + at.x / layer.extent) / 2 ** z),
				lat: latOf((y + at.y / layer.extent) / 2 ** z),
				text,
				group,
				from: FROM[group],
				rank: group === "landform" ? 3.5 : 6,
			},
		];
	});
}
/** 画面の真ん中から、画面の対角の半分まで（傾けても、奥までは読まない） */
export function around({ lon, lat, zoom }: { lon: number; lat: number; zoom: number }, width: number, height: number): Box {
	const d = (metersPerPixel(zoom) * Math.hypot(width, height)) / 2 / 111320,
		w = d / Math.cos((lat * Math.PI) / 180);
	return [lon - w, lat - d, lon + w, lat + d];
}
/** 台帳のタイル 1 枚 → 名前 */
export function placesIn(bytes: Uint8Array): Name[] {
	return readGeoPBF(bytes, ["n", "r"]).flatMap(({ type, parts, props }): Name[] =>
		type !== 0 || !parts[0]?.length || typeof props.n !== "string" || !props.n
			? []
			: [
					{
						lon: parts[0][0],
						lat: parts[0][1],
						text: props.n,
						group: "facility",
						from: poiFrom(Number(props.r) || 0),
						rank: 6 - (Number(props.r) || 0) / 255,
					},
				],
	);
}

export function names(globe: Globe): { destroy(): void } {
	const read = new Map<string, Promise<Name[]>>(),
		dressed = new Map<string, Place[]>(),
		looks = new Map<string, PlaceStyle>();
	let index: Promise<{ v: number; tiles: Set<string> }> | null = null,
		turn = 0,
		tone = "",
		asking = new AbortController(),
		wanted = "";
	const get = (key: string, f: () => Promise<Name[]>): Promise<Name[]> => {
		let p = read.get(key);
		if (!p) {
			p = f();
			p.catch(() => read.delete(key));
		} else read.delete(key);
		read.set(key, p);
		for (const k of read.keys()) {
			if (read.size <= KEEP) break;
			read.delete(k);
			dressed.delete(k);
		}
		return p;
	};
	const look = (n: Name, theme: ThemeName | null): PlaceStyle => {
		const k = `${n.group}|${n.from}|${n.rank}`;
		let s = looks.get(k);
		if (!s)
			looks.set(
				k,
				(s = {
					group: n.group,
					once: true,
					drape: true,
					rank: n.rank,
					from: n.from,
					to: 24,
					size: [
						[8, 10.5],
						[16, 12],
					],
					color: INKS[theme ?? "standard"][n.group],
					...(theme === "dark" ? { halo: THEMES.dark.halo } : {}),
				}),
			);
		return s;
	};
	async function see(): Promise<void> {
		const { shown, view, theme } = globe,
			{ zoom } = view,
			on = globe.body === "earth" && inJapan(view.lon, view.lat),
			land = on && shown.landform && zoom >= FROM.landform,
			sites = on && shown.facility && zoom >= FROM.facility;
		if (!land && !sites) {
			if (wanted) {
				turn++;
				asking.abort();
				wanted = "";
				globe.setNames(null);
			}
			return;
		}
		if (tone !== (theme ?? "standard")) {
			tone = theme ?? "standard";
			dressed.clear();
			looks.clear();
		}
		const box = around(view, innerWidth, innerHeight);
		let z = Math.min(16, Math.floor(zoom)),
			cells = cellsFor(box, z);
		while (cells.length > MOST) cells = cellsFor(box, --z);
		const keys = cells.map((c) => c.join("/")),
			ledger = sites && zoom >= FROM.poi,
			key = [tone, ledger, ...keys].join();
		if (key === wanted) return;
		wanted = key;
		const mine = ++turn;
		asking.abort();
		const { signal } = (asking = new AbortController()),
			gsi = keys.map((k, i): [string, () => Promise<Name[]>] => [
				k,
				() =>
					fetch(`${GSI}${k}.pbf`, { signal }).then(async (r) => {
						if (r.status === 404) return [];
						if (!r.ok) throw new Error(`HTTP ${r.status}`);
						return namesIn(await gunzip(new Uint8Array(await r.arrayBuffer())), ...cells[i]);
					}),
			]);
		const own = ledger
			? await (index ??= load(`${POI}index.json`)
					.then((b) => {
						const j = JSON.parse(new TextDecoder().decode(b)) as { v: number; tiles: string[] };
						return { v: j.v, tiles: new Set(j.tiles) };
					})
					.catch((e) => {
						console.warn("[names]", e);
						index = null;
						return { v: 0, tiles: new Set<string>() };
					}))
			: null;
		const poi = own
			? cellsFor(box, 14)
					.map((c) => `${c[1]}/${c[2]}`)
					.filter((k) => own.tiles.has(k))
					.slice(0, MOST)
					.map((k): [string, () => Promise<Name[]>] => ["poi/" + k, () => load(`${POI}${k}?v=${own.v}`, signal).then(placesIn)])
			: [];
		if (mine !== turn) return;
		const all = [...gsi, ...poi],
			got = await Promise.all(
				all.map(([k, f]) =>
					get(k, f).catch((e) => {
						if (!signal.aborted) console.warn("[names]", k, e);
						return null;
					}),
				),
			);
		if (mine !== turn) return;
		if (got.includes(null)) wanted = "?"; // 読めなかった物は、次に止まった時にまた頼む
		globe.setNames({
			credit: ["地理院タイル（最適化ベクトルタイル）", ...(poi.length ? ["国土数値情報（国土交通省）を加工"] : [])],
			sets: got.flatMap((l, i) => {
				if (!l?.length) return [];
				const k = all[i][0];
				let p = dressed.get(k);
				if (!p)
					dressed.set(
						k,
						(p = l.map((n) => ({
							lon: n.lon,
							lat: n.lat,
							h: 0,
							props: { kind: n.group, name: n.text },
							look: look(n, theme),
						}))),
					);
				return [p];
			}),
		});
	}
	const run = (): void => void see().catch((e) => console.warn("[names]", e)),
		offs = [
			globe.on("idle", run),
			globe.on("sky", run),
			globe.on("body", (b) => {
				if (b !== "earth") run();
			}),
		];
	run();
	return {
		destroy() {
			turn++;
			asking.abort();
			offs.forEach((f) => f());
			globe.setNames(null);
		},
	};
}
