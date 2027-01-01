// KML 2.3 の読み手：XML の決まり、名前空間、見た目、時刻、形。画面に出る所は drop.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cornersIn, modeOf, paintOf, parse, period, readKml } from "../drop/kml.ts";
import { net, paintProps, plainOf } from "../drop/kml-draw.ts";
import { cornerOf, sizeOf } from "../drop/kml-show.ts";
import { positionAt, SPAN, timedOf } from "../drop/track.ts";
import { readXML, textIn } from "../drop/xml.ts";
import { ecef, toLonLat } from "../src/math.ts";
import { zip } from "./make-tiles.mjs";
import { entriesOf } from "../drop/archive.ts";
import { unzip, wanted } from "../src/quilt.ts";
import { deflateRawSync } from "node:zlib";

const wrap = (s) => `<kml xmlns="http://www.opengis.net/kml/2.2" version="2.3.0"><Document>${s}</Document></kml>`,
	read = (s, all) => readKml(new File([typeof s === "string" ? wrap(s) : s], "a.kml"), undefined, all),
	pt = (name, more = "", x = 1, y = 2) =>
		`<Placemark><name>${name}</name>${more}<Point><coordinates>${x},${y}</coordinates></Point></Placemark>`,
	names = (k) => k.marks.map((m) => m.props.name);

