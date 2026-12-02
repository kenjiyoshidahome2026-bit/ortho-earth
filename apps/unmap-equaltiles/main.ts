// unmap の EqualTiles 版（実験・2026-11-29）。unmap（apps/unmap）はそのまま＝これは別の頁。
// 違い＝地図（OSM）をメルカトルの planet PMTiles ではなく EqualTiles（HEALPix NESTED の等面積タイル・基底 12 面ごとの PMTiles）から読み、HEALPix のまま描く（globe の equalTiles）。
// 同じ＝標高の陰影・現在地と方位・確認の札・低倍率の国境と国名（エンジンの世界帯）。
// 低倍率（z5.5 より下）の基底＝EqualTiles の標高の段彩の絵（2026-12-03・基底 12 面〈Norder 0〉の絵を HEALPix の座標のまま球に貼るだけ・globe の equalTiles.hypso・WebGPU）。?hpxworld=0＝前のエンジンの標準の地球の色（気候の段彩）へ戻す。
// z2 より引くと写実の色（海＝深さの青・氷床＝白・陸＝気候と標高）で文字も出さない・z2〜z3 で地図の色へ（2026-12-03）。?hpxreal=0＝写実の色を切る。
// 地形と陰影の元＝EqualTiles の標高（2026-12-02・地図と同じ等面積タイル・R2 の GIS/hpx/dem-world）。?gel=1 で前の GEL（メルカトル）へ戻して見比べられる。
// まだ無い＝端末への保存（範囲の切り出し）・地名の検索・アプリのオフライン化（unmap の M2〜M5。EqualTiles の番地で切り出す仕組みが要る）。
// ?tiles=<置き場の URL>・?demtiles=<標高の置き場の URL>・?gel=1｜<pmtiles の URL>＝データの置き場の差し替え（sources.ts）。?status=0＝札を出さない。?dpr=<数>＝描く解像度。?bld=<z>＝建物を出し始める z（既定 14.8）。?shade=0..1＝陰影。?hypso=0..1＝段彩（0 で出さない）。
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { LAND_MAX_ORDER, LANDUSE_MAX_ORDER, TILES_ATTRIBUTION, equalTilesTerrain, gelTerrain, probeGel, probeTiles, sourcesFrom } from "./sources.ts";
import { BUILDINGS_MINZOOM, BUILDINGS_RANGE, COLORS, MINOR_ORDER, MINOR_VIEW_ZOOM, SEA, SEA_HYPSO_COLOR, WORLD_REAL_ZOOM, WORLD_SHADE, HYPSO, HYPSO_COLOR, HYPSO_MAXZOOM, OSM_MINZOOM, SHADE, SHADE_COLORS, backdropStyle, equalTilesStyle } from "./style.ts";

const SRC = sourcesFrom(location.href);
const Q = new URLSearchParams(location.search);

