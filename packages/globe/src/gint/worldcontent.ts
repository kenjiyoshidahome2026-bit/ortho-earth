// 世界帯の中身（worldContent・2026-09-24）＝globe の低ズーム（z<WORLD_BAND_Z）に Equal Earth と同じ情報を描く。
// 本人「equal に入れた追加情報は最終的に globe に同じ情報を入れるため」「同じデータを 2 つ持ちしない」「i18n もできているはず」。
//   規則（どのデータ・どの名前・どのズーム・どの大きさ）＝ortho-core worldcontent（equal・world と同じ正本）
//   配色＝ortho-core worldstyle（equal・world と同じ正本・テーマ切替で repaint）
//   データ＝bucket GIS/world/ の ne-cultural（base／detail）と ne_10m_lakes を**同じキャッシュ名**で読む＝equal と IDB の実体を共有
// 描き方は globe の部品：線/面＝addGint（地物ごとの出しズームは setPaint の filter 式＝止まるたびに評価）・注記＝gadget.symbols（衝突判定つき）。
//   base   … 州境（z≥4）・係争主体の線（admin_0）・国名（NationDB の代表点）・首都/都市（populated_places）
//   detail … 市街地の塗り（z≥4）・道路・鉄道（z≥5）・空港の ✈（z≥5）＝z≥4.5 で初めて読む
//   lakes  … 湖の岸線（塗りは renderer の lakes スロット＝既存）・地物ごとの min_zoom
// 海岸線・国境（admin0 層）と河川・海洋境界線（world lines）は gint/layers.js の既存の層＝ここでは出しズームだけ equal に揃える（呼び出し側）。
import { css, hex } from "@ortho-earth/core/worldstyle";
import { WORLD_Z, WORLD_LABEL, labelSize, culturalUrl, culturalName, loadNations, loadI18n, loadNeCities, countryName, cityName, shortEnNames, countryLabelRule, cityLabelRule, airportLabelRule, PLANE_PATH } from "@ortho-earth/core/worldcontent";

import type { GeoPBF } from "geopbf";
import type { ThemeColor, WorldStyleTheme } from "@ortho-earth/core/worldstyle";

/** addGint の手綱（ここが使う分） */
interface WorldGintHandle {
	setVisible(v: boolean): void; readonly ready: Promise<unknown>;
	setPaint(paint: Record<string, unknown>, filter?: unknown): Promise<unknown>;
	style?(s: WorldGintStyle): void;
}
/** 層の描画スタイル（styleOf の戻り） */
type WorldGintStyle = { styleTable: Float32Array; lineWidth: number; moveBudget: number; outlineZoom: number; fillColor: [number, number, number, number] };
type FeatureCollectionLike = { type: "FeatureCollection"; features: object[] };
/** createWorldContent の材料（globe.js が渡す） */
export interface WorldContentDeps {
	addGint(pbf: GeoPBF, opts: Record<string, unknown>): WorldGintHandle | null | undefined;
	geopbf(name: string, opts?: { name?: string }): Promise<GeoPBF | null | undefined>;
	symbols(data: FeatureCollectionLike, layer: Record<string, unknown>): Promise<unknown>;
	addImage(id: string, image: ImageBitmap, opts?: { pixelRatio?: number }): unknown;
	getZoom(): number; lang?: string; worldStyle(): WorldStyleTheme; bandZ: number; lowMem?: boolean; requestDraw?: () => void; groups?: string[] | null; /** これより引いた所では注記を出さない（既定 0） */ labelMinZoom?: number;
}
/** createWorldContent の戻り */
export interface WorldContent { update(): void; repaint(): Promise<void>; setLang(lang: string): Promise<void>; state(): Record<string, number | boolean> }
type NamesBundle = { world: Awaited<ReturnType<typeof loadNations>>; i18n: Awaited<ReturnType<typeof loadI18n>> | null; ne: Awaited<ReturnType<typeof loadNeCities>> };

