// タイルを書き直しても、形と属性が変わらないこと。知らない層はバイト列のまま
import assert from "node:assert/strict"; import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts"), { encodeMltMeshLayer } = await import("../src/mlt-mesh.ts"), { tidyTile, encodeFlatLayer, flatOf, dropStraight } = await import("../src/mlt-tidy.ts");
let s = 5; const R = n => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % n, join = (...a) => new Uint8Array(Buffer.concat(a));
const turn = r => { let b = 0; for (let i = 2; i < r.length; i += 2) if (r[i] < r[b] || (r[i] === r[b] && r[i + 1] < r[b + 1])) b = i; return [...r.slice(b), ...r.slice(0, b)].join(); }, look = fs => fs.map(f => f.rings.map(turn).join("|") + JSON.stringify(Object.entries(f.props).sort())).sort();
const box = (x, y, w, h) => [x, y, x + w, y, x + w, y + h, x, y + h], back = r => { const o = []; for (let i = r.length - 2; i >= 0; i -= 2) o.push(r[i], r[i + 1]); return o; };
{	// 一直線の上の点だけが外れる。折り返しの先と、わずかに曲がった点は残る
	assert.deepEqual(dropStraight([0, 0, 5, 0, 9, 0, 9, 9, 0, 9]), [0, 0, 9, 0, 9, 9, 0, 9]); assert.equal(dropStraight([0, 0, 500, 1, 900, 0, 900, 900, 0, 900]).length, 10); assert.equal(dropStraight([0, 0, 9, 0, 5, 0, 5, 9, 0, 9]).length, 10);
}
for (let k = 0; k < 60; k++) {	// 足形：穴・複数の面・高さの有る無し・float に収まらない高さ・枠の外
	const fs = Array.from({ length: 1 + R(300) }, () => { const x = R(4200) - 60, y = R(4200) - 60, w = 20 + R(60), h = 20 + R(60), rings = [box(x, y, w, h)], props = { ground: R(4000) / 2 }; if (!R(6)) rings.push(back(box(x + 4, y + 4, 5, 6))); if (!R(6)) rings.push(box(x + 200, y, 9, 9)); if (k % 3 && !R(3)) props.height = k % 2 ? R(90) / 2 : R(900) / 10; if (k % 5 === 0 && !R(9)) props.min_height = 3; return { rings, props }; });
	const src = encodeFlatLayer("buildings", 4096, fs); assert.deepEqual(look(flatOf(decodeMLT(src).buildings)), look(fs), "書いたとおりに読める");
	const st = { layers: 0, dropped: 0, same: 0, points: 0 }, out = tidyTile(join(src), { stats: st }), got = flatOf(decodeMLT(out).buildings), one = [...new Set(look(fs))]; assert.deepEqual(look(got), one); assert.equal(st.same, fs.length - one.length); assert.ok(Buffer.from(tidyTile(out)).equals(Buffer.from(out)), "2 度目は変わらない");
}
{	// 立体の層・外す棟・知らない層
	const cube = (x, y, h) => ({ xy: Int32Array.from([0, 1, 2, 3].flatMap(i => { const p = box(x, y, 40, 30).slice(2 * i, 2 * i + 2); return [...p, ...p]; })), z: Int32Array.from({ length: 8 }, (_, i) => i & 1 ? h : 0), tris: Uint32Array.from([0, 1, 2, 3].flatMap(i => { const a = 2 * i, b = 2 * ((i + 1) % 4); return [a, b, b + 1, a, b + 1, a + 1]; }).concat([1, 3, 5, 1, 5, 7, 0, 4, 2, 0, 6, 4])) });
	const ms = [cube(0, 0, 900), cube(100, 0, 500), cube(0, 0, 900)], solid = encodeMltMeshLayer("buildings3d", 16384, ms, [10, 20, 10], { source: ["a", "b", "a"] }), flat = encodeFlatLayer("buildings", 4096, [{ rings: [box(0, 0, 9, 9)], props: { ground: 1 } }, { rings: [box(50, 0, 9, 9)], props: { ground: 2 } }]), odd = encodeFlatLayer("roads", 4096, [{ rings: [box(0, 0, 9, 9)], props: { ground: 1 } }]);
	const st = { layers: 0, dropped: 0, same: 0, points: 0 }, out = tidyTile(join(flat, solid, odd), { drop: new Set(["buildings|0", "buildings3d|1"]), stats: st }), T = decodeMLT(out);
	assert.deepEqual(st, { layers: 2, dropped: 2, same: 1, points: 0 }); assert.equal(T.buildings.features.length, 1); assert.equal(T.buildings.features[0].props.ground, 2); assert.equal(T.buildings3d.features.length, 1); assert.deepEqual({ ...T.buildings3d.features[0].props }, { ground: 10, source: "a" }); assert.ok(Buffer.from(out).includes(Buffer.from(odd)));
	assert.throws(() => tidyTile(odd, { drop: new Set(["roads|0"]) }), /cannot drop/); assert.equal(tidyTile(odd), odd, "触らない時は同じバイト列");
	assert.deepEqual(Object.keys(decodeMLT(tidyTile(flat, { drop: new Set(["buildings|0", "buildings|1"]) }))), []);
	const noGround = encodeMltMeshLayer("bridges3d", 16384, ms); assert.equal(decodeMLT(tidyTile(noGround)).bridges3d.features.length, 2);
}
console.log("✓ mlt-tidy：形と属性は同じまま、書き直せる");
