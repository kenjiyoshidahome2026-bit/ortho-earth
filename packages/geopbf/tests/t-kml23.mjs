// t-kml23: OGC KML 2.3 の読み込み（Track / MultiTrack・LatLonQuad・海底系の altitudeMode・Model・接頭辞・Folder・時刻）と、
// 高さ・時刻の書き出し→読み戻し（gx:Track / gx:MultiTrack・Z 付き座標・TimeStamp / TimeSpan）が対称なこと（2026-12）。
globalThis.ImageData ??= class ImageData { };
import { GeoPBF } from "../src/pbf.ts";
import { fileURLToPath } from "node:url";
let fails = 0;
const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const S = fileURLToPath(new URL("../src", import.meta.url));
let seq = 0;
async function runWorker(path, data) {
	globalThis.onmessage = null;
	const got = new Promise(r => { globalThis.postMessage = m => r(m); });
	const log = console.log; console.log = () => {};
	try { await import(path + "?v=" + (++seq)); globalThis.onmessage({ data }); return await Promise.race([got, new Promise(r => setTimeout(() => r("TIMEOUT"), 8000))]); }
	finally { console.log = log; }
}
const decode = async (text, file = "t.kml") => {
	const back = await runWorker(`${S}/decoder/kmz.ts`, { file: new File([text], file), name: "t", precision: 6 });
	return back && back.data ? (await new GeoPBF().set(back.data)).geojson.features : [];
};
const J = JSON.stringify;
// 環の頂点の集合（GeoPBF は環の向きを揃える＝順は問わない）
const ringSet = r => J((r || []).slice(0, -1).map(p => p.join(",")).sort());

// ---- 読み込み：2.3 の名前空間・kml: 接頭辞・2.2 の gx: ----
const kml23 = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.3" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>doc</name>
<!-- <Placemark><name>comment</name><Point><coordinates>9,9</coordinates></Point></Placemark> -->
<Folder><name>旅</name><Folder><name>1日目</name>
 <Placemark><name>trk</name>
  <LookAt><longitude>0</longitude><latitude>0</latitude><altitude>900</altitude><altitudeMode>absolute</altitudeMode></LookAt>
  <Track><altitudeMode>absolute</altitudeMode>
   <when>2020-01-01T00:00:00Z</when><when>2020-01-01T00:00:10Z</when><when>2020-01-01T00:00:20Z</when>
   <coord>139.7 35.6 10</coord><coord>139.71 35.61 12</coord><coord>139.72 35.62 15</coord>
   <ExtendedData><SchemaData schemaUrl="#s"><SimpleArrayData name="hr"><value>90</value><value>95</value><value>99</value></SimpleArrayData></SchemaData></ExtendedData>
  </Track></Placemark>
</Folder></Folder>
<kml:Placemark><kml:name>p3d</kml:name><TimeSpan><begin>2020-01-01</begin><end>2021-01-01</end></TimeSpan>
 <Point><extrude>1</extrude><altitudeMode>relativeToSeaFloor</altitudeMode><coordinates>1,2,30</coordinates></Point></kml:Placemark>
<Placemark><name>mt</name><gx:MultiTrack><gx:Track><gx:coord>1 1 0</gx:coord><gx:coord>2 2 0</gx:coord></gx:Track><gx:Track><gx:coord>3 3 5</gx:coord><gx:coord>4 4 5</gx:coord></gx:Track></gx:MultiTrack></Placemark>
<Placemark><name>model</name><Model><altitudeMode>relativeToGround</altitudeMode><Location><longitude>139</longitude><latitude>35</latitude><altitude>3</altitude></Location>
 <Orientation><heading>45</heading><tilt>0</tilt><roll>0</roll></Orientation><Scale><x>2</x><y>2</y><z>2</z></Scale><Link><href>models/a.dae</href></Link></Model></Placemark>
<Placemark><name>ring</name><LinearRing><coordinates>0,0 1,0 1,1 0,0</coordinates></LinearRing></Placemark>
<Placemark><name>flat</name><TimeStamp><when>2024-05-01</when></TimeStamp><LineString><coordinates>0, 0, 0
 1, 1, 0</coordinates></LineString></Placemark>
