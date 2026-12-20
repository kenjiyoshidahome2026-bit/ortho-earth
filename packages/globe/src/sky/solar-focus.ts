// 太陽系圏（z<1）の操作盤：天体をクリックすると視点の軸（注視点）をその天体へ移し、説明の札を出す。
// 左下の緯度経度の欄（#pos）は太陽系圏では意味が無い（宇宙＝「—」）＝その間は同じ場所に時刻の設定を出す（Kenji 2026-12-21）。
// 作り：注視点を天体へ移すのはエンジンの追従（map.follow）＝的の真下の地表の経緯度＋高さ（cam.centerAlt）で、cameraState が注視点を天体に置く。
//   天体の位置は solarsky.ts の targetOf（太陽系圏の絵と同じ式＝描いた所にぴったり）。追従は毎フレーム（時計が進むと天体と一緒に動く）。
//   ドラッグ＝天体のまわりを回る（方位・傾き・core input の spacePivot）。寄り（z）は太陽系圏の中（z<1）に留める＝地球の地図の段に入らない。
//   地球をクリック・札の × ＝地球の軸へ戻る（注視点の高さを 0 へ滑らかに戻して、元の注視点の流儀に戻す）。
import { tr, getLang } from "../i18n.ts";
import { dockStack } from "../gadgets/stack.ts";
import { speedLabel, fmtLocal } from "../gadgets/clock.ts";
import { byId, bodyPos, AU_KM, LIGHT_MIN_PER_AU } from "@ortho-earth/ephem";
import type { CameraPose } from "@ortho-earth/core/camera";
import type { Clock } from "@ortho-earth/ephem/clock";
import type { SolarSky } from "../solarsky.ts";

const t = tr();
const WORLD_PX = 256;
const ZOOM_CAP = 0.95;   // 注視中の寄りの上限＝太陽系圏（z<1）の内側

// 天体の説明（英語が訳のキー＝t("…") の字面のまま並べる＝i18n の走査に見せる）。数は事実の行（半径・距離・自転・公転）で別に出す
const ABOUT_T = (id: string): string => (({
	sun: t("The star at the center of the Solar System. It holds 99.86% of the Solar System's mass."),
	mercury: t("The smallest planet and the closest to the Sun. With almost no air, its days are scorching and its nights freezing."),
	venus: t("Nearly Earth's twin in size, wrapped in clouds of sulfuric acid. Its thick carbon dioxide air makes it the hottest planet."),
	earth: t("Our home, the only world known to have life and liquid water on its surface."),
	moon: t("Earth's only natural satellite. It always shows Earth the same face; its phases follow the angle of the sunlight."),
	mars: t("The red planet, colored by rusty dust. It has the largest volcano in the Solar System, Olympus Mons."),
	jupiter: t("The largest planet, a giant ball of gas. Its Great Red Spot is a storm bigger than Earth."),
	saturn: t("A gas giant with bright rings of ice and rock. It is lighter than water for its size."),
	uranus: t("An ice giant lying on its side: its axis is tilted about 98°, so it rolls along its orbit."),
	neptune: t("The farthest planet, an ice giant with the fastest winds in the Solar System."),
	pluto: t("A dwarf planet in the Kuiper belt, a planet until 2006. Its heart-shaped plain is frozen nitrogen."),
}) as Record<string, string>)[id] ?? "";

