// PLATEAU LOD2 建物メッシュのロード/デコードをメインスレッドから追い出す worker。
// tileset→葉タイル収集→カメラ近傍順ソート→バッチ(64タイル)ごとに b3dm/Draco解凍→ECEF→ortho単位球変換→
// 重複面dedup→RTE delta を行い、完成したバッチから順に render worker へ直結ポートで transfer 送信＝逐次表示。
// 区全体を待たず「目の前のビルが数秒で立ち始める」。被覆マスクは区単位で累積（シェーダのマスクスロットを消費しない）。
// main.js 側は複数のこの worker をプールし、base URL のハッシュで固定ルーティング（同じ地区は常に同じ worker＝内部cacheが効く）。
import { decodeBatch, setDecodeEnv, resolveUrl, collectLeafTiles, MASK_N, maskNOf, DECODE_VER, BRID_GROUND_VER } from "./meshdecode.ts";
import { liteIndex, liteReorder } from "./meshlite.ts";
import { fetchOrPack } from "./packfetch.ts";   // 通信なしは端末の束から（worker は頁の SW の外・完全オフライン 2026-11-12）
import { windToNormals } from "./meshwind.ts";   // 軽量 index（?meshlite=A＝面積 A m² 未満の三角形を落とす）＝焼き・写し・生経路の全部が通る sendBatch で 1 回   // 葉走査（collectLeafTiles/volRect/resolveUrl）は焼きスクリプトと共有＝meshdecode 側へ（2026-09-07）
import { PLQ_VER, bakeDir, unpackPLQ } from "./meshq.ts";
import { Cache } from "native-bucket";
import { opfsStore } from "./meshfs.ts";
import type { LeafTile, MeshOut } from "./meshdecode.ts";
import type { PlqMesh } from "./meshq.ts";
import type { LoadedBatch, OpfsStore } from "./meshfs.ts";
import { ELL_AXIS_RATIO } from "@ortho-earth/core/ellipsoid";   // 地図の楕円体の b/a（既定 WGS84・GRS80 も選べる）

/** 区のバッチ（デコード結果・焼きの復元・保存からの読み戻し）＝ヘッダだけの読み（headerOnly）は本体（pos/nrm/idx）を持たない */
type Batch = LoadedBatch;
/** 区の台帳（IDB `${base}#meta`）＝partial＝書き途中（再開の土台）・fs＝本体の置き場（"opfs"／無し＝IDB） */
interface WardMeta { ver: number; partial?: boolean; count: number; mask?: Uint8Array | null; wardBbox?: number[] | null; brid?: boolean; /** 橋梁の接地の版（meshdecode.BRID_GROUND_VER） */ bg?: number; /** 建物の OSM 3D との突き合わせの版（BLD_CUT_VER） */ cut?: number; ell?: boolean; ts?: number; bytes?: number; fs?: "opfs" }
/** 遠景 far-DB（IDB `${base}#far`）＝boxes は [lonMin, latMin, lonMax, latMax, hMax] の平坦列 */
interface FarRec { ver: number; h: number; ell?: boolean; boxes: Float32Array; ward: string; ts: number }
/** R2 焼きのマニフェスト（batches の t＝tiles の添字・f＝ファイル名） */
interface BakeManifest { ver: number; plq: number; brid?: boolean; bg?: number; /** 中身が全部外れたタイル（橋梁の区境の重複）＝焼き済みの空・生経路で拾い直さない */ empty?: number[]; ell?: boolean; wardBbox?: number[] | null; batches: Array<{ t: number[]; f: string; bbox?: number[] }>; tiles: string[]; prefix: string }
type BakeBatch = BakeManifest["batches"][number];
/** デコーダ（main が作った worker への直結 port） */
interface DecWorker { w: MessagePort; busy: boolean }
/** far の箱の 1 面の角（[経緯度, 高さ m]） */
type FaceCorner = [ll: number[], h: number];
/** main からの便（type ごとに使う欄が違う・type 無し＝区のロード） */
interface MeshMsg {
	type?: "init" | "exclude" | "cancel" | "demote" | "promote" | "cam" | "far" | "farBake" | "purge" | "idbList" | "idbDelete";
	meshPort?: MessagePort; ell?: boolean; lowMem?: boolean; mid?: boolean; hi?: boolean; noOpfs?: boolean; farH?: number; noBake?: boolean; bakeUrl?: string; mem?: boolean; decPorts?: MessagePort[]; dec?: number; /** 送る束を建物の高さ順に小分けする上限（千三角形・0＝切らない・?msplit=N） */ split?: number; lite?: number; cull?: number; litemove?: number;
	map?: Record<string, string[]> | null; center?: number[] | null; ward: string;
	id: number; base: string; tiles?: string[] | null; name: string; wardBbox: number[] | null; camCenter?: number[] | null; preload?: boolean; brid?: boolean;
	clip?: ArrayLike<number> | null; tilesetUrl?: string | null; bakeBase?: string | null; doubleSided?: boolean; /** 台帳の cut（OSM の 3D と重なる棟を外した焼きの版） */ cut?: number;
}

const EARTH_M = 6371000;   // main.js の EARTH_M と同値（建物の接地計算に使う単位球換算）
// ── 楕円体（?ell=1・段階B 2026-08-11）：init(ell) で設定。世界＝β（更成緯度）単位球×S（camera.js の分解）＝
// このworkerは「β単位球上の点＋測地法線リフト」を直接組む（旧・球への潰し直しが不要＝ECEF→測地の厳密解を
// そのまま活かす）。キャッシュ（IDB/OPFS/#far）は post-transform 座標を焼くため保存キーを分ける（storeKey＝`${base}#ell`）＝両モード並存。
let ELL = false, EARTH_W = EARTH_M;                    // EARTH_W＝m→世界単位の換算半径（球6371000／楕円体a=6378137）
const ELL_RAX = ELL_AXIS_RATIO;                 // b/a
const geoLatOf = (beta: number) => Math.atan2(Math.sin(beta), ELL_RAX * Math.cos(beta));   // β→測地（rad）。ELL時のみ通す
// バッチ/並行度は低メモリ端末で縮小（init lowMem で上書き）：デコードの過渡メモリ（Float64座標+BigInt dedup+
// glTFバッファ）はバッチ規模にほぼ比例＝64タイル/並行8はデスクトップ実測~2.5GB/区で、iOSのタブ予算(~1.4GB)を
// 超え jetsam（デモ上演中のタブ再読み込み＝iPhone 16 Pro 実機で確認）。16タイル/並行4＝ピーク~1/4。
let BATCH_TILES = 32;       // 1バッチのタイル数。小さいほど初表示が速く（＋デコード過渡メモリも比例減）、大きいほどdraw call/RTE origin数が減る。
                            // 64→32（2026-07-27）：デモ中「メモリ14G級」の実害＝過渡~2.5GB/区の半減を優先（バッチ数は倍＝描画影響は軽微）。
const FAR_VER = 3;            // 遠景far-DB（#far）の形式版。抽出方法を変えたら上げる＝次のロードで自然再導出。v2=頂点溶接（v1は三角形単位に退化＝83k箱/区の轍）・v3=先細り塔の除外（スカイツリー箱化対策）
let FAR_MIN_H = 200;          // far-DBの高さ閾値(m)＝200m級＝真の超高層だけの星座（本人裁定2026-08-04夜「z14から+200m以上で少し綺麗にかつ軽く」・15m/50m/100mは実機比較で却下）。init(farH)/?farh=Nで上書き

// メッシュの出口＝render worker への直結ポート（main.js が MessageChannel で配線）。
// main へ返すのは ok/失敗の ack だけ＝~160MB の typed array がメインスレッドで構造化クローンされるのを断つ。
let meshPort: MessagePort | null = null;

// クレジット式フロー制御：render worker は1フレーム1バッチしか消化しないのに、キャッシュ/IDB命中時は
// 全バッチを一斉送出していた＝完了直後に「worker内の原本＋転送コピー全量（キュー滞留）＋GPUへの積み上げ」が
// 重なり、密集区(~160MB)では一時的に約3倍＝iPhoneがタブごと落ちる（実測：読み終えた直後に落ちる）。
// render worker が消化のたびに {drained:1} を返し、未消化は最大 CREDIT_MAX 個＝滞留を数十MBで頭打ちにする。
const CREDIT_MAX = 2;
let credits = CREDIT_MAX;
const creditWaiters: Array<() => void> = [];
const takeCredit = () => {
	if (credits > 0) { credits--; return Promise.resolve(); }
	const t0 = performance.now();   // 計器（2026-09-08 停滞調査）：クレジット待ちが 3s を超えたら知らせる＝render worker の消化 ack が来ない疑い
	const tm = setTimeout(() => console.warn(`[mesh] credit wait >3s (credits=${credits} waiters=${creditWaiters.length})`), 3000);
	return new Promise<void>(r => {
		const w = () => { clearTimeout(tm); clearTimeout(heal); if (performance.now() - t0 > 3000) console.warn(`[mesh] credit granted after ${((performance.now() - t0) / 1000).toFixed(1)}s`); r(); };
		// 自己回復（2026-09-08 停滞調査）：20s 待っても ack が来ない＝紛失と見なして進む（render worker の消化は 1 件/フレーム＝正常なら数百ms）
		const heal = setTimeout(() => { const i = creditWaiters.indexOf(w); if (i >= 0) creditWaiters.splice(i, 1); console.warn("[mesh] credit self-heal (ack lost?) after 20s"); stallNote("credit-selfheal"); w(); }, 20000);
		creditWaiters.push(w);
	});
};
// 停滞の見張り（2026-09-08）：ロード中の区ごとに「最後に進んだ時刻」と「今の段階」を持ち、30s 進まなければ main へ知らせる（トーストに ⚠）。
const stallWatch = new Map<string, { t: number; stage: string; extra: string }>();   // ward → { t, stage, extra }
let stallLast = "";
const stallNote = (s: string) => { stallLast = s; };
// 区の時間割（HUD の copy 30s log「mesh timeline」・2026-11-06 Galaxy：idle を塞ぐ最大の材料が建物メッシュ 6〜11 s＝どの段で消えるかを USB 無しで読む）。
// t＝絶対時刻（worker の timeOrigin は main と違う＝main 側で navigation 起点へ直す）。creditWait＝render worker の消化 ack 待ちの累計（区ごと）
const tl = (ward: string, ev: string, x = "") => self.postMessage({ tl: { name: ward, ev, t: performance.timeOrigin + performance.now(), x } });
const creditWait = new Map<string, number>();
const creditLine = (ward: string) => `credit wait ${((creditWait.get(ward) || 0) / 1000).toFixed(1)} s`;
function stallTouch(ward: string, stage: string, extra = "") { const e = stallWatch.get(ward); if (e) { e.t = performance.now(); e.stage = stage; e.extra = extra; } }
setInterval(() => {
	const now = performance.now();
	for (const [ward, e] of stallWatch) if (now - e.t > 30000) {
		const info = `${e.stage}${e.extra ? " " + e.extra : ""} ${((now - e.t) / 1000) | 0}s credits=${credits} waiters=${creditWaiters.length}${stallLast ? " " + stallLast : ""}`;
		console.warn("[mesh] STALL?", ward, info);
		self.postMessage({ type: "stall", name: ward, info });
		e.t = now;   // 30s ごとに再報告
	}
}, 10000);
const onDrained = () => { const w = creditWaiters.shift(); if (w) w(); else if (credits < CREDIT_MAX) credits++; };

