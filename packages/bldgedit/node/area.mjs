#!/usr/bin/env node
// 範囲の中の升を起点に近い順に、LoD0・LoD1 の棟だけ点群から LoD2 にする。置き場は読むだけ＝結果は編集の記録（スタジオが読む形）として手元に残す。
//   node area.mjs list   --area=<areas/*.json>                       升の一覧（通信なし）
//   node area.mjs survey --area=… --work=<作業場所> [--read=<束の根>]    升ごとの LoD の棟数
//   node area.mjs run    --area=… --work=… [--cells=1] [--npix=<番号>] [--python=…] [--jobs=…] [--blocks=<数>] [--points=<LAS,…> --epsg=…] [--dem=<標高の束>|0] [--parallel=<同時に組む升の数>]
//   node area.mjs overlaps --area=… --work=… [--cells=…|--npix=…] [--gsi=<足形の束>] [--python=…]   組み終えた升の、重なる棟だけを地理院ベクターの足形で組み直す
//     prune の前に行う（点群が要る）。run をやり直すと元に戻るので、その時はもう一度行う（組んだ形は控えを使う）
//   node area.mjs strays --area=… --work=… [--merge] [--yes]                      升の境で親の建物と別れた屋上の部品を、親の升へ移す（--yes が無ければ数えるだけ）
//     全部の升の run・overlaps が済んだ後に 1 度だけ行う（範囲のまわりの升も読む・点群は要らない）。元の形は before-strays/ に残す
//   node area.mjs doubles --area=… --work=… [--yes]                                升の中の二重（別の棟の中に隠れた棟・同じ場所の同じ建物）を外す（--yes が無ければ数えるだけ）
//     strays の後に行う（点群は要らない）。元の編集は before-doubles/、外した棟とその形・迷って残した組は doubles/ に残す
//   node area.mjs prune  --area=… --work=… [--python=…] [--yes]        使い終わった点群を控えから消す（--yes が無ければ数えるだけ）
//     使い終わった＝その図郭に掛かる範囲内の升がすべて「組み終え、検査も済んだ」（<work>/checked/<番号>.json の sha が reports と同じ）
//   範囲に少しでも掛かる升は丸ごと組む。--clip=1 なら範囲の外の棟を外す
//   途中で止めても、済んだ区画は blocks/ に残り、同じ命令で続きから動く。--blocks は升ごとに新しく組む区画の上限（試しに使う）
process.env.HPX_AUTHALIC ??= "1";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const { decodeMLT } = await import("./setup.mjs"), { openDir, openStore } = await import("./store.mjs"), { sha256, run } = await import("./publish.mjs"), { lidarLod2, overlapEvidence } = await import("./lidar.mjs");
const { cellBounds, areaCells, pickBuildings, blocksOf, judge, readBuildings, emptyEdits, checkEdits, tileGround, settle, overlapPlan, chooseByPoints, looseParts, planStrays, withParts, footprintOf, newId, editedShapes, solidOf, hiddenMeshes, findDoubles, pickDoubles, buildBox, classifyMesh, zRange } = await import("../src/index.ts");

const { hpxNeighbors } = await import("@ortho-earth/core/healpix");

const CROP = path.join(path.dirname(fileURLToPath(import.meta.url)), "../pointcloud/crop.py");
export const ORDER = 12, LIVE = "https://r2.equaltiles.org/GIS/hpx/jtrial/world/", DEM = "https://r2.equaltiles.org/GIS/hpx/jtrial-parts/dem/";
const NO_POINTS = /この場所の点群が見つからない|選んだ建物のまわりに点が無い/;
const save = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(x)); fs.renameSync(f + ".tmp", f); };
const load = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
const tally = xs => { const o = {}; for (const x of xs) o[x] = (o[x] ?? 0) + 1; return o; };

/** 升を読んで棟ごとの扱いを決める。建物の無い升は null */
export async function readCell(store, npix, ring) {
	const t = await store.tile(ORDER, npix); if (!t.bytes) return null;
	const model = readBuildings(decodeMLT(new Uint8Array(t.bytes)), ORDER, npix), picks = pickBuildings(model, ring);
	return { sha: sha256(t.bytes), from: t.from, model, picks, counts: tally(picks.values()), targets: tally(model.buildings.filter(b => picks.get(b.id) === "target").map(b => `lod${b.info.lod}`)) };
}

