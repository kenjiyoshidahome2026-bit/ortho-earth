// 平面図を刷る：今の中心を真上から北を上に写し（globe.plan）、紙の寸法で組んで（page.ts）、見本を見せてから印刷か PDF に。
import "./panel.css";
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import { DPIS, SCALES, composePage, layoutFor, pdfFromCanvas, zoomForScale } from "./page.ts";
import { creditOf, save } from "./shot.ts";
import type { Words } from "./words.ts";

/** 紙の 1 インチに当てる CSS px。字の大きさが決まる（12 px の字が 2.3 mm）。写す画素の数の上限 */
const INCH = 130,
	PIXELS = 11e6;
export function print(globe: Globe, t: Words): void {
	const pick = (label: string, list: [string, string][], at: string): HTMLSelectElement => {
			const s = make("select", {}, ...list.map(([value, textContent]) => make("option", { value, textContent })));
			s.value = at;
			row.append(make("label", {}, make("span", { textContent: label }), s));
			return s;
		},
		row = make("div", { className: "acts" });
	const paper = pick(
			t("Paper"),
			[
				["a4", "A4"],
				["a3", "A3"],
			],
			"a4",
		),
		way = pick(
			t("Orientation"),
			[
				["landscape", t("Landscape")],
				["portrait", t("Portrait")],
			],
			"landscape",
		),
		scale = pick(
			t("Scale"),
			SCALES.map((s) => [String(s), `1:${s.toLocaleString("en")}`]),
			"25000",
		),
		dpi = pick(
			"dpi",
			DPIS.map((d) => [String(d), String(d)]),
			"240",
		);
	const title = make("input", { type: "text", maxLength: 40, value: t("Plan map (north up)") }),
		view = make("img", { alt: t("Print preview") }),
		note = make("p", {}),
		pdf = make("button", { type: "button", textContent: t("Save PDF") }),
		go = make("button", { type: "button", textContent: t("Print") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	note.setAttribute("role", "status");
	row.append(make("label", {}, make("span", { textContent: t("Title") }), title));
	const box = make(
		"dialog",
		{ className: "kit-card print", ariaLabel: t("Print plan map") },
		make("h2", { textContent: t("Print plan map (centered on current view, north up)") }),
		shut,
		row,
		make("div", { className: "sheet" }, view),
		note,
		make("div", { className: "acts" }, pdf, go),
	);
	const all = [paper, way, scale, dpi, title, pdf, go];
	let shot: Omit<Parameters<typeof composePage>[0], "title" | "attr" | "t"> | null = null,
		page: OffscreenCanvas | null = null,
		url = "",
		gone = false;
	const compose = async (): Promise<void> => {
		page = composePage({ ...shot!, t, attr: creditOf(globe), title: title.value.trim() || t("Plan map (north up)") });
		const b = await page.convertToBlob({ type: "image/png" });
		URL.revokeObjectURL(url);
		view.src = url = URL.createObjectURL(b);
	};
	/** 写している間は、選び直せない */
	const run = async (f: () => Promise<void>): Promise<void> => {
		for (const e of all) e.disabled = true;
		view.classList.add("busy");
		try {
			await f();
			note.textContent = "";
		} catch (e) {
			console.error(e);
			note.textContent = t("Failed to build the preview");
			page = null;
		} finally {
			for (const e of all) e.disabled = false;
			pdf.disabled = go.disabled = !page;
			view.classList.remove("busy");
		}
	};
	const draw = (): Promise<void> =>
		run(async () => {
			const layout = layoutFor(paper.value, way.value),
				{ inner } = layout,
				S = +scale.value,
				w = Math.round((inner.w / 25.4) * INCH),
				h = Math.round((w * inner.h) / inner.w),
				zoom = zoomForScale(S, inner.w, w);
			note.textContent = t("Rendering plan map… (camera z $1, waiting for tiles)", zoom.toFixed(1));
			const {
				canvas,
				corners: [nw, ne, sw, se],
			} = await globe.plan({ zoom, w, h, ratio: Math.min(2, Math.sqrt(PIXELS / (w * h))) });
			if (gone) return;
			shot = { screen: canvas, layout, S, corners: { nw, ne, sw, se }, dpi: +dpi.value };
			await compose();
		});
	paper.onchange = way.onchange = scale.onchange = () => void draw();
	dpi.onchange = () => {
		if (shot) {
			shot.dpi = +dpi.value;
			void run(compose);
		}
	};
	title.onchange = () => {
		if (shot) void run(compose);
	};
	pdf.onclick = () =>
		void run(async () =>
			save(
				await pdfFromCanvas(page!, shot!.layout.W, shot!.layout.H),
				`plan-map_1-${shot!.S}_${paper.value.toUpperCase()}_${new Date().toISOString().slice(0, 10)}.pdf`,
			),
		);
	go.onclick = () => {
		const f = make("iframe", { title: t("Print") });
		f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
		f.srcdoc = `<!doctype html><style>@page{size:${paper.value.toUpperCase()} ${way.value};margin:0}html,body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img>`;
		f.onload = () => {
			const im = f.contentDocument!.querySelector("img")!;
			im.onload = () => {
				f.contentWindow!.focus();
				f.contentWindow!.print();
				setTimeout(() => f.remove(), 60000);
			};
			im.src = url;
		};
		document.body.append(f);
	};
	shut.onclick = () => box.close();
	box.onclick = (e) => {
		if (e.target === box) box.close();
	};
	box.onclose = () => {
		gone = true;
		box.remove();
		setTimeout(() => URL.revokeObjectURL(url), 60000);
		document.getElementById("globe")?.focus({ preventScroll: true });
	};
	box.tabIndex = -1;
	document.body.append(box);
	box.showModal();
	box.focus();
	void draw();
}
