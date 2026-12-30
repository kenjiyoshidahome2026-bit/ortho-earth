// 試し運用（1 日だけ）：6 分ごとに静止衛星を 1 機ずつ読み、温度の絵を R2 に置く。5 機目（30 分で一周）の回に 5 機を重ね、
// 全球 1 枚の「雲の濃さ」（5120×2560・灰色 PNG）を上書きする。読めない衛星が在っても、前の周の温度が残る。
//   GET /clouds.png  最新の 1 枚      GET /report  毎回の記録（JSON）
// STOP の時刻を過ぎたら何もしない。外から計算を走らせる口は無い。
// 計算は Durable Object の中でする（無料プランの Worker は 1 回 10 ミリ秒まで・Durable Object は 30 秒まで）。cron は呼ぶだけ。
// 読む回と重ねる回は、別々の呼び出しにする（1 回の通信の数の上限に収める）。
import { DurableObject } from "cloudflare:workers";
import { SATS, needed, paletteOf, greyHeat, blend } from "./heat.ts";
import type { Sat } from "./heat.ts";
import { decode, filterBand, pngOf } from "./png.ts";
interface Env { OUT: any; JOB: any; STOP: string; GIBS: string; EUMET: string }
const T = 512, W = 5120, MIN = 60e3, WAIT = 60e3, AHEAD = 6;
const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
const UA = { "User-Agent": "clouds-trial/1.0" };
interface Stat { ok: number; bad: number; bytes: number; ms: number[]; why: Record<string, number> }
const blank = (): Stat => ({ ok: 0, bad: 0, bytes: 0, ms: [], why: {} });

/** 温度 1 バイト：0＝写っていない・(60 − ℃) × 1.6（0.6 ℃ 刻み） */
const COLD = Float32Array.from({ length: 256 }, (_, b) => (b ? 60 - b / 1.6 : NaN));
const PLAN: [number, number, number[]][] = Array.from({ length: 50 }, (_, k) => [Math.floor(k / 10), k % 10, needed(Math.floor(k / 10), k % 10, [0, 1, 2, 3, 4])]);
const colsOf = (i: number, row: number) => PLAN.filter(([r, , s]) => r === row && s.includes(i)).map(([, c]) => c);
const squeeze = (b: Uint8Array, s: any) => new Response(new Blob([b as any]).stream().pipeThrough(s)).arrayBuffer().then((a) => new Uint8Array(a));

const before = async (env: Env, i: number, r: number): Promise<Uint8Array | null> => {
	const o = await env.OUT.get(`heat/${i}/${r}`);
	if (!o) return null;
	return squeeze(new Uint8Array(await o.arrayBuffer()), new DecompressionStream("deflate"));
};
/** 失敗しても止まらず次へ進む。同じ物が 2 回続けて失敗した時だけ、報告（alert/）に残す */
async function tally(env: Env, what: string, at: string, bad: string | null) {
	const key = `state/${what}.json`, was = (await (await env.OUT.get(key))?.json()) as { row: number } | undefined, row = bad ? (was?.row ?? 0) + 1 : 0;
	if (row || was?.row) await env.OUT.put(key, JSON.stringify({ row, at, bad }));
	if (row >= 2) await env.OUT.put(`alert/${what}.json`, JSON.stringify({ what, row, at, bad }));
}

