// いくつかの点群と 3D Tiles を、同時に出す。globe.setSwarm に渡す（地図の Swarm の口は 1 つだけ）。
import type { Globe, Swarm } from "../src/globe.ts";
import type { CloudWish } from "./cloud.ts";
import { Cluster } from "./swarm.ts";
import type { CloudReport } from "./swarm.ts";

type Pick = Parameters<Swarm["pick"]>;
/** どれも宙や地図に重ねる物（veil）を持つ時は、先の 1 つだけを出す */
export class Bunch implements Swarm {
	private all: Swarm[] = [];
	private globe: Globe;
	constructor(globe: Globe) {
		this.globe = globe;
	}
	has(s: Swarm): boolean {
		return this.all.includes(s);
	}
	add(s: Swarm): void {
		this.all.push(s);
		this.globe.redraw();
	}
	/** 外して、片付ける */
	drop(s: Swarm): void {
		this.all = this.all.filter((a) => a !== s);
		s.destroy();
		this.globe.redraw();
	}
	pick(...a: Pick): ReturnType<Swarm["pick"]> {
		return this.all.flatMap((s) => s.pick(...a));
	}
	get posed(): NonNullable<Swarm["posed"]> {
		return this.all.flatMap((s) => s.posed ?? []);
	}
	get veil(): Swarm["veil"] {
		return this.all.map((s) => s.veil).find((v) => v);
	}
	get busy(): boolean {
		return this.all.some((s) => s.busy);
	}
	get credit(): string | undefined {
		return [...new Set(this.all.flatMap((s) => s.credit || []))].join(" · ") || undefined;
	}
	destroy(): void {
		for (const s of this.all) s.destroy();
		this.all = [];
	}
}

/** URL の点群（LAS・LAZ・COPC・それが入った ZIP）を開く。signal で読むのをやめる */
export function openCloud(
	globe: Globe,
	url: string,
	wish: CloudWish,
	{
		small = false,
		credit = undefined as string | undefined,
		progress = (_: number): void => {},
		signal = undefined as AbortSignal | undefined,
	} = {},
): Promise<Cluster> {
	const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
	return new Promise<Cluster>((ok, no) => {
		signal?.addEventListener("abort", () => no(signal.reason));
		w.onmessage = ({
			data: m,
		}: MessageEvent<CloudReport | { type: "error"; message: string } | { type: "progress"; share: number }>) => {
			if (m.type === "error") return no(new Error(m.message));
			if (m.type === "progress") return progress(m.share);
			if (m.type !== "cloud" || signal?.aborted) return;
			const c = new Cluster(globe, w, m.info, m.root, small, credit);
			w.onmessage = ({ data }: MessageEvent<CloudReport>) => c.heard(data);
			w.onerror = (e) => console.warn(e.message);
			ok(c);
		};
		w.onerror = (e) => no(new Error(e.message));
		w.postMessage({ copc: url, cloud: wish });
	}).catch((e) => {
		w.terminate();
		throw e;
	});
}
