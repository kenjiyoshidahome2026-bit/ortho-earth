# Changelog

Release notes for the Ortho Earth npm packages. Each release also has a longer article on
ortho-earth.com and an entry on [GitHub Releases](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/releases).

## geopbf 2.3.1 — 2026-12-31

- **KML 2.3 output now follows the OGC schema.** KML 2.3 keeps the namespace of 2.2, so `kmzFile({ version: "2.3" })`
  writes `xmlns="http://www.opengis.net/kml/2.2" version="2.3.0"` (it wrote a `kml/2.3` namespace that no schema
  defines), puts sea-floor modes in `seaFloorAltitudeMode`, and orders the parts of `Style` as the schema asks.
- **KML input** accepts any namespace prefix, tags inside CDATA and comments, `seaFloorAltitudeMode`, and empty
  `<when/>` / `<coord/>`.

## geopbf 2.3.0 — 2026-12-30

- **Rings across the date line keep every vertex** when they are written uncut (`cut: false`, as geoedit does for its
  result and autosave). The clean-up step took the jump from 179 to -179 for a self-intersection and dropped points.
- **New commands** `equalparquet` and `equalsplit`, and the entry `geopbf/equalparquet`.

## 2.5.1 — 2026-12-01

**@ortho-earth/globe 2.5.1 · @ortho-earth/core 2.5.1** (also geopbf 2.2.0 and geoedit 0.4.1). Same API as 2.5.0,
plus new options.

```
npm i @ortho-earth/globe@2.5
```

- **KML 2.3 (OGC).** geopbf reads the `kml/2.3` namespace and the 2.2 `gx:` extensions the same way: Track and
  MultiTrack become lines with a per-point `time`, heights go to `ele` with `altitudeMode` and `extrude`, Model becomes
  a point, GroundOverlay `LatLonBox` / `LatLonQuad` becomes a polygon (a KMZ image comes along as `@image`), TimeStamp →
  `time`, TimeSpan → `begin` / `end`, nested Folders → `folder`, and Style / StyleMap colours become simplestyle
  properties. Writing keeps KML 2.2 + `gx:` by default; `kmzFile({ version: "2.3" })` writes OGC KML 2.3 without
  `gx:`. Comments, `Tour` and `Update` no longer produce features.
- **KML on the globe.** A dropped `.kml` / `.kmz` with a Track plays back on the time bar, its Style colours are used,
  GroundOverlay images are draped, and a `Tour` shows a "▶ Play tour" button that plays it as a scene script (moving
  the mouse shows a stop button for 3 s).
- **Terrain outside Japan with an external DEM** no longer goes to JAXA's AW3D30 archives for cells the DEM covers (in
  Europe the zip could not be range-read and was pulled whole into memory); inside Japan the fine elevation is read
  from the bucket without JAXA's index.
- **PMTiles opens faster and recovers.** No probe read, duplicate reads are merged, 12 requests at once, ranges are
  fetched `no-store` (parallel ranges were serialized by the browser cache), and a failed header or directory read is
  no longer kept, so the next request tries again.
- **WebGPU: cheaper terrain heights** for lines, fills and buildings (one elevation layer per vertex away from the
  window edges, grid-quantised lookups).
- **equal ↔ globe.** The equal-area view opens as an overlay again on every device (`?lowmem=1` opens it as its own
  page); a warm reload no longer creates a huge drawing buffer for a moment.
- **Experimental, off by default:** HEALPix elevation and vector tiles (`?hpx=1`, `?hpxvt=`), EqualTiles.

## 2.5.0 — 2026-11-24

**@ortho-earth/globe 2.5.0 · @ortho-earth/core 2.5.0** (also @ortho-earth/splat 0.8.1).

```
npm i @ortho-earth/globe@2.5
```

