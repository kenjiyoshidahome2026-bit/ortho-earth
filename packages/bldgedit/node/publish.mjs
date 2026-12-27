// 編集の記録（TileEdits の列）→ 差し替えの束（buildings-patch）を作り、置き場へ上げる。
//   buildPatch  ：手元に束を作るだけ（置き場は読むだけ）。触るタイルだけを組み直す（patch-meshes.mjs）＝ほかのタイルはバイト列のまま
//   uploadPatch ：控えを取り、面の束 → 目録の順に上げる。作り始めてから置き場が変わっていたら上げずに止める
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { CORE_SCRIPTS } from "./setup.mjs";
import { PATCH } from "./store.mjs";
import { openPMTiles } from "../../ortho-core/scripts/lib/pm-read.mjs";
import { cellOf, hpxLatMismatch } from "../../ortho-core/src/healpix.ts";
import { buildLod3, uploadLod3 } from "./lod3.mjs";
import { cellName, cellPlan, editSource, modelOf, treePlan, structPlan, writeStructs, writePlans, writeTrees, wanted, lessSame, checkCounts, counts } from "./cell.mjs";
import { keepVersions, recordVersions, readVersion } from "./history.mjs";
import { checkEdits, hasEdits } from "../src/edits.ts";
import { FLAT_LAYER } from "../src/tile.ts";
import { sourceUses, stopMixed } from "../src/license.ts";

export const sha256 = b => createHash("sha256").update(b ?? new Uint8Array()).digest("hex");
const MAX_FILE = 512e6;   // Cloudflare が拠点に置く 1 ファイルの上限

export function run(cmd, args, { log = () => {}, env = {}, signal } = {}) {
	return new Promise((ok, ng) => {
		const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env }, signal }); let tail = "";
		for (const s of [p.stdout, p.stderr]) { s.setEncoding("utf8"); let rest = ""; s.on("data", d => { tail = (tail + d).slice(-4000); const l = (rest + d).split("\n"); rest = l.pop(); l.filter(Boolean).forEach(log); }); }
		p.on("error", e => ng(new Error(e.code === "ENOENT" ? `${cmd} が見つからない` : e.message)));
		p.on("close", c => c === 0 ? ok(tail) : ng(new Error(`${path.basename(args.find(a => /\.(mjs|py)$/.test(a)) ?? cmd)} が失敗した（${c}）\n${tail.trim()}`)));
	});
}

const link = (from, to) => { fs.rmSync(to, { force: true }); try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } };

/** @returns {{ dir, baseMade, faces: number[], tiles: object[], index: object }} */
export async function buildPatch({ store, edits, work, log = () => {}, attribution = "", loadGlb = null, mlt = path.join(os.homedir(), ".cargo/bin/mlt") }) {
	edits = edits.map(checkEdits).filter(hasEdits);
	if (!edits.length) throw new Error("編集がありません");
	for (const e of edits) stopMixed(cellName(e.order, e.npix), sourceUses(e));
	const idx = await store.refresh(); if (!idx) throw new Error("差し替えの束の目録が読めない");
	const bad = hpxLatMismatch(idx.lat, idx.ellipsoid); if (bad) throw new Error(bad);
	if (edits.some(e => Object.keys(e.items).some(id => id.startsWith(FLAT_LAYER + "|"))) && !fs.existsSync(mlt)) throw new Error(`LoD0 の建物を外すには mlt が要ります（cargo install mlt --locked）。見た所：${mlt}`);
	const order = idx.minOrder, dir = path.join(work, "build"), cache = path.join(work, "cache", idx.made.replace(/\W/g, ""));
	fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.join(dir, "live"), { recursive: true });
	const byFace = new Map(), tiles = [], bases = new Map();
	for (const e of edits) {
		if (e.order !== order) throw new Error(`段が違う（編集 ${e.order}・束 ${order}）`);
		const c = cellOf(order, e.npix), name = cellName(order, e.npix), cur = await store.tile(order, e.npix);
		if (sha256(cur.bytes) !== e.sha) throw new Error(`タイル ${name} は編集を始めた後に置き場で変わった。開き直して編集し直してください`);
		fs.writeFileSync(path.join(dir, "live", name + ".mlt"), cur.bytes ?? new Uint8Array());
		let base = cur.bytes;
		if (e.restore) {   // 前の版に戻す：その版のバイト列を「今の升」とみなして、その上に編集を当てる
			const old = await readVersion(store, order, e.npix, e.restore.v); if (old.row.sha !== e.restore.sha) throw new Error(`タイル ${name} の戻す版の中身が、編集を始めた時と違う`);
			base = old.bytes; bases.set(e.npix, { bytes: base, lod3: old.row.lod3 ?? [] }); fs.mkdirSync(path.join(dir, `put-${c.face}`), { recursive: true }); fs.writeFileSync(path.join(dir, `put-${c.face}`, name + ".mlt"), base ?? new Uint8Array());
		}
		const model = modelOf(base, order, e.npix), was = new Map(model.buildings.map(b => [b.id, b.props.source])), plan = cellPlan(order, e.npix, Object.entries(e.items).map(([id, it]) => [id, it.mesh, editSource(it, was.get(id) ?? it.was)])); plan.trees = Object.keys(e.trees ?? {}).length ? treePlan(model, e) : null;
		plan.structs = structPlan(base, order, e.npix, e);
		if (!byFace.has(c.face)) byFace.set(c.face, []);
		byFace.get(c.face).push(plan);
		tiles.push({ npix: e.npix, face: c.face, name, dropped: plan.drops.length, added: plan.adds.length, before: counts(cur.bytes), want: wanted(counts(base), plan), from: cur.from, sources: [...new Set(Object.values(e.items).map(i => i.source).filter(Boolean))], uses: sourceUses(e), ...(plan.trees ? { trees: [plan.trees.before, plan.trees.after] } : {}), ...(plan.structs ? { structs: plan.structs.map(s => s.layer) } : {}), ...(e.restore ? { restored: e.restore.v } : {}) });
	}
	let prevIndex = idx, last = null;
	for (const [face, list] of byFace) {
		const add = path.join(dir, `add-${face}`), prev = path.join(dir, `prev-${face}`), out = path.join(dir, `out-${face}`);
		fs.mkdirSync(prev, { recursive: true });
		const pf = idx.faces.find(f => f.face === face);
		if (pf) { log(`今の差し替えの束（面 ${face}・${(pf.bytes / 1e6).toFixed(0)} MB）を用意する`); link(await store.write.copyTo(`${PATCH}/${pf.file}`, path.join(cache, pf.file), pf.bytes), path.join(prev, pf.file)); }
		fs.writeFileSync(path.join(prev, "index.json"), JSON.stringify(prevIndex));
		const plan = writePlans(add, idx, list), put = path.join(dir, `put-${face}`), swaps = [await writeTrees(path.join(dir, `trees-${face}`), idx, face, list, mlt), ...writeStructs(path.join(dir, `structs-${face}`), list)].filter(Boolean);
		log(`面 ${face}：${list.length} タイルを組み直す`);
		const extra = attribution && !(prevIndex.attribution ?? "").includes(attribution) ? [`--attribution=${attribution}`] : [];
		await run(process.execPath, [path.join(CORE_SCRIPTS, "patch-meshes.mjs"), `--live=${path.join(dir, "live")}`, `--prev=${prev}`, `--face=${face}`, `--out=${out}`, `--mlt=${mlt}`, `--add=${plan}`, ...(fs.existsSync(put) ? [`--put=${put}`] : []), ...swaps.map(s => `--swap=${s}`), ...extra], { log, env: { HPX_AUTHALIC: idx.lat === "authalic" ? "1" : "0" } });
		prevIndex = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8")); last = out;
	}
	// 出来た束を開いて数を突き合わせる：外した分だけ減り、足した分だけ増え、ほかの層は変わらない
	for (const t of tiles) {
		const c = cellOf(order, t.npix), pm = await openPMTiles(path.join(dir, `out-${t.face}`, `face${t.face}.pmtiles`)), got = counts((await pm.get(order, c.ix, c.iy))?.data); pm.close();
		t.want = lessSame(path.join(dir, `out-${t.face}`), t.name, t.want); checkCounts(t.name, t.want, got); t.after = got;
	}
	const index = JSON.parse(fs.readFileSync(path.join(last, "index.json"), "utf8")), built = { ask: tiles.some(t => t.uses.some(u => u.verdict === "ask")), dir, baseMade: idx.made, faces: [...byFace.keys()], tiles, index, lod3: await buildLod3({ store, edits, bases, dir, load: loadGlb ?? (() => { throw new Error("GLB の読み口が無い"); }) }) };
	if (Number.isFinite(index.trees?.count) && !edits.some(e => e.restore)) index.trees = { ...index.trees, count: index.trees.count + tiles.reduce((s, t) => s + (t.trees ? t.trees[1] - t.trees[0] : 0), 0) };   // 目録の木の数（前の版に戻す時は数えない）
	if (built.lod3?.files.length) log(`LoD3 の GLB ${built.lod3.files.length} 個を用意した`);
	fs.writeFileSync(path.join(dir, "built.json"), JSON.stringify(built));
	log("手元での組み立てと数の突き合わせが済んだ");
	return built;
}