// 標高の束の目録（札と出典に使う）＝起動と並べて 1 回だけ読む
const demProbe = SRC.dem ? probeTiles(SRC.dem) : null;
// 確認の札：EqualTiles の目録・標高（EqualTiles の目録か GEL の Range）・描き手
const card = document.getElementById("status");
const rows: Record<string, string> = { tiles: "EqualTiles: …", ...(SRC.plus ? { plus: "Green & places: …" } : {}), gel: SRC.dem ? "Elevation: …" : "GEL terrain: …", gpu: "Renderer: …" };
const paint = () => { if (card) card.querySelector(".rows")!.innerHTML = Object.values(rows).map(t => `<li>${t}</li>`).join(""); };
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const dataBtn = document.getElementById("data-btn") as HTMLButtonElement | null;
const showCard = (on: boolean) => { if (!card) return; card.hidden = !on; dataBtn?.classList.toggle("on", on); dataBtn?.setAttribute("aria-expanded", String(on)); };
if (card) {
	card.querySelector(".close")!.addEventListener("click", () => showCard(false));
	dataBtn?.addEventListener("click", () => showCard(!!card.hidden));
	if (dataBtn) dataBtn.hidden = false;
	showCard(Q.get("status") !== "0");
	paint();
	void probeTiles(SRC.tiles).then(r => {
		rows.tiles = r.ok ? `EqualTiles: <b class="ok">OK</b> · ${r.faces} faces · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(1)} GB · ${r.ms} ms` : `EqualTiles: <b class="ng">NG</b> · ${esc(r.reason || "")}`;
		paint();
	});
	if (SRC.plus) void probeTiles(SRC.plus).then(r => {   // 追加の束（緑・地名）。無くても主の束だけで描く
		rows.plus = r.ok ? `Green &amp; places: <b class="ok">OK</b> · Norder ${r.minOrder}–${r.maxOrder} · ${(r.bytes! / 1e9).toFixed(2)} GB · ${r.ms} ms` : `Green &amp; places: <b class="ng">not yet</b> · ${esc(r.reason || "")}`;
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
	const { setLang, getLang, isRTL } = await import("@ortho-earth/globe/i18n.js");
	await setLang();
	document.documentElement.lang = getLang(); document.documentElement.dir = isRTL() ? "rtl" : "ltr";
	const dpr = +(Q.get("dpr") ?? "");
	const bldQ = Q.get("bld"), bldZ = bldQ != null && bldQ !== "" && Number.isFinite(+bldQ) ? +bldQ : BUILDINGS_MINZOOM;
	const bldRQ = Q.get("bldr"), bldR = bldRQ != null && bldRQ !== "" && +bldRQ > 0 ? +bldRQ : BUILDINGS_RANGE;   // ?bldr=<倍>＝建物を出す範囲（99＝限らない）
	const shade = +(Q.get("shade") ?? SHADE), hypsoQ = Q.get("hypso"), hypso = hypsoQ != null && hypsoQ !== "" && Number.isFinite(+hypsoQ) ? Math.min(1, +hypsoQ) : HYPSO;
	try {
		const { createGlobe } = await import("@ortho-earth/globe");
		// 出典は束の目録の文（日本が地理院の版か GEL の版かで変わる）。目録が 2.5 秒で来なければ決まった文で始める
		const demAttr = demProbe ? await Promise.race([demProbe.then(r => r.attribution ?? null), new Promise<null>(ok => setTimeout(ok, 2500, null))]) : null;
		const terrain = SRC.dem ? equalTilesTerrain(SRC.dem, demAttr) : gelTerrain(SRC.gel);
		const map = await createGlobe({
			target: "#map", view: location.hash || "#2/10/20",
			region: null,
			style: backdropStyle(),                 // 下地（海の色）だけ。地図の中身は下の equalTiles
			equalTiles: { url: SRC.tiles, elevation: true, ...(SRC.dem && hypso > 0 ? { hypso: { url: SRC.dem, color: HYPSO_COLOR, land: COLORS.earth, sea: SEA, seaColor: SEA_HYPSO_COLOR, opacity: hypso, shade: WORLD_SHADE, real: { zoom: WORLD_REAL_ZOOM } } } : {}), ...(SRC.plus ? { extraUrl: SRC.plus } : {}), style: equalTilesStyle(), underlay: [{ layers: ["earth"], maxOrder: LAND_MAX_ORDER }, { layers: ["landuse"], maxOrder: LANDUSE_MAX_ORDER }], buildingsMinZoom: bldZ, buildingsRange: bldR, orderMinZoom: { [MINOR_ORDER]: MINOR_VIEW_ZOOM }, attribution: TILES_ATTRIBUTION },
			terrain,
			zoomMax: 18, chips: false, mesh: false,
			worldContent: { lang: getLang(), minZoom: WORLD_REAL_ZOOM[0] },   // z2 より引いた所＝写実の地球だけ（国境も文字も出さない・Kenji 2026-12-03「天体です」）
			worldBelow: OSM_MINZOOM,                 // z5.5 より下＝世界帯（基底は上の equalTiles.hypso＝EqualTiles の段彩の絵・国境と国名はエンジンの世界帯）・上＝EqualTiles の地図
			...(dpr > 0 ? { pixelRatio: dpr } : {}),
			instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false,
			debugGlobals: Q.get("debug") === "1",
		});
		dismissBoot();
		// 段彩と陰影は同じ標高の源（relief-dem）を共有する＝標高のタイルは 1 回だけ取る。段彩が下・陰影が上
		if (shade > 0 || hypso > 0) void Promise.resolve().then(() => {
			// EqualTiles の標高は配信の下限 z5＝画像タイル層が先に取る粗い祖先（3 段上）を z5 で止める（2026-12-03・実機：z15→z6 に引くと、祖先の z3〜4 の材料が
			// 見渡しの Norder 1〜3〈1 枚 170〜350 KB〉を約 16 MB 取っていた）。段彩は z5.5・陰影は z6.5 から＝z5 より粗いタイルは描かない
			map.addSource("relief-dem", terrain.source.type === "equaltiles-dem" ? { ...terrain.source, minzoom: Math.floor(OSM_MINZOOM) } : terrain.source);
			if (hypso > 0) map.addLayer({ id: "relief-hypso", type: "color-relief", source: "relief-dem", minzoom: OSM_MINZOOM, maxzoom: HYPSO_MAXZOOM, paint: { "color-relief-color": HYPSO_COLOR, "color-relief-opacity": hypso } });
			if (shade > 0) map.addLayer({ id: "relief-shade", type: "hillshade", source: "relief-dem", minzoom: OSM_MINZOOM + 1,
				paint: { "hillshade-exaggeration": Math.min(1, shade), "hillshade-shadow-color": SHADE_COLORS.shadow, "hillshade-highlight-color": SHADE_COLORS.highlight, "hillshade-accent-color": SHADE_COLORS.accent } });
		}).catch(e => console.warn("[unmap-equaltiles] relief layers failed", e));
		map.gadget.cpos();
		map.gadget.compass();
		const stack = (map.mapEl as HTMLElement).querySelector("#gadgets"), b = document.getElementById("data-btn");
		if (stack && b) { b.classList.add("qm-panel-btn"); stack.append(b); }
		window.__map = map;
		const showGpu = () => { rows.gpu = `Renderer: <b>${map.backend ?? "…"}</b>`; paint(); };
		showGpu(); setTimeout(showGpu, 3000);
	} catch (e) { console.error("[unmap-equaltiles] startup failed", e); dismissBoot(); rows.gpu = `Renderer: <b class="ng">startup failed</b>`; paint(); }
})();
