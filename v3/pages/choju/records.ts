// 鳥獣の捕獲記録の台帳（CSV）を読む。読み方と分け方は v2（apps/choju/choju.ts）と同じ。
type Row = Record<string, string>;
export interface Capture {
	/** 獣種（SPECIES の番号） */ kind: number;
	/** 利用区分（USES の番号） */ use: number;
	lon: number;
	lat: number;
	/** 20241207 */ day: number;
	time: string;
	/** 市区町村コード */ code: string;
	/** 座標の出所（ORIGINS の番号。0＝捕獲地点） */ origin: number;
	length: number | null;
	weight: number | null;
	receipt: string;
	/** 捕獲者の番号。捕獲地点でない所（送信位置・住所）の記録では空：同じ番号の人の、いつもの居場所が分かるため */ hunter: string;
}
export interface Town {
	code: string;
	pref: string;
	name: string;
}
export const SPECIES: [name: string, color: string][] = [
		["イノシシ", "#b4532a"],
		["シカ", "#2f6b55"],
		["サル", "#7a5aa6"],
		["タヌキ", "#8a7a3a"],
		["アナグマ", "#3f7fb0"],
		["ハクビシン", "#c0457a"],
		["アライグマ", "#d08a1a"],
		["ヌートリア", "#5a8a2a"],
		["鳥類", "#4a4f57"],
		["その他", "#9a9a9a"],
	],
	USES = ["ジビエ（施設搬入）", "食肉利用（自家消費など）", "廃棄（埋設・焼却）", "ジビエ用アプリで登録", "不明（処分方法が未記入）"],
	ORIGINS = ["捕獲地点", "送信位置", "補完住所"],
	/** 大分類：食肉にした物と、廃棄した物。処分方法の無い記録は後の方（Kenji 2026-10-14） */ GROUPS = [
		{ name: "ジビエ（食肉利用）", uses: [0, 1, 3], color: "#c0702a" },
		{ name: "捕獲（廃棄・不明）", uses: [2, 4], color: "#3f6fa8" },
	];
export const groupOf = (use: number): (typeof GROUPS)[number] => GROUPS.find((g) => g.uses.includes(use))!;

/** RFC 4180 の CSV（BOM・引用・引用の中の改行） */
export function readCSV(text: string): Row[] {
	const rows: string[][] = [[""]];
	let quoted = false;
	text = text.replace(/^\uFEFF/, "");
	for (let i = 0; i < text.length; i++) {
		const c = text[i],
			row = rows.at(-1)!;
		if (quoted) {
			if (c !== '"') row[row.length - 1] += c;
			else if (text[i + 1] === '"') {
				row[row.length - 1] += c;
				i++;
			} else quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === ",") row.push("");
		else if (c === "\n") rows.push([""]);
		else if (c !== "\r") row[row.length - 1] += c;
	}
	const [head = [], ...body] = rows.filter((r) => r.length > 1 || r[0]);
	return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const amount = (s: string): number | null => (s && Number.isFinite(+s) ? +s : null);
/** 読めない行は落とす */
export function capturesOf(rows: Row[]): Capture[] {
	return rows.flatMap((r) => {
		const kind = SPECIES.findIndex(([n]) => n === r["獣種"]),
			use = USES.indexOf(r["利用区分"]),
			lon = +r["経度"],
			lat = +r["緯度"],
			origin = Math.max(0, ORIGINS.indexOf(r["座標の出所"])),
			m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d:\d\d)/.exec(r.hkk_tm ?? "");
		if (kind < 0 || use < 0 || !m || !lon || !lat) return [];
		return {
			kind,
			use,
			lon,
			lat,
			day: +(m[1] + m[2] + m[3]),
			time: `${m[1]}/${m[2]}/${m[3]} ${m[4]}`,
			code: r["市区町村コード"],
			origin,
			length: amount(r.estimate_length),
			weight: amount(r.estimate_weight),
			receipt: r.receipt_no ?? "",
			hunter: origin ? "" : (r.hkk_user_id ?? ""),
		};
	});
}
/** 記録の在る市区町村（コードの順）。名前からは都道府県を除く */
export function townsOf(rows: Row[], captures: Capture[]): Town[] {
	const used = new Set(captures.map((c) => c.code));
	return rows
		.map((r) => ({
			code: r["市区町村コード"],
			pref: r["都道府県"],
			name: r["市区町村名"].replace(r["都道府県"], "") || r["市区町村名"],
		}))
		.filter((t) => used.has(t.code))
		.sort((a, b) => a.code.localeCompare(b.code));
}
