// scene worker：タイルの geometry(ops/buildings) を保持し、シーンを組む。
// 結果は render worker へ直結ポートで送る（main を経由しない＝main は geometry を知らない）。
//
// 2モード（renderer が起動時に mode メッセージで通知）：
// - multi_draw（本命）：タイル geometry を GPU プールに常駐させ、merge 要求は「プール内レンジの列(draw list)」
//   を組むだけ＝CPU memcpy もフルシーンの GPU 再アップロードも無い。プール配置（アロケータ）の権限はここ：
//   renderer には grow（成長）/ up（タイルブロック転送）/ dl（draw list）を順に流すだけ（FIFO＝dl が up を追い越さない）。
// - fallback（WEBGL_multi_draw 非対応 or ?nomd=1）：従来どおり mergeTiles で結合した scene を送る。
import { mergeTiles, coveredTiles, seaFbReal, opBuffers, chopDash, bldAnchorBaked } from "../scene.ts";
import { expandTrees } from "../treeshape.ts";   // index直引きはworker循環になる（tileworker側コメント参照）
import { PT_MAX_ROWS } from "../painttable.ts";
import { quantTileLocal, ctlBBox, ctlLLArray } from "../tilelocal.ts";
import type { LineTex, MergedScene, PtOp, TileGeom } from "../scene.ts";
import type { PaintZoom } from "../paintzoom.ts";
import type { RenderModeMessage, SceneDrawBld, SceneDrawLayer, ScenePoolName, ScenePortMessage, SceneRequest, SceneResponse, TileGeomMessage } from "../worker-msg.ts";

/** プール内ブロック（要素数の範囲） */
interface Block { off: number; n: number }
interface Pool { name: ScenePoolName; cap: number; used: number; free: Block[] }
/** li 毎の描画レンジ（fill＝index のレンジ・line＝線分のレンジ） */
type Sub = { li: number; kind: "fill"; idxOff: number; idxN: number; fx?: number[]; pat?: string; pz?: PaintZoom; pt?: number; /** 外接 [西, 南, 東, 北]（タイルの原点からの度）＝地面のタイルの絵へ焼く時に掛からない束を外す */ bb: number[] } | { li: number; kind: "line"; segOff: number; segN: number; cj: number; dash?: number[]; fx?: number[]; pz?: PaintZoom; pt?: number; lt?: LineTex };   // lt＝line-gradient の見本（G-3）   // pt＝表を読む（1＝色・2＝色と線の半幅＝段 2b）
/** GPU 常駐タイルのレコード */
/** q＝頂点がタイルの中の座標（tilelocal.ts）のタイル＝塗りは fillQ（8B）・線は lineQ（24B）・位置の格子は ctl（1 枚＝1 単位）へ（fv・ls は空） */
interface Rec { key: string; fv: Block; fi: Block; ls: Block; bv: Block; q: boolean; /** 建物の頂点がタイルの中の座標（bldQ のプール・20B） */ bq: boolean; ct: Block; subs: Sub[]; rows?: Uint32Array[]; /** 先頭の高い建物の頂点数（BuildingsGeom.tallN・幾何は上げた後に手放す＝ここに写す） */ tallN?: number;
	/** 森の木（1 本 8 B・tree のプール）・針葉樹の本数・m → タイルの中の座標の 2×2 と高さの単位（BuildingsGeom.trees） */ tr: Block; trCon: number; trJ: Float32Array | null }   // rows＝参照する表の通しの行（paint 表の (b) 類・解放で数を減らす）
interface MD { maxDraws: number; pools: Record<ScenePoolName, Pool>; res: Map<string, Rec>; lastRef: Record<string, Set<Rec>>; pendingFree: Rec[] }
type MergeRequest = Extract<SceneRequest, { type: "merge" }>;
type UpMessage = Extract<ScenePortMessage, { type: "up" }>;
/** 計器 b の量の数え（op の typed array を名で引く） */
type OpArrays = Partial<Record<"pos" | "col" | "idx" | "P1" | "P2" | "half" | "off" | "jf" | "dist", ArrayBufferView | null>>;
/** pack の 1 束（fill/line＝li 付き・bld＝li 無し） */
interface Packed { kind: "fill" | "line" | "bld"; li?: number; cj?: number; dash?: number[]; fx?: number[]; pat?: string; pz?: PaintZoom; pt?: number; lt?: LineTex; offsets?: Int32Array<ArrayBuffer>; firsts?: Int32Array<ArrayBuffer>; counts: Int32Array<ArrayBuffer>; origins: Float32Array<ArrayBuffer>; bbs?: Float32Array<ArrayBuffer> }

