// V3 の紹介（3 分）。言葉は words/<言語>.json。秒は全言語で同じ。
// keys＝カメラ（at 秒に view。書き方は V3 の URL の # の後ろ）。lines・heads＝字幕の行と見出しの、場面の頭からの秒。
const light = { ridge: "1" };
export default {
	size: [1920, 1080],
	fps: 60,
	music: "ambient",
	shots: [
		{
			id: "dawn",
			swap: { en: { shot: "dawn-ny" } },
			secs: 10,
			query: light,
			soft: 0.1,
			keys: [
				{ at: 0, view: "2.15/10/172", time: "2026-12-31T19:40:00Z" },
				{ at: 10, view: "2.7/18/156", time: "2026-12-31T21:20:00Z" },
			],
			lockup: { at: 1.6, until: 9.2 },
			lines: [{ id: "dawn.1", at: 3.2, until: 9.4 }],
		},
		{
			id: "dive",
			swap: { en: { shot: "dive-ny" } },
			secs: 18,
			soft: 0.12,
			keys: [
				{ at: 0, view: "2.7/22/152", time: "2026-12-31T23:00:00Z" },
				{ at: 14, view: "15.5/35.6586/139.7454/30t/0r", time: "2026-12-31T23:40:00Z", soft: 0.12 },
				{ at: 18, view: "16.3/35.6586/139.7454/66t/40r", time: "2026-12-31T23:50:00Z", soft: 0.35 },
			],
			lines: [
				{ id: "dive.1", at: 1, until: 7.6 },
				{ id: "dive.2", at: 9, until: 15 },
			],
		},
		{
			id: "tower",
			swap: { en: { shot: "tower-ny" } },
			secs: 12,
			soft: 0.08,
			keys: [
				{ at: 0, view: "17.0/35.6592/139.7454/68t/-20r", time: "2027-01-01T00:30:00Z" },
				{ at: 12, view: "17.3/35.6592/139.7454/72t/60r", time: "2027-01-01T01:10:00Z" },
			],
			heads: [{ id: "buildings", at: 0.6, until: 6.5 }],
			lines: [{ id: "tower.1", at: 1, until: 8 }],
		},
		{
			id: "newyork",
			swap: { en: { shot: "tower", from: 3 } },
			secs: 4,
			soft: 0,
			keys: [
				{ at: 0, view: "16.61/40.7067/-74.0118/71.5t/4r", time: "2026-06-21T13:00:00Z" },
				{ at: 4, view: "16.67/40.7070/-74.0115/71.5t/18r", time: "2026-06-21T13:20:00Z" },
			],
			lines: [{ id: "cities.1", at: 0.4, until: 9 }],
		},
		{
			id: "amsterdam",
			secs: 4,
			soft: 0,
			keys: [
				{ at: 0, view: "16.5/52.3727/4.8910/64t/-20r", time: "2026-06-21T07:00:00Z" },
				{ at: 4, view: "16.6/52.3735/4.8930/64t/-8r", time: "2026-06-21T07:20:00Z" },
			],
		},
		{
			id: "hongkong",
			secs: 4,
			soft: 0,
			keys: [
				{ at: 0, view: "16.6/22.2830/114.1585/70t/190r", time: "2026-06-21T00:30:00Z" },
				{ at: 4, view: "16.7/22.2823/114.1589/70t/200r", time: "2026-06-21T00:50:00Z" },
			],
		},
		{
			id: "equal",
			secs: 16,
			query: { light: "0" },
			soft: 0.1,
			grid: { order: 2, from: 0.5, alpha: 0.75 },
			keys: [
				{ at: 0, view: "2.75/12/150" },
				{ at: 16, view: "2.85/30/20", soft: 0.1 },
			],
			heads: [{ id: "equal", at: 0.8, until: 8 }],
			lines: [
				{ id: "equal.1", at: 1, until: 8.2 },
				{ id: "equal.2", at: 8.5, until: 15.8 },
			],
		},
		{
			id: "flat",
			secs: 8,
			query: { light: "0", sat: "1" },
			direct: true,
			grid: { order: 2, from: 3.2, alpha: 0.75 },
			soft: 0,
			keys: [
				{ at: 0, view: "1.5/0/20" },
				{ at: 8, view: "1.5/0/10" },
			],
			// 地球が開いて、平らな世界地図になる（src/globe.ts の setFlat と同じ動き）
			each: (globe, t) => {
				const x = Math.min(1, Math.max(0, (t - 0.8) / 4.2)),
					k = x * x * x * (x * (6 * x - 15) + 10);
				globe.flat_ = true;
				globe.cam.flat = Math.max(1e-6, k);
			},
			lines: [{ id: "flat.1", at: 1, until: 7.4 }],
		},
		{
			id: "fuji",
			secs: 14,
			soft: 0.08,
			query: light,
			keys: [
				{ at: 0, view: "12.5/35.3610/138.7270/73t/-35r", time: "2026-12-31T22:00:00Z" },
				{ at: 14, view: "12.7/35.3610/138.7270/73t/25r", time: "2026-12-31T23:50:00Z" },
			],
			heads: [{ id: "light", at: 0.8, until: 7 }],
			lines: [{ id: "fuji.1", at: 1.6, until: 13 }],
		},
		{
			id: "dusk",
			secs: 12,
			soft: 0.08,
			query: { windows: "1" },
			keys: [
				{ at: 0, view: "16.7/35.6895/139.6935/70t/50r", time: "2026-06-21T09:20:00Z" },
				{ at: 12, view: "16.9/35.6895/139.6935/72t/100r", time: "2026-06-21T10:45:00Z" },
			],
			lines: [{ id: "dusk.1", at: 2.5, until: 9 }],
		},
		{
			id: "clouds",
			secs: 8,
			soft: 0,
			query: { clouds: "1" },
			keys: [
				{ at: 0, view: "3.9/22/142", time: "2027-01-01T02:30:00Z" },
				{ at: 8, view: "4.3/28/138", time: "2027-01-01T02:30:00Z" },
			],
			lines: [{ id: "clouds.1", at: 0.6, until: 7.6 }],
		},
		{
			id: "moon",
			secs: 7,
			body: "moon",
			soft: 0,
			keys: [
				{ at: 0, view: "6.0/-26/-22/55t/0r", time: "2026-12-30T12:00:00Z" },
				{ at: 7, view: "6.7/-38/-13/66t/18r", time: "2026-12-30T12:00:00Z" },
			],
			heads: [{ id: "space", at: 0.6, until: 6.4 }],
			lines: [{ id: "moon.1", at: 0.8, until: 6.6 }],
		},
		{
			id: "mars",
			secs: 7,
			body: "mars",
			query: { light: "0" },
			soft: 0,
			keys: [
				{ at: 0, view: "6.0/-10/-80/62t/70r" },
				{ at: 7, view: "6.7/-12/-70/68t/88r" },
			],
			lines: [{ id: "mars.1", at: 0.8, until: 4 }],
		},
		{
			id: "saturn",
			secs: 7,
			body: "saturn",
			soft: 0.05,
			keys: [
				{ at: 0, view: "-0.55/10/-62", time: "2027-01-01T02:34:00Z" },
				{ at: 7, view: "-0.25/17/-36", time: "2027-01-01T02:34:00Z" },
			],
			lines: [{ id: "saturn.1", at: 0.4, until: 6.9 }],
		},
		{
			id: "kawazu",
			secs: 7,
			page: "kawazu.html",
			ready: () => window.kawazuReady,
			soft: 0,
			// 測った範囲の外（無地の山）が右に広がる前の 3.5 秒を、ゆっくり、左下に寄せて使う
			clip: { film: "promo", shot: "kawazu", speed: 0.5, crop: 1.1 },
			wait: 9000,
			keys: [
				{ at: 0, view: "17.9/34.79047/138.94067/60t/130r" },
				{ at: 7, view: "18.1/34.78977/138.93904/60t/175r" },
			],
			heads: [{ id: "data", at: 0.6, until: 6.4 }],
			lines: [{ id: "data.1", at: 0.6, until: 9.6 }],
		},
		{
			id: "hex",
			secs: 7,
			page: "hex.html",
			ready: () => window.hexReady,
			soft: 0,
			keys: [
				{ at: 0, view: "4.0/24/88/50t/0r" },
				{ at: 7, view: "4.3/26/84/55t/20r" },
			],
		},
		{
			id: "sats",
			secs: 7,
			page: "sats.html",
			ready: () => window.satsReady,
			soft: 0,
			keys: [
				{ at: 0, view: "2.1/25/120", time: "2027-01-01T00:00:00Z" },
				{ at: 7, view: "2.3/28/135", time: "2027-01-01T00:20:00Z" },
			],
			lines: [{ id: "sats.1", at: 0.4, until: 6.9 }],
		},
		{
			id: "alps",
			secs: 12,
			soft: 0.05,
			query: light,
			keys: [
				{ at: 0, view: "11.4/45.9766/7.6585/68t/150r", time: "2026-09-10T05:30:00Z" },
				{ at: 12, view: "12.2/45.9766/7.6585/70t/215r", time: "2026-09-10T07:00:00Z" },
			],
			heads: [{ id: "small", at: 0.8, until: 7.5 }],
			lines: [
				{ id: "alps.1", at: 0.8, until: 7.4 },
				{ id: "alps.2", at: 7.8, until: 11.8 },
			],
		},
		{
			id: "end",
			secs: 16,
			soft: 0.15,
			query: light,
			keys: [
				{ at: 0, view: "13/35.3610/138.7270/55t/10r", time: "2026-12-31T22:30:00Z" },
				{ at: 9.5, view: "2.4/24/150/0t/0r", time: "2026-12-31T21:30:00Z", soft: 0.25 },
				{ at: 16, view: "2.1/18/160", time: "2026-12-31T20:40:00Z", soft: 0.2 },
			],
			lockup: { at: 9, until: 16, url: "www.ortho-earth.com" },
			lines: [{ id: "end.1", at: 8.6, until: 14.5 }],
			credits: { at: 11, until: 16 },
		},
	],
	// 国によって替える場面：shots の swap が、ここの場面を指す
	more: [
		{
			id: "dawn-ny",
			secs: 10,
			query: light,
			soft: 0.1,
			keys: [
				{ at: 0, view: "2.15/10/-42", time: "2027-01-01T09:55:00Z" },
				{ at: 10, view: "2.7/18/-58", time: "2027-01-01T11:35:00Z" },
			],
		},
		{
			id: "dive-ny",
			secs: 18,
			soft: 0.12,
			keys: [
				{ at: 0, view: "2.7/22/-62", time: "2027-01-01T13:15:00Z" },
				{ at: 14, view: "15.5/40.7080/-74.0118/30t/0r", time: "2027-01-01T14:00:00Z", soft: 0.12 },
				{ at: 18, view: "16.3/40.7080/-74.0118/66t/8r", time: "2027-01-01T14:10:00Z", soft: 0.35 },
			],
		},
		{
			id: "tower-ny",
			secs: 12,
			soft: 0.08,
			keys: [
				{ at: 0, view: "16.61/40.7480/-73.9857/68t/-20r", time: "2026-10-10T18:00:00Z" },
				{ at: 12, view: "16.67/40.7480/-73.9857/70t/45r", time: "2026-10-10T18:50:00Z" },
			],
		},
	],
};
