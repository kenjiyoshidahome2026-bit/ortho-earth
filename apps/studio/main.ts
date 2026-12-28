// OrthoEarth Studio：地図で升を選ぶ → 3D で見る → 点群か手で LoD2 にする → 保存先に戻す
import { LICENSES, type LicenseId, alongLine, planStrays, neighboursOf, windName, applyRef, boxOf, buildBox, buildRoof, centre, classifyMesh, editCount, editedTrees, emptyEdits, cellFor, followOwner, hasLeft, isNewId, isTreeId, itemRef, joinMesh, lod3Owner, mergeParts, minRect, moveRef, nearGround, newId, newStructId, outlineOf, partsOn, placeAtAnchor, placeAtPoint, placeMesh, readGlb, sameShape, setHeight, settle, cloudShift, simplifyMesh, structLayer, tidyTree, tileGround, treeInCell, treeMesh, treeSize, weldMesh, wrapGlb, writeGlb, zRange, DEFAULT_HEIGHT } from "@ortho-earth/bldgedit";
import type { EditEntry, EditMesh, Handed, GlbAnchor, GlbRead, GlbRef, GroundAt, Neighbour, RoofKind, RoofSpec, TileBuilding, TileFrame, TileTree, Tree } from "@ortho-earth/bldgedit";
import * as api from "./api.ts";
import { Arrows } from "./around.ts";
import { sharedHpxDem } from "@ortho-earth/core/hpxdem";
import { createTileMap, cellName, DEM_URL, MAP_TILES } from "./map.ts";
import { drawCellMap } from "@ortho-earth/hpxmap/cellmap";
import type { CellMap } from "@ortho-earth/hpxmap/cellmap";
import type { TileMap } from "./map.ts";
import { View3D, TREE_COLOR, KINDS, KIND_COLOR, STRUCT, kindOf } from "./view3d.ts";
import { accept, inspect, pack } from "./carry.ts";
import type { Arrival, Fit } from "./carry.ts";
import type { Kind, Shown, Tool } from "./view3d.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
type Attrs = Record<string, string | number | boolean | EventListener | undefined>;
/** 要素を組む（文字は必ず文字として入れる） */
function h(tag: string, attrs: Attrs = {}, ...kids: (Node | string | null)[]): HTMLElement {
	const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v === undefined || v === false) continue; if (typeof v === "function") e.addEventListener(k, v); else if (k === "value") (e as HTMLInputElement).value = String(v); else e.setAttribute(k, v === true ? "" : String(v)); }
	e.append(...kids.filter((x): x is Node | string => x !== null)); return e;
}
const KIND_NAME = ["LoD0　足形だけ（OSM など）", "LoD1　箱の立体", "LoD2　屋根のある立体", "LoD3　窓や庇まである立体", "橋"], ROOFS: [RoofKind, string][] = [["flat", "平ら"], ["gable", "切妻"], ["hip", "寄棟"], ["shed", "片流れ"], ["pyramid", "方形"]];
const LAYER_NAME: Record<string, string> = { bridges3d: "橋", };
const HINT: Record<Tool, string> = { select: "建物、橋、木をクリックして選びます。Shift で続けて選べます。", face: "選んだ建物の屋根の面を、上下にドラッグします。", vertex: "白い点をドラッグすると横へ、Shift を押しながらだと上下へ動きます。", move: "選んだ建物をドラッグして横へ動かします。", draw: "地面か屋根の上をクリックして輪を描き、最初の点かダブルクリックで閉じます。", tree: "" };
const TREE_HINT = { one: "地面をクリックすると木を植えます。木をクリックすると選び、選んだ木はドラッグで動かせます。", row: "並木の始まりと終わりを順にクリックします。続けてクリックすると、先へ延びます。Esc で終わります。" };

let state: api.State, map: TileMap, view: View3D, open: api.OpenTile | null = null;
let base = new Map<string, TileBuilding>(), done3 = new Map<string, GlbRef>() /* 公開済みの LoD3 */, sel: string[] = [], undo: Step[] = [], redo: Step[] = [], hidden = new Set<Kind>(), job: { text: string; id: string } | null = null, cloud = false, cloudOn = true, report = "", ground: GroundAt | "wait" | null = null /* 標高の束から引いた地面（null＝読めない） */;
let roof: RoofSpec = { kind: "gable", eave: 6, rise: 2 }, source = "", fileSrc: { files: string; epsg: string; attribution: string; license: LicenseId | "" } = { files: "", epsg: "", attribution: "", license: "" }, joinTo = true;
let hist: api.Version[] | "wait" | string = "wait" /* 文字＝読めなかった訳 */, cmp: { v: number; r: api.DiffResult } | null = null, out = "", busyCell = "" /* 比べる・書き出すの進み */, level = "2";
let treeSel: string[] = [], treesOn = true, plan: { kind: 0 | 1; h: number; d: number; step: number; row: boolean } = { kind: 1, h: 8, d: 4, step: 8, row: false }, rowFrom: [number, number] | null = null, near: (t: Pick<Tree, "e" | "n">) => number = () => 0;
/** 建物（EditEntry）か木（Tree・null＝消す）の、1 つ分の変化。undefined＝元のまま */
type Edit = EditEntry | Tree | null | undefined;
interface Change { id: string; before: Edit; after: Edit }
type Step = Change[];

const entry = (id: string): EditEntry | undefined => open!.edits.items[id], now = (id: string): Edit => isTreeId(id) ? open!.edits.trees?.[id] : entry(id);
const meshOf = (id: string): EditMesh | null => { const e = entry(id); return e ? e.mesh : base.get(id)?.mesh ?? null; };
/** 点群から組んだ棟は、平らな屋根でも LoD2 とみなす（形だけでは箱と見分けられない） */
const glbOf = (id: string): GlbRef | null => { const e = entry(id); return e ? e.glb ?? null : done3.get(id) ?? null; };
// 屋上の立体（元データでは別の地物）は、下の建物の一部として扱う＝色・数・選択・動きを建物と分けない（2026-12-27 Kenji「建物に乗る部品という範疇がなくなることを望みます」）
let ownerOf = new Map<string, string>(), partsOf = new Map<string, Set<string>>(), loose = 0 /* 下の建物がこの升に無い立体の数 */;
function link(part: string, owner: string): void { ownerOf.set(part, owner); const l = partsOf.get(owner); if (l) l.add(part); else partsOf.set(owner, new Set([part])); }
/** 下の建物（無い・消した時は null） */
const bossOf = (id: string): string | null => { const o = ownerOf.get(id); return o && meshOf(o) ? o : null; };
/** 載っている立体 */
const riders = (id: string): { id: string; mesh: EditMesh }[] => [...(partsOf.get(id) ?? [])].map(p => ({ id: p, mesh: meshOf(p)! })).filter(x => x.mesh);
const withRiders = (ids: string[]): string[] => [...new Set(ids.flatMap(id => [id, ...riders(id).map(r => r.id)]))];
const floating = (id: string): boolean => { if (structLayer(id)) return false; const m = entry(id)?.mesh, i = m ? classifyMesh(m) : base.get(id)?.info; return !!i && i.raised && i.lod > 0; };
/** 新しく足した立体が屋根の上にあれば、その建物の一部にする */
function adopt(ids: string[]): void {
	for (const id of ids) {
		if (!isNewId(id) || structLayer(id)) continue; const was = ownerOf.get(id); if (was) { partsOf.get(was)?.delete(id); ownerOf.delete(id); } const m = meshOf(id); if (!m || !floating(id)) continue;
		const lo = m.ground + zRange(m)[0]; let best: string | null = null, gap = 3; for (const o of allIds()) { const b = o === id || structLayer(o) || ownerOf.get(o) === id ? null : meshOf(o); if (!b) continue; const [z0, z1] = zRange(b), d = Math.abs(b.ground + z1 - lo); if (d < gap && b.ground + z0 < lo - 0.1 && partsOn(b, [{ mesh: m }]).length) { best = o; gap = d; } }
		if (best) link(id, ownerOf.get(best) ?? best);
	}
}
const kindNow = (id: string): Kind => { const o = bossOf(id); if (o) return kindNow(o); const k = ownKind(id); return k === 1 && riders(id).length ? 2 : k; };
const ownKind = (id: string): Kind => { if (structLayer(id)) return STRUCT; if (glbOf(id)) return 3; const e = entry(id); return e?.mesh ? e.lod ?? kindOf(e.mesh) : base.get(id)!.info.lod; };
const shownOf = (id: string): Shown | null => { const m = meshOf(id); return m ? { id, mesh: m, kind: kindNow(id), edited: !!entry(id), glb: glbOf(id) } : null; };
const allIds = (): string[] => [...base.keys(), ...Object.keys(open!.edits.items).filter(isNewId)];