// geometry は main のタイルキャッシュのバイト予算の鏡：追加＝tile メッセージ／削除＝evict メッセージ（tilemanager の
// onEvict と同期）。独自の上限退避は持たない——mainが ready と思っているタイルをこちらだけ捨てると、
// merge が黙って穴になる（CAP=512 の insertion-order 退避で実際に起きた：「描き残しタイル」の根因）。
// md モードでは鏡＝「geom（未常駐） ∪ md.res（GPU常駐）」：常駐が確定した時点で CPU 側は解放する（ensureUploaded）。
const geom = new Map<string, TileGeom>();   // key → { ops, buildings }
const geomOf = (k: string): TileGeom | null => geom.get(k) || null;
// 直送路（2026-11-04）：tile worker が geometry を tilePort で直に送る（key は知らない＝id 付き）。main は受け入れた id を commit（id→key）、
// 中断済みの id を drop で知らせる。geometry と commit は別の道＝どちらが先に着いてもよいように両方の待合を持つ。
const inbox = new Map<number, TileGeom>();      // 着いたが commit 待ち（普通はすぐ commit が来る）
const awaiting = new Map<number, string>();     // commit 済みだが geometry がまだ（道の追い越し・稀）
const awaitingKey = new Map<string, number>();  // key → その id（evict・同キー再 commit で取り消す）
const dropped = new Set<number>();              // 着く前に捨てると決まった id（着いたら黙って捨てる）
// geometry がまだ道中のタイルを含む merge は、着くまで（最長 DEFER_MS）待たせる＝穴を画面に出さない。slot ごとに最新だけ
const deferred = new Map<string, MergeRequest>();
const DEFER_MS = 1000;
let deferTimer: ReturnType<typeof setTimeout> | null = null;
function place(key: string, g: TileGeom): void {
	geom.set(key, g);   // 削除は main からの evict のみ
	if (md) dropRec(key);   // 同キー再着（evict→再fetch の追い越し等）＝旧ブロックを繰り延べ解放し、次の composition で新規常駐
}
function unawait(key: string): void {
	const id = awaitingKey.get(key); if (id == null) return;
	awaitingKey.delete(key); awaiting.delete(id); dropped.add(id);
}
function onGeom(d: TileGeomMessage): void {
	if (dropped.delete(d.id)) return;
	const g: TileGeom = { ops: d.ops, buildings: d.buildings };
	const key = awaiting.get(d.id);
	if (key == null) { inbox.set(d.id, g); return; }
	awaiting.delete(d.id); if (awaitingKey.get(key) === d.id) awaitingKey.delete(key);
	place(key, g);
	flushDeferred(false);
}
function flushDeferred(force: boolean): void {
	for (const [slot, m] of deferred) if (force || !m.order.some(o => awaitingKey.has(o.key))) { deferred.delete(slot); runMerge(m); }
	if (!deferred.size && deferTimer) { clearTimeout(deferTimer); deferTimer = null; }
}
let renderPort: MessagePort | null = null;    // render worker への直結ポート（MessageChannel の片端）
let bldBase = false;      // renderer が建物の焼いた足元の高さ（基準点の列の x > 1000）を読める（WebGPU）
let mdDash = false;       // renderer が md の破線を読める（S-P1-3・GL2・WebGPU は 2026-10-22 から）。読めない描き手（?nolx=1）＝常駐の前に CPU で刻む
let perfOn = false;       // 計器 b（?perf=1・renderworker の mode 通知に相乗り）
// paint 表の (b) 類（painttable.ts・vt perf plan §5）：描き手が表を読める（GL2 の md）時だけ、op の行（タイルの中）を通しの行に付け替えて色の語に書く。
// 鍵＝層 id＋鍵の名＋組（評価した値でなく入力）。行は全層で 1 枚の表の通し番号（捨てない）。行の値＝tile worker が焼いた色（段 1）：
// 同じ鍵の色は style が同じなら同じ＝新しい行と、色が変わった行（style を組み直した後のタイル）だけを描き手へ送る（古いタイルも今の色）。
// 行が PT_MAX_ROWS を超える op は焼いた色のまま常駐（描く列を pt の切り替わりで分ける）。
// 行は常駐するタイルが参照する数を数え（ptRef）、0 になった行（タイルの解放＝描く列が参照しなくなった後）は鍵を外して使い回す（ptFree）＝
// feature-state の層（段 3・地物ごとの行）を見て回っても表が溢れない。使い回した行は新しい行として描き手へ送る（描き手は上書きする）
let ptOn = false;
const ptRow = new Map<string, number>(), ptCol = new Uint32Array(PT_MAX_ROWS), ptHw = new Float32Array(PT_MAX_ROWS), ptRef = new Uint32Array(PT_MAX_ROWS), ptKey: string[] = [], ptFree: number[] = [];
let ptN = 0;
function ptRelease(rec: Rec): void {
	for (const g of rec.rows ?? []) for (const r of g) if (--ptRef[r] === 0) { ptRow.delete(ptKey[r]); ptFree.push(r); }
	rec.rows = undefined;
}
type PtRowMsg = [number, string, string[], unknown[], number, number?];   // [通しの行, 層 id, 鍵の名, 組, 色の語, 線の半幅（表に置ける線幅の層＝段 2b）]
// op の行 → 通しの行（足りなければ null）。新しい行・色が変わった行は rows（描き手へ）に積む
function ptGlobal(id: string, pt: PtOp, rows: PtRowMsg[]): Uint32Array | null {
	const pre = id + "\u0001" + pt.keys.join("\u0002") + "\u0001", g = new Uint32Array(pt.rows.length), fresh = new Set<number>();
	for (let i = 0; i < pt.rows.length; i++) {
		const k = pre + JSON.stringify(pt.rows[i]);
		let r = ptRow.get(k);
		if (r === undefined) {
			if (!ptFree.length && ptN >= PT_MAX_ROWS) { for (const f of fresh) { ptRow.delete(ptKey[f]); ptFree.push(f); } return null; }   // 溢れた＝この op は焼いた色（足した行は空きへ戻す）
			r = ptFree.length ? ptFree.pop()! : ptN++; fresh.add(r); ptRow.set(k, r); ptKey[r] = k;
		}
		g[i] = r;
	}
	for (let i = 0; i < g.length; i++) {
		const r = g[i], c = pt.cols[i], hw = pt.hw?.[i];
		ptRef[r]++;
		if (fresh.has(r) || ptCol[r] !== c || (hw !== undefined && ptHw[r] !== hw)) { ptCol[r] = c; if (hw !== undefined) ptHw[r] = hw; rows.push(hw !== undefined ? [r, id, pt.keys, pt.rows[i], c, hw] : [r, id, pt.keys, pt.rows[i], c]); }
	}
	return g;
}
let relayCtlN = 0;   // iOS診断：page からの relayCtl 受信数
let failNext = false;