const LABEL_ID = "world-content-labels", AIR_ID = "world-content-airports";

export function createWorldContent({ addGint, geopbf, symbols, addImage, getZoom, lang: lang0 = "en", worldStyle, bandZ, lowMem = false, requestDraw = () => {}, groups = null, labelMinZoom = 0 }: WorldContentDeps): WorldContent {
	const want = (g: string) => !groups || groups.includes(g);   // groups＝読む群の限定（計測の切り分け・既定＝全部）
	const H: Record<string, WorldGintHandle> = {};            // group → addGint の手綱（base / detail / lakes）
	const held: Record<string, GeoPBF> = {};         // group → GeoPBF（注記の材料）
	const state: Record<string, number> = {};        // group → 0 未 / 1 読込中 / 2 済 / 3 失敗
	let names: Promise<NamesBundle | null> | null = null, labelsOn = false, imagesAdded = false, lang = lang0;   // lang＝国名・都市名の言語（setLang で替わる）
	const T = () => worldStyle();

	// 線と面の色・出し分け（式）。色は正本 worldstyle から毎回引く＝テーマ切替は repaint() が setPaint し直す
	const PAINT: Record<string, (t: WorldStyleTheme) => Record<string, unknown>> = {
		base: t => ({
			"line-color": ["case", ["==", ["get", "layer"], "admin_0"], css(t.disputedLine), css(t.admin1)],
			"line-width": ["case", ["==", ["get", "layer"], "admin_0"], 0.8, 0.5],
		}),
		detail: t => ({
			"fill-color": ["case", ["==", ["get", "layer"], "urban_areas"], css(t.urban), "rgba(0,0,0,0)"],
			"line-color": ["match", ["get", "layer"], "roads", css(t.road), "railroads", css(t.rail), "rgba(0,0,0,0)"],
			// 市街地の面の輪郭は描かない＝幅 0（線色の「透明」は表では 0＝「既定色を使う」と同じ値になり、既定色の外枠が出ていた・本人指摘）
			"line-width": ["match", ["get", "layer"], ["roads", "railroads"], 0.8, 0],
		}),
		lakes: t => ({ "line-color": css(t.lakeShore), "line-width": 0.6 }),
	};
	const FILTER: Record<string, unknown[]> = {
		// 州境＝z≥4（海岸線・国境は admin0 層が上から描く＝同じ NE 10m の線が重なる）・係争主体の線＝常時。都市の点（populated_places）は描かない＝注記の領分
		base: ["any", ["==", ["get", "layer"], "admin_0"], ["all", ["==", ["get", "layer"], "admin_1"], [">=", ["zoom"], WORLD_Z.admin1]]],
		// 市街地＝z≥4・道路/鉄道＝z≥5。detail に同居する湖（lakes スロットと重複）・航路・空港の点は描かない
		detail: ["any", ["all", ["==", ["get", "layer"], "urban_areas"], [">=", ["zoom"], WORLD_Z.urban]],
			["all", ["==", ["get", "layer"], "roads"], [">=", ["zoom"], WORLD_Z.roads]],
			["all", ["==", ["get", "layer"], "railroads"], [">=", ["zoom"], WORLD_Z.rail]]],
		lakes: ["<=", ["to-number", ["coalesce", ["get", "min_zoom"], ["get", "MIN_ZOOM"], 0]], ["zoom"]],
	};
	// 層の描画スタイル。styleTable＝地物ごとの表が効かない時（動かしている間の簡略表示＝外周の線だけ）の色：
	// style0＝面の辺・style1＝折れ線。既定のまま（#FF6B35）だと簡略表示で市街地の外周がオレンジに出た（本人指摘 2026-09-24）＝
	// detail は透明（簡略中は描かない）・州境の群は海岸線の色（簡略中に残るのは外周＝海岸線）・湖は岸線の色
	const rgba = (v: ThemeColor) => Array.isArray(v) ? hex(v[0], v[1]) : hex(v);
	const styleOf = (g: string, t: WorldStyleTheme): WorldGintStyle => {
		const tb = new Float32Array(256 * 4);
		const c = g === "base" ? rgba(t.coast) : g === "lakes" ? rgba(t.lakeShore) : [0, 0, 0, 0];
		tb.set(c, 0); tb.set(c, 4);
		// 動かしている間の予算：州境・道路/鉄道/市街地は 4 万辺を超えたら簡略（州境＝外周の海岸線だけ・detail＝描かない）＝止まれば全部（実測：
		// 欧州 z5.5・dpr2 の連続パンで detail が gint の GPU を約 +20ms・base が約 +10ms＝既定 25 万辺では簡略に落ちなかった）。湖の岸線は軽い＝常に
		return { styleTable: tb, lineWidth: 0.75, moveBudget: g === "lakes" ? Infinity : 40_000, outlineZoom: 0, fillColor: [0, 0, 0, 0] };
	};
	// 層の順＝admin0（海岸線・国境 -10）の下に州境、その下に市街地/道路（塗りと線の上下は gint の中で面→線）
	const ORDER: Record<string, number> = { base: -11, detail: -12, lakes: -9 };
	const SRC: Record<string, () => Promise<GeoPBF | null | undefined>> = {
		base: () => geopbf(culturalUrl("base"), { name: culturalName("base") }),
		detail: () => geopbf(culturalUrl("detail"), { name: culturalName("detail") }),
		lakes: () => geopbf("ne_10m_lakes"),   // renderer の lakes スロットと同じ名前＝同じ実体（塗りはスロット・岸線はここ）
	};

	async function load(g: string) {
		if (state[g]) return;
		state[g] = 1;
		try {
			const pbf = await SRC[g]();
			if (!pbf?.unPackGint) throw new Error("GintBUF decode failed");
			held[g] = pbf;
			// moveBudget/outlineZoom＝移動中も地物ごとの塗り・線を保つ（admin0 と同じ・既定だと移動中は単色のベタ塗りに落ち、湖まで市街地色になる）
			// fillColor 透明＝層の単色塗り（既定のオレンジ）を消し、地物ごとの塗り（setPaint）だけ残す。style は丸ごと置き換え＝1 回で渡す
			// lakes＝labelMinZoom（天体として見せる帯）より引いた所は岸線も描かない（Kenji 2026-12-20「z<2 では湖を消しましょう」・塗りは renderer の view.lakesMinZ）
			// detail＝z5 未満は層ごと描かない（道路・鉄道・市街地は z>5＝本人裁定・見えない帯で GPU を使わない）
			// 層ごとの出しズーム（未満は描かない＝GPU を使わない）：detail＝z5（道路・鉄道・市街地は z>5）・base＝z4（州境が出る所・本人「z<5 は EE 同様軽く」＝
			// 旧は z<4 でも全州の輪郭を処理していた）。係争地の線も z4 から
			const h = addGint(pbf, { order: ORDER[g], interactive: false, maxZoom: g === "detail" ? Math.min(bandZ, WORLD_Z.detailMax) : bandZ, minZoom: g === "detail" ? WORLD_Z.roads : g === "base" ? WORLD_Z.admin1 : g === "lakes" && labelMinZoom > 0 ? labelMinZoom : null, fillMaxEdges: g === "detail" ? undefined : 0,
				style: styleOf(g, T()), _internal: true });   // _internal＝地球儀の内部層＝利用者の照会（queryAll・map.on('click')）に出さない
			if (!h) throw new Error("addGint unavailable");
			h.setVisible(false);            // 絞る（出しズーム）まで出さない＝焼き上がり直後の 1 枚で全件が既定色で閃かない
			await h.ready;
			await h.setPaint(PAINT[g](T()), FILTER[g]);
			h.setVisible(true);
			H[g] = h; state[g] = 2;
			console.log(`[world-content] ${g}: ${pbf.length} features`);
			if (g === "base") await labels();
			if (g === "detail") await airports();
			requestDraw();
			update();   // 読み終えた時点のズームで次の群を判定し直す（起動直後の判定が早すぎて detail を取り逃がさない）
		} catch (e) { state[g] = 3; console.warn(`[world-content] ${g}`, (e as Error)?.message ?? e); }
	}

	// ── 注記：国名（NationDB の代表点・面積の段）＋首都/都市（NE populated_places）＝1 つの記号の層＝衝突判定を共有 ──
	const dot = (color: string, r = 5) => { const s = 16, cv = new OffscreenCanvas(s, s), cx = cv.getContext("2d")!;
		cx.beginPath(); cx.arc(s / 2, s / 2, r, 0, Math.PI * 2); cx.fillStyle = color; cx.fill(); cx.lineWidth = 2; cx.strokeStyle = T().labelColor.halo; cx.stroke(); return cv.transferToImageBitmap(); };
	const plane = () => { const s = 40, cv = new OffscreenCanvas(s, s), cx = cv.getContext("2d")!;
		cx.translate(4, 4); cx.scale(32 / 24, 32 / 24); const p = new Path2D(PLANE_PATH); cx.lineWidth = 3; cx.strokeStyle = T().labelColor.halo; cx.lineJoin = "round"; cx.stroke(p); cx.fillStyle = css(T().airport); cx.fill(p); return cv.transferToImageBitmap(); };
	async function images() {   // 記号帳（テーマの色で作る＝テーマ切替で作り直す）
		await addImage("wc-dot", dot(T().labelColor.city), { pixelRatio: 2 });
		await addImage("wc-dot-cap", dot(T().capital || T().labelColor.city), { pixelRatio: 2 });
		await addImage("wc-plane", plane(), { pixelRatio: 2 });
		imagesAdded = true;
	}
	const namesP = () => names ??= Promise.all([loadNations(), loadI18n(lang).catch(() => null), loadNeCities(lang)])
		.then(([world, i18n, ne]) => ({ world, i18n, ne }))
		.catch(e => { console.warn("[world-content] names", e?.message ?? e); return null; });
	async function labels() {
		const pbf = held.base; if (!pbf) return;
		const nm = await namesP(); if (!nm) return;
		if (!imagesAdded) await images();
		const n = pbf.length, feats: object[] = [];
		const shortEn = shortEnNames(n, i => pbf.getProperties(i));
		for (const nation of nm.world.items) {
			const r = countryLabelRule(nation); if (!r) continue;
			feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [r.lon, r.lat] },
				properties: { name: countryName(nation, nm.i18n, shortEn), kind: "country", mz: r.minZoom, pri: r.priority, size: labelSize(r.size) } });
		}
		for (let i = 0; i < n; i++) {
			const p = pbf.getProperties(i);
			if (p?.layer !== "populated_places") continue;
			const f = pbf.getFeature(i); if (f?.geometry?.type !== "Point") continue;
			const name = cityName(p, lang, nm.i18n, nm.ne); if (!name) continue;
			const r = cityLabelRule(p);
			const size = labelSize(r.size);
			feats.push({ type: "Feature", geometry: f.geometry, properties: { name, kind: r.cap ? "capital" : "city", mz: r.minZoom, pri: r.priority, size, off: (r.dot + 3) / size } });   // off＝点から文字までの空き（equal の dot+3px を em で）
		}
		labelsOn = true;
		await symbols({ type: "FeatureCollection", features: feats }, labelLayer());
	}
	const labelLayer = () => {
		const t = T(), L = t.labelColor;
		return {
			id: LABEL_ID, maxzoom: bandZ, ...(labelMinZoom > 0 ? { minzoom: labelMinZoom } : {}),   // labelMinZoom＝これより引いた所では文字を出さない（宇宙から見た地球の絵にする頁）
			horizon: 0.35,   // 球の縁の近く（視線と地面が 70° 超で斜めに潰れる所）の注記は出さない（本人 2026-09-24「地球の外枠に近い都市名は不要」）
			filter: ["<=", ["get", "mz"], ["zoom"]],   // 出しズーム（止まるたびに評価し直される）
			layout: {
				"icon-image": ["match", ["get", "kind"], "capital", "wc-dot-cap", "city", "wc-dot", ""],
				"icon-size": ["match", ["get", "kind"], "capital", 1.3, 0.75],
				// 重なり判定は文字の箱だけ（equal と同じ＝点は数えない）＝都市の密度が Equal Earth と揃う
				"icon-allow-overlap": true, "icon-ignore-placement": true,
				"symbol-sort-key": ["get", "pri"],
				"text-field": ["get", "name"], "text-size": ["get", "size"],
				"text-padding": WORLD_LABEL.pad,   // 文字の周りの空き＝equal のラベル層と同じ正本の値
				// 国名＝点の真上に置き、衝突したら上下へ行の高さの 1.3 倍ずらす（equal と同じ所作）・都市＝点の右（equal の dot+3px）
				"text-anchor": ["case", ["==", ["get", "kind"], "country"], "center", "left"],
				"text-offset": ["case", ["==", ["get", "kind"], "country"], ["literal", [0, 0]], ["literal", [0, 0]]],
				"text-variable-anchor": ["case", ["==", ["get", "kind"], "country"], ["literal", ["center", "bottom", "top"]], ["literal", ["left"]]],
				"text-radial-offset": ["case", ["==", ["get", "kind"], "country"], 1.56, ["get", "off"]],
			},
			paint: {
				"text-color": ["case", ["==", ["get", "kind"], "country"], L.country, L.city],
				"text-halo-color": L.halo, "text-halo-width": 2,
			},
		};
	};
	async function airports() {
		const pbf = held.detail; if (!pbf) return;
		if (!imagesAdded) await images();
		const n = pbf.length, feats: object[] = [];
		for (let i = 0; i < n; i++) {
			const p = pbf.getProperties(i);
			if (p?.layer !== "airports") continue;
			const f = pbf.getFeature(i); if (f?.geometry?.type !== "Point") continue;
			feats.push({ type: "Feature", geometry: f.geometry, properties: { pri: airportLabelRule(p).priority } });
		}
		if (!feats.length) return;
		await symbols({ type: "FeatureCollection", features: feats }, { id: AIR_ID, minzoom: Math.max(WORLD_Z.airport, labelMinZoom), maxzoom: bandZ, horizon: 0.35,
			layout: { "icon-image": "wc-plane", "icon-size": 0.65, "symbol-sort-key": ["get", "pri"] } });
	}

	// 見える帯に入った群だけ取りに行く（見えない層のための通信をしない）。カメラ静止・初回描画・群の読み終わりで呼ぶ
	function update() {
		const z = getZoom();
		if (!(z < bandZ)) return;
		if (want("base")) load("base");
		if (!lowMem && want("lakes")) load("lakes");
		if (z >= WORLD_Z.detailLoad && want("detail")) load("detail");
	}
	return {
		update,
		/** テーマ切替＝線/面の色・記号帳・注記の色を正本から引き直す */
		async repaint() {
			for (const g of Object.keys(H)) { H[g].style?.(styleOf(g, T())); H[g].setPaint(PAINT[g](T()), FILTER[g]).catch(() => {}); }
			if (imagesAdded) await images();
			if (labelsOn) await labels();
			if (held.detail) await airports();
		},
		/** 国名・都市名の言語を替える（名前の辞書を読み直して注記を作り直す） */
		async setLang(l: string) {
			if (!l || l === lang) return;
			lang = l; names = null;
			if (labelsOn) await labels();
		},
		state: () => ({ ...state, labels: labelsOn }),
	};
}
