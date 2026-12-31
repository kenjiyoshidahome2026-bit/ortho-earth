// 本物の雲（頁の側）：見えている所の升だけを、今見ている時刻で worker（weather-worker.ts）に頼む。全球で 1 枚の「雲の濃さ」の絵（GPU）へ、届いた升から書く。
import { smoothstep } from "./math.ts";
import { tilesIn } from "./weather-grid.ts";
import type { Eye } from "./camera.ts";
import type { Ask, Patch, Whole } from "./weather-grid.ts";

/** 実時間の間に読み直す間隔・時刻を動かす手が止まるのを待つ時間・これより離れた時刻の雲は残さない・読めなかった升をまた頼むまで */
const FRESH = 30 * 60e3,
	STEP = 10 * 60e3,
	HOLD = 400,
	STALE = 3600e3,
	AGAIN = 90e3,
	FADE = 600,
	/** 遅い衛星を待たずに、在る雲から出すまで */ PATIENCE = 6000;

export interface Sheet {
	put(row: number, col: number, levels: Uint8Array[]): void;
	/** 全部を晴れにする */ clear(): void;
}
export class Weather {
	private worker = new Worker(new URL("./weather-worker.ts", import.meta.url), { type: "module" });
	private sheet: Sheet;
	private changed: () => void;
	private key = "";
	private about = 0;
	private since = 0;
	private next = "";
	private timer: ReturnType<typeof setTimeout> | 0 = 0;
	private from = 0;
	private asked = 0;
	private state = new Map<
		string,
		{ key: string; /** 頼んだ・読めた・読めない衛星が在った */ is: "asked" | "here" | "lost"; at: number; times: number[] }
	>();
	/** 今の画面の升が、全部届いたか読めないと決まった */
	settled = false;
	/** 今の画面の雲の観測の時刻（古い方, 新しい方）。null＝まだ無いか、この時刻の観測が無い */
	times: [number, number] | null = null;
	private server: string | null;
	/** サーバーの 1 枚：頼んだ時刻の印・頼んだ細かさ・届いた細かさ */
	private whole: { key: string; asked: "half" | "full"; got: "" | "half" | "full" | "lost" } | null = null;
	/** 絵の全部が今の雲になっている時の、観測の時刻 */
	private covers: [number, number] | null = null;
	/** changed＝描き直す（札の時刻も替わる）。server＝雲のサーバーのフォルダ（null＝衛星を直に読むだけ） */
	constructor(sheet: Sheet, server: string | null, changed: () => void) {
		this.sheet = sheet;
		this.server = server;
		this.changed = changed;
		this.worker.onmessage = ({ data }: MessageEvent<Patch | Whole>) => ("whole" in data ? this.done(data) : this.take(data));
		this.worker.onerror = (e) => console.warn("clouds:", e.message);
	}
	private later(ms: number): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.changed(), ms);
	}
	private take(p: Patch): void {
		if (p.key !== this.key) return;
		if (p.levels.length) this.sheet.put(p.row, p.col, p.levels);
		this.state.set(p.row + "/" + p.col, { key: p.key, is: p.lost ? "lost" : "here", at: performance.now(), times: p.times });
		this.changed();
	}
	private done({ key, whole: got }: Whole): void {
		if (this.whole?.key !== key) return;
		this.whole.got = got;
		if (got !== "lost") this.covers = (this.state.get("0/0")?.times as [number, number]) ?? null;
		this.changed();
	}
	private fade(now: number): number {
		return this.from ? smoothstep(0, FADE, now - this.from + 16) : 0;
	}
	/** 毎コマ呼ぶ：要る絵を頼み、雲の見え方 0〜1 を返す。time＝見たい時刻（null＝実時間）・far＝引いた地球だけに使う（粗くてよい。全球の 1 枚が在る時だけ見える） */
	view(eye: Eye, time: number | null, far = false, now = performance.now()): number {
		const live = time === null,
			want = time ?? Date.now(),
			key = live ? "live-" + Math.floor(want / FRESH) : String(Math.floor(want / STEP));
		if (key !== this.next) {
			this.next = key;
			this.since = now;
		}
		if (key !== this.key) {
			// 時刻を引いて動かしている間は、頼まない
			const left = this.key && !live ? this.since + HOLD - now : 0;
			if (left > 0) this.later(left + 10);
			else {
				if (Math.abs(want - this.about) > STALE) {
					this.sheet.clear();
					this.state.clear();
					this.from = this.asked = 0;
				}
				this.key = key;
				this.about = want;
			}
		}
		if (!live) this.whole = this.covers = null;
		if (live && this.server) {
			let w = this.whole;
			const detail = far ? "half" : "full";
			if (w?.key !== key || (w.got === "half" && !far && w.asked === "half")) {
				this.whole = w = { key, asked: detail, got: w?.key === key ? w.got : "" };
				this.worker.postMessage({ key, time: null, tiles: [], whole: { url: this.server, half: far } } satisfies Ask);
			}
			if (w.got !== "lost" || far) {
				this.settled = w.got === "full" || w.got === "lost" || w.got === detail;
				this.times = this.covers;
				if (this.covers) this.from ||= now;
				return this.covers ? this.fade(now) : 0;
			}
		} else if (far) {
			this.settled = true;
			this.times = null;
			return 0;
		}
		const tiles = key === this.key ? tilesIn(eye) : [],
			ask: [number, number][] = [],
			times: number[] = [];
		let waiting = 0;
		for (const [row, col] of tiles) {
			const id = row + "/" + col,
				s = this.state.get(id);
			if (s) times.push(...s.times);
			if (s?.key === this.key && (s.is !== "lost" || now - s.at < AGAIN)) {
				waiting += +(s.is === "asked");
				continue;
			}
			ask.push([row, col]);
			waiting++;
			this.state.set(id, { key: this.key, is: "asked", at: now, times: s?.times ?? [] });
		}
		if (ask.length) {
			this.asked ||= now;
			if (!this.from) this.later(PATIENCE);
		}
		if (ask.length) this.worker.postMessage({ key: this.key, time: live ? null : this.about, tiles: ask } satisfies Ask);
		this.settled = !waiting && key === this.key;
		this.times = times.length ? [Math.min(...times), Math.max(...times)] : null;
		if (!this.from && this.times && (this.settled || now - this.asked >= PATIENCE)) this.from = now; // 初めは、揃ってからふわっと出す
		return this.fade(now);
	}
	/** 絵の全部が、今の雲か（引いた地球に出せる） */
	get global(): boolean {
		return !!this.covers;
	}
	destroy(): void {
		clearTimeout(this.timer);
		this.worker.terminate();
	}
}
