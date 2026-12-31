// 選んだ建物の札：名前・高さ・出どころ。言葉と出どころの書き方は v2（unmap-equaltiles の pick.ts）と同じ。
import type { Building, Globe, SourceNote } from "../src/globe.ts";

/** 高いビルの名前の表（v2 と同じ物・60 m 以上のビルと 50 m 以上の煙突）。p＝足形の中の点 [経度, 緯度] */
export const NAMES = "https://r2.equaltiles.org/GIS/hpx/building-names/tokyo.json";
const NAMED_FROM = 45;
export interface Named {
	p: [number, number][];
	name?: string;
	names?: Record<string, string>;
	kind?: string;
}
export interface NameTable {
	local?: string;
	credit?: string;
	buildings: Named[];
}

/** 建物の形（三角形の列）に点が入る名前 */
export function findName(shape: Float64Array, table: NameTable): Named | null {
	let x0 = Infinity,
		y0 = Infinity,
		x1 = -Infinity,
		y1 = -Infinity;
	for (let i = 0; i < shape.length; i += 2) {
		x0 = Math.min(x0, shape[i]);
		x1 = Math.max(x1, shape[i]);
		y0 = Math.min(y0, shape[i + 1]);
		y1 = Math.max(y1, shape[i + 1]);
	}
	const inside = (x: number, y: number): boolean => {
		if (x < x0 || x > x1 || y < y0 || y > y1) return false;
		for (let i = 0; i < shape.length; i += 6) {
			const side = (a: number, b: number) =>
				(shape[i + b] - shape[i + a]) * (y - shape[i + a + 1]) - (shape[i + b + 1] - shape[i + a + 1]) * (x - shape[i + a]);
			const p = side(0, 2),
				q = side(2, 4),
				r = side(4, 0);
			if ((p > 0 && q > 0 && r > 0) || (p < 0 && q < 0 && r < 0)) return true;
		}
		return false;
	};
	return table.buildings.find((b) => b.p.some(([x, y]) => inside(x, y))) ?? null;
}
const label = (n: Named, lang: string, local?: string): string | undefined =>
	n.names?.[lang] ?? (lang === local ? n.name : n.names?.en) ?? n.name;

/** 札の中身。named＝名前の表で見つけた物 */
export function describe(
	b: Building,
	sources: Record<string, SourceNote>,
	t: (s: string) => string,
	lang: string,
	named: Named | null = null,
	table: NameTable | null = null,
): { title: string; from: string; full: string } {
	const text = (v: unknown): string => (typeof v === "string" ? v.trim() : ""),
		bridge = b.layer === "bridges3d";
	const name =
		text(b.props["name:" + lang]) ||
		(/^(ja|zh|ko)$/.test(lang) ? "" : text(b.props["name:en"])) ||
		text(b.props.name) ||
		(named && label(named, lang, table?.local));
	const title = name || t(bridge ? "Bridge" : named?.kind === "chimney" ? "Chimney" : "Building"),
		h = bridge ? 0 : Math.round(b.height ?? 0);
	const codes = text(b.props.source)
			.split("+")
			.filter((k) => k && k !== "unknown"),
		note = (k: string): SourceNote => (Object.hasOwn(sources, k) ? sources[k] : {});
	const short: Record<string, string> = {
			"tokyo-lidar": t("Tokyo point cloud"),
			gsi: t("GSI Japan"),
			plateau: "PLATEAU",
			osm: "OpenStreetMap",
		},
		by = new Map<string, string[]>();
	for (const k of codes) {
		const l = note(k).license ?? "";
		by.set(l, [...(by.get(l) ?? []), (Object.hasOwn(short, k) ? short[k] : note(k).name) ?? k]);
	} // 同じライセンスはまとめる
	return {
		title: title + (h >= 1 ? ` \u2066(${h} m)\u2069` : ""), // 右から書く言語でも、数と m の順を崩さない
		from: [...by].map(([l, n]) => n.join(" · ") + (l && (/^(ja|zh)$/.test(lang) ? `（${l}）` : ` (${l})`))).join(" · "),
		full: [...codes.map((k) => [note(k).name ?? k, note(k).license].filter(Boolean).join(" · ")), named && table?.credit]
			.filter(Boolean)
			.join("\n"),
	};
}

let table: Promise<NameTable | null> | null = null;
/** 名前の表（初めて要る時に読む）。読めなければ null で、次に呼ばれた時に読み直す */
export const loadNames = (): Promise<NameTable | null> =>
	(table ??= fetch(NAMES)
		.then(async (r) => {
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const b = await r.arrayBuffer(),
				h = new Uint8Array(b); // 置き場は gzip のまま返すことがある
			return JSON.parse(
				h[0] === 0x1f && h[1] === 0x8b
					? await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
					: new TextDecoder().decode(b),
			) as NameTable;
		})
		.catch(() => (table = null)));

/** online＝名前の表を見てよい（手元の束だけで動かす時は見ない） */
export function buildPick(box: HTMLElement, globe: Globe, words: Record<string, string>, lang: string, online: boolean): void {
	const t = (s: string) => words[s] ?? s,
		make = <K extends keyof HTMLElementTagNameMap>(tag: K, o: Partial<HTMLElementTagNameMap[K]>) =>
			Object.assign(document.createElement(tag), o);
	const title = make("b", {}),
		from = make("button", { type: "button", className: "from", title: t("Show the full credit"), ariaExpanded: "false" }),
		full = make("p", { hidden: true }),
		close = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	box.replaceChildren(title, from, full, close);
	const open = (on: boolean): void => {
		full.hidden = !on;
		from.ariaExpanded = String(on);
	};
	from.onclick = () => open(full.hidden === true);
	close.onclick = () => globe.unpick();
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !box.hidden && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
			e.preventDefault();
			globe.unpick();
		}
	});
	let now: Building | null = null;
	const show = (b: Building, named?: Named | null, names?: NameTable | null): void => {
		const d = describe(b, globe.buildingSources, t, lang, named, names);
		title.textContent = d.title;
		from.textContent = d.from;
		from.hidden = !d.from;
		full.textContent = d.full;
		box.hidden = false;
	};
	globe.on("pick", async (b) => {
		now = b;
		open(false);
		if (!b) {
			box.hidden = true;
			return;
		}
		show(b); // 名前の表を待たずに先に出す
		if (!online || b.props.name || (b.height ?? 0) < NAMED_FROM) return;
		const names = await loadNames(),
			named = names && findName(b.shape, names);
		if (named && now === b) show(b, named, names);
	});
}
