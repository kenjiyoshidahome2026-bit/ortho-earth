// 太陽系圏（z<1）の操作盤：天体をクリックすると視点の軸（注視点）をその天体へ移し、説明の札を出す。
// 左下の緯度経度の欄（#pos）は太陽系圏では意味が無い（宇宙＝「—」）＝その間は同じ場所に時刻の設定を出す（Kenji 2026-12-21）。
// 作り：注視点を天体へ移すのはエンジンの追従（map.follow）＝的の真下の地表の経緯度＋高さ（cam.centerAlt）で、cameraState が注視点を天体に置く。
//   天体の位置は solarsky.ts の targetOf（太陽系圏の絵と同じ式＝描いた所にぴったり）。追従は毎フレーム（時計が進むと天体と一緒に動く）。
//   ドラッグ＝天体のまわりを回る（方位・傾き・core input の spacePivot）。寄りは地球の段（cam.zoom）を ZB に留め、それより寄る分は cam.spaceZoom に積む
//   （camera.ts＝camDist だけ縮む・core input の spaceBase）＝月や惑星の表面近くまで寄っても地球の地図の段（タイル）に入らない（2026-12-21）。
//   地球をクリック・札の × ＝地球の軸へ戻る（注視点の高さを 0 へ滑らかに戻して、元の注視点の流儀に戻す）。
import { tr, getLang } from "../i18n.ts";
import { dockStack } from "../gadgets/stack.ts";
import { speedLabel, fmtLocal } from "../gadgets/clock.ts";
import { byId, satById, bodyPos, satPos, AU_KM, LIGHT_MIN_PER_AU } from "@ortho-earth/ephem";
import type { CameraPose } from "@ortho-earth/core/camera";
import type { Clock } from "@ortho-earth/ephem/clock";
import type { SolarSky } from "../solarsky.ts";

const t = tr();
const WORLD_PX = 256;
export const SPACE_BASE = 0.9;   // 注視中の地球の段の z（太陽系圏 z<1 の内側）＝これより寄る分は cam.spaceZoom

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
	/** 星座の点灯の切り替え（C キー） */
	toggleConstellations?(): void;
	/** URL（f=・fz=）を今の注視に書き直す（着いた時・戻った時） */
	saveView?(): void;
}
export interface SolarFocus {
	/** 今、地球以外の天体を注視しているか（ドラッグ＝天体のまわりを回る・寄りは中心で） */
	readonly active: boolean;
	/** 画面のクリック（CSS px）。太陽系圏で天体に当たったら処理して true */
	click(x: number, y: number): boolean;
	/** 天体を注視する（"earth"・null＝地球の軸へ戻る）＝クリックと同じ（検証窓・台本の口） */
	focusOn(id: string | null): void;
	/** 注視している天体（null＝地球） */
	readonly focusId: string | null;
	/** 寄りの総量（cam.zoom＋cam.spaceZoom）＝URL の fz= */
	readonly totalZoom: number;
	/** URL の f=・fz= から注視を戻す（太陽系圏の絵が読めた所で着く・null＝地球） */
	restore(id: string | null, zTotal: number | null): void;
	/** render() 毎（太陽系圏の出入り・注視の着地・戻り） */
	frame(inSolar: boolean): void;
	destroy(): void;
}

