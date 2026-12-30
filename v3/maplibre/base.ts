// MapLibre の style（URL か、タイルの源を持つ物）を、V3 の地図の代わりに地面へ敷く。読んで描く形にそろえるのは drop/style.ts（使う時に読む）。
// 途中の書き換え（setPaintProperty など）は、同じコマの分をまとめて、敷き直す。
import type { Globe } from "../src/globe.ts";
import type { SourceSpec } from "./map.ts";
import type { Layer } from "./layers.ts";
import type { Desk } from "./protocol.ts";

export interface StyleDoc {
	version?: number;
	name?: string;
	sources?: Record<string, SourceSpec>;
	layers?: Layer[];
	sprite?: unknown;
	center?: [number, number];
	zoom?: number;
	bearing?: number;
	pitch?: number;
	[key: string]: unknown;
}
/** 地面へ敷く源か（GeoJSON は、上に描く層の側が持つ） */
export const laid = (s?: SourceSpec): boolean => !!s && s.type !== "geojson";
export class Base {
	private turn = 0;
	private lit: boolean;
	private wait: Promise<void> | null = null;
	private globe: Globe;
	private failed: (e: Error) => void;
	doc: StyleDoc;
	url: string;
	/** global-state の値 */ global: Record<string, unknown> = {};
	private desk: Desk;
	constructor(globe: Globe, failed: (e: Error) => void, doc: StyleDoc, url: string, desk: Desk) {
		this.desk = desk;
		this.globe = globe;
		this.lit = globe.light;
		globe.setLight(false); // style の色のまま（V3 の昼と夜を掛けない）
		this.failed = failed;
		this.doc = { ...doc, sources: { ...doc.sources }, layers: (doc.layers ?? []).map(own) };
		this.url = url;
	}
	get layers(): Layer[] {
		return this.doc.layers!;
	}
	get sources(): Record<string, SourceSpec> {
		return this.doc.sources!;
	}
	/** 書き換えた後に呼ぶ。続けて呼んでも、敷き直すのは 1 度 */
	change(): Promise<void> {
		return (this.wait ??= new Promise((done) => {
			setTimeout(() => {
				this.wait = null;
				void this.lay().then(done);
			});
		}));
	}
	private async lay(): Promise<void> {
		const mine = ++this.turn;
		try {
			const { fromDoc } = await import("../drop/style.ts"),
				used = new Set(this.layers.map((l) => l.source)),
				sources = Object.fromEntries(
					await Promise.all(
						Object.entries(this.sources)
							.filter(([id]) => used.has(id))
							.map(async ([id, s]) => [
								id,
								await this.desk.source(s, this.url).catch((e: Error) => {
									this.failed(new Error(`source ${id}: ${e.message}`));
									return s;
								}),
							]),
					),
				),
				o = await fromDoc(
					structuredClone({ ...this.doc, sources, layers: settled(this.layers, this.global) }) as never,
					this.url,
					true,
				);
			if (mine !== this.turn) return;
			this.globe.setMercator(o.tiles);
			for (const s of o.skipped) console.warn(`[maplibre] layer "${s.id}" (${s.type}) is not drawn: ${s.why}`);
		} catch (e) {
			if (mine === this.turn) this.failed(e as Error);
		}
	}
	destroy(): void {
		this.turn++;
		this.globe.setMercator(null);
		this.globe.setLight(this.lit);
	}
}
/** 式の ["global-state", 名前] を、今の値に置き換える */
function settled(v: unknown, global: Record<string, unknown>): unknown {
	if (Array.isArray(v)) return v[0] === "global-state" ? ["literal", global[v[1]] ?? null] : v.map((e) => settled(e, global));
	return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, e]) => [k, settled(e, global)])) : v;
}
export const own = (l: Layer): Layer => ({ ...l, paint: { ...l.paint }, layout: { ...l.layout } });
