// /kawazu/＝河津七滝ループ橋を点群の円盤（surfel）で立体に見る頁（2026-12-23）。EqualTiles の kind "surfels"（SPEC 7 節）の束を読む最初の頁。
// 円盤は橋も地面も持っている＝地図の地形では隠さない（depthTest: false）。高さは標高（束も地図も同じ基準）。
import { startPage, dismissBoot } from "@ortho-earth/globe/page.js";
import type { ModelHandle } from "@ortho-earth/globe";

// 橋の中心と高さ（標高 m・上の路面のあたり）。カメラの center は海抜 0 m の点＝傾けると高い物は画面の上へ逃げる＝視線が橋を通るように center を h·tan(pitch) だけ先へ送る
const BRIDGE = { lon: 138.93883, lat: 34.79174, h: 190 }, D2R = Math.PI / 180;
const viewAt = (bearing: number, pitch = 60, zoom = 17.75) => {
	const d = BRIDGE.h * Math.tan(pitch * D2R), b = bearing * D2R;
	return { center: [BRIDGE.lon + d * Math.sin(b) / (111320 * Math.cos(BRIDGE.lat * D2R)), BRIDGE.lat + d * Math.cos(b) / 111320] as [number, number], zoom, pitch, bearing };
};
const HOME = viewAt(130);
const ja = (new URLSearchParams(location.search).get("lang") ?? navigator.language).startsWith("ja"), T = (j: string, e: string) => ja ? j : e;

/** scripts/build-bridge.py が glb の隣に書く置き場所（錨・一番低い点の標高・地形を抜く輪） */
interface BridgePut { anchor: [number, number]; base: number; /** 地図の地形を抜く輪（モデルが自分の地面を持つ範囲） */ cut: [number, number][] }

