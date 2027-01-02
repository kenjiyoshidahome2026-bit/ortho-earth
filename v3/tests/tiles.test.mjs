// タイルの選び方と頼む順（worker と GPU は偽物）。
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest, nestToLonLat } from "equaltiles";
import { Camera, metersPerPixel, toScreen } from "../src/camera.ts";
import { ecef, len, sub, tilePoint } from "../src/math.ts";
import { FAR, GREENS, TALL, riseFrom, standing } from "../src/style.ts";
import { Tiles, lastZoom } from "../src/tiles.ts";

class FakeWorker {
	static asked = [];
	static hold = false;
	postMessage(m) {
		FakeWorker.asked.push(m);
		if (FakeWorker.hold) return;
		const v = { vertices: new ArrayBuffer(8), picture: null, heights: new Float32Array(65 * 65).fill(100), min: 100, max: 100 };
		queueMicrotask(() => this.onmessage({ data: { id: m.id, ok: true, value: m.job === "ground" ? v : [] } }));
	}
	terminate() {}
}
globalThis.Worker = FakeWorker;
const made = [];
afterEach(() => made.splice(0).forEach((t) => t.destroy())); // 見回りの時計を止める
const make = (o = {}) => {
	FakeWorker.asked = [];
	FakeWorker.hold = false;
	let dead = 0;
	const drawable = (c) => ({
		center: c,
		bytes: 1e6,
		destroy() {
			dead++;
		},
	});
	const t = new Tiles({
		gpu: { addGround: drawable, addBuildings: drawable },
		dpr: 1,
		workers: 2,
		budget: 1e9,
		maxOrder: 18,
		changed() {},
		failed(w) {
			throw new Error(w);
		},
		...o,
	});
	made.push(t);
	return Object.assign(t, { dead: () => dead });
};
const cam = (v) => {
	const c = new Camera({ lon: 139.7, lat: 35.7, zoom: 14, pitch: 0, bearing: 0, ...v });
	c.w = 1000;
	c.h = 700;
	return c;
};
const settle = async (t, c) => {
	for (let i = 0; i < 400; i++) {
		const p = t.pick(c.eye(), c.view.zoom, c.eye().alt);
		t.pump();
		if (!p.missing && !t.stats.loading) return p;
		await new Promise((r) => setTimeout(r));
	}
	throw new Error("never settled");
};
/** 重なりも隙間も無い＝どの点も、ちょうど 1 枚に覆われる */
const cover = (tiles, lon, lat) => tiles.filter((t) => lonLatToNest(lon, lat, t.order) === t.npix).length;

