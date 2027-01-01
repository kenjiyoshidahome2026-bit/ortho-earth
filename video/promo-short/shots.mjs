// V3 の紹介（30 秒）。絵は 3 分版（promo）の場面から切り出す：clip＝場面、from＝切り出す頭の秒、speed＝早回し。
export default {
	size: [1920, 1080],
	fps: 60,
	music: "ambient",
	shots: [
		{ id: "dive", secs: 8.5, clip: { film: "promo", shot: "dive", from: 1, speed: 2 }, swap: { en: { shot: "dive-ny" } }, lines: [{ id: "dive.1", at: 0.4, until: 7.4 }] },
		{ id: "tower", secs: 4.5, clip: { film: "promo", shot: "tower", from: 1 }, swap: { en: { shot: "tower-ny" } }, lines: [{ id: "tower.1", at: 0.1, until: 4.4 }] },
		{ id: "equal", secs: 5.5, clip: { film: "promo", shot: "equal", from: 3 }, lines: [{ id: "equal.1", at: 0.2, until: 5.4 }] },
		{ id: "fuji", secs: 3, clip: { film: "promo", shot: "fuji", from: 2, speed: 1.5 }, lines: [{ id: "sky.1", at: 0.2, until: 5.8 }] },
		{ id: "saturn", secs: 3, clip: { film: "promo", shot: "saturn", from: 1 } },
		{
			id: "end",
			secs: 5.5,
			clip: { film: "promo", shot: "end", from: 10.4 },
			lockup: { at: 0.3, until: 5.5, url: "www.ortho-earth.com" },
			lines: [{ id: "end.1", at: 0.8, until: 5.2 }],
			credits: { at: 1, until: 5.5 },
		},
	],
};
