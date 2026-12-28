// 離した後の滑り。
import test from "node:test";
import assert from "node:assert/strict";
import { Camera, hitAt, toScreen } from "../src/camera.ts";
import { Input, glideOf } from "../src/input.ts";

test("滑り：速さの 2 乗で伸び、上限で頭打ち・向きは速さの向き", () => {
	const pan = [0.3, 1400, 2500], a = glideOf(1000, pan), b = glideOf(-1000, pan), top = glideOf(1e6, pan);
	assert.ok(Math.abs(a.by - 60) < 1e-9 && Math.abs(a.ms - 400) < 1e-9, JSON.stringify(a)); assert.equal(b.by, -a.by); assert.equal(b.ms, a.ms);
	assert.ok(Math.abs(glideOf(500, pan).by - 15) < 1e-9); assert.deepEqual(top, glideOf(1e5, pan)); assert.deepEqual(glideOf(0, pan), { by: 0, ms: 0 });
});
test("寄り引きと回転：引いた地球でも、カーソルの下の地面が動かない", () => {
	globalThis.addEventListener ??= () => {};
	const el = { style: {}, tabIndex: 0, addEventListener() {} }, p = { x: 640, y: 260 };
	for (const lat of [0, 36, -60, 88]) for (const pitch of [0, 40]) for (const zoom of [3.5, 5, 8, 14]) for (const d of [0.05, -0.05]) {
		const cam = new Camera({ lon: 139, lat, zoom, pitch, bearing: 0 }); cam.w = 1000; cam.h = 700;
		const input = new Input({ cam, el, start() {}, moved() {}, fly() {} }), under = hitAt(cam.eye(), p.x, p.y); if (!under) continue;
		const off = () => { const s = toScreen(cam.eye(), under); return s ? Math.hypot(s[0] - p.x, s[1] - p.y) : Infinity; };
		for (let i = 0; i < 10; i++) input.zoomBy(d, p); assert.ok(Math.abs(cam.view.zoom - zoom - d * 10) < 1e-9); assert.ok(off() < 1, `${lat}/${pitch}/${zoom}: off by ${off().toFixed(1)} px`);
		input.around(p, () => input.turn(20, 0)); assert.ok(off() < 1, `turn at ${lat}/${pitch}/${zoom}: off by ${off().toFixed(1)} px`);
		if (Math.abs(lat) < 50 && zoom > 5) assert.ok(Math.abs(cam.view.bearing - 20) < 1e-6, "north stays up");
	}
});
