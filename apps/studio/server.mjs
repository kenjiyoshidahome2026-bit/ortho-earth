#!/usr/bin/env node
// OrthoEarth Studioの手元のサーバー：頁（vite）と、束の読み書き・点群の処理の口を 1 つの番地（http://127.0.0.1:5290）で出す。
//   node server.mjs [--read=<束の根>] [--write=<差し替えを置く根>] [--parts=<小分けの写しの根>|0] [--key-file=<鍵の .env>] [--work=<作業場所>] [--python=<python3>] [--surfels=<円盤の束>]… [--blender=<Blender の本体か .app>] [--port=5290]
//   根はフォルダでも https でもよい。省けば R2（読む＝r2.equaltiles.org・書く＝api.ortho-earth.com）。鍵＝環境変数 API_KEY か --key-file（既定 .env.local）の API_KEY／VITE_API_KEY。無ければ「上げる」だけが止まる
process.env.HPX_AUTHALIC ??= "1";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), { ROOT } = await import("@ortho-earth/bldgedit/node/setup");
const { openDir, openStore, r2Put } = await import("@ortho-earth/bldgedit/node/store"), { buildPatch, uploadPatch, sha256 } = await import("@ortho-earth/bldgedit/node/publish"), { lidarLod2, listSources } = await import("@ortho-earth/bldgedit/node/lidar"), { surfelSets, openSurfels, readCellSurfels, surfelView, surfelLod2 } = await import("@ortho-earth/bldgedit/node/surfels"), { tileFrame } = await import("@ortho-earth/bldgedit");
const { handOver } = await import("@ortho-earth/bldgedit");
const { openOutside, findBlender } = await import("@ortho-earth/bldgedit/node/outside");
const { readLod3, sha16, MAX_GLB } = await import("@ortho-earth/bldgedit/node/lod3"), { checkEdits, hasEdits, editCount, readGlb, LOD3 } = await import("@ortho-earth/bldgedit"), { compareCell } = await import("@ortho-earth/bldgedit/cellops"), { readHistory, readVersion } = await import("@ortho-earth/bldgedit/node/history"), { openCell, exportMlt, exportTileset } = await import("@ortho-earth/bldgedit/node/export"), { modelOf } = await import("@ortho-earth/bldgedit/node/cell");

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const API = "https://api.ortho-earth.com", V3 = "GIS/hpx/jtrial/world", V3_PARTS = "GIS/hpx/jtrial-parts";
// 前の名前（lod2-studio）の作業場所に編集や点群の準備が残っていれば、そのまま使う
const NEW_WORK = path.join(ROOT, "bake-out/studio"), OLD_WORK = [path.join(ROOT, "bake-out/lod2-studio")].find(d => fs.existsSync(d));
const PORT = +opt("port", 5290), WORK = path.resolve(opt("work", OLD_WORK && !fs.existsSync(NEW_WORK) ? OLD_WORK : NEW_WORK)), VENV = path.join(WORK, "venv/bin/python3"), PYTHON = opt("python", fs.existsSync(VENV) ? VENV : "python3");
const EDITS = path.join(WORK, "edits"), JOBS = path.join(WORK, "jobs"), GLBS = path.join(WORK, "glb"); for (const d of [EDITS, JOBS, GLBS]) fs.mkdirSync(d, { recursive: true });

