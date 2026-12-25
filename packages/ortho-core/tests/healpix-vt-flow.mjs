// t-healpix-vt-flow: HEALPix のベクタタイルの出し入れの流れ（src/healpix-vt-flow.ts）の検定。
// 偽の読み口（遅れを手で進める）で：視点 → 選ぶ → 取る → 組む → 結合 → onScene。
// 守るもの：出す集合に重なりが無い／段の切り替えの途中で穴を作らない（前のタイルを出し続ける）／同時の本数／要らなくなった取得は止める／
//          遠すぎる視点・束の無い面は取りに行かない／持ちすぎを捨てる
import { encodeHpxVt } from "../src/healpixvt.ts";
import { decodeTile, loadTileFormat } from "../src/decode.ts";
import { lonLatToNest, nestToLonLat } from "../src/healpix.ts";
import { createHpxVtFlow, hpxOverlap } from "../src/healpix-vt-flow.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
globalThis.self ??= globalThis;
await loadTileFormat("mvt");
const sleep = ms => new Promise(r => setTimeout(r, ms));

ok(hpxOverlap({ order: 5, npix: 7 }, { order: 7, npix: 7 * 16 + 9 }) && hpxOverlap({ order: 7, npix: 121 }, { order: 5, npix: 7 }) && hpxOverlap({ order: 5, npix: 7 }, { order: 5, npix: 7 }) && !hpxOverlap({ order: 5, npix: 7 }, { order: 7, npix: 8 * 16 }), "重なり＝祖先かどうか");

// どのタイルにも中身（タイルの真ん中を通る 1 本の線）を返す読み口。gate を開けるまで待たせる
const one = decodeTile(encodeHpxVt([{ name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }]), null, "mvt");
function fakeSource({ minOrder = 6, maxOrder = 12, faces = [1], empty = () => false } = {}) {
	const waiting = [], log = []; let live = 0, peak = 0, open = false;
	return {
		log, waiting, get peak() { return peak; },
		release(n = Infinity) { while (n-- > 0 && waiting.length) waiting.shift()(); },
		openAll() { open = true; this.release(); },
		index: async () => ({ minOrder, maxOrder, extent: 4096, layers: ["roads"], faces: faces.map(face => ({ face, file: `face${face}.pmtiles`, tiles: 1, bytes: 1 })) }),
		raw: async () => null, nearest: async () => null,
		tile: (order, npix, signal) => new Promise((res, rej) => {
			log.push({ order, npix }); live++; peak = Math.max(peak, live);
			const done = () => { live--; signal?.aborted ? rej(new DOMException("aborted", "AbortError")) : res(empty(order, npix) ? { __empty: true } : structuredClone(one)); };
			signal?.addEventListener("abort", () => { const i = waiting.indexOf(done); if (i >= 0) { waiting.splice(i, 1); done(); } });
			open ? done() : waiting.push(done);
		}),
	};
}
const W = 1600, H = 1000, TOKYO = [139.767, 35.681];
const camAt = (zoom, center = TOKYO) => ({ center, zoom, pitch: 0, bearing: 0 });
// 待ちは「条件が成り立つまで」で測る（決め打ちの sleep は、検定を並べて走らせる CI で外れた＝2026-11-30 main の test が赤）
const until = async (cond, ms = 8000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) return false; await sleep(5); } return true; };
const noOverlap = ts => ts.every((a, i) => ts.every((b, j) => i >= j || !hpxOverlap(a, b)));

// ── 0. 日本だけ Norder 13（目録の deep・2026-12-05）：範囲の中は段 13 まで割る・外は 12 のまま ──
{
	const c7 = lonLatToNest(TOKYO[0], TOKYO[1], 7), src = fakeSource();
	const deepSrc = { ...src, index: async () => ({ ...(await src.index()), deep: { maxOrder: 13, coverOrder: 7, cells: new Set([c7]) } }) };
	src.openAll();
	const flow = createHpxVtFlow({ source: deepSrc, concurrency: 64, mergeWait: 5, onScene: () => {} });
	flow.update(camAt(17), W, H); await sleep(5); flow.update(camAt(17), W, H);
	await until(() => flow.stats().pending === 0 && flow.stats().shown > 0);
	ok(flow.stats().orders.includes(13) && src.log.every(t => t.order < 13 || Math.floor(t.npix / 4 ** (t.order - 7)) === c7), `東京（範囲の中）の z17：段 13 まで（段 ${flow.stats().orders}）・段 13 は範囲の中だけ`);
	const SEOUL = [126.98, 37.57], n0 = src.log.length;
	flow.update(camAt(17, SEOUL), W, H);
	await until(() => flow.stats().pending === 0 && flow.stats().shown > 0 && !flow.stats().orders.includes(13));
	ok(flow.stats().orders.join() === "12" && src.log.slice(n0).every(t => t.order <= 12), `ソウル（範囲の外）の z17：段 12 まで（段 ${flow.stats().orders}）`);
	flow.dispose?.();
}

// ── 1. 普通の流れ：選んだタイルが全部届いて 1 つの scene になる ──
{
	const src = fakeSource(), scenes = [];
	const flow = createHpxVtFlow({ source: src, concurrency: 6, li0: 1 << 20, mergeWait: 5, onScene: (s, i) => scenes.push({ s, i }) });
	flow.update(camAt(15), W, H); await sleep(5);
	flow.update(camAt(15), W, H);   // 目録が来た後
	await sleep(5);
	const st0 = flow.stats();
	ok(st0.wanted > 9 && st0.wanted < 80 && st0.fetching === 6 && src.peak === 6 && st0.shown === 0, `z15 の東京：欲しい ${st0.wanted} 枚・同時に取るのは 6 本まで・届くまでは何も出さない`);
	// 全部届いて結合が 1 度走るまで待つ（決め打ちの 40 ms は重い CI で結合の前に見てしまった＝2026-12-01 手元で 12 本並べて 3 本赤）
	src.openAll(); await until(() => { const s = flow.stats(); return s.pending === 0 && s.shown === s.wanted && scenes.length > 0; });
	const st = flow.stats(), last = scenes.at(-1);
	ok(st.pending === 0 && st.shown === st.wanted && src.peak <= 6 && st.orders.join() === "12", `全部届く（${st.shown} 枚・段 12・同時の最大 ${src.peak}）`);
	ok(last?.s && last.s.layers.length === 1 && last.s.layers[0].li === (1 << 20) + 4 && last.s.origin[0] === TOKYO[0] && last.s.origin[1] === TOKYO[1], "結合した scene：幹線の層 1 つ（li の帯）・原点＝注視点");
	ok(last.s.layers[0].P1.length / 2 >= st.shown, `線分はタイルの枚数ぶん以上（${last.s.layers[0].P1.length / 2}）`);
	ok(scenes.length <= 6, `結合は届くたびでなく、まとめて（${scenes.length} 回）`);
	// 同じ視点をもう一度＝取りに行かない・結合もしない
	const n = src.log.length, m = flow.stats().merges; flow.update(camAt(15), W, H); await sleep(20);
	ok(src.log.length === n && flow.stats().merges === m, "同じ視点では取り直さない・結合し直さない");
	flow.destroy();
}

