// 遠い建物用の軽い束を作る：直しの束（buildings-patch）の立体を、高さごとに積んだ箱（最大 3 段）にする。都心の 1 枚は約 1.5 MB → 約 0.2 MB。
//   HPX_AUTHALIC=1 node v3/tools/make-far-buildings.mjs --out=<置き場> [--mlt=<cargo install mlt の mlt>] [--src=<直しの束の URL>] [--jobs=4] [--around=経度,緯度,半径 m＝試し]
// 読む側（src/data.ts の far）は、目から BUILDINGS.near m より遠いタイルだけをこの束から読む。ここに無いタイルは、元の束のまま。
// ★直しの束を上げ直したら、この束も作り直す（目録の from.made が、元にした直しの束の版）。
// 箱の層は MVT で書き、最後に mlt convert で MLT にする（JS の書き出しは素朴で、1.5 倍大きい）。
// 入る層：buildings＝箱（足形・height・min_height・tall＝棟全体の高さ・ground・source）・buildings3d＝KEEP m 以上の棟の元の形・bridges3d＝そのまま。木は入れない（木は元のタイルから読む）。
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { cellOf, nestToLonLat } from "equaltiles";
import { zxyToTileId } from "equaltiles/reader";
import { hpxLatMode } from "../../packages/ortho-core/src/healpix.ts";
import { encodeHpxVt } from "../../packages/ortho-core/src/healpixvt.ts";
import { createFaceWriter, openPm } from "../../packages/ortho-core/scripts/lib/pm-face-writer.mjs";
import { encodeMltMeshLayer } from "../../packages/tile-formats/src/mlt-mesh.ts";
import { decode, openOnce } from "../src/data.ts";

export const EXT = 4096,
	ORDER = 12;
/** 段 12 のタイルの 1 辺（m）・この高さ（m）以上の棟は元の形のまま（東京タワーなどの姿を残す）・段を分ける高さの違い（m・平均）・捨てる小ささ（m²）・これだけ（バイト）軽くならないタイルは入れない */
const SIDE = (6371000 * Math.sqrt(Math.PI / 3)) / 2 ** ORDER,
	KEEP = 200,
	STEP = 3,
	SMALL = 8,
	WORTH = 20000,
	LAYERS = ["buildings", "buildings3d", "bridges3d"];
const area = (r) => {
	let s = 0;
	for (let i = 0; i < r.length; i++) {
		const [x, y] = r[i],
			[X, Y] = r[(i + 1) % r.length];
		s += x * Y - X * y;
	}
	return s / 2;
};

