# Buildings around the National Diet (points → GLB → MLT)

Replaces buildings in the EqualTiles buildings bundle with 3D shapes: the Diet, the three Members' Office Buildings, the ministries of Kasumigaseki, the Supreme Court, 334 buildings in Hayabusa-cho and Hirakawa-cho, the State Guest House, Yushintei and Hotel New Otani. Later additions: Tokyo Dome and its surroundings, the University of Tokyo (Hongo), Nippon Budokan, the Science Museum, Yasukuni Shrine, Yoyogi National Gymnasium, NHK, Meiji Shrine, the University of Tokyo (Komaba) and Shinjuku Gyoen. Everything goes through a GLB (one node per building) and is simplified for the bundle's finest order (Norder 12, extent 16384, 11 cm grid).

## Level of detail

Same as the LoD2 buildings around them: plain walls, roof planes, penthouses. No floor bands, cornices, pilasters, posts or chimneys, and roof steps under 1 m are merged. In the original bundle, buildings over 4,000 m² have a median of 144 triangles (90th percentile 702, 99th 1,602). Compare with `triangles` in each `t/*/index.json` before patching.

## Sources and what is estimated

- Tokyo's point cloud (2024, sheets of 400 m × 300 m) is blank over the Diet, the Members' Office Buildings, the National Diet Library, the Supreme Court and most ministries. Only their streets have points.
- `lidar-buildings.py`: measured. Roof planes and steps come from the points; walls stand on the footprints already in the bundle. Buildings with too few points, under trees, or that already have a 3D shape are left alone. Branches over a roof are told from rooftop equipment by the footprints: a rough patch that goes on outside every footprint in the bundle is a tree (up to 300 m² and 30 m above the ground); a building more than half covered keeps its former shape. A strip along a footprint's edge that is under 2 m wide and over 4 m higher than the roof beside it is the neighbour's wall and is filled in. `--low=0.3` builds only the raised part of a footprint that also covers open ground (a courtyard, a cleared site). `--crs=` and `--copyright=` set the point cloud's plane coordinates and credit (Tokyo by default; Shizuoka is EPSG:6676).
- `build.py` (the Diet): outline and part heights from OpenStreetMap (`diet-parts.geojson`), overall sizes as published by the House of Representatives. The porches and the steps of the tower are estimated.
- `offices.py`: footprints unchanged, heights from published values, or published floor counts × 4.05 m. Penthouses and the low wing of the First Members' Office Building are estimated. The height of the red-brick building is estimated.
- `geihinkan.py` (State Guest House, after `geihinkan-load.py` and `geihinkan-align.py`): measured roof and eaves; porches are plain boxes.
- `otani.py`: the three towers' outlines and heights are measured; the underside of the round lounge is estimated. The low part goes through `lidar-buildings.py`.
- `dome.py`: the dome's rim and membrane, the Civic Center and the Dome Hotel are measured. `kitanomaru.py`: the Budokan roof and the Science Museum are measured; the walls under the Budokan eaves are estimated.
- `kantei.py`: Prime Minister's Office and Residence, House of Representatives Second Annex, Kokkai Press Center. Blank in the point cloud, so footprints with published heights or floor counts. Estimated: the courtyard and eaves of the Office, the ground its published 35 m is measured from, the three-storey part of the Residence, and the Annex's 9 floors (no published count was found; 9 is a minimum).
- `gicho.py`: official residences of the Speaker (House of Representatives) and the President (House of Councillors). Blank in the point cloud, so footprints with the published gabled roofs. Estimated: storey height, roof pitch, which wing carries which ridge, and the second building's two storeys.
- `yoyogi.py` (with `tin.py`): the suspended roofs are an error-driven triangulation of the points; masts and main cables are measured. The walls below the roof edge are estimated.
- `yasukuni.py`: four torii and the Omura statue. Beams and overall heights are measured; the tie beams of the two large torii, the posts of the two small ones and the shape of the statue are estimated.
- For display, not for measurement.

## Steps

    python3 crop.py <work> hayabusa <x0> <x1> <y0> <y1> 09LD1778 …          # LAS sheets → npz (zone IX metres)
    HPX_AUTHALIC=1 node tiles2json.mjs <tiles> now.json 2002-1570 …          # buildings now in the bundle
    python3 lidar-buildings.py hayabusa.npz hayabusa.glb --footprints=now.json
    python3 lidar-buildings.py yushin.npz yushintei.glb
    python3 build.py diet-parts.geojson kokkai.glb
    python3 offices.py now.json offices.glb
    python3 kantei.py now.json kantei.glb                                                                       # now.json from the current buildings-patch
    python3 gicho.py now.json gicho.glb
    python3 geihinkan-load.py <work> . && python3 geihinkan-align.py <work> . && python3 geihinkan.py <work> .   # <work>/lp and /ortho hold 09LD1786
    python3 otani.py otani.npz otani-towers.glb otani-low.npz
    python3 lidar-buildings.py otani-low.npz otani-low.glb --footprints=otani-fp.json --patch=60 --step=2   # the hotel's features picked out of now.json

    python3 dome.py dome.npz dome.glb dome-low.npz && python3 kitanomaru.py budo.npz kitanomaru.glb           # the low parts go through lidar-buildings.py
    python3 yasukuni.py yasu.npz torii.glb && python3 yoyogi.py yoyo.npz now.json yoyogi.glb                    # the other buildings go through lidar-buildings.py
    python3 flat-boxes.py now.json todai.replaced.json todai-box.json <x0> <x1> <y0> <y1>                     # large buildings that are still plain boxes
    python3 lidar-buildings.py todai.npz todai-box.glb --footprints=todai-box.json --force=1 --around=now.json   # --around: every footprint nearby, for telling trees from buildings

    HPX_AUTHALIC=1 node ../glb-equaltiles.mjs hayabusa.glb t/hayabusa --per-node --error=0.4
      # --error: Diet 0.15, offices 0.06, Yushintei 0.4, State Guest House 0.4 (without --per-node), New Otani towers 0.3, low part 0.5
    HPX_AUTHALIC=1 node ../patch-meshes.mjs --live=<face bundle or tiles> --prev=<current buildings-patch> --face=1 --out=patch \
        --add=t/geihinkan,t/kokkai,t/yushintei,t/offices:offices.replaced.json,t/hayabusa:hayabusa.replaced.json,t/otani-low:otani.replaced.json,t/otani-towers:none.json

`patch-meshes.mjs` rebuilds only the tiles it touches. Feature numbers in `offices.py` and `*.replaced.json` belong to the bundle they were read from: make `now.json` again if the bundle changes.

`patch-meshes.mjs` appends `--notes` and `--attribution` to those of `--prev`: pass only what is new.

`none.json` is `[]`: the towers replace nothing beyond what the low part already does.

Python needs numpy, scipy, scikit-image, shapely, pyproj, Pillow and mapbox-earcut; `patch-meshes.mjs` needs `cargo install mlt --locked`.

Credits: Tokyo Digital Twin Project, point cloud of the ward area 2024 (CC BY 4.0), processed; © OpenStreetMap contributors (ODbL).
