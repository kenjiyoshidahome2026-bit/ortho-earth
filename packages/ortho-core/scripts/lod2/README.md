# National LoD2 → EqualTiles: the commands that were run (2026-12-09)

Recipes for the Netherlands (3DBAG v2025.09.03) and Switzerland (swissBUILDINGS3D 3.0 Beta, 2023 whole-country GDB).
Work files go to `$LOD2_WORK` (default `~/gis-hub/tmp/3dbag/`); the repository root is found from the script's location (override with `$LOD2_REPO`); sources via `$NL_GPKG` / `$CH_GDB`. The scripts are zsh.

- `stream.sh` — one input stream → two bakers (`mesh3d-equaltiles.mjs`, geodetic and `HPX_AUTHALIC=1`) with a watchdog that stops everything when a reader or baker passes `LIMIT_MB` (default 10000).
- `nl_chunks.sh` + `csvwkt2geojsonl.mjs` — read `lod22_3d` in 100k-row `fid` ranges, one ogr2ogr process per range, as CSV/WKT, RD → ETRS89 through the rdtrans2018 grid.
- `gdb_chunks.sh` + `gdb_tin_geojsonl.py` — read `Building_solid` (TIN) by feature number in 200k ranges, parse the TIN WKB directly, LV95 → ETRS89.
- `bake-nl.sh`, `bake-ch.sh` — stream, merge, pack for both latitude versions.

Why not plain `ogr2ogr -f GeoJSONSeq`: with GDAL 3.13.3 its memory grows with every row read (Netherlands: 4 GB after 15k rows; Switzerland with `-nlt MULTIPOLYGONZ`: 4 GB after 12k rows). Six such streams in parallel exhausted a 64 GB machine. Keep one stream, short-lived reader processes, and the watchdog.

## Added 2026-12-09: Luxembourg, Estonia, and the Swiss ground fix

- `bake-lu.sh` — Luxembourg ACT "Bâtiments 3D 2023" v2 GDB (CC0), layer `ACT2023v2_Buildings3d_Buildings`, EPSG:2169 + NG95, id `BuildingID`, ground `ZMin`. Feature numbers have gaps: read up to the highest number (272748), not the row count (237998).
- `bake-ee.sh` — Estonia national LOD2 GDB, layer `hooned_lod2`, EPSG:3301 + EVRF2007, id `etak_id`, ground `z_min`.
- `gdb_tin_geojsonl.py` now takes the country from the environment: `GDB_ID`, `GDB_GROUND`, `GDB_EPSG`, and `GDB_GROUND_NULL_ABOVE_BASE`.
- Swiss ground: `GELAENDEPUNKT` is empty for 1,738,523 of 2,324,681 buildings. The first bake read empty as 0 and those buildings floated by their elevation. `bake-ch.sh` now sets `GDB_GROUND_NULL_ABOVE_BASE=3.0` (ground = base of the solid + 3 m; where the field is present the base is a median 3.5 m below it), and the baker itself must be the version that ignores missing ground values. Count empty ground fields before baking a new country.

## Added 2027-01-01: Slovenia, Vienna, Prague, Riga, Turku

`city2geojsonl.py` (needs `pip install pyproj numpy`) reads CityJSONSeq tars, CityGML and unclassified GML in any EPSG code and writes one line per building. Bake with `HPX_AUTHALIC=1`.

| Place | Source | Options | Buildings |
|---|---|---|---|
| Slovenia | `cityjson.tar` of jakaskerjanc/slovenia-lidar-roofs-and-trees (ODbL) | `--format=cityjson --epsg=3794` and `--ground=ground` in the baker | 1,247,789 |
| Vienna | wien.gv.at, one zip per 500 m sheet (CC BY 4.0) | `--format=citygml --epsg=31256` | 195,226 |
| Prague | IPR Praha, 128 GML files tagged lod3 (CC BY) | `--format=citygml --epsg=5514` | 230,071 |
| Riga | data.gov.lv, 58 GML files without roof/wall classes (CC BY 4.0) | `--format=generic --epsg=3059 --swap` | 111,766 |
| Turku | city WFS `bldg:Building_LOD2` (CC BY 4.0), fetched with a BBOX filter per 4 km square | `--format=citygml --epsg=3877` | 36,232 of 57,730 (the rest are LoD1 boxes, skipped) |

- Vienna sheet `CCCRRR`: lower left corner = ((CCC - 100) * 500, 300000 + RRR * 500) in EPSG:31256. Sheets outside the city answer 404.
- Turku ignores `startIndex`; a building on a square's edge comes twice, so the converter drops repeated ids (run it as one shard).
- `merge-lod2-incremental.mjs` was fixed the same day: a new building and the old one it lost to could both vanish when a third one beat the old one (Vienna's 174 m tower), and slim old towers lost to wide low new buildings. The log now counts both.
- Fixed on the same day before publishing: a new building that had itself lost to an old solid still removed the footprints under it (the shaft of Prague's Old Town Hall tower vanished and its roof floated; 110 footprints in 50 cells of the five places). `--keep-taller=20` was used for Vienna.
- Check a publish on the live pages with the real clock: a browser clock pinned to a fixed date repeats an old `?t=` value and reads an old catalog from the CDN.

## Version number and credits (since 1.0, 2027-01-02)

All buildings share one version number, written as `version` into four catalogs: the world bundle and the patch, each as whole faces and as split parts. A fix is 1.0.1, a new country or city is 1.1, and a change old readers cannot read is 2.0.

```sh
node scripts/buildings-version.mjs --version=1.0 --credits=scripts/lod2/credits.json in.json out.json
```

The script writes local files only. `credits.json` names the source and licence of each country and German state in the world bundle. "licence not confirmed" means the publisher's page could not be read on 2027-01-02.
