// 宇宙：天体の位置と向き・星を替えた時の座標・URL・飛び方・月の地名
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
const vite = await createServer({
	root: new URL("..", import.meta.url).pathname,
	server: { middlewareMode: true },
	appType: "custom",
	logLevel: "error",
});
after(() => vite.close());
const load = (p) => vite.ssrLoadModule("/src/" + p),
	math = await load("math.ts"),
	{ byId, EARTH, ALL } = await load("bodies.ts"),
	{ Space, readStars, DOT_STRIDE } = await load("space.ts"),
	cam = await load("camera.ts");
const T = Date.UTC(2026, 11, 28, 3),
	sun = (home, t) => {
		const s = new Space();
		s.place(home, t);
		return s;
	};
const under = (body, dir) => {
	math.useBody(byId.get(body));
	const p = math.toLonLat(math.unit(dir).map((v) => v * math.A));
	math.useBody(EARTH);
	return p;
};

test("太陽の真下：冬至の頃は南回帰線の近く・正午の経度", () => {
	const [lon, lat] = under("earth", sun("earth", T).find("sun").at); // 03:00 UTC＝東経 135° の正午の少し後（均時差 −1 分ほど）
	assert.ok(Math.abs(lat + 23.3) < 0.2, `lat ${lat}`);
	assert.ok(Math.abs(lon - 135) < 1.5, `lon ${lon}`);
});
test("月：距離・地球から見える面の中心が経緯度 0 の近く（秤動の分だけずれる）", () => {
	const d = math.len(sun("earth", T).find("moon").at) / 1000;
	assert.ok(d > 356000 && d < 407000, `${d} km`);
	for (let k = 0; k < 6; k++) {
		const [lon, lat] = under("moon", sun("moon", T + k * 5 * 864e5).find("earth").at);
		assert.ok(Math.abs(lon) < 8.5 && Math.abs(lat) < 7.2, `${lon}, ${lat}`);
	}
});
test("日食：2027-08-02 10:07 UTC、太陽と月が地球から同じ向き", () => {
	const s = sun("earth", Date.UTC(2027, 7, 2, 10, 7)),
		a = Math.acos(math.dot(math.unit(s.find("sun").at), math.unit(s.find("moon").at))) * math.R2D;
	assert.ok(a < 0.6, `${a}° apart`);
});
test("どの天体の軸も直交し、右手系", () => {
	for (const p of sun("earth", T).all) {
		const [x, y, z] = p.axes;
		assert.ok(
			Math.abs(math.dot(x, y)) < 1e-9 && Math.abs(math.dot(x, z)) < 1e-9 && math.dot(math.cross(x, y), z) > 0.999999,
			p.body.id,
		);
	}
});
test("星を替えると、座標がその星の大きさになり、地球へ戻せる", () => {
	const at = [137.5, 35.2, 1200],
		home = math.ecef(...at);
	for (const b of ALL) {
		math.useBody(b);
		const p = math.toLonLat(math.ecef(...at));
		at.forEach((v, i) => assert.ok(Math.abs(p[i] - v) < 1e-3, `${b.id}: ${p}`));
	}
	math.useBody(EARTH);
	assert.deepEqual(math.ecef(...at), home);
});
test("URL：星と日時が往復で残る・地球は今までどおり", () => {
	const v = { lon: 5.5, lat: -3.25, zoom: 6, pitch: 60, bearing: 20 },
		h = cam.buildHash(v, "moon", T),
		r = cam.parseHash(h);
	assert.equal(r.body, "moon", h);
	assert.equal(r.time, T);
	assert.ok(Math.abs(r.lon - v.lon) < 1e-3 && Math.abs(r.zoom - v.zoom) < 0.01, h);
	const e = cam.parseHash(cam.buildHash(v, "earth"));
	assert.ok(!e.body || e.body === "earth");
	assert.equal(e.time, undefined);
});
test("恒星の表：シリウスがいちばん大きい・全部の向きの長さが 1", () => {
	const f = readFileSync(new URL("../public/sky/stars.bin", import.meta.url)),
		dv = new DataView(readStars(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength))),
		n = dv.byteLength / DOT_STRIDE;
	assert.ok(n > 15000);
	let best = 0,
		size = 0;
	for (let i = 0; i < n; i++) {
		const o = i * DOT_STRIDE,
			l = Math.hypot(...[0, 4, 8].map((k) => dv.getFloat32(o + k, true)));
		assert.ok(Math.abs(l - 1) < 1e-5);
		const s = dv.getFloat32(o + 12, true);
		if (s > size) {
			size = s;
			best = i;
		}
	}
	const d = [0, 4, 8].map((k) => dv.getFloat32(best * DOT_STRIDE + k, true)),
		lat = Math.asin(d[2]) * math.R2D,
		lon = Math.atan2(d[1], d[0]) * math.R2D;
	assert.ok(Math.abs(lat + 39.6) < 0.2 && Math.abs(lon - 104.1) < 0.2, `${lon}, ${lat}`); // シリウスの黄道の座標
});
test("標高：束より寄った時、隣のタイルとの境に段差が無く、傾きが折れない", async () => {
	const { Heights } = await load("data.ts"),
		W = 32,
		mk = (X) => ({
			W,
			h: Float32Array.from({ length: W * W }, (_, i) =>
				Math.round(50 * Math.sin((X * W + (i % W)) / 5) * Math.cos(((i / W) | 0) / 7)),
			),
		}),
		A = mk(0),
		B = mk(1);
	const z = (x, y) => {
		let p = 0;
		for (let j = 0; j < 3; j++) p += (((x >> j) & 1) + 2 * ((y >> j) & 1)) * 4 ** j;
		return p;
	};
	const a = new Heights(A, 3, z(7, 2), new Map([["1,0", B]])),
		b = new Heights(B, 3, z(0, 2), new Map([["-1,0", A]])),
		e = 1 / 64;
	for (let v = 0; v <= 1; v += 0.1) assert.ok(Math.abs(a.at(1, v) - b.at(0, v)) < 1e-6);
	for (let u = e; u < 1 - e; u += e) assert.ok(Math.abs(a.at(u + e, 0.4) - 2 * a.at(u, 0.4) + a.at(u - e, 0.4)) / e < 0.5);
});
test("月の軌道：輪の内側に居る間は出さず、外へ出たら出す。線はいつも月を通る", () => {
	const s = new Space(),
		eye = (zoom) => {
			const c = new cam.Camera({ lon: 54, lat: -3, zoom, pitch: 0, bearing: 0 });
			c.w = 1600;
			c.h = 1000;
			return c.eye();
		},
		moon = (zoom, t) => {
			s.place("earth", t);
			return s.view(eye(zoom), EARTH, 1, false, 1, true).orbits.find((o) => o.line.id === "moon");
		};
	assert.equal(moon(1.05, T), undefined);
	assert.equal(moon(0.4, T), undefined);
	for (const t of [T, T + 50 * 6e4, T + 3 * 36e5]) {
		// 時計が進んでも、線が月から離れない
		const o = moon(-2.5, t);
		assert.ok(o, "visible from outside");
		let near = Infinity;
		for (let i = 0, p = o.line.points; i + 5 < p.length; i += 3) {
			const a = [p[i], p[i + 1], p[i + 2]],
				d = [p[i + 3] - a[0], p[i + 4] - a[1], p[i + 5] - a[2]],
				k = Math.max(0, Math.min(1, -math.dot(a, d) / math.dot(d, d)));
			near = Math.min(near, math.len(math.along(a, d, k)));
		}
		const e = math.len(math.sub(o.at, s.find("moon").at));
		assert.ok(near + e < 1e5, `${near / 1000} km off`);
	}
});
test("軌道の線：どの天体でも、いつの日付でも輪は閉じ、継ぎ目でも折れず、その天体を通る", () => {
	for (let day = 0; day < 400; day += 10) {
		const s = new Space();
		s.place("earth", T + day * 864e5);
		for (const { id } of ALL) {
			if (id === "sun") continue;
			const p = s.line(id).points,
				pts = Array.from({ length: p.length / 3 }, (_, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]),
				size = Math.max(...pts.map(math.len)),
				steps = pts.slice(1).map((q, i) => math.sub(q, pts[i])),
				dirs = steps.filter((v) => math.len(v) > size * 1e-7).map(math.unit);
			assert.ok(math.len(math.sub(pts.at(-1), pts[0])) < size * 1e-6, `${id}, day ${day}: open`);
			assert.ok(Math.min(...pts.map(math.len)) < size * 1e-6, `${id}, day ${day}: not through the body`);
			assert.ok(Math.max(...steps.map(math.len)) < size * 0.02, `${id}, day ${day}: a gap`);
			dirs.forEach((d, i) => assert.ok(math.dot(d, dirs[(i + 1) % dirs.length]) > Math.cos(0.04), `${id}, day ${day}: bent at ${i}`));
		}
	}
});
test("星座線：端はどれも恒星の上に在る・88 の名前が日本語で付く", async () => {
	const { Figures } = await load("space.ts"),
		json = JSON.parse(readFileSync(new URL("../public/sky/figures.json", import.meta.url), "utf8")),
		f = readFileSync(new URL("../public/sky/stars.bin", import.meta.url)),
		dv = new DataView(readStars(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength))),
		n = dv.byteLength / DOT_STRIDE;
	assert.equal(Object.keys(json.names.ja).length, 88);
	assert.equal(json.names.ja.Ori, "オリオン座");
	const s = new Figures(json, "ja").segments;
	let off = 0;
	for (let i = 0; i < s.length; i += 3) {
		let best = -1;
		for (let k = 0; k < n && best < 0.999999; k++) {
			const o = k * DOT_STRIDE;
			best = Math.max(
				best,
				s[i] * dv.getFloat32(o, true) + s[i + 1] * dv.getFloat32(o + 4, true) + s[i + 2] * dv.getFloat32(o + 8, true),
			);
		}
		if (best < 0.99999) off++;
	} // 0.26 度
	assert.ok(off / (s.length / 3) < 0.02, `${off} of ${s.length / 3} ends have no star`);
});
test("メシエ天体：110 個・v2 と同じ名前・正しい所に在る", async () => {
	const { Figures } = await load("space.ts"),
		{ eqToEcl } = await load("ephem.ts"),
		math = await load("math.ts"),
		{ messier } = new Figures(JSON.parse(readFileSync(new URL("../public/sky/figures.json", import.meta.url), "utf8")), "ja");
	assert.equal(new Set(messier.map((m) => m.text.split(" ")[0])).size, 110);
	const near = (text, kind, ra, dec) => {
		const m = messier.find((m) => m.text === text);
		assert.equal(m?.kind, kind, text);
		assert.ok(math.dot(m.dir, eqToEcl(ra, dec)) > Math.cos((0.2 * Math.PI) / 180), text);
	};
	near("M31 アンドロメダ銀河", "galaxy", 10.685, 41.269);
	near("M45 プレアデス星団", "open", 56.75, 24.12);
	near("M13 ヘルクレス座球状星団", "globular", 250.42, 36.46);
	near("M42 オリオン大星雲", "nebula", 83.82, -5.39);
});
test("準惑星：2026-12-29 の空での場所と距離が、JPL の要素から作った暦（TheSkyLive）と合う", async () => {
	const { helioAt } = await load("space.ts"),
		{ eqToEcl } = await load("ephem.ts");
	const t = Date.UTC(2026, 11, 29),
		e = helioAt("earth", t),
		AU = 149597870700,
		years = 26.99;
	for (const [id, h, d, au] of [
		["ceres", [7, 29, 25], [28, 51, 14], 1.648],
		["haumea", [14, 48, 16], [13, 11, 5], 50.127],
		["makemake", [13, 33, 24], [19, 29, 16], 52.826],
		["eris", [1, 47, 18], [-0, -3, -13], 95.14],
	]) {
		const p = helioAt(id, t),
			v = p.map((x, i) => x - e[i]),
			len = Math.hypot(...v);
		let ra = (h[0] + h[1] / 60 + h[2] / 3600) * 15,
			dec = d[0] + d[1] / 60 + d[2] / 3600;
		const r = Math.PI / 180;
		const ra0 = ra - (((3.075 + 1.3362 * Math.sin(ra * r) * Math.tan(dec * r)) * 15) / 3600) * years;
		dec -= (20.043 / 3600) * Math.cos(ra * r) * years; // その日の分点 → J2000
		const s = eqToEcl(ra0, dec),
			off =
				Math.acos(
					Math.min(
						1,
						s.reduce((a, x, i) => a + (x * v[i]) / len, 0),
					),
				) / r;
		assert.ok(off < (id === "ceres" ? 0.3 : 0.03), `${id}: ${off} deg off`);
		assert.ok(Math.abs(len / AU / au - 1) < (id === "ceres" ? 0.006 : 0.0005), `${id}: ${len / AU} AU`);
	}
});
test("zoom はどの星でも地球の目盛り：同じ z なら 1 px は同じ m・寄れる深さは星の大きさに合わせる", () => {
	try {
		for (const id of ["earth", "moon", "mars", "jupiter", "ceres", "sun"]) {
			const b = byId.get(id);
			math.useBody(b);
			const c = new cam.Camera({ lon: 20, lat: 0, zoom: 0, pitch: 0, bearing: 0 });
			c.w = 1000;
			c.h = 700;
			c.maxZoom = b.maxZoom;
			c.view = c.fix({ ...c.view, zoom: b.maxZoom });
			const p = cam.hitAt(c.eye(), 500, 350),
				q = cam.hitAt(c.eye(), 501, 350),
				m = (2 * Math.PI * 6378137) / 256 / 2 ** b.maxZoom;
			assert.ok(Math.abs(Math.hypot(...p.map((v, i) => v - q[i])) / m - 1) < 0.01, id);
			assert.ok(Math.abs(c.radius - b.a / m) < 1e-6 * c.radius, id);
		}
		assert.ok(byId.get("moon").maxZoom > 17.8 && byId.get("jupiter").maxZoom < 0.6);
	} finally {
		math.useBody(byId.get("earth"));
	}
});
