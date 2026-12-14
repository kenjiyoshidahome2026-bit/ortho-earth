// 橋梁の接地の地面（2026-12-14・本人裁定「その場所の地面を基準に」）＝meshdecode の setDecodeEnv({ bridgeGround }) に渡す関数。
// 点（経緯度・rad）→ その点の地面の楕円体高（m）＝地理院の標高タイル（dem5a → dem5b → dem10b の順・取れた最初の値）＋ジオイド高。
// 取れない点（海上・欠測・取得失敗）は NaN＝decodeBatch は従来の「橋ごとの最低点」に落とす。
// ジオイド高＝地理院のジオイド計算（GSIGEO2011・0.05° のマスごとに 1 回・floating-report と同じ）。取れなければ EGM96（ortho-core の格子）。
// タイル・ジオイドはプロセス内で記憶（同じ回の球・楕円体・隣の区で引き直さない）。
import { inflateSync } from "node:zlib";
import { loadGeoid, geoidHeight } from "../../../../packages/ortho-core/src/geoid.ts";

function decodePNG(buf) {   // 8bit RGB/RGBA・非インターレース（地理院の標高タイル）＝bake-dem10b.mjs と同じ
	if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not png");
	let pos = 8, w = 0, h = 0, colorType = 0; const idat = [];
	while (pos < buf.length) {
		const len = buf.readUInt32BE(pos), type = buf.toString("ascii", pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len);
		if (type === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); colorType = body[9]; if (body[8] !== 8 || (colorType !== 2 && colorType !== 6) || body[12]) throw new Error("png form"); }
		else if (type === "IDAT") idat.push(body); else if (type === "IEND") break;
		pos += 12 + len;
	}
	const bpp = colorType === 6 ? 4 : 3, raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(h * stride);
	for (let y = 0; y < h; y++) {
		const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), out = px.subarray(y * stride), prev = y ? px.subarray((y - 1) * stride) : null;
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? out[x - bpp] : 0, b = prev ? prev[x] : 0, c = prev && x >= bpp ? prev[x - bpp] : 0;
			let v = row[x];
			if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
			else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
			out[x] = v;
		}
	}
	return { w, px, bpp };
}

const SRC = [["dem5a_png", 15], ["dem5b_png", 15], ["dem_png", 14]];
const tiles = new Map(), geoids = new Map();
async function fetchRetry(url, asJson) {
	for (let a = 0; a < 4; a++) {
		try { const r = await fetch(url); if (r.status === 404) return null; if (!r.ok) throw new Error(String(r.status)); return asJson ? await r.json() : Buffer.from(await r.arrayBuffer()); }
		catch { await new Promise(res => setTimeout(res, 1000 * (a + 1))); }
	}
	return null;
}
function tileOf(src, z, x, y) {
	const k = `${src}/${z}/${x}/${y}`;
	if (!tiles.has(k)) tiles.set(k, fetchRetry(`https://cyberjapandata.gsi.go.jp/xyz/${k}.png`, false).then(b => { try { return b ? decodePNG(b) : null; } catch { return null; } }));
	return tiles.get(k);
}
async function demAt(lonDeg, latDeg) {
	for (const [src, z] of SRC) {
		const n = 2 ** z, xf = (lonDeg + 180) / 360 * n, yf = (1 - Math.log(Math.tan(latDeg * Math.PI / 180) + 1 / Math.cos(latDeg * Math.PI / 180)) / Math.PI) / 2 * n;
		const x = Math.floor(xf), y = Math.floor(yf), t = await tileOf(src, z, x, y);
		if (!t) continue;
		const o = (Math.min(255, Math.floor((yf - y) * 256)) * t.w + Math.min(255, Math.floor((xf - x) * 256))) * t.bpp, v = (t.px[o] << 16) | (t.px[o + 1] << 8) | t.px[o + 2];
		if (v === 8388608) continue;
		return (v > 8388608 ? v - 16777216 : v) * 0.01;
	}
	return NaN;
}
async function geoidAt(lonDeg, latDeg) {
	const k = `${Math.floor(lonDeg * 20)},${Math.floor(latDeg * 20)}`;
	if (!geoids.has(k)) geoids.set(k, (async () => {
		const clon = (Math.floor(lonDeg * 20) + 0.5) / 20, clat = (Math.floor(latDeg * 20) + 0.5) / 20;
		const j = await fetchRetry(`https://vldb.gsi.go.jp/sokuchi/surveycalc/geoid/calcgh/cgi/geoidcalc.pl?outputType=json&latitude=${clat}&longitude=${clon}`, true);
		const g = Number(j?.OutputData?.geoidHeight);
		if (Number.isFinite(g) && g !== 999.0) return g;
		await loadGeoid(); return geoidHeight(clon, clat);   // 地理院の範囲外・失敗＝EGM96
	})());
	return geoids.get(k);
}
/** bridgeGround：pts＝[lonRad, latRad]… → 地面の楕円体高（m）・不明は NaN */
export async function bridgeGround(pts) {
	const n = pts.length / 2, out = new Float64Array(n), D = 180 / Math.PI;
	for (let i = 0; i < n; i++) {
		const lon = pts[2 * i] * D, lat = pts[2 * i + 1] * D, d = await demAt(lon, lat);
		out[i] = Number.isFinite(d) ? d + await geoidAt(lon, lat) : NaN;
	}
	return out;
}