// ── 記録：変えるたびに手元へ保存 ──
let saveTimer = 0, saving: Promise<void> = Promise.resolve(), unsaved = false /* 直前の保存に失敗した */;
const mark = (): void => view.select(sel, sel.flatMap(id => riders(id).map(r => r.id)));
const say = (s: string): void => { $("saved").textContent = s; };
function save(): void { clearTimeout(saveTimer); say("保存しています…"); saveTimer = window.setTimeout(flush, 500); }
function flush(): Promise<void> { clearTimeout(saveTimer); saveTimer = 0; const e = open?.edits; if (!e) return saving; const body = structuredClone(e); return saving = saving.then(async () => { await api.saveEdits(body); unsaved = false; say(body.restore ? `版 ${body.restore.v} に戻す用意と、${editCount(body)} 件の編集を手元に保存しました` : `${editCount(body)} 件の編集を${__STUDIO_WEB__ ? "このブラウザ" : "手元"}に保存しました`); const rest = state.edits.filter(x => x.npix !== body.npix), n = editCount(body); state.edits = n || body.restore ? [...rest, { npix: body.npix, count: n, ...(body.restore ? { restore: body.restore.v } : {}) }] : rest; countCells(); }).catch((x: Error) => { unsaved = true; say(`保存できませんでした：${x.message}`); }); }
/** 編集のある升の数を、保存先に戻すボタンと、まわりの升の印に出す */
function countCells(): void { const n = state.edits.length, b = $<HTMLButtonElement>("publish"); b.disabled = !n; b.textContent = n > 1 ? `${n} 升をまとめて保存先に戻す` : "保存先に戻す"; if (open) markAround(); }
function put(id: string, x: Edit): void {
	if (cmp) { cmp = null; view.setGhost(null); }
	if (isTreeId(id)) { const t = open!.edits.trees ??= {}; if (x === undefined || (x === null && id.startsWith("newtree|"))) delete t[id]; else t[id] = x as Tree | null; if (!Object.keys(t).length) delete open!.edits.trees; return; }
	const e = x as EditEntry | undefined; if (e && !(isNewId(id) && !e.mesh)) open!.edits.items[id] = e; else delete open!.edits.items[id]; view.update(id, isNewId(id) && !entry(id) ? null : shownOf(id), true);
}
/** 変えた後の片付け：木を描き直し、消えた物を選択から外す */
function settled(step: Step): void { adopt(step.map(c => c.id)); if (step.some(c => isTreeId(c.id))) drawTrees(); sel = sel.filter(id => meshOf(id)); mark(); save(); panel(); const off = step.map(c => c.id).filter(id => !bossOf(id)).map(goingTo).find(n => n !== null); if (off != null) hint(`中心が升 ${placeOf(off)}に入りました。保存先に戻す時に、その升の建物になります。`); }
/** 動かして升の外へ出た物の、行き先の升（出ていなければ null）。屋上の立体は下の建物に付いて行く。渡すのは公開の時（handover.ts） */
function goingTo(id: string): number | null { const k = bossOf(id) ?? id, e = isTreeId(k) ? undefined : entry(k), f = open!.model.frame; return e?.mesh && e.how === "manual" && hasLeft(f, base.get(k)?.mesh ?? null, e.mesh) ? cellFor(f, e.mesh) : null; }
const placeOf = (n: number): string => { const a = around.find(x => x.npix === n); return `${cellName(state.order, n)}（${a ? windName(a.azimuth) : "離れた所"}）`; };
let guests: Handed[] = [];
/** ほかの升で動かして、この升に入ってきた建物を見せる */
async function loadGuests(t: api.OpenTile): Promise<void> { const l = await api.getIncoming(t.npix).catch(() => []); if (open !== t) return; guests = l; view.setGuests(l.map(g => g.mesh)); if (l.length) panel(); }
const guestBox = (): HTMLElement => h("section", { id: "guests" }, h("h2", {}, "隣から移ってくる物"), h("p", { class: "sub" }, "保存先に戻すと、この升の物になります。それまでは、動かした升で直せます。"), h("div", { class: "btns" }, ...[...new Set(guests.map(g => g.from))].map(n => h("button", { type: "button", "data-from": n, click: () => { void openCell(n); } }, `升 ${placeOf(n)}を開く（${guests.filter(g => g.from === n).length} 個）`))));
function apply(changes: { id: string; after: Edit; before?: Edit }[]): void {
	const step = changes.map(c => ({ id: c.id, before: "before" in c ? c.before : now(c.id), after: c.after })); for (const c of step) put(c.id, c.after);
	undo.push(step); if (undo.length > 200) undo.shift(); redo = []; settled(step);
}
function travel(from: Step[], to: Step[], key: "before" | "after"): void { if (key === "before" && view.undoSketch()) return; const s = from.pop(); if (!s) return; for (const c of s) put(c.id, c[key]); to.push(s); settled(s); }
const setMesh = (id: string, mesh: EditMesh | null, how: EditEntry["how"] = "manual", src?: string): void => apply([{ id, after: { mesh, how, ...(src ? { source: src } : {}) } }]);
/** 1 棟の形を変える（how：rigid＝場所だけ・shape＝形も・fresh＝形を一から＝決めた LoD は引き継がない）。LoD3 の GLB は場所だけの変化に付いて行き、形を変えたら外れる。載っている部品は、横への動き・回り・屋根の上がり下がりに付いて行く */
function reshape(id: string, mesh: EditMesh, de = 0, dn = 0, deg = 0, how: "rigid" | "shape" | "fresh" = "shape"): void { const m = meshOf(id)!, on = riders(id); const own = edited(id, mesh), g = glbOf(id); if (g && how === "rigid") own.glb = moveRef(g, centre(m), de, dn, deg); if (how === "fresh" || (g && how !== "rigid")) delete own.lod; else if (own.glb) own.lod = 3; apply([{ id, after: own }, ...on.map(r => ({ id: r.id, after: edited(r.id, followOwner(r.mesh, m, mesh, de, dn, deg)) }))]); }
/** 手で直しても、出典と決めた LoD は引き継ぐ */
const edited = (id: string, mesh: EditMesh): EditEntry => { const e = entry(id); return { mesh, how: "manual", ...(e?.source ? { source: e.source } : {}), ...(e?.license ? { license: e.license } : {}), ...(e?.lod ? { lod: e.lod } : {}) }; };

// ── 画面の切り替え ──
function show(v: "map" | "3d"): void { document.body.dataset.view = v; $("tab-map").setAttribute("aria-pressed", String(v === "map")); $("tab-3d").setAttribute("aria-pressed", String(v === "3d")); if (v === "map") { map?.setEdited(state.edits.map(e => e.npix)); } else { showWhere(); view.resize(); } }
/** 升を離れても、取り消しとやり直しを覚えておく（sha＝その時の升の中身。公開で変わったら使わない） */
const steps = new Map<number, { sha: string; undo: Step[]; redo: Step[] }>();
let moving = false;
/** 升を開く。編集中でも移れる：今の升の編集を保存してから替える */
async function openCell(n: number): Promise<void> {
	const note = (s: string): void => { if (document.body.dataset.view === "map") $("map-note").textContent = s; else hint(s); };
	if (moving) return; if (job || busyCell) return note("処理が終わるまで、ほかの升は開けません。"); if (open?.npix === n) return show("3d");
	moving = true; note(`升 ${cellName(state.order, n)} を読んでいます…`);
	try {
		await flush(); const t = await api.openTile(state.order, n); do await flush(); while (saveTimer);   // 読んでいる間の編集も残す
		if (unsaved) throw new Error("今の升の編集を保存できていないので、移りません。");
		const was = open, half = view.sketching, back = steps.get(n), same = back?.sha === t.sha; if (was) steps.set(was.npix, { sha: was.sha, undo, redo }); steps.delete(n);
		open = t; base = new Map([...t.model.buildings, ...t.model.structures.map((s): TileBuilding => ({ ...s, index: 0, props: {}, info: classifyMesh(s.mesh) }))].map(b => [b.id, b])); { const r = planStrays({ npix: n, model: t.model, edits: null }, []); ownerOf = new Map(); partsOf = new Map(); for (const x of r.own) link(x.id, x.owner); loose = r.none.length; adopt(Object.keys(t.edits.items)); } done3 = new Map(); for (const it of t.lod3) { const o = lod3Owner(it, t.model.frame, t.model.buildings); if (o) done3.set(o.id, itemRef(it, t.model.frame)); } sel = []; treeSel = []; rowFrom = null; near = nearGround(t.model.buildings); undo = same ? back!.undo : []; redo = same ? back!.redo : []; cloud = false; report = ""; ground = "wait"; hist = "wait"; cmp = null; out = "";
		placeName = ""; around = neighboursOf(t.model.frame); $<HTMLButtonElement>("tab-3d").disabled = false;
		const s = [...state.sources, ...state.surfels].find(s => inBox(s, t.model.frame.lon, t.model.frame.lat)); source = s?.id ?? "file";
		show("3d"); view.setTile(t.model, allIds().map(shownOf).filter((x): x is Shown => !!x)); drawTrees(); view.setAround(t.model.frame, around, !was); markAround(); setMode(mode);
		say(t.edits.restore ? `版 ${t.edits.restore.v} に戻す用意ができています` : editCount(t.edits) ? `${editCount(t.edits)} 件の編集が残っています` : ""); tool("select"); if (half) hint("描きかけの輪は消しました。ほかの編集は、前の升に残っています。"); panel(); void loadGround(t); void loadMap(t); void loadHistory(t); guests = []; void loadGuests(t); outs = []; void watchOut();
	} catch (e) { note(`開けませんでした：${(e as Error).message}`); return; } finally { moving = false; }
	gridNote();
}
// ── 3D と OSM の地図：どちらか一方を見せる ──
let mapNote = "", placeName = "", mode: "3d" | "osm" = "3d", around: Neighbour[] = [], arrows: Arrows | null = null;
const toolsEnd = (): number => $("tools").offsetTop + $("tools").offsetHeight;
function setMode(m: "3d" | "osm"): void {
	mode = m; view.topInset = toolsEnd(); view.setMode(m); $("view").dataset.mode = m; for (const k of ["3d", "osm"]) $(`mode-${k}`).setAttribute("aria-pressed", String(k === m));
	for (const b of document.querySelectorAll<HTMLButtonElement>("[data-tool], #undo, #redo")) b.disabled = m === "osm"; $("panel").inert = m === "osm"; view.turn(); if (open) panel(); hint(); if (m === "osm" && open) void loadAround(open);
}
const aroundName = (n: Neighbour): string => { const k = state.edits.find(e => e.npix === n.npix)?.count; return `${windName(n.azimuth)}の升 ${cellName(state.order, n.npix)} へ移る${k ? `（${k.toLocaleString()} 件を編集中）` : ""}`; };
function markAround(): void { const ed = new Set(state.edits.map(e => e.npix)); view.markCells(ed); arrows?.set(around.filter(n => n.edge).map(n => ({ npix: n.npix, label: aroundName(n), azimuth: n.azimuth, edited: ed.has(n.npix) }))); view.turn(); }
function showWhere(): void { const t = open; if (t) $("where").textContent = `${placeName ? `${placeName} 付近・` : ""}タイル ${cellName(state.order, t.npix)}（Norder ${state.order}・${t.model.frame.lat.toFixed(4)}, ${t.model.frame.lon.toFixed(4)}）`; }
/** 描いた地図は、移った先でも使い回す（1 枚 16 MB なので 18 枚まで） */
const drawn = new Map<number, Promise<CellMap | null>>();
function cellMap(f: TileFrame): Promise<CellMap | null> {
	const had = drawn.get(f.npix); if (had) { drawn.delete(f.npix); drawn.set(f.npix, had); return had; }
	const p = drawCellMap(f, { ...MAP_TILES, size: 2048 }); drawn.set(f.npix, p); p.catch(() => { if (drawn.get(f.npix) === p) drawn.delete(f.npix); }); if (drawn.size > 18) drawn.delete(drawn.keys().next().value!); return p;
}
/** 今の升の地図。3D の時も、上の帯に出す地名のために読む */
async function loadMap(t: api.OpenTile): Promise<void> {
	mapNote = ""; let m: CellMap | null = null; try { m = await cellMap(t.model.frame); } catch (e) { console.warn("[studio] OSM の地図", e); }
	if (open !== t) return; mapNote = m ? "" : "OSM の地図を読めませんでした。"; if (m) view.paintCell(t.npix, m.canvas); if (m?.place) placeName = m.place; if (document.body.dataset.view === "3d") showWhere(); panel();
}
/** まわりの升の地図。辺で接する升を先に、届いた物から貼る */
async function loadAround(t: api.OpenTile): Promise<void> {
	await Promise.all([...around].sort((a, b) => +b.edge - +a.edge).map(async n => { try { const m = await cellMap(n.frame); if (open === t && m) view.paintCell(n.npix, m.canvas); } catch (e) { console.warn("[studio] まわりの地図", e); } }));
}
/** タイルの地面を EqualTiles の標高から引く。読めなければ、建物の足元からの目安のまま */
async function loadGround(t: api.OpenTile): Promise<void> {
	let at: GroundAt | null = null; try { const dem = DEM_URL ? sharedHpxDem(DEM_URL) : null; at = dem && await tileGround(t.model.frame, (lon, lat) => dem.height(lon, lat)); } catch (e) { console.warn("[studio] 標高", e); }
	if (open !== t) return; ground = at; if (at) view.setGround(t.model, at); panel();
}
/** 形はそのままで、足元を地面に着ける */
const onGround = (m: EditMesh): { mesh: EditMesh; shift: number } | null => typeof ground === "function" ? settle(m, ground) : null;
const inBox = (s: api.Source, lon: number, lat: number): boolean => lon >= s.bbox[0] && lat >= s.bbox[1] && lon <= s.bbox[2] && lat <= s.bbox[3];
let gridOrder = 0, mapTrouble = ""; const gridNote = (): void => { $("map-note").textContent = mapTrouble || (gridOrder >= state.order ? "" : `いまの枠は Norder ${gridOrder} です。拡大して Norder ${state.order} になると、升を選べます。`); $("map-note").parentElement!.classList.toggle("no-grid", gridOrder < state.order || !!mapTrouble); $("map-note").parentElement!.classList.toggle("no-edits", !state.edits.length); };
function tool(t: Tool): void { rowFrom = null; rowRun = false; view.setRowStart(null); view.setTool(t); for (const b of document.querySelectorAll<HTMLElement>("[data-tool]")) b.setAttribute("aria-pressed", String(b.dataset.tool === t)); hint(); if (open) panel(); }
function hint(s?: string): void { $("tool-hint").textContent = s ?? (mode === "osm" ? "隣の升をクリックすると、そこへ移ります。編集は升ごとに残ります。" : view.tool === "tree" ? TREE_HINT[plan.row ? "row" : "one"] : view.tool === "move" && treeSel.length ? "選んだ木をドラッグして動かします。" : (view.tool === "face" || view.tool === "vertex" || view.tool === "move") && sel.length !== 1 ? "先に建物を 1 棟クリックして選びます。" : HINT[view.tool]); }

