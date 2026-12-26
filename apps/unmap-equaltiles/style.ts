// EqualTiles（OSM）の style。層と kind は焼き手（packages/ortho-core/scripts/bake-healpix-osm.mjs）の物：
//   earth（陸・Norder 9 まで）／landuse（緑・kind＝park・forest・grass・cemetery・golf_course・Norder 10 まで）／places（地名と駅の点・kind＝city・town・village・suburb・quarter・neighbourhood・hamlet・station）／water（水面の面・水路の線）／roads（kind＝highway・major_road・minor_road・path・rail）／buildings（Norder 12 だけ・属性なし）。
// zoom は Norder＋3 で評価される（Norder 12＝z15）。色は unmap（Protomaps v4 の style）と同じ静かな色域。破線を使わない。
// landuse と places は追加の束（osm-world-plus）にある。無ければその層が描かれないだけ。行政界は焼きに無い＝低倍率の国名と都市名はエンジンの標準の地球（worldContent）が出す。
// unmap（apps/unmap/style.ts）と同じ値。アプリは他のアプリの src を読まない＝写してある
/** 水の面を段彩・陰影の上に描く（core の描き手が style の metadata "ortho:over-raster" を読む・2026-12-17）。?waterover=0＝前（段彩が湖を染める） */
const OVER_RASTER_WATER = typeof location === "undefined" || new URLSearchParams(location.search).get("waterover") !== "0";
export const COLORS = {
	earth: "#f2efe8", water: "#b2cad9", building: "#dcd6cd",
	forest: "#d9e6cf", grass: "#e6ecd6", park: "#d6e6c8",
	highway: "#e0a66f", major: "#d4c4a6", minor: "#d8d0c3", path: "#ddd6cb", rail: "#a9a2ae",
	casing: "#bfae8e", casingHighway: "#c98c55",
	power: "#8e8778", aerialway: "#6f6a78",   // 送電線・鉄塔と索道（2026-12-25）
	label: "#3b3a40", halo: "#ffffff",
};
/** 標高の陰影（hillshade 層）の強さと色。0.3 → 0.45（2026-12-19 Kenji「山陰はしっかり出したい」）。?shade= で比べられる */
export const SHADE = 0.45;
export const SHADE_COLORS = { shadow: "rgba(74,66,56,0.7)", highlight: "rgba(255,255,255,0.4)", accent: "rgba(58,52,44,0.7)" };
/** 段彩（color-relief 層）：EqualTiles の標高（HEALPix）から標高の段で陸を淡く塗る（2026-12-02・本人「ハイプソを HEALPix から作りましょう」）。
 *  海（標高 0 以下）は透明＝水の色と海岸線は OSM のまま。色は陸 #f2efe8 と緑の面に馴染む淡い色域。HYPSO＝層の不透明度（?hypso=0..1・0 で出さない） */
export const HYPSO = 0.55;
/** 段彩を出す最後の z。段彩は画像タイル層で地図の中身（道・建物）の上に重なる＝寄った所では建物や道を覆う（杉並の z16 で建物が見えなかった・2026-12-02）。
 *  段彩は引いた視点の物＝細い道（z13.5）と建物（z14.8）より前に退く */
export const HYPSO_MAXZOOM = 12;
export const HYPSO_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"],
	0, "rgba(0,0,0,0)", 0.5, "#cfe2bd", 150, "#dfe6c0", 400, "#ebe5bd", 800, "#e8d6ae",
	1500, "#dcc29f", 2500, "#cdb39c", 3500, "#d6ccc4", 5000, "#f4f1ee"];
/** 寄った段彩（z5.5〜12 の color-relief 層）の色：低地（平野）は陸の地色 #f2efe8 のまま＝z12 で段彩を外しても平野の色が跳ばない（Kenji 2026-12-05「z=12 を境に平野の色が切り替わる・z<12 も白く」）。
 *  色は丘から山へだけ付ける。引いた世界の絵（z5.5 より下）は HYPSO_COLOR のまま（低地の緑は大陸の読みに要る） */
export const HYPSO_NEAR_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"],
	0, "rgba(0,0,0,0)", 0.5, "#f2efe8", 80, "#f2efe8", 250, "#e4e9c6", 500, "#ebe5bd", 900, "#e8d6ae",
	1500, "#dcc29f", 2500, "#cdb39c", 3500, "#d6ccc4", 5000, "#f4f1ee"];
