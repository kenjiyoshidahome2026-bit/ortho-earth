// シーンの編集（v2 の /japan/scene）：地図を構図して「撮影」すると、今の視点が台本の 1 行になる。並べ替え・秒・字幕を直し、試し見して、.scenes か動画に書き出す。
// 舞台の枠（#frame）が作品の画角で、地図はその中に描く＝見えている通りに上演される。上演は drop/stage.ts、動画は drop/film.ts、台本の芯は doc.ts。
// 下書きは localStorage に残る。URL の視点（#）は、いつもの頁と同じ。
import type { Stage } from "../../drop/stage.ts";
import { say } from "../../drop/scenes.ts";
import { make } from "../../part/index.ts";
import { buildHash, parseHash } from "../../src/camera.ts";
import { lang, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { FRAMES, History, aim, blank, docOf, hashOf, hashesIn, isVia, moveOf, planOf, putWord, setMove, wordOf } from "./doc.ts";
import type { Doc, Grip, Move, Plan, Row } from "./doc.ts";
import { TEMPLATES } from "./templates.ts";
import "./scene.css";

const DRAFT = "v3.scene",
	set = document.getElementById("set")!,
	frame = document.getElementById("frame")!,
	line = document.getElementById("line")!,
	desk = document.getElementById("desk")!;

function editor({ globe, t }: Page): void {
	let doc: Doc = blank(),
		sel = -1,
		plan: Plan | null = null,
		stage: Stage | null = null,
		live = -1,
		at = 0,
		music: File | null = null,
		filming: AbortController | null = null;
	try {
		doc = docOf(JSON.parse(localStorage.getItem(DRAFT) ?? "null")) ?? doc;
	} catch {} // 壊れた下書き
	const past = new History(() => ({ doc, sel }));
	const button = (text: string, title: string, f: (b: HTMLButtonElement) => unknown): HTMLButtonElement => {
		const b = make("button", { type: "button", textContent: text, title });
		b.onclick = () => void f(b);
		return b;
	};
	const note = make("output", { id: "note" });
	let fade = 0;
	const tell = (s: string, stay = false): void => {
		note.textContent = s;
		clearTimeout(fade);
		if (!stay) fade = window.setTimeout(() => (note.textContent = ""), 5000);
	};
	const hash = (): string => buildHash(globe.view),
		clock = (s: number): string => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`,
		fileName = (): string => (doc.title || "untitled").replace(/[\\/:*?"<>|]/g, "_"),
		save = (b: Blob, name: string): void => {
			const a = make("a", { href: URL.createObjectURL(b), download: name });
			a.click();
			setTimeout(() => URL.revokeObjectURL(a.href), 60000);
		};

	// ---- 舞台の枠
	const fit = (): void => {
		const f = FRAMES[doc.frame],
			w = set.clientWidth - 24,
			h = set.clientHeight - 24 - line.offsetHeight,
			k = f ? Math.max(1, Math.min(w / f[0], h / f[1])) : 0;
		frame.style.width = `${f ? Math.round(f[0] * k) : w}px`;
		frame.style.height = `${f ? Math.round(f[1] * k) : h}px`;
		replan();
	};
	addEventListener("resize", fit);

	// ---- 変える：控える → 直す → 描き直す
	let wait = 0;
	const kept = (): void => {
		clearTimeout(wait);
		wait = window.setTimeout(() => {
			try {
				localStorage.setItem(DRAFT, JSON.stringify(doc));
			} catch {} // 容量
		}, 300);
		replan();
	};
	const change = (f: () => void): void => {
		end();
		past.keep();
		f();
		kept();
		draw();
	};
	/** 欄に打つ間：描き直さない。1 つの欄を直し終えるまでを、1 回のやり直しにする */
	const typing = (el: HTMLInputElement | HTMLSelectElement, f: (v: string) => void): void => {
		let fresh = true;
		el.addEventListener("focus", () => (fresh = true));
		el.addEventListener("input", () => {
			if (fresh) past.keep();
			fresh = false;
			f(el.value);
			kept();
			buttons();
		});
	};
	const step = (undo: boolean): void => {
		const was = past.step(undo);
		if (!was) return;
		end();
		({ doc, sel } = was);
		kept();
		draw();
		fit();
	};
	const open = (o: unknown): boolean => {
		const d = docOf(o);
		if (!d) return false;
		change(() => {
			doc = d;
			sel = -1;
		});
		fit();
		return true;
	};

	// ---- 小さな絵（構図ごとに 1 枚。撮影の時は見えているまま、行へ跳んだ時は揃うのを待って撮る）
	const pictures = new Map<string, string>();
	const picture = async (h: string, wait = 0): Promise<void> => {
		if (pictures.has(h) || hash() !== h) return;
		const c = await globe.snapshot({ labels: false, wait }).catch(() => null);
		if (!c || hash() !== h) return;
		const out = make("canvas", { width: 128, height: 72 }),
			k = Math.max(128 / c.width, 72 / c.height);
		out.getContext("2d")!.drawImage(c, (128 - c.width * k) / 2, (72 - c.height * k) / 2, c.width * k, c.height * k);
		pictures.set(h, out.toDataURL("image/webp", 0.7));
		for (const el of rows.querySelectorAll<HTMLElement>(".thumb"))
			if (el.dataset.at === h) el.style.backgroundImage = `url("${pictures.get(h)}")`;
	};

	// ---- 撮る
	const add = (...list: Row[]): void =>
		change(() => {
			const i = sel >= 0 && sel < doc.scenes.length ? sel + 1 : doc.scenes.length;
			doc.scenes.splice(i, 0, ...list);
			sel = i + list.length - 1;
		});
	const shoot = (key: "view" | "via"): void => {
		const h = hash();
		add(key === "view" ? { title: "", view: h } : { via: h });
		void picture(h);
	};
	/** 道の記録：地図が止まるたびに、通過点を 1 つ足す */
	let tour: { last: string; n: number; off(): void } | null = null;
	const record = (): void => {
		if (tour) {
			tour.off();
			tell(t("Path recorded: $1 waypoint(s)", tour.n));
			tour = null;
		} else {
			end();
			const now = (tour = { last: hash(), n: 0, off: () => {} });
			now.off = globe.on("idle", () => {
				if (hash() === now.last || stage) return;
				now.last = hash();
				now.n++;
				shoot("via");
			});
		}
		buttons();
	};
	const jump = (i: number): void => {
		sel = i;
		end();
		const v = parseHash(hashOf(doc.scenes[i]));
		if (v) {
			globe.jumpTo(v, "earth");
			void picture(hash(), 6000);
			if (plan && plan.step[i] >= 0) seek(plan.reel.marks[plan.step[i]].land, false);
		}
		mark();
	};

	// ---- 上演
	const end = (): void => {
		stage?.close();
		stage = null;
		live = -1;
	};
	const play = async (quick: boolean): Promise<void> => {
		end();
		if (!plan) return;
		const { Stage } = await import("../../drop/stage.ts"),
			from = quick ? Math.max(0, plan.step[sel] ?? 0) : undefined;
		if (stage) return;
		stage = new Stage(
			globe,
			plan.script,
			fileName(),
			lang,
			() => {
				stage = null;
				live = -1;
				mark();
				buttons();
			},
			{
				host: frame,
				from,
				told(i, s) {
					head(s);
					if (i === live) return;
					live = i;
					mark();
				},
			},
		);
		buttons();
	};

	// ---- 秒の線：掴むとその秒の絵。つまみで、止まる秒と移る秒を直す
	const track = make("div", { className: "track", title: t("Timeline — drag to see that moment (stops playback)") }),
		needle = make("i", { className: "needle" }),
		secs = make("output");
	line.append(track, secs);
	const head = (s: number): void => {
		at = s;
		const all = plan?.reel.secs ?? 1;
		needle.style.left = `${(100 * s) / all}%`;
		secs.textContent = `${clock(s)} / ${clock(all)}`;
	};
	const seek = (s: number, go = true): void => {
		if (!plan) return;
		head(Math.max(0, Math.min(plan.reel.secs, s)));
		const k = plan.reel.at(at);
		if (go) globe.jumpTo(k.view, "earth");
		live = go ? k.step : -1;
		mark();
	};
	const replan = (): void => {
		plan = planOf(doc, frame.clientWidth, frame.clientHeight);
		line.style.visibility = plan ? "" : "hidden";
		if (!plan) return times();
		const { reel, grips } = plan,
			pc = (s: number): string => `${(100 * s) / reel.secs}%`,
			part = (className: string, a: number, b: number): HTMLElement => {
				const e = make("i", { className });
				e.style.left = pc(a);
				e.style.width = pc(b - a);
				return e;
			};
		track.replaceChildren(
			...reel.marks.flatMap((m) => [part("go", m.from, m.land), part("stay", m.land, m.to)]),
			...grips.map((g) => {
				const e = make("b", { className: g.key });
				e.style.left = pc(g.at);
				e.onpointerdown = (ev) => pull(ev, g, e);
				return e;
			}),
			needle,
		);
		head(Math.min(at, reel.secs));
		times();
	};
	const secondAt = (e: PointerEvent, all: number): number => {
		const r = track.getBoundingClientRect();
		return (Math.max(0, Math.min(r.width, e.clientX - r.left)) / r.width) * all;
	};
	const pull = (e: PointerEvent, g: Grip, el: HTMLElement): void => {
		e.stopPropagation();
		e.preventDefault();
		end();
		past.keep();
		el.setPointerCapture(e.pointerId);
		// 引く間は、目盛りを始めの長さのままにする（掴んだ点が逃げない）
		const all = plan!.reel.secs;
		el.onpointermove = (ev) => {
			const s = secondAt(ev, all),
				v = Math.max(g.key === "hold" ? 0 : 0.1, Math.min(120, Math.round(g.value(s) * 10) / 10));
			doc.scenes[g.row][g.key] = v;
			el.style.left = `${(100 * s) / all}%`;
			secs.textContent = `${v.toFixed(1)}${t("s")}`;
		};
		el.onpointerup = el.onpointercancel = () => {
			el.onpointermove = null;
			kept();
			draw();
		};
	};
	track.onpointerdown = (e) => {
		if (!plan) return;
		end();
		buttons();
		track.setPointerCapture(e.pointerId);
		const go = (ev: PointerEvent): void => seek(secondAt(ev, plan!.reel.secs));
		go(e);
		track.onpointermove = go;
	};
	track.onpointerup = track.onpointercancel = () => (track.onpointermove = null);

	// ---- 行
	const rows = make("ol", { id: "rows", tabIndex: 0, title: t("↑↓ select row, ⌥↑↓ reorder, ⌘D duplicate") }),
		opened = new Set<Row>();
	const field = (label: string, input: HTMLElement, title = ""): HTMLElement =>
		make("label", { title }, make("span", { textContent: label }), input);
	const text = (value: string, placeholder: string, f: (v: string) => void): HTMLInputElement => {
		const i = make("input", { type: "text", value, placeholder });
		typing(i, f);
		return i;
	};
	const number = (r: Row, k: string, placeholder: string, stepBy = "0.5", min = ""): HTMLInputElement => {
		const i = make("input", { type: "number", step: stepBy, min, placeholder, value: typeof r[k] === "number" ? String(r[k]) : "" });
		typing(i, (v) => {
			if (v === "" || !Number.isFinite(+v)) delete r[k];
			else r[k] = +v;
		});
		return i;
	};
	const select = (value: string, list: [string, string][], f: (v: string) => void): HTMLSelectElement => {
		const s = make("select", {}, ...list.map(([v, textContent]) => make("option", { value: v, textContent, selected: v === value })));
		s.onchange = () => f(s.value);
		return s;
	};
	const words = (r: Row, k: string, placeholder = ""): HTMLInputElement =>
		text(wordOf(r[k], captions.value), placeholder, (v) => putWord(r, k, v, captions.value));
	const plain = (r: Row, k: string, placeholder = ""): HTMLInputElement =>
		text(typeof r[k] === "string" ? r[k] : "", placeholder, (v) => {
			if (v) r[k] = v;
			else delete r[k];
		});
	const more = (r: Row): HTMLElement => {
		const d = make(
			"details",
			{ open: opened.has(r) },
			make("summary", { textContent: t("More") }),
			field(t("Subtitle line"), words(r, "sub")),
			field(
				t("Caption style"),
				select(
					String(r.look ?? "top"),
					[
						["top", t("Top caption")],
						["lower", t("Lower third")],
						["center", t("Center headline")],
						["pin", t("Place pin")],
					],
					(v) =>
						change(() => {
							if (v === "top") delete r.look;
							else r.look = v;
						}),
				),
			),
			field(t("English (en:)"), plain(r, "en")),
			field(t("Caption (if different from the title)"), plain(r, "caption")),
			field(t("Slide (plain text or image URL)"), plain(r, "slide")),
			make(
				"div",
				{ className: "three", title: t("Camera motion during the hold (degrees of orbit, degrees of tilt, zoom steps)") },
				make("span", { textContent: t("Hold motion") }),
				number(r, "orbit", t("orbit°"), "5"),
				number(r, "rise", t("tilt°"), "5"),
				number(r, "push", "z", "0.1"),
			),
			field(
				t("Time of day"),
				plain(r, "time", "18:30"),
				t("Clock time at arrival (HH:MM local, or an ISO date-time); the clock runs to it during the transition"),
			),
			field(t("Portrait Δz"), number(r, "mobile", "0", "0.1")),
		);
		d.ontoggle = () => void (d.open ? opened.add(r) : opened.delete(r));
		return d;
	};
	const row = (r: Row, i: number): HTMLElement => {
		const via = isVia(r),
			thumb = make("i", { className: "thumb" }),
			grip = make("span", { className: "grip", textContent: "⠿", draggable: true, title: t("Drag to reorder") }),
			h = hashOf(r),
			move = moveOf(r),
			key = parseHash(h) ? buildHash(parseHash(h)!) : h;
		thumb.dataset.at = key;
		if (pictures.has(key)) thumb.style.backgroundImage = `url("${pictures.get(key)}")`;
		const caption = via
			? field(
					`${t("◇ Waypoint")} · ${t("Transition")}`,
					number(r, "travel", t("auto"), "0.5", "0"),
					t("Seconds to reach this point (dolly pacing; blank = auto)"),
				)
			: words(r, "title", t("Caption"));
		const el = make(
			"li",
			{ className: via ? "via" : "" },
			make("span", { className: "n", textContent: String(i + 1) }),
			thumb,
			make(
				"div",
				{},
				caption,
				...(via
					? []
					: [
							make(
								"div",
								{ className: "ctl" },
								field(t("Hold"), number(r, "hold", String(doc.hold ?? 3), "0.5", "0")),
								select(
									move,
									[
										["view", t("Map flight")],
										["glide", t("Glide")],
										["fade", t("Fade")],
										["dissolve", t("Dissolve")],
									],
									(v) => change(() => setMove(r, v as Move)),
								),
								number(r, "travel", t("auto"), "0.5", "0"),
							),
						]),
				make("small", { className: "when" }),
				...(via ? [] : [more(r)]),
			),
			make(
				"div",
				{ className: "ops" },
				button("✕", t("Delete"), () =>
					change(() => {
						doc.scenes.splice(i, 1);
						sel = Math.min(sel, doc.scenes.length - 1);
					}),
				),
				button("📷", t("Replace this row's view with the current camera"), () => {
					change(() => aim(r, hash()));
					void picture(hash());
				}),
				grip,
			),
		);
		el.onclick = (e) => {
			if (!(e.target as Element).closest("input,select,button,summary,label")) jump(i);
		};
		grip.ondragstart = (e) => {
			e.dataTransfer!.setData("text/x-row", String(i));
			e.dataTransfer!.effectAllowed = "move";
		};
		el.ondragover = (e) => {
			if (!e.dataTransfer?.types.includes("text/x-row")) return;
			e.preventDefault();
			const r = el.getBoundingClientRect();
			el.dataset.over = e.clientY > r.top + r.height / 2 ? "after" : "before";
		};
		el.ondragleave = () => delete el.dataset.over;
		el.ondrop = (e) => {
			const from = e.dataTransfer?.getData("text/x-row"),
				after = el.dataset.over === "after";
			delete el.dataset.over;
			if (!from) return;
			e.preventDefault();
			e.stopPropagation();
			const to = i + (after ? 1 : 0);
			carry(+from, to > +from ? to - 1 : to);
		};
		return el;
	};
	const carry = (from: number, to: number): void => {
		if (from === to || to < 0 || to >= doc.scenes.length) return;
		change(() => {
			doc.scenes.splice(to, 0, ...doc.scenes.splice(from, 1));
			sel = to;
		});
	};
	const mark = (): void => {
		[...rows.children].forEach((el, i) => {
			el.classList.toggle("sel", i === sel);
			el.classList.toggle("live", live >= 0 && plan?.step[i] === live);
		});
	};
	/** 行ごとの、着く時と長さ */
	const times = (): void => {
		rows.querySelectorAll<HTMLElement>(".when").forEach((el, i) => {
			const k = plan?.step[i] ?? -1,
				m = plan?.reel.marks[k],
				q = plan?.script.steps[k];
			el.classList.toggle("bad", !m);
			if (!m || !q) el.textContent = "⚠";
			else if (q.row !== i) el.textContent = t("via $1", clock(m.knots[q.path!.findIndex((p) => p.row === i)]));
			else
				el.textContent = [
					`${clock(m.land)} ${t("at")}`,
					t("hold $1", `${(m.to - m.land).toFixed(1)}${t("s")}`),
					...(m.land - m.from > 0.05 ? [t("move $1", `${(m.land - m.from).toFixed(1)}${t("s")}`)] : []),
				].join(" · ");
		});
	};

	// ---- 右の盤
	const title = text("", t("Title ##work"), (v) => (doc.title = v)),
		captions = make(
			"select",
			{ title: t("Captions") },
			...[...new Set([lang, "ja", "en"])].map((v) => make("option", { value: v, textContent: v })),
		),
		frames = select("", [...Object.keys(FRAMES).map((k): [string, string] => [k, k]), ["free", t("Free")]], (v) => {
			change(() => (doc.frame = v));
			fit();
		}),
		undo = button(t("↶ Undo"), t("Undo the last action (⌘Z)"), () => step(true)),
		redo = button(t("↷ Redo"), t("Redo the undone action (⇧⌘Z)"), () => step(false)),
		path = button(
			"",
			t("Adds a waypoint each time the map comes to rest (press again to stop; finish with 📷 Shoot for the destination)"),
			record,
		),
		stop = button(t("■ Stop"), "", () => {
			end();
			mark();
			buttons();
		}),
		here = button(t("▶ From here"), t("Quick preview (from the selected row, or the top; no curtain or load wait)"), () => play(true)),
		show = button(t("🎬 Show"), t("Full show from the top (curtain, load wait, closing bracket)"), () => play(false)),
		video = button(
			"",
			t("Render the show frame by frame to an MP4 file (no dropped frames; slower than real time)"),
			() => void film(),
		),
		size = make(
			"select",
			{ title: t("Video resolution") },
			...["1080", "720", "1440", "2160"].map((v) => make("option", { value: v, textContent: `${v}p` })),
		),
		rate = make(
			"select",
			{ title: t("Frames per second") },
			...["30", "60"].map((v) => make("option", { value: v, textContent: `${v}fps` })),
		),
		sound = make("input", { type: "file", accept: "audio/*", hidden: true }),
		tune = button(
			"",
			t("Background music for the exported video (an audio file, trimmed and faded to the show’s length). Press again to remove"),
			() => {
				if (!music) return sound.click();
				music = null;
				tell(t("Music removed"));
				buttons();
			},
		),
		file = make("input", { type: "file", accept: ".scenes,.gz,.json", hidden: true }),
		cloud = make("div");
	captions.onchange = () => draw();
	sound.onchange = () => {
		music = sound.files?.[0] ?? null;
		sound.value = "";
		buttons();
	};
	const buttons = (): void => {
		[undo.disabled, redo.disabled] = past.can.map((v) => !v);
		path.textContent = tour ? t("◉ Recording…") : t("◉ Record path");
		path.ariaPressed = String(!!tour);
		here.disabled = show.disabled = !plan || !!filming;
		stop.disabled = !stage;
		video.disabled = !plan || typeof VideoEncoder === "undefined";
		video.textContent = filming ? t("■ Cancel export") : t("🎞 Export video");
		tune.textContent = music ? `♪ ${music.name.length > 18 ? `${music.name.slice(0, 17)}…` : music.name}` : t("♪ Music");
	};
	const film = async (): Promise<void> => {
		if (filming) return filming.abort();
		end();
		if (!plan) return;
		const cut = (filming = new AbortController()),
			before = { view: globe.view, time: globe.live ? null : globe.time, light: globe.light, windows: globe.windows },
			f = FRAMES[doc.frame] ?? [frame.clientWidth, frame.clientHeight],
			k = +size.value / Math.min(...f),
			even = (n: number): number => Math.round((n * k) / 2) * 2,
			{ script } = plan;
		let mute = false;
		buttons();
		desk.classList.add("busy");
		try {
			if (script.light !== null) globe.setLight(script.light);
			if (script.windows) globe.setWindows(true);
			const b = await (
				await import("../../drop/film.ts")
			).film(globe, script, {
				width: even(f[0]),
				height: even(f[1]),
				fps: +rate.value,
				lang: captions.value,
				credits: ["ortho-earth", ...new Set(globe.attribution.map((c) => c.text))],
				audio: music,
				signal: cut.signal,
				mute: () => (mute = true),
				told: (n, all, left) =>
					tell(
						t(
							"Exporting $1 / $2 frames (about $3 left)",
							n,
							all,
							`${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`,
						),
						true,
					),
			});
			save(b, `${fileName()}.mp4`);
			tell(
				t("Video exported ($1 MB)", (b.size / 1e6).toFixed(1)) +
					(mute ? ` · ${t("Could not read the music file, so the video has no music")}` : ""),
			);
		} catch (e) {
			tell((e as Error).name === "AbortError" ? t("Export cancelled") : t("Export failed: $1", (e as Error).message));
		} finally {
			filming = null;
			desk.classList.remove("busy");
			globe.setLight(before.light);
			globe.setWindows(before.windows);
			globe.setTime(before.time);
			globe.jumpTo(before.view, "earth");
			buttons();
		}
	};
	const json = (): Blob => new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
	const read = async (f: Blob, name: string): Promise<boolean> => {
		const { plain } = await import("../../edit/cloud.ts"),
			ok = await plain(f)
				.then((b) => open(JSON.parse(new TextDecoder().decode(b))))
				.catch(() => false);
		tell(ok ? t("Opened: $1", name) : t('Not a scenes script (needs type:"scenes")'));
		return ok;
	};
	file.onchange = () => {
		const f = file.files?.[0];
		file.value = "";
		if (f) void read(f, f.name);
	};
	/** 題・出典の欄。path＝"opening.title" など */
	const dress = make("div");
	const top = (label: string, path: string): HTMLElement => {
		const [a, b] = path.split("."),
			now = (): Record<string, unknown> => (typeof doc[a] === "string" ? { title: doc[a] } : { ...(doc[a] as object) });
		return field(
			label,
			text(b ? wordOf(now()[b], captions.value) : wordOf(doc[a], captions.value), "", (v) => {
				if (!b) return putWord(doc, a, v, captions.value);
				const c = now();
				putWord(c, b, v, captions.value);
				if (c.title || c.sub || c.by) doc[a] = c;
				else delete doc[a];
			}),
		);
	};
	const draw = (): void => {
		if (document.activeElement !== title) title.value = doc.title ?? "";
		frames.value = FRAMES[doc.frame] ? doc.frame : "free";
		const sun = make("input", { type: "checkbox", checked: !!doc.light }),
			date = make("input", { type: "date", value: typeof doc.date === "string" ? doc.date.slice(0, 10) : "" });
		sun.onchange = () =>
			change(() => {
				if (sun.checked) doc.light = true;
				else delete doc.light;
			});
		typing(date, (v) => {
			if (v) doc.date = v;
			else delete doc.date;
		});
		dress.replaceChildren(
			top(t("Opening title"), "opening.title"),
			top(t("Opening subtitle"), "opening.sub"),
			top(t("Author"), "opening.by"),
			top(t("Ending title"), "ending.title"),
			top(t("Ending subtitle"), "ending.sub"),
			top(t("Credit (burned in)"), "credit"),
			field(t("Sun & shadows"), sun),
			field(t("Date"), date),
		);
		rows.replaceChildren(
			...(doc.scenes.length
				? doc.scenes.map(row)
				: [
						make(
							"li",
							{ className: "empty" },
							...t(
								"Compose the map and press “📷 Shoot” — the permalink becomes a row.<br>Put “◇ Waypoint” rows between views for one continuous dolly.<br><br>Click a row to jump to it, ⠿ reorders, drop a .scenes file here to open it",
							)
								.split("<br>")
								.map((s) => make("p", { textContent: s })),
						),
					]),
		);
		times();
		mark();
		buttons();
	};
	const templates = make(
		"select",
		{ title: t("Start from a template (replaces the script; ⌘Z undoes)") },
		make("option", { value: "", textContent: t("Templates…") }),
		...TEMPLATES.map((x) => make("option", { value: x.id, textContent: say(x.name, lang) })),
	);
	templates.onchange = () => {
		const x = TEMPLATES.find((x) => x.id === templates.value);
		templates.value = "";
		if (x && open(structuredClone(x.doc))) tell(t("Template loaded: $1 (⌘Z undoes)", say(x.name, lang)));
	};
	const bar = (...l: HTMLElement[]): HTMLElement => make("div", { className: "bar" }, ...l);
	desk.append(
		make("h1", { textContent: t("Scene editor") }),
		title,
		bar(field(t("Frame"), frames), field(t("Captions"), captions)),
		make("details", {}, make("summary", { textContent: t("Titles & credits") }), dress),
		bar(
			button(t("📷 Shoot"), t("Add the current view as a row (after the selected row)"), () => shoot("view")),
			button(t("◇ Waypoint"), t("Add the current view as a waypoint (dolly relay)"), () => shoot("via")),
			path,
			undo,
			redo,
		),
		bar(here, show, stop),
		bar(video, size, rate, tune),
		rows,
		note,
		cloud,
		bar(
			button(t("Export .scenes"), "", () => save(json(), `${fileName()}.scenes`)),
			button(t("Open"), "", () => file.click()),
			templates,
			button(t("☁ Cloud"), t("Cloud save / open (login required)"), async () => {
				const { cloudPanel } = await import("../../edit/cloud.ts");
				cloudPanel(
					cloud,
					{
						getFile: async () => json(),
						open: (b) => read(new Blob([b]), t("☁ Cloud")),
						accept: (n) => /\.scenes(\.gz)?$/i.test(n),
						defaultName: () => `${fileName()}.scenes`,
						ext: ".scenes",
						contentType: "application/json",
						className: "",
						overlayEl: () => null,
					},
					tell,
					t,
					globe,
					frame,
				);
			}),
			button(t("Clear all"), t("Remove every row (⌘Z undoes)"), () => {
				if (!doc.scenes.length) return;
				change(() => {
					doc.scenes = [];
					sel = -1;
				});
				tell(t("All rows removed (⌘Z undoes)"));
			}),
		),
		sound,
		file,
	);
	const inField = (e: Event): boolean => !!(e.target as Element).closest?.("input:not([type=checkbox]),textarea");
	addEventListener("keydown", (e) => {
		if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || inField(e)) return;
		e.preventDefault();
		step(!e.shiftKey);
	});
	rows.onkeydown = (e) => {
		if (inField(e) || !doc.scenes.length) return;
		const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
		if (by) {
			e.preventDefault();
			if (e.altKey) return sel >= 0 && carry(sel, sel + by);
			jump(Math.max(0, Math.min(doc.scenes.length - 1, sel < 0 ? 0 : sel + by)));
			rows.children[sel]?.scrollIntoView({ block: "nearest" });
		} else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && sel >= 0) {
			e.preventDefault();
			add(structuredClone(doc.scenes[sel]));
		}
	};
	addEventListener("paste", (e) => {
		const list = inField(e) ? [] : hashesIn(e.clipboardData?.getData("text") ?? "");
		if (!list.length) return;
		add(...list.map((view) => ({ title: "", view })));
		tell(t("Pasted $1 row(s)", list.length));
	});
	addEventListener("dragover", (e) => e.dataTransfer?.types.includes("Files") && e.preventDefault());
	addEventListener("drop", (e) => {
		const f = e.dataTransfer?.files[0];
		if (!f) return;
		e.preventDefault();
		void read(f, f.name);
	});
	frame.append(document.getElementById("credit")!);
	fit();
	draw();
	Object.assign(window, { scene: { doc: () => doc, plan: () => plan }, sceneReady: true });
}
await startPage("scene/{lang}.json", { target: document.getElementById("globe")! }, editor);
