// 雲のサーバー（Cloudflare Worker・無料プランの中）：6 分ごとに静止衛星を 1 機ずつ読み、温度の絵を R2 に置く。5 機目（30 分で一周）の回に 5 機を重ね、
// 全球 1 枚の「雲の冷たさ」（../src/weather-heat.ts の blend・灰色 PNG・1 バイト＝0.5 度）を上書きする。読めない衛星が在っても、前の周の温度が残る。
//   GET /clouds/live.png  5120×2560      GET /clouds/half.png  縦横半分（引いた地球用）
//     見出し clouds-times＝使った観測の時刻（古い方,新しい方・ミリ秒）
//   GET /clouds/report    毎回の記録（JSON・同じ時刻の回を翌日に上書き＝1 日分だけ残る）と、続けて失敗した物
// 計算は Durable Object の中でする（無料プランの Worker は 1 回 10 ミリ秒まで・Durable Object は 30 秒まで）。cron は呼ぶだけ。
// 読む回と重ねる回は、別々の呼び出しにする（1 回の通信の数の上限に収める）。外から計算を走らせる口は無い。
import { DurableObject } from "cloudflare:workers";
import { SATS, needed, paletteOf, greyHeat, blend } from "../src/weather-heat.ts";
import type { Sat } from "../src/weather-heat.ts";
import { decode, filterBand, pngOf } from "./png.ts";
interface Env {
	OUT: any;
	JOB: any;
	GIBS: string;
	EUMET: string;
}
const T = 512,
	W = 5120,
	MIN = 60e3,
	WAIT = 60e3,
	AHEAD = 6;
const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
const UA = { "User-Agent": "ortho-earth-clouds/1.0" };
interface Stat {
	ok: number;
	bad: number;
	bytes: number;
	ms: number[];
	why: Record<string, number>;
}
const blank = (): Stat => ({ ok: 0, bad: 0, bytes: 0, ms: [], why: {} });

/** 温度 1 バイト：0＝写っていない・(60 − ℃) × 1.6（0.6 ℃ 刻み） */
const COLD = Float32Array.from({ length: 256 }, (_, b) => (b ? 60 - b / 1.6 : NaN));
const PLAN: [number, number, number[]][] = Array.from({ length: 50 }, (_, k) => [
	Math.floor(k / 10),
	k % 10,
	needed(Math.floor(k / 10), k % 10, [0, 1, 2, 3, 4]),
]);
const colsOf = (i: number, row: number) => PLAN.filter(([r, , s]) => r === row && s.includes(i)).map(([, c]) => c);
const squeeze = (b: Uint8Array, s: any) =>
	new Response(new Blob([b as any]).stream().pipeThrough(s)).arrayBuffer().then((a) => new Uint8Array(a));

const before = async (env: Env, i: number, r: number): Promise<Uint8Array | null> => {
	const o = await env.OUT.get(`heat/${i}/${r}`);
	if (!o) return null;
	return squeeze(new Uint8Array(await o.arrayBuffer()), new DecompressionStream("deflate"));
};
/** 失敗しても止まらず次へ進む。同じ物が 2 回続けて失敗した時だけ、報告（alert/）に残す */
async function tally(env: Env, what: string, at: string, bad: string | null) {
	const key = `state/${what}.json`,
		was = (await (await env.OUT.get(key))?.json()) as { row: number } | undefined,
		row = bad ? (was?.row ?? 0) + 1 : 0;
	if (row || was?.row) await env.OUT.put(key, JSON.stringify({ row, at, bad }));
	if (!row && (was?.row ?? 0) >= 2) await env.OUT.put(`alert/${what}.json`, JSON.stringify({ what, row: 0, recovered: at, bad: null }));
	if (row >= 2) await env.OUT.put(`alert/${what}.json`, JSON.stringify({ what, row, at, bad }));
}