/** 引いた世界（z5.5 より下）の海の段彩＝深さの段（Kenji 2026-12-03「2<z<6.5 の海の段彩がない」）。海岸は海の色 #b2cad9 のまま、棚・斜面・深海へ淡く深い青へ。字と国境が読める淡さに留める */
export const SEA_HYPSO_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"],
	-8000, "#5f86ad", -6000, "#6c92b7", -4500, "#7a9fc1", -3000, "#8aadca", -1500, "#99b9d1", -200, "#a8c4d6", 0, "#b2cad9"];
/** 引いた世界（z5.5 より下）の段彩の絵に入れる薄い陰影（0＝無し）。絵は基底 12 面（1 画素 約 13 km）＝山脈の向きが読める程度 */
export const WORLD_SHADE = 0.6;
/** 引いた地球の写実の色（海＝深さの青・氷床＝白・陸＝気候と標高）：z2 より引くと写実だけ・z3 より寄せると地図の色だけ（その間でなめらかに移る）。Kenji 2026-12-03「z＜2 はこの絵に」 */
export const WORLD_REAL_ZOOM: [number, number] = [2, 3];
/** この z（MapLibre の z）より下は世界帯（基底＝EqualTiles の段彩の絵・国境と国名はエンジン）＝エンジンの世界帯の上限と揃える */
// 深いチルトで注記（地名・道の名・駅名など全部）を消す（Kenji 2026-12-25「チルトが深くなると地名を出す必要がない」「戻せば、名前が分かる」）。
// [薄くし始める, 消え切る]（度）＝試しの値。?labtilt=40,50 で変えられる・?labtilt=0＝消さない。
// 条件は建物が立ち上がった時だけ（Kenji 2026-12-26）＝BUILDINGS_HEIGHT_ZOOM（z16〜17）で効き始める・?labtiltz= で変えられる
export const LABEL_TILT_FADE: [number, number] = [40, 50];
export const OSM_MINZOOM = 5.5;
/** この z から建物を出す。建物は Norder 12 だけにあり、道は Norder 11 で出そろう＝これより引いた視点では Norder 12 を読まない（軽い）。
 *  以前はタイルの物差しどおり、真上から z14.2（建物だけのタイルを 56〜68 枚取り足す）・傾けると z13.2 から立っていた。14.8＝東京で真上から Norder 12 が選ばれ始める z（27〜30 枚）（M1 で重い・本人 2026-11-30）。?bld=<z> で差し替え */
export const BUILDINGS_MINZOOM = 16;   // 15 → 16（Kenji 2026-12-05 実機で ?bld=16&bldr=5&bldh=16,17 が「いい塩梅」）。前の注： 14.8 → 15（Kenji 2026-12-05「建物の表示を始めるのは z=16〜17 ぐらいから」「15〜16 は、フットプリントだけ表示した方がいい」）
/** 立体の道（橋のメッシュ・?lod2= の束の roadCover）を描き始める視点の z。手前では下の道の線をふつうの道の色で描く（2026-12-23・引くと橋の区間だけ細い灰色で、国道が途切れて見えた） */
export const ROAD_MESH_MINZOOM = 16;
/** 建物を立てる [z0, z1]（globe の equalTiles.buildingsHeightZoom）：高さで判断して建てる（Kenji 2026-12-05「16〜17 で伸びるより建物の高さで判断して建てる方がいい」）＝
 *  z0 では 150 m より高い建物だけ立ち、寄るほど下限が下がって z1 で全部立つ（z16 で約 38 m）。低い建物は足形だけ。?bldh=<z0>,<z1> で差し替え */
export const BUILDINGS_HEIGHT_ZOOM: [number, number] = [16, 17];   // [15, 17] → [16, 17]（同上）
/** 建物の輪郭線の濃さ 0〜1（globe の equalTiles.buildingsEdge・WebGPU だけ）と不透明度 0〜1（buildingsAlpha）。既定は今まで通り（線なし・不透明）＝?bldedge=・?bldop= で試す（Kenji 2026-12-05 カード「URL で試せる形に作る」） */
export const BUILDINGS_EDGE = 0, BUILDINGS_ALPHA = 1;
/** 建物を出す範囲（globe の equalTiles.buildingsRange）：真上から見た時に画面の隅まで届く距離まで＝真上の絵は変わらず、傾けた時の奥（画面の上の端の帯）だけ建物なしになる。
 *  傾けた東京で建物つきのタイルが 46 枚・GPU に約 1 GB 載り、M1 で重かった（本人 2026-11-30「平面はそこそこ速くなっています」＝残りは傾けた時） */
