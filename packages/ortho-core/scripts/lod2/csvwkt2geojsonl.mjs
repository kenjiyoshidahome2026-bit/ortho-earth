// ogr2ogr -f CSV -lco GEOMETRY=AS_WKT の行（"MULTIPOLYGON Z (((x y z,…)),…)",id）→ GeoJSONSeq。
// GDAL 3.13.3 の GeoJSONSeq の書き手がメモリを返さない（オランダ 1.5 万棟で 4 GB）ので、CSV/WKT で出して自分で直す。
//   node csvwkt2geojsonl.mjs <id の列の名前>
import readline from "node:readline";
const idk = process.argv[2] ?? "identificatie", out = process.stdout;
let first = true, buf = [], n = 0;
const num = /(-?[0-9.eE+-]+) (-?[0-9.eE+-]+) (-?[0-9.eE+-]+)/g;
for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
	if (first) { first = false; continue; }   // 見出し
	const q = line.indexOf('"', 1); if (line[0] !== '"' || q < 0) continue;
	const wkt = line.slice(1, q), id = line.slice(q + 2).replace(/^"|"$/g, ""), p = wkt.indexOf("(");
	const type = wkt.startsWith("MULTIPOLYGON") ? "MultiPolygon" : wkt.startsWith("POLYGON") ? "Polygon" : null; if (!type || p < 0) continue;
	const coords = wkt.slice(p).replace(num, "[$1,$2,$3]").replaceAll("(", "[").replaceAll(")", "]");
	buf.push(`{"type":"Feature","properties":{${JSON.stringify(idk)}:${JSON.stringify(id)}},"geometry":{"type":"${type}","coordinates":${coords}}}\n`);
	if (++n % 200 === 0) { if (!out.write(buf.join(""))) await new Promise(r => out.once("drain", r)); buf = []; }
}
if (buf.length) out.write(buf.join(""));
