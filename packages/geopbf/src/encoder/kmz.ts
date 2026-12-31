import { GeoPBFBase } from "../pbf-base.ts";
import { encodeZIP } from "../modules/encodeZIP.ts";
import type { EncodeRequest } from "../worker-msg.ts";

import { escXML } from "../modules/xml.ts";

// Convert a web color (#RRGGBB) or [r,g,b] array to KML format (aabbggrr).
const toKMLColor = (c: string | number[], opacity = 1): string => {
	const a = Math.round(opacity * 255).toString(16).padStart(2, '0');
	if (Array.isArray(c)) {
		return a + c[2].toString(16).padStart(2, '0') + c[1].toString(16).padStart(2, '0') + c[0].toString(16).padStart(2, '0');
	}
	const hex = c.replace('#', '');
	const r = hex.substring(0, 2), g = hex.substring(2, 4), b = hex.substring(4, 6);
	return a + b + g + r;
};

// 高さ・時刻（2026-12・KML 2.3 対応＝decoder と対称）：属性 ele（GPX・CZML と同じ名前・幾何と同じ形の配列・Point は数）があれば座標に Z を書き、
// altitudeMode／extrude を幾何に書く。time が点数と同じ長さの文字列配列の線は gx:Track（MultiLineString は gx:MultiTrack）で、
// time が文字列なら TimeStamp、begin/end は TimeSpan。書き出しの既定は Google Earth が開ける 2.2（＋gx:）＝2.3 の読み手も 2.2 を読む。
// opts.version "2.3"（2026-12・本人裁定）＝OGC KML 2.3 で書く：gx: を使わず Track / MultiTrack / coord も kml の名前空間・海底系の高さは seaFloorAltitudeMode。
//   名前空間の URI は 2.3 でも http://www.opengis.net/kml/2.2 のまま（ogckml23.xsd の targetNamespace）で、版は kml 要素の version="2.3.0" が示す（OGC 12-007r2 7.1.5）。
// 使った属性は ExtendedData に重ねて書かない（読み戻しで同じ名前の属性に戻る）。
const MODES = new Set(["absolute", "relativeToGround", "clampToGround"]), GX_MODES = new Set(["clampToSeaFloor", "relativeToSeaFloor"]);
const at = (a: unknown, i: number): unknown => Array.isArray(a) ? a[i] : null;
const isTimes = (t: unknown, n: number): t is string[] => Array.isArray(t) && t.length === n && n > 0 && t.every(v => typeof v === "string" && v !== "");

// simplestyle → KML の Style の中身（IconStyle / LineStyle / PolyStyle）。色は #rrggbb（#rgb も）だけ読む
const HEX = (v: unknown): string | null => { if (typeof v !== "string") return null; const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(v.trim()); if (!m) return null; const h = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1]; return "#" + h.toLowerCase(); };
const op = (v: unknown): number => { const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? +v : NaN; return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1; };
function simpleStyleKML(p: Record<string, unknown>): { kml: string; used: string[] } | null {
	const used: string[] = [];
	let line = "", poly = "", icon = "";
	const sc = HEX(p.stroke), fc = HEX(p.fill), mc = HEX(p["marker-color"]);
	const sw = typeof p["stroke-width"] === "number" ? p["stroke-width"] : NaN;
	if (sc || Number.isFinite(sw) || p["stroke-opacity"] === 0) {
		if (sc) { line += `<color>${toKMLColor(sc, op(p["stroke-opacity"]))}</color>`; used.push("stroke", "stroke-opacity"); }
		if (Number.isFinite(sw)) { line += `<width>${sw}</width>`; used.push("stroke-width"); }
	}
	if (fc || p["fill-opacity"] === 0 || p["stroke-opacity"] === 0) {
		if (fc) { poly += `<color>${toKMLColor(fc, op(p["fill-opacity"]))}</color>`; used.push("fill", "fill-opacity"); }
		if (p["fill-opacity"] === 0) { poly += `<fill>0</fill>`; used.push("fill-opacity"); }
		if (p["stroke-opacity"] === 0) { poly += `<outline>0</outline>`; used.push("stroke-opacity"); }
	}
	const href = typeof p.icon === "string" && p.icon && !p.iconData ? p.icon : "";   // 外の URL のアイコン（KMZ に入れた物は iconData の道）
	if (mc || href) {
		icon = `<IconStyle>${mc ? `<color>${toKMLColor(mc)}</color>` : ""}${href ? `<Icon><href>${escXML(href)}</href></Icon>` : ""}</IconStyle>`;
		if (mc) used.push("marker-color"); if (href) used.push("icon");
	}
	if (!line && !poly && !icon) return null;
	return { kml: icon + (line ? `<LineStyle>${line}</LineStyle>` : "") + (poly ? `<PolyStyle>${poly}</PolyStyle>` : ""), used };   // 2.2 の XSD は Icon → Line → Poly の順
}

