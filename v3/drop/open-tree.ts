// 3D Tiles・I3S・円盤の束を、頁のプログラムから開く。worker は Tileset が持ち、Tileset を捨てると止まる。
import type { Globe, Swarm } from "../src/globe.ts";
import { lookOf } from "./grid.ts";
import { Tileset } from "./tileset.ts";
import type { TreeReport } from "./tileset.ts";
import type { TreeAsk } from "./tree.ts";

export function openTree(
	globe: Globe,
	ask: TreeAsk,
	{ small = false, lang = "en", credit = undefined as string | undefined } = {},
): Promise<Tileset> {
	const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
	return new Promise<Tileset>((ok, no) => {
		w.onmessage = ({ data: m }: MessageEvent<TreeReport | { type: "error"; message: string }>) => {
			if (m.type === "error") return no(new Error(m.message));
			if (m.type !== "tree") return;
			const set = new Tileset(globe, w, m.info, m.first, small, lookOf(new URLSearchParams()), lang, credit);
			w.onmessage = ({ data }: MessageEvent<TreeReport>) => set.heard(data);
			w.onerror = (e) => console.warn(e.message);
			ok(set);
		};
		w.onerror = (e) => no(new Error(e.message));
		w.postMessage(ask);
	}).catch((e) => {
		w.terminate();
		throw e;
	});
}
/** 次の束の絵が揃うまで、前の束を出しておく。globe.setSwarm に渡す */
export class Relay implements Swarm {
	private now: Tileset | null = null;
	private next: Tileset | null = null;
	/** 隠している間は、読み足しもしない */ on = true;
	/** 出す束を替える */
	use(t: Tileset): void {
		this.next?.destroy();
		if (this.now) this.next = t;
		else this.now = t;
	}
	get shown(): Tileset | null {
		return this.on ? this.now : null;
	}
	get posed(): Tileset["posed"] {
		return this.shown?.posed ?? [];
	}
	get veil(): Tileset["veil"] {
		return this.shown?.veil;
	}
	get busy(): boolean {
		return this.on && !!(this.now?.busy || this.next?.busy);
	}
	get credit(): string {
		return this.now?.credit ?? "";
	}
	pick(...a: Parameters<Tileset["pick"]>): ReturnType<Tileset["pick"]> {
		if (!this.on) return [];
		if (this.next) {
			this.next.pick(...a);
			if (this.next.settled) {
				this.now?.destroy();
				this.now = this.next;
				this.next = null;
			}
		}
		return this.now?.pick(...a) ?? [];
	}
	destroy(): void {
		this.now?.destroy();
		this.next?.destroy();
		this.now = this.next = null;
	}
}