// --- multi_draw モードの状態 ---
// res: key → レコード { fv/fi/ls/bv: {off,n}（プール内ブロック）, subs: [{li,kind,…}]（li毎の描画レンジ）, }
// lastRef: slot → 直近 composition が参照したレコード集合。evict されたタイルのブロックは、表示中の
// draw list がまだ参照し得る間は pendingFree に留め、次の composition 後に解放する
// ＝「表示中シーンの足元を掘る」ゴミ描画を構造的に防ぐ（merge ack 設計と同族の教訓）。
let md: MD | null = null;
const POOL_FLOOR: Record<ScenePoolName, number> = { fillV: 1 << 17, fillI: 1 << 18, line: 1 << 16, bldV: 1 << 15, fillQ: 1 << 17, lineQ: 1 << 16, ctl: 256, bldQ: 1 << 15, tree: 1 << 15 };   // 初期成長の下限（頂点/index/線分/建物頂点）
function createMD(maxDraws: number): MD {
	return {
		maxDraws,
		pools: { fillV: mkPool("fillV"), fillI: mkPool("fillI"), line: mkPool("line"), bldV: mkPool("bldV"), fillQ: mkPool("fillQ"), lineQ: mkPool("lineQ"), ctl: mkPool("ctl"), bldQ: mkPool("bldQ"), tree: mkPool("tree") },
		res: new Map(), lastRef: {}, pendingFree: [],
	};
}
const mkPool = (name: ScenePoolName): Pool => ({ name, cap: 0, used: 0, free: [] });   // 単位は「要素数」（バイトでない。renderer 側が unit→byte/texel を知る）
// first-fit の free-list（offset昇順・解放時に隣接合体）。タイル1枚=プール毎に1ブロックなので断片化は緩やか。
function palloc(p: Pool, n: number): number {
	for (let i = 0; i < p.free.length; i++) {
		const f = p.free[i];
		if (f.n >= n) {
			const off = f.off;
			if (f.n === n) p.free.splice(i, 1); else { f.off += n; f.n -= n; }
			p.used += n;
			return off;
		}
	}
	return -1;
}
function prelease(p: Pool, off: number, n: number): void {
	if (!n) return;
	p.used -= n;
	let i = 0;
	while (i < p.free.length && p.free[i].off < off) i++;
	p.free.splice(i, 0, { off, n });
	if (i + 1 < p.free.length && p.free[i].off + p.free[i].n === p.free[i + 1].off) { p.free[i].n += p.free[i + 1].n; p.free.splice(i + 1, 1); }
	if (i > 0 && p.free[i - 1].off + p.free[i - 1].n === p.free[i].off) { p.free[i - 1].n += p.free[i].n; p.free.splice(i, 1); }
}
// 割当（不足時は×1.5成長）。成長は renderer へ grow を先に流す＝後続の up/dl より必ず先に適用される（FIFO）。
function alloc2(p: Pool, n: number): Block {
	if (!n) return { off: 0, n: 0 };
	let off = palloc(p, n);
	if (off < 0) {
		const newCap = Math.max(Math.ceil(p.cap * 1.5), p.cap + n, POOL_FLOOR[p.name]);
		const add = newCap - p.cap, last = p.free.length ? p.free[p.free.length - 1] : null;
		if (last && last.off + last.n === p.cap) last.n += add; else p.free.push({ off: p.cap, n: add });
		p.cap = newCap;
		renderPort!.postMessage({ type: "grow", pool: p.name, units: newCap } satisfies ScenePortMessage);
		off = palloc(p, n);
	}
	return { off, n };
}
function freeRec(rec: Rec): void {
	const md_ = md!;
	ptRelease(rec);
	prelease(rec.q ? md_.pools.fillQ : md_.pools.fillV, rec.fv.off, rec.fv.n);
	prelease(md_.pools.fillI, rec.fi.off, rec.fi.n);
	prelease(rec.q ? md_.pools.lineQ : md_.pools.line, rec.ls.off, rec.ls.n);
	prelease(md_.pools.ctl, rec.ct.off, rec.ct.n);
	prelease(rec.bq ? md_.pools.bldQ : md_.pools.bldV, rec.bv.off, rec.bv.n);
	prelease(md_.pools.tree, rec.tr.off, rec.tr.n);
}
const recReferenced = (rec: Rec): boolean => Object.values(md!.lastRef).some(s => s.has(rec));
function sweepPendingFree(): void {
	if (md!.pendingFree.length) md!.pendingFree = md!.pendingFree.filter(rec => recReferenced(rec) ? true : (freeRec(rec), false));
}
function dropRec(key: string): void {   // res からの除去（evict / 同キー再着）。参照中なら解放は composition 後へ繰り延べ
	const rec = md!.res.get(key);
	if (!rec) return;
	md!.res.delete(key);
	if (recReferenced(rec)) md!.pendingFree.push(rec); else freeRec(rec);
}