/** 検査まで済んだ升か。検査した人（台本）が、見た報告の sha と when を checked/ に書く。組み直した後の古い印は効かない */
export function isChecked(work, npix) { const r = load(path.join(work, "reports", `${npix}.json`)), c = load(path.join(work, "checked", `${npix}.json`)); return !!r && !!c && r.whole === true && r.blocksDone === r.blocks && c.sha === r.sha && c.made === r.made; }

/** 1 升を組む。ground＝地図の標高（渡すと、足元をその地面に合わせて棟ごと上下に動かす＝高さは「地面＋そこからの高さ」で揃える。点群の実測の足元の海抜は measured/ に残す）。build＝lidarLod2 と同じ口（検定では差し替える） */
export async function runCell({ cell, npix, work, source, license, python, jobs, maxBlocks = Infinity, ground = null, whole = false, build = lidarLod2, log = () => {} }) {
	const dir = path.join(work, "blocks", `${npix}-${cell.sha.slice(0, 12)}`), byId = new Map(cell.model.buildings.map(b => [b.id, b])), blocks = blocksOf(cell.model.buildings.filter(b => cell.picks.get(b.id) === "target"));
	const foot = { moved1m: 0, moved3m: 0, maxUp: 0, maxDown: 0 }, measured = {}, items = {}, review = {}, skipped = {}, states = []; let fresh = 0, done = 0, seconds = 0;
	for (const [i, list] of blocks.entries()) {
		const f = path.join(dir, `${createHash("sha256").update(list.map(b => b.id).join()).digest("hex").slice(0, 16)}.json`);   // 名前＝組む棟の顔ぶれ。選び方が変われば組み直す
		let r = load(f);
		if (!r) {
			if (fresh >= maxBlocks) continue; fresh++; const t0 = Date.now(), ids = list.map(b => b.id); log(`升 ${npix}：区画 ${i + 1} / ${blocks.length}（${ids.length} 棟）`);
			try { const g = await build({ buildings: cell.model.buildings, ids, frame: cell.model.frame, source, dir: path.join(work, "tmp", String(npix)), cache: path.join(work, "pointcloud"), python, log, ...(jobs ? { jobs } : {}) }); r = { built: g.built, skipped: g.skipped, attribution: g.attribution }; }
			catch (e) { if (!NO_POINTS.test(e.message)) throw e; r = { built: {}, skipped: Object.fromEntries(ids.map(id => [id, "点群が無い"])), attribution: "" }; }   // ほかの失敗は止める＝続きから動かせる
			r.seconds = (Date.now() - t0) / 1000; save(f, r);
		}
		done++; seconds += r.seconds; Object.assign(skipped, r.skipped);
		for (const [id, mesh] of Object.entries(r.built)) {
			const j = judge(byId.get(id), mesh); states.push(j.state); if (j.state === "same") continue;
			const k = ground && settle(mesh, ground); if (k) { const d = Math.abs(k.shift); if (d > 1) foot.moved1m++; if (d > 3) foot.moved3m++; foot.maxUp = Math.max(foot.maxUp, k.shift); foot.maxDown = Math.max(foot.maxDown, -k.shift); } measured[id] = mesh.ground;
			const e = { mesh: k?.mesh ?? mesh, how: "lidar", source: r.attribution, license };
			if (j.state === "review") review[id] = { ...e, why: j.why }; else items[id] = e;
		}
	}
	const why = tally(Object.values(skipped)), SMALL = "小さい";   // 20 m² 未満は元の形のまま＝組めなかった棟には数えない（2026-12-27 Kenji）
	const edits = checkEdits({ ...emptyEdits(ORDER, npix, cell.sha), items }), report = { made: new Date().toISOString(), whole, npix, sha: cell.sha, from: cell.from, counts: cell.counts, targets: cell.targets, blocks: blocks.length, blocksDone: done, results: tally(states), small: why[SMALL] ?? 0, skipped: Object.fromEntries(Object.entries(why).filter(([k]) => k !== SMALL)), foot, seconds: Math.round(seconds) };
	save(path.join(work, "edits", `${npix}.json`), edits); save(path.join(work, "measured", `${npix}.json`), measured); save(path.join(work, "review", `${npix}.json`), review); save(path.join(work, "reports", `${npix}.json`), report);
	return { edits, review, report };
}

