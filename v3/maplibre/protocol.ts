// addProtocol と transformRequest：タイルや style を取る前に、頁のプログラムを通す。タイルは worker が読むので、そこからの頼み（src/pull.ts）に、ここで答える。
import { paged } from "../src/pull.ts";
import type { Answer, Ask } from "../src/pull.ts";
import type { SourceSpec } from "./map.ts";

export interface RequestParameters {
	url: string;
	type?: string;
	headers?: Record<string, string>;
	[key: string]: unknown;
}
export type ProtocolHandler = (r: RequestParameters, abort: AbortController) => Promise<{ data: unknown }>;
export type TransformRequest = (url: string, kind?: string) => RequestParameters | undefined | void;

const protocols = new Map<string, ProtocolHandler>();
export const addProtocol = (name: string, fn: ProtocolHandler): void => void protocols.set(name, fn);
export const removeProtocol = (name: string): void => void protocols.delete(name);
const handler = (url: string): ProtocolHandler | undefined => protocols.get(/^([\w+.-]+):/.exec(url)?.[1] ?? "");

/** 絵で返ってきた物も、バイトの列にそろえる */
async function bytes(data: unknown): Promise<ArrayBuffer | null> {
	if (data === null || data === undefined) return null;
	if (data instanceof ArrayBuffer) return data.byteLength ? data : null;
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer;
	if (data instanceof Blob) return data.arrayBuffer();
	const im = data as ImageBitmap | ImageData,
		c = new OffscreenCanvas(im.width, im.height),
		g = c.getContext("2d")!;
	if (im instanceof ImageData) g.putImageData(im, 0, 0);
	else g.drawImage(im, 0, 0);
	return (await c.convertToBlob()).arrayBuffer();
}
/** 地図 1 つの取り寄せ口 */
export class Desk {
	private name = `maplibre ${performance.now()} ${Math.random()}`;
	private line: BroadcastChannel | null = null;
	transform: TransformRequest | null = null;
	/** 1 つ読む。type＝json・arrayBuffer・image、kind＝transformRequest へ渡す種類の名 */
	async read(url: string, type: string, kind: string): Promise<unknown> {
		const r = { ...(this.transform?.(url, kind) ?? { url }), type } as RequestParameters,
			fn = handler(r.url);
		if (fn) return (await fn(r, new AbortController())).data;
		const a = await fetch(r.url, { credentials: (r.credentials as RequestCredentials) ?? "omit", headers: r.headers });
		if (a.status === 204 || (type !== "json" && (a.status === 404 || a.status === 410))) return null;
		if (!a.ok) throw new Error(`HTTP ${a.status} for ${r.url}`);
		return type === "json" ? a.json() : a.arrayBuffer();
	}
	json<T>(url: string, kind: string): Promise<T> {
		return this.read(url, "json", kind).then((d) =>
			d instanceof ArrayBuffer || ArrayBuffer.isView(d) ? JSON.parse(new TextDecoder().decode(d as ArrayBuffer)) : d,
		) as Promise<T>;
	}
	/** 頁のプログラムを通す源なら、worker がここへ頼む住所に替える。通さない源はそのまま */
	async source(s: SourceSpec, base: string): Promise<SourceSpec> {
		const type = s.type === "vector" ? "arrayBuffer" : "image",
			from = s.url as string | undefined;
		if (s.type === "geojson" || (!this.transform && ![from, ...((s.tiles as string[]) ?? [])].some((u) => u && this.owns(u)))) return s;
		let t = s;
		if (from && !(s.tiles as string[])?.length) {
			if (/^pmtiles:/.test(from) && !this.transform) return s; // V3 が自分で読める
			const at = handler(from) ? from : new URL(from, base).href,
				{ url: _, ...own } = s,
				read = await this.json<Record<string, unknown>>(at, "Source");
			t = {
				...read,
				...own,
				tiles: ((read.tiles as string[]) ?? []).map((u) => (handler(u) ? u : new URL(u, at).href)),
			} as SourceSpec;
		}
		this.listen();
		return {
			...t,
			tiles: ((t.tiles as string[]) ?? []).map((u) => paged(this.name, type, u.replace(/%7B/gi, "{").replace(/%7D/gi, "}"))),
		};
	}
	private owns(u: string): boolean {
		return !!handler(u) && !/^pmtiles:/.test(u);
	}
	private listen(): void {
		if (this.line) return;
		const line = (this.line = new BroadcastChannel(this.name));
		line.onmessage = ({ data }: MessageEvent<Ask & Answer>) => {
			if (data.url === undefined) return;
			this.read(data.url, data.type, "Tile")
				.then(bytes)
				.then(
					(body): Answer => ({ id: data.id, body }),
					(e: Error): Answer => ({ id: data.id, why: String(e?.message ?? e) }),
				)
				.then((a) => this.line?.postMessage(a));
		};
	}
	close(): void {
		this.line?.close();
		this.line = null;
	}
}
