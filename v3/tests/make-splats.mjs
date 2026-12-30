// 試験用の Gaussian splat を、同じ中身で 5 つの形式に書く。rows＝{ at: [東, 北, 上], s: σ m（1 つか 3 つ）, rgb: 0〜1, a: 0〜1 }
import { gzipSync } from "node:zlib";
import { png, zip } from "./make-tiles.mjs";
const C0 = 0.28209479177387814,
	dc = (v) => (v - 0.5) / C0,
	log = Math.log,
	three = (s) => (Array.isArray(s) ? s : [s, s, s]),
	down = ([e, n, u]) => [e, -u, n],
	up = ([e, n, u]) => [e, u, -n];
export function ply(rows, rest = 0) {
	const names = [
			"x",
			"y",
			"z",
			"f_dc_0",
			"f_dc_1",
			"f_dc_2",
			...Array.from({ length: rest }, (_, i) => `f_rest_${i}`),
			"opacity",
			"scale_0",
			"scale_1",
			"scale_2",
			"rot_0",
			"rot_1",
			"rot_2",
			"rot_3",
		],
		head = Buffer.from(
			`ply\nformat binary_little_endian 1.0\nelement vertex ${rows.length}\n${names.map((n) => `property float ${n}\n`).join("")}end_header\n`,
		);
	const body = new Float32Array(rows.length * names.length);
	rows.forEach((r, i) =>
		body.set(
			[
				...down(r.at),
				...r.rgb.map(dc),
				...(r.sh ?? Array(rest).fill(0)),
				log(r.a / (1 - r.a)),
				...three(r.s).map(log),
				...(r.q ?? [1, 0, 0, 0]),
			],
			i * names.length,
		),
	);
	return Buffer.concat([head, Buffer.from(body.buffer)]);
}
export const splat = (rows) =>
	Buffer.concat(
		rows.map((r) => {
			const b = Buffer.alloc(32);
			[...down(r.at), ...three(r.s)].forEach((v, i) => b.writeFloatLE(v, 4 * i));
			[...r.rgb, r.a].forEach((v, i) => b.writeUInt8(Math.round(v * 255), 24 + i));
			b.set([255, 128, 128, 128], 28);
			return b;
		}),
	);
export function spz(rows) {
	const h = Buffer.alloc(16);
	h.writeUInt32LE(0x5053474e, 0);
	h.writeUInt32LE(2, 4);
	h.writeUInt32LE(rows.length, 8);
	h[13] = 12;
	const b = [],
		c = (v) => Math.max(0, Math.min(255, Math.round(v)));
	for (const r of rows)
		for (const v of up(r.at)) {
			const q = Math.round(v * 4096) & 0xffffff;
			b.push(q & 255, (q >> 8) & 255, q >> 16);
		}
	for (const r of rows) b.push(c(r.a * 255));
	for (const r of rows) for (const v of r.rgb) b.push(c((dc(v) * 0.15 + 0.5) * 255));
	for (const r of rows) for (const v of three(r.s)) b.push(c((log(v) + 10) * 16));
	for (const _ of rows) b.push(128, 128, 128);
	return gzipSync(Buffer.concat([h, Buffer.from(b)]));
}
export function ksplat(rows) {
	const h = Buffer.alloc(5120),
		n = rows.length;
	h[1] = 1;
	for (const o of [4, 8]) h.writeUInt32LE(1, o);
	for (const o of [12, 16, 4096, 4100]) h.writeUInt32LE(n, o);
	return Buffer.concat([
		h,
		...rows.map((r) => {
			const b = Buffer.alloc(44);
			[...down(r.at), ...three(r.s), 1, 0, 0, 0].forEach((v, i) => b.writeFloatLE(v, 4 * i));
			[...r.rgb, r.a].forEach((v, i) => b.writeUInt8(Math.round(v * 255), 40 + i));
			return b;
		}),
	]);
}
/** 絵は WebP の代わりに PNG（読む側は中身を見る） */
export function sog(rows) {
	const S = Math.ceil(Math.sqrt(rows.length)),
		pic = (f) => png((x, y) => (rows[y * S + x] ? f(rows[y * S + x]) : [0, 0, 0, 255]), S),
		slog = (v) => Math.sign(v) * log(1 + Math.abs(v)),
		at = rows.map((r) => up(r.at).map(slog)),
		mins = [0, 1, 2].map((k) => Math.min(...at.map((p) => p[k]))),
		maxs = [0, 1, 2].map((k) => Math.max(...at.map((p) => p[k])) + 1e-6),
		q = (r) => up(r.at).map((v, k) => Math.round(((slog(v) - mins[k]) / (maxs[k] - mins[k])) * 65535)),
		book = (f) => Array.from({ length: 256 }, (_, i) => f(i / 255));
	return zip({
		"meta.json": Buffer.from(
			JSON.stringify({
				version: 2,
				count: rows.length,
				means: { mins, maxs, files: ["l.webp", "u.webp"] },
				scales: { codebook: book((v) => v * 10 - 5), files: ["s.webp"] },
				quats: { files: ["q.webp"] },
				sh0: { codebook: book(dc), files: ["c.webp"] },
			}),
		),
		"l.webp": pic((r) => [...q(r).map((v) => v & 255), 255]),
		"u.webp": pic((r) => [...q(r).map((v) => v >> 8), 255]),
		"s.webp": pic((r) => [...three(r.s).map((v) => Math.round((log(v) + 5) * 25.5)), 255]),
		"q.webp": pic(() => [128, 128, 128, 252]),
		"c.webp": pic((r) => [...r.rgb, r.a].map((v) => Math.round(v * 255))),
	});
}
export const FILES = { ply, splat, spz, ksplat, sog };
