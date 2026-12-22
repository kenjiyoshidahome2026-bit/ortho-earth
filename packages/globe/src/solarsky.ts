// 太陽系圏（z<1）：星空劇場のさらに外。256pxの梯子（z0=世界256px）をそのまま負へ延長し、
// ズームアウトの続きで太陽系が実スケールで現れる（別URLの ortho-solar と対＝あちらは時間機械つきの劇場）。
// 設計の芯：
//  - カメラは engine と同じ cameraState（純関数）を import＝mvp を共有＝星空・地球と寸分違わぬ整合
//  - 世界系＝engine と同じ「地球固定・単位球（1=地球半径）・y=北極」。天体は 黄道→赤道→GMST回転 で持ち込む
//    （STARS_VS が星にかけている回転と同式＝その時刻の空に惑星が正しく乗る）
//  - この深度では木星すら1px未満＝描くのは点・線・文字だけ＝Canvas2D で足りる（GL不要・依存ゼロ）
//  - 地球は engine の球がそのまま主役。約3px を切る z≈-4.8 からこちらの点表示が代打に立つ
//  - 時刻は共通の時計（#42・map.clock・ephem/clock）＝地球の夜の側・星空・衛星と同じ「その時刻」（旧＝実時刻のみ・時間旅行は ortho-solar へ＝本人裁定 9/23 で外した）
import { cameraState } from "@ortho-earth/core";
import { BODIES, SATELLITES, byId, satById, bodyPos, satPos, satOrbitPoints, moonGeo, orbitPointsThrough, smoothLoop, orientation, AU_KM } from "@ortho-earth/ephem";
import { geopbf } from "geopbf";
import { skyPbf, skyJson } from "./sky/data.ts";
import { getLang } from "./i18n.ts";
import { gmstAt } from "@ortho-earth/ephem/sun";
import type { CameraPose, CameraState } from "@ortho-earth/core/camera";
import type { Body } from "@ortho-earth/ephem";
import type { SkyNames } from "./sky/names.ts";
import { ellipsoidOn, ellAxisRatio, worldRadiusM } from "@ortho-earth/core/camera";
import { ecefToLlh, llhToEcef } from "./czml-time.ts";
import { KM_PER_UNIT, AU_UNIT, MOON_R_CSS, eclToWorld, bodyWorld, solid3D, sunCorePx, solarFade } from "./sky/solar-common.ts";
import type { V3 } from "./sky/solar-common.ts";

/** 投影した点（device px・w＝clip の w） */
interface Proj { x: number; y: number; w: number }
/** 太陽系圏の手綱（render() 毎に frame）。
 *  pick＝画面の点（CSS px）に当たる天体の id（直前に描いた絵で判定・無ければ null）。
 *  targetOf＝その時刻の天体の位置を、カメラの注視点の形（[経度, 緯度, 高さ m]＝的の真下の地表と高さ）で返す＝map.follow にそのまま渡せる。
 *  focus＝注視している天体（輪で囲む・null＝地球＝従来） */
export interface SolarSky {
	frame(cam: CameraPose, W: number, H: number, active: boolean): void;
	pick(xCss: number, yCss: number): string | null;
	targetOf(id: string, ms: number): [number, number, number];
	/** その時刻の天体の位置（β 空間・地球の中心が原点）＝飛行の途中の点を作る */
	worldOf(id: string, ms: number): [number, number, number];
	/** β 空間の点 → targetOf と同じ形（注視点の経緯度＋高さ） */
	targetAt(p: [number, number, number]): [number, number, number];
	focus: string | null;
	/** 3D の球（render worker の solar-bodies-gpu.ts）が描ける＝大きく見える天体の円盤はそちらに任せる（solid3D の判定）。false＝従来どおり 2D の円盤 */
	gpu: boolean;
	/** 天体 id → UI の言語の名前 */
	name(id: string): string;
}

// 和名＝名前表（sky/names.js）が無い時の既定（読込前・古いパック）。UI の言語の名前は createSolarSky の names から
const NAMES_JA: Record<string, string> = { sun: "太陽", mercury: "水星", venus: "金星", earth: "地球", moon: "月",
	mars: "火星", jupiter: "木星", saturn: "土星", uranus: "天王星", neptune: "海王星", pluto: "冥王星" };

