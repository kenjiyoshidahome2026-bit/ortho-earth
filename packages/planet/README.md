# @ortho-earth/planet

Mercury, Venus and Mars with real elevation, in one call: EqualTiles HEALPix bundles (hpxd elevation + colour),
hillshade, real-time sunlight (IAU rotation, `@ortho-earth/ephem` positions), near/far buttons and a date-time setter.
The same shape as [`@ortho-earth/moon`](../moon). Built on [`@ortho-earth/globe`](../globe).

```js
import { createPlanet } from "@ortho-earth/planet";

const mars = await createPlanet({
	body: "mars",                       // "mercury" | "venus" | "mars"
	target: "#map",
	attribution: { dem: "…", color: "…" },   // the credit lines at the bottom right — supplied by you
});
mars.showNear();      // Mars: the day side (sub-solar point). Mercury/Venus: the side facing Earth (shows the phase)
mars.setLight(false); // evenly lit
```

**Build with the body's shape.** The engine fixes its ellipsoid when the app is built. In Vite:

```js
define: { __ORTHO_ELLIPSOID__: JSON.stringify("MARS"), __HPX_AUTHALIC__: "true" }   // or "MERCURY", "VENUS"
```

| body | ellipsoid | elevation | colour | near side |
|---|---|---|---|---|
| mars | IAU 2015, 3396.19 / 3376.20 km | MOLA+HRSC 200 m (≈212 m), above the areoid | Viking MDIM 2.1 colorized (≈212 m) | sub-solar point |
| mercury | sphere 2439.4 km | MESSENGER 665 m (≈610 m) | MDIS enhanced colour (≈610 m) | sub-Earth point |
| venus | sphere 6051.8 km | Magellan 4.6 km (≈3 km) | Magellan SAR radar, speckle-reduced and coloured by height (≈380 m) | sub-Earth point |

Options are those of `createMoon` without place names and earthshine (`night` sets the night-side brightness, default 0.02).
Bundles default to `https://tiles.equaltiles.org/<body>-dem/` and `<body>-color/`. No place names yet.