/** 立体を真上から見た高さの格子（1 升 s m・建物の無い所は 0） */
export function heightGrid({ xy, z, tris }) {
	let x0 = Infinity,
		y0 = Infinity,
		x1 = -Infinity,
		y1 = -Infinity;
	for (let i = 0; i < z.length; i++) {
		x0 = Math.min(x0, xy[2 * i]);
		x1 = Math.max(x1, xy[2 * i]);
		y0 = Math.min(y0, xy[2 * i + 1]);
		y1 = Math.max(y1, xy[2 * i + 1]);
	}
	const s = Math.min(4, Math.max(0.8, (Math.max(x1 - x0, y1 - y0) * SIDE) / 80)),
		w = Math.ceil(((x1 - x0) * SIDE) / s) + 1,
		h = Math.ceil(((y1 - y0) * SIDE) / s) + 1,
		top = new Float32Array(w * h);
	const px = (i) => ((xy[2 * i] - x0) * SIDE) / s,
		py = (i) => ((xy[2 * i + 1] - y0) * SIDE) / s;
	for (let t = 0; t < tris.length; t += 3) {
		const a = tris[t],
			b = tris[t + 1],
			c = tris[t + 2],
			ax = px(a),
			ay = py(a),
			bx = px(b),
			by = py(b),
			cx = px(c),
			cy = py(c),
			det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
		if (Math.abs(det) < 1e-6) continue; // 壁
		for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), ye = Math.min(h - 0.5, Math.max(ay, by, cy)); y + 0.5 <= ye; y++)
			for (
				let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), xe = Math.min(w - 0.5, Math.max(ax, bx, cx));
				x + 0.5 <= xe;
				x++
			) {
				const u = ((by - cy) * (x + 0.5 - cx) + (cx - bx) * (y + 0.5 - cy)) / det,
					v = ((cy - ay) * (x + 0.5 - cx) + (ax - cx) * (y + 0.5 - cy)) / det;
				if (u > -1e-6 && v > -1e-6 && u + v < 1 + 1e-6) {
					const q = u * z[a] + v * z[b] + (1 - u - v) * z[c];
					if (q > top[y * w + x]) top[y * w + x] = q;
				}
			}
	}
	return { x0, y0, s, w, h, top };
}
/** 低い順に並べた高さを、違いが大きい所で最大 3 つに分ける。返り＝境の並び（0 と n を含む） */
export function splitHeights(hs) {
	const n = hs.length,
		sum = new Float64Array(n + 1),
		sq = new Float64Array(n + 1),
		least = Math.max(4, n * 0.03),
		step = Math.max(1, n >> 7);
	let cuts = [0, n];
	for (let i = 0; i < n; i++) {
		sum[i + 1] = sum[i] + hs[i];
		sq[i + 1] = sq[i] + hs[i] ** 2;
	}
	const off = (i, j) => sq[j] - sq[i] - (sum[j] - sum[i]) ** 2 / (j - i); // 平均からの外れ
	while (cuts.length < 4) {
		let gain = 0,
			at = 0;
		for (let c = 1; c < cuts.length; c++) {
			const i = cuts[c - 1],
				j = cuts[c],
				all = off(i, j);
			for (let q = i + step; q < j; q += step)
				if (q - i > least && j - q > least) {
					const g = all - off(i, q) - off(q, j);
					if (g > gain) {
						gain = g;
						at = q;
					}
				}
		}
		if (Math.sqrt(gain / n) < STEP) break;
		cuts = [...cuts, at].sort((a, b) => a - b);
	}
	return { cuts, mean: (i, j) => (sum[j] - sum[i]) / (j - i) };
}
/** 塗った升の縁を輪にする。外は反時計回り・穴は時計回り。角だけで触れる升は別の輪 */
export function outline(on, w, h) {
	const next = new Map(),
		W = w + 1,
		at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && on[y * w + x],
		add = (x, y, X, Y) => {
			const k = y * W + x,
				l = next.get(k);
			if (l) l.push([X, Y]);
			else next.set(k, [[X, Y]]);
		};
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++)
			if (at(x, y)) {
				if (!at(x, y - 1)) add(x, y, x + 1, y);
				if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
				if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
				if (!at(x - 1, y)) add(x, y + 1, x, y);
			}
	const rings = [];
	for (const [k, l] of next)
		while (l.length) {
			const x = k % W,
				y = (k - x) / W,
				ring = [[x, y]];
			let p = ring[0],
				c = l.pop();
			while (c[0] !== x || c[1] !== y) {
				ring.push(c);
				const m = next.get(c[1] * W + c[0]),
					left = (n) => (c[0] - p[0]) * (n[1] - c[1]) - (c[1] - p[1]) * (n[0] - c[0]),
					i = m.length > 1 && left(m[1]) > left(m[0]) ? 1 : 0;
				p = c;
				c = m.splice(i, 1)[0];
			}
			rings.push(ring);
		}
	return rings;
}
/** 折れ線の間引き（Douglas–Peucker）。閉じた輪 */
export function simplify(ring, tol) {
	const n = ring.length;
	if (n < 4) return ring;
	let far = 0,
		best = -1;
	for (let i = 1; i < n; i++) {
		const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
		if (d > best) {
			best = d;
			far = i;
		}
	}
	const run = (i, j) => {
		const [ax, ay] = ring[i],
			[bx, by] = ring[j % n],
			dx = bx - ax,
			dy = by - ay,
			L = Math.hypot(dx, dy) || 1;
		let max = tol,
			at = -1;
		for (let q = i + 1; q < j; q++) {
			const d = Math.abs((ring[q][0] - ax) * dy - (ring[q][1] - ay) * dx) / L;
			if (d > max) {
				max = d;
				at = q;
			}
		}
		return at < 0 ? [ring[i]] : [...run(i, at), ...run(at, j)];
	};
	return [...run(0, far), ...run(far, n)];
}
const inside = ([x, y], r) => {
	let c = false;
	for (let i = 0, j = r.length - 1; i < r.length; j = i++)
		if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
	return c;
};
const clean = (v) => {
	const o = {};
	for (const [k, x] of Object.entries(v)) if (x != null) o[k] = x;
	return o;
};
/** 1 棟 → 積んだ箱。{ rings（タイルの刻み・外の輪が先）, props } の並び */
export function toBoxes(mesh) {
	const { x0, y0, s, w, h, top } = heightGrid(mesh),
		hs = top.filter((z) => z > 0.5).sort(),
		cell = s * s;
	if (hs.length * cell < SMALL) return [];
	const { cuts, mean } = splitHeights(hs),
		tall = Math.round(hs.at(-1)),
		source = mesh.props().source,
		out = [];
	let under = 0;
	for (let c = 1; c < cuts.length; c++) {
		const height = Math.max(1, Math.round(mean(cuts[c - 1], cuts[c]))),
			from = c > 1 ? hs[cuts[c - 1]] : 0.5;
		if (height <= under) continue;
		const rings = outline(
				top.map((z) => +(z >= from)),
				w,
				h,
			)
				.filter((r) => Math.abs(area(r)) * cell >= SMALL)
				.map((r) => simplify(r, 0.9 / s + 0.35))
				.filter((r) => r.length > 2 && Math.abs(area(r)) * cell >= SMALL),
			holes = rings.filter((r) => area(r) < 0 && -area(r) * cell > 60);
		const grid = (r) => r.map(([x, y]) => [Math.round((x0 + (x * s) / SIDE) * EXT), Math.round((y0 + (y * s) / SIDE) * EXT)]);
		for (const r of rings)
			if (area(r) > 0)
				out.push({
					rings: [r, ...holes.filter((q) => inside(q[0], r))].map(grid),
					props: clean({
						height,
						min_height: under || null,
						tall: tall - height >= 2 ? tall : null,
						ground: mesh.ground == null ? null : Math.round(mesh.ground),
						source,
					}),
				});
		under = height;
	}
	return out;
}
/** MLT のタイル → 層の名前とバイト列（長さ・版・名前…の並び。中身は開かない） */
export function sections(buf) {
	const out = [];
	let o = 0;
	const varint = () => {
		let n = 0,
			s = 0,
			x;
		do {
			x = buf[o++];
			n += (x & 127) * 2 ** s;
			s += 7;
		} while (x & 128);
		return n;
	};
	while (o < buf.length) {
		const from = o,
			len = varint(),
			body = o;
		varint();
		const n = varint();
		out.push([new TextDecoder().decode(buf.subarray(o, o + n)), buf.subarray(from, body + len)]);
		o = body + len;
	}
	return out;
}
/** 元のタイル → 軽いタイル（MLT）。[箱の層（MVT）, 他の層（MLT）]。軽くならなければ null */
export function lighten(bytes) {
	const tile = decode(bytes),
		meshes = tile.get("buildings3d")?.meshes ?? [],
		high = (m) => m.z.reduce((a, z) => Math.max(a, z), 0) >= KEEP,
		keep = meshes.filter(high);
	if (!meshes.length) return null;
	const flat = (tile.get("buildings")?.features ?? [])
		.filter((f) => f.type === 2)
		.map((f) => ({
			f,
			props: clean({
				height: +f.props.height || null,
				min_height: +f.props.min_height || null,
				ground: typeof f.props.ground === "number" ? f.props.ground : null,
				source: f.props.source,
			}),
		}));
	const features = [
		...flat.map(({ f, props }) => ({
			type: "polygon",
			parts: f.parts.map((p) => {
				const r = [];
				for (let i = 0; i < p.length; i += 2) r.push([Math.round(p[i] * EXT), Math.round(p[i + 1] * EXT)]);
				return open(r);
			}),
			props,
		})),
		...meshes
			.filter((m) => !high(m))
			.flatMap(toBoxes)
			.map((b) => ({ type: "polygon", parts: b.rings, props: b.props })),
	];
	const boxes = encodeHpxVt([{ name: "buildings", extent: EXT, features }]),
		parts = [];
	if (keep.length)
		parts.push(
			encodeMltMeshLayer(
				"buildings3d",
				2 * EXT,
				keep.map((m) => ({
					xy: Int32Array.from(m.xy, (v) => Math.round(v * 2 * EXT)),
					z: Int32Array.from(m.z, (v) => Math.round(v * 100)),
					tris: m.tris,
				})),
				keep.map((m) => m.ground ?? 0),
				keep.every((m) => m.props().source) ? { source: keep.map((m) => m.props().source) } : {},
			),
		);
	for (const [name, b] of sections(bytes)) if (name === "bridges3d") parts.push(b);
	const rest = Buffer.concat(parts);
	return !features.length || gzipSync(bytes).length - gzipSync(boxes).length - gzipSync(rest).length < WORTH ? null : [boxes, rest];
}
const open = (r) => (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? r.slice(0, -1) : r);

