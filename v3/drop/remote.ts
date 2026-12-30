// URL で開くデータの門（V2 と同じ決まり）：https だけ（手元の試しは同じ置き場と localhost も）・gh:user/repo[@版]/道 は GitHub の生のファイル。
export function remote(spec: string, here: string): URL {
	const g = /^gh:([\w.-]+)\/([\w.-]+)(?:@([\w.-]+))?\/(.+)$/.exec(spec),
		base = new URL(here);
	if (g && [g[1], g[2], g[3] ?? "", ...g[4].split("/")].some((p) => p === "." || p === "..")) throw new Error("bad gh: path");
	const u = new URL(g ? `https://raw.githubusercontent.com/${g[1]}/${g[2]}/${g[3] ?? "HEAD"}/${g[4]}` : spec, base);
	if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.origin === base.origin || /^(localhost|127\.0\.0\.1)$/.test(u.hostname))))
		throw new Error("only https URLs can be opened");
	return u;
}
const last = (u: string): string => {
	const p = new URL(u).pathname.split("/").filter(Boolean).pop() ?? "";
	try {
		return decodeURIComponent(p);
	} catch {
		return p;
	}
};
export const nameOf = (u: string): string => last(u) || new URL(u).host;
/** 3D Tiles の tileset.json か、I3S の SceneServer */
export const treeKind = (u: string): "3dtiles" | "i3s" | null => {
	const p = new URL(u).pathname;
	return /\/SceneServer(\/|$)/i.test(p) ? "i3s" : /(^|\/)tileset[^/]*\.json$/i.test(p) ? "3dtiles" : null;
};
/** Zarr の根の URL */
export const isZarr = (u: string): boolean =>
	/\.zarr(\/|$)/i.test(new URL(u).pathname) || /\/(zarr\.json|\.zmetadata)$/.test(new URL(u).pathname);
/** V2 と同じ上限 */
const LARGEST = 256e6;
/** 1 つのファイルとして取ってくる。名前に種類が無ければ（…/data・…?f=geojson）、中身の頭で JSON か GeoPBF かを決める */
export async function download(url: string, kinds: RegExp, onShare: (n: number) => void): Promise<File> {
	const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const packed = !!r.headers.get("content-encoding"),
		total = packed ? 0 : Number(r.headers.get("content-length")) || 0,
		parts: BlobPart[] = [];
	let got = 0;
	if (total > LARGEST) {
		void r.body?.cancel();
		throw new Error("too large");
	}
	for (const w = r.body!.getReader(); ;) {
		const { done, value } = await w.read();
		if (done) break;
		parts.push(value as BlobPart);
		got += value.length;
		if (got > LARGEST) {
			void w.cancel();
			throw new Error("too large");
		}
		if (total) onShare(Math.min(1, got / total));
	}
	const body = new Blob(parts);
	let name = nameOf(url);
	if (!kinds.test(name)) {
		const h = (await body.slice(0, 64).text()).replace(/^\uFEFF/, "").trimStart()[0];
		name += h === "{" || h === "[" ? ".geojson" : ".geopbf";
	}
	return new File([body], name);
}