// タイルを GPU プールへ常駐させる（未常駐なら payload を整形して renderer へ）。ここが唯一の「タイル1回きり」の
// CPU 変換：fill は pos+col を 12B interleave・index をプール絶対値へ再ベース、line は RGBA32UI 2texel/線分
// （float は bit をそのまま uint 格納＝RGBA32F の NaN 正規化を回避）、建物は 24B interleave。
// 型付き配列の 32bit 語の見方（同じバッファ・写さない）。byteOffset が 4 の倍数でない時（ふつうは無い＝各 op は自分のバッファ）は写してから
const u32of = (a: Float32Array | Uint8Array): Uint32Array => a.byteOffset % 4 === 0 && a.byteLength % 4 === 0 ? new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2) : new Uint32Array(new Uint8Array(a).buffer);
const snorm16 = (v: number): number => Math.round(Math.max(-1, Math.min(1, v)) * 32767) & 0xffff;   // GLSL unpackSnorm2x16 の対（下位 16bit＝x）
function ensureUploaded(key: string, origin: ArrayLike<number>): Rec | null {
	const md_ = md!;
	let rec = md_.res.get(key);
	if (rec) return rec;
	const g = geom.get(key);
	if (!g || !g.ops) return null;
	if (!mdDash && g.ops.some(op => op.kind === "line" && op.dist)) {   // 刻む（chopDash）は経緯度の差で長さを測る＝タイルの中の座標のタイルは先に経緯度の差へ（?nolx=1 の調べ道だけ）
		if (g.ops.some(op => op.ctl)) g.ops = g.ops.map(op => !op.ctl ? op : op.kind === "fill" ? { ...op, pos: ctlLLArray(op.ctl, op.pos), ctl: undefined } : { ...op, P1: ctlLLArray(op.ctl, op.P1), P2: ctlLLArray(op.ctl, op.P2), ctl: undefined });
		g.ops = g.ops.map(op => op.kind === "line" ? chopDash(op, origin) : op);
	}   // 破線を読めない md（WebGPU）＝刻んだ片で常駐（origin は緯度の尺だけ＝タイル原点で足りる）
	let fv = 0, fi = 0, ls = 0;
	for (const op of g.ops) { if (op.kind === "fill") { fv += op.pos.length >> 1; fi += op.idx.length; } else ls += op.half.length; }
	if (g.buildings?.trees && !bldBase) g.buildings = expandTrees(g.buildings);   // instance で木の型を使い回せない描き手（WebGL）＝三角形にして建物の頂点へ
	const bv = g.buildings ? g.buildings.pos.length / 3 : 0, trees = g.buildings?.ctl ? g.buildings.trees ?? null : null, nt = trees ? trees.w.length >> 1 : 0;
	const opCtl = g.ops.find(op => op.ctl)?.ctl ?? null, q = !!opCtl, bq = !!(bv && g.buildings!.ctl), ctl = opCtl ?? (bq || nt ? g.buildings!.ctl! : null);   // 基図と建物の格子は同じタイルの同じ値（tilepayload.ts）   // タイルの中の座標（tilelocal.ts）＝同じタイルの op は全部（build.ts が全部に添える）
	rec = { key, fv: alloc2(q ? md_.pools.fillQ : md_.pools.fillV, fv), fi: alloc2(md_.pools.fillI, fi), ls: alloc2(q ? md_.pools.lineQ : md_.pools.line, ls), bv: alloc2(bq ? md_.pools.bldQ : md_.pools.bldV, bv), q, bq, ct: alloc2(md_.pools.ctl, ctl ? 1 : 0), tr: alloc2(md_.pools.tree, nt), trCon: trees ? trees.nCon : 0, trJ: trees ? trees.j : null, subs: [], ...(g.buildings?.tallN != null ? { tallN: g.buildings.tallN } : {}) };
	const up: UpMessage = { type: "up", key }, transfer: Transferable[] = [];   // key は診断用（renderer は使わない）
	const rows: PtRowMsg[] = [];   // 新しい表の行・色が変わった行（paint 表の (b) 類）
	const ptOf = (op: { id?: string; pt?: PtOp }): Uint32Array | null => { const gr = ptOn && op.pt && op.id ? ptGlobal(op.id, op.pt, rows) : null; if (gr) (rec!.rows ??= []).push(gr); return gr; };   // 参照する行を数える（解放で減らす）
	if (ctl) { up.ctl = { base: rec.ct.off, arr: new Float32Array(ctl) }; transfer.push(up.ctl.arr.buffer); }
	if (fv && q) {   // 8B＝[タイルの中の座標（u16×2）, RGBA8]
		const ab = new ArrayBuffer(fv * 8), w32 = new Uint32Array(ab);
		const idx = new Uint32Array(fi);
		let vc = 0, ic = 0;
		for (const op of g.ops) {
			if (op.kind !== "fill") continue;
			const n = op.pos.length >> 1, P = op.pos, c32 = u32of(op.col), gr = ptOf(op), rid = op.pt?.rid;
			let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
			for (let i = 0, o = vc * 2; i < n; i++, o += 2) {
				const u = P[i * 2], w = P[i * 2 + 1];
				w32[o] = quantTileLocal(u, w); w32[o + 1] = gr ? gr[rid![i]] : c32[i];
				if (u < bx0) bx0 = u; if (u > bx1) bx1 = u; if (w < by0) by0 = w; if (w > by1) by1 = w;
			}
			const base = rec.fv.off + vc;
			for (let i = 0; i < op.idx.length; i++) idx[ic + i] = op.idx[i] + base;
			rec.subs.push({ li: op.li, kind: "fill", idxOff: rec.fi.off + ic, idxN: op.idx.length, bb: n ? ctlBBox(ctl!, bx0, by0, bx1, by1) : [0, 0, 0, 0], ...(op.fx ? { fx: op.fx } : {}), ...(op.pat ? { pat: op.pat } : {}), ...(op.pz ? { pz: op.pz } : {}), ...(gr ? { pt: 1 } : {}) });
			vc += n; ic += op.idx.length;
		}
		up.fillQ = { base: rec.fv.off, buf: ab };
		up.idx = { base: rec.fi.off, arr: idx };
		transfer.push(ab, idx.buffer);
	} else if (fv) {
		const ab = new ArrayBuffer(fv * 12), w32 = new Uint32Array(ab);   // 12B＝[x, y（float の bit）, RGBA8]＝語ごとに写す（旧＝色をバイトずつ）
		const idx = new Uint32Array(fi);
		let vc = 0, ic = 0;
		for (const op of g.ops) {
			if (op.kind !== "fill") continue;
			const n = op.pos.length >> 1, p32 = u32of(op.pos), c32 = u32of(op.col), gr = ptOf(op), rid = op.pt?.rid;
			let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
			for (let i = 0, o = vc * 3; i < n; i++, o += 3) {
				w32[o] = p32[i * 2]; w32[o + 1] = p32[i * 2 + 1]; w32[o + 2] = gr ? gr[rid![i]] : c32[i];
				const px = op.pos[i * 2], py = op.pos[i * 2 + 1];
				if (px < bx0) bx0 = px; if (px > bx1) bx1 = px; if (py < by0) by0 = py; if (py > by1) by1 = py;
			}   // 表を読む列＝色の語が通しの行
			const base = rec.fv.off + vc;   // index はプール絶対頂点番号へ（WEBGL_multi_draw に baseVertex は無い）
			for (let i = 0; i < op.idx.length; i++) idx[ic + i] = op.idx[i] + base;
			rec.subs.push({ li: op.li, kind: "fill", idxOff: rec.fi.off + ic, idxN: op.idx.length, bb: n ? [bx0, by0, bx1, by1] : [0, 0, 0, 0], ...(op.fx ? { fx: op.fx } : {}), ...(op.pat ? { pat: op.pat } : {}), ...(op.pz ? { pz: op.pz } : {}), ...(gr ? { pt: 1 } : {}) });
			vc += n; ic += op.idx.length;
		}
		up.fill = { base: rec.fv.off, buf: ab };
		up.idx = { base: rec.fi.off, arr: idx };
		transfer.push(ab, idx.buffer);
	}
	if (ls) {
		const SW = q ? 6 : 8, seg = new Uint32Array(ls * SW);   // 線分の語：経緯度の差＝8 語 [p1.xy, p2.xy, 色, 半幅, 6, 7]・タイルの中の座標（q）＝6 語 [p1（u16×2）, p2, 色, 半幅, 6, 7]
		let segH: Float32Array<ArrayBuffer> | null = null;   // 焼いた高さ（hab）を持つ線が 1 本でもあれば、線分と同じ並びで（WebGPU の描き手だけが読む）
		let sc = 0;
		for (const op of g.ops) {
			if (op.kind !== "line") continue;
			const n = op.half.length, a1 = u32of(op.P1), a2 = u32of(op.P2), c32 = u32of(op.col), h32 = u32of(op.half), f32 = op.off ? u32of(op.off) : null, jf = op.jf, d32 = op.dist ? u32of(op.dist) : null;   // float は bit のまま語で写す（旧＝1 値ずつ F1 経由）
			const gr = ptOf(op), rid = op.pt?.rid;   // 通しの行（paint 表の (b) 類）
			if (op.hab && op.hab.length === n * 2) (segH ??= new Float32Array(ls * 2)).set(op.hab, sc * 2);
			for (let i = 0; i < n; i++) {
				let o = (sc + i) * SW;
				if (q) { seg[o] = quantTileLocal(op.P1[i * 2], op.P1[i * 2 + 1]); seg[o + 1] = quantTileLocal(op.P2[i * 2], op.P2[i * 2 + 1]); o -= 2; }   // 以下の語は 2 つ前へ詰める
				else { seg[o] = a1[i * 2]; seg[o + 1] = a1[i * 2 + 1]; seg[o + 2] = a2[i * 2]; seg[o + 3] = a2[i * 2 + 1]; }
				seg[o + 4] = gr ? gr[rid![i]] : c32[i];   // RGBA8（リトルエンディアン＝旧の r | g<<8 | b<<16 | a<<24 と同じ語）・表を読む列は通しの行（paint 表の (b) 類）
				seg[o + 5] = jf ? (h32[i] & ~15 | jf[i]) >>> 0 : h32[i];   // 端と継ぎ（S-P1-1）の旗は半幅の下位 4 bit（相対 2e-6＝見分けられない・シェーダが外す）
				// line-offset（#49）＝空いていた 2 語：[bits(off px), snorm16×2(tS/2, tE/2)]（角の継ぎ・|t|≤2）
				// 破線（S-P1-3）＝語 6 に始点までの線に沿う距離（bits(f32)・z24 の px）＝描く列の dash が読み方を決める（統合ロードマップの 8 語）。
				// 破線でずらす層（ずらしが層で 1 つの値＝paintzoom.ts・build.ts の uOff）は語 6＝距離・語 7＝tS/tE（ずらしの px は描き手の uniform）
				if (d32) seg[o + 6] = d32[i]; else if (f32) seg[o + 6] = f32[i * 3];
				if (f32) seg[o + 7] = (snorm16(op.off![i * 3 + 1] * 0.5) | (snorm16(op.off![i * 3 + 2] * 0.5) << 16)) >>> 0;
			}
			rec.subs.push({ li: op.li, kind: "line", segOff: rec.ls.off + sc, segN: n, cj: op.jf ? op.cj ?? 0 : 0, ...(op.dist ? { dash: op.dash } : {}), ...(op.fx ? { fx: op.fx } : {}), ...(op.pz ? { pz: op.pz } : {}), ...(gr ? { pt: op.pt!.hw ? 2 : 1 } : {}), ...(op.lt ? { lt: op.lt } : {}) });
			sc += n;
		}
		if (q) up.lineQ = { base: rec.ls.off, arr: seg }; else up.line = { base: rec.ls.off, arr: seg };
		transfer.push(seg.buffer);
		if (segH) { up.lineH = segH; transfer.push(segH.buffer); }
	}
	if (bv && bq) {   // 20B＝[タイルの中の座標（u16×2）, 高さ, 陰影, 基準点（u16×2）, 焼いた足元の高さ（0＝無し）]
		const b = g.buildings!, ab = new ArrayBuffer(bv * 20), w32 = new Uint32Array(ab), f32 = new Float32Array(ab), bz = bldBase && b.base && b.base.length === bv ? b.base : null;
		for (let i = 0, o = 0; i < bv; i++, o += 5) {
			w32[o] = quantTileLocal(b.pos[i * 3], b.pos[i * 3 + 1]); f32[o + 1] = b.pos[i * 3 + 2]; f32[o + 2] = b.shade[i];
			w32[o + 3] = quantTileLocal(b.anchor[i * 2], b.anchor[i * 2 + 1]); f32[o + 4] = bz && bz[i] > 1 ? bz[i] : 0;
		}
		up.bldQ = { base: rec.bv.off, buf: ab };
		transfer.push(ab);
	} else if (bv) {
		const b = g.buildings!, arr = new Float32Array(bv * 6), anc = bldBase ? bldAnchorBaked(b) : b.anchor;   // 焼いた足元の高さを読める描き手（WebGPU）には基準点の列で渡す
		for (let i = 0; i < bv; i++) {
			const o = i * 6;
			arr[o] = b.pos[i * 3]; arr[o + 1] = b.pos[i * 3 + 1]; arr[o + 2] = b.pos[i * 3 + 2];
			arr[o + 3] = b.shade[i];
			arr[o + 4] = anc[i * 2]; arr[o + 5] = anc[i * 2 + 1];
		}
		up.bld = { base: rec.bv.off, arr };
		transfer.push(arr.buffer);
	}
	if (nt) { const w = trees!.w.slice(); up.tree = { base: rec.tr.off, buf: w.buffer }; transfer.push(w.buffer); }   // 1 本 8 B＝[タイルの中の座標, 高さ・向き・種類・色・足元]（trees.ts）
	if (rows.length) up.rows = rows;   // 同じ荷＝表の行は塊より先に描き手へ（FIFO）
	if (transfer.length) renderPort!.postMessage(up satisfies ScenePortMessage, transfer);
	md_.res.set(key, rec);
	// GPU常駐が確定したらCPU側の元geometryは捨てる＝mainのタイル予算(24-96MB)を CPU と GPU で二重に
	// 持たない（スマホは GPU も同じ RAM＝実質倍増でタブ落ちする。建物メッシュの百MB級が乗ると顕在化）。
	// プール成長は GPU 内コピー・再結合は res のレンジだけで済む＝CPU コピーの用途はもう無い。
	// context lost は main が自動リロード＝ゼロから再取得（従来と同じ）。
	geom.delete(key);
	return rec;
}

