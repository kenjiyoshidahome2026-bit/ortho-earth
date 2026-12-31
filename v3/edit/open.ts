// 図形の編集（オプション）：V2 と同じ npm の部品 geoedit を、V3 の地図に載せる。ここは geoedit が地図に求める口（EditorMap）と、開いているファイルの受け渡しだけ。
// 開いているファイルが在ればそれを、無ければ前の続きを編集する。終えると、結果を開いたファイルとして地図に貼る。
import "./edit.css";
import { initEditor, setLang } from "geoedit";
import { sanitizeHTML } from "geopbf/sanitize";
import { make } from "../kit/make.ts";
import { fit } from "../drop/zone.ts";
import type { Openers } from "../drop/zone.ts";
import { buildHash } from "../src/globe.ts";
import type { Globe } from "../src/globe.ts";
import { buildGeoPBF } from "../src/geopbf.ts";
import type { Local } from "../src/overlay.ts";
import type { Words } from "../kit/words.ts";
import { cloudPanel } from "./cloud.ts";
import { Layer, heldIn, heldOf } from "./layer.ts";
import { table } from "./table.ts";

type EditorMap = Parameters<typeof initEditor>[0];
type Editor = ReturnType<typeof initEditor>;
interface MenuItem {
	name: string;
	onClick(c: object): unknown;
}
/** 右クリックの一覧の中身を作る */
export type Menu = (c: { x: number; y: number; at: [number, number] | null }) => [name: string, does: () => void][];
/** 開いたファイルの、元のままの GeoPBF */
export async function wholeOf(l: Local): Promise<Uint8Array> {
	return l.whole
		? new Uint8Array(await l.whole.arrayBuffer())
		: l.body && l.head
			? buildGeoPBF(l.head, new Uint8Array(await l.body.arrayBuffer()))
			: new Uint8Array(await l.levels.at(-1)!.file.arrayBuffer());
}
/** 地図の手（動かす・回す）に渡さない所：道具の並びと札 */
const fence = (el: Element): void => {
	if (!(el instanceof HTMLElement) || el instanceof HTMLCanvasElement) return;
	for (const type of ["pointerdown", "wheel", "dblclick", "contextmenu"]) el.addEventListener(type, (e) => e.stopPropagation());
	el.addEventListener("keydown", (e) => {
		if ((e.target as Element).closest("input, textarea, select, .edit-table")) e.stopPropagation();
	});
};

