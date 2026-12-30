// 刷る紙の組み立て：二重の枠・経緯線・四隅の経緯度・北の印・縮尺・出典。と、1 枚だけの PDF。組み方は v2（packages/globe/src/gadgets/print.ts）から写した。
import { metersPerPixel } from "../src/camera.ts";
import type { LonLat } from "../src/math.ts";
import { wrap } from "./shot.ts";
import type { Words } from "./words.ts";

interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** 用紙の組み（mm）：外の枠・内の枠（地図）・下の帯 */
export interface PageLayout {
	W: number;
	H: number;
	outer: Rect;
	inner: Rect;
	cap: Rect;
}
export interface PageCorners {
	nw?: LonLat | null;
	ne?: LonLat | null;
	sw?: LonLat | null;
	se?: LonLat | null;
}

export const PAPERS: Record<string, [number, number]> = { a4: [210, 297], a3: [297, 420] }; // [短辺, 長辺] mm
export const SCALES = [2500, 5000, 10000, 25000, 50000, 100000, 250000]; // 1:S
export const DPIS = [150, 240, 300]; // 紙面キャンバスの解像度（select）

// 用紙レイアウト(mm)：余白8mm・下帯14mm・二重罫（外0.7/内0.2・間2mm）。地図は内罫の内側いっぱい。
export function layoutFor(paper = "a4", orient = "landscape"): PageLayout {
	const [s, l] = PAPERS[paper] || PAPERS.a4;
	const [W, H] = orient === "portrait" ? [s, l] : [l, s];
	const m = 8,
		capH = 14;
	const outer = { x: m, y: m, w: W - m * 2, h: H - m * 2 - capH - 2 };
	const inner = { x: outer.x + 2, y: outer.y + 2, w: outer.w - 4, h: outer.h - 4 };
	const cap = { x: m, y: outer.y + outer.h + 2, w: W - m * 2, h: capH };
	return { W, H, outer, inner, cap };
}

/** 縮尺 1:S で刷る時の、地図の zoom。紙の地図幅 mm が w CSS px に当たる */
export const zoomForScale = (S: number, mm: number, w: number): number => Math.log2((metersPerPixel(0) * w) / ((mm / 1000) * S));

// 度→度分秒（"北緯35°41′07″" 形式）。秒の繰り上がり処理つき。
function dms(v: number, pos: string, neg: string): string {
	const h = v < 0 ? neg : pos;
	v = Math.abs(v);
	let d = Math.floor(v),
		mf = (v - d) * 60,
		mi = Math.floor(mf),
		s = Math.round((mf - mi) * 60);
	if (s === 60) {
		s = 0;
		mi++;
	}
	if (mi === 60) {
		mi = 0;
		d++;
	}
	return `${h}${d}°${String(mi).padStart(2, "0")}′${String(s).padStart(2, "0")}″`;
}
// 経緯線ラベル＝辺は「分秒だけ」（度は四隅の表記が持つ＝地形図の作法・枠外余白8mmに収める）。
// ちょうど度線のときだけ「139°」と度で名乗る。秒は刻みが分未満のときだけ添える。
function tickLabel(deg: number, secStep: number): string {
	const neg = deg < 0;
	deg = Math.abs(deg);
	const tot = Math.round(deg * 3600),
		d = Math.floor(tot / 3600),
		mi = Math.floor((tot % 3600) / 60),
		s = tot % 60;
	if (mi === 0 && s === 0) return `${neg ? "-" : ""}${d}°`;
	return `${String(mi).padStart(2, "0")}′${secStep % 60 ? String(s).padStart(2, "0") + "″" : ""}`;
}
// 経緯線の間隔（秒）：紙上でおよそ40〜70mmおきになる「きりのいい」六十進の刻み
const STEPS = [36000, 18000, 7200, 3600, 1800, 1200, 600, 300, 120, 60, 30, 15, 10, 5, 2, 1];
function niceStep(spanDeg: number, mapMm: number): number {
	const target = Math.max(1, mapMm / 55); // 何本ぐらい欲しいか
	const spanSec = spanDeg * 3600;
	for (const st of STEPS) if (spanSec / st >= target) return st;
	return STEPS[STEPS.length - 1];
}
// 縮尺バーのきりのいい長さ（紙上60mm以内で最大）
function niceBar(S: number, maxMM = 60): number {
	const cands = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000];
	let best = cands[0];
	for (const c of cands) if ((c / S) * 1000 <= maxMM) best = c;
	return best;
}

