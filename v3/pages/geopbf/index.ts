// GIS ファイルの変換（v2 の /geopbf）：落とす → 地球儀で確かめる → 別の形式で書き出す。全部この端末の中で済み、ファイルは外へ出ない。
import { make } from "../../part/index.ts";
import { buildPanel, share, startPage, wholeEarth } from "../page.ts";
import type { Page } from "../page.ts";
import { asset } from "../../src/home.ts";
import { ACCEPT, READ, WRITE } from "./formats.ts";
import { button, openedFile } from "./opened.ts";

interface Sample {
	description: string;
	target: string;
	attribution: string;
	license: string;
}
function converter({ globe, t }: Page): void {
	globe.setLight(false); // 夜の側でも、形が見えるように
	const picker = make("input", { type: "file", hidden: true }),
		pick = (accept: string): void => {
			picker.accept = accept;
			picker.click();
		};
	// ---- 開く前の面
	const url = make("input", { type: "url", placeholder: "https://…" }),
		filter = make("input", { type: "search", placeholder: t("Search sample data…") }),
		samples = make("div", { className: "samples" }),
		chips = (list: { name: string; title?: string; ext: string | string[] }[], press?: (i: number) => void): HTMLElement =>
			make(
				"div",
				{ className: "chips" },
				...list.map((f, i) => {
					const title = [f.title, [f.ext].flat().join(" ")].filter(Boolean).join(" · ");
					return press ? button(f.name, () => press(i), title) : make("span", { textContent: f.name, title });
				}),
			),
		shelf = make("details", { className: "shelf" }, make("summary", { textContent: t("Sample data") }), filter, samples),
		start = make(
			"div",
			{ className: "start" },
			make("p", {
				textContent: t(
					"Drop a file, check it on the globe, then write it out in another format. Everything runs on your own machine — the file never leaves it. No server, no account, no install.",
				),
			}),
			make("h2", { textContent: t("Read · $1 formats (+ .gz)", READ.length) }),
			chips(READ, (i) => pick(READ[i].ext.join(","))),
			make(
				"div",
				{ className: "from" },
				button(t("Open"), () => pick(ACCEPT)),
				url,
			),
			make("p", { className: "dim", textContent: t("Paste a URL. For a file inside a zip, write zip-url#inner-file.") }),
			shelf,
			make("h2", { textContent: t("Write · $1 formats", WRITE.length) }),
			chips(WRITE),
			make("p", {
				className: "dim",
				textContent: t("Limit: the whole file is read into memory, so very large files depend on your machine."),
			}),
		);
	let loaded: Promise<unknown> | null = null;
	shelf.ontoggle = () =>
		(loaded ??= fetch(asset("pages/geopbf-samples.json"))
			.then((r) => r.json())
			.then((list: Sample[]) => {
				let group = "";
				for (const s of list) {
					if (s.attribution !== group) samples.append(make("h3", { textContent: (group = s.attribution) }));
					const b = button(s.description, () => open(s.target, s.attribution), s.target);
					b.append(make("small", { textContent: s.license }));
					b.dataset.words = `${s.description} ${s.attribution} ${s.license} ${s.target}`.toLowerCase();
					samples.append(b);
				}
			}));
	filter.oninput = () => {
		const q = filter.value.trim().toLowerCase();
		for (const b of samples.querySelectorAll("button")) b.hidden = !b.dataset.words!.includes(q);
		for (const h of samples.querySelectorAll("h3")) {
			let e = h.nextElementSibling as HTMLElement | null;
			while (e?.tagName === "BUTTON" && e.hidden) e = e.nextElementSibling as HTMLElement | null;
			h.hidden = e?.tagName !== "BUTTON";
		}
	};
	url.onkeydown = (e) => {
		if (e.key === "Enter" && /^https?:\/\//.test(url.value.trim())) open(url.value.trim());
	};
	const file = openedFile(
			{ globe, t },
			{
				open: () => (start.hidden = true),
				done: () => {
					start.hidden = false;
					share({ g: null });
				},
			},
		),
		open = (from: File | string, credit = ""): void => {
			share({ g: typeof from === "string" ? from : null });
			file.open(from, { credit });
		};
	buildPanel(t("Convert GIS files in your browser"), t, start, ...file.parts);
	document.body.append(picker);
	picker.onchange = () => {
		const f = picker.files?.[0];
		picker.value = "";
		if (f) open(f);
	};
	addEventListener("dragover", (e) => {
		if (!e.dataTransfer?.types.includes("Files")) return;
		e.preventDefault();
		document.body.classList.add("over");
	});
	addEventListener("dragleave", (e) => !e.relatedTarget && document.body.classList.remove("over"));
	addEventListener("drop", (e) => {
		document.body.classList.remove("over");
		const f = e.dataTransfer?.files[0];
		if (!f) return;
		e.preventDefault();
		open(f);
	});
	const g = new URLSearchParams(location.search).get("g");
	if (g && /^https?:\/\//.test(g)) open(g);
	Object.assign(window, { geopbfReady: true });
}
await startPage("geopbf/{lang}.json", { view: { lon: 100, lat: 25, zoom: wholeEarth() } }, converter);
