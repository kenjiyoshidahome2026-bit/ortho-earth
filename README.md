<p align="center">
  <a href="https://www.ortho-earth.com/"><img src="assets/v3/cover.jpg" width="900" alt="Ortho Earth V3: Equal to all, fair to the Earth. The Earth at dawn, half in night with city lights"></a>
</p>

<h1 align="center">Ortho Earth V3</h1>

<p align="center">
  One globe, from the stars to a street corner.<br>
  Drawn in your browser with WebGPU, on map tiles of equal area. No API key, no account.
</p>

<p align="center">
  <a href="https://www.ortho-earth.com/v3/"><b>Open V3</b></a> ·
  <a href="https://www.ortho-earth.com/get-started/"><b>Get started</b></a> ·
  <a href="https://www.ortho-earth.com/">Homepage</a> ·
  <a href="https://www.npmjs.com/package/@ortho-earth/v3">npm</a> ·
  <a href="#ortho-earth-v2">V2</a>
</p>

<table>
<tr>
<td><a href="https://www.ortho-earth.com/v3/#16.3/35.6586/139.7454/65t"><img src="assets/v3/tokyo.jpg" width="280" alt="Tokyo Tower and the buildings around it in 3D"></a><br>Tokyo in 3D</td>
<td><a href="https://www.ortho-earth.com/v3/#saturn/-1/15/0"><img src="assets/v3/saturn.jpg" width="280" alt="Saturn and its rings, half in shadow"></a><br>Saturn</td>
<td><a href="https://www.ortho-earth.com/v3/kawazu"><img src="assets/v3/kawazu.jpg" width="280" alt="The Kawazu loop bridge drawn as a point cloud"></a><br>A loop bridge as a point cloud</td>
</tr>
<tr>
<td><a href="https://www.ortho-earth.com/v3/hex"><img src="assets/v3/hex.jpg" width="280" alt="World population as hexagonal columns on the globe"></a><br>World population in hexagons</td>
<td><a href="https://www.ortho-earth.com/v3/sats"><img src="assets/v3/sats.jpg" width="280" alt="Satellites around the Earth"></a><br>Satellites</td>
<td><a href="https://www.ortho-earth.com/v3/quakes"><img src="assets/v3/quakes.jpg" width="280" alt="World earthquakes on a dark globe"></a><br>World earthquakes</td>
</tr>
</table>

## What V3 does

**The map itself**

