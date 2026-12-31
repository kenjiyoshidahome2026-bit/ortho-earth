// 速さを測る（?bench=1）：決まった場面を順に開き、決まった動きを秒数だけ続けて、コマの数と間を数える。
// 実機（M1・Android など）で、変更の前と後を同じ道で比べるための物。使う人だけが読む（app/main.ts）。
// 結果は画面の表と、コンソールの JSON（window.benched にも残す）。?bench=<秒> で 1 場面の秒数を変える（既定 6）。
import "./bench.css";
import type { Globe, View } from "../src/globe.ts";

interface Scene {
	name: string;
	at: View;
	/** 1 秒あたりの動き：東へ（m）・回す（度）・寄る（zoom） */ east?: number;
	turn?: number;
	zoom?: number;
	/** 太陽光を入れた時の時刻（UTC）。無ければ太陽光を切る */ time?: string;
	windows?: boolean;
}
/** 場面は、足しても順を変えても良いが、名前を変えると前の結果と比べられない */
const SCENES: Scene[] = [
	{ name: "world-spin", at: { lon: 139, lat: 30, zoom: 2.2, pitch: 0, bearing: 0 }, east: 1.2e6, time: "2026-06-21T03:00:00Z" },
	{ name: "japan-pan", at: { lon: 137.5, lat: 36, zoom: 6.5, pitch: 0, bearing: 0 }, east: 40000 },
	{ name: "fuji-turn", at: { lon: 138.727, lat: 35.361, zoom: 11.5, pitch: 62, bearing: 0 }, turn: 20 },
	{ name: "fuji-shadow", at: { lon: 138.727, lat: 35.361, zoom: 11.5, pitch: 62, bearing: 0 }, turn: 20, time: "2026-12-20T22:30:00Z" },
	{ name: "tokyo-plan", at: { lon: 139.7671, lat: 35.6812, zoom: 15.5, pitch: 0, bearing: 0 }, east: 250 },
	{ name: "tokyo-pan", at: { lon: 139.7671, lat: 35.6812, zoom: 17, pitch: 60, bearing: 0 }, east: 120 },
	{ name: "tokyo-turn", at: { lon: 139.7671, lat: 35.6812, zoom: 16.5, pitch: 70, bearing: 0 }, turn: 25 },
	{ name: "tokyo-shadow", at: { lon: 139.7671, lat: 35.6812, zoom: 17, pitch: 60, bearing: 0 }, east: 120, time: "2026-06-21T22:30:00Z" },
	{
		name: "tokyo-night",
		at: { lon: 139.7671, lat: 35.6812, zoom: 16.5, pitch: 60, bearing: 0 },
		east: 120,
		time: "2026-06-21T12:00:00Z",
		windows: true,
	},
	{ name: "zoom-in", at: { lon: 139.7671, lat: 35.6812, zoom: 9, pitch: 0, bearing: 0 }, zoom: 1.2 },
];
export interface Row {
	name: string;
	/** 平均の fps */ fps: number;
	/** 遅い方から 5% 目のコマの間（ms） */ slow: number;
	/** いちばん長い間（ms） */ worst: number;
	frames: number;
	/** GPU の 1 コマ（ms・ならし）・解像度の倍率・読んだタイルの量（MB）は、場面の終わりの値 */ gpuMs: number;
	scale: number;
	/** 影をきれいに描いたか */ rich: boolean;
	megabytes: number;
	/** 動き始めた時に、まだ読んでいたタイル */ loading: number;
}
export interface Report {
	at: string;
	agent: string;
	width: number;
	height: number;
	pixelRatio: number;
	lite: boolean;
	seconds: number;
	rows: Row[];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
	frame = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
/** 1 場面：開いて揃うのを待ち、seconds 秒だけ動かして数える */
async function run(globe: Globe, s: Scene, seconds: number): Promise<Row> {
	globe.setLight(!!s.time);
	globe.setTime(s.time ? Date.parse(s.time) : null);
	globe.setWindows(!!s.windows);
	globe.jumpTo(s.at, "earth");
	await globe.ready(() => {}, 30000, 4000);
	await sleep(1500);
	const loading = globe.stats.loading;
	const gaps: number[] = [];
	let last = 0;
	const off = globe.on("frame", () => {
		const now = performance.now();
		if (last) gaps.push(now - last);
		last = now;
	});
	const t0 = await frame(),
		per = 360 / (2 * Math.PI * 6378137 * Math.cos((s.at.lat * Math.PI) / 180)); // 東へ 1 m の経度
	for (let now = t0; now - t0 < seconds * 1000; now = await frame()) {
		const t = (now - t0) / 1000;
		globe.jumpTo({
			...s.at,
			lon: s.at.lon + (s.east ?? 0) * per * t,
			bearing: (s.at.bearing + (s.turn ?? 0) * t) % 360,
			zoom: s.at.zoom + (s.zoom ?? 0) * t,
		});
	}
	off();
	const { gpuMs, scale, rich, megabytes } = globe.stats,
		sorted = [...gaps].sort((a, b) => a - b),
		sum = gaps.reduce((a, b) => a + b, 0);
	return {
		name: s.name,
		fps: gaps.length ? +((gaps.length * 1000) / sum).toFixed(1) : 0,
		slow: +(sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(1),
		worst: +(sorted.at(-1) ?? 0).toFixed(1),
		frames: gaps.length,
		gpuMs,
		scale,
		rich,
		megabytes: Math.round(megabytes),
		loading,
	};
}
/** 全部の場面を走らせ、結果を box に表で出す */
export async function bench(globe: Globe, box: HTMLElement, seconds: number, lang: string): Promise<Report> {
	const ja = lang === "ja",
		rows: Row[] = [],
		before = { view: globe.view, light: globe.light, time: globe.live ? null : globe.time, windows: globe.windows },
		make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
			const e = document.createElement(tag);
			e.textContent = text;
			return e;
		};
	box.className = "bench";
	box.hidden = false;
	const head = make("p");
	box.replaceChildren(head);
	for (const [i, s] of SCENES.entries()) {
		head.textContent = `${ja ? "速さを測っています" : "Measuring"} ${i + 1}/${SCENES.length}: ${s.name}`;
		rows.push(await run(globe, s, seconds));
	}
	globe.setLight(before.light);
	globe.setTime(before.time);
	globe.setWindows(before.windows);
	globe.jumpTo(before.view, "earth");
	const report: Report = {
		at: new Date().toISOString(),
		agent: navigator.userAgent,
		width: innerWidth,
		height: innerHeight,
		pixelRatio: devicePixelRatio,
		lite: globe.lite,
		seconds,
		rows,
	};
	const table = make("table"),
		cols: [keyof Row, string][] = [
			["name", ja ? "場面" : "scene"],
			["fps", "fps"],
			["slow", ja ? "遅い 5%（ms）" : "slow 5% (ms)"],
			["worst", ja ? "最長（ms）" : "worst (ms)"],
			["gpuMs", "GPU (ms)"],
			["scale", ja ? "解像度" : "scale"],
			["rich", ja ? "きれいな影" : "fine shadows"],
			["megabytes", "MB"],
			["loading", ja ? "読み残し" : "loading"],
		];
	const line = (cells: string[], tag: "th" | "td"): HTMLElement => {
		const tr = make("tr");
		tr.append(...cells.map((c) => make(tag, c)));
		return tr;
	};
	table.append(
		line(
			cols.map((c) => c[1]),
			"th",
		),
		...rows.map((r) =>
			line(
				cols.map(([k]) => String(r[k])),
				"td",
			),
		),
	);
	head.textContent = `${ja ? "速さ" : "Speed"}: ${innerWidth}×${innerHeight} @${devicePixelRatio}${globe.lite ? (ja ? "・低スペックモード" : ", low-spec mode") : ""}`;
	const copy = make("button", ja ? "結果をコピー" : "Copy the result"),
		shut = make("button", ja ? "閉じる" : "Close");
	copy.type = shut.type = "button";
	copy.onclick = () =>
		void navigator.clipboard.writeText(JSON.stringify(report)).then(
			() => {
				copy.textContent = ja ? "コピーしました" : "Copied";
			},
			() => {
				copy.textContent = ja ? "コピーできませんでした（コンソールに在ります）" : "Could not copy (it is in the console)";
			},
		);
	shut.onclick = () => {
		box.hidden = true;
		box.replaceChildren();
	};
	box.append(table, copy, shut);
	console.log("[bench]", JSON.stringify(report));
	(window as unknown as { benched: Report }).benched = report;
	return report;
}
