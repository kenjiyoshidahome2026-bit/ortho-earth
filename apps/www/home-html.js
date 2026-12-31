// V3 のホームページ（/）の特徴と、V3 で作った頁の一覧。home.json から静的 HTML に焼く（vite.config.js の <!--FEATURES-->・<!--PAGES-->）。
// 文言は英語のまま焼き、data-t（訳のキー）を残す＝home.ts が貼り替える。lang を持つ題は訳さない
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const T = (tag, text, cls = "") => `<${tag}${cls && ` class="${cls}"`} data-t="${esc(text)}">${esc(text)}</${tag}>`;
const img = (d, alt) => `<img src="/home/${d.img}.webp" width="${d.size[0]}" height="${d.size[1]}" alt="${esc(alt)}" loading="lazy" decoding="async">`;

// 文の中の EqualTiles は、そのサイトへのリンクにする（訳でも名前は同じ綴り＝home.ts が前後の文だけ貼り替える）
const linked = html => html.replace(/>([^<]*?)EqualTiles/, '>$1<a href="https://equaltiles.org/">EqualTiles</a>');

export const renderFeatures = ({ groups }) => groups.map(g =>
	`<section class="group">${T("h2", g.title)}<a class="view" href="${esc(g.href)}">${img(g, g.label)}</a>` +
	`<ul class="points">${g.items.map(([title, text]) => `<li>${T("h3", title)}${linked(T("p", text))}</li>`).join("")}</ul></section>`).join("");

const title = d => d.lang ? `<span lang="${d.lang}" translate="no">${esc(d.title)}</span>` : T("span", d.title);
export const renderPages = ({ pages }) =>
	`<ul class="cards">${pages.filter(d => d.img).map(d => `<li><a href="${esc(d.href)}">${img(d, "")}${title(d)}</a></li>`).join("")}</ul>` +
	`<ul class="more">${pages.filter(d => !d.img).map(d => `<li><a href="${esc(d.href)}">${title(d)}</a></li>`).join("")}</ul>`;

/** 訳が要る文言（verify-i18n の門が使う） */
export const homeKeys = ({ groups, pages }) => [...groups.flatMap(g => [g.title, ...g.items.flat()]), ...pages.filter(d => !d.lang).map(d => d.title)];
