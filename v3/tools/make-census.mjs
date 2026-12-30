// 国勢調査の頁の表 public/pages/census.json.gz を、v2 の表（packages/jp/census・apps/census2020）から作る。使い方：node tools/make-census.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
const read = (p) => JSON.parse(readFileSync(new URL(`../../${p}.json`, import.meta.url), "utf8")),
	jp = (n) => read(`packages/jp/census/${n}`),
	shared = JSON.parse(readFileSync(new URL("../../packages/jp/shared-data/manifest.json", import.meta.url), "utf8"));
const all = {
	manifest: jp("manifest"),
	pop2025: jp("2025-pop"),
	pop2020: jp("2020-pop"),
	stats2020: jp("2020-stats"),
	stats2015: jp("2015-stats"),
	ages2020: jp("2020-ages"),
	ages2015: jp("2015-ages"),
	household2020: jp("2020-household"),
	household2015: jp("2015-household"),
	kana: jp("kana"),
	diff: jp("small-area-diff"),
	history: read("apps/census2020/history"),
	towns: read("apps/census2020/estat/manifest").map(({ code, name }) => ({ code, name })),
	wiki: read("apps/census2020/data/wiki-titles"),
	shicho: read("packages/jp/src/shicho"),
	gun: read("packages/jp/src/gun"),
	/** 農地の区画の在る市区町村 */ farms: JSON.parse(gunzipSync(readFileSync(new URL("../public/japan/lots.json.gz", import.meta.url))))
		.farm,
	/** 大きい表の、bucket の中の場所 */ shared,
};
writeFileSync(new URL("../public/pages/census.json.gz", import.meta.url), gzipSync(JSON.stringify(all), { level: 9 }));