/** 組み終えた 1 升の重なりを、足形 prints（経緯度の多角形の列）に合わせて直す。足形がいまの建物（点群）と合わない組は、重なった棟のうち点群に合う方を残す。build・evidence＝lidarLod2 と同じ口 */
export async function fixOverlaps({ cell, npix, work, prints, source, license, python, jobs, ground = null, build = lidarLod2, evidence = overlapEvidence, log = () => {} }) {
	const at = d => path.join(work, d, `${npix}.json`), edits = checkEdits(load(at("edits"))), report = load(at("reports")), review = load(at("review")) ?? {}, measured = load(at("measured")) ?? {};
	if (edits.sha !== cell.sha || report?.sha !== cell.sha) throw new Error(`升 ${npix} は組んだ後に置き場で変わった`); 
	const strip = o => { const l = looseParts(cell.model.buildings, edits.items); for (const id of l) edits.items[id] = { mesh: null, how: "lidar" }; o.parts = (o.parts ?? 0) + l.length; return l.length; };   // 外した棟に載っていた部品を宙に残さない
	if (report.overlap) { const first = report.overlap.parts === undefined; if (strip(report.overlap)) { report.made = new Date().toISOString(); save(at("edits"), checkEdits(edits)); } else if (!first) return report.overlap; save(at("reports"), report); return report.overlap; }   // 直し済みの升は部品だけ見る（点群は要らない）
	save(at("before-overlap"), edits);
	const { frame, buildings } = cell.model, byId = new Map(buildings.map(b => [b.id, b])), polys = prints.map(p => p.map((r, i) => { const q = r.map(([x, y]) => frame.fromLonLat(x, y)), a = q.reduce((s, u, k) => { const w = q[(k + 1) % q.length]; return s + u[0] * w[1] - w[0] * u[1]; }, 0); return (a > 0) === (i === 0) ? q : q.reverse(); }));
	const shapes = () => [...buildings.filter(b => !(b.info.raised && b.info.lod > 0) && edits.items[b.id]?.mesh !== null).map(b => ({ id: b.id, kind: edits.items[b.id] ? "edit" : b.info.lod >= 2 ? "lod2" : "box", mesh: edits.items[b.id]?.mesh ?? b.mesh, ...(b.rings && !edits.items[b.id] ? { rings: b.rings } : {}) })), ...Object.entries(edits.items).filter(([id, e]) => id.startsWith("new|") && e.mesh).map(([id, e]) => ({ id, kind: "edit", mesh: e.mesh }))];
	const all = shapes(), plan = overlapPlan(all, polys), out = { pairs: plan.pairs, onLod2: plan.onLod2.length, fixed: 0, kept: 0, dropped: 0, lidar: 0, box: 0, left: {}, after: 0 };
	for (const id of plan.onLod2) { review[id] = { ...edits.items[id], why: "既存の LoD2 と重なる" }; delete edits.items[id]; }
	const back = new Set(plan.onLod2), leave = why => { out.left[why] = (out.left[why] ?? 0) + 1; }, foot = new Map(all.map(s => [s.id, s.rings ?? footprintOf(s.mesh)]));
	const ask = plan.groups.filter(g => { const why = g.members.some(m => back.has(m)) ? "既存の LoD2 と重なる" : g.why === "地理院に合う足形が無い" ? null : g.why; if (why) leave(why); return !why; }).map(g => g.why ? { ...g, prints: [] } : g);
	let seen = []; if (ask.length) try { log(`升 ${npix}：重なり ${ask.length} 組を点群で見る`); seen = await evidence({ groups: ask.map(g => ({ members: g.members.map(id => foot.get(id)), prints: g.prints.map(k => [polys[k]]) })), frame, source, dir: path.join(work, "tmp", `${npix}-evidence`), cache: path.join(work, "pointcloud"), python, log }); } catch (e) { if (!NO_POINTS.test(e.message)) throw e; }
	const todo = [], drop = new Set(), info = new Map(), record = [];
	ask.forEach((g, n) => {
		const c = seen[n] ? chooseByPoints(seen[n].cells, g.members.length, g.prints.length, undefined, plan.hits.map(h => h.map(id => g.members.indexOf(id))).filter(([a, b]) => a >= 0 && b >= 0)) : { how: "leave", why: "点群が無い" }; record.push({ members: g.members, prints: g.prints.map(k => prints[k]), ...c });
		if (c.how === "leave") leave(c.why); else if (c.how === "prints") { todo.push(g); g.prints.forEach((k, i) => info.set(k, seen[n].prints[i])); } else { out.kept++; g.members.forEach((id, i) => { if (!c.keep.includes(i)) drop.add(id); }); }
	});
	save(at("overlap"), record); out.dropped = drop.size; const gone = new Set([...drop, ...todo.flatMap(g => g.members)]);
	const adds = todo.flatMap(g => g.prints.map(k => {   // 屋根が組めない時は、点群の屋根の高さの箱にする。番号は元の足形とぶつからない所から（組み立ての台本は層 buildings だけを読む）
		const q = info.get(k), g0 = Math.floor(q.ground * 2) / 2, rings = [polys[k]], m = buildBox(rings, Math.max(q.roof - g0, 2), g0); return { id: `buildings|${1e6 + k}`, layer: "buildings", index: 1e6 + k, props: {}, rings, mesh: m, info: { ...classifyMesh(m), lod: 0 } };
	}));
	const others = buildings.filter(b => !gone.has(b.id)), built = {}; let attribution = "";
	for (const list of blocksOf(adds)) {
		const f = path.join(work, "blocks", `${npix}-${cell.sha.slice(0, 12)}`, `overlap-${createHash("sha256").update(JSON.stringify(list.map(a => a.rings))).digest("hex").slice(0, 16)}.json`); let r = load(f);
		if (!r) { log(`升 ${npix}：重なりを組み直す（${list.length} 棟）`); try { const g = await build({ buildings: [...others, ...adds], ids: list.map(a => a.id), frame, source, dir: path.join(work, "tmp", `${npix}-overlap`), cache: path.join(work, "pointcloud"), python, log, ...(jobs ? { jobs } : {}) }); r = { built: g.built, attribution: g.attribution }; } catch (e) { if (!NO_POINTS.test(e.message)) throw e; r = { built: {}, attribution: "" }; } save(f, r); }
		Object.assign(built, r.built); attribution ||= r.attribution;
	}
	for (const id of gone) { delete review[id]; if (id.startsWith("new|")) delete edits.items[id]; else edits.items[id] = { mesh: null, how: "lidar" }; }
	for (const a of adds) {
		const got = built[a.id], tall = got && zRange(got)[1] > 400, m = got && !tall ? got : a.mesh, id = newId(edits), k = ground && settle(m, ground); out[got && !tall ? "lidar" : "box"]++; measured[id] = m.ground;
		edits.items[id] = { mesh: k?.mesh ?? m, how: "lidar", source: [attribution, "国土地理院ベクトルタイルの建物の足形を加工"].filter(Boolean).join(" · "), license };
	}
	strip(out); out.fixed = todo.length; out.after = overlapPlan(shapes(), []).pairs; report.overlap = out; report.made = new Date().toISOString();   // 検査の印は付け直しになる
	save(at("edits"), checkEdits(edits)); save(at("review"), review); save(at("measured"), measured); save(at("reports"), report); return out;
}

