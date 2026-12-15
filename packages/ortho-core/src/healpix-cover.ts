// HEALPix のタイル選び＝視野を覆うタイルを、画面上の大きさに合う段で重なりなく選ぶ（docs/design/healpix.md §6 の 4 段目・2026-11-27）。
// メルカトルの selectLOD（tilecover.ts）と同じ考え（画面の標本点 → 根 → 画面上で大きければ 4 分割）を、HEALPix の四分木でやり直したもの。tilecover.ts は触らない。
//   ・含む判定は経緯度の矩形ではなく番地で：標本点の最も細かい段の番号を取っておき、「その祖先か」で見る（タイルは菱形＝矩形の重なりでは見られない）
//   ・大きさは縁をなぞった長さ（表側に見えている辺）の最大＝画面上のタイルの 1 辺の px
// 地形のリフト球（groundR・farR）は標本と縁の射影で見る（tilecover の selectLOD と同じ考え・2026-12-04）。地平線ぎわの持ち上げ・地下の目はまだ見ない。
import { cameraState, unproject, projectInto, WORLD_PX, type CameraPose, type CameraState } from "./camera.ts";
import { lonLatToNest, hpxBoundary, hpxId, HPX_MAX_ORDER, type HpxTile } from "./healpix.ts";

export interface SelectHpxOptions {
	/** 段の範囲（目録の minOrder／maxOrder） */
	minOrder?: number; maxOrder?: number;
	/** タイルごとの最も細かい段（2026-12-05・日本だけ Norder 13）。maxOrder（全体の上限・標本の段）を越えない値を返す */
	maxOrderAt?: ((order: number, npix: number) => number) | null;
	/** 画面上の 1 辺がこれより大きいタイルは割る（px） */
	tilePx?: number;
	/** 画面の標本の格子（grid+1 の 2 乗の点） */
	grid?: number;
	/** 前回割ったタイル（hpxId）。渡すと、一度割ったタイルは tilePx×stickyRatio まで縮むまで割ったまま＝境でのばたつきを止める */
	sticky?: Set<number> | null; stickyRatio?: number;
	/** 割ったタイルの hpxId をここへ書く（次回の sticky に渡す） */
	splitOut?: Set<number> | null;
	/** 段飛ばし（2026-12-10）：minOrder から先は stride 段ずつ割る（4^stride 枚の子）。割る閾は farPx（既定 tilePx） */
	stride?: number; farPx?: number;
	/** 段飛ばしで、注視点のタイル（同じ段）の画面の大きさのこの割合より大きければ割る（farPx と小さい方）＝平らな画面は必ず細かい段まで・遠景だけ粗く（2026-12-16）。0＝使わない */
	farRel?: number;
	/** 段飛ばしで、その段の中身が持つ最も大きい z（束の作り＝段 N は z N+1〜N+3）。与えると、タイルの画面の大きさから見た「そのタイルの所の z」がこれを超えたら割る（2026-12-16・画面の大きさ・画素に依らない） */
	contentMaxZoom?: ((order: number) => number) | null;
	/** 段を選ぶ画面の大きさの上限（CSS px・長い辺）。超える画面は、この大きさの画面を拡大した時と同じ段を選ぶ＝枚数が画面の広さで青天井にならない（2026-12-16 Kenji「最大サイズ（2K）を設定して超える画面は SCALE」）。0＝上限なし */
	maxScreenPx?: number;
	/** 選ぶ枚数の上限（越えたら、それ以上は割らない） */
	maxTiles?: number;
	/** 大きさを「タイルの中で一番手前の所の縮尺」で測る（既定 false＝辺の全長）。傾けた視点で、奥のタイル（菱形）の手前へ突き出た隅が粗い段のまま画面の中央へ食い込むのを無くす。
	 *  真上からの視点では答えは同じ。傾けると選ぶ枚数が 2〜5 割増える（60° の z15 の東京で 41 → 53 枚）＝通信の重さを測ってから既定にする（2026-12-02） */
	near?: boolean;
	/** 地形のリフト球の半径（既定 1＝海面）。注視点の地面の高さ＝高い地面（南極の氷 3 km）は海面の球より手前・上に映る＝海面で測ると画面の下端の
	 *  タイルが「画面の外」として落ち、下端に地面の抜け（灰色の三角）が出た（2026-12-04 実機）。標本と縁を海面とこの球の両方で測って合わせる */
	groundR?: number;
	/** 遠景のリフト球の半径（既定＝groundR）：見えている地面の最大の高さ。縁の射影はこの球でも測る */
	farR?: number;
}
interface Node { order: number; npix: number; s: number[] | null }
const Q: number[] = [];   // projectInto の受け（配列＝カメラの後ろの点は 6 要素で返る＝見分けに使う）