// β 空間の点 → カメラの注視点の形 [経度, 緯度（測地）, 高さ m]。cameraState が注視点を「その経緯度の地表＋法線に沿って高さ」に置くのと逆の計算
// （球＝動径・楕円体＝ECEF から測地緯度。world＝S·β なので y に b/a を掛けてから ECEF へ）。
// 経緯度は的と反対側の地表（対蹠）・高さは負＝法線（上）が的から地球の側を向く＝傾き 0 のカメラは地球の側から的を見る
// （望遠鏡で地球から見た向き＝外惑星も昼の面が見える。的の真下の地表＋正の高さだと、カメラは的の向こう側＝外惑星は夜の面ばかり）
function targetLLH(p: V3): [number, number, number] {
	const k = worldRadiusM(), D = 180 / Math.PI;
	if (!ellipsoidOn()) { const r = Math.hypot(p[0], p[1], p[2]) || 1; return [Math.atan2(-p[2], -p[0]) * D, -Math.asin(p[1] / r) * D, -(r + 1) * k]; }
	const P = [p[0] * k, p[2] * k, p[1] * ellAxisRatio() * k];   // ECEF（m）
	const q = ecefToLlh(P[0], P[1], P[2]);   // 的の真下の地表の測地経緯度
	const lon = q[0] + 180, lat = -q[1], cl = Math.cos(lat / D), n = [cl * Math.cos(lon / D), cl * Math.sin(lon / D), Math.sin(lat / D)];   // 対蹠の地表の法線
	const Q = llhToEcef(lon, lat, 0);
	return [lon > 180 ? lon - 360 : lon, lat, (P[0] - Q[0]) * n[0] + (P[1] - Q[1]) * n[1] + (P[2] - Q[2]) * n[2]];   // 高さ＝法線に沿った的までの符号つき距離（負）
}

