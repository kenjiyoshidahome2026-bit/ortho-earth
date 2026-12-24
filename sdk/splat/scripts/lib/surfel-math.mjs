// surfel の焼き器（gs-to-equaltiles.mjs・gs-merge-equaltiles.mjs）が共に使う 3×3 と四元数の小道具（2026-12-24）
import { openSync, writeSync, closeSync } from "node:fs";
/** 2 GiB を超えるバイト列も書く（writeFileSync は 2 GiB で投げる）＝1 GiB ずつ */
export function writeBig(path, b) { const fd = openSync(path, "w"); for (let o = 0; o < b.length; o += 1 << 30) writeSync(fd, b, o, Math.min(1 << 30, b.length - o)); closeSync(fd); }
export function quatMat3(x, y, z, w) {
	return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
}
/** 対称 3×3 の固有分解（Jacobi）：値 l[3]・列ベクトル V（V[r][c]） */
export function eig3(m) {
	const a = m.map(r => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
	for (let sweep = 0; sweep < 24; sweep++) {
		const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2; if (off < 1e-30 * (a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2 + 1e-300)) break;
		for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
			if (Math.abs(a[p][q]) < 1e-300) continue;
			const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
			for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
			for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
			for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
		}
	}
	return { l: [a[0][0], a[1][1], a[2][2]], V };
}
/** 回転行列 → 四元数 (x, y, z, w) */
export function matQuat(R) {
	const t = R[0][0] + R[1][1] + R[2][2]; let x, y, z, w;
	if (t > 0) { const s = Math.sqrt(t + 1) * 2; w = s / 4; x = (R[2][1] - R[1][2]) / s; y = (R[0][2] - R[2][0]) / s; z = (R[1][0] - R[0][1]) / s; }
	else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) { const s = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2; w = (R[2][1] - R[1][2]) / s; x = s / 4; y = (R[0][1] + R[1][0]) / s; z = (R[0][2] + R[2][0]) / s; }
	else if (R[1][1] > R[2][2]) { const s = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2; w = (R[0][2] - R[2][0]) / s; x = (R[0][1] + R[1][0]) / s; y = s / 4; z = (R[1][2] + R[2][1]) / s; }
	else { const s = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2; w = (R[1][0] - R[0][1]) / s; x = (R[0][2] + R[2][0]) / s; y = (R[1][2] + R[2][1]) / s; z = s / 4; }
	const l = Math.hypot(x, y, z, w); return [x / l, y / l, z / l, w / l];
}
/** 四元数 (x, y, z, w) → v6 の 17 bit（surfelQuat の逆：最大成分の番号 2 bit＋残り 3 つを 5 bit ずつ・並びは w, x, y, z） */
export function packQuat([x, y, z, w]) {
	let q = [w, x, y, z], m = 0; for (let k = 1; k < 4; k++) if (Math.abs(q[k]) > Math.abs(q[m])) m = k;
	if (q[m] < 0) q = q.map(v => -v);
	let r = m, sh = 2; for (let k = 0; k < 4; k++) { if (k === m) continue; const c = Math.max(0, Math.min(30, Math.round(q[k] / Math.SQRT1_2 * 15 + 15))); r |= c << sh; sh += 5; }
	return r >>> 0;
}

