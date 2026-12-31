import { GeoPBFBase } from "../pbf-base.ts";
import { decodeZIP } from "../modules/decodeZIP.ts";
import type { Feature, Geometry } from "../../types/geopbf.js";
import type { DecodeRequest, DecodeResponse } from "../worker-msg.ts";
import { escXML, unescXML } from "../modules/xml.ts";

// KML / KMZ → GeoPBF。OGC KML 2.3（2.2 と Google の gx: 拡張を含む）を読む（2026-12・KML 2.3 対応）。
//   幾何は 2D（GeoPBF の頂点に Z も時刻も無い）＝GPX の ele/time と同じ流儀で、点ごとの値は地物の属性に「幾何と同じ形の配列」で残す：
//     ele           … 高さ（m・GPX/CZML の ele と同じ名前＝形式をまたいで高さが通る）。Point＝数・LineString/Track＝点数と同じ長さの配列・Polygon＝環ごとの配列・Multi*／GeometryCollection＝部品ごと。
//                     全点 0（または無し）なら付けない（地面に貼る普通の KML で属性を増やさない）
//     altitudeMode  … clampToGround（既定）以外の時だけ。2.3 の clampToSeaFloor / relativeToSeaFloor もそのまま
//     extrude       … <extrude>1 の時 true
//     time          … Track の <when>（点数と同じ長さ）・Placemark の <TimeStamp> は ISO 文字列 1 つ
//     begin / end   … <TimeSpan>
//     folder        … 入れ子の <Folder> の名前を "/" で繋いだ物
//   2.3 で kml の名前空間に入った物（旧 gx:）：Track / MultiTrack（→ LineString / MultiLineString＋time）、LatLonQuad（GroundOverlay の四隅）、
//   altitudeMode の海底系、Model の scale/orientation。接頭辞（kml: / gx:）は読む前に外す＝2.2 の gx:Track と 2.3 の Track を同じに読む。
//   Model は位置の Point（model＝.dae の href・heading/tilt/roll・scale）、GroundOverlay は範囲の Polygon（image＝画像の href）。
//   Tour・NetworkLinkControl・Update は地物でない（中の Placemark を地物にしない）ので読む前に外す。

/** zip の中身（File）か、生 .kml を 1 エントリの疑似 zip として包んだ物 */
interface KmlEntry { name: string; text(): Promise<string> }
type Entry = File | KmlEntry;

type Alt = number | null | Alt[];
/** 部品（1 つの幾何）＝座標・高さ（座標と同じ形）・時刻（Track の時だけ） */
interface Part { type: string; coordinates: unknown; alt: Alt; time?: unknown }

