// 大きさ・色・絵の混ざった字（式の format）。行に分けて、1 つずつの置き場所を決める。
import type { Image } from "./symbols.ts";

export interface Part {
	text: string;
	/** text-size に対する大きさ */ scale: number;
	color?: string;
	/** 書体の名 */ font?: string;
	/** 字の代わりに置く絵の名 */ image?: string;
}
export class Rich {
	readonly parts: Part[];
	constructor(parts: Part[]) {
		this.parts = parts;
	}
	toString(): string {
		return this.parts.map((p) => p.text).join("");
	}
}
export interface Run extends Part {
	wide: number;
	tall: number;
	picture?: Image | null;
}
export interface Line {
	runs: Run[];
	wide: number;
	tall: number;
}
/** 行に分ける。most＝1 行の長さ（px。0＝折らない）、size＝text-size、high＝行の高さ（字の大きさに対する） */
export function lay(
	parts: Part[],
	most: number,
	size: number,
	high: number,
	measure: (text: string, p: Part) => number,
	picture: (name: string) => Image | null,
): Line[] {
	const out: Line[] = [];
	let line: Line = { runs: [], wide: 0, tall: 0 };
	const next = (p: Part): void => {
			line.tall ||= size * p.scale * high;
			out.push(line);
			line = { runs: [], wide: 0, tall: 0 };
		},
		put = (r: Run): void => {
			const last = line.runs[line.runs.length - 1];
			if (last && !last.picture && !r.picture && last.scale === r.scale && last.color === r.color && last.font === r.font) {
				last.text += r.text;
				last.wide += r.wide;
			} else line.runs.push(r);
			line.wide += r.wide;
			line.tall = Math.max(line.tall, r.tall);
		};
	for (const p of parts) {
		if (p.image !== undefined) {
			const im = picture(p.image);
			if (!im) continue;
			const wide = im.wide * p.scale,
				tall = im.tall * p.scale;
			if (most && line.wide && line.wide + wide > most) next(p);
			put({ ...p, wide, tall: Math.max(tall, size * p.scale * high), picture: im });
			continue;
		}
		p.text.split("\n").forEach((row, i) => {
			if (i) next(p);
			for (const word of row.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+\s*|\s+/g) ?? []) {
				if (most && line.wide && line.wide + measure(word.trimEnd(), p) > most) next(p);
				put({ ...p, text: word, wide: measure(word, p), tall: size * p.scale * high });
			}
		});
	}
	if (line.runs.length) out.push(line);
	return out;
}
