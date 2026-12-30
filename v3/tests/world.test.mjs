// 引いた時の地名と線の束（public/world/）：読めて、名前・場所・出始めが正しい。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { lonLatToNest, lonLatToXYF } from "equaltiles";
import { Data } from "../src/data.ts";
import { tilePoint } from "../src/math.ts";
import { PLACES, ROADS } from "../src/style.ts";

const root = new URL("../public/", import.meta.url);
globalThis.fetch = async (u, o) => {
	const all = await readFile(new URL(String(u).replace("http://test/", ""), root)).catch(() => null);
	if (!all) return new Response(null, { status: 404 });
	const r = /bytes=(\d+)-(\d+)/.exec(new Headers(o?.headers).get("range") ?? "");
	return r ? new Response(all.subarray(+r[1], +r[2] + 1), { status: 206 }) : new Response(all);
};
// 地図の束は必須なので、同じ束を渡しておく
const data = new Data({ map: ["http://test/world/"], dem: null, places: null, buildings: [], world: "http://test/world/" }),
	opened = await data.open();
const names = (
	await Promise.all(
		Array.from({ length: 12 }, async (_, f) =>
			(await data.places(0, f)).map((q) => ({ ...q.props, at: tilePoint(0, f)(q.parts[0][0], q.parts[0][1]) })),
		),
	)
).flat();
const find = (en) => names.find((n) => n.name === en);

test("国名と首都：日本語の名前・場所・出始めの zoom", () => {
	assert.deepEqual(opened.problems, []);
	assert.equal(opened.world, true);
	const tokyo = find("Tokyo"),
		japan = find("Japan");
	assert.equal(tokyo["name:ja"], "東京");
	assert.equal(tokyo.kind, "capital");
	assert.ok(tokyo.minzoom <= 3);
	assert.ok(Math.hypot(tokyo.at[0] - 139.75, tokyo.at[1] - 35.69) < 0.1, String(tokyo.at));
	assert.equal(japan["name:ja"], "日本");
	assert.equal(japan.minzoom, 3);
	assert.equal(find("Kyoto")["name:ja"], "京都");
	assert.equal(find("Astana")["name:ja"], "アスタナ");
	assert.ok(names.filter((n) => n.kind === "country").length > 200);
	for (const n of names) assert.ok(PLACES[n.kind]?.world, n.kind);
});
test("線と湖：描く種類だけが入り、ミシガン湖が在り、面の座標からはみ出さない", async () => {
	const at = [-87, 43.3],
		npix = lonLatToNest(...at, 2),
		l = await data.layers(2, npix),
		kinds = new Set(ROADS.flatMap((r) => r.kinds));
	assert.equal(l.get("lines").order, 2);
	assert.equal((await data.layers(7, lonLatToNest(...at, 7))).get("lakes").order, 3);
	assert.ok(l.get("lines").data.features.every((f) => kinds.has(f.props.kind)));
	const p = lonLatToXYF(...at),
		x = (p.x * 4) % 1,
		y = (p.y * 4) % 1,
		inside = (r) => {
			let c = false;
			for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
				if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
			return c;
		};
	assert.ok(l.get("lakes").data.features.some((f) => f.props.kind === "lake" && inside(f.parts[0])));
	for (const { data: d } of l.values()) for (const f of d.features) assert.ok(f.box[0] > -0.05 && f.box[3] < 1.05);
});
