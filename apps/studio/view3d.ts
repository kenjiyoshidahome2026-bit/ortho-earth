// タイル 1 枚の建物だけを 3D で見せて、選ぶ・動かす画面。東＝x・北＝y・上＝z（m・タイルの中心が原点）。形の計算は bldgedit が持つ。
//   描くのは WebGPU だけ（three の WebGPURenderer は黙って WebGL2 へ落ちる＝始める前と後の両方で確かめて止める）
import * as THREE from "three/webgpu";
import { instancedBufferAttribute } from "three/tsl";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { classifyMesh, faceRegion, moveFace, moveVertex, placeMesh, refMatrix, triNormal, weldMesh } from "@ortho-earth/bldgedit";
import { MapSheet } from "./around.ts";
import type { EditMesh, GroundAt, GlbRef, Lod, Neighbour, TileFrame, TileModel } from "@ortho-earth/bldgedit";

export type Tool = "select" | "face" | "vertex" | "move" | "draw" | "tree";
/** 色分けの区分：LoD0〜3 と、STRUCT＝建物以外の立体（橋など） */
export const STRUCT = 4; export type Kind = Lod | typeof STRUCT;
export const KINDS = [0, 1, 2, 3, STRUCT] as const, KIND_COLOR = ["#8b98ab", "#e8893b", "#dbe4e6", "#8d7fd1", "#6fa8c4"] as const;
const SELECT = 0x2f6fed, EDIT = "#5fbf8f", GHOST = "#ff5a4d";
export const TREE_COLOR = ["#47764f", "#7ba35b"] as const;
/** 描く木。mesh＝treeMesh */
export interface ShownTree { id: string; kind: 0 | 1; mesh: EditMesh }
export interface Shown { id: string; mesh: EditMesh; kind: Kind; edited: boolean; /** LoD3 の GLB（あれば、形の代わりにこれを見せる） */ glb?: GlbRef | null }
export interface ViewEvents {
	pick(id: string | null, add: boolean): void;
	/** ドラッグ中の形（done＝離した） */
	edit(id: string, mesh: EditMesh, done: boolean, note: string, shift: [number, number]): void;
	/** 描いた輪（足元の海抜つき） */
	drawn(ring: [number, number][], base: number): void;
	drawing(points: number): void;
	/** 木を指した。null＝何も無い所 */
	pickTree(id: string, add: boolean): void;
	/** 木の道具で地面を指した（東・北 m） */
	plant(e: number, n: number): void;
	/** 選んだ木を引いている（done＝離した） */
	moveTrees(de: number, dn: number, done: boolean): void;
	/** OSM の時：隣の升を押した・指した（null＝外れた） */
	goCell(npix: number): void;
	overCell(npix: number | null): void;
	/** 見る向きが変わった（画面の上が指す方角・度） */
	turned(heading: number): void;
}
type Box = [west: number, south: number, east: number, north: number];
const grow = (b: Box, e: number, n: number): Box => [Math.min(b[0], e), Math.min(b[1], n), Math.max(b[2], e), Math.max(b[3], n)];
interface Batch { mesh: THREE.Mesh; ids: string[]; start: Uint32Array; slot: Map<string, number>; base: Float32Array }

export class View3D {
	readonly el: HTMLElement; tool: Tool = "select";
	private on: ViewEvents; private gl: THREE.WebGPURenderer; private scene = new THREE.Scene(); /** 3D の時に見せる物の全部 */ private world = new THREE.Group(); private sheet = new MapSheet(); private mode: "3d" | "osm" = "3d"; private kept: { at: THREE.Vector3; to: THREE.Vector3 } | null = null; private bounds: Box = [0, 0, 0, 0]; private over: number | null = null; private cam = new THREE.PerspectiveCamera(45, 1, 1, 40000); private ctl: OrbitControls; private ray = new THREE.Raycaster();
	private z0 = 0; private batches: Batch[] = []; private solo = new Map<string, THREE.Mesh>(); private shown = new Map<string, Shown>(); private hidden = new Set<Kind>(); private ground: THREE.Mesh | null = null; private border: THREE.Line | null = null;
	private selected: string[] = []; private also: string[] = []; private marks = new THREE.Group(); private cloud: THREE.Sprite | null = null; private ghost: THREE.Mesh | null = null; private guests: THREE.Mesh | null = null; private trees: { mesh: THREE.Mesh; list: ShownTree[]; start: Uint32Array }[] = []; private treesOn = true; private treeSel = new Set<string>(); private treeDrag: { at: THREE.Vector3; last: [number, number] | null } | null = null; private rowMark: THREE.Sprite | null = null; private sketch: THREE.Vector3[] = []; private sketchLine = new THREE.Group();
	/** GLB を読む口（main.ts が渡す）・読んだ物は中身の名前で使い回す */
	loadGlb: ((sha: string) => Promise<Uint8Array<ArrayBuffer>>) | null = null; private models = new Map<string, { sha: string; at: THREE.Group }>(); private scenes = new Map<string, Promise<THREE.Object3D>>(); private env: THREE.Texture;
	private drag: { id: string; from: EditMesh; tri: number; vert: number; at: THREE.Vector3; last: EditMesh | null; note: string; shift: [number, number] } | null = null; private down: [number, number] | null = null; private queued = false; private groundAt: (e: number, n: number) => number = () => 0;