// composition：order のタイル群から li 毎の multi_draw 引数列（counts/offsets|firsts/origins）を組む。
// 頂点はタイル原点相対のまま常駐＝再ベースは origins（タイル原点−シーン原点）を頂点シェーダが
// gl_DrawID で引いて足す。mergeTiles と同じ「order順・li昇順」＝painter順は厳密に一致する。
function composeMD(m: MergeRequest): { origin: number[]; layers: SceneDrawLayer[]; bld: SceneDrawBld[] | null; refs: Set<Rec> } {
	const origin = m.origin || (m.order.length ? m.order[0].origin : [0, 0]);
	const hidden = m.hidden ? new Set(m.hidden) : null;
	const lineOff = coveredTiles(m.order);   // 下敷きタイル（blanket/祖先fallback）＝線を伏せる（mergeTiles と同じゲート）
	const byLi = new Map<number, { kind: "fill" | "line"; q: boolean; items: number[][]; cj?: number; dash?: number[]; fx?: number[]; pat?: string; pz?: PaintZoom; lt?: LineTex }>(), bldItems: number[][] = [], bldItemsQ: number[][] = [], treeItems: Rec[] = [], treeOrg: number[][] = [], refs = new Set<Rec>();
	for (const o of m.order) {
		const rec = ensureUploaded(o.key, o.origin);
		if (!rec) continue;
		refs.add(rec);
		const noLine = lineOff.has(o.key);
		const ox = o.origin[0] - origin[0], oy = o.origin[1] - origin[1];
		if (o.bld !== "only") for (const s of rec.subs) {   // "only"＝建物だけの親（keepFine の子孫代打・tilemanager）＝線・塗りは子孫が持つ
			if (hidden && hidden.has(seaFbReal(s.li) ?? s.li)) continue;   // フォールバック水域は実liでチップ消灯判定
			if (o.skip?.includes(s.li)) continue;   // このタイルでは描かない層（mergeTiles と同じ）
			if (s.kind === "line" && noLine) continue;
			const bk = s.li * 2 + (rec.q ? 1 : 0);   // タイルの中の座標のタイル（q）は別の束（頂点の形が違う＝描くパイプラインが違う）・同じ層の中で q でない束の後
			let e = byLi.get(bk); if (!e) byLi.set(bk, e = { kind: s.kind, q: rec.q, items: [] });
			if (s.kind === "line" && s.cj) e.cj ??= s.cj;   // 端と継ぎ（S-P1-1）＝層の種類（最初に持つタイルの値・mergeTiles と同じ）
			if (s.kind === "line" && s.dash) e.dash ??= s.dash;   // 破線（S-P1-3）の模様（同上）
			if (s.fx) e.fx ??= s.fx;   // 層の画面効果（S-P1-4/5・同上）
			if (s.pz) e.pz ??= s.pz;   // ズーム連続の式（V-Ph3＝S-P1-2・同上）
			if (s.kind === "fill" && s.pat) e.pat ??= s.pat;   // fill-pattern の名前（同上）
			if (s.kind === "line" && s.lt) e.lt ??= s.lt;   // line-gradient の見本（G-3・同上）
			e.items.push(s.kind === "fill" ? [s.idxOff * 4, s.idxN, ox, oy, s.pt ?? 0, ox + s.bb[0], oy + s.bb[1], ox + s.bb[2], oy + s.bb[3], rec.ct.off] : [s.segOff * 6, s.segN * 6, ox, oy, s.pt ?? 0, 0, 0, 0, 0, rec.ct.off]);   // 10 番目＝位置の格子の番号（q の束だけが読む）   // fill=byteオフセット / line=先頭頂点番号(6頂点/線分)・5 つ目＝表を読む（paint 表の (b) 類・1＝色・2＝色と線の半幅）
		}
		const bn = o.tall ? rec.tallN ?? rec.bv.n : rec.bv.n;   // tall＝並べ替えてある先頭の高い建物だけ（buildings.ts tallFirst）
		if (bn && o.bld !== "no") (rec.bq ? bldItemsQ : bldItems).push([rec.bv.off, bn, ox, oy, 0, 0, 0, 0, 0, rec.ct.off]);   // 10 番目＝位置の格子の番号（bq の束だけが読む）
		if (rec.tr.n && rec.trJ && o.bld !== "no" && !o.tall) { treeItems.push(rec); treeOrg.push([ox, oy]); }   // 木は低い＝奥の「高い建物だけ」のタイルでは描かない
	}
	const pack = (items: number[][], kind: Packed["kind"], li?: number, cj?: number, dash?: number[], fx?: number[], pat?: string, pz?: PaintZoom, lt?: LineTex, q = false): Packed[] => {
		const out: Packed[] = [];
		for (let c = 0, n = 0; c < items.length; c += n) {   // u_tileOff[] の配列長でチャンク分割・表を読む／読まないの切り替わりでも分ける（順は変えない）
			n = 1;
			while (n < md!.maxDraws && c + n < items.length && items[c + n][4] === items[c][4]) n++;
			const pt = items[c][4];
			const OS = q ? 3 : 2;   // origins の 1 draw の値の数：q＝[ox, oy, 位置の格子の番号]
			const counts = new Int32Array(n), offs = new Int32Array(n), origins = new Float32Array(n * OS), bbs = kind === "fill" ? new Float32Array(n * 4) : null;   // bbs＝塗りの束の外接（シーンの原点からの度）
			for (let j = 0; j < n; j++) { const it = items[c + j]; offs[j] = it[0]; counts[j] = it[1]; origins[j * OS] = it[2]; origins[j * OS + 1] = it[3]; if (q) origins[j * OS + 2] = it[9]; if (bbs) { bbs[j * 4] = it[5]; bbs[j * 4 + 1] = it[6]; bbs[j * 4 + 2] = it[7]; bbs[j * 4 + 3] = it[8]; } }
			out.push(kind === "line" ? { kind, li, firsts: offs, counts, origins, ...(cj ? { cj } : {}), ...(dash ? { dash } : {}), ...(fx ? { fx } : {}), ...(pz ? { pz } : {}), ...(pt ? { pt } : {}), ...(lt ? { lt } : {}) } : { kind, li, offsets: offs, counts, origins, ...(bbs ? { bbs } : {}), ...(fx ? { fx } : {}), ...(pat ? { pat } : {}), ...(pz ? { pz } : {}), ...(pt ? { pt } : {}) });
		}
		return out;
	};
	const layers: SceneDrawLayer[] = [];
	for (const bk of [...byLi.keys()].sort((a, b) => a - b)) { const e = byLi.get(bk)!; layers.push(...(pack(e.items, e.kind, bk >> 1, e.cj, e.dash, e.fx, e.pat, e.pz, e.lt, e.q).map(x => e.q ? { ...x, q: 1 } : x)) as SceneDrawLayer[]); }   // 鍵＝li×2＋q
	const bldAll = [...(bldItems.length ? pack(bldItems, "bld").map(({ firsts, offsets, counts, origins }) => ({ firsts: (firsts || offsets)!, counts, origins })) : []),
		...(bldItemsQ.length ? pack(bldItemsQ, "bld", undefined, undefined, undefined, undefined, undefined, undefined, undefined, true).map(({ firsts, offsets, counts, origins }) => ({ firsts: (firsts || offsets)!, counts, origins, q: 1 as const })) : [])];   // q＝頂点がタイルの中の座標（origins は 3 値）
	for (let c = 0; c < treeItems.length; c += md!.maxDraws) {   // 森の木＝タイルごとに型を instance で 2 回（針葉樹・広葉樹）。origins は 8 値/タイル＝[ox, oy, 位置の格子の番号, m → タイルの中の座標の 2×2, m → 高さの単位]
		const n = Math.min(md!.maxDraws, treeItems.length - c), firsts = new Int32Array(n), counts = new Int32Array(n), nCon = new Int32Array(n), origins = new Float32Array(n * 8);
		for (let j = 0; j < n; j++) { const r = treeItems[c + j], J = r.trJ!; firsts[j] = r.tr.off; counts[j] = r.tr.n; nCon[j] = r.trCon; origins.set([treeOrg[c + j][0], treeOrg[c + j][1], r.ct.off, J[0], J[1], J[2], J[3], J[4]], j * 8); }
		bldAll.push({ firsts, counts, origins, q: 1, t: 1, nCon });
	}
	const bld = bldAll.length ? bldAll : null;
	return { origin, layers, bld, refs };
}
function collectDlBuffers(dl: { layers: SceneDrawLayer[]; bld: SceneDrawBld[] | null }): ArrayBuffer[] {
	const bufs: ArrayBuffer[] = [];
	for (const L of dl.layers) { bufs.push(L.counts.buffer, (L.offsets || L.firsts)!.buffer, L.origins.buffer); if (L.bbs) bufs.push(L.bbs.buffer); }
	if (dl.bld) for (const e of dl.bld) { bufs.push(e.counts.buffer, e.firsts.buffer, e.origins.buffer); if (e.nCon) bufs.push(e.nCon.buffer); }
	return bufs;
}