/** 視野を覆う HEALPix のタイル（重なりなし・近い所ほど細かい段）。地球が画面に無ければ [] */
/** 2026-12-07：分割の閾値 tilePx を CSS px で数える（＝×cam.dpr）。MapLibre と同じ数え方。on は globe.ts（main）と renderworker（init）が立てる。?selcss=0＝従来（device px） */
export const selCss = { on: false };
export function selectHpxLOD(cam: CameraPose, W: number, H: number, { minOrder = 0, maxOrder = 12, maxOrderAt = null, tilePx = 560, grid = 10, sticky = null, stickyRatio = 0.8, splitOut = null, maxTiles = 400, near = false, groundR = 1, farR = groundR, stride = 1, farPx = 0, farRel = 0, contentMaxZoom = null, maxScreenPx = 0 }: SelectHpxOptions = {}): HpxTile[] {
	if (!(W > 0 && H > 0)) return [];
	const M = memoFor(cam, W, H), st = M.st, deep = Math.min(HPX_MAX_ORDER, Math.max(maxOrder, minOrder));
	// リフト球は目より下の物だけ使う（球が目を呑むと unproject の出口が地球の裏側＝ゴミの標本）
	const eyeR = Math.hypot(st.eye[0], st.eye[1], st.eye[2]), radii = [1, ...[groundR, farR].filter((r, i, a) => r > 1 && r < eyeR && a.indexOf(r) === i)];
	// 標本：画面の格子の点を地球へ落とし、最も細かい段の番号にしておく（どのタイルの中か＝祖先かどうか、で分かる）。経緯度は同じカメラの間で使い回す
	const sk = grid + "|" + radii.join(","); let lls = M.samples.get(sk);
	if (!lls) { lls = sampleLonLats(st, W, H, grid, radii); M.samples.set(sk, lls); }
	const nest: number[] = [];
	for (let i = 0; i < lls.length; i += 2) nest.push(lonLatToNest(lls[i], lls[i + 1], deep));
	nest.push(lonLatToNest(cam.center[0], cam.center[1], deep));   // 注視点は必ず覆う
	if (selCss.on) tilePx *= cam.dpr || 1;
	// 段飛ばしの閾 farPx は CSS の px（2026-12-16・Kenji の Retina＝2 倍では同じ閾が半分の大きさに効き、枚数が上限 400 に当たって手前が割られずに残った）
	farPx *= cam.dpr || 1;
	const up = (n: number, order: number): number => Math.floor(n / 4 ** (deep - order));
	// 根＝基底の 12 面ぜんぶ（標本が入らない面も、縁が画面に掛かれば拾う＝地球が画面に小さく映る時の縁の面）。minOrder より粗い段は必ず割る
	const roots: Node[] = []; for (let f = 0; f < 12; f++) roots.push({ order: 0, npix: f, s: [] });
	for (let i = 0; i < nest.length; i++) roots[up(nest[i], 0)].s!.push(i);
	// 注視点での段ごとのタイルの画面の 1 辺（device px）＝z の定義から式で出す（2026-12-16 Kenji「場当たり的」）。
	//   z は正射の縮尺そのもの（camera.ts の radPerDevPx＝2π/(2^z·WORLD_PX·dpr)・緯度によらない）・HEALPix の 1 辺 ≈ √(π/3)/2^order rad。
	//   旧＝注視点のタイルを画面で測っていた＝目の足元を跨ぐと無限大・画面の外だと測れない、で閾が跳んだ（寄って傾けると割らずに N8・N10 が残り建物が消えた）。
	//   式なら測れない場面が無い。contentMaxZoom の閾は centerSize(o)·2^(contentMaxZoom(o)−z) で z が打ち消し合う＝「段によらない一定の大きさを超えたら割る」1 本の規則
	const centerSize = (order: number): number => Math.sqrt(Math.PI / 3) / 2 ** order * 2 ** cam.zoom * WORLD_PX * (cam.dpr || 1) / (2 * Math.PI);
	const scr = maxScreenPx > 0 ? Math.max(1, Math.max(W, H) / (cam.dpr || 1) / maxScreenPx) : 1;
	const out: HpxTile[] = [], stack: (Node & { sz?: number })[] = roots;
	let guard = 0;
	while (stack.length && guard++ < 30000) {
		// 画面で大きいタイルから割る（2026-12-16）：枚数の上限（maxTiles）に当たった時、残るのが遠くの小さなタイルになる（旧＝深さ優先＝手前が割られずに粗いまま残った）。
		//   上限に当たらない時の答えは順によらず同じ
		let bi = stack.length - 1;
		if (out.length + stack.length + 16 > maxTiles * 0.5) { let bs = -Infinity; for (let i = 0; i < stack.length; i++) { const n = stack[i]; n.sz ??= sizeOfR(M, n.order, n.npix, W, H, near, radii); const v = n.sz < 0 ? Infinity : n.sz; if (v > bs) { bs = v; bi = i; } } }
		const t = stack.splice(bi, 1)[0], size = t.sz ?? sizeOfR(M, t.order, t.npix, W, H, near, radii);
		if (size < 0 && !t.s?.length) continue;   // 画面に掛からず、標本も入っていない
		const th = (stride > 1 && farPx > 0 && t.order >= minOrder ? (contentMaxZoom ? centerSize(t.order) * 2 ** (contentMaxZoom(t.order) - cam.zoom) * scr : farRel > 0 ? Math.min(farPx, farRel * centerSize(t.order)) : farPx) : tilePx) * (sticky?.has(hpxId(t.order, t.npix)) ? stickyRatio : 1);
		const by = t.order < minOrder ? 1 : stride;
		// 段飛ばしの content-zoom（2026-12-16）：タイルの大きさは「タイルの見えている所の一番大きな縮尺 × タイルの 1 辺（角）」＝centerSize（z の定義の式）と同じ量で比べる。
		//   旧＝菱形の一番長い辺の画面の長さ：傾けると斜めの辺が縮んで小さく測れ（72° で約 0.74 倍）、注視点の段が替わる z が遅れた。縮尺で測れば目の足元・画面の外・地平線の向こうの縁も特別扱いは要らない
		const cz = !!contentMaxZoom && stride > 1 && farPx > 0 && t.order >= minOrder;
		const ss = cz ? scaleSizeOf(M, t.order, t.npix, t.s, nest.length - 1, lls, cam, W, H, radii) : 0;
		if (cz && ss < 0) continue;   // 縁の外接枠は画面に掛かるが、タイルのどこも画面に映らない（取らない）
		const big = cz ? ss > th : size < 0 || size > th;   // 縁が全部裏（size < 0）なのに標本が入っている＝画面より大きいタイル（地球全体を見ている時の粗い段）＝割る
		if (t.order < minOrder || (t.order < (maxOrderAt ? Math.min(maxOrder, maxOrderAt(t.order, t.npix)) : maxOrder) && big && out.length + stack.length + 4 ** by <= maxTiles)) {
			splitOut?.add(hpxId(t.order, t.npix));
			const nk = 4 ** by, kids: Node[] = Array.from({ length: nk }, (_, k) => ({ order: t.order + by, npix: t.npix * nk + k, s: [] as number[] }));
			if (t.s) for (const i of t.s) kids[up(nest[i], t.order + by) - t.npix * nk].s!.push(i);
			stack.push(...kids);
		} else out.push({ order: t.order, npix: t.npix });
	}
	return out;
}

