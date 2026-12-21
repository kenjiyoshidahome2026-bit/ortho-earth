# moon (experimental)

The Moon on EqualTiles: elevation (hpxd v3, pixel order 15 ≈ 54 m, step 1 m) and shadow-free colour
(NASA SVS CGI Moon Kit, pixel order 12 ≈ 434 m) on the IAU sphere (R = 1737.4 km). Built with
`__ORTHO_ELLIPSOID__ = "Moon"`, so it never reads an Earth bundle. Black sky, no atmosphere.

By default the page reads the bundles from R2: `https://tiles.equaltiles.org/moon-dem/` (6.05 GB) and
`https://tiles.equaltiles.org/moon-color/` (21 MB), i.e. bucket `GIS/hpx/moon-dem` and `GIS/hpx/moon-color`,
put there with the uploader's "月の束" button (link the bakes as `bake-out/hpx/moon-dem` and `bake-out/hpx/moon-color`).

```
npm run dev -w moon                                        # http://localhost:5240/moon/ (R2)
MOON_DATA=~/Downloads/moon-data/out npm run dev -w moon    # then http://localhost:5240/moon/?data=/local/moon/ reads a local bake
```

`MOON_DATA` holds `dem-hpxd-pm/` and `color-o12-pm/` (each `index.json` + `face{f}.pmtiles`), served at `/local/moon/`.
`?data=<url>` points at such a place, `?shade=0..1` sets the hillshade strength, `?sun=azimuth,altitude` its light.
The bundles are made by `packages/ortho-core/scripts/bake-healpix-moon-{dem,color}.py` (see `docs/design/healpix.md` §10).

Credits: NASA LRO LOLA Team; NASA/JAXA SLDEM2015 (Barker et al. 2016); Barker et al. 2023 (PSJ 4:183); NASA SVS / LROC (NASA/GSFC/ASU).