// バッチ1個を render worker へ送出（クレジットが空くまで待つ）。cache の原本は守りたいので transfer 分はコピー。
// own=true＝この mesh はもう誰も使わない（ストリーミング復元＝送ったら手放す）＝コピー無しで transfer
// （渡した後は detached＝呼び出し側は触らない約束）。マスクは累積原本ゆえ常にコピー＝renderer 側は毎回丸ごと差し替え（冪等）。
// マスク断片：メッシュ持参の maskCells（新形式）を、無ければ**三角形bbox**からセル導出（旧焼き互換＝再焼き不要・
// decodeBatch と同じ塗り方）。⚠バッチbbox代用は禁止：バッチはカメラ近傍順ソートの塊＝空間的に広く散り得て、
// bboxが区の半分級になる（実測2026-08-04：旧焼き復元の初バッチが巨大矩形を一撃で伏せ「領域の建物が全部消える」退行）。
// ⚠頂点打ちも禁止（v1の轍・2026-08-04夜）：「セル41m級≫建物＝頂点打ちで隙間なし」は長い単純壁で嘘になる
//（大きなビルの一枚壁＝三角形2枚・頂点は角だけ→中間セルが未マーク→基図建物の壁がそこだけ生き残り
// PLATEAU壁と深度戦い＝pan/zoom中の壁面の瞬き・?nobld=1切り分けで本人特定）。
// 頂点→経緯度は world 軸（camera.js lonlatTo3D と同規約：lat=asin(y)・lon=atan2(z,x)）。
// 区bbox外に完全に出た三角形は捨てる＝失敗は常に「伏せない」側（空白でなく二重立ち）に倒れる。
function maskCellsOf(mesh: Batch, wardBbox: number[] | null) {
	if (!wardBbox) return null;
	const N = maskNOf(wardBbox);   // 区の格子（大きな区ほど細かい）
	// 持参の断片は同じ格子の時だけ使う＝旧キャッシュ／旧焼き（格子 256 固定時代・cn 無し）を大きな区で読んだ時は形から導き直す
	if (mesh.maskCells?.length && (mesh.maskN || MASK_N) === N) return Uint32Array.from(mesh.maskCells);   // 常にコピー＝cache原本をtransferで壊さない
	const pos = mesh.pos, o = mesh.origin, idx = mesh.idx;
	if (!pos || !o) return null;
	const n = pos.length / 3;
	const lons = new Float64Array(n), lats = new Float64Array(n);
	const R2Dg = 180 / Math.PI;
	for (let i = 0; i < n; i++) {
		const x = pos[i * 3] + o[0], y = pos[i * 3 + 1] + o[1], z = pos[i * 3 + 2] + o[2];
		const r = Math.hypot(x, y, z) || 1;
		const bl = Math.asin(Math.max(-1, Math.min(1, y / r)));
		lats[i] = (ELL ? geoLatOf(bl) : bl) * R2Dg;   // ELL＝asin が返すのは β＝測地へ復元（マスクの台帳は測地経緯度）
		lons[i] = Math.atan2(z, x) * R2Dg;
	}
	const bm = new Uint8Array(N * N);
	let bx0 = N, by0 = N, bx1 = -1, by1 = -1;   // 塗った範囲（セル）
	const wLo = wardBbox[0], wLa = wardBbox[1];
	const sx = (wardBbox[2] - wardBbox[0]) || 1e-12, sy = (wardBbox[3] - wardBbox[1]) || 1e-12;
	if (idx?.length) {
		for (let t = 0; t < idx.length; t += 3) {
			const a = idx[t], b = idx[t + 1], c = idx[t + 2];
			let cx0 = (Math.min(lons[a], lons[b], lons[c]) - wLo) / sx * N | 0, cx1 = (Math.max(lons[a], lons[b], lons[c]) - wLo) / sx * N | 0;
			let cy0 = (Math.min(lats[a], lats[b], lats[c]) - wLa) / sy * N | 0, cy1 = (Math.max(lats[a], lats[b], lats[c]) - wLa) / sy * N | 0;
			if (cx1 < 0 || cy1 < 0 || cx0 > N - 1 || cy0 > N - 1) continue;   // 区bbox外＝捨てる（伏せない側）
			if (cx0 < 0) cx0 = 0; if (cy0 < 0) cy0 = 0; if (cx1 > N - 1) cx1 = N - 1; if (cy1 > N - 1) cy1 = N - 1;
			for (let y2 = cy0; y2 <= cy1; y2++) { const row = y2 * N; for (let x2 = cx0; x2 <= cx1; x2++) bm[row + x2] = 1; }
			if (cx0 < bx0) bx0 = cx0; if (cx1 > bx1) bx1 = cx1; if (cy0 < by0) by0 = cy0; if (cy1 > by1) by1 = cy1;
		}
	} else {   // idx無しの保険＝従来の頂点打ち（現行データは全て idx 持ち）
		for (let i = 0; i < n; i++) {
			const cx = (lons[i] - wLo) / sx * N | 0, cy = (lats[i] - wLa) / sy * N | 0;
			if (cx >= 0 && cy >= 0 && cx < N && cy < N) { bm[cy * N + cx] = 1; if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx; if (cy < by0) by0 = cy; if (cy > by1) by1 = cy; }
		}
	}
	const cells: number[] = [];
	for (let y2 = by0; y2 <= by1; y2++) for (let x2 = bx0, row = y2 * N; x2 <= bx1; x2++) if (bm[row + x2]) cells.push(row + x2);   // 塗った矩形だけ走査（格子 2048²＝4M を毎バッチ舐めない）
	return cells.length ? Uint32Array.from(cells) : null;
}
// ── 遠景far-DB＝「いつも描くDB」の一般化（z15帯の建物の崖をPLATEAU抽出で埋める・本人裁定2026-08-04）──
// 建物単位の箱 [lonMin,latMin,lonMax,latMax,hMax(m)] をメッシュから抽出。建物分割は idx の共有頂点
// union-find（v3接地の連結成分と同じ考え）＝保存済み旧焼きメッシュからも導出できる（再焼き不要）。
// 座標逆算は maskCellsOf と同じ world→経緯度（lonlatTo3D規約）。高さ＝海面半径からの相対(m)。
function farBoxesOf(mesh: Batch): number[][] {
	const pos = mesh.pos, o = mesh.origin, idx = mesh.idx;
	if (!pos || !o || !idx) return [];
	const n = pos.length / 3;
	// 頂点溶接（0.5mグリッド）：Draco出力は建物内でも頂点非共有＝素のidx連結は三角形単位に退化する
	//（実測v1＝中野83k箱/区・三角形を数えていた）。位置量子化で同一点を1ノードに束ねてから連結する。
	// ⚠キーは数値二段（文字列キー禁止）：旧実装の頂点毎"x,y,z"文字列は数百MB/バッチの一時アロケ＝
	// v3移行の全区再導出が復元と重なった起動でヒープがGB級に膨張（本人実測「すぐ10GB近く」2026-08-04夜）。
	// pos は origin相対（|Δ|≲区対角/地球半径≈1e-2）＝×wq で ±13万格子に収まる→2^17オフセットで正整数化。
	// 外側キー= qx*2^18+qy（<2^36＝安全）・内側キー= qz。圏外はクランプ（区bbox外の断片＝far対象外の彼方）。
	const wq = 6371000 / 0.5;   // 単位球座標×wq ≈ 0.5m格子
	const weld = new Int32Array(n);
	{
		const QO = 1 << 17, QMAX = (1 << 18) - 1;
		const q = (v: number) => { const x = Math.round(v * wq) + QO; return x < 0 ? 0 : x > QMAX ? QMAX : x; };
		const first = new Map<number, Map<number, number>>();   // 外側キー → Map(qz → 代表頂点index)
		for (let i = 0; i < n; i++) {
			const ko = q(pos[i * 3]) * 262144 + q(pos[i * 3 + 1]);   // ×2^18
			let inner = first.get(ko);
			if (!inner) { inner = new Map(); first.set(ko, inner); }
			const kz = q(pos[i * 3 + 2]);
			const f = inner.get(kz);
			if (f === undefined) { inner.set(kz, i); weld[i] = i; } else weld[i] = f;
		}
	}
	const par = new Int32Array(n); for (let i = 0; i < n; i++) par[i] = i;
	const find = (i: number) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
	for (let t = 0; t < idx.length; t += 3) {
		const a = find(weld[idx[t]]), b = find(weld[idx[t + 1]]), c = find(weld[idx[t + 2]]);
		if (b !== a) par[b] = a; if (c !== find(a)) par[find(c)] = find(a);
	}
	const R2Dg = 180 / Math.PI, EARTH = EARTH_W;
	const comp = new Map<number, number[]>();   // root → [lonMin,latMin,lonMax,latMax,hMax, hMin]（hMinは先細り判定用・保存形式は先頭5要素のまま）
	for (let i = 0; i < n; i++) {
		const x = pos[i * 3] + o[0], y = pos[i * 3 + 1] + o[1], z = pos[i * 3 + 2] + o[2];
		const r = Math.hypot(x, y, z) || 1;
		const bl = Math.asin(Math.max(-1, Math.min(1, y / r)));
		const lat = (ELL ? geoLatOf(bl) : bl) * R2Dg, lon = Math.atan2(z, x) * R2Dg;   // ELL＝β→測地（h の r-1 は β球基準の近似＝far箱の高さ用途に十分）
		const h = (r - 1) * EARTH;
		const k = find(weld[i]);   // ⚠素の find(i) は溶接された重複頂点が孤児成分になり箱を量産（145k/区の轍）
		const b = comp.get(k);
		if (!b) comp.set(k, [lon, lat, lon, lat, h, h]);
		else {
			if (lon < b[0]) b[0] = lon; if (lat < b[1]) b[1] = lat;
			if (lon > b[2]) b[2] = lon; if (lat > b[3]) b[3] = lat;
			if (h > b[4]) b[4] = h; if (h < b[5]) b[5] = h;
		}
	}
	// 先細り判定（v3・本人裁定2026-08-04「スカイツリーが箱にならないほうがいい。出現ズームを上げていいから綺麗に出す」）：
	// 上部40%帯（h ≥ hMin+0.6×高さ）の水平広がりが全体bboxの45%未満なら「塔」（先細り＝bbox箱にすると嘘の巨箱）
	// ＝far-DBに入れない→実メッシュのPLATEAU表示（z15帯）で初めて綺麗に登場する。角柱型の超高層（都庁・ランドマーク
	// タワー・ドコモ代々木＝上部帯に本体が入る）は残る。スカイツリー(634m・上部帯=細シャフト)・東京タワー級が除外対象。
	const cand = new Map<number, { b: number[]; slabH: number; top: number[] }>();   // root → { b, slabH, top:[lonMin,latMin,lonMax,latMax] }
	for (const [k, b] of comp) if (b[4] >= FAR_MIN_H) cand.set(k, { b, slabH: b[5] + 0.6 * (b[4] - b[5]), top: [1e9, 1e9, -1e9, -1e9] });
	if (!cand.size) return [];
	for (let i = 0; i < n; i++) {
		const c = cand.get(find(weld[i]));
		if (!c) continue;
		const x = pos[i * 3] + o[0], y = pos[i * 3 + 1] + o[1], z = pos[i * 3 + 2] + o[2];
		const r = Math.hypot(x, y, z) || 1;
		if ((r - 1) * EARTH < c.slabH) continue;
		const bl = Math.asin(Math.max(-1, Math.min(1, y / r)));
		const lat = (ELL ? geoLatOf(bl) : bl) * R2Dg, lon = Math.atan2(z, x) * R2Dg;
		const t = c.top;
		if (lon < t[0]) t[0] = lon; if (lat < t[1]) t[1] = lat;
		if (lon > t[2]) t[2] = lon; if (lat > t[3]) t[3] = lat;
	}
	const out: number[][] = [];
	for (const { b, top } of cand.values()) {
		const fw = b[2] - b[0], fh = b[3] - b[1];
		const boxy = fw <= 0 || fh <= 0 || ((top[2] - top[0]) >= fw * 0.45 && (top[3] - top[1]) >= fh * 0.45);
		if (boxy) out.push([b[0], b[1], b[2], b[3], b[4]]);
	}
	return out;
}

// far-DB配信：#far の箱群→プリズムメッシュを既存plateauパイプへ `${ward}#far` バッチとして相乗り。
// マスク不参加（wardBbox=null）＝基図を伏せない（z15帯に基図建物は無い＝二重立ちは原理的に無い）。
// twoSided=1＝巻き向き不問の両面描画（brid と同じパイプ変種）＝生成コードを単純に保つ。
async function sendFar(base: string, ward: string) {
	const idb = await idbReady; if (!idb) { self.postMessage({ farMiss: { name: ward } }); return; }
	const far = await idb(storeKey(base) + "#far").catch(() => null) as FarRec | null;
	if (!far?.boxes?.length || far.ver !== FAR_VER || far.h !== FAR_MIN_H || !!far.ell !== ELL) { self.postMessage({ farMiss: { name: ward } }); return; }   // 版違い・閾値違い＝miss扱い→farBakeが新版で再導出（旧閾値の箱を一瞬も点けない）
	const boxes = far.boxes, nb = boxes.length / 5;
	const D2Rg = Math.PI / 180, EARTH = EARTH_W;
	// 球＝動径リフト／楕円体＝β単位球面点＋測地法線リフト（decodeBatch の配置と同式）
	const toW = (lon: number, lat: number, h: number) => {
		const a = lon * D2Rg, b = lat * D2Rg, cb = Math.cos(b), sp = Math.sin(b), hr = h / EARTH;
		if (!ELL) { const r = 1 + hr; return [cb * Math.cos(a) * r, sp * r, cb * Math.sin(a) * r]; }
		const w = Math.hypot(cb, ELL_RAX * sp), horiz = cb / w + hr * cb;
		return [horiz * Math.cos(a), ELL_RAX * sp / w + hr * sp / ELL_RAX, horiz * Math.sin(a)];
	};
	// origin＝先頭箱の南西角（RTE-lite・f32精度の桁を戻す）
	const org = toW(boxes[0], boxes[1], 0);
	const pos = new Float32Array(nb * 20 * 3), nrm = new Int8Array(nb * 20 * 4), idxA = new Uint32Array(nb * 30);
	let pi = 0, ni = 0, ii = 0, vbase = 0;
	const bbox = [1e9, 1e9, -1e9, -1e9];
	for (let b = 0; b < nb; b++) {
		const lo0 = boxes[b * 5], la0 = boxes[b * 5 + 1], lo1 = boxes[b * 5 + 2], la1 = boxes[b * 5 + 3], H = boxes[b * 5 + 4];
		if (lo0 < bbox[0]) bbox[0] = lo0; if (la0 < bbox[1]) bbox[1] = la0;
		if (lo1 > bbox[2]) bbox[2] = lo1; if (la1 > bbox[3]) bbox[3] = la1;
		const cl = (lo0 + lo1) / 2 * D2Rg, ct = (la0 + la1) / 2 * D2Rg;
		const up = [Math.cos(ct) * Math.cos(cl), Math.sin(ct), Math.cos(ct) * Math.sin(cl)];
		const east = [-Math.sin(cl), 0, Math.cos(cl)];
		const north = [-Math.sin(ct) * Math.cos(cl), Math.cos(ct), -Math.sin(ct) * Math.sin(cl)];
		// 4隅×(地上0/天端H)＝8点を先に作り、屋根1面＋壁4面（各4頂点・法線は面単位）
		const c00 = [lo0, la0], c10 = [lo1, la0], c11 = [lo1, la1], c01 = [lo0, la1];
		const faces: Array<[FaceCorner, FaceCorner, FaceCorner, FaceCorner, number[]]> = [
			[[c00, H], [c10, H], [c11, H], [c01, H], up],                              // 屋根
			[[c00, 0], [c10, 0], [c10, H], [c00, H], [-north[0], -north[1], -north[2]]],   // 南壁
			[[c10, 0], [c11, 0], [c11, H], [c10, H], east],                            // 東壁
			[[c11, 0], [c01, 0], [c01, H], [c11, H], north],                           // 北壁
			[[c01, 0], [c00, 0], [c00, H], [c01, H], [-east[0], -east[1], -east[2]]],  // 西壁
		];
		for (const [p0, p1, p2, p3, nv] of faces) {
			for (const [ll, h] of [p0, p1, p2, p3]) {
				const w = toW(ll[0], ll[1], h);
				pos[pi++] = w[0] - org[0]; pos[pi++] = w[1] - org[1]; pos[pi++] = w[2] - org[2];
				nrm[ni++] = nv[0] * 127 | 0; nrm[ni++] = nv[1] * 127 | 0; nrm[ni++] = nv[2] * 127 | 0; ni++;
			}
			idxA[ii++] = vbase; idxA[ii++] = vbase + 1; idxA[ii++] = vbase + 2;
			idxA[ii++] = vbase; idxA[ii++] = vbase + 2; idxA[ii++] = vbase + 3;
			vbase += 4;
		}
	}
	// 擬似ward `${ward}#far` として送出＝本物の区の hide/vis 状態機械と独立（常駐で隠れた区の上にも箱を出せる）。
	// freeMeshWard(ward) の prefix 一致（`ward#`）には掛かる＝区evictで箱も同時に手放す。マスク不参加。
	await takeCredit();
	meshPort!.postMessage(
		{ name: `${ward}#far`, meshData: { pos, nrm, idx: idxA, origin: org, bbox, lodH: null, lodCounts: null, twoSided: 1, ward: `${ward}#far`, maskCells: null, maskN: 0, maskBbox: null } },
		[pos.buffer, nrm.buffer, idxA.buffer]);
	// 実送達を main へ通知＝「退場（autoFar の空メッシュ）と送達の競争」の後始末用。箱は直結ポートで
	// render worker へ行き main を通らない＝main はこの通知でしか遅着を知れない（takeCredit/IDB読みの
	// 待ち中に区が active 化すると、退場が先・箱が後着＝farShown から消えた箱が永久に残る穴の栓）。
	self.postMessage({ farSent: { name: ward } });
	console.log(`[mesh] far lit ${ward} ${nb} bldgs`);
}