/** 追従の手綱（map.follow の戻り＝lerp・zoom は途中で書き換える） */
interface FollowLike { stop(): void; lerp: number; zoom: number | null }
export interface SolarFocusDeps {
	mapEl: HTMLElement; cam: CameraPose; size: { w: number; h: number }; clock: Clock;
	solar(): SolarSky | null;
	follow(target: (ms: number) => [number, number, number] | null, o: { zoom?: number; lerp?: number; stopOnGesture?: boolean }): FollowLike | null;
	unfollow(): void;
	flying(): boolean;
	getMaxZoom(): number; setMaxZoom(z: number | null): void;
	/** 注視点の高さの流儀（globe.ts の centerElevMode／centerElevFixed）を読む・書く */
	elev: { mode: unknown; fixed: number | null };
	syncCenterAlt(): void;
	posEl: HTMLElement;
	onTime(fn: () => void): void;
	requestDraw(): void; onMove(): void;
}
export interface SolarFocus {
	/** 今、地球以外の天体を注視しているか（ドラッグ＝天体のまわりを回る・寄りは中心で） */
	readonly active: boolean;
	/** 画面のクリック（CSS px）。太陽系圏で天体に当たったら処理して true */
	click(x: number, y: number): boolean;
	/** 天体を注視する（"earth"・null＝地球の軸へ戻る）＝クリックと同じ（検証窓・台本の口） */
	focusOn(id: string | null): void;
	/** render() 毎（太陽系圏の出入り・注視の着地・戻り） */
	frame(inSolar: boolean): void;
	destroy(): void;
}