self.onmessage = (e: MessageEvent<SceneRequest>) => {
	const m = e.data;
	if (m.type === "relayCtl") {   // iOS轍の中継：page→ここ→renderPort→render worker（WebGPU worker はページ受信が死ぬ）
		relayCtlN++;
		self.postMessage({ type: "relayCtlN", n: relayCtlN } satisfies SceneResponse);   // hop1 生死の自己申告（診断）
		const msg = m.msg as { port?: MessagePort } | null | undefined;   // 中継の荷（port があれば転送）
		const tr = msg && msg.port ? [msg.port] : [];
		if (renderPort) renderPort.postMessage({ type: "relayCtl", msg: m.msg } satisfies ScenePortMessage, tr);
		return;
	}
	if (m.type === "connect") {   // main が繋ぐ render worker への直結。逆方向は renderer の能力表明（mode）
		renderPort = m.port;
		renderPort.onmessage = (ev: MessageEvent<RenderModeMessage>) => {
			const d = ev.data;
			if (d.type === "mode") {
				perfOn = !!d.perf;   // 計器 b（perf plan §1）＝merge の時間と量を console へ（renderworker の ?perf=1 に相乗り）
				md = d.md ? createMD(d.maxDraws || 128) : null; mdDash = !!d.mdDash; bldBase = !!d.bldBase; ptOn = !!(d.md && d.pt); ptRow.clear(); ptN = 0; ptRef.fill(0); ptFree.length = 0; ptKey.length = 0;   // 描き手が新しい＝表も新しい
				console.log(`[scene] multi_draw ${md ? `enabled (tiles resident on GPU, max ${md.maxDraws} draw/call)` : "none (CPU merge fallback)"}`);
			}
		};
		return;
	}
	if (m.type === "tile") { unawait(m.key); place(m.key, { ops: m.ops, buildings: m.buildings }); return; }   // 旧経路（main 経由・vtdraw 等）
	if (m.type === "tilePort") { m.port.onmessage = (ev: MessageEvent<TileGeomMessage>) => { if (ev.data?.type === "geom") onGeom(ev.data); }; return; }
	if (m.type === "commit") {
		const g = inbox.get(m.id);
		unawait(m.key);   // 同キーの古い待ちは捨てる（新しい方が勝つ）
		if (g) { inbox.delete(m.id); place(m.key, g); }
		else { awaiting.set(m.id, m.key); awaitingKey.set(m.key, m.id); }
		return;
	}
	if (m.type === "drop") { if (!inbox.delete(m.id)) dropped.add(m.id); return; }
	if (m.type === "evict") {
		for (const k of m.keys) { geom.delete(k); unawait(k); if (md) dropRec(k); }
		if (deferred.size) flushDeferred(false);
		return;
	}
	if (m.type === "debugFailNext") { failNext = true; return; }   // テスト用：次の merge を故意に失敗させる（自己修復の実地検証）
	if (m.type === "stats") {   // 観測用：プール占有と常駐タイル数（main から postMessage で叩く）
		// バイト換算＝renderer 側の unit→byte（fillV×12/fillI×4/bldV×24/line=2texel×16B=32B）。cap=高水位（縮まない）。
		const U2B: Record<string, number> = { fillV: 12, fillI: 4, bldV: 24, line: 32 };
		const ps = md ? Object.fromEntries(Object.values(md.pools).map(p => [p.name, { capMB: (p.cap * (U2B[p.name] || 1) / 1048576).toFixed(1), usedMB: (p.used * (U2B[p.name] || 1) / 1048576).toFixed(1), frag: p.free.length }])) : null;
		console.log(`[scene] geom ${geom.size} tiles / md ${md ? `resident ${md.res.size} pending ${md.pendingFree.length}` : "off"} ${ps ? JSON.stringify(ps) : ""}`);
		return;
	}
	if (m.type === "merge") {
		if (m.order.some(o => awaitingKey.has(o.key))) {   // geometry が道中＝着くまで待たせる（slot の古い待ちは新しい要求が上書き）
			deferred.set(m.slot, m);
			if (!deferTimer) deferTimer = setTimeout(() => { deferTimer = null; flushDeferred(true); }, DEFER_MS);
			return;
		}
		deferred.delete(m.slot);   // 同 slot の古い待ちは不要（新しい要求が最新）
		runMerge(m);
	}
};

