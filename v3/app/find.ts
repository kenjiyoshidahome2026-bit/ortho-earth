// 場所を探す：世界の地名の索引（v2 と同じ物・26 言語）と、日本の地名・住所（地理院）と、月・水星・金星・火星の地名と、座標と、天体の名前。画面は search.ts。
import { byId } from "../src/bodies.ts";
import { metersPerPixel } from "../src/camera.ts";
import { wholeZoom } from "../src/math.ts";
import { NAMED, nameTable, zoomFor } from "../src/names.ts";
import type { Row } from "../src/names.ts";

export interface Hit {
	title: string;
	note: string;
	lon: number;
	lat: number;
	zoom?: number;
	pitch?: number;
	/** 国や州の範囲 [西, 南, 東, 北]（日付変更線をまたぐ時は東＞180） */ box?: [number, number, number, number];
	/** 地球の他の星。zoom が在れば、その星の lon・lat の地名 */ body?: string;
	/** 名前がぴったり同じ */ exact?: boolean;
	/** 地理院の答え */ gsi?: boolean;
}
export const INDEX = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/search/",
	GSI = "https://msearch.gsi.go.jp/address-search/AddressSearch?q=";

// ───────── 照合 ─────────

const ABBR: Record<string, string> = { saint: "st", sainte: "ste", mount: "mt", mountain: "mt", fort: "ft" };
/** 探す時の形：アクセントと記号を落とし、小文字・カタカナ・半角に揃える（v2 の索引と同じ決まり） */
export function plain(s: string): string {
	const t = s
		.normalize("NFKD")
		.replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0591-\u05c7]/g, "")
		.normalize("NFC")
		.toLowerCase()
		.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
		.replace(/ß/g, "ss")
		.replace(/[ʼ’'`´]/g, "")
		.replace(/[\s.,;:!?()[\]{}"“”«»<>/\\|_\-‐-―・·•、。「」『』]+/g, " ")
		.trim();
	return (
		t &&
		t
			.split(" ")
			.map((w) => ABBR[w] ?? w)
			.join(" ")
	);
}
/** 緯度, 経度（この順。N/S/E/W を付けてもよい） */
export function coordinates(q: string): Hit | null {
	const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?[\s,、]+(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*$/i.exec(q);
	if (!m) return null;
	const lat = +m[1] * (/s/i.test(m[2] ?? "") ? -1 : 1),
		lon = +m[3] * (/w/i.test(m[4] ?? "") ? -1 : 1);
	return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { title: `${lat}, ${lon}`, note: "", lon, lat, zoom: 15, exact: true } : null;
}
/** 範囲が w×h の画面に収まる視点 */
export function fit(
	[west, south, east, north]: [number, number, number, number],
	w: number,
	h: number,
): { lon: number; lat: number; zoom: number } {
	const lat = (south + north) / 2,
		dx = Math.min(180, east - west) * 111320 * Math.cos((lat * Math.PI) / 180),
		dy = Math.min(150, north - south) * 111000,
		m = Math.max(dx / Math.max(80, w - 80), dy / Math.max(80, h - 80), 1e-3);
	return { lon: (((west + east) / 2 + 540) % 360) - 180, lat, zoom: Math.max(1.5, Math.min(12, Math.log2(metersPerPixel(0) / m))) };
}

/** 名前の表を探す：[揃えた名前, 番号] から、番号 → 0＝同じ・1＝語の頭・2＝途中 */
function match(keys: readonly [string, number][], q: string): Map<number, number> {
	const a = plain(q),
		c = a.replace(/ /g, ""),
		best = new Map<number, number>();
	if (!c) return best;
	const inside = c.length > 1 || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(c);
	for (const [k, i] of keys) {
		const s = k.replace(/ /g, ""),
			t = s === c ? 0 : s.startsWith(c) || (" " + k).includes(" " + a) ? 1 : inside && s.includes(c) ? 2 : 3;
		if (t < (best.get(i) ?? 3)) best.set(i, t);
	}
	return best;
}

// ───────── 月と惑星の地名 ─────────

/** 表を束ねて、探す関数を返す。here＝今居る星（同じ段なら先に出す）。大きい所ほど先 */
export function planets(
	tables: { body: string; name: string; list: Row[]; words: Record<string, string> }[],
): (q: string, here?: string, limit?: number) => Hit[] {
	const all = tables.flatMap(({ body, name, list, words }) => list.map((r) => ({ body, note: name, r, title: words[r[5]] ?? r[0] }))),
		keys: [string, number][] = [];
	all.forEach(({ r, title }, i) => {
		for (const s of new Set([plain(r[0]), plain(title)])) if (s) keys.push([s, i]);
	});
	return (q, here, limit = 6) =>
		[...match(keys, q)]
			.sort(([a, s], [b, t]) => s - t || +(all[b].body === here) - +(all[a].body === here) || all[b].r[2] - all[a].r[2] || a - b)
			.slice(0, limit)
			.map(([i, t]) => {
				const {
						body,
						note,
						title,
						r: [, , km, lon, lat],
					} = all[i],
					whole = wholeZoom(byId.get(body)!.a);
				return { title, note, lon, lat, body, exact: t === 0, zoom: Math.max(whole + 1.5, Math.min(whole + 11, zoomFor(km, 240))) };
			});
}

// ───────── 世界の地名の索引 ─────────

interface Base {
	v: number;
	n: number;
	lon: number[];
	lat: number[];
	en: string[];
	alt?: [number, ...string[]][];
	kinds: string[];
	kindNames?: string[];
	kind: number[];
	nation: number[];
	parent: number[];
	view: unknown[];
	imp: number[];
}
interface Names {
	names: (string | null)[];
	alt?: [number, ...string[]][];
	kindNames?: string[];
}
/** 索引を読んで、探す関数を返す */
export function world(base: Base, by: Names | null): (q: string, limit?: number) => Hit[] {
	if (base.v !== 1) throw new Error(`the place index is version ${base.v}`);
	const names = base.en.map((e, i) => by?.names[i] || e),
		lon: number[] = [],
		lat: number[] = [],
		keys: [string, number][] = [],
		add = (s: string | null, i: number) => {
			const k = s && plain(s);
			if (k) keys.push([k, i]);
		};
	base.lon.reduce((s, v, i) => (lon[i] = s + v), 0);
	base.lat.reduce((s, v, i) => (lat[i] = s + v), 0); // 0.01 度の整数の差
	for (const t of [{ names: base.en, alt: base.alt }, by]) {
		t?.names.forEach(add);
		for (const [i, ...v] of t?.alt ?? []) for (const s of v) add(s, i);
	}
	const hit = (i: number, exact: boolean): Hit => {
		const kind = base.kinds[base.kind[i]],
			up = (j: number) => (j >= 0 ? names[j] : ""),
			x = lon[i] / 100,
			y = lat[i] / 100,
			v = base.view[i],
			h: Hit = {
				title: names[i],
				lon: x,
				lat: y,
				exact,
				note:
					kind === "country"
						? ""
						: kind === "state"
							? up(base.nation[i])
							: kind === "city"
								? [up(base.parent[i]), up(base.nation[i])].filter(Boolean).join(", ")
								: by?.kindNames?.[base.kind[i]] || base.kindNames?.[base.kind[i]] || "",
			};
		if (typeof v === "number") h.zoom = v;
		else if (Array.isArray(v)) {
			if (v.length === 4) h.box = [x + v[0] / 100, y + v[1] / 100, x + v[2] / 100, y + v[3] / 100];
			else [h.zoom, h.pitch] = v;
		}
		return h;
	};
	return (q, limit = 8) => {
		return [...match(keys, q)]
			.sort((p, q) => p[1] - q[1] || base.imp[q[0]] - base.imp[p[0]] || p[0] - q[0])
			.slice(0, limit)
			.map(([i, t]) => hit(i, t === 0));
	};
}

// ───────── 日本の地名と住所（地理院 AddressSearch） ─────────

const PREF =
	",北海道,青森県,岩手県,宮城県,秋田県,山形県,福島県,茨城県,栃木県,群馬県,埼玉県,千葉県,東京都,神奈川県,新潟県,富山県,石川県,福井県,山梨県,長野県,岐阜県,静岡県,愛知県,三重県,滋賀県,京都府,大阪府,兵庫県,奈良県,和歌山県,鳥取県,島根県,岡山県,広島県,山口県,徳島県,香川県,愛媛県,高知県,福岡県,佐賀県,長崎県,熊本県,大分県,宮崎県,鹿児島県,沖縄県".split(
		",",
	);
export interface GsiHit {
	properties: { title: string; addressCode?: string };
	geometry: { coordinates: [number, number] };
}
/** 答えを整える（v2 と同じ）：近い同名は 1 つに・残る同名には県名を添える・並べ直す。寄り方は名前で決める */
export function japan(q: string, all: GsiHit[], limit = 8): Hit[] {
	const by = new Map<string, { x: number; y: number; n: number; i: number; code: string }[]>();
	all.forEach(
		(
			{
				properties: p,
				geometry: {
					coordinates: [x, y],
				},
			},
			i,
		) => {
			const g = by.get(p.title) ?? [];
			by.set(p.title, g);
			const near = g.find((c) => Math.hypot(c.x / c.n - x, c.y / c.n - y) < 0.02);
			if (near) {
				near.x += x;
				near.y += y;
				near.n++;
			} else g.push({ x, y, n: 1, i, code: p.addressCode ?? "" });
		},
	);
	// 山や湖そのもの（市町村に属さない）→ 市と区 → 同じ名前の字 → 名前を含む物（短い順）→ 残り
	const score = (t: string, code: string) =>
		t === q
			? code
				? 2
				: 0
			: q.length > 1 && (t.endsWith(q + "市") || t.endsWith(q + "区"))
				? 1
				: t.includes(q)
					? 3 + t.length / 1000
					: 5;
	return [...by]
		.flatMap(([title, g]) => g.map((c) => ({ title, c, s: score(title, c.code), many: g.length > 1 })))
		.sort((a, b) => a.s - b.s || a.c.i - b.c.i)
		.slice(0, limit)
		.map(({ title, c, s, many }) => ({
			title,
			note: (many && PREF[Math.floor(+c.code / 1000)]) || "",
			lon: c.x / c.n,
			lat: c.y / c.n,
			exact: s < 2,
			gsi: true,
			...(/^(東京都|北海道|(京都|大阪)府|.{2,3}県)$/.test(title)
				? { zoom: 10 }
				: /([山岳峰湖沼池岬崎峠島滝湾]|高原|湿原|ヶ原|渓谷|盆地|平野|半島|諸島|列島)(\s*\([^)]*\))?$/.test(title)
					? { zoom: 12.8, pitch: 55 }
					: /[市区町村]$/.test(title)
						? { zoom: 13 }
						: { zoom: 15.5 }),
		}));
}

// ───────── 口 ─────────

/** 名前がぴったりの物を先に、同じ場所の二重を除いて 1 本にする。後ろの組にも席を残す */
export function merge(lists: Hit[][], limit = 10): Hit[] {
	const out: Hit[] = [],
		fresh = (h: Hit) =>
			!out.some(
				(o) =>
					o === h ||
					(o.title === h.title && o.body === h.body && Math.hypot(o.lon - h.lon, o.lat - h.lat) < 0.3 && !(o.gsi && h.gsi)),
			),
		put = (h: Hit) => {
			if (fresh(h)) out.push(h);
		};
	for (const l of lists)
		l.filter((h) => h.exact)
			.slice(0, 3)
			.forEach(put);
	lists.forEach((l, k) => {
		const room = lists.slice(k + 1).reduce((s, x) => s + Math.min(3, x.filter(fresh).length), 0);
		for (const h of l) if (out.length < limit - room) put(h);
	});
	return out.slice(0, limit);
}
export class Finder {
	private index: Promise<(q: string) => Hit[]> | null = null;
	private far: Promise<ReturnType<typeof planets>> | null = null;
	private lang: string;
	private bodies: Record<string, string>;
	private here: () => string;
	/** 端末に保存した範囲の地名（save/ が差し込む） */
	saved: ((q: string) => Promise<Hit[]>) | null = null;
	constructor(lang: string, bodies: Record<string, string>, here = () => "earth") {
		this.lang = lang;
		this.bodies = bodies;
		this.here = here;
	}
	private planets(): Promise<ReturnType<typeof planets>> {
		if (this.far) return this.far;
		const p = Promise.all(
			[...NAMED].map(async (body) => ({
				body,
				name: this.bodies[body] ?? byId.get(body)!.name,
				...(await nameTable(body, this.lang)),
			})),
		).then(planets);
		p.catch(() => (this.far = null));
		return (this.far = p);
	}
	/** 索引は初めて探す時に読む。失敗したら次にまた読む */
	private load(): Promise<(q: string) => Hit[]> {
		const get = async (name: string) => {
			const r = await fetch(INDEX + name);
			if (!r.ok) throw new Error(`HTTP ${r.status} for ${name}`);
			const b = new Uint8Array(await r.arrayBuffer());
			return JSON.parse(
				await (
					b[0] === 0x1f && b[1] === 0x8b
						? new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip")))
						: new Response(b)
				).text(),
			);
		};
		const p = Promise.all([get("base.json"), this.lang === "en" ? null : get(this.lang + ".json").catch(() => null)]).then(([b, n]) =>
			world(b, n),
		);
		p.catch(() => (this.index = null));
		return (this.index ??= p);
	}
	/** 候補。どこにもつながらない時だけ投げる */
	async find(q: string, signal: AbortSignal): Promise<Hit[]> {
		const at = coordinates(q);
		if (at) return [at];
		const a = plain(q),
			bodies = Object.entries(this.bodies)
				.map(([body, title]) => ({ body, title, keys: [plain(title), plain(byId.get(body)?.name ?? "")] }))
				.filter(({ keys }) => keys.includes(a) || (a.length > 1 && keys.some((k) => k.startsWith(a))))
				.map(({ body, title, keys }): Hit => ({ title, note: "", lon: 0, lat: 0, body, exact: keys.includes(a) }))
				.sort((x, y) => +y.exact! - +x.exact!)
				.slice(0, 4);
		// 地理院へは、日本語で探した時だけ聞く
		const jp =
			/[\u3040-\u30ff\u3400-\u9fff]/.test(q) && !/^(zh|ko)$/.test(this.lang)
				? fetch(GSI + encodeURIComponent(q), { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) }).then(async (r) => {
						if (!r.ok) throw new Error(`HTTP ${r.status}`);
						return japan(q, await r.json());
					})
				: Promise.resolve([]);
		const here = this.here(),
			[w, j, s, p] = await Promise.allSettled([
				this.load().then((f) => f(q)),
				jp,
				this.saved?.(q) ?? [],
				this.planets().then((f) => f(q, here)),
			]),
			mine = s.status === "fulfilled" ? s.value : [],
			space = p.status === "fulfilled" ? p.value : [];
		signal.throwIfAborted();
		if (w.status === "rejected") {
			console.warn("places:", w.reason);
			if (!bodies.length && !mine.length && !space.length && (j.status === "rejected" || !j.value.length)) throw w.reason;
		}
		if (j.status === "rejected") console.warn("addresses:", j.reason);
		if (p.status === "rejected") console.warn("planets:", p.reason);
		const earth = [mine, j.status === "fulfilled" ? j.value : [], w.status === "fulfilled" ? w.value : []];
		return merge(here === "earth" ? [bodies, ...earth, space] : [bodies, space, ...earth]); // 他の星に居る時は、星の地名を先に
	}
}
