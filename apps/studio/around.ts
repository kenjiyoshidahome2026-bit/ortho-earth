// まわりの升の見せ方：OSM の時は 9 枚の地図を並べ、3D の時は辺の先を指す 4 つの三角を画面の縁に出す
import * as THREE from "three/webgpu";
import type { Neighbour, TileFrame } from "@ortho-earth/bldgedit";

const PLAIN = 0x47525d, HERE = 0x2f6fed, EDITED = 0x1f9d63, LINE = 0x6c7f9c;
interface Sheet { npix: number; face: THREE.Mesh; rim: THREE.Mesh | null; here: boolean; frame: TileFrame }

/** 真ん中の升と、まわりの升の地図。真ん中の升の東・北 m に、平らに並べる */
export class MapSheet extends THREE.Group {
	private sheets: Sheet[] = []; private lit: number | null = null; private home!: TileFrame;
	/** 並べた全部の外枠 [西, 南, 東, 北]（m） */
	box: [number, number, number, number] = [0, 0, 0, 0];
	setCells(home: TileFrame, around: readonly Neighbour[]): void {
		for (const s of this.sheets) { drop(s.face); if (s.rim) drop(s.rim); } this.clear(); this.sheets = []; this.lit = null; this.home = home; this.box = [Infinity, Infinity, -Infinity, -Infinity];
		for (const frame of [...around.map(n => n.frame), home]) {
			const N = 12, pos: number[] = [], uv: number[] = [], idx: number[] = [];
			for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const [e, n] = this.at(frame, i / N, j / N); pos.push(e, n, 0); uv.push(i / N, j / N); this.box = [Math.min(this.box[0], e), Math.min(this.box[1], n), Math.max(this.box[2], e), Math.max(this.box[3], n)]; if (i < N && j < N) { const a = j * (N + 1) + i; idx.push(a, a + 1, a + N + 2, a, a + N + 2, a + N + 1); } }
			const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
			const face = new THREE.Mesh(g, flat({ color: PLAIN })); face.userData.npix = frame.npix; this.add(face); this.sheets.push({ npix: frame.npix, face, rim: null, here: frame === home, frame });
		}
		this.mark(new Set());
	}
	/** 升の中の座標 → 真ん中の升の東・北 m */
	private at(f: TileFrame, x: number, y: number): [number, number] { const p = f.toLocal(x, y); return f === this.home ? p : this.home.fromLonLat(...f.toLonLat(...p)); }
	/** 地図の絵を貼る（升の枠にちょうど合う絵） */
	paint(npix: number, canvas: HTMLCanvasElement): void { const s = this.sheets.find(x => x.npix === npix); if (!s) return; const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; free(s.face.material as THREE.MeshBasicMaterial); s.face.material = flat({ map: t }); this.light(this.lit); }
	/** 枠の色：今の升は青・編集のある升は緑 */
	mark(edited: ReadonlySet<number>): void {
		for (const s of this.sheets) {
			if (s.rim) drop(s.rim); const w = (s.here || edited.has(s.npix) ? 26 : 5) / 1590, idx: number[] = [], pos: number[] = [];
			for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) pos.push(...this.at(s.frame, x, y), 0, ...this.at(s.frame, x ? 1 - w : w, y ? 1 - w : w), 0);
			for (let k = 0; k < 4; k++) { const a = 2 * k, b = 2 * ((k + 1) % 4); idx.push(a, b, b + 1, a, b + 1, a + 1); }
			const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); s.rim = new THREE.Mesh(g, flat({ color: s.here ? HERE : edited.has(s.npix) ? EDITED : LINE })); s.rim.renderOrder = 1; this.add(s.rim);
		}
	}
	/** 指している隣の升を、少し暗くして示す */
	light(npix: number | null): void { this.lit = npix; for (const s of this.sheets) { const m = s.face.material as THREE.MeshBasicMaterial; m.color.set(m.map ? 0xffffff : PLAIN); if (s.npix === npix) m.color.multiplyScalar(0.8); } }
	/** 指した隣の升（真ん中と外は null） */
	hit(ray: THREE.Raycaster): number | null { const h = ray.intersectObjects(this.sheets.map(s => s.face), false)[0], s = h && this.sheets.find(x => x.face === h.object); return s && !s.here ? s.npix : null; }
}
const flat = (o: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ ...o, side: THREE.DoubleSide, depthTest: false, depthWrite: false, fog: false });
const free = (m: THREE.MeshBasicMaterial): void => { m.map?.dispose(); m.dispose(); };
const drop = (m: THREE.Mesh): void => { m.removeFromParent(); m.geometry.dispose(); free(m.material as THREE.MeshBasicMaterial); };

export interface Arrow { npix: number; label: string; /** 辺の向き（北＝0・東＝90 の度） */ azimuth: number; edited: boolean }
/** 画面の縁に置く三角のボタン。見ている向きに合わせて縁を回る＝寄っていても、いつでも押せる */
export class Arrows {
	private list: { a: Arrow; b: HTMLButtonElement }[] = []; private host: HTMLElement; private go: (npix: number) => void; private hover: (label: string | null) => void;
	constructor(host: HTMLElement, go: (npix: number) => void, hover: (label: string | null) => void) { this.host = host; this.go = go; this.hover = hover; }
	set(list: readonly Arrow[]): void {
		this.host.replaceChildren(); this.list = list.map(a => {
			const b = document.createElement("button"); b.type = "button"; b.dataset.npix = String(a.npix); b.className = a.edited ? "arrow edited" : "arrow"; b.setAttribute("aria-label", a.label); b.append(document.createElement("i"));
			b.onclick = () => this.go(a.npix); b.onpointerenter = b.onfocus = () => this.hover(a.label); b.onpointerleave = b.onblur = () => this.hover(null); this.host.append(b); return { a, b };
		});
	}
	/** heading＝画面の上が指す方角（度）・top＝道具の帯の下端（px） */
	place(heading: number, top: number): void {
		const w = this.host.clientWidth, h = this.host.clientHeight; if (!w || !h) return; const y0 = top + 34, y1 = h - 72, cx = w / 2, cy = (y0 + y1) / 2, hw = Math.max(40, w / 2 - 38), hh = Math.max(40, (y1 - y0) / 2);
		for (const { a, b } of this.list) { const t = (a.azimuth - heading) * Math.PI / 180, x = Math.sin(t), y = -Math.cos(t), k = Math.min(hw / Math.max(1e-6, Math.abs(x)), hh / Math.max(1e-6, Math.abs(y))); b.style.transform = `translate(${(cx + x * k).toFixed(1)}px, ${(cy + y * k).toFixed(1)}px) translate(-50%, -50%)`; (b.firstChild as HTMLElement).style.transform = `rotate(${(t * 180 / Math.PI).toFixed(1)}deg)`; }
	}
}
