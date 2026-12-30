// 選んだ星の札：大きさ・距離・自転・公転。中身と言葉は v2 の太陽系の頁（apps/solar）と同じ。
import type { Globe } from "../src/globe.ts";
import { AU_KM, bodyPos, byId, satById, satPos } from "../src/ephem.ts";
import type { Vec3 } from "../src/ephem.ts";

/** 光が 1 天文単位を進む時間（分） */
const LIGHT_MIN = AU_KM / 299792.458 / 60;
/** 距離を億で読む言語 */
const MYRIAD = /^(ja|zh|ko)$/;
const far = (a: Vec3, b: Vec3 = [0, 0, 0]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 札の行。names＝星の名前・t＝文言。数は時刻 at の物 */
export function facts(id: string, at: Date, names: Record<string, string>, t: (s: string) => string, lang: string): string[] {
	const b = byId[id] ?? satById[id],
		parent = id === "moon" ? "earth" : satById[id]?.parent;
	const say = (key: string, ...v: string[]): string => t(key).replace(/\$(\d)/g, (_, i) => v[+i - 1]),
		n = (v: number, d = 0): string => v.toLocaleString(lang, { minimumFractionDigits: d, maximumFractionDigits: d }),
		name = (k: string): string => names[k] ?? (byId[k] ?? satById[k]).name;
	if (id === "sun") return [say("Radius $1 km", n(b.radiusKm)), t("Spectral type G2V"), t("Rotation ≈ 25 days (equator)")];
	const pos = satById[id] ? satPos(id, at) : bodyPos(id, at),
		sun = far(pos),
		earth = far(pos, bodyPos("earth", at)),
		light = earth * LIGHT_MIN,
		time = light < 1.5 ? say("$1 s", n(light * 60, 1)) : say("$1 min", n(light, 1));
	const turn = b.rotHours < 48 ? say("$1 h", n(b.rotHours, 1)) : say("$1 days", n(b.rotHours / 24, 1)),
		orbit =
			b.periodDays < 1000 ? say("$1 days", n(b.periodDays, b.periodDays < 30 ? 2 : 1)) : say("$1 years", n(b.periodDays / 365.25, 1));
	return [
		id === "pluto" || byId[id]?.dwarf ? t("Dwarf planet") : parent ? say("Moon of $1", name(parent)) : "",
		say("Radius $1 km", n(b.radiusKm, b.radiusKm < 100 ? 1 : 0)),
		id === "moon"
			? say("$1 · light $2", say("From $1: $2 km", name("earth"), n(earth * AU_KM)), time)
			: parent
				? say("From $1: $2 km", name(parent), n(satById[id].aKm))
				: "",
		say(
			"From Sun $1 AU ($2)",
			n(sun, 2),
			MYRIAD.test(lang) ? say("$1 hundred million km", n((sun * AU_KM) / 1e8, 2)) : say("$1 million km", n((sun * AU_KM) / 1e6)),
		),
		id === "moon" ? "" : say("From Earth $1 AU · light $2", n(earth, 2), time),
		say(b.rot.Wd < 0 ? "Rotation $1 (retrograde)" : "Rotation $1", turn),
		b.periodDays ? say("Orbit $1", orbit) : "",
	].filter(Boolean);
}

const INNER = new Set(["mercury", "venus"]);
/** 札を作る。下のボタンは、月の表と裏・惑星の昼の面（内惑星は地球側）とその裏へ向ける。返る関数＝その星の札を出す（星の一覧で、今居る星をもう一度押した時のため） */
export function buildFacts(
	box: HTMLElement,
	globe: Globe,
	names: Record<string, string>,
	words: Record<string, string>,
	lang: string,
): (id: string) => void {
	const t = (s: string): string => words[s] ?? s,
		close = Object.assign(document.createElement("button"), {
			type: "button",
			className: "close",
			textContent: "×",
			ariaLabel: t("Close"),
		});
	const side = (far: boolean): HTMLButtonElement => {
			const b = Object.assign(document.createElement("button"), { type: "button" });
			b.onclick = (e) => {
				e.stopPropagation();
				void globe.showFace(far);
			};
			return b;
		},
		front = side(false),
		back = side(true),
		faces = document.createElement("div");
	faces.className = "faces";
	faces.append(front, back);
	back.textContent = t("Far side");
	const fill = (id: string): void => {
		const title = document.createElement("b");
		title.textContent = names[id] ?? id;
		front.textContent = t(id === "moon" ? "Near side" : INNER.has(id) ? "Earth side" : "Day side");
		faces.hidden = id === "sun";
		box.replaceChildren(
			title,
			...facts(id, new Date(globe.time), names, t, lang).map((s) => {
				const p = document.createElement("p");
				p.dir = "auto";
				p.textContent = s;
				return p;
			}),
			faces,
			close,
		);
	};
	const hide = (): void => {
			box.hidden = true;
		},
		show = (id: string): void => {
			if (id === "earth") {
				hide();
				return;
			}
			fill(id);
			box.hidden = false;
		};
	let now = globe.body;
	globe.on("body", (id) => {
		if (id === now) return;
		now = id;
		show(id);
	}); // 出典が増えた時にも来る＝星が替わった時だけ
	globe.on("idle", () => {
		if (!box.hidden) fill(now);
	}); // 時刻を変えたら、距離も変わる
	box.onclick = hide;
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !box.hidden && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
			e.preventDefault();
			hide();
		}
	});
	return show;
}
