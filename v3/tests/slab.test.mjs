// 断面図の経路で切る塊の形（kit/slab.ts）
import test from "node:test";
import assert from "node:assert/strict";
import { block } from "../kit/slab.ts";
import { CutShape } from "../src/cut.ts";
import { ecef } from "../src/math.ts";

const gone = (b, p) => new CutShape({ polygon: b.polygon }).gone(ecef(...p));
test("東へ進む経路：左を残せば北側、右を残せば南側", () => {
	const path = [
			[138.6, 35.36],
			[138.73, 35.33],
			[138.86, 35.36],
		],
		north = block(path, 1),
		south = block(path, -1);
	assert.ok(north.bearing < 1 || north.bearing > 359);
	assert.ok(Math.abs(south.bearing - 180) < 1);
	assert.ok(Math.abs(north.width - 23600) < 300);
	assert.ok(!gone(north, [138.73, 35.36]) && gone(north, [138.73, 35.32]), "the path itself is the edge");
	assert.ok(gone(south, [138.73, 35.36]) && !gone(south, [138.73, 35.32]));
	assert.ok(north.polygon.length <= 64);
});
test("輪になった経路は内側・点の多い経路と日付変更線", () => {
	const ring = [
			[10, 45],
			[10.1, 45],
			[10.1, 45.1],
			[10, 45.1],
			[10, 45],
		],
		b = block(ring, 1);
	assert.ok(!gone(b, [10.05, 45.05]) && gone(b, [10.15, 45.05]));
	const many = Array.from({ length: 300 }, (_, i) => [10 + i / 1000, 45 + Math.sin(i / 20) / 100]);
	assert.ok(block(many, 1).polygon.length <= 64);
	const line = block(
		[
			[179.9, 0],
			[-179.9, 0],
		],
		1,
	);
	assert.ok(Math.abs(line.width - 22240) < 200);
	assert.ok(!gone(line, [180, 0.03]) && gone(line, [180, -0.03]));
	const lons = line.polygon.map((p) => p[0]);
	assert.ok(Math.max(...lons) - Math.min(...lons) < 1, "the longitudes do not jump");
});