// 同じカメラ（同じコマ）の中で層ごとに selectHpxLOD を呼ぶ（基図・建物・標高・陰影…＝1 コマに 3〜4 回）＝カメラの行列・画面の標本・タイルの画面上の大きさは
// 層によらず同じ＝使い回す（2026-12-09・東京 75° の 3 往復で描画スレッドの 15.6 秒のうち約 10 秒がここの projectInto ほか）。答えは使い回さない時とビット同値
interface Memo { key: string; st: CameraState; samples: Map<string, number[]>; sizes: Map<number, Map<number, number>> }
const memos: Memo[] = [];   // 直近の 4 つ（1 コマに z を 1 つ下げたカメラも混ざる＝hpxground）
function memoFor(cam: CameraPose, W: number, H: number): Memo {
	const o = cam.offset, key = `${cam.center[0]},${cam.center[1]},${cam.zoom},${cam.pitch},${cam.bearing},${cam.roll},${cam.fovy},${cam.dpr},${cam.centerAlt},${cam.groundAlt},${o ? o[0] + "," + o[1] : ""},${cam.near},${W},${H}`;
	for (const m of memos) if (m.key === key) return m;
	const m: Memo = { key, st: cameraState(cam, W, H), samples: new Map(), sizes: new Map() };
	memos.unshift(m); if (memos.length > 4) memos.pop();
	return m;
}
function sampleLonLats(st: CameraState, W: number, H: number, grid: number, radii: number[]): number[] {
	const lls: number[] = [];
	for (let iy = 0; iy <= grid; iy++) for (let ix = 0; ix <= grid; ix++) for (const r of radii) { const ll = unproject(st, ix / grid * W, iy / grid * H, r); if (ll) lls.push(ll[0], ll[1]); }
	// 地平線ぎわの標本（2026-12-05）：低い目（z19・75° で目が地面の 70 m 上）では、格子の 1 行の間（空の行と地面の行の間）に 0.7〜29 km の地面が丸ごと入る。
	// そこのタイルは縁が地平線の向こう（裏）＝大きさ -1・標本なし＝選ばれず、奥の陸が海の色・山の段彩が抜けた（大阪 z19.06 と z17.87 で遠景が急に変わった・Kenji のスクショ）。
	// 列ごとに空と地面の境を二分で探し、境から地面の行へ向かって幾何級数で標本を足す（画面の上で地平線へ詰まる＝地面の上では遠くへ等比に伸びる）
	for (const r of radii) for (let ix = 0; ix <= grid; ix++) {
		const x = ix / grid * W;
		for (let iy = 0; iy < grid; iy++) {
			const a = unproject(st, x, iy / grid * H, r), b = unproject(st, x, (iy + 1) / grid * H, r);
			if (!a === !b) continue;
			let ys = iy / grid * H, yg = (iy + 1) / grid * H;   // ys＝空の側・yg＝地面の側
			if (a) { ys = yg; yg = iy / grid * H; }
			for (let k = 0; k < 14; k++) { const m = (ys + yg) / 2; if (unproject(st, x, m, r)) yg = m; else ys = m; }
			for (let k = 0, d = Math.abs(yg - ys); k < 24; k++, d *= 2) { const y = ys + (a ? -d : d); if ((a ? y < iy / grid * H : y > (iy + 1) / grid * H)) break; const ll = unproject(st, x, y, r); if (ll) lls.push(ll[0], ll[1]); }
		}
	}
	return lls;
}

