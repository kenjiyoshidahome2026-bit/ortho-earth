// Get started（/get-started/）：言語の貼り替えはホームページと同じ。足すのは、コードを写すボタンだけ。
import "../home.ts";
import { t } from "../i18n.ts";

for (const pre of document.querySelectorAll("pre")) {
	const b = document.createElement("button");
	b.type = "button";
	b.className = "copy";
	b.dataset.t = "Copy";
	b.textContent = t("Copy");
	b.addEventListener("click", async () => {
		await navigator.clipboard.writeText(pre.querySelector("code")!.textContent!.trimEnd());
		b.classList.add("done");
		setTimeout(() => b.classList.remove("done"), 1200);
	});
	const box = document.createElement("div");
	box.className = "code";
	pre.replaceWith(box);
	box.append(pre, b);
}
