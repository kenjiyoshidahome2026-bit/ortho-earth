// custom 層（CustomLayerInterface：頁が WebGL で描く層）：V3 は WebGPU なので、地図の上に透明な WebGL2 の canvas を 1 枚重ね、MapLibre と同じ形の行列を渡す。
// 地図とは奥行きを共有しない＝模型は建物や山に隠れない。行列は、寄っていれば視点の中心でまっすぐに直したメルカトル、球を頼まれて引いていれば球。V2 の customgl.ts と同じ約束。
import type { Eye } from "../src/camera.ts";
import { FOV } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import { A, F, along, cross, ecef, toLonLat, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { MercatorCoordinate } from "./geo.ts";
import type { Map as Host } from "./map.ts";

type M4 = Float64Array;
type TileID = { z?: number; x?: number; y?: number; wrap?: number; canonical?: { z: number; x: number; y: number } };
interface Projection {
	mainMatrix: M4;
	fallbackMatrix: M4;
	tileMercatorCoords: number[];
	clippingPlane: number[];
	projectionTransition: number;
}
export interface CustomArgs {
	nearZ: number;
	farZ: number;
	fov: number;
	modelViewProjectionMatrix: M4;
	projectionMatrix: M4;
	defaultProjectionData: Projection;
	shaderData: { variantName: string; vertexShaderPrelude: string; define: string };
	getProjectionData(o?: { tileID?: TileID }): Projection;
}
export interface CustomLayer {
	id: string;
	type: "custom";
	renderingMode?: "2d" | "3d";
	minzoom?: number;
	maxzoom?: number;
	onAdd?(map: Host, gl: WebGL2RenderingContext): void;
	prerender?(gl: WebGL2RenderingContext, args: CustomArgs): void;
	render(gl: WebGL2RenderingContext, args: CustomArgs): void;
	onRemove?(map: Host, gl: WebGL2RenderingContext): void;
}
const PRELUDE = `uniform mat4 u_projection_matrix;
uniform vec4 u_projection_tile_mercator_coords;
uniform vec4 u_projection_clipping_plane;
uniform float u_projection_transition;
uniform mat4 u_projection_fallback_matrix;
vec4 projectTile(vec2 p) { return u_projection_matrix * vec4(p, 0.0, 1.0); }
vec4 projectTile(vec2 p, vec2 rawPos) { return u_projection_matrix * vec4(p, 0.0, 1.0); }
vec4 projectTileFor3D(vec2 p, float elevation) { return u_projection_matrix * vec4(p, elevation, 1.0); }
vec4 projectTileWithElevation(vec2 posInTile, float elevation) { return u_projection_matrix * vec4(posInTile, elevation, 1.0); }
`;
// 頂点の下ごしらえ（球）：MapLibre の projectionGlobe と同じ名前・同じ働き。緯度は、V3 の楕円体に合う角へ直す
const GLOBE = `#ifndef PI
#define PI 3.141592653589793
#endif
#define GLOBE_RADIUS 6371008.8
#define FLAT 0.9966471893
uniform mat4 u_projection_matrix;
uniform highp vec4 u_projection_tile_mercator_coords;
uniform highp vec4 u_projection_clipping_plane;
uniform highp float u_projection_transition;
uniform mat4 u_projection_fallback_matrix;
out highp float v_projection_tile_x;
vec3 globeRotateVector(vec3 vec, vec2 angles) { vec3 axisRight = vec3(vec.z, 0.0, -vec.x); vec3 axisUp = cross(axisRight, vec); axisRight = normalize(axisRight); axisUp = normalize(axisUp); vec2 t = tan(angles); return normalize(vec + axisRight * t.x + axisUp * t.y); }
mat3 globeGetRotationMatrix(vec3 spherePos) { vec3 axisRight = vec3(spherePos.z, 0.0, -spherePos.x); vec3 axisDown = cross(axisRight, spherePos); axisRight = normalize(axisRight); axisDown = normalize(axisDown); return mat3(axisRight, axisDown, spherePos); }
float circumferenceRatioAtTileY(float tileY) { float my = u_projection_tile_mercator_coords.y + u_projection_tile_mercator_coords.w * tileY; float t = exp(PI - (my * PI * 2.0)); return (2.0 * t) / (t * t + 1.0); }
float projectLineThickness(float tileY) { return 1.0 / circumferenceRatioAtTileY(tileY); }
float projectCircleRadius(float tileY) { return 1.0 / circumferenceRatioAtTileY(tileY); }
vec3 projectToSphere(vec2 translatedPos, vec2 rawPos) {
	vec2 m = u_projection_tile_mercator_coords.xy + u_projection_tile_mercator_coords.zw * translatedPos;
	float lon = m.x * PI * 2.0 - PI;
	float t = exp(PI - (m.y * PI * 2.0)); float t2 = t * t; float denom = t2 + 1.0;
	float sinLat = (t2 - 1.0) / denom; float cosLat = (2.0 * t) / denom;
	vec2 reduced = normalize(vec2(cosLat, sinLat * FLAT));
	cosLat = reduced.x; sinLat = reduced.y;
	vec3 pos = vec3(sin(lon) * cosLat, sinLat, cos(lon) * cosLat);
	if (rawPos.y < -32767.5) { pos = vec3(0.0, 1.0, 0.0); }
	if (rawPos.y > 32766.5) { pos = vec3(0.0, -1.0, 0.0); }
	return pos;
}
vec3 projectToSphere(vec2 posInTile) { return projectToSphere(posInTile, vec2(0.0, 0.0)); }
float globeComputeClippingZ(vec3 spherePos) { return (1.0 - (dot(spherePos, u_projection_clipping_plane.xyz) + u_projection_clipping_plane.w)); }
vec4 interpolateProjection(vec2 posInTile, vec3 spherePos, float elevation) {
	v_projection_tile_x = posInTile.x;
	vec3 elevatedPos = spherePos * (1.0 + elevation / GLOBE_RADIUS);
	vec4 globePosition = u_projection_matrix * vec4(elevatedPos, 1.0);
	globePosition.z = globeComputeClippingZ(elevatedPos) * globePosition.w;
	if (u_projection_transition > 0.999) { return globePosition; }
	vec4 flatPosition = u_projection_fallback_matrix * vec4(posInTile, elevation, 1.0);
	vec4 result = globePosition;
	result.z = mix(0.0, globePosition.z, clamp((u_projection_transition - 0.2) / 0.8, 0.0, 1.0));
	result.xyw = mix(flatPosition.xyw, globePosition.xyw, u_projection_transition);
	return result;
}
vec4 interpolateProjectionFor3D(vec2 posInTile, vec3 spherePos, float elevation) {
	v_projection_tile_x = posInTile.x;
	vec4 globePosition = u_projection_matrix * vec4(spherePos * (1.0 + elevation / GLOBE_RADIUS), 1.0);
	if (u_projection_transition > 0.999) { return globePosition; }
	return mix(u_projection_fallback_matrix * vec4(posInTile, elevation, 1.0), globePosition, u_projection_transition);
}
vec4 projectTile(vec2 posInTile) { return interpolateProjection(posInTile, projectToSphere(posInTile), 0.0); }
vec4 projectTile(vec2 posInTile, vec2 rawPos) { return interpolateProjection(posInTile, projectToSphere(posInTile, rawPos), 0.0); }
vec4 projectTileWithElevation(vec2 posInTile, float elevation) { return interpolateProjection(posInTile, projectToSphere(posInTile), elevation); }
vec4 projectTileFor3D(vec2 posInTile, float elevation) { return interpolateProjectionFor3D(posInTile, projectToSphere(posInTile, posInTile), elevation); }
`;
const mul = (a: ArrayLike<number>, b: ArrayLike<number>): M4 => {
	const o = new Float64Array(16);
	for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[4 * c + r] += a[4 * k + r] * b[4 * c + k];
	return o;
};
/** 列優先：4 つの列（x・y・z・平行移動） */
const cols = (x: V3, y: V3, z: V3, t: V3): M4 => Float64Array.from([...x, 0, ...y, 0, ...z, 0, ...t, 1]);
const times = (v: V3, k: number): V3 => [v[0] * k, v[1] * k, v[2] * k];
/** これより寄ったら、球を頼まれていてもメルカトルで渡す（float32 の単位球では震える） */
const DEEP = 12;
/** up＝層の高さ 0 を、楕円体からどれだけ上げるか（m） */
export function argsOf(eye: Eye, center: [number, number], up: number, sphere: boolean): CustomArgs {
	const nearZ = eye.dist * 0.05,
		farZ = Math.max(eye.dist * 50, eye.alt + 2 * A),
		{ right: r, up: q, fwd: f, pos } = eye,
		// 目から見た向き（x＝右・y＝上・z＝手前）
		view = mul(
			cols([r[0], q[0], -f[0]], [r[1], q[1], -f[1]], [r[2], q[2], -f[2]], [0, 0, 0]),
			cols([1, 0, 0], [0, 1, 0], [0, 0, 1], times(pos, -1)),
		),
		projection = Float64Array.from([
			(2 * eye.focal) / eye.w, 0, 0, 0,
			0, (2 * eye.focal) / eye.h, 0, 0,
			0, 0, -(farZ + nearZ) / (farZ - nearZ), -1,
			0, 0, (-2 * farZ * nearZ) / (farZ - nearZ), 0,
		]), // prettier-ignore
		world = mul(projection, view),
		// メルカトル → 地球の中心からの m：中心で接する、まっすぐな写し
		[lon, lat] = center,
		m = MercatorCoordinate.fromLngLat(center),
		per = 1 / m.meterInMercatorCoordinateUnits(),
		at = ecef(lon, lat, up),
		u = unit([Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]),
		e: V3 = [-Math.sin(lon * RAD), Math.cos(lon * RAD), 0],
		south = times(cross(u, e), -per),
		east = times(e, per),
		main = mul(world, cols(east, south, times(u, per), along(along(at, east, -m.x), south, -m.y))),
		// MapLibre の球の軸（x＝東経 90 度・y＝北極・z＝経度 0）→ 地球の中心からの m
		ball = mul(world, cols([0, A, 0], [0, 0, A * (1 - F)], [A, 0, 0], [0, 0, 0])),
		s: V3 = [pos[1] / A, pos[2] / (A * (1 - F)), pos[0] / A],
		far = Math.hypot(...s),
		k = 2 / Math.max(1e-9, far - 1),
		plane = [...times(s, k), -k],
		data = (flat: M4, tile: number[]): Projection =>
			sphere
				? { mainMatrix: ball, fallbackMatrix: flat, tileMercatorCoords: tile, clippingPlane: plane, projectionTransition: 1 }
				: {
						mainMatrix: flat,
						fallbackMatrix: flat,
						tileMercatorCoords: tile,
						clippingPlane: [0, 0, 0, 0],
						projectionTransition: 0,
					};
	return {
		nearZ,
		farZ,
		fov: FOV,
		modelViewProjectionMatrix: main,
		projectionMatrix: projection,
		defaultProjectionData: data(main, [0, 0, 1, 1]),
		shaderData: sphere
			? { variantName: "globe", vertexShaderPrelude: GLOBE, define: "#define GLOBE" }
			: { variantName: "mercator", vertexShaderPrelude: PRELUDE, define: "" },
		getProjectionData({ tileID: t } = {}) {
			const { z = 0, x = 0, y = 0 } = t?.canonical ?? t ?? {},
				n = 2 ** z,
				left = x / n + (t?.wrap ?? 0),
				one = 1 / (n * 8192);
			return data(mul(main, cols([one, 0, 0], [0, one, 0], [0, 0, 1], [left, y / n, 0])), [left, y / n, one, one]);
		},
	};
}
const RAD = Math.PI / 180;
export class Customs {
	readonly list: CustomLayer[] = [];
	private canvas = document.createElement("canvas");
	private gl: WebGL2RenderingContext;
	private globe: Globe;
	private map: Host;
	private failed: (e: Error) => void;
	private bad = new Set<CustomLayer>();
	/** 層のプログラムを呼んでいる間だけ、map.getCanvas() はこの canvas を答える */ busy = false;
	constructor(map: Host, globe: Globe, before: Element, failed: (e: Error) => void) {
		this.map = map;
		this.globe = globe;
		this.failed = failed;
		this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
		const gl = this.canvas.getContext("webgl2", { alpha: true, antialias: true, depth: true, stencil: true });
		if (!gl) throw new Error("custom layers need WebGL2");
		this.gl = gl;
		before.before(this.canvas);
		this.fit();
	}
	get surface(): HTMLCanvasElement {
		return this.canvas;
	}
	private fit(): void {
		const k = Math.min(devicePixelRatio || 1, 2),
			w = Math.round(this.canvas.clientWidth * k),
			h = Math.round(this.canvas.clientHeight * k);
		if (this.canvas.width !== w || this.canvas.height !== h) {
			this.canvas.width = w;
			this.canvas.height = h;
		}
	}
	private call(l: CustomLayer, f: () => void): void {
		this.busy = true;
		try {
			f();
		} catch (e) {
			this.bad.add(l);
			this.failed(new Error(`layer ${l.id}: ${(e as Error).message}`));
		} finally {
			this.busy = false;
		}
	}
	add(l: CustomLayer, at = this.list.length): void {
		this.list.splice(at, 0, l);
		this.call(l, () => l.onAdd?.(this.map, this.gl));
		this.globe.repaint();
	}
	remove(l: CustomLayer): void {
		this.list.splice(this.list.indexOf(l), 1);
		this.call(l, () => l.onRemove?.(this.map, this.gl));
		this.globe.repaint();
	}
	draw(zoom: number): void {
		const { gl, globe } = this;
		this.fit();
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, this.canvas.width, this.canvas.height);
		gl.disable(gl.SCISSOR_TEST);
		gl.colorMask(true, true, true, true);
		gl.depthMask(true);
		gl.clearColor(0, 0, 0, 0);
		gl.clearDepth(1);
		gl.clearStencil(0);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
		const { eye } = globe;
		if (globe.body !== "earth" || eye.flat) return;
		const { lon, lat } = globe.view,
			// 地形を頼んでいない頁は、高さ 0 が地面のつもり
			up = this.map.getTerrain() ? 0 : toLonLat(along(eye.pos, eye.fwd, eye.dist))[2],
			args = argsOf(eye, [lon, lat], up, zoom < DEEP && this.map.wantsGlobe);
		for (const l of this.list) {
			if (this.bad.has(l) || zoom < (l.minzoom ?? -99) || zoom >= (l.maxzoom ?? 99)) continue;
			gl.disable(gl.STENCIL_TEST);
			gl.disable(gl.CULL_FACE);
			if (l.renderingMode === "3d") {
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(true);
			} else {
				gl.disable(gl.DEPTH_TEST);
				gl.depthMask(false);
			}
			gl.enable(gl.BLEND);
			gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			this.call(l, () => {
				l.prerender?.(gl, args);
				l.render(gl, args);
			});
		}
	}
	destroy(): void {
		for (const l of [...this.list]) this.remove(l);
		this.canvas.remove();
		this.gl.getExtension("WEBGL_lose_context")?.loseContext();
	}
}