// ── 2. 段の切り替え：新しい段が届くまで前の段を出し続ける（穴なし・重なりなし） ──
{
	const src = fakeSource(), seen = [];
	const flow = createHpxVtFlow({ source: src, concurrency: 6, mergeWait: 1, onScene: () => {} });
	flow.update(camAt(13), W, H); await sleep(5); flow.update(camAt(13), W, H); src.openAll(); await sleep(30);
	const coarse = flow.stats();
	ok(coarse.pending === 0 && coarse.orders.join() === "10", `z13 では段 10（${coarse.shown} 枚）`);
	// 寄る（細かい段へ）。届かせない
	const hold = fakeSource();   // 以後の取得を待たせるため、tile を差し替える
	src.tile = hold.tile;
	flow.update(camAt(15), W, H); await sleep(10);
	const mid = flow.stats();
	ok(mid.pending === mid.wanted && mid.shown > 0 && mid.orders.join() === "10", `寄った直後：細かい段はまだ 0 枚・前の段 10 を出し続ける（${mid.shown} 枚）`);
	// 半分だけ届かせる
	hold.release(3); await sleep(15); hold.release(3); await sleep(15);
	const half = flow.stats();
	ok(half.pending > 0 && half.pending < half.wanted && half.shown > 0, `途中（残り ${half.pending}/${half.wanted}）も何か出ている（${half.shown} 枚・段 ${half.orders.join("・")}）`);
	// 全部届かせる
	for (let i = 0; i < 40 && flow.stats().pending; i++) { hold.release(); await sleep(8); }
	const fin = flow.stats();
	ok(fin.pending === 0 && fin.orders.join() === "12" && fin.shown === fin.wanted, `届き切ったら細かい段だけ（${fin.shown} 枚・段 12）`);
	flow.destroy();
}
// 出す集合そのものを見る：途中のどの時点でも重なりが無く、注視点を含むタイルがある
{
	const src = fakeSource();
	const flow = createHpxVtFlow({ source: src, concurrency: 6, mergeWait: 0, onScene: () => {} });
	flow.update(camAt(12), W, H); await sleep(5); flow.update(camAt(12), W, H); src.openAll(); await sleep(30);
	const a = flow.stats();
	const hold = fakeSource(); src.tile = hold.tile;
	flow.update(camAt(14.6), W, H); await sleep(5);
	const home = lonLatToNest(TOKYO[0], TOKYO[1], 12), holds = t => hpxOverlap(t, { order: 12, npix: home });
	let bad = 0, steps = 0;
	while (flow.stats().pending && steps++ < 200) { hold.release(1); await sleep(4); const s = flow.stats(); if (!noOverlap(s.tiles) || s.tiles.filter(holds).length !== 1) bad++; }
	ok(a.shown > 0 && bad === 0 && steps > 3 && noOverlap(flow.stats().tiles), `1 枚ずつ届く間（${steps} 歩）ずっと：出すタイルに重なりが無く、注視点を含むタイルがちょうど 1 枚`);
	flow.destroy();
}

// ── 3. 要らなくなった取得は止める ──
{
	const src = fakeSource();
	const flow = createHpxVtFlow({ source: src, concurrency: 6, mergeWait: 1, onScene: () => {} });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(5);
	const before = flow.stats();
	flow.update(camAt(15, [135.5, 34.7]), W, H); await sleep(10);   // 大阪へ飛ぶ
	const after = flow.stats();
	ok(before.fetching === 6 && after.aborted === 6 && after.fetching === 6, "視点が離れたら、取得中の 6 本を止めて、新しい所の 6 本を取り始める");
	flow.destroy();
}

// ── 4. 遠すぎる視点・束の無い面 ──
{
	const src = fakeSource({ minOrder: 6 }), scenes = [];
	const flow = createHpxVtFlow({ source: src, concurrency: 6, mergeWait: 1, onScene: s => scenes.push(s) });
	flow.update(camAt(5), W, H); await sleep(5); flow.update(camAt(5), W, H); await sleep(10);
	ok(flow.stats().wanted === 0 && src.log.length === 0, "z5（段 2 相当）は目録の最小の段 6 より粗すぎる＝取りに行かない");
	flow.update(camAt(15, [-0.12, 51.5]), W, H); await sleep(10);   // ロンドン＝面 1 ではない
	ok(flow.stats().wanted === 0 && src.log.length === 0, "束の無い面（ロンドン）は取りに行かない");
	// 出していた物があれば消える（null が届く）
	flow.update(camAt(15), W, H); src.openAll(); await sleep(40);
	const had = scenes.filter(Boolean).length;
	flow.update(camAt(5), W, H); await sleep(20);
	ok(had > 0 && scenes.at(-1) === null, "遠ざかったら null（消す）が届く");
	flow.destroy();
}

// ── 5. 空のタイル・持ちすぎ ──
{
	const src = fakeSource({ empty: () => true }), scenes = [];
	const flow = createHpxVtFlow({ source: src, concurrency: 6, mergeWait: 1, onScene: s => scenes.push(s) });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); src.openAll(); await sleep(40);
	const n = src.log.length;
	flow.update(camAt(15), W, H); await sleep(10);
	ok(flow.stats().pending === 0 && scenes.filter(Boolean).length === 0 && src.log.length === n, "空のタイルは「届いた」と数え、scene は出さず、取り直さない");
	flow.destroy();
	const src2 = fakeSource(); src2.openAll();
	const flow2 = createHpxVtFlow({ source: src2, mergeWait: 1, cacheMax: 40, onScene: () => {} });
	flow2.update(camAt(15), W, H); await sleep(5);
	for (let i = 0; i < 12; i++) { flow2.update(camAt(15, [TOKYO[0] + i * 0.05, TOKYO[1]]), W, H); await sleep(25); }
	const s2 = flow2.stats();
	ok(s2.cached <= Math.max(40, s2.shown + s2.wanted) && s2.fetched > 80 && s2.pending === 0, `動き回っても持つのは上限まで（取った ${s2.fetched} 枚・持っている ${s2.cached} 枚）`);
	flow2.destroy();
}

