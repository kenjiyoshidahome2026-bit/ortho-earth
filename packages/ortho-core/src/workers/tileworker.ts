// タイル worker：fetch→decode→tessellation（earcut/capsule/建物）を worker 内で実行し、
// 結果の typed array を transfer でメインへ返す。メインは GL アップロード＋カメラだけになる。
// abort: 高速パンで視野から外れたタイルは fetch ごと中断（帯域とデコードCPUを空ける）。
// index.ts（全部入り）でなく実装ファイル直参照：index は pipeline（worker生成）を含むため、
// worker から index を引くと vite が「循環worker」と誤認してビルドが落ちる
import { setGlobalState } from "../expr.ts";   // style.globalState（main の setGlobalStateProperty）＝基図の filter/layout の global-state
import { fetchMVT, neededSourceLayers } from "../decode.ts";
// PMTiles の読み口は pmtiles:// の源が来た時だけ読む（動的 import＝GSI 等の XYZ だけの起動では worker に乗せない・2026-09-22）
const pmSrc = () => import("../pmtiles-src.ts");
import { buildTilePayload, opBuffers } from "../tilepayload.ts";   // 組み立て（drawlist・水域・ラベル・建物）は main の既定経路と共通
import { tileOutsideCoverage } from "../tile.ts";
import { decodeCostOf } from "../tileformat.ts";
import { rangeCacheFlag, rangeMergeFlag } from "../rangecache-flag.ts";
import { setEllipsoid } from "../camera.ts";
import { awaitHpxIndex, seedHpxIndex } from "../hpx-index-seed.ts";
import type { Style } from "../build.ts";
import type { TileData } from "../decode.ts";
import type { TileGeomMessage, TileRequest, TileResponse } from "../worker-msg.ts";

let style: Style | null = null, need: Set<string> | null = null, coverage: number[] | null = null, encoding = "mvt", drape = true, noLabels = false, bldMinZ = 14, lineSub = 0, lineSimp = 0, lineSimpMaxZ = 99;   // need＝styleが参照する source-layer 集合（未参照層は decode 省略）。coverage＝配信圏 bbox。encoding＝タイルの形式（mvt｜mlt・#88）。drape＝線の細分（地形の有無・§3.2）
let geomPort: MessagePort | null = null;   // scene worker への直送口（init で main から）＝geometry を main に通さない（Android の main 停止＝大きな荷の受け取り・2026-11-04）
let hpx: Promise<import("../hpxbuild.ts").HpxTileBuilder> | null = null, demClient: MessagePort | null = null;   // demClient＝線・建物の高さを頼む口（hpxDemClient）   // EqualTiles の組み役（hpxInit で）
let groundBudget = 0, groundReady: Promise<void> | null = null;   // 標高の口の控えの予算と支度（予算を決めた）＝基図の組み役もこれを待ってから読み口を作る（同じ読み口・同じ控え）
let demPeers: { me: number; ports: (MessagePort | null)[] } | null = null;   // 標高の復号済みを貸し借りする仲間（demPeers）＝読み口を作る前に渡す
const groundSetup = (): Promise<void> => groundReady ??= groundBudget || demPeers ? import("../hpxground-serve.ts").then(h => { if (groundBudget) h.setSharedHpxDemBudget(groundBudget); if (demPeers) h.setHpxDemPeers(demPeers.me, demPeers.ports); }, () => {}) : Promise.resolve();
const aborts = new Map<number, AbortController>();   // id → AbortController（in-flight のみ保持）