export function createSolarFocus(d: SolarFocusDeps): SolarFocus {
	const { cam, clock } = d;
	const LANG = getLang(), MYRIAD = new Set(["ja", "zh", "ko"]);
	const nfmt = (n: number, dg?: number) => n.toLocaleString(LANG, dg === undefined ? undefined : { minimumFractionDigits: dg, maximumFractionDigits: dg });
	let focus: string | null = null, fol: FollowLike | null = null, t0 = 0;
	let saved: { mode: unknown; fixed: number | null; maxZoom: number } | null = null;   // 注視を始める前の注視点の流儀と寄りの上限（戻す時に戻す）
	let returning = false, shown = false, uiAt = 0, infoKey = "";

	// ---- 左下の札（説明）と時刻の欄 ----
	const box = "background:rgba(16,24,44,.62);border:1px solid rgba(255,255,255,.16);border-radius:8px;color:#dbe3f0;font:12px/1.45 system-ui,'Helvetica Neue',sans-serif;"
		+ "-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);box-shadow:0 2px 10px rgba(0,0,0,.3)";
	const btn = "min-width:28px;padding:2px 6px;border:1px solid rgba(255,255,255,.22);border-radius:5px;background:rgba(255,255,255,.06);color:inherit;font:inherit;cursor:pointer";
	const timeEl = document.createElement("div");
	timeEl.id = "solar-time";
	timeEl.style.cssText = box + ";display:none;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 8px;max-width:min(360px,calc(100vw - 24px))";
	// 再生の三つ組は RTL でも鏡像にしない（dir="ltr"＝時計のガジェット・solar と同じ）
	timeEl.innerHTML = `<span dir="ltr" style="display:inline-flex;gap:4px">
			<button type="button" class="st-slower" style="${btn}" title="${t("Slower — keep pressing to run time backwards")}">◀◀</button>
			<button type="button" class="st-play" style="${btn}" title="${t("Play / pause")}">❚❚</button>
			<button type="button" class="st-faster" style="${btn}" title="${t("Faster")}">▶▶</button></span>
		<span class="st-speed" style="min-width:6em;text-align:center;opacity:.85"></span>
		<input class="st-dt" type="datetime-local" min="1800-01-01T00:00" max="2049-12-31T23:59" step="60" title="${t("Set date & time (valid 1800–2050)")}" style="font:inherit;color:inherit;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.22);border-radius:5px;padding:1px 4px;color-scheme:dark">
		<button type="button" class="st-now" style="${btn}" title="${t("Back to the present")}">${t("Now")}</button>`;
	const cardEl = document.createElement("div");
	cardEl.id = "solar-card";
	cardEl.style.cssText = box + ";display:none;padding:7px 10px 8px;max-width:min(320px,calc(100vw - 24px))";
	const dock = dockStack(d.mapEl);
	dock.append(timeEl, cardEl);   // ドックは下から積む＝時刻が下・札がその上
	const q = <E extends HTMLElement>(s: string) => timeEl.querySelector<E>(s)!;
	const dt = q<HTMLInputElement>(".st-dt");
	let editing = false, dtShown = "";
	q<HTMLButtonElement>(".st-slower").onclick = () => clock.slower();
	q<HTMLButtonElement>(".st-faster").onclick = () => clock.faster();
	q<HTMLButtonElement>(".st-play").onclick = () => clock.toggle();
	q<HTMLButtonElement>(".st-now").onclick = () => clock.live();
	dt.addEventListener("focus", () => editing = true);
	dt.addEventListener("blur", () => editing = false);
	dt.addEventListener("change", () => { const v = new Date(dt.value).getTime(); if (Number.isFinite(v)) clock.setTime(v); });
	// 札と時刻の欄の上の操作は地図に渡さない（クリックが天体の当たり判定・ドラッグにならない）
	for (const el of [timeEl, cardEl]) for (const ev of ["pointerdown", "wheel", "dblclick"]) el.addEventListener(ev, e => e.stopPropagation());
	const syncTime = (force = false) => {
		if (!shown) return;
		const now = performance.now(); if (!force && now - uiAt < 250) return; uiAt = now;
		q(".st-speed").textContent = clock.label(speedLabel);
		q(".st-play").textContent = clock.playing ? "❚❚" : "▶";
		const v = fmtLocal(clock.time);
		if (!editing && v !== dtShown) dt.value = dtShown = v;
		renderCard();
	};
	d.onTime(() => syncTime(true));
	const liveTimer = setInterval(() => { if (shown) syncTime(true); }, 1000);   // 実時間でも分と距離が進む

	const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
	function renderCard(): void {
		const sky = d.solar();
		const id = focus;
		let html: string;
		if (!id) html = `<div style="opacity:.75">${esc(t("Click a planet, the Moon or the Sun to center the view on it and read about it"))}</div>`;
		else {
			const b = byId[id], date = clock.date, name = sky?.name(id) ?? id;
			const p = bodyPos(id, date), e = bodyPos("earth", date);
			const rSun = Math.hypot(p[0], p[1], p[2]), rE = Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]);
			const lm = rE * LIGHT_MIN_PER_AU;
			const light = lm < 1.5 ? t("$1 s", nfmt(lm * 60, 0)) : t("$1 min ##duration", nfmt(lm, 1));
			const rot = b.rotHours < 48 ? t("$1 h", nfmt(b.rotHours, 1)) : t("$1 days", nfmt(b.rotHours / 24, 1));
			const orb = b.periodDays < 1000 ? t("$1 days", nfmt(b.periodDays, b.periodDays < 30 ? 2 : 1)) : t("$1 years", nfmt(b.periodDays / 365.25, 1));
			const far = MYRIAD.has(LANG) ? t("$1 hundred million km", nfmt(rSun * AU_KM / 1e8, 2)) : t("$1 million km", nfmt(Math.round(rSun * AU_KM / 1e6)));
			const rows = id === "sun" ? [t("Radius $1 km", nfmt(b.radiusKm)), t("Spectral type G2V"), t("Rotation ≈ 25 days (equator)")]
				: [
					b.note ? t(b.note) : "",
					t("Radius $1 km", nfmt(b.radiusKm)),
					id === "moon" ? t("From $1: $2 km", sky?.name("earth") ?? "Earth", nfmt(Math.round(rE * AU_KM))) : id !== "earth" ? t("From Earth $1 AU · light $2", nfmt(rE, 3), light) : "",
					id !== "moon" ? t("From Sun $1 AU ($2)", nfmt(rSun, 3), far) : "",
					b.rot.Wd < 0 ? t("Rotation $1 (retrograde)", rot) : t("Rotation $1", rot),
					id !== "moon" && b.periodDays ? t("Orbit $1", orb) : "",
				];
			html = `<div style="display:flex;align-items:center;gap:8px"><b style="font-size:14px;color:#fff">${esc(name)}</b>`
				+ `<button type="button" class="sc-close" style="margin-inline-start:auto;${btn};min-width:0;padding:0 6px" title="${esc(t("Back to Earth"))}" aria-label="${esc(t("Back to Earth"))}">×</button></div>`
				+ `<div style="margin:3px 0 4px">${esc(ABOUT_T(id))}</div>`
				+ rows.filter(Boolean).map(r => `<div style="font-size:11px;opacity:.82">${esc(r)}</div>`).join("");
		}
		if (html === infoKey) return;
		infoKey = html; cardEl.innerHTML = html;
		const c = cardEl.querySelector<HTMLButtonElement>(".sc-close");
		if (c) c.onclick = () => release();
	}

	// ---- 注視 ----
	// その天体が画面に収まる寄りの上限（注視点からの距離＝半径の 4 倍）。camera.ts の camDist＝(2π/(2^z·256·dpr))·(H/2)/tan(fovy/2) の逆
	function capFor(id: string): number {
		const b = byId[id], R = b.radiusKm / 6371 * (b.ring ? b.ring.outer : 1), dpr = cam.dpr || 1, fovy = cam.fovy || 50 * Math.PI / 180;
		const z = Math.log2(2 * Math.PI * (d.size.h / 2) / (Math.tan(fovy / 2) * WORLD_PX * dpr * R * 4));
		return Math.min(ZOOM_CAP, z);
	}
	function focusOn(id: string): void {
		const sky = d.solar(); if (!sky) return;
		if (id === "earth") { release(); return; }
		if (!saved) saved = { mode: d.elev.mode, fixed: d.elev.fixed, maxZoom: d.getMaxZoom() };
		returning = false;
		focus = id; sky.focus = id;
		const cap = capFor(id);
		d.setMaxZoom(cap);
		fol = d.follow(ms => sky.targetOf(id, ms), { zoom: cap, lerp: 0.12, stopOnGesture: false });
		t0 = performance.now();
		cam.pitch = 0.3;   // 傾き 0＝地球から望遠鏡で見た向き（targetOf）。少し斜めから＝立体に見える
		infoKey = ""; renderCard(); d.requestDraw();
	}
	function release(): void {
		if (!focus && !returning) return;
		fol = null; d.unfollow();
		focus = null; const sky = d.solar(); if (sky) sky.focus = null;
		returning = !!saved;
		infoKey = ""; renderCard(); d.requestDraw();
	}
	function frame(inSolar: boolean): void {
		if (inSolar !== shown) {
			shown = inSolar;
			timeEl.style.display = inSolar ? "flex" : "none";
			cardEl.style.display = inSolar ? "block" : "none";
			if (inSolar) { d.posEl.style.display = "none"; syncTime(true); }
			else if (focus) release();
		}
		if (focus && d.flying()) release();   // 地図の飛行（検索・ボタン）が来た＝注視をやめて飛行に任せる
		if (focus && fol && performance.now() - t0 > 1500 && fol.lerp < 1) { fol.lerp = 1; fol.zoom = null; }   // 着いた＝以後は天体にぴったり付いて行く・寄りは人に返す
		if (returning && saved) {   // 地球へ戻る＝注視点の高さを滑らかに 0 へ
			const f = d.elev.fixed ?? 0, nf = f * 0.85;
			if (Math.abs(nf) > 1e5) { d.elev.mode = nf; d.elev.fixed = nf; d.syncCenterAlt(); d.onMove(); d.requestDraw(); }
			else {
				d.elev.mode = saved.mode; d.elev.fixed = saved.fixed;
				cam.centerAlt = saved.fixed ?? 0;
				d.setMaxZoom(saved.maxZoom === Infinity ? null : saved.maxZoom);
				saved = null; returning = false;
				d.syncCenterAlt(); d.onMove(); d.requestDraw();
			}
		}
		if (shown) syncTime();
	}
	function click(x: number, y: number): boolean {
		if (!shown) return false;
		const id = d.solar()?.pick(x, y);
		if (!id) return false;
		if (id === focus) return true;
		focusOn(id);
		return true;
	}
	return {
		get active() { return !!focus; },
		click, frame, focusOn: id => id && id !== "earth" ? focusOn(id) : release(),
		destroy() { clearInterval(liveTimer); timeEl.remove(); cardEl.remove(); },
	};
}