const TAG_RE: Record<string, RegExp> = Object.create(null);
/** 最初の <tag …>…</tag> の中身（生）。g 無し＝使い回せる */
const inner = (src: string, tag: string): string | null => {
	const m = (TAG_RE[tag] ??= new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`)).exec(src);
	return m ? m[1] : null;
};
const text = (src: string, tag: string): string | null => { const s = inner(src, tag); return s == null ? null : unescXML(s.trim()); };
const num = (s: string | null | undefined): number | null => { if (s == null || s.trim() === "") return null; const v = +s; return Number.isFinite(v) ? v : null; };
const all = (src: string, tag: string): string[] => [...src.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "g"))].map(m => m[1]);
// 属性の引用符は " と ' の両方（XML の規則）
const ATTR_RE: Record<string, RegExp> = Object.create(null);
const attr = (attrs: string, name: string): string | null => { const m = (ATTR_RE[name] ??= new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)).exec(attrs); return m ? unescXML(m[1] ?? m[2]) : null; };
const STRIP_RE: Record<string, RegExp> = Object.create(null);   // g 付きでも replace は lastIndex を 0 に戻す＝使い回せる
const strip = (src: string, tags: string[]): string => tags.reduce((s, t) => s.includes(`<${t}`) ? s.replace(STRIP_RE[t] ??= new RegExp(`<${t}\\b[\\s\\S]*?<\\/${t}>`, "g"), "") : s, src);

/** <coordinates>：組は空白区切り・組の中は "," 区切り（"lon, lat" のような , の後の空白も許す）。高さが無い組は null */
const parseCoords = (s: string): { xy: number[][]; z: (number | null)[] } => {
	const xy: number[][] = [], z: (number | null)[] = [];
	const t0 = s.trim();
	for (const t of (/\s,|,\s/.test(t0) ? t0.replace(/\s*,\s*/g, ",") : t0).split(/\s+/)) {
		if (!t) continue;
		const c = t.split(",").map(Number);
		if (c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
		xy.push([c[0], c[1]]); z.push(c.length > 2 && Number.isFinite(c[2]) ? c[2] : null);
	}
	return { xy, z };
};
const ring = (src: string | null) => { const c = src == null ? null : inner(src, "coordinates"); return c == null ? null : parseCoords(c); };

/** Track（2.3＝kml:Track・2.2＝gx:Track）：<when> と <coord>（"lon lat alt"・空白区切り）が対 */
const readTrack = (src: string): Part | null => {
	const whens = all(src, "when").map(s => unescXML(s.trim()) || null);
	const coords: number[][] = [], z: (number | null)[] = [], time: (string | null)[] = [];
	all(src, "coord").forEach((s, i) => {
		const c = s.trim().split(/[\s,]+/).map(Number);
		if (c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return;
		coords.push([c[0], c[1]]); z.push(c.length > 2 && Number.isFinite(c[2]) ? c[2] : null); time.push(whens[i] ?? null);
	});
	if (coords.length === 0) return null;
	if (coords.length === 1) return { type: "Point", coordinates: coords[0], alt: z[0], time: time[0] ?? undefined };   // 1 点だけの Track＝点
	return { type: "LineString", coordinates: coords, alt: z, time: time.some(t => t != null) ? time : undefined };
};

/** Model：<Location> の点＋模型の属性（href・向き・倍率） */
const readModel = (src: string, props: Record<string, unknown>): Part | null => {
	const loc = inner(src, "Location");
	const lon = num(loc && text(loc, "longitude")), lat = num(loc && text(loc, "latitude"));
	if (lon == null || lat == null) return null;
	const href = text(inner(src, "Link") ?? "", "href");
	if (href) props.model = href;
	const ori = inner(src, "Orientation");
	if (ori) for (const k of ["heading", "tilt", "roll"]) { const v = num(text(ori, k)); if (v) props[k] = v; }
	const sc = inner(src, "Scale");
	if (sc) { const s = ["x", "y", "z"].map(k => num(text(sc, k)) ?? 1); if (s.some(v => v !== 1)) props.scale = s; }
	return { type: "Point", coordinates: [lon, lat], alt: num(loc && text(loc, "altitude")) };
};

/** Placemark の中の幾何を全部 → 部品の列。MultiGeometry は入れ子でも平らにする（MultiTrack だけは 1 本の MultiLineString にまとめる） */
const readParts = (pm: string, props: Record<string, unknown>): Part[] => {
	const parts: Part[] = [];
	// MultiTrack を先に抜く（中の Track を単体の線にしない）
	const rest = pm.replace(/<MultiTrack\b[^>]*>([\s\S]*?)<\/MultiTrack>/g, (_, body: string) => {
		const ts = [...body.matchAll(/<Track\b[^>]*>([\s\S]*?)<\/Track>/g)].map(m => readTrack(m[1])).filter((t): t is Part => !!t);
		if (ts.length === 1) parts.push(ts[0]);
		else if (ts.length > 1) parts.push({
			type: "MultiLineString", coordinates: ts.map(t => t.coordinates), alt: ts.map(t => t.alt),
			time: ts.some(t => t.time) ? ts.map(t => t.time ?? (t.coordinates as unknown[]).map(() => null)) : undefined,
		});
		return "";
	});
	// 左から順に拾う＝Polygon の中の LinearRing・Track の中の Model は外側に食われて単体にならない
	for (const m of rest.matchAll(/<(Point|LineString|LinearRing|Polygon|Track|Model)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
		const [, type, body] = m;
		if (type === "Point") { const c = ring(body); if (c && c.xy.length) parts.push({ type: "Point", coordinates: c.xy[0], alt: c.z[0] }); }
		else if (type === "LineString" || type === "LinearRing") { const c = ring(body); if (c && c.xy.length) parts.push({ type: "LineString", coordinates: c.xy, alt: c.z }); }
		else if (type === "Polygon") {
			const outer = ring(inner(body, "outerBoundaryIs"));
			if (!outer || !outer.xy.length) continue;
			const holes = all(body, "innerBoundaryIs").map(ring).filter((r): r is NonNullable<typeof r> => !!r && r.xy.length > 0);
			parts.push({ type: "Polygon", coordinates: [outer.xy, ...holes.map(h => h.xy)], alt: [outer.z, ...holes.map(h => h.z)] });
		}
		else if (type === "Track") { const t = readTrack(body); if (t) parts.push(t); }
		else { const p = readModel(body, props); if (p) parts.push(p); }
	}
	return parts;
};

const hasZ = (a: Alt): boolean => Array.isArray(a) ? a.some(hasZ) : a != null && a !== 0;

/** 部品の列 → 1 つの幾何と、それと同じ形の高さ・時刻 */
const combine = (parts: Part[]): { geometry: Geometry | null; alt: Alt; time: unknown } => {
	if (parts.length === 0) return { geometry: null, alt: null, time: null };
	const timeOf = (p: Part): unknown => p.time ?? null;
	if (parts.length === 1) return { geometry: { type: parts[0].type, coordinates: parts[0].coordinates } as Geometry, alt: parts[0].alt, time: timeOf(parts[0]) };
	const anyTime = parts.some(p => timeOf(p) != null);
	const fill = (p: Part): unknown => timeOf(p) ?? (p.type === "LineString" ? (p.coordinates as unknown[]).map(() => null) : null);
	if (parts.every(p => p.type === parts[0].type) && parts[0].type !== "MultiLineString")
		return { geometry: { type: "Multi" + parts[0].type, coordinates: parts.map(p => p.coordinates) } as Geometry, alt: parts.map(p => p.alt), time: anyTime ? parts.map(fill) : null };
	return { geometry: { type: "GeometryCollection", geometries: parts.map(p => ({ type: p.type, coordinates: p.coordinates })) } as Geometry, alt: parts.map(p => p.alt), time: anyTime ? parts.map(fill) : null };
};

const GEO_START = /<(MultiGeometry|MultiTrack|Track|Model|Point|LineString|LinearRing|Polygon|Icon|LatLonBox|LatLonQuad)\b/;
const FEAT_TAG = /<(name|description|TimeStamp|TimeSpan)\b/;
/** 名前・説明・ExtendedData（Data / SchemaData の SimpleData と、Track の点ごとの SimpleArrayData）・時刻 */
const readProps = (pm: string, geo: string): { props: Record<string, unknown>; id?: string } => {
	const props: Record<string, unknown> = {};
	// 名前・説明・時刻は地物の直下のもの＝幾何・視点・ExtendedData の中の同名タグを拾わないよう、それらを外した頭の部分で読む
	//（geo＝視点・Region は外し済み）。KML の順では名前・説明・時刻は幾何より前＝普通は幾何の手前で切るだけ（座標を舐め直さない）。
	// 幾何の後ろにも名前・説明・時刻がある崩れた順の物だけ、幾何を外して読む
	const gi = geo.search(GEO_START);
	const head = gi < 0 ? geo : FEAT_TAG.test(geo.slice(gi)) ? strip(geo, ["MultiGeometry", "MultiTrack", "Track", "Model", "Point", "LineString", "LinearRing", "Polygon", "Link", "Icon"]) : geo.slice(0, gi);
	const nm = text(head, "name");
	const id = nm ?? undefined; // <name> becomes the feature id（往復対称）＋ properties.name にも複写（GeoPBF は id を持たない＝1.0.5・SDK ドッグフードで「名前が消える」）
	const ds = text(head, "description");
	if (ds != null) props.description = ds;
	const ed = inner(pm, "ExtendedData");
	if (ed) {
		for (const m of ed.matchAll(/<SimpleData\b([^>]*)>([\s\S]*?)<\/SimpleData>/g)) { const k = attr(m[1], "name"); if (k) props[k] = unescXML(m[2].trim()); }
		for (const m of ed.matchAll(/<Data\b([^>]*)>([\s\S]*?)<\/Data>/g)) { const k = attr(m[1], "name"), v = text(m[2], "value"); if (k && v != null) props[k] = v; }
		for (const m of ed.matchAll(/<SimpleArrayData\b([^>]*)>([\s\S]*?)<\/SimpleArrayData>/g)) {
			const k = attr(m[1], "name");
			if (k) { const vs = all(m[2], "value").map(s => unescXML(s.trim())); const ns = vs.map(v => num(v)); props[k] = ns.every(v => v != null) ? ns : vs; }
		}
	}
	if (id !== undefined && props.name === undefined) props.name = id;
	const ts = inner(head, "TimeStamp");
	if (ts) { const w = text(ts, "when"); if (w) props.time = w; }
	const sp = inner(head, "TimeSpan");
	if (sp) { const b = text(sp, "begin"), e = text(sp, "end"); if (b) props.begin = b; if (e) props.end = e; }
	return { props, id };
};

/** 高さ・高さの基準・押し出しを属性へ（幾何の中の最初の altitudeMode。既定の clampToGround は書かない） */
const putAlt = (geo: string, props: Record<string, unknown>, alt: Alt) => {
	if (hasZ(alt)) props.ele = alt;
	const mode = text(geo, "altitudeMode") ?? text(geo, "seaFloorAltitudeMode");
	if (mode && mode !== "clampToGround") props.altitudeMode = mode;
	if (/<extrude>\s*(1|true)\s*<\/extrude>/.test(geo)) props.extrude = true;
};
/** 幾何を探す範囲＝視点（LookAt/Camera の altitude・altitudeMode）・Region（LatLonAltBox の altitudeMode）を外した物。
 *  Style・ExtendedData は幾何のタグを持たないので外さない（大きな KML で 1 地物ごとに文字列を作り直さない） */
const VIEW_TAG = /<(Camera|LookAt|Region)\b/;
const geoPart = (src: string): string => VIEW_TAG.test(src) ? strip(src, ["Camera", "LookAt", "Region"]) : src;

// ── Style（2026-12）：共有の <Style id> と <StyleMap id>（normal の組）を styleUrl="#id" で引き、Placemark の中の <Style> で上書き ──
//   属性は GeoJSON の simplestyle（geojson.io・Mapbox・togeojson と同じ名前）：stroke / stroke-opacity / stroke-width / fill / fill-opacity / marker-color。
//   KML の色 aabbggrr → "#rrggbb"＋不透明度（線は 1 の時は書かない・塗りは常に）。<fill>0 → fill-opacity 0、<outline>0 → stroke-opacity 0。
//   IconStyle の href は KMZ の中の物なら iconName / iconData（encoder と対称）、外の URL なら icon。
//   geopbf の書き出しの既定スタイル（#geopbfDefault）は読まない＝往復で全地物に色が増えない
interface StyleRec { [k: string]: unknown }
interface Ctx { nameToRes: Record<string, Entry>; styles: Map<string, StyleRec> }
const kmlColor = (s: string | null): [string, number] | null => {
	const h = s?.trim().replace(/^#/, "");
	if (!h || !/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
	const v = h.length === 6 ? "ff" + h : h;   // 6 桁（α 無し）を書く道具もある
	return ["#" + v.slice(6, 8) + v.slice(4, 6) + v.slice(2, 4), Math.round(parseInt(v.slice(0, 2), 16) / 255 * 1000) / 1000];
};
// 塗りは不透明度を必ず書く（simplestyle の fill-opacity の既定は 0.6＝KML の不透明な塗りを書かないと薄く描かれる）。線の既定は 1＝1 の時は書かない
const putColor = (rec: StyleRec, key: string, c: [string, number] | null) => { if (c) { rec[key] = c[0]; if (c[1] < 1 || key === "fill") rec[key + "-opacity"] = c[1]; else delete rec[key + "-opacity"]; } };
const readStyle = (body: string): StyleRec => {
	const rec: StyleRec = {};
	const ls = inner(body, "LineStyle");
	if (ls) { putColor(rec, "stroke", kmlColor(text(ls, "color"))); const w = num(text(ls, "width")); if (w != null) rec["stroke-width"] = w; }
	const ps = inner(body, "PolyStyle");
	if (ps) {
		putColor(rec, "fill", kmlColor(text(ps, "color")));
		if (/^(0|false)$/.test(text(ps, "fill") ?? "")) rec["fill-opacity"] = 0;
		if (/^(0|false)$/.test(text(ps, "outline") ?? "")) rec["stroke-opacity"] = 0;
	}
	const is = inner(body, "IconStyle");
	if (is) { const c = kmlColor(text(is, "color")); if (c) rec["marker-color"] = c[0]; const h = text(inner(is, "Icon") ?? "", "href"); if (h) rec["\u0000href"] = h; }
	return rec;
};
/** 文書の共有スタイル：Style id → 中身、StyleMap id → normal の組の中身 */
const sharedStyles = (kml: string): Map<string, StyleRec> => {
	const styles = new Map<string, StyleRec>();
	if (!kml.includes("<Style")) return styles;
	for (const m of kml.matchAll(/<Style\b([^>]*)>([\s\S]*?)<\/Style>/g)) { const id = attr(m[1], "id"); if (id) styles.set(id, readStyle(m[2])); }
	for (const m of kml.matchAll(/<StyleMap\b([^>]*)>([\s\S]*?)<\/StyleMap>/g)) {
		const id = attr(m[1], "id");
		if (!id) continue;
		for (const pr of all(m[2], "Pair")) {
			if (text(pr, "key") !== "normal") continue;
			const url = text(pr, "styleUrl"), st = inner(pr, "Style");
			const rec = url?.startsWith("#") ? styles.get(url.slice(1)) : st != null ? readStyle(st) : null;
			if (rec) styles.set(id, rec);
		}
	}
	return styles;
};
const DEFAULT_STYLE = "geopbfDefault";   // encoder の既定スタイルの id

const placemark = (pm: string, ctx: Ctx): Feature | null => {
	const geo = geoPart(pm);
	const { props, id } = readProps(pm, geo);
	// 色：共有（styleUrl）→ 中の <Style> で上書き。StyleMap の中の Style・Pair を拾わないよう、Placemark 直下の物だけ見る
	const url = text(geo.replace(/<StyleMap\b[\s\S]*?<\/StyleMap>/g, ""), "styleUrl");
	const style: StyleRec = { ...(url?.startsWith("#") && url.slice(1) !== DEFAULT_STYLE ? ctx.styles.get(url.slice(1)) : null) };
	const own = inner(pm, "Style");
	if (own != null) Object.assign(style, readStyle(own));
	// アイコンは IconStyle の href だけ（旧＝最初の <href>＝Model の .dae も「アイコン」にしていた）
	const hr = style["\u0000href"] as string | undefined;
	delete style["\u0000href"];
	for (const k in style) if (props[k] === undefined) props[k] = style[k];
	if (hr) {
		const res = ctx.nameToRes[hr];
		if (res) {
			// Restore iconName + iconData as the encoder expects (round-trip symmetric).
			props.iconName = hr.replace(/^files\//, '');
			props.iconData = res;
		} else if (props.icon === undefined) props.icon = hr;
	}
	const { geometry, alt, time } = combine(readParts(geo, props));
	if (!geometry) return null;
	putAlt(geo, props, alt);
	if (time != null) props.time = time;
	return { type: "Feature", id, geometry, properties: props };
};

/** GroundOverlay：LatLonBox（rotation 込み）か LatLonQuad（2.3・四隅）の範囲を Polygon に。画像は image（href）。
 *  環は「左上から時計回り」（geopbf/edit/imagequad の四隅の約束）。画像が KMZ の中にあれば @image（Blob）＝globe が四隅で貼る */
const groundOverlay = (go: string, ctx: Ctx): Feature | null => {
	const geo = strip(geoPart(go), ["StyleMap", "Style"]);   // 画像の <Icon> は Style の IconStyle の物でなく GroundOverlay 直下の物
	const { props, id } = readProps(go, geo);
	go = geo;
	let ringXY: number[][] | null = null;
	const quad = inner(go, "LatLonQuad");
	// LatLonQuad＝左下・右下・右上・左上（反時計回り）→ 左上・右上・右下・左下
	if (quad) { const c = ring(quad); if (c && c.xy.length >= 4) ringXY = [c.xy[3], c.xy[2], c.xy[1], c.xy[0]]; }
	const box = !ringXY && inner(go, "LatLonBox");
	if (box) {
		const n = num(text(box, "north")), s = num(text(box, "south")), e = num(text(box, "east")), w = num(text(box, "west"));
		if (n != null && s != null && e != null && w != null) {
			const r = (num(text(box, "rotation")) ?? 0) * Math.PI / 180, cx = (e + w) / 2, cy = (n + s) / 2;
			// rotation＝中心まわりに反時計回り（KML の定義）
			ringXY = [[w, n], [e, n], [e, s], [w, s]].map(([x, y]) => r ? [cx + (x - cx) * Math.cos(r) - (y - cy) * Math.sin(r), cy + (x - cx) * Math.sin(r) + (y - cy) * Math.cos(r)] : [x, y]);
		}
	}
	if (!ringXY) return null;
	const href = text(inner(go, "Icon") ?? "", "href");
	if (href) {
		props.image = href;
		const res = ctx.nameToRes[href];
		if (res && typeof Blob !== "undefined" && res instanceof Blob) props["@image"] = res;
	}
	const c = kmlColor(text(go.replace(/<LatLon(Box|Quad)\b[\s\S]*?<\/LatLon\1>/g, ""), "color"));
	if (c && c[1] < 1) props["@opacity"] = c[1];
	const dor = num(text(go, "drawOrder"));
	if (dor) props.drawOrder = dor;
	const al = num(text(go, "altitude"));
	if (al) props.ele = al;
	const mode = text(go, "altitudeMode") ?? text(go, "seaFloorAltitudeMode");
	if (mode && mode !== "clampToGround") props.altitudeMode = mode;
	return { type: "Feature", id, geometry: { type: "Polygon", coordinates: [[...ringXY, ringXY[0]]] } as Geometry, properties: props };
};

// XML のコメントを外し、CDATA を逃がし記号の字に直す（説明文の HTML に </description> や <Placemark> と書いてあっても、札と取り違えない）。
// 閉じていない "<!--" は文書の終わりまでコメント（XML の規則）＝残りを捨てる（"<!--" を 1 つも残さない）
const plainXML = (src: string): string => {   // indexOf で一回なめるだけ（正規表現の後戻りで "<!--" の繰り返しが二乗にならない）
	let out = "", at = 0;
	for (let i = src.indexOf("<!"); i >= 0; i = src.indexOf("<!", i)) {
		const note = src.startsWith("<!--", i), raw = !note && src.startsWith("<![CDATA[", i);
		if (!note && !raw) { i += 2; continue; }
		out += src.slice(at, i);
		const from = i + (note ? 4 : 9), e = src.indexOf(note ? "-->" : "]]>", from);
		if (raw) out += escXML(src.slice(from, e < 0 ? undefined : e));
		if (e < 0) return out;
		i = at = e + 3;
	}
	return out + src.slice(at);
};
/** KML の名前空間（OGC・旧 Google Earth・gx）に結んだ接頭辞。慣わしの kml: と gx: は、宣言が無くても KML と読む */
const kmlPrefixes = (src: string): string[] => {
	const out = new Set(["kml", "gx"]);
	for (const m of src.matchAll(/\sxmlns:([\w.-]+)\s*=\s*["']https?:\/\/(?:www\.opengis\.net|earth\.google\.com|www\.google\.com)\/kml\//g)) out.add(m[1]);
	return [...out].map(p => p.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&"));
};
/** 1 本の KML 文書 → 地物。Folder の入れ子を追いながら Placemark / GroundOverlay を順に読む */
export const kmlToFeatures = (src: string, nameToRes: Record<string, Entry> = {}): Feature[] => {
	// コメントと CDATA を片付け、KML の接頭辞を外す（2.3 の既定名前空間・接頭辞付きの書き方・2.2 の gx: 拡張を同じ名前で読む）
	let kml = src.includes("<!") ? plainXML(src) : src;
	const pre = kmlPrefixes(kml).join("|");
	if (new RegExp(`</?(?:${pre}):`).test(kml)) kml = kml.replace(new RegExp(`<(/?)(?:${pre}):`, "g"), "<$1");
	kml = kml.replace(/<(coord|when)\s*\/>/g, "<$1></$1>");   // 位置の抜けた時刻（<coord/>）も、時刻と対のまま数える
	kml = strip(kml, ["Tour", "NetworkLinkControl", "Update"]);
	const ctx: Ctx = { nameToRes, styles: sharedStyles(kml) };
	const features: Feature[] = [];
	const folders: (string | null)[] = [];
	const TOK = /<(\/?)(Folder|Placemark|GroundOverlay)\b[^>]*?(\/?)>/g;
	let m: RegExpExecArray | null;
	while ((m = TOK.exec(kml)) !== null) {
		const [tag, close, name, selfClose] = m;
		if (selfClose) continue;
		if (name === "Folder") {
			if (close) { folders.pop(); continue; }
			// Folder の名前＝次の子要素（地物・Folder）より前の <name>
			const after = kml.slice(TOK.lastIndex);
			const cut = after.search(/<(Folder|Document|Placemark|GroundOverlay|PhotoOverlay|ScreenOverlay|NetworkLink)\b/);
			folders.push(text(cut < 0 ? after : after.slice(0, cut), "name"));
			continue;
		}
		if (close) continue;
		const end = kml.indexOf(`</${name}>`, TOK.lastIndex);
		if (end < 0) break;
		const body = tag + kml.slice(TOK.lastIndex, end);
		TOK.lastIndex = end + name.length + 3;
		const f = name === "Placemark" ? placemark(body, ctx) : groundOverlay(body, ctx);
		if (!f) continue;
		const path = folders.filter((s): s is string => !!s);
		if (path.length && f.properties && (f.properties as Record<string, unknown>).folder === undefined) (f.properties as Record<string, unknown>).folder = path.join("/");
		features.push(f);
	}
	return features;
};

onmessage = async (e: MessageEvent<DecodeRequest>) => {
	const { file, name, precision } = e.data;
	// 生 .kml（zip でない）もここで読む＝1 エントリの疑似 zip として扱う（1.0.5〜。旧＝.kmz のみで .kml は「illegal file」）
	const isKml = /\.kml$/i.test(file.name || "");
	let entries: Entry[] | null = null;
	try { entries = isKml ? [{ name: file.name, text: () => file.text() }] : await decodeZIP(file); } catch (err) { console.error("[kmz] unzip failed:", (err as Error)?.message || err); }
	if (!entries) { postMessage(null); return; }   // 旧＝無応答で geopbf() が永久に解決しなかった
	const isKmlName = (n: string) => /\.kml$/i.test(n);
	const nameToRes: Record<string, Entry> = {};
	entries.forEach(f => {
		if (!isKmlName(f.name)) nameToRes[f.name] = f;
	});
	const kmlEntries = entries.filter(t => isKmlName(t.name));
	const allFeatures: Feature[] = [];
	for (const entry of kmlEntries) {
		const text = await entry.text();
		allFeatures.push(...kmlToFeatures(text, nameToRes));
	}
	const [keys, bufs] = await GeoPBFBase.makeKeys(allFeatures.map(f => f.properties));
	const pbf = new GeoPBFBase({ name: name || file.name.replace(/\.km[lz]$/i, ""), precision });
	pbf.setHead(keys, bufs);
	pbf.setBody(() => allFeatures.forEach(f => pbf.setFeature(f)));
	pbf.close();
	const res = pbf.arrayBuffer;
	const msg: DecodeResponse = { type: "kmzdec", data: res };
	postMessage(msg, [res]);
};
