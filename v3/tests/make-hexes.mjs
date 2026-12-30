// 人口の六角形（H3P1）の小さな束を作る：rows＝[[升, 人口], …]
import { cellToChildPos, cellToParent, getResolution, h3IndexToSplitLong } from "h3-js";
export function hexFile(rows, parentRes = 0) {
	const groups = new Map();
	for (const [c, n] of rows) {
		const p = cellToParent(c, parentRes);
		groups.set(p, [...(groups.get(p) ?? []), [cellToChildPos(c, parentRes), n]]);
	}
	const at = 16 + groups.size * 12,
		popAt = at + ((rows.length * 2 + 3) & ~3),
		b = new Uint8Array(popAt + rows.length * 4),
		v = new DataView(b.buffer);
	b.set([0x48, 0x33, 0x50, 0x31, getResolution(rows[0][0]), parentRes]);
	v.setUint32(8, groups.size, true);
	v.setUint32(12, rows.length, true);
	let i = 0,
		g = 16;
	for (const [p, l] of groups) {
		const [low, high] = h3IndexToSplitLong(p);
		v.setUint32(g, high, true);
		v.setUint32(g + 4, low, true);
		v.setUint32(g + 8, l.length, true);
		g += 12;
		for (const [pos, n] of l) {
			v.setUint16(at + i * 2, pos, true);
			v.setUint32(popAt + i++ * 4, n, true);
		}
	}
	return b;
}
