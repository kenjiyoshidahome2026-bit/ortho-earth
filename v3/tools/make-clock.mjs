// 世界時計（pages/clock）が読む物を作る。使い方：node tools/make-clock.mjs <Natural Earth の zip を展開した .shp/.dbf のフォルダ>
//   public/pages/clock-zones.geopbf＝時間帯の面（ne_10m_time_zones）・clock-lands.geopbf＝国（ne_50m_admin_0_countries）。0.01 度に丸める（境を分け合う面どうしは、丸めても同じ点＝隙間が出ない）
//   public/pages/clock.json＝言葉の表（v2 の apps/clock の訳と、V3 の設定の言葉から）
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";

const from = process.argv[2],
	out = (n) => new URL(`../public/pages/${n}`, import.meta.url),
	read = (u) => JSON.parse(readFileSync(new URL(u, import.meta.url), "utf8"));
function table(file) {
	const b = readFileSync(file),
		n = b.readUInt32LE(4),
		head = b.readUInt16LE(8),
		size = b.readUInt16LE(10),
		fields = [];
	for (let p = 32, at = 1; b[p] !== 13; p += 32) {
		fields.push([b.toString("latin1", p, p + 11).split("\0")[0], String.fromCharCode(b[p + 11]), at, b[p + 16]]);
		at += b[p + 16];
	}
	return Array.from({ length: n }, (_, i) =>
		Object.fromEntries(
			fields.map(([k, t, at, len]) => {
				const s = b
					.toString("utf8", head + i * size + at, head + i * size + at + len)
					.replaceAll("\0", "")
					.trim();
				return [k, /[NF]/.test(t) ? (s === "" ? null : +s) : s];
			}),
		),
	);
}
function rings(file) {
	const b = readFileSync(file),
		all = [];
	for (let p = 100; p < b.length;) {
		const len = b.readInt32BE(p + 4) * 2,
			at = p + 8,
			list = [];
		if (b.readInt32LE(at) === 5) {
			const parts = b.readInt32LE(at + 36),
				points = b.readInt32LE(at + 40),
				xy = at + 44 + 4 * parts;
			for (let i = 0; i < parts; i++) {
				const a = b.readInt32LE(at + 44 + 4 * i),
					z = i + 1 < parts ? b.readInt32LE(at + 48 + 4 * i) : points,
					ring = [];
				for (let k = a; k < z; k++) {
					const x = Math.round(b.readDoubleLE(xy + 16 * k) * 100),
						y = Math.round(b.readDoubleLE(xy + 16 * k + 8) * 100);
					if (x !== ring.at(-2) || y !== ring.at(-1)) ring.push(x, y);
				}
				if (ring[0] === ring.at(-2) && ring[1] === ring.at(-1)) ring.length -= 2;
				if (ring.length >= 6) list.push(ring);
			}
		}
		all.push(list);
		p = at + len;
	}
	return all;
}
function bake(name, file, props) {
	const shp = rings(join(from, name, `${name}.shp`)),
		rows = table(join(from, name, `${name}.dbf`)).map(props),
		names = [...new Set(rows.flatMap(Object.keys))],
		// 書き手は 1e6 倍して丸める。小数 2 桁の整数のまま渡すために 1e6 で割り、精度の欄（3）に 2 を書く
		body = Buffer.concat(
			shp.flatMap((list, i) =>
				list.length
					? [writeShape({ type: 2, parts: list.map((r) => Float64Array.from(r, (v) => v / 1e6)), props: rows[i] }, names)]
					: [],
			),
		),
		bytes = buildGeoPBF(Buffer.concat([keysHead(names), Uint8Array.of(3 << 3, 2)]), body);
	writeFileSync(out(file), bytes);
	console.log(file, rows.length, "shapes", bytes.length, "bytes");
}
if (from && readdirSync(from).length) {
	bake("ne_10m_time_zones", "clock-zones.geopbf", (p) => ({ zone: p.zone, tz: p.tz_name1st || undefined, color: p.map_color8 }));
	bake("ne_50m_admin_0_countries", "clock-lands.geopbf", (p) => ({
		a3: p.ADM0_A3,
		iso: [p.ISO_A2_EH, p.ISO_A2].find((c) => /^[A-Z]{2}$/.test(c)),
		name: p.NAME_EN || p.NAME,
	}));
}
const ui = read("../public/sky/ui.json"),
	kit = read("../public/kit.json"),
	words = {};
for (const f of readdirSync(new URL("../../apps/clock/i18n/lang/clock/", import.meta.url))) {
	const l = f.slice(0, -5);
	words[l] = read(`../../apps/clock/i18n/lang/clock/${f}`);
	for (const k of ["Now", "Date and time", "Close"]) if (ui[l]?.[k]) words[l][k] = ui[l][k];
	for (const k of ["Loading…", "Failed to load"]) if (kit[l]?.[k]) words[l][k] = kit[l][k];
}
writeFileSync(out("clock.json"), JSON.stringify(words));
