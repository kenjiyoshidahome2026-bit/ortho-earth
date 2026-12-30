// 海岸の束を作る：基図の束の陸は段 8 まで（間引きの許し約 50 m）しか無く、寄ると海岸線と防波堤が折れ線になる。海岸の在るタイルの陸（層 earth）だけを段 9 と 12 で持つ。
//   HPX_AUTHALIC=1 node v3/tools/make-coast.mjs --land=<land_polygons.shp> --out=<置き場> [--tmp=<作業場>] [--jobs=4] [--box=西,南,東,北] [--keep-tmp] [--again＝切り終えた作業場から]
// 元＝osmdata.openstreetmap.de の land-polygons-split-4326（隣と少し重なる升に切ってある＝タイルごとに溶かしてから使う）。
// 段 9（1 刻み 3.1 m）は段 9〜11 の絵、段 12（0.39 m）はそれより寄った絵に使う。読む側（src/data.ts の coast）は、番地に在る一番細かい段を取り、無ければ基図の陸。
// 祖先の線との食い違いが境に出ないよう、海岸の無いタイルも、祖先の線が掛かり得る所には置く：全部陸＝四角、全部海＝点 1 つ（kind＝sea。面が無い＝海に塗られる）。
import {
	appendFileSync,
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { encodeTile } from "@maplibre/mlt";
import { cellOf, hpxNeighborsWrap, nestOf } from "equaltiles";
import { zxyToTileId } from "equaltiles/reader";
import polygonClipping from "polygon-clipping";
import { hpxLatMode } from "../../packages/ortho-core/src/healpix.ts";
import { hpxSliceFace, hpxSplitFaces } from "../../packages/ortho-core/src/healpixvt.ts";
import { createFaceWriter } from "../../packages/ortho-core/scripts/lib/pm-face-writer.mjs";

/** 粗い段と細かい段・タイルの刻み・段 COARSE の 1 枚を段 FINE の刻みで測った 1 辺 */
export const COARSE = 9,
	FINE = 12,
	EXT = 4096,
	STEP = 2 ** (FINE - COARSE),
	SPAN = EXT * STEP;
/** 間引きの許し（その段の刻み）と、祖先の線からこれだけ（段 FINE の刻み）の所にはタイルを置く */
const TOL = 0.7,
	NEAR = 2 * STEP,
	BUCKET = COARSE - 3;

const border = (a, b, s) => (a[0] === b[0] && (a[0] <= 0 || a[0] >= s)) || (a[1] === b[1] && (a[1] <= 0 || a[1] >= s));
/** 輪の列に、タイルの縁に沿わない辺（＝海岸）が在るか */
const hasShore = (rings, s) => rings.some((r) => r.some((a, i) => !border(a, r[(i + 1) % r.length], s)));
const area = (r) => {
	let a = 0;
	for (let i = 0; i < r.length; i++) {
		const u = r[i],
			v = r[(i + 1) % r.length];
		a += u[0] * v[1] - v[0] * u[1];
	}
	return a / 2;
};
/** 輪の間引き（Douglas–Peucker）。縁の点は動かさない＝隣のタイルとつながる */
export function thin(r, tol, s) {
	const n = r.length,
		pins = [];
	for (let i = 0; i < n; i++) if (r[i][0] <= 0 || r[i][1] <= 0 || r[i][0] >= s || r[i][1] >= s) pins.push(i);
	if (pins.length < 2) {
		const a = pins[0] ?? 0;
		let far = a,
			d = -1;
		r.forEach((p, i) => {
			const e = Math.hypot(p[0] - r[a][0], p[1] - r[a][1]);
			if (e > d) {
				d = e;
				far = i;
			}
		});
		if (far === a) return r;
		pins.splice(0, 9, Math.min(a, far), Math.max(a, far));
	}
	const keep = new Uint8Array(n),
		at = (i) => r[i % n];
	pins.forEach((a, k) => {
		const end = k + 1 < pins.length ? pins[k + 1] : pins[0] + n,
			stack = [[a, end]];
		keep[a] = 1;
		while (stack.length) {
			const [i, j] = stack.pop();
			if (j - i < 2) continue;
			const p = at(i),
				q = at(j),
				dx = q[0] - p[0],
				dy = q[1] - p[1],
				L = dx * dx + dy * dy;
			let m = -1,
				md = tol * tol;
			for (let k = i + 1; k < j; k++) {
				const o = at(k),
					t = L ? Math.max(0, Math.min(1, ((o[0] - p[0]) * dx + (o[1] - p[1]) * dy) / L)) : 0,
					d = (o[0] - p[0] - t * dx) ** 2 + (o[1] - p[1] - t * dy) ** 2;
				if (d > md) {
					md = d;
					m = k;
				}
			}
			if (m >= 0) {
				keep[m % n] = 1;
				stack.push([i, m], [m, j]);
			}
		}
	});
	return r.filter((_, i) => keep[i]);
}
/** 軸に平行な線で切る（隣どうしは同じ辺から同じ点を作る） */
function cut(rings, axis, v, sign) {
	return rings.flatMap((r) => {
		const out = [];
		r.forEach((a, i) => {
			const b = r[(i + 1) % r.length],
				ia = (a[axis] - v) * sign >= 0,
				ib = (b[axis] - v) * sign >= 0;
			if (ia) out.push(a);
			if (ia !== ib) {
				const [p, q] = a[axis] < b[axis] ? [a, b] : [b, a],
					o = Math.round(p[1 - axis] + ((q[1 - axis] - p[1 - axis]) * (v - p[axis])) / (q[axis] - p[axis]));
				out.push(axis ? [o, v] : [v, o]);
			}
		});
		return out.length > 2 ? [out] : [];
	});
}
const tidy = (rings) =>
	rings
		.map((r) =>
			r.filter((p, i) => {
				const q = r[(i + r.length - 1) % r.length];
				return p[0] !== q[0] || p[1] !== q[1];
			}),
		)
		.filter((r) => r.length > 2 && area(r));
const FULL = [
	[
		[0, 0],
		[EXT, 0],
		[EXT, EXT],
		[0, EXT],
	],
];
const pack = (kind, rings) =>
	Buffer.from(
		encodeTile([
			{
				name: "earth",
				extent: EXT,
				features: [
					{
						geometry:
							kind === "sea"
								? { type: "Point", coordinates: { x: 0, y: 0 } }
								: { type: "Polygon", coordinates: rings.map((r) => r.map(([x, y]) => ({ x, y }))) },
						properties: { kind },
					},
				],
			},
		]),
	);
const whole = (m) => m.flat().map((r) => r.slice(0, -1).map(([x, y]) => [Math.round(x), Math.round(y)]));
/** 重なる多角形（外周と穴）を溶かした輪の列（偶奇で塗る）。1 度に溶かせない形は 1 つずつ、それでも駄目なら座標を 2 刻みに丸めて。null＝溶かせない */
function union(polys) {
	const ways = [
		() => polygonClipping.union(...polys.map((p) => [p])),
		() => polys.reduce((m, p) => polygonClipping.union(m, [p]), []),
		() => polygonClipping.union(...polys.map((p) => [p.map((r) => r.map((q) => q.map((v) => Math.round(v / 2) * 2)))])),
	];
	for (const w of ways)
		try {
			return whole(w());
		} catch {
			/* 次のやり方で */
		}
	return null;
}
/** 箱が重ならない多角形は溶かさない（島の多い所で速い） */
function melt(polys) {
	const left = polys.map((p) => {
			let b = [Infinity, Infinity, -Infinity, -Infinity];
			for (const [x, y] of p[0]) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
			return { b, p };
		}),
		out = [];
	let failed = false;
	while (left.length) {
		const group = [left.pop()];
		for (let i = 0; i < group.length; i++)
			for (let j = left.length - 1; j >= 0; j--) {
				const a = group[i].b,
					c = left[j].b;
				if (a[0] <= c[2] && a[2] >= c[0] && a[1] <= c[3] && a[3] >= c[1]) group.push(...left.splice(j, 1));
			}
		const l = group.map((g) => g.p),
			u = l.length > 1 ? union(l) : l[0];
		if (!u) failed = true;
		out.push(...(u ?? l.flat()));
	}
	return { rings: tidy(out), failed };
}
/** 段 9 の 1 枚に入る多角形（外周と穴・段 12 の刻み）→ 段 9 の 1 枚と、段 12 の子。海岸が無ければ shore＝false（full＝全部陸か） */
export function tilesOf(polys) {
	const { rings, failed } = melt(polys);
	if (!hasShore(rings, SPAN)) return { shore: false, full: rings.some((r) => Math.abs(area(r)) > (SPAN * SPAN) / 2), failed };
	const coarse = tidy(
		rings.map((r) => thin(tidy([r.map(([x, y]) => [Math.round(x / STEP), Math.round(y / STEP)])])[0] ?? [], TOL, EXT)),
	).filter((r) => Math.abs(area(r)) >= 2);
	const fine = tidy(rings.map((r) => thin(r, TOL, SPAN))),
		near = new Uint8Array(STEP * STEP),
		kids = [],
		cell = (v) => Math.max(0, Math.min(STEP - 1, Math.floor(v / EXT)));
	for (const r of rings)
		r.forEach((a, i) => {
			const b = r[(i + 1) % r.length];
			if (border(a, b, SPAN)) return;
			for (let y = cell(Math.min(a[1], b[1]) - NEAR); y <= cell(Math.max(a[1], b[1]) + NEAR); y++)
				for (let x = cell(Math.min(a[0], b[0]) - NEAR); x <= cell(Math.max(a[0], b[0]) + NEAR); x++) near[y * STEP + x] = 1;
		});
	const split = (rs, x, y, n) => {
		// 四分木で切り分ける
		let any = 0;
		for (let j = y; j < y + n; j++) for (let i = x; i < x + n; i++) any |= near[j * STEP + i];
		if (!any) return;
		if (n === 1) {
			const q = tidy(rs.map((r) => r.map(([u, v]) => [u - x * EXT, v - y * EXT]))),
				land = q.reduce((s, r) => s + Math.abs(area(r)), 0) > (EXT * EXT) / 2;
			kids.push([x, y, hasShore(q, EXT) ? pack("earth", q) : land ? pack("earth", FULL) : pack("sea")]);
			return;
		}
		const h = n / 2,
			mx = (x + h) * EXT,
			my = (y + h) * EXT;
		for (const [i, sx] of [
			[0, -1],
			[1, 1],
		]) {
			const half = cut(rs, 0, mx, sx);
			for (const [j, sy] of [
				[0, -1],
				[1, 1],
			])
				split(cut(half, 1, my, sy), x + i * h, y + j * h, h);
		}
	};
	split(fine, 0, 0, STEP);
	return { shore: true, failed, coarse: coarse.length ? pack("earth", coarse) : pack("sea"), kids };
}

const opt = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
/** 仕事 1：陸の多角形 [from, to) を段 9 のタイルに切り、升（段 3）ごとの仮のファイルへ */
function slice({ land, tmp, box, id }, from, to) {
	const shx = openSync(land.replace(/shp$/, "shx"), "r"),
		shp = openSync(land, "r"),
		dir = Buffer.alloc((to - from) * 8);
	readSync(shx, dir, 0, dir.length, 100 + from * 8);
	closeSync(shx);
	const out = new Map(),
		at = (i) => dir.readInt32BE(i * 8) * 2,
		first = at(0),
		last = to - from - 1,
		bytes = Buffer.alloc(at(last) + 8 + dir.readInt32BE(last * 8 + 4) * 2 - first);
	readSync(shp, bytes, 0, bytes.length, first);
	closeSync(shp);
	for (let i = 0; i <= last; i++) {
		const p = at(i) - first + 8,
			parts = bytes.readInt32LE(p + 36),
			n = bytes.readInt32LE(p + 40),
			xy = p + 44 + 4 * parts,
			rings = [];
		for (let k = 0; k < parts; k++) {
			const r = [];
			for (let j = bytes.readInt32LE(p + 44 + 4 * k), e = k + 1 < parts ? bytes.readInt32LE(p + 48 + 4 * k) : n; j < e; j++)
				r.push([bytes.readDoubleLE(xy + 16 * j), bytes.readDoubleLE(xy + 16 * j + 8)]);
			rings.push(r);
		}
		if (box && !rings[0].some(([x, y]) => x > box[0] && x < box[2] && y > box[1] && y < box[3])) continue;
		for (const f of hpxSplitFaces({ type: "polygon", coords: rings }))
			for (const t of hpxSliceFace(f, COARSE, SPAN)) {
				const size = 2 + t.parts.length + 2 * t.parts.reduce((s, r) => s + r.length, 0),
					u = new Uint32Array(size);
				let q = 0;
				u[q++] = t.npix;
				u[q++] = t.parts.length;
				for (const r of t.parts) {
					u[q++] = r.length;
					for (const [x, y] of r) {
						u[q++] = x;
						u[q++] = y;
					}
				}
				const b = Math.floor(t.npix / 4 ** BUCKET);
				(out.get(b) ?? out.set(b, []).get(b)).push(Buffer.from(u.buffer));
			}
	}
	for (const [b, l] of out) appendFileSync(`${tmp}/cut/${b}-${id}`, Buffer.concat(l));
	return {};
}
/** 仕事 2：升 1 つを溶かして、タイルを書く。返り＝海岸の在る段 9 の番地と、全部陸の番地 */
function build({ tmp }, bucket, files) {
	const by = new Map(),
		shore = [],
		full = [],
		failed = [],
		chunks = [],
		list = [];
	let at = 0;
	for (const f of files) {
		const b = readFileSync(`${tmp}/cut/${f}`),
			u = new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
		for (let q = 0; q < u.length;) {
			const id = u[q++],
				rings = [];
			for (let n = u[q++]; n > 0; n--) {
				const r = [];
				for (let m = u[q++]; m > 0; m--) r.push([u[q++], u[q++]]);
				rings.push(r);
			}
			(by.get(id) ?? by.set(id, []).get(id)).push(rings);
		}
	}
	const put = (order, npix, bytes) => {
		list.push(order, npix, at, bytes.length);
		chunks.push(bytes);
		at += bytes.length;
	};
	for (const [npix, parts] of by) {
		const t = tilesOf(parts);
		if (t.failed) failed.push(npix);
		if (!t.shore) {
			if (t.full) full.push(npix);
			continue;
		}
		shore.push(npix);
		put(COARSE, npix, t.coarse);
		const c = cellOf(COARSE, npix);
		for (const [x, y, b] of t.kids) put(FINE, nestOf(FINE, c.face, c.ix * STEP + x, c.iy * STEP + y), b);
	}
	writeFileSync(`${tmp}/tiles/${bucket}`, Buffer.concat(chunks));
	return { bucket, shore, full, failed, list };
}
if (!isMainThread) parentPort.on("message", ([job, ...a]) => parentPort.postMessage((job === "slice" ? slice : build)(workerData, ...a)));
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const land = opt("land"),
		out = opt("out"),
		tmp = opt("tmp", out + "-tmp"),
		box = opt("box")?.split(",").map(Number),
		jobs = +opt("jobs", Math.max(1, availableParallelism())),
		t0 = Date.now(),
		say = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0)} 秒：${s}`);
	if (!land || !out) throw new Error("--land= --out= が要る");
	if (hpxLatMode() !== "authalic") throw new Error("HPX_AUTHALIC=1 を付ける（基図の束と同じ緯度の版）");
	const again = process.argv.includes("--again");
	if (existsSync(tmp) && !again) throw new Error(`${tmp} が在る（切った物を使い回すなら --again）`);
	for (const d of [out, tmp + "/cut", tmp + "/tiles"]) mkdirSync(d, { recursive: true });
	const shx = openSync(land.replace(/shp$/, "shx"), "r"),
		total = (fstatSync(shx).size - 100) / 8;
	closeSync(shx);
	const crew = Array.from(
		{ length: jobs },
		(_, id) =>
			new Worker(fileURLToPath(import.meta.url), {
				workerData: { land, tmp, box, id },
				resourceLimits: { maxOldGenerationSizeMb: 6000 },
			}),
	);
	const run = (work, done) =>
		Promise.all(
			crew.map(
				(w) =>
					new Promise((ok, no) => {
						const next = (m) => {
							if (m) done(m);
							const j = work.shift();
							if (j) w.postMessage(j);
							else {
								w.off("message", next);
								ok();
							}
						};
						w.on("message", next);
						w.once("error", no);
						next();
					}),
			),
		);
	if (!again)
		await run(
			Array.from({ length: Math.ceil(total / 1000) }, (_, i) => ["slice", i * 1000, Math.min(total, i * 1000 + 1000)]),
			() => {},
		);
	say(`${total} 個の陸を切った`);
	const files = Object.groupBy(readdirSync(tmp + "/cut"), (f) => f.split("-")[0]),
		done = [],
		shore = new Set(),
		full = new Set();
	let failed = 0;
	await run(
		Object.entries(files).map(([b, f]) => ["build", b, f]),
		(r) => {
			for (const i of r.shore) shore.add(i);
			for (const i of r.full) full.add(i);
			failed += r.failed.length;
			if (r.failed.length) console.warn("溶かせない段 9 のタイル：", r.failed.join(" "));
			done.push(r);
		},
	);
	for (const w of crew) await w.terminate();
	say(`海岸の在る段 ${COARSE} のタイル ${shore.size} 枚（溶かせない ${failed}）`);
	// 基図の線は 50 m ずれ得る＝隣のタイルにも掛かる。海岸のタイルの隣は、全部陸か全部海と書いておく
	const beside = new Set([...shore].flatMap((i) => hpxNeighborsWrap(COARSE, i)).filter((i) => i >= 0 && !shore.has(i))),
		LANDS = pack("earth", FULL),
		SEAS = pack("sea"),
		faces = [],
		attribution = "© OpenStreetMap contributors・ODbL";
	for (let face = 0; face < 12; face++) {
		const own = (o, i) => Math.floor(i / 4 ** o) === face,
			all = [];
		for (const r of done) {
			if (Math.floor(r.bucket / 4 ** (COARSE - BUCKET)) !== face) continue;
			for (let k = 0; k < r.list.length; k += 4) {
				const c = cellOf(r.list[k], r.list[k + 1]);
				all.push([zxyToTileId(r.list[k], c.ix, c.iy), r.list[k], c, r.bucket, r.list[k + 2], r.list[k + 3]]);
			}
		}
		for (const i of beside)
			if (own(COARSE, i)) {
				const c = cellOf(COARSE, i);
				all.push([zxyToTileId(COARSE, c.ix, c.iy), COARSE, c, full.has(i) ? LANDS : SEAS]);
			}
		if (!all.length) continue;
		all.sort((a, b) => a[0] - b[0]);
		const w = createFaceWriter(`${out}/face${face}.pmtiles`, {
				face,
				idx: { format: "mlt", layers: ["earth"], extent: EXT },
				name: "EqualTiles coast",
				attribution,
			}),
			held = new Map();
		for (const [, o, c, b, from, n] of all) {
			let u = b;
			if (typeof b === "string") {
				let fd = held.get(b);
				if (fd === undefined) held.set(b, (fd = openSync(`${tmp}/tiles/${b}`, "r")));
				u = Buffer.alloc(n);
				readSync(fd, u, 0, n, from);
			}
			await w.add(o, c.ix, c.iy, u);
		}
		for (const fd of held.values()) closeSync(fd);
		const r = await w.finish();
		faces.push({ face, file: `face${face}.pmtiles`, tiles: r.tiles, bytes: r.bytes });
		say(`面 ${face}：${r.tiles} 枚・${(r.bytes / 1e6).toFixed(1)} MB`);
	}
	const sum = (k) => faces.reduce((s, f) => s + f[k], 0);
	writeFileSync(
		`${out}/index.json`,
		JSON.stringify({
			made: new Date().toISOString(),
			lat: "authalic",
			ellipsoid: "WGS84",
			kind: "vector",
			attribution,
			layers: ["earth"],
			format: "mlt",
			extent: EXT,
			minOrder: COARSE,
			maxOrder: FINE,
			orderStep: FINE - COARSE,
			faces,
			tiles: sum("tiles"),
			bytes: sum("bytes"),
		}) + "\n",
	);
	if (!process.argv.includes("--keep-tmp")) rmSync(tmp, { recursive: true });
	say(`${sum("tiles")} 枚・${(sum("bytes") / 1e6).toFixed(1)} MB → ${out}`);
}