test("画面を重なりなく覆う（真上・傾き・極・日付変更線・地球全体）", async () => {
	for (const v of [{}, { pitch: 65, bearing: 40 }, { lat: 89.99, zoom: 9 }, { lon: 180, lat: 0, zoom: 10 }, { zoom: 2 }]) {
		const t = make(),
			c = cam(v),
			p = await settle(t, c);
		assert.equal(cover(p.ground, c.view.lon, c.view.lat), 1);
		assert.ok(p.ground.length < 160, `${p.ground.length} tiles`);
		const keys = new Set(p.ground.map((g) => g.order + "/" + g.npix));
		assert.equal(keys.size, p.ground.length);
		for (const g of p.ground)
			for (let a = g.parent; a; a = a.parent) assert.ok(!keys.has(a.order + "/" + a.npix), "a tile and its ancestor are both drawn");
	}
});
test("引いた所では、画面の全部が 1 つの段で揃い、裏側のタイルは選ばない", async () => {
	for (const v of [{ zoom: 4.13, pitch: 13, lat: 38.95, lon: -121.5 }, { zoom: 5.1 }, { zoom: 5.5, pitch: 60 }]) {
		const t = make(),
			c = cam(v),
			p = await settle(t, c);
		assert.equal(new Set(p.ground.map((g) => g.order)).size, 1, `one level at zoom ${v.zoom}`);
		const a = ecef(c.view.lon, c.view.lat);
		for (const g of p.ground)
			assert.ok(a[0] * g.center[0] + a[1] * g.center[1] + a[2] * g.center[2] > -0.3 * 6.37e6 ** 2, "not on the far side");
	}
});
test("細かいタイルが揃うまでは粗いタイルが埋める", async () => {
	const t = make(),
		c = cam({ zoom: 8 });
	await settle(t, c);
	FakeWorker.hold = true;
	c.view = { ...c.view, zoom: 12 };
	const p = t.pick(c.eye(), 12, c.eye().alt);
	assert.ok(p.missing > 0);
	assert.equal(cover([...p.ground, ...p.backs], c.view.lon, c.view.lat), 1);
});
test("引いた時：在る細かいタイルは残し、足りない所の下にだけ粗い祖先を敷く", async () => {
	const t = make(),
		c = cam({ zoom: 12 }),
		before = await settle(t, c);
	const keys = new Set(before.ground.map((g) => g.order + "/" + g.npix));
	for (const g of before.ground) for (let a = g.parent; a && a.order > 5; a = a.parent) a.mesh = null;
	FakeWorker.hold = true;
	c.view = { ...c.view, zoom: 13.6 - 3 };
	const p = t.pick(c.eye(), c.view.zoom, c.eye().alt),
		kept = p.ground.filter((g) => keys.has(g.order + "/" + g.npix));
	assert.ok(p.missing > 0 && kept.length > before.ground.length / 2, `${kept.length} of ${before.ground.length} kept`);
	assert.equal(cover(p.ground, c.view.lon, c.view.lat), 1);
	assert.ok(p.backs.length > 0);
});
test("止まっている間に、1〜2 段引いた分を頼んでおく", async () => {
	const t = make(),
		c = cam({ zoom: 12 }),
		p = await settle(t, c);
	for (let i = 0; i < 50; i++) {
		t.pick(c.eye(), 12, c.eye().alt);
		t.pump();
		await new Promise((r) => setTimeout(r));
	}
	for (const g of p.ground) if (g.order > 1) assert.ok(g.parent.mesh && g.parent.parent.mesh);
});
test("画面の中心から頼む・飛ぶ間は行き先を先に頼み、途中の細かいタイルは頼まない", async () => {
	const t = make(),
		c = cam({ zoom: 6 });
	await settle(t, c);
	FakeWorker.hold = true;
	FakeWorker.asked = [];
	const there = cam({ lon: -0.1, lat: 51.5, zoom: 13 }),
		mid = cam({ lon: 80, lat: 60, zoom: 9 });
	t.aim(there.eye(), 13);
	t.pick(mid.eye(), 9, mid.eye().alt);
	t.pump();
	const asked = FakeWorker.asked.filter((m) => m.job === "ground").map((m) => m.q);
	assert.ok(asked.length > 0);
	let ahead = 0;
	for (const q of asked) {
		const [lon, lat] = nestToLonLat(q.order, q.npix);
		if (q.order > 5 && Math.hypot(lon + 0.1, lat - 51.5) < 3) ahead++;
		else assert.ok(q.order < 8, `asked for ${q.order}/${q.npix} on the way`);
	}
	assert.ok(ahead > 0);
});
test("1 度に渡す頼みは worker 1 本に 4 つまで・同じ物を 2 度頼まない", () => {
	const t = make(),
		c = cam();
	FakeWorker.hold = true;
	for (let i = 0; i < 5; i++) {
		t.pick(c.eye(), 14, c.eye().alt);
		t.pump();
	}
	assert.ok(FakeWorker.asked.length <= 8);
	assert.equal(new Set(FakeWorker.asked.map((m) => m.job + m.q.order + "/" + m.q.npix)).size, FakeWorker.asked.length);
});
test("最後の 1 枚が着地したコマの後に、もう 1 コマ描く", async () => {
	let asked = false;
	const t = make({
			changed() {
				asked = true;
			},
		}),
		c = cam();
	for (let i = 0; i < 400; i++) {
		asked = false;
		const p = t.pick(c.eye(), 14, c.eye().alt);
		t.pump();
		if (!p.missing) return;
		await new Promise((r) => setTimeout(r));
		assert.ok(asked || t.stats.loading, "stopped with tiles still missing from the picture");
	}
	assert.fail("never settled");
});
test("着いた物をもう 1 度頼まない", async () => {
	const t = make();
	await settle(t, cam());
	assert.equal(new Set(FakeWorker.asked.map((m) => m.job + m.q.order + "/" + m.q.npix)).size, FakeWorker.asked.length);
});
test("予算を超えたら古い物から捨てる・見えている物と基底の 12 枚は残す", async () => {
	const t = make({ budget: 60e6 });
	for (const lon of [139.7, 100, 60, 20, -20]) {
		const c = cam({ lon }),
			p = await settle(t, c);
		assert.ok(p.ground.every((g) => g.mesh));
	}
	assert.ok(t.dead() > 0);
	assert.ok(t.stats.megabytes <= 80, `${t.stats.megabytes} MB`);
	assert.ok(t.roots.filter((r) => r.mesh).length > 0);
});
test("外れて 1 分経ったタイルと名前を手放し、見えている物は残す・戻れば読み直す", async (c) => {
	let now = 1e6;
	c.mock.method(performance, "now", () => now);
	const t = make(); // 予算では捨てない
	t.placeOrders = [0, 4, 8];
	/** 時計の見回りと同じに、10 秒ごとに見る */
	const pass = async (seconds) => {
		for (let i = 0; i < seconds; i += 10) {
			now += 10000;
			await t.ease();
		}
	};
	const held = () => {
		let n = 0,
			names = 0;
		const walk = (x) => {
			n++;
			if (x.places) names++;
			x.kids?.forEach(walk);
		};
		t.roots.forEach(walk);
		return { n, names };
	};
	const a = cam(),
		first = await settle(t, a);
	await pass(600); // 止まったまま 10 分：見えている物は捨てない
	assert.ok(first.ground.every((g) => g.mesh));
	const b = cam({ lon: 20 }),
		p = await settle(t, b),
		full = held();
	t.o.budget = 1e6;
	await pass(30);
	assert.ok(
		first.ground.every((g) => g.mesh),
		"10 分止まっていた後でも、外れて 30 秒では捨てない",
	);
	await pass(50);
	assert.ok(first.ground.every((g) => !g.mesh));
	assert.ok(p.ground.every((g) => g.mesh));
	assert.ok(held().n < full.n && held().names < full.names);
	t.o.budget = 1e9;
	const again = await settle(t, a);
	assert.ok(again.ground.every((g) => g.mesh) && again.places.every((g) => g.places));
	// 地図を描かなくなれば、最後に見えていた物も
	t.o.budget = 1e6;
	t.off = true;
	await pass(70);
	assert.ok(again.ground.every((g) => !g.mesh));
});
test("地面の高さを格子から読む", async () => {
	const t = make();
	assert.equal(t.heightAt(139.7, 35.7), null);
	await settle(t, cam());
	assert.ok(Math.abs(t.heightAt(139.7, 35.7) - 100) < 1e-3);
});
test("緑の無い粗いタイルが画面に出るのは、緑がほとんど無い zoom まで", async () => {
	let most = 0;
	for (const zoom of [8, 8.8, 9.3, 9.8, 10.5, 11.5])
		for (const pitch of [0, 40, 60, 75]) {
			const t = make(),
				c = cam({ zoom, pitch }),
				eye = c.eye(),
				p = await settle(t, c);
			// 画面に見えている、粗いタイルの上の点の zoom
			for (const g of p.ground)
				if (g.order < GREENS.order)
					for (let i = 0, at = tilePoint(g.order, g.npix); i <= 400; i++) {
						const q = ecef(...at((i % 20) / 20, Math.floor(i / 20) / 20), 100),
							s = toScreen(eye, q);
						if (s && s[0] >= 0 && s[0] <= c.w && s[1] >= 0 && s[1] <= c.h)
							most = Math.max(most, Math.log2((metersPerPixel(0) * eye.focal) / len(sub(q, eye.pos))));
					}
		}
	const x = (most - lastZoom(GREENS.order - 1, 1)) / GREENS.fade;
	assert.ok(most > 8);
	assert.ok(x < 0.15, `a tile without green reaches zoom ${most.toFixed(2)} (${(x * 100).toFixed()}% into the fade)`);
});
test("衛星の絵を読み損ねたタイル：地面は出したまま、間を空けて頼み直す", async () => {
	const t = make(),
		c = cam({ zoom: 5 }),
		p = await settle(t, c),
		g = p.ground[0],
		ask = () => {
			FakeWorker.asked = [];
			t.pick(c.eye(), 5, c.eye().alt);
			t.pump();
			return FakeWorker.asked.filter((m) => m.job === "ground" && m.q.order === g.order && m.q.npix === g.npix).length;
		};
	assert.equal(ask(), 0);
	const old = g.mesh;
	g.lost = 1;
	g.retry = performance.now() + 1e4;
	assert.equal(ask(), 0, "not yet");
	g.retry = 0;
	assert.equal(ask(), 1);
	await new Promise((r) => setTimeout(r, 5));
	ask();
	assert.ok(g.mesh && g.mesh !== old);
	assert.equal(g.lost, 0);
	assert.equal(ask(), 0);
});
test("建物の束の目録は、建物が要る所の 1 段手前で初めて頼む。要る所で待つ間は「揃っていない」と数える", async () => {
	let close = 0;
	const t = make({
			close: () => {
				close++;
			},
		}),
		order = 12;
	t.unread = true;
	await settle(t, cam({ zoom: 13.9 }));
	assert.equal(close, 0);
	const near = await settle(t, cam({ zoom: 14.1 }));
	assert.ok(close > 0);
	assert.equal(near.missing, 0);
	const c = cam({ zoom: 15.2 }),
		pick = () => t.pick(c.eye(), c.view.zoom, c.eye().alt);
	for (let i = 0; i < 100; i++) {
		pick();
		t.pump();
		await new Promise((r) => setTimeout(r));
	}
	assert.equal(pick().missing, 1);
	assert.ok(!FakeWorker.asked.some((m) => m.job === "buildings"));
	t.unread = false;
	t.buildingOrder = order;
	await settle(t, c);
	assert.ok(FakeWorker.asked.some((m) => m.job === "buildings"));
});
test("遠いタイルの建物は軽い束から頼み、近づいたら、箱を見せたまま細かい形を頼み直す", async () => {
	const real = FakeWorker.prototype.postMessage;
	FakeWorker.prototype.postMessage = function (m) {
		if (m.job !== "buildings") return real.call(this, m);
		FakeWorker.asked.push(m);
		if (!FakeWorker.hold) queueMicrotask(() => this.onmessage({ data: { id: m.id, ok: true, value: { make: m.q.make } } }));
	};
	try {
		const t = make();
		t.buildingOrder = 12;
		const c = cam({ zoom: 16.2, pitch: 70 }),
			far = await settle(t, c),
			asks = FakeWorker.asked.filter((m) => m.job === "buildings");
		assert.ok(asks.some((m) => m.q.make & FAR) && asks.some((m) => !m.q.make));
		const one = far.buildings.find((q) => q.make & FAR),
			box = one.buildings;
		box.born = 7;
		assert.ok(far.buildings.every((q) => q.make === q.allow));
		const [lon, lat] = nestToLonLat(12, one.npix),
			near = cam({ zoom: 16.2, lon, lat });
		FakeWorker.hold = true;
		FakeWorker.asked = [];
		for (let i = 0; i < 20; i++) {
			t.pick(near.eye(), 16.2, near.eye().alt);
			t.pump();
			await new Promise((r) => setTimeout(r));
		}
		assert.equal(one.buildings, box, "箱は見せたまま");
		FakeWorker.hold = false;
		const t2 = make();
		t2.buildingOrder = 12;
		await settle(t2, c);
		await settle(t2, near);
		const two = t2.pick(near.eye(), 16.2, near.eye().alt).buildings.find((q) => q.npix === one.npix);
		assert.ok(two && !two.make);
		assert.equal(FakeWorker.asked.filter((m) => m.job === "buildings" && m.q.npix === one.npix).length, 2);
		// z16 より引くと高い棟だけ（TALL）、寄ると全部を頼み直す。低スペックモードは z16 まで頼まない
		const t3 = make(),
			wide = cam({ zoom: 15.2 });
		t3.buildingOrder = 12;
		t3.lite = true;
		assert.equal((await settle(t3, wide)).buildings.length, 0);
		t3.lite = false;
		assert.ok((await settle(t3, wide)).buildings.every((q) => q.make & TALL));
		const all = (await settle(t3, cam({ zoom: 16.2 }))).buildings;
		assert.ok(all.length && all.every((q) => !(q.make & TALL)));
	} finally {
		FakeWorker.prototype.postMessage = real;
	}
});

test("建物の立つ区間：z15 で 150 m、z16 で 50 m、z16.6 で全部。低スペックモードは z16 から", () => {
	const round = (z, lite) => Math.round(standing(z, lite));
	assert.deepEqual(
		[15, 16, 16.6, 17].map((z) => round(z, false)),
		[-150, 50, 0, 0],
	);
	assert.ok(standing(16.55, false) < 5, "5 m の家は z16.55 で立っている"); // 実測の高さで入っている街が、引いた時に平らにならない
	assert.deepEqual(
		[16, 16.5, 17].map((z) => round(z, true)),
		[150, 38, 0],
	);
	assert.deepEqual([riseFrom(false), riseFrom(true)], [15, 16]);
});
