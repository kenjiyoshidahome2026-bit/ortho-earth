// t-mesh3d-bake：国ごとの全国 LoD2（3D BAG など）を MLT のメッシュの束に焼く道具（scripts/mesh3d-equaltiles.mjs）の検定（2026-12-09）。
// 守るもの：面（床・壁・屋根・穴あり）を三角形に割る・高さは棟の足元から・巻きは外向き・同じ棟の行は 1 棟・目録は covers
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
import { buildingMesh, groundOf, triangulatePolygon3d } from "../scripts/mesh3d-equaltiles.mjs";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const lon0 = 4.89, lat0 = 52.37, kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
const P = (x, y, z) => [lon0 + x / kx, lat0 + y / ky, z];
// 10×8 m・地面 NAP 0.5 m・軒 6.5 m の箱（床は下向き・屋根は上向き・壁は外向き）
const G = 0.5, H = 6.5, C = [[0, 0], [10, 0], [10, 8], [0, 8]];
const box = (ox = 0) => ({ type: "Feature", properties: { identificatie: "NL.1" }, geometry: { type: "MultiPolygon", coordinates: [
	[[P(ox, 0, G), P(ox, 8, G), P(ox + 10, 8, G), P(ox + 10, 0, G), P(ox, 0, G)]],
	[[P(ox, 0, H), P(ox + 10, 0, H), P(ox + 10, 8, H), P(ox, 8, H), P(ox, 0, H)]],
	...C.map((a, i) => { const b = C[(i + 1) % 4]; return [[P(ox + a[0], a[1], G), P(ox + b[0], b[1], G), P(ox + b[0], b[1], H), P(ox + a[0], a[1], H), P(ox + a[0], a[1], G)]]; })] } });

const m = buildingMesh([box()]);
ok(m.idx.length / 3 === 12, `箱 1 棟＝三角形 12（${m.idx.length / 3}）`);
ok(Math.min(...m.h) === 0 && Math.abs(Math.max(...m.h) - 6) < 1e-9, "高さは棟の足元（z の最小）から");
ok(Math.abs(Math.max(...buildingMesh([box()], 0).h) - 6.5) < 1e-9, "足元の高さを渡せばそこから");
{   // 地面の属性の欠け（swissBUILDINGS3D の GELAENDEPUNKT が null の棟が海抜のぶん宙に浮いた・2026-12-09）
	ok(groundOf(null) === null && groundOf(undefined) === null && groundOf("") === null && groundOf("abc") === null, "null・空・数でない地面の属性は無し扱い");
	ok(groundOf("512.3") === 512.3 && groundOf(0) === 0, "数と数の文字列はそのまま");
	const hi = { ...box(), geometry: { ...box().geometry, coordinates: box().geometry.coordinates.map(p => p.map(r => r.map(([x, y, z]) => [x, y, z + 540]))) } };
	ok(Math.abs(Math.max(...buildingMesh([hi], 0).h) - 6) < 1e-9, "地面 0 が棟の z（540 m）から遠すぎれば z の最小から");
	ok(Math.abs(Math.max(...buildingMesh([hi], 539).h) - 7.5) < 1e-9, "棟の z に近い地面の属性は使う");
	ok(Math.abs(Math.max(...buildingMesh([hi], 600).h) - 6) < 1e-9, "棟の上端より高い地面は使わない");
}
{   // 外向き：三角形の法線と、重心から三角形の中心への向きが同じ側
	let bad = 0; const v = i => [(m.lon[i] - lon0) * kx, (m.lat[i] - lat0) * ky, m.h[i]];
	for (let t = 0; t < m.idx.length; t += 3) {
		const [a, b, c] = [v(m.idx[t]), v(m.idx[t + 1]), v(m.idx[t + 2])], e1 = a.map((q, k) => b[k] - q), e2 = a.map((q, k) => c[k] - q);
		const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], ctr = [0, 1, 2].map(k => (a[k] + b[k] + c[k]) / 3 - [5, 4, 3][k]);
		if (n[0] * ctr[0] + n[1] * ctr[1] + n[2] * ctr[2] <= 0) bad++;
	}
	ok(bad === 0, `巻きは外向き（内向き ${bad}）`);
}
{   // 穴のある面（中庭のある屋根）
	const acc = { lon: [], lat: [], z: [], idx: [] };
	const n = triangulatePolygon3d([[P(0, 0, 5), P(10, 0, 5), P(10, 10, 5), P(0, 10, 5), P(0, 0, 5)], [P(3, 3, 5), P(3, 7, 5), P(7, 7, 5), P(7, 3, 5), P(3, 3, 5)]], acc, { lon: lon0, lat: lat0 });
	ok(n === 8, `穴のある四角＝三角形 8（${n}）`);
}
{   // 道具を通す：2 行（同じ棟の部分）＋離れた別の棟
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mesh3d-")), inF = path.join(dir, "in.geojsonl");
	const a = box(), b = box(), c = { ...box(40), properties: { identificatie: "NL.2" } };
	a.geometry.coordinates = a.geometry.coordinates.slice(0, 3); b.geometry.coordinates = b.geometry.coordinates.slice(3);
	fs.writeFileSync(inF, [a, b, c].map(f => JSON.stringify(f)).join("\n") + "\n");
	const script = fileURLToPath(new URL("../scripts/mesh3d-equaltiles.mjs", import.meta.url));
	execFileSync(process.execPath, [script, `--in=${inF}`, `--out=${dir}/out`, "--flush=1"], { stdio: "pipe" });
	const idx = JSON.parse(fs.readFileSync(path.join(dir, "out/index.json"), "utf8"));
	ok(idx.format === "mlt" && idx.covers?.join() === "buildings" && !idx.replaces && idx.layers.join() === "buildings3d" && idx.minOrder === 12 && idx.buildings === 2, "目録：MLT・covers＝buildings（replaces なし）・Norder 12・2 棟");
	const fs3 = idx.tiles.flatMap(rel => decodeMLT(new Uint8Array(fs.readFileSync(path.join(dir, "out", rel)))).buildings3d.features);
	ok(fs3.length === 2 && fs3.every(f => f.geom.mesh.tris.length === 36) && Math.max(...fs3[0].geom.mesh.z) === 600, "同じ棟の 2 行は 1 つのメッシュ（12 三角形）・高さ 6 m＝600 cm・欠片はまとめ直す");
	fs.rmSync(dir, { recursive: true, force: true });
}
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
