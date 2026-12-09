// ?stoplog＝止まるたびに「細かい段の基図が全部出るまで」と「描画が落ち着くまで」の秒数を画面の左下に出す（2026-12-09・Kenji の画面で同じ物差しを取る）。
//   細かい段＝基図の流れ（EqualTiles）が今の視点で欲しいタイルが全部届いた時（粗い段が仮に覆っている所は「まだ」と数える）。落ち着く＝地図の idle
//   起点＝最後に動いた時刻（settle は止まってから 150 ms 後に来る＝その分を戻す）。「コピー」で全部の記録を JSON で写す
type StopMap = { on(ev: "settle", cb: () => void): unknown; once(ev: "idle", cb: () => void): unknown; getCenter(): { lng: number; lat: number }; getZoom(): number; getPitch(): number };
type Row = { at: string; fine: number | null; settle: number | null };
export function setupStopLog(map: StopMap): void {
	const rows: Row[] = [];
	(window as unknown as { __stopLog: Row[] }).__stopLog = rows;
	const box = document.createElement("div");
	box.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:99999;background:rgba(0,0,0,.72);color:#fff;font:12px/1.45 ui-monospace,Menlo,monospace;padding:6px 8px;border-radius:6px;pointer-events:auto;white-space:pre;max-width:96vw;overflow:hidden";
	const list = document.createElement("div"), btn = document.createElement("button");
	btn.textContent = "コピー"; btn.style.cssText = "margin-top:4px;font:12px sans-serif";
	btn.onclick = () => { void navigator.clipboard.writeText(JSON.stringify(rows)).then(() => { btn.textContent = "コピーしました"; setTimeout(() => { btn.textContent = "コピー"; }, 1500); }); };
	box.append(list, btn); document.body.append(box);
	const f = (v: number | null): string => v == null ? "  …  " : v.toFixed(2).padStart(5);
	const paint = (): void => { list.textContent = "場所                      細かい段  落ち着く（秒）\n" + rows.slice(-8).map(r => `${r.at.padEnd(26)}${f(r.fine)}    ${f(r.settle)}`).join("\n"); };
	const pending = (): number => { try { return (window as unknown as { __hpxvt: { stats(): { pending: number } } }).__hpxvt.stats().pending; } catch { return -1; } };
	let id = 0;
	paint();
	map.on("settle", () => {
		const my = ++id, t0 = performance.now() - 150, c = map.getCenter();
		const r: Row = { at: `${c.lng.toFixed(2)},${c.lat.toFixed(2)} z${map.getZoom().toFixed(1)} ${Math.round(map.getPitch())}°`, fine: null, settle: null };
		rows.push(r); paint();
		const tick = (): void => { if (my !== id) return; if (pending() === 0) { r.fine = +((performance.now() - t0) / 1000).toFixed(2); paint(); } else setTimeout(tick, 100); };
		tick();
		map.once("idle", () => { if (my === id) { r.settle = +((performance.now() - t0) / 1000).toFixed(2); paint(); } });
	});
}