// ── 木 ──
const trees = (): TileTree[] => editedTrees(open!.model, open!.edits), groundOf = (t: Tree): number => t.ground ?? near(t);
function drawTrees(): void { const l = trees(), live = new Set(l.map(t => t.id)); treeSel = treeSel.filter(id => live.has(id)); view.setTrees(l.map(t => ({ id: t.id, kind: t.kind, mesh: treeMesh(t, groundOf(t)) }))); view.selectTrees(treeSel); }
const asTree = ({ id: _, ...t }: TileTree): Tree => t;
/** 場所を変えた木の足元は、その場所の地面に置き直す */
const placed = (t: Tree, e: number, n: number): Tree => tidyTree({ ...t, e, n, ground: view.heightAt(e, n) });
function plant(at: [number, number][]): void {
	const f = open!.model.frame, ok = at.filter(([e, n]) => treeInCell({ e, n }, f)); let k = 1; const used = open!.edits.trees ?? {}, add = ok.map(([e, n]) => { while (used[`newtree|${k}`]) k++; return { id: `newtree|${k++}`, after: placed({ e, n, ground: null, kind: plan.kind, h: plan.h, d: plan.d }, e, n) }; });
	if (add.length) { apply(add); if (!plan.row) { treeSel = [add[0].id]; view.selectTrees(treeSel); panel(); } } hint(ok.length < at.length ? `升の外にかかる ${at.length - ok.length} 本は植えていません。隣の升を開いて植えてください。` : plan.row ? `${add.length} 本植えました。続けてクリックすると先へ延びます。Esc で終わります。` : undefined);
}
function clickGround(e: number, n: number): void { if (!plan.row) { if (treeSel.length) { treeSel = []; view.selectTrees([]); } return plant([[e, n]]); } const from = rowFrom; rowFrom = [e, n]; view.setRowStart(rowFrom); if (!from) return hint("並木の終わりをクリックします。"); const p = alongLine(from, [e, n], plan.step, !!rowRun); rowRun = true; plant(p); const last = p.at(-1); if (last) { rowFrom = last; view.setRowStart(last); } }
let rowRun = false;   // 並木を続けて延ばしている
function moveTrees(de: number, dn: number, done: boolean): void {
	const l = trees(), set = new Set(treeSel), to = l.map(t => set.has(t.id) ? { ...t, ...placed(t, t.e + de, t.n + dn) } : t); if (!done) { view.setTrees(to.map(t => ({ id: t.id, kind: t.kind, mesh: treeMesh(t, groundOf(t)) }))); return hint(`東へ ${de.toFixed(1)} m・北へ ${dn.toFixed(1)} m`); }
	const moved = to.filter(t => set.has(t.id)); if (moved.some(t => !treeInCell(t, open!.model.frame))) { drawTrees(); return hint("升の外へは動かせません。隣の升を開いて植えてください。"); } if (de || dn) apply(moved.map(t => ({ id: t.id, after: asTree(t) }))); else drawTrees(); hint();
}
function treeBox(): HTMLElement | null {
	const l = trees().filter(t => treeSel.includes(t.id)); if (!l.length && view.tool !== "tree") return null; const t = l[0] ?? null, set = (p: Partial<Pick<Tree, "kind" | "h" | "d">>): void => { if (l.length) apply(l.map(x => ({ id: x.id, after: tidyTree({ ...asTree(x), ...p }) }))); plan = { ...plan, ...p }; if (!l.length) panel(); }, v = t ?? plan, s = treeSize(v), mix = (k: "kind" | "h" | "d"): boolean => l.some(x => x[k] !== v[k]);
	return h("section", { id: "tree-box" }, h("h2", {}, l.length > 1 ? `${l.length.toLocaleString()} 本の木を選んでいます` : l.length ? "選んだ木" : "これから植える木"),
		h("div", { class: "row" }, ...field("t-kind", "種類", h("select", { change: ev => set({ kind: +(ev.target as HTMLSelectElement).value as 0 | 1 }) }, h("option", { value: 1, selected: v.kind === 1 }, "広葉樹"), h("option", { value: 0, selected: v.kind === 0 }, "針葉樹"))), ...field("t-h", "高さ（m）", number(v.h || s.h, x => { if (x > 1) set({ h: x }); }, 0.25)), ...field("t-d", "樹冠の幅（m）", number(v.d || s.r * 2, x => { if (x > 0.5) set({ d: x }); }, 0.5))),
		mix("kind") || mix("h") || mix("d") ? h("p", { class: "sub" }, "選んだ木は、種類か大きさがそろっていません。値を変えると、全部がその値になります。") : null,
		l.length ? h("div", { class: "btns" }, h("button", { type: "button", id: "t-off", click: () => { treeSel = []; view.selectTrees([]); hint(); panel(); } }, "選択を外す"), h("button", { type: "button", id: "t-del", class: "danger", click: removeTrees }, "消す")) : h("div", { class: "row" }, ...field("t-row", "植え方", h("select", { change: ev => { plan.row = (ev.target as HTMLSelectElement).value === "1"; rowFrom = null; rowRun = false; view.setRowStart(null); hint(); panel(); } }, h("option", { value: 0, selected: !plan.row }, "1 本ずつ"), h("option", { value: 1, selected: plan.row }, "並木（線に沿って）"))), ...(plan.row ? field("t-step", "間隔（m）", number(plan.step, x => { plan.step = Math.max(2, x); }, 0.5)) : [])));
}
const removeTrees = (): void => apply(treeSel.map(id => ({ id, after: null })));

// ── 升の履歴と書き出し ──
async function loadHistory(t: api.OpenTile): Promise<void> { let r: typeof hist; try { r = await api.getHistory(t.npix); } catch (e) { r = (e as Error).message; } if (open === t) { hist = r; panel(); } }
/** 手元のサーバーの仕事を 1 つ動かす。編集は先に保存する＝画面のままの形で比べる・書き出す */
async function cellJob<T>(text: string, start: () => Promise<{ id: string }>): Promise<T | null> {
	const t = open!; busyCell = text; out = ""; panel();
	try { await flush(); const r = await api.waitJob<T>((await start()).id, s => { if (busyCell !== s) { busyCell = s; panel(); } }); return open === t ? r : null; }
	catch (e) { out = (e as Error).message; return null; } finally { busyCell = ""; panel(); }
}
async function compare(v: number): Promise<void> { const r = await cellJob<api.DiffResult>(`版 ${v} と比べています`, () => api.startDiff(open!.npix, v)); if (!r) return; cmp = { v, r }; view.setGhost(r.old); panel(); }
async function exportCell(format: "mlt" | "3dtiles"): Promise<void> {
	const r = await cellJob<api.ExportResult>("書き出しています", () => api.startExport(open!.npix, format, format === "mlt" ? [level === "1" ? 1 : 2] : level.split("").map(Number))); if (!r) return;
	try { saveBlob(await api.getFile(r.url), r.name); } catch (e) { out = (e as Error).message; return panel(); }
	out = `${r.name}（${(r.bytes / 1e6).toFixed(1)} MB・建物 ${r.buildings.toLocaleString()} 棟${r.structures ? `・橋など ${r.structures.toLocaleString()} 個` : ""}${r.trees ? `・木 ${r.trees.toLocaleString()} 本` : ""}）を書き出しました。${r.notes.length ? `${r.notes.join("。")}。` : ""}`; panel();
}
/** 前の版に戻す用意（v＝null は取りやめ）。公開するまで保存先は変わらない */
async function goBack(row: api.Version | null): Promise<void> {
	const t = open!; await flush(); await api.saveEdits({ ...emptyEdits(t.model.frame.order, t.npix, t.sha), ...(row ? { restore: { v: row.v, sha: row.sha } } : {}) }); state = await api.getState(); steps.delete(t.npix); open = null; countCells(); await openCell(t.npix);
}
function askBack(row: api.Version | null): void {
	const n = editCount(open!.edits); if (!n) return void goBack(row).catch(e => { out = (e as Error).message; panel(); }); const d = $<HTMLDialogElement>("dlg"); d.oncancel = null;
	d.replaceChildren(h("h2", {}, row ? `版 ${row.v} に戻す` : "戻すのをやめる"), h("p", {}, `まだ公開していない ${n} 件の編集は消えます。`), h("div", { class: "btns" }, h("button", { type: "button", click: () => d.close() }, "やめる"), h("button", { type: "button", id: "back-go", class: "primary", click: () => { d.close(); void goBack(row).catch(e => { out = (e as Error).message; panel(); }); } }, "編集を消して進む"))); d.showModal();
}
const VERSION_KIND: Record<api.Version["kind"], string> = { base: "初めて直す前", edit: "公開", restore: "前の版に戻した", outside: "ほかの道具で更新" };
function historyBox(): HTMLElement {
	const t = open!, box = h("section", { id: "history" }, h("h2", {}, "この升の履歴")), stop = !!busyCell || !!job;
	if (t.edits.restore) box.append(h("p", { class: "job" }, `版 ${t.edits.restore.v} の形を開いています。「保存先に戻す」を押すと、この形になります。`), h("div", { class: "btns" }, h("button", { type: "button", id: "back-stop", disabled: stop, click: () => askBack(null) }, "戻すのをやめる")));
	if (typeof hist === "string") { box.append(h("p", { class: "sub" }, hist === "wait" ? "読んでいます…" : `読めませんでした：${hist}`)); return box; }
	if (!hist.length) { box.append(h("p", { class: "sub" }, __STUDIO_WEB__ ? "まだありません。" : "まだありません。この升を公開すると、直す前と後の 2 つの版が残ります。")); return box; }
	const last = hist[hist.length - 1]; if (last.sha !== t.sha) box.append(h("p", { class: "sub" }, "いまのタイルは、最後の版の後にほかの道具で更新されています。次に公開する時に、版として残します。"));
	box.append(h("ol", { class: "versions" }, ...[...hist].reverse().map(r => {
		const now = r === last && r.sha === t.sha, n = (r.counts.buildings ?? 0) + (r.counts.buildings3d ?? 0), when = r.made ? new Date(r.made).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "日時不明";
		return h("li", { "data-v": r.v }, h("div", {}, h("b", {}, `版 ${r.v}`), ` ${VERSION_KIND[r.kind]}${r.restored !== undefined ? `（版 ${r.restored}）` : ""}${now ? "・いまの形" : ""}`, h("p", { class: "sub" }, `${when}・立体と足形 ${n.toLocaleString()}${r.edits && r.edits.added + r.edits.dropped ? `・外した ${r.edits.dropped}・足した ${r.edits.added}` : ""}${r.edits?.trees ? `・木 ${r.edits.trees[0].toLocaleString()} → ${r.edits.trees[1].toLocaleString()} 本` : ""}`)),
			h("div", { class: "btns" }, h("button", { type: "button", "data-cmp": r.v, disabled: stop, "aria-pressed": String(cmp?.v === r.v), click: () => { if (cmp?.v === r.v) { cmp = null; view.setGhost(null); panel(); } else void compare(r.v); } }, "比べる"), now || __STUDIO_WEB__ || t.edits.restore?.v === r.v ? null : h("button", { type: "button", "data-back": r.v, disabled: stop, click: () => askBack(r) }, "この版に戻す")));
	})));
	if (cmp) {
		const d = cmp.r.diff, s = cmp.r.structures, w = cmp.r.trees, pickTrees = (name: string, ids: string[]): HTMLElement | null => ids.length ? h("li", {}, `${name} ${ids.length.toLocaleString()}`, h("button", { type: "button", click: () => { const live = new Set(trees().map(t => t.id)); sel = []; mark(); treeSel = ids.filter(id => live.has(id)); view.selectTrees(treeSel); hint(); panel(); } }, "選ぶ")) : null, pick = (name: string, n: number, ids: string[]): HTMLElement | null => n ? h("li", {}, `${name} ${n.toLocaleString()}`, ids.length ? h("button", { type: "button", click: () => { sel = ids.filter(id => meshOf(id)); mark(); if (sel.length === 1) view.focus(sel[0]); hint(); panel(); } }, "選ぶ") : null) : null, after = (l: { after: string[] }[]): string[] => l.flatMap(g => g.after);
		const rows = [pick("変わった棟", d.changed.length, after(d.changed)), pick("分かれた棟", d.split.length, after(d.split)), pick("まとまった棟", d.merged.length, after(d.merged)), pick("組み替わった所", d.regrouped.length, after(d.regrouped)), pick("増えた棟", d.added.length, d.added), pick("無くなった棟", d.removed.length, []), pick("増えた屋上の立体", d.parts.added, []), pick("無くなった屋上の立体", d.parts.removed, []), pick("変わった橋など", s.changed.length + s.split.length + s.merged.length + s.regrouped.length, []), pick("増えた橋など", s.added.length, []), pick("無くなった橋など", s.removed.length, []), pickTrees("変わった木", w.changed.map(c => c.after)), pickTrees("増えた木", w.added), pick("無くなった木", w.removed.length, [])].filter((x): x is HTMLElement => !!x);
		box.append(h("div", { id: "diff", class: "job" }, h("p", {}, `版 ${cmp.v} から、いまの画面まで${rows.length ? "" : "、変わった棟はありません"}`), rows.length ? h("ul", {}, ...rows) : null, rows.length ? h("p", { class: "sub" }, "赤く透けた形が、前の版です。") : null));
	}
	return box;
}
function exportBox(): HTMLElement {
	const stop = !!busyCell || !!job, pick = h("select", { id: "ex-level", change: ev => { level = (ev.target as HTMLSelectElement).value; panel(); } }, ...([["2", "LoD2 まで（いまの形）"], ["1", "LoD1（すべて箱）"], ["12", "遠くは LoD1、近くは LoD2"]] as const).map(([v, n]) => h("option", { value: v, selected: v === level }, n)));
	return h("section", { id: "export" }, h("h2", {}, "この升を書き出す"), h("div", { class: "row" }, h("label", { for: "ex-level" }, "細かさ"), pick),
		h("div", { class: "btns" }, __STUDIO_WEB__ ? null : h("button", { type: "button", id: "ex-mlt", disabled: stop || level === "12", click: () => { void exportCell("mlt"); } }, "MLT"), h("button", { type: "button", id: "ex-3dt", disabled: stop, click: () => { void exportCell("3dtiles"); } }, "3D Tiles")),
		h("p", { class: "sub" }, level === "12" ? "遠近で切り替える形は 3D Tiles だけです。" : "公開していない編集も入ります。"), busyCell ? h("p", { class: "job", role: "status" }, busyCell) : null, out ? h("p", { class: "sub", id: "ex-note", role: "status" }, out) : null);
}

