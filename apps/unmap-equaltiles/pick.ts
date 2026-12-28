// 画面から地名や建物を選ぶ（2026-12-08・Kenji「画面から地名や建物を選ぶ時」）。
// 押した所の地物は globe の map.queryRenderedFeatures が EqualTiles のタイルを取り直して当てる（core healpix-query.ts＝面が違っても隣のタイルを拾う・距離は楕円体の上の m）。
// ここは層を選び（文字の層＝地名・駅・道の名前と、建物）、一番上の 1 つを小さな札に出すだけ。何も無い所を押すと閉じる。DOM だけ（地図の型には触れない）
import { t, getLang } from "@ortho-earth/globe/i18n.js";   // 決まった言葉だけ 26 言語（頁の辞書 i18n/pages/unmap-equaltiles.json）。建物の名前は訳さない
import type { NameLang } from "./style.ts";

interface Feat { geometry?: unknown;  properties?: Record<string, unknown> | null; layer?: { id?: string; type?: string; "source-layer"?: string } | null }
interface PickMap {
	on(ev: "click", layers: string[], cb: (e: { features: Feat[] }) => void): unknown;
	on(ev: "click", cb: (e: unknown) => void): unknown;
}

const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN; return Number.isFinite(n) ? n : null; };

/** 出どころの符号 → 名前とライセンス（建物の束の目録 index.json の sources） */
export type SourceTable = Record<string, { name?: string; license?: string }>;
/** 出どころの符号の列。unknown＝出どころの印が無い棟に束が付ける符号＝札には何も出さない */
const codes = (source: unknown): string[] => typeof source !== "string" ? [] : source.split("+").filter(k => k && k !== "unknown");
/** 建物 1 棟の出どころとライセンスの行。"a+b"＝a と b から作った形。目録に無い符号はそのまま出す */
export const sourceLines = (source: unknown, table: SourceTable): string[] => codes(source).map(k => { const s = Object.hasOwn(table, k) ? table[k] : null; return [s?.name ?? k, s?.license].filter(Boolean).join(" · "); });

/** 出どころの短い名前（札は 1 行・正式な文は押すと出る）。無い符号は目録の名前のまま */
const shortName = (k: string): string | null => k === "tokyo-lidar" ? t("Tokyo point cloud") : k === "gsi" ? t("GSI Japan") : k === "plateau" ? "PLATEAU" : k === "osm" ? "OpenStreetMap" : null;
/** 出どころを 1 行に：同じライセンスはまとめる＝「A · B (CC BY 4.0)」 */
export function shortSource(source: unknown, table: SourceTable): string {
	const by = new Map<string, string[]>();
	for (const k of codes(source)) { const s = Object.hasOwn(table, k) ? table[k] : null, lic = s?.license ?? "", n = shortName(k) ?? s?.name ?? k; (by.get(lic) ?? by.set(lic, []).get(lic)!).push(n); }
	return [...by].map(([lic, ns]) => ns.join(" · ") + (!lic ? "" : /^(ja|zh)/.test(getLang()) ? `（${lic}）` : ` (${lic})`)).join(" · ");
}

/** 札に出す中身（名前・種類・高さ・建物の出どころ）。出す物が無ければ null。short＝出どころの短い 1 行・src＝正式な文 */
export function pickSummary(f: Feat, lang: NameLang, table: SourceTable = {}): { title: string; sub: string; short: string; src: string[] } | null {
	const p = f.properties || {}, bld = f.layer?.type === "fill-extrusion", bridge = f.layer?.["source-layer"] === "bridges3d", what = bridge ? t("Bridge") : p.structure === "chimney" ? t("Chimney") : t("Building");
	const nm = (lang === "local" ? p.name : p["name:en"] ?? p.name) as unknown;
	const name = typeof nm === "string" && nm.trim() ? nm.trim() : null;
	if (!name && !bld) return null;
	const kind = typeof p.kind === "string" ? p.kind.replace(/_/g, " ") : typeof p.class === "string" ? p.class.replace(/_/g, " ") : "";
	const h = bld && !bridge ? num(p.height) : null;
	// 建物は 2 行：「名前か種類 (235 m)」と出どころ（2026-12-28 Kenji「ぐらいの感じで」）。高さは \u2066…\u2069 で囲む＝右から書く言語でも数と m の順が崩れない
	return { title: (name ?? what) + (h != null && h >= 1 ? ` \u2066(${Math.round(h)} m)\u2069` : ""), sub: bld ? "" : kind, short: bld ? shortSource(p.source, table) : "", src: bld ? sourceLines(p.source, table) : [] };
}

/** 棟の名前と種類を別の表から引く口（building-names.ts）。無ければ null */
export type NameOf = (f: Feat, lang: NameLang) => Promise<{ name: string | null; kind?: string; credit: string } | null>;
/** 押した所の地名・建物を札に出す。layers＝当てる層 id（文字の層と建物） */
export function mountPick(map: PickMap, host: HTMLElement, layers: string[], lang: () => NameLang, table: () => SourceTable = () => ({}), nameOf: NameOf | null = null): void {
	const card = document.createElement("div");
	card.id = "pick-card"; card.hidden = true; card.setAttribute("role", "status");
	card.innerHTML = `<button class="close" aria-label="Close">×</button><div class="t"></div><div class="s"></div><button class="src"></button><div class="full" hidden></div>`;
	const srcEl = card.querySelector<HTMLElement>(".src")!, full = card.querySelector<HTMLElement>(".full")!;
	srcEl.title = t("Show the full credit"); srcEl.setAttribute("aria-expanded", "false");
	srcEl.addEventListener("click", () => { full.hidden = !full.hidden; srcEl.setAttribute("aria-expanded", String(!full.hidden)); });
	host.append(card);
	const close = (): void => { card.hidden = true; };
	card.querySelector(".close")!.addEventListener("click", close);
	let seq = 0;
	// 何も無い所を押した＝閉じる（層のイベントより先に同期で来る。当たれば後から開く）
	map.on("click", () => { seq++; close(); });
	map.on("click", layers, async e => {
		const mine = seq;
		for (const f of e.features) {
			const s = pickSummary(f, lang(), table());
			if (!s) continue;
			if (mine !== seq) return;
			const show = (s: NonNullable<ReturnType<typeof pickSummary>>, credit = ""): void => {
				card.querySelector(".t")!.innerHTML = esc(s.title);
				card.querySelector(".s")!.innerHTML = esc(s.sub);
				srcEl.innerHTML = esc(s.short); full.innerHTML = [...s.src, credit].filter(Boolean).map(esc).join("<br>"); full.hidden = true; srcEl.setAttribute("aria-expanded", "false");
				card.hidden = false;
			};
			show(s);   // 名前の表を待たずに先に出す
			if (nameOf && f.layer?.type === "fill-extrusion" && !f.properties?.name) {
				const n = await nameOf(f, lang()).catch(() => null);
				const named = n && mine === seq ? pickSummary({ ...f, properties: { ...f.properties, structure: n.kind, ...(n.name ? { name: n.name, "name:en": n.name } : {}) } }, lang(), table()) : null;
				if (named) show(named, n!.credit);
			}
			return;
		}
	});
}