function runMerge(m: MergeRequest): void {
	{
		// 失敗したら ack を返さない＝main が readySig を確定せず、タイムアウト後に同じ要求を出し直す（自己修復）。
		// 投げっぱなし＋楽観 sig 確定だと、一度の失敗（結合バッファ確保失敗等）が「静止中は永遠に欠けたタイル」になる。
		try {
			if (failNext) { failNext = false; throw new Error("debug-fail"); }
			// 診断：main が ready と言うタイルの geometry が無い＝そのタイルは黙って穴になる（evict同期後は出ないはず）。
			// md モードでは常駐後に CPU 側を解放している＝「geom または res に居る」が正常。
			const missing = m.order.filter(o => !geom.has(o.key) && !(md && md.res.has(o.key)));
			if (missing.length) console.warn("[scene] merge", `${m.slot}: geometry missing ${missing.length}/${m.order.length} e.g.:`, missing.slice(0, 6).map(o => o.key).join(" "), `(held ${geom.size})`);
			if (md) {
				// multi_draw：draw list を組むだけ（新規タイルのみ up が先行）。up/dl は同一ポートの FIFO＝追い越しなし。
				// ack はここで返さない：dl はアップロード渋滞の数フレーム後に適用され得るので、「ackされた＝画面に
				// 載っている」前提の main の状態機械（mainFresh/skipMain/mainSceneZoom）が先走ると古いズームの線が
				// 混ざる。sig を dl に載せ、renderer が適用した瞬間に render worker が main へ dlApplied を返す。
				const dl = composeMD(m);
				if (renderPort) renderPort.postMessage({ type: "dl", slot: m.slot, sig: m.sig, origin: dl.origin, layers: dl.layers, bld: dl.bld } satisfies ScenePortMessage, collectDlBuffers(dl));
				md.lastRef[m.slot] = dl.refs;
				sweepPendingFree();   // 旧 composition だけが参照していた evict 済みブロックをここで実解放
			} else {
				const pT0 = perfOn ? performance.now() : 0;
				const scene = mergeTiles(m.order, geomOf, { origin: m.origin, hidden: m.hidden ? new Set(m.hidden) : null });
				if (pT0) {   // 計器 b：結合の CPU 時間（scene worker＝見えないが到着を遅らせる）と結果の量
					let b = 0; for (const L of scene.layers) for (const k of ["pos", "col", "idx", "P1", "P2", "half", "off", "jf", "dist"] as const) if ((L as OpArrays)[k]) b += (L as OpArrays)[k]!.byteLength;
					if (scene.buildings) b += scene.buildings.pos.byteLength + scene.buildings.shade.byteLength + scene.buildings.anchor.byteLength;
					console.log(`[scene] merge ${m.slot} ${(performance.now() - pT0).toFixed(1)}ms tiles=${m.order.length} layers=${scene.layers.length} ${(b / 1024) | 0}KB`);
				}
				// merge は同期＝結果は要求順に届く＝最後が最新（latest-wins は不要）。transfer で無コピー。
				if (renderPort) renderPort.postMessage({ type: "scene", slot: m.slot, scene } satisfies ScenePortMessage, collectSceneBuffers(scene));
				self.postMessage({ type: "merged", slot: m.slot, sig: m.sig } satisfies SceneResponse);   // ack＝main が sig を確定（fallback＝適用は次フレーム）
			}
		} catch (err) {
			console.error("[scene] merge", `${m.slot} failed (no ack -> main will re-request):`, err && ((err as Error).message || err));
		}
	}
}

const collectSceneBuffers = (scene: MergedScene): ArrayBuffer[] => opBuffers(scene.layers, scene.buildings) as ArrayBuffer[];
