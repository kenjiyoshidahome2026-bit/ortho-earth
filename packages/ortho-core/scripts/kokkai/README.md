# Buildings around the National Diet (points → GLB → MLT)

Replaces buildings in the EqualTiles buildings bundle with 3D shapes: the Diet, the three Members' Office Buildings, the ministries of Kasumigaseki, the Supreme Court, 334 buildings in Hayabusa-cho and Hirakawa-cho, and Yushintei. Everything goes through a GLB (one node per building) and is simplified for the bundle's finest order (Norder 12, extent 16384, 11 cm grid).

## Sources and what is estimated

- Tokyo's point cloud (2024, sheets of 400 m × 300 m) is blank over the Diet, the Members' Office Buildings, the National Diet Library, the Supreme Court and most ministries. Only their streets have points.
- `lidar-buildings.py`: measured. Roof planes and steps come from the points; walls stand on the footprints already in the bundle. Buildings with too few points, under trees, or that already have a 3D shape are left alone.
- `build.py` (the Diet): outline and part heights from OpenStreetMap (`diet-parts.geojson`), overall sizes as published by the House of Representatives. Colonnades, pilasters, cornices and the porch are estimated.
- `offices.py`: footprints unchanged, heights from published values, or published floor counts × 4.05 m. Floor bands, parapets, penthouses and the low wing of the First Members' Office Building are estimated. The height of the red-brick building is estimated.
- For display, not for measurement.

## Steps

    python3 crop.py <work> hayabusa <x0> <x1> <y0> <y1> 09LD1778 …          # LAS sheets → npz (zone IX metres)
    HPX_AUTHALIC=1 node tiles2json.mjs <tiles> now.json 2002-1570 …          # buildings now in the bundle
    python3 lidar-buildings.py hayabusa.npz hayabusa.glb --footprints=now.json
    python3 lidar-buildings.py yushin.npz yushintei.glb
    python3 build.py diet-parts.geojson kokkai.glb
    python3 offices.py now.json offices.glb

    HPX_AUTHALIC=1 node ../glb-equaltiles.mjs hayabusa.glb t/hayabusa --per-node --error=0.18
    HPX_AUTHALIC=1 node ../patch-meshes.mjs --live=<face bundle or tiles> --prev=<current buildings-patch> --face=1 --out=patch \
        --add=t/kokkai,t/yushintei,t/offices:offices.replaced.json,t/hayabusa:hayabusa.replaced.json

`patch-meshes.mjs` rebuilds only the tiles it touches. Feature numbers in `offices.py` and `*.replaced.json` belong to the bundle they were read from: make `now.json` again if the bundle changes.

Python needs numpy, scipy, shapely, pyproj, Pillow and mapbox-earcut; `patch-meshes.mjs` needs `cargo install mlt --locked`.

Credits: Tokyo Digital Twin Project, point cloud of the ward area 2024 (CC BY 4.0), processed; © OpenStreetMap contributors (ODbL).
