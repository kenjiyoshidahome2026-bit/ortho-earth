// ガジェット：GISファイルのドラッグ＆ドロップ取り込み（dropFile）。標準装備でなくオプトイン＝
// orthoJapan() の戻り値から map.gadget.dropFile() で搭載する（v1 ortho-map の gadget 作法＝this が map）。
// #map にGISファイルを落とすと geopbf がFileを拡張子で振り分けデコード→GeoPBF化→gint（GeoPBF-native
// GPUレンダラ）の単一スロットへ載せる。対応＝GeoJSON/TopoJSON/Shapefile(zip)/FlatGeobuf/KML(kmz)/GPX/CZML/GML/
// GeoPBF＋自動gunzip（geopbf が食える全形式＝拡張子判定は geopbf 側）。COG/GeoParquet/glTF(GLB) は app.js の INTAKE 表が自前で描く。
// glTF/GLB（3D 模型）は地理座標を持たない＝落とした地点（unprojectAt＝登録側が注入）を loadFile(file, { at }) で添える（2026-09-20）。
// 描画・ホバー/クリック識別・データへのカメラ寄せは applyGintData が担い、それを束ねた手綱 loadFile(file)＝
// geopbf(file,{gint:true})→applyGintData を登録側が注入する（グローバルに手を伸ばさない掟）。
// gint 単一スロットは海岸線/14条筆と共有＝毎回置き換え（複数ドロップは素直に「最後の1枚が勝つ」）。
// 進捗は geopbf の window発火 ConvertProgress（detail: {name, loaded, total}）を拾って歩を出す。
// signal＝destroy 時のリスナ解除。DOMは自給＝#map直下の後置（z-index全廃＝DOM順の裁き）。

import { tr } from "../i18n.ts";
import type { GeoPBF, LonLat } from "../../globe.d.ts";
import type { GlobeMap } from "../types/map.ts";
import type { IntakeResult } from "../types/install.ts";
const t = tr();
/** 共有シーン台本（type:"scenes"・demo/scene-format.md）。中身はプレーヤーが読む */
export interface SceneDoc { type: "scenes"; title?: string; [k: string]: unknown }
/** yieldTo＝編集がドロップを持つ間は譲る・loadFile＝取り込みの一本道（ctx＝{ at }）・clearGint＝全部消す・playScene＝台本の上映・busy＝上映中・unprojectAt＝落とした地点 */
export interface DropFileOpts {
	yieldTo?: () => unknown; loadFile: (file: File, ctx?: object) => Promise<IntakeResult | GeoPBF | undefined>; clearGint?: () => void; playScene?: (scene: SceneDoc) => unknown; busy?: () => boolean;
	signal?: AbortSignal; onLoad?: (pbf: GeoPBF, file: File) => unknown; unprojectAt?: ((clientX: number, clientY: number) => LonLat | null) | null;
}
/** 取り込みの手綱（say＝トースト・clear＝図形を消す・destroy＝DOM を外す） */
export interface DropFileHandle { say(text: string, sticky?: boolean): void; clear(): void; destroy(): void }

