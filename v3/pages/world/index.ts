// 世界の国の一覧（v2 の /world）：国と地域の旗・首都・統計を、札か表で見せる。探す・地域や組織で絞る・12 の量で並べる。
// 旗を押す＝大きな旗（縦横比・色・国歌・SVG の保存・前後の国）。形を押す＝地球儀でその国を指す（地球儀は、この時に初めて読む）。名前を押す＝Wikipedia。
// URL：?lang= ?region= ?group= ?sort=（負＝逆順） ?view=table ?q= ?open=<国の鍵か ISO>
import { make } from "../../kit/make.ts";
import { lang, share, wordsIn } from "../words.ts";
import { articleOf, buildReader } from "../wiki.ts";
import type { QuizMap } from "../quiz/map.ts";
import { DATA } from "../quiz/data.ts";
import { find, isIn, lastYear, loadNations, shapeOf } from "./data.ts";
import type { Named, Nation } from "./data.ts";
import { colorsOf, ratioOf, wave } from "./flag.ts";
import { FILTERS, REGIONS, SORTS } from "./lists.ts";
import type { Sort } from "./lists.ts";
import { hebon2kana, kanaPattern } from "./romaji.ts";
import "./world.css";

const t = await wordsIn("world/{lang}.json"),
	q = new URLSearchParams(location.search),
	rtl = ["ar", "fa", "he", "ur"].includes(lang),
	locale = ({ zh: "zh-CN", pt: "pt-BR", ar: "ar-EG", bn: "bn-BD" } as Record<string, string>)[lang] ?? lang;
const LANGUAGES = "en ja zh ko es fr de it pt ru ar bn el fa he hi hu id nl pl sv th tr uk ur vi".split(" ");
type Kid = Node | string | null | false | undefined;
const kids = (a: Kid[]): (Node | string)[] => a.filter((k): k is Node | string => !!k),
	span = (className: string, ...a: Kid[]): HTMLElement => make("span", { className }, ...kids(a));