async function read(env: Env, i: number) {
	const t0 = Date.now(), stats: Record<string, Stat> = { gibs: blank(), eumetview: blank() };
	const get = async (gibs: boolean, path: string, kind: RegExp, tries = 2): Promise<Uint8Array> => {
		const s = stats[gibs ? "gibs" : "eumetview"];
		for (let k = 1; ; k++) {
			const at = Date.now();
			try {
				const r = await fetch((gibs ? env.GIBS : env.EUMET) + path, { headers: UA, signal: AbortSignal.timeout(WAIT) });
				if (!r.ok || !kind.test(r.headers.get("content-type") ?? "")) { await r.body?.cancel(); throw new Error(r.ok ? "not a picture" : "HTTP " + r.status); }
				const b = new Uint8Array(await r.arrayBuffer());
				s.ok++; s.bytes += b.length; s.ms.push(Date.now() - at);
				return b;
			} catch (e) {
				const m = String((e as Error).message).slice(0, 80);
				s.bad++; s.why[m] = (s.why[m] ?? 0) + 1;
				if (k >= tries) throw e;
			}
		}
	};
	const picture = (s: Sat, r: number, c: number, t: number, tries?: number) => {
		const n = 90 - r * 36, w = -180 + c * 36;
		return get(s.gibs, s.gibs ? `wmts/epsg4326/best/${s.id}/default/${iso(t)}/2km/3/${r}/${c}.png`
			: `geoserver/wms?service=WMS&version=1.3.0&request=GetMap&layers=${encodeURIComponent(s.id)}&styles=&crs=EPSG:4326&bbox=${n - 36},${w},${n},${w + 36}&width=512&height=512&format=image/png&transparent=true&time=${iso(t)}`, /^image\/png/, tries);
	};
	const text = async (p: Promise<Uint8Array>) => new TextDecoder().decode(await p);
	const s = SATS[i], out = (o: object) => ({ sat: s.id, wallMs: Date.now() - t0, stats: tidy(stats), ...o });
	const toHeat = s.gibs ? paletteOf(await text(get(true, "colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml", /xml/))) : greyHeat;
	let t = Math.floor((t0 - s.step) / s.step) * s.step, found = false;
	if (s.gibs) {
		const xml = await text(get(true, `wmts/epsg4326/best/1.0.0/${s.id}/default/2km/all/${iso(t0 - 12 * 60 * MIN)}--${iso(t0)}.xml`, /xml/));
		t = Date.parse(/<Domain>([^<]*)<\/Domain>/.exec(xml)?.[1].split(",").at(-1)?.split("/")[1] ?? "");
		if (!t) return out({ state: "no time" });
	}
	for (let k = 0; k < 4 && !found; k++) try { await picture(s, 2, Math.floor((s.lon + 180) / 36), t, 1); found = true; } catch { t -= s.step; }
	if (!found) return out({ state: "no picture" });
	let older = 0; // 出たばかりの時刻は、まだ無い升が在る：1 つ前の時刻で補う
	const line = PLAN.filter((p) => p[2].includes(i)).map(([r, c]) => [r, c]), wait = new Map<string, Promise<Uint8Array | null>>();
	const fill = () => { while (wait.size < AHEAD && line.length) { const [r, c] = line.shift()!; wait.set(r + "/" + c, picture(s, r, c, t, 1).catch(() => (older++, picture(s, r, c, t - s.step, 1))).catch(() => null)); } };
	fill();
	let lost = 0, stored = 0;
	for (let r = 0; r < 5; r++) {
		const cols = colsOf(i, r), row = new Uint8Array(cols.length * T * T);
		let old: Uint8Array | null = null;
		for (let k = 0; k < cols.length; k++) {
			const id = r + "/" + cols[k], b = await wait.get(id)!;
			wait.delete(id); fill();
			if (!b) {
				// 読めなかった升は、前の周の温度を残す
				lost++;
				old ??= await before(env, i, r);
				if (old?.length === row.length) row.set(old.subarray(k * T * T, (k + 1) * T * T), k * T * T);
				continue;
			}
			const h = toHeat(await decode(b), T, T);
			for (let p = 0, o = k * T * T; p < h.length; p++, o++) row[o] = h[p] === h[p] ? Math.min(255, Math.max(1, Math.round((60 - h[p]) * 1.6))) : 0;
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
	const t0 = Date.now(), times: Record<string, string> = {};
	const band = new Uint8Array(W * T), zip = new CompressionStream("deflate"), to = zip.writable.getWriter(), done = new Response(zip.readable).arrayBuffer();
	let last: Uint8Array | null = null;
	for (let r = 0; r < 5; r++) {
		const rows = await Promise.all(SATS.map(async (s, i) => {
			const o = colsOf(i, r).length ? await env.OUT.get(`heat/${i}/${r}`) : null;
			if (!o) return null;
			times[s.id] = iso(+o.customMetadata.t);
			return squeeze(new Uint8Array(await o.arrayBuffer()), new DecompressionStream("deflate"));
		}));
		for (let c = 0; c < 10; c++) {
			const pics = PLAN[r * 10 + c][2].flatMap((i) => {
				const a = rows[i], o = colsOf(i, r).indexOf(c) * T * T;
				return a ? [{ sat: SATS[i], heat: Float32Array.from({ length: T * T }, (_, p) => COLD[a[o + p]]) }] : [];
			});
			const b = blend(r, c, pics);
			for (let y = 0; y < T; y++) band.set(b.subarray(y * T, y * T + T), y * W + c * T);
		}
		await to.write(filterBand(band, W, T, last) as any);
		last = band.slice((T - 1) * W);
	}
	await to.close();
	const png = await pngOf(new Uint8Array(await done), W, T * 5);
	await env.OUT.put("clouds.png", png, { httpMetadata: { contentType: "image/png" }, customMetadata: { at: iso(t0) } });
	return { png: png.length, wallMs: Date.now() - t0, times };
}
const tidy = (s: Record<string, Stat>) => Object.fromEntries(Object.entries(s).map(([k, v]) => {
	const m = v.ms.sort((a, b) => a - b);
	return [k, { ok: v.ok, bad: v.bad, bytes: v.bytes, medianMs: m[m.length >> 1] ?? 0, maxMs: m.at(-1) ?? 0, why: v.why }];
}));
const why = (e: unknown) => String((e as Error).stack ?? e).slice(0, 400);
export class CloudJob extends DurableObject<Env> {
	/** 衛星を 1 機読む */
	async read(at: string, slot: number) {
		const key = `run/${at}.json`, note = (o: object) => this.env.OUT.put(key, JSON.stringify({ at, slot, ...o }));
		await note({ state: "started" }); // 途中で落ちたら、これが残る
		const got = (await read(this.env, slot).catch((e) => ({ state: "failed", why: why(e) }))) as any;
		await note(got);
		await tally(this.env, SATS[slot].id, at, got.state !== "ok" ? JSON.stringify(got).slice(0, 400) : got.lost ? `${got.lost} pictures lost` : null);
	}
	/** 5 機を重ねて 1 枚にする */
	async sheet(at: string) {
		const key = `sheet/${at}.json`;
		await this.env.OUT.put(key, JSON.stringify({ at, state: "started" }));
		const got = (await compose(this.env).catch((e) => ({ state: "failed", why: why(e) }))) as any;
		await this.env.OUT.put(key, JSON.stringify({ at, ...got }));
		await tally(this.env, "sheet", at, got.why ?? null);
	}
}
export default {
	async scheduled(ev: { scheduledTime: number }, env: Env) {
		if (Date.now() > Date.parse(env.STOP)) return;
		const at = iso(ev.scheduledTime), slot = Math.floor(ev.scheduledTime / (6 * MIN)) % 5, job = env.JOB.get(env.JOB.idFromName("clouds"));
		// 途中で落ちた回（Durable Object の中断など）も、失敗に数える
		const go = (p: Promise<void>, what: string) => p.catch((e) => tally(env, what, at, "stopped: " + why(e)));
		await go(job.read(at, slot), SATS[slot].id);
		if (slot === 4) await go(job.sheet(at), "sheet");
	},
	async fetch(req: Request, env: Env) {
		const p = new URL(req.url).pathname;
		if (p === "/clouds.png") { const o = await env.OUT.get("clouds.png"); return o ? new Response(o.body, { headers: { "content-type": "image/png", "cache-control": "max-age=300" } }) : new Response("not yet", { status: 404 }); }
		if (p !== "/report") return new Response("not found", { status: 404 });
		// 1 日＝240 回。新しい方から 100 回ずつ（?day=2026-12-31T0 のように、時刻の頭で絞る）
		const day = new URL(req.url).searchParams.get("day") ?? "";
		const all = async (prefix: string) => { const o = (await env.OUT.list({ prefix: prefix + day, limit: 1000 })).objects.slice(-100); return Promise.all(o.map(async (x: any) => (await env.OUT.get(x.key)).json())); };
		return Response.json({ runs: await all("run/"), sheets: await all("sheet/"), alerts: await Promise.all((await env.OUT.list({ prefix: "alert/" })).objects.map(async (x: any) => (await env.OUT.get(x.key)).json())) });
	},
};