test("XML：CDATA・コメント・逃がし記号・DOCTYPE・閉じ忘れ・文字コード", () => {
	const t = readXML(
		`<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a q='1 > 0'><b>x &lt;&#x41;&#66;<![CDATA[</b> &amp;]]><!-- <c/> --></b ><c/><d>e</a>`,
		() => "",
		() => true,
	).kids[0];
	assert.equal(t.at.q, "1 > 0");
	assert.deepEqual(
		t.kids.map((k) => [k.name, k.text]),
		[
			["b", "x <AB</b> &amp;"],
			["c", ""],
			["d", "e"],
		],
	);
	assert.equal(textIn(Buffer.from("\ufeff<a>東京</a>", "utf16le")), "<a>東京</a>");
	const sjis = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="Shift_JIS"?>'), Buffer.from([0x93, 0x8c])]);
	assert.ok(textIn(sjis).endsWith("東"));
	assert.equal(textIn(Buffer.from('<?xml version="1.0" encoding="no-such"?>é')).at(-1), "é");
});
test("名前空間：接頭辞は何でもよく、よその名前空間の同じ名前は拾わない", async () => {
	const k = await readKml(
		new File(
			[
				`<k:kml xmlns:k="http://www.opengis.net/kml/2.2" xmlns:o="urn:other"><k:Document><k:Placemark><o:name>no</o:name><k:name>yes</k:name><k:Point><k:coordinates>1,2</k:coordinates></k:Point></k:Placemark></k:Document></k:kml>`,
			],
			"a.kml",
		),
	);
	assert.deepEqual(names(k), ["yes"]);
});
test("説明の CDATA の中の札と、Tour・Update の中の地物は数えない", async () => {
	const k = await read(
		pt("a", "<description><![CDATA[<Placemark><name>x</name></Placemark></description>]]></description>") +
			`<Tour><Playlist><AnimatedUpdate><Update><Create>${pt("ghost")}</Create></Update></AnimatedUpdate></Playlist></Tour>`,
	);
	assert.deepEqual(names(k), ["a"]);
	assert.equal(k.marks[0].props.description, "<Placemark><name>x</name></Placemark></description>");
});
test("visibility は入れ物からも効く（後ろに書いてあっても）。全部が隠れていれば出す", async () => {
	const s = pt("on") + pt("off", "<visibility>0</visibility>") + `<Folder>${pt("in")}<visibility>false</visibility></Folder>`;
	const k = await read(s);
	assert.deepEqual([names(k), k.hidden], [["on"], 2]);
	assert.deepEqual(names(await read(s, true)), ["on", "off", "in"]);
	assert.deepEqual(names(await read(pt("only", "<visibility>0</visibility>"))), ["only"]);
});
test("見た目：共有 → 中の Style、StyleMap は normal、書いてない所は残る", async () => {
	const k = await read(
		`<Style id="s"><LineStyle><color>80ff0000</color><width>3</width></LineStyle><PolyStyle><color>ff00ff00</color><outline>0</outline></PolyStyle></Style>
		<StyleMap id="m"><Pair><key>highlight</key><Style><LineStyle><color>ff000000</color></LineStyle></Style></Pair><Pair><key>normal</key><styleUrl>#s</styleUrl></Pair></StyleMap>
		${pt("a", "<styleUrl>#m</styleUrl><Style><LineStyle><color>ff0000ff</color></LineStyle></Style>")}`,
	);
	assert.deepEqual(paintProps(k.marks[0].look), { stroke: "#ff0000", "stroke-width": 3, fill: "#00ff00", "fill-opacity": 1 });
	assert.equal(k.marks[0].look.outline, false);
	const tag = readXML(
		"<a><color>ffffffff</color><colorMode>random</colorMode></a>",
		() => "",
		() => true,
	).kids[0];
	assert.notEqual(paintOf(tag, 1).color, paintOf(tag, 2).color);
	assert.deepEqual(paintOf(tag, 1), paintOf(tag, 1));
});
test("属性：Schema の型・配列・吹き出しの置き換え・atom", async () => {
	const k = await read(
		`<Schema id="S" name="S"><SimpleField name="n" type="int"/><SimpleField name="t" type="string"/></Schema>
		<Style id="b"><BalloonStyle><text>$[name] $[k/displayName]=$[k] $[S/n] $[none]</text></BalloonStyle></Style>` +
			pt(
				"A",
				`<atom:author xmlns:atom="http://www.w3.org/2005/Atom"><atom:name>W</atom:name></atom:author><address>X</address><styleUrl>#b</styleUrl><ExtendedData><Data name="k"><displayName>K</displayName><value>v</value></Data><SchemaData schemaUrl="#S"><SimpleData name="n">12</SimpleData><SimpleData name="t">012</SimpleData></SchemaData></ExtendedData>`,
			),
	);
	const { props } = k.marks[0];
	assert.deepEqual([props.n, props.t, props.k, props.author, props.address], [12, "012", "v", "W", "X"]);
	assert.equal(props["@pop"], "A K=v 12 ");
});
test("時刻：年・年月・日と時差、入れ物の TimeSpan を受け継ぐ、TimeStamp は出入りさせない", async () => {
	assert.deepEqual(period("2020"), [Date.UTC(2020, 0), Date.UTC(2021, 0)]);
	assert.deepEqual(period("2020-02"), [Date.UTC(2020, 1), Date.UTC(2020, 2)]);
	assert.deepEqual(period("2020-02-03+09:00"), [Date.UTC(2020, 1, 2, 15), Date.UTC(2020, 1, 3, 15)]);
	assert.equal(period("x"), null);
	const k = await read(
		`<Folder><TimeSpan><begin>2000</begin><end>2001</end></TimeSpan>${pt("a")}${pt("b", "<TimeSpan><begin>2010-01-01T00:00:00Z</begin></TimeSpan>")}${pt("c", "<TimeStamp><when>2005</when></TimeStamp>")}</Folder>`,
	);
	assert.deepEqual(k.marks[0].avail, [[Date.UTC(2000, 0), Date.UTC(2001, 0)]]);
	assert.equal(k.marks[1].avail[0][0], Date.UTC(2010, 0));
	assert.equal(k.marks[2].avail, null);
	const f = (avail) => ({
			type: "Feature",
			geometry: { type: "Point", coordinates: [1, 2] },
			properties: avail ? { [SPAN]: avail } : {},
		}),
		{ timed, rest } = timedOf([f(k.marks[0].avail), f(k.marks[1].avail), f(null)], "a");
	assert.equal(rest.length, 3);
	assert.deepEqual([timed.clock.start, timed.clock.end], [Date.UTC(2000, 0), Date.UTC(2010, 0)]);
	assert.equal(timed.when[2], null);
});
test("Track：抜けた位置は前後から。MultiTrack の区切りは、終わりで止まる", async () => {
	const k = await read(
		`<Placemark><Track><when>2020-01-01T00:00:00Z</when><when>2020-01-01T01:00:00Z</when><when>2020-01-01T02:00:00Z</when><coord>1 1 5</coord><coord/><coord>3 3 5</coord></Track></Placemark>`,
	);
	assert.deepEqual(k.marks[0].parts[0].tracks, [
		{
			at: [
				[1, 1, 5],
				[3, 3, 5],
			],
			time: ["2020-01-01T00:00:00Z", "2020-01-01T02:00:00Z"],
		},
	]);
	const T = Date.UTC(2020, 0),
		{ timed } = timedOf(
			[
				{
					geometry: {
						type: "LineString",
						coordinates: [
							[0, 0],
							[1, 0],
							[5, 0],
							[6, 0],
						],
					},
					properties: {
						time: [0, 1, 3, 4].map((h) => new Date(T + h * 36e5).toISOString()),
						ele: [0, 0, 0, 0],
						"@gaps": [T + 36e5],
					},
				},
			],
			"a",
		),
		at = (h) => +toLonLat(positionAt(timed.tracks[0], T + h * 36e5))[0].toFixed(3);
	assert.deepEqual([at(0.5), at(2), at(2.9), at(3), at(3.5)], [0.5, 1, 1, 5, 5.5]);
});
test("高さの測り方と、書いたままの図形", async () => {
	const k = await read(
		`<Placemark><MultiGeometry><Point><seaFloorAltitudeMode>relativeToSeaFloor</seaFloorAltitudeMode><coordinates>1,2,3</coordinates></Point>
		<Polygon><extrude>1</extrude><altitudeMode>absolute</altitudeMode><outerBoundaryIs><LinearRing><coordinates>0,0,9 1,0,9 1,1,9 0,0,9</coordinates></LinearRing></outerBoundaryIs></Polygon>
		<LineString><extrude>1</extrude><coordinates>0,0,9 1, 0, 9</coordinates></LineString></MultiGeometry></Placemark>`,
	);
	assert.deepEqual(
		k.marks[0].parts.map((p) => [p.type, p.mode, p.wall]),
		[
			["point", "above", false],
			["face", "sea", true],
			["line", "ground", false],
		],
	);
	assert.deepEqual(
		plainOf(k).map((f) => f.geometry.type),
		["Point", "Polygon", "LineString"],
	);
	assert.equal(modeOf(null), "ground");
});
test("空中の面の網：立った壁も三角に割れ、壁は下まで、透ける物は分ける", () => {
	const wall = [
			[139, 35, 0],
			[139.001, 35, 0],
			[139.001, 35, 50],
			[139, 35, 50],
			[139, 35, 0],
		],
		o = ecef(139, 35, 0),
		m = net(
			[
				{ rings: [wall], paint: { color: "#ff0000", alpha: 1 }, wall: false },
				{
					rings: [wall.map(([x, y], i) => [x, y + (i > 1 && i < 4 ? 0.001 : 0), 20])],
					paint: { color: "#00ff00", alpha: 0.5 },
					wall: true,
				},
			],
			o,
			-10,
		);
	assert.deepEqual(m.parts, [
		{ first: 0, count: 6, image: -1 },
		{ first: 6, count: 6 + 4 * 6, image: -1, thin: true },
	]);
	const v = new DataView(m.vertices);
	assert.deepEqual(
		[32, 33, 34, 35].map((i) => v.getUint8(i)),
		[255, 0, 0, 255],
	);
	let low = Infinity;
	for (let i = 0; i < v.byteLength; i += 36) low = Math.min(low, toLonLat([0, 4, 8].map((k, j) => v.getFloat32(i + k, true) + o[j]))[2]);
	assert.ok(Math.abs(low + 10) < 0.1);
});
test("GroundOverlay の四隅：LatLonQuad・回転・日付変更線", () => {
	const at = (s) => cornersIn(parse(wrap(`<GroundOverlay>${s}</GroundOverlay>`)).items[0]).map((p) => p.map((v) => +v.toFixed(6)));
	assert.deepEqual(at("<LatLonQuad><coordinates>0,0 2,0 1.5,1 0.5,1</coordinates></LatLonQuad>"), [
		[0.5, 1],
		[1.5, 1],
		[2, 0],
		[0, 0],
	]);
	const box = (n, s, e, w, r) =>
		`<LatLonBox><north>${n}</north><south>${s}</south><east>${e}</east><west>${w}</west><rotation>${r}</rotation></LatLonBox>`;
	assert.deepEqual(at(box(1, -1, 1, -1, 90)), [
		[-1, -1],
		[-1, 1],
		[1, 1],
		[1, -1],
	]);
	assert.deepEqual(at(box(1, -1, -179, 179, 0))[1], [181, 1]);
});
test("ScreenOverlay の大きさと置き場所", () => {
	const e = (n, unit = "fraction") => ({ n, unit });
	assert.deepEqual(sizeOf([e(-1), e(-1)], [40, 20], [800, 600]), [40, 20]);
	assert.deepEqual(sizeOf([e(0.5), e(0)], [40, 20], [800, 600]), [400, 200]);
	assert.deepEqual(sizeOf([e(0), e(100, "pixels")], [40, 20], [800, 600]), [200, 100]);
	const at = (o, s) => cornerOf({ overlay: o, screen: s }, [40, 20], [800, 600]);
	assert.deepEqual(at([e(0), e(1)], [e(0), e(1)]), [0, 580]);
	assert.deepEqual(at([e(1), e(0)], [e(10, "insetPixels"), e(5, "pixels")]), [750, 5]);
});
test("KMZ：主な文書は根に在る最初の .kml。NetworkLink と絵と外の Style は、書庫の中で相対に辿る", async () => {
	const doc = wrap(
			`<visibility>1</visibility>${pt("main", "<styleUrl>sub/look.kml#s</styleUrl>")}<NetworkLink><name>L</name><Link><href>sub/b.kml</href></Link></NetworkLink><NetworkLink><visibility>0</visibility><Link><href>sub/never.kml</href></Link></NetworkLink>`,
		),
		b = wrap(
			pt("linked", "<Style><IconStyle><Icon><href>../i.png</href></Icon></IconStyle></Style>") +
				`<NetworkLink><Link><href>../doc.kml</href></Link></NetworkLink><NetworkLink><Link><href>b.kml</href></Link></NetworkLink>`,
		),
		f = new File(
			[
				zip({
					"sub/b.kml": b,
					"doc.kml": doc,
					"other.kml": wrap(pt("unlinked")),
					"sub/look.kml": wrap(`<Style id="s"><IconStyle><color>ff00ff00</color></IconStyle></Style>`),
					"sub/never.kml": wrap(pt("never")),
					"i.png": Buffer.from([1, 2, 3]),
				}),
			],
			"a.kmz",
		),
		k = await readKml(f);
	assert.deepEqual(names(k), ["main", "linked"], "輪になったリンクは 1 度だけ");
	assert.equal(k.marks[0].look.icon.paint.color, "#00ff00");
	assert.equal(k.marks.find((m) => m.props.name === "linked").look.icon.image.size, 3);
	assert.equal(k.marks.find((m) => m.props.name === "linked").props.folder, "L");
});
test("文書の視点", async () => {
	const k = await read(
		`<LookAt><longitude>135</longitude><latitude>34</latitude><range>5000</range><tilt>50</tilt><heading>30</heading></LookAt>${pt("a")}`,
	);
	assert.deepEqual([k.view.lon, k.view.lat, k.view.pitch, k.view.bearing], [135, 34, 50, 30]);
});