/** 幾何の形（coordinates の深さは type ごと・GeometryCollection は geometries） */
interface KmlGeometry { type: string; coordinates?: unknown; geometries?: KmlGeometry[] }
type XY = number[];

onmessage = async (e: MessageEvent<EncodeRequest>) => {
	const { buf, name, opts } = e.data, kmz = opts && opts.kmz !== undefined ? opts.kmz : true;
	const v23 = String(opts?.version ?? "2.2") === "2.3";
	const gx = v23 ? "" : "gx:";   // 2.3＝Track・MultiTrack・coord は kml の名前空間（接頭辞なし）
	try {
		const pbf = await new GeoPBFBase().name(name).set(buf);
		const embeddedFiles: File[] = [];
		// 逐次書き出し（gpx/geojson と同じ TransformStream 流儀）＝全文を 1 本の JS 文字列（UTF-16・2 倍）で抱えない
		const enc = new TextEncoder();
		const { readable, writable } = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
		const writer = writable.getWriter();
		const bPromise = new Response(readable).blob();
		(async () => {
			let kml = `<?xml version="1.0" encoding="UTF-8"?>\n` + (v23 ? `<kml xmlns="http://www.opengis.net/kml/2.2" version="2.3.0">` : `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">`) + `\n<Document>\n`;

			// Shared style definition (batching styles saves memory). id＝geopbfDefault（decoder はこれを地物の色として読まない＝往復で色が増えない）
			kml += `  <Style id="geopbfDefault">\n    <LineStyle><color>ff0000ff</color><width>2</width></LineStyle>\n    <PolyStyle><color>400000ff</color></PolyStyle>\n  </Style>\n`;
			await writer.write(enc.encode(kml));

			// Coordinates in KML are longitude,latitude,altitude.
			const zOf = (z: unknown): number => typeof z === "number" && Number.isFinite(z) ? z : 0;
			const pos = (pt: XY, z?: unknown): string => `${pt[0]},${pt[1]},${zOf(z)}`;
			const posList = (r: XY[], zs?: unknown): string => r.map((p, i) => pos(p, at(zs, i))).join(" ");
			/** 幾何ごとの頭（extrude・altitudeMode）＝KML の順（extrude → tessellate → altitudeMode → 座標） */
			interface Ctx { head: string; mode: string; used: { time: boolean } }
			const track = (c: XY[], zs: unknown, ts: string[], ind: string, x: Ctx): string => {
				x.used.time = true;
				return `${ind}<${gx}Track>${x.mode}${ts.map(t => `<when>${escXML(t)}</when>`).join("")}${c.map((p, i) => `<${gx}coord>${p[0]} ${p[1]} ${zOf(at(zs, i))}</${gx}coord>`).join("")}</${gx}Track>\n`;
			};
			// 幾何（2026-09-25・B9）：Multi 系と GeometryCollection は KML の MultiGeometry で（旧＝幾何なしの Placemark になった）
			const polyKML = (c: XY[][], zs: unknown, ind: string, x: Ctx): string => `${ind}<Polygon>${x.head}\n` + c.map((r, j) => {
				const t = j === 0 ? "outerBoundaryIs" : "innerBoundaryIs";
				return `${ind}  <${t}><LinearRing><coordinates>${posList(r, at(zs, j))}</coordinates></LinearRing></${t}>\n`;
			}).join("") + `${ind}</Polygon>\n`;
			const geomKML = (g: KmlGeometry | null | undefined, ind: string, zs: unknown, ts: unknown, x: Ctx): string => {
				if (!g) return "";
				const { type, coordinates: c } = g;
				if (type === "Point") return `${ind}<Point>${x.head}<coordinates>${pos(c as XY, zs)}</coordinates></Point>\n`;
				if (type === "LineString") return isTimes(ts, (c as XY[]).length) ? track(c as XY[], zs, ts, ind, x)
					: `${ind}<LineString>${x.head}<coordinates>${posList(c as XY[], zs)}</coordinates></LineString>\n`;
				if (type === "Polygon") return polyKML(c as XY[][], zs, ind, x);
				// 全部の線に時刻がある MultiLineString＝gx:MultiTrack
				if (type === "MultiLineString" && (c as XY[][]).every((l, i) => isTimes(at(ts, i), l.length)))
					return `${ind}<${gx}MultiTrack>${x.mode}\n${(c as XY[][]).map((l, i) => track(l, at(zs, i), at(ts, i) as string[], ind + "  ", x)).join("")}${ind}</${gx}MultiTrack>\n`;
				const parts: KmlGeometry[] | null | undefined = type === "MultiPoint" ? (c as XY[]).map(p => ({ type: "Point", coordinates: p }))
					: type === "MultiLineString" ? (c as XY[][]).map(l => ({ type: "LineString", coordinates: l }))
					: type === "MultiPolygon" ? (c as XY[][][]).map(pg => ({ type: "Polygon", coordinates: pg }))
					: type === "GeometryCollection" ? g.geometries : null;
				return parts ? `${ind}<MultiGeometry>\n${parts.map((m, i) => geomKML(m, ind + "  ", at(zs, i), at(ts, i), x)).join("")}${ind}</MultiGeometry>\n` : "";
			};
			for (let i = 0, len = pbf.length; i < len; i++) {
				const f = pbf.getFeature(i);
				const props = f.properties as Record<string, unknown>;
				const { color, fillOpacity, iconData, iconName } = props as { color?: string | number[]; fillOpacity?: number; iconData?: BlobPart; iconName?: string };

				kml = `  <Placemark>\n    <name>${escXML(f.id ?? i)}</name>\n`;
				// 時刻（TimeStamp / TimeSpan）＝Feature の順で name の後・style の前
				const used = new Set<string>(["iconData", "iconName"]);
				if (typeof props.time === "string" && props.time) { kml += `    <TimeStamp><when>${escXML(props.time)}</when></TimeStamp>\n`; used.add("time"); }
				const b = typeof props.begin === "string" ? props.begin : "", en = typeof props.end === "string" ? props.end : "";
				if (b || en) { kml += `    <TimeSpan>${b ? `<begin>${escXML(b)}</begin>` : ""}${en ? `<end>${escXML(en)}</end>` : ""}</TimeSpan>\n`; if (b) used.add("begin"); if (en) used.add("end"); }
				const am = typeof props.altitudeMode === "string" ? props.altitudeMode : "";
				const mode = MODES.has(am) ? `<altitudeMode>${am}</altitudeMode>` : GX_MODES.has(am) ? (v23 ? `<seaFloorAltitudeMode>${am}</seaFloorAltitudeMode>` : `<gx:altitudeMode>${am}</gx:altitudeMode>`) : "";
				if (mode) used.add("altitudeMode");
				const ext = props.extrude === true || props.extrude === 1 || props.extrude === "true";
				if (ext) used.add("extrude");
				const x: Ctx = { head: (ext ? "<extrude>1</extrude>" : "") + mode, mode, used: { time: false } };
				const alt = props.ele;
				if (typeof alt === "number" || Array.isArray(alt)) used.add("ele");
				const geomText = geomKML(f.geometry as KmlGeometry | null, "    ", alt, props.time, x);
				if (x.used.time) used.add("time");

				// 色：simplestyle（stroke / fill …＝decoder が KML の Style から作る名前）があればそれ、無ければ旧来の color、どちらも無ければ既定
				const ss = simpleStyleKML(props);
				if (ss) {
					kml += `    <Style>${ss.kml}</Style>\n`;
					ss.used.forEach(k => used.add(k));
				} else if (color) {
					const kmlColor = toKMLColor(color, fillOpacity || 1);
					kml += `    <Style><LineStyle><color>${kmlColor}</color></LineStyle><PolyStyle><color>${kmlColor}</color></PolyStyle></Style>\n`;
				} else {
					kml += `    <styleUrl>#geopbfDefault</styleUrl>\n`;
				}

				if (iconData && iconName) {
					const iconPath = `files/${iconName}`;
					kml += `    <Style><IconStyle><Icon><href>${escXML(iconPath)}</href></Icon></IconStyle></Style>\n`;
					// Retain Blob/ArrayBuffer icon data so it can be bundled into the ZIP later.
					embeddedFiles.push(new File([iconData], iconPath));
				}

				kml += `    <ExtendedData>\n`;
				for (const [k, v] of Object.entries(props)) {
					if (used.has(k)) continue;
					// Date は ISO 8601・入れ子（object/配列）は JSON 文字列（旧＝落ちた・2026-09-25・B9）。バイナリは書かない
					const text = v == null || (typeof Blob !== "undefined" && v instanceof Blob) || ArrayBuffer.isView(v) ? null
						: v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
					if (text !== null) kml += `      <Data name="${escXML(k)}"><value>${escXML(text)}</value></Data>\n`;
				}
				kml += `    </ExtendedData>\n`;

				kml += geomText;
				kml += `  </Placemark>\n`;
				await writer.write(enc.encode(kml));
			}
			await writer.write(enc.encode(`</Document>\n</kml>`));
			await writer.close();
		})().catch(err => writer.abort(err));

		const kmlFile = new File([await bPromise], `doc.kml`, { type: "application/vnd.google-earth.kml+xml" });

		if (kmz) {
			// Package as KMZ: bundle doc.kml together with any files/ entries.
			const zip = await encodeZIP([kmlFile, ...embeddedFiles], `${name}.kmz`);
			postMessage(zip);
		} else {
			postMessage(kmlFile);
		}
	} catch (err) { postMessage(null); }
};
