// 引いた世界＝Equal Earth（packages/equal・WebGPU だけ）。編集中の升と差し替えのある升を点で見せ、押した所・寄った所を地図へ渡す
import { kOfLat, yOfLat, pxPerUnit, unproject } from "@ortho-earth/equal/equalearth";
import { nestToLonLat } from "@ortho-earth/core/healpix";

/** 地図をこれより引くと Equal Earth へ・Equal Earth をここまで寄せると地図へ（エンジンの z。行き来が続かないよう離してある） */
export const WORLD_IN = 6.5, WORLD_OUT = 7.8;
export interface World { setStatus(cover: Set<number>, edited: Set<number>): void; close(): void }
export async function openWorld(host: HTMLElement, o: { lon: number; lat: number; zoom: number; order: number; picture(): Promise<unknown>; pick(lon: number, lat: number): void; near(lon: number, lat: number, zoom: number): void }): Promise<World> {
	const { createEqual } = await import("@ortho-earth/equal"), box = document.createElement("div"), eq = document.createElement("div"), cv = document.createElement("canvas"), life = new AbortController(), { signal } = life;
	box.className = "world"; box.append(eq); host.append(box);
	for (const ev of ["contextmenu", "wheel", "pointerdown", "pointermove", "pointerup", "click", "dblclick"]) box.addEventListener(ev, e => e.stopPropagation());   // 下の地図へ渡さない
	let app: Awaited<ReturnType<typeof createEqual>>;
	try { app = await createEqual({ target: eq, webgpuOnly: true, params: new URLSearchParams({ embed: "1", lang: "ja" }), view: `#${Math.max(1, Math.min(WORLD_IN, o.zoom)).toFixed(2)}/${o.lat.toFixed(5)}/${o.lon.toFixed(5)}`, hash: false, keyboard: false, geopbf: false, basePicture: o.picture() as never }); }
	catch (e) { box.remove(); throw e; }
	eq.append(cv); const ctx = cv.getContext("2d")!; let done = false, key = "", version = 0, dots: [number, number, boolean][] = [];
	const close = (): void => { if (done) return; done = true; life.abort(); app.destroy(); box.remove(); };
	app.on("closed", () => o.near(app.view.lon, app.view.lat, WORLD_OUT));   // Equal Earth の「地球儀」のボタン
	const draw = (): void => {
		if (done) return; requestAnimationFrame(draw); const v = app.view, W = eq.clientWidth, H = eq.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
		if (v.zoom >= WORLD_OUT) { o.near(v.lon, v.lat, v.zoom); return; }
		const k = `${v.lon},${v.lat},${v.zoom},${W},${H},${version}`; if (k === key) return; key = k;
		cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); const s = pxPerUnit(v.zoom), y0 = yOfLat(v.lat);
		for (const [lon, lat, mine] of dots) {
			const d = ((lon - v.lon + 180) % 360 + 360) % 360 - 180, x = W / 2 + d * Math.PI / 180 * kOfLat(lat) * s, y = H / 2 - (yOfLat(lat) - y0) * s; if (x < -9 || y < -9 || x > W + 9 || y > H + 9) continue;
			ctx.beginPath(); ctx.arc(x, y, mine ? 6 : 2.5, 0, 7); ctx.fillStyle = mine ? "#1f9d63" : "rgba(47,111,237,.75)"; ctx.fill(); if (mine) { ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke(); }
		}
	};
	requestAnimationFrame(draw);
	let down: [number, number, number] | null = null;
	eq.addEventListener("pointerdown", e => { down = e.isPrimary && e.button === 0 && e.target instanceof HTMLCanvasElement ? [e.clientX, e.clientY, e.timeStamp] : null; }, { capture: true, signal });
	eq.addEventListener("pointerup", e => {
		const d = down; down = null; if (!d || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 5 || e.timeStamp - d[2] > 500) return;
		const r = eq.getBoundingClientRect(), p = unproject(app.view, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); if (p) o.pick(p[0], p[1]);
	}, { capture: true, signal });
	return { setStatus(cover, edited) { const at = (n: number, mine: boolean): [number, number, boolean] => { const p = nestToLonLat(o.order, n); return [p[0], p[1], mine]; }; dots = [...[...cover].filter(n => !edited.has(n)).map(n => at(n, false)), ...[...edited].map(n => at(n, true))]; version++; }, close };
}
