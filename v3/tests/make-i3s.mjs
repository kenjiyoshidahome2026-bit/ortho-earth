// 試験用の I3S の層：根（赤い箱）と、寄ると替わる 2 つの子（青い箱と、絵を貼った箱）。縮めていない形・節の頁は 2 つずつ。
import { png } from "./make-tiles.mjs";

const D = 1 / 111320;
/** 真ん中から、東西 w・南北 d・高さ h（m）の箱 */
function shape([w, d, h], [r, g, b], lat, uv) {
	const x = ((w / 2) * D) / Math.cos((lat * Math.PI) / 180),
		y = (d / 2) * D,
		z = h / 2,
		q = (a, b, c, e) => [a, b, c, a, c, e],
		P = (i, j, k) => [i * x, j * y, k * z];
	const p = [
			q(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)),
			q(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1)),
			q(P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1)),
			q(P(1, 1, -1), P(-1, 1, -1), P(-1, 1, 1), P(1, 1, 1)),
			q(P(-1, 1, -1), P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1)),
		].flat(),
		n = p.length;
	const f = (a) => Buffer.from(Float32Array.from(a).buffer),
		head = Buffer.alloc(8);
	head.writeUInt32LE(n, 0);
	head.writeUInt32LE(1, 4);
	const st = p.flatMap(
		(_, i) =>
			[
				[0, 1],
				[1, 1],
				[1, 0],
				[0, 1],
				[1, 0],
				[0, 0],
			][i % 6],
	);
	return Buffer.concat([
		head,
		f(p.flat()),
		f(p.flatMap(() => [0, 0, 1])),
		f(st),
		Buffer.from(p.flatMap(() => (uv ? [255, 255, 255, 255] : [r, g, b, 255]))),
		Buffer.alloc(12),
		Buffer.alloc((n / 3) * 4),
	]);
}
/** at＝経度・緯度・根元の高さ。道 → 中身 */
export function layer([lon, lat, low], model = "gravity_related_height") {
	const boxes = [
			{ m: [0, 0], s: [120, 60, 60], c: [220, 20, 20] },
			{ m: [-30, 0], s: [50, 50, 80], c: [20, 40, 230] },
			{ m: [30, 0], s: [50, 50, 80], c: [0, 0, 0], uv: true },
		],
		files = {
			"": {
				id: 0,
				name: "Test scene",
				layerType: "3DObject",
				copyrightText: "Scene office",
				spatialReference: { wkid: 4326, latestWkid: 4326 },
				heightModelInfo: { heightModel: model },
				nodePages: { nodesPerPage: 2, lodSelectionMetricType: "maxScreenThresholdSQ" },
				geometryDefinitions: [
					{
						geometryBuffers: [
							{
								offset: 8,
								position: { type: "Float32", component: 3 },
								normal: { type: "Float32", component: 3 },
								uv0: { type: "Float32", component: 2 },
								color: { type: "UInt8", component: 4 },
								featureId: { type: "UInt64", component: 1 },
								faceRange: { type: "UInt32", component: 2 },
							},
							{ compressedAttributes: { encoding: "draco" } },
						],
					},
				],
				materialDefinitions: [
					{ pbrMetallicRoughness: {} },
					{ pbrMetallicRoughness: { baseColorTexture: { textureSetDefinitionId: 0 } } },
				],
				textureSetDefinitions: [
					{
						formats: [
							{ name: "0_0_1", format: "dds" },
							{ name: "0", format: "png" },
						],
					},
				],
			},
			"nodes/2/textures/0": png(() => [0, 200, 0, 255], 4),
		};
	const nodes = boxes.map(({ m, s, c, uv }, i) => {
		files[`nodes/${i}/geometries/0`] = shape(s, c, lat, uv);
		return {
			index: i,
			...(i ? { parentIndex: 0 } : { children: [1, 2] }),
			lodThreshold: i ? 1e9 : (Math.PI / 4) * 150 ** 2,
			obb: {
				center: [lon + (m[0] * D) / Math.cos((lat * Math.PI) / 180), lat + m[1] * D, low + s[2] / 2],
				halfSize: s.map((v) => v / 2),
				quaternion: [0, 0, 0, 1],
			},
			mesh: {
				material: { definition: uv ? 1 : 0, resource: i },
				geometry: { definition: 0, resource: i, vertexCount: 30, featureCount: 1 },
			},
		};
	});
	files["nodepages/0"] = { nodes: nodes.slice(0, 2) };
	files["nodepages/1"] = { nodes: nodes.slice(2) };
	return files;
}
