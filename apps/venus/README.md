# venus (experimental)

Venus on EqualTiles: elevation from the USGS Magellan global topography 4641 m v02 (hpxd v3, tile Norder 0/2 × 512 px ≈ 3 km, heights above the IAU 6051.8 km sphere, polar gaps interpolated) and the Magellan SAR mosaic (radar under the clouds, speckle-reduced and coloured by height, tile Norder 0–6 × 256 px ≈ 380 m). The "Earth side" button centres the sub-Earth point, so the disc shows the phase seen from Earth.
Built with `__ORTHO_ELLIPSOID__ = "VENUS"`, so it never reads another body's bundle. Black sky; the atmosphere is not drawn.
Real sunlight follows the clock (`@ortho-earth/ephem` positions, IAU rotation); "Sunlight OFF" lights the whole globe evenly.

```
npm run dev -w venus      # http://localhost:5252/venus/ (bundles on R2: https://tiles.equaltiles.org/venus-dem/ and venus-color/)
```

`?dem=<url>` and `?color=<url>` point at other bundle folders (`index.json` + `face{f}.pmtiles`).
The bundles are made by `packages/ortho-core/scripts/bake-healpix-planet-faces.sh venus …` (see `docs/design/healpix.md` §11–12).
