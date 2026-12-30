// 保存の書き手（worker）。地図と同じ読み手に同じ番地を頼ませ、その時の Range の頼みをそのまま覚える＝オフラインの地図は、同じ頼みに覚えた答えが返るだけ。
// 1 回目（plan）は目録と索引だけを読み、タイルの中身は「どこを何バイト」だけ数える。2 回目（save）で中身を取る。
import type { Bundle } from "equaltiles/reader";
import { Data, openOnce } from "../src/data.ts";
import { tilePoint } from "../src/math.ts";
import type { Sources } from "../src/sources.ts";
import { wanted } from "./plan.ts";
import type { Box, Kind } from "./plan.ts";
import { areas, bytes, keyOf, keys, putArea, putBytes, sweep } from "./store.ts";
import type { Area, SavedPlace } from "./store.ts";

export type Order =
	| {
			type: "plan";
			sources: Sources;
			box: Box;
			zoom: number;
			dpr: number;
			/** 束の他に丸ごと置く物 */ files: string[];
			/** 保存し直す範囲 */ id?: string;
	  }
	| { type: "save" };
export type Report =
	| { type: "planning"; done: number; total: number }
	| { type: "planned"; bytes: number }
	| { type: "saving"; done: number; total: number }
	| { type: "saved" }
	| { type: "error"; message: string };
const port = self as unknown as { postMessage(m: Report): void; onmessage: (e: MessageEvent<Order>) => void };
const LANES = 12;
async function each<T>(list: T[], work: (t: T, i: number) => Promise<void>): Promise<void> {
	let i = 0;
	await Promise.all(
		Array.from({ length: LANES }, async () => {
			while (i < list.length) {
				const k = i++;
				await work(list[k], k);
			}
		}),
	);
}

const real = self.fetch.bind(self);
let have = new Set<string>(),
	used = new Set<string>(),
	want = new Map<string, { url: string; range?: string; size: number }>(),
	catalogs = new Map<string, ArrayBuffer>(),
	made: Record<string, string> = {},
	area: Area | null = null,
	counting = false;
/** 書庫の URL → タイルの中身が在る所 [始まり, 終わり)（PMTiles の頭の 56 バイト目から） */
const inside = new Map<string, [number, number]>();
/** 目録が前に保存した物と同じ置き場。版の印が URL に無い束の中身は、この時だけ使い回す */
const same = new Set<string>();
const fresh = (url: string): boolean => new URL(url).searchParams.has("v") || same.has(new URL(".", url).href);
const part = (b: ArrayBuffer): Response => new Response(b, { status: 206 });

self.fetch = async (input, init) => {
	const url = String(input),
		range = new Headers(init?.headers).get("range"),
		key = keyOf(url, range),
		m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
	if (!m) {
		// 目録
		if (!counting) {
			const b = catalogs.get(key);
			return b ? new Response(b) : new Response(null, { status: 404 });
		}
		const r = await real(url, { ...init, cache: "no-cache" });
		if (!r.ok) return r;
		const b = await r.arrayBuffer(),
			old = await bytes(key);
		if (old && text(old) === text(b)) same.add(new URL(".", url).href);
		catalogs.set(key, b);
		used.add(key);
		return new Response(b.slice(0));
	}
	const [from, to] = [+m[1], +m[2]],
		file = url.split("?")[0],
		body = inside.get(file),
		held = have.has(key) && fresh(url);
	used.add(key);
	if (counting && body && from >= body[0] && from < body[1]) {
		// タイルの中身：数えるだけ。404 は読み手がすぐにあきらめる答え
		if (!held) want.set(key, { url, range: range!, size: to - from + 1 });
		return new Response(null, { status: 404 });
	}
	const old = held ? await bytes(key) : undefined,
		r = old ? null : await real(url, init);
	if (r && !r.ok) return r;
	const b = old ?? cut(await r!.arrayBuffer(), r!.status, from, to);
	if (!old) {
		await putBytes([[key, b]]);
		have.add(key);
	}
	if (!from && b.byteLength >= 72) {
		const v = new DataView(b),
			at = Number(v.getBigUint64(56, true));
		inside.set(file, [at, at + Number(v.getBigUint64(64, true))]);
	}
	return part(b);
};
const text = (b: ArrayBuffer): string => new TextDecoder("latin1").decode(b);
/** Range を知らない置き場は丸ごと返す */
const cut = (b: ArrayBuffer, status: number, from: number, to: number): ArrayBuffer => (status === 206 ? b : b.slice(from, to + 1));