// ── 7. ?hpxvt=only の形（2026-11-29）：建物を結合し、線に沿う名前を注記として渡す。既定（buildings なし）は建物を捨て、注記は渡すだけ ──
{
	const { hpxOsmTrialStyle, hpxSceneBuffers } = await import("../src/healpix-vt-scene.ts");
	const sq = [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400], [1000, 1000]];
	const rich = decodeTile(encodeHpxVt([
		{ name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road", name: "晴海通り" } }] },
		{ name: "buildings", features: [{ type: "polygon", parts: [sq], props: {} }] },
	]), null, "mvt");
	const mk = (buildings, style) => {
		const src = fakeSource(); src.tile = async () => structuredClone(rich);
		const got = [];
		const flow = createHpxVtFlow({ source: src, style, buildings, li0: 1 << 20, mergeWait: 1, onScene: (s, i, labels) => got.push({ s, labels }) });
		return { flow, got };
	};
	const only = hpxOsmTrialStyle({ water: "#e2e6ea", only: true });
	ok(only.schema?.buildings?.layer === "buildings" && only.layers.some(L => L.type === "symbol" && L.layout?.["symbol-placement"] === "line") && !hpxOsmTrialStyle({ water: "#e2e6ea" }).schema, "only の style：建物の申告と線に沿う名前の層（無印には無い）");
	ok(only.layers.find(L => L.id === "hpx-roads-minor").paint["line-color"] === "#cfcfcf" && hpxOsmTrialStyle({ water: "#e2e6ea" }).layers.find(L => L.id === "hpx-roads-minor").paint["line-color"] === "#ffffff", "only の細道は薄い灰（白い下地に溶けない）・無印は白のまま");
	const a = mk(true, only);
	a.flow.update(camAt(15), W, H); await sleep(5); a.flow.update(camAt(15), W, H); await sleep(60);
	const la = a.got.at(-1);
	ok(la?.s?.buildings && la.s.buildings.pos.length > 0 && la.s.buildings.pos.some((v, i) => i % 3 === 2 && v > 0), `建物を結合する（頂点 ${la?.s?.buildings?.pos.length / 3 | 0}・高さあり）`);
	ok(hpxSceneBuffers(la.s).includes(la.s.buildings.pos.buffer), "渡す buffer に建物も入る");
	ok(la.labels.length > 0 && la.labels.every(L => L.text === "晴海通り" && L.li >= 1 << 20 && L.path), `線に沿う注記を渡す（${la.labels.length} 件・li は帯の中・折れ線つき）`);
	// 線に沿う注記の錨の置き方（本番で名前が全部消えた不具合・2026-11-29）：HEALPix のタイルは菱形＝角 (0,0) と (E,E) は西と東の頂点で緯度が同じ＝その 2 点の枠は高さ 0 で、錨が 1 つも入らなかった
	const tzWant = 12 + Math.log2(40075016.686 / (6371008.8 * Math.sqrt(Math.PI / 3))) + Math.log2(Math.cos(35.68 * Math.PI / 180));
	ok(la.labels.every(L => L.lp === 2 && !L.tbx && Math.abs(L.tz - tzWant) < 0.05), `HEALPix の線の注記はタイルの枠で裁かない・物差しは等積の辺（tz ${la.labels[0]?.tz?.toFixed(2)}・期待 ${tzWant.toFixed(2)}）`);
	const before = a.got.length; a.flow.update(camAt(15, [TOKYO[0] + 0.001, TOKYO[1]]), W, H); await sleep(30);
	const lb = a.got.at(-1);
	ok(a.got.length === before || lb.labels.filter(L => la.labels.includes(L)).length > 0, "同じタイルの注記は同じ物（送り側の差分が効く）");
	a.flow.destroy();
	const b = mk(false, only);
	b.flow.update(camAt(15), W, H); await sleep(5); b.flow.update(camAt(15), W, H); await sleep(60);
	ok(b.got.at(-1)?.s && !b.got.at(-1).s.buildings, "buildings なし（既定）＝建物は捨てる");
	b.flow.destroy();
}

// ── 8. 建物の取り足し（2026-11-29）：建物は最も細かい段にしか無い。傾けると中央が 1 段粗く選ばれる → その段の大きく映るタイルの子を、建物だけのために取る ──
{
	const { hpxOsmTrialStyle } = await import("../src/healpix-vt-scene.ts");
	const sq = [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400], [1000, 1000]];
	const roadsOnly = decodeTile(encodeHpxVt([{ name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }]), null, "mvt");
	const withBld = decodeTile(encodeHpxVt([{ name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }, { name: "buildings", features: [{ type: "polygon", parts: [sq], props: {} }] }]), null, "mvt");
	const tilt = { center: TOKYO, zoom: 15, pitch: 60 * Math.PI / 180, bearing: 0 };
	const run = async ratio => {
		const src = fakeSource(); src.tile = async order => structuredClone(order === 12 ? withBld : roadsOnly);
		const got = [];
		const flow = createHpxVtFlow({ source: src, style: hpxOsmTrialStyle({ only: true }), buildings: true, bldFillRatio: ratio, li0: 1 << 20, mergeWait: 1, onScene: (s, i, labels) => got.push({ s, labels }) });
		flow.update(tilt, W, H); await sleep(5); flow.update(tilt, W, H); await sleep(80);
		const st = flow.stats(), last = got.at(-1); flow.destroy();
		return { st, nb: last?.s?.buildings ? last.s.buildings.pos.length : 0, labels: last?.labels.length ?? 0, ops: last?.s?.layers.reduce((a, L) => a + (L.P1 ? L.P1.length : 0), 0) ?? 0 };
	};
	const off = await run(0), on = await run(0.5);
	ok(off.st.orders.includes(11) && off.st.bldFill === 0, `60° の z15：中央が Norder 11 で選ばれる（段 ${off.st.orders}）・取り足し 0 の時は子を取らない`);
	ok(on.st.bldFill > 0 && on.nb > off.nb, `取り足し：子 ${on.st.bldFill} 枚の建物が加わる（頂点 ${off.nb / 3} → ${on.nb / 3}）`);
	ok(on.ops === off.ops && on.labels === off.labels, "取り足した子は建物だけ＝線・塗り・注記は増えない");
}

