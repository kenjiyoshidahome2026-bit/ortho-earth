// unmap の EqualTiles 版（実験・2026-11-29）。unmap（apps/unmap）はそのまま＝これは別の頁。
// 違い＝地図（OSM）をメルカトルの planet PMTiles ではなく EqualTiles（HEALPix NESTED の等面積タイル・基底 12 面ごとの PMTiles）から読み、HEALPix のまま描く（globe の equalTiles）。
// 同じ＝標高の陰影・現在地と方位・確認の札・低倍率の国境と国名（エンジンの世界帯）。
// 低倍率（z5.5 より下）の基底＝EqualTiles の標高の段彩の絵（2026-12-03・基底 12 面〈Norder 0〉の絵を HEALPix の座標のまま球に貼るだけ・globe の equalTiles.hypso・WebGPU）。?hpxworld=0＝前のエンジンの標準の地球の色（気候の段彩）へ戻す。
// z2 より引くと写実の色（海＝深さの青・氷床＝白・陸＝気候と標高）で文字も出さない・z2〜z3 で地図の色へ（2026-12-03）。?hpxreal=0＝写実の色を切る。
// 地形と陰影の元＝EqualTiles の標高（2026-12-02・地図と同じ等面積タイル・R2 の GIS/hpx/dem-world）。?gel=1 で前の GEL（メルカトル）へ戻して見比べられる。
// Equal Earth＝/globe-map と同じ部品（map.gadget.equal・球から変形して開き、閉じると同じ視点の球へ戻る）＋右クリック「この地点を中心に」（Kenji 2026-12-04「基図は globe と同じものを」）。
// 端末への保存（2026-12-04・unmap の M2〜M3 の EqualTiles 版）：Equal Earth の上で Norder 6 の HEALPix セルを選び（area-picker.ts）、束（OSM・緑と地名・標高）からセルの祖先と子孫だけを
//   OPFS へ切り出す（save-worker.ts）。読む時は束の置き場の URL に端末の印（core hpx-local.ts の #hpxlocal=）を付ける＝面ごとに端末の物を先に読み、回線が無くても保存したセルは描ける。?online=0＝オンラインを読まない（端末の物だけ）。
// 地名の検索（search.ts・places.ts＝保存の時に範囲の地名の索引を作る）・アプリのオフライン化（app-pack.ts・共有の Service Worker・manifest）・版の確かめ（versions.ts＝束の made が変われば「Update all」）＝unmap の M4〜M5。
// ?tiles=<置き場の URL>・?demtiles=<標高の置き場の URL>・?gel=1｜<pmtiles の URL>＝データの置き場の差し替え（sources.ts）。?status=1＝保存の札を開いて始める（既定は閉じて左上の 📍）。?dpr=<数>＝描く解像度。?bld=<z>＝建物を出し始める z（既定 15）。?shade=0..1＝陰影。?hypso=0..1＝段彩（0 で出さない）。
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { lowMem } from "@ortho-earth/globe/boot/tier.js";
import { listLocal, localUrl, hasWorld, mountLocalPanel } from "./local-data.ts";
import type { LocalState } from "./local-data.ts";
import { savedCells, cellsCenter, AREA_ORDER } from "./area-cells.ts";
import { LAND_MAX_ORDER, LANDUSE_MAX_ORDER, TILES_ATTRIBUTION, GSI_ATTRIBUTION, INFRA_ATTRIBUTION, PLATEAU_ATTRIBUTION, lod2Attribution, buildingsAttribution, V3_BUILDINGS_LOD2_ATTRIBUTIONS, V3, wholeFaces, equalTilesTerrain, gelTerrain, probeGel, probeTiles, sourcesFrom } from "./sources.ts";
import { NAME_LANGS, NAME_LANG_LABEL, isNameLang } from "./style.ts";
import type { NameLang } from "./style.ts";
import { LABEL_TILT_FADE, setNameLang, tiltCapAt } from "./style.ts";
import { NIGHT_END, mountClouds, mountNight, nightifyStyle, setCloudZoom, setNightGain, setNightZoom } from "./night.ts";
import { BUILDINGS_ALPHA, BUILDINGS_EDGE, BUILDINGS_HEIGHT_ZOOM, BUILDINGS_MINZOOM, BUILDINGS_RANGE, ROAD_MESH_MINZOOM, COLORS, MINOR_ORDER, MINOR_VIEW_ZOOM, SEA, SEA_HYPSO_COLOR, WORLD_REAL_ZOOM, WORLD_SHADE, HYPSO, HYPSO_COLOR, HYPSO_NEAR_COLOR, HYPSO_MAXZOOM, OSM_MINZOOM, SHADE, SHADE_COLORS, backdropStyle, equalTilesStyle } from "./style.ts";