// far育成ジョブ：#far が無い区を、IDB/OPFSの完走焼きから「読むだけ」で導出（表示に送らない・クレジット不使用）。
// 主要区が「更新後に再訪するまで遠景に立たない」育ち待ちを埋める。main が farMiss を受けて1区ずつ直列に依頼。
// 完走焼きが無い区は perm:true＝育てられない（ネットワークからは読まない＝帯域を奪わない。次の実ロード完走が育てる）。
async function farBake(base: string, ward: string) {
	const idb = await idbReady; if (!idb) { self.postMessage({ farMiss: { name: ward, perm: true } }); return; }
	const stored = await idb(storeKey(base) + "#far").catch(() => null) as FarRec | null;
	if (stored?.ver === FAR_VER && stored.h === FAR_MIN_H && !!stored.ell === ELL) { self.postMessage({ farReady: { name: ward } }); return; }
	await fsReady;
	const meta = await loadMeta(storeKey(base), false);
	if (!meta || meta.partial) { self.postMessage({ farMiss: { name: ward, perm: true } }); return; }
	const acc: number[][] = [];
	for (let i = 0; i < meta.count; i++) {
		const mesh = await readStored(storeKey(base), meta.fs, i);   // 1バッチずつ 読む→導出→手放す（滞留させない）
		if (!mesh?.pos) { self.postMessage({ farMiss: { name: ward, perm: true } }); return; }
		acc.push(...farBoxesOf(mesh));
	}
	const flat = new Float32Array(acc.length * 5);
	acc.forEach((b, i) => flat.set(b, i * 5));
	try {
		await idb(storeKey(base) + "#far", { ver: FAR_VER, h: FAR_MIN_H, ell: ELL, boxes: flat, ward, ts: Date.now() });
		console.log(`[mesh] far grown ${ward} ${acc.length} bldgs (derived from bake)`);
		self.postMessage({ farReady: { name: ward } });
	} catch { self.postMessage({ farMiss: { name: ward, perm: true } }); }
}

// 裏面を捨てない区（台帳の set.doubleSided＝面の向きが揃っていない配信・オランダ PDOK）。焼き・端末の写し・生経路のどれから来ても
// 送る時に印を付ける＝メッシュの中身（twoSided＝橋梁の両面＋間引きなし）とは別の欄＝建物の高さ間引きは効いたまま
const doubleSidedWards = new Set<string>();
// wardMask 引数は未使用（旧・全量スナップショット送出の名残＝呼び出し側の引数順を保つため残置）。
// マスクは maskCells（このバッチの断片）だけを送る＝renderer 側が届いた分だけOR合成（隙間根治の本体）。
async function sendBatch(ward: string, bi: number, mesh: Batch, wardMask: Uint8Array | null, wardBbox: number[] | null, own = false) {
	if (LITE_AREA > 0 && !mesh.twoSided && mesh.pos && mesh.idx) {   // 軽量 index：細部の三角形を落とす（高さ順は保つ・lodCounts は詰め直す）
		const r = liteIndex(mesh.pos, mesh.idx, mesh.lodCounts, LITE_AREA, EARTH_W);
		const st = liteStat.get(ward) || { tris: 0, dropped: 0 }; st.tris += r.tris; st.dropped += r.dropped; liteStat.set(ward, st);
		if (own) poolPut(mesh.idx.buffer as ArrayBuffer);   // 元の index の器は返す（pos/nrm はそのまま持ち越す）
		mesh = { ...mesh, idx: r.idx, lodCounts: r.lodCounts ?? mesh.lodCounts };
		if (bi === 0 || r.dropped) console.log(`[mesh] lite <${LITE_AREA} m2 ${ward}#${bi}: tris ${r.tris} -> ${r.tris - r.dropped} (-${(100 * r.dropped / Math.max(1, r.tris)).toFixed(0)}%, ward -${(100 * st.dropped / Math.max(1, st.tris)).toFixed(0)}%)`);
		if (!own) { own = true; mesh = { ...mesh, pos: mesh.pos!.slice(), nrm: mesh.nrm!.slice() }; }   // idx は新品＝pos/nrm も写して丸ごと渡す（下の own 経路と同じ扱い）
	}
	let wound = false;   // この束は巻き順を法線に揃えた（renderer は揃えた束だけ裏面をラスタライザで捨てる＝meshcull／meshlitefs の派生）
	if (WIND_FIX && !mesh.twoSided && !doubleSidedWards.has(ward) && mesh.pos && mesh.nrm && mesh.idx) {   // 巻き順を法線に揃える（?meshcull・meshlitefs）＝idx はその場で書き換える（焼き・写しの器を共有していない時は写す）
		if (!own) { own = true; mesh = { ...mesh, pos: mesh.pos.slice(), nrm: mesh.nrm.slice(), idx: mesh.idx.slice() }; }
		wound = true;
		const f = windToNormals(mesh.pos!, mesh.nrm!, mesh.idx!);
		if (bi === 0) console.log(`[mesh] wind ${ward}#${bi}: flipped ${f} / ${mesh.idx!.length / 3 | 0} tris`);
	}
	const maskCells = maskCellsOf(mesh, wardBbox);
	const pieces = SPLIT_TRIS > 0 ? splitByHeight(mesh, SPLIT_TRIS * 3) : null;
	if (pieces) {   // 高さ順の小片（高い建物の片から順に送る＝先に大きい建物が立ち、小さい建物は後から・転送の山も小さく）
		if (own) { poolPut(mesh.pos!.buffer as ArrayBuffer); poolPut(mesh.nrm!.buffer as ArrayBuffer); poolPut(mesh.idx!.buffer as ArrayBuffer); }   // 原本は送らない＝器を次の復元へ
		for (let j = 0; j < pieces.length; j++) {
			const q = pieces[j], mc = j ? null : maskCells;   // マスクは束で 1 回（片 0 に添える）
			const lr = LITE_MOVE > 0 && !mesh.twoSided ? liteReorder(q.pos, q.idx, q.lodCounts, LITE_MOVE, EARTH_W) : null;   // 段ごとに残す三角形を先頭へ（片ごと）
			if (lr && bi === 0 && j === 0) console.log(`[mesh] litemove <${LITE_MOVE} m2 ${ward}#${bi}.0: ${lr.tris - lr.dropped} / ${lr.tris} tris kept while moving`);
			await postBatch(ward, bi, { name: j ? `${ward}#${bi}.${j}` : `${ward}#${bi}`, meshData: { pos: q.pos, nrm: q.nrm, idx: q.idx, origin: mesh.origin, bbox: q.bbox, lodH: mesh.lodH, lodCounts: q.lodCounts, liteCounts: lr ? lr.liteCounts : null, wound, twoSided: mesh.twoSided || 0, noCull: doubleSidedWards.has(ward), ward, maskCells: mc, maskN: maskNOf(wardBbox), maskBbox: wardBbox } },
				[q.pos.buffer, q.nrm.buffer, q.idx.buffer, mc?.buffer]);
		}
		return;
	}
	const pos = own ? mesh.pos! : mesh.pos!.slice(), nrm = own ? mesh.nrm! : mesh.nrm!.slice(), idx = own ? mesh.idx! : mesh.idx!.slice();
	const lr = LITE_MOVE > 0 && !mesh.twoSided ? liteReorder(pos, idx, mesh.lodCounts, LITE_MOVE, EARTH_W) : null;   // 段ごとに残す三角形を先頭へ（idx は写し＝元の器は触らない）
	if (lr && bi === 0) console.log(`[mesh] litemove <${LITE_MOVE} m2 ${ward}#${bi}: ${lr.tris - lr.dropped} / ${lr.tris} tris kept while moving`);
	await postBatch(ward, bi, { name: `${ward}#${bi}`, meshData: { pos, nrm, idx, origin: mesh.origin, bbox: mesh.bbox, lodH: mesh.lodH, lodCounts: mesh.lodCounts, liteCounts: lr ? lr.liteCounts : null, wound, twoSided: mesh.twoSided || 0, noCull: doubleSidedWards.has(ward), ward, maskCells, maskN: maskNOf(wardBbox), maskBbox: wardBbox } },
		[pos.buffer, nrm.buffer, idx.buffer, maskCells?.buffer]);
}
// クレジットは「送れた時だけ」消費する：取得後に例外（マスク導出・DataCloneError＝重複/切離しバッファ等）で送れないと
// クレジットが戻らず、この worker に載る全区が 2 バッチ目以降で永久に止まる（2026-09-08 停滞調査：止まった区が
// 同じ worker に集中＝港区/横浜中区/墨田区/新宿橋梁は全て worker 2）。送出前の準備は取得の外・postMessage 失敗は返却
async function postBatch(ward: string, bi: number, payload: { name: string; meshData: unknown }, bufs: Array<ArrayBufferLike | undefined>) {
	const transfers = [...new Set(bufs.filter(b => b && b.byteLength))] as Transferable[];   // 重複・切離し（byteLength 0）は転送リストに載せない
	const tc = performance.now(); await takeCredit(); creditWait.set(ward, (creditWait.get(ward) || 0) + performance.now() - tc);
	try { meshPort!.postMessage(payload, transfers); }
	catch (e) { onDrained(); console.warn("[mesh] send failed (credit returned)", ward, bi, (e as Error)?.message ?? e); throw e; }   // 返却＝待ち手があれば起こす・無ければ +1
}
// ── 束の小分け（?msplit=N・2026-11-04 実機 Mali「1 束の転送 300〜670ms」と「大きい建物から順に出る他社の動き」から）──
// 三角形は meshdecode が建物の高さ降順に並べ lodCounts[k]＝「高さ lodH[k] 以上」の先頭 count。片は「場所（束の bbox を ~800m の格子で
// 切った升）× 高さ（12m 以上／未満）」で分け、升の中では元の順（高さ降順）を保つ＝片の lodCounts は「元の添字 < lodCounts[k] の三角形の数」
// （升の中で先頭に固まる）。大きい片はさらに maxIdx（index 数）で等分。片ごとに自分の bbox を持つ＝renderer の視錐台・距離（meshrange）・
// LOD の距離係数が升の粗さで効く（旧＝束の bbox を引き継ぎ、数 km 四方の束は「2km より遠い」に掛からなかった・実機 5 区で frame 133ms）。
// 送る順＝高い片（12m 以上）を全升ぶん先に、次に低い片＝大きい建物が先に立つ。頂点は片ごとに詰め直す（位置の原点は束のまま）。
let SPLIT_TRIS = 0;   // 0＝切らない（既定）。init split（千三角形）
let WIND_FIX = false;   // ?meshcull=N＝巻き順を頂点法線に揃えて送る（renderer が cullMode で裏面を捨てる・meshwind.ts）。橋梁・両面配信の区は対象外
let LITE_MOVE = 0;   // ?meshlitemove=A（m²）＝段ごとに「A 未満の三角形を後ろ」に並べ替えて liteCounts を添える（renderer が動いている間だけ先頭を描く・既定 0＝しない）
let LITE_AREA = 0;   // ?meshlite=A（m²）＝この面積未満の三角形を index から落とす（0＝落とさない・既定）。橋梁（twoSided）は対象外
const liteStat = new Map<string, { tris: number; dropped: number }>();   // 区ごとの集計（ログ）
const SPLIT_CELL_M = 800, SPLIT_GRID_MAX = 4, SPLIT_TALL_LOD = 3;   // 升の一辺の目安（m）・格子の上限（4×4）・高い／低いの境＝LOD_H[3]＝12m
interface Piece { pos: Float32Array; nrm: Int8Array; idx: Uint32Array; lodCounts: number[]; bbox: number[] }
function splitByHeight(mesh: Batch, maxIdx: number): Piece[] | null {
	const idx = mesh.idx, pos = mesh.pos, nrm = mesh.nrm, lc = mesh.lodCounts, o = mesh.origin, bb = mesh.bbox;
	if (!idx || !pos || !nrm || !lc || !o || !bb || mesh.twoSided || idx.length <= maxIdx) return null;   // 橋梁（両面・間引き無し）と小さい束は切らない
	const nv = pos.length / 3, nt = idx.length / 3 | 0;
	// 頂点の経緯度（maskCellsOf と同式・β→測地）
	const lons = new Float64Array(nv), lats = new Float64Array(nv), R2Dg = 180 / Math.PI;
	for (let i = 0; i < nv; i++) {
		const x = pos[i * 3] + o[0], y = pos[i * 3 + 1] + o[1], z = pos[i * 3 + 2] + o[2], r = Math.hypot(x, y, z) || 1;
		const bl = Math.asin(Math.max(-1, Math.min(1, y / r)));
		lats[i] = (ELL ? geoLatOf(bl) : bl) * R2Dg; lons[i] = Math.atan2(z, x) * R2Dg;
	}
	// 升の格子＝束の bbox を SPLIT_CELL_M で割る（上限 4×4）
	const cosL = Math.cos((bb[1] + bb[3]) / 2 * Math.PI / 180), spanX = (bb[2] - bb[0]) * 111320 * cosL, spanY = (bb[3] - bb[1]) * 111320;
	const gx = Math.max(1, Math.min(SPLIT_GRID_MAX, Math.ceil(spanX / SPLIT_CELL_M))), gy = Math.max(1, Math.min(SPLIT_GRID_MAX, Math.ceil(spanY / SPLIT_CELL_M)));
	const sx = (bb[2] - bb[0]) || 1e-12, sy = (bb[3] - bb[1]) || 1e-12;
	const tallEnd = Math.min(Math.max(lc[SPLIT_TALL_LOD] | 0, 0), idx.length) / 3;   // この三角形番号より前＝高さ 12m 以上
	// 三角形 → 組（升 × 高低）。組の中は元の順＝高さ降順を保つ
	const groups: number[][] = Array.from({ length: gx * gy * 2 }, () => []);
	for (let t = 0; t < nt; t++) {
		const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
		const cl = (lons[a] + lons[b] + lons[c]) / 3, ct = (lats[a] + lats[b] + lats[c]) / 3;
		const cx = Math.max(0, Math.min(gx - 1, (cl - bb[0]) / sx * gx | 0)), cy = Math.max(0, Math.min(gy - 1, (ct - bb[1]) / sy * gy | 0));
		groups[(cy * gx + cx) * 2 + (t < tallEnd ? 0 : 1)].push(t);
	}
	// 組 → 片（大きい組は等分）。送る順＝高い組を全升ぶん先に
	const order: Array<{ tris: number[]; a: number; b: number }> = [];
	for (const tall of [0, 1]) for (let g = 0; g < gx * gy; g++) {
		const tris = groups[g * 2 + tall]; if (!tris.length) continue;
		const n = Math.ceil(tris.length * 3 / maxIdx);
		for (let k = 0; k < n; k++) order.push({ tris, a: Math.floor(tris.length * k / n), b: k === n - 1 ? tris.length : Math.floor(tris.length * (k + 1) / n) });
	}
	if (order.length < 2) return null;
	const remap = new Int32Array(nv).fill(-1), out: Piece[] = [];
	for (const { tris, a, b } of order) {
		const pidx = new Uint32Array((b - a) * 3);
		let m = 0, lo0 = 1e9, la0 = 1e9, lo1 = -1e9, la1 = -1e9;
		const lodCounts = lc.map(c => 0);   // 片の lodCounts＝元の添字（×3）が lc[k] 未満の三角形の数 ×3（組の中は高さ降順＝先頭に固まる）
		for (let i = a; i < b; i++) {
			const t = tris[i];
			for (let k = 0; k < lc.length; k++) if (t * 3 < lc[k]) lodCounts[k] += 3;
			for (let q = 0; q < 3; q++) {
				const v = idx[t * 3 + q]; let r = remap[v]; if (r < 0) { r = remap[v] = m++; const lo = lons[v], la = lats[v]; if (lo < lo0) lo0 = lo; if (lo > lo1) lo1 = lo; if (la < la0) la0 = la; if (la > la1) la1 = la; }
				pidx[(i - a) * 3 + q] = r;
			}
		}
		const ppos = new Float32Array(m * 3), pnrm = new Int8Array(m * 4);
		for (let i = a; i < b; i++) for (let q = 0; q < 3; q++) { const v = idx[tris[i] * 3 + q], r = pidx[(i - a) * 3 + q]; ppos[r * 3] = pos[v * 3]; ppos[r * 3 + 1] = pos[v * 3 + 1]; ppos[r * 3 + 2] = pos[v * 3 + 2]; pnrm[r * 4] = nrm[v * 4]; pnrm[r * 4 + 1] = nrm[v * 4 + 1]; pnrm[r * 4 + 2] = nrm[v * 4 + 2]; pnrm[r * 4 + 3] = nrm[v * 4 + 3]; }
		for (let i = a; i < b; i++) for (let q = 0; q < 3; q++) remap[idx[tris[i] * 3 + q]] = -1;   // 次の片のために戻す（触った頂点だけ）
		out.push({ pos: ppos, nrm: pnrm, idx: pidx, lodCounts, bbox: [lo0, la0, lo1, la1] });
	}
	return out;
}