// ── 点群 ──
const licenseOptions = (now: string): HTMLElement[] => Object.entries(LICENSES).map(([k, v]) => h("option", { value: k, selected: k === now }, v.name));
async function lidar(ids: string[]): Promise<void> {
	const t = open!, src = source === "file" ? { files: fileSrc.files.split(/[\n,]+/).map(s => s.trim()).filter(Boolean), epsg: fileSrc.epsg.trim() || undefined, attribution: fileSrc.attribution.trim() || undefined, license: fileSrc.license || undefined } : { id: source };
	if ("files" in src && !src.files!.length) { report = "点群のファイルか URL を入れてください。"; return panel(); }
	if (source === "file" && (!fileSrc.license || !fileSrc.attribution.trim())) { report = "点群の出典とライセンスを入れてください。公開の時に、OpenStreetMap の建物と混ぜてよいかを確かめるのに使います。"; return panel(); }
	const from = ids.filter(rebuildable); report = "";
	try {
		await flush(); const { id } = await api.startLidar({ npix: t.npix, sha: t.sha, ids: from, source: src }); job = { id, text: `${from.length} 棟を点群から組み立てます` }; panel();
		const r = await api.waitJob<api.LidarResult>(id, s => { if (job && job.text !== s) { job.text = s; panel(); } }); job = null; if (open !== t) return;
		// 点群の高さは測量ごとに基準がずれる＝足元を、地図と同じ標高の地面に揃える
		const shifts: number[] = []; for (const [id, m] of Object.entries(r.built)) { const s = onGround(m); if (s) { r.built[id] = s.mesh; shifts.push(s.shift); } } shifts.sort((a, b) => a - b); const shift = shifts[shifts.length >> 1] ?? 0;
		const got = Object.entries(r.built), flat = got.filter(([, m]) => kindOf(m) === 1).length, why = new Map<string, number>(); for (const w of Object.values(r.skipped)) why.set(w, (why.get(w) ?? 0) + 1);
		// 屋上の部品は点群の形に入っている＝二重にならないように外す
		const drop = new Set(got.flatMap(([id]) => riders(id).map(x => x.id)));
		if (got.length) apply([...got.map(([id, mesh]) => ({ id, after: { mesh, how: "lidar" as const, lod: 2 as const, source: r.attribution, license: r.license } })), ...[...drop].map(id => ({ id, after: { mesh: null, how: "manual" as const } }))]);
		report = `${got.length} 棟を点群から組みました${flat ? `（うち ${flat} 棟は平らな屋根。形だけでは箱と見分けられないので、公開して開き直すと LoD1 に数えます）` : ""}。${drop.size ? `屋上の立体 ${drop.size} 個は、点群の形に含まれるので外しました。` : ""}${why.size ? `組めなかった棟：${[...why].map(([w, n]) => `${w} ${n}`).join("、")}。` : ""}${shifts.length ? `足元を標高の地面に合わせました（動かした高さの真ん中の値 ${shift.toFixed(2)} m）。` : ""}`;
		const pts = await api.getPoints(r.points); for (let i = 2; i < pts.length; i += r.colored ? 5 : 4) pts[i] += shift; view.setCloud(pts, r.colored); cloud = true; view.showCloud(cloudOn);
	} catch (e) { job = null; report = `点群から組めませんでした：${(e as Error).message}`; }
	panel();
}
/** 円盤の束（surfels）を、測った時の色で重ねる。near＝見ている所の周りだけを一番細かい段で */
async function showSurfels(near: boolean): Promise<void> {
	const t = open!, c = view.centre(); report = "";
	try {
		const { id } = await api.startSurfels({ npix: t.npix, id: source, ...(near ? { near: [c.e, c.n] as [number, number] } : {}) }); job = { id, text: "点群の束を読んでいます" }; panel();
		const r = await api.waitJob<api.SurfelResult>(id, s => { if (job && job.text !== s) { job.text = s; panel(); } }), pts = r.count ? await api.getPoints(r.points) : null; job = null; if (open !== t) return panel();
		if (!pts) { report = near ? "見ている所の周りには、点がありません。" : "この升には、点がありません。"; return panel(); }
		const shift = typeof ground === "function" ? cloudShift(pts, 5, ground) : 0; for (let i = 2; i < pts.length; i += 5) pts[i] += shift;
		view.setCloud(pts, true); cloud = cloudOn = true; view.showCloud(true);
		report = `${r.count.toLocaleString()} 点を重ねました${r.total > r.count ? `（${r.total.toLocaleString()} 点から間引き）` : ""}。${shift ? `標高の地面に合わせて ${shift.toFixed(2)} m 動かして見せています。` : ""}`;
	} catch (e) { job = null; report = `点群の束を重ねられませんでした：${(e as Error).message}`; }
	panel();
}

