// 点群の、どの節を描くかを選ぶ（頁の側）。画面で点の間が広い節から順に、予算まで。読むのは worker（cloud.ts）。選び方は v2 と同じ。
import { along, dot, frameAt, len, sub, unit } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";
import type { Eye } from "../src/camera.ts";
import type { PointMesh, Speck } from "../src/gpu.ts";
import type { Globe, Swarm } from "../src/globe.ts";
import type { SplatMesh, SplatVeil } from "./splat-draw.ts";
import type { CloudInfo, Node, Page, Specks } from "./cloud.ts";
import type { CopcPage } from "@ortho-earth/tile-formats/las";

/** 頁 → worker：節や目録の頁を頼む・取り消す */
export type CloudAsk =
	{ cloud: "node"; id: string; node: Node } | { cloud: "page"; id: string; page: CopcPage } | { cloud: "drop"; id: string };
/** worker → 頁 */
export type CloudReport =
	| { type: "cloud"; info: CloudInfo; root: Page }
	| { type: "specks"; id: string; specks: Specks }
	| { type: "page"; id: string; page: Page }
	| { type: "lost"; id: string; why: string | null };
interface Held {
	node: Node;
	state: "none" | "asked" | "here" | "lost";
	mesh?: PointMesh;
	ground?: Float64Array | null;
	used: number;
}