const cache = new Map<string, { batches: Batch[]; mask: Uint8Array | null; wardBbox: number[] | null }>();   // base URL → { batches, mask, wardBbox }（このworker内のみ有効。再訪はfetch/Draco解凍を丸ごと省略）
let CACHE_MAX = 1;         // 1区あたり~100-160MB（typed array一式）＝無上限だと多区巡回でメモリが積み上がる。LRUで直近1区に制限
                           // （workerは複数本＝プール全体では ×本数。同区は base ハッシュで毎回同じ worker＝ヒット率は落ちない）。
                           // 【2→1・2026-08-03】この RAM キャッシュは OPFS 二層化（916d180）より前の設計で、当時は再訪＝IDB全読み
                           // だったから2区抱える価値があった。今の再訪は OPFS のストリーミング復元（読む→送る→手放す）＝
                           // 数秒差でしかないのに、worker 4本×2区＝最大8区~1GB が GPU常駐(1.2GB)・OPFS と三重化していた。
                           // ⚠この cache を持つと ロード中も keep[] に区の全量を積む＝コールド時ピークの主因（下の keep 参照）。
                           // 低メモリ端末（lowMem）と非力機（mid）は 0＝抱えない。再訪は OPFS が受ける

// 永続キャッシュ：GPU直行形式（pos/nrm/idx＋マスク）を区単位で保存＝ページ再読込・再起動後も
// fetch/Draco解凍/座標変換を丸ごと飛ばして数秒で復元（geopbf の PBF+GINT キャッシュと同じ発想）。
// バッチ単位（各10〜20MB。本体の置き場は下の OPFS 二層を参照）＋メタ（IDB `${base}#meta`）。メタが揃って初めて有効＝書き途中の中断は無視される。
// FMT_VER: デコードパイプライン（接地・dedup・軸変換等）を変えたら上げる＝古い形式のキャッシュを自然無効化。
// （置き場の別は ver でなく meta.fs＝形式が同じままなら旧焼きは読める）。
// 建物の焼きの「OSM の 3D と重なる PLATEAU の棟を外した」版（2026-12-14・apps/japan-map/scripts/s3db-plq.mjs）＝台帳のセットの cut（無い＝0）。
// 区ごとに IDB の焼きに刻む＝外した区だけ古い（外す前の）焼きを捨てて R2 から取り直す（外さなかった区の IDB はそのまま）。
// ⚠上げる順：R2 に外した焼きを上げてから、cut を書いた台帳のアプリを出す（先に出すと、古い焼きを新しい印で IDB に入れ直してしまう）
const wardCut = new Map<string, number>();   // 保存キー（storeKey）→ 台帳の cut
const IDB_FMT_VER = DECODE_VER;   // ＝meshdecode.DECODE_VER（R2 焼きの置き場 v{n}/ と同じ番号）。v5: 空中部材の借り接地＝非連結の冠・段状屋根・塔屋が海抜0へ落ちる問題の根治（西新宿の「二重」）
const LEAVES_TTL_MS = 7 * 864e5;   // 葉カタログ(#leaves)の鮮度窓。葉URLはcontent-addressed＝失効源は-latestエイリアスの張り替え（年次更新）だけ→7日で安全側
                         // v4: 法線int8量子化(4B/頂点＝1/3)＋建物高さ降順のindex並べ替え+LOD表（サブピクセル建物の打ち切り描画）
                         // v3: 接地を建物（連結成分）単位の剛体方式へ＝グリッド場の過小評価による浮き（京都嵯峨野+19〜40m）を根治
// 容量上限：固定の区数でなくブラウザのクォータ（オリジン割当）連動＝デモ機のChromeなら実質制限なしに仕込める。
// 割当の半分まで（MVTタイル・gint等が同じオリジン割当を共有するため）。estimate 不能な環境は従来相当の1.2GBで保守運転。
let idbBudget = 1.2e9;
navigator.storage?.estimate?.().then(e => {
	// 旧 max(quota*0.5, 1.2G) は割当の小さい端末（iOS Safari）で予算が実割当を超え、LRU退避が
	// 発火する前に書き込みが QuotaExceeded で全滅していた＝割当の8割を天井にクランプ（床3億=最低限の仕込み）。
	if (e?.quota) idbBudget = Math.min(Math.max(e.quota * 0.5, 1.2e9), Math.max(e.quota * 0.8, 3e8));
	console.log(`[mesh] IDB budget ${(idbBudget / 1e9).toFixed(1)}GB (origin quota ${((e?.quota || 0) / 1e9).toFixed(1)}GB, used ${((e?.usage || 0) / 1e9).toFixed(2)}GB)`);
}).catch(() => {});
const idbReady = Cache("GIS/plateau")/* ⚠IDB の置き場名は据え置き＝利用者の端末に残る（mesh 改名 2026-09-22 でも変えない） */.catch(e => { console.warn("[mesh] IDB unavailable (continuing with memory cache only)", e); return null; });

