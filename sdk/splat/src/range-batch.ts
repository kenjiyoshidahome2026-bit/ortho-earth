// PMTiles の読み口：隣り合うタイルの Range を 1 回にまとめる（2026-12-24・本人「HF のまま読み手を直す」）。
//   HF は 1 つの IP から 5 分 3,000 回まで＝1 タイル 1 回だと 1 画面で約 1,000 回になり 429 で細かい段が抜けた。
//   同時に出す数を絞り、待っている間に溜まった要求のうちファイルの上で隣り合う物（PMTiles は Hilbert 順＝兄弟 4 枚は続き）を 1 回で取る。
//   着いた分から順に渡す（全部は待たない）。429 は全体を止めて待ってから続ける。
import { EtagMismatch, type RangeResponse, type Source } from "pmtiles";

interface Want { url: string; lo: number; /** 含まない */ hi: number; etag?: string; done: (r: RangeResponse) => void; fail: (e: unknown) => void }
export interface RangeBatchOptions { /** 同時に出す数 */ parallel?: number; /** 間がこれ以下なら捨て読みしてつなぐ（B） */ gap?: number; /** 1 回の上限（B） */ maxBytes?: number; /** やり直しの回数 */ retries?: number; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }

/** 429 の待ち（ms）。Retry-After（秒）か RateLimit の t=（秒）、読めなければ 5・10・20…秒 */
export function retryDelay(h: Headers, k: number): number {
	const a = Number(h.get("retry-after") || NaN), t = Number(/(?:^|;)\s*t=(\d+)/.exec(h.get("ratelimit") ?? "")?.[1] ?? NaN), s = Number.isFinite(a) ? a : t;
	return Number.isFinite(s) ? Math.min(300, Math.max(1, s)) * 1000 : Math.min(60, 5 * 2 ** k) * 1000;
}

export class RangeBatcher {
	/** 出した回数（測る用） */
	requests = 0;
	#queue: Want[] = []; #live = 0; #timer = false; #until = 0; #reload = new Set<string>();
	#o: Required<RangeBatchOptions>;
	constructor(o: RangeBatchOptions = {}) {
		this.#o = { parallel: 6, gap: 256 << 10, maxBytes: 32 << 20, retries: 6, fetch: (...a) => fetch(...a), sleep: ms => new Promise(r => setTimeout(r, ms)), ...o };
	}
	source(url: string): Source {
		return { getKey: () => url, getBytes: (offset, length, _signal, etag) => new Promise((done, fail) => { this.#queue.push({ url, lo: offset, hi: offset + length, etag, done, fail }); this.#kick(); }) };
	}
	// 同じ拍で頼まれた物を揃えてから出す
	#kick(): void { if (!this.#timer) { this.#timer = true; setTimeout(() => { this.#timer = false; this.#pump(); }, 0); } }
	#pump(): void {
		while (this.#live < this.#o.parallel && this.#queue.length) {
			const run = this.#take(); this.#live++;
			this.#run(run).finally(() => { this.#live--; this.#pump(); });
		}
	}
	/** 一番古い要求と、同じファイルでその前後に続く要求 */
	#take(): Want[] {
		const first = this.#queue[0], a = this.#queue.filter(w => w.url === first.url).sort((p, q) => p.lo - q.lo || p.hi - q.hi), { gap, maxBytes } = this.#o;
		let i = a.indexOf(first), j = i, lo = first.lo, hi = first.hi;
		for (let grew = true; grew;) {
			grew = false;
			const n = a[j + 1]; if (n && n.lo - hi <= gap && Math.max(hi, n.hi) - lo <= maxBytes) { hi = Math.max(hi, n.hi); j++; grew = true; }
			const p = a[i - 1]; if (p && lo - p.hi <= gap && Math.max(hi, p.hi) - p.lo <= maxBytes) { lo = p.lo; hi = Math.max(hi, p.hi); i--; grew = true; }
		}
		const run = a.slice(i, j + 1), s = new Set(run); this.#queue = this.#queue.filter(w => !s.has(w)); return run;
	}
	async #run(run: Want[]): Promise<void> {
		let left = run;
		for (let k = 0; left.length; k++) {
			for (let w; (w = this.#until - Date.now()) > 0;) await this.#o.sleep(w);
			let wait = 1000 * 2 ** Math.min(k, 4);
			try {
				const r = await this.#get(left, l => { left = l; });
				if (!r) return;
				if (r.status === 429) { wait = 0; this.#until = Math.max(this.#until, Date.now() + retryDelay(r.headers, k)); }
				else if (r.status < 500) throw Object.assign(new Error(`Bad response code: ${r.status}`), { final: true });
				if (k >= this.#o.retries) throw Object.assign(new Error(`Bad response code: ${r.status}`), { final: true });
			} catch (x) {
				if ((x as { final?: boolean }).final || k >= this.#o.retries) { for (const w of left) w.fail(x); return; }
			}
			if (wait) await this.#o.sleep(wait);
		}
	}
	/** 1 回読む。渡し終えたら null、読めない応答ならそれを返す */
	async #get(run: Want[], rest: (l: Want[]) => void): Promise<Response | null> {
		const url = run[0].url, lo = run[0].lo, hi = run.reduce((m, w) => Math.max(m, w.hi), 0);
		this.requests++;
		const r = await this.#o.fetch(url, { headers: { range: `bytes=${lo}-${hi - 1}` }, ...(this.#reload.has(url) ? { cache: "reload" as const } : {}) });
		if (r.status !== 206 && r.status !== 200) { r.body?.cancel().catch(() => {}); return r; }
		const size = Number(r.headers.get("content-length") || NaN);
		if (r.status === 200 && !(size <= hi)) { r.body?.cancel().catch(() => {}); throw Object.assign(new Error("Server returned no content-length header or content-length exceeding request. Check that your storage backend supports HTTP Byte Serving."), { final: true }); }
		const base = r.status === 206 ? lo : 0, tag = r.headers.get("etag"), etag = tag && !tag.startsWith("W/") ? tag : undefined, meta = { etag, cacheControl: r.headers.get("cache-control") ?? undefined, expires: r.headers.get("expires") ?? undefined };
		const buf = new Uint8Array(hi - base), rd = r.body!.getReader(); let at = 0, left = run;
		const give = (end: boolean): void => {
			const later: Want[] = [];
			for (const w of left) {
				if (!end && base + at < w.hi) { later.push(w); continue; }
				if (w.etag && etag && w.etag !== etag) { this.#reload.add(url); w.fail(new EtagMismatch(`Server returned non-matching ETag ${etag}`)); }
				else w.done({ data: buf.slice(w.lo - base, Math.max(w.lo - base, Math.min(at, w.hi - base))).buffer, ...meta });
			}
			rest(left = later);
		};
		for (;;) {
			const { done, value } = await rd.read(); if (done) break;
			buf.set(value.subarray(0, buf.length - at), at); at = Math.min(buf.length, at + value.length); give(false);
		}
		if (Number.isFinite(size) && at < Math.min(size, buf.length) && !r.headers.get("content-encoding")) throw new Error("response ended early");
		give(true);   // ファイルの終わりを越えて頼まれた分（小さいファイルの頭の 16 KB）は在るだけ渡す
		return null;
	}
}
