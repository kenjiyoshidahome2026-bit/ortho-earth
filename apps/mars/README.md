# mars (experimental)

Mars on EqualTiles: elevation from the USGS MOLA + HRSC blended DEM 200 m v2 (hpxd v3, tile Norder 1/3/5 × 512 px ≈ 212 m, heights above the MOLA areoid) and the Viking MDIM 2.1 colorized mosaic (tile Norder 0–6 × 256 px ≈ 212 m), on the IAU 2015 ellipsoid (3396.19 / 3376.20 km, authalic latitude). The "Day side" button centres the sub-solar point.
Built with `__ORTHO_ELLIPSOID__ = "MARS"`, so it never reads another body's bundle. Black sky; the atmosphere is not drawn.
Real sunlight follows the clock (`@ortho-earth/ephem` positions, IAU rotation); "Sunlight OFF" lights the whole globe evenly.

```
npm run dev -w mars      # http://localhost:5241/mars/ (bundles on R2: https://tiles.equaltiles.org/mars-dem/ and mars-color/)
```

`?dem=<url>` and `?color=<url>` point at other bundle folders (`index.json` + `face{f}.pmtiles`).
The bundles are made by `packages/ortho-core/scripts/bake-healpix-planet-faces.sh mars …` (see `docs/design/healpix.md` §11–12).
