// 惑星の部品（@ortho-earth/planet・2026-12-22・Kenji「データが小さいので、HF/R2共に焼いて、月のような表示プログラムも作りましょう」）。
// createPlanet({ body: "mars" | "mercury" | "venus" }) 1 回で：標高入りの EqualTiles の惑星（色＋hpxd の標高・負の標高もそのまま）・同じ標高の陰影・
// 実時間の太陽光（入り切り）・表／裏・日時の欄・距離の物差し。月の部品（@ortho-earth/moon）と同じ作り・同じ口。
// 表＝水星・金星は地球直下点（地球から見た満ち欠けがそのまま見える）・火星は太陽直下点（昼の面）（Kenji「内惑星の表は地球から見た満ち欠け。火星の表は太陽面」）。
// 出典（右下の attr）は呼び手が入れる＝部品の中に出典の文字は書かない。地名はまだ無い。
// ⚠頁は組む時に楕円体をその天体にする（vite の define：__ORTHO_ELLIPSOID__="MARS"／"MERCURY"／"VENUS"・__HPX_AUTHALIC__=true）＝README
import { createGlobe } from "@ortho-earth/globe";
import { setLang, getLang, loadPage, tr, isRTL } from "@ortho-earth/globe/i18n.js";   // UI 文言＝英語キー・26 言語（惑星の辞書＝i18n/pages/planet.json・"Now" などは globe の本体の辞書）
import { planetLight, sunAzAlt, antipode, type PlanetLight, type PlanetId, type LonLat } from "./light.ts";
import { planetColorPort } from "./color.ts";

export { planetLight, antipode, sunAzAlt } from "./light.ts";
export type { PlanetLight, PlanetId, LonLat, V3 } from "./light.ts";
export { planetColorPort } from "./color.ts";

/** 天体ごとの既定（束の置き場＝R2・束の楕円体の名前・地の色・表の決め方） */
export const PLANETS: Readonly<Record<PlanetId, { name: string; ellipsoid: string; dem: string; color: string; ground: string; near: "earth" | "sun" }>> = {
	mercury: { name: "Mercury", ellipsoid: "MERCURY", dem: "https://r2.equaltiles.org/GIS/hpx/mercury-dem/", color: "https://r2.equaltiles.org/GIS/hpx/mercury-color/", ground: "#77736e", near: "earth" },
	venus: { name: "Venus", ellipsoid: "VENUS", dem: "https://r2.equaltiles.org/GIS/hpx/venus-dem/", color: "https://r2.equaltiles.org/GIS/hpx/venus-color/", ground: "#6a6a6a", near: "earth" },
	mars: { name: "Mars", ellipsoid: "MARS", dem: "https://r2.equaltiles.org/GIS/hpx/mars-dem/", color: "https://r2.equaltiles.org/GIS/hpx/mars-color/", ground: "#8a5a3e", near: "sun" },
};

