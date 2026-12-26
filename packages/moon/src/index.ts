// 月の部品（@ortho-earth/moon・2026-12-21・Kenji「モジュールを作って、それを moon から呼ぶように。このモジュールは他でも当然使います」）。
// createMoon(opts) 1 回で：標高入りの EqualTiles の月（色＝影なしのアルベド・地形＝hpxd の標高・負の標高もそのまま）・同じ標高の陰影・
// 地名（IAU 2,023・26 言語・英語へ落とす・ティコだけ格上げ）・実時間の太陽光と地球光（入り切り）・表／裏・日時の欄・距離の物差し。
// 出典（右下の attr）は呼び手が入れる（Kenji「右下の attr は上から入れる」）＝部品の中に出典の文字は書かない。
// ⚠月の頁は組む時に楕円体を月にする（vite の define：__ORTHO_ELLIPSOID__="Moon"・__HPX_AUTHALIC__=true）＝README。地球のまま組むと半径・物差しが地球になる
import { createGlobe } from "@ortho-earth/globe";
import { setLang, getLang, loadPage, tr, isRTL } from "@ortho-earth/globe/i18n.js";   // UI 文言＝英語キー・26 言語（月の辞書＝i18n/pages/moon.json・"Now" などは globe の本体の辞書）
import { moonLight, sunAzAlt, antipode, type MoonLight, type LonLat } from "./light.ts";
import { moonNames, moonNameLayers } from "./names.ts";
import { moonColorPort } from "./color.ts";

export { moonLight, moonOrientation, subEarthPoint, subSolarPoint, antipode, sunAzAlt } from "./light.ts";
export type { MoonLight, LonLat, V3 } from "./light.ts";
export { moonNames, moonNameLayers, MOON_SKY_DATA, MOON_R_KM, TYCHO_ID } from "./names.ts";
export type { MoonNameProps, MoonNamesOptions } from "./names.ts";
export { moonColorPort } from "./color.ts";

/** 既定の束（R2）。index.json と face{f}.pmtiles の置き場 */
export const MOON_DEM_URL = "https://r2.equaltiles.org/GIS/hpx/jtrial-parts/moon-dem/";   // 面を 512 MB 未満の parts に切った版（中身は GIS/hpx/moon-dem/ と同じ・拠点に置かれる・2026-12-26）
export const MOON_COLOR_URL = "https://r2.equaltiles.org/GIS/hpx/moon-color/";

export interface MoonUiOptions {
	/** 表・裏のボタン（既定 true） */ nearFar?: boolean;
	/** 日時の欄（年・月・日・時・分＋「現在」・既定 true） */ dateTime?: boolean;
	/** 太陽光・地球光の入り切り（既定 true） */ lightSwitch?: boolean;
	/** 距離の物差し（月の半径で測る・全 z・既定 true） */ scale?: boolean;
	/** 左下の座標・z・回転・傾きの計器（既定 true） */ readout?: boolean;
}
export interface MoonOptions {
	/** 地図を入れる要素か CSS セレクタ（既定 "#map"） */ target?: string | HTMLElement;
	/** 出典（右下・HTML）。地球・星空の出典は出さず、これだけを出す。文字＝1 行・{ dem, color, names } で分けて（color は「画像：」の行）。既定＝無し（呼び手が入れる） */ attribution?: string | { dem?: string | null; color?: string | null; names?: string | null } | null;
	/** 標高・色の束の置き場（既定＝R2） */ dem?: string; color?: string;
	/** UI の言語（地名も）。既定＝頁の言語（setLang() の自動判定） */ lang?: string;
	/** 最初の視点："#z/lat/lon[/…]" か { center:[lon,lat], zoom }。urlState の時は URL の # が先。既定 #2/0/0 */ view?: string | { center: [number, number]; zoom: number; bearing?: number };
	/** 時刻：Date・ms・"now"（実時間で追う・既定）。urlState の時は URL の t= が先 */ time?: Date | number | "now";
	/** 太陽光・地球光（既定 true）。false＝照明を外し、固定の向きの陰影で全面を一様に（裏・夜側も見える） */ light?: boolean;
	/** URL と状態をつなぐ（# の視点・t=、?light=0）。単独の頁は true・埋め込みは false（既定） */ urlState?: boolean;
	/** 地名（既定 true）・置き場 */ names?: boolean; namesBase?: string;
	/** 陰影の濃さ 0..1（既定 0.9・0＝陰影なし） */ shade?: number;
	/** 照明を切った時の陰影の向き [方位, 高度]（度・既定 [315, 30]） */ fixedSun?: [number, number];
	/** 昼側の強め（Lambert の倍率・既定 2.5＝太陽高度 24° 以上で全開）・夜側の地球光（満地球で・既定 0.09） */ gain?: number; earthshine?: number;
	/** 標高の常駐の段・先読みの段（既定 0・2。null＝しない） */ resident?: number | null; prefetch?: number | null;
	ui?: MoonUiOptions;
	/** 寄りの上限（既定 16） */ zoomMax?: number;
	/** 切り分け用の窓（window.__map など・既定 false） */ debug?: boolean;
	/** createGlobe が返った直後（色を読む前）に呼ぶ＝起動画面を畳む時など */ onMap?: (map: unknown) => void;
	/** createGlobe へそのまま足す（上書き） */ globe?: Record<string, unknown>;
}
export type MoonEvent = "time" | "light" | "view";
export interface MoonHandle {
	/** 下の地図（@ortho-earth/globe の map） */ readonly map: any;
	/** 今の時刻（ms） */ getTime(): number;
	/** 時刻を決める（その時刻に止める）・"now"＝実時間へ */ setTime(t: Date | number | "now"): void;
	getLight(): boolean; setLight(on: boolean): void;
	/** その時刻の光（既定＝今の時計） */ light(t?: Date | number): MoonLight;
	/** 表（地球から見た面・秤動込み）・裏（その反対）へ飛ぶ */ showNear(): void; showFar(): void;
	flyTo(lon: number, lat: number, zoom?: number): void;
	/** 地球直下点（既定＝今の時計） */ subEarthPoint(t?: Date | number): LonLat;
	/** 合図を受ける（time＝時刻・light＝照明の入り切り・view＝視点が止まった）。戻り値＝外す関数 */ on(ev: MoonEvent, cb: (v: unknown) => void): () => void;
	destroy(): void;
}