function apiKey() {
	if (process.env.API_KEY) return process.env.API_KEY;
	const f = opt("key-file", path.join(HERE, ".env.local")).replace(/^~(?=\/)/, process.env.HOME ?? "~"); if (!fs.existsSync(f)) return null;
	return /^(?:VITE_)?API_KEY=(.*)$/m.exec(fs.readFileSync(f, "utf8"))?.[1].trim().replace(/^["']|["']$/g, "") || null;
}
const KEY = apiKey(), read = opt("read", null), write = opt("write", read), parts = opt("parts", read ? "0" : null);
const r2 = root => openDir(`${API}/bucket/${root}/`, KEY ? r2Put({ api: API, root, apiKey: KEY }) : null);
const store = openStore({ read: openDir(read ?? `https://r2.equaltiles.org/${V3}/`), write: write ? openDir(write) : r2(V3), parts: parts === "0" ? null : parts ? openDir(parts) : r2(V3_PARTS) });
const canUpload = store.write.writable && (!store.parts || store.parts.writable);

// ── 仕事（時間のかかる処理）：1 つずつ。進みは頁が聞きに来る ──
const jobs = new Map(); let busy = null;
function startJob(kind, fn) {
	if (busy) throw Object.assign(new Error("ほかの処理が動いています。終わるまで待ってください"), { status: 409 });
	const j = { id: randomUUID(), kind, state: "running", log: [], result: null, error: null, abort: new AbortController() }; jobs.set(j.id, j); busy = j;
	const log = s => { j.log.push(String(s)); if (j.log.length > 400) j.log.splice(0, 100); };
	fn(log, j).then(r => { j.result = r; j.state = "done"; }, e => { j.error = j.abort.signal.aborted ? "中止しました" : e.message; j.state = "failed"; }).finally(() => { busy = null; });
	return { id: j.id };
}

const editFile = n => path.join(EDITS, `${n}.json`), num = s => { const n = Number(s); if (!Number.isInteger(n) || n < 0) throw Object.assign(new Error("番号が違う"), { status: 400 }); return n; };
const loadEdits = () => fs.readdirSync(EDITS).filter(f => /^\d+\.json$/.test(f)).map(f => checkEdits(JSON.parse(fs.readFileSync(path.join(EDITS, f), "utf8")))).filter(hasEdits);
const editsOf = n => { const f = editFile(n), e = fs.existsSync(f) ? checkEdits(JSON.parse(fs.readFileSync(f, "utf8"))) : null; return e && hasEdits(e) ? e : null; };
const orderNow = async () => { if (!store.patchIndex) await store.refresh(); return store.patchIndex.minOrder; };
const tile = async n => { const t = await store.tile(store.patchIndex?.minOrder ?? 12, n); return { ...t, sha: sha256(t.bytes) }; };
/** 編集が指す GLB：手元に無ければ、公開した物を目録から取って置く */
async function loadGlb(sha) {
	if (!/^[0-9a-f]{16}$/.test(sha)) throw Object.assign(new Error("GLB の名前が違う"), { status: 400 }); const f = path.join(GLBS, `${sha}.glb`); if (fs.existsSync(f)) return new Uint8Array(fs.readFileSync(f));
	const it = (await readLod3(store)).items.find(i => i.file.endsWith(`/${sha}.glb`)); if (!it) throw Object.assign(new Error("GLB が見つからない。もう一度読み込んでください"), { status: 404 });
	const b = await store.write.bytes(`${LOD3}/${it.file}`); if (sha16(b) !== sha) throw new Error("GLB の中身が目録と違う"); fs.writeFileSync(f, b); return b;
}
/** 手で動かして升の外へ出た建物を、行き先の升の記録へ渡した後の形（handover.ts）。手元の記録は変えない */
const settle = edits => handOver(edits, async (n, e) => { const t = await tile(n); return { sha: t.sha, model: e?.restore && t.sha === e.sha ? (await openCell(store, e.order, n, e)).model : modelOf(t.bytes, await orderNow(), n) }; });
const settledOf = async n => { const e = (await settle(loadEdits())).edits.find(e => e.npix === n); return e && hasEdits(e) ? e : null; };
const outside = openOutside(path.join(WORK, "outside")), blender = () => findBlender(opt("blender", null));   // 外の道具との受け渡し
const attributionOf = edits => [...new Set(edits.flatMap(e => Object.values(e.items)).map(i => i.source).filter(Boolean))].join(" · ");
const surfels = await surfelSets(process.argv.filter(a => a.startsWith("--surfels=")).map(a => a.slice(10))), surfelList = Object.entries(surfels).map(([id, { name, bbox, attribution, license }]) => ({ id, name, bbox, attribution, license }));
let built = null, sources = null;   // 組み立てた束（上げる前）・点群の出どころ

const routes = {
	"GET /api/state": async () => {
		if (!store.patchIndex) await store.refresh();
		sources ??= await listSources(PYTHON).catch(e => ({ error: e.message })); const j = store.patchIndex;
		if (!j) throw new Error("差し替えの束の目録が見つからない");
		return { order: j.minOrder, made: j.made, cover: j.cover.cells, edits: loadEdits().map(e => ({ npix: e.npix, count: editCount(e), ...(e.restore ? { restore: e.restore.v } : {}) })), canUpload, target: store.write.dir, sources: Array.isArray(sources) ? sources : [], surfels: surfelList, sourcesError: Array.isArray(sources) ? null : sources.error, job: busy && { id: busy.id, kind: busy.kind }, blender: !!blender() };
	},
	"POST /api/refresh": async () => { await store.refresh(); return { made: store.patchIndex.made }; },
	"GET /api/tile": async q => { const order = await orderNow(); if (q.has("v")) { const { row, bytes } = await readVersion(store, order, num(q.get("n")), num(q.get("v"))); return { raw: bytes ?? new Uint8Array(), headers: { "X-Sha": row.sha } }; } const t = await tile(num(q.get("n"))); return { raw: t.bytes ?? new Uint8Array(), headers: { "X-Sha": t.sha, "X-From": t.from } }; },
	"GET /api/edits": async q => { const f = editFile(num(q.get("n"))); return fs.existsSync(f) ? checkEdits(JSON.parse(fs.readFileSync(f, "utf8"))) : null; },
	"PUT /api/edits": async (q, body) => {
		const n = num(q.get("n")), e = checkEdits(body); if (e.npix !== n) throw Object.assign(new Error("番号が違う"), { status: 400 });
		if (hasEdits(e)) { fs.writeFileSync(editFile(n) + ".tmp", JSON.stringify(e)); fs.renameSync(editFile(n) + ".tmp", editFile(n)); } else fs.rmSync(editFile(n), { force: true });
		built = null; return { ok: true };
	},
	"GET /api/lod3": async q => { const n = num(q.get("n")); return (await readLod3(store)).items.filter(i => i.npix === n); },
	"GET /api/glb": async q => ({ raw: await loadGlb(q.get("sha") ?? ""), headers: { "Content-Type": "model/gltf-binary" } }),
	"PUT /api/glb": async (_q, body) => { if (body.length > MAX_GLB) throw Object.assign(new Error("GLB は 100 MB までです"), { status: 413 }); readGlb(body); const sha = sha16(body); fs.writeFileSync(path.join(GLBS, `${sha}.glb`), body); return { sha, bytes: body.length }; },
	/** ほかの升から、この升へ移ってくる物（まだ公開していない） */
	"GET /api/incoming": async q => { const n = num(q.get("n")); await orderNow(); return (await settle(loadEdits())).handed.filter(h => h.to === n); },
	/** 外の道具へ：頁が先に PUT /api/glb で置いた物を渡す。Blender があれば開く。無ければファイルの場所だけを返す */
	"POST /api/outside": async (_q, body) => {
		const { npix, main, ids, sha, lod3 } = body, around = body.around ? await loadGlb(String(body.around)) : null;
		for (const s of outside.list(i => i.npix === num(npix) && i.main === String(main))) outside.close(s.id);   // 同じ建物は、新しく渡した方だけを見る
		const r = outside.create({ glb: await loadGlb(String(body.glb)), around, info: { npix: num(npix), main: String(main), ids: ids.map(String), sha: String(sha), lod3: !!lod3 } }), b = blender();
		if (b) try { await outside.launch(r.id, b); } catch (e) { outside.close(r.id); throw e; } return { ...r, launched: !!b };
	},
	"GET /api/outside": async q => { const n = num(q.get("n")); return outside.list(i => i.npix === n); },
	"GET /api/outside/glb": async q => ({ raw: outside.bytes(q.get("id") ?? ""), headers: { "Content-Type": "model/gltf-binary" } }),
	"POST /api/outside/seen": async (_q, body) => { outside.seen(String(body.id), body.saved); return { ok: true }; },
	"POST /api/outside/close": async (_q, body) => { outside.close(String(body.id)); return { ok: true }; },
	"GET /api/history": async q => (await readHistory(store, await orderNow(), num(q.get("n")))).versions,
	/** 版 v と、いまの画面（編集を当てた後）を比べる */
	"POST /api/diff": async (_q, body) => startJob("diff", async log => {
		const n = num(body.npix), order = await orderNow(), old = modelOf((await readVersion(store, order, n, num(body.v))).bytes, order, n), now = await openCell(store, order, n, editsOf(n)); log("棟ごとの重なりを比べています");
		return compareCell(old, now);
	}),
	/** 升を書き出す（編集を当てた後の形）。出来た物は作業場所の export/ にも残す */
	"POST /api/export": async (_q, body) => startJob("export", async (log, j) => {
		const n = num(body.npix), edits = await settledOf(n), levels = [...new Set((body.levels ?? []).map(Number))].sort(); if (!levels.length || levels.some(l => l !== 1 && l !== 2)) throw new Error("LoD が違う");
		const a = { store, npix: n, edits, log }, r = body.format === "3dtiles" ? await exportTileset({ ...a, levels, attribution: edits ? attributionOf([edits]) : "" }) : await exportMlt({ ...a, level: levels.at(-1), dir: path.join(JOBS, "export") });
		const dir = path.join(WORK, "export"), file = path.join(dir, r.name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, r.bytes); j.file = file; return { name: r.name, bytes: r.bytes.length, buildings: r.buildings, structures: r.structures, trees: r.trees, notes: r.notes, file, url: `/api/file?job=${j.id}` };
	}),
	"GET /api/file": async q => { const f = jobs.get(q.get("job"))?.file; if (!f) throw Object.assign(new Error("そのファイルは無い"), { status: 404 }); return { raw: fs.readFileSync(f), headers: {} }; },
	"POST /api/lidar": async (_q, body) => startJob("lidar", async (log, j) => {
		const n = num(body.npix), t = await tile(n); if (!t.bytes) throw new Error("このタイルには建物が無い"); if (t.sha !== body.sha) throw new Error("タイルが置き場で変わった。開き直してください");
		const m = (await openCell(store, await orderNow(), n, editsOf(n))).model, dir = path.join(JOBS, "lidar");
		const s = body.source ?? {}, source = Array.isArray(s.files) ? { files: s.files.map(String), epsg: s.epsg ? num(s.epsg) : undefined, attribution: s.attribution ? String(s.attribution) : undefined, license: s.license ? String(s.license) : undefined } : { id: String(s.id) };
		if (Object.hasOwn(surfels, source.id ?? "")) {   // 円盤の束：python は要らない
			const { base, attribution, license } = surfels[source.id], set = await openSurfels(base);
			try { const { built, skipped, near } = await surfelLod2({ buildings: m.buildings, ids: (body.ids ?? []).map(String), frame: m.frame, set, log, signal: j.abort.signal }); fs.mkdirSync(dir, { recursive: true }); j.file = path.join(dir, "surfels.bin"); fs.writeFileSync(j.file, surfelView(near)); return { built, skipped, points: `/api/file?job=${j.id}`, colored: true, attribution, license, count: near.n }; } finally { await set.close(); }
		}
		const r = await lidarLod2({ buildings: m.buildings, ids: (body.ids ?? []).map(String), frame: m.frame, source, dir, cache: path.join(WORK, "pointcloud"), python: PYTHON, log, signal: j.abort.signal });
		return { ...r, points: `/api/points?job=${j.id}` };
	}),
	/** 円盤の束を画面に重ねる：near があれば、その点の周りだけを一番細かい段で。無ければ升の全体を粗い段で */
	"POST /api/surfels": async (_q, body) => startJob("surfels", async (log, j) => {
		if (!Object.hasOwn(surfels, String(body.id))) throw new Error("その円盤の束は無い");
		const frame = tileFrame(await orderNow(), num(body.npix)), near = Array.isArray(body.near) && body.near.length === 2 ? body.near.map(Number) : null; if (near && !near.every(Number.isFinite)) throw new Error("場所が違う");
		const set = await openSurfels(surfels[body.id].base);
		try {
			const R = 200, r = await readCellSurfels(set, frame, { order: near ? set.index.maxOrder : set.index.maxOrder - 1, boxes: near && [[near[0] - R, near[1] - R, near[0] + R, near[1] + R]], max: 1_000_000, log, signal: j.abort.signal });
			const dir = path.join(JOBS, "surfels"); fs.mkdirSync(dir, { recursive: true }); j.file = path.join(dir, "view.bin"); fs.writeFileSync(j.file, surfelView(r));
			return { count: r.n, total: r.total, order: r.order, points: `/api/file?job=${j.id}` };
		} finally { await set.close(); }
	}),
	"GET /api/points": async () => ({ raw: fs.readFileSync(path.join(JOBS, "lidar/points.bin")), headers: {} }),
	"GET /api/job": async q => { const j = jobs.get(q.get("id")); if (!j) throw Object.assign(new Error("その処理は無い"), { status: 404 }); return { id: j.id, kind: j.kind, state: j.state, log: j.log.slice(-12), result: j.state === "done" ? j.result : null, error: j.error }; },
	"POST /api/cancel": async (_q, body) => { jobs.get(body.id)?.abort.abort(); return { ok: true }; },
	"POST /api/build": async () => startJob("build", async log => { const edits = loadEdits(); built = null; const { edits: ready, handed } = await settle(edits); if (handed.length) log(`升の外へ動かした ${handed.length} 個を、行き先の升へ移す`); const b = await buildPatch({ store, edits: ready, work: WORK, log, attribution: attributionOf(edits), loadGlb }); built = { ...b, edits: edits.map(e => [e.npix, sha256(JSON.stringify(e))]) }; return { handed: handed.map(({ mesh, ...h }) => h), ask: b.ask, tiles: b.tiles, faces: b.faces, lod3: b.lod3?.files.length ?? 0, lod3Bytes: b.lod3?.files.reduce((s, f) => s + fs.statSync(f.file).size, 0) ?? 0, target: store.write.dir, canUpload, bytes: b.index.faces.filter(f => b.faces.includes(f.face)).reduce((s, f) => s + f.bytes, 0) }; }),
	"POST /api/upload": async (_q, body) => startJob("upload", async log => {
		if (!built) throw new Error("先に組み立ててください");
		for (const e of loadEdits()) if (built.edits.find(([n]) => n === e.npix)?.[1] !== sha256(JSON.stringify(e))) throw new Error("組み立てた後に編集が変わった。もう一度組み立ててください");
		const r = await uploadPatch({ store, built, work: WORK, licenseOk: body?.licenseOk === true, log });
		const done = path.join(WORK, "published", r.made.replace(/\W/g, "")); fs.mkdirSync(done, { recursive: true });   // 上げた編集の記録は消さずに取り置く
		for (const [n] of built.edits) if (fs.existsSync(editFile(n))) fs.renameSync(editFile(n), path.join(done, `${n}.json`));
		built = null; return r;
	}),
};

const LOCAL = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
async function api(req, res, url) {
	const send = (code, body, headers = {}) => { res.writeHead(code, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": "text/plain; charset=utf-8", ...headers }); res.end(body); };
	try {
		// 鍵で書ける口がある＝ほかの頁（別のオリジン・名前の付け替え）からの頼みは受けない
		if (!LOCAL.has(req.headers.host ?? "")) return send(403, "forbidden");
		if (req.method !== "GET" && (!req.headers.origin || !LOCAL.has(new URL(req.headers.origin).host) || req.headers["x-studio"] !== "1")) return send(403, "forbidden");
		const h = routes[`${req.method} ${url.pathname}`]; if (!h) return send(404, "not found");
		let body = null;
		if (req.method !== "GET") { const a = []; let n = 0; for await (const c of req) { n += c.length; if (n > 256e6) return send(413, "too large"); a.push(c); } const b = Buffer.concat(a); body = url.pathname === "/api/glb" ? new Uint8Array(b) : a.length ? JSON.parse(b.toString("utf8")) : {}; }
		const r = await h(url.searchParams, body);
		if (r?.raw) send(200, r.raw, { "Content-Type": "application/octet-stream", ...r.headers }); else send(200, JSON.stringify(r), { "Content-Type": "application/json; charset=utf-8" });
	} catch (e) { res.writeHead(e.status ?? 500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify({ error: e.message })); }
}

const { relay, RELAY_AT } = await import("@ortho-earth/bldgedit/node/relay");
const { createServer } = await import("vite"), server = http.createServer();
const vite = await createServer({ configFile: path.join(HERE, "vite.config.js"), server: { middlewareMode: true, ws: { server } }, appType: "spa" });
server.on("request", (req, res) => { const url = new URL(req.url, "http://localhost"); if (url.pathname.startsWith("/api/")) api(req, res, url); else if (url.pathname.startsWith(RELAY_AT)) relay(req, res, url); else vite.middlewares(req, res); });
server.listen(PORT, "127.0.0.1", () => console.log(`OrthoEarth Studio：http://127.0.0.1:${PORT}/\n  読む：${store.read.dir}\n  書く：${store.write.dir}（${canUpload ? "上げられる" : "鍵が無い＝上げられない"}）\n  作業：${WORK}\n  Python：${PYTHON}`));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { busy?.abort.abort(); vite.close().finally(() => process.exit(0)); });