async function read(env: Env, i: number) {
	const t0 = Date.now(),
		stats: Record<string, Stat> = { gibs: blank(), eumetview: blank() };
	const get = async (gibs: boolean, path: string, kind: RegExp, tries = 2): Promise<Uint8Array> => {
		const s = stats[gibs ? "gibs" : "eumetview"];
		for (let k = 1; ; k++) {
			const at = Date.now();
			try {
				const r = await fetch((gibs ? env.GIBS : env.EUMET) + path, { headers: UA, signal: AbortSignal.timeout(WAIT) });
				if (!r.ok || !kind.test(r.headers.get("content-type") ?? "")) {
					await r.body?.cancel();
					throw new Error(r.ok ? "not a picture" : "HTTP " + r.status);
				}
				const b = new Uint8Array(await r.arrayBuffer());
				s.ok++;
				s.bytes += b.length;
				s.ms.push(Date.now() - at);
				return b;
			} catch (e) {
				const m = String((e as Error).message).slice(0, 80);
				s.bad++;
				s.why[m] = (s.why[m] ?? 0) + 1;
				if (k >= tries) throw e;
			}
		}
	};
	const picture = (s: Sat, r: number, c: number, t: number, tries?: number) => {
		const n = 90 - r * 36,
			w = -180 + c * 36;
		return get(
			s.gibs,
			s.gibs
				? `wmts/epsg4326/best/${s.id}/default/${iso(t)}/2km/3/${r}/${c}.png`
				: `geoserver/wms?service=WMS&version=1.3.0&request=GetMap&layers=${encodeURIComponent(s.id)}&styles=&crs=EPSG:4326&bbox=${n - 36},${w},${n},${w + 36}&width=512&height=512&format=image/png&transparent=true&time=${iso(t)}`,
			/^image\/png/,
			tries,
		);
	};
	const text = async (p: Promise<Uint8Array>) => new TextDecoder().decode(await p);
	const s = SATS[i],
		out = (o: object) => ({ sat: s.id, wallMs: Date.now() - t0, stats: tidy(stats), ...o });
	const toHeat = s.gibs ? paletteOf(await text(get(true, "colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml", /xml/))) : greyHeat;
	let t = Math.floor((t0 - s.step) / s.step) * s.step,
		found = false;
	if (s.gibs) {
		const xml = await text(
			get(true, `wmts/epsg4326/best/1.0.0/${s.id}/default/2km/all/${iso(t0 - 12 * 60 * MIN)}--${iso(t0)}.xml`, /xml/),
		);
		t = Date.parse(/<Domain>([^<]*)<\/Domain>/.exec(xml)?.[1].split(",").at(-1)?.split("/")[1] ?? "");
		if (!t) return out({ state: "no time" });
	}
	for (let k = 0; k < 4 && !found; k++)
		try {
			await picture(s, 2, Math.floor((s.lon + 180) / 36), t, 1);
			found = true;
		} catch {
			t -= s.step;
		}
	if (!found) return out({ state: "no picture" });
	let older = 0; // 出たばかりの時刻は、まだ無い升が在る：1 つ前の時刻で補う
	const line = PLAN.filter((p) => p[2].includes(i)).map(([r, c]) => [r, c]),
		wait = new Map<string, Promise<Uint8Array | null>>();
	const fill = () => {
		while (wait.size < AHEAD && line.length) {
			const [r, c] = line.shift()!;
			wait.set(
				r + "/" + c,
				picture(s, r, c, t, 1)
					.catch(() => (older++, picture(s, r, c, t - s.step, 1)))
					.catch(() => null),
			);
		}
	};
	fill();
	let lost = 0,
		stored = 0;
	for (let r = 0; r < 5; r++) {
		const cols = colsOf(i, r),
			row = new Uint8Array(cols.length * T * T);
		let old: Uint8Array | null = null;
		for (let k = 0; k < cols.length; k++) {
			const id = r + "/" + cols[k],
				b = await wait.get(id)!;
			wait.delete(id);
			fill();
			if (!b) {
				// 読めなかった升は、前の周の温度を残す
				lost++;
				old ??= await before(env, i, r);
				if (old?.length === row.length) row.set(old.subarray(k * T * T, (k + 1) * T * T), k * T * T);
				continue;
			}
			const h = toHeat(await decode(b), T, T);
			for (let p = 0, o = k * T * T; p < h.length; p++, o++)
				row[o] = h[p] === h[p] ? Math.min(255, Math.max(1, Math.round((60 - h[p]) * 1.6))) : 0;
		}
		if (!cols.length) continue;
		const z = await squeeze(row, new CompressionStream("deflate"));
		stored += z.length;
		await env.OUT.put(`heat/${i}/${r}`, z, { customMetadata: { t: String(t) } });
	}
	return out({ state: "ok", time: iso(t), older, lost, stored });
}
/** 5 機の温度を重ねて、全球 1 枚を書く */
async function compose(env: Env) {
	const t0 = Date.now(),
		times: Record<string, string> = {};
	const band = new Uint8Array(W * T),
		H = W / 2,
		small = new Uint8Array((H * T) / 2);
	const pipe = () => {
		const z = new CompressionStream("deflate");
		return { to: z.writable.getWriter(), done: new Response(z.readable).arrayBuffer() };
	};
	const full = pipe(),
		half = pipe();
	let last: Uint8Array | null = null,
		lastSmall: Uint8Array | null = null;
	for (let r = 0; r < 5; r++) {
		const rows = await Promise.all(
			SATS.map(async (s, i) => {
				const o = colsOf(i, r).length ? await env.OUT.get(`heat/${i}/${r}`) : null;
				if (!o) return null;
				times[s.id] = iso(+o.customMetadata.t);
				return squeeze(new Uint8Array(await o.arrayBuffer()), new DecompressionStream("deflate"));
			}),
		);
		for (let c = 0; c < 10; c++) {
			const pics = PLAN[r * 10 + c][2].flatMap((i) => {
				const a = rows[i],
					o = colsOf(i, r).indexOf(c) * T * T;
				return a ? [{ sat: SATS[i], heat: Float32Array.from({ length: T * T }, (_, p) => COLD[a[o + p]]) }] : [];
			});
			const b = blend(r, c, pics);
			for (let y = 0; y < T; y++) band.set(b.subarray(y * T, y * T + T), y * W + c * T);
		}
		await full.to.write(filterBand(band, W, T, last) as any);
		for (let y = 0, i = 0; y < T / 2; y++)
			for (let x = 0, p = y * 2 * W; x < H; x++, p += 2)
				small[i++] = (band[p] + band[p + 1] + band[p + W] + band[p + W + 1] + 2) >> 2;
		await half.to.write(filterBand(small, H, T / 2, lastSmall) as any);
		lastSmall = small.slice((T / 2 - 1) * H);
		last = band.slice((T - 1) * W);
	}
	await Promise.all([full.to.close(), half.to.close()]);
	const all = Object.values(times).map(Date.parse);
	if (!all.length) return { state: "nothing read yet" };
	const meta = { httpMetadata: { contentType: "image/png" }, customMetadata: { times: [Math.min(...all), Math.max(...all)].join() } };
	const live = await pngOf(new Uint8Array(await full.done), W, T * 5),
		light = await pngOf(new Uint8Array(await half.done), H, T * 2.5);
	await env.OUT.put("live.png", live, meta);
	await env.OUT.put("half.png", light, meta);
	return { state: "ok", png: live.length, half: light.length, wallMs: Date.now() - t0, times };
}
const tidy = (s: Record<string, Stat>) =>
	Object.fromEntries(
		Object.entries(s).map(([k, v]) => {
			const m = v.ms.sort((a, b) => a - b);
			return [k, { ok: v.ok, bad: v.bad, bytes: v.bytes, medianMs: m[m.length >> 1] ?? 0, maxMs: m.at(-1) ?? 0, why: v.why }];
		}),
	);
