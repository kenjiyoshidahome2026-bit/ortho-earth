// 都道府県・市区町村のコード（v2 の packages/jp/src/codes.ts から、この頁が使う分）
export const PREFS: Record<string, string> = Object.fromEntries(
	"北海道 青森 岩手 宮城 秋田 山形 福島 茨城 栃木 群馬 埼玉 千葉 東京 神奈川 新潟 富山 石川 福井 山梨 長野 岐阜 静岡 愛知 三重 滋賀 京都 大阪 兵庫 奈良 和歌山 鳥取 島根 岡山 広島 山口 徳島 香川 愛媛 高知 福岡 佐賀 長崎 熊本 大分 宮崎 鹿児島 沖縄"
		.split(" ")
		.map((n, i) => [String(i + 1).padStart(2, "0"), n]),
);
/** 政令指定都市（20 市） */
export const DESIGNATED_CITIES = new Set(
	"01100 04100 11100 12100 14100 14130 14150 15100 22100 22130 23100 26100 27100 27140 28100 33100 34100 40100 40130 43100".split(" "),
);
/** 政令指定都市の区 → 市。区でなければ null */
export function wardParent(code: string): string | null {
	if (DESIGNATED_CITIES.has(code)) return null;
	let best: string | null = null,
		near = 40;
	for (const c of DESIGNATED_CITIES) {
		const d = +code - +c;
		if (c.slice(0, 2) === code.slice(0, 2) && d > 0 && d < near) {
			best = c;
			near = d;
		}
	}
	return best;
}
/** 市区町村 k が、集まり c（県の 2 桁・政令指定都市・特別区部 13100・その市区町村）に入るか */
export const belongsTo = (k: string, c: string): boolean =>
	k === c || (c === "13100" ? +k >= 13101 && +k <= 13123 : c.length === 2 ? k.startsWith(c) : wardParent(k) === c);
export const escHtml = (s: unknown): string =>
	String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
