// 点群の置き場：静岡県が AWS に置く図郭ごとの ZIP（一覧は S3 に直に尋ねる＝県が足した物もそのまま出る）と、前もって COPC に変えた分（Hugging Face）。
export const S3 = "https://virtual-shizuoka.s3.ap-northeast-1.amazonaws.com/",
	HF = "https://huggingface.co/datasets/KenjiYoshida/shizuoka-pointcloud/resolve/main/";
export interface Sheet {
	/** 図郭の番号（"ND7794"） */ code: string;
	url: string;
	size: number;
	/** 要る所だけを読める */ copc: boolean;
}
/** ListObjectsV2 の答え（XML）を読む */
export const parseList = (x: string): { dirs: string[]; files: { key: string; size: number }[]; next: string | null } => ({
	dirs: [...x.matchAll(/<CommonPrefixes><Prefix>([^<]*)<\/Prefix><\/CommonPrefixes>/g)].map((m) => m[1]),
	files: [...x.matchAll(/<Contents><Key>([^<]*)<\/Key>.*?<Size>(\d+)<\/Size>.*?<\/Contents>/gs)]
		.map((m) => ({ key: m[1], size: +m[2] }))
		.filter((f) => /\.zip$/i.test(f.key)),
	next: /<IsTruncated>true</.test(x) ? (/<NextContinuationToken>([^<]*)</.exec(x)?.[1] ?? null) : null,
});
async function list(prefix: string): Promise<{ dirs: string[]; files: { key: string; size: number }[] }> {
	const dirs: string[] = [],
		files: { key: string; size: number }[] = [];
	for (let next: string | null = ""; next !== null;) {
		const r = await fetch(
			`${S3}?list-type=2&delimiter=/&prefix=${encodeURIComponent(prefix)}${next && `&continuation-token=${encodeURIComponent(next)}`}`,
			{ credentials: "omit" },
		);
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		const l = parseList(await r.text());
		dirs.push(...l.dirs);
		files.push(...l.files);
		({ next } = l);
	}
	return { dirs, files };
}
const last = (p: string): string => p.replace(/\/$/, "").split("/").pop()!;
/** その計測の区画（4 km × 3 km）：番号（"ND77"）→ 置き場 */
export async function blocksOf(set: string): Promise<Map<string, string>> {
	const rows = await list(`${set}/08/`),
		deep = await Promise.all(rows.dirs.map((d) => list(d)));
	return new Map(deep.flatMap((l, i) => l.dirs.map((d) => [(last(rows.dirs[i]) + last(d)).toUpperCase(), d] as const)));
}
let index: Promise<Record<string, Record<string, number>>> | null = null;
/** 区画の中の図郭 */
export async function sheetsOf(set: string, dir: string): Promise<Sheet[]> {
	index ??= fetch(`${HF}index.json`, { credentials: "omit" }).then(
		async (r) => (r.ok ? (((await r.json()) as { sets?: Record<string, Record<string, number>> }).sets ?? {}) : {}),
		() => ({}),
	);
	const [{ files }, ready] = await Promise.all([list(dir), index]);
	return files.flatMap(({ key, size }) => {
		const name = last(key)
				.replace(/\.zip$/i, "")
				.toUpperCase(),
			code = /^08([A-T][A-H]\d{4})$/.exec(name)?.[1],
			made = ready[set]?.[name];
		if (!code) return [];
		return made
			? { code, url: `${HF}${set}/${name}.copc.laz`, size: made, copc: true }
			: { code, url: S3 + key.split("/").map(encodeURIComponent).join("/"), size, copc: false };
	});
}