	/** WebGPU が使えなければ投げる */
	static async create(el: HTMLElement, on: ViewEvents): Promise<View3D> {
		const why = "3D 表示には WebGPU が要ります。WebGPU に対応したブラウザで開いてください。"; if (!("gpu" in navigator)) throw new Error(why);
		const gl = new THREE.WebGPURenderer({ antialias: true }); await gl.init();
		if (!(gl.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) { gl.dispose(); throw new Error(why); }
		return new View3D(el, on, gl);
	}
	private constructor(el: HTMLElement, on: ViewEvents, gl: THREE.WebGPURenderer) {
		this.el = el; this.on = on; this.gl = gl; this.gl.setPixelRatio(Math.min(2, devicePixelRatio)); el.append(this.gl.domElement);
		this.scene.background = new THREE.Color("#28313c"); this.scene.fog = new THREE.Fog("#28313c", 3500, 9000); this.cam.up.set(0, 0, 1);
		const pm = new THREE.PMREMGenerator(this.gl); this.env = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose();   // GLB の材質だけに効く＝金属の値がある物も黒くならない
		const sun = new THREE.DirectionalLight(0xfff4e4, 2.3); sun.position.set(-0.6, -1, 1.5); const back = new THREE.DirectionalLight(0xbdd4ff, 0.7); back.position.set(1, 0.7, 0.5); this.scene.add(sun, back, new THREE.HemisphereLight(0xe4edf7, 0x55606b, 1.35), this.world, this.sheet); this.world.add(this.marks, this.sketchLine); this.sheet.visible = false;
		this.ctl = new OrbitControls(this.cam, this.gl.domElement); this.ctl.maxPolarAngle = Math.PI * 0.495; this.ctl.minDistance = 8; this.ctl.maxDistance = 6000; this.ctl.zoomToCursor = true; this.ctl.addEventListener("change", () => { this.draw(); this.on.turned(this.heading()); });
		const c = this.gl.domElement; c.tabIndex = 0; c.setAttribute("aria-label", "タイルの 3D 表示");
		c.addEventListener("pointerdown", e => this.pointerDown(e), true); c.addEventListener("pointermove", e => this.pointerMove(e)); c.addEventListener("pointerup", e => this.pointerUp(e)); c.addEventListener("pointercancel", () => this.endDrag(false)); c.addEventListener("pointerleave", () => this.light(null));
		c.addEventListener("dblclick", () => this.finishSketch());
		new ResizeObserver(() => this.resize()).observe(el); this.resize();
	}
	resize(): void { const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return; this.gl.setSize(w, h); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); this.draw(); this.on.turned(this.heading()); }
	draw(): void { if (this.queued) return; this.queued = true; requestAnimationFrame(() => { this.queued = false; this.gl.render(this.scene, this.cam); }); }

