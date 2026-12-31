// 手順書 public/start-v3.md の n 番目の手順から、lang のコード片を HTML にして返す。Get started の頁（get-started/index.html）が使う＝同じコードを 2 度書かない
import { readFileSync } from "node:fs";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function recipeBlock(n, lang) {
	const md = readFileSync(new URL("./public/start-v3.md", import.meta.url), "utf8"),
		from = md.indexOf(`\n## ${n}. `),
		m = from < 0 ? null : new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```").exec(md.slice(from, md.indexOf("\n## ", from + 4)));
	if (!m) throw new Error(`start-v3.md: step ${n} has no ${lang} block`);
	return esc(m[1]);
}
