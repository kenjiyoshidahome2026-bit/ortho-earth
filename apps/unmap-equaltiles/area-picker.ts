// セルを選んで端末に保存する画面（unmap の area-picker の EqualTiles 版・2026-12-04）。
// 地球儀の上に Equal Earth（packages/equal の createEqual＝/globe-map の Equal Earth と同じ部品と基図）を重ね、Norder 6 の HEALPix セル（約 100 km 角・等面積）を描く。
// 操作（Kenji 2026-12-04 カード「セルを 1 つずつ選ぶ」）：セルをタップ＝足す／外す・地図のドラッグ／ピンチ＝そのまま Equal Earth が動く。
// 入口は 2 つ：「現在地周辺を保存」（GPS の点の周り 3×3 を最初から置く）と「地図で選ぶ」（今の視点の中心の周り 3×3）。位置が取れない時は IP で推さない＝タップして選ぶ。
// 見積もり：束（OSM・緑と地名・標高）の面ごとの索引（根＋要る葉だけ）を Range で読んで正確なバイト数を足す（core planExtract）＝端末の空きと並べる。上限を越える時は地図の細かさを下げる。
// 保存は worker（save-worker.ts）＝閉じても覚え（PENDING）が残り、次に開いた時に続きから。
import { kOfLat, yOfLat, pxPerUnit, unproject } from "@ortho-earth/equal/equalearth";
import { openExtractSource, planExtract, trimPlan, hpxCellRanges, worldRanges } from "@ortho-earth/core/pmtiles-extract";
import type { ExtractPlan, ExtractSource, PMEntry } from "@ortho-earth/core/pmtiles-extract";
import { requestPersist, storageInfo } from "@ortho-earth/core/opfs-store";
import { hpxBoundary, lonLatToNest, nestToLonLat } from "@ortho-earth/core/healpix";
import { readHpxIndex } from "@ortho-earth/core/hpx-local";
import { AREA_CAP, AREA_ORDER, BUNDLES, MAX_CELLS, WORLD_MAX, areaId, cellsAround, cellsByFace, cellsCenter, cellsKm2, faceUrl, fitOrder, human, jobsFor } from "./area-cells.ts";
import type { Bundle, BundleIndex, SavedArea } from "./area-cells.ts";
import { runSave } from "./save-run.ts";

export interface PickerOptions {
	/** 重ねる先（地球儀の mapEl） */
	host: HTMLElement;
	/** 束の置き場（オンライン）。osm が無い＝保存できない */
	sources: Partial<Record<Bundle, string>> | null;
	/** 地球儀の今の視点 */
	view: () => { lon: number; lat: number; zoom: number };
	/** 端末に既にあるセル＝薄く塗る */
	saved: Set<number>;
	/** Equal Earth の基図の絵（地球儀の map.hpxHypsoPicture＝球の引いた世界と同じ EqualTiles の段彩の絵）。無ければ equal の全球ハイプソ */
	picture?: (() => Promise<unknown>) | null;
	/** 世界の土台が端末に無い＝最初の保存に足す */
	needWorld: boolean;
	/** UI と地名の言語 */
	lang: string;
}

/** 位置（[lon, lat]）。許可なし・失敗・10 秒で null */
export function locate(): Promise<[number, number] | null> {
	return new Promise(res => {
		if (!navigator.geolocation) return res(null);
		navigator.geolocation.getCurrentPosition(p => res([p.coords.longitude, p.coords.latitude]), () => res(null), { enableHighAccuracy: false, timeout: 10000, maximumAge: 10 * 60 * 1000 });
	});
}
/** 保存が終わって読み直した後に「保存しました」を出す印（sessionStorage） */
export const SAVED_KEY = "unmap-eqt.saved";
const LABEL: Record<Bundle, string> = { osm: "map", plus: "green & places", dem: "terrain", bld: "buildings" };

