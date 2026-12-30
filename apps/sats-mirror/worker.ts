// 旧い読み先 www.ortho-earth.com/sats/active.csv を、いまの控え（GitHub の枝 sats-data・1 日 1 回＝.github/workflows/sats-backup.yml）へ送るだけの Worker。
// 前はここが CelesTrak を 2 時間ごとに取って KV に置き、衛星の頁がそれを読んでいた（2026-09-19）。Cloudflare から CelesTrak につながらず（10/5 に 503、
//   12/30 に 522 が 3 回）止まったので、頁はブラウザから直接読む形に替えた（2026-12-31 本人裁定）。開いたままの旧い頁や外の読み手のために道だけ残す。
//   KV の名前空間（SATS）は消していない（中身は 10/5 の一覧）。
export const BACKUP = "https://raw.githubusercontent.com/kenjiyoshidahome2026-bit/ortho-earth/sats-data/active.csv";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" };

export function serve(req: Request) {
	if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
	if (new URL(req.url).pathname !== "/sats/active.csv") return new Response("not found", { status: 404, headers: CORS });
	return new Response(null, { status: 302, headers: { ...CORS, Location: BACKUP, "Cache-Control": "public, max-age=600" } });
}

export default { fetch: serve };