// ── 下敷き（underlay）：粗い段にしか無い層（陸）を、細かいタイルの下に敷く・minZoom ──
{
	const sq = [[0, 0], [4096, 0], [4096, 4096], [0, 4096]];
	const full = () => decodeTile(encodeHpxVt([{ name: "earth", features: [{ type: "polygon", parts: [sq], props: { kind: "earth" } }] }, { name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }]), null, "mvt");
	const log = [];
	const src = { index: async () => ({ minOrder: 6, maxOrder: 12, extent: 4096, layers: ["earth", "roads"], faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] }), raw: async () => null, nearest: async () => null,
		tile: async (order, npix, _s, need) => { log.push({ order, npix, need: need ? [...need] : null }); const t = full(); if (need) for (const k of Object.keys(t)) if (!need.has(k)) delete t[k]; if (order > 9) delete t.earth; return t; } };
	const style = { layers: [{ id: "earth", type: "fill", "source-layer": "earth", paint: { "fill-color": "#eeeeee" } }, { id: "road", type: "line", "source-layer": "roads", paint: { "line-color": "#000000", "line-width": 1 } }] };
	const got = [];
	const flow = createHpxVtFlow({ source: src, style, mergeWait: 5, underlay: { layers: ["earth"], maxOrder: 9 }, minZoom: 6.5, onScene: s => got.push(s) });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(80);
	const st = flow.stats(), un = log.filter(l => l.need), anc = new Set(st.tiles.map(t => Math.floor(t.npix / 4 ** (t.order - 9))));
	ok(st.orders.join() === "12" && un.length === anc.size && un.every(l => l.order === 9 && l.need.join() === "earth" && anc.has(l.npix)), `段 12 のタイルの下に、段 9 の祖先（${un.length} 枚）を陸の層だけで取る`);
	const last = got.at(-1);
	ok(last && last.layers.length === 2 && last.layers[0].li === 0 && last.layers[1].li === 1, "結合した scene：陸の塗り（下）と道の線（上）");
	const n0 = log.length; flow.update(camAt(15), W, H); await sleep(20);
	ok(log.length === n0, "同じ視点では下敷きも取り直さない");
	flow.update(camAt(11), W, H); await sleep(80);
	const st2 = flow.stats();
	ok(st2.orders.every(o => o <= 9) && log.slice(n0).every(l => !l.need), `陸を自分で持つ段（${st2.orders.join()}）では下敷きを取らない`);
	flow.update(camAt(6.4), W, H); await sleep(40);
	ok(flow.stats().wanted === 0 && got.at(-1) === null, "minZoom より引いたら何も出さない");
	flow.destroy();
}
// ── 下敷き（陸）が届くまで、細かいタイルを出さない（2026-12-13 Kenji：上海の浦東・浦西が水域に見えた＝道だけが海の色の上に出た） ──
{
	const sq = [[0, 0], [4096, 0], [4096, 4096], [0, 4096]];
	const make = order => decodeTile(encodeHpxVt([...(order <= 9 ? [{ name: "earth", features: [{ type: "polygon", parts: [sq], props: { kind: "earth" } }] }] : []), { name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }]), null, "mvt");
	const held = [];   // 下敷き（need あり）だけ待たせる
	const src = { index: async () => ({ minOrder: 6, maxOrder: 12, extent: 4096, layers: ["earth", "roads"], faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] }), raw: async () => null, nearest: async () => null,
		tile: (order, npix, _s, need) => new Promise(res => { const t = make(order); if (need) { for (const k of Object.keys(t)) if (!need.has(k)) delete t[k]; held.push(() => res(t)); } else res(t); }) };
	const style = { layers: [{ id: "earth", type: "fill", "source-layer": "earth", paint: { "fill-color": "#eeeeee" } }, { id: "road", type: "line", "source-layer": "roads", paint: { "line-color": "#000000", "line-width": 1 } }] };
	const got = [];
	const flow = createHpxVtFlow({ source: src, style, mergeWait: 5, underlay: { layers: ["earth"], maxOrder: 9 }, onScene: s => got.push(s) });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(80);
	const st = flow.stats();
	ok(held.length > 0 && st.shown === 0 && st.pending === st.wanted && !got.some(Boolean), `陸の下敷き（${held.length} 枚）が届くまで、段 12 の道は出さない（出す ${st.shown}・待ち ${st.pending}）`);
	held.splice(0).forEach(f => f()); await until(() => flow.stats().shown > 0); await sleep(40);
	const st2 = flow.stats(), last = got.at(-1);
	ok(st2.shown === st2.wanted && st2.orders.join() === "12" && last && last.layers.length === 2 && last.layers[0].li === 0, "下敷きが届いたら、陸の塗り（下）と道（上）を一緒に出す");
	flow.destroy();
}
// ── 下敷きを 2 つ（陸＝段 9・緑＝段 10）：それぞれの段の祖先を、それぞれの層だけで取る ──
{
	const sq = [[0, 0], [4096, 0], [4096, 4096], [0, 4096]];
	const poly = name => ({ name, features: [{ type: "polygon", parts: [sq], props: { kind: name } }] });
	const log = [];
	const src = { index: async () => ({ minOrder: 6, maxOrder: 12, extent: 4096, layers: ["earth", "landuse", "roads"], faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] }), raw: async () => null, nearest: async () => null,
		tile: async (order, npix, _s, need) => {
			log.push({ order, npix, need: need ? [...need].join() : null });
			const ls = [{ name: "roads", features: [{ type: "line", parts: [[[100, 2048], [3996, 2048]]], props: { kind: "major_road" } }] }];
			if (order <= 9) ls.push(poly("earth")); if (order <= 10) ls.push(poly("landuse"));
			const t = decodeTile(encodeHpxVt(ls), null, "mvt"); if (need) for (const k of Object.keys(t)) if (!need.has(k)) delete t[k]; return t;
		} };
	const style = { layers: [{ id: "earth", type: "fill", "source-layer": "earth", paint: { "fill-color": "#eeeeee" } }, { id: "green", type: "fill", "source-layer": "landuse", paint: { "fill-color": "#00aa00" } }, { id: "road", type: "line", "source-layer": "roads", paint: { "line-color": "#000000", "line-width": 1 } }] };
	const got = [];
	const flow = createHpxVtFlow({ source: src, style, mergeWait: 5, underlay: [{ layers: ["earth"], maxOrder: 9 }, { layers: ["landuse"], maxOrder: 10 }], onScene: s => got.push(s) });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(80);
	const st = flow.stats(), e = log.filter(l => l.need === "earth"), g = log.filter(l => l.need === "landuse");
	const a9 = new Set(st.tiles.map(t => Math.floor(t.npix / 4 ** (t.order - 9)))), a10 = new Set(st.tiles.map(t => Math.floor(t.npix / 4 ** (t.order - 10))));
	ok(st.orders.join() === "12" && e.length === a9.size && e.every(l => l.order === 9 && a9.has(l.npix)) && g.length === a10.size && g.every(l => l.order === 10 && a10.has(l.npix)), `陸は段 9（${e.length} 枚）・緑は段 10（${g.length} 枚）の祖先から、それぞれの層だけ`);
	const last = got.at(-1);
	ok(last && last.layers.map(l => l.li).join() === "0,1,2", "結合した scene：陸・緑・道の順");
	flow.destroy();
}
// ── topMinZoom：引いた視点では最も細かい段（建物の段）を選ばず、建物の取り足しもしない ──
{
	const src = fakeSource(); src.openAll();
	const style = { layers: [{ id: "road", type: "line", "source-layer": "roads", paint: { "line-color": "#000000", "line-width": 1 } }], schema: { buildings: { layer: "buildings", defaultHeight: 10 } } };
	const flow = createHpxVtFlow({ source: src, style, mergeWait: 5, buildings: true, topMinZoom: 14.5, onScene: () => {} });
	flow.update(camAt(14.4), W, H); await sleep(5); flow.update(camAt(14.4), W, H); await sleep(60);
	const a = flow.stats(), n12a = src.log.filter(l => l.order === 12).length;
	ok(a.orders.join() === "11" && n12a === 0, `z14.4：段 11 だけ（${a.wanted} 枚）・段 12 は 1 枚も取らない`);
	flow.update(camAt(14.6), W, H); await sleep(60);
	const b = flow.stats();
	ok(src.log.some(l => l.order === 12), `z14.6：建物のために段 12 を取り足す（出している段 ${b.orders.join()}）`);
	flow.destroy();
	const src2 = fakeSource(); src2.openAll();
	const flow2 = createHpxVtFlow({ source: src2, style, mergeWait: 5, buildings: true, onScene: () => {} });
	flow2.update(camAt(14.4), W, H); await sleep(5); flow2.update(camAt(14.4), W, H); await sleep(60);
	ok(src2.log.filter(l => l.order === 12).length > n12a, `既定（topMinZoom なし）は今までどおり z14.4 で段 12 を取る（${src2.log.filter(l => l.order === 12).length} 枚）`);
	flow2.destroy();
}
// ── 取る順：地図の中心に近い順（2026-12-10 Kenji「中心からだと綺麗」・前は細かい段が先） ──
{
	const src = fakeSource();
	const flow = createHpxVtFlow({ source: src, mergeWait: 5, concurrency: 4, onScene: () => {} });
	const cam = { center: TOKYO, zoom: 14.5, pitch: 55 * Math.PI / 180, bearing: 0 };
	flow.update(cam, W, H); await sleep(5); flow.update(cam, W, H); await sleep(20);
	const dist = l => { const [lon, lat] = nestToLonLat(l.order, l.npix); return Math.hypot((lon - TOKYO[0]) * Math.cos(TOKYO[1] * Math.PI / 180), lat - TOKYO[1]); };
	const first = src.log.slice(0, 4).map(dist);
	src.openAll(); await sleep(80);
	const all = [...new Set(src.log.map(l => l.order))].sort((a, b) => a - b);
	const ds = src.log.map(dist).sort((a, b) => a - b), cut = ds[Math.floor(ds.length / 4)];
	ok(all.length > 1 && src.log.length > 8 && first.every(d => d <= cut), `傾けた視点（段 ${all.join()}・${src.log.length} 枚）で最初の 4 本は中心に近い 1/4 の内`);
	src.openAll(); flow.destroy();
}
// ── cacheMB：枚数が上限の内でも、バイトの上限を越えたら出していない分を古い順に捨てる ──
{
	const src = fakeSource(); src.openAll();
	const mk = mb => createHpxVtFlow({ source: src, mergeWait: 5, cacheMB: mb, onScene: () => {} });
	const walk = async flow => { for (let i = 0; i < 6; i++) { const c = camAt(15, [TOKYO[0] + i * 0.08, TOKYO[1]]); flow.update(c, W, H); await sleep(5); flow.update(c, W, H); await sleep(40); } return flow.stats(); };
	const big = mk(1024), a = await walk(big); big.destroy();
	const per = a.cachedMB / a.cached, small = mk(per * a.shown * 1.5), b = await walk(small); small.destroy();
	ok(a.cached > a.shown * 3 && b.cached < a.cached && b.cached >= b.shown && b.cachedMB <= per * a.shown * 1.5 + per * b.shown, `6 画面ぶん動かす：上限が大きいと ${a.cached} 枚（${a.cachedMB} MB）持つ・絞ると ${b.cached} 枚（${b.cachedMB} MB・出している ${b.shown} 枚は残す）`);
}
// ── sink：幾何は預け先へ 1 回だけ渡し、結合は並びを伝えるだけ・捨てたら手放させる ──
{
	const src = fakeSource(); src.openAll();
	const put = new Map(), evicted = [], merges = []; let scenes = 0, dup = 0;
	const sink = { put: (k, ops) => { if (put.has(k)) dup++; put.set(k, ops.length); }, evict: ks => { for (const k of ks) { evicted.push(k); put.delete(k); } }, merge: (order, origin) => merges.push({ order, origin }) };
	const flow = createHpxVtFlow({ source: src, mergeWait: 5, cacheMB: 0.001, sink, onScene: s => { if (s) scenes++; } });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(60);
	const a = flow.stats(), last = merges.at(-1);
	ok(scenes === 0 && merges.length > 0 && last.order.length === a.shown && last.order.every(o => put.has(o.key) && /^0\/e\d+\/0$/.test(o.key) && o.origin.length === 2), `sink：onScene に scene は来ない・結合は鍵の並び（${last.order.length} 枚）で頼む`);
	ok(a.cachedMB > 0, `預けた後もバイト数は数える（${a.cachedMB} MB）`);
	const c2 = camAt(15, [TOKYO[0] + 0.5, TOKYO[1]]); flow.update(c2, W, H); await sleep(5); flow.update(c2, W, H); await sleep(60);
	const now = merges.at(-1);
	ok(evicted.length > 0 && dup === 0 && now.order.every(o => put.has(o.key)), `離れた所へ動く：出していない分を手放させる（${evicted.length} 枚）・今の並びの鍵は全部預けてある`);
	const held = put.size; flow.destroy();
	ok(held > 0 && put.size === 0, `destroy：預けた分を全部手放させる（${held} 枚）`);
}
// ── builder：取る・組むを外に任せる（幾何は外が key の名で預ける）＝読み口の tile は呼ばれない ──
{
	const src = fakeSource(); src.openAll();
	const held = new Set(), jobs = []; const merges = [];
	const sink = { put: () => { throw new Error("builder がある時は put しない"); }, evict: ks => ks.forEach(k => held.delete(k)), merge: order => merges.push(order) };
	const builder = async (job, signal) => { jobs.push(job); await sleep(2); if (signal.aborted) throw new Error("aborted"); if (job.npix % 7 === 0) return null; held.add(job.key); return { origin: [139, 35], labels: [{ li: 1 }], bytes: 1000, hasB: false }; };
	let labels = 0;
	const flow = createHpxVtFlow({ source: src, mergeWait: 5, sink, builder, onScene: (s, i, l) => { labels = l.length; } });
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H); await sleep(80);
	const a = flow.stats(), last = merges.at(-1);
	ok(src.log.length === 0 && jobs.length >= a.shown && jobs.every(j => j.kind === "e" && /^0\/e\d+\/0$/.test(j.key)), `builder：読み口は目録だけ・${jobs.length} 枚を外に頼む`);
	ok(last.length > 0 && last.every(o => held.has(o.key)) && labels === last.length && a.pending === 0, `並びは預けてある鍵だけ（空のタイルは並べない・${last.length} 枚）・注記は届く`);
	flow.destroy(); ok(held.size === 0, "destroy：外が預けた分も手放させる");
}
// ── bldRange：傾けた時の奥は最も細かい段（建物）を選ばない・真上は変わらない ──
{
	const style = { layers: [{ id: "road", type: "line", "source-layer": "roads", paint: { "line-color": "#000000", "line-width": 1 } }], schema: { buildings: { layer: "buildings", defaultHeight: 10 } } };
	const count = async (cam, r) => { const src = fakeSource(); const flow = createHpxVtFlow({ source: src, style, buildings: true, concurrency: 1e6, bldRange: r, onScene: () => {} }); flow.update(cam, 1440, 900); await sleep(5); flow.update(cam, 1440, 900); await sleep(10); const n = src.log.filter(l => l.order === 12).length, w = flow.stats().wanted; src.openAll(); flow.destroy(); return [n, w]; };
	const flat = camAt(15.5), tilt = { center: TOKYO, zoom: 15.5, pitch: 55 * Math.PI / 180, bearing: 0 };
	const [f0] = await count(flat, Infinity), [f1] = await count(flat, 1.3), [t0, w0] = await count(tilt, Infinity), [t1, w1] = await count(tilt, 1.3);
	ok(f0 === f1 && f0 > 0, `真上（z15.5）：段 12 は ${f0} 枚のまま`);
	ok(t1 < t0 * 0.75 && t1 > 0 && w1 <= w0, `55° に傾ける：段 12（建物）は ${t0} → ${t1} 枚・選ぶ枚数は増えない（${w0} → ${w1}）`);
}
// ── orderMinZoom：視点の zoom が届くまで、その段を選ばない ──
{
	const orders = async z => { const src = fakeSource(); const flow = createHpxVtFlow({ source: src, concurrency: 1e6, orderMinZoom: { 11: 13.5 }, onScene: () => {} }); const cam = { center: TOKYO, zoom: z, pitch: 50 * Math.PI / 180, bearing: 0 }; flow.update(cam, W, H); await sleep(5); flow.update(cam, W, H); await sleep(10); const o = [...new Set(src.log.map(l => l.order))].sort((a, b) => a - b); src.openAll(); flow.destroy(); return o; };
	const a = await orders(13.4), b = await orders(13.6);
	ok(a.at(-1) === 10 && b.at(-1) >= 11, `傾けた z13.4 は段 10 まで（${a.join()}）・z13.6 は段 11 から先も選ぶ（${b.join()}）`);
}
// ── bldRange：近い兄弟がいて最も細かい段のまま残った遠いタイルは、並びで建物を外す ──
{
	const src = fakeSource(); src.openAll();
	const merges = [];
	const sink = { put() {}, evict() {}, merge: order => merges.push(order) };
	const builder = async job => ({ origin: [139, 35], labels: [], bytes: 1000, hasB: job.order === 12 });
	let rng = -1;
	const run = async r => { merges.length = 0; const flow = createHpxVtFlow({ source: src, buildings: true, concurrency: 1e6, mergeWait: 5, bldRange: r, sink, builder, style: { layers: [], schema: { buildings: { layer: "buildings" } } }, onScene: (_s, i) => { rng = i.bldRange; } }); const cam = { center: TOKYO, zoom: 15.5, pitch: 55 * Math.PI / 180, bearing: 0 }; flow.update(cam, 1440, 900); await sleep(5); flow.update(cam, 1440, 900); await sleep(60); const o = merges.at(-1); flow.destroy(); return { rng, top: o.filter(x => /\/e/.test(x.key) && !x.bld).length, no: o.filter(x => x.bld === "no").length, only: o.filter(x => x.bld === "only").length }; };
	const a = await run(Infinity), b = await run(1.0);
	ok(a.no === 0 && b.no > 0 && b.only <= a.only, `建物を描くタイル：限らない＝外す 0 枚・1.0＝${b.no} 枚を外す（取り足し ${a.only} → ${b.only}）`);
	// 描き手へ渡す範囲（度）：限らない＝0・1.0＝正（東京の 55° z15.5 の画面＝数 km＝0.01〜0.2°）
	ok(a.rng === 0 && b.rng > 0.01 && b.rng < 0.2, `info.bldRange：限らない＝0・1.0＝${b.rng?.toFixed?.(4)}°`);
	// bldRangeMin：寄った視点（z17.5）では画面の物差しの円がタイル 1 辺より小さい＝下限（Norder 12 の 1 辺 × 2）まで広げる。引いた視点（z15.5）は下限 1 辺より広い＝変わらない
	const at = async (z, min, cap = Infinity) => { let r = -1; const flow = createHpxVtFlow({ source: src, buildings: true, concurrency: 1e6, mergeWait: 5, bldRange: 1.0, bldRangeMin: min, bldRangeMinCap: cap, sink, builder, style: { layers: [], schema: { buildings: { layer: "buildings" } } }, onScene: (_s, i) => { r = i.bldRange; } }); const cam = { center: TOKYO, zoom: z, pitch: 55 * Math.PI / 180, bearing: 0 }; flow.update(cam, 1440, 900); await sleep(5); flow.update(cam, 1440, 900); await sleep(60); flow.destroy(); return r; };
	const e2 = 2 * 58.6 / 4096, z0 = await at(17.5, 0), z2 = await at(17.5, 2), w0 = await at(15.5, 0), w1 = await at(15.5, 1);
	ok(z0 > 0 && z0 < e2 && Math.abs(z2 - e2) < 1e-9 && w1 === w0, `bldRangeMin：z17.5＝${z0.toFixed(4)}° → ${z2.toFixed(4)}°（1 辺 ×2）・z15.5 は 1 辺の下限より広い＝${w0.toFixed(4)}° のまま`);
	// bldRangeMinCap：下限は画面の物差しの範囲の cap 倍まで（寄るほど下限も縮む・2026-12-05）
	const c1 = await at(17.5, 2, 1), c15 = await at(17.5, 2, 1.5), c99 = await at(17.5, 2, 99);
	ok(Math.abs(c1 - z0) < 1e-9 && Math.abs(c15 - Math.min(e2, 1.5 * z0)) < 1e-9 && Math.abs(c99 - e2) < 1e-9, `bldRangeMinCap：z17.5 で cap 1＝${c1.toFixed(4)}°（画面の範囲）・1.5＝${c15.toFixed(4)}°・99＝${c99.toFixed(4)}°（下限のまま）`);
}
// ── 取得の失敗：空のまま固めない。少し後に取り直して、穴を埋める（2026-11-30 配信が止まった間に開いた頁の穴）──
{
	const src = fakeSource(); src.openAll();
	const good = src.tile; let down = true, errs = 0;
	const okIds = new Set();   // 取り直しで中身が届いたタイル
	src.tile = (o, n, sig) => down ? (src.log.push({ order: o, npix: n }), Promise.reject(new Error("429"))) : good(o, n, sig).then(t => (okIds.add(o + "/" + n), t));
	const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 5, retryMs: [2500, 2500], onError: () => errs++, onScene: () => {} });
	flow.update(camAt(15), W, H); await until(() => flow.stats().wanted > 0 || errs > 0, 500); flow.update(camAt(15), W, H);
	await until(() => errs > 0 && errs === flow.stats().wanted);
	const st0 = flow.stats(), n0 = src.log.length;
	ok(errs > 9 && st0.pending === st0.wanted && st0.shown === 0 && n0 === errs, `全部失敗：失敗の印を付けて持つ＝届いたに数えない（失敗 ${errs} 件・待ち ${st0.pending}・出す 0）`);
	flow.update(camAt(15), W, H); await sleep(20);
	ok(src.log.length === n0, "待ちの間は同じ視点で取り直し続けない");
	down = false;
	// 失敗した全タイルの中身が届くまで待つ
	const filled = await until(() => { const st = flow.stats(); return st.pending === 0 && st.shown === st.wanted && okIds.size >= n0; });
	const st1 = flow.stats();
	// 取り直しはタイルごとの待ち＝重い CI では「止まっている間に 1 回目の取り直しが一部だけ走る」事がある＝件数は n0 の倍数とは限らない（2026-11-30 #1273 の CI）。どのタイルも 2〜3 回で出る、を見る
	ok(filled && src.log.length >= n0 * 2 && src.log.length <= n0 * 3 && st1.shown > 9, `待ちの後に取り直して全部出る（${st1.shown}/${st1.wanted} 枚・取得 ${src.log.length} 件・最初の失敗 ${n0} 件・filled ${filled}）`);
	flow.destroy();
	// 止まったままでも諦めない（2026-12-04：3 回で諦めると、捨てられるまで穴のままだった）：回ごとの待ちを使い切ったら最後の待ちで取り直し続ける。
	// ただし欲しい間だけ＝画面を外れたタイルは取り直さない
	const src2 = fakeSource(); const tries = new Map(); src2.tile = (o, n) => { tries.set(o + "/" + n, (tries.get(o + "/" + n) ?? 0) + 1); return Promise.reject(new Error("429")); };
	const flow2 = createHpxVtFlow({ source: src2, concurrency: 1e6, mergeWait: 5, retryMs: [20, 40], onError: () => {}, onScene: () => {} });
	flow2.update(camAt(15), W, H); await until(() => tries.size > 0, 500); flow2.update(camAt(15), W, H);
	const w = flow2.stats().wanted, keys0 = [...tries.keys()];
	const more = await until(() => keys0.every(k => tries.get(k) >= 6));
	ok(w > 9 && more, `止まったまま：待ちを使い切っても取り直し続ける（${w} 枚・どれも 6 回以上）`);
	await sleep(100);
	const per = Math.max(...keys0.map(k => tries.get(k))) - Math.min(...keys0.map(k => tries.get(k)));
	ok(per <= 2, `取り直しは最後の待ち（40 ms）ごと＝どのタイルも同じ調子（回数の差 ${per}）`);
	const far = camAt(15, [TOKYO[0] + 2, TOKYO[1]]); flow2.update(far, W, H); await sleep(5); flow2.update(far, W, H);
	await sleep(60); const snap = keys0.map(k => tries.get(k)); await sleep(150);
	ok(keys0.every((k, i) => tries.get(k) === snap[i]), "画面を外れたタイルは取り直さない");
	flow2.destroy();
}
// ── 失敗したタイルは穴にしない：前に出していた段を出し続け、下敷き（陸）を敷く（2026-12-04 引いた時の Manhattan の穴）──
{
	const src = fakeSource(); src.openAll();
	const good = src.tile; let down = false;
	src.tile = (o, n, sig, need) => down && o === 12 && !need ? (src.log.push({ order: o, npix: n }), Promise.reject(new Error("etag"))) : good(o, n, sig, need);
	const merges = [];
	const sink = { put() {}, evict() {}, merge: order => merges.push(order) };
	const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 5, retryMs: [5000], underlay: { layers: ["earth"], maxOrder: 9 }, sink, onError: () => {}, onScene: () => {} });
	flow.update(camAt(13), W, H); await until(() => src.log.length > 0, 500); flow.update(camAt(13), W, H);
	await until(() => { const st = flow.stats(); return st.wanted > 0 && st.pending === 0 && st.shown === st.wanted; });
	const coarse = flow.stats();
	down = true;
	flow.update(camAt(15), W, H); await sleep(5); flow.update(camAt(15), W, H);
	await until(() => { const st = flow.stats(); return st.pending === st.wanted && st.fetching === 0; });
	await sleep(40);
	const st = flow.stats(), last = merges.at(-1) ?? [];
	ok(coarse.orders.join() === "10" && st.wanted > 0 && st.pending === st.wanted && st.orders.join() === "10" && st.shown > 0, `段 12 が全部失敗：前の段 10 を出し続ける（${st.shown} 枚・待ち ${st.pending}/${st.wanted}）`);
	ok(last.some(o => /\/u\d+\/0$/.test(o.key)) && last.some(o => /\/e\d+\/0$/.test(o.key)), "結合の並び：前の段のタイルと、失敗したタイルの下敷き（陸）");
	flow.destroy();
}
// ── 足しの束（緑・地名）だけ読めなかったタイル：本体は出し続け、後で取り直して差し替える（穴にしない・結合し直す）──
{
	const src = fakeSource(); src.openAll();
	const good = src.tile; let down = true;
	src.tile = async (o, n, sig) => { const d = await good(o, n, sig); if (down) Object.defineProperty(d, "__partial", { value: true, enumerable: false }); return d; };
	const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 5, retryMs: [300, 300], onScene: () => {} });
	flow.update(camAt(15), W, H); await until(() => src.log.length > 0, 500); flow.update(camAt(15), W, H);
	await until(() => { const st = flow.stats(); return st.wanted > 0 && st.shown === st.wanted && st.merges > 0; });
	const st0 = flow.stats(), n0 = src.log.length;
	ok(st0.shown === st0.wanted && st0.shown > 9 && n0 === st0.wanted, `足しが読めなくても本体は全部出る（${st0.shown}/${st0.wanted} 枚）`);
	down = false; let hole = false;
	const again = await until(() => { const st = flow.stats(); if (st.shown !== st.wanted || st.pending) hole = true; return src.log.length >= n0 * 2 && st.merges > st0.merges; });
	const st1 = flow.stats(), n1 = src.log.length;
	ok(!hole, "取り直しの間も穴にならない");
	ok(again && n1 === n0 * 2 && st1.shown === st1.wanted, `待ちの後に 1 度ずつ取り直して結合し直す（取得 ${n0} → ${n1}・結合 ${st0.merges} → ${st1.merges}）`);
	await sleep(700);
	ok(src.log.length === n1, "揃った後は取り直さない");
	flow.destroy();
}
// 飛行の行き先を先に読む（prefetch・2026-12-11）：今の欲しい分の後に読む・視点の更新で止めない・着いたら取り直さずに出る
{
	const src = fakeSource(), OSAKA = [135.5, 34.69];
	const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 1, onScene: () => {} });
	flow.update(camAt(11), W, H); await sleep(5); flow.update(camAt(11), W, H); await sleep(5);
	const n0 = src.log.length;
	flow.prefetch(camAt(11, OSAKA), W, H); await sleep(5);
	const near = (l, c) => Math.hypot(nestToLonLat(l.order, l.npix)[0] - c[0], nestToLonLat(l.order, l.npix)[1] - c[1]) < 2;
	const ahead = src.log.slice(n0);
	ok(n0 > 0 && ahead.length > 0 && ahead.every(l => near(l, OSAKA)) && src.log.slice(0, n0).every(l => near(l, TOKYO)), `行き先も取る（今 ${n0}・行き先 ${ahead.length}）`);
	flow.update(camAt(11.01), W, H); await sleep(5);
	ok(flow.stats().fetching >= ahead.length, "視点が動いても行き先の取得は止めない");
	src.openAll(); await until(() => flow.stats().fetching === 0);
	const n1 = src.log.length;
	flow.prefetch(null); flow.update(camAt(11, OSAKA), W, H); await sleep(5); flow.update(camAt(11, OSAKA), W, H);
	await until(() => flow.stats().pending === 0);
	ok(src.log.length === n1 && flow.stats().pending === 0, `着いたら控えから出る（取り直し ${src.log.length - n1}）`);
	flow.destroy();
}
// 飛んでいる間は途中の視点のタイルを出さない（2026-12-17・公開の頁で基図の要求の 23〜26% を出した後に取り消していた＝ほぼ全部が飛行の途中）。
// 行き先は取る・着いたら（prefetch(null)）止めていた分を取る
{
	const src = fakeSource(), OSAKA = [135.5, 34.69], MID = [137.6, 35.2];
	const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 1, onScene: () => {} });
	flow.update(camAt(11), W, H); await sleep(5); src.openAll(); await until(() => flow.stats().fetching === 0);
	const n0 = src.log.length;
	flow.prefetch(camAt(11, OSAKA), W, H, {}, true); await sleep(5);
	const near = (l, c) => Math.hypot(nestToLonLat(l.order, l.npix)[0] - c[0], nestToLonLat(l.order, l.npix)[1] - c[1]) < 2;
	const n1 = src.log.length;
	flow.update(camAt(11, MID), W, H); await sleep(5); flow.update(camAt(11, MID), W, H); await sleep(5);
	const mid = src.log.slice(n1).filter(l => near(l, MID));
	ok(n1 > n0 && src.log.slice(n0, n1).every(l => near(l, OSAKA)) && mid.length === 0, `飛行の途中の視点は出さない（行き先 ${n1 - n0}・途中 ${mid.length}）`);
	src.openAll(); await until(() => flow.stats().fetching === 0);
	flow.prefetch(null); flow.update(camAt(11, OSAKA), W, H); await sleep(5);
	await until(() => flow.stats().pending === 0);
	ok(flow.stats().pending === 0, "着いたら出る");
	// 引きずりの先読み（flight＝false）は途中も今までどおり出す
	const n2 = src.log.length;
	flow.prefetch(camAt(11, TOKYO), W, H); flow.update(camAt(11, MID), W, H); await sleep(5);
	ok(src.log.slice(n2).some(l => near(l, MID)), "引きずりの先読みでは途中も出す");
	src.openAll(); flow.destroy();
}
// 空いた枠は行き先が先（2026-12-11 実測：後回しだと飛行中ずっと枠が来なかった）
{
	const src = fakeSource(), OSAKA = [135.5, 34.69];
	const flow = createHpxVtFlow({ source: src, concurrency: 4, mergeWait: 1, onScene: () => {} });
	flow.update(camAt(11), W, H); await sleep(5); flow.update(camAt(11), W, H); await sleep(5);
	flow.prefetch(camAt(11, OSAKA), W, H);
	const n0 = src.log.length; src.release(4); await sleep(10);
	const next = src.log.slice(n0), far = l => Math.hypot(nestToLonLat(l.order, l.npix)[0] - OSAKA[0], nestToLonLat(l.order, l.npix)[1] - OSAKA[1]) < 2;
	ok(next.length > 0 && next.every(far), `空いた枠は行き先が先（次の ${next.length} 枚）`);
	src.openAll(); flow.destroy();
}
// ── 段飛ばしの束（levels）でも建物の円（bldRange）が効く（2026-12-16 Kenji「M1 でビルの表示が遅い」：#1441 の段飛ばしの枝が円を通さず、見えている N12 全部の建物を取っていた） ──
{
	const src0 = fakeSource({ minOrder: 4, maxOrder: 12 }); src0.openAll();
	const src = { ...src0, index: async () => ({ ...(await src0.index()), levels: { step: 2, zoomOffset: 1 } }) };
	const sink = { put() {}, evict() {}, merge() {} };
	const run = async r => {
		const jobs = []; let rng = -1;
		const builder = async job => { jobs.push(job); return { origin: [139, 35], labels: [], bytes: 1000, hasB: job.kind === "b" }; };
		const flow = createHpxVtFlow({ source: src, buildings: true, concurrency: 1e6, mergeWait: 5, topMinZoom: 16, zShift: 1.5, farPx: 560, bldRange: r, bldRangeMin: 1.25, bldRangeMinCap: 2, sink, builder, style: { layers: [], schema: { buildings: { layer: "buildings" } } }, onScene: (_s, i) => { rng = i.bldRange; } });
		const cam = { center: TOKYO, zoom: 18, pitch: 75 * Math.PI / 180, bearing: 0 };
		flow.update(cam, 1920, 1080); await sleep(5); flow.update(cam, 1920, 1080); await until(() => rng >= 0 && flow.stats().pending === 0, 4000);
		const top = flow.stats().wanted; flow.destroy();
		return { b: new Set(jobs.filter(j => j.kind === "b").map(j => j.npix)).size, rng, top };
	};
	const a = await run(Infinity), b = await run(5);
	ok(a.rng === 0 && b.rng > 0 && b.b > 0 && b.b < a.b, `段飛ばしの束の東京 z18・75°：建物を取る N12 ${a.b} 枚 → 円（5 倍）の中 ${b.b} 枚・描き手への円 ${b.rng.toFixed(4)}°`);
}
// ── 引いた地球用の N0・N2 を足した基図の束（minOrder 0・段飛ばし）でも、門（minZoom）の内側で選ぶ段は足す前と同じ（2026-12-25） ──
{
	const run = async minOrder => {
		const src0 = fakeSource({ minOrder, maxOrder: 12 }); src0.openAll();
		const src = { ...src0, index: async () => ({ ...(await src0.index()), levels: { step: 2, zoomOffset: 1 } }) };
		const flow = createHpxVtFlow({ source: src, concurrency: 1e6, mergeWait: 5, minZoom: 5.5, roadsInView: true, zShift: 1.5, farPx: 560, onScene: () => {} });
		const orders = [];
		for (const [zoom, pitch] of [[5.6, 0], [5.6, 70], [6.4, 75], [8.2, 70]]) {
			const cam = { center: TOKYO, zoom, pitch: pitch * Math.PI / 180, bearing: 0 };
			flow.update(cam, 1920, 1080); await sleep(5); flow.update(cam, 1920, 1080); await until(() => flow.stats().pending === 0, 4000);
		}
		for (const l of src0.log) orders.push(l.order);
		flow.destroy();
		return orders.sort((a, b) => a - b).join(",");
	};
	const a = await run(4), b = await run(0);
	ok(a === b && !/(^|,)[0-3](,|$)/.test(b), `minOrder 0 の束でも門の内側は同じ段（N${[...new Set(b.split(","))].join("・N")}）`);
}
if (fails) { console.error(`${fails} failed`); process.exit(1); }
console.log("all passed");
