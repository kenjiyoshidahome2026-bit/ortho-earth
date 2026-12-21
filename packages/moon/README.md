# @ortho-earth/moon

The Moon, with real elevation, in one call: EqualTiles HEALPix bundles (LOLA/SLDEM elevation + shadow-free colour), hillshade,
IAU place names in 26 languages, real-time sunlight and earthshine, near/far-side buttons and a date-time setter.
Built on [`@ortho-earth/globe`](../globe).

```js
import { createMoon } from "@ortho-earth/moon";

const moon = await createMoon({
	target: "#map",
	attribution: {                       // the credit lines at the bottom right — supplied by you
		dem: "LOLA: NASA LRO LOLA Team · SLDEM2015: NASA/JAXA (Barker et al. 2016)",
		color: "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)",
	},
	time: new Date("1969-07-20T20:17Z"),  // or "now" (default: follows real time)
});
moon.showNear();                          // the face seen from Earth at that moment (libration included)
moon.flyTo(-11.36, -43.31, 5);            // Tycho
moon.on("time", t => console.log(new Date(t)));
moon.setLight(false);                     // evenly lit: the far side and the night side become visible
```

**Build with the Moon's shape.** The engine fixes its ellipsoid when the app is built. In Vite:

```js
define: { __ORTHO_ELLIPSOID__: JSON.stringify("Moon"), __HPX_AUTHALIC__: "true" }
```

Without this the sphere, the scale bar and the distances are the Earth's.

## Options (all optional)

| option | default | |
|---|---|---|
| `target` | `"#map"` | element or selector |
| `attribution` | none | HTML; string, or `{ dem, color, names }`. Only these are shown (the engine's Earth and star-map credits are left out) |
| `dem`, `color` | `https://tiles.equaltiles.org/moon-dem/`, `…/moon-color/` | bundle folders (`index.json` + `face{f}.pmtiles`) |
| `lang` | page language (`?lang=` → browser) | UI and place names; 26 languages, English fallback |
| `view` | `"#2/0/0"` | `"#z/lat/lon"` or `{ center: [lon, lat], zoom }` |
| `time` | `"now"` | `Date`, ms or `"now"`; a set time stays fixed (no fast-forward) |
| `light` | `true` | real sunlight + earthshine; `false` = fixed hillshade, evenly lit |
| `urlState` | `false` | read/write the view and `t=` in `#`, and `?light=0` (for a stand-alone page) |
| `names` | `true` | IAU names (2,023); Tycho is always shown and never yields |
| `shade` | `0.9` | hillshade strength 0..1 (0 = none) |
| `gain`, `earthshine` | `2.5`, `0.09` | day-side boost / night-side earthshine at full Earth |
| `resident`, `prefetch` | `0`, `2` | elevation order kept in memory / read ahead (`null` = off) |
| `ui` | all `true` | `{ nearFar, dateTime, lightSwitch, scale, readout }` |
| `globe` | — | extra `createGlobe` options (override) |

## Handle

`map` (the globe map), `getTime()`, `setTime(date | ms | "now")`, `getLight()`, `setLight(on)`, `light(t?)`,
`showNear()`, `showFar()`, `flyTo(lon, lat, zoom?)`, `subEarthPoint(t?)`, `on("time" | "light" | "view", cb)` → unsubscribe,
`destroy()`.

## Pieces

`moonLight(t)` (sun/Earth direction in the body frame, Earth's phase, sub-solar and sub-Earth points),
`moonOrientation(date)` (IAU 2009 with the periodic terms E1–E13), `subEarthPoint`, `subSolarPoint`, `sunAzAlt`, `antipode`,
`moonNames(lang)` + `moonNameLayers(source)`, `moonColorPort(base, maxOrder, attribution)`.

## Languages

UI strings are English keys in `i18n/pages/moon.json` (26 languages). After editing: `npm run i18n:build -w @ortho-earth/moon`;
`npm run verify:i18n -w @ortho-earth/moon -- --strict` fails on a missing translation.

## License

GPL-3.0-or-later ([LICENSE](LICENSE)). A commercial license is available: contact kenji.yoshida.home.2026@gmail.com.