// 落としたファイルが共有シーン台本(type:"scenes")か嗅ぎ分ける（demo/scene-format.md §0）。
//   .scenes / .scenes.gz（正典・単一サフィックス＋gzip）は確定／.json・.geojson は先頭64KBに discriminator があるか覗いてから全 parse（巨大 geojson を無駄に読まない）。
//   権威は中身の type:"scenes"（geopbf の掟＝IF は type で見分ける に揃える。geojson=FeatureCollection）。
//   gzip は拡張子でなく中身の印（1f 8b）で判定＝.scenes のまま gzip でも通る（解凍はブラウザ標準 DecompressionStream・依存ゼロ）。
export const gunzipText = async (bytes: BodyInit): Promise<string> => await new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"))).text();
export async function sniffScene(file: File): Promise<SceneDoc | null> {
	const name = (file.name || "").toLowerCase();
	const isSceneExt = name.endsWith(".scenes") || name.endsWith(".scenes.gz");
	if (!isSceneExt && !/\.(json|geojson)$/.test(name)) return null;
	try {
		let text: string;
		if (isSceneExt) {
			const buf = new Uint8Array(await file.arrayBuffer());
			text = (buf[0] === 0x1f && buf[1] === 0x8b) ? await gunzipText(buf) : new TextDecoder().decode(buf);
		} else {   // 素の .json/.geojson＝まず覗く（無ければ geopbf に譲る）
			const head = await file.slice(0, 65536).text();
			if (!/["']type["']\s*:\s*["']scenes["']/.test(head)) return null;
			text = await file.text();
		}
		const obj = JSON.parse(text);
		return obj && obj.type === "scenes" ? obj : null;
	} catch (e) { console.warn("[dropFile] scene parse failed", file.name, e); return null; }
}

// KML の Tour を嗅ぐ＝.kml の中に <Tour>（kml: / gx: 接頭辞も）があれば台本に直す（中身は gadgets/kml-tour.ts＝Tour の無い KML では読み込まない）。
//   距離（m）→ zoom は今の画面の比（注視点までの距離 view.eye.distM と zoom）＝permalink と同じく画面の大きさに依る
export async function sniffKmlTour(file: File, map: Pick<GlobeMap, "view">): Promise<SceneDoc | null> {
	if (!/\.kml$/i.test(file.name || "")) return null;
	try {
		const text = await file.text();
		if (!/<(?:\w+:)?Tour\b/.test(text)) return null;
		const v = map.view, distNow = +((v.eye as { distM?: number } | undefined)?.distM ?? NaN);
		const zoomOfDist = (m: number) => Number.isFinite(distNow) && distNow > 0 ? v.zoom + Math.log2(distNow / m) : 22 - Math.log2(Math.max(1, m) / 40);
		return (await import("./kml-tour.ts")).kmlTourToScenes(text, zoomOfDist) as SceneDoc | null;
	} catch (e) { console.warn("[dropFile] KML tour", file.name, e); return null; }
}

// busy＝上映中判定（app が注入・任意）：デモ/シーン再生の上映中はドロップを無視する（上映と積み込み・flyTo が喧嘩しない）。
// opts.onLoad(pbf, file)＝読込成功の通知（埋め込みアプリが結果を受け取る口・1.0.5〜。旧＝loadFile を差し替えて横取りするしかなかった）
export function dropFile(this: GlobeMap, { yieldTo, loadFile, clearGint, playScene, busy, signal, onLoad, unprojectAt }: DropFileOpts = {} as DropFileOpts): DropFileHandle | (() => void) {
	const mapEl = this.mapEl;
	if (mapEl.querySelector("#dropzone")) return () => {};   // 二重搭載は無害

	// ドロップゾーン（ドラッグ中だけ現れる全面カバー）。pointerEvents:none＝ドラッグ判定は mapEl で拾い、
	// ゾーン自身はイベントを食わない（dragleave のちらつき源にしない）。
	const zone = document.createElement("div");
	zone.id = "dropzone";
	Object.assign(zone.style, {
		position: "absolute", inset: "0", display: "none",
		alignItems: "center", justifyContent: "center",
		background: "rgba(20,28,40,.32)", pointerEvents: "none",
	});
	const card = document.createElement("div");
	Object.assign(card.style, {
		padding: "22px 30px", borderRadius: "12px",
		border: "2.5px dashed rgba(255,255,255,.85)", background: "rgba(30,40,56,.5)",
		textAlign: "center", whiteSpace: "pre-line",
		font: "600 15px/1.6 system-ui, sans-serif", color: "#fff",
	});
	card.textContent = t("Drop GIS files / scenes here\nGeoJSON / Shapefile(zip) / KML / GPX / FlatGeobuf / GeoParquet / COG(GeoTIFF) / glTF(GLB) / raster GeoPackage / MBTiles / .scenes");
	zone.append(card);
	mapEl.append(zone);

	// 進捗/結果トースト（左下・数秒で自動退場）。sticky＝処理中は残す。
	const toast = document.createElement("div");
	toast.id = "drop-toast";
	Object.assign(toast.style, {
		position: "absolute", left: "12px", bottom: "12px", display: "none",
		maxWidth: "60%", padding: "8px 12px", borderRadius: "8px",
		background: "rgba(20,28,40,.82)", color: "#fff", whiteSpace: "pre-line",
		font: "500 12px/1.45 system-ui, sans-serif", pointerEvents: "none",
	});
	mapEl.append(toast);
	let toastT = 0;
	const say = (t: string, sticky?: boolean) => {
		toast.textContent = t; toast.style.display = t ? "block" : "none";
		clearTimeout(toastT);
		if (t && !sticky) toastT = setTimeout(() => { toast.style.display = "none"; }, 3500);
	};

	// クリアボタン（右上・図形が載っている間だけ表示）。押すと gint スロットを空にしドロップ図形を消す。
	const clearBtn = document.createElement("button");
	clearBtn.id = "dropclear-btn"; clearBtn.type = "button";
	clearBtn.textContent = t("✕ Clear shapes");
	Object.assign(clearBtn.style, {
		position: "absolute", top: "12px", right: "150px", display: "none",   // 右上の #chips 帯（right:10px・縦積み）の左へ寄せる
		padding: "7px 12px", borderRadius: "8px", border: "none", cursor: "pointer",
		background: "rgba(20,28,40,.82)", color: "#fff",
		font: "600 12px/1 system-ui, sans-serif", boxShadow: "0 1px 4px rgba(0,0,0,.25)",
	});
	mapEl.append(clearBtn);
	const showClear = (on: boolean) => { clearBtn.style.display = on ? "block" : "none"; };
	clearBtn.addEventListener("click", () => { clearGint?.(); showClear(false); showTour(null); say(t("Shapes cleared")); }, { signal });

	// KML の Tour（2026-12・本人裁定＝落としてすぐ上映しない）：地物を載せたら下中央に「▶ ツアーを再生」を出し、押されたら上映。
	// 上映中はマウスを動かす（タップする）と同じ場所に「■ 停止」が 3 秒出る＝押すと止めて再生ボタンへ戻る。終演でも再生ボタンへ戻る（何度でも見られる）
	const btnStyle = {
		position: "absolute", left: "50%", bottom: "28px", transform: "translateX(-50%)", display: "none",
		padding: "10px 18px", borderRadius: "999px", border: "none", cursor: "pointer", whiteSpace: "nowrap", maxWidth: "80%", overflow: "hidden", textOverflow: "ellipsis",
		background: "rgba(20,28,40,.86)", color: "#fff", font: "600 14px/1 system-ui, sans-serif", boxShadow: "0 2px 8px rgba(0,0,0,.35)",
	};
	const tourBtn = document.createElement("button");
	tourBtn.id = "droptour-btn"; tourBtn.type = "button";
	Object.assign(tourBtn.style, btnStyle);
	const stopBtn = document.createElement("button");
	stopBtn.id = "droptour-stop"; stopBtn.type = "button"; stopBtn.textContent = t("■ Stop");
	Object.assign(stopBtn.style, btnStyle);
	mapEl.append(tourBtn);
	let tourDoc: SceneDoc | null = null, touring = false, stopT = 0;
	const hideStop = () => { clearTimeout(stopT); stopBtn.style.display = "none"; };
	function showTour(doc: SceneDoc | null, name = "") {
		tourDoc = doc;
		if (doc) tourBtn.textContent = t("▶ Play tour: $1", doc.title || name.replace(/\.kml$/i, ""));
		tourBtn.style.display = doc && !touring ? "block" : "none";
	}
	const endTour = () => { touring = false; hideStop(); showTour(tourDoc); };
	tourBtn.addEventListener("click", e => {
		e.stopPropagation();
		if (!tourDoc || touring) return;
		touring = true; tourBtn.style.display = "none";
		const started = this.playScenes(tourDoc, { onEnd: endTour });
		if (started === false) { endTour(); say(t("Failed to load: $1", tourDoc.title || "tour")); }
	}, { signal });
	stopBtn.addEventListener("click", e => { e.stopPropagation(); this.stopScenes(); endTour(); }, { signal });
	// 上映の黒幕・字幕より前に出す＝出すたびに末尾へ付け直す（z-index を使わない＝DOM 順の裁き）
	const flashStop = () => {
		if (!touring) return;
		if (stopBtn.parentNode !== mapEl || mapEl.lastElementChild !== stopBtn) mapEl.append(stopBtn);
		stopBtn.style.display = "block";
		clearTimeout(stopT); stopT = setTimeout(hideStop, 3000);
	};
	window.addEventListener("pointermove", flashStop, { signal });
	window.addEventListener("pointerdown", flashStop, { signal });

	// Files を含むドラッグだけ受ける（テキスト等の巻き込みを弾く）。
	const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
	// 子要素の出入りで dragenter/leave が乱発する＝深さカウンタでゾーンのちらつきを消す。
	let depth = 0;
	const arm = (on: boolean) => { zone.style.display = on ? "flex" : "none"; };

	mapEl.addEventListener("dragenter", e => { if (!hasFiles(e)) return; e.preventDefault(); if (++depth === 1) arm(true); }, { signal });
	mapEl.addEventListener("dragover", e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; }, { signal });
	mapEl.addEventListener("dragleave", e => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; arm(false); } }, { signal });
	mapEl.addEventListener("drop", async e => {
		if (!hasFiles(e)) return;
		e.preventDefault(); depth = 0; arm(false);
		const files = Array.from(e.dataTransfer!.files || []);
		if (!files.length) return;
		if (yieldTo?.()) return;   // 編集ガジェットが載っている＝ドロップはエディタの取込へ（ビューアは黙って譲る）
		if (busy?.()) { say(t("🎬 Drop disabled during playback")); return; }   // デモ中はドロップ禁止（無視）＝台本もGISファイルも受けない
		const at = unprojectAt ? unprojectAt(e.clientX, e.clientY) : null;   // 落とした地点（球外＝null＝形式側が画面中心で補う）。3D 模型の置き場所
		for (const file of files) {   // 単一スロット置き換え＝順に読み最後の1枚が残る
			const scene = playScene ? await sniffScene(file) : null;   // シーン台本(.scenes / type:"scenes")＝プレーヤーへ回す（geopbf に渡さない）
			if (scene) { say(t("🎬 Playing scene: $1", scene.title || file.name)); playScene!(scene); continue; }
			// KML の Tour（2026-12・KML 2.3）＝地物を載せてから、Tour を台本に直して上映（.kml のみ・KMZ の中の Tour は読まない）
			showTour(null);   // 新しいファイル＝前のツアーのボタンは外す
			const tour = playScene ? await sniffKmlTour(file, this) : null;
			if (tour) {   // 地物を載せて（データへ寄る）、再生ボタンを出す＝上映は押されてから
				say(t("Loading: $1 …", file.name), true);
				try {
					const pbf = await loadFile(file, { at });
					if (pbf) { showClear(true); try { onLoad?.(pbf as GeoPBF, file); } catch (e) { console.error("[dropFile] onLoad", e); } }
					say(t("Showing: $1 ($2 features) — hover/click to identify", file.name, (pbf as { length?: number | string } | undefined)?.length ?? "?"));
				} catch (err) { console.error("[dropFile]", file.name, err); say(""); }
				showTour(tour, file.name);
				continue;
			}
			say(t("Loading: $1 …", file.name), true);
			try {
				const pbf = await loadFile(file, { at });
				if (!pbf) { say(t("Failed to load: $1", file.name)); continue; }
				showClear(true);   // 図形が載った＝消去ボタンを出す（新しいドロップは前図形を置き換え＝ボタンは出たまま）
				try { onLoad?.(pbf as GeoPBF, file); } catch (e) { console.error("[dropFile] onLoad", e); }
				say(t("Showing: $1 ($2 features) — hover/click to identify", file.name, (pbf as { length?: number | string }).length ?? "?"));
			} catch (err) {
				console.error("[dropFile]", file.name, err);
				say(t("Error: $1\n$2", file.name, (err as Error)?.message || err as string));
			}
		}
	}, { signal });

	// 変換進捗（大きな Shapefile 等で効く）。バイト比＝loaded/total。
	window.addEventListener("ConvertProgress", e => {
		const d: { loaded?: number; total?: number } = (e as CustomEvent).detail || {};
		if (d.total) say(t("Converting $1%…", Math.round((d.loaded! / d.total) * 100)), true);
	}, { signal });

	return { say, clear: () => { clearGint?.(); showClear(false); showTour(null); }, destroy: () => { zone.remove(); toast.remove(); clearBtn.remove(); tourBtn.remove(); stopBtn.remove(); clearTimeout(stopT); } };
}
