// 今の視点の URL を QR コードで出す。スマホで読むと、同じ視点で開く。真ん中の印は、誤り訂正で直る大きさまで。
import "./panel.css";
import { buildHash } from "../src/globe.ts";
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import { qrEncode } from "./qrcode.ts";
import type { Words } from "./words.ts";

/** 今の視点の URL。#… は止まってから書かれるので、ここで作る */
export function hereUrl(globe: Globe): string {
	const u = new URL(location.href);
	u.searchParams.delete("hud");
	u.hash = buildHash(globe.view, globe.body, globe.live ? undefined : globe.time);
	return u.href;
}
/** 真ん中の印が覆ってよい桝の数（奇数）。訂正できる語の半分まで */
export function markSize(cells: number, ec: number): number {
	const odd = (k: number): number => (k & 1 ? k : k - 1);
	return odd(Math.max(5, Math.min(odd(Math.floor(Math.sqrt(2 * ec))), cells - 14)));
}
export function share(globe: Globe, t: Words, say: (s: string) => void): void {
	const url = hereUrl(globe),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		copy = make("button", { type: "button", textContent: t("Copy share URL") }),
		pic = make("div", { className: "qr" }),
		box = make(
			"dialog",
			{ className: "kit-card", ariaLabel: t("QR code of the share URL") },
			shut,
			pic,
			make("b", { textContent: t("Scan to open this view") }),
			make("small", { textContent: url }),
			copy,
		);
	try {
		const { matrix: m, ec } = qrEncode(url),
			n = m.length,
			px = 8,
			edge = 4,
			c = make("canvas", { width: (n + 2 * edge) * px, height: (n + 2 * edge) * px, ariaLabel: t("QR code of the share URL") }),
			g = c.getContext("2d")!,
			k = markSize(n, ec);
		c.setAttribute("role", "img");
		g.fillStyle = "#fff";
		g.fillRect(0, 0, c.width, c.height);
		g.fillStyle = "#000";
		m.forEach((r, y) =>
			r.forEach((on, x) => {
				if (on) g.fillRect((x + edge) * px, (y + edge) * px, px, px);
			}),
		);
		g.fillStyle = "#fff";
		g.fillRect(((n - k) / 2 + edge) * px, ((n - k) / 2 + edge) * px, k * px, k * px);
		const mark = make("img", { src: "favicon-healpix.svg", alt: "" });
		mark.style.width = (100 * (k - 1.4)) / (n + 2 * edge) + "%";
		pic.append(c, mark);
	} catch {
		pic.textContent = t("QR encoding failed (URL too long?)");
	}
	shut.onclick = () => box.close();
	copy.onclick = () =>
		void navigator.clipboard.writeText(url).then(
			() => {
				copy.textContent = t("Copied");
			},
			(e: Error) => {
				box.close();
				say(e.message);
			},
		);
	box.onclick = (e) => {
		if (e.target === box) box.close();
	};
	box.onclose = () => {
		box.remove();
		document.getElementById("globe")?.focus({ preventScroll: true });
	};
	box.tabIndex = -1;
	document.body.append(box);
	box.showModal();
	box.focus();
}