const why = (e: unknown) => String((e as Error).stack ?? e).slice(0, 400);
export class CloudJob extends DurableObject<Env> {
	/** 衛星を 1 機読む */
	async read(at: string, slot: number) {
		const key = `run/${at.slice(11, 16)}.json`,
			note = (o: object) => this.env.OUT.put(key, JSON.stringify({ at, slot, ...o }));
		await note({ state: "started" }); // 途中で落ちたら、これが残る
		const got = (await read(this.env, slot).catch((e) => ({ state: "failed", why: why(e) }))) as any;
		await note(got);
		await tally(
			this.env,
			SATS[slot].id,
			at,
			got.state !== "ok" ? JSON.stringify(got).slice(0, 400) : got.lost ? `${got.lost} pictures lost` : null,
		);
	}
	/** 5 機を重ねて 1 枚にする */
	async sheet(at: string) {
		const key = `sheet/${at.slice(11, 16)}.json`;
		await this.env.OUT.put(key, JSON.stringify({ at, state: "started" }));
		const got = (await compose(this.env).catch((e) => ({ state: "failed", why: why(e) }))) as any;
		await this.env.OUT.put(key, JSON.stringify({ at, ...got }));
		await tally(this.env, "sheet", at, got.why ?? null);
	}
}
const PATH = "/clouds/",
	CORS = { "access-control-allow-origin": "*", "access-control-expose-headers": "clouds-times" };
