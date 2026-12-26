# unmap-equaltiles

The EqualTiles version of the UNMAP viewer — **experimental**. A separate page from `apps/unmap` (which is unchanged). Served at `www.ortho-earth.com/unmap-equaltiles/` by its own Worker (`ortho-unmap-equaltiles`, `wrangler.toml`), unlisted and `noindex`, like unmap.

The difference from unmap: the OSM basemap is not read from the Mercator planet PMTiles. It is read from **EqualTiles** — HEALPix NESTED equal-area tiles, one PMTiles archive per base face (N0–N3, E0–E3, S0–S3 = `face0`…`face11`; PMTiles z = Norder, x = ix, y = iy; `docs/design/healpix.md` §5) — and drawn in HEALPix as is, through the globe option `equalTiles` (the same path as `?hpxvt=only`). The tiling rules are the [EqualTiles specification](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/SPEC.md) (<https://equaltiles.org>).

| Data | Default URL | Notes |
|---|---|---|
| EqualTiles (OSM) | `https://api.ortho-earth.com/bucket/GIS/hpx/osm-world/` | A directory with `index.json` and `face{f}.pmtiles`. Layers `earth` (land, Norder 4–9), `water`, `roads`, `buildings` (Norder 12 only); Norder 4–12. ODbL. |
| EqualTiles elevation | `https://api.ortho-earth.com/bucket/GIS/hpx/dem-world/` | Terrain, hillshade and hypsometric tint (color-relief, land only). A directory with `index.json` and `face{f}.pmtiles` (`hpxd` = difference from the parent tile; Norder 2–9 worldwide, Norder 10 where the archive has it). Read by `createHpxDem` in `@ortho-earth/core`; the attribution shown comes from `index.json`. |
| GEL terrain | `https://data.source.coop/smartmaps/gel/gel.pmtiles` | Only with `?gel=1` (or `?gel=<url>`): the Mercator raster DEM, as in unmap. |

URL parameters:

- `?tiles=<url>` points at another EqualTiles directory (https, or http on localhost / the same origin). It must hold `index.json` next to the face archives.
- `?demtiles=<url>` points at another EqualTiles elevation directory. `?gel=1` goes back to GEL (`?gel=<url>` for another GEL archive).
- `?hypso=<0..1>` sets the opacity of the hypsometric tint drawn from EqualTiles elevation (`0` turns it off). The tint is shown up to z12 only, because it is drawn above roads and buildings.
- `?hpxworld=0` draws the zoomed-out globe with the engine's standard earth colours instead of the EqualTiles hypsometric picture.
- `?shade=<0..1>`, `?dpr=<n>`, `?status=0`, `?gl2=1`, `?debug=1`, `?online=0` work as in unmap.

How it draws:

- Road corrections: `road-fixes.json` lists single roads whose class is wrong in the OSM data. `HPX_AUTHALIC=1 node packages/ortho-core/scripts/road-fix-bundle.mjs --base=<base tiles URL> --fixes=apps/unmap-equaltiles/road-fixes.json --out=<dir>` makes a small overlay with the corrected `roads` layer of just those finest-level tiles, and the page reads it over the base map (`?roadpatch=0` turns it off). Rebuild it whenever the base archive is re-uploaded. Once OSM itself is fixed, the script stops with "0 lines match": drop that entry.
- Buildings: a building that carries `height` (metres; from OSM `height`, or `building:levels` × 3 m) is extruded to it, and `min_height` lifts its underside. The others stand at 10 m. The archive on R2 baked on 2026-11-29 has no heights yet; they appear once it is re-baked.
- Below MapLibre z5.5 the base of the globe is a hypsometric picture made from EqualTiles elevation: the 12 base faces (Norder 0, 512² each) are coloured with the same ramp as the tint above and pasted on the sphere in HEALPix face coordinates — no latitude/longitude or Mercator resampling (`equalTiles.hypso`, `docs/design/healpix.md` §9; WebGPU only). Borders, lakes and names at low zoom still come from the engine's world band (Natural Earth). `?hpxworld=0` (or WebGL2) goes back to the engine's standard earth colours. Above z5.5, EqualTiles.
- The sea is the background colour; EqualTiles has no sea polygons. Land is the `earth` layer. Tiles finer than Norder 9 carry no `earth`, so the land of their Norder 9 ancestor is drawn beneath them (`underlay` in `@ortho-earth/core/healpix-vt-flow`).
- Buildings stand up when the view is tilted (one height, the tiles carry none). Names along roads, railways and rivers come from the tiles. There is no place-name layer in the tiles; country and city names at low zoom come from the engine (`worldContent`).

Equal Earth and saving cells (2026-12-04):

- **Equal Earth**: the same component and basemap as `/globe-map` (`map.gadget.equal`): the button opens the flat map from the globe frame and folds back to the same view; the right-click menu has "Equal Earth centered here".
- **Saving cells to the device** (unmap's M2–M3 on EqualTiles): the Data card's "Save area around me" / "Choose cells on map" opens Equal Earth with the Norder 6 HEALPix cells drawn on it (about 100 km across, equal area). Tap a cell to add or remove it (up to 100); 1 / 3×3 / 5×5 place a block around the centre; cells already saved are green. The sheet estimates the exact size from the archives' directories (map detail up to Norder 12, terrain up to the elevation archive's finest order) and lowers the map detail when one save would pass 1.5 GB.
- Saving cuts only the chosen cells' ancestors and descendants out of each face archive (`hpxCellRanges` in `@ortho-earth/core/pmtiles-extract` — a cell's descendants are one contiguous Hilbert range per order) for the map, green & places and elevation archives, and writes them to OPFS under `unmap-eqt/<osm|plus|dem>/face{f}-<id>.pmtiles`, with a copy of each `index.json` and, on the first save, a world overview (map Norder 4–5, elevation up to Norder 3 for all 12 faces). The save runs in a worker, survives closing the tab (Data card → Resume), and the saved areas are listed in `unmap-eqt/areas.json` (Show on map draws the cell outlines; Delete removes the files).
- Reading: the page adds the saved files to each archive URL as `#hpxlocal=…` (`@ortho-earth/core/hpx-local`). Every reader of EqualTiles (map tiles, terrain, hillshade, the zoomed-out hypsometric picture) then reads, per face, the device's cuts first and the online archive last, and falls back to the saved `index.json` when the network is down — so saved cells draw without a connection. `?online=0` reads only the device.

