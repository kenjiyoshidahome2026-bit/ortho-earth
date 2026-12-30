// 設定の日時の時間帯：時計の針と時刻の行き来
import assert from "node:assert/strict";
import { test } from "node:test";
import { ZONES, fromWall, wall, zoneName } from "../app/zone.ts";

test("時計の針：日付の変わり目・30 分の差・夏時間", () => {
	const t = Date.UTC(2026, 11, 30, 20, 42);
	assert.deepEqual(wall(t, "Asia/Tokyo"), { day: "2026-12-31", minutes: 342 });
	assert.deepEqual(wall(t, "UTC"), { day: "2026-12-30", minutes: 1242 });
	assert.deepEqual(wall(t, "Asia/Kolkata"), { day: "2026-12-31", minutes: 132 });
	assert.equal(fromWall("2026-07-01", 720, "America/New_York"), Date.UTC(2026, 6, 1, 16));
	assert.equal(fromWall("2026-12-01", 720, "America/New_York"), Date.UTC(2026, 11, 1, 17));
	// 夏時間の始まる日と終わる日の、変わった後
	assert.equal(fromWall("2026-03-08", 240, "America/New_York"), Date.UTC(2026, 2, 8, 8));
	assert.equal(fromWall("2026-11-01", 240, "America/New_York"), Date.UTC(2026, 10, 1, 9));
});
test("選べる時間帯は、どれも名前が在り、行って戻る", () => {
	for (const tz of ZONES)
		for (const t of [Date.UTC(2026, 0, 15, 3, 25), Date.UTC(2026, 6, 15, 21, 5), Date.UTC(1850, 5, 1, 12, 0)]) {
			const w = wall(t, tz);
			assert.ok(Math.abs(fromWall(w.day, w.minutes, tz) - t) < 6e4, `${tz} ${t}`);
			assert.ok(zoneName(t, tz, "ja", "long"));
		}
	assert.equal(zoneName(Date.UTC(2026, 0, 1), "Asia/Tokyo", "ja", "short"), "JST");
});
