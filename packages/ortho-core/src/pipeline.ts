// データパイプライン境界：tile worker プール（fetch→decode→tessellation）＋ scene worker（geometry 保持＋merge）。
// main は geometry を一切持たず、結合済みバッファを GL に上げるだけ。重い処理も geometry も worker の向こう側。
// 入口＝style / tileUrl / requestDraw / scenePort(render worker直結)。出口＝tiles(LOD管理) と requestMerge。
// geometry は main を通らず scene worker → render worker へ直行（main は geometry を知らない）。
import { createTileManager } from "./tilemanager.ts";
import { spawnWorker, setWorkerFactory } from "./workerFactory.ts";
import { builtinWorker } from "./builtinWorkers.ts";
import { opBuffers } from "./scene.ts";
import type { DrawOp, BuildingsGeom } from "./scene.ts";
import type { HpxBuildInit, HpxBuildKind } from "./hpxbuild.ts";
import type { Label } from "./labels.ts";
/** hpxBuild の答え（幾何は scene worker にある） */
export interface HpxBuilt { origin: number[]; labels: Label[]; bytes: number; hasB: boolean; partial?: boolean }
import { createTileQueue } from "./tilequeue.ts";
import type { Style } from "./build.ts";
import type { RequestFn } from "./query.ts";
import type { WorkerFactory } from "./workerFactory.ts";
import type { BuildHint, BuildTileFn, LodFloor, OrderItem, TileManager, TileResult } from "./tilemanager.ts";
import type { TileXYZ } from "./tile.ts";
import type { SceneRequest, SceneResponse, TileRequest, TileResponse } from "./worker-msg.ts";