/** 小分けの写しの目録に、作り直した面だけを差し込む */
export function mergeParts(live, fresh, faces, made) {
	const has = new Set(faces), files = [...live.parts.files.filter(f => !has.has(f.face)), ...fresh.parts.files], fs_ = [...live.faces.filter(f => !has.has(f.face)), ...fresh.faces].sort((a, b) => a.face - b.face), all = [...fs_, ...files];
	return { ...fresh, made, faces: fs_, parts: { ...live.parts, files }, tiles: all.reduce((s, f) => s + f.tiles, 0), bytes: all.reduce((s, f) => s + f.bytes, 0) };
}

/** licenseOk＝built.ask の時に、混ぜてよいと人が確かめた */
export async function uploadPatch({ store, built, work, licenseOk = false, log = () => {} }) {
	if (built.ask && !licenseOk) throw new Error("CC BY の形を ODbL の升に混ぜてよいか、確かめてから公開してください");
	const { write, parts } = store;
	if (!write.writable || (parts && !parts.writable)) throw new Error("置き場に書く鍵がありません");
	const now = await write.json(`${PATCH}/index.json`);
	if (now?.made !== built.baseMade) throw new Error("組み立てた後に置き場の束が変わった。もう一度組み立ててください");
	let livePart = null;
	if (parts) {   // 小分けの写しを先に手元で作る＝上げ始めてから失敗しない
		livePart = await parts.json(`${PATCH}/index.json`);
		if (!livePart?.parts) throw new Error("小分けの写し（parts）の目録が読めない");
		if (livePart.made !== now.made) throw new Error(`小分けの写しが古い（${livePart.made}・本体 ${now.made}）。先に split-healpix-parts.mjs で写しを作り直してください`);
	}
	const made = new Date().toISOString(), index = { ...built.index, made }, up = path.join(built.dir, "up"), pin = path.join(built.dir, "parts-in"), pout = path.join(built.dir, "parts-out");
	for (const d of [up, pin, pout]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
	for (const f of built.faces) link(path.join(built.dir, `out-${f}`, `face${f}.pmtiles`), path.join(pin, `face${f}.pmtiles`));
	fs.writeFileSync(path.join(up, "index.json"), JSON.stringify(index) + "\n");
	let partIndex = null, partFiles = [];
	if (parts) {
		fs.copyFileSync(path.join(up, "index.json"), path.join(pin, "index.json"));
		await run(process.execPath, [path.join(CORE_SCRIPTS, "split-healpix-parts.mjs"), `--in=${pin}`, `--out=${pout}`, `--order=${livePart.parts.order}`, ...built.faces.map(String)], { log, env: { HPX_AUTHALIC: index.lat === "authalic" ? "1" : "0" } });
		const fresh = JSON.parse(fs.readFileSync(path.join(pout, "index.json"), "utf8")); partFiles = fresh.parts.files.map(f => f.file);
		const big = fresh.parts.files.find(f => f.bytes >= MAX_FILE); if (big) throw new Error(`${big.file} が 512 MB を超える。写し全体をもっと細かく分け直してください`);
		partIndex = mergeParts(livePart, fresh, built.faces, made); fs.writeFileSync(path.join(up, "parts-index.json"), JSON.stringify(partIndex));
	}
	// 控え＝上げる前の面と目録
	const backup = path.join(work, "backup", now.made.replace(/\W/g, "")); fs.mkdirSync(backup, { recursive: true });
	fs.writeFileSync(path.join(backup, "index.json"), JSON.stringify(now)); if (livePart) fs.writeFileSync(path.join(backup, "parts-index.json"), JSON.stringify(livePart));
	for (const f of built.faces) { const was = now.faces.find(x => x.face === f); if (was) link(path.join(built.dir, `prev-${f}`, was.file), path.join(backup, was.file)); }
	log(`控え：${backup}`);
	const again = await write.json(`${PATCH}/index.json`); if (again?.made !== built.baseMade) throw new Error("上げる直前に置き場の束が変わった。もう一度組み立ててください");
	// 履歴：前と後のタイルを先に置く。行は、束を読み戻して確かめた後に足す
	const hist = path.join(built.dir, "history"); fs.rmSync(hist, { recursive: true, force: true });
	const cells = []; for (const t of built.tiles) { const cur = await store.tile(index.minOrder, t.npix), f = path.join(built.dir, `out-${t.face}`, `${t.name}.mlt`), after = fs.readFileSync(f); cells.push({ npix: t.npix, name: t.name, before: cur.bytes, after: after.length ? after : null, from: { name: cur.from, made: cur.from === PATCH ? now.made : (await store.baseIndex())?.made }, sources: t.sources, licenses: t.uses.map(({ source, license, count, verdict }) => ({ source, license, count, ...(verdict === "ask" ? { confirmed: true } : {}) })), restored: t.restored, edits: { dropped: t.dropped, added: t.added, ...(t.trees ? { trees: t.trees } : {}) } }); }
	const plans = await keepVersions({ store, order: index.minOrder, cells, dir: hist, log });
	if (built.lod3) await uploadLod3({ store, lod3: built.lod3, dir: built.dir, backup, log });
	for (const f of built.faces) { log(`面 ${f} を上げる`); await write.put(`${PATCH}/face${f}.pmtiles`, path.join(pin, `face${f}.pmtiles`)); }
	await write.put(`${PATCH}/index.json`, path.join(up, "index.json"));
	if (parts) {
		for (const f of partFiles) { log(`写し ${f} を上げる`); await parts.put(`${PATCH}/${f}`, path.join(pout, f)); }
		await parts.put(`${PATCH}/index.json`, path.join(up, "parts-index.json"));
	}
	// 読み戻し：目録と、触ったタイルの中身
	const back = await store.refresh(); if (back?.made !== made) throw new Error("上げたのに目録が新しくならない。控えから戻せます");
	for (const t of built.tiles) {
		const got = counts((await store.tile(index.minOrder, t.npix)).bytes);
		if (JSON.stringify(got) !== JSON.stringify(t.after)) throw new Error(`読み戻しが違う：タイル ${t.name}。控え：${backup}`);
	}
	log("置き場から読み戻して一致した");
	let historyError = null; try { await recordVersions({ store, plans, made, dir: hist }); log("升の履歴に版を足した"); } catch (e) { historyError = e.message; }   // 束はもう新しい＝公開は済んだ。抜けた行は次の公開が埋める
	return { made, backup, historyError };
}