export const BUILDINGS_RANGE = 5;   // 1.3 → 5（同上・遠くまで建物を見せる。重い機種では ?bldr= で下げる）。前の注： 1.0 → 1.3（Kenji 2026-12-05「その分見える円の範囲を少し広げましょう」＝z15〜16 は足形だけで軽くなった分）。前の注：   // 1.3 → 1.0（2026-11-30）：傾けた東京で 1 フレームの三角形の 66% が建物（412 万のうち 272 万）＝建物を描くタイルを 20 → 14 枚に。真上の絵は 1.0 まで変わらない（0.8 から隅が欠ける）

type Layer = Record<string, unknown> & { id: string; type: string };
const W = (...stops: [number, number][]): unknown[] => ["interpolate", ["linear"], ["zoom"], ...stops.flat()];
/** 細い道を出し始めるタイルの z（＝Norder + 3） */
/** 3D の電線が出そろう視点の z（エンジンの z）＝建物が立つ z ＋1（renderer の towerGrow：前半 0.5 z で鉄塔、後半 0.5 z で電線・Kenji 2026-12-26「電線は16.5~17ぐらいから」）。
 *  3D の径間に沿う 2D の線（air＝1）は、電線が現れる間（この 0.5 手前から）に薄くして、ここで消す＝送電線が途切れて見える z を作らない */
export const POWER_WIRE_Z = BUILDINGS_MINZOOM + 1;
export const MINOR_MINZOOM = 14;
/** 細い道の段（Norder 11）を選び始める視点の zoom（globe の equalTiles.orderMinZoom）：段は画面の広さや傾きで z12.9 前後から選ばれる＝視点の zoom で揃える（本人 2026-11-30「細かい道は Z=13.5〜14 ぐらいから」）。
 *  それまでは Norder 10（太い道・水・緑は同じ絵）＝取るタイルも 1/4 */
export const MINOR_ORDER = 11, MINOR_VIEW_ZOOM = 13.5;
/** 細い道を出し始める視点の z（2026-12-17・Kenji のカード「住宅街の道 z14・service z15・小道 z16」・値はここだけで変える）。
 *  タイルの段では Norder 12 のタイルだけが持つ（下の minzoom＝MINOR_MINZOOM で Norder 10 のタイルから外す）・視点の z がこれ未満の間は描く一覧から外す */
export const FINE_ROAD_VIEW_ZOOM = { minor: 14, service: 15, path: 16 };
const SERVICE_KINDS = ["service", "pedestrian"];
/** 傾きの浅い視点では細い道を早めに出す（2026-12-17 Kenji「チルトがない場合は少し細かい道を書いてもそんなに問題ない」・試し ?tlD=1）：
 *  傾き 0° で FINE_ROAD_VIEW_ZOOM より early 早く、upTo° までに今の値へ戻す（間は線形・0.5 刻みに丸める）。描き手が層ごとに読む（metadata "ortho:viewMinzoomTilt"） */
export const FINE_ROAD_TILT = { early: 1, upTo: 30 };
/** ズームで傾きの上限を決める（2026-12-17 Kenji「Apple Map は中間ズームで深いチルトを許していない」・試し ?tiltcap=1）：[z, 度] の間は線形・外は端の値 */
export const TILT_CAP_BY_ZOOM: [number, number][] = [[10, 45], [12, 60], [14, 75]];
export const tiltCapAt = (z: number): number => { const T = TILT_CAP_BY_ZOOM; if (z <= T[0][0]) return T[0][1]; for (let i = 1; i < T.length; i++) if (z <= T[i][0]) return T[i - 1][1] + (T[i][1] - T[i - 1][1]) * (z - T[i - 1][0]) / (T[i][0] - T[i - 1][0]); return T[T.length - 1][1]; };
const TILT_ROADS = typeof location !== "undefined" && /[?&]tlD=1/.test(location.search);
const fineMeta = (vz: number): Record<string, unknown> => ({ ...ZOOM_LIVE, "ortho:viewMinzoom": vz, ...(TILT_ROADS ? { "ortho:viewMinzoomTilt": [FINE_ROAD_TILT.early, FINE_ROAD_TILT.upTo] } : {}) });
const kindIs = (...k: string[]): unknown[] => k.length === 1 ? ["==", ["get", "kind"], k[0]] : ["in", ["get", "kind"], ["literal", k]];
const C = COLORS;
// 線幅を今の z で毎フレーム決める（ortho:origin＝ml の層だけ、描き手がズーム連続の式で焼いた線幅を上書きする＝paintzoom.ts）。印が無いと幅はタイルの段の z（Norder＋3）で焼いたまま＝z17 から先で太らない
// 遠くの道は描き手（core の線の VS）が奥行きで細くする（2026-12-12 Kenji「遠くの方がオレンジ色一色に！」・u_pzD／pzO.w）
const ZOOM_LIVE = { "ortho:origin": "ml" };
const LZ_FADE = { ...ZOOM_LIVE, "ortho:lzFade": true };
// 幹線の種別と出し始め（MapLibre の z＝束の ROAD のエンジンの z − 1）
const MAJOR_FADE: [string, string[], number][] = [["road-major-primary", ["primary"], 5], ["road-major-secondary", ["secondary"], 6], ["road-major-tertiary", ["tertiary", "primary_link"], 7], ["road-major-slink", ["secondary_link"], 8], ["road-major-tlink", ["tertiary_link"], 9]];
// トンネルの層：線の高さを坑口と坑口の間の直線にする（坑口の高さは束に焼いてある・core の tunnel.ts・Kenji 2026-12-12「トンネル内は直線で描く方がリアリティがあります」）
/** 川の線の層と出し始める z（タイルの段の z＝Norder＋3）。焼きの WATERWAY の段＋3 */
const WATERWAY_FROM: [string, string[], number][] = [["waterway", ["river"], 10], ["waterway-canal", ["canal"], 12], ["waterway-stream", ["stream"], 14]];
const TUNNEL_META = { ...ZOOM_LIVE, "ortho:tunnel": true };
const TUNNEL_DOTS = ["literal", [1, 1.6]];   // トンネルの点線（線の太さの倍数：線 1・間 1.6）
const TUNNEL = ["to-boolean", ["get", "is_tunnel"]], NOT_TUNNEL = ["!", ["to-boolean", ["get", "is_tunnel"]]];   // 束の中の真偽は true／1 のどちらでも
/** 海＝下地の色。EqualTiles は海を面で持たない（陸 earth の外が海） */
export const SEA = C.water;

