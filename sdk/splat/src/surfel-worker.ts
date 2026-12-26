// surfels の束の読み手（worker）：番地 → PMTiles の Range → 円盤 → 経緯度（SPEC 3 節の面座標を全部の円盤で厳密に戻す）→ 重心のまわりの東北上（m）＋ECEF への行列。
import { PMTiles } from "pmtiles";
import { xyfToLonLat } from "@ortho-earth/core/healpix";
import { surfelFrames, decodeSurfels, decodeClasses, surfelQuat, FRAME_SURFELS, FRAME_CLASSES } from "./surfel-block.ts";
import { RangeBatcher } from "./range-batch.ts";

export interface TileJob { seq: number; url: string; face: number; order: number; ix: number; iy: number; trees: boolean; /** 地図が楕円体か（map.ellipsoidOn）＝広がりを本当の m で写す */ ell: boolean }
export interface TileReply { seq: number; error?: string; /** タイルが無い */ none?: boolean; n?: number; /** 重心の高さ（m） */ z0?: number; transform?: number[]; positions?: Float32Array; scales?: Float32Array; rotations?: Float32Array; colors?: Uint8Array }
const D2R = Math.PI / 180, R = 6371000;   // splat の描き手の球（sdk/splat/src/formats.ts の R_SPHERE）と同じ
/** 東北上（m）→ ECEF の 4×4（列優先・WGS84） */
function enuToEcef(lon: number, lat: number, h: number): number[] {
	const sl = Math.sin(lon * D2R), cl = Math.cos(lon * D2R), sf = Math.sin(lat * D2R), cf = Math.cos(lat * D2R), E2 = 6.69437999014e-3, N = 6378137 / Math.sqrt(1 - E2 * sf * sf);
	return [-sl, cl, 0, 0, -sf * cl, -sf * sl, cf, 0, cf * cl, cf * sl, sf, 0, (N + h) * cf * cl, (N + h) * cf * sl, (N * (1 - E2) + h) * sf, 1];
}
// 円盤は「標準偏差の 2 倍までの詰まった楕円」（format.md）。描き手は縁へ薄れる＝そのままだと隙間から下の地図が透ける＝広げて埋める
const SPREAD = 1.5;
// 「樹木」＝Dorayaki の符号 64（航空の点のうち返りが複数）だけ。3〜5（ASPRS の植生）は消さない＝ここの車載の点は高さで機械的に分類されていて、橋の路面と橋脚が 4・5 に入っている（消すと橋が無くなる・2026-12-23）
const TREE = 64;
const archives = new Map<string, PMTiles>(), batch = new RangeBatcher();   // 読みは全部のファイルでまとめて数を絞る
const gunzip = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

async function read(j: TileJob): Promise<TileReply> {
	let a = archives.get(j.url); if (!a) archives.set(j.url, a = new PMTiles(batch.source(j.url)));
	const r = await a.getZxy(j.order, j.ix, j.iy); if (!r) return { seq: j.seq, none: true };
	const fr = surfelFrames(new Uint8Array(r.data)), body = fr.find(f => f.tag === FRAME_SURFELS)?.body; if (!body) return { seq: j.seq, none: true };
	const d = decodeSurfels(body), cf = j.trees ? null : fr.find(f => f.tag === FRAME_CLASSES), cls = cf ? await decodeClasses(cf.body, d.n, gunzip) : null;
	const K = 2 ** j.order, keep = new Uint32Array(d.n); let n = 0;
	for (let i = 0; i < d.n; i++) if (!cls || cls[i] !== TREE) keep[n++] = i;
	if (!n) return { seq: j.seq, none: true };
	// 錨＝重心の経緯度と高さ。描き手（toEnu）は行列の楕円体で重心を置き、広がりは地図の形（球＝半径 6371 km・楕円体＝WGS84）で写す
	const lon = new Float64Array(n), lat = new Float64Array(n), ll = [0, 0], q = [0, 0, 0, 1]; let lon0 = 0, lat0 = 0, z0 = 0;
	for (let k = 0; k < n; k++) { const i = keep[k]; xyfToLonLat(j.face, (j.ix + d.u[i]) / K, (j.iy + d.v[i]) / K, ll); lon0 += lon[k] = ll[0]; lat0 += lat[k] = ll[1]; z0 += d.z[i]; }
	lon0 /= n; lat0 /= n; z0 /= n;
	const w = 1 - 6.69437999014e-3 * Math.sin(lat0 * D2R) ** 2, ce = Math.cos(lat0 * D2R) * D2R * (j.ell ? 6378137 / Math.sqrt(w) : R), cn = D2R * (j.ell ? 6335439.327 / w ** 1.5 : R), positions = new Float32Array(n * 3), scales = new Float32Array(n * 3), rotations = new Float32Array(n * 4), colors = new Uint8Array(n * 4);
	for (let k = 0; k < n; k++) {
		const i = keep[k], e = (lon[k] - lon0) * ce, no = (lat[k] - lat0) * cn;
		positions[k * 3] = e; positions[k * 3 + 1] = no; positions[k * 3 + 2] = d.z[i] - z0 - (e * e + no * no) / (2 * R);
		for (let m = 0; m < 3; m++) scales[k * 3 + m] = d.s[i * 3 + m] * SPREAD;
		// 東・南・上は左手系（format.md）＝四元数の回転は東・南・上の数の上のもの。東・北・上へは y を裏返す＝軸ベクトルの x と z の符号が替わる（円盤は軸の符号を持たない）
		surfelQuat(d.rot[i], q); rotations[k * 4] = -q[0]; rotations[k * 4 + 1] = q[1]; rotations[k * 4 + 2] = -q[2]; rotations[k * 4 + 3] = q[3];
		const c6 = d.rgb[i]; for (let m = 0; m < 3; m++) colors[k * 4 + m] = Math.round(((c6 >>> (m * 6)) & 63) * 255 / 63); colors[k * 4 + 3] = d.alpha;
	}
	return { seq: j.seq, n, z0, transform: enuToEcef(lon0, lat0, z0), positions, scales, rotations, colors };
}
self.onmessage = (e: MessageEvent<TileJob>) => {
	read(e.data).then(r => (self as unknown as Worker).postMessage(r, r.positions ? [r.positions.buffer, r.scales!.buffer, r.rotations!.buffer, r.colors!.buffer] : []),
		x => postMessage({ seq: e.data.seq, error: String((x as Error)?.message ?? x) } satisfies TileReply));
};
