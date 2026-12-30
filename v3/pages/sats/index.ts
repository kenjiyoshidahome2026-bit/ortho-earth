// 人工衛星（v2 の /globe/sats/）：いま動いている約 1 万 6 千機を、軌道要素（CelesTrak）から SGP4 で計算して、地球のまわりに置く。
// 押すと、その衛星の軌道・真下の跡・高さと速さ。時刻は下の棒で進める・戻す。
// URL：?data=<OMM の CSV>（置き場を替える）
import { make } from "../../part/index.ts";
import { apply, flip, toLonLat, unit } from "../../src/math.ts";
import type { V3 } from "../../src/math.ts";
import { axesAt, helioAt } from "../../src/space.ts";
import { buildPanel, lang, startPage, wholeEarth } from "../page.ts";
import type { Page } from "../page.ts";
import { Dots, shaded } from "./dots.ts";
import { DAY, FAR, KINDS, NEAR, STATIONS, held, isCsv, pathOf, readSats, stateAt } from "./orbits.ts";
import type { Sat } from "./orbits.ts";
import "../rich.css";
import "./sats.css";

const SOURCE = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv",
	/** 控え（.github/workflows/sats-backup.yml が 1 日 1 回置く） */ BACKUP =
		"https://raw.githubusercontent.com/kenjiyoshidahome2026-bit/ortho-earth/sats-data/active.csv",
	KEEP = "v3-sats",
	FRESH = 2 * 3600000,
	/** 時刻の進み方（1 秒に何秒）と、その名前 */ RATES: [number, string][] = [
		[-86400, "1 day/s"],
		[-3600, "1 hour/s"],
		[-60, "1 min/s"],
		[0, "Paused"],
		[1, "Real time"],
		[60, "1 min/s"],
		[600, ""],
		[3600, "1 hour/s"],
		[86400, "1 day/s"],
	];

/** 軌道要素を取る：CelesTrak → 断られたら控え → 前に取った物。CelesTrak は同じ相手（IP）に 2 時間に 1 回しか返さないので、2 時間は手元の物を使う */
async function load(own: string | null): Promise<Sat[]> {
	const cache = own ? null : await caches.open(KEEP).catch(() => null),
		kept = await cache?.match(SOURCE);
	if (kept && Date.now() - Number(kept.headers.get("x-at")) < FRESH) return readSats(await kept.text());
	let best: Sat[] = [],
		text = "";
	for (const url of own ? [own] : [SOURCE, BACKUP])
		try {
			const r = await fetch(url),
				got = r.ok ? await r.text() : "",
				list = isCsv(got) ? readSats(got) : [];
			if (newest(list) > newest(best)) [best, text] = [list, got];
			if (Date.now() - newest(best) < NEAR * DAY) break;
		} catch {
			/* 次へ */
		}
	const old = kept ? readSats(await kept.text()) : [];
	if (newest(old) > newest(best)) return old;
	if (!best.length) throw new Error("no orbital data");
	void cache?.put(SOURCE, new Response(text, { headers: { "x-at": String(Date.now()) } })).catch(() => {});
	return best;
}
/** 一番新しい軌道要素の時刻（打ち上げ予定の、先の時刻の物は除く）。無ければ 0 */
const newest = (list: Sat[]): number => list.reduce((m, s) => (s.epoch <= Date.now() && s.epoch > m ? s.epoch : m), 0);

