// 升に入れる形の出典とライセンス。升のタイルは OpenStreetMap の建物と木を含む＝ODbL 1.0 で配る。その升へ混ぜてよいかを、公開の前に見分ける。
//   ok＝混ぜてよい・ask＝人が確かめてから・stop＝混ぜない（別の束にする）
//   ask の CC BY 4.0：OSM の財団は、権利者の許可なしに ODbL と混ぜられないとしている（https://osmfoundation.org/wiki/Licence/Licence_Compatibility）。法律の判断はここではしない＝人に見せて止まる
import type { TileEdits } from "./edits.ts";

export const TILE_LICENSE = "ODbL-1.0";
export type Verdict = "ok" | "ask" | "stop";
export const LICENSES = {
	own: { name: "自作（自分に権利がある）", verdict: "ok" }, "ODbL-1.0": { name: "ODbL 1.0（選べる場合も）", verdict: "ok" }, "ODC-By-1.0": { name: "ODC-By 1.0", verdict: "ok" }, "CC0-1.0": { name: "CC0・パブリックドメイン", verdict: "ok" },
	"CC-BY-4.0": { name: "CC BY 4.0", verdict: "ask" }, "CC-BY-SA": { name: "CC BY-SA", verdict: "stop" }, "NC-ND": { name: "非営利だけ・改変禁止", verdict: "stop" }, unknown: { name: "分からない", verdict: "stop" },
} as const satisfies Record<string, { name: string; verdict: Verdict }>;
export type LicenseId = keyof typeof LICENSES;
export const isLicense = (x: unknown): x is LicenseId => typeof x === "string" && Object.hasOwn(LICENSES, x);
/** 1 つの出どころ：何棟に使ったか */
export interface SourceUse { source: string; license: LicenseId; verdict: Verdict; count: number }

/** 編集に入った、外から来た形の出どころ。手で直しただけの棟は元のタイルのままなので入らない */
export function sourceUses(e: TileEdits): SourceUse[] {
	const by = new Map<string, SourceUse>();
	for (const it of Object.values(e.items)) {
		if (!it.mesh || (!it.source && !it.license)) continue; const license = it.license ?? "unknown", source = it.source ?? "", k = `${license}|${source}`, u = by.get(k);
		if (u) u.count++; else by.set(k, { source, license, verdict: LICENSES[license].verdict, count: 1 });
	}
	return [...by.values()];
}
/** 混ぜられない出どころがあれば、訳を投げる */
export function stopMixed(name: string, uses: readonly SourceUse[]): void {
	const bad = uses.filter(u => u.verdict === "stop"); if (!bad.length) return;
	throw new Error(`タイル ${name} には、OpenStreetMap の建物（ODbL）と混ぜられない形があります：${bad.map(u => `${u.source || "出典の記入なし"}（${LICENSES[u.license].name}・${u.count} 棟）`).join("、")}。その棟の編集を取り消すか、ライセンスを確かめて読み込み直してください`);
}