export interface PlanetUiOptions {
	/** 表・裏のボタン（既定 true・表＝水星・金星は地球側・火星は昼の面） */ nearFar?: boolean;
	/** 日時の欄（年・月・日・時・分＋「現在」・既定 true） */ dateTime?: boolean;
	/** 太陽光の入り切り（既定 true） */ lightSwitch?: boolean;
	/** 距離の物差し（天体の半径で測る・全 z・既定 true） */ scale?: boolean;
	/** 左下の座標・z・回転・傾きの計器（既定 true） */ readout?: boolean;
}
export interface PlanetOptions {
	/** 天体（必須）。頁の楕円体（__ORTHO_ELLIPSOID__）と同じ天体にする */ body: PlanetId;
	/** 地図を入れる要素か CSS セレクタ（既定 "#map"） */ target?: string | HTMLElement;
	/** 出典（右下・HTML）。地球・星空の出典は出さず、これだけを出す。文字＝1 行・{ dem, color } で分けて（color は「画像：」の行）。既定＝無し（呼び手が入れる） */ attribution?: string | { dem?: string | null; color?: string | null } | null;
	/** 標高・色の束の置き場（既定＝R2） */ dem?: string; color?: string;
	/** UI の言語（地名も）。既定＝頁の言語（setLang() の自動判定） */ lang?: string;
	/** 最初の視点："#z/lat/lon[/…]" か { center:[lon,lat], zoom }。urlState の時は URL の # が先。既定 #2/0/0 */ view?: string | { center: [number, number]; zoom: number; bearing?: number };
	/** 時刻：Date・ms・"now"（実時間で追う・既定）。urlState の時は URL の t= が先 */ time?: Date | number | "now";
	/** 太陽光（既定 true）。false＝照明を外し、固定の向きの陰影で全面を一様に（裏・夜側も見える） */ light?: boolean;
	/** URL と状態をつなぐ（# の視点・t=、?light=0）。単独の頁は true・埋め込みは false（既定） */ urlState?: boolean;
	/** 陰影の濃さ 0..1（既定 0.9・0＝陰影なし） */ shade?: number;
	/** 照明を切った時の陰影の向き [方位, 高度]（度・既定 [315, 30]） */ fixedSun?: [number, number];
	/** 昼側の強め（Lambert の倍率・既定 2.5＝太陽高度 24° 以上で全開）・夜側の明るさ（既定 0.02） */ gain?: number; night?: number;
	/** 標高の常駐の段・先読みの段（既定 0・2。null＝しない） */ resident?: number | null; prefetch?: number | null;
	ui?: PlanetUiOptions;
	/** 寄りの上限（既定 16） */ zoomMax?: number;
	/** 切り分け用の窓（window.__map など・既定 false） */ debug?: boolean;
	/** createGlobe が返った直後（色を読む前）に呼ぶ＝起動画面を畳む時など */ onMap?: (map: unknown) => void;
	/** createGlobe へそのまま足す（上書き） */ globe?: Record<string, unknown>;
}
export type PlanetEvent = "time" | "light" | "view";
export interface PlanetHandle {
	/** 下の地図（@ortho-earth/globe の map） */ readonly map: any;
	/** 今の時刻（ms） */ getTime(): number;
	/** 時刻を決める（その時刻に止める）・"now"＝実時間へ */ setTime(t: Date | number | "now"): void;
	getLight(): boolean; setLight(on: boolean): void;
	/** その時刻の光（既定＝今の時計） */ light(t?: Date | number): PlanetLight;
	/** 表（水星・金星＝地球直下点・火星＝太陽直下点）・裏（その反対）へ飛ぶ */ showNear(): void; showFar(): void;
	flyTo(lon: number, lat: number, zoom?: number): void;
	/** 合図を受ける（time＝時刻・light＝照明の入り切り・view＝視点が止まった）。戻り値＝外す関数 */ on(ev: PlanetEvent, cb: (v: unknown) => void): () => void;
	destroy(): void;
}

type Clock = { time: number; isLive(): boolean; setTime(ms: number): unknown; setStep(s: number): unknown; live(): unknown; on(ev: string, f: () => void): unknown; off?(ev: string, f: () => void): unknown };

