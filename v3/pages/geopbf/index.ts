// GIS ファイルの変換（v2 の /geopbf）：落とす → 地球儀で確かめる → 別の形式で書き出す。全部この端末の中で済み、ファイルは外へ出ない。
import { fit } from "../../drop/zone.ts";
import { table } from "../../edit/table.ts";
import { make } from "../../part/index.ts";
import { beside, buildPanel, share, startPage, wholeEarth } from "../page.ts";
import type { Page } from "../page.ts";
import { asset } from "../../src/home.ts";
import type { Answer, Ask, Options } from "./convert.worker.ts";
import { ACCEPT, READ, WRITE } from "./formats.ts";
import "./geopbf.css";

interface Sample {
	description: string;
	target: string;
	attribution: string;
	license: string;
}
function converter({ globe, t }: Page): void {
	globe.setLight(false); // 夜の側でも、形が見えるように
	const worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" }),
		send = (a: Ask): void => worker.postMessage(a),
		button = (text: string, f: () => unknown, title = ""): HTMLButtonElement => {
			const b = make("button", { type: "button", textContent: text, title });
			b.onclick = () => void f();
			return b;
		},
		note = make("output", { id: "note" }),
		bar = make("progress", { max: 1, hidden: true }),
		picker = make("input", { type: "file", hidden: true }),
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
	// ---- 開いた後の面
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
			make("h2", { textContent: t("Download as") }),
			targets,
			options,
		);
	options.append(make("label", {}, t("Shapefile text encoding"), encoding), make("label", {}, t("PMTiles max zoom"), zoom));
	buildPanel(t("Convert GIS files in your browser"), t, start, opened, bar, note);
	document.body.append(picker);

	let credit = "",
		title = "";
	const busy = (on: boolean): void => {
		bar.hidden = !on;
		bar.removeAttribute("value");
		for (const b of [...targets.children, tableButton]) (b as HTMLButtonElement).disabled = on;
		if (on) note.textContent = "";
	};
	function open(from: File | string, by = ""): void {
		credit = by;
		globe.setLocal(null);
		busy(true);
		note.textContent = t("Loading: $1 …", typeof from === "string" ? from.split("/").pop()! : from.name);
		share({ g: typeof from === "string" ? from : null });
		send({ open: from });
	}
	function done(): void {
		globe.setLocal(null);
		opened.hidden = true;
		start.hidden = false;
		note.textContent = "";
		share({ g: null });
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
		name.textContent = title = data.name;
		about.textContent = [data.count.toLocaleString(), data.kinds.join(" / "), `GeoPBF ${data.bytes.toLocaleString()} bytes`].join(
			" · ",
		);
		note.textContent = "";
		opened.hidden = false;
		start.hidden = true;
		if (!data.local) return;
		globe.setLocal(credit ? { ...data.local, credit } : data.local);
		void globe.flyTo(beside(fit(data.box ?? data.local.bounds, Math.max(320, innerWidth - 420), innerHeight)));
	};
	worker.onerror = (e) => {
		busy(false);
		note.textContent = t("Failed to load: $1", e.message ?? "");
	};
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