Also from unmap (M4–M5):

- **Place search** (`search.ts`, `places.ts`): when an area is saved, the worker reads the `places` layer of the saved "green & places" faces at their finest Norder and writes `unmap-eqt/places/<area id>.json`. The search box at the top searches only these indexes, so it gives the same answers with no connection. Deleting an area deletes its index.
- **Offline app** (`app-pack.ts`, `public/sw.js` → the shared Service Worker, `public/manifest.webmanifest`): the build writes `offline.json` (the list of built files) and the page stores them in the cache `oj-pack-unmap-equaltiles`, so the page itself opens offline and can be added to the home screen. Shown as "App offline" in the details.
- **Newer archives** (`versions.ts`): each saved area remembers the `made` of each bundle's `index.json`. When the online `made` differs, the Data card offers "Update all", which re-cuts every stale area with the same cells and Norder (old files first removed, so a cut never mixes versions).

```
npm run dev -w unmap-equaltiles     # http://localhost:5231/unmap-equaltiles/
npm run build -w unmap-equaltiles   # dist/site/unmap-equaltiles/
npm test -w unmap-equaltiles
```

- **WebGPU only** (2026-12-27): the page passes `webgpuOnly: true`, so it never switches to WebGL2 (`?gl2=1` has no effect here). Without WebGPU it shows a message and stops.
- **LoD3 buildings**: from z17 the page reads `buildings-lod3/index.json`, places the nearest one-building GLBs and hides the same buildings in the tiles. `?lod3=<URL>` reads another place, `?lod3=0` turns it off. A missing index changes nothing.

Checked in headless Chromium (dev server, WebGL2, local Range server, synthetic EqualTiles around Tokyo): land and bay, roads, river, pond at Norder 9; buildings and line names at Norder 12 with the land underlay; tilted view with extruded buildings; nothing drawn by EqualTiles below the world band.

Also: the place-name language button (Local or English; the bundles carry only `name` and `name:en`; `?names=en`, remembered), the large "Save my area" button shown until the first area is saved, and the Equal Earth of the cell picker uses the globe's EqualTiles hypso picture as its base, like the Equal Earth button.
