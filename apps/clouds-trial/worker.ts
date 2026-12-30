// 無料プラン用の試し：毎分 4 枚ずつ、衛星の画像をそのまま（開かずに）R2 へ写す。30 分で 94 枚＝一周。雲の濃さへの計算は端末がする。
//   失敗した画像は飛ばして次へ進み、前の周の画像を残す。同じ画像が 2 周続けて失敗した時に報告する（report の row が 2 以上）。
//   GET /<衛星>/<行>/<列>.png   GET /report
import { PLAN, SATS } from "./plan.ts";
interface Env { OUT: any; STOP: string; GIBS: string; EUMET: string }
const MIN = 60e3, EACH = 4, WAIT = 50e3;
const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
const url = (env: Env, i: number, r: number, c: number, t: number) => {
	const s = SATS[i], n = 90 - r * 36, w = -180 + c * 36;
	return s.gibs ? `${env.GIBS}wmts/epsg4326/best/${s.id}/default/${iso(t)}/2km/3/${r}/${c}.png`
		: `${env.EUMET}geoserver/wms?service=WMS&version=1.3.0&request=GetMap&layers=${encodeURIComponent(s.id)}&styles=&crs=EPSG:4326&bbox=${n - 36},${w},${n},${w + 36}&width=512&height=512&format=image/png&transparent=true&time=${iso(t)}`;
};
export default {
	async scheduled(ev: { scheduledTime: number }, env: Env) {
		if (Date.now() > Date.parse(env.STOP)) return;
		const m = Math.floor(ev.scheduledTime / MIN), lap = Math.floor(m / 30), at = m % 30, todo = PLAN.slice(at * EACH, at * EACH + EACH);
		if (!todo.length) return;
		// 一周の間は、どの升も同じ観測の時刻：周の始まりの 30 分前。30 分の倍数なので、10 分・15 分どちらの刻みにも合う
		const base = lap * 30 * MIN - 30 * MIN;
		const was = (await (await env.OUT.get(`note/${at}.json`))?.json()) as any, t0 = Date.now();
		const got = await Promise.all(todo.map(async ([i, r, c], k) => {
			const old = was?.got?.[k];
			let why = "";
			for (const t of [base, base - 30 * MIN]) try {
				const res = await fetch(url(env, i, r, c, t), { headers: { "User-Agent": "clouds-trial/1.0" }, signal: AbortSignal.timeout(WAIT / 2) });
				if (!res.ok || !res.headers.get("content-type")?.startsWith("image/png")) { await res.body?.cancel(); throw new Error(res.ok ? "not a picture" : "HTTP " + res.status); }
				const b = await res.arrayBuffer();
				await env.OUT.put(`${i}/${r}/${c}.png`, b, { httpMetadata: { contentType: "image/png" }, customMetadata: { t: iso(t) } });
				return { p: `${i}/${r}/${c}`, t: iso(t), bytes: b.byteLength, ms: Date.now() - t0, row: 0 };
			} catch (e) { why = String((e as Error).message).slice(0, 60); }
			return { p: `${i}/${r}/${c}`, t: old?.t ?? null, why, ms: Date.now() - t0, row: (old?.row ?? 0) + 1 };
		}));
		const bad = got.filter((g) => g.row).length;
		await env.OUT.put(`note/${at}.json`, JSON.stringify({ at: iso(ev.scheduledTime), got, runs: (was?.runs ?? 0) + 1, bad: (was?.bad ?? 0) + bad, bytes: (was?.bytes ?? 0) + got.reduce((a, g: any) => a + (g.bytes ?? 0), 0) }));
	},
	async fetch(req: Request, env: Env) {
		const p = new URL(req.url).pathname.slice(1);
		if (p === "report") {
			const notes = await Promise.all(Array.from({ length: 24 }, async (_, k) => (await env.OUT.get(`note/${k}.json`))?.text()));
			return new Response(`[${notes.filter(Boolean).join(",\n")}]`, { headers: { "content-type": "application/json" } });
		}
		if (!/^[0-4]\/[0-4]\/[0-9]\.png$/.test(p)) return new Response("not found", { status: 404 });
		const o = await env.OUT.get(p);
		return o ? new Response(o.body, { headers: { "content-type": "image/png", "access-control-allow-origin": "*", "cache-control": "public, max-age=600", "x-observed": o.customMetadata.t } }) : new Response("not yet", { status: 404 });
	},
};
