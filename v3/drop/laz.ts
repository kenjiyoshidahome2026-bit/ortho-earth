// LAZ（縮めた LAS）を解く。復号器（wasm）は、LAZ を初めて開いた時にだけ読む。
import { createLazPerf } from "laz-perf";
import type { LazPerf } from "laz-perf";
import wasm from "laz-perf/lib/web/laz-perf.wasm?url";
export { decodeLazChunk, decodeLazFile } from "@ortho-earth/tile-formats/laz";

let ready: Promise<LazPerf> | null = null;
export const laz = (): Promise<LazPerf> =>
	(ready ??= createLazPerf({ locateFile: () => new URL(wasm, self.location.href).href }).catch((e: Error) => {
		ready = null;
		throw e;
	}));
