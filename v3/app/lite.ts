// 低スペックモードの選択：端末の見立てと違う方を選んだ時だけ、この端末の localStorage に残す。?lite=1・0 はその時だけ効き、残さない。
const KEY = "v3.lite";
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const own = (): Box | null => {
	try {
		return localStorage;
	} catch {
		return null;
	}
};
/** 選んだ値。選んでいなければ undefined＝端末の力を見て決める */
export function liteChoice(q: URLSearchParams, box: Box | null = own()): boolean | undefined {
	const s = q.get("lite") ?? box?.getItem(KEY);
	return s === "1" ? true : s === "0" ? false : undefined;
}
export function keepLite(on: boolean, /** 端末の見立て */ usual: boolean, box: Box | null = own()): void {
	try {
		if (on === usual) box?.removeItem(KEY);
		else box?.setItem(KEY, on ? "1" : "0");
	} catch {
		/* 空きが無い */
	}
}
