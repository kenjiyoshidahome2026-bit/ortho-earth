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
import { BODIES, bodyPos, moonGeo, orbitPointsThrough, smoothLoop, EPS, AU_KM } from "@ortho-earth/ephem";
import { gmstAt } from "@ortho-earth/ephem/sun";
import type { CameraPose, CameraState } from "@ortho-earth/core/camera";
import type { Body } from "@ortho-earth/ephem";
import type { SkyNames } from "./sky/names.ts";

type V3 = number[];
/** 投影した点（device px・w＝clip の w） */
interface Proj { x: number; y: number; w: number }
/** 太陽系圏の手綱（render() 毎に frame） */
export interface SolarSky { frame(cam: CameraPose, W: number, H: number, active: boolean): void }

const KM_PER_UNIT = 6371;                    // engine 単位球＝地球半径
const AU_UNIT = AU_KM / KM_PER_UNIT;         // 1AU＝約23481単位
// 和名＝名前表（sky/names.js）が無い時の既定（読込前・古いパック）。UI の言語の名前は createSolarSky の names から
const NAMES_JA: Record<string, string> = { sun: "太陽", mercury: "水星", venus: "金星", earth: "地球", moon: "月",
	mars: "火星", jupiter: "木星", saturn: "土星", uranus: "天王星", neptune: "海王星", pluto: "冥王星" };
const cE = Math.cos(EPS), sE = Math.sin(EPS);
const MOON_R_CSS = 8;   // 星空劇場の月の円盤の半径（labels2d の MOON_R と同じ・CSS px）