// ── GLB：1 棟（と載っている部品）を書き出す・読み込む ──
async function exportGlb(ids: string[]): Promise<void> { const b = await glbBytes(ids).catch((e: Error) => { hint(`書き出せませんでした：${e.message}`); return null; }); if (b) saveGlb(b, ids); }
async function glbBytes(ids: string[]): Promise<Uint8Array<ArrayBuffer>> {
	const g3 = ids.length === 1 ? glbOf(ids[0]) : null;
	if (g3) {   // LoD3 は、材質と画像の付いた元の GLB を、いまの場所で返す
		const t = open!, m = meshOf(ids[0])!, raw = await api.getGlb(g3.sha);
		return wrapGlb(raw, g3, t.model.frame, centre(m), m.ground, { order: t.model.frame.order, npix: t.npix, sha: t.baseSha, id: ids[0] });
	}
	const t = open!, f = t.model.frame, set = withRiders(ids), first = meshOf(ids[0])!, [lon, lat] = f.toLonLat(...centre(first));
	const anchor: GlbAnchor = { lon, lat, ground: first.ground, order: f.order, npix: t.npix, sha: t.baseSha }; return writeGlb(set.map(id => ({ id, mesh: meshOf(id)! })), f, anchor);
}
function saveGlb(bytes: Uint8Array<ArrayBuffer>, ids: string[]): void {
	const t = open!, f = t.model.frame; saveBlob(new Blob([bytes], { type: "model/gltf-binary" }), `${cellName(f.order, t.npix).replace(/\W/g, "-")}_${ids.length > 1 ? `${ids.length}棟` : ids[0].replaceAll("|", "-")}.glb`);
}
function saveBlob(b: Blob, name: string): void { const url = URL.createObjectURL(b); h("a", { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
function chooseGlb(): void { const i = h("input", { type: "file", accept: ".glb,model/gltf-binary" }) as HTMLInputElement; i.onchange = () => { if (i.files?.[0]) void importGlb(i.files[0]); }; i.click(); }
const HEAVY = 3000;   // これより三角形が多い形は、減らすのを初めから選んでおく（タイルの建物は普通 10〜数百）
async function importGlb(file: File): Promise<void> {
	const t = open!, f = t.model.frame, d = $<HTMLDialogElement>("dlg"); let g: GlbRead, busy = false; d.oncancel = e => { if (busy) e.preventDefault(); };
	const title = (...k: (Node | null)[]): void => d.replaceChildren(h("h2", {}, "GLB を読み込む"), ...k.filter((x): x is Node => !!x));
	const fail = (e: unknown): void => { busy = false; title(h("p", { class: "warn", id: "glb-error" }, `${file.name}：${(e as Error).message}`), h("div", { class: "btns" }, h("button", { type: "button", click: () => d.close() }, "閉じる"))); if (!d.open) d.showModal(); };
	let raw: Uint8Array; try { raw = new Uint8Array(await file.arrayBuffer()); g = readGlb(raw); } catch (e) { return fail(e); }
	// 同じ版のこのタイルから書き出した物は、番号で元の建物に当てる
	const mine = !!g.anchor && g.anchor.npix === t.npix && g.anchor.order === f.order && g.anchor.sha === t.baseSha, known = new Map<string, typeof g.parts>(), rest: typeof g.parts = [];
	for (const p of g.parts) if (mine && p.id && (base.has(p.id) || entry(p.id)?.mesh)) known.set(p.id, [...(known.get(p.id) ?? []), p]); else rest.push(p);
	const target = sel.length === 1 && !floating(sel[0]) ? sel[0] : null, tris = g.parts.reduce((n, p) => n + p.mesh.t.length / 3, 0), whole = mergeParts(g.parts), b = boxOf(whole), [lo, hi] = zRange(whole);
	const inTile = !!g.anchor && f.fromLonLat(g.anchor.lon, g.anchor.lat).every(v => Math.abs(v) < 2500);
	type Mode = "ids" | "anchor" | "target" | "new" | "bridge"; const modes: [Mode, string][] = [];
	if (known.size) modes.push(["ids", `書き出した元の建物に戻す（${known.size} 個の形${rest.length ? `・印の無い形 ${rest.length} 個は新しい建物に` : ""}）`]);
	if (target) modes.push(["target", "選んでいる建物と入れ替える（中心と足元を合わせる）"]);
	if (inTile && !known.size) modes.push(["anchor", "GLB に書かれた場所に、新しい建物として置く"]);
	modes.push(["new", "見ている場所の中央に、新しい建物として置く"]); modes.push(["bridge", "見ている場所の中央に、新しい橋として置く"]);
	let mode = modes[0][0], scale = 1, slim = tris > HEAVY, error = 0.1, credit = "", license: LicenseId = "own", lod3 = false;
	const size = h("p", { class: "sub", id: "glb-size" }), sized = (): void => { const s = mode === "ids" || mode === "anchor" ? 1 : scale; size.textContent = `大きさ：東西 ${((b[2] - b[0]) * s).toFixed(1)} m・南北 ${((b[3] - b[1]) * s).toFixed(1)} m・高さ ${((hi - lo) * s).toFixed(1)} m`; }; sized();
	const unit = h("select", { id: "glb-unit", change: ev => { scale = +(ev.target as HTMLSelectElement).value; sized(); } }, ...([["1", "m"], ["0.01", "cm"], ["0.001", "mm"], ["0.3048", "フィート"]] as const).map(([v, n]) => h("option", { value: v }, n)));
	const go = async (): Promise<void> => {
		busy = true; title(h("p", { class: "job", role: "status" }, "形を整えています…"));
		try {
			const tidy = async (m: EditMesh): Promise<EditMesh> => slim ? simplifyMesh(m, error) : weldMesh(m), src = credit.trim(), done: { id: string; after: EditEntry | undefined }[] = []; let same = 0, next = Number(newId(t.edits).split("|")[1]);
			const made = (id: string, mesh: EditMesh): void => { if (!mesh.t.length) throw new Error("形がつぶれて、面が残りませんでした。単位を確かめてください"); done.push({ id, after: { ...edited(id, mesh), ...(mode === "ids" && !src && license === "own" ? {} : { source: src || undefined, license }) } }); };
			if (lod3 && (mode === "bridge" || (mode === "target" && structLayer(target!)))) throw new Error("LoD3 として扱えるのは建物だけです。橋は、材質のない形としてタイルに入れます");
			if (lod3) {   // GLB 全体を 1 棟として持つ。タイルには減らした形を入れる
				const main = [...known.keys()].filter(id => !structLayer(id) && !bossOf(id)); if (mode === "ids" && main.length !== 1) throw new Error("LoD3 は 1 棟ずつ読み込みます。1 棟だけを書き出した GLB を使ってください");
				const id = mode === "ids" ? main[0] : mode === "target" ? target! : newId(t.edits), was = meshOf(id) ?? base.get(id)?.mesh ?? null, blob = await api.putGlb(raw), c = view.centre(), o = was && boxOf(was), k = mode === "ids" || mode === "anchor" ? 1 : scale;
				const ground = was?.ground ?? (mode === "anchor" ? g.anchor!.ground : c.ground), [e, n, z] = mode === "ids" || mode === "anchor" ? [...f.fromLonLat(g.anchor!.lon, g.anchor!.lat), g.anchor!.ground - ground] : [(o ? (o[0] + o[2]) / 2 : c.e) - (b[0] + b[2]) / 2 * k, (o ? (o[1] + o[3]) / 2 : c.n) - (b[1] + b[3]) / 2 * k, -lo * k];
				const ref: GlbRef = { ...blob, scale: k, deg: 0, e, n, z }; made(id, await tidy(applyRef(whole, ref, ground))); done[0].after = { ...done[0].after!, lod: 3, glb: ref };
				if (was) for (const r of riders(id)) done.push({ id: r.id, after: isNewId(r.id) ? undefined : { mesh: null, how: "manual" } });
			} else if (mode === "ids") {
				for (const [id, parts] of known) { const now = meshOf(id), was = now ?? base.get(id)!.mesh, m = placeAtAnchor(mergeParts(parts), f, g.anchor!, was.ground); if (now && sameShape(m, now)) { same++; continue; } made(id, await tidy(m)); }
				if (rest.length) made(`new|${next++}`, await tidy(placeAtAnchor(mergeParts(rest), f, g.anchor!)));
			} else if (mode === "anchor") made(newId(t.edits), await tidy(placeAtAnchor(whole, f, g.anchor!)));
			else if (mode === "target") { const m = meshOf(target!)!, o = boxOf(m); made(target!, await tidy(placeAtPoint(whole, (o[0] + o[2]) / 2, (o[1] + o[3]) / 2, m.ground, scale))); for (const r of riders(target!)) done.push({ id: r.id, after: isNewId(r.id) ? undefined : { mesh: null, how: "manual" } }); }
			else { const c = view.centre(); made(mode === "bridge" ? newStructId(t.edits, "bridges3d") : newId(t.edits), await tidy(placeAtPoint(whole, c.e, c.n, c.ground, scale))); }
			busy = false; d.close(); if (open !== t) return;
			if (done.length) { apply(done); sel = done.filter(x => x.after?.mesh).map(x => x.id).slice(0, 400); mark(); if (sel.length === 1) view.focus(sel[0]); panel(); }
			const n = done.filter(x => x.after?.mesh).length; hint(`GLB から ${n} 個の形を読み込みました${same ? `（変わっていない ${same} 個はそのまま）` : ""}。`);
		} catch (e) { fail(e); }
	};
	const about = h("p", { class: "sub", id: "glb-about" }), note = (): void => { about.textContent = lod3 ? "この GLB を材質と画像ごと 1 棟分として保存し、タイルには減らした形を入れます。" : `タイルは形だけを持つので、材質と画像は入りません。${g.textured ? "画像も残すなら LoD3 にしてください。" : ""}`; }; note();
	const units = h("div", { class: "row" }, h("label", { for: "glb-unit" }, "GLB の単位"), unit), showUnits = (): void => { units.hidden = mode === "ids" || mode === "anchor"; sized(); };
	title(h("p", {}, `${file.name}（三角形 ${tris.toLocaleString()}）`), size,
		h("fieldset", {}, h("legend", {}, "置き方"), ...modes.map(([k, n]) => h("label", {}, h("input", { type: "radio", name: "glb-mode", value: k, checked: k === mode, change: () => { mode = k; showUnits(); } }), ` ${n}`))), units,
		h("label", {}, h("input", { type: "checkbox", id: "glb-slim", checked: slim, change: ev => { slim = (ev.target as HTMLInputElement).checked; } }), " 三角形を減らす（ずれの上限 "), h("input", { type: "number", class: "tiny", step: 0.05, min: 0.01, value: String(error), "aria-label": "ずれの上限（m）", change: ev => { error = Math.max(0.01, parseFloat((ev.target as HTMLInputElement).value) || 0.1); } }), document.createTextNode(" m）"),
		h("div", { class: "row" }, h("label", { for: "glb-credit" }, "出典の表記"), h("input", { id: "glb-credit", placeholder: "自作なら空のまま", input: ev => { credit = (ev.target as HTMLInputElement).value; } })),
		h("div", { class: "row" }, h("label", { for: "glb-lic" }, "ライセンス"), h("select", { id: "glb-lic", change: ev => { license = (ev.target as HTMLSelectElement).value as LicenseId; } }, ...licenseOptions("own"))),
		h("label", {}, h("input", { type: "checkbox", id: "glb-lod3", change: ev => { lod3 = (ev.target as HTMLInputElement).checked; slim ||= lod3; (document.getElementById("glb-slim") as HTMLInputElement).checked = slim; note(); } }), " LoD3 として扱う（窓や庇まである形）"),
		about,
		h("div", { class: "btns" }, h("button", { type: "button", click: () => d.close() }, "やめる"), h("button", { type: "button", id: "glb-go", class: "primary", click: () => { void go(); } }, "読み込む")));
	showUnits(); if (!d.open) d.showModal();
}

// ── 外の道具（Blender など）：1 棟を渡し、保存されるたびに同じ建物へ戻す。手元の版だけ ──
let outs: api.Outside[] = [], outTimer = 0; const NEAR_M = 60, NEAR_MAX = 300;
async function sendOut(id: string): Promise<void> {
	const t = open!, main = bossOf(id) ?? id, lod3 = !!glbOf(main), ids = lod3 ? [main] : withRiders([main]), [w, s, e, n] = boxOf(meshOf(main)!); hint("外の道具に渡しています…");
	try {
		const mine = new Set(ids), around = allIds().filter(k => !mine.has(k)).map(k => ({ id: k, mesh: meshOf(k)! })).filter(x => { if (!x.mesh) return false; const [a, b, c, d] = boxOf(x.mesh); return c > w - NEAR_M && a < e + NEAR_M && d > s - NEAR_M && b < n + NEAR_M; }).slice(0, NEAR_MAX);
		const f = t.model.frame, m = meshOf(main)!, [lon, lat] = f.toLonLat(...centre(m)), glb = await api.putGlb(await glbBytes([main])), near = around.length ? await api.putGlb(writeGlb(around, f, { lon, lat, ground: m.ground })) : null;
		const r = await api.sendOutside({ npix: t.npix, main, ids, sha: t.baseSha, lod3, glb: glb.sha, around: near?.sha ?? null });
		if (open === t) await watchOut(); hint(r.launched ? "Blender で開きました。Blender で保存すると、この建物に戻ります。" : `Blender が見つかりません。次のファイルを外の道具で開き、同じ所へ GLB で上書きすると、この建物に戻ります：${r.file}`);
	} catch (x) { hint(`渡せませんでした：${(x as Error).message}`); }
}
/** 渡した建物の保存を見張る。開いている升の分だけ。ほかの升の分は、その升に戻った時に取り込む */
async function watchOut(): Promise<void> {
	clearTimeout(outTimer); outTimer = 0; const t = open; if (__STUDIO_WEB__ || !t) return;
	try {
		const l = await api.listOutside(t.npix); if (open !== t) return; const redraw = l.map(o => o.id).join() !== outs.map(o => o.id).join(); outs = l; if (redraw) panel();
		if (!job && !busyCell && !moving && !view.sketching && !$<HTMLDialogElement>("dlg").open) for (const o of l) if (o.saved) await takeBack(t, o, o.saved);
	} catch { /* サーバーが止まっている間は、次の回で見る */ }
	if (open === t && outs.length && !outTimer) outTimer = window.setTimeout(() => { void watchOut(); }, 1500);
}
async function takeBack(t: api.OpenTile, o: api.Outside, saved: string): Promise<void> {
	const f = t.model.frame, { main, ids, sha, lod3 } = o.info, done: { id: string; after: EditEntry | undefined }[] = [], gone = (id: string): EditEntry | undefined => (isNewId(id) ? undefined : { mesh: null, how: "manual" }); let slim = false;
	try {
		if (sha !== t.baseSha) throw new Error(`渡した後に、升が新しくなりました。「GLB を読み込む」で ${o.file} を選んでください`);
		const raw = await api.outsideGlb(o.id), g = readGlb(raw); if (!g.parts.length) throw new Error("建物の形が入っていません"); if (!g.anchor) throw new Error("場所の印が消えています。書き出しで、独自の属性（Custom Properties）を含めてください");
		const tidy = async (m: EditMesh): Promise<EditMesh> => { if (m.t.length / 3 <= HEAVY) return weldMesh(m); slim = true; return simplifyMesh(m, 0.1); }, groundOf = (id: string): number => (meshOf(id) ?? base.get(id)?.mesh)?.ground ?? g.anchor!.ground;
		if (lod3) {
			const blob = await api.putGlb(raw), ground = groundOf(main), [e, n] = f.fromLonLat(g.anchor.lon, g.anchor.lat), ref: GlbRef = { ...blob, scale: 1, deg: 0, e, n, z: g.anchor.ground - ground };
			done.push({ id: main, after: { ...edited(main, await tidy(applyRef(mergeParts(g.parts), ref, ground))), lod: 3, glb: ref } });
		} else {
			// 番号の無い形（外で足した物）は、この建物の一部とする。渡した形が無くなっていれば、消したと読む
			const by = new Map<string, typeof g.parts>(); for (const p of g.parts) { const id = p.id && ids.includes(p.id) ? p.id : main; by.set(id, [...(by.get(id) ?? []), p]); }
			if (!by.has(main)) throw new Error("建物の本体が消えています。建物ごと消す時は、Studio で消してください");
			for (const id of ids) {
				const parts = by.get(id), was = meshOf(id); if (!parts) { if (was) done.push({ id, after: gone(id) }); continue; }
				const m = await tidy(placeAtAnchor(mergeParts(parts), f, g.anchor, groundOf(id))); if (!m.t.length) throw new Error("形がつぶれて、面が残りませんでした"); if (!was || !sameShape(m, was)) done.push({ id, after: edited(id, m) });
			}
		}
		if (open !== t) return; await api.outsideSeen(o.id, saved); if (open !== t) return;
		if (done.length) { apply(done); sel = [main]; mark(); panel(); }
		hint(done.length ? `外での保存を、この建物に取り込みました${slim ? "（三角形が多いので、ずれ 10 cm までで減らしました）" : ""}。取り消しで戻せます。` : "外で保存されましたが、形は変わっていません。");
	} catch (x) { if (open !== t) return; await api.outsideSeen(o.id, saved).catch(() => {}); hint(`外での保存を取り込めませんでした：${(x as Error).message}`); }
}
const outBox = (): HTMLElement => h("section", { id: "outside" }, h("h2", {}, "外で編集中"), h("p", { class: "sub" }, "外の道具で保存すると、ここに戻ります。"), ...outs.map(o => h("div", { class: "btns" }, h("button", { type: "button", title: o.file, click: () => { if (!meshOf(o.info.main)) return hint("この建物は消してあります。"); sel = [o.info.main]; mark(); view.focus(o.info.main); panel(); } }, o.info.main.replaceAll("|", " ")), h("button", { type: "button", "data-out": o.id, click: () => { void api.closeOutside(o.id).then(watchOut, (e: Error) => hint(e.message)); } }, "つなぎを切る"))));

// ── 右の欄 ──
function panel(): void {
	if (!open) return; const p = $("panel"), focus = document.activeElement?.id, kids: (HTMLElement | null)[] = [];
	const count = [0, 0, 0, 0, 0]; for (const id of allIds()) if (meshOf(id) && !bossOf(id)) count[kindNow(id)]++;
	const other = Object.entries(open.model.other).map(([k, n]) => `${LAYER_NAME[k] ?? k} ${n.toLocaleString()}`).join("、");
	kids.push(h("section", {}, h("h2", {}, "このタイルにある物"), ...KINDS.filter(l => l !== STRUCT || count[l]).map(l => h("label", { class: "lod" }, h("input", { type: "checkbox", id: `lod-${l}`, checked: !hidden.has(l), change: ev => { if ((ev.target as HTMLInputElement).checked) hidden.delete(l); else hidden.add(l); view.setHidden(hidden); } }), h("i", { style: `background:${KIND_COLOR[l]}` }), h("span", {}, KIND_NAME[l]), h("b", {}, count[l].toLocaleString()))),
		h("label", { class: "lod" }, h("input", { type: "checkbox", id: "lod-trees", checked: treesOn, change: ev => { treesOn = (ev.target as HTMLInputElement).checked; view.showTrees(treesOn); } }), h("i", { style: `background:${TREE_COLOR[1]}` }), h("span", {}, "木（街路樹など）"), h("b", {}, trees().length.toLocaleString())),
		h("p", { class: "sub" }, `編集した建物は緑で表示します。屋上の立体は、下の建物の一部として数えます。${loose ? `下の建物がこの升に見つからない立体が ${loose.toLocaleString()} 個あり、1 棟として数えています。` : ""}${other ? `${other}は、そのまま残します。` : ""}`),
		h("p", { class: "sub", id: "ground-note" }, ground === "wait" ? "地面：EqualTiles の標高を読んでいます…" : ground ? "地面：EqualTiles の標高" : "地面：標高を読めなかったので、建物の足元からの目安です。"),
		mapNote ? h("p", { class: "sub", id: "map-state" }, mapNote) : null,
		h("div", { class: "btns" }, h("button", { type: "button", id: "pick-low", click: () => { sel = view.inView().filter(id => kindNow(id) < 2 && rebuildable(id)); mark(); hint(); panel(); } }, "画面内の LoD0・1 を選ぶ"))));
	if (open.stale) kids.push(h("section", {}, h("p", { class: "warn" }, `このタイルは保存先で新しくなりました。前の版に付けた ${editCount(open.stale)} 件の編集は当てられません。編集を始めると前の記録は上書きされます。`)));
	const tb = treeBox(); if (tb) kids.push(tb);
	else if (sel.length === 1) kids.push(one(sel[0]));
	else if (sel.length > 1) kids.push(h("section", {}, h("h2", {}, `${sel.length.toLocaleString()} 棟を選んでいます`), h("div", { class: "btns" }, h("button", { type: "button", click: () => { sel = []; mark(); hint(); panel(); } }, "選択を外す"), h("button", { type: "button", click: () => { void exportGlb(sel); } }, "GLB で書き出す"), h("button", { type: "button", class: "danger", click: remove }, "すべて消す"))));
	else kids.push(h("section", {}, h("p", { class: "sub" }, "建物、橋、木を選ぶと、ここで直せます。"), h("div", { class: "btns" }, h("button", { type: "button", id: "glb-add", click: chooseGlb }, "GLB から建物か橋を足す"))));
	if (guests.length && !sel.length) kids.push(guestBox());
	if (outs.length) kids.push(outBox());
	if (!tb && !__STUDIO_WEB__) kids.push(lidarBox()); if (!sel.length || cmp) kids.push(historyBox()); if (!sel.length) kids.push(exportBox());
	p.replaceChildren(...kids.filter((x): x is HTMLElement => !!x)); if (focus) document.getElementById(focus)?.focus();
	$<HTMLButtonElement>("undo").disabled = mode === "osm" || !undo.length; $<HTMLButtonElement>("redo").disabled = mode === "osm" || !redo.length;
}
const field = (id: string, label: string, el: HTMLElement): Node[] => { el.id = id; return [h("label", { for: id }, label), el]; };
const number = (v: number, on: (n: number) => void, step = 0.1): HTMLElement => h("input", { type: "number", step, value: String(Math.round(v * 100) / 100), change: ev => { const n = parseFloat((ev.target as HTMLInputElement).value); if (Number.isFinite(n)) on(n); } });
function one(id: string): HTMLElement {
	const m = meshOf(id)!, b = base.get(id), e = entry(id), kind = kindNow(id), [lo, hi] = zRange(m), pr = b?.props ?? {}, src = [pr.source, pr.height_src].filter(Boolean).join("・高さは ");
	const boss = bossOf(id), on = riders(id).length, up = floating(id), foot = up ? lo : 0, applyRoof = (): void => { const o = b?.rings && !e ? b.rings : outlineOf(m); if (!o.length) { report = "この形からは足形を取り出せませんでした。"; return panel(); } reshape(id, buildRoof(o, { ...roof, eave: Math.max(roof.eave, foot + 0.3) }, m.ground, foot), 0, 0, 0, "fresh"); };
	return h("section", {}, h("h2", {}, kind === STRUCT ? `${isNewId(id) ? "新しい" : "選んだ"}${LAYER_NAME[structLayer(id)!] ?? structLayer(id)}` : boss ? "選んだ建物の、屋上の立体" : `${isNewId(id) ? "新しい建物" : "選んだ建物"}（LoD${kind}）`),
		boss ? h("div", { class: "btns" }, h("button", { type: "button", id: "whole-bld", click: () => { sel = [boss]; mark(); hint(); panel(); } }, "建物全体を選ぶ")) : on ? h("p", { class: "sub", id: "riders" }, `屋上の立体 ${on.toLocaleString()} 個を含みます。もう一度クリックすると、その立体だけを選べます。`) : null,
		goingTo(id) !== null ? h("p", { class: "sub", id: "going" }, `保存先に戻すと、升 ${placeOf(goingTo(id)!)}の建物になります。`) : null,
		h("dl", {}, h("dt", {}, "番号"), h("dd", {}, id.replaceAll("|", " ")), ...(src ? [h("dt", {}, "元のデータ"), h("dd", {}, src)] : []), h("dt", {}, "三角形"), h("dd", {}, (m.t.length / 3).toLocaleString()), ...(e ? [h("dt", {}, "編集"), h("dd", {}, e.how === "lidar" ? "点群から" : "手で")] : [])),
		h("div", { class: "row" }, ...(kind === STRUCT ? [] : field("f-h", "高さ（m）", number(hi - lo, v => { if (v > 0.2) reshape(id, setHeight(m, v)); }))), ...field("f-g", "足元の海抜（m）", number(m.ground, v => reshape(id, { ...m, ground: v }, 0, 0, 0, "rigid"), 0.5)), ...field("f-r", "回す（度）", number(0, v => { if (v) reshape(id, placeMesh(m, 0, 0, v), 0, 0, v, "rigid"); }, 1))),
		kind === STRUCT ? h("p", { class: "sub" }, "「面」「頂点」「移動」の道具で形と場所を直せます。大きく作り直す時は、GLB で書き出して外で直してください。") : h("div", { class: "row" }, ...field("r-kind", "屋根の形", h("select", { change: ev => { roof = { ...roof, kind: (ev.target as HTMLSelectElement).value as RoofKind }; panel(); } }, ...ROOFS.map(([k, n]) => h("option", { value: k, selected: roof.kind === k }, n)))), ...field("r-eave", "軒の高さ（m）", number(roof.eave, v => { roof = { ...roof, eave: Math.max(0.5, v) }; })), ...(roof.kind === "flat" ? [] : [...field("r-rise", "軒から棟（m）", number(roof.rise, v => { roof = { ...roof, rise: Math.max(0.1, v) }; })), ...field("r-angle", "棟の向き（度）", number(roof.angle ?? 0, v => { roof = { ...roof, angle: v }; }, 1))])),
		kind === STRUCT ? null : h("div", { class: "btns" }, h("button", { type: "button", id: "r-apply", class: "primary", click: applyRoof }, "この屋根にする"), roof.kind === "flat" ? null : h("button", { type: "button", id: "r-turn", click: () => { roof = { ...roof, angle: ((roof.angle ?? 0) + 180) % 180 - 90 }; applyRoof(); } }, "棟を 90° 回す")),
		h("div", { class: "btns" }, h("button", { type: "button", id: "glb-out", click: () => { void exportGlb([id]); } }, "GLB で書き出す"), h("button", { type: "button", id: "glb-in", click: chooseGlb }, "GLB を読み込む"), __STUDIO_WEB__ ? null : h("button", { type: "button", id: "outside-go", click: () => { void sendOut(id); } }, state.blender ? "Blender で開く" : "外の道具に渡す")),
		h("div", { class: "btns" }, h("button", { type: "button", click: () => view.focus(id) }, "寄る"), typeof ground === "function" && kind !== STRUCT && !up ? h("button", { type: "button", id: "settle", click: () => { const s = onGround(m); if (s && s.shift) reshape(id, s.mesh, 0, 0, 0, "rigid"); } }, "足元を地面に合わせる") : null, e && b ? h("button", { type: "button", click: () => apply([id, ...[...(partsOf.get(id) ?? [])].filter(p => entry(p))].map(k => ({ id: k, after: undefined }))) }, "元の形に戻す") : null, h("button", { type: "button", id: "del", class: "danger", click: remove }, "消す")));
}
/** 屋上の立体も一緒に消す（宙に残さない） */
const remove = (): void => { if (!sel.length) return; apply(withRiders(sel).map(id => ({ id, after: isNewId(id) ? undefined : { mesh: null, how: "manual" as const } }))); };
/** 点群で組めるのは、元のタイルにある、地面に立つ棟だけ */
const rebuildable = (id: string): boolean => base.has(id) && !!meshOf(id) && !structLayer(id) && !bossOf(id) && !floating(id);
function lidarBox(): HTMLElement {
	const f = open!.model.frame, near = [...state.sources, ...state.surfels].filter(s => inBox(s, f.lon, f.lat)), ids = sel.filter(rebuildable);
	const box = h("section", {}, h("h2", {}, "点群から LoD2 にする"));
	if (state.sourcesError) box.append(h("p", { class: "warn" }, `点群の処理の準備ができていません（Python の部品）。README の「準備」を見てください。${state.sourcesError.split("\n").pop()}`));
	box.append(h("div", { class: "row" }, ...field("l-src", "点群", h("select", { change: ev => { source = (ev.target as HTMLSelectElement).value; panel(); } }, ...near.map(s => h("option", { value: s.id, selected: source === s.id }, s.name)), h("option", { value: "file", selected: source === "file" }, "ファイルか URL（LAS／LAZ）")))));
	if (source === "file") box.append(h("div", { class: "row" }, ...field("l-files", "場所", h("input", { value: fileSrc.files, placeholder: "/Users/…/a.laz, https://…", input: ev => { fileSrc.files = (ev.target as HTMLInputElement).value; } })), ...field("l-epsg", "EPSG", h("input", { value: fileSrc.epsg, placeholder: "空ならファイルから", inputmode: "numeric", input: ev => { fileSrc.epsg = (ev.target as HTMLInputElement).value; } })), ...field("l-att", "出典の表記", h("input", { value: fileSrc.attribution, input: ev => { fileSrc.attribution = (ev.target as HTMLInputElement).value; } })), ...field("l-lic", "ライセンス", h("select", { change: ev => { fileSrc.license = (ev.target as HTMLSelectElement).value as LicenseId | ""; } }, h("option", { value: "", selected: !fileSrc.license }, "選んでください"), ...licenseOptions(fileSrc.license)))));
	if (state.surfels.some(s => s.id === source)) box.append(h("div", { class: "btns" }, h("button", { type: "button", id: "s-all", disabled: !!job, click: () => { void showSurfels(false); } }, "升の全体を重ねる"), h("button", { type: "button", id: "s-near", disabled: !!job, click: () => { void showSurfels(true); } }, "見ている所を細かく")));
	if (job) box.append(h("div", { class: "job", role: "status" }, h("p", {}, job.text), h("div", { class: "btns" }, h("button", { type: "button", click: () => { void api.cancelJob(job!.id); } }, "中止する"))));
	else box.append(h("div", { class: "btns" }, h("button", { type: "button", id: "lidar", class: "primary", disabled: !ids.length || (!!state.sourcesError && !state.surfels.some(s => s.id === source)), click: () => { void lidar(ids); } }, ids.length ? `選んだ ${ids.length.toLocaleString()} 棟を組み立てる` : sel.length ? "地面に立つ建物を選んでください" : "建物を選んでください")));
	if (report) box.append(h("p", { class: "sub", id: "report" }, report));
	if (cloud) box.append(h("label", { class: "sub" }, h("input", { type: "checkbox", id: "l-show", checked: cloudOn, change: ev => { cloudOn = (ev.target as HTMLInputElement).checked; view.showCloud(cloudOn); } }), " 点群を重ねて見る"));
	return box;
}

// ── 保存先に戻す ──
const NAMES: Record<string, string> = { buildings: "LoD0 の足形", buildings3d: "立体" };
async function publish(): Promise<void> {
	const d = $<HTMLDialogElement>("dlg"), close = (): void => d.close(), view_ = (...k: (Node | string | null)[]): void => d.replaceChildren(h("h2", {}, "保存先に戻す"), ...k.filter((x): x is Node | string => x !== null));
	const line = h("p", { class: "job", role: "status" }, "差し替えの束を手元で組み立てています…"); view_(line); d.showModal(); d.oncancel = e => { if (busy) e.preventDefault(); }; let busy = true, licenseOk = false;
	const fail = (e: unknown): void => { busy = false; view_(h("p", { class: "warn" }, (e as Error).message), h("div", { class: "btns" }, h("button", { type: "button", click: close }, "閉じる"))); };
	try {
		await flush(); const r = await api.waitJob<api.BuildResult>((await api.startBuild()).id, s => { line.textContent = s; }); busy = false;
		view_(h("p", {}, `${r.tiles.length} タイルを組み直し、建物の数を突き合わせました。${r.lod3 ? `LoD3 の GLB は ${r.lod3} 棟（${(r.lod3Bytes / 1e6).toFixed(1)} MB）です。` : ""}まだ保存先は変えていません。`),
			r.handed.length ? h("p", { id: "handed" }, `動かして升の外へ出た ${r.handed.length} 個を、行き先の升へ移します（${[...new Set(r.handed.map(x => `${cellName(state.order, x.from)} から ${cellName(state.order, x.to)}`))].join("、")}）。`) : null,
			h("table", {}, h("tr", {}, h("th", {}, "タイル"), h("th", {}, "層"), h("th", {}, "前"), h("th", {}, "後")), ...r.tiles.flatMap(t => [...["buildings", "buildings3d", ...(t.structs ?? [])].map(k => [NAMES[k] ?? LAYER_NAME[k] ?? k, t.before[k] ?? 0, t.after[k] ?? 0] as const), ...(t.trees ? [["木（本）", ...t.trees] as const] : [])].map(([name, a, b]) => h("tr", {}, h("td", {}, t.name), h("td", {}, name), h("td", {}, a.toLocaleString()), h("td", {}, b.toLocaleString()))))),
			h("p", { class: "sub" }, `保存先：${r.target}（${(r.bytes / 1e6).toFixed(1)} MB を上げます）。今の束の控えを手元に取ってから上書きします。`),
			r.tiles.some(t => t.uses.length) ? h("ul", { id: "uses" }, ...r.tiles.flatMap(t => t.uses.map(u => h("li", {}, `${t.name}：${u.source || "出典の記入なし"}（${LICENSES[u.license].name}）${u.count.toLocaleString()} 棟`)))) : null,
			r.ask ? h("label", { class: "warn" }, h("input", { type: "checkbox", id: "lic-ok", change: ev => { licenseOk = (ev.target as HTMLInputElement).checked; $<HTMLButtonElement>("upload").disabled = !r.canUpload || !licenseOk; } }), " この升は ODbL で配ります。CC BY 4.0 の形を混ぜてよいことを、配布元の条件で確かめました。") : null,
			r.canUpload ? null : h("p", { class: "warn" }, "書き込みの鍵が無いので上げられません。README の「鍵」を見てください。組み立てた束は手元にあります。"),
			h("div", { class: "btns" }, h("button", { type: "button", click: close }, "やめる"), h("button", { type: "button", id: "upload", class: "primary", disabled: !r.canUpload || r.ask, click: () => { void upload(); } }, "上書きして公開する")));
	} catch (e) { fail(e); }
	async function upload(): Promise<void> {
		busy = true; const l = h("p", { class: "job", role: "status" }, "控えを取っています…"); view_(l);
		try {
			const r = await api.waitJob<api.UploadResult>((await api.startUpload(licenseOk)).id, s => { l.textContent = s; }); busy = false; state = await api.getState(); countCells();
			view_(h("p", { id: "done" }, "保存先に戻しました。読み戻して、中身が一致することも確かめました。"), r.historyError ? h("p", { class: "warn" }, `升の履歴に行を足せませんでした（${r.historyError}）。次にこの升を公開する時に埋めます。`) : null, h("p", { class: "sub" }, `控え：${r.backup}`), h("div", { class: "btns" }, h("button", { type: "button", class: "primary", click: close }, "閉じる")));
			if (open) { const n = open.npix; open = null; await openCell(n); }
		} catch (e) { fail(e); }
	}
}

// ── 編集の記録をファイルで移す（carry.ts）──
const HERE = __STUDIO_WEB__ ? "公開版" : "手元の版", THERE = __STUDIO_WEB__ ? "手元の版" : "公開版";
const FITS: Record<Fit, (a: Arrival) => string> = {
	ok: () => "入れられます", same: () => "同じ編集がもうあります", clash: a => `ここにも別の編集が ${a.mine.toLocaleString()} 件あります。入れると、ここの編集は消えます`,
	moved: () => "編集の後に、公開中の升が変わりました。番号が合わないので入れられません", back: () => "前の版に戻す用意です。手元の版で読み込んでください", order: () => "升の大きさが違うので入れられません" };
async function carry(): Promise<void> {
	const d = $<HTMLDialogElement>("dlg"); let busy = false; d.oncancel = e => { if (busy) e.preventDefault(); };
	const close = h("button", { type: "button", click: () => d.close() }, "閉じる"), page = (...k: (Node | null)[]): void => d.replaceChildren(h("h2", {}, "編集を移す"), ...k.filter((x): x is Node => !!x));
	const work = async (text: string, fn: (log: (s: string) => void) => Promise<void>): Promise<void> => {
		const l = h("p", { class: "job", role: "status" }, text); busy = true; page(l);
		try { await fn(s => { l.textContent = s; }); } catch (e) { page(h("p", { class: "warn", id: "carry-error" }, (e as Error).message), h("div", { class: "btns" }, close)); } finally { busy = false; }
	};
	const out = (): Promise<void> => work("編集を集めています…", async log => {
		await flush(); if (unsaved) throw new Error("今の升の編集を保存できていないので、書き出しません。"); const r = await pack(state.edits.map(e => e.npix), log); saveBlob(new Blob([r.bytes], { type: "application/octet-stream" }), r.name);
		page(h("p", { id: "carry-out" }, `${r.name}（${r.bytes.length < 1e5 ? `${Math.ceil(r.bytes.length / 1e3)} KB` : `${(r.bytes.length / 1e6).toFixed(1)} MB`}）を書き出しました。`), h("p", { class: "sub" }, `${THERE}で「編集を移す」を押し、このファイルを読み込んでください。ここの編集はそのまま残ります。`), h("div", { class: "btns" }, close));
	});
	const into = (file: File): Promise<void> => work("ファイルを読んでいます…", async log => {
		await flush(); if (unsaved) throw new Error("今の升の編集を保存できていないので、読み込みません。"); const { pack: p, list } = await inspect(new Uint8Array(await file.arrayBuffer()), state.order, log), pick = new Set(list.filter(a => a.fit === "ok").map(a => a.edits.npix));
		const go = h("button", { type: "button", class: "primary", id: "carry-go", click: () => { const chosen = list.filter(a => pick.has(a.edits.npix)).map(a => a.edits); void work("編集を入れています…", async () => { try { await accept(p, chosen); } finally { await arrived(chosen.map(e => e.npix)); }   /* 途中で止まっても、入った分を画面に出す */ page(h("p", { id: "carry-in" }, `${chosen.length} 升の編集を${HERE}に入れました。`), h("div", { class: "btns" }, close)); }); } }) as HTMLButtonElement;
		const ready = (): void => { go.disabled = !pick.size; go.textContent = pick.size ? `${pick.size} 升の編集を入れる` : list.some(a => a.fit === "clash") ? "入れる升を選んでください" : "入れられる升がありません"; }; ready();
		page(h("p", {}, `${new Date(p.made).toLocaleString("ja-JP")} に書き出した、${list.length} 升の編集です。`), h("ul", { id: "carry-list" }, ...list.map(a => { const can = a.fit === "ok" || a.fit === "clash", n = a.edits.npix; return h("li", {}, h("label", {}, h("input", { type: "checkbox", "data-n": n, checked: pick.has(n), disabled: !can, change: ev => { if ((ev.target as HTMLInputElement).checked) pick.add(n); else pick.delete(n); ready(); } }), ` 升 ${cellName(a.edits.order, n)}（${a.edits.restore ? `版 ${a.edits.restore.v} に戻す用意と、` : ""}${a.count.toLocaleString()} 件）`), h("p", { class: a.fit === "ok" || a.fit === "same" ? "sub" : "warn" }, `${FITS[a.fit](a)}。`)); })), h("div", { class: "btns" }, close, go));
	});
	const file = h("input", { type: "file", id: "carry-file", hidden: true, change: ev => { const f = (ev.target as HTMLInputElement).files?.[0]; if (f) void into(f); } }) as HTMLInputElement, n = state.edits.length;
	page(h("p", {}, `編集の記録を 1 つのファイルにして、${THERE}やほかの端末へ移します。LoD3 の GLB も一緒に入ります。保存先は変わりません。`), file, h("div", { class: "btns" }, close, h("button", { type: "button", id: "carry-read", click: () => file.click() }, "ファイルを読み込む"), h("button", { type: "button", id: "carry-save", class: "primary", disabled: !n, click: () => { void out(); } }, n ? `${n} 升の編集を書き出す` : "書き出す編集はありません"))); d.showModal();
}
/** 編集を入れた後：一覧を読み直し、開いている升に入ったなら開き直す（前の取り消しは、もう合わない） */
async function arrived(cells: readonly number[]): Promise<void> {
	state = await api.getState(); for (const n of cells) steps.delete(n); map.setEdited(state.edits.map(e => e.npix)); const n = open?.npix;
	if (n !== undefined && cells.includes(n)) { open = null; countCells(); await openCell(n); } else { countCells(); if (open) void loadGuests(open); else if (cells.length === 1) await openCell(cells[0]); }
}

// ── 始まり ──
async function main(): Promise<void> {
	if (__STUDIO_WEB__) $("publish").hidden = true;   // 公開版は保存先へ書けない
	try { state = await api.getState(); } catch (e) { $("map-note").textContent = `始められませんでした：${(e as Error).message}`; return; }
	try { view = await View3D.create($("gl"), {
		pickTree(id, add) { sel = []; mark(); treeSel = add ? treeSel.includes(id) ? treeSel.filter(x => x !== id) : [...treeSel, id] : [id]; view.selectTrees(treeSel); hint(); panel(); }, plant: clickGround, moveTrees,
		pick(id, add) { if (treeSel.length) { treeSel = []; view.selectTrees([]); } if (id) { const o = bossOf(id), one = sel.length === 1 && !add && view.tool === "select" ? sel[0] : null; if (o && !(one && (one === o || bossOf(one) === o))) id = o; } sel = !id ? (add ? sel : []) : add ? (sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]) : [id]; if (sel.length === 1) { const m = meshOf(sel[0])!, b = base.get(sel[0]), o = b?.rings ?? outlineOf(m); roof = { ...roof, eave: Math.max(0.5, Math.round((zRange(m)[1] || DEFAULT_HEIGHT) * 10) / 10), angle: o.length ? Math.round(minRect(o[0][0]).angle) : 0 }; } mark(); hint(); panel(); },
		edit(id, mesh, done, note, shift) { if (!done) { const m = meshOf(id)!; for (const r of riders(id)) view.update(r.id, { id: r.id, mesh: followOwner(r.mesh, m, mesh, ...shift), kind: kindNow(id), edited: true }, true); view.update(id, { id, mesh, kind: kindOf(mesh), edited: true }); hint(note); return; } hint(); reshape(id, mesh, ...shift, 0, view.tool === "move" ? "rigid" : "shape"); },
		drawing(n) { if (n) hint(n < 3 ? `${n} 点。あと ${3 - n} 点以上` : `${n} 点。最初の点かダブルクリックで閉じます`); else if (open) hint(); },
		drawn(ring, baseZ) { ask(ring, baseZ); },
		goCell(n) { void openCell(n); }, overCell(n) { const x = around.find(a => a.npix === n); if (!moving) hint(x && aroundName(x)); }, turned(h) { arrows?.place(h, toolsEnd()); },
	}); } catch (e) { $("map-note").textContent = (e as Error).message; return; }
	map = await createTileMap($("map"), state.order, { pick: n => { void openCell(n); }, hover: h => { if (document.body.dataset.view === "map") $("where").textContent = h ? `${cellName(h.o, h.n)}（Norder ${h.o}・1 辺 ${h.side >= 1e4 ? Math.round(h.side / 1e3) : (h.side / 1e3).toFixed(1)} km）` : ""; }, grid: o => { gridOrder = o; gridNote(); }, trouble: r => { mapTrouble = `地図のデータを読めません（${r}）。通信を確かめて、頁を開き直してください。`; gridNote(); } });
	const gridBox = $<HTMLInputElement>("grid"); gridBox.onchange = () => map.setGrid(gridBox.checked);
	addEventListener("keydown", e => { if (e.key.toLowerCase() === "g" && !e.metaKey && !e.ctrlKey && !(e.target instanceof HTMLInputElement && e.target.type !== "checkbox") && document.body.dataset.view === "map") gridBox.click(); });
	map.setEdited(state.edits.map(e => e.npix)); countCells();
	view.loadGlb = api.getGlb; arrows = new Arrows($("arrows"), n => { void openCell(n); }, s => { if (!moving) hint(s ?? undefined); });
	if (state.job) $("map-note").textContent = "前に始めた処理がまだ動いています。";
	$("tab-map").onclick = () => show("map"); $("tab-3d").onclick = () => show("3d"); $("fit").onclick = () => view.fit(); $("mode-3d").onclick = () => setMode("3d"); $("mode-osm").onclick = () => setMode("osm"); $("undo").onclick = () => travel(undo, redo, "before"); $("redo").onclick = () => travel(redo, undo, "after"); $("carry").onclick = () => { if (job || busyCell || moving) return hint("処理が終わるまで待ってください。"); void carry(); }; $("publish").onclick = () => { void publish(); };
	for (const b of document.querySelectorAll<HTMLElement>("[data-tool]")) b.onclick = () => tool(b.dataset.tool as Tool);
	$<HTMLFormElement>("goto").onsubmit = e => { e.preventDefault(); const v = $<HTMLInputElement>("goto-in").value.split(/[,\s]+/).map(Number); if (v.length === 2 && v.every(Number.isFinite) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90) { map.go(v[0], v[1]); gridNote(); } else $("map-note").textContent = "経度, 緯度 の順に、数で入れてください（例：139.767, 35.681）。"; };
	const gl = $("gl"); gl.addEventListener("dragover", e => e.preventDefault()); gl.addEventListener("drop", e => { e.preventDefault(); const x = e.dataTransfer?.files[0]; if (x && open && mode === "3d") void importGlb(x); });
	addEventListener("keydown", e => {
		if (document.body.dataset.view !== "3d" || mode === "osm" || $<HTMLDialogElement>("dlg").open || /^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) travel(redo, undo, "after"); else travel(undo, redo, "before"); return; } if (e.metaKey || e.ctrlKey || e.altKey) return;
		const t = (["select", "face", "vertex", "move", "draw", "tree"] as Tool[])[+e.key - 1]; if (t) tool(t); else if (e.key === "Delete" || e.key === "Backspace") { if (treeSel.length) removeTrees(); else remove(); } else if (e.key === "Enter" && view.tool === "draw") { e.preventDefault(); view.finishSketch(); } else if (e.key === "Escape") { view.cancelSketch(); if (rowFrom) { rowFrom = null; rowRun = false; view.setRowStart(null); hint(); } else tool("select"); }
	});
	addEventListener("beforeunload", e => { if (saveTimer) e.preventDefault(); });
	window.__studio = { view, map, openCell, get open() { return open; }, get sel() { return sel; } };
}
/** 描いた輪を立てる高さを聞く */
function ask(ring: [number, number][], baseZ: number): void {
	const d = $<HTMLDialogElement>("dlg"), target = sel.length === 1 ? sel[0] : null; let height = 3; d.oncancel = null;
	const make = (): void => { d.close(); const box = weldMesh(buildBox([[ring]], height, Math.round(baseZ * 100) / 100)); if (target && joinTo) { const m = meshOf(target)!; apply([{ id: target, after: edited(target, joinMesh(m, box)) }]); } else { const id = newId(open!.edits); sel = [id]; setMesh(id, box); } tool("select"); };
	const input = h("input", { type: "number", step: 0.5, min: 0.5, value: String(height), id: "d-h", input: ev => { height = Math.max(0.5, parseFloat((ev.target as HTMLInputElement).value) || 0.5); } });
	d.replaceChildren(h("h2", {}, "描いた輪を立てる"), h("form", { method: "dialog", submit: ev => { ev.preventDefault(); make(); } }, h("label", { for: "d-h" }, "高さ（m）"), input, target ? h("label", { class: "sub" }, h("input", { type: "checkbox", checked: joinTo, change: ev => { joinTo = (ev.target as HTMLInputElement).checked; } }), " 選んでいる建物に足す（外すと新しい建物になります）") : null, h("div", { class: "btns" }, h("button", { type: "button", click: () => d.close() }, "やめる"), h("button", { type: "submit", class: "primary" }, "立てる"))));
	d.showModal(); (input as HTMLInputElement).select();
}
void main();
