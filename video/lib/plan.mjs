// 台本を、頭からの秒に並べる。書き出しと検定が使う（ファイルには触らない）。

/** 場面ごとの始まりの秒と、字・声の並び。words に無い行は、落とさずに知らせる */
export function plan(script, words) {
	let now = 0;
	const shots = [],
		lines = [],
		heads = [],
		lockups = [],
		credits = [],
		missing = [];
	for (const s of script.shots) {
		const at = now;
		shots.push({ ...s, at });
		for (const l of s.lines ?? []) {
			const w = words.lines?.[l.id];
			if (!w) missing.push(`lines.${l.id}`);
			else lines.push({ id: l.id, at: at + l.at, until: at + l.until, text: w.text, say: w.say ?? w.text, side: l.side });
		}
		for (const h of s.heads ?? []) {
			const w = words.heads?.[h.id];
			if (!w) missing.push(`heads.${h.id}`);
			else heads.push({ id: h.id, at: at + h.at, until: at + h.until, text: w });
		}
		if (s.lockup) lockups.push({ ...s.lockup, at: at + s.lockup.at, until: at + s.lockup.until });
		if (s.credits) credits.push({ at: at + s.credits.at, until: at + s.credits.until });
		now += s.secs;
	}
	return { secs: now, shots, lines, heads, lockups, credits, missing };
}
const two = (n, k = 2) => String(n).padStart(k, "0");
const stamp = (s, dot) => {
	const ms = Math.round(s * 1000);
	return `${two(Math.floor(ms / 36e5))}:${two(Math.floor(ms / 6e4) % 60)}:${two(Math.floor(ms / 1000) % 60)}${dot}${two(ms % 1000, 3)}`;
};
export const srt = (lines) => lines.map((l, i) => `${i + 1}\n${stamp(l.at, ",")} --> ${stamp(l.until, ",")}\n${l.text}\n`).join("\n");
export const vtt = (lines) => `WEBVTT\n\n${lines.map((l) => `${stamp(l.at, ".")} --> ${stamp(l.until, ".")}\n${l.text}\n`).join("\n")}`;
/** 声を、出してよい長さに入れるための速さ。1.15 倍でも入らなければ null */
export const tempo = (secs, room) => (secs <= room ? 1 : secs / room <= 1.15 ? secs / room : null);