let named: { sources: Sources; cells: [number, number][] } | null = null;
async function plan(o: Extract<Order, { type: "plan" }>): Promise<void> {
	await sweep();
	have = await keys();
	counting = true;
	const s = o.sources,
		urls: [Kind, string | null | undefined][] = [
			...s.map.map((u) => ["map", u] as [Kind, string]),
			["coast", s.coast],
			["dem", s.dem],
			["places", s.places],
			...s.buildings.map((u) => ["buildings", u] as [Kind, string]),
			["power", s.power],
			["satellite", s.satellite],
		];
	const jobs: { b: Bundle; c: [number, number] }[] = [];
	for (const [kind, url] of urls) {
		if (!url) continue;
		let b: Bundle;
		try {
			b = await openOnce(url);
		} catch (e) {
			if (kind === "map" && url === s.map[0]) throw e;
			console.warn("save:", url, e);
			continue;
		} // 地図も、読めない束は無い物として動く
		made[url] = String(b.catalog.made ?? "");
		const cells = wanted(kind, b.orders, o.box, o.dpr, (b.catalog.width as number | undefined) ?? 256);
		jobs.push(...cells.map((c) => ({ b, c })));
		if (kind === "places") {
			const k = b.orders.at(-1)!;
			named = { sources: { map: s.map.slice(0, 1), dem: null, places: url, buildings: [] }, cells: cells.filter((c) => c[0] === k) };
		}
	}
	let done = 0,
		broken: unknown = null;
	await each(jobs, async ({ b, c }) => {
		// 404 は「数えた」印。それ以外の失敗は、索引が読めていない＝保存が欠ける
		await b.tile(c[0], c[1]).catch((e) => {
			if (!/HTTP 404/.test(String(e?.message))) broken ??= e;
		});
		if (++done % 50 === 0) port.postMessage({ type: "planning", done, total: jobs.length });
	});
	if (broken) throw broken;
	await Promise.all(
		o.files.map(async (url) => {
			const key = keyOf(url, null),
				r = await real(url, { cache: "no-cache" }).catch(() => null);
			if (!r?.ok) {
				if (have.has(key)) used.add(key);
				return;
			} // 無くても地図は見える
			const b = await r.arrayBuffer();
			await putBytes([[key, b]]);
			used.add(key);
		}),
	);
	let size = 0;
	for (const w of want.values()) size += w.size;
	area = {
		id: o.id ?? crypto.randomUUID(),
		box: o.box,
		zoom: o.zoom,
		at: Date.now(),
		done: false,
		bytes: 0,
		keys: [...used],
		made,
		places: [],
	};
	port.postMessage({ type: "planned", bytes: size });
}
async function save(): Promise<void> {
	if (!area) throw new Error("nothing is planned");
	// 途中で閉じても、続きから取れるように先に書いておく（前の版の範囲を保存し直す時は、そろうまで前の物を残す）
	const before = (await areas()).find((a) => a.id === area!.id);
	await putArea({ ...area, keys: [...new Set([...area.keys, ...(before?.keys ?? [])])], at: before?.at ?? area.at });
	const list = [...want];
	let got = 0,
		last = 0;
	const total = list.reduce((s, [, w]) => s + w.size, 0);
	await each(list, async ([key, w]) => {
		for (let t = 0; ; t++) {
			const r = await real(w.url, { headers: { Range: w.range! }, cache: "no-store" }).catch(() => null),
				[from, to] = w.range!.slice(6).split("-").map(Number);
			if (r?.ok) {
				await putBytes([[key, cut(await r.arrayBuffer(), r.status, from, to)]]);
				break;
			}
			if (t >= 5 || (r && r.status !== 429 && r.status < 500)) throw new Error(r ? `HTTP ${r.status} for ${w.url}` : "no connection");
			await new Promise((ok) => setTimeout(ok, 700 * 2 ** t * (1 + Math.random())));
		}
		got += w.size;
		if (performance.now() - last > 200) {
			last = performance.now();
			port.postMessage({ type: "saving", done: got, total });
		}
	});
	// 目録は最後：前の版の目録と新しい中身が混ざらない
	await putBytes([...catalogs]);
	counting = false;
	have = await keys();
	let size = 0;
	for (const k of area.keys) {
		const m = /\|(\d+)-(\d+)$/.exec(k);
		size += m ? +m[2] - +m[1] + 1 : (catalogs.get(k)?.byteLength ?? 0);
	}
	await putArea({ ...area, done: true, bytes: size, places: await places() });
	await sweep();
	port.postMessage({ type: "saved" });
}
/** 保存した範囲の地名（検索に使う） */
async function places(): Promise<SavedPlace[]> {
	if (!named) return [];
	const data = new Data(named.sources),
		out: SavedPlace[] = [],
		seen = new Set<string>();
	await data.open();
	await each(named.cells, async ([k, i]) => {
		const at = tilePoint(k, i);
		for (const f of await data.places(k, i))
			for (const p of f.type ? [] : f.parts) {
				const name = String(f.props.name ?? "").trim(),
					en = f.props["name:en"],
					[lon, lat] = at(p[0], p[1]),
					key = `${name}|${lon.toFixed(3)}|${lat.toFixed(3)}`;
				if (name && !seen.has(key)) {
					seen.add(key);
					out.push({
						name,
						...(typeof en === "string" && en && en !== name && { en }),
						kind: String(f.props.kind ?? ""),
						lon,
						lat,
					});
				}
			}
	});
	return out;
}
port.onmessage = ({ data: o }) =>
	void (o.type === "plan" ? plan(o) : save()).catch((e) => port.postMessage({ type: "error", message: String(e?.message ?? e) }));
