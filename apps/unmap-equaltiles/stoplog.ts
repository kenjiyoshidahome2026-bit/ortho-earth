// ?stoplog＝止まるたびに「細かい段の基図が全部出るまで」と「描画が落ち着くまで」の秒数を画面の左下に出す（2026-12-09・Kenji の画面で同じ物差しを取る）。
//   細かい段＝基図の流れ（EqualTiles）が今の視点で欲しいタイルが全部届いた時（粗い段が仮に覆っている所は「まだ」と数える）。落ち着く＝地図の idle
//   起点＝最後に動いた時刻（settle は止まってから 150 ms 後に来る＝その分を戻す）。「コピー」で全部の記録を JSON で写す
type StopMap = { on(ev: "settle", cb: () => void): unknown; once(ev: "idle", cb: () => void): unknown; getCenter(): { lng: number; lat: number }; getZoom(): number; getPitch(): number };
type Tm = { at: number; total: number; fetch?: number; build?: number; bake?: number; net?: number; dec?: number; kb?: number; lag?: number; dem?: number; load?: [number, number, number] };
type Row = { at: string; fine: number | null; settle: number | null; /** 空白（欲しい範囲のうち何も出ていない面積）が 0 になるまでの秒数と、止まった時の空白の割合（%）（2026-12-14・ズームアウトで欠けた所を先に） */ gap?: number | null; gap0?: number; /** 止まってから細かい段が揃うまでに届いた基図の枚数と、1 枚あたりの中央値（ms）：頼んでから届くまで（順番待ち込み）・取る（通信と解読）・組む・高さを焼く（標高） */ n?: number; wait?: number; fetch?: number; build?: number; bake?: number; /** fetch の内訳：通信・解読（ms）と 1 枚の大きさ（kB・展開後）の中央値 */ net?: number; dec?: number; kb?: number; /** worker の振り分け（2026-12-10）：lag＝worker が受け取るまでの待ちの中央値・lag90＝その上位 10%・wait90＝頼んでから届くまでの上位 10%（ms）。skew＝頼んだ時にその worker が最少の worker より多く抱えていた枚数の平均。dem＝タイルの前に標高を読んだ時間の中央値（ms・DEM を先に） */ dem?: number; lag?: number; lag90?: number; wait90?: number; skew?: number };
export function setupStopLog(map: StopMap): void {
	const rows: Row[] = [];
	(window as unknown as { __stopLog: Row[] }).__stopLog = rows;
	const tm: Tm[] = (globalThis as unknown as { __hpxT: Tm[] }).__hpxT = [];
	const med = (a: number[]): number | undefined => { if (!a.length) return undefined; const b = [...a].sort((x, y) => x - y); return Math.round(b[b.length >> 1]); };
	const p90 = (a: number[]): number | undefined => { if (!a.length) return undefined; const b = [...a].sort((x, y) => x - y); return Math.round(b[Math.min(b.length - 1, Math.floor(b.length * 0.9))]); };
	const sum = (r: Row, t0: number, t1: number): void => {
		const xs = tm.filter(x => x.at >= t0 && x.at <= t1);
		r.n = xs.length; r.wait = med(xs.map(x => x.total)); r.fetch = med(xs.flatMap(x => x.fetch != null ? [x.fetch] : [])); r.build = med(xs.flatMap(x => x.build != null ? [x.build] : [])); r.bake = med(xs.flatMap(x => x.bake != null ? [x.bake] : [])); r.net = med(xs.flatMap(x => x.net != null ? [x.net] : [])); r.dec = med(xs.flatMap(x => x.dec != null ? [x.dec] : [])); r.kb = med(xs.flatMap(x => x.kb != null ? [x.kb] : []));
		r.dem = med(xs.flatMap(x => x.dem != null ? [x.dem] : [])); r.lag = med(xs.flatMap(x => x.lag != null ? [x.lag] : [])); r.lag90 = p90(xs.flatMap(x => x.lag != null ? [x.lag] : [])); r.wait90 = p90(xs.map(x => x.total));
		const sk = xs.flatMap(x => x.load ? [x.load[0] - x.load[1]] : []); r.skew = sk.length ? +(sk.reduce((a, b) => a + b, 0) / sk.length).toFixed(1) : undefined;
	};
	const box = document.createElement("div");
	box.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:99999;background:rgba(0,0,0,.72);color:#fff;font:12px/1.45 ui-monospace,Menlo,monospace;padding:6px 8px;border-radius:6px;pointer-events:auto;white-space:pre;max-width:96vw;overflow:hidden";
	const list = document.createElement("div"), btn = document.createElement("button");
	btn.textContent = "コピー"; btn.style.cssText = "margin-top:4px;font:12px sans-serif";
	btn.onclick = () => { void navigator.clipboard.writeText(JSON.stringify(rows)).then(() => { btn.textContent = "コピーしました"; setTimeout(() => { btn.textContent = "コピー"; }, 1500); }); };
	box.append(list, btn); document.body.append(box);
	const f = (v: number | null): string => v == null ? "  …  " : v.toFixed(2).padStart(5);
	const ms = (v: number | undefined): string => (v == null ? "-" : String(v)).padStart(6);
	const paint = (): void => { list.textContent = "場所                      細かい段 落ち着く 空白0(秒) 空白% 枚数  待ち込  取る(通信 解読)  組む  焼く(ms・1枚の中央値)  kB  待ち90 受取待ち(中央 90%) 偏り  DEM先\n" + rows.slice(-8).map(r => `${r.at.padEnd(26)}${f(r.fine)}  ${f(r.settle)}  ${f(r.gap ?? null)} ${String(r.gap0 ?? "-").padStart(4)} ${String(r.n ?? "-").padStart(4)}${ms(r.wait)}${ms(r.fetch)}(${ms(r.net)}${ms(r.dec)})${ms(r.build)}${ms(r.bake)}${ms(r.kb)}${ms(r.wait90)}${ms(r.lag)}${ms(r.lag90)}${ms(r.skew)}${ms(r.dem)}`).join("\n"); };
	const st = (): { pending: number; blank: number } => { try { return (window as unknown as { __hpxvt: { stats(): { pending: number; blank: number } } }).__hpxvt.stats(); } catch { return { pending: -1, blank: -1 }; } };
	let id = 0;
	paint();
	map.on("settle", () => {
		const my = ++id, t0 = performance.now() - 150, c = map.getCenter();
		const r: Row = { at: `${c.lng.toFixed(2)},${c.lat.toFixed(2)} z${map.getZoom().toFixed(1)} ${Math.round(map.getPitch())}°`, fine: null, settle: null };
		rows.push(r); paint();
		const tick = (): void => { if (my !== id) return; const now = performance.now(), s = st(); sum(r, t0, now); if (r.gap0 == null) r.gap0 = Math.round(s.blank * 100); if (r.gap == null && s.blank === 0) r.gap = +((now - t0) / 1000).toFixed(2); if (s.pending === 0) { r.fine = +((now - t0) / 1000).toFixed(2); paint(); } else { paint(); setTimeout(tick, 100); } };
		tick();
		map.once("idle", () => { if (my === id) { r.settle = +((performance.now() - t0) / 1000).toFixed(2); paint(); } });
	});
}
