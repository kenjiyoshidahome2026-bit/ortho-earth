#!/usr/bin/env node
// 範囲の中の升を起点に近い順に、LoD0・LoD1 の棟だけ点群から LoD2 にする。置き場は読むだけ＝結果は編集の記録（スタジオが読む形）として手元に残す。
//   node area.mjs list   --area=<areas/*.json>                       升の一覧（通信なし）
//   node area.mjs survey --area=… --work=<作業場所> [--read=<束の根>]    升ごとの LoD の棟数
//   node area.mjs run    --area=… --work=… [--cells=1] [--npix=<番号>] [--python=…] [--jobs=…] [--blocks=<数>] [--points=<LAS,…> --epsg=…] [--dem=<標高の束>|0] [--parallel=<同時に組む升の数>]
//   node area.mjs prune  --area=… --work=… [--python=…] [--yes]        使い終わった点群を控えから消す（--yes が無ければ数えるだけ）
//     使い終わった＝その図郭に掛かる範囲内の升がすべて「組み終え、検査も済んだ」（<work>/checked/<番号>.json の sha が reports と同じ）
//   範囲に少しでも掛かる升は丸ごと組む。--clip=1 なら範囲の外の棟を外す
//   途中で止めても、済んだ区画は blocks/ に残り、同じ命令で続きから動く。--blocks は升ごとに新しく組む区画の上限（試しに使う）
process.env.HPX_AUTHALIC ??= "1";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const { decodeMLT } = await import("./setup.mjs"), { openDir, openStore } = await import("./store.mjs"), { sha256, run } = await import("./publish.mjs"), { lidarLod2 } = await import("./lidar.mjs");
const { cellBounds, areaCells, pickBuildings, blocksOf, judge, readBuildings, emptyEdits, checkEdits, tileGround, settle } = await import("../src/index.ts");

const CROP = path.join(path.dirname(fileURLToPath(import.meta.url)), "../pointcloud/crop.py");
export const ORDER = 12, LIVE = "https://r2.equaltiles.org/GIS/hpx/jtrial/world/", DEM = "https://r2.equaltiles.org/GIS/hpx/jtrial-parts/dem/";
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
			catch (e) { if (!/この場所の点群が見つからない|選んだ建物のまわりに点が無い/.test(e.message)) throw e; r = { built: {}, skipped: Object.fromEntries(ids.map(id => [id, "点群が無い"])), attribution: "" }; }   // ほかの失敗は止める＝続きから動かせる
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

async function main() {
	const cmd = process.argv[2], opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
	const area = JSON.parse(fs.readFileSync(opt("area", path.join(path.dirname(fileURLToPath(import.meta.url)), "../areas/yamanote.json")), "utf8")), cells = areaCells(area, ORDER);
	if (cmd === "list") { console.log(`${area.name}：${cells.length} 升（${area.fromName}に近い順）`); cells.forEach((c, i) => console.log(`${i + 1}\t${c.npix}\t${c.lon.toFixed(4)},${c.lat.toFixed(4)}\t${(c.distance / 1000).toFixed(2)} km`)); return; }
	if (!["survey", "run", "prune"].includes(cmd)) throw new Error("list・survey・run・prune のどれかを付けてください");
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
	const par = +opt("parallel", 1);
	if (par > 1 && !opt("npix")) {   // 升ごとに別のプロセスへ渡す。点群の控えは共有（crop.py が同じ図郭を 1 度だけ取る）
		const queue = cells.slice(0, +opt("cells", 1)), args = process.argv.slice(3).filter(a => !/^--(parallel|cells)=/.test(a)), failed = [], stop = new AbortController(); for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => { queue.length = 0; stop.abort(); });
		await Promise.all(Array.from({ length: par }, async () => { for (let c; (c = queue.shift());) try { await run(process.execPath, [fileURLToPath(import.meta.url), "run", ...args, `--npix=${c.npix}`], { log: s => console.log(`[${c.npix}] ${s}`), signal: stop.signal }); } catch (e) { failed.push(c.npix); console.error(`升 ${c.npix}：${e.message}`); } }));
		if (failed.length) throw new Error(`${failed.length} 升が済んでいない（同じ命令で続きから）：${failed.join(", ")}`); return;
	}
	const only = opt("npix"), files = opt("points"), epsg = opt("epsg"), source = files ? { files: files.split(","), ...(epsg ? { epsg: +epsg } : {}), attribution: opt("attribution") } : { id: "tokyo" };
	const url = opt("dem", DEM), dem = url === "0" ? null : (await import("../../ortho-core/src/elevation/hpxdem.ts")).sharedHpxDem(url);
	for (const c of only ? cells.filter(c => c.npix === +only) : cells.slice(0, +opt("cells", 1))) {
		const cell = await readCell(store, c.npix, clip); if (!cell) { console.log(`升 ${c.npix}：建物が無い`); continue; }
		const ground = dem && await tileGround(cell.model.frame, (x, y) => dem.height(x, y), 512, 64); if (dem && !ground) throw new Error("標高が読めない");
		const r = await runCell({ cell, ground, whole: !clip, npix: c.npix, work: W, source, license: opt("license", files ? "unknown" : "CC-BY-4.0"), python: opt("python", "python3"), jobs: +opt("jobs", 0), maxBlocks: +opt("blocks", Infinity), log: s => console.log(s) }); console.log(JSON.stringify(r.report));
	}
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
