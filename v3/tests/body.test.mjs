// 選んだ星の札と、月・惑星の地名の表。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { facts } from "../app/body.ts";
import { toPlace } from "../src/names.ts";
import { ALL } from "../src/bodies.ts";

const read = (f) => JSON.parse(readFileSync(new URL("../public/sky/" + f, import.meta.url), "utf8")),
	ui = read("ui.json"),
	names = read("names.json"),
	at = new Date("2026-12-29T00:00:00Z");
const tell = (id, lang) => facts(id, at, names[lang] ?? {}, (s) => ui[lang]?.[s] ?? s, lang);

test("星の札：月・太陽・逆行する星・衛星", () => {
	const moon = tell("moon", "ja");
	assert.equal(moon[0], "地球の衛星");
	assert.equal(moon[1], "半径 1,737 km");
	const km = +/地球から ([\d,]+) km・光で 1\.\d 秒$/.exec(moon[2])[1].replaceAll(",", "");
	assert.ok(km > 356000 && km < 407000, moon[2]);
	assert.deepEqual(tell("sun", "en"), ["Radius 695,700 km", "Spectral type G2V", "Rotation ≈ 25 days (equator)"]);
	assert.ok(tell("venus", "ja").includes("自転 243.0 日（逆行）"));
	assert.ok(tell("pluto", "en").includes("Dwarf planet"));
	assert.equal(tell("io", "ja")[0], "木星の衛星");
	assert.ok(tell("neptune", "ja").some((s) => /公転 16\d\.\d 年/.test(s)));
});
test("星の札：どの星・どの言語でも、穴が残らない", () => {
	for (const lang of ["en", ...Object.keys(ui)])
		for (const { id } of ALL)
			if (id !== "earth") for (const s of tell(id, lang)) assert.ok(s && !/\$\d|NaN|undefined/.test(s), `${lang} ${id}: ${s}`);
});
test("惑星の地名：場所と日本語の名前、名所は先に出る", () => {
	const get = (body, en) => {
		const words = read(`${body}-names/ja.json`),
			r = read(`${body}-names.json`).find((r) => r[0] === en);
		return toPlace(body, r, words);
	};
	const o = get("mars", "Olympus Mons");
	assert.equal(o.props.name, "オリンポス山");
	assert.ok(Math.abs(o.lon + 133.8) < 0.1 && Math.abs(o.lat - 18.65) < 0.1);
	assert.ok(o.props.minzoom < 2);
	assert.equal(get("mercury", "Caloris Planitia").props.name, "カロリス平原");
	assert.equal(get("venus", "Maxwell Montes").props.name, "マクスウェル山");
	assert.equal(get("venus", "Lada Terra").props.kind, "sea");
	for (const b of ["mars", "mercury", "venus"])
		for (const r of read(`${b}-names.json`))
			assert.ok(r[0] && Math.abs(r[3]) <= 180 && Math.abs(r[4]) <= 90 && r[2] >= 0 && r[5] > 0, `${b} ${r}`);
});