export function edit(
	globe: Globe,
	el: HTMLElement,
	t: Words,
	say: (text: string) => void,
	close: () => void,
	files: Openers,
	/** 右クリックの一覧を借りる */ lend: (m: Menu | null) => void,
	lang: string,
): { destroy(): void } {
	const layer = new Layer(globe),
		draws = new Set<() => void>(),
		offs: (() => void)[] = [];
	let editor: Editor | null = null,
		over = false,
		raf = 0,
		shown: unknown = null,
		name = "",
		hidden = new Set<number>(),
		tap: ((x: number, y: number) => void) | null = null;
	const paint = (): void => {
			if (over) return;
			layer.draw();
			for (const f of draws) f();
		},
		soon = (): void => {
			raf ||= requestAnimationFrame(() => {
				raf = 0;
				paint();
			});
		}; // 図形だけが変わった時は、地図を描き直さない
	/** 裏側と目の後ろは、3 つ目が負 */ const screen =
		(at: (p: ReturnType<Globe["place"]>) => [number, number] | null) =>
		(lon: number, lat: number): [number, number, number] => {
			const s = at(globe.place([lon, lat], globe.heightAt([lon, lat]) ?? 0));
			return s ? [s[0], s[1], 1] : [-1e4, -1e4, -1];
		};
	const go = (b: [number, number, number, number], most = 17): void =>
		void globe.flyTo({ ...fit(b, el.clientWidth, el.clientHeight, most), pitch: 0, bearing: 0 });
	/** @pop の吹き出し。動かせて、× で閉じる */ const pop = (
		html: string,
		{ lng, lat, x, y, onClose }: { lng: number; lat: number; x?: number; y?: number; onClose?: () => void },
	): HTMLElement => {
		const text = make("div", {}),
			shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
			line = document.createElementNS("http://www.w3.org/2000/svg", "svg"),
			path = line.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path")),
			box = make("div", { className: "edit-pop" }, text, shut) as unknown as HTMLElement & {
				_setContent(s: string): void;
				_remove(): void;
			};
		line.classList.add("edit-lead");
		text.innerHTML = sanitizeHTML(html);
		el.append(line as unknown as HTMLElement, box);
		let px = Math.min((x ?? 0) + 14, el.clientWidth - box.offsetWidth - 8),
			py = Math.max(8, Math.min((y ?? 0) - box.offsetHeight / 2, el.clientHeight - box.offsetHeight - 8));
		const place = (): void => {
			const s = map.projectLL(lng, lat),
				out = s[2] < 0 || s[0] < 0 || s[1] < 0 || s[0] > el.clientWidth || s[1] > el.clientHeight;
			box.hidden = out;
			line.style.display = out ? "none" : "";
			box.style.left = px + "px";
			box.style.top = py + "px";
			path.setAttribute(
				"d",
				`M${s[0]} ${s[1]}L${Math.max(px, Math.min(s[0], px + box.offsetWidth))} ${Math.max(py, Math.min(s[1], py + box.offsetHeight))}`,
			);
		};
		box.onpointerdown = (e) => {
			if ((e.target as Element).closest("button, a")) return;
			e.preventDefault();
			box.setPointerCapture(e.pointerId);
			const dx = e.clientX - px,
				dy = e.clientY - py;
			box.onpointermove = (m) => {
				px = m.clientX - dx;
				py = m.clientY - dy;
				place();
			};
			box.onpointerup = box.onpointercancel = () => {
				box.onpointermove = null;
			};
		};
		draws.add(place);
		place();
		box._setContent = (s) => {
			text.innerHTML = sanitizeHTML(s);
			place();
		};
		box._remove = () => {
			draws.delete(place);
			box.remove();
			line.remove();
		};
		shut.onclick = () => {
			if (onClose) onClose();
			else box._remove();
		};
		return box;
	};
	const map: EditorMap = {
		mapEl: el,
		unprojectXY: (x, y) => {
			const p = globe.unproject(x, y);
			return p && [p[0], p[1]];
		},
		projectLL: (lon, lat) => screen((p) => globe.projector().at(p))(lon, lat),
		makeProjector: () => {
			const { at } = globe.projector();
			return screen(at);
		},
		getZoom: () => globe.view.zoom,
		onFrame: (f) => {
			draws.add(f);
			return () => {
				draws.delete(f);
			};
		},
		requestDraw: soon,
		setEditClick: (f) => {
			tap = f;
			globe.claim(f && ((x, y) => tap?.(x, y)));
		},
		// 確定した図形。同じ物がもう一度来るのは、大きいファイルの頂点を動かした時＝触った地物（前に隠した物）だけを読み直す
		applyGintData(pbf, _label, move, o) {
			if (!pbf) {
				layer.set([]);
				shown = null;
			} else if (pbf === shown && editor?.model) {
				const m = editor.model;
				for (const i of hidden) {
					const f = m.feats.get(i);
					if (!f) continue;
					const h = layer.list[i];
					if (h)
						layer.swap(
							i,
							heldOf(
								h.type,
								f.coords
									? [Float64Array.from(f.coords.flat())]
									: m
											.listsOf(f as never)
											.map(({ list }) => Float64Array.from(m.stitch(list).flatMap((p) => [p[0], p[1]]))),
							),
						);
				}
			} else {
				shown = pbf;
				hidden.clear();
				layer.set(heldIn(new Uint8Array(pbf.arrayBuffer)));
				if (move && layer.bounds) go(layer.bounds);
			}
			queueMicrotask(() => {
				(o as { onReady?: () => void } | undefined)?.onReady?.();
				soon();
			});
		},
		paintTable(u, n) {
			for (let i = 0; i < n; i++) if (!(u[4 * i + 2] & 1)) hidden.add(i);
			layer.table = u.slice(0, 4 * n);
			soon();
		},
		setMaxPitch: (d) => globe.setMaxPitch(d),
		fitBounds: (b, o) => go(b, o?.maxZoom),
		view: {
			get center() {
				const v = globe.view;
				return [v.lon, v.lat];
			},
			get hash() {
				return buildHash(globe.view, globe.body);
			},
		},
		gadget: {
			contextmenu(o) {
				const set = (items: MenuItem[] | ((c: never) => MenuItem[]) | null | undefined): void =>
					lend(
						items
							? ({ x, y, at }) => {
									const c = { x, y, lng: at?.[0], lat: at?.[1], map };
									return (typeof items === "function" ? items(c as never) : items).map((i) => [
										i.name,
										() => void i.onClick(c),
									]);
								}
							: null,
					);
				set(o?.items as never);
				return { setItems: (i) => set(i as never) };
			},
			pop: () => pop,
		},
	};
	const watch = new MutationObserver((l) => {
		for (const r of l) for (const n of r.addedNodes) if (n instanceof Element) fence(n);
	});
	const clean = (): void => {
		over = true;
		watch.disconnect();
		cancelAnimationFrame(raf);
		for (const f of offs) f();
		editor?.destroy();
		editor = null;
		globe.claim(null);
		globe.setMaxPitch(null);
		lend(null);
		files.hold(false);
		layer.canvas.remove();
		el.querySelectorAll(".edit-pop, .edit-lead, .oj-cloud").forEach((e) => e.remove());
		el.classList.remove("qm");
		document.body.classList.remove("editing");
		const u = new URL(location.href);
		u.searchParams.delete("edit");
		history.replaceState(null, "", u);
	};
	const dock = make("div", { className: "edit-dock" });
	offs.push(() => dock.remove());
	let done = false;
	const finish = async (): Promise<void> => {
		if (done) return;
		done = true;
		let b: ArrayBuffer | null = null,
			bad = false;
		try {
			b = (await editor?.result()) ?? null;
		} catch (e) {
			console.error(e);
			bad = true;
		}
		if (over) return;
		if (bad) {
			done = false;
			say(t("Save failed"));
			return;
		}
		clean();
		close();
		if (b) await files.file(new File([b], name), true);
	};
	void (async () => {
		await globe.setFlat(false);
		await setLang(lang);
		const l = globe.local,
			b = l && (await wholeOf(l));
		if (over) return;
		name = (l?.name ?? "edit").replace(/\.gz$/i, "").replace(/\.[a-z0-9]{2,10}$/i, "") + ".geopbf";
		if (l) {
			files.shut();
			if (globe.mercator?.name === l.name) globe.setMercator(null);
		} // 図形と一緒に入っていた写真も、編集の間は geoedit が描く
		files.hold(true);
		globe.unpick();
		document.body.classList.add("editing");
		el.classList.add("qm");
		el.append(layer.canvas, dock);
		watch.observe(el, { childList: true });
		offs.push(
			globe.on("frame", paint),
			globe.on("idle", soon),
			globe.on("body", (n) => {
				if (n !== "earth") void finish();
			}),
		);
		{
			const u = new URL(location.href);
			u.searchParams.set("edit", "1");
			history.replaceState(null, "", u);
		}
		editor = initEditor(map, {
			adopt: false,
			...(b ? { data: b.slice().buffer as ArrayBuffer } : {}),
			onClose: () => void finish(),
			dock: () => dock,
			table,
			cloudPanel: (box, spec, toast) => cloudPanel(box, spec, toast, t, globe, el),
		});
	})().catch((e: Error) => {
		console.error(e);
		if (over) return;
		clean();
		close();
		say(e.message);
	});
	return {
		destroy() {
			if (over) return;
			if (editor) void finish();
			else clean();
		},
	};
}
