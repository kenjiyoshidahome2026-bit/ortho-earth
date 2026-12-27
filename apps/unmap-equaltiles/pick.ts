// 画面から地名や建物を選ぶ（2026-12-08・Kenji「画面から地名や建物を選ぶ時」）。
// 押した所の地物は globe の map.queryRenderedFeatures が EqualTiles のタイルを取り直して当てる（core healpix-query.ts＝面が違っても隣のタイルを拾う・距離は楕円体の上の m）。
// ここは層を選び（文字の層＝地名・駅・道の名前と、建物）、一番上の 1 つを小さな札に出すだけ。何も無い所を押すと閉じる。DOM だけ（地図の型には触れない）
import type { NameLang } from "./style.ts";

interface Feat { properties?: Record<string, unknown> | null; layer?: { id?: string; type?: string; "source-layer"?: string } | null }
interface PickMap {
	on(ev: "click", layers: string[], cb: (e: { features: Feat[] }) => void): unknown;
	on(ev: "click", cb: (e: unknown) => void): unknown;
}

const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN; return Number.isFinite(n) ? n : null; };

/** 出どころの符号 → 名前とライセンス（建物の束の目録 index.json の sources） */
export type SourceTable = Record<string, { name?: string; license?: string }>;
/** 建物 1 棟の出どころとライセンスの行。"a+b"＝a と b から作った形。目録に無い符号はそのまま出す */
export const sourceLines = (source: unknown, table: SourceTable): string[] => typeof source !== "string" || !source ? [] : source.split("+").map(k => { const s = Object.hasOwn(table, k) ? table[k] : null; return [s?.name ?? k, s?.license].filter(Boolean).join(" · "); });

/** 札に出す中身（名前・種類・高さ・建物の出どころ）。出す物が無ければ null */
export function pickSummary(f: Feat, lang: NameLang, table: SourceTable = {}): { title: string; sub: string; src: string[] } | null {
	const p = f.properties || {}, bld = f.layer?.type === "fill-extrusion", what = f.layer?.["source-layer"] === "bridges3d" ? "Bridge" : "Building";
	const nm = (lang === "local" ? p.name : p["name:en"] ?? p.name) as unknown;
	const name = typeof nm === "string" && nm.trim() ? nm.trim() : null;
	if (!name && !bld) return null;
	const kind = typeof p.kind === "string" ? p.kind.replace(/_/g, " ") : typeof p.class === "string" ? p.class.replace(/_/g, " ") : "";
	const h = bld ? num(p.height) : null;
	const sub = [bld ? what : kind, h != null ? `${Math.round(h)} m` : ""].filter(Boolean).join(" · ");
	return { title: name ?? what, sub, src: bld ? sourceLines(p.source, table) : [] };
}

/** 押した所の地名・建物を札に出す。layers＝当てる層 id（文字の層と建物） */
export function mountPick(map: PickMap, host: HTMLElement, layers: string[], lang: () => NameLang, table: () => SourceTable = () => ({})): void {
	const card = document.createElement("div");
	card.id = "pick-card"; card.hidden = true; card.setAttribute("role", "status");
	card.innerHTML = `<button class="close" aria-label="Close">×</button><div class="t"></div><div class="s"></div><div class="src"></div>`;
	host.append(card);
	const close = (): void => { card.hidden = true; };
	card.querySelector(".close")!.addEventListener("click", close);
	let seq = 0;
	// 何も無い所を押した＝閉じる（層のイベントより先に同期で来る。当たれば後から開く）
	map.on("click", () => { seq++; close(); });
	map.on("click", layers, e => {
		const mine = seq;
		for (const f of e.features) {
			const s = pickSummary(f, lang(), table());
			if (!s) continue;
			if (mine !== seq) return;
			card.querySelector(".t")!.innerHTML = esc(s.title);
			card.querySelector(".s")!.innerHTML = esc(s.sub);
			card.querySelector(".src")!.innerHTML = s.src.map(esc).join("<br>");
			card.hidden = false;
			return;
		}
	});
}