const SRC = sourcesFrom(location.href, { low: /[?&]lowmem=1/.test(location.search) || (!/[?&]lowmem=0/.test(location.search) && lowMem(navigator)) });   // ローエンド機は PLATEAU なし（globe の LOW_MEM と同じ判定）
const Q = new URLSearchParams(location.search);
const ONLINE = Q.get("online") !== "0";
if (!ONLINE && !Q.has("lod2")) SRC.lod2 = [];   // 既定の橋の束は通信で読む物（端末には保存しない）
/** 引いた地球の夜の街の灯と雲（2026-12-20 Kenji「現状の低ズームに夜の絵と雲の絵を追加しよう」・12/18 のデモから）。
 *  既定＝今の時刻の本物の昼夜（夜の側だけ灯・灰色版を描く側で灯の色に塗る）・z2.5〜3.5 で普通の地球へ（Kenji 12/18 の決定）。
 *  ?night=0＝夜なし・?night=all（gray）＝全部夜・?night=color(-sun)＝色版・?nightz=a,b＝切り替えの z・?nightsrc=＝束の置き場 */
const NIGHT_R2 = "https://r2.equaltiles.org/GIS/hpx/jtrial/world/night";
const NIGHT_Q0 = Q.get("night") ?? "gray-sun", NIGHT_Q = NIGHT_Q0 === "all" ? "gray" : NIGHT_Q0 === "sun" ? "gray-sun" : NIGHT_Q0;
const NIGHT = NIGHT_Q !== "0" && (ONLINE || Q.has("nightsrc")) ? (/^color/.test(NIGHT_Q) ? "color" : "gray") : null;
const NIGHT_SUN_MS = NIGHT && /sun$/.test(NIGHT_Q) ? Date.now() : null;   // いつも今の時刻（太陽・月・星と同じ。時刻を変える口は持たない・Kenji 12/21）
if (NIGHT && Q.has("nightgain")) setNightGain(+Q.get("nightgain")!);
if (NIGHT && Q.get("nightz")) { const [a, b] = Q.get("nightz")!.split(",").map(Number); setNightZoom(a, b); }
if (Q.get("cloudz")) { const [a, b] = Q.get("cloudz")!.split(",").map(Number); setCloudZoom(a, b); }
const NIGHT_BASE = NIGHT ? new URL((Q.get("nightsrc") || `${NIGHT_R2}/${NIGHT}`).replace(/\/+$/, ""), location.href).href : null;
/** 全球の雲（昼は白・夜は青灰・z2.5〜3.5 で消える）。?clouds=0＝切る・?cloudop=0..1＝夜の濃い雲の濃さ（既定 0.4）・?cloudsrc=＝置き場 */
const CLOUDS = Q.get("clouds") !== "0" && (ONLINE || Q.has("cloudsrc")) ? { base: new URL((Q.get("cloudsrc") || `${NIGHT_R2}/clouds`).replace(/\/+$/, ""), location.href).href, op: Math.max(0, Math.min(1, +(Q.get("cloudop") ?? 0.4) || 0)) } : null;
declare const __HPX_AUTHALIC__: boolean | undefined;
/** 注視点の高さの流儀（?cground=ground／hold・無ければ V3 の組みは hold、旧版は ground） */
const centerElevationMode = (q: string | null): "ground" | "hold" => q === "ground" || q === "hold" ? q : typeof __HPX_AUTHALIC__ !== "undefined" && __HPX_AUTHALIC__ ? "hold" : "ground";
// 地名の言語（現地語か英語＝束は name と name:en だけ）。?names= → 覚えた物 → 現地語。替えたら覚えて読み直す（EqualTiles の層は起動時に組む）
const NAMES_KEY = "unmap-eqt.names";
const savedNames = (): string | null => { try { return localStorage.getItem(NAMES_KEY); } catch { return null; } };
const NAMES: NameLang = isNameLang(Q.get("names")) ? Q.get("names") as NameLang : isNameLang(savedNames()) ? savedNames() as NameLang : "en-local";
function mountNamePicker(): void {
	const sel = document.getElementById("names") as HTMLSelectElement | null;
	if (!sel) return;
	sel.innerHTML = NAME_LANGS.map(l => `<option value="${l}"${l === NAMES ? " selected" : ""}>${NAME_LANG_LABEL[l]}</option>`).join("");
	sel.hidden = false; if (sel.parentElement?.id === "names-btn") sel.parentElement.hidden = false;
	sel.addEventListener("change", () => {
		if (!isNameLang(sel.value) || sel.value === NAMES) return;
		try { localStorage.setItem(NAMES_KEY, sel.value); } catch { /* 覚えられない＝URL で渡す */ }
		const u = new URL(location.href); u.searchParams.set("names", sel.value); location.replace(u.href);
	});
}