// 紙面の組版：白紙→地図→経緯線→二重罫→北マーク→度分ラベル→四隅経緯度→下帯（題・縮尺バー・出典・出力日）。
export function composePage({
	screen,
	layout,
	S,
	corners,
	attr,
	dpi,
	title,
	t,
}: {
	screen: CanvasImageSource;
	layout: PageLayout;
	S: number;
	corners?: PageCorners | null;
	attr: string[];
	dpi: number;
	title: string;
	t: Words;
}): OffscreenCanvas {
	const MM = dpi / 25.4,
		mm = (v: number) => v * MM;
	const font = "system-ui, sans-serif",
		page = new OffscreenCanvas(Math.round(layout.W * MM), Math.round(layout.H * MM));
	const ctx = page.getContext("2d")!;
	const O = layout.outer,
		I = layout.inner,
		C = layout.cap;
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, page.width, page.height);
	// 地図（切り出しを内罫の内側へ）
	ctx.imageSmoothingQuality = "high";
	ctx.drawImage(screen, mm(I.x), mm(I.y), mm(I.w), mm(I.h));

	// 経緯線：四隅の経緯度から上下辺(経度)・左右辺(緯度)を線形補間＝子午線の収束もそのまま出る
	const grat: Array<{ type: "lon" | "lat"; deg: number; step: number; a: [number, number]; b: [number, number] }> = []; // [{type:"lon"|"lat", deg, a:[xmm,ymm], b:[xmm,ymm]}]
	if (corners && corners.nw && corners.ne && corners.sw && corners.se) {
		const { nw, ne, sw, se } = corners;
		const lonStep = niceStep(Math.abs(ne[0] - nw[0]), I.w),
			latStep = niceStep(Math.abs(nw[1] - sw[1]), I.h);
		const xTop = (lon: number) => I.x + ((lon - nw[0]) / (ne[0] - nw[0])) * I.w;
		const xBot = (lon: number) => I.x + ((lon - sw[0]) / (se[0] - sw[0])) * I.w;
		const yLeft = (lat: number) => I.y + ((lat - nw[1]) / (sw[1] - nw[1])) * I.h;
		const yRight = (lat: number) => I.y + ((lat - ne[1]) / (se[1] - ne[1])) * I.h;
		const first = (lo: number, st: number) => (Math.ceil((lo * 3600) / st) * st) / 3600;
		for (let lon = first(Math.min(nw[0], sw[0]), lonStep); lon <= Math.max(ne[0], se[0]); lon += lonStep / 3600) {
			const xt = xTop(lon),
				xb = xBot(lon);
			if (xt < I.x || xt > I.x + I.w || xb < I.x || xb > I.x + I.w) continue;
			grat.push({ type: "lon", deg: lon, step: lonStep, a: [xt, I.y], b: [xb, I.y + I.h] });
		}
		for (let lat = first(Math.min(sw[1], se[1]), latStep); lat <= Math.max(nw[1], ne[1]); lat += latStep / 3600) {
			const yl = yLeft(lat),
				yr = yRight(lat);
			if (yl < I.y || yl > I.y + I.h || yr < I.y || yr > I.y + I.h) continue;
			grat.push({ type: "lat", deg: lat, step: latStep, a: [I.x, yl], b: [I.x + I.w, yr] });
		}
		ctx.strokeStyle = "rgba(56,80,120,.5)";
		ctx.lineWidth = mm(0.15);
		for (const g of grat) {
			ctx.beginPath();
			ctx.moveTo(mm(g.a[0]), mm(g.a[1]));
			ctx.lineTo(mm(g.b[0]), mm(g.b[1]));
			ctx.stroke();
		}
	}

	// 二重罫（外太・内細）
	ctx.strokeStyle = "#222";
	ctx.lineWidth = mm(0.7);
	ctx.strokeRect(mm(O.x), mm(O.y), mm(O.w), mm(O.h));
	ctx.lineWidth = mm(0.2);
	ctx.strokeRect(mm(I.x), mm(I.y), mm(I.w), mm(I.h));

	// 北マーク（図郭内右上）＝上が北の名乗り。切子矢（カイト型・左半分=墨/右半分=白）＝地図の方位マークの正統・
	// アプリのコンパス針と同じ語彙。地図の上に乗るので白ハローで縁取る（注記と同じ可読の作法）。
	{
		const cx = I.x + I.w - 6,
			ty = I.y + 6.2; // 矢の頂点(mm)
		// カイト形：頂点(0,0)・右裾(+2.1,+6)・切込(0,+4.6)・左裾(-2.1,+6)（compassの針形を踏襲）
		const kite: Array<[number, number]> = [
			[0, 0],
			[2.1, 6],
			[0, 4.6],
			[-2.1, 6],
		];
		const path = (pts: Array<[number, number]>) => {
			ctx.beginPath();
			pts.forEach(([x, y], i) => (i ? ctx.lineTo(mm(cx + x), mm(ty + y)) : ctx.moveTo(mm(cx + x), mm(ty + y))));
			ctx.closePath();
		};
		ctx.lineJoin = "round";
		// ハロー：矢の全形＋Nを白で厚めに
		ctx.font = `700 ${mm(3.1)}px ${font}`;
		ctx.textAlign = "center";
		ctx.textBaseline = "alphabetic";
		ctx.strokeStyle = "rgba(255,255,255,.92)";
		ctx.fillStyle = "rgba(255,255,255,.92)";
		ctx.lineWidth = mm(1.1);
		path(kite);
		ctx.stroke();
		ctx.fill();
		ctx.lineWidth = mm(0.9);
		ctx.strokeText("N", mm(cx), mm(ty - 1.4));
		// 本体：左半分=墨・右半分=白+細い墨縁、Nは墨
		ctx.fillStyle = "#222";
		path([kite[0], kite[3], kite[2]]);
		ctx.fill();
		ctx.fillStyle = "#fff";
		ctx.strokeStyle = "#222";
		ctx.lineWidth = mm(0.22);
		path([kite[0], kite[1], kite[2]]);
		ctx.fill();
		ctx.stroke();
		path([kite[0], kite[3], kite[2]]);
		ctx.stroke(); // 左半分も同じ細縁＝輪郭を締める
		ctx.fillStyle = "#222";
		ctx.fillText("N", mm(cx), mm(ty - 1.4));
	}

	// 経緯線の度分ラベル（枠外・四隅の表記と衝突する端は避ける）
	ctx.fillStyle = "#333";
	ctx.font = `${mm(2.1)}px ${font}`;
	for (const g of grat) {
		const label = tickLabel(g.deg, g.step);
		if (g.type === "lon") {
			if (g.a[0] < O.x + 42 || g.a[0] > O.x + O.w - 42) continue; // 隅の経緯度表記（約38mm幅）の席を空ける
			ctx.textAlign = "center";
			ctx.textBaseline = "bottom";
			ctx.fillText(label, mm(g.a[0]), mm(O.y - 0.8));
		} else {
			if (g.a[1] < O.y + 6 || g.a[1] > O.y + O.h - 6) continue;
			ctx.textAlign = "right";
			ctx.textBaseline = "middle";
			ctx.fillText(label, mm(O.x - 1), mm(g.a[1]));
		}
	}

	// 四隅の経緯度（度分秒・枠外）
	if (corners) {
		const fmt = (c: LonLat | null | undefined) => (c ? `${dms(c[1], t("N"), t("S"))} ${dms(c[0], t("E"), t("W"))}` : "");
		ctx.fillStyle = "#222";
		ctx.font = `${mm(2.3)}px ${font}`;
		ctx.textBaseline = "bottom";
		ctx.textAlign = "left";
		corners.nw && ctx.fillText(fmt(corners.nw), mm(O.x), mm(O.y - 0.8));
		ctx.textAlign = "right";
		corners.ne && ctx.fillText(fmt(corners.ne), mm(O.x + O.w), mm(O.y - 0.8));
		ctx.textBaseline = "top";
		ctx.textAlign = "left";
		corners.sw && ctx.fillText(fmt(corners.sw), mm(O.x), mm(O.y + O.h + 0.8));
		ctx.textAlign = "right";
		corners.se && ctx.fillText(fmt(corners.se), mm(O.x + O.w), mm(O.y + O.h + 0.8));
	}

	// 下帯：左=題・出力日／中=縮尺と縮尺バー／右=出典
	ctx.fillStyle = "#222";
	ctx.textAlign = "left";
	ctx.textBaseline = "alphabetic";
	ctx.font = `600 ${mm(2.7)}px ${font}`;
	ctx.fillText(title, mm(C.x), mm(C.y + 5.4), mm(C.w * 0.34)); // 長い題は左1/3幅に詰める
	ctx.font = `${mm(2.1)}px ${font}`;
	ctx.fillStyle = "#555";
	ctx.fillText(t("Printed $1", new Date().toLocaleDateString("sv-SE")), mm(C.x), mm(C.y + 9.4)); // sv-SE＝ローカル日付のYYYY-MM-DD表記
	// 縮尺（中央）＋バー
	ctx.fillStyle = "#222";
	ctx.textAlign = "center";
	ctx.font = `600 ${mm(3.2)}px ${font}`;
	ctx.fillText(`1:${S.toLocaleString()}`, mm(layout.W / 2), mm(C.y + 5.6));
	const bar = niceBar(S),
		barMM = (bar / S) * 1000,
		bx = layout.W / 2 - barMM / 2,
		by = C.y + 8.8;
	ctx.strokeStyle = "#222";
	ctx.lineWidth = mm(0.4);
	ctx.beginPath();
	ctx.moveTo(mm(bx), mm(by));
	ctx.lineTo(mm(bx + barMM), mm(by)); // 横棒
	ctx.moveTo(mm(bx), mm(by - 1.4));
	ctx.lineTo(mm(bx), mm(by)); // 左端ティック
	ctx.moveTo(mm(bx + barMM / 2), mm(by - 0.9));
	ctx.lineTo(mm(bx + barMM / 2), mm(by)); // 中央ティック
	ctx.moveTo(mm(bx + barMM), mm(by - 1.4));
	ctx.lineTo(mm(bx + barMM), mm(by)); // 右端ティック
	ctx.stroke();
	ctx.font = `${mm(2.1)}px ${font}`;
	ctx.textAlign = "left";
	ctx.fillText(bar >= 1000 ? `${bar / 1000} km` : `${bar} m`, mm(bx + barMM + 1.6), mm(by + 0.7));
	// 出典（右寄せ・複数行）
	ctx.textAlign = "right";
	ctx.fillStyle = "#555";
	let size = 1.9,
		lines = attr;
	for (; size > 0.9; size -= 0.2) {
		ctx.font = `${mm(size)}px ${font}`;
		lines = wrap(ctx, attr, mm(C.w * 0.3));
		if (lines.length * size * 1.4 < C.h) break;
	} // 出典は全部載せる＝入るまで字を小さく
	lines.forEach((l, i) => ctx.fillText(l, mm(C.x + C.w), mm(C.y + 3 + i * size * 1.4), mm(C.w * 0.33)));
	return page;
}

