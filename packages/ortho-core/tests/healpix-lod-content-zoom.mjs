// t-healpix-lod-content-zoom: 段飛ばしの束の「段の中身の z で割る」決め方（selectHpxLOD の contentMaxZoom）で、寄った画面の注視点が最も細かい段（N12）になるか。
// 2026-12-16 Kenji「建物が消えます」（エドモントン z18.9・60°／札幌 z20）：注視点のタイルが目の足元を跨ぐと基準の大きさが無限大になり、それ以上割らずに N8・N10 が残った。
// また寄りすぎた真上では粗いタイルの縁が全部地平線の向こう（大きさ 0）で割られず N6 が残った。建物は N12 にしか無い＝消える。
import { selectHpxLOD } from "../src/healpix-cover.ts";
import { lonLatToNest } from "../src/healpix.ts";
let bad = 0, all = 0; const ex = [];
for (const c of [[-113.58421, 53.53423], [141.44184, 43.08077], [139.767, 35.681], [8.5, 46.6]])
	for (let z = 16; z <= 20.001; z += 0.25) for (const p of [0, 45, 60, 75]) for (const b of [-17, 78, 180]) for (const [W, H, d] of [[1728, 1000, 1], [3456, 2000, 2]]) {
		const cam = { center: c, zoom: z, pitch: p * Math.PI / 180, bearing: b * Math.PI / 180, dpr: d };
		const sel = selectHpxLOD(cam, W, H, { minOrder: 4, maxOrder: 12, stride: 2, farPx: 560, contentMaxZoom: o => o + 3 - 1e-6, maxScreenPx: 2048, groundR: 1 });
		const cn = lonLatToNest(c[0], c[1], 12), ct = sel.find(t => Math.floor(cn / 4 ** (12 - t.order)) === t.npix);
		all++; if (!ct || ct.order < 12) { bad++; if (ex.length < 5) ex.push({ c, z: +z.toFixed(2), p, b, W, order: ct?.order }); }
	}
if (bad) { console.error(`✗ z16〜20 で注視点が N12 でない画面 ${bad}/${all}`, JSON.stringify(ex)); process.exit(1); }
console.log(`✓ z16〜20 の寄った画面（${all} 通り）は注視点がいつも N12`);
