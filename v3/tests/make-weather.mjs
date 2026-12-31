// 作り物の気象衛星：GIBS と EUMETView の代わりに、温度の波の絵を答える。
import { crc32, deflateSync } from "node:zlib";

/** 温度の表：[r, g, b, ℃]。本物と同じく、暖かい灰色 → 水色 → 青 → 緑 → 赤 → 冷たい灰色の順 */
export const TABLE = [];
for (let g = 1; g < 198; g += 2) TABLE.push([g, g, g, 56 - (g / 197) * 56]);
for (let i = 0; i < 30; i++) TABLE.push([0, 255 - i * 8, 255 - i * 4, -1 - i]);
for (let i = 0; i < 20; i++) TABLE.push([0, 20 + i * 11, 100 - i * 5, -31 - i]);
for (let i = 0; i < 20; i++) TABLE.push([255 - i * 11, 0, 0, -51 - i]);
for (const [i, g] of [5, 54, 102, 155, 204, 230].entries()) TABLE.push([g, g, g, -71 - i]);
export const tableXml = TABLE.map(
	([r, g, b, t]) => `<ColorMapEntry rgb="${r},${g},${b}" transparent="false" sourceValue="(${t - 0.5},${t + 0.5}]" ref="0"/>`,
).join("\n");
/** その所の温度（℃） */
export const heatAt = (lon, lat) => {
	const k = 0.5 + 0.5 * Math.sin(lon * 7.7) * Math.cos(lat * 6.7);
	return 12 - 62 * k * k;
};
export function png(w, h, at) {
	const raw = Buffer.alloc((w * 4 + 1) * h);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const [r, g, b, a = 255] = at(x, y);
			raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4);
		}
	const part = (type, data) => {
		const b = Buffer.alloc(12 + data.length);
		b.writeUInt32BE(data.length);
		b.write(type, 4, "latin1");
		data.copy(b, 8);
		b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
		return b;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(w);
	head.writeUInt32BE(h, 4);
	head.set([8, 6], 8);
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		part("IHDR", head),
		part("IDAT", deflateSync(raw, { level: 1 })),
		part("IEND", Buffer.alloc(0)),
	]);
}
const color = (t) => TABLE.reduce((a, b) => (Math.abs(b[3] - t) < Math.abs(a[3] - t) ? b : a)).slice(0, 3);
/** 放射輝度の灰色（EUMETView と同じ式の逆） */
const grey = (t) => {
	const l = 10.8e-6,
		g = Math.round(262.95 - (28.84e-6 * 1.191042e-16) / l ** 5 / (Math.exp(1.4387752e-2 / (l * (t + 273.15))) - 1));
	return [g, g, g];
};
/** ブラウザの頼みに、代わりに答える。asked に頼まれた URL が溜まる */
/** 作り物の雲のサーバー：軽い方の 1 枚だけを答える（赤道の近くの東経 117〜157 度だけが、とても厚い雲）。細かい方は断る */
export async function cloudServer(context, asked = []) {
	const body = png(2560, 1280, (x, y) => {
		const v = Math.abs(x - 2254) < 142 && Math.abs(y - 640) < 71 ? 180 : 0;
		return [v, v, v];
	});
	await context.route("https://clouds.test/**", (r) => {
		const name = r.request().url().split("/").at(-1),
			headers = { "access-control-allow-origin": "*", "access-control-expose-headers": "clouds-times" };
		asked.push(name);
		if (name !== "half.png") return r.fulfill({ status: 503, headers });
		return r.fulfill({
			contentType: "image/png",
			body,
			headers: { ...headers, "clouds-times": `${Date.now() - 36e5},${Date.now() - 18e5}` },
		});
	});
	return asked;
}
export async function skies(context, asked = [], down = () => false) {
	const tile = (n, w, paint) => png(512, 512, (x, y) => paint(heatAt(w + ((x + 0.5) * 36) / 512, n - ((y + 0.5) * 36) / 512)));
	const cors = { "access-control-allow-origin": "*" },
		answer = (r, contentType, body) => r.fulfill({ contentType, body, headers: cors });
	await context.route("https://gibs.earthdata.nasa.gov/**", (r) => {
		const u = r.request().url();
		asked.push(u);
		if (down(u)) return r.abort();
		if (u.includes("colormaps")) return answer(r, "text/xml", tableXml);
		const m = /2km\/3\/(\d)\/(\d)\.png$/.exec(u);
		if (m) return answer(r, "image/png", tile(90 - m[1] * 36, -180 + m[2] * 36, color));
		const to = new Date(Math.floor(Date.now() / 6e5) * 6e5 - 18e5).toISOString().slice(0, 19) + "Z";
		return answer(r, "text/xml", `<Domains><Domain>2026-01-01T00:00:00Z/${to}/PT10M</Domain></Domains>`);
	});
	await context.route("https://view.eumetsat.int/**", (r) => {
		const u = new URL(r.request().url());
		asked.push(u.href);
		if (down(u.href)) return r.abort();
		const [, w, n] = u.searchParams.get("bbox").split(",").map(Number);
		return answer(r, "image/png", tile(n, w, grey));
	});
	return asked;
}
