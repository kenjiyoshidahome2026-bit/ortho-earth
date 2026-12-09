# National LoD2 → EqualTiles: the commands that were run (2026-12-09)

Recipes for the Netherlands (3DBAG v2025.09.03) and Switzerland (swissBUILDINGS3D 3.0 Beta, 2023 whole-country GDB).
Work files go to `$LOD2_WORK` (default `~/gis-hub/tmp/3dbag/`); the repository root is found from the script's location (override with `$LOD2_REPO`); sources via `$NL_GPKG` / `$CH_GDB`. The scripts are zsh.

- `stream.sh` — one input stream → two bakers (`mesh3d-equaltiles.mjs`, geodetic and `HPX_AUTHALIC=1`) with a watchdog that stops everything when a reader or baker passes `LIMIT_MB` (default 10000).
- `nl_chunks.sh` + `csvwkt2geojsonl.mjs` — read `lod22_3d` in 100k-row `fid` ranges, one ogr2ogr process per range, as CSV/WKT, RD → ETRS89 through the rdtrans2018 grid.
- `gdb_chunks.sh` + `gdb_tin_geojsonl.py` — read `Building_solid` (TIN) by feature number in 200k ranges, parse the TIN WKB directly, LV95 → ETRS89.
- `bake-nl.sh`, `bake-ch.sh` — stream, merge, pack for both latitude versions.

Why not plain `ogr2ogr -f GeoJSONSeq`: with GDAL 3.13.3 its memory grows with every row read (Netherlands: 4 GB after 15k rows; Switzerland with `-nlt MULTIPOLYGONZ`: 4 GB after 12k rows). Six such streams in parallel exhausted a 64 GB machine. Keep one stream, short-lived reader processes, and the watchdog.