type Clock = { time: number; isLive(): boolean; setTime(ms: number): unknown; setStep(s: number): unknown; live(): unknown; on(ev: string, f: () => void): unknown; off?(ev: string, f: () => void): unknown };

/** 月を描く。戻り値の map で地球の globe と同じ口（addLayer など）も使える */
export async function createMoon(o: MoonOptions = {}): Promise<MoonHandle> {
	await setLang(o.lang ?? null);
	await loadPage(c => import(`../i18n/lang/moon/${c}.json`));   // 訳を揃えてから UI を組む（取れなければ英語のまま）
	const lang = getLang(), t = tr();
	const ui = { nearFar: true, dateTime: true, lightSwitch: true, scale: true, readout: true, ...(o.ui || {}) };
	const URLST = !!o.urlState;
	const attr = typeof o.attribution === "string" || o.attribution == null ? { dem: o.attribution ?? null, color: null, names: null } : { dem: o.attribution.dem ?? null, color: o.attribution.color ?? null, names: o.attribution.names ?? null };
	// 右下の地の行＝呼び手の出典だけ（globe の baseAttribution＝地球・星空の出典を出さない・2026-12-21 Kenji「足す（地球のページは今のまま）」）。色は画像タイル層の自己申告（「画像：」の行）
	const baseAttribution = [attr.dem, attr.names].filter(Boolean).join("<br>") || false;
	const DEM = (o.dem ?? MOON_DEM_URL).replace(/\/?$/, "/"), COLOR = (o.color ?? MOON_COLOR_URL).replace(/\/?$/, "/");
	const SHADE = Math.max(0, Math.min(1, o.shade ?? 0.9)), [SUN_AZ, SUN_ALT] = o.fixedSun ?? [315, 30];
	const GAIN = Math.max(0.5, o.gain ?? 2.5), EARTHSHINE = Math.max(0, o.earthshine ?? 0.09);
	let LIGHT = o.light !== false;
	if (URLST && new URLSearchParams(location.search).get("light") === "0") LIGHT = false;
	const view = (URLST && location.hash) || (typeof o.view === "string" ? o.view : o.view ? `#${o.view.zoom}/${o.view.center[1]}/${o.view.center[0]}${o.view.bearing ? `/${o.view.bearing}r` : ""}` : "#2/0/0");
	const subs = new Map<MoonEvent, Set<(v: unknown) => void>>(), emit = (ev: MoonEvent, v: unknown) => subs.get(ev)?.forEach(f => { try { f(v); } catch (e) { console.error(e); } });
	const timers: number[] = [];

	const colorIdx = await fetch(COLOR + "index.json").then(r => r.json()).catch(() => null) as { maxOrder?: number } | null;
	// negative＝負の標高をそのまま描く：月の基準面（半径 1737.4 km）より低い盆地（南極エイトケン・東の海・雨の海＝最深 −9 km 級）を 0 m へ寄せない。
	// resident／prefetch＝初段の常駐（Kenji「初段の DEM を常駐して」）：Norder 0 は起動時に読んで追い出さない（陰影の絵も）・Norder 2 は先読み（追い出しは普段どおり）
	const RES = o.resident === undefined ? 0 : o.resident, PRE = o.prefetch === undefined ? 2 : o.prefetch;   // 先読みは常駐がある時だけ（読み口の作法）
	// coarseFirst＝色が先に届いても、手元の粗い標高（常駐の Norder 0 など）で凹凸を先に出す（2026-12-22 Kenji・月の頁だけ）
	const demSrc = { type: "equaltiles-dem" as const, url: DEM, attribution: attr.dem ?? undefined, negative: true, coarseFirst: true,
		...(RES != null ? { resident: RES, ...(PRE != null ? { prefetch: PRE } : {}) } : {}) };
	const map = await createGlobe({
		target: o.target ?? "#map", view, region: null,
		style: { version: 8, sources: {}, layers: [{ id: "regolith", type: "background", paint: { "background-color": "#7a7a78" } }] },
		terrain: { source: demSrc }, night: false, worldContent: false, coastline: false, mesh: false, chips: false,
		// 大気なし＝縁の光・霞・霧を出さない。空は黒＋星
		theme: { atmo: [0, 0, 0, 0] }, fog: false, atmosphere: false,
		stars: true, sky: false, render: { atmosphere: false }, clearColor: "#000000",
		zoomMax: o.zoomMax ?? 16, instruments: [...(ui.readout ? ["pos"] : []), "attr", ...(ui.scale ? ["scale"] : [])], urlHash: URLST, persistView: false,
		debugGlobals: !!o.debug, baseAttribution,
		...(o.globe || {}),
	} as never) as any;
	o.onMap?.(map);
	const mapEl: HTMLElement = map.mapEl;
	mapEl.classList.add("moon");
	await map.raster.add("moon-color", { port: moonColorPort(COLOR, colorIdx?.maxOrder ?? 4, attr.color) }, { order: "under", poleCaps: false, hideFills: false });

	// ---- 時計：進めない（早送り無し・Kenji「時間遷移は追いつかないから不要」）。決めた時刻に止める／"now"＝実時間で追う
	const ck = map.clock as Clock;
	const setTime = (t: Date | number | "now") => { if (t === "now") ck.live(); else { ck.setTime(typeof t === "number" ? t : t.getTime()); ck.setStep(0); } };
	if (URLST && !ck.isLive()) ck.setStep(0);   // URL の t= で開いた時は、その時刻に止める（s 無しだと t から進み出す）
	else if (!(URLST && /\/t=/.test(location.hash)) && o.time != null) setTime(o.time);

	// ---- 太陽光・地球光（地面の照明＝Lambert の dir に太陽・夜側の足す値に地球光）と、陰影の向き（視点の中心での実の太陽・止まってから・15°/10° 刻み）
	let current: MoonLight | null = null, last = -Infinity, aimed = "";
	const apply = (force = false) => {
		const t = ck.time;
		if (!LIGHT || !force && Math.abs(t - last) < 60e3) return;   // 太陽は月面を 1 時間に約 0.5° 動く＝1 分刻みで十分
		last = t; current = moonLight(t);
		map.setGroundLighting({ dir: current.sun, color: [1, 1, 1], lambert: [GAIN, EARTHSHINE * current.earthPhase], normal: "terrain", fade: null, night: null });
		if (o.debug) (window as unknown as { __moonLight: unknown }).__moonLight = current;
	};
	const aim = () => {
		if (!LIGHT || !current || SHADE <= 0) return;
		const c = map.getCenter(), s = sunAzAlt(current.sun, c.lng, c.lat);
		// 向けを変えると陰影の層は全部焼き直し＝15° 刻み（高度 10° 刻み）に丸め、動いている間は向け直さない
		const az = Math.round(s.az / 15) * 15 % 360, alt = Math.min(60, Math.max(5, Math.round(Math.max(2, s.alt) / 10) * 10));
		const key = `${az}/${alt}`; if (key === aimed) return; aimed = key;
		map.setPaintProperty("moon-shade", "hillshade-illumination-direction", az);
		map.setPaintProperty("moon-shade", "hillshade-illumination-altitude", alt);
	};
	const setLight = (on: boolean) => {
		if (on === LIGHT) return;
		LIGHT = on;
		if (on) { last = -Infinity; apply(true); aimed = ""; aim(); }
		else {
			map.setGroundLighting(null); aimed = "";
			if (SHADE > 0) { map.setPaintProperty("moon-shade", "hillshade-illumination-direction", SUN_AZ); map.setPaintProperty("moon-shade", "hillshade-illumination-altitude", SUN_ALT); }
		}
		if (URLST) { const u = new URL(location.href); if (on) u.searchParams.delete("light"); else u.searchParams.set("light", "0"); history.replaceState(history.state, "", u); }
		paintLight?.(); emit("light", on);
	};
	if (SHADE > 0) {
		map.addSource("moon-dem", demSrc);
		map.addLayer({ id: "moon-shade", type: "hillshade", source: "moon-dem",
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

	// ---- 地名
	if (o.names !== false) moonNames(lang, { base: o.namesBase }).then(data => {
		map.addSource("moon-names", { type: "geojson", data });
		for (const l of moonNameLayers("moon-names")) map.addLayer(l);
	}).catch(e => console.warn("[moon] names load failed", e));

	// ---- 表・裏：今の時計の時刻の地球直下点（秤動込み）を真ん中に・北を上・真上から・円盤が短辺の 8 割（z2 で半径約 34×2^z px）
	const fly = (p: LonLat, zoom?: number) => {
		const z = zoom ?? Math.round(Math.log2(0.4 * Math.min(mapEl.clientWidth || innerWidth, mapEl.clientHeight || innerHeight) / 34.3) * 100) / 100;
		map.flyTo({ center: [p.lon, p.lat], zoom: z, bearing: 0, pitch: 0, essential: true });
	};
	const near = () => moonLight(ck.time).subEarth;
	const showNear = () => fly(near()), showFar = () => fly(antipode(near()));

	// ---- 上の並び（表・裏・日時・現在・太陽光）。容れ物（mapEl）の中に置く＝埋め込みでも頁の上に浮かない
	const bar = document.createElement("div");
	bar.className = "moon-bar";
	bar.dir = isRTL(lang) ? "rtl" : "ltr";   // アラビア語・ヘブライ語・ペルシア語・ウルドゥー語は右から（表・裏の順も右から）
	bar.style.cssText = "position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:20;display:flex;gap:6px;font:13px system-ui,sans-serif";
	const btn = (text: string, title: string, css = "") => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.title = title; b.style.cssText = `white-space:nowrap;padding:5px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;cursor:pointer;${css}`; return b; };
	if (ui.nearFar) {
		const a = btn(t("Near side"), t("The face seen from Earth now (current libration)")); a.onclick = showNear;
		const b = btn(t("Far side"), t("The face never seen from Earth")); b.onclick = showFar;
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
		const lb = btn("", t("Real sunlight + earthshine on/off (off = evenly lit everywhere)"));
		paintLight = () => { lb.textContent = LIGHT ? t("Sunlight ON") : t("Sunlight OFF"); lb.style.borderColor = LIGHT ? "rgba(255,210,120,.7)" : "rgba(255,255,255,.35)"; lb.style.color = LIGHT ? "#ffd98a" : "#aaa"; lb.style.marginLeft = "8px"; lb.setAttribute("aria-pressed", String(LIGHT)); };
		lb.onclick = () => setLight(!LIGHT);
		paintLight(); bar.append(lb);
	}
	if (bar.childElementCount) mapEl.append(bar);
	// 距離の物差しは全 z で出す（エンジンは全体表示＝星空の舞台で紙の計器として隠す）・右上の空の時計は出さない（日時は上の欄）。月の容れ物（.moon）だけに効かせる
	const st = document.createElement("style");
	st.textContent = `.qm.moon.world #scale { opacity: 1; pointer-events: auto; } .qm.moon #sky-clock, .moon #sky-clock { display: none !important; }`;
	document.head.append(st);
	if (o.debug) (window as unknown as { __map: unknown }).__map = map;

	return {
		map,
		getTime: () => ck.time, setTime,
		getLight: () => LIGHT, setLight,
		light: t => moonLight(t ?? ck.time),
		showNear, showFar,
		flyTo: (lon, lat, zoom) => fly({ lon, lat }, zoom),
		subEarthPoint: t => moonLight(t ?? ck.time).subEarth,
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
