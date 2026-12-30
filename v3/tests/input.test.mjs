// 離した後の滑り。
import test from "node:test";
import assert from "node:assert/strict";
import { Camera, hitAt, toScreen } from "../src/camera.ts";
import { Input, glideOf } from "../src/input.ts";

test("滑り：速さの 2 乗で伸び、上限で頭打ち・向きは速さの向き", () => {
	const pan = [0.3, 1400, 2500],
		a = glideOf(1000, pan),
		b = glideOf(-1000, pan),
		top = glideOf(1e6, pan);
	assert.ok(Math.abs(a.by - 60) < 1e-9 && Math.abs(a.ms - 400) < 1e-9, JSON.stringify(a));
	assert.equal(b.by, -a.by);
	assert.equal(b.ms, a.ms);
	assert.ok(Math.abs(glideOf(500, pan).by - 15) < 1e-9);
	assert.deepEqual(top, glideOf(1e5, pan));
	assert.deepEqual(glideOf(0, pan), { by: 0, ms: 0 });
});
test("寄り引きと回転：引いた地球でも、カーソルの下の地面が動かない", () => {
	globalThis.addEventListener ??= () => {};
	const el = { style: {}, tabIndex: 0, addEventListener() {} },
		p = { x: 640, y: 260 };
	for (const lat of [0, 36, -60, 88])
		for (const pitch of [0, 40])
			for (const zoom of [3.5, 5, 8, 14])
				for (const d of [0.05, -0.05]) {
					const cam = new Camera({ lon: 139, lat, zoom, pitch, bearing: 0 });
					cam.w = 1000;
					cam.h = 700;
					const input = new Input({ cam, el, start() {}, moved() {}, fly() {} }),
						under = hitAt(cam.eye(), p.x, p.y);
					if (!under) continue;
					const off = () => {
						const s = toScreen(cam.eye(), under);
						return s ? Math.hypot(s[0] - p.x, s[1] - p.y) : Infinity;
					};
					for (let i = 0; i < 10; i++) input.zoomBy(d, p);
					assert.ok(Math.abs(cam.view.zoom - zoom - d * 10) < 1e-9);
					assert.ok(off() < 1, `${lat}/${pitch}/${zoom}: off by ${off().toFixed(1)} px`);
					input.around(p, () => input.turn(20, 0));
					assert.ok(off() < 1, `turn at ${lat}/${pitch}/${zoom}: off by ${off().toFixed(1)} px`);
					if (Math.abs(lat) < 50 && zoom > 5) assert.ok(Math.abs(cam.view.bearing - 20) < 1e-6, "north stays up");
				}
});

/** el に届く知らせを手で送る */
function hand() {
	globalThis.addEventListener ??= () => {};
	globalThis.Element ??= class {};
	const on = {},
		taps = [],
		el = {
			style: {},
			tabIndex: 0,
			addEventListener(t, f) {
				on[t] = f;
			},
			setPointerCapture() {},
			getBoundingClientRect: () => ({ left: 0, top: 0 }),
		};
	const cam = new Camera({ lon: 139, lat: 36, zoom: 14, pitch: 0, bearing: 0 });
	cam.w = 1000;
	cam.h = 700;
	const input = new Input({
		cam,
		el,
		start() {},
		moved() {},
		fly() {},
		tap(x, y) {
			taps.push([x, y]);
			return false;
		},
	});
	const send = (type, x, y, buttons, more) =>
		on[type]({ type, clientX: x, clientY: y, buttons, button: 0, pointerId: 1, pointerType: "mouse", target: el, ...more });
	return { cam, input, taps, send, lon: () => cam.view.lon };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test("離した知らせが届かなくても、押していないマウスで地図は動かない", async () => {
	const { input, send, lon } = hand();
	send("pointerdown", 500, 350, 1);
	send("pointermove", 450, 350, 1);
	await wait(10);
	send("pointermove", 400, 350, 1);
	const at = lon();
	assert.ok(at > 139, "a pressed mouse drags the map");
	await wait(170);
	send("pointermove", 200, 350, 0);
	send("pointermove", 100, 350, 0);
	assert.equal(lon(), at);
	assert.equal(input.active, false, "nothing is held and nothing glides");
	send("pointerdown", 500, 350, 1);
	send("pointermove", 450, 350, 1);
	assert.ok(lon() > at, "the next drag works");
});
test("離した後の滑り：払えば滑る・取り消しと捕捉の喪失では滑らない", async () => {
	for (const [type, glides] of [
		["pointerup", true],
		["pointercancel", false],
		["lostpointercapture", false],
	]) {
		const { input, send } = hand();
		send("pointerdown", 500, 350, 1);
		send("pointermove", 450, 350, 1);
		await wait(10);
		send("pointermove", 400, 350, 1);
		send(type, 400, 350, 0);
		assert.equal(input.active, glides, type);
	}
});
test("軽く押しただけなら、手が少し震えても地図は滑らない", async () => {
	const { input, taps, send } = hand();
	send("pointerdown", 500, 350, 1);
	send("pointermove", 498, 350, 1);
	await wait(3);
	send("pointermove", 496, 350, 1);
	send("pointerup", 496, 350, 0);
	assert.equal(taps.length, 1);
	assert.equal(input.active, false);
});
test("離した後の滑り：手を止めてから離すと、払った時よりずっと小さい", async () => {
	const slid = async (hold) => {
		const { input, send, lon } = hand();
		send("pointerdown", 500, 350, 1);
		for (let x = 480; x >= 400; x -= 20) {
			await wait(10);
			send("pointermove", x, 350, 1);
		}
		await wait(hold);
		const at = lon();
		send("pointerup", 400, 350, 0);
		for (let i = 0; i < 200; i++) input.tick(16);
		return lon() - at;
	};
	const flick = await slid(0),
		held = await slid(90);
	assert.ok(flick > 0 && held < flick * 0.4, `${held} after a stop, ${flick} after a flick`);
});
test("払って離した時は、離した知らせより先に押していない動きが届いても滑る", async () => {
	const { input, send } = hand();
	send("pointerdown", 500, 350, 1);
	for (let x = 480; x >= 400; x -= 20) {
		await wait(8);
		send("pointermove", x, 350, 1);
	}
	send("pointermove", 398, 350, 0);
	send("pointerup", 398, 350, 0);
	assert.equal(input.active, true);
});