// 標高の束の目録（札と出典に使う）＝起動と並べて 1 回だけ読む
const demProbe = SRC.dem ? probeTiles(SRC.dem) : null;
// 建物の束と差し替えの束の目録（札と出典に使う）。各国の LoD2 などの出典は目録の attribution にある＝画面の出典に出す（dl-de/by-2-0 などは出典を見せるのが条件・2026-12-21 ヘッセン）
const bldProbe = SRC.bld && !/\.(geo)?parquet\/?$/i.test(SRC.bld) ? probeTiles(SRC.bld) : null;
const patchProbe = SRC.bld && SRC.bldPatch && ONLINE ? probeTiles(SRC.bldPatch) : null;
// LoD3 の建物の目録（棟ごとの GLB・2026-12-27）。無い置き場は []＝何も足さない
const lod3Probe = SRC.lod3 && ONLINE ? import("@ortho-earth/bldgedit/lod3map").then(async m => ({ mount: m.mountLod3, items: await m.readLod3(SRC.lod3!) })).catch(e => { console.info("[unmap-equaltiles] no LoD3 buildings:", (e as Error).message); return null; }) : null;
// 確認の札：EqualTiles の目録・標高（EqualTiles の目録か GEL の Range）・描き手
const card = document.getElementById("status");
const rows: Record<string, string> = { tiles: "EqualTiles: …", ...(SRC.plus ? { plus: "Green & places: …" } : {}), ...(SRC.bld ? { bld: "Buildings: …" } : {}), gel: SRC.dem ? "Elevation: …" : "GEL terrain: …", gpu: "Renderer: …" };
const paint = () => { if (card) card.querySelector(".rows")!.innerHTML = Object.values(rows).map(t => `<li>${t}</li>`).join(""); };
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const dataBtn = document.getElementById("data-btn") as HTMLButtonElement | null;
const showCard = (on: boolean) => { if (!card) return; card.hidden = !on; dataBtn?.classList.toggle("on", on); dataBtn?.setAttribute("aria-expanded", String(on)); };
if (card) {
	card.querySelector(".close")!.addEventListener("click", () => showCard(false));
	dataBtn?.addEventListener("click", () => showCard(!!card.hidden));
	if (dataBtn) dataBtn.hidden = false;
	showCard(Q.get("status") === "1");   // 閉じて始める＝左上の 📍 で開く（2026-12-05）。?status=1 で開いて始める
	paint();
	void probeTiles(SRC.tiles).then(r => {
		rows.tiles = r.ok ? `EqualTiles: <b class="ok">OK</b> · ${r.faces} faces · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(1)} GB · ${r.ms} ms` : `EqualTiles: <b class="ng">NG</b> · ${esc(r.reason || "")}`;
		paint();
	});
	if (SRC.plus) void probeTiles(SRC.plus).then(r => {   // 追加の束（緑・地名）。無くても主の束だけで描く
		rows.plus = r.ok ? `Green &amp; places: <b class="ok">OK</b> · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(2)} GB · ${r.ms} ms` : `Green &amp; places: <b class="ng">not yet</b> · ${esc(r.reason || "")}`;
		paint();
	});
	if (bldProbe) void bldProbe.then(r => {   // 建物の束（2026-12-05 に基図から分けた）。無くても基図だけで描く。HEALPix 順の GeoParquet（?bldtiles=….parquet・2026-12-17）は index.json を持たない＝札の確かめをしない
		rows.bld = r.ok ? `Buildings: <b class="ok">OK</b> · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(2)} GB · ${r.ms} ms` : `Buildings: <b class="ng">not yet</b> · ${esc(r.reason || "")}`;
		paint();
	});
	if (demProbe) void demProbe.then(r => {
		rows.gel = r.ok ? `Elevation: <b class="ok">OK</b> · EqualTiles · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(1)} GB · ${r.ms} ms` : `Elevation: <b class="ng">NG</b> · ${esc(r.reason || "")}`;
		paint();
	});
	else void probeGel(SRC.gel).then(r => {
		rows.gel = r.ok ? `GEL terrain: <b class="ok">OK</b> · Range 206 · z${r.minZoom}–${r.maxZoom} · ${r.ms} ms` : `GEL terrain: <b class="ng">NG</b> · ${esc(r.reason || "")}`;
		paint();
	});
}

