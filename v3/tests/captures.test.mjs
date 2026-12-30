// 鳥獣の捕獲記録の台帳の読み方（pages/choju/records.ts）
import assert from "node:assert/strict";
import test from "node:test";
import { capturesOf, groupOf, readCSV, townsOf } from "../pages/choju/records.ts";

test("captures: quoted CSV, bad rows left out, towns that have records", () => {
	const head = "hkk_tm,市区町村コード,緯度,経度,座標の出所,獣種,利用区分,estimate_length,estimate_weight,receipt_no,hkk_user_id",
		rows = readCSV(
			`\uFEFF${head}\r\n2024-12-07 15:10:47,43513,32.2,130.6,送信位置,シカ,廃棄（埋設・焼却）,113.42,,"a ""b"",\nc",u1\r\n2024-12-08 01:02:03,43513,,,捕獲地点,シカ,廃棄（埋設・焼却）,,,,\r\n`,
		),
		list = capturesOf(rows);
	assert.equal(rows.length, 2);
	assert.equal(list.length, 1, "no position = left out");
	assert.deepEqual(
		[list[0].day, list[0].time, list[0].origin, list[0].length, list[0].weight],
		[20241207, "2024/12/07 15:10", 1, 113.42, null],
	);
	assert.equal(list[0].receipt, 'a "b",\nc');
	assert.equal(list[0].hunter, "", "the number is not kept where the place is the sender's");
	assert.equal(capturesOf([{ ...rows[0], 座標の出所: "捕獲地点" }])[0].hunter, "u1");
	assert.equal(groupOf(list[0].use).name, "捕獲（廃棄・不明）");
	const towns = townsOf(
		[
			{ 市区町村コード: "43513", 都道府県: "熊本県", 市区町村名: "熊本県球磨村" },
			{ 市区町村コード: "1", 都道府県: "北海道", 市区町村名: "北海道釧路市" },
		],
		list,
	);
	assert.deepEqual(towns, [{ code: "43513", pref: "熊本県", name: "球磨村" }]);
});