<GroundOverlay><name>quad</name><Icon><href>img.png</href></Icon><LatLonQuad><coordinates>0,0 1,0 1.2,1 -0.2,1</coordinates></LatLonQuad></GroundOverlay>
<GroundOverlay><name>box</name><Icon><href>b.png</href></Icon><LatLonBox><north>1</north><south>0</south><east>2</east><west>0</west></LatLonBox></GroundOverlay>
<Placemark><name>multi
line</name><description><![CDATA[<b>A&amp;B</b>]]></description><ExtendedData><Data name='k'><displayName>K</displayName><value>v</value></Data></ExtendedData>
 <Point><coordinates>5,5</coordinates></Point></Placemark>
<gx:Tour><gx:Playlist><gx:AnimatedUpdate><Update><Create><Folder><Placemark><name>ghost</name><Point><coordinates>9,9</coordinates></Point></Placemark></Folder></Create></Update></gx:AnimatedUpdate></gx:Playlist></gx:Tour>
</Document></kml>`;
const fs = await decode(kml23);
const by = new Map(fs.map(f => [f.properties.name, f]));
ok(fs.length === 9, `地物の数（${fs.length}/9・コメントと Tour の中は数えない）`);
ok(!by.has("ghost") && !by.has("comment"), "Tour の Update・コメントの中の Placemark は地物にしない");
const trk = by.get("trk");
ok(trk?.geometry.type === "LineString" && trk.geometry.coordinates.length === 3, `Track → LineString（${trk?.geometry.type}）`);
ok(J(trk?.properties.ele) === "[10,12,15]", `Track の高さ（${J(trk?.properties.ele)}）`);
ok(trk?.properties.altitudeMode === "absolute", `Track の altitudeMode（LookAt の物を拾わない・${trk?.properties.altitudeMode}）`);
ok(J(trk?.properties.time) === J(["2020-01-01T00:00:00Z", "2020-01-01T00:00:10Z", "2020-01-01T00:00:20Z"]), "Track の時刻＝点数と同じ長さ");
ok(J(trk?.properties.hr) === "[90,95,99]", `SimpleArrayData（${J(trk?.properties.hr)}）`);
ok(trk?.properties.folder === "旅/1日目", `Folder の入れ子（${trk?.properties.folder}）`);
const p3d = by.get("p3d");
ok(p3d && J(p3d.geometry.coordinates) === "[1,2]" && p3d.properties.ele === 30, "kml: 接頭辞の Placemark・点の高さ");
ok(p3d?.properties.altitudeMode === "relativeToSeaFloor" && p3d?.properties.extrude === true, "2.3 の relativeToSeaFloor・extrude");
ok(p3d?.properties.begin === "2020-01-01" && p3d?.properties.end === "2021-01-01", "TimeSpan → begin / end");
const mt = by.get("mt");
ok(mt?.geometry.type === "MultiLineString" && mt.geometry.coordinates.length === 2, `MultiTrack → MultiLineString（${mt?.geometry.type}）`);
ok(J(mt?.properties.ele) === "[[0,0],[5,5]]", `MultiTrack の高さ（${J(mt?.properties.ele)}）`);
const model = by.get("model");
ok(model?.geometry.type === "Point" && J(model.geometry.coordinates) === "[139,35]", "Model → 位置の点");
ok(model?.properties.model === "models/a.dae" && model.properties.heading === 45 && J(model.properties.scale) === "[2,2,2]" && model.properties.ele === 3, "Model の href・heading・scale・高さ");
ok(model?.properties.iconData === undefined, "Model の .dae をアイコンにしない");
ok(by.get("ring")?.geometry.type === "LineString", "LinearRing 単体 → LineString");
const flat = by.get("flat");
ok(flat?.geometry.coordinates.length === 2 && flat.properties.ele === undefined, "\", \" 区切りの座標・全点 0 の高さは付けない");
ok(flat?.properties.time === "2024-05-01", "TimeStamp → time");
const quad = by.get("quad");
ok(quad?.geometry.type === "Polygon" && ringSet(quad.geometry.coordinates[0]) === ringSet([[0, 0], [1, 0], [1.2, 1], [-0.2, 1], [0, 0]]) && quad.properties.image === "img.png", "LatLonQuad → 四隅の面＋image");
ok(ringSet(by.get("box")?.geometry.coordinates[0]) === ringSet([[0, 0], [2, 0], [2, 1], [0, 1], [0, 0]]), "LatLonBox → 範囲の面");
const ml = by.get("multi\nline");
ok(ml && ml.properties.description === "<b>A&amp;B</b>" && ml.properties.k === "v", "複数行の名前・CDATA・一重引用符の Data と displayName");

// ---- 読み込み：接頭辞・CDATA・閉じ札の空白・抜けた位置 ----
const odd = new Map((await decode(`<k:kml xmlns:k="http://www.opengis.net/kml/2.2" version="2.3.0"><k:Document>
<k:Placemark><k:name>a</k:name><k:description><![CDATA[<Placemark></description> A&amp;B <!-- c -->]]></k:description><k:Point><k:seaFloorAltitudeMode>clampToSeaFloor</k:seaFloorAltitudeMode><k:coordinates>1,2</k:coordinates></k:Point></k:Placemark>
<k:Placemark><k:name>t</k:name><k:Track><k:when>2020-01-01</k:when><k:when>2020-01-02</k:when><k:when>2020-01-03</k:when><k:coord>1 1</k:coord><k:coord/><k:coord>3 3</k:coord></k:Track></k:Placemark>
</k:Document></k:kml>`)).map(f => [f.properties.name, f]));
ok(odd.size === 2, `どんな接頭辞でも読む（${odd.size}/2）`);
ok(odd.get("a")?.properties.description === "<Placemark></description> A&amp;B <!-- c -->", `CDATA の中は字のまま（${odd.get("a")?.properties.description}）`);
ok(odd.get("a")?.properties.altitudeMode === "clampToSeaFloor", "seaFloorAltitudeMode");
ok(J(odd.get("t")?.properties.time) === '["2020-01-01","2020-01-03"]', `<coord/> の時刻だけが抜ける（${J(odd.get("t")?.properties.time)}）`);

// ---- 書き出し→読み戻し：高さ・時刻・altitudeMode・extrude が同じ属性に戻る ----
const src = await new GeoPBF().set({ type: "FeatureCollection", features: [
	{ type: "Feature", properties: { n: "trk", ele: [10, 12], time: ["2020-01-01T00:00:00Z", "2020-01-01T00:00:10Z"], altitudeMode: "absolute" }, geometry: { type: "LineString", coordinates: [[1, 1], [2, 2]] } },
	{ type: "Feature", properties: { n: "mt", time: [["a", "b"], ["c", "d"]] }, geometry: { type: "MultiLineString", coordinates: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]] } },
	{ type: "Feature", properties: { n: "pt", ele: 30, altitudeMode: "clampToSeaFloor", extrude: true, time: "2024-05-01" }, geometry: { type: "Point", coordinates: [5, 5] } },
	{ type: "Feature", properties: { n: "poly", ele: [[1, 2, 3, 4, 1]], begin: "2020", end: "2021" }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] } },
	{ type: "Feature", properties: { n: "plain" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } },
] });
const f = await runWorker(`${S}/encoder/kmz.ts`, { buf: src.arrayBuffer.slice(0), name: "t", opts: { kmz: false } });
const text = await f.text();
ok(/<gx:Track><altitudeMode>absolute<\/altitudeMode><when>/.test(text) && /<gx:coord>1 1 10<\/gx:coord>/.test(text), "時刻のある線 → gx:Track（Z 付き）");
ok(/<gx:MultiTrack>/.test(text), "全部の線に時刻 → gx:MultiTrack");
ok(/<Point><extrude>1<\/extrude><gx:altitudeMode>clampToSeaFloor<\/gx:altitudeMode><coordinates>5,5,30</.test(text), "海底系の altitudeMode は gx: で・extrude");
ok(/<TimeStamp><when>2024-05-01<\/when><\/TimeStamp>/.test(text) && /<TimeSpan><begin>2020<\/begin><end>2021<\/end><\/TimeSpan>/.test(text), "TimeStamp / TimeSpan");
ok(!/<Data name="(ele|altitudeMode|extrude|time|begin|end)">/.test(text), "使った属性は ExtendedData に重ねない");
ok(/<LineString><coordinates>0,0,0 1,1,0<\/coordinates>/.test(text), "高さ・時刻の無い地物は今までどおり");
const back = new Map((await decode(text)).map(g => [g.properties.n, g]));
const same = (n, k) => ok(J(back.get(n)?.properties[k]) === J(src.geojson.features.find(g => g.properties.n === n).properties[k]), `往復：${n}.${k}（${J(back.get(n)?.properties[k])}）`);
same("trk", "ele"); same("trk", "time"); same("trk", "altitudeMode");
same("mt", "time"); ok(back.get("mt")?.geometry.type === "MultiLineString", "往復：MultiTrack の形");
same("pt", "ele"); same("pt", "altitudeMode"); same("pt", "extrude"); same("pt", "time");
same("poly", "ele"); same("poly", "begin"); same("poly", "end");
ok(back.get("plain")?.properties.ele === undefined && back.get("plain")?.properties.time === undefined, "往復：高さ・時刻の無い地物に属性を足さない");

// ---- Style（共有 Style・StyleMap・中の Style の上書き）→ simplestyle、書き出し→読み戻し ----
const styled = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Style id="red"><LineStyle><color>ff0000ff</color><width>3</width></LineStyle><PolyStyle><color>7f00ff00</color></PolyStyle></Style>
<Style id="hi"><LineStyle><color>ffffffff</color></LineStyle></Style>
<StyleMap id="sm"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#hi</styleUrl></Pair></StyleMap>
<Style id="nofill"><PolyStyle><fill>0</fill><outline>1</outline></PolyStyle></Style>
<Style id="pin"><IconStyle><color>ff00ffff</color><Icon><href>https://example.com/pin.png</href></Icon></IconStyle></Style>
<Placemark><name>a</name><styleUrl>#sm</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 1,0 1,1 0,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>b</name><styleUrl>#red</styleUrl><Style><LineStyle><color>ffff0000</color></LineStyle></Style><LineString><coordinates>0,0 1,1</coordinates></LineString></Placemark>
<Placemark><name>c</name><styleUrl>#nofill</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 1,0 1,1 0,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>d</name><styleUrl>#pin</styleUrl><Point><coordinates>0,0</coordinates></Point></Placemark>
<Placemark><name>e</name><Point><coordinates>0,0</coordinates></Point></Placemark>
</Document></kml>`;
const st = new Map((await decode(styled)).map(f => [f.properties.name, f.properties]));
const a = st.get("a");
ok(a?.stroke === "#ff0000" && a["stroke-width"] === 3 && a.fill === "#00ff00" && Math.abs(a["fill-opacity"] - 0.498) < 0.01 && a["stroke-opacity"] === undefined, `StyleMap の normal → 共有 Style（${J(a)}）`);
const b2 = st.get("b");
ok(b2?.stroke === "#0000ff" && b2["stroke-width"] === 3, `中の Style が共有を上書き（stroke=${b2?.stroke}）`);
ok(st.get("c")?.["fill-opacity"] === 0, "<fill>0 → fill-opacity 0");
ok(st.get("d")?.["marker-color"] === "#ffff00" && st.get("d")?.icon === "https://example.com/pin.png", "IconStyle の色と外の URL のアイコン");
ok(st.get("e") && st.get("e").stroke === undefined && st.get("e").fill === undefined, "スタイルの無い地物に色を足さない");
const sf = await runWorker(`${S}/encoder/kmz.ts`, { buf: (await new GeoPBF().set({ type: "FeatureCollection", features: [
	{ type: "Feature", properties: { n: "s", stroke: "#ff0000", "stroke-width": 3, fill: "#00ff00", "fill-opacity": 0.5 }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
	{ type: "Feature", properties: { n: "nf", fill: "#123456", "fill-opacity": 0 }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
	{ type: "Feature", properties: { n: "m", "marker-color": "#ffff00", icon: "https://example.com/pin.png" }, geometry: { type: "Point", coordinates: [0, 0] } },
	{ type: "Feature", properties: { n: "plain" }, geometry: { type: "Point", coordinates: [0, 0] } },
] })).arrayBuffer.slice(0), name: "t", opts: { kmz: false } });
const stext = await sf.text();
ok(/<LineStyle><color>ff0000ff<\/color><width>3<\/width><\/LineStyle><PolyStyle><color>8000ff00<\/color><\/PolyStyle>/.test(stext), "simplestyle → LineStyle / PolyStyle");
ok(!/<Data name="(stroke|fill|stroke-width|fill-opacity|marker-color|icon)">/.test(stext), "使った色の属性は ExtendedData に重ねない");
const sb = new Map((await decode(stext)).map(f => [f.properties.n, f.properties]));
ok(sb.get("s")?.stroke === "#ff0000" && sb.get("s")?.fill === "#00ff00" && Math.abs(sb.get("s")?.["fill-opacity"] - 0.502) < 0.01 && sb.get("s")?.["stroke-width"] === 3, `往復：色・幅（${J(sb.get("s"))}）`);
ok(sb.get("nf")?.["fill-opacity"] === 0 && sb.get("nf")?.fill === "#123456", "往復：塗り無し");
ok(sb.get("m")?.["marker-color"] === "#ffff00" && sb.get("m")?.icon === "https://example.com/pin.png", "往復：点の色とアイコン");
ok(sb.get("plain")?.stroke === undefined && sb.get("plain")?.fill === undefined, "往復：既定スタイル（#geopbfDefault）は色として読まない");

// ---- GroundOverlay の四隅の順（左上から時計回り＝imagequad の約束）----
const go = (await decode(`<kml><Document><GroundOverlay><name>q</name><color>80ffffff</color><Icon><href>x.png</href></Icon><LatLonQuad><coordinates>0,0 2,0 2,1 0,1</coordinates></LatLonQuad></GroundOverlay></Document></kml>`))[0];
const { cornersOf } = await import("../src/edit/imagequad.ts");
ok(J(cornersOf(go?.geometry)) === J([[0, 1], [2, 1], [2, 0], [0, 0]]), `LatLonQuad の四隅 → 左上・右上・右下・左下（${J(cornersOf(go?.geometry))}）`);
ok(Math.abs(go?.properties["@opacity"] - 0.502) < 0.01, "GroundOverlay の色の α → @opacity");

// KMZ の中の画像＝@image（Blob）＝globe が四隅で貼る
const { encodeZIP } = await import("../src/modules/encodeZIP.ts");
const kmz = await encodeZIP([new File([`<kml><Document><GroundOverlay><name>q</name><Icon><href>files/ov.png</href></Icon><LatLonBox><north>1</north><south>0</south><east>1</east><west>0</west></LatLonBox></GroundOverlay></Document></kml>`], "doc.kml"), new File([new Uint8Array([137, 80, 78, 71])], "files/ov.png")], "t.kmz");
const kg = (await decode(await kmz.arrayBuffer(), "t.kmz"))[0];
ok(kg?.properties["@image"] instanceof Blob && kg.properties.image === "files/ov.png", "KMZ の中の GroundOverlay の画像 → @image（Blob）");
ok((await decode(`<kml><Document><Placemark><name>x</name><Point><coordinates>1,1</coordinates></Point></Placemark><!-- <Placemark><name>y</name><Point><coordinates>2,2</coordinates></Point></Placemark>`)).length === 1, "閉じていないコメントの後ろは読まない");

// ---- 書き出し：version "2.3"＝OGC KML 2.3 の名前空間（gx: を使わない）・読み戻しは 2.2 と同じ ----
const f23 = await runWorker(`${S}/encoder/kmz.ts`, { buf: src.arrayBuffer.slice(0), name: "t", opts: { kmz: false, version: "2.3" } });
const t23 = await f23.text();
ok(/<kml xmlns="http:\/\/www\.opengis\.net\/kml\/2\.2" version="2\.3\.0">/.test(t23) && !/gx:/.test(t23), "2.3：名前空間は 2.2 と同じ・版は version・gx: なし");
ok(/<Track><altitudeMode>absolute<\/altitudeMode><when>/.test(t23) && /<coord>1 1 10<\/coord>/.test(t23) && /<MultiTrack>/.test(t23), "2.3：Track / MultiTrack / coord");
ok(/<seaFloorAltitudeMode>clampToSeaFloor<\/seaFloorAltitudeMode>/.test(t23), "2.3：海底系の高さは seaFloorAltitudeMode");
const b23 = new Map((await decode(t23)).map(g => [g.properties.n, g]));
ok(J(b23.get("trk")?.properties.time) === J(back.get("trk")?.properties.time) && J(b23.get("mt")?.properties.time) === J(back.get("mt")?.properties.time) && b23.get("pt")?.properties.altitudeMode === "clampToSeaFloor", "2.3：読み戻しは 2.2 と同じ属性");
const f22 = await runWorker(`${S}/encoder/kmz.ts`, { buf: src.arrayBuffer.slice(0), name: "t", opts: { kmz: false } });
ok(/xmlns:gx=/.test(await f22.text()), "既定は 2.2（gx:）のまま");
console.log(fails ? `FAIL (${fails})` : "PASS"); process.exit(fails ? 1 : 0);