/** 升 npixs の境で親と別れた部品を探し（plan）、apply なら編集に入れる。merge＝部品を親の建物と 1 つの立体にまとめる（組み直した棟の屋根にもう入っている部品は外す）。read(npix)＝readCell と同じ返り。升ごとに strays/ に印を残す＝途中で止めても 2 重に足さない */
export async function fixStrays({ npixs, work, read, apply = false, merge = false, log = () => {} }) {
	const at = (d, n) => path.join(work, d, `${n}.json`), inside = new Set(npixs), around = n => [...new Set(hpxNeighbors(ORDER, n))].filter(k => k >= 0), all = [...new Set([...npixs, ...npixs.flatMap(around)])].sort((a, b) => a - b), file = path.join(work, "strays-plan.json");
	let plan = load(file); if (plan?.started && plan.merge !== merge) throw new Error("前に始めた時と --merge が違う"); if (!plan || plan.cells.join() !== npixs.join() || !plan.started) {
		const kept = new Map(), get = async n => { if (kept.has(n)) { const c = kept.get(n); kept.delete(n); kept.set(n, c); return c; } const c = await read(n), e = c && load(at("edits", n)); if (e && e.sha !== c.sha) throw new Error(`升 ${n} は組んだ後に置き場で変わった`); const x = c && { npix: n, sha: c.sha, model: c.model, edits: e }; kept.set(n, x); if (kept.size > 40) kept.delete(kept.keys().next().value); return x; };
		plan = { cells: npixs, out: {}, into: {}, own: {}, shas: {}, none: {}, merge };
		for (const [i, n] of all.entries()) {
			const home = await get(n); if (!home) continue; const near = []; for (const k of around(n)) if (inside.has(n) || inside.has(k)) { const c = await get(k); if (c) near.push(c); }   // 範囲の升が関わる組だけ
			const p = planStrays(home, near); if (inside.has(n) && p.none.length) plan.none[n] = p.none; const own = merge && inside.has(n) ? p.own : []; if (own.length) { plan.own[n] = own; plan.shas[n] = home.sha; } for (const s of p.strays) { plan.shas[n] = home.sha; (plan.out[n] ??= []).push({ id: s.id, to: s.to, owner: s.owner, how: s.how }); if (s.how === "move") { plan.shas[s.to] = near.find(c => c.npix === s.to).sha; (plan.into[s.to] ??= []).push({ from: n, id: s.id, owner: s.owner, mesh: s.mesh }); } }
			if (!((i + 1) % 20)) log(`${i + 1} / ${all.length} 升を見た`);
		}
		save(file, plan);
	}
	const outs = Object.values(plan.out).flat(), sum = { cells: Object.keys(plan.shas).length, moved: outs.filter(s => s.how === "move").length, dropped: outs.filter(s => s.how === "drop").length, own: Object.values(plan.own).flat().length, none: Object.values(plan.none).flat().length, outside: Object.keys(plan.shas).filter(n => !inside.has(+n)).map(Number) }; if (!apply) return sum;
	plan.started = true; save(file, plan);   // ここから先は、編集が変わるので数え直さない
	for (const n of Object.keys(plan.shas).map(Number)) {
		if (load(at("strays", n))) continue; const old = load(at("edits", n)), edits = checkEdits(old ?? emptyEdits(ORDER, n, plan.shas[n])); if (edits.sha !== plan.shas[n]) throw new Error(`升 ${n} は組んだ後に置き場で変わった`);
		if (!load(at("before-strays", n))) save(at("before-strays", n), edits); const e = load(at("before-strays", n)), gone = plan.out[n] ?? [], add = plan.into[n] ?? [], own = plan.own[n] ?? [];   // いつも控えから作る＝途中で止まった升も 1 度だけ足す
		for (const s of gone) e.items[s.id] = { mesh: null, how: "manual" }; 
		const joins = merge ? add : [], by = new Map();
		if (own.length || joins.length) { const c = await read(n), mesh = new Map(c.model.buildings.map(b => [b.id, b.mesh])); if (c.sha !== plan.shas[n]) throw new Error(`升 ${n} は組んだ後に置き場で変わった`); for (const o of [...own.filter(o => o.how === "join").map(o => ({ owner: o.owner, mesh: mesh.get(o.id) })), ...joins]) { const l = by.get(o.owner); if (l) l.push(o.mesh); else by.set(o.owner, [o.mesh]); } for (const [id, ps] of by) e.items[id] = { how: "manual", ...e.items[id], mesh: withParts(e.items[id]?.mesh ?? mesh.get(id), ps) }; for (const o of own) e.items[o.id] = { mesh: null, how: "manual" }; }
		for (const a of add) if (!joins.includes(a)) e.items[newId(e)] = { mesh: a.mesh, how: "manual" };
		save(at("edits", n), checkEdits(e)); const r = load(at("reports", n)); if (r) { r.strays = { out: gone.length, into: add.length, own: own.length, merged: by.size }; r.made = new Date().toISOString(); save(at("reports", n), r); } save(at("strays", n), { out: gone, own, into: add.map(({ from, id, owner }) => ({ from, id, owner })) });
	}
	return sum;
}

