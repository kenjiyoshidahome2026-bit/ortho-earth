// 日本の公開 GIS データの目録（v2 の gishub-jp）：探す → 地球儀に描く → 属性を見る・別の形式で書き出す。読むのは、押したファイルだけ
import { make } from "../../part/index.ts";
import { buildPanel, share, startPage, wordsIn } from "../page.ts";
import type { Page } from "../page.ts";
import { PREFS } from "../census/codes.ts";
import { button, openedFile } from "../geopbf/opened.ts";
import {
	attributesOf,
	catalog,
	cities,
	dataset,
	filesOf,
	free,
	pageOf,
	placeOf,
	resourceSource,
	safe,
	sheetSource,
	shelvesOf,
	sizeOf,
	town,
	townNames,
	townSource,
} from "./data.ts";
import type { Source } from "./data.ts";
import { SINGLES, faultStyle, percent, quakesAt } from "./single.ts";
import "./gishub.css";

const SHOWN = 200,
	LISTS = {
		moj: { title: "登記所の地図（筆）", by: "法務省", license: "CC BY 4.0" },
		maff: { title: "農地（筆ポリゴン）", by: "農林水産省", license: "CC BY 4.0" },
		estat: { title: "統計GIS 小地域の境界（2020年）", by: "総務省統計局", license: "CC BY" },
		munic: { title: "市区町村のオープンデータ", by: "市区町村", license: "CC BY ほか（市区町村ごと）" },
	};
type List = keyof typeof LISTS;
const isList = (code: string): code is List => Object.hasOwn(LISTS, code),
	text = (tag: "p" | "h2" | "h3" | "small" | "span" | "b", textContent: string, className = ""): HTMLElement =>
		make(tag, { textContent, className }),
	away = (label: string, href: string): HTMLElement =>
		make("a", { href, target: "_blank", rel: "noopener noreferrer", textContent: `${label} ↗` }),
	matches = (words: string, query: string): boolean =>
		query
			.normalize("NFKC")
			.toLowerCase()
			.split(/\s+/)
			.every((w) => words.normalize("NFKC").toLowerCase().includes(w)),
	line = (title: string, note: string, press: () => unknown): HTMLButtonElement => {
		const b = button(title, press);
		b.append(make("small", { textContent: note }));
		return b;
	},
	choice = (label: string, values: [string, string][], change: () => void): HTMLSelectElement => {
		const s = make(
			"select",
			{ ariaLabel: label },
			make("option", { value: "", textContent: `${label}：すべて` }),
			...values.map(([value, textContent]) => make("option", { value, textContent })),
		);
		s.onchange = change;
		return s;
	};
/** 長い一覧。初めは 200 行だけ作る */
function long<T>(box: HTMLElement, all: T[], row: (v: T) => HTMLElement, from = 0, to = SHOWN): void {
	if (!from) box.replaceChildren(...(all.length ? [] : [text("p", "ありません", "dim")]));
	box.append(...all.slice(from, to).map(row));
	if (all.length <= to) return;
	const more = button(`残り ${(all.length - to).toLocaleString()} 件も出す`, () => {
		more.remove();
		long(box, all, row, to, Infinity);
	});
	box.append(more);
}

