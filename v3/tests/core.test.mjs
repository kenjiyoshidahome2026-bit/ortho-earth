// 画面の要らない部分の検定：座標・カメラ・URL・飛び方・束の復号・タイルの選び方。
import test from "node:test";
import assert from "node:assert/strict";
import { half } from "../src/ground.ts";
import { encodeTile } from "@maplibre/mlt";
import { lonLatToEcef, lonLatToNest } from "equaltiles";
import { encodeMltMeshLayer } from "../../packages/tile-formats/src/mlt-mesh.ts";
import { Camera, buildHash, dragGround, flight, hitAt, metersPerPixel, parseHash, toScreen } from "../src/camera.ts";
import { polygons } from "../src/buildings.ts";
import { decode, versioned } from "../src/data.ts";
import { ecef, len, sub, tilePoint, toLonLat } from "../src/math.ts";

const cam = v => { const c = new Camera({ lon: 139.7, lat: 35.7, zoom: 14, pitch: 0, bearing: 0, ...v }); c.w = 1000; c.h = 700; return c; };
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what ?? ""} ${a} ≠ ${b}`);

test("ECEF は equaltiles と同じ・往復で戻る", () => {
	for (const [lon, lat, h] of [[139.7, 35.7, 40], [-70, -89.99, 3000], [180, 0, -100], [0, 90, 0]]) {
		const p = ecef(lon, lat, h), q = lonLatToEcef(lon, lat, h);
		assert.ok(len(sub(p, q)) < 1e-6);
		const [, la, hh] = toLonLat(p); near(la, lat, 1e-9); near(hh, h, 1e-5);
	}
});
test("タイルの中の点は、そのタイルに入る", () => {
	for (const [lon, lat] of [[139.767, 35.681], [-0.1, 51.5], [30, -85], [179.99, 70]]) for (const k of [0, 5, 12, 18]) {
		const n = lonLatToNest(lon, lat, k), at = tilePoint(k, n);
		for (const [u, v] of [[0.01, 0.01], [0.5, 0.5], [0.99, 0.3]]) assert.equal(lonLatToNest(...at(u, v), k), n);
	}
});
test("注視点は画面の真ん中・縮尺は zoom のとおり", () => {
	for (const v of [{}, { pitch: 60, bearing: 130 }, { lat: -89.9 }, { zoom: 3 }]) {
		const c = cam(v), e = c.eye(), s = toScreen(e, ecef(c.view.lon, c.view.lat));
		near(s[0], 500, 1e-6); near(s[1], 350, 1e-6);
	}
	const c = cam(), a = hitAt(c.eye(), 500, 350), b = hitAt(c.eye(), 501, 350); near(len(sub(a, b)) / metersPerPixel(14), 1, 1e-3);
});
test("つまんだ地面が指の下に来る", () => {
	for (const v of [{}, { pitch: 50, bearing: 40 }, { lat: 89, zoom: 6 }, { lon: 179.999 }]) {
		const c = cam(v), from = hitAt(c.eye(), 400, 400); dragGround(c, from, hitAt(c.eye(), 460, 430));
		const s = toScreen(c.eye(), from); near(s[0], 460, 1.5); near(s[1], 430, 1.5);
	}
});
test("注視点の高さを変えても目は動かない", () => {
	const c = cam({ pitch: 55, bearing: -70 }), before = c.eye(), p = hitAt(before, 500, 350, 800); c.aimAt(p);
	const after = c.eye(); assert.ok(len(sub(before.pos, after.pos)) < 1e-2); assert.ok(len(sub(before.fwd, after.fwd)) < 1e-6); near(c.height, 800, 1e-2);
});
test("URL の # は v2 と同じ形・往復で戻る", () => {
	assert.deepEqual(parseHash("#15.5/35.681/139.767/45t/-30r"), { zoom: 15.5, lat: 35.681, lon: 139.767, pitch: 45, bearing: -30 });
	assert.deepEqual(parseHash("#3/0/0"), { zoom: 3, lat: 0, lon: 0, pitch: 0, bearing: 0 });
	for (const bad of ["", "#", "#3/x/2", "#3//5"]) assert.equal(parseHash(bad), null);
	const v = { zoom: 12.34, lat: -33.12345, lon: 151.5, pitch: 60, bearing: -45 }; assert.deepEqual(parseHash(buildHash(v)), v);
});
test("飛行：始まりと終わりが合い、日付変更線を短い側で越え、同じ所でも壊れない", () => {
	const A = { lon: 170, lat: 10, zoom: 8, pitch: 0, bearing: 170 }, B = { lon: -170, lat: 20, zoom: 12, pitch: 50, bearing: -170 }, f = flight(A, B, 700);
	const s = f.at(0); near(s.lon, 170, 1e-6); near(s.zoom, 8, 1e-6); assert.deepEqual(f.at(1), B);
	for (let t = 0; t <= 1; t += 0.05) { const v = f.at(t); assert.ok(Object.values(v).every(Number.isFinite)); assert.ok(Math.abs(v.lon) > 165, `${v.lon}`); }
	assert.ok(f.at(0.5).zoom < 8);
	for (const to of [A, { ...A, zoom: 3 }, { ...A, lon: 170.0000001 }]) { const g = flight(A, to, 700); for (const t of [0, 0.3, 0.9]) assert.ok(Object.values(g.at(t)).every(Number.isFinite)); }
});
test("MLT：面・線・点と、立体の建物の層を読む", () => {
	const flat = encodeTile([{ name: "roads", extent: 4096, features: [{ geometry: { type: "LineString", coordinates: [{ x: 0, y: 0 }, { x: 4096, y: 2048 }] }, properties: { kind: "highway" } }] },
		{ name: "buildings", extent: 4096, features: [{ geometry: { type: "Polygon", coordinates: [[{ x: 0, y: 0 }, { x: 1024, y: 0 }, { x: 1024, y: 1024 }, { x: 0, y: 1024 }], [{ x: 256, y: 256 }, { x: 256, y: 512 }, { x: 512, y: 512 }, { x: 512, y: 256 }]] }, properties: { height: 12.5 } }] }]);
	const mesh = encodeMltMeshLayer("buildings3d", 16384, [{ xy: Int32Array.from([0, 0, 16384, 0, 8192, 8192]), z: Int32Array.from([0, 100, 1250]), tris: Uint32Array.from([0, 1, 2]) }, { xy: Int32Array.from([4096, 0, 8192, 0, 4096, 4096, 8192, 4096]), z: Int32Array.from([1, 2, 3, 4]), tris: Uint32Array.from([0, 1, 2, 2, 1, 3]) }], [7.5, 0]);
	const t = decode(new Uint8Array(Buffer.concat([flat, mesh])));
	assert.deepEqual([...t.get("roads").features[0].parts[0]], [0, 0, 1, 0.5]); assert.equal(t.get("roads").features[0].type, 1);
	const b = t.get("buildings").features[0]; assert.equal(b.props.height, 12.5); assert.equal(b.type, 2);
	const p = polygons(b.parts); assert.equal(p.length, 1); assert.equal(p[0].length, 2);   // 外の環 1 つと穴 1 つ
	const m = t.get("buildings3d").meshes; assert.equal(m.length, 2);
	assert.deepEqual([...m[0].xy], [0, 0, 1, 0, 0.5, 0.5]); assert.deepEqual([...m[0].z], [0, 1, 12.5]); assert.equal(m[0].ground, 7.5);
	assert.deepEqual([...m[1].tris], [0, 1, 2, 2, 1, 3]); assert.equal(m[1].ground, 0);
});
test("half float：傾きの大きさの数を 0.1 % で保つ・符号・あふれ", () => {
	const back = h => (h & 0x8000 ? -1 : 1) * ((h >> 10 & 31) ? 2 ** ((h >> 10 & 31) - 15) * (1 + (h & 1023) / 1024) : 0);
	for (const v of [0, 1, -1, 0.5, 0.0123, -0.0004, 3.7, -88, 1e9]) assert.ok(Math.abs(back(half(v)) - Math.max(-65504, Math.min(65504, v))) <= Math.abs(v) * 1e-3, `${v} → ${back(half(v))}`);
});
test("版の印：目録は時刻・中身は焼いた時刻と大きさを URL に付ける", async () => {
	const seen = [], net = versioned(async u => { seen.push(u); });
	await net.fetch("https://a/b/index.json"); await net.fetch("https://a/b/face1.pmtiles");
	net.know({ made: "2026-12-28T06:00:31Z", faces: [0, { file: "face1.pmtiles", bytes: 7 }], parts: { files: [{ file: "parts/face1-5-15-12.pmtiles", bytes: 9 }] } });
	for (const f of ["face1", "parts/face1-5-15-12", "face0"]) await net.fetch(`https://a/b/${f}.pmtiles`);
	await net.fetch("https://huggingface.co/x/index.json"); assert.equal(seen.pop(), "https://huggingface.co/x/index.json");
	assert.match(seen[0], /index\.json\?t=\d+$/); assert.equal(seen[1], "https://a/b/face1.pmtiles");
	assert.deepEqual(seen.slice(2).map(u => u.split("?v=")[1]), [7, 9, 0].map(n => `2026-12-28T06%3A00%3A31Z-${n}`));
});
test("取り直し：途切れと 429・5xx は 1 度だけ。無い物（404）は取り直さない", async () => {
	const { again } = await import("../src/data.ts"), run = async l => { let n = 0; const r = await again(async () => { const s = l[n++]; if (!s) throw new Error("cut"); return new Response(null, { status: s }); }, 1).catch(() => null); return [n, r?.status]; };
	assert.deepEqual(await run([200]), [1, 200]); assert.deepEqual(await run([404]), [1, 404]); assert.deepEqual(await run([429, 200]), [2, 200]); assert.deepEqual(await run([0, 200]), [2, 200]); assert.deepEqual(await run([503, 503]), [2, 503]);
});