/** 1 升の二重を外す。cell＝readCell の返り。済んだ升は doubles/ の印を返すだけ */
export function fixDoubles({ cell, npix, work, apply = false }) {
	const at = d => path.join(work, d, `${npix}.json`), done = load(at("doubles")); if (done) return done.sum;
	const old = load(at("edits")), edits = checkEdits(old ?? emptyEdits(ORDER, npix, cell.sha)); if (edits.sha !== cell.sha) throw new Error(`升 ${npix} は組んだ後に置き場で変わった`);
	const was = load(at("before-strays"))?.items ?? {}, shapes = editedShapes(cell.model, edits).filter(s => !(s.id.startsWith("buildings|") && !edits.items[s.id]));   // 足形だけの棟は比べない
	const solids = shapes.map(s => solidOf(s.mesh, cell.model.frame)), lidar = shapes.map(s => edits.items[s.id]?.how === "lidar" || was[s.id]?.how === "lidar"), hidden = hiddenMeshes(solids), list = findDoubles(solids, lidar, hidden), same = pickDoubles(list), id = i => shapes[i]?.id ?? null;
	const removed = [...[...hidden].map(([i, by]) => ({ why: "hidden", i, by })), ...[...same].map(([i, by]) => ({ why: "same", i, by }))].map(({ why, i, by }) => ({ id: id(i), by: id(by), why, mesh: shapes[i].mesh })), left = list.filter(d => !same.has(d.drop) && !same.has(d.keep)).map(d => ({ ids: [id(d.keep), id(d.drop)], kind: d.kind, iou: +d.iou.toFixed(3) }));
	const sum = { buildings: shapes.length, hidden: hidden.size, same: same.size, left: tally(left.map(d => d.kind)) }; if (!apply) return sum;
	if (removed.length) { save(at("before-doubles"), edits); for (const r of removed) edits.items[r.id] = { mesh: null, how: "manual" }; save(at("edits"), checkEdits(edits)); const r = load(at("reports")); if (r) { r.doubles = sum; r.made = new Date().toISOString(); save(at("reports"), r); } }
	save(at("doubles"), { sum, removed, left }); return sum;
}

