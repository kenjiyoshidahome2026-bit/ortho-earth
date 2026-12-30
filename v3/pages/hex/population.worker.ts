// 人口の六角形を読む・足し上げる・視点の周りを選ぶ（頁の操作を止めないよう、worker で）
import { Population } from "./population.ts";
import type { Cell } from "./population.ts";

export type Ask = { open: string } | { turn: number; res: number; lat: number; lon: number; cap: number };
export type Answer = { total: number; count: number; top: number } | { turn: number; cells: Cell[] } | { error: string };
let people: Population;
onmessage = async ({ data }: MessageEvent<Ask>): Promise<void> => {
	const say = (a: Answer): void => postMessage(a);
	try {
		if ("open" in data) {
			people = new Population(data.open);
			await people.open();
			say({ total: people.total, count: people.count, top: people.top });
		} else say({ turn: data.turn, cells: await people.around(data.res, data.lat, data.lon, data.cap) });
	} catch (e) {
		say({ error: (e as Error).message });
	}
};