/** 惑星を描く。戻り値の map で地球の globe と同じ口（addLayer など）も使える */
export async function createPlanet(o: PlanetOptions): Promise<PlanetHandle> {
	const B = PLANETS[o.body]; if (!B) throw new Error(`createPlanet: unknown body ${JSON.stringify(o.body)} (mercury, venus or mars)`);
	const ID = o.body;
	await setLang(o.lang ?? null);
	await loadPage(c => import(`../i18n/lang/planet/${c}.json`));   // 訳を揃えてから UI を組む（取れなければ英語のまま）
	const lang = getLang(), t = tr();
	const ui = { nearFar: true, dateTime: true, lightSwitch: true, scale: true, readout: true, ...(o.ui || {}) };
	const URLST = !!o.urlState;
	const attr = typeof o.attribution === "string" || o.attribution == null ? { dem: o.attribution ?? null, color: null } : { dem: o.attribution.dem ?? null, color: o.attribution.color ?? null };
	// 右下の地の行＝呼び手の出典だけ（globe の baseAttribution＝地球・星空の出典を出さない・2026-12-21 Kenji「足す（地球のページは今のまま）」）。色は画像タイル層の自己申告（「画像：」の行）
	const baseAttribution = attr.dem || false;
	const DEM = (o.dem ?? B.dem).replace(/\/?$/, "/"), COLOR = (o.color ?? B.color).replace(/\/?$/, "/");
	const SHADE = Math.max(0, Math.min(1, o.shade ?? 0.9)), [SUN_AZ, SUN_ALT] = o.fixedSun ?? [315, 30];
	const GAIN = Math.max(0.5, o.gain ?? 2.5), NIGHT = Math.max(0, o.night ?? 0.02);
	let LIGHT = o.light !== false;
	if (URLST && new URLSearchParams(location.search).get("light") === "0") LIGHT = false;
	const view = (URLST && location.hash) || (typeof o.view === "string" ? o.view : o.view ? `#${o.view.zoom}/${o.view.center[1]}/${o.view.center[0]}${o.view.bearing ? `/${o.view.bearing}r` : ""}` : "#2/0/0");
	const subs = new Map<PlanetEvent, Set<(v: unknown) => void>>(), emit = (ev: PlanetEvent, v: unknown) => subs.get(ev)?.forEach(f => { try { f(v); } catch (e) { console.error(e); } });
	const timers: number[] = [];

	const colorIdx = await fetch(COLOR + "index.json").then(r => r.json()).catch(() => null) as { maxOrder?: number } | null;
	// negative＝負の標高をそのまま描く（ヘラス −8.5 km・水星 −5 km 級）。resident／prefetch＝月と同じ（初段を常駐・次を先読み）。
	// 束の初段は天体ごとに違う（火星・水星 Norder 1・金星 Norder 0）＝既定は目録の rootOrder（無ければ minOrder）と、その 2 段下
	const demIdx = await fetch(DEM + "index.json").then(r => r.json()).catch(() => null) as { rootOrder?: number; minOrder?: number; maxOrder?: number } | null;
	const root = demIdx?.rootOrder ?? demIdx?.minOrder ?? 0;
	const RES = o.resident === undefined ? root : o.resident, PRE = o.prefetch === undefined ? (root + 2 <= (demIdx?.maxOrder ?? root) ? root + 2 : null) : o.prefetch;
	// coarseFirst＝色が先に届いても、手元の粗い標高（常駐の初段）で凹凸を先に出す（月と同じ）
	const demSrc = { type: "equaltiles-dem" as const, url: DEM, attribution: attr.dem ?? undefined, negative: true, coarseFirst: true,
		...(RES != null ? { resident: RES, ...(PRE != null ? { prefetch: PRE } : {}) } : {}) };
	const map = await createGlobe({
		target: o.target ?? "#map", view, region: null,
		style: { version: 8, sources: {}, layers: [{ id: "ground", type: "background", paint: { "background-color": B.ground } }] },
		terrain: { source: demSrc }, night: false, worldContent: false, coastline: false, mesh: false, chips: false,
		// 大気は描かない（火星・金星の大気は束に無い＝縁の光・霞・霧は出さない）。空は黒＋星
		theme: { atmo: [0, 0, 0, 0] }, fog: false, atmosphere: false,
		stars: true, sky: false, render: { atmosphere: false }, clearColor: "#000000",
		zoomMax: o.zoomMax ?? 16, instruments: [...(ui.readout ? ["pos"] : []), "attr", ...(ui.scale ? ["scale"] : [])], urlHash: URLST, persistView: false,
		debugGlobals: !!o.debug, baseAttribution,
		...(o.globe || {}),
	} as never) as any;
	o.onMap?.(map);
	const mapEl: HTMLElement = map.mapEl;
	mapEl.classList.add("planet", ID);
	await map.raster.add(`${ID}-color`, { port: planetColorPort(COLOR, colorIdx?.maxOrder ?? 4, attr.color, `${B.name} colour`) }, { order: "under", poleCaps: false, hideFills: false });

	// ---- 時計：進めない（早送り無し・Kenji「時間遷移は追いつかないから不要」）。決めた時刻に止める／"now"＝実時間で追う
	const ck = map.clock as Clock;
	const setTime = (t: Date | number | "now") => { if (t === "now") ck.live(); else { ck.setTime(typeof t === "number" ? t : t.getTime()); ck.setStep(0); } };
	if (URLST && !ck.isLive()) ck.setStep(0);   // URL の t= で開いた時は、その時刻に止める（s 無しだと t から進み出す）
	else if (!(URLST && /\/t=/.test(location.hash)) && o.time != null) setTime(o.time);

	// ---- 太陽光（地面の照明＝Lambert の dir に太陽・夜側はごく暗く）と、陰影の向き（視点の中心での実の太陽・止まってから・15°/10° 刻み）
	let current: PlanetLight | null = null, last = -Infinity, aimed = "";
	const apply = (force = false) => {
		const t = ck.time;
		if (!LIGHT || !force && Math.abs(t - last) < 60e3) return;   // 火星の太陽は 1 分に 0.24°（水星・金星はもっと遅い）＝1 分刻みで十分
		last = t; current = planetLight(ID, t);
		map.setGroundLighting({ dir: current.sun, color: [1, 1, 1], lambert: [GAIN, NIGHT], normal: "terrain", fade: null, night: null });
		if (o.debug) (window as unknown as { __planetLight: unknown }).__planetLight = current;
	};
	const aim = () => {
		if (!LIGHT || !current || SHADE <= 0) return;
		const c = map.getCenter(), s = sunAzAlt(current.sun, c.lng, c.lat);
		// 向けを変えると陰影の層は全部焼き直し＝15° 刻み（高度 10° 刻み）に丸め、動いている間は向け直さない
		const az = Math.round(s.az / 15) * 15 % 360, alt = Math.min(60, Math.max(5, Math.round(Math.max(2, s.alt) / 10) * 10));
		const key = `${az}/${alt}`; if (key === aimed) return; aimed = key;
		map.setPaintProperty("planet-shade", "hillshade-illumination-direction", az);
		map.setPaintProperty("planet-shade", "hillshade-illumination-altitude", alt);
	};
	const setLight = (on: boolean) => {
		if (on === LIGHT) return;
		LIGHT = on;
		if (on) { last = -Infinity; apply(true); aimed = ""; aim(); }
		else {
			map.setGroundLighting(null); aimed = "";
			if (SHADE > 0) { map.setPaintProperty("planet-shade", "hillshade-illumination-direction", SUN_AZ); map.setPaintProperty("planet-shade", "hillshade-illumination-altitude", SUN_ALT); }
		}
		if (URLST) { const u = new URL(location.href); if (on) u.searchParams.delete("light"); else u.searchParams.set("light", "0"); history.replaceState(history.state, "", u); }
		paintLight?.(); emit("light", on);
	};
	if (SHADE > 0) {
		map.addSource("planet-dem", demSrc);
		map.addLayer({ id: "planet-shade", type: "hillshade", source: "planet-dem",
			// 引いた所（z<4）は勾配の強めが効きすぎて全面が灰色になる＝陰影を薄くして色（海の暗さ）を見せる。寄るほど濃く
			paint: { "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 2, SHADE * 0.3, 5, SHADE], "hillshade-illumination-direction": SUN_AZ, "hillshade-illumination-altitude": SUN_ALT,
				"hillshade-shadow-color": "#000000", "hillshade-highlight-color": "rgba(255,255,255,0.6)", "hillshade-accent-color": "rgba(0,0,0,0.6)" } });
	}
	apply(true);
	const onClock = () => { apply(true); aim(); syncDt?.(); emit("time", ck.time); }, onTick = () => { apply(); aim(); };
	ck.on("change", onClock); ck.on("tick", onTick);
	let settle = 0;
	const onMove = () => { clearTimeout(settle); settle = setTimeout(aim, 700) as unknown as number; };
	map.on("move", onMove);
	const onEnd = () => emit("view", { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing() });
	map.on("moveend", onEnd);
	timers.push(setTimeout(aim, 0) as unknown as number);

	// ---- 表・裏：水星・金星＝今の時計の時刻の地球直下点（地球から見た満ち欠け）・火星＝太陽直下点（昼の面）を真ん中に・北を上・真上から・円盤が短辺の 8 割（z2 で半径約 34×2^z px）
	const fly = (p: LonLat, zoom?: number) => {
		const z = zoom ?? Math.round(Math.log2(0.4 * Math.min(mapEl.clientWidth || innerWidth, mapEl.clientHeight || innerHeight) / 34.3) * 100) / 100;
		map.flyTo({ center: [p.lon, p.lat], zoom: z, bearing: 0, pitch: 0, essential: true });
	};
	const near = () => { const L = planetLight(ID, ck.time); return B.near === "sun" ? L.subSolar : L.subEarth; };
	const showNear = () => fly(near()), showFar = () => fly(antipode(near()));

	// ---- 上の並び（表・裏・日時・現在・太陽光）。容れ物（mapEl）の中に置く＝埋め込みでも頁の上に浮かない
	const bar = document.createElement("div");
	bar.className = "planet-bar";
	bar.dir = isRTL(lang) ? "rtl" : "ltr";   // アラビア語・ヘブライ語・ペルシア語・ウルドゥー語は右から（表・裏の順も右から）
	bar.style.cssText = "position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:20;display:flex;gap:6px;font:13px system-ui,sans-serif";
	const btn = (text: string, title: string, css = "") => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.title = title; b.style.cssText = `white-space:nowrap;padding:5px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;cursor:pointer;${css}`; return b; };
	if (ui.nearFar) {
		const a = B.near === "sun" ? btn(t("Day side"), t("The face lit by the Sun now (centred on the sub-solar point)")) : btn(t("Earth side"), t("The face seen from Earth now (with its phase)"));
		a.onclick = showNear;
		const b = btn(t("Far side"), t("The opposite face")); b.onclick = showFar;
		bar.append(a, b);
	}
	let syncDt: (() => void) | null = null;
	if (ui.dateTime) {
		// 年・月・日・時・分（手元の時刻・時間帯を添える）。欄を変えたらすぐその時刻（止まって 300 ms 後）・「現在」で実時間へ
		const pad = (n: number) => String(n).padStart(2, "0");
		const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
		const tz = (ms: number) => new Intl.DateTimeFormat(lang, { timeZoneName: "short" }).formatToParts(new Date(ms)).find(x => x.type === "timeZoneName")?.value ?? "";
		const dt = document.createElement("input");
		dt.type = "datetime-local"; dt.step = "60"; dt.min = "1800-01-01T00:00"; dt.max = "2049-12-31T23:59";
		dt.title = t("Year, month, day, hour, minute (local time)"); dt.setAttribute("aria-label", dt.title);
		dt.style.cssText = "margin-left:8px;padding:3px 8px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;font:inherit;color-scheme:dark";
		const zone = document.createElement("span"); zone.style.cssText = "align-self:center;color:#bbb;font-size:12px";
		const now = btn(t("Now"), t("Back to the current time (follows real time)"), "padding:5px 12px");
		let editing = false, applyT = 0;
		syncDt = () => { if (!editing) dt.value = local(ck.time); zone.textContent = tz(ck.time); now.style.borderColor = ck.isLive() ? "rgba(140,200,255,.8)" : "rgba(255,255,255,.35)"; };
		const fromField = () => { const v = new Date(dt.value).getTime(); if (!Number.isFinite(v) || v === ck.time) return; setTime(v); };
		dt.addEventListener("focus", () => { editing = true; });
		dt.addEventListener("blur", () => { editing = false; syncDt!(); });
		dt.addEventListener("input", () => { clearTimeout(applyT); applyT = setTimeout(fromField, 300) as unknown as number; });
		dt.addEventListener("change", () => { clearTimeout(applyT); fromField(); });
		now.onclick = () => { editing = false; setTime("now"); syncDt!(); };
		timers.push(setInterval(() => { if (ck.isLive()) syncDt!(); }, 30e3) as unknown as number);
		syncDt();
		bar.append(dt, zone, now);
	}
	let paintLight: (() => void) | null = null;
	if (ui.lightSwitch) {
		const lb = btn("", t("Real sunlight on/off (off = evenly lit everywhere)"));
		paintLight = () => { lb.textContent = LIGHT ? t("Sunlight ON") : t("Sunlight OFF"); lb.style.borderColor = LIGHT ? "rgba(255,210,120,.7)" : "rgba(255,255,255,.35)"; lb.style.color = LIGHT ? "#ffd98a" : "#aaa"; lb.style.marginLeft = "8px"; lb.setAttribute("aria-pressed", String(LIGHT)); };
		lb.onclick = () => setLight(!LIGHT);
		paintLight(); bar.append(lb);
	}
	if (bar.childElementCount) mapEl.append(bar);
	// 距離の物差しは全 z で出す（エンジンは全体表示＝星空の舞台で紙の計器として隠す）・右上の空の時計は出さない（日時は上の欄）。惑星の容れ物（.planet）だけに効かせる
	const st = document.createElement("style");
	st.textContent = `.qm.planet.world #scale { opacity: 1; pointer-events: auto; } .qm.planet #sky-clock, .planet #sky-clock { display: none !important; }`;
	document.head.append(st);
	if (o.debug) (window as unknown as { __map: unknown }).__map = map;

	return {
		map,
		getTime: () => ck.time, setTime,
		getLight: () => LIGHT, setLight,
		light: t => planetLight(ID, t ?? ck.time),
		showNear, showFar,
		flyTo: (lon, lat, zoom) => fly({ lon, lat }, zoom),
		on(ev, cb) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev)!.add(cb); return () => subs.get(ev)?.delete(cb); },
		destroy() {
			for (const t of timers) { clearTimeout(t); clearInterval(t); }
			clearTimeout(settle);
			ck.off?.("change", onClock); ck.off?.("tick", onTick);
			bar.remove(); st.remove(); subs.clear();
			map.destroy?.();
		},
	};
}