// request(url, "Tile")＝取得の前の手入れ（#37）→ { url, headers?, credentials?, load?: () => Promise<ArrayBuffer> }｜null。load＝addProtocol の読み口（main で取って本体を worker へ）
// encoding＝基図タイルの形式（"mvt"｜"mlt"・文字列か () => 文字列＝setStyle で基図の置き場と一緒に替わる・既定 mvt・#88）。tile worker へ init／setStyle で運ぶ
// tileQueue＝優先付き共有キュー（vt perf plan §3.1・既定 on）：false＝旧の round-robin 即 post（`?tileq=0` の A/B）。perSlot＝worker 1 本の同時実行（fetch の待ちを重ねる・既定 3）
export interface PipelineOptions {
	style: Style; tileUrl: (z: number, x: number, y: number) => string; requestDraw: () => void; scenePort: MessagePort; onMerged?: ((slot: unknown, sig: unknown) => void) | null; onTile?: ((ok: boolean) => void) | null;
	lodFloor?: LodFloor | null; memBudgetMB?: number | null; coverage?: number[] | null; ell?: unknown; minZ?: number; workerFactory?: WorkerFactory | null; request?: RequestFn | null; encoding?: string | (() => string);
	tileQueue?: boolean; perSlot?: number;
	/** 建物（基図の押し出し）を立ち上げ始めるタイルの z（既定 14）。非力な GPU は上げる＝斜めの遠景（低い z のタイル）の建物は平らなまま */
	bldMinZ?: number;
	/** 地形にドレープする（線を細分する）か。関数＝init／setStyle のたびに読む（terrain の有無が替わる地図）。false＝細分なし（§3.2・`?linesub=1` で従来どおり細分） */
	drape?: boolean | (() => boolean);
	/** 線の細分をタイルの辺の 1/N より細かくしない（0＝700m 固定・既定） */
	lineSub?: number;
	/** 線の間引きの許容（タイル単位・extent 4096 換算・0＝間引かない・既定） */
	lineSimp?: number;
	/** 間引くタイルの z の上限（既定 99＝全部）。関数＝init／setStyle のたびに読む（基図の最細段が後から分かる PMTiles）。最細段のタイルは引き伸ばして使うので間引かない */
	lineSimpMaxZ?: number | (() => number);
}
export interface Pipeline {
	relayCtl: (msg: unknown, transfer?: Transferable[] | null) => void;
	tiles: TileManager;
	requestMerge: ((slot: unknown, order: readonly OrderItem[], origin: unknown, hidden: Set<number> | null | undefined, sig: unknown) => void) & { debugFail: () => void; stats: () => void };
	/** 外で組んだタイルの幾何を scene worker に預ける／手放させる（配列は transfer＝渡した後は使えない） */
	scenePut: (key: string, ops: DrawOp[], buildings: BuildingsGeom | null) => void;
	sceneEvict: (keys: string[]) => void;
	/** EqualTiles の組み立てを tile worker に任せる：hpxInit で設定・hpxBuild で 1 枚（空＝null・幾何は key の名で scene worker に入る） */
	hpxInit: (init: HpxBuildInit) => void;
	/** main が読んだ目録を全 worker へ（worker が同じ index.json を 1 本ずつ取り直すのを省く） */
	hpxIndex: (index: import("./healpix-vt-src.ts").HpxVtIndex, which?: "extra" | number) => void;
	hpxBuild: (job: { order: number; npix: number; kind: HpxBuildKind; s: number; key: string; buildings: boolean }, signal: AbortSignal) => Promise<HpxBuilt | null>;
	setStyle: (newStyle: Style, keep?: boolean) => void;
	/** 地形の有無が替わった（setTerrain）＝drape を読み直し、変わっていれば全タイルを再ビルド（setStyle と同じ道・稀） */
	setDrape: () => void;
	destroy: () => void;
	/** 標高（DEM）の頼みを tile worker に出す口（2026-12-10・共通の worker）：worker 1 本につき 1 つの port（呼ぶたびに新しい組）と、
	 *  worker ごとの混み具合（基図の組み立てと分け合う・SharedArrayBuffer が使えない頁は普通の配列＝同じスレッドだけで分け合う）。remoteHpxGroundDem の spawn・load に渡す */
	groundPorts: (cacheBytes?: number) => { ports: MessagePort[]; load: Int32Array };
	/** tile worker の本数 */
	readonly workers: number;
}
interface Pending { t0?: number; resolve: (r: TileResult) => void; reject: (e: Error) => void; key: string; w: Worker; slot: number; noUrl: boolean; /** EqualTiles の 1 枚（hpxBuild）＝キューの枠を使っていない */ hpx?: boolean; /** EqualTiles：受け持ちの worker の番号（抱えている枚数を数える） */ wi?: number; /** 同・頼んだ時のその worker の枚数と、全 worker の最少・最多（計器） */ load?: [number, number, number] }
/** キューで待つ 1 件（まだ worker に post していない）＝発送時に id を振って pending へ */
interface Queued { t: TileXYZ; key: string; resolve: (r: TileResult) => void; reject: (e: Error) => void }
export function createPipeline({ style, tileUrl, requestDraw, scenePort, onMerged, onTile, lodFloor, memBudgetMB, coverage, ell, minZ, workerFactory, request = null, encoding = "mvt", tileQueue = true, perSlot = 3, drape = true, bldMinZ = 14, lineSub = 0, lineSimp = 0, lineSimpMaxZ = 99 }: PipelineOptions): Pipeline {
	const encodingNow = (): string => (typeof encoding === "function" ? encoding() : encoding) || "mvt";
	const drapeNow = (): boolean => typeof drape === "function" ? drape() : drape;
	const simpMaxZNow = (): number => typeof lineSimpMaxZ === "function" ? lineSimpMaxZ() : lineSimpMaxZ;
	let curStyle = style;   // setStyle で差し替わる今の style（setDrape が再送する）
	if (workerFactory) setWorkerFactory(workerFactory);   // ホストの入口（役割名 "ortho:scene" / "ortho:tile" → Worker・2026-09-22）
	// scene worker：タイル geometry を保持し結合(merge)も担う。結合結果は main を経由せず
	// render worker へ直結ポートで送る（下の connect）＝main は geometry を一切知らない。
	const sceneWorker = spawnWorker("ortho:scene", () => builtinWorker("ortho:scene"))!;
	sceneWorker.postMessage({ type: "connect", port: scenePort } satisfies SceneRequest, [scenePort]);   // scene→render 直結
	// iOS WebKit の轍（2026-08-02）：WebGPU を作った worker はページからの受信が全チャネル死ぬ。
	// 生きている「page→scene worker→（scenePort）→render worker」で制御メッセージを中継する口。
	const relayCtl = (msg: unknown, transfer?: Transferable[] | null): void => sceneWorker.postMessage({ type: "relayCtl", msg } satisfies SceneRequest, transfer || []);
	// ack：merge 成功時に sig が返る＝main はこれを見て readySig を確定（投げっぱなし＋楽観確定だと
	// 一度の失敗が「静止中は永遠に欠けたタイル」になる）。失敗時は ack が来ない→main がタイムアウト再要求。
	sceneWorker.onmessage = (e: MessageEvent<SceneResponse>) => {
		if (e.data.type === "relayCtlN") { (globalThis as { __relayCtlN?: unknown }).__relayCtlN = e.data.n; return; }   // iOS診断：hop1受信数
		if (e.data.type === "merged" && onMerged) onMerged(e.data.slot, e.data.sig);
	};
	function requestMerge(slot: unknown, order: readonly OrderItem[], origin: unknown, hidden: Set<number> | null | undefined, sig: unknown): void {
		// 要求だけ main が出す（何を結合するか）。結果は render worker へ直行（merge同期＝要求順＝最後が最新）。
		sceneWorker.postMessage({ type: "merge", slot: slot as string, sig, order: order.map(o => (o.bld ? { key: o.key, origin: o.origin!, z: o.z, bld: o.bld } : { key: o.key, origin: o.origin!, z: o.z })), origin: origin as number[] | null, hidden: hidden && hidden.size ? [...hidden] : null } satisfies SceneRequest);
	}
	requestMerge.debugFail = (): void => sceneWorker.postMessage({ type: "debugFailNext" } satisfies SceneRequest);   // テスト用：次の merge を故意に失敗させる
	requestMerge.stats = (): void => sceneWorker.postMessage({ type: "stats" } satisfies SceneRequest);   // 観測用：GPU常駐プールの占有を scene worker が console に出す

	// タイル worker プール：geometry は tile worker から scene worker へ直送し（main を通らない）、main にはメタ＋ラベルだけ返す。
	// 本数：既定は最大 4 本（コア数−1）。?tileworkers=N で替える（標高も同じ worker で作る＝別の ground worker を持たない時の比べ用・2026-12-10）
	const nwQ = typeof location !== "undefined" ? Number(/[?&]tileworkers=(\d+)/.exec(location.search)?.[1]) : NaN;
	const NW = nwQ >= 1 ? Math.min(nwQ, 16) : Math.min(4, (navigator.hardwareConcurrency || 4) - 1) || 2;
	const tileWorkers: Worker[] = [], pending = new Map<number, Pending>(), keyToId = new Map<string, number>();
	let wIdx = 0, reqId = 0;
	// 優先付き共有キュー（§3.1）：worker に post する前に main で待たせ、空いた worker（同時 perSlot 本まで）へ役→距離の順で渡す。発送＝下の post
	const queue = tileQueue ? createTileQueue<Queued>({ slots: NW, perSlot, dispatch: (q, slot) => post(q.t, q.key, q.resolve, q.reject, slot) }) : null;
	for (let i = 0; i < NW; i++) {
		const w = spawnWorker("ortho:tile", () => builtinWorker("ortho:tile"))!;
		w.onmessage = (e: MessageEvent<TileResponse>) => {
			const p = pending.get(e.data.id);
			if (!p) { if (e.data.ok && e.data.direct) sceneWorker.postMessage({ type: "drop", id: e.data.id } satisfies SceneRequest); return; }   // 中断済み＝直送された geometry を scene worker に捨てさせる
			pending.delete(e.data.id);
			if (keyToId.get(p.key) === e.data.id) keyToId.delete(p.key);
			if (p.hpx) {   // EqualTiles の 1 枚：空＝null・それ以外は幾何を key の名で確定して原点と注記を返す
				if (p.wi != null) loadAdd(p.wi, -1);
				if (!e.data.ok) { p.reject(new Error(e.data.error)); return; }
				if (e.data.empty) { (p.resolve as (r: unknown) => void)(null); return; }
				if (!e.data.dl) sceneWorker.postMessage({ type: "commit", id: e.data.id, key: p.key } satisfies SceneRequest);
				else sceneWorker.postMessage({ type: "tile", key: p.key, ops: e.data.dl.ops, buildings: e.data.buildings ?? null } satisfies SceneRequest, opBuffers(e.data.dl.ops, e.data.buildings ?? null) as ArrayBuffer[]);
				// 計器（?stoplog・2026-12-09）：1 枚ごとに、頼んでから届くまで（worker の順番待ち込み）と worker の中の取る・組む・焼くを録る
				const ring = (globalThis as { __hpxT?: unknown[] }).__hpxT; if (ring) { ring.push({ at: performance.now(), total: performance.now() - (p.t0 ?? 0), order: e.data.z, w: p.wi, load: p.load, pool: hpxRR ? "rr" : "free", ...e.data.t }); if (ring.length > 2000) ring.splice(0, 1000); }
				(p.resolve as (r: unknown) => void)({ origin: e.data.origin, labels: e.data.labels, bytes: e.data.bytes, hasB: !!e.data.hasB, partial: !!e.data.partial });
				return;
			}
			queue?.done(p.slot);   // この worker の 1 本が空いた＝次を発送
			// 成否を外へ通知（abort=視野外中断は失敗に数えない）＝main が「通信断トースト」の判断材料にする
			// 取得先の無いタイル（noUrl＝外来 style にベクタの基図が無い＝画像タイルだけ等）は通信の失敗に数えない（2026-09-29・公式例 3d-terrain で「地図データの取得に失敗」が誤って出た）
			if (onTile && !p.noUrl && (e.data.ok || !/abort/i.test(String(e.data.error)))) onTile(!!e.data.ok);
			if (!e.data.ok) { p.reject(new Error(e.data.error)); return; }
			// 直送（既定）＝geometry は scene worker に届いている（か途中）＝id→key の確定だけ送る。merge 要求より先に同じ道で着く
			if (!e.data.dl) sceneWorker.postMessage({ type: "commit", id: e.data.id, key: p.key } satisfies SceneRequest);
			else sceneWorker.postMessage({ type: "tile", key: p.key, ops: e.data.dl.ops, buildings: e.data.buildings ?? null } satisfies SceneRequest, opBuffers(e.data.dl.ops, e.data.buildings ?? null));   // 旧経路（直送口の無い tile worker）
			p.resolve({ origin: e.data.origin, labels: e.data.labels, z: e.data.z, bytes: e.data.bytes, t: e.data.t });   // メタ＋ラベル＋geometry実バイト（退避予算用）＋worker 内の時間（計器 e）
		};
		// geometry の直送路（2026-11-04）：tile worker → scene worker を MessageChannel で直結＝main は op の木を受け取らない（Android タブレットで main が 250〜1000ms 止まった＝大きな荷の解読と詰め直しと GC）
		const ch = new MessageChannel();
		sceneWorker.postMessage({ type: "tilePort", port: ch.port1 } satisfies SceneRequest, [ch.port1]);
		w.postMessage({ type: "init", style, coverage, ell, encoding: encodingNow(), drape: drapeNow(), noLabels: typeof location !== "undefined" && /[?&]nolab=1/.test(location.search), rangeCache: !(typeof location !== "undefined" && /[?&]tilecache=0/.test(location.search)), scenePort: ch.port2, bldMinZ, lineSub, lineSimp, lineSimpMaxZ: simpMaxZNow() } satisfies TileRequest, [ch.port2]);   // ?nolab=1＝基図の注記を main へ送らない診断ノブ（Android タブレットの main 停止の切り分け・2026-11-04）   // coverage＝配信圏 bbox（圏外タイルは worker が fetch せず空タイル扱い）。ell＝楕円体ノブ（buildings の世界単位）。encoding＝タイルの形式。drape＝線の細分（§3.2）
		tileWorkers.push(w);
	}
	// 発送＝worker slot に 1 枚頼む（キュー経由でも即時でも同じ道）
	function post(t: TileXYZ, key: string, resolve: (r: TileResult) => void, reject: (e: Error) => void, slot: number): void {
		const id = ++reqId, w = tileWorkers[slot];
		const url = tileUrl(t.z, t.x, t.y), pm = !!url && /^pmtiles:\/\//i.test(url);
		// PMTiles で頁が addProtocol("pmtiles") を登録している時＝MapLibre と同じ URL の形（…/{z}/{x}/{y}）で頁の読み口に頼む（旧＝アーカイブの URL だけを渡し、pmtiles.js は何も返さず＝タイルが来ない・2026-09-30）。登録が無ければ worker の自前の読み（範囲取得）
		const rq = url && request ? request(pm ? `${url}/${t.z}/${t.x}/${t.y}` : url, "Tile") : null;
		if (rq?.load) rq.load().then(ab => { if (pending.has(id)) w.postMessage({ id, url: rq.url, z: t.z, x: t.x, y: t.y, bytes: ab } satisfies TileRequest, ab?.byteLength ? [ab] : []); },
			err => { const p = pending.get(id); if (p) { pending.delete(id); if (keyToId.get(key) === id) keyToId.delete(key); queue?.done(p.slot); if (onTile && !/abort/i.test(String(err?.message ?? err))) onTile(false); p.reject(err); } });   // 読み口の失敗＝worker の失敗と同じ扱い（旧＝keyToId が残り、通信断の数にも入らなかった）
		else w.postMessage({ id, url: pm ? url : (rq?.url ?? url), z: t.z, x: t.x, y: t.y, ...(rq?.headers || rq?.credentials ? { init: { headers: rq.headers, credentials: rq.credentials } } : {}) } satisfies TileRequest);
		keyToId.set(key, id);
		pending.set(id, { resolve, reject, key, w, slot, noUrl: !url });
	}
	// hint＝tilemanager の役（主層 0／下地 1／毛布 2）と画面中心からの距離＝キューの鍵。キュー無し（?tileq=0）は旧どおり round-robin で即 post
	const workerBuildTile: BuildTileFn = (t: TileXYZ, hint?: BuildHint): Promise<TileResult> => {
		const key = `${t.z}/${t.x}/${t.y}`;
		return new Promise<TileResult>((resolve, reject) => {
			if (queue) queue.enqueue(key, { role: hint?.role ?? 0, dist: hint?.dist ?? 0 }, { t, key, resolve, reject });
			else post(t, key, resolve, reject, wIdx = (wIdx + 1) % NW);
		});
	};
	// 視野から外れた in-flight タイルの中断（tilemanager が update 毎に呼ぶ）。
	// main側の pending を即 "aborted" で解決＝呼び出し元(ensure)がエントリを消して再訪時に再取得可能にする。
	// worker へも abort を送り fetch を実キャンセル（帯域とデコードCPUを空ける）。キューで待っているだけの物は取り下げるだけ（worker は知らない）
	workerBuildTile.abort = (key: string): void => {
		const q = queue?.remove(key); if (q) { q.reject(new Error("aborted")); return; }
		const id = keyToId.get(key); if (id == null) return;
		keyToId.delete(key);
		const p = pending.get(id); if (!p) return;
		pending.delete(id);
		queue?.done(p.slot);
		p.w.postMessage({ type: "abort", id } satisfies TileRequest);
		p.reject(new Error("aborted"));
	};
	// 優先度の付け直し（tilemanager が update 毎に、読込中の枠へ）＝待っている分だけ効く
	workerBuildTile.priority = (key: string, hint: BuildHint): void => { queue?.setPriority(key, { role: hint.role, dist: hint.dist }); };
	workerBuildTile.stats = () => queue?.stats() ?? null;

	// onEvict：main のタイルキャッシュから消えたら scene worker の geometry も同時に消す＝両者は常に鏡。
	// scene worker 側に独自の上限退避を持たせない（mainがreadyのタイルを勝手に捨てると merge で黙って穴になる）。
	const tiles = createTileManager({
		style, tileUrl, onChange: requestDraw, buildTile: workerBuildTile, lodFloor, memBudgetMB, coverage, minZ,
		onEvict: keys => sceneWorker.postMessage({ type: "evict", keys } satisfies SceneRequest),
	});
	// 配色テーマの生き替え（reload無し restyle）：tile worker 群へ新styleを配り、既存タイルを全て捨てる。
	// 色は dl.ops に焼き込まれるため、次の update() 群で可視タイルが新styleで再ビルドされる（生バイトは
	// fetchMVT のIDB/HTTP温間キャッシュ命中で速い）。scene worker の geom/GPU常駐は tiles.reset の onEvict で
	// 同時解放＝ピーク約1倍（次テーマの先組みはしない＝GPUメモリ2倍を避ける）。
	// keep＝既存のタイルを捨てない（setPaintProperty の速い道＝描き手が層の差し替えの式で焼いた値を上書きする・core build.ts paintFast）。次に作るタイルから新しい style
	function setStyle(newStyle: Style, keep = false): void {
		curStyle = newStyle; lastDrape = drapeNow();
		const enc = encodingNow();   // 外来 style の差し替え（map.setStyle）で基図の置き場と形式が一緒に替わる
		for (const w of tileWorkers) w.postMessage({ type: "setStyle", style: newStyle, encoding: enc, drape: lastDrape, lineSimpMaxZ: simpMaxZNow() } satisfies TileRequest);
		if (!keep) tiles.reset();
	}
	let lastDrape = drapeNow();
	function setDrape(): void {
		const d = drapeNow(); if (d === lastDrape) return; lastDrape = d;   // 変わっていなければ何もしない（再ビルドは高い）
		for (const w of tileWorkers) w.postMessage({ type: "setStyle", style: curStyle, encoding: encodingNow(), drape: d, lineSimpMaxZ: simpMaxZNow() } satisfies TileRequest);
		tiles.reset();
	}
	// 後片付け：worker を全て terminate（SPA等で地図を剥がす時＝アプリ側 map.destroy() から）。
	// in-flight の pending は reject＝呼び出し元の await を宙吊りにしない。
	function destroy(): void {
		for (const p of pending.values()) p.reject(new Error("destroyed"));
		pending.clear(); keyToId.clear();
		if (queue) for (const q of queue.drain()) q.reject(new Error("destroyed"));
		sceneWorker.terminate();
		tileWorkers.forEach(w => w.terminate());
	}
	// 外から組んだタイル（EqualTiles の流れ）の幾何を scene worker に預ける口：鍵は呼び手が基図の "z/x/y" と重ならないものを付ける
	const scenePut = (key: string, ops: DrawOp[], buildings: BuildingsGeom | null): void => sceneWorker.postMessage({ type: "tile", key, ops, buildings } satisfies SceneRequest, opBuffers(ops, buildings) as ArrayBuffer[]);
	const sceneEvict = (keys: string[]): void => sceneWorker.postMessage({ type: "evict", keys } satisfies SceneRequest);
	// EqualTiles の組み立てを tile worker で（main は MVT も幾何も触らない）。hpxInit＝設定を全 worker へ・hpxBuild＝1 枚（幾何は key の名で scene worker に入る）
	// 振り分け（2026-12-10・Kenji「本来のプールに」）：抱えている枚数がいちばん少ない worker へ渡す＝重い 1 枚を組んでいる worker の後ろに次を並べない。
	// 同じ枚数なら順に回す。旧＝単純な順回し（?hpxpool=rr で戻せる・前後を同じ版で比べるため）
	let hpxIdx = 0;
	// worker ごとの抱えている仕事の数（基図の 1 枚＋標高の頼み）。頁が隔離されていれば（crossOriginIsolated）SharedArrayBuffer＝描画の worker の標高の窓口とも同じ数を見る
	const hpxLoad = new Int32Array(typeof SharedArrayBuffer !== "undefined" && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated ? new SharedArrayBuffer(4 * NW) : new ArrayBuffer(4 * NW));
	const loadShared = hpxLoad.buffer instanceof ArrayBuffer ? false : true;
	const loadAdd = (i: number, d: number): void => { if (loadShared) Atomics.add(hpxLoad, i, d); else hpxLoad[i] += d; };
	const loadAt = (i: number): number => loadShared ? Atomics.load(hpxLoad, i) : hpxLoad[i];
	const hpxRR = typeof location !== "undefined" && /[?&]hpxpool=rr\b/.test(location.search);
	const hpxPick = (): number => {
		if (hpxRR) return hpxIdx = (hpxIdx + 1) % NW;
		let best = -1;
		for (let k = 1; k <= NW; k++) { const i = (hpxIdx + k) % NW; if (best < 0 || loadAt(i) < loadAt(best)) best = i; }
		return hpxIdx = best;
	};
	const hpxInit = (init: HpxBuildInit): void => { for (const w of tileWorkers) w.postMessage({ type: "hpxInit", ...init } satisfies TileRequest); };
	const hpxIndex = (index: import("./healpix-vt-src.ts").HpxVtIndex, which?: "extra" | number): void => { for (const w of tileWorkers) w.postMessage({ type: "hpxIndex", index, ...(which != null ? { which } : {}) } satisfies TileRequest); };
	const hpxBuild = (job: { order: number; npix: number; kind: HpxBuildKind; s: number; key: string; buildings: boolean }, signal: AbortSignal): Promise<HpxBuilt | null> => new Promise<HpxBuilt | null>((resolve, reject) => {
		if (signal.aborted) { reject(new Error("aborted")); return; }
		const wi = hpxPick(), id = ++reqId, w = tileWorkers[wi];
		const now = Array.from({ length: NW }, (_, i) => loadAt(i)), load: [number, number, number] = [now[wi], Math.min(...now), Math.max(...now)];
		loadAdd(wi, 1);
		pending.set(id, { resolve: resolve as never, reject, key: job.key, w, slot: -1, noUrl: true, hpx: true, t0: performance.now(), wi, load });
		w.postMessage({ type: "hpx", id, order: job.order, npix: job.npix, kind: job.kind, s: job.s, buildings: job.buildings, ta: performance.timeOrigin + performance.now() } satisfies TileRequest);
		signal.addEventListener("abort", () => { if (!pending.delete(id)) return; loadAdd(wi, -1); w.postMessage({ type: "abort", id } satisfies TileRequest); reject(new Error("aborted")); }, { once: true });   // 答えが後から着いたら上の「中断済み」が幾何を捨てさせる
	});
	let groundBudgetSent = false;
	const groundPorts = (cacheBytes?: number): { ports: MessagePort[]; load: Int32Array } => {
		const ports = tileWorkers.map(w => {
			const ch = new MessageChannel();
			w.postMessage({ type: "groundPort", port: ch.port1, ...(cacheBytes && !groundBudgetSent ? { cacheBytes: Math.round(cacheBytes / NW) } : {}) } satisfies TileRequest, [ch.port1]);
			return ch.port2;
		});
		if (cacheBytes) groundBudgetSent = true;
		return { ports, load: hpxLoad };   // 隔離されていない頁は普通の配列＝同じスレッドの窓口とだけ分け合う（別のスレッドへ送ると写しになる）
	};
	return { relayCtl, tiles, requestMerge, scenePut, sceneEvict, hpxInit, hpxIndex, hpxBuild, setStyle, setDrape, destroy, groundPorts, workers: NW };
}
