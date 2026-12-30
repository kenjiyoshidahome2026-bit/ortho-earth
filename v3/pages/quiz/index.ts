// 世界クイズ（v2 の /quiz）。地球儀は map.ts（問題に要る時に開く）・国と地形の台帳は data.ts。
//   始めの面＝モード（国名+国旗 → 首都／国旗 ⇄ 国名／地図 ⇄ 国名）・難易度 3 段・範囲（世界／6 地域）・これまでの記録。
//   問題の面＝10 問。選ぶ→その場で○×→正解の国へ地球儀が寄る→ひとこと（首都・人口）→次へ。Lv.3 の地図モードは地球儀を押して答える。
//   結果の面＝正答率・星・時間・最高記録・連続正解・バッジ・間違えた国（もう一度）。
//   覚える工夫＝間違えた国を次のセットに優先して混ぜる（間隔反復）・最近出た国は避ける・図鑑（正解した国の数）・星とバッジは localStorage。
//   地形モード＝地球儀が山・川・湖・砂漠…を指す → 名前を選ぶ。台帳は World の TerrainDB（src/terrains.ts・モードを選んだ時に読む）。
import { KINDS } from "../terrain/kinds.ts";
import { lang, share, wordsIn } from "../words.ts";
import { confetti } from "./confetti.ts";
import { flagURL, loadCountries, loadTerrains } from "./data.ts";
import type { QuizMap } from "./map.ts";
import { BADGES, createProgress } from "./progress.ts";
import {
	LEVELS,
	MODES,
	REGIONS,
	REGION_EN,
	SET_SIZE,
	buildSet,
	eligible,
	makeQuestion,
	pool,
	roundPopulation,
	stars,
	tapHits,
} from "./quiz.ts";
import type { Question, QuizCountry } from "./quiz.ts";
import { sfx } from "./sound.ts";
import "./quiz.css";

type Kid = Node | string | null | undefined;
/** 頁の状態（mountApp が返す）。mapView＝null は未起動・false は地図なし */
interface QuizState {
	mode: string;
	level: number;
	region: string;
	set: Question[] | null;
	i: number;
	correct: number;
	t0: number;
	wrong: QuizCountry[];
	answered: boolean;
	mapView: QuizMap | false | null;
	mapWanted: boolean;
	review?: boolean;
}

const t = await wordsIn("quiz/{lang}.json");
const LANGUAGES = "en ja zh ko es fr de it pt ru ar bn el fa he hi hu id nl pl sv th tr uk ur vi".split(" ");
/** その言語での、その言語の名前 */
const langName = (l: string): string => new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l;
const categoryName = (c: string): string => {
	const s = t(KINDS[c] ?? c);
	return s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);
};
const regionName = (en: string): string => t(en);
const el = (tag: string, attrs: Record<string, unknown> = {}, ...kids: (Kid | Kid[])[]): HTMLElement => {
	const e = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) {
		if (v == null || v === false) continue;
		if (k === "class") e.className = String(v);
		else if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
		else if (k === "text") e.textContent = String(v);
		else e.setAttribute(k, v === true ? "" : String(v));
	}
	for (const k of kids.flat()) if (k != null) e.append(k);
	return e;
};
const MODE_ICON: Record<string, string> = { capital: "🏛️", flag: "🚩", map: "🌍", terrain: "⛰️" };
const GROUP_ICON: Record<string, string> = { relief: "⛰️", water: "💧", sea: "🌊", dry: "🏜️", land: "🏝️" }; // 地形の系統（quiz.ts の TERRAIN_GROUP）
const terrainIcon = (c: QuizCountry): string =>
	c.category === "volcano" ? "🌋" : c.category === "ice" ? "🧊" : GROUP_ICON[c.group || ""] || MODE_ICON.terrain;
const HIGH = new Set(["peak", "volcano", "pass", "range", "plateau"]),
	LONG = new Set(["river", "canal", "strait", "trench", "ridge"]); // 答えのひとことに出す量
const LEVEL_ICON: Record<number, string> = { 1: "🌱", 2: "🌿", 3: "🌳" };
const BADGE_ICON: Record<string, string> = {
	"first-set": "🎒",
	perfect: "💯",
	"streak-10": "🔥",
	"sets-10": "🔟",
	"sets-50": "🏅",
	"all-modes": "🧭",
	"collector-50": "📗",
	"collector-100": "📘",
	"region-master": "👑",
};
const put = (node: Element, ...kids: (Kid | false | (Kid | false)[])[]): void =>
	node.replaceChildren(...kids.flat().filter((k): k is Node | string => k != null && k !== false)); // replaceChildren(null) は "null" の文字を置く＝先に落とす