// ── バッチ本体の置き場＝OPFS（2026-08-02・XS温走行の「読了時落ち」対策）。台帳(meta)は IDB のまま二層 ──
// 狙いは唯一「読みでピークを積まない」：旧・IDB命中は区の全バッチ(100-160MB)を配列に実体化してから送出＝
// 温読みほど同時滞留が積み上がり、読み終えた瞬間が最鋭のピーク（4GB実機で落ちる実測）。以後は
// 「1バッチ読む→transferで送る→手放す」のストリーミング＝滞留はクレジット(CREDIT_MAX)×バッチで頭打ち。
// meta.fs="opfs" が置き場の印。旧v5焼き（fs無し＝本体もIDB）はそのまま読める＝既存資産を無駄にしない。
// OPFS不能環境（プライベートブラウズ等）は ofs=null＝従来どおり本体もIDBへ。?noopfs=1 が逃げ道。
let ofs: OpfsStore | null = null, fsReady: Promise<void> = Promise.resolve();
function initFs(noOpfs: boolean | undefined) {
	if (noOpfs) { console.log("[mesh] OPFS disabled (?noopfs=1)"); return; }
	fsReady = opfsStore().then(s => { ofs = s; console.log(s ? "[mesh] OPFS enabled (batch bodies=files, ledger=IDB)" : "[mesh] OPFS unavailable (bodies fall back to IDB)"); })
		.catch(e => console.warn("[mesh] OPFS init failed (bodies fall back to IDB)", e?.message ?? e));   // 沈黙失敗禁止＝フォールバックした事実は必ず見える化
}
// 保存キー＝球/楕円体で別（2026-09-07・本人指定「再読み込みにならないよう」）：旧は同じ `${base}#meta` を共有し
// meta.ell の不一致で無効化＝?ell を切り替えるたび焼き直しだった。楕円体は `${base}#ell` を保存上の base とする（IDB の
// #meta/#i/#far・OPFS のファイル名とも）＝両モードの焼きが並存し、LRU 予算・孤児掃除・purge は同じ台帳で両方を見る。
// #leaves（葉カタログ）は座標系に依らない＝素の base で共有。RAM cache/lane/cancel/meshBytes は素の base（モードはセッション固定）。
const ELL_KEY = "#ell";
const storeKey = (base: string) => ELL ? base + ELL_KEY : base;
// 保存系の期限（2026-09-08 停滞調査）：本人環境で「bake-finish … credits=2」＝復元も送出も正常なのに finishBatch から
// 出てこない＝putBatch（OPFS 書き＋IDB meta）が返らない。ディスク満杯を踏んだ Chrome のストレージ層が固まる型。
// 期限超過＝その区は保存を諦めて表示だけ続ける（idbFail）＝地図は止まらない。読み（meta/復元）も期限＝無い扱いで生経路へ
const withTimeout = <T>(p: Promise<T> | T, ms: number, label: string) => new Promise<T>((res, rej) => { const tm = setTimeout(() => rej(new Error(`${label} timeout ${ms}ms`)), ms); Promise.resolve(p).then(v => { clearTimeout(tm); res(v); }, e => { clearTimeout(tm); rej(e); }); });
// meta を引いて検分（complete/partial 両用）。fs="opfs" 焼きなのに OPFS が使えない環境＝読めない→null（焼き直し）。
async function loadMeta(base: string, brid: boolean): Promise<WardMeta | null> {
	const idb = await idbReady; if (!idb) return null;
	const meta = await withTimeout(idb(base + "#meta"), 8000, "IDB meta read").catch(e => { console.warn("[mesh]", e?.message ?? e); return null; }) as WardMeta | null;
	if (!meta || meta.ver !== IDB_FMT_VER || !!meta.brid !== !!brid || !!meta.ell !== ELL) return null;
	if (brid && (meta.bg ?? 0) !== BRID_GROUND_VER) return null;
	if (!brid && (meta.cut ?? 0) !== (wardCut.get(base) ?? 0)) return null;   // 建物：OSM の 3D と重なる棟を外す前（後）の焼き＝無効   // 橋梁の接地が古い焼き（バッチ最低点）＝無効（建物は触らない）   // brid不一致＝接地方式が違う焼き／ell不一致＝座標系が違う焼き＝無効（モード切替で自然再焼き）
	if (meta.fs === "opfs" && !ofs) return null;
	return meta;
}
// バッチ1個の読み出し（置き場は ward 単位で固定＝fs 引数）。無い/壊れ＝null。
// headerOnly＝tiles/軽量メタだけ（OPFSは本体3配列を読まない。IDBは値全体クローンの仕組み上フル読みと同じ）。
// ── バッファ返却プール（本人号令の「工事」2026-08-04夜）：復元/送出の pos/nrm/idx は使い捨てで
// ヒープ高水位の主要燃料だった。render worker が GPU 登録後に ack と同便で器を返し（recycle）、
// 次の復元は poolTake で器を再利用＝OPFS 同期 read の「与えた器へ流し込む」形と噛み合う。
// キャッシュ保持(keep)時はクローン送信＝返ってくるのは renderer 側の複製＝これも器として再利用できる。
const bufPool: ArrayBuffer[] = [];   // ArrayBuffer（サイズ混在・要求以上で最小の器を first-fit）
let POOL_MAX = 64 << 20;   // lowMem/mid は init で 16MB へ（在庫を抱えすぎない）
let poolBytes = 0;
function poolTake(need: number) {
	let bi = -1, best = Infinity;
	for (let i = 0; i < bufPool.length; i++) { const b = bufPool[i].byteLength; if (b >= need && b < best) { best = b; bi = i; } }
	if (bi < 0) return null;
	const b = bufPool.splice(bi, 1)[0]; poolBytes -= b.byteLength; return b;
}
function poolPut(buf: ArrayBuffer | null | undefined) {
	if (!buf || !buf.byteLength || buf.byteLength > (32 << 20)) return;   // 巨大器・空は返さない
	if (poolBytes + buf.byteLength > POOL_MAX) return;
	bufPool.push(buf); poolBytes += buf.byteLength;
}
async function readStored(base: string, fs: string | undefined, i: number, headerOnly = false): Promise<Batch | null> {
	if (fs === "opfs") return ofs ? withTimeout(ofs.read(base, i, headerOnly, headerOnly ? null : poolTake), 10000, "OPFS read").catch(e => { console.warn("[mesh]", e?.message ?? e); return null; }) : null;
	const idb = await idbReady; if (!idb) return null;
	return withTimeout(idb(`${base}#${i}`) as Promise<Batch | null>, 10000, "IDB read").catch(() => null);
}
// プレロード時の完全性確認＝本体を読まず存在だけ見る（旧・全バッチをRAMへ読んで確認していた無駄と山を消す）。
async function storedComplete(base: string, meta: WardMeta) {
	if (meta.fs === "opfs") {
		for (let i = 0; i < meta.count; i++) if (!await ofs!.has(base, i)) return false;
		return true;
	}
	const idb = await idbReady; if (!idb) return false;
	const keys = new Set((await idb()) || []);
	for (let i = 0; i < meta.count; i++) if (!keys.has(`${base}#${i}`)) return false;
	return true;
}
const touchMeta = async (base: string, meta: WardMeta) => { const idb = await idbReady; idb && idb(base + "#meta", { ...meta, ts: Date.now() }); };   // LRU touch（待たない）
// メッシュ typed array の合計バイト＝GPU頂点バッファ量のほぼ等身大の proxy（rendererはこれをbufferDataで上げる）。
// IDBの容量表示と、main の GPU常駐バイト予算LRU（ackに同乗）の両方がこの一つの物差しを使う。
const batchBytes = (batches: Batch[]) => batches.reduce((s, b) => s + Object.values(b).reduce((t: number, v) => t + (ArrayBuffer.isView(v) ? v.byteLength : 0), 0), 0);
// 区のメッシュ実バイト（cache に居なくても覚えておく）＝main の GPU常駐バイト予算LRU の物差し。
// cache を持たない構成（lowMem/mid）でも 200MB の保守見積り（MESH_BYTES_FALLBACK）でなく実測が返る。
const meshBytes = new Map<string, number>();
// ?hud=1（旧mem=1）：過渡メモリの実測を main へ。HUDの常駐台帳（GPU常駐＋タイル＋標高）に乗らないのは
// ①この worker 内 cache ②ロード中に keep[] が抱える区の全量 ③保存失敗時の pending — の3つ。
// 既定は memOn=false＝postMessage も加算も一切走らない（計測コストゼロ）。
let memOn = false;
const memLive = new Map<string, number>();   // base → 進行中ロードが RAM に抱えているバイト（完了/中断で消す）
const cacheBytes = () => [...cache.values()].reduce((s, c) => s + batchBytes(c.batches.filter(Boolean)), 0);
const memReport = () => { if (memOn) self.postMessage({ type: "membytes", cache: cacheBytes(), live: [...memLive.values()].reduce((a, b) => a + b, 0) }); };
const memAdd = (base: string, b: number) => { if (memOn && b) { memLive.set(base, (memLive.get(base) || 0) + b); memReport(); } };
const memDone = (base: string) => { if (memOn && memLive.delete(base)) memReport(); };
// LRU退避＋孤児掃除。keepBase＝いま書いている区（退避対象にしない＝budget が極端に小さい環境でも自己破壊しない）。
// force＝QuotaExceeded からの緊急退避（budget を待たず最古1区を落とす）。
// 孤児＝meta の無い base の `#i` 残骸（書き途中のクラッシュ/旧quota失敗の遺物）。台帳（meta の bytes 合計）に
// 映らないまま quota を食い、以後の保存を連鎖失敗させる＝ここで一掃する。
async function idbEvict(keepBase: string, force = false) {
	const idb = await idbReady; if (!idb) return;
	const keys = (await idb()) || [];
	const metaBases = new Set<string>(), entries: Array<{ base: string; ts: number; count: number; bytes: number }> = [];
	let totalBytes = 0;
	for (const k of keys) if (typeof k === "string" && k.endsWith("#meta")) {
		const m = await idb(k).catch(() => null) as WardMeta | null;
		const b = k.slice(0, -"#meta".length);
		metaBases.add(b);
		if (m) { entries.push({ base: b, ts: m.ts || 0, count: m.count || 0, bytes: m.bytes || 0 }); totalBytes += m.bytes || 0; }
	}
	let orphans = 0;
	for (const k of keys) {
		if (typeof k !== "string" || k.endsWith("#meta")) continue;
		const h = k.lastIndexOf("#"); if (h < 0) continue;
		if (k.endsWith("#leaves")) {   // 葉カタログ＝走査直後（#meta誕生前）に焼く＝孤児扱いすると隣区の完走掃除に即殺される（実観測）。TTL切れだけ掃く
			const v = await idb(k).catch(() => null) as { ts: number } | null;
			if (!v || !(Date.now() - v.ts < LEAVES_TTL_MS)) { await idb(k, null); orphans++; }
			continue;
		}
		if (!metaBases.has(k.slice(0, h))) { await idb(k, null); orphans++; }
	}
	// OPFS側の孤児＝meta の無い base のバッチファイル（書き途中クラッシュの遺物）。台帳外で quota を食う点はIDB孤児と同じ。
	if (ofs) for (const b of await ofs.bases().catch(() => new Set<string>())) {
		if (!metaBases.has(b) && b !== keepBase) orphans += await ofs.delBase(b);
	}
	if (orphans) console.log("[mesh] orphan cleanup", orphans, "records");
	entries.sort((a, b) => a.ts - b.ts);
	let freed = 0;
	for (const old of entries) {
		if (!force && totalBytes <= idbBudget) break;
		if (old.base === keepBase) continue;
		await idb(old.base + "#meta", null);
		for (let i = 0; i < old.count; i++) await idb(`${old.base}#${i}`, null);
		if (ofs) await ofs.delBase(old.base);   // 置き場がどちらでも冪等に両方掃く（fs印を見ずに済む＝残骸ゼロ）
		totalBytes -= old.bytes; freed++;
		console.log("[mesh] IDB evicted (LRU)", old.base);
		if (force && freed >= 1 && totalBytes <= idbBudget) break;   // 緊急時は最低1区で切り上げ（書き込み再試行が裁く）
	}
}
async function idbPurge() {
	const idb = await idbReady;
	const keys = idb ? (await idb()) || [] : [];
	for (const k of keys) await idb!(k, null);
	let n = keys.length;
	if (ofs) n += await ofs.purge().catch(() => 0);
	return n;
}

// ── ②区内デコード並列プール（2026-08-28）：バッチ丸ごと（fetch→Draco→変換→dedup→接地→LOD→RTE→マスク断片）を
// meshdecoder（入れ子worker）へ発注し、この区workerは完成順の保存/送出だけを担う。密集区のデコード実測40〜50秒
// （1区=1worker=1コアの直列）がプール本数で割れる＝ハイスペック機の遊んでいるコアを使う。
// ・lazy起動：デコーダは loaders.gl(Draco wasm) を丸ごと抱える＝ベースラインが重い。ネットワーク経路の初バッチまで起こさない。
// ・過渡メモリ勘定：1バッチ(32タイル)の変換過渡 ×プール本数が新たに乗る＝HI_TIER（16GB+級を想定）限定にする理由。
// ・デコーダは main が生成し MessagePort で渡す（入れ子 Worker は使わない・2026-09-14）。port が無ければ DEC_POOL=0＝従来の直列。
let DEC_POOL = 0;           // init で受領（0=プール無し）
let excludeMap: Record<string, string[]> | null = null;      // 捨てる地物（base → gml_id[]）＝デコーダ起動時にも配る
let decWorkers: DecWorker[] | null = null;      // [{w:MessagePort, busy}]（この区worker専属。同worker同時2区＝hashルーティング衝突時は busy で分け合う）
let decPorts: MessagePort[] = [];          // init で main から受領したデコーダ直結 port（DEC_POOL 本）
let decJobSeq = 0;
const decJobs = new Map<number, { tick(): void; done(mesh: MeshOut | null): void }>();  // job → { tick, done }
const decFreeWaiters: Array<(v?: unknown) => void> = [];  // プール全占有時の空き待ち（別ロードの解放が起こす）
function ensureDecoders() {
	if (decWorkers || !DEC_POOL) return decWorkers;
	// デコーダ本体は main が生成済み（app.js spawnMeshWorkers）＝ここは init で受領した MessagePort を束ねるだけ。
	// 旧＝ここで入れ子 new Worker していたが、入口 1 本化後に vite が new Worker(self.location.href,…) へ書き換え、環境によって
	// 子が一度も走らずライブデコードが永久 STALL した（2026-09-14）。入れ子 worker は使わない（worker の所有者は main）。
	decWorkers = decPorts.map(port => {
		port.onmessage = (e: MessageEvent<{ tick?: number; job: number; mesh: MeshOut | null }>) => {
			const d = e.data;
			if (d.tick) { decJobs.get(d.tick)?.tick(); return; }   // タイル1枚の歩数（進捗の分母は発注元が持つ）
			const j = decJobs.get(d.job);
			if (j) { decJobs.delete(d.job); j.done(d.mesh); }
		};
		port.postMessage({ init: { ell: ELL, exclude: excludeMap } });
		return { w: port, busy: false };
	});
	console.log(`[mesh] decode pool up (${decWorkers.length} workers)`);
	return decWorkers;
}

// 協調キャンセル：main が「もう要らない」と確定した base を積む。worker は
// tileset走査・タイルfetch・バッチ境界の3点で旗を見て打ち切る。部分結果は描画へ送らずIDBにも書かない。
const cancelled = new Set<string>();
// fast/slow の2レーン制：視界が確定した現地点＝fast（並行8・即送信）、視界から外れた在庫ロード＝slow
// （並行1本＋間隔空け＝帯域/CPUを現地点へ明け渡す。描画への送信も保留）。slow のまま完走したら
// IDB＋（mainが）非表示常駐へ＝「途中通ってきた区」は捨てずに、さりげなく仕込みに変わる。
// 戻ってきたら promote＝fast 復帰し送信バックログも再開。
const lane = new Map<string, "fast" | "slow">();   // base → "fast" | "slow"
// 動的再ソート用の最新カメラ位置（main が移動中に随時放送）。バッチ境界で残タイルを並べ直す＝
// 大きい区の中でも「今見ている側」から立つ。
let latestCam: number[] | null | undefined = null;