async function main() {
	const cmd = process.argv[2], opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
	const area = JSON.parse(fs.readFileSync(opt("area", path.join(path.dirname(fileURLToPath(import.meta.url)), "../areas/yamanote.json")), "utf8")), cells = areaCells(area, ORDER);
	if (cmd === "list") { console.log(`${area.name}：${cells.length} 升（${area.fromName}に近い順）`); cells.forEach((c, i) => console.log(`${i + 1}\t${c.npix}\t${c.lon.toFixed(4)},${c.lat.toFixed(4)}\t${(c.distance / 1000).toFixed(2)} km`)); return; }
	if (!["survey", "run", "overlaps", "strays", "doubles", "prune"].includes(cmd)) throw new Error("list・survey・run・overlaps・strays・doubles・prune のどれかを付けてください");
	const work = opt("work"); if (!work) throw new Error("--work= が要ります"); const W = path.resolve(work); if (cmd === "prune") {
		const left = cells.filter(c => !isChecked(W, c.npix)), req = path.join(W, "tmp", "prune.json"); save(req, { source: { id: "tokyo" }, cache: path.join(W, "pointcloud"), keep: left.map(c => cellBounds(ORDER, c.npix)), delete: process.argv.includes("--yes") });
		const r = JSON.parse((await run(opt("python", "python3"), [CROP, "--prune", req])).trim().split("\n").at(-1)); console.log(`${process.argv.includes("--yes") ? "消した" : "消せる"}点群 ${r.deleted.length} 図郭・${(r.bytes / 1e9).toFixed(1)} GB／残す ${r.kept} 図郭（済んでいない升 ${left.length}）`); return;
	}
	const store = openStore({ read: openDir(opt("read", LIVE)) }); await store.refresh();
	const clip = opt("clip") === "1" ? area.ring : undefined; if (opt("clip") === "1" && !clip) throw new Error("--clip は輪が 1 つの範囲だけ");   // 範囲に掛かる升は丸ごと組む（2026-12-27 Kenji「升単位にやった方が効率いい」）
	if (cmd === "survey") {
		const rows = []; for (const [i, c] of cells.entries()) { const x = await readCell(store, c.npix, clip); rows.push({ ...c, from: x?.from ?? null, counts: x?.counts ?? {}, targets: x?.targets ?? {} }); console.log(`${i + 1}/${cells.length}\t${c.npix}\t${JSON.stringify(rows.at(-1).counts)}\t${JSON.stringify(rows.at(-1).targets)}`); }
		save(path.join(W, "survey.json"), { area: area.name, made: new Date().toISOString(), cells: rows }); return;
	}
	if (cmd === "strays") { const yes = process.argv.includes("--yes"), wait = cells.filter(c => !load(path.join(W, "reports", `${c.npix}.json`))?.overlap).map(c => c.npix); if (yes && wait.length) throw new Error(`run か overlaps が済んでいない升がある：${wait.join(", ")}`); console.log(JSON.stringify(await fixStrays({ npixs: cells.map(c => c.npix), work: W, read: n => readCell(store, n), apply: yes, merge: process.argv.includes("--merge"), log: s => console.log(s) }))); return; }
	if (cmd === "doubles") {
		const yes = process.argv.includes("--yes"), all = { hidden: 0, same: 0, left: {} }; if (yes && !load(path.join(W, "strays-plan.json"))?.started) throw new Error("strays --yes が済んでいない");
		for (const c of cells) { const cell = await readCell(store, c.npix); if (!cell) continue; const r = fixDoubles({ cell, npix: c.npix, work: W, apply: yes }); all.hidden += r.hidden; all.same += r.same; for (const k in r.left) all.left[k] = (all.left[k] ?? 0) + r.left[k]; console.log(JSON.stringify({ npix: c.npix, ...r })); }
		console.log(JSON.stringify(all)); return;
	}
	const par = +opt("parallel", 1);
	if (cmd === "run" && par > 1 && !opt("npix")) {   // 升ごとに別のプロセスへ渡す。点群の控えは共有（crop.py が同じ図郭を 1 度だけ取る）
		const queue = cells.slice(0, +opt("cells", 1)), args = process.argv.slice(3).filter(a => !/^--(parallel|cells)=/.test(a)), failed = [], stop = new AbortController(); for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => { queue.length = 0; stop.abort(); });
		await Promise.all(Array.from({ length: par }, async () => { for (let c; (c = queue.shift());) try { await run(process.execPath, [fileURLToPath(import.meta.url), "run", ...args, `--npix=${c.npix}`], { log: s => console.log(`[${c.npix}] ${s}`), signal: stop.signal }); } catch (e) { failed.push(c.npix); console.error(`升 ${c.npix}：${e.message}`); } }));
		if (failed.length) throw new Error(`${failed.length} 升が済んでいない（同じ命令で続きから）：${failed.join(", ")}`); return;
	}
	const only = opt("npix"), files = opt("points"), epsg = opt("epsg"), source = files ? { files: files.split(","), ...(epsg ? { epsg: +epsg } : {}), attribution: opt("attribution") } : { id: "tokyo" };
	const url = opt("dem", DEM), dem = url === "0" ? null : (await import("../../ortho-core/src/elevation/hpxdem.ts")).sharedHpxDem(url);
	for (const c of only ? cells.filter(c => c.npix === +only) : cells.slice(0, +opt("cells", 1))) {
		const cell = await readCell(store, c.npix, clip); if (!cell) { console.log(`升 ${c.npix}：建物が無い`); continue; }
		const ground = dem && await tileGround(cell.model.frame, (x, y) => dem.height(x, y), 512, 64); if (dem && !ground) throw new Error("標高が読めない");
		if (cmd === "overlaps") {
			if (!load(path.join(W, "reports", `${c.npix}.json`))) { console.log(`升 ${c.npix}：まだ組んでいない`); continue; }
			if (load(path.join(W, "reports", `${c.npix}.json`)).overlap) { console.log(JSON.stringify({ npix: c.npix, ...await fixOverlaps({ cell, npix: c.npix, work: W, prints: [] }) })); continue; }
			const b = cellBounds(ORDER, c.npix), pad = 0.002, f = path.join(W, "tmp", `gsi-${c.npix}.json`); fs.mkdirSync(path.dirname(f), { recursive: true });
			await run(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "gsi.mjs"), `--box=${[b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad].join()}`, `--out=${f}`, ...(opt("gsi") ? [`--gsi=${opt("gsi")}`] : [])], { env: { HPX_AUTHALIC: "0" } });
			console.log(JSON.stringify({ npix: c.npix, ...await fixOverlaps({ cell, npix: c.npix, work: W, prints: load(f), source, license: opt("license", files ? "unknown" : "CC-BY-4.0"), python: opt("python", "python3"), jobs: +opt("jobs", 0), ground, log: s => console.log(s) }) })); continue;
		}
		const r = await runCell({ cell, ground, whole: !clip, npix: c.npix, work: W, source, license: opt("license", files ? "unknown" : "CC-BY-4.0"), python: opt("python", "python3"), jobs: +opt("jobs", 0), maxBlocks: +opt("blocks", Infinity), log: s => console.log(s) }); console.log(JSON.stringify(r.report));
	}
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
