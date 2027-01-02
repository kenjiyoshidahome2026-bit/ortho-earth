// 書き出し：写した絵（clean/）・読み上げ（voice/）・音楽・字を合わせて、言語ごとの 1 本にする。
// 使い方：node video/build.mjs <作品> <言語,言語…> [--chrome <パス>] [--draft] [--hush]（draft＝小さく速く。hush＝息を吸う音を小さくして、<作品>-<言語>-hush に書き出す）
// できる物（video/out/<作品>/）：<作品>-clean.mp4（字も音も無い）・<作品>-<言語>.mp4（字幕を焼いた物）・<作品>-<言語>.srt .vtt・<作品>-<言語>.m4a（音だけ＝YouTube の言語別の音声）
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { paint } from "./overlay.mjs";
import { plan, srt, tempo, vtt } from "./lib/plan.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const { values: o, positionals } = parseArgs({
	allowPositionals: true,
	options: { chrome: { type: "string" }, draft: { type: "boolean", default: false }, hush: { type: "boolean", default: false }, python: { type: "string", default: "python3" } },
});
const [film, langs = "ja"] = positionals,
	script = (await import(`./${film}/shots.mjs`)).default,
	out = `${here}out/${film}`,
	/** 言葉と声を借りる作品（縦長版は、横長版と同じ言葉） */ told = script.words ?? film,
	[W, H] = script.size,
	fps = o.draft ? 30 : script.fps;
const run = (cmd, args) => {
	const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 26 });
	if (r.status) throw new Error(`${cmd}: ${r.stderr?.slice(-1500) || r.error}`);
	return r.stdout.trim();
};
const secsOf = (f) => +run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]);
/** 聞こえる大きさ（LUFS） */
const loudness = (f) => {
	const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", f, "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" });
	return +/I:\s+(-?[\d.]+) LUFS\s+Threshold[\s\S]*$/.exec(r.stderr.slice(r.stderr.lastIndexOf("Summary")))[1];
};
const x264 = (crf) => [
	"-c:v",
	"libx264",
	"-preset",
	o.draft ? "ultrafast" : "medium",
	"-crf",
	String(o.draft ? 26 : crf),
	"-pix_fmt",
	"yuv420p",
	"-color_primaries",
	"bt709",
	"-color_trc",
	"bt709",
	"-colorspace",
	"bt709",
];