let open = false;
/** 開く。start＝"here"（現在地周辺）か "view"（今の視点の中心） */
export async function openAreaPicker(o: PickerOptions, start: "here" | "view"): Promise<void> {
	if (open) return; open = true;
	const box = document.createElement("div");
	box.className = "area-picker";
	o.host.append(box);
	for (const ev of ["contextmenu", "dragenter", "dragover", "dragleave", "drop"]) box.addEventListener(ev, e => e.stopPropagation());
	const sheet = document.createElement("div");
	sheet.className = "ap-sheet min";   // 始めは畳んだ姿（アイコン＋要約＋保存）＝地図とセルが広く見える
	sheet.innerHTML = `<div class="ap-msg" role="status"></div>
		<div class="ap-row"><span class="ap-k">Cells</span><button type="button" data-n="1">1</button><button type="button" data-n="3">3×3</button><button type="button" data-n="5">5×5</button><button type="button" class="ap-clear">Clear</button><span class="ap-km"></span></div>
		<div class="ap-row"><label><span class="ap-k">Map detail</span> <select class="ap-mz"></select></label> <label><span class="ap-k">Terrain</span> <select class="ap-tz"></select></label></div>
		<div class="ap-est"></div>
		<progress class="ap-prog" max="1" value="0" hidden></progress>
		<div class="ap-sum"></div>
		<div class="ap-row ap-act"><button type="button" class="ap-min" aria-label="Area settings" aria-expanded="false" title="Area settings"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l4 4-4 4-4-4zM12 13l4 4-4 4-4-4zM7 8l4 4-4 4-4-4zM17 8l4 4-4 4-4-4z"/></svg></button><button type="button" class="ap-save">Save these cells</button><button type="button" class="ap-here">📍 My location</button><button type="button" class="ap-close">Close</button></div>`;
	const $ = <T extends HTMLElement>(s: string) => sheet.querySelector(s) as T;
	const msg = $(".ap-msg"), est = $(".ap-est"), sum = $(".ap-sum"), minBtn = $<HTMLButtonElement>(".ap-min"), km = $(".ap-km"), mzSel = $<HTMLSelectElement>(".ap-mz"), tzSel = $<HTMLSelectElement>(".ap-tz"), saveBtn = $<HTMLButtonElement>(".ap-save"), prog = $<HTMLProgressElement>(".ap-prog");
	minBtn.addEventListener("click", () => { const min = sheet.classList.toggle("min"); minBtn.setAttribute("aria-expanded", String(!min)); minBtn.classList.toggle("on", !min); });

	// ── 状態 ──
	const cells = new Set<number>();
	let side = 3, saving = false, closed = false;
	const life = new AbortController(), signal = life.signal;
	const g0 = o.view();
	// ── 束の目録（細かさの選択肢と見積もりに） ──
	const indexes = new Map<Bundle, Promise<BundleIndex | null>>();
	for (const b of BUNDLES) { const base = o.sources?.[b]; if (base) indexes.set(b, (readHpxIndex(base, null, (u, i) => fetch(u, i), b) as Promise<BundleIndex>).catch(() => null)); }
	const idxOf = async (b: Bundle) => (await indexes.get(b)) ?? null;
	void Promise.all([idxOf("osm"), idxOf("dem")]).then(([osm, dem]) => {
		const om = osm?.maxOrder ?? 12, dm = dem?.maxOrder ?? 9;
		mzSel.innerHTML = Array.from({ length: Math.max(1, om - 8 + 1) }, (_, i) => 8 + i).map(n => `<option value="${n}"${n === om ? " selected" : ""}>up to Norder ${n}${n === om ? " (buildings)" : ""}</option>`).join("");
		tzSel.innerHTML = `<option value="">off</option>` + (dem ? Array.from({ length: Math.max(1, dm - 6 + 1) }, (_, i) => 6 + i).map(n => `<option value="${n}"${n === dm ? " selected" : ""}>up to Norder ${n}</option>`).join("") : "");
		if (!dem) tzSel.disabled = true;
		changed();
	});
	// ── Equal Earth（/globe-map と同じ部品） ──
	const { createEqual } = await import("@ortho-earth/equal");
	const eqBox = document.createElement("div"); eqBox.className = "ap-eq"; box.append(eqBox);
	const app = await createEqual({ target: eqBox, webgpuOnly: true, params: new URLSearchParams({ embed: "1", lang: o.lang }), view: `#${Math.min(8, Math.max(1, g0.zoom)).toFixed(2)}/${g0.lat.toFixed(5)}/${g0.lon.toFixed(5)}`, hash: false, keyboard: false, geopbf: false, ...(o.picture ? { basePicture: o.picture() as never } : {}) });
	const cv = document.createElement("canvas"); cv.className = "ap-draw"; eqBox.append(cv);
	box.append(sheet);
	const ctx = cv.getContext("2d")!;
	app.on("closed", () => close());   // Equal Earth の「地球儀」＝閉じる

	const size = (): [number, number] => [eqBox.clientWidth, eqBox.clientHeight];
	const project = (lon: number, lat: number, lonRef: number): [number, number] => {
		const v = app.view, [W, H] = size(), s = pxPerUnit(v.zoom); let d = lon - v.lon; d = ((d + 180) % 360 + 360) % 360 - 180;
		const dr = ((lonRef - v.lon + 180) % 360 + 360) % 360 - 180; if (Math.abs(d - dr) > 180) d += d < dr ? 360 : -360;
		return [W / 2 + d * Math.PI / 180 * kOfLat(lat) * s, H / 2 - (yOfLat(lat) - yOfLat(v.lat)) * s];
	};
	const llAt = (cx: number, cy: number): [number, number] | null => { const r = eqBox.getBoundingClientRect(); return unproject(app.view, cx - r.left - r.width / 2, cy - r.top - r.height / 2); };
	const cellPx = () => 100 / 6371 * pxPerUnit(app.view.zoom);   // セルの 1 辺の画面の長さ（おおよそ）
	const fitView = (list: number[]) => {   // セルの集まりが画面の 6 割ほどに収まる視点
		if (!list.length) return;
		const [lon, lat] = cellsCenter(list), [W, H] = size(), span = Math.sqrt(list.length) * 1.6 + 1;   // セルの並びのおおよその幅（セルの数）
		const z = Math.log2(0.6 * Math.min(W, H - 160) / (span * 100 / 6371 * 256 / (2 * Math.PI)));
		app.setView({ lon, lat, zoom: Math.max(1, Math.min(8, z)) });
	};
	const place = (lon: number, lat: number, n = side) => { cells.clear(); for (const c of cellsAround(lon, lat, n)) if (!o.saved.has(c)) cells.add(c); changed(); };

	// ── 描く（変わった時だけ） ──
	let drawKey = "";
	const ring = new Map<number, { pts: [number, number][]; lon: number }>();
	const ringOf = (n: number) => { let r = ring.get(n); if (!r) { r = { pts: hpxBoundary(AREA_ORDER, n, 4), lon: nestToLonLat(AREA_ORDER, n)[0] }; if (ring.size > 20000) ring.clear(); ring.set(n, r); } return r; };
	function path(n: number): void {   // 縁は中心の経度から続ける＝裏の経線をまたぐセルを左右に裂かない
		const r = ringOf(n);
		r.pts.forEach(([lon, lat], i) => { const [x, y] = project(lon, lat, r.lon); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
		ctx.closePath();
	}
	/** 画面に見えるセル（画面を cellPx/2 の網で引く） */
	function visibleCells(): Set<number> {
		const [W, H] = size(), step = Math.max(6, cellPx() / 2), out = new Set<number>(), r = eqBox.getBoundingClientRect();
		for (let y = 0; y <= H; y += step) for (let x = 0; x <= W; x += step) { const ll = llAt(r.left + x, r.top + y); if (ll) out.add(lonLatToNest(ll[0], ll[1], AREA_ORDER)); }
		return out;
	}
	function draw(): void {
		if (closed) return;
		requestAnimationFrame(draw);
		const [W, H] = size(), dpr = Math.min(devicePixelRatio || 1, 2), v = app.view;
		const key = `${v.lon},${v.lat},${v.zoom},${W},${H},${[...cells].join()}`;
		if (key === drawKey) return; drawKey = key;
		if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
		const big = cellPx() >= 10;
		if (big) {   // セルの網（寄った時だけ＝引くと線で埋まる）
			ctx.beginPath(); for (const n of visibleCells()) path(n);
			ctx.strokeStyle = "rgba(43,59,87,.22)"; ctx.lineWidth = 0.7; ctx.stroke();
		}
		if (o.saved.size) { ctx.beginPath(); for (const n of o.saved) path(n); ctx.fillStyle = "rgba(46,160,90,.22)"; ctx.fill(); ctx.strokeStyle = "rgba(46,160,90,.85)"; ctx.lineWidth = 1; ctx.stroke(); }   // 端末にあるセル
		if (cells.size) { ctx.beginPath(); for (const n of cells) path(n); ctx.fillStyle = "rgba(31,120,220,.22)"; ctx.fill(); ctx.strokeStyle = "#1f78dc"; ctx.lineWidth = big ? 1.6 : 1; ctx.stroke(); }
	}
	requestAnimationFrame(draw);

	// ── 指：短いタップ＝そのセルを足す／外す。ドラッグ・長押しは地図の物 ──
	let tap: [number, number, number] | null = null;
	box.addEventListener("pointerdown", e => {
		if (saving || !(e.target as HTMLElement).closest(".ap-eq") || (e.target as HTMLElement).closest("button, select, input, a, #gadgets, #dock")) return;
		tap = e.isPrimary ? [e.clientX, e.clientY, performance.now()] : null;
	}, { capture: true });
	addEventListener("pointerup", e => {
		const t = tap; tap = null;
		if (!t || saving || e.pointerType === "mouse" && e.button !== 0) return;
		if (Math.hypot(e.clientX - t[0], e.clientY - t[1]) > 8 || performance.now() - t[2] > 450) return;
		if (!(e.target as HTMLElement).closest?.(".ap-eq canvas")) return;
		const ll = llAt(e.clientX, e.clientY); if (!ll) return;
		const n = lonLatToNest(ll[0], ll[1], AREA_ORDER);
		if (o.saved.has(n)) { say("This cell is already saved on this device."); return; }
		if (cells.has(n)) cells.delete(n);
		else if (cells.size >= MAX_CELLS) { say(`Up to ${MAX_CELLS} cells in one save. Save these first, then choose more.`); return; }
		else cells.add(n);
		say(""); changed();
		if (cellPx() < 10) app.setView({ lon: ll[0], lat: ll[1], zoom: Math.min(8, app.view.zoom + Math.log2(24 / cellPx())) });   // 小さすぎて押し分けられない＝寄る
	}, { capture: true, signal });
	addEventListener("pointercancel", () => { tap = null; }, { capture: true, signal });

	// ── 見積もり ──
	const sources = new Map<string, Promise<ExtractSource>>(), caches = new Map<string, Map<number, PMEntry[]>>();
	const srcOf = (url: string) => { let p = sources.get(url); if (!p) { p = openExtractSource(url); p.catch(() => sources.delete(url)); sources.set(url, p); } return p; };
	const planOf = async (url: string, ranges: [number, number][], minZoom: number, maxZoom: number, sig?: AbortSignal): Promise<ExtractPlan> => {
		const cache = caches.get(url) ?? new Map(); caches.set(url, cache);
		return planExtract(await srcOf(url), ranges, { minZoom, maxZoom, bbox: [-180, -90, 180, 90], cache, signal: sig });
	};
	/** 束 b の、選んだセルの面ごとの計画（束の一番細かい段まで＝細かさの選び直しは trimPlan） */
	const plansFor = async (b: Bundle, list: number[], sig: AbortSignal): Promise<{ plans: ExtractPlan[]; index: BundleIndex } | null> => {
		const idx = await idxOf(b), base = o.sources?.[b]; if (!idx || !base) return null;
		const plans = await Promise.all([...cellsByFace(list)].map(([face, xy]) => { const u = faceUrl(base, idx, face); return u ? planOf(u, hpxCellRanges(AREA_ORDER, xy, idx.minOrder, idx.maxOrder), idx.minOrder, idx.maxOrder, sig) : null; }));
		return { plans: plans.filter((p): p is ExtractPlan => !!p), index: idx };
	};
	const bytesAt = (plans: ExtractPlan[], max: number) => plans.reduce((s, p) => s + trimPlan(p, Math.min(max, p.maxZoom)).bytes, 0);
	let worldBytes: Promise<number> | null = null;
	const worldOf = () => worldBytes ??= Promise.all((["osm", "dem"] as const).map(async b => {
		const idx = await idxOf(b), base = o.sources?.[b], wmax = WORLD_MAX[b]; if (!idx || !base || wmax == null) return 0;
		const max = Math.min(wmax, idx.maxOrder);
		const ps = await Promise.all(idx.faces.map(f => planOf(faceUrl(base, idx, f.face)!, worldRanges(idx.minOrder, max), idx.minOrder, max).then(p => p.bytes, () => 0)));
		return ps.reduce((s, n) => s + n, 0);
	})).then(v => v.reduce((s, n) => s + n, 0));
	let estAc: AbortController | null = null, estT = 0, chosen: Partial<Record<Bundle, number | null>> = {}, ready = false;
	function changed(): void {
		const n = cells.size;
		km.textContent = n ? `${n} cell${n > 1 ? "s" : ""} · ≈ ${Math.round(cellsKm2(n)).toLocaleString("en")} km²` : ""; sum.textContent = km.textContent || "Tap cells to choose";
		sheet.querySelectorAll<HTMLButtonElement>("[data-n]").forEach(btn => btn.classList.toggle("on", (+btn.dataset.n!) ** 2 === n));
		ready = false; saveBtn.disabled = true;
		if (!n) { est.textContent = "Tap cells on the map to choose them. Tap again to remove one."; return; }
		if (!o.sources?.osm) { est.textContent = "Saving needs the online map sources."; return; }
		est.textContent = "Estimating size…";
		clearTimeout(estT); estAc?.abort();
		estT = window.setTimeout(estimate, 350);
	}
	async function estimate(): Promise<void> {
		if (!cells.size || !o.sources) return;
		const ac = estAc = new AbortController(), list = [...cells], want = +mzSel.value || 12, tz = tzSel.value ? +tzSel.value : null;
		try {
			const [osm, plus, dem, bld] = await Promise.all([plansFor("osm", list, ac.signal), plansFor("plus", list, ac.signal), tz != null ? plansFor("dem", list, ac.signal) : null, plansFor("bld", list, ac.signal)]);
			if (!osm) throw new Error("map index not reachable");
			const tb = dem ? bytesAt(dem.plans, tz!) : 0;
			const pmax = plus?.index.maxOrder ?? 0;
			// 緑と地名は地図の細かさに合わせる（束の一番細かい段まで）。建物は地図の細かさが建物の段（Norder 12）に届く時だけ
			const bmin = bld?.index.minOrder ?? 99, bAt = (o2: number) => bld && o2 >= bmin ? bytesAt(bld.plans, Math.min(o2, bld.index.maxOrder)) : 0;
			const [mz, mb] = fitOrder(o2 => bytesAt(osm.plans, o2) + (plus ? bytesAt(plus.plans, Math.min(o2, pmax)) : 0) + bAt(o2), want, AREA_CAP - tb, Math.max(8, osm.index.minOrder));
			const wb = o.needWorld ? await worldOf().catch(() => 0) : 0;
			const st = await storageInfo(), free = st.quota != null && st.usage != null ? st.quota - st.usage : null, total = mb + tb + wb;
			if (ac.signal.aborted) return;
			chosen = { osm: mz, plus: plus ? Math.min(mz, pmax) : null, dem: dem ? tz : null, bld: bld && mz >= bmin ? Math.min(mz, bld.index.maxOrder) : null };
			const lines = [`Map ${human(mb)}${mz < want ? ` (detail lowered to Norder ${mz} to stay under ${human(AREA_CAP)})` : ""}`];
			if (tz != null) lines.push(`terrain ${human(tb)}`);
			if (wb) lines.push(`world overview ${human(wb)} (once)`);
			const fits = free == null || total < free * 0.9;
			est.innerHTML = `${lines.join(" · ")}<br><b>Total ${human(total)}</b> · free on this device ${human(free)}${fits ? "" : ` · <b class="ng">not enough space</b>`}`;
			sum.textContent = `${km.textContent} · ${human(total)}${fits ? "" : " · not enough space"}`;
			ready = fits; saveBtn.disabled = !fits;
		} catch (e) {
			if (ac.signal.aborted) return;
			est.textContent = `Could not read the map sources: ${(e as Error).message}`; sum.textContent = `${km.textContent} · size unknown (open the settings)`;
		}
	}
	mzSel.addEventListener("change", changed); tzSel.addEventListener("change", changed);
	sheet.querySelectorAll<HTMLButtonElement>("[data-n]").forEach(b => b.addEventListener("click", () => {
		side = +b.dataset.n!;
		const [lon, lat] = cells.size ? cellsCenter([...cells]) : [app.view.lon, app.view.lat];
		place(lon, lat, side); fitView([...cells]);
	}));
	$(".ap-clear").addEventListener("click", () => { cells.clear(); changed(); });

	// ── 保存 ──
	saveBtn.addEventListener("click", async () => {
		if (!cells.size || !o.sources || !ready || saving) return;
		saving = true; void requestPersist();   // 押した時＝利用者の操作の内（Safari は操作の内でないと持続保存を断る）
		const id = areaId(), list = [...cells].sort((a, b) => a - b);
		const src: Partial<Record<Bundle, { base: string; index: BundleIndex }>> = {};
		for (const b of BUNDLES) { const idx = await idxOf(b), base = o.sources[b]; if (idx && base && chosen[b] != null) src[b] = { base, index: idx }; }
		const jobs = jobsFor({ cells: list, maxOrder: chosen, world: o.needWorld }, src, id);
		const area: SavedArea = { id, order: AREA_ORDER, cells: list, savedAt: new Date().toISOString(), maxOrder: chosen, bytes: 0, made: Object.fromEntries(BUNDLES.map(b => [b, src[b]?.index.made ?? null])) };
		saveBtn.disabled = true; prog.hidden = false; mzSel.disabled = tzSel.disabled = true;
		const closeBtn = $<HTMLButtonElement>(".ap-close"); closeBtn.textContent = "Stop";
		const [lon, lat] = cellsCenter(list), center = `#8/${lat.toFixed(4)}/${lon.toFixed(4)}`;
		const res = await runSave(jobs, area, p => {
			if (p.phase === "index") { say(`Indexing place names (${p.index + 1}/${p.count})…`); prog.value = p.total ? p.bytes / p.total : 0; return; }
			const b = BUNDLES.find(k => p.dir.endsWith("/" + k)) ?? "osm", what = p.name === "index.json" ? `${LABEL[b]} index` : p.name.includes("-world") ? `world overview (${LABEL[b]})` : LABEL[b];
			say(p.phase === "plan" ? `Reading the index for the ${what} (${p.index + 1}/${p.count})…` : `Saving ${what} (${p.index + 1}/${p.count}) · ${human(p.bytes)} of ${human(p.total)}`);
			prog.value = p.total ? (p.index + p.bytes / p.total) / p.count : p.index / p.count;
		}, stop => { closeBtn.onclick = () => { stop(); }; });
		if (res.ok) { say("Saved. Opening the area…"); try { sessionStorage.setItem(SAVED_KEY, String(jobs.length)); } catch { /* 札が出ないだけ */ } location.hash = center; location.reload(); return; }
		saving = false; closeBtn.textContent = "Close"; closeBtn.onclick = null; prog.hidden = true; mzSel.disabled = false; tzSel.disabled = !indexes.has("dem");
		say(res.cancelled ? "Stopped. You can resume it later from the Data card." : `Saving failed: ${res.message}. Try again — it continues where it stopped.`);
		changed();
	});
	function say(t: string): void { msg.textContent = t; msg.hidden = !t; }
	$(".ap-close").addEventListener("click", () => { if (!saving) close(); });
	$(".ap-here").addEventListener("click", () => goHere());
	function close(): void {
		if (closed) return; closed = true; open = false; estAc?.abort();
		life.abort();
		box.style.opacity = "0"; box.style.pointerEvents = "none";   // 消えていく間も下の地図（データの札のボタン）を押せる
		setTimeout(() => { try { app.destroy(); } catch { /* 済み */ } box.remove(); }, 250);
	}
	async function goHere(): Promise<void> {
		say("Finding your location…");
		const loc = await locate();
		if (closed) return;
		if (loc) { say(""); place(loc[0], loc[1], side); fitView([...cells]); }
		else { say("Couldn't get your location. Tap the cells you want to save."); changed(); }
	}

	// ── 始め ──
	say("");
	if (start === "here") await goHere();
	else { place(g0.lon, g0.lat, side); fitView([...cells]); }
	requestAnimationFrame(() => box.classList.add("on"));
}