const fmtMs = (ms: number): string => {
	const s = Math.round(ms / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const numLocale = (lang: string): string =>
	(({ zh: "zh-CN", pt: "pt-BR", ar: "ar-EG", bn: "bn-BD" }) as Record<string, string>)[lang] || lang;

async function mountApp(root: HTMLElement): Promise<QuizState> {
	const q = new URLSearchParams(location.search);
	const P = createProgress();
	// 人口は「1.2億」「50M」のように短く（子供向け・Intl の compact）。数字はラテン＝言語をまたいで比べやすく
	const fmtInt = (n: number): string => {
		try {
			return new Intl.NumberFormat(numLocale(lang), {
				numberingSystem: "latn",
				notation: "compact",
				maximumFractionDigits: 1,
			}).format(n);
		} catch {
			return String(n);
		}
	};
	const countries = await loadCountries(lang);
	const byKey = new Map(countries.map((c) => [c.key, c]));
	// 地形の台帳＝地形モードを選んだ時に初めて読む（TerrainDB 160KB＋名前 70KB）。読めるまで始めの面は「…」
	let terrains: QuizCountry[] | null = null,
		terrainP: Promise<void> | null = null,
		terrainErr = false;
	const terrainByKey = new Map<string, QuizCountry>();
	const needTerrains = (): void => {
		terrainP ||= loadTerrains(lang, countries)
			.then(
				(list) => {
					terrains = list;
					list.forEach((c) => terrainByKey.set(c.key, c));
				},
				(e) => {
					console.warn("[quiz] terrains", e);
					terrainErr = true;
					terrainP = null;
				},
			)
			.then(() => {
				if (!home.hidden && S.mode === "terrain") showHome();
			});
	};
	const items = (): QuizCountry[] => (S.mode === "terrain" ? terrains || [] : countries); // 今のモードの台帳
	const itemOf = (k: string): QuizCountry | undefined => (S.mode === "terrain" ? terrainByKey.get(k) : byKey.get(k));
	const S: QuizState = {
		mode: MODES.includes(q.get("mode") as string) ? (q.get("mode") as string) : "flag",
		level: LEVELS.includes(+(q.get("level") as string)) ? +(q.get("level") as string) : 1,
		region: REGIONS.includes(q.get("region") as string) ? (q.get("region") as string) : "0",
		set: null,
		i: 0,
		correct: 0,
		t0: 0,
		wrong: [],
		answered: false,
		mapView: null,
		mapWanted: !q.has("nomap"),
	};
	const modeName = (m: string): string =>
		m === "capital"
			? t("Country & flag → capital")
			: m === "flag"
				? t("Flag ⇄ country")
				: m === "terrain"
					? t("Landforms")
					: t("Map ⇄ country");
	const levelName = (l: number): string => (l === 1 ? t("Level 1 · Starter") : l === 2 ? t("Level 2 · Explorer") : t("Level 3 · Expert"));
	const badgeName = (b: string): string =>
		(
			({
				"first-set": t("First quiz"),
				perfect: t("Perfect 10"),
				"streak-10": t("10 in a row"),
				"sets-10": t("10 quizzes"),
				"sets-50": t("50 quizzes"),
				"all-modes": t("Tried every mode"),
				"collector-50": t("50 countries learned"),
				"collector-100": t("100 countries learned"),
				"region-master": t("Region master"),
			}) as Record<string, string>
		)[b] || b;
	const nameOf = (c: QuizCountry): HTMLElement => el("span", { class: "q-name", text: c.name }); // 読み（World の yomi）は並べ替え用の鍵＝ルビには使わない
	const flagImg = (c: QuizCountry, cls = ""): HTMLElement =>
		el("img", { class: `q-flag ${cls}`, src: flagURL(c.flagKey || c.key), alt: "", loading: "eager", draggable: "false" });
	const play = (f: string): void => {
		if (P.state.sound) sfx[f as keyof typeof sfx]?.();
	};

	// ---- 骨組み ----
	const header = el(
		"header",
		{ class: "q-bar" },
		el("h1", { class: "q-brand", onclick: () => showHome() }, "🌏 ", el("span", { text: t("World quiz") })),
		el(
			"div",
			{ class: "q-tools" },
			el("button", {
				type: "button",
				class: "q-icon",
				id: "sound",
				title: t("Sound"),
				"aria-label": t("Sound"),
				text: P.state.sound ? "🔊" : "🔇",
				onclick: (e: Event & { currentTarget: HTMLElement }) => {
					P.setSound(!P.state.sound);
					e.currentTarget.textContent = P.state.sound ? "🔊" : "🔇";
					play("tap");
				},
			}),
			(() => {
				const s = el(
					"select",
					{ id: "lang", "aria-label": t("Change language"), title: t("Change language") },
					LANGUAGES.map((l) => el("option", { value: l, text: langName(l), selected: l === lang })),
				) as HTMLSelectElement;
				s.addEventListener("change", () => {
					share({ lang: s.value });
					location.reload();
				});
				return s;
			})(),
		),
	);
	const home = el("main", { id: "view-home", class: "q-home" });
	const play_ = el("main", { id: "view-quiz", class: "q-quiz", hidden: true });
	const result = el("main", { id: "view-result", class: "q-result", hidden: true });
	const mapHost = el("div", { id: "map", class: "q-map" });
	const mapWrap = el("aside", { class: "q-map-wrap", hidden: true }, mapHost, el("div", { class: "q-map-hint", hidden: true }));
	root.replaceChildren(header, el("div", { class: "q-body" }, el("div", { class: "q-main" }, home, play_, result), mapWrap));

	// ---- 始めの面 ----
	function showHome() {
		clearInterval(timer);
		clearTimeout(advance);
		stopConfetti?.();
		stopConfetti = null;
		S.set = null;
		mapWrap.hidden = true;
		(S.mapView || null)?.clear(); // || null＝地図なし（false）も止める（?. は false を止めない）
		play_.hidden = result.hidden = true;
		home.hidden = false;
		const seg = <T>(items: T[], cur: T, set: (v: T) => void, render: (v: T) => Kid | Kid[]): HTMLElement =>
			el(
				"div",
				{ class: "q-seg", role: "radiogroup" },
				items.map((v) =>
					el(
						"button",
						{
							type: "button",
							role: "radio",
							"aria-checked": String(v === cur),
							class: v === cur ? "on" : "",
							onclick: () => {
								set(v);
								play("tap");
								showHome();
							},
						},
						render(v),
					),
				),
			);
		if (S.mode === "terrain" && !terrains) needTerrains();
		const loading = S.mode === "terrain" && !terrains;
		const poolN = pool(items(), { mode: S.mode, level: S.level, region: S.region }).length;
		const best = P.bestFor(S.mode, S.level, S.region);
		const due = P.mistakeKeys().filter((k) => P.isDue(k) && !!itemOf(k)).length;
		put(
			home,
			el(
				"section",
				{ class: "q-card q-pick" },
				el("h2", { text: t("What do you want to practice?") }),
				el(
					"div",
					{ class: "q-modes" },
					MODES.map((m) =>
						el(
							"button",
							{
								type: "button",
								class: `q-mode ${m === S.mode ? "on" : ""}`,
								"aria-pressed": String(m === S.mode),
								onclick: () => {
									S.mode = m;
									play("tap");
									showHome();
								},
							},
							el("span", { class: "q-mode-icon", text: MODE_ICON[m] }),
							el("span", { class: "q-mode-name", text: modeName(m) }),
							el("small", {
								text:
									m === "capital"
										? t("See a country and its flag, pick the capital.")
										: m === "flag"
											? t("See a flag, pick the country — and the other way round.")
											: m === "terrain"
												? t("See a mountain, river, lake or desert lit up on the globe, pick its name.")
												: t(
														"See a country lit up on the globe, pick its name. Level 3: find it on the globe yourself.",
													),
							}),
						),
					),
				),
				el("h3", { text: t("Level") }),
				seg(
					LEVELS,
					S.level,
					(v) => (S.level = v),
					(v) => [el("span", { text: LEVEL_ICON[v] + " " }), el("span", { text: levelName(v) })],
				),
				el("p", {
					class: "q-muted",
					text:
						S.mode === "terrain"
							? S.level === 1
								? t("The biggest landforms: continents, oceans, great mountain ranges, rivers and lakes.")
								: S.level === 2
									? t("Well-known landforms. Choices come from the same region.")
									: t("Every landform, small ones too.")
							: S.level === 1
								? t("Big, well-known countries. Choices come from anywhere.")
								: S.level === 2
									? t("Most countries. Choices come from the same region.")
									: t("Every country and territory, small ones too."),
				}),
				el("h3", { text: t("Where?") }),
				seg(
					REGIONS,
					S.region,
					(v) => (S.region = v),
					(v) => el("span", { text: regionName(REGION_EN[v]) }),
				),
				el("p", {
					class: "q-muted",
					text: loading
						? terrainErr
							? t("Could not load the landforms. Check your connection.")
							: t("Loading…")
						: S.mode === "terrain"
							? t("$1 landforms in this set", poolN)
							: t("$1 countries in this set", poolN),
				}),
				el("button", {
					type: "button",
					class: "q-start",
					disabled: poolN < 2,
					onclick: () => startSet(),
					text: t("Start! ($1 questions)", Math.min(SET_SIZE, poolN)),
				}),
				due
					? el("button", {
							type: "button",
							class: "q-start q-review",
							onclick: () => startSet({ review: true }),
							text:
								S.mode === "terrain"
									? t("Review the $1 landforms you missed", due)
									: t("Review the $1 countries you missed", due),
						})
					: null,
				best
					? el("p", { class: "q-muted", text: t("Your best here: $1 / $2 in $3", best.correct, best.total, fmtMs(best.ms)) })
					: null,
			),
			el(
				"section",
				{ class: "q-card q-stats" },
				el("h2", { text: t("Your progress") }),
				el(
					"div",
					{ class: "q-tiles" },
					tile(
						"📗",
						t("Countries learned"),
						`${Object.entries(P.state.seen).filter(([k, s]) => s.ok > 0 && byKey.has(k)).length} / ${countries.filter((c) => c.name).length}`,
					),
					terrains
						? tile(
								"⛰️",
								t("Landforms learned"),
								`${Object.entries(P.state.seen).filter(([k, s]) => s.ok > 0 && terrainByKey.has(k)).length} / ${terrains.length}`,
							)
						: null,
					tile("🧩", t("Quizzes played"), String(P.state.sets)),
					tile("🔥", t("Best streak"), String(P.state.bestStreak)),
					tile(
						"✅",
						t("Correct answers"),
						P.state.totalAnswered ? `${Math.round((100 * P.state.totalCorrect) / P.state.totalAnswered)}%` : "–",
					),
				),
				el("h3", { text: t("Badges") }),
				el(
					"div",
					{ class: "q-badges" },
					BADGES.map((b) =>
						el(
							"span",
							{ class: `q-badge ${P.state.badges.includes(b) ? "got" : ""}`, title: badgeName(b) },
							el("span", { class: "q-badge-icon", text: BADGE_ICON[b] }),
							el("span", { class: "q-badge-name", text: badgeName(b) }),
						),
					),
				),
				el("p", { class: "q-muted q-small", text: t("Scores and badges are kept on this device only.") }),
				el("button", {
					type: "button",
					class: "q-link",
					onclick: () => {
						if (confirm(t("Erase all scores and badges on this device?"))) {
							P.reset();
							showHome();
						}
					},
					text: t("Start over"),
				}),
			),
		);
		share({ mode: S.mode, level: String(S.level), region: S.region === "0" ? null : S.region });
	}
	const tile = (icon: string, label: string, value: string): HTMLElement =>
		el(
			"div",
			{ class: "q-tile" },
			el("span", { class: "q-tile-icon", text: icon }),
			el("strong", { text: value }),
			el("small", { text: label }),
		);

	// ---- 問題の面 ----
	let timer = 0,
		advance = 0,
		stopConfetti: (() => void) | null = null;
	async function startSet({ review = false, keys = null }: { review?: boolean; keys?: string[] | null } = {}): Promise<void> {
		const opts = { mode: S.mode, level: S.level, region: S.region };
		let set: Question[];
		// 決まった国だけ出す（間違えた国のやり直し・期限の来た復習）：選択肢は Lv.2 以上の裁き（同じ地域から）・範囲は世界
		const all = items();
		const fixed = (list: string[]): Question[] => {
			const lv = Math.max(S.level, 2),
				p = pool(all, { mode: S.mode, level: 3, region: "0" });
			return (list.map(itemOf).filter((c) => c && eligible(c, S.mode)) as QuizCountry[])
				.slice(0, SET_SIZE)
				.map((c, i) => makeQuestion(c, p, { mode: S.mode, level: lv, all, index: i }));
		};
		if (keys) set = fixed(keys);
		else if (review)
			set = fixed(
				P.mistakeKeys()
					.filter((k) => P.isDue(k))
					.sort((a, b) => (P.state.mistakes[b].wrong || 0) - (P.state.mistakes[a].wrong || 0)),
			);
		else set = buildSet(all, opts, { mistakes: P.state.mistakes, recent: P.state.recent });
		if (!set.length) return;
		Object.assign(S, { set, i: 0, correct: 0, wrong: [], t0: performance.now(), review });
		home.hidden = result.hidden = true;
		play_.hidden = false;
		mapWrap.hidden = !S.mapWanted;
		if (S.mapWanted) ensureMap();
		clearInterval(timer);
		timer = setInterval(() => {
			const e = play_.querySelector(".q-time");
			if (e) e.textContent = fmtMs(performance.now() - S.t0);
		}, 500);
		play("tap");
		renderQuestion();
	}
	let opening: Promise<QuizMap | false> | null = null;
	function ensureMap(): Promise<QuizMap | false | null> {
		if (S.mapView !== null) return Promise.resolve(S.mapView);
		// 開けない（WebGPU が無いなど）＝地図なしで続ける
		return (opening ??= import("./map.ts")
			.then((m) => m.openMap(mapHost, lang))
			.catch((e: unknown): false => {
				console.warn(e);
				mapWrap.hidden = true;
				return false;
			})
			.then((v) => (S.mapView = v)));
	}
	function renderQuestion() {
		clearTimeout(advance);
		if (window.scrollY) window.scrollTo(0, 0); // 前の問で下までスクロールしていても、問題文が上の帯に隠れないよう頭から
		const Q = S.set![S.i],
			c = Q.answer;
		S.answered = false;
		(S.mapView || null)?.clear?.();
		const hint = mapWrap.querySelector<HTMLElement>(".q-map-hint")!;
		hint.hidden = true;
		const head = el(
			"div",
			{ class: "q-head" },
			el("span", { class: "q-count", text: t("Question $1 of $2", S.i + 1, S.set!.length) }),
			el(
				"span",
				{ class: "q-dots" },
				S.set!.map((_, k) =>
					el("i", {
						class: k < S.i ? (S.wrong.some((w) => w.key === S.set![k].answer.key) ? "ng" : "ok") : k === S.i ? "now" : "",
					}),
				),
			),
			el("span", { class: "q-time", text: fmtMs(performance.now() - S.t0) }),
			el("button", {
				type: "button",
				class: "q-quit",
				onclick: () => {
					clearInterval(timer);
					showHome();
				},
				text: t("Quit"),
			}),
		);
		const prompt = el("div", { class: `q-prompt kind-${Q.kind}` }); // 種類の印は kind- で（旧 q-${kind} は地図の器 .q-map＝position:absolute と同名で、地図の問だけ問題文が選択肢に被さった）
		const choices = el("div", { class: `q-choices ${Q.kind === "name" ? "flags" : ""}`, role: "group" });
		if (Q.kind === "capital")
			prompt.append(flagImg(c, "big"), el("h2", {}, nameOf(c)), el("p", { class: "q-ask", text: t("What is the capital?") }));
		else if (Q.kind === "flag") prompt.append(flagImg(c, "big"), el("p", { class: "q-ask", text: t("Whose flag is this?") }));
		else if (Q.kind === "name")
			prompt.append(el("h2", {}, nameOf(c)), el("p", { class: "q-ask", text: t("Which flag is this country's?") }));
		else if (Q.kind === "map") prompt.append(el("p", { class: "q-ask q-ask-map", text: t("Which country is lit up on the globe?") }));
		else if (Q.kind === "terrain") {
			prompt.append(
				el("p", { class: "q-cat", text: `${terrainIcon(c)} ${categoryName(c.category!)}` }),
				el("p", { class: "q-ask q-ask-map", text: t("What is the name of the place lit up on the globe?") }),
			);
			if (S.mapView === false) prompt.append(nearHint(c));
		} // 地図が無い＝近くの国を手がかりに
		else
			prompt.append(
				flagImg(c, "big"),
				el("h2", {}, nameOf(c)),
				el("p", { class: "q-ask", text: t("Tap this country on the globe.") }),
			);
		Q.choices.forEach((o, k) =>
			choices.append(
				el(
					"button",
					{ type: "button", class: "q-choice", "data-key": o.key, onclick: () => answer(o), "aria-keyshortcuts": String(k + 1) },
					el("kbd", { text: String(k + 1) }),
					Q.kind === "name"
						? flagImg(o, "choice")
						: Q.kind === "capital"
							? el("span", { class: "q-choice-text", text: o.capital })
							: nameOf(o),
				),
			),
		);
		const fact = el("div", { class: "q-fact", hidden: true });
		const next = el("button", {
			type: "button",
			class: "q-next",
			hidden: true,
			onclick: () => nextQuestion(),
			text: S.i + 1 < S.set!.length ? t("Next →") : t("See the result"),
		});
		put(play_, head, prompt, choices, fact, next);
		if (Q.kind === "map" || Q.kind === "tap" || Q.kind === "terrain") {
			mapWrap.hidden = false;
			ensureMap()
				.then(async (v) => {
					if (!v || S.set![S.i] !== Q) return;
					if (Q.kind === "map" || Q.kind === "terrain")
						await v.focus(c, { pad: S.level === 1 ? 3 : 2 }); // Lv.1 は引いて見せる（周りの国で分かる）
					else {
						v.region(S.region === "0" ? regionOf(c) : S.region);
						hint.hidden = false;
						hint.textContent = t("Loading the map…");
						const armed = await v.arm((key, ll) => tapAnswer(key, ll));
						if (S.set![S.i] !== Q) return;
						if (armed) hint.textContent = t("Tap the country");
						else {
							hint.hidden = true;
							fallbackTap(Q);
						} // 国の形が読めない＝選択肢の問に落とす
					}
				})
				.catch(() => {
					if (S.set![S.i] === Q && Q.kind === "tap") fallbackTap(Q);
				});
			ensureMap().then((v) => {
				if (!v && S.set![S.i] === Q && Q.kind === "terrain" && !prompt.querySelector(".q-near")) prompt.append(nearHint(c));
			}); // 地図が起きなかった
			if (S.mapView === false && Q.kind === "tap") fallbackTap(Q);
		}
	}
	const regionOf = (c: QuizCountry): string => c.region;
	const nearHint = (c: QuizCountry): HTMLElement =>
		el("p", { class: "q-muted q-near", text: t("Near $1", (c.near || []).join(" · ") || regionName(REGION_EN["0"])) });
	// 地図が無い環境で Lv.3 の地図モードに来た＝選択肢の問に落とす
	function fallbackTap(Q: Question): void {
		Object.assign(
			Q,
			makeQuestion(Q.answer, pool(countries, { mode: "map", level: 3, region: S.region }), { mode: "map", level: 2, all: countries }),
		);
		renderQuestion();
	}
	function tapAnswer(key: string | null, lngLat: [number, number]): void {
		if (S.answered) return;
		const Q = S.set![S.i],
			a = Q.answer,
			hit = key ? byKey.get(key) : null;
		const inside = !!hit && (hit.key === a.key || hit.territory === a.key || a.territory === hit.key);
		(S.mapView || null)?.disarm();
		const r = inside || !lngLat || !S.mapView ? null : S.mapView.reach(a, lngLat); // 外れ＝形までの距離を測る（小さい国は指で押し損ねる）
		if (S.answered || S.set![S.i] !== Q) return;
		const ok = tapHits({ inside, hitOther: !!hit, px: r?.px ?? Infinity, size: r?.size ?? 0 });
		(S.mapView || null)?.mark(ok && !inside ? a.key : key, lngLat); // 近くで救った時は正解の国に印
		judge(ok, ok ? a : hit);
	}
	function answer(o: QuizCountry): void {
		if (S.answered) return;
		const Q = S.set![S.i],
			ok = o.key === Q.answer.key;
		for (const b of play_.querySelectorAll<HTMLButtonElement>(".q-choice")) {
			b.disabled = true;
			if (b.dataset.key === Q.answer.key) b.classList.add("ok");
			else if (b.dataset.key === o.key) b.classList.add("ng");
		}
		judge(ok, o);
	}
	function judge(ok: boolean, picked: QuizCountry | null | undefined): void {
		const Q = S.set![S.i],
			c = Q.answer;
		S.answered = true;
		const streak = P.answer(c.key, ok);
		if (ok) S.correct++;
		else S.wrong.push(c);
		play(ok ? "correct" : "wrong");
		const fact = play_.querySelector<HTMLElement>(".q-fact")!,
			next = play_.querySelector<HTMLElement>(".q-next")!;
		const verdict = el("div", {
			class: `q-verdict ${ok ? "ok" : "ng"}`,
			text: ok ? (streak >= 3 ? t("Correct! $1 in a row!", streak) : t("Correct!")) : t("Not quite. The answer is…"),
		});
		const pop = roundPopulation(c.population);
		if (c.category) {
			// 地形＝分類・地域・物理量（山は標高・川は長さ・他は面積。無ければ有る物）
			const num = (v: number): string => {
				try {
					return new Intl.NumberFormat(numLocale(lang), { numberingSystem: "latn", maximumFractionDigits: 0 }).format(v);
				} catch {
					return String(Math.round(v));
				}
			};
			const elev = c.elevation != null && c.elevation > 0 ? t("Elevation: $1 m", num(c.elevation)) : null,
				len = c.length ? t("Length: $1 km", num(c.length)) : null,
				area = c.area ? t("Area: $1 km²", num(c.area)) : null;
			const size = HIGH.has(c.category) ? elev || area : LONG.has(c.category) ? len || area : area || len || elev;
			put(
				fact,
				verdict,
				el(
					"div",
					{ class: "q-fact-card" },
					el("span", { class: "q-fact-icon", text: terrainIcon(c) }),
					el(
						"div",
						{},
						el("strong", {}, nameOf(c)),
						el("div", {
							class: "q-fact-row",
							text: [categoryName(c.category), c.region ? regionName(REGION_EN[c.region] || "") : null]
								.filter(Boolean)
								.join(" · "),
						}),
						size ? el("div", { class: "q-fact-row", text: size }) : null,
						!ok && picked && picked.key !== c.key
							? el("div", { class: "q-fact-row q-muted", text: t("You picked $1", picked.name) })
							: null,
					),
				),
			);
		} else
			put(
				fact,
				verdict,
				el(
					"div",
					{ class: "q-fact-card" },
					flagImg(c, "small"),
					el(
						"div",
						{},
						el("strong", {}, nameOf(c)),
						el("div", { class: "q-fact-row", text: c.capital ? t("Capital: $1", c.capital) : "" }),
						el("div", {
							class: "q-fact-row",
							text: [regionName(REGION_EN[c.region] || ""), pop ? t("Population: about $1", fmtInt(pop)) : null]
								.filter(Boolean)
								.join(" · "),
						}),
						!ok && picked && picked.key !== c.key
							? el("div", {
									class: "q-fact-row q-muted",
									text:
										Q.kind === "capital"
											? t("$1 is the capital of $2", picked.capital, picked.name)
											: t("You picked $1", picked.name),
								})
							: null,
					),
				),
			);
		fact.hidden = false;
		next.hidden = false;
		next.focus({ preventScroll: true }); // focus の自動スクロールで次の問の頭が上の帯の下に潜らない
		if (S.mapWanted && Q.kind !== "map" && Q.kind !== "terrain") {
			mapWrap.hidden = false;
			void ensureMap().then(
				(v): unknown => v && S.set![S.i] === Q && v.focus(c, { pad: Q.kind === "tap" ? 2 : 1.8, keepMark: Q.kind === "tap" }),
			);
		} // 押した所の赤い印は残す＝正解と見比べる
		if (ok && Q.kind !== "tap") advance = setTimeout(() => S.set![S.i] === Q && S.answered && nextQuestion(), 1600); // 正解はテンポよく次へ（間違いは見て覚える＝押すまで待つ）
	}
	function nextQuestion() {
		clearTimeout(advance);
		if (++S.i >= S.set!.length) return showResult();
		renderQuestion();
	}
	addEventListener("keydown", (e) => {
		if ((e.target as Element).closest?.("button, select, input")) return; // ボタンの上の Enter はボタン自身が受ける（二重に進めない）
		if (play_.hidden || S.answered) {
			if (!play_.hidden && S.answered && (e.key === "Enter" || e.key === " ")) {
				e.preventDefault();
				nextQuestion();
			}
			return;
		}
		const n = +e.key;
		if (n >= 1 && n <= 4) {
			const b = play_.querySelectorAll<HTMLButtonElement>(".q-choice")[n - 1];
			b && !b.disabled && b.click();
		}
	});

	// ---- 結果の面 ----
	function showResult() {
		clearInterval(timer);
		const ms = performance.now() - S.t0,
			total = S.set!.length,
			n = S.correct,
			st = stars(n, total);
		const p = pool(items(), { mode: S.mode, level: S.level, region: S.region });
		const r = S.review
			? { got: [], best: null, isBest: false }
			: P.finish({ mode: S.mode, level: S.level, region: S.region, correct: n, total, ms, poolKeys: p.map((c) => c.key) });
		play(st === 3 ? "fanfare" : "correct");
		if (r.got.length) setTimeout(() => play("badge"), 700);
		play_.hidden = true;
		result.hidden = false;
		mapWrap.hidden = !S.mapWanted || S.mapView === false;
		put(
			result,
			el(
				"section",
				{ class: "q-card q-score" },
				el(
					"div",
					{ class: "q-stars", "aria-label": t("$1 of 3 stars", st) },
					[1, 2, 3].map((k) => el("span", { class: k <= st ? "lit" : "", text: "★" })),
				),
				el("h2", { text: st === 3 ? t("Perfect!") : st === 2 ? t("Great job!") : st === 1 ? t("Nice try!") : t("Keep going!") }),
				el("p", { class: "q-big", text: t("$1 / $2 correct", n, total) }),
				el("p", {
					class: "q-muted",
					text:
						t("Time: $1", fmtMs(ms)) +
						(r.isBest
							? " · " + t("New best!")
							: r.best
								? " · " + t("Best: $1 / $2 in $3", r.best.correct, r.best.total, fmtMs(r.best.ms))
								: ""),
				}),
				el("p", { class: "q-muted", text: `${modeName(S.mode)} · ${levelName(S.level)} · ${regionName(REGION_EN[S.region])}` }),
				r.got.length
					? el(
							"div",
							{ class: "q-new-badges" },
							el("h3", { text: t("New badge!") }),
							r.got.map((b) =>
								el(
									"span",
									{ class: "q-badge got" },
									el("span", { class: "q-badge-icon", text: BADGE_ICON[b] }),
									el("span", { class: "q-badge-name", text: badgeName(b) }),
								),
							),
						)
					: null,
				el(
					"div",
					{ class: "q-actions" },
					st === 3 ? null : el("button", { type: "button", class: "q-start", onclick: () => startSet(), text: t("Play again") }), // 全問正解は「もう一度」を出さない＝花吹雪で締める
					S.wrong.length
						? el("button", {
								type: "button",
								class: "q-start q-review",
								onclick: () => startSet({ keys: S.wrong.map((c) => c.key) }),
								text: t("Retry the $1 you missed", S.wrong.length),
							})
						: null,
					el("button", { type: "button", class: "q-start q-home-btn", onclick: () => showHome(), text: t("Back to start") }),
				),
			),
			S.wrong.length
				? el(
						"section",
						{ class: "q-card" },
						el("h3", { text: t("Remember these") }),
						el(
							"ul",
							{ class: "q-missed" },
							S.wrong.map((c) =>
								el(
									"li",
									{ onclick: () => (S.mapView || null)?.focus(c, { pad: 1.8 }) },
									c.category ? null : flagImg(c, "small"),
									el(
										"span",
										{},
										nameOf(c),
										c.capital
											? el("small", { text: " · " + c.capital })
											: c.category
												? el("small", { text: " · " + categoryName(c.category) })
												: null,
									),
								),
							),
						),
					)
				: null,
			el("section", {
				class: "q-card q-muted q-small",
				text:
					S.mode === "terrain"
						? t("Landform data: ortho-earth World database (Natural Earth, Wikidata).")
						: t("Country data: ortho-earth World database (Natural Earth, Wikidata, UN). Flags: Wikimedia Commons."),
			}),
		);
		if (S.wrong.length) (S.mapView || null)?.focus(S.wrong[0], { pad: 1.8 });
		stopConfetti?.();
		stopConfetti = st === 3 ? confetti() : null;
	}

	if (q.has("start") && S.mode === "terrain") {
		needTerrains();
		await terrainP;
	}
	if (q.has("start") && (S.mode !== "terrain" || terrains)) startSet();
	else showHome();
	return S;
}
const root = document.getElementById("app")!;
document.documentElement.lang = lang;
if (["ar", "fa", "he", "ur"].includes(lang)) document.documentElement.dir = "rtl";
document.title = t(document.title);
mountApp(root).then(
	(quiz) => Object.assign(window, { quiz, quizReady: true }),
	(e: unknown) => {
		console.warn(e);
		root.replaceChildren(el("p", { class: "q-card", role: "alert", text: t("Could not load the countries. Check your connection.") }));
	},
);
