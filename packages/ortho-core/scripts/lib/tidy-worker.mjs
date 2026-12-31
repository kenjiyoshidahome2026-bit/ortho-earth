// タイルを整える働き手（lib/tidy-buildings.mjs が起こす）：{ no, bytes, order, npix, doubles } → { no, bytes, stats, gone }
import { parentPort } from "node:worker_threads";
import { tidyOne } from "./tidy-tile.mjs";
parentPort.on("message", ({ no, bytes, order, npix, doubles }) => { try { parentPort.postMessage({ no, ...tidyOne(bytes, { order, npix, doubles }) }); } catch (e) { parentPort.postMessage({ no, error: `${order}/${npix}：${e.stack ?? e}` }); } });