const opt = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3),
	SRC = opt("src") ?? "https://r2.equaltiles.org/GIS/hpx/jtrial-parts/buildings-patch/";
if (!isMainThread && workerData?.far) {
	const src = await openOnce(workerData.src, (u, o) => fetch(u, o));
	const read = async (n) => {
		for (let i = 0; ; i++)
			try {
				return await src.tile(ORDER, n);
			} catch (e) {
				if (i > 4) throw e;
				await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
			}
	};
	parentPort.on("message", async (n) => {
		try {
			const b = await read(n),
				out = b && lighten(b);
			parentPort.postMessage({ n, was: b?.length ?? 0, out });
		} catch (e) {
			parentPort.postMessage({ n, error: `${n}: ${e.stack}` });
		}
	});
	parentPort.postMessage({ ready: true });
} else if (isMainThread && process.argv[1] === fileURLToPath(import.meta.url)) {
	const OUT = opt("out"),
		MLT = opt("mlt") ?? "mlt";
	if (!OUT) {
		console.error("--out= が要ります");
		process.exit(2);
	}
	if (hpxLatMode() !== "authalic") {
		console.error("HPX_AUTHALIC=1 が要ります");
		process.exit(2);
	}
	const src = await openOnce(SRC, (u, o) => fetch(u, o)),
		{ cover, made, attribution, sources } = src.catalog,
		[lon, lat, reach] = (opt("around") ?? "").split(",").map(Number),
		t0 = Date.now();
	const near = (n) => {
			if (!reach) return true;
			const [x, y] = nestToLonLat(ORDER, n);
			return Math.hypot((x - lon) * 111320 * Math.cos((lat * Math.PI) / 180), (y - lat) * 111320) < reach;
		},
		todo = cover.cells.filter(near),
		got = new Map();
	let done = 0,
		next = 0;
	await Promise.all(
		Array.from(
			{ length: +(opt("jobs") ?? availableParallelism()) },
			() =>
				new Promise((ok, ng) => {
					const w = new Worker(fileURLToPath(import.meta.url), { workerData: { far: true, src: SRC } }),
						give = () => {
							if (next < todo.length) w.postMessage(todo[next++]);
							else if (!--busy) {
								void w.terminate();
								ok();
							}
						};
					let busy = 4;
					w.on("error", ng);
					w.on("message", (m) => {
						if (m.error) {
							ng(new Error(m.error));
							return;
						}
						if (m.ready) {
							for (let i = 0; i < 4; i++) give();
							return;
						}
						if (m.out) got.set(m.n, m.out);
						if (++done % 1000 === 0) console.error(`${done}/${todo.length}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
						give();
					});
				}),
		),
	);
	mkdirSync(OUT, { recursive: true });
	const faces = [],
		by = Map.groupBy(got.keys(), (n) => cellOf(ORDER, n).face);
	for (const [face, list] of [...by].sort((a, b) => a[0] - b[0])) {
		const file = `face${face}.pmtiles`,
			tmp = [1, 2].map((i) => `${OUT}/face${face}.tmp${i}.pmtiles`),
			sorted = list
				.map((n) => ({ n, ...cellOf(ORDER, n) }))
				.sort((a, b) => zxyToTileId(ORDER, a.ix, a.iy) - zxyToTileId(ORDER, b.ix, b.iy)),
			writer = (f, layers, format = "mlt") =>
				createFaceWriter(f, { face, idx: { format, layers, extent: EXT }, name: "EqualTiles far buildings", attribution });
		const raw = writer(tmp[0], ["buildings"], "mvt");
		for (const { n, ix, iy } of sorted) await raw.add(ORDER, ix, iy, Buffer.from(got.get(n)[0]));
		await raw.finish();
		execFileSync(MLT, ["convert", ...tmp, "--profile", "web", "--sort", "auto", "--tile-compression", "gzip", "--verify"], {
			stdio: ["ignore", "ignore", "inherit"],
		});
		const packed = openPm(tmp[1]),
			w = writer(`${OUT}/${file}`, LAYERS);
		for (const { n, ix, iy } of sorted) await w.add(ORDER, ix, iy, Buffer.concat([packed.getTile(ORDER, ix, iy), got.get(n)[1]]));
		packed.close();
		for (const f of tmp) rmSync(f);
		const r = await w.finish();
		faces.push({ face, file, tiles: r.tiles, bytes: r.bytes });
	}
	const index = {
		made: new Date().toISOString(),
		lat: "authalic",
		ellipsoid: "WGS84",
		attribution,
		layers: LAYERS,
		format: "mlt",
		minOrder: ORDER,
		maxOrder: ORDER,
		extent: EXT,
		from: { bundle: "buildings-patch", made },
		sources,
		faces,
		tiles: faces.reduce((s, f) => s + f.tiles, 0),
		bytes: faces.reduce((s, f) => s + f.bytes, 0),
	};
	writeFileSync(`${OUT}/index.json`, JSON.stringify(index) + "\n");
	console.error(
		`済み：${todo.length} 枚のうち ${index.tiles} 枚・${(index.bytes / 1e6).toFixed(1)} MB・${((Date.now() - t0) / 1000).toFixed(0)} 秒`,
	);
	process.exit(0);
}
