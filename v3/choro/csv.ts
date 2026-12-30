// CSV を国に結び付ける（v2 の packages/equal/src/csvjoin.ts と同じ読み方）。どの列が国かは聞かない：国の記号か名前に一番多く当たる列を使う。
import type { How, Value } from "./classes.ts";

/** UTF-8 で読めなければ Shift_JIS（日本語版の Excel や e-Stat の CSV） */
export function textOf(b: BufferSource): string {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(b, { stream: true }); // 頭だけを読む時、最後の字が途中で切れていてもよい
	} catch {
		return new TextDecoder("shift_jis").decode(b);
	}
}
/** 行の並び（空の行は落とす）。区切りは、1 行目に一番多い , タブ ; */
export function rowsOf(text: string): { rows: string[][]; mark: string } {
	const head = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, ""),
		mark = [",", "\t", ";"].reduce((a, d) => (head.split(d).length > head.split(a).length ? d : a)),
		rows: string[][] = [];
	let row: string[] = [],
		cell = "",
		quoted = false;
	const next = (): void => {
		row.push(cell);
		cell = "";
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c !== '"') cell += c;
			else if (text[i + 1] === '"') cell += text[++i];
			else quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === mark) next();
		else if (c === "\n") {
			next();
			rows.push(row);
			row = [];
		} else if (c !== "\r") cell += c;
	}
	if (cell || row.length) {
		next();
		rows.push(row);
	}
	return { rows: rows.filter((r) => r.some((c) => c.trim())), mark };
}
const PLACES =
	/^(lon|lng|long|longitude|経度|x|x座標|東経|lon_dd|x_coord|wkt|geometry|geom|the_geom|shape|図形|wkt_geom)$|^\s*(MULTI)?(POINT|LINESTRING|POLYGON)\s*Z?\s*\(/i;
/** 場所の列（緯度と経度か、WKT）が在る＝点や面として開く CSV */
export const placed = (text: string): boolean =>
	rowsOf(text.slice(0, 1e5))
		.rows.slice(0, 2)
		.some((r) => r.some((c) => PLACES.test(c.trim())));

const plain = (s: string): string =>
	s
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/&/g, "and")
		.replace(/[^\p{L}\p{N}]/gu, "");
const keyOf = (v: unknown): string => {
	const s = String(v ?? "").trim();
	return /^\d+$/.test(s) ? String(+s) : plain(s);
};
/** 国の記号と名前 → 番号。同じ綴りなら、記号が先・前の国が先 */
export function indexOf(list: { codes: unknown[]; names: unknown[] }[]): Map<string, number> {
	const out = new Map<string, number>();
	for (const what of ["codes", "names"] as const)
		list.forEach((n, i) => {
			for (const v of n[what]) {
				const k = keyOf(v);
				if (k && !out.has(k)) out.set(k, i);
			}
		});
	return out;
}
/** ; で区切る CSV は欧州の書き方（小数点が , ）。% と桁の区切りは読み飛ばす */
function numberOf(v: string | undefined, euro: boolean): number | null {
	const s = (v ?? "").replace(/[\s%]/g, ""),
		n = euro ? s.replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".") : s.replace(/,/g, "");
	return n && Number.isFinite(+n) ? +n : null;
}
export interface Column {
	at: number;
	name: string;
	numeric: boolean;
}
export interface Table {
	name: string;
	/** 国の列の名前 */ by: string;
	total: number;
	matched: number;
	/** 国に当たらなかった行 */ missed: string[];
	columns: Column[];
	/** 初めに塗る列 */ first: Column;
	/** 国の番号 → 値 */ read(c: Column): Map<number, number | string>;
}
/** 国の列が無い・値の列が無い時は、訳せる言葉で投げる */
export function join(name: string, text: string, index: Map<string, number>): Table {
	const { rows: all, mark } = rowsOf(text),
		euro = mark === ";",
		count = new Map<number, number>();
	// 見出しの前の前置き（世界銀行の "Data Source" など）は飛ばす：一番多い列数を持つ、最初の行が見出し
	for (const r of all.slice(0, 50)) count.set(r.length, (count.get(r.length) ?? 0) + 1);
	const width = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0,
		top = all.findIndex((r) => r.length >= width),
		head = (all[top] ?? []).map((c, i) => c.trim() || `${i + 1}`),
		rows = all.slice(top + 1),
		hits = head.map((_, c) => rows.filter((r) => index.has(keyOf(r[c]))).length),
		most = Math.max(0, ...hits),
		by = hits.indexOf(most);
	if (most < 2) throw new Error("No column matches country codes or names");
	const where = rows.map((r) => index.get(keyOf(r[by])) ?? -1),
		filled: number[] = [];
	const columns = head.flatMap((name, at): Column[] => {
		const v = at === by ? [] : rows.flatMap((r, i) => (where[i] >= 0 && r[at]?.trim() ? [r[at].trim()] : [])),
			n = v.filter((s) => numberOf(s, euro) !== null).length,
			numeric = n >= v.length * 0.7;
		if (!v.length || (!numeric && new Set(v).size > 20)) return [];
		filled.push(numeric ? n + rows.length : v.length); // 数の列が先
		return [{ at, name, numeric }];
	});
	if (!columns.length) throw new Error("There is no column with values to color by");
	const missed = rows.flatMap((r, i) => (where[i] < 0 && r[by]?.trim() ? [r[by].trim()] : []));
	return {
		name,
		by: head[by],
		total: rows.length,
		matched: where.filter((i) => i >= 0).length,
		missed,
		columns,
		first: columns[filled.lastIndexOf(Math.max(...filled))], // 同じ数なら右＝新しい年
		read(c) {
			const out = new Map<number, number | string>();
			rows.forEach((r, i) => {
				const v = c.numeric ? numberOf(r[c.at], euro) : r[c.at]?.trim() || null;
				if (where[i] >= 0 && v !== null && !out.has(where[i])) out.set(where[i], v);
			});
			return out;
		},
	};
}
/** 値の形で、分け方を選ぶ：正と負が在れば 0 を真ん中に、3 桁より広ければ桁で、ほかは同じ数ずつ */
export function howFor(values: Value[]): How {
	const v = values.filter((x) => x !== null);
	if (v.some((x) => typeof x === "string")) return "kinds";
	const low = Math.min(...(v as number[])),
		high = Math.max(...(v as number[]));
	return low < 0 && high > 0 ? "diverging" : low > 0 && high / low >= 1000 ? "log" : "quantile";
}