export function createSolarSky({ mapEl, names = null, now: nowOf = () => Date.now() }: { mapEl: HTMLElement; names?: SkyNames | null; now?: () => number }): SolarSky {   // now＝共通の時計の時刻（#42）
	const cv = document.createElement("canvas");
	cv.id = "solar-sky";
	cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
	const engineCv = mapEl.querySelector("canvas");   // engine 球の直上・ラベル/家具の下
	engineCv ? engineCv.insertAdjacentElement("afterend", cv) : mapEl.prepend(cv);
	const ctx = cv.getContext("2d")!;
	const orbitCache: Record<string, { t: number; pts: V3[] }> = {};   // id → { t, pts:[[x,y,z]…黄道AU・日心] }
	let moonCache: V3[] | null = null, moonCacheT = -1;
	let hits: Array<{ id: string; x: number; y: number; r: number }> = [], hitDpr = 1, focus: string | null = null, gpu = false;   // 直前に描いた天体の画面の位置（device px）＝pick の的

	const nameOf = (id: string): string => names?.body(id) || NAMES_JA[id] || satById[id]?.name || id;
	// 衛星が現れる距離（カメラ〜親・AU）＝親ごとに「一番外の衛星の軌道半径の 9.5 倍」（/solar/ と同じ）
	const SAT_NEAR: Record<string, number> = {};
	for (const sb of SATELLITES) SAT_NEAR[sb.parent] = Math.max(SAT_NEAR[sb.parent] || 0, 9.5 * sb.aKm / AU_KM);
	// ---- 月の地名：sky/moon_nomenclature.geopbf（IAU 採択の主な地名 2,023・英語）＋ sky/moon_nomenclature.i18n/<lang>.json（欠けは英語）。
	// 月が画面で大きくなった時に初めて読む。座標は月面の経緯度（東経正）＝体固定の単位ベクトル（x＝本初子午線・z＝北極）→ orientation("moon") で黄道へ→世界へ
	type MoonName = { v: number[]; text: string; code: string; d: number; rank: number };
	let moonNames: MoonName[] | null = null, moonNamesLoad: Promise<void> | null = null;
	const MOON_SEAS = new Set(["ME", "OC", "LC", "SI", "PA"]), MOON_SITES = new Set(["ST", "PL"]), MOON_LINES = new Set(["RI", "DO", "VA", "CA", "RU"]);
	const LANG = getLang(), D2R = Math.PI / 180, MOON_R_KM = 1737.4;
	function ensureMoonNames(): void {
		moonNamesLoad ||= Promise.all([skyPbf(geopbf, "moon_nomenclature"), LANG === "en" ? null : skyJson(`moon_nomenclature.i18n/${LANG}.json`)]).then(([pbf, pack]) => {
			const L = (pack as { names?: Record<string, string> } | null)?.names || {};
			const fs = ((pbf as { geojson?: { features?: unknown[] } })?.geojson?.features || []) as Array<{ properties: Record<string, any>; geometry: { coordinates: number[] } }>;
			const list = fs.map(f => {
				const p = f.properties, [lon, lat] = f.geometry.coordinates, cl = Math.cos(lat * D2R);
				return { v: [cl * Math.cos(lon * D2R), cl * Math.sin(lon * D2R), Math.sin(lat * D2R)], text: L[p.id] || p.name, code: p.code, d: p.diameter, rank: MOON_SEAS.has(p.code) ? 0 : MOON_SITES.has(p.code) ? 1 : 2 };
			});
			list.sort((a, b) => a.rank - b.rank || b.d - a.d);   // 描く順＝優先順（重なったら後ろが譲る）
			moonNames = list;
		}).catch(e => { console.warn("[moon] names load failed", e); moonNames = []; });
	}
	function drawMoonNames(st: CameraState, c: V3, date: Date, dpr: number, W: number, H: number, fade: number): void {
		const s = proj(st, c); if (!s) return;
		const R = MOON_R_KM / KM_PER_UNIT, rPx = R * st.focal / s.w / dpr;   // 月の見かけの半径（CSS px）
		if (rPx < 60 || !gpu) return;
		if (!moonNames) { ensureMoonNames(); return; }
		const g = gmstAt(date.getTime()), cg = Math.cos(g), sg = Math.sin(g), M = orientation("moon", date), E = st.eye;
		const placed: number[][] = [];
		ctx.save();
		ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = "ltr";
		for (const f of moonNames) {
			// 画面の大きさで間引く：海など＝16 px 以上・着陸地点＝月が 140 px から・細長い地形＝70 px 以上・他＝36 px 以上
			const dPx = f.d / (2 * MOON_R_KM) * 2 * rPx;
			if (f.rank === 0 ? dPx < 16 : f.rank === 1 ? rPx < 140 : dPx < (MOON_LINES.has(f.code) ? 70 : 36)) continue;
			const ne = [M[0][0] * f.v[0] + M[0][1] * f.v[1] + M[0][2] * f.v[2], M[1][0] * f.v[0] + M[1][1] * f.v[1] + M[1][2] * f.v[2], M[2][0] * f.v[0] + M[2][1] * f.v[1] + M[2][2] * f.v[2]];
			const n = eclToWorld(ne, cg, sg, 1);
			const pw = [c[0] + n[0] * R, c[1] + n[1] * R, c[2] + n[2] * R], tc = [E[0] - pw[0], E[1] - pw[1], E[2] - pw[2]], tl = Math.hypot(tc[0], tc[1], tc[2]);
			const facing = (n[0] * tc[0] + n[1] * tc[1] + n[2] * tc[2]) / tl;
			if (facing < 0.2) continue;   // 裏側と縁すれすれは描かない
			const q = proj(st, pw); if (!q || q.x < 0 || q.x > W || q.y < 0 || q.y > H) continue;
			ctx.font = f.rank === 0 ? `italic ${Math.round(12 * dpr)}px system-ui, sans-serif` : `${Math.round(10.5 * dpr)}px system-ui, sans-serif`;
			const tw = ctx.measureText(f.text).width, box = [q.x - tw / 2 - 3 * dpr, q.y - 8 * dpr, q.x + tw / 2 + 3 * dpr, q.y + 8 * dpr];
			if (placed.some(o => box[0] < o[2] && o[0] < box[2] && box[1] < o[3] && o[1] < box[3])) continue;
			placed.push(box);
			const a = Math.min(1, (facing - 0.2) / 0.25) * fade;
			ctx.fillStyle = f.rank === 0 ? `rgba(235,240,250,${0.85 * a})` : f.rank === 1 ? `rgba(255,214,140,${0.9 * a})` : `rgba(215,222,235,${0.75 * a})`;
			ctx.shadowColor = "rgba(0,0,0,.85)"; ctx.shadowBlur = 3 * dpr;
			if (f.rank === 1) { ctx.beginPath(); ctx.arc(q.x, q.y, 2 * dpr, 0, 7); ctx.fill(); ctx.fillText(f.text, q.x, q.y - 10 * dpr); }   // 着陸地点＝点＋名前
			else ctx.fillText(f.text, q.x, q.y);
			ctx.shadowBlur = 0;
		}
		ctx.restore();
	}
	function orbitOf(id: string, now: number): V3[] {
		// 標本起点＝天体の現在位置（orbitPointsThrough）＝天体は常に折れ線の頂点＝「軌道から浮く」誤差ゼロ。
		// 起点は天体と一緒に動く＝1時間で焼き直し（地球で0.04°＝弦のたるみはサブピクセルに留まる。192点評価＝軽い）
		const o = orbitCache[id];
		if (o && Math.abs(now - o.t) < 36e5) return o.pts;
		const f = smoothLoop(orbitPointsThrough(id, new Date(now), 192), 4), pts: V3[] = [];   // 192 標本→768 点（折り返しの角を消す）
		for (let i = 0; i < f.length / 3; i++) pts.push([f[i * 3], f[i * 3 + 1], f[i * 3 + 2]]);
		orbitCache[id] = { t: now, pts };
		return pts;
	}
	function moonOrbitGeo(now: number): V3[] {   // 地心黄道AUの1恒星月（±半月＝継ぎ目は月の対極。ortho-solar の裁きと同じ）
		if (moonCache && Math.abs(now - moonCacheT) < 216e5) return moonCache;
		const P = 27.321661 * 864e5, n = 96, raw: V3[] = [];
		for (let i = 0; i < n; i++) raw.push(moonGeo(new Date(now - P / 2 + i / n * P)));
		const B = Math.round(n * 0.15), g = [raw[0][0] - raw[n - 1][0], raw[0][1] - raw[n - 1][1], raw[0][2] - raw[n - 1][2]];
		for (let k = 1; k <= B; k++) { const i = n - 1 - B + k, w = k / B; raw[i][0] += g[0] * w; raw[i][1] += g[1] * w; raw[i][2] += g[2] * w; }
		const f = smoothLoop(new Float32Array(raw.slice(0, n - 1).flat()), 8), sm: V3[] = [];   // 96 標本→760 点（末尾＝先頭と同点は外す）
		for (let i = 0; i < f.length / 3; i++) sm.push([f[i * 3], f[i * 3 + 1], f[i * 3 + 2]]);
		moonCache = sm; moonCacheT = now;
		return sm;
	}

	// 世界→デバイスpx。mvp は f64 のまま CPU で回す（点数百個＝軽い）。戻り null＝背面
	function proj(st: CameraState, w: V3): Proj | null {
		const m = st.mvp;
		const cw = m[3] * w[0] + m[7] * w[1] + m[11] * w[2] + m[15];
		if (cw <= 1e-9) return null;
		const cx = m[0] * w[0] + m[4] * w[1] + m[8] * w[2] + m[12];
		const cy = m[1] * w[0] + m[5] * w[1] + m[9] * w[2] + m[13];
		return { x: (cx / cw * 0.5 + 0.5) * st.W, y: (1 - (cy / cw * 0.5 + 0.5)) * st.H, w: cw };
	}
	// 閉じた世界折れ線をニアクリップつきで stroke。点単位の背面捨てだと「片端だけ背面」の区間ごと消え、
	// カメラ直近を通る線（＝地球自身の公転軌道！）が画面を横切る肝心の一筆を失う。clip座標は世界に線形＝
	// w=ε 平面との交点は線形補間で厳密（交点の投影は画面外遠方に飛ぶ＝canvas が正しく切る）
	function strokeWorldLoop(st: CameraState, pts: V3[]): void {
		const m = st.mvp, eps = st.camDist * 0.02, n = pts.length, C: V3[] = new Array(n);
		for (let i = 0; i < n; i++) {
			const w = pts[i];
			C[i] = [m[0] * w[0] + m[4] * w[1] + m[8] * w[2] + m[12],
				m[1] * w[0] + m[5] * w[1] + m[9] * w[2] + m[13],
				m[3] * w[0] + m[7] * w[1] + m[11] * w[2] + m[15]];
		}
		const S = (c: V3): [number, number] => [(c[0] / c[2] * 0.5 + 0.5) * st.W, (1 - (c[1] / c[2] * 0.5 + 0.5)) * st.H];
		ctx.beginPath();
		let pen = false;
		for (let i = 0; i < n; i++) {
			let a = C[i], b = C[(i + 1) % n];
			const fa = a[2] > eps, fb = b[2] > eps;
			if (!fa && !fb) { pen = false; continue; }
			if (!fa || !fb) {
				const t = (a[2] - eps) / (a[2] - b[2]);
				const c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, eps];
				fa ? b = c : a = c;
			}
			const A = S(a), B = S(b);
			if (!pen || !fa) ctx.moveTo(A[0], A[1]);
			ctx.lineTo(B[0], B[1]);
			pen = fb;
		}
		ctx.stroke();
	}

	// 月の満ち欠け（星空劇場 labels2d の月と同じ絵＝暗い側は赤黒・輝面は暖白・終端線は半楕円）。相はカメラから見た位相角 α（太陽‐月‐目）
	// ＝輝面比 (1+cosα)/2。半径が小さい（<2.5 device px）間は点だけ（欠けが読めない）
	// 惑星も同じ絵で描く（寄って円盤が見える大きさになった時・2026-12-21 天体を注視できるようにした）＝dark・lit に天体の色
	function drawMoon(st: CameraState, s: Proj, M: V3, r: number, sun: V3, dark = "rgb(72,22,15)", lit = "rgb(250,246,232)", dot = "rgb(234,234,234)"): void {
		const dpr = st.dpr || 1;
		if (r < 2.5 * dpr) { ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7); ctx.fillStyle = dot; ctx.fill(); return; }
		const S = [sun[0] - M[0], sun[1] - M[1], sun[2] - M[2]], sl = Math.hypot(S[0], S[1], S[2]) || 1;
		const E = st.eye, v = [E[0] - M[0], E[1] - M[1], E[2] - M[2]], vl = Math.hypot(v[0], v[1], v[2]) || 1;
		const k = Math.max(0, Math.min(1, (1 + (v[0] * S[0] + v[1] * S[1] + v[2] * S[2]) / (vl * sl)) / 2));
		const d = vl * 0.02, s2 = proj(st, [M[0] + S[0] / sl * d, M[1] + S[1] / sl * d, M[2] + S[2] / sl * d]);   // 月から太陽へ一歩＝その投影の向き
		const th = s2 ? Math.atan2(s2.y - s.y, s2.x - s.x) : 0;
		ctx.save();
		ctx.translate(s.x, s.y); ctx.rotate(th);   // +x＝太陽方向
		ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
		ctx.fillStyle = dark; ctx.fill();
		ctx.beginPath();
		ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
		ctx.scale(Math.max(1e-3, Math.abs(2 * k - 1)) * Math.sign(2 * k - 1 || 1), 1);
		ctx.arc(0, 0, r, Math.PI / 2, Math.PI * 1.5);
		ctx.fillStyle = lit; ctx.fill();
		ctx.restore();
	}

	function frame(cam: CameraPose, W: number, H: number, active: boolean): void {
		hits = [];
		if (!active) { if (cv.style.display !== "none") { cv.style.display = "none"; } return; }
		if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
		cv.style.display = "";
		const fade = solarFade(cam.zoom, !!focus);   // z1→z0.5 で出現（星空劇場の作法）。天体を注視中は地球が遠い＝薄めない
		ctx.clearRect(0, 0, W, H);
		if (!fade) return;
		const now = nowOf(), date = new Date(now);
		const gmst = gmstAt(now);   // engine renderer と同じ ephem/sun
		const cg = Math.cos(gmst), sg = Math.sin(gmst);
		const st = cameraState(cam, W, H); st.W = W; st.H = H;
		const dpr = cam.dpr || 1; hitDpr = dpr;
		const pE = bodyPos("earth", date);   // 日心黄道（AU）
		const geo = (p: ArrayLike<number>): V3 => eclToWorld([p[0] - pE[0], p[1] - pE[1], p[2] - pE[2]], cg, sg);
		// 開帳の順序（本人裁定 2026-08-10）：まず自分の一本道（地球軌道）だけ。他の惑星の軌道は、
		// 地球の軌道が「円」として認識できる深さ（太陽が視野に入る頃＝1AUが画面高2.2倍→1.2倍）で開帳。
		// 肉眼惑星の点は常時（実際の夜空に見える光点＝正直）・望遠鏡級（天王星以遠）の点と名前は開帳と同時
		const auPx = AU_UNIT * st.focal / Math.max(st.camDist, 1e-9);
		const others = Math.max(0, Math.min(1, (2.2 * H - auPx) / H));
		// 注視中の天体は地球と同じ扱い（Kenji 2026-12-22「軌道を消すかどうかは地球に合わせて」）＝自分の軌道は常時・他の軌道は同じ距離の決まりで開帳
		const home = !focus ? "earth" : byId[focus] ? focus : satById[focus]?.parent ?? "earth";   // 衛星を注視中は親の惑星の軌道（月＝地球）
		const NAKED: Record<string, number> = { mercury: 1, venus: 1, mars: 1, jupiter: 1, saturn: 1 };

		// 1) 軌道線（日心楕円を地心へ平行移動＝地球の公転軌道は画面中心を貫く）。月軌道は寄っている時だけ
		ctx.lineWidth = Math.max(1, dpr);
		// 地球の円盤の上には軌道線を描かない（本人 2026-12-04「惑星の上には軌道がない方がいい」）。この canvas は engine 球の
		// 直上＝深度が無い＝地球の公転軌道（画面中心を貫く）と月軌道の手前側がそのまま球に乗っていた。円盤を evenodd で抜いて描く
		// engine 地球の見かけ半径(device px)＝目から地心までの奥行きで（他の天体を注視している時は地球が注視点でない＝camDist で測れない）
		const e0 = proj(st, [0, 0, 0]), globePx = e0 ? st.focal / Math.max(e0.w, 1e-9) : 0;
		const eS = globePx > 1 ? e0 : null;
		// 寄った時の /solar/ の退場（他の軌道を薄める）は持ち込まない＝軌道の出し入れは上の開帳の決まりだけ
		const keep = 1;
		ctx.save();
		if (eS) { ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(eS.x, eS.y, globePx * 1.02 + 0.5 * dpr, 0, 7); ctx.clip("evenodd"); }
		for (const b of BODIES) {
			if (b.id === "sun" || b.id === "moon") continue;
			const oa = (b.id === home ? 1 : others) * 0.34 * fade * keep;
			if (oa < 0.01) continue;
			ctx.strokeStyle = `rgba(${b.color.map(c => Math.round(c * 255)).join(",")},${oa})`;
			strokeWorldLoop(st, orbitOf(b.id, now).map(geo));
		}
		const moonR = 0.00257 * AU_UNIT;   // 月軌道の目安半径（単位球）
		const moonPx = moonR * st.focal / Math.max(st.camDist, 1e-9);
		if (moonPx > 14 && moonPx < H * 4) {
			ctx.strokeStyle = `rgba(200,200,200,${0.3 * fade * keep})`;
			strokeWorldLoop(st, moonOrbitGeo(now).map(p => eclToWorld(p, cg, sg)));
		}
		ctx.restore();

		// 2) 天体：太陽=グロー＋芯、惑星=最小px下駄つきの点。地球は engine 球が約3pxを切ってから代打
		const labels: Array<{ s: Proj; b: Body; r: number; a: number }> = [];
		for (const b of BODIES) {
			const isEarth = b.id === "earth";
			// 点の点灯：太陽・地球・月・肉眼惑星=常時／望遠鏡級（天王星・海王星・冥王星）=軌道の開帳と同時
			const dotA = (isEarth || b.id === home || b.id === "sun" || b.id === "moon" || NAKED[b.id]) ? 1 : others;
			if (dotA < 0.02) continue;
			if (isEarth && globePx > 3) { const s = proj(st, [0, 0, 0]); if (s) { labels.push({ s, b, r: globePx, a: 1 }); hits.push({ id: b.id, x: s.x, y: s.y, r: globePx }); } continue; }
			const pw = isEarth ? [0, 0, 0] : geo(bodyPos(b.id, date));
			const s = proj(st, pw);
			if (!s || s.x < -60 || s.x > W + 60 || s.y < -60 || s.y > H + 60) continue;
			const trueR = (b.radiusKm / KM_PER_UNIT) * st.focal / s.w;
			const solid = gpu && solid3D(b.id, trueR, dpr, globePx, sunCorePx(cam.zoom, dpr));   // 3D の球が描く＝ここは円盤を塗らない（暈・名前・当たり・輪は描く）
			if (b.id === "sun") {
				// 星空劇場（z≥1・labels2d の sunSprite）と同じ絵・同じ大きさ（芯＝z で変わる・暈＝その 6 倍）・薄めない＝z1 の境で飛ばない（2026-12-20）
				const r = Math.max(trueR, sunCorePx(cam.zoom, dpr)), gr = 6 * r;   // 芯の半径＝labels2d の sunRadiusCss と同じ式（z1 で 8 CSS px・引くほど小さく）
				if (eS && s.w > eS.w && Math.hypot(s.x - eS.x, s.y - eS.y) < globePx) continue;   // 地球の向こう側は隠れる
				const g = ctx.createRadialGradient(s.x, s.y, r * 0.6, s.x, s.y, gr);
				g.addColorStop(0, "rgba(255,240,200,0.55)"); g.addColorStop(0.25, "rgba(255,215,150,0.18)"); g.addColorStop(1, "rgba(255,200,130,0)");
				ctx.fillStyle = g;
				ctx.fillRect(s.x - gr, s.y - gr, gr * 2, gr * 2);
				if (!solid) {
					const c = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
					c.addColorStop(0, "rgb(255,255,250)"); c.addColorStop(0.8, "rgb(255,250,228)"); c.addColorStop(1, "rgba(255,236,190,0.9)");
					ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7); ctx.fillStyle = c; ctx.fill();
				}
			} else if (b.id === "moon") {
				// 月＝星空劇場（z≥1）の月と同じ点・同じ大きさ・同じ満ち欠け（本人 2026-12-20「影を見える内は入れませんか」）。
				// 劇場の円盤は半径 8 CSS px＝ここも同じ下駄から始め、地球が小さくなるにつれて地球の 0.4 倍まで縮める（月が地球より大きく見えない）
				const r = Math.max(trueR, Math.min(MOON_R_CSS * dpr, globePx * 0.4), dpr);
				// 地球の向こう側（目から地心より遠く・円盤の内側）は地球に隠れる
				if (eS && s.w > eS.w && Math.hypot(s.x - eS.x, s.y - eS.y) < globePx) continue;
				if (!solid) drawMoon(st, s, pw, r, geo(bodyPos("sun", date)));
			} else {
				const r = Math.max(1.3 * dpr, trueR);
				const dotC = `rgba(${b.color.map(c => Math.round(160 + c * 95)).join(",")},${0.95 * fade * dotA})`;
				if (solid) { /* 3D の球が描く */ }
				else if (r >= 2.5 * dpr && !isEarth) {   // 寄って円盤が見える＝太陽の側だけ明るい球（月と同じ満ち欠けの絵・色は天体の色）
					const c = b.color.map(v => Math.round(v * 255));
					ctx.save(); ctx.globalAlpha = fade * dotA;
					const ring = b.ring && trueR > 4 * dpr ? b.ring : null;
					if (ring) drawRing(st, pw, b.radiusKm / KM_PER_UNIT, ring.inner, ring.outer, b.rot, false);
					drawMoon(st, s, pw, r, geo(bodyPos("sun", date)), `rgb(${c.map(v => Math.round(v * 0.12)).join(",")})`, `rgb(${c.join(",")})`, dotC);
					if (ring) drawRing(st, pw, b.radiusKm / KM_PER_UNIT, ring.inner, ring.outer, b.rot, true);
					ctx.restore();
				} else {
					ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7);
					ctx.fillStyle = dotC;
					ctx.fill();
				}
			}
			hits.push({ id: b.id, x: s.x, y: s.y, r: Math.max(trueR, 3 * dpr) });
			if (b.id === focus && trueR < 12 * dpr) {   // 注視中の天体＝細い輪で囲む（点の大きさの惑星でもどれを見ているか分かる・球が大きく見えたら要らない）
				ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(trueR, 3 * dpr) + 6 * dpr, 0, 7);
				ctx.strokeStyle = `rgba(150,180,255,${0.8 * fade})`; ctx.lineWidth = 1.2 * dpr; ctx.stroke();
			}
			// 名前：太陽・地球・月=常時／惑星は軌道の開帳と同時（近圏の空に名札を並べない＝実際の夜空の顔）
			if (trueR < Math.min(W, H) / 4) labels.push({ s, b, r: Math.max(3 * dpr, trueR), a: (isEarth || b.id === home || b.id === "sun" || b.id === "moon") ? 1 : others });   // 寄って画面の 1/4 を越えた天体の名前は引っ込める（/solar/ と同じ）
		}

		// 2b) 主な衛星（/solar/ と同じ顔ぶれ）：カメラが親に寄った時だけ（親ごとに一番外の衛星の軌道半径の 9.5 倍の距離）＝全景は惑星だけ。
		//     軌道（その時刻の楕円）・点・名前。大きく見えたら 3D の球（solid）。親の点に埋まる間（画面で 8 px 未満）は出さない
		const E = st.eye;
		for (const sb of SATELLITES) {
			const pw0 = geo(bodyPos(sb.parent, date)), near = SAT_NEAR[sb.parent] * AU_UNIT;
			if (Math.hypot(pw0[0] - E[0], pw0[1] - E[1], pw0[2] - E[2]) > near) continue;
			const ps = proj(st, pw0);
			const o = satOrbitPoints(sb.id, date, 192), pts: V3[] = [];
			for (let i = 0; i < o.length / 3; i++) pts.push(geo([o[i * 3], o[i * 3 + 1], o[i * 3 + 2]]));
			ctx.save(); ctx.lineWidth = Math.max(1, dpr); ctx.strokeStyle = `rgba(${sb.color.map(c => Math.round(120 + c * 100)).join(",")},${0.28 * fade})`;
			strokeWorldLoop(st, pts); ctx.restore();
			const pw = geo(satPos(sb.id, date)), s = proj(st, pw);
			if (!s || s.x < -60 || s.x > W + 60 || s.y < -60 || s.y > H + 60) continue;
			if (ps && Math.hypot(s.x - ps.x, s.y - ps.y) < 8 * dpr) continue;
			const trueR = (sb.radiusKm / KM_PER_UNIT) * st.focal / s.w;
			if (!(gpu && trueR >= 2.5 * dpr)) {
				ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(1.2 * dpr, trueR), 0, 7);
				ctx.fillStyle = `rgba(${sb.color.map(c => Math.round(150 + c * 105)).join(",")},${0.95 * fade})`; ctx.fill();
			}
			hits.push({ id: sb.id, x: s.x, y: s.y, r: Math.max(trueR, 3 * dpr) });
			if (sb.id === focus && trueR < 12 * dpr) { ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(trueR, 3 * dpr) + 6 * dpr, 0, 7); ctx.strokeStyle = `rgba(150,180,255,${0.8 * fade})`; ctx.lineWidth = 1.2 * dpr; ctx.stroke(); }
			if (trueR < Math.min(W, H) / 4) labels.push({ s, b: sb as unknown as Body, r: Math.max(3 * dpr, trueR), a: 0.85 });
		}
		// 2c) 月の地名（IAU の主な地名 2,023・UI の言語）：月が画面で大きく見えた時だけ（/solar/ と同じ間引き）
		drawMoonNames(st, geo(bodyPos("moon", date)), date, dpr, W, H, fade);

		// 3) 名前（星空家具の等幅・淡い星明かり色）。月は地球に埋まる間は無記名
		ctx.font = `${Math.round(11 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
		ctx.textBaseline = "middle";
		// 置き場は常に天体の右（x＝右端＋5px から書き始める）＝RTL の頁では canvas の既定（direction=inherit・start 揃え）だと
		// 文字が左へ伸びて円盤に重なる（ar/he/fa/ur・2026-09-19）。並べ方だけ ltr に固定＝アラビア文字の組みは文字列の中で正しく残る
		ctx.direction = "ltr"; ctx.textAlign = "left";
		const placed: Array<{ x: number; y: number }> = [];
		for (const L of labels) {
			if (L.a < 0.02) continue;
			if (L.b.id === "moon") {
				const e = labels.find(o => o.b.id === "earth");
				if (e && Math.hypot(e.s.x - L.s.x, e.s.y - L.s.y) < 12 * dpr) continue;
			}
			let x = L.s.x + L.r + 5 * dpr, y = L.s.y;
			for (let g = 0; g < 8 && placed.some(p => Math.abs(p.x - x) < 70 * dpr && Math.abs(p.y - y) < 13 * dpr); g++) y += 13 * dpr;
			placed.push({ x, y });
			ctx.fillStyle = `rgba(205,214,230,${0.85 * fade * L.a})`;
			const text = nameOf(L.b.id), tw = ctx.measureText(text).width;
			ctx.fillText(text, x, y);
			hits.push({ id: L.b.id, x: x + tw / 2, y, r: Math.max(tw / 2, 6 * dpr) - 10 * dpr });   // 名前もクリックで訪問（/solar/ のラベルと同じ）   // 名前は UI の言語（sky/names.js＝Pages の sky/names）・無ければ従来の和名
		}
	}
	// 土星の環（寄った時だけ）：平らな輪（内縁〜外縁の帯）を塗る。環の面＝自転軸に垂直。軸は IAU の極（赤道 J2000 の ra/dec）→ engine の向き（GMST で回す）。
	// 奥の半分は本体の前に・手前の半分は本体の後に塗る（front＝手前の半分だけ）＝本体が奥の環を隠し、手前の環が本体に掛かる
	function drawRing(st: CameraState, c: V3, R: number, inner: number, outer: number, rot: { ra: number; dec: number }, front: boolean): void {
		const g = gmstAt(nowOf()), cg = Math.cos(g), sg = Math.sin(g);
		const ra = rot.ra * Math.PI / 180, de = rot.dec * Math.PI / 180;
		const eq = [Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)];   // 赤道 J2000（x＝春分・z＝天の北極）
		const ax = [eq[0], eq[2], eq[1]], n = [ax[0] * cg + ax[2] * sg, ax[1], ax[2] * cg - ax[0] * sg];   // engine の軸の並び（y＝北極）→ GMST で回す（eclToWorld と同じ）
		let u = [n[1], -n[0], 0]; const ul = Math.hypot(u[0], u[1]) || 1; u = [u[0] / ul, u[1] / ul, 0];
		const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
		const N = 128, sc = proj(st, c); if (!sc) return;
		const ring = (k: number) => { const o: Array<Proj | null> = []; for (let i = 0; i < N; i++) { const t = i / N * Math.PI * 2, cs = Math.cos(t) * k * R, sn = Math.sin(t) * k * R;
			o.push(proj(st, [c[0] + u[0] * cs + v[0] * sn, c[1] + u[1] * cs + v[1] * sn, c[2] + u[2] * cs + v[2] * sn])); } return o; };
		const O = ring(outer), I = ring(inner);
		if (O.some(q => !q) || I.some(q => !q)) return;
		ctx.fillStyle = "rgba(215,200,160,0.55)";
		if (!front) {   // 輪全体（外縁と内縁を evenodd で抜く）＝本体の前に塗る＝奥の半分は本体に隠れる
			ctx.beginPath();
			O.forEach((q, i) => i ? ctx.lineTo(q!.x, q!.y) : ctx.moveTo(q!.x, q!.y)); ctx.closePath();
			I.forEach((q, i) => i ? ctx.lineTo(q!.x, q!.y) : ctx.moveTo(q!.x, q!.y)); ctx.closePath();
			ctx.fill("evenodd");
			return;
		}
		// 手前の半分＝本体の中心より目に近い点の続き（輪の上で連続した半周）
		const near = O.map(q => q!.w < sc.w);
		let s0 = near.findIndex((f, i) => f && !near[(i + N - 1) % N]);
		if (s0 < 0) return;
		const idx: number[] = []; for (let k = 0; k < N && near[(s0 + k) % N]; k++) idx.push((s0 + k) % N);
		ctx.beginPath();
		idx.forEach((i, j) => j ? ctx.lineTo(O[i]!.x, O[i]!.y) : ctx.moveTo(O[i]!.x, O[i]!.y));
		for (let j = idx.length - 1; j >= 0; j--) ctx.lineTo(I[idx[j]]!.x, I[idx[j]]!.y);
		ctx.closePath(); ctx.fill();
	}
	// 画面の点（CSS px）に一番近い天体（円盤の縁から 16 px 以内）
	function pick(xCss: number, yCss: number): string | null {
		const x = xCss * hitDpr, y = yCss * hitDpr;
		let best: string | null = null, bestD = 16 * hitDpr;
		for (const h of hits) { const d = Math.hypot(h.x - x, h.y - y) - h.r; if (d < bestD) { bestD = d; best = h.id; } }
		return best;
	}
	return { frame, pick, name: nameOf, targetOf: (id, ms) => targetLLH(bodyWorld(id, ms)), worldOf: (id, ms) => bodyWorld(id, ms) as [number, number, number], targetAt: p => targetLLH(p), get focus() { return focus; }, set focus(v) { focus = v; },
		get gpu() { return gpu; }, set gpu(v) { gpu = v; } };
}