async function sats({ globe, t }: Page): Promise<void> {
	globe.setLight(true);
	const num = (n: number): string => n.toLocaleString(lang),
		dots = new Dots(globe.brush, () => globe.time);
	let list: Sat[] = [],
		stations: number[] = [],
		pick = -1,
		pathAt = 0,
		fresh = 0;
	globe.addExtra({ veil: dots, aloft: true });

	// ───────── 盤 ─────────
	const find = make("input", {
			type: "search",
			placeholder: t("Search satellites (name or NORAD ID)"),
			ariaLabel: t("Search satellites (name or NORAD ID)"),
			autocomplete: "off",
			spellcheck: false,
		}),
		hits = make("ul", { className: "hits" }),
		status = make("p", { role: "status", textContent: t("Loading orbits…") }),
		honest = make("p", { className: "honest", hidden: true }),
		rows = make("div", {}),
		card = make("div", { className: "card", hidden: true }),
		from = make("p", {}),
		panel = buildPanel(
			t("Satellites in orbit now"),
			t,
			status,
			honest,
			find,
			hits,
			rows,
			card,
			make("p", { textContent: t("Click a dot to see its orbit") }),
			make("p", { textContent: t("Faint dots are in Earth's shadow") }),
			from,
		),
		tip = make("div", { id: "tip", hidden: true });
	panel.classList.add("rich", "sats");
	const counts = KINDS.map((k, i) => {
		const box = make("input", { type: "checkbox", checked: true }),
			sw = make("i", { className: "sw" }),
			n = make("small", {});
		sw.style.background = `rgb(${k.color})`;
		box.onchange = () => {
			dots.on[i] = box.checked;
			globe.redraw();
		};
		rows.append(make("label", {}, box, sw, k.key === "starlink" ? k.name : t(k.name), n));
		return n;
	});

	// ───────── 時刻の棒 ─────────
	const button = (text: string, label: string, run: () => void): HTMLButtonElement => {
			const b = make("button", { type: "button", textContent: text, ariaLabel: label, title: label });
			b.onclick = run;
			return b;
		},
		rateAt = (): number => (globe.live ? 1 : globe.rate),
		setRate = (r: number): void => {
			globe.setRate(r);
			clock();
			globe.redraw();
		},
		shift = (by: number): void => {
			const i = RATES.findIndex(([r]) => r === rateAt());
			setRate(RATES[Math.min(RATES.length - 1, Math.max(0, (i < 0 ? 4 : i) + by))][0]);
		},
		play = button("❚❚", t("Play / pause"), () => setRate(rateAt() ? 0 : 1)),
		pace = make("span", {}),
		when = make("input", { type: "datetime-local", min: "1957-10-04T00:00", max: "2049-12-31T23:59", ariaLabel: t("Time") }),
		bar = make(
			"div",
			{ id: "clock" },
			button("◀◀", t("Slower — keep pressing to run time backwards"), () => shift(-1)),
			play,
			button("▶▶", t("Faster"), () => shift(1)),
			pace,
			when,
			button(t("Now"), t("Back to the present"), () => {
				globe.setTime(null);
				renew();
			}),
		),
		/** 棒の表示を、今の時刻に合わせる */
		clock = (): void => {
			const r = rateAt(),
				name = RATES.find(([v]) => v === r)?.[1];
			play.textContent = r ? "❚❚" : "▶";
			pace.textContent = `${r < 0 ? "−" : ""}${name ? t(name) : `×${r}`}`;
			if (document.activeElement !== when) {
				const d = new Date(globe.time);
				when.value = new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
			}
		};
	bar.dir = "ltr";
	when.onchange = () => {
		const v = new Date(when.value).getTime();
		if (!Number.isFinite(v)) return;
		const r = rateAt();
		globe.setTime(v);
		globe.setRate(r);
		renew();
	};
	document.body.append(bar, tip);

	// ───────── 計算 ─────────
	const tags = new Map<number, HTMLElement>(),
		title = (i: number): string => STATIONS.get(list[i].norad) ?? list[i].name;
	let said = "";
	/** 全部の衛星を、今の時刻の場所へ */
	function renew(): void {
		if (!list.length) return clock();
		const now = globe.time,
			year = new Date(now).getUTCFullYear(),
			data = new Float32Array(list.length * 8),
			n = KINDS.map(() => 0);
		let young = 0;
		list.forEach((s, i) => {
			const born = s.year <= year,
				at = held(s, now),
				p = born ? stateAt(s, at) : null;
			if (!born) young++;
			data[i * 8 + 3] = p ? s.kind : 9;
			if (!p) return;
			n[s.kind]++;
			data.set(p.at, i * 8);
			if (at === now) data.set(p.v, i * 8 + 4);
		});
		dots.put(data, now, sunAt(now));
		const gap = Math.abs(now - fresh) / DAY,
			key = [n, young ? year : "", gap > FAR ? 2 : gap > NEAR ? 1 : 0].join();
		if (key !== said) {
			said = key;
			counts.forEach((e, i) => (e.textContent = num(n[i])));
			status.textContent = t("Showing $1 ##count", num(n.reduce((a, b) => a + b)));
			const notes = [
				young && t("Only satellites launched by $1 that are still active today", year),
				gap > FAR
					? t("Positions at this time are unknown — shown on today's orbits as a guide")
					: gap > NEAR &&
						t(
							"Positions are approximate — the orbit data is from $1",
							new Date(fresh).toLocaleDateString(lang, { year: "numeric", month: "short", day: "numeric" }),
						),
			].filter((s) => !!s);
			honest.hidden = !notes.length;
			honest.replaceChildren(...notes.map((textContent) => make("span", { textContent: textContent as string })));
		}
		if (Math.abs(now - pathAt) > 15000) route();
		clock();
		globe.redraw();
	}
	function route(): void {
		pathAt = globe.time;
		const s = list[pick];
		dots.mark(stations, pick, s ? pathOf(s, pathAt) : null, s && STATIONS.has(s.norad) ? [255, 255, 255] : KINDS[s?.kind ?? 0].color);
	}
	/** 選んだ衛星の高さと速さ */
	let written = "";
	function tell(): void {
		const s = list[pick],
			p = s && dots.place(pick),
			real = p && stateAt(s, held(s, globe.time));
		card.hidden = !s;
		if (!s) return;
		const lines = real
				? [
						t("Altitude $1 km · speed $2 km/s", num(Math.round(toLonLat(real.at)[2] / 1000)), inertial(real).toFixed(2)),
						t(shaded(p, dots.sun) ? "In Earth's shadow" : "In sunlight"),
					]
				: [],
			key = [s.name, ...lines].join("|");
		if (key === written) return;
		written = key;
		card.replaceChildren(make("b", { textContent: s.name }), ...lines.map((textContent) => make("span", { textContent })));
	}
	function choose(i: number): void {
		pick = i;
		tip.hidden = true;
		for (const e of tags.values()) e.remove();
		tags.clear();
		for (const k of new Set([...stations, ...(i < 0 ? [] : [i])])) {
			const e = make("div", { className: "sat", textContent: title(k) });
			tags.set(k, e);
			document.body.append(e);
		}
		route();
		tell();
		globe.redraw();
	}
	globe.on("frame", () => {
		for (const [i, e] of tags) {
			const p = dots.where(i);
			e.hidden = !p;
			if (p) e.style.translate = `${p[0]}px ${p[1]}px`;
		}
	});
	const ground = document.getElementById("globe")!;
	globe.claim((x, y) => {
		const i = dots.pick(x, y, 10);
		if (i >= 0) choose(i);
	});
	ground.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch" || e.buttons) return void (tip.hidden = true);
		const i = dots.pick(e.offsetX, e.offsetY, 7);
		tip.hidden = i < 0 || tags.has(i);
		if (tip.hidden) return;
		tip.textContent = title(i);
		tip.style.left = `${e.offsetX + 12}px`;
		tip.style.top = `${e.offsetY - 12}px`;
	});
	ground.addEventListener("pointerleave", () => void (tip.hidden = true));

	// ───────── 探す ─────────
	const look = (): number[] => {
		const q = find.value.trim().toUpperCase(),
			ok = /^\d+$/.test(q)
				? (s: Sat) => String(s.norad).startsWith(q)
				: (s: Sat) => s.name.toUpperCase().includes(q) || !!STATIONS.get(s.norad)?.toUpperCase().includes(q),
			got: number[] = [];
		if (q) for (let i = 0; i < list.length && got.length < 8; i++) if (ok(list[i])) got.push(i);
		return got;
	};
	const goTo = (i: number): void => {
		choose(i);
		const p = stateAt(list[i], held(list[i], globe.time));
		if (!p) return;
		const [lon, lat] = toLonLat(p.at);
		void globe.flyTo({ lon, lat });
	};
	find.oninput = () => {
		const got = look();
		hits.replaceChildren(
			...(got.length || !find.value.trim() || !list.length
				? got.map((i) => {
						const b = make(
							"button",
							{ type: "button" },
							make("span", { textContent: title(i) }),
							make("small", { textContent: String(list[i].norad) }),
						);
						b.onclick = () => goTo(i);
						return make("li", {}, b);
					})
				: [make("li", { textContent: t("No satellite matches") })]),
		);
	};
	find.onkeydown = (e) => {
		if (e.key === "Enter") {
			const [i] = look();
			if (i !== undefined) goTo(i);
		} else if (e.key === "Escape") {
			find.value = "";
			hits.replaceChildren();
		}
	};

	// ───────── データ ─────────
	clock();
	try {
		list = await load(new URLSearchParams(location.search).get("data"));
	} catch {
		status.textContent = t("Could not load orbital data");
		return;
	}
	fresh = newest(list);
	from.textContent = t(
		"Orbital data: CelesTrak (NORAD GP) · $1",
		new Date(fresh).toLocaleString(lang, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
	);
	stations = list.flatMap((s, i) => (STATIONS.has(s.norad) ? [i] : []));
	renew();
	choose(list.findIndex((s) => s.norad === 25544));
	// 全機の計算は約 10 ms。間のコマは直線で伸ばすので、実時間なら 1 秒に 1 回、早送りでは 20 秒分ごとで足りる
	let last = performance.now(),
		moved = last;
	setInterval(() => {
		const r = rateAt(),
			now = performance.now();
		if (!r || document.hidden) return;
		if (now - last >= 1000 || Math.abs(globe.time - dots.at) >= 20000) {
			last = now;
			renew();
		}
		if (now - moved >= 100) {
			moved = now;
			tell();
			globe.redraw();
		}
	}, 33);
	Object.assign(window, { satsReady: true, dots });
}
/** 地球から太陽への向き（地球に固定した座標） */
const sunAt = (t: number): V3 => {
	const [x, y, z] = helioAt("earth", t);
	return unit(apply(flip(axesAt("earth", t)), [-x, -y, -z]));
};
/** 宇宙から見た速さ（km/s）＝地球に固定した速度に、自転の分を戻す */
const inertial = ({ at, v }: NonNullable<ReturnType<typeof stateAt>>): number =>
	Math.hypot(v[0] - 7.2921159e-5 * at[1], v[1] + 7.2921159e-5 * at[0], v[2]) / 1000;

void startPage("sats.json", { view: { lon: 140, lat: 25, zoom: wholeEarth() - 0.7 } }, sats);
