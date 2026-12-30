// シーン台本を上演する（初めて開いた時に読み込む）：時間の棒、字幕、紙の札、黒い幕。視点は reel（scenes.ts）が秒から決め、毎コマ地球儀に渡す。
import { make } from "../kit/make.ts";
import type { View } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import { clamp } from "../src/math.ts";
import { captionOf, reel, say } from "./scenes.ts";
import type { Reel, Script, Title } from "./scenes.ts";

const JA: Record<string, string> = {
	Play: "再生",
	Pause: "一時停止",
	Time: "時間",
	Close: "閉じる",
	Previous: "前の場面",
	Next: "次の場面",
	"Save as video": "動画に書き出す",
	Size: "大きさ",
	"Frames per second": "毎秒のコマ数",
	Music: "音楽",
	"Write the video": "書き出す",
	Stop: "やめる",
	"{0}% · about {1} left": "{0}%・残り約 {1}",
	"Saving {0}": "{0} を保存しました",
	"The music could not be added; the video has no sound": "音楽を入れられなかったので、音の無い動画です",
	"Keep this page in front while it is written": "終わるまで、この頁を前に出しておいてください",
};
/** 1 コマで進める時間の上限（秒）。遅い端末では、飛ばさずに、ゆっくり進む（V2 と同じ考え） */
const STEP = 0.05;
/** 幕を上げ下げする秒と、最初の場面が届くのを待つ上限（ms） */
const CURTAIN = 1.2,
	WAIT = 4000,
	WAIT_LONG = 20000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
	same = (a: View, b: View): boolean =>
		Math.abs(a.lon - b.lon) +
			Math.abs(a.lat - b.lat) +
			Math.abs(a.zoom - b.zoom) +
			Math.abs(a.pitch - b.pitch) +
			Math.abs(a.bearing - b.bearing) <
		1e-9;
