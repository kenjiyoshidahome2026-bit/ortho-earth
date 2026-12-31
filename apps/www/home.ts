// V3 のホームページ（/）。文は index.html と home.json から静的に焼いてある＝ここは言語の貼り替えと、リンクへの言語の持ち回りだけ。
import { getLang, LANGUAGES, norm, setLang, t } from "./i18n.ts";

const all = <E extends Element>(q: string) => document.querySelectorAll<E>(q);
let chosen = !!norm(new URLSearchParams(location.search).get("lang"));

function show(): void {
	for (const el of all<HTMLElement>("[data-t]")) {
		const text = t(el.dataset.t!), a = el.querySelector("a");
		// 中にリンクがある文は、その名前の前と後だけを替える
		const at = a ? text.indexOf(a.textContent!) : -1;
		if (a && at >= 0) el.replaceChildren(text.slice(0, at), a, text.slice(at + a.textContent!.length));
		else el.textContent = text;
	}
	for (const el of all("[data-t-aria-label]")) el.setAttribute("aria-label", t(el.getAttribute("data-t-aria-label")!));
	// 英語は自分で選んだ時だけ付ける（/v2/ と同じ決まり）
	for (const a of all<HTMLAnchorElement>('a[href^="/"]')) {
		const u = new URL(a.href);
		if (getLang() !== "en" || chosen) u.searchParams.set("lang", getLang());
		else u.searchParams.delete("lang");
		a.setAttribute("href", u.pathname + u.search + u.hash);
	}
	document.documentElement.classList.remove("i18n-wait");
}

const pick = document.querySelector<HTMLSelectElement>("select.lang")!;
for (const l of LANGUAGES) pick.append(new Option(l.name, l.code));
pick.addEventListener("change", async () => {
	await setLang(pick.value);
	chosen = true;
	show();
	const u = new URL(location.href);
	u.searchParams.set("lang", getLang());
	history.replaceState(null, "", u);
});
await setLang(norm(new URLSearchParams(location.search).get("lang")) || norm(navigator.language) || "en");
pick.value = getLang();
show();
