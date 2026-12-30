// 道路番号の標識：日本は国道のおにぎりと高速の緑の盾（v2 の packages/globe/src/shields.ts と同じ形）、他の国は白い札。字の canvas に描き、道が傾いても寝かせない。
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** 標識 1 枚。kind＝国道・高速・その他 */
export interface Sign {
	text: string;
	kind: "route" | "express" | "plain";
}

/** 日本の中か（おおまかな箱：対馬と与那国まで入れ、済州島・釜山・台湾・樺太・沿海州を外す） */
export const inJapan = (lon: number, lat: number): boolean =>
	lon > 122.9 &&
	lon < 154 &&
	lat > 20 &&
	lat < 45.6 &&
	(lat < 31 || lon > 128.2) &&
	(lat < 34.75 || lon > 130) &&
	(lat < 36.8 || lon > 132.5) &&
	(lat < 41.5 || lon > 138);

/** 道の属性から標識を決める。番号の無い道・長い名前の番号・日本の県道は出さない。いくつも持つ道は、短い方から 2 つまで */
export function signsOf(props: Record<string, unknown>, japan: boolean): Sign[] {
	const refs =
			typeof props.ref === "string"
				? [
						...new Set(
							props.ref
								.split(/[;,]/)
								.map((s) => s.trim())
								.filter((s) => s && s.length <= 6),
						),
					]
				: [],
		detail = String(props.kind_detail ?? "");
	return refs
		.flatMap((text): Sign[] => {
			if (!japan) return [{ text, kind: "plain" }];
			if (/^(E|C)\d{1,3}[A-Z]?$/.test(text) || text === "CA") return [{ text, kind: "express" }];
			return /^\d{1,3}$/.test(text) && detail.startsWith("trunk") ? [{ text, kind: "route" }] : [];
		})
		.sort((a, b) => a.text.length - b.text.length || (a.text < b.text ? -1 : 1))
		.slice(0, 2);
}

let onigiri: Path2D | null = null;
const FONT = "system-ui, sans-serif";
/** 大きさ（CSS px） */
export const signSize = ({ text, kind }: Sign): [number, number] =>
	kind === "route" ? [21, 20] : kind === "express" ? [Math.max(26, 10 + text.length * 7), 18] : [Math.max(20, 9 + text.length * 7), 16];
/** (x, y) を真ん中に描く */
export function drawSign(g: Ctx, s: Sign, x: number, y: number): void {
	const [w, h] = signSize(s);
	g.save();
	g.textAlign = "center";
	g.textBaseline = "middle";
	g.lineJoin = "round";
	if (s.kind === "route") {
		onigiri ??= new Path2D(
			"m227 425c25 0 48-10 66-26 69-69 120-155 146-249 3-8 5-19 5-30 0-45-31-83-74-94-46-11-92-17-143-17s-97 6-143 17c-43 11-74 49-74 94 0 11 2 21 5 30 26 94 77 180 146 249 18 16 41 26 66 26z",
		);
		g.translate(x - w / 2, y - h / 2);
		g.scale(w / 455, h / 435);
		g.fillStyle = "#0140ff";
		g.fill(onigiri);
		g.strokeStyle = "#fff";
		g.lineWidth = 16;
		g.stroke(onigiri);
		g.fillStyle = "#fff";
		g.font = `bold ${s.text.length >= 3 ? 175 : 210}px ${FONT}`;
		g.fillText(s.text, 227, 185);
		g.restore();
		return;
	}
	const green = s.kind === "express";
	g.beginPath();
	g.roundRect(x - w / 2, y - h / 2, w, h, 3.5);
	g.fillStyle = green ? "#0a7a3e" : "#fff";
	g.fill();
	g.beginPath();
	g.roundRect(x - w / 2 + 1.5, y - h / 2 + 1.5, w - 3, h - 3, 2.5);
	g.strokeStyle = green ? "#fff" : "#6b7280";
	g.lineWidth = 1;
	g.stroke();
	g.fillStyle = green ? "#fff" : "#374151";
	g.font = `bold 11px ${FONT}`;
	g.fillText(s.text, x, y + 0.5);
	g.restore();
}
