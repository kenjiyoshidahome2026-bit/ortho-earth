// OrthoEarth Studio（見るだけ）：地球儀で EqualTiles の升（Norder 12）を選び、その升の建物だけを 3D で見る。編集は v2 の apps/studio。
// 建物は、本体の描く物ではなく、束から自分で組んだ模型を置く＝LoD ごとの色が付き、升の縁に掛かる棟も切れない（棟は、真ん中が入る升の物）。
// URL：?cell=<Norder 12 の番地>・?mode=map・# の視点
import { describe, findName, loadNames } from "../../app/pick.ts";
import { showCredit } from "../../app/hud.ts";
import { sayIn } from "../../kit/say.ts";
import { make } from "../../part/index.ts";
import { DEFAULT, credits, folder } from "../../src/sources.ts";
import type { Cut, Solid, SourceNote, View } from "../../src/globe.ts";
import { fitView, rayAt } from "../../src/camera.ts";
import { len, sub } from "../../src/math.ts";
import { hpxBoundary, hpxCount } from "equaltiles";
import { buildPanel, share, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { COLORS, KINDS } from "./cell.ts";
import type { Found } from "./cell.ts";
import type { Read } from "./cell.worker.ts";
import { Grid, ORDER, cellName, centerOf, neighbours } from "./grid.ts";
import type { Kind } from "./lod.ts";
import "../rich.css";
import "./studio.css";

/** 開いた時の URL に視点が在ったか（後から頁が書く） */
const PLACED = /^#./.test(location.hash);
const KIND_NAMES = ["LoD0: footprint only", "LoD1: box", "LoD2: with a roof shape", "Bridges and others"];
/** 升を開いた時の傾き（度） */
const TILT = 55;

function studio({ globe, t, lang }: Page): void {
	globe.setLight(false);
	globe.setBuildings(false);
	const q = new URLSearchParams(location.search),
		src = q.get("src"),
		sources = src ? folder(src) : DEFAULT;
	// ── 升を読む worker
	const worker = new Worker(new URL("./cell.worker.ts", import.meta.url), { type: "module" }),
		waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
	let asked = 0;
	const ask = <T>(o: object): Promise<T> =>
		new Promise<T>((ok, no) => {
			waiting.set(++asked, { ok: ok as (v: unknown) => void, no });
			worker.postMessage({ id: asked, ...o });
		});
	worker.onmessage = ({ data }: MessageEvent<{ id: number; out?: unknown; error?: string }>) => {
		const w = waiting.get(data.id);
		waiting.delete(data.id);
		data.error === undefined ? w?.ok(data.out) : w?.no(new Error(data.error));
	};
	worker.onerror = (e) => {
		for (const w of waiting.values()) w.no(new Error(e.message));
		waiting.clear();
	};
	const abs = (u: string | null): string | null => u && new URL(u, location.href).href,
		opened = ask({ open: { ...sources, dem: abs(sources.dem), buildings: sources.buildings.map((u) => abs(u)) } });
	opened.catch(() => {});

	// ── 今の状態
	const grid = new Grid(globe),
		hidden = new Set<Kind>();
	let open: number | null = null,
		mode: "3d" | "map" = q.get("mode") === "map" ? "map" : "3d",
		solids: (Solid | null)[] = [],
		center: [number, number, number] = [0, 0, 0],
		mark: Solid | null = null,
		cut: Cut | null = null,
		turn = 0,
		picks = 0,
		notes: Record<string, SourceNote> = {};
	globe.addDrawing(grid);

	const button = (label: string, run: () => void): HTMLButtonElement =>
		make("button", { type: "button", textContent: t(label), onclick: run });
	const lead = make("p", {}),
		where = make("h2", {}),
		state = make("p", { role: "status" }),
		by3d = button("3D", () => setMode("3d")),
		byMap = button("Map", () => setMode("map")),
		legend = make("div", { className: "kinds" }),
		picked = make("div", { className: "picked", hidden: true }),
		inCell = make(
			"div",
			{ hidden: true },
			where,
			make("div", { className: "row" }, by3d, byMap),
			make(
				"div",
				{ className: "row" },
				button("Fit", () => void globe.flyTo(fit())),
				button("Back to the globe", () => leave()),
			),
			state,
			legend,
			picked,
		);
	const rows = KINDS.map((k) => {
		const box = make("input", { type: "checkbox", checked: true }),
			sw = make("span", { className: "sw" }),
			n = make("small", {}),
			row = make("label", {}, box, sw, t(KIND_NAMES[k]), n);
		sw.style.background = COLORS[k];
		box.onchange = () => {
			box.checked ? hidden.delete(k) : hidden.add(k);
			unmark();
			stand();
		};
		legend.append(row);
		return { row, n };
	});
	buildPanel("OrthoEarth Studio", t, lead, inCell).classList.add("rich", "studio");

	// ── 隣の升への矢印（3D の時）
	const arrows = [0, 1, 2, 3].map(() => {
		const b = make("button", { type: "button", className: "arrow", hidden: true }, make("i", {}));
		document.body.append(b);
		return b;
	});
	const place = (): void => {
		const show = open !== null && mode === "3d",
			near = show ? neighbours(open!).filter((n) => n.edge) : [],
			mid = show ? globe.project(centerOf(ORDER, open!)) : null,
			side = innerWidth > 640 ? 370 : 24,
			low = innerWidth > 640 ? 60 : innerHeight * 0.45 + 50;
		arrows.forEach((b, i) => {
			const n = near[i],
				p = n && mid && globe.project(centerOf(ORDER, n.npix));
			// 遠くから飛んで来る間（升が小さい）は出さない
			const large = !!p && Math.hypot(p[0] - mid![0], p[1] - mid![1]) > 90;
			b.hidden = !large;
			if (!p || !large) return;
			// 辺の少し外。画面の外なら、縁まで戻す
			const dx = p[0] - mid[0],
				dy = p[1] - mid[1],
				x = Math.max(28, Math.min(innerWidth - side - 28, mid[0] + dx * 0.6)),
				y = Math.max(28, Math.min(innerHeight - low, mid[1] + dy * 0.6));
			b.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${Math.atan2(dx, -dy)}rad)`;
			b.ariaLabel = b.title = t("Go to cell $1", cellName(n.npix));
			b.onclick = () => void enter(n.npix);
		});
	};
	globe.on("frame", place);
	addEventListener("resize", () => globe.repaint());

	// ── 見え方
	/** 真上から・北が上で、升が盤を除いた画面にちょうど収まる視点 */
	function fit(npix = open!): View {
		const wide = innerWidth > 640,
			w = innerWidth - (wide ? 370 : 0),
			h = wide ? innerHeight : innerHeight * 0.52,
			ring = hpxBoundary(ORDER, npix, 1),
			lon0 = ring[0][0],
			// 日付変更線をまたぐ升
			xs = ring.map((p) => lon0 + ((((p[0] - lon0 + 540) % 360) + 360) % 360) - 180),
			ys = ring.map((p) => p[1]),
			box: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
			v = fitView(box, w, h, { pad: 46, zooms: [10, 17] });
		return { ...shift(v, wide ? 185 : 0, wide ? 0 : innerHeight * 0.22), pitch: 0, bearing: 0 };
	}
	/** 視点の真ん中を、画面で右へ x・下へ y ずらす（盤の分だけ、升を反対へ寄せる） */
	function shift(v: { lon: number; lat: number; zoom: number }, x: number, y: number): { lon: number; lat: number; zoom: number } {
		const deg = (2 * Math.PI * 6378137) / 256 / 2 ** v.zoom / 111320;
		return { ...v, lon: v.lon + (x * deg) / Math.cos((v.lat * Math.PI) / 180), lat: v.lat - y * deg };
	}
	/** 模型を置く・外す */
	function stand(): void {
		const on = mode === "3d" && open !== null;
		solids.forEach((s, k) => s?.move(on && !hidden.has(k as Kind) ? { center } : null));
		grid.shown = !on;
		globe.setMaxPitch(on ? null : 0);
		// 縁に掛かる棟は切らない（models: false）。切り口は、地面のタイルの縁がそのまま壁に見える
		cut = on ? (cut ?? { polygon: hpxBoundary(ORDER, open!, 15), models: false }) : null;
		globe.setCut(cut);
		by3d.ariaPressed = String(mode === "3d");
		byMap.ariaPressed = String(mode === "map");
		legend.hidden = mode === "map" || !solids.length;
		inCell.hidden = open === null;
		lead.textContent = open === null ? t("Zoom in until the cells are small enough, then click one to see its buildings in 3D.") : "";
		lead.hidden = open !== null;
		place();
		globe.repaint();
	}
	function unmark(): void {
		picks++;
		mark?.remove();
		mark = null;
		picked.hidden = true;
	}
	function setMode(m: "3d" | "map"): void {
		if (m === mode) return;
		mode = m;
		share({ mode: m === "map" ? "map" : null });
		unmark();
		stand();
		// 地図は、まわりの 8 升まで入る広さで
		void globe.flyTo(m === "map" ? { ...fit(), zoom: fit().zoom - 1.35 } : { ...fit(), pitch: TILT });
	}
	function clear(): void {
		unmark();
		cut = null;
		for (const s of solids) s?.remove();
		solids = [];
	}
	function leave(): void {
		turn++;
		clear();
		open = grid.open = null;
		share({ cell: null, mode: null });
		mode = "3d";
		stand();
		void globe.flyTo({ ...globe.view, pitch: 0, bearing: 0, zoom: Math.min(globe.view.zoom, 14.8) });
	}
	/** 升を開く。隣へ移る時は、今の向きと傾きのまま */
	async function enter(npix: number, still = false): Promise<void> {
		const mine = ++turn,
			from = open === null ? null : globe.view;
		clear();
		open = grid.open = npix;
		share({ cell: String(npix) });
		const [lon, lat] = centerOf(ORDER, npix);
		where.textContent = t("Cell $1", cellName(npix));
		where.title = `Norder ${ORDER} · ${npix} · ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
		state.textContent = t("Loading…");
		stand();
		const to = fit();
		if (!still)
			void globe.flyTo(
				mode === "map"
					? { ...to, zoom: to.zoom - 1.35 }
					: { ...to, pitch: from ? from.pitch : TILT, bearing: from ? from.bearing : 0 },
			);
		try {
			await opened;
			const r = await ask<Read>({ order: ORDER, npix });
			if (mine !== turn) return;
			notes = r.sources;
			credit(r.attribution);
			center = r.center ?? center;
			solids = (r.models ?? []).map((m) => m && globe.addSolid(m, null));
			rows.forEach(({ row, n }, k) => {
				n.textContent = (r.counts?.[k] ?? 0).toLocaleString(lang);
				row.hidden = !r.counts?.[k];
			});
			state.textContent = r.models ? t("Click a building to see what it is.") : t("No buildings in this cell.");
			stand();
		} catch (e) {
			console.warn(e);
			if (mine === turn) state.textContent = t("Could not read the buildings.");
		}
		if (mine === turn) Object.assign(window, { studioCell: npix });
	}
	/** 建物の束の出典も、いつもの出典の欄に */
	function credit(more: string[]): void {
		showCredit(document.getElementById("credit")!, credits(globe.attribution, more), sayIn(lang));
	}

	// ── 押す・指す
	const at = async (x: number, y: number): Promise<void> => {
		const mine = ++picks,
			eye = globe.eye,
			dir = rayAt(eye, x, y),
			land = globe.unproject(x, y),
			far = land ? len(sub(globe.place([land[0], land[1]], land[2]), eye.pos)) + 3 : 1e6,
			f = await ask<Found | null>({ eye: eye.pos, dir, far, hidden: [...hidden] }).catch(() => null);
		if (mine !== picks || mode !== "3d") return;
		unmark();
		if (!f) return;
		const now = picks;
		mark = globe.addSolid(f.model, { center }, true);
		tell(f);
		if (src || f.building.props.name || (f.building.height ?? 0) < 45) return;
		const table = await loadNames(),
			named = table && findName(f.building.shape, table);
		if (named && now === picks) tell(f, named, table);
	};
	function tell(
		{ building: b, kind }: Found,
		named: ReturnType<typeof findName> = null,
		table: Awaited<ReturnType<typeof loadNames>> = null,
	): void {
		const d = describe(b, notes, t, lang, named, table);
		picked.replaceChildren(
			make("b", { textContent: d.title }),
			make("p", { textContent: t(KIND_NAMES[kind]) }),
			...(d.from ? [make("p", { textContent: d.from, title: d.full })] : []),
		);
		picked.hidden = false;
	}
	globe.claim((x, y) => {
		if (open !== null && mode === "3d") return void at(x, y);
		const cell = grid.cellAt(x, y),
			p = globe.unproject(x, y);
		if (cell !== null) return void (cell === open || enter(cell));
		if (p) void globe.flyTo({ lon: p[0], lat: p[1], zoom: globe.view.zoom + 2 });
	});
	const el = globe.element,
		over = (n: number): void => {
			if (n === grid.hover) return;
			grid.hover = n;
			el.style.cursor = n < 0 ? "" : "pointer";
			globe.repaint();
		};
	el.addEventListener("pointermove", (e) =>
		over(e.buttons || !grid.shown || e.pointerType === "touch" ? -1 : (grid.cellAt(e.clientX, e.clientY) ?? -1)),
	);
	el.addEventListener("pointerleave", () => over(-1));
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !e.defaultPrevented && !picked.hidden) unmark();
	});

	stand();
	const first = q.get("cell");
	if (first && /^\d+$/.test(first) && +first < hpxCount(ORDER)) void enter(+first, PLACED && mode === "3d");
	Object.assign(window, { studioReady: true, studio: { enter, leave, grid } });
}
void startPage(
	"studio.json",
	{ card: false, planets: false, photo: false, satellite: false, graticule: false, view: { lon: 138, lat: 30, zoom: 2.4 } },
	studio,
);