// ── R2 焼き（第三の入口・2026-09-07）：焼いた PLQ（meshq.js）を生経路の前に引く ──
// 置き場は**地域の申告**（buildings.bakeBase → globe が set へ刻む → load メッセージの bakeBase）。宣言しない地域は
// 焼きを引かない＝生経路のみ（オランダ 3DBAG）。2026-09-23 申告化：旧＝日本の焼きバケツを worker に直書きし、
// clip/tilesetUrl の無い区を「PLATEAU らしい」と推量して引いていた＝エンジンが一国のデータを既定に抱えていた。
// 置き場＝{bakeBase}v{IDB_FMT_VER}/{slug}/（球）・…/ell/（楕円体）。無い（404）/版違い/brid・ell・wardBbox 不一致/壊れ＝黙って
// 生経路（タイル粒度＝焼けなかったタイル(unbaked)も生経路が拾う）。マニフェストは base ごとに1時間だけ記憶（否定も）＝再訪・
// ローテで 404 を撒かない。?nobake=1 で封印・?bake=URL で置き場差し替え（ローカル検証＝宣言より優先）。
let bakeOverride: string | null = null;   // ?bake=URL（全区に効く・宣言より優先）
let bakeOff = false;       // ?nobake=1
const bakeRootOf = (declared: string | null) => bakeOff ? null : (bakeOverride || declared || null);
const bakeManifests = new Map<string, { m: BakeManifest | null; ts: number }>();   // base → { m, ts }（m=null は否定キャッシュ）
// bucket Worker は gzip 済み本体を Content-Encoding 無しで返す（cache.put で剥がれる＝estatworker と同じ轍）＝magic を見て自前で伸長。
// ローカル検証（?bake=）の素のファイルはそのまま通る。
async function bakeBytes(url: string) {
	let ab: ArrayBuffer | null = null;
	for (let a = 0; a < 3 && !ab; a++) {   // 12s×3（旧 fetchAB＝25s×2）＝遅い往復（実測 5〜20s）から早く逃げる
		const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 12000);
		try { const r = await fetchOrPack(url, { signal: ac.signal }); if (!r.ok) throw new Error("HTTP " + r.status); ab = await r.arrayBuffer(); }
		catch (e) { if (a === 2) throw e; }
		finally { clearTimeout(tm); }
	}
	const u8 = new Uint8Array(ab!);
	if (u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b) return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
	return u8;
}
const BAKE_TTL_MS = 3600e3;
async function bakeManifest(base: string, brid: boolean, wardBbox: number[] | null, root: string | null): Promise<BakeManifest | null> {
	if (!root) return null;
	const c = bakeManifests.get(base);
	if (c && Date.now() - c.ts < BAKE_TTL_MS) return c.m;
	let m: BakeManifest | null = null;
	try {
		m = JSON.parse(new TextDecoder().decode(await bakeBytes(root + bakeDir(base, IDB_FMT_VER, ELL) + "manifest.json")));   // bucket Worker の 404 は {data:null}＝下の検分で落ちる
		const sameBox = (a: number[] | null | undefined, b: number[] | null) => (!a && !b) || (!!a && !!b && a.length === 4 && a.every((v, i) => Math.abs(v - b![i]) < 1e-9));
		if (!m || m.ver !== IDB_FMT_VER || m.plq !== PLQ_VER || !!m.brid !== !!brid || (brid && (m.bg ?? 0) !== BRID_GROUND_VER) || !!m.ell !== ELL || !sameBox(m.wardBbox, wardBbox) || !Array.isArray(m.batches) || !Array.isArray(m.tiles)) {
			if (m && m.ver) console.warn("[mesh] bake manifest ignored (version/mode mismatch)", base, { ver: m.ver, plq: m.plq, brid: m.brid, bg: m.bg, ell: m.ell });
			m = null;
		}
	} catch { m = null; }
	bakeManifests.set(base, { m, ts: Date.now() });
	return m;
}