export async function serve(req: Request, env: Env): Promise<Response> {
	const url = new URL(req.url),
		p = url.pathname.startsWith(PATH) ? url.pathname.slice(PATH.length) : "";
	const say = (status: number, text: string) => new Response(text, { status, headers: CORS });
	if (req.method !== "GET" && req.method !== "HEAD") return say(405, "GET only");
	if (p === "live.png" || p === "half.png") {
		const o = await env.OUT.get(p, { onlyIf: req.headers });
		if (!o) return say(503, "not yet");
		const headers = {
			...CORS,
			"content-type": "image/png",
			"cache-control": "public, max-age=300",
			etag: o.httpEtag,
			"clouds-times": o.customMetadata.times,
		};
		return o.body ? new Response(req.method === "HEAD" ? null : o.body, { headers }) : new Response(null, { status: 304, headers });
	}
	if (p !== "report") return say(404, "not found");
	// 1 日 240 回。1 度に読む数の上限があるので、時（?hour=05）で絞る。無ければ今の時（UTC）
	const hour = /^\d\d$/.exec(url.searchParams.get("hour") ?? "")?.[0] ?? iso(Date.now()).slice(11, 13);
	const all = async (prefix: string) =>
		Promise.all((await env.OUT.list({ prefix, limit: 20 })).objects.map(async (x: any) => (await env.OUT.get(x.key)).json()));
	return Response.json(
		{ hour, runs: await all("run/" + hour), sheets: await all("sheet/" + hour), alerts: await all("alert/") },
		{ headers: CORS },
	);
}
export default {
	async scheduled(ev: { scheduledTime: number }, env: Env) {
		const at = iso(ev.scheduledTime),
			slot = Math.floor(ev.scheduledTime / (6 * MIN)) % 5;
		// 途中で落ちた回（Durable Object は、時々中断される）は、すぐ 1 度だけやり直す。それでも駄目なら、失敗に数えて先へ進む
		const go = async (call: (job: any) => Promise<void>, what: string) => {
			const job = () => env.JOB.get(env.JOB.idFromName("clouds"));
			await call(job())
				.catch(() => call(job()))
				.catch((e) => tally(env, what, at, "stopped: " + why(e)));
		};
		await go((job) => job.read(at, slot), SATS[slot].id);
		if (slot === 4) await go((job) => job.sheet(at), "sheet");
	},
	fetch: serve,
};
