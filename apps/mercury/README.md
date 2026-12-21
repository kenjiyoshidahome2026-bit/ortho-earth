# mercury (experimental)

Mercury on EqualTiles: elevation from the USGS MESSENGER global DEM 665 m v2 (hpxd v3, tile Norder 1/3 × 512 px ≈ 610 m) and the MDIS enhanced-colour mosaic (tile Norder 0–4 × 256 px), on the 2439.4 km sphere. The "Earth side" button centres the sub-Earth point, so the disc shows the phase seen from Earth.
Built with `__ORTHO_ELLIPSOID__ = "MERCURY"`, so it never reads another body's bundle. Black sky; the atmosphere is not drawn.
Real sunlight follows the clock (`@ortho-earth/ephem` positions, IAU rotation); "Sunlight OFF" lights the whole globe evenly.

```
npm run dev -w mercury      # http://localhost:5242/mercury/ (bundles on R2: https://tiles.equaltiles.org/mercury-dem/ and mercury-color/)
```

`?dem=<url>` and `?color=<url>` point at other bundle folders (`index.json` + `face{f}.pmtiles`).
The bundles are made by `packages/ortho-core/scripts/bake-healpix-planet-faces.sh mercury …` (see `docs/design/healpix.md` §11–12).