/** エンジンへ基図として渡す style＝下地（海の色）だけ。地図の中身は equalTiles の流れが描く */
/** 下地（海の色）。bg＝下地の色の差し替え（計測用の ?bgdebug=＝基図が描かれていない所を目立つ色にして画素で数える・2026-12-15） */
export const backdropStyle = (bg: string = SEA): Record<string, unknown> => ({ version: 8, name: "UNMAP on EqualTiles (backdrop)", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": bg } }] });

/** 線に沿う名前（道・鉄道・川）。名前は焼きで Norder 9〜10（z12〜13）から持つ。
 *  text-writing-mode に vertical＝縦に近い線（南北の道）の和文は縦書きで上から下へ（横書きのままだと読む向きが上向き・下向きに混ざった・2026-12-02）。
 *  text-pitch-alignment viewport＝傾けても字は画面に立てる（地面に寝かせると、奥へ向かう線の字が線の向きに潰れて逆さ・鏡写しのように崩れた・2026-11-30） */
/** 地名の言語（2026-12-12 Kenji「lang=を見て、色々と対応できるようにしましょう」）。「頁の言語」＝?lang=（→ 端末の言語 → en）。
 *  束は name（土地の名前）・name:en・wikidata を持つ。頁の言語の名前は言語ごとの薄い表（wikidata → 名前・OSM の name:xx・地名の束の names/<lang>.json）を起動時に 1 つ読む。
 *  頁の言語の名前の決め方：表に名前 → それ／表が ""（土地の名前がその言語のまま）→ name／name の頭の字がその言語の文字 → name／name:en → name。
 *  en-local（既定・Kenji 2026-12-11「英語＋local」）＝頁の言語の名前の下に土地の名前を添える（同じなら 1 行）・線に沿う名前は 1 行（2 行にすると崩れる） */
export const NAME_LANGS = ["en-local", "local", "en"] as const;
export type NameLang = typeof NAME_LANGS[number];
export const NAME_LANG_LABEL: Record<NameLang, string> = { "en-local": "Your language + local", local: "Local", en: "Your language" };
export const isNameLang = (v: unknown): v is NameLang => (NAME_LANGS as readonly unknown[]).includes(v);
/** 言語ごとの文字（頭の 1 字の範囲・この中なら土地の名前をそのまま読める） */
const SCRIPT: Record<string, [string, string][]> = {
	ja: [["\u3040", "\u30ff"], ["\u3400", "\u9fff"]], zh: [["\u3400", "\u9fff"]], ko: [["\uac00", "\ud7af"], ["\u1100", "\u11ff"]],
	ru: [["\u0400", "\u04ff"]], uk: [["\u0400", "\u04ff"]], el: [["\u0370", "\u03ff"]], he: [["\u0590", "\u05ff"]],
	ar: [["\u0600", "\u06ff"]], fa: [["\u0600", "\u06ff"]], ur: [["\u0600", "\u06ff"]], th: [["\u0e00", "\u0e7f"]], hi: [["\u0900", "\u097f"]], bn: [["\u0980", "\u09ff"]],
};
const LATIN: [string, string][] = [["A", "Z"], ["a", "z"], ["\u00c0", "\u024f"], ["\u1e00", "\u1eff"]];
let LANG = "en", TABLE: Record<string, string> | null = null;
/** 頁の言語と、その言語の表（無ければ null＝OSM の name:xx が無い・en） */
export function setNameLang(lang: string, table: Record<string, string> | null): void { LANG = lang; TABLE = table; }
const EN = ["coalesce", ["get", "name:en"], ["get", "name"]];
function inScript(lang: string): unknown[] {
	const r = SCRIPT[lang] ?? LATIN, c = ["slice", ["coalesce", ["get", "name"], ""], 0, 1];   // let を使わない（線に沿う名前の読み手が let を読まない）
	return ["any", ...r.map(([a, b]) => ["all", [">=", c, a], ["<=", c, b]])];
}
/** 頁の言語の名前 */
function primary(): unknown[] {
	if (LANG === "en") return EN;
	const t = TABLE ? ["get", ["coalesce", ["get", "wikidata"], "-"], ["literal", TABLE]] : null;
	return ["let", "t", t ?? null, ["case",
		["all", ["!=", ["var", "t"], null], ["!=", ["var", "t"], ""]], ["var", "t"],
		["==", ["var", "t"], ""], ["get", "name"],
		inScript(LANG), ["get", "name"],
		EN]];
}
export const nameExpr = (lang: NameLang, line = false): unknown[] => {
	if (lang === "local") return ["get", "name"];
	const P = primary();
	if (line) return LANG === "en" ? EN : ["case", inScript(LANG), ["get", "name"], EN];   // 線（道・鉄道・川）は wikidata を持たない＝表を引かない
	if (lang === "en") return P;
	return ["let", "p", P, ["case", ["all", ["has", "name"], ["!=", ["var", "p"], ["get", "name"]]], ["concat", ["var", "p"], "\n", ["get", "name"]], ["var", "p"]]];
};
let NAMES: NameLang = "en-local";
// 線に沿う名前は本体の束（OSM）の層の写し「<層>@base」から＝日本も道の形は地理院・名前は OSM（2026-12-12 Kenji「日本も OSM ベースの地名・道路名・路線名に」）
function nameLayer(id: string, layer: string, minzoom: number, filter: unknown[], color: string, size = 12): Layer {
	return { id, type: "symbol", "source-layer": layer, minzoom, filter: ["all", filter, ["has", "name"]],
		layout: { "text-field": nameExpr(NAMES, true), "symbol-placement": "line", "text-writing-mode": ["horizontal", "vertical"], "text-size": size, "symbol-spacing": 300, "text-pitch-alignment": "viewport" },
		paint: { "text-color": color, "text-halo-color": C.halo, "text-halo-width": 1.4 } };
}

/** 点の名前（地名・駅）。名前の出る段は焼きが決める（市 Norder 5・町 7・村と区 9・駅 9…＝z8・10・12） */
/** 同じ名前の市町村の字を置かない間隔（画面 px）。地理院の注記は 1 つの市町村名を 10〜20 km おきに 2〜3 点持つ（甲府市・甲州市は 3 点）＝z12（1 px 約 19 m）で 1 画面に 2 つ出た */
export const PLACE_SPACING = 1200;
function placeLayer(id: string, kinds: string[], size: unknown, color: string, minzoom = 0, spacing = 0): Layer {
	return { id, type: "symbol", "source-layer": "places", ...(minzoom ? { minzoom } : {}), metadata: { "ortho:minzoomKey": "minzoom" },   // 地名ごとの出す z（地名の束が焼き込む・無い束では効かない）
		filter: ["all", kindIs(...kinds), ["has", "name"]],
		layout: { "text-field": nameExpr(NAMES), "text-size": size, "symbol-sort-key": ["-", 0, ["coalesce", ["get", "population"], 0]], ...(spacing ? { "symbol-spacing": spacing } : {}) },
		paint: { "text-color": color, "text-halo-color": C.halo, "text-halo-width": 1.4 } };
}

/** 地上の道の線の層のすぐ後に、立体の道の下の線（層 roads2d）の写しを置く＝ROAD_MESH_MINZOOM より引いた視点だけ同じ色・太さで描く */
const withCovered = (ls: Layer[]): Layer[] => ls.flatMap(L => L.type !== "line" || L["source-layer"] !== "roads" || L.id.endsWith("-tunnel") ? [L]
	: [L, { ...L, id: L.id + "-covered", "source-layer": "roads2d", metadata: { ...(L.metadata as Record<string, unknown>), "ortho:viewMaxzoom": ROAD_MESH_MINZOOM } }]);

export function equalTilesStyle(names: NameLang = "local"): { layers: Layer[]; schema: Record<string, unknown> } {
	NAMES = names;
	const layers: Layer[] = [
		{ id: "earth", type: "fill", "source-layer": "earth", paint: { "fill-color": C.earth } },
		{ id: "landuse-grass", type: "fill", "source-layer": "landuse", filter: kindIs("grass", "golf_course", "cemetery"), paint: { "fill-color": C.grass } },
		{ id: "landuse-forest", type: "fill", "source-layer": "landuse", filter: kindIs("forest"), paint: { "fill-color": C.forest } },
		{ id: "landuse-park", type: "fill", "source-layer": "landuse", filter: kindIs("park"), paint: { "fill-color": C.park } },
		// 川の線は湖の塗り（water）の下（2026-12-17 Kenji「湖の中にある川の中央線は消してもいい」）＝湖を貫く川の芯は湖の塗りに隠れる。
		// 川の線は種別ごとに、焼きが決めた段（bake-healpix-osm.mjs の WATERWAY：川 7・運河 9・小川と水路 11）＋3 の z から（2026-12-17 Kenji「この z では大きな川だけ」）。
		//   12/16 の焼き直しで、段飛ばしの束の始まりの段を「次の段へ繰り上げ」から「前の段へ繰り下げ」にした（湖を Norder 4 に入れるため）＝川が 1 段粗い Norder 6 にも入り、四国・中国を引いた z で細い川が網になった。
		//   minzoom はタイルの段の z（Norder＋3）で効く＝Norder 6（z9）のタイルからは落ち、川は Norder 8 のタイルから＝前の束と同じ見え方。焼き直しは要らない
		...WATERWAY_FROM.map(([id, kinds, mz]) => ({ id, type: "line" as const, "source-layer": "water", minzoom: mz, filter: ["all", ["==", ["geometry-type"], "LineString"], kindIs(...kinds)], paint: { "line-color": "#9dbbd0", "line-width": W([9, 0.5], [12, 1.0], [15, 1.8]) } })),
		{ id: "water", type: "fill", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": C.water }, ...(OVER_RASTER_WATER ? { metadata: { "ortho:over-raster": true } } : {}) },   // 水は段彩・陰影の上（湖が湖面の標高の色に染まらない・2026-12-17・?waterover=0 で前）
		// 建物の足形の塗りは置かない（2026-12-05）：塗りは地面の絵に焼き込まれ、z19〜20 で拡大すると壁の根元にギザギザの段が出た（Kenji のスクショ）。
		//   建物は下の schema（押し出し）だけで描く＝z15〜16 の足形も押し出しの屋根を平らにした物（BUILDINGS_HEIGHT_ZOOM）。地面の絵に建物を焼く手間も無くなる
		// 道（2026-12-12・Kenji「道のデータをもう少し綺麗に見えるよう、トンネルのデータを含めて」）：
		//   ①トンネル（is_tunnel）は地上の道の下に、薄く（縁なし）描く＝山を抜ける線が地上の道に見えない。
		//     点線にする（2026-12-18・Kenji「トンネル内は道を点線で描くつもり」＝前の「破線にはしない」を替えた）：模様は線の太さの倍数＝TUNNEL_DOTS
		//   ②幅は z15 で止めず z20 まで太らせる（寄った時に線が細い糸にならない）③幹線と高速には縁（少し濃い色・1 px 広い）を下に敷く
		{ id: "road-tunnel", type: "line", metadata: TUNNEL_META, "source-layer": "roads", minzoom: 12, filter: ["all", kindIs("highway", "major_road", "minor_road"), TUNNEL], paint: { "line-dasharray": TUNNEL_DOTS, "line-color": C.major, "line-opacity": 0.6, "line-width": W([12, 0.8], [15, 2.4], [17, 5], [18, 6.5], [20, 9]) } },
		{ id: "road-path", type: "line", metadata: fineMeta(FINE_ROAD_VIEW_ZOOM.path), "source-layer": "roads", minzoom: MINOR_MINZOOM, filter: ["all", kindIs("path"), NOT_TUNNEL], paint: { "line-color": C.path, "line-width": W([14, 0.5], [15, 0.9], [17, 1.6], [20, 4]) } },
		// 細い道（住宅地の道）は Norder 11 のタイル（＝z14 相当）から：焼きは Norder 10 から持つが、その段は平らな視点で z12.7・傾けると z11 台から選ばれ、市街が細い線で埋まった（本人 2026-11-30「z=12 あたりで細かい道路を出しすぎ」）
		{ id: "road-service", type: "line", metadata: fineMeta(FINE_ROAD_VIEW_ZOOM.service), "source-layer": "roads", minzoom: MINOR_MINZOOM, filter: ["all", kindIs("minor_road"), ["in", ["get", "kind_detail"], ["literal", SERVICE_KINDS]], NOT_TUNNEL], paint: { "line-color": C.minor, "line-width": W([12, 0.5], [14, 1.0], [15, 1.8], [17, 4], [18, 5], [20, 7]) } },
		{ id: "road-minor", type: "line", metadata: fineMeta(FINE_ROAD_VIEW_ZOOM.minor), "source-layer": "roads", minzoom: MINOR_MINZOOM, filter: ["all", kindIs("minor_road"), ["!", ["in", ["get", "kind_detail"], ["literal", SERVICE_KINDS]]], NOT_TUNNEL], paint: { "line-color": C.minor, "line-width": W([12, 0.5], [14, 1.0], [15, 1.8], [17, 4], [18, 5], [20, 7]) } },
		{ id: "rail-tunnel", type: "line", metadata: TUNNEL_META, "source-layer": "roads", minzoom: 12, filter: ["all", kindIs("rail"), TUNNEL], paint: { "line-dasharray": TUNNEL_DOTS, "line-color": C.rail, "line-opacity": 0.5, "line-width": W([12, 0.8], [15, 1.4], [17, 2.2], [20, 5]) } },
		{ id: "rail", type: "line", metadata: ZOOM_LIVE, "source-layer": "roads", filter: ["all", kindIs("rail"), NOT_TUNNEL], paint: { "line-color": C.rail, "line-width": W([8, 0.4], [12, 0.9], [15, 1.4], [17, 2.2], [20, 5]) } },
		{ id: "road-major-casing", type: "line", metadata: ZOOM_LIVE, "source-layer": "roads", minzoom: 13, filter: ["all", kindIs("major_road"), NOT_TUNNEL], paint: { "line-color": C.casing, "line-width": W([13, 2.8], [15, 4.6], [17, 9], [18, 10.5], [20, 13.5]) } },
		{ id: "road-highway-casing", type: "line", metadata: ZOOM_LIVE, "source-layer": "roads", minzoom: 11, filter: ["all", kindIs("highway"), NOT_TUNNEL], paint: { "line-color": C.casingHighway, "line-width": W([11, 2.6], [13, 3.8], [15, 5.6], [17, 11], [18, 13], [20, 17]) } },
		// 幹線を道の種別ごとに分けて、束が載せ始める z（bake-healpix-osm.mjs の ROAD・エンジンの z）の 1 つ手前から、その場所の z で薄く出す（2026-12-16 Kenji「段の差の見た目を小さく」）。
		//   minzoom は MapLibre の目盛り＝エンジンの z − 1。ortho:lzFade＝描き手がその場所の z で minzoom の手前 1 から出す（同じ太さ・色）
		...MAJOR_FADE.map(([id, kinds, mz]) => ({ id, type: "line", metadata: LZ_FADE, "source-layer": "roads", ...(mz ? { minzoom: mz } : {}), filter: ["all", kindIs("major_road"), ["in", ["get", "kind_detail"], ["literal", kinds]], NOT_TUNNEL], paint: { "line-color": C.major, "line-width": W([7, 0.4], [11, 1.0], [13, 1.8], [15, 3.2], [17, 7], [18, 8.5], [20, 11]) } }) as Layer),
		{ id: "road-major", type: "line", metadata: ZOOM_LIVE, "source-layer": "roads", filter: ["all", kindIs("major_road"), ["!", ["in", ["get", "kind_detail"], ["literal", MAJOR_FADE.flatMap(f => f[1])]]], NOT_TUNNEL], paint: { "line-color": C.major, "line-width": W([7, 0.4], [11, 1.0], [13, 1.8], [15, 3.2], [17, 7], [18, 8.5], [20, 11]) } },
		{ id: "road-highway", type: "line", metadata: ZOOM_LIVE, "source-layer": "roads", filter: ["all", kindIs("highway"), NOT_TUNNEL], paint: { "line-color": C.highway, "line-width": W([7, 0.7], [10, 1.4], [13, 2.6], [15, 4.2], [17, 9], [18, 11], [20, 14]) } },
		// 送電線・鉄塔と索道（日本だけの別の束 ?infra=・2026-12-25・Kenji「V2 にあったロープウェイ・リフト（地理院）と高圧線・鉄塔（OSM）」）：道の上・文字の下に細く。
		//   送電線（kind＝line）は z11 から・配電線（minor_line）は z13 から・鉄塔は z15 から小さな点。索道は鉄道より濃い細線（V2 は鉄道と同じ灰色）。束が無ければ描かれないだけ
		{ id: "power-minor", type: "line", metadata: ZOOM_LIVE, "source-layer": "power", minzoom: 13, filter: kindIs("minor_line"), paint: { "line-color": C.power, "line-opacity": 0.6, "line-width": W([13, 0.4], [16, 0.8], [20, 1.4]) } },
		//   鉄塔と電線の 3D（2026-12-25・束の kind＝tower の h・kind＝span・描き手は buildings.ts）：3D の径間に沿う線（air＝1）は、電線と入れ替わりに視点の z で消す（minzoom／maxzoom は作ったタイルの z で決まる＝
		//   Norder 12 のタイルを引いた z15〜17 で線が丸ごと抜けた・2026-12-26）。不透明度を zoom の式にする＝描き手が今の z（この style は globe が目盛りをずらさない＝paint の zoom はエンジンの z そのもの）で評価し、ortho:viewMaxzoom も効く。3D の鉄塔（h を持つ）の点は描かない
		...([["power-line", ["!=", ["coalesce", ["get", "air"], 0], 1], ZOOM_LIVE, 0.85],
			["power-line-air", ["==", ["coalesce", ["get", "air"], 0], 1], { ...ZOOM_LIVE, "ortho:viewMaxzoom": POWER_WIRE_Z }, W([POWER_WIRE_Z - 0.5, 0.85], [POWER_WIRE_Z, 0])]] as const).map(([id, f, metadata, opacity]) => ({ id, type: "line", metadata, "source-layer": "power", minzoom: 11, filter: ["all", kindIs("line"), f], paint: { "line-color": C.power, "line-opacity": opacity, "line-width": ["*", ["case", [">=", ["coalesce", ["get", "voltage"], 0], 275], 1.3, 1], W([11, 0.5], [14, 0.9], [17, 1.4], [20, 2.2])] } }) as Layer),
		{ id: "power-tower", type: "circle", metadata: ZOOM_LIVE, "source-layer": "power", minzoom: 15, filter: ["all", kindIs("tower"), ["!", ["has", "h"]]], paint: { "circle-color": C.power, "circle-radius": W([15, 1.6], [18, 3], [20, 4.5]), "circle-stroke-color": C.halo, "circle-stroke-width": 0.8 } },
		{ id: "aerialway", type: "line", metadata: ZOOM_LIVE, "source-layer": "aerialways", minzoom: 11, filter: kindIs("aerialway"), paint: { "line-color": C.aerialway, "line-width": W([11, 0.6], [14, 1.1], [17, 1.8], [20, 3]) } },
		nameLayer("waterway-name", "water@base", 13, ["==", ["geometry-type"], "LineString"], "#5f7f99"),
		nameLayer("rail-name", "roads@base", 14, kindIs("rail"), "#5d5a63", 11),
		nameLayer("road-name", "roads@base", 13, kindIs("highway", "major_road"), C.label),
		nameLayer("minor-name", "roads@base", 15, kindIs("minor_road"), "#5d5a63", 11),
		placeLayer("place-neighbourhood", ["quarter", "neighbourhood", "hamlet"], 11, "#5d5a63"),
		placeLayer("station-name", ["station"], 11, "#5d5a63", 13),
		placeLayer("place-village", ["village", "suburb"], W([12, 11], [15, 13]), "#4a4850", 0, PLACE_SPACING),
		placeLayer("place-town", ["town"], W([10, 12], [14, 15]), C.label, 0, PLACE_SPACING),
		placeLayer("place-city", ["city"], W([7, 13], [12, 17]), C.label, 0, PLACE_SPACING),
	];
	// 建物の押し出し（傾けた時に立つ）。焼いた建物は高さを持たない＝一律
	// 建物の高さ：タイルに height（m・OSM の height／階数 × 3 m）が在ればそれ・無い建物は 10 m。min_height＝浮いている部分の下端
	return { layers: withCovered(layers), schema: { buildings: { layer: "buildings", defaultHeight: 10, heightKey: "height", minHeightKey: "min_height", groundKey: "ground" } } };
}
