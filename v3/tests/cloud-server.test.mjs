// 雲のサーバーの出口：偽の R2 を置いて、見出し・CORS・ETag・無い時・知らない道を見る。計算の側は weather.test.mjs（blend など）と PNG の往復。
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { inflateSync } from "node:zlib";

registerHooks({
	resolve: (name, context, next) =>
		name === "cloudflare:workers"
			? { url: "data:text/javascript,export class DurableObject { constructor(s, env) { this.env = env; } }", shortCircuit: true }
			: next(name, context),
});
const { default: worker, serve } = await import("../cloud-server/worker.ts"),
	{ decode, filterBand, pngOf } = await import("../cloud-server/png.ts");
const box = () => {
	const all = new Map();
	return {
		all,
		get: async (k, o) => {
			const v = all.get(k);
			if (!v) return null;
			const got = { httpEtag: `"${k}"`, customMetadata: v.meta?.customMetadata ?? {}, json: async () => JSON.parse(v.body) };
			return o?.onlyIf?.get("if-none-match") === got.httpEtag ? got : { ...got, body: v.body };
		},
		put: async (k, body, meta) => void all.set(k, { body, meta }),
		list: async ({ prefix }) => ({ objects: [...all.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
	};
};
const get = (env, path, o) => serve(new Request("https://www.ortho-earth.com/clouds/" + path, o), env);
test("配る：まだ無ければ 503・観測の時刻の見出し・どの頁からも読める・同じ物なら 304・知らない道は 404", async () => {
	const env = { OUT: box() };
	assert.equal((await get(env, "live.png")).status, 503);
	await env.OUT.put("live.png", "x", { customMetadata: { times: "1,2" } });
	const r = await get(env, "live.png");
	assert.equal(r.status, 200);
	assert.equal(r.headers.get("clouds-times"), "1,2");
	assert.equal(r.headers.get("access-control-allow-origin"), "*");
	assert.equal(r.headers.get("access-control-expose-headers"), "clouds-times");
	assert.equal((await get(env, "live.png", { headers: { "if-none-match": '"live.png"' } })).status, 304);
	assert.equal((await get(env, "other")).status, 404);
	assert.equal((await get(env, "live.png", { method: "POST" })).status, 405);
});
test("途中で落ちた回はすぐやり直し、続けて 2 周落ちた時だけ報告に残る", async () => {
	const env = { OUT: box() },
		calls = [];
	let falls = 1;
	const job = {
		read: async () => {
			calls.push("read");
			if (falls-- > 0) throw new Error("reset");
		},
		sheet: async () => void calls.push("sheet"),
	};
	env.JOB = { idFromName: () => "", get: () => job };
	const turn = (n) => worker.scheduled({ scheduledTime: n * 6 * 60e3 }, env),
		alerts = () => [...env.OUT.all.keys()].filter((k) => k.startsWith("alert/")).length;
	await turn(0);
	assert.deepEqual(calls, ["read", "read"], "the second try is enough");
	assert.equal(alerts(), 0);
	falls = 2;
	await turn(5);
	assert.equal(alerts(), 0, "one bad lap is not reported");
	falls = 2;
	await turn(10);
	assert.equal(alerts(), 1);
	calls.length = 0;
	falls = 0;
	await turn(4);
	assert.deepEqual(calls, ["read", "sheet"]);
});
test("PNG：段に分けて書いても、読み戻せば同じ", async () => {
	const w = 40,
		h = 12,
		a = Uint8Array.from({ length: w * h }, (_, i) => (i * 7 + (i % 5) * 30) & 255),
		half = (w * h) / 2,
		raw = Buffer.concat([
			filterBand(a.subarray(0, half), w, h / 2, null),
			filterBand(a.subarray(half), w, h / 2, a.subarray(half - w, half)),
		]),
		zip = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
	assert.equal(inflateSync(zip).length, (w + 1) * h);
	const png = await pngOf(zip, w, h);
	assert.deepEqual([...png.subarray(0, 4)], [137, 80, 78, 71]);
	await assert.rejects(decode(png), /png kind/, "the reader takes only colour pictures");
});
