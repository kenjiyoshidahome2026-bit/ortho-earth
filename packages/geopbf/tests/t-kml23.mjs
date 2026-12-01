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
console.log(fails ? `FAIL (${fails})` : "PASS"); process.exit(fails ? 1 : 0);
