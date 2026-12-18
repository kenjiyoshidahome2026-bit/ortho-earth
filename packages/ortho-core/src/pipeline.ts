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
import { nestToLonLat } from "./healpix.ts";
import { hpxGroundTransfer, hpxGroundWhere, hpxDemHome, type HpxGroundRequest, type HpxGroundResponse } from "./hpxground-serve.ts";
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
	/** 標高（DEM）の頼みの口（共通の列・2026-12-11）：頼み手ごとに 1 本の port（hpxground-remote の頼み方のまま）。cacheBytes＝標高の控えの全体の予算（最初の 1 回だけ効く） */
	demPort: (cacheBytes?: number) => MessagePort;
	/** 共通の列の取る順の基準＝地図の中心。動くたびに呼ぶ */
	setPoolCenter: (lon: number, lat: number) => void;
	/** tile worker の本数 */
	readonly workers: number;
}
interface Pending { /** EqualTiles：その所の DEM が揃うまで、幾何を scene に置かない（画面に出る順＝DEM が先） */ dem?: Promise<void>; t0?: number; resolve: (r: TileResult) => void; reject: (e: Error) => void; key: string; w: Worker; slot: number; noUrl: boolean; /** EqualTiles の 1 枚（hpxBuild）＝キューの枠を使っていない */ hpx?: boolean; /** EqualTiles：受け持ちの worker の番号（抱えている枚数を数える） */ wi?: number; /** 同・頼んだ時のその worker の枚数と、全 worker の最少・最多（計器） */ load?: [number, number, number] }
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
		sceneWorker.postMessage({ type: "merge", slot: slot as string, sig, order: order.map(o => ({ key: o.key, origin: o.origin!, z: o.z, ...(o.bld ? { bld: o.bld } : {}), ...(o.skip?.length ? { skip: [...o.skip] } : {}), ...(o.tall ? { tall: true } : {}) })), origin: origin as number[] | null, hidden: hidden && hidden.size ? [...hidden] : null } satisfies SceneRequest);
	}
	requestMerge.debugFail = (): void => sceneWorker.postMessage({ type: "debugFailNext" } satisfies SceneRequest);   // テスト用：次の merge を故意に失敗させる
	requestMerge.stats = (): void => sceneWorker.postMessage({ type: "stats" } satisfies SceneRequest);   // 観測用：GPU常駐プールの占有を scene worker が console に出す

	// タイル worker プール：geometry は tile worker から scene worker へ直送し（main を通らない）、main にはメタ＋ラベルだけ返す。
	const NW = Math.min(4, (navigator.hardwareConcurrency || 4) - 1) || 2;
	const tileWorkers: Worker[] = [], pending = new Map<number, Pending>(), keyToId = new Map<string, number>();
	let wIdx = 0, reqId = 0;
	// 優先付き共有キュー（§3.1）：worker に post する前に main で待たせ、空いた worker（同時 perSlot 本まで）へ役→距離の順で渡す。発送＝下の post
	const queue = tileQueue ? createTileQueue<Queued>({ slots: NW, perSlot, dispatch: (q, slot) => { const r = (q as unknown as { run?: (s: number) => void }).run; if (r) r(slot); else post(q.t, q.key, q.resolve, q.reject, slot); } }) : null;
	for (let i = 0; i < NW; i++) {
		const w = spawnWorker("ortho:tile", () => builtinWorker("ortho:tile"))!;
		w.onmessage = (e: MessageEvent<TileResponse>) => {
			const p = pending.get(e.data.id);
			if (!p) { if (e.data.ok && e.data.direct) sceneWorker.postMessage({ type: "drop", id: e.data.id } satisfies SceneRequest); return; }   // 中断済み＝直送された geometry を scene worker に捨てさせる
			pending.delete(e.data.id);
			if (keyToId.get(p.key) === e.data.id) keyToId.delete(p.key);
			if (p.hpx) {   // EqualTiles の 1 枚：空＝null・それ以外は幾何を key の名で確定して原点と注記を返す
				if (p.wi != null) poolDone(p.wi);
				if (!e.data.ok) { p.reject(new Error(e.data.error)); return; }
				if (e.data.empty) { (p.resolve as (r: unknown) => void)(null); return; }
				const d = e.data, land = (): void => {
					if (!d.dl) sceneWorker.postMessage({ type: "commit", id: d.id, key: p.key } satisfies SceneRequest);
					else sceneWorker.postMessage({ type: "tile", key: p.key, ops: d.dl.ops, buildings: d.buildings ?? null } satisfies SceneRequest, opBuffers(d.dl.ops, d.buildings ?? null) as ArrayBuffer[]);
					// 計器（?stoplog・2026-12-09）：1 枚ごとに、頼んでから届くまで（worker の順番待ち込み）と worker の中の取る・組む・焼くを録る
					const ring = (globalThis as { __hpxT?: unknown[] }).__hpxT; if (ring) { ring.push({ at: performance.now(), total: performance.now() - (p.t0 ?? 0), order: d.z, w: p.wi, load: p.load, ...d.t }); if (ring.length > 2000) ring.splice(0, 1000); }
					(p.resolve as (r: unknown) => void)({ origin: d.origin, labels: d.labels, bytes: d.bytes, hasB: !!d.hasB, partial: !!d.partial });
				};
				if (p.dem) void p.dem.then(land, land); else land();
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
		w.postMessage({ type: "init", style, coverage, ell, encoding: encodingNow(), drape: drapeNow(), noLabels: typeof location !== "undefined" && /[?&]nolab=1/.test(location.search), rangeCache: !(typeof location !== "undefined" && /[?&]tilecache=0/.test(location.search)), rangeMerge: typeof location !== "undefined" && /[?&]rangemerge=1/.test(location.search), scenePort: ch.port2, bldMinZ, lineSub, lineSimp, lineSimpMaxZ: simpMaxZNow() } satisfies TileRequest, [ch.port2]);   // ?nolab=1＝基図の注記を main へ送らない診断ノブ（Android タブレットの main 停止の切り分け・2026-11-04）   // coverage＝配信圏 bbox（圏外タイルは worker が fetch せず空タイル扱い）。ell＝楕円体ノブ（buildings の世界単位）。encoding＝タイルの形式。drape＝線の細分（§3.2）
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
	// EqualTiles の基図の 1 枚と標高（DEM）の頼みも、V1 からの優先付き共有キュー（上の queue＝createTileQueue）に入れる（2026-12-11・Kenji「V1 からそうやってきたのに」）：
	// 空いた worker（slot）が一番急ぐ物を取る。急ぐ順＝役 0・いまの地図の中心からの距離（度）。標高は覆う広さの縁までの距離＝同じ所なら DEM が先。
	// 中心が動いたら待っている物の距離を付け直す（setPoolCenter）。旧＝キューを通さず順回しで直に渡していた（EqualTiles を足した時の改悪）
	let hpxSeq = 0, poolCenter: [number, number] | null = null, rr = 0;
	const hpxWaiting = new Map<string, { lon: number; lat: number; r: number }>();
	const distOf = (w: { lon: number; lat: number; r: number }): number => {
		if (!poolCenter || !Number.isFinite(w.lon)) return 0;   // 場所の無い頼み（目録）・中心がまだ＝すぐ
		const r = Math.PI / 180, s1 = Math.sin((w.lat - poolCenter[1]) * r / 2), s2 = Math.sin((w.lon - poolCenter[0]) * r / 2);
		return Math.max(0, 2 * Math.asin(Math.min(1, Math.sqrt(s1 * s1 + Math.cos(w.lat * r) * Math.cos(poolCenter[1] * r) * s2 * s2))) / r - w.r);
	};
	/** キューに入れる（無い時＝?tileq=0 は順に直に渡す）。run(slot)＝その worker で始める・終わったら queue.done(slot)。pin＝その worker だけが取る */
	const poolAdd = (where: { lon: number; lat: number; r: number }, run: (slot: number) => void, pin?: number): string => {
		const key = `hpx#${++hpxSeq}`;
		if (!queue) { run(pin ?? (rr = (rr + 1) % NW)); return key; }
		hpxWaiting.set(key, where);
		queue.enqueue(key, { role: 0, dist: distOf(where) }, { key, run: (slot: number) => { hpxWaiting.delete(key); run(slot); } } as unknown as Queued, pin);
		return key;
	};
	// 標高タイルの持ち場（2026-12-11・Kenji「読めているタイルは、ちゃんと保持して」）：同じ所の標高は、いつも同じ worker が読んで控えに持つ。
	// 決め方＝Norder 7 の祖先（5 だと見える範囲の DEM が 1〜2 本に寄って詰まった）（それより粗い段はその番地）で worker を決める＝細かい段の頼み（地面の patch・アトラスの tile）とその祖先の DEM が同じ worker に落ちる
	// 式は hpxdem.ts の hpxDemHome（worker の中の「持ち場だけが復号する」決まりと同じ式でなければならない）
	const demHome = (order: number, npix: number): number => hpxDemHome(order, npix, NW);
	const poolDone = (slot: number): void => { queue?.done(slot); };
	/** 地図の中心（急ぐ順の基準）。動くたびに呼ぶ＝待っている EqualTiles・標高の頼みの距離を付け直す */
	const setPoolCenter = (lon: number, lat: number): void => {
		if (poolCenter && poolCenter[0] === lon && poolCenter[1] === lat) return;
		poolCenter = [lon, lat];
		if (queue) for (const [k, w] of hpxWaiting) queue.setPriority(k, { role: 0, dist: distOf(w) });
	};
	// DEM を先に（Kenji 2026-12-11）：基図の 1 枚を列に入れる前に、その所の標高タイルを持ち場の worker に読ませる（同じ列・同じ控え＝描画の地形・地面もそこで読む）。
	// 標高は main が順を付ける＝worker の中で読ませない（読ませると、その 1 枚を取った worker ごとに同じ標高を読み直す）
	let demTop: Promise<number> | null = null, demUrl = "";
	const demHave = new Set<string>(), demGoing = new Map<string, Promise<void>>();
	const hpxInit = (init: HpxBuildInit): void => {
		const { demFirst, ...rest } = init;
		if (demFirst?.url && demFirst.url !== demUrl) {
			demUrl = demFirst.url; demTop = null; demHave.clear();
			const im: HpxGroundRequest = { type: "init", url: demFirst.url, lowMem: !!demFirst.lowMem };
			const k = JSON.stringify(im); if (!inits.has(k)) { inits.set(k, im); if (lanes) for (const l of lanes) l.postMessage(im); }
		}
		// 目録は main が 1 度読んで worker へ渡す（基図・足しの束・標高の置き場とも）：先に「渡す」と告げてから読む＝worker は取りに出ずに待つ（hpx-index-seed.ts）。
		//   読めなければ null を渡す＝worker が自分で取る。端末の切り出し（# の印）の置き場は worker が自分で読む
		const here = typeof location !== "undefined" ? location.href : undefined;
		const seedIndex = [...new Set([rest.baseUrl, ...([] as string[]).concat(rest.extraUrl ?? []), demFirst?.url, rest.ground?.url]
			.filter((u): u is string => !!u && !u.includes("#") && !/\.(geo)?parquet\/?([?#]|$)/i.test(u)).map(u =>   /* HEALPix 順の GeoParquet（healpix-pq-src）は index.json を持たない＝配らない */ { try { return new URL(u, here).href.replace(/\/?$/, "/"); } catch { return ""; } }).filter(Boolean))];
		// 線・建物の高さを引く口（2026-12-18・東村山 75° の実測：焼くの 9 割が、worker ごとに隣の標高まで読み直して地面を作り直す待ち）：標高の共通の列がある頁（lanes）だけ、
		// 組み役に頼み手の口を渡す＝高さは地面の持ち場の worker が、地形と同じ控えの地面で答える。?lineh=0 で前の形（自分の worker で作る）
		if (lanes && rest.ground?.url && !(typeof location !== "undefined" && /[?&]lineh=0/.test(location.search))) for (const w of tileWorkers) { const port = demPort(); w.postMessage({ type: "hpxDemClient", port } satisfies TileRequest, [port]); }
		for (const w of tileWorkers) w.postMessage({ type: "hpxInit", ...rest, seedIndex } satisfies TileRequest);
		const give = (base: string, json: unknown): void => { for (const w of tileWorkers) w.postMessage({ type: "hpxIndexSeed", base, json } satisfies TileRequest); };
		if (seedIndex.length) void import("./hpx-local.ts").then(h => { for (const b of seedIndex) h.readHpxIndex(b, null, (u, i) => fetch(u, i)).then(j => give(b, j), () => give(b, null)); }, () => { for (const b of seedIndex) give(b, null); });
	};
	const demAsk = (m: HpxGroundRequest & { id: number }, where: { lon: number; lat: number; r: number }, pin?: number): Promise<HpxGroundResponse> => new Promise(res => {
		const ls = laneOf();
		poolAdd(where, wi => { const mid = ++demSeq; demWait.set(mid, { cb: res, wi }); ls[wi].postMessage({ ...m, id: mid }); }, pin);
	});
	// 段は基図の段 −2（DEM の 1 枚＝基図の 4×4 枚分・地形の網はそれより細かい標高を使わない。最細の段を全部の基図に読ませると、傾けた奥の要らない DEM まで 3 倍読んだ）
	const demBefore = (order: number, npix: number, ll: [number, number]): Promise<void> => {
		if (!demUrl) return Promise.resolve();
		return (demTop ??= demAsk({ type: "index", id: 0 }, { lon: NaN, lat: NaN, r: 0 }).then(r => r.ok && r.index ? r.index.maxOrder : -1)).then(top => {
			if (top < 0) return;
			const k = Math.max(0, Math.min(order - 2, top)), np = Math.floor(npix / 4 ** (order - k)), key = k + "/" + np;
			if (demHave.has(key)) return;
			let p = demGoing.get(key);
			if (!p) {
				p = demAsk({ type: "call", id: 0, method: "tile", args: [k, np, "warm"] }, { lon: ll[0], lat: ll[1], r: 29.3 / 2 ** k }, demHome(k, np)).then(r => {
					demGoing.delete(key); if (r.ok) { demHave.add(key); if (demHave.size > 8192) demHave.clear(); }
				});
				demGoing.set(key, p);
			}
			return p;
		});
	};
	const hpxIndex = (index: import("./healpix-vt-src.ts").HpxVtIndex, which?: "extra" | number): void => { for (const w of tileWorkers) w.postMessage({ type: "hpxIndex", index, ...(which != null ? { which } : {}) } satisfies TileRequest); };
	const hpxBuild = (job: { order: number; npix: number; kind: HpxBuildKind; s: number; key: string; buildings: boolean; flat?: boolean }, signal: AbortSignal): Promise<HpxBuilt | null> => new Promise<HpxBuilt | null>((resolve, reject) => {
		if (signal.aborted) { reject(new Error("aborted")); return; }
		const ll = nestToLonLat(job.order, job.npix) as [number, number], tq = performance.now();
		let id = 0, wi = -1, qk = "", gone = false;
		const start = (): void => { if (gone) return; qk = poolAdd({ lon: ll[0], lat: ll[1], r: 29.3 / 2 ** job.order }, k => {   // 縁までの距離（傾けた奥の粗い大きなタイルは中心が遠くても手前の縁は近い・Kenji 2026-12-11）
			wi = k; id = ++reqId; const w = tileWorkers[k];
			pending.set(id, { resolve: resolve as never, reject, key: job.key, w, slot: k, noUrl: true, hpx: true, t0: tq, wi: k, ...(demP ? { dem: demP } : {}) });
			w.postMessage({ type: "hpx", id, order: job.order, npix: job.npix, kind: job.kind, s: job.s, buildings: job.buildings, ...(job.flat ? { flat: true } : {}), ta: performance.timeOrigin + performance.now() } satisfies TileRequest);
		}); };
		// 取るのは同時に（DEM を待ってから取ると往復が 2 回分になる・1425 の初版で止まってから 1 秒あまり何も出なかった）。出すのは DEM が揃ってから＝上がる順は DEM が先
		const demP = job.kind === "b" ? undefined : demBefore(job.order, job.npix, ll);   // 建物だけの取り足しは DEM を待たない（Kenji 2026-12-11「建物を読む時、dem が不要」）
		start();
		signal.addEventListener("abort", () => {
			if (wi < 0) { gone = true; if (qk) { hpxWaiting.delete(qk); queue?.remove(qk); } reject(new Error("aborted")); return; }   // キューで待っているだけ＝取り下げる
			if (!pending.delete(id)) return;
			tileWorkers[wi].postMessage({ type: "abort", id } satisfies TileRequest); poolDone(wi); reject(new Error("aborted"));
		}, { once: true });   // 答えが後から着いたら上の「中断済み」が幾何を捨てさせる
	});
	// 標高（DEM）の頼みの口（共通の列）：頼み手（描画の worker の地形・地面、頁の陰影）は 1 本の port で頼む。main が列に入れ、取った worker の口へ渡し、答えを頼み手へ返す。
	// worker 側の口（1 本に 1 つ）は最初に頼まれた時に作る。控えの予算は全体を本数で割って各 worker へ（init の cacheBytes は外す＝各 worker の予算を使う）
	let lanes: MessagePort[] | null = null, groundBudget = 0, demSeq = 0;
	const inits = new Map<string, HpxGroundRequest>();
	const demWait = new Map<number, { cb: (r: HpxGroundResponse) => void; wi: number; /** 列の枠を使わずに直に渡した頼み（線の高さ）＝答えで枠を返さない */ free?: boolean }>();
	// 復号済みの貸し借りの口（2026-12-18）：worker の組ごとに 1 本。標高の口より先に渡す＝読み口が出来る時には仲間が居る
	const meshPeers = (): void => {
		if (NW < 2) return;
		const ports: (MessagePort | null)[][] = tileWorkers.map(() => tileWorkers.map(() => null));
		for (let i = 0; i < NW; i++) for (let j = i + 1; j < NW; j++) { const ch = new MessageChannel(); ports[i][j] = ch.port1; ports[j][i] = ch.port2; }
		tileWorkers.forEach((w, i) => w.postMessage({ type: "demPeers", me: i, ports: ports[i] } satisfies TileRequest, ports[i].filter((p): p is MessagePort => !!p)));
	};
	const laneOf = (): MessagePort[] => lanes ??= (meshPeers(), tileWorkers).map((w, i) => {
		const ch = new MessageChannel();
		w.postMessage({ type: "groundPort", port: ch.port1, ...(groundBudget ? { cacheBytes: Math.round(groundBudget / NW) } : {}) } satisfies TileRequest, [ch.port1]);
		for (const m of inits.values()) ch.port2.postMessage(m);
		ch.port2.onmessage = (e: MessageEvent<HpxGroundResponse>) => {
			const r = e.data, q = demWait.get(r.id); if (!q) return;
			demWait.delete(r.id); if (!q.free) poolDone(i);
			q.cb(r);
		};
		return ch.port2;
	});
	const demPort = (cacheBytes?: number): MessagePort => {
		if (cacheBytes && !lanes) { groundBudget = cacheBytes; laneOf(); }   // 口を先に作る＝基図の組み役（DEM を先に読む）が読み口を作る前に、各 worker の控えの予算が決まる
		const ch = new MessageChannel(), port = ch.port1;
		port.onmessage = (e: MessageEvent<HpxGroundRequest>) => {
			const m = e.data, ls = laneOf();
			if (m.type === "port") return;
			if (m.type === "init") { const { cacheBytes: _c, ...im } = m; void _c; const k = JSON.stringify(im); if (!inits.has(k)) { inits.set(k, im); for (const l of ls) l.postMessage(im); } return; }
			const where = hpxGroundWhere(m), theirId = m.id;
			// 線・建物の高さ（基図の組み役から・2026-12-18）：その地面を持つ持ち場の worker へ直に渡す＝地形と同じ控えの地面を使う（別の worker で隣の標高まで読み直して作り直さない）。
			// 列の枠は使わない：頼み手（基図の 1 枚）が枠を持ったまま待つ＝枠で待たせると、互いの枠を待って止まりうる
			// groundFirm（本当の地面を待つ）も同じ：隣のタイルが着くまで答えない＝枠を持たせない
			if (m.type === "call" && (m.method === "surfaceHeights" || m.method === "groundHeights" || m.method === "groundFirm")) {
				const wi = demHome(m.args[0] as number, m.args[1] as number), mid = ++demSeq;
				demWait.set(mid, { cb: r => port.postMessage({ ...r, id: theirId }, hpxGroundTransfer(r)), wi, free: true });
				ls[wi].postMessage({ ...m, id: mid });
				return;
			}
			const home = m.type === "patch" ? demHome(m.order, m.npix) : m.type === "call" && m.method === "tile" ? demHome(m.args[0] as number, m.args[1] as number) : undefined;   // 標高の番地の要る頼み＝持ち場の worker へ
			poolAdd({ lon: where?.lon ?? NaN, lat: where?.lat ?? NaN, r: where?.r ?? 0 }, wi => {
				const mid = ++demSeq; demWait.set(mid, { cb: r => port.postMessage({ ...r, id: theirId }, hpxGroundTransfer(r)), wi });
				ls[wi].postMessage({ ...m, id: mid });
			}, home);
		};
		return ch.port2;
	};
	return { relayCtl, tiles, requestMerge, scenePut, sceneEvict, hpxInit, hpxIndex, hpxBuild, setStyle, setDrape, destroy, demPort, setPoolCenter, workers: NW };
}