test("neighbouring ranges asked at the same time are one request", async () => {
	const { bunched } = await import("../src/data.ts"), file = Uint8Array.from({ length: 200000 }, (_, i) => i * 7), run = async (alive, list) => {
		const seen = [], net = bunched(async (u, o) => { const [, a, b] = /bytes=(\d+)-(\d+)/.exec(new Headers(o.headers).get("range")); seen.push(`${a}-${b}`); return alive(+a, +b) ? new Response(file.slice(+a, +b + 1), { status: 206 }) : new Response(null, { status: alive(0, 0) === null ? 403 : 404 }); });
		const got = await Promise.all(list.map(([a, b]) => net("https://x.example/a.pmtiles", { headers: { Range: `bytes=${a}-${b}` } }))); return { seen, got: await Promise.all(got.map(async r => r.ok ? [...new Uint8Array(await r.arrayBuffer())] : r.status)) };
	}, list = [[300, 399], [100, 299], [150000, 150009], [420, 430]], right = list.map(([a, b]) => [...file.slice(a, b + 1)]);
	const one = await run(() => true, list); assert.deepEqual(one.seen, ["100-430", "150000-150009"]); assert.deepEqual(one.got, right);
	const kept = await run((a, b) => list.some(l => l[0] === a && l[1] === b), list); assert.deepEqual(kept.got, right, "saved one by one: asked again one by one"); assert.equal(kept.seen.length, 5);
	const shut = await run(() => null, list); assert.deepEqual(shut.got, [403, 403, 403, 403]); assert.equal(shut.seen.length, 2, "refused: not asked again");
});
test("after a refusal, Hugging Face is left alone until the window ends", async () => {
	const { patient } = await import("../src/data.ts"), url = "https://huggingface.co/x"; let n = 0; const ask = (status, headers) => patient(async () => { n++; return new Response(null, { status, headers }); }, url).then(r => r.status);
	assert.equal(await ask(200), 200); assert.equal(await ask(429, { ratelimit: '"resolvers";r=0;t=1' }), 403); assert.equal(await ask(200), 403); assert.equal(n, 2, "nothing is sent while shut");
	assert.equal(await patient(async () => new Response(null, { status: 429 }), "https://r2.example/x").then(r => r.status), 429, "other hosts as before"); await new Promise(r => setTimeout(r, 1050)); assert.equal(await ask(200), 200); assert.equal(n, 3);
});
