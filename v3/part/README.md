# @ortho-earth/v3

Ortho Earth V3: a small WebGPU globe for the browser, from the planets down to the street. The map is drawn from [EqualTiles](https://github.com/kenjiyoshidahome2026-bit/equaltiles), equal-area tiles based on HEALPix, so every place on Earth gets the same resolution.

**Try it:** [www.ortho-earth.com/v3/](https://www.ortho-earth.com/v3/)

```bash
npm install @ortho-earth/v3
```

```js
// vite.config.js
import { v3Part } from "@ortho-earth/v3/vite";
export default { plugins: [v3Part()] };
```

```js
import { openPage } from "@ortho-earth/v3";
const globe = await openPage({ target: "#map", view: { lon: 139.767, lat: 35.681, zoom: 4 } });
```

- **Full recipe:** [www.ortho-earth.com/start-v3.md](https://www.ortho-earth.com/start-v3.md)
- **WebGPU only.** For browsers without it, use V2: [`@ortho-earth/globe`](https://www.npmjs.com/package/@ortho-earth/globe).
- **MapLibre-style code:** `@ortho-earth/v3/maplibre` covers the common part of the MapLibre GL JS API.
- **Bundler:** made for Vite.

## Use of the hosted map data

The globe reads its map data from servers run by the Ortho Earth project. You may use them from any website, free of charge. **If access from a website grows too large, the project reserves the right to take measures, such as limiting or stopping that website's access.** There is no guarantee of availability. To be independent of these servers, serve map data yourself and pass its addresses in the `sources` option.

## License

GPL-3.0-or-later. A commercial license is available: kenji.yoshida.home.2026@gmail.com
