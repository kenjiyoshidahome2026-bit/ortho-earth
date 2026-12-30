// 長い字の折り方（外の style の地名と、maplibre/ の字が使う）。
/** 長い字を折る（1 行の長さは em。漢字とかなは 1 em、他は半分と見る） */
export function wrap(s: string, most: number): string {
	const wide = (t: string): number => [...t].reduce((n, c) => n + (c > "\u2e7f" ? 1 : 0.55), 0);
	return s
		.split("\n")
		.map((row) => {
			const all = wide(row);
			if (all <= most * 1.2 || !(most > 0)) return row;
			const count = Math.ceil(all / most),
				words = row.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+\s*|\s+/g) ?? [];
			for (let goal = (all / count) * 1.05; ; goal *= 1.1) {
				// どの行も同じくらいの長さに
				const out: string[] = [];
				let line = "";
				for (const w of words) {
					if (line && wide(line + w.trimEnd()) > goal) {
						out.push(line.trimEnd());
						line = "";
					}
					line += w;
				}
				if (line) out.push(line.trimEnd());
				if (out.length <= count || goal > most) return out.join("\n");
			}
		})
		.join("\n");
}
