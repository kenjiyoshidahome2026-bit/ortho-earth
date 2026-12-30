// 読める形式・書ける形式の一覧（v2 の apps/geopbf-demo の formats.ts と同じ）。形式名は固有名詞なので訳さない。
export interface Format {
	name: string;
	ext: string[];
	title?: string;
}
export const READ: Format[] = [
	{ name: "GeoPBF", ext: [".geopbf", ".pbf"] },
	{ name: "GeoJSON", ext: [".geojson", ".json"] },
	{ name: "NDJSON", ext: [".ndjson", ".geojsonl", ".geojsons", ".jsonl"], title: "GeoJSON Lines / GeoJSON Text Sequence" },
	{ name: "TopoJSON", ext: [".topojson"] },
	{ name: "FlatGeobuf", ext: [".fgb"] },
	{ name: "Shapefile", ext: [".zip"], title: "zipped .shp/.dbf/.shx/.prj (+ .cpg; Shift_JIS ok)" },
	{ name: "FileGDB", ext: [".zip"], title: "Esri File Geodatabase (.gdb folder, zipped)" },
	{ name: "GeoPackage", ext: [".gpkg"] },
	{ name: "SpatiaLite", ext: [".sqlite", ".sqlite3", ".spatialite", ".db"] },
	{ name: "GeoParquet", ext: [".parquet", ".geoparquet"] },
	{ name: "CSV / TSV", ext: [".csv", ".tsv"], title: "lon/lat columns or a WKT column" },
	{ name: "Excel", ext: [".xlsx"], title: "lon/lat columns or a WKT column" },
	{ name: "KML / KMZ", ext: [".kml", ".kmz"] },
	{ name: "GPX", ext: [".gpx"] },
	{ name: "GML", ext: [".gml", ".xml"] },
	{ name: "CZML", ext: [".czml"] },
	{ name: "DXF", ext: [".dxf"] },
	{ name: "MOJ XML", ext: [".zip"], title: "Japan Ministry of Justice cadastral map XML (zip as distributed)" },
];
/** どれでも .gz のまま読める */
export const ACCEPT: string = [...new Set(READ.flatMap((f) => f.ext)), ".gz"].join(",");
export interface Target {
	key: string;
	name: string;
	ext: string;
	/** gzip にもできる */ gz?: boolean;
	title?: string;
}
export const WRITE: Target[] = [
	{ key: "geopbf", name: "GeoPBF", ext: ".geopbf" },
	{ key: "geojson", name: "GeoJSON", ext: ".geojson", gz: true },
	{ key: "ndjson", name: "NDJSON", ext: ".ndjson", gz: true },
	{ key: "topojson", name: "TopoJSON", ext: ".topojson", gz: true },
	{ key: "fgb", name: "FlatGeobuf", ext: ".fgb", gz: true },
	{ key: "shape", name: "Shapefile", ext: ".zip" },
	{ key: "kmz", name: "KML / KMZ", ext: ".kmz" },
	{ key: "gpx", name: "GPX", ext: ".gpx", gz: true },
	{ key: "gml", name: "GML", ext: ".gml", gz: true },
	{ key: "czml", name: "CZML", ext: ".czml", gz: true },
	{ key: "parquet", name: "GeoParquet", ext: ".parquet" },
	{ key: "pmtiles", name: "PMTiles", ext: ".pmtiles", title: "vector tiles (MVT) in one file" },
	{ key: "csv", name: "CSV", ext: ".csv", title: "attributes + lon/lat or WKT" },
	{ key: "xlsx", name: "Excel", ext: ".xlsx", title: "attributes + lon/lat or WKT" },
];