- **Out of memory and GPU loss no longer end in a blank page.** A tab that was killed last time starts again in
  low-memory mode (a chip at the bottom left switches back). A lost GPU is handled in steps: reload, then reload in
  low-memory mode, then stop with a message; a device that loses the GPU right after drawing no longer reloads forever.
  WebGPU `GPUOutOfMemoryError` and failed buffer allocations in the page and the workers are caught. New:
  `map.on("error", e)` (MapLibre's name) with `{ error, kind, fatal, action }`.
- **Faster basemap on everyday devices** (measured on a 4 GB Mali tablet): line joins are built from the tangent at the
  joint instead of re-projecting the neighbours (Tokyo z12 basemap GPU 34 → 25–26 ms), basemap lines are simplified
  within 4 tile units (z12 line triangles 195k → 122k) and subdivided no finer than 1/128 of a tile side (z7 25 → 58
  fps), and low- and mid-tier devices cover the basemap with one-level-coarser tiles. GeoJSON lines over 20k edges use
  coarse sets (unmap's default view 42 → 60 fps), and their far-side edges are dropped in the vertex stage. The old ways stay
  behind `?linedbg=joinold`, `?linesimp=0`, `?linesubn=0`, `?tilepx=560`, `?ginttier=200000` and `?gintback=0`.
- **Tilt drag like MapLibre, if you want it.** `tiltDrag: "maplibre"` makes the right-button / Ctrl + drag and the
  two-finger vertical drag lower the pitch when dragging down, at MapLibre's speeds (0.8°/px bearing, 0.5°/px pitch).
  The default keeps the current direction. With the MapLibre-style `Map`, pass `ortho: { tiltDrag: "maplibre" }`.
  ([#1206](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/issues/1206))
- **3D Tiles memory per tileset.** `cacheBytes` and `maximumCacheOverflowBytes` (Cesium's names; default 512 MB + 512
  MB, 160 MB + 0 on low-memory devices) and `minSSE`. Gaussian splat tiles are counted by their GPU size (64 bytes per
  splat) instead of their compressed size, which let a tileset grow to about five times its budget.
- **Fixes:** ground classification with terrain painted nothing where the basemap had not written depth yet;
  `map.addData(cloud, { kind: "splat" })` threw for point cloud objects from `map.readPointCloud` and `handle.read()`;
  `.spz` files written by `@ortho-earth/splat` squashed positions beyond 2048 m onto the edge (the precision now drops
  automatically; new `spzFracFor`).
- **Same API as 2.4.** Everything is additive.

## mcp 0.1.0 — 2026-11-11

**@ortho-earth/mcp 0.1.0** — new: an MCP server, so AI agents can look Ortho Earth up instead of guessing.

```
npx -y @ortho-earth/mcp                      # local (stdio)
https://www.ortho-earth.com/mcp              # remote (Streamable HTTP)
```

- **Seven read-only tools, no key**: `get_facts` (version, packages, compatibility numbers), `get_started` (the tested
  recipe), `check_compat` (how each official MapLibre GL JS and CesiumJS example runs on the globe), `lookup_api` (the
  declaration from the published types), `search_docs`, `view_link` (a link to a place on the globe) and `list_apps`.
- **Always current**: answers come from files the site rebuilds on every deploy — `/facts.json`, `/llms-full.txt`,
  `/start.md`, and new `/compat.json` and `/ref/*.ts`.
- Listed in the official [MCP Registry](https://registry.modelcontextprotocol.io/) as
  `io.github.kenjiyoshidahome2026-bit/ortho-earth`. Setup for each client: [packages/mcp](packages/mcp/README.md).

## 2.4.2 — 2026-11-16

**@ortho-earth/globe 2.4.2 · @ortho-earth/core 2.4.2** (core has no changes; the two keep one version).

```
npm i @ortho-earth/globe@2.4
```

- **MapLibre shim: `map.remove()` now really stops the map.** A `map.on("render", fn)` listener started a
  requestAnimationFrame loop that `remove()` never cancelled, so a removed map kept firing `render` every frame, and an
  app that mounts and unmounts maps (deck.gl's `MapboxOverlay` listens to `render`) gained one endless loop per map.
  `remove()` now cancels the loop, drops every listener after the `remove` event, detaches the DOM listeners on the
  container and `window`, and discards queued calls; a map removed while still starting up destroys its engine as soon
  as it exists and never fires `load`. Calling `remove()` twice is harmless.
- **Same API as 2.4.1.**

## 2.4.1 — 2026-11-11

**@ortho-earth/globe 2.4.1 · @ortho-earth/core 2.4.1** (also @ortho-earth/cesium 0.3.1 and @ortho-earth/voxel 0.6.3).

```
npm i @ortho-earth/globe@2.4
```

- **Nearly caught up with CesiumJS.** All 304 Sandcastle examples now run and give Cesium's answer: same picture
  234 → 264, same answer 40, partly runs 0, does not run 0 (the whole gallery re-shot, v280). New: the globe's far
  side and a translucent globe (`backFaceCulling: false`, globe-interior), `scene.verticalExaggeration` on terrain,
  ground primitives lit like Cesium's and blended where they overlap, a box, cylinder or ellipsoid with a
  `heightReference` standing on the ground, voxel ellipsoid shells, terrain shadow casters, `debugColorizeTiles`, sky
  atmosphere HSB shift and fog density.
- **Then measured on phones.** On an iPhone XS (2018) and a Galaxy Tab A11+, the PLATEAU Chiyoda orbit and zoom run at
  the 60 fps screen limit ([日本語の記事](https://www.ortho-earth.com/docs/story-benchmark-mobile-jp)). What made it:
  plain 3D Tiles batches draw with a lighter shader (`?meshfast=0` is the old way), one-sided batches cull their back
  faces by default (`backFaceCulling: false` draws both sides), and the depth buffer is now reversed floating point,
  which brings early depth testing back (`?depth=log` is the old logarithmic depth).
- **Dynamic LOD.** While the camera moves, buildings lose detail before they are dropped, and the gaps are filled in the
  building colour at their foot. Close up, which buildings are thinned is decided by their size on screen (houses no
  longer vanish at /nl z20).
- **Basemap lines stay on the ground in deep tilt**: roads no longer drift away from the buildings.
- **MapLibre shim**: the canvas can take keyboard focus, and `panBy` works on tilted maps.
- **Same API as 2.4.0.** Everything is a fix or an addition.

## 2.4.0 — 2026-11-09

**@ortho-earth/globe 2.4.0 · @ortho-earth/core 2.4.0** (also @ortho-earth/cesium 0.3.0, @ortho-earth/voxel 0.6.2 and
glbconv 0.3.0). New: Unity and Unreal Engine plugins 0.1.0 (`plugins/`) and Minecraft worlds from `sdk/ortho-export`.

```
npm i @ortho-earth/globe@2.4
```

Release article: [English](https://www.ortho-earth.com/docs/story-v240) · [日本語](https://www.ortho-earth.com/docs/story-v240-jp)

- **Android on WebGPU.** Android starts on WebGPU like every other platform (checked on a 4 GB Mali-G615 tablet, where
  PLATEAU is faster than on WebGL2); `?gl2=1` stays the way back. A GPU check page: https://www.ortho-earth.com/check/
- **Faster on everyday devices.** Start-up draws the globe and terrain first and the other layers as their pipelines
  are ready (the freeze after the first frame 6.5–6.9 s → 1.0–2.1 s on the tablet). While the camera moves, low
  PLATEAU buildings (under 24 m) are skipped, buildings use a lighter index and pixel shader, and the terrain a coarser
  mesh, only when a frame takes over 40 ms; the full picture comes back when it stops. No URL writes during flights.
  On the tablet: Kyoto → Japan glide +36 %, Marunouchi → Rainbow Bridge +25–30 % per step.
- **Games.** Unity 6 and Unreal Engine 5.6+ plugins place an `ortho-export` folder (terrain, PLATEAU buildings with
  attributes, point clouds) and export back to a GLB whose anchor (`asset.extras.orthoEarth`) puts it in place on the
  globe; `map.model()` uses that anchor when no position is given. `ortho-minecraft` writes the same area as a Java
  world, a WorldEdit `.schem` or a Bedrock `.mcworld`, and reads builds back to an anchored GLB.
- **Closer to CesiumJS.** Sandcastle same picture 226 → 234 of 303, does-not-run 0: GroundPrimitive draped on the
  terrain, ClassificationPrimitive volumes classify 3D Tiles, Cesium's nearest-point tile distance for imagery
  (fog 56.6 → 95.0 %), 1 px entity outlines, path outline and glow, point outlines. MapLibre examples stay at
  91 / 43 / 3 / 0.
- **New options:** `powerPreference` (default `"high-performance"`), `map.readPointCloud` (sheets side by side, a
  point budget, class filter), `globe({ throttle })` for the mini globe.
- **Same API as 2.3.** Everything is additive. Visible changes: Android draws the WebGPU-only effects; buildings and
  terrain are lighter while the camera moves on slow frames (`?meshshed=0` and the other knobs restore the old way).

## geopbf 2.1.1 — 2026-11-03

Documentation only, no code change. npm cut the README at 64 KB, so its last lines (Upgrading from 1.x and the
License) were missing on npmjs.com; the long notes of §5.4 and §5.5 moved to `tiles-notes.md` and the README fits
again. The package description is shortened to npm's 255 characters.

## 2.3.0 — 2026-11-02

**@ortho-earth/globe 2.3.0 · @ortho-earth/core 2.3.0** (also @ortho-earth/cesium 0.2.0 and @ortho-earth/voxel 0.6.1)

```
npm i @ortho-earth/globe@2.3
```

Release article: [English](https://www.ortho-earth.com/docs/story-v230) · [日本語](https://www.ortho-earth.com/docs/story-v230-jp) ·
[GitHub Release](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/releases/tag/v2.3.0)

- **Closer to CesiumJS.** On Cesium's Sandcastle examples (303 graded, including those checked by eye): same picture
  190 → 226, same answers 107 → 77, runs-only 0, does-not-run 0. New for this: imagery split view, 3D Tiles edge
  visibility, Cesium's phong lighting for entities, 3D lines that stop at buildings, shadows from translucent 3D Tiles,
  globe clipping planes and limit rectangle, time-dynamic WMTS. Side by side: https://www.ortho-earth.com/sandcastle/
- **Closer to MapLibre GL JS.** On MapLibre's 139 official examples (137 graded) against MapLibre GL JS 6.11.2: same
  picture 85 → 91, same answers 40 → 43, runs-only 12 → 3, does-not-run 0. The MapLibre-compatible API now uses
  MapLibre's 36.87° vertical field of view, Mercator constraint, maxZoom 22 and flyTo/easeTo choreography; unproject on
  terrain walks the ray; terrain exaggeration applies to the centre and to queryTerrainElevation; custom layers on the
  globe use MapLibre's axes. Side by side: https://www.ortho-earth.com/maplibre/
- **New rendering effects (WebGPU).** `setPostChain` gains screen-space reflections (`ssr`: sea, wet ground, glass
  facades), `contactShadow`, `heightFog`, `godRays`, `rain` and `toon`, and a still camera now refines its picture over
  a few frames. They reuse the depth and normals the engine already had (SSR about 380 lines, the other five about 720,
  each added in a day). On WebGL2 they do nothing.
- **Same API as 2.2.** Everything is additive. One visible change: an `ssr` pass in `setPostChain` used to be stored
  only, and on WebGPU it now draws (the sea reflects by default).

## 2.2.0 — 2026-10-31

**@ortho-earth/globe 2.2.0 · @ortho-earth/core 2.2.0**. New packages: **@ortho-earth/cesium 0.1.0**,
**@ortho-earth/leaflet 0.1.0** and **@ortho-earth/gmaps 0.2.0**.

```
npm i @ortho-earth/globe@2.2
```

Release article: [English](https://www.ortho-earth.com/docs/release-2-2) · [日本語](https://www.ortho-earth.com/docs/release-2-2-jp) ·
[GitHub Release](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/releases/tag/v2.2.0)

- **CesiumJS code on the globe.** `import * as Cesium from "@ortho-earth/cesium"` gives CesiumJS 1.146's names.
  Everything that does not draw is Cesium's own code, and the drawing is the Ortho Earth globe. Across Cesium's
  297 scored Sandcastle examples (309 in all): same picture 23 → 190, same answers 120 → 107, runs-only 129 → 0,
  does-not-run 24 → 0. Every pair side by side: https://www.ortho-earth.com/sandcastle/
- **The engine learned it too**, all usable from the plain globe API: model lighting (sun, HDR, image-based light),
  shadows, clearcoat and KTX2; bloom, silhouettes, depth of field, lens flare and your own GLSL post stages;
  particles, clouds, clustering; terrain materials, ocean depths, a translucent globe and an underground camera;
  3D Tiles clipping by planes and polygons, imagery draped on 3D Tiles, I3S, point clouds, voxels, Gaussian splats,
  and custom shaders (GLSL on WebGL2, translated to WGSL on WebGPU).
- **Leaflet and Google Maps code, too.** `@ortho-earth/leaflet` (an `L` like Leaflet 1.9) and `@ortho-earth/gmaps`
  (`google.maps`; no Google key for the map, and with your key Geocoder, Directions, Places and Street View are
  relayed to Google). Guides: [From Leaflet](https://www.ortho-earth.com/docs/from-leaflet) ·
  [From Google Maps](https://www.ortho-earth.com/docs/from-google-maps)
- **Same API as 2.1.** Everything is additive; code written for 2.1 runs as is.

## 2.1.0 — 2026-10-23

**@ortho-earth/globe 2.1.0 · @ortho-earth/core 2.1.0** (also @ortho-earth/plugin-splat 0.5.0)

Release article: [English](https://www.ortho-earth.com/docs/release-2-1) · [日本語](https://www.ortho-earth.com/docs/release-2-1-jp) ·
[GitHub Release](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/releases/tag/v2.1.0)

- **Map text on the GPU.** Labels, road names, icons, shields, geojson symbol layers, cluster counts and star names
  are drawn from an SDF glyph atlas with WebGPU (default where WebGPU is available; Canvas2D on WebGL2; `?text=2d`
  forces the old path). Heaviest text scene ~20% faster; pixel difference vs. Canvas2D under 1%. Cluster circles,
  screen grid, CZML/GPX tracks, `line-gradient` and `line-pattern` also moved to the GPU.
- **MapLibre compatibility.** Across MapLibre's 137 scored official examples: same picture 66 → 79, same answers
  50 → 47, runs-only 21 → 11, does-not-run 0. Results: https://www.ortho-earth.com/maplibre/
- **Same API as 2.0**, with one rename: `map.gadget.cluster` layer ids changed from `clusters` / `unclustered-point`
  to `gadget-cluster-clusters` / `gadget-cluster-unclustered`.

## Earlier

See [GitHub Releases](https://github.com/kenjiyoshidahome2026-bit/ortho-earth/releases) and
[MIGRATION.md](MIGRATION.md) for 2.0.
