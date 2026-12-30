#!/usr/bin/env node
// sats-mirror の検定＝旧い読み先が控えへ送られる・ほかの道は 404・自動取得（cron）が無い
//   node apps/sats-mirror/tests/t-mirror.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { BACKUP } from "../worker.ts";

const get = (path, method = "GET") => worker.fetch(new Request("https://www.ortho-earth.com" + path, { method }));
const r = get("/sats/active.csv");
assert.equal(r.status, 302);
assert.equal(r.headers.get("location"), BACKUP);
assert.equal(r.headers.get("access-control-allow-origin"), "*");
assert.equal(get("/sats/active.csv", "OPTIONS").status, 204);
assert.equal(get("/sats/status").status, 404);
assert.equal(worker.scheduled, undefined);
assert.match(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"), /^crons = \[\]$/m);
// 頁と控えの workflow が同じ置き場を指す
const read = (p) => readFileSync(new URL("../../../" + p, import.meta.url), "utf8");
for (const p of ["apps/sats/sats.ts", "v3/pages/sats/index.ts", ".github/workflows/sats-backup.yml"]) assert.ok(read(p).includes(BACKUP), p);
console.log("ok  sats-mirror");
