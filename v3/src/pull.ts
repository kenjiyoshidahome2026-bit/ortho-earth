// worker からの取り寄せ。"page:<名前>/<種類>/<住所>" は、頁のプログラムに頼む（maplibre/protocol.ts が答える）。それ以外は fetch のまま。
/** 頁との約束：頼み { id, type, url } → 答え { id, body } か { id, why } */
export interface Ask {
	id: string;
	type: string;
	url: string;
}
export interface Answer {
	id: string;
	/** null＝その所に絵が無い */ body?: ArrayBuffer | null;
	why?: string;
}
export const paged = (name: string, type: string, url: string): string => `page:${name}/${type}/${url}`;
let turn = 0;
export function pull(url: string, init?: RequestInit): Promise<Response> {
	const m = /^page:([^/]+)\/([^/]+)\/(.*)$/s.exec(url);
	if (!m) return fetch(url, init);
	const line = new BroadcastChannel(m[1]),
		id = `${performance.timeOrigin} ${Math.random()} ${++turn}`;
	return new Promise<Response>((ok, no) => {
		const end = setTimeout(() => {
			line.close();
			no(new Error("the page did not answer"));
		}, 60000);
		line.onmessage = ({ data }: MessageEvent<Answer & Partial<Ask>>) => {
			if (data.id !== id || data.url !== undefined) return;
			clearTimeout(end);
			line.close();
			if (data.why !== undefined) no(new Error(data.why));
			else ok(new Response(data.body ?? null, { status: data.body ? 200 : 204 }));
		};
		line.postMessage({ id, type: m[2], url: m[3] } satisfies Ask);
	});
}