export interface Place {
	/** 上演する箱（既定は画面の全体）。中の position: fixed の物が、この箱に収まる事（transform か contain を付ける） */ host?: HTMLElement;
	/** 試し見：この行から、幕も題の札も無しで始め、終わりで止まる */ from?: number;
	/** 何行目の何秒かが変わった */ told?(step: number, s: number): void;
}
export class Stage {
	readonly name: string;
	private script: Script;
	private reel: Reel;
	private globe: Globe;
	private lang: string;
	private gone = false;
	private on = false;
	private s = 0;
	private raf = 0;
	private last = 0;
	private busy = false;
	/** 最後に渡した視点。違っていれば、人が動かした */ private put: View | null = null;
	private step = -1;
	private ticked = 0;
	private before: { view: View; body: string; time: number | null; light: boolean; windows: boolean; flat: boolean };
	private bar = make("div", { className: "player stage" });
	private play = make("button", { type: "button" });
	private slide = make("input", { type: "range", min: "0", max: "1000", step: "any" });
	private count = make("output");
	private cover = make("div", { className: "curtain" });
	private words = make("div", { className: "words" });
	private paper = make("div", { className: "paper", hidden: true });
	private melt: HTMLElement | null = null;
	private t: (s: string) => string;
	private place: Place;
	constructor(globe: Globe, script: Script, name: string, lang: string, /** × を押した */ closed: () => void, place: Place = {}) {
		this.place = place;
		this.globe = globe;
		this.script = script;
		this.name = name;
		this.lang = lang;
		const t = (this.t = (s) => (lang === "ja" && JA[s]) || s),
			button = (textContent: string, label: string, f: () => void): HTMLButtonElement => {
				const b = make("button", { type: "button", textContent, title: t(label), ariaLabel: t(label) });
				b.onclick = f;
				return b;
			};
		this.before = {
			view: globe.view,
			body: globe.body,
			time: globe.live ? null : globe.time,
			light: globe.light,
			windows: globe.windows,
			flat: globe.flat,
		};
		this.reel = this.cutting();
		this.slide.ariaLabel = t("Time");
		this.cover.style.opacity = "0";
		const credit = make("small", { textContent: say(script.credit, lang) });
		this.words.append(credit);
		(place.host ?? document.body).append(this.cover, this.words, this.paper, this.bar);
		document.body.classList.add("staged");
		this.bar.replaceChildren(
			button("‹", "Previous", () => this.jump(-1)),
			this.play,
			button("›", "Next", () => this.jump(1)),
			this.slide,
			this.count,
			...(typeof VideoEncoder === "undefined" ? [] : [button("⤓", "Save as video", () => this.filming())]),
			button("×", "Close", () => {
				this.close();
				closed();
			}),
		);
		this.play.onclick = () => (this.on ? this.pause() : void this.run());
		this.slide.oninput = () => {
			this.pause();
			this.s = (Number(this.slide.value) / 1000) * this.reel.secs;
			this.show();
		};
		addEventListener("resize", this.resize);
		this.off = globe.on("idle", () => {
			if (this.s >= this.reel.marks[Math.max(0, this.step)].land) {
				this.full = this.step;
				if (this.on) this.show();
			}
		});
		this.tell();
		void this.open();
	}
	private resize = (): void => {
		const i = this.s / this.reel.secs;
		this.reel = this.cutting();
		this.s = i * this.reel.secs;
	};
	private cutting(): Reel {
		const { host } = this.place;
		return reel(this.script, host?.clientWidth ?? innerWidth, host?.clientHeight ?? innerHeight);
	}
	private get still(): boolean {
		return matchMedia("(prefers-reduced-motion: reduce)").matches;
	}
	/** 幕を下ろし、最初の場面が届くのを待ってから始める */
	private async open(): Promise<void> {
		const { globe, script } = this;
		const { from } = this.place;
		this.busy = true;
		if (from === undefined) this.cover.style.opacity = "1";
		if (globe.flat) await globe.setFlat(false);
		if (this.gone) return;
		if (script.light !== null) globe.setLight(script.light);
		if (script.windows) globe.setWindows(true);
		if (from !== undefined) this.s = this.reel.marks[clamp(from, 0, this.reel.marks.length - 1)].from;
		globe.jumpTo(this.reel.at(this.s).view, "earth");
		this.show();
		if (from !== undefined) {
			this.busy = false;
			return this.run();
		}
		const end = performance.now() + (script.wait ? WAIT_LONG : WAIT);
		let off = (): void => {};
		await Promise.race([
			new Promise<void>((r) => {
				off = globe.on("idle", () => r());
			}),
			sleep(end - performance.now()),
		]);
		off();
		if (this.gone) return;
		await this.card(script.opening);
		if (this.gone) return;
		this.lift(false);
		this.busy = false;
		if (!this.still) await this.run();
		this.tell();
	}
	/** 幕を下ろす・上げる */
	private lift(down: boolean): Promise<void> {
		const c = this.cover;
		c.style.transition = this.still ? "none" : `opacity ${CURTAIN}s`;
		void c.offsetWidth;
		c.style.opacity = down ? "1" : "0";
		return sleep(this.still ? 0 : CURTAIN * 1000).then(() => {
			c.style.transition = "";
		});
	}
	/** 題の札：黒い幕の上に出す */
	private async card(t: Title | null): Promise<void> {
		const lines = t
			? (
					[
						["b", t.title],
						["span", t.sub],
						["small", t.by],
					] as const
				)
					.map(([k, w]) => [k, say(w, this.lang)] as const)
					.filter(([, w]) => w)
			: [];
		if (!lines.length) return;
		const box = make("div", { className: "title" });
		box.append(...lines.map(([k, textContent]) => make(k, { textContent })));
		this.cover.append(box);
		void box.offsetWidth;
		box.style.opacity = "1";
		await sleep((0.8 + (t!.hold ?? 3.5)) * 1000);
		box.style.opacity = "0";
		await sleep(800);
		box.remove();
	}
	private async run(): Promise<void> {
		if (this.busy || this.on || this.gone || this.desk) return;
		if (this.s >= this.reel.secs) {
			this.s = 0;
			this.step = -1;
		}
		const to = this.reel.at(this.s).view;
		if (this.put && !same(this.globe.view, this.put)) {
			this.busy = true;
			await this.globe.flyTo(to);
			this.busy = false;
			if (this.gone) return;
		} // 人が動かした所から、続きの視点へ戻る
		this.on = true;
		this.last = performance.now();
		this.show();
		this.tell();
		this.raf = requestAnimationFrame(this.tick);
	}
	private pause(): void {
		this.on = false;
		cancelAnimationFrame(this.raf);
		this.tell();
	}
	private tick = (now: number): void => {
		if (!this.on) return;
		if (this.put && !same(this.globe.view, this.put)) return this.pause(); // 地図をつかんだ＝止める
		const s = Math.min(this.s + Math.min((now - this.last) / 1000, STEP), this.reel.secs),
			i = this.reel.at(s).step;
		this.last = now;
		if (i !== this.step && this.script.steps[i].how === "dissolve" && this.step >= 0) {
			this.on = false;
			return void this.dissolve(i, s);
		}
		this.s = s;
		this.show();
		if (s >= this.reel.secs) return void this.finish();
		this.raf = requestAnimationFrame(this.tick);
	};
	/** 溶け替え：今の絵を 1 枚に取って重ね、下で切り替えてから消す */
	private async dissolve(i: number, s: number): Promise<void> {
		this.busy = true;
		const im = await this.globe.snapshot({ wait: 0 }).catch(() => null);
		this.busy = false;
		if (this.gone) return;
		this.melt?.remove();
		this.melt = null;
		if (im) {
			im.className = "melt";
			this.cover.before(im);
			this.melt = im;
			const m = this.reel.marks[i];
			im.style.transition = `opacity ${Math.max(0.1, m.land - m.from - 0.3)}s 0.3s`;
		}
		this.s = s;
		this.show();
		if (im) {
			void im.offsetWidth;
			im.style.opacity = "0";
			im.ontransitionend = () => {
				im.remove();
				if (this.melt === im) this.melt = null;
			};
		}
		this.on = true;
		this.last = performance.now();
		this.tell();
		this.raf = requestAnimationFrame(this.tick);
	}
	/** 最後まで来た：幕を下ろし、始める前の画面へ帰る（V2 と同じ）。棒は残り、もう一度見られる */
	private async finish(): Promise<void> {
		this.pause();
		if (this.place.from !== undefined) return;
		this.busy = true;
		await this.lift(true);
		if (this.gone) return;
		await this.card(this.script.ending);
		if (this.gone) return;
		this.said(null);
		const { view, body } = this.before;
		this.globe.jumpTo(view, body);
		this.asked = null;
		this.put = this.globe.view;
		await sleep(350);
		if (this.gone) return;
		await this.lift(false);
		this.busy = false;
		this.tell();
	}
	private jump(by: number): void {
		if (this.busy) return;
		const { marks } = this.reel,
			i = this.reel.at(this.s).step,
			k = clamp(by < 0 && this.s > marks[i].land + 1 ? i : i + by, 0, marks.length - 1);
		this.s = marks[k].land;
		if (!this.on) return this.show();
		this.on = false;
		cancelAnimationFrame(this.raf);
		this.show();
		this.on = true;
		this.last = performance.now();
		this.raf = requestAnimationFrame(this.tick);
	}
	/** 今の秒の画面にする */
	private show(): void {
		const { globe, script } = this,
			k = this.reel.at(this.s),
			q = script.steps[k.step],
			next = script.steps.slice(k.step + 1).findIndex((n) => n.to) + k.step + 1,
			m = this.reel.marks;
		if (k.step !== this.step) this.full = -1;
		this.step = k.step;
		if (!this.put || !this.asked || !same(k.view, this.asked) || !same(globe.view, this.put)) {
			globe.jumpTo(k.view, "earth");
			this.asked = k.view;
			this.put = globe.view;
			this.heading = null;
		}
		const to = this.s < m[k.step].land ? m[k.step].view : this.full === k.step && next > k.step ? m[next].view : null;
		if (to !== this.heading) {
			this.heading = to;
			globe.expect(to);
		} // 動く間は着く所を、着いて全部届いたら次の場面を、先に読む
		if (!this.busy) this.cover.style.opacity = String(k.cover);
		const now = performance.now();
		if (k.time !== null && Math.abs(k.time - globe.time) > 500 && (now - this.ticked > 250 || !this.on)) {
			this.ticked = now;
			globe.setTime(k.time);
		}
		this.said(k.words ? k.step : null);
		this.note(k.slide ? q.slide! : null);
		this.tell();
	}
	private asked: View | null = null;
	private heading: View | null = null;
	/** 見える物が全部届いた場面 */ private full = -1;
	private off: () => void;
	private saying = -1;
	private noted: string | null = null;
	private said(i: number | null): void {
		const q = i === null ? null : this.script.steps[i],
			text = q ? captionOf(q, this.lang) : "";
		if ((text ? i! : -1) === this.saying) return;
		this.saying = text ? i! : -1;
		for (const p of this.words.querySelectorAll("p")) {
			p.style.opacity = "0";
			setTimeout(() => p.remove(), 400);
		}
		if (!q || !text) return;
		const p = make("p", { className: q.look }),
			sub = say(q.sub, this.lang);
		p.append(make("b", { textContent: text }));
		if (sub) p.append(make("span", { textContent: sub }));
		this.words.append(p);
		void p.offsetWidth;
		p.style.opacity = "1";
	}
	private note(s: string | null): void {
		if (s === this.noted) return;
		this.noted = s;
		this.paper.hidden = !s;
		if (!s) return;
		const url = /^data:image\//i.test(s) || /^https:\/\//i.test(s) ? s : null;
		if (url) {
			const im = make("img", { alt: "" });
			im.referrerPolicy = "no-referrer";
			im.src = url;
			this.paper.replaceChildren(im);
		} else this.paper.textContent = s;
	}
	private tell(): void {
		const { steps } = this.script;
		this.play.textContent = this.on ? "❚❚" : "▶";
		this.play.ariaLabel = this.play.title = this.t(this.on ? "Pause" : "Play");
		if (this.on || document.activeElement !== this.slide) this.slide.value = String((this.s / Math.max(1e-6, this.reel.secs)) * 1000);
		const said = captionOf(steps[Math.max(0, this.step)], this.lang);
		this.slide.ariaValueText = said;
		this.place.told?.(Math.max(0, this.step), this.s);
		this.count.textContent = `${Math.max(0, this.step) + 1}/${steps.length}`;
	}
	private desk: HTMLElement | null = null;
	private cut: AbortController | null = null;
	/** 動画に書き出す札 */
	private filming(): void {
		if (this.cut) return;
		if (this.desk) {
			this.desk.remove();
			this.desk = null;
			return this.tell();
		}
		this.pause();
		const { t, globe, lang } = this;
		const pick = (label: string, list: [string, string][]): HTMLSelectElement => {
			const s = make("select", { ariaLabel: t(label), title: t(label) });
			s.append(...list.map(([value, textContent]) => make("option", { value, textContent })));
			return s;
		};
		const size = pick("Size", [
				["1080", "1920×1080"],
				["720", "1280×720"],
				["1440", "2560×1440"],
				["2160", "3840×2160"],
			]),
			rate = pick("Frames per second", [
				["30", "30 fps"],
				["60", "60 fps"],
			]),
			music = make("input", { type: "file", accept: "audio/*" }),
			go = make("button", { type: "button", textContent: t("Write the video") }),
			note = make("output", { textContent: t("Keep this page in front while it is written") });
		const desk = (this.desk = make(
			"div",
			{ className: "film" },
			size,
			rate,
			make("label", {}, make("span", { textContent: t("Music") }), music),
			go,
			note,
		));
		desk.role = "group";
		desk.ariaLabel = t("Save as video");
		this.bar.before(desk);
		go.onclick = () => {
			if (this.cut) return this.cut.abort();
			const cut = (this.cut = new AbortController()),
				high = Number(size.value);
			let mute = false;
			this.busy = true;
			go.textContent = t("Stop");
			size.disabled = rate.disabled = music.disabled = true;
			this.bar.inert = true;
			void import("./film.ts")
				.then(({ film }) =>
					film(globe, this.script, {
						width: (high * 16) / 9,
						height: high,
						fps: Number(rate.value),
						lang,
						credits: ["ortho-earth", ...new Set(globe.attribution.map((c) => c.text))],
						audio: music.files?.[0],
						signal: cut.signal,
						mute: () => {
							mute = true;
						},
						told: (n, all, left) => {
							note.textContent = t("{0}% · about {1} left")
								.replace("{0}", String(Math.floor((100 * n) / all)))
								.replace("{1}", `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`);
						},
					}),
				)
				.then(
					(b) => {
						const name = `${(this.script.title || this.name.replace(/\.[^.]*$/, "")).replace(/[\\/:*?"<>|]/g, "_") || "scenes"}.mp4`,
							a = make("a", { href: URL.createObjectURL(b), download: name });
						a.click();
						setTimeout(() => URL.revokeObjectURL(a.href), 60000);
						note.textContent =
							t("Saving {0}").replace("{0}", name) +
							(mute ? ` · ${t("The music could not be added; the video has no sound")}` : "");
					},
					(e: Error) => {
						note.textContent = e.name === "AbortError" ? "" : e.message;
					},
				)
				.finally(() => {
					this.cut = null;
					this.busy = false;
					this.bar.inert = false;
					size.disabled = rate.disabled = music.disabled = false;
					go.textContent = t("Write the video");
					this.put = null;
					if (!this.gone) this.show();
				});
		};
	}
	/** 片付ける。見ている所はそのまま、時刻と太陽光は始める前に戻す */
	close(): void {
		if (this.gone) return;
		this.gone = true;
		this.cut?.abort();
		this.desk?.remove();
		this.on = false;
		cancelAnimationFrame(this.raf);
		removeEventListener("resize", this.resize);
		const { globe, before, script } = this;
		this.off();
		globe.expect(null);
		if (this.script.steps.some((q) => q.time)) globe.setTime(before.time);
		if (globe.light !== before.light) globe.setLight(before.light);
		if (script.windows) globe.setWindows(before.windows);
		if (before.flat && this.reel.at(this.s).view.zoom < 4) void globe.setFlat(true);
		for (const e of [this.bar, this.cover, this.words, this.paper, this.melt]) e?.remove();
		document.body.classList.remove("staged");
	}
}