// ロード本体：葉タイル収集→カメラ近傍順ソート→バッチごとにデコード→完成次第 render worker へ直送（逐次表示）。
// メモリ→IDB→ネットワークの3段。IDBヒット時もバッチ逐次送信＝プログレッシブ表示のまま。
// 返り値: true=完了 / false=空データ / "cancelled"=視野離脱キャンセル（main は failed 扱いにしない）。
async function loadMesh(base: string, tiles: string[] | null | undefined, ward: string, wardBbox: number[] | null, camCenter: number[] | null | undefined, preload = false, brid = false, clip: ArrayLike<number> | null = null, tilesetUrl: string | null = null, bakeBase: string | null = null): Promise<boolean | "cancelled" | "demoted"> {
	const bakeRoot = bakeRootOf(bakeBase);   // この区の焼きの置き場（null＝焼きを持たない地域／?nobake=1）
	tl(ward, "recv");
	if (cache.has(base)) {
		const c = cache.get(base)!;
		cache.delete(base); cache.set(base, c);   // LRU touch（最近使用へ）
		console.log("[mesh] cache hit (fetch/decode skipped)", base);
		if (!preload) for (let bi = 0; bi < c.batches.length; bi++) await sendBatch(ward, bi, c.batches[bi], c.mask, c.wardBbox);   // クレジット待ち＝滞留を頭打ちに
		return true;
	}
	const sk = storeKey(base);   // 保存キー（球/楕円体で別）＝IDB/OPFS を触る所は全て sk・RAM/lane/ネットワークは base
	await fsReady;   // OPFS の可否が確定してから台帳を検分（init 直後の初回ロードとの競争を断つ）
	tl(ward, "fs");
	// ── far-DB導出の要否（裁定2026-08-04＝復元時にも導出・再焼き不要）：#far が無い/形式・閾値が変わった時だけ、
	// このロードのついでに各バッチへ farBoxesOf を掛けて累積し、全バッチを本体込みで見られた場合のみ保存 ──
	const idbF = await idbReady;
	const farStored = (!brid && wardBbox && idbF) ? await idbF(sk + "#far").catch(() => null) as FarRec | null : null;
	let farAcc = (!brid && wardBbox && idbF && (!farStored || farStored.ver !== FAR_VER || farStored.h !== FAR_MIN_H)) ? [] as number[][] : null;
	let farOk = true;   // headerOnly読み等で本体を見ていないバッチがあれば false＝保存しない（次の完全パスが受ける）
	const farSave = async (label: string) => {
		if (!farAcc || !farOk) return;
		const flat = new Float32Array(farAcc.length * 5);
		farAcc.forEach((b, i) => flat.set(b, i * 5));
		try {
			await idbF!(sk + "#far", { ver: FAR_VER, h: FAR_MIN_H, ell: ELL, boxes: flat, ward, ts: Date.now() });
			console.log(`[mesh] far-DB saved ${ward} ${farAcc.length} bldgs (${label})`);
			self.postMessage({ farReady: { name: ward } });   // main が farMissed を解除＝次の選抜で点灯
		} catch { /* 保存失敗＝次のロードが再試行 */ }
		farAcc = null;
	};
	// ── 完全焼きのストリーミング復元：1バッチ 読む→送る→手放す（区全量をRAMに積まない＝温読了時ピークの根治）──
	// 滞留はクレジット（CREDIT_MAX×バッチ）で頭打ち。欠け（並行退避等）はそこで打ち切り→下の部分再開が差分で受ける。
	const whole = await loadMeta(sk, brid);
	tl(ward, "meta", whole ? (whole.partial ? `partial ${whole.count}` : `bake-hit ${whole.count} batches`) : "miss");
	if (whole && !whole.partial) {
		if (preload) {
			if (await storedComplete(sk, whole)) { touchMeta(sk, whole); return true; }   // 本体は読まない（存在確認のみ）
		} else {
			// 復元の「ついで導出」は数値キー溶接とセットで維持（2026-08-04夜の二転）：一度farBakeキューへ全面移管
			// したが、それは同じ区を後から全量読み直す＝flyToのたび二度読みのchurn（+1GB/飛行の一因）。メッシュが
			// 手元にある今ここで導出するのが総量最小。旧・文字列キー溶接の数百MB/バッチ一時ゴミは数値化で根治済み。
			const keep = CACHE_MAX ? [] as Batch[] : null;   // desktop＝worker内cache用に保持／低メモリ＝送ったら手放す
			let bi = 0;
			for (; bi < whole.count; bi++) {
				const mesh = await readStored(sk, whole.fs, bi);
				if (!mesh) break;
				if (farAcc) farAcc.push(...farBoxesOf(mesh));   // transferで手放す前に導出（旧焼き→#far の育成・追加I/Oゼロ）
				if (keep) { keep.push(mesh); memAdd(base, batchBytes([mesh])); }
				await sendBatch(ward, bi, mesh, whole.mask ?? null, whole.wardBbox ?? null, !keep);   // !keep＝transferで手放す
			}
			if (bi === whole.count) {
				console.log("[mesh] bake hit (streaming restore; fetch/decode/transform skipped)", base, `(${whole.count} batches)`);
				tl(ward, "restored", `${whole.count} batches · ${creditLine(ward)}`); creditWait.delete(ward);
				farSave("restore");   // 待たない＝表示経路を塞がない
				touchMeta(sk, whole);
				meshBytes.set(base, whole.bytes || batchBytes(keep || []));   // 常駐LRUの物差し（cache 不在構成でも実測を返す）
				if (keep) {
					cache.set(base, { batches: keep, mask: whole.mask ?? null, wardBbox: whole.wardBbox ?? null });
					if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
					memReport();
				}
				return true;
			}
			console.warn("[mesh] bake incomplete -> partial resume", base, `(${bi}/${whole.count})`);   // 送信済みぶんは名前一致で再送上書き＝冪等
		}
	}
	// ここからネットワーク経路＝遅い（fetch＋Draco解凍で地区あたり数秒〜数十秒）。進捗を main へ流す。
	// scan＝カタログ(tileset.json)走査枚数、done/total＝タイル単位（バッチ単位だと1歩が数秒＝止まって見える）。
	// 完了/失敗の消灯は main が ack で行う＝消し忘れが構造的に無い。preload＝IDBに貯めるだけ（描画へ送らない）。
	const prog = (p: { scan?: number; done?: number; total?: number }) => self.postMessage({ prog: { name: ward, ...p } });
	const stop = () => !preload && cancelled.has(base);   // 協調キャンセルの旗（プレロードは見ない＝完走）
	const laneOf = () => lane.get(base) ?? "fast";   // 既定fast。demote/promote は main（autoMesh）が視界確定時に切り替える
	prog({ scan: 0 });

	// ── 部分再開：前回の中断（タブ切替/jetsam/テーマreload）までの成果を土台に「続きから」──
	// 旧・全バッチ完走後の一括保存は「中断＝全損」＝iPhone では区が一生貯まらなかった。
	// 保存済みバッチはストリーミングで即座に描画へ（読む→送る→手放す）、残りタイルだけをネットワークから。
	// 上の streaming 復元が欠けで落ちた complete も、ここで tiles 差分の再開に化ける（meta は partial/complete 両用）。
	const part = await loadMeta(sk, brid);
	const wardFs = part ? part.fs : (ofs ? "opfs" : undefined);   // 焼き途中の区は置き場を変えない（混在させない）。新規区はOPFS
	const wardMask = wardBbox
		? (part?.mask?.length === maskNOf(wardBbox) ** 2 ? part.mask : new Uint8Array(maskNOf(wardBbox) ** 2))
		: null;   // 区単位で累積（wardBbox 無し=デバッグ直指定時はマスク無し）。再開時は保存済みマスクの上へ
	const keep = CACHE_MAX ? [] as Batch[] : null;   // desktop＝完走後の worker内cache 用に全量保持／低メモリ＝保持しない（保存が再送を受ける）
	const pending = new Map<number, Batch>();   // 保存失敗(idbFail)時だけの未送信RAM退避＝「書けない環境でも表示は完走する」旧・全量RAM保持の代替
	const doneTiles = new Set<string>();
	let batchCount = 0, sentCount = 0, idbBytes = 0;   // sentCount＝送信済みバッチ数（slow中は保留＝batchCount と乖離する）
	// 未送信バックログ（slow期間の在庫・部分再開の頭）を順に送る。保持していないぶんは保存から読み戻す＝RAMに積まない。
	// force＝完走時の送り切り（slowでも送る）。justIdx/justMesh＝直前に読み/デコードしたバッチ（保存直後の再読を省く）。
	// 命名 `${ward}#${bi}` と送信順は sentCount の単調前進が守る（lane が途中で振れても欠番・入替は出ない）。
	const flush = async (force = false, justIdx = -1, justMesh: Batch | null = null) => {
		if (!force && laneOf() !== "fast") return;
		while (sentCount < batchCount) {
			stallTouch(ward, "send(credit)", `#${sentCount}`);
			let m: Batch | null | undefined = keep ? keep[sentCount] : pending.get(sentCount);
			if (!m && sentCount === justIdx) m = justMesh;
			if (!m) m = await readStored(sk, wardFs, sentCount);
			if (!m) { console.warn("[mesh] send gap (save-failed range)", ward, sentCount); break; }
			if (keep && keep[sentCount] !== m) { keep[sentCount] = m; memAdd(base, batchBytes([m])); }   // 再読ぶんの穴埋め＝完走時の cache 一式を揃える（!==＝既に居る物の再代入は台帳に二重計上しない）
			if (pending.delete(sentCount)) memAdd(base, -batchBytes([m]));   // RAM在庫を送り切った＝過渡から降りる（transfer前に数える＝送った後は detached で 0）
			await sendBatch(ward, sentCount, m, wardMask, wardBbox, !keep);   // !keep＝transferで手放す（以後 m は触らない）
			sentCount++;
		}
	};
	if (part) {
		for (let bi = 0; bi < part.count; bi++) {
			// 差分計算に要るのは tiles だけ。fast は本体ごと読んで即送り、slow/preload はヘッダだけ＝読みの山を作らない
			const headerOnly = preload || laneOf() !== "fast";
			const mesh = await readStored(sk, wardFs, bi, headerOnly);
			if (!mesh?.tiles) break;   // 欠け/旧形式＝ここまでを土台に（以降のタイルは差分fetch）
			if (farAcc) { if (mesh.pos) farAcc.push(...farBoxesOf(mesh)); else farOk = false; }   // ヘッダ読み＝本体未見＝このパスでは#far保存しない
			for (const u of mesh.tiles) doneTiles.add(u);
			idbBytes += batchBytes([mesh]) || mesh.bytes || 0;   // headerOnly(OPFS)はファイルサイズ代用＝台帳の物差しを保つ
			batchCount++;
			if (keep && !headerOnly) { keep[bi] = mesh; memAdd(base, batchBytes([mesh])); }
			if (!preload) await flush(false, bi, headerOnly ? null : mesh);
		}
		if (batchCount) console.log("[mesh] partial resume", base, `(${batchCount} batches, ${doneTiles.size} tiles done)`);
	}

	let leaves: LeafTile[], bake: BakeManifest | null = null;
	if (tiles) leaves = tiles.map(u => ({ uri: resolveUrl(base, u), center: null }));
	else if ((bake = await bakeManifest(base, brid, wardBbox, bakeRoot))) {
		// R2 焼きの葉一覧＝tileset 走査（スタブ→実体の直列往復）を丸ごと省く。焼けなかったタイル（unbaked）も葉に含める＝生経路が拾う
		leaves = bake.tiles.map(s => ({ uri: bake!.prefix + s, center: null }));
		console.log("[mesh] bake manifest:", leaves.length, "tiles", bake.batches.length, "batches ←", base);
	}
	else {
		// REPLACE refine：親(粗)と子(詳細)が同じ場所を覆う→両方読むと重なって z-fight(マダラ)。子を持たない「葉」だけ読む。
		// ── 葉カタログのIDBキャッシュ（#leaves）：走査＝スタブ→実体tilesetの直列往復で、初弾タイルより前の純粋な待ち。
		// 部分再開・キャンセル後の再訪・ローテ復帰のたび毎回踏むのでここで丸ごと省く。clip付き（3DBAG等の切り出し）は
		// 矩形ごとに中身が違うため対象外。陳腐化の出口＝TTL切れ（読み側で再走査・掃除は idbEvict の孤児パスが
		// TTL切れ分だけ担当＝#metaより先に生まれるため通常の孤児判定からは除外）＋区削除（prefix一括）。
		const idbL = await idbReady;
		const cachedL = (idbL && !clip) ? await idbL(base + "#leaves").catch(() => null) as { ts: number; tiles: Array<[string, number[] | null]> } | null : null;
		if (Array.isArray(cachedL?.tiles) && Date.now() - cachedL.ts < LEAVES_TTL_MS) {
			leaves = cachedL.tiles.map(t => ({ uri: t[0], center: t[1] }));
			console.log("[mesh] leaf catalog from IDB:", leaves.length);
		} else {
			let scanned = 0;
			leaves = await collectLeafTiles(tilesetUrl || base + "tileset.json", 0, () => prog({ scan: ++scanned }), stop, clip);
			console.log("[mesh] leaf tiles:", leaves.length);
			if (idbL && !clip && leaves.length) idbL(base + "#leaves", { ts: Date.now(), tiles: leaves.map(t => [t.uri, t.center]) }).catch(() => {});   // タプル保存＝クローン軽量（数十KB/区）。失敗しても表示経路は無傷
		}
	}
	if (stop()) { console.log("[mesh] cancelled (left view, scan stage)", ward); return "cancelled"; }
	tl(ward, "leaves", `${leaves.length} tiles${bake ? ` · bake ${bake.batches.length} batches` : ""}`);
	const totalTiles = leaves.length;
	if (doneTiles.size) leaves = leaves.filter(t => !doneTiles.has(t.uri));   // 保存済みタイルは読まない（差分だけ）
	// カメラ近傍から遠方の順に＝最初のバッチが「目の前」になる。center 不明のタイルは末尾。
	if (camCenter) {
		const d2 = (t: LeafTile) => t.center ? (t.center[0] - camCenter[0]) ** 2 + (t.center[1] - camCenter[1]) ** 2 : Infinity;
		leaves.sort((a, b) => d2(a) - d2(b));
	}
	console.log("[mesh] loading", leaves.length, part ? `tiles (partial of ${totalTiles}) ←` : "tiles ←", base);
	let tilesDone = totalTiles - leaves.length;
	prog({ done: tilesDone, total: totalTiles });

	// ── 逐次書き：バッチ完成のたび即保存（本体＝wardFs の置き場・tiles 同梱＝再開の差分計算用。台帳＝IDB）。
	// meta は partial:true で毎バッチ更新＝どこで死んでも「meta が指す範囲」は常に有効。
	// QuotaExceeded は最古区を緊急退避して1回だけ再試行、それでも駄目なら以後この区は書かない（表示は継続）。
	let idbFail = false;
	const putBatch = async (i: number, mesh: PlqMesh, uris: string[]) => {
		const idb = await idbReady; if (!idb || idbFail) return;
		const nb = idbBytes + batchBytes([mesh]);
		const write = async () => {
			if (wardFs === "opfs") await ofs!.put(sk, i, { ...mesh, tiles: uris });   // 1ファイル=1バッチ・書いたら即close
			else await idb(`${sk}#${i}`, { ...mesh, tiles: uris });
			await idb(sk + "#meta", { ver: IDB_FMT_VER, partial: true, count: i + 1, mask: wardMask, wardBbox, brid: !!brid, ...(brid ? { bg: BRID_GROUND_VER } : { cut: wardCut.get(sk) ?? 0 }), ell: ELL, ts: Date.now(), bytes: nb, fs: wardFs });
		};
		try { await withTimeout(write(), 10000, "store batch"); idbBytes = nb; }
		catch (e) {
			if ((e as Error)?.name === "QuotaExceededError") {
				await withTimeout(idbEvict(sk, true), 15000, "IDB evict").catch(() => {});
				try { await withTimeout(write(), 10000, "store batch"); idbBytes = nb; return; } catch (e2) { e = e2; }
			}
			idbFail = true;
			console.warn("[mesh] IDB writes stopped (this ward continues display-only)", (e as Error)?.message ?? e);
		}
	};

	let remaining = leaves, sortedFor: number[] | null = null;   // 前方から消費。カメラ更新があればバッチ境界で残りを並べ直す
	const resort = () => {
		if (!latestCam || latestCam === sortedFor) return;   // 参照比較＝放送があった時だけ再ソート。区の中でも「今見ている側」から立つ
		sortedFor = latestCam;
		const c = latestCam, d2 = (t: LeafTile) => t.center ? (t.center[0] - c[0]) ** 2 + (t.center[1] - c[1]) ** 2 : Infinity;
		remaining = remaining.slice().sort((a, b) => d2(a) - d2(b));
	};
	// バッチ完成後の共通処理（直列経路とデコーダプール経路で同一）：far累積→完成順bi採番→保存→送出。
	// bi は「完成順」＝プールで完成が発注順と前後しても meta.count の連番前進・命名 ward#bi・flush の
	// sentCount 単調前進はそのまま成立する。maskCells→wardMask のORはプール経路のため（直列経路は
	// decodeBatch が直接塗り済み＝ここでの再ORは冪等）。
	const finishBatch = async (mesh: PlqMesh, slice: Array<{ uri: string }>) => {
		if (farAcc) farAcc.push(...farBoxesOf(mesh));   // 新規デコード分もfar-DBへ累積（flushのtransferより前）
		if (wardMask && mesh.maskCells) for (const c of mesh.maskCells) wardMask[c] = 255;
		const bi = batchCount++;
		const tris = mesh.idx.length / 3;   // ログ用に先へ退避（下の flush が transfer で手放すと detached＝0 に見える）
		await putBatch(bi, mesh, slice.map(t => t.uri));   // 失敗タイルも消費扱い＝完走時と同じ「歯抜けは再訪しない」規約
		if (keep) keep[bi] = mesh;
		else if (idbFail) pending.set(bi, mesh);   // 書けない環境の在庫だけRAM退避（書けた分は保存が再送を受ける）
		if (keep || idbFail) memAdd(base, batchBytes([mesh]));
		// fast lane のみ即送信（slow＝在庫化中は保留。promote で fast に戻った瞬間このバックログ送出が追いつく）
		if (!preload) await flush(false, bi, mesh);
		console.log(`[mesh] batch ${batchCount} (${tilesDone}/${totalTiles} tiles) tris=${tris}${laneOf() === "slow" ? " [slow]" : ""}`);
	};
	// ── プール経路の運転席：空きデコーダがある限り発注→完成順に finishBatch。停止/降格の掟は直列と同じ
	//（stop＝完成済みバッチも捨てる・送らない・書かない／demote＝新規発注を止め、残りは外の直列slow経路が受ける）。
	const runPooled = async () => {
		const arrived: Array<{ mesh: MeshOut | null; slice: LeafTile[]; h: DecWorker; job: number }> = [];   // 完成キュー {mesh, slice, h, job}
		let wake: ((v?: unknown) => void) | null = null, inflightN = 0, stopSent = false;
		const jobs = new Set<number>();
		for (;;) {
			const stopping = stop();
			while (!stopping && laneOf() === "fast" && remaining.length) {   // 発注：空きデコーダに1バッチずつ
				const h = decWorkers!.find(x => !x.busy);
				if (!h) break;
				resort();
				const slice = remaining.slice(0, BATCH_TILES);
				remaining = remaining.slice(BATCH_TILES);
				const job = ++decJobSeq;
				h.busy = true; inflightN++; jobs.add(job);
				decJobs.set(job, {
					tick: () => prog({ done: ++tilesDone, total: totalTiles }),
					done: mesh => { arrived.push({ mesh, slice, h, job }); if (wake) { const w = wake; wake = null; w(); } },
				});
				h.w.postMessage({ job, base, leaves: slice, wardBbox, brid });
			}
			if (arrived.length) {
				const a = arrived.shift()!;
				a.h.busy = false; inflightN--; jobs.delete(a.job);
				decFreeWaiters.shift()?.();   // 同worker別ロードの空き待ちを起こす
				if (!stopping && a.mesh) await finishBatch(a.mesh, a.slice);   // stop後の完成は捨てる（直列の「部分バッチ破棄」と同じ掟）
				continue;
			}
			if (!inflightN) {
				if (stopping) return "stopped";
				if (!remaining.length) return "done";
				if (laneOf() !== "fast") return "lane";
				await new Promise(r => decFreeWaiters.push(r));   // プール全占有（同worker同時2区）＝空き待ちして再挑戦
				continue;
			}
			if (stopping && !stopSent) { stopSent = true; for (const h of decWorkers!) h.w.postMessage({ stopJobs: [...jobs] }); }   // 残タイルのfetchを打ち切らせ帯域を現役区へ返す
			await new Promise(r => { wake = r; });   // 次の完成まで待つ
		}
	};
	// ── R2 焼きのバッチ取り込み：未着手（保存済みタイルを1枚も含まない）バッチだけ、カメラ近傍順に fetch→unpack→finishBatch。
	// 部分的に保存済み（生経路で一部タイルが焼かれた区）は生経路へ＝二重立ち（同じ建物を二度置く）を作らない。
	// 取得/復元に失敗したバッチのタイルは remaining に残る＝生経路が拾う（焼きは加速器・生経路が正）。
	// Draco も座標変換も無い＝デコード過渡（数百MB〜GB級）が消える。1 つ先読み＝転送と復元/保存/送出を重ねる。slow は間隔を空ける。
	if (bake && remaining.length) {
		const need = new Set(remaining.map(t => t.uri));
		const uriOf = (i: number) => bake!.prefix + bake!.tiles[i];
		const todo = bake.batches.filter(b => Array.isArray(b.t) && b.t.length && b.t.every(i => need.has(uriOf(i))));
		const cam = latestCam || camCenter;
		if (cam) {
			const c2 = (b: BakeBatch) => b.bbox ? ((b.bbox[0] + b.bbox[2]) / 2 - cam[0]) ** 2 + ((b.bbox[1] + b.bbox[3]) / 2 - cam[1]) ** 2 : Infinity;
			todo.sort((a, b) => c2(a) - c2(b));
		}
		const dir = bakeRoot + bakeDir(base, IDB_FMT_VER, ELL);
		const fetchOne = (b: BakeBatch) => { stallTouch(ward, "bake-fetch", b.f); const t0 = performance.now(); const tm = setTimeout(() => console.warn(`[mesh] bake fetch >5s ${ward} ${b.f}`), 5000); return bakeBytes(dir + b.f).then(u8 => unpackPLQ(u8)).catch(e => { console.warn("[mesh] bake batch failed → live path", b.f, e?.message ?? e); return null; }).finally(() => { clearTimeout(tm); if (performance.now() - t0 > 5000) console.warn(`[mesh] bake fetch done after ${((performance.now() - t0) / 1000).toFixed(1)}s ${ward} ${b.f}`); }); };
		const used = new Set<string>();
		for (const i of bake.empty || []) { const u = uriOf(i); if (need.has(u)) { used.add(u); tilesDone++; } }   // 空＝描く物が無い（隣の区の束が持つ）
		// 先読み 3 本（fast）＝bucket Worker の 1 往復 ~1s（エッジ未キャッシュ時）を重ねる：港区 16 バッチが直列 1 本先読みで 20s、
		// エッジ温まり後 7s の本番実測（9/8）＝往復待ちが支配的。slow は 1 本ずつ＋間隔（帯域を現役区へ）
		const DEPTH = 3, inflight: Array<Promise<PlqMesh | null>> = []; let nextIdx = 0;
		const fill = () => { while (nextIdx < todo.length && inflight.length < (laneOf() === "fast" ? DEPTH : 1)) inflight.push(fetchOne(todo[nextIdx++])); };
		fill();
		for (let i = 0; i < todo.length; i++) {
			if (stop()) { console.log("[mesh] cancelled (left view, bake stage)", ward); return "cancelled"; }
			const b = todo[i];
			const mesh = await inflight.shift();
			if (i === 0) tl(ward, "bake#1");
			if (laneOf() !== "fast") await new Promise(r => setTimeout(r, 250));
			fill();
			if (!mesh) { console.warn("[mesh] bake batch unreadable → live path", b.f); continue; }
			const slice = b.t.map(i => ({ uri: uriOf(i) }));
			tilesDone += slice.length; prog({ done: tilesDone, total: totalTiles });
			stallTouch(ward, "bake-finish", b.f);
			await finishBatch(mesh, slice);
			stallTouch(ward, "bake-next", b.f);
			for (const t of slice) used.add(t.uri);
		}
		if (used.size) remaining = remaining.filter(t => !used.has(t.uri));
		console.log(`[mesh] bake covered ${used.size} tiles${remaining.length ? ` (live path for ${remaining.length})` : ""}`, base);
		tl(ward, "bake", `${used.size} tiles`);
	}
	if (remaining.length) tl(ward, "live", `${remaining.length} tiles`);
	while (remaining.length) {
		if (stop()) { console.log("[mesh] cancelled (left view)", ward, `stopped at ${tilesDone}/${totalTiles} tiles`); return "cancelled"; }
		// ②区内デコード並列：fastレーン×プールありなら並行発注（preload/slow/lowMemは従来どおり直列＝静かに）
		if (!preload && DEC_POOL && laneOf() === "fast" && ensureDecoders()) {
			const r = await runPooled();
			if (r === "stopped") { console.log("[mesh] cancelled (left view, pooled batches discarded)", ward); return "cancelled"; }
			continue;   // "lane"＝slow降格→下の直列経路が受ける（promoteで戻ればまたプールへ）／"done"＝whileが抜ける
		}
		resort();
		const slice = remaining.slice(0, BATCH_TILES);
		remaining = remaining.slice(BATCH_TILES);
		stallTouch(ward, "live-decode", `${slice.length} tiles`);
		const mesh = await decodeBatch(base, slice, wardMask, wardBbox, () => { stallTouch(ward, "live-decode"); prog({ done: ++tilesDone, total: totalTiles }); }, brid, stop, laneOf);
		stallTouch(ward, "live-finish");
		if (stop()) { console.log("[mesh] cancelled (left view, partial batch discarded)", ward); return "cancelled"; }   // 中断バッチは歯抜け＝送らない
		if (!mesh) continue;
		await finishBatch(mesh, slice);
	}
	if (!batchCount) return false;   // 葉0枚/全バッチ失敗＝空データ。警告は main 側で一回だけ（廃止区の残骸等）
	meshBytes.set(base, idbBytes || batchBytes((keep || []).filter(Boolean)));   // 常駐LRUの物差し（cache 不在構成でも実測を返す）
	// slow のまま完走した分も含め、未送信バックログを送り切る＝GPUに全量が揃う（main は "demoted" を受けて非表示常駐へ）。
	if (!preload) await flush(true);
	if (CACHE_MAX && keep && keep.filter(Boolean).length === batchCount) {   // 穴あり（送出欠け・preloadのヘッダ読み等）は cache しない＝再訪は保存が受ける。filter＝疎配列の穴を every が素通りする罠を避ける
		cache.set(base, { batches: keep, mask: wardMask, wardBbox });   // デコード結果をこのworker内に保持＝再訪でfetch/Draco解凍を丸ごと省略
		if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);   // LRU: 最古を退避
		memReport();
	}
	console.log("[mesh] done", base, `(${batchCount} batches)`);
	tl(ward, "done", `${batchCount} batches · ${creditLine(ward)}`); creditWait.delete(ward);
	await farSave("complete");   // 全バッチ本体を見た時だけ中身がある（farOk）。数十KB＝一瞬
	// 完成印＝partial を外した meta（バッチ本体は逐次書き済み）＋LRU退避・孤児掃除。表示経路は待たせない。
	const storing = (async () => {
		const idb = await idbReady; if (!idb || idbFail) return;   // idbFail＝部分metaのまま残す（次回再開が続きを試す）
		try {
			await withTimeout(idb(sk + "#meta", { ver: IDB_FMT_VER, count: batchCount, mask: wardMask, wardBbox, brid: !!brid, ...(brid ? { bg: BRID_GROUND_VER } : { cut: wardCut.get(sk) ?? 0 }), ell: ELL, ts: Date.now(), bytes: idbBytes, fs: wardFs }), 10000, "IDB meta write");
			console.log("[mesh] save complete", base, `(${batchCount} batches)`);
			await withTimeout(idbEvict(sk), 20000, "IDB evict");
		} catch (e) { console.warn("[mesh] save failed (display unaffected)", e); }
	})();
	if (preload) await storing;   // プレロードの本旨はIDB永続化＝書き終わるまで ack しない（ackより先にモーダルが一覧を引くと「済」にならない）
	if (!preload && lane.get(base) === "slow") return "demoted";   // slow のまま完走＝視界外の在庫。main が非表示常駐へ落とす（表示はしない）
	return true;
}

