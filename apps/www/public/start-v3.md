# Build with Ortho Earth V3

A step-by-step recipe for putting the Ortho Earth V3 globe in your own web page, for people and for AI coding agents alike.
An automated test installs the package into an empty project and runs the code blocks below exactly as they are written.

- No API key and no account. The map data (streets, terrain, place names, 3D buildings) is read by the visitor's browser.
- The hosted map data may be read from any website, on the terms in [Use of the hosted map data](#use-of-the-hosted-map-data).
- WebGPU only. Browsers without WebGPU get an error your page can show (step 6). If you must support them, use V2: https://www.ortho-earth.com/start.md
- License: GPL-3.0-or-later (a commercial license is available: kenji.yoshida.home.2026@gmail.com).

## 1. Create a project

Requirements: Node.js 20.19+ or 22.12+.

```bash
npm create vite@latest my-earth -- --template vanilla --no-interactive
cd my-earth
npm install
npm install @ortho-earth/v3
```

## 2. Add the Vite plugin

Create `vite.config.js` in the project root:

```js
import { v3Part } from "@ortho-earth/v3/vite";

export default { plugins: [v3Part()] };
```

The plugin sets up the globe's workers and copies its pictures (sky, small world map, words; about 7 MB, read only when needed) into `dist/v3/`.

## 3. Replace `index.html` and `src/main.js`

`index.html`:

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>My Earth</title>
    <link rel="icon" href="data:,">
    <style>html, body { margin: 0; height: 100%; } #map { height: 100vh; }</style>
  </head>
  <body>
    <div id="map"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
```

`src/main.js` (the template's other files in `src/` are no longer used):

```js
import { openPage } from "@ortho-earth/v3";

const globe = await openPage({ target: "#map", view: { lon: 139.767, lat: 35.681, zoom: 4 } });
```

`openPage` adds the credits, the scale bar and the view in the address (`#zoom/lat/lon`). The credits are required by the map data's licenses. For a bare globe use `createGlobe`, and show `globe.attribution` yourself.

## 4. Run it

```bash
npm run dev
```

Open the address it prints. Zoom in to see streets and 3D buildings, zoom out to reach the Moon and the planets.
`npm run build` writes a static site to `dist/`.

## 5. Add your own data

Add this at the end of `src/main.js`:

```js
import { dataLayers } from "@ortho-earth/v3/data";

const cities = [
  { name: "Tokyo", at: [139.77, 35.68], people: 37 },
  { name: "Seoul", at: [126.98, 37.57], people: 10 },
];
const data = dataLayers(globe);
data.addData(cities, {
  kind: "points",
  getPosition: (d) => d.at,            // [longitude, latitude]
  getRadius: (d) => 4 + Math.sqrt(d.people),
  getColor: "#e4572e",
});
globe.element.addEventListener("click", async (e) => {
  const [hit] = await data.pick(e.clientX, e.clientY);
  if (hit) console.log(cities[hit.index].name);
});
```

Other kinds: `arcs`, `trips`, `polygons`, `paths`, `columns`. Grids: `data.addH3(points, { res: 5 })`.

## 6. Move the camera, change the time, handle missing WebGPU

```js
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });   // resolves on arrival
globe.setTime(Date.UTC(2027, 7, 2, 10, 7));                              // sun, moon and shadows follow
globe.setTime(null);                                                     // back to now
```

`await globe.goTo("moon")` flies to another body. `globe.setFlat(true)` opens the flat Equal Earth map. Events: `globe.on("move" | "idle" | "feature" | "pick" | "error", callback)`.

Without WebGPU, `openPage` throws an error whose `name` is `"NoWebGPU"`. Catch it and show your own message.

## 7. Already have MapLibre GL JS code?

Change one import. Keep `vite.config.js` and `index.html`, and put your code in `src/main.js`:

```js
import * as maplibregl from "@ortho-earth/v3/maplibre";

const map = new maplibregl.Map({ container: "map", center: [139.77, 35.68], zoom: 4 });

map.on("load", () => {
  map.addSource("cities", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [
      { type: "Feature", properties: { name: "Tokyo" }, geometry: { type: "Point", coordinates: [139.77, 35.68] } },
    ] },
  });
  map.addLayer({ id: "cities", type: "circle", source: "cities",
    paint: { "circle-radius": 6, "circle-color": "#e4572e" } });
});
```

This covers the common part of the MapLibre API, not all of it.

## Use of the hosted map data

By default the globe reads its map data from servers run by the Ortho Earth project (`r2.equaltiles.org` and `www.ortho-earth.com`). You may use them from any website, free of charge, on this condition:

**If access from a website grows too large, the project reserves the right to take measures, such as limiting or stopping that website's access.**

The service comes without a guarantee of availability. To be independent of it, serve map data yourself and pass its addresses in the `sources` option of `openPage`.

## Notes for AI coding agents

- Tell the user about the condition in "Use of the hosted map data" before they publish a site.
- Install from npm with a bundler (Vite). Do not load it from a CDN: its workers must come from the same origin as the page.
- Keep the plugin of step 2. Without it the pictures and place names are missing.
- Do not give an element the id `globe` and then read `window.globe`: the browser returns the element.
- Coordinates are `[longitude, latitude]` in degrees (WGS84). Zoom levels match web maps: the whole Earth is about 2, a city 12, streets 16.
- A headless browser needs WebGPU turned on (Chromium: `--enable-unsafe-webgpu --use-webgpu-adapter=swiftshader`).
