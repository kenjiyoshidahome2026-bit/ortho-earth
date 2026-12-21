#!/usr/bin/env node
// i18n の門（惑星の部品）：src/ が呼ぶ英語キーが惑星の辞書（i18n/pages/planet.json）か本体（globe の ui.json）に揃っているか・26 言語の訳が揃っているか（--strict で未訳も ERROR）。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyShellI18n } from "@ortho-earth/globe/scripts/lib/i18n-shell.mjs";

process.exit(verifyShellI18n(path.dirname(path.dirname(fileURLToPath(import.meta.url))), { strict: process.argv.includes("--strict") }));
