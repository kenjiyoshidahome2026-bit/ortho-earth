// 試験用の格子：東ほど大きい値の雲（NetCDF と Zarr）。暖かい塊が、コマごとに東へ動く
import { gzipSync } from "node:zlib";
import { writeNetCDF } from "../../sdk/voxel/tests/nc-write.mjs";
export const LON = Array.from({ length: 20 }, (_, i) => 135.25 + i * 0.5),
	LAT = Array.from({ length: 16 }, (_, i) => 39.75 - i * 0.5),
	HPA = [1000, 850, 500, 250],
	HOURS = [0, 6, 12];
/** 値：真ん中 138+2t 度・36 度の丸い塊が 1、離れるほど 0 へ。西の端の列は空 */
export const value = (t, z, y, x) =>
	x === 0 ? -999 : Math.exp(-(((LON[x] - 138 - 2 * t) / 1.5) ** 2 + ((LAT[y] - 36) / 1.5) ** 2)) * (1 - z * 0.1);
export const all = [];
for (let t = 0; t < 3; t++)
	for (let z = 0; z < 4; z++) for (let y = 0; y < 16; y++) for (let x = 0; x < 20; x++) all.push(value(t, z, y, x));
const units = "hours since 2026-07-01 00:00:00";
export const nc = (version = 1, rec = true) =>
	writeNetCDF({
		version,
		dims: [
			["time", rec ? 0 : 3],
			["plev", 4],
			["lat", 16],
			["lon", 20],
		],
		numrecs: rec ? 3 : 0,
		vars: [
			{ name: "lon", dims: ["lon"], type: "double", attrs: { units: "degrees_east" }, data: LON },
			{ name: "lat", dims: ["lat"], type: "float", attrs: { units: "degrees_north" }, data: LAT },
			{ name: "plev", dims: ["plev"], type: "float", attrs: { units: "hPa", positive: "down" }, data: HPA },
			{ name: "time", dims: ["time"], type: "int", attrs: { units }, data: HOURS },
			{
				name: "cloud",
				dims: ["time", "plev", "lat", "lon"],
				type: "float",
				attrs: { long_name: "Cloud", units: "g/kg", _FillValue: -999 },
				data: all,
			},
			{
				name: "top",
				dims: ["time", "lat", "lon"],
				type: "short",
				attrs: { units: "K", scale_factor: 0.5, add_offset: 200 },
				data: Array.from({ length: 960 }, (_, i) => i % 100),
			},
		],
	});
/** 道 → 中身。v3＝Zarr の版・pack＝縮め方 */
export function zarr(v3 = false, pack = "gzip", list = true) {
	const files = {},
		put = (n, shape, chunks, dtype, data, attrs, dims) => {
			const [w, set] = { "<f8": [8, "setFloat64"], "<f4": [4, "setFloat32"] }[dtype],
				meta = v3
					? {
							zarr_format: 3,
							node_type: "array",
							shape,
							data_type: w === 8 ? "float64" : "float32",
							chunk_grid: { name: "regular", configuration: { chunk_shape: chunks } },
							chunk_key_encoding: { name: "default", configuration: { separator: "/" } },
							codecs: [
								{ name: "bytes", configuration: { endian: "little" } },
								...(pack ? [{ name: pack, configuration: {} }] : []),
							],
							fill_value: "NaN",
							attributes: attrs,
							dimension_names: dims,
						}
					: {
							zarr_format: 2,
							shape,
							chunks,
							dtype,
							fill_value: "NaN",
							order: "C",
							filters: null,
							compressor: pack ? { id: pack } : null,
						};
			if (v3) files[n + "/zarr.json"] = meta;
			else {
				files[n + "/.zarray"] = meta;
				files[n + "/.zattrs"] = { ...attrs, _ARRAY_DIMENSIONS: dims };
			}
			const d = shape.length,
				walk = (c, i) => {
					if (i === d) {
						const b = Buffer.alloc(chunks.reduce((a, q) => a * q, 1) * w),
							v = new DataView(b.buffer, b.byteOffset, b.length);
						const go = (j, from, to) => {
							if (j === d) {
								v[set](to * w, from < 0 ? NaN : data[from], true);
								return;
							}
							for (let k = 0; k < chunks[j]; k++) {
								const p = c[j] * chunks[j] + k;
								go(j + 1, from < 0 || p >= shape[j] ? -1 : from * shape[j] + p, to * chunks[j] + k);
							}
						};
						go(0, 0, 0);
						files[`${n}/${v3 ? ["c", ...c].join("/") : c.join(".")}`] = pack === "gzip" ? gzipSync(b) : b;
						return;
					}
					for (let k = 0; k * chunks[i] < shape[i]; k++) walk([...c, k], i + 1);
				};
			walk([], 0);
		};
	put("lon", [20], [20], "<f8", LON, { units: "degrees_east" }, ["lon"]);
	put("lat", [16], [16], "<f8", LAT, { units: "degrees_north" }, ["lat"]);
	put("plev", [4], [4], "<f8", HPA, { units: "hPa" }, ["plev"]);
	put("time", [3], [3], "<f8", HOURS, { units }, ["time"]);
	put("cloud", [3, 4, 16, 20], [2, 3, 7, 9], "<f4", all, { long_name: "Cloud", units: "g/kg", _FillValue: -999 }, [
		"time",
		"plev",
		"lat",
		"lon",
	]);
	if (list)
		if (v3)
			files["zarr.json"] = {
				zarr_format: 3,
				node_type: "group",
				consolidated_metadata: {
					metadata: Object.fromEntries(
						Object.entries(files)
							.filter(([k]) => k.endsWith("/zarr.json"))
							.map(([k, m]) => [k.slice(0, -10), m]),
					),
				},
			};
		else files[".zmetadata"] = { metadata: Object.fromEntries(Object.entries(files).filter(([k]) => /\.z(array|attrs)$/.test(k))) };
	else if (v3) files["zarr.json"] = { zarr_format: 3, node_type: "group" };
	return (p) => {
		const f = files[p];
		return f === undefined ? null : new Uint8Array(Buffer.isBuffer(f) ? f : Buffer.from(JSON.stringify(f)));
	};
}
