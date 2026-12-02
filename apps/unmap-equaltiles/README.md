# unmap-equaltiles

The EqualTiles version of the UNMAP viewer — **experimental**. A separate page from `apps/unmap` (which is unchanged). Served at `www.ortho-earth.com/unmap-equaltiles/` by its own Worker (`ortho-unmap-equaltiles`, `wrangler.toml`), unlisted and `noindex`, like unmap.

The difference from unmap: the OSM basemap is not read from the Mercator planet PMTiles. It is read from **EqualTiles** — HEALPix NESTED equal-area tiles, one PMTiles archive per base face (N0–N3, E0–E3, S0–S3 = `face0`…`face11`; PMTiles z = Norder, x = ix, y = iy; `docs/design/healpix.md` §5) — and drawn in HEALPix as is, through the globe option `equalTiles` (the same path as `?hpxvt=only`).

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
- `?shade=<0..1>`, `?dpr=<n>`, `?status=0`, `?gl2=1`, `?debug=1` work as in unmap.

How it draws:

- Buildings: a building that carries `height` (metres; from OSM `height`, or `building:levels` × 3 m) is extruded to it, and `min_height` lifts its underside. The others stand at 10 m. The archive on R2 baked on 2026-11-29 has no heights yet; they appear once it is re-baked.
- Below MapLibre z5.5 the base of the globe is a hypsometric picture made from EqualTiles elevation: the 12 base faces (Norder 0, 512² each) are coloured with the same ramp as the tint above and pasted on the sphere in HEALPix face coordinates — no latitude/longitude or Mercator resampling (`equalTiles.hypso`, `docs/design/healpix.md` §9; WebGPU only). Borders, lakes and names at low zoom still come from the engine's world band (Natural Earth). `?hpxworld=0` (or WebGL2) goes back to the engine's standard earth colours. Above z5.5, EqualTiles.
- The sea is the background colour; EqualTiles has no sea polygons. Land is the `earth` layer. Tiles finer than Norder 9 carry no `earth`, so the land of their Norder 9 ancestor is drawn beneath them (`underlay` in `@ortho-earth/core/healpix-vt-flow`).
- Buildings stand up when the view is tilted (one height, the tiles carry none). Names along roads, railways and rivers come from the tiles. There is no place-name layer in the tiles; country and city names at low zoom come from the engine (`worldContent`).

Not here yet (unmap's M2–M5): saving areas to the device, place search, and the offline app pack. They need an extractor that cuts EqualTiles by HEALPix cell instead of Mercator z8 boxes.

```
npm run dev -w unmap-equaltiles     # http://localhost:5231/unmap-equaltiles/
npm run build -w unmap-equaltiles   # dist/site/unmap-equaltiles/
npm test -w unmap-equaltiles
```

Checked in headless Chromium (dev server, WebGL2, local Range server, synthetic EqualTiles around Tokyo): land and bay, roads, river, pond at Norder 9; buildings and line names at Norder 12 with the land underlay; tilted view with extruded buildings; nothing drawn by EqualTiles below the world band.
