// 遅い Android × WebGPU × EqualTiles だけ md と gndhold 500 を既定に（boot/tier.ts androidLowGpu・2026-12-23）
import assert from "node:assert/strict";
import { androidLowGpu } from "../src/boot/tier.ts";
const TAB = "Mozilla/5.0 (Linux; Android 15; SM-X230) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const on = { ua: TAB, lowMem: true, gpu: true, equalTiles: true };
assert.equal(androidLowGpu(on), true, "遅い Android の WebGPU で EqualTiles＝点ける");
assert.equal(androidLowGpu({ ...on, gpu: false }), false, "WebGL2 は従来どおり");
assert.equal(androidLowGpu({ ...on, lowMem: false }), false, "メモリの多い Android は従来どおり");
assert.equal(androidLowGpu({ ...on, equalTiles: false }), false, "EqualTiles でない頁（v2）は従来どおり");
assert.equal(androidLowGpu({ ...on, ua: IPHONE }), false, "iPhone は従来どおり（WebKit は md OFF の理由がある）");
assert.equal(androidLowGpu({ ...on, ua: MAC, lowMem: false }), false, "デスクトップは従来どおり");
console.log("PASS t-android-gpu");
