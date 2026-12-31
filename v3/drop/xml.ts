// 小さい XML の読み手（worker には DOMParser が無い）。1 回なめるだけで、名前空間・CDATA・コメント・逃がし記号・文字コードを XML の決まりどおりに読む。
export interface Tag {
	/** 名前。名前空間は name(uri) が決めた頭に置き換わる */ name: string;
	at: Record<string, string>;
	text: string;
	kids: Tag[];
	up: Tag | null;
}
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export const plain = (s: string): string =>
	s.includes("&")
		? s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w{2,4}));/gi, (all, x, d, n) => {
				if (n) return NAMED[n] ?? all;
				const c = x ? parseInt(x, 16) : Number(d);
				return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : all;
			})
		: s;
/** 文字コード：BOM か、XML 宣言の encoding（無ければ UTF-8） */
export function textIn(b: Uint8Array): string {
	const head = new TextDecoder("latin1").decode(b.subarray(0, 200)),
		wide =
			b[0] === 0xff || (b[0] === 0x3c && b[1] === 0)
				? "utf-16le"
				: b[0] === 0xfe || (b[0] === 0 && b[1] === 0x3c)
					? "utf-16be"
					: null,
		named = b[0] === 0xef ? null : /^\s*<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(head)?.[1];
	for (const label of [wide ?? named ?? "utf-8", "utf-8"])
		try {
			return new TextDecoder(label).decode(b);
		} catch {
			/* 知らない文字コードの名前 */
		}
	return "";
}
const NAME = /[^\s/>=]+/y,
	ATTR = /\s*([^\s/>=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
/** name＝名前空間の URI（無ければ ""）と、接頭辞 → 名前の頭（null＝知らない名前空間）。keep＝閉じた札を、親の子に残すか */
export function readXML(src: string, name: (uri: string | undefined, prefix: string) => string | null, keep: (t: Tag) => boolean): Tag {
	const root: Tag = { name: "", at: {}, text: "", kids: [], up: null };
	let spaces: Record<string, string> = {},
		now = root,
		i = 0;
	const stack: { raw: string; spaces: Record<string, string> }[] = [],
		skip = (end: string, from: number): number => {
			const e = src.indexOf(end, from);
			return e < 0 ? src.length : e + end.length;
		},
		shut = (): void => {
			const t = now;
			now = t.up!;
			({ spaces } = stack.pop()!);
			if (keep(t)) now.kids.push(t);
		};
	while (i < src.length) {
		const o = src.indexOf("<", i);
		if (o < 0) break;
		if (o > i) now.text += plain(src.slice(i, o));
		if (src.startsWith("<!--", o)) i = skip("-->", o + 4);
		else if (src.startsWith("<![CDATA[", o)) {
			const e = src.indexOf("]]>", o + 9);
			now.text += src.slice(o + 9, e < 0 ? undefined : e);
			i = e < 0 ? src.length : e + 3;
		} else if (src[o + 1] === "?") i = skip("?>", o + 2);
		else if (src[o + 1] === "!") {
			// DOCTYPE。中の宣言（実体など）は使わない
			const a = src.indexOf("[", o),
				b = src.indexOf(">", o);
			i = a >= 0 && a < b ? skip(">", skip("]", a) - 1) : skip(">", o);
		} else if (src[o + 1] === "/") {
			const e = src.indexOf(">", o),
				raw = src.slice(o + 2, e < 0 ? undefined : e).trim();
			i = e < 0 ? src.length : e + 1;
			// 閉じ忘れの札は、外側の札が閉じた時に閉じる。始まりの無い閉じ札は読み飛ばす
			let k = stack.length - 1;
			while (k >= 0 && stack[k].raw !== raw) k--;
			if (k >= 0) while (stack.length > k) shut();
		} else {
			NAME.lastIndex = o + 1;
			const raw = NAME.exec(src)?.[0];
			if (!raw) {
				now.text += "<";
				i = o + 1;
				continue;
			}
			const at: Record<string, string> = {};
			let p = NAME.lastIndex,
				own = spaces;
			for (;;) {
				ATTR.lastIndex = p;
				const m = ATTR.exec(src);
				if (!m) break;
				p = ATTR.lastIndex;
				const v = plain(m[2] ?? m[3]);
				if (m[1] === "xmlns" || m[1].startsWith("xmlns:")) own = { ...own, [m[1].slice(6)]: v };
				else at[m[1]] = v;
			}
			const e = src.indexOf(">", p),
				c = raw.indexOf(":"),
				prefix = c < 0 ? "" : raw.slice(0, c),
				head = name(own[prefix], prefix);
			if (e < 0) break;
			const t: Tag = { name: head === null ? "?" + raw : head + raw.slice(c + 1), at, text: "", kids: [], up: now };
			stack.push({ raw, spaces });
			spaces = own;
			now = t;
			i = e + 1;
			if (src[e - 1] === "/") shut();
		}
	}
	while (stack.length) shut();
	return root;
}
export const kid = (t: Tag | null | undefined, ...names: string[]): Tag | null => t?.kids.find((k) => names.includes(k.name)) ?? null;
export const kids = (t: Tag | null | undefined, ...names: string[]): Tag[] => t?.kids.filter((k) => names.includes(k.name)) ?? [];
/** 子の字。無いか空なら null */
export const word = (t: Tag | null | undefined, ...names: string[]): string | null => kid(t, ...names)?.text.trim() || null;
export const amount = (t: Tag | null | undefined, ...names: string[]): number | null => {
	const s = word(t, ...names),
		n = Number(s);
	return s !== null && Number.isFinite(n) ? n : null;
};
/** xsd:boolean */
export const yes = (t: Tag | null | undefined, name: string, or: boolean): boolean => {
	const s = word(t, name);
	return s === null ? or : /^(1|true)$/i.test(s);
};