startPage("kawazu", async () => {
	const [{ default: orthoJapan }, { splatPlugin }, { addSurfels }] = await Promise.all([import("@ortho-earth/regions/app"), import("@ortho-earth/splat"), import("@ortho-earth/splat/surfel-tiles")]);
	const map = await orthoJapan({ target: "#map", view: location.hash || `#${HOME.zoom}/${HOME.center[1]}/${HOME.center[0]}/${HOME.pitch}t/${HOME.bearing}r`, chips: false, instruments: ["pos", "scale", "attr"], urlHash: true, persistView: false });
	map.setMaxZoom(18.3);   // これより寄ると、標高 200 m 前後のこの谷ではカメラが山の中へ入って灰色一面になる
	dismissBoot();
	map.gadget.zoom(); map.gadget.compass(); map.gadget.full(); map.gadget.shot();
	map.use(splatPlugin());
	const el = document.createElement("div"); el.id = "kz";
	el.innerHTML = `<h1>${T("河津七滝ループ橋", "Kawazu-Nanadaru loop bridge")}</h1><p data-k="s" role="status">${T("読み込み中…", "Loading…")}</p>
<div class="b"><button type="button" data-k="points" aria-pressed="true">${T("点群", "Points")}</button><button type="button" data-k="model" aria-pressed="false">${T("3Dモデル", "3D model")}</button></div>
<div class="b"><button type="button" data-k="trees" aria-pressed="true">${T("樹木", "Trees")}</button><button type="button" data-k="spin" aria-pressed="false">${T("一周する", "Orbit")}</button><button type="button" data-k="home">${T("橋へ戻る", "Back to the bridge")}</button></div>
<small>${T("点群：静岡県", "Point cloud: Shizuoka Prefecture,")} <a href="https://www.geospatial.jp/ckan/dataset/shizuoka-2021-pointcloud" target="_blank" rel="noopener">VIRTUAL SHIZUOKA</a>${T("（<a href='https://creativecommons.org/licenses/by/4.0/deed.ja' target='_blank' rel='noopener'>CC BY 4.0</a>）を加工。円盤化：", " (<a href='https://creativecommons.org/licenses/by/4.0/' target='_blank' rel='noopener'>CC BY 4.0</a>), processed. Splats: ")}<a href="https://github.com/dwg7/dorayaki" target="_blank" rel="noopener">Dorayaki</a></small>`;
	map.mapEl.append(el);
	const $ = (k: string) => el.querySelector<HTMLElement>(`[data-k="${k}"]`)!, num = (n: number) => n.toLocaleString(ja ? "ja" : "en");
	const surfels = await addSurfels(map, new URLSearchParams(location.search).get("data") ?? __SURFELS__, { onChange: s => {
		$("s").textContent = T(`円盤 ${num(s.shown)} 個・タイル ${s.tiles} 枚（Norder ${s.orders.join("・") || "–"}）`, `${num(s.shown)} splats, ${s.tiles} tiles (Norder ${s.orders.join(", ") || "–"})`) + (s.loading ? T("・読み込み中", ", loading") : "") + (s.errors ? T(`・${s.errors} 枚は読めませんでした`, `, ${s.errors} tiles failed`) : "");
	} }).catch(e => { console.error("[surfels]", e); $("s").textContent = T("点群を読めませんでした。", "Could not read the point cloud."); return null; });
	let raf = 0;
	const stop = () => { cancelAnimationFrame(raf); raf = 0; $("spin").setAttribute("aria-pressed", "false"); };
	$("spin").onclick = () => {
		if (raf) return stop();
		const z = 17.3, p = 45, b0 = map.getBearing(), t0 = performance.now(); $("spin").setAttribute("aria-pressed", "true");
		const step = (t: number) => { const a = (t - t0) / 40000 * 360; if (a >= 360) { map.jumpTo(viewAt(b0, p, z)); return stop(); } map.jumpTo(viewAt((b0 + a) % 360, p, z)); raf = requestAnimationFrame(step); };
		raf = requestAnimationFrame(step);
	};
	for (const ev of ["pointerdown", "wheel"] as const) map.mapEl.addEventListener(ev, e => { if (raf && !el.contains(e.target as Node)) stop(); }, { capture: true, passive: true });
	$("home").onclick = () => { stop(); map.flyTo(HOME); };
	// 3D モデル＝点群を測って組んだ glTF（scripts/build-bridge.py）。高さは標高そのまま＝点群と同じ基準。モデルの間は点群を全部隠す（本人の指示 2026-12-23）＝地面はモデルの中（橋の周り）と、その外の地図の地形
	let model: ModelHandle | null = null, want = false, put: BridgePut | null = null;
	const setModel = async (on: boolean) => {
		want = on; $("model").setAttribute("aria-pressed", String(on)); $("points").setAttribute("aria-pressed", String(!on)); ($("trees") as HTMLButtonElement).disabled = on;
		if (!on) { model?.clear(); model = null; map.setClipping(false); surfels?.setVisible(true); return; }
		try {
			const B = import.meta.env.BASE_URL + "bridge";
			const c: BridgePut = put ?? await fetch(B + ".json").then(r => { if (!r.ok) throw new Error(`bridge.json: HTTP ${r.status}`); return r.json() as Promise<BridgePut>; });
			put = c;
			if (!want) return;
			const m = await map.gadget.model(new URL(B + ".glb", location.href).href, { at: c.anchor, altitude: c.base, lift: false, fit: false, keep2d: true, slot: "bridge", name: "bridge" } as Parameters<typeof map.gadget.model>[1]);   // lift は公開の型にまだ無い
			if (!want) { m.clear(); return; }
			model = m; surfels?.setVisible(false); map.setClipping({ polygon: [c.cut], targets: ["terrain", "vector", "labels"], cap: false, edge: false }); $("s").textContent = T("点群を測って組んだ3Dモデル（実測とのずれ：中央値 1.9 cm）", "3D model measured from the point cloud (median deviation 1.9 cm)");
		} catch (e) { console.error("[bridge]", e); if (want) { void setModel(false); $("s").textContent = T("3Dモデルを読めませんでした。", "Could not load the 3D model."); } }
	};
	$("model").onclick = () => { if (!want) void setModel(true); }; $("points").onclick = () => { if (want) void setModel(false); };
	$("trees").onclick = () => { const on = $("trees").getAttribute("aria-pressed") !== "true"; $("trees").setAttribute("aria-pressed", String(on)); surfels?.setTrees(on); };
	window.__map = Object.assign(map, { __viewAt: viewAt }); window.__surfels = surfels;
	return map;
});