const number = (n: number, digits = 0): string =>
	new Intl.NumberFormat(locale, { numberingSystem: "latn", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
const day = (s: string): string =>
	/^\d{4}-\d\d-\d\d$/.test(s)
		? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC", numberingSystem: "latn" }).format(new Date(s))
		: s;
const flag = (key: string, src: string, className = "tiny"): HTMLImageElement =>
	make("img", { className, src, alt: key, loading: "lazy", decoding: "async" });

const app = document.getElementById("app")!;
document.documentElement.lang = lang;
document.documentElement.dir = rtl ? "rtl" : "ltr";
document.title = t(document.title);
app.append(make("p", { id: "message", textContent: t("Loading the world…") }));

const nations = await loadNations(lang, t).catch((e: unknown) => {
	app.replaceChildren(make("p", { id: "message", role: "alert", textContent: (e as Error).message }));
	throw e;
});
const reader = buildReader({ tab: t("Open in a new tab"), close: t("Back to list") });
/** 記事へのリンク（記事が無ければ、ただの字） */
const wiki = (n: Named, text = n.name): Node => {
	const a = articleOf(n.titles, lang);
	if (!a) return make("span", { textContent: text });
	const l = reader.link(text, a);
	l.title = t("Open '$1' on Wikipedia", n.name);
	return l;
};

// ---- 選んでいる物
const pick = (name: string, ok: (v: string) => boolean, or: string): string => {
	const v = q.get(name);
	return v !== null && ok(v) ? v : or;
};
const S = {
	region: pick("region", (v) => REGIONS.some((r) => r[1] === v), "0"),
	group: pick("group", (v) => FILTERS.some((f) => f[1] === v), ""),
	sort: Number(pick("sort", (v) => /^-?\d+$/.test(v) && !!SORTS[Math.abs(+v) - 1], "1")),
	view: pick("view", (v) => v === "table", "cards"),
	q: q.get("q") ?? "",
};
const sortBy = (): Sort => SORTS[Math.abs(S.sort) - 1];
const valueOf = (n: Nation, { member }: Sort): number =>
	member === "name" ? 0 : member === "area" ? n.area : (n.stats[member]?.value ?? 0);
/** 探す語 → 国を選ぶ式。ローマ字は、カタカナの名前にも当てる */
function matcher(text: string): RegExp | null {
	if (!text) return null;
	const plain = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
		kana = hebon2kana(text);
	return new RegExp(kana && kana !== text ? `(?:${plain}|${kanaPattern(kana)})` : plain, "i");
}
const collator = new Intl.Collator(locale);
let shown: Nation[] = [];
function choose(): void {
	const s = sortBy(),
		re = matcher(S.q),
		way = S.sort > 0 === !!s.up ? 1 : -1;
	shown = nations
		.filter(
			(n) =>
				(S.region === "0" || n.region === S.region) &&
				(!S.group || isIn(n, S.group)) &&
				(s.member === "name" || valueOf(n, s) > 0) &&
				(!re || re.test(n.search)),
		)
		.sort((a, b) => way * (s.member === "name" ? collator.compare(a.sort, b.sort) : valueOf(a, s) - valueOf(b, s)));
}

// ---- 札と表
const flagBase = `${DATA}flags/`;
const mark = (group: string, key: string, n: Nation): Kid => isIn(n, group) && flag(group, `${flagBase}${key}.svg`);
/** 領土・係争の相手 */
const relation = (n: Nation): Kid[] => {
	const of = n.conflict ?? n.territory;
	if (!of) return [];
	return [n.conflict ? flag("⚔", `${flagBase}DISPUTED.svg`) : "⊂ ", flag(of.key, of.flag), ` ${of.name}`];
};
const capital = (n: Nation): Kid[] => {
	const c = n.capital ?? n.territory?.capital;
	return c ? [`${t(n.territory ? "Seat of government" : "Capital")}: `, wiki(c)] : [];
};
const long = (s: Sort): string => t(s.long ?? s.label);
const flagButton = (n: Nation): HTMLElement => {
	const b = make(
		"button",
		{ type: "button", className: "flag", title: t("Show the flag of '$1'", n.name), ariaLabel: t("Show the flag of '$1'", n.name) },
		flag(n.name, n.flag, ""),
	);
	b.onclick = () => void openFlag(n);
	return b;
};
const shapeButton = (n: Nation): HTMLElement => {
	const b = make("button", { type: "button", className: "shape", title: t("Show '$1'", n.name) }, flag("", shapeOf(n.key), ""));
	b.onclick = () => void openMap(n);
	return b;
};
function card(n: Nation, i: number): HTMLElement {
	const s = sortBy(),
		v = valueOf(n, s),
		by: Sort = s.member === "name" ? SORTS[1] : s;
	return make(
		"article",
		{ className: "nation" },
		span("order", `#${i}`),
		flagButton(n),
		make(
			"div",
			{},
			make("h2", {}, wiki(n), ...kids([mark("EU", "EU", n), mark("NATO", "NATO", n), badge(n)])),
			make("p", {}, ...kids(capital(n))),
			make(
				"p",
				{},
				by !== s && !n.area ? "" : `${long(by)}: ${number(by === s ? v : n.area, by.digits)}${by.unit ? ` ${by.unit}` : ""}`,
			),
			make("p", {}, ...kids(n.un ? [mark("un", "UN", n), day(n.un), isIn(n, "UN5") && span("badge", t("Permanent member"))] : [])),
			make("p", {}, ...kids(relation(n))),
		),
		shapeButton(n),
	);
}
const badge = (n: Nation): Kid => (isIn(n, "G7") ? span("badge", "G7") : isIn(n, "G20") ? span("badge", "G20") : null);
function table(): HTMLElement {
	const s = sortBy(),
		first = nations.map((n) => (s.member === "name" || s.member === "area" ? undefined : n.stats[s.member])),
		year = lastYear(first),
		years = Math.min(s.show ?? 99, Math.max(0, ...first.map((v) => v?.by.length ?? 0))),
		rest = SORTS.filter((x) => x !== s && x.member !== "name"),
		unit = (x: Sort): Kid => x.unit && make("small", { textContent: `[${x.unit}]` }),
		th = (props: Partial<HTMLTableCellElement>, ...a: Kid[]): HTMLElement => make("th", props, ...kids(a)),
		td = (className: string, ...a: Kid[]): HTMLElement => make("td", { className }, ...kids(a)),
		by = (x: Sort): HTMLElement => {
			const b = make("button", { type: "button", title: long(x) }, ...kids([t(x.label), unit(x)]));
			b.onclick = () => sort(SORTS.indexOf(x) + 1);
			return b;
		};
	const head = make(
		"thead",
		{},
		make(
			"tr",
			{},
			...["#", t("National flag"), ""].map((x) => th({ rowSpan: 2 }, x)),
			th({ rowSpan: 2 }, by(SORTS[0])),
			...(s.member === "name"
				? []
				: s.member === "area"
					? [th({ rowSpan: 2 }, by(s))]
					: [th({ colSpan: years }, by(s), make("small", { textContent: `(${s.from})` }))]),
			...[t("Capital"), ...(S.region === "0" ? [t("Region")] : []), t("United Nations")].map((x) => th({ rowSpan: 2 }, x)),
			th({ colSpan: 3 }, "ISO 3166-1"),
			th({ rowSpan: 2 }, "IOC"),
			...rest.map((x) => th({ rowSpan: 2 }, by(x))),
			...[t("Currency"), t("Official language")].map((x) => th({ rowSpan: 2 }, x)),
		),
		make(
			"tr",
			{},
			...(year ? Array.from({ length: years }, (_, i) => th({}, String(year - i))) : []),
			...["2", "3", "#"].map((x) => th({}, x)),
		),
	);
	const row = (n: Nation, i: number): HTMLElement => {
		const own = s.member === "name" || s.member === "area" ? null : n.stats[s.member],
			skip = own ? year - own.year : 0;
		return make(
			"tr",
			{},
			td("n", String(i)),
			td("", flagButton(n)),
			td("", shapeButton(n)),
			make("th", { scope: "row" }, wiki(n, n.official)),
			...(s.member === "area" ? [td("n", number(n.area))] : []),
			...(year
				? Array.from({ length: years }, (_, k) => {
						const v = own?.by[k - skip];
						return td("n", v ? number(v, s.digits) : "–");
					})
				: []),
			td(
				"",
				...(n.capital ? [wiki(n.capital)] : n.territory?.capital ? [`(${n.territory.capital.name})`] : []),
				...n.note.map((x) => make("small", { textContent: ` ${x.label} ${x.name}` })),
			),
			...(S.region === "0" ? [td("", t(REGIONS.find((r) => r[1] === n.region)?.[0] ?? ""))] : []),
			td("", ...(n.un ? [day(n.un)] : relation(n))),
			...[0, 1, 2].map((k) => td("", String(n.iso[k] ?? ""))),
			td("", n.ioc),
			...rest.map((x) => td("n", valueOf(n, x) ? number(valueOf(n, x), x.digits) : "–")),
			...[n.currency, n.languages].map((a) =>
				td(
					"codes",
					...a.map((x) => {
						const w = wiki(x, x.key);
						(w as HTMLElement).title = x.name;
						return w;
					}),
				),
			),
		);
	};
	return make("table", {}, head, make("tbody", {}, ...shown.map((n, i) => row(n, order(i)))));
}
const order = (i: number): number => (S.sort > 0 ? i + 1 : shown.length - i);

// ---- 上の棒
const select = (label: string, list: readonly (readonly string[])[], value: string, set: (v: string) => void): HTMLElement => {
	const s = make(
		"select",
		{ ariaLabel: label },
		...list.map(([text, v]) => make("option", { value: v, textContent: t(text), selected: v === value })),
	);
	s.onchange = () => set(s.value);
	return s;
};
const sorts = SORTS.map((s, i) => {
		const b = make("button", { type: "button", title: long(s) });
		b.onclick = () => sort(i + 1);
		return b;
	}),
	views = (["cards", "table"] as const).map((v) => {
		const b = make("button", { type: "button", textContent: v === "cards" ? "▦" : "☰", ariaLabel: v });
		b.onclick = () => {
			S.view = v;
			draw();
		};
		return b;
	}),
	box = make("input", { type: "search", value: S.q, placeholder: t("search"), ariaLabel: t("search") }),
	count = make("output"),
	list = make("main", { id: "list" });
let wait = 0;
const typed = (): void => {
	clearTimeout(wait);
	wait = window.setTimeout(() => {
		S.q = box.value.trim();
		draw();
	}, 200);
};
box.oninput = (e) => (e as InputEvent).isComposing || typed();
box.addEventListener("compositionend", typed);
/** 同じ物を選び直すと、逆に並べる */
function sort(i: number): void {
	S.sort = Math.abs(S.sort) === i ? -S.sort : i;
	draw();
}
function draw(): void {
	choose();
	sorts.forEach((b, i) => {
		const on = Math.abs(S.sort) === i + 1;
		b.ariaPressed = String(on);
		b.textContent = t(SORTS[i].label) + (on ? (S.sort > 0 ? " ▽" : " △") : "");
	});
	views.forEach((b, i) => (b.ariaPressed = String((S.view === "table") === !!i)));
	count.textContent = String(shown.length);
	list.className = S.view;
	list.replaceChildren(...(S.view === "table" ? [table()] : shown.map((n, i) => card(n, order(i)))));
	list.scrollTop = 0;
	share({
		region: S.region === "0" ? null : S.region,
		group: S.group || null,
		sort: S.sort === 1 ? null : String(S.sort),
		view: S.view === "table" ? "table" : null,
		q: S.q || null,
	});
}

// ---- 大きな旗
const stage = make("div", { className: "stage" }),
	facts = make("header"),
	below = make("footer"),
	big = make("dialog", { id: "flag" }, facts, stage, below);
big.autofocus = true;
let open: Nation | null = null,
	flying: ReturnType<typeof wave> | null = null;
const still = (): void => {
	flying?.stop();
	flying = null;
	below.querySelector("audio")?.pause();
};
big.addEventListener("close", () => {
	still();
	open = null;
	share({ open: null });
});
big.onclick = (e) => void (e.target === big && big.close());
big.onkeydown = (e) => {
	const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
	if (step && !(e.target instanceof HTMLAudioElement)) move(rtl ? -step : step);
};
const next = (step: number): Nation | null => {
	const i = open ? shown.indexOf(open) : -1;
	return shown.length ? shown[i < 0 ? 0 : (i + step + shown.length) % shown.length] : null;
};
const move = (step: number): void => {
	const n = next(step);
	if (n) void openFlag(n);
};
const act = (text: string, title: string, f: () => void, className = ""): HTMLButtonElement => {
	const b = make("button", { type: "button", textContent: text, title, ariaLabel: title, className });
	b.onclick = f;
	return b;
};
/** 「〜の首都は〜」を、その言語の声で読む */
const speak = (n: Nation): void => {
	const u = new SpeechSynthesisUtterance(t("The capital of $1 is $2", n.name, n.capital!.name));
	u.lang = locale;
	speechSynthesis.cancel();
	speechSynthesis.speak(u);
};
async function openFlag(n: Nation): Promise<void> {
	still();
	open = n;
	share({ open: n.key });
	const img = make("img", { src: n.flag, alt: t("Show the flag of '$1'", n.name) }),
		kept = (flying = wave(img)),
		about = span("about"),
		before = next(-1),
		after = next(1),
		save = act("⤓", t("Download the flag of $1 (SVG)", n.name), () => {}, "save");
	save.disabled = true;
	facts.replaceChildren(
		make("h2", {}, wiki(n, n.official), ...kids([mark("EU", "EU", n), mark("NATO", "NATO", n), badge(n)])),
		make(
			"p",
			{},
			...kids([
				...capital(n),
				n.capital &&
					"speechSynthesis" in window &&
					act("🔊", t("The capital of $1 is $2", n.name, n.capital.name), () => speak(n), "say"),
				...n.note.map((x) => make("small", { textContent: ` ${x.label} ${x.name}` })),
			]),
		),
		make(
			"p",
			{},
			[
				t(REGIONS.find((r) => r[1] === n.region)?.[0] ?? ""),
				...[SORTS[1], SORTS[2], SORTS[3]]
					.filter((s) => valueOf(n, s))
					.map((s) => `${long(s)}: ${number(valueOf(n, s))}${s.unit ? ` ${s.unit}` : ""}`),
			].join(" · "),
		),
		act("×", t("Back to list"), () => big.close(), "close"),
	);
	stage.replaceChildren(img, shapeButton(n));
	if (shown.length > 1 && before && after)
		stage.append(
			act("‹", t("Show '$1'", before.name), () => move(-1), "back"),
			act("›", t("Show '$1'", after.name), () => move(1), "on"),
		);
	below.replaceChildren(span("iso", ...(n.iso.length ? [`ISO 3166-1: ${n.iso.join(" / ")}`] : relation(n))), about, save);
	if (n.anthem) {
		const a = make("audio", { src: n.anthem, controls: true, preload: "none", title: t("Play the anthem of '$1'", n.name) });
		a.onplay = () => kept.on(true);
		a.onpause = a.onended = () => kept.on(false);
		below.append(a);
	}
	if (!big.open) big.showModal();
	const svg = await fetch(n.flag, { credentials: "omit" })
		.then((r) => (r.ok ? r.text() : ""))
		.catch(() => "");
	if (open !== n || !svg) return;
	const colors = colorsOf(svg),
		ratio = ratioOf(svg);
	about.replaceChildren(
		...kids([
			ratio && `${t("Aspect ratio")} ${ratio} · `,
			`${colors.length} ${t("colors")} `,
			...colors.slice(0, 9).map((c) => {
				const s = span("color");
				s.style.background = c;
				s.title = c;
				return s;
			}),
			colors.length > 9 && "…",
		]),
	);
	save.disabled = false;
	save.onclick = () => {
		const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
		make("a", { href: url, download: `${n.name}.svg` }).click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};
}

// ---- 地球儀
const title = make("b"),
	mapFlag = make("img", { alt: "" }),
	host = make("div", { id: "globe" }),
	tip = make("div", { id: "tip", hidden: true }),
	map = make(
		"section",
		{ id: "map", hidden: true },
		make(
			"header",
			{},
			mapFlag,
			title,
			act("×", t("Back to list"), () => shut(), "close"),
		),
		host,
		tip,
	);
let globe: Promise<QuizMap> | null = null,
	pointed: Nation | null = null;
const shut = (): boolean => {
	if (map.hidden) return false;
	map.hidden = true;
	tip.hidden = true;
	pointed = null;
	return true;
};
async function startMap(): Promise<QuizMap> {
	const { openMap: start } = await import("../quiz/map.ts"),
		m = await start(host, lang);
	m.globe.setShown({ place: true });
	await m.arm((key) => {
		const n = key && find(nations, key);
		if (n && n !== pointed) void openMap(n);
	});
	host.addEventListener("pointermove", (e) => {
		const r = host.getBoundingClientRect(),
			key = e.pointerType === "touch" || e.buttons ? null : m.keyAt(e.clientX - r.left, e.clientY - r.top),
			n = key ? find(nations, key) : null;
		tip.hidden = !n || n === pointed;
		if (tip.hidden || !n) return;
		tip.replaceChildren(flag("", n.flag), ` ${n.name}`);
		tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 6)}px`;
		tip.style.top = `${Math.min(e.clientY + 16, innerHeight - tip.offsetHeight - 6)}px`;
	});
	host.addEventListener("pointerleave", () => (tip.hidden = true));
	return m;
}
async function openMap(n: Nation): Promise<void> {
	big.close();
	pointed = n;
	tip.hidden = true;
	map.hidden = false;
	title.textContent = n.name;
	mapFlag.src = n.flag;
	try {
		const m = await (globe ??= startMap());
		if (pointed !== n) return;
		await m.focus({
			key: n.key,
			iso2: String(n.iso[0] ?? ""),
			name: n.name,
			nameEn: n.nameEn,
			capital: "",
			capitalEn: "",
			region: n.region,
			population: 0,
			area: n.area,
			un: null,
			territory: null,
			conflict: null,
			flagKey: null,
			coord: n.coord,
		});
	} catch (e) {
		globe = null;
		host.replaceChildren(make("p", { id: "message", role: "alert", textContent: (e as Error).message }));
	}
}
addEventListener("keydown", (e) => {
	// 上に在る物から閉じる：記事 → 地球儀（旗は <dialog> が自分で閉じる）
	if (e.key === "Escape" && (reader.close() || shut())) e.preventDefault();
});

app.replaceChildren(
	make(
		"header",
		{ id: "bar" },
		make("h1", { textContent: document.title }),
		select(t("Region"), REGIONS, S.region, (v) => {
			S.region = v;
			draw();
		}),
		select(t("No filter"), FILTERS, S.group, (v) => {
			S.group = v;
			draw();
		}),
		make("div", { className: "sorts", role: "group" }, ...sorts),
		box,
		count,
		make("div", { className: "views", role: "group" }, ...views),
		select(
			"Language",
			LANGUAGES.map((l) => [new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l, l]),
			lang,
			(l) => {
				share({ lang: l });
				location.reload();
			},
		),
	),
	list,
	big,
	map,
);
// 記事は、大きな旗（<dialog>＝一番上の層）の上にも出す
const page = document.getElementById("reader")!;
new MutationObserver(() => {
	if (!page.hidden && big.open) big.append(page);
	else if (page.hidden && page.parentNode === big) document.body.append(page);
}).observe(page, { attributes: true, attributeFilter: ["hidden"] });
draw();
const asked = q.get("open"),
	n = asked && find(nations, asked);
if (n) void openFlag(n);
Object.assign(window, { world: { nations, map: () => globe, openMap, openFlag }, worldReady: true });