// 同一 base の並行要求（手動__mesh と autoMesh の競合等）を1つのデコードに合流させる。
// onmessage は async＝先行デコードの await 中に後続メッセージが走り出し cache 未登録のまま二重デコードになるのを防ぐ。
const inflight = new Map();

self.onmessage = async (e: MessageEvent<MeshMsg>) => {
	if (e.data.type === "init") {
		meshPort = e.data.meshPort!;
		meshPort.onmessage = (ev: MessageEvent<{ recycle?: ArrayBuffer[]; drained?: boolean } | null>) => {   // render worker の消化ack＝クレジット返却＋器の返却（バッファ返却プール）
			const d = ev.data; if (!d) return;
			if (d.recycle) for (const b of d.recycle) poolPut(b);
			if (d.drained) onDrained();
		};
		if (e.data.ell) { ELL = true; EARTH_W = 6378137; setDecodeEnv({ ell: true }); }   // 楕円体（?ell=1）＝β球配置＋世界単位a。キャッシュは保存キー #ell で球と並存（デコードモジュール側も同じ世界へ注入）
		if (e.data.lowMem || e.data.mid) POOL_MAX = 16 << 20;
		initFs(e.data.noOpfs);   // バッチ本体の置き場（OPFS可否の確定は fsReady。ロード側が await して待つ）
		if (e.data.split! > 0) SPLIT_TRIS = e.data.split! * 1000;   // ?msplit=N＝束を高さ順の小片（N 千三角形まで）にして送る
		if (e.data.lite! > 0) LITE_AREA = e.data.lite!;
		if (e.data.cull! > 0) WIND_FIX = true;
		if (e.data.litemove! > 0) LITE_MOVE = e.data.litemove!;   // ?meshlitemove=A＝動いている間だけの軽量 index（並べ替えだけ・GPU メモリは増えない）   // ?meshcull=N＝巻き順を法線に揃える（renderer 側は同じ N で cullMode）   // ?meshlite=A＝面積 A m² 未満の三角形を落とす軽量 index
		if (e.data.farH! > 0) FAR_MIN_H = e.data.farH!;   // 遠景far-DBの高さ閾値（?farh=N・既定200m）
		if (e.data.noBake) bakeOff = true;                     // ?nobake=1＝R2 焼きを引かない（生経路のみ・A/B と切り分け用）
		else if (e.data.bakeUrl) bakeOverride = e.data.bakeUrl;   // ?bake=URL＝置き場差し替え（ローカル焼きの検証・地域の申告より優先）
		memOn = !!e.data.mem;   // ?hud=1（旧mem=1）＝過渡バイトの報告を有効化（既定は完全無音＝計測コストゼロ）
		if (e.data.mid) CACHE_MAX = 0;   // 非力機（内蔵GPU/低コア）＝worker内キャッシュなし＝ロード中の全量保持(keep)も同時に消える（送ったら手放す）。再訪はOPFS
		if (e.data.lowMem) { CACHE_MAX = 0; BATCH_TILES = 8; setDecodeEnv({ tileConcurrency: 4 }); }   // 低メモリ端末＝worker内キャッシュなし（区一式の常駐がタブ落ちの下駄になる。再訪はIDB）＋バッチ8タイル＝デコード過渡・IDBレコード（1書込のcommitバースト）・送信ペイロードの粒度を半減（Kenji指定 2026-07-29「IDB書き込みの粒度を下げる」。draw call 増は LOW_MEM=同時1区で相殺）
		else if (e.data.hi) setDecodeEnv({ tileConcurrency: 16 });   // ハイスペック機（app.js HI_TIER＝12コア+デスクトップ）：太い回線で並行8が先に尽きる分を倍へ。過渡メモリはBATCH_TILES支配＝据置で増えない
		decPorts = e.data.decPorts || [];
		DEC_POOL = Math.min(4, e.data.dec! | 0, decPorts.length);   // ②区内デコード並列プール本数（app.jsが裁定：HI_TIER=2〜3・?dec=N上書き・0=従来直列）＝port の本数が上限
		return;
	}
	if (e.data.type === "exclude") { excludeMap = e.data.map || null; setDecodeEnv({ exclude: excludeMap }); if (decWorkers) for (const h of decWorkers) h.w.postMessage({ exclude: excludeMap }); return; }   // 捨てる地物（public/plateau-exclude.json）＝生経路も焼きと同じ地物を捨てる
	if (e.data.type === "cancel")  { cancelled.add(e.data.base); return; }             // 協調キャンセル（旗を立てるだけ＝各ループが自分で降りる）
	if (e.data.type === "demote")  { lane.set(e.data.base, "slow"); return; }          // 視界外の在庫化＝slow lane（並行1・送信保留）
	if (e.data.type === "promote") { lane.set(e.data.base, "fast"); cancelled.delete(e.data.base); return; }   // 再訪＝キャンセル旗を降ろして即再開（メモリ上のバッチから続行）＋fast 復帰。既に降りた後なら無害（main が改めて読み直す）
	if (e.data.type === "cam")     { latestCam = e.data.center; return; }              // 動的再ソート用の最新カメラ（バッチ境界で反映）
	if (e.data.type === "far")     { sendFar(e.data.base, e.data.ward); return; }      // 遠景far-DB点灯要求（#far無し＝farMiss返信）
	if (e.data.type === "farBake") { farBake(e.data.base, e.data.ward); return; }      // far育成＝完走焼きから#farだけ導出（表示しない）
	if (e.data.type === "purge") { cache.clear(); await fsReady; const n = await idbPurge(); console.log("[mesh] cache purged", n, "records"); return; }
	if (e.data.type === "idbList") {   // データ管理モーダル用：IDBのメタ一覧（全workerが同一DBを見る＝どの1本に聞いてもよい）
		const idb = await idbReady, items = [];
		const keys = idb ? (await idb()) || [] : [];
		for (const k of keys) if (typeof k === "string" && k.endsWith("#meta")) {
			const m = await idb!(k).catch(() => null) as WardMeta | null;
			const b = k.slice(0, -"#meta".length), isEll = b.endsWith(ELL_KEY);
			if (m && isEll === ELL) items.push({ base: isEll ? b.slice(0, -ELL_KEY.length) : b, count: m.count || 0, bytes: m.bytes || 0, ts: m.ts || 0, partial: !!m.partial });   // 現モードの焼きだけ（球/楕円体は別台帳に見せる）
		}
		self.postMessage({ type: "idbList", items });
		return;
	}
	if (e.data.type === "idbDelete") {   // 地区単位の削除：IDBレコード＋OPFSファイル＋この worker のメモリキャッシュ（base ルーティングで必ず持ち主に届く）
		const base = e.data.base;
		cache.delete(base);
		const idb = await idbReady;
		let n = 0;
		if (idb) for (const k of (await idb()) || []) if (typeof k === "string" && k.startsWith(base + "#")) { await idb(k, null); n++; }
		await fsReady;
		if (ofs) { n += await ofs.delBase(base).catch(() => 0); n += await ofs.delBase(base + ELL_KEY).catch(() => 0); }   // 球/楕円体の両焼き（IDB 側は base# 前方一致で既に両方消えている）
		console.log("[mesh] IDB deleted", base, n, "records");
		self.postMessage({ type: "idbDeleted", base, n });
		return;
	}
	const { id, base, tiles, name, wardBbox, camCenter, preload, brid, clip, tilesetUrl, bakeBase, doubleSided, cut } = e.data;
	if (doubleSided) doubleSidedWards.add(name); else doubleSidedWards.delete(name);
	wardCut.set(storeKey(base), cut ?? 0);
	try {
		cancelled.delete(base);   // 新規要求＝キャンセル旗を降ろす（再訪はゼロから正規に読み直す）
		if (!preload) lane.set(base, "fast");   // 新規の表ロードは fast lane から

		let ent = inflight.get(base);
		if (!ent) {
			stallWatch.set(name, { t: performance.now(), stage: "start", extra: "" });
			ent = { p: loadMesh(base, tiles, name, wardBbox, camCenter, !!preload, !!brid, clip, tilesetUrl, bakeBase || null), preload: !!preload };
			inflight.set(base, ent);
			ent.p.finally(() => { inflight.delete(base); stallWatch.delete(name); }).catch(() => {});   // 掃除専用の枝＝拒否はここで握り潰す（本流の reject は下の await が受ける）
		}
		let ok = await ent.p;
		// プレロード進行中に表示要求が合流した場合、合流先は描画へ送っていない＝完了後に改めて（キャッシュ命中＝即）送る。
		if (ok === true && ent.preload && !preload) ok = await loadMesh(base, tiles, name, wardBbox, camCenter, false, !!brid, clip, tilesetUrl, bakeBase || null);
		// bytes＝この区のメッシュ実バイト＝main のGPU常駐バイト予算LRUの物差し。cache 命中時はその実体から、
		// cache を持たない構成（lowMem/mid）は meshBytes の記録から返す（0を返すと main は 200MB の保守見積りに落ちる）。
		self.postMessage({ id, ok, bytes: cache.has(base) ? batchBytes(cache.get(base)!.batches) : (meshBytes.get(base) || 0) });
	} catch (err) {
		self.postMessage({ id, ok: false, error: (err as Error).message });
	} finally {
		memDone(base);   // ?hud=1：この区の過渡（keep/pending）は完了・中断とも手を離れた
	}
};
