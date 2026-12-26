// Node で @maplibre/mlt を読むための準備と、このリポジトリの焼きの道具の場所
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const CORE_SCRIPTS = path.join(ROOT, "packages/ortho-core/scripts");
export const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");