// 紙面canvas→単ページPDF（依存ゼロの自前ライタ）：JPEG を DCTDecode でそのまま埋める最小構造。
// MediaBox に用紙の実寸(pt=1/72inch)を書く＝「100%（実際のサイズ）で印刷」すれば縮尺が厳密に出る。
export async function pdfFromCanvas(canvas: OffscreenCanvas, Wmm: number, Hmm: number): Promise<Blob> {
	const jpg = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
	const Wpt = ((Wmm * 72) / 25.4).toFixed(2),
		Hpt = ((Hmm * 72) / 25.4).toFixed(2);
	const enc = new TextEncoder();
	const content = `q\n${Wpt} 0 0 ${Hpt} 0 0 cm\n/Im1 Do\nQ\n`;
	const objs: Array<string | { dict: string; stream: Uint8Array }> = [
		`<< /Type /Catalog /Pages 2 0 R >>`,
		`<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${Wpt} ${Hpt}] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>`,
		{ dict: `<< /Length ${content.length} >>`, stream: enc.encode(content) },
		{
			dict: `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`,
			stream: jpg,
		},
	];
	const chunks: Uint8Array[] = [enc.encode("%PDF-1.4\n")];
	let off = chunks[0].length;
	const xref: number[] = [];
	objs.forEach((o, i) => {
		xref.push(off);
		const head = enc.encode(`${i + 1} 0 obj\n${typeof o === "string" ? o : o.dict}\n`);
		chunks.push(head);
		off += head.length;
		if (typeof o !== "string") {
			const s1 = enc.encode("stream\n");
			chunks.push(s1, o.stream);
			off += s1.length + o.stream.length;
			const s2 = enc.encode("\nendstream\n");
			chunks.push(s2);
			off += s2.length;
		}
		const tail = enc.encode("endobj\n");
		chunks.push(tail);
		off += tail.length;
	});
	const startxref = off;
	const xrefStr =
		`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
		xref.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
		`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
	chunks.push(enc.encode(xrefStr));
	return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}
