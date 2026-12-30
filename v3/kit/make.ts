// 頁の部品（要素）を 1 つ作る。app/ と、道具（kit/・drop/・japan/・edit/）が使う。
export const make = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	set: Partial<HTMLElementTagNameMap[K]> = {},
	...kids: (Node | string)[]
): HTMLElementTagNameMap[K] => {
	const e = Object.assign(document.createElement(tag), set);
	e.append(...kids);
	return e;
};