self.onmessage = async (e: MessageEvent<TileRequest>) => {
	const m = e.data;
	if (m.type === "init" || m.type === "setStyle") setGlobalState(m.style?.globalState as Record<string, unknown> | null | undefined);
	if (m.type === "init") { style = m.style; need = neededSourceLayers(style); coverage = m.coverage || null; encoding = m.encoding || "mvt"; drape = m.drape !== false; noLabels = !!m.noLabels; rangeCacheFlag.on = m.rangeCache !== false; rangeMergeFlag.on = m.rangeMerge === true; geomPort = m.scenePort || null; if (m.bldMinZ != null) bldMinZ = m.bldMinZ; lineSub = m.lineSub || 0; lineSimp = m.lineSimp || 0; if (m.lineSimpMaxZ != null) lineSimpMaxZ = m.lineSimpMaxZ; setEllipsoid(!!m.ell); return; }   // ell＝buildings の世界単位（m→単位）を a 基準へ
	if (m.type === "setStyle") { style = m.style; need = neededSourceLayers(style); if (m.encoding) encoding = m.encoding; if (m.drape != null) drape = m.drape; if (m.lineSimpMaxZ != null) lineSimpMaxZ = m.lineSimpMaxZ; return; }   // 配色テーマ生き替え＝色を焼き直す新style。以降のビルドは新styleで（coverage は据置）。setStyle で基図の置き場が替わる時は形式も一緒に来る。drape＝地形の有無が替わる時（setTerrain）
	if (m.type === "groundPort") {   // 標高の頼みの口（共通の worker・2026-12-10）：控えの予算を先に決めてから、口に答え始める（届いた頼みは port に溜まっている）
		const port = m.port;
		if (m.cacheBytes) groundBudget = m.cacheBytes;
		// 標高の読み口は最初の頼みが来てから読む（EqualTiles の標高を使わない頁の worker に乗せない）。来た頼みは控えて、読み終えたら順に渡す
		const early: MessageEvent[] = [];
		port.onmessage = (ev: MessageEvent) => {
			early.push(ev);
			if (early.length > 1) return;
			void groundSetup().then(() => import("../hpxground-serve.ts")).then(g => { g.serveHpxGroundPort(port); for (const e of early.splice(0)) port.onmessage?.(e); });
		};
		return;
	}
	if (m.type === "demPeers") { demPeers = { me: m.me, ports: m.ports }; return; }
	if (m.type === "hpxDemClient") { demClient = m.port; return; }
	if (m.type === "abort") { const a = aborts.get(m.id); if (a) a.abort(); return; }
	if (m.type === "hpxIndexSeed") { seedHpxIndex(m.base, m.json); return; }   // main が読んだ目録（下の hpxInit で告げた置き場）
	if (m.type === "hpxInit") { for (const b of m.seedIndex ?? []) awaitHpxIndex(b); hpx = groundSetup().then(() => import("../hpxbuild.ts")).then(h => h.createHpxBuilder(m, demClient)); hpx.catch(() => {}); return; }   // EqualTiles の組み役（読み口ごと動的 import＝使う頁だけが読む）
	if (m.type === "hpxIndex") { hpx?.then(b => b.seed?.(m.index, m.which), () => {}); return; }   // main が読んだ目録（hpx の仕事より先に着く＝先に then が走る）
	if (m.type === "hpx") {   // EqualTiles の 1 枚：取る→解く→組む。幾何は scene worker へ直送・main には原点と注記だけ
		const ac = new AbortController(); aborts.set(m.id, ac);
		const lag = m.ta != null ? Math.max(0, performance.timeOrigin + performance.now() - m.ta) : undefined;   // 受け取るまでの待ち＝この worker の手が塞がっていた分
		try {
			if (!hpx) throw new Error("hpx: not initialised");
			const p = await (await hpx)(m.order, m.npix, m.kind, m.s, ac.signal, !!m.flat);
			if (ac.signal.aborted) throw new Error("aborted");
			if (!p) { self.postMessage({ id: m.id, ok: true, empty: true, origin: [0, 0], labels: [], z: m.order + 3, bytes: 0 } satisfies TileResponse); return; }
			const hasB = !!p.buildings, buildings = m.buildings && m.kind !== "u" ? p.buildings : null;
			if (geomPort) {
				geomPort.postMessage({ type: "geom", id: m.id, ops: p.dl.ops, buildings } satisfies TileGeomMessage, opBuffers(p.dl.ops, buildings) as ArrayBuffer[]);
				self.postMessage({ id: m.id, ok: true, origin: p.origin, labels: noLabels ? [] : p.labels, z: p.z, bytes: p.bytes, hasB, direct: true, ...(p.t || lag != null ? { t: { ...(p.t ?? { fetch: 0, build: 0 }), ...(lag != null ? { lag } : {}) } } : {}), ...(p.partial ? { partial: true } : {}) } satisfies TileResponse);
			} else self.postMessage({ id: m.id, ok: true, origin: p.origin, dl: p.dl, labels: noLabels ? [] : p.labels, buildings, z: p.z, bytes: p.bytes, hasB, ...(p.partial ? { partial: true } : {}) } satisfies TileResponse, opBuffers(p.dl.ops, buildings) as ArrayBuffer[]);
		} catch (err) {
			self.postMessage({ id: m.id, ok: false, error: String(err && (err as Error).message || err) } satisfies TileResponse);
		} finally { aborts.delete(m.id); }
		return;
	}
	const { id, url, z, x, y, init } = m, body = m.bytes;   // init＝{headers,credentials}・body＝addProtocol が main で取った本体（#37）⚠名前 bytes は下の try で転送量の let に使う（TDZ）
	const ac = new AbortController();
	aborts.set(id, ac);
	try {
		// 配信圏外（日本域外の外洋・国外）は fetch を省いて空タイル扱い＝提供側の 404 への無駄打ちを断つ。
		// 描画は 404 と同一（fetchMVT が 404 で返すのと同じ {__empty:true}）＝下の buildEmptySeaOps が全面水域を敷く。
		const t0 = performance.now();   // 計器 e（vt perf plan §2）＝取得＋復号と組み立ての時間を荷に添える（main が要求→応答の往復から待ちを引く）
		const layers: TileData = body ? await fetchMVT(url, ac.signal, need, null, body, encoding)
			: url.startsWith("pmtiles://") ? await (await pmSrc()).fetchPMTiles(url, z, x, y, ac.signal, need)   // 全球ソース（PMTiles）＝配信圏(coverage)の外でも正当。形式はアーカイブのヘッダ（tileType）が決める
			: tileOutsideCoverage(x, y, z, coverage) ? { __empty: true } : await fetchMVT(url, ac.signal, need, init, null, encoding);
		const t1 = performance.now();
		const { origin, dl, labels, buildings, bytes } = buildTilePayload(layers, { z, x, y }, style!, { drape, bldMinZ, lineSub, lineSimp: z <= lineSimpMaxZ ? lineSimp : 0 });   // bytes＝scene worker が保持する geometry の実バイト
		const dc = decodeCostOf(layers);
		const t = { fetch: t1 - t0, build: performance.now() - t1, decode: dc?.ms ?? 0, kb: dc ? dc.bytes / 1024 : 0 };
		const lab = noLabels ? [] : labels;
		if (geomPort) {   // 直送：geometry は scene worker へ、main にはメタ＋ラベルだけ（main が id→key を commit する）。geom を先に出す＝普通は commit より先に着く
			geomPort.postMessage({ type: "geom", id, ops: dl.ops, buildings } satisfies TileGeomMessage, opBuffers(dl.ops, buildings) as ArrayBuffer[]);
			self.postMessage({ id, ok: true, origin, labels: lab, z, bytes, t, direct: true } satisfies TileResponse);
		} else self.postMessage({ id, ok: true, origin, dl, labels: lab, buildings, z, bytes, t } satisfies TileResponse, opBuffers(dl.ops, buildings) as ArrayBuffer[]);   // 旧経路（main 経由）。transfer＝境界跨ぎのコピーを避ける
	} catch (err) {
		self.postMessage({ id, ok: false, error: String(err && (err as Error).message || err) } satisfies TileResponse);
	} finally {
		aborts.delete(id);
	}
};