(async () => {
	// 地球儀の本体と保存の続きは、言葉の表・端末の一覧を待たずに先に読み始める（2026-12-18）：1 つずつ待って順に読むと、本体を読み始めるのが開いて約 2 秒後だった
	const globeP = import("@ortho-earth/globe"), saveRunP = import("./save-run.ts");
	globeP.catch(() => {}); saveRunP.catch(() => {});   // 失敗は下の await で受ける
	const { setLang, getLang, isRTL, loadPage } = await import("@ortho-earth/globe/i18n.js");
	await setLang();
	const wordsP = loadPage(c => import(`./i18n/lang/unmap-equaltiles/${c}.json`)).catch(() => {});   // 建物の札の言葉（取れなければ英語）。地図の始まりは待たせない
	const localP: Promise<LocalState> = listLocal().catch(e => { console.warn("[unmap-equaltiles] cannot list local files", e); return { files: { osm: [], plus: [], dem: [], bld: [] }, areas: [], hasIndex: { osm: false, plus: false, dem: false, bld: false } }; });   // 地名の表と一緒に（待つのは下）
	document.documentElement.lang = getLang(); document.documentElement.dir = isRTL() ? "rtl" : "ltr";
	// 地名の言語の表（地名の束の names/<lang>.json・wikidata → 名前）。無い・読めない＝表なし（土地の名前か英語）
	if (getLang() !== "en" && NAMES !== "local" && SRC.plus) {
		// R2 の置き場は JSON を gzip のまま返す（Content-Encoding なし）＝頭の 1f 8b を見て自分でほどく
		const tab = await fetch(new URL(`names/${getLang()}.json`, SRC.plus)).then(async r => {
			if (!r.ok) return null;
			const b = new Uint8Array(await r.arrayBuffer());
			const t = b[0] === 0x1f && b[1] === 0x8b ? await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(b);
			return JSON.parse(t) as Record<string, string>;
		}).catch(() => null);
		setNameLang(getLang(), tab);
	} else setNameLang(getLang(), null);
	// 端末に保存したセル（OPFS）＝束ごとに面の道を集め、読み口の URL に印を付ける
	const local: LocalState = await localP;
	const tilesUrl = localUrl(SRC.tiles, "osm", local, ONLINE), plusUrl = SRC.plus ? localUrl(SRC.plus, "plus", local, ONLINE) : null, bldUrl = SRC.bld ? localUrl(SRC.bld, "bld", local, ONLINE) : null, gsiUrl = SRC.gsi, gsiBldUrl = SRC.gsiBld   /* 端末への保存はまだ（地理院の束は R2 に置いた後）*/, demUrl = SRC.dem ? localUrl(SRC.dem, "dem", local, ONLINE) : null;
	const panel = card?.querySelector(".local") as HTMLElement | null;
	let justSaved: string | null = null;
	try { justSaved = sessionStorage.getItem("unmap-eqt.saved"); sessionStorage.removeItem("unmap-eqt.saved"); } catch { /* 出ないだけ */ }
	if (justSaved) showCard(true);
	// 閉じて始めるので、続きの保存がある・束が新しくなった時は札を開いて知らせる
	let openPicker: ((start: "here" | "view") => void) | null = null, showCells: ((cells: number[]) => void) | null = null;   // 地球儀ができてから結ぶ
	const { pendingSave, discardSave, runSave } = await saveRunP;
	const pending = await pendingSave().catch(() => null);
	let update: { count: number; run(): void } | null = null;   // 束が新しくなった範囲（版の確かめ）
	const mountPanel = () => panel && mountLocalPanel(panel, local, {
		saveHere: () => openPicker?.("here"), choose: () => openPicker?.("view"), show: c => showCells?.(c),
		pending: pending ? { count: pending.jobs.length } : null, update,
		notice: justSaved ? "Cells saved. They now work without a connection." : null,
		resume: () => {
			const m = panel.querySelector(".msg") as HTMLElement;
			void runSave(pending!.jobs, pending!.area, p => { m.textContent = p.phase === "index" ? "Indexing place names…" : `Resuming ${p.name} (${p.index + 1}/${p.count})… ${Math.round(p.total ? p.bytes / p.total * 100 : 0)}%`; })
				.then(r => { if (r.ok) { m.textContent = "Saved. Reloading…"; location.reload(); } else m.textContent = `Failed: ${r.message}`; });
		},
		discard: () => { void discardSave(pending!).then(() => location.reload()); },
	});
	void mountPanel();
	if (pending) showCard(true);
	// 版の確かめ（unmap の M5）：保存した時の束の made とオンラインの made を比べ、違えば札に「Update all」（全部の範囲を同じ版に揃える＝セルの縁で道がずれない）
	if (ONLINE && local.areas.length && !pending) void (async () => {
		const { staleAreas, onlineIndexes, updateAll } = await import("./versions.ts");
		const src = await onlineIndexes({ osm: wholeFaces(SRC.tiles), plus: SRC.plus, dem: SRC.dem && wholeFaces(SRC.dem), bld: SRC.bld && wholeFaces(SRC.bld) });
		const stale = staleAreas(local.areas, Object.fromEntries(Object.entries(src).map(([b, s]) => [b, s.index.made])));
		if (!stale.length) return;
		update = { count: stale.length, run: () => {
			const m = panel?.querySelector(".msg") as HTMLElement | null;
			void updateAll(stale, src, (p, i, n) => { if (m) m.textContent = `Area ${i + 1}/${n}: ` + (p.phase === "index" ? "indexing place names…" : `updating ${p.name} (${p.index + 1}/${p.count})… ${Math.round(p.total ? p.bytes / p.total * 100 : 0)}%`); })
				.then(r => { if (r.ok) location.reload(); else if (m) m.textContent = `Update stopped: ${r.message}. It continues from the Data card.`; });
		} };
		void mountPanel(); showCard(true);
	})().catch(e => console.warn("[unmap-equaltiles] version check failed", e));
	const dpr = +(Q.get("dpr") ?? "");
	const bldQ = Q.get("bld"), bldZ = bldQ != null && bldQ !== "" && Number.isFinite(+bldQ) ? +bldQ : BUILDINGS_MINZOOM;
	const bldHQ = (Q.get("bldh") ?? "").split(",").map(Number), bldH: [number, number] = bldHQ.length === 2 && bldHQ.every(Number.isFinite) ? [bldHQ[0], bldHQ[1]] : BUILDINGS_HEIGHT_ZOOM;   // ?bldh=<z0>,<z1>＝足形だけの上限と立ち切る zoom
	const bldRQ = Q.get("bldr"), bldR = bldRQ != null && bldRQ !== "" && +bldRQ > 0 ? +bldRQ : BUILDINGS_RANGE;   // ?bldr=<倍>＝建物を出す範囲（99＝限らない）
	const q01 = (k: string, d: number): number => { const v = Q.get(k); return v != null && v !== "" && Number.isFinite(+v) ? Math.max(0, Math.min(1, +v)) : d; };
	const bldEdge = q01("bldedge", BUILDINGS_EDGE), bldAlpha = q01("bldop", BUILDINGS_ALPHA);   // ?bldedge=0..1＝建物の輪郭線の濃さ・?bldop=0..1＝建物の不透明度（Kenji 2026-12-05「建物のエッジを効かせてオパシティを下げるのもあり」・まず URL で試す）
	const shade = +(Q.get("shade") ?? SHADE), hypsoQ = Q.get("hypso"), hypso = hypsoQ != null && hypsoQ !== "" && Number.isFinite(+hypsoQ) ? Math.min(1, +hypsoQ) : HYPSO;
	try {
		const { createGlobe } = await globeP;
		// 出典は束の目録の文（日本が地理院の版か GEL の版かで変わる）。目録が 2.5 秒で来なければ決まった文で始める
		const demAttr = demProbe ? await Promise.race([demProbe.then(r => r.attribution ?? null), new Promise<null>(ok => setTimeout(ok, 2500, null))]) : null;
		const bldAttr = await Promise.race([Promise.all([bldProbe, patchProbe].map(p => p ? p.then(r => r.attribution ?? null) : null)), new Promise<null[]>(ok => setTimeout(ok, 2500, []))]);
		const lod3Attr = lod3Probe ? await Promise.race([lod3Probe.then(r => [...new Set((r?.items ?? []).map(i => i.source).filter((s): s is string => !!s))].map(esc)), new Promise<string[]>(ok => setTimeout(ok, 1000, []))]) : [];
		// ?terr=r3＝地形だけ前の 3 水準（R90/R10/R01・エンジンの既定の標高）へ戻す＝見比べ用（2026-12-09）。段彩と陰影は EqualTiles のまま
		const terr3 = Q.get("terr") === "r3";
		const terrain = demUrl ? equalTilesTerrain(demUrl, demAttr) : gelTerrain(SRC.gel);
		const map = await createGlobe({
			webgpuOnly: true,   // WebGL2 へは切り替えない（2026-12-27 Kenji）
			target: "#map", view: location.hash || "#2/10/20",
			region: null,
			style: backdropStyle(/^#[0-9a-f]{6}$/i.test(Q.get("bgdebug") ?? "") ? Q.get("bgdebug")! : undefined),                 // 下地（海の色）だけ。地図の中身は下の equalTiles
			equalTiles: { url: tilesUrl, elevation: true, ...(demUrl && hypso > 0 ? { hypso: { url: demUrl, color: HYPSO_COLOR, land: COLORS.earth, sea: SEA, seaColor: SEA_HYPSO_COLOR, opacity: hypso, shade: WORLD_SHADE, real: { zoom: WORLD_REAL_ZOOM } } } : {}), ...(plusUrl || SRC.roadPatch || bldUrl || gsiUrl || SRC.plateau || SRC.lod2.length || SRC.trees || SRC.infra ? { extraUrl: [plusUrl, ONLINE ? SRC.roadPatch : null, bldUrl, bldUrl && ONLINE ? SRC.bldPatch : null, gsiUrl, gsiBldUrl, SRC.plateau, ...SRC.lod2, SRC.trees, SRC.infra].filter((u): u is string => !!u) } : {})   /* 建物の差し替えの束は建物の束のすぐ後（その升の建物の層を丸ごと差し替える・端末に保存した建物の束の時は読まない）。地理院の束は建物の束の後＝置き換え（replaces）が先の足しの地名にも効く。LoD2 の束（covers）は建物の束より後＝その足形を棟ごとに外す */, style: NIGHT && NIGHT_SUN_MS == null ? nightifyStyle(equalTilesStyle(NAMES)) : equalTilesStyle(NAMES), underlay: [{ layers: ["earth"], maxOrder: LAND_MAX_ORDER }, { layers: ["landuse"], maxOrder: LANDUSE_MAX_ORDER }], buildingsMinZoom: bldZ, buildingsHeightZoom: bldH, roadMeshMinZoom: ROAD_MESH_MINZOOM, buildingsRange: bldR, buildingsEdge: bldEdge, buildingsAlpha: bldAlpha, orderMinZoom: { [MINOR_ORDER]: MINOR_VIEW_ZOOM }, attribution: [TILES_ATTRIBUTION, gsiUrl ? GSI_ATTRIBUTION : null, SRC.infra && !gsiUrl ? INFRA_ATTRIBUTION : null, SRC.plateau ? PLATEAU_ATTRIBUTION : null, ...lod2Attribution(SRC.lod2), ...buildingsAttribution(bldAttr), ...lod3Attr, ...(bldUrl && SRC.bld && wholeFaces(SRC.bld) === V3 + "buildings/" ? V3_BUILDINGS_LOD2_ATTRIBUTIONS : [])].filter(Boolean).join(" · ") },
			...(terr3 ? {} : { terrain }),
			zoomMax: 20, chips: false, mesh: false,   // 18 → 20（Kenji 2026-12-05）→ 21（2026-12-24・#1559）→ 20 に戻す（2026-12-25 Kenji「zの最大値は20に戻してください」・z21 で傾けると表示が変）
			// 注視点＝中心の地面の高さ（MapLibre の centerClampedToGround）。海面のままだと、z の距離が海面から測られ、標高の高い所（チベット・アンデス）の z18 では
			// 目が地面の下へ入った（Kenji 2026-12-05「日本以外で z=18 近くになるとカメラが地面に潜る・特に標高の高い地域」）。?cground=0＝海面へ戻す
			// "hold"＝標高に左右されないカメラ（2026-12-19 Kenji）：最初の中心の地面の高さで基準を止め、以後パン・ズームで山の上を動いても目が上下しない（地面に 30 m まで近づくと基準を押し上げる＝潜らない）。
			// 既定：V3（__HPX_AUTHALIC__ の組み）は "hold"（Kenji 2026-12-20「こっちの方が絶対いいです。既定にしてください」）・旧版の組みは "ground"。?cground=ground／hold で切り替え・?cground=0＝海面
			...(Q.get("cground") === "0" ? {} : { centerElevation: centerElevationMode(Q.get("cground")) }),
			worldContent: { lang: NAMES === "local" ? getLang() : getLang(), minZoom: NIGHT ? Math.max(WORLD_REAL_ZOOM[0], NIGHT_END) : WORLD_REAL_ZOOM[0] },   // 夜の灯が出る間（z<3.5）は世界帯の国境・湖・海面下の陸・川・文字を出さない（12/18 Kenji「夜付きでは国境線を消す」「湖は要りません」）   // z2 より引いた所＝写実の地球だけ（国境も文字も出さない・Kenji 2026-12-03「天体です」）
			// 夜の灯の時：エンジンの夜面（夜の側を紺で減光）を切る＝灯が二重に暗くなる
			...(NIGHT ? { night: false } : {}),
			worldBelow: OSM_MINZOOM,                 // z5.5 より下＝世界帯（基底は上の equalTiles.hypso＝EqualTiles の段彩の絵・国境と国名はエンジンの世界帯）・上＝EqualTiles の地図
			...(dpr > 0 ? { pixelRatio: dpr } : {}),
			instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false,
			debugGlobals: Q.get("debug") === "1" || Q.has("stoplog"),
		});
		dismissBoot();
		map.setLabelTiltFade(LABEL_TILT_FADE, bldH);   // 深いチルトで注記を消す（style.ts）＝建物が立つ z（bldH・既定 16〜17）から（Kenji 2026-12-26）
		// 寄ったら、近くの LoD3 の GLB をタイルの同じ建物と入れ替える（建物が立ち切る z から）
		void lod3Probe?.then(r => { if (r?.items.length) r.mount(map, SRC.lod3!, r.items, { minZoom: bldH[1], onError: (it, e) => console.warn("[unmap-equaltiles] LoD3", it.file, e) }); });
		if (NIGHT_BASE) void mountNight(map as never, NIGHT_BASE, NIGHT === "gray", NIGHT_SUN_MS, CLOUDS).catch(e => console.warn("[unmap-equaltiles] night", e));
		if (CLOUDS) void mountClouds(map as never, CLOUDS.base, !NIGHT ? "day" : NIGHT_SUN_MS != null ? "sun" : "night", CLOUDS.op, NIGHT_SUN_MS).catch(e => console.warn("[unmap-equaltiles] clouds", e));
		// ズームで傾きの上限（試し ?tiltcap=1・値は style.ts の TILT_CAP_BY_ZOOM）
		// 頼まれた傾き（want）と、今の z で許す傾き（eff）を分けて持つ＝引いて上限で下がった傾きが、寄ると頼まれた値まで戻る（2026-12-17 Kenji「傾きの上限はバグってる」：
		//   旧＝上限で切った値をそのまま地図の傾きにしていた＝z11 で 52.5° に下がると z13 へ寄っても 52.5° のまま戻らなかった）。傾きが前に返した eff からも、前に渡された値からも動いた時だけ「頼まれた」とみなす（easeTo は毎こま同じ傾きを渡し直す）
		if (Q.get("tiltcap") === "1") { let want = NaN, eff = NaN, lastIn = NaN; map.setCameraUpdate(v => { if (!(Math.abs(v.pitch - eff) < 0.01) && !(Math.abs(v.pitch - lastIn) < 0.01)) want = v.pitch; lastIn = v.pitch; eff = Math.min(want, tiltCapAt(v.zoom)); return { pitch: eff }; }); }
		// 段彩と陰影は同じ標高の源（relief-dem）を共有する＝標高のタイルは 1 回だけ取る。段彩が下・陰影が上
		if (shade > 0 || hypso > 0) void Promise.resolve().then(() => {
			// EqualTiles の標高は配信の下限 z5＝画像タイル層が先に取る粗い祖先（3 段上）を z5 で止める（2026-12-03・実機：z15→z6 に引くと、祖先の z3〜4 の材料が
			// 見渡しの Norder 1〜3〈1 枚 170〜350 KB〉を約 16 MB 取っていた）。段彩は z5.5・陰影は z6.5 から＝z5 より粗いタイルは描かない
			map.addSource("relief-dem", terrain.source.type === "equaltiles-dem" ? { ...terrain.source, minzoom: Math.floor(OSM_MINZOOM) } : terrain.source);
			if (hypso > 0) map.addLayer({ id: "relief-hypso", type: "color-relief", source: "relief-dem", minzoom: OSM_MINZOOM, maxzoom: HYPSO_MAXZOOM, paint: { "color-relief-color": HYPSO_NEAR_COLOR, "color-relief-opacity": ["interpolate", ["linear"], ["zoom"], HYPSO_MAXZOOM - 1, hypso, HYPSO_MAXZOOM, 0] } });   // z11〜12 で徐々に薄く＝z12 で山の色が一度に変わらない（2026-12-16 Kenji）
			if (shade > 0) map.addLayer({ id: "relief-shade", type: "hillshade", source: "relief-dem", minzoom: OSM_MINZOOM + 1,
				paint: { "hillshade-exaggeration": Math.min(1, shade), "hillshade-shadow-color": SHADE_COLORS.shadow, "hillshade-highlight-color": SHADE_COLORS.highlight, "hillshade-accent-color": SHADE_COLORS.accent } });
		}).catch(e => console.warn("[unmap-equaltiles] relief layers failed", e));
		map.gadget.cpos();
		map.gadget.compass();
		// Equal Earth（/globe-map と同じ部品と基図）：球から変形して開き、閉じると同じ視点の球へ戻る。右クリック＝この地点を中心に
		map.gadget.equal({ load: async () => { const { createEqual } = await import("@ortho-earth/equal"); return { createEqual: (o: Parameters<typeof createEqual>[0]) => createEqual({ ...o, webgpuOnly: true }) }; } });
		const setMenu = map.gadget.contextmenu() as ((items: (c: unknown, defaults: unknown[]) => unknown[]) => void) | undefined;
		if (typeof setMenu === "function") setMenu((_c, defaults) => [...defaults, map.gadget.equalHere()]);
		mountNamePicker();
		// Data と地名の言語＝左上のガジェットの列（現在地・方位の下・同じ 34px 角）
		const stack = (map.mapEl as HTMLElement).querySelector("#gadgets");
		// 木を出す・出さない（Kenji 2026-12-25「オプションで出す出さないを決めましょう」・切り替えは描き手が 0.3 秒のフェード）
		const treesBtn = document.getElementById("trees-btn") as HTMLButtonElement | null;
		if (treesBtn && typeof map.setTrees === "function") {
			const paintTrees = () => treesBtn.setAttribute("aria-pressed", String(map.trees));
			treesBtn.addEventListener("click", () => { map.setTrees(!map.trees); paintTrees(); });
			paintTrees(); treesBtn.hidden = false;
		}
		if (stack) for (const id of ["data-btn", "names-btn", "trees-btn"]) { const b = document.getElementById(id); if (b) { b.classList.add("qm-panel-btn"); stack.append(b); } }
		// 下の大きな「Save my area」はやめた（2026-12-05・地図の邪魔）＝保存は左上の 📍 の札の「Save area around me」から
		// セルを選んで保存（Equal Earth の上で Norder 6 のセルを 1 つずつ）
		openPicker = start => {
			showCard(false);
			void import("./area-picker.ts").then(({ openAreaPicker }) => openAreaPicker({
				host: map.mapEl as HTMLElement, lang: getLang(), saved: savedCells(local.areas),
				picture: () => map.hpxHypsoPicture(),   // Equal Earth の基図＝球の引いた世界と同じ絵
				sources: ONLINE ? { osm: wholeFaces(SRC.tiles), ...(SRC.plus ? { plus: SRC.plus } : {}), ...(SRC.dem ? { dem: wholeFaces(SRC.dem) } : {}), ...(SRC.bld ? { bld: wholeFaces(SRC.bld) } : {}) } : null,
				needWorld: !hasWorld(local),
				view: () => ({ lon: map.cam.center[0], lat: map.cam.center[1], zoom: map.cam.zoom }),
			}, start)).catch(e => console.error("[unmap-equaltiles] area picker failed", e));
		};
		// 一覧の「Show on map」＝そのセルへ飛び、セルの縁を地図に描く（次の Show で差し替え）
		showCells = list => {
			const [lon, lat] = cellsCenter(list), el = map.mapEl as HTMLElement;
			const z = Math.log2(0.7 * Math.min(el.clientWidth, el.clientHeight) / (Math.sqrt(list.length) * 1.6 + 1) / (100 / 40075 * 256));
			map.flyTo(lon, lat, Math.max(2, Math.min(12, z)));
			showCard(false);
			void import("@ortho-earth/core/healpix").then(({ hpxBoundary }) => {
				try {
					if (map.getLayer("shown-cells")) { map.removeLayer("shown-cells"); map.removeSource("shown-cells"); }
					const lines = list.map(n => { const r = hpxBoundary(AREA_ORDER, n, 4), l0 = r[0][0]; const ring = r.map(([x, y]) => [l0 + ((x - l0 + 540) % 360 - 180), y]); return [...ring, ring[0]]; });
					map.addSource("shown-cells", { type: "geojson", data: { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: lines } }] } });
					map.addLayer({ id: "shown-cells", type: "line", source: "shown-cells", paint: { "line-color": "#1a73e8", "line-width": 2, "line-opacity": 0.9 } });
				} catch (err) { console.warn("[unmap-equaltiles] cell outline failed", err); }
			});
		};
		// 画面から地名や建物を選ぶ（2026-12-08）＝押した所の文字の層（地名・駅・道の名前）と建物を札に（pick.ts）
		void Promise.all([import("./pick.ts"), import("./building-names.ts"), wordsP]).then(([{ mountPick }, { nameOfBuilding }]) => {
			const ids = [...equalTilesStyle(NAMES).layers.filter(L => L.type === "symbol").map(L => L.id), "buildings"];
			const table: Record<string, { name?: string; license?: string }> = {};   // 建物の出どころの符号の表（差し替えの束を優先）
			void Promise.all([bldProbe, patchProbe]).then(rs => { for (const r of rs) Object.assign(table, r?.sources); });
			mountPick(map as never, map.mapEl as HTMLElement, ids, () => NAMES, () => table, ONLINE ? nameOfBuilding : null);
		}).catch(e => console.warn("[unmap-equaltiles] pick failed", e));
		// 地名の検索：端末に保存したセルの地名の索引だけを引く（回線なしで同じ答え）
		const searchEl = document.getElementById("place-search");
		if (searchEl) void import("./search.ts").then(async ({ loadPlaces, mountSearch }) => {
			const places = await loadPlaces();
			mountSearch(searchEl, () => places, (lon, lat, z) => map.flyTo(lon, lat, z), () => NAMES === "local" ? "local" : "en");
			searchEl.hidden = false;
		}).catch(e => console.warn("[unmap-equaltiles] place search failed", e));
		// アプリ自体を端末へ（共有の Service Worker・unmap の M4）
		void import("./app-pack.ts").then(({ setupAppPack }) => setupAppPack(s => {
			rows.app = s.state === "saved" ? `App offline: <b class="ok">saved</b> · ${s.build}` : s.state === "saving" ? `App offline: saving… ${s.done}/${s.total}`
				: s.state === "unsupported" ? "App offline: not on this page (needs https)" : s.state === "error" ? `App offline: <b class="ng">failed</b> · ${esc(s.message || "")}` : `App offline: not saved${s.message ? " · " + esc(s.message) : ""}`;
			paint();
		})).catch(e => console.warn("[unmap-equaltiles] app pack failed", e));
		window.__map = map;
		if (Q.has("stoplog")) void import("./stoplog.ts").then(({ setupStopLog }) => setupStopLog(map)).catch(e => console.warn("[unmap-equaltiles] stoplog failed", e));
		const showGpu = () => { rows.gpu = `Renderer: <b>${map.backend ?? "…"}</b>`; paint(); };
		showGpu(); setTimeout(showGpu, 3000);
	} catch (e) { console.error("[unmap-equaltiles] startup failed", e); dismissBoot(); rows.gpu = `Renderer: <b class="ng">startup failed</b>`; paint(); }
})();
