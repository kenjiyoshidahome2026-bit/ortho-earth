// 国の形を、地図に敷く層にする。色は後から表（globe.paintSheet）で替えるので、形は 1 度だけ渡す。data/ の addData と同じ作りだが、あれを使うと、起動に読む部品へ余計な物が混ざる。
import type { Globe } from "../src/globe.ts";
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";
import type { Land } from "./lands.ts";

const KEYS = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "@i"];
/** 敷く。propsOf＝押した国の番号 → 札に出す値 */
export async function lay(globe: Globe, id: string, lands: Land[], propsOf: (i: number) => Record<string, unknown>): Promise<void> {
	const parts = lands.map((l, i) =>
			writeShape(
				{
					type: 2,
					parts: l.rings.map((r) => Float64Array.from(r.flat())),
					props: { "@i": i, fill: "#000000", "fill-opacity": 0, stroke: "#ffffff", "stroke-opacity": 0.6, "stroke-width": 0.7 },
				},
				KEYS,
			),
		),
		all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	const { pack } = await import("../drop/pack.ts"),
		bytes = buildGeoPBF(keysHead(KEYS), all) as Uint8Array<ArrayBuffer>;
	globe.setSheet(id, { ...pack(bytes, id, undefined, { off: true }), name: id }, propsOf);
}
/** 国ごとの色の表：塗りと線を 2 つずつ（赤が下の桁の RGBA） */
export function dye(colors: (readonly number[] | null)[], dense: number): Uint32Array {
	const out = new Uint32Array(colors.length * 2);
	colors.forEach((c, i) => {
		if (c) out[2 * i] = (c[0] | (c[1] << 8) | (c[2] << 16) | (Math.round(dense * 255) << 24)) >>> 0;
		out[2 * i + 1] = 0x99ffffff;
	});
	return out;
}