export class Cluster implements Swarm {
	readonly info: CloudInfo;
	readonly credit: string | undefined;
	private held = new Map<string, Held>();
	private pages = new Map<string, { page: CopcPage; asked: boolean }>();
	private worker: Worker;
	private globe: Globe;
	private most: number;
	private gap: number;
	private asked = 0;
	private loaded = 0;
	private turn = 0;
	private key = "";
	private shown: Held[] = [];
	private lift = 0;
	private leveled = -Infinity;
	constructor(globe: Globe, worker: Worker, info: CloudInfo, root: Page, small: boolean, credit?: string) {
		this.globe = globe;
		this.worker = worker;
		this.info = info;
		this.credit = credit;
		this.most = small ? 2e6 : 6e6;
		this.gap = small ? 3 : 2;
		this.add(root);
	}
	/** まだ読んでいる物がある */
	get busy(): boolean {
		return this.asked > 0;
	}
	/** 描いている点の数 */
	get points(): number {
		return this.shown.reduce((s, h) => s + h.node.count, 0);
	}
	private add(p: Page): void {
		for (const node of p.nodes) this.held.set(node.key.join("-"), { node, state: "none", used: 0 });
		for (const page of p.pages) this.pages.set(page.key.join("-"), { page, asked: false });
	}
	private ask(m: CloudAsk): void {
		this.worker.postMessage(m);
	}
	/** worker の答え */
	heard(m: CloudReport): void {
		if (m.type === "cloud") return;
		this.asked--;
		this.key = "";
		if (m.type === "page") this.add(m.page);
		else if (m.type === "specks") {
			const h = this.held.get(m.id)!,
				s = m.specks;
			h.state = "here";
			h.mesh = this.globe.addPoints(s.center, s.data, s.count, h.node.gap);
			h.ground = s.ground;
			this.loaded += s.count;
		} else {
			const h = this.held.get(m.id);
			if (h) h.state = m.why ? "lost" : "none";
			if (m.why) console.warn(`${this.info.name}: ${m.why}`);
		}
		this.globe.redraw();
	}
	pick(eye: Eye, now: number): Speck[] {
		if (this.info.ground && now - this.leveled > 500) {
			this.leveled = now;
			this.level();
		}
		const key = [...eye.pos, ...eye.fwd, eye.w, eye.h, this.lift].join();
		if (key !== this.key) {
			this.key = key;
			this.choose(eye);
		}
		return this.shown.map((h) => ({
			mesh: h.mesh!,
			center: this.lift ? along(h.mesh!.center, unit(h.mesh!.center), this.lift) : h.mesh!.center,
		}));
	}
	/** 高さが標高でない点群：地面の点と、地図の地面との差の真ん中の値だけ上げる */
	private level(): void {
		const off: number[] = [];
		for (const h of this.held.values())
			if (h.ground && h.node.key[0] < 3)
				for (let i = 0; i < h.ground.length && off.length < 1200; i += 3) {
					const g = this.globe.heightAt([h.ground[i], h.ground[i + 1]]);
					if (g !== null) off.push(g - h.ground[i + 2]);
				}
		if (!off.length) return;
		const v = off.sort((a, b) => a - b)[off.length >> 1];
		if (Math.abs(v - this.lift) > 0.1) this.lift = v;
	}
	private choose(eye: Eye): void {
		const tx = eye.w / 2 / eye.focal,
			ty = eye.h / 2 / eye.focal,
			{ fwd: f, right: r, up: u } = eye,
			sides = [along(r, f, tx), along([-r[0], -r[1], -r[2]], f, tx), along(u, f, ty), along([-u[0], -u[1], -u[2]], f, ty)].map(unit),
			far = Math.sqrt(Math.max(0, len(eye.pos) ** 2 - 6.35e6 ** 2)) + 4e5,
			turn = ++this.turn;
		// 点の間が画面で広い順（大きい順の並び）
		const queue: { h: Held; px: number }[] = [],
			push = (h: Held): void => {
				const { c, r, gap } = h.node,
					o = sub(this.lift ? along(c, unit(c), this.lift) : c, eye.pos),
					d = Math.max(1, len(o) - r);
				if (d > far || sides.some((n) => dot(n, o) < -r)) return;
				const px = (gap * eye.focal) / d;
				let a = 0,
					b = queue.length;
				while (a < b) {
					const m = (a + b) >> 1;
					if (queue[m].px > px) b = m;
					else a = m + 1;
				}
				queue.splice(a, 0, { h, px });
			};
		const root = this.held.get("0-0-0-0"),
			want: Held[] = [];
		if (root) push(root);
		this.shown = [];
		let left = this.most;
		while (queue.length) {
			const { h, px } = queue.pop()!,
				{
					key: [d, x, y, z],
					count,
				} = h.node;
			if (count > left) break;
			left -= count;
			h.used = turn;
			if (h.state === "here") this.shown.push(h);
			else if (h.state === "none") want.push(h);
			if (px <= this.gap) continue;
			for (let i = 0; i < 8; i++) {
				const id = [d + 1, 2 * x + (i & 1), 2 * y + ((i >> 1) & 1), 2 * z + (i >> 2)].join("-"),
					c = this.held.get(id),
					p = this.pages.get(id);
				if (c) push(c);
				else if (p && !p.asked) {
					p.asked = true;
					this.asked++;
					this.ask({ cloud: "page", id, page: p.page });
				}
			}
		}
		for (const [id, h] of this.held) if (h.state === "asked" && h.used !== turn) this.ask({ cloud: "drop", id }); // 画面を外れた
		for (const h of want) {
			if (this.asked >= 12) break;
			h.state = "asked";
			this.asked++;
			this.ask({ cloud: "node", id: h.node.key.join("-"), node: h.node });
		}
		if (this.loaded > this.most * 1.2)
			for (const h of [...this.held.values()].filter((h) => h.state === "here" && h.used !== turn).sort((a, b) => a.used - b.used)) {
				if (this.loaded <= this.most) break;
				this.loaded -= h.node.count;
				h.mesh!.destroy();
				h.mesh = undefined;
				h.state = "none";
			}
	}
	destroy(): void {
		this.worker.terminate();
		for (const h of this.held.values()) h.mesh?.destroy();
		this.held.clear();
		this.shown = [];
	}
}
/** 開いた Gaussian splat 1 つ。地図の地面の高さに付いていく */
export class Splat implements Swarm {
	readonly veil: SplatVeil;
	readonly credit: string | undefined;
	readonly busy = false;
	private mesh: SplatMesh;
	private at: LonLat;
	private globe: Globe;
	constructor(globe: Globe, veil: SplatVeil, mesh: SplatMesh, at: LonLat, credit?: string) {
		this.globe = globe;
		this.veil = veil;
		this.mesh = mesh;
		this.at = at;
		this.credit = credit;
	}
	pick(): Speck[] {
		const { center } = this.mesh;
		this.veil.shown = [{ mesh: this.mesh, center: along(center, frameAt(...this.at).u, this.globe.heightAt(this.at) ?? 0) }];
		return [];
	}
	destroy(): void {
		this.veil.destroy();
	}
}