// 黄道XYZ(AU)→engine地球固定XYZ(単位球)。gmst=(cos,sin)。
// 手順：黄道→赤道（planets.js toRaDec と同式）→engine軸並べ替え（y=北極）→GMST回転（STARS_VS と同式）
function eclToWorld(p: ArrayLike<number>, cg: number, sg: number): V3 {
	const yq = p[1] * cE - p[2] * sE, zq = p[1] * sE + p[2] * cE;
	const x = p[0] * AU_UNIT, y = zq * AU_UNIT, z = yq * AU_UNIT;
	return [x * cg + z * sg, y, z * cg - x * sg];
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
	function drawMoon(st: CameraState, s: Proj, M: V3, r: number, sun: V3): void {
		const dpr = st.dpr || 1;
		if (r < 2.5 * dpr) { ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7); ctx.fillStyle = "rgb(234,234,234)"; ctx.fill(); return; }
		const S = [sun[0] - M[0], sun[1] - M[1], sun[2] - M[2]], sl = Math.hypot(S[0], S[1], S[2]) || 1;
		const E = st.eye, v = [E[0] - M[0], E[1] - M[1], E[2] - M[2]], vl = Math.hypot(v[0], v[1], v[2]) || 1;
		const k = Math.max(0, Math.min(1, (1 + (v[0] * S[0] + v[1] * S[1] + v[2] * S[2]) / (vl * sl)) / 2));
		const d = vl * 0.02, s2 = proj(st, [M[0] + S[0] / sl * d, M[1] + S[1] / sl * d, M[2] + S[2] / sl * d]);   // 月から太陽へ一歩＝その投影の向き
		const th = s2 ? Math.atan2(s2.y - s.y, s2.x - s.x) : 0;
		ctx.save();
		ctx.translate(s.x, s.y); ctx.rotate(th);   // +x＝太陽方向
		ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
		ctx.fillStyle = "rgb(72,22,15)"; ctx.fill();
		ctx.beginPath();
		ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
		ctx.scale(Math.max(1e-3, Math.abs(2 * k - 1)) * Math.sign(2 * k - 1 || 1), 1);
		ctx.arc(0, 0, r, Math.PI / 2, Math.PI * 1.5);
		ctx.fillStyle = "rgb(250,246,232)"; ctx.fill();
		ctx.restore();
	}

	function frame(cam: CameraPose, W: number, H: number, active: boolean): void {
		if (!active) { if (cv.style.display !== "none") { cv.style.display = "none"; } return; }
		if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
		cv.style.display = "";
		const fade = Math.max(0, Math.min(1, (1 - cam.zoom) / 0.5));   // z1→z0.5 で出現（星空劇場の作法）
		ctx.clearRect(0, 0, W, H);
		if (!fade) return;
		const now = nowOf(), date = new Date(now);
		const gmst = gmstAt(now);   // engine renderer と同じ ephem/sun
		const cg = Math.cos(gmst), sg = Math.sin(gmst);
		const st = cameraState(cam, W, H); st.W = W; st.H = H;
		const dpr = cam.dpr || 1;
		const pE = bodyPos("earth", date);   // 日心黄道（AU）
		const geo = (p: ArrayLike<number>): V3 => eclToWorld([p[0] - pE[0], p[1] - pE[1], p[2] - pE[2]], cg, sg);
		// 開帳の順序（本人裁定 2026-08-10）：まず自分の一本道（地球軌道）だけ。他の惑星の軌道は、
		// 地球の軌道が「円」として認識できる深さ（太陽が視野に入る頃＝1AUが画面高2.2倍→1.2倍）で開帳。
		// 肉眼惑星の点は常時（実際の夜空に見える光点＝正直）・望遠鏡級（天王星以遠）の点と名前は開帳と同時
		const auPx = AU_UNIT * st.focal / Math.max(st.camDist, 1e-9);
		const others = Math.max(0, Math.min(1, (2.2 * H - auPx) / H));
		const NAKED: Record<string, number> = { mercury: 1, venus: 1, mars: 1, jupiter: 1, saturn: 1 };

		// 1) 軌道線（日心楕円を地心へ平行移動＝地球の公転軌道は画面中心を貫く）。月軌道は寄っている時だけ
		ctx.lineWidth = Math.max(1, dpr);
		// 地球の円盤の上には軌道線を描かない（本人 2026-12-04「惑星の上には軌道がない方がいい」）。この canvas は engine 球の
		// 直上＝深度が無い＝地球の公転軌道（画面中心を貫く）と月軌道の手前側がそのまま球に乗っていた。円盤を evenodd で抜いて描く
		const globePx = st.focal / Math.max(st.camDist, 1e-9);   // engine 地球の見かけ半径(device px)
		const eS = globePx > 1 ? proj(st, [0, 0, 0]) : null;
		ctx.save();
		if (eS) { ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(eS.x, eS.y, globePx * 1.02 + 0.5 * dpr, 0, 7); ctx.clip("evenodd"); }
		for (const b of BODIES) {
			if (b.id === "sun" || b.id === "moon") continue;
			const oa = (b.id === "earth" ? 1 : others) * 0.34 * fade;
			if (oa < 0.01) continue;
			ctx.strokeStyle = `rgba(${b.color.map(c => Math.round(c * 255)).join(",")},${oa})`;
			strokeWorldLoop(st, orbitOf(b.id, now).map(geo));
		}
		const moonR = 0.00257 * AU_UNIT;   // 月軌道の目安半径（単位球）
		const moonPx = moonR * st.focal / Math.max(st.camDist, 1e-9);
		if (moonPx > 14 && moonPx < H * 4) {
			ctx.strokeStyle = `rgba(200,200,200,${0.3 * fade})`;
			strokeWorldLoop(st, moonOrbitGeo(now).map(p => eclToWorld(p, cg, sg)));
		}
		ctx.restore();

		// 2) 天体：太陽=グロー＋芯、惑星=最小px下駄つきの点。地球は engine 球が約3pxを切ってから代打
		const labels: Array<{ s: Proj; b: Body; r: number; a: number }> = [];
		for (const b of BODIES) {
			const isEarth = b.id === "earth";
			// 点の点灯：太陽・地球・月・肉眼惑星=常時／望遠鏡級（天王星・海王星・冥王星）=軌道の開帳と同時
			const dotA = (isEarth || b.id === "sun" || b.id === "moon" || NAKED[b.id]) ? 1 : others;
			if (dotA < 0.02) continue;
			if (isEarth && globePx > 3) { const s = proj(st, [0, 0, 0]); if (s) labels.push({ s, b, r: globePx, a: 1 }); continue; }
			const pw = isEarth ? [0, 0, 0] : geo(bodyPos(b.id, date));
			const s = proj(st, pw);
			if (!s || s.x < -60 || s.x > W + 60 || s.y < -60 || s.y > H + 60) continue;
			const trueR = (b.radiusKm / KM_PER_UNIT) * st.focal / s.w;
			if (b.id === "sun") {
				// 星空劇場（z≥1・labels2d の sunSprite）と同じ絵・同じ大きさ（芯＝z で変わる・暈＝その 6 倍）・薄めない＝z1 の境で飛ばない（2026-12-20）
				const r = Math.max(trueR, Math.max(3, Math.min(28, MOON_R_CSS * Math.pow(2, (cam.zoom - 1) * 0.5))) * dpr), gr = 6 * r;   // 芯の半径＝labels2d の sunRadiusCss と同じ式（z1 で 8 CSS px・引くほど小さく）
				if (eS && s.w > eS.w && Math.hypot(s.x - eS.x, s.y - eS.y) < globePx) continue;   // 地球の向こう側は隠れる
				const g = ctx.createRadialGradient(s.x, s.y, r * 0.6, s.x, s.y, gr);
				g.addColorStop(0, "rgba(255,240,200,0.55)"); g.addColorStop(0.25, "rgba(255,215,150,0.18)"); g.addColorStop(1, "rgba(255,200,130,0)");
				ctx.fillStyle = g;
				ctx.fillRect(s.x - gr, s.y - gr, gr * 2, gr * 2);
				const c = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
				c.addColorStop(0, "rgb(255,255,250)"); c.addColorStop(0.8, "rgb(255,250,228)"); c.addColorStop(1, "rgba(255,236,190,0.9)");
				ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7); ctx.fillStyle = c; ctx.fill();
			} else if (b.id === "moon") {
				// 月＝星空劇場（z≥1）の月と同じ点・同じ大きさ・同じ満ち欠け（本人 2026-12-20「影を見える内は入れませんか」）。
				// 劇場の円盤は半径 8 CSS px＝ここも同じ下駄から始め、地球が小さくなるにつれて地球の 0.4 倍まで縮める（月が地球より大きく見えない）
				const r = Math.max(trueR, Math.min(MOON_R_CSS * dpr, globePx * 0.4), dpr);
				// 地球の向こう側（目から地心より遠く・円盤の内側）は地球に隠れる
				if (eS && s.w > eS.w && Math.hypot(s.x - eS.x, s.y - eS.y) < globePx) continue;
				drawMoon(st, s, pw, r, geo(bodyPos("sun", date)));
			} else {
				const r = Math.max(1.3 * dpr, trueR);
				ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 7);
				ctx.fillStyle = `rgba(${b.color.map(c => Math.round(160 + c * 95)).join(",")},${0.95 * fade * dotA})`;
				ctx.fill();
			}
			// 名前：太陽・地球・月=常時／惑星は軌道の開帳と同時（近圏の空に名札を並べない＝実際の夜空の顔）
			labels.push({ s, b, r: Math.max(3 * dpr, trueR), a: (isEarth || b.id === "sun" || b.id === "moon") ? 1 : others });
		}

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
			ctx.fillText(names?.body(L.b.id) || NAMES_JA[L.b.id], x, y);   // 名前は UI の言語（sky/names.js＝Pages の sky/names）・無ければ従来の和名
		}
	}
	return { frame };
}