async function hub({ globe }: Page): Promise<void> {
	const t = await wordsIn("geopbf/{lang}.json", "ja");
	document.documentElement.lang = "ja";
	globe.setLight(false);
	const home = make("div", {}),
		detail = make("div", { hidden: true }),
		page = { home, detail };
	let here: HTMLElement = home,
		turn = 0,
		current: Source | null = null;
	const front = (which: keyof typeof page): void => {
		here = page[which];
		for (const e of [home, detail]) e.hidden = e !== here;
	};
	const file = openedFile(
		{ globe, t },
		{
			open(extra) {
				home.hidden = detail.hidden = true;
				const s = Object.values(SINGLES).find((e) => e === current);
				if (s) {
					extra.append(
						...s.legend.map(([color, label]) => {
							const dot = make("i", {});
							dot.style.background = color;
							return make("p", { className: "key" }, dot, label);
						}),
						text("p", s.note, "dim"),
					);
				}
				globe.claim(null);
				if (s === SINGLES.fault) askQuakes(extra);
			},
			done() {
				globe.claim(null);
				here.hidden = false;
				if (here === home) share({ d: null, c: null });
			},
		},
	);
	const open = (s: Source): void => {
		globe.claim(null);
		current = s;
		file.open(s.url, s);
	};
	/** 震源断層：押した地点に効く地震を尋ね、その断層帯を光らせる */
	function askQuakes(extra: HTMLElement): void {
		const box = make("div", { className: "quakes" });
		let asked = 0,
			bands: string[] | null = null;
		extra.append(box);
		globe.claim((x, y) => {
			const at = globe.unproject(x, y),
				mine = ++asked;
			if (!at) return;
			box.replaceChildren(text("p", "問い合わせ中…", "dim"));
			void (async () => {
				try {
					bands ??= await bandsOf();
					const list = await quakesAt(at[0], at[1], bands);
					if (mine !== asked || !box.isConnected) return;
					if (globe.local) globe.setLocal({ ...globe.local, style: faultStyle([...new Set(list.flatMap((q) => q.bands))]) });
					box.replaceChildren(
						text("h3", `この地点に効く地震（${at[1].toFixed(3)}, ${at[0].toFixed(3)}）`),
						...(list.length ? [] : [text("p", "ありません（陸のモデルの外）", "dim")]),
						...list
							.slice(0, 6)
							.map((q) =>
								make(
									"div",
									{ className: q.bands.length ? "hit" : "" },
									text("b", q.name),
									text("small", `${q.why}・M${q.magnitude}`),
									text("small", `30年以内に ${percent(q.chance)}・起きると震度6弱以上 ${percent(q.strong)}`),
								),
							),
						...(list.length > 6 ? [text("p", `ほか ${list.length - 6} 件`, "dim")] : []),
						text("p", "黄色の印は、地図に線がある地震です。海溝型と新しい断層には、線がありません。", "dim"),
					);
				} catch (e) {
					if (mine === asked) box.replaceChildren(text("p", `J-SHIS から読めませんでした（${(e as Error).message}）`, "dim"));
				}
			})();
		});
	}

	// ---- 1 つの資料の面
	async function show(code: string, city: string | null = null): Promise<void> {
		const mine = ++turn;
		share({ d: code, c: city });
		if (Object.hasOwn(SINGLES, code)) {
			front("home");
			return open(SINGLES[code]);
		}
		front("detail");
		detail.replaceChildren(text("p", "読み込み中…", "dim"));
		try {
			const body = isList(code) ? (code === "munic" && city ? await townFace(city) : await listFace(code)) : await sheetFace(code);
			if (mine !== turn) return;
			detail.replaceChildren(...body);
			detail.closest("#panel > div")?.scrollTo(0, 0);
		} catch (e) {
			if (mine === turn) detail.replaceChildren(back(), text("p", `読めませんでした（${(e as Error).message}）`));
		}
	}
	const back = (to?: () => unknown): HTMLElement =>
		button(
			"← 戻る",
			to ??
				(() => {
					turn++;
					share({ d: null, c: null });
					front("home");
				}),
		);
	async function sheetFace(code: string): Promise<HTMLElement[]> {
		const d = await dataset(code),
			files = filesOf(d),
			fields = attributesOf(d),
			values = (of: (f: (typeof files)[number]) => unknown): string[] =>
				[...new Set(files.map(of).filter(Boolean).map(String))].sort(),
			box = make("div", { className: "rows" }),
			count = text("span", "", "dim"),
			site = safe(d.page_url);
		let towns: Map<string, string> | undefined;
		const draw = (): void => {
				const some = files.filter(
					(f) =>
						(!year.value || String(f.year) === year.value) &&
						(!format.value || f.format === format.value) &&
						(!pref.value || String(f.pref_code) === pref.value) &&
						(!find.value.trim() || matches(`${placeOf(f, towns)} ${f.target.split("/").pop()}`, find.value.trim())),
				);
				count.textContent = `${some.length.toLocaleString()} 件`;
				long(box, some, (f) => {
					const [zip, inner] = f.target.split("#"),
						b = line(
							[f.year, placeOf(f, towns)].filter(Boolean).join(" · "),
							[f.format.toUpperCase(), sizeOf(f.size)].filter(Boolean).join(" · "),
							() => open(sheetSource(d, f, towns)),
						);
					b.title = [zip.split("/").pop(), inner].filter(Boolean).join(" # ");
					return b;
				});
			},
			year = choice(
				"年度",
				values((f) => f.year)
					.reverse()
					.map((v) => [v, v]),
				draw,
			),
			format = choice(
				"形式",
				values((f) => f.format).map((v) => [v, v.toUpperCase()]),
				draw,
			),
			pref = choice(
				"都道府県",
				values((f) => f.pref_code).map((v) => [v, PREFS[v.padStart(2, "0")] ?? v]),
				draw,
			),
			find = make("input", { type: "search", placeholder: "場所・ファイル名", oninput: draw });
		for (const s of [year, format, pref]) s.hidden = s.options.length < 3;
		draw();
		if (files.some((f) => /_\d{5}\.\w+$/.test(f.target)))
			void townNames().then(
				(m) => {
					towns = m;
					draw();
				},
				() => {},
			);
		return [
			back(),
			text("h2", d.title),
			make(
				"p",
				{ className: "dim" },
				`国土数値情報 ${d.dataset_code} · `,
				text("span", d.license ?? "", free(d.license) ? "free" : "bound"),
				...(site ? [" · ", away("配布元", site)] : []),
			),
			...(fields.length
				? [
						make(
							"details",
							{},
							make("summary", { textContent: `属性 ${fields.length}` }),
							...fields.map(([key, label, list]) =>
								list
									? make(
											"details",
											{ className: "codes" },
											make("summary", { textContent: `${label}（${key}）` }),
											...Object.entries(list).map(([k, v]) => text("p", `${k}：${v}`)),
										)
									: text("p", `${label}（${key}）`),
							),
						),
					]
				: []),
			...(files.length
				? [make("div", { className: "filters" }, year, format, pref, find), count, box]
				: [text("p", "ここから開けるファイルはありません。配布元のページで見てください。")]),
		];
	}
	async function listFace(code: List): Promise<HTMLElement[]> {
		const all = await cities(),
			{ title, by, license } = LISTS[code],
			box = make("div", { className: "rows" }),
			count = text("span", "", "dim"),
			plots = make("input", { type: "checkbox", onchange: () => draw() });
		interface Entry {
			code: string;
			city: string;
			note: string;
			cad?: 0 | 1;
			press(): unknown;
		}
		const entries: Entry[] =
			code === "moj"
				? all.moj.map((e) => ({
						code: e[0],
						city: e[1],
						note: e[2].endsWith(".zip") ? `${e[3]} · 地図XML` : e[3],
						press: () => open(townSource.moj(e)),
					}))
				: code === "maff"
					? all.maff.map((e) => ({ code: e[0], city: e[1], note: sizeOf(e[2]), press: () => open(townSource.maff(e)) }))
					: code === "estat"
						? all.estat.map((e) => ({ code: e[0], city: e[1], note: sizeOf(e[2]), press: () => open(townSource.estat(e)) }))
						: all.munic.map((e) => ({
								code: e[0],
								city: e[1],
								note: `${e[3] ? "地番図 · " : ""}${e[2]} 件`,
								cad: e[3],
								press: () => show("munic", e[0]),
							}));
		const draw = (): void => {
				const some = entries.filter(
					(e) =>
						(!pref.value || e.code.startsWith(pref.value)) &&
						(!plots.checked || e.cad) &&
						(!find.value.trim() || matches(`${PREFS[e.code.slice(0, 2)]} ${e.city} ${e.code}`, find.value.trim())),
				);
				count.textContent = `${some.length.toLocaleString()} 市区町村`;
				long(box, some, (e) => line(`${PREFS[e.code.slice(0, 2)]} ${e.city}`, e.note, e.press));
			},
			pref = choice("都道府県", Object.entries(PREFS), draw),
			find = make("input", { type: "search", placeholder: "市区町村", oninput: draw });
		draw();
		return [
			back(),
			text("h2", title),
			text("p", `${by} · ${license}`, "dim"),
			...(code === "moj"
				? [
						text(
							"p",
							"「地図XML」の市区町村は、法務省の形のまま読みます。位置の決まっていない座標（任意座標）の筆は、正しい場所に出ません。",
							"dim",
						),
					]
				: []),
			make("div", { className: "filters" }, pref, find),
			...(code === "munic" ? [make("label", {}, plots, "地番図・地籍のある市区町村だけ")] : []),
			count,
			box,
		];
	}
	async function townFace(code: string): Promise<HTMLElement[]> {
		const e = await town(code);
		if (!e) throw new Error(code);
		return [
			back(() => show("munic")),
			text("h2", `${PREFS[code.slice(0, 2)]} ${e.city}`),
			text(
				"p",
				"配布元から直に読みます。CSV と Excel は、緯度・経度の列がある物だけ地図に出ます。リンクの切れている物もあります。",
				"dim",
			),
			...shelvesOf(e).map(([kind, shelves], i) =>
				make(
					"details",
					{ open: i === 0 },
					make("summary", { textContent: `${kind} ${shelves.length}` }),
					...shelves.map((s) =>
						make(
							"div",
							{ className: "shelfset" },
							text("b", s.title),
							make(
								"small",
								{},
								`${s.src || "G空間情報センター"}${s.license ? ` · ${s.license}` : ""} · `,
								away("配布元", pageOf(s)),
							),
							make(
								"div",
								{ className: "chips" },
								...s.res.map((r) =>
									button(`${r.name || s.title}（${r.fmt.toUpperCase()}）`, () => open(resourceSource(e, s, r)), r.url),
								),
							),
						),
					),
				),
			),
		];
	}

	// ---- 目録の面
	const query = make("input", { type: "search", placeholder: "データを探す（例：用途地域）" }),
		licence = make(
			"select",
			{ ariaLabel: "使える範囲" },
			make("option", { value: "", textContent: "すべて" }),
			make("option", { value: "free", textContent: "商用でも使える" }),
			make("option", { value: "bound", textContent: "非商用だけ" }),
		),
		groups = make("div", { className: "rows" });
	home.append(
		text("p", "国や市区町村が公開している地図のデータを、探して、地球儀で確かめて、別の形式で保存できます。"),
		make("div", { className: "filters" }, query, licence),
		groups,
	);
	const group = (title: string, rows: [string, string, string, () => unknown][], open = false): HTMLDetailsElement => {
		const d = make("details", { open }, make("summary", { textContent: title }));
		for (const [name, note, license, press] of rows) {
			const b = line(name, note, press);
			b.dataset.words = `${title} ${name} ${note}`;
			b.dataset.free = free(license) ? "free" : "bound";
			b.title = license;
			d.append(b);
		}
		return d;
	};
	const list = (code: List): [string, string, string, () => unknown] => [
			LISTS[code].title,
			LISTS[code].license,
			LISTS[code].license,
			() => show(code),
		],
		single = (code: string, note: string): [string, string, string, () => unknown] => [
			SINGLES[code].name!,
			note,
			"CC BY 互換",
			() => show(code),
		],
		link = (name: string, page: string): [string, string, string, () => unknown] => [
			name,
			"別の頁",
			"CC BY 互換",
			() => location.assign(page),
		],
		others = [
			group("法務省", [list("moj")]),
			group("農林水産省", [list("maff")]),
			group("総務省統計局", [list("estat"), link("国勢調査", "census.html")]),
			group("環境省", [link("国立公園", "parks.html")]),
			group("気象庁", [single("amedas", "CC BY 互換")]),
			group("地震調査研究推進本部", [single("seismic", "CC BY 互換"), single("fault", "CC BY 互換")]),
			group("市区町村", [list("munic")]),
		];
	for (const d of others) d.open = true;
	groups.append(...others);
	const sift = (): void => {
		const q = query.value.trim();
		for (const d of groups.querySelectorAll("details")) {
			let some = false;
			for (const b of d.querySelectorAll("button")) {
				b.hidden = !!(q && !matches(b.dataset.words!, q)) || !!(licence.value && b.dataset.free !== licence.value);
				some ||= !b.hidden;
			}
			d.hidden = !some;
			if (some && (q || licence.value)) d.open = true;
		}
	};
	query.oninput = licence.onchange = sift;
	buildPanel("日本の公開GISデータ", t, home, detail, ...file.parts).dir = "ltr";
	const asked = new URLSearchParams(location.search);
	if (asked.get("d")) void show(asked.get("d")!, asked.get("c"));
	try {
		const rows = await catalog();
		groups.prepend(
			group(
				`国土交通省 国土数値情報（${rows.length}）`,
				rows.map((r) => [r.title, r.license.replaceAll("_", " "), r.license, () => show(r.dataset_code)]),
				true,
			),
		);
		sift();
	} catch (e) {
		groups.prepend(text("p", `国土数値情報の目録を読めませんでした（${(e as Error).message}）`));
	}
	Object.assign(window, { gishubReady: true });
}
/** 震源断層の、断層帯の名前 */
async function bandsOf(): Promise<string[]> {
	const { readGeoPBF } = await import("../../src/geopbf.ts"),
		r = await fetch(SINGLES.fault.url);
	return [...new Set(readGeoPBF(new Uint8Array(await r.arrayBuffer())).map((s) => String(s.props.band ?? "")))].filter(Boolean);
}
await startPage(null, { view: { lon: 139.5, lat: 37, zoom: 5.2 } }, hub);