/** 段 0〜depth の SuperOverlay。1 段ごとに、左上の 4 分の 1 へ寄る */
const pyramid = (depth) => {
	const files = {};
	for (let i = 0; i <= depth; i++) {
		const d = 8 / 2 ** i,
			box = `<north>${40}</north><south>${40 - d}</south><east>${130 + d}</east><west>130</west>`,
			half = `<north>40</north><south>${40 - d / 2}</south><east>${130 + d / 2}</east><west>130</west>`;
		files[i ? `t/${i}.kml` : "doc.kml"] = wrap(
			(i < depth
				? `<NetworkLink><Region><LatLonAltBox>${half}</LatLonAltBox><Lod><minLodPixels>128</minLodPixels></Lod></Region><Link><href>${i ? "" : "t/"}${i + 1}.kml</href></Link></NetworkLink>`
				: "") + `<GroundOverlay><Icon><href>${i ? "" : "t/"}${i}.png</href></Icon><LatLonBox>${box}</LatLonBox></GroundOverlay>`,
		);
		files[`t/${i}.png`] = `picture ${i}`;
	}
	return zip(files);
};
test("SuperOverlay：KMZ の中のリンクは深さを数えず、寄った時の絵は開かずに、出る細かさを持つ", async () => {
	const { sheets } = await read(pyramid(12));
	assert.equal(sheets.length, 13);
	assert.ok(sheets[0].image instanceof Blob);
	assert.equal(sheets[0].from, 0);
	for (let i = 1; i < 13; i++) {
		assert.ok(!(sheets[i].image instanceof Blob), "not opened yet");
		assert.equal(await (await unzip(sheets[i].image)).text(), `picture ${i}`);
		assert.ok(i < 2 || Math.abs(sheets[i].from / sheets[i - 1].from - 2) < 0.02, "twice as fine at each level");
	}
});
test("SuperOverlay：タイルには、掛かっていて、その細かさで出る絵だけを使う", () => {
	const at = (from, box) => ({ from, box }),
		list = [at(0, [0, 0, 1, 1]), at(1000, [0.5, 0.5, 0.75, 0.75]), at(0, [0.9, 0, 1.1, 0.5])],
		used = (...t) => wanted(list, ...t).map((w) => [list.indexOf(w.p), w.x]);
	assert.deepEqual(used(1, 1, 1, 256), [[0, 1]]);
	assert.deepEqual(used(2, 2, 2, 256), [
		[0, 2],
		[1, 2],
	]);
	assert.deepEqual(
		used(2, 0, 0, 256),
		[
			[0, 0],
			[2, 4],
		],
		"over the date line",
	);
});
test("KMZ：何千も入っていても、解くのは一度に 32 個まで。書いてある長さより膨らむ物は止める", async () => {
	const files = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`${i}.txt`, String(i)])),
		list = await entriesOf(new Blob([zip(files)]));
	assert.equal(list.length, 3000);
	assert.deepEqual((await Promise.all((await Promise.all(list.map((e) => e.open()))).map((b) => b.text()))).slice(-2), ["2998", "2999"]);
	const raw = deflateRawSync(Buffer.alloc(1e5)),
		head = Buffer.from(zip({ "": "" })).subarray(0, 30),
		z = (full) => ({ raw: new Blob([head, raw]), length: raw.length, full, deflated: true });
	assert.equal((await unzip(z(1e5))).size, 1e5);
	await assert.rejects(unzip(z(10)));
});
test("画面に貼る絵は、入れ物の TimeSpan を受け継ぐ", async () => {
	const o = (n) => `<ScreenOverlay><name>${n}</name><Icon><href>i.png</href></Icon></ScreenOverlay>`,
		k = await read(
			zip({
				"doc.kml": wrap(o("always") + `<Folder><TimeSpan><begin>1955</begin><end>1960</end></TimeSpan>${o("1955")}</Folder>`),
				"i.png": "x",
			}),
		);
	assert.deepEqual(
		k.screens.map((s) => s.avail),
		[null, [[Date.UTC(1955, 0), Date.UTC(1960, 0)]]],
	);
});