for (const lang of langs.split(",")) {
	const words = JSON.parse(readFileSync(`${here}${told}/words/${lang}.json`, "utf8")),
		p = plan(script, words);
	if (p.missing.length) throw new Error(`${told}/words/${lang}.json has no ${p.missing.join(", ")}`);
	mkdirSync(`${out}/text/${lang}`, { recursive: true });
	const name = `${out}/${film}-${lang}${o.hush ? "-hush" : ""}`;

	// 絵をつなぐ。言語で違う場面（page）が在れば、つないだ物も言語ごと
	// swap＝その言語だけ、別の場面に替える（英語版は、東京とニューヨークを入れ替える）
	const byLang = script.shots.some((s) => s.mode === "page" || s.swap?.[lang]),
		clean = `${out}/${film}-clean${byLang ? `-${lang}` : ""}${o.draft ? "-draft" : ""}.mp4`,
		clips = p.shots.map((s) => {
			if (s.mode === "card") return { card: true, secs: s.secs };
			const c = { film, shot: s.id, ...s.clip, ...s.swap?.[lang] };
			return { ...c, secs: s.secs, file: `${here}out/${c.film}/clean/${s.mode === "page" ? `${lang}/` : ""}${c.shot}.mp4` };
		}),
		lost = clips.filter((c) => !c.card && !existsSync(c.file));
	if (lost.length) throw new Error(`not shot yet: ${lost.map((c) => c.file).join(", ")}`);
	const fades = p.shots.map(
		(s, i) =>
			`${i === 0 ? ",fade=t=in:d=0.8" : s.soften ? ",fade=t=in:d=0.35" : ""}${i === p.shots.length - 1 ? `,fade=t=out:st=${s.secs - 1}:d=1` : p.shots[i + 1].soften ? `,fade=t=out:st=${s.secs - 0.35}:d=0.35` : ""}`,
	);
	const join = clips.map(
		(c, i) =>
			`[${i}:v]trim=start=${c.from ?? 0},setpts=(PTS-STARTPTS)/${c.speed ?? 1},fps=${fps},tpad=stop_mode=clone:stop_duration=2,trim=duration=${c.secs},setpts=PTS-STARTPTS${c.crop ? `,crop=iw/${c.crop}:ih/${c.crop}:0:ih-oh` : ""},scale=${W}:${H},setsar=1,format=yuv420p${fades[i]}[v${i}]`,
	);
	run("ffmpeg", [
		"-v",
		"error",
		"-y",
		...clips.flatMap((c) =>
			c.card
				? [
						"-f",
						"lavfi",
						"-t",
						String(c.secs),
						"-i",
						`gradients=s=${W}x${H}:r=${fps}:c0=0x0b1326:c1=0x02040a:x0=${W / 2}:y0=${H / 2}:x1=${W}:y1=${H}:type=radial:speed=0.00001:d=${c.secs}`,
					]
				: ["-i", c.file],
		),
		"-filter_complex",
		`${join.join(";")};${clips.map((_, i) => `[v${i}]`).join("")}concat=n=${clips.length}:v=1:a=0[v]`,
		"-map",
		"[v]",
		...x264(15),
		clean,
	]);

	// 音：読み上げを置き、その間だけ音楽を下げる
	const voices = p.lines
		.filter((l) => l.say)
		.map((l) => {
			const said = `${here}out/${told}/voice/${lang}/${l.id}.wav`,
				file = o.hush ? said.replace(/\.wav$/, ".hush.wav") : said;
			if (o.hush) run(o.python, [`${here}hush.py`, said, file]);
			const secs = secsOf(file),
				k = tempo(secs, l.until - l.at + 0.3);
			if (!k)
				throw new Error(
					`${lang} ${l.id}: the voice is ${secs.toFixed(1)} s, but there is room for ${(l.until - l.at).toFixed(1)} s. Shorten the words.`,
				);
			if (k > 1) console.log(`  ${l.id}: ${k.toFixed(2)}x`);
			return { file, at: l.at, k };
		});
	const music = `${out}/music.wav`;
	run(o.python, [`${here}music.py`, String(p.secs), music]);
	const sound = [
		...voices.map(
			(v, i) =>
				`[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo${v.k > 1 ? `,atempo=${v.k.toFixed(4)}` : ""},volume=${(-17 - loudness(v.file)).toFixed(1)}dB,adelay=${Math.round(v.at * 1000)}:all=1[a${i}]`,
		),
		`${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${p.secs},asplit[say][key]`,
		`[0:a]volume=${(-23 - loudness(music)).toFixed(1)}dB[m];[m][key]sidechaincompress=threshold=0.02:ratio=3:attack=150:release=900[low]`,
		`[low][say]amix=inputs=2:normalize=0,volume=3.5dB,alimiter=limit=0.84:level=false,atrim=duration=${p.secs}[a]`,
	].join(";");
	run("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-i",
		music,
		...voices.flatMap((v) => ["-i", v.file]),
		"-filter_complex",
		sound,
		"-map",
		"[a]",
		"-c:a",
		"aac",
		"-b:a",
		"192k",
		`${name}.m4a`,
	]);

	// 字
	const credit = p.credits.length ? readFileSync(`${here}${told}/credits.txt`, "utf8").trim() : "";
	const texts = [
		...p.lines.map((l) => ({ ...l, name: `sub-${l.id}`, kind: "sub" })),
		...p.heads.map((l) => ({ ...l, name: `head-${l.id}`, kind: "head" })),
		...p.lockups.map((l, i) => ({ ...l, name: `lockup-${i}`, kind: "lockup" })),
		...p.shots
			.filter((s) => s.mode === "card")
			.flatMap((s, i) => [
				{ name: `card-${i}`, kind: "lockup", at: s.at + 0.2, until: s.at + s.secs },
				...(i || p.lines.some((l) => l.text === words.title)
					? []
					: [{ name: "title", kind: "title", text: words.title, at: s.at + 0.6, until: s.at + s.secs }]),
			]),
		...p.credits.map((l, i) => ({ ...l, name: `credits-${i}`, kind: "credits", text: credit })),
		{
			name: "mark",
			kind: "mark",
			text: "© OpenStreetMap contributors · EqualTiles",
			at: 0,
			until: p.credits[0]?.at ?? p.shots.at(-1).at,
		},
	];
	const made = await paint(texts, { lang, width: W, height: H, dir: `${out}/text/${lang}`, chrome: o.chrome });
	let last = "0:v";
	const over = [],
		inputs = [];
	texts.forEach((t, i) => {
		const d = t.until - t.at,
			f = t.kind === "lockup" ? 1 : 0.3,
			{ file, x, y } = made[t.name];
		inputs.push("-loop", "1", "-framerate", String(fps), "-t", d.toFixed(3), "-i", file);
		over.push(
			`[${i + 1}:v]format=rgba,fade=t=in:d=${f}:alpha=1,fade=t=out:st=${(d - f).toFixed(3)}:d=${f}:alpha=1,setpts=PTS+${t.at.toFixed(3)}/TB[t${i}]`,
		);
		over.push(`[${last}][t${i}]overlay=${x}:${y}:eof_action=pass:enable='between(t,${t.at.toFixed(3)},${t.until.toFixed(3)})'[o${i}]`);
		last = `o${i}`;
	});
	run("ffmpeg", [
		"-v",
		"error",
		"-y",
		"-i",
		clean,
		...inputs,
		"-i",
		`${name}.m4a`,
		"-filter_complex",
		over.join(";"),
		"-map",
		`[${last}]`,
		"-map",
		`${texts.length + 1}:a`,
		...x264(18),
		"-c:a",
		"copy",
		"-movflags",
		"+faststart",
		"-metadata",
		`title=${words.title}`,
		`${name}.mp4`,
	]);
	writeFileSync(`${name}.srt`, srt(p.lines));
	writeFileSync(`${name}.vtt`, vtt(p.lines));
	console.log(`ok ${name}.mp4 ${secsOf(`${name}.mp4`).toFixed(1)} s`);
}
