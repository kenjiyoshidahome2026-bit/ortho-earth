// kml-tour：KML の Tour（2.3 の Tour・2.2 の gx:Tour）→ 共有シーン台本（gadgets/kml-tour.ts・純関数・2026-12）
import { kmlTourToScenes, viewOf, hashOf } from "../src/gadgets/kml-tour.ts";
let fails = 0;
const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const J = JSON.stringify;
const zoomOf = m => 20 - Math.log2(m / 100);   // 100 m＝z20・倍ごとに 1 引く（検定用の固定の比）
const kml = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
<gx:Tour><name>港めぐり</name><gx:Playlist>
 <gx:FlyTo><gx:duration>5</gx:duration><LookAt><longitude>139.64</longitude><latitude>35.45</latitude><range>800</range><tilt>60</tilt><heading>90</heading></LookAt></gx:FlyTo>
 <gx:Wait><gx:duration>2</gx:duration></gx:Wait>
 <gx:FlyTo><gx:duration>4</gx:duration><gx:flyToMode>smooth</gx:flyToMode><LookAt><longitude>139.65</longitude><latitude>35.45</latitude><range>800</range><tilt>60</tilt><heading>90</heading></LookAt></gx:FlyTo>
 <gx:FlyTo><gx:duration>3</gx:duration><gx:flyToMode>smooth</gx:flyToMode><LookAt><longitude>139.66</longitude><latitude>35.46</latitude><range>1600</range><tilt>45</tilt><heading>-90</heading></LookAt></gx:FlyTo>
 <gx:Wait><gx:duration>1.5</gx:duration></gx:Wait>
 <gx:AnimatedUpdate><gx:duration>1</gx:duration><Update><Change><Placemark targetId="p"><visibility>0</visibility></Placemark></Change></Update></gx:AnimatedUpdate>
 <gx:FlyTo><gx:duration>6</gx:duration><Camera><longitude>139.7</longitude><latitude>35.6</latitude><altitude>1000</altitude><heading>0</heading><tilt>45</tilt></Camera></gx:FlyTo>
 <gx:FlyTo><gx:duration>2</gx:duration><gx:flyToMode>smooth</gx:flyToMode><LookAt><longitude>139.71</longitude><latitude>35.61</latitude><range>400</range></LookAt></gx:FlyTo>
</gx:Playlist></gx:Tour></Document></kml>`;
const sc = kmlTourToScenes(kml, zoomOf);
ok(sc?.type === "scenes" && sc.title === "港めぐり", `台本と題（${sc?.title}）`);
const r = sc?.scenes || [];
ok(r.length === 5, `行の数（${r.length}）`);
ok(r[0].view === "#23.00/35.45000/139.64000/60t/90r".replace("23.00", (zoomOf(800)).toFixed(2)) && r[0].hold === 2, `先頭＝view・Wait は hold へ（${J(r[0])}）`);
ok(r[1].via && r[1].travel === 4, `smooth の途中＝via・travel＝duration（${J(r[1])}）`);
ok(r[2].glide && r[2].travel === 3 && r[2].hold === 1.5 && r[2].glide.endsWith("/45t/-90r"), `smooth の連なりの終わり（Wait の前）＝glide（${J(r[2])}）`);
ok(r[3].view && r[3].hold === 0, `bounce＝view（${J(r[3])}）`);
ok(r[4].glide && r[4].travel === 2 && !r[4].via, `最後の smooth は via で終わらせない（${J(r[4])}）`);
ok(r.every(x => !x.via || x.travel), "via は必ず travel を持つ");
// Camera → 視線が地面に当たる点（北へ h·tan45＝1000 m）・距離 h/cos45
const v = viewOf("<Camera><longitude>139.7</longitude><latitude>35.6</latitude><altitude>1000</altitude><heading>0</heading><tilt>45</tilt></Camera>");
ok(v && Math.abs((v.lat - 35.6) * 111195 - 1000) < 5 && Math.abs(v.lon - 139.7) < 1e-9 && Math.abs(v.dist - 1414.2) < 1, `Camera の注視点・距離（${J(v)}）`);
ok(hashOf({ lon: 190, lat: 0, dist: 100, heading: 270, tilt: 0 }, zoomOf) === "#20.00/0.00000/-170.00000/-90r", `経度の折り返し・方位 -180..180（${hashOf({ lon: 190, lat: 0, dist: 100, heading: 270, tilt: 0 }, zoomOf)}）`);
ok(kmlTourToScenes("<kml><Document><Placemark/></Document></kml>", zoomOf) === null, "Tour が無い＝null");
ok(kmlTourToScenes(kml.replace(/gx:/g, ""), zoomOf)?.scenes.length === 5, "2.3 の接頭辞なしの Tour も同じ");
console.log(fails ? `FAIL (${fails})` : "PASS"); process.exit(fails ? 1 : 0);
