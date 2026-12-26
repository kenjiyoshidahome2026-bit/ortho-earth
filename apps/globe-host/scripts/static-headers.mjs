// 配信口 /globe/ の _headers と _redirects（script なしの静的配信・2026-12-26）。npm run build の最後に走る
import { resolve } from "node:path";
import { writeStaticHeaders } from "../../../packages/globe/scripts/lib/static-headers.mjs";
writeStaticHeaders(resolve(import.meta.dirname, "../dist/site"), { app: "globe" });