// 海面と、リフト球（目より下の物）それぞれで測った大きさの最大（どれかで画面に掛かれば掛かる）
function sizeOfR(M: Memo, order: number, npix: number, W: number, H: number, near: boolean, radii: number[]): number {
	let best = -1;
	const id = hpxId(order, npix) * 2 + (near ? 1 : 0);
	for (const r of radii) {
		let m = M.sizes.get(r); if (!m) M.sizes.set(r, m = new Map());
		let s = m.get(id); if (s === undefined) { s = sizeOf(M.st, order, npix, W, H, near, r); m.set(id, s); }
		if (s > best) best = s; if (best === Infinity) break;
	}
	return best;
}
// その経緯度（球 R の上）の地面の縮尺＝画面で一番伸びる向きの伸び（device px / rad）。画面の中に映らなければ -1
const DEG = Math.PI / 180;
function scaleAt(st: CameraState, lon: number, lat: number, R: number, W: number, H: number, d: number): number {
	Q.length = 0; projectInto(st, lon, lat, R, Q);
	if (Q.length > 3 || Q[2] < 0 || Q[0] < 0 || Q[0] > W || Q[1] < 0 || Q[1] > H) return -1;
	const x0 = Q[0], y0 = Q[1], c = Math.max(1e-6, Math.cos(lat * DEG));
	Q.length = 0; projectInto(st, lon + d / c, lat, R, Q); if (Q.length > 3 || Q[2] < 0) return -1;
	const ax = (Q[0] - x0) / (d * DEG), ay = (Q[1] - y0) / (d * DEG);
	Q.length = 0; projectInto(st, lon, lat + d, R, Q); if (Q.length > 3 || Q[2] < 0) return -1;
	const bx = (Q[0] - x0) / (d * DEG), by = (Q[1] - y0) / (d * DEG);
	const aa = ax * ax + ay * ay, bb = bx * bx + by * by, ab = ax * bx + ay * by, T = aa + bb, D = aa * bb - ab * ab;
	return Math.sqrt((T + Math.sqrt(Math.max(0, T * T - 4 * D))) / 2);   // JᵀJ の大きい方の固有値の平方根
}
// タイルの見えている所の一番大きな縮尺 × タイルの 1 辺（√(π/3)/2^order rad）＝「そのタイルの所の z」を px で表した物（centerSize と同じ量）。
// 見えている所＝画面の標本のうちタイルに入る物（注視点も）＋画面に映る縁の点＋縁が画面の枠を横切る所。どれも無ければ -1（映っていない）
function scaleSizeOf(M: Memo, order: number, npix: number, s: number[] | null, ci: number, lls: number[], cam: CameraPose, W: number, H: number, radii: number[]): number {
	const id = hpxId(order, npix) * 2 + 1;
	let m = M.sizes.get(-1); if (!m) M.sizes.set(-1, m = new Map());
	const hit = m.get(id); if (hit !== undefined) return hit;
	const st = M.st, d = 1e-3 / 2 ** Math.max(0, cam.zoom), b = hpxBoundary(order, npix, 8), n = b.length;
	let best = -1;
	const at = (lon: number, lat: number, R: number): void => { const v = scaleAt(st, lon, lat, R, W, H, d); if (v > best) best = v; };
	const inside = (lon: number, lat: number, R: number): boolean => { Q.length = 0; projectInto(st, lon, lat, R, Q); return Q.length <= 3 && Q[2] >= 0 && Q[0] >= 0 && Q[0] <= W && Q[1] >= 0 && Q[1] <= H; };
	for (const R of radii) {
		if (s) for (const i of s) { if (i === ci) at(cam.center[0], cam.center[1], R); else at(lls[2 * i], lls[2 * i + 1], R); }
		const inn = b.map(p => inside(p[0], p[1], R));
		for (let i = 0; i < n; i++) {
			const p = b[i], q = b[(i + 1) % n];
			if (inn[i]) at(p[0], p[1], R);
			if (inn[i] === inn[(i + 1) % n]) continue;
			// 縁が画面の枠を横切る所（二分）＝見えている側の端の点で測る
			let lo = 0, hi = 1; const ql = q[0] - 360 * Math.round((q[0] - p[0]) / 360);
			for (let k = 0; k < 14; k++) { const t = (lo + hi) / 2; if (inside(p[0] + (ql - p[0]) * t, p[1] + (q[1] - p[1]) * t, R) === inn[i]) lo = t; else hi = t; }
			const t = inn[i] ? lo : hi; at(p[0] + (ql - p[0]) * t, p[1] + (q[1] - p[1]) * t, R);
		}
	}
	const v = best < 0 ? -1 : best * Math.sqrt(Math.PI / 3) / 2 ** order;
	m.set(id, v);
	return v;
}

