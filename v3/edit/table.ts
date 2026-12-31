// 地物の一覧の表（geoedit に渡す）：見えている行だけを置くので、数万行でも軽い。見出しを押すと並べ替える。
import "./edit.css";
import type { ListTableFactory } from "geoedit";
import { make } from "../kit/make.ts";

/** 絞って並べた、行の番号。字は大文字と小文字を分けない。数の列は数として、空は後ろへ */
export function order(rows: unknown[][], query: string, by: { index: number; numeric?: boolean; down: boolean } | null): number[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean),
		l = rows.flatMap((r, i) => {
			if (!words.length) return [i];
			const s = r
				.map((v) => v ?? "")
				.join("\t")
				.toLowerCase();
			return words.every((w) => s.includes(w)) ? [i] : [];
		});
	if (!by) return l;
	const { index, numeric, down } = by,
		empty = (v: unknown): boolean => v == null || v === "",
		sign = down ? -1 : 1;
	return l.sort((a, b) => {
		const x = rows[a][index],
			y = rows[b][index];
		if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y)) || a - b;
		return sign * (numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y), undefined, { numeric: true })) || a - b;
	});
}
export const table: ListTableFactory = (box, { columns, rows, rowHeight, onRowClick, onCountChange }) => {
	let list = rows,
		query = "",
		by: { index: number; numeric?: boolean; down: boolean } | null = null,
		shown: number[] = [],
		chosen: number | null = null;
	const wide = columns.map((c) => c.width ?? 110),
		total = wide.reduce((a, b) => a + b, 0);
	const head = make("div", { className: "head" }),
		body = make("div", { className: "body" }),
		pane = make("div", { className: "edit-table", tabIndex: 0 }, head, body),
		cell = (text: string, i: number): HTMLElement => {
			const c = make("span", { textContent: text, title: text });
			c.style.width = wide[i] + "px";
			if (columns[i].align) c.style.textAlign = columns[i].align!;
			return c;
		};
	head.style.width = body.style.width = `max(100%, ${total}px)`;
	head.replaceChildren(
		...columns.map((c, i) => {
			const h = cell(c.label ?? "", i);
			h.onclick = () => {
				by = by?.index === c.index ? (by.down ? null : { ...by, down: true }) : { index: c.index, numeric: c.numeric, down: false };
				sort();
			};
			return h;
		}),
	);
	const draw = (): void => {
			const from = Math.max(0, Math.floor(pane.scrollTop / rowHeight) - 4),
				to = Math.min(shown.length, from + Math.ceil(pane.clientHeight / rowHeight) + 10);
			body.replaceChildren(
				...shown.slice(from, to).map((k, i) => {
					const r = make(
						"div",
						{ className: k === chosen ? "on" : "" },
						...columns.map((c, j) => cell(String(list[k][c.index] ?? ""), j)),
					);
					r.style.cssText = `top:${(from + i) * rowHeight}px;height:${rowHeight}px;line-height:${rowHeight}px`;
					r.onclick = () => onRowClick(list[k], k);
					return r;
				}),
			);
		},
		sort = (): void => {
			shown = order(list, query, by);
			body.style.height = shown.length * rowHeight + "px";
			[...head.children].forEach((h, i) => {
				h.ariaSort = by?.index === columns[i].index ? (by.down ? "descending" : "ascending") : null;
			});
			onCountChange({ total: list.length, shown: shown.length });
			draw();
		};
	pane.onscroll = draw;
	const size = new ResizeObserver(draw);
	size.observe(pane);
	box.replaceChildren(pane);
	sort();
	return {
		setRows(r) {
			list = r;
			sort();
		},
		setQuery(q) {
			if (q === query) return;
			query = q;
			pane.scrollTop = 0;
			sort();
		},
		select(i, o) {
			chosen = i;
			const at = i === null ? -1 : shown.indexOf(i);
			if (at >= 0 && o?.scroll !== false) {
				const y = at * rowHeight,
					h = pane.clientHeight - rowHeight;
				if (y < pane.scrollTop || y + rowHeight > pane.scrollTop + h) pane.scrollTop = Math.max(0, y - h / 2);
			}
			draw();
		},
		destroy() {
			size.disconnect();
			pane.remove();
		},
	};
};