	/** タイルを丸ごと入れ替える */
	setTile(model: TileModel, list: Shown[]): void {
		for (const b of this.batches) this.free(b.mesh); for (const m of this.solo.values()) this.free(m); for (const m of this.models.values()) m.at.removeFromParent(); this.models.clear(); this.batches = []; this.solo.clear(); this.shown.clear(); this.selected = []; this.also = []; this.setCloud(null); this.setGhost(null); this.setGuests([]); this.treeSel.clear(); this.setTrees([]); this.setRowStart(null); this.cancelSketch(); this.clearMarks();
		const gs = model.buildings.map(b => b.mesh.ground).sort((a, b) => a - b); this.z0 = gs.length ? gs[Math.floor(gs.length * 0.02)] : 0;
		for (const kind of KINDS) {
			const part = list.filter(s => !s.edited && !s.glb && s.kind === kind); if (!part.length) continue;
			const start = new Uint32Array(part.length + 1), slot = new Map<string, number>(); part.forEach((s, i) => { start[i + 1] = start[i] + s.mesh.t.length; slot.set(s.id, i); });
			const pos = new Float32Array(start[part.length] * 3); part.forEach((s, i) => this.fill(pos, start[i], s.mesh));
			const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); const mesh = new THREE.Mesh(g, this.material(KIND_COLOR[kind])); mesh.userData.kind = kind; mesh.visible = !this.hidden.has(kind); mesh.frustumCulled = false; this.world.add(mesh);
			this.batches.push({ mesh, ids: part.map(s => s.id), start, slot, base: pos.slice() });
		}
		for (const s of list) { this.shown.set(s.id, s); if (s.edited || s.glb) this.put(s); }
		this.makeGround(model);
	}
	private material(color: string): THREE.MeshLambertMaterial { return new THREE.MeshLambertMaterial({ color, flatShading: true, side: THREE.DoubleSide }); }
	private free(m: THREE.Mesh | THREE.Sprite | THREE.Line): void { m.removeFromParent(); if (!(m instanceof THREE.Sprite)) m.geometry.dispose(); (m.material as THREE.Material).dispose(); }   // Sprite の形は three が全部で 1 つを使い回す
	/** 大きさ（px）のある点の群れ。WebGPU の点は 1 px しか無い＝小さな板を並べる */
	private dots(pos: Float32Array, size: number, color: number | Float32Array, depthTest: boolean): THREE.Sprite {
		const m = new THREE.PointsNodeMaterial({ size, sizeAttenuation: false, depthTest, transparent: false, ...(typeof color === "number" ? { color } : {}) }); m.positionNode = instancedBufferAttribute<"vec3">(new THREE.InstancedBufferAttribute(pos, 3), "vec3");
		if (typeof color !== "number") m.colorNode = instancedBufferAttribute<"vec3">(new THREE.InstancedBufferAttribute(color, 3), "vec3");
		const s = new THREE.Sprite(m as unknown as THREE.SpriteMaterial); s.count = pos.length / 3; s.frustumCulled = false; return s;
	}
	private fill(out: Float32Array, at: number, m: EditMesh): void { const dz = m.ground - this.z0; for (let i = 0; i < m.t.length; i++) { const v = 3 * m.t[i], o = 3 * (at + i); out[o] = m.p[v]; out[o + 1] = m.p[v + 1]; out[o + 2] = m.p[v + 2] + dz; } }
	private put(s: Shown): void {
		const old = this.solo.get(s.id); if (old) this.free(old);
		const pos = new Float32Array(s.mesh.t.length * 3); this.fill(pos, 0, s.mesh); const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
		const m = new THREE.Mesh(g, this.material(s.edited ? EDIT : KIND_COLOR[s.kind])); m.userData = { id: s.id, kind: s.kind }; m.visible = !this.hidden.has(s.kind); this.world.add(m); this.solo.set(s.id, m); if (s.glb) void this.model(s, m, s.glb);
	}
	/** GLB を形の所に重ね、形のほうは見えなくする（当たりは形で取る）。読めなければ形のまま */
	private async model(s: Shown, solo: THREE.Mesh, r: GlbRef): Promise<void> {
		if (!this.loadGlb) return; let p = this.scenes.get(r.sha); if (!p) { p = this.loadGlb(r.sha).then(b => new GLTFLoader().parseAsync(b.buffer, "")).then(g => { g.scene.traverse(x => { const m = (x as THREE.Mesh).material; for (const k of Array.isArray(m) ? m : m ? [m] : []) if (k instanceof THREE.MeshStandardMaterial) { k.envMap = this.env; k.envMapIntensity = 0.6; } }); return g.scene; }); p.catch(() => this.scenes.delete(r.sha)); this.scenes.set(r.sha, p); }
		let o: THREE.Object3D; try { o = await p; } catch (e) { console.warn("[studio] GLB", e); return; } if (this.solo.get(s.id) !== solo) return;   // 待つ間に変わった
		this.models.get(s.id)?.at.removeFromParent(); const at = new THREE.Group(), inner = new THREE.Group(); inner.matrixAutoUpdate = false; inner.matrix.fromArray(refMatrix(r)); inner.add(o.clone()); at.rotation.x = Math.PI / 2; at.position.z = s.mesh.ground - this.z0; at.add(inner); at.visible = solo.visible;
		(solo.material as THREE.Material).visible = false; this.world.add(at); this.models.set(s.id, { sha: r.sha, at }); this.draw();
	}
	/** 1 棟だけ差し替える。null＝消す。quiet＝選択の印は後でまとめて描く */
	update(id: string, s: Shown | null, quiet = false): void {
		for (const b of this.batches) { const i = b.slot.get(id); if (i === undefined) continue; const a = b.mesh.geometry.getAttribute("position") as THREE.BufferAttribute, f = 3 * b.start[i], t = 3 * b.start[i + 1], arr = a.array as Float32Array; if (s && !s.edited) arr.set(b.base.subarray(f, t), f); else arr.fill(0, f, t); a.addUpdateRange(f, t - f); a.needsUpdate = true; }
		const old = this.solo.get(id); if (old) { this.free(old); this.solo.delete(id); } const mo = this.models.get(id); if (mo) { mo.at.removeFromParent(); this.models.delete(id); }
		if (s) { this.shown.set(id, s); if (s.edited || s.glb) this.put(s); } else this.shown.delete(id);
		if (!quiet && (this.selected.includes(id) || this.also.includes(id))) this.mark(); this.draw();
	}
	setHidden(h: Set<Kind>): void { this.hidden = new Set(h); for (const b of this.batches) b.mesh.visible = !h.has(b.mesh.userData.kind); for (const [id, m] of this.solo) { m.visible = !h.has(m.userData.kind); const o = this.models.get(id); if (o) o.at.visible = m.visible; } this.draw(); }
	setTool(t: Tool): void { if (this.tool === "draw" && t !== "draw") this.cancelSketch(); this.tool = t; this.gl.domElement.style.cursor = t === "draw" ? "crosshair" : ""; this.mark(); this.draw(); }
	/** also＝一緒に印を付ける物（屋上の立体） */
	select(ids: string[], also: string[] = []): void { this.selected = ids; this.also = also; this.mark(); this.draw(); }

	/** 標高の束から引いた地面に替える（at＝海抜 m） */
	setGround(model: TileModel, at: GroundAt): void { const rough = this.groundAt; this.groundAt = (e, n) => { const z = at(e, n); return Number.isFinite(z) ? z - this.z0 : rough(e, n); }; this.buildGround(model, 128); this.draw(); }
	/** 標高が届くまで（読めない時も）の地面＝建物の足元の海抜をならした目安 */
	private makeGround(model: TileModel): void {
		const pts = model.buildings.map(b => [b.mesh.p[0], b.mesh.p[1], b.mesh.ground - this.z0]), cell = 120, bins = new Map<string, number[][]>();
		for (const p of pts) { const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`, a = bins.get(k); if (a) a.push(p); else bins.set(k, [p]); }
		const zs = pts.map(p => p[2]).sort((a, b) => a - b), mid = zs[zs.length >> 1] ?? 0;
		this.groundAt = (e, n) => { let w = 1e-6, s = mid * 1e-6; const i = Math.floor(e / cell), j = Math.floor(n / cell); for (let r = 1; r <= 3; r += 2) { for (let a = i - r; a <= i + r; a++) for (let b = j - r; b <= j + r; b++) for (const p of bins.get(`${a},${b}`) ?? []) { const q = 1 / ((p[0] - e) ** 2 + (p[1] - n) ** 2 + 25); w += q * q; s += p[2] * q * q; } if (w > 2e-6) break; } return s / w; };
		this.buildGround(model, 40);
	}
	private buildGround(model: TileModel, N: number): void {
		if (this.ground) this.free(this.ground); if (this.border) this.free(this.border); const f = model.frame;
		const pos: number[] = [], uv: number[] = [], idx: number[] = [];
		for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const [e, n] = f.toLocal(i / N, j / N); pos.push(e, n, this.groundAt(e, n) - 0.15); uv.push(i / N, j / N); if (i < N && j < N) { const a = j * (N + 1) + i; idx.push(a, a + 1, a + N + 2, a, a + N + 2, a + N + 1); } }
		const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
		this.ground = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: "#47525d", side: THREE.DoubleSide })); this.world.add(this.ground);
		const edge: THREE.Vector3[] = []; for (const [x0, y0, dx, dy] of [[0, 0, 1, 0], [1, 0, 0, 1], [1, 1, -1, 0], [0, 1, 0, -1]]) for (let i = 0; i <= N; i++) { const [e, n] = f.toLocal(x0 + dx * i / N, y0 + dy * i / N); this.bounds = edge.length ? grow(this.bounds, e, n) : [e, n, e, n]; edge.push(new THREE.Vector3(e, n, this.groundAt(e, n) + 0.5)); }
		this.border = new THREE.Line(new THREE.BufferGeometry().setFromPoints(edge), new THREE.LineBasicMaterial({ color: 0x9db4d8 })); this.world.add(this.border);
	}
	/** 画面の上が指す方角（北＝0・東＝90 の度）。真上から見ている時も使える */
	private heading(): number { this.cam.updateMatrixWorld(); const f = this.cam.getWorldDirection(new THREE.Vector3()), u = new THREE.Vector3(0, 1, 0).transformDirection(this.cam.matrixWorld), v = Math.abs(f.z) > 0.7 ? u : f; return Math.atan2(v.x, v.y) * 180 / Math.PI; }
	/** 斜めから見る、開いた時の見え方。向きは今のまま（start＝初めの向き） */
	home(start = false): void { const a = (start ? 13 : this.heading()) * Math.PI / 180, r = 1540; this.ctl.target.set(0, 0, 0); this.cam.position.set(-Math.sin(a) * r, -Math.cos(a) * r, 1050); this.ctl.update(); this.draw(); }
	/** 北を上に、真上から、今の升がちょうど収まるように見る（3D と OSM で同じ範囲）。all＝OSM に並べた全部を収める */
	fit(all = false): void {
		const osm = this.mode === "osm", b = all ? this.sheet.box : this.bounds, w = this.el.clientWidth, h = this.el.clientHeight, top = this.topInset + 10, foot = 56, side = 16, tan = Math.tan(this.cam.fov * Math.PI / 360);
		const usable = [Math.max(80, w - 2 * side), Math.max(80, h - top - foot)], perPx = Math.max((b[2] - b[0]) / usable[0], (b[3] - b[1]) / usable[1]), d = perPx * h / 2 / tan, x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2 + (top - foot) / 2 * perPx, z = osm ? 0 : this.groundAt(0, 0);
		this.ctl.maxDistance = Math.max(6000, d * 1.3); this.ctl.target.set(x, y, z); this.cam.position.set(x, y - d * 1e-4, z + d); this.ctl.update(); this.draw(); this.on.turned(this.heading());
	}
	/** 道具の帯の下端（px）＝その下に収める */
	topInset = 0;
	/** 3D（建物・橋・木）か、OSM の地図（今の升とまわり）か。どちらか一方だけを見せる */
	setMode(m: "3d" | "osm"): void {
		if (m === this.mode) return; if (m === "osm") { this.endDrag(false); this.kept = { at: this.cam.position.clone(), to: this.ctl.target.clone() }; } this.mode = m; this.world.visible = m === "3d"; this.sheet.visible = m === "osm"; this.light(null);
		const c = this.ctl, map = m === "osm"; c.enableRotate = !map; c.mouseButtons.LEFT = map ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; c.touches.ONE = map ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE; this.gl.domElement.style.cursor = !map && this.tool === "draw" ? "crosshair" : "";
		if (map) this.fit(true); else if (this.kept) { c.maxDistance = 6000; c.target.copy(this.kept.to); this.cam.position.copy(this.kept.at); this.kept = null; c.update(); } else this.home(true); this.draw(); this.on.turned(this.heading());
	}
	/** 升を替えた時に、まわりの升も入れ替える。見え方は、OSM なら全部が収まる所・3D なら向きを保って升の真ん中 */
	setAround(home: TileFrame, around: readonly Neighbour[], start: boolean): void { this.sheet.setCells(home, around); this.over = null; this.kept = null; if (this.mode === "osm") this.fit(true); else this.home(start); }
	paintCell(npix: number, canvas: HTMLCanvasElement): void { this.sheet.paint(npix, canvas); this.draw(); }
	markCells(edited: ReadonlySet<number>): void { this.sheet.mark(edited); this.draw(); }
	private light(n: number | null): void { if (n === this.over) return; this.over = n; this.sheet.light(n); this.gl.domElement.style.cursor = n === null ? "" : "pointer"; this.on.overCell(n); this.draw(); }
	/** 今の向きを知らせ直す */
	turn(): void { this.on.turned(this.heading()); }
	/** 描きかけの輪がある */
	get sketching(): boolean { return this.sketch.length > 0; }
	focus(id: string): void {
		const s = this.shown.get(id); if (!s) return; const b = new THREE.Box3(); for (let i = 0; i < s.mesh.p.length; i += 3) b.expandByPoint(new THREE.Vector3(s.mesh.p[i], s.mesh.p[i + 1], s.mesh.p[i + 2] + s.mesh.ground - this.z0));
		const c = b.getCenter(new THREE.Vector3()), r = Math.max(14, b.getSize(new THREE.Vector3()).length()), d0 = this.cam.position.clone().sub(this.ctl.target).setZ(0).normalize(), top = c.clone().setZ(b.max.z), at = new THREE.Vector3();
		// 前の建物の陰に入らない角度を、低い方から探す
		for (const up of [0.6, 1, 1.8, 4]) { at.copy(c).addScaledVector(d0.clone().setZ(up).normalize(), r * 1.9); if ([top, c].every(q => { const v = q.clone().sub(at); this.ray.set(at, v.clone().normalize()); this.ray.far = v.length() - 0.5; const hit = this.hitBuilding(); return !hit || hit.id === id || this.also.includes(hit.id); })) break; }
		this.ray.far = Infinity; this.ctl.target.copy(c); this.cam.position.copy(at); this.ctl.update(); this.draw();
	}
	/** 見ている中心（東・北 m と、地面の海抜） */
	centre(): { e: number; n: number; ground: number } { const { x, y } = this.ctl.target; return { e: x, n: y, ground: Math.round((this.groundAt(x, y) + this.z0) * 100) / 100 }; }
	/** 画面に写っている棟（中心が画面の中） */
	inView(): string[] { const out: string[] = [], v = new THREE.Vector3(); this.cam.updateMatrixWorld(); for (const s of this.shown.values()) { if (this.hidden.has(s.kind)) continue; const m = s.mesh; v.set(m.p[0], m.p[1], m.ground - this.z0).project(this.cam); if (Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1) out.push(s.id); } return out; }

	/** 点群（東・北・標高・分類の並び）を重ねる。colored＝5 つ目に円盤の色（18 bit・R が下の桁）がある並び */
	setCloud(a: Float32Array | null, colored = false): void {
		if (this.cloud) { this.free(this.cloud); this.cloud = null; } if (!a) { this.draw(); return; }
		const w = colored ? 5 : 4, n = a.length / w, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), c = new THREE.Color(); let lo = Infinity, hi = -Infinity; for (let i = 0; i < n; i++) { lo = Math.min(lo, a[w * i + 2]); hi = Math.max(hi, a[w * i + 2]); }
		for (let i = 0; i < n; i++) { pos.set([a[w * i], a[w * i + 1], a[w * i + 2] - this.z0], 3 * i); if (colored) { const q = a[w * i + 4]; c.setRGB((q & 63) / 63, ((q >> 6) & 63) / 63, ((q >> 12) & 63) / 63, THREE.SRGBColorSpace); } else if (a[w * i + 3] === 2) c.set("#a98d6b"); else c.setHSL(0.55 - 0.5 * Math.min(1, (a[w * i + 2] - lo) / Math.min(60, hi - lo || 1)), 0.85, 0.62); col.set([c.r, c.g, c.b], 3 * i); }
		this.cloud = this.dots(pos, colored ? 2.2 : 1.6, col, true); this.world.add(this.cloud); this.draw();
	}
	/** 木を丸ごと描き直す（種類ごとに 1 つの形へまとめる） */
	setTrees(list: readonly ShownTree[]): void {
		for (const t of this.trees) this.free(t.mesh); this.trees = [];
		for (const kind of [0, 1] as const) {
			const part = list.filter(t => t.kind === kind); if (!part.length) continue; const start = new Uint32Array(part.length + 1); part.forEach((t, i) => { start[i + 1] = start[i] + t.mesh.t.length; });
			const pos = new Float32Array(start[part.length] * 3); part.forEach((t, i) => this.fill(pos, start[i], t.mesh)); const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
			const mesh = new THREE.Mesh(g, this.material(TREE_COLOR[kind])); mesh.frustumCulled = false; mesh.visible = this.treesOn; this.world.add(mesh); this.trees.push({ mesh, list: part, start });
		}
		this.mark(); this.draw();
	}
	showTrees(v: boolean): void { this.treesOn = v; for (const t of this.trees) t.mesh.visible = v; this.mark(); this.draw(); }
	selectTrees(ids: readonly string[]): void { this.treeSel = new Set(ids); this.mark(); this.draw(); }
	/** 並木の始点の印。null＝外す */
	setRowStart(p: readonly [number, number] | null): void { if (this.rowMark) { this.free(this.rowMark); this.rowMark = null; } if (p) { this.rowMark = this.dots(new Float32Array([p[0], p[1], this.groundAt(p[0], p[1]) + 0.5]), 10, 0xffd166, false); this.rowMark.renderOrder = 4; this.world.add(this.rowMark); } this.draw(); }
	/** 指した所の地面の標高（m） */
	heightAt(e: number, n: number): number { return this.groundAt(e, n) + this.z0; }
	private hitTree(): { id: string; point: THREE.Vector3 } | null {
		const h = this.ray.intersectObjects(this.trees.map(t => t.mesh).filter(m => m.visible), false)[0]; if (!h) return null; const t = this.trees.find(x => x.mesh === h.object)!, v = h.faceIndex! * 3;
		let lo = 0, hi = t.list.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t.start[m] <= v) lo = m; else hi = m - 1; } return { id: t.list[lo].id, point: h.point };
	}
	/** 比べる版の形を、赤く透かして重ねる。null＝外す */
	setGhost(list: EditMesh[] | null): void {
		if (this.ghost) { this.free(this.ghost); this.ghost = null; } this.ghost = this.veil(list ?? [], GHOST, 0.34);
		this.draw();
	}
	/** ほかの升から移ってくる建物。見えるだけで、ここでは選べない */
	setGuests(list: EditMesh[]): void { if (this.guests) this.free(this.guests); this.guests = this.veil(list, EDIT, 0.6); this.draw(); }
	private veil(list: EditMesh[], color: string, opacity: number): THREE.Mesh | null {
		const n = list.reduce((s, m) => s + m.t.length, 0); if (!n) return null; const pos = new Float32Array(3 * n); let at = 0; for (const m of list) { this.fill(pos, at, m); at += m.t.length; }
		const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); const o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false })); o.frustumCulled = false; this.world.add(o); return o;
	}
	showCloud(v: boolean): void { if (this.cloud) { this.cloud.visible = v; this.draw(); } }

	// ── 選んだ棟の印 ──
	private clearMarks(): void { for (const o of [...this.marks.children]) this.free(o as THREE.Line); }
	private mark(): void {
		this.clearMarks(); const one = this.selected.length === 1 ? this.shown.get(this.selected[0]) : null;
		for (const id of [...this.selected, ...this.also].slice(0, 400)) {
			const s = this.shown.get(id); if (!s) continue; const pos = new Float32Array(s.mesh.t.length * 3); this.fill(pos, 0, s.mesh); const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
			const l = new THREE.LineSegments(new THREE.EdgesGeometry(g, 12), new THREE.LineBasicMaterial({ color: 0x8fb6ff, depthTest: this.selected.length > 1 })); l.renderOrder = 2; g.dispose(); this.marks.add(l);
		}
		if (this.treesOn && this.treeSel.size) for (const t of this.trees) for (const x of t.list) if (this.treeSel.has(x.id) && this.marks.children.length < 400) { const pos = new Float32Array(x.mesh.t.length * 3); this.fill(pos, 0, x.mesh); const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); const l = new THREE.LineSegments(new THREE.EdgesGeometry(g, 12), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })); l.renderOrder = 2; g.dispose(); this.marks.add(l); }
		if (one && this.tool === "vertex") { const m = weldMesh(one.mesh), pos: number[] = []; for (let i = 0; i < m.p.length; i += 3) pos.push(m.p[i], m.p[i + 1], m.p[i + 2] + m.ground - this.z0); const d = this.dots(new Float32Array(pos), 9, 0xffffff, false); d.renderOrder = 3; this.marks.add(d); }
	}
	private markFace(m: EditMesh, tri: number): void {
		const pos: number[] = []; for (const k of faceRegion(m, tri)) for (let i = 0; i < 3; i++) { const v = 3 * m.t[3 * k + i]; pos.push(m.p[v], m.p[v + 1], m.p[v + 2] + m.ground - this.z0); }
		const f = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)), new THREE.MeshBasicMaterial({ color: SELECT, transparent: true, opacity: 0.55, depthTest: false, side: THREE.DoubleSide })); f.renderOrder = 1; this.marks.add(f);
	}

	// ── 指し棒 ──
	private aim(e: PointerEvent): void { const r = this.gl.domElement.getBoundingClientRect(); this.ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), this.cam); }
	private hitBuilding(): { id: string; point: THREE.Vector3 } | null {
		const hs = this.ray.intersectObjects([...this.batches.map(b => b.mesh), ...this.solo.values()].filter(m => m.visible), false), h = hs[0]; if (!h) return null;
		const b = this.batches.find(x => x.mesh === h.object); if (!b) return { id: h.object.userData.id as string, point: h.point };
		const v = h.faceIndex! * 3; let lo = 0, hi = b.ids.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b.start[m] <= v) lo = m; else hi = m - 1; } return { id: b.ids[lo], point: h.point };
	}
	private hitMesh(m: EditMesh): { tri: number; point: THREE.Vector3 } | null { const g = new THREE.BufferGeometry(), pos = new Float32Array(m.t.length * 3); this.fill(pos, 0, m); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); const o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })), h = this.ray.intersectObject(o)[0]; g.dispose(); (o.material as THREE.Material).dispose(); return h ? { tri: h.faceIndex!, point: h.point } : null; }
	private hitGround(): THREE.Vector3 | null { return this.ground ? this.ray.intersectObject(this.ground)[0]?.point ?? null : null; }
	private onPlane(z: number): THREE.Vector3 | null { return this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3()); }
	/** 点 p を通る縦の線の上で、指した所に一番近い高さ */
	private onVertical(p: THREE.Vector3): number { const n = this.cam.getWorldDirection(new THREE.Vector3()).setZ(0).normalize(), h = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, p), new THREE.Vector3()); return h ? h.z : p.z; }

	private pointerDown(e: PointerEvent): void {
		if (e.button !== 0) return; this.down = [e.clientX, e.clientY]; if (this.mode === "osm") return;
		if ((this.tool === "tree" || this.tool === "move") && this.treeSel.size) { this.aim(e); const t = this.hitTree(), b = this.hitBuilding(); if (t && this.treeSel.has(t.id) && !(b && b.point.distanceTo(this.cam.position) < t.point.distanceTo(this.cam.position))) { this.treeDrag = { at: t.point, last: null }; this.ctl.enabled = false; this.gl.domElement.setPointerCapture(e.pointerId); return; } }
		if (this.tool === "tree") return; const s = this.selected.length === 1 ? this.shown.get(this.selected[0]) : null; if (!s || this.tool === "select" || this.tool === "draw") return;
		this.aim(e); const from = weldMesh(s.mesh); let tri = -1, vert = -1, at: THREE.Vector3 | null = null;
		if (this.tool === "vertex") { const r = this.gl.domElement.getBoundingClientRect(), v = new THREE.Vector3(); let best = 14; for (let i = 0; i < from.p.length / 3; i++) { v.set(from.p[3 * i], from.p[3 * i + 1], from.p[3 * i + 2] + from.ground - this.z0); const q = v.clone().project(this.cam), d = Math.hypot((q.x + 1) / 2 * r.width - (e.clientX - r.left), (1 - q.y) / 2 * r.height - (e.clientY - r.top)); if (d < best) { best = d; vert = i; at = v.clone(); } } }
		else { const h = this.hitMesh(from); if (h) { tri = h.tri; at = h.point; if (this.tool === "face") { const n = triNormal(from, tri); if (Math.abs(n[2]) < 0.05 * Math.hypot(...n)) return; } } }
		if (!at) return;
		this.drag = { id: s.id, from, tri, vert, at, last: null, note: "", shift: [0, 0] }; this.ctl.enabled = false; this.gl.domElement.setPointerCapture(e.pointerId); if (this.tool === "face") { this.markFace(from, tri); this.draw(); }
	}
	private pointerMove(e: PointerEvent): void {
		if (this.mode === "osm") { if (!e.buttons) { this.aim(e); this.light(this.sheet.hit(this.ray)); } return; }
		if (this.treeDrag) { const t = this.treeDrag; if (this.down && !t.last && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) < 3) return; this.aim(e); const p = this.onPlane(t.at.z); if (!p || p.distanceTo(t.at) > 500) return; t.last = [p.x - t.at.x, p.y - t.at.y]; this.on.moveTrees(...t.last, false); return; }
		const d = this.drag; if (!d || (this.down && !d.last && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) < 3)) return;
		this.aim(e); const snap = (v: number): number => Math.round(v * 20) / 20;
		if (this.tool === "face" || (this.tool === "vertex" && e.shiftKey)) { const dz = snap(this.onVertical(d.at) - d.at.z); d.last = this.tool === "face" ? moveFace(d.from, d.tri, dz) : moveVertex(d.from, d.vert, 0, 0, dz); d.note = `上下 ${dz >= 0 ? "+" : ""}${dz.toFixed(2)} m`; }
		else { const p = this.onPlane(d.at.z); if (!p || p.distanceTo(d.at) > 500) return; const x = snap(p.x - d.at.x), y = snap(p.y - d.at.y); d.last = this.tool === "vertex" ? moveVertex(d.from, d.vert, x, y, 0) : placeMesh(d.from, x, y); if (this.tool === "move") d.shift = [x, y]; d.note = `東へ ${x.toFixed(2)} m・北へ ${y.toFixed(2)} m`; }
		this.on.edit(d.id, d.last, false, d.note, d.shift);
	}
	private endDrag(ok: boolean): void { const t = this.treeDrag; if (t) { this.treeDrag = null; this.ctl.enabled = true; if (t.last) this.on.moveTrees(...(ok ? t.last : [0, 0] as [number, number]), true); return; } const d = this.drag; this.drag = null; this.ctl.enabled = true; if (!d) return; if (d.last) this.on.edit(d.id, ok ? d.last : d.from, true, d.note, ok ? d.shift : [0, 0]); else this.mark(); this.draw(); }
	private pointerUp(e: PointerEvent): void {
		const moved = !this.down || Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 4; this.down = null;
		if (this.treeDrag) { const drew = !!this.treeDrag.last; this.endDrag(true); if (drew) return; }
		if (this.drag) { const drew = !!this.drag.last; this.endDrag(true); if (drew) return; } if (moved || e.button !== 0) return; this.aim(e);
		if (this.mode === "osm") { const n = this.sheet.hit(this.ray); if (n !== null) this.on.goCell(n); return; }
		if (this.tool === "draw") { this.addSketch(); return; }
		const h = this.hitBuilding(), t = this.hitTree(), near = t && !(h && h.point.distanceTo(this.cam.position) < t.point.distanceTo(this.cam.position)) ? t : null;
		if (near && (this.tool === "select" || this.tool === "tree" || this.tool === "move")) { this.on.pickTree(near.id, e.shiftKey); return; }
		if (this.tool === "tree") { const g = this.hitGround(); if (g && !(h && h.point.distanceTo(this.cam.position) < g.distanceTo(this.cam.position))) this.on.plant(g.x, g.y); return; }
		if (this.tool === "select" || (h && !this.selected.includes(h.id))) this.on.pick(h?.id ?? null, e.shiftKey);
	}

	// ── 輪を描く ──
	private addSketch(): void {
		let p: THREE.Vector3 | null; if (this.sketch.length) p = this.onPlane(this.sketch[0].z); else { const b = this.hitBuilding(), g = this.hitGround(); p = b && (!g || b.point.distanceTo(this.cam.position) < g.distanceTo(this.cam.position)) ? b.point : g; } if (!p) return;
		if (this.sketch.length > 2 && p.distanceTo(this.sketch[0]) < this.cam.position.distanceTo(p) * 0.012) { this.finishSketch(); return; }
		if (this.sketch.length && p.distanceTo(this.sketch[this.sketch.length - 1]) < 0.1) return; this.sketch.push(p.clone()); this.drawSketch();
	}
	private drawSketch(): void { for (const o of [...this.sketchLine.children]) this.free(o as THREE.Line); if (this.sketch.length) { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...this.sketch, this.sketch[0]]), new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false })), p = this.dots(new Float32Array(this.sketch.flatMap(q => [q.x, q.y, q.z])), 8, 0xffd166, false); l.renderOrder = p.renderOrder = 4; this.sketchLine.add(l, p); } this.on.drawing(this.sketch.length); this.draw(); }
	finishSketch(): void { if (this.sketch.length < 3 || this.mode === "osm") return; const r = this.sketch.map(p => [p.x, p.y] as [number, number]), z = this.sketch[0].z + this.z0; this.cancelSketch(); this.on.drawn(r, z); }
	undoSketch(): boolean { if (!this.sketch.length) return false; this.sketch.pop(); this.drawSketch(); return true; }
	cancelSketch(): void { this.sketch = []; this.drawSketch(); }
}
export const kindOf = (m: EditMesh): Kind => classifyMesh(m).lod;