export function createSolarFocus(d: SolarFocusDeps): SolarFocus {
	const { cam, clock } = d;
	const LANG = getLang(), MYRIAD = new Set(["ja", "zh", "ko"]);
	const nfmt = (n: number, dg?: number) => n.toLocaleString(LANG, dg === undefined ? undefined : { minimumFractionDigits: dg, maximumFractionDigits: dg });
	let focus: string | null = null, fol: FollowLike | null = null;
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
		<button type="button" class="st-now" style="${btn}" title="${t("Back to the present")}">${t("Now")}</button>
		<span class="st-scale" style="flex-basis:100%;display:flex;align-items:center;gap:6px;font-size:11px;opacity:.85"><span class="st-scale-bar" style="height:5px;border:1px solid #cdd6e6;border-top:0"></span><span class="st-scale-txt"></span></span>`;
	const cardEl = document.createElement("div");
	cardEl.id = "solar-card";
	cardEl.style.cssText = box + ";display:none;padding:7px 10px 8px;max-width:min(320px,calc(100vw - 24px))";
	// 天体の一覧（/solar/ の下段のチップ）＝押すとその天体へ。太陽は二段：初手は太陽系の全景、全景でもう一度押すと太陽の近景（押すたび行き来）。地球＝地球の軸へ戻る
	const CHIPS = ["sun", "mercury", "venus", "earth", "moon", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto"];
	const chipsEl = document.createElement("div");
	chipsEl.id = "solar-chips";
	chipsEl.style.cssText = "display:none;flex-wrap:wrap;gap:4px;max-width:min(360px,calc(100vw - 24px))";
	const chipBtn = btn + ";font-size:11px;padding:1px 7px;border-radius:10px;background:rgba(16,24,44,.62);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)";
	let chipsLang = "";
	function renderChips(): void {
		const sky = d.solar(); if (!sky) return;
		const k = CHIPS.map(id => sky.name(id)).join("|");
		if (k !== chipsLang) {
			chipsLang = k;
			chipsEl.innerHTML = CHIPS.map(id => `<button type="button" data-id="${id}" style="${chipBtn}" title="${esc(id === "sun" ? t("Solar system view (press again for a close-up)") : t("Visit $1", sky.name(id)))}">${esc(sky.name(id))}</button>`).join("");
			chipsEl.querySelectorAll<HTMLButtonElement>("button").forEach(b => b.onclick = () => chip(b.dataset.id!));
		}
		const on = focus === "sun" ? "sun" : focus ? (satById[focus]?.parent ?? focus) : "earth";   // 衛星を見ている間は親を灯す
		chipsEl.querySelectorAll<HTMLButtonElement>("button").forEach(b => { const a = b.dataset.id === on; b.style.borderColor = a ? "rgba(150,180,255,.9)" : "rgba(255,255,255,.22)"; b.style.color = a ? "#fff" : "inherit"; });
	}
	function chip(id: string): void {
		if (id === "earth") { release(); return; }
		if (id === "sun") { const wide = !(focus === "sun" && sunWide); focusOn("sun", wide ? overviewZoom() : undefined); sunWide = wide; return; }
		focusOn(id);
	}
	let sunWide = false;   // 太陽を全景（太陽系のホーム）で見ているか
	const dock = dockStack(d.mapEl);
	dock.append(timeEl, chipsEl, cardEl);   // ドックは下から積む＝時刻が下・一覧・札がその上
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
	for (const el of [timeEl, cardEl, chipsEl]) for (const ev of ["pointerdown", "wheel", "dblclick"]) el.addEventListener(ev, e => e.stopPropagation());
	const syncTime = (force = false) => {
		if (!shown) return;
		const now = performance.now(); if (!force && now - uiAt < 250) return; uiAt = now;
		q(".st-speed").textContent = clock.label(speedLabel);
		q(".st-play").textContent = clock.playing ? "❚❚" : "▶";
		const v = fmtLocal(clock.time);
		if (!editing && v !== dtShown) dt.value = dtShown = v;
		renderCard(); renderChips(); renderScale();
	};
	// 距離の物差し（/solar/ と同じ 1-2-5）：注視点の奥行きで CSS 1 px が何 km か（camera.ts の camDist の式＝2^(zoom+spaceZoom)·256/(2π) px が地球半径 1 つ）。
	// 単位は km→AU（0.05 AU＝750 万 km で切替）・横に光の到達時間
	let scaleShown = "";
	const nice125 = (x: number) => { const r = Math.pow(10, Math.floor(Math.log10(x))), m = x / r; return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * r; };
	const sig2 = (v: number) => v.toLocaleString(LANG, { maximumSignificantDigits: 2 });
	function lightTime(au: number): string {
		const sec = au * LIGHT_MIN_PER_AU * 60;
		return sec < 90 ? t("$1 s", sig2(sec)) : sec < 5400 ? t("$1 min ##duration", sig2(sec / 60)) : sec < 172800 ? t("$1 h", sig2(sec / 3600)) : t("$1 days", sig2(sec / 86400));
	}
	function renderScale(): void {
		const pxPerKm = Math.pow(2, cam.zoom + (cam.spaceZoom || 0)) * WORLD_PX / (2 * Math.PI * 6371);
		const kmMax = 110 / pxPerKm;   // 物差しの最長 110 px
		let au = nice125(kmMax / AU_KM), dist: string;
		if (au < 0.05) { const km = nice125(kmMax); au = km / AU_KM; dist = t("$1 km ##scale", nfmt(km)); }
		else dist = t("$1 AU", nfmt(au));
		const txt = t("$1 · light $2", dist, lightTime(au)), w = (au * AU_KM * pxPerKm).toFixed(1);
		if (txt + w === scaleShown) return;
		scaleShown = txt + w;
		q(".st-scale-txt").textContent = txt; q<HTMLElement>(".st-scale-bar").style.width = w + "px";
	}
	d.onTime(() => syncTime(true));
	const liveTimer = setInterval(() => { if (shown) syncTime(true); }, 1000);   // 実時間でも分と距離が進む

	const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
	function renderCard(): void {
		const sky = d.solar();
		const id = focus;
		let html: string;
		if (!id) html = `<div style="opacity:.75">${esc(t("Click a planet, the Moon or the Sun to center the view on it and read about it"))}</div>`;
		else {
			const b = (byId[id] ?? satById[id]) as typeof byId[string] & { parent?: string; aKm?: number }, date = clock.date, name = sky?.name(id) ?? id;
			const p = b.parent ? satPos(id, date) : bodyPos(id, date), e = bodyPos("earth", date);
			const rSun = Math.hypot(p[0], p[1], p[2]), rE = Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]);
			const lm = rE * LIGHT_MIN_PER_AU;
			const light = lm < 1.5 ? t("$1 s", nfmt(lm * 60, 0)) : t("$1 min ##duration", nfmt(lm, 1));
			const rot = b.rotHours < 48 ? t("$1 h", nfmt(b.rotHours, 1)) : t("$1 days", nfmt(b.rotHours / 24, 1));
			const orb = b.periodDays < 1000 ? t("$1 days", nfmt(b.periodDays, b.periodDays < 30 ? 2 : 1)) : t("$1 years", nfmt(b.periodDays / 365.25, 1));
			const far = MYRIAD.has(LANG) ? t("$1 hundred million km", nfmt(rSun * AU_KM / 1e8, 2)) : t("$1 million km", nfmt(Math.round(rSun * AU_KM / 1e6)));
			const rows = id === "sun" ? [t("Radius $1 km", nfmt(b.radiusKm)), t("Spectral type G2V"), t("Rotation ≈ 25 days (equator)")]
				: [
					b.note ? t(b.note) : "",
					b.parent ? t("Moon of $1", sky?.name(b.parent) ?? b.parent) : "",
					t("Radius $1 km", nfmt(b.radiusKm)),
					b.parent ? t("From $1: $2 km", sky?.name(b.parent) ?? b.parent, nfmt(Math.round(b.aKm!))) : "",
					id === "moon" ? t("From $1: $2 km", sky?.name("earth") ?? "Earth", nfmt(Math.round(rE * AU_KM))) : id !== "earth" ? t("From Earth $1 AU · light $2", nfmt(rE, 3), light) : "",
					id !== "moon" ? t("From Sun $1 AU ($2)", nfmt(rSun, 3), far) : "",
					b.rot.Wd < 0 ? t("Rotation $1 (retrograde)", rot) : b.rotHours ? t("Rotation $1", rot) : "",
					id !== "moon" && b.periodDays ? t("Orbit $1", orb) : "",
				];
			html = `<div style="display:flex;align-items:center;gap:8px"><b style="font-size:14px;color:#fff">${esc(name)}</b>`
				+ `<button type="button" class="sc-close" style="margin-inline-start:auto;${btn};min-width:0;padding:0 6px" title="${esc(t("Back to Earth"))}" aria-label="${esc(t("Back to Earth"))}">×</button></div>`
				+ (ABOUT_T(id) ? `<div style="margin:3px 0 4px">${esc(ABOUT_T(id))}</div>` : "")
				+ rows.filter(Boolean).map(r => `<div style="font-size:11px;opacity:.82">${esc(r)}</div>`).join("");
		}
		if (html === infoKey) return;
		infoKey = html; cardEl.innerHTML = html;
		const c = cardEl.querySelector<HTMLButtonElement>(".sc-close");
		if (c) c.onclick = () => release();
	}

	// ---- 注視 ----
	// 注視点からの距離（単位＝地球半径）→ 寄りの総量（cam.zoom＋cam.spaceZoom）。camera.ts の camDist＝(2π/(2^z·256·dpr))·(H/2)/tan(fovy/2)/2^spaceZoom の逆
	function zoomForDist(dist: number): number {
		const dpr = cam.dpr || 1, fovy = cam.fovy || 50 * Math.PI / 180;
		return Math.log2(2 * Math.PI * (d.size.h / 2) / (Math.tan(fovy / 2) * WORLD_PX * dpr * dist));
	}
	// 着いた時の寄り＝半径の 9 倍の距離（/solar/ の flyTo と同じ＝直径が画面高の約 27%・土星は環まで余白ごと収まる）
	const arriveZoom = (id: string): number => zoomForDist((byId[id] ?? satById[id]).radiusKm / 6371 * 9);
	// 寄りの上限＝天体が画面の 95% を占める所（/solar/ の focusMinDist と同じ：見かけの半角 tanθ=t の距離 d = R·√(1+t²)/t・縦長の画面は横幅で）
	function maxZoomFor(id: string): number {
		const R = (byId[id] ?? satById[id]).radiusKm / 6371, fovy = cam.fovy || 50 * Math.PI / 180;
		const t = Math.tan(fovy / 2) * Math.min(1, d.size.w / Math.max(1, d.size.h)) * 0.95;
		return zoomForDist(R * Math.sqrt(1 + t * t) / t);
	}
	// 寄りの総量を cam.zoom（地球の段・SPACE_BASE まで）と cam.spaceZoom に分けて置く（core input の setZ と同じ分け方）
	function setTotal(z: number): void { cam.zoom = Math.min(z, SPACE_BASE); cam.spaceZoom = Math.max(0, z - SPACE_BASE); }
	// 天体から天体への飛行（/solar/ の flyTo と同じ：0.9 秒・easeInOutCubic・注視点は出発の天体と行き先の天体の「今の位置」の間を直線で、
	// 距離は対数で補う＝寄りの総量を直線で。Kenji 2026-12-22「solar の遷移のしかたを継承して」）。to＝null は地球の中心へ（戻り）
	type V3 = [number, number, number];
	let flight: { from: (ms: number) => V3; to: string | null; t0: number; z0: number; z1: number } | null = null;
	const FLY_MS = 900;
	const ease = (k: number): number => k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
	const flightK = (): number => flight ? ease(Math.min(1, (performance.now() - flight.t0) / FLY_MS)) : 1;
	// 今の注視点（β 空間）＝飛行中は途中の点・天体を注視中はその天体・地球の時は地球の中心
	function pivotNow(ms: number): V3 {
		const sky = d.solar();
		if (!sky) return [0, 0, 0];
		if (flight) {
			const a = flight.from(ms), b: V3 = flight.to ? sky.worldOf(flight.to, ms) : [0, 0, 0], e = flightK();
			return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
		}
		return focus ? sky.worldOf(focus, ms) : [0, 0, 0];
	}
	// 全景（太陽系のホーム）の寄り＝海王星の軌道（30 AU）が画面に収まる距離
	const overviewZoom = (): number => { const fovy = cam.fovy || 50 * Math.PI / 180; return zoomForDist(32 * AU_KM / 6371 / Math.tan(fovy / 2)); };
	function focusOn(id: string, zTotal?: number, instant = false): void {
		const sky = d.solar(); if (!sky) return;
		if (id === "earth") { release(); return; }
		if (!saved) saved = { mode: d.elev.mode, fixed: d.elev.fixed, maxZoom: d.getMaxZoom() };
		returning = false;
		focus = id; sky.focus = id;
		d.setMaxZoom(maxZoomFor(id));
		if (id !== "sun") sunWide = false;
		const z1 = Math.min(zTotal ?? arriveZoom(id), maxZoomFor(id));
		if (instant) { flight = null; setTotal(z1); d.saveView?.(); }
		else {
			// 出発点＝今の注視点（飛行の途中なら途中の点を固定の起点にせず、その時の式のまま引き継ぐ）
			const prev = flight, prevFocus = focus && focus !== id ? focus : null, k0 = flightK();
			const from: (ms: number) => V3 = prev && k0 < 1
				? (() => { const a = prev.from, b = prev.to, e0 = k0; return (ms: number): V3 => { const A = a(ms), B: V3 = b ? sky.worldOf(b, ms) : [0, 0, 0]; return [A[0] + (B[0] - A[0]) * e0, A[1] + (B[1] - A[1]) * e0, A[2] + (B[2] - A[2]) * e0]; }; })()
				: prevFocus ? (ms: number) => sky.worldOf(prevFocus, ms) : () => [0, 0, 0];
			flight = { from, to: id, t0: performance.now(), z0: cam.zoom + (cam.spaceZoom || 0), z1 };
		}
		fol = d.follow(ms => { cam.spaceTime = ms; return sky.targetAt(pivotNow(ms)); }, { lerp: 1, stopOnGesture: false });   // 的を出した時刻をカメラに添える＝3D の球と 2D が同じ時刻で描く
		cam.pitch = 0.3;   // 傾き 0＝地球から望遠鏡で見た向き（targetOf）。少し斜めから＝立体に見える
		infoKey = ""; renderCard(); d.requestDraw();
	}
	function release(): void {
		if (!focus && !returning) return;
		const sky = d.solar();
		sunWide = false;
		if (focus && sky && fol) {   // 地球の中心まで同じ飛行で戻ってから、注視点の高さを地表へ戻す
			const k0 = flightK(), prev = flight, was = focus;
			const from: (ms: number) => V3 = prev && k0 < 1
				? (ms: number): V3 => { const A = prev.from(ms), B: V3 = prev.to ? sky.worldOf(prev.to, ms) : [0, 0, 0]; return [A[0] + (B[0] - A[0]) * k0, A[1] + (B[1] - A[1]) * k0, A[2] + (B[2] - A[2]) * k0]; }
				: (ms: number) => sky.worldOf(was, ms);
			const zNow = cam.zoom + (cam.spaceZoom || 0);
			flight = { from, to: null, t0: performance.now(), z0: zNow, z1: Math.min(zNow, SPACE_BASE) };
		} else { fol = null; d.unfollow(); flight = null; }
		focus = null; if (sky) sky.focus = null;
		returning = !!saved;
		infoKey = ""; renderCard(); d.requestDraw();
	}
	function frame(inSolar: boolean): void {
		if (inSolar !== shown) {
			shown = inSolar;
			timeEl.style.display = inSolar ? "flex" : "none";
			chipsEl.style.display = inSolar ? "flex" : "none";
			cardEl.style.display = inSolar ? "block" : "none";
			if (inSolar) { d.posEl.style.display = "none"; syncTime(true); }
			else if (focus) release();
		}
		if (pending && shown && d.solar()) { const p = pending; pending = null; focusOn(p.id, p.z ?? undefined, true); }   // URL の f=・fz=（開いた時・貼り替え）
		if (focus && d.flying()) release();   // 地図の飛行（検索・ボタン）が来た＝注視をやめて飛行に任せる
		if (flight) {   // 飛行中＝寄りの総量を直線で（距離の対数補間＝/solar/ と同じ）。注視点は follow の的（pivotNow）が同じ k で動く
			const raw = Math.min(1, (performance.now() - flight.t0) / FLY_MS), e = ease(raw);
			setTotal(flight.z0 + (flight.z1 - flight.z0) * e); d.onMove(); d.requestDraw();
			if (raw >= 1) {
				const back = flight.to === null;
				flight = null;
				if (back) { fol = null; d.unfollow(); }
				d.saveView?.();   // 着いた＝URL に f=・fz=（戻りは下で地表に着いてから）   // 地球の中心に着いた＝高さを地表へ戻す（下の returning）
			}
		}
		if (returning && saved && !flight) {   // 地球へ戻る＝注視点の高さを滑らかに 0 へ
			const f = d.elev.fixed ?? 0, nf = f * 0.85;
			if (cam.spaceZoom) cam.spaceZoom = cam.spaceZoom > 0.02 ? cam.spaceZoom * 0.85 : 0;   // 寄りの上乗せも一緒に解く
			if (Math.abs(nf) > 1e5 || cam.spaceZoom) { d.elev.mode = nf; d.elev.fixed = nf; d.syncCenterAlt(); d.onMove(); d.requestDraw(); }
			else {
				d.elev.mode = saved.mode; d.elev.fixed = saved.fixed;
				cam.centerAlt = saved.fixed ?? 0;
				d.setMaxZoom(saved.maxZoom === Infinity ? null : saved.maxZoom);
				saved = null; returning = false;
				d.saveView?.();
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
	// キー（/solar/ と同じ）：Space＝再生/停止・, .＝遅く/速く・Home＝太陽系の全景・Esc＝地球へ戻る・C＝星座。矢印・+/− は地図の入力（注視中は天体のまわりを回る・寄る）
	const keyAbort = new AbortController();
	window.addEventListener("keydown", e => {
		if (!shown || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
		const tg = e.target as HTMLElement | null;
		if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || (tg.tagName === "BUTTON" && (e.key === " " || e.key === "Enter")))) return;
		if (e.key === " ") clock.toggle();
		else if (e.key === ",") clock.slower();
		else if (e.key === ".") clock.faster();
		else if (e.key === "Home") { focusOn("sun", overviewZoom()); sunWide = true; }
		else if (e.key === "Escape" && (focus || returning)) release();
		else if ((e.key === "c" || e.key === "C") && d.toggleConstellations) d.toggleConstellations();
		else return;
		e.preventDefault();
	}, { signal: keyAbort.signal });
	let pending: { id: string; z: number | null } | null = null;
	return {
		get active() { return !!focus; },
		get focusId() { return focus; },
		get totalZoom() { return cam.zoom + (cam.spaceZoom || 0); },
		click, frame, focusOn: id => id && id !== "earth" ? focusOn(id) : release(),
		restore(id, z) { if (!id || id === "earth") { pending = null; if (focus) release(); return; } if (!(byId[id] ?? satById[id])) return; pending = { id, z }; d.requestDraw(); },
		destroy() { clearInterval(liveTimer); keyAbort.abort(); timeEl.remove(); chipsEl.remove(); cardEl.remove(); },
	};
}