/** タイルの画面上の 1 辺（px）。画面に掛からなければ -1・目の足元を跨げば Infinity（selectHpxLOD の割る判定と同じ物差し） */
export function hpxTileScreenPx(st: CameraState, t: HpxTile, W: number, H: number, near = false): number { return sizeOf(st, t.order, t.npix, W, H, near); }

// 画面上の大きさ（1 辺の px）。縁をなぞり、表側で続いている点の間の長さを辺ごとに足して、最大の辺を返す。
// 画面の枠に掛からない＝-1（呼び手は標本の有無で残すか決める）。粗い段は縁を細かくなぞる（球の縁で隅が裏に回る）
function sizeOf(st: CameraState, order: number, npix: number, W: number, H: number, near: boolean, R = 1): number {
	const K = near ? 8 : order <= 4 ? 8 : order <= 7 ? 2 : 1, b = hpxBoundary(order, npix, K), n = b.length;
	let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9, nf = 0, best = 0, behind = false;
	const xs = new Float64Array(n), ys = new Float64Array(n), fr = new Uint8Array(n);
	for (let i = 0; i < n; i++) {
		Q.length = 0; projectInto(st, b[i][0], b[i][1], R, Q);
		if (Q.length > 3) behind = true;   // 手前半球だがカメラの後ろ（同次座標つきで返る）＝地平線の向こうとは別
		xs[i] = Q[0]; ys[i] = Q[1]; fr[i] = Q[2] >= 0 ? 1 : 0;
		if (fr[i]) { nf++; if (Q[0] < minx) minx = Q[0]; if (Q[0] > maxx) maxx = Q[0]; if (Q[1] < miny) miny = Q[1]; if (Q[1] > maxy) maxy = Q[1]; }
	}
	if (!nf || maxx < 0 || minx > W || maxy < 0 || miny > H) return -1;
	// 隅の一部がカメラの後ろ＝タイルが目の足元を跨いでいる（傾けた時の手前）＝表の辺だけ測ると短く出て割られず、手前と中央が粗い段のまま残った（2026-11-29 本番：60° の z15 で東京駅が Norder 11・手前が Norder 9）→ 画面より大きい扱い＝割る
	if (behind) return Infinity;
	for (let side = 0; side < 4; side++) {
		// near：辺を 8 等分して測り、一番大きく映る区間の 8 倍も辺の長さの候補にする（＝タイルの中で一番手前の所の縮尺で測る）。
		// 辺の全長だけだと、傾けた視点で奥のタイル（菱形）が「全体としては小さい」ので割られず、手前へ突き出た隅が粗い段のまま画面の中央へ食い込んだ
		// （2026-12-02・60° の z14 の東京で中央に Norder 9 の楔・左右は 11。建物の取り足しで隠していた）。真上からの視点では区間はほぼ同じ長さ＝答えは変わらない
		let len = 0, seg = 0;
		for (let j = 0; j < K; j++) { const a = side * K + j, c = (a + 1) % n; if (fr[a] && fr[c]) { const d = Math.hypot(xs[c] - xs[a], ys[c] - ys[a]); len += d; if (d > seg) seg = d; } }
		if (len > best) best = len;
		if (near && seg * K > best) best = seg * K;
	}
	return best;
}
