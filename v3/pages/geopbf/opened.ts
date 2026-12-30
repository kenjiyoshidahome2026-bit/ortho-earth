// 開いたファイル 1 つの面：地球儀に描き、属性の表を見せ、14 の形式で書き出す。変換の頁（/v3/geopbf）と、公開データの目録（/v3/gishub）で使う。
import { fit } from "../../drop/zone.ts";
import { table } from "../../edit/table.ts";
import { make } from "../../part/index.ts";
import type { Field, OverlayStyle } from "../../src/overlay.ts";
import { beside } from "../page.ts";
import type { Page } from "../page.ts";
import type { Answer, Ask, Options, Reading } from "./convert.worker.ts";
import { WRITE } from "./formats.ts";
import "./geopbf.css";

/** 開く時の望み。name＝面の題・style と fields＝描き方と、札に出す属性 */
export interface Wants extends Reading {
	name?: string;
	credit?: string;
	style?: OverlayStyle;
	fields?: Field[];
}
export interface Opened {
	/** 盤に入れる面・進み・知らせ */ parts: [HTMLElement, HTMLElement, HTMLElement];
	open(from: File | string, o?: Wants): void;
}
export const button = (text: string, f: () => unknown, title = ""): HTMLButtonElement => {
	const b = make("button", { type: "button", textContent: text, title });
	b.onclick = () => void f();
	return b;
};
/** on.open＝開けた（渡す箱に、頁が自分の物を足せる）・on.done＝閉じた */
export function openedFile({ globe, t }: Pick<Page, "globe" | "t">, on: { open(extra: HTMLElement): void; done(): void }): Opened {
	const worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" }),
		send = (a: Ask): void => worker.postMessage(a),
		note = make("output", { id: "note" }),
		bar = make("progress", { max: 1, hidden: true }),
		extra = make("div", {});
	const name = make("h2", {}),
		about = make("p", { className: "dim" }),
		check = (label: string): HTMLInputElement => {
			const c = make("input", { type: "checkbox" });
			options.append(make("label", {}, c, label));
			return c;
		},
		options = make("div", { className: "options" }),
		gz = check(t("gzip")),
		kml = check(t("KML instead of KMZ")),
		kml23 = check(t("KML 2.3 (OGC) instead of 2.2")),
		encoding = make("select", {}, ...["utf8", "shift_jis"].map((v) => make("option", { value: v, textContent: v }))),
		zoom = make("input", { type: "number", min: "0", max: "18", value: "14" }),
		targets = make(
			"div",
			{ className: "chips" },
			...WRITE.map((w) =>
				button(
					w.name,
					() => {
						busy(true);
						const o: Options = {
							gz: !!w.gz && gz.checked,
							kmz: !kml.checked,
							kmlVersion: kml23.checked ? "2.3" : "2.2",
							encoding: encoding.value,
							maxZoom: Math.max(0, Math.min(18, Math.round(+zoom.value) || 14)),
						};
						send({ write: w.key, ...o });
					},
					[w.ext, w.title].filter(Boolean).join(" · "),
				),
			),
		),
		tableButton = button(t("Property table"), () => {
			busy(true);
			send({ table: true });
		}),
		opened = make(
			"div",
			{ hidden: true },
			name,
			about,
			make("div", { className: "chips" }, tableButton, button(t("Done"), done)),
			extra,
			make("h2", { textContent: t("Download as") }),
			targets,
			options,
		);
	options.append(make("label", {}, t("Shapefile text encoding"), encoding), make("label", {}, t("PMTiles max zoom"), zoom));
	let wants: Wants = {},
		title = "";
	const busy = (on: boolean): void => {
		bar.hidden = !on;
		bar.removeAttribute("value");
		for (const b of [...targets.children, tableButton]) (b as HTMLButtonElement).disabled = on;
		if (on) note.textContent = "";
	};
	function open(from: File | string, o: Wants = {}): void {
		wants = o;
		globe.setLocal(null);
		busy(true);
		note.textContent = t("Loading: $1 …", typeof from === "string" ? from.split("/").pop()! : from.name);
		extra.replaceChildren();
		send({ open: from, by: o.style?.by, format: o.format, crs: o.crs, as: o.as });
	}
	function done(): void {
		globe.setLocal(null);
		opened.hidden = true;
		note.textContent = "";
		on.done();
	}
	const show = async (rows: unknown[][]): Promise<void> => {
		const [keys, ...list] = rows,
			count = make("span", { className: "dim" }),
			query = make("input", { type: "search", ariaLabel: t("Property table") }),
			box = make("div", { className: "box" }),
			close = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
			d = make("dialog", { id: "table" }, make("header", {}, make("b", { textContent: title }), count, query, close), box);
		document.body.append(d);
		d.showModal();
		const l = await table(box, {
			columns: keys.map((k, index) => ({
				label: String(k),
				index,
				width: 150,
				numeric: list.every((r) => r[index] == null || r[index] === "" || typeof r[index] === "number"),
			})),
			rows: list,
			rowHeight: 26,
			onRowClick: () => {},
			onCountChange: ({ total, shown }: { total: number; shown: number }) =>
				(count.textContent = shown === total ? total.toLocaleString() : `${shown.toLocaleString()} / ${total.toLocaleString()}`),
		} as never);
		query.oninput = () => l.setQuery?.(query.value);
		close.onclick = () => d.close();
		d.onclose = () => {
			l.destroy?.();
			d.remove();
		};
	};
	worker.onmessage = ({ data }: MessageEvent<Answer>) => {
		if (data.type === "share") return void (bar.value = data.share);
		busy(false);
		if (data.type === "error") return void (note.textContent = t("Failed to load: $1", data.message));
		if (data.type === "table") return void show(data.rows);
		if (data.type === "file") {
			const a = make("a", { href: URL.createObjectURL(data.file), download: data.name });
			a.click();
			setTimeout(() => URL.revokeObjectURL(a.href), 60000);
			note.textContent = `✓ ${data.name} · ${data.file.size.toLocaleString()} bytes`;
			if (data.cut)
				note.textContent += ` · ${data.cut} geometries are longer than one Excel cell can hold and were left empty (use CSV for them).`;
			return;
		}
		name.textContent = title = wants.name || data.name;
		about.textContent = [data.count.toLocaleString(), data.kinds.join(" / "), `GeoPBF ${data.bytes.toLocaleString()} bytes`].join(
			" · ",
		);
		note.textContent = "";
		opened.hidden = false;
		on.open(extra);
		if (!data.local) return;
		const { style, fields, credit } = wants;
		globe.setLocal({
			...data.local,
			style: { ...data.local.style, ...style },
			...(fields && { fields }),
			...(credit && { credit }),
		});
		void globe.flyTo(beside(fit(data.box ?? data.local.bounds, Math.max(320, innerWidth - 420), innerHeight)));
	};
	worker.onerror = (e) => {
		busy(false);
		note.textContent = t("Failed to load: $1", e.message ?? "");
	};
	return { parts: [opened, bar, note], open };
}
