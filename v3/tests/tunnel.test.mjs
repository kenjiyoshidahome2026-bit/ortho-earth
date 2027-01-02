// トンネル：入口と出口を直線で結ぶ。山の表面をなぞらない。
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest } from "equaltiles";
import { GRID, GROUND_STRIDE, keepsLine, tileCenter } from "../src/ground.ts";
import { buildLines } from "../src/lines.ts";
import { ecef, len, sub, tilePoint } from "../src/math.ts";
import { STREETS } from "../src/style.ts";
import { buildStreets } from "../src/streets.ts";
import { boreAt, boreFade, cover, portals } from "../src/tunnel.ts";

const O = 12,
	ID = lonLatToNest(138.93, 36.83, O),
	at = tilePoint(O, ID),
	center = tileCenter(O, ID),
	HILL = (u, v) => 100 + 900 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
const tun = (a, b) => [a, b].map(([u, v, h]) => [...at(u, v), h].join(",")).join(";"),
	line = (props, ...p) => ({ type: 1, props: { kind: "highway", ...props }, parts: [Float32Array.from(p)], box: [0, 0, 1, 1] });
const build = (f, keep) => {
	const mesh = new Float32Array((((GRID + 1) ** 2 + 4 * (GRID + 1)) * GROUND_STRIDE) / 4);
	for (let r = 0, i = 0; r <= GRID; r++)
		for (let c = 0; c <= GRID; c++, i++) {
			const h = HILL(c / GRID, r / GRID);
			mesh.set([...sub(ecef(...at(c / GRID, r / GRID), h), center), 0, h], i * 5);
		}
	const l = buildLines([{ order: O, data: { features: [f], meshes: [] } }], O, ID, 1, mesh.buffer, keep),
		s = new Float32Array(l?.segments ?? 0),
		sum = (r) => r.reduce((n, [, c]) => n + c, 0);
	return { s, over: sum(l?.ranges ?? []), under: sum(l?.bores ?? []) };
};

test("口の列を読む。口の間は直線の高さ・外は口の高さ・3 つ以上なら近い 2 つ", () => {
	const q = portals("8,46,1000;8.03,46,700");
	assert.equal(q.length, 2);
	for (const bad of [undefined, "", "8,46,1", "8,46;9,46", "a,b,c;8,46,1"]) assert.equal(portals(bad), null);
	assert.ok(Math.abs(boreAt(q, 8.015, 46.001).h - 850) < 1e-6);
	assert.equal(boreAt(q, 7.9, 46).h, 1000);
	assert.ok(Math.abs(boreAt(q, 8, 46).span - 2317) < 5);
	assert.equal(Math.round(boreAt(portals("0,0,100;1,0,200;0,1,500"), 0.5, 0).h), 150);
	assert.equal(Math.round(boreAt(portals("179.99,0,100;-179.99,0,300"), 180, 0).h), 200);
});
test("短くて浅い物と、口の無い物は地面の上。長い物は、谷でも地面より上へ出ない", () => {
	const long = portals("8,46,1000;8.03,46,1000"),
		short = portals("8,46,10;8.001,46,10");
	assert.equal(cover(null, 8, 46, 50), null);
	assert.equal(cover(short, 8, 46, 14), null);
	assert.equal(cover(short, 8, 46, 60), 50);
	assert.equal(cover(long, 8.01, 46, 1500), 500);
	assert.equal(cover(long, 8.01, 46, 900), 0);
});
test("真上では見え、深く傾けると消える", () => {
	assert.equal(boreFade(1), 1);
	assert.equal(boreFade(Math.cos((75 * Math.PI) / 180)), 0);
});
test("山を抜けるトンネルの線分は、口と口を結ぶ直線の上。地上の道の列には入らない", () => {
	const a = [0.1, 0.5],
		b = [0.9, 0.5],
		ha = HILL(...a),
		hb = HILL(...b),
		{ s, over, under } = build(line({ is_tunnel: true, tun: tun([...a, ha], [...b, hb]) }, ...a, ...b));
	assert.equal(over, 0);
	assert.ok(under > 0);
	const A = sub(ecef(...at(...a), ha), center),
		B = sub(ecef(...at(...b), hb), center),
		L = len(sub(B, A));
	for (let i = 0; i < under; i++)
		for (const k of [0, 3]) {
			const p = [...s.subarray(i * 10 + k, i * 10 + k + 3)];
			assert.ok(len(sub(p, A)) + len(sub(p, B)) - L < 0.1);
		}
	assert.ok(Math.max(...Array.from({ length: under }, (_, i) => s[i * 10 + 7])) > 500);
});
test("口の無いトンネルと、ふつうの道は、地面の上のまま", () => {
	for (const [props, flag] of [
		[{ is_tunnel: true }, 1],
		[{}, 0],
	]) {
		const { s, over, under } = build(line(props, 0.1, 0.5, 0.9, 0.5));
		assert.equal(under, 0);
		assert.ok(over > 5);
		assert.equal(s[7], flag);
	}
});
test("地中のトンネルの名前は、前後の道と分けて、トンネルの高さに置く", async () => {
	const p = { is_tunnel: true, name: "高速", tun: tun([0.2, 0.5, HILL(0.2, 0.5)], [0.8, 0.5, HILL(0.8, 0.5)]) },
		features = [line({ name: "高速" }, 0, 0.5, 0.2, 0.5), line(p, 0.2, 0.5, 0.5, 0.5, 0.8, 0.5)];
	const out = await buildStreets({ heights: async () => ({ at: HILL }), named: async () => [["roads", { features }]] }, O, ID);
	assert.equal(out.length, 2);
	assert.equal(STREETS[out[0].kind].kinds[0], "highway");
	assert.equal(out[0].deep, undefined);
	assert.ok(out[1].deep > 300);
	assert.ok(len(sub([...out[1].line.subarray(3, 6)], ecef(...at(0.5, 0.5), HILL(0.2, 0.5)))) < 2);
});
test("道を地面の絵に描き込む時（低スペックモード）に線で残すのは、深いトンネルと、足形の出る段の鉄道と広い道だけ", () => {
	const keeps = (z, depth, props) => keepsLine(z, () => depth)({ props });
	assert.equal(keeps(14, 0, { kind: "rail" }), false);
	assert.equal(keeps(16, 0, { kind: "rail" }), true);
	assert.equal(keeps(16, 0, { kind: "highway" }), true);
	assert.equal(keeps(16, 0, { kind: "major_road" }), true);
	assert.equal(keeps(16, 0, { kind: "minor_road" }), false);
	assert.equal(keeps(16, 20, { kind: "rail", is_tunnel: true, tun: "8,46,1" }), false);
	assert.equal(keeps(14, 300, { kind: "rail", is_tunnel: true, tun: "8,46,1" }), true);
	const f = line({}, 0.1, 0.5, 0.9, 0.5);
	assert.ok(build(f, () => true).s.length > 0);
	assert.equal(build(f, () => false).s.length, 0);
});
