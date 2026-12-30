// 案内の盤の枠（V2 の common/panel の写し。見た目は city.css の頭）：広い画面＝右上の札、狭い画面＝下のシート（初めは畳む）。
import { make } from "../../part/index.ts";

export const PANEL_MOBILE = 640;
export interface Panel {
	el: HTMLElement;
	head: HTMLElement;
	body: HTMLElement;
	fold: HTMLButtonElement;
	/** 畳む（true）・開く（false） */
	setFold(min: boolean): void;
}
export function createPanel(o: { host: HTMLElement; title: string; cls: string; labels: { fold: string; unfold: string } }): Panel {
	const fold = make("button", { type: "button", className: "oe-panel-fold" }),
		head = make("div", { className: "oe-panel-head" }, make("h1", { textContent: o.title }), fold),
		body = make("div", { className: "oe-panel-body" }),
		el = make("section", { className: `oe-panel ${o.cls}`, ariaLabel: o.title }, head, body),
		folded = (): boolean => el.classList.contains("min"),
		setFold = (min: boolean): void => {
			el.classList.toggle("min", min);
			fold.textContent = min ? "＋" : "−";
			fold.ariaLabel = fold.title = min ? o.labels.unfold : o.labels.fold;
			fold.ariaExpanded = String(!min);
		};
	fold.onclick = () => setFold(!folded());
	// 畳んだ板は、見出しのどこを押しても開く
	head.addEventListener("click", (e) => {
		if (folded() && !fold.contains(e.target as Node) && !(e.target instanceof HTMLSelectElement)) setFold(false);
	});
	o.host.classList.add("oe-panel-host");
	o.host.append(el);
	setFold(matchMedia(`(max-width:${PANEL_MOBILE}px)`).matches);
	return { el, head, body, fold, setFold };
}
