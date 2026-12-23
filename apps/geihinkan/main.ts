// /geihinkan/＝迎賓館赤坂離宮の本館を、東京都の航空レーザ点群から測って組んだ 3D モデルで見る頁（2026-12-23）。
import { startPage, dismissBoot } from "@ortho-earth/globe/page.js";
import type { ModelHandle } from "@ortho-earth/globe";

// 建物の中心と高さ（標高 m・壁の中ほど）。center は海抜 0 m の点＝視線が建物を通るように h·tan(pitch) だけ先へ送る
const SPOT = { lon: 139.728758, lat: 35.68032, h: 42 }, D2R = Math.PI / 180, AXIS = 6.4;   // AXIS＝建物の正面の軸の傾き（真北から時計回り）
const viewAt = (bearing: number, pitch = 58, zoom = 18.1) => {
	const d = SPOT.h * Math.tan(pitch * D2R), b = bearing * D2R;
	return { center: [SPOT.lon + d * Math.sin(b) / (111320 * Math.cos(SPOT.lat * D2R)), SPOT.lat + d * Math.cos(b) / 111320] as [number, number], zoom, pitch, bearing };
};
const HOME = viewAt(180 + AXIS - 28);
const ja = (new URLSearchParams(location.search).get("lang") ?? navigator.language).startsWith("ja"), T = (j: string, e: string) => ja ? j : e;

/** glb の隣の置き場所（錨・一番低い点の標高・地図の建物を抜く輪） */
interface Put { anchor: [number, number]; base: number; cut: [number, number][] }

startPage("geihinkan", async () => {
	const { default: orthoJapan } = await import("@ortho-earth/regions/app");
	const map = await orthoJapan({ target: "#map", view: location.hash || `#${HOME.zoom}/${HOME.center[1]}/${HOME.center[0]}/${HOME.pitch}t/${HOME.bearing}r`, chips: false, instruments: ["pos", "scale", "attr"], urlHash: true, persistView: false });
	dismissBoot();
	map.gadget.zoom(); map.gadget.compass(); map.gadget.full(); map.gadget.shot();
	const el = document.createElement("div"); el.id = "gk";
	el.innerHTML = `<h1>${T("迎賓館赤坂離宮 本館", "State Guest House, Akasaka Palace")}</h1><p data-k="s" role="status">${T("読み込み中…", "Loading…")}</p>
<div class="b"><button type="button" data-k="model" aria-pressed="false">${T("3Dモデル", "3D model")}</button><button type="button" data-k="spin" aria-pressed="false">${T("一周する", "Orbit")}</button><button type="button" data-k="home">${T("正面へ戻る", "Back to the front")}</button></div>
<small>${T("屋根・軒の輪郭・高さは点群の実測。車寄せと渡り廊下の柱、軒の断面の細部、色は推定。窓や彫刻はまだありません。", "Roof, eaves outline and heights are measured. Porch and gallery posts, cornice details and colours are estimated. No windows or sculpture yet.")}<br>${T("点群：東京都デジタルツイン実現プロジェクト", "Point cloud: Tokyo Digital Twin Project,")} <a href="https://www.geospatial.jp/ckan/dataset/tokyopc-23ku-2024" target="_blank" rel="noopener">${T("区部点群データ", "23 wards, 2024")}</a>${T("（CC BY 4.0）を加工", " (CC BY 4.0), processed")}</small>`;
	map.mapEl.append(el);
	const $ = (k: string) => el.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
	let raf = 0;
	const stop = () => { cancelAnimationFrame(raf); raf = 0; $("spin").setAttribute("aria-pressed", "false"); };
	$("spin").onclick = () => {
		if (raf) return stop();
		const b0 = map.getBearing(), t0 = performance.now(); $("spin").setAttribute("aria-pressed", "true");
		const step = (t: number) => { const a = (t - t0) / 40000 * 360; if (a >= 360) { map.jumpTo(viewAt(b0)); return stop(); } map.jumpTo(viewAt((b0 + a) % 360)); raf = requestAnimationFrame(step); };
		raf = requestAnimationFrame(step);
	};
	for (const ev of ["pointerdown", "wheel"] as const) map.mapEl.addEventListener(ev, e => { if (raf && !el.contains(e.target as Node)) stop(); }, { capture: true, passive: true });
	$("home").onclick = () => { stop(); map.flyTo(HOME); };
	let model: ModelHandle | null = null, want = false, put: Put | null = null;
	const setModel = async (on: boolean) => {
		want = on; $("model").setAttribute("aria-pressed", String(on));
		if (!on) { model?.clear(); model = null; map.setClipping(false); $("s").textContent = T("地図の建物を表示中", "Showing the map's own building"); return; }
		try {
			const B = import.meta.env.BASE_URL + "geihinkan";
			const c: Put = put ?? await fetch(B + ".json").then(r => { if (!r.ok) throw new Error(`geihinkan.json: HTTP ${r.status}`); return r.json() as Promise<Put>; });
			put = c;
			if (!want) return;
			const m = await map.gadget.model(new URL(B + ".glb", location.href).href, { at: c.anchor, altitude: c.base, lift: false, fit: false, keep2d: true, slot: "geihinkan", name: "geihinkan" } as Parameters<typeof map.gadget.model>[1]);   // lift は公開の型にまだ無い
			if (!want) { m.clear(); return; }
			model = m; map.setClipping({ polygon: [c.cut], targets: ["buildings", "labels"], cap: false, edge: false }); $("s").textContent = T("点群を測って組んだ3Dモデル（屋根の実測とのずれ：中央値 3 cm）", "3D model measured from the point cloud (median roof deviation 3 cm)");
		} catch (e) { console.error("[geihinkan]", e); if (want) { void setModel(false); $("s").textContent = T("3Dモデルを読めませんでした。", "Could not load the 3D model."); } }
	};
	$("model").onclick = () => void setModel(!want);
	void setModel(true);
	window.__map = Object.assign(map, { __viewAt: viewAt });
	return map;
});
