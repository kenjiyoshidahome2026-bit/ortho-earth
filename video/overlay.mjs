// 字の絵：字幕・見出し・題・出典を、透けた PNG にする（言語ごとの字はブラウザが組む＝右から左の言語も、そのまま）。
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const need = createRequire(new URL("../v3/", import.meta.url)),
	{ chromium } = need("playwright"),
	here = (p) => fileURLToPath(new URL(p, import.meta.url)),
	logo = readFileSync(here("../apps/www/public/home/lockup-outline.svg"), "utf8"); // 決まった題の字（ブランドの Logos と同じ）
/** 言語 → 字の書体（npm の @fontsource。無い言語は、機械の書体） */
const FACES = { ja: "zen-kaku-gothic-new", en: "jost" };
const face = (pkg, family, weight) => {
	const css = here(`node_modules/@fontsource/${pkg}/${weight}.css`);
	if (!existsSync(css)) return "";
	return readFileSync(css, "utf8")
		.replace(
			/url\(\.\/files\/([^)]+\.woff2)\)/g,
			(_, f) => `url(data:font/woff2;base64,${readFileSync(here(`node_modules/@fontsource/${pkg}/files/${f}`)).toString("base64")})`,
		)
		.replace(/, ?url\(\.\/files\/[^)]+\.woff\) format\(['"]woff['"]\)/g, "")
		.replace(/font-family: ?['"][^'"]+['"]/g, `font-family: "${family}"`);
};
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;"),
	rows = (s) => esc(s).replace(/\n/g, "<br>");

/** 絵の一覧 [{ name, kind, … }] → { name: { file, x, y } } */
export async function paint(list, { lang, width, height, dir, chrome }) {
	const browser = await chromium.launch({
			...(chrome && { executablePath: chrome }),
			...(process.platform === "darwin" && { channel: "chrome" }),
		}),
		page = await browser.newPage({ viewport: { width, height } }),
		tall = height > width, // 縦長：下と右は、ショート動画の画面の釦や題に隠れるので、字を上げる
		u = tall ? width / 78 : height / 100;
	const fonts = [
		FACES[lang] && face(FACES[lang], "Words", 500),
		FACES[lang] && face(FACES[lang], "Words", 700),
		face("orbitron", "Orbitron", 500),
		face("jost", "Jost", 300),
		face("jost", "Jost", 400),
	].join("\n");
	const html = {
		sub: (o) => `<div class="sub${o.side === "top" ? " top" : ""}"><p>${rows(o.text)}</p></div>`,
		head: (o) => `<div class="head"><b>${esc(o.text[0])}</b><span>${esc(o.text[1])}</span></div>`,
		lockup: (o) =>
			`<div class="lockup">${logo}<span>Equal to all, fair to the Earth</span></div>${o.url ? `<div class="url">${esc(o.url)}</div>` : ""}`,
		title: (o) => `<div class="title">${rows(o.text)}</div>`,
		credits: (o) => `<div class="credits">${esc(o.text)}</div>`,
		mark: (o) => `<div class="mark">${esc(o.text)}</div>`,
	};
	await page.setContent(`<!doctype html><html lang="${lang}"><style>${fonts}
*{margin:0;box-sizing:border-box}html,body{width:${width}px;height:${height}px;background:transparent;overflow:hidden}
body{font-family:Words,"Noto Sans",system-ui,sans-serif;color:#fff}
body>*{position:absolute}
.sub{left:0;right:0;bottom:${6.5 * u}px;text-align:center}
.sub.top{bottom:auto;top:${5 * u}px}
.sub p{display:inline-block;padding:${1.1 * u}px ${2.6 * u}px ${1.3 * u}px;border-radius:${1 * u}px;background:rgba(6,10,20,.58);font-size:${3.5 * u}px;line-height:1.5;font-weight:500}
.head{left:${7 * u}px;top:${8 * u}px;padding:${2.4 * u}px ${4 * u}px ${2.4 * u}px ${3 * u}px;border-left:${0.45 * u}px solid #ffd08a;background:linear-gradient(90deg,rgba(6,10,20,.62),rgba(6,10,20,.42) 70%,rgba(6,10,20,0))}
.head b{display:block;font-size:${7.4 * u}px;line-height:1.2;font-weight:700}
.head span{display:block;margin-top:${0.8 * u}px;font-size:${2.9 * u}px;line-height:1.5;font-weight:500;color:#e6ebf5}
.lockup{left:22%;width:56%;top:${39 * u}px;filter:drop-shadow(0 0 ${1.6 * u}px rgba(0,0,0,.9))}
.lockup svg{display:block;width:100%}
.lockup span{display:block;margin:${1 * u}px 0 0 16.4%;font:300 ${4.2 * u}px/1.3 Jost;letter-spacing:.06em}
.url{left:0;right:0;top:${62 * u}px;text-align:center;font:400 ${3.6 * u}px/1.4 Jost;letter-spacing:.08em;text-shadow:0 0 ${2 * u}px #000}
.title{left:0;right:0;top:${60 * u}px;text-align:center;font-size:${4.6 * u}px;line-height:1.5;font-weight:500}
.credits{left:12%;right:12%;bottom:${1.4 * u}px;text-align:center;font-size:${1.25 * u}px;line-height:1.5;color:#c6cedd}
.mark{right:${1.6 * u}px;bottom:${1.2 * u}px;padding:${0.2 * u}px ${0.9 * u}px;border-radius:${0.5 * u}px;background:rgba(6,10,20,.4);font-size:${1.6 * u}px;line-height:1.5;color:#e6ebf5}
${tall ? `.sub{bottom:24%}.sub.top{top:12%}.lockup{left:8%;width:84%;top:38%}.lockup span{font-size:${3.6 * u}px}.url{top:${0.38 * height + 21 * u}px}.head{top:12%}.credits{left:6%;right:6%;bottom:8%;font-size:${1.7 * u}px}.mark{right:auto;left:${1.6 * u}px;top:${1.6 * u}px;bottom:auto;font-size:${1.9 * u}px}` : ""}
</style><body></body></html>`);
	const made = {};
	for (const o of list) {
		await page.evaluate(async (h) => {
			document.body.innerHTML = h;
			await document.fonts.ready;
		}, html[o.kind](o));
		const box = await page.evaluate(() => {
			const r = [...document.body.querySelectorAll("p,.head,.lockup,.url,.title,.credits,.mark")].map((e) =>
				e.getBoundingClientRect(),
			);
			return [
				Math.min(...r.map((b) => b.left)),
				Math.min(...r.map((b) => b.top)),
				Math.max(...r.map((b) => b.right)),
				Math.max(...r.map((b) => b.bottom)),
			];
		});
		const pad = o.kind === "lockup" ? 4 * u : 2,
			x = Math.max(0, 2 * Math.floor((box[0] - pad) / 2)),
			y = Math.max(0, 2 * Math.floor((box[1] - pad) / 2)),
			w = Math.min(width, Math.ceil(box[2] + pad)) - x,
			h = Math.min(height, Math.ceil(box[3] + pad)) - y;
		if (box[2] - box[0] > width * 0.94 && o.kind !== "lockup") console.warn(`too wide: ${o.name}`);
		const file = `${dir}/${o.name}.png`;
		await page.screenshot({ path: file, omitBackground: true, clip: { x, y, width: w, height: h } });
		made[o.name] = { file, x, y };
	}
	await browser.close();
	return made;
}