- **Fair in area.** Base map, buildings and terrain all use [EqualTiles](https://equaltiles.org), tiles of equal area built on HEALPix. Every place on Earth is treated alike.
- **Small.** The best of V2, built anew on WebGPU alone. The code and styles read at start-up are under 120 KB (gzip).
- **2.54 billion buildings.** The world's buildings in 3D. Move from the Solar System to a street corner without changing screens.
- **Flat maps, fair too.** An Equal Earth world map, which keeps areas true, is built in.

**Light and sky**

- **The Solar System by date.** Pick a date and time. The planets and moons take their places, and day, night and phases follow the Sun.
- **Mountains on other worlds.** The Moon, Mars, Venus and Mercury stand in relief.
- **Sunlight through the air.** Dawn and dusk take their colors from the height of the Sun. Mountains and buildings cast shadows.
- **Cities at night, and today's clouds.** City lights show from space, and the clouds are as weather satellites saw them about 30 to 60 minutes ago.

**Make it your map**

- **Open GIS files.** Drop a file on the map: GeoJSON, Shapefile, KML/KMZ, GeoPackage, GeoParquet, FlatGeobuf, GeoTIFF, LAS/LAZ/COPC and [more](v3/docs/features.md) (in Japanese).
- **Draw, edit, take it offline.** Draw your own shapes, and save an area to open it without a connection.

More pages made with V3: [world clock](https://www.ortho-earth.com/v3/clock) · [nations](https://www.ortho-earth.com/v3/world) · [quiz](https://www.ortho-earth.com/v3/quiz) · [landforms of Japan](https://www.ortho-earth.com/v3/terrain?in=jp) · [hot springs](https://www.ortho-earth.com/v3/onsen) · [GIS file converter](https://www.ortho-earth.com/v3/geopbf) · [make a video](https://www.ortho-earth.com/v3/scene)

## Get started

```bash
npm i @ortho-earth/v3
```

With [Vite](https://vite.dev), add the plugin in `vite.config.js`:

```js
import { v3Part } from "@ortho-earth/v3/vite";

export default { plugins: [v3Part()] };
```

Then, on a page that has `<div id="map" style="height: 100vh"></div>`:

```js
import { openPage } from "@ortho-earth/v3";

const globe = await openPage({ target: "#map", view: { lon: 139.767, lat: 35.681, zoom: 4 } });
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });
```

The [full recipe](https://www.ortho-earth.com/start-v3.md) goes on to your own data, the camera and the clock, and the common part of the MapLibre GL JS API (`@ortho-earth/v3/maplibre`). An automated test follows it step by step.

**With an AI agent,** connect the [MCP server](packages/mcp/README.md) once, then say what you want:

```bash
claude mcp add --transport http ortho-earth https://www.ortho-earth.com/mcp
```

**Good to know**

- V3 needs a browser with WebGPU. Checked so far on Chrome, on macOS and on an Android tablet ([table](v3/README.md#動くブラウザ), in Japanese). If you must support browsers without it, use [V2](#ortho-earth-v2), which falls back to WebGL2.
- The hosted map data may be read from any website, free of charge. If access from a website grows too large, the project reserves the right to take measures, such as limiting or stopping that website's access ([terms](https://www.ortho-earth.com/start-v3.md)).

**License in one paragraph.** Ortho Earth is free to use for any purpose, commercial included, under GPL-3.0. Bundling it into a web page counts as distribution, so that page's own JavaScript must also be released under the GPL. If you cannot do that, a commercial license is available: contact kenji.yoshida.home.2026@gmail.com. The data-format libraries (`geopbf`, `altpbf`, `geoedit`, `glbconv`) are MIT and have no such condition. Details: [License](#license).

## Ortho Earth V2

V2 is the previous generation: the MapLibre GL JS and CesiumJS APIs on a 3D globe, WebGPU first with a WebGL2 fallback. It stays on npm as `@ortho-earth/globe`, and its pages stay online: [homepage](https://www.ortho-earth.com/v2/) · [/japan/](https://www.ortho-earth.com/japan/) · [/globe/](https://www.ortho-earth.com/globe/) · [MapLibre examples](https://www.ortho-earth.com/maplibre/) · [CesiumJS examples](https://www.ortho-earth.com/sandcastle/) · [technologies](https://www.ortho-earth.com/v2/#technologies).

<details>
<summary><b>More about V2: demos, features, limits, quick start</b></summary>

**Demos:**

<table>
<tr>
<td><a href="https://www.ortho-earth.com/japan/#16/35.6812/139.7671/60t/30r"><img src="assets/demos/tokyo.jpg" width="360" alt="Tokyo Station and Marunouchi in 3D: PLATEAU buildings on the globe"></a><br>Tokyo in 3D (PLATEAU buildings)</td>
<td><a href="https://www.ortho-earth.com/globe/quakes/"><img src="assets/demos/quakes.jpg" width="360" alt="1.5 million earthquakes since 1967 on the globe, sized by energy and colored by depth"></a><br>World earthquakes, 1967 to now</td>
</tr>
<tr>
<td><a href="https://www.ortho-earth.com/globe/sats"><img src="assets/demos/sats.jpg" width="360" alt="16,000 satellites around the Earth, with the ISS orbit drawn"></a><br>Satellites in orbit now</td>
<td><a href="https://www.ortho-earth.com/equal/"><img src="assets/demos/equal.jpg" width="360" alt="Equal Earth world map with relief and country names"></a><br>Equal Earth world map</td>
</tr>
</table>

**Guides:** [MapLibre GL JS code on a 3D globe](https://www.ortho-earth.com/docs/from-maplibre) · [Coming from CesiumJS](https://www.ortho-earth.com/docs/from-cesium) · [Equal Earth on the GPU](https://www.ortho-earth.com/docs/equal-earth)

### Why V2

- **Always a globe.** There is no flat Mercator mode to switch to or fall back on: orthographic and perspective are one continuum on a sphere (WGS84 ellipsoid optional), from the whole Earth down to street level. What you see at z2 and at z18 is the same model of the world. MapLibre's `projection` is read as "globe" whatever it says, and `renderWorldCopies` has nothing to copy.
- **MapLibre code runs on it.** `@ortho-earth/globe/maplibre` is a `maplibregl` namespace: style.json, expressions, sources (MVT · MLT · PMTiles · GeoJSON · raster · raster-dem · image · video · canvas), `addLayer`/`setPaintProperty`/`queryRenderedFeatures`, paint transitions, light, sky and fog, camera API (`FreeCameraOptions`, padding, constrain), Markers, Popups, Controls, and typings (`maplibre.d.ts`). The gate is MapLibre's own example gallery: of the 137 scorable official examples, 91 give the same picture, 43 the same answer and 3 run (none fail to run; graded on `@ortho-earth/globe` 2.4.0). The ledger is [`packages/globe/maplibre-compat.md`](packages/globe/maplibre-compat.md); the gallery with every example's source, match score and a Run button is [www.ortho-earth.com/maplibre/](https://www.ortho-earth.com/maplibre/).
- **CesiumJS code runs on it, too.** `import * as Cesium from "@ortho-earth/cesium"` gives CesiumJS's names (Viewer, Camera, entities, data sources, clock, 3D Tiles, picking); everything that does not draw is Cesium's own code, and the drawing is the Ortho Earth globe. Of 304 graded Sandcastle examples, 264 give the same picture and 40 the same answer (none only run, none fail to run; `@ortho-earth/cesium` 0.3.1). Every pair side by side: [www.ortho-earth.com/sandcastle/](https://www.ortho-earth.com/sandcastle/).
- **Made to work with AI agents.** Agents already know the MapLibre and CesiumJS APIs it speaks, so code they write from memory runs. [`start.md`](https://www.ortho-earth.com/start.md) is a recipe for people and agents whose every step is tested against the published packages; no API key or account is needed; `map.supports()` / `map.capabilities()` let an agent check instead of guess; and [`llms.txt`](https://www.ortho-earth.com/llms.txt), [`llms-full.txt`](https://www.ortho-earth.com/llms-full.txt) and [`facts.json`](https://www.ortho-earth.com/facts.json) carry the current version and numbers, rebuilt at every deploy. An [MCP server](packages/mcp/README.md) (`https://www.ortho-earth.com/mcp`, or `npx -y @ortho-earth/mcp`) lets an agent look these up as tools: facts, the tested recipe, per-example compatibility, API declarations, doc search.
- **Extension points, one shape.** Every extension is `definePlugin({ name, install(map, opts) })`, installed with `map.use(plugin)`. Plugins register into `map.registry` (data kinds, gadgets, tile formats, light types, clouds, post-process passes, handlers, texture transcoders), and `map.supports(key)` / `map.capabilities()` answer honestly what is built in, what a plugin renders, and what is only accepted as a spec. Handbook: [`packages/globe/PLUGINS.md`](packages/globe/PLUGINS.md); the ledger of extension points is `maplibre-compat.md` §9.
- **Equal-area tiles of its own.** Its own data — the OpenStreetMap base map, elevation, buildings, Sentinel-2 imagery, and the Moon, Mars, Mercury and Venus — is cut into [EqualTiles](https://equaltiles.org) (HEALPix × ellipsoid: every tile of a level has the same area on the ellipsoid, and the poles are tiled like the equator) and drawn as it is, with no Mercator in between. EqualTiles is an open specification and data set of its own: [spec](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/SPEC.md), [data](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/DATA.md).
- **WebGPU first, WebGL2 always.** Shadows, ambient occlusion, clipping planes and atmospheric scattering on WebGPU; the same map, minus those, on WebGL2.
- **Reads the formats you already have.** 3D Tiles (b3dm · i3dm · pnts · cmpt · glb), I3S, COPC point clouds, quantized-mesh and raster-dem terrain, COG, WMS/WMTS, CZML/KML/GPX, GeoParquet, FlatGeobuf, Shapefile, GeoPackage, File Geodatabase, MVT and MLT — in the browser, with no server of your own ([`geopbf`](packages/geopbf): 18 formats in, 14 out).
- **Data layers without a second engine.** `map.addData(array, { kind, getPosition, getColor, … })` takes an array or GeoJSON with accessor functions: points, arcs, polygons, paths, columns and trips, with GPU range filters, brushing and masks. `map.addH3` / `addCells` (grid · geohash · quadkey · S2) / `addContour` / `addScreenGrid` bin points into cells, isolines and screen grids. deck.gl's `MapboxOverlay` and MapLibre-style custom layers (in the render worker, occluded by terrain and buildings) and three.js modules ride on the same camera.
- **Analysis built in.** Sun shadows and shadow hours, viewshed, line of sight, profiles, clipping, measurement, `sampleTerrain`, sun and moon position. 26 UI languages.
- **React, if you want it.** [`@ortho-earth/react`](sdk/react): `<Globe>`, `<Source>`, `<Layer>`, `<Data>`, `<Marker>`, `useGlobe`, `useGlobeEvent`.

### Limits of V2

- **Browsers.** A browser that has WebGPU starts on it: desktop Chrome and Edge, Safari on macOS, iOS and iPadOS, and Chrome on Android (macOS, Windows, iOS, iPadOS and one Android tablet, Mali-G615, checked on real devices). Android drivers vary: one entry-level phone once showed a silent black base map on WebGPU, which the engine cannot detect, so if the map goes black, add `?gl2=1`. Where WebGPU is missing, fails to start or shows no picture in a way the engine can see, the map restarts on WebGL2 by itself. `?gl2=1` forces WebGL2 and `?gpu=1` forces WebGPU. [www.ortho-earth.com/check/](https://www.ortho-earth.com/check/) shows which path your device takes, with its GPU and a draw test, as a report you can copy (nothing is sent).
- **WebGPU only.** Shadows, ambient occlusion, clipping planes, atmospheric scattering and the `setPostChain` effects (`ssr`, `contactShadow`, `heightFog`, `godRays`, `rain`, `toon`). On WebGL2 they do nothing; the map itself is the same.
- **Not built, on purpose.** No flat Mercator mode (the flat world map is Equal Earth), no native mobile SDK, no conversion or tile server.
- **Not the same picture yet.** MapLibre: 46 of 137 graded examples ([/maplibre/](https://www.ortho-earth.com/maplibre/), ledger [`maplibre-compat.md`](packages/globe/maplibre-compat.md)). CesiumJS: 40 of 304 ([/sandcastle/](https://www.ortho-earth.com/sandcastle/)). Each one shows its score next to the original.
- **License.** GPL-3.0 for the engine; see [License](#license).

### Quick start with V2

```
npm i @ortho-earth/globe
```

```js
import { createGlobe } from "@ortho-earth/globe";

const map = await createGlobe({ target: "#map", view: "#3/20/140" });
map.flyTo({ center: [139.767, 35.681], zoom: 14, pitch: 60 });
```

Or keep your MapLibre code as it is:

```js
import * as maplibregl from "@ortho-earth/globe/maplibre";

const map = new maplibregl.Map({ container: "map", style: "https://demotiles.maplibre.org/style.json", center: [139.77, 35.68], zoom: 3 });
```

For Japan, [`@ortho-earth/japan`](sdk/japan) is a self-contained bundle of the same engine plus the Japan region pack (GSI vector tiles, DEM, PLATEAU buildings, POI, search).

**Upgrading from 1.x?** 2.0 removes the aliases and internal import paths that 1.x kept for compatibility. [`MIGRATION.md`](MIGRATION.md) lists every change, old → new, per package (in Japanese).

</details>

## Repository layout

V3 lives on its own in [`v3/`](v3) ([README](v3/README.md), [design](v3/docs/design.md), [API](v3/docs/api.md), in Japanese), separate from V2. [`video/`](video) makes its films. Everything below is V2.

The V2 monorepo is one npm workspace (`packages/*`, `sdk/*` and `apps/*`). Parts are arranged in four layers, hard at the top and soft at the bottom, with the SDKs beside them in `sdk/` ([`LAYERS.md`](LAYERS.md)):

| Layer | Where | What |
|---|---|---|
| core | [`packages/ortho-core`](packages/ortho-core) (`@ortho-earth/core`) | Rendering, camera, projection, Gint, overlay contract. Knows no region |
| globe | [`packages/globe`](packages/globe) (`@ortho-earth/globe`) | The globe host: boot, world layers, region-independent gadgets, the MapLibre face, plugins, SDK types, gates |
| region pack | [`packages/jp`](packages/jp) (`@ortho-earth/jp`), [`packages/nl`](packages/nl) (`@ortho-earth/nl`) | A region's declaration (terrain, buildings, basemap, rasters, search, POI, rail) and the parts only that region needs. [`packages/regions`](packages/regions) is the switch that picks one; the packs never know each other |
| apps | [`apps/*`](apps) | Shells. `japan` = globe + jp pack + Japanese UI; `world`, `equal`, `census2020`, `solar`, … |
| sdk | [`sdk/*`](sdk) | SDKs and standalone tools for outside users: `@ortho-earth/japan` (the Japan SDK bundle), React bindings, KTX2, Google 3D Tiles, Google Maps API on MapLibre, scene and splat plugins, `glbconv` |

Region names never appear in core or globe code (the `verify:regionless` gate counts them). Apps without a region load the shared engine from a versioned, immutable URL (`www.ortho-earth.com/globe/engine/<hash>/`); the Japan apps are two-stage: shared engine + their own bundle with `orthoJapan` and the jp pack.

Design notes and plans for contributors (the fallback ladder, the Gint draw spec, performance plans) live in [`docs/`](docs).

### Packages

| Package | Version | License | What it is |
|---|---|---|---|
| [`@ortho-earth/core`](packages/ortho-core) | 2.5.1 | GPL-3.0-or-later | Spherical vector-tile rendering engine shared by every ortho app |
| [`@ortho-earth/globe`](packages/globe) | 2.5.1 | GPL-3.0-or-later | The 3D globe: `createGlobe()`, MapLibre-shaped API, plugins, data layers, analysis |
| [`@ortho-earth/jp`](packages/jp) | 0.0.1 (private) | GPL-3.0-or-later | Japan region pack |
| [`@ortho-earth/nl`](packages/nl) | 0.0.1 (private) | GPL-3.0-or-later | Netherlands region pack (3D Basisvoorziening buildings, basemap, elevation) |
| [`@ortho-earth/regions`](packages/regions) | 0.0.1 (private) | GPL-3.0-or-later | Region switch (`orthoJapan`): the globe plus the region chosen by URL (Japan or the Netherlands) |
| [`@ortho-earth/equal`](packages/equal) | 0.0.1 (private) | GPL-3.0-or-later | Equal Earth world map (`createEqual`), shared by `/equal/`, `/globe/` and `/japan/` through the shared engine |
| [`@ortho-earth/h3`](packages/h3) | 0.2.0 | GPL-3.0-or-later | H3 cells, binning and `map.addH3()` |
| [`@ortho-earth/tile-formats`](packages/tile-formats) | 0.2.0 | GPL-3.0-or-later | Format plugins loaded on demand: MLT tiles, LAZ records for COPC |
| [`@ortho-earth/ephem`](packages/ephem) | 1.4.0 | GPL-3.0-or-later | Solar-system ephemeris, shared clock, SGP4/SDP4 satellites |
| [`geopbf`](packages/geopbf) | 2.3.1 | MIT | GeoPBF container + Gint topology; converts 18 GIS formats in the browser (workers + WASM) |
| [`geoedit`](packages/geoedit) | 0.4.1 | MIT | Topological GeoPBF editor on the sphere, mounted as a map gadget |
| [`altpbf`](packages/altpbf) | 1.2.0 | MIT | Binary elevation tiles: delta-coded SVarint grids, decoded straight into `Int16Array` |
| [`native-bucket`](packages/native-bucket) | 1.1.0 | MIT | Cloudflare R2 ⇄ browser IndexedDB bridge for heavy binary datasets |
| [`common`](packages/common) | 1.0.0 (private) | MIT | Small shared helpers |
| [`quiet-mono`](packages/quiet-mono) | 1.0.1 | GPL-3.0-or-later | Design kit (tokens and UI parts) shared by the ortho apps |
| [`world-data`](packages/world) | 2.0.0 (private) | CC BY-SA 4.0 (data) | Countries and territories (262) and landforms (~900) with names in 26 languages; sky names (constellations, Messier objects, Solar-System bodies, 2,023 lunar place names) in `sky/` |

`geopbf` and `altpbf` are also published to standalone repositories as read-only mirrors on each release.

### SDKs and tools

Published for outside users from [`sdk/*`](sdk).

| Package | Version | License | What it is |
|---|---|---|---|
| [`@ortho-earth/japan`](sdk/japan) | 2.0.2 | GPL-3.0-or-later | Self-contained Japan globe for any web page: the engine plus the Japan region pack, no API keys or servers |
| [`@ortho-earth/react`](sdk/react) | 0.1.0 | GPL-3.0-or-later | React bindings for the globe |
| [`@ortho-earth/google3d`](sdk/google3d) | 0.2.0 | GPL-3.0-or-later | Google Photorealistic 3D Tiles: API key and session handling plus attribution |
| [`@ortho-earth/gmaps`](sdk/gmaps) | 0.2.0 | GPL-3.0-or-later | Google Maps JavaScript API on MapLibre: a `google.maps` namespace (Map, Marker, InfoWindow, shapes, Data, geometry) for maplibre-gl or the globe; with an API key, Geocoder, Directions, Places and Street View are relayed to Google |
| [`@ortho-earth/leaflet`](sdk/leaflet) | 0.1.0 | GPL-3.0-or-later | Leaflet on MapLibre: an `L` namespace (map, marker, popup, tooltip, tileLayer / WMS, polyline, polygon, circle, geoJSON, controls) for maplibre-gl or the globe |
| [`@ortho-earth/ktx2`](sdk/ktx2) | 0.1.0 | GPL-3.0-or-later | KTX2 / Basis Universal texture transcoder for glb models and 3D Tiles |
| [`@ortho-earth/scene`](sdk/scene) | 0.2.0 | GPL-3.0-or-later | Instanced meshes, billboards and 3D text as `map.addData` kinds |
| [`@ortho-earth/splat`](sdk/splat) | 0.8.1 | GPL-3.0-or-later | Gaussian splats (`.ply` / `.splat` / `.spz` / `.ksplat` / `.sog`, and 3D Tiles with `KHR_gaussian_splatting`) as a `map.addData` kind: WebGPU renderer with spherical harmonics, GPU sort and LoD, files read in a worker, WebGL2 fallback |
| [`@ortho-earth/voxel`](sdk/voxel) | 0.6.3 | GPL-3.0-or-later | Voxel grids (box or longitude × latitude × height region, scalar or RGBA, and 3D Tiles with `EXT_primitive_voxels`) as a `map.addData` kind: ray-marched as a volume, blocks or isosurface, with slicing, scene depth and picking; WebGPU (shared device and depth) or WebGL2 |
| [`@ortho-earth/cesium`](sdk/cesium) | 0.3.1 | GPL-3.0-or-later | CesiumJS API on ortho-earth: a `Cesium` namespace (Viewer, Camera, entities, data sources, clock, 3D Tiles, picking) drawn by `@ortho-earth/globe`; math, time, Entity/Property and CZML parsing come from `@cesium/engine` unchanged |
| [`glbconv`](sdk/glbconv) | 0.3.0 | MIT | GLB to other 3D formats, browser and Node |

### Apps

Every page under `apps/*` is a shell over the packages above. The ones that are public today:

| URL | App | What it shows |
|---|---|---|
| [/japan/](https://www.ortho-earth.com/japan/) | `apps/japan-map` (served by `apps/japan-host`) | The flagship: Japan from public data only (GSI, PLATEAU, JAXA). Also `/japan/terrain`, `/japan/parks`, `/japan/models`, `/japan/onsen`, `/japan/pointcloud`, `/japan/fireworks`, `/japan/scene`, `/japan/tellus`, `/japan/geoedit` (each page is its own folder under `apps/`) |
| [/globe/](https://www.ortho-earth.com/globe/) | `apps/globe-map` (served by `apps/globe-host`) | The world globe. `/globe/physical` (landforms), `/globe/parks` (US national parks), `/globe/sats`, `/globe/clouds`, `/globe/hex` (population in H3), `/globe/arcs`, `/globe/clock`, `/globe/voxel`, `/globe/splat`, `/globe/?start=equal` (Equal Earth) (each page is its own folder under `apps/`) |
| [/globe/engine/](https://www.ortho-earth.com/globe/engine/current.json) | `apps/engine` | The shared engine: one versioned build of `@ortho-earth/globe` and the modules two or more apps use, loaded by URL |
| [/globe/quakes/](https://www.ortho-earth.com/globe/quakes/) | `apps/quakes` | World earthquakes since 1967 at their true hypocenter depth (data: `apps/quakes-mirror` + USGS, fetched by the browser) |
| [/world/](https://www.ortho-earth.com/world/) | `apps/world` | Nations of the world as cards |
| [/equal/](https://www.ortho-earth.com/equal/) | `apps/equal` | Equal Earth world map with choropleths |
| [/yokohama/](https://www.ortho-earth.com/yokohama/) | `apps/yokohama` | Yokohama digital twin for citizens: PLATEAU 3D city, disaster risk, transport, walking routes |
| [/quiz/](https://www.ortho-earth.com/quiz/) | `apps/quiz` | Geography quiz on the globe |
| [/japan/census2020/](https://www.ortho-earth.com/japan/census2020/) | `apps/census2020` | Japan's 2020 census, small-area statistics and risk zones |
| [/solar/](https://www.ortho-earth.com/solar/) | `apps/solar` | The planets and their moons, now and replayed over time |
| [/himekuri/](https://www.ortho-earth.com/himekuri/) | `apps/himekuri` | Daily calendar with sunrise, sunset, twilight and the Moon. Owns the npm package [`himekuri`](apps/himekuri/lib) (2.0.0, MIT, tear-off calendar and world-clock SVG widgets) |
| [/nl/](https://www.ortho-earth.com/nl/) | `apps/ortho-nl` | The Netherlands from 3DBAG |
| [/geopbf/](https://www.ortho-earth.com/geopbf/) | `apps/geopbf-demo` | Drop a GIS file, check it on the globe, write it in another format |
| [/gishub-jp/](https://www.ortho-earth.com/gishub-jp/) | `apps/gishub-jp` | Japan's open GIS data: view and convert |
| [/](https://www.ortho-earth.com/) | `apps/www` | The V3 homepage, the V2 homepage at `/v2/` (demo cards), the `/maplibre/` gallery and `/docs/` |

`apps/uploader` (bakes data and puts it in the bucket), `apps/account` (per-user file storage Worker), `apps/quakes-mirror` (a Worker that mirrors the USGS feed) and `apps/sats-mirror` (a Worker that redirects the old satellite-data URL) are internal.

## Development

Node 22.18 or newer and npm; `npm install` at the root installs every workspace, `npm test` runs every Node-only suite, `npm run dev:www` starts the top page.
Merges to `main` deploy automatically (engine and apps through GitHub Actions on a self-hosted GPU runner, `www.ortho-earth.com` through Cloudflare Pages).

The full guide (running and building, every test and browser suite, deploy order, npm release, data) is [`docs/development.md`](docs/development.md).
Architecture: [`docs/architecture.md`](docs/architecture.md) · apps and URLs: [`docs/apps.md`](docs/apps.md) · all contributor docs: [`docs/`](docs).

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Questions go to [Discussions](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/discussions).
Because Ortho Earth is also offered under a commercial license, contributors sign a short [CLA](CLA.md) on their first pull request.
If Ortho Earth is useful to you, you can support its development through [GitHub Sponsors](https://github.com/sponsors/kenjiyoshidahome2026-bit).

## Contributors & Acknowledgments

This project is fully engineered and conceptualized by Kenji Yoshida.
I also acknowledge the invaluable support of my AI collaborators:

- **Claude** (Anthropic) & **Gemini** (Google) - AI Collaborators for architectural ideation, coding, and technical writing.

## License

- Ortho Earth V3 (`v3/`, `@ortho-earth/v3`): **GPL-3.0-or-later**
- Native parts for Android and iPhone (`native/`): **GPL-3.0-or-later**
- Engine, apps & SDKs (`@ortho-earth/core`, `@ortho-earth/globe`, `@ortho-earth/jp`, `@ortho-earth/nl`, `@ortho-earth/regions`, `@ortho-earth/equal`, `@ortho-earth/h3`, `@ortho-earth/tile-formats`, `@ortho-earth/ephem`, `quiet-mono`, `apps/*` except `apps/world`, `sdk/*` except `glbconv`): **GPL-3.0-or-later**
- Data formats & utilities (`geopbf`, `geoedit`, `altpbf`, `glbconv`, `native-bucket`, `common`, `himekuri`, `apps/world`): **MIT**
- Data package (`world-data`, including its `sky/` names): **CC BY-SA 4.0** (lunar place names from USGS are public domain)

The root [`LICENSE`](LICENSE) is the GPL-3.0 text that covers most of the repository; every package and app carries its own `LICENSE` file.

For commercial use without GPL obligations, a separate commercial license is available — contact kenji.yoshida.home.2026@gmail.com.

Pictures at the top of this page are drawn by V3. Earth and Saturn: Solar System Scope (CC BY 4.0). Maps: © OpenStreetMap contributors, Natural Earth. Loop bridge: Shizuoka Prefecture, VIRTUAL SHIZUOKA (CC BY 4.0). Population: Kontur (CC BY 4.0). Earthquakes: USGS. Satellites: CelesTrak.
